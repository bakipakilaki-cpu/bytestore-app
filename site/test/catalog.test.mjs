import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp, buildCatalog, checkAppConfig, defaultAssetPatterns, validateCatalog, PLATFORMS, KINDS } from '../build-catalog.mjs';
import { asset, release, STORE_CFG, STORE_ASSETS, CATEGORIES } from './helpers.mjs';

const SITE = 'https://popovicbranko.com';
const HERE = path.dirname(fileURLToPath(import.meta.url));

function ctx() {
  const warnings = [];
  return { site: SITE, warn: (m) => warnings.push(m), note: () => {}, categoryIds: new Set(['games', 'tools']), copies: new Set(), warnings };
}

const DEMO = {
  id: 'demo',
  name: { en: 'Demo', sr: 'Demo' },
  summary: { en: 'A demo.', sr: 'Probna.' },
  categories: ['games', 'nope'],
  github: { repo: 'me/app', assetName: 'App' },
  notes: { '1.10.0': { en: 'Custom notes', sr: 'Beleške' } },
};

function demoReleases() {
  return [
    release('v1.10.0', ['App-Windows.zip', 'App-Android.apk', 'App-macOS.zip', 'App-Linux.AppImage'], { date: '2026-03-01T00:00:00Z', body: '**Big** update' }),
    release('v1.9.0', ['App-Windows.zip'], { date: '2026-02-01T00:00:00Z', body: '## Fixes\n- one' }),
    release('v1.11.0', ['App-Windows.zip'], { draft: true }),
    release('v2.0.0-beta.1', ['App-Windows.zip'], { prerelease: true, date: '2026-04-01T00:00:00Z' }),
    release('', ['App-Windows.zip']),
    release('app-v9.0.0', ['App-Windows.zip']),
    release('v1.2.0', ['readme.txt'], { date: '2025-12-01T00:00:00Z' }),
    release('v1.1.0', [], { date: '2025-11-01T00:00:00Z', assets: [asset('App-Windows.zip', { digest: null, tag: 'v1.1.0' })] }),
    release('v1.0.0', ['App-Windows-Setup.exe', 'App-Linux.deb'], { date: '2025-10-01T00:00:00Z' }),
  ];
}

test('app: drafts, prereleases, other tags and files without a usable asset are skipped', () => {
  const c = ctx();
  const { app, skippedTags } = buildApp(DEMO, demoReleases(), c);
  assert.deepEqual(app.versions.map((v) => v.version), ['1.10.0', '1.9.0', '1.0.0']);
  assert.ok(skippedTags.includes('app-v9.0.0'));
  assert.ok(skippedTags.includes('v2.0.0-beta.1 (prerelease)'));
  assert.ok(c.warnings.some((w) => /App-Windows\.zip has no SHA-256 digest/.test(w)), 'missing digest is reported');
  assert.ok(c.warnings.some((w) => /v1\.2\.0: no usable file/.test(w)));
  assert.ok(c.warnings.some((w) => /unknown category "nope"/.test(w)));
  assert.deepEqual(app.categories, ['games']);
  assert.equal(app.added, '2025-10-01');
  assert.equal(app.updated, '2026-03-01');
  assert.deepEqual(app.links, { source: 'https://github.com/me/app' });
  assert.equal(app.developer, 'Branko Popović');
  assert.equal(app.icon, '');
});

test('app: notes from the app json win, else the release body as plain English', () => {
  const { app } = buildApp(DEMO, demoReleases(), ctx());
  assert.deepEqual(app.versions[0].notes, { en: 'Custom notes', sr: 'Beleške' });
  assert.deepEqual(app.versions[1].notes, { en: 'Fixes\n- one' });
  assert.equal(app.versions[2].notes, undefined);
});

test('app: default asset names, one file or a list per platform', () => {
  const { app } = buildApp(DEMO, demoReleases(), ctx());
  const files = app.versions[0].files;
  assert.deepEqual(Object.keys(files).sort(), ['android', 'linux', 'macos', 'windows']);
  assert.equal(files.windows.kind, 'zip');
  assert.equal(files.windows.arch, 'x64');
  assert.equal(files.android.kind, 'apk');
  assert.equal(files.linux.kind, 'appimage');
  assert.equal(app.versions[2].files.windows.kind, 'exe-installer');
  assert.equal(app.versions[2].files.linux.kind, 'deb');
  const two = buildApp(
    { ...DEMO, notes: {} },
    [release('v3.0.0', ['App-Linux.AppImage', 'App-Linux.tar.gz'])],
    ctx(),
  ).app.versions[0].files.linux;
  assert.ok(Array.isArray(two) && two.length === 2);
  assert.deepEqual(two.map((f) => f.kind), ['appimage', 'tar.gz']);
  assert.deepEqual(Object.keys(defaultAssetPatterns('X')), ['android', 'windows', 'macos', 'linux']);
});

test('app: custom asset patterns with {version}, arch, abi and silentArgs', () => {
  const cfg = {
    id: 'brick',
    name: { en: 'Brick' },
    github: { repo: 'me/brick', tagVersions: { BrickRelase: '1.0.0' } },
    assets: {
      macos: [
        { match: 'Brick-{version}-arm64-mac.zip', kind: 'zip', arch: 'arm64' },
        { match: 'Brick-{version}-mac.zip', kind: 'zip', arch: 'x64' },
      ],
      windows: [{ match: 'Brick.Setup.{version}.exe', kind: 'exe-installer', silentArgs: ['/S'] }],
      android: [{ match: 'Brick-*.apk', kind: 'apk', abi: ['arm64-v8a'], minSdk: 26 }],
    },
  };
  checkAppConfig(cfg);
  const { app } = buildApp(
    cfg,
    [
      release('v1.1.0', ['Brick-1.1.0-arm64-mac.zip', 'Brick-1.1.0-mac.zip', 'Brick.Setup.1.1.0.exe', 'Brick-1.1.0.apk', 'Brick-1.0.0-mac.zip']),
      release('BrickRelase', ['Brick-1.0.0-mac.zip'], { date: '2025-01-01T00:00:00Z' }),
    ],
    ctx(),
  );
  const [v110, v100] = app.versions;
  assert.equal(v100.version, '1.0.0');
  assert.deepEqual(v110.files.macos.map((f) => [f.arch, f.url.split('/').pop()]), [
    ['arm64', 'Brick-1.1.0-arm64-mac.zip'],
    ['x64', 'Brick-1.1.0-mac.zip'],
  ]);
  assert.deepEqual(v110.files.windows.silentArgs, ['/S']);
  assert.deepEqual(v110.files.android.abi, ['arm64-v8a']);
  assert.equal(v110.files.android.minSdk, 26);
  assert.equal(v100.files.macos.arch, 'x64');
});

test('app: Android signer fingerprints are written as AB:CD:..., an empty list is reported', () => {
  const c = ctx();
  const cfg = { id: 'a', name: { en: 'A' }, github: { repo: 'me/a' }, android: { package: 'com.me.a', signerSha256: ['ab'.repeat(32)] } };
  const { app } = buildApp(cfg, [release('v1.0.0', ['a-Android.apk'])], c);
  assert.deepEqual(app.android, { package: 'com.me.a', signerSha256: ['AB:'.repeat(31) + 'AB'] });
  const c2 = ctx();
  buildApp({ ...cfg, android: { package: 'com.me.a', signerSha256: [] } }, [release('v1.0.0', ['a-Android.apk'])], c2);
  assert.ok(c2.warnings.some((w) => /signerSha256 is empty/.test(w)));
});

test('app config errors are caught early', () => {
  assert.throws(() => checkAppConfig({ id: 'Bad Id', name: { en: 'x' }, github: { repo: 'a/b' } }), /id/);
  assert.throws(() => checkAppConfig({ id: '../x', name: { en: 'x' }, github: { repo: 'a/b' } }), /id/);
  assert.throws(() => checkAppConfig({ id: 'x', name: {}, github: { repo: 'a/b' } }), /name/);
  assert.throws(() => checkAppConfig({ id: 'x', name: { en: 'x' } }), /github/);
  assert.throws(() => checkAppConfig({ id: 'x', name: { en: 'x' }, github: { repo: 'a/b' }, assets: { ios: [] } }), /platform/);
  assert.throws(() => checkAppConfig({ id: 'x', name: { en: 'x' }, github: { repo: 'a/b' }, assets: { linux: [{ match: 'a', kind: 'apk' }] } }), /kind/);
  assert.throws(() => checkAppConfig({ id: 'x', name: { en: 'x' }, github: { repo: 'a/b' }, notes: { latest: { en: 'x' } } }), /notes/);
  assert.throws(() => checkAppConfig({ id: 'x', name: { en: 'x' }, github: { repo: 'a/b' }, android: { package: 'a.b', signerSha256: ['abc'] } }), /signerSha256/);
  assert.doesNotThrow(() => checkAppConfig({ id: 'x', name: { en: 'x' }, github: { repo: 'a/b' }, android: { package: 'a.b', signerSha256: ['ab'.repeat(32)] } }));
});

test('catalog: no store release yet', () => {
  const { catalog, storeLatest, notes } = buildCatalog({
    storeCfg: STORE_CFG,
    categories: CATEGORIES,
    appConfigs: [DEMO],
    releasesByRepo: new Map([['me/app', demoReleases()], [STORE_CFG.repo, null]]),
    generated: '2026-12-12T18:00:00Z',
    site: SITE,
  });
  assert.equal(storeLatest, null);
  assert.equal(catalog.store.latest, null);
  assert.deepEqual(catalog.store.files, {});
  assert.ok(notes.some((n) => /repo not found/.test(n)));
  assert.deepEqual(validateCatalog(catalog), []);
});

test('catalog: store release, shape and every file checked', () => {
  const { catalog } = buildCatalog({
    storeCfg: STORE_CFG,
    categories: CATEGORIES,
    appConfigs: [DEMO, { id: 'gone', name: { en: 'Gone' }, github: { repo: 'me/gone' } }],
    releasesByRepo: new Map([
      ['me/app', demoReleases()],
      ['me/gone', null],
      [
        STORE_CFG.repo,
        [
          release('store-v0.2.0', STORE_ASSETS, { repo: STORE_CFG.repo, date: '2026-12-10T00:00:00Z' }),
          release('store-v0.1.0', STORE_ASSETS, { repo: STORE_CFG.repo, date: '2026-12-01T00:00:00Z' }),
          release('v9.9.9', STORE_ASSETS, { repo: STORE_CFG.repo }),
        ],
      ],
    ]),
    generated: '2026-12-12T18:00:00Z',
    site: SITE,
  });
  assert.deepEqual(validateCatalog(catalog), []);
  assert.equal(catalog.schema, 1);
  assert.deepEqual(Object.keys(catalog), ['schema', 'generated', 'site', 'store', 'categories', 'featured', 'apps']);
  assert.equal(catalog.store.latest, '0.2.0');
  assert.deepEqual(Object.keys(catalog.store.files), ['android', 'windows', 'macos', 'linux']);
  assert.equal(catalog.store.files.android.minSdk, 24);
  assert.equal(catalog.store.files.windows.length, 2);
  assert.deepEqual(catalog.featured, ['demo']);
  assert.deepEqual(catalog.apps.map((a) => a.id), ['demo'], 'an app without releases is left out');

  const all = [];
  const collect = (files) => {
    for (const [p, v] of Object.entries(files)) for (const f of [v].flat()) all.push([p, f]);
  };
  collect(catalog.store.files);
  for (const a of catalog.apps) for (const v of a.versions) collect(v.files);
  assert.ok(all.length > 10);
  for (const [p, f] of all) {
    assert.ok(PLATFORMS.includes(p));
    assert.match(f.url, /^https:\/\//);
    assert.ok(Number.isInteger(f.size) && f.size > 0);
    assert.match(f.sha256, /^[0-9a-f]{64}$/);
    assert.ok(KINDS[p].includes(f.kind));
    assert.ok(!('name' in f), 'internal asset name is not in the catalog');
  }
});

test('validateCatalog finds broken files and order', () => {
  const good = {
    schema: 1,
    generated: '2026-12-12T18:00:00Z',
    site: SITE,
    store: { name: 'Bytestore', repo: 'a/b', page: '', discord: '', latest: null, files: {} },
    categories: [],
    featured: [],
    apps: [
      {
        id: 'x',
        name: { en: 'X' },
        versions: [
          { version: '1.0.0', date: '2026-01-02', files: { linux: { url: 'https://a/b', size: 1, sha256: 'a'.repeat(64), kind: 'appimage' } } },
          { version: '0.9', date: '2026-01-01', files: { linux: { url: 'https://a/b', size: 1, sha256: 'a'.repeat(64), kind: 'deb' } } },
        ],
      },
    ],
  };
  assert.deepEqual(validateCatalog(good), []);
  const bad = structuredClone(good);
  bad.schema = 2;
  bad.apps[0].versions.reverse();
  bad.apps[0].versions[0].files.linux = { url: 'http://a/b', size: 0, sha256: 'A'.repeat(64), kind: 'apk' };
  bad.store.files = { linux: {} };
  const errors = validateCatalog(bad).join('\n');
  for (const want of ['schema must be 1', 'not sorted', 'url must be https', 'size', 'sha256', 'kind "apk"', 'store.files must be {}']) {
    assert.ok(errors.includes(want), `expected "${want}" in:\n${errors}`);
  }
});

test('the generated site/dist/api/catalog.json (if built) is valid', (t) => {
  const file = path.join(HERE, '..', 'dist', 'api', 'catalog.json');
  if (!fs.existsSync(file)) return t.skip('run node site/build-catalog.mjs first');
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(validateCatalog(c), []);
});
