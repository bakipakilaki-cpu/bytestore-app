//! Windows (no admin): portable apps go to %LOCALAPPDATA%\Bytestore\Apps\<id>, get an entry under
//! HKCU\...\Uninstall (so they show in Settings → Apps) and Start menu / Desktop shortcuts.
//! Installers run with the catalog's silentArgs, else with their own window.

use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use winreg::enums::*;
use winreg::RegKey;

use super::desktop::find_entry;
use super::{safe_name, shallow_find, Found, InstallCtx};
use crate::catalog::App;
use crate::records::InstallRecord;

const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";

pub fn default_root(_system_apps: bool) -> PathBuf {
    dirs::data_local_dir().unwrap_or_else(|| PathBuf::from(r"C:\Bytestore")).join("Bytestore").join("Apps")
}

fn is_main_exe(p: &Path) -> bool {
    let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    n.ends_with(".exe")
        && !["unins", "uninstall", "crash", "helper", "update", "setup", "console", "elevate", "notification"]
            .iter()
            .any(|w| n.contains(w))
}

pub fn prepare_stage(ctx: &InstallCtx, stage: &Path) -> Result<String, String> {
    let hint = ctx.app.windows.as_ref().and_then(|w| w.exe.clone());
    let rel = find_entry(stage, hint.as_deref(), &|p| p.is_file() && is_main_exe(p))
        .ok_or("The download has no program (.exe) inside. Not installing it.")?;
    Ok(rel.to_string_lossy().to_string())
}

fn key_name(id: &str) -> String {
    format!("Bytestore.{id}")
}

pub fn after_install(ctx: &InstallCtx, rec: &mut InstallRecord) -> Result<(), String> {
    let (Some(dir), Some(entry)) = (&rec.dir, &rec.entry) else { return Ok(()) };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let name = key_name(&ctx.app.id);
    let (key, _) = hkcu.create_subkey(format!(r"{UNINSTALL}\{name}")).map_err(|e| e.to_string())?;
    let icon = dir.join(".bytestore-icon.ico");
    let icon = if icon.exists() { icon } else { dir.join(entry) };
    let set = |k: &str, v: &str| key.set_value(k, &v.to_string());
    set("DisplayName", &ctx.title).map_err(|e| e.to_string())?;
    set("DisplayVersion", ctx.version).ok();
    set("Publisher", if ctx.app.developer.is_empty() { "Bytestore" } else { &ctx.app.developer }).ok();
    set("InstallLocation", &dir.to_string_lossy()).ok();
    set("DisplayIcon", &icon.to_string_lossy()).ok();
    set("UninstallString", &format!("\"{}\" --uninstall {}", exe.display(), ctx.app.id)).ok();
    set("InstallDate", &chrono::Local::now().format("%Y%m%d").to_string()).ok();
    key.set_value("NoModify", &1u32).ok();
    key.set_value("NoRepair", &1u32).ok();
    key.set_value("EstimatedSize", &((rec.size / 1024).min(u32::MAX as u64) as u32)).ok();
    rec.uninstall_key = Some(name);
    Ok(())
}

pub fn before_uninstall(rec: &InstallRecord) {
    if let Some(k) = &rec.uninstall_key {
        if k.starts_with("Bytestore.") {
            let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(format!(r"{UNINSTALL}\{k}"));
        }
    }
}

fn start_menu_dir() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join(r"Microsoft\Windows\Start Menu\Programs\Bytestore"))
}

fn make_lnk(target: &Path, at: &Path, icon: Option<&Path>, desc: &str) -> Result<(), String> {
    let mut sl = mslnk::ShellLink::new(target).map_err(|e| format!("{e:?}"))?;
    if let Some(dir) = target.parent() {
        sl.set_working_dir(Some(dir.to_string_lossy().to_string()));
    }
    if let Some(i) = icon {
        sl.set_icon_location(Some(i.to_string_lossy().to_string()));
    }
    sl.set_name(Some(desc.to_string()));
    if let Some(p) = at.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    sl.create_lnk(at).map_err(|e| e.to_string())
}

pub fn add_shortcuts(app: &App, rec: &InstallRecord, title: &str, desktop: bool, menu: bool) -> (Option<PathBuf>, Option<PathBuf>) {
    let Some(target) = launch_target(rec) else { return (None, None) };
    let icon = rec.dir.as_ref().map(|d| d.join(".bytestore-icon.ico")).filter(|p| p.exists());
    let desc = crate::catalog::text(&app.summary, "en").unwrap_or_else(|| title.to_string());
    let file = format!("{}.lnk", safe_name(title));
    let mut d = None;
    let mut m = None;
    if desktop {
        if let Some(dir) = dirs::desktop_dir() {
            let p = dir.join(&file);
            if make_lnk(&target, &p, icon.as_deref(), &desc).is_ok() {
                d = Some(p);
            }
        }
    }
    if menu {
        if let Some(dir) = start_menu_dir() {
            let p = dir.join(&file);
            if make_lnk(&target, &p, icon.as_deref(), &desc).is_ok() {
                m = Some(p);
            }
        }
    }
    (d, m)
}

pub fn remove_shortcut(p: &Path) {
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
        let _ = fs::remove_file(p);
        if let Some(parent) = p.parent() {
            if Some(parent.to_path_buf()) == start_menu_dir() {
                let _ = fs::remove_dir(parent); // only when empty
            }
        }
    }
}

fn launch_target(rec: &InstallRecord) -> Option<PathBuf> {
    let entry = rec.entry.as_ref()?;
    let p = PathBuf::from(entry);
    if p.is_absolute() {
        return Some(p);
    }
    Some(rec.dir.as_ref()?.join(p))
}

pub fn launch(rec: &InstallRecord, app: &App) -> Result<std::process::Child, String> {
    let target = launch_target(rec).ok_or("This app has nothing to start.")?;
    let mut cmd = Command::new(&target);
    if let Some(dir) = target.parent() {
        cmd.current_dir(dir);
    }
    cmd.args(app.windows.as_ref().map(|w| w.args.clone()).unwrap_or_default());
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map_err(|e| e.to_string())
}

/// Runs a setup program or an .msi and waits for it.
pub fn run_installer(file: &Path, kind: &str, silent: Option<&[String]>) -> Result<(), String> {
    let status = if kind == "msi" {
        let mut c = Command::new("msiexec");
        c.arg("/i").arg(file);
        if let Some(args) = silent {
            c.args(args);
        }
        c.arg("/norestart");
        c.status()
    } else {
        let mut c = Command::new(file);
        if let Some(args) = silent {
            c.args(args);
        }
        c.status()
    }
    .map_err(|e| format!("Could not start the installer: {e}"))?;
    match status.code() {
        Some(0) | Some(3010) | Some(1641) => Ok(()),
        Some(1602) | Some(1223) => Err("The install was cancelled.".into()),
        Some(c) => Err(format!("The installer stopped with code {c}.")),
        None => Err("The installer stopped.".into()),
    }
}

struct UninstallEntry {
    version: String,
    location: Option<PathBuf>,
    icon: Option<PathBuf>,
    uninstall: Option<String>,
}

fn find_uninstall_entry(display_name: &str) -> Option<UninstallEntry> {
    let views = [
        (HKEY_CURRENT_USER, KEY_READ),
        (HKEY_LOCAL_MACHINE, KEY_READ | KEY_WOW64_64KEY),
        (HKEY_LOCAL_MACHINE, KEY_READ | KEY_WOW64_32KEY),
    ];
    for (hive, flags) in views {
        let Ok(base) = RegKey::predef(hive).open_subkey_with_flags(UNINSTALL, flags) else { continue };
        for name in base.enum_keys().flatten() {
            if name.starts_with("Bytestore.") {
                continue; // our own entries are not "found" copies
            }
            let Ok(k) = base.open_subkey_with_flags(&name, flags) else { continue };
            let dn: String = k.get_value("DisplayName").unwrap_or_default();
            if !dn.eq_ignore_ascii_case(display_name) && !dn.to_lowercase().starts_with(&format!("{} ", display_name.to_lowercase())) {
                continue;
            }
            let icon: Option<String> = k.get_value("DisplayIcon").ok();
            return Some(UninstallEntry {
                version: k.get_value("DisplayVersion").unwrap_or_default(),
                location: k.get_value::<String, _>("InstallLocation").ok().filter(|s| !s.is_empty()).map(PathBuf::from),
                icon: icon.map(|s| PathBuf::from(s.split(',').next().unwrap_or("").trim_matches('"'))),
                uninstall: k.get_value("QuietUninstallString").or_else(|_| k.get_value("UninstallString")).ok(),
            });
        }
    }
    None
}

/// After a setup program ran: what it installed, from its Settings → Apps entry.
pub fn installed_by_setup(app: &App, title: &str) -> Option<Found> {
    let w = app.windows.as_ref();
    let display = w.and_then(|w| w.uninstall_display_name.clone()).unwrap_or_else(|| title.to_string());
    let e = find_uninstall_entry(&display)?;
    let exe_hint = w.and_then(|w| w.exe.clone());
    let exe = match (&e.location, &exe_hint) {
        (Some(loc), Some(h)) if loc.join(h).exists() => Some(loc.join(h)),
        _ => e.icon.clone().filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("exe")) && p.exists()),
    };
    let exe = exe.or_else(|| {
        let loc = e.location.clone()?;
        find_entry(&loc, exe_hint.as_deref(), &|p| p.is_file() && is_main_exe(p)).map(|r| loc.join(r))
    })?;
    Some(Found {
        version: if e.version.is_empty() { "?".into() } else { e.version },
        dir: exe.parent()?.to_path_buf(),
        entry: exe.to_string_lossy().to_string(),
        kind: "installer".into(),
        package: None,
    })
}

/// Runs the app's own uninstaller (for apps installed by a setup program).
pub fn uninstall_with_setup(app: &App, title: &str) -> Result<(), String> {
    let display = app.windows.as_ref().and_then(|w| w.uninstall_display_name.clone()).unwrap_or_else(|| title.to_string());
    let e = find_uninstall_entry(&display).ok_or("This app's uninstaller was not found.")?;
    let cmdline = e.uninstall.ok_or("This app has no uninstaller.")?;
    let status = Command::new("cmd").arg("/C").raw_arg(&cmdline).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err("The uninstaller did not finish.".into()) }
}

pub fn detect(app: &App, own_root: &Path) -> Option<Found> {
    let w = app.windows.as_ref()?;
    if let Some(name) = &w.uninstall_display_name {
        if let Some(f) = installed_by_setup(app, name) {
            if !Path::new(&f.entry).starts_with(own_root) {
                return Some(Found { kind: "external".into(), ..f });
            }
        }
    }
    let hint = w.exe.clone()?;
    let home = dirs::home_dir()?;
    let mut roots: Vec<PathBuf> = ["Downloads", "Desktop", "Documents", "Games", "Igre"].iter().map(|d| home.join(d)).collect();
    roots.push(PathBuf::from(r"C:\Games"));
    if let Some(l) = dirs::data_local_dir() {
        roots.push(l.join("Programs"));
    }
    let hits = shallow_find(&roots, 3, &|e| e.file_name().to_string_lossy().eq_ignore_ascii_case(&hint));
    let best = hits.into_iter().find(|p| !p.starts_with(own_root))?;
    Some(Found {
        version: file_version(&best).unwrap_or_else(|| "?".into()),
        dir: best.parent()?.to_path_buf(),
        entry: best.file_name()?.to_string_lossy().to_string(),
        kind: "external".into(),
        package: None,
    })
}

fn file_version(exe: &Path) -> Option<String> {
    let p = exe.to_string_lossy().replace('\'', "''");
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &format!("(Get-Item -LiteralPath '{p}').VersionInfo.ProductVersion")])
        .creation_flags(0x0800_0000) // no console window
        .output()
        .ok()?;
    let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if v.chars().next().is_some_and(|c| c.is_ascii_digit()) { Some(v.split('.').take(3).collect::<Vec<_>>().join(".")) } else { None }
}

/// A 256 px PNG inside an ICO header (works on Windows Vista and newer).
pub fn png_to_ico(png: &Path, ico: &Path) -> std::io::Result<()> {
    let data = fs::read(png)?;
    let mut out = Vec::with_capacity(22 + data.len());
    out.extend_from_slice(&[0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0]);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&22u32.to_le_bytes());
    out.extend_from_slice(&data);
    fs::write(ico, out)
}

/// The accent color chosen in Windows settings.
pub fn system_accent() -> Option<String> {
    let k = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\DWM").ok()?;
    let v: u32 = k.get_value("AccentColor").ok()?;
    let (r, g, b) = (v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff);
    Some(format!("#{r:02x}{g:02x}{b:02x}"))
}

pub fn reveal(path: &Path) {
    let _ = Command::new("explorer").raw_arg(format!("/select,\"{}\"", path.display())).spawn();
}
