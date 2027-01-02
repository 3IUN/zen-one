// Konfigurations- und Zustandstypen für Zendure One (M1).
// Die Regellogik ist eine eigene Umsetzung nach bewährtem Vorbild (MIT),
// aber mit eigener, sauberer Struktur.

export interface DeviceConfig {
  id: string;
  label: string;
  ip: string;
  minSoc: number;
  maxSoc: number;
  dischargeAllowed: boolean;
  reverse: boolean;
  /** Gerät nimmt aktiv an der Steuerung teil (Default true). false = nur Anzeige/
   *  Auslesen, weder Laden noch Entladen durch den Regler (Insel-Anlage in der Cloud). */
  participates?: boolean;
  /** false = Gerät ohne Akku (reiner Wechselrichter), true = Akku erzwingen; fehlt = automatisch erkennen */
  battery?: boolean;
  maxInputPower: number;
  maxOutput: number;
  inputLimit: number;
  gridOffMode: number;
  /** Akku-Kapazität in kWh (0 = unbekannt) */
  capacityKwh: number;
  /** Transport: "http" = zenSDK per HTTP (Standard), "mqtt" = Zendure MQTT-Broker */
  transport?: "http" | "mqtt";
  /** nur transport mqtt: ueber den lokalen Broker (Standard) oder die Zendure-Cloud ansprechen */
  via?: "local" | "cloud";
  /** MQTT: productKey/deviceKey aus der Zendure-Cloud (Topics: /<prodkey>/<deviceId>/…) */
  prodkey?: string;
  deviceId?: string;
  /** MQTT: Geräteart (hyper, hub, aio, ace, solarflow, legacy) */
  kind?: string;
  sn?: string;
}

export type GridConfig =
  | { type: "shelly3em"; ip: string; emId: number }
  | { type: "http_json"; url: string; field: string; invert: boolean }
  /** Shelly (3EM u. a.) ueber die Shelly-Cloud-Control-API (nur lesend) */
  | { type: "shelly_cloud"; server: string; authKey: string; deviceId: string; emId: number; invert: boolean }
  /** nur Android-App: Zendure Smart Meter D0 ueber das Zendure-Konto (inoffiziell, nur lesend) */
  | { type: "zendure_account"; account: string; password: string; invert: boolean };

export interface Band {
  concentrateBelow: number;
  spreadAbove: number;
}

export interface RegulationConfig {
  intervalMs: number;
  setpoint: number;
  hysteresis: number;
  dampingFactor: number;
  jumpFactor: number;
  /** Schnellpfad (jumpFactor) auch bei Sprung nach oben (steigende Last), nicht nur nach unten */
  jumpBothWays?: boolean;
  discharge: Band;
  charge: Band;
  concentrateHoldMinutes: number;
  rebalance: { socMargin: number };
  dischargeStartupPower: number;
  dischargeStopPower: number;
  reverseStartupPower: number;
  reverseStopPower: number;
  gridReverseMode: "dynamic" | "always1" | "always2";
  chargeResetMargin: number;
  dischargeResetMargin: number;
  dischargeFixed: number;
  directionChangeHoldCycles: number;
  standbySmartModeZero: boolean;
  idleSkip: { enabled: boolean; cyclesUnchanged: number; maxSkipSeconds: number };
}

export interface UiConfig {
  user: string;
  password: string;
  auth: boolean;
}

export interface CloudConfig {
  enabled: boolean;
  /** base64(api_url.appKey) aus der Zendure-App bzw. -HA-Integration */
  apptoken: string;
  /** optional: zweiter Zendure-MQTT-Server (z. B. mqtt-eu.zen-iot.com), falls ein Teil der Geräte an einem anderen Server hängt */
  server2?: string;
  /** optional: apptoken eines zweiten Zendure-Kontos (Geräte in einem anderen Konto/auf einem anderen Server); Zugangsdaten kommen aus der API dieses Kontos */
  apptoken2?: string;
  /** optional: eigene Zugangsdaten für den zweiten Server (leer = wie beim ersten, aus der Zendure-API) */
  server2User?: string;
  server2Password?: string;
  server2ClientId?: string;
}

export interface BrokerConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  /** userId für register/time-sync-Antworten an MQTT-Geräte (Standard 38555) */
  userId?: number;
  /** explizit TLS erzwingen (sonst automatisch bei Port 8883) */
  tls?: boolean;
}

export interface NotifyConfig {
  signal: { phone: string; apikey: string };
  whatsapp: { phone: string; apikey: string };
  webhook: { url: string };
}

export type ScheduleMode = "zero" | "fixed" | "charge" | "locked";

export interface ScheduleWindow {
  id: string;
  label?: string;
  /** 0 = Sonntag … 6 = Samstag */
  days: number[];
  /** "HH:MM" | "sunrise" | "sunset" */
  from: string;
  to: string;
  /** Minuten-Versatz bei Sonnenzeiten (-60 … 60) */
  fromOffset?: number;
  toOffset?: number;
  mode: ScheduleMode;
  /** mode "fixed": Entladeleistung in W */
  power?: number;
  /** mode "charge": Ziel-SOC in % (1–99) */
  soc?: number;
  /** mode "charge": Ladeleistung in W */
  chargePower?: number;
  /** Geräte-IDs, für die das Fenster gilt (leer/fehlt = alle) */
  devices?: string[];
}

export interface ScheduleConfig {
  enabled: boolean;
  /** Was außerhalb der Fenster gilt: "locked" = Entladen gesperrt, "zero" = normale Regelung */
  outside: "locked" | "zero";
  windows: ScheduleWindow[];
  /** Geräte-IDs, die der Zeitplan nicht anfasst */
  excluded: string[];
  /** minSoc-Reserve je Kalendermonat (Jan..Dez) */
  minSoc: { enabled: boolean; values: number[] };
}

export interface CalibDeviceConfig {
  id: string;
  on: boolean;
  days: number;
}

export interface CalibConfig {
  enabled: boolean;
  start: string;   // "HH:MM" wenn sun=false
  sun: boolean;    // bei Sonnenuntergang starten
  serial: boolean; // nacheinander (ein Gerät nach dem anderen)
  devices: CalibDeviceConfig[];
}

export interface ColdKickConfig {
  enabled: boolean;
  /** Ladeleistung für den Weckruf in W */
  inputLimit: number;
  /** Sicherheitsgrenze: längstens so viele Stunden laden */
  maxHours: number;
  /** Minuten nach Sonnenaufgang (und vor Sonnenuntergang) */
  sunOffset: number;
  /** Geräte-IDs (leer = kein Gerät) */
  devices: string[];
}

export interface ForecastConfig {
  source: "none" | "forecastsolar" | "solcast";
  /** Forecast.Solar: Dachneigung (Grad) */
  tilt: number;
  /** Forecast.Solar: Azimut (Grad) */
  azimuth: number;
  /** Forecast.Solar: Anlagengröße kWp */
  kwp: number;
  solcastKey: string;
  solcastSite: string;
  /** Abfrage-Intervall in Minuten (Forecast.Solar: max. 12/h) */
  intervalMin: number;
}

export interface LocationConfig {
  lat: number;
  lon: number;
  /** IANA-Zeitzone des Standorts (z. B. "Europe/Berlin") – für Sonnenzeiten/Zeitplan. */
  tz?: string;
}

export interface WatchdogConfig {
  /** Hauptschalter: aus => der Watchdog sendet KEINERLEI Benachrichtigungen */
  enabled: boolean;
  /** Altfeld (Zyklen) – bleibt für Kompatibilität; die Logik nutzt intervalSec/offlineAlarmMin */
  offlineCycles: number;
  /** Prüf-Intervall des Watchdogs in Sekunden (mind. 60) */
  intervalSec: number;
  /** Offline-Alarm nach so vielen Minuten (Zeit statt Zyklen) */
  offlineAlarmMin: number;
  /** Voll-Meldung ab SOC % */
  vollSchwelle: number;
  /** Voll-Latch zurücksetzen, wenn SOC wieder darunter */
  entladeReset: number;
  packMinVolt: number;
  packResetVolt: number;
  /** Pack-Temperaturwarnung ab °C (zu heiss) */
  tempWarn: number;
  /** Reset der Hitze-Temperaturwarnung unter °C */
  tempReset: number;
  /** Kälte-Warnung unter °C (zu kalt, z. B. 1) */
  tempColdWarn: number;
  /** Reset der Kälte-Warnung über °C */
  tempColdReset: number;
  /** Morgenbericht (SOC/Temp/Spannung, Entladung seit Sonnenuntergang, PV-Prognose, Tageswerte gestern) */
  dailySummary: boolean;
  dailySummaryTime: string; // "HH:MM"
  /** Abendbericht, sobald PV eine Weile 0 W liefert */
  eveningReport: boolean;
  /** Dauer PV 0 W bis zum Abendbericht (Minuten) */
  eveningPvZeroMin: number;
  /** Welche Ereignisse gemeldet werden (je Typ) */
  notify: {
    offline: boolean;
    voll: boolean;
    pack: boolean;
    temp: boolean;
    heizung: boolean;
    calib: boolean;
    berichte: boolean;
  };
}

export interface SafetyConfig {
  /** Automatischer Zellschutz aktiv: sperrt Entladen, wenn die Pack-Spannung unter
   *  `blockBelow` fällt (nur Warnung ist dann nicht genug). */
  enabled: boolean;
  /** Entladen sperren, wenn die niedrigste Pack-Spannung unter diesen Wert fällt (V) */
  blockBelow: number;
  /** Entladen wieder freigeben, wenn die Pack-Spannung wieder über diesen Wert liegt (V) */
  releaseAbove: number;
}

/** Verbraucher (nur Anzeige und Statistik), z. B. Auto-Lader an einem Shelly. */
export interface LoadConfig {
  /** stabile Kennung (für den Verlauf), z. B. "l1" */
  id: string;
  /** frei wählbarer Name */
  label: string;
  type: "shelly";
  ip: string;
  /** Schalter-/Messkanal des Shelly (Standard 0) */
  channel: number;
  /** Mehrere Kanäle/Phasen, die addiert werden (z. B. [0,1,2] oder [1,3]); [-1] = alle. Fehlt = nur `channel`. */
  channels?: number[];
  /** Symbol in der Kachel: car | plug | heat | washer | bolt */
  icon: string;
  /** im Hausverbrauch mitgezählt (Standard: ja, der Netzzähler misst ihn ohnehin mit) */
  includeInHouse: boolean;
  /** ab dieser Leistung (W) gilt der Verbraucher als „läuft“ bzw. „lädt“ */
  minW: number;
  /** Zählweise: je zusammenhängendem Vorgang (z. B. Laden) oder je Tag */
  mode: "sessions" | "days";
  /** Art: Verbraucher (Standard), Solarquelle (z. B. Wechselrichter am Shelly) oder externer Akku */
  kind?: "load" | "solar" | "battery";
  /** Akku: Vorzeichen umdrehen (Standard: Shelly zeigt Verbrauch = Laden) */
  invert?: boolean;
}

export interface AppConfig {
  port: number;
  dryRun: boolean;
  grid: GridConfig;
  devices: DeviceConfig[];
  /** Verbraucher (Shelly), optional */
  loads?: LoadConfig[];
  regulation: RegulationConfig;
  ui: UiConfig;
  broker: BrokerConfig;
  /** Zendure-Cloud (MQTT) fuer Geraete mit via "cloud" */
  cloud?: CloudConfig;
  notify: NotifyConfig;
  schedule: ScheduleConfig;
  watchdog: WatchdogConfig;
  calib: CalibConfig;
  coldKick: ColdKickConfig;
  forecast: ForecastConfig;
  location: LocationConfig | null;
  safety?: SafetyConfig;
}

/** Abgeleitete Laufzeit-Parameter (nicht in der Config-Datei). */
export interface DerivedParams {
  jumpThreshold: number;
  jumpFactor: number;
  concentrateHoldCycles: number;
  spreadTriggerCycles: number;
  idleSkipCycles: number;
  standbyHoldCycles: number;
}

export interface PreparedConfig {
  config: AppConfig;
  params: DerivedParams;
}

export interface PackInfo {
  sn: string;
  soc: number | null;
  /** Rohcode des Pack-Typs (z. B. 70 bei B-Familie 8 kWh) */
  packType: number | null;
  minVolt: number | null;
  maxVolt: number | null;
  temp: number | null;
  state: number | null;
}

export interface DeviceState {
  available: boolean;
  soc: number | null;
  /** Gerät ohne Akku (kein electricLevel): als „voll“ behandelt, nie geladen */
  batteryless?: boolean;
  levelSeen?: boolean;
  noLevelSince?: number | null;
  socLimit: number | null;
  socStatus: number | null;
  serial: string | null;
  /** + Entladen (outputHomePower), − Laden (gridInputPower) */
  zenPower: number;
  acMode: number | null;
  /** signed: + Entladen, − Laden (Vorzeichen wie im Vorbild-Plan) */
  outputLimit: number | null;
  smartMode: number | null;
  gridReverse: number | null;
  realDirection: number | null;
  reversalHoldCount: number;
  standbyHoldCount: number;
  dischargeLocked: boolean;
  /** Automatischer Zellschutz aktiv (Pack-Spannung unter Schutz-Schwelle): Entladen gesperrt. */
  cellProtected: boolean;
  maxSocLogged: boolean;
  // Live-Messwerte für Anzeige
  solarPower: number | null;
  gridInputPower: number | null;
  outputHomePower: number | null;
  outputPackPower: number | null;
  packInputPower: number | null;
  socSet: number | null;
  packNum: number | null;
  packs: PackInfo[];
  /** aus packData abgeleitete Kapazität (kWh), null wenn nicht eindeutig */
  repCapacity: number | null;
  gridOffMode: number | null;
  gridOffPower: number | null;
  /** Kälteschutz-Fehler (is_error) und Heizungsstatus aus dem Geräte-Report */
  isError: number | null;
  heatState: number | null;
  /** WLAN-Signalstärke des Geräts in dBm (properties.rssi) */
  rssi: number | null;
  errors: Record<string, number>;
  /** Anzahl aufeinanderfolgender fehlgeschlagener Polls; Gerät wird erst nach mehreren Fehlversuchen als unavailable markiert (wartet kurze Aussetzer aus). */
  pollFailStreak: number;
}

export interface ModeState {
  mode: "single" | "spread";
  active: number | null;
  holdCycles: number;
  triggerCycles: number;
}

export interface RegulatorState {
  cycleId: number;
  gridPower: number;
  gridOnline: boolean;
  smoothedOutput: number | null;
  smoothedCharge: number | null;
  discharge: ModeState;
  charge: ModeState;
  allMaxedLogged: boolean;
  idleUnchangedCount: number;
  idleSkipRemaining: number;
  idleSkipActiveThisCycle: boolean;
  devices: DeviceState[];
  /** Manuelles Entladen je Gerät (W, 0 = aus) – Regelung pausiert für betroffene Geräte. */
  manualDischargeW: number[];
  /** Ergebnis des letzten Zyklus (Sollwerte je Gerät, W; + Entladen, − Laden) */
  targets: number[];
  /** Zeitstempel des letzten Zyklus (ms) */
  lastCycleAt: number;
}

export interface Plan {
  acMode: number;
  outputLimit: number;
  inputLimit: number;
  smartMode: number;
}

export interface DeviceWrite {
  index: number;
  plan: Plan;
  signed: number;
}

export function emptyDeviceState(): DeviceState {
  return {
    available: false,
    soc: null,
    batteryless: false,
    levelSeen: false,
    noLevelSince: null,
    socLimit: null,
    socStatus: null,
    serial: null,
    zenPower: 0,
    acMode: null,
    outputLimit: null,
    smartMode: null,
    gridReverse: null,
    realDirection: null,
    reversalHoldCount: 0,
    standbyHoldCount: 0,
    dischargeLocked: false,
    cellProtected: false,
    maxSocLogged: false,
    solarPower: null,
    gridInputPower: null,
    outputHomePower: null,
    outputPackPower: null,
    packInputPower: null,
    socSet: null,
    packNum: null,
    packs: [],
    repCapacity: null,
    gridOffMode: null,
    gridOffPower: null,
    isError: null,
    heatState: null,
    rssi: null,
    errors: {},
    pollFailStreak: 0,
  };
}

export function emptyRegulatorState(deviceCount: number): RegulatorState {
  return {
    cycleId: 0,
    gridPower: 0,
    gridOnline: false,
    smoothedOutput: null,
    smoothedCharge: null,
    discharge: { mode: "single", active: null, holdCycles: 0, triggerCycles: 0 },
    charge: { mode: "single", active: null, holdCycles: 0, triggerCycles: 0 },
    allMaxedLogged: false,
    idleUnchangedCount: 0,
    idleSkipRemaining: 0,
    idleSkipActiveThisCycle: false,
    devices: Array.from({ length: deviceCount }, emptyDeviceState),
    manualDischargeW: Array.from({ length: deviceCount }, () => 0),
    targets: Array.from({ length: deviceCount }, () => 0),
    lastCycleAt: 0,
  };
}
