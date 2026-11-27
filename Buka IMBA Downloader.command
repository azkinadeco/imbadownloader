#!/bin/zsh
# Launcher 1-Klik IMBA Downloader Studio Pro (Tanpa perlu ketik perintah di terminal)
APP_DIR="/Users/apple/Documents/CODING/Imba Downloader"
URL="http://localhost:3456"
NODE_BIN="/Users/apple/.local/bin/node"

if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN=$(which node 2>/dev/null || echo "/usr/local/bin/node")
fi

# Cek apakah server sudah berjalan di port 3456
if ! lsof -i :3456 >/dev/null 2>&1; then
  cd "$APP_DIR" || exit 1
  nohup "$NODE_BIN" server.js > "$APP_DIR/server.log" 2>&1 &
  sleep 1.5
fi

# Langsung buka browser ke aplikasi
open "$URL"
