//! The store engine: catalog, install records, the download/install queue, automatic
//! updates, launching and play time. The web view only ever sees snapshots of this state.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{watch, Notify};

use crate::catalog::{self, App, Catalog, Device, FileEntry};
use crate::download::{self, Control, DlError, Limiter};
use crate::records::{self, InstallRecord, Records, Settings};
use crate::version;

pub const DEFAULT_CATALOG_URL: &str = "https://popovicbranko.com/api/catalog.json";
const FALLBACK: &str = include_str!("../catalog.fallback.json");

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u64,
    pub app_id: String,
    pub version: String,
    /// "install" | "update" | "downgrade" | "repair"
    pub action: String,
    /// "queued" | "waiting" | "downloading" | "verifying" | "installing" | "paused" | "failed" | "done"
    pub state: String,
    pub done: u64,
    pub total: u64,
    pub speed: f64,
    pub error: Option<String>,
    pub auto: bool,
    pub pin: bool,
    /// Install on this Android emulator (adb serial) instead of this computer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Avail {
    /// Newest version with a file for this device.
    pub latest: Option<String>,
    pub latest_size: u64,
    /// Every version with a file for this device, newest first.
    pub versions: Vec<AvailVersion>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AvailVersion {
    pub version: String,
    pub size: u64,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoreUpdate {
    /// "idle" | "checking" | "latest" | "available" | "waiting" | "downloading" | "ready" | "error" | "unsupported"
    pub state: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub device: Device,
    pub app_version: String,
    pub settings: Settings,
    pub catalog: Catalog,
    pub catalog_source: String,
    pub catalog_fetched: Option<String>,
    pub online: bool,
    pub records: Records,
    pub jobs: Vec<Job>,
    pub avail: BTreeMap<String, Avail>,
    pub running: Vec<String>,
    pub store_update: StoreUpdate,
    pub install_dir: String,
    pub missing: Vec<String>,
    pub emulator: crate::emulator::EmuState,
}

#[derive(Serialize, Deserialize, Default)]
struct CatalogCache {
    etag: Option<String>,
    fetched: Option<String>,
    body: String,
}

pub struct Paths {
    pub data: PathBuf,
    pub downloads: PathBuf,
    pub icons: PathBuf,
}

pub struct Engine {
    pub app: AppHandle,
    pub paths: Paths,
    pub settings: Mutex<Settings>,
    pub catalog: RwLock<Catalog>,
    catalog_meta: Mutex<(String, Option<String>, Option<String>)>, // source, fetched, etag
    pub records: Mutex<Records>,
    pub jobs: Mutex<Vec<Job>>,
    ctls: Mutex<HashMap<u64, watch::Sender<Control>>>,
    next_id: AtomicU64,
    wake: Notify,
    pub device: RwLock<Device>,
    pub online: AtomicBool,
    pub limiter: Arc<Limiter>,
    pub client: reqwest::Client,
    pub running: Mutex<HashMap<String, Instant>>,
    pub store_update: Mutex<StoreUpdate>,
    pub missing: Mutex<Vec<String>>,
    emit_due: AtomicBool,
    progress_due: AtomicBool,
    pub allow_local_http: bool,
    pub catalog_url: String,
    pub pending_link: Mutex<Option<serde_json::Value>>,
    pub emu: Mutex<crate::emulator::EmuState>,
    emu_mem: Mutex<crate::emulator::EmuMemory>,
    emu_busy: AtomicBool,
    #[cfg(desktop)]
    pub pending_update: Mutex<Option<tauri_plugin_updater::Update>>,
}

fn sha8(s: &str) -> &str {
    &s[..8.min(s.len())]
}

impl Engine {
    pub fn new(app: AppHandle) -> Arc<Self> {
        let path = app.path();
        let data = path.app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("bytestore"));
        let cache = path.app_cache_dir().unwrap_or_else(|_| data.join("cache"));
        let paths = Paths { downloads: cache.join("downloads"), icons: cache.join("icons"), data };
        let _ = std::fs::create_dir_all(&paths.data);
        let settings: Settings = records::read_json(&paths.data.join("settings.json"));
        let records: Records = records::read_json(&paths.data.join("installs.json"));
        let emu_mem: crate::emulator::EmuMemory = records::read_json(&paths.data.join("emulator.json"));
        let mut jobs: Vec<Job> = records::read_json(&paths.data.join("jobs.json"));
        // Unfinished work from last time continues (downloads resume where they stopped).
        jobs.retain(|j| !matches!(j.state.as_str(), "done" | "failed"));
        for j in &mut jobs {
            if j.state != "paused" {
                j.state = "queued".into();
            }
            j.speed = 0.0;
        }
        let next_id = jobs.iter().map(|j| j.id).max().unwrap_or(0) + 1;
        // A test catalog can be used in debug builds (BYTESTORE_CATALOG=http://127.0.0.1:...).
        let override_url = if cfg!(debug_assertions) { std::env::var("BYTESTORE_CATALOG").ok() } else { None };
        let allow_local_http = override_url.as_deref().is_some_and(|u| u.starts_with("http://"));
        let catalog_url = override_url.unwrap_or_else(|| DEFAULT_CATALOG_URL.to_string());

        let limiter = Arc::new(Limiter::default());
        limiter.rate.store(settings.speed_limit_kbps * 1024, Ordering::Relaxed);

        let mut device = Device::this();
        #[cfg(target_os = "macos")]
        {
            if let Ok(out) = std::process::Command::new("sw_vers").arg("-productVersion").output() {
                device.os_version = String::from_utf8_lossy(&out.stdout).trim().to_string();
            }
        }
        #[cfg(target_os = "android")]
        {
            if let Ok(info) = crate::mobile::device_info(&app) {
                device.sdk = info.sdk;
                device.abis = info.abis;
            }
        }

        let engine = Arc::new(Engine {
            app,
            paths,
            settings: Mutex::new(settings),
            catalog: RwLock::new(Catalog::default()),
            catalog_meta: Mutex::new(("bundled".into(), None, None)),
            records: Mutex::new(records),
            jobs: Mutex::new(jobs),
            ctls: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(next_id),
            wake: Notify::new(),
            device: RwLock::new(device),
            online: AtomicBool::new(true),
            limiter,
            client: download::client(),
            running: Mutex::new(HashMap::new()),
            store_update: Mutex::new(StoreUpdate { state: "idle".into(), ..Default::default() }),
            missing: Mutex::new(vec![]),
            emit_due: AtomicBool::new(false),
            progress_due: AtomicBool::new(false),
            allow_local_http,
            catalog_url,
            pending_link: Mutex::new(None),
            emu: Mutex::new(crate::emulator::EmuState { supported: cfg!(desktop), ..Default::default() }),
            emu_mem: Mutex::new(emu_mem),
            emu_busy: AtomicBool::new(false),
            #[cfg(desktop)]
            pending_update: Mutex::new(None),
        });
        engine.load_cached_catalog();
        engine
    }

    // ---------- small helpers ----------

    pub fn lang(&self) -> String {
        let l = self.settings.lock().unwrap().language.clone();
        if l.is_empty() {
            let sys = tauri_plugin_os::locale().unwrap_or_default().to_lowercase();
            if ["sr", "hr", "bs", "sh", "cnr"].iter().any(|p| sys.starts_with(p)) { "sr".into() } else { "en".into() }
        } else {
            l
        }
    }

    pub fn t(&self, en: &str, sr: &str) -> String {
        if self.lang() == "sr" { sr.into() } else { en.into() }
    }

    pub fn install_root(&self) -> PathBuf {
        let s = self.settings.lock().unwrap();
        #[cfg(desktop)]
        {
            s.install_dir.clone().unwrap_or_else(|| crate::platform::os::default_root(s.system_applications))
        }
        #[cfg(mobile)]
        {
            let _ = &s;
            self.paths.data.join("apps")
        }
    }

    fn save_records(&self) {
        let r = self.records.lock().unwrap().clone();
        if let Err(e) = records::write_json(&self.paths.data.join("installs.json"), &r) {
            log::error!("saving installs.json: {e}");
        }
    }

    fn save_jobs(&self) {
        let j: Vec<Job> = self.jobs.lock().unwrap().iter().filter(|j| !matches!(j.state.as_str(), "done" | "failed")).cloned().collect();
        let _ = records::write_json(&self.paths.data.join("jobs.json"), &j);
    }

    pub fn save_settings(&self) {
        let s = self.settings.lock().unwrap().clone();
        let _ = records::write_json(&self.paths.data.join("settings.json"), &s);
    }

    /// Sends a full snapshot to the window soon (several changes in a row are sent once).
    pub fn changed(self: &Arc<Self>) {
        if self.emit_due.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(80)).await;
            me.emit_due.store(false, Ordering::SeqCst);
            let _ = me.app.emit("state", me.snapshot());
        });
    }

    /// Sends only the queue (at most five times a second) while downloads run.
    fn progress(self: &Arc<Self>) {
        if self.progress_due.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            me.progress_due.store(false, Ordering::SeqCst);
            let jobs = me.jobs.lock().unwrap().clone();
            let _ = me.app.emit("jobs", &jobs);
            me.taskbar_progress(&jobs);
        });
    }

    fn taskbar_progress(&self, jobs: &[Job]) {
        #[cfg(desktop)]
        if let Some(w) = self.app.get_webview_window("main") {
            use tauri::window::{ProgressBarState, ProgressBarStatus};
            let active: Vec<&Job> = jobs.iter().filter(|j| j.state == "downloading" || j.state == "installing").collect();
            let state = if active.is_empty() {
                ProgressBarState { status: Some(ProgressBarStatus::None), progress: None }
            } else {
                let (d, t) = active.iter().fold((0u64, 0u64), |(d, t), j| (d + j.done, t + j.total));
                let pct = if t > 0 { (d * 100 / t).min(100) } else { 0 };
                let status = if active.iter().any(|j| j.state == "installing") { ProgressBarStatus::Indeterminate } else { ProgressBarStatus::Normal };
                ProgressBarState { status: Some(status), progress: Some(pct) }
            };
            let _ = w.set_progress_bar(state);
        }
        #[cfg(mobile)]
        let _ = jobs;
    }

    pub fn notify(&self, title: &str, body: &str) {
        if !self.settings.lock().unwrap().notifications {
            return;
        }
        // Only when the window is not in front: the window shows its own messages.
        #[cfg(desktop)]
        if let Some(w) = self.app.get_webview_window("main") {
            if w.is_focused().unwrap_or(false) {
                return;
            }
        }
        use tauri_plugin_notification::NotificationExt;
        let _ = self.app.notification().builder().title(title).body(body).show();
    }

    fn toast(&self, kind: &str, text: &str, app_id: Option<&str>) {
        let _ = self.app.emit("toast", serde_json::json!({ "kind": kind, "text": text, "appId": app_id }));
    }

    // ---------- catalog ----------

    fn load_cached_catalog(&self) {
        let cache: CatalogCache = records::read_json(&self.paths.data.join("catalog-cache.json"));
        let bundled = catalog::parse(FALLBACK, false).ok();
        if !cache.body.is_empty() {
            if let Ok(c) = catalog::parse(&cache.body, self.allow_local_http) {
                // A saved copy older than the one built into this version is out of date
                // (for example after an app update): use the built-in one then.
                let newer_bundled = bundled.as_ref().is_some_and(|b| b.generated.is_some() && b.generated > c.generated);
                if !newer_bundled {
                    *self.catalog.write().unwrap() = c;
                    *self.catalog_meta.lock().unwrap() = ("cache".into(), cache.fetched, cache.etag);
                    return;
                }
            }
        }
        match bundled.ok_or("bundled catalog does not parse") {
            Ok(c) => *self.catalog.write().unwrap() = c,
            Err(e) => log::error!("bundled catalog: {e}"),
        }
    }

    /// Fetches the catalog (ETag-cached). Keeps the last good copy when offline or broken.
    pub async fn refresh_catalog(self: &Arc<Self>) -> Result<bool, String> {
        let etag = self.catalog_meta.lock().unwrap().2.clone();
        let mut req = self.client.get(&self.catalog_url).header("Accept", "application/json").timeout(Duration::from_secs(20));
        if let Some(e) = &etag {
            let source = self.catalog_meta.lock().unwrap().0.clone();
            if source == "cache" || source == "network" {
                req = req.header("If-None-Match", e);
            }
        }
        let res = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                self.online.store(false, Ordering::Relaxed);
                self.changed();
                return Err(format!("offline: {e}"));
            }
        };
        self.online.store(true, Ordering::Relaxed);
        let now = crate::platform::now_iso();
        if res.status().as_u16() == 304 {
            let mut m = self.catalog_meta.lock().unwrap();
            m.0 = "network".into();
            m.1 = Some(now);
            drop(m);
            self.changed();
            return Ok(false);
        }
        if !res.status().is_success() {
            return Err(format!("catalog HTTP {}", res.status().as_u16()));
        }
        let new_etag = res.headers().get("etag").and_then(|v| v.to_str().ok()).map(String::from);
        let body = res.text().await.map_err(|e| e.to_string())?;
        let parsed = catalog::parse(&body, self.allow_local_http)?;
        *self.catalog.write().unwrap() = parsed;
        *self.catalog_meta.lock().unwrap() = ("network".into(), Some(now.clone()), new_etag.clone());
        let _ = records::write_json(&self.paths.data.join("catalog-cache.json"), &CatalogCache { etag: new_etag, fetched: Some(now), body });
        self.changed();
        Ok(true)
    }

    pub fn avail(&self) -> BTreeMap<String, Avail> {
        let device = self.device.read().unwrap().clone();
        let beta = self.settings.lock().unwrap().include_beta;
        let cat = self.catalog.read().unwrap();
        cat.apps
            .iter()
            .map(|a| {
                let versions: Vec<AvailVersion> = a
                    .versions
                    .iter()
                    .filter_map(|v| catalog::pick_file(&v.files, &device).map(|f| AvailVersion { version: v.version.clone(), size: f.size, kind: f.kind }))
                    .collect();
                let latest = a.latest_for(&device, beta).map(|(v, f)| (v.version.clone(), f.size));
                (a.id.clone(), Avail { latest_size: latest.as_ref().map(|l| l.1).unwrap_or(0), latest: latest.map(|l| l.0), versions })
            })
            .collect()
    }

    pub fn snapshot(&self) -> Snapshot {
        // Every lock is taken and dropped on its own line: guards in one struct literal would
        // all live to the end of it, and avail() / install_root() lock settings again.
        let (source, fetched, _) = self.catalog_meta.lock().unwrap().clone();
        let device = self.device.read().unwrap().clone();
        let settings = self.settings.lock().unwrap().clone();
        let catalog = self.catalog.read().unwrap().clone();
        let records = self.records.lock().unwrap().clone();
        let jobs = self.jobs.lock().unwrap().clone();
        let avail = self.avail();
        let running = self.running.lock().unwrap().keys().cloned().collect();
        let store_update = self.store_update.lock().unwrap().clone();
        let install_dir = self.install_root().to_string_lossy().to_string();
        let missing = self.missing.lock().unwrap().clone();
        let emulator = self.emu.lock().unwrap().clone();
        Snapshot {
            device,
            app_version: self.app.package_info().version.to_string(),
            settings,
            catalog,
            catalog_source: source,
            catalog_fetched: fetched,
            online: self.online.load(Ordering::Relaxed),
            records,
            jobs,
            avail,
            running,
            store_update,
            install_dir,
            missing,
            emulator,
        }
    }

    // ---------- finding what is installed ----------

    /// Marks apps found on the device (installed by hand) and checks that Bytestore's own
    /// installs are still there.
    pub async fn detect_installed(self: &Arc<Self>) {
        let me = self.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || me.detect_blocking()).await;
        self.changed();
    }

    fn detect_blocking(self: &Arc<Self>) {
        let apps = self.catalog.read().unwrap().apps.clone();
        #[cfg(desktop)]
        {
            let root = self.install_root();
            let mut missing = Vec::new();
            for app in &apps {
                let rec = self.records.lock().unwrap().get(&app.id).cloned();
                match rec {
                    Some(r) if r.kind != "external" => {
                        let ok = match (r.kind.as_str(), &r.dir, &r.entry) {
                            ("deb", _, _) => true,
                            (_, Some(d), Some(e)) => d.join(e).exists() || Path::new(e).exists(),
                            _ => false,
                        };
                        if !ok {
                            missing.push(app.id.clone());
                        }
                    }
                    _ => {
                        let found = crate::platform::os::detect(app, &root);
                        let mut recs = self.records.lock().unwrap();
                        match found {
                            Some(f) => {
                                let e = recs.entry(app.id.clone()).or_insert_with(|| InstallRecord {
                                    id: app.id.clone(),
                                    installed_at: crate::platform::now_iso(),
                                    ..Default::default()
                                });
                                e.kind = if f.kind == "deb" { "deb".into() } else { "external".into() };
                                e.version = f.version;
                                e.dir = Some(f.dir).filter(|d| !d.as_os_str().is_empty());
                                e.entry = Some(f.entry).filter(|s| !s.is_empty());
                                e.package = f.package;
                            }
                            None => {
                                if recs.get(&app.id).is_some_and(|r| r.kind == "external") {
                                    recs.remove(&app.id);
                                }
                            }
                        }
                    }
                }
            }
            *self.missing.lock().unwrap() = missing;
        }
        #[cfg(target_os = "android")]
        {
            let packages: Vec<String> = apps.iter().filter_map(|a| a.android.as_ref().map(|x| x.package.clone())).filter(|p| !p.is_empty()).collect();
            if let Ok(found) = crate::mobile::packages(&self.app, packages) {
                let own = self.app.config().identifier.clone();
                let mut recs = self.records.lock().unwrap();
                for app in &apps {
                    let Some(pkg) = app.android.as_ref().map(|a| a.package.clone()) else { continue };
                    match found.get(&pkg) {
                        Some(info) => {
                            let e = recs.entry(app.id.clone()).or_insert_with(|| InstallRecord {
                                id: app.id.clone(),
                                installed_at: crate::platform::now_iso(),
                                ..Default::default()
                            });
                            // Same build as Bytestore installed: keep the store's version name.
                            if e.version_code != Some(info.version_code) || e.version.is_empty() {
                                e.version = info.version_name.clone();
                                e.version_code = None;
                            }
                            e.package = Some(pkg.clone());
                            e.kind = if info.installer.as_deref() == Some(own.as_str()) { "android".into() } else { "external".into() };
                        }
                        None => {
                            recs.remove(&app.id);
                        }
                    }
                }
            }
        }
        self.save_records();
    }

    // ---------- Android emulators (desktop) ----------

    fn save_emu_mem(&self) {
        let mem = self.emu_mem.lock().unwrap().clone();
        let _ = records::write_json(&self.paths.data.join("emulator.json"), &mem);
    }

    /// Looks for adb, emulators and what is installed on them. `scan` also tries the ports
    /// other emulators use (BlueStacks, LDPlayer…).
    pub async fn emu_refresh(self: &Arc<Self>, scan: bool) {
        if !cfg!(desktop) || self.emu_busy.swap(true, Ordering::SeqCst) {
            return;
        }
        self.emu.lock().unwrap().busy = true;
        self.changed();
        let me = self.clone();
        let fresh = tauri::async_runtime::spawn_blocking(move || me.emu_scan_blocking(scan)).await.ok();
        {
            let mut emu = self.emu.lock().unwrap();
            if let Some(f) = fresh {
                let starting = emu.starting.clone();
                let waiting = std::mem::take(&mut emu.waiting);
                *emu = f;
                emu.waiting = waiting;
                // Still starting until it shows up ready.
                emu.starting = starting.filter(|_| !emu.devices.iter().any(|d| d.state == "ready"));
            }
            emu.busy = false;
            emu.checked = true;
        }
        self.emu_busy.store(false, Ordering::SeqCst);
        self.changed();
    }

    fn emu_scan_blocking(&self, scan: bool) -> crate::emulator::EmuState {
        use crate::emulator as emu;
        let tools = emu::find();
        let mut st = emu::EmuState { supported: true, checked: true, ..Default::default() };
        if let Some(e) = &tools.emulator {
            st.avds = emu::avds(e);
        }
        let Some(adb) = tools.adb else { return st };
        st.adb = adb.to_string_lossy().to_string();
        emu::start_server(&adb);
        if scan {
            emu::connect_known(&adb);
        }
        st.devices = emu::devices(&adb);
        let apps: Vec<(String, String)> = self
            .catalog
            .read()
            .unwrap()
            .apps
            .iter()
            .filter_map(|a| a.android.as_ref().map(|x| (a.id.clone(), x.package.clone())))
            .filter(|(_, p)| emu::valid_package(p))
            .collect();
        let packages: Vec<String> = apps.iter().map(|(_, p)| p.clone()).collect();
        let mem = self.emu_mem.lock().unwrap().clone();
        for d in st.devices.iter().filter(|d| d.state == "ready") {
            let found = emu::installed(&adb, &d.serial, &packages);
            let mut per = std::collections::BTreeMap::new();
            for (id, pkg) in &apps {
                if let Some((name, code)) = found.get(pkg) {
                    let (version, ours) = emu::shown_version(&mem, pkg, name, *code);
                    per.insert(id.clone(), emu::EmuApp { version, version_code: *code, ours });
                }
            }
            st.apps.insert(d.serial.clone(), per);
        }
        st
    }

    fn adb(&self) -> Result<PathBuf, String> {
        crate::emulator::find().adb.ok_or_else(|| self.t("No Android emulator tools found on this computer.", "Na ovom računaru nema alata za Android emulator."))
    }

    /// Adds an install of `version` (None = newest) on an emulator to the queue.
    pub fn enqueue_emu(self: &Arc<Self>, app_id: &str, version: Option<String>, serial: &str) -> Result<u64, String> {
        let device = self.device_for(Some(serial));
        if !self.emu.lock().unwrap().devices.iter().any(|d| d.serial == serial && d.state == "ready") {
            return Err(self.t("The emulator is not ready. Start it and try again.", "Emulator nije spreman. Pokreni ga i probaj ponovo."));
        }
        let beta = self.settings.lock().unwrap().include_beta;
        let target = {
            let cat = self.catalog.read().unwrap();
            let app = cat.app(app_id).ok_or_else(|| self.t("This app is not in the store.", "Ova aplikacija nije u prodavnici."))?;
            if app.android.as_ref().is_none_or(|a| !crate::emulator::valid_package(&a.package)) {
                return Err(self.t("This app has no Android package name in the store.", "Ova aplikacija nema Android ime paketa u prodavnici."));
            }
            match version {
                Some(v) => {
                    let ver = app.version(&v).ok_or_else(|| self.t("This version is not available.", "Ova verzija nije dostupna."))?;
                    if catalog::pick_file(&ver.files, &device).is_none() {
                        return Err(self.t("This version does not work on this emulator.", "Ova verzija ne radi na ovom emulatoru."));
                    }
                    v
                }
                None => app
                    .latest_for(&device, beta)
                    .map(|(v, _)| v.version.clone())
                    .ok_or_else(|| self.t("This app does not work on this emulator.", "Ova aplikacija ne radi na ovom emulatoru."))?,
            }
        };
        let have = self.emu.lock().unwrap().apps.get(serial).and_then(|m| m.get(app_id)).map(|a| a.version.clone());
        let action = match &have {
            None => "install",
            Some(h) if *h == target => "repair",
            Some(h) if version::is_newer(&target, h) => "update",
            Some(_) => "downgrade",
        };
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(existing) = jobs.iter().find(|j| j.app_id == app_id && j.target.as_deref() == Some(serial) && !matches!(j.state.as_str(), "done" | "failed")) {
            if existing.version == target {
                return Ok(existing.id);
            }
            return Err(self.t("Wait until the current install finishes.", "Sačekaj da se trenutna instalacija završi."));
        }
        jobs.retain(|j| !(j.app_id == app_id && j.target.as_deref() == Some(serial) && matches!(j.state.as_str(), "done" | "failed")));
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        jobs.push(Job {
            id,
            app_id: app_id.into(),
            version: target,
            action: action.into(),
            state: "queued".into(),
            target: Some(serial.into()),
            ..Default::default()
        });
        drop(jobs);
        self.save_jobs();
        self.wake.notify_one();
        self.changed();
        Ok(id)
    }

    async fn finish_emulator_install(self: &Arc<Self>, app: &App, job: &Job, serial: &str, dest: &Path, title: &str) -> Result<String, String> {
        let adb = self.adb()?;
        let package = app.android.as_ref().map(|a| a.package.clone()).unwrap_or_default();
        // The checked file stays in Bytestore's cache, so installing it again needs no download.
        let (s, d, downgrade) = (serial.to_string(), dest.to_path_buf(), job.action == "downgrade");
        let a2 = adb.clone();
        tauri::async_runtime::spawn_blocking(move || crate::emulator::install(&a2, &s, &d, downgrade)).await.map_err(|e| e.to_string())??;
        // Remember the build, so the store's version name is shown for it.
        let (s, p, a2) = (serial.to_string(), package.clone(), adb.clone());
        let found = tauri::async_runtime::spawn_blocking(move || crate::emulator::installed(&a2, &s, &[p])).await.unwrap_or_default();
        let code = found.get(&package).map(|f| f.1).unwrap_or(0);
        self.emu_mem.lock().unwrap().ours.insert(package.clone(), (job.version.clone(), code));
        self.save_emu_mem();
        let name = self.emu.lock().unwrap().devices.iter().find(|x| x.serial == serial).map(|x| x.name.clone()).unwrap_or_else(|| serial.to_string());
        // Open it right away: one click from "Install" to the running app.
        let (s, p) = (serial.to_string(), package.clone());
        let opened = tauri::async_runtime::spawn_blocking(move || crate::emulator::launch(&adb, &s, &p)).await.map_err(|e| e.to_string()).and_then(|r| r);
        let me = self.clone();
        tauri::async_runtime::spawn(async move { me.emu_refresh(false).await });
        Ok(match opened {
            Ok(()) => self.t(&format!("{title} is open on {name}."), &format!("{title} je otvoren na {name}.")),
            Err(_) => self.t(&format!("{title} is on {name}."), &format!("{title} je na {name}.")),
        })
    }

    fn emu_package(&self, app_id: &str) -> Result<String, String> {
        self.catalog
            .read()
            .unwrap()
            .app(app_id)
            .and_then(|a| a.android.as_ref().map(|x| x.package.clone()))
            .filter(|p| crate::emulator::valid_package(p))
            .ok_or_else(|| self.t("This app has no Android package name in the store.", "Ova aplikacija nema Android ime paketa u prodavnici."))
    }

    pub async fn emu_launch(self: &Arc<Self>, app_id: &str, serial: &str) -> Result<(), String> {
        let (adb, pkg, s) = (self.adb()?, self.emu_package(app_id)?, serial.to_string());
        tauri::async_runtime::spawn_blocking(move || crate::emulator::launch(&adb, &s, &pkg)).await.map_err(|e| e.to_string())?
    }

    /// Removes an app from an emulator, only if Bytestore put it there.
    pub async fn emu_uninstall(self: &Arc<Self>, app_id: &str, serial: &str) -> Result<(), String> {
        let pkg = self.emu_package(app_id)?;
        if !self.emu_mem.lock().unwrap().ours.contains_key(&pkg) {
            return Err(self.t("Bytestore did not install this copy, so it leaves it alone.", "Ovu kopiju nije instalirao Bytestore, pa je ne dira."));
        }
        let (adb, p, s) = (self.adb()?, pkg.clone(), serial.to_string());
        tauri::async_runtime::spawn_blocking(move || crate::emulator::uninstall(&adb, &s, &p)).await.map_err(|e| e.to_string())??;
        self.emu_mem.lock().unwrap().ours.remove(&pkg);
        self.save_emu_mem();
        self.emu_refresh(false).await;
        Ok(())
    }

    /// One click on a computer: uses a running emulator or starts one, installs or updates
    /// the app when needed, then opens it. Works in the background; problems come as a message.
    pub async fn emu_run(self: &Arc<Self>, app_id: &str) -> Result<(), String> {
        self.emu_package(app_id)?;
        self.adb()?;
        {
            let mut emu = self.emu.lock().unwrap();
            if emu.waiting.iter().any(|a| a == app_id) {
                return Ok(());
            }
            emu.waiting.push(app_id.to_string());
        }
        self.changed();
        let (me, id) = (self.clone(), app_id.to_string());
        tauri::async_runtime::spawn(async move {
            let res = me.emu_run_inner(&id).await;
            me.emu.lock().unwrap().waiting.retain(|a| a != &id);
            me.changed();
            if let Err(e) = res {
                me.toast("error", &e, Some(&id));
            }
        });
        Ok(())
    }

    async fn emu_run_inner(self: &Arc<Self>, app_id: &str) -> Result<(), String> {
        let serial = self.emu_ready_device(app_id).await?;
        let device = self.device_for(Some(&serial));
        let beta = self.settings.lock().unwrap().include_beta;
        let latest = self.catalog.read().unwrap().app(app_id).and_then(|a| a.latest_for(&device, beta).map(|(v, _)| v.version.clone()));
        let have = self.emu.lock().unwrap().apps.get(&serial).and_then(|m| m.get(app_id)).map(|a| a.version.clone());
        let current = match (&have, &latest) {
            (Some(h), Some(l)) => !version::is_newer(l, h),
            (Some(_), None) => true,
            _ => false,
        };
        if current {
            return self.emu_launch(app_id, &serial).await;
        }
        // Download (or take it from the cache), install, then it opens by itself.
        self.enqueue_emu(app_id, None, &serial).map(|_| ())
    }

    /// A ready emulator: one that is running, else the first virtual phone, started now.
    async fn emu_ready_device(self: &Arc<Self>, app_id: &str) -> Result<String, String> {
        let pick = |me: &Self| -> Option<String> {
            let emu = me.emu.lock().unwrap();
            let ready: Vec<&crate::emulator::EmuDevice> = emu.devices.iter().filter(|d| d.state == "ready").collect();
            ready
                .iter()
                .find(|d| emu.apps.get(&d.serial).is_some_and(|m| m.contains_key(app_id)))
                .or(ready.first())
                .map(|d| d.serial.clone())
        };
        self.emu_refresh(true).await;
        if let Some(s) = pick(self) {
            return Ok(s);
        }
        let (booting, avd) = {
            let emu = self.emu.lock().unwrap();
            (emu.starting.is_some() || emu.devices.iter().any(|d| d.state == "booting"), emu.avds.first().cloned())
        };
        if !booting {
            let avd = avd.ok_or_else(|| {
                self.t(
                    "No emulator found. Install Android Studio and make a virtual phone, or turn on ADB in BlueStacks.",
                    "Nije pronađen emulator. Instaliraj Android Studio i napravi virtuelni telefon, ili uključi ADB u BlueStacks-u.",
                )
            })?;
            self.emu_start(&avd).await?;
        }
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_secs(5)).await;
            self.emu_refresh(false).await;
            if let Some(s) = pick(self) {
                return Ok(s);
            }
        }
        Err(self.t("The emulator did not start in time. Try again.", "Emulator se nije pokrenuo na vreme. Probaj ponovo."))
    }

    /// Opens an Android Studio virtual phone and checks until it is ready (up to 3 minutes).
    pub async fn emu_start(self: &Arc<Self>, avd: &str) -> Result<(), String> {
        let tools = crate::emulator::find();
        let e = tools.emulator.ok_or_else(|| self.t("Android Studio's emulator was not found.", "Emulator iz Android Studija nije pronađen."))?;
        crate::emulator::start_avd(&e, avd)?;
        self.emu.lock().unwrap().starting = Some(avd.to_string());
        self.changed();
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            for _ in 0..36 {
                tokio::time::sleep(Duration::from_secs(5)).await;
                me.emu_refresh(false).await;
                if me.emu.lock().unwrap().starting.is_none() {
                    return;
                }
            }
            me.emu.lock().unwrap().starting = None;
            me.changed();
        });
        Ok(())
    }

    // ---------- the queue ----------

    /// Adds an install/update/downgrade of `version` (None = newest) to the queue.
    pub fn enqueue(self: &Arc<Self>, app_id: &str, version: Option<String>, auto: bool) -> Result<u64, String> {
        let device = self.device.read().unwrap().clone();
        let beta = self.settings.lock().unwrap().include_beta;
        let (target, is_latest) = {
            let cat = self.catalog.read().unwrap();
            let app = cat.app(app_id).ok_or_else(|| self.t("This app is not in the store.", "Ova aplikacija nije u prodavnici."))?;
            let latest = app.latest_for(&device, beta).map(|(v, _)| v.version.clone());
            let target = match version {
                Some(v) => {
                    let ver = app.version(&v).ok_or_else(|| self.t("This version is not available.", "Ova verzija nije dostupna."))?;
                    if catalog::pick_file(&ver.files, &device).is_none() {
                        return Err(self.t("This version is not available for this device.", "Ova verzija nije dostupna za ovaj uređaj."));
                    }
                    v
                }
                None => latest.clone().ok_or_else(|| self.t("This app is not available for this device.", "Ova aplikacija nije dostupna za ovaj uređaj."))?,
            };
            let is_latest = latest.as_deref() == Some(target.as_str());
            (target, is_latest)
        };
        if self.running.lock().unwrap().contains_key(app_id) {
            return Err(self.t("Close the app first.", "Prvo zatvori aplikaciju."));
        }
        let prev = self.records.lock().unwrap().get(app_id).cloned();
        let action = match &prev {
            None => "install",
            Some(p) if p.version == target => "repair",
            Some(p) if version::is_newer(&target, &p.version) || p.version == "?" => "update",
            Some(_) => "downgrade",
        };
        let mut jobs = self.jobs.lock().unwrap();
        // One job per app: a new choice replaces a waiting one.
        if let Some(existing) = jobs.iter().find(|j| j.app_id == app_id && j.target.is_none() && !matches!(j.state.as_str(), "done" | "failed")) {
            if existing.version == target {
                return Ok(existing.id);
            }
            if matches!(existing.state.as_str(), "downloading" | "verifying" | "installing") {
                return Err(self.t("Wait until the current install finishes.", "Sačekaj da se trenutna instalacija završi."));
            }
            let old = existing.id;
            jobs.retain(|j| j.id != old);
        }
        jobs.retain(|j| !(j.app_id == app_id && j.target.is_none() && matches!(j.state.as_str(), "done" | "failed")));
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        jobs.push(Job {
            id,
            app_id: app_id.into(),
            version: target,
            action: action.into(),
            state: "queued".into(),
            auto,
            pin: !is_latest,
            ..Default::default()
        });
        drop(jobs);
        self.save_jobs();
        self.wake.notify_one();
        self.changed();
        Ok(id)
    }

    pub fn pause(self: &Arc<Self>, job_id: u64) {
        if let Some(tx) = self.ctls.lock().unwrap().get(&job_id) {
            let _ = tx.send(Control::Pause);
        }
        if let Some(j) = self.jobs.lock().unwrap().iter_mut().find(|j| j.id == job_id && j.state == "queued") {
            j.state = "paused".into();
        }
        self.save_jobs();
        self.changed();
    }

    pub fn resume(self: &Arc<Self>, job_id: u64) {
        if let Some(j) = self.jobs.lock().unwrap().iter_mut().find(|j| j.id == job_id && (j.state == "paused" || j.state == "failed")) {
            j.state = "queued".into();
            j.error = None;
        }
        self.save_jobs();
        self.wake.notify_one();
        self.changed();
    }

    pub fn cancel(self: &Arc<Self>, job_id: u64) {
        let active = self.ctls.lock().unwrap().get(&job_id).map(|tx| tx.send(Control::Cancel)).is_some();
        if !active {
            let mut jobs = self.jobs.lock().unwrap();
            if let Some(j) = jobs.iter().find(|j| j.id == job_id) {
                // Throw away a paused partial download too.
                if let Some(dest) = self.download_path_for(&j.app_id, &j.version, j.target.as_deref()) {
                    download::remove_partial(&dest);
                }
            }
            jobs.retain(|j| j.id != job_id);
        }
        self.save_jobs();
        self.changed();
    }

    pub fn clear_finished(self: &Arc<Self>) {
        self.jobs.lock().unwrap().retain(|j| !matches!(j.state.as_str(), "done" | "failed"));
        self.changed();
    }

    fn set_job(self: &Arc<Self>, id: u64, f: impl FnOnce(&mut Job)) {
        if let Some(j) = self.jobs.lock().unwrap().iter_mut().find(|j| j.id == id) {
            f(j);
        }
    }

    /// The device a job installs on: this one, or an Android emulator.
    fn device_for(&self, target: Option<&str>) -> Device {
        match target {
            None => self.device.read().unwrap().clone(),
            Some(serial) => {
                let emu = self.emu.lock().unwrap();
                let d = emu.devices.iter().find(|d| d.serial == serial);
                Device { os: "android".into(), abis: d.map(|d| d.abis.clone()).unwrap_or_default(), sdk: d.map(|d| d.sdk).unwrap_or(0), ..Default::default() }
            }
        }
    }

    fn file_for(&self, app_id: &str, ver: &str, target: Option<&str>) -> Option<(App, FileEntry)> {
        let device = self.device_for(target);
        let cat = self.catalog.read().unwrap();
        let app = cat.app(app_id)?.clone();
        let file = catalog::pick_file(&app.version(ver)?.files, &device)?;
        Some((app, file))
    }

    fn download_path_for(&self, app_id: &str, ver: &str, target: Option<&str>) -> Option<PathBuf> {
        let (_, file) = self.file_for(app_id, ver, target)?;
        let name = file.url.rsplit('/').next().unwrap_or("download").split('?').next().unwrap_or("download");
        let name: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).collect();
        let name = if name.is_empty() { "download".to_string() } else { name };
        // For an emulator the file ends in .apk (adb needs that) and stays in the cache.
        let ext = if target.is_some() { ".apk" } else { "" };
        Some(self.paths.downloads.join(format!("{name}.bytestore-{}{ext}", sha8(&file.sha256))))
    }

    /// Runs queued jobs one by one, for as long as the app runs.
    pub async fn worker(self: Arc<Self>) {
        loop {
            let next = self.jobs.lock().unwrap().iter().find(|j| j.state == "queued").map(|j| j.id);
            match next {
                Some(id) => self.run_job(id).await,
                None => self.wake.notified().await,
            }
        }
    }

    async fn wait_for_network(self: &Arc<Self>, id: u64, rx: &mut watch::Receiver<Control>) -> Result<(), DlError> {
        #[cfg(target_os = "android")]
        loop {
            if !self.settings.lock().unwrap().wifi_only {
                return Ok(());
            }
            match crate::mobile::network(&self.app) {
                Ok(n) if n.connected && !n.metered => return Ok(()),
                _ => {}
            }
            let msg = self.t("Waiting for Wi-Fi", "Čeka se Wi-Fi");
            self.set_job(id, |j| {
                j.state = "waiting".into();
                j.error = Some(msg);
            });
            self.changed();
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(20)) => {}
                c = download::stopped(rx) => return Err(if c == Control::Cancel { DlError::Cancelled } else { DlError::Paused }),
            }
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (id, rx);
            Ok(())
        }
    }

    async fn run_job(self: &Arc<Self>, id: u64) {
        let Some(job) = self.jobs.lock().unwrap().iter().find(|j| j.id == id).cloned() else { return };
        let (tx, mut rx) = watch::channel(Control::Run);
        self.ctls.lock().unwrap().insert(id, tx);
        let result = self.run_job_inner(&job, &mut rx).await;
        self.ctls.lock().unwrap().remove(&id);
        let title = self.catalog.read().unwrap().app(&job.app_id).map(|a| a.title(&self.lang())).unwrap_or(job.app_id.clone());
        match result {
            Ok(msg) => {
                self.set_job(id, |j| {
                    j.state = "done".into();
                    j.error = None;
                });
                self.toast("ok", &msg, Some(&job.app_id));
                self.notify("Bytestore", &msg);
            }
            Err(DlError::Paused) => self.set_job(id, |j| {
                j.state = "paused".into();
                j.speed = 0.0;
            }),
            Err(DlError::Cancelled) => self.jobs.lock().unwrap().retain(|j| j.id != id),
            Err(e) => {
                let text = e.to_string();
                self.set_job(id, |j| {
                    j.state = "failed".into();
                    j.error = Some(text.clone());
                    j.speed = 0.0;
                });
                let msg = format!("{title}: {text}");
                self.toast("error", &msg, Some(&job.app_id));
                self.notify("Bytestore", &msg);
            }
        }
        self.save_jobs();
        self.taskbar_progress(&self.jobs.lock().unwrap().clone());
        self.changed();
    }

    async fn run_job_inner(self: &Arc<Self>, job: &Job, rx: &mut watch::Receiver<Control>) -> Result<String, DlError> {
        let fail = |m: String| DlError::Failed(m);
        let (app, file) = self
            .file_for(&job.app_id, &job.version, job.target.as_deref())
            .ok_or_else(|| fail(self.t("This version is no longer in the store.", "Ova verzija više nije u prodavnici.")))?;
        let lang = self.lang();
        let title = app.title(&lang);
        let dest = self.download_path_for(&job.app_id, &job.version, job.target.as_deref()).unwrap();
        if job.target.is_some() && !dest.exists() {
            // A file from an earlier version of Bytestore (without .apk): use it, no new download.
            if let Some(old) = dest.to_str().and_then(|d| d.strip_suffix(".apk")).map(PathBuf::from) {
                let _ = std::fs::rename(old, &dest);
            }
        }

        self.wait_for_network(job.id, rx).await?;

        // Free space: the download plus room to unpack it.
        #[cfg(desktop)]
        {
            let need = file.size.saturating_mul(if matches!(file.kind.as_str(), "zip" | "tar.gz" | "dmg") { 3 } else { 2 }) + 50_000_000;
            let _ = std::fs::create_dir_all(&self.paths.downloads);
            if let Some(free) = crate::platform::desktop::free_space(&self.paths.downloads) {
                if free < need {
                    return Err(fail(self.t(
                        &format!("Not enough free disk space. You need about {} MB.", need / 1_000_000),
                        &format!("Nema dovoljno mesta na disku. Treba oko {} MB.", need / 1_000_000),
                    )));
                }
            }
        }

        self.set_job(job.id, |j| {
            j.state = "downloading".into();
            j.error = None;
            j.total = file.size;
        });
        self.changed();

        #[cfg(desktop)]
        let _awake = keepawake::Builder::default()
            .idle(true)
            .reason("Downloading apps")
            .app_name("Bytestore")
            .app_reverse_domain("rs.popovicbranko.bytestore")
            .create()
            .ok();
        #[cfg(target_os = "android")]
        let _keep = crate::mobile::KeepAlive::start(&self.app, &title);

        let me = self.clone();
        let jid = job.id;
        let started = Instant::now();
        let speed_state = Arc::new(Mutex::new((Instant::now(), 0u64, 0f64)));
        let progress: Arc<dyn Fn(u64, u64) + Send + Sync> = Arc::new(move |done, total| {
            let mut s = speed_state.lock().unwrap();
            let now = Instant::now();
            let dt = now.duration_since(s.0).as_secs_f64();
            if dt >= 0.5 {
                let inst = (done.saturating_sub(s.1)) as f64 / dt;
                s.2 = if s.2 == 0.0 { inst } else { s.2 * 0.7 + inst * 0.3 };
                s.0 = now;
                s.1 = done;
            }
            let speed = s.2;
            drop(s);
            me.set_job(jid, |j| {
                j.done = done;
                j.total = total;
                j.speed = speed;
            });
            me.progress();
        });
        let connections = self.settings.lock().unwrap().connections as usize;
        let req = download::Request { url: &file.url, dest: &dest, size: file.size, sha256: &file.sha256, connections };
        download::download(&self.client, &req, self.limiter.clone(), rx.clone(), progress).await?;
        log::info!("downloaded {} {} in {:.1}s", job.app_id, job.version, started.elapsed().as_secs_f64());

        let c = *rx.borrow();
        if c == Control::Cancel {
            return Err(DlError::Cancelled);
        }
        self.set_job(job.id, |j| {
            j.state = "installing".into();
            j.speed = 0.0;
        });
        self.changed();

        if let Some(serial) = &job.target {
            return self.finish_emulator_install(&app, job, serial, &dest, &title).await.map_err(fail);
        }

        let prev = self.records.lock().unwrap().get(&job.app_id).cloned();
        let icon = self.fetch_icon(&app).await;
        let mut rec = self.install_file(&app, &file, job, &dest, prev.clone(), &title, icon).await.map_err(fail)?;

        // Keep what belongs to the person: play time, shortcuts, per-app choices.
        if let Some(p) = &prev {
            rec.play_seconds = p.play_seconds;
            rec.launches = p.launches;
            rec.last_played = p.last_played.clone();
            rec.auto_update = p.auto_update;
            if p.kind != "external" {
                rec.desktop_shortcut = rec.desktop_shortcut.clone().or(p.desktop_shortcut.clone());
                rec.menu_shortcut = rec.menu_shortcut.clone().or(p.menu_shortcut.clone());
            }
        }
        rec.pinned = job.pin && !job.auto;
        #[cfg(desktop)]
        if matches!(rec.kind.as_str(), "folder" | "appimage") {
            let s = self.settings.lock().unwrap().clone();
            let first = prev.as_ref().is_none_or(|p| p.kind == "external");
            let want_desktop = if first { s.desktop_shortcut } else { prev.as_ref().is_some_and(|p| p.desktop_shortcut.is_some()) };
            let want_menu = if first { s.menu_shortcut } else { prev.as_ref().is_some_and(|p| p.menu_shortcut.is_some()) };
            if let Some(p) = &prev {
                crate::platform::desktop::remove_shortcuts(p);
            }
            let (d, m) = crate::platform::os::add_shortcuts(&app, &rec, &title, want_desktop, want_menu);
            rec.desktop_shortcut = d;
            rec.menu_shortcut = m;
        }
        self.records.lock().unwrap().insert(job.app_id.clone(), rec.clone());
        self.save_records();
        self.missing.lock().unwrap().retain(|m| m != &job.app_id);

        // A copy that was there before Bytestore is replaced now: it goes to the Trash, never deleted.
        #[cfg(desktop)]
        if let Some(p) = &prev {
            if p.kind == "external" {
                if let (Some(d), Some(e)) = (&p.dir, &p.entry) {
                    let target = d.join(e);
                    if rec.dir.as_ref().is_none_or(|nd| !target.starts_with(nd)) {
                        if let Err(e) = crate::platform::desktop::trash(&target) {
                            log::warn!("{e}");
                        }
                    }
                }
            }
        }
        let _ = std::fs::remove_file(&dest);

        let msg = match (prev.as_ref().map(|p| p.version.clone()), job.action.as_str()) {
            (None, _) => self.t(&format!("{title} is installed."), &format!("{title} je instalirana.")),
            (Some(_), "update") => self.t(&format!("{title} is updated to {}.", job.version), &format!("{title} je ažurirana na {}.", job.version)),
            (Some(_), "repair") => self.t(&format!("{title} is repaired."), &format!("{title} je popravljena.")),
            _ => self.t(&format!("{title} is now on version {}.", job.version), &format!("{title} je sada na verziji {}.", job.version)),
        };
        Ok(msg)
    }

    async fn install_file(
        self: &Arc<Self>,
        app: &App,
        file: &FileEntry,
        job: &Job,
        dest: &Path,
        prev: Option<InstallRecord>,
        title: &str,
        icon: Option<PathBuf>,
    ) -> Result<InstallRecord, String> {
        let kind = file.kind.clone();
        #[cfg(desktop)]
        {
            use crate::platform::InstallCtx;
            match kind.as_str() {
                "zip" | "tar.gz" | "appimage" | "exe" | "dmg" => {
                    // Unpacking is slow disk work: keep it off the async threads.
                    let app_c = app.clone();
                    let file_c = file.clone();
                    let version = job.version.clone();
                    let root = self.install_root();
                    let title = title.to_string();
                    let dl = dest.to_path_buf();
                    return tauri::async_runtime::spawn_blocking(move || {
                        let ctx = InstallCtx { app: &app_c, version: &version, file: &file_c, download: dl, root, prev, title, icon_png: icon };
                        crate::platform::desktop::install_folder(&ctx)
                    })
                    .await
                    .map_err(|e| e.to_string())?;
                }
                #[cfg(windows)]
                "exe-installer" | "msi" => {
                    let dl = dest.to_path_buf();
                    let silent = file.silent_args.clone();
                    tauri::async_runtime::spawn_blocking(move || crate::platform::os::run_installer(&dl, &kind, silent.as_deref()))
                        .await
                        .map_err(|e| e.to_string())??;
                    let found = crate::platform::os::installed_by_setup(app, title);
                    return Ok(InstallRecord {
                        id: app.id.clone(),
                        version: job.version.clone(),
                        kind: "installer".into(),
                        dir: found.as_ref().map(|f| f.dir.clone()),
                        entry: found.map(|f| f.entry),
                        sha256: Some(file.sha256.clone()),
                        size: file.size,
                        installed_at: crate::platform::now_iso(),
                        ..Default::default()
                    });
                }
                #[cfg(target_os = "linux")]
                "deb" => {
                    let dl = dest.to_path_buf();
                    let done = tauri::async_runtime::spawn_blocking(move || crate::platform::os::install_deb(&dl)).await.map_err(|e| e.to_string())??;
                    if !done {
                        return Err(self.t(
                            "The package was opened in the software installer. Finish there.",
                            "Paket je otvoren u instaleru softvera. Završi tamo.",
                        ));
                    }
                    return Ok(InstallRecord {
                        id: app.id.clone(),
                        version: job.version.clone(),
                        kind: "deb".into(),
                        package: app.linux.as_ref().and_then(|l| l.deb_package.clone()),
                        sha256: Some(file.sha256.clone()),
                        size: file.size,
                        installed_at: crate::platform::now_iso(),
                        ..Default::default()
                    });
                }
                _ => {
                    let _ = (prev, icon);
                    return Err(format!("Bytestore can't install '{kind}' files on this system."));
                }
            }
        }
        #[cfg(target_os = "android")]
        {
            let _ = (title, icon, prev);
            let a = app.android.clone().unwrap_or_default();
            if a.package.is_empty() {
                return Err(self.t("This app has no Android package name in the store.", "Ova aplikacija nema Android ime paketa u prodavnici."));
            }
            let path = dest.to_path_buf();
            let res = crate::mobile::install_apk(&self.app, &path, &a.package, &a.signer_sha256).await?;
            let _ = res.version_name;
            return Ok(InstallRecord {
                id: app.id.clone(),
                version: job.version.clone(),
                version_code: res.version_code,
                kind: "android".into(),
                package: Some(a.package),
                sha256: Some(file.sha256.clone()),
                size: file.size,
                installed_at: crate::platform::now_iso(),
                ..Default::default()
            });
        }
        #[allow(unreachable_code)]
        Err(format!("Bytestore can't install '{kind}' files here."))
    }

    /// The app's icon as PNG in the cache (for shortcuts and menus).
    async fn fetch_icon(&self, app: &App) -> Option<PathBuf> {
        if app.icon.is_empty() {
            return None;
        }
        let path = self.paths.icons.join(format!("{}.png", app.id));
        if path.exists() {
            return Some(path);
        }
        let r = self.client.get(&app.icon).timeout(Duration::from_secs(15)).send().await.ok()?;
        if !r.status().is_success() {
            return None;
        }
        let bytes = r.bytes().await.ok()?;
        if bytes.len() > 4_000_000 || !bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            return None; // shortcuts need PNG
        }
        std::fs::create_dir_all(&self.paths.icons).ok()?;
        std::fs::write(&path, &bytes).ok()?;
        Some(path)
    }

    // ---------- remove, start ----------

    pub async fn uninstall(self: &Arc<Self>, app_id: &str) -> Result<(), String> {
        if self.running.lock().unwrap().contains_key(app_id) {
            return Err(self.t("Close the app first.", "Prvo zatvori aplikaciju."));
        }
        let rec = self.records.lock().unwrap().get(app_id).cloned().ok_or("Not installed.")?;
        let app = self.catalog.read().unwrap().app(app_id).cloned();
        let title = app.as_ref().map(|a| a.title(&self.lang())).unwrap_or(app_id.to_string());
        #[cfg(desktop)]
        {
            let r = rec.clone();
            let app_c = app.clone();
            let t = title.clone();
            tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
                match r.kind.as_str() {
                    "folder" | "appimage" => crate::platform::desktop::uninstall_folder(&r),
                    "external" => match (&r.dir, &r.entry) {
                        // Only the app itself, never the folder it was found in.
                        (Some(d), Some(e)) => crate::platform::desktop::trash(&d.join(e)),
                        _ => Err("Bytestore can't remove this copy. Remove it the way it was installed.".into()),
                    },
                    #[cfg(windows)]
                    "installer" => crate::platform::os::uninstall_with_setup(app_c.as_ref().ok_or("unknown app")?, &t),
                    #[cfg(target_os = "linux")]
                    "deb" => crate::platform::os::uninstall_deb(r.package.as_deref().ok_or("unknown package")?),
                    _ => {
                        let _ = (&app_c, &t);
                        Err("Bytestore can't remove this app here.".into())
                    }
                }
            })
            .await
            .map_err(|e| e.to_string())??;
        }
        #[cfg(target_os = "android")]
        {
            let pkg = rec.package.clone().ok_or("unknown package")?;
            // The system asks the person; detection later sees whether it is gone.
            crate::mobile::uninstall(&self.app, &pkg)?;
            let _ = title;
            return Ok(());
        }
        #[allow(unreachable_code)]
        {
            self.records.lock().unwrap().remove(app_id);
            self.save_records();
            self.toast("ok", &self.t(&format!("{title} is removed."), &format!("{title} je uklonjena.")), Some(app_id));
            self.changed();
            Ok(())
        }
    }

    pub fn launch(self: &Arc<Self>, app_id: &str) -> Result<(), String> {
        let rec = self.records.lock().unwrap().get(app_id).cloned().ok_or("Not installed.")?;
        let app = self.catalog.read().unwrap().app(app_id).cloned().ok_or("Not in the store.")?;
        if self.running.lock().unwrap().contains_key(app_id) {
            return Ok(());
        }
        {
            let mut recs = self.records.lock().unwrap();
            if let Some(r) = recs.get_mut(app_id) {
                r.launches += 1;
                r.last_played = Some(crate::platform::now_iso());
            }
        }
        self.save_records();
        #[cfg(desktop)]
        {
            let mut child = crate::platform::os::launch(&rec, &app)?;
            self.running.lock().unwrap().insert(app_id.into(), Instant::now());
            let hide = self.settings.lock().unwrap().hide_while_running;
            if hide {
                if let Some(w) = self.app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            let me = self.clone();
            let id = app_id.to_string();
            std::thread::spawn(move || {
                let _ = child.wait();
                me.app_stopped(&id);
                if hide {
                    if let Some(w) = me.app.get_webview_window("main") {
                        let _ = w.show();
                    }
                }
            });
        }
        #[cfg(target_os = "android")]
        {
            let pkg = rec.package.clone().ok_or("unknown package")?;
            crate::mobile::launch(&self.app, &pkg)?;
            let _ = app;
            // Counted until Bytestore comes back to the front (see `resumed`).
            self.running.lock().unwrap().insert(app_id.into(), Instant::now());
        }
        self.changed();
        Ok(())
    }

    /// Adds play time when a started app has closed.
    pub fn app_stopped(self: &Arc<Self>, app_id: &str) {
        let started = self.running.lock().unwrap().remove(app_id);
        if let Some(t) = started {
            let secs = t.elapsed().as_secs().min(24 * 3600);
            if let Some(r) = self.records.lock().unwrap().get_mut(app_id) {
                r.play_seconds += secs;
            }
            self.save_records();
        }
        self.changed();
    }

    /// Android: Bytestore is in front again, so the app that was started is no longer in front.
    pub fn resumed(self: &Arc<Self>) {
        let ids: Vec<String> = self.running.lock().unwrap().keys().cloned().collect();
        for id in ids {
            self.app_stopped(&id);
        }
    }

    // ---------- updates ----------

    /// Updates that could be installed now: app id -> newest version.
    pub fn updates(&self) -> Vec<(String, String)> {
        let avail = self.avail();
        let recs = self.records.lock().unwrap();
        recs.values()
            .filter_map(|r| {
                let latest = avail.get(&r.id)?.latest.clone()?;
                (r.version == "?" || version::is_newer(&latest, &r.version)).then(|| (r.id.clone(), latest))
            })
            .collect()
    }

    /// Queues automatic updates (not for pinned apps, apps that run, or copies found on the device).
    pub fn auto_update(self: &Arc<Self>) -> usize {
        let s = self.settings.lock().unwrap().clone();
        let mut queued = 0;
        let mut offered = Vec::new();
        for (id, ver) in self.updates() {
            let rec = self.records.lock().unwrap().get(&id).cloned();
            let Some(rec) = rec else { continue };
            let wanted = rec.auto_update.unwrap_or(s.auto_update);
            if !wanted || rec.pinned || rec.kind == "external" || self.running.lock().unwrap().contains_key(&id) {
                offered.push(id);
                continue;
            }
            if self.enqueue(&id, Some(ver), true).is_ok() {
                queued += 1;
            }
        }
        if !offered.is_empty() {
            let n = offered.len();
            self.notify("Bytestore", &self.t(&format!("{n} update(s) ready to install."), &format!("Spremno ažuriranja: {n}.")));
        }
        queued
    }

    pub fn update_all(self: &Arc<Self>) -> usize {
        let mut n = 0;
        for (id, ver) in self.updates() {
            if self.enqueue(&id, Some(ver), false).is_ok() {
                n += 1;
            }
        }
        n
    }

    /// Start-up and background work: catalog, detection, automatic updates.
    pub async fn background(self: Arc<Self>) {
        #[cfg(desktop)]
        crate::platform::desktop::clean_tmp(&self.install_root());
        let mut first = true;
        loop {
            let _ = self.refresh_catalog().await;
            self.detect_installed().await;
            self.auto_update();
            #[cfg(desktop)]
            if first {
                crate::selfupdate::check(self.clone(), false).await;
            }
            first = false;
            let hours = if self.settings.lock().unwrap().background_checks { 6 } else { 24 * 365 };
            tokio::time::sleep(Duration::from_secs(hours * 3600)).await;
        }
    }

    // ---------- export / import ----------

    pub fn export_list(&self) -> String {
        let recs = self.records.lock().unwrap();
        let apps: Vec<serde_json::Value> = recs
            .values()
            .map(|r| serde_json::json!({ "id": r.id, "version": r.version, "pinned": r.pinned }))
            .collect();
        serde_json::to_string_pretty(&serde_json::json!({ "bytestore": 1, "exported": crate::platform::now_iso(), "apps": apps })).unwrap_or_default()
    }

    pub fn import_list(self: &Arc<Self>, json: &str) -> Result<usize, String> {
        let v: serde_json::Value = serde_json::from_str(json).map_err(|_| self.t("That is not a Bytestore list.", "To nije Bytestore lista."))?;
        let apps = v.get("apps").and_then(|a| a.as_array()).ok_or_else(|| self.t("That is not a Bytestore list.", "To nije Bytestore lista."))?;
        let mut n = 0;
        for a in apps {
            let Some(id) = a.get("id").and_then(|x| x.as_str()) else { continue };
            if !catalog::valid_id(id) || self.records.lock().unwrap().contains_key(id) {
                continue;
            }
            let pinned = a.get("pinned").and_then(|x| x.as_bool()).unwrap_or(false);
            let ver = if pinned { a.get("version").and_then(|x| x.as_str()).map(String::from) } else { None };
            if self.enqueue(id, ver, false).is_ok() {
                n += 1;
            }
        }
        Ok(n)
    }

    pub fn set_app_prefs(self: &Arc<Self>, app_id: &str, auto_update: Option<Option<bool>>, pinned: Option<bool>) {
        if let Some(r) = self.records.lock().unwrap().get_mut(app_id) {
            if let Some(a) = auto_update {
                r.auto_update = a;
            }
            if let Some(p) = pinned {
                r.pinned = p;
            }
        }
        self.save_records();
        self.changed();
    }

    pub fn clear_cache(self: &Arc<Self>) -> u64 {
        let busy = self.jobs.lock().unwrap().iter().any(|j| !matches!(j.state.as_str(), "done" | "failed"));
        let mut freed = 0;
        for dir in [&self.paths.icons, &self.paths.downloads] {
            if busy && dir == &self.paths.downloads {
                continue; // keep partial downloads that can still resume
            }
            if let Ok(list) = std::fs::read_dir(dir) {
                for e in list.flatten() {
                    freed += e.metadata().map(|m| m.len()).unwrap_or(0);
                    let _ = std::fs::remove_file(e.path());
                }
            }
        }
        let _ = std::fs::remove_file(self.paths.data.join("catalog-cache.json"));
        freed
    }
}
