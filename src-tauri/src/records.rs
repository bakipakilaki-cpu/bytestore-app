//! What is installed, and the user's settings. Both are JSON files written atomically
//! (temp file + rename), so a crash never leaves half a file.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The marker file Bytestore puts in every folder it creates. Nothing is ever deleted
/// from a folder without it.
pub const MARKER: &str = ".bytestore";

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct InstallRecord {
    pub id: String,
    pub version: String,
    /// "folder" (unpacked by Bytestore), "appimage", "installer" (Windows setup / msi),
    /// "deb", "android", "external" (found on the device, not installed by Bytestore)
    pub kind: String,
    /// The app's own folder (with the marker), or the found copy's folder for "external".
    pub dir: Option<PathBuf>,
    /// What to start, relative to `dir` (a .app, an .exe, an AppImage) or absolute for installers.
    pub entry: Option<String>,
    pub package: Option<String>,
    /// Android: the build number Bytestore installed. While the phone still has this build,
    /// the store's version name is shown (an APK's own name can differ, like "1.0" for 1.0.1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version_code: Option<i64>,
    pub sha256: Option<String>,
    pub size: u64,
    pub installed_at: String,
    /// Stay on this version (chosen on purpose): no automatic updates.
    pub pinned: bool,
    /// Per-app automatic updates: None = follow the global setting.
    pub auto_update: Option<bool>,
    pub play_seconds: u64,
    pub launches: u32,
    pub last_played: Option<String>,
    pub desktop_shortcut: Option<PathBuf>,
    pub menu_shortcut: Option<PathBuf>,
    /// Windows: the HKCU uninstall key Bytestore wrote.
    pub uninstall_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// "" = follow the system, "en", "sr"
    pub language: String,
    /// "system" | "light" | "dark"
    pub theme: String,
    /// "glass" | "solid"
    pub material: String,
    /// "system" | "brand" | "#rrggbb"
    pub accent: String,
    pub install_dir: Option<PathBuf>,
    /// macOS: put apps in /Applications instead of ~/Applications.
    pub system_applications: bool,
    pub auto_update: bool,
    pub background_checks: bool,
    pub include_beta: bool,
    pub wifi_only: bool,
    /// KB/s, 0 = no limit
    pub speed_limit_kbps: u64,
    pub connections: u8,
    pub notifications: bool,
    pub start_at_login: bool,
    pub intro: bool,
    pub hide_while_running: bool,
    pub desktop_shortcut: bool,
    pub menu_shortcut: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            language: String::new(),
            theme: "system".into(),
            material: "glass".into(),
            accent: "system".into(),
            install_dir: None,
            system_applications: false,
            auto_update: true,
            background_checks: true,
            include_beta: false,
            wifi_only: false,
            speed_limit_kbps: 0,
            connections: 6,
            notifications: true,
            start_at_login: false,
            intro: true,
            hide_while_running: false,
            desktop_shortcut: true,
            menu_shortcut: true,
        }
    }
}

pub fn read_json<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    std::fs::rename(&tmp, path)
}

pub type Records = BTreeMap<String, InstallRecord>;

#[derive(Debug, Serialize, Deserialize)]
struct Marker {
    id: String,
    version: String,
    by: String,
}

pub fn write_marker(dir: &Path, id: &str, version: &str) -> std::io::Result<()> {
    let m = Marker { id: id.into(), version: version.into(), by: "Bytestore".into() };
    std::fs::write(dir.join(MARKER), serde_json::to_vec(&m)?)
}

/// True only when `dir` holds a Bytestore marker for this app id.
pub fn has_marker(dir: &Path, id: &str) -> bool {
    std::fs::read(dir.join(MARKER))
        .ok()
        .and_then(|b| serde_json::from_slice::<Marker>(&b).ok())
        .is_some_and(|m| m.id == id && m.by == "Bytestore")
}

/// Deletes a folder Bytestore made. Refuses (and keeps everything) when the marker is missing.
pub fn remove_marked_dir(dir: &Path, id: &str) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    if !has_marker(dir, id) {
        return Err(format!("{} was not made by Bytestore, so it was not deleted.", dir.display()));
    }
    std::fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_round_trip() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("installs.json");
        let mut r = Records::new();
        r.insert(
            "a".into(),
            InstallRecord { id: "a".into(), version: "1.0.0".into(), kind: "folder".into(), pinned: true, ..Default::default() },
        );
        write_json(&p, &r).unwrap();
        let back: Records = read_json(&p);
        assert_eq!(back, r);
        assert!(!p.with_extension("json.tmp").exists());
    }

    #[test]
    fn broken_file_gives_defaults() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("settings.json");
        std::fs::write(&p, b"{ not json").unwrap();
        let s: Settings = read_json(&p);
        assert!(s.auto_update);
        // Old files with missing fields still load.
        std::fs::write(&p, br#"{"language":"sr"}"#).unwrap();
        let s: Settings = read_json(&p);
        assert_eq!(s.language, "sr");
        assert_eq!(s.connections, 6);
    }

    #[test]
    fn deletes_only_marked_folders() {
        let d = tempfile::tempdir().unwrap();
        let mine = d.path().join("mine");
        std::fs::create_dir_all(&mine).unwrap();
        write_marker(&mine, "app", "1.0").unwrap();
        let theirs = d.path().join("theirs");
        std::fs::create_dir_all(&theirs).unwrap();
        std::fs::write(theirs.join("file"), b"x").unwrap();
        assert!(remove_marked_dir(&theirs, "app").is_err());
        assert!(theirs.join("file").exists());
        assert!(remove_marked_dir(&mine, "other-app").is_err(), "marker for another app");
        remove_marked_dir(&mine, "app").unwrap();
        assert!(!mine.exists());
    }
}
