// Stand-in for the Rust side, for looking at the screens in a normal browser.
(function () {
  const q = new URLSearchParams(location.search);
  const os = q.get("os") || "macos";
  const listeners = {};
  let nextId = 1;
  const settings = { language: q.get("lang") || "", theme: q.get("theme") || "system", material: "solid", accent: "system", installDir: null, systemApplications: false, autoUpdate: true, backgroundChecks: true, includeBeta: false, wifiOnly: false, speedLimitKbps: 0, connections: 6, notifications: true, startAtLogin: false, intro: false, hideWhileRunning: false, desktopShortcut: true, menuShortcut: true };
  let snap = null;
  async function state() {
    if (snap) return snap;
    const catalog = await (await fetch("/api/catalog.json")).json();
    const avail = {};
    for (const a of catalog.apps) {
      const vs = [];
      for (const v of a.versions) {
        const f = v.files[os];
        const list = Array.isArray(f) ? f : f ? [f] : [];
        if (list[0]) vs.push({ version: v.version, size: list[0].size, kind: list[0].kind });
      }
      avail[a.id] = { latest: vs[0]?.version || null, latestSize: vs[0]?.size || 0, versions: vs };
    }
    const records = {};
    const jobs = [];
    if (q.get("demo")) {
      const ids = catalog.apps.map((a) => a.id).filter((id) => avail[id].versions.length);
      if (ids[0]) records[ids[0]] = { id: ids[0], version: avail[ids[0]].versions.at(-1).version, kind: "folder", dir: "/x", size: 123456789, installedAt: "2026-12-01T10:00:00Z", pinned: false, autoUpdate: null, playSeconds: 7380, launches: 12, lastPlayed: "2026-12-11T18:00:00Z" };
      if (ids[1]) jobs.push({ id: 1, appId: ids[1], version: avail[ids[1]].latest, action: "install", state: "downloading", done: 41_000_000, total: 98_000_000, speed: 6_400_000, auto: false, pin: false });
    }
    snap = { device: { os, arch: "aarch64", abis: os === "android" ? ["arm64-v8a"] : [], sdk: os === "android" ? 35 : 0, osVersion: "26" }, appVersion: "0.1.0", settings, catalog, catalogSource: "network", catalogFetched: new Date().toISOString(), online: q.get("offline") ? false : true, records, jobs, avail, running: [], storeUpdate: { state: q.get("store") || "idle", version: "0.2.0", done: 0, total: 0 }, installDir: "/Users/you/Applications/Bytestore", missing: [],
      emulator: os === "android" ? { supported: false, checked: false, busy: false, adb: "", avds: [], devices: [], apps: {} }
        : q.get("emu") === "none" ? { supported: true, checked: true, busy: false, adb: "", avds: [], devices: [], apps: {} }
        : { supported: true, checked: true, busy: false, adb: "/Users/you/Library/Android/sdk/platform-tools/adb", avds: ["Pixel_8"],
            devices: [{ serial: "emulator-5554", name: "Pixel 8", state: "ready", sdk: 35, abis: ["arm64-v8a"], emulator: true }],
            apps: { "emulator-5554": { "olc-ai": { version: "1.0.1", versionCode: 3, ours: true } } } } };
    return snap;
  }
  function emit(event, payload) {
    for (const id of listeners[event] || []) window[`_${id}`]?.({ event, id: 0, payload });
  }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback(cb) { const id = nextId++; window[`_${id}`] = cb; return id; },
    unregisterCallback(id) { delete window[`_${id}`]; },
    convertFileSrc: (p) => p,
    async invoke(cmd, args) {
      console.debug("invoke", cmd, args);
      switch (cmd) {
        case "plugin:os|locale": return q.get("locale") || "en-US";
        case "plugin:event|listen": (listeners[args.event] ||= []).push(args.handler); return args.handler;
        case "plugin:event|unlisten": return null;
        case "get_state": return state();
        case "system_accent": return "#007aff";
        case "share_url": return `https://popovicbranko.com/app/${args.appId}/`;
        case "qr_svg": return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/><rect x="1" y="1" width="3" height="3"/><rect x="6" y="1" width="3" height="3"/><rect x="1" y="6" width="3" height="3"/></svg>';
        case "set_settings": Object.assign(settings, args.patch); setTimeout(() => emit("state", snap), 30); return null;
        default: return null;
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.addEventListener("error", (e) => { (window.__errors ||= []).push(String(e.message)); });
  window.addEventListener("unhandledrejection", (e) => { (window.__errors ||= []).push(String(e.reason)); });
})();
