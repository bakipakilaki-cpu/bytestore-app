//! End to end, without a window: a local HTTP server serves a zip, Bytestore downloads it in
//! parallel byte ranges (with pause and resume), checks the SHA-256, unpacks it and marks it.
use bytestore_app_lib::download::{self, Control, DlError, Limiter, Request};
use bytestore_app_lib::{extract, records};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;

/// A zip with one big stored file (so the download is split into several ranges) and a small one.
fn make_zip() -> Vec<u8> {
    let mut big = vec![0u8; 12 * 1024 * 1024];
    let mut x: u32 = 2463534242;
    for b in big.iter_mut() {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        *b = x as u8;
    }
    let mut out = std::io::Cursor::new(Vec::new());
    {
        let mut z = zip::ZipWriter::new(&mut out);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        z.start_file("Test App/data.bin", opts).unwrap();
        z.write_all(&big).unwrap();
        z.start_file("Test App/readme.txt", opts).unwrap();
        z.write_all(b"hello from the test app").unwrap();
        z.finish().unwrap();
    }
    out.into_inner()
}

fn sha_hex(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

/// Serves `body` at any path. `ranges`: answer Range requests with 206. `delay_ms`: pause after
/// every 64 KB, to make a download slow enough to pause.
async fn serve(body: Arc<Vec<u8>>, ranges: bool, delay_ms: u64) -> (String, Arc<AtomicU64>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicU64::new(0));
    let h2 = hits.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let body = body.clone();
            let hits = h2.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match sock.read(&mut tmp).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => buf.extend_from_slice(&tmp[..n]),
                    }
                }
                hits.fetch_add(1, Ordering::Relaxed);
                let head = String::from_utf8_lossy(&buf).to_ascii_lowercase();
                let total = body.len() as u64;
                let range = head.lines().find_map(|l| l.strip_prefix("range: bytes=")).and_then(|r| {
                    let (a, b) = r.trim().split_once('-')?;
                    let a: u64 = a.parse().ok()?;
                    let b: u64 = if b.is_empty() { total - 1 } else { b.parse().ok()? };
                    Some((a, b.min(total - 1)))
                });
                let (status, start, end) = match range {
                    Some((a, b)) if ranges && a < total => ("206 Partial Content", a, b),
                    _ => ("200 OK", 0, total - 1),
                };
                let mut hdr = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: application/zip\r\nConnection: close\r\n",
                    end - start + 1
                );
                if status.starts_with("206") {
                    hdr.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\nAccept-Ranges: bytes\r\n"));
                }
                hdr.push_str("\r\n");
                if sock.write_all(hdr.as_bytes()).await.is_err() {
                    return;
                }
                for chunk in body[start as usize..=end as usize].chunks(64 * 1024) {
                    if sock.write_all(chunk).await.is_err() {
                        return;
                    }
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                }
                let _ = sock.shutdown().await;
            });
        }
    });
    (format!("http://{addr}/files/Test-App-macOS.zip"), hits)
}

fn progress_sink() -> (Arc<dyn Fn(u64, u64) + Send + Sync>, Arc<AtomicU64>) {
    let seen = Arc::new(AtomicU64::new(0));
    let s2 = seen.clone();
    (Arc::new(move |done, _total| s2.store(done, Ordering::Relaxed)), seen)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn download_verify_unpack_and_mark() {
    let zip = Arc::new(make_zip());
    let sha = sha_hex(&zip);
    let (url, hits) = serve(zip.clone(), true, 0).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("Test-App-macOS.zip.bytestore-12345678");
    let (_tx, rx) = watch::channel(Control::Run);
    let (progress, seen) = progress_sink();
    let req = Request { url: &url, dest: &dest, size: zip.len() as u64, sha256: &sha, connections: 4 };
    let n = download::download(&download::client(), &req, Arc::new(Limiter::default()), rx, progress).await.unwrap();

    assert_eq!(n, zip.len() as u64);
    assert_eq!(download::sha256_file(&dest).unwrap(), sha);
    assert!(hits.load(Ordering::Relaxed) >= 3, "expected the probe plus several range requests");
    assert_eq!(seen.load(Ordering::Relaxed), zip.len() as u64);

    let app = dir.path().join("apps/test-app");
    extract::unzip(&dest, &app).unwrap();
    assert_eq!(std::fs::read_to_string(app.join("Test App/readme.txt")).unwrap(), "hello from the test app");
    assert_eq!(std::fs::metadata(app.join("Test App/data.bin")).unwrap().len(), 12 * 1024 * 1024);
    records::write_marker(&app, "test-app", "1.0.0").unwrap();
    assert!(records::has_marker(&app, "test-app"));
    assert!(!records::has_marker(&app, "another-app"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn wrong_hash_is_refused_and_deleted() {
    let zip = Arc::new(make_zip());
    let (url, _) = serve(zip.clone(), true, 0).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("bad.zip");
    let (_tx, rx) = watch::channel(Control::Run);
    let (progress, _) = progress_sink();
    let wrong = "0".repeat(64);
    let req = Request { url: &url, dest: &dest, size: zip.len() as u64, sha256: &wrong, connections: 4 };
    let err = download::download(&download::client(), &req, Arc::new(Limiter::default()), rx, progress).await.unwrap_err();
    assert!(matches!(err, DlError::HashMismatch), "got {err}");
    assert!(!dest.exists());
    let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().collect();
    assert!(left.is_empty(), "partial files were left behind: {left:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pause_then_resume_continues() {
    let zip = Arc::new(make_zip());
    let sha = sha_hex(&zip);
    let (url, _) = serve(zip.clone(), true, 4).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("slow.zip");
    let size = zip.len() as u64;

    let (tx, rx) = watch::channel(Control::Run);
    let (progress, seen) = progress_sink();
    let client = download::client();
    let task = {
        let (url, dest, sha, client) = (url.clone(), dest.clone(), sha.clone(), client.clone());
        tokio::spawn(async move {
            let req = Request { url: &url, dest: &dest, size, sha256: &sha, connections: 3 };
            download::download(&client, &req, Arc::new(Limiter::default()), rx, progress).await
        })
    };
    while seen.load(Ordering::Relaxed) < 2 * 1024 * 1024 {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tx.send(Control::Pause).unwrap();
    let first = task.await.unwrap();
    assert!(matches!(first, Err(DlError::Paused)), "expected a pause");
    let paused_at = seen.load(Ordering::Relaxed);
    assert!(paused_at < size);
    // Let the resume file be written.
    tokio::time::sleep(Duration::from_millis(100)).await;

    let (_tx2, rx2) = watch::channel(Control::Run);
    let (progress2, seen2) = progress_sink();
    let req = Request { url: &url, dest: &dest, size, sha256: &sha, connections: 3 };
    let n = download::download(&client, &req, Arc::new(Limiter::default()), rx2, progress2).await.unwrap();
    assert_eq!(n, size);
    assert_eq!(download::sha256_file(&dest).unwrap(), sha);
    assert_eq!(seen2.load(Ordering::Relaxed), size);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn server_without_ranges_still_works() {
    let zip = Arc::new(make_zip());
    let sha = sha_hex(&zip);
    let (url, _) = serve(zip.clone(), false, 0).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("plain.zip");
    let (_tx, rx) = watch::channel(Control::Run);
    let (progress, _) = progress_sink();
    let req = Request { url: &url, dest: &dest, size: zip.len() as u64, sha256: &sha, connections: 6 };
    download::download(&download::client(), &req, Arc::new(Limiter::default()), rx, progress).await.unwrap();
    assert_eq!(download::sha256_file(&dest).unwrap(), sha);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancel_removes_partial_files() {
    let zip = Arc::new(make_zip());
    let sha = sha_hex(&zip);
    let (url, _) = serve(zip.clone(), true, 6).await;
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("cancel.zip");
    let (tx, rx) = watch::channel(Control::Run);
    let (progress, seen) = progress_sink();
    let size = zip.len() as u64;
    let task = {
        let (url, dest, sha) = (url.clone(), dest.clone(), sha.clone());
        tokio::spawn(async move {
            let req = Request { url: &url, dest: &dest, size, sha256: &sha, connections: 2 };
            download::download(&download::client(), &req, Arc::new(Limiter::default()), rx, progress).await
        })
    };
    while seen.load(Ordering::Relaxed) < 512 * 1024 {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tx.send(Control::Cancel).unwrap();
    assert!(matches!(task.await.unwrap(), Err(DlError::Cancelled)));
    download::remove_partial(&dest);
    assert!(!dest.exists());
    let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().collect();
    assert!(left.is_empty(), "files left behind: {left:?}");
}
