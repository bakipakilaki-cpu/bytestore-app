#!/usr/bin/env node
// Bytestore site generator.
//
//   node site/build-catalog.mjs [--out <dir>] [--fallback <path>]
//
// Reads site/apps/*.json, site/categories.json and site/store.json, asks the GitHub API for
// releases, and writes into site/dist/ (or --out):
//   api/catalog.json            the catalog the app reads (docs/CATALOG.md, schema 1)
//   app/<id>/index.html         share page per app
//   get/index.html              Bytestore download page
//   get/privacy.html            privacy policy
//   install.sh, install.ps1     one-command installers
//   .well-known/assetlinks.json Android App Links (only when store.json lists signing certs)
// --fallback <path> writes one more copy of catalog.json (e.g. src-tauri/catalog.fallback.json).
// GitHub token: GITHUB_TOKEN or GH_TOKEN, else `gh auth token`, else anonymous.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GitHub, findToken } from './lib/github.mjs';
import { buildCatalog, checkAppConfig, validateCatalog } from './lib/catalog.mjs';
import { getPage, privacyPage, sharePage } from './lib/pages.mjs';
import { installPs1, installSh } from './lib/installers.mjs';
import { normalizeFingerprint, PLATFORMS } from './lib/util.mjs';

export * from './lib/util.mjs';
export * from './lib/catalog.mjs';
export * from './lib/pages.mjs';
export * from './lib/installers.mjs';
export { encodeQr, qrSvg } from './lib/qr.mjs';
export { GitHub, findToken } from './lib/github.mjs';

const SITE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = '.bytestore-build.json';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${path.relative(process.cwd(), file)}: ${e.message}`);
  }
}

/** site/store.json, site/categories.json, site/apps/*.json */
export function loadConfig(siteDir = SITE_DIR) {
  const storeCfg = readJson(path.join(siteDir, 'store.json'));
  if (!/^[\w.-]+\/[\w.-]+$/.test(storeCfg.repo ?? '')) throw new Error('store.json: "repo" must be owner/name');
  const androidCerts = (storeCfg.androidCertSha256 ?? []).map((fp) => {
    const n = normalizeFingerprint(fp);
    if (!n) throw new Error(`store.json: androidCertSha256 "${fp}" is not a SHA-256 fingerprint`);
    return n;
  });
  const categories = readJson(path.join(siteDir, 'categories.json'));
  if (!Array.isArray(categories)) throw new Error('categories.json must be a list');
  const appsDir = path.join(siteDir, 'apps');
  const appConfigs = fs
    .readdirSync(appsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const cfg = readJson(path.join(appsDir, f));
      checkAppConfig(cfg, `apps/${f}`);
      if (`${cfg.id}.json` !== f) throw new Error(`apps/${f}: file name must be ${cfg.id}.json`);
      return cfg;
    });
  return { storeCfg: { ...storeCfg, androidCertSha256: androidCerts }, categories, appConfigs };
}

function parseArgs(argv) {
  const args = { out: path.join(SITE_DIR, 'dist'), fallback: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') args.out = path.resolve(argv[++i] ?? '');
    else if (a === '--fallback') args.fallback = path.resolve(argv[++i] ?? '');
    else if (a === '-h' || a === '--help') args.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if ((argv.includes('--out') && !args.out) || (argv.includes('--fallback') && !args.fallback)) throw new Error('missing path after option');
  return args;
}

/** Writes files, then removes files from the previous build that were not written again. */
class Output {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.written = [];
  }
  write(rel, content) {
    const file = path.join(this.dir, rel);
    if (!file.startsWith(this.dir + path.sep)) throw new Error(`refusing to write outside ${this.dir}: ${rel}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    this.written.push(rel.split(path.sep).join('/'));
  }
  copy(rel, from) {
    this.write(rel, fs.readFileSync(from));
  }
  finish() {
    const mf = path.join(this.dir, MANIFEST);
    let old = [];
    try {
      old = JSON.parse(fs.readFileSync(mf, 'utf8')).files ?? [];
    } catch {
      // first build
    }
    const now = new Set(this.written);
    const removed = [];
    for (const rel of old) {
      if (now.has(rel) || rel.includes('..')) continue;
      const file = path.join(this.dir, rel);
      if (fs.existsSync(file)) {
        fs.rmSync(file);
        removed.push(rel);
        // drop folders this build emptied
        let d = path.dirname(file);
        while (d.startsWith(this.dir + path.sep) && fs.readdirSync(d).length === 0) {
          fs.rmdirSync(d);
          d = path.dirname(d);
        }
      }
    }
    fs.writeFileSync(mf, JSON.stringify({ note: 'Files written by site/build-catalog.mjs', files: [...this.written].sort() }, null, 2) + '\n');
    return removed;
  }
}

function count(files) {
  const c = {};
  for (const p of PLATFORMS) if (files[p]?.length) c[p] = files[p].length;
  return c;
}

export async function build({ out, fallback, siteDir = SITE_DIR, github, now = new Date(), log = console.log } = {}) {
  const { storeCfg, categories, appConfigs } = loadConfig(siteDir);
  const site = (storeCfg.site ?? 'https://popovicbranko.com').replace(/\/+$/, '');
  const generated = now.toISOString().replace(/\.\d{3}Z$/, 'Z');

  let gh = github;
  let tokenSource = '';
  if (!gh) {
    const { token, source } = findToken();
    tokenSource = source;
    gh = new GitHub({ token });
  }
  const repos = [...new Set([storeCfg.repo, ...appConfigs.map((a) => a.github?.repo).filter(Boolean)])];
  const releasesByRepo = new Map();
  for (const repo of repos) releasesByRepo.set(repo, await gh.releases(repo));

  const result = buildCatalog({ storeCfg, categories, appConfigs, releasesByRepo, generated, site });
  const { catalog, built, storeLatest, warnings, notes, copies } = result;
  const errors = validateCatalog(catalog);
  if (errors.length) throw new Error(`catalog is not valid:\n  ${errors.join('\n  ')}`);

  const o = new Output(out);
  const json = JSON.stringify(catalog, null, 2) + '\n';
  o.write('api/catalog.json', json);
  for (const b of built) {
    if (b.app) o.write(`app/${b.app.id}/index.html`, sharePage(b.app, b.versions[0] ?? null, { site }));
  }
  const installUrls = { installSh: `${site}/install.sh`, installPs1: `${site}/install.ps1` };
  o.write('get/index.html', getPage(storeCfg, storeLatest, { site, ...installUrls }));
  o.write('get/privacy.html', privacyPage({ site }));
  o.write('install.sh', installSh(storeCfg, storeLatest, { site, generated }));
  o.write('install.ps1', installPs1(storeCfg, storeLatest, { site, generated }));
  if (storeCfg.androidCertSha256.length) {
    const links = [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: storeCfg.androidPackage ?? 'rs.popovicbranko.bytestore',
          sha256_cert_fingerprints: storeCfg.androidCertSha256,
        },
      },
    ];
    o.write('.well-known/assetlinks.json', JSON.stringify(links, null, 2) + '\n');
  } else {
    notes.push('assetlinks.json skipped: store.json androidCertSha256 is empty');
  }
  for (const rel of copies) {
    const from = path.join(siteDir, rel);
    if (!fs.existsSync(from)) throw new Error(`file not found: site/${rel}`);
    o.copy(rel, from);
  }
  const removed = o.finish();
  if (fallback) {
    fs.mkdirSync(path.dirname(fallback), { recursive: true });
    fs.writeFileSync(fallback, json);
  }

  // ---- summary
  const totals = {};
  let versionCount = 0;
  const lines = [];
  for (const b of built) {
    const id = b.cfg.id.padEnd(16);
    if (!b.app) {
      lines.push(`  ${id} LEFT OUT (no usable version)`);
      continue;
    }
    versionCount += b.versions.length;
    for (const v of b.versions) for (const [p, n] of Object.entries(count(v.files))) totals[p] = (totals[p] ?? 0) + n;
    const latest = b.versions[0];
    const per = latest ? Object.entries(count(latest.files)).map(([p, n]) => `${p} ${n}`).join(', ') : '-';
    lines.push(`  ${id} ${(latest?.version ?? '-').padEnd(7)} ${String(b.versions.length).padStart(2)} version(s)  latest files: ${per}`);
  }
  log(`Bytestore catalog: ${catalog.apps.length} apps, ${versionCount} versions, generated ${generated}${tokenSource ? ` (GitHub auth: ${tokenSource})` : ''}`);
  log(storeLatest ? `Store: ${storeLatest.version} (${Object.entries(count(storeLatest.files)).map(([p, n]) => `${p} ${n}`).join(', ')})` : 'Store: no release yet (store.latest = null, pages say "coming soon")');
  for (const l of lines) log(l);
  log(`Files per platform, all versions: ${PLATFORMS.map((p) => `${p} ${totals[p] ?? 0}`).join(', ')}`);
  const skipped = built.filter((b) => b.skippedTags?.length).map((b) => `${b.cfg.id}: ${b.skippedTags.join(', ')}`);
  if (skipped.length) log(`Tags not used: ${skipped.join('; ')}`);
  for (const n of notes) log(`Note: ${n}`);
  if (warnings.length) {
    log(`Warnings (${warnings.length}):`);
    for (const w of warnings) log(`  - ${w}`);
  } else log('Warnings: none');
  log(`Wrote ${o.written.length} files to ${path.relative(process.cwd(), out) || '.'}${fallback ? ` + ${path.relative(process.cwd(), fallback)}` : ''}`);
  if (removed.length) log(`Removed old files: ${removed.join(', ')}`);
  return { ...result, written: o.written, removed };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node site/build-catalog.mjs [--out <dir>] [--fallback <path>]');
    } else {
      await build(args);
    }
  } catch (e) {
    console.error(`build-catalog: ${e.message}`);
    process.exit(1);
  }
}
