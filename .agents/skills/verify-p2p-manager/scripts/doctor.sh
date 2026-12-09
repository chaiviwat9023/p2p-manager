#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"

APP_DATA="$HOME/Library/Application Support/com.chaiviwat.p2p-manager"
DB_FILE="$APP_DATA/p2p-manager.db"

echo "=== P2P Manager Doctor (Read-Only) ==="

echo "[1/5] Toolchain"
for bin in node npm cargo rustc sqlite3; do
  if command -v "$bin" >/dev/null 2>&1; then
    printf "  OK  %-8s %s (%s)\n" "$bin" "$(command -v "$bin")" "$("$bin" --version 2>&1 | head -n 1)"
  else
    printf "  ERR %-8s not found in PATH\n" "$bin"
    exit 1
  fi
done

echo "[2/5] Vite Port 1420"
if lsof -nP -iTCP:1420 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "  BUSY port 1420 is already in use:"
  lsof -nP -iTCP:1420 -sTCP:LISTEN
else
  echo "  OK  port 1420 is free"
fi

echo "[3/5] Running P2P Manager Processes"
if pgrep -fl "p2p-manager" >/dev/null 2>&1; then
  echo "  RUNNING existing p2p-manager process(es) detected (do not double-drive):"
  pgrep -fl "p2p-manager"
else
  echo "  OK  no running p2p-manager process"
fi

echo "[4/5] macOS App Data Directory"
if [ -d "$APP_DATA" ]; then
  echo "  EXISTS $APP_DATA"
  if [ -f "$DB_FILE" ]; then
    USER_VER="$(sqlite3 "file:${DB_FILE}?mode=ro" "PRAGMA user_version;" 2>&1 || true)"
    INTEGRITY="$(sqlite3 "file:${DB_FILE}?mode=ro" "PRAGMA quick_check;" 2>&1 || true)"
    TABLE_COUNTS="$(sqlite3 "file:${DB_FILE}?mode=ro" "SELECT 'products=' || (SELECT COUNT(*) FROM products) || ' skus=' || (SELECT COUNT(*) FROM stock_skus) || ' batches=' || (SELECT COUNT(*) FROM import_batches) || ' sales=' || (SELECT COUNT(*) FROM sale_lines) || ' movements=' || (SELECT COUNT(*) FROM stock_movements);" 2>&1 || true)"
    echo "  DB  user_version=$USER_VER quick_check=$INTEGRITY"
    echo "  ROWS $TABLE_COUNTS"
  else
    echo "  INFO p2p-manager.db not yet created (will initialize on first Tauri launch)"
  fi
else
  echo "  INFO $APP_DATA does not exist yet (will initialize on first Tauri launch)"
fi

echo "[5/5] Git Working Tree"
git status --short || true

echo "=== Doctor Complete ==="
