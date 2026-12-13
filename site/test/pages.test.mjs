import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build, buildCatalog, getPage, installPs1, installSh, privacyPage, sharePage, encodeQr, qrSvg } from '../build-catalog.mjs';
import { fakeGitHub, release, STORE_CFG, STORE_ASSETS, CATEGORIES } from './helpers.mjs';

const SITE = 'https://popovicbranko.com';
const EVIL = {
  id: 'evil',
  name: { en: '<script>alert(1)</script>"Evil"', sr: '<img src=x onerror=alert(1)>' },
  developer: 'Dev & "Co" <b>',
  summary: { en: 'Sum </title><script>x()</script>' },
  description: { en: 'Line one\n\n<iframe src="https://bad">' },
  icon: 'https://example.com/icon.png',
  github: { repo: 'me/evil' },
};

function built(storeReleases = null) {
  return buildCatalog({
    storeCfg: STORE_CFG,
    categories: CATEGORIES,
    appConfigs: [EVIL],
    releasesByRepo: new Map([
      ['me/evil', [release('v1.0.0', ['evil-Windows.zip', 'evil-macOS.zip'], { repo: 'me/evil', body: '<script>bad()</script> notes' })]],
      [STORE_CFG.repo, storeReleases],
    ]),
    generated: '2026-12-12T18:00:00Z',
    site: SITE,
  });
}

test('share page: escaped text, Open Graph, deep link, no external scripts', () => {
  const b = built().built[0];
  const html = sharePage(b.app, b.versions[0], { site: SITE });
  assert.ok(!html.includes('<script>alert'), 'name is escaped');
  assert.ok(!html.includes('<img src=x'), 'Serbian name is escaped');
  assert.ok(!html.includes('<iframe'), 'description is escaped');
  assert.ok(!html.includes('<script>x()'), 'summary is escaped');
  assert.ok(!html.includes('<script>bad()'), 'release notes are escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;&quot;Evil&quot;'));
  assert.ok(html.includes('Dev &amp; &quot;Co&quot; &lt;b&gt;'));
  assert.ok(!/<script[^>]+src=/i.test(html), 'no external scripts');
  assert.ok(!/<link[^>]+stylesheet/i.test(html), 'no external styles');
  assert.ok(html.includes('<meta property="og:url" content="https://popovicbranko.com/app/evil/">'));
  assert.ok(html.includes('<meta property="og:image" content="https://example.com/icon.png">'));
  assert.ok(html.includes('<meta property="og:title" content="&lt;script&gt;'));
  assert.ok(html.includes('name="twitter:card"'));
  assert.ok(html.includes('href="bytestore://app/evil"'));
  assert.ok(html.includes('href="/get/"'));
  assert.ok(html.includes('data-os-group="windows"') && html.includes('data-os-group="macos"'));
  assert.ok(html.includes("['sr','hr','bs','sh','cnr']"));
  // every inline script must still be one script: no "</script" inside text
  const scripts = html.match(/<script>[\s\S]*?<\/script>/g);
  assert.equal(scripts.length, 2);
});

test('share page: letter tile when there is no icon, SVG icons are not used for og:image', () => {
  const b = built().built[0];
  const noIcon = sharePage({ ...b.app, icon: '' }, b.versions[0], { site: SITE });
  assert.ok(noIcon.includes('class="icon tile"'));
  assert.ok(!noIcon.includes('og:image'));
  const svg = sharePage({ ...b.app, icon: 'https://example.com/i.svg' }, b.versions[0], { site: SITE });
  assert.ok(!svg.includes('og:image'));
});

test('get page: coming soon without a store release', () => {
  const html = getPage(STORE_CFG, null, { site: SITE, installSh: `${SITE}/install.sh`, installPs1: `${SITE}/install.ps1` });
  assert.ok(html.includes('Coming soon'));
  assert.ok(!html.includes('<svg xmlns="http://www.w3.org/2000/svg" viewBox'), 'no QR code');
  assert.ok(!html.includes('install.sh | sh'));
  assert.ok(!html.includes('Discord'));
  assert.ok(html.includes('/get/privacy.html'));
});

test('get page: buttons, commands, QR and hashes with a store release', () => {
  const { storeLatest } = built([release('store-v0.3.0', STORE_ASSETS, { repo: STORE_CFG.repo })]);
  const html = getPage({ ...STORE_CFG, discord: 'https://discord.gg/abc' }, storeLatest, {
    site: SITE,
    installSh: `${SITE}/install.sh`,
    installPs1: `${SITE}/install.ps1`,
  });
  assert.ok(html.includes('curl -fsSL https://popovicbranko.com/install.sh | sh'));
  assert.ok(html.includes('irm https://popovicbranko.com/install.ps1 | iex'));
  assert.ok(html.includes('Bytestore-Windows-Setup.exe'));
  assert.ok(html.includes('Bytestore-Android.apk'));
  assert.ok(html.includes('<title>QR code: Bytestore APK</title>'));
  assert.ok(html.includes('href="https://discord.gg/abc"'));
  for (const p of ['windows', 'macos', 'linux', 'android']) assert.ok(html.includes(`data-os-group="${p}"`));
  for (const [, files] of Object.entries(storeLatest.files)) for (const f of files) assert.ok(html.includes(f.sha256));
  assert.ok(!html.includes('latest.json'));
});

test('privacy page: English and Serbian', () => {
  const html = privacyPage({ site: SITE });
  assert.ok(html.includes('No accounts.') && html.includes('Bez naloga.'));
  assert.ok(html.includes('No telemetry') && html.includes('Bez telemetrije'));
  assert.ok(html.includes('popovicbranko.com') && html.includes('GitHub'));
});

test('install scripts: no release yet', () => {
  const sh = installSh(STORE_CFG, null, { site: SITE, generated: 'now' });
  const ps = installPs1(STORE_CFG, null, { site: SITE, generated: 'now' });
  assert.match(sh, /not released yet/);
  assert.match(sh, /exit 1/);
  assert.match(ps, /not released yet/);
  assert.match(ps, /exit 1/);
  const out = (() => {
    try {
      execFileSync('sh', ['-c', sh], { stdio: 'pipe' });
      return 'exit 0';
    } catch (e) {
      return `exit ${e.status}: ${e.stderr}`;
    }
  })();
  assert.match(out, /^exit 1: Bytestore is not released yet/);
});

test('install scripts: values baked in, ASCII only, valid sh syntax', () => {
  const { storeLatest } = built([release('store-v0.3.0', STORE_ASSETS, { repo: STORE_CFG.repo })]);
  const sh = installSh(STORE_CFG, storeLatest, { site: SITE, generated: 'now' });
  const ps = installPs1(STORE_CFG, storeLatest, { site: SITE, generated: 'now' });
  const zip = storeLatest.files.macos.find((f) => f.kind === 'zip');
  const appimage = storeLatest.files.linux.find((f) => f.kind === 'appimage');
  const setup = storeLatest.files.windows.find((f) => f.kind === 'exe-installer');
  assert.ok(sh.includes(`BS_MAC_ARM64_SHA256='${zip.sha256}'`) && sh.includes(`BS_MAC_X64_URL='${zip.url}'`), 'universal zip serves both');
  assert.ok(sh.includes(`BS_LINUX_X86_64_SIZE='${appimage.size}'`));
  assert.ok(sh.includes("BS_LINUX_AARCH64_URL=''"));
  assert.ok(sh.includes('ditto -x -k') && sh.includes('shasum -a 256') && sh.includes('sha256sum'));
  assert.ok(ps.includes(`$Sha256 = '${setup.sha256}'`) && ps.includes(`$Size = ${setup.size}`));
  assert.ok(ps.includes("$SilentArgs = @('/S')") && ps.includes('Get-FileHash'));
  for (const s of [sh, ps]) assert.ok(!/[^\x09\x0a\x0d\x20-\x7e]/.test(s), 'ASCII only');
  assert.ok(ps.includes('\r\n'), 'Windows line endings');
  execFileSync('sh', ['-n', '-c', sh]);
});

test('QR code: version grows with the text, finder patterns in the corners', () => {
  const small = encodeQr('HELLO');
  assert.equal(small.version, 1);
  assert.equal(small.size, 21);
  const url = encodeQr('https://github.com/bakipakilaki-cpu/bytestore-app/releases/download/store-v0.1.0/Bytestore-Android.apk');
  assert.equal(url.size, url.version * 4 + 17);
  assert.ok(url.version >= 6);
  const m = url.modules;
  const n = url.size;
  for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    for (let i = 0; i < 7; i++) {
      assert.equal(m[y][x + i], true, 'finder top edge');
      assert.equal(m[y + 6][x + i], true, 'finder bottom edge');
    }
    assert.equal(m[y + 1][x + 1], false);
    assert.equal(m[y + 3][x + 3], true, 'finder center');
  }
  for (let i = 8; i < n - 8; i++) assert.equal(m[6][i], i % 2 === 0, 'timing pattern');
  assert.match(qrSvg('x'), /^<svg[^>]+viewBox="0 0 29 29"/);
});

test('full build into a temp folder, then a rebuild removes pages of removed apps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bytestore-site-'));
  const siteDir = path.join(dir, 'site');
  const out = path.join(dir, 'out');
  fs.mkdirSync(path.join(siteDir, 'apps'), { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'store.json'), JSON.stringify({ ...STORE_CFG, androidCertSha256: ['ab'.repeat(32)] }));
  fs.writeFileSync(path.join(siteDir, 'categories.json'), JSON.stringify(CATEGORIES));
  const app = (id) => ({ id, name: { en: id }, github: { repo: `me/${id}` }, categories: ['tools'], icon: `assets/apps/${id}/icon.png` });
  for (const id of ['demo', 'other']) {
    fs.mkdirSync(path.join(siteDir, 'assets/apps', id), { recursive: true });
    fs.writeFileSync(path.join(siteDir, 'assets/apps', id, 'icon.png'), 'png');
  }
  fs.writeFileSync(path.join(siteDir, 'apps', 'demo.json'), JSON.stringify(app('demo')));
  fs.writeFileSync(path.join(siteDir, 'apps', 'other.json'), JSON.stringify(app('other')));
  const gh = fakeGitHub({
    'me/demo': [release('v1.0.0', ['demo-Android.apk'], { repo: 'me/demo' })],
    'me/other': [release('v2.0.0', ['other-Linux.AppImage'], { repo: 'me/other' })],
    [STORE_CFG.repo]: [release('store-v0.1.0', STORE_ASSETS, { repo: STORE_CFG.repo })],
  });
  const logs = [];
  const fallback = path.join(dir, 'fallback', 'catalog.fallback.json');
  await build({ out, fallback, siteDir, github: gh, now: new Date('2026-12-12T18:00:00Z'), log: (l) => logs.push(l) });
  for (const f of ['api/catalog.json', 'app/demo/index.html', 'app/other/index.html', 'get/index.html', 'get/privacy.html', 'install.sh', 'install.ps1', '.well-known/assetlinks.json']) {
    assert.ok(fs.existsSync(path.join(out, f)), f);
  }
  assert.equal(fs.readFileSync(fallback, 'utf8'), fs.readFileSync(path.join(out, 'api/catalog.json'), 'utf8'));
  const cat = JSON.parse(fs.readFileSync(fallback, 'utf8'));
  assert.equal(cat.apps[0].icon, 'https://popovicbranko.com/assets/apps/demo/icon.png', 'local icon served from the site');
  assert.ok(fs.existsSync(path.join(out, 'assets/apps/demo/icon.png')), 'local icon copied');
  const links = JSON.parse(fs.readFileSync(path.join(out, '.well-known/assetlinks.json'), 'utf8'));
  assert.equal(links[0].target.package_name, 'rs.popovicbranko.bytestore');
  assert.deepEqual(links[0].relation, ['delegate_permission/common.handle_all_urls']);
  assert.equal(links[0].target.sha256_cert_fingerprints[0], 'AB:'.repeat(31) + 'AB');
  assert.ok(logs[0].startsWith('Bytestore catalog: 2 apps'));

  fs.rmSync(path.join(siteDir, 'apps', 'other.json'));
  fs.writeFileSync(path.join(siteDir, 'store.json'), JSON.stringify(STORE_CFG));
  await build({ out, siteDir, github: gh, log: () => {} });
  assert.ok(!fs.existsSync(path.join(out, 'app/other')), 'stale page removed');
  assert.ok(!fs.existsSync(path.join(out, 'assets/apps/other')), 'stale icon removed');
  assert.ok(!fs.existsSync(path.join(out, '.well-known')), 'assetlinks removed when the list is empty');
  assert.ok(fs.existsSync(path.join(out, 'app/demo/index.html')));
  fs.rmSync(dir, { recursive: true, force: true });
});
