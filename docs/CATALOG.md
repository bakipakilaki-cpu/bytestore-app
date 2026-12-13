# Bytestore catalog, schema 1

The app reads `https://popovicbranko.com/api/catalog.json`. The site generator
(`site/build-catalog.mjs`) writes it from `site/apps/*.json` plus each app's GitHub releases.
The app keeps the last copy it downloaded (ETag cache) and ships a fallback copy
(`src-tauri/catalog.fallback.json`), so it works offline.

Rules the app relies on:

* `schema` is `1`. A different number means "unknown format": the app keeps its last good copy.
* Every file has `url` (https only), `size` (bytes) and `sha256` (64 lowercase hex).
  A file without a SHA-256 is left out by the generator. The app never installs a file whose hash
  does not match.
* `versions` are sorted newest first. Version strings are dotted numbers (`1.4.0`, `1.8`);
  an optional suffix after `-` (`1.5.0-beta.2`) sorts before the plain number.
* `files.<platform>` is one file object or a list of them (for different `arch` / `abi`).
  Platforms: `android`, `windows`, `macos`, `linux`.
* Text fields that are shown to people are `{ "en": "...", "sr": "..." }`; `sr` may be missing
  (the app then shows `en`).

```json
{
  "schema": 1,
  "generated": "2026-12-12T18:00:00Z",
  "site": "https://popovicbranko.com",
  "store": {
    "name": "Bytestore",
    "repo": "bakipakilaki-cpu/bytestore-app",
    "page": "https://popovicbranko.com/get/",
    "discord": "",
    "latest": "0.1.0",
    "files": {
      "android": {"url": "https://github.com/.../Bytestore-Android.apk", "size": 0, "sha256": "...", "kind": "apk", "minSdk": 26},
      "windows": {"url": "...Bytestore-Windows-Setup.exe", "size": 0, "sha256": "...", "kind": "exe-installer"},
      "macos":   {"url": "...Bytestore-macOS.dmg", "size": 0, "sha256": "...", "kind": "dmg", "arch": "universal"},
      "linux":   [{"url": "...Bytestore-Linux.AppImage", "size": 0, "sha256": "...", "kind": "appimage", "arch": "x86_64"},
                  {"url": "...Bytestore-Linux.deb", "size": 0, "sha256": "...", "kind": "deb", "arch": "x86_64"}]
    }
  },
  "categories": [
    {"id": "games", "name": {"en": "Games", "sr": "Igre"}, "icon": "gamepad"},
    {"id": "tools", "name": {"en": "Tools", "sr": "Alati"}, "icon": "wrench"}
  ],
  "featured": ["olc-ai"],
  "apps": [
    {
      "id": "my-app",
      "name": {"en": "My App", "sr": "Moja aplikacija"},
      "developer": "Name",
      "icon": "https://popovicbranko.com/assets/apps/my-app/icon-512.png",
      "screenshots": ["https://..."],
      "summary": {"en": "...", "sr": "..."},
      "description": {"en": "...", "sr": "..."},
      "categories": ["tools"],
      "links": {"website": "...", "source": "...", "privacy": "..."},
      "added": "2026-09-10",
      "updated": "2026-12-01",
      "android": {"package": "com.dev.myapp", "signerSha256": ["AB:CD:..."]},
      "macos": {"bundleId": "com.dev.myapp", "app": "My App.app"},
      "windows": {"exe": "MyApp.exe", "uninstallDisplayName": "My App"},
      "linux": {"exe": "my-app", "desktopId": "my-app.desktop", "debPackage": "my-app"},
      "versions": [
        {
          "version": "1.4.0", "date": "2026-12-01", "channel": "stable",
          "notes": {"en": "...", "sr": "..."},
          "files": {
            "android": {"url": "...", "size": 0, "sha256": "...", "kind": "apk", "minSdk": 26, "abi": ["arm64-v8a", "armeabi-v7a", "x86_64"]},
            "windows": {"url": "...", "size": 0, "sha256": "...", "kind": "zip", "arch": "x64"},
            "macos":   {"url": "...", "size": 0, "sha256": "...", "kind": "zip", "arch": "universal", "minOS": "12.0"},
            "linux":   {"url": "...", "size": 0, "sha256": "...", "kind": "appimage", "arch": "x86_64"}
          }
        }
      ]
    }
  ]
}
```

File kinds:

| platform | kind | what the app does |
|---|---|---|
| android | `apk` | checks the signing certificate, installs with PackageInstaller |
| windows | `zip` | unpacks to `%LOCALAPPDATA%\Bytestore\Apps\<id>`, adds Settings → Apps entry and shortcuts |
| windows | `exe` | a portable single exe, stored like a zip |
| windows | `exe-installer` | runs it with `silentArgs` (else shows its window) |
| windows | `msi` | runs `msiexec /i` (quiet when `silentArgs` is given) |
| macos | `zip`, `dmg` | copies the `.app` to `~/Applications/Bytestore/<id>/` |
| linux | `appimage` | stores it in `~/.local/share/bytestore/apps/<id>/` + menu entry |
| linux | `tar.gz`, `zip` | unpacks to the same folder + menu entry |
| linux | `deb` | hands it to the system installer |

Optional file fields: `arch` (`x64`, `arm64`, `universal`, `x86_64`, `aarch64`), `abi` (Android list),
`minSdk`, `minOS`, `silentArgs` (list of strings).

Optional app fields: `web` (`{"url": "https://..."}`: a web app, opened in the browser),
`launchArgs` per platform object (`"windows": {"exe": "...", "args": ["--fullscreen"]}`).
