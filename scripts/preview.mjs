// Shows the built screens in a normal browser, with a stand-in for the Rust side.
//   npm run build && node scripts/preview.mjs   →  http://127.0.0.1:8790/?demo=1
// Query options: os=macos|windows|linux|android, lang=en|sr, theme=light|dark, demo=1 (an install
// and a download), offline=1, store=available (a Bytestore update).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve("dist");
const catalog = path.resolve("site/dist/api/catalog.json");
const mock = path.resolve("scripts/preview/mock.js");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".mp4": "video/mp4", ".png": "image/png" };

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let file = url.pathname === "/api/catalog.json" ? catalog : url.pathname === "/mock.js" ? mock : path.join(root, url.pathname);
    if (!file.startsWith(root) && file !== catalog && file !== mock) return res.writeHead(403).end();
    if (url.pathname === "/" || !fs.existsSync(file)) file = path.join(root, "index.html");
    let body = fs.readFileSync(file);
    if (file.endsWith("index.html")) body = Buffer.from(body.toString().replace('<script type="module"', '<script src="/mock.js"></script><script type="module"'));
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" }).end(body);
  })
  .listen(8790, "127.0.0.1", () => console.log("http://127.0.0.1:8790/?demo=1"));
