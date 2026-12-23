#!/usr/bin/env bash
# One-command installer for Agy-Board (本地用量看板) — macOS / Linux
# Usage: curl -fsSL https://raw.githubusercontent.com/Baicaioo1/Agy-Board/main/install.sh | sh
set -eu

REPO_URL="${AGY_BOARD_REPO_URL:-${AGY_BORAD_REPO_URL:-https://github.com/Baicaioo1/Agy-Board.git}}"
DEST_DIR="${AGY_BOARD_DIR:-${AGY_BORAD_DIR:-$HOME/Agy-Board}}"

if ! command -v node >/dev/null 2>&1; then
  echo "[Agy-Board] 未检测到 Node.js，请先安装 Node.js >= 18（推荐 22 LTS）：https://nodejs.org/" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[Agy-Board] 需要 Node.js >= 18，当前版本：$(node -v)" >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "[Agy-Board] 未检测到 git，请先安装 git。" >&2
  exit 1
fi

if [ -d "$DEST_DIR/.git" ]; then
  echo "[Agy-Board] 检测到已有仓库，正在拉取最新版本：$DEST_DIR"
  git -C "$DEST_DIR" pull --ff-only origin main
else
  echo "[Agy-Board] 正在克隆仓库到：$DEST_DIR"
  git clone --depth 1 "$REPO_URL" "$DEST_DIR"
fi

node "$DEST_DIR/install.mjs"
