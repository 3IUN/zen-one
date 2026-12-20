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
// WLAN-Zugang: secrets.h (nicht im Repo) oder -DZO_WIFI_SSID/-DZO_WIFI_PASS.

#include <WiFi.h>
#include <WebServer.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <ArduinoOTA.h>
#include <math.h>
#include <time.h>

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
#define ZO_VERSION "0.1.0-dev"
#endif

static const char* APP_NAME = "zendure-one";
static const char* HOSTNAME = "zendure-one-esp32";

// Vorwärtsdeklarationen für automatisch erzeugte Funktionsprototypen
struct StatBucket;
struct DayStat;

// ---------------------------------------------------------------- Log-Ring
static const int LOG_LINES = 80;
static String g_log[LOG_LINES];
static unsigned long g_logSeq[LOG_LINES];
static unsigned long g_logNext = 1;
static int g_logIdx = 0;

static void logLine(const String& s) {
  g_log[g_logIdx] = s;
  g_logSeq[g_logIdx] = g_logNext++;
  g_logIdx = (g_logIdx + 1) % LOG_LINES;
  Serial.println(s);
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
  return true;
}

static String maskedConfig() {
  JsonDocument copy;
  copy.set(g_cfg);
  if (copy["ui"]["password"].is<const char*>()) copy["ui"]["password"] = "***";
  if (copy["broker"]["password"].is<const char*>()) copy["broker"]["password"] = "***";
  if (copy["notify"]["signal"]["apikey"].is<const char*>()) copy["notify"]["signal"]["apikey"] = "***";
  if (copy["notify"]["whatsapp"]["apikey"].is<const char*>()) copy["notify"]["whatsapp"]["apikey"] = "***";
  if (copy["forecast"]["solcastKey"].is<const char*>()) copy["forecast"]["solcastKey"] = "***";
  if (copy["cloud"]["appToken"].is<const char*>()) copy["cloud"]["appToken"] = "***";
  String out;
  serializeJson(copy, out);
  return out;
}

// ---------------------------------------------------------------- Geräte-Live
#define MAX_DEV 8
struct DevLive {
  bool available = false;
  int soc = 0;
  int socLimit = -1;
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
};
static DevLive g_live[MAX_DEV];

static int g_gridPower = 0;
static bool g_gridOnline = false;
static unsigned long g_cycleId = 0;
static unsigned long g_lastCycleAt = 0;
static unsigned long g_lastRun = 0;
static unsigned long g_restartAt = 0;
static String g_stateJson = "{}";

// ---------------------------------------------------------------- Statistik (RAM + LittleFS)
static const int STAT_BUCKETS = 96;   // 24 h à 15 min
struct StatBucket {
  uint32_t ts = 0;
  float sumPv = 0, sumGrid = 0, sumGi = 0, sumGe = 0, sumDis = 0, sumChg = 0, sumHome = 0;
  float socSum = 0, secs = 0;
  int n = 0;
};
static StatBucket g_buckets[STAT_BUCKETS];
static const int MAX_DAYS = 31;
struct DayStat {
  char date[11] = "";
  float sumPv = 0, sumGrid = 0, sumGi = 0, sumGe = 0, sumDis = 0, sumChg = 0, sumHome = 0;
  float secs = 0;
};
static DayStat g_days[MAX_DAYS];
static int g_dayCount = 0;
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
  String k = dateKey(t);
  for (int i = 0; i < g_dayCount; i++) {
    if (String(g_days[i].date) == k) return &g_days[i];
  }
  if (g_dayCount >= MAX_DAYS) {
    for (int i = 1; i < MAX_DAYS; i++) g_days[i - 1] = g_days[i];
    g_dayCount = MAX_DAYS - 1;
  }
  DayStat& d = g_days[g_dayCount++];
  d = DayStat();
  strncpy(d.date, k.c_str(), sizeof(d.date) - 1);
  return &d;
}

static DayStat* findDay(const String& k) {
  for (int i = 0; i < g_dayCount; i++)
    if (String(g_days[i].date) == k) return &g_days[i];
  return nullptr;
}

static void recordSample(time_t now, long pv, long dis, long chg, long grid, float soc, float dtSec) {
  if (now < 1700000000 || dtSec <= 0) return;
  float wPv = (float)pv, wDis = (float)dis, wChg = (float)chg, wGrid = (float)grid;
  long imp = grid > 0 ? grid : 0, exp = grid < 0 ? -grid : 0;
  float wHome = wPv + (float)imp + wDis - (float)exp - wChg;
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
  DayStat* d = dayStatFor(now);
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
    // speichern (Buckets + Tage)
    JsonDocument db;
    JsonArray ba = db.to<JsonArray>();
    for (int i = 0; i < STAT_BUCKETS; i++) {
      StatBucket& x = g_buckets[i];
      if (x.n == 0) continue;
      JsonObject o = ba.add<JsonObject>();
      o["ts"] = x.ts; o["pv"] = x.sumPv; o["g"] = x.sumGrid; o["gi"] = x.sumGi; o["ge"] = x.sumGe;
      o["d"] = x.sumDis; o["c"] = x.sumChg; o["h"] = x.sumHome; o["s"] = x.socSum; o["sec"] = x.secs; o["n"] = x.n;
    }
    File f = LittleFS.open("/stats.json", "w");
    if (f) { serializeJson(db, f); f.close(); }
    JsonDocument dd;
    JsonArray da = dd.to<JsonArray>();
    for (int i = 0; i < g_dayCount; i++) {
      DayStat& x = g_days[i];
      JsonObject o = da.add<JsonObject>();
      o["date"] = x.date; o["pv"] = x.sumPv; o["g"] = x.sumGrid; o["gi"] = x.sumGi; o["ge"] = x.sumGe;
      o["d"] = x.sumDis; o["c"] = x.sumChg; o["h"] = x.sumHome; o["sec"] = x.secs;
    }
    File f2 = LittleFS.open("/daily.json", "w");
    if (f2) { serializeJson(dd, f2); f2.close(); }
  }
}

static void loadStats() {
  g_dayCount = 0;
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
      }
    }
    f.close();
  }
  File f2 = LittleFS.open("/daily.json", "r");
  if (f2) {
    JsonDocument dd;
    if (!deserializeJson(dd, f2)) {
      for (JsonObject o : dd.as<JsonArray>()) {
        if (g_dayCount >= MAX_DAYS) break;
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
    s = DevLive();
    String ip = d["ip"] | "";
    String body;
    bool ok = false;
    if (ip.length() > 0) {
      ok = httpGet("http://" + ip + "/properties/report", body);
    }
    if (!ok) {
      s.available = false;
      idx++;
      continue;
    }
    JsonDocument doc;
    if (deserializeJson(doc, body)) {
      s.available = false;
      idx++;
      continue;
    }
    JsonObject p = doc["properties"].is<JsonObject>() ? doc["properties"].as<JsonObject>() : doc.as<JsonObject>();
    s.serial = doc["sn"] | (p["sn"] | "");
    s.soc = jnum(p["electricLevel"], 0);
    s.socLimit = jnum(p["socLimit"], -1);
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
    s.zenPower = (s.acMode == 2) ? (float)s.outputHomePower : (s.acMode == 1 ? (float)-s.gridInputPower : 0.0f);
    s.available = true;
    idx++;
  }
  for (int i = idx; i < MAX_DEV; i++) g_live[i] = DevLive();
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
  s["forecast"] = nullptr;
  s["forecastError"] = nullptr;
  s["weather"] = nullptr;
  s["sun"] = nullptr;
  JsonObject sched = s["schedule"].to<JsonObject>();
  sched["enabled"] = false;
  sched["windowId"] = nullptr;
  sched["mode"] = "zero";
  JsonObject reg = s["regulation"].to<JsonObject>();
  reg["smoothedOutput"] = nullptr;
  reg["smoothedCharge"] = nullptr;
  reg["dischargeMode"] = "single";
  reg["chargeMode"] = "single";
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
      dis += lv.outputHomePower;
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
    o["target"] = 0;
    o["acMode"] = lv.acMode;
    o["outputLimit"] = nullptr;
    o["smartMode"] = nullptr;
    o["gridReverse"] = lv.gridReverse;
    o["solarPower"] = lv.solarPower;
    o["outputHomePower"] = lv.outputHomePower;
    o["gridInputPower"] = lv.gridInputPower;
    o["outputPackPower"] = lv.outputPackPower;
    o["packInputPower"] = lv.packInputPower;
    o["socSet"] = lv.socSet;
    o["packNum"] = lv.packNum;
    o["lastFull"] = nullptr;
    o["minSoc"] = d["minSoc"] | 10;
    o["maxSoc"] = d["maxSoc"] | 100;
    o["maxOutput"] = d["maxOutput"] | 2400;
    o["maxInputPower"] = d["maxInputPower"] | 2400;
    o["dischargeAllowed"] = d["dischargeAllowed"] | true;
    o["reverse"] = d["reverse"] | true;
    o["inputLimit"] = d["inputLimit"] | 0;
    o["manualActive"] = false;
    o["coldKick"] = false;
    o["capacityKwh"] = d["capacityKwh"] | 0;
    o["gridOffModeConfig"] = d["gridOffMode"] | 0;
    o["gridOffMode"] = lv.gridOffMode;
    o["gridOffPower"] = lv.gridOffPower;
    JsonArray packs = o["packs"].to<JsonArray>();
    (void)packs;
    idx++;
  }
  JsonObject tot = s["totals"].to<JsonObject>();
  tot["pv"] = pv;
  tot["discharge"] = dis;
  tot["charge"] = chg;
  float socAvg = avail ? (float)socSum / avail : 0.0f;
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
  g_cycleId++;
  time_t nowT = time(nullptr);
  g_lastCycleAt = (unsigned long)nowT * 1000UL + (millis() % 1000);
  readGrid();
  readDevices();
  buildSnapshot();
  {
    float dt = (g_lastSampleMs == 0) ? 4.5f : (float)(millis() - g_lastSampleMs) / 1000.0f;
    g_lastSampleMs = millis();
    if (dt < 0.5f) dt = 0.5f;
    if (dt > 60.0f) dt = 60.0f;
    recordSample(time(nullptr), g_lastPv, g_lastDis, g_lastChg, g_gridPower, g_lastSocAvg, dt);
  }
  String line = "Netzsaldo: " + String(g_gridPower) + " W | Ist-Summe: " + String(g_lastDis) + " W | Regelsignal: 0 W | Ladekorrektur: 0 W";
  logLine(line);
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

static void h_root() {
  if (g_server->method() == HTTP_OPTIONS) { addCors(); g_server->send(204); return; }
  addCors();
  if (g_server->method() == HTTP_GET && LittleFS.exists("/index.html")) {
    File f = LittleFS.open("/index.html", "r");
    if (f) {
      g_server->sendHeader("Cache-Control", "no-store");
      g_server->streamFile(f, "text/html; charset=utf-8");
      f.close();
      return;
    }
  }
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
  String out = String("{\"ok\":true,\"name\":\"") + APP_NAME + "\",\"version\":\"" + ZO_VERSION + "\",\"edition\":\"esp32-s3\"}";
  sendJson(200, out);
}

static void h_state() {
  addCors();
  sendJson(200, g_stateJson);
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
  for (int i = 0; i < g_dayCount; i++) {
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
  if (n > 366) n = 366;
  JsonDocument d;
  d["ok"] = true;
  JsonArray devs = d["devices"].to<JsonArray>();
  for (JsonObject dv : g_cfg["devices"].as<JsonArray>()) {
    JsonObject o = devs.add<JsonObject>();
    o["id"] = dv["id"] | "";
    o["label"] = dv["label"] | "";
  }
  d["intervalMs"] = g_cfg["regulation"]["intervalMs"] | 4500;
  JsonArray days = d["days"].to<JsonArray>();
  double tpv = 0, tgi = 0, tge = 0, tch = 0, tdi = 0, tho = 0;
  int start = g_dayCount - n;
  if (start < 0) start = 0;
  for (int i = start; i < g_dayCount; i++) {
    DayStat& x = g_days[i];
    if (x.secs < 1) continue;
    double pv = x.sumPv / 3600000.0, gi = x.sumGi / 3600000.0, ge = x.sumGe / 3600000.0;
    double ch = x.sumChg / 3600000.0, di = x.sumDis / 3600000.0, ho = x.sumHome / 3600000.0;
    tpv += pv; tgi += gi; tge += ge; tch += ch; tdi += di; tho += ho;
    JsonObject o = days.add<JsonObject>();
    o["date"] = x.date;
    o["pv_kwh"] = pv; o["grid_import_kwh"] = gi; o["grid_export_kwh"] = ge;
    o["charge_kwh"] = ch; o["discharge_kwh"] = di; o["home_kwh"] = ho;
    o["soc_min"] = nullptr; o["soc_max"] = nullptr;
    if (ho > 0) o["autarky_pct"] = (1.0 - gi / ho) * 100.0;
    else o["autarky_pct"] = nullptr;
    o["samples"] = (int)x.secs;
    o["regel_im_band_pct"] = nullptr; o["regel_median_abw_w"] = nullptr; o["regel_versatz_w"] = nullptr;
  }
  d["hourly"].to<JsonArray>();
  JsonObject tot = d["totals"].to<JsonObject>();
  tot["pv_kwh"] = tpv; tot["grid_import_kwh"] = tgi; tot["grid_export_kwh"] = tge;
  tot["charge_kwh"] = tch; tot["discharge_kwh"] = tdi; tot["home_kwh"] = tho;
  if (tho > 0) tot["autarky_pct"] = (1.0 - tgi / tho) * 100.0;
  else tot["autarky_pct"] = nullptr;
  String out;
  serializeJson(d, out);
  sendJson(200, out);
}

static void h_timeline() {
  addCors();
  JsonDocument d;
  d["ok"] = true;
  d["segments"].to<JsonArray>();
  d["location"] = nullptr;
  d["sun"] = nullptr;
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

static void h_app_restart() {
  addCors();
  sendJson(200, "{\"ok\":true}");
  g_restartAt = millis() + 300;
}

static void h_cloud() {
  addCors();
  sendJson(200, "{\"ok\":false,\"error\":\"Cloud-Import auf dem ESP nicht verfügbar\"}");
}

static void h_update() {
  addCors();
  JsonDocument d;
  d["ok"] = true;
  JsonObject loc = d["local"].to<JsonObject>();
  loc["version"] = ZO_VERSION;
  loc["commit"] = nullptr;
  loc["date"] = nullptr;
  d["remote"] = nullptr;
  d["updateAvailable"] = false;
  d["repo"] = "https://github.com/3IUN/zendure-one";
  String out;
  serializeJson(d, out);
  sendJson(200, out);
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
  if (path.indexOf("..") >= 0 || !LittleFS.exists(path)) {
    g_server->send(404, "text/plain", "not found");
    return;
  }
  File f = LittleFS.open(path, "r");
  if (!f) {
    g_server->send(404, "text/plain", "not found");
    return;
  }
  g_server->sendHeader("Cache-Control", "no-store");
  g_server->streamFile(f, mimeFor(path));
  f.close();
}

// ---------------------------------------------------------------- Setup
static void startWifi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(HOSTNAME);
  if (strlen(ZO_WIFI_SSID) == 0) {
    Serial.println("WLAN: keine Zugangsdaten (secrets.h oder -DZO_WIFI_SSID/-DZO_WIFI_PASS)");
    return;
  }
  WiFi.begin(ZO_WIFI_SSID, ZO_WIFI_PASS);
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
    Serial.println("WLAN-Verbindung fehlgeschlagen");
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println();
  Serial.println("Zendure One ESP32-S3 startet");

  if (!LittleFS.begin(true)) {
    Serial.println("LittleFS Mount fehlgeschlagen");
  }
  setenv("TZ", "CET-1CEST,M3.5.0,M10.5.0/3", 1);
  tzset();
  loadConfig();
  loadStats();
  g_cfgMasked = maskedConfig();
  logLine("Config geladen, Geräte: " + String(g_cfg["devices"].as<JsonArray>().size()));

  configTime(0, 0, "pool.ntp.org");
  startWifi();

  g_server = new WebServer(80);
  g_server->on("/", h_root);
  g_server->on("/api/health", h_health);
  g_server->on("/api/state", h_state);
  g_server->on("/api/config", h_config);
  g_server->on("/api/log", h_log);
  g_server->on("/api/stats", h_stats);
  g_server->on("/api/report", h_report);
  g_server->on("/api/schedule/timeline", h_timeline);
  g_server->on("/api/test/grid", h_testgrid);
  g_server->on("/api/test/device", h_testdevice);
  g_server->on("/api/actions/dryrun", h_dryrun);
  g_server->on("/api/app/restart", h_app_restart);
  g_server->on("/api/cloud/devices", h_cloud);
  g_server->on("/api/update", h_update);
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
  if (g_restartAt && millis() >= g_restartAt) {
    logLine("Neustart nach Config-Änderung");
    delay(100);
    ESP.restart();
  }
  unsigned long interval = g_cfg["regulation"]["intervalMs"] | 4500;
  if (interval < 1000) interval = 1000;
  if (millis() - g_lastRun >= interval) {
    g_lastRun = millis();
    runCycle();
  }
  if (WiFi.status() != WL_CONNECTED && (millis() % 20000) < 50) {
    WiFi.reconnect();
  }
}
