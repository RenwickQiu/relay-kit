#!/usr/bin/env bash
# macOS / Linux 启动客户端：零输入启动（自动更新 + 自动连接 + 自动打开看盘页）
# 身份保存在 runtime/identity.json；环境变量 CLIENT_ID/DISPLAY_NAME/UXL_SERVER/UXL_MODE/UI_PORT 可覆盖。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
if [ ! -f "runtime/identity.json" ] && [ ! -f "runtime/身份.json" ]; then
  export CLIENT_ID="${CLIENT_ID:-player-$$}"
  export DISPLAY_NAME="${DISPLAY_NAME:-$CLIENT_ID}"
  export UXL_SERVER="${UXL_SERVER:-auto}"
  export UXL_MODE="${UXL_MODE:-live}"
  export UI_PORT="${UI_PORT:-8780}"
  if [ "$UXL_MODE" = "live" ]; then
    echo "[提示] 实盘模式需要先运行 bash install/start_game_browser.sh 并登录游戏页"
  fi
fi
echo "[START] 客户端启动中（自动更新 + 自动连接），浏览器会自动打开看盘页..."
exec node "$ROOT/client/client.mjs"
