#!/bin/sh
# Helper for the markup mod: image probing, previews, clipboard, screenshots, flattening.
set -u
cmd="$1"; shift

dims() { sips -g pixelWidth -g pixelHeight "$1" 2>/dev/null | awk '/pixel/{print $2}' | tr '\n' ' '; }

add_one() {
  dir="$1"; f="$2"
  set -- $(dims "$f")
  [ $# -eq 2 ] || return 1
  w="$1"; h="$2"
  m="$w"; [ "$h" -gt "$m" ] && m="$h"
  n=$(($(cat "$dir/.n" 2>/dev/null || echo 0) + 1)); echo "$n" > "$dir/.n"
  prev="$dir/prev/$(date +%s)-$n.jpg"
  for spec in "1100 60" "940 55" "800 50" "680 45" "560 40" "440 35" "340 30" "260 25"; do
    z="${spec% *}"; q="${spec#* }"
    if [ "$m" -gt "$z" ]; then
      sips -Z "$z" -s format jpeg -s formatOptions "$q" "$f" --out "$prev" >/dev/null 2>&1 || return 1
    else
      sips -s format jpeg -s formatOptions "$q" "$f" --out "$prev" >/dev/null 2>&1 || return 1
    fi
    [ "$(stat -f %z "$prev")" -le 88000 ] && break
  done
  set -- $(dims "$prev")
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$f" "$w" "$h" "$prev" "$1" "$2"
}

case "$cmd" in
  add)
    dir="$1"; p="$2"
    mkdir -p "$dir/prev" "$dir/inbox" "$dir/out"
    case "$p" in "~/"*) p="$HOME/${p#\~/}" ;; esac
    if [ -d "$p" ]; then
      d=$(cd "$p" && pwd -P) || exit 2
      found=0
      for f in "$d"/*; do
        case "$(printf '%s' "$f" | tr '[:upper:]' '[:lower:]')" in
          *.png|*.jpg|*.jpeg|*.gif|*.webp|*.heic|*.tif|*.tiff|*.bmp)
            add_one "$dir" "$f" && found=$((found + 1))
            [ "$found" -ge 24 ] && break ;;
        esac
      done
      [ "$found" -gt 0 ] || exit 3
    else
      d=$(cd "$(dirname "$p")" 2>/dev/null && pwd -P) || exit 2
      f="$d/$(basename "$p")"
      [ -f "$f" ] || exit 2
      add_one "$dir" "$f" || exit 3
    fi ;;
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
  flat)
    head="$1"; tail="$2"; orig="$3"; out="$4"; max="$5"
    tmp="$out.tmp.png"; svg="$out.tmp.svg"
    if [ "$max" -gt 0 ]; then
      sips -Z "$max" -s format png "$orig" --out "$tmp" >/dev/null 2>&1 || exit 6
    else
      sips -s format png "$orig" --out "$tmp" >/dev/null 2>&1 || exit 6
    fi
    { cat "$head"; base64 -i "$tmp" | tr -d '\n'; cat "$tail"; } > "$svg"
    sips -s format png "$svg" --out "$out" >/dev/null 2>&1; rc=$?
    rm -f "$tmp" "$svg" "$head" "$tail"
    [ "$rc" -eq 0 ] && [ -s "$out" ] || exit 7
    echo "$out" ;;
  *) exit 64 ;;
esac
