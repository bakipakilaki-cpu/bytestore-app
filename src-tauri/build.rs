fn main() {
    // Every command the web view may call. Tauri turns this list into permissions, and
    // capabilities/default.json allows exactly these (the IPC allowlist).
    const COMMANDS: &[&str] = &[
        "get_state", "refresh", "install", "repair", "pause_job", "resume_job", "cancel_job",
        "clear_finished", "update_all", "uninstall", "launch", "set_settings", "set_app_prefs",
        "share_url", "qr_svg", "share_native", "export_list", "import_list", "read_logs",
        "clear_cache", "open_folder", "set_shortcut", "system_accent", "screen_insets", "check_store_update",
        "apply_store_update", "take_pending_link", "open_external", "install_permission",
        "app_resumed", "set_window_theme", "emu_refresh", "emu_install", "emu_launch",
        "emu_uninstall", "emu_start", "emu_run",
    ];
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
