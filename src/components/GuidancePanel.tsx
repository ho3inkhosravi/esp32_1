import React, { useMemo, useState } from 'react';
import { FirmwareConfig, generateEsp32Firmware } from '../utils/firmwareGenerator';
import { PhaseMode, VoltageSenseMode } from '../utils/wiringModel';
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Gauge,
  KeyRound,
  Lightbulb,
  MapPin,
  Sliders,
  Users,
  Wifi,
} from 'lucide-react';

interface GuidancePanelProps {
  serverIp: string;
  mqttPort: number;
  mqttUser: string;
  mqttPass: string;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
}

export const GuidancePanel: React.FC<GuidancePanelProps> = ({
  serverIp,
  mqttPort,
  mqttUser,
  mqttPass,
  phaseMode,
  voltageSenseMode,
}) => {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);

  const handleCopySnippet = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmdId(id);
      setTimeout(() => setCopiedCmdId(null), 2200);
    } catch {
      // ignore clipboard error
    }
  };

  const firmwareConfig: FirmwareConfig = {
    serverIp,
    mqttPort,
    mqttUser,
    mqttPass,
    deviceId: 'silentsho-01',
    phaseMode,
    voltageSenseMode,
    relayActiveHigh: false,
    relayLogicMode: 0,
  };

  const fullCode = useMemo(
    () => generateEsp32Firmware(firmwareConfig),
    [serverIp, mqttPort, mqttUser, mqttPass, phaseMode, voltageSenseMode]
  );

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(fullCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // ignore clipboard error
    }
  };

  const handleDownloadIno = () => {
    const blob = new Blob([fullCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SilentSho_Pro_ESP32.ino';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const arduinoSettings = [
    {
      name: 'Board',
      value: 'ESP32 Dev Module',
      status: 'صحیح است',
      ok: true,
      note: 'دقیقاً منطبق با ماژول ESP-WROOM-32 (CP2102) 38 پین شما.',
    },
    {
      name: 'Port',
      value: 'COM27 (Serial Port USB)',
      status: 'صحیح است',
      ok: true,
      note: 'پورت واقعی USB برد شما (یا از همین کد نسخه ۵ خروجی .bin بگیرید و بی‌سیم از داخل مرورگر آپلود کنید!).',
    },
    {
      name: 'Upload Speed',
      value: '115200 (مطمئن) یا 460800',
      ltrValue: false,
      status: 'صحیح است',
      ok: true,
      note: 'روی 115200 کاملاً مطمئن و بدون خطا آپلود می‌شود.',
    },
    {
      name: 'Erase All Flash Before Sketch Upload',
      value: 'Disabled (تنظیمات وای‌فای و هات‌اسپات حفظ شود)',
      ltrValue: false,
      status: 'نگه دارید',
      ok: true,
      note: 'چون وای‌فای khosravi و تنظیمات MQTT روی برد ذخیره شده، روی Disabled بگذارید تا تنظیمات پاک نشوند.',
    },
    {
      name: 'CPU Frequency / Flash Mode / Size',
      value: '240MHz / QIO (80MHz) / 4MB (32Mb)',
      status: 'صحیح است',
      ok: true,
      note: 'تنظیمات استاندارد تاییدشده روی برد شما.',
    },
    {
      name: 'Partition Scheme',
      value: 'Default 4MB with spiffs (1.2MB APP / 1.5MB SPIFFS)',
      status: 'صحیح است',
      ok: true,
      note: 'پشتیبانی کامل از آپدیت بی‌سیم (.bin OTA) از طریق صفحه محلی ESP32.',
    },
  ];

  const ledPatterns = [
    { pattern: 'چشمک سریع پیوسته (هر ۰.۲ ثانیه)', meaning: 'برد در حالت آماده و منتظر تنظیم وای‌فای است — به SilentSho-Pro-Setup وصل شوید و 192.168.4.1 را باز کنید.' },
    { pattern: '۳ چشمک سریع + مکث', meaning: 'نام وای‌فای ذخیره شده و برد در حال تلاش برای وصل شدن به مودم است.' },
    { pattern: '۲ چشمک کوتاه + مکث', meaning: 'به مودم Wi-Fi وصل شده، اما به سرور MQTT نرسیده (کد خطا در لاگ دیده می‌شود).' },
    { pattern: '۴ چشمک متوالی تند', meaning: 'قفل ایمنی ولتاژ یا قطع فاز فعال است (طبیعی است تا زمانی که سیم‌های ZMPT101B و 220V وصل شوند).' },
    { pattern: 'چشمک یکنواخت آرام (۱ ثانیه روشن / ۱ ثانیه خاموش)', meaning: 'قفل حفاظت دما فعال شده است.' },
    { pattern: 'تقریباً روشن ثابت (پالس خاموش کوتاه)', meaning: 'همه‌چیز ۱۰۰٪ آنلاین و نرمال است و رله (G23) روشن است.' },
    { pattern: 'بیشتر اوقات خاموش (تک‌چشمک هر ۲ ثانیه)', meaning: 'همه‌چیز ۱۰۰٪ آنلاین و نرمال است و رله در حالت خاموش است.' },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-6" dir="rtl">
      {/* Banner: SilentSho Pro v9 Direct Answers to Breadboard Test + 192.168.1.103 / 185.43.33.11:3000 Screenshots */}
      <section className="bg-white border-2 border-emerald-500 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5 text-emerald-700 shrink-0" />
            <h1 className="text-lg sm:text-xl font-bold text-slate-900">
              پاسخ فوری و حل قطعی ۳ مشکل تست برد بُرد و اسکرین‌شات‌های جدید شما (نسخه ۹)
            </h1>
          </div>
          <button
            type="button"
            onClick={() =>
              handleCopySnippet(
                'check-creds-v9',
                `cat /opt/silentsho-server/creds.json`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-950 bg-emerald-50 border border-emerald-400 hover:bg-emerald-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            {copiedCmdId === 'check-creds-v9' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedCmdId === 'check-creds-v9' ? 'کپی شد! در PuTTY راست‌کلیک کنید' : 'کپی دستور دیدن رمز واقعی MQTT سرور'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs sm:text-sm leading-6">
          <div className="bg-rose-50/90 border border-rose-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-rose-950">۱. چرا روی <span dir="ltr">192.168.1.103</span> وای‌فای وصل بود، اما روی <span dir="ltr">185.43.33.11:3000</span> داده قدیمی (<span dir="ltr">8.8V</span>) گیر کرده بود؟</div>
            <p className="text-slate-800 text-xs leading-6">
              در اسکرین‌شات‌های شما، ماژول به مودم وصل شده بود اما به بروکر سرور وصل نبود! علت شماره یک: پس از ریفرش صفحه طراحی، کادر <strong>«رمز عبور MQTT»</strong> رمز تصادفی می‌سازد و با رمز اصلی روی سرور شما (<code className="font-mono bg-white px-1 rounded" dir="ltr">/opt/silentsho-server/creds.json</code>) یکی نیست، پس سرور با خطای <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">rc=5</code> اتصال را رد می‌کند. در نسخه ۹ قبل از دانلود <code className="font-mono" dir="ltr">.ino</code> حتماً رمز داخل <code className="font-mono" dir="ltr">creds.json</code> را کپی و در کادر MQTT بگذارید؛ همچنین در صفحه محلی <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">http://192.168.1.103/tech</code> دقیقاً کد خطای <code className="font-mono" dir="ltr">rc=</code> و تعداد قطعی‌ها را می‌بینید.
            </p>
          </div>

          <div className="bg-indigo-50/90 border border-indigo-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-indigo-950">۲. ارتباط همیشه-آنلاین + تاریخچه ساعت دقیق قطع/وصل سرور (<span dir="ltr">HH:MM:SS</span>)</div>
            <p className="text-slate-800 text-xs leading-6">
              در فریمور نسخه ۹ اسکن شبکه ماینرها هر ۳ دقیقه (و فقط وقتی MQTT وصل است) اجرا می‌شود تا سوکت سرور خالی بماند، قفل <code className="font-mono" dir="ltr">Mutex</code> جلوی تداخل اسکن وای‌فای و MQTT را گرفت، و زمان اتصال وای‌فای به ۱۲ ثانیه افزایش یافت. در سرور نسخه ۹ نیز باگ «آنلاین کاذب بعد از <code className="font-mono" dir="ltr">LWT</code>» برطرف شد، ناظر ۱۸ ثانیه‌ای (<code className="font-mono" dir="ltr">Timeout</code>) اضافه شد و زیر هر باکس جدول <strong>«تاریخچه دقیق قطع و وصل ارتباط با سرور»</strong> ساعت دقیق قطعی، مدت و دلیل را نمایش می‌دهد.
            </p>
          </div>

          <div className="bg-amber-50/90 border border-amber-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-amber-950">۳. چرا هنگام تست روی برد بُرد با آداپتور ۵ ولت و Micro-USB رله فرمان را اجرا نمی‌کرد؟</div>
            <ul className="text-slate-800 text-xs leading-6 list-disc pr-4 space-y-1">
              <li>
                <strong>خطای <span dir="ltr">Phase_1_Loss</span> روی پایه شناور <span dir="ltr">G34 (~71V)</span>:</strong> وقتی ماژول ZMPT101B وصل نیست، <code className="font-mono" dir="ltr">G34</code> نویز <span dir="ltr">~71V</span> می‌خواند و کد برای ایمنی دستور «روشن» عادی را رد می‌کند! در تست بدون برق شهر از دکمه <strong>«تست رله ۶۰ ثانیه (بدون برق شهر)»</strong> استفاده کنید یا موقتاً «حفاظت ولتاژ» را روی غیرفعال بگذارید.
              </li>
              <li>
                <strong>حتمی — زمین مشترک (<span dir="ltr">GND</span>) آداپتور ۵V و ESP32:</strong> وقتی ESP32 با کابل Micro-USB و رله با آداپتور ۵V مجزا روشن می‌شوند، حتماً سیم <strong>منفی (GND) آداپتور ۵V را به پین <code className="font-mono" dir="ltr">GND</code> برد ESP32</strong> وصل کنید؛ بدون زمین مشترک مدار پایه <code className="font-mono" dir="ltr">G23</code> بسته نمی‌شود و رله هیچ فرمانی نمی‌گیرد!
              </li>
            </ul>
          </div>

          <div className="bg-emerald-50/90 border border-emerald-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-emerald-950">۴. ۳ قدم سریع برای راه‌اندازی الان:</div>
            <ol className="text-slate-800 text-xs leading-6 list-decimal pr-4 space-y-1">
              <li>در PuTTY با دستور <code className="font-mono bg-white px-1 rounded" dir="ltr">cat /opt/silentsho-server/creds.json</code> رمز MQTT واقعی سرور را بردارید و در تب <strong>کدنویسی ESP32</strong> وارد کرده و کد نسخه ۹ را روی برد آپلود کنید.</li>
              <li>در تب <strong>راه‌اندازی سرور و MQTT</strong> دکمه <strong>«کپی دستور آپدیت پنل و امکانات جدید»</strong> را زده و در PuTTY اجرا کنید تا جدول دقیق زمان قطع/وصل و هشدارهای آفلاین فعال شوند.</li>
              <li>سیم <code className="font-mono" dir="ltr">GND</code> آداپتور ۵V را به <code className="font-mono" dir="ltr">GND</code> برد ESP32 وصل کنید و در پنل دکمه <strong>«تست رله ۶۰ ثانیه (بدون برق شهر)»</strong> را بزنید.</li>
            </ol>
          </div>
        </div>
      </section>

      {/* Banner: SilentSho Pro v8 Complete Answers (Relay 2TY Hi-Z, TEST_60S, Multi-WiFi, mDNS, Dual OTA, Universal PCB) */}
      <section className="bg-white border-2 border-indigo-400 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 text-indigo-700 shrink-0" />
          <h2 className="text-lg sm:text-xl font-bold text-slate-900">
            راه‌حل قطعی گزارش شما در نسخه ۸ (چرا رله روشن نمی‌شد + اصلاح <span className="font-mono" dir="ltr">.local</span> + چند وای‌فای + OTA دوگانه + برد یونیورسال)
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs sm:text-sm leading-6">
          <div className="bg-rose-50/90 border border-rose-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-rose-950">۱. علت کار نکردن رله و روشن ماندن هر دو چراغ قرمز و سبز + نوسان ۲ ثانیه‌ای</div>
            <p className="text-slate-800 text-xs leading-6">
              ماژول‌های رله آبی ۵ ولتی بازار دارای ترانزیستور PNP <code className="font-mono bg-white px-1 rounded" dir="ltr">2TY</code> هستند؛ وقتی <code className="font-mono" dir="ltr">GPIO23</code> در حالت عادی <code className="font-mono" dir="ltr">HIGH (3.3V)</code> خروجی می‌داد، اختلاف ولتاژ <span dir="ltr">5V - 3.3V = 1.7V</span> باعث می‌شد ترانزیستور نیمه‌روشن بماند و رله هرگز کلیک نکند! در <strong>نسخه ۸</strong> حالت پیش‌فرض <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">Open-Drain Hi-Z 2TY</code> اضافه شد (برای خاموشی پایه کاملاً آزاد <code className="font-mono" dir="ltr">INPUT</code> می‌شود و برای روشنی <code className="font-mono" dir="ltr">LOW</code> می‌گیرد) + دکمه <strong>«تست ۶۰ ثانیه‌ای رله»</strong> برای تست بدون برق ۲۲۰V و رفع نوسان ۲ ثانیه‌ای <code className="font-mono" dir="ltr">Phase_1_Loss</code> در گزارش شما.
            </p>
          </div>

          <div className="bg-sky-50/90 border border-sky-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-sky-950">۲. رفع <span className="font-mono" dir="ltr">silentsho-01.local</span>، حذف فیلدهای MQTT و چند وای‌فای</div>
            <ul className="text-slate-800 text-xs leading-6 list-disc pr-4 space-y-1">
              <li>
                <strong>لینک محلی + mDNS:</strong> نام <code className="font-mono" dir="ltr">WiFi.setHostname</code> قبل از اتصال مودم تنظیم و سرویس <code className="font-mono" dir="ltr">MDNS.addService(&quot;http&quot;)</code> اضافه شد؛ ضمناً داخل پنل سرور IP محلی باکس (مثل <span dir="ltr">http://192.168.1.102</span>) مستقیم قابل کلیک است.
              </li>
              <li>
                <strong>حذف کامل فیلدهای سرور/MQTT از ESP32:</strong> از صفحه <code className="font-mono" dir="ltr">/tech</code> حذف و امن داخل فریمور ثابت شدند تا کاربر نتواند تغییرشان دهد.
              </li>
              <li>
                <strong>ذخیره تا ۴ وای‌فای + حذف:</strong> پسورد و نام تا ۴ مودم در حافظه می‌مانند، اتوماتیک سوییچ می‌شوند و دکمه حذف دارند.
              </li>
            </ul>
          </div>

          <div className="bg-emerald-50/90 border border-emerald-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-emerald-950">۳. آپدیت بی‌سیم از سرور و وای‌فای + برد یونیورسال تک‌مدله</div>
            <ul className="text-slate-800 text-xs leading-6 list-disc pr-4 space-y-1">
              <li>
                <strong>OTA دوگانه:</strong> هم روی وای‌فای محلی (<code className="font-mono" dir="ltr">/update</code> و <code className="font-mono" dir="ltr">ArduinoOTA</code>) و هم مستقیم از <strong>پنل سرور مرکزی روی اینترنت</strong> با آپلود فایل <code className="font-mono" dir="ltr">.bin</code>.
              </li>
              <li>
                <strong>ارتباط همیشه-آنلاین:</strong> انتشار MQTT روی هسته ۱ با سوکت مجزا، اسکن غیرمسدودکننده وای‌فای و حذف خطای <code className="font-mono" dir="ltr">Phase_Imbalance</code>.
              </li>
              <li>
                <strong>یک برد PCB یونیورسال با سوراخ‌های درشت‌تر:</strong> ابعاد <span dir="ltr">146×90.2mm</span> با جای ۳ ماژول (در تک‌فاز فقط ZMPT #1 را ببندید)، ۳ ترمینال ساده پایین و سیم‌کشی داخلی کامل اسنابر و L1/N بدون نیاز به سیم اضافی.
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* Banner: Previous ~2.4V Diagnosis + Corrected ESP32 Pinout + DIY PCB Designer */}
      <section className="bg-white border-2 border-emerald-400 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Gauge className="w-5 h-5 text-emerald-700 shrink-0" />
          <h2 className="text-lg sm:text-xl font-bold text-slate-900">
            راهنمای تشخیص ولتاژ <span className="font-mono" dir="ltr">~2.4V</span> + ترتیب چپ/راست پین‌های ESP32 + نکات چاپ PCB
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs sm:text-sm leading-6">
          <div className="bg-rose-50/80 border border-rose-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-rose-950">۱. چرا روی برد سوراخ‌دار به جای <span dir="ltr">1.25V</span> عدد <span dir="ltr">~2.4V</span> دیدید؟</div>
            <p className="text-slate-800 text-xs leading-6">
              خروجی ماژول <span className="font-mono font-bold" dir="ltr">ZMPT101B</span> بدون برق ۲۲۰V دقیقاً در نقطه وسط <code className="font-mono" dir="ltr">~2.45V</code> است. دیدن عدد <code className="font-mono font-bold text-rose-800" dir="ltr">2.4V</code> روی پین‌های <code className="font-mono" dir="ltr">G34/G35/G32</code> یعنی <strong>مقاومت <code className="font-mono" dir="ltr">4.7kΩ</code> پایینی به <code className="font-mono" dir="ltr">GND</code> وصل نبوده</strong> (فقط پایه <code className="font-mono" dir="ltr">OUT</code> بدون تقسیم ولتاژ عبور کرده بود). عالی شد که قبل از وصل ۲۲۰V تست گرفتید و پین‌ها نسوخت!
            </p>
          </div>

          <div className="bg-amber-50/80 border border-amber-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-amber-950">۲. ترتیب چپ و راست ۳۸ پین ESP32 اصلاح شد (از روی عکس شما):</div>
            <div className="text-slate-700 text-xs space-y-1">
              <div>
                وقتی <strong>پورت USB بالا</strong> و قطعات روبروی شماست:
              </div>
              <div>
                <span className="font-bold text-amber-950">ردیف چپ (سمت BOOT):</span>
                <code className="font-mono text-[11px] bg-white px-1.5 py-0.5 rounded block mt-0.5 border border-amber-200" dir="ltr">
                  1:CLK .. 5:G2 · 6:G0 · 7:G4(Temp) .. 13:GND .. 18:G23(Relay) · 19:GND
                </code>
              </div>
              <div>
                <span className="font-bold text-amber-950">ردیف راست (سمت RST):</span>
                <code className="font-mono text-[11px] bg-white px-1.5 py-0.5 rounded block mt-0.5 border border-amber-200" dir="ltr">
                  1:V5 · 6:GND · 13:G32(L3) · 14:G35(L2) · 15:G34(L1) · 19:3V3
                </code>
              </div>
            </div>
          </div>

          <div className="bg-emerald-50/80 border border-emerald-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-bold text-emerald-950">۳. انتخاب گزینه‌های PCB + تغذیه Micro-USB + قفل ۲طرفه:</div>
            <ul className="text-slate-800 text-xs leading-6 list-disc pr-4 space-y-1">
              <li><strong>مدار ولتاژ:</strong> حتماً <span className="font-mono font-bold" dir="ltr">5V + 4.7kΩ</span> را بزنید (دقت موج بالاتر بدون افت حساسیت <span dir="ltr">LM358</span>).</li>
              <li><strong>عرض ESP32:</strong> فاصله وسط پین چپ تا راست را چک کنید (۹ سوراخ خالی بین دو ردیف = <span dir="ltr">25.4mm</span> | ۸ سوراخ خالی = <span dir="ltr">22.86mm</span>).</li>
              <li><strong>۲ رو بدون جامپر + قفل ۵ نقطه‌ای:</strong> با ۵ سوراخ <span dir="ltr">M1..M4 + KEY-5</span> (نامتقارن) کاغذ دوم با سوزن قفل می‌شود و اشتباه برعکس گذاشتن ممکن نیست!</li>
              <li><strong>برق Micro-USB:</strong> فقط با کابل Micro-USB برد هم کامل کار می‌کند و نیازی به لحیم/سیم‌کشی کانکتور <span dir="ltr">5V IN</span> نیست (فقط هم‌زمان هر دو را نزنید).</li>
            </ul>
          </div>
        </div>
      </section>

      {/* Banner: Direct Answer to Turn 11 MQTT rc=5 Screenshot (image_48104867.png) */}
      <section className="bg-white border-2 border-rose-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-rose-600" />
          <h1 className="text-xl font-bold text-slate-900">
            حل فوری خطای جدید <span dir="ltr">MQTT rc=5</span> (<span dir="ltr">1 / 0000</span>) + محرمانگی ۱۰۰٪ مشتری در نسخه ۵
          </h1>
        </div>

        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 space-y-2.5 text-xs sm:text-sm text-rose-950 leading-7">
          <div className="font-bold text-base">
            ۱. چرا در عکس جدید کنسول باکس خطای <code className="font-mono bg-white px-1.5 rounded" dir="ltr">MQTT Connect Failed rc=5 (Wrong MQTT User/Pass!)</code> داد و قطع شد؟
          </div>
          <p>
            به فرم عکسی که فرستادید دقت کنید! شما برای اینکه یک رمز عبور ساده برای مشتری (<code className="font-mono bg-white px-1 rounded" dir="ltr">0000</code> با نام <code className="font-mono bg-white px-1 rounded" dir="ltr">1</code>) بگذارید، به اشتباه وارد صفحه داخلی باکس (<code className="font-mono bg-white px-1 rounded" dir="ltr">silentsho-01.local</code>) شدید و فیلدهای <strong>نام کاربری MQTT</strong> و <strong>رمز عبور MQTT</strong> را تغییر دادید به <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">1</code> و <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">0000</code>! در حالی که سرور اوبونتو شما فقط اتصال <code className="font-mono" dir="ltr">silentsho_admin</code> را می‌پذیرد و به همین خاطر با کد <code className="font-mono" dir="ltr">rc=5</code> اتصال باکس را رد کرد.
          </p>

          <div className="bg-emerald-50 border border-emerald-300 rounded-lg p-3 space-y-1.5 text-emerald-950">
            <div className="font-bold">راه‌حل ۱۰ ثانیه‌ای (همین الان بدون نیاز به کابل USB باکس دوباره وصل می‌شود!):</div>
            <ul className="list-disc pr-5 space-y-1">
              <li>
                در همان صفحه باز روی مرورگر شما (<code className="font-mono bg-white px-1 rounded" dir="ltr">http://silentsho-01.local</code> یا <code className="font-mono bg-white px-1 rounded" dir="ltr">192.168.1.106</code>):
                فیلد <strong>نام کاربری MQTT</strong> را برگردانید به <code className="font-mono font-bold bg-white border border-emerald-300 px-1.5 rounded" dir="ltr">silentsho_admin</code> و <strong>رمز عبور MQTT</strong> را بگذارید{' '}
                <code className="font-mono font-bold bg-white border border-emerald-300 px-1.5 rounded" dir="ltr">U8BPjDWzqPV4iG</code> و دکمه ذخیره را بزنید — بلافاصله باکس آنلاین می‌شود!
              </li>
              <li>
                <strong>رمز مشتری (<code className="font-mono" dir="ltr">0000</code>) را کجا بسازم؟</strong> داخل پنل وب سرور یعنی <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">http://{serverIp}:3000</code> وارد شوید (با <code className="font-mono" dir="ltr">admin</code>)، بروید به <strong>تب دوم («مدیریت کاربران»)</strong> و در فرم «ساخت کاربر مشتری جدید» رمز <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">0000</code> را برای مشتری بسازید (رمزهای ۴ کاراکتری کاملاً مجاز هستند!).
              </li>
            </ul>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="bg-white border border-rose-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">دیدن نام کاربری و رمز فعلی روی سرور (PuTTY)</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopySnippet(
                      'check-pass',
                      `node -e "const c=require('/opt/silentsho-server/creds.json');console.log('Username: admin | Password:',c.pass)"`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded cursor-pointer"
                >
                  {copiedCmdId === 'check-pass' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedCmdId === 'check-pass' ? 'کپی شد' : 'کپی دستور'}</span>
                </button>
              </div>
              <code className="block bg-slate-900 text-emerald-200 text-[11px] font-mono p-2 rounded overflow-x-auto" dir="ltr">
                node -e &quot;const c=require(&#39;/opt/silentsho-server/creds.json&#39;);console.log(&#39;Username: admin | Password:&#39;,c.pass)&quot;
              </code>
            </div>

            <div className="bg-white border border-rose-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">یا ریست رمز مدیر کل سرور به 123456</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopySnippet(
                      'reset-admin',
                      `node -e "const fs=require('fs'),c=require('crypto'),p='/opt/silentsho-server/state.json';const d=JSON.parse(fs.readFileSync(p,'utf8'));const s=c.randomBytes(16).toString('hex');d.users=d.users||{};d.users.admin=d.users.admin||{username:'admin',role:'admin',displayName:'Admin',assignedDevices:[],disabled:false};d.users.admin.passwordHash=s+':'+c.scryptSync('123456',s,64).toString('hex');fs.writeFileSync(p,JSON.stringify(d));console.log('New password set to 123456')" && pm2 restart silentsho-server`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded cursor-pointer"
                >
                  {copiedCmdId === 'reset-admin' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedCmdId === 'reset-admin' ? 'کپی شد' : 'کپی دستور ریست رمز'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded p-2 leading-5">
                رمز ورود <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">admin</code> را روی سرور فوراً به{' '}
                <code className="font-mono font-bold bg-white px-1 rounded" dir="ltr">123456</code> تنظیم و پنل را ریستارت می‌کند.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Section 2 & 3: Stealth Customer Isolation + Prefilled Saved Settings + Hotspot */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border-2 border-indigo-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-bold text-indigo-950 text-base">
            <Users className="w-5 h-5 text-indigo-700" />
            <h2>۲. محرمانگی ۱۰۰٪ برای مشتریان اقساطی (هیچ مشتری متوجه نمی‌شود!)</h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-700 leading-7">
            طبق درخواست شما، در <strong>SilentSho Pro نسخه ۵</strong> (و آپدیت جدید سرور) تمام ردپاهای سرور مرکزی، مدیریت کل و مکان‌یابی به‌طور کامل از دید مشتری پنهان شدند:
          </p>
          <ul className="list-disc pr-5 text-xs sm:text-sm text-slate-700 space-y-2 leading-7">
            <li>
              <strong>صفحه اصلی خود باکس (<code className="font-mono" dir="ltr">192.168.4.1</code> یا IP مودم):</strong> مشتری اگر با هات‌اسپات وصل شود فقط تنظیمات وای‌فای مودم، هات‌اسپات و نوع برق را می‌بیند؛ <strong>هیچ اثری از آی‌پی <code className="font-mono" dir="ltr">{serverIp}</code>، نام کاربری/رمز MQTT، لینک پنل مخفی یا گزارش مکان وجود ندارد!</strong>
            </li>
            <li>
              <strong>صفحه مخفی مهندسی شما (<code className="font-mono font-bold text-indigo-900" dir="ltr">/tech</code>):</strong> کافیست انتهای آدرس باکس عبارت <code className="font-mono bg-indigo-50 px-1 rounded" dir="ltr">/tech</code> را بزنید (مثلاً <code className="font-mono" dir="ltr">http://192.168.1.106/tech</code>) تا کل لاگ زنده با دکمه کپی، میلی‌ولت خام، تنظیمات سرور MQTT و آپدیت بی‌سیم (.bin) فقط برای شما باز شود.
            </li>
            <li>
              <strong>مشتریان بدون اطلاع از وجود سایت:</strong> در سایت سرور نیز برای اکانت‌های مشتری هیچ نقشه، دکمه GPS، آی‌پی یا هشدار جابه‌جایی نمایش داده نمی‌شود (حتی از JSON سرور حذف می‌شود). اگر هم نمی‌خواهید مشتری اصلاً آدرس سایت را بداند، فقط باکس را تحویل دهید و برای او اکانت سایت نسازید — تنها با همان وای‌فای محل کار کند!
            </li>
          </ul>
        </div>

        <div className="bg-white border-2 border-sky-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 font-bold text-sky-950 text-base">
            <Wifi className="w-5 h-5 text-sky-700" />
            <h2>۳. حفظ همیشگی تنظیمات (عدم تایپ مجدد وای‌فای) + تغییر نام و رمز هات‌اسپات</h2>
          </div>
          <p className="text-xs sm:text-sm text-slate-700 leading-7">
            در نسخه قبلی اگر در صفحه باکس تغییری می‌دادید، رمز وای‌فای مجدداً پر نمی‌شد یا وای‌فای قطع و وصل می‌شد. در <strong>نسخه ۵</strong> این مشکل کامل حل شد:
          </p>
          <ul className="list-disc pr-5 text-xs sm:text-sm text-slate-700 space-y-2 leading-7">
            <li>
              <strong>نمایش رمز و نام ذخیره‌شده:</strong> تمام فیلدهای ذخیره‌شده (از جمله <code className="font-mono" dir="ltr">wPass</code> و <code className="font-mono" dir="ltr">wSsid</code>) همیشه پس از ذخیره پر باقی می‌مانند تا مجبور به تایپ دوباره نباشید.
            </li>
            <li>
              <strong>فرم‌های کاملاً جداگانه:</strong> ذخیره هات‌اسپات، ذخیره تعداد فاز یا تغییر تنظیمات <code className="font-mono" dir="ltr">/tech</code> دیگر وای‌فای مودم را قطع نمی‌کنند!
            </li>
            <li>
              <strong>قانون WPA2 و دکمه نجات فراموشی رمز هات‌اسپات:</strong> رمز هات‌اسپات باید خالی (باز) یا حداقل ۸ کاراکتر باشد. نگه‌داشتن دکمه <strong>BOOT (GPIO0)</strong> به مدت <strong>۳ ثانیه</strong> = پاک کردن وای‌فای مودم؛ <strong>۷ ثانیه</strong> = ریست هات‌اسپات به <code className="font-mono" dir="ltr">SilentSho-Pro-Setup</code> بدون رمز.
            </li>
          </ul>
        </div>
      </section>

      {/* Section 4: Instant First Location Capture & Confidential Legal Dossier */}
      <section className="bg-white border-2 border-emerald-300 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 font-bold text-emerald-950 text-base">
          <MapPin className="w-5 h-5 text-emerald-700" />
          <h2>۴. ثبت فوری موقعیت در ۱.۵ ثانیه اول اتصال + پرونده مستند حقوقی (فقط در پنل مدیر)</h2>
        </div>
        <p className="text-xs sm:text-sm text-slate-700 leading-7">
          در نسخه ۵، بلافاصله در همان ۱.۵ ثانیه اولی که برد به وای‌فای مشتری وصل شد (حتی قبل از اسکن ماینرها) موقعیت اولیه با ۵ روش به‌صورت <strong>صددرصد مخفی</strong> روی سرور شما ثبت می‌شود و در صورت ناموفق بودن هر ۱۰ ثانیه تلاش می‌کند تا قطعی شود:
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs leading-6">
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3 space-y-1">
            <div className="font-bold text-emerald-950">ثبت آنی اولین اتصال + سابقه زمان‌دار</div>
            <p className="text-slate-700">
              سرور زمان دقیق <strong>اولین ثبت (<span dir="ltr">First Seen</span>)</strong>، IP عمومی اینترنت، اپراتور (مخابرات/شاتل/ایرانسل...)، شهر، مک‌آدرس مودم (<span dir="ltr">BSSID</span>) و تا ۸ وای‌فای اطراف را در تاریخچه حقوقی ذخیره می‌کند.
            </p>
          </div>
          <div className="bg-indigo-50/80 border border-indigo-200 rounded-lg p-3 space-y-1">
            <div className="font-bold text-indigo-950">پرونده مستند برای پیگرد اقساط معوق</div>
            <p className="text-slate-700">
              در پنل ادمین کنار هر باکس دکمه <strong>«کپی گزارش مستند مکان (حقوقی)»</strong> اضافه شده که کل سوابق زمان‌دار، IPها، مشخصات مشتری، مک مودم و لینک گوگل‌مپ را یک‌جا آماده پرینت/ارسال به مراجع قانونی می‌کند.
            </p>
          </div>
          <div className="bg-sky-50/80 border border-sky-200 rounded-lg p-3 space-y-1">
            <div className="font-bold text-sky-950">دقت ۲۰ تا ۵۰ متری + آپدیت بی‌سیم همین باکس</div>
            <p className="text-slate-700">
              <strong>۱)</strong> اول در صفحه <code className="font-mono" dir="ltr">silentsho-01.local</code> رمز MQTT را بگذارید <code className="font-mono font-bold" dir="ltr">silentsho_admin / U8BPjDWzqPV4iG</code> تا آنلاین شود.{' '}
              <strong>۲)</strong> از <code className="font-mono" dir="ltr">Sketch → Export Compiled Binary</code> فایل <code className="font-mono" dir="ltr">.bin</code> نسخه ۵ پایین را ساخته و بدون کابل از همین صفحه محلی آپلود کنید!
            </p>
          </div>
        </div>
      </section>

      {/* Section 5: Hardware Reading Reminder (from live screenshots) */}
      <section className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
        <div className="flex items-center gap-2 font-bold text-slate-900 text-sm sm:text-base">
          <Activity className="w-4 h-4 text-rose-600" />
          <h2>۵. یادآوری وضعیت سخت‌افزاری فعلی برد شما (از لاگ عکس قبلی)</h2>
        </div>
        <p className="text-xs text-slate-700 leading-6">
          در لاگ کنسول <code className="font-mono bg-white px-1 rounded" dir="ltr">192.168.1.106</code> شما: <code className="font-mono bg-white px-1 rounded" dir="ltr">ADC خام: G34=142mV / G35=146mV / G32=264mV</code> بود و <code className="font-mono bg-white px-1 rounded" dir="ltr">DS18B20</code> پیدا نشده بود؛ هر وقت ماژول‌های <code className="font-mono" dir="ltr">ZMPT101B</code> و مقاومت‌های <code className="font-mono" dir="ltr">4.7kΩ</code> را کامل بستید، با دکمه <strong>«کپی کامل لاگ»</strong> لاگ جدید را بفرستید تا ببینیم نقطه وسط حدود <code className="font-mono text-emerald-700 font-bold" dir="ltr">~1250 mV</code> ثبت شده است.
        </p>
      </section>

      {/* Answer 5: Arduino Settings Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center gap-2">
          <Sliders className="w-4 h-4 text-sky-700" />
          <h2 className="text-base font-bold text-slate-900">
            ۶. تنظیمات منوی Tools در Arduino IDE برای آپلود نسخه ۵
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-700">
                <th className="py-3 px-4">گزینه منوی Tools</th>
                <th className="py-3 px-4">مقدار استاندارد و صحیح</th>
                <th className="py-3 px-4">وضعیت</th>
                <th className="py-3 px-4">توضیح</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
              {arduinoSettings.map((row) => (
                <tr key={row.name} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-4 font-mono font-bold text-slate-900 whitespace-nowrap" dir="ltr">
                    {row.name}
                  </td>
                  <td
                    className="py-2.5 px-4 font-mono text-sky-900 whitespace-nowrap"
                    dir={row.ltrValue === false ? 'rtl' : 'ltr'}
                  >
                    {row.value}
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-bold ${
                        row.ok ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {row.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                      {row.status}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-slate-600 leading-6">{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* LED Status Guide */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 font-bold text-slate-900 text-base">
          <Lightbulb className="w-5 h-5 text-sky-600" />
          <h2>۷. راهنمای چشمک چراغ آبی روی برد (GPIO2)</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {ledPatterns.map((item) => (
            <div key={item.pattern} className="border border-slate-200 bg-slate-50 rounded-lg p-3 space-y-1">
              <div className="text-xs font-bold text-sky-900">{item.pattern}</div>
              <div className="text-xs text-slate-700 leading-5">{item.meaning}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Full Updated Code Ready to Copy */}
      <section className="bg-white border-2 border-emerald-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-emerald-100 bg-emerald-50/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-emerald-950">
              ۸. کد کامل و جدید SilentSho Pro v9 (ارتباط همیشه-آنلاین سرور + عیب‌یاب rc + درایور رله Hi-Z 2TY + تست ۶۰ ثانیه‌ای + ۴ وای‌فای)
            </h2>
            <p className="text-xs text-emerald-900 mt-1 leading-6">
              کل کد قبلی داخل Arduino IDE را پاک کنید (<span className="font-mono">Ctrl+A</span> و <span className="font-mono">Delete</span>)، دکمه <strong>«کپی کل کد کامل»</strong> را بزنید، داخل Arduino Paste کنید (<span className="font-mono">Ctrl+V</span>) و آپلود کنید (یا از <span className="font-mono" dir="ltr">Sketch → Export Compiled Binary</span> خروجی <span className="font-mono" dir="ltr">.bin</span> گرفته و بی‌سیم آپلود کنید).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              {copiedCode ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedCode ? 'کپی شد! در Arduino پیست کنید' : 'کپی کل کد کامل'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadIno}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>دانلود .ino</span>
            </button>
          </div>
        </div>
        <pre
          className="p-4 bg-slate-900 text-emerald-100 text-xs font-mono leading-6 overflow-x-auto max-h-[420px]"
          dir="ltr"
        >
          {fullCode}
        </pre>
      </section>
    </div>
  );
};
