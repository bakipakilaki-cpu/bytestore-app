// Small helpers shared by the generator, the pages and the tests. No dependencies.

export const PLATFORMS = ['android', 'windows', 'macos', 'linux'];

// File kinds the app understands, per platform (docs/CATALOG.md).
export const KINDS = {
  android: ['apk'],
  windows: ['zip', 'exe', 'exe-installer', 'msi'],
  macos: ['zip', 'dmg'],
  linux: ['appimage', 'tar.gz', 'zip', 'deb'],
};

export const ARCHES = ['x64', 'arm64', 'universal', 'x86_64', 'aarch64'];

// ---------------------------------------------------------------- HTML

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escape text for HTML element content and quoted attribute values. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

export function isHttpsUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- asset globs

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Turn an asset pattern into a RegExp. `*` matches any run of characters (also none),
 * `{version}` is the release version. Everything else is literal, case-sensitive.
 */
export function globToRegExp(pattern, version = '') {
  const parts = String(pattern).split(/(\{version\}|\*)/);
  let src = '';
  for (const p of parts) {
    if (p === '*') src += '.*';
    else if (p === '{version}') src += escapeRegExp(version);
    else src += escapeRegExp(p);
  }
  return new RegExp(`^${src}$`);
}

export function globMatch(pattern, name, version = '') {
  return globToRegExp(pattern, version).test(name);
}

/** How specific a pattern is: the number of literal characters once {version} is filled in. */
export function globSpecificity(pattern, version = '') {
  return String(pattern).replaceAll('{version}', version).replaceAll('*', '').length;
}

/**
 * Give every release asset to at most one pattern.
 * patterns: [{platform, index, match, ...}] ; assets: [{name, ...}]
 * An asset that matches several patterns goes to the most specific one (ties: the earlier one),
 * so "App-*.AppImage" does not grab "App-1.0-arm64.AppImage" when "App-*-arm64.AppImage" exists.
 * Returns Map(patternKey -> asset[]) where patternKey = `${platform}:${index}`.
 */
export function assignAssets(patterns, assets, version = '') {
  const out = new Map();
  for (const asset of assets) {
    let best = null;
    let bestScore = -1;
    for (const p of patterns) {
      if (!globMatch(p.match, asset.name, version)) continue;
      const score = globSpecificity(p.match, version);
      if (score > bestScore) {
        best = p;
        bestScore = score;
      }
    }
    if (!best) continue;
    const key = `${best.platform}:${best.index}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(asset);
  }
  return out;
}

// ---------------------------------------------------------------- versions

const VERSION_RE = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$/;

/** "1.4.0" -> {main:[1,4,0], pre:null}; "1.5.0-beta.2" -> {main:[1,5,0], pre:"beta.2"}; bad -> null */
export function parseVersion(text) {
  const m = VERSION_RE.exec(String(text ?? '').trim());
  if (!m) return null;
  return { main: m[1].split('.').map(Number), pre: m[2] ?? null };
}

export function isVersion(text) {
  return parseVersion(text) !== null;
}

function comparePre(a, b) {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb) {
      const d = Number(pa[i]) - Number(pb[i]);
      if (d) return Math.sign(d);
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return 0;
}

/** Numeric dotted compare. A suffix after "-" sorts before the plain version. -1, 0 or 1. */
export function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) throw new Error(`not a version: ${!va ? a : b}`);
  for (let i = 0; i < Math.max(va.main.length, vb.main.length); i++) {
    const d = (va.main[i] ?? 0) - (vb.main[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (va.pre === vb.pre) return 0;
  if (va.pre === null) return 1;
  if (vb.pre === null) return -1;
  return comparePre(va.pre, vb.pre);
}

/** Newest first. */
export function sortVersionsDesc(list, get = (x) => x) {
  return [...list].sort((x, y) => compareVersions(get(y), get(x)));
}

/** Version from a git tag, or null when the tag is not for this app. */
export function versionFromTag(tag, prefix = 'v', tagVersions = {}) {
  if (!tag) return null;
  if (Object.prototype.hasOwnProperty.call(tagVersions, tag)) {
    return isVersion(tagVersions[tag]) ? String(tagVersions[tag]) : null;
  }
  if (!tag.startsWith(prefix)) return null;
  const v = tag.slice(prefix.length);
  return isVersion(v) ? v : null;
}

// ---------------------------------------------------------------- hashes

/** GitHub asset digest "sha256:<hex>" -> lowercase hex, else null. */
export function parseDigest(digest) {
  if (typeof digest !== 'string') return null;
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim());
  return m ? m[1].toLowerCase() : null;
}

export function isSha256(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** "ab:cd:..." or "abcd..." -> "AB:CD:...", or null if it is not 32 bytes of hex. */
export function normalizeFingerprint(value) {
  const hex = String(value ?? '').replace(/[\s:]/g, '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return null;
  return hex.match(/../g).join(':');
}

// ---------------------------------------------------------------- text

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Release notes (GitHub markdown) -> short plain text. */
export function markdownToPlain(md, max = 1500) {
  let s = String(md ?? '').replace(/\r\n?/g, '\n');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/^```.*$/gm, '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>\n]+>/g, '');
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, '');
  s = s.replace(/^\s*\|?\s*:?-{3,}.*$/gm, '');
  s = s.replace(/^(\s*)[*+]\s+/gm, '$1- ');
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2');
  s = s.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2');
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e) => ENTITIES[e]);
  s = s.replace(/^\s*Full Changelog:.*$/gim, '');
  s = s
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return truncate(s, max);
}

export function truncate(text, max) {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  const sp = cut.search(/\s\S*$/);
  if (sp > max * 0.7) cut = cut.slice(0, sp);
  return cut.replace(/[\s.,;:-]+$/, '') + '…';
}

/** 294914010 -> "281.3 MB" */
export function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** {en, sr} text: keeps only non-empty strings. Accepts a plain string as English. */
export function localized(value) {
  if (typeof value === 'string') return value.trim() ? { en: value.trim() } : null;
  if (!value || typeof value !== 'object') return null;
  const out = {};
  for (const lang of ['en', 'sr']) {
    if (typeof value[lang] === 'string' && value[lang].trim()) out[lang] = value[lang].trim();
  }
  return out.en ? out : null;
}

export function isoDate(timestamp) {
  return typeof timestamp === 'string' && timestamp.length >= 10 ? timestamp.slice(0, 10) : null;
}
