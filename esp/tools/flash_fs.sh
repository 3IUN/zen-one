#!/usr/bin/env bash
# Packt das ESP-LittleFS-Image und flasht es (Port: /dev/ttyACM0).
#
# Inhalt:
#   - Web-Dateien aus pi/linux/web (gemeinsam mit dem Pi; Kalender kommt aus index.html)
#   - Gerätezustand (config/stats/daily/state) wird vorher per HTTP gesichert und
#     wieder ins Image gelegt, damit Historie und Einstellungen erhalten bleiben
#
# Aufruf:  esp/tools/flash_fs.sh            (baut + flasht)
#          esp/tools/flash_fs.sh --build    (baut nur, Ausgabe: ./littlefs.bin)
set -euo pipefail

ESP_HOST="${ESP_HOST:-192.168.0.72}"
PORT="${PORT:-/dev/ttyACM0}"
BAUD="${BAUD:-921600}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STAGE="$(mktemp -d)"
OUT="$(mktemp --suffix=.bin)"
trap 'rm -rf "$STAGE"; [ "${1:-}" = "--build" ] || rm -f "$OUT"' EXIT

if [ "${1:-}" = "--build" ]; then OUT="$PWD/littlefs.bin"; fi
OUTREAL="$OUT"

# 1. statische Web-Dateien
cp "$ROOT"/pi/linux/web/favicon-* "$ROOT"/pi/linux/web/wakelock.mp4 "$STAGE/"
cp -r "$ROOT/pi/linux/web/fonts" "$STAGE/fonts"

# 2. gzip
for f in index.html setup.html flow.js; do
  gzip -9 -n -c "$ROOT/pi/linux/web/$f" > "$STAGE/$f.gz"
done

# 4. Gerätezustand sichern (nur was es gibt)
for f in config.json stats.json daily.json state.json upd_seen.txt; do
  tmp="$STAGE/.$f"
  code=$(curl -s -m 10 -o "$tmp" -w '%{http_code}' "http://$ESP_HOST/$f" || true)
  if [ "$code" = "200" ] && [ -s "$tmp" ]; then
    mv "$tmp" "$STAGE/$f"
    echo "gesichert: $f ($(wc -c < "$STAGE/$f") B)"
  else
    rm -f "$tmp"
    echo "nicht vorhanden: $f"
  fi
done

# 5. Image bauen
MK=$(find "$HOME/.arduino15/packages/esp32" -name mklittlefs -type f | head -1)
[ -x "$MK" ] || { echo "mklittlefs nicht gefunden"; exit 1; }
"$MK" -c "$STAGE" -p 256 -b 4096 -s 8257536 "$OUTREAL" >/dev/null
echo "Image: $OUTREAL ($(wc -c < "$OUTREAL") B)"
[ "${1:-}" = "--build" ] && exit 0

# 6. flashen (App-Partition bleibt unangetastet)
ESPTOOL=$(ls "$HOME/.arduino15/packages/esp32/tools/esptool_py/"*/esptool | head -1)
"$ESPTOOL" --chip esp32s3 --port "$PORT" --baud "$BAUD" write_flash 0x810000 "$OUT"
