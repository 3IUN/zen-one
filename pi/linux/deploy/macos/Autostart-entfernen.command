#!/bin/bash
# Autostart von ZEN ONE entfernen (Einstellungen und Daten bleiben erhalten).
LABEL="de.zen-one"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl unload "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
echo "Autostart entfernt. Daten bleiben in ~/Library/Application Support/zen-one"
