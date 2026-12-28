#!/usr/bin/env bash
# Pruefen, dass der sql.js-Adapter (Android) dieselben Statistik-Ergebnisse liefert wie node:sqlite (Pi/Windows).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"; W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
( cd "$ROOT/android/node-compat" && npm install --silent --no-audit --no-fund )
ES="npx --yes esbuild@0.25.0"
$ES "$HERE/stats-compat-entry.ts" --bundle --platform=node --format=cjs --target=node22 --log-level=warning --outfile="$W/ref.cjs" --external:node:sqlite
$ES "$HERE/stats-compat-entry.ts" --bundle --platform=node --format=cjs --target=node18 --log-level=warning --alias:node:sqlite="$ROOT/android/node-compat/sqlite-sqljs.mjs" --outfile="$W/adapter.cjs"
cp "$ROOT/android/node-compat/node_modules/sql.js/dist/sql-asm.js" "$W/"
cat > "$W/run18.cjs" <<'JS'
require("./sql-asm.js")().then((SQL) => { globalThis.__SQLJS = SQL; process.argv[2] = process.argv[2]; require("./adapter.cjs"); });
JS
node "$W/ref.cjs" "$W/ref.db" > "$W/ref.json"
N18="$(npx --yes -p node@18 which node)"
"$N18" "$W/run18.cjs" "$W/ad.db" > "$W/ad.json"
if cmp -s "$W/ref.json" "$W/ad.json"; then echo "OK: Statistik identisch ($(wc -c < "$W/ref.json") Bytes JSON)"; else echo "FEHLER: Unterschiede"; diff <(tr ',' '\n' < "$W/ref.json") <(tr ',' '\n' < "$W/ad.json") | head -20; exit 1; fi
# Persistenz: zweiter Start liest die geflushte Datei
"$N18" -e 'require("'"$W"'/sql-asm.js")().then(SQL=>{const fs=require("fs");const db=new SQL.Database(new Uint8Array(fs.readFileSync("'"$W"'/ad.db")));console.log("OK: DB-Datei lesbar, Zeilen:",db.exec("select count(*) from samples")[0].values[0][0])})'
