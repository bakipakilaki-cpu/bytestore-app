//! Bytestore updating itself from its own releases (store-vX.Y.Z).
//! Desktop: the Tauri updater with signed update files. Android: the store's APK from the
//! catalog, installed through the same PackageInstaller path as any app.
//! Running downloads are never interrupted: the update waits for them.

use std::sync::Arc;
use std::time::Duration;

use crate::engine::Engine;

fn set(engine: &Arc<Engine>, f: impl FnOnce(&mut crate::engine::StoreUpdate)) {
    f(&mut engine.store_update.lock().unwrap());
    engine.changed();
}

fn busy(engine: &Arc<Engine>) -> bool {
    engine.jobs.lock().unwrap().iter().any(|j| matches!(j.state.as_str(), "downloading" | "verifying" | "installing" | "queued"))
}

#[cfg(desktop)]
pub async fn check(engine: Arc<Engine>, manual: bool) {
    use tauri_plugin_updater::UpdaterExt;
    if matches!(engine.store_update.lock().unwrap().state.as_str(), "downloading" | "waiting" | "ready") {
        return;
    }
    set(&engine, |s| s.state = "checking".into());
    let updater = match engine.app.updater() {
        Ok(u) => u,
        Err(e) => {
            log::warn!("updater: {e}");
            set(&engine, |s| {
                s.state = "unsupported".into();
                s.error = Some(e.to_string());
            });
            return;
        }
    };
    match updater.check().await {
        Ok(Some(up)) => {
            let v = up.version.clone();
            let notes = up.body.clone();
            *engine.pending_update.lock().unwrap() = Some(up);
            set(&engine, |s| {
                s.state = "available".into();
                s.version = Some(v.clone());
                s.notes = notes;
                s.error = None;
            });
            if !manual {
                engine.notify("Bytestore", &engine.t(&format!("Bytestore {v} is ready. Press Update and restart."), &format!("Bytestore {v} je spreman. Pritisni Ažuriraj i restartuj.")));
            }
        }
        Ok(None) => set(&engine, |s| {
            s.state = "latest".into();
            s.error = None;
        }),
        Err(e) => {
            log::warn!("update check: {e}");
            set(&engine, |s| {
                s.state = "error".into();
                s.error = Some(e.to_string());
            });
        }
    }
}

#[cfg(desktop)]
pub async fn apply(engine: Arc<Engine>) -> Result<(), String> {
    while busy(&engine) {
        set(&engine, |s| s.state = "waiting".into());
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    let up = engine.pending_update.lock().unwrap().take().ok_or("No update is ready.")?;
    set(&engine, |s| {
        s.state = "downloading".into();
        s.done = 0;
        s.total = 0;
    });
    let e2 = engine.clone();
    let mut got = 0u64;
    let result = up
        .download_and_install(
            move |chunk, total| {
                got += chunk as u64;
                let mut s = e2.store_update.lock().unwrap();
                s.done = got;
                s.total = total.unwrap_or(0);
            },
            || {},
        )
        .await;
    match result {
        Ok(()) => {
            set(&engine, |s| s.state = "ready".into());
            tokio::time::sleep(Duration::from_millis(300)).await;
            engine.app.restart();
        }
        Err(e) => {
            set(&engine, |s| {
                s.state = "error".into();
                s.error = Some(e.to_string());
            });
            Err(e.to_string())
        }
    }
}

#[cfg(mobile)]
pub async fn check(engine: Arc<Engine>, _manual: bool) {
    let current = engine.app.package_info().version.to_string();
    let latest = engine.catalog.read().unwrap().store.as_ref().and_then(|s| s.latest.clone());
    let has_apk = engine.catalog.read().unwrap().store.as_ref().is_some_and(|s| s.files.contains_key("android"));
    match latest {
        Some(v) if has_apk && crate::version::is_newer(&v, &current) => set(&engine, |s| {
            s.state = "available".into();
            s.version = Some(v);
        }),
        _ => set(&engine, |s| s.state = "latest".into()),
    }
}

#[cfg(mobile)]
pub async fn apply(engine: Arc<Engine>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use crate::catalog::pick_file;
        use crate::download::{self, Control};
        while busy(&engine) {
            set(&engine, |s| s.state = "waiting".into());
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        let device = engine.device.read().unwrap().clone();
        let file = engine
            .catalog
            .read()
            .unwrap()
            .store
            .as_ref()
            .and_then(|s| pick_file(&s.files, &device))
            .ok_or("No Bytestore update file for this device.")?;
        set(&engine, |s| s.state = "downloading".into());
        let dest = engine.paths.downloads.join(format!("Bytestore-Android.apk.bytestore-{}", &file.sha256[..8]));
        let (_tx, rx) = tokio::sync::watch::channel(Control::Run);
        let e2 = engine.clone();
        let progress: Arc<dyn Fn(u64, u64) + Send + Sync> = Arc::new(move |d, t| {
            let mut s = e2.store_update.lock().unwrap();
            s.done = d;
            s.total = t;
        });
        let req = download::Request { url: &file.url, dest: &dest, size: file.size, sha256: &file.sha256, connections: 4 };
        download::download(&engine.client, &req, engine.limiter.clone(), rx, progress).await.map_err(|e| e.to_string())?;
        let own = engine.app.config().identifier.clone();
        // No catalog signer list for the store itself: the plugin requires the APK to be signed
        // with the same key as the Bytestore that is installed now.
        let r = crate::mobile::install_apk(&engine.app, &dest, &own, &[]).await;
        let _ = std::fs::remove_file(&dest);
        r.map(|_| ())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = engine;
        Err("not supported".into())
    }
}
