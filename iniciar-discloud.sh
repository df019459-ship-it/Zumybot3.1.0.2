#!/bin/sh

cd "$(dirname "$0")" || exit 1

export PATH="$PWD/.bin:$PATH"
export BOT_TIMEZONE="${BOT_TIMEZONE:-America/Maceio}"

echo "[ZUMY] Iniciando versão 3.2.0"

if [ ! -x "$PWD/.bin/yt-dlp" ] && ! command -v yt-dlp >/dev/null 2>&1 && command -v curl >/dev/null 2>&1; then
  case "$(uname -m)" in
    x86_64) arquivo=yt-dlp_linux ;;
    aarch64|arm64) arquivo=yt-dlp_linux_aarch64 ;;
    *) arquivo= ;;
  esac

  if [ -n "$arquivo" ] &&
    mkdir -p .bin &&
    curl -fsSL --retry 1 \
      --connect-timeout 6 \
      --max-time 25 \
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
"$YTDLP_PATH" --version 2>/dev/null || echo "[ZUMY] yt-dlp indisponível" >&2
command -v ffmpeg >/dev/null 2>&1 && ffmpeg -version | head -n 1 || echo "[ZUMY] FFmpeg indisponível" >&2
command -v ffprobe >/dev/null 2>&1 && ffprobe -version | head -n 1 || echo "[ZUMY] FFprobe indisponível" >&2

ENTRY="${ZUMY_ENTRY:-server.js}"
if [ ! -f "$ENTRY" ]; then
  [ -f "index.js" ] && ENTRY="index.js" || ENTRY="server.js"
fi

echo "[ZUMY] Conectando ao WhatsApp ($ENTRY)"

# Só ativa o filtro se o awk suportar systime() (gawk/mawk compatível);
# caso contrário, executa node direto sem risco de FIFO travar.
if command -v awk >/dev/null 2>&1 && command -v mkfifo >/dev/null 2>&1 && awk 'BEGIN { exit systime() ? 0 : 1 }' 2>/dev/null; then
  ERR_FIFO="/tmp/zumy-err-$$.fifo"
  rm -f "$ERR_FIFO"
  if mkfifo "$ERR_FIFO" 2>/dev/null; then
    NODE_PID=""
    FILTER_PID=""

    cleanup() {
      if [ -n "$NODE_PID" ] && kill -0 "$NODE_PID" 2>/dev/null; then
        kill -TERM "$NODE_PID" 2>/dev/null || true
        wait "$NODE_PID" 2>/dev/null || true
      fi
      if [ -n "$FILTER_PID" ] && kill -0 "$FILTER_PID" 2>/dev/null; then
        kill -TERM "$FILTER_PID" 2>/dev/null || true
        wait "$FILTER_PID" 2>/dev/null || true
      fi
      rm -f "$ERR_FIFO"
    }
    trap cleanup EXIT INT TERM HUP

    # Abre o FIFO em leitura/escrita no fd 3 para não bloquear antes do node iniciar
    exec 3<>"$ERR_FIFO"

    awk '
      BEGIN { suppressed = 0; last_warn = systime(); in_block = 0 }
      /Failed to decrypt message with any known session\.\.\./ {
        in_block = 1; suppressed++; next
      }
      /Session error:MessageCounterError: Key used already or never filled/ {
        in_block = 1; next
      }
      in_block && /^[[:space:]]+(at |<anonymous>)/ {
        next
      }
      {
        in_block = 0
        now = systime()
        if (suppressed > 0 && (now - last_warn >= 60)) {
          printf "[ZUMY] %d falhas transitórias de sessão Signal suprimidas nos últimos 60s\n", suppressed > "/dev/stderr"
          fflush("/dev/stderr")
          suppressed = 0
          last_warn = now
        }
        print $0 > "/dev/stderr"
        fflush("/dev/stderr")
      }
    ' <&3 &
    FILTER_PID=$!

    node "$ENTRY" 2>&3 &
    NODE_PID=$!

    exec 3<&-
    exec 3>&-

    wait "$NODE_PID"
    NODE_EXIT=$?
    NODE_PID=""

    wait "$FILTER_PID" 2>/dev/null || true
    FILTER_PID=""

    rm -f "$ERR_FIFO"
    trap - EXIT INT TERM HUP
    exit "$NODE_EXIT"
  fi
fi

exec node "$ENTRY"
