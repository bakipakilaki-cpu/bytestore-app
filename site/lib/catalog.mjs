// Builds catalog.json (schema 1, see docs/CATALOG.md) from site/*.json and GitHub releases.
import {
  PLATFORMS,
  KINDS,
  ARCHES,
  assignAssets,
  compareVersions,
  isHttpsUrl,
  isSha256,
  isVersion,
  isoDate,
  localized,
  markdownToPlain,
  normalizeFingerprint,
  parseDigest,
  sortVersionsDesc,
  versionFromTag,
} from './util.mjs';

export const SCHEMA = 1;
export const APP_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** Asset names from PUBLISHING.md, used when an app has no `assets` block. */
export function defaultAssetPatterns(assetName) {
  const a = assetName;
  return {
    android: [{ match: `${a}-Android.apk`, kind: 'apk' }],
    windows: [
      { match: `${a}-Windows.zip`, kind: 'zip', arch: 'x64' },
      { match: `${a}-Windows-Setup.exe`, kind: 'exe-installer', arch: 'x64' },
    ],
    macos: [
      { match: `${a}-macOS.zip`, kind: 'zip' },
      { match: `${a}-macOS.dmg`, kind: 'dmg' },
    ],
    linux: [
      { match: `${a}-Linux.AppImage`, kind: 'appimage', arch: 'x86_64' },
      { match: `${a}-Linux.tar.gz`, kind: 'tar.gz', arch: 'x86_64' },
      { match: `${a}-Linux.deb`, kind: 'deb', arch: 'x86_64' },
    ],
  };
}

/** {platform: [{match, kind, ...}]} -> flat list with platform + index, checked. */
export function normalizePatterns(spec, where = '') {
  const list = [];
  for (const [platform, entries] of Object.entries(spec ?? {})) {
    if (!PLATFORMS.includes(platform)) throw new Error(`${where}: unknown platform "${platform}" in assets`);
    const arr = Array.isArray(entries) ? entries : [entries];
    arr.forEach((e, index) => {
      if (!e || typeof e.match !== 'string' || !e.match) throw new Error(`${where}: assets.${platform}[${index}] needs "match"`);
      if (!KINDS[platform].includes(e.kind)) {
        throw new Error(`${where}: assets.${platform}[${index}] kind "${e.kind}" is not one of ${KINDS[platform].join(', ')}`);
      }
      if (e.arch !== undefined && !ARCHES.includes(e.arch)) throw new Error(`${where}: assets.${platform}[${index}] bad arch "${e.arch}"`);
      if (e.silentArgs !== undefined && !(Array.isArray(e.silentArgs) && e.silentArgs.every((x) => typeof x === 'string'))) {
        throw new Error(`${where}: assets.${platform}[${index}] silentArgs must be a list of strings`);
      }
      list.push({ ...e, platform, index });
    });
  }
  return list;
}

/** Internal file object (keeps the asset name for pages). */
function fileFromAsset(asset, pattern) {
  const f = {
    name: asset.name,
    url: asset.browser_download_url,
    size: asset.size,
    sha256: parseDigest(asset.digest),
    kind: pattern.kind,
  };
  if (pattern.arch) f.arch = pattern.arch;
  if (pattern.abi) f.abi = pattern.abi;
  if (pattern.minSdk !== undefined) f.minSdk = pattern.minSdk;
  if (pattern.minOS !== undefined) f.minOS = pattern.minOS;
  if (pattern.silentArgs) f.silentArgs = pattern.silentArgs;
  return f;
}

/** Catalog file object: the fields docs/CATALOG.md lists, in that order. */
export function catalogFile(f) {
  const out = { url: f.url, size: f.size, sha256: f.sha256, kind: f.kind };
  for (const k of ['arch', 'abi', 'minSdk', 'minOS', 'silentArgs']) if (f[k] !== undefined) out[k] = f[k];
  return out;
}

/** {platform: [file]} -> {platform: file | [file]} */
export function catalogFiles(files) {
  const out = {};
  for (const p of PLATFORMS) {
    const list = files[p];
    if (!list || !list.length) continue;
    out[p] = list.length === 1 ? catalogFile(list[0]) : list.map(catalogFile);
  }
  return out;
}

/**
 * Files of one release: {platform: [file]} in pattern order. Assets without a SHA-256 digest
 * or with a bad URL are left out with a warning; hashes are never invented.
 */
export function filesForRelease(release, patterns, version, warn = () => {}) {
  // "open" = upload still running on GitHub
  const assets = (release.assets ?? []).filter((a) => a && (a.state === undefined || a.state === 'uploaded'));
  const assigned = assignAssets(patterns, assets, version);
  const files = {};
  for (const p of patterns) {
    const got = assigned.get(`${p.platform}:${p.index}`);
    if (!got) continue;
    if (got.length > 1) warn(`${release.tag_name}: "${p.match}" matches ${got.map((a) => a.name).join(', ')}; using ${got[0].name}`);
    const asset = got[0];
    const f = fileFromAsset(asset, p);
    if (!f.sha256) {
      warn(`${release.tag_name}: ${asset.name} has no SHA-256 digest on GitHub, left out`);
      continue;
    }
    if (!isHttpsUrl(f.url)) {
      warn(`${release.tag_name}: ${asset.name} has no https download URL, left out`);
      continue;
    }
    if (!Number.isInteger(f.size) || f.size <= 0) {
      warn(`${release.tag_name}: ${asset.name} has a bad size, left out`);
      continue;
    }
    (files[p.platform] ??= []).push(f);
  }
  return files;
}

/**
 * Usable versions from a list of GitHub releases, newest first.
 * gh: {tagPrefix, includePrereleases, tagVersions}. Returns {versions, skippedTags}.
 * Each version: {version, tag, date, channel, body, files:{platform:[file]}}.
 */
export function versionsFromReleases(releases, gh, patterns, warn = () => {}) {
  const prefix = gh.tagPrefix ?? 'v';
  const tagVersions = gh.tagVersions ?? {};
  const skippedTags = [];
  const byVersion = new Map();
  for (const r of releases ?? []) {
    if (r.draft) continue;
    if (!r.tag_name) continue;
    if (r.prerelease && !gh.includePrereleases) {
      skippedTags.push(`${r.tag_name} (prerelease)`);
      continue;
    }
    const version = versionFromTag(r.tag_name, prefix, tagVersions);
    if (!version) {
      skippedTags.push(r.tag_name);
      continue;
    }
    const files = filesForRelease(r, patterns, version, warn);
    if (!Object.keys(files).length) {
      warn(`${r.tag_name}: no usable file, version left out`);
      continue;
    }
    const v = {
      version,
      tag: r.tag_name,
      date: isoDate(r.published_at) ?? isoDate(r.created_at),
      channel: r.prerelease ? 'beta' : 'stable',
      body: r.body ?? '',
      files,
    };
    const prev = byVersion.get(version);
    if (prev) {
      warn(`version ${version} comes from two tags (${prev.tag}, ${r.tag_name}); keeping the newer one`);
      if ((prev.date ?? '') >= (v.date ?? '')) continue;
    }
    byVersion.set(version, v);
  }
  return { versions: sortVersionsDesc([...byVersion.values()], (v) => v.version), skippedTags };
}

function cleanUrl(value, ctx, label) {
  if (value === undefined || value === null || value === '') return '';
  if (isHttpsUrl(value)) return value;
  // A path under site/ (e.g. "assets/apps/my-app/icon.png") is copied into the output and served from the site.
  if (typeof value === 'string' && /^[\w-]+(\/[\w.-]+)+$/.test(value) && !value.includes('..')) {
    ctx.copies?.add(value);
    return `${ctx.site}/${value}`;
  }
  ctx.warn(`${label}: "${value}" is not an https URL, left out`);
  return '';
}

function cleanPlatformInfo(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === '' || v === null || v === undefined) continue;
    if (Array.isArray(v) && !v.length && k !== 'signerSha256') continue;
    out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** Check one site/apps/<id>.json. Throws on errors that would make a broken catalog. */
export function checkAppConfig(cfg, file = '') {
  const where = file || cfg?.id || 'app';
  if (!cfg || typeof cfg !== 'object') throw new Error(`${where}: not a JSON object`);
  if (!APP_ID_RE.test(cfg.id ?? '')) throw new Error(`${where}: "id" must be lowercase letters, digits and dashes`);
  if (!localized(cfg.name)) throw new Error(`${where}: "name" needs at least {"en": "..."}`);
  if (!cfg.web && !cfg.github?.repo) throw new Error(`${where}: needs "github": {"repo": "owner/name"} (or "web")`);
  if (cfg.github?.repo && !/^[\w.-]+\/[\w.-]+$/.test(cfg.github.repo)) throw new Error(`${where}: bad github.repo`);
  for (const v of Object.keys(cfg.github?.tagVersions ?? {})) {
    if (!isVersion(cfg.github.tagVersions[v])) throw new Error(`${where}: github.tagVersions["${v}"] is not a version`);
  }
  for (const v of Object.keys(cfg.notes ?? {})) {
    if (!isVersion(v)) throw new Error(`${where}: notes key "${v}" is not a version`);
  }
  if (cfg.android?.signerSha256 !== undefined) {
    if (!Array.isArray(cfg.android.signerSha256)) throw new Error(`${where}: android.signerSha256 must be a list`);
    for (const fp of cfg.android.signerSha256) {
      if (!normalizeFingerprint(fp)) throw new Error(`${where}: android.signerSha256 "${fp}" is not a SHA-256 fingerprint (32 bytes of hex)`);
    }
  }
  normalizePatterns(cfg.assets ?? {}, where);
}

/** One catalog app entry, or null when it has nothing to install. */
export function buildApp(cfg, releases, ctx) {
  const warn = (m) => ctx.warn(`${cfg.id}: ${m}`);
  const gh = cfg.github ?? {};
  const assetName = gh.assetName ?? (gh.repo ? gh.repo.split('/')[1] : cfg.id);
  const patterns = normalizePatterns(cfg.assets ?? defaultAssetPatterns(assetName), cfg.id);

  let versions = [];
  let skippedTags = [];
  if (gh.repo) {
    if (releases === null) warn(`GitHub repo ${gh.repo} not found`);
    ({ versions, skippedTags } = versionsFromReleases(releases ?? [], gh, patterns, warn));
  }
  if (!versions.length && !cfg.web) {
    warn('no version with a usable file, app left out of the catalog');
    return { app: null, versions, skippedTags };
  }

  const categories = (cfg.categories ?? []).filter((c) => {
    if (ctx.categoryIds.has(c)) return true;
    warn(`unknown category "${c}", dropped`);
    return false;
  });

  const app = { id: cfg.id, name: localized(cfg.name) };
  app.developer = cfg.developer || 'Branko Popović';
  app.icon = cleanUrl(cfg.icon, ctx, `${cfg.id} icon`);
  app.screenshots = (cfg.screenshots ?? []).map((s, i) => cleanUrl(s, ctx, `${cfg.id} screenshot ${i + 1}`)).filter(Boolean);
  const summary = localized(cfg.summary);
  if (summary) app.summary = summary;
  const description = localized(cfg.description);
  if (description) app.description = description;
  app.categories = categories;

  const links = {};
  for (const [k, v] of Object.entries(cfg.links ?? {})) {
    const u = cleanUrl(v, ctx, `${cfg.id} links.${k}`);
    if (u) links[k] = u;
  }
  if (!links.source && gh.repo) links.source = `https://github.com/${gh.repo}`;
  app.links = links;

  const dates = versions.map((v) => v.date).filter(Boolean).sort();
  if (dates.length) {
    app.added = dates[0];
    app.updated = dates[dates.length - 1];
  }
  for (const p of PLATFORMS) {
    const info = cleanPlatformInfo(cfg[p]);
    if (p === 'android' && info && !info.package) {
      warn('android.package is empty, android block left out');
      continue;
    }
    if (p === 'android' && info) {
      info.signerSha256 = (info.signerSha256 ?? []).map(normalizeFingerprint);
      if (!info.signerSha256.length) warn('android.signerSha256 is empty (signing key not pinned)');
    }
    if (info) app[p] = info;
  }
  if (cfg.web?.url) {
    const u = cleanUrl(cfg.web.url, ctx, `${cfg.id} web.url`);
    if (u) app.web = { url: u };
  }
  app.versions = versions.map((v) => {
    const out = { version: v.version, date: v.date, channel: v.channel };
    const override = localized(cfg.notes?.[v.version]);
    const fromBody = markdownToPlain(v.body);
    if (override) out.notes = override;
    else if (fromBody) out.notes = { en: fromBody };
    out.files = catalogFiles(v.files);
    return out;
  });
  return { app, versions, skippedTags };
}

/** The store itself: newest usable store-vX.Y.Z release, or {latest:null, files:{}}. */
export function buildStore(storeCfg, releases, ctx) {
  const warn = (m) => ctx.warn(`store: ${m}`);
  const gh = { tagPrefix: storeCfg.tagPrefix ?? 'store-v', includePrereleases: !!storeCfg.includePrereleases };
  const patterns = normalizePatterns(storeCfg.assets ?? {}, 'store.json');
  const { versions } = versionsFromReleases(releases ?? [], gh, patterns, warn);
  const latest = versions[0] ?? null;
  const store = {
    name: storeCfg.name ?? 'Bytestore',
    repo: storeCfg.repo,
    page: storeCfg.page ?? `${ctx.site}/get/`,
    discord: storeCfg.discord ?? '',
    latest: latest ? latest.version : null,
    files: latest ? catalogFiles(latest.files) : {},
  };
  return { store, latest };
}

/**
 * Whole catalog. releasesByRepo: Map(repo -> releases[] | null).
 * Returns {catalog, built: [{cfg, app, versions, skippedTags}], storeLatest, warnings, notes, copies}.
 */
export function buildCatalog({ storeCfg, categories, appConfigs, releasesByRepo, generated, site }) {
  const warnings = [];
  const notes = [];
  const ctx = {
    site,
    warn: (m) => warnings.push(m),
    note: (m) => notes.push(m),
    categoryIds: new Set(categories.map((c) => c.id)),
    copies: new Set(),
  };
  const storeResult = buildStore(storeCfg, releasesByRepo.get(storeCfg.repo) ?? null, ctx);
  if (!storeResult.latest) {
    const why = releasesByRepo.get(storeCfg.repo) === null ? 'repo not found' : 'no usable release';
    ctx.note(`store: ${storeCfg.repo}: ${why} yet, so store.latest is null and the pages say "coming soon"`);
  }

  const seen = new Set();
  const built = [];
  for (const cfg of appConfigs) {
    if (seen.has(cfg.id)) throw new Error(`two apps use the id "${cfg.id}"`);
    seen.add(cfg.id);
    const r = buildApp(cfg, cfg.github?.repo ? releasesByRepo.get(cfg.github.repo) ?? null : [], ctx);
    built.push({ cfg, ...r });
  }
  const apps = built.filter((b) => b.app).map((b) => b.app);
  const ids = new Set(apps.map((a) => a.id));
  const featured = (storeCfg.featured ?? []).filter((id) => {
    if (ids.has(id)) return true;
    ctx.warn(`featured app "${id}" is not in the catalog, dropped`);
    return false;
  });

  const catalog = {
    schema: SCHEMA,
    generated,
    site,
    store: storeResult.store,
    categories: categories.map((c) => ({ id: c.id, name: localized(c.name), icon: c.icon ?? '' })),
    featured,
    apps,
  };
  return { catalog, built, storeLatest: storeResult.latest, warnings, notes, copies: [...ctx.copies] };
}

// ---------------------------------------------------------------- validation

function checkFile(f, platform, where, errors) {
  if (!f || typeof f !== 'object') return errors.push(`${where}: not a file object`);
  if (!isHttpsUrl(f.url)) errors.push(`${where}: url must be https`);
  if (!Number.isInteger(f.size) || f.size <= 0) errors.push(`${where}: size must be a positive integer`);
  if (!isSha256(f.sha256)) errors.push(`${where}: sha256 must be 64 lowercase hex`);
  if (!KINDS[platform]?.includes(f.kind)) errors.push(`${where}: kind "${f.kind}" not allowed for ${platform}`);
  if (f.arch !== undefined && !ARCHES.includes(f.arch)) errors.push(`${where}: bad arch "${f.arch}"`);
}

function checkFiles(files, where, errors, { allowEmpty = false } = {}) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) return errors.push(`${where}: files must be an object`);
  const keys = Object.keys(files);
  if (!keys.length && !allowEmpty) errors.push(`${where}: no files`);
  for (const p of keys) {
    if (!PLATFORMS.includes(p)) {
      errors.push(`${where}: unknown platform "${p}"`);
      continue;
    }
    const list = Array.isArray(files[p]) ? files[p] : [files[p]];
    if (!list.length) errors.push(`${where}.${p}: empty list`);
    list.forEach((f, i) => checkFile(f, p, `${where}.${p}${Array.isArray(files[p]) ? `[${i}]` : ''}`, errors));
  }
}

function checkText(t, where, errors) {
  if (!t || typeof t.en !== 'string' || !t.en) errors.push(`${where}: needs {"en": "..."}`);
}

/** Everything the app relies on. Returns a list of problems (empty = fine). */
export function validateCatalog(c) {
  const errors = [];
  if (c?.schema !== 1) errors.push('schema must be 1');
  if (typeof c?.generated !== 'string' || Number.isNaN(Date.parse(c.generated))) errors.push('generated must be a date');
  if (!isHttpsUrl(c?.site)) errors.push('site must be an https URL');
  const s = c?.store;
  if (!s) errors.push('store missing');
  else {
    if (s.latest === null) {
      if (Object.keys(s.files ?? {}).length) errors.push('store.files must be {} when store.latest is null');
    } else if (!isVersion(s.latest)) errors.push('store.latest must be a version or null');
    else checkFiles(s.files, 'store.files', errors);
  }
  for (const [i, cat] of (c?.categories ?? []).entries()) {
    if (!cat.id) errors.push(`categories[${i}]: id missing`);
    checkText(cat.name, `categories[${i}].name`, errors);
  }
  const ids = new Set();
  for (const a of c?.apps ?? []) {
    const w = `apps.${a.id}`;
    if (!APP_ID_RE.test(a.id ?? '')) errors.push(`${w}: bad id`);
    if (ids.has(a.id)) errors.push(`${w}: duplicate id`);
    ids.add(a.id);
    checkText(a.name, `${w}.name`, errors);
    if (a.icon && !isHttpsUrl(a.icon)) errors.push(`${w}.icon must be https or ""`);
    if (!Array.isArray(a.versions)) {
      errors.push(`${w}: versions must be a list`);
      continue;
    }
    if (!a.versions.length && !a.web) errors.push(`${w}: no versions`);
    a.versions.forEach((v, i) => {
      const vw = `${w}.versions[${i}]`;
      if (!isVersion(v.version)) errors.push(`${vw}: bad version "${v.version}"`);
      else if (i > 0 && isVersion(a.versions[i - 1].version) && compareVersions(a.versions[i - 1].version, v.version) <= 0) {
        errors.push(`${vw}: versions not sorted newest first`);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date ?? '')) errors.push(`${vw}: bad date`);
      if (v.notes) checkText(v.notes, `${vw}.notes`, errors);
      checkFiles(v.files, `${vw}.files`, errors);
    });
  }
  for (const id of c?.featured ?? []) if (!ids.has(id)) errors.push(`featured "${id}" is not an app`);
  return errors;
}
