//! The store's data: parsing, checking and picking the right file for this device.
//! Format: docs/CATALOG.md (schema 1).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::version;

pub const SCHEMA: u32 = 1;

/// Text shown to people, by language ("en", "sr").
pub type L10n = BTreeMap<String, String>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Catalog {
    pub schema: u32,
    pub generated: Option<String>,
    pub site: Option<String>,
    pub store: Option<StoreInfo>,
    pub categories: Vec<Category>,
    pub featured: Vec<String>,
    pub apps: Vec<App>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StoreInfo {
    pub name: Option<String>,
    pub repo: Option<String>,
    pub page: Option<String>,
    pub discord: Option<String>,
    pub latest: Option<String>,
    pub files: BTreeMap<String, OneOrMany<FileEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Category {
    pub id: String,
    pub name: L10n,
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct App {
    pub id: String,
    pub name: L10n,
    pub developer: String,
    pub icon: String,
    pub screenshots: Vec<String>,
    pub summary: L10n,
    pub description: L10n,
    pub categories: Vec<String>,
    pub links: BTreeMap<String, String>,
    pub added: Option<String>,
    pub updated: Option<String>,
    pub android: Option<AndroidInfo>,
    pub macos: Option<MacInfo>,
    pub windows: Option<WinInfo>,
    pub linux: Option<LinuxInfo>,
    pub web: Option<WebInfo>,
    pub versions: Vec<Version>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AndroidInfo {
    pub package: String,
    pub signer_sha256: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MacInfo {
    pub bundle_id: Option<String>,
    pub app: Option<String>,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WinInfo {
    pub exe: Option<String>,
    pub uninstall_display_name: Option<String>,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LinuxInfo {
    pub exe: Option<String>,
    pub desktop_id: Option<String>,
    pub deb_package: Option<String>,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WebInfo {
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Version {
    pub version: String,
    pub date: Option<String>,
    pub channel: Option<String>,
    pub notes: L10n,
    pub files: BTreeMap<String, OneOrMany<FileEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FileEntry {
    pub url: String,
    pub size: u64,
    pub sha256: String,
    pub kind: String,
    pub arch: Option<String>,
    pub abi: Option<Vec<String>>,
    pub min_sdk: Option<u32>,
    #[serde(rename = "minOS")]
    pub min_os: Option<String>,
    pub silent_args: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum OneOrMany<T> {
    One(T),
    Many(Vec<T>),
}

impl<T> Default for OneOrMany<T> {
    fn default() -> Self {
        OneOrMany::Many(Vec::new())
    }
}

impl<T: Clone> OneOrMany<T> {
    pub fn to_vec(&self) -> Vec<T> {
        match self {
            OneOrMany::One(x) => vec![x.clone()],
            OneOrMany::Many(v) => v.clone(),
        }
    }
}

/// What the device is, for picking files.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// "android" | "windows" | "macos" | "linux"
    pub os: String,
    /// "x64" | "arm64" | "x86" | "arm"
    pub arch: String,
    /// Android: supported ABIs, best first.
    pub abis: Vec<String>,
    /// Android API level.
    pub sdk: u32,
    /// macOS version like "14.5".
    pub os_version: String,
}

impl Device {
    pub fn this() -> Self {
        let os = match std::env::consts::OS {
            "macos" => "macos",
            "windows" => "windows",
            "android" => "android",
            _ => "linux",
        };
        let arch = match std::env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            "x86" => "x86",
            "arm" => "arm",
            other => other,
        };
        Device { os: os.into(), arch: arch.into(), abis: vec![], sdk: 0, os_version: String::new() }
    }
}

pub fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

fn valid_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}

/// https only. Plain http is allowed only for a local test server when `allow_local_http` is on.
pub fn valid_url(u: &str, allow_local_http: bool) -> bool {
    match url::Url::parse(u) {
        Ok(p) => match p.scheme() {
            "https" => p.host_str().is_some(),
            "http" => {
                allow_local_http
                    && matches!(p.host_str(), Some("127.0.0.1") | Some("localhost") | Some("10.0.2.2"))
            }
            _ => false,
        },
        Err(_) => false,
    }
}

const KINDS: &[(&str, &[&str])] = &[
    ("android", &["apk"]),
    ("windows", &["zip", "exe", "exe-installer", "msi"]),
    ("macos", &["zip", "dmg"]),
    ("linux", &["appimage", "tar.gz", "zip", "deb"]),
];

fn kind_ok(platform: &str, kind: &str) -> bool {
    KINDS.iter().any(|(p, ks)| *p == platform && ks.contains(&kind))
}

fn clean_file(platform: &str, f: &FileEntry, allow_local_http: bool) -> Option<FileEntry> {
    if !valid_url(&f.url, allow_local_http) || !valid_sha(&f.sha256) {
        return None;
    }
    let kind = f.kind.to_ascii_lowercase();
    if !kind_ok(platform, &kind) {
        return None;
    }
    let mut f = f.clone();
    f.sha256 = f.sha256.to_ascii_lowercase();
    f.kind = kind;
    Some(f)
}

fn clean_files(
    files: &BTreeMap<String, OneOrMany<FileEntry>>,
    allow_local_http: bool,
) -> BTreeMap<String, OneOrMany<FileEntry>> {
    let mut out = BTreeMap::new();
    for (platform, list) in files {
        let good: Vec<FileEntry> =
            list.to_vec().iter().filter_map(|f| clean_file(platform, f, allow_local_http)).collect();
        if !good.is_empty() {
            out.insert(platform.clone(), OneOrMany::Many(good));
        }
    }
    out
}

/// Parses catalog JSON and drops anything unsafe or unusable: unknown schema, bad ids,
/// non-https links, files without a proper SHA-256. Versions end up newest first.
pub fn parse(json: &str, allow_local_http: bool) -> Result<Catalog, String> {
    let raw: Catalog = serde_json::from_str(json).map_err(|e| format!("catalog is not valid JSON: {e}"))?;
    if raw.schema != SCHEMA {
        return Err(format!("unknown catalog schema {}", raw.schema));
    }
    let mut cat = raw;
    let mut seen = std::collections::HashSet::new();
    cat.apps.retain(|a| valid_id(&a.id) && seen.insert(a.id.clone()));
    for app in &mut cat.apps {
        if !app.icon.is_empty() && !valid_url(&app.icon, allow_local_http) {
            app.icon.clear();
        }
        app.screenshots.retain(|s| valid_url(s, allow_local_http));
        app.links.retain(|_, v| valid_url(v, false));
        if let Some(w) = &app.web {
            if !valid_url(&w.url, false) {
                app.web = None;
            }
        }
        if let Some(a) = &mut app.android {
            a.signer_sha256 = a.signer_sha256.iter().map(|s| normalize_fingerprint(s)).filter(|s| s.len() == 64).collect();
        }
        app.versions.retain(|v| version::is_valid(&v.version));
        for v in &mut app.versions {
            v.files = clean_files(&v.files, allow_local_http);
        }
        app.versions.sort_by(|a, b| version::compare(&b.version, &a.version));
        app.versions.dedup_by(|a, b| a.version == b.version);
    }
    if let Some(store) = &mut cat.store {
        store.files = clean_files(&store.files, allow_local_http);
        if let Some(d) = &store.discord {
            if !valid_url(d, false) {
                store.discord = None;
            }
        }
    }
    cat.categories.retain(|c| valid_id(&c.id));
    cat.featured.retain(|id| valid_id(id));
    Ok(cat)
}

/// "AB:CD:..." or "abcd..." -> 64 lowercase hex characters.
pub fn normalize_fingerprint(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii_hexdigit()).collect::<String>().to_ascii_lowercase()
}

fn arch_rank(device: &Device, file_arch: Option<&str>) -> Option<u8> {
    let a = match file_arch {
        None => return Some(1),
        Some(a) => a.to_ascii_lowercase(),
    };
    let a = match a.as_str() {
        "x86_64" | "amd64" | "x64" => "x64",
        "aarch64" | "arm64" => "arm64",
        "universal" | "any" | "all" => "universal",
        "x86" | "i686" | "ia32" => "x86",
        other => other,
    }
    .to_string();
    if a == device.arch {
        return Some(0);
    }
    if a == "universal" {
        return Some(1);
    }
    // Apple silicon runs Intel apps (Rosetta) and Windows on ARM runs x64 apps, as a last choice.
    if device.arch == "arm64" && a == "x64" && (device.os == "macos" || device.os == "windows") {
        return Some(3);
    }
    if device.arch == "x64" && a == "x86" && device.os == "windows" {
        return Some(2);
    }
    None
}

fn kind_rank(os: &str, kind: &str) -> u8 {
    let order: &[&str] = match os {
        "windows" => &["zip", "exe", "exe-installer", "msi"],
        "macos" => &["zip", "dmg"],
        "linux" => &["appimage", "tar.gz", "zip", "deb"],
        _ => &["apk"],
    };
    order.iter().position(|k| *k == kind).unwrap_or(9) as u8
}

/// Picks the best file of a version for this device, or None if there is none.
pub fn pick_file(files: &BTreeMap<String, OneOrMany<FileEntry>>, device: &Device) -> Option<FileEntry> {
    let list = files.get(&device.os)?.to_vec();
    let mut best: Option<((u8, u8), FileEntry)> = None;
    for f in list {
        let rank = if device.os == "android" {
            if let Some(min) = f.min_sdk {
                if device.sdk != 0 && device.sdk < min {
                    continue;
                }
            }
            match &f.abi {
                None => (5, 0),
                Some(abis) if abis.is_empty() => (5, 0),
                Some(abis) => {
                    // The device's own order says which ABI is best.
                    match device.abis.iter().position(|d| abis.iter().any(|a| a == d)) {
                        Some(p) => (p as u8, (abis.len() > 1) as u8),
                        None if device.abis.is_empty() => (6, 0),
                        None => continue,
                    }
                }
            }
        } else {
            if device.os == "macos" {
                if let Some(min) = &f.min_os {
                    if !device.os_version.is_empty()
                        && version::compare(&device.os_version, min) == std::cmp::Ordering::Less
                    {
                        continue;
                    }
                }
            }
            match arch_rank(device, f.arch.as_deref()) {
                Some(r) => (r, kind_rank(&device.os, &f.kind)),
                None => continue,
            }
        };
        if best.as_ref().is_none_or(|(r, _)| rank < *r) {
            best = Some((rank, f));
        }
    }
    best.map(|(_, f)| f)
}

impl Catalog {
    pub fn app(&self, id: &str) -> Option<&App> {
        self.apps.iter().find(|a| a.id == id)
    }
}

impl App {
    pub fn latest_for(&self, device: &Device, include_beta: bool) -> Option<(&Version, FileEntry)> {
        self.versions.iter().find_map(|v| {
            let beta = v.channel.as_deref().is_some_and(|c| c != "stable");
            if beta && !include_beta {
                return None;
            }
            pick_file(&v.files, device).map(|f| (v, f))
        })
    }

    pub fn version(&self, v: &str) -> Option<&Version> {
        self.versions.iter().find(|x| x.version == v)
    }

    pub fn title(&self, lang: &str) -> String {
        text(&self.name, lang).unwrap_or_else(|| self.id.clone())
    }
}

pub fn text(t: &L10n, lang: &str) -> Option<String> {
    t.get(lang).or_else(|| t.get("en")).or_else(|| t.values().next()).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHA: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    fn sample() -> String {
        format!(
            r#"{{
          "schema": 1,
          "apps": [
            {{ "id": "good-app", "name": {{"en": "Good", "sr": "Dobra"}},
               "icon": "http://evil.example/icon.png",
               "versions": [
                 {{ "version": "1.2.0", "files": {{
                    "macos": [{{"url": "https://x.test/a-arm.zip", "size": 10, "sha256": "{SHA}", "kind": "zip", "arch": "arm64"}},
                              {{"url": "https://x.test/a-uni.zip", "size": 10, "sha256": "{SHA}", "kind": "zip", "arch": "universal"}}],
                    "windows": {{"url": "http://x.test/a.zip", "size": 10, "sha256": "{SHA}", "kind": "zip"}},
                    "linux": {{"url": "https://x.test/a.AppImage", "size": 10, "sha256": "short", "kind": "appimage"}},
                    "android": [{{"url": "https://x.test/a-arm.apk", "size": 1, "sha256": "{SHA}", "kind": "apk", "abi": ["arm64-v8a"], "minSdk": 26}},
                                {{"url": "https://x.test/a-x86.apk", "size": 1, "sha256": "{SHA}", "kind": "apk", "abi": ["x86_64"]}}]
                 }} }},
                 {{ "version": "1.10.0", "files": {{}} }},
                 {{ "version": "../../etc", "files": {{}} }}
               ] }},
            {{ "id": "../bad", "name": {{"en": "Bad"}} }},
            {{ "id": "good-app", "name": {{"en": "Duplicate"}} }}
          ]
        }}"#
        )
    }

    #[test]
    fn parses_and_cleans() {
        let c = parse(&sample(), false).unwrap();
        assert_eq!(c.apps.len(), 1, "bad id and duplicate id are dropped");
        let a = &c.apps[0];
        assert!(a.icon.is_empty(), "http icon is dropped");
        let vs: Vec<&str> = a.versions.iter().map(|v| v.version.as_str()).collect();
        assert_eq!(vs, ["1.10.0", "1.2.0"], "newest first, unsafe version dropped");
        let files = &a.versions[1].files;
        assert!(files.get("windows").is_none(), "http file dropped");
        assert!(files.get("linux").is_none(), "file without a real sha256 dropped");
        assert_eq!(files.get("macos").unwrap().to_vec().len(), 2);
    }

    #[test]
    fn unknown_schema_is_refused() {
        assert!(parse(r#"{"schema": 2, "apps": []}"#, false).is_err());
        assert!(parse("not json", false).is_err());
    }

    #[test]
    fn picks_arch_and_abi() {
        let c = parse(&sample(), false).unwrap();
        let files = &c.apps[0].versions[1].files;
        let mac_arm = Device { os: "macos".into(), arch: "arm64".into(), abis: vec![], sdk: 0, os_version: "14.0".into() };
        assert!(pick_file(files, &mac_arm).unwrap().url.ends_with("a-arm.zip"));
        let mac_x64 = Device { arch: "x64".into(), ..mac_arm.clone() };
        assert!(pick_file(files, &mac_x64).unwrap().url.ends_with("a-uni.zip"));
        let phone = Device { os: "android".into(), arch: "arm64".into(), abis: vec!["arm64-v8a".into(), "armeabi-v7a".into()], sdk: 34, os_version: String::new() };
        assert!(pick_file(files, &phone).unwrap().url.ends_with("a-arm.apk"));
        let old_phone = Device { sdk: 24, ..phone.clone() };
        assert!(pick_file(files, &old_phone).is_none(), "minSdk is respected");
        let emulator = Device { abis: vec!["x86_64".into()], ..phone };
        assert!(pick_file(files, &emulator).unwrap().url.ends_with("a-x86.apk"));
        let linux = Device { os: "linux".into(), arch: "x64".into(), abis: vec![], sdk: 0, os_version: String::new() };
        assert!(pick_file(files, &linux).is_none());
    }

    #[test]
    fn local_http_only_when_allowed() {
        assert!(!valid_url("http://127.0.0.1:8080/a.zip", false));
        assert!(valid_url("http://127.0.0.1:8080/a.zip", true));
        assert!(!valid_url("http://example.com/a.zip", true));
        assert!(!valid_url("file:///etc/passwd", true));
        assert!(valid_url("https://github.com/a/b/releases/download/v1/a.zip", false));
    }

    #[test]
    fn fingerprints() {
        assert_eq!(normalize_fingerprint("AB:cd:01"), "abcd01");
    }
}
