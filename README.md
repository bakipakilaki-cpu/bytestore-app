# Bytestore

The Bytestore app for **Windows, macOS, Linux and Android**: browse the apps on
[popovicbranko.com](https://popovicbranko.com/get/), install them, keep them updated, go back to an
older version, start them and remove them.

**Download:** <https://popovicbranko.com/get/> or the [latest release](https://github.com/bakipakilaki-cpu/bytestore-app/releases/latest).

One line, from a terminal:

```bash
curl -fsSL https://popovicbranko.com/install.sh | sh
```

```powershell
irm https://popovicbranko.com/install.ps1 | iex
```

## What it does

* Store: home, categories, search (accents don't matter), app pages with screenshots, versions and share links (with QR code).
* Installs: parallel downloads that resume, a SHA-256 check on every file, free-space check, pause / resume / cancel, Wi-Fi only, speed limit.
* Updates: automatic or by hand, per app; go back to any older version (the app then stays on it until you choose otherwise); repair.
* Finds apps you installed yourself and never deletes what it did not install. Removed files go to the Trash.
* Starts apps and counts play time. Shortcuts on the desktop and in the Start menu / app menu.
* Updates itself (signed). English and Serbian. Keyboard and screen-reader friendly. No tracking.

## Build

Needs Node 22+, Rust (stable) and, for Android, the Android SDK + NDK 27 and Java 21.

```bash
npm ci
npm run tauri dev                    # run it
npm run tauri build                  # installers for this computer
npm run tauri android build -- --apk # Android
```

* [docs/CATALOG.md](docs/CATALOG.md) – the catalog format
* [PUBLISHING.md](PUBLISHING.md) – adding an app to the store
* [RELEASING.md](RELEASING.md) – making a Bytestore release
* [TESTING.md](TESTING.md) – tests and checks

Made by Branko Popović.
