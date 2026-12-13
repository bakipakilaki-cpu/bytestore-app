// Copies the build output into <out>/ with the fixed names the site and the updater expect.
// Usage: node scripts/collect-assets.mjs <macOS|Windows|Linux|Android> <out>
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [platform, out] = process.argv.slice(2);
if (!platform || !out) throw new Error("usage: collect-assets.mjs <platform> <out>");
fs.mkdirSync(out, { recursive: true });
const root = path.resolve("src-tauri/target");

function find(dir, test) {
  if (!fs.existsSync(dir)) return [];
  const hits = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (test(e.name, e)) hits.push(p);
    else if (e.isDirectory() && !e.name.endsWith(".app")) hits.push(...find(p, test));
  }
  return hits;
}
function one(dir, test, what, optional = false) {
  const hits = find(dir, test);
  if (hits.length > 1) throw new Error(`more than one ${what}: ${hits.join(", ")}`);
  if (!hits.length && !optional) throw new Error(`no ${what} in ${dir}`);
  return hits[0];
}
function copy(from, name) {
  if (!from) return;
  fs.copyFileSync(from, path.join(out, name));
  console.log(`${name}  <-  ${path.relative(process.cwd(), from)}`);
}
function withSig(from, name) {
  copy(from, name);
  if (from && fs.existsSync(`${from}.sig`)) copy(`${from}.sig`, `${name}.sig`);
}

if (platform === "macOS") {
  const bundle = path.join(root, "universal-apple-darwin/release/bundle");
  const app = one(path.join(bundle, "macos"), (n) => n.endsWith(".app"), ".app");
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, path.join(out, "Bytestore-macOS.zip")]);
  console.log("Bytestore-macOS.zip  <-  " + path.relative(process.cwd(), app));
  copy(one(path.join(bundle, "dmg"), (n) => n.endsWith(".dmg"), ".dmg"), "Bytestore-macOS.dmg");
  withSig(one(path.join(bundle, "macos"), (n) => n.endsWith(".app.tar.gz"), "updater archive", true), "Bytestore-macOS.app.tar.gz");
} else if (platform === "Windows") {
  const bundle = path.join(root, "release/bundle");
  withSig(one(path.join(bundle, "nsis"), (n) => n.endsWith("-setup.exe"), "setup .exe"), "Bytestore-Windows-Setup.exe");
  copy(one(path.join(bundle, "msi"), (n) => n.endsWith(".msi"), ".msi"), "Bytestore-Windows.msi");
} else if (platform === "Linux") {
  const bundle = path.join(root, "release/bundle");
  // Only Bytestore's own file: the folder also holds the linuxdeploy tools (also .AppImage).
  withSig(one(path.join(bundle, "appimage"), (n, e) => n.startsWith("Bytestore") && n.endsWith(".AppImage") && !e.isDirectory(), ".AppImage"), "Bytestore-Linux.AppImage");
  copy(one(path.join(bundle, "deb"), (n) => n.endsWith(".deb"), ".deb"), "Bytestore-Linux.deb");
} else if (platform === "Android") {
  const apks = find(path.resolve("src-tauri/gen/android/app/build/outputs/apk"), (n) => n.endsWith(".apk") && !n.includes("unsigned"));
  const pick = apks.find((p) => p.includes("universal") && p.includes("release")) || apks.find((p) => p.includes("release"));
  if (!pick) throw new Error(`no signed release APK (found: ${apks.join(", ") || "none"})`);
  copy(pick, "Bytestore-Android.apk");
} else {
  throw new Error(`unknown platform ${platform}`);
}
