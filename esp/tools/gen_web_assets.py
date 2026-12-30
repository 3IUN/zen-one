#!/usr/bin/env python3
"""Erzeugt esp/zendure_one_esp32/web_assets.h aus pi/linux/web.

Damit wird die Weboberflaeche mit der Firmware ausgeliefert (OTA aktualisiert
dann auch das Dashboard/den Konfigurator, ohne LittleFS anzufassen).
"""
import gzip
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
WEB = ROOT / "pi" / "linux" / "web"
OUT = ROOT / "esp" / "zendure_one_esp32" / "web_assets.h"

# (Symbol, Datei, Content-Type, gzip?)
ITEMS = [
    ("INDEX", "index.html", "text/html; charset=utf-8", True),
    ("SETUP", "setup.html", "text/html; charset=utf-8", True),
    ("FLOW", "flow.js", "application/javascript; charset=utf-8", True),
    ("FAVICON_SVG", "favicon.svg", "image/svg+xml", False),
    ("FAVICON_16", "favicon-16.png", "image/png", False),
    ("FAVICON_32", "favicon-32.png", "image/png", False),
    ("FAVICON_64", "favicon-64.png", "image/png", False),
    ("FAVICON_180", "favicon-180.png", "image/png", False),
    ("DEKO_NY", "deko-ny.png", "image/png", False),
    ("FONT_ORBITRON", "fonts/orbitron-800.woff2", "font/woff2", False),
    ("WAKELOCK", "wakelock.mp4", "video/mp4", False),
]

lines = [
    "// Automatisch erzeugt von esp/tools/gen_web_assets.py - nicht von Hand bearbeiten.",
    "#pragma once",
    "#include <stdint.h>",
    "",
]
for sym, fn, ct, gz in ITEMS:
    raw = (WEB / fn).read_bytes()
    data = gzip.compress(raw, compresslevel=9, mtime=0) if gz else raw
    arr = ",".join(str(b) for b in data)
    lines.append(f"static const uint32_t WEB_{sym}_LEN = {len(data)};")
    lines.append(f'static const char WEB_{sym}_CT[] = "{ct}";')
    lines.append(f"static const bool WEB_{sym}_GZ = {'true' if gz else 'false'};")
    lines.append(f"static const uint8_t WEB_{sym}[] = {{{arr}}};")
    lines.append("")

OUT.write_text("\n".join(lines), encoding="utf-8")
print(f"geschrieben: {OUT} ({OUT.stat().st_size} B)")
for sym, fn, _, _ in ITEMS:
    d = (WEB / fn).read_bytes()
    print(f"  {fn}: {len(d)} B")
