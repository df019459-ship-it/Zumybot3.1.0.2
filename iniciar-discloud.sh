#!/bin/sh
cd "$(dirname "$0")" || exit 1

export PATH="$PWD/.bin:$PATH"

if ! yt-dlp --version >/dev/null 2>&1; then
  case "$(uname -m)" in
    x86_64) arquivo=yt-dlp_linux ;;
    aarch64|arm64) arquivo=yt-dlp_linux_aarch64 ;;
    *) arquivo= ;;
  esac

  if [ -n "$arquivo" ] &&
    mkdir -p .bin &&
    curl -fL --retry 2 --connect-timeout 10 --max-time 60 \
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$arquivo" \
      -o .bin/yt-dlp.tmp &&
    chmod +x .bin/yt-dlp.tmp; then
    mv -f .bin/yt-dlp.tmp .bin/yt-dlp
  fi
fi

if versao=$(yt-dlp --version); then
  echo "yt-dlp pronto: $versao"
else
  echo "yt-dlp indisponível. Veja o erro acima." >&2
fi

exec node server.js
