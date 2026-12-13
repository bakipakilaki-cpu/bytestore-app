//! macOS: apps go to ~/Applications/Bytestore/<id>/<Name>.app (or /Applications/Bytestore when
//! chosen), so Launchpad and Spotlight find them. They are registered with LaunchServices.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use super::desktop::find_entry;
use super::{safe_name, shallow_find, Found, InstallCtx};
use crate::catalog::App;
use crate::records::InstallRecord;

const LSREGISTER: &str =
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

pub fn default_root(system_apps: bool) -> PathBuf {
    if system_apps {
        PathBuf::from("/Applications/Bytestore")
    } else {
        dirs::home_dir().unwrap_or_default().join("Applications").join("Bytestore")
    }
}

fn is_app(p: &Path) -> bool {
    p.is_dir() && p.extension().is_some_and(|e| e == "app")
}

/// Puts the .app at the top of the staging folder and returns its name.
pub fn prepare_stage(ctx: &InstallCtx, stage: &Path) -> Result<String, String> {
    let hint = ctx.app.macos.as_ref().and_then(|m| m.app.clone());
    let rel = find_entry(stage, hint.as_deref(), &is_app)
        .ok_or("The download has no Mac app (.app) inside. Not installing it.")?;
    if rel.components().count() > 1 {
        let name = rel.file_name().unwrap().to_owned();
        let tmp = stage.join(format!(".move-{}", chrono::Utc::now().timestamp_millis()));
        fs::rename(stage.join(&rel), &tmp).map_err(|e| e.to_string())?;
        // Everything else in the staging folder was only packaging around the app.
        for e in fs::read_dir(stage).map_err(|e| e.to_string())?.flatten() {
            if e.path() != tmp {
                let _ = if e.path().is_dir() { fs::remove_dir_all(e.path()) } else { fs::remove_file(e.path()) };
            }
        }
        fs::rename(&tmp, stage.join(&name)).map_err(|e| e.to_string())?;
        return Ok(name.to_string_lossy().to_string());
    }
    Ok(rel.to_string_lossy().to_string())
}

pub fn copy_from_dmg(dmg: &Path, stage: &Path) -> Result<(), String> {
    let out = Command::new("hdiutil")
        .args(["attach", "-nobrowse", "-readonly", "-noautoopen", "-plist"])
        .arg(dmg)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("Could not open the disk image.".into());
    }
    let v = plist::Value::from_reader(std::io::Cursor::new(out.stdout)).map_err(|e| e.to_string())?;
    let mount = v
        .as_dictionary()
        .and_then(|d| d.get("system-entities"))
        .and_then(|e| e.as_array())
        .and_then(|a| a.iter().find_map(|x| x.as_dictionary()?.get("mount-point")?.as_string().map(PathBuf::from)))
        .ok_or("The disk image has no volume.")?;
    let result = (|| {
        let app = fs::read_dir(&mount)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .find(|p| is_app(p) && !p.symlink_metadata().map(|m| m.file_type().is_symlink()).unwrap_or(false))
            .ok_or("The disk image has no Mac app inside.")?;
        let dest = stage.join(app.file_name().unwrap());
        let ok = Command::new("ditto").arg(&app).arg(&dest).status().map_err(|e| e.to_string())?.success();
        if ok { Ok(()) } else { Err("Could not copy the app from the disk image.".to_string()) }
    })();
    let _ = Command::new("hdiutil").args(["detach", "-force"]).arg(&mount).stdin(Stdio::null()).output();
    result
}

pub fn after_install(_ctx: &InstallCtx, rec: &mut InstallRecord) -> Result<(), String> {
    let (Some(dir), Some(entry)) = (&rec.dir, &rec.entry) else { return Ok(()) };
    let app = dir.join(entry);
    // The file's SHA-256 matched the catalog, so the quarantine flag (if any) can go.
    let _ = Command::new("xattr").args(["-dr", "com.apple.quarantine"]).arg(&app).output();
    let _ = Command::new(LSREGISTER).arg("-f").arg(&app).output();
    let _ = Command::new("mdimport").arg(&app).spawn();
    Ok(())
}

pub fn before_uninstall(rec: &InstallRecord) {
    if let (Some(dir), Some(entry)) = (&rec.dir, &rec.entry) {
        let _ = Command::new(LSREGISTER).arg("-u").arg(dir.join(entry)).output();
    }
}

pub fn add_shortcuts(_app: &App, rec: &InstallRecord, title: &str, desktop: bool, _menu: bool) -> (Option<PathBuf>, Option<PathBuf>) {
    // The app already sits in an Applications folder: Launchpad and Spotlight list it.
    let mut d = None;
    if desktop {
        if let (Some(dir), Some(entry), Some(home)) = (&rec.dir, &rec.entry, dirs::desktop_dir()) {
            let link = home.join(format!("{}.app", safe_name(title)));
            if !link.exists() && std::os::unix::fs::symlink(dir.join(entry), &link).is_ok() {
                d = Some(link);
            }
        }
    }
    (d, None)
}

pub fn remove_shortcut(p: &Path) {
    // Only ever a link Bytestore made.
    if p.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
        let _ = fs::remove_file(p);
    }
}

pub fn launch(rec: &InstallRecord, app: &App) -> Result<std::process::Child, String> {
    let target = match (&rec.dir, &rec.entry) {
        (Some(d), Some(e)) => d.join(e),
        _ => return Err("This app has nothing to start.".into()),
    };
    let mut cmd = Command::new("open");
    cmd.arg("-W").arg(&target);
    let args = app.macos.as_ref().map(|m| m.args.clone()).unwrap_or_default();
    if !args.is_empty() {
        cmd.arg("--args").args(args);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map_err(|e| e.to_string())
}

fn bundle_version(app: &Path) -> Option<String> {
    let v = plist::Value::from_file(app.join("Contents/Info.plist")).ok()?;
    let d = v.as_dictionary()?;
    d.get("CFBundleShortVersionString").or_else(|| d.get("CFBundleVersion"))?.as_string().map(|s| s.trim().to_string())
}

pub fn detect(app: &App, own_root: &Path) -> Option<Found> {
    let mac = app.macos.as_ref()?;
    let mut hits: Vec<PathBuf> = Vec::new();
    if let Some(id) = &mac.bundle_id {
        let id: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
        if let Ok(out) = Command::new("mdfind").arg(format!("kMDItemCFBundleIdentifier == '{id}'")).output() {
            hits = String::from_utf8_lossy(&out.stdout).lines().map(PathBuf::from).filter(|p| is_app(p)).collect();
        }
    }
    if hits.is_empty() {
        if let Some(name) = &mac.app {
            let home = dirs::home_dir().unwrap_or_default();
            let roots = [PathBuf::from("/Applications"), home.join("Applications"), home.join("Downloads"), home.join("Desktop")];
            hits = shallow_find(&roots, 3, &|e| e.file_name().to_string_lossy() == name.as_str());
        }
    }
    hits.retain(|p| {
        let s = p.to_string_lossy();
        !s.starts_with("/Volumes/") && !s.contains("/.Trash/") && !s.contains("/AppTranslocation/") && !p.starts_with(own_root)
    });
    let best = hits.into_iter().max_by(|a, b| {
        crate::version::compare(&bundle_version(a).unwrap_or_default(), &bundle_version(b).unwrap_or_default())
    })?;
    Some(Found {
        version: bundle_version(&best).unwrap_or_else(|| "?".into()),
        dir: best.parent()?.to_path_buf(),
        entry: best.file_name()?.to_string_lossy().to_string(),
        kind: "external".into(),
        package: None,
    })
}

/// The accent color chosen in System Settings → Appearance.
pub fn system_accent() -> Option<String> {
    let out = Command::new("defaults").args(["read", "-g", "AppleAccentColor"]).output().ok()?;
    let n: i32 = if out.status.success() { String::from_utf8_lossy(&out.stdout).trim().parse().ok()? } else { 4 };
    Some(
        match n {
            -1 => "#8c8c8c",
            0 => "#ff5257",
            1 => "#f7821b",
            2 => "#ffc600",
            3 => "#62ba46",
            5 => "#a550a7",
            6 => "#f74f9e",
            _ => "#007aff",
        }
        .into(),
    )
}

pub fn reveal(path: &Path) {
    let _ = Command::new("open").arg("-R").arg(path).spawn();
}
