//! Linux: AppImages and unpacked apps live in ~/.local/share/bytestore/apps/<id>/, with a
//! menu entry (.desktop) and an icon in the hicolor theme. A .deb is handed to the system
//! installer. Desktop launchers are marked trusted.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use super::desktop::find_entry;
use super::{shallow_find, Found, InstallCtx};
use crate::catalog::App;
use crate::records::InstallRecord;

fn data_home() -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".local/share"))
}

pub fn default_root(_system_apps: bool) -> PathBuf {
    data_home().join("bytestore").join("apps")
}

fn is_program(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !p.is_file() || name.ends_with(".so") || name.contains(".so.") || name.ends_with(".sh") || name.contains("crash") {
        return false;
    }
    name.ends_with(".appimage")
        || name.ends_with(".x86_64")
        || name.ends_with(".arm64")
        || name.ends_with(".aarch64")
        || (!name.contains('.') && fs::metadata(p).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false))
}

pub fn prepare_stage(ctx: &InstallCtx, stage: &Path) -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    let hint = ctx.app.linux.as_ref().and_then(|l| l.exe.clone());
    let rel = find_entry(stage, hint.as_deref(), &is_program).ok_or("The download has no program inside. Not installing it.")?;
    let full = stage.join(&rel);
    let mode = fs::metadata(&full).map(|m| m.permissions().mode()).unwrap_or(0o755);
    let _ = fs::set_permissions(&full, fs::Permissions::from_mode(mode | 0o755));
    Ok(rel.to_string_lossy().to_string())
}

pub fn after_install(_ctx: &InstallCtx, _rec: &mut InstallRecord) -> Result<(), String> {
    Ok(())
}

pub fn before_uninstall(rec: &InstallRecord) {
    let _ = fs::remove_file(icon_path(&rec.id));
}

fn icon_path(id: &str) -> PathBuf {
    data_home().join(format!("icons/hicolor/512x512/apps/bytestore-{id}.png"))
}

fn quote_exec(p: &Path) -> String {
    let s = p.to_string_lossy();
    let mut out = String::from("\"");
    for c in s.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            out.push('\\');
        }
        if c == '%' {
            out.push('%');
        }
        out.push(c);
    }
    out.push('"');
    out
}

fn one_line(s: &str) -> String {
    s.replace(['\n', '\r'], " ")
}

fn desktop_entry(app: &App, rec: &InstallRecord, title: &str) -> Option<String> {
    let dir = rec.dir.as_ref()?;
    let target = dir.join(rec.entry.as_ref()?);
    let icon_src = dir.join(".bytestore-icon.png");
    let icon = if icon_src.exists() {
        let p = icon_path(&rec.id);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::copy(&icon_src, &p);
        format!("bytestore-{}", rec.id)
    } else {
        String::new()
    };
    let comment = crate::catalog::text(&app.summary, "en").unwrap_or_default();
    let args: Vec<String> = app.linux.as_ref().map(|l| l.args.clone()).unwrap_or_default();
    let cat = if app.categories.iter().any(|c| c == "games") { "Game;" } else { "Utility;" };
    Some(format!(
        "[Desktop Entry]\nType=Application\nName={}\nComment={}\nExec={}{}{}\nPath={}\n{}Terminal=false\nCategories={cat}\nStartupNotify=true\nX-Bytestore-Id={}\n",
        one_line(title),
        one_line(&comment),
        quote_exec(&target),
        if args.is_empty() { "" } else { " " },
        args.iter().map(|a| quote_exec(Path::new(a))).collect::<Vec<_>>().join(" "),
        dir.display(),
        if icon.is_empty() { String::new() } else { format!("Icon={icon}\n") },
        rec.id
    ))
}

pub fn add_shortcuts(app: &App, rec: &InstallRecord, title: &str, desktop: bool, menu: bool) -> (Option<PathBuf>, Option<PathBuf>) {
    use std::os::unix::fs::PermissionsExt;
    let Some(entry) = desktop_entry(app, rec, title) else { return (None, None) };
    let file = format!("bytestore-{}.desktop", rec.id);
    let mut m = None;
    let mut d = None;
    if menu {
        let p = data_home().join("applications").join(&file);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&p, &entry).is_ok() {
            let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o755));
            let _ = Command::new("update-desktop-database").arg(p.parent().unwrap()).output();
            m = Some(p);
        }
    }
    if desktop {
        if let Some(dir) = dirs::desktop_dir() {
            let p = dir.join(&file);
            if fs::write(&p, &entry).is_ok() {
                let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o755));
                let _ = Command::new("gio").arg("set").arg(&p).args(["metadata::trusted", "true"]).output();
                d = Some(p);
            }
        }
    }
    (d, m)
}

pub fn remove_shortcut(p: &Path) {
    let n = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if n.starts_with("bytestore-") && n.ends_with(".desktop") {
        let _ = fs::remove_file(p);
    }
}

pub fn launch(rec: &InstallRecord, app: &App) -> Result<std::process::Child, String> {
    let args: Vec<String> = app.linux.as_ref().map(|l| l.args.clone()).unwrap_or_default();
    let mut cmd = if rec.kind == "deb" || rec.kind == "external" && rec.dir.is_none() {
        let id = app.linux.as_ref().and_then(|l| l.desktop_id.clone()).ok_or("This app has nothing to start.")?;
        let mut c = Command::new("gtk-launch");
        c.arg(id.trim_end_matches(".desktop"));
        c
    } else {
        let dir = rec.dir.as_ref().ok_or("This app has nothing to start.")?;
        let target = dir.join(rec.entry.as_ref().ok_or("This app has nothing to start.")?);
        let mut c = Command::new(&target);
        c.current_dir(dir).args(args);
        c
    };
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map_err(|e| e.to_string())
}

/// Hands a .deb to the system installer: pkexec + apt when possible, else the software center.
/// Returns true when it was installed (false = handed over to another program).
pub fn install_deb(file: &Path) -> Result<bool, String> {
    let has = |c: &str| Command::new("sh").arg("-c").arg(format!("command -v {c}")).output().map(|o| o.status.success()).unwrap_or(false);
    if has("pkexec") && has("apt-get") {
        let status = Command::new("pkexec")
            .args(["apt-get", "install", "-y", "--allow-downgrades"])
            .arg(file)
            .status()
            .map_err(|e| e.to_string())?;
        return match status.code() {
            Some(0) => Ok(true),
            Some(126) | Some(127) => Err("The install was cancelled.".into()),
            _ => Err("The system installer could not install this package.".into()),
        };
    }
    Command::new("xdg-open").arg(file).spawn().map_err(|e| e.to_string())?;
    Ok(false)
}

pub fn uninstall_deb(package: &str) -> Result<(), String> {
    let safe = package.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'));
    if !safe {
        return Err("Unknown package name.".into());
    }
    let status = Command::new("pkexec").args(["apt-get", "remove", "-y", package]).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err("The package was not removed.".into()) }
}

pub fn deb_version(package: &str) -> Option<String> {
    let out = Command::new("dpkg-query").args(["-W", "-f=${Status}|${Version}", package]).output().ok()?;
    let s = String::from_utf8_lossy(&out.stdout).to_string();
    let (status, v) = s.split_once('|')?;
    if status.contains("installed") && !status.contains("not-installed") {
        Some(v.split(['-', '~', '+']).next().unwrap_or(v).to_string())
    } else {
        None
    }
}

pub fn detect(app: &App, own_root: &Path) -> Option<Found> {
    let l = app.linux.as_ref()?;
    if let Some(pkg) = &l.deb_package {
        if let Some(v) = deb_version(pkg) {
            return Some(Found { version: v, dir: PathBuf::from("/"), entry: String::new(), kind: "deb".into(), package: Some(pkg.clone()) });
        }
    }
    if let Some(id) = &l.desktop_id {
        for base in [data_home().join("applications"), PathBuf::from("/usr/share/applications"), PathBuf::from("/var/lib/flatpak/exports/share/applications")] {
            let p = base.join(id);
            if p.exists() && !fs::read_to_string(&p).unwrap_or_default().contains("X-Bytestore-Id=") {
                // A menu entry from another installer: version unknown.
                return Some(Found { version: "?".into(), dir: PathBuf::new(), entry: String::new(), kind: "external".into(), package: None });
            }
        }
    }
    let hint = l.exe.clone()?;
    let home = dirs::home_dir()?;
    let roots: Vec<PathBuf> = ["Downloads", "Desktop", "Documents", "Games", "Igre", "Applications"].iter().map(|d| home.join(d)).collect();
    let hits = shallow_find(&roots, 3, &|e| e.file_name().to_string_lossy() == hint.as_str());
    let best = hits.into_iter().find(|p| !p.starts_with(own_root))?;
    Some(Found {
        version: "?".into(),
        dir: best.parent()?.to_path_buf(),
        entry: best.file_name()?.to_string_lossy().to_string(),
        kind: "external".into(),
        package: None,
    })
}

/// GNOME 47+ accent color.
pub fn system_accent() -> Option<String> {
    let out = Command::new("gsettings").args(["get", "org.gnome.desktop.interface", "accent-color"]).output().ok()?;
    let name = String::from_utf8_lossy(&out.stdout).trim().trim_matches('\'').to_string();
    Some(
        match name.as_str() {
            "teal" => "#2190a4",
            "green" => "#3a944a",
            "yellow" => "#c88800",
            "orange" => "#ed5b00",
            "red" => "#e62d42",
            "pink" => "#d56199",
            "purple" => "#9141ac",
            "slate" => "#6f8396",
            "blue" => "#3584e4",
            _ => return None,
        }
        .into(),
    )
}

pub fn reveal(path: &Path) {
    let dir = if path.is_dir() { path.to_path_buf() } else { path.parent().unwrap_or(path).to_path_buf() };
    let _ = Command::new("xdg-open").arg(dir).spawn();
}
