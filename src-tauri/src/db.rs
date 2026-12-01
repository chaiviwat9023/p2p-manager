//! SQLite database lifecycle, query/transaction commands, image helpers, and zip backup/restore.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use sqlx::sqlite::{
    SqliteArguments, SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions,
    SqliteRow, SqliteSynchronous,
};
use sqlx::{Column, Connection, Row, Sqlite, SqliteConnection, TypeInfo, ValueRef};
use tauri::State;
use tempfile::TempDir;
use tokio::sync::RwLock;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

/// Embedded initial SQLite migration (idempotent DDL, seed rows, and views).
pub const MIGRATION_001_SQL: &str = include_str!("../migrations/001_init.sql");

/// Current backup archive schema version.
pub const BACKUP_SCHEMA_VERSION: u32 = 1;

const DB_FILENAME: &str = "p2p-manager.db";
const IMAGES_DIRNAME: &str = "images";
const MANIFEST_FILENAME: &str = "manifest.json";

/// Application-wide database handle wrapping a single `sqlx::SqlitePool`.
///
/// Stored inside an `RwLock<Option<SqlitePool>>` so restore operations can cleanly
/// close all SQLite file handles before swapping database files (essential on Windows).
#[derive(Clone)]
pub struct DbState {
    pub pool: Arc<RwLock<Option<SqlitePool>>>,
    pub app_data_dir: PathBuf,
}

impl DbState {
    /// Initializes `app_data_dir`, creates `images/`, opens the SQLite pool, and runs migrations.
    pub async fn init(app_data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&app_data_dir)
            .map_err(|e| format!("Failed to create app data directory: {e}"))?;
        let images_dir = app_data_dir.join(IMAGES_DIRNAME);
        fs::create_dir_all(&images_dir)
            .map_err(|e| format!("Failed to create images directory: {e}"))?;

        let db_path = app_data_dir.join(DB_FILENAME);
        let pool = open_pool(&db_path).await?;

        Ok(Self {
            pool: Arc::new(RwLock::new(Some(pool))),
            app_data_dir,
        })
    }

    pub fn db_path(&self) -> PathBuf {
        self.app_data_dir.join(DB_FILENAME)
    }

    pub fn images_dir(&self) -> PathBuf {
        self.app_data_dir.join(IMAGES_DIRNAME)
    }
}

/// Result returned by `db_execute`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExecuteResult {
    pub rows_affected: u64,
    pub last_insert_rowid: i64,
}

/// Input payload for `db_import_batch_tx`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportBatchInput {
    #[serde(default = "default_source_type")]
    pub source_type: String,
    pub channel: String,
    pub period_label: String,
    pub filename: Option<String>,
    #[serde(default = "default_flag_one", deserialize_with = "deserialize_flag")]
    pub affects_stock: i64,
    pub imported_at: Option<String>,
    pub lines: Vec<ImportSaleLineInput>,
}

/// Single parsed/normalized marketplace order line inside `ImportBatchInput`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportSaleLineInput {
    pub order_id: String,
    pub line_key: String,
    pub external_line_id: Option<String>,
    pub order_date: Option<String>,
    pub order_status_raw: String,
    #[serde(deserialize_with = "deserialize_flag")]
    pub is_cancelled: i64,
    pub seller_sku_raw: Option<String>,
    pub product_name_raw: String,
    pub variation_raw: Option<String>,
    pub parsed_code: Option<String>,
    #[serde(default = "default_pattern")]
    pub parsed_pattern: String,
    pub quantity: i64,
    #[serde(default)]
    pub returned_qty: i64,
    pub net_quantity: i64,
    pub product_id: Option<i64>,
    pub stock_sku_id: Option<i64>,
    pub unit_cost_snapshot: Option<f64>,
    #[serde(default, deserialize_with = "deserialize_flag")]
    pub manual_product_override: i64,
    #[serde(default, deserialize_with = "deserialize_flag")]
    pub manual_color_override: i64,
    pub net_revenue: Option<f64>,
    pub platform_fees: Option<f64>,
    #[serde(default = "default_currency")]
    pub currency: String,
}

/// Result returned by `db_import_batch_tx`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportBatchResult {
    pub batch_id: i64,
    pub row_count: i64,
    pub inserted_count: i64,
    pub updated_count: i64,
}

/// Metadata stored in `manifest.json` inside backup `.zip` archives.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackupManifest {
    pub schema_version: u32,
    pub exported_at: String,
}

/// Result returned by `db_backup_zip`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackupResult {
    pub dest_zip_path: String,
    pub manifest: BackupManifest,
    pub image_count: usize,
}

/// Result returned by `db_restore_zip`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RestoreResult {
    pub manifest: BackupManifest,
    pub restored_image_count: usize,
}

fn default_source_type() -> String {
    "xlsx_upload".to_string()
}

fn default_flag_one() -> i64 {
    1
}

fn default_pattern() -> String {
    "(none)".to_string()
}

fn default_currency() -> String {
    "THB".to_string()
}

/// Accepts either JSON boolean (`true`/`false`) or integer (`1`/`0`) for SQLite flag columns.
fn deserialize_flag<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: Deserializer<'de>,
{
    let val = Value::deserialize(deserializer)?;
    match val {
        Value::Bool(b) => Ok(if b { 1 } else { 0 }),
        Value::Number(n) => match n.as_i64() {
            Some(0) => Ok(0),
            Some(1) => Ok(1),
            _ => Err(serde::de::Error::custom(
                "flag integer must be 0 or 1",
            )),
        },
        _ => Err(serde::de::Error::custom(
            "expected boolean or 0/1 integer flag",
        )),
    }
}

/// Opens a SQLite connection pool configured for WAL + foreign keys and runs `001_init.sql`.
pub async fn open_pool(db_path: &Path) -> Result<SqlitePool, String> {
    if let Some(parent) = db_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create database parent directory: {e}"))?;
    }

    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await
        .map_err(|e| format!("Failed to open SQLite pool: {e}"))?;

    run_migrations(&pool).await?;
    Ok(pool)
}

/// Executes `001_init.sql` idempotently.
pub async fn run_migrations(pool: &SqlitePool) -> Result<(), String> {
    sqlx::raw_sql(MIGRATION_001_SQL)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to run migration 001_init.sql: {e}"))?;
    Ok(())
}

fn bind_json_params<'q>(
    mut query: sqlx::query::Query<'q, Sqlite, SqliteArguments<'q>>,
    params: &'q [Value],
) -> Result<sqlx::query::Query<'q, Sqlite, SqliteArguments<'q>>, String> {
    for param in params {
        query = match param {
            Value::Null => query.bind(Option::<String>::None),
            Value::Bool(b) => query.bind(if *b { 1_i64 } else { 0_i64 }),
            Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    query.bind(i)
                } else if let Some(u) = n.as_u64() {
                    if u <= i64::MAX as u64 {
                        query.bind(u as i64)
                    } else {
                        query.bind(u as f64)
                    }
                } else if let Some(f) = n.as_f64() {
                    query.bind(f)
                } else {
                    return Err("Unsupported numeric parameter".to_string());
                }
            }
            Value::String(s) => query.bind(s.as_str()),
            Value::Array(_) | Value::Object(_) => {
                return Err("Unsupported SQL parameter type (array/object)".to_string());
            }
        };
    }
    Ok(query)
}

fn row_to_json_map(row: &SqliteRow) -> Result<Map<String, Value>, String> {
    let mut map = Map::new();
    for col in row.columns() {
        let ordinal = col.ordinal();
        let name = col.name().to_string();
        let raw = row
            .try_get_raw(ordinal)
            .map_err(|e| format!("Failed to read column '{name}': {e}"))?;

        let value = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "NULL" => Value::Null,
                "INTEGER" => {
                    let v: i64 = row
                        .try_get(ordinal)
                        .map_err(|e| format!("Failed to decode INTEGER column '{name}': {e}"))?;
                    Value::Number(v.into())
                }
                "REAL" => {
                    let v: f64 = row
                        .try_get(ordinal)
                        .map_err(|e| format!("Failed to decode REAL column '{name}': {e}"))?;
                    serde_json::Number::from_f64(v)
                        .map(Value::Number)
                        .ok_or_else(|| format!("Non-finite float in column '{name}'"))?
                }
                "TEXT" => {
                    let v: String = row
                        .try_get(ordinal)
                        .map_err(|e| format!("Failed to decode TEXT column '{name}': {e}"))?;
                    Value::String(v)
                }
                "BLOB" => {
                    let v: Vec<u8> = row
                        .try_get(ordinal)
                        .map_err(|e| format!("Failed to decode BLOB column '{name}': {e}"))?;
                    Value::Array(v.into_iter().map(Value::from).collect())
                }
                _ => {
                    if let Ok(v) = row.try_get::<i64, _>(ordinal) {
                        Value::Number(v.into())
                    } else if let Ok(v) = row.try_get::<f64, _>(ordinal) {
                        serde_json::Number::from_f64(v)
                            .map(Value::Number)
                            .unwrap_or(Value::Null)
                    } else if let Ok(v) = row.try_get::<String, _>(ordinal) {
                        Value::String(v)
                    } else {
                        let v: Vec<u8> = row
                            .try_get(ordinal)
                            .map_err(|e| format!("Failed to decode column '{name}': {e}"))?;
                        Value::Array(v.into_iter().map(Value::from).collect())
                    }
                }
            }
        };

        map.insert(name, value);
    }
    Ok(map)
}

/// Core SELECT helper returning JSON row maps.
pub async fn select_rows(
    pool: &SqlitePool,
    sql: &str,
    params: &[Value],
) -> Result<Vec<Map<String, Value>>, String> {
    let query = bind_json_params(sqlx::query(sql), params)?;
    let rows = query
        .fetch_all(pool)
        .await
        .map_err(|e| format!("SQL select error: {e}"))?;

    let mut result = Vec::with_capacity(rows.len());
    for row in &rows {
        result.push(row_to_json_map(row)?);
    }
    Ok(result)
}

/// Core write statement helper returning `rows_affected` and `last_insert_rowid`.
pub async fn execute_stmt(
    pool: &SqlitePool,
    sql: &str,
    params: &[Value],
) -> Result<ExecuteResult, String> {
    let query = bind_json_params(sqlx::query(sql), params)?;
    let res = query
        .execute(pool)
        .await
        .map_err(|e| format!("SQL execute error: {e}"))?;

    Ok(ExecuteResult {
        rows_affected: res.rows_affected(),
        last_insert_rowid: res.last_insert_rowid(),
    })
}

/// Atomically inserts an `import_batches` row and upserts all `sale_lines` inside one SQLite transaction.
///
/// Preserves manual Needs-Attention overrides (`manual_product_override = 1` keeps
/// `product_id` and `unit_cost_snapshot`; `manual_color_override = 1` keeps `stock_sku_id`).
pub async fn import_batch_tx(
    pool: &SqlitePool,
    input: &ImportBatchInput,
) -> Result<ImportBatchResult, String> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Failed to begin import transaction: {e}"))?;

    let row_count = input.lines.len() as i64;
    let batch_row = sqlx::query(
        r#"
        INSERT INTO import_batches (
            source_type,
            channel,
            period_label,
            filename,
            affects_stock,
            row_count,
            imported_at
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, COALESCE(?7, datetime('now')))
        RETURNING id
        "#,
    )
    .bind(&input.source_type)
    .bind(&input.channel)
    .bind(&input.period_label)
    .bind(&input.filename)
    .bind(input.affects_stock)
    .bind(row_count)
    .bind(&input.imported_at)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| format!("Failed to insert import_batch: {e}"))?;

    let batch_id: i64 = batch_row
        .try_get("id")
        .map_err(|e| format!("Failed to read inserted batch id: {e}"))?;

    let mut inserted_count: i64 = 0;
    let mut updated_count: i64 = 0;

    for line in &input.lines {
        let upsert_row = sqlx::query(
            r#"
            INSERT INTO sale_lines (
                created_batch_id,
                last_batch_id,
                channel,
                order_id,
                line_key,
                external_line_id,
                order_date,
                order_status_raw,
                is_cancelled,
                seller_sku_raw,
                product_name_raw,
                variation_raw,
                parsed_code,
                parsed_pattern,
                quantity,
                returned_qty,
                net_quantity,
                product_id,
                stock_sku_id,
                unit_cost_snapshot,
                manual_product_override,
                manual_color_override,
                net_revenue,
                platform_fees,
                currency
            )
            VALUES (
                ?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24
            )
            ON CONFLICT(channel, order_id, line_key) DO UPDATE SET
                last_batch_id = excluded.last_batch_id,
                external_line_id = COALESCE(excluded.external_line_id, sale_lines.external_line_id),
                order_date = excluded.order_date,
                order_status_raw = excluded.order_status_raw,
                is_cancelled = excluded.is_cancelled,
                seller_sku_raw = excluded.seller_sku_raw,
                product_name_raw = excluded.product_name_raw,
                variation_raw = excluded.variation_raw,
                parsed_code = excluded.parsed_code,
                parsed_pattern = excluded.parsed_pattern,
                quantity = excluded.quantity,
                returned_qty = excluded.returned_qty,
                net_quantity = excluded.net_quantity,
                product_id = CASE
                    WHEN sale_lines.manual_product_override = 1 THEN sale_lines.product_id
                    ELSE excluded.product_id
                END,
                unit_cost_snapshot = CASE
                    WHEN sale_lines.manual_product_override = 1 THEN sale_lines.unit_cost_snapshot
                    ELSE excluded.unit_cost_snapshot
                END,
                stock_sku_id = CASE
                    WHEN sale_lines.manual_color_override = 1 THEN sale_lines.stock_sku_id
                    ELSE excluded.stock_sku_id
                END,
                manual_product_override = sale_lines.manual_product_override,
                manual_color_override = sale_lines.manual_color_override,
                net_revenue = COALESCE(excluded.net_revenue, sale_lines.net_revenue),
                platform_fees = COALESCE(excluded.platform_fees, sale_lines.platform_fees),
                currency = excluded.currency,
                updated_at = datetime('now')
            RETURNING (created_batch_id = ?1) AS was_inserted
            "#,
        )
        .bind(batch_id)
        .bind(&input.channel)
        .bind(&line.order_id)
        .bind(&line.line_key)
        .bind(&line.external_line_id)
        .bind(&line.order_date)
        .bind(&line.order_status_raw)
        .bind(line.is_cancelled)
        .bind(&line.seller_sku_raw)
        .bind(&line.product_name_raw)
        .bind(&line.variation_raw)
        .bind(&line.parsed_code)
        .bind(&line.parsed_pattern)
        .bind(line.quantity)
        .bind(line.returned_qty)
        .bind(line.net_quantity)
        .bind(line.product_id)
        .bind(line.stock_sku_id)
        .bind(line.unit_cost_snapshot)
        .bind(line.manual_product_override)
        .bind(line.manual_color_override)
        .bind(line.net_revenue)
        .bind(line.platform_fees)
        .bind(&line.currency)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            format!(
                "Failed to upsert sale_line ({}, {}): {e}",
                line.order_id, line.line_key
            )
        })?;

        let was_inserted: i64 = upsert_row
            .try_get("was_inserted")
            .map_err(|e| format!("Failed to read upsert status: {e}"))?;
        if was_inserted == 1 {
            inserted_count += 1;
        } else {
            updated_count += 1;
        }
    }

    tx.commit()
        .await
        .map_err(|e| format!("Failed to commit import transaction: {e}"))?;

    Ok(ImportBatchResult {
        batch_id,
        row_count,
        inserted_count,
        updated_count,
    })
}

/// Creates a consistent `.zip` backup containing `manifest.json`, `p2p-manager.db` (via `VACUUM INTO`), and `images/`.
pub async fn backup_zip_core(
    pool: &SqlitePool,
    images_dir: &Path,
    dest_zip_path: &Path,
) -> Result<BackupResult, String> {
    if let Some(parent) = dest_zip_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create backup destination directory: {e}"))?;
        }
    }

    let snapshot_dir =
        TempDir::new().map_err(|e| format!("Failed to create temp directory for backup: {e}"))?;
    let snapshot_db_path = snapshot_dir.path().join(DB_FILENAME);
    let snapshot_db_str = snapshot_db_path
        .to_str()
        .ok_or_else(|| "Snapshot path is not valid UTF-8".to_string())?
        .to_string();

    sqlx::query("VACUUM INTO ?1")
        .bind(&snapshot_db_str)
        .execute(pool)
        .await
        .map_err(|e| format!("VACUUM INTO snapshot failed: {e}"))?;

    let manifest = BackupManifest {
        schema_version: BACKUP_SCHEMA_VERSION,
        exported_at: Utc::now().to_rfc3339(),
    };

    let images_dir_owned = images_dir.to_path_buf();
    let dest_zip_owned = dest_zip_path.to_path_buf();
    let manifest_clone = manifest.clone();

    let image_count = tokio::task::spawn_blocking(move || {
        write_backup_zip_sync(
            &snapshot_db_path,
            &images_dir_owned,
            &dest_zip_owned,
            &manifest_clone,
        )
    })
    .await
    .map_err(|e| format!("Backup packaging task failed: {e}"))??;

    // Keep snapshot_dir alive until spawn_blocking completes.
    drop(snapshot_dir);

    Ok(BackupResult {
        dest_zip_path: dest_zip_path.to_string_lossy().to_string(),
        manifest,
        image_count,
    })
}

fn write_backup_zip_sync(
    snapshot_db_path: &Path,
    images_dir: &Path,
    dest_zip_path: &Path,
    manifest: &BackupManifest,
) -> Result<usize, String> {
    let parent_dir = dest_zip_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));

    let temp_zip = tempfile::Builder::new()
        .prefix(".p2p_backup_")
        .suffix(".zip.tmp")
        .tempfile_in(parent_dir)
        .map_err(|e| format!("Failed to create temporary backup zip: {e}"))?;

    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    let dir_options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .unix_permissions(0o755);

    let mut image_count: usize = 0;

    {
        let file = temp_zip
            .reopen()
            .map_err(|e| format!("Failed to open temporary backup zip: {e}"))?;
        let mut writer = ZipWriter::new(file);

        // 1. manifest.json
        let manifest_bytes = serde_json::to_vec_pretty(manifest)
            .map_err(|e| format!("Failed to serialize manifest.json: {e}"))?;
        writer
            .start_file(MANIFEST_FILENAME, options)
            .map_err(|e| format!("Failed to start manifest.json in zip: {e}"))?;
        writer
            .write_all(&manifest_bytes)
            .map_err(|e| format!("Failed to write manifest.json to zip: {e}"))?;

        // 2. p2p-manager.db
        writer
            .start_file(DB_FILENAME, options)
            .map_err(|e| format!("Failed to start {DB_FILENAME} in zip: {e}"))?;
        let mut db_file = File::open(snapshot_db_path)
            .map_err(|e| format!("Failed to open DB snapshot for zipping: {e}"))?;
        io::copy(&mut db_file, &mut writer)
            .map_err(|e| format!("Failed to write {DB_FILENAME} to zip: {e}"))?;

        // 3. images/
        writer
            .add_directory(format!("{IMAGES_DIRNAME}/"), dir_options)
            .map_err(|e| format!("Failed to add images/ directory to zip: {e}"))?;

        if images_dir.exists() {
            image_count = add_dir_files_to_zip(&mut writer, images_dir, Path::new(IMAGES_DIRNAME), options)?;
        }

        writer
            .finish()
            .map_err(|e| format!("Failed to finalize backup zip: {e}"))?;
    }

    if dest_zip_path.exists() {
        fs::remove_file(dest_zip_path)
            .map_err(|e| format!("Failed to replace existing backup zip: {e}"))?;
    }
    temp_zip
        .persist(dest_zip_path)
        .map_err(|e| format!("Failed to persist backup zip to destination: {}", e.error))?;

    Ok(image_count)
}

fn add_dir_files_to_zip<W: Write + io::Seek>(
    writer: &mut ZipWriter<W>,
    src_dir: &Path,
    zip_prefix: &Path,
    options: SimpleFileOptions,
) -> Result<usize, String> {
    let mut count = 0;
    let mut entries: Vec<_> = fs::read_dir(src_dir)
        .map_err(|e| format!("Failed to read images directory: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read directory entry: {e}"))?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let path = entry.path();
        let file_name = entry.file_name();
        let rel_zip_path = zip_prefix.join(&file_name);
        let zip_name = path_to_forward_slashes(&rel_zip_path);

        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to inspect file type: {e}"))?;
        if file_type.is_dir() {
            count += add_dir_files_to_zip(writer, &path, &rel_zip_path, options)?;
        } else if file_type.is_file() {
            writer
                .start_file(&zip_name, options)
                .map_err(|e| format!("Failed to add '{zip_name}' to zip: {e}"))?;
            let mut f =
                File::open(&path).map_err(|e| format!("Failed to open '{}': {e}", path.display()))?;
            io::copy(&mut f, writer)
                .map_err(|e| format!("Failed to write '{zip_name}' to zip: {e}"))?;
            count += 1;
        }
    }
    Ok(count)
}

fn path_to_forward_slashes(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Safely extracts and validates a `.zip` backup, closes the active `SqlitePool`,
/// removes stale `-wal`/`-shm` sidecars, swaps DB & `images/` atomically (with rollback on error),
/// and reopens the `SqlitePool`.
pub async fn restore_zip_core(
    state: &DbState,
    src_zip_path: &Path,
) -> Result<RestoreResult, String> {
    if !src_zip_path.is_file() {
        return Err(format!(
            "Backup file does not exist: {}",
            src_zip_path.display()
        ));
    }

    let src_owned = src_zip_path.to_path_buf();
    let (extract_dir, manifest, restored_image_count) =
        tokio::task::spawn_blocking(move || extract_and_validate_zip_sync(&src_owned))
            .await
            .map_err(|e| format!("Restore extraction task failed: {e}"))??;

    let extracted_db = extract_dir.path().join(DB_FILENAME);
    validate_extracted_sqlite_db(&extracted_db).await?;

    let extracted_images = extract_dir.path().join(IMAGES_DIRNAME);

    // Acquire exclusive pool lock so no queries run while files are closed and swapped.
    let mut pool_guard = state.pool.write().await;

    if let Some(old_pool) = pool_guard.take() {
        old_pool.close().await;
    }

    let live_db = state.db_path();
    let live_images = state.images_dir();

    // Delete stale WAL/SHM/journal sidecar files before swapping.
    if let Err(e) = remove_sqlite_sidecars(&live_db) {
        // Attempt to restore previous pool availability before returning error.
        if live_db.exists() {
            if let Ok(reopened) = open_pool(&live_db).await {
                *pool_guard = Some(reopened);
            }
        }
        return Err(e);
    }

    match swap_and_reopen_atomic(
        &state.app_data_dir,
        &live_db,
        &live_images,
        &extracted_db,
        &extracted_images,
    )
    .await
    {
        Ok(new_pool) => {
            *pool_guard = Some(new_pool);
            Ok(RestoreResult {
                manifest,
                restored_image_count,
            })
        }
        Err(swap_err) => {
            // Attempt to reopen the rolled-back database so the app remains usable.
            if live_db.exists() {
                if let Ok(reopened) = open_pool(&live_db).await {
                    *pool_guard = Some(reopened);
                }
            }
            Err(swap_err)
        }
    }
}

fn extract_and_validate_zip_sync(
    src_zip_path: &Path,
) -> Result<(TempDir, BackupManifest, usize), String> {
    let extract_dir =
        TempDir::new().map_err(|e| format!("Failed to create temp extraction directory: {e}"))?;

    let file =
        File::open(src_zip_path).map_err(|e| format!("Failed to open backup zip: {e}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|e| format!("Invalid backup zip archive: {e}"))?;

    let mut image_count: usize = 0;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Failed to read zip entry #{i}: {e}"))?;

        let raw_name = entry.name().to_string();
        // Reject any path traversal or non-normalized path upfront.
        let enclosed = entry.enclosed_name().ok_or_else(|| {
            format!("Rejected unsafe path traversal entry in zip archive: '{raw_name}'")
        })?;

        if raw_name.contains("..") {
            return Err(format!(
                "Rejected unsafe path traversal entry in zip archive: '{raw_name}'"
            ));
        }

        let mut clean_rel = PathBuf::new();
        for comp in enclosed.components() {
            match comp {
                Component::Normal(part) => clean_rel.push(part),
                _ => {
                    return Err(format!(
                        "Rejected non-relative path entry in zip archive: '{raw_name}'"
                    ));
                }
            }
        }

        if clean_rel.as_os_str().is_empty() {
            continue;
        }

        let out_path = extract_dir.path().join(&clean_rel);

        if entry.is_dir() {
            fs::create_dir_all(&out_path)
                .map_err(|e| format!("Failed to create extracted directory '{raw_name}': {e}"))?;
        } else {
            // Skip symbolic links if present in a crafted zip.
            if entry.is_symlink() {
                return Err(format!(
                    "Rejected symlink entry in backup archive: '{raw_name}'"
                ));
            }
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| {
                    format!("Failed to create parent directory for '{raw_name}': {e}")
                })?;
            }
            let mut out_file = File::create(&out_path)
                .map_err(|e| format!("Failed to create extracted file '{raw_name}': {e}"))?;
            io::copy(&mut entry, &mut out_file)
                .map_err(|e| format!("Failed to extract file '{raw_name}': {e}"))?;

            if clean_rel.starts_with(IMAGES_DIRNAME) {
                image_count += 1;
            }
        }
    }

    // Validate manifest.json
    let manifest_path = extract_dir.path().join(MANIFEST_FILENAME);
    if !manifest_path.is_file() {
        return Err("Backup archive is missing manifest.json".to_string());
    }
    let mut manifest_raw = String::new();
    File::open(&manifest_path)
        .and_then(|mut f| f.read_to_string(&mut manifest_raw))
        .map_err(|e| format!("Failed to read manifest.json: {e}"))?;

    let manifest: BackupManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("Invalid manifest.json format: {e}"))?;

    if manifest.schema_version != BACKUP_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported backup schema_version {} (expected {})",
            manifest.schema_version, BACKUP_SCHEMA_VERSION
        ));
    }
    if manifest.exported_at.trim().is_empty() {
        return Err("Backup manifest.json has empty exported_at timestamp".to_string());
    }

    // Validate p2p-manager.db presence
    let extracted_db = extract_dir.path().join(DB_FILENAME);
    let db_meta = fs::metadata(&extracted_db)
        .map_err(|_| format!("Backup archive is missing {DB_FILENAME}"))?;
    if !db_meta.is_file() || db_meta.len() == 0 {
        return Err(format!("Backup {DB_FILENAME} is empty or not a regular file"));
    }

    Ok((extract_dir, manifest, image_count))
}

async fn validate_extracted_sqlite_db(extracted_db: &Path) -> Result<(), String> {
    let options = SqliteConnectOptions::new()
        .filename(extracted_db)
        .read_only(true);
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| format!("Restored file is not a valid SQLite database: {e}"))?;

    let integrity_row = sqlx::query("PRAGMA integrity_check;")
        .fetch_one(&mut conn)
        .await
        .map_err(|e| format!("Failed to run PRAGMA integrity_check: {e}"))?;
    let integrity_status: String = integrity_row
        .try_get(0)
        .map_err(|e| format!("Failed to read PRAGMA integrity_check output: {e}"))?;

    if integrity_status.to_lowercase() != "ok" {
        let _ = conn.close().await;
        return Err(format!(
            "SQLite integrity check failed: {integrity_status}"
        ));
    }

    let table_count_row = sqlx::query(
        r#"
        SELECT COUNT(*) AS cnt
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN ('products', 'stock_skus', 'import_batches', 'sale_lines', 'stock_movements')
        "#,
    )
    .fetch_one(&mut conn)
    .await
    .map_err(|e| format!("Failed to verify schema tables in backup DB: {e}"))?;

    let table_count: i64 = table_count_row
        .try_get("cnt")
        .map_err(|e| format!("Failed to read schema table count: {e}"))?;

    conn.close()
        .await
        .map_err(|e| format!("Failed to close validation DB connection: {e}"))?;

    if table_count < 5 {
        return Err(
            "Backup database does not contain expected P2P Manager schema tables".to_string(),
        );
    }

    Ok(())
}

fn remove_sqlite_sidecars(db_path: &Path) -> Result<(), String> {
    let base = db_path.to_string_lossy();
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = PathBuf::from(format!("{base}{suffix}"));
        if sidecar.exists() {
            fs::remove_file(&sidecar).map_err(|e| {
                format!(
                    "Failed to delete stale SQLite sidecar '{}': {e}",
                    sidecar.display()
                )
            })?;
        }
    }
    Ok(())
}

async fn swap_and_reopen_atomic(
    app_data_dir: &Path,
    live_db: &Path,
    live_images: &Path,
    extracted_db: &Path,
    extracted_images: &Path,
) -> Result<SqlitePool, String> {
    // Stage extracted files inside app_data_dir first so final renames happen on the same filesystem.
    let staging_dir = tempfile::Builder::new()
        .prefix(".restore_stage_")
        .tempdir_in(app_data_dir)
        .map_err(|e| format!("Failed to create restore staging directory: {e}"))?;
    let rollback_dir = tempfile::Builder::new()
        .prefix(".restore_rollback_")
        .tempdir_in(app_data_dir)
        .map_err(|e| format!("Failed to create restore rollback directory: {e}"))?;

    let staged_db = staging_dir.path().join(DB_FILENAME);
    fs::copy(extracted_db, &staged_db)
        .map_err(|e| format!("Failed to stage restored database: {e}"))?;

    let staged_images = staging_dir.path().join(IMAGES_DIRNAME);
    if extracted_images.is_dir() {
        copy_dir_recursive(extracted_images, &staged_images)?;
    } else {
        fs::create_dir_all(&staged_images)
            .map_err(|e| format!("Failed to create staged images directory: {e}"))?;
    }

    let rollback_db = rollback_dir.path().join(DB_FILENAME);
    let rollback_images = rollback_dir.path().join(IMAGES_DIRNAME);

    let had_live_db = live_db.exists();
    let had_live_images = live_images.exists();

    if had_live_db {
        fs::rename(live_db, &rollback_db)
            .map_err(|e| format!("Failed to move existing database to rollback: {e}"))?;
    }
    if had_live_images {
        if let Err(e) = fs::rename(live_images, &rollback_images) {
            if had_live_db {
                let _ = fs::rename(&rollback_db, live_db);
            }
            return Err(format!("Failed to move existing images to rollback: {e}"));
        }
    }

    let swap_result: Result<(), String> = (|| {
        fs::rename(&staged_db, live_db)
            .map_err(|e| format!("Failed to move staged database into place: {e}"))?;
        fs::rename(&staged_images, live_images)
            .map_err(|e| format!("Failed to move staged images into place: {e}"))?;
        Ok(())
    })();

    if let Err(err) = swap_result {
        rollback_files(
            live_db,
            live_images,
            &rollback_db,
            &rollback_images,
            had_live_db,
            had_live_images,
        );
        return Err(err);
    }

    match open_pool(live_db).await {
        Ok(pool) => Ok(pool),
        Err(open_err) => {
            rollback_files(
                live_db,
                live_images,
                &rollback_db,
                &rollback_images,
                had_live_db,
                had_live_images,
            );
            Err(format!("Failed to reopen restored database: {open_err}"))
        }
    }
}

fn rollback_files(
    live_db: &Path,
    live_images: &Path,
    rollback_db: &Path,
    rollback_images: &Path,
    had_live_db: bool,
    had_live_images: bool,
) {
    let _ = remove_sqlite_sidecars(live_db);
    if live_db.exists() {
        let _ = fs::remove_file(live_db);
    }
    if live_images.exists() {
        let _ = fs::remove_dir_all(live_images);
    }
    if had_live_db && rollback_db.exists() {
        let _ = fs::rename(rollback_db, live_db);
    }
    if had_live_images && rollback_images.exists() {
        let _ = fs::rename(rollback_images, live_images);
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst)
        .map_err(|e| format!("Failed to create directory '{}': {e}", dst.display()))?;
    for entry in fs::read_dir(src)
        .map_err(|e| format!("Failed to read directory '{}': {e}", src.display()))?
    {
        let entry = entry.map_err(|e| format!("Failed to read entry: {e}"))?;
        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to inspect file type: {e}"))?;
        let target = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), &target)
                .map_err(|e| format!("Failed to copy '{}': {e}", target.display()))?;
        }
    }
    Ok(())
}

/// Saves WebP bytes for a `stock_skus.id` to `<appDataDir>/images/sku_<id>.webp`
/// and returns the relative path `'images/sku_<id>.webp'`.
pub fn save_sku_image_core(app_data_dir: &Path, sku_id: i64, bytes: &[u8]) -> Result<String, String> {
    if sku_id <= 0 {
        return Err("sku_id must be a positive integer".to_string());
    }
    if bytes.is_empty() {
        return Err("Image bytes must not be empty".to_string());
    }

    let images_dir = app_data_dir.join(IMAGES_DIRNAME);
    fs::create_dir_all(&images_dir)
        .map_err(|e| format!("Failed to create images directory: {e}"))?;

    let filename = format!("sku_{sku_id}.webp");
    let dest_path = images_dir.join(&filename);

    let mut temp_file = tempfile::Builder::new()
        .prefix(".sku_img_")
        .suffix(".webp.tmp")
        .tempfile_in(&images_dir)
        .map_err(|e| format!("Failed to create temp image file: {e}"))?;
    temp_file
        .write_all(bytes)
        .map_err(|e| format!("Failed to write image bytes: {e}"))?;
    temp_file
        .flush()
        .map_err(|e| format!("Failed to flush image bytes: {e}"))?;

    if dest_path.exists() {
        fs::remove_file(&dest_path)
            .map_err(|e| format!("Failed to replace existing SKU image: {e}"))?;
    }
    temp_file
        .persist(&dest_path)
        .map_err(|e| format!("Failed to save SKU image: {}", e.error))?;

    Ok(format!("{IMAGES_DIRNAME}/{filename}"))
}

/// Safely deletes an image stored under `<appDataDir>/images/` given its relative path.
pub fn delete_sku_image_core(app_data_dir: &Path, rel_path: &str) -> Result<(), String> {
    let normalized = rel_path.replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Err("Image relative path must not be empty".to_string());
    }

    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return Err("Absolute image paths are not allowed".to_string());
    }

    let mut parts = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(s) => parts.push(s.to_string_lossy().to_string()),
            _ => return Err(format!("Unsafe image relative path: '{rel_path}'")),
        }
    }

    if parts.len() < 2 || parts[0] != IMAGES_DIRNAME {
        return Err(format!(
            "Image relative path must stay inside '{IMAGES_DIRNAME}/': '{rel_path}'"
        ));
    }

    let target = app_data_dir.join(parts.join("/"));
    match fs::remove_file(&target) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Failed to delete image '{}': {e}", target.display())),
    }
}

// ---------------------------------------------------------------------------
// Tauri Command Handlers
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn db_select(
    state: State<'_, DbState>,
    sql: String,
    params: Option<Vec<Value>>,
) -> Result<Vec<Map<String, Value>>, String> {
    let guard = state.pool.read().await;
    let pool = guard
        .as_ref()
        .ok_or_else(|| "Database connection pool is not initialized".to_string())?;
    select_rows(pool, &sql, params.as_deref().unwrap_or(&[])).await
}

#[tauri::command]
pub async fn db_execute(
    state: State<'_, DbState>,
    sql: String,
    params: Option<Vec<Value>>,
) -> Result<ExecuteResult, String> {
    let guard = state.pool.read().await;
    let pool = guard
        .as_ref()
        .ok_or_else(|| "Database connection pool is not initialized".to_string())?;
    execute_stmt(pool, &sql, params.as_deref().unwrap_or(&[])).await
}

#[tauri::command]
pub async fn db_import_batch_tx(
    state: State<'_, DbState>,
    input: ImportBatchInput,
) -> Result<ImportBatchResult, String> {
    let guard = state.pool.read().await;
    let pool = guard
        .as_ref()
        .ok_or_else(|| "Database connection pool is not initialized".to_string())?;
    import_batch_tx(pool, &input).await
}

#[tauri::command]
pub async fn db_backup_zip(
    state: State<'_, DbState>,
    dest_zip_path: String,
) -> Result<BackupResult, String> {
    let guard = state.pool.read().await;
    let pool = guard
        .as_ref()
        .ok_or_else(|| "Database connection pool is not initialized".to_string())?;
    backup_zip_core(pool, &state.images_dir(), Path::new(&dest_zip_path)).await
}

#[tauri::command]
pub async fn db_restore_zip(
    state: State<'_, DbState>,
    src_zip_path: String,
) -> Result<RestoreResult, String> {
    restore_zip_core(&state, Path::new(&src_zip_path)).await
}

#[tauri::command]
pub async fn save_sku_image(
    state: State<'_, DbState>,
    sku_id: i64,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let app_data_dir = state.app_data_dir.clone();
    tokio::task::spawn_blocking(move || save_sku_image_core(&app_data_dir, sku_id, &bytes))
        .await
        .map_err(|e| format!("Failed to run image save task: {e}"))?
}

#[tauri::command]
pub async fn delete_sku_image(
    state: State<'_, DbState>,
    rel_path: String,
) -> Result<(), String> {
    let app_data_dir = state.app_data_dir.clone();
    tokio::task::spawn_blocking(move || delete_sku_image_core(&app_data_dir, &rel_path))
        .await
        .map_err(|e| format!("Failed to run image delete task: {e}"))?
}

#[tauri::command]
pub fn get_app_data_dir(state: State<'_, DbState>) -> Result<String, String> {
    Ok(state.app_data_dir.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Unit & Integration Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    async fn setup_test_state() -> (TempDir, DbState) {
        let dir = TempDir::new().expect("create temp dir");
        let state = DbState::init(dir.path().to_path_buf())
            .await
            .expect("init DbState");
        (dir, state)
    }

    async fn create_product_and_sku(
        pool: &SqlitePool,
        code: &str,
        pattern: &str,
        color: &str,
        unit_cost: Option<f64>,
    ) -> (i64, i64) {
        let prod_res = execute_stmt(
            pool,
            "INSERT INTO products (product_code, pattern, name, unit_cost, sale_price) VALUES (?1, ?2, ?3, ?4, ?5)",
            &[
                json!(code),
                json!(pattern),
                json!(format!("Product {code}")),
                unit_cost.map(|c| json!(c)).unwrap_or(Value::Null),
                json!(290.0),
            ],
        )
        .await
        .expect("insert product");
        let product_id = prod_res.last_insert_rowid;

        let sku_res = execute_stmt(
            pool,
            "INSERT INTO stock_skus (product_id, color) VALUES (?1, ?2)",
            &[json!(product_id), json!(color)],
        )
        .await
        .expect("insert stock_sku");
        (product_id, sku_res.last_insert_rowid)
    }

    #[tokio::test]
    async fn test_migration_idempotency_seeds_and_pragmas() {
        let (_dir, state) = setup_test_state().await;
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();

        // Re-running 001_init.sql must succeed idempotently without duplicating seed rows.
        run_migrations(pool).await.expect("second migration run");

        // Verify PRAGMA foreign_keys = 1 and journal_mode = wal
        let fk_rows = select_rows(pool, "PRAGMA foreign_keys;", &[])
            .await
            .expect("pragma foreign_keys");
        assert_eq!(fk_rows[0]["foreign_keys"], json!(1));

        let wal_rows = select_rows(pool, "PRAGMA journal_mode;", &[])
            .await
            .expect("pragma journal_mode");
        assert_eq!(
            wal_rows[0]["journal_mode"]
                .as_str()
                .unwrap()
                .to_lowercase(),
            "wal"
        );

        // Verify seeded channels, patterns, colors
        let channels = select_rows(pool, "SELECT name FROM channels ORDER BY name", &[])
            .await
            .unwrap();
        let ch_names: Vec<&str> = channels
            .iter()
            .map(|r| r["name"].as_str().unwrap())
            .collect();
        assert_eq!(ch_names, vec!["Facebook", "Shopee", "TikTok"]);

        let patterns = select_rows(pool, "SELECT name FROM patterns ORDER BY name", &[])
            .await
            .unwrap();
        assert_eq!(patterns.len(), 5);
        for expected in ["(none)", "ช้าง", "ริ้ว", "ดอก", "พื้น"] {
            assert!(patterns.iter().any(|r| r["name"] == json!(expected)));
        }

        let colors = select_rows(pool, "SELECT name FROM colors ORDER BY name", &[])
            .await
            .unwrap();
        assert_eq!(colors.len(), 7);
        for expected in ["ขาว", "ดำ", "น้ำตาล", "แดง", "น้ำเงิน", "ฟ้า", "เขียว"] {
            assert!(colors.iter().any(|r| r["name"] == json!(expected)));
        }

        // Verify foreign key enforcement rejects invalid pattern
        let fk_err = execute_stmt(
            pool,
            "INSERT INTO products (product_code, pattern) VALUES ('9999', 'nonexistent')",
            &[],
        )
        .await;
        assert!(fk_err.is_err(), "foreign key constraint must fail");
    }

    #[tokio::test]
    async fn test_select_and_execute_param_and_column_types() {
        let (_dir, state) = setup_test_state().await;
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();

        execute_stmt(
            pool,
            "CREATE TABLE type_probe (id INTEGER PRIMARY KEY, i_val INTEGER, r_val REAL, t_val TEXT, b_val BLOB, n_val TEXT)",
            &[],
        )
        .await
        .expect("create probe table");

        let insert_res = execute_stmt(
            pool,
            "INSERT INTO type_probe (i_val, r_val, t_val, b_val, n_val) VALUES (?1, ?2, ?3, CAST(?4 AS BLOB), ?5)",
            &[json!(true), json!(123.45), json!("ช้าง"), json!("abc"), Value::Null],
        )
        .await
        .expect("insert probe row");
        assert_eq!(insert_res.rows_affected, 1);
        assert_eq!(insert_res.last_insert_rowid, 1);

        // Insert an actual binary blob using raw sqlx to verify BLOB decoding
        sqlx::query("INSERT INTO type_probe (i_val, r_val, t_val, b_val, n_val) VALUES (42, 9.5, 'ok', X'DEADBEEF', NULL)")
            .execute(pool)
            .await
            .unwrap();

        let rows = select_rows(pool, "SELECT * FROM type_probe ORDER BY id", &[])
            .await
            .expect("select probe rows");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["i_val"], json!(1));
        assert_eq!(rows[0]["r_val"], json!(123.45));
        assert_eq!(rows[0]["t_val"], json!("ช้าง"));
        assert_eq!(rows[0]["n_val"], Value::Null);

        assert_eq!(rows[1]["i_val"], json!(42));
        assert_eq!(rows[1]["r_val"], json!(9.5));
        assert_eq!(rows[1]["t_val"], json!("ok"));
        assert_eq!(rows[1]["b_val"], json!([0xDE, 0xAD, 0xBE, 0xEF]));
        assert_eq!(rows[1]["n_val"], Value::Null);
    }

    #[tokio::test]
    async fn test_sku_aliases_null_channel_uniqueness() {
        let (_dir, state) = setup_test_state().await;
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();

        let (product_id, _) =
            create_product_and_sku(pool, "3941", "ช้าง", "ขาว", Some(85.0)).await;

        // First global (NULL channel) alias succeeds
        execute_stmt(
            pool,
            "INSERT INTO sku_aliases (channel, match_type, raw_value_norm, product_id) VALUES (NULL, 'seller_sku', 'elephant-3941', ?1)",
            &[json!(product_id)],
        )
        .await
        .expect("insert global alias");

        // Duplicate global (NULL channel) alias with same (match_type, raw_value_norm) must fail
        let dup_null = execute_stmt(
            pool,
            "INSERT INTO sku_aliases (channel, match_type, raw_value_norm, product_id) VALUES (NULL, 'seller_sku', 'elephant-3941', ?1)",
            &[json!(product_id)],
        )
        .await;
        assert!(
            dup_null.is_err(),
            "idx_sku_aliases_unique must treat NULL channel as '*' and reject duplicates"
        );

        // Channel-specific alias with same raw_value_norm is allowed
        execute_stmt(
            pool,
            "INSERT INTO sku_aliases (channel, match_type, raw_value_norm, product_id) VALUES ('Shopee', 'seller_sku', 'elephant-3941', ?1)",
            &[json!(product_id)],
        )
        .await
        .expect("insert channel-specific alias");

        // Duplicate channel-specific alias fails
        let dup_shopee = execute_stmt(
            pool,
            "INSERT INTO sku_aliases (channel, match_type, raw_value_norm, product_id) VALUES ('Shopee', 'seller_sku', 'elephant-3941', ?1)",
            &[json!(product_id)],
        )
        .await;
        assert!(dup_shopee.is_err());
    }

    #[tokio::test]
    async fn test_stock_ledger_and_current_stock_opening_anchor_and_affects_stock() {
        let (_dir, state) = setup_test_state().await;
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();

        let (product_id, sku_id) =
            create_product_and_sku(pool, "3839", "(none)", "ดำ", Some(100.0)).await;

        // Pre-opening movement (should be ignored once a newer 'ยกมา' exists)
        execute_stmt(
            pool,
            "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, occurred_at, note) VALUES (?1, 'ผลิต', 50, 1, '2026-04-01T10:00:00', 'old prod')",
            &[json!(sku_id)],
        )
        .await
        .unwrap();

        // Historical pre-go-live import batch with affects_stock = 0 (must NOT affect v_stock_ledger / v_current_stock)
        import_batch_tx(
            pool,
            &ImportBatchInput {
                source_type: "xlsx_upload".to_string(),
                channel: "Shopee".to_string(),
                period_label: "2026-04".to_string(),
                filename: Some("old_april.xlsx".to_string()),
                affects_stock: 0,
                imported_at: Some("2026-04-30T18:00:00".to_string()),
                lines: vec![ImportSaleLineInput {
                    order_id: "OLD-1".to_string(),
                    line_key: "3839|ดำ#1".to_string(),
                    external_line_id: None,
                    order_date: Some("2026-05-05T12:00:00".to_string()),
                    order_status_raw: "สำเร็จ".to_string(),
                    is_cancelled: 0,
                    seller_sku_raw: Some("3839".to_string()),
                    product_name_raw: "Shirt".to_string(),
                    variation_raw: Some("ดำ".to_string()),
                    parsed_code: Some("3839".to_string()),
                    parsed_pattern: "(none)".to_string(),
                    quantity: 10,
                    returned_qty: 0,
                    net_quantity: 10,
                    product_id: Some(product_id),
                    stock_sku_id: Some(sku_id),
                    unit_cost_snapshot: Some(100.0),
                    manual_product_override: 0,
                    manual_color_override: 0,
                    net_revenue: None,
                    platform_fees: None,
                    currency: "THB".to_string(),
                }],
            },
        )
        .await
        .unwrap();

        // Opening balance 'ยกมา' = 20 on 2026-05-01T00:00:00
        execute_stmt(
            pool,
            "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, occurred_at, note) VALUES (?1, 'ยกมา', 20, 1, '2026-05-01T00:00:00', 'May opening count')",
            &[json!(sku_id)],
        )
        .await
        .unwrap();

        // Post-opening production (+5) and Facebook chat sale (-3) and a soft-voided mistake (should be excluded)
        execute_stmt(
            pool,
            "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, occurred_at, note) VALUES (?1, 'ผลิต', 5, 1, '2026-05-02T09:00:00', 'batch 2')",
            &[json!(sku_id)],
        )
        .await
        .unwrap();
        execute_stmt(
            pool,
            "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, channel, occurred_at, note) VALUES (?1, 'ขาย', 3, -1, 'Facebook', '2026-05-03T14:00:00', 'FB order')",
            &[json!(sku_id)],
        )
        .await
        .unwrap();
        execute_stmt(
            pool,
            "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, occurred_at, voided_at, void_reason) VALUES (?1, 'ปรับลด', 99, -1, '2026-05-03T15:00:00', '2026-05-03T15:05:00', 'typo')",
            &[json!(sku_id)],
        )
        .await
        .unwrap();

        // Stock-affecting TikTok import (affects_stock = 1): 1 order of net_quantity = 4, 1 cancelled order of net_quantity = 0
        import_batch_tx(
            pool,
            &ImportBatchInput {
                source_type: "xlsx_upload".to_string(),
                channel: "TikTok".to_string(),
                period_label: "2026-05".to_string(),
                filename: Some("may_tiktok.xlsx".to_string()),
                affects_stock: 1,
                imported_at: Some("2026-05-04T18:00:00".to_string()),
                lines: vec![
                    ImportSaleLineInput {
                        order_id: "TT-100".to_string(),
                        line_key: "3839|ดำ#1".to_string(),
                        external_line_id: Some("ext-100".to_string()),
                        order_date: Some("2026-05-04T10:00:00".to_string()),
                        order_status_raw: "Completed".to_string(),
                        is_cancelled: 0,
                        seller_sku_raw: Some("3839".to_string()),
                        product_name_raw: "Shirt".to_string(),
                        variation_raw: Some("ดำ".to_string()),
                        parsed_code: Some("3839".to_string()),
                        parsed_pattern: "(none)".to_string(),
                        quantity: 5,
                        returned_qty: 1,
                        net_quantity: 4,
                        product_id: Some(product_id),
                        stock_sku_id: Some(sku_id),
                        unit_cost_snapshot: Some(100.0),
                        manual_product_override: 0,
                        manual_color_override: 0,
                        net_revenue: None,
                        platform_fees: None,
                        currency: "THB".to_string(),
                    },
                    ImportSaleLineInput {
                        order_id: "TT-101".to_string(),
                        line_key: "3839|ดำ#1".to_string(),
                        external_line_id: None,
                        order_date: Some("2026-05-04T11:00:00".to_string()),
                        order_status_raw: "ยกเลิกแล้ว".to_string(),
                        is_cancelled: 1,
                        seller_sku_raw: Some("3839".to_string()),
                        product_name_raw: "Shirt".to_string(),
                        variation_raw: Some("ดำ".to_string()),
                        parsed_code: Some("3839".to_string()),
                        parsed_pattern: "(none)".to_string(),
                        quantity: 2,
                        returned_qty: 0,
                        net_quantity: 0,
                        product_id: Some(product_id),
                        stock_sku_id: Some(sku_id),
                        unit_cost_snapshot: Some(100.0),
                        manual_product_override: 0,
                        manual_color_override: 0,
                        net_revenue: None,
                        platform_fees: None,
                        currency: "THB".to_string(),
                    },
                ],
            },
        )
        .await
        .unwrap();

        // Expected current_stock: ยกมา(20) + ผลิต(5) - FBขาย(3) - TikTokขาย(4) = 18
        // (old ผลิต 50 before ยกมา ignored; affects_stock=0 ignored; voided ignored; cancelled net_quantity=0 ignored)
        let stock_rows = select_rows(
            pool,
            "SELECT current_stock, last_opening_at FROM v_current_stock WHERE stock_sku_id = ?1",
            &[json!(sku_id)],
        )
        .await
        .unwrap();
        assert_eq!(stock_rows.len(), 1);
        assert_eq!(stock_rows[0]["current_stock"], json!(18));
        assert_eq!(stock_rows[0]["last_opening_at"], json!("2026-05-01T00:00:00"));

        // Verify v_stock_ledger has negative signed_qty for marketplace TT-100
        let ledger_rows = select_rows(
            pool,
            "SELECT source_type, signed_qty, note FROM v_stock_ledger WHERE stock_sku_id = ?1 AND source_type = 'marketplace'",
            &[json!(sku_id)],
        )
        .await
        .unwrap();
        assert_eq!(ledger_rows.len(), 1);
        assert_eq!(ledger_rows[0]["signed_qty"], json!(-4));
        assert_eq!(ledger_rows[0]["note"], json!("TT-100"));
    }

    #[tokio::test]
    async fn test_import_batch_tx_rollback_and_override_preservation() {
        let (_dir, state) = setup_test_state().await;
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();

        let (prod_auto, sku_auto) =
            create_product_and_sku(pool, "3941", "ช้าง", "ขาว", Some(80.0)).await;
        let (prod_manual, sku_manual) =
            create_product_and_sku(pool, "3734", "ดอก", "แดง", Some(120.0)).await;

        // 1. Rollback test: 2nd line violates CHECK (quantity >= 0), so entire batch & 1st line must roll back.
        let bad_batch = ImportBatchInput {
            source_type: "xlsx_upload".to_string(),
            channel: "Shopee".to_string(),
            period_label: "2026-05".to_string(),
            filename: Some("bad.xlsx".to_string()),
            affects_stock: 1,
            imported_at: None,
            lines: vec![
                ImportSaleLineInput {
                    order_id: "ORD-GOOD".to_string(),
                    line_key: "k1#1".to_string(),
                    external_line_id: None,
                    order_date: None,
                    order_status_raw: "ที่ต้องจัดส่ง".to_string(),
                    is_cancelled: 0,
                    seller_sku_raw: Some("3941(ช้าง)".to_string()),
                    product_name_raw: "Elephant".to_string(),
                    variation_raw: Some("ขาว".to_string()),
                    parsed_code: Some("3941".to_string()),
                    parsed_pattern: "ช้าง".to_string(),
                    quantity: 2,
                    returned_qty: 0,
                    net_quantity: 2,
                    product_id: Some(prod_auto),
                    stock_sku_id: Some(sku_auto),
                    unit_cost_snapshot: Some(80.0),
                    manual_product_override: 0,
                    manual_color_override: 0,
                    net_revenue: None,
                    platform_fees: None,
                    currency: "THB".to_string(),
                },
                ImportSaleLineInput {
                    order_id: "ORD-BAD".to_string(),
                    line_key: "k2#1".to_string(),
                    external_line_id: None,
                    order_date: None,
                    order_status_raw: "ที่ต้องจัดส่ง".to_string(),
                    is_cancelled: 0,
                    seller_sku_raw: None,
                    product_name_raw: "Broken".to_string(),
                    variation_raw: None,
                    parsed_code: None,
                    parsed_pattern: "(none)".to_string(),
                    quantity: -1, // violates CHECK (quantity >= 0)
                    returned_qty: 0,
                    net_quantity: 0,
                    product_id: None,
                    stock_sku_id: None,
                    unit_cost_snapshot: None,
                    manual_product_override: 0,
                    manual_color_override: 0,
                    net_revenue: None,
                    platform_fees: None,
                    currency: "THB".to_string(),
                },
            ],
        };
        assert!(import_batch_tx(pool, &bad_batch).await.is_err());

        let batch_cnt = select_rows(pool, "SELECT COUNT(*) AS cnt FROM import_batches", &[])
            .await
            .unwrap();
        let line_cnt = select_rows(pool, "SELECT COUNT(*) AS cnt FROM sale_lines", &[])
            .await
            .unwrap();
        assert_eq!(batch_cnt[0]["cnt"], json!(0));
        assert_eq!(line_cnt[0]["cnt"], json!(0));

        // 2. Initial valid import of two lines
        let batch_1 = import_batch_tx(
            pool,
            &ImportBatchInput {
                source_type: "xlsx_upload".to_string(),
                channel: "Shopee".to_string(),
                period_label: "2026-05".to_string(),
                filename: Some("may_1.xlsx".to_string()),
                affects_stock: 1,
                imported_at: Some("2026-05-10T10:00:00".to_string()),
                lines: vec![
                    ImportSaleLineInput {
                        order_id: "SHP-1".to_string(),
                        line_key: "blank#1".to_string(),
                        external_line_id: None,
                        order_date: Some("2026-05-09T08:00:00".to_string()),
                        order_status_raw: "ที่ต้องจัดส่ง".to_string(),
                        is_cancelled: 0,
                        seller_sku_raw: Some("".to_string()),
                        product_name_raw: "Special Shirt".to_string(),
                        variation_raw: Some("red-ish".to_string()),
                        parsed_code: None,
                        parsed_pattern: "(none)".to_string(),
                        quantity: 3,
                        returned_qty: 0,
                        net_quantity: 3,
                        product_id: None,
                        stock_sku_id: None,
                        unit_cost_snapshot: None,
                        manual_product_override: 0,
                        manual_color_override: 0,
                        net_revenue: None,
                        platform_fees: None,
                        currency: "THB".to_string(),
                    },
                    ImportSaleLineInput {
                        order_id: "SHP-2".to_string(),
                        line_key: "3941(ช้าง)|ขาว#1".to_string(),
                        external_line_id: None,
                        order_date: Some("2026-05-09T09:00:00".to_string()),
                        order_status_raw: "สำเร็จ".to_string(),
                        is_cancelled: 0,
                        seller_sku_raw: Some("3941(ช้าง)".to_string()),
                        product_name_raw: "Elephant".to_string(),
                        variation_raw: Some("ขาว".to_string()),
                        parsed_code: Some("3941".to_string()),
                        parsed_pattern: "ช้าง".to_string(),
                        quantity: 2,
                        returned_qty: 0,
                        net_quantity: 2,
                        product_id: Some(prod_auto),
                        stock_sku_id: Some(sku_auto),
                        unit_cost_snapshot: Some(80.0),
                        manual_product_override: 0,
                        manual_color_override: 0,
                        net_revenue: None,
                        platform_fees: None,
                        currency: "THB".to_string(),
                    },
                ],
            },
        )
        .await
        .expect("batch 1");
        assert_eq!(batch_1.inserted_count, 2);
        assert_eq!(batch_1.updated_count, 0);

        // Simulate user resolving SHP-1 in Needs Attention: sets product_id, unit_cost_snapshot, stock_sku_id, and override flags = 1
        execute_stmt(
            pool,
            r#"
            UPDATE sale_lines
            SET product_id = ?1,
                unit_cost_snapshot = 120.0,
                stock_sku_id = ?2,
                manual_product_override = 1,
                manual_color_override = 1
            WHERE order_id = 'SHP-1'
            "#,
            &[json!(prod_manual), json!(sku_manual)],
        )
        .await
        .unwrap();

        // 3. Re-import overlapping export:
        // - SHP-1 gains returned_qty = 1 (net_quantity drops 3 -> 2), while incoming parser still sees NULL product/sku.
        //   Manual overrides MUST preserve prod_manual, unit_cost_snapshot=120.0, sku_manual!
        // - SHP-2 becomes ยกเลิกแล้ว (net_quantity = 0) without manual override, updating in place.
        let batch_2 = import_batch_tx(
            pool,
            &ImportBatchInput {
                source_type: "xlsx_upload".to_string(),
                channel: "Shopee".to_string(),
                period_label: "2026-05".to_string(),
                filename: Some("may_2.xlsx".to_string()),
                affects_stock: 1,
                imported_at: Some("2026-05-15T10:00:00".to_string()),
                lines: vec![
                    ImportSaleLineInput {
                        order_id: "SHP-1".to_string(),
                        line_key: "blank#1".to_string(),
                        external_line_id: None,
                        order_date: Some("2026-05-09T08:00:00".to_string()),
                        order_status_raw: "สำเร็จ".to_string(),
                        is_cancelled: 0,
                        seller_sku_raw: Some("".to_string()),
                        product_name_raw: "Special Shirt".to_string(),
                        variation_raw: Some("red-ish".to_string()),
                        parsed_code: None,
                        parsed_pattern: "(none)".to_string(),
                        quantity: 3,
                        returned_qty: 1,
                        net_quantity: 2,
                        product_id: None,
                        stock_sku_id: None,
                        unit_cost_snapshot: None,
                        manual_product_override: 0,
                        manual_color_override: 0,
                        net_revenue: None,
                        platform_fees: None,
                        currency: "THB".to_string(),
                    },
                    ImportSaleLineInput {
                        order_id: "SHP-2".to_string(),
                        line_key: "3941(ช้าง)|ขาว#1".to_string(),
                        external_line_id: None,
                        order_date: Some("2026-05-09T09:00:00".to_string()),
                        order_status_raw: "ยกเลิกแล้ว".to_string(),
                        is_cancelled: 1,
                        seller_sku_raw: Some("3941(ช้าง)".to_string()),
                        product_name_raw: "Elephant".to_string(),
                        variation_raw: Some("ขาว".to_string()),
                        parsed_code: Some("3941".to_string()),
                        parsed_pattern: "ช้าง".to_string(),
                        quantity: 2,
                        returned_qty: 0,
                        net_quantity: 0,
                        product_id: Some(prod_auto),
                        stock_sku_id: Some(sku_auto),
                        unit_cost_snapshot: Some(85.0),
                        manual_product_override: 0,
                        manual_color_override: 0,
                        net_revenue: None,
                        platform_fees: None,
                        currency: "THB".to_string(),
                    },
                ],
            },
        )
        .await
        .expect("batch 2");
        assert_eq!(batch_2.inserted_count, 0);
        assert_eq!(batch_2.updated_count, 2);

        let shp1 = select_rows(
            pool,
            "SELECT created_batch_id, last_batch_id, net_quantity, product_id, stock_sku_id, unit_cost_snapshot, manual_product_override, manual_color_override FROM sale_lines WHERE order_id = 'SHP-1'",
            &[],
        )
        .await
        .unwrap();
        assert_eq!(shp1[0]["created_batch_id"], json!(batch_1.batch_id));
        assert_eq!(shp1[0]["last_batch_id"], json!(batch_2.batch_id));
        assert_eq!(shp1[0]["net_quantity"], json!(2));
        assert_eq!(shp1[0]["product_id"], json!(prod_manual));
        assert_eq!(shp1[0]["stock_sku_id"], json!(sku_manual));
        assert_eq!(shp1[0]["unit_cost_snapshot"], json!(120.0));
        assert_eq!(shp1[0]["manual_product_override"], json!(1));
        assert_eq!(shp1[0]["manual_color_override"], json!(1));

        let shp2 = select_rows(
            pool,
            "SELECT is_cancelled, net_quantity, unit_cost_snapshot FROM sale_lines WHERE order_id = 'SHP-2'",
            &[],
        )
        .await
        .unwrap();
        assert_eq!(shp2[0]["is_cancelled"], json!(1));
        assert_eq!(shp2[0]["net_quantity"], json!(0));
        assert_eq!(shp2[0]["unit_cost_snapshot"], json!(85.0));
    }

    #[tokio::test]
    async fn test_backup_and_restore_zip_roundtrip_and_wal_cleanup() {
        let (_dir, state) = setup_test_state().await;
        let zip_dir = TempDir::new().unwrap();
        let backup_zip_path = zip_dir.path().join("p2p-backup.zip");

        let (product_id, sku_id) = {
            let guard = state.pool.read().await;
            let pool = guard.as_ref().unwrap();
            let (pid, sid) =
                create_product_and_sku(pool, "3941", "ช้าง", "น้ำเงิน", Some(95.0)).await;
            let rel = save_sku_image_core(&state.app_data_dir, sid, b"WEBP_IMAGE_V1")
                .expect("save image");
            assert_eq!(rel, format!("images/sku_{sid}.webp"));
            execute_stmt(
                pool,
                "UPDATE stock_skus SET image_rel_path = ?1 WHERE id = ?2",
                &[json!(rel), json!(sid)],
            )
            .await
            .unwrap();
            execute_stmt(
                pool,
                "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, occurred_at, note) VALUES (?1, 'ยกมา', 12, 1, '2026-05-01T00:00:00', 'backup anchor')",
                &[json!(sid)],
            )
            .await
            .unwrap();
            (pid, sid)
        };

        // Run backup
        let backup_res = {
            let guard = state.pool.read().await;
            let pool = guard.as_ref().unwrap();
            backup_zip_core(pool, &state.images_dir(), &backup_zip_path)
                .await
                .expect("backup zip")
        };
        assert_eq!(backup_res.manifest.schema_version, 1);
        assert_eq!(backup_res.image_count, 1);
        assert!(backup_zip_path.is_file());

        // Inspect zip entries directly
        {
            let f = File::open(&backup_zip_path).unwrap();
            let mut archive = ZipArchive::new(f).unwrap();
            let names: Vec<String> = (0..archive.len())
                .map(|i| archive.by_index(i).unwrap().name().to_string())
                .collect();
            assert!(names.contains(&"manifest.json".to_string()));
            assert!(names.contains(&"p2p-manager.db".to_string()));
            assert!(names.contains(&format!("images/sku_{sku_id}.webp")));
        }

        // Mutate live state after backup: change stock, delete image, add another product,
        // and create stale -wal / -shm sidecar conditions.
        {
            let guard = state.pool.read().await;
            let pool = guard.as_ref().unwrap();
            execute_stmt(
                pool,
                "INSERT INTO stock_movements (stock_sku_id, movement_type, quantity, sign, occurred_at, note) VALUES (?1, 'ผลิต', 50, 1, '2026-05-02T00:00:00', 'post-backup mutation')",
                &[json!(sku_id)],
            )
            .await
            .unwrap();
            create_product_and_sku(pool, "9999", "พื้น", "เขียว", Some(50.0)).await;
            delete_sku_image_core(&state.app_data_dir, &format!("images/sku_{sku_id}.webp"))
                .expect("delete image");
            assert!(!state
                .images_dir()
                .join(format!("sku_{sku_id}.webp"))
                .exists());
        }

        // Ensure stale WAL/SHM files exist right before restore (or create dummy sidecar if checkpointed)
        let wal_path = PathBuf::from(format!("{}-wal", state.db_path().display()));
        let shm_path = PathBuf::from(format!("{}-shm", state.db_path().display()));
        if !wal_path.exists() {
            fs::write(&wal_path, b"stale-wal-bytes").unwrap();
        }
        if !shm_path.exists() {
            fs::write(&shm_path, b"stale-shm-bytes").unwrap();
        }

        // Restore from backup
        let restore_res = restore_zip_core(&state, &backup_zip_path)
            .await
            .expect("restore zip");
        assert_eq!(restore_res.manifest.schema_version, 1);
        assert_eq!(restore_res.restored_image_count, 1);

        // Verify restored DB state and restored image
        {
            let guard = state.pool.read().await;
            let pool = guard.as_ref().expect("reopened pool");

            let stock = select_rows(
                pool,
                "SELECT current_stock FROM v_current_stock WHERE stock_sku_id = ?1",
                &[json!(sku_id)],
            )
            .await
            .unwrap();
            assert_eq!(stock[0]["current_stock"], json!(12));

            let products = select_rows(pool, "SELECT id, product_code FROM products", &[])
                .await
                .unwrap();
            assert_eq!(products.len(), 1);
            assert_eq!(products[0]["id"], json!(product_id));
            assert_eq!(products[0]["product_code"], json!("3941"));
        }

        let restored_img = fs::read(state.images_dir().join(format!("sku_{sku_id}.webp"))).unwrap();
        assert_eq!(restored_img, b"WEBP_IMAGE_V1");
    }

    #[tokio::test]
    async fn test_restore_rejects_path_traversal_and_preserves_live_db() {
        let (_dir, state) = setup_test_state().await;
        let zip_dir = TempDir::new().unwrap();
        let malicious_zip = zip_dir.path().join("evil.zip");

        {
            let guard = state.pool.read().await;
            let pool = guard.as_ref().unwrap();
            create_product_and_sku(pool, "3941", "ช้าง", "ขาว", Some(90.0)).await;
        }

        // Craft a zip with '../escape.txt'
        {
            let file = File::create(&malicious_zip).unwrap();
            let mut writer = ZipWriter::new(file);
            let opts = SimpleFileOptions::default();
            writer.start_file("../escape.txt", opts).unwrap();
            writer.write_all(b"pwned").unwrap();
            writer.finish().unwrap();
        }

        let err = restore_zip_core(&state, &malicious_zip).await;
        assert!(err.is_err(), "path traversal zip must be rejected");

        // Live database must remain completely intact
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();
        let rows = select_rows(pool, "SELECT product_code FROM products", &[])
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["product_code"], json!("3941"));
    }

    #[tokio::test]
    async fn test_restore_rejects_corrupt_db_and_bad_manifest() {
        let (_dir, state) = setup_test_state().await;
        let zip_dir = TempDir::new().unwrap();

        {
            let guard = state.pool.read().await;
            let pool = guard.as_ref().unwrap();
            create_product_and_sku(pool, "3734", "ริ้ว", "ดำ", Some(75.0)).await;
        }

        // 1. Unsupported schema_version in manifest.json
        let bad_manifest_zip = zip_dir.path().join("bad_manifest.zip");
        {
            let file = File::create(&bad_manifest_zip).unwrap();
            let mut writer = ZipWriter::new(file);
            let opts = SimpleFileOptions::default();
            writer.start_file("manifest.json", opts).unwrap();
            writer
                .write_all(br#"{"schema_version":99,"exported_at":"2026-05-01T00:00:00Z"}"#)
                .unwrap();
            writer.start_file("p2p-manager.db", opts).unwrap();
            writer.write_all(b"not-a-db").unwrap();
            writer.finish().unwrap();
        }
        assert!(restore_zip_core(&state, &bad_manifest_zip).await.is_err());

        // 2. Valid manifest.json but corrupt SQLite file
        let corrupt_db_zip = zip_dir.path().join("corrupt_db.zip");
        {
            let file = File::create(&corrupt_db_zip).unwrap();
            let mut writer = ZipWriter::new(file);
            let opts = SimpleFileOptions::default();
            writer.start_file("manifest.json", opts).unwrap();
            writer
                .write_all(br#"{"schema_version":1,"exported_at":"2026-05-01T00:00:00Z"}"#)
                .unwrap();
            writer.start_file("p2p-manager.db", opts).unwrap();
            writer.write_all(b"corrupted sqlite bytes").unwrap();
            writer.finish().unwrap();
        }
        assert!(restore_zip_core(&state, &corrupt_db_zip).await.is_err());

        // Live DB remains intact
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();
        let rows = select_rows(pool, "SELECT product_code FROM products", &[])
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["product_code"], json!("3734"));
    }

    #[tokio::test]
    async fn test_api_sync_nullable_filename_color_aliases_and_batch_cascade() {
        let (_dir, state) = setup_test_state().await;
        let guard = state.pool.read().await;
        let pool = guard.as_ref().unwrap();

        // Color alias uniqueness
        execute_stmt(
            pool,
            "INSERT INTO color_aliases (raw_variation_norm, color) VALUES ('ฟ้าอ่อน', 'ฟ้า')",
            &[],
        )
        .await
        .unwrap();
        assert!(execute_stmt(
            pool,
            "INSERT INTO color_aliases (raw_variation_norm, color) VALUES ('ฟ้าอ่อน', 'น้ำเงิน')",
            &[],
        )
        .await
        .is_err());

        // Deserialize ImportBatchInput with JSON booleans and api_sync + null filename
        let input: ImportBatchInput = serde_json::from_value(json!({
            "source_type": "api_sync",
            "channel": "TikTok",
            "period_label": "2026-05",
            "filename": null,
            "affects_stock": false,
            "lines": [{
                "order_id": "API-1",
                "line_key": "k1#1",
                "external_line_id": "tt_line_999",
                "order_status_raw": "COMPLETED",
                "is_cancelled": false,
                "product_name_raw": "Test",
                "quantity": 1,
                "returned_qty": 0,
                "net_quantity": 1
            }]
        }))
        .expect("deserialize boolean flags");

        let res = import_batch_tx(pool, &input).await.unwrap();
        assert_eq!(res.inserted_count, 1);

        // Deleting the created batch cascades and deletes its newly created sale_lines
        execute_stmt(
            pool,
            "DELETE FROM import_batches WHERE id = ?1",
            &[json!(res.batch_id)],
        )
        .await
        .unwrap();
        let remaining = select_rows(pool, "SELECT COUNT(*) AS cnt FROM sale_lines", &[])
            .await
            .unwrap();
        assert_eq!(remaining[0]["cnt"], json!(0));
    }

    #[test]
    fn test_image_path_traversal_rejected() {
        let dir = TempDir::new().unwrap();
        assert!(delete_sku_image_core(dir.path(), "../p2p-manager.db").is_err());
        assert!(delete_sku_image_core(dir.path(), "/etc/passwd").is_err());
        assert!(delete_sku_image_core(dir.path(), "other/foo.webp").is_err());
        assert!(delete_sku_image_core(dir.path(), "images/missing.webp").is_ok());
    }
}
