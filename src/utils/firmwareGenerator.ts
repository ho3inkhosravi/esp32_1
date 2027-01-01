import { PhaseMode, VoltageSenseMode, getActivePhaseCount } from './wiringModel';

export type BleStackMode = 'off' | 'nimble' | 'bluedroid';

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
  enableBleControl?: boolean;
  bleMode?: BleStackMode;
  blePin?: string;
  enableRfRemote?: boolean;
  rfRxPin?: number;
}

export function sanitizeCppString(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r|\n/g, '');
}

export function sanitizeBlePin(input?: string): string {
  const cleaned = String(input ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
  return cleaned.length >= 4 ? cleaned : '123456';
}

export function generateEsp32Firmware(cfg: FirmwareConfig): string {
  const phaseCount = getActivePhaseCount(cfg.phaseMode);
  const defaultRelayMode = cfg.relayLogicMode ?? (cfg.relayActiveHigh ? 0 : 1);
  const defaultZmptScale = cfg.voltageSenseMode === '5v_divider' ? '0.680f' : '0.340f';

  const host = sanitizeCppString(cfg.serverIp.trim() || '185.43.33.11');
  const user = sanitizeCppString(cfg.mqttUser.trim() || 'silentsho_admin');
  const pass = sanitizeCppString(cfg.mqttPass.trim());
  const rawDevId = cfg.deviceId.trim();
  const devId = (!rawDevId || rawDevId.toUpperCase() === 'AUTO') ? 'AUTO' : sanitizeCppString(rawDevId);
  const bleMode: BleStackMode = cfg.bleMode ?? (cfg.enableBleControl ? 'bluedroid' : 'off');
  const enableBle = bleMode !== 'off';
  const useNimBle = bleMode === 'nimble';
  const blePin = sanitizeBlePin(cfg.blePin);
  const enableRf = Boolean(cfg.enableRfRemote);
  const rfRxPin = Number.isFinite(cfg.rfRxPin) ? Math.max(13, Math.min(39, Math.round(cfg.rfRxPin!))) : 27;

  return `/*
 * ==============================================================================
 * SilentSho Pro v9.12 — ESP32 Commercial Controller (Single Universal Firmware)
 * (Auto Unique Chip-ID + Direct TCP Tunnel 1884 + Local /tech Dashboard +
 *  ESP-IDF GPIO23 Open-Drain Hi-Z 2TY + 5m OTA Relay Hold + Universal M30/M50/M61 +
 *  308/HTTPS Redirect-Safe OTA + BLE Mode: ${bleMode.toUpperCase()} + RF 433MHz EV1527 Remote)
 * ==============================================================================
 * تنظیم الزامی Arduino IDE قبل از کامپایل/آپلود:
 *   Board: ESP32 Dev Module
 *   Flash Size: 4MB (32Mb)
 *   Partition Scheme: Minimal SPIFFS (1.9MB APP with OTA/128KB SPIFFS)
 *   Erase All Flash Before Sketch Upload: Disabled (برای حفظ وای‌فای/کالیبره در آپدیت‌ها!)
 *   تخمین حجم فلش:
 *     - BLE=OFF:       ~1.38 MB (70% — پیشنهادی؛ به‌همراه وب‌اپ PWA اندروید و آیفون)
 *     - BLE=NimBLE:    ~1.60 MB (82% — نیازمند نصب NimBLE-Arduino v2.x؛ با OTA + HTTPS!)
 *     - BLE=Bluedroid: ~2.05 MB (بزرگ‌تر از 1.9MB؛ فقط روی Huge APP 3MB بدون OTA جا می‌شود!)
 *   Libraries: PubSubClient, ArduinoJson (v7), OneWire, DallasTemperature${useNimBle ? ', NimBLE-Arduino (v2.x by h2zero)' : ''}
 * ==============================================================================
 */

#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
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
#include <driver/gpio.h>
#include <time.h>
#include <sys/time.h>
#include <sys/socket.h>
#include <sys/select.h>
#include <arpa/inet.h>
#include <fcntl.h>
#include <errno.h>
#include <unistd.h>
#include <vector>
#include <math.h>
#if ${enableBle ? 1 : 0}
#if ${useNimBle ? 1 : 0}
#include <NimBLEDevice.h>
#else
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#endif
#endif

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
  uint32_t stale;
  uint32_t discard;
  uint32_t getWorks;
  uint32_t foundBlocks;
  double bestShare;
  double diff;
  float th1m;
  float th5m;
  float th15m;
  float thIdeal;
  float effJth;
  int freqAvg;
  int asicTotal;
  int asicAlive;
  String minerMode;
  String errCode;
  String hostname;
  String gateway;
  String dns;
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

void inspectMiner(const String& ip, MinerInfo& out, String& richJsonOut, bool known4028, bool known80, bool known443);
void publishTelemetry(bool force);
void publishMinersJson();
bool postRichMinersToServer(const String& richJson);
static String resolveOtaRedirectUrl(const String& baseUrl, const String& rawLoc);
void startAsyncWifiScan(bool force);
void serviceAsyncWifiScan();
bool performRemoteServerOta(const String& binUrl, const String& expectedMd5);
String buildDigestAuthHeader(const String& wwwAuth, const String& method, const String& uri, const String& user, const String& pass);
bool applyVoltageCalibration(int calPhase, float targetV, String& noteOut);
bool isOtaHoldActive();
uint16_t getOtaHoldRemSec();
void armOtaRelayHold(uint16_t holdSec);
void clearOtaRelayHold(const char* reason);
bool isBenchTestActive();
uint16_t getBenchTestRemSec();
void setRelay(bool on, bool persistMemory);
void applyRelayPin(bool on);
void loadSettings();
void saveSettings();
bool clearThermalLockout(bool forceIgnoreHot);
void evaluateVoltageSafety();
String getHardwareChipSuffix();
String buildAutoDeviceId();
void saveFlag(const char* key, bool val);
void upsertWifiProfile(const String& ssid, const String& pass, bool makeActive);
void setupBleControl();
void serviceBleControl();
void setupRfRemote();
void serviceRfRemote();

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

// ================= تنظیمات بلوتوث گوشی (BLE) و ریموت رادیویی (RF 433MHz) =================
#define ENABLE_BLE_CONTROL  ${enableBle ? 1 : 0}
#define USE_NIMBLE_STACK    ${useNimBle ? 1 : 0}
#define DEFAULT_BLE_PIN     "${blePin}"
#define ENABLE_RF_REMOTE    ${enableRf ? 1 : 0}
#define RF_RX_PIN           ${rfRxPin}

// ================= تنظیمات پیش‌فرض سرور تجاری و MQTT =================
#define FW_VERSION_STR      "9.13"
#define PROTO_VER           1
#define OTA_RELAY_HOLD_SEC  300
#define DEFAULT_MQTT_HOST   "${host}"
#define DEFAULT_MQTT_PORT   ${cfg.mqttPort || 1883}
#define DEFAULT_WEB_PORT    3000
#define DEFAULT_TUNNEL_PORT 1884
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
bool devIdCustom = false;
bool apSsidCustom = false;
volatile bool tunnelForceReconnect = false;
char cfgMinerUser[36] = "root";
char cfgMinerPass[48] = "root";
char cfgMinerTargets[220] = ""; // لیست دستی IP یا سابنت‌های اضافی مثل 192.168.0.x,192.168.1.105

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

#if ENABLE_BLE_CONTROL
char cfgBlePin[16] = DEFAULT_BLE_PIN;
#endif
#if ENABLE_RF_REMOTE
uint32_t rfOnCodes[4] = {0, 0, 0, 0};
uint32_t rfOffCodes[4] = {0, 0, 0, 0};
uint8_t rfOnCount = 0;
uint8_t rfOffCount = 0;
uint8_t rfLearnMode = 0; // 0: عادی | 1: یادگیری دکمه روشن | 2: یادگیری دکمه خاموش
unsigned long rfLearnUntilMs = 0;
uint32_t rfLastCode = 0;
unsigned long rfLastActionMs = 0;
#endif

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
bool otaHoldActive = false;
unsigned long otaHoldUntilMs = 0;
String voltLockReason = "";
unsigned long voltStableSinceMs = 0;
uint16_t voltStableRemSec = 0;

bool mqttVerifiedOnce = false;
volatile bool mqttIsUpForCore0 = false;
bool prevMqttConnected = false;
uint32_t mqttDropCount = 0;
uint32_t mqttFailStreak = 0;
bool staWasConnected = false;
String mqttDiagText = "Waiting for WiFi";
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
String lastOtaError = "";
bool otaBeginOk = false;

String schedJsonStored = "[]";
std::vector<ScheduleRule> schedules;
bool schedForcesOff = false;
String schedActiveLabel = "";
bool prevSchedInCut = false;
bool prevSchedInRun = false;

std::vector<MinerInfo> discoveredMiners;
volatile int discoveredMinersCount = 0;
volatile bool scanRequestedNow = false;
volatile bool scanRunningNow = false;
volatile int scanProgressPct = 0;
unsigned long lastFullScanMs = 0;
unsigned long lastFastRefreshMs = 0;
String lastScanSubnet = "";
String lastScanOpenIps = "";
String lastScanErr = "";
int lastScanHits = 0;
int lastScanTargets = 0;
int lastPostMinersCode = 0;
bool lastScanComplete = false;
uint32_t lastScanMs = 0;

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
bool isOtaHoldActive() {
  if (!otaHoldActive) return false;
  if (otaHoldUntilMs == 0 || (long)(otaHoldUntilMs - millis()) <= 0) return false;
  return true;
}

uint16_t getOtaHoldRemSec() {
  if (!isOtaHoldActive()) return 0;
  return (uint16_t)((otaHoldUntilMs - millis() + 999UL) / 1000UL);
}

void armOtaRelayHold(uint16_t holdSec) {
  if (thermalLockout) return;
  if (holdSec < 30) holdSec = OTA_RELAY_HOLD_SEC;
  if (holdSec > 600) holdSec = 600;
  otaHoldActive = true;
  otaHoldUntilMs = millis() + (unsigned long)holdSec * 1000UL;
  prefs.begin("silentsho", false);
  prefs.putBool("otaHold", true);
  prefs.putUShort("otaHoldSec", holdSec);
  prefs.putBool("otaHoldRelay", relayState);
  prefs.end();
  addLog("OTA Relay Hold Armed for " + String(holdSec) + "s (relay=" + String(relayState ? "ON" : "OFF") + ")");
}

void clearOtaRelayHold(const char* reason) {
  bool hadHold = otaHoldActive;
  otaHoldActive = false;
  otaHoldUntilMs = 0;
  prefs.begin("silentsho", false);
  bool nvsHad = prefs.getBool("otaHold", false);
  if (nvsHad) prefs.putBool("otaHold", false);
  prefs.putBool("otaHoldRelay", false);
  prefs.end();
  if (hadHold || nvsHad) {
    addLog(String("OTA Relay Hold Cleared: ") + (reason ? reason : "done"));
  }
}

bool isBenchTestActive() {
  return (relayBenchTestUntilMs > 0 && (long)(relayBenchTestUntilMs - millis()) > 0);
}

uint16_t getBenchTestRemSec() {
  if (!isBenchTestActive()) return 0;
  return (uint16_t)((relayBenchTestUntilMs - millis() + 999UL) / 1000UL);
}

int readRelayPinLevel() {
  return gpio_get_level((gpio_num_t)RELAY_PIN);
}

void applyRelayPin(bool on) {
  const gpio_num_t pin = (gpio_num_t)RELAY_PIN;
  gpio_set_pull_mode(pin, GPIO_FLOATING);
  if (relayLogicMode == 0) {
    // Open-Drain Hi-Z (ESP-IDF مستقیم): سازگار با Arduino-ESP32 3.x و بدون نشت یا تغییر ناخواسته جهت پین
    // در حالت روشن: LOW واقعی (0V) | در حالت خاموش: رها (Hi-Z بدون Pull-Down) + قابلیت خواندن سطح واقعی پایه
    gpio_set_level(pin, on ? 0 : 1);
    gpio_set_direction(pin, GPIO_MODE_INPUT_OUTPUT_OD);
  } else if (relayLogicMode == 1) {
    gpio_set_level(pin, on ? 0 : 1);
    gpio_set_direction(pin, GPIO_MODE_INPUT_OUTPUT);
  } else {
    gpio_set_level(pin, on ? 1 : 0);
    gpio_set_direction(pin, GPIO_MODE_INPUT_OUTPUT);
  }
  delayMicroseconds(50);
}

void setRelay(bool on, bool persistMemory) {
  bool bench = isBenchTestActive();
  bool hold = isOtaHoldActive();
  if (on && thermalLockout) {
    lastCmdNote = "Refused ON: ThermalLock active";
    addLog("Relay ON Blocked: ThermalLock active!");
    on = false;
  } else if (on && !bench && !hold && voltLockout) {
    lastCmdNote = "Refused ON: VoltLock (" + voltLockReason + ")";
    addLog("Relay ON Blocked: VoltLock (" + voltLockReason + "). Use TEST_60S!");
    on = false;
  } else if (on && !hold && schedForcesOff) {
    lastCmdNote = "Refused ON: Schedule cut active";
    addLog("Relay ON Blocked: Schedule cut active!");
    on = false;
  }
  bool changed = (relayState != on);
  relayState = on;
  applyRelayPin(on);
  int g23Lvl = readRelayPinLevel();
  if (changed) {
    addLog(String(on ? "Relay -> ON" : "Relay -> OFF") + " | Mode=" + String(relayLogicMode) + " | G23_read=" + String(g23Lvl));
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

// تولید شناسه یکتای سخت‌افزاری از روی eFuse MAC تراشه ESP32 (یک کد واحد برای همه بردها)
String getHardwareChipSuffix() {
  uint64_t mac = ESP.getEfuseMac();
  uint8_t b3 = (uint8_t)((mac >> 24) & 0xFF);
  uint8_t b4 = (uint8_t)((mac >> 32) & 0xFF);
  uint8_t b5 = (uint8_t)((mac >> 40) & 0xFF);
  char buf[8];
  snprintf(buf, sizeof(buf), "%02x%02x%02x", b3, b4, b5);
  return String(buf);
}

String buildAutoDeviceId() {
  return "silentsho-" + getHardwareChipSuffix();
}

String buildAutoApSsid() {
  String sfx = getHardwareChipSuffix();
  sfx.toUpperCase();
  return "SilentSho-" + sfx;
}

bool isAutoOrLegacyDevId(const String& id) {
  String low = id;
  low.trim();
  low.toLowerCase();
  return (low.length() == 0 || low == "auto" || low == "silentsho-01" || low == "silentsho");
}

bool isAutoOrLegacyApSsid(const String& s) {
  String t = s;
  t.trim();
  String low = t;
  low.toLowerCase();
  return (low.length() == 0 || low == "auto" || t == DEFAULT_AP_SSID);
}

String sanitizeDevIdStr(const String& raw) {
  String out = "";
  for (size_t i = 0; i < raw.length() && out.length() < 32; i++) {
    char c = raw[i];
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
        (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.') {
      out += c;
    }
  }
  return out;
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
  bool migratedIdentity = false;
  prefs.begin("silentsho", true);
  strlcpy(cfgWifiSsid, prefs.getString("wSsid", "").c_str(), sizeof(cfgWifiSsid));
  strlcpy(cfgWifiPass, prefs.getString("wPass", "").c_str(), sizeof(cfgWifiPass));
  wifiListJsonStored = prefs.getString("wifiList", "[]");
  activeWifiIdx = (int)prefs.getUChar("wifiIdx", 0);

  apSsidCustom = prefs.getBool("apCustom", false);
  devIdCustom = prefs.getBool("devCustom", false);
  String storedApSsid = prefs.getString("apSsid", "");
  String storedDevId = prefs.getString("devId", "");
  strlcpy(cfgApPass, prefs.getString("apPass", DEFAULT_AP_PASS).c_str(), sizeof(cfgApPass));
  if (strlen(cfgApPass) > 0 && strlen(cfgApPass) < 8) cfgApPass[0] = '\\0';
  strlcpy(cfgMinerUser, prefs.getString("minUser", "root").c_str(), sizeof(cfgMinerUser));
  strlcpy(cfgMinerPass, prefs.getString("minPass", "root").c_str(), sizeof(cfgMinerPass));
  strlcpy(cfgMinerTargets, prefs.getString("minTargets", "").c_str(), sizeof(cfgMinerTargets));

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
#if ENABLE_BLE_CONTROL
  strlcpy(cfgBlePin, prefs.getString("blePin", DEFAULT_BLE_PIN).c_str(), sizeof(cfgBlePin));
  if (strlen(cfgBlePin) < 4) strlcpy(cfgBlePin, DEFAULT_BLE_PIN, sizeof(cfgBlePin));
#endif
#if ENABLE_RF_REMOTE
  rfOnCount = prefs.getUChar("rfOnCnt", 0);
  if (rfOnCount > 4) rfOnCount = 0;
  rfOffCount = prefs.getUChar("rfOffCnt", 0);
  if (rfOffCount > 4) rfOffCount = 0;
  for (uint8_t i = 0; i < 4; i++) {
    char kOn[8], kOff[8];
    snprintf(kOn, sizeof(kOn), "rfOn%u", i);
    snprintf(kOff, sizeof(kOff), "rfOff%u", i);
    rfOnCodes[i] = prefs.getUInt(kOn, 0);
    rfOffCodes[i] = prefs.getUInt(kOff, 0);
  }
#endif
  prefs.end();

  String defDevStr = String(DEFAULT_DEVICE_ID);
  if (devIdCustom && storedDevId.length() > 0 && !isAutoOrLegacyDevId(storedDevId)) {
    strlcpy(cfgDeviceId, sanitizeDevIdStr(storedDevId).c_str(), sizeof(cfgDeviceId));
  } else if (!isAutoOrLegacyDevId(defDevStr)) {
    strlcpy(cfgDeviceId, sanitizeDevIdStr(defDevStr).c_str(), sizeof(cfgDeviceId));
    devIdCustom = true;
    migratedIdentity = true;
  } else if (storedDevId.length() > 0 && !isAutoOrLegacyDevId(storedDevId)) {
    strlcpy(cfgDeviceId, sanitizeDevIdStr(storedDevId).c_str(), sizeof(cfgDeviceId));
  } else {
    String autoId = buildAutoDeviceId();
    if (storedDevId != autoId) migratedIdentity = true;
    strlcpy(cfgDeviceId, autoId.c_str(), sizeof(cfgDeviceId));
    devIdCustom = false;
  }
  if (strlen(cfgDeviceId) == 0) {
    strlcpy(cfgDeviceId, buildAutoDeviceId().c_str(), sizeof(cfgDeviceId));
    devIdCustom = false;
    migratedIdentity = true;
  }

  if (apSsidCustom && storedApSsid.length() > 0) {
    strlcpy(cfgApSsid, storedApSsid.c_str(), sizeof(cfgApSsid));
  } else if (!isAutoOrLegacyApSsid(storedApSsid)) {
    strlcpy(cfgApSsid, storedApSsid.c_str(), sizeof(cfgApSsid));
  } else {
    String autoAp = buildAutoApSsid();
    if (storedApSsid != autoAp) migratedIdentity = true;
    strlcpy(cfgApSsid, autoAp.c_str(), sizeof(cfgApSsid));
    apSsidCustom = false;
  }

  parseWifiProfilesJson(wifiListJsonStored);
  if (wifiProfiles.empty() && strlen(cfgWifiSsid) > 0) {
    upsertWifiProfile(String(cfgWifiSsid), String(cfgWifiPass), true);
  } else {
    syncActiveWifiChars();
  }

  parseSchedulesJson(schedJsonStored);
  if (migratedIdentity) {
    saveSettings();
    addLog("Universal Chip-ID Auto-Assigned: " + String(cfgDeviceId) + " | AP: " + String(cfgApSsid));
  }
  refreshTopics();
  if (otaHoldActive && !thermalLockout) {
    relayState = true;
    applyRelayPin(true);
    addLog("OTA Relay Hold Active across Reboot -> Relay kept ON (" + String(getOtaHoldRemSec()) + "s left)");
  } else {
    applyRelayPin(false);
  }
  if (thermalLockout) {
    clearOtaRelayHold("thermalLockout");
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
  prefs.putBool("apCustom", apSsidCustom);
  prefs.putString("apPass", cfgApPass);
  prefs.putString("devId", cfgDeviceId);
  prefs.putBool("devCustom", devIdCustom);
  prefs.putString("minUser", cfgMinerUser);
  prefs.putString("minPass", cfgMinerPass);
  prefs.putString("minTargets", cfgMinerTargets);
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
#if ENABLE_BLE_CONTROL
  prefs.putString("blePin", cfgBlePin);
#endif
#if ENABLE_RF_REMOTE
  prefs.putUChar("rfOnCnt", rfOnCount);
  prefs.putUChar("rfOffCnt", rfOffCount);
  for (uint8_t i = 0; i < 4; i++) {
    char kOn[8], kOff[8];
    snprintf(kOn, sizeof(kOn), "rfOn%u", i);
    snprintf(kOff, sizeof(kOff), "rfOff%u", i);
    prefs.putUInt(kOn, rfOnCodes[i]);
    prefs.putUInt(kOff, rfOffCodes[i]);
  }
#endif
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

bool applyVoltageCalibration(int calPhase, float targetV, String& noteOut) {
  if (targetV < 100.0f || targetV > 280.0f) {
    noteOut = "Refused Cal: Invalid target voltage (" + String(targetV, 1) + "V)";
    return false;
  }
  int startIdx = 0;
  int endIdx = (int)phaseCount - 1;
  if (calPhase >= 1 && calPhase <= 3) {
    startIdx = calPhase - 1;
    endIdx = calPhase - 1;
  }
  bool anyOk = false;
  String details = "";
  for (int i = startIdx; i <= endIdx; i++) {
    sampleSingleZmptChannel((uint8_t)i);
    float rms = phaseVrmsMv[i];
    if (rms < 20.0f) {
      details += "L" + String(i + 1) + ":noAC ";
      continue;
    }
    float nextScale = targetV / rms;
    nextScale = constrain(nextScale, 0.05f, 5.0f);
    float oldScale = zmptScale[i];
    zmptScale[i] = nextScale;
    phaseVoltages[i] = rms * nextScale;
    anyOk = true;
    details += "L" + String(i + 1) + ":" + String(oldScale, 3) + "->" + String(nextScale, 3) + " ";
    addLog("Calibrated L" + String(i + 1) + " to " + String(targetV, 1) + "V (rms=" + String(rms, 1) + "mV, scale " + String(oldScale, 3) + "->" + String(nextScale, 3) + ")");
  }
  if (anyOk) {
    saveSettings();
    noteOut = "Cal OK (" + String(targetV, 1) + "V) " + details;
  } else {
    noteOut = "Refused Cal: No AC signal (" + details + ")";
  }
  return anyOk;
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
    if (!isOtaHoldActive()) {
      evaluateVoltageSafety();
    }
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
    if (relayState && !isOtaHoldActive()) {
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

// ================= ماینرهای شبکه: پشتیبانی کامل تمام برندها (TCP 4028 + HTTP 80 + HTTPS 443) =================
String sendTcpMinerCmd(const String& ip, uint16_t port, const String& jsonCmd) {
  WiFiClient c;
  c.setTimeout(2200);
  if (!c.connect(ip.c_str(), port, 500)) return "";
  c.print(jsonCmd);
  unsigned long t0 = millis();
  String resp = "";
  int braceDepth = 0;
  bool seenBrace = false;
  bool inStr = false;
  bool escNext = false;
  while (millis() - t0 < 2200) {
    while (c.available()) {
      char ch = (char)c.read();
      if (ch == '\\0') continue;
      resp += ch;
      if (escNext) {
        escNext = false;
      } else if (ch == '\\\\' && inStr) {
        escNext = true;
      } else if (ch == '"') {
        inStr = !inStr;
      } else if (!inStr) {
        if (ch == '{') { braceDepth++; seenBrace = true; }
        else if (ch == '}') {
          if (braceDepth > 0) braceDepth--;
          if (seenBrace && braceDepth == 0) {
            c.stop();
            return resp;
          }
        }
      }
      if (resp.length() > 14000) {
        c.stop();
        return resp;
      }
    }
    if (!c.connected() && !c.available()) break;
    delay(4);
  }
  c.stop();
  return resp;
}

bool isInvalidMinerApiResp(const String& resp) {
  if (resp.length() < 10) return true;
  String low = resp;
  low.toLowerCase();
  if (low.indexOf("invalid cmd") >= 0 || low.indexOf("invalid command") >= 0 ||
      low.indexOf("unknown command") >= 0 || low.indexOf("bad request") >= 0 ||
      low.indexOf("not support") >= 0 || low.indexOf("not allowed") >= 0 ||
      (low.indexOf("\\"status\\":\\"e\\"") >= 0 && low.indexOf("summary") < 0 && low.indexOf("msg\\":{") < 0)) {
    return true;
  }
  return false;
}

String detectBrandFromText(const String& src) {
  String low = src;
  low.toLowerCase();
  if (low.indexOf("whatsminer") >= 0 || low.indexOf("btminer") >= 0 || low.indexOf("btm") >= 0 ||
      low.indexOf("microbt") >= 0 || low.indexOf("m30s") >= 0 || low.indexOf("m30") >= 0 ||
      low.indexOf("m50s") >= 0 || low.indexOf("m50") >= 0 || low.indexOf("m53") >= 0 ||
      low.indexOf("m56") >= 0 || low.indexOf("m60") >= 0 || low.indexOf("m61") >= 0 ||
      low.indexOf("m63") >= 0 || low.indexOf("m31") >= 0 || low.indexOf("m32") >= 0 ||
      low.indexOf("m20s") >= 0 || low.indexOf("m21s") >= 0) return "Whatsminer";
  if (low.indexOf("antminer") >= 0 || low.indexOf("bmminer") >= 0 || low.indexOf("bitmain") >= 0) return "Antminer";
  if (low.indexOf("braiins") >= 0 || low.indexOf("bosminer") >= 0 || low.indexOf("bos+") >= 0) return "BraiinsOS";
  if (low.indexOf("vnish") >= 0) return "Vnish";
  if (low.indexOf("luxos") >= 0) return "LuxOS";
  if (low.indexOf("avalon") >= 0 || low.indexOf("canaan") >= 0) return "Avalon";
  if (low.indexOf("innosilicon") >= 0) return "Innosilicon";
  if (low.indexOf("iceriver") >= 0) return "IceRiver";
  if (low.indexOf("goldshell") >= 0) return "Goldshell";
  if (low.indexOf("jasminer") >= 0) return "Jasminer";
  if (low.indexOf("ipollo") >= 0) return "iPollo";
  if (low.indexOf("elphapex") >= 0) return "Elphapex";
  if (low.indexOf("sealminer") >= 0 || low.indexOf("bitdeer") >= 0) return "Sealminer";
  return "";
}

float jFloat(JsonVariantConst v) {
  if (v.is<float>() || v.is<double>() || v.is<int>() || v.is<long>()) return v.as<float>();
  if (v.is<const char*>()) return String(v.as<const char*>()).toFloat();
  return 0.0f;
}

int jInt(JsonVariantConst v) {
  if (v.is<int>() || v.is<long>() || v.is<float>()) return v.as<int>();
  if (v.is<const char*>()) return String(v.as<const char*>()).toInt();
  return 0;
}

double jDouble(JsonVariantConst v) {
  if (v.is<double>() || v.is<float>() || v.is<long>() || v.is<int>()) return v.as<double>();
  if (v.is<const char*>()) return String(v.as<const char*>()).toDouble();
  return 0.0;
}

String jStr(JsonVariantConst v, const char* fallback) {
  if (v.is<const char*>()) return String(v.as<const char*>());
  if (v.is<String>()) return v.as<String>();
  return String(fallback ? fallback : "");
}

bool probePortOpen(const String& ip, uint16_t port, uint16_t timeoutMs) {
  WiFiClient probe;
  bool ok = probe.connect(ip.c_str(), port, timeoutMs);
  if (ok) probe.stop();
  return ok;
}

static bool parseIpv4Str(const String& raw, IPAddress& outIp) {
  String s = raw;
  s.trim();
  return outIp.fromString(s);
}

static void addUniqueIpTarget(std::vector<uint32_t>& out, const IPAddress& ip, const IPAddress& selfIp) {
  if (ip[0] == 0 || ip[3] == 0 || ip[3] == 255) return;
  if (ip == selfIp) return;
  uint32_t key = ((uint32_t)ip[0] << 24) | ((uint32_t)ip[1] << 16) | ((uint32_t)ip[2] << 8) | (uint32_t)ip[3];
  for (size_t i = 0; i < out.size(); i++) {
    if (out[i] == key) return;
  }
  if (out.size() < 1024) out.push_back(key);
}

static void addSubnet24Targets(std::vector<uint32_t>& out, uint8_t a, uint8_t b, uint8_t c, const IPAddress& selfIp, String& labelOut) {
  if (a == 0) return;
  String lbl = String(a) + "." + String(b) + "." + String(c) + ".x";
  if (labelOut.indexOf(lbl) < 0) {
    if (labelOut.length() > 0) labelOut += ", ";
    labelOut += lbl;
  }
  for (int h = 1; h <= 254; h++) {
    addUniqueIpTarget(out, IPAddress(a, b, c, (uint8_t)h), selfIp);
    if (out.size() >= 1024) break;
  }
}

static void buildScanTargetList(std::vector<uint32_t>& outTargets, String& subnetLabelOut, int& manualCountOut) {
  outTargets.clear();
  subnetLabelOut = "";
  manualCountOut = 0;
  IPAddress selfIp = WiFi.localIP();
  IPAddress mask = WiFi.subnetMask();

  // ۱) اولویت اول: IP ها یا رنج‌های دستی ذخیره‌شده در cfgMinerTargets
  String rawTargets = String(cfgMinerTargets);
  rawTargets.replace(";", ",");
  rawTargets.replace("\\n", ",");
  rawTargets.replace("\\r", ",");
  rawTargets.replace(" ", ",");
  int pos = 0;
  while (pos < (int)rawTargets.length()) {
    int comma = rawTargets.indexOf(',', pos);
    String tok = (comma < 0) ? rawTargets.substring(pos) : rawTargets.substring(pos, comma);
    pos = (comma < 0) ? rawTargets.length() : (comma + 1);
    tok.trim();
    if (tok.length() < 5) continue;

    if (tok.endsWith(".x") || tok.endsWith(".*") || tok.endsWith("/24")) {
      int cut = tok.indexOf('/');
      String base = (cut > 0) ? tok.substring(0, cut) : tok.substring(0, tok.length() - 2);
      base.trim();
      if (base.endsWith(".0")) base = base.substring(0, base.length() - 2);
      int d1 = base.indexOf('.');
      int d2 = (d1 > 0) ? base.indexOf('.', d1 + 1) : -1;
      if (d1 > 0 && d2 > d1) {
        int a = base.substring(0, d1).toInt();
        int b = base.substring(d1 + 1, d2).toInt();
        int c = base.substring(d2 + 1).toInt();
        if (a > 0 && a <= 255 && b >= 0 && b <= 255 && c >= 0 && c <= 255) {
          addSubnet24Targets(outTargets, (uint8_t)a, (uint8_t)b, (uint8_t)c, selfIp, subnetLabelOut);
          manualCountOut++;
        }
      }
      continue;
    }

    int dash = tok.indexOf('-');
    if (dash > 0) {
      String left = tok.substring(0, dash);
      String right = tok.substring(dash + 1);
      IPAddress startIp;
      if (parseIpv4Str(left, startIp)) {
        int endOct = right.toInt();
        if (endOct >= startIp[3] && endOct <= 254) {
          for (int h = startIp[3]; h <= endOct; h++) {
            addUniqueIpTarget(outTargets, IPAddress(startIp[0], startIp[1], startIp[2], (uint8_t)h), selfIp);
          }
          String lbl = String(startIp[0]) + "." + String(startIp[1]) + "." + String(startIp[2]) + "." + String(startIp[3]) + "-" + String(endOct);
          if (subnetLabelOut.length() > 0) subnetLabelOut += ", ";
          subnetLabelOut += lbl;
          manualCountOut++;
        }
      }
      continue;
    }

    IPAddress exactIp;
    if (parseIpv4Str(tok, exactIp)) {
      addUniqueIpTarget(outTargets, exactIp, selfIp);
      manualCountOut++;
    }
  }

  // ۲) ماینرهای شناخته‌شده قبلی برای رفرش سریع‌تر
  if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(150))) {
    for (size_t i = 0; i < discoveredMiners.size(); i++) {
      IPAddress kip;
      if (parseIpv4Str(discoveredMiners[i].ip, kip)) {
        addUniqueIpTarget(outTargets, kip, selfIp);
      }
    }
    xSemaphoreGive(stateMutex);
  }

  // ۳) سابنت اصلی ESP32 + پشتیبانی از /23 و /22 در فارم‌های بزرگ (سقف 1024 آدرس)
  if (selfIp[0] != 0) {
    uint32_t ipInt = ((uint32_t)selfIp[0] << 24) | ((uint32_t)selfIp[1] << 16) | ((uint32_t)selfIp[2] << 8) | (uint32_t)selfIp[3];
    uint32_t maskInt = ((uint32_t)mask[0] << 24) | ((uint32_t)mask[1] << 16) | ((uint32_t)mask[2] << 8) | (uint32_t)mask[3];
    if (maskInt == 0 || maskInt == 0xFFFFFFFFUL) maskInt = 0xFFFFFF00UL;
    uint32_t netInt = ipInt & maskInt;
    uint32_t bcastInt = netInt | (~maskInt);
    uint32_t startNet = netInt >> 8;
    uint32_t endNet = bcastInt >> 8;
    if (endNet > startNet + 3) endNet = startNet + 3; // حداکثر ۴ سابنت /24 (۱۰۲۴ هاست) برای سرعت و پایداری
    for (uint32_t n = startNet; n <= endNet; n++) {
      addSubnet24Targets(outTargets, (uint8_t)((n >> 16) & 0xFF), (uint8_t)((n >> 8) & 0xFF), (uint8_t)(n & 0xFF), selfIp, subnetLabelOut);
      if (outTargets.size() >= 1024) break;
    }
  }
}

// اسکن موازی غیرمسدودکننده lwIP (۸ سوکت هم‌زمان) — سرعت ~۸ برابر بالاتر و تایم‌اوت واقعی‌تر
static void probePortsBatch(const std::vector<uint32_t>& ips, size_t startIdx, size_t count, uint16_t port, uint16_t timeoutMs, bool* openOut) {
  const size_t MAX_BATCH = 8;
  if (count > MAX_BATCH) count = MAX_BATCH;
  int fds[MAX_BATCH];
  bool pending[MAX_BATCH];
  for (size_t i = 0; i < count; i++) {
    fds[i] = -1;
    pending[i] = false;
    openOut[i] = false;
    int fd = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (fd < 0) continue;
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    uint32_t k = ips[startIdx + i];
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = htonl(k);
    int rc = connect(fd, (struct sockaddr*)&addr, sizeof(addr));
    if (rc == 0) {
      openOut[i] = true;
      close(fd);
    } else if (errno == EINPROGRESS) {
      fds[i] = fd;
      pending[i] = true;
    } else {
      close(fd);
    }
  }

  unsigned long deadline = millis() + timeoutMs;
  while (millis() < deadline) {
    fd_set wfds;
    FD_ZERO(&wfds);
    int maxFd = -1;
    int remain = 0;
    for (size_t i = 0; i < count; i++) {
      if (pending[i] && fds[i] >= 0) {
        FD_SET(fds[i], &wfds);
        if (fds[i] > maxFd) maxFd = fds[i];
        remain++;
      }
    }
    if (remain == 0) break;
    long waitMs = (long)(deadline - millis());
    if (waitMs < 10) waitMs = 10;
    if (waitMs > 80) waitMs = 80;
    struct timeval tv;
    tv.tv_sec = waitMs / 1000;
    tv.tv_usec = (waitMs % 1000) * 1000;
    int sel = select(maxFd + 1, NULL, &wfds, NULL, &tv);
    if (sel > 0) {
      for (size_t i = 0; i < count; i++) {
        if (pending[i] && fds[i] >= 0 && FD_ISSET(fds[i], &wfds)) {
          int soErr = -1;
          socklen_t soLen = sizeof(soErr);
          if (getsockopt(fds[i], SOL_SOCKET, SO_ERROR, &soErr, &soLen) == 0 && soErr == 0) {
            openOut[i] = true;
          }
          close(fds[i]);
          fds[i] = -1;
          pending[i] = false;
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(1));
  }

  for (size_t i = 0; i < count; i++) {
    if (fds[i] >= 0) {
      close(fds[i]);
      fds[i] = -1;
    }
  }
}

int minerHttpRequest(const String& ip, const String& method, const String& path, const String& body, const String& contentType, String& respOut) {
  respOut = "";
  String url = "http://" + ip + path;
  String digestChallenge = "";
  int code = -1;
  String tryUsers[2] = { String(cfgMinerUser), "admin" };
  String tryPasses[2] = { String(cfgMinerPass), "admin" };
  int maxCreds = (strcmp(cfgMinerUser, "admin") == 0) ? 1 : 2;

  for (int ci = 0; ci < maxCreds; ci++) {
    digestChallenge = "";
    for (int attempt = 0; attempt < 2; attempt++) {
      WiFiClient hCli;
      HTTPClient http;
      http.useHTTP10(true);
      http.setTimeout(1500);
      http.setReuse(false);
      const char* hdrKeys[] = { "WWW-Authenticate" };
      http.collectHeaders(hdrKeys, 1);
      if (!http.begin(hCli, url)) return -1;
      http.addHeader("Accept-Encoding", "identity");
      http.addHeader("Connection", "close");
      if (attempt == 1 && digestChallenge.length() > 0 && tryUsers[ci].length() > 0) {
        String dHdr = buildDigestAuthHeader(digestChallenge, method, path, tryUsers[ci], tryPasses[ci]);
        if (dHdr.length() > 0) http.addHeader("Authorization", dHdr);
      } else if (tryUsers[ci].length() > 0) {
        http.setAuthorization(tryUsers[ci].c_str(), tryPasses[ci].c_str());
      }
      if (contentType.length() > 0) {
        http.addHeader("Content-Type", contentType);
      }
      code = (method == "POST") ? http.POST(body) : (method == "PUT") ? http.PUT(body) : http.GET();
      if (code == 401 && attempt == 0 && http.hasHeader("WWW-Authenticate")) {
        String wa = http.header("WWW-Authenticate");
        String lowWa = wa;
        lowWa.toLowerCase();
        if (lowWa.indexOf("digest") >= 0) {
          digestChallenge = wa;
          http.end();
          continue;
        }
      }
      if (code > 0 && code != 401) {
        respOut = http.getString();
      }
      http.end();
      break;
    }
    if (code != 401) return code;
  }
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

void inspectMiner(const String& ip, MinerInfo& out, String& richJsonOut, bool known4028, bool known80, bool known443) {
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

  bool hasRealPsuVin = false;
  bool hasRealPsuIin = false;
  JsonDocument richDoc;
  richDoc["ip"] = ip;
  JsonArray fansArr = richDoc["fans"].to<JsonArray>();
  JsonArray boardsArr = richDoc["boards"].to<JsonArray>();
  JsonArray poolsArr = richDoc["pools"].to<JsonArray>();

  bool port4028Open = known4028 || probePortOpen(ip, 4028, 320);
  if (port4028Open) {
    out.proto = 40;
    String sumStr = sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"summary\\"}");
    if (isInvalidMinerApiResp(sumStr)) {
      String altSum = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"summary\\"}");
      if (!isInvalidMinerApiResp(altSum) || altSum.length() > sumStr.length()) {
        sumStr = altSum;
      }
    }
    if (sumStr.length() > 10) {
      JsonDocument doc;
      if (!deserializeJson(doc, sumStr)) {
        out.online = true;
        JsonObject status0 = doc["STATUS"].is<JsonArray>() ? doc["STATUS"][0].as<JsonObject>() : JsonObject();
        String desc = "";
        if (status0["Description"].is<const char*>()) {
          desc = String(status0["Description"].as<const char*>());
        } else if (doc["Msg"].is<const char*>()) {
          desc = String(doc["Msg"].as<const char*>());
        } else if (doc["Msg"].is<JsonObject>()) {
          desc = "BTMiner";
        } else {
          desc = "CGMiner";
        }
        out.brand = desc;
        out.model = desc;
        String detB = detectBrandFromText(desc + " " + sumStr.substring(0, min((size_t)256, sumStr.length())));
        if (detB.length() > 0) out.brand = detB;

        JsonObject s0 = doc["SUMMARY"].is<JsonArray>() ? doc["SUMMARY"][0].as<JsonObject>() : doc["Msg"].as<JsonObject>();
        double ghs5 = jDouble(s0["GHS 5s"]);
        double ghsAv = jDouble(s0["GHS av"]);
        double mhs5 = jDouble(s0["MHS 5s"]);
        if (mhs5 <= 0.0) mhs5 = jDouble(s0["HS RT"]);
        double mhsAv = jDouble(s0["MHS av"]);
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
        out.stale = s0["Stale"] | 0;
        out.discard = s0["Discarded"] | 0;
        out.getWorks = s0["Getworks"] | 0;
        out.foundBlocks = s0["Found Blocks"] | 0;
        out.bestShare = jDouble(s0["Best Share"]);
        out.diff = jDouble(s0["Difficulty Accepted"]);
        if (out.diff <= 0.0) out.diff = jDouble(s0["Work Utility"]);
        double ghs1m = jDouble(s0["GHS 1m"]);
        double ghs5m = jDouble(s0["GHS 5m"]);
        double ghs15m = jDouble(s0["GHS 15m"]);
        double ghsIdeal = jDouble(s0["GHS ideal"]);
        if (ghsIdeal <= 0.0) ghsIdeal = jDouble(s0["Ideal Hash Rate"]);
        if (ghs1m > 0.0) out.th1m = (float)(ghs1m / 1000.0);
        if (ghs5m > 0.0) out.th5m = (float)(ghs5m / 1000.0);
        if (ghs15m > 0.0) out.th15m = (float)(ghs15m / 1000.0);
        if (ghsIdeal > 0.0) out.thIdeal = (float)(ghsIdeal / 1000.0);
        float pwrMode = s0["Power Mode"] | 0.0f;
        if (s0["Power Mode"].is<const char*>()) out.minerMode = s0["Power Mode"].as<String>();
        else if (s0["Mode"].is<const char*>()) out.minerMode = s0["Mode"].as<String>();
        else if (pwrMode > 0) out.minerMode = String((int)pwrMode);
        if (s0["Power Rate"].is<float>()) out.effJth = s0["Power Rate"].as<float>();
        if (s0["Env Temp"].is<float>() && out.tempMin == 0) out.tempMin = s0["Env Temp"].as<float>();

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
          float stPwr = jFloat(obj["power"]);
          if (stPwr <= 0) stPwr = jFloat(obj["Power"]);
          if (stPwr > 0 && out.psuPowerW == 0) out.psuPowerW = stPwr;
          float vv = jFloat(obj["voltage"]);
          if (vv > 0 && out.psuVout == 0) {
            out.psuVout = (vv > 100.0f) ? (vv / 100.0f) : vv;
          }
          float tMaxField = jFloat(obj["temp_max"]);
          if (tMaxField > out.tempMax && tMaxField < 150) out.tempMax = tMaxField;

          for (int k = 1; k <= 6; k++) {
            int rpm = jInt(obj["fan" + String(k)]);
            if (rpm > 0) {
              if (out.fanCount < 6) out.fanRpms[out.fanCount++] = rpm;
              if ((int)fansArr.size() < 6) fansArr.add(rpm);
              if (rpm > out.fanRpmMax) out.fanRpmMax = rpm;
            }
          }

          // Antminer bmminer 1.0.0 (S9/T9/L3) uses indices 1..16 (especially 6, 7, 8!)
          for (int b = 1; b <= 16; b++) {
            String bs = String(b);
            float tPcb = jFloat(obj["temp_pcb" + bs]);
            if (tPcb <= 0) tPcb = jFloat(obj["temp" + bs]);
            if (tPcb <= 0) tPcb = jFloat(obj["temp1_" + bs]);
            float tChip = jFloat(obj["temp_chip" + bs]);
            if (tChip <= 0) tChip = jFloat(obj["temp2_" + bs]);
            if (tChip <= 0) tChip = jFloat(obj["temp3_" + bs]);
            float bRate = jFloat(obj["chain_rate" + bs]);
            float bIdeal = jFloat(obj["chain_rateideal" + bs]);
            int bFreq = jInt(obj["freq" + bs]) ? jInt(obj["freq" + bs]) : jInt(obj["frequency"]);
            int bHw = jInt(obj["chain_hw" + bs]);
            int bVolt = jInt(obj["chain_vol" + bs]);
            int bChipsTotal = 0;
            int bChipsAlive = 0;
            if (obj["chain_acs" + bs].is<const char*>()) {
              String acsStr = obj["chain_acs" + bs].as<String>();
              for (size_t ci = 0; ci < acsStr.length(); ci++) {
                char c = acsStr[ci];
                if (c == 'o' || c == 'O') { bChipsTotal++; bChipsAlive++; }
                else if (c == 'x' || c == 'X' || c == '-') { bChipsTotal++; }
              }
              out.asicTotal += bChipsTotal;
              out.asicAlive += bChipsAlive;
            }
            if (bFreq > 0 && out.freqAvg == 0) out.freqAvg = bFreq;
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
            if ((tPcb > 0 || tChip > 0 || bRate > 0 || bChipsTotal > 0) && boardsArr.size() < 8) {
              JsonObject bo = boardsArr.add<JsonObject>();
              bo["idx"] = b;
              bo["th"] = round((bRate / 1000.0f) * 100.0f) / 100.0f;
              if (bIdeal > 0) bo["ideal"] = round((bIdeal / 1000.0f) * 100.0f) / 100.0f;
              bo["pcb"] = round(tPcb * 10.0f) / 10.0f;
              bo["chip"] = round(tChip * 10.0f) / 10.0f;
              if (bFreq > 0) bo["freq"] = bFreq;
              if (bHw > 0) bo["hw"] = bHw;
              if (bVolt > 0) bo["volt"] = bVolt;
              if (bChipsTotal > 0) {
                bo["chips"] = bChipsAlive;
                bo["chipsTotal"] = bChipsTotal;
              }
            }
          }
          if (obj["rate_ideal"].is<float>() || obj["rate_ideal"].is<int>()) {
            float ri = jFloat(obj["rate_ideal"]);
            if (ri > 0 && out.thIdeal <= 0) out.thIdeal = ri / 1000.0f;
          }
          if (obj["err_code"].is<const char*>()) {
            String ec = obj["err_code"].as<String>();
            if (ec.length() > 0 && ec != "0") out.errCode = ec;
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

    // استخرها از طریق TCP 4028 (سازگار با command و cmd در Whatsminer M30/M50/M61)
    String poolsStr = sendTcpMinerCmd(ip, 4028, "{\\"command\\":\\"pools\\"}");
    if (isInvalidMinerApiResp(poolsStr)) {
      String altPools = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"pools\\"}");
      if (!isInvalidMinerApiResp(altPools) || altPools.length() > poolsStr.length()) poolsStr = altPools;
    }
    if (poolsStr.length() > 10) {
      JsonDocument pdoc;
      if (!deserializeJson(pdoc, poolsStr)) {
        JsonArray parr = pdoc["POOLS"].is<JsonArray>() ? pdoc["POOLS"].as<JsonArray>() : (pdoc["Msg"]["pools"].is<JsonArray>() ? pdoc["Msg"]["pools"].as<JsonArray>() : JsonArray());
        for (JsonObject po : parr) {
          if (poolsArr.size() >= 3) break;
          JsonObject pItem = poolsArr.add<JsonObject>();
          String u = jStr(po["URL"], "");
          if (u.length() == 0) u = jStr(po["url"], "");
          String w = jStr(po["User"], "");
          if (w.length() == 0) w = jStr(po["user"], "");
          String st = jStr(po["Status"], "");
          if (st.length() == 0) st = jStr(po["status"], "Alive");
          int prioVal = po["Priority"].is<int>() ? po["Priority"].as<int>() : (po["priority"].is<int>() ? po["priority"].as<int>() : (int)poolsArr.size());
          int accVal = po["Accepted"].is<int>() ? po["Accepted"].as<int>() : jInt(po["accepted"]);
          int rejVal = po["Rejected"].is<int>() ? po["Rejected"].as<int>() : jInt(po["rejected"]);
          int staleVal = po["Stale"].is<int>() ? po["Stale"].as<int>() : jInt(po["stale"]);
          double diffVal = jDouble(po["Difficulty Accepted"]);
          if (diffVal <= 0.0) diffVal = jDouble(po["Diff"]);
          pItem["idx"] = (int)poolsArr.size();
          pItem["url"] = u;
          pItem["user"] = w;
          pItem["status"] = st;
          pItem["prio"] = prioVal;
          pItem["accepted"] = accVal;
          pItem["rejected"] = rejVal;
          pItem["stale"] = staleVal;
          pItem["diff"] = diffVal;
          if (po["Last Share Time"].is<const char*>()) pItem["lastShare"] = po["Last Share Time"].as<String>();
          else if (po["Last Share Time"].is<int>()) pItem["lastShare"] = String(po["Last Share Time"].as<int>()) + "s";
          if (out.pool == "-" && u.length() > 0) {
            out.pool = u;
            out.poolUser = w;
          }
        }
      }
    }

    // جزئیات کامل Whatsminer (M30/M50/M61 و زیرمدل‌ها) — حتی اگر summary خطا/خالی برگردانده باشد
    bool tryWhatsminer = (out.brand == "Whatsminer" || out.model.indexOf("Whats") >= 0 || out.model.indexOf("BTM") >= 0 ||
      !out.online || (out.psuPowerW == 0 && out.fanRpmMax == 0 && out.brand != "Antminer" && out.brand != "Avalon"));
    if (tryWhatsminer) {
      String edevsStr = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"edevs\\"}");
      if (edevsStr.length() > 15 && !isInvalidMinerApiResp(edevsStr)) {
        JsonDocument edoc;
        if (!deserializeJson(edoc, edevsStr)) {
          JsonArray dArr = edoc["DEVS"].is<JsonArray>() ? edoc["DEVS"].as<JsonArray>() : (edoc["Msg"].is<JsonArray>() ? edoc["Msg"].as<JsonArray>() : JsonArray());
          int bIdx = 1;
          for (JsonObject dv : dArr) {
            out.online = true;
            if (out.brand.length() == 0 || out.brand == "CGMiner" || out.brand == "BTMiner") out.brand = "Whatsminer";
            float tBoard = jFloat(dv["Temperature"]);
            float tChip = jFloat(dv["Chip Temp Max"]);
            if (tChip <= 0) tChip = jFloat(dv["Chip Temp Avg"]);
            double mhs = jFloat(dv["MHS av"]);
            if (mhs <= 0) mhs = jFloat(dv["MHS 5s"]);
            int freq = jInt(dv["Chip Frequency"]);
            int chips = jInt(dv["Effective Chips"]);
            if (tBoard > out.pcbTempMax && tBoard < 150) out.pcbTempMax = tBoard;
            if (tBoard > out.tempMax && tBoard < 150) out.tempMax = tBoard;
            if (tChip > out.chipTempMax && tChip < 150) out.chipTempMax = tChip;
            if (tChip > out.tempMax && tChip < 150) out.tempMax = tChip;
            if (freq > 0 && out.freqAvg == 0) out.freqAvg = freq;
            if (chips > 0) { out.asicTotal += chips; out.asicAlive += chips; }
            if (boardsArr.size() < 8) {
              JsonObject bo = boardsArr.add<JsonObject>();
              bo["idx"] = bIdx++;
              bo["th"] = round((mhs / 1000000.0) * 100.0) / 100.0;
              bo["pcb"] = round(tBoard * 10.0f) / 10.0f;
              bo["chip"] = round(tChip * 10.0f) / 10.0f;
              if (freq > 0) bo["freq"] = freq;
              if (chips > 0) { bo["chips"] = chips; bo["chipsTotal"] = chips; }
            }
          }
        }
      }

      String psuStr = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"get_psu\\"}");
      if (psuStr.length() > 10 && !isInvalidMinerApiResp(psuStr)) {
        JsonDocument psdoc;
        if (!deserializeJson(psdoc, psuStr)) {
          JsonObject m = psdoc["Msg"];
          if (!m.isNull()) {
            out.online = true;
            if (out.brand.length() == 0 || out.brand == "CGMiner" || out.brand == "BTMiner") out.brand = "Whatsminer";
            float vin = jFloat(m["vin"]);
            float vout = jFloat(m["vout"]);
            float iin = jFloat(m["iin"]);
            float iout = jFloat(m["iout"]);
            float pin = jFloat(m["pin"]);
            if (vin > 0) { out.psuVin = (vin > 500.0f) ? (vin / 10.0f) : vin; hasRealPsuVin = true; }
            if (vout > 0) out.psuVout = (vout > 100.0f) ? (vout / 100.0f) : vout;
            if (iin > 0) { out.psuIin = (iin > 100.0f) ? (iin / 1000.0f) : iin; hasRealPsuIin = true; }
            if (iout > 0) out.psuIout = (iout > 500.0f) ? (iout / 100.0f) : iout;
            if (pin > 0) out.psuPowerW = pin;
          }
        }
      }

      String minfo = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"get_miner_info\\"}");
      if (minfo.length() > 10 && !isInvalidMinerApiResp(minfo)) {
        JsonDocument mdoc;
        if (!deserializeJson(mdoc, minfo)) {
          JsonObject m = mdoc["Msg"];
          if (!m.isNull()) {
            out.online = true;
            out.brand = "Whatsminer";
            if (m["mac"].is<const char*>()) out.mac = m["mac"].as<String>();
            if (m["fwversion"].is<const char*>()) out.firmware = m["fwversion"].as<String>();
            if (m["hostname"].is<const char*>()) {
              out.hostname = m["hostname"].as<String>();
              out.model = "Whatsminer (" + out.hostname + ")";
            }
          }
        }
      }

      if (out.brand == "Whatsminer" || out.firmware.length() == 0) {
        String verStr = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"get_version\\"}");
        if (verStr.length() > 10 && !isInvalidMinerApiResp(verStr)) {
          JsonDocument vdoc;
          if (!deserializeJson(vdoc, verStr)) {
            JsonObject m = vdoc["Msg"];
            if (!m.isNull()) {
              out.online = true;
              if (m["fw_ver"].is<const char*>()) out.firmware = m["fw_ver"].as<String>();
              if (m["api_ver"].is<const char*>() && out.brand.length() == 0) out.brand = "Whatsminer";
              if (m["platform"].is<const char*>() && out.model.length() == 0) out.model = "Whatsminer " + m["platform"].as<String>();
            }
          }
        }
        String errStr = sendTcpMinerCmd(ip, 4028, "{\\"cmd\\":\\"get_error_code\\"}");
        if (errStr.length() > 10 && !isInvalidMinerApiResp(errStr)) {
          JsonDocument erdoc;
          if (!deserializeJson(erdoc, errStr)) {
            JsonArray errs = erdoc["Msg"]["error_code"].as<JsonArray>();
            if (!errs.isNull() && errs.size() > 0) {
              String eJoined = "";
              for (JsonVariant ev : errs) {
                if (eJoined.length() > 0) eJoined += ",";
                eJoined += ev.as<String>();
                if (eJoined.length() > 36) break;
              }
              out.errCode = eJoined;
            }
          }
        }
      }

      // اگر پورت 4028 باز بود اما در پاسخ فقط خطای api خاموش یا قالب خاص داشت
      if (!out.online && (sumStr.length() > 5 || edevsStr.length() > 5 || psuStr.length() > 5 || minfo.length() > 5)) {
        String detAny = detectBrandFromText(sumStr + " " + edevsStr + " " + psuStr + " " + minfo);
        if (detAny.length() > 0) {
          out.online = true;
          out.brand = detAny;
          out.model = detAny + " (API)";
        }
      }
    }

    // اگر آنتماینر یا واتسماینر باشد، MAC/مدل/فریمور را از HTTP CGI یا Vnish API هم غنی‌تر کن
    if (probePortOpen(ip, 80, 120)) {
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
              bo["idx"] = ch["id"].is<int>() ? ch["id"].as<int>() : (int)(boardsArr.size() + 1);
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
            if (sysDoc["hostname"].is<const char*>()) out.hostname = sysDoc["hostname"].as<String>();
          }
        }
        String netBody;
        int nCode = minerHttpRequest(ip, "GET", "/cgi-bin/get_network_info.cgi", "", "", netBody);
        if (nCode == 200 && netBody.length() > 10 && netBody.startsWith("{")) {
          JsonDocument nd;
          if (!deserializeJson(nd, netBody)) {
            if (nd["conf_hostname"].is<const char*>()) out.hostname = nd["conf_hostname"].as<String>();
            if (nd["conf_gateway"].is<const char*>()) out.gateway = nd["conf_gateway"].as<String>();
            if (nd["conf_dnsservers"].is<const char*>()) out.dns = nd["conf_dnsservers"].as<String>();
          }
        }
        // Fallback CGI for stock Antminer bmminer when TCP 4028 omitted fans/temps/power
        if (out.fanRpmMax == 0 || out.tempMax == 0 || out.psuPowerW == 0) {
          String stBody;
          int stCode = minerHttpRequest(ip, "GET", "/cgi-bin/stats.cgi", "", "", stBody);
          if (stCode != 200 || stBody.length() < 20) {
            stCode = minerHttpRequest(ip, "GET", "/cgi-bin/get_miner_status.cgi", "", "", stBody);
          }
          if (stCode == 200 && stBody.length() > 20 && stBody.startsWith("{")) {
            JsonDocument cj;
            if (!deserializeJson(cj, stBody)) {
              JsonArray sArr = cj["STATS"].is<JsonArray>() ? cj["STATS"].as<JsonArray>() : JsonArray();
              for (JsonObject so : sArr) {
                for (int k = 1; k <= 6; k++) {
                  int r = jInt(so["fan" + String(k)]);
                  if (r > 0 && r > out.fanRpmMax) {
                    out.fanRpmMax = r;
                    if ((int)fansArr.size() < 6) fansArr.add(r);
                  }
                }
                for (int b = 1; b <= 16; b++) {
                  String bs = String(b);
                  float tc = jFloat(so["temp2_" + bs]);
                  if (tc <= 0) tc = jFloat(so["temp_chip" + bs]);
                  float tp = jFloat(so["temp" + bs]);
                  if (tp <= 0) tp = jFloat(so["temp_pcb" + bs]);
                  if (tc > 0 && tc < 150) {
                    if (tc > out.chipTempMax) out.chipTempMax = tc;
                    if (tc > out.tempMax) out.tempMax = tc;
                  }
                  if (tp > 0 && tp < 150) {
                    if (tp > out.pcbTempMax) out.pcbTempMax = tp;
                    if (tp > out.tempMax) out.tempMax = tp;
                  }
                }
                float pw = jFloat(so["power"]);
                if (pw > 0 && out.psuPowerW == 0) out.psuPowerW = pw;
              }
            }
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
            float bt = jFloat(boSrc["outtmp"]);
            if (bt <= 0.0f) bt = jFloat(boSrc["temp"]);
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
            String u = jStr(po["addr"], "");
            if (u.length() == 0) u = jStr(po["url"], "");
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
        String detWeb = detectBrandFromText(body);
        if (detWeb.length() > 0) {
          out.online = true;
          out.proto = 80;
          out.brand = detWeb;
          out.model = detWeb + " Web";
        } else if (code == 301 || code == 302 || code == 307 || code == 308 || code == 401) {
          // Whatsminer M30/M50/M61 غالباً پورت 80 را به HTTPS 443 ریدایرکت می‌کنند
          bool has443 = known443 || probePortOpen(ip, 443, 220);
          if (port4028Open || has443) {
            out.online = true;
            out.proto = port4028Open ? 40 : 443;
            out.brand = port4028Open ? "Whatsminer" : "ASIC-HTTPS";
            out.model = port4028Open ? "Whatsminer (API Restricted)" : "ASIC HTTPS Panel (Check Auth/API)";
          }
        }
      }
    }
  } else if (known443 || probePortOpen(ip, 443, 240)) {
    // دستگاه‌هایی که فقط HTTPS 443 دارند (مثلاً Whatsminer M30/M50/M61 با API بسته یا تاخیر بالا)
    bool has4028 = port4028Open || probePortOpen(ip, 4028, 220);
    if (has4028) {
      out.online = true;
      out.proto = 443;
      out.brand = "Whatsminer";
      out.model = "Whatsminer (HTTPS/443 + 4028)";
    } else if (known4028) {
      out.online = true;
      out.proto = 40;
      out.brand = "ASIC-Miner";
      out.model = "API Restricted (Enable 4028)";
    }
  }
  if (!out.online && port4028Open) {
    // پورت API ماینر (4028) باز بوده ولی پاسخ کامل برنگردانده — به‌جای حذف، با برچسب تشخیصی نمایش بده
    out.online = true;
    out.proto = 40;
    out.brand = "ASIC-4028";
    out.model = "Port 4028 Open (API Restricted/Timeout)";
  }

  // محاسبه جریان تخمینی ورودی AC یا توان کل در صورت نبودن مستقیم سنسور
  if (out.psuVin <= 0.0f && phaseVoltages[0] > 90.0f) {
    out.psuVin = round(phaseVoltages[0] * 10.0f) / 10.0f;
  }
  if (out.psuPowerW > 0.0f && out.psuIin <= 0.0f && out.psuVin > 90.0f) {
    out.psuIin = round((out.psuPowerW / out.psuVin) * 100.0f) / 100.0f;
  }

  if (out.online) {
    if (out.effJth <= 0.0f && out.psuPowerW > 0.0f && out.hashrateTH > 0.5f) {
      out.effJth = out.psuPowerW / out.hashrateTH;
    }
    richDoc["brand"] = out.brand;
    richDoc["model"] = out.model;
    richDoc["fw"] = out.firmware;
    richDoc["mac"] = out.mac;
    richDoc["th"] = round(out.hashrateTH * 100.0f) / 100.0f;
    richDoc["thAvg"] = round(out.hashrateAvgTH * 100.0f) / 100.0f;
    if (out.th1m > 0) richDoc["th1m"] = round(out.th1m * 100.0f) / 100.0f;
    if (out.th5m > 0) richDoc["th5m"] = round(out.th5m * 100.0f) / 100.0f;
    if (out.th15m > 0) richDoc["th15m"] = round(out.th15m * 100.0f) / 100.0f;
    if (out.thIdeal > 0) richDoc["thIdeal"] = round(out.thIdeal * 100.0f) / 100.0f;
    if (out.effJth > 0) richDoc["eff"] = round(out.effJth * 10.0f) / 10.0f;
    richDoc["temp"] = round(out.tempMax * 10.0f) / 10.0f;
    richDoc["tempMin"] = round(out.tempMin * 10.0f) / 10.0f;
    richDoc["chipTemp"] = round(out.chipTempMax * 10.0f) / 10.0f;
    richDoc["pcbTemp"] = round(out.pcbTempMax * 10.0f) / 10.0f;
    richDoc["fan"] = out.fanRpmMax;
    richDoc["up"] = out.uptimeSec;
    richDoc["acc"] = out.accepted;
    richDoc["rej"] = out.rejected;
    richDoc["hw"] = out.hwErrors;
    richDoc["stale"] = out.stale;
    richDoc["discard"] = out.discard;
    richDoc["works"] = out.getWorks;
    richDoc["blocks"] = out.foundBlocks;
    if (out.bestShare > 0) richDoc["bestShare"] = round(out.bestShare);
    if (out.diff > 0) richDoc["diff"] = round(out.diff);
    if (out.freqAvg > 0) richDoc["freqAvg"] = out.freqAvg;
    if (out.asicTotal > 0) {
      richDoc["asicTotal"] = out.asicTotal;
      richDoc["asicAlive"] = out.asicAlive;
    }
    if (out.minerMode.length() > 0) richDoc["mode"] = out.minerMode;
    if (out.errCode.length() > 0) richDoc["err"] = out.errCode;
    if (out.hostname.length() > 0) richDoc["hostname"] = out.hostname;
    if (out.gateway.length() > 0) richDoc["gw"] = out.gateway;
    if (out.dns.length() > 0) richDoc["dns"] = out.dns;
    richDoc["pool"] = out.pool;
    richDoc["poolUser"] = out.poolUser;
    richDoc["proto"] = out.proto;
    JsonObject psu = richDoc["psu"].to<JsonObject>();
    psu["vin"] = round(out.psuVin * 10.0f) / 10.0f;
    psu["vout"] = round(out.psuVout * 100.0f) / 100.0f;
    psu["iin"] = round(out.psuIin * 100.0f) / 100.0f;
    psu["iout"] = round(out.psuIout * 10.0f) / 10.0f;
    psu["watt"] = round(out.psuPowerW);
    psu["vinSrc"] = hasRealPsuVin ? "psu" : (out.psuVin > 0.0f ? "esp" : "");
    psu["iinSrc"] = hasRealPsuIin ? "psu" : (out.psuIin > 0.0f ? "calc" : "");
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
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));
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

bool postRichMinersToServer(const String& richJson) {
  if (WiFi.status() != WL_CONNECTED || otaInProgress || richJson.length() < 4) return false;
  String curUrl = "http://" + String(cfgMqttHost) + ":" + String(DEFAULT_WEB_PORT) + "/api/device-miners";
  const char* hdrs[] = { "Location" };
  int lastCode = -1;
  WiFiClient upClient;
  WiFiClientSecure upSecClient;
  upSecClient.setInsecure();
  HTTPClient http;
  for (int hop = 0; hop < 3; hop++) {
    http.end();
    http.setTimeout(5000);
    http.setReuse(false);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    bool isHttps = curUrl.startsWith("https://");
    bool begun = isHttps ? http.begin(upSecClient, curUrl) : http.begin(upClient, curUrl);
    if (!begun) {
      lastPostMinersCode = -10;
      addLog("Miners POST connect fail: " + curUrl);
      return false;
    }
    http.collectHeaders(hdrs, 1);
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Connection", "close");
    lastCode = http.POST(richJson);
    if (lastCode == 301 || lastCode == 302 || lastCode == 303 || lastCode == 307 || lastCode == 308) {
      String nextUrl = resolveOtaRedirectUrl(curUrl, http.header("Location"));
      http.end();
      if (nextUrl.length() < 10) break;
      curUrl = nextUrl;
      continue;
    }
    http.end();
    break;
  }
  lastPostMinersCode = lastCode;
  if (lastCode < 200 || lastCode >= 300) {
    addLog("Miners POST HTTP -> " + String(lastCode));
    return false;
  }
  return true;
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
  String lowHdr = hdr;
  lowHdr.toLowerCase();
  String lowKey = key;
  lowKey.toLowerCase();
  int searchFrom = 0;
  while (searchFrom < (int)lowHdr.length()) {
    int kpos = lowHdr.indexOf(lowKey + "=", searchFrom);
    if (kpos < 0) return "";
    if (kpos > 0) {
      char prev = lowHdr[kpos - 1];
      if (isalnum((unsigned char)prev) || prev == '_') {
        searchFrom = kpos + 1;
        continue;
      }
    }
    int vstart = kpos + lowKey.length() + 1;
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
  return "";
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
  String lowQop = qop;
  lowQop.toLowerCase();
  String resp;
  bool useQop = lowQop.indexOf("auth") >= 0;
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
  uint8_t* respBuf = NULL;
  size_t respLen = 0;
  String errMsg = "Miner unreachable on LAN";
  String digestChallenge = "";
  const size_t MAX_PROXY_BYTES = 180000;

  for (int attempt = 0; attempt < 2; attempt++) {
    WiFiClient proxyCli;
    HTTPClient localHttp;
    // Use HTTP/1.0 so lighttpd/busybox on Antminer/ASIC never sends raw chunked encoding
    localHttp.useHTTP10(true);
    localHttp.setTimeout(7500);
    localHttp.setReuse(false);
    localHttp.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    const char* hdrKeys[] = { "Content-Type", "Location", "Set-Cookie", "WWW-Authenticate" };
    localHttp.collectHeaders(hdrKeys, 4);

    if (!localHttp.begin(proxyCli, targetUrl)) {
      errMsg = "HTTPClient begin failed for " + targetUrl;
      break;
    }

    localHttp.addHeader("Accept-Encoding", "identity");
    localHttp.addHeader("Connection", "close");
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
      String lowWa = wa;
      lowWa.toLowerCase();
      if (lowWa.indexOf("digest") >= 0) {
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
      if (contentLen > (int)MAX_PROXY_BYTES) {
        status = 413;
        respCt = "text/plain; charset=utf-8";
        errMsg = "Asset exceeds ESP32 proxy buffer limit (" + String(contentLen) + " bytes)";
      } else {
        // Binary-safe stream reader (prevents String NUL-byte truncation on images/fonts)
        size_t cap = (contentLen > 0) ? (size_t)contentLen : 4096;
        if (cap > MAX_PROXY_BYTES) cap = MAX_PROXY_BYTES;
        respBuf = (uint8_t*)malloc(cap);
        if (respBuf) {
          WiFiClient* stream = localHttp.getStreamPtr();
          unsigned long lastDataMs = millis();
          bool overflow = false;
          while (localHttp.connected() || (stream && stream->available() > 0)) {
            int avail = stream ? stream->available() : 0;
            if (avail > 0) {
              if (respLen + (size_t)avail > MAX_PROXY_BYTES) {
                overflow = true;
                break;
              }
              if (respLen + (size_t)avail > cap) {
                size_t newCap = cap * 2;
                if (newCap < respLen + (size_t)avail) newCap = respLen + (size_t)avail;
                if (newCap > MAX_PROXY_BYTES) newCap = MAX_PROXY_BYTES;
                uint8_t* grown = (uint8_t*)realloc(respBuf, newCap);
                if (!grown) { overflow = true; break; }
                respBuf = grown;
                cap = newCap;
              }
              int got = stream->readBytes(respBuf + respLen, avail);
              if (got > 0) {
                respLen += (size_t)got;
                lastDataMs = millis();
              }
            } else {
              if (contentLen > 0 && (int)respLen >= contentLen) break;
              if (millis() - lastDataMs > 4500UL) break;
              delay(2);
            }
          }
          if (overflow) {
            free(respBuf);
            respBuf = NULL;
            respLen = 0;
            status = 413;
            respCt = "text/plain; charset=utf-8";
            errMsg = "Asset exceeds ESP32 proxy buffer limit (>180KB)";
          }
        } else {
          status = 503;
          respCt = "text/plain; charset=utf-8";
          errMsg = "ESP32 low heap memory during proxy transfer";
        }
      }
    } else {
      int rawErr = status;
      status = 504;
      errMsg = "LAN connection error (" + String(rawErr) + "): " + localHttp.errorToString(rawErr);
      addLog("Proxy fail " + job.ip + job.path + " -> " + errMsg);
    }
    localHttp.end();
    break;
  }

  // ارسال پاسخ خام (باینری-امن) مستقیم به سرور مرکزی برای رندر در مرورگر کاربر
  addLog("Proxy " + job.ip + job.path + " -> HTTP " + String(status) + " (" + String(respLen) + "B)");
  WiFiClient upCli;
  HTTPClient upHttp;
  upHttp.setTimeout(6000);
  upHttp.setReuse(false);
  String upUrl = "http://" + String(cfgMqttHost) + ":" + String(DEFAULT_WEB_PORT) + "/api/device-proxy-res";
  if (upHttp.begin(upCli, upUrl)) {
    upHttp.addHeader("X-Proxy-Req-Id", job.reqId);
    upHttp.addHeader("X-Proxy-Dev-Id", String(cfgDeviceId));
    upHttp.addHeader("X-Proxy-Status", String(status));
    upHttp.addHeader("X-Proxy-CT", respCt);
    if (respLoc.length() > 0) upHttp.addHeader("X-Proxy-Loc", respLoc);
    if (respCookie.length() > 0) upHttp.addHeader("X-Proxy-Cookie", respCookie);
    upHttp.addHeader("Content-Type", "application/octet-stream");
    int upCode = -1;
    if (respBuf && respLen > 0) {
      upCode = upHttp.POST(respBuf, respLen);
    } else if (status >= 400 && errMsg.length() > 0) {
      upCode = upHttp.POST((uint8_t*)errMsg.c_str(), errMsg.length());
    } else {
      upCode = upHttp.POST((uint8_t*)"", 0);
    }
    if (upCode != 200) {
      addLog("Proxy upload to server failed HTTP=" + String(upCode));
    }
    upHttp.end();
  }
  if (respBuf) {
    free(respBuf);
    respBuf = NULL;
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

// ================= تونل مستقیم باینری TCP بدون MQTT و بدون Base64 (v9.5) =================
struct TunnelBridgeArgs {
  String reqId;
  String minerIp;
  int port;
};

volatile int activeTunnelBridges = 0;

bool isValidPrivateLanIpStr(const String& ipStr) {
  IPAddress ip;
  if (!ip.fromString(ipStr)) return false;
  if (ip[0] == 10) return true;
  if (ip[0] == 192 && ip[1] == 168) return true;
  if (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) return true;
  return false;
}

void tunnelBridgeTask(void* param) {
  TunnelBridgeArgs* args = (TunnelBridgeArgs*)param;
  String reqId = args->reqId;
  String minerIp = args->minerIp;
  int port = args->port;
  delete args;

  WiFiClient minerCli;
  WiFiClient vpsCli;
  minerCli.setTimeout(4);
  vpsCli.setTimeout(4);

  bool minerOk = minerCli.connect(minerIp.c_str(), port, 4000);
  if (minerOk) minerCli.setNoDelay(true);

  if (!vpsCli.connect(cfgMqttHost, DEFAULT_TUNNEL_PORT, 5000)) {
    if (minerOk) minerCli.stop();
    if (activeTunnelBridges > 0) activeTunnelBridges--;
    vTaskDelete(NULL);
    return;
  }
  vpsCli.setNoDelay(true);

  if (!minerOk) {
    vpsCli.print("FAIL " + String(cfgDeviceId) + " " + String(cfgMqttUser) + " " + String(cfgMqttPass) + " " + reqId + " CONNECT_FAIL\\n");
    vpsCli.flush();
    delay(40);
    vpsCli.stop();
    if (activeTunnelBridges > 0) activeTunnelBridges--;
    vTaskDelete(NULL);
    return;
  }

  vpsCli.print("DATA " + String(cfgDeviceId) + " " + String(cfgMqttUser) + " " + String(cfgMqttPass) + " " + reqId + "\\n");
  uint8_t buf[1024];
  unsigned long lastDataMs = millis();

  while (!otaInProgress && WiFi.status() == WL_CONNECTED) {
    bool moved = false;
    int avV = vpsCli.available();
    if (avV > 0) {
      int n = vpsCli.read(buf, avV > (int)sizeof(buf) ? (int)sizeof(buf) : avV);
      if (n > 0) {
        minerCli.write(buf, n);
        lastDataMs = millis();
        moved = true;
      }
    }
    int avM = minerCli.available();
    if (avM > 0) {
      int n = minerCli.read(buf, avM > (int)sizeof(buf) ? (int)sizeof(buf) : avM);
      if (n > 0) {
        vpsCli.write(buf, n);
        lastDataMs = millis();
        moved = true;
      }
    }
    if (!moved) {
      bool vConn = vpsCli.connected();
      bool mConn = minerCli.connected();
      if (!mConn && minerCli.available() == 0) break;
      if (!vConn && vpsCli.available() == 0) break;
      if (millis() - lastDataMs > 22000UL) break;
      vTaskDelay(pdMS_TO_TICKS(6));
    }
  }

  // Flush final trailing bytes from miner before closing
  int drainLoops = 0;
  while (minerCli.available() > 0 && drainLoops < 16) {
    int n = minerCli.read(buf, sizeof(buf));
    if (n > 0 && vpsCli.connected()) vpsCli.write(buf, n);
    else break;
    drainLoops++;
  }
  minerCli.stop();
  vpsCli.stop();
  if (activeTunnelBridges > 0) activeTunnelBridges--;
  vTaskDelete(NULL);
}

void tunnelControlTask(void* param) {
  (void)param;
  WiFiClient ctlCli;
  unsigned long lastPingMs = 0;
  unsigned long lastRetryMs = 0;
  String lineBuf;
  lineBuf.reserve(160);

  for (;;) {
    if (tunnelForceReconnect) {
      tunnelForceReconnect = false;
      if (ctlCli.connected()) ctlCli.stop();
      lastRetryMs = 0;
      lineBuf = "";
    }
    if (otaInProgress || WiFi.status() != WL_CONNECTED || strlen(cfgMqttHost) == 0) {
      if (ctlCli.connected()) ctlCli.stop();
      vTaskDelay(pdMS_TO_TICKS(1500));
      continue;
    }

    if (!ctlCli.connected()) {
      unsigned long now = millis();
      if (lastRetryMs != 0 && (now - lastRetryMs < 6000UL)) {
        vTaskDelay(pdMS_TO_TICKS(400));
        continue;
      }
      lastRetryMs = now;
      if (ctlCli.connect(cfgMqttHost, DEFAULT_TUNNEL_PORT, 4000)) {
        ctlCli.setNoDelay(true);
        ctlCli.print("CTL " + String(cfgDeviceId) + " " + String(cfgMqttUser) + " " + String(cfgMqttPass) + "\\n");
        lastPingMs = millis();
        lineBuf = "";
      } else {
        vTaskDelay(pdMS_TO_TICKS(1000));
        continue;
      }
    }

    while (ctlCli.available() > 0) {
      char c = (char)ctlCli.read();
      if (c == '\\r') continue;
      if (c == '\\n') {
        lineBuf.trim();
        if (lineBuf.startsWith("OPEN ")) {
          int sp1 = lineBuf.indexOf(' ', 5);
          int sp2 = (sp1 > 0) ? lineBuf.indexOf(' ', sp1 + 1) : -1;
          if (sp1 > 5 && sp2 > sp1 + 1) {
            String reqId = lineBuf.substring(5, sp1);
            String mip = lineBuf.substring(sp1 + 1, sp2);
            int port = lineBuf.substring(sp2 + 1).toInt();
            if (port == 80 && isValidPrivateLanIpStr(mip) && activeTunnelBridges < 3) {
              TunnelBridgeArgs* ba = new TunnelBridgeArgs();
              ba->reqId = reqId;
              ba->minerIp = mip;
              ba->port = port;
              activeTunnelBridges++;
              BaseType_t ok = xTaskCreatePinnedToCore(tunnelBridgeTask, "TunBridge", 6144, ba, 2, NULL, 0);
              if (ok != pdPASS) {
                delete ba;
                if (activeTunnelBridges > 0) activeTunnelBridges--;
              }
            } else {
              addLog("Tunnel OPEN rejected/busy: " + mip);
            }
          }
        }
        lineBuf = "";
      } else if (lineBuf.length() < 180) {
        lineBuf += c;
      }
    }

    if (millis() - lastPingMs > 15000UL) {
      ctlCli.print("PING\\n");
      lastPingMs = millis();
    }
    vTaskDelay(pdMS_TO_TICKS(25));
  }
}

void minerScannerTask(void* param) {
  (void)param;
  for (;;) {
    if (WiFi.status() == WL_CONNECTED && !otaInProgress) {
      serviceLocationCheckin();
      unsigned long now = millis();
      bool doFullScan = scanRequestedNow || (lastFullScanMs == 0) || (now - lastFullScanMs >= 120000UL);
      bool doFastRefresh = !doFullScan && (discoveredMinersCount > 0 || strlen(cfgMinerTargets) > 0) && (now - lastFastRefreshMs >= 35000UL);

      if (doFullScan) {
        scanRequestedNow = false;
        scanRunningNow = true;
        scanProgressPct = 1;
        unsigned long scanStartMs = millis();

        std::vector<uint32_t> targets;
        String curSubnet = "";
        int manualCount = 0;
        buildScanTargetList(targets, curSubnet, manualCount);
        int totalTargets = (int)targets.size();
        lastScanTargets = totalTargets;

        int hostHits = 0;
        String openUnid = "";
        int unidCount = 0;
        bool aborted = false;
        std::vector<MinerInfo> freshList;
        String richBatch = "";
        richBatch.reserve(2048);
        bool firstRich = true;

        for (size_t base = 0; base < targets.size(); base += 8) {
          if (WiFi.status() != WL_CONNECTED || otaInProgress) {
            aborted = true;
            break;
          }
          size_t cnt = targets.size() - base;
          if (cnt > 8) cnt = 8;
          bool open4028[8] = {false};
          bool open80[8] = {false};
          bool open443[8] = {false};

          // مرحله ۱: اسکن سریع موازی پورت ۴۰۲۸ (Whatsminer / Antminer / Avalon / Innosilicon)
          probePortsBatch(targets, base, cnt, 4028, 340, open4028);

          // مرحله ۲: فقط برای هاست‌هایی که ۴۰۲۸ جواب ندادند، پورت ۸۰ و ۴۴۳ را هم موازی تست کن
          std::vector<uint32_t> webSub;
          size_t webIdxMap[8];
          for (size_t i = 0; i < cnt; i++) {
            if (!open4028[i]) {
              webIdxMap[webSub.size()] = i;
              webSub.push_back(targets[base + i]);
            }
          }
          if (!webSub.empty() && WiFi.status() == WL_CONNECTED && !otaInProgress) {
            bool w80[8] = {false};
            bool w443[8] = {false};
            probePortsBatch(webSub, 0, webSub.size(), 80, 240, w80);
            probePortsBatch(webSub, 0, webSub.size(), 443, 240, w443);
            for (size_t wi = 0; wi < webSub.size(); wi++) {
              open80[webIdxMap[wi]] = w80[wi];
              open443[webIdxMap[wi]] = w443[wi];
            }
          }

          for (size_t i = 0; i < cnt; i++) {
            if (WiFi.status() != WL_CONNECTED || otaInProgress) {
              aborted = true;
              break;
            }
            if (!(open4028[i] || open80[i] || open443[i])) continue;
            uint32_t k = targets[base + i];
            IPAddress tip((uint8_t)((k >> 24) & 0xFF), (uint8_t)((k >> 16) & 0xFF), (uint8_t)((k >> 8) & 0xFF), (uint8_t)(k & 0xFF));
            String ipStr = tip.toString();
            hostHits++;

            MinerInfo info;
            String richItem;
            inspectMiner(ipStr, info, richItem, open4028[i], open80[i], open443[i]);
            if (info.online) {
              freshList.push_back(info);
              if (richItem.length() > 2 && richBatch.length() < 26000) {
                if (!firstRich) richBatch += ",";
                richBatch += richItem;
                firstRich = false;
              }
              if (freshList.size() >= 64) break;
            } else if (unidCount < 8) {
              if (openUnid.length() > 0) openUnid += ",";
              openUnid += ipStr;
              unidCount++;
            }
          }
          if (aborted || freshList.size() >= 64) break;
          scanProgressPct = (int)(((base + cnt) * 100UL) / (unsigned long)(totalTargets > 0 ? totalTargets : 1));
          if (scanProgressPct > 99) scanProgressPct = 99;
          vTaskDelay(pdMS_TO_TICKS(10));
        }

        scanRunningNow = false;
        scanProgressPct = aborted ? 0 : 100;

        if (!aborted && !otaInProgress) {
          uint32_t elapsedScan = (uint32_t)(millis() - scanStartMs);
          lastFullScanMs = millis();
          lastFastRefreshMs = lastFullScanMs;
          bool hasResults = freshList.size() > 0;
          String escSub = curSubnet;
          escSub.replace("\\"", "'");
          String escOpen = openUnid;
          escOpen.replace("\\"", "'");
          String payload = "{\\"deviceId\\":\\"" + String(cfgDeviceId) + "\\",\\"scanComplete\\":true" +
                           ",\\"scanSub\\":\\"" + escSub + "\\",\\"scanHits\\":" + String(hostHits) +
                           ",\\"scanMs\\":" + String(elapsedScan) + ",\\"targets\\":" + String(totalTargets) +
                           ",\\"openIps\\":\\"" + escOpen + "\\",\\"miners\\":[" + richBatch + "]}";

          if (xSemaphoreTake(stateMutex, pdMS_TO_TICKS(500))) {
            discoveredMiners = freshList;
            discoveredMinersCount = (int)discoveredMiners.size();
            lastScanSubnet = curSubnet;
            lastScanHits = hostHits;
            lastScanMs = elapsedScan;
            lastScanOpenIps = openUnid;
            lastScanComplete = true;
            lastScanErr = (!hasResults && hostHits == 0) ? "NO_OPEN_HOSTS" : (!hasResults ? "OPEN_HOSTS_UNID" : "");
            xSemaphoreGive(stateMutex);
          }
          addLog("LAN Scan OK: " + curSubnet + " (" + String(totalTargets) + " IPs) | open=" + String(hostHits) + " | miners=" + String((int)freshList.size()) + " | " + String(elapsedScan) + "ms");
          postRichMinersToServer(payload);
          pendingMinersMqttPublish = true;
        } else {
          // اگر اسکن به دلیل قطعی لحظه‌ای وای‌فای یا OTA نیمه‌کاره ماند، لیست قبلی را پاک نکن و زود دوباره تلاش کن
          lastScanErr = otaInProgress ? "ABORTED_OTA" : "ABORTED_WIFI";
          addLog("LAN Scan paused (" + lastScanErr + ") — previous miners preserved");
        }
      } else if (doFastRefresh) {
        lastFastRefreshMs = now;
        std::vector<String> checkIps;
        if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(200))) {
          for (size_t i = 0; i < discoveredMiners.size() && i < 32; i++) {
            checkIps.push_back(discoveredMiners[i].ip);
          }
          xSemaphoreGive(stateMutex);
        }
        if (!checkIps.empty()) {
          std::vector<MinerInfo> updatedList;
          String richBatch = "";
          bool firstRich = true;
          bool abortedFast = false;
          for (size_t i = 0; i < checkIps.size(); i++) {
            if (WiFi.status() != WL_CONNECTED || otaInProgress || scanRequestedNow) {
              abortedFast = true;
              break;
            }
            bool o4028 = probePortOpen(checkIps[i], 4028, 300);
            bool o80 = o4028 ? false : probePortOpen(checkIps[i], 80, 220);
            bool o443 = (o4028 || o80) ? false : probePortOpen(checkIps[i], 443, 220);
            if (o4028 || o80 || o443) {
              MinerInfo info;
              String richItem;
              inspectMiner(checkIps[i], info, richItem, o4028, o80, o443);
              if (info.online) {
                updatedList.push_back(info);
                if (richItem.length() > 2 && richBatch.length() < 26000) {
                  if (!firstRich) richBatch += ",";
                  richBatch += richItem;
                  firstRich = false;
                }
              }
            }
            vTaskDelay(pdMS_TO_TICKS(15));
          }
          if (!abortedFast && !updatedList.empty() && !otaInProgress) {
            if (xSemaphoreTake(stateMutex, pdMS_TO_TICKS(400))) {
              discoveredMiners = updatedList;
              discoveredMinersCount = (int)discoveredMiners.size();
              xSemaphoreGive(stateMutex);
            }
            String escSub = lastScanSubnet;
            escSub.replace("\\"", "'");
            String payload = "{\\"deviceId\\":\\"" + String(cfgDeviceId) + "\\",\\"scanComplete\\":false" +
                             ",\\"scanSub\\":\\"" + escSub + "\\",\\"scanHits\\":" + String(lastScanHits) +
                             ",\\"scanMs\\":" + String(lastScanMs) + ",\\"miners\\":[" + richBatch + "]}";
            postRichMinersToServer(payload);
            pendingMinersMqttPublish = true;
          }
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(400));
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

static String resolveOtaRedirectUrl(const String& baseUrl, const String& rawLoc) {
  String loc = rawLoc;
  loc.trim();
  if (loc.length() == 0) return "";
  if (loc.startsWith("http://") || loc.startsWith("https://")) return loc;
  int schemeEnd = baseUrl.indexOf("://");
  if (schemeEnd < 0) return loc;
  String scheme = baseUrl.substring(0, schemeEnd);
  int hostStart = schemeEnd + 3;
  int pathStart = baseUrl.indexOf('/', hostStart);
  String origin = (pathStart >= 0) ? baseUrl.substring(0, pathStart) : baseUrl;
  if (loc.startsWith("//")) return scheme + ":" + loc;
  if (loc.startsWith("/")) return origin + loc;
  return origin + "/" + loc;
}

bool performRemoteServerOta(const String& binUrl, const String& expectedMd5) {
  if (WiFi.status() != WL_CONNECTED || binUrl.length() < 10) return false;
  otaInProgress = true;
  if (relayState && !thermalLockout) {
    armOtaRelayHold(OTA_RELAY_HOLD_SEC);
  }
  size_t freeSpace = ESP.getFreeSketchSpace();
  String curUrl = binUrl;
  curUrl.trim();
  addLog("Remote OTA Starting: " + curUrl + " (freeSketch=" + String(freeSpace) + "B)");
  publishOtaStatus("downloading", 0, "در حال دریافت فایل فریمور از سرور (رله ۵ دقیقه بدون قطع نگه داشته می‌شود)...");

  WiFiClient otaNet;
  WiFiClientSecure otaSecNet;
  otaSecNet.setInsecure(); // Verified via 0xE9 ESP32 header + expectedMd5 checksum below
  HTTPClient http;
  const char* collectHdrs[] = { "Location" };
  int code = -1;
  String lastLoc = "";

  for (int hop = 0; hop < 4; hop++) {
    http.end();
    http.setTimeout(15000);
    http.setReuse(false);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    http.setUserAgent("SilentSho-OTA/9.13");
    bool isHttps = curUrl.startsWith("https://");
    bool begun = isHttps ? http.begin(otaSecNet, curUrl) : http.begin(otaNet, curUrl);
    if (!begun) {
      publishOtaStatus("error", 0, "خطا در اتصال به لینک فریمور: " + curUrl);
      clearOtaRelayHold("ota_connect_fail");
      otaInProgress = false;
      return false;
    }
    http.collectHeaders(collectHdrs, 1);
    http.addHeader("Cache-Control", "no-cache");
    code = http.GET();
    if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
      lastLoc = http.header("Location");
      String nextUrl = resolveOtaRedirectUrl(curUrl, lastLoc);
      addLog("Remote OTA Redirect " + String(code) + " -> " + nextUrl);
      if (nextUrl.length() < 10) break;
      curUrl = nextUrl;
      continue;
    }
    break;
  }

  if (code != HTTP_CODE_OK) {
    String msg = "کد خطای سرور OTA: " + String(code);
    if (lastLoc.length() > 0) msg += " -> " + lastLoc;
    publishOtaStatus("error", 0, msg);
    http.end();
    clearOtaRelayHold("ota_http_err");
    otaInProgress = false;
    return false;
  }

  int totalLen = http.getSize();
  if (totalLen > 0 && totalLen < 100000) {
    publishOtaStatus("error", 0, "اندازه فایل نامعتبر است (فقط .ino.bin)");
    http.end();
    otaInProgress = false;
    return false;
  }
  if (totalLen > 0 && freeSpace > 0 && (size_t)totalLen > freeSpace) {
    publishOtaStatus("error", 0, "فایل (" + String(totalLen / 1024) + "KB) بزرگ‌تر از فضای آزاد پارتیشن OTA (" + String(freeSpace / 1024) + "KB) است! merged.bin را آپلود نکنید و Partition را روی Minimal SPIFFS 1.9MB بگذارید.");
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

  while ((http.connected() || stream->available() > 0) && (totalLen <= 0 || written < (size_t)totalLen)) {
    size_t avail = stream->available();
    if (avail) {
      size_t rd = stream->readBytes(buf, min(avail, sizeof(buf)));
      if (rd > 0) {
        if (written == 0 && buf[0] != 0xE9) {
          publishOtaStatus("error", 0, "پاسخ سرور فایل باینری ESP32 نیست (هدر 0xE9 ندارد؛ احتمالاً صفحه ریدایرکت/HTML)");
          Update.abort();
          http.end();
          clearOtaRelayHold("ota_bad_magic");
          otaInProgress = false;
          return false;
        }
        if (Update.write(buf, rd) != rd) {
          publishOtaStatus("error", 0, String("خطا در نوشتن فلش: ") + Update.errorString());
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
    publishOtaStatus("rebooting", 100, "آپدیت نوشته شد! در حال ریستارت با نگهداری رله...");
    addLog("Remote OTA Success (" + String(written) + " bytes) -> Rebooting (OTA Hold active)");
    for (int i = 0; i < 6; i++) {
      if (mqtt.connected()) mqtt.loop();
      delay(120);
    }
    ESP.restart();
    return true;
  } else {
    publishOtaStatus("error", 0, String("خطای پایان آپدیت: ") + Update.errorString());
    addLog(String("Remote OTA Failed: ") + Update.errorString());
    clearOtaRelayHold("ota_update_end_fail");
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
  doc["hwId"] = getHardwareChipSuffix();
  doc["devAuto"] = !devIdCustom;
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
  doc["rms1"] = round(phaseVrmsMv[0] * 10.0f) / 10.0f;
  doc["rms2"] = round(phaseVrmsMv[1] * 10.0f) / 10.0f;
  doc["rms3"] = round(phaseVrmsMv[2] * 10.0f) / 10.0f;
  doc["sc1"] = round(zmptScale[0] * 1000.0f) / 1000.0f;
  doc["sc2"] = round(zmptScale[1] * 1000.0f) / 1000.0f;
  doc["sc3"] = round(zmptScale[2] * 1000.0f) / 1000.0f;
  doc["fwVer"] = FW_VERSION_STR;
  doc["protoVer"] = PROTO_VER;
  doc["otaHold"] = isOtaHoldActive();
  doc["otaHoldRem"] = getOtaHoldRemSec();
  doc["uptimeSec"] = millis() / 1000UL;
  doc["otaFreeKB"] = (int)(ESP.getFreeSketchSpace() / 1024UL);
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
  doc["scanSub"] = lastScanSubnet;
  doc["scanHits"] = lastScanHits;
  doc["scanMs"] = lastScanMs;
  doc["scanRunning"] = (bool)scanRunningNow;
  doc["scanPct"] = (int)scanProgressPct;
  doc["scanTargets"] = lastScanTargets;
  doc["scanOpenIps"] = lastScanOpenIps;
  doc["scanPostCode"] = lastPostMinersCode;
  doc["scanErr"] = lastScanErr;
  doc["gw"] = WiFi.gatewayIP().toString();
  doc["mask"] = WiFi.subnetMask().toString();
  doc["minTargets"] = cfgMinerTargets;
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
  doc["scanComplete"] = lastScanComplete;
  doc["scanSub"] = lastScanSubnet;
  doc["scanHits"] = lastScanHits;
  doc["scanMs"] = lastScanMs;
  doc["scanTargets"] = lastScanTargets;
  doc["openIps"] = lastScanOpenIps;
  doc["postCode"] = lastPostMinersCode;
  doc["scanErr"] = lastScanErr;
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
      clearOtaRelayHold("manual_off");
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
      if (doc["minerTargets"].is<const char*>()) {
        String mt = doc["minerTargets"].as<String>();
        mt.trim();
        strlcpy(cfgMinerTargets, mt.c_str(), sizeof(cfgMinerTargets));
        scanRequestedNow = true;
        addLog("Miner targets updated via MQTT: " + (mt.length() ? mt : String("(auto)")));
      }

      if (doc["calReset"].is<bool>() && doc["calReset"].as<bool>()) {
        zmptScale[0] = ${defaultZmptScale};
        zmptScale[1] = ${defaultZmptScale};
        zmptScale[2] = ${defaultZmptScale};
        lastCmdNote = "Cal Reset to default (${defaultZmptScale})";
        addLog(lastCmdNote);
      }
      if (doc["calTargetV"].is<float>() || doc["calTargetV"].is<int>()) {
        int cp = doc["calPhase"] | 0;
        float tv = doc["calTargetV"].as<float>();
        String calNote;
        applyVoltageCalibration(cp, tv, calNote);
        lastCmdNote = calNote;
      }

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
        if (s.length() == 0 || s.equalsIgnoreCase("AUTO")) {
          strlcpy(cfgApSsid, buildAutoApSsid().c_str(), sizeof(cfgApSsid));
          apSsidCustom = false;
          apChanged = true;
        } else {
          strlcpy(cfgApSsid, s.c_str(), sizeof(cfgApSsid));
          apSsidCustom = true;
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
        if (doc["otaHold"].is<bool>() && doc["otaHold"].as<bool>() && relayState && !thermalLockout) {
          uint16_t hs = (uint16_t)constrain((int)(doc["otaHoldSec"] | OTA_RELAY_HOLD_SEC), 30, 600);
          armOtaRelayHold(hs);
        }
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
        lastScanErr = "";
        scanRequestedNow = true;
        publishTelemetry(true);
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
          addLog("Proxy queue full, dropped: " + job->path);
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
      bool reqHold = odoc["otaHold"] | true;
      uint16_t holdSec = (uint16_t)constrain((int)(odoc["otaHoldSec"] | OTA_RELAY_HOLD_SEC), 30, 600);
      if (url.startsWith("http://") || url.startsWith("https://")) {
        if (reqHold && relayState && !thermalLockout) {
          armOtaRelayHold(holdSec);
        }
        pendingOtaUrl = url;
        pendingOtaMd5 = md5;
      }
    }
  }
}

void serviceWifiSta() {
  if (wifiProfiles.empty()) {
    staWasConnected = false;
    mdnsStarted = false;
    mqttDiagText = "No WiFi configured";
    return;
  }

  if (WiFi.status() == WL_CONNECTED && WiFi.localIP() != IPAddress(0, 0, 0, 0)) {
    if (!staWasConnected) {
      staWasConnected = true;
      wifiFailAttempts = 0;
      mqttFailStreak = 0;
      lastMqttReconnectMs = 0;
      firstLocationSent = false;
      lastLocationCheckinMs = 0;
      addLog("WiFi Connected! SSID: " + WiFi.SSID() + " | IP: " + WiFi.localIP().toString() + " | RSSI: " + String(WiFi.RSSI()) + "dBm | CH: " + String(WiFi.channel()));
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

  if (staWasConnected) {
    staWasConnected = false;
    mdnsStarted = false;
    mqttDiagText = "WiFi disconnected";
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

bool probeServerTcp() {
  WiFiClient probe;
  unsigned long t0 = millis();
  bool ok = probe.connect(cfgMqttHost, cfgMqttPort, 3000);
  unsigned long dt = millis() - t0;
  probe.stop();
  addLog(String("TCP Probe ") + cfgMqttHost + ":" + String(cfgMqttPort) + (ok ? " -> OPEN (" : " -> BLOCKED/TIMEOUT (") + String(dt) + "ms)");
  mqttDiagText = ok ? ("TCP OPEN (" + String(dt) + "ms)") : ("TCP FAILED (" + String(dt) + "ms) - Check ISP/Firewall/Server");
  return ok;
}

void ensureMqttConnected() {
  if (WiFi.status() != WL_CONNECTED || WiFi.localIP() == IPAddress(0, 0, 0, 0) || mqtt.connected() || otaInProgress) return;
  unsigned long now = millis();
  // Backoff پیشرونده: تلاش اول سریع (۳ثانیه)، پس از خطا ۱۰ثانیه فاصله تا داشبورد محلی وای‌فای کند نشود
  unsigned long retryGapMs = (mqttFailStreak >= 2) ? 10000UL : 3000UL;
  if (lastMqttReconnectMs != 0 && (now - lastMqttReconnectMs < retryGapMs)) return;
  lastMqttReconnectMs = now;

  // بررسی سریع پورت TCP پیش از فراخوانی PubSubClient تا تایم‌اوت طولانی لوپ وب محلی را قفل نکند
  mqttNetClient.stop();
  WiFiClient testTcp;
  if (!testTcp.connect(cfgMqttHost, cfgMqttPort, 2500)) {
    testTcp.stop();
    mqttFailStreak++;
    mqttIsUpForCore0 = false;
    lastMqttStateCode = -2;
    mqttDiagText = "TCP Unreachable (" + String(cfgMqttHost) + ":" + String(cfgMqttPort) + ") - Check internet/port 1883";
    addLog("MQTT TCP Failed to " + String(cfgMqttHost) + ":" + String(cfgMqttPort) + " (try #" + String(mqttFailStreak) + ")");
    return;
  }
  testTcp.stop();

  mqtt.setServer(cfgMqttHost, cfgMqttPort);
  String clientId = "ESP32_" + String(cfgDeviceId) + "_" + String((uint32_t)ESP.getEfuseMac(), HEX);
  bool ok = mqtt.connect(clientId.c_str(), cfgMqttUser, cfgMqttPass, topicStatus.c_str(), 1, true, "offline");
  lastMqttStateCode = mqtt.state();

  if (ok) {
    mqttNetClient.setNoDelay(true);
    mqttFailStreak = 0;
    prevMqttConnected = true;
    mqttIsUpForCore0 = true;
    mqttDiagText = "Connected OK";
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
    mqttFailStreak++;
    mqttIsUpForCore0 = false;
    String hint = (lastMqttStateCode == 5) ? " (Wrong MQTT User/Pass! Match server creds.json)" :
                  (lastMqttStateCode == -2) ? " (Server unreachable / No internet!)" :
                  (lastMqttStateCode == 4) ? " (Malformed credentials)" : "";
    mqttDiagText = "MQTT rc=" + String(lastMqttStateCode) + hint;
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
  body{font-family:'Vazirmatn','Vazir',Tahoma,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:12px;font-size:13px}
  .wrap{max-width:780px;margin:0 auto}
  .card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px;margin-bottom:12px}
  h1{font-size:17px;margin:0 0 6px}
  h2{font-size:14px;margin:0 0 10px;border-bottom:1px solid #e2e8f0;padding-bottom:6px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px}
  .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px}
  .k{font-size:11px;color:#475569}
  .v{font-size:14px;font-weight:bold;margin-top:2px;font-family:monospace,'Vazirmatn','Vazir',Tahoma}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
  @media(max-width:600px){.row{grid-template-columns:1fr}}
  label{display:block;font-size:11px;font-weight:bold;margin-bottom:3px}
  input,select{width:100%;padding:7px 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;font-size:12px}
  .btn{border:none;border-radius:8px;padding:8px 12px;font-family:'Vazirmatn','Vazir',Tahoma,sans-serif;font-weight:bold;font-size:12px;cursor:pointer;margin-top:6px}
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
  body{font-family:'Vazirmatn','Vazir',Tahoma,sans-serif;background:#f1f5f9;color:#0f172a;margin:0;padding:12px;font-size:13px}
  .wrap{max-width:860px;margin:0 auto}
  .card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px;margin-bottom:12px}
  h1{font-size:17px;margin:0 0 6px}
  h2{font-size:14px;margin:0 0 10px;border-bottom:1px solid #e2e8f0;padding-bottom:6px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px}
  .box{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px}
  .k{font-size:11px;color:#475569}
  .v{font-size:14px;font-weight:bold;margin-top:2px;font-family:monospace,'Vazirmatn','Vazir',Tahoma}
  .log{background:#0f172a;color:#a7f3d0;font-family:monospace;font-size:11px;line-height:1.65;padding:10px;border-radius:8px;max-height:240px;overflow-y:auto;direction:ltr;text-align:left;white-space:pre-wrap;word-break:break-word}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
  @media(max-width:600px){.row{grid-template-columns:1fr}}
  label{display:block;font-size:11px;font-weight:bold;margin-bottom:3px}
  input,select{width:100%;padding:7px 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;font-size:12px}
  .btn{border:none;border-radius:8px;padding:8px 12px;font-family:'Vazirmatn','Vazir',Tahoma,sans-serif;font-weight:bold;font-size:12px;cursor:pointer;margin-left:6px;margin-top:6px}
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
    <h1>کنسول فنی و داشبورد محلی ESP32 (<span dir="ltr">/tech · v9.13</span>)</h1>
    <div id="hdr-sub" style="font-size:12px;color:#475569">در حال دریافت اطلاعات لحظه‌ای از برد...</div>
    <div style="margin-top:8px">
      <button class="btn b-sec" type="button" onclick="act('tcpTest')">تست اتصال TCP سرور (پورت ۱۸۸۳)</button>
      <button class="btn b-ok" type="button" onclick="act('mqttRetry')">تلاش مجدد اتصال MQTT</button>
      <button class="btn b-warn" type="button" onclick="act('scanMiners')">اسکن ماینرهای شبکه محلی</button>
      <a class="btn b-dark" href="#ota-card" style="text-decoration:none;display:inline-block">آپدیت بی‌سیم (.bin) ↓</a>
    </div>
    <div id="diag-msg" class="msg"></div>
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
        <div><label>کد یکتای باکس (Device ID — خالی یا AUTO = شناسه یکتای چیپ)</label><input id="devId" dir="ltr" placeholder="AUTO" /></div>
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
    <h2>۵. تنظیمات حفاظت ولتاژ، دما و رفتار پس از برق (مدیریت محلی بدون نیاز به سرور)</h2>
    <form onsubmit="saveTechProt(event)">
      <div class="row">
        <div><label>حفاظت ولتاژ</label><select id="vProt"><option value="1">فعال</option><option value="0">غیرفعال</option></select></div>
        <div><label>حفاظت دما</label><select id="tProt"><option value="1">فعال</option><option value="0">غیرفعال</option></select></div>
      </div>
      <div class="row">
        <div><label>حداقل ولتاژ (V)</label><input id="vMin" type="number" step="0.5" dir="ltr" /></div>
        <div><label>حداکثر ولتاژ (V)</label><input id="vMax" type="number" step="0.5" dir="ltr" /></div>
      </div>
      <div class="row">
        <div><label>زمان پایداری بازگشت ولتاژ (ثانیه)</label><input id="vRest" type="number" dir="ltr" /></div>
        <div><label>سقف قطع دما (°C)</label><input id="tLim" type="number" step="0.5" dir="ltr" /></div>
      </div>
      <div class="row">
        <div><label>آفست کالیبراسیون دما (°C)</label><input id="tOff" type="number" step="0.1" dir="ltr" /></div>
        <div><label>وضعیت پس از وصل برق</label><select id="pMode"><option value="0">خاموش بماند</option><option value="1">روشن شود</option><option value="2">حافظه‌دار (آخرین وضعیت)</option></select></div>
      </div>
      <div class="row">
        <div><label>تاخیر استارتاپ (ثانیه)</label><input id="pDelay" type="number" dir="ltr" /></div>
        <div><label>قطع خودکار هنگام قطعی سرور (۰ = غیرفعال)</label><input id="offCut" type="number" dir="ltr" /></div>
      </div>
      <button class="btn b-ok" type="submit">ذخیره تنظیمات حفاظت و همگام‌سازی</button>
      <div id="tp-msg" class="msg"></div>
    </form>
  </div>

  <div class="card">
    <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:10px">
      <h2 style="margin:0;border:none;padding:0">۶. مانیتور ماینرهای شبکه محلی (LAN)</h2>
      <button class="btn b-sec" type="button" style="margin:0" onclick="act('scanMiners')">اسکن مجدد شبکه</button>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;margin-bottom:8px">
      <div style="flex:1;min-width:200px"><label>IP دستی ماینرها / سابنت اضافی (مثلاً 192.168.0.x,192.168.1.105)</label><input id="minTargets" dir="ltr" placeholder="خالی = فقط سابنت مودم" /></div>
      <button class="btn b-ok" type="button" style="margin:0" onclick="saveMinerTargets()">ذخیره و اسکن</button>
    </div>
    <div id="miners-scan-meta" style="font-size:11px;color:#334155;margin-bottom:6px"></div>
    <div id="miners-box" style="overflow-x:auto;font-size:12px;color:#475569">در حال دریافت لیست ماینرها...</div>
  </div>

  <div class="card" id="ota-card" style="border:2px solid #93c5fd;background:#eff6ff;">
    <h2>۷. آپدیت بی‌سیم فریمور بدون کابل USB (Wireless OTA · نسخه فعلی <span dir="ltr">v9.13</span>)</h2>
    <p style="font-size:12px;color:#1e3a8a;margin:0 0 8px;line-height:1.7">
      <strong>فایل صحیح:</strong> فقط <code>&lt;نام-اسکچ&gt;.ino.bin</code> (با پارتیشن <code dir="ltr">Minimal SPIFFS 1.9MB</code>). <b>هرگز</b> فایل‌های <code>merged.bin</code> (4096KB)، <code>bootloader.bin</code> یا <code>partitions.bin</code> را انتخاب نکنید!<br/>
      فضای آزاد پارتیشن OTA: <b id="ota-free" dir="ltr">-</b> KB
    </p>
    <form onsubmit="uploadOta(event)">
      <input type="file" id="ota-file" accept=".bin" required style="margin-bottom:8px;background:#fff" />
      <button class="btn b-dark" type="submit" id="ota-btn">شروع آپدیت بی‌سیم (.ino.bin)</button>
      <div class="pbar" id="ota-pbar"><div class="pfill" id="ota-pfill"></div></div>
      <div id="ota-msg" class="msg"></div>
    </form>
  </div>

  <div class="card" id="ble-rf-card" style="border:1px solid #cbd5e1;background:#f8fafc;">
    <h2>۸. کنترل با بلوتوث گوشی (BLE) و ریموت رادیویی ۴۳۳MHz</h2>
    <div id="ble-rf-status" style="font-size:12px;color:#334155;line-height:1.8;margin-bottom:8px">در حال بررسی وضعیت بلوتوث و ریموت...</div>
    <div id="rf-actions" style="display:none;flex-wrap:wrap;gap:6px">
      <button class="btn b-ok" type="button" onclick="act('rfLearnOn')">یادگیری دکمه روشن ریموت (۲۵ث)</button>
      <button class="btn b-off" type="button" onclick="act('rfLearnOff')">یادگیری دکمه خاموش ریموت (۲۵ث)</button>
      <button class="btn b-sec" type="button" onclick="act('rfCancel')">لغو یادگیری</button>
      <button class="btn b-warn" type="button" onclick="act('rfClear')">پاک کردن همه ریموت‌ها</button>
    </div>
    <div id="rf-msg" class="msg"></div>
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
      'نسخه: <b dir="ltr">v' + esc(d.fwVer || '9.13') + '</b> | شناسه چیپ: <code dir="ltr">' + esc(d.hwId || '-') + '</code> | آپ‌تایم: <b>' + esc(d.uptimeSec) + 's</b> | وای‌فای: <b>' + (d.wifiConnected ? (esc(d.staSsid || '') + ' (' + esc(d.rssi || 0) + 'dBm · CH' + esc(d.wifiCh || 0) + ' · ' + lanTech + ')') : 'در حال تلاش بین مودم‌ها') + '</b> | مDNS: <code dir="ltr">http://' + esc(d.mdnsHost || ((d.cfg && d.cfg.devId ? d.cfg.devId : 'silentsho') + '.local')) + '/tech</code> | MQTT: ' + mqttTxt + ' | قطعی‌ها: <b>' + esc(d.mqttDrops || 0) + '</b><br/><span style="color:#334155">وضعیت اتصال سرور: <b dir="ltr">' + esc(d.mqttDiag || '-') + '</b> | Gateway: <code dir="ltr">' + esc(d.gw || '-') + '</code> | Mask: <code dir="ltr">' + esc(d.mask || '-') + '</code> | DNS: <code dir="ltr">' + esc(d.dns || '-') + '</code></span>';
    const otaFreeEl = document.getElementById('ota-free');
    if (otaFreeEl && d.otaFreeKB) otaFreeEl.textContent = String(d.otaFreeKB);
    const brEl = document.getElementById('ble-rf-status');
    const rfBtns = document.getElementById('rf-actions');
    if (brEl) {
      const bleTxt = d.bleEnabled ? ('<b style="color:#15803d">فعال ✅</b> · نام: <code dir="ltr">' + esc(d.bleName || '-') + '</code> (اپ nRF Connect / Serial Bluetooth Terminal)') : '<span style="color:#64748b">غیرفعال در این بیلد</span>';
      const rfTxt = d.rfEnabled ? ('<b style="color:#15803d">فعال ✅</b> · پایه: <code dir="ltr">GPIO' + esc(d.rfPin || 27) + '</code> · روشن: <b>' + esc(d.rfOnCnt || 0) + '/4</b> · خاموش: <b>' + esc(d.rfOffCnt || 0) + '/4</b>' + (d.rfLastCode ? (' · آخرین کد: <code dir="ltr">0x' + Number(d.rfLastCode).toString(16).toUpperCase() + '</code>') : '') + (d.rfLearn === 1 ? ' · <b style="color:#15803d">منتظر فشار دکمه روشن...</b>' : (d.rfLearn === 2 ? ' · <b style="color:#dc2626">منتظر فشار دکمه خاموش...</b>' : ''))) : '<span style="color:#64748b">غیرفعال در این بیلد</span>';
      brEl.innerHTML = 'بلوتوث (BLE): ' + bleTxt + '<br/>ریموت ۴۳۳MHz: ' + rfTxt;
      if (rfBtns) rfBtns.style.display = d.rfEnabled ? 'flex' : 'none';
    }
    document.getElementById('hw-grid').innerHTML =
      '<div class="box"><div class="k">فاز ۱ (G34)</div><div class="v">' + esc(d.v1) + ' V</div><div class="k">ADC: ' + esc(d.mv1) + ' mV | AC: ' + esc(d.rms1) + ' mV</div></div>' +
      '<div class="box"><div class="k">فاز ۲ (G35)</div><div class="v">' + esc(d.v2) + ' V</div><div class="k">ADC: ' + esc(d.mv2) + ' mV | AC: ' + esc(d.rms2) + ' mV</div></div>' +
      '<div class="box"><div class="k">فاز ۳ (G32)</div><div class="v">' + esc(d.v3) + ' V</div><div class="k">ADC: ' + esc(d.mv3) + ' mV | AC: ' + esc(d.rms3) + ' mV</div></div>' +
      '<div class="box"><div class="k">سنسور دما DS18B20 (G4)</div><div class="v">' + (d.sensorOk ? (esc(d.temp) + ' °C') : 'پیدا نشد!') + '</div><div class="k">' + (d.sensorOk ? 'سالم' : 'در تست بردبرد اشکالی ندارد') + '</div></div>' +
      '<div class="box"><div class="k">رله (G23 · حالت ' + esc(d.relayLogicMode) + ')</div><div class="v">' + (d.relay ? 'روشن ⚡' : 'خاموش ⛔') + '</div><div class="k">G23_read: <b>' + esc(d.g23 ?? '-') + '</b> | ' + (d.benchTestRemSec ? ('تست ۶۰ث: ' + esc(d.benchTestRemSec) + 's') : (d.voltLock ? (esc(d.voltReason) + ' — تست ۶۰ثانیه را بزنید') : (d.thermalLock ? 'قفل دما' : 'بدون قفل'))) + (d.cmdNote ? (' | ' + esc(d.cmdNote)) : '') + '</div></div>' +
      '<div class="box"><div class="k">حافظه آزاد / ماینرها</div><div class="v">' + Math.round((d.freeHeap || 0) / 1024) + ' KB</div><div class="k">ماینر: ' + esc(d.miners) + ' · ریست: ' + esc(d.resetReason || '-') + '</div></div>';
    const sm = document.getElementById('miners-scan-meta');
    if (sm) {
      sm.innerHTML = d.scanRunning
        ? ('در حال اسکن سریع موازی شبکه... <b>' + esc(d.scanPct || 0) + '%</b>')
        : (d.scanSub ? ('آخرین اسکن: <code dir="ltr">' + esc(d.scanSub) + '</code> (' + esc(d.scanTargets || 0) + ' آدرس) · میزبان باز: <b>' + esc(d.scanHits || 0) + '</b> · شناسایی: <b>' + esc(d.miners || 0) + '</b> · <span dir="ltr">' + esc(d.scanMs || 0) + 'ms</span>' + (d.scanOpenIps ? (' · IPهای بدون پاسخ کامل: <code dir="ltr">' + esc(d.scanOpenIps) + '</code>') : '') + (d.scanPostCode ? (' · POST: <code dir="ltr">HTTP ' + esc(d.scanPostCode) + '</code>') : '')) : 'هنوز اسکنی انجام نشده است.');
    }
    renderMiners(d.minersList || []);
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
      const mtEl = document.getElementById('minTargets');
      if (mtEl) mtEl.value = d.cfg.minTargets || '';
      if (d.prot) {
        document.getElementById('vProt').value = d.prot.vProt ? '1' : '0';
        document.getElementById('tProt').value = d.prot.tProt ? '1' : '0';
        document.getElementById('vMin').value = String(d.prot.vMin ?? 185);
        document.getElementById('vMax').value = String(d.prot.vMax ?? 250);
        document.getElementById('vRest').value = String(d.prot.vRest ?? 15);
        document.getElementById('tLim').value = String(d.prot.tLim ?? 70);
        document.getElementById('tOff').value = String(d.prot.tOff ?? 0);
        document.getElementById('pMode').value = String(d.prot.pwrMode ?? 0);
        document.getElementById('pDelay').value = String(d.prot.pwrDelay ?? 5);
        document.getElementById('offCut').value = String(d.prot.offCut ?? 0);
      }
    }
  } catch (e) {}
}
async function saveMinerTargets() {
  const mt = (document.getElementById('minTargets') || {}).value || '';
  await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minerTargets: mt.trim() }) });
  showMsg('diag-msg', true, 'لیست IP/سابنت ذخیره شد و اسکن فوری آغاز گردید ✅');
  setTimeout(refreshState, 500);
}
function renderMiners(list) {
  const el = document.getElementById('miners-box');
  if (!el) return;
  if (!Array.isArray(list) || !list.length) {
    el.innerHTML = 'ماینری هنوز در شبکه محلی شناسایی نشده است (دکمه «اسکن مجدد شبکه» را بزنید یا IP دستی ماینرها را بالا وارد کنید).';
    return;
  }
  el.innerHTML = '<table style="width:100%;border-collapse:collapse;font-size:12px" dir="ltr"><thead><tr style="background:#f8fafc;text-align:left"><th style="padding:6px;border-bottom:1px solid #cbd5e1">IP</th><th style="padding:6px;border-bottom:1px solid #cbd5e1">Model</th><th style="padding:6px;border-bottom:1px solid #cbd5e1">TH/s</th><th style="padding:6px;border-bottom:1px solid #cbd5e1">Temp</th><th style="padding:6px;border-bottom:1px solid #cbd5e1">Fan</th><th style="padding:6px;border-bottom:1px solid #cbd5e1">Watt</th></tr></thead><tbody>' +
    list.map(m => '<tr><td style="padding:5px;border-bottom:1px solid #e2e8f0">' + esc(m.ip) + '</td><td style="padding:5px;border-bottom:1px solid #e2e8f0">' + esc((m.brand || '') + ' ' + (m.model || '')) + '</td><td style="padding:5px;border-bottom:1px solid #e2e8f0">' + esc(m.th) + '</td><td style="padding:5px;border-bottom:1px solid #e2e8f0">' + esc(m.temp) + 'C</td><td style="padding:5px;border-bottom:1px solid #e2e8f0">' + esc(m.fan) + '</td><td style="padding:5px;border-bottom:1px solid #e2e8f0">' + esc(m.watt) + 'W</td></tr>').join('') +
    '</tbody></table>';
}
async function act(type) {
  const r = await fetch('/api/action?cmd=' + encodeURIComponent(type), { method: 'POST' });
  try {
    const j = await r.json();
    if (type === 'tcpTest') {
      showMsg('diag-msg', Boolean(j && j.tcpOpen), j && j.tcpOpen ? 'پورت TCP سرور باز و در دسترس است ✅ (اگر MQTT وصل نمی‌شود رمز creds.json را بررسی کنید)' : 'پورت TCP سرور مسدود یا خارج از دسترس است! اینترنت مودم، فایروال یا روشن بودن mosquitto را بررسی کنید.');
    } else if (type === 'mqttRetry') {
      showMsg('diag-msg', Boolean(j && j.mqttConnected), j && j.mqttConnected ? 'اتصال MQTT برقرار شد ✅' : ('هنوز وصل نشد — ' + (j && j.diag ? j.diag : 'لاگ زنده را ببینید')));
    } else if (type === 'scanMiners') {
      showMsg('diag-msg', true, 'اسکن ماینرهای شبکه محلی آغاز شد (۱۰ تا ۳۰ ثانیه صبر کنید)...');
    } else if (j && j.ok === false && j.error === 'voltLock') {
      showMsg('act-msg', false, 'قفل ولتاژ فعال است (' + (j.reason || '') + '). برای تست بدون برق ۲۲۰ ولت دکمه نارنجی «تست ۶۰ ثانیه‌ای رله» را بزنید.');
    } else if (type === 'relayTest') {
      showMsg('act-msg', true, 'رله به مدت ۶۰ ثانیه در حالت تست فعال شد.');
    } else if (type === 'rfLearnOn' || type === 'rfLearnOff' || type === 'rfCancel' || type === 'rfClear') {
      showMsg('rf-msg', Boolean(j && j.ok), type === 'rfLearnOn' ? 'دکمه «روشن» ریموت ۴۳۳MHz را تا ۲۵ ثانیه فشار دهید...' : (type === 'rfLearnOff' ? 'دکمه «خاموش» ریموت ۴۳۳MHz را تا ۲۵ ثانیه فشار دهید...' : (type === 'rfClear' ? 'همه کدهای ریموت پاک شدند.' : 'حالت یادگیری لغو شد.')));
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
async function saveTechProt(e) {
  e.preventDefault();
  await fetch('/api/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      voltProtEnabled: document.getElementById('vProt').value === '1',
      tempProtEnabled: document.getElementById('tProt').value === '1',
      voltMin: Number(document.getElementById('vMin').value || 185),
      voltMax: Number(document.getElementById('vMax').value || 250),
      voltRestoreSec: Number(document.getElementById('vRest').value || 15),
      tempLimit: Number(document.getElementById('tLim').value || 70),
      tempOffset: Number(document.getElementById('tOff').value || 0),
      powerMode: Number(document.getElementById('pMode').value || 0),
      powerOnDelaySec: Number(document.getElementById('pDelay').value || 5),
      offlineCutSec: Number(document.getElementById('offCut').value || 0)
    })
  });
  showMsg('tp-msg', true, 'تنظیمات حفاظت ذخیره و در صورت اتصال با سرور همگام شد ✅');
  setTimeout(refreshState, 800);
}
function uploadOta(e) {
  e.preventDefault();
  const fi = document.getElementById('ota-file');
  if (!fi.files || !fi.files[0]) return;
  const f = fi.files[0];
  const lowName = String(f.name || '').toLowerCase();
  if (/merged|bootloader|partitions|boot_app0|_flashed/.test(lowName)) {
    showMsg('ota-msg', false, 'فایل اشتباه! فقط فایل <نام-اسکچ>.ino.bin را انتخاب کنید (نه merged.bin یا bootloader یا partitions).');
    return;
  }
  if (f.size < 100000 || f.size > 2000000) {
    showMsg('ota-msg', false, 'حجم فایل نامعتبر است (' + Math.round(f.size / 1024) + 'KB). فایل .ino.bin باید بین 100KB تا 1950KB باشد.');
    return;
  }
  const freeKb = lastStateObj && lastStateObj.otaFreeKB ? Number(lastStateObj.otaFreeKB) : 0;
  if (freeKb > 0 && Math.ceil(f.size / 1024) > freeKb) {
    showMsg('ota-msg', false, 'فضای پارتیشن OTA کافی نیست (' + Math.ceil(f.size / 1024) + 'KB > ' + freeKb + 'KB). در Arduino گزینه Minimal SPIFFS 1.9MB APP with OTA را بزنید.');
    return;
  }
  const pbar = document.getElementById('ota-pbar');
  const pfill = document.getElementById('ota-pfill');
  const btn = document.getElementById('ota-btn');
  pbar.style.display = 'block';
  pfill.style.width = '0%';
  btn.disabled = true;
  showMsg('ota-msg', true, 'در حال ارسال فایل ' + f.name + ' (' + Math.round(f.size / 1024) + 'KB)...');
  const fd = new FormData();
  fd.append('firmware', f);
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
    let errTxt = 'خطا در آپدیت فریمور!';
    try { const j = JSON.parse(xhr.responseText || '{}'); if (j.error) errTxt = j.error; } catch (ex) {}
    if (xhr.status === 200 && xhr.responseText.indexOf('"ok":true') >= 0) {
      pfill.style.width = '100%';
      showMsg('ota-msg', true, 'آپدیت موفق! برد در حال ریستارت است، ۷ ثانیه صبر کنید...');
      setTimeout(() => { location.reload(); }, 7000);
    } else {
      showMsg('ota-msg', false, errTxt);
    }
  };
  xhr.onerror = function() {
    btn.disabled = false;
    showMsg('ota-msg', false, 'ارتباط با برد قطع شد (در صورت موفقیت پس از ریستارت صفحه را رفرش کنید).');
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
    doc["otaHold"] = isOtaHoldActive();
    doc["otaHoldRem"] = getOtaHoldRemSec();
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
    doc["fwVer"] = FW_VERSION_STR;
    doc["protoVer"] = PROTO_VER;
    doc["otaHold"] = isOtaHoldActive();
    doc["otaHoldRem"] = getOtaHoldRemSec();
    doc["hwId"] = getHardwareChipSuffix();
    doc["devAuto"] = !devIdCustom;
    doc["otaFreeKB"] = (int)(ESP.getFreeSketchSpace() / 1024UL);
    doc["mqttConnected"] = mqtt.connected();
    doc["mqttRc"] = lastMqttStateCode;
    doc["mqttDrops"] = mqttDropCount;
    doc["mqttFails"] = mqttFailStreak;
    doc["mqttDiag"] = mqttDiagText;
    doc["rssi"] = (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
    doc["wifiCh"] = (WiFi.status() == WL_CONNECTED) ? WiFi.channel() : 0;
    doc["gw"] = WiFi.gatewayIP().toString();
    doc["dns"] = WiFi.dnsIP().toString();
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
    doc["sc1"] = round(zmptScale[0] * 1000.0f) / 1000.0f;
    doc["sc2"] = round(zmptScale[1] * 1000.0f) / 1000.0f;
    doc["sc3"] = round(zmptScale[2] * 1000.0f) / 1000.0f;
    doc["temp"] = sensorValid ? (round(currentTemp * 10.0f) / 10.0f) : -127.0f;
    doc["sensorOk"] = sensorValid;
    doc["relay"] = relayState;
    doc["relayLogicMode"] = relayLogicMode;
    doc["g23"] = readRelayPinLevel();
    doc["benchTestRemSec"] = getBenchTestRemSec();
    doc["thermalLock"] = thermalLockout;
    doc["voltLock"] = voltLockout;
    doc["voltReason"] = voltLockReason;
    doc["voltStableRem"] = voltStableRemSec;
    doc["miners"] = (int)discoveredMinersCount;
    doc["scanSub"] = lastScanSubnet;
    doc["scanHits"] = lastScanHits;
    doc["scanMs"] = lastScanMs;
    doc["scanRunning"] = (bool)scanRunningNow;
    doc["scanPct"] = (int)scanProgressPct;
    doc["scanTargets"] = lastScanTargets;
    doc["scanOpenIps"] = lastScanOpenIps;
    doc["scanPostCode"] = lastPostMinersCode;
    doc["scanErr"] = lastScanErr;
    doc["mask"] = WiFi.subnetMask().toString();
    doc["bleEnabled"] = (ENABLE_BLE_CONTROL == 1);
#if ENABLE_BLE_CONTROL
    String bleNameTech = "SilentSho-BLE-" + getHardwareChipSuffix();
    bleNameTech.toUpperCase();
    doc["bleName"] = bleNameTech;
#endif
    doc["rfEnabled"] = (ENABLE_RF_REMOTE == 1);
    doc["rfPin"] = RF_RX_PIN;
#if ENABLE_RF_REMOTE
    doc["rfLastCode"] = rfLastCode;
    doc["rfOnCnt"] = rfOnCount;
    doc["rfOffCnt"] = rfOffCount;
    doc["rfLearn"] = rfLearnMode;
#endif
    appendWifiProfilesToDoc(doc);

    JsonObject p = doc["prot"].to<JsonObject>();
    p["tProt"] = tempProtEnabled;
    p["tLim"] = round((tempLimitDeci / 10.0f) * 10.0f) / 10.0f;
    p["tOff"] = round((tempOffsetDeci / 10.0f) * 10.0f) / 10.0f;
    p["tStrk"] = overheatStrikesLimit;
    p["vProt"] = voltProtEnabled;
    p["vMin"] = voltMinLimit;
    p["vMax"] = voltMaxLimit;
    p["vRest"] = voltRestoreSec;
    p["pwrMode"] = powerMode;
    p["pwrDelay"] = powerOnDelaySec;
    p["offCut"] = offlineCutSec;

    JsonArray mArr = doc["minersList"].to<JsonArray>();
    if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(100))) {
      for (size_t i = 0; i < discoveredMiners.size() && i < 16; i++) {
        const auto& m = discoveredMiners[i];
        JsonObject o = mArr.add<JsonObject>();
        o["ip"] = m.ip;
        o["brand"] = m.brand;
        o["model"] = m.model;
        o["th"] = round(m.hashrateTH * 10.0f) / 10.0f;
        o["temp"] = round(m.tempMax * 10.0f) / 10.0f;
        o["fan"] = m.fanRpmMax;
        o["watt"] = round(m.psuPowerW);
      }
      xSemaphoreGive(stateMutex);
    }

    JsonObject c = doc["cfg"].to<JsonObject>();
    c["wSsid"] = cfgWifiSsid;
    c["wPass"] = cfgWifiPass;
    c["apSsid"] = cfgApSsid;
    c["apPass"] = cfgApPass;
    c["devId"] = cfgDeviceId;
    c["devAuto"] = !devIdCustom;
    c["phaseCount"] = phaseCount;
    c["relayLogicMode"] = relayLogicMode;
    c["minTargets"] = cfgMinerTargets;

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
      clearOtaRelayHold("manual_off_tech");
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
    } else if (cmd == "tcpTest") {
      bool open = probeServerTcp();
      webServer.send(200, "application/json", String("{\\"ok\\":true,\\"tcpOpen\\":") + (open ? "true" : "false") + "}");
      return;
    } else if (cmd == "mqttRetry") {
      mqttFailStreak = 0;
      lastMqttReconnectMs = 0;
      ensureMqttConnected();
      JsonDocument rdoc;
      rdoc["ok"] = true;
      rdoc["mqttConnected"] = mqtt.connected();
      rdoc["rc"] = lastMqttStateCode;
      rdoc["diag"] = mqttDiagText;
      String rout;
      serializeJson(rdoc, rout);
      webServer.send(200, "application/json", rout);
      return;
    } else if (cmd == "scanMiners") {
      scanRequestedNow = true;
      addLog("Manual LAN Miner Scan requested from /tech");
    } else if (cmd == "rfLearnOn") {
#if ENABLE_RF_REMOTE
      rfLearnMode = 1;
      rfLearnUntilMs = millis() + 25000UL;
      addLog("RF 433MHz Learn ON started (25s)");
#else
      webServer.send(200, "application/json", "{\\"ok\\":false,\\"error\\":\\"rfDisabled\\"}");
      return;
#endif
    } else if (cmd == "rfLearnOff") {
#if ENABLE_RF_REMOTE
      rfLearnMode = 2;
      rfLearnUntilMs = millis() + 25000UL;
      addLog("RF 433MHz Learn OFF started (25s)");
#else
      webServer.send(200, "application/json", "{\\"ok\\":false,\\"error\\":\\"rfDisabled\\"}");
      return;
#endif
    } else if (cmd == "rfCancel") {
#if ENABLE_RF_REMOTE
      rfLearnMode = 0;
      rfLearnUntilMs = 0;
      addLog("RF 433MHz Learn cancelled");
#endif
    } else if (cmd == "rfClear") {
#if ENABLE_RF_REMOTE
      rfOnCount = 0;
      rfOffCount = 0;
      for (uint8_t i = 0; i < 4; i++) { rfOnCodes[i] = 0; rfOffCodes[i] = 0; }
      rfLearnMode = 0;
      rfLearnUntilMs = 0;
      saveSettings();
      addLog("RF 433MHz All Paired Codes Cleared");
#endif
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
      if (apS.length() == 0 || apS.equalsIgnoreCase("AUTO")) {
        String autoAp = buildAutoApSsid();
        if (strcmp(cfgApSsid, autoAp.c_str()) != 0 || apSsidCustom) {
          strlcpy(cfgApSsid, autoAp.c_str(), sizeof(cfgApSsid));
          apSsidCustom = false;
          apChanged = true;
        }
      } else if (strcmp(cfgApSsid, apS.c_str()) != 0 || !apSsidCustom) {
        strlcpy(cfgApSsid, apS.c_str(), sizeof(cfgApSsid));
        apSsidCustom = true;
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
      if (di.length() == 0 || di.equalsIgnoreCase("AUTO")) {
        String autoId = buildAutoDeviceId();
        if (strcmp(cfgDeviceId, autoId.c_str()) != 0 || devIdCustom) {
          strlcpy(cfgDeviceId, autoId.c_str(), sizeof(cfgDeviceId));
          devIdCustom = false;
          devChanged = true;
        }
      } else {
        String cleanDi = sanitizeDevIdStr(di);
        if (cleanDi.length() > 0 && !cleanDi.equalsIgnoreCase("admin") &&
            (strcmp(cfgDeviceId, cleanDi.c_str()) != 0 || !devIdCustom)) {
          strlcpy(cfgDeviceId, cleanDi.c_str(), sizeof(cfgDeviceId));
          devIdCustom = true;
          devChanged = true;
        }
      }
    }
    if (doc["phaseCount"].is<int>()) phaseCount = (uint8_t)constrain((int)doc["phaseCount"], 1, 3);
    if (doc["relayLogicMode"].is<int>()) {
      relayLogicMode = (uint8_t)constrain((int)doc["relayLogicMode"], 0, 2);
      applyRelayPin(relayState);
      addLog("Relay Logic Mode set to: " + String(relayLogicMode));
    }
    if (doc["powerMode"].is<int>()) powerMode = (uint8_t)constrain((int)doc["powerMode"], 0, 2);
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
    if (doc["minerTargets"].is<const char*>()) {
      String mt = doc["minerTargets"].as<String>();
      mt.trim();
      strlcpy(cfgMinerTargets, mt.c_str(), sizeof(cfgMinerTargets));
      scanRequestedNow = true;
      addLog("Miner targets updated from /tech: " + (mt.length() ? mt : String("(auto)")));
    }
    if (doc["calReset"].is<bool>() && doc["calReset"].as<bool>()) {
      zmptScale[0] = ${defaultZmptScale};
      zmptScale[1] = ${defaultZmptScale};
      zmptScale[2] = ${defaultZmptScale};
      lastCmdNote = "Cal Reset to default";
      addLog(lastCmdNote);
    }
    if (doc["calTargetV"].is<float>() || doc["calTargetV"].is<int>()) {
      int cp = doc["calPhase"] | 0;
      float tv = doc["calTargetV"].as<float>();
      String calNote;
      applyVoltageCalibration(cp, tv, calNote);
      lastCmdNote = calNote;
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
      tunnelForceReconnect = true;
      addLog("Device ID Updated -> Refreshing mDNS, MQTT & Tunnel");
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

  // مسیر آپدیت بی‌سیم (OTA) از مرورگر محلی /tech
  webServer.on("/update", HTTP_POST, []() {
    bool ok = otaBeginOk && !Update.hasError() && lastOtaError.length() == 0;
    otaInProgress = false;
    if (ok) {
      webServer.send(200, "application/json", "{\\"ok\\":true}");
      delay(500);
      ESP.restart();
    } else {
      String msg = lastOtaError.length() > 0 ? lastOtaError : String(Update.errorString());
      JsonDocument edoc;
      edoc["ok"] = false;
      edoc["error"] = msg;
      String eout;
      serializeJson(edoc, eout);
      webServer.send(500, "application/json", eout);
    }
  }, []() {
    HTTPUpload& upload = webServer.upload();
    if (upload.status == UPLOAD_FILE_START) {
      otaInProgress = true;
      otaBeginOk = false;
      lastOtaError = "";
      if (relayState && !thermalLockout) {
        armOtaRelayHold(OTA_RELAY_HOLD_SEC);
      }
      String fnLow = upload.filename;
      fnLow.toLowerCase();
      addLog("Wireless OTA Started: " + upload.filename + " (freeSketch=" + String(ESP.getFreeSketchSpace()) + "B)");
      if (fnLow.indexOf("merged") >= 0 || fnLow.indexOf("bootloader") >= 0 || fnLow.indexOf("partitions") >= 0 || fnLow.indexOf("boot_app0") >= 0 || fnLow.indexOf("_flashed") >= 0) {
        lastOtaError = "فایل اشتباه است! فقط <نام>.ino.bin را آپلود کنید (نه merged/bootloader/partitions).";
      } else if (!Update.begin(UPDATE_SIZE_UNKNOWN)) {
        lastOtaError = String("خطای شروع فلش: ") + Update.errorString();
      } else {
        otaBeginOk = true;
      }
    } else if (upload.status == UPLOAD_FILE_WRITE && otaBeginOk && lastOtaError.length() == 0) {
      if (Update.write(upload.buf, upload.currentSize) != upload.currentSize) {
        lastOtaError = String("خطای نوشتن فلش: ") + Update.errorString();
        Update.abort();
        otaBeginOk = false;
      }
    } else if (upload.status == UPLOAD_FILE_END) {
      if (otaBeginOk && lastOtaError.length() == 0) {
        if (upload.totalSize < 100000) {
          lastOtaError = "حجم فایل کمتر از 100KB و نامعتبر است.";
          Update.abort();
          otaBeginOk = false;
        } else if (Update.end(true)) {
          addLog("Wireless OTA Success! Size=" + String(upload.totalSize));
        } else {
          lastOtaError = String("خطای پایان آپدیت: ") + Update.errorString();
          otaBeginOk = false;
          addLog("Wireless OTA Failed: " + lastOtaError);
        }
      }
      if (!otaBeginOk) {
        clearOtaRelayHold("local_ota_fail");
        otaInProgress = false;
      }
    }
  });

  webServer.begin();
  addLog("Local Web Ready -> Customer: http://192.168.4.1 | Tech: http://192.168.4.1/tech");
}

bool isResetButtonPressed() {
  return (digitalRead(BTN_BOOT_PIN) == LOW) || (digitalRead(BTN_PORTAL_PIN) == LOW);
}

// ================= کنترل بلوتوث گوشی (BLE GATT · Nordic UART Service) =================
#if ENABLE_BLE_CONTROL
#define BLE_NUS_SERVICE_UUID "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_NUS_RX_UUID      "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_NUS_TX_UUID      "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"

#if USE_NIMBLE_STACK
NimBLEServer* g_bleServer = NULL;
NimBLECharacteristic* g_bleTxChar = NULL;
#else
BLEServer* g_bleServer = NULL;
BLECharacteristic* g_bleTxChar = NULL;
#endif
volatile bool g_bleConnected = false;
bool g_blePrevConnected = false;
portMUX_TYPE g_bleMux = portMUX_INITIALIZER_UNLOCKED;
char g_bleRxBuf[160] = {0};
volatile bool g_bleCmdPending = false;

static void bleSendLine(const String& msg) {
  if (!g_bleConnected || !g_bleTxChar) return;
  String out = msg + "\\n";
  size_t len = out.length();
  size_t pos = 0;
  while (pos < len) {
    size_t chunk = (len - pos > 100) ? 100 : (len - pos);
    g_bleTxChar->setValue((uint8_t*)(out.c_str() + pos), chunk);
    g_bleTxChar->notify();
    pos += chunk;
    if (pos < len) delay(15);
  }
}

static bool blePinMatches(const String& supplied) {
  size_t elen = strlen(cfgBlePin);
  if (supplied.length() != elen || elen == 0) return false;
  uint8_t diff = 0;
  for (size_t i = 0; i < elen; i++) {
    diff |= (uint8_t)(supplied[i] ^ cfgBlePin[i]);
  }
  return diff == 0;
}

#if USE_NIMBLE_STACK
class SsBleServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* pServer, NimBLEConnInfo& connInfo) override { g_bleConnected = true; }
  void onDisconnect(NimBLEServer* pServer, NimBLEConnInfo& connInfo, int reason) override { g_bleConnected = false; }
};

class SsBleRxCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* pCharacteristic, NimBLEConnInfo& connInfo) override {
    String val = String(pCharacteristic->getValue().c_str());
    val.trim();
    if (val.length() == 0) return;
    portENTER_CRITICAL(&g_bleMux);
    strlcpy(g_bleRxBuf, val.c_str(), sizeof(g_bleRxBuf));
    g_bleCmdPending = true;
    portEXIT_CRITICAL(&g_bleMux);
  }
};

void setupBleControl() {
  String bleName = "SilentSho-BLE-" + getHardwareChipSuffix();
  bleName.toUpperCase();
  NimBLEDevice::init(bleName.c_str());
  g_bleServer = NimBLEDevice::createServer();
  g_bleServer->setCallbacks(new SsBleServerCallbacks());
  NimBLEService* pService = g_bleServer->createService(BLE_NUS_SERVICE_UUID);
  g_bleTxChar = pService->createCharacteristic(BLE_NUS_TX_UUID, NIMBLE_PROPERTY::NOTIFY);
  NimBLECharacteristic* pRxChar = pService->createCharacteristic(
    BLE_NUS_RX_UUID,
    NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR
  );
  pRxChar->setCallbacks(new SsBleRxCallbacks());
  pService->start();
  NimBLEAdvertising* pAdv = NimBLEDevice::getAdvertising();
  NimBLEAdvertisementData advData;
  advData.setFlags(BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP);
  advData.setCompleteServices(NimBLEUUID(BLE_NUS_SERVICE_UUID));
  NimBLEAdvertisementData scanResp;
  scanResp.setName(bleName.c_str());
  pAdv->setAdvertisementData(advData);
  pAdv->setScanResponseData(scanResp);
  pAdv->setMinInterval(0x20);
  pAdv->setMaxInterval(0x40);
  bool advOk = pAdv->start();
  addLog("NimBLE GATT Ready: " + bleName + " adv=" + (advOk ? "OK" : "FAIL") + " (use nRF Connect / LE app)");
}
#else
class SsBleServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) override { g_bleConnected = true; }
  void onDisconnect(BLEServer* pServer) override { g_bleConnected = false; }
};

class SsBleRxCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    String val = String(pCharacteristic->getValue().c_str());
    val.trim();
    if (val.length() == 0) return;
    portENTER_CRITICAL(&g_bleMux);
    strlcpy(g_bleRxBuf, val.c_str(), sizeof(g_bleRxBuf));
    g_bleCmdPending = true;
    portEXIT_CRITICAL(&g_bleMux);
  }
};

void setupBleControl() {
  String bleName = "SilentSho-BLE-" + getHardwareChipSuffix();
  bleName.toUpperCase();
  BLEDevice::init(bleName.c_str());
  g_bleServer = BLEDevice::createServer();
  g_bleServer->setCallbacks(new SsBleServerCallbacks());
  BLEService* pService = g_bleServer->createService(BLE_NUS_SERVICE_UUID);
  g_bleTxChar = pService->createCharacteristic(BLE_NUS_TX_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  g_bleTxChar->addDescriptor(new BLE2902());
  BLECharacteristic* pRxChar = pService->createCharacteristic(
    BLE_NUS_RX_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
  );
  pRxChar->setCallbacks(new SsBleRxCallbacks());
  pService->start();
  BLEAdvertising* pAdv = BLEDevice::getAdvertising();
  BLEAdvertisementData advData;
  advData.setFlags(0x06);
  advData.setCompleteServices(BLEUUID(BLE_NUS_SERVICE_UUID));
  BLEAdvertisementData scanResp;
  scanResp.setName(bleName.c_str());
  pAdv->setAdvertisementData(advData);
  pAdv->setScanResponseData(scanResp);
  pAdv->setMinPreferred(0x06);
  pAdv->setMaxPreferred(0x12);
  BLEDevice::startAdvertising();
  addLog("BLE GATT Ready: " + bleName + " (adv+scanResp, use nRF Connect / LE app)");
}
#endif

void serviceBleControl() {
  if (!g_bleConnected && g_blePrevConnected) {
    delay(40);
    #if USE_NIMBLE_STACK
    NimBLEDevice::getAdvertising()->start();
    #else
    if (g_bleServer) g_bleServer->startAdvertising();
    #endif
    addLog("BLE Client Disconnected -> Re-advertising");
  }
  g_blePrevConnected = g_bleConnected;

  if (!g_bleCmdPending) return;
  char cmdCopy[160] = {0};
  portENTER_CRITICAL(&g_bleMux);
  strlcpy(cmdCopy, g_bleRxBuf, sizeof(cmdCopy));
  g_bleRxBuf[0] = '\\0';
  g_bleCmdPending = false;
  portEXIT_CRITICAL(&g_bleMux);

  String line = String(cmdCopy);
  line.trim();
  if (line.length() == 0) return;

  int sp1 = line.indexOf(' ');
  String verb = (sp1 < 0) ? line : line.substring(0, sp1);
  String rest = (sp1 < 0) ? "" : line.substring(sp1 + 1);
  verb.toUpperCase();
  rest.trim();

  if (verb == "HELP") {
    bleSendLine("CMDS: STATUS | DASH | MINERS | WIFISCAN | ON <pin> | OFF <pin> | TEST60 <pin> | UNLOCK <pin> | SCAN <pin> | REBOOT <pin> | PHASE <pin> <1-3> | PROT <pin> <tProt> <tLim> <tOff> <vProt> <vMin> <vMax> <vRest> <pDel> | CAL <pin> <0-3> <V> | CALRESET <pin> | WIFI <pin> <ssid> <pass> | SETPIN <old> <new>");
    return;
  }
  if (verb == "STATUS") {
    String s = "ID=" + String(cfgDeviceId) + " FW=" + String(FW_VERSION_STR) +
               " RELAY=" + String(relayState ? "ON" : "OFF") +
               " V=" + String(phaseVoltages[0], 1) + "/" + String(phaseVoltages[1], 1) + "/" + String(phaseVoltages[2], 1) +
               " T=" + (sensorValid ? String(currentTemp, 1) : "ERR") +
               " LOCK=" + (thermalLockout ? "THERMAL" : (voltLockout ? voltLockReason : "NONE")) +
               " WIFI=" + String(WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : "DOWN") +
               " MQTT=" + String(mqtt.connected() ? "UP" : "DOWN") +
               " MINERS=" + String(discoveredMinersCount);
    bleSendLine(s);
    return;
  }
  if (verb == "DASH") {
    JsonDocument d;
    d["id"] = String(cfgDeviceId);
    d["fw"] = String(FW_VERSION_STR);
    d["relay"] = relayState;
    d["ph"] = phaseCount;
    d["v1"] = round(phaseVoltages[0] * 10.0f) / 10.0f;
    d["v2"] = round(phaseVoltages[1] * 10.0f) / 10.0f;
    d["v3"] = round(phaseVoltages[2] * 10.0f) / 10.0f;
    d["rms1"] = round(phaseVrmsMv[0] * 10.0f) / 10.0f;
    d["rms2"] = round(phaseVrmsMv[1] * 10.0f) / 10.0f;
    d["rms3"] = round(phaseVrmsMv[2] * 10.0f) / 10.0f;
    d["sc1"] = round(zmptScale[0] * 1000.0f) / 1000.0f;
    d["sc2"] = round(zmptScale[1] * 1000.0f) / 1000.0f;
    d["sc3"] = round(zmptScale[2] * 1000.0f) / 1000.0f;
    d["t"] = sensorValid ? (round(currentTemp * 10.0f) / 10.0f) : -127.0f;
    d["sOk"] = sensorValid;
    d["tLock"] = thermalLockout;
    d["vLock"] = voltLockout;
    d["vRsn"] = voltLockReason;
    d["vRem"] = voltStableRemSec;
    d["bench"] = isBenchTestActive();
    d["otaHold"] = isOtaHoldActive();
    d["rssi"] = WiFi.RSSI();
    d["ip"] = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "";
    d["ssid"] = (WiFi.status() == WL_CONNECTED) ? WiFi.SSID() : "";
    d["mqtt"] = mqtt.connected();
    d["up"] = millis() / 1000UL;
    d["miners"] = (int)discoveredMinersCount;
    d["tProt"] = tempProtEnabled;
    d["tLim"] = round((tempLimitDeci / 10.0f) * 10.0f) / 10.0f;
    d["tOff"] = round((tempOffsetDeci / 10.0f) * 10.0f) / 10.0f;
    d["vProt"] = voltProtEnabled;
    d["vMin"] = voltMinLimit;
    d["vMax"] = voltMaxLimit;
    d["vRest"] = voltRestoreSec;
    d["pDel"] = powerOnDelaySec;
    String jOut;
    serializeJson(d, jOut);
    bleSendLine(jOut);
    return;
  }
  if (verb == "MINERS") {
    JsonDocument md;
    JsonArray arr = md["miners"].to<JsonArray>();
    if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(150))) {
      for (size_t i = 0; i < discoveredMiners.size() && i < 12; i++) {
        const auto& m = discoveredMiners[i];
        JsonObject mo = arr.add<JsonObject>();
        mo["ip"] = m.ip;
        mo["model"] = m.model.length() > 0 ? m.model : m.brand;
        mo["th"] = round(m.hashrateTH * 10.0f) / 10.0f;
        mo["w"] = (int)round(m.psuPowerW);
        mo["t"] = (int)round(m.chipTempMax > 0 ? m.chipTempMax : m.tempMax);
        if (m.errCode.length() > 0) mo["err"] = m.errCode;
      }
      xSemaphoreGive(stateMutex);
    }
    String jOut;
    serializeJson(md, jOut);
    bleSendLine(jOut);
    return;
  }
  if (verb == "WIFISCAN") {
    String snap = "[]";
    if (stateMutex && xSemaphoreTake(stateMutex, pdMS_TO_TICKS(120))) {
      if (cachedWifiScanJson.length() > 2) snap = cachedWifiScanJson;
      xSemaphoreGive(stateMutex);
    } else if (cachedWifiScanJson.length() > 2) {
      snap = cachedWifiScanJson;
    }
    startAsyncWifiScan(true);
    bleSendLine("{\\"wifiScan\\":" + snap + "}");
    return;
  }

  int sp2 = rest.indexOf(' ');
  String pinArg = (sp2 < 0) ? rest : rest.substring(0, sp2);
  String tail = (sp2 < 0) ? "" : rest.substring(sp2 + 1);
  tail.trim();

  if (!blePinMatches(pinArg)) {
    bleSendLine("ERR:BAD_PIN");
    addLog("BLE Refused Command (" + verb + "): Bad PIN");
    return;
  }

  if (verb == "ON") {
    if (voltLockout && !isBenchTestActive()) {
      bleSendLine("ERR:VOLT_LOCK:" + voltLockReason);
      addLog("BLE Refused ON: VoltLock (" + voltLockReason + ")");
      return;
    }
    if (!clearThermalLockout(false)) {
      bleSendLine("ERR:THERMAL_LOCK");
      return;
    }
    manualOffOverride = false;
    voltWasAutoCut = false;
    saveFlag("manOff", false);
    saveFlag("vAutoCut", false);
    setRelay(true, true);
    publishTelemetry(true);
    bleSendLine("OK:RELAY_ON");
    addLog("BLE Command: Relay ON");
  } else if (verb == "OFF") {
    relayBenchTestUntilMs = 0;
    clearOtaRelayHold("ble_off");
    manualOffOverride = true;
    voltWasAutoCut = false;
    saveFlag("manOff", true);
    saveFlag("vAutoCut", false);
    setRelay(false, true);
    publishTelemetry(true);
    bleSendLine("OK:RELAY_OFF");
    addLog("BLE Command: Relay OFF");
  } else if (verb == "TEST60") {
    if (!clearThermalLockout(false)) {
      bleSendLine("ERR:THERMAL_LOCK");
      return;
    }
    manualOffOverride = false;
    saveFlag("manOff", false);
    relayBenchTestUntilMs = millis() + 60000UL;
    setRelay(true, false);
    publishTelemetry(true);
    bleSendLine("OK:TEST60_STARTED");
    addLog("BLE Command: 60s Relay Bench Test");
  } else if (verb == "UNLOCK") {
    clearThermalLockout(true);
    voltLockout = false;
    voltStableSinceMs = 0;
    voltStableRemSec = 0;
    voltBadStrikes = 0;
    publishTelemetry(true);
    bleSendLine("OK:UNLOCKED");
    addLog("BLE Command: Safety Locks Cleared");
  } else if (verb == "SCAN") {
    scanRequestedNow = true;
    bleSendLine("OK:SCAN_STARTED");
    addLog("BLE Command: LAN Miner Scan");
  } else if (verb == "REBOOT") {
    bleSendLine("OK:REBOOTING");
    delay(250);
    ESP.restart();
  } else if (verb == "WIFI") {
    int sp3 = tail.indexOf(' ');
    String ws = (sp3 < 0) ? tail : tail.substring(0, sp3);
    String wp = (sp3 < 0) ? "" : tail.substring(sp3 + 1);
    ws.trim();
    if (ws.length() == 0) {
      bleSendLine("ERR:WIFI_SSID_EMPTY");
      return;
    }
    upsertWifiProfile(ws, wp, true);
    saveSettings();
    wifiFailAttempts = 0;
    lastWifiAttemptMs = 0;
    WiFi.disconnect(false);
    WiFi.begin((const char*)cfgWifiSsid, (const char*)cfgWifiPass);
    bleSendLine("OK:WIFI_SAVED:" + ws);
    addLog("BLE Command: WiFi Profile Updated -> " + ws);
  } else if (verb == "PHASE") {
    int pVal = tail.toInt();
    if (pVal < 1 || pVal > 3) {
      bleSendLine("ERR:PHASE_1_3");
      return;
    }
    phaseCount = (uint8_t)pVal;
    saveSettings();
    evaluateVoltageSafety();
    publishTelemetry(true);
    bleSendLine("OK:PHASE=" + String(phaseCount));
    addLog("BLE Command: PhaseCount -> " + String(phaseCount));
  } else if (verb == "PROT") {
    int tp = 0, vp = 0, vRest = 0, pDel = 0;
    float tLim = 70.0f, tOff = 0.0f, vMin = 185.0f, vMax = 250.0f;
    int matched = sscanf(tail.c_str(), "%d %f %f %d %f %f %d %d", &tp, &tLim, &tOff, &vp, &vMin, &vMax, &vRest, &pDel);
    if (matched < 8) {
      bleSendLine("ERR:PROT_ARGS");
      return;
    }
    tempProtEnabled = (tp != 0);
    tempLimitDeci = (int16_t)constrain((int)round(tLim * 10.0f), 250, 1250);
    tempOffsetDeci = (int16_t)constrain((int)round(tOff * 10.0f), -150, 150);
    voltProtEnabled = (vp != 0);
    voltMinLimit = constrain(vMin, 100.0f, 240.0f);
    voltMaxLimit = constrain(vMax, 190.0f, 280.0f);
    if (voltMaxLimit < voltMinLimit + 10.0f) voltMaxLimit = voltMinLimit + 10.0f;
    voltRestoreSec = (uint16_t)constrain(vRest, 3, 1800);
    powerOnDelaySec = (uint16_t)constrain(pDel, 0, 600);
    saveSettings();
    evaluateVoltageSafety();
    publishTelemetry(true);
    bleSendLine("OK:PROT_SAVED");
    addLog("BLE Command: Protection Settings Updated");
  } else if (verb == "CAL") {
    int calPh = 0;
    float targetV = 0.0f;
    if (sscanf(tail.c_str(), "%d %f", &calPh, &targetV) < 2) {
      bleSendLine("ERR:CAL_ARGS");
      return;
    }
    String calNote;
    bool ok = applyVoltageCalibration(calPh, targetV, calNote);
    lastCmdNote = calNote;
    publishTelemetry(true);
    bleSendLine((ok ? "OK:CAL:" : "ERR:CAL:") + calNote);
  } else if (verb == "CALRESET") {
    for (int i = 0; i < 3; i++) zmptScale[i] = ${defaultZmptScale};
    saveSettings();
    publishTelemetry(true);
    bleSendLine("OK:CAL_RESET");
    addLog("BLE Command: Calibration Reset to Default");
  } else if (verb == "SETPIN") {
    if (tail.length() < 4 || tail.length() > 12) {
      bleSendLine("ERR:PIN_LEN_4_12");
      return;
    }
    strlcpy(cfgBlePin, tail.c_str(), sizeof(cfgBlePin));
    saveSettings();
    bleSendLine("OK:PIN_UPDATED");
    addLog("BLE PIN Updated via BLE");
  } else {
    bleSendLine("ERR:UNKNOWN_CMD");
  }
}
#endif

// ================= کنترل ریموت رادیویی RF 433MHz (دیکودر تمام‌عددصحیح EV1527/PT2262) =================
#if ENABLE_RF_REMOTE
volatile unsigned long g_rfLastEdgeUs = 0;
volatile unsigned long g_rfLastHighUs = 0;
volatile uint32_t g_rfShift = 0;
volatile uint8_t g_rfBitCount = 0;
volatile bool g_rfSyncSeen = false;
volatile uint32_t g_rfReadyCode = 0;
volatile bool g_rfHasCode = false;

void IRAM_ATTR rfRxIsr() {
  unsigned long nowUs = micros();
  unsigned long dur = nowUs - g_rfLastEdgeUs;
  g_rfLastEdgeUs = nowUs;
  bool pinHigh = (gpio_get_level((gpio_num_t)RF_RX_PIN) == 1);

  if (pinHigh) {
    if (dur >= 6000 && dur <= 24000) {
      g_rfSyncSeen = true;
      g_rfBitCount = 0;
      g_rfShift = 0;
    } else if (g_rfSyncSeen && g_rfLastHighUs >= 100 && g_rfLastHighUs <= 2400 && dur >= 100 && dur <= 2400) {
      if (g_rfLastHighUs * 10UL > dur * 18UL) {
        g_rfShift = (g_rfShift << 1) | 1UL;
        g_rfBitCount++;
      } else if (dur * 10UL > g_rfLastHighUs * 18UL) {
        g_rfShift = (g_rfShift << 1);
        g_rfBitCount++;
      } else {
        g_rfSyncSeen = false;
        g_rfBitCount = 0;
      }
      if (g_rfBitCount == 24) {
        if (!g_rfHasCode && g_rfShift > 0) {
          g_rfReadyCode = g_rfShift;
          g_rfHasCode = true;
        }
        g_rfSyncSeen = false;
        g_rfBitCount = 0;
      }
    } else {
      g_rfSyncSeen = false;
      g_rfBitCount = 0;
    }
  } else {
    g_rfLastHighUs = dur;
  }
}

static bool rfListContains(const uint32_t* arr, uint8_t count, uint32_t code) {
  for (uint8_t i = 0; i < count && i < 4; i++) {
    if (arr[i] == code && code != 0) return true;
  }
  return false;
}

void setupRfRemote() {
  pinMode(RF_RX_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(RF_RX_PIN), rfRxIsr, CHANGE);
  addLog("RF 433MHz EV1527 Receiver Ready on GPIO" + String(RF_RX_PIN) + " (ON=" + String(rfOnCount) + ", OFF=" + String(rfOffCount) + ")");
}

void serviceRfRemote() {
  if (rfLearnMode != 0 && (long)(millis() - rfLearnUntilMs) >= 0) {
    rfLearnMode = 0;
    rfLearnUntilMs = 0;
    addLog("RF 433MHz Learn Timeout");
  }
  if (!g_rfHasCode) return;

  noInterrupts();
  uint32_t code = g_rfReadyCode;
  g_rfHasCode = false;
  interrupts();

  if (code == 0 || code == 0xFFFFFF) return;
  unsigned long now = millis();
  if (code == rfLastCode && (now - rfLastActionMs) < 700UL) return;
  rfLastCode = code;
  rfLastActionMs = now;

  if (rfLearnMode == 1) {
    if (!rfListContains(rfOnCodes, rfOnCount, code) && rfOnCount < 4) {
      rfOnCodes[rfOnCount++] = code;
      saveSettings();
    }
    rfLearnMode = 0;
    rfLearnUntilMs = 0;
    addLog("RF 433MHz Paired ON Code: 0x" + String(code, HEX));
    return;
  }
  if (rfLearnMode == 2) {
    if (!rfListContains(rfOffCodes, rfOffCount, code) && rfOffCount < 4) {
      rfOffCodes[rfOffCount++] = code;
      saveSettings();
    }
    rfLearnMode = 0;
    rfLearnUntilMs = 0;
    addLog("RF 433MHz Paired OFF Code: 0x" + String(code, HEX));
    return;
  }

  if (rfListContains(rfOnCodes, rfOnCount, code)) {
    if (voltLockout && !isBenchTestActive()) {
      addLog("RF 433MHz Refused ON: VoltLock (" + voltLockReason + ")");
      return;
    }
    if (clearThermalLockout(false)) {
      manualOffOverride = false;
      voltWasAutoCut = false;
      saveFlag("manOff", false);
      saveFlag("vAutoCut", false);
      setRelay(true, true);
      publishTelemetry(true);
      addLog("RF 433MHz Command: Relay ON (0x" + String(code, HEX) + ")");
    }
  } else if (rfListContains(rfOffCodes, rfOffCount, code)) {
    relayBenchTestUntilMs = 0;
    clearOtaRelayHold("rf_off");
    manualOffOverride = true;
    voltWasAutoCut = false;
    saveFlag("manOff", true);
    saveFlag("vAutoCut", false);
    setRelay(false, true);
    publishTelemetry(true);
    addLog("RF 433MHz Command: Relay OFF (0x" + String(code, HEX) + ")");
  }
}
#endif

// ================= Setup & Main Loop (کاملاً غیرمسدودکننده روی هسته ۱!) =================
void setup() {
  gpio_reset_pin((gpio_num_t)RELAY_PIN);
  // بررسی سریع NVS قبل از قطع رله تا در ریبوت آپدیت (OTA) برق ماینرها حتی لحظه‌ای قطع نشود
  {
    prefs.begin("silentsho", true);
    bool nvsOtaHold = prefs.getBool("otaHold", false);
    bool nvsOtaRelay = prefs.getBool("otaHoldRelay", false);
    bool nvsThLock = prefs.getBool("thLock", false);
    uint16_t nvsHoldSec = prefs.getUShort("otaHoldSec", OTA_RELAY_HOLD_SEC);
    relayLogicMode = prefs.getUChar("relLogic", DEFAULT_RELAY_MODE);
    if (relayLogicMode > 2) relayLogicMode = DEFAULT_RELAY_MODE;
    prefs.end();
    if (nvsOtaHold && nvsOtaRelay && !nvsThLock) {
      otaHoldActive = true;
      otaHoldUntilMs = millis() + (unsigned long)constrain((int)nvsHoldSec, 30, 600) * 1000UL;
      relayState = true;
      applyRelayPin(true);
    } else {
      applyRelayPin(false);
    }
  }
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LED_ON);
  pinMode(BTN_BOOT_PIN, INPUT_PULLUP);
  pinMode(BTN_PORTAL_PIN, INPUT_PULLUP);

  Serial.begin(115200);
  delay(200);
  stateMutex = xSemaphoreCreateMutex();
  proxyQueue = xQueueCreate(16, sizeof(ProxyJob*));
  addLog("=== SilentSho Pro v" FW_VERSION_STR " Booting ===");
  addLog("Reset Reason: " + getResetReasonText());

  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  loadSettings();
  addLog("DeviceID: " + String(cfgDeviceId) + " (hwId=" + getHardwareChipSuffix() + ", auto=" + String(devIdCustom ? "0" : "1") + ") | Phases: " + String(phaseCount) + " | RelayMode: " + String(relayLogicMode));

  WiFi.mode(WIFI_AP_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(false);
  applySoftApConfig();

  setupLocalWebServer();
#if ENABLE_BLE_CONTROL
  setupBleControl();
#endif
#if ENABLE_RF_REMOTE
  setupRfRemote();
#endif

  mqtt.setBufferSize(16384);
  mqtt.setKeepAlive(15);
  mqtt.setSocketTimeout(3);
  mqtt.setCallback(onMqttMessage);

  // موتور اسکن ماینرها، تله‌متری عمیق، پروکسی MQTT و تونل مستقیم باینری TCP (پورت 1884) روی هسته ۰
  xTaskCreatePinnedToCore(minerScannerTask, "MinerScanner", 10240, NULL, 1, NULL, 0);
  xTaskCreatePinnedToCore(proxyWorkerTask, "MinerProxy", 8192, NULL, 2, NULL, 0);
  xTaskCreatePinnedToCore(tunnelControlTask, "TunnelCtl", 6144, NULL, 2, NULL, 0);
}

void loop() {
  webServer.handleClient();
#if ENABLE_BLE_CONTROL
  serviceBleControl();
#endif
#if ENABLE_RF_REMOTE
  serviceRfRemote();
#endif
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

  // پایان خودکار نگهداری ۵ دقیقه‌ای رله پس از OTA
  if (otaHoldActive && (long)(millis() - otaHoldUntilMs) >= 0) {
    clearOtaRelayHold("timer_expired");
    evaluateVoltageSafety();
    if ((voltLockout || manualOffOverride || schedForcesOff) && relayState) {
      setRelay(false, false);
    }
    publishTelemetry(true);
  }

  // پایان خودکار تست ۶۰ ثانیه‌ای رله
  if (relayBenchTestUntilMs > 0 && (long)(millis() - relayBenchTestUntilMs) >= 0) {
    relayBenchTestUntilMs = 0;
    addLog("Relay 60s Bench Test Ended");
    if ((voltLockout || manualOffOverride || schedForcesOff) && !isOtaHoldActive()) {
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
        strlcpy(cfgApSsid, buildAutoApSsid().c_str(), sizeof(cfgApSsid));
        apSsidCustom = false;
        cfgApPass[0] = '\\0';
        saveSettings();
        applySoftApConfig();
        WiFi.disconnect(false);
        mqtt.disconnect();
        addLog("[BTN RESET 7s] WiFi + Hotspot Reset to " + String(cfgApSsid) + " (Open)!");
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
      if (!offlineCutTriggered && !isOtaHoldActive() && (millis() - serverDisconnectMs >= offlineCutSec * 1000UL)) {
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
