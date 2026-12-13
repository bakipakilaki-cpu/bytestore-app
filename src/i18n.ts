// Short, plain UI text in English and Serbian (Latin).
const en = {
  home: "Home", categories: "Categories", library: "Library", updates: "Updates", downloads: "Downloads",
  settings: "Settings", search: "Search", searchPlaceholder: "Search apps", discord: "Discord", discordHint: "Join the community",
  featured: "Featured", newApps: "New", updatedApps: "Recently updated", allApps: "All apps", seeAll: "See all",
  install: "Install", open: "Open", play: "Play", update: "Update", repair: "Repair", uninstall: "Uninstall",
  notAvailable: "Not for this device", openWeb: "Open in browser", installing: "Installing…", queued: "Waiting…",
  waiting: "Waiting", paused: "Paused", failed: "Failed", resume: "Resume", pause: "Pause", cancel: "Cancel", retry: "Try again",
  share: "Share", copyLink: "Copy link", linkCopied: "Link copied", qrTitle: "Scan to open on a phone", more: "More",
  about: "About", whatsNew: "What's new", versions: "All versions", info: "Information", screenshots: "Screenshots",
  version: "Version", size: "Size", updatedOn: "Updated", developer: "Developer", requires: "Requires", links: "Links",
  website: "Website", source: "Source code", privacy: "Privacy", installThis: "Install this version", installed: "Installed",
  current: "Current", newest: "Newest", beta: "Beta", pinnedNote: "Staying on version {v}. Automatic updates are off for this app.",
  goNewest: "Go to newest", unknownVersion: "version unknown", foundOnDevice: "Found on this device",
  missingNote: "The files of this app are missing.", noUpdates: "Everything is up to date.", updateAll: "Update all",
  noDownloads: "Nothing is downloading.", clearFinished: "Clear finished", libraryEmpty: "Apps you install show up here.",
  recent: "Recently played", mostUsed: "Most used", playTime: "Play time", never: "Never", noResults: "No apps found.",
  offline: "Offline: showing the saved list.", desktopShortcut: "Desktop shortcut", menuShortcut: "Start menu entry",
  openFolder: "Show files", autoUpdateApp: "Automatic updates", followGlobal: "Like all apps", on: "On", off: "Off",
  confirmUninstall: "Remove {name}?", confirmInstallLink: "Install {name} {v}?", yes: "Yes", no: "No", close: "Close",
  storeReady: "Bytestore {v} is ready", updateRestart: "Update and restart", waitingDownloads: "Waits for downloads to finish",
  checkUpdates: "Check for updates", upToDate: "Bytestore is up to date", checking: "Checking…",
  general: "General", language: "Language", auto: "Automatic", theme: "Theme", system: "System", light: "Light", dark: "Dark",
  material: "Window", glass: "Glass", solid: "Solid", accent: "Accent color", brand: "Bytestore blue", installsSection: "Installs",
  installFolder: "Install folder", change: "Change", reset: "Reset", autoUpdates: "Install updates automatically",
  includeBeta: "Include beta versions", shortcutsOnInstall: "Add shortcuts when installing", hideWhileRunning: "Hide Bytestore while an app runs",
  startAtLogin: "Start at login", downloadsSection: "Downloads", wifiOnly: "Download only on Wi-Fi", speedLimit: "Speed limit",
  noLimit: "No limit", connections: "Connections per download", notifications: "Notifications", introVideo: "Intro video on start",
  data: "Your data", exportList: "Export my app list", importList: "Import an app list", importHint: "Paste a list exported from Bytestore.",
  imported: "{n} app(s) added to the queue.", exported: "List copied. Save it anywhere.", clearCache: "Clear cache", cacheCleared: "Cache cleared",
  showLogs: "Show logs", aboutSection: "About Bytestore", catalogFrom: "App list", privacyPolicy: "Privacy policy",
  unknownApps: "Allow Bytestore to install apps", unknownAppsHint: "Android asks once: turn on “Install unknown apps” for Bytestore.",
  openSettings: "Open settings", skip: "Skip", back: "Back", eta: "{t} left", appsCount: "{n} apps", gb: "GB", mb: "MB",
  close2: "Close the app first.", runningNow: "Running", keyboardHint: "Press / to search",
  prev: "Previous", next: "Next", skipToContent: "Skip to content", copy: "Copy", importBtn: "Import", refresh: "Refresh",
  done: "Done", verifying: "Checking the file…", storeDownloading: "Downloading the update…", restarting: "Restarting…",
  updateError: "Could not check for updates.", srcNetwork: "Online", srcCache: "Saved", srcBundled: "Built in",
  launches: "Opened {n} times", lastPlayed: "Last opened", startedDownload: "Added to downloads", emptyCatalog: "The app list is empty for now.",
  accentCustom: "Color", seeOnSite: "Open on the website",
  emuTitle: "Android emulator", emuInstall: "Install on emulator", emuOn: "On emulator · {v}",
  emuRun: "Run on emulator", emuWaiting: "Starting the emulator…",
  emuIntro: "Android apps run on this computer inside an Android emulator.",
  emuOnly: "Android app: install it on an emulator below.",
  emuLooking: "Looking for emulators…", emuFind: "Find emulators", emuGetStudio: "Get Android Studio",
  emuNone: "No Android emulator found. Install Android Studio (free) and add a virtual phone in Device Manager. BlueStacks or LDPlayer work too: turn on ADB in their settings.",
  emuNoDevice: "No emulator is running. Start one, then press Find emulators.",
  emuPickStart: "Start a virtual phone:", emuStart: "Start {name}", emuStarting: "Starting {name}… This can take a minute.",
  emuBooting: "Starting up…", emuOffline: "Not responding", emuUnauthorized: "Allow USB debugging on the device",
  emuNotInstalled: "Not installed", emuKind: "Emulator", emuPhone: "Phone (USB)", emuToolsFound: "Emulator tools",
  emuSettingsIntro: "Use Android apps on this computer. Bytestore installs them on an emulator that is already here.",
  removed: "Removed.", emptyHere: "No apps for this device yet.", notForThis: "Not for this device. Works on: {list}.",
};
export type Key = keyof typeof en;

const sr: Record<Key, string> = {
  home: "Početna", categories: "Kategorije", library: "Biblioteka", updates: "Ažuriranja", downloads: "Preuzimanja",
  settings: "Podešavanja", search: "Pretraga", searchPlaceholder: "Pretraži aplikacije", discord: "Discord", discordHint: "Pridruži se zajednici",
  featured: "Izdvojeno", newApps: "Novo", updatedApps: "Nedavno ažurirano", allApps: "Sve aplikacije", seeAll: "Prikaži sve",
  install: "Instaliraj", open: "Otvori", play: "Igraj", update: "Ažuriraj", repair: "Popravi", uninstall: "Ukloni",
  notAvailable: "Nije za ovaj uređaj", openWeb: "Otvori u pregledaču", installing: "Instalira se…", queued: "Čeka…",
  waiting: "Čeka", paused: "Pauzirano", failed: "Nije uspelo", resume: "Nastavi", pause: "Pauziraj", cancel: "Otkaži", retry: "Pokušaj ponovo",
  share: "Podeli", copyLink: "Kopiraj link", linkCopied: "Link je kopiran", qrTitle: "Skeniraj da otvoriš na telefonu", more: "Još",
  about: "O aplikaciji", whatsNew: "Šta je novo", versions: "Sve verzije", info: "Informacije", screenshots: "Snimci ekrana",
  version: "Verzija", size: "Veličina", updatedOn: "Ažurirano", developer: "Programer", requires: "Zahteva", links: "Linkovi",
  website: "Sajt", source: "Izvorni kod", privacy: "Privatnost", installThis: "Instaliraj ovu verziju", installed: "Instalirano",
  current: "Trenutna", newest: "Najnovija", beta: "Beta", pinnedNote: "Ostaje na verziji {v}. Automatska ažuriranja su isključena za ovu aplikaciju.",
  goNewest: "Pređi na najnoviju", unknownVersion: "verzija nepoznata", foundOnDevice: "Pronađeno na uređaju",
  missingNote: "Fajlovi ove aplikacije nedostaju.", noUpdates: "Sve je ažurno.", updateAll: "Ažuriraj sve",
  noDownloads: "Ništa se ne preuzima.", clearFinished: "Očisti završeno", libraryEmpty: "Aplikacije koje instaliraš pojaviće se ovde.",
  recent: "Nedavno igrano", mostUsed: "Najkorišćenije", playTime: "Vreme igranja", never: "Nikad", noResults: "Nema aplikacija.",
  offline: "Bez interneta: prikazuje se sačuvana lista.", desktopShortcut: "Prečica na radnoj površini", menuShortcut: "Stavka u meniju",
  openFolder: "Prikaži fajlove", autoUpdateApp: "Automatska ažuriranja", followGlobal: "Kao sve aplikacije", on: "Uključeno", off: "Isključeno",
  confirmUninstall: "Ukloniti {name}?", confirmInstallLink: "Instalirati {name} {v}?", yes: "Da", no: "Ne", close: "Zatvori",
  storeReady: "Bytestore {v} je spreman", updateRestart: "Ažuriraj i restartuj", waitingDownloads: "Čeka da se preuzimanja završe",
  checkUpdates: "Proveri ažuriranja", upToDate: "Bytestore je ažuran", checking: "Proverava se…",
  general: "Opšte", language: "Jezik", auto: "Automatski", theme: "Tema", system: "Sistem", light: "Svetla", dark: "Tamna",
  material: "Prozor", glass: "Staklo", solid: "Puna boja", accent: "Boja naglaska", brand: "Bytestore plava", installsSection: "Instalacije",
  installFolder: "Folder za instalaciju", change: "Promeni", reset: "Vrati", autoUpdates: "Automatski instaliraj ažuriranja",
  includeBeta: "Uključi beta verzije", shortcutsOnInstall: "Dodaj prečice pri instalaciji", hideWhileRunning: "Sakrij Bytestore dok aplikacija radi",
  startAtLogin: "Pokreni pri prijavi", downloadsSection: "Preuzimanja", wifiOnly: "Preuzimaj samo preko Wi-Fi mreže", speedLimit: "Ograničenje brzine",
  noLimit: "Bez ograničenja", connections: "Veza po preuzimanju", notifications: "Obaveštenja", introVideo: "Uvodni video pri pokretanju",
  data: "Tvoji podaci", exportList: "Izvezi listu aplikacija", importList: "Uvezi listu aplikacija", importHint: "Nalepi listu izvezenu iz Bytestore-a.",
  imported: "Dodato u red: {n}.", exported: "Lista je kopirana. Sačuvaj je bilo gde.", clearCache: "Obriši keš", cacheCleared: "Keš je obrisan",
  showLogs: "Prikaži zapise", aboutSection: "O Bytestore-u", catalogFrom: "Lista aplikacija", privacyPolicy: "Politika privatnosti",
  unknownApps: "Dozvoli Bytestore-u da instalira aplikacije", unknownAppsHint: "Android pita jednom: uključi „Instaliraj nepoznate aplikacije“ za Bytestore.",
  openSettings: "Otvori podešavanja", skip: "Preskoči", back: "Nazad", eta: "još {t}", appsCount: "{n} aplikacija", gb: "GB", mb: "MB",
  close2: "Prvo zatvori aplikaciju.", runningNow: "Radi", keyboardHint: "Pritisni / za pretragu",
  prev: "Prethodno", next: "Sledeće", skipToContent: "Preskoči na sadržaj", copy: "Kopiraj", importBtn: "Uvezi", refresh: "Osveži",
  done: "Gotovo", verifying: "Proverava se fajl…", storeDownloading: "Preuzima se ažuriranje…", restarting: "Restartuje se…",
  updateError: "Provera ažuriranja nije uspela.", srcNetwork: "Na mreži", srcCache: "Sačuvana", srcBundled: "Ugrađena",
  launches: "Otvoreno {n} puta", lastPlayed: "Poslednji put", startedDownload: "Dodato u preuzimanja", emptyCatalog: "Lista aplikacija je za sada prazna.",
  accentCustom: "Boja", seeOnSite: "Otvori na sajtu",
  emuTitle: "Android emulator", emuInstall: "Instaliraj na emulator", emuOn: "Na emulatoru · {v}",
  emuRun: "Pokreni na emulatoru", emuWaiting: "Pokreće se emulator…",
  emuIntro: "Android aplikacije rade na ovom računaru u Android emulatoru.",
  emuOnly: "Android aplikacija: instaliraj je na emulator ispod.",
  emuLooking: "Traže se emulatori…", emuFind: "Nađi emulatore", emuGetStudio: "Preuzmi Android Studio",
  emuNone: "Nema Android emulatora. Instaliraj Android Studio (besplatan) i dodaj virtuelni telefon u Device Manager. Rade i BlueStacks i LDPlayer: uključi ADB u njihovim podešavanjima.",
  emuNoDevice: "Nijedan emulator nije pokrenut. Pokreni ga, pa pritisni Nađi emulatore.",
  emuPickStart: "Pokreni virtuelni telefon:", emuStart: "Pokreni {name}", emuStarting: "Pokreće se {name}… Može potrajati minut.",
  emuBooting: "Pokreće se…", emuOffline: "Ne odgovara", emuUnauthorized: "Dozvoli USB debugging na uređaju",
  emuNotInstalled: "Nije instalirana", emuKind: "Emulator", emuPhone: "Telefon (USB)", emuToolsFound: "Alati za emulator",
  emuSettingsIntro: "Koristi Android aplikacije na ovom računaru. Bytestore ih instalira na emulator koji već imaš.",
  removed: "Uklonjeno.", emptyHere: "Još nema aplikacija za ovaj uređaj.", notForThis: "Nije za ovaj uređaj. Radi na: {list}.",
};

let lang: "en" | "sr" = "en";

export function setLang(l: string) {
  lang = l === "sr" ? "sr" : "en";
  document.documentElement.lang = lang;
}
export function getLang() {
  return lang;
}
export function t(key: Key, vars?: Record<string, string | number>): string {
  let s = (lang === "sr" ? sr : en)[key] ?? en[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}
export function tx(text: Record<string, string> | undefined | null): string {
  if (!text) return "";
  return text[lang] || text.en || Object.values(text)[0] || "";
}
export function systemLang(locale: string | null | undefined): "en" | "sr" {
  return /^(sr|hr|bs|sh|cnr)/i.test(locale || "") ? "sr" : "en";
}
