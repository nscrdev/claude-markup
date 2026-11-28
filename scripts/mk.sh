#!/bin/sh
# Helper for the markup mod: clipboard, screenshots, and saving chat images.
set -u
cmd="$1"; shift

case "$cmd" in
  clip)
    dir="$1"; mkdir -p "$dir/inbox"
    out="$dir/inbox/clipboard-$(date +%Y%m%d-%H%M%S).png"
    if osascript -e 'on run argv' -e 'set f to open for access (POSIX file (item 1 of argv)) with write permission' \
      -e 'try' -e 'write (the clipboard as «class PNGf») to f' -e 'on error' -e 'close access f' -e 'error "no image"' -e 'end try' \
      -e 'close access f' -e 'end run' "$out" >/dev/null 2>&1; then
      echo "$out"
    else
      rm -f "$out"
      osascript -e 'POSIX path of (the clipboard as «class furl»)' 2>/dev/null || exit 4
    fi ;;
  shot)
    dir="$1"; mkdir -p "$dir/inbox"
    out="$dir/inbox/screenshot-$(date +%Y%m%d-%H%M%S).png"
    screencapture -i -x "$out" 2>/dev/null
    [ -s "$out" ] || exit 5
    echo "$out" ;;
  b64)
    out="$1"; mode="$2"; mkdir -p "$(dirname "$out")"
    if [ "$mode" = "append" ]; then base64 --decode >> "$out"; else base64 --decode > "$out"; fi ;;
  serve)
    # serve <server.py> <data dir>: starts the canvas server, detached.
    mkdir -p "$2"
    nohup python3 "$1" "$2" >/dev/null 2>&1 &
    ;;
  rm)
    rm -f "$1" ;;
  *) exit 64 ;;
esac
