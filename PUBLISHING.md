# Publishing an app in Bytestore

Bytestore reads one file, `https://popovicbranko.com/api/catalog.json`. It is built from GitHub
releases, so publishing is three steps.

## 1. Make a GitHub release

Tag it `vX.Y.Z` (for example `v1.4.0`) and attach the files with these names (`<App>` is your
repo name, or `github.assetName`):

| Platform | File |
|---|---|
| Android | `<App>-Android.apk` |
| Windows | `<App>-Windows.zip` or `<App>-Windows-Setup.exe` |
| macOS | `<App>-macOS.zip` (or `<App>-macOS.dmg`) |
| Linux | `<App>-Linux.AppImage` (or `<App>-Linux.tar.gz`, `<App>-Linux.deb`) |

Leave out what you don't have. The Windows and Linux default names are taken as x64 / x86_64.
Upload the files to GitHub as they are: GitHub stores a SHA-256 for every file, and a file
without one is not listed. Drafts and pre-releases are skipped.

## 2. Add or update `site/apps/<id>.json`

`<id>` is lowercase letters, digits and dashes. It is also the page address,
`https://popovicbranko.com/app/<id>/`. Full example:

```json
{
  "id": "my-app",
  "name": { "en": "My App", "sr": "Moja aplikacija" },
  "developer": "Your Name",
  "icon": "https://example.com/my-app/icon-512.png",
  "screenshots": ["https://example.com/my-app/1.png", "https://example.com/my-app/2.png"],
  "summary": { "en": "One line about the app.", "sr": "Jedna rečenica o aplikaciji." },
  "description": { "en": "A few short paragraphs.\n\nBlank line = new paragraph.", "sr": "..." },
  "categories": ["tools"],
  "links": { "website": "https://example.com", "privacy": "https://example.com/privacy" },
  "github": { "repo": "you/MyApp", "tagPrefix": "v", "includePrereleases": false },
  "android": { "package": "com.you.myapp", "signerSha256": ["AB:CD:...:EF"] },
  "windows": { "exe": "MyApp.exe" },
  "macos": { "bundleId": "com.you.myapp", "app": "My App.app" },
  "linux": { "exe": "my-app" },
  "notes": { "1.4.0": { "en": "What changed.", "sr": "Šta je novo." } }
}
```

* `icon` and `screenshots`: `https://` links, or a path under `site/` such as `assets/apps/my-app/icon.png`
  (copied to the site, so it loads from popovicbranko.com). Empty `icon`: the app shows the first letter.
* `categories`: ids from `site/categories.json`.
* `notes` is optional. Without it, the release text from GitHub is used.
* `links.source` is filled in from the repo when you leave it out.

Other file names? Add `assets` with a pattern per file. `*` matches anything and `{version}` is the
version from the tag. If two patterns match one file, the longer (more exact) one wins.

```json
"assets": {
  "android": [{ "match": "MyApp-{version}.apk", "kind": "apk", "minSdk": 26, "abi": ["arm64-v8a"] }],
  "windows": [
    { "match": "MyApp-{version}-win.zip", "kind": "zip", "arch": "x64" },
    { "match": "MyApp.Setup.{version}.exe", "kind": "exe-installer", "arch": "x64", "silentArgs": ["/S"] }
  ],
  "macos": [
    { "match": "MyApp-{version}-arm64-mac.zip", "kind": "zip", "arch": "arm64", "minOS": "12.0" },
    { "match": "MyApp-{version}-mac.zip", "kind": "zip", "arch": "x64" }
  ],
  "linux": [
    { "match": "MyApp-{version}-arm64.AppImage", "kind": "appimage", "arch": "aarch64" },
    { "match": "MyApp-{version}.AppImage", "kind": "appimage", "arch": "x86_64" }
  ]
}
```

Kinds: `apk`; Windows `zip`, `exe` (portable), `exe-installer`, `msi`; macOS `zip`, `dmg`;
Linux `appimage`, `tar.gz`, `zip`, `deb`. Arch: `x64`, `arm64`, `universal`, `x86_64`, `aarch64`.
An old release with an odd tag can still be listed with `"github": { "tagVersions": { "OldTag": "1.0.0" } }`.

## 3. Build and upload

```sh
node site/build-catalog.mjs
```

It prints a short summary and any warnings. Upload everything in `site/dist/` to the site root.
That's all.

## Android: keep the same signing key

Bytestore only installs an update when it is signed with the same key as before, and it checks the
key against `android.signerSha256`. Always sign with the same key (not a debug key), and put its
SHA-256 in the app json. Get it with either of:

```sh
apksigner verify --print-certs MyApp-Android.apk     # line "Signer #1 certificate SHA-256 digest"
keytool -printcert -jarfile MyApp-Android.apk        # line "SHA256:"
```

Both outputs work: `ab12...` or `AB:12:...`. The generator writes it as `AB:12:...`.
