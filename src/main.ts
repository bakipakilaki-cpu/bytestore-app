// Start-up, the window frame (side menu, top bar, bottom bar), routing and live updates.
import "./styles.css";
import { api, on, type Job, type Nav, type Snapshot } from "./api";
import { setLang, getLang, systemLang, t, tx, type Key } from "./i18n";
import { h, icon, toast, closeDialog, confirmBox } from "./ui";
import { S, snap, go, appById, updatesList, activeJobs, install, uninstall } from "./store";
import { views, jobText, jobPct, storeUpdateCard, type Route } from "./views";

let sysLocale = navigator.language || "en";
let sysAccent: string | null = null;
let lastTheme = "";

// ---------- look ----------

function contrast(a: string, b: string) {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

function mix(hex: string, to: number, amt: number) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (to - v) * amt));
  return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/// A version of the accent that reads at 4.5:1 on the page background (for links and icons).
function ink(accent: string, bg: string, dark: boolean) {
  let c = accent;
  for (let i = 0; i < 20 && contrast(c, bg) < 4.6; i++) c = mix(accent, dark ? 255 : 0, (i + 1) * 0.05);
  return c;
}

function onAccent(accent: string) {
  return contrast(accent, "#ffffff") >= 4.5 ? "#ffffff" : "#0b1220";
}

function applyLook() {
  const s = snap().settings;
  const root = document.documentElement;
  const dark = s.theme === "dark" || (s.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.os = snap().device.os;
  const glass = s.material === "glass" && ["macos", "windows"].includes(snap().device.os);
  root.dataset.material = glass ? "glass" : "solid";
  let accent = s.accent === "system" ? sysAccent || "#38bdf8" : s.accent === "brand" ? "#38bdf8" : s.accent;
  if (!/^#[0-9a-f]{6}$/i.test(accent)) accent = "#38bdf8";
  const bg = dark ? "#10141b" : "#f5f7fa";
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--on-accent", onAccent(accent));
  root.style.setProperty("--accent-ink", ink(accent, bg, dark));
  root.style.setProperty("--accent-soft", mix(accent, dark ? 16 : 255, dark ? 0.82 : 0.86));
  if (s.theme !== lastTheme) {
    lastTheme = s.theme;
    api.setWindowTheme(s.theme).catch(() => {});
  }
}

function applyLang() {
  const want = snap().settings.language || systemLang(sysLocale);
  if (want !== getLang()) {
    setLang(want);
    buildFrame();
  }
}

// ---------- routing ----------

function route(): Route {
  const raw = location.hash.replace(/^#\/?/, "") || "home";
  const [path, query] = raw.split("?");
  const parts = path.split("/").map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  return { name: parts[0] || "home", arg: parts[1] || "", q: new URLSearchParams(query || "").get("q") || "" };
}

const TABS: [string, Key, string][] = [
  ["home", "home", "home"],
  ["categories", "categories", "grid"],
  ["library", "library", "library"],
  ["updates", "updates", "updates"],
  ["downloads", "downloads", "download"],
  ["settings", "settings", "settings"],
];

function buildFrame() {
  const shell = document.getElementById("shell")!;
  const nav = h(
    "nav",
    { class: "side", "aria-label": "Bytestore" },
    h("div", { class: "brand", "data-tauri-drag-region": true }, h("img", { src: "/logo.svg", alt: "", width: "28", height: "28", "data-tauri-drag-region": true }), h("span", { "data-tauri-drag-region": true }, "Bytestore")),
    h("ul", { class: "tabs" }, TABS.map(([id, key, ic]) =>
      h("li", { class: `tab-${id}` }, h("a", { href: `#/${id}`, class: "tab", "data-tab": id }, icon(ic), h("span", { class: "tab-label" }, t(key)), h("span", { class: "count", "data-count": id, "aria-hidden": "true" }))))),
    h("div", { class: "side-fill", "data-tauri-drag-region": true }),
    h("div", { id: "side-discord" }),
    h("div", { id: "side-store" }),
  );
  const searchBox = h("input", {
    id: "search", class: "search-input", type: "search", placeholder: t("searchPlaceholder"), "aria-label": t("search"), autocomplete: "off", spellcheck: "false",
    on: { input: onSearch, keydown: (e: KeyboardEvent) => { if (e.key === "Escape") { (e.target as HTMLInputElement).value = ""; go("#/home"); } } },
  });
  const top = h(
    "header",
    { class: "topbar", "data-tauri-drag-region": true },
    h("button", { class: "icon-btn back", id: "back", "aria-label": t("back"), on: { click: () => (history.length > 1 ? history.back() : go("#/home")) } }, icon("back")),
    h("label", { class: "search" }, icon("search"), searchBox),
    h("div", { id: "top-discord" }),
  );
  shell.replaceChildren(
    h("button", { class: "skip", on: { click: () => (document.querySelector("#view h1") as HTMLElement | null)?.focus() } }, t("skipToContent")),
    nav,
    h("div", { class: "main" }, top, h("div", { id: "notice" }), h("main", { id: "view", tabindex: "-1" })),
  );
  // A line under the search bar once the page scrolls under it, so cut-off content looks intentional.
  const view = document.getElementById("view")!;
  view.addEventListener("scroll", () => top.classList.toggle("scrolled", view.scrollTop > 2), { passive: true });
  const q = route().q;
  if (q) (searchBox as HTMLInputElement).value = q;
  if (S.snap) render(false);
}

let searchTimer = 0;
function onSearch(e: Event) {
  const q = (e.target as HTMLInputElement).value;
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    const hash = `#/search?q=${encodeURIComponent(q)}`;
    if (route().name === "search") {
      history.replaceState(null, "", hash);
      render(false);
    } else {
      keepFocus = true;
      location.hash = hash;
    }
  }, 120);
}

function updateFrame() {
  const r = route();
  const tab = r.name === "app" || r.name === "search" ? "" : r.name === "category" ? "categories" : r.name;
  document.querySelectorAll<HTMLAnchorElement>(".tab[data-tab]").forEach((a) => {
    if (a.dataset.tab === tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  const counts: Record<string, number> = { updates: updatesList().length, downloads: activeJobs().length };
  document.querySelectorAll<HTMLElement>("[data-count]").forEach((el) => {
    const n = counts[el.dataset.count!] || 0;
    el.textContent = n ? String(n) : "";
    el.hidden = !n;
    const link = el.closest("a")!;
    const label = t(el.dataset.count as Key);
    if (n) link.setAttribute("aria-label", `${label} (${n})`);
    else link.removeAttribute("aria-label");
  });
  document.getElementById("back")!.hidden = !["app", "category", "search"].includes(r.name);
  const url = snap().catalog.store?.discord;
  const sd = document.getElementById("side-discord")!;
  const td = document.getElementById("top-discord")!;
  if (url) {
    // The Discord server is open to everyone, so the link is always in the menu.
    if (sd.dataset.url !== url || sd.dataset.lang !== getLang()) {
      const open = () => api.openExternal(url).catch(() => {});
      sd.replaceChildren(h("button", { class: "tab discord", on: { click: open } }, icon("discord"), h("span", { class: "tab-label" }, t("discord"), h("small", null, t("discordHint")))));
      td.replaceChildren(h("button", { class: "icon-btn discord", "aria-label": `${t("discord")}: ${t("discordHint")}`, title: t("discordHint"), on: { click: open } }, icon("discord")));
      sd.dataset.url = url;
      sd.dataset.lang = getLang();
    }
  } else {
    sd.replaceChildren();
    td.replaceChildren();
    delete sd.dataset.url;
  }
  const store = document.getElementById("side-store")!;
  const card = storeUpdateCard(false);
  if (!card) store.replaceChildren();
  else if (!store.firstElementChild || store.firstElementChild.textContent !== card.textContent || !store.contains(document.activeElement)) store.replaceChildren(card);
  document.getElementById("notice")!.replaceChildren(snap().online ? "" : h("div", { class: "notice", role: "status" }, t("offline")));
  const search = document.getElementById("search") as HTMLInputElement;
  if (r.name !== "search" && document.activeElement !== search) search.value = "";
}

// ---------- render ----------

let keepFocus = false;
const FOCUSABLE = "a, button, input, select, textarea, details, [tabindex]";

function render(navigated: boolean) {
  if (!S.snap) return;
  const view = document.getElementById("view")!;
  const r = route();
  const before = [...view.querySelectorAll<HTMLElement>(FOCUSABLE)];
  const fi = navigated ? -1 : before.indexOf(document.activeElement as HTMLElement);
  const scroll = view.scrollTop;
  const make = views[r.name] || views.home;
  let page: HTMLElement;
  try {
    page = make(r);
  } catch (e) {
    console.error(e);
    page = h("div", null, h("h1", null, t("failed")), h("pre", { class: "logs" }, String(e)));
  }
  // Keep <details> that the user opened.
  const open = new Set([...view.querySelectorAll("details[open] > summary")].map((s) => s.parentElement!.parentElement?.textContent || ""));
  view.replaceChildren(page);
  if (open.size) view.querySelectorAll("details").forEach((d) => { if (open.has(d.parentElement?.textContent || "")) d.open = true; });
  updateFrame();
  if (navigated) {
    view.scrollTop = 0;
    if (!keepFocus) (view.querySelector("h1") as HTMLElement | null)?.focus({ preventScroll: true });
    keepFocus = false;
    const tab = TABS.find((x) => x[0] === r.name);
    const name = r.name === "app" ? tx(appById(r.arg)?.name) : tab ? t(tab[1]) : r.name === "search" ? t("search") : "";
    document.title = name ? `${name} – Bytestore` : "Bytestore";
  } else {
    view.scrollTop = scroll;
    if (fi >= 0) [...view.querySelectorAll<HTMLElement>(FOCUSABLE)][fi]?.focus({ preventScroll: true });
  }
}

S.rerender = () => render(false);

/// Progress comes many times a second: change the bars in place, and redraw only when a job changes state.
function patchJobs(jobs: Job[]) {
  if (!S.snap) return;
  S.snap.jobs = jobs;
  let redraw = false;
  for (const j of jobs) {
    document.querySelectorAll<HTMLElement>(`[data-job="${j.id}"]`).forEach((el) => {
      if (el.dataset.state !== j.state) {
        redraw = true;
        return;
      }
      const pct = jobPct(j);
      const bar = el.querySelector<HTMLElement>(".bar");
      const pb = el.querySelector<HTMLElement>(".progress");
      if (bar && pct !== null) bar.style.width = `${pct}%`;
      if (pb) {
        pb.setAttribute("aria-label", jobText(j));
        if (pct !== null) pb.setAttribute("aria-valuenow", String(Math.round(pct)));
      }
      const txt = el.querySelector(".ptext");
      if (txt) txt.textContent = jobText(j, el.classList.contains("compact"));
    });
  }
  if (redraw) render(false);
  else updateFrame();
}

// ---------- links ----------

async function handleNav(n: Nav) {
  if (!n?.id) return;
  const app = appById(n.id);
  go(`#/app/${encodeURIComponent(n.id)}`);
  if (!app) return;
  if (n.kind === "install") {
    const v = n.version || snap().avail[app.id]?.latest;
    if (!v) return;
    if (await confirmBox(t("confirmInstallLink", { name: tx(app.name), v }), t("install"))) install(app, n.version || null);
  } else if (n.kind === "uninstall") {
    void uninstall(app);
  }
}

// ---------- intro ----------

function intro(): Promise<void> {
  return new Promise((resolve) => {
    if (!snap().settings.intro || sessionStorage.getItem("intro") || matchMedia("(prefers-reduced-motion: reduce)").matches) return resolve();
    sessionStorage.setItem("intro", "1");
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      layer.classList.add("out");
      document.removeEventListener("keydown", key, true);
      setTimeout(() => { layer.remove(); resolve(); }, 300);
    };
    const key = (e: KeyboardEvent) => {
      if (["Escape", "Enter", " ", "Spacebar"].includes(e.key)) { e.preventDefault(); end(); }
    };
    const video = h("video", { src: "/intro.mp4", autoplay: true, muted: true, playsinline: true, "aria-hidden": "true" }) as HTMLVideoElement;
    video.muted = true;
    video.addEventListener("ended", end);
    video.addEventListener("error", end);
    const layer = h("div", { class: "intro", role: "dialog", "aria-label": "Bytestore", on: { click: end } }, video,
      h("button", { class: "btn ghost intro-skip", on: { click: end } }, t("skip")));
    document.body.appendChild(layer);
    (layer.querySelector(".intro-skip") as HTMLElement).focus();
    document.addEventListener("keydown", key, true);
    setTimeout(end, 9000);
  });
}

// ---------- start ----------

/** Android draws under the status and gesture bars: ask how much room they take. */
async function applyInsets() {
  if (snap().device.os !== "android") return;
  const i = await api.screenInsets().catch(() => null);
  if (!i) return;
  const s = document.documentElement.style;
  for (const k of ["top", "bottom", "left", "right"] as const) s.setProperty(`--inset-${k}`, `${Math.round(i[k])}px`);
}

async function boot() {
  try {
    const os = await import("@tauri-apps/plugin-os");
    sysLocale = (await os.locale()) || sysLocale;
  } catch {}
  try {
    S.snap = await api.state();
  } catch (e) {
    document.getElementById("shell")!.replaceChildren(h("pre", { class: "logs" }, String(e)));
    return;
  }
  sysAccent = await api.systemAccent().catch(() => null);
  setLang(snap().settings.language || systemLang(sysLocale));
  applyLook();
  await applyInsets();
  buildFrame();
  render(true);
  window.addEventListener("resize", () => void applyInsets());

  await on<Snapshot>("state", (s) => {
    S.snap = s;
    applyLang();
    applyLook();
    render(false);
  });
  await on<Job[]>("jobs", patchJobs);
  await on<{ kind: string; text: string; appId?: string }>("toast", (m) => toast(m.text, (m.kind as "ok" | "error" | "info") || "info"));
  await on<Nav>("navigate", (n) => void handleNav(n));
  window.addEventListener("hashchange", () => render(true));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
  window.addEventListener("focus", async () => {
    if (snap().settings.accent !== "system") return;
    const a = await api.systemAccent().catch(() => null);
    if (a !== sysAccent) { sysAccent = a; applyLook(); }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && snap().device.os === "android") api.appResumed().catch(() => {});
  });
  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
    if (e.key === "Escape") {
      if (document.getElementById("menu-layer")) document.getElementById("menu-layer")!.remove();
      else if (document.getElementById("dialog-layer")) closeDialog();
    }
    if (!typing && (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f"))) {
      e.preventDefault();
      (document.getElementById("search") as HTMLInputElement).focus();
    }
  });
  await intro();
  const pending = await api.takePendingLink().catch(() => null);
  if (pending) void handleNav(pending);
}

void boot();
