#!/bin/sh

cd "$(dirname "$0")" || exit 1

export PATH="$PWD/.bin:$PATH"
export BOT_TIMEZONE="${BOT_TIMEZONE:-America/Maceio}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=512}"

if [ -x "$PWD/.bin/yt-dlp" ]; then
  export YTDLP_PATH="$PWD/.bin/yt-dlp"
elif command -v yt-dlp >/dev/null 2>&1; then
  export YTDLP_PATH="yt-dlp"
fi

ENTRY="${ZUMY_ENTRY:-server.js}"
if [ ! -f "$ENTRY" ]; then
  [ -f "index.js" ] && ENTRY="index.js" || ENTRY="server.js"
fi

echo "[ZUMY] Iniciando $ENTRY (v3.2.0)"
exec node "$ENTRY"
