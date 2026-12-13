import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignAssets,
  compareVersions,
  escapeHtml,
  globMatch,
  globToRegExp,
  humanSize,
  isHttpsUrl,
  markdownToPlain,
  normalizeFingerprint,
  parseDigest,
  parseVersion,
  sortVersionsDesc,
  versionFromTag,
} from '../build-catalog.mjs';

test('glob: literal names, * and {version}', () => {
  assert.ok(globMatch('RunForLife-Windows.zip', 'RunForLife-Windows.zip'));
  assert.ok(!globMatch('RunForLife-Windows.zip', 'RunForLife-Windows.zip.sig'));
  assert.ok(!globMatch('RunForLife-Windows.zip', 'runforlife-windows.zip'), 'case-sensitive');
  assert.ok(globMatch('OLC-Phone-*.apk', 'OLC-Phone-1.0.0.apk'));
  assert.ok(globMatch('OLC-Phone-*.apk', 'OLC-Phone-.apk'), '* may be empty');
  assert.ok(globMatch('Brick.Launcher-{version}-win.zip', 'Brick.Launcher-1.1.0-win.zip', '1.1.0'));
  assert.ok(!globMatch('Brick.Launcher-{version}-win.zip', 'Brick.Launcher-1.0.0-win.zip', '1.1.0'));
  // dots are literal, not "any character"
  assert.ok(!globMatch('A.zip', 'AXzip'));
  assert.ok(!globMatch('App-{version}.zip', 'App-1x0.zip', '1.0'));
  // regex characters in names are escaped
  assert.ok(globMatch('My (App)+[x].zip', 'My (App)+[x].zip'));
  assert.equal(globToRegExp('a*{version}', '1.2').source, '^a.*1\\.2$');
});

test('assets: most specific pattern wins, no asset is used twice', () => {
  const patterns = [
    { platform: 'linux', index: 0, match: 'OLC.Desktop-*.AppImage' },
    { platform: 'linux', index: 1, match: 'OLC.Desktop-*-arm64.AppImage' },
    { platform: 'windows', index: 0, match: 'OLC.Desktop.*.exe' },
    { platform: 'windows', index: 1, match: 'OLC.Desktop.Setup.*.exe' },
  ];
  const names = ['OLC.Desktop-1.0.0.AppImage', 'OLC.Desktop-1.0.0-arm64.AppImage', 'OLC.Desktop.1.0.0.exe', 'OLC.Desktop.Setup.1.0.0.exe', 'notes.txt'];
  const got = assignAssets(patterns, names.map((name) => ({ name })), '1.0.1');
  const map = Object.fromEntries([...got].map(([k, v]) => [k, v.map((a) => a.name)]));
  assert.deepEqual(map, {
    'linux:0': ['OLC.Desktop-1.0.0.AppImage'],
    'linux:1': ['OLC.Desktop-1.0.0-arm64.AppImage'],
    'windows:0': ['OLC.Desktop.1.0.0.exe'],
    'windows:1': ['OLC.Desktop.Setup.1.0.0.exe'],
  });
  // an arm64 file never falls to the generic pattern while an arm64 pattern exists
  const only = assignAssets(patterns.slice(0, 2), [{ name: 'OLC.Desktop-1.0.0-arm64.AppImage' }], '1.0.0');
  assert.deepEqual([...only.keys()], ['linux:1']);
});

test('versions: parse', () => {
  assert.deepEqual(parseVersion('1.4.0'), { main: [1, 4, 0], pre: null });
  assert.deepEqual(parseVersion('1.8'), { main: [1, 8], pre: null });
  assert.deepEqual(parseVersion('1.5.0-beta.2'), { main: [1, 5, 0], pre: 'beta.2' });
  for (const bad of ['', 'v1.0', '1.', '.1', '1..2', 'apk', '1.0-', '1.0 beta', null, undefined]) {
    assert.equal(parseVersion(bad), null, `bad: ${bad}`);
  }
});

test('versions: numeric compare, suffix before plain', () => {
  assert.equal(compareVersions('1.10', '1.9'), 1);
  assert.equal(compareVersions('1.8', '1.8.0'), 0);
  assert.equal(compareVersions('2.0.0', '10.0.0'), -1);
  assert.equal(compareVersions('1.5.0-beta.2', '1.5.0'), -1);
  assert.equal(compareVersions('1.5.0', '1.5.0-rc.1'), 1);
  assert.equal(compareVersions('1.5.0-beta.2', '1.5.0-beta.10'), -1);
  assert.equal(compareVersions('1.5.0-alpha', '1.5.0-beta'), -1);
  assert.equal(compareVersions('1.5.0-1', '1.5.0-alpha'), -1, 'numeric ids sort before text');
  assert.equal(compareVersions('1.5.0-beta', '1.5.0-beta.1'), -1);
  assert.equal(compareVersions('1.5.0-beta', '1.4.9'), 1);
  assert.throws(() => compareVersions('x', '1.0'));
});

test('versions: sort newest first', () => {
  const list = ['1.0', '1.10', '1.2', '1.10-beta.1', '1.9', '0.9.9', '1.10-beta.10', '1.8'];
  assert.deepEqual(sortVersionsDesc(list), ['1.10', '1.10-beta.10', '1.10-beta.1', '1.9', '1.8', '1.2', '1.0', '0.9.9']);
});

test('versions: from tags', () => {
  assert.equal(versionFromTag('v1.4.0'), '1.4.0');
  assert.equal(versionFromTag('v1.8'), '1.8');
  assert.equal(versionFromTag('store-v0.1.0', 'store-v'), '0.1.0');
  assert.equal(versionFromTag('v0.1.0', 'store-v'), null);
  assert.equal(versionFromTag('app-v1.0.0', 'v'), null, 'other app in the same repo');
  assert.equal(versionFromTag('BrickRelase', 'v'), null);
  assert.equal(versionFromTag('BrickRelase', 'v', { BrickRelase: '1.0.0' }), '1.0.0');
  assert.equal(versionFromTag('apk', 'v', { apk: 'nope' }), null);
  assert.equal(versionFromTag('', 'v'), null);
  assert.equal(versionFromTag(null, 'v'), null);
  assert.equal(versionFromTag('1.2.3', ''), '1.2.3');
});

test('digest: sha256:<hex> only', () => {
  const h = 'f18238e546c1febfffa2bbdc430bb1ac3a463641c55c75c618bcfbde44ac2e22';
  assert.equal(parseDigest(`sha256:${h}`), h);
  assert.equal(parseDigest(`sha256:${h.toUpperCase()}`), h, 'lowercased');
  assert.equal(parseDigest(` sha256:${h} `), h);
  assert.equal(parseDigest(null), null);
  assert.equal(parseDigest(undefined), null);
  assert.equal(parseDigest(''), null);
  assert.equal(parseDigest(h), null, 'no prefix');
  assert.equal(parseDigest(`sha512:${h}`), null);
  assert.equal(parseDigest(`sha256:${h.slice(1)}`), null, 'too short');
  assert.equal(parseDigest(`sha256:${h}00`), null, 'too long');
  assert.equal(parseDigest(`sha256:${h.slice(1)}g`), null, 'not hex');
});

test('HTML escaping', () => {
  assert.equal(escapeHtml(`<script>alert("x")</script>&'`), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&amp;&#39;');
  assert.equal(escapeHtml('a &amp; b'), 'a &amp;amp; b', 'escapes again, never trusts input');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(42), '42');
  assert.equal(escapeHtml('Popović · Šta'), 'Popović · Šta');
});

test('https URLs only', () => {
  assert.ok(isHttpsUrl('https://github.com/a/b'));
  assert.ok(!isHttpsUrl('http://github.com/a/b'));
  assert.ok(!isHttpsUrl('javascript:alert(1)'));
  assert.ok(!isHttpsUrl('https://user:pw@example.com/'));
  assert.ok(!isHttpsUrl('//example.com'));
  assert.ok(!isHttpsUrl(42));
});

test('release notes to plain text', () => {
  const md = '### New\n\n**Bold** and *italic* and `code`\n* item one\n- [a link](https://x.y)\n![img](https://x/y.png)\n<b>html</b> &amp; more\n\n\n\n**Full Changelog**: https://github.com/a/b/compare/v1...v2';
  assert.equal(markdownToPlain(md), 'New\n\nBold and italic and code\n- item one\n- a link\n\nhtml & more');
  const long = 'word '.repeat(600);
  const cut = markdownToPlain(long, 1500);
  assert.ok(cut.length <= 1500 && cut.endsWith('…'));
  assert.equal(markdownToPlain(''), '');
  assert.equal(markdownToPlain(null), '');
});

test('sizes and fingerprints', () => {
  assert.equal(humanSize(512), '512 B');
  assert.equal(humanSize(1536), '1.5 KB');
  assert.equal(humanSize(294914010), '281 MB');
  assert.equal(humanSize(4881079), '4.7 MB');
  const fp = 'ab'.repeat(32);
  assert.equal(normalizeFingerprint(fp), 'AB:'.repeat(31) + 'AB');
  assert.equal(normalizeFingerprint('AB:'.repeat(31) + 'AB'), 'AB:'.repeat(31) + 'AB');
  assert.equal(normalizeFingerprint('ab'.repeat(20)), null, 'SHA-1 length is rejected');
});
