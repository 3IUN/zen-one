#!/usr/bin/env bash
# Baut ein Firmware-Image fuer Veroeffentlichung/Release - OHNE secrets.h.
# WLAN-Zugang wird nicht mehr einkompiliert (kommt aus LittleFS /config.json,
# siehe /wifi-Setup-AP), daher enthaelt das Bin keine Zugangsdaten.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="$ROOT/esp/zendure_one_esp32"
OUT="${1:-$ROOT/esp/firmware/zendure_one_esp32.bin}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
python3 "$ROOT/esp/tools/gen_web_assets.py"
mkdir -p "$TMP/zendure_one_esp32"
cp "$SRC"/*.ino "$SRC"/web_assets.h "$SRC"/partitions.csv "$TMP/zendure_one_esp32/"
# secrets.h absichtlich NICHT kopieren
arduino-cli compile --fqbn "esp32:esp32:esp32s3:CDCOnBoot=cdc,FlashSize=16M,PSRAM=opi" \
  --build-property "upload.maximum_size=4194304" --build-path "$TMP/build" "$TMP/zendure_one_esp32"
BIN="$TMP/build/zendure_one_esp32.ino.bin"
mkdir -p "$(dirname "$OUT")"
cp "$BIN" "$OUT"
ls -l "$OUT"
