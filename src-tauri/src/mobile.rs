#![cfg_attr(not(target_os = "android"), allow(dead_code))]
//! The bridge to the Kotlin plugin (Android): PackageInstaller, package queries, share sheet,
//! network state, keep-alive for downloads, Material You colors.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use tauri::plugin::{Builder, TauriPlugin};
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::AppHandle;

#[cfg(target_os = "android")]
pub struct Bridge(pub tauri::plugin::PluginHandle<tauri::Wry>);

pub fn plugin() -> TauriPlugin<tauri::Wry> {
    Builder::new("bytestore")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle = _api.register_android_plugin("rs.popovicbranko.bytestore", "BytestorePlugin")?;
                _app.manage(Bridge(handle));
            }
            Ok(())
        })
        .build()
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct DeviceInfo {
    pub sdk: u32,
    pub abis: Vec<String>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct PackageInfo {
    pub version_name: String,
    pub version_code: i64,
    pub installer: Option<String>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct Network {
    pub connected: bool,
    pub metered: bool,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct InstallResult {
    pub version_name: Option<String>,
    pub version_code: Option<i64>,
}

#[cfg(target_os = "android")]
fn call<T: for<'de> Deserialize<'de>>(app: &AppHandle, cmd: &str, payload: impl Serialize) -> Result<T, String> {
    let b = app.try_state::<Bridge>().ok_or("Android plugin is not loaded.")?;
    b.0.run_mobile_plugin(cmd, payload).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn call<T: for<'de> Deserialize<'de>>(_app: &AppHandle, _cmd: &str, _payload: impl Serialize) -> Result<T, String> {
    Err("Only on Android.".into())
}

#[derive(Deserialize)]
struct Empty {}

pub fn device_info(app: &AppHandle) -> Result<DeviceInfo, String> {
    call(app, "deviceInfo", serde_json::json!({}))
}

pub fn packages(app: &AppHandle, packages: Vec<String>) -> Result<HashMap<String, PackageInfo>, String> {
    #[derive(Deserialize)]
    struct R {
        packages: HashMap<String, PackageInfo>,
    }
    call::<R>(app, "packages", serde_json::json!({ "packages": packages })).map(|r| r.packages)
}

pub fn network(app: &AppHandle) -> Result<Network, String> {
    call(app, "network", serde_json::json!({}))
}

/// Installs an APK through PackageInstaller after checking its signing certificate against
/// `signers` (from the catalog) and against the copy already installed. Waits for the result.
pub async fn install_apk(app: &AppHandle, path: &Path, package: &str, signers: &[String]) -> Result<InstallResult, String> {
    let app = app.clone();
    let payload = serde_json::json!({ "path": path.to_string_lossy(), "package": package, "signers": signers });
    tauri::async_runtime::spawn_blocking(move || call::<InstallResult>(&app, "installApk", payload))
        .await
        .map_err(|e| e.to_string())?
}

pub fn uninstall(app: &AppHandle, package: &str) -> Result<(), String> {
    call::<Empty>(app, "uninstall", serde_json::json!({ "package": package })).map(|_| ())
}

pub fn launch(app: &AppHandle, package: &str) -> Result<(), String> {
    call::<Empty>(app, "launch", serde_json::json!({ "package": package })).map(|_| ())
}

pub fn share(app: &AppHandle, title: &str, text: &str, url: &str) -> Result<(), String> {
    call::<Empty>(app, "share", serde_json::json!({ "title": title, "text": text, "url": url })).map(|_| ())
}

pub fn accent(app: &AppHandle) -> Option<String> {
    #[derive(Deserialize)]
    struct R {
        accent: Option<String>,
    }
    call::<R>(app, "colors", serde_json::json!({})).ok().and_then(|r| r.accent)
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct Insets {
    pub top: f64,
    pub bottom: f64,
    pub left: f64,
    pub right: f64,
}

/// Room taken by the system bars and a camera cutout (CSS pixels).
pub fn insets(app: &AppHandle) -> Result<Insets, String> {
    call::<Insets>(app, "insets", serde_json::json!({}))
}

pub fn can_install(app: &AppHandle) -> Result<bool, String> {
    #[derive(Deserialize)]
    struct R {
        allowed: bool,
    }
    call::<R>(app, "canInstall", serde_json::json!({})).map(|r| r.allowed)
}

pub fn open_install_settings(app: &AppHandle) -> Result<(), String> {
    call::<Empty>(app, "openInstallSettings", serde_json::json!({})).map(|_| ())
}

/// Keeps downloads running in the background (a user-initiated data transfer job on Android 14+,
/// else a foreground service) while it lives.
pub struct KeepAlive(AppHandle);

impl KeepAlive {
    pub fn start(app: &AppHandle, title: &str) -> Option<KeepAlive> {
        call::<Empty>(app, "keepAlive", serde_json::json!({ "on": true, "title": title })).ok()?;
        Some(KeepAlive(app.clone()))
    }
}

impl Drop for KeepAlive {
    fn drop(&mut self) {
        let _ = call::<Empty>(&self.0, "keepAlive", serde_json::json!({ "on": false }));
    }
}
