#!/usr/bin/env bash
# Baut das zen-one-Bundle fuer nodejs-mobile (Node 18, Android) nach <ausgabe-dir> (Standard: android/build/nodejs-project).
# Quelle bleibt pi/linux unveraendert: Arbeitskopie in /tmp, node:sqlite wird per esbuild-Alias durch den sql.js-Adapter ersetzt.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
OUT="${1:-$ROOT/android/build/nodejs-project}"
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
cp -r "$ROOT/pi/linux" "$W/linux"
( cd "$W/linux" && node tools/gen_web_embed.mjs >/dev/null )
( cd "$ROOT/android/node-compat" && npm install --silent --no-audit --no-fund )
mkdir -p "$OUT"; rm -rf "$OUT"/*
npx --yes esbuild@0.25.0 "$W/linux/src/main.ts" --bundle --platform=node --format=cjs --target=node18 \
  --alias:node:sqlite="$ROOT/android/node-compat/sqlite-sqljs.mjs" --log-level=warning \
  --outfile="$OUT/zen-one.cjs"
cp "$ROOT/android/node-compat/node_modules/sql.js/dist/sql-asm.js" "$OUT/sql-asm.js"
cp "$ROOT/android/node-compat/entry.cjs" "$OUT/main.js"      # nodejs-mobile startet main.js
echo "Bundle: $OUT"; ls -l "$OUT"
