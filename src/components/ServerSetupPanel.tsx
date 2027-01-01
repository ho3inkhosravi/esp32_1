import React, { useMemo, useState } from 'react';
import {
  generateDashboardUpdateScript,
  generateServerInstallerScript,
  ServerSetupConfig,
} from '../utils/serverSetupGenerator';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Lock,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Unlock,
} from 'lucide-react';

interface ServerSetupPanelProps {
  serverIp: string;
  onChangeServerIp: (val: string) => void;
  mqttPort: number;
  onChangeMqttPort: (val: number) => void;
  mqttUser: string;
  mqttPass: string;
  onChangeMqttPass: (val: string) => void;
}

export const ServerSetupPanel: React.FC<ServerSetupPanelProps> = ({
  serverIp,
  onChangeServerIp,
  mqttPort,
  onChangeMqttPort,
  mqttUser,
  mqttPass,
  onChangeMqttPass,
}) => {
  const [mqttPassUnlocked, setMqttPassUnlocked] = useState(false);
  const [webPort, setWebPort] = useState(3000);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const setupConfig: ServerSetupConfig = {
    serverIp,
    mqttPort,
    webPort,
    mqttUser,
    mqttPass,
  };

  const quickUpdateCommand = useMemo(
    () => generateDashboardUpdateScript(setupConfig),
    [serverIp, mqttPort, webPort, mqttUser, mqttPass]
  );

  const fullInstallerCommand = useMemo(
    () => generateServerInstallerScript(setupConfig),
    [serverIp, mqttPort, webPort, mqttUser, mqttPass]
  );

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const downloadScript = () => {
    const blob = new Blob([fullInstallerCommand], { type: 'text/x-shellscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'install-silentsho.sh';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const checkCommands = [
    {
      id: 'status-mosq',
      title: 'بررسی روشن بودن سرویس MQTT (Mosquitto)',
      explain: 'اگر عبارت active (running) با رنگ سبز نمایش داده شد یعنی MQTT آماده دریافت اطلاعات از ESP32 است.',
      cmd: 'systemctl status mosquitto --no-pager',
    },
    {
      id: 'status-pm2',
      title: 'بررسی روشن بودن پنل وب سرور تجاری',
      explain: 'وضعیت برنامه سرور مرکزی و مصرف رم آن را نشان می‌دهد (باید online باشد).',
      cmd: 'pm2 status',
    },
    {
      id: 'logs-srv',
      title: 'دیدن لاگ زنده اتصال ESP32 و پیام‌ها',
      explain: 'هر پیام جدیدی که از ESP32 یا داشبورد برسد لحظه‌ای اینجا نمایش داده می‌شود (برای خروج Ctrl+C بزنید).',
      cmd: 'pm2 logs silentsho-server --lines 30',
    },
    {
      id: 'sub-mqtt',
      title: 'تست زنده شنود تمام پیام‌های MQTT روی سرور',
      explain: 'تمام پیام‌های ارسالی بردهای ESP32 در کارگاه‌ها را به‌صورت خام نشان می‌دهد.',
      cmd: `mosquitto_sub -h 127.0.0.1 -p ${mqttPort} -u "${mqttUser}" -P "${mqttPass}" -t "silentsho/#" -v`,
    },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Intro Based on User's Exact PuTTY Screenshot */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Server className="w-5 h-5 text-indigo-700" />
          <h1 className="text-xl font-bold text-slate-900">
            آموزش قدم‌به‌قدم راه‌اندازی سرور و MQTT (مخصوص سرور اوبونتو شما: {serverIp})
          </h1>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center bg-slate-50 border border-slate-200 rounded-xl p-4">
          <div className="lg:col-span-7 space-y-2.5 text-sm text-slate-800 leading-7">
            <div className="font-bold text-slate-900">
              وضعیت فعلی شما در اسکرین‌شات عالی است! شما الان با موفقیت به سرور وصل شده‌اید:
            </div>
            <ul className="list-disc pr-5 space-y-1.5 text-xs sm:text-sm">
              <li>
                سیستم‌عامل سرور شما: <strong>Ubuntu 22.04.5 LTS</strong> با آی‌پی عمومی{' '}
                <code className="font-mono bg-white border border-slate-300 px-1.5 py-0.5 rounded" dir="ltr">
                  185.43.33.11
                </code>{' '}
                و رم/فضای کاملاً کافی (~۱۵ گیگ فضای خالی).
              </li>
              <li>
                <strong>نکته مهم اول (پاک کردن خط فعلی):</strong> در عکس شما جلوی خط فرمان کلمه{' '}
                <code className="font-mono bg-amber-100 px-1 rounded" dir="ltr">185.43.33.11</code> نوشته شده است. الان داخل پنجره سیاه PuTTY یک‌بار کلیدهای{' '}
                <strong className="text-rose-700" dir="ltr">Ctrl + C</strong> را همزمان بزنید تا یک خط تازه و خالی بیاید!
              </li>
              <li>
                <strong>نحوه کپی و پیست در PuTTY (خیلی مهم!):</strong> در برنامه PuTTY با زدن{' '}
                <span className="font-mono">Ctrl+V</span> دستور پیست <u>نمی‌شود</u>! فقط روی صفحه ما دکمه{' '}
                <strong>«کپی دستور نصب کامل»</strong> را بزنید، بعد بروید داخل صفحه سیاه PuTTY و{' '}
                <strong className="text-emerald-800">فقط یک‌بار کلیک راست (Right Click)</strong> کنید تا کل دستور خودکار تایپ شود، و سپس کلید{' '}
                <strong>Enter</strong> را بزنید!
              </li>
            </ul>
          </div>

          <div className="lg:col-span-5">
            <figure className="border border-slate-300 rounded-lg overflow-hidden bg-slate-900">
              <img
                src="/assets/aistudio/image_9f92f131.png"
                alt="تصویر ترمینال PuTTY سرور Ubuntu 22.04 شما"
                className="w-full h-auto object-contain"
              />
              <figcaption className="px-3 py-1.5 text-[11px] text-slate-300 bg-slate-900">
                اسکرین‌شات سرور شما: آماده دریافت دستورات روی Ubuntu 22.04.5
              </figcaption>
            </figure>
          </div>
        </div>
      </section>

      {/* Server Credentials Config */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <h2 className="text-sm font-bold text-slate-900">
          مشخصات ورود به MQTT و پنل وب (این مشخصات هم‌زمان داخل کد ESP32 هم قرار گرفته‌اند)
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label htmlFor="srv-ip" className="block text-xs font-semibold text-slate-700 mb-1">
              آی‌پی سرور شما
            </label>
            <input
              id="srv-ip"
              type="text"
              dir="ltr"
              value={serverIp}
              onChange={(e) => onChangeServerIp(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="srv-mqtt-port" className="block text-xs font-semibold text-slate-700 mb-1">
              پورت MQTT
            </label>
            <input
              id="srv-mqtt-port"
              type="number"
              dir="ltr"
              value={mqttPort}
              onChange={(e) => onChangeMqttPort(Number(e.target.value) || 1883)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="srv-web-port" className="block text-xs font-semibold text-slate-700 mb-1">
              پورت پنل وب کنترل
            </label>
            <input
              id="srv-web-port"
              type="number"
              dir="ltr"
              value={webPort}
              onChange={(e) => setWebPort(Number(e.target.value) || 3000)}
              className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="srv-mqtt-user" className="block text-xs font-semibold text-slate-700 mb-1">
              نام کاربری MQTT (ثابت و قفل‌شده)
            </label>
            <div className="flex items-center gap-1.5 w-full px-3 py-2 text-xs font-mono bg-slate-100 border border-slate-300 rounded-lg text-slate-700" dir="ltr">
              <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span id="srv-mqtt-user" className="font-semibold select-all">{mqttUser}</span>
            </div>
          </div>

          <div>
            <label htmlFor="srv-mqtt-pass" className="block text-xs font-semibold text-slate-700 mb-1">
              رمز عبور ثابت MQTT (هرگز خودکار عوض نمی‌شود)
            </label>
            <div className="flex gap-1">
              <input
                id="srv-mqtt-pass"
                type={mqttPassUnlocked ? 'text' : 'password'}
                dir="ltr"
                readOnly={!mqttPassUnlocked}
                value={mqttPass}
                placeholder="رمز creds.json سرور را بچسبانید"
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
                برای نصب تازه یا تطبیق با <code className="font-mono" dir="ltr">creds.json</code>، قفل را باز کنید و رمز ثابت را وارد کنید. اسکریپت آپدیت و نصب مجدد هرگز رمز فعلی VPS را تغییر نمی‌دهد.
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Login Troubleshooting Banner for User's image_38c64da4.png */}
      <section className="bg-amber-50 border-2 border-amber-300 rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="font-bold text-amber-950 text-sm sm:text-base">
            نکته بسیار مهم برای ورود به پنل وب (<span className="font-mono" dir="ltr">http://{serverIp}:{webPort}</span>) — رفع خطای «نام کاربری یا رمز عبور اشتباه است»
          </div>
          <button
            type="button"
            onClick={() =>
              copyText(
                'show-pass',
                `node -e "const c=require('/opt/silentsho-server/creds.json');console.log('Username: admin | Password:',c.pass)"`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-950 bg-white border border-amber-400 hover:bg-amber-100 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            {copiedId === 'show-pass' ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedId === 'show-pass' ? 'کپی شد! در PuTTY راست‌کلیک کنید' : 'کپی دستور نمایش رمز فعلی در PuTTY'}</span>
          </button>
        </div>
        <div className="text-xs sm:text-sm text-amber-950 leading-7 space-y-1">
          <div>
            • <strong>ورود مدیر کل (شما):</strong> نام کاربری <code className="font-mono font-bold bg-white border border-amber-300 px-1.5 py-0.5 rounded" dir="ltr">admin</code> است و رمز اولیه دقیقاً همان رمز MQTT سرور شماست (از داخل پنل می‌توانید نام کاربری و رمز را عوض کنید و به تمام باکس‌ها و کاربران دسترسی دارید).
          </div>
          <div>
            • <strong>ورود اختصاصی هر مشتری:</strong> برای هر باکس جدید به‌محض اتصال، خودکار یک داشبورد با نام کاربریِ <code className="font-mono font-bold bg-white border border-amber-300 px-1.5 py-0.5 rounded" dir="ltr">کد یکتای ماژول</code> (مثلاً <code className="font-mono" dir="ltr">silentsho-01</code>) و رمز پیش‌فرض <code className="font-mono font-bold bg-white border border-amber-300 px-1.5 py-0.5 rounded" dir="ltr">silentsho</code> ساخته می‌شود (قابل تغییر توسط مشتری یا مدیر کل).
          </div>
        </div>
      </section>

      {/* Quick Dashboard Upgrade (For already-installed VPS — preserves existing MQTT creds) */}
      <section className="bg-white border-2 border-indigo-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-indigo-100 bg-indigo-50/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-bold text-indigo-950 text-base">
              <RefreshCw className="w-4 h-4 text-indigo-700" />
              <h2>آپدیت فوری سرور (نسخه ۹.۱۳: اسکنر سریع و عیب‌یابی کامل ماینرها + OTA ضد HTTP 308 + حفظ ثابت creds.json)</h2>
            </div>
            <p className="text-xs text-indigo-900/90 mt-1 leading-6">
              این دستور بدون دست زدن به <strong>نام کاربری و رمز ثابت MQTT (<span className="font-mono" dir="ltr">creds.json</span>)</strong> سرور را در ۱۰ ثانیه به <strong>v9.13</strong> ارتقا می‌دهد: <strong>۱) محافظت از لیست ماینرها در برابر پاک‌شدن با اسکن ناقص + نمایش درصد پیشرفت اسکن، IPهای باز بدون پاسخ و کادر ثبت IP دستی/سابنت اضافی</strong>، <strong>۲) رفع کامل خطای <span className="font-mono" dir="ltr">HTTP 308</span> در OTA تمام ماژول‌های قدیمی دست مشتری بدون کابل USB (<span className="font-mono" dir="ltr">/fw/</span> + تست خودکار لینک)</strong>، <strong>۳) داشبورد کامل بلوتوث در <span className="font-mono" dir="ltr">/app</span></strong>، و حفظ کامل تمام امکانات قبلی.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => copyText('quick-update', quickUpdateCommand)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              {copiedId === 'quick-update' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedId === 'quick-update' ? 'کپی شد! در PuTTY کلیک‌راست کنید' : 'کپی دستور آپدیت پنل و امکانات جدید'}</span>
            </button>
          </div>
        </div>

        <pre
          className="p-4 bg-slate-900 text-sky-200 text-xs font-mono leading-6 overflow-x-auto max-h-[220px]"
          dir="ltr"
        >
          {quickUpdateCommand}
        </pre>
      </section>

      {/* Step 1: One-Click Install Command */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-bold text-slate-900 text-base">
              <Terminal className="w-4 h-4 text-emerald-700" />
              <h2>مرحله ۱ (نصب کامل از صفر — فقط اگر سرور هنوز نصب نشده است)</h2>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              این اسکریپت فایروال (باز کردن ایمن پورت 22 و 1883 و 3000)، بروکر <strong>Mosquitto MQTT</strong>، <strong>Node.js 20 + PM2</strong> و <strong>پنل تجاری چندکاربره با مکان‌یابی باکس و نمودار تاریخچه</strong> را خودکار نصب و اجرا می‌کند.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => copyText('full-install', fullInstallerCommand)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              {copiedId === 'full-install' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedId === 'full-install' ? 'کپی شد! در PuTTY کلیک‌راست کنید' : 'کپی دستور نصب کامل'}</span>
            </button>

            <button
              type="button"
              onClick={downloadScript}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>دانلود .sh</span>
            </button>
          </div>
        </div>

        <pre
          className="p-4 bg-slate-900 text-emerald-200 text-xs font-mono leading-6 overflow-x-auto max-h-[340px]"
          dir="ltr"
        >
          {fullInstallerCommand}
        </pre>
      </section>

      {/* Step 2: Check & Access Dashboard */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 font-bold text-slate-900 text-base">
          <ShieldCheck className="w-5 h-5 text-sky-700" />
          <h2>مرحله ۲: ورود به پنل مدیر کل و مشتریان روی گوشی/مرورگر</h2>
        </div>

        <p className="text-xs sm:text-sm text-slate-600 leading-7">
          پس از پایان آپدیت یا نصب، مرورگر را باز کنید، آدرس زیر را بزنید و با نام کاربری{' '}
          <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded font-bold" dir="ltr">admin</code>{' '}
          و رمز عبوری که در ترمینال چاپ شده وارد پنل مدیر کل شوید (داخل تب «مدیریت کاربران و باکس‌ها» برای هر مشتری اکانت اختصاصی بسازید):
        </p>

        <div className="bg-sky-50 border border-sky-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="text-xs sm:text-sm text-sky-950 font-semibold flex items-center gap-2">
            <ExternalLink className="w-4 h-4 text-sky-700 shrink-0" />
            <span>آدرس پنل کنترل مرکزی (ورود مدیر کل و مشتریان):</span>
          </div>
          <code className="font-mono text-sm font-bold text-sky-900 bg-white border border-sky-200 px-3 py-1 rounded" dir="ltr">
            http://{serverIp}:{webPort}
          </code>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
          {checkCommands.map((item) => (
            <div key={item.id} className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">{item.title}</span>
                <button
                  type="button"
                  onClick={() => copyText(item.id, item.cmd)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white border border-slate-300 hover:bg-slate-100 rounded cursor-pointer"
                >
                  {copiedId === item.id ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === item.id ? 'کپی شد' : 'کپی دستور'}</span>
                </button>
              </div>
              <code className="block bg-slate-900 text-slate-100 text-[11px] font-mono p-2 rounded overflow-x-auto" dir="ltr">
                {item.cmd}
              </code>
              <p className="text-[11px] text-slate-600 leading-5">{item.explain}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
