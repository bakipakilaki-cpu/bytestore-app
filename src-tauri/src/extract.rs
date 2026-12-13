//! Unpacking zip and tar.gz files safely: no entry may land outside the target folder
//! (zip-slip), symlinks must point inside it, and a file may not grow past its declared size.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

#[derive(Debug)]
pub struct ExtractError(pub String);

impl std::fmt::Display for ExtractError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

fn bad(msg: impl Into<String>) -> ExtractError {
    ExtractError(msg.into())
}

impl From<io::Error> for ExtractError {
    fn from(e: io::Error) -> Self {
        ExtractError(e.to_string())
    }
}

/// A relative path with only normal parts (no "..", no root, no drive letter).
pub fn clean_relative(p: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Normal(x) => out.push(x),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() { None } else { Some(out) }
}

/// Where a symlink at `link_rel` (relative to the root) pointing at `target` would lead,
/// worked out without touching the disk. None if it leaves the root or is absolute.
pub fn link_target_inside(link_rel: &Path, target: &Path) -> Option<PathBuf> {
    if target.is_absolute() || target.as_os_str().is_empty() {
        return None;
    }
    let mut parts: Vec<std::ffi::OsString> =
        link_rel.parent().map(|p| p.components().map(|c| c.as_os_str().to_owned()).collect()).unwrap_or_default();
    for c in target.components() {
        match c {
            Component::Normal(x) => parts.push(x.to_owned()),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            _ => return None,
        }
    }
    Some(parts.iter().collect())
}

/// Checks that the real folder `dir` (after following any symlinks) is still inside `root`.
fn ensure_inside(root_real: &Path, dir: &Path) -> Result<(), ExtractError> {
    let real = fs::canonicalize(dir)?;
    if !real.starts_with(root_real) {
        return Err(bad("The archive tries to write outside its folder. Not installing it."));
    }
    Ok(())
}

fn skip_entry(rel: &Path) -> bool {
    rel.components().next().is_some_and(|c| c.as_os_str() == "__MACOSX")
        || rel.file_name().is_some_and(|n| n == ".DS_Store")
}

#[cfg(unix)]
fn make_symlink(target: &Path, at: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, at)
}

#[cfg(not(unix))]
fn make_symlink(_target: &Path, _at: &Path) -> io::Result<()> {
    // Windows apps do not need them; skipping is safer than following.
    Ok(())
}

#[cfg(unix)]
fn set_mode(p: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(p, fs::Permissions::from_mode(mode & 0o777));
}

#[cfg(not(unix))]
fn set_mode(_p: &Path, _mode: u32) {}

fn copy_limited(r: &mut impl Read, w: &mut impl Write, limit: u64) -> Result<u64, ExtractError> {
    let n = io::copy(&mut r.take(limit + 1), w)?;
    if n > limit {
        return Err(bad("An archive entry is bigger than it says. Not installing it."));
    }
    Ok(n)
}

/// Unpacks a zip into `dest` (created if missing). Returns the number of bytes written.
pub fn unzip(archive: &Path, dest: &Path) -> Result<u64, ExtractError> {
    fs::create_dir_all(dest)?;
    let root_real = fs::canonicalize(dest)?;
    let file = fs::File::open(archive)?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| bad(format!("Not a valid zip file: {e}")))?;
    let mut written = 0u64;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| bad(e.to_string()))?;
        let name = entry.enclosed_name().ok_or_else(|| bad("The archive has an unsafe file name. Not installing it."))?;
        let Some(rel) = clean_relative(&name) else { continue };
        if skip_entry(&rel) {
            continue;
        }
        let out = dest.join(&rel);
        let mode = entry.unix_mode().unwrap_or(0);
        if entry.is_dir() {
            fs::create_dir_all(&out)?;
            ensure_inside(&root_real, &out)?;
            continue;
        }
        let parent = out.parent().unwrap_or(dest);
        fs::create_dir_all(parent)?;
        ensure_inside(&root_real, parent)?;
        if mode & 0o170000 == 0o120000 {
            let mut target = String::new();
            entry.read_to_string(&mut target)?;
            let target = PathBuf::from(target.trim_end_matches('\0'));
            if link_target_inside(&rel, &target).is_none() {
                return Err(bad("The archive has a link that points outside its folder. Not installing it."));
            }
            let _ = fs::remove_file(&out);
            make_symlink(&target, &out)?;
            continue;
        }
        if out.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(bad("The archive overwrites a link. Not installing it."));
        }
        let declared = entry.size();
        let mut f = fs::File::create(&out)?;
        written += copy_limited(&mut entry, &mut f, declared)?;
        if mode != 0 {
            set_mode(&out, mode);
        }
    }
    Ok(written)
}

/// Unpacks a .tar.gz into `dest`.
pub fn untar_gz(archive: &Path, dest: &Path) -> Result<u64, ExtractError> {
    fs::create_dir_all(dest)?;
    let root_real = fs::canonicalize(dest)?;
    let gz = flate2::read::GzDecoder::new(fs::File::open(archive)?);
    let mut tar = tar::Archive::new(gz);
    let mut written = 0u64;
    for entry in tar.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let rel = clean_relative(&path).ok_or_else(|| bad("The archive has an unsafe file name. Not installing it."));
        let rel = match rel {
            Ok(r) => r,
            Err(e) => {
                if path.components().all(|c| matches!(c, Component::CurDir)) {
                    continue; // "./"
                }
                return Err(e);
            }
        };
        if skip_entry(&rel) {
            continue;
        }
        let out = dest.join(&rel);
        let kind = entry.header().entry_type();
        let mode = entry.header().mode().unwrap_or(0o644);
        if kind.is_dir() {
            fs::create_dir_all(&out)?;
            ensure_inside(&root_real, &out)?;
            continue;
        }
        let parent = out.parent().unwrap_or(dest);
        fs::create_dir_all(parent)?;
        ensure_inside(&root_real, parent)?;
        if kind.is_symlink() || kind.is_hard_link() {
            let target = entry.link_name()?.ok_or_else(|| bad("A link in the archive has no target."))?.into_owned();
            if kind.is_hard_link() {
                // Hard link names are relative to the archive root.
                let t = clean_relative(&target).ok_or_else(|| bad("The archive has a link that points outside its folder."))?;
                let src = dest.join(t);
                ensure_inside(&root_real, src.parent().unwrap_or(dest))?;
                let _ = fs::remove_file(&out);
                fs::hard_link(&src, &out)?;
            } else {
                if link_target_inside(&rel, &target).is_none() {
                    return Err(bad("The archive has a link that points outside its folder. Not installing it."));
                }
                let _ = fs::remove_file(&out);
                make_symlink(&target, &out)?;
            }
            continue;
        }
        if !kind.is_file() {
            continue; // devices, fifos: never needed by an app
        }
        if out.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(bad("The archive overwrites a link. Not installing it."));
        }
        let size = entry.header().size().unwrap_or(0);
        let mut f = fs::File::create(&out)?;
        written += copy_limited(&mut entry, &mut f, size)?;
        set_mode(&out, mode);
    }
    Ok(written)
}

/// Total unpacked size a zip says it has (to check free space before unpacking).
pub fn zip_unpacked_size(archive: &Path) -> Option<u64> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive).ok()?).ok()?;
    let mut total = 0u64;
    for i in 0..zip.len() {
        total = total.saturating_add(zip.by_index_raw(i).ok()?.size());
    }
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut z = zip::ZipWriter::new(fs::File::create(path).unwrap());
        for (name, data) in entries {
            z.start_file(*name, SimpleFileOptions::default()).unwrap();
            z.write_all(data).unwrap();
        }
        z.finish().unwrap();
    }

    #[test]
    fn unzips_normal_files() {
        let d = tempfile::tempdir().unwrap();
        let zp = d.path().join("a.zip");
        make_zip(&zp, &[("app/readme.txt", b"hi"), ("app/bin/run", b"x"), ("__MACOSX/app/._x", b"junk")]);
        let out = d.path().join("out");
        unzip(&zp, &out).unwrap();
        assert_eq!(fs::read(out.join("app/readme.txt")).unwrap(), b"hi");
        assert!(out.join("app/bin/run").exists());
        assert!(!out.join("__MACOSX").exists());
    }

    #[test]
    fn refuses_zip_slip() {
        let d = tempfile::tempdir().unwrap();
        let zp = d.path().join("evil.zip");
        // The zip writer keeps raw names, so this is a real zip-slip archive.
        make_zip(&zp, &[("../../escaped.txt", b"bad")]);
        let out = d.path().join("out");
        assert!(unzip(&zp, &out).is_err());
        assert!(!d.path().join("escaped.txt").exists());
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_out() {
        let d = tempfile::tempdir().unwrap();
        let zp = d.path().join("link.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&zp).unwrap());
        z.add_symlink("app/evil", "../../../etc", SimpleFileOptions::default()).unwrap();
        z.finish().unwrap();
        assert!(unzip(&zp, &d.path().join("out")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_inside_symlinks() {
        // macOS app bundles use links like Versions/Current -> A
        let d = tempfile::tempdir().unwrap();
        let zp = d.path().join("ok.zip");
        let mut z = zip::ZipWriter::new(fs::File::create(&zp).unwrap());
        z.start_file("F.framework/Versions/A/lib", SimpleFileOptions::default()).unwrap();
        z.write_all(b"lib").unwrap();
        z.add_symlink("F.framework/Versions/Current", "A", SimpleFileOptions::default()).unwrap();
        z.finish().unwrap();
        let out = d.path().join("out");
        unzip(&zp, &out).unwrap();
        assert_eq!(fs::read(out.join("F.framework/Versions/Current/lib")).unwrap(), b"lib");
    }

    #[test]
    fn link_targets() {
        assert!(link_target_inside(Path::new("a/b/link"), Path::new("../c")).is_some());
        assert!(link_target_inside(Path::new("a/link"), Path::new("../../x")).is_none());
        assert!(link_target_inside(Path::new("link"), Path::new("/etc/passwd")).is_none());
    }

    #[test]
    fn untars_and_refuses_slip() {
        let d = tempfile::tempdir().unwrap();
        let tp = d.path().join("a.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(fs::File::create(&tp).unwrap(), flate2::Compression::fast());
            let mut t = tar::Builder::new(gz);
            let mut h = tar::Header::new_gnu();
            h.set_size(2);
            h.set_mode(0o755);
            h.set_cksum();
            t.append_data(&mut h, "app/run", &b"hi"[..]).unwrap();
            t.into_inner().unwrap().finish().unwrap();
        }
        let out = d.path().join("out");
        untar_gz(&tp, &out).unwrap();
        assert_eq!(fs::read(out.join("app/run")).unwrap(), b"hi");

        let evil = d.path().join("evil.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(fs::File::create(&evil).unwrap(), flate2::Compression::fast());
            let mut t = tar::Builder::new(gz);
            let mut h = tar::Header::new_gnu();
            h.set_size(3);
            // Write the bad name straight into the header (the builder would refuse "..").
            h.as_gnu_mut().unwrap().name[..14].copy_from_slice(b"../escaped.txt");
            h.set_cksum();
            t.append(&h, &b"bad"[..]).unwrap();
            t.into_inner().unwrap().finish().unwrap();
        }
        assert!(untar_gz(&evil, &d.path().join("out2")).is_err());
        assert!(!d.path().join("escaped.txt").exists());
    }
}
