#!/usr/bin/env bash
# 客户端预检（macOS / Linux）
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
echo "=== Client Preflight ==="
command -v node >/dev/null 2>&1 || { echo "[FAIL] Node.js not found. Install Node.js 22 LTS."; exit 1; }
node --version
node -e "process.exit(parseInt(process.versions.node.split('.')[0],10)>=22?0:1)" || { echo "[FAIL] Node.js 22+ required."; exit 1; }
if [ ! -f "$ROOT/client/live_helper.generated.mjs" ]; then
  echo "[FIX] Generating live RPC helper..."
  node "$ROOT/client/sync_helper.mjs"
fi
node --check "$ROOT/client/client.mjs"
node --check "$ROOT/client/cdp_bridge.mjs"
node --check "$ROOT/client/logutil.mjs"
node --check "$ROOT/client/updater.mjs"
node --check "$ROOT/client/connect_addr.mjs"
echo "[PASS] OPERATIONALLY READY"
