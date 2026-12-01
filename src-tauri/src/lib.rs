mod db;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;

            let db_state = tauri::async_runtime::block_on(db::DbState::init(app_data_dir))
                .map_err(std::io::Error::other)?;

            app.manage(db_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db::db_select,
            db::db_execute,
            db::db_import_batch_tx,
            db::db_backup_zip,
            db::db_restore_zip,
            db::save_sku_image,
            db::delete_sku_image,
            db::get_app_data_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
