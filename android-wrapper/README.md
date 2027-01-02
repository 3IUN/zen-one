# ZEN ONE Wrapper (Android)

Schlanke App (ca. 1 MB), die das zen-one-Dashboard deines **Pi** im Vollbild zeigt. Sie enthält kein zen-one selbst (das steckt in der App im Ordner [`android/`](../android/README.md)), nur eine WebView mit automatischer Adresswahl. Änderungen am Dashboard sind sofort sichtbar, weil alles direkt vom Pi kommt.

- **Im Heimnetz** nutzt sie die LAN-Adresse deines Pi (z. B. `http://192.168.x.x:8080`).
- **Unterwegs** nutzt sie die Tailscale-Adresse (z. B. `https://dein-pi.dein-tailnet.ts.net:8445`, per `tailscale serve --https=8445 http://127.0.0.1:8080`). Tailscale muss als App auf dem Handy laufen.
- **Erster Start:** Die App fragt nach beiden Adressen. Private Builds können Standardadressen mitbringen (`WRAPPER_DEFAULT_LAN`/`WRAPPER_DEFAULT_TS`, in der Workflow-Datei nur für manuelle Läufe aus Secrets). Im Repository und in Releases sind keine Adressen enthalten.
- **Der Wechsel passiert automatisch.** Die App prüft per `GET /api/health`, welche Adresse wirklich mit „ZEN ONE“ antwortet. LAN hat Vorrang. Geprüft wird bei jedem Netzwechsel und alle 15 Sekunden; ein Aussetzer führt nicht sofort zum Wechsel. Dadurch braucht die App keine Standort-Berechtigung (kein SSID-Auslesen) und erkennt Fremdnetze mit gleichem Adressbereich.
- **Nichts erreichbar:** Die App zeigt den Grund (z. B. „Tailscale-VPN nicht aktiv“) mit den Knöpfen „Erneut versuchen“, „Tailscale öffnen“ und „Einstellungen“.
- **Menü** (unsichtbarer Knopf genau über dem pulsierenden Punkt oben links): Neu laden, Verbindung/Status (Automatisch, nur LAN oder nur Tailscale), Einstellungen (beide Adressen), Info.

Für kleine Bildschirme hat das Dashboard die Ansicht **Kompakt** (Symbol neben dem Vollbild-Knopf).

## Startbildschirm-Widget

Die App bringt ein Widget für den Startbildschirm mit: **ZEN ONE Widget**. Es holt die Werte selbst vom Pi (erst LAN-, dann Tailscale-Adresse aus den App-Einstellungen), ca. alle 3 Minuten. Tippen öffnet die App. Der Hintergrund ist durchsichtig, nur Kacheln und Ring haben einen dunklen Grund.

![Widget in großer Ansicht](docs/widget-gross.jpg)

1. APK über die vorhandene App installieren, in der App einmal beide Adressen eintragen (falls noch nicht geschehen).
2. Startbildschirm lange drücken → **Widgets** → „ZEN ONE Wrapper“ → **ZEN ONE Widget** auf den Bildschirm ziehen.
3. Größe ziehen. Das Widget passt seinen Inhalt an:
   - **klein (2×4):** Ring links, daneben Netz, Solar, Speicher und Akku/Status mit großen Zahlen.
   - **groß:** wie das Dashboard: Solar und Netz links, Ring in der Mitte, je Speichergerät eine Kachel rechts, darunter die Verbraucher (auch Shelly-Quellen). Die Schrift wächst dabei kaum, es kommt mehr Inhalt dazu.
   - **schmal und hoch:** Ring oben, darunter Solar und Netz, darunter die Speicher.
4. **Wetter:** Sonne am Tag, Mond in der echten Phase in der Nacht, dazu Wolken, Regen, Schnee und Nebel und die Temperatur.
5. **Darstellung wie im Dashboard:** Symbole in den Kacheln, Ladebalken je Speicher, Status-Pillen (z. B. „Bezug“, „bereit“), gepunktete Energielinien zwischen Ring und Kacheln (nur bei aktivem Fluss) und die Autarkie unter dem Ring.
6. **Keine Verbindung:** Das Widget zeigt die letzten Werte abgedunkelt mit „keine Verbindung seit hh:mm“.

Schrift im Widget: **Rajdhani** (Indian Type Foundry), lizenziert unter der SIL Open Font License 1.1. Den Lizenztext enthält die App unter `app/src/main/assets/fonts/OFL.txt`.

## Installation und Build

Die APK ist nicht im Play Store. Installation: [Haupt-README → Android](../README.md#android-zwei-apps). Build und Signierung: `.github/workflows/android-wrapper.yml` (APK `zen-one-wrapper.apk`, derselbe Schlüssel wie die andere App).
