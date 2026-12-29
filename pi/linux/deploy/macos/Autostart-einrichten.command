#!/bin/bash
# ZEN ONE als Hintergrunddienst einrichten: startet beim Anmelden, nach Abstuerzen und nach einem Update automatisch.
# Programm und Daten liegen dann in ~/Library/Application Support/zen-one, Log in ~/Library/Logs/zen-one.log
cd "$(dirname "$0")" || exit 1
LABEL="de.zen-one"
SRC="$PWD/zen-one"
DEST="$HOME/Library/Application Support/zen-one"
BIN="$DEST/zen-one"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/zen-one.log"

if [ ! -f "$SRC" ]; then echo "Das Programm 'zen-one' fehlt neben diesem Skript."; exit 1; fi
mkdir -p "$DEST" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" || exit 1

# alten Dienst beenden (falls schon eingerichtet), dann Programm kopieren
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null || true
cp -f "$SRC" "$BIN" || exit 1
chmod +x "$BIN"
xattr -dr com.apple.quarantine "$BIN" 2>/dev/null || true

cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$BIN</string></array>
  <key>WorkingDirectory</key><string>$DEST</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ZENDURE_NO_BROWSER</key><string>1</string>
    <key>ZEN_ONE_LAUNCHD</key><string>1</string>
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLISTEOF

launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST"
sleep 3
echo
echo "ZEN ONE laeuft jetzt im Hintergrund und startet beim Anmelden automatisch."
echo "Dashboard: http://localhost:8080/"
echo "Log:       $LOG"
echo "Entfernen: Autostart-entfernen.command"
open "http://localhost:8080/" 2>/dev/null || true
