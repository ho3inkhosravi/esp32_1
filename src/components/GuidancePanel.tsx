import React, { useEffect, useState } from 'react';
import { PhaseMode, VoltageSenseMode } from '../utils/wiringModel';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  FileCode2,
  Gauge,
  Globe,
  Lightbulb,
  RotateCcw,
  ShieldAlert,
  Wrench,
  XCircle,
} from 'lucide-react';

interface GuidancePanelProps {
  serverIp: string;
  mqttPort: number;
  mqttUser: string;
  mqttPass: string;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
}

type GuideTabId = 'answer' | 'quickstart' | 'ota_miner' | 'multimeter' | 'diag_led';
type FaultFilter = 'all' | 'solder' | 'damage' | 'ac';

interface BinItem {
  name: string;
  size: string;
  allowed: boolean;
  label: string;
  reason: string;
}

interface RcItem {
  rc: number;
  title: string;
  cause: string;
  fix: string;
  tone: 'emerald' | 'amber' | 'rose';
}

interface LedPattern {
  id: string;
  pattern: string;
  meaning: string;
  steps: { on: boolean; ms: number }[];
}

const CHECKLIST_STORAGE_KEY = 'silentsho_guide_checklist_v1';

const QUICKSTART_STEPS = [
  {
    id: 'hw',
    title: 'تست ایمن سخت‌افزار و پین‌هدرها',
    detail: 'قبل از اتصال برق ۲۲۰V، با مولتی‌متر (بوق/Ω و سپس فقط ۵V DC) نبود اتصالی بین 5V↔GND و سالم بودن پایه‌های ZMPT101B را تایید کنید.',
  },
  {
    id: 'partition',
    title: 'تنظیم پارتیشن Arduino IDE روی Minimal SPIFFS',
    detail: 'در مسیر Tools → Partition Scheme حتماً گزینه Minimal SPIFFS (1.9MB APP with OTA/190KB SPIFFS) را انتخاب کنید تا فضای کافی برای OTA باشد.',
  },
  {
    id: 'usb_flash',
    title: 'یک‌بار آپلود فریمور جدید با کابل USB',
    detail: 'کد واحد ESP32 (نسخه v9.6 با شناسه خودکار AUTO) را از تب «کدنویسی ESP32» کپی کرده و روی همه بردها آپلود کنید.',
  },
  {
    id: 'wifi',
    title: 'اتصال باکس به وای‌فای مودم',
    detail: 'به هات‌اسپات اختصاصی هر برد (SilentSho-XXXXXX) وصل شوید و از آدرس 192.168.4.1 نام و رمز مودم فارم را ذخیره کنید.',
  },
  {
    id: 'vps',
    title: 'اجرای اسکریپت به‌روزرسانی سرور VPS',
    detail: 'از تب «راه‌اندازی سرور»، اسکریپت آپدیت داشبورد را روی VPS اجرا کنید تا داشبورد جدید ماینر، فونت وزیر و راهنمای تب‌بندی‌شده فعال شوند.',
  },
  {
    id: 'calibrate',
    title: 'کالیبراسیون ولتاژ و تخصیص فاز ماینرها',
    detail: 'ولتاژ واقعی مولتی‌متر (یا ماینر دارای سنسور PSU) را برای کالیبره کردن بزنید و فاز (L1/L2/L3) هر ماینر را انتخاب کنید تا جمع آمپر فازها دقیق شود.',
  },
];

const BIN_FILES: BinItem[] = [
  {
    name: 'sketch_nov16a.ino.bin',
    size: '1,276 KB',
    allowed: true,
    label: 'مجاز و صحیح برای OTA',
    reason: 'این تنها فایل اصلی برنامه (App Image) است که هم در سرور VPS و هم در صفحه /tech باید آپلود شود. توجه: حتماً از پارتیشن Minimal SPIFFS (1.9MB) استفاده کنید.',
  },
  {
    name: 'sketch_nov16a.ino.merged.bin',
    size: '4,096 KB',
    allowed: false,
    label: 'ممنوع برای OTA (فقط USB)',
    reason: 'این فایل شامل بوت‌لودر + پارتیشن + برنامه به صورت یکجا (۴ مگابایت) است و برای فلش اولیه از طریق کابل USB / esptool ساخته شده؛ اگر با OTA فرستاده شود شکست می‌خورد.',
  },
  {
    name: 'sketch_nov16a.ino.bootloader.bin',
    size: '25 KB',
    allowed: false,
    label: 'ممنوع برای OTA',
    reason: 'فقط بوت‌لودر اولیه پردازنده ESP32 است و نباید جایگزین برنامه اصلی شود.',
  },
  {
    name: 'sketch_nov16a.ino.partitions.bin',
    size: '3 KB',
    allowed: false,
    label: 'ممنوع برای OTA',
    reason: 'فقط جدول تقسیم‌بندی حافظه فلش است و در OTA کاربردی ندارد.',
  },
  {
    name: 'boot_app0.bin',
    size: '8 KB',
    allowed: false,
    label: 'ممنوع برای OTA',
    reason: 'بایت انتخاب پارتیشن بوت است و صرفاً توسط کابل USB فلش می‌شود.',
  },
  {
    name: 'sketch_nov16a.ino_flashed.bin',
    size: '1,274 KB',
    allowed: false,
    label: 'ممنوع / اشتباه‌برانگیز',
    reason: 'کپی داخلی ابزار فلش است؛ همیشه فایل اصلی sketch_nov16a.ino.bin را انتخاب کنید.',
  },
];

const RC_CODES: RcItem[] = [
  {
    rc: 0,
    title: 'اتصال موفق (Connected)',
    cause: 'ESP32 با موفقیت به بروکر MQTT روی سرور VPS متصل است.',
    fix: 'نیازی به اقدام نیست؛ در صورت قطع لحظه‌ای، شمارنده drops را در /tech بررسی کنید.',
    tone: 'emerald',
  },
  {
    rc: -4,
    title: 'Timeout (عدم دریافت پاسخ)',
    cause: 'سیگنال وای‌فای ضعیف، پکت‌لاس، یا قفل بودن پورت ۱۸۸۳ در مسیر اینترنت.',
    fix: 'تست TCP پورت ۱۸۸۳ را از /tech بزنید و آنتن/فاصله مودم تا ESP32 را بررسی کنید.',
    tone: 'amber',
  },
  {
    rc: -3,
    title: 'Connection Lost (قطع وسط اتصال)',
    cause: 'اتصال برقرار شده بود ولی وسط کار قطع شد (معمولاً نوسان مودم یا برق ۵V).',
    fix: 'خازن 1000µF روی ریل 5V و پایداری آداپتور (≤1A واقعی) و کیفیت اینترنت را چک کنید.',
    tone: 'amber',
  },
  {
    rc: -2,
    title: 'Connect Failed (شکست TCP)',
    cause: 'فایروال VPS پورت 1883 را بسته، سرویس mosquitto خاموش است یا IP سرور اشتباه است.',
    fix: 'روی VPS با دستور systemctl is-active mosquitto و ss -tlnp باز بودن پورت 1883 را بررسی کنید.',
    tone: 'rose',
  },
  {
    rc: -1,
    title: 'Disconnected',
    cause: 'کلاینت MQTT هنوز یا مجدداً متصل نشده است.',
    fix: 'چند ثانیه صبر کنید؛ ESP32 به‌صورت خودکار با backoff دوباره تلاش می‌کند.',
    tone: 'amber',
  },
  {
    rc: 1,
    title: 'نسخه پروتکل نامعتبر',
    cause: 'نسخه پروتکل MQTT توسط بروکر پشتیبانی نمی‌شود.',
    fix: 'فریمور SilentSho Pro را مجدداً با نسخه v9.6 فلش کنید.',
    tone: 'rose',
  },
  {
    rc: 2,
    title: 'شناسه کلاینت رد شد (Bad Client ID)',
    cause: 'بروکر MQTT شناسه deviceId را قبول نکرده است.',
    fix: 'مطمئن شوید deviceId فقط حروف انگلیسی، عدد و خط تیره است.',
    tone: 'rose',
  },
  {
    rc: 3,
    title: 'سرور MQTT در دسترس نیست',
    cause: 'سرویس mosquitto موقتاً از دسترس خارج است.',
    fix: 'سرویس را با systemctl restart mosquitto روی سرور بررسی/ریستارت کنید.',
    tone: 'rose',
  },
  {
    rc: 4,
    title: 'نام کاربری یا رمز اشتباه',
    cause: 'mqttUser / mqttPass داخل کد ESP32 با creds.json روی سرور یکی نیست.',
    fix: 'مقادیر /opt/silentsho-server/creds.json را با کد ESP32 تطبیق دهید.',
    tone: 'rose',
  },
  {
    rc: 5,
    title: 'عدم مجوز دسترسی (Unauthorized)',
    cause: 'سرویس mosquitto احراز هویت را رد کرده است.',
    fix: 'نام کاربری و رمز بروکر MQTT را در creds.json و کد ESP32 دوباره تنظیم و آپلود کنید.',
    tone: 'rose',
  },
];

const LED_PATTERNS: LedPattern[] = [
  {
    id: 'ap',
    pattern: 'چشمک سریع پیوسته (۰.۲ ثانیه)',
    meaning: 'منتظر تنظیم وای‌فای — به SilentSho-Pro-Setup وصل شوید (192.168.4.1).',
    steps: [
      { on: true, ms: 200 },
      { on: false, ms: 200 },
    ],
  },
  {
    id: 'wifi',
    pattern: '۳ چشمک سریع + مکث',
    meaning: 'در حال اتصال به مودم وای‌فای.',
    steps: [
      { on: true, ms: 120 },
      { on: false, ms: 120 },
      { on: true, ms: 120 },
      { on: false, ms: 120 },
      { on: true, ms: 120 },
      { on: false, ms: 900 },
    ],
  },
  {
    id: 'mqtt',
    pattern: '۲ چشمک کوتاه + مکث',
    meaning: 'وای‌فای وصل است ولی MQTT متصل نیست (تست TCP/کد rc در /tech).',
    steps: [
      { on: true, ms: 150 },
      { on: false, ms: 150 },
      { on: true, ms: 150 },
      { on: false, ms: 950 },
    ],
  },
  {
    id: 'volt',
    pattern: '۴ چشمک متوالی تند',
    meaning: 'قفل حفاظت ولتاژ یا قطع فاز (L1/L2/L3).',
    steps: [
      { on: true, ms: 110 },
      { on: false, ms: 110 },
      { on: true, ms: 110 },
      { on: false, ms: 110 },
      { on: true, ms: 110 },
      { on: false, ms: 110 },
      { on: true, ms: 110 },
      { on: false, ms: 800 },
    ],
  },
  {
    id: 'temp',
    pattern: '۱ ثانیه روشن / ۱ ثانیه خاموش',
    meaning: 'قفل حفاظت دما فعال شده است.',
    steps: [
      { on: true, ms: 1000 },
      { on: false, ms: 1000 },
    ],
  },
  {
    id: 'ok_on',
    pattern: 'روشن ثابت (پالس خاموش کوتاه)',
    meaning: 'آنلاین و نرمال — رله (G23) روشن.',
    steps: [
      { on: true, ms: 1600 },
      { on: false, ms: 120 },
    ],
  },
  {
    id: 'ok_off',
    pattern: 'خاموش (تک‌چشمک هر ۲ ثانیه)',
    meaning: 'آنلاین و نرمال — رله (G23) خاموش.',
    steps: [
      { on: true, ms: 120 },
      { on: false, ms: 1880 },
    ],
  },
];

const FAULT_TABLE: {
  reading: string;
  meaning: string;
  fix: string;
  tone: 'rose' | 'amber' | 'indigo';
  cat: Exclude<FaultFilter, 'all'>;
}[] = [
  {
    reading: 'بوق بین VCC و GND می‌زند (یا < 50Ω)',
    meaning: 'اتصالی مستقیم روی پین‌هدر یا برد (یا سوختن آی‌سی LM358 روی ماژول)',
    fix: 'لحیم بین پایه‌های 5V و GND و زیر پین‌هدر را بررسی کنید؛ اگر فقط با جدا کردن ماژول رفع شد، ماژول سوخته است.',
    tone: 'rose',
    cat: 'damage',
  },
  {
    reading: 'روی پایه VCC خود ماژول 0V (نه 5V)',
    meaning: 'لحیم سرد یا قطعی پین‌هدر تغذیه +5V یا GND',
    fix: 'پراپ مشکی را مستقیم روی GND خود ESP32 بگذارید و پایه VCC و GND خود برد ZMPT را تست و دوباره لحیم کنید.',
    tone: 'rose',
    cat: 'solder',
  },
  {
    reading: 'OUT ماژول = ~0V یا ~5V (بی‌برق 220V)',
    meaning: 'آی‌سی تقویت‌کننده LM358 یا پتانسیومتر/رگولاتور ماژول معیوب است',
    fix: 'اگر با رسیدن 5V و GND، خروجی OUT بدون 220V حدود 2.4–2.5V نباشد، خود ماژول ZMPT خراب است.',
    tone: 'rose',
    cat: 'damage',
  },
  {
    reading: 'OUT ماژول ≈ 2.45V ولی پایه G34/G35/G32 = ~0V',
    meaning: 'قطعی پین‌هدر OUT، مسیر مس، یا مقاومت بالایی 4.7kΩ (سری)',
    fix: 'در حالت برق قطع و رنج مقاومت (20kΩ)، از پایه OUT ماژول تا پایه G34/G35/G32 باید ≈ 4.7kΩ بخوانید.',
    tone: 'amber',
    cat: 'solder',
  },
  {
    reading: 'پایه G34/G35/G32 = ~2.45V (نه ~1.25V)',
    meaning: 'مقاومت پایینی 4.7kΩ به GND قطع یا لحیم سرد است',
    fix: 'در حالت برق قطع، از پایه G34/G35/G32 تا GND باید ≈ 4.7kΩ بخوانید؛ لحیم مقاومت پایینی را اصلاح کنید.',
    tone: 'amber',
    cat: 'solder',
  },
  {
    reading: 'مقاومت L و N روی ماژول = OL (بی‌نهایت) یا قطع',
    meaning: 'لحیم سرد پین‌هدر 220V، یا سوختن مقاومت ورودی 820kΩ / سیم‌پیچ ترانس در جرقه قبلی',
    fix: 'پین‌هدر L/N و لحیم‌های آن را چک کنید؛ در ماژول سالم بین L و N (بی‌برق) باید حدود ~820kΩ دیده شود.',
    tone: 'rose',
    cat: 'damage',
  },
  {
    reading: 'DC روی پایه ESP ≈ 1.25V ولی با 220V مقدار AC (mV) ≈ 0 است',
    meaning: 'ولتاژ 220V به L/N ماژول نمی‌رسد، پتانسیومتر روی صفر است یا ترانس ماژول آسیب دیده',
    fix: 'پتانسیومتر آبی را آهسته بچرخانید، رسیدن 220V به پایه‌های L و N خود ماژول (با لامپ سری!) را چک کنید و vrmsMv را در /tech ببینید.',
    tone: 'indigo',
    cat: 'ac',
  },
];

export const GuidancePanel: React.FC<GuidancePanelProps> = ({ serverIp }) => {
  const [activeTab, setActiveTab] = useState<GuideTabId>('answer');
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);
  const [selectedBin, setSelectedBin] = useState<string>(BIN_FILES[0].name);
  const [meterStep, setMeterStep] = useState<0 | 1 | 2>(0);
  const [faultFilter, setFaultFilter] = useState<FaultFilter>('all');
  const [selectedRc, setSelectedRc] = useState<number>(-4);
  const [selectedLedId, setSelectedLedId] = useState<string>(LED_PATTERNS[0].id);
  const [ledOn, setLedOn] = useState<boolean>(false);

  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(CHECKLIST_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(CHECKLIST_STORAGE_KEY, JSON.stringify(checkedSteps));
    } catch {
      // ignore storage errors
    }
  }, [checkedSteps]);

  useEffect(() => {
    const pattern = LED_PATTERNS.find((p) => p.id === selectedLedId) || LED_PATTERNS[0];
    let idx = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const tick = () => {
      if (cancelled) return;
      const step = pattern.steps[idx % pattern.steps.length];
      setLedOn(step.on);
      idx += 1;
      timer = setTimeout(tick, step.ms);
    };
    tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [selectedLedId]);

  const handleCopySnippet = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCmdId(id);
      setTimeout(() => setCopiedCmdId(null), 2200);
    } catch {
      // ignore clipboard error
    }
  };

  const toggleChecklist = (id: string) => {
    setCheckedSteps((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const completedCount = QUICKSTART_STEPS.filter((s) => checkedSteps[s.id]).length;
  const completedPct = Math.round((completedCount / QUICKSTART_STEPS.length) * 100);
  const activeBin = BIN_FILES.find((b) => b.name === selectedBin) || BIN_FILES[0];
  const activeRc = RC_CODES.find((r) => r.rc === selectedRc) || RC_CODES[0];
  const activeLed = LED_PATTERNS.find((p) => p.id === selectedLedId) || LED_PATTERNS[0];
  const visibleFaults =
    faultFilter === 'all' ? FAULT_TABLE : FAULT_TABLE.filter((f) => f.cat === faultFilter);

  const tabs: { id: GuideTabId; label: string; icon: React.ReactNode }[] = [
    { id: 'answer', label: 'پاسخ فنی فعلی', icon: <Globe className="w-4 h-4 shrink-0" /> },
    { id: 'quickstart', label: 'شروع سریع (تعاملی)', icon: <CheckCircle2 className="w-4 h-4 shrink-0" /> },
    { id: 'ota_miner', label: 'فایل‌ها، OTA و ماینر', icon: <FileCode2 className="w-4 h-4 shrink-0" /> },
    { id: 'multimeter', label: 'تست مولتی‌متر و سخت‌افزار', icon: <Wrench className="w-4 h-4 shrink-0" /> },
    { id: 'diag_led', label: 'عیب‌یابی خطاها و LED', icon: <Lightbulb className="w-4 h-4 shrink-0" /> },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-4" dir="rtl">
      {/* Header + Clean Topic Tabs */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-5 h-5 text-sky-700 shrink-0" />
            <div>
              <h1 className="text-base sm:text-lg font-extrabold text-slate-900">
                مرکز پاسخ‌ها، آموزش تعاملی و عیب‌یابی SilentSho Pro
              </h1>
              <p className="text-xs text-slate-500">
                مباحث به صورت مجزا و مرتب تب‌بندی شده‌اند تا هیچ مطلبی با هم قاطی نشود.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold text-sky-900 bg-sky-50 border border-sky-200 px-3 py-1 rounded-lg whitespace-nowrap shrink-0">
            مرجع اصلی ارتباط و آموزش
          </span>
        </div>

        <nav className="flex flex-wrap gap-2 pt-1" role="tablist">
          {tabs.map((t) => {
            const isActive = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs sm:text-sm font-bold border transition cursor-pointer ${
                  isActive
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* TAB 1: Current Technical Answer */}
      {activeTab === 'answer' && (
        <section className="space-y-4">
          <div className="bg-white border-2 border-emerald-600 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-emerald-100 pb-3">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                پاسخ نسخه <span className="inline-block font-mono text-base" dir="ltr">v9.13</span> — رفع ریشه‌ای مشکل اسکن و نمایش ماینرها روی سرور (اسکنر سریع موازی + IP دستی / سابنت اضافی)
              </h2>
              <span className="text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
                نسخه فعلی v9.13
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs sm:text-sm leading-7">
              <div className="bg-rose-50 border border-rose-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-rose-950">۱) ۵ باگ واقعی که باعث می‌شد ماینرها دیده نشوند</div>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li><strong>قطع‌شدن اسکن در نوسان MQTT و پاک‌شدن لیست:</strong> در نسخه‌های قبلی با یک قطع لحظه‌ای MQTT اسکن نصفه‌کاره متوقف می‌شد، ولی همچنان لیست خالی روی سرور ثبت و تا <strong>۳ دقیقه</strong> اسکن بعدی قفل می‌شد.</li>
                  <li><strong>اسکن تک‌به‌تک کند (~۸۰ تا ۱۲۰ ثانیه) با تایم‌اوت کوتاه <code className="font-mono bg-white px-1 rounded" dir="ltr">120ms</code>:</strong> ماینرهای شلوغ (به‌ویژه Whatsminer M30/M50/M61 روی وای‌فای/اکسس‌پوینت) دیرتر پاسخ می‌دهند و از قلم می‌افتادند؛ همچنین داخل <code className="font-mono bg-white px-1 rounded" dir="ltr">inspectMiner</code> پورت‌ها دوباره از صفر تست می‌شدند.</li>
                  <li><strong>محدودبودن به فقط سابنت <code className="font-mono bg-white px-1 rounded" dir="ltr">/24</code> خود ESP32:</strong> سابنت‌ماسک شبکه (<code className="font-mono bg-white px-1 rounded" dir="ltr">/23</code>، <code className="font-mono bg-white px-1 rounded" dir="ltr">/22</code>) و IP یا سابنت‌های دیگر (مثلاً مودم <code className="font-mono bg-white px-1 rounded" dir="ltr">192.168.1.x</code> و ماینرها <code className="font-mono bg-white px-1 rounded" dir="ltr">192.168.0.x</code>) اسکن نمی‌شدند.</li>
                  <li><strong>ارسال بی‌صدای لیست غنی به سرور:</strong> تابع <code className="font-mono bg-white px-1 rounded" dir="ltr">postRichMinersToServer</code> کد خطای HTTP/ریدایرکت <code className="font-mono bg-white px-1 rounded" dir="ltr">308</code> را بررسی یا لاگ نمی‌کرد.</li>
                </ul>
              </div>

              <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-emerald-950">۲) چه اصلاحی در v9.13 انجام شد؟</div>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li><strong>اسکنر موازی غیرمسدودکننده (<code className="font-mono bg-white px-1 rounded" dir="ltr">probePortsBatch</code>):</strong> بررسی هم‌زمان ۸ سوکت با تایم‌اوت واقعی‌تر (<code className="font-mono bg-white px-1 rounded" dir="ltr">340ms</code> برای <code className="font-mono bg-white px-1 rounded" dir="ltr">4028</code>) و حفظ کامل لیست قبلی هنگام قطعی لحظه‌ای وای‌فای/OTA.</li>
                  <li><strong>کادر «IP دستی ماینرها / سابنت اضافی» مستقیم در تب ماینرها:</strong> می‌توانید مثلاً <code className="font-mono bg-white px-1 rounded" dir="ltr">192.168.0.x,192.168.1.105</code> یا <code className="font-mono bg-white px-1 rounded" dir="ltr">192.168.1.100-150</code> را از سرور ذخیره و فوراً اسکن کنید.</li>
                  <li><strong>گزارش کامل پیشرفت و عیب‌یابی زنده:</strong> درصد اسکن، سابنت اسکن‌شده، تعداد میزبان‌های باز، IPهای باز بدون پاسخ کامل API، <code className="font-mono bg-white px-1 rounded" dir="ltr">Gateway/Mask</code>، و کد HTTP ارسال به سرور نمایش داده می‌شود.</li>
                  <li><strong>محافظت سمت سرور در برابر پاک‌شدن لیست:</strong> سرور دیگر هیچ‌گاه لیست موجود ماینرها را با آرایه خالی ناشی از اسکن ناقص پاک نمی‌کند (فقط پس از <code className="font-mono bg-white px-1 rounded" dir="ltr">scanComplete: true</code>).</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="bg-white border-2 border-sky-600 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-sky-100 pb-3">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                پاسخ نسخه <span className="inline-block font-mono text-base" dir="ltr">v9.12</span> — رفع خطای <span className="inline-block font-mono text-base" dir="ltr">HTTP 308</span> در آپدیت از راه دور (<span className="inline-block font-mono text-base" dir="ltr">OTA</span> ماژول‌های دست مشتری بدون کابل USB)
              </h2>
              <span className="text-xs font-bold bg-sky-100 text-sky-900 border border-sky-300 px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
                نسخه v9.12
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs sm:text-sm leading-7">
              <div className="bg-rose-50 border border-rose-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-rose-950">۱) چرا روی ماژول v9.10 خطای «کد خطای سرور: 308» داد؟</div>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li>کد <code className="font-mono bg-white px-1 rounded" dir="ltr">308 Permanent Redirect</code> از طرف فایل فریمور نیست؛ یک <strong>پروکسی/Nginx/Caddy یا فایروال شبکه</strong> بین باکس و سرور درخواست <code className="font-mono bg-white px-1 rounded" dir="ltr">http://</code> دانلود <code className="font-mono bg-white px-1 rounded" dir="ltr">.bin</code> را به آدرس دیگر (معمولاً <code className="font-mono bg-white px-1 rounded" dir="ltr">https://</code>) ریدایرکت کرده است.</li>
                  <li>فریمورهای قبلی (<code className="font-mono bg-white px-1 rounded" dir="ltr">v9.5..v9.10</code>) فقط با <code className="font-mono bg-white px-1 rounded" dir="ltr">HTTP</code> ساده دانلود می‌کنند و توان دنبال‌کردن ریدایرکت <code className="font-mono bg-white px-1 rounded" dir="ltr">308 → HTTPS</code> را نداشتند.</li>
                </ul>
              </div>

              <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-emerald-950">۲) چطور تمام ماژول‌های دست مشتری بدون کابل USB آپدیت می‌شوند؟</div>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li>در <strong>سرور v9.12</strong> (بدون دست‌زدن به <code className="font-mono bg-white px-1 rounded" dir="ltr">creds.json</code>)، سرور قبل از ارسال دستور دانلود، لینک را تست می‌کند (<code className="font-mono bg-white px-1 rounded" dir="ltr">probeOtaUrl</code>) و در صورت مشاهده <code className="font-mono bg-white px-1 rounded" dir="ltr">308</code> به‌طور خودکار از <strong>IP مستقیم سرور</strong> و مسیر آینه‌ای بدون پسوند <code className="font-mono bg-white px-1 rounded" dir="ltr">/fw/...</code> (با استریم مستقیم باینری و <code className="font-mono bg-white px-1 rounded" dir="ltr">Connection: close</code>) استفاده می‌کند.</li>
                  <li>از دکمه <strong>«تست لینک دانلود (عیب‌یابی 308)»</strong> در کارت بالای صفحه بزنید تا دقیقاً ببینید کدام مسیر <code className="font-mono bg-white px-1 rounded" dir="ltr">200 OK</code> و کدام مسیر <code className="font-mono bg-white px-1 rounded" dir="ltr">308 → Location</code> می‌دهد؛ سپس روی <strong>«ارسال مجدد»</strong> یا <strong>«ارسال مجدد با /fw/»</strong> بزنید. فریمور جدید <strong>v9.12</strong> هم خودش ریدایرکت <code className="font-mono bg-white px-1 rounded" dir="ltr">308/HTTPS</code> را دنبال می‌کند.</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="bg-white border-2 border-emerald-600 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-emerald-100 pb-3">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                پاسخ نسخه <span className="inline-block font-mono text-base" dir="ltr">v9.10</span> — چرا بلوتوث پیدا نمی‌شد + رفع غیرفعال بودن دکمه + پنل کامل ۵ تبی اپ <span className="inline-block font-mono text-base" dir="ltr">/app</span>
              </h2>
              <span className="text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
                نسخه v9.10
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs sm:text-sm leading-7">
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-amber-950">۱) چرا در بلوتوث گوشی و لپ‌تاپ چیزی پیدا نمی‌شد؟</div>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li><strong>دلیل اول (محدودیت سیستم‌عامل):</strong> بلوتوث برد ما از نوع کم‌مصرف <strong>BLE (Nordic UART)</strong> است نه بلوتوث صوتی/کلاسیک؛ تنظیمات عادی بلوتوث اندروید، آیفون و ویندوز دستگاه‌های BLE را <strong>مخفی</strong> می‌کنند! حتماً با اپ رایگان <strong><span className="font-mono" dir="ltr">nRF Connect</span></strong> یا <strong><span className="font-mono" dir="ltr">Serial Bluetooth Terminal</span> (تب <span className="font-mono" dir="ltr">Bluetooth LE</span>)</strong> اسکن کنید.</li>
                  <li><strong>دلیل دوم (باگ واقعی که در <span className="font-mono" dir="ltr">v9.10</span> برطرف شد):</strong> در نسخه قبلی، هم‌زمان قرار گرفتن <span className="font-mono" dir="ltr">Flags + UUID 128-bit + SilentSho-BLE-XXXXXX</span> از سقف <strong>۳۱ بایت</strong> بسته تبلیغاتی BLE سرریز می‌شد. در <span className="font-mono" dir="ltr">v9.10</span> بسته تبلیغاتی به <span className="font-mono" dir="ltr">advData</span> (۲۱ بایت) و <span className="font-mono" dir="ltr">scanResp</span> (۲۲ بایت) تفکیک شد (هم در <strong>NimBLE</strong> و هم در <strong>Bluedroid</strong>).</li>
                </ul>
              </div>

              <div className="bg-sky-50 border border-sky-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-sky-950">۲) چرا دکمه بلوتوث در اپ <span className="font-mono" dir="ltr">/app</span> خاموش بود و پیغام آیفون نشان می‌داد؟</div>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li>مرورگر Chrome قابلیت <span className="font-mono" dir="ltr">Web Bluetooth</span> را روی آدرس غیرامن <code className="font-mono bg-white px-1 rounded" dir="ltr">http://{serverIp}:3000/app</code> غیرفعال می‌کند و فقط روی <strong>HTTPS</strong> باز می‌گذارد.</li>
                  <li>در <span className="font-mono" dir="ltr">v9.10</span> هشدار <strong>iOS Safari</strong> از هشدار <strong>HTTP بدون SSL</strong> کاملاً جدا شد تا روی اندروید/ویندوز پیام اشتباه آیفون نبینید.</li>
                  <li>برای کنترل بدون HTTPS، مستقیم از <span className="font-mono" dir="ltr">nRF Connect</span> یا <span className="font-mono" dir="ltr">Serial Bluetooth Terminal (LE)</span> دستور <code className="font-mono bg-white px-1 rounded" dir="ltr">STATUS</code> یا <code className="font-mono bg-white px-1 rounded" dir="ltr">ON 123456</code> بفرستید.</li>
                </ul>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-300 rounded-xl p-4 text-xs sm:text-sm leading-7 text-slate-800 space-y-1.5">
              <div className="font-extrabold text-slate-950">۳) ارتقای کامل اپلیکیشن موبایل مشتری (<span className="font-mono" dir="ltr">/app</span>) به ۵ تب حرفه‌ای + رفع ۲ باگ داده:</div>
              <p>
                علاوه بر اصلاح خواندن لیست ماینرها (<code className="font-mono bg-white px-1 rounded" dir="ltr">minersByDevice</code>) و تشخیص دقیق آنلاین/آفلاین (<code className="font-mono bg-white px-1 rounded" dir="ltr">status === 'online'</code>)، اپ موبایل حالا ۵ تب کامل و واکنش‌گرا دارد: <strong>۱) وضعیت</strong> (کنتاکتور، قفل‌ها، دما، توان، آمپر هر فاز و نمودار زنده)، <strong>۲) ماینرها</strong> (جستجو، فیلتر خطا، پایداری استخر، تخصیص فاز/وات دستی، Sleep/Wake/ریبوت)، <strong>۳) تنظیمات</strong> (حفاظت دما/ولتاژ، کالیبراسیون نرم‌افزاری، زمان‌بند روزانه/هفتگی/تاریخی)، <strong>۴) گزارش‌ها</strong> (نمودارهای SVG دما/ولتاژ/هش‌ریت، تاریخچه قطعی، رخدادها و کپی گزارش) و <strong>۵) اپ/بلوتوث</strong> (نصب اندروید/آیفون و کنترل کامل BLE).
              </p>
            </div>
          </div>

          <div className="bg-white border-2 border-indigo-600 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-indigo-100 pb-3">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                پاسخ نسخه <span className="inline-block font-mono text-base" dir="ltr">v9.9</span> — رفع خطای <span className="inline-block font-mono text-base" dir="ltr">text section exceeds</span> و اپلیکیشن مشتری (اندروید و آیفون)
              </h2>
              <span className="text-xs font-bold bg-indigo-100 text-indigo-900 border border-indigo-300 px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
                نسخه v9.9
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs sm:text-sm leading-7">
              <div className="bg-rose-50 border border-rose-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-rose-950">۱) چرا خطای <span className="font-mono" dir="ltr">2010303 / 1966080 (102%)</span> داد؟</div>
                <p className="text-slate-800">
                  در هسته ESP32، کتابخانه بلوتوث پیش‌فرض (<strong>Bluedroid</strong>) به‌تنهایی حدود <strong>755 KB</strong> حجم اضافه کرد و کد را از <span className="font-mono" dir="ltr">1.25 MB (63%)</span> به <span className="font-mono" dir="ltr">2.01 MB (102%)</span> رساند (فقط ۴۴ KB بیشتر از سقف <span className="font-mono" dir="ltr">Minimal SPIFFS 1.9MB</span>).
                </p>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li><strong>راه‌حل پیشنهادی (بدون هیچ کتابخانه اضافه):</strong> حالت بلوتوث در تب «کدنویسی ESP32» اکنون روی <strong>«بدون بلوتوث (OFF)»</strong> پیش‌فرض است و با حجم <strong><span className="font-mono" dir="ltr">~1.25 MB (63%)</span></strong> فوری آپلود می‌شود (ریموت <span className="font-mono" dir="ltr">RF 433MHz</span> همچنان فعال است).</li>
                  <li><strong>اگر بلوتوث مستقیم گوشی هم می‌خواهید:</strong> گزینه <strong><span className="font-mono" dir="ltr">NimBLE</span></strong> را انتخاب و کتابخانه <span className="font-mono" dir="ltr">NimBLE-Arduino (v2.x by h2zero)</span> را نصب کنید تا حجم کل به <strong><span className="font-mono" dir="ltr">~1.48 MB (75%)</span></strong> برسد و همراه با OTA روی <span className="font-mono" dir="ltr">1.9MB</span> جا شود.</li>
                  <li><strong>نکته مهم از اسکرین‌شات شما:</strong> گزینه <span className="font-mono" dir="ltr">Erase All Flash Before Sketch Upload</span> را روی <strong><span className="font-mono" dir="ltr">Disabled</span></strong> بگذارید تا در آپدیت‌های بعدی، وای‌فای و کالیبراسیون ولتاژ مشتری پاک نشوند!</li>
                </ul>
              </div>

              <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 space-y-2">
                <div className="font-extrabold text-emerald-950">۲) اپلیکیشن مشتری (PWA) قابل نصب روی اندروید و آیفون!</div>
                <p className="text-slate-800">
                  در سرور <span className="font-mono" dir="ltr">v9.9</span> یک <strong>اپلیکیشن موبایل تمام‌صفحه</strong> با آدرس <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-emerald-200" dir="ltr">http://{serverIp}:3000/app</code> (شامل آیکون‌های PNG واقعی، مانیفست و <span className="font-mono" dir="ltr">sw.js</span>) ساخته شد که مشتری با نام کاربری و رمز باکس وارد می‌شود:
                </p>
                <ul className="list-disc pr-4 text-slate-800 space-y-1">
                  <li><strong>نصب روی اندروید (Chrome):</strong> دکمه «نصب اپلیکیشن» داخل اپ (یا منوی سه‌نقطه ← <span className="font-mono" dir="ltr">Add to Home screen / Install app</span>).</li>
                  <li><strong>نصب روی آیفون (iOS Safari):</strong> دکمه <span className="font-mono" dir="ltr">Share ⎋</span> پایین Safari ← <strong><span className="font-mono" dir="ltr">Add to Home Screen</span></strong>.</li>
                  <li><strong>نکته صادقانه درباره بلوتوث روی آیفون:</strong> مرورگر Safari اپل به دلایل امنیتی اجازه <span className="font-mono" dir="ltr">Web Bluetooth</span> را نمی‌دهد! پس مشتری‌های آیفون از همین اپ تحت اینترنت (یا بدون اینترنت روی وای‌فای مستقیم باکس <span className="font-mono" dir="ltr">192.168.4.1</span>) کنترل کامل دارند، و در اندروید هم کنترل بلوتوث مستقیم داخل همین اپ <span className="font-mono" dir="ltr">/app</span> قرار داده شده است (برای باز شدن Web Bluetooth و نصب تک‌کلیک Chrome، یک دامنه HTTPS روی سرور فعال کنید).</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="bg-white border-2 border-sky-600 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-sky-100 pb-3">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                پاسخ کامل نسخه <span className="inline-block font-mono text-base" dir="ltr">v9.8</span> — آگهی دیوار، رفع خطای <span className="inline-block font-mono text-base" dir="ltr">COM27</span>، بلوتوث + ریموت RF و امکانات جدید داشبورد
              </h2>
              <span className="text-xs font-bold bg-sky-100 text-sky-900 border border-sky-300 px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
                نسخه v9.8
              </span>
            </div>

            {/* Ready-to-copy Divar Ad (without naming confidential insulation material) */}
            <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div className="font-extrabold text-emerald-950 text-sm">
                  ۱) متن آماده آگهی دیوار برای سایلنت باکس «سایلنت شو» (بدون افشای فرمول اختصاصی عایق)
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleCopySnippet(
                      'divar-ad',
                      `سایلنت باکس حرفه‌ای «سایلنت شو» | بی‌صدا، هوشمند، دو‌تکه و پرقدرت

اگر دنبال یک سایلنت باکس واقعی با مهندسی روز هستید و از مدل‌های بازاریِ پرصدا و تابلو برق‌های قدیمی خسته شده‌اید، این مدل دقیقاً برای شما ساخته شده است:

✅ عایق‌بندی صوتی نسل جدید (بدون فوم شانه‌تخم‌مرغی معمولی)
به‌جای فوم‌های معمولی و کم‌دوام بازار، از عایق صوتی چندلایه صنعتی با دانسیته بالا و روکش محافظ اختصاصی استفاده شده که جذب صدا، دوام حرارتی و تمیزی کار را چند پله بالاتر می‌برد.

✅ تابلو برق تمام‌هوشمند با مانیتورینگ از راه دور (نه فقط پیامکی!)
برخلاف مدل‌های رایج که فقط با پیامک خاموش/روشن می‌شوند و به ترموستات و کنترل‌فاز معمولی (سری N شیوا امواج) محدود هستند، در «سایلنت شو» کنترل کامل در دست شماست:
• مانیتورینگ زنده ولتاژ تک‌فاز/سه‌فاز، دما، وضعیت ماینرها، هش‌ریت و مصرف برق از طریق اینترنت و داشبورد اختصاصی
• کنترل محلی با بلوتوث گوشی (بدون نیاز به اینترنت) و ریموت بی‌سیم RF
• حفاظت هوشمند دما و ولتاژ و ریست/مدیریت از راه دور

✅ فن سانتریفیوژ (حلزونی) دور بالا با فشار استاتیک واقعی
به‌جای فن‌های اکسیال معمولی که پشت پد و کانال افت فشار می‌دهند، از فن سانتریفیوژ حلزونی پرقدرت برای تخلیه مطمئن هوای گرم استفاده شده است.

✅ پد سلولزی ۱۵ سانتی‌متری (دو تا سه برابر خنک‌تر از نمونه‌های بازاری)
پد سلولزی با ضخامت واقعی ۱۵ سانتی‌متر (در مقابل ۵ یا ۷.۵ سانتی‌متری رایج بازار) راندمان خنک‌کاری را به‌طور محسوسی افزایش می‌دهد.

✅ طراحی مینیمال و ساختار ۲ تکه برای جابه‌جایی آسان
بدنه مستحکم، شیک و کم‌جا که در دو تکه طراحی شده تا حمل‌ونقل و نصب آن در هر فضایی بسیار راحت باشد.

برای مشاهده جزئیات بیشتر، نمونه‌کارها و مشاوره، حتماً یک سر به سایت «سایلنت شو» بزنید!
پاسخگویی سریع در تماس و چت.`
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-emerald-950 bg-white border border-emerald-400 hover:bg-emerald-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  {copiedCmdId === 'divar-ad' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedCmdId === 'divar-ad' ? 'آگهی کپی شد!' : 'کپی متن آگهی دیوار'}</span>
                </button>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm leading-7 text-slate-800 bg-white/90 border border-emerald-200 rounded-lg p-3.5">
{`سایلنت باکس حرفه‌ای «سایلنت شو» | بی‌صدا، هوشمند، دو‌تکه و پرقدرت

اگر دنبال یک سایلنت باکس واقعی با مهندسی روز هستید و از مدل‌های بازاریِ پرصدا و تابلو برق‌های قدیمی خسته شده‌اید، این مدل دقیقاً برای شما ساخته شده است:

✅ عایق‌بندی صوتی نسل جدید (بدون فوم شانه‌تخم‌مرغی معمولی)
به‌جای فوم‌های معمولی و کم‌دوام بازار، از عایق صوتی چندلایه صنعتی با دانسیته بالا و روکش محافظ اختصاصی استفاده شده که جذب صدا، دوام حرارتی و تمیزی کار را چند پله بالاتر می‌برد.

✅ تابلو برق تمام‌هوشمند با مانیتورینگ از راه دور (نه فقط پیامکی!)
برخلاف مدل‌های رایج که فقط با پیامک خاموش/روشن می‌شوند و به ترموستات و کنترل‌فاز معمولی (سری N شیوا امواج) محدود هستند، در «سایلنت شو» کنترل کامل در دست شماست:
• مانیتورینگ زنده ولتاژ تک‌فاز/سه‌فاز، دما، وضعیت ماینرها، هش‌ریت و مصرف برق از طریق اینترنت و داشبورد اختصاصی
• کنترل محلی با بلوتوث گوشی (بدون نیاز به اینترنت) و ریموت بی‌سیم RF
• حفاظت هوشمند دما و ولتاژ و ریست/مدیریت از راه دور

✅ فن سانتریفیوژ (حلزونی) دور بالا با فشار استاتیک واقعی
به‌جای فن‌های اکسیال معمولی که پشت پد و کانال افت فشار می‌دهند، از فن سانتریفیوژ حلزونی پرقدرت برای تخلیه مطمئن هوای گرم استفاده شده است.

✅ پد سلولزی ۱۵ سانتی‌متری (دو تا سه برابر خنک‌تر از نمونه‌های بازاری)
پد سلولزی با ضخامت واقعی ۱۵ سانتی‌متر (در مقابل ۵ یا ۷.۵ سانتی‌متری رایج بازار) راندمان خنک‌کاری را به‌طور محسوسی افزایش می‌دهد.

✅ طراحی مینیمال و ساختار ۲ تکه برای جابه‌جایی آسان
بدنه مستحکم، شیک و کم‌جا که در دو تکه طراحی شده تا حمل‌ونقل و نصب آن در هر فضایی بسیار راحت باشد.

برای مشاهده جزئیات بیشتر، نمونه‌کارها و مشاوره، حتماً یک سر به سایت «سایلنت شو» بزنید!
پاسخگویی سریع در تماس و چت.`}
              </pre>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs sm:text-sm leading-7">
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-1.5">
                <div className="font-extrabold text-amber-950">۲) علت خطای آپلود Arduino IDE (<span className="font-mono" dir="ltr">COM27</span>)</div>
                <p className="text-slate-800">
                  <strong>کد شما کاملاً سالم کامپایل شده است</strong> (<span className="font-mono bg-white px-1 rounded" dir="ltr">1,254,795 bytes = 63%</span> از حافظه <span className="font-mono" dir="ltr">1,966,080 bytes</span>). خطای <span className="font-mono bg-white px-1 rounded" dir="ltr">Could not open COM27, the port is busy or doesn&apos;t exist</span> صرفاً مربوط به ارتباط پورت USB ویندوز است:
                </p>
                <ol className="list-decimal pr-4 text-slate-800 space-y-0.5">
                  <li>پنجره Serial Monitor، PuTTY یا نرم‌افزار دیگری که پورت COM را باز نگه داشته ببندید.</li>
                  <li>با یک <strong>کابل USB دیتادار</strong> (نه صرفاً شارژی) مستقیم به پورت USB پشت کیس/لپ‌تاپ وصل شوید.</li>
                  <li>در <span className="font-mono" dir="ltr">Device Manager → Ports (COM &amp; LPT)</span> شماره واقعی <span className="font-mono" dir="ltr">Silicon Labs CP210x</span> را چک کرده و همان را از <span className="font-mono" dir="ltr">Tools → Port</span> انتخاب کنید.</li>
                </ol>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
                <div className="font-extrabold text-slate-900">۳) کنترل با بلوتوث گوشی (BLE) و ریموت بی‌سیم <span className="font-mono" dir="ltr">RF 433MHz</span></div>
                <p className="text-slate-700">
                  هر دو قابلیت در تب «کدنویسی ESP32» نسخه <span className="font-mono" dir="ltr">v9.8</span> به‌صورت پیش‌فرض <strong>فعال</strong> شده‌اند (حجم کل با BLE حدود <span className="font-mono" dir="ltr">1.75MB</span> و قابل جاگذاری در <span className="font-mono" dir="ltr">Minimal SPIFFS 1.9MB</span>):
                </p>
                <ul className="list-disc pr-4 text-slate-700 space-y-0.5">
                  <li><strong>بلوتوث گوشی:</strong> با اپ <span className="font-mono" dir="ltr">nRF Connect</span> یا <span className="font-mono" dir="ltr">Serial Bluetooth Terminal</span> به <span className="font-mono" dir="ltr">SilentSho-XXXXXX</span> وصل شوید. فرمان‌ها با PIN (پیش‌فرض <span className="font-mono" dir="ltr">123456</span>): <span className="font-mono" dir="ltr">STATUS</span>، <span className="font-mono" dir="ltr">ON 123456</span>، <span className="font-mono" dir="ltr">OFF 123456</span>، <span className="font-mono" dir="ltr">TEST60 123456</span>، <span className="font-mono" dir="ltr">UNLOCK 123456</span>، <span className="font-mono" dir="ltr">REBOOT 123456</span> و <span className="font-mono" dir="ltr">HELP</span>. قفل دما و ولتاژ همچنان رعایت می‌شود.</li>
                  <li><strong>ریموت RF 433MHz:</strong> گیرنده <span className="font-mono" dir="ltr">RX480E / XY-MK-5V</span> (کد <span className="font-mono" dir="ltr">EV1527 / PT2262</span>) را به <span className="font-mono" dir="ltr">GPIO27</span> وصل کرده و تا ۴ دکمه روشن و ۴ دکمه خاموش را از بخش ۸ صفحه <span className="font-mono" dir="ltr">/tech</span> جفت‌سازی کنید.</li>
                </ul>
              </div>
            </div>

            <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-4 text-xs sm:text-sm leading-7 space-y-1.5">
              <div className="font-extrabold text-indigo-950">۴) سه قابلیت جدید اضافه شده به داشبورد ماینرها (سرور <span className="font-mono" dir="ltr">v9.8</span>):</div>
              <ul className="list-disc pr-5 text-slate-800 space-y-1">
                <li><strong>ارورهای دستگاه و تاریخچه خطاها:</strong> نمایش نشانگر قرمز <span className="font-mono" dir="ltr">ERR</span> در جدول اصلی و کارت اختصاصی «ارورها و تاریخچه خطاهای دستگاه» (به همراه خطاهای سخت‌افزاری HW و زمان رخداد) داخل داشبورد ماینر.</li>
                <li><strong>مدیریت ریست و ریبوت دستگاه:</strong> کارت اختصاصی در تب کنترل ماینر شامل «ریبوت کامل ماینر»، «راه‌اندازی مجدد نرم ماینینگ (<span className="font-mono" dir="ltr">Sleep → Wake</span>)»، و «ریبوت باکس ESP32 با حفظ برق ماینر (<span className="font-mono" dir="ltr">otaHold 300s</span>)».</li>
                <li><strong>مدت زمان اتصال پایدار به استخر بدون قطع و بدون ریجکت:</strong> شمارنده زنده کنار هر ماینر و کارت اختصاصی با نمایش اتصال پیوسته، زمان پاک بدون ریجکت، بهترین رکورد، و آخرین علت صفر شدن شمارنده (قطعی، ریجکت، ریبوت یا تغییر استخر).</li>
              </ul>
            </div>
          </div>

          <div className="bg-white border-2 border-emerald-600 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-emerald-100 pb-3">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                پاسخ کامل نسخه <span className="inline-block font-mono text-base" dir="ltr">v9.7</span> — رفع همه ۹ مورد اعلام‌شده قبلی
              </h2>
              <span className="text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300 px-2.5 py-1 rounded-lg whitespace-nowrap shrink-0">
                تکمیل شد
              </span>
            </div>

            <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 text-xs sm:text-sm leading-7 text-slate-900 space-y-2.5">
              <div className="font-extrabold text-emerald-950">۱) پاسخ مستقیم درباره کالیبراسیون ولتاژ از سرور (بدون پتانسیومتر):</div>
              <p className="text-slate-800">
                <strong>بله، کاملاً دقیق و دائمی کالیبره می‌شود و اصلاً نیازی به دست‌زدن به پتانسیومتر ندارید.</strong> اعدادی که در عکس دیدید (<span className="font-mono bg-white px-1 rounded" dir="ltr">L1: 216.7V rms=332.8mV sc=0.651</span> · <span className="font-mono bg-white px-1 rounded" dir="ltr">L2: 213.0V rms=330.3mV sc=0.645</span> · <span className="font-mono bg-white px-1 rounded" dir="ltr">L3: 213.8V rms=338.4mV sc=0.632</span>) دقیقاً نشان می‌دهد که برد در محدوده خطی ایده‌آل است و ضریب کالیبراسیون نرم‌افزاری (<span className="font-mono" dir="ltr">sc</span>) در حافظه ماندگار <span className="font-mono" dir="ltr">NVS</span> ذخیره شده و با خاموش/روشن شدن یا آپدیت فریمور از بین نمی‌رود. فقط کافیست عدد واقعی مولتی‌متر را وارد کنید تا هر ۳ فاز دقیق تنظیم شوند.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs sm:text-sm leading-7">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
                <div className="font-extrabold text-slate-900">۲) شناسایی کامل Whatsminer M30 / M50 / M61 و همه برندها</div>
                <p className="text-slate-700">
                  موتور اسکنر ESP32 ارتقا یافت: تایم‌اوت و تشخیص JSON روی پورت <span className="font-mono" dir="ltr">4028</span> اصلاح شد، اگر ماینر به دستور اول خطای <span className="font-mono" dir="ltr">invalid command</span> برگرداند دوباره با <span className="font-mono" dir="ltr">summary / pools / edevs / get_psu / get_miner_info / get_version / get_error_code</span> پرس‌وجو می‌کند، پورت <span className="font-mono" dir="ltr">443 HTTPS</span> و ریدایرکت‌های <span className="font-mono" dir="ltr">301/302/307/308/401</span> بررسی می‌شوند، و قطع لحظه‌ای MQTT اسکن دستی را لغو نمی‌کند. بالای جدول ماینرها هم نتیجه آخرین اسکن (ساب‌نت، تعداد پیدا‌شده و زمان اسکن) نمایش داده می‌شود.
                </p>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
                <div className="font-extrabold text-slate-900">۳) حل قطعی مشکل پرش و خروج فوری از لاگین</div>
                <p className="text-slate-700">
                  سه دلیل اصلی برطرف شد: نشست‌های ورود حالا به‌صورت اتمی در <span className="font-mono" dir="ltr">sessions.json</span> روی دیسک ذخیره می‌شوند (با عمر ۳۰ روز و بقای پس از ریستارت)، هدر <span className="font-mono" dir="ltr">Cache-Control: no-store</span> روی <span className="font-mono" dir="ltr">/api/me</span> و <span className="font-mono" dir="ltr">/api/login</span> و <span className="font-mono" dir="ltr">/api/state</span> گذاشته شد، و در کلاینت قفل <span className="font-mono" dir="ltr">authEpoch + loginInFlight</span> مانع از آن می‌شود که پاسخ قدیمی <span className="font-mono" dir="ltr">401</span> شما را دوباره بیرون بیندازد. سرور هم باید حتماً تک‌پروسه (<span className="font-mono" dir="ltr">-i 1</span>) در PM2 اجرا شود.
                </p>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
                <div className="font-extrabold text-slate-900">۴) طراحی مینیمال PCB جدید (<span className="font-mono" dir="ltr">138.0×84.0mm</span>) و PDF چهاربرده</div>
                <ul className="list-disc pr-4 space-y-1 text-slate-700">
                  <li>ابعاد برد از <span className="font-mono" dir="ltr">150×90.2mm</span> به <strong><span className="font-mono" dir="ltr">138.0×84.0mm</span></strong> (جداره <span className="font-mono" dir="ltr">76.5mm</span> + پیش‌آمدگی <span className="font-mono" dir="ltr">7.5mm</span>) کاهش یافت.</li>
                  <li>فاصله <span dir="ltr">ZMPT↔ZMPT</span> دقیقاً روی گام <strong><span className="font-mono" dir="ltr">22.5mm</span> (<span className="font-mono" dir="ltr">3.0mm</span> گپ)</strong> ثابت ماند و فقط فاصله <span dir="ltr">ZMPT#3</span> تا رله به <strong><span className="font-mono" dir="ltr">1.5mm</span></strong> کاهش یافت.</li>
                  <li>اسنابر 220V فشرده شد (<span dir="ltr">C_SNUB</span> عمودی، <span dir="ltr">R_SNUB</span> و <span dir="ltr">RV1 14D431K</span> مورب)، خازن <span dir="ltr">100nF</span> و سوراخ‌های اضافه جامپرهای تک‌لایه حذف شدند، و نام ترمینال‌ها روی <strong><span className="font-mono" dir="ltr">KF2EDGK / 2EDGRC 5.08mm</span></strong> ثبت شد.</li>
                  <li>خروجی PDF روی گوشه <strong>بالا-چپ A4</strong> تنظیم شده و <strong>۴ برد چرخانده‌شده (2×2)</strong> در یک برگ جا می‌گیرند.</li>
                </ul>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
                <div className="font-extrabold text-slate-900">۵) رله بی‌وقفه حین OTA، تب‌بندی ثابت، موقعیت و بایگانی نسخه‌ها</div>
                <ul className="list-disc pr-4 space-y-1 text-slate-700">
                  <li><strong>نگهداشت رله حین آپدیت/ریبوت (<span className="font-mono" dir="ltr">otaHold 300s</span>):</strong> کنتاکتور و ماینرها حین دانلود و فلش OTA و ریبوت روشن می‌مانند (مگر در قفل دمای بحرانی).</li>
                  <li><strong>داشبورد تب‌بندی‌شده اختصاصی هر باکس:</strong> ترتیب تب باکس‌ها الفبایی و ثابت شده (دیگر با آپدیت نمی‌پرد) و هر باکس ۵ تب داخلی تمیز (زنده، ماینرها، نمودار، تنظیمات، OTA) دارد. دکمه باز کردن قفل دما هم پرکنتراست و خوانا شده است.</li>
                  <li><strong>دقت موقعیت فقط برای ادمین:</strong> برچسب دقت (<span className="font-mono" dir="ltr">±۵ متر / ±۱۰ متر / حد شهر</span>) فقط در پنل ادمین نمایش داده می‌شود و صفحه مشتری کاملاً مخفی می‌ماند.</li>
                  <li><strong>بایگانی دائمی نسخه‌ها:</strong> فایل <span className="font-mono" dir="ltr">VERSION_HISTORY.md</span> در پروژه و پوشه <span className="font-mono" dir="ltr">firmware_archive/</span> + مدیریت نسخه‌ها در پنل ادمین سرور اضافه شدند.</li>
                </ul>
              </div>
            </div>

            <div className="bg-sky-50 border-2 border-sky-400 rounded-xl p-4 space-y-2 text-xs sm:text-sm leading-7">
              <div className="font-extrabold text-sky-950 text-sm">مراحل اجرای سریع روی سیستم شما:</div>
              <ol className="list-decimal pr-5 space-y-1 text-slate-800">
                <li><strong>آپدیت سرور VPS:</strong> از تب «راه‌اندازی سرور»، اسکریپت به‌روزرسانی <span className="font-mono" dir="ltr">v9.7</span> را اجرا کنید (خودکار با <span className="font-mono" dir="ltr">pm2 -i 1</span> اجرا و <span className="font-mono" dir="ltr">sessions.json</span> و <span className="font-mono" dir="ltr">firmware_archive</span> را می‌سازد).</li>
                <li><strong>آپلود فریمور <span className="font-mono" dir="ltr">v9.7</span> روی ESP32:</strong> از تب «کدنویسی ESP32» فایل <span className="font-mono" dir="ltr">.ino</span> را با پارتیشن <span className="font-mono" dir="ltr">Minimal SPIFFS (1.9MB)</span> بیلد کرده و فقط <span className="font-mono" dir="ltr">sketch_nov16a.ino.bin</span> را برای OTA بفرستید.</li>
                <li><strong>بررسی ماینرهای M30:</strong> پس از بالا آمدن برد، دکمه «اسکن مجدد تمام ماینرها» را بزنید و خط خلاصه اسکن (ساب‌نت، تعداد و زمان) را بالای جدول ببینید.</li>
              </ol>
            </div>

            <div className="bg-sky-50 border border-sky-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
              <span className="text-sky-950 font-medium">
                دستور بررسی زنده سرویس PM2 و پورت‌ها روی سرور VPS:
              </span>
              <button
                type="button"
                onClick={() => handleCopySnippet('pm2-logs', 'pm2 status && pm2 logs silentsho-server --lines 40 --nostream')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-bold text-sky-950 bg-white border border-sky-400 hover:bg-sky-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
              >
                {copiedCmdId === 'pm2-logs' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedCmdId === 'pm2-logs' ? 'کپی شد!' : 'کپی دستور لاگ سرور'}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: Interactive Quickstart Checklist */}
      {activeTab === 'quickstart' && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">چک‌لیست تعاملی راه‌اندازی گام‌به‌گام</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                هر مرحله را پس از انجام تیک بزنید؛ وضعیت پیشرفت در مرورگر شما ذخیره می‌شود.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-bold text-emerald-900 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-lg tabular-nums">
                {completedCount} از {QUICKSTART_STEPS.length} ({completedPct}٪)
              </span>
              <button
                type="button"
                onClick={() => setCheckedSteps({})}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>ریست</span>
              </button>
            </div>
          </div>

          <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${completedPct}%` }}
            />
          </div>

          <div className="space-y-2.5">
            {QUICKSTART_STEPS.map((step, idx) => {
              const done = Boolean(checkedSteps[step.id]);
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => toggleChecklist(step.id)}
                  className={`w-full text-right flex items-start gap-3 p-3.5 rounded-xl border transition cursor-pointer ${
                    done
                      ? 'bg-emerald-50/70 border-emerald-300'
                      : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <span
                    className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 border ${
                      done
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white text-slate-600 border-slate-300'
                    }`}
                  >
                    {done ? <Check className="w-3.5 h-3.5" /> : idx + 1}
                  </span>
                  <div className="space-y-0.5">
                    <div className={`text-sm font-bold ${done ? 'text-emerald-950 line-through' : 'text-slate-900'}`}>
                      {step.title}
                    </div>
                    <div className="text-xs text-slate-600 leading-6">{step.detail}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 3: Interactive .bin Checker, Surfaces & Calibration */}
      {activeTab === 'ota_miner' && (
        <section className="space-y-4">
          {/* Interactive .bin Checker */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="border-b border-slate-200 pb-3">
              <h2 className="text-base font-extrabold text-slate-900">
                بررسی تعاملی فایل‌های خروجی Arduino (<span className="inline-block font-mono text-sm" dir="ltr">.bin</span>) برای آپدیت بی‌سیم (OTA)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                روی نام هر فایل کلیک کنید تا ببینید آیا مجاز به آپلود از راه دور است یا خیر.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2">
                {BIN_FILES.map((file) => {
                  const selected = file.name === selectedBin;
                  return (
                    <button
                      key={file.name}
                      type="button"
                      onClick={() => setSelectedBin(file.name)}
                      className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border text-xs transition cursor-pointer ${
                        selected
                          ? file.allowed
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-950 font-bold'
                            : 'bg-rose-50 border-rose-500 text-rose-950 font-bold'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 font-mono" dir="ltr">
                        {file.allowed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        )}
                        {file.name}
                      </span>
                      <span className="font-mono text-[11px] bg-white border border-slate-200 px-2 py-0.5 rounded shrink-0" dir="ltr">
                        {file.size}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                className={`rounded-xl border-2 p-4 space-y-2 text-xs sm:text-sm leading-7 ${
                  activeBin.allowed
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                    : 'bg-rose-50 border-rose-500 text-rose-950'
                }`}
              >
                <div className="flex items-center gap-2 font-extrabold text-base">
                  {activeBin.allowed ? <CheckCircle2 className="w-5 h-5 text-emerald-700" /> : <XCircle className="w-5 h-5 text-rose-700" />}
                  <span>{activeBin.label}</span>
                </div>
                <div className="font-mono text-xs bg-white/80 border border-slate-200 rounded px-2.5 py-1 inline-block" dir="ltr">
                  {activeBin.name} ({activeBin.size})
                </div>
                <p className="text-slate-800">{activeBin.reason}</p>
              </div>
            </div>
          </div>

          {/* 4 Access Surfaces Comparison */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-base font-extrabold text-slate-900">تفاوت صفحات دسترسی سیستم</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                    <th className="py-2.5 px-3">صفحه / آدرس</th>
                    <th className="py-2.5 px-3">مخاطب</th>
                    <th className="py-2.5 px-3">کاربرد اصلی</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2.5 px-3 font-mono font-bold" dir="ltr">http://IP-ESP32/</td>
                    <td className="py-2.5 px-3">مشتری (مخفی و ساده)</td>
                    <td className="py-2.5 px-3">فقط تنظیم وای‌فای و نمایش وضعیت بدون افشای IP سرور، MQTT یا OTA.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-mono font-bold" dir="ltr">http://IP-ESP32/tech</td>
                    <td className="py-2.5 px-3">تکنسین (روی وای‌فای محلی)</td>
                    <td className="py-2.5 px-3">تست TCP پورت 1883، دیدن کد rc، کالیبره دستی و آپدیت بی‌سیم محلی (.ino.bin).</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-mono font-bold" dir="ltr">http://{serverIp}:3000/</td>
                    <td className="py-2.5 px-3">مدیریت و کاربری از راه دور</td>
                    <td className="py-2.5 px-3">کنترل کنتاکتور، حفاظت دما/ولتاژ، زمان‌بند، کالیبره از سرور، جمع آمپر فازها و OTA ابری.</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-mono font-bold" dir="ltr">/miner-viewer/باکس/IP</td>
                    <td className="py-2.5 px-3">مدیریت اختصاصی هر ماینر</td>
                    <td className="py-2.5 px-3">داشبورد ۵ تبی ماینر: هش‌ریت، هش‌بردها، فن‌ها، استخرها، فرمان‌ها و Raw 4028.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs leading-6">
            <div className="bg-sky-50/70 border border-sky-200 rounded-xl p-4 space-y-1.5">
              <div className="font-bold text-sky-950 text-sm">کالیبراسیون ولتاژ از سرور</div>
              <p className="text-slate-800">
                در کارت هر باکس می‌توانید ولتاژ دقیق مولتی‌متر را وارد کنید یا از منوی ماینرهایی که سنسور واقعی پاور (<span className="font-mono" dir="ltr">PSU</span>) دارند کالیبره بگیرید. سرور جلوی کالیبراسیون اشتباه از روی عدد خود ESP32 را می‌گیرد.
              </p>
            </div>
            <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-4 space-y-1.5">
              <div className="font-bold text-indigo-950 text-sm">مجموع آمپر مصرفی هر فاز</div>
              <p className="text-slate-800">
                در ستون «فاز برق» هر ماینر مشخص کنید روی <span className="font-mono" dir="ltr">L1 / L2 / L3</span> است. برای ماینرهای قدیمی بدون سنسور توان (مثل S9 استوک)، توان دستی (W) را وارد کنید تا جمع آمپر هر فاز دقیق محاسبه شود.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: Interactive Multimeter Wizard & Pin Map */}
      {activeTab === 'multimeter' && (
        <section className="space-y-4">
          <div className="bg-white border border-emerald-300 rounded-xl p-5 space-y-4">
            <div className="bg-rose-50 border border-rose-300 rounded-lg p-3.5 flex items-start gap-2.5 text-xs sm:text-sm text-rose-950 leading-6">
              <ShieldAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
              <div>
                <strong>هشدار ایمنی قبل از تست:</strong> تا پایان گام ۱ و ۲ هیچ برق ۲۲۰V به برد وصل نکنید. در گام ۳ نیز <strong>حتماً یک لامپ رشته‌ای ۶۰–۱۰۰W سری با سیم فاز</strong> ببندید و هر ناحیه سیاه‌شده/کربنی برد را با الکل تمیز کنید.
              </div>
            </div>

            {/* Step Wizard Selector */}
            <div className="flex flex-wrap gap-2">
              {[
                { idx: 0 as const, label: 'گام ۱: بی‌برق (بوق و Ω)' },
                { idx: 1 as const, label: 'گام ۲: فقط ۵V DC' },
                { idx: 2 as const, label: 'گام ۳: ۲۲۰V با لامپ سری' },
              ].map((s) => (
                <button
                  key={s.idx}
                  type="button"
                  onClick={() => setMeterStep(s.idx)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    meterStep === s.idx
                      ? 'bg-emerald-700 text-white border-emerald-700'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>

            {/* Active Step Card */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs sm:text-sm leading-7 space-y-3">
              {meterStep === 0 && (
                <>
                  <h3 className="font-extrabold text-slate-900">گام ۱ — تست با برق کاملاً قطع (Continuity / Ω)</h3>
                  <p className="text-slate-600 text-xs">بهتر است ESP32 را از سوکت خارج کنید تا فقط برد و ماژول‌ها تست شوند:</p>
                  <ul className="list-disc pr-5 space-y-1.5 text-xs text-slate-800">
                    <li>
                      هر پین‌هدر ماژول را نسبت به مس برد اصلی تست بوق بگیرید:
                      <div className="font-mono text-[11px] bg-white border border-slate-200 rounded p-2 mt-1" dir="ltr">
                        VCC → 5V rail (&lt; 1Ω · Beep) | GND → ESP GND (&lt; 1Ω · Beep) | L/N → AC IN (&lt; 1Ω · Beep)
                      </div>
                    </li>
                    <li>بین پایه‌های کناری <code className="font-mono" dir="ltr">VCC↔OUT</code>، <code className="font-mono" dir="ltr">OUT↔GND</code> و <code className="font-mono" dir="ltr">L↔N</code> نباید بوق بزند (روی L↔N سالم حدود ~820kΩ دیده می‌شود).</li>
                    <li>مقسم مقاومت <span className="font-mono" dir="ltr">4.7kΩ</span>: از OUT تا G34/G35/G32 و از G34/G35/G32 تا GND هر دو باید ≈ 4.7kΩ باشند.</li>
                  </ul>
                </>
              )}
              {meterStep === 1 && (
                <>
                  <h3 className="font-extrabold text-indigo-950">گام ۲ — فقط تغذیه ۵V وصل، ۲۲۰V قطع (رنج DC 20V)</h3>
                  <p className="text-slate-600 text-xs">پراپ مشکی ثابت روی GND برد ESP32 باشد و با پراپ قرمز این ۳ نقطه را اندازه بگیرید:</p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                    <div className="bg-white border border-indigo-200 rounded-lg p-3">
                      <div className="font-bold text-indigo-950">۱. VCC روی ماژول ZMPT</div>
                      <div className="font-mono font-bold text-emerald-700 mt-1" dir="ltr">4.8V – 5.2V DC</div>
                    </div>
                    <div className="bg-white border border-indigo-200 rounded-lg p-3">
                      <div className="font-bold text-indigo-950">۲. OUT روی ماژول ZMPT</div>
                      <div className="font-mono font-bold text-emerald-700 mt-1" dir="ltr">2.40V – 2.55V DC</div>
                    </div>
                    <div className="bg-white border border-indigo-200 rounded-lg p-3">
                      <div className="font-bold text-indigo-950">۳. پایه G34 / G35 / G32</div>
                      <div className="font-mono font-bold text-emerald-700 mt-1" dir="ltr">1.20V – 1.30V DC</div>
                    </div>
                  </div>
                  <p className="text-xs text-indigo-900">
                    <strong>تست طلایی پین‌هدر:</strong> حین نگاه به عدد مولتی‌متر، ماژول را آرام تکان دهید؛ پرش عدد نشانه لحیم سرد پین‌هدر است.
                  </p>
                </>
              )}
              {meterStep === 2 && (
                <>
                  <h3 className="font-extrabold text-amber-950">گام ۳ — تست ۲۲۰V ایمن با لامپ سری (رنج AC V)</h3>
                  <ul className="list-disc pr-5 space-y-1.5 text-xs text-slate-800">
                    <li>یک ماژول در هر بار را با لامپ رشته‌ای ۶۰–۱۰۰W سری به برق فاز-نول ۲۲۰V (نه دوفاز ۳۸۰V) وصل کنید.</li>
                    <li>بین L و N روی خود ماژول در رنج AC 750V باید <strong className="font-mono" dir="ltr">215–230V AC</strong> دیده شود (روشن ماندن کامل لامپ = اتصالی).</li>
                    <li>در رنج AC 2V/20V (پراپ مشکی روی GND): <span className="font-mono bg-white px-1.5 rounded" dir="ltr">OUT ≈ 0.55–0.85V</span> و <span className="font-mono bg-white px-1.5 rounded" dir="ltr">G34/G35/G32 ≈ 0.28–0.42V</span>.</li>
                    <li>در <span className="font-mono" dir="ltr">/tech</span> مقدار بی‌برق <span className="font-mono" dir="ltr">meanMv ≈ 1250</span> و با ۲۲۰V مقدار <span className="font-mono" dir="ltr">vrmsMv ≈ 300–350</span> خواهد بود.</li>
                  </ul>
                </>
              )}
              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={meterStep === 0}
                  onClick={() => setMeterStep((prev) => (prev > 0 ? ((prev - 1) as 0 | 1 | 2) : prev))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-white border border-slate-300 rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                  <span>گام قبلی</span>
                </button>
                <button
                  type="button"
                  disabled={meterStep === 2}
                  onClick={() => setMeterStep((prev) => (prev < 2 ? ((prev + 1) as 0 | 1 | 2) : prev))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-emerald-700 text-white rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <span>گام بعدی</span>
                  <ChevronLeft className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Filterable Symptom Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-bold text-slate-900">
                  <Activity className="w-4 h-4 text-emerald-700" />
                  <span>تشخیص سریع عیب از روی عدد مولتی‌متر</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'all' as const, label: 'همه' },
                    { id: 'solder' as const, label: 'لحیم سرد/قطعی' },
                    { id: 'damage' as const, label: 'اتصالی/آسیب ماژول' },
                    { id: 'ac' as const, label: 'ورودی AC' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFaultFilter(f.id)}
                      className={`px-2.5 py-1 text-[11px] font-bold rounded-md border cursor-pointer ${
                        faultFilter === f.id
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-300'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-700 font-bold">
                      <th className="py-2.5 px-3">خوانش مولتی‌متر</th>
                      <th className="py-2.5 px-3">علت دقیق</th>
                      <th className="py-2.5 px-3">اقدام اصلاحی</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleFaults.map((row) => (
                      <tr
                        key={row.reading}
                        className={
                          row.tone === 'rose'
                            ? 'bg-rose-50/40'
                            : row.tone === 'amber'
                            ? 'bg-amber-50/40'
                            : 'bg-indigo-50/30'
                        }
                      >
                        <td className="py-2.5 px-3 font-bold text-slate-900">{row.reading}</td>
                        <td className="py-2.5 px-3 text-slate-800">{row.meaning}</td>
                        <td className="py-2.5 px-3 text-slate-700 leading-5">{row.fix}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Quick Pin Map */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs leading-6">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm">
              <Gauge className="w-4 h-4 text-sky-700 shrink-0" />
              <span>نقشه سریع پایه‌های مهم ESP32 و ZMPT101B</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <div>
                <div className="font-bold text-slate-800">ماژول‌های ZMPT101B</div>
                <code className="font-mono text-[11px] bg-slate-50 px-2 py-1.5 rounded block mt-1 border border-slate-200" dir="ltr">
                  VCC(5V) | OUT(→4.7k→ADC) | GND | GND · L|N (220V)
                </code>
              </div>
              <div>
                <div className="font-bold text-slate-800">ردیف راست ESP32 (سمت RST)</div>
                <code className="font-mono text-[11px] bg-slate-50 px-2 py-1.5 rounded block mt-1 border border-slate-200" dir="ltr">
                  1:V5 · 6:GND · 13:G32(L3) · 14:G35(L2) · 15:G34(L1) · 19:3V3
                </code>
              </div>
              <div>
                <div className="font-bold text-slate-800">ردیف چپ ESP32 (سمت BOOT)</div>
                <code className="font-mono text-[11px] bg-slate-50 px-2 py-1.5 rounded block mt-1 border border-slate-200" dir="ltr">
                  5:G2(LED) · 6:G0(BOOT) · 7:G4(Temp) · 13:GND · 18:G23(Relay)
                </code>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 5: Interactive MQTT rc Lookup & Blue LED Simulator */}
      {activeTab === 'diag_led' && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Interactive MQTT rc Lookup */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="border-b border-slate-200 pb-3">
              <h2 className="text-base font-extrabold text-slate-900">
                جستجوگر تعاملی کد خطای MQTT (<span className="font-mono text-sm" dir="ltr">rc</span>)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                کد عدد نمایش‌داده‌شده در <span className="font-mono" dir="ltr">/tech</span> را انتخاب کنید:
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {RC_CODES.map((item) => (
                <button
                  key={item.rc}
                  type="button"
                  onClick={() => setSelectedRc(item.rc)}
                  className={`min-w-[44px] px-3 py-1.5 rounded-lg border font-mono text-xs font-bold cursor-pointer transition ${
                    selectedRc === item.rc
                      ? item.tone === 'emerald'
                        ? 'bg-emerald-700 text-white border-emerald-700'
                        : item.tone === 'amber'
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-rose-700 text-white border-rose-700'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                  dir="ltr"
                >
                  rc={item.rc}
                </button>
              ))}
            </div>
            <div
              className={`rounded-xl border p-4 text-xs sm:text-sm leading-7 space-y-1.5 ${
                activeRc.tone === 'emerald'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                  : activeRc.tone === 'amber'
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-rose-50 border-rose-300 text-rose-950'
              }`}
            >
              <div className="font-extrabold">
                کد <span className="font-mono" dir="ltr">{activeRc.rc}</span>: {activeRc.title}
              </div>
              <div>
                <strong>علت:</strong> {activeRc.cause}
              </div>
              <div>
                <strong>راه‌حل:</strong> {activeRc.fix}
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                handleCopySnippet(
                  'check-creds',
                  'cat /opt/silentsho-server/creds.json && systemctl is-active mosquitto && ss -tlnp | grep -E "1883|3000"'
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-800 bg-slate-100 border border-slate-300 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              {copiedCmdId === 'check-creds' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedCmdId === 'check-creds' ? 'کپی شد!' : 'کپی دستور بررسی creds و پورت‌ها'}</span>
            </button>
          </div>

          {/* Interactive LED Blink Pattern Simulator */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="border-b border-slate-200 pb-3 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-slate-900">
                  شبیه‌ساز زنده چشمک چراغ آبی (<span className="font-mono text-sm" dir="ltr">GPIO2</span>)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  هر حالت را انتخاب کنید تا ریتم واقعی چراغ را زنده ببینید.
                </p>
              </div>
              <div className="flex items-center gap-2 bg-slate-900 px-3 py-2 rounded-xl border border-slate-700 shrink-0">
                <span
                  className={`w-4 h-4 rounded-full transition-all duration-75 ${
                    ledOn
                      ? 'bg-sky-400 shadow-[0_0_12px_4px_rgba(56,189,248,0.85)]'
                      : 'bg-slate-700'
                  }`}
                />
                <span className="text-[11px] font-mono text-slate-300" dir="ltr">
                  {ledOn ? 'ON' : 'OFF'}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              {LED_PATTERNS.map((item) => {
                const selected = item.id === selectedLedId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedLedId(item.id)}
                    className={`w-full text-right rounded-lg border px-3 py-2.5 transition cursor-pointer ${
                      selected
                        ? 'bg-sky-50 border-sky-500'
                        : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <div className={`text-xs font-bold ${selected ? 'text-sky-950' : 'text-slate-900'}`}>
                      {item.pattern}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5 leading-5">{item.meaning}</div>
                  </button>
                );
              })}
            </div>
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 text-[11px] text-amber-950 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                الگوی انتخاب‌شده: <strong>{activeLed.pattern}</strong> · دکمه <strong dir="ltr">BOOT</strong>: ۳ ثانیه پاک‌کردن وای‌فای / ۷ ثانیه بازگشت به هات‌اسپات.
              </span>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
