//! The only things the web view may ask for (each is listed in build.rs, so the IPC allowlist
//! in capabilities/ is exact).

use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

use crate::engine::{Engine, Snapshot};

type E<'a> = State<'a, Arc<Engine>>;

#[tauri::command]
pub fn get_state(engine: E) -> Snapshot {
    engine.snapshot()
}

#[tauri::command]
pub async fn refresh(engine: E<'_>) -> Result<(), String> {
    let e = engine.inner().clone();
    let r = e.refresh_catalog().await;
    e.detect_installed().await;
    e.auto_update();
    r.map(|_| ())
}

#[tauri::command]
pub fn install(engine: E, app_id: String, version: Option<String>) -> Result<u64, String> {
    engine.inner().enqueue(&app_id, version, false)
}

#[tauri::command]
pub fn repair(engine: E, app_id: String) -> Result<u64, String> {
    let v = engine.records.lock().unwrap().get(&app_id).map(|r| r.version.clone()).filter(|v| v != "?");
    engine.inner().enqueue(&app_id, v, false)
}

#[tauri::command]
pub fn pause_job(engine: E, job_id: u64) {
    engine.inner().pause(job_id)
}

#[tauri::command]
pub fn resume_job(engine: E, job_id: u64) {
    engine.inner().resume(job_id)
}

#[tauri::command]
pub fn cancel_job(engine: E, job_id: u64) {
    engine.inner().cancel(job_id)
}

#[tauri::command]
pub fn clear_finished(engine: E) {
    engine.inner().clear_finished()
}

#[tauri::command]
pub fn update_all(engine: E) -> usize {
    engine.inner().update_all()
}

#[tauri::command]
pub async fn uninstall(engine: E<'_>, app_id: String) -> Result<(), String> {
    engine.inner().clone().uninstall(&app_id).await
}

#[tauri::command]
pub fn launch(engine: E, app_id: String) -> Result<(), String> {
    engine.inner().launch(&app_id)
}

#[tauri::command]
pub fn set_settings(app: AppHandle, engine: E, patch: serde_json::Value) -> Result<(), String> {
    let mut current = serde_json::to_value(engine.settings.lock().unwrap().clone()).map_err(|e| e.to_string())?;
    let (Some(obj), Some(p)) = (current.as_object_mut(), patch.as_object()) else { return Err("bad settings".into()) };
    for (k, v) in p {
        if obj.contains_key(k) {
            obj.insert(k.clone(), v.clone());
        }
    }
    let new: crate::records::Settings = serde_json::from_value(current).map_err(|e| e.to_string())?;
    if let Some(d) = &new.install_dir {
        if !d.is_absolute() {
            return Err("The install folder must be a full path.".into());
        }
    }
    engine.limiter.rate.store(new.speed_limit_kbps * 1024, std::sync::atomic::Ordering::Relaxed);
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt;
        let al = app.autolaunch();
        let on = al.is_enabled().unwrap_or(false);
        if new.start_at_login != on {
            let _ = if new.start_at_login { al.enable() } else { al.disable() };
        }
    }
    let material_changed = engine.settings.lock().unwrap().material != new.material;
    *engine.settings.lock().unwrap() = new;
    engine.save_settings();
    if material_changed {
        crate::apply_window_material(&app, &engine);
    }
    engine.inner().changed();
    Ok(())
}

#[tauri::command]
pub fn set_app_prefs(engine: E, app_id: String, auto_update: Option<String>, pinned: Option<bool>) {
    // "on" | "off" | "global" (follow the setting for all apps)
    let auto = auto_update.map(|a| match a.as_str() {
        "on" => Some(true),
        "off" => Some(false),
        _ => None,
    });
    engine.inner().set_app_prefs(&app_id, auto, pinned)
}

#[tauri::command]
pub fn share_url(engine: E, app_id: String) -> String {
    let site = engine.catalog.read().unwrap().site.clone().unwrap_or_else(|| "https://popovicbranko.com".into());
    format!("{}/app/{}/", site.trim_end_matches('/'), app_id)
}

#[tauri::command]
pub fn qr_svg(text: String) -> Result<String, String> {
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(code.render::<svg::Color>().min_dimensions(220, 220).quiet_zone(true).dark_color(svg::Color("#000000")).light_color(svg::Color("#ffffff")).build())
}

/// Native share sheet where the system has one. Returns false when the window should show
/// its own share panel (copy link + QR) instead.
#[tauri::command]
pub fn share_native(app: AppHandle, engine: E, app_id: String) -> Result<bool, String> {
    let url = share_url(engine.clone(), app_id.clone());
    let title = engine.catalog.read().unwrap().app(&app_id).map(|a| a.title(&engine.lang())).unwrap_or(app_id);
    #[cfg(target_os = "android")]
    {
        crate::mobile::share(&app, &title, &title, &url)?;
        return Ok(true);
    }
    #[allow(unreachable_code)]
    {
        let _ = (app, url, title);
        Ok(false)
    }
}

#[tauri::command]
pub fn export_list(engine: E) -> String {
    engine.export_list()
}

#[tauri::command]
pub fn import_list(engine: E, json: String) -> Result<usize, String> {
    engine.inner().import_list(&json)
}

#[tauri::command]
pub fn read_logs(app: AppHandle) -> String {
    let Ok(dir) = app.path().app_log_dir() else { return String::new() };
    let Ok(list) = std::fs::read_dir(&dir) else { return String::new() };
    let mut files: Vec<_> = list.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "log")).collect();
    files.sort_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
    let Some(last) = files.last() else { return String::new() };
    let text = std::fs::read_to_string(last.path()).unwrap_or_default();
    let start = text.len().saturating_sub(200_000);
    let start = (start..text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(0);
    text[start..].to_string()
}

#[tauri::command]
pub fn clear_cache(engine: E) -> u64 {
    engine.inner().clear_cache()
}

#[tauri::command]
pub fn open_folder(engine: E, app_id: Option<String>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let path = match app_id {
            Some(id) => {
                let r = engine.records.lock().unwrap().get(&id).cloned().ok_or("Not installed.")?;
                match (r.dir, r.entry) {
                    (Some(d), Some(e)) if d.join(&e).exists() => d.join(e),
                    (Some(d), _) => d,
                    _ => return Err("No folder.".into()),
                }
            }
            None => {
                let root = engine.install_root();
                let _ = std::fs::create_dir_all(&root);
                root
            }
        };
        crate::platform::os::reveal(&path);
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = (engine, app_id);
        Err("Not on this device.".into())
    }
}

#[tauri::command]
pub fn set_shortcut(engine: E, app_id: String, kind: String, on: bool) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let app = engine.catalog.read().unwrap().app(&app_id).cloned().ok_or("Not in the store.")?;
        let title = app.title(&engine.lang());
        let mut recs = engine.records.lock().unwrap();
        let rec = recs.get_mut(&app_id).ok_or("Not installed.")?;
        let slot = if kind == "desktop" { &mut rec.desktop_shortcut } else { &mut rec.menu_shortcut };
        if let Some(p) = slot.take() {
            crate::platform::os::remove_shortcut(&p);
        }
        if on {
            let snapshot = rec.clone();
            let (d, m) = crate::platform::os::add_shortcuts(&app, &snapshot, &title, kind == "desktop", kind != "desktop");
            if kind == "desktop" { rec.desktop_shortcut = d } else { rec.menu_shortcut = m }
        }
        drop(recs);
        let r = engine.records.lock().unwrap().clone();
        let _ = crate::records::write_json(&engine.paths.data.join("installs.json"), &r);
        engine.inner().changed();
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = (engine, app_id, kind, on);
        Err("Not on this device.".into())
    }
}

#[tauri::command]
pub fn system_accent(app: AppHandle) -> Option<String> {
    #[cfg(desktop)]
    {
        let _ = app;
        crate::platform::os::system_accent()
    }
    #[cfg(target_os = "android")]
    {
        crate::mobile::accent(&app)
    }
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        None
    }
}

/// Android: room taken by the system bars, so nothing is drawn under them.
#[tauri::command]
pub async fn screen_insets(app: AppHandle) -> Option<crate::mobile::Insets> {
    #[cfg(target_os = "android")]
    {
        tauri::async_runtime::spawn_blocking(move || crate::mobile::insets(&app).ok()).await.ok().flatten()
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        None
    }
}

#[tauri::command]
pub async fn check_store_update(engine: E<'_>) -> Result<(), String> {
    crate::selfupdate::check(engine.inner().clone(), true).await;
    Ok(())
}

#[tauri::command]
pub async fn apply_store_update(engine: E<'_>) -> Result<(), String> {
    crate::selfupdate::apply(engine.inner().clone()).await
}

#[tauri::command]
pub fn take_pending_link(engine: E) -> Option<serde_json::Value> {
    engine.pending_link.lock().unwrap().take()
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let ok = url::Url::parse(&url).map(|u| u.scheme() == "https" || u.scheme() == "mailto").unwrap_or(false);
    if !ok {
        return Err("Only https links can be opened.".into());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Android: can Bytestore install apps yet ("Install unknown apps")?
#[tauri::command]
pub fn install_permission(app: AppHandle, open_settings: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        if open_settings {
            crate::mobile::open_install_settings(&app)?;
        }
        return crate::mobile::can_install(&app);
    }
    #[allow(unreachable_code)]
    {
        let _ = (app, open_settings);
        Ok(true)
    }
}

/// Android: the window came back to the front.
#[tauri::command]
pub async fn app_resumed(engine: E<'_>) -> Result<(), String> {
    let e = engine.inner().clone();
    e.resumed();
    #[cfg(target_os = "android")]
    e.detect_installed().await;
    Ok(())
}

#[tauri::command]
pub fn set_window_theme(app: AppHandle, theme: String) {
    #[cfg(desktop)]
    if let Some(w) = app.get_webview_window("main") {
        let t = match theme.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        };
        let _ = w.set_theme(t);
    }
    #[cfg(mobile)]
    let _ = (app, theme);
}

// ---------- Android emulators (desktop) ----------

#[tauri::command]
pub async fn emu_refresh(engine: E<'_>, scan: bool) -> Result<(), String> {
    engine.inner().emu_refresh(scan).await;
    Ok(())
}

#[tauri::command]
pub fn emu_install(engine: E, app_id: String, version: Option<String>, serial: String) -> Result<u64, String> {
    engine.inner().enqueue_emu(&app_id, version, &serial)
}

#[tauri::command]
pub async fn emu_launch(engine: E<'_>, app_id: String, serial: String) -> Result<(), String> {
    engine.inner().emu_launch(&app_id, &serial).await
}

#[tauri::command]
pub async fn emu_uninstall(engine: E<'_>, app_id: String, serial: String) -> Result<(), String> {
    engine.inner().emu_uninstall(&app_id, &serial).await
}

#[tauri::command]
pub async fn emu_run(engine: E<'_>, app_id: String) -> Result<(), String> {
    engine.inner().emu_run(&app_id).await
}

#[tauri::command]
pub async fn emu_start(engine: E<'_>, avd: String) -> Result<(), String> {
    engine.inner().emu_start(&avd).await
}
