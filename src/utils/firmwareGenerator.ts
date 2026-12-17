import { PhaseMode, VoltageSenseMode, getActivePhaseCount } from './wiringModel';

export interface FirmwareConfig {
  serverIp: string;
  mqttPort: number;
  mqttUser: string;
  mqttPass: string;
  deviceId: string;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
  relayActiveHigh: boolean;
  relayLogicMode?: 0 | 1 | 2;
}

export function sanitizeCppString(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, '');
}

export function generateEsp32Firmware(cfg: FirmwareConfig): string {
  const phaseCount = getActivePhaseCount(cfg.phaseMode);
  const defaultRelayMode = cfg.relayLogicMode ?? (cfg.relayActiveHigh ? 0 : 1);
  const defaultZmptScale = cfg.voltageSenseMode === '5v_divider' ? '0.680f' : '0.340f';

  const host = sanitizeCppString(cfg.serverIp.trim() || '185.43.33.11');
  const user = sanitizeCppString(cfg.mqttUser.trim() || 'silentsho_admin');
  const pass = sanitizeCppString(cfg.mqttPass.trim());
  const devId = sanitizeCppString(cfg.deviceId.trim() || 'silentsho-01');

  return `/*
 * ==============================================================================
 * SilentSho Pro v8 — ESP32 Commercial Controller
 * (Open-Drain Hi-Z 2TY Relay Driver + 60s Bench Test + Multi-WiFi 4 Profiles +
 *  Non-Blocking Async Scan + Dual Wireless OTA + Remote Server Pull OTA)
 * ==============================================================================
 * ویژگی‌های کلیدی نسخه ۸:
 *   1) درایور سه‌حالته رله روی GPIO23 با حالت پیش‌فرض Open-Drain Hi-Z برای ماژول 2TY PNP:
 *      - حل قطعی مشکل نیمه‌روشن ماندن LEDهای ماژول رله ۵ ولت و عمل نکردن کنتاکتور.
 *      - پشتیبانی از دکمه تست ۶۰ ثانیه‌ای رله (TEST_60S) بدون نیاز به وصل برق ۲۲۰ ولت.
 *   2) مدیریت هوشمند چند وای‌فای (تا ۴ مودم در NVS) + چرخش خودکار ۶.۵ ثانیه‌ای + حذف/انتخاب دستی.
 *   3) حذف کامل فیلدهای IP/یوزر/پسورد سرور MQTT از صفحه /tech برد (ثابت و امن داخل فریمور).
 *   4) اصلاح mDNS (WiFi.setHostname قبل از begin + سرویس http) + لینک مستقیم آی‌پی محلی.
 *   5) پایداری همیشه-آنلاین سرور: کلاینت TCP مجزا برای MQTT، انتشار فقط روی هسته ۱،
 *      اسکن غیرمسدودکننده وای‌فای، کالیبراسیون بدون اختلاف فاز مزاحم و عدم نوسان ۲ ثانیه‌ای.
 *   6) آپدیت بی‌سیم دوگانه: از شبکه محلی (/update با نوار پیشرفت و ArduinoOTA) + از سرور مرکزی.
 * ==============================================================================
 */

#include <WiFi.h>
#include <WiFiClient.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <Update.h>
#include <ArduinoOTA.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Preferences.h>
#include <HTTPClient.h>
#include <MD5Builder.h>
#include <esp_system.h>
#include <time.h>
#include <sys/time.h>
#include <vector>
#include <math.h>

// تعریف ساختارها در بالاترین نقطه فایل (الزامی برای پیش‌پردازنده Arduino IDE)
struct MinerInfo {
  String ip;
  String brand;
  String model;
  String firmware;
  String mac;
  float hashrateTH;
  float hashrateAvgTH;
  float tempMin;
  float tempMax;
  float chipTempMax;
  float pcbTempMax;
  int fanRpmMax;
  int fanCount;
  int fanRpms[6];
  float psuVin;
  float psuVout;
  float psuIin;
  float psuIout;
  float psuPowerW;
  String pool;
  String poolUser;
  uint32_t uptimeSec;
  uint32_t accepted;
  uint32_t rejected;
  uint32_t hwErrors;
  bool online;
  uint8_t proto;
};

struct ScheduleRule {
  bool enabled;
  String id;
  String name;
  uint8_t kind;    // 0: daily | 1: weekly | 2: date_range
  uint8_t action;  // 0: cut_window (قطع در بازه) | 1: run_window (فقط در بازه روشن)
  uint8_t daysMask;
  uint16_t startMin;
  uint16_t endMin;
  uint32_t startEpoch;
  uint32_t endEpoch;
};

struct ProxyJob {
  String reqId;
  String ip;
  String method;
  String path;
  String contentType;
  String authUser;
  String authPass;
  String cookie;
  String bodyB64;
};

struct WifiProfile {
  String ssid;
  String pass;
};

void inspectMiner(const String& ip, MinerInfo& out, String& richJsonOut);
void publishTelemetry(bool force);
void publishMinersJson();
void postRichMinersToServer(const String& richJson);
void startAsyncWifiScan(bool force);
void serviceAsyncWifiScan();
bool performRemoteServerOta(const String& binUrl, const String& expectedMd5);

// ================= تنظیمات پین‌های سخت‌افزاری =================
#define RELAY_PIN        23
#define MAX_WIFI_PROFILES 4
#define DEFAULT_RELAY_MODE ${defaultRelayMode} // 0: Open-Drain Hi-Z 2TY | 1: Active-LOW | 2: Active-HIGH

#define LED_PIN          2
#define LED_ON           HIGH
#define LED_OFF          LOW

#define ONE_WIRE_BUS     4
#define BTN_BOOT_PIN     0   // دکمه BOOT روی خود برد ESP32
#define BTN_PORTAL_PIN   14  // دکمه خارجی اختیاری

#define ZMPT_L1_PIN      34
#define ZMPT_L2_PIN      35
#define ZMPT_L3_PIN      32

// ================= تنظیمات پیش‌فرض سرور تجاری و MQTT =================
#define DEFAULT_MQTT_HOST   "${host}"
#define DEFAULT_MQTT_PORT   ${cfg.mqttPort || 1883}
#define DEFAULT_WEB_PORT    3000
#define DEFAULT_MQTT_USER   "${user}"
#define DEFAULT_MQTT_PASS   "${pass}"
#define DEFAULT_DEVICE_ID   "${devId}"
#define DEFAULT_PHASE_COUNT ${phaseCount} // 1: تک‌فاز | 2: دوفاز | 3: سه‌فاز
#define DEFAULT_AP_SSID     "SilentSho-Pro-Setup"
#define DEFAULT_AP_PASS     "" // خالی = بدون رمز؛ یا حداقل ۸ کاراکتر

// ================= کدهای الگوی وضعیت LED آبی روی برد (GPIO2) =================
#define LED_AP_ONLY        0  // چشمک متناوب سریع: منتظر تنظیم وای‌فای روی 192.168.4.1
#define LED_WIFI_WAIT      1  // ۳ چشمک: در حال تلاش اتصال به مودم
#define LED_MQTT_ERR       2  // ۲ چشمک: وای‌فای وصل است اما به MQTT سرور نرسیده
#define LED_THERMAL_LOCK   3  // چشمک آرام متوازن: قفل دما (نیاز به رفع ایراد و دستور کاربر)
#define LED_VOLT_LOCK      4  // ۴ چشمک پشت سر هم: قفل ولتاژ / شمارش معکوس پایداری
#define LED_DELAY_WAIT     5  // چشمک کوتاه مداوم: تاخیر استارتاپ
#define LED_SENSOR_ERR     6  // خطای سنسور دما
#define LED_OK_RELAY_ON    7  // تقریباً ثابت روشن: همه‌چیز وصل و رله روشن
#define LED_OK_RELAY_OFF   8  // تک‌چشمک هر ۲ ثانیه: همه‌چیز وصل و رله خاموش

// ================= بافر چرخشی لاگ زنده داخل ESP32 =================
#define LOG_CAP 45
String logRing[LOG_CAP];
uint8_t logWriteIdx = 0;
uint8_t logCount = 0;
SemaphoreHandle_t stateMutex;
QueueHandle_t proxyQueue = NULL;

void addLog(const String& msg) {
  uint32_t sec = millis() / 1000UL;
  uint32_t mins = sec / 60UL;
  uint32_t remS = sec % 60UL;
  char ts[16];
  snprintf(ts, sizeof(ts), "[%02lu:%02lu] ", (unsigned long)mins, (unsigned long)remS);
  String line = String(ts) + msg;
  Serial.println(line);
  if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(50))) {
    logRing[logWriteIdx] = line;
    logWriteIdx = (logWriteIdx + 1) % LOG_CAP;
    if (logCount < LOG_CAP) logCount++;
    xSemaphoreGive(stateMutex);
  }
}

String getResetReasonText() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:  return "Power-On (روشن شدن عادی)";
    case ESP_RST_SW:       return "Software Reset (ریست نرم‌افزاری)";
    case ESP_RST_PANIC:    return "Panic / Crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:      return "Watchdog Reset";
    case ESP_RST_BROWNOUT: return "Brownout (افت ولتاژ تغذیه USB/بردبرد!)";
    case ESP_RST_EXT:      return "External RST Pin";
    default:               return "Other";
  }
}

// ================= اشیای سراسری =================
Preferences prefs;
OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature ds18b20(&oneWire);
DeviceAddress tempAddr;
bool hasTempAddr = false;

WiFiClient mqttNetClient;
PubSubClient mqtt(mqttNetClient);
WebServer webServer(80);

// تنظیمات ثابت سرور مرکزی (غیرقابل دستکاری از /tech)
const char* const cfgMqttHost = DEFAULT_MQTT_HOST;
const uint16_t cfgMqttPort = DEFAULT_MQTT_PORT;
const char* const cfgMqttUser = DEFAULT_MQTT_USER;
const char* const cfgMqttPass = DEFAULT_MQTT_PASS;

// تنظیمات ذخیره‌شونده در NVS
char cfgWifiSsid[48] = "";
char cfgWifiPass[64] = "";
std::vector<WifiProfile> wifiProfiles;
int activeWifiIdx = 0;
unsigned long wifiSlotStartMs = 0;
String wifiListJsonStored = "[]";

char cfgApSsid[33] = DEFAULT_AP_SSID;
char cfgApPass[65] = DEFAULT_AP_PASS;
char cfgDeviceId[36] = DEFAULT_DEVICE_ID;
char cfgMinerUser[36] = "root";
char cfgMinerPass[48] = "root";

uint8_t phaseCount = DEFAULT_PHASE_COUNT;
uint8_t relayLogicMode = DEFAULT_RELAY_MODE; // 0: Hi-Z 2TY | 1: Active-LOW | 2: Active-HIGH
uint8_t powerMode = 0;                       // 0: خاموش | 1: روشن | 2: حافظه‌دار
uint16_t powerOnDelaySec = 5;
uint32_t offlineCutSec = 0;
int32_t tzOffsetSec = 12600;                 // UTC+3:30 (تهران)

bool tempProtEnabled = true;
int16_t tempLimitDeci = 700;                 // 70.0 °C
int16_t tempOffsetDeci = 0;
uint8_t overheatStrikesLimit = 3;

bool voltProtEnabled = true;
float voltMinLimit = 185.0f;
float voltMaxLimit = 250.0f;
uint16_t voltRestoreSec = 15;                // مدت پایداری ولتاژ قبل از وصل خودکار مجدد (ثانیه)
float zmptScale[3] = { ${defaultZmptScale}, ${defaultZmptScale}, ${defaultZmptScale} };

// وضعیت‌های لحظه‌ای
uint8_t g_ledMode = LED_AP_ONLY;
uint8_t g_ledStep = 0;
unsigned long g_lastLedTickMs = 0;

bool relayState = false;
bool savedRelayMemory = false;
bool thermalLockout = false;
bool voltLockout = false;
bool voltWasAutoCut = false;
bool manualOffOverride = false;
unsigned long relayBenchTestUntilMs = 0;
String voltLockReason = "";
unsigned long voltStableSinceMs = 0;
uint16_t voltStableRemSec = 0;

bool mqttVerifiedOnce = false;
volatile bool mqttIsUpForCore0 = false;
bool prevMqttConnected = false;
uint32_t mqttDropCount = 0;
String lastCmdNote = "";
bool startupApplied = false;
bool startupDelayPending = false;
unsigned long startupOnAtMs = 0;
unsigned long serverDisconnectMs = 0;
bool offlineCutTriggered = false;
int lastMqttStateCode = -99;

float rawTemp = 0.0f;
float currentTemp = 0.0f;
bool sensorValid = false;
uint8_t sensorErrorCount = 0;
uint8_t overheatStrikeCount = 0;
unsigned long lastTempReqMs = 0;
unsigned long tempConvStartMs = 0;
bool tempConvActive = false;

float phaseVoltages[3] = { 0.0f, 0.0f, 0.0f };
float phaseMeanMv[3] = { 0.0f, 0.0f, 0.0f };
float phaseVrmsMv[3] = { 0.0f, 0.0f, 0.0f };
uint8_t currentPhaseScanIdx = 0;
unsigned long lastVoltSampleMs = 0;
unsigned long lastTelemetryMs = 0;
unsigned long lastMqttReconnectMs = 0;
unsigned long lastWifiAttemptMs = 0;
unsigned long lastLocationCheckinMs = 0;
unsigned long lastScheduleEvalMs = 0;
volatile bool firstLocationSent = false;
bool ntpStarted = false;
uint8_t wifiFailAttempts = 0;
uint8_t voltBadStrikes = 0;
bool mdnsStarted = false;
bool arduinoOtaStarted = false;

bool wifiScanInProgress = false;
unsigned long wifiScanStartedMs = 0;
String cachedWifiScanJson = "[]";
String cachedNearbyApsJson = "[]";

volatile bool otaInProgress = false;
volatile bool pendingMinersMqttPublish = false;
String pendingOtaUrl = "";
String pendingOtaMd5 = "";

String schedJsonStored = "[]";
std::vector<ScheduleRule> schedules;
bool schedForcesOff = false;
String schedActiveLabel = "";
bool prevSchedInCut = false;
bool prevSchedInRun = false;

std::vector<MinerInfo> discoveredMiners;
volatile int discoveredMinersCount = 0;
volatile bool scanRequestedNow = false;
unsigned long lastFullScanMs = 0;

String topicTelemetry, topicMiners, topicStatus, topicOtaProgress, topicCmdRelay, topicCmdConfig, topicCmdMiner, topicCmdSchedule, topicCmdTime, topicCmdProxy, topicCmdOta;

// ================= ابزارهای زمان و تقویم =================
void syncClockEpoch(uint32_t epochUtc, int32_t newTzOffsetSec) {
  if (newTzOffsetSec >= -43200 && newTzOffsetSec <= 50400) {
    tzOffsetSec = newTzOffsetSec;
  }
  if (epochUtc > 1700000000UL) {
    struct timeval tv;
    tv.tv_sec = (time_t)epochUtc;
    tv.tv_usec = 0;
    settimeofday(&tv, NULL);
  }
}

uint32_t getCurrentUtcEpoch() {
  time_t nowSec = time(NULL);
  return (nowSec > 1700000000L) ? (uint32_t)nowSec : 0UL;
}

void parseSchedulesJson(const String& jsonStr) {
  schedules.clear();
  JsonDocument doc;
  if (deserializeJson(doc, jsonStr)) return;
  JsonArray arr = doc.is<JsonArray>() ? doc.as<JsonArray>() : doc["schedules"].as<JsonArray>();
  if (arr.isNull()) return;
  for (JsonObject obj : arr) {
    if (schedules.size() >= 8) break;
    ScheduleRule r;
    r.enabled = obj["enabled"] | true;
    r.id = obj["id"] | String(schedules.size() + 1);
    r.name = obj["name"] | "";
    String kindStr = obj["kind"] | "daily";
    r.kind = (kindStr == "weekly") ? 1 : (kindStr == "date_range") ? 2 : 0;
    String actStr = obj["action"] | "cut_window";
    r.action = (actStr == "run_window" || actStr == "on") ? 1 : 0;
    r.daysMask = obj["daysMask"] | 0x7F;
    r.startMin = (uint16_t)constrain((int)(obj["startMin"] | 0), 0, 1439);
    r.endMin = (uint16_t)constrain((int)(obj["endMin"] | 0), 0, 1439);
    r.startEpoch = obj["startEpoch"] | 0UL;
    r.endEpoch = obj["endEpoch"] | 0UL;
    schedules.push_back(r);
  }
}

// ================= کنترل رله (Open-Drain Hi-Z 2TY / Active-LOW / Active-HIGH) =================
bool isBenchTestActive() {
  return (relayBenchTestUntilMs > 0 && (long)(relayBenchTestUntilMs - millis()) > 0);
}

uint16_t getBenchTestRemSec() {
  if (!isBenchTestActive()) return 0;
  return (uint16_t)((relayBenchTestUntilMs - millis() + 999UL) / 1000UL);
}

void applyRelayPin(bool on) {
  if (relayLogicMode == 0) {
    // Open-Drain Hi-Z: جلوگیری از نشت ۵ ولت ماژول 2TY PNP به پین ۳.۳ ولت ESP32 هنگام خاموشی
    if (on) {
      pinMode(RELAY_PIN, OUTPUT);
      digitalWrite(RELAY_PIN, LOW);
    } else {
      digitalWrite(RELAY_PIN, HIGH);
      pinMode(RELAY_PIN, INPUT);
    }
  } else if (relayLogicMode == 1) {
    pinMode(RELAY_PIN, OUTPUT);
    digitalWrite(RELAY_PIN, on ? LOW : HIGH);
  } else {
    pinMode(RELAY_PIN, OUTPUT);
    digitalWrite(RELAY_PIN, on ? HIGH : LOW);
  }
}

void setRelay(bool on, bool persistMemory) {
  bool bench = isBenchTestActive();
  if (on && (thermalLockout || (!bench && voltLockout) || schedForcesOff)) {
    on = false;
  }
  bool changed = (relayState != on);
  relayState = on;
  applyRelayPin(on);
  if (changed) {
    addLog(on ? "Relay -> ON (روشن)" : "Relay -> OFF (خاموش)");
  }
  if (persistMemory && powerMode == 2 && !bench) {
    prefs.begin("silentsho", false);
    prefs.putBool("lastRelay", relayState);
    prefs.end();
  }
}

// ================= مدیریت چند وای‌فای (تا ۴ شبکه با Failover خودکار) =================
void syncActiveWifiChars() {
  if (wifiProfiles.empty()) {
    activeWifiIdx = 0;
    cfgWifiSsid[0] = '\\0';
    cfgWifiPass[0] = '\\0';
    return;
  }
  if (activeWifiIdx < 0 || activeWifiIdx >= (int)wifiProfiles.size()) activeWifiIdx = 0;
  strlcpy(cfgWifiSsid, wifiProfiles[activeWifiIdx].ssid.c_str(), sizeof(cfgWifiSsid));
  strlcpy(cfgWifiPass, wifiProfiles[activeWifiIdx].pass.c_str(), sizeof(cfgWifiPass));
}

void parseWifiProfilesJson(const String& jsonStr) {
  wifiProfiles.clear();
  JsonDocument doc;
  if (deserializeJson(doc, jsonStr)) return;
  JsonArray arr = doc.as<JsonArray>();
  if (arr.isNull()) return;
  for (JsonObject o : arr) {
    if (wifiProfiles.size() >= MAX_WIFI_PROFILES) break;
    String s = o["ssid"] | "";
    s.trim();
    if (s.length() == 0) continue;
    WifiProfile p;
    p.ssid = s;
    p.pass = o["pass"] | "";
    wifiProfiles.push_back(p);
  }
}

String serializeWifiProfilesJson() {
  JsonDocument doc;
  JsonArray arr = doc.to<JsonArray>();
  for (const auto& p : wifiProfiles) {
    JsonObject o = arr.add<JsonObject>();
    o["ssid"] = p.ssid;
    o["pass"] = p.pass;
  }
  String out;
  serializeJson(doc, out);
  return out;
}

int findWifiProfileIndex(const String& ssid) {
  for (size_t i = 0; i < wifiProfiles.size(); i++) {
    if (wifiProfiles[i].ssid == ssid) return (int)i;
  }
  return -1;
}

void upsertWifiProfile(const String& ssid, const String& pass, bool makeActive) {
  String s = ssid;
  s.trim();
  if (s.length() == 0) return;
  int idx = findWifiProfileIndex(s);
  if (idx >= 0) {
    if (pass.length() > 0 || wifiProfiles[idx].pass.length() == 0) {
      wifiProfiles[idx].pass = pass;
    }
    if (makeActive) activeWifiIdx = idx;
  } else {
    if (wifiProfiles.size() >= MAX_WIFI_PROFILES) {
      wifiProfiles.erase(wifiProfiles.begin());
      if (activeWifiIdx > 0) activeWifiIdx--;
    }
    WifiProfile p;
    p.ssid = s;
    p.pass = pass;
    wifiProfiles.push_back(p);
    if (makeActive) activeWifiIdx = (int)wifiProfiles.size() - 1;
  }
  wifiListJsonStored = serializeWifiProfilesJson();
  syncActiveWifiChars();
}

bool removeWifiProfileByIndex(int idx) {
  if (idx < 0 || idx >= (int)wifiProfiles.size()) return false;
  wifiProfiles.erase(wifiProfiles.begin() + idx);
  if (activeWifiIdx >= (int)wifiProfiles.size()) activeWifiIdx = 0;
  wifiListJsonStored = serializeWifiProfilesJson();
  syncActiveWifiChars();
  return true;
}

// ================= موتور بدون‌توقف LED آبی روی برد (GPIO2) =================
void syncLedMode() {
  if (wifiProfiles.empty() && strlen(cfgWifiSsid) == 0) g_ledMode = LED_AP_ONLY;
  else if (WiFi.status() != WL_CONNECTED) g_ledMode = LED_WIFI_WAIT;
  else if (!mqtt.connected()) g_ledMode = LED_MQTT_ERR;
  else if (thermalLockout) g_ledMode = LED_THERMAL_LOCK;
  else if (voltLockout && !isBenchTestActive()) g_ledMode = LED_VOLT_LOCK;
  else if (startupDelayPending) g_ledMode = LED_DELAY_WAIT;
  else if (!sensorValid && sensorErrorCount >= 5) g_ledMode = LED_SENSOR_ERR;
  else g_ledMode = relayState ? LED_OK_RELAY_ON : LED_OK_RELAY_OFF;
}

void serviceLed() {
  unsigned long now = millis();
  if (now - g_lastLedTickMs < 50) return;
  g_lastLedTickMs = now;
  g_ledStep = (g_ledStep + 1) % 40; // سیکل ۲ ثانیه‌ای

  bool on = false;
  switch (g_ledMode) {
    case LED_AP_ONLY:      on = (g_ledStep % 4 < 2); break;
    case LED_WIFI_WAIT:    on = (g_ledStep == 0 || g_ledStep == 4 || g_ledStep == 8); break;
    case LED_MQTT_ERR:     on = (g_ledStep == 0 || g_ledStep == 5); break;
    case LED_THERMAL_LOCK: on = ((g_ledStep / 10) % 2 == 0); break;
    case LED_VOLT_LOCK:    on = (g_ledStep < 4 || (g_ledStep >= 8 && g_ledStep < 12) || (g_ledStep >= 16 && g_ledStep < 20) || (g_ledStep >= 24 && g_ledStep < 28)); break;
    case LED_DELAY_WAIT:   on = (g_ledStep % 8 < 2); break;
    case LED_SENSOR_ERR:   on = (g_ledStep < 12 || (g_ledStep >= 18 && g_ledStep < 21)); break;
    case LED_OK_RELAY_ON:  on = (g_ledStep < 37); break;
    case LED_OK_RELAY_OFF: on = (g_ledStep < 2); break;
  }
  digitalWrite(LED_PIN, on ? LED_ON : LED_OFF);
}

// ================= ذخیره و بارگذاری تنظیمات NVS =================
void refreshTopics() {
  String prefix = "silentsho/" + String(cfgDeviceId);
  topicTelemetry   = prefix + "/telemetry";
  topicMiners      = prefix + "/miners";
  topicStatus      = prefix + "/status";
  topicOtaProgress = prefix + "/ota";
  topicCmdRelay    = prefix + "/cmd/relay";
  topicCmdConfig   = prefix + "/cmd/config";
  topicCmdMiner    = prefix + "/cmd/miner";
  topicCmdSchedule = prefix + "/cmd/schedule";
  topicCmdTime     = prefix + "/cmd/time";
  topicCmdProxy    = prefix + "/cmd/proxy";
  topicCmdOta      = prefix + "/cmd/ota";
}

void saveFlag(const char* key, bool val) {
  prefs.begin("silentsho", false);
  prefs.putBool(key, val);
  prefs.end();
}

void loadSettings() {
  prefs.begin("silentsho", true);
  strlcpy(cfgWifiSsid, prefs.getString("wSsid", "").c_str(), sizeof(cfgWifiSsid));
  strlcpy(cfgWifiPass, prefs.getString("wPass", "").c_str(), sizeof(cfgWifiPass));
  wifiListJsonStored = prefs.getString("wifiList", "[]");
  activeWifiIdx = (int)prefs.getUChar("wifiIdx", 0);

  strlcpy(cfgApSsid, prefs.getString("apSsid", DEFAULT_AP_SSID).c_str(), sizeof(cfgApSsid));
  if (strlen(cfgApSsid) == 0) strlcpy(cfgApSsid, DEFAULT_AP_SSID, sizeof(cfgApSsid));
  strlcpy(cfgApPass, prefs.getString("apPass", DEFAULT_AP_PASS).c_str(), sizeof(cfgApPass));
  if (strlen(cfgApPass) > 0 && strlen(cfgApPass) < 8) cfgApPass[0] = '\\0';
  strlcpy(cfgDeviceId, prefs.getString("devId", DEFAULT_DEVICE_ID).c_str(), sizeof(cfgDeviceId));
  strlcpy(cfgMinerUser, prefs.getString("minUser", "root").c_str(), sizeof(cfgMinerUser));
  strlcpy(cfgMinerPass, prefs.getString("minPass", "root").c_str(), sizeof(cfgMinerPass));

  phaseCount = prefs.getUChar("phaseCnt", DEFAULT_PHASE_COUNT);
  if (phaseCount < 1 || phaseCount > 3) phaseCount = 3;
  relayLogicMode = prefs.getUChar("relLogic", DEFAULT_RELAY_MODE);
  if (relayLogicMode > 2) relayLogicMode = DEFAULT_RELAY_MODE;
  powerMode = prefs.getUChar("pwrMode", 0);
  savedRelayMemory = prefs.getBool("lastRelay", false);
  powerOnDelaySec = prefs.getUShort("pwrDelay", 5);
  offlineCutSec = prefs.getUInt("offCut", 0);
  tzOffsetSec = prefs.getInt("tzOff", 12600);

  tempProtEnabled = prefs.getBool("tProt", true);
  tempLimitDeci = prefs.getShort("tLim", 700);
  tempOffsetDeci = prefs.getShort("tOff", 0);
  overheatStrikesLimit = prefs.getUChar("tStrk", 3);
  thermalLockout = prefs.getBool("thLock", false);
  manualOffOverride = prefs.getBool("manOff", false);
  voltWasAutoCut = prefs.getBool("vAutoCut", false);

  voltProtEnabled = prefs.getBool("vProt", true);
  voltMinLimit = prefs.getFloat("vMin", 185.0f);
  voltMaxLimit = prefs.getFloat("vMax", 250.0f);
  voltRestoreSec = prefs.getUShort("vRestSec", 15);
  zmptScale[0] = prefs.getFloat("zSc0", ${defaultZmptScale});
  zmptScale[1] = prefs.getFloat("zSc1", ${defaultZmptScale});
  zmptScale[2] = prefs.getFloat("zSc2", ${defaultZmptScale});
  schedJsonStored = prefs.getString("schedJson", "[]");
  prefs.end();

  parseWifiProfilesJson(wifiListJsonStored);
  if (wifiProfiles.empty() && strlen(cfgWifiSsid) > 0) {
    upsertWifiProfile(String(cfgWifiSsid), String(cfgWifiPass), true);
  } else {
    syncActiveWifiChars();
  }

  parseSchedulesJson(schedJsonStored);
  refreshTopics();
  applyRelayPin(false);
  if (thermalLockout) {
    addLog("Thermal Lockout Restored from NVS (Manual Inspection + Unlock Required)");
  }
}

void saveSettings() {
  wifiListJsonStored = serializeWifiProfilesJson();
  syncActiveWifiChars();
  prefs.begin("silentsho", false);
  prefs.putString("wSsid", cfgWifiSsid);
  prefs.putString("wPass", cfgWifiPass);
  prefs.putString("wifiList", wifiListJsonStored);
  prefs.putUChar("wifiIdx", (uint8_t)max(0, activeWifiIdx));
  prefs.putString("apSsid", cfgApSsid);
  prefs.putString("apPass", cfgApPass);
  prefs.putString("devId", cfgDeviceId);
  prefs.putString("minUser", cfgMinerUser);
  prefs.putString("minPass", cfgMinerPass);
  prefs.putUChar("phaseCnt", phaseCount);
  prefs.putUChar("relLogic", relayLogicMode);
  prefs.putUChar("pwrMode", powerMode);
  prefs.putUShort("pwrDelay", powerOnDelaySec);
  prefs.putUInt("offCut", offlineCutSec);
  prefs.putInt("tzOff", tzOffsetSec);
  prefs.putBool("tProt", tempProtEnabled);
  prefs.putShort("tLim", tempLimitDeci);
  prefs.putShort("tOff", tempOffsetDeci);
  prefs.putUChar("tStrk", overheatStrikesLimit);
  prefs.putBool("thLock", thermalLockout);
  prefs.putBool("manOff", manualOffOverride);
  prefs.putBool("vAutoCut", voltWasAutoCut);
  prefs.putBool("vProt", voltProtEnabled);
  prefs.putFloat("vMin", voltMinLimit);
  prefs.putFloat("vMax", voltMaxLimit);
  prefs.putUShort("vRestSec", voltRestoreSec);
  prefs.putFloat("zSc0", zmptScale[0]);
  prefs.putFloat("zSc1", zmptScale[1]);
  prefs.putFloat("zSc2", zmptScale[2]);
  prefs.putString("schedJson", schedJsonStored);
  prefs.end();
  refreshTopics();
}

// ================= نمونه‌برداری دقیق ولتاژ و تایمر پایداری بازگشت =================
void sampleSingleZmptChannel(uint8_t idx) {
  const uint8_t pins[3] = { ZMPT_L1_PIN, ZMPT_L2_PIN, ZMPT_L3_PIN };
  if (idx >= phaseCount) {
    phaseVoltages[idx] = 0.0f;
    phaseMeanMv[idx] = 0.0f;
    phaseVrmsMv[idx] = 0.0f;
    return;
  }

  uint8_t gpioPin = pins[idx];
  const uint32_t windowMs = 120; // ۶ سیکل کامل برق ۵۰ هرتز
  uint32_t startMs = millis();
  double sumMv = 0.0;
  double sumSqMv = 0.0;
  uint32_t count = 0;

  while (millis() - startMs < windowMs) {
    uint32_t mv = analogReadMilliVolts(gpioPin);
    sumMv += mv;
    sumSqMv += (double)mv * (double)mv;
    count++;
    delayMicroseconds(250);
  }
  if (count < 15) return;

  double meanMv = sumMv / count;
  double variance = (sumSqMv / count) - (meanMv * meanMv);
  if (variance < 0.0) variance = 0.0;
  float vrmsMilli = (float)sqrt(variance);
  float acVolts = vrmsMilli * zmptScale[idx];

  phaseMeanMv[idx] = (float)meanMv;
  phaseVrmsMv[idx] = vrmsMilli;
  phaseVoltages[idx] = (acVolts < 8.0f) ? 0.0f : acVolts;
}

void evaluateVoltageSafety() {
  if (!voltProtEnabled) {
    voltLockout = false;
    voltLockReason = "";
    voltBadStrikes = 0;
    voltStableSinceMs = 0;
    voltStableRemSec = 0;
    return;
  }

  String reason = "";
  for (uint8_t i = 0; i < phaseCount; i++) {
    float v = phaseVoltages[i];
    if (v < 90.0f) {
      reason = "Phase_" + String(i + 1) + "_Loss";
      break;
    } else if (v < voltMinLimit) {
      reason = "UnderVoltage_L" + String(i + 1);
      break;
    } else if (v > voltMaxLimit) {
      reason = "OverVoltage_L" + String(i + 1);
      break;
    }
  }

  unsigned long now = millis();
  bool bench = isBenchTestActive();
  if (reason.length() > 0) {
    voltStableSinceMs = 0;
    if (voltBadStrikes < 5) voltBadStrikes++;
    if (voltBadStrikes >= 3) {
      voltStableRemSec = voltRestoreSec;
      bool shouldRememberAutoCut = (relayState && !bench) ||
        (!startupApplied && (powerMode == 1 || (powerMode == 2 && savedRelayMemory))) ||
        voltWasAutoCut;
      if (shouldRememberAutoCut && !manualOffOverride && !voltWasAutoCut) {
        voltWasAutoCut = true;
        saveFlag("vAutoCut", true);
      }
      if (!voltLockout || voltLockReason != reason) {
        addLog("Voltage Protection Cut: " + reason);
      }
      voltLockout = true;
      voltLockReason = reason;
      if (relayState && !bench) {
        setRelay(false, false);
        publishTelemetry(true);
      }
    }
  } else {
    voltBadStrikes = 0;
    if (voltLockout) {
      if (voltStableSinceMs == 0) {
        voltStableSinceMs = now;
        addLog("Voltage In Range -> Stabilizing for " + String(voltRestoreSec) + "s");
      }
      unsigned long elapsedMs = now - voltStableSinceMs;
      uint32_t reqMs = (uint32_t)voltRestoreSec * 1000UL;
      if (elapsedMs < reqMs) {
        voltStableRemSec = (uint16_t)((reqMs - elapsedMs + 999UL) / 1000UL);
      } else {
        voltStableRemSec = 0;
        voltStableSinceMs = 0;
        voltLockout = false;
        voltLockReason = "";
        addLog("Voltage Stabilized -> Protection Lock Cleared");
        if (voltWasAutoCut && !thermalLockout && !manualOffOverride && !schedForcesOff) {
          voltWasAutoCut = false;
          saveFlag("vAutoCut", false);
          addLog("Voltage Auto-Reconnect Relay ON");
          setRelay(true, false);
        }
        publishTelemetry(true);
      }
    } else {
      voltStableSinceMs = 0;
      voltStableRemSec = 0;
    }
  }
}

void serviceVoltage() {
  unsigned long now = millis();
  if (now - lastVoltSampleMs < 250) return;
  lastVoltSampleMs = now;

  sampleSingleZmptChannel(currentPhaseScanIdx);
  currentPhaseScanIdx = (currentPhaseScanIdx + 1) % phaseCount;
  if (currentPhaseScanIdx == 0) {
    evaluateVoltageSafety();
  }
}

// ================= خواندن غیرمسدودکننده سنسور دما DS18B20 (با قفل دائمی تا رفع ایراد و دستور کاربر) =================
bool clearThermalLockout(bool forceIgnoreHot) {
  float limitC = tempLimitDeci / 10.0f;
  if (!forceIgnoreHot && tempProtEnabled && sensorValid && currentTemp >= limitC) {
    addLog("Cannot clear Thermal Lock: Temp (" + String(currentTemp, 1) + "C) still >= limit (" + String(limitC, 1) + "C)");
    return false;
  }
  thermalLockout = false;
  overheatStrikeCount = 0;
  saveFlag("thLock", false);
  addLog("Thermal Lockout Cleared by User Command");
  return true;
}

void serviceTemperature() {
  unsigned long now = millis();
  if (!tempConvActive && (now - lastTempReqMs >= 2000)) {
    lastTempReqMs = now;
    if (!hasTempAddr) {
      ds18b20.begin();
      hasTempAddr = ds18b20.getAddress(tempAddr, 0);
      if (hasTempAddr) {
        ds18b20.setResolution(tempAddr, 12);
        ds18b20.setWaitForConversion(false);
        addLog("DS18B20 Sensor Detected on GPIO4");
      }
    }
    if (hasTempAddr) {
      ds18b20.requestTemperaturesByAddress(tempAddr);
      tempConvStartMs = now;
      tempConvActive = true;
    } else {
      if (sensorValid || sensorErrorCount == 0) {
        addLog("DS18B20 NOT found on GPIO4 (Check 4.7k pullup / wires)");
      }
      sensorValid = false;
      if (sensorErrorCount < 250) sensorErrorCount++;
    }
  }

  if (tempConvActive && (now - tempConvStartMs >= 800)) {
    tempConvActive = false;
    float t = ds18b20.getTempC(tempAddr);
    if (t == DEVICE_DISCONNECTED_C || t < -45.0f || t > 125.0f || fabs(t - 85.0f) < 0.01f) {
      sensorValid = false;
      hasTempAddr = false;
      if (sensorErrorCount < 250) sensorErrorCount++;
    } else {
      sensorValid = true;
      sensorErrorCount = 0;
      rawTemp = t;
      currentTemp = rawTemp + (tempOffsetDeci / 10.0f);

      if (tempProtEnabled) {
        float limitC = tempLimitDeci / 10.0f;
        if (currentTemp >= limitC) {
          if (overheatStrikeCount < 250) overheatStrikeCount++;
          if (overheatStrikeCount >= overheatStrikesLimit && !thermalLockout) {
            thermalLockout = true;
            saveFlag("thLock", true);
            addLog("Thermal Lockout Triggered! Temp=" + String(currentTemp, 1) + "C (Latch Active)");
            setRelay(false, false);
            publishTelemetry(true);
          }
        } else {
          // با پایین آمدن دما قفل به هیچ وجه خودکار باز نمی‌شود؛ کاربر باید ایراد را رفع و دستور بدهد!
          overheatStrikeCount = 0;
        }
      }
    }
  }
}

// ================= موتور اجرای زمان‌بند و تقویم =================
bool matchTimeWindow(const ScheduleRule& r, uint16_t curMin, uint8_t curWday, uint8_t prevWday, uint32_t utcNow) {
  if (!r.enabled) return false;
  if (r.kind == 2) {
    if (r.startEpoch == 0 || r.endEpoch == 0 || r.endEpoch <= r.startEpoch) return false;
    return (utcNow >= r.startEpoch && utcNow < r.endEpoch);
  }
  if (r.startMin == r.endMin) return false;
  if (r.startMin < r.endMin) {
    bool dayOk = (r.kind == 0) ? true : (((r.daysMask >> curWday) & 1) != 0);
    return dayOk && (curMin >= r.startMin && curMin < r.endMin);
  } else {
    // بازه عبوری از نیمه‌شب (مثلاً 22:00 تا 06:00)
    if (curMin >= r.startMin) {
      return (r.kind == 0) ? true : (((r.daysMask >> curWday) & 1) != 0);
    } else if (curMin < r.endMin) {
      return (r.kind == 0) ? true : (((r.daysMask >> prevWday) & 1) != 0);
    }
    return false;
  }
}

void serviceScheduler() {
  unsigned long nowMs = millis();
  if (nowMs - lastScheduleEvalMs < 1000) return;
  lastScheduleEvalMs = nowMs;

  uint32_t utcNow = getCurrentUtcEpoch();
  if (utcNow == 0 || schedules.empty()) {
    if (schedForcesOff) {
      schedForcesOff = false;
      schedActiveLabel = "";
    }
    return;
  }

  time_t localTs = (time_t)((int64_t)utcNow + (int64_t)tzOffsetSec);
  struct tm tmL;
  gmtime_r(&localTs, &tmL);
  uint16_t curMin = (uint16_t)(tmL.tm_hour * 60 + tmL.tm_min);
  uint8_t curWday = (uint8_t)tmL.tm_wday;
  uint8_t prevWday = (uint8_t)((curWday + 6) % 7);

  bool inCutWindow = false;
  bool hasRunWindows = false;
  bool inRunWindow = false;
  String matchedName = "";

  for (const auto& r : schedules) {
    if (!r.enabled) continue;
    bool hit = matchTimeWindow(r, curMin, curWday, prevWday, utcNow);
    if (r.action == 0 && hit) {
      inCutWindow = true;
      matchedName = r.name.length() ? r.name : "زمان قطع زمان‌بند";
    } else if (r.action == 1) {
      hasRunWindows = true;
      if (hit) {
        inRunWindow = true;
        if (matchedName.length() == 0) matchedName = r.name.length() ? r.name : "زمان روشن زمان‌بند";
      }
    }
  }

  bool wantSchedOff = inCutWindow || (hasRunWindows && !inRunWindow);
  schedForcesOff = wantSchedOff;
  schedActiveLabel = wantSchedOff ? (inCutWindow ? matchedName : "خارج از بازه مجاز تقویم") : "";

  if (wantSchedOff) {
    if (relayState) {
      addLog("Schedule Cut Active: " + schedActiveLabel);
      setRelay(false, false);
      publishTelemetry(true);
    }
    prevSchedInCut = inCutWindow;
    prevSchedInRun = inRunWindow;
  } else {
    bool shouldRestore = prevSchedInCut || (hasRunWindows && inRunWindow && !prevSchedInRun);
    prevSchedInCut = false;
    prevSchedInRun = inRunWindow;
    if (shouldRestore && !thermalLockout && !voltLockout && !manualOffOverride) {
      addLog("Schedule Window Ended -> Restoring Relay ON");
      setRelay(true, true);
      publishTelemetry(true);
    }
  }
}

// ================= ماینرهای شبکه: پشتیبانی کامل تمام برندها (TCP 4028 + HTTP 80) =================
String sendTcpMinerCmd(const String& ip, uint16_t port, const String& jsonCmd) {
  WiFiClient c;
  c.setTimeout(1500);
  if (!c.connect(ip.c_str(), port, 250)) return "";
  c.print(jsonCmd);
  unsigned long t0 = millis();
  String resp = "";
  while (millis() - t0 < 1000) {
    while (c.available()) {
      char ch = (char)c.read();
      if (ch != '\\0') resp += ch;
      if (resp.length() > 6000) break;
    }
    if (!c.connected() && !c.available()) break;
    delay(4);
  }
  c.stop();
  return resp;
}

bool probePortOpen(const String& ip, uint16_t port, uint16_t timeoutMs) {
  WiFiClient probe;
  bool ok = probe.connect(ip.c_str(), port, timeoutMs);
  if (ok) probe.stop();
  return ok;
}

int minerHttpRequest(const String& ip, const String& method, const String& path, const String& body, const String& contentType, String& respOut) {
  respOut = "";
  HTTPClient http;
  http.setTimeout(1200);
  String url = "http://" + ip + path;
  if (!http.begin(url)) return -1;
  if (strlen(cfgMinerUser) > 0) {
    http.setAuthorization(cfgMinerUser, cfgMinerPass);
  }
  if (contentType.length() > 0) {
    http.addHeader("Content-Type", contentType);
  }
  int code = (method == "POST") ? http.POST(body) : (method == "PUT") ? http.PUT(body) : http.GET();
  if (code == 401 && strcmp(cfgMinerUser, "admin") != 0) {
    http.end();
    HTTPClient http2;
    http2.setTimeout(1200);
    if (http2.begin(url)) {
      http2.setAuthorization("admin", "admin");
      if (contentType.length() > 0) http2.addHeader("Content-Type", contentType);
      code = (method == "POST") ? http2.POST(body) : (method == "PUT") ? http2.PUT(body) : http2.GET();
      if (code > 0) respOut = http2.getString();
      http2.end();
      return code;
    }
  }
  if (code > 0) respOut = http.getString();
  http.end();
  return code;
}

// استخراج اعداد داخل براکت Avalon مثل PS[0 1208 1340 24 3150] یا TMax[72]
String extractBracketToken(const String& src, const String& key) {
  int idx = src.indexOf(key + "[");
  if (idx < 0) return "";
  int start = idx + key.length() + 1;
  int end = src.indexOf("]", start);
  if (end < 0) return "";
  return src.substring(start, end);
}

void inspectMiner(const String& ip, MinerInfo& out, String& richJsonOut) {
  out.ip = ip;
  out.brand = "";
  out.model = "";
  out.firmware = "";
  out.mac = "";
  out.online = false;
  out.hashrateTH = 0.0f;
  out.hashrateAvgTH = 0.0f;
  out.tempMin = 0.0f;
  out.tempMax = 0.0f;
  out.chipTempMax = 0.0f;
  out.pcbTempMax = 0.0f;
  out.fanRpmMax = 0;
  out.fanCount = 0;
  for (int i = 0; i < 6; i++) out.fanRpms[i] = 0;
  out.psuVin = 0.0f;
  out.psuVout = 0.0f;
  out.psuIin = 0.0f;
  out.psuIout = 0.0f;
  out.psuPowerW = 0.0f;
  out.uptimeSec = 0;
  out.accepted = 0;
  out.rejected = 0;
  out.hwErrors = 0;
  out.pool = "-";
  out.poolUser = "";
  out.proto = 0;

  JsonDocument richDoc;
  richDoc["ip"] = ip;
  JsonArray fansArr = richDoc["fans"].to<JsonArray>();
  JsonArray boardsArr = richDoc["boards"].to<JsonArray>();
  JsonArray poolsArr = richDoc["pools"].to<JsonArray>();

  if (probePortOpen(ip, 4028, 130)) {
    out.proto = 40;
    String sumStr = sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"summary\\"}");
    if (sumStr.length() < 10) {
      sumStr = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"summary\\"}");
    }
    if (sumStr.length() > 10) {
      JsonDocument doc;
      if (!deserializeJson(doc, sumStr)) {
        out.online = true;
        JsonObject status0 = doc["STATUS"][0];
        String desc = status0["Description"] | (doc["Msg"].is<const char*>() ? String("BTMiner") : String("CGMiner"));
        out.brand = desc;
        out.model = desc;
        if (desc.indexOf("BTM") >= 0 || desc.indexOf("Whats") >= 0) out.brand = "Whatsminer";
        else if (desc.indexOf("bmminer") >= 0 || desc.indexOf("Antminer") >= 0) out.brand = "Antminer";
        else if (desc.indexOf("bos") >= 0 || desc.indexOf("BOS") >= 0) out.brand = "BraiinsOS";
        else if (desc.indexOf("avalon") >= 0 || desc.indexOf("Avalon") >= 0) out.brand = "Avalon";

        JsonObject s0 = doc["SUMMARY"].is<JsonArray>() ? doc["SUMMARY"][0].as<JsonObject>() : doc["Msg"].as<JsonObject>();
        double ghs5 = s0["GHS 5s"] | 0.0;
        double ghsAv = s0["GHS av"] | 0.0;
        double mhs5 = s0["MHS 5s"] | (s0["HS RT"] | 0.0);
        double mhsAv = s0["MHS av"] | 0.0;
        if (ghs5 > 0.0 || ghsAv > 0.0) {
          out.hashrateTH = (float)((ghs5 > 0.0 ? ghs5 : ghsAv) / 1000.0);
          out.hashrateAvgTH = (float)((ghsAv > 0.0 ? ghsAv : ghs5) / 1000.0);
        } else if (mhs5 > 0.0 || mhsAv > 0.0) {
          out.hashrateTH = (float)((mhs5 > 0.0 ? mhs5 : mhsAv) / 1000000.0);
          out.hashrateAvgTH = (float)((mhsAv > 0.0 ? mhsAv : mhs5) / 1000000.0);
        }
        out.uptimeSec = s0["Elapsed"] | 0;
        out.accepted = s0["Accepted"] | 0;
        out.rejected = s0["Rejected"] | 0;
        out.hwErrors = s0["Hardware Errors"] | 0;

        float t = s0["Temperature"] | 0.0f;
        float tChipMax = s0["Chip Temp Max"] | 0.0f;
        float tChipMin = s0["Chip Temp Min"] | 0.0f;
        if (t > out.tempMax && t < 150) out.tempMax = t;
        if (tChipMax > out.chipTempMax && tChipMax < 150) out.chipTempMax = tChipMax;
        if (tChipMax > out.tempMax && tChipMax < 150) out.tempMax = tChipMax;
        if (tChipMin > 0 && (out.tempMin == 0 || tChipMin < out.tempMin)) out.tempMin = tChipMin;

        float pwr = s0["Power"] | 0.0f;
        if (pwr > 0) out.psuPowerW = pwr;
        int fin = s0["Fan Speed In"] | 0;
        int fout = s0["Fan Speed Out"] | 0;
        if (fin > 0) { fansArr.add(fin); if (fin > out.fanRpmMax) out.fanRpmMax = fin; }
        if (fout > 0) { fansArr.add(fout); if (fout > out.fanRpmMax) out.fanRpmMax = fout; }
      }
    }

    String statsStr = sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"stats\\"}");
    if (statsStr.length() > 10) {
      JsonDocument sdoc;
      if (!deserializeJson(sdoc, statsStr)) {
        JsonArray arr = sdoc["STATS"];
        for (JsonObject obj : arr) {
          if (obj["Type"].is<const char*>()) {
            String tp = obj["Type"].as<String>();
            if (tp.length() > 1) out.model = tp;
            if (tp.indexOf("Antminer") >= 0) out.brand = "Antminer";
            else if (tp.indexOf("Avalon") >= 0) out.brand = "Avalon";
            else if (tp.indexOf("Whats") >= 0) out.brand = "Whatsminer";
            else if (tp.indexOf("Innosilicon") >= 0) out.brand = "Innosilicon";
          }
          if (obj["CompileTime"].is<const char*>()) out.firmware = obj["CompileTime"].as<String>();
          if (obj["power"].is<float>() && out.psuPowerW == 0) out.psuPowerW = obj["power"].as<float>();
          if (obj["voltage"].is<float>() && out.psuVout == 0) {
            float vv = obj["voltage"].as<float>();
            out.psuVout = (vv > 100.0f) ? (vv / 100.0f) : vv;
          }

          for (int k = 1; k <= 6; k++) {
            int rpm = obj["fan" + String(k)] | 0;
            if (rpm > 0) {
              if (out.fanCount < 6) out.fanRpms[out.fanCount++] = rpm;
              if ((int)fansArr.size() < 6) fansArr.add(rpm);
              if (rpm > out.fanRpmMax) out.fanRpmMax = rpm;
            }
          }

          for (int b = 1; b <= 4; b++) {
            float tPcb = obj["temp_pcb" + String(b)] | (obj["temp" + String(b)] | 0.0f);
            float tChip = obj["temp_chip" + String(b)] | (obj["temp2_" + String(b)] | 0.0f);
            float bRate = obj["chain_rate" + String(b)] | 0.0f;
            if (tPcb > 0 && tPcb < 150) {
              if (tPcb > out.pcbTempMax) out.pcbTempMax = tPcb;
              if (tPcb > out.tempMax) out.tempMax = tPcb;
              if (out.tempMin == 0 || tPcb < out.tempMin) out.tempMin = tPcb;
            }
            if (tChip > 0 && tChip < 150) {
              if (tChip > out.chipTempMax) out.chipTempMax = tChip;
              if (tChip > out.tempMax) out.tempMax = tChip;
              if (out.tempMin == 0 || tChip < out.tempMin) out.tempMin = tChip;
            }
            if ((tPcb > 0 || tChip > 0 || bRate > 0) && boardsArr.size() < 6) {
              JsonObject bo = boardsArr.add<JsonObject>();
              bo["idx"] = b;
              bo["th"] = round((bRate / 1000.0f) * 100.0f) / 100.0f;
              bo["pcb"] = round(tPcb * 10.0f) / 10.0f;
              bo["chip"] = round(tChip * 10.0f) / 10.0f;
              bo["freq"] = obj["freq" + String(b)] | (obj["frequency"] | 0);
            }
          }

          // پارس کردن داده ویژه دستگاه‌های Avalon (MM ID0 / MM ID1)
          for (int mm = 0; mm <= 1; mm++) {
            String mmKey = "MM ID" + String(mm);
            if (obj[mmKey].is<const char*>()) {
              String mmStr = obj[mmKey].as<String>();
              out.brand = "Avalon";
              String tMaxS = extractBracketToken(mmStr, "TMax");
              if (tMaxS.length() > 0 && tMaxS.toFloat() > out.tempMax) out.tempMax = tMaxS.toFloat();
              String tAvgS = extractBracketToken(mmStr, "TAvg");
              if (tAvgS.length() > 0 && out.chipTempMax == 0) out.chipTempMax = tAvgS.toFloat();
              for (int fk = 1; fk <= 4; fk++) {
                String fs = extractBracketToken(mmStr, "Fan" + String(fk));
                int fr = fs.toInt();
                if (fr > 0) {
                  if (out.fanCount < 6) out.fanRpms[out.fanCount++] = fr;
                  if ((int)fansArr.size() < 6) fansArr.add(fr);
                  if (fr > out.fanRpmMax) out.fanRpmMax = fr;
                }
              }
              String psStr = extractBracketToken(mmStr, "PS");
              if (psStr.length() > 0) {
                int pVals[7] = {0};
                int pIdx = 0;
                int startP = 0;
                while (pIdx < 7 && startP < (int)psStr.length()) {
                  int sp = psStr.indexOf(' ', startP);
                  String tok = (sp < 0) ? psStr.substring(startP) : psStr.substring(startP, sp);
                  pVals[pIdx++] = tok.toInt();
                  if (sp < 0) break;
                  startP = sp + 1;
                }
                if (pIdx >= 5) {
                  if (pVals[2] > 0) out.psuVout = pVals[2] / 100.0f;
                  if (pVals[3] > 0) out.psuIout = (float)pVals[3];
                  if (pVals[4] > 0) out.psuPowerW = (float)pVals[4];
                }
              }
            }
          }
        }
      }
    }

    // استخرها از طریق TCP 4028
    String poolsStr = sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"pools\\"}");
    if (poolsStr.length() > 10) {
      JsonDocument pdoc;
      if (!deserializeJson(pdoc, poolsStr)) {
        JsonArray parr = pdoc["POOLS"];
        for (JsonObject po : parr) {
          if (poolsArr.size() >= 3) break;
          JsonObject pItem = poolsArr.add<JsonObject>();
          String u = po["URL"] | "";
          String w = po["User"] | "";
          String st = po["Status"] | "Alive";
          pItem["url"] = u;
          pItem["user"] = w;
          pItem["status"] = st;
          pItem["accepted"] = po["Accepted"] | 0;
          pItem["rejected"] = po["Rejected"] | 0;
          if (out.pool == "-" && u.length() > 0) {
            out.pool = u;
            out.poolUser = w;
          }
        }
      }
    }

    // جزئیات پاور و اطلاعات کامل Whatsminer
    if (out.brand == "Whatsminer" || out.model.indexOf("Whats") >= 0 || out.model.indexOf("BTM") >= 0) {
      String psuStr = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"get_psu\\"}");
      if (psuStr.length() > 10) {
        JsonDocument psdoc;
        if (!deserializeJson(psdoc, psuStr)) {
          JsonObject m = psdoc["Msg"];
          if (!m.isNull()) {
            float vin = m["vin"] | 0.0f;
            float vout = m["vout"] | 0.0f;
            float iin = m["iin"] | 0.0f;
            float iout = m["iout"] | 0.0f;
            float pin = m["pin"] | 0.0f;
            if (vin > 0) out.psuVin = (vin > 500.0f) ? (vin / 10.0f) : vin;
            if (vout > 0) out.psuVout = (vout > 100.0f) ? (vout / 100.0f) : vout;
            if (iin > 0) out.psuIin = (iin > 100.0f) ? (iin / 1000.0f) : iin;
            if (iout > 0) out.psuIout = (iout > 500.0f) ? (iout / 100.0f) : iout;
            if (pin > 0) out.psuPowerW = pin;
          }
        }
      }
      String minfo = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"get_miner_info\\"}");
      if (minfo.length() > 10) {
        JsonDocument mdoc;
        if (!deserializeJson(mdoc, minfo)) {
          JsonObject m = mdoc["Msg"];
          if (!m.isNull()) {
            if (m["mac"].is<const char*>()) out.mac = m["mac"].as<String>();
            if (m["fwversion"].is<const char*>()) out.firmware = m["fwversion"].as<String>();
            if (m["hostname"].is<const char*>()) out.model = "Whatsminer (" + m["hostname"].as<String>() + ")";
          }
        }
      }
    }

    // اگر آنتماینر باشد، MAC/مدل/فریمور را از HTTP CGI یا Vnish API هم غنی‌تر کن
    if (probePortOpen(ip, 80, 90)) {
      String apiBody;
      int vCode = minerHttpRequest(ip, "GET", "/api/v1/summary", "", "", apiBody);
      if (vCode == 200 && apiBody.length() > 20) {
        JsonDocument vdoc;
        if (!deserializeJson(vdoc, apiBody)) {
          JsonObject minerObj = vdoc["miner"].is<JsonObject>() ? vdoc["miner"].as<JsonObject>() : vdoc.as<JsonObject>();
          if (minerObj["miner_type"].is<const char*>()) out.model = minerObj["miner_type"].as<String>();
          if (minerObj["power_consumption"].is<float>()) out.psuPowerW = minerObj["power_consumption"].as<float>();
          if (minerObj["hr_realtime"].is<float>()) out.hashrateTH = minerObj["hr_realtime"].as<float>() / 1000.0f;
          if (minerObj["chains"].is<JsonArray>() && boardsArr.size() == 0) {
            for (JsonObject ch : minerObj["chains"].as<JsonArray>()) {
              JsonObject bo = boardsArr.add<JsonObject>();
              bo["idx"] = ch["id"] | (boardsArr.size() + 1);
              bo["th"] = round(((ch["hr_realtime"] | 0.0f) / 1000.0f) * 100.0f) / 100.0f;
              bo["pcb"] = ch["temp_pcb"]["max"] | 0;
              bo["chip"] = ch["temp_chip"]["max"] | 0;
            }
          }
          if (minerObj["cooling"].is<JsonObject>() && minerObj["cooling"]["fans"].is<JsonArray>() && fansArr.size() == 0) {
            for (JsonObject f : minerObj["cooling"]["fans"].as<JsonArray>()) {
              int r = f["rpm"] | 0;
              if (r > 0) { fansArr.add(r); if (r > out.fanRpmMax) out.fanRpmMax = r; }
            }
          }
          if (out.brand.length() == 0 || out.brand == "Antminer") out.brand = "Vnish/Braiins";
        }
      } else {
        String sysBody;
        int sCode = minerHttpRequest(ip, "GET", "/cgi-bin/get_system_info.cgi", "", "", sysBody);
        if (sCode == 200 && sysBody.length() > 10) {
          JsonDocument sysDoc;
          if (!deserializeJson(sysDoc, sysBody)) {
            if (sysDoc["minertype"].is<const char*>()) out.model = sysDoc["minertype"].as<String>();
            if (sysDoc["macaddr"].is<const char*>()) out.mac = sysDoc["macaddr"].as<String>();
            if (sysDoc["system_filesystem_version"].is<const char*>()) out.firmware = sysDoc["system_filesystem_version"].as<String>();
          }
        }
      }
    }
  } else if (probePortOpen(ip, 80, 120)) {
    // ماینرهای HTTP محور (IceRiver, Goldshell, Jasminer, iPollo, Vnish/Braiins)
    String body;
    int code = minerHttpRequest(ip, "GET", "/user/machine", "", "", body);
    if (code == 200 && body.indexOf("boards") >= 0) {
      out.online = true;
      out.proto = 80;
      out.brand = "IceRiver";
      out.model = "IceRiver ASIC";
      JsonDocument idoc;
      if (!deserializeJson(idoc, body)) {
        JsonObject d = idoc["data"].is<JsonObject>() ? idoc["data"].as<JsonObject>() : idoc.as<JsonObject>();
        if (d["softver"].is<const char*>()) out.firmware = d["softver"].as<String>();
        if (d["mac"].is<const char*>()) out.mac = d["mac"].as<String>();
        out.hashrateTH = (d["pow"] | 0.0f);
        if (d["unit"].is<const char*>() && String(d["unit"].as<const char*>()) == "GH/s") out.hashrateTH /= 1000.0f;
        out.hashrateAvgTH = out.hashrateTH;
        if (d["fans"].is<JsonArray>()) {
          for (JsonVariant fv : d["fans"].as<JsonArray>()) {
            int rpm = fv.as<int>();
            if (rpm > 0) { fansArr.add(rpm); if (rpm > out.fanRpmMax) out.fanRpmMax = rpm; }
          }
        }
        if (d["boards"].is<JsonArray>()) {
          int bIdx = 1;
          for (JsonObject boSrc : d["boards"].as<JsonArray>()) {
            float bt = boSrc["outtmp"] | (boSrc["temp"] | 0.0f);
            float bi = boSrc["intmp"] | 0.0f;
            if (bt > out.tempMax) out.tempMax = bt;
            if (bt > out.chipTempMax) out.chipTempMax = bt;
            if (bi > out.pcbTempMax) out.pcbTempMax = bi;
            JsonObject bo = boardsArr.add<JsonObject>();
            bo["idx"] = bIdx++;
            bo["th"] = boSrc["pow"] | 0;
            bo["pcb"] = bi;
            bo["chip"] = bt;
          }
        }
      }
      String poolBody;
      if (minerHttpRequest(ip, "GET", "/user/pool", "", "", poolBody) == 200) {
        JsonDocument pdoc;
        if (!deserializeJson(pdoc, poolBody)) {
          JsonArray parr = pdoc["data"].is<JsonArray>() ? pdoc["data"].as<JsonArray>() : pdoc["pools"].as<JsonArray>();
          for (JsonObject po : parr) {
            if (poolsArr.size() >= 3) break;
            JsonObject pItem = poolsArr.add<JsonObject>();
            String u = po["addr"] | (po["url"] | "");
            String w = po["user"] | "";
            pItem["url"] = u;
            pItem["user"] = w;
            pItem["status"] = (po["state"] | 1) ? "Alive" : "Dead";
            if (out.pool == "-" && u.length() > 0) { out.pool = u; out.poolUser = w; }
          }
        }
      }
    } else {
      code = minerHttpRequest(ip, "GET", "/mcb/status", "", "", body);
      if (code == 200 && body.length() > 10 && body.startsWith("{")) {
        out.online = true;
        out.proto = 80;
        out.brand = "Goldshell";
        out.model = "Goldshell Box/Pro";
        JsonDocument gdoc;
        if (!deserializeJson(gdoc, body)) {
          if (gdoc["model"].is<const char*>()) out.model = gdoc["model"].as<String>();
          if (gdoc["firmware"].is<const char*>()) out.firmware = gdoc["firmware"].as<String>();
          out.hashrateTH = (gdoc["hashrate"] | 0.0f) / 1e12f;
          out.tempMax = gdoc["temp"] | 0.0f;
          out.chipTempMax = out.tempMax;
          out.psuPowerW = gdoc["power"] | 0.0f;
        }
        String poolBody;
        if (minerHttpRequest(ip, "GET", "/mcb/pools", "", "", poolBody) == 200) {
          JsonDocument pdoc;
          if (!deserializeJson(pdoc, poolBody)) {
            JsonArray parr = pdoc.as<JsonArray>();
            for (JsonObject po : parr) {
              if (poolsArr.size() >= 3) break;
              JsonObject pItem = poolsArr.add<JsonObject>();
              String u = po["url"] | "";
              String w = po["user"] | "";
              pItem["url"] = u;
              pItem["user"] = w;
              pItem["status"] = (po["active"] | true) ? "Alive" : "Idle";
              if (out.pool == "-" && u.length() > 0) { out.pool = u; out.poolUser = w; }
            }
          }
        }
      } else {
        code = minerHttpRequest(ip, "GET", "/", "", "", body);
        if (code > 0) {
          String low = body;
          low.toLowerCase();
          if (low.indexOf("antminer") >= 0 || low.indexOf("whatsminer") >= 0 ||
              low.indexOf("iceriver") >= 0 || low.indexOf("goldshell") >= 0 ||
              low.indexOf("jasminer") >= 0 || low.indexOf("ipollo") >= 0 ||
              low.indexOf("avalon") >= 0 || low.indexOf("innosilicon") >= 0 ||
              low.indexOf("vnish") >= 0 || low.indexOf("bosminer") >= 0 ||
              low.indexOf("luxos") >= 0) {
            out.online = true;
            out.proto = 80;
            out.brand = "ASIC-Web";
            if (low.indexOf("iceriver") >= 0) out.model = "IceRiver";
            else if (low.indexOf("goldshell") >= 0) out.model = "Goldshell";
            else if (low.indexOf("jasminer") >= 0) out.model = "Jasminer";
            else if (low.indexOf("ipollo") >= 0) out.model = "iPollo";
            else if (low.indexOf("vnish") >= 0) out.model = "Antminer Vnish";
            else if (low.indexOf("bosminer") >= 0) out.model = "BraiinsOS";
            else if (low.indexOf("innosilicon") >= 0) out.model = "Innosilicon";
            else out.model = "ASIC Web Miner";
          }
        }
      }
    }
  }

  // محاسبه جریان تخمینی ورودی AC یا توان کل در صورت نبودن مستقیم سنسور
  if (out.psuVin <= 0.0f && phaseVoltages[0] > 90.0f) {
    out.psuVin = round(phaseVoltages[0] * 10.0f) / 10.0f;
  }
  if (out.psuPowerW > 0.0f && out.psuIin <= 0.0f && out.psuVin > 90.0f) {
    out.psuIin = round((out.psuPowerW / out.psuVin) * 100.0f) / 100.0f;
  }

  if (out.online) {
    richDoc["brand"] = out.brand;
    richDoc["model"] = out.model;
    richDoc["fw"] = out.firmware;
    richDoc["mac"] = out.mac;
    richDoc["th"] = round(out.hashrateTH * 100.0f) / 100.0f;
    richDoc["thAvg"] = round(out.hashrateAvgTH * 100.0f) / 100.0f;
    richDoc["temp"] = round(out.tempMax * 10.0f) / 10.0f;
    richDoc["chipTemp"] = round(out.chipTempMax * 10.0f) / 10.0f;
    richDoc["pcbTemp"] = round(out.pcbTempMax * 10.0f) / 10.0f;
    richDoc["fan"] = out.fanRpmMax;
    richDoc["up"] = out.uptimeSec;
    richDoc["acc"] = out.accepted;
    richDoc["rej"] = out.rejected;
    richDoc["hw"] = out.hwErrors;
    richDoc["pool"] = out.pool;
    richDoc["poolUser"] = out.poolUser;
    richDoc["proto"] = out.proto;
    JsonObject psu = richDoc["psu"].to<JsonObject>();
    psu["vin"] = round(out.psuVin * 10.0f) / 10.0f;
    psu["vout"] = round(out.psuVout * 100.0f) / 100.0f;
    psu["iin"] = round(out.psuIin * 100.0f) / 100.0f;
    psu["iout"] = round(out.psuIout * 10.0f) / 10.0f;
    psu["watt"] = round(out.psuPowerW);
    serializeJson(richDoc, richJsonOut);
  }
}

void executeMinerPoolsUpdate(const String& ip, JsonDocument& doc) {
  String p1u = doc["p1u"] | "";
  String p1w = doc["p1w"] | "";
  String p1p = doc["p1p"] | "x";
  String p2u = doc["p2u"] | "";
  String p2w = doc["p2w"] | "";
  String p2p = doc["p2p"] | "x";
  String p3u = doc["p3u"] | "";
  String p3w = doc["p3w"] | "";
  String p3p = doc["p3p"] | "x";
  if (p1u.length() == 0) return;

  addLog("Updating Pools on Miner " + ip + " -> " + p1u);

  // ۱) تلاش روی Vnish/Braiins REST API
  String dummy;
  JsonDocument pPayload;
  JsonArray pArr = pPayload.to<JsonArray>();
  {
    JsonObject o = pArr.add<JsonObject>();
    o["url"] = p1u; o["user"] = p1w; o["pass"] = p1p;
  }
  if (p2u.length() > 0) {
    JsonObject o = pArr.add<JsonObject>();
    o["url"] = p2u; o["user"] = p2w; o["pass"] = p2p;
  }
  if (p3u.length() > 0) {
    JsonObject o = pArr.add<JsonObject>();
    o["url"] = p3u; o["user"] = p3w; o["pass"] = p3p;
  }
  String arrBody;
  serializeJson(pPayload, arrBody);
  int vCode = minerHttpRequest(ip, "POST", "/api/v1/pools", arrBody, "application/json", dummy);
  if (vCode >= 200 && vCode < 300) return;

  // ۲) تلاش روی Goldshell
  int gCode = minerHttpRequest(ip, "PUT", "/mcb/pools", arrBody, "application/json", dummy);
  if (gCode >= 200 && gCode < 300) return;

  // ۳) تلاش روی IceRiver
  int iCode = minerHttpRequest(ip, "POST", "/user/pool", arrBody, "application/json", dummy);
  if (iCode >= 200 && iCode < 300) return;

  // ۴) تلاش روی Bitmain Antminer Stock CGI
  String antJson = "{\\"bitmain-pool1\\":\\"" + p1u + "\\",\\"bitmain-user1\\":\\"" + p1w + "\\",\\"bitmain-pass1\\":\\"" + p1p + "\\"";
  if (p2u.length() > 0) antJson += ",\\"bitmain-pool2\\":\\"" + p2u + "\\",\\"bitmain-user2\\":\\"" + p2w + "\\",\\"bitmain-pass2\\":\\"" + p2p + "\\"";
  if (p3u.length() > 0) antJson += ",\\"bitmain-pool3\\":\\"" + p3u + "\\",\\"bitmain-user3\\":\\"" + p3w + "\\",\\"bitmain-pass3\\":\\"" + p3p + "\\"";
  antJson += "}";
  int aCode = minerHttpRequest(ip, "POST", "/cgi-bin/set_miner_conf.cgi", antJson, "application/json", dummy);
  if (aCode >= 200 && aCode < 300) return;

  // ۵) تلاش روی Whatsminer و CGMiner استاندارد TCP 4028
  if (probePortOpen(ip, 4028, 150)) {
    JsonDocument wdoc;
    wdoc["cmd"] = "update_pools";
    wdoc["pool1"] = p1u; wdoc["worker1"] = p1w; wdoc["passwd1"] = p1p;
    if (p2u.length() > 0) { wdoc["pool2"] = p2u; wdoc["worker2"] = p2w; wdoc["passwd2"] = p2p; }
    if (p3u.length() > 0) { wdoc["pool3"] = p3u; wdoc["worker3"] = p3w; wdoc["passwd3"] = p3p; }
    String wStr;
    serializeJson(wdoc, wStr);
    sendTcpMinerCmd(ip, 4028, wStr);

    sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"addpool\\",\\"parameter\\":\\"" + p1u + "," + p1w + "," + p1p + "\\"}");
    if (p2u.length() > 0) sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"addpool\\",\\"parameter\\":\\"" + p2u + "," + p2w + "," + p2p + "\\"}");
    sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"switchpool\\",\\"parameter\\":0}");
  }
}

void executeUniversalMinerAction(const String& ip, const String& action, JsonDocument& doc) {
  String dummy;
  if (action == "reboot") {
    addLog("Miner Action REBOOT -> " + ip);
    sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"restart\\"}");
    sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"reboot\\"}");
    minerHttpRequest(ip, "POST", "/cgi-bin/reboot.cgi", "", "", dummy);
    minerHttpRequest(ip, "POST", "/api/v1/system/reboot", "{}", "application/json", dummy);
    minerHttpRequest(ip, "POST", "/user/reboot", "{}", "application/json", dummy);
    minerHttpRequest(ip, "PUT", "/mcb/restart", "{}", "application/json", dummy);
  } else if (action == "sleep") {
    addLog("Miner Action SLEEP/PAUSE -> " + ip);
    sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"pause\\"}");
    sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"power_off\\",\\"respbefore\\":true}");
    minerHttpRequest(ip, "POST", "/api/v1/mining/stop", "{}", "application/json", dummy);
    minerHttpRequest(ip, "POST", "/user/power", "{\\"state\\":0}", "application/json", dummy);
    minerHttpRequest(ip, "PUT", "/mcb/power", "{\\"power\\":false}", "application/json", dummy);
  } else if (action == "wake") {
    addLog("Miner Action WAKE/RESUME -> " + ip);
    sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"resume\\"}");
    sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"power_on\\"}");
    minerHttpRequest(ip, "POST", "/api/v1/mining/start", "{}", "application/json", dummy);
    minerHttpRequest(ip, "POST", "/user/power", "{\\"state\\":1}", "application/json", dummy);
    minerHttpRequest(ip, "PUT", "/mcb/power", "{\\"power\\":true}", "application/json", dummy);
  } else if (action == "locate") {
    addLog("Miner Action LOCATE LED -> " + ip);
    sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_led\\",\\"color\\":\\"red\\",\\"period\\":100}");
    minerHttpRequest(ip, "POST", "/api/v1/find-miner", "{}", "application/json", dummy);
    minerHttpRequest(ip, "POST", "/cgi-bin/blink.cgi", "action=startBlink", "application/x-www-form-urlencoded", dummy);
  } else if (action == "power_mode") {
    String mode = doc["mode"] | "normal";
    addLog("Miner Power Mode (" + mode + ") -> " + ip);
    if (mode == "low") {
      sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_low_power\\"}");
      sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_power_pct\\",\\"percent\\":65}");
    } else if (mode == "high") {
      sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_high_power\\"}");
      sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_power_pct\\",\\"percent\\":105}");
    } else {
      sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_normal_power\\"}");
      sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"set_power_pct\\",\\"percent\\":100}");
    }
  } else if (action == "set_pools") {
    executeMinerPoolsUpdate(ip, doc);
  } else if (action == "raw" && doc["cmd"].is<const char*>()) {
    String res = sendTcpMinerCmd(ip, 4028, doc["cmd"].as<String>());
    addLog("Raw Miner Resp (" + ip + "): " + res.substring(0, 120));
  }
}

void applySoftApConfig() {
  if (strlen(cfgApSsid) == 0) strlcpy(cfgApSsid, DEFAULT_AP_SSID, sizeof(cfgApSsid));
  if (strlen(cfgApPass) >= 8) {
    WiFi.softAP((const char*)cfgApSsid, (const char*)cfgApPass, 6);
    addLog("Hotspot Active (Password Protected): " + String(cfgApSsid) + " | IP: " + WiFi.softAPIP().toString());
  } else {
    cfgApPass[0] = '\\0';
    WiFi.softAP((const char*)cfgApSsid, (const char*)nullptr, 6);
    addLog("Hotspot Active (Open): " + String(cfgApSsid) + " | IP: " + WiFi.softAPIP().toString());
  }
}

void startAsyncWifiScan(bool force) {
  unsigned long now = millis();
  if (wifiScanInProgress) return;
  if (!force && wifiScanStartedMs != 0 && (now - wifiScanStartedMs < 20000UL)) return;
  WiFi.scanNetworks(true, true);
  wifiScanInProgress = true;
  wifiScanStartedMs = now;
}

void serviceAsyncWifiScan() {
  if (!wifiScanInProgress) return;
  int n = WiFi.scanComplete();
  if (n == WIFI_SCAN_RUNNING) {
    if (millis() - wifiScanStartedMs > 12000UL) {
      WiFi.scanDelete();
      wifiScanInProgress = false;
    }
    return;
  }
  if (n >= 0) {
    JsonDocument uiDoc;
    JsonArray uiArr = uiDoc.to<JsonArray>();
    JsonDocument locDoc;
    JsonArray locArr = locDoc.to<JsonArray>();
    int addedLoc = 0;
    for (int i = 0; i < n; i++) {
      String s = WiFi.SSID(i);
      String bssid = WiFi.BSSIDstr(i);
      int32_t rssi = WiFi.RSSI(i);
      if (s.length() > 0 && uiArr.size() < 16) {
        JsonObject o = uiArr.add<JsonObject>();
        o["ssid"] = s;
        o["rssi"] = rssi;
      }
      if (bssid.length() >= 11 && addedLoc < 8) {
        JsonObject ap = locArr.add<JsonObject>();
        ap["mac"] = bssid;
        ap["rssi"] = rssi;
        ap["ch"] = WiFi.channel(i);
        ap["ssid"] = s;
        addedLoc++;
      }
    }
    String nextScanJson;
    String nextApsJson;
    serializeJson(uiDoc, nextScanJson);
    serializeJson(locDoc, nextApsJson);
    if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(150))) {
      cachedWifiScanJson = nextScanJson;
      cachedNearbyApsJson = nextApsJson;
      xSemaphoreGive(stateMutex);
    } else {
      cachedWifiScanJson = nextScanJson;
      cachedNearbyApsJson = nextApsJson;
    }
  }
  WiFi.scanDelete();
  wifiScanInProgress = false;
}

void serviceLocationCheckin() {
  if (WiFi.status() != WL_CONNECTED || otaInProgress) return;
  unsigned long now = millis();
  unsigned long interval = firstLocationSent ? 900000UL : 12000UL;
  if (lastLocationCheckinMs != 0 && (now - lastLocationCheckinMs < interval)) return;
  lastLocationCheckinMs = now;

  String apsSnap = "[]";
  if (xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100))) {
    apsSnap = cachedNearbyApsJson;
    xSemaphoreGive(stateMutex);
  }

  JsonDocument doc;
  doc["deviceId"] = cfgDeviceId;
  doc["chipMac"] = WiFi.macAddress();
  doc["staIp"] = WiFi.localIP().toString();
  doc["ssid"] = WiFi.SSID();
  doc["bssid"] = WiFi.BSSIDstr();
  doc["rssi"] = WiFi.RSSI();

  JsonDocument apParsed;
  if (!deserializeJson(apParsed, apsSnap) && apParsed.is<JsonArray>()) {
    doc["aps"] = apParsed.as<JsonArray>();
  } else {
    doc["aps"].to<JsonArray>();
  }

  String body;
  serializeJson(doc, body);

  WiFiClient checkinClient;
  HTTPClient http;
  http.setTimeout(3500);
  String url = "http://" + String(cfgMqttHost) + ":" + String(DEFAULT_WEB_PORT) + "/api/device-checkin";
  if (http.begin(checkinClient, url)) {
    http.addHeader("Content-Type", "application/json");
    int code = http.POST(body);
    addLog("Location/Time Check-in HTTP -> " + String(code));
    if (code >= 200 && code < 300) {
      firstLocationSent = true;
      String respStr = http.getString();
      JsonDocument rdoc;
      if (!deserializeJson(rdoc, respStr)) {
        uint32_t sEpoch = rdoc["serverEpoch"] | 0UL;
        int32_t sTz = rdoc["tzOffsetSec"] | tzOffsetSec;
        if (sEpoch > 1700000000UL) {
          syncClockEpoch(sEpoch, sTz);
        }
      }
    } else {
      firstLocationSent = false;
    }
    http.end();
  }
}

void postRichMinersToServer(const String& richJson) {
  if (WiFi.status() != WL_CONNECTED || otaInProgress || richJson.length() < 4) return;
  WiFiClient upClient;
  HTTPClient http;
  http.setTimeout(4000);
  String url = "http://" + String(cfgMqttHost) + ":" + String(DEFAULT_WEB_PORT) + "/api/device-miners";
  if (http.begin(upClient, url)) {
    http.addHeader("Content-Type", "application/json");
    http.POST(richJson);
    http.end();
  }
}

// ================= موتور تانل پروکسی وب ماینر از راه دور (هسته ۰) =================
String decodeBase64String(const String& in) {
  static const int8_t T[256] = {
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
    52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
    -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
    15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
    -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
    41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
  };
  String out;
  out.reserve((in.length() * 3) / 4);
  int val = 0, valb = -8;
  for (size_t i = 0; i < in.length(); i++) {
    uint8_t c = (uint8_t)in[i];
    int8_t d = T[c];
    if (d == -1) continue;
    val = (val << 6) + d;
    valb += 6;
    if (valb >= 0) {
      out += (char)((val >> valb) & 0xFF);
      valb -= 8;
    }
  }
  return out;
}

String md5HexStr(const String& s) {
  MD5Builder md5;
  md5.begin();
  md5.add(s);
  md5.calculate();
  return md5.toString();
}

String extractDigestParam(const String& hdr, const String& key) {
  int kpos = hdr.indexOf(key + "=");
  if (kpos < 0) return "";
  int vstart = kpos + key.length() + 1;
  if (vstart >= (int)hdr.length()) return "";
  if (hdr[vstart] == '"') {
    int vend = hdr.indexOf('"', vstart + 1);
    return vend > vstart ? hdr.substring(vstart + 1, vend) : "";
  }
  int vend = hdr.indexOf(',', vstart);
  String val = vend > 0 ? hdr.substring(vstart, vend) : hdr.substring(vstart);
  val.trim();
  return val;
}

String buildDigestAuthHeader(const String& wwwAuth, const String& method, const String& uri, const String& user, const String& pass) {
  String realm = extractDigestParam(wwwAuth, "realm");
  String nonce = extractDigestParam(wwwAuth, "nonce");
  String qop = extractDigestParam(wwwAuth, "qop");
  String opaque = extractDigestParam(wwwAuth, "opaque");
  if (realm.length() == 0 || nonce.length() == 0) return "";
  String ha1 = md5HexStr(user + ":" + realm + ":" + pass);
  String ha2 = md5HexStr(method + ":" + uri);
  String nc = "00000001";
  String cnonce = String((uint32_t)esp_random(), HEX);
  String resp;
  bool useQop = qop.indexOf("auth") >= 0;
  if (useQop) {
    resp = md5HexStr(ha1 + ":" + nonce + ":" + nc + ":" + cnonce + ":auth:" + ha2);
  } else {
    resp = md5HexStr(ha1 + ":" + nonce + ":" + ha2);
  }
  String out = "Digest username=\\"" + user + "\\", realm=\\"" + realm + "\\", nonce=\\"" + nonce + "\\", uri=\\"" + uri + "\\"";
  if (useQop) out += ", qop=auth, nc=" + nc + ", cnonce=\\"" + cnonce + "\\"";
  out += ", response=\\"" + resp + "\\"";
  if (opaque.length() > 0) out += ", opaque=\\"" + opaque + "\\"";
  return out;
}

void executeProxyJob(const ProxyJob& job) {
  if (WiFi.status() != WL_CONNECTED) return;

  String uCred = job.authUser.length() > 0 ? job.authUser : String(cfgMinerUser);
  String pCred = job.authUser.length() > 0 ? job.authPass : String(cfgMinerPass);
  String targetUrl = "http://" + job.ip + job.path;
  String rawReqBody = job.bodyB64.length() > 0 ? decodeBase64String(job.bodyB64) : "";

  int status = 502;
  String respCt = "text/plain; charset=utf-8";
  String respLoc = "";
  String respCookie = "";
  String respBody = "Miner unreachable on LAN";
  String digestChallenge = "";

  for (int attempt = 0; attempt < 2; attempt++) {
    HTTPClient localHttp;
    localHttp.setTimeout(9000);
    localHttp.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    const char* hdrKeys[] = { "Content-Type", "Location", "Set-Cookie", "WWW-Authenticate" };
    localHttp.collectHeaders(hdrKeys, 4);

    if (!localHttp.begin(targetUrl)) break;

    if (attempt == 1 && digestChallenge.length() > 0 && uCred.length() > 0) {
      String dHdr = buildDigestAuthHeader(digestChallenge, job.method, job.path, uCred, pCred);
      if (dHdr.length() > 0) localHttp.addHeader("Authorization", dHdr);
    } else if (uCred.length() > 0) {
      localHttp.setAuthorization(uCred.c_str(), pCred.c_str());
    }
    if (job.cookie.length() > 0) localHttp.addHeader("Cookie", job.cookie);
    if (job.contentType.length() > 0) localHttp.addHeader("Content-Type", job.contentType);

    if (job.method == "POST") status = localHttp.POST(rawReqBody);
    else if (job.method == "PUT") status = localHttp.PUT(rawReqBody);
    else if (job.method == "DELETE") status = localHttp.sendRequest("DELETE", (uint8_t*)rawReqBody.c_str(), rawReqBody.length());
    else status = localHttp.GET();

    if (status == 401 && attempt == 0 && localHttp.hasHeader("WWW-Authenticate")) {
      String wa = localHttp.header("WWW-Authenticate");
      if (wa.startsWith("Digest") || wa.indexOf("Digest ") >= 0) {
        digestChallenge = wa;
        localHttp.end();
        continue;
      }
    }

    if (status > 0) {
      if (localHttp.hasHeader("Content-Type")) respCt = localHttp.header("Content-Type");
      if (localHttp.hasHeader("Location")) respLoc = localHttp.header("Location");
      if (localHttp.hasHeader("Set-Cookie")) respCookie = localHttp.header("Set-Cookie");
      int contentLen = localHttp.getSize();
      if (contentLen > 180000) {
        status = 413;
        respCt = "text/plain; charset=utf-8";
        respBody = "Asset exceeds ESP32 proxy buffer limit";
      } else {
        respBody = localHttp.getString();
      }
    } else {
      status = 504;
      respBody = "LAN connection error: " + localHttp.errorToString(status);
    }
    localHttp.end();
    break;
  }

  // ارسال پاسخ خام مستقیم به سرور مرکزی برای رندر در مرورگر کاربر
  HTTPClient upHttp;
  upHttp.setTimeout(6000);
  String upUrl = "http://" + String(cfgMqttHost) + ":" + String(DEFAULT_WEB_PORT) + "/api/device-proxy-res";
  if (upHttp.begin(upUrl)) {
    upHttp.addHeader("X-Proxy-Req-Id", job.reqId);
    upHttp.addHeader("X-Proxy-Dev-Id", String(cfgDeviceId));
    upHttp.addHeader("X-Proxy-Status", String(status));
    upHttp.addHeader("X-Proxy-CT", respCt);
    if (respLoc.length() > 0) upHttp.addHeader("X-Proxy-Loc", respLoc);
    if (respCookie.length() > 0) upHttp.addHeader("X-Proxy-Cookie", respCookie);
    upHttp.addHeader("Content-Type", "application/octet-stream");
    upHttp.POST((uint8_t*)respBody.c_str(), respBody.length());
    upHttp.end();
  }
}

void proxyWorkerTask(void* param) {
  (void)param;
  ProxyJob* jobPtr = NULL;
  for (;;) {
    if (proxyQueue && xQueueReceive(proxyQueue, &jobPtr, pdMS_TO_TICKS(200)) == pdTRUE) {
      if (jobPtr) {
        executeProxyJob(*jobPtr);
        delete jobPtr;
        jobPtr = NULL;
      }
    }
  }
}

void minerScannerTask(void* param) {
  (void)param;
  for (;;) {
    if (WiFi.status() == WL_CONNECTED && !otaInProgress) {
      serviceLocationCheckin();
      unsigned long now = millis();
      if (mqttVerifiedOnce && mqttIsUpForCore0 && (scanRequestedNow || (now - lastFullScanMs >= 180000UL) || lastFullScanMs == 0)) {
        scanRequestedNow = false;
        lastFullScanMs = now;
        IPAddress local = WiFi.localIP();
        std::vector<MinerInfo> freshList;
        String richBatch = "{\\"deviceId\\":\\"" + String(cfgDeviceId) + "\\",\\"miners\\":[";
        bool firstRich = true;

        for (int hostOctet = 1; hostOctet <= 254; hostOctet++) {
          if (WiFi.status() != WL_CONNECTED || otaInProgress || (!mqttIsUpForCore0 && !scanRequestedNow)) break;
          if (hostOctet == local[3]) continue;
          IPAddress targetIp(local[0], local[1], local[2], hostOctet);
          String ipStr = targetIp.toString();

          if (probePortOpen(ipStr, 4028, 75) || probePortOpen(ipStr, 80, 65)) {
            MinerInfo info;
            String richItem;
            inspectMiner(ipStr, info, richItem);
            if (info.online) {
              freshList.push_back(info);
              if (richItem.length() > 2 && richBatch.length() < 28000) {
                if (!firstRich) richBatch += ",";
                richBatch += richItem;
                firstRich = false;
              }
              if (freshList.size() >= 64) break;
            }
          }
          vTaskDelay(pdMS_TO_TICKS(45));
        }

        if (!otaInProgress) {
          richBatch += "]}";
          if (xSemaphoreTake(stateMutex, pdMS_TO_TICKS(500))) {
            discoveredMiners = freshList;
            discoveredMinersCount = (int)discoveredMiners.size();
            xSemaphoreGive(stateMutex);
          }
          postRichMinersToServer(richBatch);
          pendingMinersMqttPublish = true;
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(500));
  }
}

// ================= آپدیت بی‌سیم از طریق سرور مرکزی (Remote Server Pull OTA) =================
void publishOtaStatus(const String& stage, int pct, const String& msg) {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["deviceId"] = cfgDeviceId;
  doc["stage"] = stage;
  doc["pct"] = pct;
  doc["msg"] = msg;
  String out;
  serializeJson(doc, out);
  mqtt.publish(topicOtaProgress.c_str(), out.c_str(), false);
}

bool performRemoteServerOta(const String& binUrl, const String& expectedMd5) {
  if (WiFi.status() != WL_CONNECTED || binUrl.length() < 10) return false;
  otaInProgress = true;
  addLog("Remote OTA Starting: " + binUrl);
  publishOtaStatus("downloading", 0, "در حال دریافت فایل فریمور از سرور...");

  WiFiClient otaNet;
  HTTPClient http;
  http.setTimeout(15000);
  if (!http.begin(otaNet, binUrl)) {
    publishOtaStatus("error", 0, "خطا در اتصال به لینک فریمور");
    otaInProgress = false;
    return false;
  }

  int code = http.GET();
  if (code != HTTP_CODE_OK) {
    publishOtaStatus("error", 0, "کد خطای سرور OTA: " + String(code));
    http.end();
    otaInProgress = false;
    return false;
  }

  int totalLen = http.getSize();
  if (totalLen > 0 && totalLen < 100000) {
    publishOtaStatus("error", 0, "اندازه فایل نامعتبر است");
    http.end();
    otaInProgress = false;
    return false;
  }

  if (!Update.begin(totalLen > 0 ? (size_t)totalLen : UPDATE_SIZE_UNKNOWN)) {
    publishOtaStatus("error", 0, String("خطای شروع فلش: ") + Update.errorString());
    http.end();
    otaInProgress = false;
    return false;
  }
  if (expectedMd5.length() == 32) {
    Update.setMD5(expectedMd5.c_str());
  }

  WiFiClient* stream = http.getStreamPtr();
  uint8_t buf[1024];
  size_t written = 0;
  int lastReportedPct = -1;
  unsigned long lastDataMs = millis();

  while (http.connected() && (totalLen <= 0 || written < (size_t)totalLen)) {
    size_t avail = stream->available();
    if (avail) {
      size_t rd = stream->readBytes(buf, min(avail, sizeof(buf)));
      if (rd > 0) {
        if (Update.write(buf, rd) != rd) {
          publishOtaStatus("error", 0, "خطا در نوشتن روی فلش ESP32");
          Update.abort();
          http.end();
          otaInProgress = false;
          return false;
        }
        written += rd;
        lastDataMs = millis();
        if (totalLen > 0) {
          int pct = (int)((written * 100UL) / (size_t)totalLen);
          if (pct >= lastReportedPct + 10 || pct == 100) {
            lastReportedPct = pct;
            publishOtaStatus("flashing", pct, "در حال نوشتن فریمور: " + String(pct) + "%");
          }
        }
      }
    } else {
      if (millis() - lastDataMs > 12000UL) {
        publishOtaStatus("error", 0, "وقفه در دریافت فایل از سرور");
        Update.abort();
        http.end();
        otaInProgress = false;
        return false;
      }
      delay(2);
    }
    serviceLed();
    if (mqtt.connected()) mqtt.loop();
  }

  http.end();
  if (Update.end(true)) {
    publishOtaStatus("success", 100, "آپدیت موفق! در حال ریستارت...");
    addLog("Remote OTA Success (" + String(written) + " bytes) -> Rebooting");
    mqtt.loop();
    delay(500);
    ESP.restart();
    return true;
  } else {
    publishOtaStatus("error", 0, String("خطای پایان آپدیت: ") + Update.errorString());
    otaInProgress = false;
    return false;
  }
}

// ================= ارتباط MQTT و تله‌متری =================
void publishTelemetry(bool force) {
  if (!mqtt.connected()) return;
  unsigned long now = millis();
  if (!force && (now - lastTelemetryMs < 3000)) return;
  lastTelemetryMs = now;

  JsonDocument doc;
  doc["deviceId"] = cfgDeviceId;
  doc["chipMac"] = WiFi.macAddress();
  doc["ip"] = WiFi.localIP().toString();
  doc["staHost"] = String(cfgDeviceId) + ".local";
  doc["ssid"] = WiFi.SSID();
  doc["bssid"] = WiFi.BSSIDstr();
  doc["apSsid"] = cfgApSsid;
  doc["apProtected"] = (strlen(cfgApPass) >= 8);
  doc["rssi"] = WiFi.RSSI();
  doc["wifiCount"] = (int)wifiProfiles.size();
  doc["phaseCount"] = phaseCount;
  doc["relayLogicMode"] = relayLogicMode;
  doc["benchTest"] = isBenchTestActive();
  doc["benchRem"] = getBenchTestRemSec();
  doc["v1"] = round(phaseVoltages[0] * 10.0f) / 10.0f;
  doc["v2"] = round(phaseVoltages[1] * 10.0f) / 10.0f;
  doc["v3"] = round(phaseVoltages[2] * 10.0f) / 10.0f;
  doc["mv1"] = (int)phaseMeanMv[0];
  doc["mv2"] = (int)phaseMeanMv[1];
  doc["mv3"] = (int)phaseMeanMv[2];
  doc["temp"] = sensorValid ? (round(currentTemp * 10.0f) / 10.0f) : -127.0f;
  doc["sensorOk"] = sensorValid;
  doc["relay"] = relayState;
  doc["powerMode"] = powerMode;
  doc["thermalLock"] = thermalLockout;
  doc["voltLock"] = voltLockout;
  doc["voltReason"] = voltLockReason;
  doc["voltStableRem"] = voltStableRemSec;
  doc["schedOff"] = schedForcesOff;
  doc["schedLabel"] = schedActiveLabel;
  doc["deviceEpoch"] = getCurrentUtcEpoch();
  doc["minersCount"] = (int)discoveredMinersCount;
  doc["drops"] = mqttDropCount;
  doc["mqttRc"] = lastMqttStateCode;
  doc["resetReason"] = getResetReasonText();
  if (lastCmdNote.length() > 0) doc["cmdNote"] = lastCmdNote;

  // ارسال تنظیمات حفاظت فعلی برد به سرور برای نمایش دقیق در داشبورد
  JsonObject cfg = doc["prot"].to<JsonObject>();
  cfg["tProt"] = tempProtEnabled;
  cfg["tLim"] = round((tempLimitDeci / 10.0f) * 10.0f) / 10.0f;
  cfg["tOff"] = round((tempOffsetDeci / 10.0f) * 10.0f) / 10.0f;
  cfg["tStrk"] = overheatStrikesLimit;
  cfg["vProt"] = voltProtEnabled;
  cfg["vMin"] = voltMinLimit;
  cfg["vMax"] = voltMaxLimit;
  cfg["vRest"] = voltRestoreSec;
  cfg["relLogic"] = relayLogicMode;
  cfg["pwrDelay"] = powerOnDelaySec;
  cfg["offCut"] = offlineCutSec;
  cfg["minUser"] = cfgMinerUser;

  String out;
  serializeJson(doc, out);
  mqtt.publish(topicTelemetry.c_str(), out.c_str(), false);
}

void publishMinersJson() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["deviceId"] = cfgDeviceId;
  JsonArray arr = doc["miners"].to<JsonArray>();

  if (xSemaphoreTake(stateMutex, pdMS_TO_TICKS(400))) {
    for (const auto& m : discoveredMiners) {
      JsonObject o = arr.add<JsonObject>();
      o["ip"] = m.ip;
      o["brand"] = m.brand;
      o["model"] = m.model;
      o["th"] = round(m.hashrateTH * 100.0f) / 100.0f;
      o["temp"] = round(m.tempMax * 10.0f) / 10.0f;
      o["chipTemp"] = round(m.chipTempMax * 10.0f) / 10.0f;
      o["fan"] = m.fanRpmMax;
      o["watt"] = round(m.psuPowerW);
      o["vin"] = round(m.psuVin * 10.0f) / 10.0f;
      o["iin"] = round(m.psuIin * 100.0f) / 100.0f;
      o["pool"] = m.pool;
      o["up"] = m.uptimeSec;
      o["proto"] = m.proto;
    }
    xSemaphoreGive(stateMutex);
  }

  String out;
  serializeJson(doc, out);
  mqtt.publish(topicMiners.c_str(), out.c_str(), true);
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  String msg;
  msg.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) msg += (char)payload[i];
  String top = String(topic);

  if (top == topicCmdRelay) {
    if (msg == "TEST_60S") {
      if (clearThermalLockout(false)) {
        manualOffOverride = false;
        saveFlag("manOff", false);
        relayBenchTestUntilMs = millis() + 60000UL;
        setRelay(true, false);
        lastCmdNote = "Relay 60s Bench Test Started";
        addLog("Relay 60s Bench Test Started via Server (Bypassing VoltLock)");
      } else {
        lastCmdNote = "Refused TEST_60S: ThermalLock active";
      }
    } else if (msg == "ON" || msg == "1") {
      if (voltLockout && !isBenchTestActive()) {
        lastCmdNote = "Refused ON: VoltLock (" + voltLockReason + ")";
        addLog("Refused Relay ON: VoltLock active (" + voltLockReason + "). Use TEST_60S for bench test.");
      } else if (clearThermalLockout(false)) {
        manualOffOverride = false;
        voltWasAutoCut = false;
        saveFlag("manOff", false);
        saveFlag("vAutoCut", false);
        setRelay(true, true);
        lastCmdNote = "Relay ON OK";
      } else {
        lastCmdNote = "Refused ON: ThermalLock active";
      }
    } else if (msg == "OFF" || msg == "0") {
      relayBenchTestUntilMs = 0;
      manualOffOverride = true;
      voltWasAutoCut = false;
      saveFlag("manOff", true);
      saveFlag("vAutoCut", false);
      setRelay(false, true);
      lastCmdNote = "Relay OFF OK";
    }
    publishTelemetry(true);
  } else if (top == topicCmdConfig) {
    JsonDocument doc;
    if (!deserializeJson(doc, msg)) {
      if (doc["phaseCount"].is<uint8_t>()) phaseCount = constrain((int)doc["phaseCount"], 1, 3);
      if (doc["relayLogicMode"].is<int>()) {
        relayLogicMode = (uint8_t)constrain((int)doc["relayLogicMode"], 0, 2);
        applyRelayPin(relayState);
        addLog("Relay Logic Mode changed to: " + String(relayLogicMode));
      }
      if (doc["powerMode"].is<uint8_t>()) powerMode = constrain((int)doc["powerMode"], 0, 2);
      if (doc["powerOnDelaySec"].is<int>()) powerOnDelaySec = (uint16_t)constrain((int)doc["powerOnDelaySec"], 0, 600);
      if (doc["offlineCutSec"].is<int>()) offlineCutSec = (uint32_t)constrain((int)doc["offlineCutSec"], 0, 86400);

      if (doc["tempProtEnabled"].is<bool>()) tempProtEnabled = doc["tempProtEnabled"].as<bool>();
      if (doc["tempLimit"].is<float>()) tempLimitDeci = (int16_t)constrain((int)round(doc["tempLimit"].as<float>() * 10.0f), 200, 1200);
      if (doc["tempOffset"].is<float>()) tempOffsetDeci = (int16_t)constrain((int)round(doc["tempOffset"].as<float>() * 10.0f), -200, 200);
      if (doc["overheatStrikesLimit"].is<int>()) overheatStrikesLimit = (uint8_t)constrain((int)doc["overheatStrikesLimit"], 1, 15);

      if (doc["voltProtEnabled"].is<bool>()) voltProtEnabled = doc["voltProtEnabled"].as<bool>();
      if (doc["voltMin"].is<float>()) voltMinLimit = constrain(doc["voltMin"].as<float>(), 80.0f, 220.0f);
      if (doc["voltMax"].is<float>()) voltMaxLimit = constrain(doc["voltMax"].as<float>(), 200.0f, 300.0f);
      if (doc["voltRestoreSec"].is<int>()) voltRestoreSec = (uint16_t)constrain((int)doc["voltRestoreSec"], 3, 1800);

      if (doc["minerUser"].is<const char*>()) strlcpy(cfgMinerUser, doc["minerUser"].as<String>().c_str(), sizeof(cfgMinerUser));
      if (doc["minerPass"].is<const char*>()) strlcpy(cfgMinerPass, doc["minerPass"].as<String>().c_str(), sizeof(cfgMinerPass));

      if (doc["unlock"].is<bool>() && doc["unlock"].as<bool>()) {
        clearThermalLockout(false);
      }
      if (doc["forceUnlock"].is<bool>() && doc["forceUnlock"].as<bool>()) {
        clearThermalLockout(true);
      }

      bool apChanged = false;
      if (doc["apSsid"].is<const char*>()) {
        String s = doc["apSsid"].as<String>();
        s.trim();
        if (s.length() > 0) {
          strlcpy(cfgApSsid, s.c_str(), sizeof(cfgApSsid));
          apChanged = true;
        }
      }
      if (doc["apPass"].is<const char*>()) {
        String p = doc["apPass"].as<String>();
        if (p.length() == 0) {
          cfgApPass[0] = '\\0';
          apChanged = true;
        } else if (p.length() >= 8) {
          strlcpy(cfgApPass, p.c_str(), sizeof(cfgApPass));
          apChanged = true;
        }
      }
      if (doc["reboot"].is<bool>() && doc["reboot"].as<bool>()) {
        saveSettings();
        ESP.restart();
      }
      saveSettings();
      if (apChanged) applySoftApConfig();
      addLog("Remote Config Updated via MQTT");
      publishTelemetry(true);
    }
  } else if (top == topicCmdSchedule) {
    schedJsonStored = msg;
    parseSchedulesJson(msg);
    prefs.begin("silentsho", false);
    prefs.putString("schedJson", schedJsonStored);
    prefs.end();
    addLog("Schedule Rules Updated (" + String(schedules.size()) + " rules)");
    serviceScheduler();
    publishTelemetry(true);
  } else if (top == topicCmdTime) {
    JsonDocument tdoc;
    if (!deserializeJson(tdoc, msg)) {
      uint32_t ep = tdoc["epoch"] | 0UL;
      int32_t tz = tdoc["tzOffsetSec"] | tzOffsetSec;
      syncClockEpoch(ep, tz);
    }
  } else if (top == topicCmdMiner) {
    JsonDocument doc;
    if (!deserializeJson(doc, msg)) {
      String targetIp = doc["ip"] | "";
      String action = doc["action"] | "";
      if (action == "scan") {
        scanRequestedNow = true;
      } else if (targetIp.length() >= 7) {
        executeUniversalMinerAction(targetIp, action, doc);
        scanRequestedNow = true;
      }
    }
  } else if (top == topicCmdProxy) {
    JsonDocument pdoc;
    if (!deserializeJson(pdoc, msg) && proxyQueue) {
      ProxyJob* job = new ProxyJob();
      job->reqId = pdoc["reqId"] | "";
      job->ip = pdoc["ip"] | "";
      job->method = pdoc["method"] | "GET";
      job->path = pdoc["path"] | "/";
      job->contentType = pdoc["ct"] | "";
      job->authUser = pdoc["authU"] | "";
      job->authPass = pdoc["authP"] | "";
      job->cookie = pdoc["cookie"] | "";
      job->bodyB64 = pdoc["bodyB64"] | "";
      if (job->reqId.length() > 0 && job->ip.length() >= 7) {
        if (xQueueSend(proxyQueue, &job, 0) != pdTRUE) {
          delete job;
        }
      } else {
        delete job;
      }
    }
  } else if (top == topicCmdOta) {
    JsonDocument odoc;
    if (!deserializeJson(odoc, msg)) {
      String url = odoc["url"] | "";
      String md5 = odoc["md5"] | "";
      if (url.startsWith("http://") || url.startsWith("https://")) {
        pendingOtaUrl = url;
        pendingOtaMd5 = md5;
      }
    }
  }
}

void serviceWifiSta() {
  if (wifiProfiles.empty()) {
    mdnsStarted = false;
    return;
  }

  if (WiFi.status() == WL_CONNECTED) {
    if (wifiFailAttempts > 0 || lastLocationCheckinMs == 0) {
      wifiFailAttempts = 0;
      firstLocationSent = false;
      lastLocationCheckinMs = 0;
      addLog("WiFi Connected! SSID: " + WiFi.SSID() + " | IP: " + WiFi.localIP().toString());
    }
    if (!ntpStarted) {
      ntpStarted = true;
      configTime(0, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
    }
    if (!mdnsStarted) {
      MDNS.end();
      if (MDNS.begin((const char*)cfgDeviceId)) {
        MDNS.addService("http", "tcp", 80);
        MDNS.addServiceTxt("http", "tcp", "id", (const char*)cfgDeviceId);
        mdnsStarted = true;
        addLog("mDNS Active: http://" + String(cfgDeviceId) + ".local (or http://" + WiFi.localIP().toString() + ")");
      }
    }
    if (!arduinoOtaStarted) {
      ArduinoOTA.setHostname((const char*)cfgDeviceId);
      ArduinoOTA.onStart([]() { otaInProgress = true; addLog("ArduinoOTA LAN Update Started"); });
      ArduinoOTA.onEnd([]() { otaInProgress = false; addLog("ArduinoOTA Success!"); });
      ArduinoOTA.onError([](ota_error_t err) { otaInProgress = false; addLog("ArduinoOTA Error: " + String((int)err)); });
      ArduinoOTA.begin();
      arduinoOtaStarted = true;
    }
    return;
  }

  if (mdnsStarted) {
    mdnsStarted = false;
    addLog("WiFi Disconnected -> Rotating saved profiles...");
  }

  unsigned long now = millis();
  if (lastWifiAttemptMs == 0 || (now - lastWifiAttemptMs >= 12000UL)) {
    if (lastWifiAttemptMs != 0 && wifiProfiles.size() > 1) {
      activeWifiIdx = (activeWifiIdx + 1) % (int)wifiProfiles.size();
      syncActiveWifiChars();
    }
    lastWifiAttemptMs = now;
    wifiFailAttempts++;
    addLog("Connecting WiFi [" + String(activeWifiIdx + 1) + "/" + String(wifiProfiles.size()) + "]: " + String(cfgWifiSsid) + " (try #" + String(wifiFailAttempts) + ")");
    WiFi.setHostname((const char*)cfgDeviceId);
    WiFi.begin((const char*)cfgWifiSsid, (const char*)cfgWifiPass);
  }
}

void ensureMqttConnected() {
  if (WiFi.status() != WL_CONNECTED || mqtt.connected() || otaInProgress) return;
  unsigned long now = millis();
  if (lastMqttReconnectMs != 0 && (now - lastMqttReconnectMs < 3000UL)) return;
  lastMqttReconnectMs = now;

  mqtt.setServer(cfgMqttHost, cfgMqttPort);
  String clientId = "ESP32_" + String(cfgDeviceId) + "_" + String((uint32_t)ESP.getEfuseMac(), HEX);
  bool ok = mqtt.connect(clientId.c_str(), cfgMqttUser, cfgMqttPass, topicStatus.c_str(), 1, true, "offline");
  lastMqttStateCode = mqtt.state();

  if (ok) {
    mqttNetClient.setNoDelay(true);
    prevMqttConnected = true;
    mqttIsUpForCore0 = true;
    addLog("MQTT Connected to " + String(cfgMqttHost) + ":" + String(cfgMqttPort));
    mqttVerifiedOnce = true;
    serverDisconnectMs = 0;
    offlineCutTriggered = false;
    mqtt.publish(topicStatus.c_str(), "online", true);
    mqtt.subscribe(topicCmdRelay.c_str());
    mqtt.subscribe(topicCmdConfig.c_str());
    mqtt.subscribe(topicCmdMiner.c_str());
    mqtt.subscribe(topicCmdSchedule.c_str());
    mqtt.subscribe(topicCmdTime.c_str());
    mqtt.subscribe(topicCmdProxy.c_str());
    mqtt.subscribe(topicCmdOta.c_str());
    publishTelemetry(true);
  } else {
    mqttIsUpForCore0 = false;
    String hint = (lastMqttStateCode == 5) ? " (Wrong MQTT User/Pass! Match server creds.json)" :
                  (lastMqttStateCode == -2) ? " (Server unreachable / No internet!)" : "";
    addLog("MQTT Connect Failed rc=" + String(lastMqttStateCode) + hint);
  }
}

// ================= ۱) صفحه محلی مشتری (۱۰۰٪ بدون اطلاعات سرور، MQTT یا مکان‌یابی) =================
const char LOCAL_HTML_PAGE[] PROGMEM = R"SILENTSHO_HTML(
<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>تنظیمات وای‌فای و وضعیت دستگاه SilentSho Pro</title>
<style>
  *{box-sizing:border-box}
  body{font-family:Tahoma,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:12px;font-size:13px}
  .wrap{max-width:780px;margin:0 auto}
  .card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px;margin-bottom:12px}
  h1{font-size:17px;margin:0 0 6px}
  h2{font-size:14px;margin:0 0 10px;border-bottom:1px solid #e2e8f0;padding-bottom:6px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px}
  .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px}
  .k{font-size:11px;color:#475569}
  .v{font-size:14px;font-weight:bold;margin-top:2px;font-family:monospace,Tahoma}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
  @media(max-width:600px){.row{grid-template-columns:1fr}}
  label{display:block;font-size:11px;font-weight:bold;margin-bottom:3px}
  input,select{width:100%;padding:7px 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;font-size:12px}
  .btn{border:none;border-radius:8px;padding:8px 12px;font-family:Tahoma,sans-serif;font-weight:bold;font-size:12px;cursor:pointer;margin-top:6px}
  .b-ok{background:#15803d;color:#fff}
  .b-sec{background:#0369a1;color:#fff}
  .b-off{background:#dc2626;color:#fff}
  .b-dark{background:#1e293b;color:#fff}
  .witem{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;margin-bottom:6px}
  .msg{padding:8px;border-radius:8px;margin-top:8px;font-size:12px;display:none}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>تنظیمات وای‌فای و وضعیت دستگاه SilentSho Pro</h1>
    <div id="c-hdr" style="font-size:12px;color:#475569">در حال خواندن وضعیت دستگاه...</div>
  </div>

  <div class="card">
    <h2>وضعیت سنسورها و برق دستگاه</h2>
    <div class="grid" id="c-grid"></div>
  </div>

  <div class="card">
    <h2>۱. مودم‌های وای‌فای ذخیره‌شده (حداکثر ۴ شبکه + اتصال خودکار)</h2>
    <div id="wifi-list" style="margin-bottom:10px"></div>
    <button class="btn b-sec" type="button" onclick="scanWifi()">جستجوی وای‌فای‌های اطراف</button>
    <div id="scan-list" style="margin:8px 0;font-size:12px"></div>
    <form id="wifi-form" onsubmit="saveWifi(event)">
      <div class="row">
        <div><label>نام وای‌فای مودم (WiFi SSID)</label><input id="wSsid" dir="ltr" required /></div>
        <div><label>رمز وای‌فای مودم (WiFi Password)</label><input id="wPass" dir="ltr" /></div>
      </div>
      <button class="btn b-ok" type="submit">افزودن / بروزرسانی و اتصال به وای‌فای</button>
      <div id="wifi-msg" class="msg"></div>
    </form>
  </div>

  <div class="card">
    <h2>۲. تغییر نام و رمز هات‌اسپات خود دستگاه</h2>
    <form id="ap-form" onsubmit="saveAp(event)">
      <div class="row">
        <div><label>نام هات‌اسپات دستگاه</label><input id="apSsid" dir="ltr" maxlength="32" required /></div>
        <div><label>رمز هات‌اسپات (خالی = بدون رمز | حداقل ۸ کاراکتر)</label><input id="apPass" dir="ltr" maxlength="64" placeholder="خالی یا حداقل ۸ کاراکتر" /></div>
      </div>
      <button class="btn b-sec" type="submit">ذخیره نام و رمز هات‌اسپات</button>
      <div id="ap-msg" class="msg"></div>
    </form>
  </div>

  <div class="card">
    <h2>۳. نوع برق ورودی دستگاه</h2>
    <form id="phase-form" onsubmit="savePhase(event)">
      <div class="row">
        <div><label>تعداد فاز فعال</label><select id="pCnt"><option value="1">۱ فاز</option><option value="2">۲ فاز</option><option value="3">۳ فاز</option></select></div>
      </div>
      <button class="btn b-dark" type="submit">ذخیره نوع برق</button>
      <div id="phase-msg" class="msg"></div>
    </form>
  </div>
</div>

<script>
let cLoaded = false;
function esc(v) {
  return String(v === undefined || v === null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function showMsg(id, ok, text) {
  const el = document.getElementById(id);
  el.style.display = 'block';
  el.style.background = ok ? '#dcfce7' : '#fee2e2';
  el.style.color = ok ? '#166534' : '#991b1b';
  el.textContent = text;
}
function renderWifiProfiles(list, activeIdx, connectedSsid) {
  const box = document.getElementById('wifi-list');
  if (!Array.isArray(list) || !list.length) {
    box.innerHTML = '<div style="font-size:12px;color:#64748b">هنوز هیچ وای‌فایی ذخیره نشده است.</div>';
    return;
  }
  box.innerHTML = list.map((w, idx) => {
    const isAct = (connectedSsid && w.ssid === connectedSsid) || idx === activeIdx;
    return '<div class="witem">' +
      '<div><b dir="ltr">' + esc(w.ssid) + '</b> ' + (isAct ? '<span style="font-size:11px;color:#15803d;font-weight:bold">(فعال)</span>' : '') + '</div>' +
      '<div style="display:flex;gap:6px">' +
        '<button type="button" class="btn b-sec" style="margin:0;padding:5px 9px" onclick="useWifi(' + idx + ')">اتصال</button>' +
        '<button type="button" class="btn b-off" style="margin:0;padding:5px 9px" onclick="delWifi(' + idx + ')">حذف</button>' +
      '</div>' +
    '</div>';
  }).join('');
}
async function refreshPublic() {
  try {
    const r = await fetch('/api/state');
    const d = await r.json();
    const lanLink = (d.wifiConnected && d.staIp && d.staIp !== '0.0.0.0')
      ? ('<a href="http://' + esc(d.staIp) + '" target="_blank" dir="ltr">http://' + esc(d.staIp) + '</a>')
      : '';
    document.getElementById('c-hdr').innerHTML =
      'کد ماژول: <b dir="ltr">' + esc(d.deviceId || '-') + '</b> · وای‌فای: <b>' + (d.wifiConnected ? ('متصل (' + lanLink + ')') : 'منتظر اتصال') + '</b> · لینک شبکه: <code dir="ltr">http://' + esc(d.mdnsHost || ((d.deviceId || 'silentsho-01') + '.local')) + '</code> · هات‌اسپات: <b dir="ltr">' + esc(d.apSsid) + '</b>';
    document.getElementById('c-grid').innerHTML =
      '<div class="box"><div class="k">فاز ۱</div><div class="v">' + esc(d.v1) + ' V</div></div>' +
      (Number(d.phaseCount) >= 2 ? '<div class="box"><div class="k">فاز ۲</div><div class="v">' + esc(d.v2) + ' V</div></div>' : '') +
      (Number(d.phaseCount) >= 3 ? '<div class="box"><div class="k">فاز ۳</div><div class="v">' + esc(d.v3) + ' V</div></div>' : '') +
      '<div class="box"><div class="k">دمای دستگاه</div><div class="v">' + (d.sensorOk ? (esc(d.temp) + ' °C') : 'وصل نیست') + '</div></div>' +
      '<div class="box"><div class="k">وضعیت خروجی برق</div><div class="v">' + (d.relay ? 'روشن ⚡' : 'خاموش ⛔') + '</div></div>' +
      '<div class="box"><div class="k">ایمنی حفاظت ولتاژ</div><div class="v" style="font-size:12px">' + (d.benchTestRemSec ? ('تست رله (' + esc(d.benchTestRemSec) + 'ث)') : (d.voltLock ? 'قفل (برق خارج از بازه/قطع)' : (d.thermalLock ? 'قفل حرارتی' : 'نرمال ✅'))) + '</div></div>';
    renderWifiProfiles(d.wifiProfiles || [], Number(d.activeWifiIdx || 0), d.staSsid || '');
    if (!cLoaded && d.cfg) {
      cLoaded = true;
      document.getElementById('wSsid').value = d.cfg.wSsid || '';
      document.getElementById('wPass').value = d.cfg.wPass || '';
      document.getElementById('apSsid').value = d.cfg.apSsid || '';
      document.getElementById('apPass').value = d.cfg.apPass || '';
      document.getElementById('pCnt').value = String(d.cfg.phaseCount || 3);
    }
  } catch (e) {}
}
async function scanWifi() {
  const el = document.getElementById('scan-list');
  el.textContent = 'در حال اسکن غیرمسدودکننده وای‌فای...';
  try {
    for (let t = 0; t < 8; t++) {
      const r = await fetch('/api/scan');
      const data = await r.json();
      const nets = Array.isArray(data) ? data : (data.nets || []);
      if (!data.scanning || t >= 5) {
        el.innerHTML = '';
        if (!nets.length) { el.textContent = 'شبکه‌ای پیدا نشد'; return; }
        nets.forEach(n => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn b-dark';
          btn.style.margin = '3px';
          btn.textContent = n.ssid + ' (' + n.rssi + ')';
          btn.addEventListener('click', () => { document.getElementById('wSsid').value = n.ssid; });
          el.appendChild(btn);
        });
        return;
      }
      await new Promise(res => setTimeout(res, 750));
    }
  } catch (e) { el.textContent = 'خطا در اسکن'; }
}
async function saveWifi(e) {
  e.preventDefault();
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addWifi: { ssid: document.getElementById('wSsid').value, pass: document.getElementById('wPass').value } })
  });
  showMsg('wifi-msg', true, 'به لیست مودم‌ها اضافه شد! در حال اتصال...');
  setTimeout(refreshPublic, 1000);
}
async function useWifi(idx) {
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ useWifiIdx: idx })
  });
  showMsg('wifi-msg', true, 'اتصال به مودم انتخاب‌شده آغاز شد.');
  setTimeout(refreshPublic, 1000);
}
async function delWifi(idx) {
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delWifiIdx: idx })
  });
  showMsg('wifi-msg', true, 'مودم از لیست حذف شد.');
  setTimeout(refreshPublic, 800);
}
async function saveAp(e) {
  e.preventDefault();
  const apPass = document.getElementById('apPass').value;
  if (apPass.length > 0 && apPass.length < 8) {
    showMsg('ap-msg', false, 'خطا: رمز هات‌اسپات باید خالی باشد یا حداقل ۸ کاراکتر داشته باشد.');
    return;
  }
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apSsid: document.getElementById('apSsid').value, apPass: apPass })
  });
  showMsg('ap-msg', true, 'نام و رمز هات‌اسپات ذخیره و اعمال شد (وای‌فای مودم قطع نشد).');
  setTimeout(refreshPublic, 1000);
}
async function savePhase(e) {
  e.preventDefault();
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phaseCount: Number(document.getElementById('pCnt').value || 3) })
  });
  showMsg('phase-msg', true, 'تعداد فاز ذخیره شد ✅');
  setTimeout(refreshPublic, 800);
}
refreshPublic();
setInterval(refreshPublic, 2500);
</script>
</body>
</html>
)SILENTSHO_HTML";

// ================= ۲) کنسول مخفی نصاب/سازنده (/tech) — بدون نمایش رمز سرور + تست رله + OTA =================
const char LOCAL_TECH_HTML_PAGE[] PROGMEM = R"SILENTSHO_TECH(
<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>کنسول مخفی فنی و دیباگ ESP32 (/tech)</title>
<style>
  *{box-sizing:border-box}
  body{font-family:Tahoma,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:12px;font-size:13px}
  .wrap{max-width:860px;margin:0 auto}
  .card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px;margin-bottom:12px}
  h1{font-size:17px;margin:0 0 6px}
  h2{font-size:14px;margin:0 0 10px;border-bottom:1px solid #e2e8f0;padding-bottom:6px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px}
  .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px}
  .k{font-size:11px;color:#475569}
  .v{font-size:14px;font-weight:bold;margin-top:2px;font-family:monospace,Tahoma}
  .log{background:#0f172a;color:#a7f3d0;font-family:monospace;font-size:11px;line-height:1.65;padding:10px;border-radius:8px;max-height:240px;overflow-y:auto;direction:ltr;text-align:left;white-space:pre-wrap;word-break:break-word}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
  @media(max-width:600px){.row{grid-template-columns:1fr}}
  label{display:block;font-size:11px;font-weight:bold;margin-bottom:3px}
  input,select{width:100%;padding:7px 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;font-size:12px}
  .btn{border:none;border-radius:8px;padding:8px 12px;font-family:Tahoma,sans-serif;font-weight:bold;font-size:12px;cursor:pointer;margin-left:6px;margin-top:6px}
  .b-ok{background:#15803d;color:#fff}
  .b-off{background:#dc2626;color:#fff}
  .b-sec{background:#0369a1;color:#fff}
  .b-warn{background:#d97706;color:#fff}
  .b-dark{background:#1e293b;color:#fff}
  .witem{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:7px 10px;margin-bottom:6px}
  .msg{padding:8px;border-radius:8px;margin-top:8px;font-size:12px;display:none}
  .pbar{width:100%;height:12px;background:#e2e8f0;border-radius:999px;overflow:hidden;margin-top:8px;display:none}
  .pfill{height:100%;width:0%;background:#0284c7;transition:width .2s}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>کنسول فنی و دیباگ ESP32 (<span dir="ltr">/tech</span>)</h1>
    <div id="hdr-sub" style="font-size:12px;color:#475569">در حال دریافت اطلاعات لحظه‌ای از برد...</div>
  </div>

  <div class="card">
    <h2>۱. وضعیت سخت‌افزار، درایو رله و مقادیر خام ADC</h2>
    <div class="grid" id="hw-grid"></div>
    <div style="margin-top:10px">
      <button class="btn b-ok" onclick="act('relayOn')">روشن کردن رله (طبق ایمنی ولتاژ)</button>
      <button class="btn b-warn" onclick="act('relayTest')">تست ۶۰ ثانیه‌ای رله (بدون ۲۲۰V)</button>
      <button class="btn b-off" onclick="act('relayOff')">خاموش کردن رله</button>
      <button class="btn b-sec" onclick="act('unlock')">ریست قفل‌ها</button>
      <button class="btn b-dark" onclick="act('reboot')">ریبوت ESP32</button>
    </div>
    <div id="act-msg" class="msg"></div>
  </div>

  <div class="card">
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:10px">
      <h2 style="margin:0;border:none;padding:0">۲. لاگ زنده رویدادهای داخل ESP32</h2>
      <button class="btn b-sec" type="button" id="copy-log-btn" style="margin:0" onclick="copyLogs()">کپی کامل لاگ و وضعیت سخت‌افزار</button>
    </div>
    <div class="log" id="log-box">Loading...</div>
  </div>

  <div class="card">
    <h2>۳. چند وای‌فای با Failover خودکار (تا ۴ مودم) + هات‌اسپات</h2>
    <div id="wifi-list" style="margin-bottom:8px"></div>
    <button class="btn b-sec" type="button" onclick="scanWifi()">جستجوی وای‌فای‌های اطراف</button>
    <div id="scan-list" style="margin:8px 0;font-size:12px"></div>
    <form onsubmit="saveTechWifi(event)">
      <div class="row">
        <div><label>نام وای‌فای مودم (WiFi SSID)</label><input id="wSsid" dir="ltr" /></div>
        <div><label>رمز وای‌فای مودم (WiFi Password)</label><input id="wPass" dir="ltr" /></div>
      </div>
      <div class="row">
        <div><label>نام هات‌اسپات باکس</label><input id="apSsid" dir="ltr" maxlength="32" /></div>
        <div><label>رمز هات‌اسپات (خالی=باز | ≥۸ کاراکتر)</label><input id="apPass" dir="ltr" maxlength="64" /></div>
      </div>
      <button class="btn b-ok" type="submit">افزودن/اتصال وای‌فای و ذخیره هات‌اسپات</button>
      <div id="tw-msg" class="msg"></div>
    </form>
  </div>

  <div class="card" style="border:2px solid #cbd5e1;background:#f8fafc;">
    <h2>۴. تنظیمات سخت‌افزاری ماژول و درایور رله (سرور مرکزی ثابت و امن است)</h2>
    <form onsubmit="saveTechHw(event)">
      <div class="row">
        <div><label>کد یکتای باکس (Device ID / mDNS .local)</label><input id="devId" dir="ltr" /></div>
        <div><label>تعداد فاز فعال</label><select id="pCnt"><option value="1">1 فاز (G34)</option><option value="2">2 فاز (G34, G35)</option><option value="3">3 فاز (G34, G35, G32)</option></select></div>
      </div>
      <div class="row">
        <div>
          <label>منطق درایو رله ۵ ولت روی GPIO23</label>
          <select id="relLogic">
            <option value="0">Open-Drain Hi-Z (مخصوص ماژول 2TY PNP — رفع نیمه‌روشن ماندن LED)</option>
            <option value="1">Active-LOW Push-Pull (روشن با LOW)</option>
            <option value="2">Active-HIGH Push-Pull (مخصوص ماژول J3Y NPN)</option>
          </select>
        </div>
      </div>
      <button class="btn b-dark" type="submit">ذخیره تنظیمات ماژول و منطق رله</button>
      <div id="tm-msg" class="msg"></div>
    </form>
  </div>

  <div class="card">
    <h2>۵. آپدیت بی‌سیم فریمور بدون کابل USB (Wireless OTA + ArduinoOTA)</h2>
    <p style="font-size:12px;color:#475569;margin:0 0 8px">از منوی Sketch → Export Compiled Binary در Arduino فایل <code>.bin</code> بسازید و اینجا آپلود کنید (یا از پورت شبکه ArduinoOTA استفاده نمایید):</p>
    <form onsubmit="uploadOta(event)">
      <input type="file" id="ota-file" accept=".bin" required style="margin-bottom:8px" />
      <button class="btn b-dark" type="submit" id="ota-btn">شروع آپدیت بی‌سیم (.bin)</button>
      <div class="pbar" id="ota-pbar"><div class="pfill" id="ota-pfill"></div></div>
      <div id="ota-msg" class="msg"></div>
    </form>
  </div>
</div>

<script>
let cfgLoaded = false;
let lastStateObj = null;
function esc(v) {
  return String(v === undefined || v === null ? '' : v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function showMsg(id, ok, text) {
  const el = document.getElementById(id);
  el.style.display = 'block';
  el.style.background = ok ? '#dcfce7' : '#fee2e2';
  el.style.color = ok ? '#166534' : '#991b1b';
  el.textContent = text;
}
function renderWifiProfiles(list, activeIdx, connectedSsid) {
  const box = document.getElementById('wifi-list');
  if (!Array.isArray(list) || !list.length) {
    box.innerHTML = '<div style="font-size:12px;color:#64748b">وای‌فای ذخیره نشده است.</div>';
    return;
  }
  box.innerHTML = list.map((w, idx) => {
    const isAct = (connectedSsid && w.ssid === connectedSsid) || idx === activeIdx;
    return '<div class="witem">' +
      '<div><b dir="ltr">' + esc(w.ssid) + '</b> ' + (isAct ? '<span style="font-size:11px;color:#15803d;font-weight:bold">(فعال)</span>' : '') + '</div>' +
      '<div style="display:flex;gap:6px">' +
        '<button type="button" class="btn b-sec" style="margin:0;padding:5px 9px" onclick="useWifi(' + idx + ')">اتصال</button>' +
        '<button type="button" class="btn b-off" style="margin:0;padding:5px 9px" onclick="delWifi(' + idx + ')">حذف</button>' +
      '</div>' +
    '</div>';
  }).join('');
}
function explainMqttRc(rc) {
  if (rc === 5) return 'rc=5 (رمز/نام MQTT در کد ESP32 با سرور یکی نیست!)';
  if (rc === 4) return 'rc=4 (فرمت نام/رمز MQTT نامعتبر)';
  if (rc === -2) return 'rc=-2 (سرور در دسترس نیست یا اینترنت قطع است)';
  if (rc === -3 || rc === -4) return 'rc=' + rc + ' (وقفه ارتباط با بروکر)';
  return 'rc=' + rc;
}
function copyLogs() {
  const d = lastStateObj;
  const lines = [
    '=== SilentSho Pro ESP32 Tech Report ===',
    d ? ('Uptime: ' + d.uptimeSec + 's | Reset: ' + d.resetReason + ' | Epoch: ' + (d.epoch || 0)) : '',
    d ? ('WiFi: ' + (d.wifiConnected ? ('Connected ' + d.staIp + ' (' + (d.staSsid || '') + ')') : 'Disconnected') + ' | MQTT: ' + (d.mqttConnected ? 'Connected' : explainMqttRc(d.mqttRc)) + ' | Drops: ' + (d.mqttDrops || 0)) : '',
    d ? ('RelayMode: ' + d.relayLogicMode + ' | Relay(G23): ' + (d.relay ? 'ON' : 'OFF') + (d.benchTestRemSec ? (' | BenchTest: ' + d.benchTestRemSec + 's') : '') + (d.cmdNote ? (' | Note: ' + d.cmdNote) : '')) : '',
    d ? ('L1(G34): ' + d.v1 + 'V (ADC=' + d.mv1 + 'mV, AC=' + d.rms1 + 'mV)') : '',
    d ? ('L2(G35): ' + d.v2 + 'V (ADC=' + d.mv2 + 'mV, AC=' + d.rms2 + 'mV)') : '',
    d ? ('L3(G32): ' + d.v3 + 'V (ADC=' + d.mv3 + 'mV, AC=' + d.rms3 + 'mV)') : '',
    d ? ('DS18B20(G4): ' + (d.sensorOk ? (d.temp + 'C') : 'NOT_FOUND') + ' | Lock: ' + (d.voltLock ? d.voltReason : (d.thermalLock ? 'THERMAL' : 'NONE'))) : '',
    '--- Live Logs ---',
    (d && Array.isArray(d.logs)) ? d.logs.join('\\n') : document.getElementById('log-box').textContent
  ].filter(Boolean).join('\\n');
  const btn = document.getElementById('copy-log-btn');
  const markOk = () => {
    btn.textContent = 'کپی شد! ✅ آماده پیست';
    setTimeout(() => { btn.textContent = 'کپی کامل لاگ و وضعیت سخت‌افزار'; }, 2200);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(lines).then(markOk).catch(() => fallbackCopy(lines, markOk));
  } else { fallbackCopy(lines, markOk); }
}
function fallbackCopy(text, cb) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); cb(); } catch (e) {}
  document.body.removeChild(ta);
}
async function refreshState() {
  try {
    const r = await fetch('/api/tech-state');
    const d = await r.json();
    lastStateObj = d;
    const lanTech = (d.wifiConnected && d.staIp && d.staIp !== '0.0.0.0')
      ? ('<a href="http://' + esc(d.staIp) + '/tech" target="_blank" dir="ltr">http://' + esc(d.staIp) + '/tech</a>')
      : 'قطع';
    const mqttTxt = d.mqttConnected
      ? '<span style="color:#15803d;font-weight:bold">متصل ✅</span>'
      : ('<span style="color:#dc2626;font-weight:bold">قطع — ' + esc(explainMqttRc(d.mqttRc)) + '</span>');
    document.getElementById('hdr-sub').innerHTML =
      'آپ‌تایم: <b>' + esc(d.uptimeSec) + 's</b> | وای‌فای: <b>' + (d.wifiConnected ? (esc(d.staSsid || '') + ' (' + lanTech + ')') : 'در حال تلاش بین مودم‌ها') + '</b> | مDNS: <code dir="ltr">http://' + esc(d.mdnsHost || 'silentsho-01.local') + '/tech</code> | MQTT: ' + mqttTxt + ' | قطعی‌ها: <b>' + esc(d.mqttDrops || 0) + '</b>';
    document.getElementById('hw-grid').innerHTML =
      '<div class="box"><div class="k">فاز ۱ (G34)</div><div class="v">' + esc(d.v1) + ' V</div><div class="k">ADC: ' + esc(d.mv1) + ' mV | AC: ' + esc(d.rms1) + ' mV</div></div>' +
      '<div class="box"><div class="k">فاز ۲ (G35)</div><div class="v">' + esc(d.v2) + ' V</div><div class="k">ADC: ' + esc(d.mv2) + ' mV | AC: ' + esc(d.rms2) + ' mV</div></div>' +
      '<div class="box"><div class="k">فاز ۳ (G32)</div><div class="v">' + esc(d.v3) + ' V</div><div class="k">ADC: ' + esc(d.mv3) + ' mV | AC: ' + esc(d.rms3) + ' mV</div></div>' +
      '<div class="box"><div class="k">سنسور دما DS18B20 (G4)</div><div class="v">' + (d.sensorOk ? (esc(d.temp) + ' °C') : 'پیدا نشد!') + '</div><div class="k">' + (d.sensorOk ? 'سالم' : 'در تست بردبرد اشکالی ندارد') + '</div></div>' +
      '<div class="box"><div class="k">رله (G23 · حالت ' + esc(d.relayLogicMode) + ')</div><div class="v">' + (d.relay ? 'روشن ⚡' : 'خاموش ⛔') + '</div><div class="k">' + (d.benchTestRemSec ? ('تست ۶۰ث: ' + esc(d.benchTestRemSec) + 's') : (d.voltLock ? (esc(d.voltReason) + ' — تست ۶۰ثانیه را بزنید') : (d.thermalLock ? 'قفل دما' : 'بدون قفل'))) + '</div></div>' +
      '<div class="box"><div class="k">حافظه آزاد / ماینرها</div><div class="v">' + Math.round((d.freeHeap || 0) / 1024) + ' KB</div><div class="k">ماینر: ' + esc(d.miners) + ' · ریست: ' + esc(d.resetReason || '-') + '</div></div>';
    renderWifiProfiles(d.wifiProfiles || [], Number(d.activeWifiIdx || 0), d.staSsid || '');
    const logBox = document.getElementById('log-box');
    logBox.textContent = (d.logs || []).join('\\n') || 'لاگی نیست.';
    logBox.scrollTop = logBox.scrollHeight;
    if (!cfgLoaded && d.cfg) {
      cfgLoaded = true;
      document.getElementById('wSsid').value = d.cfg.wSsid || '';
      document.getElementById('wPass').value = d.cfg.wPass || '';
      document.getElementById('apSsid').value = d.cfg.apSsid || '';
      document.getElementById('apPass').value = d.cfg.apPass || '';
      document.getElementById('devId').value = d.cfg.devId || '';
      document.getElementById('pCnt').value = String(d.cfg.phaseCount || 3);
      document.getElementById('relLogic').value = String(d.cfg.relayLogicMode ?? 0);
    }
  } catch (e) {}
}
async function act(type) {
  const r = await fetch('/api/action?cmd=' + encodeURIComponent(type), { method: 'POST' });
  try {
    const j = await r.json();
    if (j && j.ok === false && j.error === 'voltLock') {
      showMsg('act-msg', false, 'قفل ولتاژ فعال است (' + (j.reason || '') + '). برای تست بدون برق ۲۲۰ ولت دکمه نارنجی «تست ۶۰ ثانیه‌ای رله» را بزنید.');
    } else if (type === 'relayTest') {
      showMsg('act-msg', true, 'رله به مدت ۶۰ ثانیه در حالت تست فعال شد.');
    }
  } catch (e) {}
  setTimeout(refreshState, 300);
}
async function scanWifi() {
  const el = document.getElementById('scan-list');
  el.textContent = 'در حال اسکن غیرمسدودکننده وای‌فای...';
  try {
    for (let t = 0; t < 8; t++) {
      const r = await fetch('/api/scan');
      const data = await r.json();
      const nets = Array.isArray(data) ? data : (data.nets || []);
      if (!data.scanning || t >= 5) {
        el.innerHTML = '';
        if (!nets.length) { el.textContent = 'شبکه‌ای پیدا نشد'; return; }
        nets.forEach(n => {
          const btn = document.createElement('button');
          btn.type = 'button'; btn.className = 'btn b-dark'; btn.style.margin = '3px';
          btn.textContent = n.ssid + ' (' + n.rssi + ')';
          btn.addEventListener('click', () => { document.getElementById('wSsid').value = n.ssid; });
          el.appendChild(btn);
        });
        return;
      }
      await new Promise(res => setTimeout(res, 750));
    }
  } catch (e) { el.textContent = 'خطا در اسکن وای‌فای'; }
}
async function useWifi(idx) {
  await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ useWifiIdx: idx }) });
  showMsg('tw-msg', true, 'تغییر به مودم انتخاب‌شده انجام شد.');
  setTimeout(refreshState, 900);
}
async function delWifi(idx) {
  await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delWifiIdx: idx }) });
  showMsg('tw-msg', true, 'مودم حذف شد.');
  setTimeout(refreshState, 700);
}
async function saveTechWifi(e) {
  e.preventDefault();
  const apPass = document.getElementById('apPass').value;
  if (apPass.length > 0 && apPass.length < 8) {
    showMsg('tw-msg', false, 'خطا: رمز هات‌اسپات باید خالی باشد یا حداقل ۸ کاراکتر!'); return;
  }
  await fetch('/api/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      addWifi: { ssid: document.getElementById('wSsid').value, pass: document.getElementById('wPass').value },
      apSsid: document.getElementById('apSsid').value,
      apPass: apPass
    })
  });
  showMsg('tw-msg', true, 'وای‌فای اضافه شد و هات‌اسپات ذخیره گردید ✅');
  setTimeout(refreshState, 1000);
}
async function saveTechHw(e) {
  e.preventDefault();
  await fetch('/api/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      devId: document.getElementById('devId').value,
      phaseCount: Number(document.getElementById('pCnt').value || 3),
      relayLogicMode: Number(document.getElementById('relLogic').value || 0)
    })
  });
  showMsg('tm-msg', true, 'تنظیمات ماژول و منطق رله ذخیره و اعمال شد ✅');
  setTimeout(refreshState, 900);
}
function uploadOta(e) {
  e.preventDefault();
  const fi = document.getElementById('ota-file');
  if (!fi.files || !fi.files[0]) return;
  const pbar = document.getElementById('ota-pbar');
  const pfill = document.getElementById('ota-pfill');
  const btn = document.getElementById('ota-btn');
  pbar.style.display = 'block';
  pfill.style.width = '0%';
  btn.disabled = true;
  showMsg('ota-msg', true, 'در حال ارسال فایل .bin به ESP32...');
  const fd = new FormData();
  fd.append('firmware', fi.files[0]);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/update', true);
  xhr.upload.onprogress = function(ev) {
    if (ev.lengthComputable) {
      const pct = Math.round((ev.loaded / ev.total) * 100);
      pfill.style.width = pct + '%';
      showMsg('ota-msg', true, 'در حال آپلود بی‌سیم: ' + pct + '%');
    }
  };
  xhr.onload = function() {
    btn.disabled = false;
    if (xhr.status === 200) {
      pfill.style.width = '100%';
      showMsg('ota-msg', true, 'آپدیت موفق! برد در حال ریستارت است، ۶ ثانیه صبر کنید...');
      setTimeout(() => { location.reload(); }, 6500);
    } else {
      showMsg('ota-msg', false, 'خطا در آپدیت فریمور!');
    }
  };
  xhr.onerror = function() {
    btn.disabled = false;
    showMsg('ota-msg', false, 'ارتباط با برد قطع شد (در صورت موفقیت تا ۶ ثانیه ریستارت می‌شود).');
  };
  xhr.send(fd);
}
refreshState();
setInterval(refreshState, 2000);
</script>
</body>
</html>
)SILENTSHO_TECH";

void appendWifiProfilesToDoc(JsonDocument& doc) {
  JsonArray wArr = doc["wifiProfiles"].to<JsonArray>();
  for (const auto& p : wifiProfiles) {
    JsonObject o = wArr.add<JsonObject>();
    o["ssid"] = p.ssid;
  }
  doc["activeWifiIdx"] = activeWifiIdx;
  doc["staSsid"] = (WiFi.status() == WL_CONNECTED) ? WiFi.SSID() : "";
  doc["mdnsHost"] = String(cfgDeviceId) + ".local";
}

void setupLocalWebServer() {
  webServer.on("/", HTTP_GET, []() {
    webServer.send(200, "text/html", LOCAL_HTML_PAGE);
  });

  webServer.on("/tech", HTTP_GET, []() {
    webServer.send(200, "text/html", LOCAL_TECH_HTML_PAGE);
  });

  // API عمومی محرمانه مشتری (بدون سرور/MQTT/مکان‌یابی)
  webServer.on("/api/state", HTTP_GET, []() {
    JsonDocument doc;
    doc["deviceId"] = cfgDeviceId;
    doc["wifiConnected"] = (WiFi.status() == WL_CONNECTED);
    doc["staIp"] = WiFi.localIP().toString();
    doc["apSsid"] = cfgApSsid;
    doc["phaseCount"] = phaseCount;
    doc["v1"] = round(phaseVoltages[0] * 10.0f) / 10.0f;
    doc["v2"] = round(phaseVoltages[1] * 10.0f) / 10.0f;
    doc["v3"] = round(phaseVoltages[2] * 10.0f) / 10.0f;
    doc["temp"] = sensorValid ? (round(currentTemp * 10.0f) / 10.0f) : -127.0f;
    doc["sensorOk"] = sensorValid;
    doc["relay"] = relayState;
    doc["voltLock"] = voltLockout;
    doc["thermalLock"] = thermalLockout;
    doc["benchTestRemSec"] = getBenchTestRemSec();
    appendWifiProfilesToDoc(doc);

    JsonObject c = doc["cfg"].to<JsonObject>();
    c["wSsid"] = cfgWifiSsid;
    c["wPass"] = cfgWifiPass;
    c["apSsid"] = cfgApSsid;
    c["apPass"] = cfgApPass;
    c["phaseCount"] = phaseCount;

    String out;
    serializeJson(doc, out);
    webServer.send(200, "application/json", out);
  });

  // API کنسول فنی (/tech) — بدون اطلاعات محرمانه سرور/MQTT
  webServer.on("/api/tech-state", HTTP_GET, []() {
    JsonDocument doc;
    doc["uptimeSec"] = millis() / 1000UL;
    doc["epoch"] = getCurrentUtcEpoch();
    doc["resetReason"] = getResetReasonText();
    doc["freeHeap"] = ESP.getFreeHeap();
    doc["wifiConnected"] = (WiFi.status() == WL_CONNECTED);
    doc["staIp"] = WiFi.localIP().toString();
    doc["apIp"] = WiFi.softAPIP().toString();
    doc["mqttConnected"] = mqtt.connected();
    doc["mqttRc"] = lastMqttStateCode;
    doc["mqttDrops"] = mqttDropCount;
    doc["cmdNote"] = lastCmdNote;
    doc["v1"] = round(phaseVoltages[0] * 10.0f) / 10.0f;
    doc["v2"] = round(phaseVoltages[1] * 10.0f) / 10.0f;
    doc["v3"] = round(phaseVoltages[2] * 10.0f) / 10.0f;
    doc["mv1"] = (int)phaseMeanMv[0];
    doc["mv2"] = (int)phaseMeanMv[1];
    doc["mv3"] = (int)phaseMeanMv[2];
    doc["rms1"] = round(phaseVrmsMv[0] * 10.0f) / 10.0f;
    doc["rms2"] = round(phaseVrmsMv[1] * 10.0f) / 10.0f;
    doc["rms3"] = round(phaseVrmsMv[2] * 10.0f) / 10.0f;
    doc["temp"] = sensorValid ? (round(currentTemp * 10.0f) / 10.0f) : -127.0f;
    doc["sensorOk"] = sensorValid;
    doc["relay"] = relayState;
    doc["relayLogicMode"] = relayLogicMode;
    doc["benchTestRemSec"] = getBenchTestRemSec();
    doc["thermalLock"] = thermalLockout;
    doc["voltLock"] = voltLockout;
    doc["voltReason"] = voltLockReason;
    doc["voltStableRem"] = voltStableRemSec;
    doc["miners"] = (int)discoveredMinersCount;
    appendWifiProfilesToDoc(doc);

    JsonObject c = doc["cfg"].to<JsonObject>();
    c["wSsid"] = cfgWifiSsid;
    c["wPass"] = cfgWifiPass;
    c["apSsid"] = cfgApSsid;
    c["apPass"] = cfgApPass;
    c["devId"] = cfgDeviceId;
    c["phaseCount"] = phaseCount;
    c["relayLogicMode"] = relayLogicMode;

    JsonArray arr = doc["logs"].to<JsonArray>();
    if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100))) {
      for (uint8_t i = 0; i < logCount; i++) {
        uint8_t idx = (logWriteIdx + LOG_CAP - logCount + i) % LOG_CAP;
        arr.add(logRing[idx]);
      }
      xSemaphoreGive(stateMutex);
    }

    String out;
    serializeJson(doc, out);
    webServer.send(200, "application/json", out);
  });

  // اسکن غیرمسدودکننده وای‌فای بدون قطع ارتباط MQTT
  webServer.on("/api/scan", HTTP_GET, []() {
    startAsyncWifiScan(true);
    serviceAsyncWifiScan();
    String out = "{\\"scanning\\":" + String(wifiScanInProgress ? "true" : "false") + ",\\"nets\\":" + cachedWifiScanJson + "}";
    webServer.send(200, "application/json", out);
  });

  webServer.on("/api/action", HTTP_POST, []() {
    String cmd = webServer.arg("cmd");
    if (cmd == "relayTest") {
      if (clearThermalLockout(false)) {
        manualOffOverride = false;
        saveFlag("manOff", false);
        relayBenchTestUntilMs = millis() + 60000UL;
        setRelay(true, false);
        addLog("Relay 60s Bench Test Started from /tech Console");
      }
    } else if (cmd == "relayOn") {
      if (voltLockout && !isBenchTestActive()) {
        addLog("Refused /tech Relay ON: VoltLock (" + voltLockReason + ")");
        webServer.send(200, "application/json", "{\\"ok\\":false,\\"error\\":\\"voltLock\\",\\"reason\\":\\"" + voltLockReason + "\\"}");
        return;
      }
      if (clearThermalLockout(false)) {
        manualOffOverride = false;
        voltWasAutoCut = false;
        saveFlag("manOff", false);
        saveFlag("vAutoCut", false);
        setRelay(true, true);
      }
    } else if (cmd == "relayOff") {
      relayBenchTestUntilMs = 0;
      manualOffOverride = true;
      voltWasAutoCut = false;
      saveFlag("manOff", true);
      saveFlag("vAutoCut", false);
      setRelay(false, true);
    } else if (cmd == "unlock") {
      clearThermalLockout(true);
      voltLockout = false;
      voltStableSinceMs = 0;
      voltStableRemSec = 0;
      voltBadStrikes = 0;
      addLog("Locks Cleared Manually from /tech Console");
    } else if (cmd == "reboot") {
      webServer.send(200, "application/json", "{\\"ok\\":true}");
      delay(300);
      ESP.restart();
      return;
    }
    publishTelemetry(true);
    webServer.send(200, "application/json", "{\\"ok\\":true}");
  });

  webServer.on("/api/config", HTTP_POST, []() {
    JsonDocument doc;
    if (deserializeJson(doc, webServer.arg("plain"))) {
      webServer.send(400, "application/json", "{\\"error\\":\\"bad json\\"}");
      return;
    }
    bool wifiChanged = false;
    bool apChanged = false;
    bool devChanged = false;

    if (doc["addWifi"].is<JsonObject>()) {
      String ws = doc["addWifi"]["ssid"] | "";
      String wp = doc["addWifi"]["pass"] | "";
      ws.trim();
      if (ws.length() > 0) {
        upsertWifiProfile(ws, wp, true);
        wifiChanged = true;
      }
    } else if (doc["wSsid"].is<const char*>()) {
      String ws = doc["wSsid"].as<String>();
      String wp = doc["wPass"] | "";
      ws.trim();
      if (ws.length() > 0) {
        upsertWifiProfile(ws, wp, true);
        wifiChanged = true;
      }
    }

    if (doc["useWifiIdx"].is<int>()) {
      int idx = (int)doc["useWifiIdx"];
      if (idx >= 0 && idx < (int)wifiProfiles.size()) {
        activeWifiIdx = idx;
        syncActiveWifiChars();
        wifiChanged = true;
      }
    }

    if (doc["delWifiIdx"].is<int>()) {
      int idx = (int)doc["delWifiIdx"];
      bool wasActive = (idx == activeWifiIdx);
      if (removeWifiProfileByIndex(idx)) {
        if (wifiProfiles.empty()) {
          WiFi.disconnect(false);
          mqtt.disconnect();
        } else if (wasActive) {
          wifiChanged = true;
        }
      }
    }

    if (doc["apSsid"].is<const char*>()) {
      String apS = doc["apSsid"].as<String>();
      apS.trim();
      if (apS.length() > 0 && strcmp(cfgApSsid, apS.c_str()) != 0) {
        strlcpy(cfgApSsid, apS.c_str(), sizeof(cfgApSsid));
        apChanged = true;
      }
    }
    if (doc["apPass"].is<const char*>()) {
      String apP = doc["apPass"].as<String>();
      if (apP.length() == 0 && strlen(cfgApPass) > 0) {
        cfgApPass[0] = '\\0';
        apChanged = true;
      } else if (apP.length() >= 8 && strcmp(cfgApPass, apP.c_str()) != 0) {
        strlcpy(cfgApPass, apP.c_str(), sizeof(cfgApPass));
        apChanged = true;
      }
    }
    if (doc["devId"].is<const char*>()) {
      String di = doc["devId"].as<String>();
      di.trim();
      if (di.length() > 0 && strcmp(cfgDeviceId, di.c_str()) != 0) {
        strlcpy(cfgDeviceId, di.c_str(), sizeof(cfgDeviceId));
        devChanged = true;
      }
    }
    if (doc["phaseCount"].is<int>()) phaseCount = (uint8_t)constrain((int)doc["phaseCount"], 1, 3);
    if (doc["relayLogicMode"].is<int>()) {
      relayLogicMode = (uint8_t)constrain((int)doc["relayLogicMode"], 0, 2);
      applyRelayPin(relayState);
      addLog("Relay Logic Mode set to: " + String(relayLogicMode));
    }

    saveSettings();
    if (apChanged) {
      applySoftApConfig();
      publishTelemetry(true);
    }
    if (devChanged) {
      refreshTopics();
      mdnsStarted = false;
      mqtt.disconnect();
      addLog("Device ID Updated -> Refreshing mDNS & MQTT");
    }
    if (wifiChanged && strlen(cfgWifiSsid) > 0) {
      wifiFailAttempts = 0;
      lastWifiAttemptMs = 0;
      firstLocationSent = false;
      lastLocationCheckinMs = 0;
      mdnsStarted = false;
      mqtt.disconnect();
      addLog("WiFi Profile Applied -> Connecting to " + String(cfgWifiSsid));
      WiFi.disconnect(false);
      WiFi.setHostname((const char*)cfgDeviceId);
      WiFi.begin((const char*)cfgWifiSsid, (const char*)cfgWifiPass);
    }
    publishTelemetry(true);
    webServer.send(200, "application/json", "{\\"ok\\":true}");
  });

  // مسیر آپدیت بی‌سیم (OTA) از مرورگر
  webServer.on("/update", HTTP_POST, []() {
    bool ok = !Update.hasError();
    otaInProgress = false;
    webServer.send(ok ? 200 : 500, "application/json", ok ? "{\\"ok\\":true}" : "{\\"ok\\":false}");
    if (ok) {
      delay(400);
      ESP.restart();
    }
  }, []() {
    HTTPUpload& upload = webServer.upload();
    if (upload.status == UPLOAD_FILE_START) {
      otaInProgress = true;
      addLog("Wireless OTA Started: " + upload.filename);
      Update.begin(UPDATE_SIZE_UNKNOWN);
    } else if (upload.status == UPLOAD_FILE_WRITE) {
      Update.write(upload.buf, upload.currentSize);
    } else if (upload.status == UPLOAD_FILE_END) {
      if (Update.end(true)) addLog("Wireless OTA Success! Size=" + String(upload.totalSize));
      else {
        otaInProgress = false;
        addLog("Wireless OTA Failed: " + String(Update.errorString()));
      }
    }
  });

  webServer.begin();
  addLog("Local Web Ready -> Customer: http://192.168.4.1 | Tech: http://192.168.4.1/tech");
}

bool isResetButtonPressed() {
  return (digitalRead(BTN_BOOT_PIN) == LOW) || (digitalRead(BTN_PORTAL_PIN) == LOW);
}

// ================= Setup & Main Loop (کاملاً غیرمسدودکننده روی هسته ۱!) =================
void setup() {
  applyRelayPin(false);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LED_ON);
  pinMode(BTN_BOOT_PIN, INPUT_PULLUP);
  pinMode(BTN_PORTAL_PIN, INPUT_PULLUP);

  Serial.begin(115200);
  delay(200);
  stateMutex = xSemaphoreCreateMutex();
  proxyQueue = xQueueCreate(8, sizeof(ProxyJob*));
  addLog("=== SilentSho Pro v8 Booting ===");
  addLog("Reset Reason: " + getResetReasonText());

  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  loadSettings();
  addLog("DeviceID: " + String(cfgDeviceId) + " | Phases: " + String(phaseCount) + " | RelayMode: " + String(relayLogicMode));

  WiFi.mode(WIFI_AP_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(false);
  applySoftApConfig();

  setupLocalWebServer();

  mqtt.setBufferSize(16384);
  mqtt.setKeepAlive(15);
  mqtt.setSocketTimeout(3);
  mqtt.setCallback(onMqttMessage);

  // موتور اسکن ماینرها، تله‌متری عمیق و تانل پروکسی وب ماینر روی هسته ۰
  xTaskCreatePinnedToCore(minerScannerTask, "MinerScanner", 8192, NULL, 1, NULL, 0);
  xTaskCreatePinnedToCore(proxyWorkerTask, "MinerProxy", 8192, NULL, 2, NULL, 0);
}

void loop() {
  webServer.handleClient();
  serviceLed();
  serviceAsyncWifiScan();

  if (arduinoOtaStarted) {
    ArduinoOTA.handle();
  }

  // اجرای آپدیت از سرور مرکزی در لوپ اصلی هسته ۱
  if (pendingOtaUrl.length() > 0 && !otaInProgress) {
    String urlCopy = pendingOtaUrl;
    String md5Copy = pendingOtaMd5;
    pendingOtaUrl = "";
    pendingOtaMd5 = "";
    performRemoteServerOta(urlCopy, md5Copy);
  }

  // پایان خودکار تست ۶۰ ثانیه‌ای رله
  if (relayBenchTestUntilMs > 0 && (long)(millis() - relayBenchTestUntilMs) >= 0) {
    relayBenchTestUntilMs = 0;
    addLog("Relay 60s Bench Test Ended");
    if (voltLockout || manualOffOverride || schedForcesOff) {
      setRelay(false, false);
    }
    publishTelemetry(true);
  }

  // نگه‌داشتن ۳ ثانیه دکمه BOOT = پاک کردن لیست وای‌فای‌ها | ۷ ثانیه = ریست نام و رمز هات‌اسپات
  if (isResetButtonPressed()) {
    delay(40);
    if (isResetButtonPressed()) {
      unsigned long tHold = millis();
      while (isResetButtonPressed() && millis() - tHold < 7000) {
        digitalWrite(LED_PIN, (millis() / 80) % 2);
        webServer.handleClient();
        delay(20);
      }
      unsigned long held = millis() - tHold;
      if (held >= 6500) {
        wifiProfiles.clear();
        activeWifiIdx = 0;
        syncActiveWifiChars();
        strlcpy(cfgApSsid, DEFAULT_AP_SSID, sizeof(cfgApSsid));
        cfgApPass[0] = '\\0';
        saveSettings();
        applySoftApConfig();
        WiFi.disconnect(false);
        mqtt.disconnect();
        addLog("[BTN RESET 7s] WiFi + Hotspot Reset to SilentSho-Pro-Setup (Open)!");
      } else if (held >= 2500) {
        wifiProfiles.clear();
        activeWifiIdx = 0;
        syncActiveWifiChars();
        saveSettings();
        WiFi.disconnect(false);
        mqtt.disconnect();
        addLog("[BTN RESET 3s] Saved WiFi Profiles Cleared! Connect to Hotspot: " + String(cfgApSsid));
      }
    }
  }

  serviceTemperature();
  serviceVoltage();
  serviceScheduler();
  serviceWifiSta();
  ensureMqttConnected();
  mqtt.loop();
  {
    bool nowMqttUp = mqtt.connected();
    mqttIsUpForCore0 = nowMqttUp;
    if (prevMqttConnected && !nowMqttUp) {
      mqttDropCount++;
      lastMqttStateCode = mqtt.state();
      addLog("MQTT Connection Dropped! rc=" + String(lastMqttStateCode) + " | Drop#" + String(mqttDropCount));
    }
    prevMqttConnected = nowMqttUp;
  }

  if (pendingMinersMqttPublish && mqtt.connected() && !otaInProgress) {
    pendingMinersMqttPublish = false;
    publishMinersJson();
  }

  if (mqttVerifiedOnce && !startupApplied) {
    bool wantOn = (powerMode == 1) || (powerMode == 2 && savedRelayMemory);
    if (wantOn && !manualOffOverride && !thermalLockout && !schedForcesOff) {
      if (!startupDelayPending) {
        startupDelayPending = true;
        startupOnAtMs = millis() + (uint32_t)powerOnDelaySec * 1000UL;
      } else if (millis() >= startupOnAtMs) {
        startupDelayPending = false;
        startupApplied = true;
        if (voltLockout) {
          voltWasAutoCut = true;
          saveFlag("vAutoCut", true);
        } else {
          setRelay(true, false);
        }
      }
    } else {
      startupApplied = true;
      setRelay(false, false);
    }
  }

  if (offlineCutSec > 0 && mqttVerifiedOnce) {
    if (!mqtt.connected()) {
      if (serverDisconnectMs == 0) serverDisconnectMs = millis();
      if (!offlineCutTriggered && (millis() - serverDisconnectMs >= offlineCutSec * 1000UL)) {
        offlineCutTriggered = true;
        setRelay(false, false);
      }
    } else {
      serverDisconnectMs = 0;
    }
  }

  publishTelemetry(false);
  syncLedMode();
  delay(10);
}
`;
}
