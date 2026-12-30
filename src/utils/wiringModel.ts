export type PhaseMode = '3phase' | '2phase' | '1phase';
export type VoltageSenseMode = '5v_divider' | '3v3_direct';
export type PowerFeedMode = 'micro_usb' | 'v5_direct';

export type WireCategory =
  | 'power5v'
  | 'power3v3'
  | 'gnd'
  | 'signal'
  | 'ac_l1'
  | 'ac_l2'
  | 'ac_l3'
  | 'ac_n';

export interface PinAssignment {
  id: string;
  espLabel: string;
  gpio: number;
  adcChannel?: string;
  component: string;
  componentPin: string;
  category: WireCategory;
  active: boolean;
  resistorNote: string;
  safetyNote: string;
}

export interface ResistorBreakdown {
  ds18b20Pullup: number;
  zmptDividers: number;
  relayPulldownOptional: number;
  totalRequired: number;
  totalWithOptional: number;
}

export interface HardwareSpecSummary {
  phaseMode: PhaseMode;
  phaseLabel: string;
  activeZmptCount: number;
  voltageSenseMode: VoltageSenseMode;
  powerFeedMode: PowerFeedMode;
  resistors: ResistorBreakdown;
  capacitorNote: string;
  powerAdapterNote: string;
  contactorSpec: string;
  pins: PinAssignment[];
}

export const ESP32_ADC1_GPIOS = new Set([32, 33, 34, 35, 36, 39]);
export const ESP32_ADC2_GPIOS = new Set([0, 2, 4, 12, 13, 14, 15, 25, 26, 27]);

export type EspPinRole =
  | 'power5v'
  | 'power3v3'
  | 'gnd'
  | 'flash_no_touch'
  | 'adc_l1'
  | 'adc_l2'
  | 'adc_l3'
  | 'ds18b20'
  | 'relay'
  | 'led'
  | 'boot_btn'
  | 'spare';

export interface Esp32HeaderPin {
  pinNum: number; // 1..19 from Micro-USB end toward RF antenna
  label: string;
  note?: string;
  role: EspPinRole;
}

// Left row when Micro-USB is at TOP & chip face is UP (USB end = pin 1 -> RF antenna end = pin 19, BOOT side)
export const ESP32_38PIN_LEFT: Esp32HeaderPin[] = [
  { pinNum: 1, label: 'CLK', note: 'Flash', role: 'flash_no_touch' },
  { pinNum: 2, label: 'SD0', note: 'Flash', role: 'flash_no_touch' },
  { pinNum: 3, label: 'SD1', note: 'Flash', role: 'flash_no_touch' },
  { pinNum: 4, label: 'G15', role: 'spare' },
  { pinNum: 5, label: 'G2', note: 'LED', role: 'led' },
  { pinNum: 6, label: 'G0', note: 'BOOT', role: 'boot_btn' },
  { pinNum: 7, label: 'G4', note: 'Temp', role: 'ds18b20' },
  { pinNum: 8, label: 'G16', role: 'spare' },
  { pinNum: 9, label: 'G17', role: 'spare' },
  { pinNum: 10, label: 'G5', role: 'spare' },
  { pinNum: 11, label: 'G18', role: 'spare' },
  { pinNum: 12, label: 'G19', role: 'spare' },
  { pinNum: 13, label: 'GND', role: 'gnd' },
  { pinNum: 14, label: 'G21', role: 'spare' },
  { pinNum: 15, label: 'RXD', role: 'spare' },
  { pinNum: 16, label: 'TXD', role: 'spare' },
  { pinNum: 17, label: 'G22', role: 'spare' },
  { pinNum: 18, label: 'G23', note: 'Relay', role: 'relay' },
  { pinNum: 19, label: 'GND', role: 'gnd' },
];

// Right row when Micro-USB is at TOP & chip face is UP (USB end = pin 1 -> RF antenna end = pin 19, RST side)
export const ESP32_38PIN_RIGHT: Esp32HeaderPin[] = [
  { pinNum: 1, label: 'V5', note: '5V', role: 'power5v' },
  { pinNum: 2, label: 'CMD', note: 'Flash', role: 'flash_no_touch' },
  { pinNum: 3, label: 'SD3', note: 'Flash', role: 'flash_no_touch' },
  { pinNum: 4, label: 'SD2', note: 'Flash', role: 'flash_no_touch' },
  { pinNum: 5, label: 'G13', role: 'spare' },
  { pinNum: 6, label: 'GND', role: 'gnd' },
  { pinNum: 7, label: 'G12', note: 'Boot!', role: 'flash_no_touch' },
  { pinNum: 8, label: 'G14', role: 'spare' },
  { pinNum: 9, label: 'G27', role: 'spare' },
  { pinNum: 10, label: 'G26', role: 'spare' },
  { pinNum: 11, label: 'G25', role: 'spare' },
  { pinNum: 12, label: 'G33', role: 'spare' },
  { pinNum: 13, label: 'G32', note: 'L3', role: 'adc_l3' },
  { pinNum: 14, label: 'G35', note: 'L2', role: 'adc_l2' },
  { pinNum: 15, label: 'G34', note: 'L1', role: 'adc_l1' },
  { pinNum: 16, label: 'SN', role: 'spare' },
  { pinNum: 17, label: 'SP', role: 'spare' },
  { pinNum: 18, label: 'EN', role: 'spare' },
  { pinNum: 19, label: '3V3', note: '3.3V', role: 'power3v3' },
];

export function getActivePhaseCount(mode: PhaseMode): number {
  if (mode === '1phase') return 1;
  if (mode === '2phase') return 2;
  return 3;
}

export function getPhaseLabel(mode: PhaseMode): string {
  if (mode === '1phase') return 'تک‌فاز (L1 + N)';
  if (mode === '2phase') return 'دوفاز (L1 + L2 + N)';
  return 'سه‌فاز (L1 + L2 + L3 + N)';
}

export function calculateResistors4k7(
  phaseMode: PhaseMode,
  voltageSenseMode: VoltageSenseMode
): ResistorBreakdown {
  const activePhases = getActivePhaseCount(phaseMode);
  const ds18b20Pullup = 1;
  const zmptDividers = voltageSenseMode === '5v_divider' ? activePhases * 2 : 0;
  const relayPulldownOptional = 0;
  const totalRequired = ds18b20Pullup + zmptDividers;
  return {
    ds18b20Pullup,
    zmptDividers,
    relayPulldownOptional,
    totalRequired,
    totalWithOptional: totalRequired,
  };
}

export function buildHardwareSpec(
  phaseMode: PhaseMode,
  voltageSenseMode: VoltageSenseMode,
  powerFeedMode: PowerFeedMode = 'micro_usb'
): HardwareSpecSummary {
  const activePhases = getActivePhaseCount(phaseMode);
  const resistors = calculateResistors4k7(phaseMode, voltageSenseMode);

  const dividerDesc =
    voltageSenseMode === '5v_divider'
      ? '۲ عدد مقاومت 4.7kΩ (تقسیم ۱:۲: OUT → 4.7kΩ → پین ADC → 4.7kΩ → GND)'
      : 'بدون مقاومت (تغذیه ZMPT با 3V3 و کاهش بهره پتانسیومتر W104)';

  const pins: PinAssignment[] = [
    {
      id: 'zmpt-l1',
      espLabel: 'G34',
      gpio: 34,
      adcChannel: 'ADC1_CH6',
      component: 'سنسور ولتاژ فاز ۱ (ZMPT101B #1)',
      componentPin: 'OUT',
      category: 'ac_l1',
      active: true,
      resistorNote: dividerDesc,
      safetyNote: 'فقط ورودی بدون Pull-up داخلی؛ روی ADC1 قرار دارد و با Wi-Fi تداخل ندارد.',
    },
    {
      id: 'zmpt-l2',
      espLabel: 'G35',
      gpio: 35,
      adcChannel: 'ADC1_CH7',
      component: 'سنسور ولتاژ فاز ۲ (ZMPT101B #2)',
      componentPin: 'OUT',
      category: 'ac_l2',
      active: activePhases >= 2,
      resistorNote: activePhases >= 2 ? dividerDesc : 'غیرفعال در حالت تک‌فاز',
      safetyNote:
        activePhases >= 2
          ? 'فقط ورودی بدون Pull-up داخلی؛ هم‌زمان با Wi-Fi کاملاً پایدار است.'
          : 'در حالت تک‌فاز متصل نمی‌شود و در نرم‌افزار غیرفعال می‌ماند.',
    },
    {
      id: 'zmpt-l3',
      espLabel: 'G32',
      gpio: 32,
      adcChannel: 'ADC1_CH4',
      component: 'سنسور ولتاژ فاز ۳ (ZMPT101B #3)',
      componentPin: 'OUT',
      category: 'ac_l3',
      active: activePhases >= 3,
      resistorNote: activePhases >= 3 ? dividerDesc : 'غیرفعال در حالت ۱ و ۲ فاز',
      safetyNote:
        activePhases >= 3
          ? 'پین ADC1 مجاور G35؛ مناسب برای چیدمان مرتب روی برد سوراخ‌دار.'
          : 'در حالت تک‌فاز و دوفاز متصل نمی‌شود و در نرم‌افزار غیرفعال می‌ماند.',
    },
    {
      id: 'ds18b20-data',
      espLabel: 'G4',
      gpio: 4,
      component: 'سنسور دمای DS18B20 (سیم زرد)',
      componentPin: 'DATA',
      category: 'signal',
      active: true,
      resistorNote: '۱ عدد مقاومت 4.7kΩ (Pull-Up بین سیم زرد/G4 و پین 3V3)',
      safetyNote: 'پروتکل دیجیتال 1-Wire است (نه آنالوگ)؛ با Wi-Fi تداخل ندارد.',
    },
    {
      id: 'relay-in',
      espLabel: 'G23',
      gpio: 23,
      component: 'ماژول رله 5V (JQC3F-05VDC-C)',
      componentPin: 'IN',
      category: 'signal',
      active: true,
      resistorNote: 'بدون نیاز به مقاومت (تست‌شده با درایور Open-Drain Hi-Z 2TY روی پین G23)',
      safetyNote: 'پین G23 در مد Hi-Z 2TY بدون هیچ مقاومت اضافه‌ای رله ۵V PNP را به‌طور کامل قطع و وصل می‌کند. کنتاکت COM از داخل برد به L1* وصل است و NO پس از اسنابر داخلی به خروجی A1 کنتاکتور می‌رود.',
    },
    {
      id: 'status-led',
      espLabel: 'G2',
      gpio: 2,
      component: 'LED آبی روی برد ESP32',
      componentPin: 'داخلی',
      category: 'power3v3',
      active: true,
      resistorNote: 'داخلی روی برد موجود است',
      safetyNote: 'اجرای الگوهای وضعیت (مشابه کد قبلی silentsho به همراه کدهای ولتاژ و MQTT).',
    },
  ];

  const contactorSpec =
    phaseMode === '3phase'
      ? 'کنتاکتور سه‌فاز (۲۵ تا ۶۳ آمپر، بوبین 220VAC) — روی برد یونیورسال فقط ۲ سیم A1 و A2 از ترمینال CONTACTOR به بوبین وصل می‌شوند (تغذیه L1*→COM و اسنابر داخلی روی برد مس‌کشی شده است).'
      : phaseMode === '2phase'
      ? 'کنتاکتور دوفاز / ۲ پل (۲۵ تا ۴۰ آمپر، بوبین 220VAC) — روی همان برد یونیورسال فقط ZMPT #1 و #2 نصب شده و A1/A2 به بوبین وصل می‌شوند.'
      : 'کنتاکتور تک‌فاز (۲۵ تا ۴۰ آمپر، بوبین 220VAC) — روی همان برد یونیورسال (بدون چاپ نقشه جدید) فقط ZMPT #1 نصب و L1*/N* بسته می‌شود و A1/A2 بوبین را فرمان می‌دهند.';

  const zmptVccLabel = voltageSenseMode === '5v_divider' ? 'V5 (5V)' : '3V3 (3.3V)';
  const capacitorNote =
    `خازن الکترولیتی 1000µF: پایه مثبت (+) بدون خط به ریل V5 و پایه منفی (نوار سفید/نقره‌ای -) به GND متصل شود تا افت ولتاژ لحظه‌ای در زمان کشیدن جریان رله و ارسال Wi-Fi خنثی شود. تغذیه ماژول‌های ZMPT101B از ${zmptVccLabel} تامین می‌شود.`;

  const powerAdapterNote =
    powerFeedMode === 'micro_usb'
      ? 'آداپتور 5V (1A واقعی) به پورت Micro-USB برد وصل می‌شود؛ برق از طریق دیود J107 روی برد به پایه V5 می‌آید و به رله، ZMPTها و خازن 1000µF می‌رسد. (توجه: اگر آداپتور شما زیر 1A واقعی مثل 500–700mA است، حالت تغذیه مستقیم ریل V5 امن‌تر است تا دیود USB داغ نشود و ریست رخ ندهد.)'
      : 'آداپتور 5V مستقیماً به ریل مشترک V5 (+) و GND (-) و خازن 1000µF لحیم/وصل می‌شود؛ با این کار جریان بویین رله و شارژ خازن از دیود کوچک USB عبور نمی‌کند و حتی با آداپتورهای ضعیف‌تر پایدارتر است. (موقع اتصال کابل برنامه‌ریزی به لپ‌تاپ، تغذیه آداپتور V5 را قطع کنید.)';

  return {
    phaseMode,
    phaseLabel: getPhaseLabel(phaseMode),
    activeZmptCount: activePhases,
    voltageSenseMode,
    powerFeedMode,
    resistors,
    capacitorNote,
    powerAdapterNote,
    contactorSpec,
    pins,
  };
}

export function validateAdc1Safety(spec: HardwareSpecSummary): {
  valid: boolean;
  violations: string[];
} {
  const violations: string[] = [];
  for (const pin of spec.pins) {
    if (!pin.active) continue;
    if (pin.id.startsWith('zmpt-')) {
      if (!ESP32_ADC1_GPIOS.has(pin.gpio)) {
        violations.push(`پین ${pin.espLabel} (GPIO${pin.gpio}) در ADC1 نیست!`);
      }
      if (ESP32_ADC2_GPIOS.has(pin.gpio)) {
        violations.push(`پین ${pin.espLabel} (GPIO${pin.gpio}) روی ADC2 است و با Wi-Fi تداخل دارد!`);
      }
    }
  }
  return {
    valid: violations.length === 0,
    violations,
  };
}

export function generateStandaloneHtml(
  phaseMode: PhaseMode,
  voltageSenseMode: VoltageSenseMode,
  powerFeedMode: PowerFeedMode = 'micro_usb'
): string {
  const spec = buildHardwareSpec(phaseMode, voltageSenseMode, powerFeedMode);
  const zmptVcc = voltageSenseMode === '5v_divider' ? 'V5 (5V)' : '3V3 (3.3V)';
  const feedLabel =
    powerFeedMode === 'micro_usb'
      ? 'ورودی از پورت Micro-USB برد (آداپتور 5V 1A)'
      : 'ورودی مستقیم به ریل V5 و GND (مناسب آداپتور زیر 1A)';

  const rowsHtml = spec.pins
    .map(
      (p) => `
      <tr style="opacity:${p.active ? '1' : '0.45'}">
        <td style="font-family:monospace;font-weight:700;direction:ltr">${p.espLabel} (GPIO${p.gpio})</td>
        <td>${p.component}</td>
        <td style="font-family:monospace;direction:ltr">${p.componentPin}</td>
        <td>${p.resistorNote}</td>
        <td>${p.active ? 'فعال' : 'غیرفعال'}</td>
      </tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>نقشه سیم‌کشی SilentSho Pro — ${spec.phaseLabel}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    body { font-family: 'Vazirmatn', 'Vazir', Tahoma, system-ui, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 20px; line-height: 1.75; }
    .container { max-width: 1200px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; }
    h1, h2 { margin-top: 0; color: #0f172a; }
    .meta { color: #475569; font-size: 13px; margin-bottom: 18px; border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; }
    .warn { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 12px 16px; border-radius: 8px; margin-bottom: 16px; font-size: 13px; }
    .info { background: #f0f9ff; border: 1px solid #bae6fd; color: #0c4a6e; padding: 12px 16px; border-radius: 8px; margin-bottom: 16px; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 10px 12px; text-align: right; }
    th { background: #f1f5f9; font-weight: 700; }
    .box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; margin-top: 16px; font-size: 13px; }
    code { font-family: Consolas, monospace; background: #e2e8f0; padding: 1px 6px; border-radius: 4px; direction: ltr; display: inline-block; }
  </style>
</head>
<body>
  <div class="container">
    <h1>نقشه سیم‌کشی سخت‌افزار SilentSho Pro</h1>
    <div class="meta">
      پیکربندی انتخاب‌شده: <strong>${spec.phaseLabel}</strong> ·
      تغذیه ZMPT101B: <strong>${zmptVcc}</strong> ·
      تعداد مقاومت 4.7kΩ مورد نیاز: <strong>${spec.resistors.totalRequired} عدد (رله بدون مقاومت)</strong>
    </div>

    <div class="warn">
      <strong>قوانین مهم نسخه یونیورسال و ایمنی برق شهری:</strong><br/>
      ۱. <strong>برد تک‌مدل یونیورسال:</strong> برای تک‌فاز نیازی به برد جدید نیست؛ روی همین برد ۳فاز فقط ماژول <code>ZMPT #1</code> را لحیم و فقط <code>L1*</code> و <code>N*</code> را پیچ کنید.<br/>
      ۲. <strong>سیم‌کشی داخلی رله و اسنابر:</strong> مسیر <code>L1* → COM</code> رله، نول مشترک <code>N*</code> و اسنابر موازی بوبین (<code>X2 104K + 100Ω 2W + 14D431K</code>) همگی داخل مس برد متصل هستند؛ فقط ۳ ترمینال ساده (<code>5V IN</code> · <code>AC IN</code> · <code>CONTACTOR A1/A2</code>) بیرون برد سیم می‌خورند.<br/>
      ۳. برق اصلی ماینرها را مستقیم از رله آبی <code>JQC3F</code> عبور ندهید؛ ترمینال <code>A1/A2</code> فقط بوبین کنتاکتور صنعتی را قطع و وصل می‌کند.
    </div>

    <div class="info">
      <strong>توضیح تغذیه آداپتور (≤1A) و خازن 1000µF:</strong><br/>
      • ${spec.powerAdapterNote}<br/>
      • ${spec.capacitorNote}<br/>
      • کنتاکتور پیشنهادی: ${spec.contactorSpec}
    </div>

    <h2>جدول کامل اتصالات پین به پین (ESP32 CP2102 38-Pin)</h2>
    <table>
      <thead>
        <tr>
          <th>پین ESP32</th>
          <th>ماژول / سنسور</th>
          <th>پین ماژول</th>
          <th>نحوه استفاده از مقاومت 4.7kΩ</th>
          <th>وضعیت</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
        <tr>
          <td style="font-family:monospace;font-weight:700;direction:ltr">V5 (5V)</td>
          <td>رله JQC3F + تغذیه ZMPT (${voltageSenseMode === '5v_divider' ? 'فعال' : 'از 3V3'}) + خازن (+)</td>
          <td style="font-family:monospace;direction:ltr">VCC / (+)</td>
          <td>خازن 1000µF: پایه مثبت (+) بدون نوار به V5</td>
          <td>فعال</td>
        </tr>
        <tr>
          <td style="font-family:monospace;font-weight:700;direction:ltr">3V3 (3.3V)</td>
          <td>DS18B20 (سیم قرمز) + یک سر مقاومت Pull-Up</td>
          <td style="font-family:monospace;direction:ltr">VCC</td>
          <td>مقاومت 4.7kΩ بین 3V3 و G4</td>
          <td>فعال</td>
        </tr>
        <tr>
          <td style="font-family:monospace;font-weight:700;direction:ltr">GND</td>
          <td>مشترک رله + ZMPTها + DS18B20 (مشکی) + خازن (-)</td>
          <td style="font-family:monospace;direction:ltr">GND / (-)</td>
          <td>پایه منفی خازن 1000µF (سمت نوار سفید/نقره‌ای) به GND</td>
          <td>فعال</td>
        </tr>
      </tbody>
    </table>

    <div class="box">
      <strong>مراحل تست پیش از وصل برق 220V:</strong><br/>
      ۱. ابتدا بدون اتصال برق شهری، فقط آداپتور 5V را وصل کنید و مطمئن شوید خازن 1000µF داغ نمی‌شود.<br/>
      ۲. درایور رله روی حالت پیش‌فرض <code>Open-Drain Hi-Z 2TY (بدون نیاز به مقاومت)</code> تنظیم است؛ دکمه <strong>تست ۶۰ ثانیه‌ای رله (بدون ۲۲۰V)</strong> را در پنل یا <code>/tech</code> بزنید تا تیک مکانیکی رله را بشنوید.<br/>
      ۳. پس از نصب تقسیم‌کننده <code>4.7kΩ / 4.7kΩ</code>، با مولتی‌متر ولتاژ DC پایه <code>G34/G35/G32</code> را اندازه بگیرید؛ باید حدود <code>1.25V</code> باشد (هرگز بالای <code>3.0V</code> نرود).<br/>
      ۴. پتانسیومتر آبی <code>W104</code> روی هر ZMPT101B را طوری تنظیم کنید که در 220VAC شکل موج تمیز و بدون اشباع به دست آید.
    </div>
  </div>
</body>
</html>`;
}
