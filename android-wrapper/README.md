# ZEN ONE Wrapper (Android)

Schlanke App (ca. 1 MB), die das zen-one-Dashboard deines **Pi** im Vollbild zeigt. Sie enthält kein zen-one selbst (das steckt in der App im Ordner [`android/`](../android/README.md)), nur eine WebView mit automatischer Adresswahl. Änderungen am Dashboard sind sofort sichtbar, weil alles direkt vom Pi kommt.

- **Im Heimnetz** nutzt sie die LAN-Adresse deines Pi (z. B. `http://192.168.x.x:8080`).
- **Unterwegs** nutzt sie die Tailscale-Adresse (z. B. `https://dein-pi.dein-tailnet.ts.net:8445`, per `tailscale serve --https=8445 http://127.0.0.1:8080`). Tailscale muss als App auf dem Handy laufen.
- **Erster Start:** Die App fragt nach beiden Adressen. Private Builds können Standardadressen mitbringen (`WRAPPER_DEFAULT_LAN`/`WRAPPER_DEFAULT_TS`, in der Workflow-Datei nur für manuelle Läufe aus Secrets). Im Repository und in Releases sind keine Adressen enthalten.
- **Der Wechsel passiert automatisch.** Die App prüft per `GET /api/health`, welche Adresse wirklich mit „ZEN ONE“ antwortet. LAN hat Vorrang. Geprüft wird bei jedem Netzwechsel und alle 15 Sekunden; ein Aussetzer führt nicht sofort zum Wechsel. Dadurch braucht die App keine Standort-Berechtigung (kein SSID-Auslesen) und erkennt Fremdnetze mit gleichem Adressbereich.
- **Nichts erreichbar:** Die App zeigt den Grund (z. B. „Tailscale-VPN nicht aktiv“) mit den Knöpfen „Erneut versuchen“, „Tailscale öffnen“ und „Einstellungen“.
- **Menü** (unsichtbarer Knopf genau über dem pulsierenden Punkt oben links): Neu laden, Verbindung/Status (Automatisch, nur LAN oder nur Tailscale), Einstellungen (beide Adressen), Info.

Für kleine Bildschirme hat das Dashboard die Ansicht **Kompakt** (Symbol neben dem Vollbild-Knopf).

## Installation und Build

Die APK ist nicht im Play Store. Installation: [Haupt-README → Android](../README.md#android-zwei-apps). Build und Signierung: `.github/workflows/android-wrapper.yml` (APK `zen-one-wrapper.apk`, derselbe Schlüssel wie die andere App).
