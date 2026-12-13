//! Fast, resumable downloads: several `Range` connections at once, retries with backoff,
//! resume after pause, crash or restart (positions are saved next to the file), an optional
//! speed limit, and a mandatory SHA-256 check before the file is handed over.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;

pub const USER_AGENT: &str = concat!("Bytestore/", env!("CARGO_PKG_VERSION"));
const MIN_SEGMENT: u64 = 4 * 1024 * 1024;
const MAX_ATTEMPTS: u32 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Control {
    Run,
    Pause,
    Cancel,
}

#[derive(Debug)]
pub enum DlError {
    Paused,
    Cancelled,
    HashMismatch,
    Failed(String),
}

impl std::fmt::Display for DlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DlError::Paused => write!(f, "paused"),
            DlError::Cancelled => write!(f, "cancelled"),
            DlError::HashMismatch => write!(f, "The download is damaged (SHA-256 does not match). It was deleted."),
            DlError::Failed(m) => write!(f, "{m}"),
        }
    }
}

/// Bytes per second shared by every running download. 0 = no limit.
#[derive(Default)]
pub struct Limiter {
    pub rate: AtomicU64,
    bucket: Mutex<Option<(Instant, f64)>>,
}

impl Limiter {
    async fn take(&self, n: u64) {
        let rate = self.rate.load(Ordering::Relaxed);
        if rate == 0 {
            return;
        }
        let wait = {
            let mut b = self.bucket.lock().unwrap();
            let now = Instant::now();
            let (last, tokens) = b.unwrap_or((now, rate as f64));
            let tokens = (tokens + now.duration_since(last).as_secs_f64() * rate as f64).min(rate as f64) - n as f64;
            *b = Some((now, tokens));
            if tokens < 0.0 { -tokens / rate as f64 } else { 0.0 }
        };
        if wait > 0.0 {
            tokio::time::sleep(Duration::from_secs_f64(wait.min(5.0))).await;
        }
    }
}

pub struct Request<'a> {
    pub url: &'a str,
    pub dest: &'a Path,
    pub size: u64,
    pub sha256: &'a str,
    pub connections: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Segment {
    start: u64,
    end: u64, // inclusive
    pos: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct ResumeState {
    sha256: String,
    size: u64,
    segments: Vec<Segment>,
}

fn part_path(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

fn state_path(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_owned();
    s.push(".resume.json");
    PathBuf::from(s)
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            // Never let an https download be redirected to plain http.
            if attempt.url().scheme() != "https" && attempt.previous().iter().any(|u| u.scheme() == "https") {
                attempt.error("redirect to a non-https address")
            } else if attempt.previous().len() > 10 {
                attempt.error("too many redirects")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .expect("http client")
}

/// SHA-256 of a file, as 64 lowercase hex characters.
pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

pub fn remove_partial(dest: &Path) {
    let _ = std::fs::remove_file(part_path(dest));
    let _ = std::fs::remove_file(state_path(dest));
}

/// Resolves when the job is paused or cancelled (never, if nobody controls it any more).
pub async fn stopped(ctl: &mut watch::Receiver<Control>) -> Control {
    loop {
        let c = *ctl.borrow_and_update();
        if c != Control::Run {
            return c;
        }
        if ctl.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

async fn wait_backoff(attempt: u32, ctl: &mut watch::Receiver<Control>) -> Result<(), DlError> {
    let secs = (1u64 << attempt.min(5)).min(30);
    tokio::select! {
        _ = tokio::time::sleep(Duration::from_secs(secs)) => Ok(()),
        c = stopped(ctl) => Err(stop_reason(c)),
    }
}

fn stop_reason(c: Control) -> DlError {
    match c {
        Control::Cancel => DlError::Cancelled,
        _ => DlError::Paused,
    }
}

/// Learns the real size and whether byte ranges work.
async fn probe(client: &reqwest::Client, url: &str) -> Result<(u64, bool), String> {
    let r = client
        .get(url)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .send()
        .await
        .map_err(|e| format!("Could not reach the download server: {e}"))?;
    let status = r.status();
    if status.as_u16() == 206 {
        let total = r
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.rsplit('/').next())
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0);
        return Ok((total, total > 0));
    }
    if status.is_success() {
        return Ok((r.content_length().unwrap_or(0), false));
    }
    Err(format!("Download failed (HTTP {})", status.as_u16()))
}

/// Downloads `req.url` to `req.dest`, checking size and SHA-256. Returns the number of bytes.
/// On pause the partial file and positions stay, and the next call continues from there.
pub async fn download(
    client: &reqwest::Client,
    req: &Request<'_>,
    limiter: Arc<Limiter>,
    mut ctl: watch::Receiver<Control>,
    progress: Arc<dyn Fn(u64, u64) + Send + Sync>,
) -> Result<u64, DlError> {
    let dest = req.dest;
    let want_sha = req.sha256.to_ascii_lowercase();
    // Already here and correct (for example after a crash during install).
    if dest.exists() {
        if let Ok(h) = sha256_file(dest) {
            if h == want_sha {
                return Ok(req.size);
            }
        }
        let _ = std::fs::remove_file(dest);
    }
    if let Some(p) = dest.parent() {
        std::fs::create_dir_all(p).map_err(|e| DlError::Failed(e.to_string()))?;
    }
    let part = part_path(dest);
    let spath = state_path(dest);

    // Resume when the saved positions belong to the same file.
    let mut state: Option<ResumeState> = std::fs::read(&spath)
        .ok()
        .and_then(|b| serde_json::from_slice::<ResumeState>(&b).ok())
        .filter(|s| s.sha256 == want_sha && s.size == req.size && part.metadata().map(|m| m.len() == s.size).unwrap_or(false));

    if state.is_none() {
        remove_partial(dest);
        let mut attempt = 0;
        let (total, ranges) = loop {
            match probe(client, req.url).await {
                Ok(x) => break x,
                Err(e) => {
                    attempt += 1;
                    if attempt >= MAX_ATTEMPTS {
                        return Err(DlError::Failed(e));
                    }
                    wait_backoff(attempt, &mut ctl).await?;
                }
            }
        };
        if req.size > 0 && total > 0 && total != req.size {
            return Err(DlError::Failed(format!(
                "The server's file has a different size than the store expects ({total} vs {}). Not downloading it.",
                req.size
            )));
        }
        let size = if req.size > 0 { req.size } else { total };
        if ranges && size > 0 {
            let n = req.connections.clamp(1, 16).min(size.div_ceil(MIN_SEGMENT) as usize).max(1) as u64;
            let step = size.div_ceil(n);
            let segments = (0..n)
                .map(|i| {
                    let start = i * step;
                    let end = ((i + 1) * step).min(size) - 1;
                    Segment { start, end, pos: start }
                })
                .filter(|s| s.start <= s.end)
                .collect();
            let f = std::fs::File::create(&part).map_err(|e| DlError::Failed(e.to_string()))?;
            f.set_len(size).map_err(|e| DlError::Failed(e.to_string()))?;
            state = Some(ResumeState { sha256: want_sha.clone(), size, segments });
        }
    }

    let total_size = state.as_ref().map(|s| s.size).unwrap_or(req.size);
    let done = Arc::new(AtomicU64::new(
        state.as_ref().map(|s| s.segments.iter().map(|g| g.pos - g.start).sum()).unwrap_or(0),
    ));
    progress(done.load(Ordering::Relaxed), total_size);

    match state {
        Some(st) => {
            let shared = Arc::new(Mutex::new(st));
            let save = |s: &ResumeState| {
                if let Ok(b) = serde_json::to_vec(s) {
                    let tmp = spath.with_extension("tmp");
                    if std::fs::write(&tmp, b).is_ok() {
                        let _ = std::fs::rename(&tmp, &spath);
                    }
                }
            };
            save(&shared.lock().unwrap());
            let count = shared.lock().unwrap().segments.len();
            let mut tasks = Vec::new();
            for i in 0..count {
                let client = client.clone();
                let url = req.url.to_string();
                let part = part.clone();
                let shared = shared.clone();
                let done = done.clone();
                let limiter = limiter.clone();
                let ctl = ctl.clone();
                let progress = progress.clone();
                tasks.push(tokio::spawn(async move {
                    run_segment(&client, &url, &part, i, shared, done, total_size, limiter, ctl, progress).await
                }));
            }
            // Save positions every second while the parts run.
            let saver = {
                let shared = shared.clone();
                let spath = spath.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        let s = shared.lock().unwrap().clone();
                        if let Ok(b) = serde_json::to_vec(&s) {
                            let tmp = spath.with_extension("tmp");
                            if std::fs::write(&tmp, b).is_ok() {
                                let _ = std::fs::rename(&tmp, &spath);
                            }
                        }
                    }
                })
            };
            let mut first_err: Option<DlError> = None;
            for t in tasks {
                match t.await {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                    Err(e) => {
                        if first_err.is_none() {
                            first_err = Some(DlError::Failed(e.to_string()));
                        }
                    }
                }
            }
            saver.abort();
            save(&shared.lock().unwrap());
            if let Some(e) = first_err {
                if matches!(e, DlError::Cancelled) {
                    remove_partial(dest);
                }
                return Err(e);
            }
        }
        None => {
            // The server does not support ranges: one stream, from the start.
            let mut attempt = 0;
            loop {
                done.store(0, Ordering::Relaxed);
                match single_stream(client, req.url, &part, &done, total_size, &limiter, &mut ctl, &progress).await {
                    Ok(()) => break,
                    Err(DlError::Failed(m)) => {
                        attempt += 1;
                        if attempt >= MAX_ATTEMPTS {
                            remove_partial(dest);
                            return Err(DlError::Failed(m));
                        }
                        wait_backoff(attempt, &mut ctl).await?;
                    }
                    Err(e) => {
                        remove_partial(dest);
                        return Err(e);
                    }
                }
            }
        }
    }

    // Size and hash: never hand over a file that does not match the catalog.
    let len = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if total_size > 0 && len != total_size {
        remove_partial(dest);
        return Err(DlError::Failed("The download is incomplete. Please try again.".into()));
    }
    let part2 = part.clone();
    let got = tokio::task::spawn_blocking(move || sha256_file(&part2))
        .await
        .map_err(|e| DlError::Failed(e.to_string()))?
        .map_err(|e| DlError::Failed(e.to_string()))?;
    if got != want_sha {
        log::warn!("sha256 mismatch for {}: got {got}, want {want_sha}", req.url);
        remove_partial(dest);
        return Err(DlError::HashMismatch);
    }
    std::fs::rename(&part, dest).map_err(|e| DlError::Failed(e.to_string()))?;
    let _ = std::fs::remove_file(&spath);
    progress(len, len);
    Ok(len)
}

#[allow(clippy::too_many_arguments)]
async fn run_segment(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    index: usize,
    shared: Arc<Mutex<ResumeState>>,
    done: Arc<AtomicU64>,
    total: u64,
    limiter: Arc<Limiter>,
    mut ctl: watch::Receiver<Control>,
    progress: Arc<dyn Fn(u64, u64) + Send + Sync>,
) -> Result<(), DlError> {
    let mut attempt = 0u32;
    loop {
        let (pos, end) = {
            let s = shared.lock().unwrap();
            (s.segments[index].pos, s.segments[index].end)
        };
        if pos > end {
            return Ok(());
        }
        let c = *ctl.borrow();
        if c != Control::Run {
            return Err(stop_reason(c));
        }
        let result: Result<(), String> = async {
            let r = client
                .get(url)
                .header(reqwest::header::RANGE, format!("bytes={pos}-{end}"))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if r.status().as_u16() != 206 {
                return Err(format!("HTTP {}", r.status().as_u16()));
            }
            let mut file = tokio::fs::OpenOptions::new().write(true).open(part).await.map_err(|e| e.to_string())?;
            file.seek(std::io::SeekFrom::Start(pos)).await.map_err(|e| e.to_string())?;
            let mut stream = r.bytes_stream();
            let mut at = pos;
            loop {
                let next = tokio::select! {
                    n = stream.next() => n,
                    _ = stopped(&mut ctl) => { file.flush().await.ok(); return Err("stop".into()); }
                };
                let Some(chunk) = next else { break };
                let chunk = chunk.map_err(|e| e.to_string())?;
                let keep = chunk.len().min((end + 1 - at) as usize);
                limiter.take(keep as u64).await;
                file.write_all(&chunk[..keep]).await.map_err(|e| e.to_string())?;
                at += keep as u64;
                shared.lock().unwrap().segments[index].pos = at;
                let d = done.fetch_add(keep as u64, Ordering::Relaxed) + keep as u64;
                progress(d, total);
                if at > end {
                    break;
                }
            }
            file.flush().await.map_err(|e| e.to_string())?;
            Ok(())
        }
        .await;
        match result {
            Ok(()) => {
                let s = shared.lock().unwrap();
                if s.segments[index].pos > s.segments[index].end {
                    return Ok(());
                }
                // The stream ended early: go round again from where it stopped.
            }
            Err(e) if e == "stop" => {
                let c = *ctl.borrow();
                return Err(stop_reason(c));
            }
            Err(e) => {
                attempt += 1;
                log::info!("segment {index} of {url}: {e} (attempt {attempt})");
                if attempt >= MAX_ATTEMPTS {
                    return Err(DlError::Failed(format!("Download failed: {e}")));
                }
                wait_backoff(attempt, &mut ctl).await?;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn single_stream(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    done: &AtomicU64,
    total: u64,
    limiter: &Limiter,
    ctl: &mut watch::Receiver<Control>,
    progress: &Arc<dyn Fn(u64, u64) + Send + Sync>,
) -> Result<(), DlError> {
    let r = client.get(url).send().await.map_err(|e| DlError::Failed(e.to_string()))?;
    if !r.status().is_success() {
        return Err(DlError::Failed(format!("Download failed (HTTP {})", r.status().as_u16())));
    }
    let mut file = tokio::fs::File::create(part).await.map_err(|e| DlError::Failed(e.to_string()))?;
    let mut stream = r.bytes_stream();
    loop {
        let next = tokio::select! {
            n = stream.next() => n,
            c = stopped(ctl) => return Err(stop_reason(c)),
        };
        let Some(chunk) = next else { break };
        let chunk = chunk.map_err(|e| DlError::Failed(e.to_string()))?;
        limiter.take(chunk.len() as u64).await;
        file.write_all(&chunk).await.map_err(|e| DlError::Failed(e.to_string()))?;
        let d = done.fetch_add(chunk.len() as u64, Ordering::Relaxed) + chunk.len() as u64;
        if total > 0 && d > total {
            return Err(DlError::Failed("The server sent more data than expected.".into()));
        }
        progress(d, total);
    }
    file.flush().await.map_err(|e| DlError::Failed(e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn hashes_files() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.txt");
        std::fs::File::create(&p).unwrap().write_all(b"abc").unwrap();
        assert_eq!(
            sha256_file(&p).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
