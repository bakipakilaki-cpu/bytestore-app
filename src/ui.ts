// Small DOM helpers, icons and formatting. Text is always set as text (never as HTML),
// except our own SVG icons and the QR code SVG that Rust makes.
import { t, getLang } from "./i18n";

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown> & { class?: string; on?: Record<string, (e: any) => void> };

export function h(tag: string, attrs: Attrs | null = null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "on") {
        for (const [ev, fn] of Object.entries(v as Record<string, (e: Event) => void>)) el.addEventListener(ev, fn);
      } else if (k === "class") el.className = String(v);
      else if (k === "style" && typeof v === "object") {
        for (const [p, val] of Object.entries(v as Record<string, string>)) {
          if (p.startsWith("--")) el.style.setProperty(p, val);
          else (el.style as unknown as Record<string, string>)[p] = val;
        }
      }
      else if (k === "html") el.innerHTML = String(v); // only for our own icons
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: HTMLElement, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

const P: Record<string, string> = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/>',
  library: '<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16 5.2 3.8-1 3 15.2-3.8.9z"/>',
  updates: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>',
  download: '<path d="M12 3v12m0 0-5-5m5 5 5-5"/><path d="M4 17v3h16v-3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  share: '<path d="M12 3v12"/><path d="m7.5 7.5 4.5-4.5 4.5 4.5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  pin: '<path d="M9 4h6l-1 6 4 3v2H6v-2l4-3z"/><path d="M12 15v6"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  wrench: '<path d="M14.5 5.5a4 4 0 0 0 4.9 4.9l-8.8 8.8a2 2 0 0 1-2.8-2.8z"/>',
  gamepad: '<rect x="2.5" y="7" width="19" height="11" rx="5"/><path d="M7 10.5v4M5 12.5h4M15.5 12h.01M18 14h.01"/>',
};

export function icon(name: string, label?: string): HTMLElement {
  const filled = name === "play" || name === "discord" || name === "more";
  const body =
    name === "discord"
      ? '<path fill="currentColor" stroke="none" d="M19.3 5.3A16.6 16.6 0 0 0 15.2 4l-.5 1a15.4 15.4 0 0 0-5.4 0l-.5-1a16.6 16.6 0 0 0-4.1 1.3C2.1 9.2 1.4 13 1.7 16.8a16.8 16.8 0 0 0 5.1 2.6l1.1-1.7a11 11 0 0 1-1.7-.8l.4-.3a11.9 11.9 0 0 0 10.8 0l.4.3a11 11 0 0 1-1.7.8l1.1 1.7a16.7 16.7 0 0 0 5.1-2.6c.4-4.4-.7-8.2-3-11.5zM8.5 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm7 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z"/>'
      : P[name] || P.grid;
  const span = h("span", {
    class: "ico",
    "aria-hidden": label ? undefined : "true",
    role: label ? "img" : undefined,
    "aria-label": label,
    html: `<svg viewBox="0 0 24 24" width="20" height="20" fill="${filled ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`,
  });
  return span;
}

export function appIcon(app: { icon: string; name: Record<string, string>; id: string }, size = 56): HTMLElement {
  const name = app.name.en || app.id;
  const tile = h("div", { class: "app-icon", style: { width: `${size}px`, height: `${size}px`, borderRadius: `${Math.round(size * 0.23)}px` } });
  const letter = () => {
    tile.textContent = name.trim().charAt(0).toUpperCase();
    tile.classList.add("letter");
    let hash = 0;
    for (const c of app.id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    tile.style.setProperty("--tile-hue", String(hash % 360));
    tile.style.fontSize = `${Math.round(size * 0.44)}px`;
  };
  if (app.icon) {
    const img = h("img", { src: app.icon, alt: "", loading: "lazy", decoding: "async", draggable: "false" }) as HTMLImageElement;
    img.onerror = () => {
      img.remove();
      letter();
    };
    tile.appendChild(img);
  } else letter();
  return tile;
}

export function fmtSize(bytes: number): string {
  if (!bytes) return "—";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} ${t("gb")}`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} ${t("mb")}`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

export function fmtSpeed(bps: number): string {
  if (!bps) return "";
  return bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} MB/s` : `${Math.round(bps / 1e3)} KB/s`;
}

export function fmtDuration(sec: number): string {
  sec = Math.max(0, Math.round(sec));
  const hh = Math.floor(sec / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  if (hh > 0) return `${hh} h ${mm} min`;
  if (mm > 0) return `${mm} min`;
  return `${sec} s`;
}

export function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? iso + "T12:00:00" : iso);
  if (isNaN(+d)) return iso;
  return d.toLocaleDateString(getLang() === "sr" ? "sr-Latn-RS" : "en-GB", { year: "numeric", month: "short", day: "numeric" });
}

// ---------- toasts ----------
export function toast(text: string, kind: "ok" | "error" | "info" = "info") {
  const box = document.getElementById("toasts")!;
  const el = h("div", { class: `toast ${kind}`, role: kind === "error" ? "alert" : "status" }, text);
  box.appendChild(el);
  setTimeout(() => el.classList.add("out"), kind === "error" ? 7000 : 3800);
  setTimeout(() => el.remove(), kind === "error" ? 7600 : 4400);
}

// ---------- dialogs ----------
let lastFocus: Element | null = null;

export function dialog(title: string, body: Child, actions: { label: string; kind?: string; run?: () => void | Promise<void> }[] = []): () => void {
  closeDialog();
  lastFocus = document.activeElement;
  const close = () => closeDialog();
  const box = h(
    "div",
    { class: "dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": "dlg-title" },
    h("div", { class: "dialog-head" }, h("h2", { id: "dlg-title" }, title), h("button", { class: "icon-btn", "aria-label": t("close"), on: { click: close } }, icon("close"))),
    h("div", { class: "dialog-body" }, body),
    actions.length
      ? h(
          "div",
          { class: "dialog-actions" },
          actions.map((a) =>
            h("button", { class: `btn ${a.kind || "ghost"}`, on: { click: async () => { if (a.run) await a.run(); close(); } } }, a.label),
          ),
        )
      : null,
  );
  const layer = h("div", { class: "layer", id: "dialog-layer", on: { mousedown: (e: MouseEvent) => { if (e.target === layer) close(); } } }, box);
  document.body.appendChild(layer);
  const first = box.querySelector<HTMLElement>(".dialog-actions .btn.primary, .dialog-body input, .dialog-body textarea, .dialog-actions .btn, .icon-btn");
  first?.focus();
  return close;
}

export function closeDialog() {
  const l = document.getElementById("dialog-layer");
  if (l) {
    l.remove();
    (lastFocus as HTMLElement | null)?.focus?.();
  }
}

export function confirmBox(text: string, yes: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const close = dialog(text, null, [
      { label: t("no"), run: () => { answered = true; resolve(false); } },
      { label: yes, kind: danger ? "danger" : "primary", run: () => { answered = true; resolve(true); } },
    ]);
    const layer = document.getElementById("dialog-layer");
    const obs = new MutationObserver(() => {
      if (!document.body.contains(layer)) {
        obs.disconnect();
        if (!answered) resolve(false);
      }
    });
    obs.observe(document.body, { childList: true });
    void close;
  });
}

// Popup menu next to a button.
export function popMenu(anchor: HTMLElement, items: ({ label: string; icon?: string; run: () => void; danger?: boolean; checked?: boolean } | null)[]) {
  document.getElementById("menu-layer")?.remove();
  const list = h(
    "div",
    { class: "menu", role: "menu" },
    items.filter(Boolean).map((it) =>
      h(
        "button",
        { class: `menu-item${it!.danger ? " danger" : ""}`, role: it!.checked === undefined ? "menuitem" : "menuitemcheckbox", "aria-checked": it!.checked === undefined ? undefined : String(it!.checked), on: { click: () => { layer.remove(); it!.run(); } } },
        it!.icon ? icon(it!.icon) : it!.checked !== undefined ? (it!.checked ? icon("check") : h("span", { class: "ico" })) : null,
        h("span", null, it!.label),
      ),
    ),
  );
  const layer = h("div", { class: "menu-layer", id: "menu-layer", on: { mousedown: (e: MouseEvent) => { if (e.target === layer) layer.remove(); } } }, list);
  document.body.appendChild(layer);
  const r = anchor.getBoundingClientRect();
  const w = 260;
  list.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
  const below = r.bottom + 6;
  list.style.top = `${below}px`;
  requestAnimationFrame(() => {
    const lr = list.getBoundingClientRect();
    if (lr.bottom > window.innerHeight - 8) list.style.top = `${Math.max(8, r.top - lr.height - 6)}px`;
  });
  (list.querySelector(".menu-item") as HTMLElement | null)?.focus();
  list.addEventListener("keydown", (e) => {
    const items = [...list.querySelectorAll<HTMLElement>(".menu-item")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") { items[(i + 1) % items.length]?.focus(); e.preventDefault(); }
    if (e.key === "ArrowUp") { items[(i - 1 + items.length) % items.length]?.focus(); e.preventDefault(); }
    if (e.key === "Escape") { layer.remove(); anchor.focus(); }
  });
}

/// Text that reads well on top of a color (4.5:1 contrast).
export function onColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const L = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  return (L + 0.05) / 0.05 > 1.05 / (L + 0.05) ? "#0b1220" : "#ffffff";
}
