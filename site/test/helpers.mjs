// Fixtures shared by the tests. No network: releases are plain objects shaped like the GitHub API.
let n = 0;

export function hex(seed) {
  let s = '';
  let x = [...String(seed)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  while (s.length < 64) {
    x = (x * 1103515245 + 12345) >>> 0;
    s += (x >>> 8).toString(16).padStart(6, '0');
  }
  return s.slice(0, 64);
}

/** asset(name) has a digest; asset(name, {digest: null}) does not. */
export function asset(name, { size = 1000 + name.length, digest, repo = 'me/app', tag = 'v1.0.0', state = 'uploaded' } = {}) {
  return {
    name,
    size,
    state,
    digest: digest === undefined ? `sha256:${hex(name + tag)}` : digest,
    browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
  };
}

export function release(tag, names, { date = '2026-01-01T10:00:00Z', draft = false, prerelease = false, body = '', repo = 'me/app', assets } = {}) {
  n++;
  return {
    id: n,
    tag_name: tag,
    draft,
    prerelease,
    body,
    published_at: draft ? null : date,
    created_at: date,
    assets: assets ?? names.map((name) => asset(name, { repo, tag })),
  };
}

/** Stand-in for lib/github.mjs GitHub: {repo: releases[] | null} */
export function fakeGitHub(map) {
  return {
    async releases(repo) {
      return Object.prototype.hasOwnProperty.call(map, repo) ? map[repo] : null;
    },
  };
}

export const STORE_CFG = {
  name: 'Bytestore',
  site: 'https://popovicbranko.com',
  page: 'https://popovicbranko.com/get/',
  repo: 'bakipakilaki-cpu/bytestore-app',
  tagPrefix: 'store-v',
  discord: '',
  featured: ['demo'],
  androidCertSha256: [],
  assets: {
    windows: [
      { match: 'Bytestore-Windows-Setup.exe', kind: 'exe-installer', arch: 'x64', silentArgs: ['/S'] },
      { match: 'Bytestore-Windows.msi', kind: 'msi', arch: 'x64' },
    ],
    macos: [
      { match: 'Bytestore-macOS.dmg', kind: 'dmg', arch: 'universal' },
      { match: 'Bytestore-macOS.zip', kind: 'zip', arch: 'universal' },
    ],
    linux: [
      { match: 'Bytestore-Linux.AppImage', kind: 'appimage', arch: 'x86_64' },
      { match: 'Bytestore-Linux.deb', kind: 'deb', arch: 'x86_64' },
    ],
    android: [{ match: 'Bytestore-Android.apk', kind: 'apk', minSdk: 24 }],
  },
};

export const STORE_ASSETS = [
  'Bytestore-Windows-Setup.exe',
  'Bytestore-Windows.msi',
  'Bytestore-macOS.dmg',
  'Bytestore-macOS.zip',
  'Bytestore-Linux.AppImage',
  'Bytestore-Linux.deb',
  'Bytestore-Android.apk',
  'latest.json',
];

export const CATEGORIES = [
  { id: 'games', name: { en: 'Games', sr: 'Igre' }, icon: 'gamepad' },
  { id: 'tools', name: { en: 'Tools', sr: 'Alati' }, icon: 'wrench' },
];
