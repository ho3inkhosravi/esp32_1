import React, { useMemo, useState } from 'react';
import { FirmwareConfig, generateEsp32Firmware } from '../utils/firmwareGenerator';
import { PhaseMode, VoltageSenseMode, getPhaseLabel } from '../utils/wiringModel';
import { Check, Copy, Cpu, Download, Network, RefreshCw, Shield, Terminal } from 'lucide-react';

interface FirmwarePanelProps {
  serverIp: string;
  onChangeServerIp: (val: string) => void;
  mqttPort: number;
  onChangeMqttPort: (val: number) => void;
  mqttUser: string;
  onChangeMqttUser: (val: string) => void;
  mqttPass: string;
  onChangeMqttPass: (val: string) => void;
  onRegenerateMqttPass: () => void;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
}

export const FirmwarePanel: React.FC<FirmwarePanelProps> = ({
  serverIp,
  onChangeServerIp,
  mqttPort,
  onChangeMqttPort,
  mqttUser,
  onChangeMqttUser,
  mqttPass,
  onChangeMqttPass,
  onRegenerateMqttPass,
  phaseMode,
  voltageSenseMode,
}) => {
  const [deviceId, setDeviceId] = useState('silentsho-01');
  const [relayLogicMode, setRelayLogicMode] = useState<0 | 1 | 2>(0);
  const [copied, setCopied] = useState(false);

  const firmwareConfig: FirmwareConfig = {
    serverIp,
    mqttPort,
    mqttUser,
    mqttPass,
    deviceId,
    phaseMode,
    voltageSenseMode,
    relayActiveHigh: relayLogicMode === 2,
    relayLogicMode,
  };

  const firmwareCode = useMemo(
    () => generateEsp32Firmware(firmwareConfig),
    [serverIp, mqttPort, mqttUser, mqttPass, deviceId, phaseMode, voltageSenseMode, relayLogicMode]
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
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header & Download */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Cpu className="w-5 h-5 text-sky-700" />
            <h1 className="text-xl font-bold text-slate-900">
              کد کامل ESP32 تجاری (نسخه ۹ — ارتباط همیشه-آنلاین سرور، عیب‌یاب MQTT، درایور Hi-Z 2TY رله، تست ۶۰ ثانیه‌ای و OTA دوگانه)
            </h1>
          </div>
          <p className="text-sm text-slate-600 mt-1 leading-7">
            نسخه ۹ با پایداری حداکثری اتصال به سرور (آزادسازی سوکت اسکن ماینر هر ۳ دقیقه + توقف خودکار اسکن هنگام قطعی، قفل Mutex برای کش اسکن وای‌فای، زمان اتصال ۱۲ ثانیه‌ای در سیگنال ضعیف، <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">TCP NoDelay</code> و ثبت شمارنده قطعی‌ها در <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">/tech</code> با ترجمه دقیق خطای <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">rc=</code>)، درایور رله <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">Open-Drain Hi-Z 2TY</code>، تست ۶۰ ثانیه‌ای بدون ۲۲۰V، تا ۴ وای‌فای با حذف و OTA دوگانه.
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

        <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-xs text-amber-950 leading-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <strong>نکته حیاتی برای سرورِ قبلاً نصب‌شده ({serverIp}):</strong> اگر سرور را قبلاً نصب کرده‌اید، حتماً قبل از دانلود کد، رمز فعلی سرور را با دستور{' '}
            <code className="font-mono bg-white border border-amber-300 px-1.5 py-0.5 rounded" dir="ltr">
              cat /opt/silentsho-server/creds.json
            </code>{' '}
            در PuTTY ببینید و دقیقاً در کادر <strong>«رمز عبور MQTT»</strong> زیر وارد کنید (در غیر این صورت برد خطای <code className="font-mono bg-white px-1 rounded" dir="ltr">rc=5</code> گرفته و به سرور وصل نمی‌شود!).
          </div>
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
              نام کاربری MQTT
            </label>
            <input
              id="fw-mqtt-user"
              type="text"
              dir="ltr"
              value={mqttUser}
              onChange={(e) => onChangeMqttUser(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="fw-mqtt-pass" className="block text-xs font-semibold text-slate-700 mb-1">
              رمز عبور MQTT (تطبیق با creds.json)
            </label>
            <div className="flex gap-1">
              <input
                id="fw-mqtt-pass"
                type="text"
                dir="ltr"
                value={mqttPass}
                onChange={(e) => onChangeMqttPass(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                onClick={onRegenerateMqttPass}
                className="px-2.5 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg cursor-pointer"
                title="ساخت رمز تصادفی قوی"
                aria-label="ساخت رمز تصادفی قوی"
              >
                <RefreshCw className="w-3.5 h-3.5 text-slate-700" />
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="fw-device-id" className="block text-xs font-semibold text-slate-700 mb-1">
              شناسه یکتای دستگاه
            </label>
            <input
              id="fw-device-id"
              type="text"
              dir="ltr"
              value={deviceId}
              onChange={(e) => setDeviceId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-slate-100">
          <span className="text-xs font-semibold text-slate-700">درایور پیش‌فرض رله آبی JQC3F (قابل تغییر زنده از پنل سرور و <span dir="ltr">/tech</span>):</span>
          <button
            type="button"
            onClick={() => setRelayLogicMode(0)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
              relayLogicMode === 0
                ? 'bg-emerald-700 text-white border-emerald-700'
                : 'bg-slate-50 text-slate-700 border-slate-300'
            }`}
          >
            Open-Drain Hi-Z 2TY (پیش‌فرض ماژول ۵V PNP)
          </button>
          <button
            type="button"
            onClick={() => setRelayLogicMode(1)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
              relayLogicMode === 1
                ? 'bg-emerald-700 text-white border-emerald-700'
                : 'bg-slate-50 text-slate-700 border-slate-300'
            }`}
          >
            Active-LOW (با LOW روشن، HIGH=3.3V خاموش)
          </button>
          <button
            type="button"
            onClick={() => setRelayLogicMode(2)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md border cursor-pointer ${
              relayLogicMode === 2
                ? 'bg-emerald-700 text-white border-emerald-700'
                : 'bg-slate-50 text-slate-700 border-slate-300'
            }`}
          >
            Active-HIGH (برای رله NPN)
          </button>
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
            <li>در Arduino IDE از بخش Boards Manager پکیج <strong>esp32 by Espressif Systems</strong> را نصب و برد را روی <strong>ESP32 Dev Module</strong> بگذارید.</li>
            <li>
              از بخش Library Manager فقط این <strong>۴ کتابخانه</strong> را نصب کنید (کتابخانه‌های <code className="font-mono bg-slate-100 px-1 rounded">WiFi</code>، <code className="font-mono bg-slate-100 px-1 rounded">WebServer</code>، <code className="font-mono bg-slate-100 px-1 rounded">ESPmDNS</code>، <code className="font-mono bg-slate-100 px-1 rounded">Update</code> و <code className="font-mono bg-slate-100 px-1 rounded">ArduinoOTA</code> پیش‌فرض داخل هسته ESP32 هستند):
              <ul className="list-disc pr-4 mt-1 font-mono text-xs text-slate-800 space-y-0.5" dir="ltr">
                {libraries.map((lib) => (
                  <li key={lib}>{lib}</li>
                ))}
              </ul>
            </li>
            <li>فایل <code className="font-mono bg-slate-100 px-1 rounded">.ino</code> بالا را دانلود و یک‌بار با کابل روی <code className="font-mono bg-slate-100 px-1 rounded">115200</code> آپلود کنید. پس از این بار، هم از صفحه <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">/tech</code> (وایفای محلی) و هم مستقیماً از داخل <strong>پنل سرور مرکزی</strong> می‌توانید فایل <code className="font-mono bg-slate-100 px-1 rounded">.bin</code> را بی‌سیم روی هر باکس آپدیت کنید!</li>
            <li>هات‌اسپات <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">SilentSho-Pro-Setup</code> (<code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">http://192.168.4.1</code>) همزمان فعال است و پس از اتصال به مودم، با <code className="font-mono bg-slate-100 px-1 rounded" dir="ltr">http://{deviceId}.local</code> یا IP مودم باز می‌شود (پشتیبانی از ۴ پروفایل وای‌فای با حذف و انتخاب خودکار).</li>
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
              <strong>اسکن خودکار و تله‌متری عمیق تمام ماینرها:</strong> تمام IPهای شبکه (<code className="font-mono" dir="ltr">.1 تا .254</code>) روی <code className="font-mono">4028 TCP</code> و <code className="font-mono">80 HTTP</code> اسکن می‌شوند تا برندهای Antminer، Vnish، BraiinsOS، Whatsminer (به‌همراه ولتاژ/آمپر پاور)، Avalon، IceRiver، Goldshell، Jasminer و Innosilicon شناسایی شوند.
            </li>
            <li>
              <strong>کنترل کامل + تانل صفحه وب ماینر از راه دور:</strong> تغییر استخر، حالت توان، ریبوت/اسلیپ و حتی باز کردن مستقیم صفحه تنظیمات خود ماینر از داخل پنل وب سرور بدون نیاز به حضور در شبکه محلی.
            </li>
          </ul>
          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-950">
            <Shield className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>
              در تست رومیزی بدون ۲۲۰V می‌توانید دکمه <strong>«تست ۶۰ ثانیه‌ای رله»</strong> را از پنل سرور یا <code className="font-mono" dir="ltr">/tech</code> بزنید تا بدون قفل شدن روی <code className="font-mono" dir="ltr">Phase_1_Loss</code> رله به مدت ۶۰ ثانیه روشن و تست شود.
            </span>
          </div>
        </div>
      </section>

      {/* Code Preview Box */}
      <section className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between text-xs text-slate-300">
          <span className="font-mono" dir="ltr">SilentSho_Pro_ESP32.ino (v9)</span>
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
