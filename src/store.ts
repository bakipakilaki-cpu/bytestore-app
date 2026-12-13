// Shared state of the window and the actions every screen uses.
import { api, type App, type Job, type Snapshot } from "./api";
import { t, tx } from "./i18n";
import { dialog, toast, confirmBox } from "./ui";

export const S = {
  snap: null as Snapshot | null,
  rerender: () => {},
};

export function snap(): Snapshot {
  return S.snap!;
}

export function go(hash: string) {
  if (location.hash === hash) S.rerender();
  else location.hash = hash;
}

export function appById(id: string): App | undefined {
  return S.snap?.catalog.apps.find((a) => a.id === id);
}

/// Dotted version compare, the same rules as the Rust side: missing parts are 0,
/// "1.2-beta" comes before "1.2", "+build" is ignored.
export function cmpVer(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre] = v.replace(/^v/i, "").split("+")[0].split(/-(.*)/s);
    return { nums: main.split(".").map((x) => parseInt(x, 10) || 0), pre: pre || "" };
  };
  const x = split(a), y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** The newest unfinished job of an app: for this device (target null) or for one emulator. */
export function jobFor(appId: string, target: string | null = null): Job | undefined {
  const jobs = S.snap?.jobs.filter((j) => j.appId === appId && (j.target ?? null) === target && j.state !== "done") || [];
  return jobs[jobs.length - 1];
}

/** Any unfinished emulator job of an app. */
export function emuJob(appId: string): Job | undefined {
  const jobs = S.snap?.jobs.filter((j) => j.appId === appId && !!j.target && j.state !== "done") || [];
  return jobs[jobs.length - 1];
}

/** The app has an Android build Bytestore can put on an emulator. */
export function hasAndroid(app: App): boolean {
  return !!app.android?.package && app.versions.some((v) => !!v.files.android);
}

/** This computer can run Android apps through an emulator. */
export function emuSupported(): boolean {
  return !!S.snap?.emulator?.supported;
}

/** Apps that make sense here; the rest is not shown at all. */
export function fits(app: App): boolean {
  const s = snap();
  if (s.records[app.id] || jobFor(app.id) || s.avail[app.id]?.latest || app.web?.url) return true;
  return emuSupported() && hasAndroid(app);
}

export function shownApps(): App[] {
  return snap().catalog.apps.filter(fits);
}

export function activeJobs(): Job[] {
  return (S.snap?.jobs || []).filter((j) => j.state !== "done" && j.state !== "failed");
}

export type Status =
  | { kind: "job"; job: Job }
  | { kind: "running" }
  | { kind: "repair" }
  | { kind: "update"; version: string; size: number }
  | { kind: "open" }
  | { kind: "install"; version: string; size: number }
  | { kind: "web"; url: string }
  | { kind: "emu" }
  | { kind: "none" };

export function status(app: App): Status {
  const s = snap();
  const job = jobFor(app.id);
  if (job) return { kind: "job", job };
  const rec = s.records[app.id];
  const av = s.avail[app.id];
  if (rec) {
    if (s.running.includes(app.id)) return { kind: "running" };
    if (s.missing.includes(app.id)) return { kind: "repair" };
    if (av?.latest && !rec.pinned && rec.version && cmpVer(av.latest, rec.version) > 0)
      return { kind: "update", version: av.latest, size: av.latestSize };
    return { kind: "open" };
  }
  if (av?.latest) return { kind: "install", version: av.latest, size: av.latestSize };
  if (app.web?.url) return { kind: "web", url: app.web.url };
  if (emuSupported() && hasAndroid(app)) return { kind: "emu" };
  return { kind: "none" };
}

export function updatesList(): App[] {
  return snap().catalog.apps.filter((a) => status(a).kind === "update");
}

export function isGame(app: App) {
  return app.categories.some((c) => /^games?$/.test(c));
}

function err(e: unknown) {
  toast(String((e as Error)?.message ?? e), "error");
}

/// Android asks once for "Install unknown apps". Returns true when installs may go on.
async function canInstall(): Promise<boolean> {
  if (snap().device.os !== "android") return true;
  if (await api.installPermission(false).catch(() => true)) return true;
  dialog(t("unknownApps"), t("unknownAppsHint"), [
    { label: t("skip") },
    { label: t("openSettings"), kind: "primary", run: () => void api.installPermission(true).catch(err) },
  ]);
  return false;
}

export async function install(app: App, version?: string | null) {
  if (!(await canInstall())) return;
  try {
    await api.install(app.id, version ?? null);
  } catch (e) {
    err(e);
  }
}

export async function repair(app: App) {
  if (!(await canInstall())) return;
  api.repair(app.id).catch(err);
}

export async function uninstall(app: App) {
  if (snap().running.includes(app.id)) return toast(t("close2"), "info");
  if (!(await confirmBox(t("confirmUninstall", { name: tx(app.name) }), t("uninstall"), true))) return;
  api.uninstall(app.id).catch(err);
}

export function launch(app: App) {
  api.launch(app.id).catch(err);
}

export function openUrl(url: string) {
  api.openExternal(url).catch(err);
}

export async function updateAll() {
  if (!(await canInstall())) return;
  api.updateAll().catch(err);
}

export const report = err;
