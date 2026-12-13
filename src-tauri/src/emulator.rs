//! Android apps on a computer: Bytestore installs them on an Android emulator through `adb`.
//!
//! Works with Android Studio's emulator and with emulators that have ADB turned on
//! (BlueStacks, LDPlayer, MEmu, Nox, Genymotion). A phone plugged in with USB debugging on
//! shows up too. Nothing is bundled: Bytestore only uses tools that are already on the computer.
#![cfg_attr(not(desktop), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EmuDevice {
    pub serial: String,
    pub name: String,
    /// "ready" | "booting" | "offline" | "unauthorized"
    pub state: String,
    pub sdk: u32,
    pub abis: Vec<String>,
    /// An emulator (not a phone on USB).
    pub emulator: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EmuApp {
    pub version: String,
    pub version_code: i64,
    /// Installed by Bytestore, so Bytestore may remove it.
    pub ours: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EmuState {
    /// This system can use emulators (desktop).
    pub supported: bool,
    /// A search has run at least once.
    pub checked: bool,
    pub busy: bool,
    /// Where adb is ("" = not found).
    pub adb: String,
    /// Android Studio virtual phones that Bytestore can start.
    pub avds: Vec<String>,
    pub devices: Vec<EmuDevice>,
    /// serial → app id → what is installed there
    pub apps: BTreeMap<String, BTreeMap<String, EmuApp>>,
    /// The virtual phone being started.
    pub starting: Option<String>,
    /// Apps waiting for an emulator to start, to be installed and opened on it.
    pub waiting: Vec<String>,
}

/// What Bytestore installed on emulators: package → (store version, build number).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct EmuMemory {
    pub ours: BTreeMap<String, (String, i64)>,
}

pub struct Tools {
    pub adb: Option<PathBuf>,
    pub emulator: Option<PathBuf>,
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// Android SDK folders: the usual environment variables, then Android Studio's default place.
fn sdk_roots() -> Vec<PathBuf> {
    let mut v = vec![];
    for k in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Some(p) = std::env::var_os(k) {
            v.push(PathBuf::from(p));
        }
    }
    if let Some(h) = home() {
        if cfg!(target_os = "macos") {
            v.push(h.join("Library/Android/sdk"));
        } else if cfg!(target_os = "linux") {
            v.push(h.join("Android/Sdk"));
        }
    }
    if cfg!(windows) {
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(l).join("Android").join("Sdk"));
        }
    }
    v
}

fn on_path(name: &str) -> Option<PathBuf> {
    // Apps started from the Dock / Start menu get a short PATH, so add the common places.
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if !cfg!(windows) {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from));
    }
    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

/// adb that comes with other emulators.
fn vendor_adb() -> Option<PathBuf> {
    let mut c: Vec<PathBuf> = vec![];
    if cfg!(windows) {
        let pf = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        let pf86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)"));
        c.push(pf.join(r"BlueStacks_nxt\HD-Adb.exe"));
        c.push(pf.join(r"BlueStacks\HD-Adb.exe"));
        c.push(PathBuf::from(r"C:\LDPlayer\LDPlayer9\adb.exe"));
        c.push(PathBuf::from(r"C:\LDPlayer\LDPlayer4.0\adb.exe"));
        c.push(pf.join(r"Microvirt\MEmu\adb.exe"));
        c.push(pf86.join(r"Nox\bin\nox_adb.exe"));
        c.push(pf.join(r"Genymobile\Genymotion\tools\adb.exe"));
    } else if cfg!(target_os = "macos") {
        c.push("/Applications/Genymotion.app/Contents/MacOS/tools/adb".into());
    } else {
        c.push("/opt/genymobile/genymotion/tools/adb".into());
    }
    c.into_iter().find(|p| p.is_file())
}

pub fn find() -> Tools {
    let mut adb = None;
    let mut emulator = None;
    for r in sdk_roots() {
        let a = r.join("platform-tools").join(exe("adb"));
        if adb.is_none() && a.is_file() {
            adb = Some(a);
        }
        let e = r.join("emulator").join(exe("emulator"));
        if emulator.is_none() && e.is_file() {
            emulator = Some(e);
        }
    }
    let adb = adb.or_else(|| on_path(&exe("adb"))).or_else(vendor_adb);
    Tools { adb, emulator }
}

fn command(prog: &Path) -> Command {
    let mut c = Command::new(prog);
    c.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // no console window
    }
    c
}

/// Runs a tool and returns what it printed (stdout + stderr). Stops it after `timeout`.
fn run(prog: &Path, args: &[&str], timeout: Duration) -> Result<String, String> {
    let mut child = command(prog)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{}: {e}", prog.display()))?;
    // Read in threads, so a long answer can't fill the pipe and stall the tool.
    let mut so = child.stdout.take().unwrap();
    let mut se = child.stderr.take().unwrap();
    let t1 = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = so.read_to_end(&mut b);
        b
    });
    let t2 = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = se.read_to_end(&mut b);
        b
    });
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() > timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("The emulator did not answer in time.".into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => return Err(e.to_string()),
        }
    }
    let mut out = String::from_utf8_lossy(&t1.join().unwrap_or_default()).into_owned();
    out.push_str(&String::from_utf8_lossy(&t2.join().unwrap_or_default()));
    Ok(out)
}

/// Starts adb's background helper on its own, with no pipes: a helper started from a piped
/// call can keep the pipe open and make that call wait forever.
pub fn start_server(adb: &Path) {
    if let Ok(mut c) = command(adb).arg("start-server").stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(15) {
            if let Ok(Some(_)) = c.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = c.kill();
    }
}

/// Package names only ever reach the emulator's shell after this check.
pub fn valid_package(p: &str) -> bool {
    !p.is_empty() && p.len() < 256 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') && !p.starts_with('.')
}

fn valid_serial(s: &str) -> bool {
    !s.is_empty() && s.len() < 128 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-' | '_'))
}

pub fn parse_devices(out: &str) -> Vec<(String, String, String)> {
    out.lines()
        .filter(|l| !l.starts_with("List of devices") && !l.starts_with('*') && !l.trim().is_empty())
        .filter_map(|l| {
            let mut parts = l.split_whitespace();
            let serial = parts.next()?.to_string();
            let state = parts.next()?.to_string();
            let model = parts.find_map(|p| p.strip_prefix("model:")).unwrap_or("").replace('_', " ");
            Some((serial, state, model))
        })
        .collect()
}

/// Android Studio's emulator-N also answers on 127.0.0.1:N+1; that is the same phone.
fn same_as_emulator(serial: &str, all: &[(String, String, String)]) -> bool {
    let port = serial.strip_prefix("127.0.0.1:").or_else(|| serial.strip_prefix("localhost:")).and_then(|p| p.parse::<u32>().ok());
    port.is_some_and(|p| all.iter().any(|(s, _, _)| *s == format!("emulator-{}", p.saturating_sub(1))))
}

pub fn devices(adb: &Path) -> Vec<EmuDevice> {
    let out = run(adb, &["devices", "-l"], Duration::from_secs(10)).unwrap_or_default();
    let all = parse_devices(&out);
    let mut list = vec![];
    for (serial, state, model) in all.iter().cloned() {
        if !valid_serial(&serial) {
            continue;
        }
        if same_as_emulator(&serial, &all) {
            let _ = run(adb, &["disconnect", &serial], Duration::from_secs(5));
            continue;
        }
        let emulator = serial.starts_with("emulator-") || serial.starts_with("127.0.0.1:") || serial.starts_with("localhost:");
        let mut d = EmuDevice { serial: serial.clone(), name: model, emulator, ..Default::default() };
        if state != "device" {
            d.state = if state == "unauthorized" { "unauthorized".into() } else { "offline".into() };
            list.push(d);
            continue;
        }
        let props = run(
            adb,
            &["-s", &serial, "shell", "getprop ro.build.version.sdk; getprop ro.product.cpu.abilist; getprop sys.boot_completed; getprop ro.boot.qemu.avd_name; getprop ro.kernel.qemu"],
            Duration::from_secs(10),
        )
        .unwrap_or_default();
        let lines: Vec<&str> = props.lines().map(str::trim).collect();
        let at = |i: usize| lines.get(i).copied().unwrap_or("");
        d.sdk = at(0).parse().unwrap_or(0);
        d.abis = at(1).split(',').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect();
        d.state = if at(2) == "1" { "ready".into() } else { "booting".into() };
        if !at(3).is_empty() {
            d.name = at(3).replace('_', " ");
        }
        d.emulator |= at(4) == "1" || !at(3).is_empty();
        if d.name.is_empty() {
            d.name = serial.clone();
        }
        list.push(d);
    }
    list
}

/// Which of `packages` are on the device: package → (version name, build number).
pub fn installed(adb: &Path, serial: &str, packages: &[String]) -> BTreeMap<String, (String, i64)> {
    let mut found = BTreeMap::new();
    let out = run(adb, &["-s", serial, "shell", "pm list packages --show-versioncode"], Duration::from_secs(20)).unwrap_or_default();
    for line in out.lines() {
        let Some(rest) = line.trim().strip_prefix("package:") else { continue };
        let mut it = rest.split_whitespace();
        let pkg = it.next().unwrap_or("");
        if !packages.iter().any(|p| p == pkg) {
            continue;
        }
        let code = it.find_map(|p| p.strip_prefix("versionCode:")).and_then(|c| c.parse().ok()).unwrap_or(0);
        found.insert(pkg.to_string(), (String::new(), code));
    }
    for (pkg, v) in found.iter_mut() {
        if !valid_package(pkg) {
            continue;
        }
        let out = run(adb, &["-s", serial, "shell", &format!("dumpsys package {pkg} | grep -m1 versionName")], Duration::from_secs(15)).unwrap_or_default();
        // Only the versionName line: the tool may also print a "Broken pipe" note.
        v.0 = out.lines().find_map(|l| l.trim().strip_prefix("versionName=")).unwrap_or("").trim().to_string();
    }
    found
}

fn install_error(out: &str) -> String {
    let code = out.split(['[', ']', ' ', ':']).find(|w| w.starts_with("INSTALL_")).unwrap_or("");
    match code {
        "INSTALL_FAILED_UPDATE_INCOMPATIBLE" => "A copy signed by someone else is on the emulator. Remove it there first.".into(),
        "INSTALL_FAILED_NO_MATCHING_ABIS" => "This app does not work on this emulator (other processor type).".into(),
        "INSTALL_FAILED_OLDER_SDK" => "The emulator's Android version is too old for this app.".into(),
        "INSTALL_FAILED_INSUFFICIENT_STORAGE" => "Not enough space on the emulator.".into(),
        "" => {
            let last = out.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("");
            format!("The emulator refused the app. {last}")
        }
        c => format!("The emulator refused the app ({c})."),
    }
}

/// Installs an APK. `downgrade` allows an older version.
pub fn install(adb: &Path, serial: &str, apk: &Path, downgrade: bool) -> Result<(), String> {
    if !valid_serial(serial) {
        return Err("Unknown emulator.".into());
    }
    let apk_s = apk.to_string_lossy().to_string();
    let mut args = vec!["-s", serial, "install", "-r"];
    if downgrade {
        args.push("-d");
    }
    args.push(&apk_s);
    let out = run(adb, &args, Duration::from_secs(600))?;
    if out.contains("Success") {
        return Ok(());
    }
    // Test builds need one more switch.
    if out.contains("INSTALL_FAILED_TEST_ONLY") {
        let mut args = vec!["-s", serial, "install", "-r", "-t"];
        if downgrade {
            args.push("-d");
        }
        args.push(&apk_s);
        let out = run(adb, &args, Duration::from_secs(600))?;
        if out.contains("Success") {
            return Ok(());
        }
        return Err(install_error(&out));
    }
    Err(install_error(&out))
}

pub fn launch(adb: &Path, serial: &str, package: &str) -> Result<(), String> {
    if !valid_package(package) || !valid_serial(serial) {
        return Err("Unknown app.".into());
    }
    // The app's start screen, opened like a tap on its icon (newer Android ignores "monkey").
    let out = run(
        adb,
        &["-s", serial, "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", package],
        Duration::from_secs(20),
    )?;
    if let Some(comp) = launcher_component(&out, package) {
        let out = run(
            adb,
            &["-s", serial, "shell", "am", "start", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", &comp],
            Duration::from_secs(20),
        )?;
        if !out.contains("Error") {
            return Ok(());
        }
    }
    // Older Android without "cmd package".
    let out = run(adb, &["-s", serial, "shell", "monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1"], Duration::from_secs(20))?;
    if out.contains("No activities found") || out.contains("monkey aborted") {
        return Err("The app could not be opened on the emulator.".into());
    }
    Ok(())
}

/// "package/.Activity" from `cmd package resolve-activity --brief`, only with safe characters
/// (the text goes through the emulator's shell).
fn launcher_component(out: &str, package: &str) -> Option<String> {
    out.lines()
        .map(str::trim)
        .filter(|l| l.starts_with(&format!("{package}/")))
        .find(|l| l.len() > package.len() + 1 && l.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/')))
        .map(str::to_string)
}

pub fn uninstall(adb: &Path, serial: &str, package: &str) -> Result<(), String> {
    if !valid_package(package) || !valid_serial(serial) {
        return Err("Unknown app.".into());
    }
    let out = run(adb, &["-s", serial, "uninstall", package], Duration::from_secs(60))?;
    if out.contains("Success") {
        Ok(())
    } else {
        Err(format!("The emulator did not remove the app. {}", out.trim()))
    }
}

/// Android Studio's virtual phones.
pub fn avds(emulator: &Path) -> Vec<String> {
    run(emulator, &["-list-avds"], Duration::from_secs(15))
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("INFO") && !l.starts_with("WARNING") && !l.contains(' ') && !l.contains('|'))
        .map(String::from)
        .collect()
}

/// Opens a virtual phone in its own window and does not wait for it.
pub fn start_avd(emulator: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')) {
        return Err("Unknown virtual phone.".into());
    }
    let mut c = command(emulator);
    c.args(["-avd", name]).stdout(Stdio::null()).stderr(Stdio::null());
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Emulators that listen for ADB on this computer (BlueStacks, LDPlayer, MEmu, Nox…).
pub fn connect_known(adb: &Path) {
    // Ports of Android Studio emulators already listed are the same phones: skip them.
    let listed = parse_devices(&run(adb, &["devices"], Duration::from_secs(10)).unwrap_or_default());
    let ports: Vec<u16> = [5555u16, 5556, 5557, 5565, 21503, 62001, 62025]
        .into_iter()
        .filter(|p| !same_as_emulator(&format!("127.0.0.1:{p}"), &listed))
        .collect();
    let handles: Vec<_> = ports
        .iter()
        .map(|p| {
            let adb = adb.to_path_buf();
            let addr = format!("127.0.0.1:{p}");
            std::thread::spawn(move || {
                // Only ask adb when something listens there.
                let sock: std::net::SocketAddr = addr.parse().unwrap();
                if std::net::TcpStream::connect_timeout(&sock, Duration::from_millis(300)).is_ok() {
                    let _ = run(&adb, &["connect", &addr], Duration::from_secs(5));
                }
            })
        })
        .collect();
    for h in handles {
        let _ = h.join();
    }
}

/// The best version text for an installed app: the store's own name while the build is the
/// one Bytestore installed (an APK can call itself "1.0" for store version 1.0.1).
pub fn shown_version(mem: &EmuMemory, package: &str, name: &str, code: i64) -> (String, bool) {
    match mem.ours.get(package) {
        Some((v, c)) if *c == code && code != 0 => (v.clone(), true),
        Some(_) => (name.to_string(), true),
        None => (name.to_string(), false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_list() {
        let out = "List of devices attached\nemulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1\n127.0.0.1:5555 offline\nR58M123 unauthorized usb:1-1 transport_id:3\n\n";
        let d = parse_devices(out);
        assert_eq!(d.len(), 3);
        assert_eq!(d[0], ("emulator-5554".into(), "device".into(), "sdk gphone64 arm64".into()));
        assert_eq!(d[1].1, "offline");
        assert_eq!(d[2].1, "unauthorized");
    }

    #[test]
    fn package_names() {
        assert!(valid_package("com.brankopopovic.bips"));
        assert!(!valid_package("a;rm -rf /"));
        assert!(!valid_package("a b"));
        assert!(!valid_package(""));
        assert!(!valid_serial("x;y"));
        assert!(valid_serial("127.0.0.1:5555"));
    }

    #[test]
    fn errors_are_plain() {
        assert!(install_error("adb: failed to install x.apk: Failure [INSTALL_FAILED_NO_MATCHING_ABIS: Failed to extract native libraries]").contains("processor"));
        assert!(install_error("Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: Package x signatures do not match]").contains("signed by someone else"));
    }

    #[test]
    fn one_phone_once() {
        let all = parse_devices("emulator-5554\tdevice\n127.0.0.1:5555\tdevice\n127.0.0.1:5565\tdevice\n");
        assert!(same_as_emulator("127.0.0.1:5555", &all));
        assert!(!same_as_emulator("127.0.0.1:5565", &all));
        assert!(!same_as_emulator("emulator-5554", &all));
    }

    #[test]
    fn start_screen() {
        let out = "priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\ncom.aistudio.braipay.qxzrtv/com.example.MainActivity\n";
        assert_eq!(launcher_component(out, "com.aistudio.braipay.qxzrtv").as_deref(), Some("com.aistudio.braipay.qxzrtv/com.example.MainActivity"));
        assert_eq!(launcher_component("No activity found", "a.b"), None);
        assert_eq!(launcher_component("a.b/.Main$Inner;rm", "a.b"), None);
    }

    #[test]
    fn version_text() {
        let mut m = EmuMemory::default();
        m.ours.insert("a.b".into(), ("1.0.1".into(), 7));
        assert_eq!(shown_version(&m, "a.b", "1.0", 7), ("1.0.1".into(), true));
        assert_eq!(shown_version(&m, "a.b", "2.0", 9), ("2.0".into(), true));
        assert_eq!(shown_version(&m, "c.d", "3", 1), ("3".into(), false));
    }
}

/// Runs against a real emulator: `BYTESTORE_LIVE_APK=<apk> BYTESTORE_LIVE_PKG=<package>
/// cargo test --lib emulator::live -- --ignored --nocapture`
#[cfg(test)]
mod live {
    use super::*;

    #[test]
    #[ignore]
    fn install_open_and_read_back() {
        let apk = PathBuf::from(std::env::var("BYTESTORE_LIVE_APK").expect("BYTESTORE_LIVE_APK"));
        let pkg = std::env::var("BYTESTORE_LIVE_PKG").expect("BYTESTORE_LIVE_PKG");
        let tools = find();
        let adb = tools.adb.expect("adb found");
        println!("adb: {}", adb.display());
        if let Some(e) = &tools.emulator {
            println!("virtual phones: {:?}", avds(e));
        }
        start_server(&adb);
        let list = devices(&adb);
        println!("devices: {list:?}");
        let d = list.iter().find(|d| d.state == "ready").expect("a ready emulator");
        install(&adb, &d.serial, &apk, false).expect("install");
        let found = installed(&adb, &d.serial, &[pkg.clone()]);
        println!("installed: {found:?}");
        assert!(found.contains_key(&pkg));
        launch(&adb, &d.serial, &pkg).expect("launch");
    }
}
