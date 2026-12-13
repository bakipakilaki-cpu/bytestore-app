# Testing Bytestore

## Automatic tests

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib          # Rust unit tests
cargo test --manifest-path src-tauri/Cargo.toml --test e2e     # download → verify → install → uninstall, local server
npx tsc --noEmit                                                # TypeScript
cd site && node --test test/*.test.mjs                           # catalog generator and pages
```

The unit tests cover version order, catalog parsing and file choice, safe unzip/untar (zip-slip,
symlinks, sizes), records and settings files, hashing and deep links. The e2e test starts a small
HTTP server on 127.0.0.1, serves a zip, downloads it with Range requests, checks the SHA-256,
installs it into a temporary folder, checks the marker file and removes it again. It also checks
that a wrong hash is refused and nothing is installed.

CI runs the unit tests on every release build.

## Trying the app with a local catalog

Debug builds can read another catalog:

```bash
cd site/dist && python3 -m http.server 8787 --bind 127.0.0.1 &
BYTESTORE_CATALOG=http://127.0.0.1:8787/api/catalog.json npm run tauri dev
```

Plain `http://` is only allowed for 127.0.0.1, localhost and 10.0.2.2 (the Android emulator's
name for the computer), and only in debug builds. Release builds always use
`https://popovicbranko.com/api/catalog.json`.

## Screens in a normal browser

```bash
npm run build && node scripts/preview.mjs
```

Open `http://127.0.0.1:8790/?demo=1`. A stand-in for the Rust side (`scripts/preview/mock.js`)
answers the window's calls, so the phone, tablet and desktop layouts, Serbian text and both
themes can be checked without building the app. Options: `os=android`, `lang=sr`, `theme=dark`,
`offline=1`, `store=available`.

## By hand, per system

Each release, on each system:

1. First start: intro plays once (skip with Esc / Enter / Space / click), language follows the system.
2. Home, a category, search (try `placanje` in Serbian: it finds "plaćanje", accents do not matter), an app page.
3. Install a small app, pause and resume it, cancel another one.
4. Open the app from Bytestore; play time grows after closing it.
5. Install an older version from "All versions": the app is pinned and the note shows;
   "Go to newest" updates it.
6. Repair, Show files, shortcuts on/off, Uninstall (Bytestore's own files go to the Trash).
7. An app installed by hand shows "Found on this device" and is never deleted.
8. Settings: theme, glass/solid, accent, speed limit, Wi-Fi only, export/import, logs.
9. Links: `bytestore://app/<id>` and `https://popovicbranko.com/app/<id>` open the app page;
   `bytestore://install/<id>` asks first.
10. Keyboard only: Tab through everything, `/` focuses search, Esc closes dialogs.
11. Screen reader (VoiceOver / Narrator / TalkBack / Orca): buttons and progress are read out.

### Android

* First install asks for "Install unknown apps" once.
* Updates of apps that Bytestore installed go through without a prompt on Android 12+.
* Turn on "Wi-Fi only", switch to mobile data: downloads wait.
* Leave the app during a download: the notification stays and the download finishes.
* An APK signed with a different key is refused with a clear message.

### Windows

* The app appears in Settings → Apps with an uninstall entry; uninstalling there works.
* Start menu and desktop shortcuts appear and go away on uninstall.

### macOS

* Apps go to `~/Applications/Bytestore`, open without the quarantine warning, show in Launchpad.

### Linux

* AppImage apps get a menu entry and an icon; `.deb` apps install through the password prompt.
