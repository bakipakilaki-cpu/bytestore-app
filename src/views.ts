// The screens: home, categories, search, app page, library, updates, downloads, settings.
import { api, type App, type Job, type EmuDevice } from "./api";
import { t, tx } from "./i18n";
import { h, icon, appIcon, fmtSize, fmtSpeed, fmtDuration, fmtDate, toast, dialog, popMenu } from "./ui";
import {
  S, snap, go, appById, cmpVer, jobFor, status, updatesList, isGame,
  install, repair, uninstall, launch, openUrl, updateAll, report,
  emuJob, emuSupported, hasAndroid, shownApps,
} from "./store";

export interface Route { name: string; arg: string; q: string }

// ---------- pieces ----------

function btn(label: string, kind: string, run: (() => void) | null, extra: Record<string, unknown> = {}) {
  return h("button", { class: `btn ${kind}`, disabled: !run, on: run ? { click: (e: Event) => { e.stopPropagation(); run(); } } : undefined, ...extra }, label);
}

function iconBtn(name: string, label: string, run: (e: MouseEvent) => void, extra: Record<string, unknown> = {}) {
  return h("button", { class: "icon-btn", "aria-label": label, title: label, on: { click: (e: MouseEvent) => { e.stopPropagation(); run(e); } }, ...extra }, icon(name));
}

export function jobText(j: Job, short = false): string {
  switch (j.state) {
    case "queued":
    case "waiting": return t("queued");
    case "paused": return t("paused");
    case "failed": return j.error ? `${t("failed")}: ${j.error}` : t("failed");
    case "verifying": return t("verifying");
    case "installing": return t("installing");
    case "done": return t("done");
    default: {
      if (!j.total) return fmtSize(j.done);
      const pct = Math.floor((j.done / j.total) * 100);
      if (short) return j.speed > 0 ? `${pct}% · ${fmtSpeed(j.speed)}` : `${pct}%`;
      const parts = [`${pct}%`, `${fmtSize(j.done)} / ${fmtSize(j.total)}`];
      if (j.speed > 0) {
        parts.push(fmtSpeed(j.speed));
        parts.push(t("eta", { t: fmtDuration((j.total - j.done) / j.speed) }));
      }
      return parts.join(" · ");
    }
  }
}

export function jobPct(j: Job): number | null {
  if (j.state === "downloading" && j.total > 0) return Math.min(100, (j.done / j.total) * 100);
  if (j.state === "done") return 100;
  if (j.state === "paused" && j.total > 0) return (j.done / j.total) * 100;
  return null; // not known: show a moving bar
}

function progress(j: Job) {
  const pct = jobPct(j);
  const bar = h("div", { class: "bar", style: pct === null ? undefined : { width: `${pct}%` } });
  return h(
    "div",
    {
      class: `progress${pct === null && j.state !== "failed" ? " busy" : ""}${j.state === "failed" ? " failed" : ""}`,
      role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100",
      "aria-valuenow": pct === null ? undefined : String(Math.round(pct)),
      "aria-label": jobText(j),
    },
    bar,
  );
}

function jobControls(j: Job) {
  const out: HTMLElement[] = [];
  if (j.state === "paused") out.push(iconBtn("play", t("resume"), () => api.resume(j.id).catch(report)));
  else if (j.state === "failed") out.push(iconBtn("refresh", t("retry"), () => api.resume(j.id).catch(report)));
  else if (j.state === "downloading" || j.state === "queued" || j.state === "waiting") out.push(iconBtn("pause", t("pause"), () => api.pause(j.id).catch(report)));
  if (j.state !== "installing" && j.state !== "verifying" && j.state !== "done") out.push(iconBtn("close", t("cancel"), () => api.cancel(j.id).catch(report)));
  return out;
}

function jobBox(j: Job, compact: boolean) {
  return h(
    "div",
    { class: `job${compact ? " compact" : ""}`, "data-job": String(j.id), "data-state": j.state },
    h("div", { class: "job-line" }, progress(j), h("div", { class: "job-ctl" }, jobControls(j))),
    h("div", { class: "ptext", "aria-hidden": "true" }, jobText(j, compact)),
  );
}

/// The main button(s) of an app: Install, Update, Open, the job progress…
export function actions(app: App, big = false) {
  const st = status(app);
  const box = h("div", { class: `actions${big ? " big" : ""}` });
  const openLabel = isGame(app) ? t("play") : t("open");
  switch (st.kind) {
    case "job": box.append(jobBox(st.job, !big)); break;
    case "running": box.append(btn(t("runningNow"), "primary", null)); break;
    case "repair": box.append(btn(t("repair"), "primary", () => repair(app))); break;
    case "update":
      box.append(btn(t("update"), "primary", () => install(app)));
      if (big) box.append(btn(openLabel, "ghost", () => launch(app)));
      break;
    case "open": box.append(btn(openLabel, "primary", () => launch(app))); break;
    case "install":
      box.append(btn(t("install"), "primary", () => install(app), { "aria-label": `${t("install")} ${tx(app.name)}` }));
      if (big && st.size) box.append(h("span", { class: "muted small" }, fmtSize(st.size)));
      break;
    case "web": box.append(btn(t("openWeb"), "ghost", () => openUrl(st.url))); break;
    case "emu": {
      const ej = emuJob(app.id);
      if (ej) box.append(jobBox(ej, !big));
      else if (big) box.append(h("span", { class: "muted small" }, t("emuOnly")));
      else box.append(btn(t("emuInstall"), "ghost", () => emuQuick(app)));
      break;
    }
    case "none": box.append(h("span", { class: "muted small" }, big ? t("notForThis", { list: platformsOf(app) }) : t("notAvailable"))); break;
  }
  return box;
}

const OS_NAMES: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux", android: "Android" };

/** "Windows, macOS": the systems an app has builds for. */
function platformsOf(app: App): string {
  const keys = new Set(app.versions.flatMap((v) => Object.keys(v.files)));
  return ["windows", "macos", "linux", "android"].filter((k) => keys.has(k)).map((k) => OS_NAMES[k]).join(", ") || "—";
}

// ---------- Android emulator (desktop) ----------

let emuAsked = 0;
/** Looks for emulators; on its own at most every 20 s, at once when asked. */
function emuLook(scan = false) {
  if (!scan && Date.now() - emuAsked < 20000) return;
  emuAsked = Date.now();
  api.emuRefresh(scan).catch(report);
}

function emuLatest(app: App): string | undefined {
  const beta = snap().settings.includeBeta;
  return app.versions.find((v) => v.files.android && (beta || !v.channel || v.channel === "stable"))?.version;
}

/** Card button: straight to the only running emulator, else to the app page. */
function emuQuick(app: App) {
  const e = snap().emulator;
  const ready = e.devices.filter((d) => d.state === "ready");
  if (ready.length === 1 && !e.apps[ready[0].serial]?.[app.id]) {
    api.emuInstall(app.id, ready[0].serial).then(() => toast(t("startedDownload"), "info")).catch(report);
    return;
  }
  if (!e.checked) emuLook();
  go(`#/app/${app.id}`);
  setTimeout(() => document.getElementById("emu")?.scrollIntoView({ block: "start" }), 60);
}

function emuStateText(d: EmuDevice): string {
  return { booting: t("emuBooting"), offline: t("emuOffline"), unauthorized: t("emuUnauthorized") }[d.state as string] || "";
}

/** Found tools, virtual phones to start, and the "Find emulators" button. */
function emuTools(): HTMLElement {
  const e = snap().emulator;
  const out = h("div", { class: "emu-tools" });
  if (!e.checked || (e.busy && !e.adb)) {
    out.append(h("p", { class: "muted", role: "status" }, t("emuLooking")));
    return out;
  }
  if (!e.adb) {
    out.append(h("p", null, t("emuNone")), h("div", { class: "row wrap" },
      btn(t("emuGetStudio"), "primary", () => openUrl("https://developer.android.com/studio")),
      btn(t("emuFind"), "ghost", () => emuLook(true))));
    return out;
  }
  const ready = e.devices.some((d) => d.state === "ready");
  if (!ready) {
    if (e.starting) out.append(h("p", { class: "muted", role: "status" }, t("emuStarting", { name: e.starting.replace(/_/g, " ") })));
    else out.append(h("p", { class: "muted" }, e.avds.length ? t("emuPickStart") : t("emuNoDevice")));
  }
  out.append(h("div", { class: "row wrap" },
    !ready && !e.starting ? e.avds.map((a) => btn(t("emuStart", { name: a.replace(/_/g, " ") }), "primary", () => api.emuStart(a).catch(report))) : null,
    btn(e.busy ? t("emuLooking") : t("emuFind"), "ghost", e.busy ? null : () => emuLook(true)),
  ));
  return out;
}

function emuSection(app: App): HTMLElement {
  const e = snap().emulator;
  if (!e.checked && !e.busy) emuLook();
  const latest = emuLatest(app);
  const list = h("ul", { class: "rows emu-list" }, e.devices.map((d) => {
    const have = e.apps[d.serial]?.[app.id];
    const job = jobFor(app.id, d.serial);
    const ctl = h("div", { class: "actions" });
    if (d.state !== "ready") ctl.append(h("span", { class: "muted small" }, emuStateText(d)));
    else if (job) ctl.append(jobBox(job, true));
    else if (have) {
      if (latest && cmpVer(latest, have.version) > 0) ctl.append(btn(t("update"), "primary", () => api.emuInstall(app.id, d.serial).catch(report)));
      ctl.append(btn(isGame(app) ? t("play") : t("open"), latest && cmpVer(latest, have.version) > 0 ? "ghost" : "primary", () => api.emuLaunch(app.id, d.serial).catch(report)));
      if (have.ours) ctl.append(iconBtn("trash", t("uninstall"), () => api.emuUninstall(app.id, d.serial).then(() => toast(t("removed"), "ok")).catch(report)));
    } else ctl.append(btn(t("install"), "primary", () => api.emuInstall(app.id, d.serial).catch(report)));
    const line = [d.emulator ? t("emuKind") : t("emuPhone"), d.sdk ? `Android API ${d.sdk}` : "", have ? `${t("installed")} ${have.version}` : d.state === "ready" ? t("emuNotInstalled") : ""].filter(Boolean).join(" · ");
    return h("li", { class: "row-item" }, h("div", { class: "grow" }, h("strong", null, d.name), h("div", { class: "muted small" }, line)), ctl);
  }));
  return h("section", { class: "block", id: "emu" },
    h("div", { class: "block-head" }, h("h2", null, t("emuTitle"))),
    h("p", { class: "muted small" }, t("emuIntro")),
    e.devices.length ? list : null,
    emuTools());
}

function card(app: App) {
  const rec = snap().records[app.id];
  return h(
    "div",
    { class: "card" },
    h(
      "a",
      { class: "card-main", href: `#/app/${app.id}` },
      appIcon(app, 56),
      h(
        "div",
        { class: "card-text" },
        h("div", { class: "card-title" }, tx(app.name)),
        h("div", { class: "card-sub" }, tx(app.summary) || app.developer),
        rec ? h("div", { class: "card-meta" }, icon("check"), rec.kind === "external" ? t("foundOnDevice") : `${t("installed")} · ${rec.version || t("unknownVersion")}`)
          : emuHas(app) ? h("div", { class: "card-meta" }, icon("check"), t("emuOn", { v: emuHas(app)! })) : null,
      ),
    ),
    actions(app),
  );
}

/** Version on any emulator, if the app is on one. */
function emuHas(app: App): string | null {
  for (const m of Object.values(snap().emulator?.apps || {})) if (m[app.id]) return m[app.id].version;
  return null;
}

function grid(apps: App[]) {
  if (!apps.length) return h("p", { class: "empty" }, t("noResults"));
  return h("div", { class: "grid" }, apps.map(card));
}

function section(title: string, body: Node, extra?: Node | null) {
  return h("section", { class: "block" }, h("div", { class: "block-head" }, h("h2", null, title), extra ?? null), body);
}

function catName(id: string) {
  const c = snap().catalog.categories.find((x) => x.id === id);
  return c ? tx(c.name) : id;
}

function chips() {
  const shown = shownApps();
  const cats = snap().catalog.categories.filter((c) => shown.some((a) => a.categories.includes(c.id)));
  if (!cats.length) return null;
  return h(
    "nav",
    { class: "chips", "aria-label": t("categories") },
    cats.map((c) => h("a", { class: "chip", href: `#/category/${c.id}` }, c.icon && c.icon.length <= 4 ? `${c.icon} ` : "", tx(c.name))),
  );
}

function banner(app: App) {
  const shot = app.screenshots[0];
  return h(
    "article",
    { class: "banner" },
    shot ? h("img", { class: "banner-bg", src: shot, alt: "", loading: "lazy", decoding: "async" }) : null,
    h("div", { class: "banner-shade" }),
    h(
      "div",
      { class: "banner-body" },
      appIcon(app, 64),
      h("div", { class: "banner-text" }, h("h3", null, h("a", { href: `#/app/${app.id}`, class: "stretch" }, tx(app.name))), h("p", null, tx(app.summary))),
      actions(app),
    ),
  );
}

function title(text: string, sub?: string | null) {
  return h("div", { class: "page-head" }, h("h1", { tabindex: "-1" }, text), sub ? h("p", { class: "muted" }, sub) : null);
}

function discordUrl(): string | null {
  return snap().catalog.store?.discord || null;
}

export function discordCard() {
  const url = discordUrl();
  if (!url) return null;
  return h(
    "button",
    { class: "discord-card", on: { click: () => openUrl(url) } },
    icon("discord"),
    h("span", null, h("strong", null, t("discord")), h("span", { class: "small" }, t("discordHint"))),
  );
}

// ---------- self-update ----------

export function storeUpdateCard(always: boolean) {
  const u = snap().storeUpdate;
  const show = ["available", "waiting", "downloading", "ready"].includes(u.state);
  if (!show && !always) return null;
  const box = h("div", { class: "store-update", role: "status" });
  switch (u.state) {
    case "available":
      box.append(h("strong", null, t("storeReady", { v: u.version || "" })), btn(t("updateRestart"), "primary", () => api.applyStoreUpdate().catch(report)));
      break;
    case "waiting":
      box.append(h("strong", null, t("storeReady", { v: u.version || "" })), h("span", { class: "small muted" }, t("waitingDownloads")));
      break;
    case "downloading": {
      const pct = u.total ? (u.done / u.total) * 100 : null;
      box.append(
        h("span", null, t("storeDownloading")),
        h("div", { class: `progress${pct === null ? " busy" : ""}`, role: "progressbar", "aria-valuenow": pct === null ? undefined : String(Math.round(pct)) }, h("div", { class: "bar", style: pct === null ? undefined : { width: `${pct}%` } })),
      );
      break;
    }
    case "ready": box.append(h("span", null, t("restarting"))); break;
    case "checking": box.append(h("span", null, t("checking"))); break;
    case "latest": box.append(h("span", null, t("upToDate"))); break;
    case "error": box.append(h("span", null, u.error || t("updateError"))); break;
    default: box.append(h("span", { class: "muted" }, `Bytestore ${snap().appVersion}`));
  }
  if (always && !["available", "waiting", "downloading", "ready", "checking"].includes(u.state))
    box.append(btn(t("checkUpdates"), "ghost", () => api.checkStoreUpdate().catch(report)));
  return box;
}

// ---------- home ----------

function home() {
  const cat = snap().catalog;
  // Only apps that work here: the rest is not shown at all.
  const c = { ...cat, apps: shownApps() };
  if (!c.apps.length)
    return h("div", null, title(t("home")), h("div", { class: "empty" }, h("p", null, cat.apps.length ? t("emptyHere") : t("emptyCatalog")), btn(t("refresh"), "primary", () => api.refresh().catch(report))));
  const featured = c.featured.map(appById).filter((a): a is App => !!a && c.apps.includes(a));
  const out = h("div", null, h("h1", { class: "sr-only", tabindex: "-1" }, t("home")));
  if (featured.length) out.append(h("div", { class: "banners", role: "list", "aria-label": t("featured") }, featured.map((a) => { const b = banner(a); b.setAttribute("role", "listitem"); return b; })));
  const ch = chips();
  if (ch) out.append(ch);
  const byDate = (k: "added" | "updated") => [...c.apps].filter((a) => a[k]).sort((a, b) => (b[k]! > a[k]! ? 1 : -1)).slice(0, 6);
  if (c.apps.length > 8) {
    out.append(section(t("newApps"), grid(byDate("added"))));
    out.append(section(t("updatedApps"), grid(byDate("updated"))));
  }
  out.append(section(t("allApps"), grid([...c.apps].sort((a, b) => tx(a.name).localeCompare(tx(b.name))))));
  const d = discordCard();
  if (d) out.append(h("div", { class: "home-discord" }, d));
  return out;
}

function categories() {
  const c = { ...snap().catalog, apps: shownApps() };
  return h(
    "div",
    null,
    title(t("categories")),
    h(
      "div",
      { class: "cat-list" },
      c.categories.filter((cat) => c.apps.some((a) => a.categories.includes(cat.id))).map((cat) => {
        const n = c.apps.filter((a) => a.categories.includes(cat.id)).length;
        return h("a", { class: "cat-row", href: `#/category/${cat.id}` }, h("span", { class: "cat-ico", "aria-hidden": "true" }, cat.icon && cat.icon.length <= 4 ? cat.icon : icon("grid")), h("span", { class: "grow" }, tx(cat.name)), h("span", { class: "muted small" }, t("appsCount", { n })), icon("chevron"));
      }),
    ),
  );
}

function category(r: Route) {
  const apps = shownApps().filter((a) => a.categories.includes(r.arg));
  return h("div", null, title(catName(r.arg), t("appsCount", { n: apps.length })), grid(apps));
}

// ---------- search ----------

export function fold(s: string) {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "dj").replace(/[^a-z0-9]+/g, " ").trim();
}

export function searchApps(apps: App[], q: string): App[] {
  const words = fold(q).split(" ").filter(Boolean);
  if (!words.length) return [];
  const scored: [number, App][] = [];
  for (const a of apps) {
    const name = fold(Object.values(a.name).join(" ") + " " + a.id);
    const rest = fold([Object.values(a.summary).join(" "), Object.values(a.description).join(" "), a.developer, a.categories.map(catName).join(" ")].join(" "));
    let score = 0;
    let all = true;
    for (const w of words) {
      const d = w.replace(/dj/g, "d");
      if (name.startsWith(w) || name.includes(" " + w)) score += 10;
      else if (name.includes(w) || name.replace(/dj/g, "d").includes(d)) score += 6;
      else if (rest.includes(w) || rest.replace(/dj/g, "d").includes(d)) score += 2;
      else all = false;
    }
    if (all) scored.push([score, a]);
  }
  return scored.sort((x, y) => y[0] - x[0] || tx(x[1].name).localeCompare(tx(y[1].name))).map((x) => x[1]);
}

function search(r: Route) {
  if (!r.q.trim()) return h("div", null, title(t("search")), h("p", { class: "muted" }, t("keyboardHint")), chips());
  const res = searchApps(shownApps(), r.q);
  return h("div", null, title(`${t("search")}: ${r.q}`), h("p", { class: "sr-only", role: "status" }, t("appsCount", { n: res.length })), grid(res));
}

// ---------- app page ----------

function lightbox(app: App, i: number) {
  const urls = app.screenshots;
  const img = h("img", { class: "lb-img" }) as HTMLImageElement;
  const show = (n: number) => {
    i = (n + urls.length) % urls.length;
    img.src = urls[i];
    img.alt = `${tx(app.name)} – ${t("screenshots")} ${i + 1}/${urls.length}`;
  };
  show(i);
  const body = h(
    "div",
    { class: "lightbox", on: { keydown: (e: KeyboardEvent) => { if (e.key === "ArrowLeft") show(i - 1); if (e.key === "ArrowRight") show(i + 1); } } },
    urls.length > 1 ? iconBtn("back", t("prev"), () => show(i - 1)) : null,
    img,
    urls.length > 1 ? iconBtn("chevron", t("next"), () => show(i + 1)) : null,
  );
  dialog(tx(app.name), body);
  document.getElementById("dialog-layer")?.classList.add("wide");
}

async function share(app: App) {
  try {
    if (snap().device.os === "android" && (await api.shareNative(app.id))) return;
    const url = await api.shareUrl(app.id);
    const qr = await api.qrSvg(url).catch(() => "");
    const input = h("input", { class: "input", readonly: true, value: url, "aria-label": t("copyLink"), on: { focus: (e: FocusEvent) => (e.target as HTMLInputElement).select() } });
    const copy = async () => {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(url);
      toast(t("linkCopied"), "ok");
    };
    dialog(
      t("share"),
      h(
        "div",
        { class: "share" },
        h("div", { class: "row" }, input, btn(t("copyLink"), "primary", () => void copy().catch(report))),
        // The QR code SVG is made by Bytestore itself from the link.
        qr ? h("figure", { class: "qr" }, h("div", { class: "qr-svg", html: qr, role: "img", "aria-label": t("qrTitle") }), h("figcaption", { class: "muted small" }, t("qrTitle"))) : null,
      ),
    );
  } catch (e) {
    report(e);
  }
}

function moreMenu(app: App, anchor: HTMLElement) {
  const s = snap();
  const rec = s.records[app.id];
  const desktop = s.device.os !== "android";
  const folderKind = rec && ["folder", "appimage"].includes(rec.kind);
  popMenu(anchor, [
    (s.avail[app.id]?.versions.length ?? 0) > 1 ? { label: t("versions"), icon: "updates", run: () => document.getElementById("versions")?.scrollIntoView({ behavior: "smooth" }) } : null,
    rec && rec.kind !== "external" && s.avail[app.id]?.versions.length ? { label: t("repair"), icon: "wrench", run: () => repair(app) } : null,
    rec && desktop && rec.dir ? { label: t("openFolder"), icon: "folder", run: () => api.openFolder(app.id).catch(report) } : null,
    rec && desktop && folderKind ? { label: t("desktopShortcut"), checked: !!rec.desktopShortcut, run: () => api.setShortcut(app.id, "desktop", !rec.desktopShortcut).catch(report) } : null,
    rec && desktop && folderKind && s.device.os !== "macos" ? { label: t("menuShortcut"), checked: !!rec.menuShortcut, run: () => api.setShortcut(app.id, "menu", !rec.menuShortcut).catch(report) } : null,
    rec && rec.kind !== "external" ? { label: `${t("autoUpdateApp")}: ${t("followGlobal")}`, checked: rec.autoUpdate == null, run: () => api.setAppPrefs(app.id, { autoUpdate: "global" }).catch(report) } : null,
    rec && rec.kind !== "external" ? { label: `${t("autoUpdateApp")}: ${t("on")}`, checked: rec.autoUpdate === true, run: () => api.setAppPrefs(app.id, { autoUpdate: "on" }).catch(report) } : null,
    rec && rec.kind !== "external" ? { label: `${t("autoUpdateApp")}: ${t("off")}`, checked: rec.autoUpdate === false, run: () => api.setAppPrefs(app.id, { autoUpdate: "off" }).catch(report) } : null,
    s.catalog.site ? { label: t("seeOnSite"), icon: "globe", run: () => openUrl(`${s.catalog.site}/app/${app.id}`) } : null,
    rec ? { label: t("uninstall"), icon: "trash", danger: true, run: () => void uninstall(app) } : null,
  ]);
}

function paragraphs(text: string) {
  return text.split(/\n{2,}|\r\n\r\n/).map((p) => h("p", null, p));
}

function appPage(r: Route) {
  const app = appById(r.arg);
  if (!app) return h("div", null, title(t("noResults")), btn(t("back"), "ghost", () => go("#/home")));
  const s = snap();
  const rec = s.records[app.id];
  const av = s.avail[app.id];
  const latest = app.versions[0];
  const mine = latest ? Object.values(latest.files).flat().find(Boolean) : undefined;
  const page = h("div", { class: "app-page" });

  const moreBtn = iconBtn("more", t("more"), (e) => moreMenu(app, e.currentTarget as HTMLElement), { "aria-haspopup": "menu" });
  page.append(
    h(
      "header",
      { class: "app-head" },
      appIcon(app, 112),
      h(
        "div",
        { class: "app-head-text" },
        h("h1", { tabindex: "-1" }, tx(app.name)),
        h("p", { class: "muted" }, app.developer),
        h("p", { class: "summary" }, tx(app.summary)),
        h("div", { class: "app-head-actions" }, actions(app, true), iconBtn("share", t("share"), () => void share(app)), moreBtn),
      ),
    ),
  );

  if (rec?.pinned && av?.latest && cmpVer(av.latest, rec.version) > 0)
    page.append(
      h("div", { class: "note", role: "note" }, icon("pin"), h("span", { class: "grow" }, t("pinnedNote", { v: rec.version })),
        btn(t("goNewest"), "ghost", () => { void api.setAppPrefs(app.id, { pinned: false }).then(() => install(app)).catch(report); })),
    );
  if (s.missing.includes(app.id)) page.append(h("div", { class: "note warn", role: "note" }, h("span", { class: "grow" }, t("missingNote")), btn(t("repair"), "primary", () => repair(app))));
  if (emuSupported() && hasAndroid(app)) page.append(emuSection(app));

  if (app.screenshots.length)
    page.append(
      section(t("screenshots"), h("div", { class: "shots" }, app.screenshots.map((src, i) =>
        h("button", { class: "shot", "aria-label": `${t("screenshots")} ${i + 1}`, on: { click: () => lightbox(app, i) } }, h("img", { src, alt: "", loading: "lazy", decoding: "async" })),
      ))),
    );

  const desc = tx(app.description) || tx(app.summary);
  if (desc) page.append(section(t("about"), h("div", { class: "prose" }, paragraphs(desc))));
  if (latest && tx(latest.notes)) page.append(section(`${t("whatsNew")} · ${latest.version}`, h("div", { class: "prose" }, paragraphs(tx(latest.notes)))));

  if (rec)
    page.append(
      section(t("library"), h("dl", { class: "info" },
        h("div", null, h("dt", null, t("installed")), h("dd", null, rec.version || t("unknownVersion"))),
        rec.kind !== "external" ? h("div", null, h("dt", null, t("size")), h("dd", null, fmtSize(rec.size))) : null,
        h("div", null, h("dt", null, t("playTime")), h("dd", null, rec.playSeconds ? fmtDuration(rec.playSeconds) : "—")),
        h("div", null, h("dt", null, t("lastPlayed")), h("dd", null, rec.lastPlayed ? fmtDate(rec.lastPlayed) : t("never"))),
      )),
    );

  const req = mine?.minOS ? `${s.device.os === "macos" ? "macOS" : s.device.os === "windows" ? "Windows" : ""} ${mine.minOS}+` : mine?.minSdk ? `Android SDK ${mine.minSdk}+` : null;
  page.append(
    section(t("info"), h("dl", { class: "info" },
      h("div", null, h("dt", null, t("version")), h("dd", null, av?.latest || latest?.version || "—")),
      h("div", null, h("dt", null, t("size")), h("dd", null, fmtSize(av?.latestSize || 0))),
      h("div", null, h("dt", null, t("updatedOn")), h("dd", null, fmtDate(app.updated || latest?.date))),
      h("div", null, h("dt", null, t("developer")), h("dd", null, app.developer || "—")),
      req ? h("div", null, h("dt", null, t("requires")), h("dd", null, req.trim())) : null,
      app.categories.length ? h("div", null, h("dt", null, t("categories")), h("dd", null, app.categories.map((c, i) => [i ? ", " : "", h("a", { href: `#/category/${c}` }, catName(c))]))) : null,
    )),
  );

  const linkNames: Record<string, string> = { website: t("website"), source: t("source"), privacy: t("privacy"), discord: t("discord") };
  const links = Object.entries(app.links || {}).filter(([, u]) => /^https:\/\//.test(u));
  if (links.length) page.append(section(t("links"), h("div", { class: "links" }, links.map(([k, u]) => btn(linkNames[k] || k, "ghost", () => openUrl(u))))));

  const forMe = new Map((av?.versions || []).map((v) => [v.version, v]));
  if (app.versions.length > 1 || (rec && forMe.size)) {
    page.append(
      h("section", { class: "block", id: "versions" }, h("div", { class: "block-head" }, h("h2", null, t("versions"))),
        h("ul", { class: "versions" }, app.versions.map((v) => {
          const here = forMe.get(v.version);
          const isCur = rec?.version === v.version;
          const isNew = v.version === av?.latest;
          const job = jobFor(app.id);
          return h("li", null,
            h("div", { class: "grow" },
              h("strong", null, v.version), " ",
              v.channel === "beta" ? h("span", { class: "badge" }, t("beta")) : null,
              isNew ? h("span", { class: "badge accent" }, t("newest")) : null,
              h("div", { class: "muted small" }, [fmtDate(v.date), here ? fmtSize(here.size) : t("notAvailable")].filter(Boolean).join(" · ")),
              tx(v.notes) ? h("details", null, h("summary", null, t("whatsNew")), h("div", { class: "prose small" }, paragraphs(tx(v.notes)))) : null,
            ),
            isCur ? h("span", { class: "badge" }, t("current"))
              : here && !job ? btn(t("installThis"), "ghost", () => install(app, v.version)) : null,
          );
        })),
      ),
    );
  }
  return page;
}

// ---------- library ----------

let libSort: "recent" | "most" | "name" = "recent";

function library() {
  const s = snap();
  const recs = Object.values(s.records);
  if (!recs.length) return h("div", null, title(t("library")), h("p", { class: "empty" }, t("libraryEmpty")));
  const sorted = [...recs].sort((a, b) => {
    if (libSort === "most") return b.playSeconds - a.playSeconds || b.launches - a.launches;
    if (libSort === "name") return tx(appById(a.id)?.name).localeCompare(tx(appById(b.id)?.name));
    return (b.lastPlayed || b.installedAt || "").localeCompare(a.lastPlayed || a.installedAt || "");
  });
  const sel = h("select", { class: "select", "aria-label": t("library"), on: { change: (e: Event) => { libSort = (e.target as HTMLSelectElement).value as typeof libSort; S.rerender(); } } },
    ([["recent", t("recent")], ["most", t("mostUsed")], ["name", "A–Z"]] as const).map(([v, l]) => h("option", { value: v, selected: libSort === v }, l)));
  return h(
    "div",
    null,
    h("div", { class: "page-head row" }, h("h1", { tabindex: "-1", class: "grow" }, t("library")), sel),
    h("ul", { class: "rows" }, sorted.map((rec) => {
      const app = appById(rec.id);
      if (!app) return null;
      return h("li", { class: "row-item" },
        h("a", { class: "row-main", href: `#/app/${app.id}` }, appIcon(app, 48),
          h("div", { class: "grow" },
            h("div", { class: "card-title" }, tx(app.name)),
            h("div", { class: "muted small" }, [
              rec.kind === "external" ? t("foundOnDevice") : rec.version || t("unknownVersion"),
              rec.playSeconds ? `${t("playTime")}: ${fmtDuration(rec.playSeconds)}` : null,
              rec.lastPlayed ? `${t("lastPlayed")}: ${fmtDate(rec.lastPlayed)}` : null,
            ].filter(Boolean).join(" · ")),
          )),
        actions(app),
      );
    })),
  );
}

// ---------- updates ----------

function updates() {
  const list = updatesList();
  const store = storeUpdateCard(false);
  return h(
    "div",
    null,
    h("div", { class: "page-head row" }, h("h1", { tabindex: "-1", class: "grow" }, t("updates")), list.length > 1 ? btn(t("updateAll"), "primary", () => void updateAll()) : null),
    store,
    list.length
      ? h("ul", { class: "rows" }, list.map((app) => {
          const rec = snap().records[app.id];
          const st = status(app);
          return h("li", { class: "row-item" },
            h("a", { class: "row-main", href: `#/app/${app.id}` }, appIcon(app, 48),
              h("div", { class: "grow" }, h("div", { class: "card-title" }, tx(app.name)),
                h("div", { class: "muted small" }, `${rec?.version || "?"} → ${st.kind === "update" ? st.version : ""}${st.kind === "update" && st.size ? ` · ${fmtSize(st.size)}` : ""}`))),
            actions(app));
        }))
      : h("p", { class: "empty" }, icon("check"), " ", t("noUpdates")),
  );
}

// ---------- downloads ----------

function downloads() {
  const jobs = snap().jobs;
  const finished = jobs.some((j) => j.state === "done" || j.state === "failed");
  return h(
    "div",
    null,
    h("div", { class: "page-head row" }, h("h1", { tabindex: "-1", class: "grow" }, t("downloads")), finished ? btn(t("clearFinished"), "ghost", () => api.clearFinished().catch(report)) : null),
    jobs.length
      ? h("ul", { class: "rows" }, [...jobs].reverse().map((j) => {
          const app = appById(j.appId);
          const verb = { install: t("install"), update: t("update"), downgrade: t("installThis"), repair: t("repair") }[j.action] || j.action;
          return h("li", { class: "row-item dl" },
            h("a", { class: "row-main", href: `#/app/${j.appId}` }, app ? appIcon(app, 48) : null,
              h("div", { class: "grow" }, h("div", { class: "card-title" }, app ? tx(app.name) : j.appId), h("div", { class: "muted small" }, [verb, j.version, j.target ? `${t("emuTitle")}: ${snap().emulator.devices.find((d) => d.serial === j.target)?.name || j.target}` : ""].filter(Boolean).join(" · ")))),
            h("div", { class: "dl-job" }, jobBox(j, false)));
        }))
      : h("p", { class: "empty" }, t("noDownloads")),
  );
}

// ---------- settings ----------

function row(label: string, control: Node, hint?: string) {
  const id = `s-${label.replace(/\W+/g, "-").toLowerCase()}`;
  if (control instanceof HTMLElement && !control.id) control.id = id;
  return h("div", { class: "set-row" }, h("label", { for: id, class: "grow" }, label, hint ? h("span", { class: "muted small block" }, hint) : null), control);
}

function toggle(label: string, value: boolean, set: (v: boolean) => void, hint?: string) {
  const input = h("input", { type: "checkbox", role: "switch", class: "switch", checked: value, on: { change: (e: Event) => set((e.target as HTMLInputElement).checked) } });
  return row(label, input, hint);
}

function choose(label: string, value: string, options: [string, string][], set: (v: string) => void) {
  const sel = h("select", { class: "select", on: { change: (e: Event) => set((e.target as HTMLSelectElement).value) } }, options.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
  return row(label, sel);
}

const ACCENTS = ["#2563eb", "#7c3aed", "#db2777", "#dc2626", "#c2410c", "#15803d", "#0e7490"];

function setS(patch: Record<string, unknown>) {
  api.setSettings(patch as never).catch(report);
}

function settings() {
  const s = snap();
  const st = s.settings;
  const os = s.device.os;
  const desktop = os !== "android";
  const glassOk = os === "macos" || os === "windows";

  const accent = h("div", { class: "swatches", role: "radiogroup", "aria-label": t("accent") },
    [["system", t("system")], ["brand", t("brand")], ...ACCENTS.map((c) => [c, `${t("accentCustom")} ${c}`])].map(([v, l]) =>
      h("button", {
        class: `swatch${st.accent === v ? " on" : ""}`, role: "radio", "aria-checked": String(st.accent === v), "aria-label": l, title: l,
        style: { "--sw": v === "system" ? "conic-gradient(#2563eb, #db2777, #15803d, #2563eb)" : v === "brand" ? "#38bdf8" : v },
        on: { click: () => setS({ accent: v }) },
      })));

  const general = h("div", { class: "set-group" },
    choose(t("language"), st.language, [["", t("auto")], ["en", "English"], ["sr", "Srpski"]], (v) => setS({ language: v })),
    choose(t("theme"), st.theme, [["system", t("system")], ["light", t("light")], ["dark", t("dark")]], (v) => { setS({ theme: v }); api.setWindowTheme(v).catch(() => {}); }),
    glassOk ? choose(t("material"), st.material, [["glass", t("glass")], ["solid", t("solid")]], (v) => setS({ material: v })) : null,
    h("div", { class: "set-row" }, h("span", { class: "grow", id: "accent-label" }, t("accent")), accent),
    toggle(t("introVideo"), st.intro, (v) => setS({ intro: v })),
    toggle(t("notifications"), st.notifications, async (v) => {
      if (v) {
        const n = await import("@tauri-apps/plugin-notification");
        if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return S.rerender();
      }
      setS({ notifications: v });
    }),
    desktop ? toggle(t("startAtLogin"), st.startAtLogin, (v) => setS({ startAtLogin: v })) : null,
    desktop ? toggle(t("hideWhileRunning"), st.hideWhileRunning, (v) => setS({ hideWhileRunning: v })) : null,
  );

  const folder = h("div", { class: "row wrap" },
    h("code", { class: "path" }, s.installDir),
    btn(t("change"), "ghost", async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const dir = await open({ directory: true, multiple: false, defaultPath: s.installDir });
      if (typeof dir === "string") setS({ installDir: dir });
    }),
    st.installDir ? btn(t("reset"), "ghost", () => setS({ installDir: null })) : null,
  );
  const installs = h("div", { class: "set-group" },
    desktop ? h("div", { class: "set-row col" }, h("span", null, t("installFolder")), folder) : null,
    toggle(t("autoUpdates"), st.autoUpdate, (v) => setS({ autoUpdate: v })),
    toggle(t("includeBeta"), st.includeBeta, (v) => setS({ includeBeta: v })),
    desktop ? toggle(t("shortcutsOnInstall"), st.desktopShortcut, (v) => setS({ desktopShortcut: v, menuShortcut: v })) : null,
  );

  const mbps = (k: number) => `${k >= 1024 ? (k / 1024).toString() : (k / 1024).toFixed(1)} MB/s`;
  const dls = h("div", { class: "set-group" },
    toggle(t("wifiOnly"), st.wifiOnly, (v) => setS({ wifiOnly: v })),
    choose(t("speedLimit"), String(st.speedLimitKbps), [["0", t("noLimit")], ...[512, 1024, 2048, 5120, 10240, 25600].map((k) => [String(k), mbps(k)] as [string, string])], (v) => setS({ speedLimitKbps: Number(v) })),
    choose(t("connections"), String(st.connections), [1, 2, 4, 6, 8].map((n) => [String(n), String(n)] as [string, string]), (v) => setS({ connections: Number(v) })),
  );

  const data = h("div", { class: "set-group buttons" },
    btn(t("exportList"), "ghost", async () => {
      try {
        const text = await api.exportList();
        const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
        await writeText(text);
        toast(t("exported"), "ok");
      } catch (e) { report(e); }
    }),
    btn(t("importList"), "ghost", () => {
      const ta = h("textarea", { class: "input", rows: "6", "aria-label": t("importList"), placeholder: '{"apps":[…]}' }) as HTMLTextAreaElement;
      dialog(t("importList"), h("div", null, h("p", { class: "muted" }, t("importHint")), ta), [
        { label: t("cancel") },
        { label: t("importBtn"), kind: "primary", run: async () => { try { toast(t("imported", { n: await api.importList(ta.value) }), "ok"); } catch (e) { report(e); } } },
      ]);
    }),
    btn(t("clearCache"), "ghost", async () => { try { await api.clearCache(); toast(t("cacheCleared"), "ok"); } catch (e) { report(e); } }),
    btn(t("showLogs"), "ghost", async () => {
      const text = await api.readLogs().catch((e) => String(e));
      dialog(t("showLogs"), h("pre", { class: "logs", tabindex: "0" }, text || "—"), [
        { label: t("copy"), run: async () => { const { writeText } = await import("@tauri-apps/plugin-clipboard-manager"); await writeText(text); toast(t("done"), "ok"); } },
        { label: t("close"), kind: "primary" },
      ]);
      document.getElementById("dialog-layer")?.classList.add("wide");
    }),
  );

  const src = { network: t("srcNetwork"), cache: t("srcCache"), bundled: t("srcBundled") }[s.catalogSource] || s.catalogSource;
  const site = s.catalog.site || "https://popovicbranko.com";
  const about = h("div", { class: "set-group" },
    h("div", { class: "set-row" }, h("span", { class: "grow" }, "Bytestore"), h("span", { class: "muted" }, `${s.appVersion} · ${s.device.os} ${s.device.arch}`)),
    h("div", { class: "set-row" }, h("span", { class: "grow" }, t("catalogFrom")), h("span", { class: "muted" }, `${src}${s.catalogFetched ? ` · ${fmtDate(s.catalogFetched)}` : ""}`), btn(t("refresh"), "ghost", () => api.refresh().catch(report))),
    storeUpdateCard(true),
    h("div", { class: "row wrap" },
      discordUrl() ? btn(t("discord"), "ghost", () => openUrl(discordUrl()!)) : null,
      btn(t("website"), "ghost", () => openUrl(site)),
      btn(t("privacyPolicy"), "ghost", () => openUrl(`${site}/get/privacy.html`)),
    ),
  );

  return h("div", { class: "settings" },
    title(t("settings")),
    section(t("general"), general),
    section(t("installsSection"), installs),
    section(t("downloadsSection"), dls),
    emuSupported() ? section(t("emuTitle"), emuSettings()) : null,
    section(t("data"), data),
    section(t("aboutSection"), about),
  );
}

function emuSettings(): HTMLElement {
  const e = snap().emulator;
  if (!e.checked && !e.busy) emuLook();
  return h("div", { class: "set-group" },
    h("p", { class: "muted small" }, t("emuSettingsIntro")),
    e.adb ? h("div", { class: "set-row" }, h("span", { class: "grow" }, t("emuToolsFound")), h("code", { class: "path" }, e.adb)) : null,
    e.devices.map((d) => h("div", { class: "set-row" }, h("span", { class: "grow" }, h("strong", null, d.name), h("span", { class: "muted small block" }, [d.emulator ? t("emuKind") : t("emuPhone"), d.sdk ? `Android API ${d.sdk}` : "", emuStateText(d)].filter(Boolean).join(" · "))))),
    emuTools(),
  );
}

export const views: Record<string, (r: Route) => HTMLElement> = {
  home, categories, category, search, app: appPage, library, updates, downloads, settings,
};
