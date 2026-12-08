#!/usr/bin/env bash
# 海岸山谷地图比例尺工作台 —— 独立图形入口（Linux/macOS）。
# 用法：./启动图形入口.sh [额外参数，例如 --port 8800 --no-browser]
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8765}"
exec python3 entry.py --port "$PORT" "$@"
