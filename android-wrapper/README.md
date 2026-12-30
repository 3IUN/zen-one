# ZEN ONE Wrapper (Android)

Schlanke App (ca. 1 MB), die das zen-one-Dashboard von deinem **Pi** im Vollbild zeigt. Sie enthält kein zen-one selbst
(dafür gibt es die App im Ordner `android/`), sondern nur eine WebView mit automatischer Adresswahl:

- **Im Heimnetz** nutzt sie die LAN-Adresse deines Pi (z. B. `http://192.168.x.x:8080`).
- **Unterwegs** nutzt sie die Tailscale-Adresse (z. B. `https://dein-pi.dein-tailnet.ts.net:8445`, per `tailscale serve --https=8445 http://127.0.0.1:8080`).
- Beim ersten Start fragt die App nach beiden Adressen. Private Builds können Standardadressen mitbringen (Umgebungsvariablen `WRAPPER_DEFAULT_LAN`/`WRAPPER_DEFAULT_TS`, in der Workflow-Datei nur für manuelle Läufe aus Secrets); im Repository und in Releases sind keine Adressen enthalten.
- **Der Wechsel passiert automatisch.** Die App prüft per `GET /api/health`, welche Adresse wirklich mit „ZEN ONE“ antwortet.
  LAN hat Vorrang. Geprüft wird bei jedem Netzwechsel und alle 15 Sekunden. Ein Aussetzer führt nicht sofort zum Wechsel.
  Dadurch braucht sie keine Standort-Berechtigung (kein SSID-Auslesen) und erkennt Fremdnetze mit gleichem Adressbereich.
- Ist nichts erreichbar, zeigt sie den Grund (z. B. „Tailscale-VPN nicht aktiv“), mit Knöpfen für „Erneut versuchen“, „Tailscale öffnen“ und „Einstellungen“.
- Das Menü (unsichtbarer Knopf genau über dem pulsierenden Punkt oben links): Neu laden, Verbindung/Status (Modus Automatisch, nur LAN oder nur Tailscale), Einstellungen (beide Adressen), Info.

Tailscale muss als App auf dem Handy laufen. Das Dashboard bleibt wie es ist: Änderungen am Pi sind sofort sichtbar.

Für kleine Bildschirme gibt es im Dashboard die Ansicht **Kompakt** (Symbol neben dem Vollbild-Knopf; quer und hochkant). Sie kommt wie jede Dashboard-Änderung direkt vom Pi.
Build und Signierung: `.github/workflows/android-wrapper.yml` (APK `zen-one-wrapper.apk`, derselbe Schlüssel wie die andere App).

## Installation

Die APK ist nicht im Play Store. Installation siehe [Haupt-README → Android](../README.md#android-zwei-apps) (Quelle zulassen, ggf. Play Protect „Trotzdem installieren“).
