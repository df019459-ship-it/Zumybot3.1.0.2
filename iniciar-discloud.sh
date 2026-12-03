#!/bin/sh

cd "$(dirname "$0")" || exit 1

export PATH="$PWD/.bin:$PATH"

echo "[ZUMY] Iniciando versão 3.2.0"

if ! yt-dlp --version >/dev/null 2>&1; then

  case "$(uname -m)" in
    x86_64) arquivo=yt-dlp_linux ;;
    aarch64|arm64) arquivo=yt-dlp_linux_aarch64 ;;
    *) arquivo= ;;
  esac

  if [ -n "$arquivo" ] &&
    mkdir -p .bin &&
    curl -fL --retry 3 \
      --connect-timeout 10 \
      --max-time 90 \
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$arquivo" \
      -o .bin/yt-dlp.tmp &&
    chmod +x .bin/yt-dlp.tmp; then

    mv -f .bin/yt-dlp.tmp .bin/yt-dlp
  fi

  rm -f .bin/yt-dlp.tmp
fi

if [ -x "$PWD/.bin/yt-dlp" ]; then
  export YTDLP_PATH="$PWD/.bin/yt-dlp"
else
  export YTDLP_PATH=yt-dlp
fi

echo "[ZUMY] Verificando dependências"

node --version

if versao=$("$YTDLP_PATH" --version); then
  echo "[ZUMY] yt-dlp: $versao"
else
  echo "[ZUMY] yt-dlp indisponível" >&2
fi

if command -v ffmpeg >/dev/null 2>&1; then
  ffmpeg -version | head -n 1
else
  echo "[ZUMY] FFmpeg indisponível" >&2
fi

if command -v ffprobe >/dev/null 2>&1; then
  ffprobe -version | head -n 1
else
  echo "[ZUMY] FFprobe indisponível" >&2
fi

echo "[ZUMY] Conectando ao WhatsApp"

exec node server.js
