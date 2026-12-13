//! Bytestore: a store app that installs, updates, downgrades, starts, shares and removes
//! the apps in the Bytestore catalog, on Windows, macOS, Linux and Android.

pub mod catalog;
mod commands;
pub mod download;
pub mod emulator;
pub mod engine;
pub mod extract;
mod mobile;
pub mod platform;
pub mod records;
mod selfupdate;
pub mod version;

use std::sync::Arc;
use tauri::{Emitter, Manager};

use engine::Engine;

const SITE_HOST: &str = "popovicbranko.com";

/// Turns a link into a place in the app. Accepted:
/// bytestore://app/<id>, bytestore://install/<id>?version=X, https://popovicbranko.com/app/<id>/
pub fn parse_link(link: &str) -> Option<serde_json::Value> {
    let u = url::Url::parse(link).ok()?;
    let segs: Vec<String> = u.path_segments().map(|s| s.filter(|x| !x.is_empty()).map(String::from).collect()).unwrap_or_default();
    let (kind, id) = match u.scheme() {
        "bytestore" => {
            let host = u.host_str()?.to_string();
            match host.as_str() {
                "app" | "install" | "uninstall" => (host, segs.first()?.clone()),
                _ => return None,
            }
        }
        "https" if u.host_str().is_some_and(|h| h == SITE_HOST || h == format!("www.{SITE_HOST}")) => {
            if segs.first().map(|s| s.as_str()) != Some("app") {
                return None;
            }
            ("app".into(), segs.get(1)?.clone())
        }
        _ => return None,
    };
    if !catalog::valid_id(&id) {
        return None;
    }
    let version = u.query_pairs().find(|(k, _)| k == "version").map(|(_, v)| v.to_string()).filter(|v| version::is_valid(v));
    Some(serde_json::json!({ "kind": kind, "id": id, "version": version }))
}

fn handle_link(app: &tauri::AppHandle, link: &str) {
    let Some(nav) = parse_link(link) else {
        log::info!("ignored link {link}");
        return;
    };
    if let Some(engine) = app.try_state::<Arc<Engine>>() {
        *engine.pending_link.lock().unwrap() = Some(nav.clone());
    }
    let _ = app.emit("navigate", nav);
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Windows: Settings → Apps → Uninstall runs `Bytestore.exe --uninstall <id>`.
#[cfg(desktop)]
fn handle_args(app: &tauri::AppHandle, args: &[String]) {
    if let Some(i) = args.iter().position(|a| a == "--uninstall") {
        if let Some(id) = args.get(i + 1).filter(|id| catalog::valid_id(id)) {
            handle_link(app, &format!("bytestore://uninstall/{id}"));
        }
    }
    for a in args {
        if a.starts_with("bytestore://") {
            handle_link(app, a);
        }
    }
}

/// Glass (macOS vibrancy, Windows 11 Mica) or a solid window, from the settings.
pub fn apply_window_material(app: &tauri::AppHandle, engine: &Engine) {
    #[cfg(any(target_os = "macos", windows))]
    if let Some(w) = app.get_webview_window("main") {
        use tauri::window::{Effect, EffectsBuilder};
        let glass = engine.settings.lock().unwrap().material != "solid";
        if glass {
            #[cfg(target_os = "macos")]
            let fx = EffectsBuilder::new()
                .effect(Effect::Sidebar)
                .state(tauri::window::EffectState::FollowsWindowActiveState)
                .build();
            #[cfg(windows)]
            let fx = EffectsBuilder::new().effect(Effect::Mica).build();
            let _ = w.set_effects(fx);
        } else {
            let _ = w.set_effects(None);
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, engine);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        // Must be first: a second start hands its link or arguments to the running Bytestore.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
            handle_args(app, &args);
        }));
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])));
    }
    #[cfg(mobile)]
    {
        builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    }

    builder
        .plugin(
            tauri_plugin_log::Builder::new()
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: Some("bytestore".into()) }))
                .target(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout))
                .max_file_size(2_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(mobile::plugin())
        .setup(|app| {
            let handle = app.handle().clone();
            #[cfg(debug_assertions)]
            if std::env::var_os("BYTESTORE_DEVTOOLS").is_some() {
                if let Some(w) = app.get_webview_window("main") {
                    w.open_devtools();
                }
            }
            let engine = Engine::new(handle.clone());
            app.manage(engine.clone());
            apply_window_material(&handle, &engine);

            #[cfg(desktop)]
            {
                // Started at login: stay in the background until clicked.
                if std::env::args().any(|a| a == "--minimized") {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.minimize();
                    }
                }
                #[cfg(any(windows, target_os = "linux"))]
                {
                    use tauri_plugin_deep_link::DeepLinkExt;
                    let _ = app.deep_link().register_all();
                }
                let args: Vec<String> = std::env::args().collect();
                handle_args(&handle, &args);
            }
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    for u in urls {
                        handle_link(&handle, u.as_str());
                    }
                }
                let h2 = handle.clone();
                app.deep_link().on_open_url(move |event| {
                    for u in event.urls() {
                        handle_link(&h2, u.as_str());
                    }
                });
            }

            tauri::async_runtime::spawn(engine.clone().worker());
            tauri::async_runtime::spawn(engine.clone().background());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_state,
            commands::refresh,
            commands::install,
            commands::repair,
            commands::pause_job,
            commands::resume_job,
            commands::cancel_job,
            commands::clear_finished,
            commands::update_all,
            commands::uninstall,
            commands::launch,
            commands::set_settings,
            commands::set_app_prefs,
            commands::share_url,
            commands::qr_svg,
            commands::share_native,
            commands::export_list,
            commands::import_list,
            commands::read_logs,
            commands::clear_cache,
            commands::open_folder,
            commands::set_shortcut,
            commands::system_accent,
            commands::screen_insets,
            commands::emu_refresh,
            commands::emu_install,
            commands::emu_launch,
            commands::emu_uninstall,
            commands::emu_start,
            commands::emu_run,
            commands::check_store_update,
            commands::apply_store_update,
            commands::take_pending_link,
            commands::open_external,
            commands::install_permission,
            commands::app_resumed,
            commands::set_window_theme,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Bytestore");
}

#[cfg(test)]
mod tests {
    use super::parse_link;

    #[test]
    fn links() {
        let v = parse_link("bytestore://app/olc-ai").unwrap();
        assert_eq!(v["kind"], "app");
        assert_eq!(v["id"], "olc-ai");
        let v = parse_link("bytestore://install/olc-ai?version=1.3.0").unwrap();
        assert_eq!(v["kind"], "install");
        assert_eq!(v["version"], "1.3.0");
        let v = parse_link("https://popovicbranko.com/app/pb-classroom/").unwrap();
        assert_eq!(v["id"], "pb-classroom");
        assert!(parse_link("https://evil.example/app/x").is_none());
        assert!(parse_link("bytestore://app/..%2F..").is_none());
        assert!(parse_link("bytestore://delete/everything").is_none());
        assert!(parse_link("bytestore://install/x?version=../../1").unwrap()["version"].is_null());
    }
}
