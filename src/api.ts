// Types of the state the Rust engine sends, and the calls the window may make.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type L10n = Record<string, string>;

export interface FileEntry {
  url: string; size: number; sha256: string; kind: string;
  arch?: string | null; abi?: string[] | null; minSdk?: number | null; minOS?: string | null;
}
export interface Version {
  version: string; date?: string | null; channel?: string | null; notes: L10n;
  files: Record<string, FileEntry | FileEntry[]>;
}
export interface App {
  id: string; name: L10n; developer: string; icon: string; screenshots: string[];
  summary: L10n; description: L10n; categories: string[]; links: Record<string, string>;
  added?: string | null; updated?: string | null;
  android?: { package: string } | null; web?: { url: string } | null;
  versions: Version[];
}
export interface Category { id: string; name: L10n; icon?: string | null }
export interface Catalog {
  schema: number; generated?: string | null; site?: string | null;
  store?: { name?: string; repo?: string; page?: string; discord?: string | null; latest?: string | null } | null;
  categories: Category[]; featured: string[]; apps: App[];
}
export interface InstallRecord {
  id: string; version: string; kind: string; dir?: string | null; entry?: string | null; package?: string | null;
  size: number; installedAt: string; pinned: boolean; autoUpdate?: boolean | null;
  playSeconds: number; launches: number; lastPlayed?: string | null;
  desktopShortcut?: string | null; menuShortcut?: string | null;
}
export interface Job {
  id: number; appId: string; version: string; action: string; state: string;
  done: number; total: number; speed: number; error?: string | null; auto: boolean; pin: boolean;
  /** Set when the app goes to an Android emulator (its adb serial). */
  target?: string | null;
}
export interface EmuDevice { serial: string; name: string; state: "ready" | "booting" | "offline" | "unauthorized"; sdk: number; abis: string[]; emulator: boolean }
export interface EmuApp { version: string; versionCode: number; ours: boolean }
export interface EmuState {
  supported: boolean; checked: boolean; busy: boolean; adb: string; avds: string[];
  devices: EmuDevice[]; apps: Record<string, Record<string, EmuApp>>; starting?: string | null;
  /** Apps waiting for an emulator to start. */
  waiting?: string[];
}
export interface Settings {
  language: string; theme: string; material: string; accent: string; installDir?: string | null;
  systemApplications: boolean; autoUpdate: boolean; backgroundChecks: boolean; includeBeta: boolean;
  wifiOnly: boolean; speedLimitKbps: number; connections: number; notifications: boolean;
  startAtLogin: boolean; intro: boolean; hideWhileRunning: boolean; desktopShortcut: boolean; menuShortcut: boolean;
}
export interface Avail { latest?: string | null; latestSize: number; versions: { version: string; size: number; kind: string }[] }
export interface StoreUpdate { state: string; version?: string | null; notes?: string | null; done: number; total: number; error?: string | null }
export interface Snapshot {
  device: { os: string; arch: string; abis: string[]; sdk: number; osVersion: string };
  appVersion: string; settings: Settings; catalog: Catalog; catalogSource: string; catalogFetched?: string | null;
  online: boolean; records: Record<string, InstallRecord>; jobs: Job[]; avail: Record<string, Avail>;
  running: string[]; storeUpdate: StoreUpdate; installDir: string; missing: string[];
  emulator: EmuState;
}
export interface Nav { kind: "app" | "install" | "uninstall"; id: string; version?: string | null }

export const api = {
  state: () => invoke<Snapshot>("get_state"),
  emuRefresh: (scan = false) => invoke<void>("emu_refresh", { scan }),
  emuInstall: (appId: string, serial: string, version?: string | null) => invoke<number>("emu_install", { appId, serial, version: version ?? null }),
  emuLaunch: (appId: string, serial: string) => invoke<void>("emu_launch", { appId, serial }),
  emuUninstall: (appId: string, serial: string) => invoke<void>("emu_uninstall", { appId, serial }),
  emuStart: (avd: string) => invoke<void>("emu_start", { avd }),
  emuRun: (appId: string) => invoke<void>("emu_run", { appId }),
  refresh: () => invoke<void>("refresh"),
  install: (appId: string, version?: string | null) => invoke<number>("install", { appId, version: version ?? null }),
  repair: (appId: string) => invoke<number>("repair", { appId }),
  pause: (jobId: number) => invoke<void>("pause_job", { jobId }),
  resume: (jobId: number) => invoke<void>("resume_job", { jobId }),
  cancel: (jobId: number) => invoke<void>("cancel_job", { jobId }),
  clearFinished: () => invoke<void>("clear_finished"),
  updateAll: () => invoke<number>("update_all"),
  uninstall: (appId: string) => invoke<void>("uninstall", { appId }),
  launch: (appId: string) => invoke<void>("launch", { appId }),
  setSettings: (patch: Partial<Settings>) => invoke<void>("set_settings", { patch }),
  setAppPrefs: (appId: string, prefs: { autoUpdate?: "on" | "off" | "global"; pinned?: boolean }) =>
    invoke<void>("set_app_prefs", { appId, autoUpdate: prefs.autoUpdate ?? null, pinned: prefs.pinned ?? null }),
  shareUrl: (appId: string) => invoke<string>("share_url", { appId }),
  qrSvg: (text: string) => invoke<string>("qr_svg", { text }),
  shareNative: (appId: string) => invoke<boolean>("share_native", { appId }),
  exportList: () => invoke<string>("export_list"),
  importList: (json: string) => invoke<number>("import_list", { json }),
  readLogs: () => invoke<string>("read_logs"),
  clearCache: () => invoke<number>("clear_cache"),
  openFolder: (appId?: string) => invoke<void>("open_folder", { appId: appId ?? null }),
  setShortcut: (appId: string, kind: "desktop" | "menu", on: boolean) => invoke<void>("set_shortcut", { appId, kind, on }),
  systemAccent: () => invoke<string | null>("system_accent"),
  screenInsets: () => invoke<{ top: number; bottom: number; left: number; right: number } | null>("screen_insets"),
  checkStoreUpdate: () => invoke<void>("check_store_update"),
  applyStoreUpdate: () => invoke<void>("apply_store_update"),
  takePendingLink: () => invoke<Nav | null>("take_pending_link"),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  installPermission: (openSettings: boolean) => invoke<boolean>("install_permission", { openSettings }),
  appResumed: () => invoke<void>("app_resumed"),
  setWindowTheme: (theme: string) => invoke<void>("set_window_theme", { theme }),
};

export function on<T>(event: string, fn: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (e) => fn(e.payload));
}
