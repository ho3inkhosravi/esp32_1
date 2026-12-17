import React, { useEffect, useState } from 'react';
import { PhaseMode, VoltageSenseMode, buildHardwareSpec } from '../utils/wiringModel';
import { AlertTriangle, CheckCircle2, Circle, Cpu, Gauge, Grid2x2, RotateCcw, ShieldCheck, Zap } from 'lucide-react';

interface AssemblyChecklistProps {
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
}

interface ChecklistItem {
  id: string;
  phase: string;
  title: string;
  detail: string;
  critical?: boolean;
}

const STORAGE_KEY = 'silentsho_assembly_checks_v1';

export const AssemblyChecklist: React.FC<AssemblyChecklistProps> = ({
  phaseMode,
  voltageSenseMode,
}) => {
  const spec = buildHardwareSpec(phaseMode, voltageSenseMode);

  const items: ChecklistItem[] = [
    {
      id: 'cap-polarity',
      phase: 'گام ۱ · تغذیه',
      title: 'نصب خازن 1000µF با پلاریته صحیح روی ریل V5 و GND (نه 3V3)',
      detail:
        'سمت دارای نوار نقره‌ای/سفید (-) را به GND و پایه بلندتر (+) را به ریل V5 (5V) نزدیک رله و ESP32 لحیم کنید. چون ظرفیت 1000µF بالاست، آن را مستقیم روی پایه 3V3 نبندید تا به رگولاتور روی برد (AMS1117) هنگام قطع برق فشار نیاید.',
      critical: true,
    },
    {
      id: 'ds18b20-pullup',
      phase: 'گام ۲ · سنسور دما',
      title: 'اتصال DS18B20 به G4 همراه با یک مقاومت 4.7kΩ',
      detail:
        'سیم قرمز به 3V3، سیم مشکی به GND، سیم زرد به G4 و یک عدد مقاومت 4.7kΩ بین G4 و 3V3 قرار بگیرد.',
    },
    {
      id: 'relay-polarity-test',
      phase: 'گام ۳ · تست و انتخاب حالت درایو رله',
      title: 'تنظیم حالت تحریک رله (Hi-Z 2TY / Active-LOW / Active-HIGH) + تست ۶۰ ثانیه‌ای بدون ۲۲۰V',
      detail:
        'اگر هر دو چراغ سبز و قرمز رله همیشه روشن هستند ولی رله تیک نمی‌زند، رله شما کلکتور-باز ۵ ولت (مثل ترانزیستور 2TY) دارد و پایه 3.3V اسپ۳۲ نمی‌تواند کامل خاموشش کند! در نسخه v8 کافیست در صفحه /tech یا داشبورد سرور حالت «Open-Drain Hi-Z (2TY)» یا «Active-LOW» را انتخاب کنید و دکمه «تست ۶۰ ثانیه‌ای رله (بدون ۲۲۰V)» را بزنید تا تیک رله را بشنوید.',
      critical: true,
    },
    {
      id: 'zmpt-dividers',
      phase: 'گام ۴ · مقسم ولتاژ',
      title:
        voltageSenseMode === '5v_divider'
          ? `لحیم‌کاری ${spec.resistors.zmptDividers} عدد مقاومت 4.7kΩ برای ${spec.activeZmptCount} کانال ZMPT101B`
          : 'تنظیم تغذیه 3.3V مستقیم روی پین VCC ماژول‌های ZMPT101B',
      detail:
        voltageSenseMode === '5v_divider'
          ? 'برای هر کانال فعال (G34 برای L1، G35 برای L2، G32 برای L3): پایه OUT ماژول ← مقاومت 4.7kΩ ← پین ADC1 ← مقاومت 4.7kΩ ← GND.'
          : 'اگر تعداد مقاومت 4.7kΩ کافی ندارید، VCC ماژول‌ها را به 3V3 بدهید و با پتانسیومتر W104 دامنه خروجی را کم کنید تا به سقف 2.0V نچسبد.',
    },
    {
      id: 'adc-dc-check',
      phase: 'گام ۵ · مولتی‌متر پیش از اتصال به ESP32',
      title: 'اندازه‌گیری ولتاژ DC پایه خروجی مقسم پیش از اتصال برق شهر',
      detail:
        'تغذیه 5V را وصل کنید (بدون برق 220V روی ZMPT) و با مولتی‌متر ولتاژ پایه ADC1 را بخوانید. در حالت مقسم 5V باید حدود 1.25V DC باشد (هرگز نباید بالای 3.0V باشد).',
      critical: true,
    },
    {
      id: 'ac-phase-neutral',
      phase: 'گام ۶ · ترمینال‌های ساده برق شهر و کنتاکتور (برد یونیورسال)',
      title: `اتصال ۳ ترمینال ساده لبه برد (${spec.phaseLabel}) — بدون نیاز به سیم‌پل رله یا اسنابر`,
      detail:
        'روی برد یونیورسال فقط ۳ ترمینال پایین برد را می‌بندید: ۱) 5V IN (+5V و GND)، ۲) AC IN (در تک‌فاز فقط L1* و N*) که داخل برد مستقیم به ZMPT و COM رله و اسنابر می‌رود، و ۳) CONTACTOR (A1 و A2) که مستقیم به بوبین کنتاکتور ۲۲۰V بسته می‌شود. هرگز دو فاز ۳۸۰V را به یک کانال ZMPT نبندید.',
      critical: true,
    },
    {
      id: 'w104-calibration',
      phase: 'گام ۷ · کالیبراسیون ولتاژ',
      title: 'تنظیم پتانسیومتر آبی W104 روی هر ماژول در 220VAC',
      detail:
        'پتانسیومتر W104 چنددور (Multi-turn) است. در فاز ۲ با کد تست کالیبراسیون ESP32، پیچ W104 را می‌چرخانیم تا ولتاژ پیک‌تو‌پیک در محدوده ایده‌آل (حدود ±0.6V حول 1.25V) بدون بریدگی موج قرار بگیرد.',
    },
  ];

  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(checked));
    } catch {
      // ignore storage errors
    }
  }, [checked]);

  const toggleItem = (id: string) => {
    setChecked((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const completedCount = items.filter((it) => checked[it.id]).length;

  return (
    <div className="space-y-6">
      {/* Optimal Perfboard Placement Guide (based on user photo) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Grid2x2 className="w-5 h-5 text-amber-700" />
          <h2 className="text-lg font-bold text-slate-900">
            بهترین چیدمان ماژول‌ها روی برد سوراخ‌دار شما (اصلاح چیدمان عکس ارسالی)
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-stretch">
          <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50 flex flex-col">
            <div className="aspect-[4/3] bg-slate-200 overflow-hidden">
              <img
                src="/assets/aistudio/________________3c81089e.jpg"
                alt="چیدمان اولیه روی برد سوراخ‌دار"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="p-3 text-xs text-slate-600 leading-6">
              <strong className="text-slate-900 block mb-0.5">نقاط قوت و ضعف چیدمان فعلی در عکس:</strong>
              قرار گرفتن ۳ ماژول ZMPT در لبه راست بسیار خوب است، اما رله آبی خیلی به ESP32 چسبیده و ترمینال ۲۲۰V آن به لبه بالا و پورت USB نزدیک شده است و جای کافی برای مقاومت‌های 4.7kΩ و خازن 1000µF باقی نمانده است.
            </div>
          </div>

          <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm leading-6">
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
              <div className="font-bold text-slate-900 mb-1">۱. لبه چپ برد: ESP32 (با آنتن بیرون)</div>
              <p className="text-xs text-slate-600">
                برد ESP32 را روی ردیف چپ بگذارید (حتماً از پین‌هدر مادگی ۱۹ پینی استفاده کنید تا قابل تعویض باشد). <strong>USB به سمت بالا</strong> و <strong>آنتن Wi-Fi در گوشه پایین-چپ</strong> باشد تا بیشترین فاصله از نویز برق AC و بوبین رله ایجاد شود. طبق نقشه ۳۸ پینی، ردیف سمت راست پین‌های برد (<span className="font-mono">V5, GND, G32, G35, G34, SN, SP, 3V3</span>) دقیقاً رو به مرکز برد قرار می‌گیرند.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
              <div className="font-bold text-slate-900 mb-1">۲. راهرو میانی: صف مقاومت‌های 4.7kΩ + خازن 1000µF</div>
              <p className="text-xs text-slate-600">
                دقیقاً بین ردیف راست ESP32 و ماژول‌های ZMPT حداقل <strong>۵ تا ۶ ردیف سوراخ خالی</strong> نگه دارید. خازن <strong>1000µF</strong> را در بالای همین راهرو دقیقاً روبه‌روی پین <span className="font-mono">V5</span> و <span className="font-mono">GND</span> لحیم کنید، و ۶ مقاومت <span className="font-mono">4.7kΩ</span> مقسم‌ها را به‌صورت عمودی در همین راهرو بچینید تا سیم‌ها اصلاً از روی هم رد نشوند.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
              <div className="font-bold text-slate-900 mb-1">۳. لبه راست برد: ۳ عدد ZMPT101B با فاصله</div>
              <p className="text-xs text-slate-600">
                به جای چسباندن کامل ۳ ماژول به هم، بین هر ماژول <strong>۱ تا ۲ ردیف سوراخ فاصله</strong> بدهید تا پیچ‌گوشتی برای تنظیم پتانسیومتر <span className="font-mono">W104</span> راحت جا شود. هدر ۴ پین (<span className="font-mono">VCC/OUT/GND</span>) رو به داخل (سمت ESP32) و ترمینال سبز <strong>220V (L/N)</strong> از لبه راست رو به بیرون باشد.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
              <div className="font-bold text-slate-900 mb-1">۴. رله JQC3F و ایزولاسیون زیر برد</div>
              <p className="text-xs text-slate-600">
                رله آبی را در پایین-وسط یا بالای ستون وسط طوری قرار دهید که ترمینال ۳ پین <strong>NO / COM</strong> رو به <strong>لبه بیرونی برد</strong> باشد و ردیف <span className="font-mono">VCC/GND/IN</span> رو به داخل. پشت برد سوراخ‌دار حتماً <strong>پایه اسپیسر پلاستیکی + ورق طلق عایق</strong> ببندید تا لحیم‌های ۲۲۰V به بدنه سایلنت‌باکس نخورد.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Complete 4-Stage DT832 Multimeter Perfboard Verification Guide */}
      <section className="bg-white border-2 border-amber-300 rounded-xl p-5 space-y-5" dir="rtl">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="w-6 h-6 text-amber-600 shrink-0" />
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                آموزش دقیق تست برد سوراخ‌دار با مولتی‌متر مدل <span className="font-mono text-amber-700" dir="ltr">DT832</span> (پیش از زدن برق ۲۲۰V)
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                این ۴ مرحله را به ترتیب روی برد لحیم‌شده اجرا کنید تا از سلامت ۱۰۰٪ مونتاژ و نسوختن ESP32 مطمئن شوید.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold bg-amber-100 text-amber-900 px-3 py-1.5 rounded-lg border border-amber-200 whitespace-nowrap self-start">
            مدل دستگاه: Digital Multimeter DT832
          </span>
        </div>

        {/* Probe & Selector Setup */}
        <div className="bg-amber-50/80 border border-amber-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 font-bold text-amber-950 text-sm">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>گام صفر: جای صحیح سیم‌ها (پراب‌ها) و ۴ حالت کلید چرخشی روی DT832</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs leading-6 text-slate-800">
            <div className="bg-white border border-amber-200 rounded-lg p-3 space-y-1">
              <div className="font-bold text-slate-900">اتصال سیم‌های مشکی و قرمز روی DT832:</div>
              <ul className="list-disc pr-4 space-y-1">
                <li>
                  <strong>سیم مشکی:</strong> داخل سوکت پایینی با برچسب <code className="font-mono font-bold bg-slate-100 px-1 rounded" dir="ltr">COM</code>
                </li>
                <li>
                  <strong>سیم قرمز:</strong> داخل سوکت وسطی با برچسب <code className="font-mono font-bold bg-slate-100 px-1 rounded" dir="ltr">VΩmA</code>
                </li>
                <li className="text-red-700 font-bold">
                  هشدار مهم: سیم قرمز را اصلاً در سوراخ بالایی (<code className="font-mono" dir="ltr">10ADC</code>) نگذارید! آن سوراخ اتصال کوتاه مستقیم است و با زدن به منبع تغذیه می‌سوزد.
                </li>
              </ul>
            </div>
            <div className="bg-white border border-amber-200 rounded-lg p-3 space-y-1">
              <div className="font-bold text-slate-900">۴ وضعیت سلکتور چرخشی DT832 در این پروژه:</div>
              <ul className="list-disc pr-4 space-y-1">
                <li>
                  <strong className="font-mono bg-amber-100 px-1 rounded" dir="ltr">•)))</strong> (پایین‌راست، ساعت ۵ — علامت دیود و بوق): تست اتصالی، مسیر سیم‌ها و کنتاکت رله.
                </li>
                <li>
                  <strong className="font-mono bg-amber-100 px-1 rounded" dir="ltr">20k</strong> (بخش سبز/سفید <code className="font-mono" dir="ltr">Ω</code> سمت چپ): تست مقاومت‌های <code className="font-mono" dir="ltr">4.7kΩ</code> (عدد صحیح: حدود <code className="font-mono font-bold" dir="ltr">4.60 – 4.80</code>).
                </li>
                <li>
                  <strong className="font-mono bg-amber-100 px-1 rounded" dir="ltr">20</strong> (بخش <code className="font-mono" dir="ltr">V⎓</code> بالا-چپ): تست ولتاژ مستقیم <code className="font-mono" dir="ltr">5V</code>، <code className="font-mono" dir="ltr">3.3V</code> و <code className="font-mono" dir="ltr">1.25V</code> روی ADC.
                </li>
                <li>
                  <strong className="font-mono bg-amber-100 px-1 rounded" dir="ltr">750</strong> (بخش <code className="font-mono" dir="ltr">V~</code> بالا-راست): فقط در مرحله آخر برای بررسی برق <code className="font-mono" dir="ltr">220V</code> شهر روی ترمینال سبز و کنتاکتور.
                </li>
              </ul>
            </div>
          </div>
        </div>

        {/* 4 Testing Stages */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs sm:text-sm leading-6">
          {/* Stage 1 */}
          <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/70 space-y-2.5">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2">
              <span className="font-bold text-slate-900">مرحله ۱ · تست سرد (بدون هیچ برق و بدون USB!)</span>
              <span className="font-mono text-[11px] font-bold bg-slate-900 text-white px-2 py-0.5 rounded" dir="ltr">•)))  &  20k Ω</span>
            </div>
            <p className="text-xs text-slate-600">
              اگر ESP32 را روی پین‌هدر مادگی نصب کرده‌اید اول آن را بیرون بکشید (اگر لحیم شده هم تمام کابل‌های برق و USB قطع باشند):
            </p>
            <ul className="list-disc pr-4 space-y-1.5 text-xs text-slate-800">
              <li>
                <strong>تست اتصالی نکردن تغذیه (روی بوق <span className="font-mono" dir="ltr">•)))</span>):</strong> پراب مشکی به <code className="font-mono">GND</code> و قرمز به <code className="font-mono">V5</code>؛{' '}
                <strong>نباید بوق ممتد بزند</strong> (ممکن است یک «تیک» زیر نیم ثانیه بدهد و عدد بالا برود که طبیعی و مال خازن 1000µF است). بین <code className="font-mono">GND</code> و <code className="font-mono">3V3</code> هم اصلاً نباید بوق بزند.
              </li>
              <li>
                <strong>تست طلایی پایه‌های ممنوعه فلش (جلوگیری از خطای کد زدن):</strong> با حالت بوق <span className="font-mono" dir="ltr">•)))</span> چک کنید هیچ قلعی پایه‌های{' '}
                <code className="font-mono font-bold text-rose-700" dir="ltr">CLK, SD0, SD1</code> (ردیف چپ پایه ۱،۲،۳) و{' '}
                <code className="font-mono font-bold text-rose-700" dir="ltr">CMD, SD3, SD2, G12</code> (ردیف راست پایه ۲،۳،۴،۷) را به <code className="font-mono">GND</code>، <code className="font-mono">V5</code> یا پایه کناری‌شان وصل نکرده باشد (هیچ بوقی نزنند).
              </li>
              <li>
                <strong>تست مقاومت‌های 4.7kΩ ولتاژ (روی <span className="font-mono" dir="ltr">20k Ω</span>):</strong> بین <code className="font-mono">G34-GND</code>، <code className="font-mono">G35-GND</code> و <code className="font-mono">G32-GND</code> هر کدام باید عدد{' '}
                <strong className="text-emerald-700 font-mono" dir="ltr">4.60 – 4.80</strong> بدهند. همچنین از <code className="font-mono">OUT</code> هر ماژول ZMPT تا پایه ESP32 هم باید{' '}
                <strong className="text-emerald-700 font-mono" dir="ltr">4.60 – 4.80</strong> بدهد (اگر <code className="font-mono">1.</code> سمت چپ نمایشگر ماند یعنی مقاومت لحیم‌سرد یا قطع است).
              </li>
              <li>
                <strong>تست سنسور دما و رله:</strong> روی <span className="font-mono" dir="ltr">20k Ω</span> بین <code className="font-mono">G4</code> و <code className="font-mono">3V3</code> باید{' '}
                <strong className="text-emerald-700 font-mono" dir="ltr">4.60 – 4.80</strong> بخوانید. روی بوق <span className="font-mono" dir="ltr">•)))</span> پایه <code className="font-mono">G23</code> به <code className="font-mono">IN</code> رله و سیم زرد DS18B20 به <code className="font-mono">G4</code> باید بوق ممتد بزنند.
              </li>
              <li>
                <strong>پلاریته خازن 1000µF:</strong> سمت نوار سفید/نقره‌ای (<code className="font-mono">-</code>) باید به <code className="font-mono">GND</code> بوق بزند و پایه <code className="font-mono">+</code> به <code className="font-mono">V5</code> (پایه ۱).
              </li>
            </ul>
          </div>

          {/* Stage 2 */}
          <div className="border border-sky-200 rounded-xl p-4 bg-sky-50/50 space-y-2.5">
            <div className="flex items-center justify-between gap-2 border-b border-sky-200 pb-2">
              <span className="font-bold text-sky-950 flex items-center gap-1.5">
                <Cpu className="w-4 h-4 text-sky-700" />
                مرحله ۲ · تست برق 5V بدون برق ۲۲۰V شهر
              </span>
              <span className="font-mono text-[11px] font-bold bg-sky-800 text-white px-2 py-0.5 rounded" dir="ltr">DC V⎓ 20</span>
            </div>
            <p className="text-xs text-sky-900">
              سلکتور DT832 را روی <strong>20 بخش <span className="font-mono" dir="ltr">V⎓</span></strong> بگذارید، پراب مشکی را ثابت به <code className="font-mono">GND</code> بچسبانید و کابل USB/آداپتور 5V را وصل کنید (ترمینال‌های سبز کاملاً بی‌برق باشند):
            </p>
            <ul className="list-disc pr-4 space-y-1.5 text-xs text-slate-800">
              <li>
                <strong>برق <code className="font-mono">V5</code> (پراب قرمز روی پایه ۱ راست):</strong> باید بین{' '}
                <strong className="text-emerald-700 font-mono" dir="ltr">4.75V – 5.15V</strong> باشد.
              </li>
              <li>
                <strong>برق <code className="font-mono">3V3</code> (پراب قرمز روی پایه ۱۹ راست):</strong> باید دقیقاً بین{' '}
                <strong className="text-emerald-700 font-mono" dir="ltr">3.25V – 3.35V</strong> باشد.
              </li>
              <li className="bg-amber-50 border border-amber-200 rounded p-2">
                <strong>مهم‌ترین تست حفاظت ESP32 (پایه‌های <code className="font-mono">G34, G35, G32</code>):</strong> پراب قرمز را به تک‌تک پایه‌های <code className="font-mono">G34</code>، <code className="font-mono">G35</code> و <code className="font-mono">G32</code> بزنید.
                <br />
                ✅ <strong>عدد صحیح: <span className="font-mono text-emerald-700" dir="ltr">1.15V تا 1.35V DC</span></strong> (نصف <code className="font-mono">2.5V</code> روی پایه OUT خود ماژول!).
                <br />
                ⛔ <strong className="text-red-700">اگر بالای 2.8V نشان داد فوراً برق را بکشید:</strong> مقاومت 4.7kΩ سمت GND وصل نشده و ولتاژ 5V مستقیم به ESP32 می‌رود!
                <br />
                ⚠️ اگر نزدیک <code className="font-mono">0.0V–0.2V</code> بود: یا برق VCC به ماژول ZMPT نرسیده یا مقاومت سری از OUT قطع است.
              </li>
              <li>
                <strong>پایه دما <code className="font-mono">G4</code>:</strong> باید حدود <strong className="text-emerald-700 font-mono" dir="ltr">3.25V – 3.35V</strong> بخوانید.
              </li>
              <li>
                <strong>تست فرمان رله با <span className="font-mono" dir="ltr">•)))</span> (بدون برق ۲۲۰V):</strong> در صفحه <code className="font-mono" dir="ltr">/tech</code> ابتدا حالت رله (<span dir="ltr">Hi-Z 2TY</span> / <span dir="ltr">Active-LOW</span> / <span dir="ltr">Active-HIGH</span>) را امتحان کنید و دکمه «تست ۶۰ ثانیه‌ای رله» را بزنید؛ باید صدای تیک + چراغ سبز روشن شود و بین خروجی‌های <strong><span dir="ltr">L1*</span> (AC IN) و <span dir="ltr">A1</span> (CONTACTOR)</strong> بوق بزند (نشان‌دهنده اتصال سالم مسیر داخلی).
              </li>
            </ul>
          </div>

          {/* Stage 3 */}
          <div className="border border-emerald-200 rounded-xl p-4 bg-emerald-50/50 space-y-2">
            <div className="flex items-center justify-between gap-2 border-b border-emerald-200 pb-2">
              <span className="font-bold text-emerald-950">مرحله ۳ · چک کردن عددی داخل کنسول <span className="font-mono" dir="ltr">/tech</span> (هنوز بدون برق ۲۲۰V)</span>
              <span className="font-mono text-[11px] font-bold bg-emerald-700 text-white px-2 py-0.5 rounded" dir="ltr">http://IP/tech</span>
            </div>
            <p className="text-xs text-slate-800 leading-6">
              پس از مثبت شدن مراحل ۱ و ۲، صفحه مخفی <code className="font-mono bg-white px-1 rounded" dir="ltr">http://IP-ESP32/tech</code> را باز کنید:
              <br />• مقادیر <strong><span dir="ltr">ADC خام</span></strong> برای هر ۳ فاز (که قبلاً در تست بدون سیم <code className="font-mono">142 mV</code> بود) حالا باید بین <strong className="text-emerald-700 font-mono" dir="ltr">1200 mV تا 1320 mV</strong> بایستد!
              <br />• سنسور دما <code className="font-mono">DS18B20</code> باید به جای «پیدا نشد»، دمای محیط (مثلاً <strong className="font-mono text-emerald-700">23.5°C</strong>) را نشان بدهد.
            </p>
          </div>

          {/* Stage 4 */}
          <div className="border border-rose-200 rounded-xl p-4 bg-rose-50/50 space-y-2">
            <div className="flex items-center justify-between gap-2 border-b border-rose-200 pb-2">
              <span className="font-bold text-rose-950 flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-rose-600" />
                مرحله ۴ · وصل برق ۲۲۰V و کالیبراسیون <span className="font-mono" dir="ltr">W104</span>
              </span>
              <span className="font-mono text-[11px] font-bold bg-rose-700 text-white px-2 py-0.5 rounded" dir="ltr">AC V~ 750</span>
            </div>
            <p className="text-xs text-slate-800 leading-6">
              سلکتور DT832 را روی <strong><span className="font-mono" dir="ltr">750</span> در بخش <span className="font-mono" dir="ltr">V~</span> (متناوب)</strong> بگذارید:
              <br />• پیش از بستن برق به ترمینال‌های سبز، دو پیچ <code className="font-mono">L</code> و <code className="font-mono">N</code> هر سیم را چک کنید که عدد حدود <strong className="font-mono" dir="ltr">210 – 235V</strong> بخواند (<strong>هرگز 380V بین دو فاز نباشد</strong>).
              <br />• پس از وصل ۲۲۰V به ترمینال‌ها، با یک پیچ‌گوشتی ریز پتانسیومتر آبی <strong><span className="font-mono">W104</span></strong> هر ماژول ZMPT را بچرخانید تا عدد ولتاژ در <code className="font-mono" dir="ltr">/tech</code> با عددی که <code className="font-mono" dir="ltr">DT832</code> نشان می‌دهد یکی شود.
            </p>
          </div>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-700" />
            <h1 className="text-xl font-bold text-slate-900">
              چک‌لیست گام‌به‌گام مونتاژ و تست ایمنی پیش از برق‌دار کردن
            </h1>
          </div>
          <p className="text-sm text-slate-600 mt-1">
            پیکربندی فعلی: {spec.phaseLabel} · پیشرفت:{' '}
            <span className="font-mono font-bold text-slate-900 tabular-nums">
              {completedCount} / {items.length}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => setChecked({})}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg border border-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>پاک کردن تیک‌ها</span>
        </button>
      </section>

      <section className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
        {items.map((item) => {
          const isDone = Boolean(checked[item.id]);
          return (
            <div key={item.id} className={`p-5 transition-colors ${isDone ? 'bg-emerald-50/40' : ''}`}>
              <button
                type="button"
                onClick={() => toggleItem(item.id)}
                className="w-full text-right flex items-start gap-3.5 cursor-pointer group"
                aria-pressed={isDone}
              >
                <span className="mt-0.5 shrink-0">
                  {isDone ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                  ) : (
                    <Circle className="w-5 h-5 text-slate-400 group-hover:text-sky-600" />
                  )}
                </span>
                <div className="space-y-1.5 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-sky-700">{item.phase}</span>
                    {item.critical && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-bold text-red-700">مورد حیاتی ایمنی</span>
                      </>
                    )}
                  </div>
                  <div
                    className={`text-base font-bold ${
                      isDone ? 'line-through text-slate-500' : 'text-slate-900'
                    }`}
                  >
                    {item.title}
                  </div>
                  <p className="text-sm text-slate-600 leading-7">{item.detail}</p>
                </div>
              </button>
            </div>
          );
        })}
      </section>
    </div>
  );
};
