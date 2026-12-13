//! Installing, finding, starting and removing apps on each system.
//! Desktop systems share `desktop.rs`; the system-specific parts live in
//! `macos.rs`, `windows.rs` and `linux.rs`. Android goes through the Kotlin plugin (`mobile.rs`).

use std::path::PathBuf;

use crate::catalog::{App, FileEntry};
use crate::records::InstallRecord;

#[cfg(desktop)]
pub mod desktop;
#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
pub mod windows;

#[cfg(target_os = "linux")]
pub use linux as os;
#[cfg(target_os = "macos")]
pub use macos as os;
#[cfg(windows)]
pub use windows as os;

/// Everything an install needs.
pub struct InstallCtx<'a> {
    pub app: &'a App,
    pub version: &'a str,
    pub file: &'a FileEntry,
    /// The downloaded file, already checked against the catalog's SHA-256.
    pub download: PathBuf,
    /// Where apps go (Bytestore's apps folder).
    pub root: PathBuf,
    pub prev: Option<InstallRecord>,
    pub title: String,
    /// The app's icon as PNG, if it could be fetched.
    pub icon_png: Option<PathBuf>,
}

/// A copy of an app found on the device that Bytestore did not install.
#[derive(Debug, Clone)]
pub struct Found {
    pub version: String,
    pub dir: PathBuf,
    pub entry: String,
    pub kind: String,
    pub package: Option<String>,
}

pub fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Shallow search for a file or folder by name under some roots.
#[cfg(desktop)]
pub fn shallow_find(roots: &[PathBuf], depth: usize, test: &dyn Fn(&std::fs::DirEntry) -> bool) -> Vec<PathBuf> {
    fn walk(d: &std::path::Path, level: usize, depth: usize, test: &dyn Fn(&std::fs::DirEntry) -> bool, out: &mut Vec<PathBuf>) {
        let Ok(list) = std::fs::read_dir(d) else { return };
        for e in list.flatten() {
            let name = e.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') || name == "node_modules" || name == "Library" || name == "AppData" {
                continue;
            }
            if test(&e) {
                out.push(e.path());
                continue;
            }
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir && level < depth && !name.ends_with(".app") {
                walk(&e.path(), level + 1, depth, test, out);
            }
        }
    }
    let mut out = Vec::new();
    for r in roots {
        walk(r, 1, depth, test, &mut out);
    }
    out
}

pub fn safe_name(t: &str) -> String {
    let s: String = t.chars().filter(|c| !r#"\/:*?"<>|"#.contains(*c) && !c.is_control()).collect();
    let s = s.trim().trim_matches('.').to_string();
    if s.is_empty() { "App".into() } else { s }
}
