# ZEN ONE Widget für Windows

Dein ZEN ONE Dashboard als Widget auf dem Desktop. Ohne Fensterrahmen, in der Größe frei veränderbar, und der Rand läuft weich ins Durchsichtige aus. Dein Hintergrundbild bleibt sichtbar.

<table align="center">
<tr>
<td align="center"><b>Großes Widget</b><br><sub>Fenster gezogen</sub></td>
<td align="center"><b>Weicher Rand</b><br><sub>auf dem Hintergrund</sub></td>
<td align="center"><b>Auf dem Desktop</b><br><sub>mit Wetter-Hintergrund</sub></td>
</tr>
<tr>
<td><a href="docs/desktop-vollbild.jpg"><img src="docs/thumb-desktop-vollbild.jpg" alt="ZEN ONE Widget in großer Ansicht" width="260"></a></td>
<td><a href="docs/desktop-rand.jpg"><img src="docs/thumb-desktop-rand.jpg" alt="ZEN ONE Widget mit weichem Rand" width="260"></a></td>
<td><a href="docs/desktop-wueste.jpg"><img src="docs/thumb-desktop-wueste.jpg" alt="ZEN ONE Widget auf dem Desktop" width="260"></a></td>
</tr>
</table>
<p align="center"><sub>Bild anklicken für die volle Größe</sub></p>

## Starten

1. `zen-one-widget-win-x64.exe` aus den Releases laden und starten. Es muss nichts installiert werden.
2. Beim ersten Start öffnet sich das Einstellungsfenster. Trage dort die Adresse deines ZEN ONE ein, zum Beispiel `http://192.168.0.10:8080`.
3. Ist das Dashboard mit Benutzer und Passwort geschützt, trage beides dort auch ein. Das Passwort wird verschlüsselt gespeichert und nur auf diesem PC gelesen.

Windows meldet beim ersten Start vielleicht „Unbekannter Herausgeber". Klicke auf „Weitere Informationen" und dann auf „Trotzdem ausführen".

## Bedienen

- **Verschieben:** am Balken oben ziehen, oder mit gedrückter Alt-Taste irgendwo ziehen.
- **Größe ändern:** an den Rändern und Ecken ziehen.
- **Alles andere:** Rechtsklick auf das Symbol im Infobereich (neben der Uhr).

Im Menü stellst du ein:

- Einstellungen (Adresse, Benutzer, Passwort)
- Immer im Vordergrund
- Klicks durchlassen (`Strg+Alt+Z`): Das Widget liegt dann wie ein Bild auf dem Desktop, Klicks gehen zum Fenster darunter.
- Deckkraft und Weicher Rand
- Hintergrund (Schleier) anzeigen: Haken raus = nur Kacheln und Ring, ohne blauen und grauen Schleier und ohne Leuchten am Schriftzug
- Effekte: voll, ruhig oder aus
- Bildrate: 30, 60 oder unbegrenzt
- GPU-Beschleunigung
- Mit Windows starten
- Position zurücksetzen

## Wie viel Rechenleistung braucht es?

Gemessen auf einem PC mit Ryzen 9 8945HS und Radeon 780M, 4K-Bildschirm mit 144 Hz, Fenstergröße 1083 × 567:

| Einstellung | RAM | CPU | GPU |
|---|---|---|---|
| Effekte **aus**, 30 Bilder/s | ca. 230 MB | ca. 1 % | ca. 4 % |
| Effekte **voll** (Regen, Mond, Sterne) | ca. 460 MB | 4 bis 8 % | 20 bis 40 % |

CPU ist der Anteil am gesamten Prozessor (16 Kerne). Je größer das Fenster und je höher die Bildrate, desto mehr GPU braucht das Widget. Läuft der PC nebenbei viel, stelle die Effekte auf „ruhig" oder „aus" und die Bildrate auf 30.

## Daten

Die Einstellungen liegen in `%APPDATA%\zen-one-widget\config.json`. Löschst du die Datei, startet das Widget wie beim ersten Mal.
