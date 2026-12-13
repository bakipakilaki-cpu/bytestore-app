// Writes <dir>/latest.json for the Tauri updater from the renamed files and their .sig files.
// Usage: node scripts/latest-json.mjs <dir> <tag> <download base url>
import fs from "node:fs";
import path from "node:path";

const [dir, tag, base] = process.argv.slice(2);
const version = tag.replace(/^store-v/, "");
const sig = (name) => {
  const p = path.join(dir, `${name}.sig`);
  return fs.existsSync(p) && fs.existsSync(path.join(dir, name)) ? fs.readFileSync(p, "utf8").trim() : null;
};
const entry = (name) => {
  const s = sig(name);
  return s ? { signature: s, url: `${base}/${name}` } : null;
};
const platforms = {};
const mac = entry("Bytestore-macOS.app.tar.gz");
if (mac) {
  platforms["darwin-aarch64"] = mac;
  platforms["darwin-x86_64"] = mac;
  platforms["darwin-aarch64-app"] = mac;
  platforms["darwin-x86_64-app"] = mac;
}
const win = entry("Bytestore-Windows-Setup.exe");
if (win) {
  platforms["windows-x86_64"] = win;
  platforms["windows-x86_64-nsis"] = win;
}
const lin = entry("Bytestore-Linux.AppImage");
if (lin) {
  platforms["linux-x86_64"] = lin;
  platforms["linux-x86_64-appimage"] = lin;
}
if (!Object.keys(platforms).length) {
  console.log("No .sig files: latest.json is not written (set the updater key secrets).");
  process.exit(0);
}
const notes = `Bytestore ${version}`;
fs.writeFileSync(path.join(dir, "latest.json"), JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2));
console.log(`latest.json: ${Object.keys(platforms).join(", ")}`);
for (const f of fs.readdirSync(dir)) if (f.endsWith(".sig")) fs.rmSync(path.join(dir, f));
