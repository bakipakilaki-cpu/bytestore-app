//! The install steps Windows, macOS and Linux share: unpack into a staging folder next to the
//! app's folder, add the marker, then swap folders (rolling back if the swap fails), so a failed
//! or cancelled update never breaks the version that is already installed.

use std::fs;
use std::path::{Path, PathBuf};

use super::{now_iso, os, InstallCtx};
use crate::extract;
use crate::records::{self, InstallRecord};

pub const TMP: &str = ".bytestore-tmp";

fn tmp_dir(root: &Path) -> PathBuf {
    root.join(TMP)
}

pub fn dir_size(dir: &Path) -> u64 {
    let mut total = 0;
    let Ok(list) = fs::read_dir(dir) else { return 0 };
    for e in list.flatten() {
        let Ok(t) = e.file_type() else { continue };
        if t.is_symlink() {
            continue;
        }
        if t.is_dir() {
            total += dir_size(&e.path());
        } else if let Ok(m) = e.metadata() {
            total += m.len();
        }
    }
    total
}

pub fn free_space(path: &Path) -> Option<u64> {
    let mut p = path.to_path_buf();
    while !p.exists() {
        p = p.parent()?.to_path_buf();
    }
    fs4::available_space(&p).ok()
}

/// Unpacks or copies the download into a fresh staging folder.
fn stage(ctx: &InstallCtx, stage: &Path) -> Result<(), String> {
    let kind = ctx.file.kind.as_str();
    fs::create_dir_all(stage).map_err(|e| e.to_string())?;
    match kind {
        "zip" => {
            if let Some(need) = extract::zip_unpacked_size(&ctx.download) {
                if free_space(stage).is_some_and(|free| free < need + 50_000_000) {
                    return Err(format!("Not enough free disk space. You need about {} MB.", need / 1_000_000 + 50));
                }
            }
            extract::unzip(&ctx.download, stage).map_err(|e| e.to_string())?;
        }
        "tar.gz" => {
            extract::untar_gz(&ctx.download, stage).map_err(|e| e.to_string())?;
        }
        "appimage" | "exe" => {
            let name = ctx
                .download
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "app".into());
            // Remove the "-<version>-<hash>" cache suffix: keep the release's own name.
            let name = name.split_once(".bytestore-").map(|(a, _)| a.to_string()).unwrap_or(name);
            let dest = stage.join(&name);
            fs::copy(&ctx.download, &dest).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&dest, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
            }
        }
        #[cfg(target_os = "macos")]
        "dmg" => os::copy_from_dmg(&ctx.download, stage)?,
        other => return Err(format!("Bytestore can't unpack '{other}' files here.")),
    }
    Ok(())
}

/// Installs a file kind that Bytestore unpacks itself (zip, tar.gz, AppImage, portable exe, dmg).
pub fn install_folder(ctx: &InstallCtx) -> Result<InstallRecord, String> {
    let id = &ctx.app.id;
    let root = &ctx.root;
    fs::create_dir_all(root).map_err(|e| format!("Can't create {}: {e}", root.display()))?;
    let tmp = tmp_dir(root);
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let stamp = chrono::Utc::now().timestamp_millis();
    let stage_dir = tmp.join(format!("{id}-{stamp}-new"));
    let result = (|| {
        stage(ctx, &stage_dir)?;
        let entry = os::prepare_stage(ctx, &stage_dir)?;
        records::write_marker(&stage_dir, id, ctx.version).map_err(|e| e.to_string())?;
        if let Some(icon) = &ctx.icon_png {
            let _ = fs::copy(icon, stage_dir.join(".bytestore-icon.png"));
            #[cfg(windows)]
            let _ = os::png_to_ico(icon, &stage_dir.join(".bytestore-icon.ico"));
        }
        // The folder the app lives in. An update keeps the old place.
        let final_dir = match &ctx.prev {
            Some(p) if p.kind == "folder" || p.kind == "appimage" => p.dir.clone().unwrap_or_else(|| root.join(id)),
            _ => root.join(id),
        };
        if final_dir.exists() && !records::has_marker(&final_dir, id) {
            return Err(format!(
                "{} already exists and was not made by Bytestore. Move it away and try again.",
                final_dir.display()
            ));
        }
        let old = tmp.join(format!("{id}-{stamp}-old"));
        if final_dir.exists() {
            fs::rename(&final_dir, &old).map_err(|e| format!("Can't replace the old version (is the app still open?): {e}"))?;
        }
        if let Err(e) = fs::rename(&stage_dir, &final_dir) {
            if old.exists() {
                let _ = fs::rename(&old, &final_dir); // roll back
            }
            return Err(format!("Install failed: {e}"));
        }
        if old.exists() {
            let _ = fs::remove_dir_all(&old);
        }
        Ok((final_dir, entry))
    })();
    if stage_dir.exists() {
        let _ = fs::remove_dir_all(&stage_dir);
    }
    let (dir, entry) = result?;
    let kind = if ctx.file.kind == "appimage" { "appimage" } else { "folder" };
    let mut rec = InstallRecord {
        id: id.clone(),
        version: ctx.version.to_string(),
        kind: kind.into(),
        size: dir_size(&dir),
        dir: Some(dir),
        entry: Some(entry),
        sha256: Some(ctx.file.sha256.clone()),
        installed_at: now_iso(),
        ..Default::default()
    };
    os::after_install(ctx, &mut rec)?;
    Ok(rec)
}

/// Removes leftovers of crashed installs (only Bytestore's own temp folder).
pub fn clean_tmp(root: &Path) {
    let tmp = tmp_dir(root);
    if let Ok(list) = fs::read_dir(&tmp) {
        for e in list.flatten() {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// Finds what to start inside an unpacked app: the hint from the catalog first,
/// else the most likely candidate near the top.
pub fn find_entry(stage: &Path, hint: Option<&str>, test: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    let mut best: Option<(usize, PathBuf)> = None;
    fn walk(base: &Path, d: &Path, depth: usize, hint: Option<&str>, test: &dyn Fn(&Path) -> bool, best: &mut Option<(usize, PathBuf)>) {
        let Ok(list) = fs::read_dir(d) else { return };
        let mut entries: Vec<_> = list.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let rel = p.strip_prefix(base).unwrap_or(&p).to_path_buf();
            if hint.is_some_and(|h| name == h) {
                *best = Some((0, rel));
                return;
            }
            if hint.is_none() || best.as_ref().is_none_or(|(s, _)| *s > 0) {
                if test(&p) {
                    let score = 1 + depth;
                    if best.as_ref().is_none_or(|(s, _)| score < *s) {
                        *best = Some((score, rel.clone()));
                    }
                }
            }
            if p.is_dir() && !name.ends_with(".app") && depth < 3 {
                walk(base, &p, depth + 1, hint, test, best);
                if best.as_ref().is_some_and(|(s, _)| *s == 0) {
                    return;
                }
            }
        }
    }
    walk(stage, stage, 0, hint, test, &mut best);
    best.map(|(_, p)| p)
}

/// Moves a copy Bytestore did not install to the Trash / Recycle Bin (never deletes it).
pub fn trash(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    trash::delete(path).map_err(|e| format!("Could not move {} to the Trash: {e}", path.display()))
}

/// Uninstalls an app Bytestore unpacked: removes shortcuts, system entries and the folder
/// (only when it has Bytestore's marker).
pub fn uninstall_folder(rec: &InstallRecord) -> Result<(), String> {
    os::before_uninstall(rec);
    remove_shortcuts(rec);
    if let Some(dir) = &rec.dir {
        records::remove_marked_dir(dir, &rec.id)?;
    }
    Ok(())
}

pub fn remove_shortcuts(rec: &InstallRecord) {
    for p in [&rec.desktop_shortcut, &rec.menu_shortcut].into_iter().flatten() {
        os::remove_shortcut(p);
    }
}
