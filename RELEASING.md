# Releasing Bytestore

A tag like `store-v0.2.0` builds everything on GitHub Actions (`.github/workflows/release.yml`)
and makes a GitHub release with these files (the names never change, so links stay the same):

| File | For |
|---|---|
| `Bytestore-Windows-Setup.exe` | Windows installer (per user, no admin) |
| `Bytestore-Windows.msi` | Windows, for admins / deployment |
| `Bytestore-macOS.dmg`, `Bytestore-macOS.zip` | macOS 11+, Apple Silicon and Intel |
| `Bytestore-Linux.AppImage`, `Bytestore-Linux.deb` | Linux x86_64 |
| `Bytestore-Android.apk` | Android 8+ |
| `Bytestore-macOS.app.tar.gz` | used by the self-updater |
| `latest.json` | the self-updater reads this |
| `SHA256SUMS.txt` | checksums |

Download links that always point at the newest release:
`https://github.com/bakipakilaki-cpu/bytestore-app/releases/latest/download/<file>`

## Every release

1. Make sure `main` builds: `npm run build` and `cargo test --manifest-path src-tauri/Cargo.toml --lib`.
2. Tag and push (the version comes from the tag):
   ```bash
   git tag store-v0.2.0
   git push origin store-v0.2.0
   ```
3. Wait for the **release** workflow to finish (about 20–30 min).
4. Update the site so the download page and the catalog know the new version:
   ```bash
   node site/build-catalog.mjs --fallback src-tauri/catalog.fallback.json
   ```
   Then upload `site/dist/*` to the website root (see "Website" below).

Installed copies of Bytestore find the update themselves: desktop through `latest.json`,
Android through `store.files.android` in the catalog.

## One-time setup

### Keys (already made, in `~/.bytestore-keys`, back them up somewhere safe)

| File | What it is | If it is lost |
|---|---|---|
| `updater.key` + `updater.key.password` | signs desktop updates | installed copies stop taking updates; users must reinstall |
| `android.jks` + `android.jks.password` | signs the APK (alias `bytestore`) | Android refuses updates; users must uninstall first |

Never commit them and never paste them into chat or issues.

### GitHub secrets

Set once. Easiest: double-click **`set-github-secrets.command`** in this folder.
The release stops if the Android key is missing, so a wrongly signed APK never goes out.
By hand (run in this folder, `gh` must be logged in):

```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.bytestore-keys/updater.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD < ~/.bytestore-keys/updater.key.password
base64 -i ~/.bytestore-keys/android.jks | gh secret set ANDROID_KEYSTORE
gh secret set ANDROID_KEYSTORE_PASSWORD < ~/.bytestore-keys/android.jks.password
gh secret set ANDROID_KEY_ALIAS --body bytestore
```

Without the updater secrets the release has no `latest.json` (no self-update). Without the Android
secrets the APK is signed with a throwaway key and cannot update an earlier install.

### Optional: Apple Developer ID (removes the macOS "unidentified developer" warning)

Needs a paid Apple Developer account. Add `APPLE_CERTIFICATE` (base64 .p12),
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for notarizing `APPLE_ID`,
`APPLE_PASSWORD` (app-specific password) and `APPLE_TEAM_ID`. Without them the app is signed
ad hoc: it runs, but a copy downloaded with a browser must be opened with right-click → Open the
first time. `install.sh` avoids this.

### Optional: Windows code signing

Without a certificate, SmartScreen may warn on the first runs ("More info → Run anyway").
A certificate can be added later with `bundle.windows.signCommand`.

## Android developer verification

Google requires developer verification for apps installed outside Play: since 30 Sep 2026 in
Brazil, Indonesia, Singapore and Thailand, and in more countries from 2027. When it reaches
Serbia, register the package `rs.popovicbranko.bytestore` and the key fingerprint below in the
Android Developer Console, or the APK will be blocked on certified phones there.

Key fingerprint (SHA-256, also in `site/store.json` and `/.well-known/assetlinks.json`):
`04:77:2C:EA:CA:9A:5D:14:8B:3A:56:9B:AB:BC:6B:0A:96:F9:BC:9F:8D:67:AB:B4:66:BC:F6:08:FA:4D:AA:FD`

## Website

`site/build-catalog.mjs` writes `site/dist/`:

* `api/catalog.json` – what the app reads
* `app/<id>/index.html` – share pages
* `get/index.html`, `get/privacy.html` – download page and privacy policy
* `install.sh`, `install.ps1` – one-line installers
* `.well-known/assetlinks.json` – Android App Links (when the key fingerprint is set)

Copy them to the website root and merge `site/htaccess-snippet.txt` into `.htaccess` once.
