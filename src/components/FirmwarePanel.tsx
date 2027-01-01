import React, { useMemo, useState } from 'react';
import { BleStackMode, FirmwareConfig, generateEsp32Firmware } from '../utils/firmwareGenerator';
import { PhaseMode, VoltageSenseMode, getPhaseLabel } from '../utils/wiringModel';
import { Check, Copy, Cpu, Download, Lock, Network, Shield, Terminal, Unlock } from 'lucide-react';

interface FirmwarePanelProps {
  serverIp: string;
  onChangeServerIp: (val: string) => void;
  mqttPort: number;
  onChangeMqttPort: (val: number) => void;
  mqttUser: string;
  mqttPass: string;
  onChangeMqttPass: (val: string) => void;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
}

export const FirmwarePanel: React.FC<FirmwarePanelProps> = ({
  serverIp,
  onChangeServerIp,
  mqttPort,
  onChangeMqttPort,
  mqttUser,
  mqttPass,
  onChangeMqttPass,
  phaseMode,
  voltageSenseMode,
}) => {
  const [mqttPassUnlocked, setMqttPassUnlocked] = useState(false);
  const [deviceId, setDeviceId] = useState('AUTO');
  const [bleMode, setBleMode] = useState<BleStackMode>('off');
  const [blePin, setBlePin] = useState('123456');
  const [enableRfRemote, setEnableRfRemote] = useState(true);
  const [rfRxPin, setRfRxPin] = useState(27);
  const relayLogicMode: 0 | 1 | 2 = 0;
  const [copied, setCopied] = useState(false);

  const firmwareConfig: FirmwareConfig = {
    serverIp,
    mqttPort,
    mqttUser,
    mqttPass,
    deviceId,
    phaseMode,
    voltageSenseMode,
    relayActiveHigh: false,
    relayLogicMode,
    bleMode,
    blePin,
    enableRfRemote,
    rfRxPin,
  };

  const firmwareCode = useMemo(
    () => generateEsp32Firmware(firmwareConfig),
    [
      serverIp,
      mqttPort,
      mqttUser,
      mqttPass,
      deviceId,
      phaseMode,
      voltageSenseMode,
      bleMode,
      blePin,
      enableRfRemote,
      rfRxPin,
    ]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(firmwareCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadIno = () => {
    const blob = new Blob([firmwareCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SilentSho_Pro_ESP32.ino';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const libraries = [
    'PubSubClient (by Nick O\'Leary)',
    'ArduinoJson (by Benoit Blanchon — نسخه 7)',
    'OneWire (by Jim Studt / Paul Stoffregen)',
    'DallasTemperature (by Miles Burton)',
    ...(bleMode === 'nimble' ? ['NimBLE-Arduino (by h2zero — نسخه 2.x)'] : []),
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header & Download */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Cpu className="w-5 h-5 text-sky-700" />
            <h1 className="text-xl font-bold text-slate-900">
              کد واحد ESP32 تجاری (<span className="inline-block font-mono text-lg" dir="ltr">v9.13</span> — اسکنر موازی سریع ماینرها + OTA ضد <span className="inline-block font-mono text-lg" dir="ltr">308/HTTPS</span> + بلوتوث <span className="inline-block font-mono text-lg" dir="ltr">NimBLE</span> + ریموت <span className="inline-block font-mono text-lg" dir="ltr">RF 433MHz</span>)
            </h1>
          </div>
          <p className="text-sm text-slate-600 mt-1 leading-7">
            <strong>یک کد واحد برای همه ماژول‌ها:</strong> دقیقاً همین فایل <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">.ino</code> / <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">.ino.bin</code> را روی هر تعداد برد <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">ESP32</code> فلش کنید؛ در حالت پیش‌فرض <code className="font-mono bg-emerald-50 border border-emerald-200 px-1 rounded" dir="ltr">AUTO</code>، هر برد از روی <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">eFuse MAC</code> خودکار یک شناسه یکتا (<code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">silentsho-xxxxxx</code>) و هات‌اسپات اختصاصی (<code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">SilentSho-XXXXXX</code>) می‌سازد و در سرور هم خودکار ثبت و اکانت مشتری‌اش ساخته می‌شود.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg cursor-pointer whitespace-nowrap"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'کپی شد!' : 'کپی کل کد C++'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadIno}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            <span>دانلود فایل SilentSho_Pro_ESP32.ino</span>
          </button>
        </div>
      </section>

      {/* Firmware Configurator */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900">
            تنظیمات ثابت و امن تزریق‌شده به داخل کد ESP32 (از صفحه <span className="font-mono" dir="ltr">/tech</span> برد مخفی و غیرقابل‌تغییر شده)
          </h2>
          <span className="text-xs text-slate-500">
            حالت برق انتخابی فعلی: <strong className="text-slate-900">{getPhaseLabel(phaseMode)}</strong>
          </span>
        </div>

        <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-xs text-amber-950 leading-6 space-y-1.5">
          <div>
            <strong>نکته حیاتی برای سرورِ قبلاً نصب‌شده ({serverIp}):</strong> رمز MQTT سرور را در PuTTY ببینید و دقیقاً در کادر <strong>«رمز عبور MQTT»</strong> زیر وارد کنید (در غیر این صورت برد خطای <code className="font-mono bg-white px-1 rounded" dir="ltr">rc=5</code> می‌گیرد). همچنین اگر خطای <code className="font-mono bg-white px-1 rounded" dir="ltr">rc=-2 / TCP Failed</code> دیدید، فعال‌بودن سرویس <code className="font-mono bg-white px-1 rounded" dir="ltr">mosquitto</code> و باز بودن پورت <code className="font-mono bg-white px-1 rounded" dir="ltr">1883</code> را با این دستور چک کنید:
          </div>
          <code className="block font-mono bg-white border border-amber-300 px-2 py-1 rounded text-[11px] overflow-x-auto" dir="ltr">
            cat /opt/silentsho-server/creds.json &amp;&amp; systemctl is-active mosquitto &amp;&amp; ss -tlnp | grep -E "1883|3000"
          </code>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label htmlFor="fw-server-ip" className="block text-xs font-semibold text-slate-700 mb-1">
              IP سرور شما
            </label>
            <input
              id="fw-server-ip"
              type="text"
              dir="ltr"
              value={serverIp}
              onChange={(e) => onChangeServerIp(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="fw-mqtt-port" className="block text-xs font-semibold text-slate-700 mb-1">
              پورت MQTT
            </label>
            <input
              id="fw-mqtt-port"
              type="number"
              dir="ltr"
              value={mqttPort}
              onChange={(e) => onChangeMqttPort(Number(e.target.value) || 1883)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="fw-mqtt-user" className="block text-xs font-semibold text-slate-700 mb-1">
              نام کاربری MQTT (ثابت و قفل‌شده)
            </label>
            <div className="flex items-center gap-1.5 w-full px-3 py-2 text-xs font-mono bg-slate-100 border border-slate-300 rounded-lg text-slate-700" dir="ltr">
              <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span id="fw-mqtt-user" className="font-semibold select-all">{mqttUser}</span>
            </div>
          </div>

          <div>
            <label htmlFor="fw-mqtt-pass" className="block text-xs font-semibold text-slate-700 mb-1">
              رمز عبور ثابت MQTT (مطابق creds.json)
            </label>
            <div className="flex gap-1">
              <input
                id="fw-mqtt-pass"
                type={mqttPassUnlocked ? 'text' : 'password'}
                dir="ltr"
                readOnly={!mqttPassUnlocked}
                value={mqttPass}
                placeholder="رمز creds.json سرور را اینجا بچسبانید"
                onChange={(e) => onChangeMqttPass(e.target.value)}
                className={`w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg ${
                  mqttPassUnlocked ? 'bg-white text-slate-900' : 'bg-slate-100 text-slate-600'
                }`}
              />
              <button
                type="button"
                onClick={() => setMqttPassUnlocked((prev) => !prev)}
                className={`px-2.5 border rounded-lg cursor-pointer transition-colors ${
                  mqttPassUnlocked
                    ? 'bg-amber-100 hover:bg-amber-200 border-amber-400 text-amber-900'
                    : 'bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700'
                }`}
                title={mqttPassUnlocked ? 'قفل کردن مجدد رمز MQTT' : 'باز کردن یک‌باره برای چسباندن رمز فعلی VPS'}
                aria-label={mqttPassUnlocked ? 'قفل کردن رمز MQTT' : 'باز کردن قفل رمز MQTT'}
              >
                {mqttPassUnlocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
              </button>
            </div>
            {!mqttPass && (
              <p className="text-[10px] text-rose-700 font-semibold mt-1 leading-4">
                روی این مرورگر هنوز رمز ثبت نشده؛ یک‌بار قفل بالا را باز کنید و رمز <code className="font-mono" dir="ltr">creds.json</code> سرور را وارد کنید.
              </p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between gap-1 mb-1">
              <label htmlFor="fw-device-id" className="block text-xs font-semibold text-slate-700">
                شناسه دستگاه (توصیه: AUTO)
              </label>
              {deviceId.trim().toUpperCase() !== 'AUTO' && (
                <button
                  type="button"
                  onClick={() => setDeviceId('AUTO')}
                  className="text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded cursor-pointer hover:bg-emerald-100"
                >
                  برگشت به خودکار
                </button>
              )}
            </div>
            <input
              id="fw-device-id"
              type="text"
              dir="ltr"
              value={deviceId}
              placeholder="AUTO"
              onChange={(e) => setDeviceId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-emerald-50 border border-emerald-300 rounded-lg text-emerald-950 font-semibold"
            />
            <p className="text-[10px] text-slate-500 mt-1 leading-4">
              حالت <code className="font-mono" dir="ltr">AUTO</code>: یک کد واحد برای همه بردها (مهاجرت خودکار از <code className="font-mono" dir="ltr">silentsho-01</code>).
            </p>
          </div>
        </div>

        {/* Wireless Local Control: Bluetooth Phone (BLE) + RF 433MHz Remote */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-3 border-t border-slate-100">
          <div className="bg-sky-50/70 border border-sky-200 rounded-lg p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="fw-ble-mode" className="text-xs font-bold text-sky-950">
                حالت بلوتوث گوشی (BLE · Nordic UART):
              </label>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                  bleMode === 'bluedroid'
                    ? 'bg-rose-50 border-rose-300 text-rose-800'
                    : 'bg-emerald-50 border-emerald-300 text-emerald-900'
                }`}
                dir="ltr"
              >
                {bleMode === 'off'
                  ? '~1.25 MB / 1.9 MB (63%)'
                  : bleMode === 'nimble'
                    ? '~1.48 MB / 1.9 MB (75%)'
                    : '~2.01 MB (102% — No OTA!)'}
              </span>
            </div>
            <select
              id="fw-ble-mode"
              value={bleMode}
              onChange={(e) => setBleMode(e.target.value as BleStackMode)}
              className="w-full px-2.5 py-1.5 text-xs font-semibold bg-white border border-sky-300 rounded-lg text-slate-900"
            >
              <option value="off">بدون بلوتوث (پیشنهادی · ~1.25 MB · آماده آپلود + اپ PWA اندروید و آیفون)</option>
              <option value="nimble">بلوتوث سبک NimBLE (~1.48 MB · با OTA · نیازمند نصب NimBLE-Arduino 2.x)</option>
              <option value="bluedroid">بلوتوث سنگین Bluedroid (~2.01 MB · فقط روی Huge APP 3MB بدون OTA)</option>
            </select>
            <p className="text-[11px] text-slate-700 leading-5">
              دلیل خطای <code className="font-mono bg-white px-1 rounded" dir="ltr">2010303 / 1966080 (102%)</code> سنگینی Bluedroid بود. در <strong className="font-mono" dir="ltr">v9.13</strong> اسکنر موازی غیرمسدودکننده ماینرها (پشتیبانی از IP/سابنت دستی و رفرش سریع بدون قطع در نوسان MQTT)، OTA ضد ریدایرکت (<code className="font-mono bg-white px-1 rounded" dir="ltr">308/HTTPS</code>) و دستورهای کامل داشبورد بلوتوث (<code className="font-mono bg-white px-1 rounded" dir="ltr">DASH</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">MINERS</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">PHASE</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">PROT</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">CAL</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">CALRESET</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">WIFISCAN</code>) فعال هستند.
            </p>
            <div className="flex items-center gap-2">
              <label htmlFor="fw-ble-pin" className="text-[11px] font-semibold text-slate-700 shrink-0">
                PIN پیش‌فرض بلوتوث:
              </label>
              <input
                id="fw-ble-pin"
                type="text"
                dir="ltr"
                value={blePin}
                disabled={bleMode === 'off'}
                onChange={(e) => setBlePin(e.target.value)}
                placeholder="123456"
                className="w-36 px-2.5 py-1 text-xs font-mono bg-white border border-sky-300 rounded disabled:opacity-50"
              />
              <span className="text-[10px] text-slate-500">۴ تا ۱۲ حرف/عدد</span>
            </div>
          </div>

          <div className="bg-indigo-50/70 border border-indigo-200 rounded-lg p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-indigo-950 cursor-pointer">
                <input
                  id="fw-enable-rf"
                  type="checkbox"
                  checked={enableRfRemote}
                  onChange={(e) => setEnableRfRemote(e.target.checked)}
                  className="w-4 h-4 accent-indigo-700"
                />
                <span>کنترل با ریموت بی‌سیم RF 433MHz (کد EV1527 / PT2262)</span>
              </label>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-indigo-200 text-indigo-900">
                بدون کتابخانه اضافه
              </span>
            </div>
            <p className="text-[11px] text-slate-700 leading-5">
              ماژول گیرنده <code className="font-mono bg-white px-1 rounded" dir="ltr">RX480E / XY-MK-5V</code> را به پایه انتخابی وصل کنید (تغذیه <code className="font-mono" dir="ltr">3.3V/5V</code> و خروجی <code className="font-mono" dir="ltr">DATA</code> روی مقاومت تقسیم ولتاژ در صورت ۵V بودن). جفت‌سازی تا ۴ کد روشن و ۴ کد خاموش از بخش ۸ صفحه <code className="font-mono" dir="ltr">/tech</code> انجام می‌شود.
            </p>
            <div className="flex items-center gap-2">
              <label htmlFor="fw-rf-pin" className="text-[11px] font-semibold text-slate-700 shrink-0">
                پایه DATA گیرنده RF:
              </label>
              <select
                id="fw-rf-pin"
                dir="ltr"
                value={rfRxPin}
                disabled={!enableRfRemote}
                onChange={(e) => setRfRxPin(Number(e.target.value) || 27)}
                className="px-2.5 py-1 text-xs font-mono bg-white border border-indigo-300 rounded disabled:opacity-50"
              >
                <option value={27}>GPIO27 (پیشنهادی)</option>
                <option value={26}>GPIO26</option>
                <option value={25}>GPIO25</option>
                <option value={14}>GPIO14</option>
                <option value={13}>GPIO13</option>
              </select>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900">
            <span>درایور تاییدشده رله آبی JQC3F روی G23:</span>
            <code className="font-mono font-bold text-emerald-950" dir="ltr">Open-Drain Hi-Z 2TY</code>
            <span>(تست‌شده بدون هیچ مقاومت · قطع و وصل کامل و مطمئن)</span>
          </div>
          <span className="text-[11px] text-slate-500">
            در صورت نیاز خاص به ماژول متفاوت، حالت تحریک از <span className="font-mono" dir="ltr">/tech</span> هم قابل تغییر است.
          </span>
        </div>
      </section>

      {/* Architecture Highlights & Arduino IDE Steps */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
            <Terminal className="w-4 h-4 text-sky-700" />
            <h2>مراحل آپلود کد روی ESP32 CP2102 (و آپدیت بی‌سیم بعدی)</h2>
          </div>
          <ol className="list-decimal pr-5 text-xs sm:text-sm text-slate-700 space-y-1.5 leading-6">
            <li>درایور چیپ <strong>SiLabs CP210x USB to UART</strong> را روی ویندوز نصب کنید تا پورت COM ظاهر شود.</li>
            <li>در Arduino IDE پکیج <strong>esp32 by Espressif Systems</strong> را نصب کنید، برد را روی <strong>ESP32 Dev Module</strong>، گزینه <code className="font-mono bg-amber-50 border border-amber-300 px-1 rounded" dir="ltr">Partition Scheme</code> را روی <strong><code className="font-mono" dir="ltr">Minimal SPIFFS (1.9MB APP with OTA/128KB SPIFFS)</code></strong> و برای آپدیت‌های بعدی گزینه <code className="font-mono bg-rose-50 border border-rose-200 px-1 rounded" dir="ltr">Erase All Flash Before Sketch Upload</code> را روی <strong><code className="font-mono" dir="ltr">Disabled</code></strong> بگذارید تا وای‌فای و کالیبراسیون ولتاژ پاک نشوند.</li>
            <li>
              از بخش Library Manager فقط این <strong>{libraries.length} کتابخانه</strong> را نصب کنید (کتابخانه‌های <code className="font-mono bg-slate-100 px-1 rounded">WiFi</code>، <code className="font-mono bg-slate-100 px-1 rounded">WebServer</code>، <code className="font-mono bg-slate-100 px-1 rounded">ESPmDNS</code>، <code className="font-mono bg-slate-100 px-1 rounded">Update</code> و <code className="font-mono bg-slate-100 px-1 rounded">ArduinoOTA</code> پیش‌فرض داخل هسته ESP32 هستند):
              <ul className="list-disc pr-4 mt-1 font-mono text-xs text-slate-800 space-y-0.5" dir="ltr">
                {libraries.map((lib) => (
                  <li key={lib}>{lib}</li>
                ))}
              </ul>
            </li>
            <li>فایل <code className="font-mono bg-slate-100 px-1 rounded">.ino</code> بالا را دانلود و یک‌بار با کابل روی <code className="font-mono bg-slate-100 px-1 rounded">115200</code> آپلود کنید. برای آپدیت‌های بعدی بی‌سیم (از <strong><code className="font-mono" dir="ltr">http://IP-ESP32/tech</code></strong> یا پنل سرور مرکزی)، در پوشه خروجی Arduino <strong>فقط فایل اصلی برنامه مثل <code className="font-mono bg-emerald-50 border border-emerald-300 px-1 rounded" dir="ltr">sketch_nov16a.ino.bin</code></strong> را انتخاب کنید (هرگز <code className="font-mono bg-rose-50 px-1 rounded" dir="ltr">merged.bin</code>، <code className="font-mono bg-rose-50 px-1 rounded" dir="ltr">bootloader.bin</code>، <code className="font-mono bg-rose-50 px-1 rounded" dir="ltr">partitions.bin</code> یا <code className="font-mono bg-rose-50 px-1 rounded" dir="ltr">boot_app0.bin</code> ندهید).</li>
            <li>هات‌اسپات اختصاصی هر برد با نام <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">SilentSho-XXXXXX</code> (<code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">http://192.168.4.1</code>) همزمان فعال است و پس از اتصال به مودم، با {deviceId.trim().toUpperCase() === 'AUTO' || !deviceId.trim() ? <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">http://silentsho-xxxxxx.local</code> : <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">http://{deviceId}.local</code>} یا IP مودم باز می‌شود (پشتیبانی از ۴ پروفایل وای‌فای با حذف و انتخاب خودکار).</li>
          </ol>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
            <Network className="w-4 h-4 text-emerald-700" />
            <h2>چطور پایدار به سرور وصل می‌ماند و ماینرها را کنترل می‌کند؟</h2>
          </div>
          <ul className="list-disc pr-5 text-xs sm:text-sm text-slate-700 space-y-1.5 leading-6">
            <li>
              <strong>ارتباط همیشه-آنلاین و پرسرعت با سرور:</strong> تمام انتشارهای MQTT منحصراً روی هسته ۱ اجرا می‌شوند، سوکت HTTP وای‌فای از سوکت MQTT جداست، و اسکن وای‌فای‌های اطراف به‌صورت غیرمسدودکننده (<code className="font-mono" dir="ltr">async</code>) انجام می‌شود تا برد هرگز از سرور قطع نشود.
            </li>
            <li>
              <strong>اسکن خودکار و تله‌متری عمیق تمام ماینرها (M30/M50/M61 + همه برندها):</strong> تمام IPهای شبکه (<code className="font-mono" dir="ltr">.1 تا .254</code>) روی <code className="font-mono">4028 TCP</code> (با دستورهای <code className="font-mono" dir="ltr">summary / pools / edevs / get_psu / get_miner_info</code>)، <code className="font-mono">80 HTTP</code> و <code className="font-mono">443 HTTPS</code> اسکن می‌شوند تا Whatsminer M30/M50/M61، Antminer، Vnish، BraiinsOS، Avalon، IceRiver، Goldshell، Jasminer و Innosilicon شناسایی شوند.
            </li>
            <li>
              <strong>آپدیت بی‌سیم و ریبوت بدون قطع ماینرها (<span className="font-mono" dir="ltr">otaHold 300s</span>):</strong> حین دانلود، فلش OTA و ریبوت نرم‌افزاری، وضعیت رله در NVS حفظ می‌شود تا کنتاکتور و ماینرها خاموش نشوند (قفل ایمنی دمای بحرانی همچنان فعال است).
            </li>
          </ul>
          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-950">
            <Shield className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>
              <strong>رفع خطای <code className="font-mono" dir="ltr">Could not open COM27</code>:</strong> این خطا مربوط به کد نیست (کامپایل موفق بوده)؛ پنجره Serial Monitor یا PuTTY را ببندید، با کابل USB دیتادار مستقیم به پورت کامپیوتر وصل کنید و از <code className="font-mono" dir="ltr">Tools → Port</code> پورت واقعی CP2102 را دوباره انتخاب نمایید.
            </span>
          </div>
          <div className="flex items-start gap-2 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-800">
            <Shield className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
            <span>
              در تست رومیزی بدون ۲۲۰V می‌توانید دکمه <strong>«تست ۶۰ ثانیه‌ای رله»</strong> را از پنل سرور، بلوتوث (<code className="font-mono" dir="ltr">TEST60</code>) یا <code className="font-mono" dir="ltr">/tech</code> بزنید تا بدون قفل شدن روی <code className="font-mono" dir="ltr">Phase_1_Loss</code> رله به مدت ۶۰ ثانیه روشن و تست شود.
            </span>
          </div>
        </div>
      </section>

      {/* Code Preview Box */}
      <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between text-xs text-slate-300">
          <span className="font-mono" dir="ltr">SilentSho_Pro_ESP32.ino (v9.13 · Parallel Miner Scan · 308/HTTPS OTA · BLE: {bleMode.toUpperCase()} · RF 433MHz)</span>
          <span>C++ · Arduino ESP32 Dual-Core</span>
        </div>
        <pre
          className="p-4 text-xs font-mono text-emerald-100 leading-6 overflow-x-auto max-h-[540px]"
          dir="ltr"
        >
          {firmwareCode}
        </pre>
      </section>
    </div>
  );
};
