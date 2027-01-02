// Zendure One — ESP32-S3 Edition (M6, Basis)
//
// Eigene Firmware mit denselben API-Pfaden/-Formen wie die Node-Edition:
//   GET  /api/health          { ok, name, version }
//   GET  /api/state           Snapshot (wie Node: devices[], grid, totals, regulation, ...)
//   GET  /api/config          Config (Geheimnisse maskiert)
//   PUT  /api/config          Config speichern (LittleFS /config.json) und neu starten
//   GET  /api/log?since=N     Log-Ringpuffer
//   GET  /                    Mini-Übersichtsseite
// OTA: ArduinoOTA (Hostname zendure-one-esp32)
//
// Konfiguration: LittleFS /config.json im Format der Node-Edition (Auszug).
// WLAN-Zugang: LittleFS /config.json (wifi.ssid / wifi.pass). Fallback fuer lokale Builds:
// secrets.h (nicht im Repo) oder -DZO_WIFI_SSID/-DZO_WIFI_PASS -> wird beim Start einmalig uebernommen.
// Ohne Zugangsdaten (oder bei Verbindungsfehler): Setup-AP "ZEN-ONE-Setup", http://192.168.4.1/wifi.

#include <WiFi.h>
#include <WebServer.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <ArduinoOTA.h>
#include <WiFiClientSecure.h>
#include <Update.h>
#include <math.h>
#include <vector>
#include <time.h>
#include <esp_heap_caps.h>
#include <esp_system.h>
#include <mbedtls/base64.h>
#include <SHA1Builder.h>
#include <sys/time.h>
#include "web_assets.h"  // erzeugt von esp/tools/gen_web_assets.py (Web-UI eingebettet)

#if __has_include("secrets.h")
#include "secrets.h"
#endif

#ifndef ZO_WIFI_SSID
#define ZO_WIFI_SSID ""
#endif
#ifndef ZO_WIFI_PASS
#define ZO_WIFI_PASS ""
#endif
#ifndef ZO_OTA_PASSWORD
#define ZO_OTA_PASSWORD "zendure-ota"
#endif
#ifndef ZO_VERSION
#define ZO_VERSION "1.8.0"
#endif

static const char* APP_NAME = "zendure-one";
static const char* HOSTNAME = "zendure-one-esp32";

// Vorwärtsdeklarationen für automatisch erzeugte Funktionsprototypen
struct StatBucket;
struct DayStat;
struct DayQ;
struct LDayRec;
struct LSessRec;
struct LoadRt;
struct ShReading;
struct BrkClient;
struct Plan;
struct ModeState;

struct SchedResolved { bool active = false; String mode = "zero"; int windowIdx = -1; };
struct ExpRow { String date; double pv, home, gi, ge, ch, di, autarky; };
struct RegDev;
static bool sSunTimes(time_t now, int& rise, int& set);
static int brkClientCount();
static int brkPort();
static uint32_t brkMsgCount();
static bool brkEnabled();
static void brkFanout(const String& topic, const uint8_t* payload, size_t plen);


// ---------------------------------------------------------------- Log-Ring
static const int LOG_LINES = 80;
static String g_log[LOG_LINES];
static unsigned long g_logSeq[LOG_LINES];
static unsigned long g_logNext = 1;
static int g_logIdx = 0;

static void logLine(const String& s) {
  String ts;
  time_t nowT = time(nullptr);
  if (nowT > 1700000000) {  // NTP-Zeit synchronisiert
    struct tm tmv;
    localtime_r(&nowT, &tmv);
    char b[24];
    snprintf(b, sizeof(b), "%04d-%02d-%02d %02d:%02d:%02d",
             tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday,
             tmv.tm_hour, tmv.tm_min, tmv.tm_sec);
    ts = b;
  } else {
    ts = "--";
  }
  String line = "[" + ts + "] " + s;
  g_log[g_logIdx] = line;
  g_logSeq[g_logIdx] = g_logNext++;
  g_logIdx = (g_logIdx + 1) % LOG_LINES;
  Serial.println(line);
}

// ---------------------------------------------------------------- Config
static JsonDocument g_cfg;
static String g_cfgMasked;

static void defaultConfig() {
  g_cfg.clear();
  g_cfg["port"] = 80;
  g_cfg["dryRun"] = true;
  JsonObject grid = g_cfg["grid"].to<JsonObject>();
  grid["type"] = "shelly3em";
  grid["ip"] = "";
  grid["emId"] = 0;
  g_cfg["devices"].to<JsonArray>();
  JsonObject r = g_cfg["regulation"].to<JsonObject>();
  r["intervalMs"] = 4500;
  r["setpoint"] = 40;
  r["hysteresis"] = 12;
  r["dischargeFixed"] = 0;
  r["gridReverseMode"] = "dynamic";
  JsonObject ui = g_cfg["ui"].to<JsonObject>();
  ui["user"] = "admin";
  ui["password"] = "";
  ui["auth"] = false;
  JsonObject lb = g_cfg["localBroker"].to<JsonObject>();
  lb["enabled"] = true;
  lb["port"] = 1883;
}

static bool loadConfig() {
  if (!LittleFS.exists("/config.json")) {
    defaultConfig();
    File f = LittleFS.open("/config.json", "w");
    if (f) {
      serializeJsonPretty(g_cfg, f);
      f.close();
    }
    return true;
  }
  File f = LittleFS.open("/config.json", "r");
  if (!f) return false;
  String raw = f.readString();
  f.close();
  JsonDocument tmp;
  DeserializationError err = deserializeJson(tmp, raw);
  if (err) {
    logLine(String("config.json unlesbar: ") + err.c_str());
    defaultConfig();
    return false;
  }
  g_cfg = tmp;
  if (!g_cfg["localBroker"].is<JsonObject>()) {
    JsonObject lb = g_cfg["localBroker"].to<JsonObject>();
    lb["enabled"] = true;
    lb["port"] = 1883;
  }
  return true;
}

static String maskedConfig() {
  JsonDocument copy;
  copy.set(g_cfg);
  if (copy["ui"]["password"].is<const char*>()) copy["ui"]["password"] = "***";
  if (copy["broker"]["password"].is<const char*>()) copy["broker"]["password"] = "***";
  if (copy["notify"]["signal"]["apikey"].is<const char*>()) copy["notify"]["signal"]["apikey"] = "***";
  if (copy["notify"]["whatsapp"]["apikey"].is<const char*>()) copy["notify"]["whatsapp"]["apikey"] = "***";
  if (copy["forecast"]["solcastKey"].is<const char*>() && strlen(copy["forecast"]["solcastKey"].as<const char*>()) > 0) copy["forecast"]["solcastKey"] = "***";
  if (copy["cloud"]["appToken"].is<const char*>()) copy["cloud"]["appToken"] = "***";
  if (copy["cloud"]["apptoken"].is<const char*>() && strlen(copy["cloud"]["apptoken"].as<const char*>()) > 0) copy["cloud"]["apptoken"] = "***";
  if (copy["update"]["token"].is<const char*>()) copy["update"]["token"] = "***";
  if (copy["wifi"]["pass"].is<const char*>()) copy["wifi"]["pass"] = "***";
  String out;
  serializeJson(copy, out);
  return out;
}

// ---------------------------------------------------------------- Geräte-Live
#define MAX_DEV 8
#define MAX_LOADS 12
#define MAX_PACKS 8
struct PackLite {
  String sn;
  int soc = -1;
  float minVolt = -1, maxVolt = -1, temp = NAN;
};
struct DevLive {
  bool available = false;
  int soc = 0;                    // -1 = unbekannt (Akku-Erkennung laeuft)
  bool levelSeen = false;         // electricLevel wurde mindestens einmal gemeldet (Akku-Geraet)
  bool batteryless = false;       // dauerhaft ohne electricLevel: reiner Wechselrichter
  unsigned long noLevelSince = 0;
  int socLimit = -1;
  int rssi = 0;
  int socStatus = -1;
  int gridReverse = -1;
  int acMode = -1;
  int outputHomePower = 0;
  int gridInputPower = 0;
  int solarPower = 0;
  int outputPackPower = 0;
  int packInputPower = 0;
  int socSet = -1;
  int packNum = 0;
  int gridOffMode = -1;
  int gridOffPower = 0;
  bool isError = false;
  bool heatState = false;
  float zenPower = 0;
  String serial;
  // Regelzustand (überlebt Polls)
  bool dischargeLocked = false;
  int pollFail = 0;               // aufeinanderfolgende Fehlabfragen (Aussetzer werden abgefedert)
  bool cellProtected = false;     // Zellspannungs-Schutz: Entladen wegen zu niedriger Pack-Spannung gesperrt
  bool maxSocLogged = false;
  int realDirection = -1;
  int reversalHoldCount = 0;
  int standbyHoldCount = 0;
  int outputLimit = -1;
  int smartMode = -1;
  int target = 0;
  PackLite packs[MAX_PACKS];
  int packCount = 0;
  float packTempLow = NAN;
  float packMinVolt = -1;
};
static DevLive g_live[MAX_DEV];

static int g_gridPower = 0;
static bool g_gridOnline = false;
static unsigned long g_cycleId = 0;
static unsigned long g_lastCycleAt = 0;
static unsigned long g_lastRun = 0;
static unsigned long g_restartAt = 0;
static String g_stateJson = "{}";

// ---------------------------------------------------------------- Regelkern: Zustand/Config
static const bool ESP_FORCE_DRYRUN = false;  // false: Schreiben moeglich, wenn dryRun in der Config aus ist (Standard: an) - wie in der Node-Edition
#define MAX_RDEV 8
struct RegDev {
  String id, label, ip;
  String transport = "http", prodkey, deviceId, kind;
  int minSoc = 10, maxSoc = 100, maxOutput = 2400, maxInputPower = 2400;
  int inputLimit = 0, gridOffMode = 0;
  bool dischargeAllowed = true, reverse = true;
  String via = "local";       // "cloud" = Zendure-Cloud-Broker statt lokalem Broker (nur transport mqtt)
  bool participates = true;   // false = "Nur Anzeige": nicht regeln, Leistung nicht in die Ist-Summe
};
static RegDev g_rd[MAX_RDEV];
static RegDev g_eff[MAX_RDEV];
static int g_coldDummy = 0;
static int g_fixedCurrent = 0;
static int g_chargeLimit[MAX_RDEV];
static String g_lastSchedKey = "";
static int g_ndev = 0;
static int g_manualDisW[MAX_RDEV];   // manuelles Entladen je Geraet (W, 0 = aus), nur RAM wie in der Node-Edition
// Plansperre: voller Akku kurz freigegeben (alle voll), bei >30 W Akku-Entladen in 3 Pruefungen wieder gesperrt
static bool g_fullRelOn[MAX_RDEV];
static int g_fullRelCnt[MAX_RDEV];
static const int FULL_RELOCK_W = 30;
static const int FULL_CONFIRM_N = 3;
static int g_holdKey[MAX_RDEV];      // zuletzt geschriebener Halte-Zustand: >0 Laden (W), <0 manuelles Entladen (-W), 0 = Regelung
static String g_socSyncKey[MAX_RDEV];

static int g_wxCode = -1;
static int g_wxCloud = 0, g_wxIsDay = 1;
static float g_wxPrecip = 0, g_wxWind = 0, g_wxTemp = NAN;
static uint32_t g_wxAt = 0;
static float g_fcToday = -1, g_fcTom = -1, g_fcNow = -1;
static uint32_t g_fcAt = 0;
static String g_fcErr = "";
static uint32_t g_wxTryAt = 0;

static WiFiClient g_mqCli;
static WiFiClientSecure g_mqTls;
static bool g_mqUseTls = false;
static bool g_mqConn = false;
static bool g_mqLocal = false;   // true: z-one nutzt den eingebauten lokalen Broker (kein Socket)
static uint32_t g_mqLastTry = 0, g_mqLastPing = 0;
static uint16_t g_mqPid = 1;
static uint32_t g_mqAt[MAX_RDEV];
static uint32_t g_updSeen = 0;
static bool g_mqHasDevices = false;
// ---- Zendure-Cloud (zweiter MQTT-Link, MQTT 3.1, persistente Session) ----
static WiFiClient g_clCli;
static WiFiClientSecure g_clTls;
static bool g_clUseTls = false, g_clConn = false, g_clOwnId = false, g_pubCloud = false;
static uint32_t g_clRetryAt = 0, g_clLastPing = 0, g_clLastPoll = 0, g_clFails = 0, g_clErrCount = 0;
static int g_clRejects = 0;
static String g_clErr = "", g_clSubKey = "";

// Notify / Watchdog / Kälte-Weckruf / Kalibrierung
static String g_notifyQ[8];
static int g_notifyN = 0;
static int g_wdFail[MAX_RDEV];
static bool g_wdSent[MAX_RDEV];
static bool g_packLow[MAX_RDEV];
static String g_lastFull[MAX_RDEV];
static String g_dailyDate = "";
static String g_minSocApplied = "";
struct ColdRun { bool active = false; uint32_t since = 0; int limit = 0; uint32_t clearSince = 0; };
static ColdRun g_cold[MAX_RDEV];
static String g_coldDay[MAX_RDEV];
static int g_coldN[MAX_RDEV];
static uint32_t g_coldEnd[MAX_RDEV];
static bool g_coldBlock[MAX_RDEV];
struct CalibRun { bool active = false; uint32_t since = 0; int limit = 0; };
static CalibRun g_calib[MAX_RDEV];
static String g_calibTried[MAX_RDEV];
struct Plan { int acMode; int outputLimit; int inputLimit; int smartMode; };
struct ModeState { bool spread; int active; int holdCycles; int triggerCycles; };
static ModeState g_modeDis = {false, -1, 0, 0};
static ModeState g_modeChg = {false, -1, 0, 0};

static int g_setpoint = 40, g_hysteresis = 12, g_dischargeResetMargin = 20, g_chargeResetMargin = 10;
static float g_dampingFactor = 0.65f, g_jumpFactor = 0.9f;
static bool g_jumpBothWays = false;
static int g_disBelow = 780, g_disAbove = 1200, g_chgBelow = 1000, g_chgAbove = 2400;
static int g_socMargin = 10, g_reverseStartupPower = 35, g_reverseStopPower = 15;
static int g_dischargeStartupPower = 35, g_dischargeStopPower = 15, g_directionChangeHoldCycles = 4;
static bool g_standbySmartModeZero = false;
static int g_dischargeFixed = 0;
static int g_intervalCfg = 4500;
static bool g_idleSkipEnabled = false;
static int g_idleUnchangedNeed = 3, g_idleSkipSeconds = 44;
static bool g_gridRevDynamic = true;
static int JUMP_THRESHOLD = 36, CONCENTRATE_HOLD_CYCLES = 27, IDLE_SKIP_CYCLES = 10;
static const int STANDBY_HOLD_CYCLES = 15;

static float g_smOut = 0, g_smCh = 0;
static bool g_smOutInit = false, g_smChInit = false;
static int g_idleUnchangedCount = 0, g_idleSkipRemaining = 0;
// Letzter /api/state-Abruf (Web-Dash pollt alle 2 s) - solange jemand hinschaut, kein Sparmodus
static unsigned long g_lastStateReqMs = 0;
static bool dashWatching() { return g_lastStateReqMs != 0 && (unsigned long)(millis() - g_lastStateReqMs) < 10000UL; }
static bool g_idleSkipActiveThisCycle = false, g_allMaxedLogged = false;

static int nDev() { return g_ndev; }

static int cfgInt(JsonVariant v, int def) {
  if (v.is<int>()) return v.as<int>();
  if (v.is<float>()) return (int)lroundf(v.as<float>());
  return def;
}
static float cfgFloat(JsonVariant v, float def) {
  if (v.is<float>() || v.is<int>()) return v.as<float>();
  return def;
}

static void loadRegConfig() {
  JsonObject r = g_cfg["regulation"].as<JsonObject>();
  g_intervalCfg = cfgInt(r["intervalMs"], 4500);
  if (g_intervalCfg < 1000) g_intervalCfg = 1000;
  g_setpoint = cfgInt(r["setpoint"], 40);
  g_hysteresis = cfgInt(r["hysteresis"], 12);
  g_dampingFactor = cfgFloat(r["dampingFactor"], 0.65f);
  g_dischargeResetMargin = cfgInt(r["dischargeResetMargin"], 20);
  g_chargeResetMargin = cfgInt(r["chargeResetMargin"], 10);
  g_reverseStartupPower = cfgInt(r["reverseStartupPower"], 35);
  g_reverseStopPower = cfgInt(r["reverseStopPower"], 15);
  g_dischargeStartupPower = cfgInt(r["dischargeStartupPower"], 35);
  g_dischargeStopPower = cfgInt(r["dischargeStopPower"], 15);
  g_directionChangeHoldCycles = cfgInt(r["directionChangeHoldCycles"], 4);
  g_standbySmartModeZero = r["standbySmartModeZero"] | false;
  g_dischargeFixed = cfgInt(r["dischargeFixed"], 0);
  JsonObject db = r["discharge"].as<JsonObject>();
  if (db) { g_disBelow = cfgInt(db["concentrateBelow"], 780); g_disAbove = cfgInt(db["spreadAbove"], 1200); }
  JsonObject cb = r["charge"].as<JsonObject>();
  if (cb) { g_chgBelow = cfgInt(cb["concentrateBelow"], 1000); g_chgAbove = cfgInt(cb["spreadAbove"], 2400); }
  JsonObject rb = r["rebalance"].as<JsonObject>();
  if (rb) g_socMargin = cfgInt(rb["socMargin"], 10);
  JsonObject is = r["idleSkip"].as<JsonObject>();
  if (is) {
    g_idleSkipEnabled = is["enabled"] | false;
    g_idleUnchangedNeed = cfgInt(is["cyclesUnchanged"], 3);
    g_idleSkipSeconds = cfgInt(is["maxSkipSeconds"], 44);
  }
  const char* grm = r["gridReverseMode"] | "dynamic";
  g_gridRevDynamic = (strcmp(grm, "dynamic") == 0);

  // Grenzen/abgeleitete Werte (wie Node prepare())
  if (g_setpoint < -1000) g_setpoint = -1000;
  if (g_setpoint > 1000) g_setpoint = 1000;
  if (g_hysteresis < 5) g_hysteresis = 5;
  if (g_hysteresis > 40) g_hysteresis = 40;
  if (g_dampingFactor < 0.4f) g_dampingFactor = 0.4f;
  if (g_dampingFactor > 0.8f) g_dampingFactor = 0.8f;
  if (g_socMargin < 5) g_socMargin = 5;
  if (g_socMargin > 25) g_socMargin = 25;
  if (g_reverseStopPower >= g_reverseStartupPower) g_reverseStartupPower = g_reverseStopPower + 15;
  if (g_dischargeStopPower < 0) g_dischargeStopPower = 15;
  if (g_dischargeStopPower >= g_dischargeStartupPower) g_dischargeStartupPower = g_dischargeStopPower + 15;
  if (g_directionChangeHoldCycles < 4) g_directionChangeHoldCycles = 4;
  if (g_directionChangeHoldCycles > 20) g_directionChangeHoldCycles = 20;
  if (g_disBelow < 35) g_disBelow = 35;
  if (g_disAbove < 50) g_disAbove = 50;
  if (g_disBelow >= g_disAbove) g_disAbove = g_disBelow + 15;
  if (g_chgBelow < 35) g_chgBelow = 35;
  if (g_chgAbove < 50) g_chgAbove = 50;
  if (g_chgBelow >= g_chgAbove) g_chgAbove = g_chgBelow + 15;
  JUMP_THRESHOLD = 3 * g_hysteresis > 50 ? 50 : 3 * g_hysteresis;
  g_jumpFactor = cfgFloat(r["jumpFactor"], 0.9f);
  if (g_jumpFactor < 0.4f) g_jumpFactor = 0.4f;
  if (g_jumpFactor > 0.9f) g_jumpFactor = 0.9f;
  g_jumpBothWays = (r["jumpBothWays"] | false);
  float chm = cfgFloat(r["concentrateHoldMinutes"], 3);
  CONCENTRATE_HOLD_CYCLES = (int)lroundf(chm * 60000.0f / g_intervalCfg);
  if (CONCENTRATE_HOLD_CYCLES < 5) CONCENTRATE_HOLD_CYCLES = 5;
  if (g_idleSkipSeconds < g_intervalCfg / 1000) g_idleSkipSeconds = g_intervalCfg / 1000;
  IDLE_SKIP_CYCLES = (int)lroundf((float)g_idleSkipSeconds * 1000.0f / g_intervalCfg);
  if (IDLE_SKIP_CYCLES < 3) IDLE_SKIP_CYCLES = 3;

  g_mqHasDevices = mqttHasDevices();
  for (int k = 0; k < MAX_RDEV; k++) g_chargeLimit[k] = 0;
  g_lastSchedKey = "";
  // Geräte
  JsonArray da = g_cfg["devices"].as<JsonArray>();
  g_ndev = (int)da.size();
  if (g_ndev > MAX_RDEV) g_ndev = MAX_RDEV;
  int i = 0;
  for (JsonObject d : da) {
    if (i >= MAX_RDEV) break;
    RegDev& rd = g_rd[i];
    rd = RegDev();
    rd.id = d["id"] | "";
    rd.label = d["label"] | "";
    rd.ip = d["ip"] | "";
    rd.minSoc = cfgInt(d["minSoc"], 10);
    rd.maxSoc = cfgInt(d["maxSoc"], 100);
    if (rd.minSoc < 5) rd.minSoc = 5;
    if (rd.minSoc > 95) rd.minSoc = 95;
    if (rd.maxSoc < rd.minSoc + 5) rd.maxSoc = rd.minSoc + 5;
    if (rd.maxSoc > 100) rd.maxSoc = 100;
    rd.maxOutput = cfgInt(d["maxOutput"], 2400);
    rd.maxInputPower = cfgInt(d["maxInputPower"], 2400);
    rd.inputLimit = cfgInt(d["inputLimit"], 0);
    if (rd.inputLimit < 0) rd.inputLimit = 0;
    if (rd.inputLimit > rd.maxInputPower) rd.inputLimit = rd.maxInputPower;
    rd.dischargeAllowed = d["dischargeAllowed"] | true;
    rd.reverse = d["reverse"] | true;
    rd.participates = d["participates"] | true;
    rd.via = (const char*)(d["via"] | "local");
    rd.gridOffMode = cfgInt(d["gridOffMode"], 0);
    rd.transport = d["transport"] | "http";
    rd.prodkey = d["prodkey"] | "";
    rd.deviceId = d["deviceId"] | "";
    rd.kind = d["kind"] | "";
    i++;
  }
}

// ---------------------------------------------------------------- Statistik (RAM + LittleFS)
static int STAT_BUCKETS = 96;         // Anzahl 15-min-Buckets: 2880 (30 Tage) im PSRAM, sonst 96 (24 h)
struct StatBucket {
  uint32_t ts = 0;
  float sumPv = 0, sumGrid = 0, sumGi = 0, sumGe = 0, sumDis = 0, sumChg = 0, sumHome = 0;
  float socSum = 0, secs = 0;
  int n = 0;
  float sumSet = 0;                    // Sollwert * Sekunden (fuer "Erweiterte Verlaeufe")
  float dSoc[8] = {0}, dSec[8] = {0};  // SOC * Sekunden und Sekunden je Geraet
  float lw[MAX_LOADS] = {0};           // Leistung * Sekunden je Shelly (Kennung in lid)
  char lid[MAX_LOADS][12] = {{0}};
};
static StatBucket* g_buckets = nullptr;
// Tageswerte: 10 Jahre (3650 Tage) – Array liegt im PSRAM, Datei nur bei Tageswechsel
static const int MAX_DAYS = 3650;
struct DayStat {
  char date[11] = "";
  float sumPv = 0, sumGrid = 0, sumGi = 0, sumGe = 0, sumDis = 0, sumChg = 0, sumHome = 0;
  float secs = 0;
};
static DayStat* g_days = nullptr;
static int g_dayCount = 0;
static unsigned long g_lastDailySave = 0;
static String g_lastDayKey = "";
// Allocator: ArduinoJson-Dokumente für das Tages-Archiv im PSRAM statt internem Heap
struct SpiRamAllocator : ArduinoJson::Allocator {
  void* allocate(size_t size) override {
    void* p = heap_caps_malloc(size, MALLOC_CAP_SPIRAM);
    return p ? p : malloc(size);
  }
  void deallocate(void* ptr) override { if (ptr) free(ptr); }
  void* reallocate(void* ptr, size_t n) override {
    void* p = heap_caps_realloc(ptr, n, MALLOC_CAP_SPIRAM);
    return p ? p : realloc(ptr, n);
  }
};
static void initDays() {
  if (!g_buckets) {
    g_buckets = (StatBucket*)heap_caps_calloc(2880, sizeof(StatBucket), MALLOC_CAP_SPIRAM);
    if (g_buckets) STAT_BUCKETS = 2880;
    else { STAT_BUCKETS = 96; g_buckets = (StatBucket*)calloc(96, sizeof(StatBucket)); }
    Serial.printf("Verlaufs-Buckets: %d (%s)\n", STAT_BUCKETS, STAT_BUCKETS == 2880 ? "PSRAM" : "RAM");
  }
  if (g_days) return;
  g_days = (DayStat*)heap_caps_malloc(sizeof(DayStat) * MAX_DAYS, MALLOC_CAP_SPIRAM);
  if (!g_days) g_days = (DayStat*)malloc(sizeof(DayStat) * MAX_DAYS);
  if (g_days) memset(g_days, 0, sizeof(DayStat) * MAX_DAYS);
  Serial.printf("Tages-Archiv: %d Tage, %u B (%s)\n", MAX_DAYS,
                (unsigned)(sizeof(DayStat) * MAX_DAYS), g_days ? "ok" : "FEHLER");
}
static unsigned long g_lastSampleMs = 0;
static unsigned long g_lastStatsSave = 0;
static long g_lastPv = 0, g_lastDis = 0, g_lastChg = 0, g_lastAvail = 0;
static float g_lastSocAvg = 0;

static String dateKey(time_t t) {
  struct tm tmv;
  localtime_r(&t, &tmv);
  char b[12];
  snprintf(b, sizeof(b), "%04d-%02d-%02d", tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday);
  return String(b);
}

static StatBucket* bucketFor(uint32_t ts) {
  int slot = (int)((ts / 900) % STAT_BUCKETS);
  StatBucket& b = g_buckets[slot];
  if (b.ts != ts) b = StatBucket();
  b.ts = ts;
  return &b;
}

static DayStat* dayStatFor(time_t t) {
  if (!g_days) return nullptr;
  String k = dateKey(t);
  const char* kc = k.c_str();
  // Schneller Pfad: laufender Tag ist der letzte Eintrag
  if (g_dayCount > 0 && strcmp(g_days[g_dayCount - 1].date, kc) == 0) return &g_days[g_dayCount - 1];
  for (int i = g_dayCount - 2; i >= 0; i--)
    if (strcmp(g_days[i].date, kc) == 0) return &g_days[i];
  if (g_dayCount >= MAX_DAYS) {
    // 10 Jahre voll: ältesten Tag verwerfen
    memmove(g_days, g_days + 1, sizeof(DayStat) * (MAX_DAYS - 1));
    g_dayCount = MAX_DAYS - 1;
  }
  DayStat& d = g_days[g_dayCount++];
  d = DayStat();
  strncpy(d.date, kc, sizeof(d.date) - 1);
  return &d;
}

static DayStat* findDay(const String& k) {
  if (!g_days) return nullptr;
  for (int i = g_dayCount - 1; i >= 0; i--)
    if (strcmp(g_days[i].date, k.c_str()) == 0) return &g_days[i];
  return nullptr;
}

// Tages-Archiv als JSON streamen (kein grosses JsonDocument im Heap)
static void saveDaily() {
  if (!g_days) return;
  File f = LittleFS.open("/daily.json", "w");
  if (!f) return;
  f.print('[');
  bool first = true;
  for (int i = 0; i < g_dayCount; i++) {
    DayStat& x = g_days[i];
    if (x.date[0] == 0) continue;
    if (!first) f.print(',');
    first = false;
    if (!f.printf("{\"date\":\"%s\",\"pv\":%.2f,\"g\":%.2f,\"gi\":%.2f,\"ge\":%.2f,\"d\":%.2f,\"c\":%.2f,\"h\":%.2f,\"sec\":%.2f}",
                  x.date, x.sumPv, x.sumGrid, x.sumGi, x.sumGe, x.sumDis, x.sumChg, x.sumHome, x.secs)) break;
  }
  f.print(']');
  f.close();
  g_lastDailySave = millis();
}

// ---------------------------------------------------------------- Shelly: Verbraucher, Solar, externer Akku
// Lokal und nur lesend (Gen2+: Switch/PM1/EM1). Daten im PSRAM, Sicherung als Binaerdatei in LittleFS.
#define MAX_LDAY 16000
#define MAX_LSESS 4000
struct LDayRec { char id[12]; char date[11]; float a, b, peak, ref; };      // a = erzeugt/geladen/Energie (Wh), b = entladen (Wh), ref = Zaehlerstand zu Tagesbeginn (Wh, <0 = keiner)
struct LSessRec { char id[12]; uint32_t start, end; float wh, peak; uint8_t open; };
static LDayRec* g_ld = nullptr;
static int g_ldN = 0;
static LSessRec* g_ls = nullptr;
static int g_lsN = 0;
static bool g_ldDirty = false, g_lsDirty = false;
static unsigned long g_ldSaved = 0, g_lsSaved = 0;

struct LoadRt {
  bool used = false;
  char id[12] = "";
  String label, icon, ip, mode, kind;
  bool inHouse = true, invert = false;
  int channel = 0, minW = 50;
  uint8_t chMask = 1;
  bool available = false;
  String error;
  bool on = false;
  float powerW = 0, voltage = NAN, currentA = NAN, totalWh = NAN, tempC = NAN;
  float todayA = 0, todayB = 0, peakToday = 0;
  bool running = false;
  bool sessActive = false;
  uint32_t sessStart = 0, belowSince = 0;
  float sessStartWh = 0, sessWhInt = 0, sessPeak = 0, sessWh = 0;
  bool lastValid = false;
  uint32_t lastStart = 0, lastEnd = 0;
  float lastWh = 0, lastPeak = 0;
  char dayKey[11] = "";
  unsigned long lastOkMs = 0, lastTickMs = 0, nextPollMs = 0;
  int failStreak = 0;
};
static LoadRt g_lr[MAX_LOADS];
static int g_lrN = 0;
static float g_loadExclW = 0;          // Leistung der Verbraucher, die NICHT im Hausverbrauch mitzaehlen
static unsigned long g_lrRound = 0;
static const int LOAD_ENDE_S = 300;    // so lange unter der Schwelle = Vorgang beendet
static const float LOAD_MIN_WH = 50;   // kleinere Vorgaenge sind Messrauschen
static const char* LOAD_ICONS_OK = "|car|bike|washer|dryer|dish|fridge|freezer|oven|cooker|boiler|heat|pump|ac|pc|light|plug|bolt|";

static void loadsAlloc() {
  if (!g_ld) {
    g_ld = (LDayRec*)heap_caps_calloc(MAX_LDAY, sizeof(LDayRec), MALLOC_CAP_SPIRAM);
    if (!g_ld) g_ld = (LDayRec*)calloc(MAX_LDAY / 8, sizeof(LDayRec));
  }
  if (!g_ls) {
    g_ls = (LSessRec*)heap_caps_calloc(MAX_LSESS, sizeof(LSessRec), MALLOC_CAP_SPIRAM);
    if (!g_ls) g_ls = (LSessRec*)calloc(MAX_LSESS / 8, sizeof(LSessRec));
  }
}

static void loadsSaveBin(const char* path, const void* data, int n, size_t rec) {
  File f = LittleFS.open(path, "w");
  if (!f) return;
  uint32_t hdr[2] = { 0x5a4c4431u, (uint32_t)n };
  f.write((const uint8_t*)hdr, 8);
  const uint8_t* p = (const uint8_t*)data;
  size_t total = (size_t)n * rec, off = 0;
  while (off < total) { size_t c = total - off > 4096 ? 4096 : total - off; f.write(p + off, c); off += c; yield(); }
  f.close();
}
static int loadsLoadBin(const char* path, void* data, int maxN, size_t rec) {
  File f = LittleFS.open(path, "r");
  if (!f) return 0;
  uint32_t hdr[2];
  if (f.read((uint8_t*)hdr, 8) != 8 || hdr[0] != 0x5a4c4431u) { f.close(); return 0; }
  int n = (int)hdr[1];
  if (n > maxN) n = maxN;
  size_t total = (size_t)n * rec, off = 0;
  uint8_t* p = (uint8_t*)data;
  while (off < total) { int c = f.read(p + off, total - off > 4096 ? 4096 : total - off); if (c <= 0) break; off += c; }
  f.close();
  return (int)(off / rec);
}
static void loadsSaveDue(bool force = false) {
  if (g_ldDirty && (force || millis() - g_ldSaved > 1800000UL)) { g_ldSaved = millis(); g_ldDirty = false; loadsSaveBin("/ldays.bin", g_ld, g_ldN, sizeof(LDayRec)); }
  if (g_lsDirty && (force || millis() - g_lsSaved > 600000UL)) { g_lsSaved = millis(); g_lsDirty = false; loadsSaveBin("/lsess.bin", g_ls, g_lsN, sizeof(LSessRec)); }
}

static LDayRec* ldayFind(const char* date, const char* id, bool create) {
  if (!g_ld) return nullptr;
  for (int i = g_ldN - 1; i >= 0; i--)
    if (strcmp(g_ld[i].date, date) == 0 && strcmp(g_ld[i].id, id) == 0) return &g_ld[i];
  if (!create || g_ldN >= MAX_LDAY) return nullptr;
  LDayRec& r = g_ld[g_ldN++];
  memset(&r, 0, sizeof(r));
  strncpy(r.id, id, sizeof(r.id) - 1);
  strncpy(r.date, date, sizeof(r.date) - 1);
  r.ref = -1;
  return &r;
}
static LSessRec* lsessFind(const char* id, uint32_t start) {
  for (int i = g_lsN - 1; i >= 0 && i >= g_lsN - 400; i--)
    if (g_ls[i].start == start && strcmp(g_ls[i].id, id) == 0) return &g_ls[i];
  return nullptr;
}
static void lsessDrop(const char* id, uint32_t start) {
  LSessRec* s = lsessFind(id, start);
  if (!s) return;
  int i = (int)(s - g_ls);
  memmove(&g_ls[i], &g_ls[i + 1], sizeof(LSessRec) * (g_lsN - i - 1));
  g_lsN--;
  g_lsDirty = true;
}
static void lsessUpdate(const char* id, uint32_t start, float wh, float peak, uint32_t ts, bool done) {
  LSessRec* s = lsessFind(id, start);
  if (!s) {
    if (g_lsN >= MAX_LSESS) { memmove(&g_ls[0], &g_ls[1], sizeof(LSessRec) * (g_lsN - 1)); g_lsN--; }
    s = &g_ls[g_lsN++];
    memset(s, 0, sizeof(*s));
    strncpy(s->id, id, sizeof(s->id) - 1);
    s->start = start;
  }
  s->wh = wh; s->peak = peak; s->end = ts; s->open = done ? 0 : 1;
  g_lsDirty = true;
}

static String loadNewId() {
  static const char* A = "0123456789abcdefghijklmnopqrstuvwxyz";
  String s = "l";
  for (int i = 0; i < 6; i++) s += A[esp_random() % 36];
  return s;
}

// Kanalauswahl als Maske: Bit 0..3 = Kanal/Phase 0..3 (werden addiert), 0x80 = alle
static uint8_t chMaskFrom(JsonVariantConst chs, int fallback) {
  uint8_t m = 0;
  if (chs.is<JsonArrayConst>()) {
    for (JsonVariantConst v : chs.as<JsonArrayConst>()) {
      if (v.is<const char*>()) {
        String t = String(v.as<const char*>()); t.toLowerCase();
        if (t == "alle" || t == "all" || t == "*") return 0x80;
        if (t.length() == 1 && t[0] >= '0' && t[0] <= '3') m |= (uint8_t)(1 << (t[0] - '0'));
      } else if (v.is<int>()) {
        int n = v.as<int>();
        if (n == -1) return 0x80;
        if (n >= 0 && n <= 3) m |= (uint8_t)(1 << n);
      }
    }
  } else if (chs.is<const char*>()) {
    String t = String(chs.as<const char*>()); t.toLowerCase();
    if (t.indexOf("alle") >= 0 || t.indexOf("all") >= 0 || t.indexOf('*') >= 0) return 0x80;
    for (unsigned i = 0; i < t.length(); i++) if (t[i] >= '0' && t[i] <= '3') m |= (uint8_t)(1 << (t[i] - '0'));
  }
  if (!m) { if (fallback < 0) fallback = 0; if (fallback > 3) fallback = 3; m = (uint8_t)(1 << fallback); }
  return m;
}
static int chMaskFirst(uint8_t m) { for (int i = 0; i < 4; i++) if (m & (1 << i)) return i; return 0; }

// Config bereinigen (beim Speichern): ip Pflicht, eindeutige Kennungen, Werte begrenzen
static void normalizeLoadsCfg(JsonObject cfgIn) {
  if (!cfgIn["loads"].is<JsonArray>()) { cfgIn.remove("loads"); return; }
  JsonDocument tmp;
  JsonArray out = tmp.to<JsonArray>();
  std::vector<String> used;
  for (JsonObject it : cfgIn["loads"].as<JsonArray>()) {
    String ip = String((const char*)(it["ip"] | ""));
    ip.trim();
    if (!ip.length()) continue;
    if ((int)out.size() >= MAX_LOADS) break;
    String id = String((const char*)(it["id"] | ""));
    String clean;
    for (size_t i = 0; i < id.length(); i++) { char c = id[i]; if (isalnum((unsigned char)c) || c == '_' || c == '-') clean += c; }
    id = clean;
    if (id.length() > 10) id = id.substring(0, 10);
    bool dup = false;
    for (auto& u : used) if (u == id) dup = true;
    if (!id.length() || dup) { do { id = loadNewId(); dup = false; for (auto& u : used) if (u == id) dup = true; } while (dup); }
    used.push_back(id);
    String kind = String((const char*)(it["kind"] | "load"));
    if (kind != "solar" && kind != "battery") kind = "load";
    String icon = String((const char*)(it["icon"] | ""));
    if (kind == "solar") icon = "solar";
    else if (kind == "battery") icon = "battery";
    else if (!icon.length() || String(LOAD_ICONS_OK).indexOf("|" + icon + "|") < 0) icon = "plug";
    String label = String((const char*)(it["label"] | ""));
    label.trim();
    if (label.length() > 40) label = label.substring(0, 40);
    if (!label.length()) label = kind == "solar" ? "Solar" : kind == "battery" ? "Akku" : "Verbraucher";
    int ch0 = it["channel"] | 0; if (ch0 < 0) ch0 = 0; if (ch0 > 3) ch0 = 3;
    JsonVariantConst chv = it["channels"];
    uint8_t chm = chMaskFrom(chv, ch0);
    int ch = chMaskFirst(chm);
    int minW = it["minW"] | (kind == "load" ? 50 : 20); if (minW < 1) minW = 1; if (minW > 2000) minW = 2000;
    String mode = String((const char*)(it["mode"] | ""));
    if (kind != "load") mode = "days";
    else if (mode != "days" && mode != "sessions") mode = (icon == "car") ? "sessions" : "days";
    JsonObject o = out.add<JsonObject>();
    o["id"] = id; o["label"] = label; o["type"] = "shelly"; o["ip"] = ip; o["channel"] = ch; o["icon"] = icon;
    if (chm == 0x80) { JsonArray ca = o["channels"].to<JsonArray>(); ca.add(-1); }
    else if (chm & (chm - 1)) { JsonArray ca = o["channels"].to<JsonArray>(); for (int q = 0; q < 4; q++) if (chm & (1 << q)) ca.add(q); }
    o["includeInHouse"] = kind == "load" ? (it["includeInHouse"] | true) : true;
    o["minW"] = minW; o["mode"] = mode; o["kind"] = kind; o["invert"] = (kind == "battery") && (it["invert"] | false);
  }
  cfgIn["loads"] = out;
}

static void loadsSync() {
  loadsAlloc();
  JsonArray arr = g_cfg["loads"].as<JsonArray>();
  LoadRt old[MAX_LOADS];
  for (int i = 0; i < MAX_LOADS; i++) old[i] = g_lr[i];
  int n = 0;
  if (!arr.isNull()) {
    for (JsonObject it : arr) {
      if (n >= MAX_LOADS) break;
      const char* ip = it["ip"] | "";
      if (!ip[0]) continue;
      LoadRt& L = g_lr[n];
      const char* id = it["id"] | "";
      // Zustand behalten, wenn die Kennung schon da war
      bool kept = false;
      for (int k = 0; k < MAX_LOADS; k++) if (old[k].used && strcmp(old[k].id, id) == 0) { L = old[k]; kept = true; break; }
      if (!kept) L = LoadRt();
      L.used = true;
      strncpy(L.id, id, sizeof(L.id) - 1); L.id[sizeof(L.id) - 1] = 0;
      L.label = String((const char*)(it["label"] | "")); L.icon = String((const char*)(it["icon"] | "plug")); L.ip = ip;
      L.mode = String((const char*)(it["mode"] | "days")); L.kind = String((const char*)(it["kind"] | "load"));
      L.inHouse = it["includeInHouse"] | true; L.invert = it["invert"] | false;
      L.channel = it["channel"] | 0; L.minW = it["minW"] | 50;
      { JsonVariantConst chv = it["channels"]; L.chMask = chMaskFrom(chv, L.channel); }
      n++;
    }
  }
  for (int i = n; i < MAX_LOADS; i++) g_lr[i].used = false;
  g_lrN = n;
}

// ---- Lesen (Gen2+): Switch.GetStatus, PM1.GetStatus, EM1.GetStatus
static bool shellyFetch(const String& ip, const char* method, int ch, JsonDocument& out, int& code) {
  HTTPClient http;
  http.setConnectTimeout(900);
  http.setTimeout(1600);
  if (!http.begin(String("http://") + ip + "/rpc/" + method + "?id=" + ch)) return false;
  code = http.GET();
  if (code != 200) { http.end(); return false; }
  String body = http.getString();
  http.end();
  return !deserializeJson(out, body);
}
struct ShReading { bool on; float p, v, a, totWh, tC; };
static const char SH_PH[3] = { 'a', 'b', 'c' };
// Zaehlerstand (Wh) aus EMData (gesamt/Phase) bzw. EM1Data, NAN wenn nicht vorhanden
static float shEnergy(const String& ip, bool em1, int ch, int phase) {
  JsonDocument j; int code = 0;
  if (em1) {
    if (!shellyFetch(ip, "EM1Data.GetStatus", ch, j, code)) return NAN;
    return j["total_act_energy"].isNull() ? NAN : (float)(j["total_act_energy"] | 0.0f);
  }
  if (!shellyFetch(ip, "EMData.GetStatus", 0, j, code)) return NAN;
  if (phase >= 1 && phase <= 3) {
    String k = String(SH_PH[phase - 1]) + "_total_act_energy";
    return j[k.c_str()].isNull() ? NAN : (float)(j[k.c_str()] | 0.0f);
  }
  return j["total_act"].isNull() ? NAN : (float)(j["total_act"] | 0.0f);
}
static bool readShellyOne(const String& ip, int ch, bool source, ShReading& r, String& err) {
  const char* order[4] = { "Switch", "PM1", "EM", "EM1" };
  if (source) { order[0] = "PM1"; order[1] = "EM1"; order[2] = "EM"; order[3] = "Switch"; }
  int code = 0;
  for (int k = 0; k < 4; k++) {
    JsonDocument j;
    String m = String(order[k]) + ".GetStatus";
    bool isEm = strcmp(order[k], "EM") == 0;
    if (!shellyFetch(ip, m.c_str(), isEm ? 0 : ch, j, code)) { if (code < 0) { err = "nicht erreichbar"; return false; } continue; }
    if (strcmp(order[k], "EM1") == 0) {
      r.p = j["act_power"] | 0.0f; r.on = r.p != 0; r.v = j["voltage"] | NAN; r.a = j["current"] | NAN; r.tC = NAN;
      r.totWh = shEnergy(ip, true, ch, 0);
      return true;
    }
    if (isEm) {
      int ph = (ch >= 1 && ch <= 3) ? ch : 0;
      if (ph) {
        String x = String(SH_PH[ph - 1]);
        r.p = j[(x + "_act_power").c_str()] | 0.0f;
        r.v = j[(x + "_voltage").c_str()] | NAN; r.a = j[(x + "_current").c_str()] | NAN;
      } else {
        r.p = j["total_act_power"] | 0.0f;
        float vs = 0; int vn = 0;
        for (int q = 0; q < 3; q++) { String kk = String(SH_PH[q]) + "_voltage"; if (!j[kk.c_str()].isNull()) { vs += (float)(j[kk.c_str()] | 0.0f); vn++; } }
        r.v = vn ? vs / vn : NAN;
        r.a = j["total_current"].isNull() ? NAN : (float)(j["total_current"] | 0.0f);
      }
      r.on = source ? (r.p != 0) : (r.p > 0); r.tC = NAN;
      r.totWh = shEnergy(ip, false, 0, ph);
      return true;
    }
    r.p = j["apower"] | 0.0f;
    r.on = j["output"].is<bool>() ? j["output"].as<bool>() : (r.p > 0);
    r.v = j["voltage"].isNull() ? NAN : (float)(j["voltage"] | 0.0f);
    r.a = j["current"].isNull() ? NAN : (float)(j["current"] | 0.0f);
    r.totWh = j["aenergy"]["total"].isNull() ? NAN : (float)(j["aenergy"]["total"] | 0.0f);
    r.tC = j["temperature"]["tC"].isNull() ? NAN : (float)(j["temperature"]["tC"] | 0.0f);
    return true;
  }
  err = code > 0 ? String("HTTP ") + code : String("keine Antwort");
  return false;
}
// Mehrere Kanaele/Phasen addieren; Maske 0x80 = alle (Dreiphasen-Zaehler: Summe, sonst Kanal 0..3 bis einer fehlt)
static bool readShellyEsp(const String& ip, uint8_t mask, bool source, ShReading& r, String& err) {
  if (mask == 0x80) {
    JsonDocument j; int code = 0;
    if (shellyFetch(ip, "EM.GetStatus", 0, j, code)) return readShellyOne(ip, 0, source, r, err);   // EM ch 0 = Summe
    if (code < 0) { err = "nicht erreichbar"; return false; }
    bool first = true; int n = 0; float vs = 0, as = 0, ws = 0, tmax = NAN; int vn = 0, an = 0; bool allWh = true, on = false; float ps = 0;
    for (int ch = 0; ch <= 3; ch++) {
      ShReading x; String e2;
      if (!readShellyOne(ip, ch, source, x, e2)) { if (first) { err = e2; return false; } break; }
      first = false; n++;
      ps += x.p; on = on || x.on;
      if (!isnan(x.v)) { vs += x.v; vn++; }
      if (!isnan(x.a)) { as += x.a; an++; }
      if (isnan(x.totWh)) allWh = false; else ws += x.totWh;
      if (!isnan(x.tC)) tmax = isnan(tmax) ? x.tC : fmaxf(tmax, x.tC);
    }
    r.p = ps; r.on = on; r.v = vn ? vs / vn : NAN; r.a = an ? as : NAN; r.totWh = allWh ? ws : NAN; r.tC = tmax;
    return true;
  }
  int cnt = 0; for (int i = 0; i < 4; i++) if (mask & (1 << i)) cnt++;
  if (cnt <= 1) return readShellyOne(ip, chMaskFirst(mask), source, r, err);
  float ps = 0, vs = 0, as = 0, ws = 0, tmax = NAN; int vn = 0, an = 0; bool allWh = true, on = false;
  for (int i = 0; i < 4; i++) {
    if (!(mask & (1 << i))) continue;
    ShReading x;
    if (!readShellyOne(ip, i, source, x, err)) return false;
    ps += x.p; on = on || x.on;
    if (!isnan(x.v)) { vs += x.v; vn++; }
    if (!isnan(x.a)) { as += x.a; an++; }
    if (isnan(x.totWh)) allWh = false; else ws += x.totWh;
    if (!isnan(x.tC)) tmax = isnan(tmax) ? x.tC : fmaxf(tmax, x.tC);
  }
  r.p = ps; r.on = on; r.v = vn ? vs / vn : NAN; r.a = an ? as : NAN; r.totWh = allWh ? ws : NAN; r.tC = tmax;
  return true;
}

static void loadApply(LoadRt& L, const ShReading& r, time_t nowT) {
  unsigned long nowMs = millis();
  L.available = true; L.error = ""; L.lastOkMs = nowMs; L.failStreak = 0;
  L.voltage = r.v; L.currentA = r.a; L.tempC = r.tC;
  bool isSrc = L.kind != "load";
  float p = r.p;
  if (L.kind == "solar") p = fabsf(p);
  else if (L.kind == "battery" && L.invert) p = -p;
  else if (!isSrc) p = p < 0 ? 0 : p;
  p = roundf(p * 10.0f) / 10.0f;
  L.powerW = p;
  L.on = isSrc ? fabsf(p) >= 1 : r.on;
  L.running = fabsf(p) >= L.minW;
  L.totalWh = r.totWh;
  String dk = dateKey(nowT);
  if (strcmp(L.dayKey, dk.c_str()) != 0) { strncpy(L.dayKey, dk.c_str(), 10); L.dayKey[10] = 0; L.peakToday = 0; }
  L.peakToday = fmaxf(L.peakToday, fabsf(p));
  float dtH = 0;
  if (L.lastTickMs > 0) { unsigned long d = nowMs - L.lastTickMs; if (d > 15000) d = 15000; dtH = (float)d / 3.6e6f; }
  L.lastTickMs = nowMs;
  LDayRec* rec = ldayFind(dk.c_str(), L.id, true);
  if (rec) {
    bool counter = !isSrc && !isnan(r.totWh);
    if (counter) {
      if (rec->ref < 0 || r.totWh < rec->ref) rec->ref = r.totWh;
      rec->a = fmaxf(0, r.totWh - rec->ref);
    } else {
      if (L.kind == "solar") rec->a += fmaxf(0, p) * dtH;
      else if (L.kind == "battery") { rec->a += fmaxf(0, p) * dtH; rec->b += fmaxf(0, -p) * dtH; }
      else rec->a += fmaxf(0, p) * dtH;
    }
    rec->peak = fmaxf(rec->peak, fabsf(p));
    L.todayA = rec->a; L.todayB = rec->b; L.peakToday = fmaxf(L.peakToday, rec->peak);
    g_ldDirty = true;
  }
  if (isSrc) return;
  // Vorgaenge (auch bei Tages-Verbrauchern, fuer die Anzeige "zuletzt")
  uint32_t ts = (uint32_t)nowT;
  L.sessWhInt += fmaxf(0, p) * dtH;
  if (L.running) {
    L.belowSince = 0;
    if (!L.sessActive) {
      L.sessActive = true; L.sessStart = ts; L.sessStartWh = isnan(r.totWh) ? 0 : r.totWh; L.sessWhInt = 0; L.sessPeak = 0;
      lsessUpdate(L.id, ts, 0, 0, ts, false);
    }
  }
  if (L.sessActive) {
    L.sessPeak = fmaxf(L.sessPeak, p);
    float wh = !isnan(r.totWh) ? fmaxf(0, r.totWh - L.sessStartWh) : L.sessWhInt;
    L.sessWh = wh;
    if (!L.running) {
      if (L.belowSince == 0) L.belowSince = ts;
      if (ts - L.belowSince >= (uint32_t)LOAD_ENDE_S) {
        bool small = wh < LOAD_MIN_WH;
        if (small) lsessDrop(L.id, L.sessStart);
        else {
          lsessUpdate(L.id, L.sessStart, wh, L.sessPeak, L.belowSince, true);
          L.lastValid = true; L.lastStart = L.sessStart; L.lastEnd = L.belowSince; L.lastWh = wh; L.lastPeak = L.sessPeak;
          logLine(L.label + ": Vorgang beendet (" + String(wh / 1000.0f, 2) + " kWh)");
          loadsSaveDue(true);
        }
        L.sessActive = false; L.sessStart = 0; L.belowSince = 0;
        return;
      }
    }
    lsessUpdate(L.id, L.sessStart, wh, L.sessPeak, ts, false);
  }
}

static void loadsUpdateExcl() {
  float ex = 0;
  for (int i = 0; i < g_lrN; i++) {
    const LoadRt& L = g_lr[i];
    if (L.used && L.available && L.kind == "load" && !L.inHouse) ex += L.powerW;
  }
  g_loadExclW = ex;
}

// Ein Durchgang: hoechstens EINE Abfrage pro Aufruf (kein langes Blockieren)
static void loadsTick() {
  if (g_lrN == 0) { g_loadExclW = 0; return; }
  if (WiFi.status() != WL_CONNECTED) return;
  unsigned long now = millis();
  for (int step = 0; step < g_lrN; step++) {
    int i = (int)((g_lrRound + step) % g_lrN);
    LoadRt& L = g_lr[i];
    if (!L.used || (long)(now - L.nextPollMs) < 0) continue;
    g_lrRound = i + 1;
    time_t nowT = time(nullptr);
    if (nowT < 1700000000) return;
    ShReading r; String err;
    if (readShellyEsp(L.ip, L.chMask, L.kind != "load", r, err)) {
      loadApply(L, r, nowT);
      L.nextPollMs = millis() + 4000UL;
    } else {
      L.error = err; L.failStreak++;
      if (millis() - L.lastOkMs > 30000UL || L.lastOkMs == 0) { L.available = false; L.powerW = 0; L.on = false; L.running = false; }
      unsigned long back = 4000UL << (L.failStreak > 3 ? 3 : L.failStreak);   // 8 s ... 32 s
      L.nextPollMs = millis() + back;
    }
    loadsUpdateExcl();
    break;
  }
  loadsSaveDue(false);
}

static void loadsExtra(long& pv, long& chg, long& dis) {
  pv = 0; chg = 0; dis = 0;
  for (int i = 0; i < g_lrN; i++) {
    const LoadRt& L = g_lr[i];
    if (!L.used || !L.available) continue;
    if (L.kind == "solar") pv += lroundf(fmaxf(0, L.powerW));
    else if (L.kind == "battery") { if (L.powerW >= 0) chg += lroundf(L.powerW); else dis += lroundf(-L.powerW); }
  }
}

static void loadsStateJson(JsonArray arr) {
  for (int i = 0; i < g_lrN; i++) {
    const LoadRt& L = g_lr[i];
    if (!L.used) continue;
    JsonObject o = arr.add<JsonObject>();
    o["id"] = L.id; o["label"] = L.label; o["icon"] = L.icon; o["ip"] = L.ip; o["mode"] = L.mode; o["kind"] = L.kind;
    o["includeInHouse"] = L.inHouse; o["available"] = L.available;
    if (L.error.length()) o["error"] = L.error; else o["error"] = nullptr;
    o["on"] = L.on; o["powerW"] = L.powerW;
    if (!isnan(L.voltage)) o["voltage"] = L.voltage; else o["voltage"] = nullptr;
    if (!isnan(L.currentA)) o["currentA"] = L.currentA; else o["currentA"] = nullptr;
    if (!isnan(L.totalWh)) o["totalKwh"] = roundf(L.totalWh) / 1000.0f; else o["totalKwh"] = nullptr;
    if (!isnan(L.tempC)) o["tempC"] = L.tempC; else o["tempC"] = nullptr;
    o["todayKwh"] = roundf(L.todayA) / 1000.0f;
    o["todayKwh2"] = roundf(L.todayB) / 1000.0f;
    o["peakTodayW"] = (int)lroundf(L.peakToday);
    o["running"] = L.running;
    if (L.sessActive) {
      JsonObject s = o["session"].to<JsonObject>();
      s["start"] = L.sessStart; s["end"] = nullptr; s["kwh"] = roundf(L.sessWh) / 1000.0f; s["peakW"] = (int)lroundf(L.sessPeak);
    } else o["session"] = nullptr;
    if (L.lastValid) {
      JsonObject s = o["lastSession"].to<JsonObject>();
      s["start"] = L.lastStart; s["end"] = L.lastEnd; s["kwh"] = roundf(L.lastWh) / 1000.0f; s["peakW"] = (int)lroundf(L.lastPeak);
    } else o["lastSession"] = nullptr;
  }
}

static int loadIndexById(const String& id) {
  for (int i = 0; i < g_lrN; i++) if (g_lr[i].used && id == g_lr[i].id) return i;
  return -1;
}

// Beim Start: offene Vorgaenge abschliessen, letzten Vorgang je Verbraucher merken
static void loadsBoot() {
  loadsAlloc();
  g_ldN = g_ld ? loadsLoadBin("/ldays.bin", g_ld, MAX_LDAY, sizeof(LDayRec)) : 0;
  g_lsN = g_ls ? loadsLoadBin("/lsess.bin", g_ls, MAX_LSESS, sizeof(LSessRec)) : 0;
  for (int i = g_lsN - 1; i >= 0; i--) {
    if (!g_ls[i].open) continue;
    if (g_ls[i].wh < LOAD_MIN_WH) { memmove(&g_ls[i], &g_ls[i + 1], sizeof(LSessRec) * (g_lsN - i - 1)); g_lsN--; }
    else { g_ls[i].open = 0; if (g_ls[i].end < g_ls[i].start) g_ls[i].end = g_ls[i].start; }
    g_lsDirty = true;
  }
  loadsSync();
  for (int k = 0; k < g_lrN; k++) {
    for (int i = g_lsN - 1; i >= 0; i--) {
      if (g_ls[i].open || strcmp(g_ls[i].id, g_lr[k].id) != 0) continue;
      g_lr[k].lastValid = true; g_lr[k].lastStart = g_ls[i].start; g_lr[k].lastEnd = g_ls[i].end; g_lr[k].lastWh = g_ls[i].wh; g_lr[k].lastPeak = g_ls[i].peak;
      break;
    }
  }
}

// Daten entfernter Verbraucher nach 30 Tagen loeschen; kehrt einer zurueck, beginnt die Frist neu
static void loadsPrune(time_t nowT) {
  if (nowT < 1700000000) return;
  JsonDocument rm;
  { File f = LittleFS.open("/lremoved.json", "r"); if (f) { deserializeJson(rm, f); f.close(); } }
  std::vector<String> known;
  auto addKnown = [&](const char* id) { for (auto& k : known) if (k == id) return; known.push_back(String(id)); };
  for (int i = 0; i < g_ldN; i++) addKnown(g_ld[i].id);
  for (int i = 0; i < g_lsN; i++) addKnown(g_ls[i].id);
  for (JsonPair kv : rm.as<JsonObject>()) addKnown(kv.key().c_str());
  bool changed = false;
  for (auto& id : known) {
    bool active = false;
    for (int i = 0; i < g_lrN; i++) if (id == g_lr[i].id) active = true;
    if (active) { if (!rm[id].isNull()) { rm.remove(id); changed = true; } continue; }
    if (rm[id].isNull()) { rm[id] = (long)nowT; changed = true; continue; }
    if ((long)nowT - (long)(rm[id] | 0L) >= 30L * 86400L) {
      int w = 0;
      for (int i = 0; i < g_ldN; i++) if (id != g_ld[i].id) g_ld[w++] = g_ld[i];
      g_ldN = w;
      w = 0;
      for (int i = 0; i < g_lsN; i++) if (id != g_ls[i].id) g_ls[w++] = g_ls[i];
      g_lsN = w;
      rm.remove(id); changed = true; g_ldDirty = g_lsDirty = true;
      logLine("Verbraucher-Daten geloescht (30 Tage nicht mehr in der Konfiguration): " + id);
    }
  }
  if (changed) { File f = LittleFS.open("/lremoved.json", "w"); if (f) { serializeJson(rm, f); f.close(); } }
  loadsSaveDue(true);
}

// ---------------------------------------------------------------- Verlauf: 15-min-Buckets je Tag als Binaerdatei (/bk/YYYYMMDD.bin)
static uint32_t g_lastBkDay = 0;
static void saveBucketsDay(time_t t) {
  if (!g_buckets || t < 1700000000) return;
  struct tm tmv; localtime_r(&t, &tmv);
  tmv.tm_hour = 0; tmv.tm_min = 0; tmv.tm_sec = 0; tmv.tm_isdst = -1;
  time_t d0 = mktime(&tmv);
  time_t d1 = d0 + 90000;   // bis 25 h (Sommer-/Winterzeit)
  int cnt = 0;
  for (int i = 0; i < STAT_BUCKETS; i++) if (g_buckets[i].n > 0 && (time_t)g_buckets[i].ts >= d0 && (time_t)g_buckets[i].ts < d1 && dateKey((time_t)g_buckets[i].ts) == dateKey(t)) cnt++;
  if (cnt == 0) return;
  char path[32];
  snprintf(path, sizeof(path), "/bk/%04d%02d%02d.bin", tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday);
  File f = LittleFS.open(path, "w");
  if (!f) { LittleFS.mkdir("/bk"); f = LittleFS.open(path, "w"); if (!f) return; }
  uint32_t hdr[3] = { 0x5a424b31u, (uint32_t)cnt, (uint32_t)sizeof(StatBucket) };
  f.write((const uint8_t*)hdr, 12);
  for (int i = 0; i < STAT_BUCKETS; i++) {
    const StatBucket& b = g_buckets[i];
    if (b.n > 0 && (time_t)b.ts >= d0 && (time_t)b.ts < d1 && dateKey((time_t)b.ts) == dateKey(t)) f.write((const uint8_t*)&b, sizeof(StatBucket));
  }
  f.close();
  if (LittleFS.exists("/stats.json")) LittleFS.remove("/stats.json");   // alte Sicherung ist jetzt ueberfluessig
  // Dateien aelter als 32 Tage loeschen
  {
    time_t lim = t - 32L * 86400L;
    struct tm tl; localtime_r(&lim, &tl);
    char lo[16]; snprintf(lo, sizeof(lo), "%04d%02d%02d", tl.tm_year + 1900, tl.tm_mon + 1, tl.tm_mday);
    File dir = LittleFS.open("/bk");
    std::vector<String> del;
    if (dir && dir.isDirectory()) for (File e = dir.openNextFile(); e; e = dir.openNextFile()) { String n = String(e.name()); if (n.substring(0, 8) < String(lo)) del.push_back(n); }
    if (dir) dir.close();
    for (auto& n : del) LittleFS.remove(String("/bk/") + n);
  }
}
static void loadBucketFiles(time_t nowT) {
  File dir = LittleFS.open("/bk");
  if (!dir || !dir.isDirectory()) return;
  std::vector<String> names;
  for (File e = dir.openNextFile(); e; e = dir.openNextFile()) names.push_back(String(e.name()));
  dir.close();
  std::sort(names.begin(), names.end());   // aelteste zuerst, damit neuere Buckets beim Einlesen gewinnen
  for (auto& nm : names) {
    String path = String("/bk/") + nm;
    File f = LittleFS.open(path, "r");
    if (!f) continue;
    uint32_t hdr[3];
    if (f.read((uint8_t*)hdr, 12) != 12 || hdr[0] != 0x5a424b31u || hdr[2] != sizeof(StatBucket)) { f.close(); continue; }
    StatBucket tmp;
    bool any = false;
    for (uint32_t k = 0; k < hdr[1]; k++) {
      if (f.read((uint8_t*)&tmp, sizeof(StatBucket)) != (int)sizeof(StatBucket)) break;
      if (tmp.ts < 1700000000u) continue;
      { StatBucket& cur = g_buckets[(tmp.ts / 900) % STAT_BUCKETS]; if (cur.n > 0 && cur.ts > tmp.ts) continue; }
      g_buckets[(tmp.ts / 900) % STAT_BUCKETS] = tmp;
      any = true;
    }
    f.close();
    (void)any;
  }
}

// ---------------------------------------------------------------- Bericht-Zusatz je Tag (PSRAM): Regelguete, Stellbefehle, Stoerungen, Zyklusdauer, SOC-Spanne
struct DayQ {
  char date[11];
  int16_t socMin, socMax;
  uint16_t cmd[8];
  uint16_t evNr, evSkip, evWd;
  uint32_t cycN; float cycSum; uint16_t cycMax;
  uint32_t qN, qIn;
  uint16_t hAbs[52];
  uint16_t hSig[52];
};
static DayQ* g_dq = nullptr;
static int g_dqN = 0;
static unsigned long g_dqSaved = 0;
static void dqAlloc() {
  if (g_dq) return;
  g_dq = (DayQ*)heap_caps_calloc(MAX_DAYS, sizeof(DayQ), MALLOC_CAP_SPIRAM);
  if (!g_dq) g_dq = (DayQ*)calloc(400, sizeof(DayQ));
}
static DayQ* dqFind(const char* date, bool create) {
  if (!g_dq) return nullptr;
  for (int i = g_dqN - 1; i >= 0 && i >= g_dqN - 3700; i--) if (strcmp(g_dq[i].date, date) == 0) return &g_dq[i];
  if (!create) return nullptr;
  if (g_dqN >= MAX_DAYS) { memmove(&g_dq[0], &g_dq[1], sizeof(DayQ) * (MAX_DAYS - 1)); g_dqN = MAX_DAYS - 1; }
  DayQ& q = g_dq[g_dqN++];
  memset(&q, 0, sizeof(q));
  strncpy(q.date, date, 10);
  q.socMin = -1; q.socMax = -1;
  return &q;
}
static DayQ* dqToday() {
  time_t t = time(nullptr);
  if (t < 1700000000) return nullptr;
  String k = dateKey(t);
  return dqFind(k.c_str(), true);
}
static void dqSave(bool force = false) {
  if (!g_dq || g_dqN == 0) return;
  if (!force && millis() - g_dqSaved < 1800000UL) return;
  g_dqSaved = millis();
  File f = LittleFS.open("/dayq.bin", "w");
  if (!f) return;
  uint32_t hdr[3] = { 0x5a445131u, (uint32_t)g_dqN, (uint32_t)sizeof(DayQ) };
  f.write((const uint8_t*)hdr, 12);
  const uint8_t* p = (const uint8_t*)g_dq;
  size_t total = (size_t)g_dqN * sizeof(DayQ), off = 0;
  while (off < total) { size_t c = total - off > 4096 ? 4096 : total - off; f.write(p + off, c); off += c; yield(); }
  f.close();
}
static void dqLoad() {
  dqAlloc();
  File f = LittleFS.open("/dayq.bin", "r");
  if (!f) return;
  uint32_t hdr[3];
  if (f.read((uint8_t*)hdr, 12) != 12 || hdr[0] != 0x5a445131u || hdr[2] != sizeof(DayQ)) { f.close(); return; }
  int n = (int)hdr[1]; if (n > MAX_DAYS) n = MAX_DAYS;
  size_t total = (size_t)n * sizeof(DayQ), off = 0;
  uint8_t* p = (uint8_t*)g_dq;
  while (off < total) { int c = f.read(p + off, total - off > 4096 ? 4096 : total - off); if (c <= 0) break; off += c; }
  f.close();
  g_dqN = (int)(off / sizeof(DayQ));
}
static void dqCycle(unsigned long ms) { DayQ* q = dqToday(); if (!q) return; q->cycN++; q->cycSum += (float)ms; if (ms > q->cycMax) q->cycMax = ms > 65535 ? 65535 : (uint16_t)ms; }
static void dqEvent(int kind, int n = 1) { DayQ* q = dqToday(); if (!q) return; uint16_t* c = kind == 0 ? &q->evNr : kind == 1 ? &q->evSkip : &q->evWd; uint32_t v = (uint32_t)*c + n; *c = v > 65535 ? 65535 : (uint16_t)v; }
static void dqCmd(int idx) { DayQ* q = dqToday(); if (!q || idx < 0 || idx >= 8) return; if (q->cmd[idx] < 65535) q->cmd[idx]++; }
static void dqSoc(float soc) {
  DayQ* q = dqToday(); if (!q) return;
  int v = (int)lroundf(soc);
  if (q->socMin < 0 || v < q->socMin) q->socMin = v;
  if (q->socMax < 0 || v > q->socMax) q->socMax = v;
}
static void dqQuality(float dev) {
  DayQ* q = dqToday(); if (!q) return;
  q->qN++;
  if (fabsf(dev) <= 20.0f) q->qIn++;
  int a = (int)(fabsf(dev) / 2.0f); if (a > 50) a = 50;
  int sg = (int)floorf((dev + 104.0f) / 4.0f); if (sg < 0) sg = 0; if (sg > 51) sg = 51;
  if (q->hAbs[a] < 65535) q->hAbs[a]++;
  if (q->hSig[sg] < 65535) q->hSig[sg]++;
}
static float dqMedian(const uint16_t* h, int bins, float step, float origin) {
  uint32_t n = 0;
  for (int i = 0; i < bins; i++) n += h[i];
  if (!n) return NAN;
  uint32_t half = (n + 1) / 2, acc = 0;
  for (int i = 0; i < bins; i++) { acc += h[i]; if (acc >= half) return origin + step * i + step / 2.0f; }
  return NAN;
}

static void recordSample(time_t now, long pv, long dis, long chg, long grid, float soc, float dtSec) {
  if (now < 1700000000 || dtSec <= 0) return;
  float wPv = (float)pv, wDis = (float)dis, wChg = (float)chg, wGrid = (float)grid;
  long imp = grid > 0 ? grid : 0, exp = grid < 0 ? -grid : 0;
  float wHome = wPv + (float)imp + wDis - (float)exp - wChg - g_loadExclW;
  if (wHome < 0) wHome = 0;
  StatBucket* b = bucketFor((uint32_t)(now / 900) * 900);
  b->sumPv += wPv * dtSec;
  b->sumGrid += wGrid * dtSec;
  b->sumGi += (float)imp * dtSec;
  b->sumGe += (float)exp * dtSec;
  b->sumDis += wDis * dtSec;
  b->sumChg += wChg * dtSec;
  b->sumHome += wHome * dtSec;
  b->socSum += soc * dtSec;
  b->secs += dtSec;
  b->n++;
  b->sumSet += (float)g_setpoint * dtSec;
  for (int li = 0; li < g_lrN; li++) {
    const LoadRt& L = g_lr[li];
    if (!L.used || !L.available) continue;
    int slot = -1;
    for (int k = 0; k < MAX_LOADS; k++) if (b->lid[k][0] && strcmp(b->lid[k], L.id) == 0) { slot = k; break; }
    if (slot < 0) for (int k = 0; k < MAX_LOADS; k++) if (!b->lid[k][0]) { slot = k; strncpy(b->lid[k], L.id, 11); break; }
    if (slot >= 0) b->lw[slot] += L.powerW * dtSec;
  }
  for (int di = 0; di < nDev() && di < 8; di++) {
    if (g_live[di].available && g_live[di].soc >= 0) { b->dSoc[di] += (float)g_live[di].soc * dtSec; b->dSec[di] += dtSec; }
  }
  if (g_lastAvail > 0 && soc > 0) dqSoc(soc);
  DayStat* d = dayStatFor(now);
  if (!d) return;
  d->sumPv += wPv * dtSec;
  d->sumGrid += wGrid * dtSec;
  d->sumGi += (float)imp * dtSec;
  d->sumGe += (float)exp * dtSec;
  d->sumDis += wDis * dtSec;
  d->sumChg += wChg * dtSec;
  d->sumHome += wHome * dtSec;
  d->secs += dtSec;
  if (g_lastStatsSave == 0 || millis() - g_lastStatsSave > 300000UL) {
    g_lastStatsSave = millis();
    saveBucketsDay(now);
    if (g_lastBkDay != 0 && dateKey((time_t)g_lastBkDay) != dateKey(now)) saveBucketsDay((time_t)g_lastBkDay);
    g_lastBkDay = (uint32_t)now;
  }
  // Tageswerte: sofort bei Tageswechsel, sonst hoechstens alle 30 min (Flash schonen)
  String tk = dateKey(now);
  if (tk != g_lastDayKey) {
    g_lastDayKey = tk;
    saveDaily();
    dqSave(true);
  } else if (g_lastDailySave == 0 || millis() - g_lastDailySave > 1800000UL) {
    saveDaily();
    dqSave();
  }
}

static void loadStats() {
  g_dayCount = 0;
  dqLoad();
  File f = LittleFS.open("/stats.json", "r");
  if (f) {
    JsonDocument db;
    if (!deserializeJson(db, f)) {
      for (JsonObject o : db.as<JsonArray>()) {
        StatBucket& x = g_buckets[(int)((o["ts"].as<uint32_t>() / 900) % STAT_BUCKETS)];
        x = StatBucket();
        x.ts = o["ts"] | 0; x.sumPv = o["pv"] | 0.0f; x.sumGrid = o["g"] | 0.0f; x.sumGi = o["gi"] | 0.0f; x.sumGe = o["ge"] | 0.0f;
        x.sumDis = o["d"] | 0.0f; x.sumChg = o["c"] | 0.0f; x.sumHome = o["h"] | 0.0f; x.socSum = o["s"] | 0.0f;
        x.secs = o["sec"] | 0.0f; x.n = o["n"] | 0;
        x.sumSet = o["st"] | 0.0f;
        for (int k = 0; k < 8; k++) { x.dSoc[k] = o["ds"][k] | 0.0f; x.dSec[k] = o["dc"][k] | 0.0f; }
        { int k = 0; for (JsonArray e : o["lw"].as<JsonArray>()) { if (k >= MAX_LOADS) break; strncpy(x.lid[k], (const char*)(e[0] | ""), 11); x.lw[k] = e[1] | 0.0f; k++; } }
      }
    }
    f.close();
  }
  loadBucketFiles(time(nullptr) > 1700000000 ? time(nullptr) : (time_t)1800000000);
  File f2 = LittleFS.open("/daily.json", "r");
  if (f2) {
    SpiRamAllocator alloc;
    JsonDocument dd(&alloc);
    if (!deserializeJson(dd, f2)) {
      for (JsonObject o : dd.as<JsonArray>()) {
        if (!g_days || g_dayCount >= MAX_DAYS) break;
        DayStat& x = g_days[g_dayCount++];
        x = DayStat();
        strncpy(x.date, (const char*)(o["date"] | ""), sizeof(x.date) - 1);
        x.sumPv = o["pv"] | 0.0f; x.sumGrid = o["g"] | 0.0f; x.sumGi = o["gi"] | 0.0f; x.sumGe = o["ge"] | 0.0f;
        x.sumDis = o["d"] | 0.0f; x.sumChg = o["c"] | 0.0f; x.sumHome = o["h"] | 0.0f; x.secs = o["sec"] | 0.0f;
      }
    }
    f2.close();
  }
}

// ---------------------------------------------------------------- HTTP-Helfer
static bool httpGet(const String& url, String& out, uint16_t timeoutMs = 4000) {
  if (url.length() == 0) return false;
  HTTPClient http;
  http.setTimeout(timeoutMs);
  if (!http.begin(url)) return false;
  int code = http.GET();
  bool ok = (code == 200);
  if (ok) out = http.getString();
  http.end();
  return ok;
}

static int jnum(JsonVariant v, int def = 0) {
  if (v.is<int>()) return v.as<int>();
  if (v.is<float>()) return (int)lroundf(v.as<float>());
  if (v.is<const char*>()) return atoi(v.as<const char*>());
  return def;
}

// Geraete ohne Akku (reine Wechselrichter) melden kein electricLevel: nicht als "leer" werten und nicht offline schalten.
// Nach 150 s ohne je ein electricLevel (oder packNum 0) gilt das Geraet als "voll" (SoC 100 %, socLimit 1: kein Laden,
// Einspeisen/Durchleitung bleibt moeglich). Akku-Geraete behalten bei einem Teil-Report ihren letzten SoC.
static void applyLevelRules(int idx, JsonObject& p) {
  DevLive& s = g_live[idx];
  const String label = g_eff[idx].label;
  if (p["electricLevel"].is<int>() || p["electricLevel"].is<float>()) {
    s.soc = jnum(p["electricLevel"], 0); s.levelSeen = true; s.noLevelSince = 0; s.batteryless = false;
    return;
  }
  if (s.levelSeen) return;
  if (!s.noLevelSince) s.noLevelSince = millis();
  if (jnum(p["packNum"], -1) == 0 || millis() - s.noLevelSince >= 150000UL) {
    if (!s.batteryless) { s.batteryless = true; logLine(label + ": kein electricLevel - als Geraet ohne Akku (Wechselrichter) behandelt"); }
    s.soc = 100;
  } else {
    s.soc = -1;
  }
}


static bool jsonPathFloat(JsonVariant root, const String& path, float& out) {
  JsonObject obj = root.as<JsonObject>();
  int start = 0;
  while (start <= (int)path.length()) {
    int dot = path.indexOf('.', start);
    String key = (dot < 0) ? path.substring(start) : path.substring(start, dot);
    if (!obj) return false;
    JsonVariant val = obj[key];
    if (dot < 0) {
      if (val.is<float>() || val.is<int>()) {
        out = val.as<float>();
        return true;
      }
      return false;
    }
    if (!val.is<JsonObject>()) return false;
    obj = val.as<JsonObject>();
    start = dot + 1;
  }
  return false;
}

// ---------------------------------------------------------------- Messung
static void readGrid() {
  JsonObject grid = g_cfg["grid"].as<JsonObject>();
  String type = grid["type"] | "shelly3em";
  g_gridOnline = false;
  g_gridPower = 0;
  if (type == "http_json") {
    String url = grid["url"] | "";
    String field = grid["field"] | "total_power";
    bool invert = grid["invert"] | false;
    String body;
    if (!httpGet(url, body)) {
      logLine("Netzmessung: nicht erreichbar");
      return;
    }
    JsonDocument doc;
    if (deserializeJson(doc, body)) {
      logLine("Netzmessung: Antwort unlesbar");
      return;
    }
    float val = 0;
    if (!jsonPathFloat(doc.as<JsonVariant>(), field, val)) {
      logLine("Netzmessung: Feld nicht gefunden");
      return;
    }
    g_gridPower = (int)lroundf(invert ? -val : val);
    g_gridOnline = true;
    return;
  }
  String ip = grid["ip"] | "";
  int emId = grid["emId"] | 0;
  if (ip.length() == 0) return;
  String body;
  String url = "http://" + ip + "/rpc/EM.GetStatus?id=" + String(emId);
  if (!httpGet(url, body)) {
    logLine("Netzmessung Fehler: " + ip);
    return;
  }
  JsonDocument doc;
  if (deserializeJson(doc, body)) {
    logLine("Netzmessung: Antwort unlesbar");
    return;
  }
  float val = 0;
  if (doc["total_act_power"].is<float>() || doc["total_act_power"].is<int>()) {
    val = doc["total_act_power"].as<float>();
  } else {
    val = doc["a_act_power"] | 0.0f;
    val += doc["b_act_power"] | 0.0f;
    val += doc["c_act_power"] | 0.0f;
  }
  g_gridPower = (int)lroundf(val);
  g_gridOnline = true;
}

static void readDevices() {
  JsonArray devs = g_cfg["devices"].as<JsonArray>();
  int idx = 0;
  for (JsonObject d : devs) {
    if (idx >= MAX_DEV) break;
    DevLive& s = g_live[idx];
    if (String(d["transport"] | "http") == "mqtt") {
      if (g_mqAt[idx] == 0 || millis() - g_mqAt[idx] > 90000) s.available = false;
      idx++;
      continue;
    }
    String ip = d["ip"] | "";
    String body;
    bool ok = false;
    if (ip.length() > 0) {
      ok = httpGet("http://" + ip + "/properties/report", body);
    }
    JsonDocument doc;
    if (ok && deserializeJson(doc, body)) ok = false;
    if (!ok) {
      // Kurze Aussetzer (1-2 Fehlversuche) mit dem letzten gueltigen Wert abfedern, erst danach "nicht erreichbar" (wie die Node-Edition)
      s.pollFail++;
      dqEvent(0);
      if (s.pollFail >= 3) {
        if (s.available || s.pollFail == 3 || s.pollFail % 40 == 0) logLine(String((const char*)(d["label"] | "Geraet")) + ": Geraet nicht erreichbar (" + String(s.pollFail) + "x)");
        s.available = false;
      } else if (s.available) {
        logLine(String((const char*)(d["label"] | "Geraet")) + ": Poll-Aussetzer (" + String(s.pollFail) + "/3) - letzter Wert gehalten");
      }
      idx++;
      continue;
    }
    s.pollFail = 0;
    JsonObject p = doc["properties"].is<JsonObject>() ? doc["properties"].as<JsonObject>() : doc.as<JsonObject>();
    s.serial = doc["sn"] | (p["sn"] | "");
    applyLevelRules(idx, p);
    s.socLimit = jnum(p["socLimit"], -1);
    if (s.batteryless && s.socLimit < 0) s.socLimit = 1;
    s.rssi = jnum(p["rssi"], 0);
    s.socStatus = jnum(p["socStatus"], -1);
    s.gridReverse = jnum(p["gridReverse"], -1);
    s.acMode = jnum(p["acMode"], -1);
    s.outputHomePower = jnum(p["outputHomePower"], 0);
    s.gridInputPower = jnum(p["gridInputPower"], 0);
    s.solarPower = jnum(p["solarInputPower"], 0);
    s.outputPackPower = jnum(p["outputPackPower"], 0);
    s.packInputPower = jnum(p["packInputPower"], 0);
    s.socSet = jnum(p["socSet"], -1);
    s.packNum = jnum(p["packNum"], 0);
    s.gridOffMode = jnum(p["gridOffMode"], -1);
    s.gridOffPower = jnum(p["gridOffPower"], 0);
    s.isError = jnum(p["is_error"], 0) == 1;
    s.heatState = jnum(p["heatState"], 0) == 1;
    {
      JsonArray pa = doc["packData"].as<JsonArray>();
      if (!pa) pa = p["packData"].as<JsonArray>();
      s.packCount = 0;
      s.packTempLow = NAN;
      s.packMinVolt = -1;
      if (pa) {
        for (JsonObject pk : pa) {
          if (s.packCount >= MAX_PACKS) break;
          PackLite& pl = s.packs[s.packCount++];
          pl = PackLite();
          pl.sn = pk["sn"] | "";
          pl.soc = jnum(pk["socLevel"], -1);
          float mv = cfgFloat(pk["minVol"], 0);
          float xv = cfgFloat(pk["maxVol"], 0);
          pl.minVolt = mv > 0 ? mv / 100.0f : -1;
          pl.maxVolt = xv > 0 ? xv / 100.0f : -1;
          float tp = cfgFloat(pk["maxTemp"], 0);
          pl.temp = tp > 0 ? (tp - 2731.0f) / 10.0f : NAN;
          if (!isnan(pl.temp) && (isnan(s.packTempLow) || pl.temp < s.packTempLow)) s.packTempLow = pl.temp;
          if (pl.minVolt > 0 && (s.packMinVolt < 0 || pl.minVolt < s.packMinVolt)) s.packMinVolt = pl.minVolt;
        }
      }
    }
    s.zenPower = (s.acMode == 2) ? (float)s.outputHomePower : (s.acMode == 1 ? (float)-s.gridInputPower : 0.0f);
    s.available = true;
    idx++;
  }
  for (int i = idx; i < MAX_DEV; i++) g_live[i].available = false;
}

// ---------------------------------------------------------------- Snapshot (/api/state)
static void buildSnapshot() {
  JsonDocument s;
  s["ok"] = true;
  s["name"] = APP_NAME;
  s["version"] = ZO_VERSION;
  s["stage"] = "M6";
  s["uptime_s"] = millis() / 1000UL;
  s["dryRun"] = g_cfg["dryRun"] | true;
  JsonObject r = g_cfg["regulation"].as<JsonObject>();
  s["intervalMs"] = r["intervalMs"] | 4500;
  s["setpoint"] = r["setpoint"] | 40;
  s["cycleId"] = g_cycleId;
  s["lastCycleAt"] = (long long)g_lastCycleAt;
  JsonObject grid = s["grid"].to<JsonObject>();
  grid["type"] = g_cfg["grid"]["type"] | "shelly3em";
  grid["power"] = g_gridPower;
  grid["online"] = g_gridOnline;
  s["today"] = nullptr;
  if (g_fcAt || g_fcToday >= 0 || g_fcTom >= 0) {
    JsonObject f = s["forecast"].to<JsonObject>();
    JsonObject fcfg = g_cfg["forecast"].as<JsonObject>();
    f["source"] = fcfg ? (fcfg["source"] | "forecastsolar") : "none";
    if (g_fcToday >= 0) f["today_kwh"] = g_fcToday; else f["today_kwh"] = nullptr;
    if (g_fcTom >= 0) f["tomorrow_kwh"] = g_fcTom; else f["tomorrow_kwh"] = nullptr;
    if (g_fcNow >= 0) f["now_w"] = g_fcNow; else f["now_w"] = nullptr;
    f["updated_at"] = (long long)g_fcAt * 1000LL;
  } else {
    s["forecast"] = nullptr;
  }
  if (g_fcErr.length()) s["forecastError"] = g_fcErr; else s["forecastError"] = nullptr;
  {
    JsonObject cl = g_cfg["cloud"].as<JsonObject>();
    JsonObject co = s["cloud"].to<JsonObject>();
    int nc = 0;
    for (int i = 0; i < MAX_RDEV && i < nDev(); i++) if (g_rd[i].transport == "mqtt" && g_rd[i].via == "cloud") nc++;
    co["enabled"] = cl && (cl["enabled"] | false) && String((const char*)(cl["apptoken"] | "")).length() > 0;
    co["devices"] = nc;
    co["connected"] = g_clConn;
    co["error"] = g_clErr;
    co["notInCloud"].to<JsonArray>();
  }
  if (g_wxCode >= 0) {
    JsonObject w = s["weather"].to<JsonObject>();
    w["code"] = g_wxCode;
    w["effect"] = wxEffect(g_wxCode);
    w["label"] = wxLabel(g_wxCode);
    w["isDay"] = g_wxIsDay == 1;
    w["cloudCover"] = g_wxCloud;
    w["precipitation"] = g_wxPrecip;
    w["windSpeed"] = g_wxWind;
    if (!isnan(g_wxTemp)) w["temperature"] = g_wxTemp; else w["temperature"] = nullptr;
    w["updatedAt"] = (long long)g_wxAt * 1000LL;
  } else {
    s["weather"] = nullptr;
  }
  {
    int rise = 0, set = 0;
    if (sSunTimes(time(nullptr), rise, set)) {
      JsonObject su = s["sun"].to<JsonObject>();
      su["sunrise"] = rise;
      su["sunset"] = set;
      JsonObject lcn = g_cfg["location"].as<JsonObject>();
      if (lcn) { su["lat"] = lcn["lat"]; su["lon"] = lcn["lon"]; }
    } else s["sun"] = nullptr;
  }
  JsonObject sched = s["schedule"].to<JsonObject>();
  JsonObject schedCfg = g_cfg["schedule"].as<JsonObject>();
  bool schedEnabled = schedCfg && (schedCfg["enabled"] | false);
  sched["enabled"] = schedEnabled;
  if (schedEnabled) {
    SchedResolved sr = schedResolve(time(nullptr));
    sched["mode"] = sr.mode;
    if (sr.windowIdx >= 0) {
      String wid = String(schedCfg["windows"][sr.windowIdx]["id"] | "");
      if (wid.length() == 0) wid = String(sr.windowIdx + 1);
      sched["windowId"] = wid;
    } else sched["windowId"] = nullptr;
  } else {
    sched["windowId"] = nullptr;
    sched["mode"] = "zero";
  }
  JsonObject reg = s["regulation"].to<JsonObject>();
  if (g_smOutInit) reg["smoothedOutput"] = g_smOut; else reg["smoothedOutput"] = nullptr;
  if (g_smChInit) reg["smoothedCharge"] = g_smCh; else reg["smoothedCharge"] = nullptr;
  reg["dischargeMode"] = g_modeDis.spread ? "spread" : "single";
  reg["chargeMode"] = g_modeChg.spread ? "spread" : "single";
  reg["allMaxedLogged"] = false;
  reg["idleSkipRemaining"] = 0;

  // Totals + Geräte
  long pv = 0, dis = 0, chg = 0;
  int avail = 0, socSum = 0, count = 0;
  JsonArray outDevs = s["devices"].to<JsonArray>();
  int idx = 0;
  for (JsonObject d : g_cfg["devices"].as<JsonArray>()) {
    count++;
    const DevLive& lv = (idx < MAX_DEV) ? g_live[idx] : DevLive();
    if (lv.available) {
      avail++;
      socSum += lv.soc;
      pv += lv.solarPower + (lv.gridOffPower < 0 ? -lv.gridOffPower : 0);
      dis += lv.packInputPower;   // Akku-Entladen (zenSDK: Battery discharge power)
      chg += lv.outputPackPower;
    }
    JsonObject o = outDevs.add<JsonObject>();
    o["id"] = d["id"] | "";
    o["label"] = d["label"] | "";
    o["ip"] = d["ip"] | "";
    o["available"] = lv.available;
    o["soc"] = lv.soc;
    o["socLimit"] = lv.socLimit;
    o["socStatus"] = lv.socStatus;
    o["serial"] = lv.serial;
    o["zenPower"] = lv.zenPower;
    o["target"] = lv.target;
    o["acMode"] = lv.acMode;
    if (lv.outputLimit >= 0) o["outputLimit"] = lv.outputLimit; else o["outputLimit"] = nullptr;
    if (lv.smartMode >= 0) o["smartMode"] = lv.smartMode; else o["smartMode"] = nullptr;
    o["gridReverse"] = lv.gridReverse;
    o["solarPower"] = lv.solarPower;
    o["acPower"] = lv.solarPower + lv.packInputPower - lv.outputPackPower - lv.gridOffPower;   // Energiebilanz (Surfer 8.0.3)
    o["outputHomePower"] = lv.outputHomePower;
    o["gridInputPower"] = lv.gridInputPower;
    o["outputPackPower"] = lv.outputPackPower;
    o["packInputPower"] = lv.packInputPower;
    o["socSet"] = lv.socSet;
    o["packNum"] = lv.packNum;
    if (idx < MAX_RDEV && g_lastFull[idx].length()) o["lastFull"] = g_lastFull[idx]; else o["lastFull"] = nullptr;
    if (lv.rssi) o["rssi"] = lv.rssi; else o["rssi"] = nullptr;
    o["calibActive"] = (idx < MAX_RDEV && g_calib[idx].active);
    o["minSoc"] = d["minSoc"] | 10;
    o["maxSoc"] = d["maxSoc"] | 100;
    o["maxOutput"] = d["maxOutput"] | 2400;
    o["maxInputPower"] = d["maxInputPower"] | 2400;
    o["dischargeAllowed"] = d["dischargeAllowed"] | true;
    o["reverse"] = d["reverse"] | true;
    o["participates"] = d["participates"] | true;
    {
      String tr = (const char*)(d["transport"] | "http");
      String via = (const char*)(d["via"] | "local");
      o["connection"] = tr == "mqtt" ? (via == "cloud" ? "cloud" : "mqtt") : "http";
    }
    o["inputLimit"] = d["inputLimit"] | 0;
    o["manualActive"] = (!(d["dischargeAllowed"] | true) && !(d["reverse"] | true) && (d["inputLimit"] | 0) > 0);
    o["manualDischargeW"] = (idx < MAX_RDEV) ? g_manualDisW[idx] : 0;
    o["coldKick"] = false;
    o["cellProtected"] = lv.cellProtected;
    o["capacityKwh"] = d["capacityKwh"] | 0;
    o["gridOffModeConfig"] = d["gridOffMode"] | 0;
    o["gridOffMode"] = lv.gridOffMode;
    o["gridOffPower"] = lv.gridOffPower;
    JsonArray packs = o["packs"].to<JsonArray>();
    for (int pk = 0; pk < lv.packCount; pk++) {
      JsonObject po = packs.add<JsonObject>();
      po["sn"] = lv.packs[pk].sn;
      if (lv.packs[pk].soc >= 0) po["soc"] = lv.packs[pk].soc; else po["soc"] = nullptr;
      if (lv.packs[pk].minVolt > 0) po["minVolt"] = lv.packs[pk].minVolt; else po["minVolt"] = nullptr;
      if (lv.packs[pk].maxVolt > 0) po["maxVolt"] = lv.packs[pk].maxVolt; else po["maxVolt"] = nullptr;
      if (!isnan(lv.packs[pk].temp)) po["temp"] = lv.packs[pk].temp; else po["temp"] = nullptr;
    }
    idx++;
  }
  {
    long xpv, xchg, xdis;
    loadsExtra(xpv, xchg, xdis);
    pv += xpv; chg += xchg; dis += xdis;
  }
  loadsStateJson(s["loads"].to<JsonArray>());
  JsonObject tot = s["totals"].to<JsonObject>();
  tot["pv"] = pv;
  tot["discharge"] = dis;
  tot["charge"] = chg;
  float socAvg = avail ? roundf(((float)socSum / avail) * 10.0f) / 10.0f : 0.0f;   // 1 Nachkommastelle wie beim Pi
  if (avail) tot["socAvg"] = socAvg;
  else tot["socAvg"] = nullptr;
  tot["available"] = avail;
  tot["count"] = count;
  g_lastPv = pv; g_lastDis = dis; g_lastChg = chg; g_lastAvail = avail; g_lastSocAvg = socAvg;

  // Tageswerte fürs Dashboard
  time_t nowT = time(nullptr);
  DayStat* ds = (nowT > 1700000000) ? findDay(dateKey(nowT)) : nullptr;
  if (ds && ds->secs > 0) {
    JsonObject t = s["today"].to<JsonObject>();
    t["pv_kwh"] = ds->sumPv / 3600000.0f;
    t["grid_import_kwh"] = ds->sumGi / 3600000.0f;
    t["grid_export_kwh"] = ds->sumGe / 3600000.0f;
    t["charge_kwh"] = ds->sumChg / 3600000.0f;
    t["discharge_kwh"] = ds->sumDis / 3600000.0f;
    t["home_kwh"] = ds->sumHome / 3600000.0f;
  } else {
    s["today"] = nullptr;
  }

  serializeJson(s, g_stateJson);
}

static void runCycle() {
  unsigned long cycT0 = millis();
  g_cycleId++;
  time_t nowT = time(nullptr);
  g_lastCycleAt = (unsigned long)nowT * 1000UL + (millis() % 1000);
  if (dashWatching()) { g_idleSkipRemaining = 0; g_idleUnchangedCount = 0; }
  if (g_idleSkipEnabled && g_idleSkipRemaining > 0) {
    g_idleSkipRemaining--;
    g_idleSkipActiveThisCycle = true;
  } else {
    g_idleSkipActiveThisCycle = false;
    readDevices();
  }
  readGrid();
  time_t nowT2 = time(nullptr);
  fetchWeatherIfDue(nowT2);
  fetchForecastIfDue(nowT2);
  watchdogCheck(nowT2);
  tickCold(nowT2);
  tickCalib(nowT2);
  applyMonthlyMinSoc(nowT2);
  applySchedulePlan(nowT2);
  if (nDev() > 0) {
    updateCellProtection();
    syncSocLimits();
    calculate();
  } else {
    logLine("Netzsaldo: " + String(g_gridPower) + " W | Ist-Summe: 0 W | Regelsignal: 0 W | Ladekorrektur: 0 W");
  }
  buildSnapshot();
  {
    float dt = (g_lastSampleMs == 0) ? 4.5f : (float)(millis() - g_lastSampleMs) / 1000.0f;
    g_lastSampleMs = millis();
    if (dt < 0.5f) dt = 0.5f;
    if (dt > 60.0f) dt = 60.0f;
    recordSample(time(nullptr), g_lastPv, g_lastDis, g_lastChg, g_gridPower, g_lastSocAvg, dt);
  }
  if (!g_idleSkipActiveThisCycle) dqCycle(millis() - cycT0);
  // Regelguete: nur Takte, in denen der Speicher tatsaechlich regelt (15 W < Ist < Grenze), Abweichung = Netz - Sollwert
  {
    long lim = 0;
    for (int i = 0; i < nDev(); i++) lim += g_eff[i].maxOutput;
    lim -= 20; if (lim < 100) lim = 100;
    long act = g_lastDis + g_lastChg;
    if (g_gridOnline && act > 15 && act < lim) dqQuality((float)(g_gridPower - g_setpoint));
  }
}

// ---------------------------------------------------------------- Web
static WebServer *g_server = nullptr;

static void addCors() {
  g_server->sendHeader("Access-Control-Allow-Origin", "*");
  g_server->sendHeader("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS");
  g_server->sendHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

static void sendJson(int code, const String& body) {
  g_server->sendHeader("Cache-Control", "no-store");
  g_server->send(code, "application/json; charset=utf-8", body);
}

struct WebAsset { const char* path; const uint8_t* data; uint32_t len; const char* ct; bool gz; };
// Eingebettete Web-Dateien (aus web_assets.h) - Vorrang vor LittleFS, damit ein
// Firmware-Update per OTA auch Dashboard/Konfigurator aktualisiert.
static const WebAsset WEB_ASSETS[] = {
  {"/index.html", WEB_INDEX, WEB_INDEX_LEN, WEB_INDEX_CT, WEB_INDEX_GZ},
  {"/setup.html", WEB_SETUP, WEB_SETUP_LEN, WEB_SETUP_CT, WEB_SETUP_GZ},
  {"/flow.js", WEB_FLOW, WEB_FLOW_LEN, WEB_FLOW_CT, WEB_FLOW_GZ},
  {"/favicon.svg", WEB_FAVICON_SVG, WEB_FAVICON_SVG_LEN, WEB_FAVICON_SVG_CT, WEB_FAVICON_SVG_GZ},
  {"/favicon-16.png", WEB_FAVICON_16, WEB_FAVICON_16_LEN, WEB_FAVICON_16_CT, WEB_FAVICON_16_GZ},
  {"/favicon-32.png", WEB_FAVICON_32, WEB_FAVICON_32_LEN, WEB_FAVICON_32_CT, WEB_FAVICON_32_GZ},
  {"/favicon-64.png", WEB_FAVICON_64, WEB_FAVICON_64_LEN, WEB_FAVICON_64_CT, WEB_FAVICON_64_GZ},
  {"/favicon-180.png", WEB_FAVICON_180, WEB_FAVICON_180_LEN, WEB_FAVICON_180_CT, WEB_FAVICON_180_GZ},
  {"/deko-ny.png", WEB_DEKO_NY, WEB_DEKO_NY_LEN, WEB_DEKO_NY_CT, WEB_DEKO_NY_GZ},
  {"/fonts/orbitron-800.woff2", WEB_FONT_ORBITRON, WEB_FONT_ORBITRON_LEN, WEB_FONT_ORBITRON_CT, WEB_FONT_ORBITRON_GZ},
  {"/wakelock.mp4", WEB_WAKELOCK, WEB_WAKELOCK_LEN, WEB_WAKELOCK_CT, WEB_WAKELOCK_GZ},
};
static bool serveEmbedded(const String& path) {
  for (const WebAsset& a : WEB_ASSETS) {
    if (path != a.path) continue;
    g_server->sendHeader("Cache-Control", "no-store");
    if (a.gz) g_server->sendHeader("Content-Encoding", "gzip");
    g_server->setContentLength(a.len);
    g_server->send(200, a.ct, "");
    g_server->sendContent((const char*)a.data, a.len);
    return true;
  }
  return false;
}

static bool streamFsFile(const String& path) {
  if (serveEmbedded(path)) return true;
  String usePath = path;
  bool gz = false;
  if (!LittleFS.exists(usePath)) {
    String gp = path + ".gz";
    if (LittleFS.exists(gp)) { usePath = gp; gz = true; }
    else return false;
  }
  File f = LittleFS.open(usePath, "r");
  if (!f) return false;
  (void)gz;
  g_server->sendHeader("Cache-Control", "no-store");
  g_server->streamFile(f, mimeFor(path));
  f.close();
  return true;
}

static void h_root() {
  if (g_server->method() == HTTP_OPTIONS) { addCors(); g_server->send(204); return; }
  addCors();
  if (g_server->method() == HTTP_GET && streamFsFile("/index.html")) return;
  g_server->send(200, "text/html; charset=utf-8",
    "<!doctype html><html lang='de'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
    "<title>Zendure One ESP32</title><style>body{font:15px system-ui;background:#0e1116;color:#e6edf3;padding:18px}a{color:#58a6ff}"
    "pre{background:#171c24;padding:10px;border-radius:10px;overflow:auto;font-size:12px}</style></head><body>"
    "<h2>Zendure One — ESP32-S3</h2><p><a href='/api/state'>/api/state</a> · <a href='/api/config'>/api/config</a> · "
    "<a href='/api/log'>/api/log</a> · <a href='/api/health'>/api/health</a></p>"
    "<pre id='st'>lade …</pre><script>"
    "async function t(){try{const j=await (await fetch('/api/state')).json();document.getElementById('st').textContent=JSON.stringify(j,null,1);}catch(e){document.getElementById('st').textContent='Fehler: '+e;}setTimeout(t,5000);}t();"
    "</script></body></html>");
}

static void h_health() {
  addCors();
  JsonDocument d;
  d["ok"] = true;
  d["name"] = APP_NAME;
  d["version"] = ZO_VERSION;
  d["edition"] = "esp32-s3";
  d["heapFree"] = (uint32_t)ESP.getFreeHeap();
  d["heapMinFree"] = (uint32_t)ESP.getMinFreeHeap();
  d["heapSize"] = (uint32_t)ESP.getHeapSize();
  d["maxAlloc"] = (uint32_t)ESP.getMaxAllocHeap();
#if CONFIG_SPIRAM
  d["psramFree"] = (uint32_t)ESP.getFreePsram();
  d["psramSize"] = (uint32_t)ESP.getPsramSize();
#else
  d["psramFree"] = 0;
  d["psramSize"] = 0;
#endif
  d["brokerPort"] = brkPort();
  d["brokerClients"] = brkClientCount();
  d["brokerMsgs"] = brkMsgCount();
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_state() {
  addCors();
  g_lastStateReqMs = millis();
  sendJson(200, g_stateJson);
}


// ---------------------------------------------------------------- Diagnose (/api/diagnostics, /api/buildinfo)
// Bericht fuer Fehlermeldungen (Markdown). Keine Zugangsdaten: es wird nur Version/System/Status, die Regelparameter
// und der Log-Ausschnitt ausgegeben; Seriennummern werden auf die letzten 4 Zeichen gekuerzt.
// Koordinate "-?\d{1,3}.\d{3,}" ab Position i; liefert Ende (exklusiv) oder -1
static int diagCoordEnd(const String& t, int i) {
  int n = t.length(), j = i;
  if (j < n && t[j] == '-') j++;
  int d1 = 0;
  while (j < n && isdigit((unsigned char)t[j])) { j++; d1++; }
  if (d1 < 1 || d1 > 3 || j >= n || t[j] != '.') return -1;
  j++;
  int d2 = 0;
  while (j < n && isdigit((unsigned char)t[j])) { j++; d2++; }
  return d2 >= 3 ? j : -1;
}

// "52.9914" -> "52.***14" (Zahl vor dem Punkt bleibt, danach *** und die letzten zwei Stellen), wie bei den Seriennummern
static String diagCoordMask(const String& c) {
  int dot = c.indexOf('.');
  if (dot < 0 || (int)c.length() - dot - 1 < 3) return c;
  return c.substring(0, dot) + ".***" + c.substring(c.length() - 2);
}

// Standort kuerzen: konfigurierte Koordinaten und jedes Paar "52.1234, 9.1234" im Text
static String diagMaskCoords(String t) {
  JsonVariant loc = g_cfg["location"];
  if (loc.is<JsonObject>()) {
    const char* keys[] = {"lat", "lon"};
    for (const char* k : keys) {
      double v = loc[k].as<double>();
      if (v == 0) continue;
      for (int dp = 4; dp >= 3; dp--) {
        String f = String(v, dp);
        t.replace(f, diagCoordMask(f));
      }
    }
  }
  String out;
  out.reserve(t.length());
  int n = t.length();
  for (int i = 0; i < n;) {
    int e1 = (i == 0 || !isdigit((unsigned char)t[i - 1])) ? diagCoordEnd(t, i) : -1;
    if (e1 > 0) {
      int j = e1;
      while (j < n && t[j] == ' ') j++;
      if (j < n && t[j] == ',') {
        int sep = j;
        j++;
        while (j < n && t[j] == ' ') j++;
        int e2 = diagCoordEnd(t, j);
        if (e2 > 0) {
          out += diagCoordMask(t.substring(i, e1));
          out += t.substring(e1, j);
          out += diagCoordMask(t.substring(j, e2));
          (void)sep;
          i = e2;
          continue;
        }
      }
    }
    out += t[i++];
  }
  return out;
}

static String diagMask(String t) {
  for (int i = 0; i < MAX_DEV; i++) {
    const String& sn = g_live[i].serial;
    if (sn.length() > 6) t.replace(sn, String("***") + sn.substring(sn.length() - 4));
  }
  return diagMaskCoords(t);
}

static bool diagInteresting(const String& line) {
  String l = line;
  l.toLowerCase();
  static const char* K[] = {"fehler", "error", "warn", "exception", "timeout", "offline", "nicht erreichbar", "getrennt",
                            "disconnect", "verweiger", "refused", "abgelehnt", "fehlgeschlagen", "schutz", "watchdog",
                            "uebersprungen", "neustart", "startet", "veraltet", "503", "502"};
  for (const char* k : K) if (l.indexOf(k) >= 0) return true;
  return false;
}

// Logzeilen chronologisch einsammeln; mode "issues" = nur Auffaelliges (+ 1 Zeile Kontext davor)
static String diagLog(bool all, int n) {
  const String* ls[LOG_LINES];
  int cnt = 0;
  for (int i = 0; i < LOG_LINES; i++) {
    int k = (g_logIdx + i) % LOG_LINES;
    if (g_log[k].length() > 0) ls[cnt++] = &g_log[k];
  }
  bool keep[LOG_LINES];
  for (int i = 0; i < cnt; i++) keep[i] = all;
  if (!all) {
    for (int i = 0; i < cnt; i++) if (diagInteresting(*ls[i])) { keep[i] = true; if (i > 0) keep[i - 1] = true; }
  }
  int sel = 0;
  for (int i = 0; i < cnt; i++) if (keep[i]) sel++;
  int skip = sel > n ? sel - n : 0;
  String out;
  for (int i = 0; i < cnt; i++) {
    if (!keep[i]) continue;
    if (skip > 0) { skip--; continue; }
    out += *ls[i];
    out += "\n";
  }
  return diagMask(out);
}

// ---------------------------------------------------------------- Shelly: Bericht, Verlauf, Test
static String ymd(time_t t) { return dateKey(t); }

// Bericht: je Tag (Tages-Verbraucher, Solar, Akku) oder je Nacht (Vorgaenge). Nacht = 12 Uhr mittags bis 12 Uhr, benannt nach dem Starttag.
static void loadReportJson(time_t fromT, time_t toT, JsonObject out) {
  JsonArray list = out["list"].to<JsonArray>();
  JsonArray days = out["days"].to<JsonArray>();
  JsonArray nights = out["nights"].to<JsonArray>();
  String f = ymd(fromT), t = ymd(toT);
  for (int i = 0; i < g_lrN; i++) {
    const LoadRt& L = g_lr[i];
    if (!L.used) continue;
    JsonObject o = list.add<JsonObject>();
    o["id"] = L.id; o["label"] = L.label; o["icon"] = L.icon; o["mode"] = L.mode; o["kind"] = L.kind;
  }
  for (int i = 0; i < g_ldN; i++) {
    const LDayRec& r = g_ld[i];
    if (strcmp(r.date, f.c_str()) < 0 || strcmp(r.date, t.c_str()) > 0) continue;
    int li = loadIndexById(String(r.id));
    if (li < 0) continue;
    const LoadRt& L = g_lr[li];
    if (L.kind == "load" && L.mode == "sessions") continue;
    JsonObject o = days.add<JsonObject>();
    o["date"] = r.date; o["id"] = r.id; o["kwh"] = roundf(r.a) / 1000.0f;
    if (L.kind == "battery") o["kwh2"] = roundf(r.b) / 1000.0f;
    o["peak_w"] = (int)lroundf(r.peak);
  }
  for (int k = 0; k < g_lrN; k++) {
    const LoadRt& L = g_lr[k];
    if (!L.used || L.kind != "load" || L.mode != "sessions") continue;
    std::vector<String> nd; std::vector<float> wh; std::vector<int> cnt; std::vector<float> pk;
    for (int i = 0; i < g_lsN; i++) {
      const LSessRec& s = g_ls[i];
      if (strcmp(s.id, L.id) != 0 || s.open) continue;
      if ((long)s.start < (long)fromT - 86400L || (long)s.start > (long)toT + 86400L) continue;
      String night = ymd((time_t)s.start - 12 * 3600);
      if (night < f || night > t) continue;
      int q = -1;
      for (size_t a = 0; a < nd.size(); a++) if (nd[a] == night) q = (int)a;
      if (q < 0) { nd.push_back(night); wh.push_back(0); cnt.push_back(0); pk.push_back(0); q = (int)nd.size() - 1; }
      wh[q] += s.wh; cnt[q] += 1; if (s.peak > pk[q]) pk[q] = s.peak;
    }
    // nach Datum sortieren
    for (size_t a = 0; a < nd.size(); a++) for (size_t b = a + 1; b < nd.size(); b++) if (nd[b] < nd[a]) { std::swap(nd[a], nd[b]); std::swap(wh[a], wh[b]); std::swap(cnt[a], cnt[b]); std::swap(pk[a], pk[b]); }
    for (size_t a = 0; a < nd.size(); a++) {
      JsonObject o = nights.add<JsonObject>();
      o["night"] = nd[a]; o["id"] = L.id; o["kwh"] = roundf(wh[a]) / 1000.0f; o["count"] = cnt[a]; o["peak_w"] = (int)lroundf(pk[a]);
    }
  }
}

static void sessSummaryJson(const char* id, uint32_t since, JsonObject o) {
  int n = 0; float wh = 0;
  for (int i = 0; i < g_lsN; i++) if (!g_ls[i].open && strcmp(g_ls[i].id, id) == 0 && g_ls[i].start >= since) { n++; wh += g_ls[i].wh; }
  o["count"] = n; o["total_kwh"] = roundf(wh) / 1000.0f; o["avg_kwh"] = n ? roundf(wh / n) / 1000.0f : 0.0f;
}

static void h_loads_history() {
  addCors();
  String id = g_server->arg("id");
  time_t now = time(nullptr);
  long from = g_server->hasArg("from") ? atol(g_server->arg("from").c_str()) : (long)now - 86400;
  long to = g_server->hasArg("to") ? atol(g_server->arg("to").c_str()) : (long)now;
  if (to < from) { long x = from; from = to; to = x; }
  JsonDocument d;
  d["ok"] = true; d["id"] = id; d["from"] = from; d["to"] = to; d["bucket"] = 900;
  JsonArray bs = d["buckets"].to<JsonArray>();
  for (int i = 0; i < STAT_BUCKETS; i++) {
    StatBucket& b = g_buckets[i];
    if (b.n == 0 || b.secs <= 0 || (long)b.ts < from || (long)b.ts > to) continue;
    for (int k = 0; k < MAX_LOADS; k++) {
      if (b.lid[k][0] && id == b.lid[k]) { JsonObject o = bs.add<JsonObject>(); o["ts"] = b.ts; o["w"] = b.lw[k] / b.secs; break; }
    }
  }
  // nach Zeit sortieren (Ringpuffer)
  {
    JsonArray a = bs; std::vector<std::pair<uint32_t, float>> v;
    for (JsonObject o : a) v.push_back({ o["ts"].as<uint32_t>(), o["w"].as<float>() });
    std::sort(v.begin(), v.end());
    JsonDocument tmp; JsonArray t2 = tmp.to<JsonArray>();
    for (auto& p : v) { JsonObject o = t2.add<JsonObject>(); o["ts"] = p.first; o["w"] = p.second; }
    d["buckets"] = t2;
  }
  JsonArray ss = d["sessions"].to<JsonArray>();
  int shown = 0;
  for (int i = g_lsN - 1; i >= 0 && shown < 10; i--) {
    if (strcmp(g_ls[i].id, id.c_str()) != 0) continue;
    JsonObject o = ss.add<JsonObject>();
    o["start"] = g_ls[i].start;
    if (g_ls[i].open) o["end"] = nullptr; else o["end"] = g_ls[i].end;
    o["kwh"] = roundf(g_ls[i].wh) / 1000.0f; o["peak_w"] = (int)lroundf(g_ls[i].peak);
    shown++;
  }
  JsonObject sm = d["summary"].to<JsonObject>();
  sessSummaryJson(id.c_str(), (uint32_t)(now - 30L * 86400L), sm["d30"].to<JsonObject>());
  sessSummaryJson(id.c_str(), 0, sm["all"].to<JsonObject>());
  d["daily"].to<JsonArray>();
  String out; serializeJson(d, out);
  sendJson(200, out);
}

static void h_test_load() {
  addCors();
  if (g_server->method() != HTTP_POST) { sendJson(405, "{\"ok\":false,\"error\":\"method not allowed\"}"); return; }
  JsonDocument in;
  if (deserializeJson(in, g_server->arg("plain"))) { sendJson(400, "{\"ok\":false,\"error\":\"JSON unlesbar\"}"); return; }
  String ip = String((const char*)(in["ip"] | ""));
  ip.trim();
  if (!ip.length()) { sendJson(400, "{\"ok\":false,\"error\":\"ip fehlt\"}"); return; }
  int ch = in["channel"] | 0;
  JsonVariantConst chv = in["channels"];
  uint8_t chm = chMaskFrom(chv, ch);
  String kind = String((const char*)(in["kind"] | "load"));
  ShReading r; String err;
  JsonDocument d;
  if (!readShellyEsp(ip, chm, kind == "solar" || kind == "battery", r, err)) { d["ok"] = false; d["error"] = err; String o; serializeJson(d, o); sendJson(200, o); return; }
  d["ok"] = true;
  String name;
  {
    HTTPClient http; http.setConnectTimeout(1200); http.setTimeout(2000);
    if (http.begin(String("http://") + ip + "/rpc/Shelly.GetDeviceInfo") && http.GET() == 200) {
      JsonDocument j; if (!deserializeJson(j, http.getString())) name = String((const char*)(j["name"] | j["id"] | j["model"] | "Shelly"));
    }
    http.end();
  }
  d["name"] = name;
  JsonObject rd = d["reading"].to<JsonObject>();
  rd["on"] = r.on; rd["powerW"] = r.p;
  if (!isnan(r.v)) rd["voltage"] = r.v; else rd["voltage"] = nullptr;
  if (!isnan(r.a)) rd["currentA"] = r.a; else rd["currentA"] = nullptr;
  if (!isnan(r.totWh)) rd["totalWh"] = r.totWh; else rd["totalWh"] = nullptr;
  if (!isnan(r.tC)) rd["tempC"] = r.tC; else rd["tempC"] = nullptr;
  String o; serializeJson(d, o);
  sendJson(200, o);
}

// ---------------------------------------------------------------- Geraete-Abfrage (lesend, nur auf Knopfdruck)
// Sys.GetStatus / Device.GetVer / Device.GetError per POST /rpc, nur "Get"-Befehle (wie die Node-Edition).
static bool devRpcGet(const String& ip, const char* method, JsonDocument& out, String& err) {
  HTTPClient http;
  http.setTimeout(2500);
  http.setConnectTimeout(2000);
  if (!http.begin(String("http://") + ip + "/rpc")) { err = "begin"; return false; }
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(String("{\"id\":1,\"method\":\"") + method + "\",\"params\":{}}");
  if (code != 200) { err = code > 0 ? String("HTTP ") + code : String(HTTPClient::errorToString(code)); http.end(); return false; }
  String body = http.getString();
  http.end();
  JsonDocument raw;
  if (deserializeJson(raw, body)) { err = "Antwort unlesbar"; return false; }
  if (!raw["error"].isNull()) { err = raw["error"].is<const char*>() ? String((const char*)raw["error"]) : String("Fehler"); return false; }
  if (raw["result"].is<JsonObject>()) out.set(raw["result"]);
  else out.set(raw);
  return true;
}

static String devVersionText(long v) {
  if (v < 0 || v == 65535) return "";
  return String((v >> 12) & 0xf) + "." + String((v >> 8) & 0xf) + "." + String(v & 0xff);
}

static String devUptimeText(long s) {
  long d = s / 86400, h = (s % 86400) / 3600, m = (s % 3600) / 60;
  return (d ? String(d) + " d " : String("")) + String(h) + " h " + String(m) + " min";
}

// Fragt ein Geraet ab. out: ok, error, uptimeS, modules[{name,version}], errorCount, deviceError
static void readDeviceInfoEsp(const String& ip, JsonDocument& out) {
  JsonDocument st, ver, er;
  String e1, e2, e3;
  bool okS = devRpcGet(ip, "Sys.GetStatus", st, e1);
  bool okV = false, okE = false;
  if (okS || e1.startsWith("HTTP")) {   // nur weiter, wenn das Geraet ueberhaupt antwortet
    okV = devRpcGet(ip, "Device.GetVer", ver, e2);
    okE = devRpcGet(ip, "Device.GetError", er, e3);
  }
  if (!okS && !okV && !okE) { out["ok"] = false; out["error"] = e1.length() ? e1 : String("keine Antwort"); return; }
  out["ok"] = true;
  if (okS && !st["uptimeS"].isNull()) out["uptimeS"] = (long)(st["uptimeS"] | 0L);
  JsonArray mods = out["modules"].to<JsonArray>();
  if (okV) {
    for (JsonObject m : ver["modules"].as<JsonArray>()) {
      String vt = devVersionText(m["version"] | -1L);
      const char* nm = m["module"] | "";
      if (vt.length() && nm[0]) { JsonObject o = mods.add<JsonObject>(); o["name"] = nm; o["version"] = vt; }
    }
  }
  if (okE && !er["errorCount"].isNull()) {
    long n = er["errorCount"] | 0L;
    out["errorCount"] = n;
    if (n == 0) out["deviceError"] = "keiner";
    else { String d; serializeJson(er["data"], d); if (d.length() > 200) d = d.substring(0, 200); out["deviceError"] = String(n) + " Fehler: " + d; }
  } else if (okE) {
    String d; serializeJson(er, d); if (d.length() > 200) d = d.substring(0, 200); out["deviceError"] = d;
  }
}

static String formatDeviceInfoEsp(const String& label, JsonDocument& i) {
  if (!(i["ok"] | false)) return String("- **") + label + "**: keine Antwort (" + String((const char*)(i["error"] | "?")) + ")";
  String o = String("- **") + label + "**: ";
  bool first = true;
  if (!i["uptimeS"].isNull()) { o += "läuft seit " + devUptimeText(i["uptimeS"] | 0L); first = false; }
  String mods;
  for (JsonObject m : i["modules"].as<JsonArray>()) { if (mods.length()) mods += ", "; mods += String((const char*)(m["name"] | "")) + " " + String((const char*)(m["version"] | "")); }
  if (mods.length()) { o += String(first ? "" : "; ") + "Firmware " + mods; first = false; }
  o += String(first ? "" : "; ") + "Fehlerzustand: " + String((const char*)(i["deviceError"] | "nicht abfragbar"));
  return o;
}

// Zeilen fuer alle Geraete mit lokaler HTTP-Verbindung
static void collectDeviceInfoLines(JsonArray lines) {
  for (int i = 0; i < nDev() && i < MAX_RDEV; i++) {
    if (g_rd[i].transport == "mqtt" || g_rd[i].ip.length() == 0) continue;
    JsonDocument r;
    readDeviceInfoEsp(g_rd[i].ip, r);
    lines.add(formatDeviceInfoEsp(g_rd[i].label.length() ? g_rd[i].label : g_rd[i].id, r));
    yield();
  }
}

static void h_devices_info() {
  addCors();
  JsonDocument d;
  d["ok"] = true;
  collectDeviceInfoLines(d["lines"].to<JsonArray>());
  String out; serializeJson(d, out);
  sendJson(200, out);
}

static void h_device_info() {
  addCors();
  int idx = g_server->arg("index").toInt();
  if (idx < 0 || idx >= nDev() || idx >= MAX_RDEV) { sendJson(404, "{\"ok\":false,\"error\":\"Gerät unbekannt\"}"); return; }
  if (g_rd[idx].transport == "mqtt" || g_rd[idx].ip.length() == 0) {
    sendJson(200, "{\"ok\":false,\"error\":\"Die Abfrage gibt es nur für Geräte mit lokaler Verbindung (HTTP).\"}");
    return;
  }
  JsonDocument r;
  readDeviceInfoEsp(g_rd[idx].ip, r);
  JsonDocument d;
  d["ok"] = r["ok"] | false;
  if (!r["error"].isNull()) d["error"] = r["error"];
  d["label"] = g_rd[idx].label;
  d["at"] = (long long)time(nullptr) * 1000LL;
  if (!r["uptimeS"].isNull()) d["uptimeS"] = r["uptimeS"];
  d["modules"] = r["modules"];
  if (!r["errorCount"].isNull()) d["errorCount"] = r["errorCount"];
  if (!r["deviceError"].isNull()) d["deviceError"] = r["deviceError"];
  String out; serializeJson(d, out);
  sendJson(200, out);
}

static void h_diag() {
  addCors();
  bool all = g_server->arg("mode") == "all";
  bool onlyLog = g_server->arg("section") == "log";
  int n = g_server->hasArg("n") ? g_server->arg("n").toInt() : 300;
  if (n < 10) n = 10;
  if (n > LOG_LINES) n = LOG_LINES;
  String o;
  o.reserve(6000);
  if (onlyLog) {
    o = diagLog(all, n);
  } else {
    o += "### Diagnose ZEN ONE (ESP32)\n\n";
    o += String("- Version: `") + ZO_VERSION + "` (ESP32-Firmware)\n";
    o += String("- Chip: ") + ESP.getChipModel() + " rev " + String(ESP.getChipRevision()) + ", " + String(ESP.getCpuFreqMHz()) + " MHz, Flash "
         + String(ESP.getFlashChipSize() / 1048576) + " MB, Firmware " + String(ESP.getSketchSize() / 1024) + " KB\n";
    o += String("- Speicher: Heap frei ") + String(ESP.getFreeHeap() / 1024) + " KB (min " + String(ESP.getMinFreeHeap() / 1024) + " KB, groesster Block "
         + String(ESP.getMaxAllocHeap() / 1024) + " KB)";
    if (ESP.getPsramSize() > 0) o += String(", PSRAM frei ") + String(ESP.getFreePsram() / 1024) + " KB";
    o += "\n";
    unsigned long up = millis() / 1000UL;
    o += String("- Laeuft seit: ") + String(up / 86400UL) + "d " + String((up % 86400UL) / 3600UL) + "h " + String((up % 3600UL) / 60UL) + "m, Neustartgrund "
         + String((int)esp_reset_reason()) + "\n";
    o += String("- WLAN: ") + (WiFi.status() == WL_CONNECTED ? "verbunden" : "NICHT verbunden") + ", Signal " + String(WiFi.RSSI()) + " dBm\n";
    time_t nowT = time(nullptr);
    o += String("- Zeit: ") + (nowT > 1700000000 ? "per NTP synchronisiert" : "NICHT synchronisiert") + "\n";
    o += String("- Betrieb: ") + ((g_cfg["dryRun"] | true) ? "**dryRun (schreibt nicht)**" : "scharf") + ", Sollwert "
         + String((int)(g_cfg["regulation"]["setpoint"] | 40)) + " W, Takt " + String((int)(g_cfg["regulation"]["intervalMs"] | 4500))
         + " ms, Zyklus #" + String((unsigned long)g_cycleId) + "\n";
    o += String("- Netz: ") + (g_gridOnline ? "online" : "OFFLINE") + ", " + String((int)g_gridPower) + " W\n";
    o += String("- Standort gesetzt: ") + (g_cfg["location"].is<JsonObject>() ? "ja" : "nein") + "\n";
    o += "\n#### Geraete\n";
    int idx = 0;
    for (JsonObject d : g_cfg["devices"].as<JsonArray>()) {
      const DevLive& lv = (idx < MAX_DEV) ? g_live[idx] : DevLive();
      String sn = lv.serial;
      o += String("- **") + (const char*)(d["label"] | d["id"] | "?") + "**: " + (lv.available ? "online" : "OFFLINE") + ", SOC " + String(lv.soc)
           + " %, SN " + (sn.length() > 4 ? String("***") + sn.substring(sn.length() - 4) : String("?")) + ", Ziel " + String((int)lv.target)
           + " W, Solar " + String((int)lv.solarPower) + " W, Haus " + String((int)lv.outputHomePower) + " W, Netz-Eingang "
           + String((int)lv.gridInputPower) + " W, RSSI " + String((int)lv.rssi) + "\n";
      idx++;
    }
    if (idx == 0) o += "(keine konfiguriert)\n";
    {
      JsonDocument dl;
      collectDeviceInfoLines(dl["l"].to<JsonArray>());
      if (dl["l"].as<JsonArray>().size()) {
        o += "\n#### Geraete-Abfrage (lesend, direkt am Geraet)\n";
        for (JsonVariant v : dl["l"].as<JsonArray>()) { o += String((const char*)(v.as<const char*>())); o += "\n"; }
      }
    }
    o += "\n#### Regelung (Auszug aus der Config)\n```json\n";
    String reg;
    serializeJson(g_cfg["regulation"], reg);
    o += reg;
    o += "\n```\n";
    String lg = diagLog(all, n);
    int lines = 0;
    for (size_t i = 0; i < lg.length(); i++) if (lg[i] == '\n') lines++;
    o += String("\n#### Log (") + (all ? "letzte Zeilen" : "nur Auffaelliges") + ", " + String(lines) + " Zeilen)\n```\n";
    o += lg.length() ? lg : String("(keine passenden Zeilen)\n");
    o += "```\n";
  }
  g_server->sendHeader("Cache-Control", "no-store");
  if (g_server->arg("download") == "1") {
    g_server->sendHeader("Content-Disposition", onlyLog ? "attachment; filename=\"zen-one-log.txt\"" : "attachment; filename=\"zen-one-diagnose.md\"");
  }
  g_server->send(200, "text/plain; charset=utf-8", o);
}

static void h_buildinfo() {
  addCors();
  String o = String("{\"ok\":true,\"version\":\"") + ZO_VERSION + "\",\"build\":{\"source\":\"esp32\",\"branch\":\"\",\"commit\":\"\",\"date\":\"\",\"dirty\":false},"
             "\"branchWarning\":\"\",\"repo\":\"3IUN/zen-one\",\"edition\":\"ESP32\"}";
  sendJson(200, o);
}

static void h_config() {
  addCors();
  if (g_server->method() == HTTP_OPTIONS) { g_server->send(204); return; }
  if (g_server->method() == HTTP_GET) {
    sendJson(200, String("{\"ok\":true,\"config\":") + g_cfgMasked + "}");
    return;
  }
  if (g_server->method() == HTTP_PUT || g_server->method() == HTTP_POST) {
    String body = g_server->arg("plain");
    JsonDocument doc;
    if (deserializeJson(doc, body)) {
      sendJson(400, "{\"ok\":false,\"error\":\"JSON unlesbar\"}");
      return;
    }
    JsonVariant cfgIn = doc["config"].is<JsonObject>() ? doc["config"].as<JsonVariant>() : doc.as<JsonVariant>();
    if (!cfgIn.is<JsonObject>()) {
      sendJson(400, "{\"ok\":false,\"error\":\"config-Objekt erwartet\"}");
      return;
    }
    // Secrets "***" nicht zurückschreiben: alte Werte übernehmen
    if (String(cfgIn["ui"]["password"] | "") == "***") cfgIn["ui"]["password"] = g_cfg["ui"]["password"] | "";
    if (String(cfgIn["broker"]["password"] | "") == "***") cfgIn["broker"]["password"] = g_cfg["broker"]["password"] | "";
    if (String(cfgIn["update"]["token"] | "") == "***") cfgIn["update"]["token"] = g_cfg["update"]["token"] | "";
    if (String(cfgIn["notify"]["signal"]["apikey"] | "") == "***") cfgIn["notify"]["signal"]["apikey"] = g_cfg["notify"]["signal"]["apikey"] | "";
    if (String(cfgIn["notify"]["whatsapp"]["apikey"] | "") == "***") cfgIn["notify"]["whatsapp"]["apikey"] = g_cfg["notify"]["whatsapp"]["apikey"] | "";
    if (String(cfgIn["forecast"]["solcastKey"] | "") == "***") cfgIn["forecast"]["solcastKey"] = g_cfg["forecast"]["solcastKey"] | "";
    if (String(cfgIn["cloud"]["apptoken"] | "") == "***") cfgIn["cloud"]["apptoken"] = g_cfg["cloud"]["apptoken"] | "";
    // WLAN-Zugang nicht verlieren, wenn die Oberflaeche (noch) keine wifi-Sektion mitsendet
    if (cfgIn["wifi"].is<JsonObject>()) {
      if (String(cfgIn["wifi"]["pass"] | "") == "***") cfgIn["wifi"]["pass"] = g_cfg["wifi"]["pass"] | "";
    } else if (g_cfg["wifi"].is<JsonObject>()) {
      cfgIn["wifi"] = g_cfg["wifi"];
    }
    if (cfgIn.is<JsonObject>()) normalizeLoadsCfg(cfgIn.as<JsonObject>());
    File f = LittleFS.open("/config.json", "w");
    if (!f) {
      sendJson(500, "{\"ok\":false,\"error\":\"LittleFS Schreibfehler\"}");
      return;
    }
    serializeJsonPretty(cfgIn, f);
    f.close();
    sendJson(200, "{\"ok\":true}");
    g_restartAt = millis() + 800;
    return;
  }
  sendJson(405, "{\"ok\":false,\"error\":\"method not allowed\"}");
}

static void h_log() {
  addCors();
  long since = g_server->hasArg("since") ? g_server->arg("since").toInt() : 0;
  JsonDocument doc;
  doc["lines"].to<JsonArray>();
  for (int i = 0; i < LOG_LINES; i++) {
    int k = (g_logIdx + i) % LOG_LINES;
    if (g_logSeq[k] > (unsigned long)since && g_log[k].length() > 0) doc["lines"].add(g_log[k]);
  }
  doc["next"] = g_logNext - 1;
  String out;
  serializeJson(doc, out);
  sendJson(200, out);
}

// ---------------------------------------------------------------- Statistik-/Bericht-Endpunkte
static void h_stats() {
  addCors();
  long now = (long)time(nullptr);
  long from = g_server->hasArg("from") ? atol(g_server->arg("from").c_str()) : now - 86400;
  long to = g_server->hasArg("to") ? atol(g_server->arg("to").c_str()) : now;
  JsonDocument d;
  d["ok"] = true;
  d["from"] = from;
  d["to"] = to;
  d["bucket"] = 900;
  JsonArray bs = d["buckets"].to<JsonArray>();
  for (int i = 0; i < STAT_BUCKETS; i++) {
    StatBucket& b = g_buckets[i];
    if (b.n == 0 || b.secs <= 0) continue;
    if ((long)b.ts < from || (long)b.ts > to) continue;
    JsonObject o = bs.add<JsonObject>();
    o["ts"] = b.ts;
    o["grid"] = b.sumGrid / b.secs;
    o["pv"] = b.sumPv / b.secs;
    o["dis"] = b.sumDis / b.secs;
    o["chg"] = b.sumChg / b.secs;
    o["home"] = b.sumHome / b.secs;
    o["soc"] = b.socSum / b.secs;
    o["n"] = b.n;
  }
  double pv = 0, gi = 0, ge = 0, ch = 0, di = 0, ho = 0;
  for (int i = 0; g_days && i < g_dayCount; i++) {
    DayStat& x = g_days[i];
    pv += x.sumPv; gi += x.sumGi; ge += x.sumGe; ch += x.sumChg; di += x.sumDis; ho += x.sumHome;
  }
  JsonObject e = d["energy"].to<JsonObject>();
  e["pv_kwh"] = pv / 3600000.0;
  e["grid_import_kwh"] = gi / 3600000.0;
  e["grid_export_kwh"] = ge / 3600000.0;
  e["charge_kwh"] = ch / 3600000.0;
  e["discharge_kwh"] = di / 3600000.0;
  e["home_kwh"] = ho / 3600000.0;
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_report() {
  addCors();
  int n = g_server->hasArg("days") ? g_server->arg("days").toInt() : 30;
  if (n < 1) n = 1;
  if (n > MAX_DAYS) n = MAX_DAYS;
  String argFrom = g_server->hasArg("from") ? g_server->arg("from") : "";
  String argTo = g_server->hasArg("to") ? g_server->arg("to") : "";
  bool useRange = (argFrom.length() == 10 && argTo.length() == 10);
  if (useRange && argFrom > argTo) { String t = argFrom; argFrom = argTo; argTo = t; }
  JsonDocument d;
  d["ok"] = true;
  JsonArray devs = d["devices"].to<JsonArray>();
  for (JsonObject dv : g_cfg["devices"].as<JsonArray>()) {
    JsonObject o = devs.add<JsonObject>();
    o["id"] = dv["id"] | "";
    o["label"] = dv["label"] | "";
  }
  d["intervalMs"] = g_cfg["regulation"]["intervalMs"] | 4500;
  {
    JsonObject ar = d["archive"].to<JsonObject>();
    ar["first"] = (g_days && g_dayCount > 0) ? g_days[0].date : "";
    ar["last"] = (g_days && g_dayCount > 0) ? g_days[g_dayCount - 1].date : "";
    ar["count"] = g_dayCount;
    ar["maxDays"] = MAX_DAYS;
  }
  JsonArray days = d["days"].to<JsonArray>();
  double tpv = 0, tgi = 0, tge = 0, tch = 0, tdi = 0, tho = 0;
  int start = g_dayCount - n;
  if (start < 0) start = 0;
  for (int i = 0; g_days && i < g_dayCount; i++) {
    DayStat& x = g_days[i];
    if (useRange) {
      if (strcmp(x.date, argFrom.c_str()) < 0 || strcmp(x.date, argTo.c_str()) > 0) continue;
    } else if (i < start) continue;
    if (x.secs < 1) continue;
    double pv = x.sumPv / 3600000.0, gi = x.sumGi / 3600000.0, ge = x.sumGe / 3600000.0;
    double ch = x.sumChg / 3600000.0, di = x.sumDis / 3600000.0, ho = x.sumHome / 3600000.0;
    tpv += pv; tgi += gi; tge += ge; tch += ch; tdi += di; tho += ho;
    JsonObject o = days.add<JsonObject>();
    o["date"] = x.date;
    o["pv_kwh"] = pv; o["grid_import_kwh"] = gi; o["grid_export_kwh"] = ge;
    o["charge_kwh"] = ch; o["discharge_kwh"] = di; o["home_kwh"] = ho;
    DayQ* dq = dqFind(x.date, false);
    if (dq && dq->socMin >= 0) { o["soc_min"] = dq->socMin; o["soc_max"] = dq->socMax; } else { o["soc_min"] = nullptr; o["soc_max"] = nullptr; }
    if (ho > 0) o["autarky_pct"] = (1.0 - gi / ho) * 100.0;
    else o["autarky_pct"] = nullptr;
    o["samples"] = (int)x.secs;
    if (dq && dq->qN > 0) {
      o["regel_im_band_pct"] = roundf((float)dq->qIn * 10000.0f / dq->qN) / 100.0f;
      o["regel_median_abw_w"] = dqMedian(dq->hAbs, 51, 2.0f, 0.0f);
      o["regel_versatz_w"] = dqMedian(dq->hSig, 52, 4.0f, -104.0f);
    } else { o["regel_im_band_pct"] = nullptr; o["regel_median_abw_w"] = nullptr; o["regel_versatz_w"] = nullptr; }
    {
      JsonObject cm = o["stellbefehle"].to<JsonObject>();
      JsonObject se = o["stoerungen"].to<JsonObject>();
      int di = 0;
      for (JsonObject dv : g_cfg["devices"].as<JsonArray>()) { if (di >= 8) break; if (dq && dq->cmd[di]) cm[String((const char*)(dv["id"] | ""))] = dq->cmd[di]; di++; }
      se["nicht_erreichbar"] = dq ? dq->evNr : 0; se["takt_uebersprungen"] = dq ? dq->evSkip : 0; se["watchdog"] = dq ? dq->evWd : 0;
      if (dq && dq->cycN > 0) { o["zyklus_avg_ms"] = (int)lroundf(dq->cycSum / dq->cycN); o["zyklus_max_ms"] = dq->cycMax; o["zyklus_n"] = dq->cycN; }
      else { o["zyklus_avg_ms"] = nullptr; o["zyklus_max_ms"] = nullptr; o["zyklus_n"] = 0; }
    }
  }
  {
    // Typischer Tagesverlauf: Mittel je Uhrzeit-Stunde ueber den Zeitraum (aus den 15-min-Buckets, max. 30 Tage)
    time_t hf, ht;
    if (useRange) { struct tm a = {}, b = {}; int y, mo, dd; sscanf(argFrom.c_str(), "%d-%d-%d", &y, &mo, &dd); a.tm_year = y - 1900; a.tm_mon = mo - 1; a.tm_mday = dd; a.tm_isdst = -1; hf = mktime(&a); sscanf(argTo.c_str(), "%d-%d-%d", &y, &mo, &dd); b.tm_year = y - 1900; b.tm_mon = mo - 1; b.tm_mday = dd; b.tm_hour = 23; b.tm_min = 59; b.tm_isdst = -1; ht = mktime(&b); }
    else { ht = time(nullptr); hf = ht - (time_t)n * 86400; }
    float hg[24] = {0}, hp[24] = {0}, hd[24] = {0}, hc[24] = {0}, hh[24] = {0}; int hn[24] = {0};
    for (int i = 0; i < STAT_BUCKETS; i++) {
      const StatBucket& b = g_buckets[i];
      if (b.n == 0 || b.secs <= 0 || (time_t)b.ts < hf || (time_t)b.ts > ht) continue;
      time_t tt = (time_t)b.ts; struct tm tl; localtime_r(&tt, &tl);
      int h = tl.tm_hour;
      hg[h] += b.sumGrid / b.secs; hp[h] += b.sumPv / b.secs; hd[h] += b.sumDis / b.secs; hc[h] += b.sumChg / b.secs; hh[h] += b.sumHome / b.secs; hn[h]++;
    }
    JsonArray ha = d["hourly"].to<JsonArray>();
    for (int h = 0; h < 24; h++) {
      JsonObject o = ha.add<JsonObject>();
      o["hour"] = h;
      o["grid"] = hn[h] ? hg[h] / hn[h] : 0.0f; o["pv"] = hn[h] ? hp[h] / hn[h] : 0.0f; o["discharge"] = hn[h] ? hd[h] / hn[h] : 0.0f;
      o["charge"] = hn[h] ? hc[h] / hn[h] : 0.0f; o["home"] = hn[h] ? hh[h] / hn[h] : 0.0f; o["n"] = hn[h];
    }
  }
  {
    time_t lf, lt;
    struct tm tmx = {};
    int y, mo, dd;
    if (useRange && sscanf(argFrom.c_str(), "%d-%d-%d", &y, &mo, &dd) == 3) {
      tmx.tm_year = y - 1900; tmx.tm_mon = mo - 1; tmx.tm_mday = dd; tmx.tm_isdst = -1; lf = mktime(&tmx);
      struct tm t2 = {};
      if (sscanf(argTo.c_str(), "%d-%d-%d", &y, &mo, &dd) == 3) { t2.tm_year = y - 1900; t2.tm_mon = mo - 1; t2.tm_mday = dd; t2.tm_hour = 23; t2.tm_min = 59; t2.tm_sec = 59; t2.tm_isdst = -1; }
      lt = mktime(&t2);
    } else {
      lt = time(nullptr); lf = lt - (time_t)n * 86400;
    }
    loadReportJson(lf, lt, d["loads"].to<JsonObject>());
  }
  JsonObject tot = d["totals"].to<JsonObject>();
  tot["pv_kwh"] = tpv; tot["grid_import_kwh"] = tgi; tot["grid_export_kwh"] = tge;
  tot["charge_kwh"] = tch; tot["discharge_kwh"] = tdi; tot["home_kwh"] = tho;
  if (tho > 0) tot["autarky_pct"] = (1.0 - tgi / tho) * 100.0;
  else tot["autarky_pct"] = nullptr;
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}


// ---------------------------------------------------------------- Erweiterte Verlaeufe (/api/report/verlauf)
// Der ESP haelt 24 h in 15-Minuten-Buckets (RAM, alle 5 min gesichert); laengere Zeitraeume liefern, was vorhanden ist.
static bool parseDateArg(const String& s, int endOfDay, time_t& out) {
  int y, m, d;
  if (s.length() != 10 || sscanf(s.c_str(), "%d-%d-%d", &y, &m, &d) != 3) return false;
  struct tm t = {};
  t.tm_year = y - 1900; t.tm_mon = m - 1; t.tm_mday = d;
  t.tm_hour = endOfDay ? 23 : 0; t.tm_min = endOfDay ? 59 : 0; t.tm_sec = endOfDay ? 59 : 0; t.tm_isdst = -1;
  out = mktime(&t);
  return true;
}

static void h_verlauf() {
  addCors();
  time_t now = time(nullptr);
  time_t from = now - 86400, to = now;
  time_t f2, t2;
  if (parseDateArg(g_server->arg("from"), 0, f2) && parseDateArg(g_server->arg("to"), 1, t2)) { from = f2; to = t2; }
  else if (g_server->hasArg("days")) {
    int dd = g_server->arg("days").toInt();
    if (dd < 1) dd = 1;
    from = now - (time_t)dd * 86400;
  }
  JsonDocument d;
  d["ok"] = true;
  d["bucketSec"] = 900;
  d["limitHours"] = STAT_BUCKETS / 4;
  JsonArray bs = d["buckets"].to<JsonArray>();
  JsonArray ds = d["devSoc"].to<JsonArray>();
  int nd = nDev() < 8 ? nDev() : 8;
  JsonArray series[8];
  for (int k = 0; k < nd; k++) series[k] = ds.add<JsonArray>();
  uint32_t t0 = (uint32_t)(from / 900) * 900;
  for (uint32_t t = t0; (time_t)t <= to; t += 900) {
    StatBucket& b = g_buckets[(t / 900) % STAT_BUCKETS];
    if (b.ts != t || b.n == 0 || b.secs <= 0) continue;
    JsonObject o = bs.add<JsonObject>();
    o["ts"] = b.ts;
    o["grid"] = b.sumGrid / b.secs;
    o["pv"] = b.sumPv / b.secs;
    o["dis"] = b.sumDis / b.secs;
    o["chg"] = b.sumChg / b.secs;
    o["home"] = b.sumHome / b.secs;
    o["soc"] = b.socSum / b.secs;
    o["setpoint"] = b.sumSet / b.secs;
    for (int k = 0; k < nd; k++) {
      JsonObject p = series[k].add<JsonObject>();
      p["ts"] = b.ts;
      if (b.dSec[k] > 0) p["soc"] = b.dSoc[k] / b.dSec[k]; else p["soc"] = nullptr;
    }
  }
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

// ---------------------------------------------------------------- Bericht-Export (CSV / PDF) fuer den gewaehlten Zeitraum

static int collectExportRows(std::vector<ExpRow>& rows, String& labelFrom, String& labelTo) {
  int n = g_server->hasArg("days") ? g_server->arg("days").toInt() : 30;
  if (n < 1) n = 1;
  if (n > MAX_DAYS) n = MAX_DAYS;
  String argFrom = g_server->arg("from"), argTo = g_server->arg("to");
  bool useRange = (argFrom.length() == 10 && argTo.length() == 10);
  if (useRange && argFrom > argTo) { String t = argFrom; argFrom = argTo; argTo = t; }
  int start = g_dayCount - n;
  if (start < 0) start = 0;
  for (int i = 0; g_days && i < g_dayCount; i++) {
    DayStat& x = g_days[i];
    if (useRange) { if (strcmp(x.date, argFrom.c_str()) < 0 || strcmp(x.date, argTo.c_str()) > 0) continue; }
    else if (i < start) continue;
    if (x.secs < 1) continue;
    ExpRow r;
    r.date = x.date;
    r.pv = x.sumPv / 3600000.0; r.home = x.sumHome / 3600000.0; r.gi = x.sumGi / 3600000.0; r.ge = x.sumGe / 3600000.0;
    r.ch = x.sumChg / 3600000.0; r.di = x.sumDis / 3600000.0;
    r.autarky = r.home > 0 ? (1.0 - r.gi / r.home) * 100.0 : -1;
    rows.push_back(r);
  }
  labelFrom = rows.empty() ? "" : rows.front().date;
  labelTo = rows.empty() ? "" : rows.back().date;
  return (int)rows.size();
}

static String n2de(double v) {
  if (v < 0 && v > -0.0000001) v = 0;
  String s = String(v, 2);
  s.replace(".", ",");
  return s;
}

static String pdfEsc(const String& in) {
  String o;
  for (size_t i = 0; i < in.length(); i++) {
    char c = in[i];
    if (c == '(' || c == ')' || c == '\\') { o += '\\'; o += c; }
    else if ((uint8_t)c < 0x80) o += c;
    else o += '?';
  }
  return o;
}

static String buildPdf(const std::vector<ExpRow>& rows, const String& lf, const String& lt) {
  const int perPage = 44;
  int pages = ((int)rows.size() + perPage - 1) / perPage;
  if (pages < 1) pages = 1;
  // Objekte: 1 Katalog, 2 Seitenbaum, 3 Schrift, dann je Seite Seite + Inhalt
  std::vector<String> objs;
  objs.push_back("<< /Type /Catalog /Pages 2 0 R >>");
  String kids;
  for (int p = 0; p < pages; p++) kids += String(4 + p * 2) + " 0 R ";
  objs.push_back(String("<< /Type /Pages /Kids [") + kids + "] /Count " + String(pages) + " >>");
  objs.push_back("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
  double tpv = 0, th = 0, tgi = 0, tge = 0, tch = 0, tdi = 0;
  for (const ExpRow& r : rows) { tpv += r.pv; th += r.home; tgi += r.gi; tge += r.ge; tch += r.ch; tdi += r.di; }
  for (int p = 0; p < pages; p++) {
    objs.push_back(String("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ") + String(5 + p * 2) + " 0 R >>");
    String c = "BT /F1 12 Tf 40 800 Td (ZEN ONE Bericht " + pdfEsc(lf) + " bis " + pdfEsc(lt) + ") Tj ET\n";
    c += "BT /F1 8 Tf 40 780 Td (Datum       Solar  Haus  Bezug Einsp. Laden Entl. Autark) Tj ET\n";
    int y = 766;
    for (int i = p * perPage; i < (p + 1) * perPage && i < (int)rows.size(); i++) {
      const ExpRow& r = rows[i];
      char ln[96];
      snprintf(ln, sizeof(ln), "%-10s %6.1f %5.1f %6.1f %5.1f %5.1f %5.1f %5s", r.date.c_str(), r.pv, r.home, r.gi, r.ge, r.ch, r.di,
               r.autarky >= 0 ? String(r.autarky, 0).c_str() : "-");
      c += "BT /F1 8 Tf 40 " + String(y) + " Td (" + pdfEsc(String(ln)) + ") Tj ET\n";
      y -= 16;
    }
    if (p == pages - 1) {
      char ln[110];
      snprintf(ln, sizeof(ln), "Summe: Solar %.1f  Haus %.1f  Bezug %.1f  Einspeisung %.1f  Laden %.1f  Entladen %.1f kWh", tpv, th, tgi, tge, tch, tdi);
      c += "BT /F1 8 Tf 40 " + String(y - 8) + " Td (" + pdfEsc(String(ln)) + ") Tj ET\n";
    }
    objs.push_back(String("<< /Length ") + String(c.length()) + " >>\nstream\n" + c + "endstream");
  }
  String out = "%PDF-1.4\n";
  std::vector<int> off;
  for (size_t i = 0; i < objs.size(); i++) {
    off.push_back(out.length());
    out += String((int)i + 1) + " 0 obj\n" + objs[i] + "\nendobj\n";
  }
  int xref = out.length();
  out += "xref\n0 " + String((int)objs.size() + 1) + "\n0000000000 65535 f \n";
  for (size_t i = 0; i < off.size(); i++) { char b[24]; snprintf(b, sizeof(b), "%010d 00000 n \n", off[i]); out += b; }
  out += "trailer\n<< /Size " + String((int)objs.size() + 1) + " /Root 1 0 R >>\nstartxref\n" + String(xref) + "\n%%EOF\n";
  return out;
}

static void h_export() {
  addCors();
  String fmt = g_server->hasArg("format") ? g_server->arg("format") : "csv";
  fmt.toLowerCase();
  if (fmt != "csv" && fmt != "pdf") { sendJson(400, "{\"ok\":false,\"error\":\"format=csv|pdf\"}"); return; }
  std::vector<ExpRow> rows;
  String lf, lt;
  collectExportRows(rows, lf, lt);
  String name = "zen-one-bericht-" + lf + "_" + lt;
  g_server->sendHeader("Cache-Control", "no-store");
  if (fmt == "csv") {
    String o = "\xEF\xBB\xBF";   // UTF-8-BOM fuer Excel
    o += "Datum;Solar_kWh;Haus_kWh;Netzbezug_kWh;Einspeisung_kWh;Batterie_geladen_kWh;Batterie_entladen_kWh;Autarkie_%\n";
    for (const ExpRow& r : rows) {
      o += r.date + ";" + n2de(r.pv) + ";" + n2de(r.home) + ";" + n2de(r.gi) + ";" + n2de(r.ge) + ";" + n2de(r.ch) + ";" + n2de(r.di) + ";" + (r.autarky >= 0 ? n2de(r.autarky) : String("")) + "\n";
    }
    g_server->sendHeader("Content-Disposition", "attachment; filename=\"" + name + ".csv\"");
    g_server->send(200, "text/csv; charset=utf-8", o);
  } else {
    String pdf = buildPdf(rows, lf, lt);
    g_server->sendHeader("Content-Disposition", "attachment; filename=\"" + name + ".pdf\"");
    g_server->send(200, "application/pdf", pdf);
  }
}

static void h_timeline() {
  addCors();
  JsonDocument d;
  d["ok"] = true;
  JsonArray segs = d["segments"].to<JsonArray>();
  time_t now = time(nullptr);
  struct tm tmv;
  localtime_r(&now, &tmv);
  struct tm base = tmv;
  base.tm_hour = 0; base.tm_min = 0; base.tm_sec = 0; base.tm_isdst = -1;
  time_t dayStart = mktime(&base);
  String curMode = "";
  int curWidx = -99;
  int segStart = 0;
  for (int m = 0; m < 1440; m++) {
    SchedResolved r = schedResolve(dayStart + (time_t)m * 60);
    String mode = r.active ? r.mode : String("zero");
    int widx = r.active ? r.windowIdx : -98;
    if (curMode == "") { curMode = mode; curWidx = widx; segStart = m; }
    else if (mode != curMode || widx != curWidx) {
      JsonObject o = segs.add<JsonObject>();
      o["from"] = segStart; o["to"] = m; o["mode"] = curMode;
      if (curWidx >= 0) o["windowId"] = String(curWidx + 1); else o["windowId"] = nullptr;
      curMode = mode; curWidx = widx; segStart = m;
    }
  }
  {
    JsonObject o = segs.add<JsonObject>();
    o["from"] = segStart; o["to"] = 1440; o["mode"] = curMode;
    if (curWidx >= 0) o["windowId"] = String(curWidx + 1); else o["windowId"] = nullptr;
  }
  JsonObject loc = g_cfg["location"].as<JsonObject>();
  if (loc) { d["location"]["lat"] = loc["lat"]; d["location"]["lon"] = loc["lon"]; } else d["location"] = nullptr;
  int rise = 0, set = 0;
  if (sSunTimes(now, rise, set)) { d["sun"]["sunrise"] = rise; d["sun"]["sunset"] = set; } else d["sun"] = nullptr;
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_testgrid() {
  addCors();
  readGrid();
  JsonDocument d;
  d["ok"] = g_gridOnline;
  d["power"] = g_gridPower;
  if (!g_gridOnline) d["error"] = "Netzmessung nicht erreichbar";
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_testdevice() {
  addCors();
  String body = g_server->arg("plain");
  JsonDocument in;
  if (deserializeJson(in, body)) {
    sendJson(400, "{\"ok\":false,\"error\":\"JSON unlesbar\"}");
    return;
  }
  String ip = in["ip"] | "";
  String rep;
  JsonDocument d;
  d["ok"] = false;
  if (ip.length() && httpGet("http://" + ip + "/properties/report", rep)) {
    JsonDocument r;
    if (!deserializeJson(r, rep)) {
      JsonObject p = r["properties"].is<JsonObject>() ? r["properties"].as<JsonObject>() : r.as<JsonObject>();
      d["ok"] = true;
      JsonObject dv = d["device"].to<JsonObject>();
      dv["serial"] = r["sn"] | (p["sn"] | "");
      dv["soc"] = jnum(p["electricLevel"], 0);
      dv["acMode"] = jnum(p["acMode"], -1);
    } else {
      d["error"] = "Antwort unlesbar";
    }
  } else {
    d["error"] = "Gerät nicht erreichbar";
  }
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_dryrun() {
  addCors();
  String body = g_server->arg("plain");
  JsonDocument in;
  if (deserializeJson(in, body)) {
    sendJson(400, "{\"ok\":false,\"error\":\"JSON unlesbar\"}");
    return;
  }
  bool val = in["value"] | false;
  g_cfg["dryRun"] = val;
  File f = LittleFS.open("/config.json", "w");
  if (f) { serializeJsonPretty(g_cfg, f); f.close(); }
  JsonDocument d;
  d["ok"] = true;
  d["dryRun"] = val;
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

// Netz-Sollwert (Schieberegler im Netz-Popup): wie /api/regulation/setpoint der Node-Edition
static void h_setpoint() {
  addCors();
  if (g_server->method() == HTTP_OPTIONS) { g_server->send(204); return; }
  if (g_server->method() != HTTP_POST && g_server->method() != HTTP_PUT) { sendJson(405, "{\"ok\":false,\"error\":\"method not allowed\"}"); return; }
  JsonDocument in;
  if (deserializeJson(in, g_server->arg("plain")) || !in["setpoint"].is<JsonVariant>() || !(in["setpoint"].is<int>() || in["setpoint"].is<float>() || in["setpoint"].is<double>())) {
    sendJson(400, "{\"ok\":false,\"error\":\"setpoint (Zahl) erwartet\"}");
    return;
  }
  int v = (int)lroundf(in["setpoint"].as<float>());
  if (v < -1000) v = -1000;
  if (v > 1000) v = 1000;
  g_cfg["regulation"]["setpoint"] = v;
  g_setpoint = v;   // sofort wirksam (loadRegConfig liest ihn beim naechsten Laden ohnehin aus der Config)
  File f = LittleFS.open("/config.json", "w");
  if (f) { serializeJsonPretty(g_cfg, f); f.close(); }
  sendJson(200, String("{\"ok\":true,\"setpoint\":") + String(v) + "}");
}

static void h_app_restart() {
  addCors();
  sendJson(200, "{\"ok\":true}");
  g_restartAt = millis() + 300;
}



// ---------------------------------------------------------------- statische Dateien (LittleFS)
static String mimeFor(const String& path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".ico")) return "image/x-icon";
  if (path.endsWith(".mp4")) return "video/mp4";
  if (path.endsWith(".woff2")) return "font/woff2";
  return "application/octet-stream";
}

static void h_notFound() {
  addCors();
  String path = g_server->uri();
  if (path.startsWith("/api/")) {
    sendJson(404, "{\"ok\":false,\"error\":\"not found\"}");
    return;
  }
  if (g_server->method() != HTTP_GET && g_server->method() != HTTP_HEAD) {
    g_server->send(405, "text/plain", "method not allowed");
    return;
  }
  if (path == "/") path = "/index.html";
  if (path.indexOf("..") >= 0 || !streamFsFile(path)) {
    g_server->send(404, "text/plain", "not found");
    return;
  }
}

// ---------------------------------------------------------------- Zeitplan (Fenster, Sonnenzeiten, Timeline)
static int sParseHm(const char* hm) {
  if (!hm) return -1;
  int h = 0, m = 0;
  if (sscanf(hm, "%d:%d", &h, &m) != 2) return -1;
  if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
  return h * 60 + m;
}
static bool sIsSun(const char* v) { return v && (strcmp(v, "sunrise") == 0 || strcmp(v, "sunset") == 0); }
static int sNorm(int m) { m = m % 1440; if (m < 0) m += 1440; return m; }

static bool sSunTimes(time_t now, int& rise, int& set) {
  JsonObject loc = g_cfg["location"].as<JsonObject>();
  if (!loc) return false;
  float latD = loc["lat"] | NAN, lon = loc["lon"] | NAN;
  if (isnan(latD) || isnan(lon)) return false;
  struct tm tmv;
  localtime_r(&now, &tmv);
  struct tm jan = tmv;
  jan.tm_mon = 0; jan.tm_mday = 1; jan.tm_hour = 0; jan.tm_min = 0; jan.tm_sec = 0; jan.tm_isdst = -1;
  time_t start = mktime(&jan);
  int doy = (int)((now - start) / 86400) + 1;
  double g = (2.0 * PI / 365.0) * (doy - 1 + 0.5);
  double eq = 229.18 * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g) - 0.014615 * cos(2 * g) - 0.040849 * sin(2 * g));
  double decl = 0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g) - 0.006758 * cos(2 * g) + 0.000907 * sin(2 * g) - 0.002697 * cos(3 * g) + 0.00148 * sin(3 * g);
  double lat = latD * PI / 180.0;
  double cosHa = cos(90.833 * PI / 180.0) / (cos(lat) * cos(decl)) - tan(lat) * tan(decl);
  if (cosHa < -1.0 || cosHa > 1.0) return false;
  double haDeg = acos(cosHa) * 180.0 / PI;
  struct tm gt;
  gmtime_r(&now, &gt);
  int off = (tmv.tm_hour * 60 + tmv.tm_min) - (gt.tm_hour * 60 + gt.tm_min);
  if (off < -720) off += 1440;
  if (off > 840) off -= 1440;
  double riseUtc = 720.0 - 4.0 * (lon + haDeg) - eq;
  double setUtc = 720.0 - 4.0 * (lon - haDeg) - eq;
  rise = sNorm((int)lround(riseUtc + off));
  set = sNorm((int)lround(setUtc + off));
  return true;
}

static bool sWindowBounds(JsonObject w, time_t now, int& from, int& to) {
  const char* fs = w["from"] | "";
  const char* ts = w["to"] | "";
  bool needSun = sIsSun(fs) || sIsSun(ts);
  int rise = 0, set = 0;
  bool hasSun = sSunTimes(now, rise, set);
  if (needSun && !hasSun) return false;
  int fo = w["fromOffset"] | 0, to2 = w["toOffset"] | 0;
  if (strcmp(fs, "sunrise") == 0) from = hasSun ? sNorm(rise + fo) : -1;
  else if (strcmp(fs, "sunset") == 0) from = hasSun ? sNorm(set + fo) : -1;
  else from = sParseHm(fs);
  if (strcmp(ts, "sunrise") == 0) to = hasSun ? sNorm(rise + to2) : -1;
  else if (strcmp(ts, "sunset") == 0) to = hasSun ? sNorm(set + to2) : -1;
  else to = sParseHm(ts);
  if (from < 0 || to < 0 || from == to) return false;
  return true;
}

static bool sDayIn(JsonObject w, int day) {
  JsonArray d = w["days"].as<JsonArray>();
  if (!d) return false;
  for (JsonVariant v : d) if ((v | -1) == day) return true;
  return false;
}

static bool sWindowActive(JsonObject w, struct tm& tmv, time_t now) {
  int from, to;
  if (!sWindowBounds(w, now, from, to)) return false;
  int day = tmv.tm_wday;
  int prev = (day + 6) % 7;
  bool dayOk = sDayIn(w, day);
  bool prevOk = sDayIn(w, prev);
  if (!dayOk && !(from > to && prevOk)) return false;
  int cur = tmv.tm_hour * 60 + tmv.tm_min;
  if (from < to) return dayOk && cur >= from && cur < to;
  if (cur >= from) return dayOk;
  if (cur < to) return prevOk;
  return false;
}

static SchedResolved schedResolve(time_t now) {
  SchedResolved r;
  JsonObject s = g_cfg["schedule"].as<JsonObject>();
  if (!s) return r;
  bool enabled = s["enabled"] | false;
  JsonArray wins = s["windows"].as<JsonArray>();
  if (!enabled || !wins || wins.size() == 0) return r;
  r.active = true;
  const char* outside = s["outside"] | "locked";
  r.mode = (strcmp(outside, "zero") == 0) ? "zero" : "locked";
  struct tm tmv;
  localtime_r(&now, &tmv);
  int idx = 0;
  for (JsonObject w : wins) {
    if (sWindowActive(w, tmv, now)) {
      r.mode = String(w["mode"] | "zero");
      r.windowIdx = idx;
      return r;
    }
    idx++;
  }
  return r;
}

static bool sDevInWindow(JsonObject w, const String& id) {
  JsonArray dv = w["devices"].as<JsonArray>();
  if (!dv) return true;   // kein Feld = alle Geräte
  for (JsonVariant v : dv) if (String(v.as<const char*>() ? v.as<const char*>() : "") == id) return true;
  return false;
}

/** Monats-MinSoc: nur am 1. des Monats einmal in die Geraete-Config schreiben (wie Pi). */
static void applyMonthlyMinSoc(time_t now) {
  struct tm tmv;
  localtime_r(&now, &tmv);
  if (tmv.tm_mday != 1) return;
  JsonObject s = g_cfg["schedule"].as<JsonObject>();
  JsonObject ms = s ? s["minSoc"].as<JsonObject>() : JsonObject();
  if (!ms || !(ms["enabled"] | false)) return;
  char keyBuf[8];
  snprintf(keyBuf, sizeof(keyBuf), "%04d-%02d", tmv.tm_year + 1900, tmv.tm_mon + 1);
  String key = String(keyBuf);
  if (g_minSocApplied == key) return;
  JsonArray vals = ms["values"].as<JsonArray>();
  int v = (vals && vals.size() > tmv.tm_mon) ? (vals[tmv.tm_mon] | 15) : 15;
  bool changed = false;
  for (int i = 0; i < nDev(); i++) {
    JsonObject dv = g_cfg["devices"][i];
    int hi = (dv["maxSoc"] | 100) - 5;
    int nv = v;
    if (nv < 5) nv = 5;
    if (nv > hi) nv = hi;
    if ((dv["minSoc"] | 10) != nv) { dv["minSoc"] = nv; changed = true; }
  }
  if (changed) {
    saveCfgFile();
    loadRegConfig();
    logLine("Monats-MinSoc " + String(v) + " % (" + key + ") an Geraete geschrieben");
  }
  g_minSocApplied = key;
  saveStateJson();
}

/** Effektive Geräte-Configs für den aktuellen Zyklus (Basis g_rd + Zeitplan + minSoc-Monat). */
static void applySchedulePlan(time_t now) {
  for (int i = 0; i < nDev(); i++) g_eff[i] = g_rd[i];
  g_fixedCurrent = g_dischargeFixed;

  JsonObject s = g_cfg["schedule"].as<JsonObject>();

  SchedResolved sr = schedResolve(now);
  String key = sr.active ? (String(sr.windowIdx) + ":" + sr.mode) : String("off");
  bool changed = (key != g_lastSchedKey);
  bool dry = ESP_FORCE_DRYRUN || (g_cfg["dryRun"] | true);
  if (changed) {
    g_lastSchedKey = key;
    for (int i = 0; i < MAX_RDEV; i++) { g_fullRelOn[i] = false; g_fullRelCnt[i] = 0; }
    if (sr.active) {
      String lbl = sr.windowIdx >= 0 ? ("Fenster " + String(sr.windowIdx + 1)) : String("ausserhalb");
      logLine("Zeitplan: " + lbl + " -> Modus " + sr.mode);
    } else {
      logLine("Zeitplan aus");
    }
    if (!(sr.active && sr.mode == "charge")) {
      for (int i = 0; i < nDev(); i++) {
        if (g_chargeLimit[i] > 0) { g_chargeLimit[i] = 0; logLine("  " + g_eff[i].label + ": Laden beendet"); }
      }
    }
  }
  if (!sr.active) {
    for (int i = 0; i < nDev(); i++) if (g_chargeLimit[i] > 0) g_chargeLimit[i] = 0;
    for (int i = 0; i < MAX_RDEV; i++) { g_fullRelOn[i] = false; g_fullRelCnt[i] = 0; }
    return;
  }

  JsonObject w;
  if (sr.windowIdx >= 0) w = s["windows"][sr.windowIdx].as<JsonObject>();
  const char* outsideMode = (strcmp((s["outside"] | "locked"), "zero") == 0) ? "zero" : "locked";

  for (int i = 0; i < nDev(); i++) {
    String m = sr.mode;
    if (sr.windowIdx >= 0 && !sDevInWindow(w, g_rd[i].id)) m = outsideMode;

    if (m == "locked") {
      // Voller Akku in der Plansperre: erst freigeben, wenn ALLE Geraete voll sind (Surfer 9.2.2),
      // wieder sperren, wenn der Akku selbst > 30 W entlaedt (3 Pruefungen bestaetigt).
      const DevLive& dl = g_live[i];
      bool full = dl.available && (dl.socLimit == 1 || dl.soc >= 100);
      bool allFull = true;
      for (int j = 0; j < nDev(); j++) {
        const DevLive& x = g_live[j];
        if (!(x.available && (x.socLimit == 1 || x.soc >= 100))) { allFull = false; break; }
      }
      if (g_fullRelOn[i]) {
        if (!full && dl.packInputPower > FULL_RELOCK_W) {
          if (++g_fullRelCnt[i] >= FULL_CONFIRM_N) { g_fullRelOn[i] = false; g_fullRelCnt[i] = 0; g_eff[i].dischargeAllowed = false; }
        } else {
          g_fullRelCnt[i] = 0;
        }
      } else if (full && allFull) {
        g_fullRelOn[i] = true; g_fullRelCnt[i] = 0;
        logLine(g_eff[i].label + ": alle Akkus voll in Plansperre -> Entladen kurz freigegeben");
      } else {
        g_eff[i].dischargeAllowed = false;
      }
    } else if (m == "charge") {
      g_eff[i].dischargeAllowed = false;
      int targetSoc = 100;
      if (sr.windowIdx >= 0 && w["soc"].is<int>()) targetSoc = w["soc"].as<int>();
      if (g_chargeLimit[i] == 0 && g_live[i].available && g_live[i].socLimit != 1 && g_live[i].soc < targetSoc && g_eff[i].reverse) {
        int lim = g_eff[i].maxInputPower;
        if (sr.windowIdx >= 0 && w["chargePower"].is<int>()) lim = w["chargePower"].as<int>();
        if (lim > g_eff[i].maxInputPower) lim = g_eff[i].maxInputPower;
        if (lim >= 50) {
          g_chargeLimit[i] = lim;
          logLine(String("  ") + g_eff[i].label + (dry ? ": [DRYRUN] wuerde Laden starten: inputLimit " : ": Laden gestartet: inputLimit ") + String(lim) + " W" + (sr.windowIdx >= 0 && w["soc"].is<int>() ? " bis " + String(targetSoc) + " %" : ""));
        }
      }
      if (g_chargeLimit[i] > 0) {
        if (g_live[i].available && (g_live[i].socLimit == 1 || g_live[i].soc >= targetSoc)) {
          logLine(String("  ") + g_eff[i].label + ": Laden beendet (Ziel " + String(targetSoc) + " %)");
          g_chargeLimit[i] = 0;
        } else {
          g_eff[i].reverse = false;
          g_eff[i].inputLimit = g_chargeLimit[i];
        }
      }
    } else if (m == "fixed" && sr.windowIdx >= 0) {
      if (w["power"].is<int>()) g_fixedCurrent = w["power"].as<int>();
    }

    // Kalibrierung / Kälte-Weckruf: Gerät lädt manuell mit fester Leistung
    if (g_calib[i].active) {
      g_eff[i].dischargeAllowed = false;
      g_eff[i].reverse = false;
      g_eff[i].inputLimit = g_calib[i].limit;
    } else if (g_cold[i].active) {
      g_eff[i].dischargeAllowed = false;
      g_eff[i].reverse = false;
      g_eff[i].inputLimit = g_cold[i].limit;
    }
  }
}

// ---------------------------------------------------------------- Regelkern-Funktionen (Port, DRY-RUN)
static int dischargeResetMarginFor(int idx) {
  int m = g_dischargeResetMargin;
  int hi = g_eff[idx].maxSoc - g_eff[idx].minSoc - 11;
  if (m > hi) m = hi;
  if (m < 3) m = 3;
  return m;
}

// Zellspannungs-Schutz (Geraetesicherheit): Entladen sperren unter blockBelow, freigeben ab releaseAbove.
// Config: safety { enabled (Standard an), blockBelow (2.9 V), releaseAbove (3.1 V) }
static void updateCellProtection() {
  JsonObject sf = g_cfg["safety"].as<JsonObject>();
  bool enabled = sf.isNull() ? true : (sf["enabled"] | true);
  float blockBelow = sf.isNull() ? 2.9f : cfgFloat(sf["blockBelow"], 2.9f);
  float releaseAbove = sf.isNull() ? 3.1f : cfgFloat(sf["releaseAbove"], 3.1f);
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    const RegDev& c = g_eff[i];
    bool has = st.available && st.packMinVolt > 0;
    if (enabled && c.participates) {
      if (has && st.packMinVolt < blockBelow) {
        if (!st.cellProtected) logLine(c.label + ": Geraetesicherheit - Entladen gesperrt (Pack < " + String(blockBelow, 2) + " V)");
        st.cellProtected = true;
        st.dischargeLocked = true;
      } else if (st.cellProtected && has && st.packMinVolt >= releaseAbove) {
        st.cellProtected = false;
        st.dischargeLocked = (st.socLimit == 2 || st.soc <= c.minSoc);
        logLine(c.label + ": Geraetesicherheit - Entladen wieder freigegeben");
      }
    } else if (st.cellProtected) {
      st.cellProtected = false;
      st.dischargeLocked = (st.socLimit == 2 || st.soc <= c.minSoc);
      logLine(c.label + ": Geraetesicherheit aus - Zellspannungs-Sperre aufgehoben");
    }
  }
}

static void computeDischargeWeights(int weight[], bool active[], const bool bypass[]) {
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    RegDev& c = g_eff[i];
    if (st.available && st.soc >= 0) {
      if (st.socLimit == 2 || st.soc <= c.minSoc) st.dischargeLocked = true;
      else if (st.soc >= c.minSoc + dischargeResetMarginFor(i)) st.dischargeLocked = false;
    }
    if (st.cellProtected) st.dischargeLocked = true;
    if (!st.available || st.soc < 0 || !c.participates || g_manualDisW[i] > 0 || !c.dischargeAllowed || st.socLimit == 2 || st.dischargeLocked ||
        st.socStatus == 1 || (bypass && bypass[i])) {
      weight[i] = 0;
      active[i] = false;
      continue;
    }
    int a = st.soc - c.minSoc;
    if (a < 0) a = 0;
    weight[i] = a;
    active[i] = (a > 0);
  }
}

static void evaluateChargeCapacity(int weight[], bool active[]) {
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    RegDev& c = g_eff[i];
    if (st.socLimit == 1 || st.socStatus == 1) { weight[i] = 0; active[i] = false; continue; }
    if (!st.available || st.soc < 0 || !c.participates || g_manualDisW[i] > 0 || !c.reverse) { weight[i] = 0; active[i] = false; continue; }
    int s = c.maxSoc - st.soc;
    if (s < 0) s = 0;
    weight[i] = s;
    active[i] = (s > 0);
    if (s == 0) {
      if (!st.maxSocLogged) { logLine(c.label + ": maxSoc erreicht (" + String(st.soc) + "/" + String(c.maxSoc) + "%)"); st.maxSocLogged = true; }
    } else if (st.maxSocLogged) {
      logLine(c.label + ": unter maxSoc (" + String(st.soc) + "/" + String(c.maxSoc) + "%)");
      st.maxSocLogged = false;
    }
  }
}

static bool updateMode(ModeState& m, int power, int concBelow, int spreadAbove, bool spreadFlag) {
  if (!m.spread) {
    if (power > spreadAbove || spreadFlag) {
      m.triggerCycles++;
      if (m.triggerCycles > 1) { m.triggerCycles = 0; m.holdCycles = 0; return true; }
      return false;
    }
    m.triggerCycles = 0;
    return false;
  }
  if (power > spreadAbove) { m.holdCycles = 0; return true; }
  if (power < concBelow) {
    m.holdCycles++;
    if (m.holdCycles >= CONCENTRATE_HOLD_CYCLES) { m.holdCycles = 0; return false; }
    return true;
  }
  return true;
}

static int pickStickyDevice(int weight[], bool active[], ModeState& m) {
  if (m.active != -1 && (m.active >= nDev() || !active[m.active] || weight[m.active] <= 0)) m.active = -1;
  int best = -1, bestW = -1;
  for (int i = 0; i < nDev(); i++) if (active[i] && weight[i] > bestW) { bestW = weight[i]; best = i; }
  if (m.active == -1) { m.active = best; return m.active; }
  if (best == -1 || best == m.active) return m.active;
  int diff = weight[best] - weight[m.active];
  if (diff >= g_socMargin) {
    logLine("Ausgleich -> " + g_eff[best].label + " (+" + String(diff) + "%)");
    m.active = best;
  }
  return m.active;
}

static void waterFillDischarge(int total, int weight[], bool active[], int out[]) {
  for (int i = 0; i < nDev(); i++) out[i] = 0;
  int remain = total, loops = 0;
  while (remain > 0 && loops <= nDev()) {
    loops++;
    int sum = 0;
    for (int i = 0; i < nDev(); i++) if (active[i]) sum += weight[i];
    if (sum <= 0) break;
    bool capped = false;
    for (int i = 0; i < nDev(); i++) {
      if (!active[i]) continue;
      int r = remain * weight[i] / sum;
      if (r >= g_eff[i].maxOutput) { out[i] = g_eff[i].maxOutput; remain -= g_eff[i].maxOutput; active[i] = false; capped = true; }
    }
    if (!capped) {
      for (int i = 0; i < nDev(); i++) if (active[i]) out[i] = remain * weight[i] / sum;
      remain = 0;
    }
  }
  for (int i = 0; i < nDev(); i++) {
    int t = out[i];
    if (t < g_dischargeStopPower) t = 0;
    out[i] = t;
  }
}

static void waterFillCharge(int total, int weight[], bool active[], int out[]) {
  int need = -total;
  for (int i = 0; i < nDev(); i++) out[i] = 0;
  int remain = need, loops = 0;
  while (remain > 0 && loops <= nDev()) {
    loops++;
    int sum = 0;
    for (int i = 0; i < nDev(); i++) if (active[i]) sum += weight[i];
    if (sum <= 0) break;
    bool capped = false;
    for (int i = 0; i < nDev(); i++) {
      if (!active[i]) continue;
      int r = remain * weight[i] / sum;
      if (r >= g_eff[i].maxInputPower) { out[i] = g_eff[i].maxInputPower; remain -= g_eff[i].maxInputPower; active[i] = false; capped = true; }
    }
    if (!capped) {
      for (int i = 0; i < nDev(); i++) if (active[i]) out[i] = remain * weight[i] / sum;
      remain = 0;
    }
  }
  for (int i = 0; i < nDev(); i++) {
    int t = out[i];
    if (t < g_reverseStopPower) t = 0;
    out[i] = (t > 0) ? -t : 0;
  }
}

static void distributeDischarge(int power, const bool bypass[], int out[]) {
  int weight[MAX_RDEV];
  bool active[MAX_RDEV];
  for (int i = 0; i < MAX_RDEV; i++) { weight[i] = 0; active[i] = false; }
  computeDischargeWeights(weight, active, bypass);
  int prev = g_modeDis.active;
  bool spreadFlag = (prev >= 0 && prev < nDev() && power > g_eff[prev].maxOutput);
  g_modeDis.spread = updateMode(g_modeDis, power, g_disBelow, g_disAbove, spreadFlag);
  if (!g_modeDis.spread) {
    int idx = pickStickyDevice(weight, active, g_modeDis);
    for (int i = 0; i < nDev(); i++) out[i] = 0;
    if (idx == -1) return;
    int a = power;
    if (a > g_eff[idx].maxOutput) a = g_eff[idx].maxOutput;
    if (a < g_dischargeStopPower) a = 0;
    out[idx] = a;
    return;
  }
  waterFillDischarge(power, weight, active, out);
}

static void distributeCharge(int power, int out[]) {
  int weight[MAX_RDEV];
  bool active[MAX_RDEV];
  for (int i = 0; i < MAX_RDEV; i++) { weight[i] = 0; active[i] = false; }
  evaluateChargeCapacity(weight, active);
  int need = -power;
  int prev = g_modeChg.active;
  bool spreadFlag = (prev >= 0 && prev < nDev() && need > g_eff[prev].maxInputPower);
  g_modeChg.spread = updateMode(g_modeChg, need, g_chgBelow, g_chgAbove, spreadFlag);
  if (!g_modeChg.spread) {
    int idx = pickStickyDevice(weight, active, g_modeChg);
    for (int i = 0; i < nDev(); i++) out[i] = 0;
    if (idx == -1) return;
    int a = need;
    if (a > g_eff[idx].maxInputPower) a = g_eff[idx].maxInputPower;
    if (a < g_reverseStopPower) a = 0;
    out[idx] = (a > 0) ? -a : 0;
    return;
  }
  waterFillCharge(power, weight, active, out);
}

static void applyBypassExcessCorrection(int h[]) {
  int excess = 0;
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    if (!g_eff[i].participates) continue;
    if (st.available && st.socLimit == 1) {
      int n = (int)lroundf(st.zenPower) - h[i];
      if (n > 0) excess += n;
    }
  }
  if (excess <= 0) return;
  int sum = 0;
  for (int i = 0; i < nDev(); i++) if (g_live[i].available && g_live[i].socLimit != 1 && h[i] > 0) sum += h[i];
  if (sum <= 0) return;
  for (int i = 0; i < nDev(); i++) {
    if (!g_live[i].available || g_live[i].socLimit == 1 || h[i] <= 0) continue;
    int a = (int)lroundf((float)excess * ((float)h[i] / (float)sum));
    h[i] -= a;
    if (h[i] < g_dischargeStopPower) h[i] = 0;
  }
  logLine("Bypass-Korrektur: " + String(excess) + " W umverteilt");
}

static void planWrite(int e, Plan& p) {
  if (e == 0) { p.acMode = 1; p.outputLimit = 0; p.inputLimit = 0; p.smartMode = 1; }
  else if (e > 0) { p.acMode = 2; p.outputLimit = e; p.inputLimit = 0; p.smartMode = 1; }
  else { p.acMode = 1; p.outputLimit = 0; p.inputLimit = -e; p.smartMode = 1; }
}
static int planSignedPower(const Plan& p) { return (p.acMode == 2) ? p.outputLimit : -p.inputLimit; }

static void enforceDirectionCooldown(Plan& p, int idx) {
  if (g_directionChangeHoldCycles <= 0) return;
  DevLive& st = g_live[idx];
  if (p.outputLimit == 0 && p.inputLimit == 0) { st.reversalHoldCount = 0; return; }
  if (st.realDirection == -1 || st.realDirection == p.acMode) { st.reversalHoldCount = 0; return; }
  st.reversalHoldCount++;
  if (st.reversalHoldCount > g_directionChangeHoldCycles) return;
  p.acMode = 1; p.outputLimit = 0; p.inputLimit = 0; p.smartMode = 1;
}

static void resolveStandbySmartMode(Plan& p, int idx) {
  DevLive& st = g_live[idx];
  bool isIdle = (p.outputLimit == 0 && p.inputLimit == 0);
  if (!isIdle || !g_standbySmartModeZero) { st.standbyHoldCount = 0; return; }
  st.standbyHoldCount++;
  if (st.standbyHoldCount >= STANDBY_HOLD_CYCLES) p.smartMode = 0;
}

// ---- Schreiben ans Geraet (wie writeDeviceProps der Node-Edition): HTTP (zenSDK) oder MQTT ----
static bool httpWriteProps(int i, const String& propsJson) {
  String sn = g_live[i].serial;
  if (!sn.length() || !g_eff[i].ip.length()) return false;
  String body = String("{\"sn\":\"") + sn + "\",\"properties\":" + propsJson + "}";
  int code = 0;
  return httpCall("http://" + g_eff[i].ip + "/properties/write", "POST", body, code);
}

// beliebige Properties schreiben (gridReverse, minSoc/socSet, ...)
static bool writePropsRaw(int i, const String& propsJson) {
  if (g_eff[i].transport == "mqtt") {
    if (!mqUp(i)) return false;
    JsonDocument pj;
    if (deserializeJson(pj, propsJson)) return false;
    JsonDocument d;
    d["properties"] = pj.as<JsonObject>();
    mqPublishCmdDoc(i, "properties/write", d);
    return true;
  }
  return httpWriteProps(i, propsJson);
}

// Plan-Schreiben (Regelung/Halten): MQTT je Geraeteart, sonst HTTP
static bool writePlan(int i, int acMode, int outLim, int inLim) {
  if (g_eff[i].transport == "mqtt") {
    Plan p; p.acMode = acMode; p.outputLimit = outLim; p.inputLimit = inLim; p.smartMode = 1;
    return mqttWriteDevice(i, p);
  }
  return httpWriteProps(i, String("{\"acMode\":") + acMode + ",\"outputLimit\":" + outLim + ",\"inputLimit\":" + inLim + ",\"smartMode\":1}");
}

static bool espDryRun() { return ESP_FORCE_DRYRUN || (g_cfg["dryRun"] | true); }

static void applyOutputs(const int targets[]) {
  bool dry = ESP_FORCE_DRYRUN || (g_cfg["dryRun"] | true);
  for (int i = 0; i < nDev(); i++) {
    RegDev& c = g_eff[i];
    DevLive& st = g_live[i];
    st.target = targets[i];
    if (!c.participates) continue;   // "Nur Anzeige": keine Plan-/Schreiblogik fuer dieses Geraet
    if (g_manualDisW[i] > 0) {
      int w = g_manualDisW[i];
      if (g_holdKey[i] != -w) {
        if (dry) {
          g_holdKey[i] = -w; st.acMode = 2; st.outputLimit = w; st.smartMode = 1; st.realDirection = 2;
          logLine(String("  ") + c.label + ": [DRYRUN] wuerde manuelles Entladen starten (" + String(w) + " W) - Regelung pausiert");
        } else if (!st.available) {
          logLine(String("  ") + c.label + ": manuelles Entladen vorgemerkt (" + String(w) + " W) - Geraet noch nicht erreichbar");
        } else if (writePlan(i, 2, w, 0)) {
          g_holdKey[i] = -w; st.acMode = 2; st.outputLimit = w; st.smartMode = 1; st.realDirection = 2;
          logLine(c.label + ": manuelles Entladen aktiv (" + String(w) + " W) - Regelung pausiert");
        } else {
          logLine(c.label + ": manuelles Entladen starten fehlgeschlagen");
        }
      }
      continue;
    }
    if (!c.dischargeAllowed && !c.reverse && c.inputLimit > 0) {
      int lim = c.inputLimit;
      if (g_holdKey[i] != lim) {
        if (dry) {
          g_holdKey[i] = lim; st.acMode = 1; st.outputLimit = -lim; st.smartMode = 1; st.realDirection = 1;
          logLine(String("  ") + c.label + ": [DRYRUN] wuerde Laden starten (" + String(lim) + " W) - Regelung pausiert");
        } else if (!st.available) {
          logLine(String("  ") + c.label + ": Laden vorgemerkt (" + String(lim) + " W) - Geraet noch nicht erreichbar");
        } else if (writePlan(i, 1, 0, lim)) {
          g_holdKey[i] = lim; st.acMode = 1; st.outputLimit = -lim; st.smartMode = 1; st.realDirection = 1;
          logLine(c.label + ": Laden aktiv (" + String(lim) + " W) - Regelung pausiert");
        } else {
          logLine(c.label + ": Laden starten fehlgeschlagen");
        }
      } else {
        logLine(String("  ") + c.label + ": manuelles Laden aktiv (" + String(lim) + " W) - Regelung pausiert");
      }
      continue;
    }
    if (g_holdKey[i] != 0) {   // Halten beendet -> Standby schreiben, danach normale Regelung
      if (dry) {
        g_holdKey[i] = 0; st.acMode = 1; st.outputLimit = 0; st.smartMode = 1;
        logLine(String("  ") + c.label + ": [DRYRUN] wuerde Laden/Entladen beenden");
      } else if (st.available) {
        if (writePlan(i, 1, 0, 0)) {
          g_holdKey[i] = 0; st.acMode = 1; st.outputLimit = 0; st.smartMode = 1;
          logLine(c.label + ": Laden/Entladen beendet");
        } else {
          logLine(c.label + ": Beenden fehlgeschlagen - naechster Versuch im naechsten Zyklus");
          continue;
        }
      }
    }
    Plan p;
    planWrite(targets[i], p);
    enforceDirectionCooldown(p, i);
    resolveStandbySmartMode(p, i);
    int signedPow = planSignedPower(p);
    String line = String("  ") + c.label
      + ": SOC " + (st.available ? (String(st.soc) + "%") : String("n/a"))
      + " | socL " + String(st.socLimit) + " | gridR " + (st.gridReverse < 0 ? String("n/a") : String(st.gridReverse))
      + " | Ist " + String((int)lroundf(st.zenPower)) + " W | Soll " + String(targets[i]) + " W"
      + " | acMode " + String(p.acMode) + " (" + (p.acMode == 2 ? "Export" : "Import/Idle") + ")"
      + (p.outputLimit == 0 && p.inputLimit == 0 ? " [Cooldown haelt Standby]" : "");
    if (!st.available) { logLine(line); continue; }
    bool needWrite = !(st.outputLimit != -1 && abs(signedPow - st.outputLimit) < g_hysteresis && st.acMode == p.acMode && st.smartMode == p.smartMode);
    if (!needWrite) { logLine(line); continue; }
    if (dry) {
      st.realDirection = p.acMode;
      st.acMode = p.acMode;
      st.outputLimit = signedPow;
      st.smartMode = p.smartMode;
      logLine(line + " [DRYRUN - wird nicht geschrieben]");
      logLine(String("  ") + c.label + ": [DRYRUN] wuerde schreiben: " + String(signedPow) + " W " + (signedPow >= 0 ? "(Export)" : "(Laden vom Netz)"));
      continue;
    }
    if (c.transport == "mqtt") {
      if (mqttWriteDevice(i, p)) {
        st.realDirection = p.acMode;
        st.acMode = p.acMode;
        st.outputLimit = signedPow;
        st.smartMode = p.smartMode;
        dqCmd(i);
        logLine(line + " -> gesetzt (MQTT)");
      } else {
        logLine(line + " -> MQTT-Write fehlgeschlagen");
      }
      continue;
    }
    // HTTP (zenSDK): acMode/outputLimit/inputLimit/smartMode wie die Node-Edition
    if (writePlan(i, p.acMode, p.outputLimit, p.inputLimit)) {
      st.realDirection = p.acMode;
      st.acMode = p.acMode;
      st.outputLimit = signedPow;
      st.smartMode = p.smartMode;
      dqCmd(i);
      logLine(line + " -> gesetzt");
    } else {
      logLine(line + " -> Schreiben fehlgeschlagen");
    }
  }
}

// minSoc/maxSoc ans Geraet schreiben (minSoc*10, socSet*10) - einmal je Aenderung, wie syncSocLimits der Node-Edition
static void syncSocLimits() {
  bool dry = espDryRun();
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    RegDev& c = g_eff[i];
    if (!st.available || st.batteryless || !c.participates) continue;
    String key = String(c.minSoc) + ":" + String(c.maxSoc);
    if (g_socSyncKey[i] == key) continue;
    if (dry) {
      g_socSyncKey[i] = key;
      logLine(String("  ") + c.label + ": [DRYRUN] wuerde SOC-Grenzen setzen (minSoc " + String(c.minSoc) + " %, socSet " + String(c.maxSoc) + " %)");
      continue;
    }
    if (writePropsRaw(i, String("{\"minSoc\":") + (c.minSoc * 10) + ",\"socSet\":" + (c.maxSoc * 10) + "}")) {
      g_socSyncKey[i] = key;
      logLine(c.label + ": SOC-Grenzen gesetzt (minSoc " + String(c.minSoc) + " %, socSet " + String(c.maxSoc) + " %)");
    } else {
      logLine(c.label + ": SOC-Grenzen setzen fehlgeschlagen");
    }
  }
}

static bool allDevicesAtChargeLimit() {
  bool any = false;
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    if (!st.available) return false;
    any = true;
    if (st.socLimit != 1) return false;
  }
  return any;
}

static bool anyDeviceClearlyBelowMax() {
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    if (st.available && st.soc < g_eff[i].maxSoc - g_chargeResetMargin) return true;
  }
  return false;
}

static void setGridReverseDevice(int i, int val) {
  DevLive& st = g_live[i];
  if (st.gridReverse == val) return;
  if (!g_eff[i].participates || !st.available) return;   // "Nur Anzeige": nichts automatisch ans Geraet schreiben
  if (espDryRun()) {
    logLine(String("  ") + g_eff[i].label + ": [DRYRUN] wuerde gridReverse=" + String(val) + " schreiben");
    return;
  }
  if (writePropsRaw(i, String("{\"gridReverse\":") + val + "}")) {
    st.gridReverse = val;
    logLine(String("  ") + g_eff[i].label + ": gridReverse=" + String(val) + " gesetzt");
  } else {
    logLine(String("  ") + g_eff[i].label + ": gridReverse=" + String(val) + " fehlgeschlagen");
  }
}

static void setGridReverseAll(int val) {
  for (int i = 0; i < nDev(); i++) setGridReverseDevice(i, val);
}

static void updateGridReverseLock() {
  if (!g_gridRevDynamic) return;
  if (!g_allMaxedLogged) {
    if (allDevicesAtChargeLimit()) { g_allMaxedLogged = true; setGridReverseAll(2); }
  } else {
    if (anyDeviceClearlyBelowMax()) { g_allMaxedLogged = false; setGridReverseAll(1); }
  }
}

static void calculate() {
  int sumZen = 0, sumRev = 0, availCount = 0;
  bool anyDischargingNow = false;
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    RegDev& c = g_eff[i];
    if (!st.available) continue;
    bool dup = false;
    for (int j = 0; j < i; j++) if (g_eff[j].ip == c.ip && g_live[j].available) dup = true;
    // "Nur Anzeige": wird nicht geregelt, ihre Leistung gehoert nicht in die Ist-Summe (sonst wird z. B. ein Insel-Hub doppelt gezaehlt)
    if (!dup && c.participates) {
      sumZen += (int)lroundf(st.zenPower);
      if (c.reverse && st.socLimit != 1) sumRev += (int)lroundf(st.zenPower);
      if (st.socLimit != 1 && st.zenPower > g_dischargeStopPower) anyDischargingNow = true;
    }
    availCount++;
  }
  if (availCount == 0) {
    logLine("Kein Geraet erreichbar - Zyklus uebersprungen");
    return;
  }

  updateGridReverseLock();

  int l = (int)lroundf((float)(g_gridPower - g_setpoint + sumZen));
  if (!g_smOutInit) { g_smOut = l; g_smOutInit = true; }
  else {
    float dO = (float)(l - g_smOut);
    bool fastO = g_jumpBothWays ? (fabsf(dO) > JUMP_THRESHOLD) : (dO < -(float)JUMP_THRESHOLD);
    float f = fastO ? g_jumpFactor : g_dampingFactor;
    g_smOut += f * (l - g_smOut);
  }
  if (g_smOut < 0) g_smOut = 0;
  int o = (int)lroundf(g_smOut);
  bool fixed = (g_fixedCurrent > 0);
  if (fixed) o = g_fixedCurrent;

  int u = (int)lroundf((float)(g_gridPower - g_setpoint + sumRev));
  if (!g_smChInit) { g_smCh = u; g_smChInit = true; }
  else {
    float dU = (float)(u - g_smCh);
    bool fastU = g_jumpBothWays ? (fabsf(dU) > JUMP_THRESHOLD) : (dU < -(float)JUMP_THRESHOLD);
    float f = fastU ? g_jumpFactor : g_dampingFactor;
    g_smCh += f * (u - g_smCh);
  }
  int d = (int)lroundf(g_smCh);

  bool anyReverse = false;
  for (int i = 0; i < nDev(); i++) if (g_eff[i].reverse && g_eff[i].participates) anyReverse = true;

  int g[MAX_RDEV], h[MAX_RDEV], C[MAX_RDEV];
  bool bypass[MAX_RDEV];
  for (int i = 0; i < MAX_RDEV; i++) { g[i] = 0; h[i] = 0; C[i] = 0; bypass[i] = false; }
  if (anyReverse) {
    bool e = (sumRev < 0);
    if (d < 0 && (e || ((!anyDischargingNow || fixed) && d <= -g_reverseStartupPower))) {
      distributeCharge(d, g);
      for (int i = 0; i < nDev(); i++) if (g[i] != 0) bypass[i] = true;
    }
  }
  bool m = (sumZen > 0);
  if (o >= 0 && (m || o >= g_dischargeStartupPower)) distributeDischarge(o, bypass, h);
  else for (int i = 0; i < MAX_RDEV; i++) h[i] = 0;
  applyBypassExcessCorrection(h);
  for (int i = 0; i < nDev(); i++) C[i] = (g[i] != 0) ? g[i] : h[i];

  logLine("Netzsaldo: " + String(g_gridPower) + " W | Ist-Summe: " + String(sumZen) + " W | Regelsignal: " + String(o)
          + (fixed ? " W [FIX]" : " W") + " | Ladekorrektur: " + String(d - o) + " W");

  if (g_idleSkipEnabled && !dashWatching()) {
    bool within = true;
    for (int i = 0; i < nDev(); i++) {
      DevLive& st = g_live[i];
      if (!st.available) continue;
      if (st.outputLimit == -1 || st.acMode == -1) { within = false; break; }
      int want = (C[i] > 0) ? 2 : 1;
      if (want != st.acMode) { within = false; break; }
      if (abs(C[i] - st.outputLimit) >= g_hysteresis) { within = false; break; }
    }
    if (g_idleSkipActiveThisCycle) {
      if (!within) { g_idleSkipRemaining = 0; g_idleUnchangedCount = 0; }
    } else {
      if (within) {
        g_idleUnchangedCount++;
        if (g_idleUnchangedCount >= g_idleUnchangedNeed) { g_idleSkipRemaining = IDLE_SKIP_CYCLES; g_idleUnchangedCount = 0; logLine("Sparmodus an: " + String(IDLE_SKIP_CYCLES) + " Zyklen ohne Geraete-Poll"); }
      } else g_idleUnchangedCount = 0;
    }
  }
  applyOutputs(C);
}

// ---------------------------------------------------------------- Manuelle Steuerung (/api/device/control, /api/device/manual)
static void saveCfgFile() {
  File f = LittleFS.open("/config.json", "w");
  if (f) { serializeJsonPretty(g_cfg, f); f.close(); }
}

static void sendControlResult(int idx) {
  JsonDocument d;
  d["ok"] = true;
  JsonObject c = d["control"].to<JsonObject>();
  JsonObject dv = g_cfg["devices"][idx];
  bool da = dv["dischargeAllowed"] | true;
  bool rv = dv["reverse"] | true;
  int il = dv["inputLimit"] | 0;
  c["dischargeAllowed"] = da;
  c["reverse"] = rv;
  c["inputLimit"] = il;
  c["manualActive"] = (!da && !rv && il > 0);
  c["manualDischargeW"] = (idx >= 0 && idx < MAX_RDEV) ? g_manualDisW[idx] : 0;
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_device_control() {
  addCors();
  String body = g_server->arg("plain");
  JsonDocument in;
  if (deserializeJson(in, body)) { sendJson(400, "{\"ok\":false,\"error\":\"JSON unlesbar\"}"); return; }
  int idx = in["index"] | -1;
  JsonArray devs = g_cfg["devices"].as<JsonArray>();
  if (idx < 0 || idx >= (int)devs.size()) { sendJson(400, "{\"ok\":false,\"error\":\"Gerät nicht gefunden\"}"); return; }
  JsonObject dv = devs[idx];
  if (in["dischargeAllowed"].is<bool>()) dv["dischargeAllowed"] = in["dischargeAllowed"].as<bool>();
  if (in["reverse"].is<bool>()) dv["reverse"] = in["reverse"].as<bool>();
  if (!in["inputLimit"].isNull()) {
    int lim = in["inputLimit"] | 0;
    int maxIn = dv["maxInputPower"] | 2400;
    if (lim < 0) lim = 0;
    if (lim > maxIn) lim = maxIn;
    dv["inputLimit"] = lim;
  }
  if (!in["minSoc"].isNull()) {
    int ms = in["minSoc"] | 10;
    int mx = dv["maxSoc"] | 100;
    int hi = mx - 5; if (hi > 80) hi = 80;
    if (ms < 5) ms = 5;
    if (ms > hi) ms = hi;
    dv["minSoc"] = ms;
    // von Hand eingestellt: direkt ans Geraet (auch bei "Nur Anzeige"), wie in der Node-Edition
    if (!espDryRun() && idx < MAX_RDEV && g_live[idx].available) {
      if (writePropsRaw(idx, String("{\"minSoc\":") + (ms * 10) + "}")) logLine(String(dv["label"] | "Geraet") + ": minSoc " + String(ms) + " % gesetzt");
      else logLine(String(dv["label"] | "Geraet") + ": minSoc setzen fehlgeschlagen");
    }
  }
  saveCfgFile();
  loadRegConfig();
  buildSnapshot();
  sendControlResult(idx);
}

static void h_device_manual() {
  addCors();
  String body = g_server->arg("plain");
  JsonDocument in;
  if (deserializeJson(in, body)) { sendJson(400, "{\"ok\":false,\"error\":\"JSON unlesbar\"}"); return; }
  int idx = in["index"] | -1;
  JsonArray devs = g_cfg["devices"].as<JsonArray>();
  if (idx < 0 || idx >= (int)devs.size()) { sendJson(400, "{\"ok\":false,\"error\":\"Gerät nicht gefunden\"}"); return; }
  JsonObject dv = devs[idx];
  String action = in["action"] | "";
  // Schutzmassnahmen gehen vor manuellem Laden/Entladen
  if (idx < MAX_RDEV && (action == "start" || action == "discharge")) {
    const char* why = nullptr;
    if (g_cold[idx].active) why = "Kälte-Weckruf läuft";
    else if (g_calib[idx].active) why = "Kalibrierung läuft";
    else if (action == "discharge" && g_live[idx].cellProtected) why = "Zellspannungs-Schutz ist aktiv";
    if (why) { sendJson(409, String("{\"ok\":false,\"error\":\"") + why + "\"}"); return; }
  }
  if (action == "start") {
    int w = in["inputLimit"] | 0;
    int maxIn = dv["maxInputPower"] | 2400;
    if (w < 50 || w > maxIn) { sendJson(400, "{\"ok\":false,\"error\":\"Ladeleistung 50..maxInputPower W\"}"); return; }
    dv["dischargeAllowed"] = false;
    dv["reverse"] = false;
    dv["inputLimit"] = w;
  } else if (action == "stop") {
    dv["inputLimit"] = 0;
    dv["dischargeAllowed"] = true;
    dv["reverse"] = true;
  } else if (action == "discharge") {
    int w = in["dischargeW"] | 0;
    int maxOut = dv["maxOutput"] | 2400;
    if (w < 50 || w > maxOut) { sendJson(400, "{\"ok\":false,\"error\":\"Entladeleistung 50..maxOutput W\"}"); return; }
    if (idx < MAX_RDEV) g_manualDisW[idx] = w;
  } else if (action == "discharge-stop") {
    if (idx < MAX_RDEV) g_manualDisW[idx] = 0;
  } else {
    sendJson(400, "{\"ok\":false,\"error\":\"action start|stop|discharge|discharge-stop erwartet\"}");
    return;
  }
  saveCfgFile();
  loadRegConfig();
  buildSnapshot();
  sendControlResult(idx);
}

// ---------------------------------------------------------------- Benachrichtigungen
static String jsonEscapeSimple(const String& in) {
  String out;
  for (size_t i = 0; i < in.length(); i++) {
    char c = in[i];
    if (c == '"' || c == '\\') { out += '\\'; out += c; }
    else if (c == '\n') out += "\\n";
    else if (c == '\r') out += "\\r";
    else if (c == '\t') out += "\\t";
    else out += c;
  }
  return out;
}

static String urlEncodeAll(const String& in) {
  static const char* hex = "0123456789ABCDEF";
  String out;
  for (size_t i = 0; i < in.length(); i++) {
    uint8_t c = (uint8_t)in[i];
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') out += (char)c;
    else { out += '%'; out += hex[c >> 4]; out += hex[c & 15]; }
  }
  return out;
}

static bool httpCall(const String& url, const char* method, const String& body, int& code) {
  HTTPClient http;
  bool https = url.startsWith("https://");
  WiFiClientSecure sc;
  WiFiClient pc;
  bool begun = false;
  if (https) { sc.setInsecure(); begun = http.begin(sc, url); }
  else begun = http.begin(pc, url);
  code = -1;
  if (!begun) return false;
  http.setTimeout(6000);
  http.addHeader("Content-Type", "application/json");
  code = (strcmp(method, "POST") == 0) ? http.POST(body) : http.GET();
  http.end();
  return code > 0 && code < 400;
}

static bool notifyConfigured() {
  JsonObject n = g_cfg["notify"].as<JsonObject>();
  if (!n) return false;
  String sp = n["signal"]["phone"] | "", sa = n["signal"]["apikey"] | "";
  String wp = n["whatsapp"]["phone"] | "", wa = n["whatsapp"]["apikey"] | "";
  String wh = n["webhook"]["url"] | "";
  return (sp.length() && sa.length()) || (wp.length() && wa.length()) || wh.length();
}

static void notifyMsg(const String& m) {
  logLine("Meldung: " + m);
  if (!notifyConfigured()) return;
  if (g_notifyN >= 8) {
    for (int i = 1; i < 8; i++) g_notifyQ[i - 1] = g_notifyQ[i];
    g_notifyN = 7;
  }
  g_notifyQ[g_notifyN++] = m;
}

static void notifyPump() {
  if (g_notifyN == 0 || !notifyConfigured()) return;
  unsigned long since = millis() - g_lastRun;
  if (since < 300 || since + 2500 >= (unsigned long)g_intervalCfg) return;
  String m = g_notifyQ[0];
  for (int i = 1; i < g_notifyN; i++) g_notifyQ[i - 1] = g_notifyQ[i];
  g_notifyN--;
  JsonObject n = g_cfg["notify"].as<JsonObject>();
  String enc = urlEncodeAll(m);
  int code = 0;
  String sp = n["signal"]["phone"] | "", sa = n["signal"]["apikey"] | "";
  if (sp.length() && sa.length()) {
    String url = "https://api.callmebot.com/signal/send.php?phone=" + urlEncodeAll(sp) + "&apikey=" + urlEncodeAll(sa) + "&text=" + enc;
    if (!httpCall(url, "GET", "", code)) logLine("Notify Signal: HTTP " + String(code));
  }
  String wp = n["whatsapp"]["phone"] | "", wa = n["whatsapp"]["apikey"] | "";
  if (wp.length() && wa.length()) {
    String url = "https://api.callmebot.com/whatsapp.php?phone=" + urlEncodeAll(wp) + "&text=" + enc + "&apikey=" + urlEncodeAll(wa);
    if (!httpCall(url, "GET", "", code)) logLine("Notify WhatsApp: HTTP " + String(code));
  }
  String wh = n["webhook"]["url"] | "";
  if (wh.length()) {
    String body = "{\"message\":\"" + jsonEscapeSimple(m) + "\"}";
    if (!httpCall(wh, "POST", body, code)) logLine("Notify Webhook: HTTP " + String(code));
  }
}

// ---------------------------------------------------------------- Watchdog + State-Datei
static void saveStateJson() {
  JsonDocument d;
  JsonObject lf = d["lastFull"].to<JsonObject>();
  for (int i = 0; i < nDev(); i++) if (g_lastFull[i].length() && g_rd[i].id.length()) lf[g_rd[i].id] = g_lastFull[i];
  d["dailyDate"] = g_dailyDate;
  d["minSocApplied"] = g_minSocApplied;
  File f = LittleFS.open("/state.json", "w");
  if (f) { serializeJson(d, f); f.close(); }
}

static void loadStateJson() {
  File f = LittleFS.open("/state.json", "r");
  if (!f) return;
  JsonDocument d;
  if (deserializeJson(d, f)) { f.close(); return; }
  f.close();
  JsonObject lf = d["lastFull"].as<JsonObject>();
  if (lf) {
    for (int i = 0; i < nDev(); i++) {
      if (g_rd[i].id.length() && lf[g_rd[i].id].is<const char*>()) g_lastFull[i] = lf[g_rd[i].id].as<const char*>();
    }
  }
  g_dailyDate = d["dailyDate"] | "";
  g_minSocApplied = d["minSocApplied"] | "";
}

static void watchdogCheck(time_t now) {
  JsonObject w = g_cfg["watchdog"].as<JsonObject>();
  int need = w ? cfgInt(w["offlineCycles"], 3) : 3;
  if (need < 1) need = 1;
  float minVW = w ? cfgFloat(w["packMinVolt"], 2.9f) : 2.9f;
  float minVR = w ? cfgFloat(w["packResetVolt"], 3.1f) : 3.1f;
  String today = dateKey(now);
  for (int i = 0; i < nDev(); i++) {
    DevLive& st = g_live[i];
    String lb = g_rd[i].label;
    if (!st.available) {
      g_wdFail[i]++;
      if (g_wdFail[i] == need && !g_wdSent[i]) {
        g_wdSent[i] = true;
        dqEvent(2);
        notifyMsg("🔌 " + lb + " ist nicht erreichbar (" + String(g_wdFail[i]) + " Zyklen)");
      }
    } else {
      if (g_wdFail[i] >= need && g_wdSent[i]) notifyMsg("✅ " + lb + " ist wieder erreichbar.");
      g_wdFail[i] = 0;
      g_wdSent[i] = false;
    }
    if (st.available && st.packMinVolt > 0) {
      if (st.packMinVolt < minVW && !g_packLow[i]) {
        g_packLow[i] = true;
        dqEvent(2);
        notifyMsg("🔋 " + lb + ": Zellspannung nur " + String(st.packMinVolt, 2) + " V");
      } else if (st.packMinVolt > minVR && g_packLow[i]) g_packLow[i] = false;
    }
    if (st.available && st.soc >= 100) {
      if (g_lastFull[i] != today) {
        g_lastFull[i] = today;
        saveStateJson();
        logLine(lb + ": lastFull " + today);
      }
    }
  }
  bool ds = w && (w["dailySummary"] | false);
  if (ds) {
    int hm = sParseHm(w["dailySummaryTime"] | "08:00");
    struct tm tmv;
    localtime_r(&now, &tmv);
    int nowMin = tmv.tm_hour * 60 + tmv.tm_min;
    if (hm >= 0 && nowMin >= hm && g_dailyDate != today) {
      g_dailyDate = today;
      saveStateJson();
      DayStat* d = findDay(today);
      if (d) {
        String msg = String("☀️ Tagesübersicht · ") + today + "\n\n";
        msg += "Solar " + String(d->sumPv / 3600000.0, 2) + " kWh\n";
        msg += "Haus " + String(d->sumHome / 3600000.0, 2) + " kWh\n";
        msg += "geladen " + String(d->sumChg / 3600000.0, 2) + " kWh\n";
        msg += "entladen " + String(d->sumDis / 3600000.0, 2) + " kWh\n";
        msg += "Netz " + String(d->sumGi / 3600000.0, 2) + " kWh Bezug\n";
        msg += "Einspeisung " + String(d->sumGe / 3600000.0, 2) + " kWh";
        notifyMsg(msg);
      }
    }
  }
}

// ---------------------------------------------------------------- Kälte-Weckruf (dryRun)
static bool sInArray(JsonArray arr, const String& id) {
  if (!arr) return false;
  for (JsonVariant v : arr) if (String(v.as<const char*>() ? v.as<const char*>() : "") == id) return true;
  return false;
}

static void tickCold(time_t now) {
  JsonObject ck = g_cfg["coldKick"].as<JsonObject>();
  bool en = ck && (ck["enabled"] | false);
  JsonArray onList = ck ? ck["devices"].as<JsonArray>() : JsonArray();
  int inLimit = ck ? cfgInt(ck["inputLimit"], 50) : 50;
  int maxH = ck ? cfgInt(ck["maxHours"], 4) : 4;
  int sunOff = ck ? cfgInt(ck["sunOffset"], 60) : 60;
  struct tm tmv;
  localtime_r(&now, &tmv);
  int minute = tmv.tm_hour * 60 + tmv.tm_min;
  bool dry = ESP_FORCE_DRYRUN || (g_cfg["dryRun"] | true);

  for (int i = 0; i < nDev(); i++) {
    if (!g_cold[i].active) continue;
    String lb = g_rd[i].label;
    const char* why = nullptr;
    DevLive& st = g_live[i];
    if (!en || !sInArray(onList, g_rd[i].id)) why = "ausgeschaltet";
    else if ((long)(now - (time_t)g_cold[i].since) > (long)maxH * 3600L) why = "Timeout";
    else if (st.available && (st.socLimit == 1 || st.soc >= 100)) why = "Akku voll";
    else if (st.available && st.isError == 0 && st.heatState == 0) {
      if (g_cold[i].clearSince == 0) g_cold[i].clearSince = (uint32_t)now;
      else if ((long)(now - (time_t)g_cold[i].clearSince) >= 120) why = "beendet";
    } else g_cold[i].clearSince = 0;
    if (why) {
      g_cold[i].active = false;
      g_coldEnd[i] = (uint32_t)now;
      logLine(lb + ": Kaelte-Weckruf beendet (" + String(why) + ")");
    }
  }
  if (!en) return;
  int rise = 0, set = 0;
  bool hasSun = sSunTimes(now, rise, set);
  int from = (hasSun ? rise : 480) + sunOff;
  int to = hasSun ? set : 1080;
  String today = dateKey(now);
  for (int i = 0; i < nDev(); i++) {
    if (!sInArray(onList, g_rd[i].id) || g_cold[i].active || g_calib[i].active) continue;
    DevLive& st = g_live[i];
    if (!st.available || st.isError != 1) continue;
    if (isnan(st.packTempLow) || st.packTempLow >= 10.0f) continue;
    if (st.socLimit == 1 || st.soc >= 100) continue;
    if (g_coldDay[i] != today) { g_coldDay[i] = today; g_coldN[i] = 0; g_coldBlock[i] = false; }
    if (g_coldBlock[i] || g_coldN[i] >= 2) continue;
    if (g_coldEnd[i] && (long)(now - (time_t)g_coldEnd[i]) < 30L * 60L) continue;
    if (minute < from || minute >= to) continue;
    int limit = inLimit;
    if (limit < 50) limit = 50;
    if (limit > g_rd[i].maxInputPower) limit = g_rd[i].maxInputPower;
    g_cold[i].active = true;
    g_cold[i].since = (uint32_t)now;
    g_cold[i].limit = limit;
    g_cold[i].clearSince = 0;
    g_coldN[i]++;
    logLine(g_rd[i].label + (dry ? ": [DRYRUN] wuerde Kaelte-Weckruf starten (" : ": Kaelte-Weckruf gestartet (") + String(limit) + " W)");
  }
}

// ---------------------------------------------------------------- Kalibrierung (dryRun)
static bool dayDue(const String& lastFull, time_t now, int days) {
  if (lastFull.length() == 0) return true;
  int y = 0, m = 0, d = 0;
  if (sscanf(lastFull.c_str(), "%d-%d-%d", &y, &m, &d) != 3) return true;
  struct tm t = {0};
  t.tm_year = y - 1900; t.tm_mon = m - 1; t.tm_mday = d; t.tm_hour = 0; t.tm_min = 0; t.tm_sec = 0; t.tm_isdst = -1;
  time_t lf = mktime(&t);
  return (long)((now - lf) / 86400L) >= days;
}

static void tickCalib(time_t now) {
  JsonObject cb = g_cfg["calib"].as<JsonObject>();
  bool en = cb && (cb["enabled"] | false);
  struct tm tmv;
  localtime_r(&now, &tmv);
  int minute = tmv.tm_hour * 60 + tmv.tm_min;
  String today = dateKey(now);
  bool dry = ESP_FORCE_DRYRUN || (g_cfg["dryRun"] | true);

  for (int i = 0; i < nDev(); i++) {
    if (!g_calib[i].active) continue;
    String lb = g_rd[i].label;
    const char* why = nullptr;
    DevLive& st = g_live[i];
    if (!en) why = "aus";
    else if (st.available && (st.socLimit == 1 || st.soc >= 100)) why = "voll";
    else if ((long)(now - (time_t)g_calib[i].since) > 12L * 3600L) why = "Timeout 12 h";
    if (why) {
      g_calib[i].active = false;
      logLine(lb + ": Kalibrierung beendet (" + String(why) + ")");
    }
  }
  if (!en) return;
  bool serial = cb["serial"] | false;
  bool useSun = cb["sun"] | false;
  int startMin = sParseHm(cb["start"] | "01:00");
  if (startMin < 0) startMin = 60;
  if (useSun) {
    int rise = 0, set = 0;
    startMin = sSunTimes(now, rise, set) ? set : 1080;
  }
  if (minute < startMin) return;

  JsonArray list = cb["devices"].as<JsonArray>();
  if (!list) return;
  for (JsonObject cd : list) {
    if (!(cd["on"] | false)) continue;
    String id = cd["id"] | "";
    int idx = -1;
    for (int i = 0; i < nDev(); i++) if (g_rd[i].id == id) { idx = i; break; }
    if (idx < 0 || g_calib[idx].active || g_calibTried[idx] == today) continue;
    bool anyActive = false;
    for (int j = 0; j < nDev(); j++) if (g_calib[j].active) anyActive = true;
    if (serial && anyActive) break;
    int days = cfgInt(cd["days"], 14);
    if (!dayDue(g_lastFull[idx], now, days)) continue;
    DevLive& st = g_live[idx];
    if (!st.available) continue;
    if (st.socLimit == 1 || st.soc >= 100) { g_calibTried[idx] = today; continue; }
    g_calibTried[idx] = today;
    int limit = g_rd[idx].maxInputPower;
    g_calib[idx].active = true;
    g_calib[idx].since = (uint32_t)now;
    g_calib[idx].limit = limit;
    logLine(g_rd[idx].label + (dry ? ": [DRYRUN] wuerde Kalibrierung starten (inputLimit " : ": Kalibrierung gestartet (inputLimit ") + String(limit) + " W bis 100 %)");
  }
}

// ---------------------------------------------------------------- Netzwerkscan (/api/devices/scan)
static void h_scan() {
  addCors();
  if (g_server->method() == HTTP_OPTIONS) { g_server->send(204); return; }
  JsonDocument out;
  out["ok"] = true;
  JsonArray arr = out["devices"].to<JsonArray>();
  IPAddress ip = WiFi.localIP();
  int a = ip[0], b = ip[1], c = ip[2];
  logLine("Netzwerkscan startet ...");
  for (int h = 1; h < 255; h++) {
    if (h == ip[3]) continue;
    IPAddress t(a, b, c, h);
    WiFiClient probe;
    if (!probe.connect(t, 80, 150)) { probe.stop(); continue; }
    probe.stop();
    HTTPClient http;
    if (!http.begin(t.toString(), 80, "/properties/report")) continue;
    http.setTimeout(500);
    int code = http.GET();
    if (code == 200) {
      String body = http.getString();
      http.end();
      JsonDocument d;
      if (!deserializeJson(d, body)) {
        JsonObject p = d["properties"].is<JsonObject>() ? d["properties"].as<JsonObject>() : d.as<JsonObject>();
        if (p["electricLevel"].is<int>() || p["electricLevel"].is<float>()) {
          JsonObject o = arr.add<JsonObject>();
          o["ip"] = t.toString();
          String sn = d["sn"] | (p["sn"] | "");
          String prod = d["product"] | (p["product"] | "");
          o["sn"] = sn;
          o["product"] = prod;
          if (prod.length()) o["model"] = prod; else o["model"] = "SolarFlow";
          o["soc"] = jnum(p["electricLevel"], 0);
          o["maxOutput"] = 2400;
          o["maxInputPower"] = 2400;
        }
      }
    } else http.end();
    if (arr.size() >= 12) break;
  }
  logLine("Netzwerkscan fertig: " + String(arr.size()) + " Geraet(e)");
  String s;
  serializeJson(out, s);
  sendJson(200, s);
}

// ---------------------------------------------------------------- Wetter + PV-Prognose

static String wxEffect(int c) {
  if (c == 0) return "clear";
  if (c == 1 || c == 2) return "partly";
  if (c == 3) return "cloudy";
  if (c == 45 || c == 48) return "fog";
  if (c >= 51 && c <= 67) return "rain";
  if (c >= 71 && c <= 77) return "snow";
  if (c >= 80 && c <= 82) return "rain";
  if (c >= 85 && c <= 86) return "snow";
  if (c >= 95) return "storm";
  return "cloudy";
}
static String wxLabel(int c) {
  if (c == 0) return "Klar";
  if (c == 1) return "Überwiegend klar";
  if (c == 2) return "Teilweise bewölkt";
  if (c == 3) return "Bedeckt";
  if (c == 45 || c == 48) return "Nebel";
  if (c == 51 || c == 53 || c == 55) return "Nieselregen";
  if (c == 56 || c == 57) return "Gefrierender Niesel";
  if (c == 61) return "Leichter Regen";
  if (c == 63) return "Regen";
  if (c == 65) return "Starker Regen";
  if (c == 66 || c == 67) return "Gefrierender Regen";
  if (c == 71 || c == 73 || c == 75 || c == 77) return "Schnee";
  if (c == 80) return "Leichte Regenschauer";
  if (c == 81 || c == 82) return "Regenschauer";
  if (c == 85 || c == 86) return "Schneeschauer";
  if (c == 95) return "Gewitter";
  if (c == 96 || c == 99) return "Gewitter mit Hagel";
  return "Bewölkt";
}

// GET mit Statuscode, optionalem Bearer-Token und Fehlertext (Antwortkoerper bei Nicht-200, gekuerzt)
static int httpsGetEx(const String& url, String& out, uint16_t timeoutMs, const char* bearer, String* errText) {
  HTTPClient http;
  WiFiClientSecure sc;
  sc.setInsecure();
  if (!http.begin(sc, url)) return -1;
  http.setTimeout(timeoutMs);
  http.addHeader("Accept", "application/json");
  if (bearer && bearer[0]) http.addHeader("Authorization", String("Bearer ") + bearer);
  int code = http.GET();
  if (code == 200) {
    out = http.getString();
  } else if (code > 0 && errText) {
    String b = http.getString();
    JsonDocument d;
    String m;
    if (!deserializeJson(d, b)) {
      m = d["message"]["text"] | (d["result"].is<const char*>() ? (const char*)d["result"] : (d["response_status"]["message"] | ""));
    }
    if (!m.length()) m = b;
    m.replace("\r", " "); m.replace("\n", " "); m.trim();
    if (m.length() > 140) m = m.substring(0, 137) + "...";
    *errText = m;
  }
  http.end();
  return code;
}

// ISO-8601-UTC ("2026-12-28T10:30:00.0000000Z") -> time_t
static time_t isoUtcToTime(const char* s) {
  int y, mo, d, h, mi, sec = 0;
  if (sscanf(s, "%d-%d-%dT%d:%d:%d", &y, &mo, &d, &h, &mi, &sec) < 5) return 0;
  y -= mo <= 2;
  long era = (y >= 0 ? y : y - 399) / 400;
  unsigned yoe = (unsigned)(y - era * 400);
  unsigned doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  long days = era * 146097L + (long)doe - 719468L;
  return (time_t)(days * 86400L + h * 3600L + mi * 60L + sec);
}

static bool httpsGetBody(const String& url, String& out, uint16_t timeoutMs = 6000) {
  HTTPClient http;
  WiFiClientSecure sc;
  sc.setInsecure();
  if (!http.begin(sc, url)) return false;
  http.setTimeout(timeoutMs);
  int code = http.GET();
  bool ok = (code == 200);
  if (ok) out = http.getString();
  http.end();
  return ok;
}

static void fetchWeatherIfDue(time_t now) {
  if (g_wxAt && (now - (time_t)g_wxAt) < 15L * 60L) return;
  if (g_wxTryAt && (now - (time_t)g_wxTryAt) < 60L) return;
  JsonObject loc = g_cfg["location"].as<JsonObject>();
  if (!loc) return;
  float lat = loc["lat"] | NAN, lon = loc["lon"] | NAN;
  if (isnan(lat) || isnan(lon)) return;
  g_wxTryAt = (uint32_t)now;
  String url = "https://api.open-meteo.com/v1/forecast?latitude=" + String(lat, 4) + "&longitude=" + String(lon, 4)
    + "&current=temperature_2m,weather_code,cloud_cover,precipitation,is_day,wind_speed_10m&timezone=auto";
  String body;
  if (!httpsGetBody(url, body)) return;
  JsonDocument d;
  if (deserializeJson(d, body)) return;
  JsonObject c = d["current"].as<JsonObject>();
  if (!c) return;
  int code = cfgInt(c["weather_code"], -1);
  if (code < 0) return;
  bool changed = (code != g_wxCode);
  g_wxCode = code;
  g_wxCloud = cfgInt(c["cloud_cover"], 0);
  g_wxPrecip = cfgFloat(c["precipitation"], 0.0f);
  g_wxIsDay = cfgInt(c["is_day"], 1);
  g_wxWind = cfgFloat(c["wind_speed_10m"], 0.0f);
  g_wxTemp = (c["temperature_2m"].is<float>() || c["temperature_2m"].is<int>()) ? c["temperature_2m"].as<float>() : NAN;
  g_wxAt = (uint32_t)now;
  if (changed) logLine("Wetter: " + wxLabel(code) + " (Code " + String(code) + ")");
}

static void fetchForecastIfDue(time_t now) {
  JsonObject fc = g_cfg["forecast"].as<JsonObject>();
  String src = fc ? (fc["source"] | "none") : String("none");
  if (src == "none" || src.length() == 0) return;
  int intervalMin = fc ? cfgInt(fc["intervalMin"], 60) : 60;
  if (intervalMin < 15) intervalMin = 15;
  if (g_fcAt && (now - (time_t)g_fcAt) < (long)intervalMin * 60L) return;
  if (src == "solcast") {
    String key = fc["solcastKey"] | "";
    String site = fc["solcastSite"] | "";
    g_fcAt = (uint32_t)now;
    if (!key.length()) { g_fcErr = "Solcast API-Key fehlt"; return; }
    if (!site.length()) { g_fcErr = "Solcast Site-ID fehlt"; return; }
    String body, et;
    String url = "https://api.solcast.com.au/rooftop_sites/" + site + "/forecasts?format=json&hours=72";
    int code = httpsGetEx(url, body, 12000, key.c_str(), &et);
    if (code != 200) {
      g_fcErr = code < 0 ? String("Solcast nicht erreichbar") : String("Solcast HTTP ") + String(code) + (et.length() ? ": " + et : "");
      return;
    }
    JsonDocument filter;
    filter["forecasts"][0]["period_end"] = true;
    filter["forecasts"][0]["pv_estimate"] = true;
    JsonDocument d;
    if (deserializeJson(d, body, DeserializationOption::Filter(filter))) { g_fcErr = "Solcast-Antwort unlesbar"; return; }
    body = "";
    String today = dateKey(now), tmw = dateKey(now + 86400);
    float tk = 0, tmk = 0;
    bool seenT = false, seenTm = false;
    long bestDist = 1L << 30;
    int nowW = -1;
    for (JsonObject f : d["forecasts"].as<JsonArray>()) {
      const char* pes = f["period_end"] | "";
      time_t pe = isoUtcToTime(pes);
      if (!pe || !f["pv_estimate"].is<float>()) continue;
      float kw = f["pv_estimate"].as<float>();
      String dk = dateKey(pe);
      if (dk == today) { tk += kw * 0.5f; seenT = true; }
      else if (dk == tmw) { tmk += kw * 0.5f; seenTm = true; }
      long dist = labs((long)(pe - now));
      if (dist < bestDist && dist <= 45 * 60) { bestDist = dist; nowW = (int)lroundf(kw * 1000.0f); }
    }
    if (seenT) g_fcToday = tk;
    if (seenTm) g_fcTom = tmk;
    g_fcNow = nowW;
    g_fcErr = "";
    return;
  }
  if (src != "forecastsolar") return;
  JsonObject loc = g_cfg["location"].as<JsonObject>();
  if (!loc) return;
  float lat = loc["lat"] | NAN, lon = loc["lon"] | NAN;
  float kwp = cfgFloat(fc["kwp"], 0);
  int tilt = cfgInt(fc["tilt"], 30), az = cfgInt(fc["azimuth"], 0);
  if (isnan(lat) || isnan(lon) || kwp <= 0) {
    g_fcErr = "Standort/kWp fehlen";
    g_fcAt = (uint32_t)now;
    return;
  }
  g_fcAt = (uint32_t)now;
  String url = "https://api.forecast.solar/estimate/" + String(lat, 4) + "/" + String(lon, 4) + "/" + String(tilt) + "/" + String(az) + "/" + String(kwp, 2);
  String body, et;
  int code = httpsGetEx(url, body, 8000, nullptr, &et);
  if (code != 200) {
    g_fcErr = code < 0 ? String("Forecast.Solar nicht erreichbar") : String("Forecast.Solar HTTP ") + String(code) + (et.length() ? ": " + et : "");
    return;
  }
  JsonDocument d;
  if (deserializeJson(d, body)) {
    g_fcErr = "Forecast.Solar-Antwort unlesbar";
    return;
  }
  JsonObject res = d["result"].as<JsonObject>();
  if (!res) {
    g_fcErr = "Forecast.Solar: " + String(d["reason"] | "kein Ergebnis");
    return;
  }
  JsonObject wh = res["watt_hours_day"].as<JsonObject>();
  if (!wh) wh = res["wh_days"].as<JsonObject>();
  String today = dateKey(now);
  String tm = dateKey(now + 86400);
  float t = -1.0f, tom = -1.0f;
  if (wh) {
    if (wh[today].is<float>() || wh[today].is<int>()) t = wh[today].as<float>() / 1000.0f;
    if (wh[tm].is<float>() || wh[tm].is<int>()) tom = wh[tm].as<float>() / 1000.0f;
  }
  if (t >= 0) g_fcToday = t;
  if (tom >= 0) g_fcTom = tom;
  // "jetzt": juengster Wert der Leistungskurve (Ortszeit) bis jetzt+60 s, wie in der Pi-Version
  float nowW = -1;
  time_t bestT = 0;
  JsonObject watts = res["watts"].as<JsonObject>();
  if (watts) {
    for (JsonPair kv : watts) {
      int y, mo, dd, hh, mi, ss = 0;
      if (sscanf(kv.key().c_str(), "%d-%d-%d %d:%d:%d", &y, &mo, &dd, &hh, &mi, &ss) < 5) continue;
      struct tm tmv = {};
      tmv.tm_year = y - 1900; tmv.tm_mon = mo - 1; tmv.tm_mday = dd; tmv.tm_hour = hh; tmv.tm_min = mi; tmv.tm_sec = ss; tmv.tm_isdst = -1;
      time_t tt = mktime(&tmv);
      if (tt <= now + 60 && tt > bestT && (kv.value().is<float>() || kv.value().is<int>())) { bestT = tt; nowW = kv.value().as<float>(); }
    }
  }
  g_fcNow = nowW >= 0 ? roundf(nowW) : -1;
  g_fcErr = "";
}

// ---------------------------------------------------------------- MQTT-Client (Berichte, register/time-sync)

static bool mqttHasDevices() {   // Geraete fuer den lokalen/externen Broker (Cloud-Geraete haben einen eigenen Link)
  for (int i = 0; i < nDev(); i++) if (g_rd[i].transport == "mqtt" && g_rd[i].via != "cloud") return true;
  return false;
}
static bool cloudHasDevices() {
  for (int i = 0; i < nDev(); i++) if (g_rd[i].transport == "mqtt" && g_rd[i].via == "cloud") return true;
  return false;
}
static bool mqUp(int idx) { return g_rd[idx].via == "cloud" ? g_clConn : g_mqConn; }

static int mqttFindDev(const String& prod, const String& dev) {
  String p = prod; p.toLowerCase();
  for (int i = 0; i < nDev(); i++) {
    if (g_rd[i].transport != "mqtt") continue;
    String dp = g_rd[i].prodkey; dp.toLowerCase();
    if (g_rd[i].deviceId == dev && dp == p) return i;
  }
  return -1;
}

static String mqTopic(const RegDev& rd, const String& tail) {
  return "iot/" + rd.prodkey + "/" + rd.deviceId + "/" + tail;
}

static bool mqttWritePacket(const uint8_t* data, size_t len) {
  if (g_mqUseTls) return g_mqTls.write(data, len) == len;
  return g_mqCli.write(data, len) == len;
}

static void clPublish(const String& topic, const String& payload);
static void mqttPublish0(const String& topic, const String& payload) {
  if (g_pubCloud) { clPublish(topic, payload); return; }
  if (g_mqLocal) { brkFanout(topic, (const uint8_t*)payload.c_str(), payload.length()); return; }
  if (!g_mqConn) return;
  String pkt;
  pkt.reserve(4 + topic.length() + payload.length());
  pkt += (char)0x30;
  size_t rem = 2 + topic.length() + payload.length();
  do {
    uint8_t b = rem % 128;
    rem /= 128;
    if (rem > 0) b |= 0x80;
    pkt += (char)b;
  } while (rem > 0);
  pkt += (char)((topic.length() >> 8) & 0xFF);
  pkt += (char)(topic.length() & 0xFF);
  pkt += topic;
  pkt += payload;
  mqttWritePacket((const uint8_t*)pkt.c_str(), pkt.length());
}

static String jsonEsc(const String& s) {
  return jsonEscapeSimple(s);
}

static void mqttApplyReport(int idx, JsonDocument& doc) {
  DevLive& s = g_live[idx];
  JsonObject p = doc["properties"].is<JsonObject>() ? doc["properties"].as<JsonObject>() : doc.as<JsonObject>();
  if (!p) return;
  applyLevelRules(idx, p);
  if (p["socLimit"].is<int>()) s.socLimit = jnum(p["socLimit"], s.socLimit);
  if (s.batteryless && s.socLimit < 0) s.socLimit = 1;
  if (p["socStatus"].is<int>()) s.socStatus = jnum(p["socStatus"], s.socStatus);
  if (p["gridReverse"].is<int>()) s.gridReverse = jnum(p["gridReverse"], s.gridReverse);
  if (p["acMode"].is<int>()) s.acMode = jnum(p["acMode"], s.acMode);
  if (p["outputHomePower"].is<int>()) s.outputHomePower = jnum(p["outputHomePower"], 0);
  if (p["gridInputPower"].is<int>()) s.gridInputPower = jnum(p["gridInputPower"], 0);
  if (p["solarInputPower"].is<int>()) s.solarPower = jnum(p["solarInputPower"], 0);
  if (p["outputPackPower"].is<int>()) s.outputPackPower = jnum(p["outputPackPower"], 0);
  if (p["packInputPower"].is<int>()) s.packInputPower = jnum(p["packInputPower"], 0);
  if (p["socSet"].is<int>()) s.socSet = jnum(p["socSet"], s.socSet);
  if (p["packNum"].is<int>()) s.packNum = jnum(p["packNum"], s.packNum);
  if (p["gridOffMode"].is<int>()) s.gridOffMode = jnum(p["gridOffMode"], s.gridOffMode);
  if (p["gridOffPower"].is<int>()) s.gridOffPower = jnum(p["gridOffPower"], 0);
  if (p["is_error"].is<int>()) s.isError = jnum(p["is_error"], 0) == 1;
  if (p["heatState"].is<int>()) s.heatState = jnum(p["heatState"], 0) == 1;
  if (doc["sn"].is<const char*>()) s.serial = doc["sn"].as<const char*>();
  else if (p["sn"].is<const char*>()) s.serial = p["sn"].as<const char*>();
  // Ohne acMode (Firmware pusht ihn nicht immer) die Richtung aus den gemessenen Leistungen ableiten statt 0 W anzunehmen
  s.zenPower = (s.acMode == 2) ? (float)s.outputHomePower
             : (s.acMode == 1) ? (float)-s.gridInputPower
             : (s.acMode < 0 ? (s.outputHomePower > 0 ? (float)s.outputHomePower : (s.gridInputPower > 0 ? (float)-s.gridInputPower : 0.0f)) : 0.0f);
  // Packs (falls vorhanden): je pack-sn mergen - ein Teil-Update (z. B. nur socLevel von Pack A) darf die Zellwerte
  // von Pack A und alle anderen Packs nicht loeschen (sonst ist der Zellspannungs-Schutz blind)
  JsonArray pa = doc["packData"].as<JsonArray>();
  if (!pa) pa = p["packData"].as<JsonArray>();
  if (pa) {
    int pn = 0;
    for (JsonObject pk : pa) {
      String psn = pk["sn"] | "";
      if (psn.length() == 0) psn = "pack" + String(pn);
      pn++;
      int pi = -1;
      for (int q = 0; q < s.packCount; q++) if (s.packs[q].sn == psn) { pi = q; break; }
      if (pi < 0) {
        if (s.packCount >= MAX_PACKS) continue;
        pi = s.packCount++;
        s.packs[pi] = PackLite();
        s.packs[pi].sn = psn;
      }
      PackLite& pl = s.packs[pi];
      if (pk["socLevel"].is<int>() || pk["socLevel"].is<float>()) pl.soc = jnum(pk["socLevel"], -1);
      if (pk["minVol"].is<int>() || pk["minVol"].is<float>()) { float mv = cfgFloat(pk["minVol"], 0); pl.minVolt = mv > 0 ? mv / 100.0f : -1; }
      if (pk["maxVol"].is<int>() || pk["maxVol"].is<float>()) { float xv = cfgFloat(pk["maxVol"], 0); pl.maxVolt = xv > 0 ? xv / 100.0f : -1; }
      if (pk["maxTemp"].is<int>() || pk["maxTemp"].is<float>()) { float tp = cfgFloat(pk["maxTemp"], 0); pl.temp = tp > 0 ? (tp - 2731.0f) / 10.0f : NAN; }
    }
    s.packTempLow = NAN;
    s.packMinVolt = -1;
    for (int q = 0; q < s.packCount; q++) {
      PackLite& pl = s.packs[q];
      if (!isnan(pl.temp) && (isnan(s.packTempLow) || pl.temp < s.packTempLow)) s.packTempLow = pl.temp;
      if (pl.minVolt > 0 && (s.packMinVolt < 0 || pl.minVolt < s.packMinVolt)) s.packMinVolt = pl.minVolt;
    }
  }
  s.available = true;
  g_mqAt[idx] = millis();
}

static String mqZoneOffset() {
  time_t now = time(nullptr);
  struct tm lt, gt;
  localtime_r(&now, &lt);
  gmtime_r(&now, &gt);
  int off = (lt.tm_hour * 60 + lt.tm_min) - (gt.tm_hour * 60 + gt.tm_min);
  if (off < -720) off += 1440;
  if (off > 840) off -= 1440;
  char b[10];
  int a = off < 0 ? -off : off;
  snprintf(b, sizeof(b), "%c%02d:%02d", off < 0 ? '-' : '+', a / 60, a % 60);
  return String(b);
}

static void mqttHandleMessage(const String& topic, const String& payload) {
  String t = topic;
  // Zendure sendet/antwortet auf '/<prod>/<dev>/...' UND 'iot/<prod>/<dev>/...' (z. B. die getAll-Antwort properties/read/reply).
  // Das Praefix wird entfernt; eigene Kommandos (properties/write, function/invoke, properties/read, ...) sind unten
  // keine behandelten Sub-Topics und werden daher ignoriert.
  while (t.startsWith("/")) t.remove(0, 1);
  if (t.startsWith("iot/")) t.remove(0, 4);
  int p1 = t.indexOf('/');
  if (p1 < 0) return;
  int p2 = t.indexOf('/', p1 + 1);
  if (p2 < 0) return;
  String prod = t.substring(0, p1);
  String dev = t.substring(p1 + 1, p2);
  String sub = t.substring(p2 + 1);
  int idx = mqttFindDev(prod, dev);
  JsonDocument doc;
  if (deserializeJson(doc, payload)) return;

  if (sub == "register") {
    if (idx < 0) return;
    String tok = doc["params"]["token"] | "";
    uint32_t uid = g_cfg["broker"]["userId"] | 38555;
    String body = "{\"token\":\"" + jsonEsc(tok) + "\",\"result\":0,\"params\":{\"result\":0,\"token\":\"" + jsonEsc(tok) + "\",\"userId\":" + String(uid) + "}}";
    mqttPublish0(mqTopic(g_rd[idx], "register/replay"), body);
    logLine(g_rd[idx].label + ": register beantwortet");
    return;
  }
  if (sub == "time-sync") {
    if (idx < 0) return;
    uint32_t uid = g_cfg["broker"]["userId"] | 38555;
    String mid = doc["messageId"].is<const char*>() ? String(doc["messageId"].as<const char*>()) : String(doc["messageId"] | "none");
    String body = "{\"zoneOffset\":\"" + mqZoneOffset() + "\",\"timestamp\":" + String((long long)time(nullptr)) + ",\"userId\":" + String(uid) + ",\"messageId\":\"" + jsonEsc(mid) + "\"}";
    mqttPublish0(mqTopic(g_rd[idx], "time-sync/reply"), body);
    return;
  }
  if (idx < 0) return;
  if (sub == "properties/report" || sub == "properties/read/reply") mqttApplyReport(idx, doc);
  else if (sub == "properties/energy") {
    JsonObject pe = doc["properties"].as<JsonObject>();
    if (pe) {
      DevLive& s = g_live[idx];
      if (pe["chargePower"].is<int>()) s.gridInputPower = jnum(pe["chargePower"], 0);
      if (pe["outputPower"].is<int>()) s.outputHomePower = jnum(pe["outputPower"], 0);
      g_mqAt[idx] = millis();
    }
  }
}

// Vollen Report aktiv anfordern (wie zendure_ha: properties/read mit getAll, beim Verbinden und alle 60 s). Manche Firmware
// (z. B. Hyper 3.1.3) pusht acMode/socLimit/sn sonst nie.
static void mqttPollAllTick() {
  static uint32_t last = 0;
  static bool wasConn = false;
  static uint32_t seq = 100000;
  if (!g_mqConn) { wasConn = false; return; }
  uint32_t now = millis();
  if (wasConn && now - last < 60000UL) return;
  wasConn = true;
  last = now;
  for (int i = 0; i < nDev(); i++) {
    if (g_rd[i].transport != "mqtt" || g_rd[i].via == "cloud") continue;
    String body = "{\"properties\":[\"getAll\"],\"messageId\":" + String((unsigned long)(++seq)) + ",\"timestamp\":" + String((long long)time(nullptr)) +
                  ",\"deviceId\":\"" + jsonEsc(g_rd[i].deviceId) + "\"}";
    mqttPublish0(mqTopic(g_rd[i], "properties/read"), body);
  }
}

static void mqttTick() {
  JsonObject br = g_cfg["broker"].as<JsonObject>();
  String host = br ? (br["host"] | "") : "";
  String hl = host; hl.toLowerCase();
  // Standard: eigener lokaler Broker (Host leer / "local" / "lokal" / 127.0.0.1)
  bool wantLocal = brkEnabled() && (hl.length() == 0 || hl == "local" || hl == "lokal" || hl == "127.0.0.1" || hl == "localhost");
  if (wantLocal) {
    if (!g_mqLocal) {
      // alten Cloud-Socket schliessen, falls vorher extern verbunden
      if (g_mqCli.connected()) g_mqCli.stop();
      if (g_mqTls.connected()) g_mqTls.stop();
      logLine("MQTT: mit eigenem lokalen Broker verbunden");
    }
    g_mqLocal = true;
    g_mqConn = true;
    return;
  }
  if (g_mqLocal) {
    g_mqLocal = false;
    g_mqConn = false;
    logLine("MQTT: lokaler Broker aus - nutze externen Broker");
  }
  if (!g_mqHasDevices) return;
  if (host.length() == 0) return;
  int port = br ? cfgInt(br["port"], 1883) : 1883;
  bool useTls = br && (br["tls"] | false) ? true : (port == 8883);

  if (g_mqConn) {
    if (g_mqUseTls ? !g_mqTls.connected() : !g_mqCli.connected()) {
      g_mqConn = false;
      logLine("MQTT getrennt - Reconnect ...");
    } else {
      // eingehende Pakete lesen
      for (int guard = 0; guard < 8; guard++) {
        int avail = g_mqUseTls ? g_mqTls.available() : g_mqCli.available();
        if (avail < 2) break;
        uint8_t hdr = (uint8_t)(g_mqUseTls ? g_mqTls.read() : g_mqCli.read());
        int type = (hdr >> 4) & 0x0F;
        int mul = 1; size_t rem = 0; uint8_t b;
        do { b = (uint8_t)(g_mqUseTls ? g_mqTls.read() : g_mqCli.read()); rem += (size_t)(b & 127) * mul; mul *= 128; } while (b & 128);
        if (rem > 12288) { g_mqConn = false; break; }
        String body; body.reserve(rem);
        for (size_t i = 0; i < rem; i++) {
          while ((g_mqUseTls ? g_mqTls.available() : g_mqCli.available()) == 0) delay(1);
          body += (char)(g_mqUseTls ? g_mqTls.read() : g_mqCli.read());
        }
        if (type == 3 && rem >= 2) {
          int tl = ((uint8_t)body[0] << 8) | (uint8_t)body[1];
          if (tl + 2 <= (int)rem) {
            String topic = body.substring(2, 2 + tl);
            int qos = (hdr >> 1) & 3;
            int off = 2 + tl + (qos > 0 ? 2 : 0);
            String payload = body.substring(off);
            mqttHandleMessage(topic, payload);
          }
        }
      }
      if (millis() - g_mqLastPing > 30000) {
        g_mqLastPing = millis();
        uint8_t ping[2] = {0xC0, 0x00};
        mqttWritePacket(ping, 2);
      }
      return;
    }
  }
  if (millis() - g_mqLastTry < 5000) return;
  g_mqLastTry = millis();
  bool ok = false;
  if (useTls) {
    g_mqUseTls = true;
    g_mqTls.setInsecure();
    ok = g_mqTls.connect(host.c_str(), port, 3000);
  } else {
    g_mqUseTls = false;
    ok = g_mqCli.connect(host.c_str(), port, 3000);
  }
  if (!ok) return;

  // CONNECT (MQTT 3.1.1)
  String cid = "zendure-one-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  String user = br["user"] | "", pass = br["password"] | "";
  bool hasUser = user.length() > 0;
  String vh;
  vh += (char)0x00; vh += (char)0x04; vh += "MQTT"; vh += (char)0x04;
  uint8_t flags = 0x02; // clean session
  if (hasUser) { flags |= 0x80; if (pass.length()) flags |= 0x40; }
  vh += (char)flags; vh += (char)0; vh += (char)60;
  vh += (char)((cid.length() >> 8) & 0xFF); vh += (char)(cid.length() & 0xFF); vh += cid;
  if (hasUser) {
    vh += (char)((user.length() >> 8) & 0xFF); vh += (char)(user.length() & 0xFF); vh += user;
    if (pass.length()) { vh += (char)((pass.length() >> 8) & 0xFF); vh += (char)(pass.length() & 0xFF); vh += pass; }
  }
  String pkt; pkt += (char)0x10;
  size_t rem = vh.length();
  do { uint8_t bb = rem % 128; rem /= 128; if (rem > 0) bb |= 0x80; pkt += (char)bb; } while (rem > 0);
  pkt += vh;
  mqttWritePacket((const uint8_t*)pkt.c_str(), pkt.length());
  uint32_t t0 = millis();
  while ((g_mqUseTls ? g_mqTls.available() : g_mqCli.available()) < 4 && millis() - t0 < 2000) delay(2);
  uint8_t ack[4];
  for (int i = 0; i < 4; i++) ack[i] = (uint8_t)(g_mqUseTls ? g_mqTls.read() : g_mqCli.read());
  if (ack[0] != 0x20 || ack[3] != 0x00) {
    logLine("MQTT CONNACK abgelehnt (" + String((int)ack[3]) + ")");
    if (g_mqUseTls) g_mqTls.stop(); else g_mqCli.stop();
    return;
  }
  // SUBSCRIBE "#"
  uint16_t pid = g_mqPid++;
  String sp; sp += (char)0x82; sp += (char)(2 + 2 + 1 + 1); sp += (char)((pid >> 8) & 0xFF); sp += (char)(pid & 0xFF);
  sp += (char)0; sp += (char)1; sp += "#"; sp += (char)0;
  mqttWritePacket((const uint8_t*)sp.c_str(), sp.length());
  g_mqConn = true;
  g_mqLastPing = millis();
  logLine("MQTT verbunden (" + host + ":" + String(port) + ")");
}


// ---------------------------------------------------------------- Zendure-Cloud (Geraeteliste + MQTT-Link)
static const char* SF_HAKEY = "C*dafwArEOXK";

struct ProdInfo { const char* key; int maxOut; int maxIn; const char* kind; };
static const ProdInfo PRODS[] = {
  {"bc8b7f", 2400, 2400, "solarflow"}, {"5fg27j", 2400, 2400, "solarflow"}, {"2qe7c9", 2400, 2400, "solarflow"},
  {"65174u", 1600, 1600, "solarflow"}, {"64174u", 1600, 1600, "solarflow"},
  {"a4ss5p", 800, 1000, "solarflow"}, {"b1nhmc", 800, 1000, "solarflow"}, {"n8sky9", 800, 1000, "solarflow"},
  {"r3mn8u", 800, 1000, "solarflow"}, {"nvyeqm", 800, 1000, "solarflow"}, {"8n77v3", 800, 800, "solarflow"},
  {"gvvy0c", 3600, 3600, "solarflow"}, {"1hjus4", 3600, 3600, "solarflow"}, {"k50hwq", 3600, 3600, "solarflow"},
  {"g0wyvd", 3000, 3000, "solarflow"}, {"x778j3", 3600, 3600, "solarflow"}, {"xmj71c", 3600, 3600, "solarflow"}, {"1v6tyt", 3600, 3600, "solarflow"},
  {"gda3tb", 1200, 1200, "hyper"}, {"b3dxda", 1200, 1200, "hyper"}, {"ja72u0", 1200, 1200, "hyper"},
  {"73bktv", 1200, 0, "hub"}, {"a8yh63", 1200, 0, "hub"}, {"ywf7hv", 1200, 0, "aio"}, {"8bm93h", 800, 900, "ace"},
};

static String cloudKindOf(const String& prodkey, const String& model) {
  String k = prodkey; k.toLowerCase();
  for (const ProdInfo& p : PRODS) if (k == p.key && strcmp(p.kind, "solarflow") != 0) return p.kind;
  String m = model; m.toLowerCase();
  static const char* names[] = {"hyper", "hub", "aio", "ace"};
  for (const char* n : names) if (m.indexOf(n) >= 0) return n;
  return "solarflow";
}

// Signierte Anfrage an die Zendure-API (wie zendure_ha / Node-Edition). Antwort gefiltert in out.
static bool cloudApiRequest(const String& apptoken, JsonDocument& out, String& err) {
  String tok = apptoken; tok.trim();
  unsigned char dec[300]; size_t olen = 0;
  if (!tok.length() || mbedtls_base64_decode(dec, sizeof(dec) - 1, &olen, (const unsigned char*)tok.c_str(), tok.length()) != 0) { err = "apptoken ist kein gültiges Base64"; return false; }
  dec[olen] = 0;
  String raw = (const char*)dec;
  int di = raw.lastIndexOf('.');
  if (di <= 0) { err = "apptoken ungültig (erwartet base64(api_url.appKey))"; return false; }
  String apiUrl = raw.substring(0, di), appKey = raw.substring(di + 1);
  time_t ts = time(nullptr);
  if (ts < 1700000000) { err = "Uhrzeit noch nicht synchronisiert"; return false; }
  String nonce = String((int)random(10000, 100000));
  String toSign = String(SF_HAKEY) + "appKey" + appKey + "nonce" + nonce + "timestamp" + String((long)ts) + SF_HAKEY;
  SHA1Builder sha1;
  sha1.begin();
  sha1.add(toSign);
  sha1.calculate();
  String hex = sha1.toString();
  hex.toUpperCase();
  while (apiUrl.endsWith("/")) apiUrl.remove(apiUrl.length() - 1);
  String url = apiUrl + "/api/ha/deviceList";
  HTTPClient http;
  WiFiClientSecure sc;
  WiFiClient pc;
  bool https = url.startsWith("https://");
  bool begun = false;
  if (https) { sc.setInsecure(); begun = http.begin(sc, url); } else begun = http.begin(pc, url);
  if (!begun) { err = "Cloud nicht erreichbar"; return false; }
  http.setTimeout(15000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("timestamp", String((long)ts));
  http.addHeader("nonce", nonce);
  http.addHeader("clientid", "zenHa");
  http.addHeader("sign", hex);
  int code = http.POST(String("{\"appKey\":\"") + appKey + "\"}");
  if (code != 200) { err = code < 0 ? String("Cloud nicht erreichbar") : String("Cloud HTTP ") + String(code); http.end(); return false; }
  String body = http.getString();
  http.end();
  JsonDocument filter;
  filter["code"] = true; filter["success"] = true; filter["msg"] = true;
  filter["data"]["mqtt"] = true;
  JsonObject fl = filter["data"]["deviceList"][0].to<JsonObject>();
  fl["snNumber"] = true; fl["product"] = true; fl["productModel"] = true; fl["deviceKey"] = true; fl["deviceId"] = true;
  fl["productKey"] = true; fl["ip"] = true; fl["deviceName"] = true; fl["online"] = true;
  if (deserializeJson(out, body, DeserializationOption::Filter(filter))) { err = "Cloud-Antwort unlesbar"; return false; }
  if ((out["code"] | 0) != 200 || !(out["success"] | false)) { err = String("Cloud: ") + String((const char*)(out["msg"] | "Fehler")); return false; }
  if (!out["data"].is<JsonObject>()) { err = "Cloud: keine Daten in der Antwort"; return false; }
  return true;
}

static void h_cloud() {
  addCors();
  JsonDocument in;
  deserializeJson(in, g_server->arg("plain"));
  String token = in["apptoken"] | "";
  token.trim();
  if (!token.length() || token == "***") token = g_cfg["cloud"]["apptoken"] | "";
  if (!token.length()) { sendJson(400, "{\"ok\":false,\"error\":\"apptoken fehlt (unter MQTT → Zendure-Cloud eintragen)\"}"); return; }
  JsonDocument r;
  String err;
  if (!cloudApiRequest(token, r, err)) { JsonDocument e; e["ok"] = false; e["error"] = err; String o; serializeJson(e, o); sendJson(200, o); return; }
  JsonDocument d;
  d["ok"] = true;
  JsonArray arr = d["devices"].to<JsonArray>();
  for (JsonObject dv : r["data"]["deviceList"].as<JsonArray>()) {
    String prod = dv["productKey"] | "";
    String model = (const char*)(dv["productModel"] | (dv["product"] | ""));
    String kind = cloudKindOf(prod, model);
    int mo = 1200, mi = 1200;
    String pk = prod; pk.toLowerCase();
    for (const ProdInfo& p : PRODS) if (pk == p.key) { mo = p.maxOut; mi = p.maxIn; }
    JsonObject o = arr.add<JsonObject>();
    o["sn"] = (const char*)(dv["snNumber"] | "");
    o["product"] = (const char*)(dv["product"] | (dv["productModel"] | ""));
    o["deviceId"] = (const char*)(dv["deviceKey"] | (dv["deviceId"] | ""));
    o["prodkey"] = prod;
    o["ip"] = (const char*)(dv["ip"] | "");
    o["name"] = (const char*)(dv["deviceName"] | "");
    o["model"] = model;
    o["online"] = dv["online"] | false;
    o["kind"] = kind;
    o["transport"] = kind == "solarflow" ? "http" : "mqtt";
    o["maxOutput"] = mo;
    o["maxInputPower"] = mi;
  }
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static bool clWrite(const uint8_t* d, size_t n) { return g_clUseTls ? g_clTls.write(d, n) == n : g_clCli.write(d, n) == n; }
static bool clAlive() { return g_clUseTls ? g_clTls.connected() : g_clCli.connected(); }
static int clAvail() { return g_clUseTls ? g_clTls.available() : g_clCli.available(); }
static int clReadB() { return g_clUseTls ? g_clTls.read() : g_clCli.read(); }

static void clStop(const String& why) {
  if (g_clUseTls) g_clTls.stop(); else g_clCli.stop();
  if (g_clConn) logLine("Zendure-Cloud getrennt: " + why);
  g_clConn = false;
  g_clSubKey = "";
}

static void clPutLen(String& pkt, size_t rem) {
  do { uint8_t b = rem % 128; rem /= 128; if (rem > 0) b |= 0x80; pkt += (char)b; } while (rem > 0);
}
static void clPutStr(String& pkt, const String& v) {
  pkt += (char)((v.length() >> 8) & 0xFF); pkt += (char)(v.length() & 0xFF); pkt += v;
}

static void clPublish(const String& topic, const String& payload) {
  if (!g_clConn) return;
  String pkt;
  pkt += (char)0x30;
  clPutLen(pkt, 2 + topic.length() + payload.length());
  clPutStr(pkt, topic);
  pkt += payload;
  clWrite((const uint8_t*)pkt.c_str(), pkt.length());
}

static String clTopicList(std::vector<String>& t) {
  String key;
  for (int i = 0; i < nDev(); i++) {
    if (g_rd[i].transport != "mqtt" || g_rd[i].via != "cloud") continue;
    if (!g_rd[i].prodkey.length() || !g_rd[i].deviceId.length()) continue;
    String p = g_rd[i].prodkey, pl = p; pl.toLowerCase();
    const String variants[2] = {p, pl};
    for (int v = 0; v < 2; v++) {
      if (v == 1 && pl == p) break;
      t.push_back("iot/" + variants[v] + "/" + g_rd[i].deviceId + "/#");
      t.push_back("/" + variants[v] + "/" + g_rd[i].deviceId + "/#");
    }
  }
  for (const String& x : t) key += x + "|";
  return key;
}

static void clSubscribe(std::vector<String>& t) {
  if (t.empty()) return;
  static uint16_t pid = 1;
  String body;
  body += (char)((pid >> 8) & 0xFF); body += (char)(pid & 0xFF); pid++;
  for (const String& f : t) { clPutStr(body, f); body += (char)0; }
  String pkt;
  pkt += (char)0x82;
  clPutLen(pkt, body.length());
  pkt += body;
  clWrite((const uint8_t*)pkt.c_str(), pkt.length());
}

static void clPollAll() {
  static uint32_t seq = 200000;
  for (int i = 0; i < nDev(); i++) {
    if (g_rd[i].transport != "mqtt" || g_rd[i].via != "cloud") continue;
    String body = "{\"properties\":[\"getAll\"],\"messageId\":" + String((unsigned long)(++seq)) + ",\"timestamp\":" + String((long long)time(nullptr)) +
                  ",\"deviceId\":\"" + jsonEsc(g_rd[i].deviceId) + "\"}";
    clPublish(mqTopic(g_rd[i], "properties/read"), body);
  }
}

static bool clReadPacket() {
  if (clAvail() < 2) return false;
  uint8_t hdr = (uint8_t)clReadB();
  int type = (hdr >> 4) & 0x0F;
  uint32_t t0 = millis();
  int mul = 1; size_t rem = 0; uint8_t b;
  do {
    while (clAvail() == 0) { if (millis() - t0 > 2000) { clStop("Timeout im Paketkopf"); return false; } delay(1); }
    b = (uint8_t)clReadB();
    rem += (size_t)(b & 127) * mul; mul *= 128;
  } while (b & 128);
  if (rem > 12288) { clStop("Paket zu gross"); return false; }
  String body; body.reserve(rem);
  for (size_t i = 0; i < rem; i++) {
    while (clAvail() == 0) { if (millis() - t0 > 4000) { clStop("Timeout im Paket"); return false; } delay(1); }
    body += (char)clReadB();
  }
  if (type == 3 && rem >= 2) {
    int tl = ((uint8_t)body[0] << 8) | (uint8_t)body[1];
    if (tl + 2 <= (int)rem) {
      String topic = body.substring(2, 2 + tl);
      int qos = (hdr >> 1) & 3;
      int off = 2 + tl + (qos > 0 ? 2 : 0);
      if (qos == 1 && off <= (int)rem) {
        uint8_t ack[4] = {0x40, 0x02, (uint8_t)body[2 + tl], (uint8_t)body[3 + tl]};
        clWrite(ack, 4);
      }
      if (off <= (int)rem) {
        String payload = body.substring(off);
        g_clRejects = 0;
        g_pubCloud = true;
        mqttHandleMessage(topic, payload);
        g_pubCloud = false;
      }
    }
  } else if (type == 9 && rem >= 3) {   // SUBACK: 0x80 = abgelehnt
    bool rejected = false;
    for (size_t i = 2; i < rem; i++) if ((uint8_t)body[i] == 0x80) rejected = true;
    if (rejected) {
      g_clRejects++;
      String was = g_clOwnId ? "eigene Client-ID (-zo)" : "Original-Client-ID";
      g_clErr = "Cloud hat das Abonnieren abgelehnt (Client-ID/Berechtigung)";
      g_clOwnId = !g_clOwnId;
      logLine("Zendure-Cloud: Abo abgelehnt (" + was + ")" + String(g_clRejects >= 2 ? " - beide Varianten abgelehnt, naechster Versuch in 5 min" : " - versuche die andere Client-ID"));
      clStop("Abo abgelehnt");
      g_clRetryAt = millis() + (g_clRejects >= 2 ? 300000UL : 3000UL);
    }
  }
  return true;
}

static void cloudTick() {
  JsonObject cl = g_cfg["cloud"].as<JsonObject>();
  bool enabled = cl && (cl["enabled"] | false);
  String tok = cl ? String((const char*)(cl["apptoken"] | "")) : String("");
  bool want = enabled && tok.length() && cloudHasDevices() && WiFi.status() == WL_CONNECTED;
  if (!want) {
    if (g_clConn) clStop(enabled ? "kein Geraet ueber die Cloud" : "Cloud aus");
    g_clErr = "";
    return;
  }
  if (g_clConn) {
    if (!clAlive()) { clStop("Verbindung verloren"); g_clRetryAt = millis() + 5000UL; return; }
    for (int guard = 0; guard < 8 && g_clConn; guard++) if (!clReadPacket()) break;
    if (!g_clConn) return;
    uint32_t now = millis();
    if (now - g_clLastPing > 30000UL) { g_clLastPing = now; uint8_t pg[2] = {0xC0, 0x00}; clWrite(pg, 2); }
    std::vector<String> topics;
    String sk = clTopicList(topics);
    if (sk != g_clSubKey) { clSubscribe(topics); g_clSubKey = sk; }
    if (now - g_clLastPoll > 60000UL) { g_clLastPoll = now; clPollAll(); }
    return;
  }
  if ((int32_t)(millis() - g_clRetryAt) < 0) return;
  // Zugangsdaten holen
  JsonDocument r;
  String err;
  if (!cloudApiRequest(tok, r, err)) {
    g_clFails++;
    g_clErr = err;
    uint32_t wait = 30000UL << (g_clFails > 5 ? 4 : (g_clFails - 1));
    if (wait > 600000UL) wait = 600000UL;
    g_clRetryAt = millis() + wait;
    logLine("Zendure-Cloud: Zugangsdaten nicht abrufbar (" + err + ") - naechster Versuch in " + String(wait / 1000) + " s");
    return;
  }
  JsonObject m = r["data"]["mqtt"].as<JsonObject>();
  String url = m ? String((const char*)(m["url"] | "")) : String("");
  url.trim();
  if (!url.length()) { g_clErr = "Cloud: keine MQTT-Zugangsdaten in der Antwort"; g_clFails++; g_clRetryAt = millis() + 60000UL; logLine("Zendure-Cloud: " + g_clErr); return; }
  int ci = url.lastIndexOf(':');
  String host = ci > 0 ? url.substring(0, ci) : url;
  int port = ci > 0 ? url.substring(ci + 1).toInt() : 1883;
  if (port <= 0) port = 1883;
  String user = (const char*)(m["username"] | ""), pass = (const char*)(m["password"] | ""), cid = (const char*)(m["clientId"] | "");
  if (cid.length()) { if (g_clOwnId) cid += "-zo"; }
  else cid = "zendure-one-" + String((uint32_t)esp_random() & 0xFFFFFF, HEX);
  g_clUseTls = (port == 8883);
  bool ok;
  if (g_clUseTls) { g_clTls.setInsecure(); ok = g_clTls.connect(host.c_str(), port, 5000); }
  else ok = g_clCli.connect(host.c_str(), port, 5000);
  if (!ok) {
    g_clFails++; g_clErr = "Cloud-Broker nicht erreichbar";
    uint32_t wait = 30000UL << (g_clFails > 5 ? 4 : (g_clFails - 1));
    if (wait > 600000UL) wait = 600000UL;
    g_clRetryAt = millis() + wait;
    logLine("Zendure-Cloud: " + host + ":" + String(port) + " nicht erreichbar - naechster Versuch in " + String(wait / 1000) + " s");
    return;
  }
  // MQTT 3.1 CONNECT (Protokollname MQIsdp), persistente Session
  String vh;
  clPutStr(vh, "MQIsdp");
  vh += (char)3;
  uint8_t flags = 0;
  if (user.length()) flags |= 0x80;
  if (pass.length()) flags |= 0x40;
  vh += (char)flags;
  vh += (char)0; vh += (char)60;
  clPutStr(vh, cid);
  if (user.length()) clPutStr(vh, user);
  if (pass.length()) clPutStr(vh, pass);
  String pkt;
  pkt += (char)0x10;
  clPutLen(pkt, vh.length());
  pkt += vh;
  clWrite((const uint8_t*)pkt.c_str(), pkt.length());
  uint32_t t0 = millis();
  while (clAvail() < 4 && millis() - t0 < 3000) delay(2);
  uint8_t ack[4] = {0, 0, 0, 0xFF};
  for (int i = 0; i < 4 && clAvail() > 0; i++) ack[i] = (uint8_t)clReadB();
  if (ack[0] != 0x20 || ack[3] != 0x00) {
    g_clFails++; g_clErrCount++;
    g_clErr = "Cloud-Broker hat die Verbindung abgelehnt (" + String((int)ack[3]) + ")";
    if (g_clUseTls) g_clTls.stop(); else g_clCli.stop();
    if (g_clErrCount >= 4) { g_clErrCount = 0; g_clOwnId = !g_clOwnId; }
    g_clRetryAt = millis() + 60000UL;
    logLine("Zendure-Cloud: " + g_clErr);
    return;
  }
  g_clConn = true; g_clFails = 0; g_clErrCount = 0; g_clErr = "";
  g_clLastPing = millis(); g_clLastPoll = millis();
  logLine("Zendure-Cloud verbunden (" + host + ":" + String(port) + ")");
  std::vector<String> topics;
  g_clSubKey = clTopicList(topics);
  clSubscribe(topics);
  clPollAll();
}

// ---------------------------------------------------------------- MQTT-Broker (lokal, max 3 Clients)
// Minimaler MQTT-3.1.1-Broker (Port 1883): CONNECT/CONNACK, SUBSCRIBE/SUBACK,
// UNSUBSCRIBE/UNSUBACK, PUBLISH (QoS 0/1, eingehend auch 2), PINGREQ/PINGRESP,
// DISCONNECT. Topics mit + und #. Kein Retained, kein Will, kein TLS.
static const int BRK_MAX_CLIENTS = 3;
static const int BRK_BUF = 4096;
static const int BRK_MAX_SUBS = 6;

struct BrkClient {
  WiFiClient s;
  bool used = false;
  bool connected = false;
  char cid[24] = "";
  uint8_t buf[BRK_BUF];
  size_t len = 0;
  uint32_t lastRx = 0;
  uint16_t keepalive = 60;
  String subs[BRK_MAX_SUBS];
  int nsub = 0;
};
static BrkClient g_brk[BRK_MAX_CLIENTS];
static WiFiServer* g_brkSrv = nullptr;
static int g_brkPort = 1883;
static uint32_t g_brkMsgs = 0;

static bool brkEnabled() {
  JsonObject lb = g_cfg["localBroker"].as<JsonObject>();
  if (!lb) return true;                       // Standard: an
  return lb["enabled"] | true;
}

static bool brkTopicMatch(const String& f, const String& t) {
  int fi = 0, ti = 0;
  int fl = f.length(), tl = t.length();
  while (true) {
    int fe = f.indexOf('/', fi);
    if (fe < 0) fe = fl;
    int te = t.indexOf('/', ti);
    if (te < 0) te = tl;
    String fs = f.substring(fi, fe);
    String ts = t.substring(ti, te);
    if (fs == "#") return true;
    if (fs != "+" && fs != ts) return false;
    bool fend = (fe >= fl), tend = (te >= tl);
    if (fend && tend) return true;
    if (fend && !tend) return false;
    if (tend && !fend) return f.substring(fe + 1) == "#";
    fi = fe + 1;
    ti = te + 1;
  }
}

static void brkSendRaw(BrkClient& c, const uint8_t* d, size_t n) {
  if (!c.s.connected()) return;
  c.s.write(d, n);
}

static void brkSendPublish(BrkClient& c, const String& topic, const uint8_t* payload, size_t plen) {
  size_t rem = 2 + topic.length() + plen;
  uint8_t hdr[6];
  int hlen = 0;
  hdr[hlen++] = 0x30;
  do {
    uint8_t b = (uint8_t)(rem % 128);
    rem /= 128;
    if (rem > 0) b |= 0x80;
    hdr[hlen++] = b;
  } while (rem > 0);
  brkSendRaw(c, hdr, (size_t)hlen);
  uint8_t tl[2] = {(uint8_t)((topic.length() >> 8) & 0xFF), (uint8_t)(topic.length() & 0xFF)};
  brkSendRaw(c, tl, 2);
  brkSendRaw(c, (const uint8_t*)topic.c_str(), topic.length());
  if (plen) brkSendRaw(c, payload, plen);
}

static void brkClose(BrkClient& c) {
  c.s.stop();
  c.used = false;
  c.connected = false;
  c.len = 0;
  c.nsub = 0;
  c.cid[0] = 0;
}

static void brkFanout(const String& topic, const uint8_t* payload, size_t plen) {
  for (int i = 0; i < BRK_MAX_CLIENTS; i++) {
    BrkClient& c = g_brk[i];
    if (!c.used || !c.connected) continue;
    bool match = false;
    for (int k = 0; k < c.nsub; k++) {
      if (brkTopicMatch(c.subs[k], topic)) { match = true; break; }
    }
    if (match) {
      brkSendPublish(c, topic, payload, plen);
      g_brkMsgs++;
    }
  }
}

static void brkHandlePacket(BrkClient& c, int type, int flags, const uint8_t* p, size_t n) {
  if (type == 1) {  // CONNECT
    if (n < 10) { brkClose(c); return; }
    size_t i = 0;
    uint16_t pl = (uint16_t)((p[0] << 8) | p[1]);
    i = (size_t)pl + 2;
    if (i + 4 > n) { brkClose(c); return; }
    uint8_t ver = p[i];
    uint8_t cflags = p[i + 1];
    uint16_t ka = (uint16_t)((p[i + 2] << 8) | p[i + 3]);
    i += 4;
    c.keepalive = ka ? ka : 60;
    if (ver != 4 && ver != 3) {
      uint8_t bad[4] = {0x20, 0x02, 0x00, 0x01};
      brkSendRaw(c, bad, 4);
      brkClose(c);
      return;
    }
    if (i + 2 > n) { brkClose(c); return; }
    uint16_t cl = (uint16_t)((p[i] << 8) | p[i + 1]);
    i += 2;
    String cid = "";
    if (cl > 0 && i + cl <= n) {
      for (uint16_t k = 0; k < cl; k++) cid += (char)p[i + k];
      i += cl;
    }
    // Will/User/Pass überspringen
    if (cflags & 0x04) {
      if (i + 2 > n) { brkClose(c); return; }
      uint16_t wl = (uint16_t)((p[i] << 8) | p[i + 1]); i += 2 + wl;
      if (i + 2 > n) { brkClose(c); return; }
      uint16_t wm = (uint16_t)((p[i] << 8) | p[i + 1]); i += 2 + wm;
    }
    if (cflags & 0x80) {
      if (i + 2 > n) { brkClose(c); return; }
      uint16_t ul = (uint16_t)((p[i] << 8) | p[i + 1]); i += 2 + ul;
    }
    if (cflags & 0x40) {
      if (i + 2 > n) { brkClose(c); return; }
      uint16_t wl = (uint16_t)((p[i] << 8) | p[i + 1]); i += 2 + wl;
    }
    if (cid.length() == 0) cid = "esp-" + String((uint32_t)(ESP.getEfuseMac() & 0xFFFF), HEX) + "-" + String((uint32_t)(micros() & 0xFFF), HEX);
    strncpy(c.cid, cid.c_str(), sizeof(c.cid) - 1);
    c.cid[sizeof(c.cid) - 1] = 0;
    uint8_t ok[4] = {0x20, 0x02, 0x00, 0x00};
    brkSendRaw(c, ok, 4);
    c.connected = true;
    c.lastRx = millis();
    logLine("MQTT-Broker: Client verbunden: " + String(c.cid));
    return;
  }
  if (!c.connected) { brkClose(c); return; }

  if (type == 3) {  // PUBLISH
    if (n < 3) return;
    uint16_t tl = (uint16_t)((p[0] << 8) | p[1]);
    if ((size_t)tl + 2 > n) { brkClose(c); return; }
    String topic;
    for (uint16_t k = 0; k < tl; k++) topic += (char)p[2 + k];
    size_t off = 2 + tl;
    int qos = (flags >> 1) & 3;
    uint16_t pid = 0;
    if (qos > 0) {
      if (off + 2 > n) { brkClose(c); return; }
      pid = (uint16_t)((p[off] << 8) | p[off + 1]);
      off += 2;
    }
    const uint8_t* payload = p + off;
    size_t plen = n - off;
    brkFanout(topic, payload, plen);
    // gleichzeitig an z-one selbst geben (Befehle hin und her ohne Socket)
    {
      String ps;
      ps.reserve(plen);
      for (size_t k = 0; k < plen; k++) ps += (char)payload[k];
      mqttHandleMessage(topic, ps);
    }
    if (qos == 1) {
      uint8_t ack[4] = {0x40, 0x02, (uint8_t)((pid >> 8) & 0xFF), (uint8_t)(pid & 0xFF)};
      brkSendRaw(c, ack, 4);
    } else if (qos == 2) {
      uint8_t rec[4] = {0x50, 0x02, (uint8_t)((pid >> 8) & 0xFF), (uint8_t)(pid & 0xFF)};
      brkSendRaw(c, rec, 4);
    }
    return;
  }
  if (type == 4) return;  // PUBACK (von uns gesendete QoS1-Quittung) - ignorieren
  if (type == 6) {        // PUBREL (QoS2 Abschluss)
    if (n >= 2) {
      uint8_t comp[4] = {0x70, 0x02, p[0], p[1]};
      brkSendRaw(c, comp, 4);
    }
    return;
  }
  if (type == 8) {  // SUBSCRIBE
    if (n < 2) { brkClose(c); return; }
    uint16_t pid = (uint16_t)((p[0] << 8) | p[1]);
    size_t i = 2;
    String granted;
    int cnt = 0;
    while (i + 2 <= n) {
      uint16_t fl2 = (uint16_t)((p[i] << 8) | p[i + 1]);
      i += 2;
      if (i + fl2 + 1 > n) break;
      String filter;
      for (uint16_t k = 0; k < fl2; k++) filter += (char)p[i + k];
      i += fl2;
      i++;  // requested qos
      bool found = false;
      for (int k = 0; k < c.nsub; k++) if (c.subs[k] == filter) { found = true; break; }
      if (!found && c.nsub < BRK_MAX_SUBS) c.subs[c.nsub++] = filter;
      granted += (char)0;  // QoS 0 gewährt
      cnt++;
    }
    if (cnt > 0) {
      uint8_t hdr[2] = {0x90, (uint8_t)((granted.length() + 2) & 0xFF)};
      // Achtung: > 125 Topics unwahrscheinlich; kurze Länge reicht hier
      brkSendRaw(c, hdr, 2);
      uint8_t p2[2] = {(uint8_t)((pid >> 8) & 0xFF), (uint8_t)(pid & 0xFF)};
      brkSendRaw(c, p2, 2);
      brkSendRaw(c, (const uint8_t*)granted.c_str(), granted.length());
    }
    return;
  }
  if (type == 10) {  // UNSUBSCRIBE
    if (n < 2) { brkClose(c); return; }
    uint16_t pid = (uint16_t)((p[0] << 8) | p[1]);
    size_t i = 2;
    while (i + 2 <= n) {
      uint16_t fl2 = (uint16_t)((p[i] << 8) | p[i + 1]);
      i += 2;
      if (i + fl2 > n) break;
      String filter;
      for (uint16_t k = 0; k < fl2; k++) filter += (char)p[i + k];
      i += fl2;
      for (int k = 0; k < c.nsub; k++) {
        if (c.subs[k] == filter) {
          for (int m = k; m < c.nsub - 1; m++) c.subs[m] = c.subs[m + 1];
          c.nsub--;
          k--;
        }
      }
    }
    uint8_t ack[4] = {0xB0, 0x02, (uint8_t)((pid >> 8) & 0xFF), (uint8_t)(pid & 0xFF)};
    brkSendRaw(c, ack, 4);
    return;
  }
  if (type == 12) {  // PINGREQ
    uint8_t pong[2] = {0xD0, 0x00};
    brkSendRaw(c, pong, 2);
    return;
  }
  if (type == 14) {  // DISCONNECT
    brkClose(c);
    return;
  }
}

static void brkProcess(BrkClient& c) {
  while (c.len >= 2) {
    size_t idx = 1;
    size_t mul = 1;
    size_t rem = 0;
    bool done = false;
    while (idx < c.len && idx <= 4) {
      uint8_t b = c.buf[idx++];
      rem += (size_t)(b & 127) * mul;
      mul *= 128;
      if (!(b & 128)) { done = true; break; }
    }
    if (!done) {
      if (idx > 4) brkClose(c);   // zu langer Längen-Header
      return;
    }
    if (rem > BRK_BUF - 8) { brkClose(c); return; }
    size_t total = idx + rem;
    if (c.len < total) return;
    int type = (c.buf[0] >> 4) & 0x0F;
    int flags = c.buf[0] & 0x0F;
    brkHandlePacket(c, type, flags, c.buf + idx, rem);
    if (!c.used || !c.s.connected()) return;
    size_t rest = c.len - total;
    if (rest) memmove(c.buf, c.buf + total, rest);
    c.len = rest;
  }
}

static void brkInit() {
  if (g_brkSrv) return;
  JsonObject lb = g_cfg["localBroker"].as<JsonObject>();
  int port = lb ? cfgInt(lb["port"], 1883) : 1883;
  if (port < 1) port = 1883;
  g_brkPort = port;
  g_brkSrv = new WiFiServer(port);
  g_brkSrv->begin();
  g_brkSrv->setNoDelay(true);
  logLine("MQTT-Broker gestartet (Port " + String(port) + ", max " + String(BRK_MAX_CLIENTS) + " Clients)");
}

static void brkStop() {
  for (int i = 0; i < BRK_MAX_CLIENTS; i++) if (g_brk[i].used) brkClose(g_brk[i]);
  if (g_brkSrv) {
    g_brkSrv->end();
    delete g_brkSrv;
    g_brkSrv = nullptr;
    logLine("MQTT-Broker gestoppt");
  }
}

static void brokerTick() {
  if (!brkEnabled()) { if (g_brkSrv) brkStop(); return; }
  if (WiFi.status() != WL_CONNECTED) return;
  if (!g_brkSrv) brkInit();

  // neue Clients annehmen
  for (int guard = 0; guard < 4; guard++) {
    WiFiClient nc = g_brkSrv->accept();
    if (!nc) break;
    int slot = -1;
    for (int i = 0; i < BRK_MAX_CLIENTS; i++) if (!g_brk[i].used) { slot = i; break; }
    if (slot < 0) {
      // ältesten inaktiven oder einfach den ersten schließen? -> ablehnen
      nc.stop();
      logLine("MQTT-Broker: alle " + String(BRK_MAX_CLIENTS) + " Plätze belegt - Verbindung abgelehnt");
      continue;
    }
    BrkClient& c = g_brk[slot];
    c.s = nc;
    c.used = true;
    c.connected = false;
    c.len = 0;
    c.nsub = 0;
    c.cid[0] = 0;
    c.keepalive = 60;
    c.lastRx = millis();
    c.s.setNoDelay(true);
  }

  uint32_t now = millis();
  for (int i = 0; i < BRK_MAX_CLIENTS; i++) {
    BrkClient& c = g_brk[i];
    if (!c.used) continue;
    if (!c.s.connected()) { brkClose(c); continue; }
    int avail = c.s.available();
    if (avail > 0) {
      int room = BRK_BUF - (int)c.len;
      if (room <= 0) { brkClose(c); continue; }
      int n = c.s.read(c.buf + c.len, (size_t)(avail < room ? avail : room));
      if (n > 0) { c.len += (size_t)n; c.lastRx = now; }
    }
    brkProcess(c);
    if (!c.used) continue;
    // Keepalive: 1,5-faches Intervall ohne Daten -> trennen
    uint32_t limit = (uint32_t)c.keepalive * 1500UL + 5000UL;
    uint32_t tnow = millis();   // frisch messen: Handler koennen lastRx auf millis() gesetzt haben
    if (tnow - c.lastRx > limit || (int32_t)(tnow - c.lastRx) < 0) {
      logLine("MQTT-Broker: Client-Timeout: " + String(c.cid));
      brkClose(c);
    }
  }
}


static int brkClientCount() {
  int n = 0;
  for (int i = 0; i < BRK_MAX_CLIENTS; i++) if (g_brk[i].used && g_brk[i].connected) n++;
  return n;
}
static int brkPort() { return g_brkPort; }
static uint32_t brkMsgCount() { return g_brkMsgs; }

// ---------------------------------------------------------------- MQTT-Befehlsübersetzung (Schreiben)
static uint32_t g_mqMsgId = 0;
static uint32_t g_aceLastAt[MAX_RDEV];
static int g_aceLastTarget[MAX_RDEV];
static bool g_aceHave[MAX_RDEV];

static String mqKind(int idx) {
  String k = g_rd[idx].kind; k.toLowerCase();
  if (k.length()) return k;
  String p = g_rd[idx].prodkey; p.toLowerCase();
  if (p == "gda3tb" || p == "b3dxda" || p == "ja72u0") return "hyper";
  if (p == "73bktv" || p == "a8yh63") return "hub";
  if (p == "ywf7hv") return "aio";
  if (p == "8bm93h") return "ace";
  return "solarflow";
}

static void mqPublishCmdDoc(int idx, const char* tail, JsonDocument& cmd) {
  cmd["messageId"] = ++g_mqMsgId;
  cmd["timestamp"] = (long long)time(nullptr);
  cmd["deviceId"] = g_rd[idx].deviceId;
  String out;
  serializeJson(cmd, out);
  g_pubCloud = (g_rd[idx].via == "cloud");
  mqttPublish0(mqTopic(g_rd[idx], tail), out);
  g_pubCloud = false;
}

static void mqAutoOff(int idx) {
  JsonDocument d;
  d["function"] = "deviceAutomation";
  d["deviceKey"] = g_rd[idx].deviceId;
  JsonArray a = d["arguments"].to<JsonArray>();
  JsonObject o = a.add<JsonObject>();
  o["autoModelProgram"] = 0;
  JsonObject v = o["autoModelValue"].to<JsonObject>();
  v["chargingType"] = 0; v["chargingPower"] = 0; v["freq"] = 0; v["outPower"] = 0;
  o["msgType"] = 1;
  o["autoModel"] = 0;
  mqPublishCmdDoc(idx, "function/invoke", d);
}

static void mqDeviceAutomationObj(int idx, int prog, int chargingType, int chargingPower, int outPower, bool withPrices) {
  JsonDocument d;
  d["function"] = "deviceAutomation";
  d["deviceKey"] = g_rd[idx].deviceId;
  JsonArray a = d["arguments"].to<JsonArray>();
  JsonObject o = a.add<JsonObject>();
  o["autoModelProgram"] = prog;
  JsonObject v = o["autoModelValue"].to<JsonObject>();
  v["chargingType"] = chargingType;
  if (withPrices) v["price"] = 2;
  v["chargingPower"] = chargingPower;
  if (withPrices) {
    JsonArray pr = v["prices"].to<JsonArray>();
    for (int i = 0; i < 24; i++) pr.add(1);
  }
  v["freq"] = 0;
  v["outPower"] = outPower;
  o["msgType"] = 1;
  o["autoModel"] = 8;
  mqPublishCmdDoc(idx, "function/invoke", d);
}

static void mqDeviceAutomationNum(int idx, int prog, int outPower) {
  JsonDocument d;
  d["function"] = "deviceAutomation";
  d["deviceKey"] = g_rd[idx].deviceId;
  JsonArray a = d["arguments"].to<JsonArray>();
  JsonObject o = a.add<JsonObject>();
  o["autoModelProgram"] = prog;
  o["autoModelValue"] = outPower;
  o["msgType"] = 1;
  o["autoModel"] = 8;
  mqPublishCmdDoc(idx, "function/invoke", d);
}

static void mqWriteProps(int idx, const Plan& p) {
  JsonDocument d;
  JsonObject pr = d["properties"].to<JsonObject>();
  if (mqKind(idx) == "solarflow") {
    pr["acMode"] = p.acMode; pr["outputLimit"] = p.outputLimit; pr["inputLimit"] = p.inputLimit; pr["smartMode"] = p.smartMode;
  } else {
    pr["acMode"] = p.acMode; pr["outputLimit"] = p.outputLimit; pr["inputLimit"] = p.inputLimit; pr["smartMode"] = p.smartMode;
  }
  mqPublishCmdDoc(idx, "properties/write", d);
}

/** Setzpunkt (W, + entladen / − laden) als gerätespezifischen MQTT-Befehl senden. */
static bool mqttWriteDevice(int idx, const Plan& p) {
  if (!mqUp(idx)) return false;
  int w = (p.acMode == 2) ? p.outputLimit : -p.inputLimit;
  String kind = mqKind(idx);
  const char* lb = g_rd[idx].label.c_str();
  if (kind == "hyper") {
    if (w < 0) mqDeviceAutomationObj(idx, 1, 1, -w, 0, true);
    else if (w > 0) mqDeviceAutomationObj(idx, 2, 0, 0, w, false);
    else mqAutoOff(idx);
    return true;
  }
  if (kind == "aio") {
    if (w <= 0) { logLine(String(lb) + ": AIO - AC-Laden nicht unterstuetzt -> Standby"); mqAutoOff(idx); }
    else mqDeviceAutomationObj(idx, 2, 0, 0, w, false);
    return true;
  }
  if (kind == "ace") {
    int target = (w < 0) ? ((-w) / 50) * 50 : 0;
    uint32_t nowMs = millis();
    if (g_aceHave[idx] && (nowMs - g_aceLastAt[idx] < 30000)) {
      if (g_aceLastTarget[idx] == target) return true;
      logLine(String(lb) + ": ACE inputLimit " + String(target) + " W vorgemerkt (30 s Throttle)");
      return true;
    }
    mqAutoOff(idx);
    JsonDocument d;
    d["properties"]["inputLimit"] = target;
    mqPublishCmdDoc(idx, "properties/write", d);
    g_aceHave[idx] = true; g_aceLastAt[idx] = nowMs; g_aceLastTarget[idx] = target;
    return true;
  }
  if (kind == "hub") {
    if (w <= 0) mqAutoOff(idx);
    else mqDeviceAutomationNum(idx, 2, w);
    return true;
  }
  if (kind == "legacy") {
    if (w == 0) mqAutoOff(idx);
    else mqDeviceAutomationObj(idx, 2, w < 0 ? 1 : 0, w < 0 ? -w : 0, w > 0 ? w : 0, false);
    return true;
  }
  // SolarFlow / Fallback: zenSDK-Props durchreichen
  mqWriteProps(idx, p);
  return true;
}

// ---------------------------------------------------------------- Update-Check (GitHub)
static uint32_t buildEpoch() {
  static const char* mons[] = {"Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"};
  char mon[4] = {0};
  int d = 1, y = 2026, h = 0, mi = 0, s = 0;
  sscanf(__DATE__, "%3s %d %d", mon, &d, &y);
  sscanf(__TIME__, "%d:%d:%d", &h, &mi, &s);
  int m = 0;
  for (int i = 0; i < 12; i++) if (strncmp(mon, mons[i], 3) == 0) m = i;
  struct tm t = {0};
  t.tm_year = y - 1900; t.tm_mon = m; t.tm_mday = d; t.tm_hour = h; t.tm_min = mi; t.tm_sec = s; t.tm_isdst = -1;
  return (uint32_t)mktime(&t);
}

static bool httpsGetHdrs(const String& url, const String& auth, String& out) {
  HTTPClient http;
  WiFiClientSecure sc;
  sc.setInsecure();
  if (!http.begin(sc, url)) return false;
  http.setTimeout(6000);
  http.addHeader("User-Agent", "zendure-one-esp");
  http.addHeader("Accept", "application/vnd.github+json");
  if (auth.length()) http.addHeader("Authorization", "Bearer " + auth);
  int code = http.GET();
  bool ok = (code == 200);
  if (ok) out = http.getString();
  http.end();
  return ok;
}

static bool zoSemverNewer(const String& aIn, const String& bIn) {
  String a = aIn, b = bIn;
  if (a.startsWith("v") || a.startsWith("V")) a = a.substring(1);
  if (b.startsWith("v") || b.startsWith("V")) b = b.substring(1);
  int a1 = 0, a2 = 0, a3 = 0, b1 = 0, b2 = 0, b3 = 0;
  sscanf(a.c_str(), "%d.%d.%d", &a1, &a2, &a3);
  sscanf(b.c_str(), "%d.%d.%d", &b1, &b2, &b3);
  if (a1 != b1) return a1 > b1;
  if (a2 != b2) return a2 > b2;
  return a3 > b3;
}

static void h_update() {
  addCors();
  JsonDocument d;
  d["ok"] = true;
  JsonObject loc = d["local"].to<JsonObject>();
  loc["version"] = ZO_VERSION;
  loc["commit"] = nullptr;
  {
    char b[24];
    time_t be = (time_t)buildEpoch();
    struct tm tmv;
    localtime_r(&be, &tmv);
    strftime(b, sizeof(b), "%Y-%m-%dT%H:%M:%S", &tmv);
    loc["date"] = b;
  }
  d["repo"] = "https://github.com/3IUN/zen-one";
  // Update nur auf GitHub-Releases prüfen (nicht auf jeden Commit).
  String tok = g_cfg["update"]["token"] | "";
  String body;
  if (httpsGetHdrs("https://api.github.com/repos/3IUN/zen-one/releases/latest", tok, body)) {
    JsonDocument r;
    if (!deserializeJson(r, body)) {
      String tag = r["tag_name"] | "";
      String date = r["published_at"] | "";
      if (tag.startsWith("v") || tag.startsWith("V")) tag = tag.substring(1);
      if (tag.length()) {
        JsonObject rem = d["remote"].to<JsonObject>();
        rem["version"] = tag;
        rem["commit"] = nullptr;
        rem["date"] = date;
        String rname = r["name"] | "";
        String rnotes = r["body"] | "";
        if (rname.length()) d["releaseName"] = rname;
        if (rnotes.length()) d["releaseNotes"] = rnotes;
        d["updateAvailable"] = zoSemverNewer(tag, String(ZO_VERSION));
      } else { d["remote"] = nullptr; d["updateAvailable"] = false; d["note"] = "Kein Release gefunden"; }
    } else { d["remote"] = nullptr; d["updateAvailable"] = false; d["note"] = "GitHub-Antwort unlesbar"; }
  } else { d["remote"] = nullptr; d["updateAvailable"] = false; d["note"] = "GitHub nicht erreichbar (bei privatem Repo: Token noetig)"; }
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

// ---------------------------------------------------------------- Firmware-Update (/api/app/update)
static void h_app_update() {
  addCors();
  if (g_server->method() == HTTP_OPTIONS) { g_server->send(204); return; }
  if (g_server->method() != HTTP_POST) { sendJson(405, "{\"ok\":false,\"error\":\"method not allowed\"}"); return; }
  String url = g_cfg["update"]["firmwareUrl"] | "https://github.com/3IUN/zen-one/releases/latest/download/zen_one_esp32.bin";
  String tok = g_cfg["update"]["token"] | "";
  sendJson(200, "{\"ok\":true,\"message\":\"Update startet\"}");
  logLine("Firmware-Update: " + url);
  HTTPClient http;
  WiFiClientSecure sc;
  sc.setInsecure();
  if (!http.begin(sc, url)) { logLine("Update: Verbindung fehlgeschlagen"); return; }
  http.setTimeout(8000);
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.addHeader("User-Agent", "zendure-one-esp");
  if (tok.length()) http.addHeader("Authorization", "Bearer " + tok);
  int code = http.GET();
  if (code != 200) { logLine("Update: HTTP " + String(code)); http.end(); return; }
  int len = http.getSize();
  if (!Update.begin(len > 0 ? (size_t)len : UPDATE_SIZE_UNKNOWN)) { logLine("Update: Update.begin fehlgeschlagen"); http.end(); return; }
  WiFiClient* stream = http.getStreamPtr();
  uint8_t buf[1460];
  size_t total = 0;
  uint32_t last = millis();
  while (http.connected() && (len < 0 || total < (size_t)len)) {
    size_t avail = stream->available();
    if (avail) {
      int n = stream->readBytes(buf, avail > sizeof(buf) ? sizeof(buf) : avail);
      if (n > 0) { Update.write(buf, (size_t)n); total += (size_t)n; last = millis(); }
    } else {
      delay(2);
      if (millis() - last > 15000) break;
    }
  }
  http.end();
  bool ok = (total > 0) && Update.end(true);
  logLine(String("Firmware-Update ") + (ok ? "erfolgreich" : "fehlgeschlagen") + " (" + String((unsigned long)total) + " B)");
  if (ok) {
    g_updSeen = (uint32_t)time(nullptr) + 30;
    File f = LittleFS.open("/upd_seen.txt", "w");
    if (f) { f.print(g_updSeen); f.close(); }
    delay(500);
    ESP.restart();
  }
}

// ---------------------------------------------------------------- Setup

// WLAN-Zugang kommt aus der LittleFS-Config (wifi.ssid / wifi.pass).
// Compile-Zeit-Werte (secrets.h oder -DZO_WIFI_SSID/-DZO_WIFI_PASS) sind nur ein
// Fallback fuer lokale Builds und werden beim ersten Start in die Config uebernommen.
// Ein oeffentliches Firmware-Image braucht damit keine Zugangsdaten mehr zu enthalten.
static String wifiCfg(const char* key) {
  JsonVariantConst w = g_cfg.as<JsonVariantConst>()["wifi"];
  if (!w.is<JsonObjectConst>()) return "";
  return String(w[key] | "");
}

static void migrateWifiConfig() {
  if (wifiCfg("ssid").length() == 0 && strlen(ZO_WIFI_SSID) > 0) {
    JsonObject w = g_cfg["wifi"].to<JsonObject>();
    w["ssid"] = ZO_WIFI_SSID;
    w["pass"] = ZO_WIFI_PASS;
    saveCfgFile();
    g_cfgMasked = maskedConfig();
    logLine("WLAN-Zugang in config.json uebernommen");
  }
}

static void startWifiPortal() {
  WiFi.mode(WIFI_AP);
  WiFi.softAP("ZEN-ONE-Setup");
  logLine(String("WLAN-Setup-AP aktiv: SSID ZEN-ONE-Setup, http://") + WiFi.softAPIP().toString() + "/wifi");
}

static void startWifi() {
  String ssid = wifiCfg("ssid");
  String pass = wifiCfg("pass");
  if (ssid.length() == 0) {
    Serial.println("WLAN: keine Zugangsdaten in config.json -> Setup-AP");
    startWifiPortal();
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);   // kein WLAN-Energiesparen: schnellere Antworten, stabilere Verbindung
  WiFi.begin(ssid.c_str(), pass.c_str());
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) {
    delay(300);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("WiFi OK, IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("WLAN-Verbindung fehlgeschlagen -> Setup-AP");
    startWifiPortal();
  }
}

// ---------------------------------------------------------------- WLAN-Setup (/wifi, /api/wifi)
static void h_wifi_form() {
  String ssid = wifiCfg("ssid");
  String html = F("<!doctype html><html lang='de'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>ZEN ONE - WLAN</title>"
    "<style>body{font:15px system-ui;background:#0e1116;color:#e6edf3;padding:18px}h2{font-weight:600}"
    "label{display:block;margin:12px 0 4px}input,button{font:inherit;padding:10px;width:100%;box-sizing:border-box;border-radius:8px;border:1px solid #2b3440;background:#0b0e13;color:#e6edf3}"
    "button{background:#4ade80;color:#0b0e13;border:0;font-weight:600;margin-top:16px}</style></head><body>"
    "<h2>WLAN einrichten</h2><form method='POST' action='/api/wifi'>"
    "<label>WLAN-Name (SSID)</label><input name='ssid' value='");
  html += ssid;
  html += F("' required><label>Passwort</label><input name='pass' type='password'>"
    "<button type='submit'>Speichern &amp; neu starten</button></form></body></html>");
  g_server->send(200, "text/html; charset=utf-8", html);
}

static void h_wifi_save() {
  addCors();
  if (g_server->method() == HTTP_OPTIONS) { g_server->send(204); return; }
  if (g_server->method() != HTTP_POST) { sendJson(405, "{\"ok\":false,\"error\":\"method not allowed\"}"); return; }
  String ssid = g_server->hasArg("ssid") ? g_server->arg("ssid") : "";
  String pass = g_server->hasArg("pass") ? g_server->arg("pass") : "";
  if (ssid.length() == 0) {
    JsonDocument d;
    if (!deserializeJson(d, g_server->arg("plain"))) {
      ssid = String(d["ssid"] | "");
      pass = String(d["pass"] | "");
    }
  }
  ssid.trim();
  if (ssid.length() == 0) { sendJson(400, "{\"ok\":false,\"error\":\"ssid fehlt\"}"); return; }
  JsonObject w = g_cfg["wifi"].to<JsonObject>();
  w["ssid"] = ssid;
  w["pass"] = pass;
  saveCfgFile();
  g_cfgMasked = maskedConfig();
  logLine("WLAN-Zugang gespeichert: " + ssid);
  g_server->send(200, "text/html; charset=utf-8",
    "<!doctype html><meta charset='utf-8'><body style='font:15px system-ui;background:#0e1116;color:#e6edf3;padding:18px'>Gespeichert - Geraet startet neu.</body>");
  g_restartAt = millis() + 900;
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println();
  Serial.println("Zendure One ESP32-S3 startet");

  if (!LittleFS.begin(true)) {
    Serial.println("LittleFS Mount fehlgeschlagen");
  }
  initDays();
  loadConfig();
  migrateWifiConfig();
  loadRegConfig();
  g_mqHasDevices = mqttHasDevices();
  loadStateJson();
  {
    File f = LittleFS.open("/upd_seen.txt", "r");
    if (f) { g_updSeen = (uint32_t)f.readString().toInt(); f.close(); }
  }
  loadStats();
  loadsBoot();
  loadsPrune(time(nullptr));
  g_cfgMasked = maskedConfig();
  logLine("Config geladen, Geräte: " + String(g_cfg["devices"].as<JsonArray>().size()));

  configTzTime("CET-1CEST,M3.5.0,M10.5.0/3", "pool.ntp.org");
  startWifi();

  g_server = new WebServer(80);
  g_server->on("/", h_root);
  g_server->on("/api/health", h_health);
  g_server->on("/api/state", h_state);
  g_server->on("/api/config", h_config);
  g_server->on("/wifi", HTTP_GET, h_wifi_form);
  g_server->on("/api/wifi", h_wifi_save);
  g_server->on("/api/log", h_log);
  g_server->on("/api/diagnostics", h_diag);
  g_server->on("/api/devices/info", h_devices_info);
  g_server->on("/api/device/info", h_device_info);
  g_server->on("/api/loads/history", h_loads_history);
  g_server->on("/api/test/load", h_test_load);
  g_server->on("/api/buildinfo", h_buildinfo);
  g_server->on("/api/stats", h_stats);
  g_server->on("/api/report", h_report);
  g_server->on("/api/schedule/timeline", h_timeline);
  g_server->on("/api/test/grid", h_testgrid);
  g_server->on("/api/test/device", h_testdevice);
  g_server->on("/api/actions/dryrun", h_dryrun);
  g_server->on("/api/regulation/setpoint", h_setpoint);
  g_server->on("/api/report/verlauf", h_verlauf);
  g_server->on("/api/report/export", h_export);
  g_server->on("/api/app/restart", h_app_restart);
  g_server->on("/api/app/update", h_app_update);
  g_server->on("/api/cloud/devices", h_cloud);
  g_server->on("/api/devices/scan", h_scan);
  g_server->on("/api/update", h_update);
  g_server->on("/api/device/control", h_device_control);
  g_server->on("/api/device/manual", h_device_manual);
  g_server->onNotFound(h_notFound);
  g_server->begin();
  logLine("HTTP-Server läuft auf Port 80");
  logLine(WiFi.status() == WL_CONNECTED ? (String("WLAN verbunden: ") + WiFi.localIP().toString()) : String("WLAN nicht verbunden"));

  ArduinoOTA.setHostname(HOSTNAME);
  ArduinoOTA.setPassword(ZO_OTA_PASSWORD);
  ArduinoOTA.begin();

  runCycle();
  g_lastRun = millis();
}

void loop() {
  if (g_server) g_server->handleClient();
  ArduinoOTA.handle();
  notifyPump();
  mqttTick();
  mqttPollAllTick();
  cloudTick();
  brokerTick();
  loadsTick();
  { static unsigned long lp = 0; if (millis() - lp > 3600000UL) { lp = millis(); loadsPrune(time(nullptr)); } }
  if (g_restartAt && millis() >= g_restartAt) {
    logLine("Neustart nach Config-Änderung");
    delay(100);
    ESP.restart();
  }
  unsigned long interval = g_cfg["regulation"]["intervalMs"] | 4500;
  if (interval < 1000) interval = 1000;
  if (millis() - g_lastRun >= interval) {
    { unsigned long lag = millis() - g_lastRun; if (lag >= interval + interval / 2) dqEvent(1, (int)(lag / interval) - 1); }
    g_lastRun = millis();
    runCycle();
  }
  {
    // WLAN ueberwachen: alle 10 s neu verbinden, nach 3 min ohne WLAN neu starten
    static unsigned long wfDownSince = 0, wfTry = 0;
    if (WiFi.status() != WL_CONNECTED) {
      if (!wfDownSince) { wfDownSince = millis(); logLine("WLAN getrennt"); }
      if (millis() - wfTry > 10000UL) {
        wfTry = millis();
        WiFi.disconnect(false);
        WiFi.reconnect();
      }
      if (millis() - wfDownSince > 180000UL && !g_restartAt) {
        logLine("WLAN seit 3 Minuten weg - Neustart");
        delay(200);
        ESP.restart();
      }
    } else if (wfDownSince) {
      logLine(String("WLAN wieder verbunden nach ") + String((millis() - wfDownSince) / 1000UL) + " s");
      wfDownSince = 0;
    }
  }
}

// Der Loop-Task braucht fuer TLS-Verbindungen (Wetter, Prognose, Cloud) mehr Stack als die 8 KB Standard
SET_LOOP_TASK_STACK_SIZE(20 * 1024);
