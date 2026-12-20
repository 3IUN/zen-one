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
  if (avail) tot["socAvg"] = (float)socSum / avail;
  else tot["socAvg"] = nullptr;
  tot["available"] = avail;
  tot["count"] = count;

  serializeJson(s, g_stateJson);
}

static void runCycle() {
  g_cycleId++;
  time_t nowT = time(nullptr);
  g_lastCycleAt = (unsigned long)nowT * 1000UL + (millis() % 1000);
  readGrid();
  readDevices();
  buildSnapshot();
  String line = "Netzsaldo: " + String(g_gridPower) + " W | Ist-Summe: 0 W | Regelsignal: 0 W | Ladekorrektur: 0 W";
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
  loadConfig();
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
