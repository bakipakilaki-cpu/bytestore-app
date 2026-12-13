// Static pages: /app/<id>/ share pages, /get/ and /get/privacy.html.
// Self-contained: inline CSS and a little inline JS, no external scripts or fonts.
import { escapeHtml as esc, humanSize, isHttpsUrl, PLATFORMS } from './util.mjs';
import { qrSvg } from './qr.mjs';

export const PRIVACY_UPDATED = '2026-12-12';

const PLATFORM_NAMES = { windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android' };
const KIND_NAMES = {
  zip: 'ZIP',
  exe: 'Portable EXE',
  'exe-installer': 'Installer',
  msi: 'MSI',
  dmg: 'DMG',
  appimage: 'AppImage',
  'tar.gz': 'tar.gz',
  deb: 'DEB',
  apk: 'APK',
};
const ARCH_NAMES = {
  macos: { arm64: 'Apple Silicon', x64: 'Intel', universal: 'Apple Silicon + Intel' },
  windows: { x64: 'x64', arm64: 'ARM64' },
  linux: { x86_64: 'x86_64', aarch64: 'ARM64', x64: 'x86_64', arm64: 'ARM64' },
  android: {},
};

// UI text, English + Serbian (Latin).
const T = {
  open: ['Open in Bytestore', 'Otvori u Bytestore-u'],
  noStoreTitle: ['Bytestore did not open?', 'Bytestore se nije otvorio?'],
  noStoreText: ['Install Bytestore first. It installs this app and keeps it up to date.', 'Prvo instalirajte Bytestore. On instalira ovu aplikaciju i redovno je ažurira.'],
  getStore: ['Get Bytestore', 'Preuzmi Bytestore'],
  noStoreLink: ["Don't have Bytestore?", 'Nemate Bytestore?'],
  version: ['Version', 'Verzija'],
  updated: ['updated', 'ažurirano'],
  screenshots: ['Screenshots', 'Slike ekrana'],
  about: ['About', 'O aplikaciji'],
  whatsNew: ["What's new in", 'Šta je novo u verziji'],
  download: ['Download', 'Preuzimanje'],
  downloadNote: ['Direct files of the latest version. Bytestore does this for you and keeps the app updated.', 'Direktne datoteke najnovije verzije. Bytestore to radi umesto vas i ažurira aplikaciju.'],
  noFiles: ['No downloads yet.', 'Još nema datoteka za preuzimanje.'],
  yourSystem: ['Your system', 'Vaš sistem'],
  website: ['Website', 'Sajt'],
  source: ['Source code', 'Izvorni kod'],
  privacy: ['Privacy', 'Privatnost'],
  ios: ['Bytestore is not available for iPhone and iPad.', 'Bytestore nije dostupan za iPhone i iPad.'],
  getTitle: ['Get Bytestore', 'Preuzmi Bytestore'],
  tagline: ['Install apps and keep them up to date, all in one place. Free, no account, no ads.', 'Instalirajte aplikacije i držite ih ažurnim, sve na jednom mestu. Besplatno, bez naloga, bez reklama.'],
  downloadFor: ['Download for', 'Preuzmi za'],
  comingSoon: ['Coming soon', 'Uskoro'],
  comingSoonText: ['Bytestore is not released yet. Check back soon.', 'Bytestore još nije objavljen. Svratite uskoro.'],
  oneCommand: ['Install with one command', 'Instalacija jednom komandom'],
  macLinux: ['macOS and Linux (Terminal)', 'macOS i Linux (Terminal)'],
  winPs: ['Windows (PowerShell)', 'Windows (PowerShell)'],
  scriptNote: ['The script downloads Bytestore, checks its SHA-256 and installs it.', 'Skripta preuzima Bytestore, proverava SHA-256 i instalira ga.'],
  copy: ['Copy', 'Kopiraj'],
  androidText: ['Scan the code with your phone or tap the button. Allow installs from your browser when Android asks.', 'Skenirajte kod telefonom ili dodirnite dugme. Dozvolite instaliranje iz pregledača kada Android to zatraži.'],
  apkButton: ['Download APK', 'Preuzmi APK'],
  allFiles: ['All files', 'Sve datoteke'],
  file: ['File', 'Datoteka'],
  size: ['Size', 'Veličina'],
  release: ['Release on GitHub', 'Izdanje na GitHub-u'],
  apps: ['Apps', 'Aplikacije'],
};

function t(key) {
  const [en, sr] = T[key];
  return en === sr ? esc(en) : `<span data-l="en">${esc(en)}</span><span data-l="sr">${esc(sr)}</span>`;
}

/** {en, sr} -> bilingual spans (or just English when there is no Serbian). */
function tx(text, render = esc) {
  if (!text) return '';
  if (!text.sr || text.sr === text.en) return render(text.en);
  return `<span data-l="en">${render(text.en)}</span><span data-l="sr">${render(text.sr)}</span>`;
}

function paragraphs(s) {
  return String(s)
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

const CSS = `
:root{--bg:#0B0F19;--bg2:#0E1320;--card:#121826;--card2:#172238;--text:#E6EAF2;--text2:#B6C0D2;--muted:#8B97AD;--border:#1E2738;--border2:#263045;--accent:#38BDF8;--accent2:#7DD3FC;--on:#06202E;color-scheme:dark}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Ubuntu,"Helvetica Neue",Arial,sans-serif}
html:not(.lsr) [data-l=sr],html.lsr [data-l=en]{display:none!important}
a{color:var(--accent);text-decoration:none}
a:hover{color:var(--accent2)}
h1,h2,h3{line-height:1.25;margin:0 0 .4em}
h1{font-size:1.9rem}
h2{font-size:1.2rem}
h3{font-size:1rem}
p{margin:.4em 0 .8em}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:.86em}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;max-width:920px;margin:0 auto;padding:16px 20px}
.brand{display:flex;align-items:center;gap:10px;color:var(--text);font-weight:700;font-size:1.05rem}
.brand svg{display:block}
.wrap{max-width:920px;margin:0 auto;padding:4px 20px 40px}
.card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:20px;margin:16px 0}
.muted{color:var(--muted)}
.small{font-size:.88rem}
.hero{display:flex;gap:20px;align-items:center;margin:12px 0 8px}
.icon{width:104px;height:104px;border-radius:24px;flex:none;object-fit:cover;background:var(--card2);border:1px solid var(--border)}
.icon svg{display:block;width:100%;height:100%}
.tile{display:flex;align-items:center;justify-content:center;font-size:46px;font-weight:700;color:var(--on);background:linear-gradient(135deg,var(--accent),#0EA5E9)}
.dev{color:var(--text2);margin:0}
.sum{color:var(--text2);margin:.5em 0}
.meta{color:var(--muted);font-size:.9rem;margin:0}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px 18px;margin:20px 0 8px}
.btn{display:inline-flex;align-items:center;gap:10px;padding:11px 18px;border-radius:12px;background:var(--card2);color:var(--text);border:1px solid var(--border2);font-weight:600;cursor:pointer;font:inherit;font-weight:600;line-height:1.3}
.btn:hover{border-color:var(--accent);color:var(--text)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--on)}
.btn.primary:hover{background:var(--accent2);border-color:var(--accent2);color:var(--on)}
.btn.big{padding:14px 24px;font-size:1.08rem}
.btn small{font-weight:400;opacity:.8;white-space:nowrap}
.btn[aria-disabled=true]{opacity:.55;pointer-events:none}
.notice{border-color:var(--accent);background:#12233A}
.shots{display:flex;gap:12px;overflow-x:auto;padding:4px 0 10px;scroll-snap-type:x mandatory}
.shots img{height:220px;width:auto;border-radius:12px;border:1px solid var(--border);scroll-snap-align:start;background:var(--card2)}
.card ul{margin:0;padding-left:1.2em}
.card li{margin:.4em 0}
.links{display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:10px}
.notes{white-space:pre-line;color:var(--text2)}
.oslist{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.os{border:1px solid var(--border);border-radius:14px;padding:14px;background:var(--bg2)}
.os h3{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.os .btn{width:100%;justify-content:space-between;margin-top:8px}
.os.mine{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset;grid-column:1/-1}
.os.mine .btn.primary{font-size:1.12rem;padding:15px 22px}
.badge{display:none;font-size:.72rem;font-weight:700;color:var(--on);background:var(--accent);border-radius:999px;padding:2px 8px}
.os.mine .badge{display:inline-block}
.cmd{display:flex;gap:8px;align-items:stretch;margin:6px 0 14px}
.cmd code{flex:1;display:block;padding:12px 14px;border-radius:10px;background:var(--bg);border:1px solid var(--border);overflow-x:auto;white-space:nowrap;color:var(--accent2)}
.qr{display:flex;gap:20px;align-items:center;flex-wrap:wrap}
.qr svg{border-radius:12px;width:200px;height:200px;flex:none}
.qr>div{flex:1;min-width:220px}
table{width:100%;border-collapse:collapse;font-size:.9rem}
th,td{text-align:left;padding:9px 8px;border-top:1px solid var(--border);vertical-align:top}
th{color:var(--muted);font-weight:600;border-top:0}
td.hash{word-break:break-all;color:var(--text2);min-width:14em}
.tablewrap{overflow-x:auto}
footer{max-width:920px;margin:0 auto;padding:20px;color:var(--muted);font-size:.88rem;display:flex;flex-wrap:wrap;gap:8px 18px;border-top:1px solid var(--border)}
@media (max-width:560px){h1{font-size:1.5rem}.hero{align-items:flex-start}.icon{width:76px;height:76px;border-radius:18px}.tile{font-size:34px}.shots img{height:170px}.btn.big{width:100%;justify-content:center}}
`;

const logo = (px) => `<svg width="${px}" height="${px}" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#38BDF8"/><path d="M11 7.5h6a4.25 4.25 0 0 1 0 8.5h-6zM11 16h7a4.25 4.25 0 0 1 0 8.5h-7z" fill="none" stroke="#06202E" stroke-width="2.8" stroke-linejoin="round"/></svg>`;
const LOGO = logo(28);
const FAVICON = `data:image/svg+xml,${encodeURIComponent(LOGO.replace(' aria-hidden="true"', ' xmlns="http://www.w3.org/2000/svg"'))}`;

// Runs in <head>: picks Serbian for sr/hr/bs/sh/cnr before the page paints.
const LANG_JS = `(function(){var l=(navigator.language||'').toLowerCase().split('-')[0];if(['sr','hr','bs','sh','cnr'].indexOf(l)>-1){var h=document.documentElement;h.lang='sr';h.className+=' lsr'}})();`;

// Visitor's OS: highlights and moves its download group first.
const OS_JS = `function bsOS(){var d=navigator.userAgentData,p=((d&&d.platform)||navigator.platform||'').toLowerCase(),u=navigator.userAgent.toLowerCase();if(/android/.test(p+' '+u))return'android';if(/iphone|ipad|ipod/.test(u)||(/macintosh/.test(u)&&navigator.maxTouchPoints>1))return'ios';if(/win/.test(p)||/windows/.test(u))return'windows';if(/mac/.test(p)||/mac os x|macintosh/.test(u))return'macos';if(/linux|x11|cros/.test(p+' '+u))return'linux';return''}
function bsMark(os){var g=document.querySelectorAll('[data-os-group="'+os+'"]');for(var i=0;i<g.length;i++){g[i].classList.add('mine');g[i].parentNode.insertBefore(g[i],g[i].parentNode.firstChild)}if(os==='ios'){var n=document.getElementById('ios');if(n)n.hidden=false}}`;

function layout({ title, description, canonical, image, body, script = '', lang = 'en' }) {
  const metas = [
    `<meta name="description" content="${esc(description)}">`,
    canonical ? `<link rel="canonical" href="${esc(canonical)}">` : '',
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Bytestore">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    canonical ? `<meta property="og:url" content="${esc(canonical)}">` : '',
    image ? `<meta property="og:image" content="${esc(image)}">` : '',
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    image ? `<meta name="twitter:image" content="${esc(image)}">` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="theme-color" content="#0B0F19">
<title>${esc(title)}</title>
${metas}
<link rel="icon" href="${esc(FAVICON)}">
<style>${CSS}</style>
<script>${LANG_JS}</script>
</head>
<body>
<header class="top"><a class="brand" href="/get/">${LOGO}Bytestore</a></header>
<main class="wrap">
${body}
</main>
<footer><span>Bytestore · <a href="https://popovicbranko.com/">popovicbranko.com</a></span><a href="/get/">${t('getStore')}</a><a href="/get/privacy.html">${t('privacy')}</a></footer>
${script ? `<script>${script}</script>` : ''}
</body>
</html>
`;
}

function fileLabel(platform, f) {
  const parts = [KIND_NAMES[f.kind] ?? f.kind];
  const arch = f.arch && (ARCH_NAMES[platform][f.arch] ?? f.arch);
  if (arch) parts.push(arch);
  return parts.join(' · ');
}

/** Image usable for og:image (social sites do not show SVG). */
function ogImage(app) {
  const ok = (u) => isHttpsUrl(u) && !/\.svg(\?|$)/i.test(u);
  if (ok(app.icon)) return app.icon;
  return (app.screenshots ?? []).find(ok) ?? '';
}

function iconHtml(app) {
  if (app.icon) return `<img class="icon" src="${esc(app.icon)}" alt="" width="104" height="104">`;
  const letter = [...(app.name.en || '?').trim()][0]?.toUpperCase() ?? '?';
  return `<div class="icon tile" aria-hidden="true">${esc(letter)}</div>`;
}

/** Share page for one app. latest = internal version object (files keep their asset names). */
export function sharePage(app, latest, { site }) {
  const url = `${site}/app/${app.id}/`;
  const summary = app.summary?.en ?? '';
  const files = latest?.files ?? {};
  const groups = PLATFORMS.filter((p) => files[p]?.length).map((p) => {
    const buttons = files[p]
      .map((f) => `<a class="btn" href="${esc(f.url)}" title="${esc(f.name)} · SHA-256 ${esc(f.sha256)}"><span>${esc(fileLabel(p, f))}</span><small>${esc(humanSize(f.size))}</small></a>`)
      .join('');
    return `<div class="os" data-os-group="${p}"><h3>${PLATFORM_NAMES[p]} <span class="badge">${t('yourSystem')}</span></h3>${buttons}</div>`;
  });
  const links = [];
  if (app.links?.website) links.push(`<a href="${esc(app.links.website)}" rel="noopener">${t('website')}</a>`);
  if (app.links?.source) links.push(`<a href="${esc(app.links.source)}" rel="noopener">${t('source')}</a>`);
  if (app.links?.privacy) links.push(`<a href="${esc(app.links.privacy)}" rel="noopener">${t('privacy')}</a>`);
  const v = app.versions?.[0];
  const notes = v?.notes;

  const body = `
<section class="hero">
${iconHtml(app)}
<div>
<h1>${tx(app.name)}</h1>
<p class="dev">${esc(app.developer)}</p>
${app.summary ? `<p class="sum">${tx(app.summary)}</p>` : ''}
${v ? `<p class="meta">${t('version')} ${esc(v.version)} · ${t('updated')} ${esc(v.date)}</p>` : ''}
</div>
</section>
<div class="actions">
<a id="open" class="btn primary big" href="bytestore://app/${esc(app.id)}">${t('open')}</a>
<span class="small muted">${t('noStoreLink')} <a href="/get/">${t('getStore')}</a></span>
</div>
<p id="ios" class="muted" hidden>${t('ios')}</p>
<section id="nostore" class="card notice" hidden>
<h2>${t('noStoreTitle')}</h2>
<p>${t('noStoreText')}</p>
<a class="btn primary" href="/get/">${t('getStore')}</a>
</section>
${app.screenshots?.length ? `<section aria-label="Screenshots"><div class="shots">${app.screenshots.map((s) => `<img src="${esc(s)}" alt="" loading="lazy">`).join('')}</div></section>` : ''}
${
  app.description || links.length
    ? `<section class="card"><h2>${t('about')}</h2>${app.description ? tx(app.description, paragraphs) : ''}${links.length ? `<div class="links">${links.join('')}</div>` : ''}</section>`
    : ''
}
${notes ? `<section class="card"><h2>${t('whatsNew')} ${esc(v.version)}</h2><div class="notes">${tx(notes)}</div></section>` : ''}
<section class="card" id="downloads">
<h2>${t('download')}</h2>
${groups.length ? `<p class="muted small">${t('downloadNote')}</p><div class="oslist">${groups.join('')}</div>` : `<p class="muted">${t('noFiles')}</p>`}
</section>`;

  const script = `${OS_JS}
(function(){bsMark(bsOS());var b=document.getElementById('open'),c=document.getElementById('nostore');if(!b||!c)return;
b.addEventListener('click',function(){var gone=false;function off(){gone=true}
window.addEventListener('blur',off);document.addEventListener('visibilitychange',function(){if(document.hidden)gone=true});
setTimeout(function(){window.removeEventListener('blur',off);if(!gone&&!document.hidden){c.hidden=false;c.scrollIntoView({behavior:'smooth',block:'center'})}},1500)})})();`;

  return layout({
    title: `${app.name.en} · Bytestore`,
    description: summary || `${app.name.en} on Bytestore`,
    canonical: url,
    image: ogImage(app),
    body,
    script,
  });
}

/** The file the big button offers per platform. */
const PREFERRED = {
  windows: ['exe-installer', 'msi', 'zip', 'exe'],
  macos: ['dmg', 'zip'],
  linux: ['appimage', 'deb', 'tar.gz', 'zip'],
  android: ['apk'],
};
export function preferredFile(platform, files) {
  const list = files?.[platform] ?? [];
  for (const k of PREFERRED[platform]) {
    const f = list.find((x) => x.kind === k);
    if (f) return f;
  }
  return list[0] ?? null;
}

/** /get/ : download page of the store. latest = internal version object or null. */
export function getPage(storeCfg, latest, { site, installSh, installPs1 }) {
  const files = latest?.files ?? {};
  const has = PLATFORMS.filter((p) => files[p]?.length);
  const big = has.map((p) => {
    const f = preferredFile(p, files);
    return `<div class="os" data-os-group="${p}"><h3>${PLATFORM_NAMES[p]} <span class="badge">${t('yourSystem')}</span></h3><a class="btn primary" href="${esc(f.url)}"><span>${t('downloadFor')} ${PLATFORM_NAMES[p]}</span><small>${esc(humanSize(f.size))}</small></a><p class="small muted" style="margin:.6em 0 0">${esc(f.name)}</p></div>`;
  });
  const apk = preferredFile('android', files);
  const rows = [];
  for (const p of has) {
    for (const f of files[p]) {
      rows.push(`<tr><td><a href="${esc(f.url)}">${esc(f.name)}</a><br><span class="muted small">${PLATFORM_NAMES[p]} · ${esc(fileLabel(p, f))}</span></td><td>${esc(humanSize(f.size))}</td><td class="hash mono">${esc(f.sha256)}</td></tr>`);
    }
  }
  const discord = isHttpsUrl(storeCfg.discord) ? storeCfg.discord : '';
  const releaseUrl = latest ? `https://github.com/${storeCfg.repo}/releases/tag/${encodeURIComponent(latest.tag)}` : '';
  const cmd = (id, text) =>
    `<div class="cmd"><code id="${id}">${esc(text)}</code><button class="btn" type="button" data-copy="${id}">${t('copy')}</button></div>`;

  const body = `
<section class="hero">
<span class="icon" style="border:0;background:none;display:block">${logo(104)}</span>
<div>
<h1>${t('getTitle')}</h1>
<p class="sum">${t('tagline')}</p>
${latest ? `<p class="meta">${t('version')} ${esc(latest.version)} · ${esc(latest.date)}</p>` : ''}
</div>
</section>
<p id="ios" class="muted" hidden>${t('ios')}</p>
${
  latest
    ? `<div class="oslist" style="margin-top:20px">${big.join('')}</div>`
    : `<section class="card notice"><h2>${t('comingSoon')}</h2><p>${t('comingSoonText')}</p><span class="btn big" aria-disabled="true">${t('comingSoon')}</span></section>`
}
${
  latest && (files.macos || files.linux || files.windows)
    ? `<section class="card"><h2>${t('oneCommand')}</h2>
${files.macos || files.linux ? `<h3>${t('macLinux')}</h3>${cmd('cmd-sh', `curl -fsSL ${installSh} | sh`)}` : ''}
${files.windows ? `<h3>${t('winPs')}</h3>${cmd('cmd-ps', `irm ${installPs1} | iex`)}` : ''}
<p class="small muted">${t('scriptNote')}</p></section>`
    : ''
}
${
  apk
    ? `<section class="card" id="android"><h2>Android</h2><div class="qr">${qrSvg(apk.url, { title: 'QR code: Bytestore APK' })}<div><p>${t('androidText')}</p><a class="btn primary" href="${esc(apk.url)}">${t('apkButton')} <small>${esc(humanSize(apk.size))}</small></a></div></div></section>`
    : ''
}
${
  rows.length
    ? `<section class="card" id="files"><h2>${t('allFiles')}</h2><div class="tablewrap"><table><thead><tr><th>${t('file')}</th><th>${t('size')}</th><th>SHA-256</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></section>`
    : ''
}
<div class="links">
<a href="/get/privacy.html">${t('privacy')}</a>
${discord ? `<a href="${esc(discord)}" rel="noopener">Discord</a>` : ''}
${releaseUrl ? `<a href="${esc(releaseUrl)}" rel="noopener">${t('release')}</a>` : ''}
</div>`;

  const script = `${OS_JS}
(function(){bsMark(bsOS());var b=document.querySelectorAll('[data-copy]');for(var i=0;i<b.length;i++){b[i].addEventListener('click',function(){var btn=this,el=document.getElementById(btn.getAttribute('data-copy')),txt=el.textContent;function done(){btn.classList.add('primary');setTimeout(function(){btn.classList.remove('primary')},1200)}
function fallback(){sel(el);try{if(document.execCommand('copy'))done()}catch(e){}}
if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(txt).then(done,fallback)}else{fallback()}})}
function sel(el){var r=document.createRange();r.selectNodeContents(el);var s=window.getSelection();s.removeAllRanges();s.addRange(r)}})();`;

  return layout({
    title: 'Get Bytestore',
    description: 'Download Bytestore for Windows, macOS, Linux and Android. Install apps and keep them up to date. Free, no account, no ads.',
    canonical: `${site}/get/`,
    image: isHttpsUrl(storeCfg.icon) && !/\.svg(\?|$)/i.test(storeCfg.icon) ? storeCfg.icon : '',
    body,
    script,
  });
}

/** /get/privacy.html : short plain policy, English and Serbian. */
export function privacyPage({ site }) {
  const body = `
<h1>Bytestore privacy policy</h1>
<p class="muted small">Last updated ${PRIVACY_UPDATED} · <a href="#sr">Srpski</a></p>
<section class="card" lang="en">
<ul>
<li><strong>No accounts.</strong> You do not sign in to use Bytestore.</li>
<li><strong>No telemetry, no analytics, no ads.</strong> Bytestore does not track you and does not send reports about you or your device.</li>
<li><strong>Who Bytestore talks to:</strong> popovicbranko.com, for the app catalog and app pages, and GitHub (github.com and its download servers), to download apps and Bytestore updates. Pictures in the catalog (app icons and screenshots) load from the address the app's developer gave, which can be the developer's own website. Like any website, these servers see your IP address and which files you ask for.</li>
<li><strong>Everything else stays on your device:</strong> your installed apps, settings and downloads.</li>
<li>Apps you install with Bytestore are separate programs with their own rules. Check each app's page.</li>
<li><strong>Contact:</strong> through <a href="${esc(site)}/">popovicbranko.com</a>.</li>
</ul>
</section>
<h2 id="sr">Politika privatnosti (srpski)</h2>
<section class="card" lang="sr">
<ul>
<li><strong>Bez naloga.</strong> Za Bytestore ne morate da se prijavljujete.</li>
<li><strong>Bez telemetrije, analitike i reklama.</strong> Bytestore vas ne prati i ne šalje izveštaje o vama ni o vašem uređaju.</li>
<li><strong>S kim Bytestore komunicira:</strong> sa popovicbranko.com, zbog kataloga aplikacija i stranica aplikacija, i sa GitHub-om (github.com i njegovi serveri za preuzimanje), zbog preuzimanja aplikacija i ažuriranja Bytestore-a. Slike u katalogu (ikone i slike ekrana) učitavaju se sa adrese koju je dao autor aplikacije, što može biti i njegov sajt. Kao i svaki sajt, ovi serveri vide vašu IP adresu i koje datoteke tražite.</li>
<li><strong>Sve ostalo ostaje na vašem uređaju:</strong> instalirane aplikacije, podešavanja i preuzete datoteke.</li>
<li>Aplikacije koje instalirate preko Bytestore-a su posebni programi sa svojim pravilima. Pogledajte stranicu svake aplikacije.</li>
<li><strong>Kontakt:</strong> preko sajta <a href="${esc(site)}/">popovicbranko.com</a>.</li>
</ul>
</section>`;
  return layout({
    title: 'Bytestore privacy policy',
    description: 'Bytestore has no accounts, no telemetry and no ads. What it connects to and what stays on your device.',
    canonical: `${site}/get/privacy.html`,
    image: '',
    body,
  });
}
