#!/bin/bash
# ZEN ONE starten (im Terminal-Fenster). Beenden: Strg+C oder Fenster schliessen.
cd "$(dirname "$0")" || exit 1
# Download-Markierung entfernen, sonst meldet macOS "kann nicht geoeffnet werden"
xattr -dr com.apple.quarantine . 2>/dev/null || true
chmod +x ./zen-one ./node
echo "ZEN ONE startet. Das Dashboard oeffnet sich im Browser (http://localhost:8080/)."
echo "Dieses Fenster offen lassen. Beenden mit Strg+C."
echo
exec ./zen-one
