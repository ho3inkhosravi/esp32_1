import {
  ESP32_38PIN_LEFT,
  ESP32_38PIN_RIGHT,
  getActivePhaseCount,
  PhaseMode,
  VoltageSenseMode,
} from './wiringModel';

export type EspRowSpacingMm = 25.4 | 22.86;

export interface PcbDesignConfig {
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
  espRowSpacingMm: EspRowSpacingMm;
  includeRelayPulldown: boolean;
}

export interface PcbPoint {
  x: number;
  y: number;
}

export interface PcbPad {
  id: string;
  net: string;
  x: number;
  y: number;
  shape: 'circle' | 'oval';
  widthMm: number;
  heightMm: number;
  drillMm: number;
  label?: string;
}

export interface PcbTrace {
  id: string;
  net: string;
  widthMm: number;
  points: PcbPoint[];
}

export interface PcbJumperWire {
  id: string;
  net: string;
  label: string;
  from: PcbPoint;
  to: PcbPoint;
}

export interface PcbModuleOutline {
  id: string;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  kind: 'esp32' | 'zmpt' | 'relay' | 'terminal' | 'resistor' | 'capacitor';
  active: boolean;
  details?: string;
}

export interface PcbKeepoutZone {
  id: string;
  label: string;
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  kind: 'antenna' | 'hv_ac';
}

export interface PcbMountingHole {
  id: string;
  x: number;
  y: number;
  drillMm: number;
  ringMm: number;
}

export interface PcbDatasheetSpec {
  moduleName: string;
  dimensionsMm: string;
  pitchMm: string;
  notes: string;
}

export interface PcbDrcResult {
  passed: boolean;
  errors: string[];
  traceCrossings: number;
  outOfBoundsCount: number;
  antennaViolations: number;
  hvClearanceViolations: number;
  edgeConnectorsAligned: boolean;
}

export interface PcbLayout {
  boardWidthMm: number;
  boardHeightMm: number;
  config: PcbDesignConfig;
  pads: PcbPad[];
  traces: PcbTrace[];
  jumpers: PcbJumperWire[];
  modules: PcbModuleOutline[];
  keepouts: PcbKeepoutZone[];
  mountingHoles: PcbMountingHole[];
  datasheets: PcbDatasheetSpec[];
  drc: PcbDrcResult;
}

export const MODULE_DATASHEETS: PcbDatasheetSpec[] = [
  {
    moduleName: 'ESP32 DevKit CP2102 (۳۸ پین هدر زرد)',
    dimensionsMm: '52.0 × 27.9 mm (فاصله پین‌ها: 45.72 × 25.40 mm یا 22.86 mm)',
    pitchMm: '2.54 mm (100 mil) در ردیف · ردیف به ردیف 10 سوراخ (25.4 mm) یا 9 سوراخ (22.86 mm)',
    notes: 'با USB رو به راست و آنتن رو به چپ بدون هیچ مس زیر آنتن روی برد سوراخ‌خور قرار می‌گیرد.',
  },
  {
    moduleName: 'ماژول سنسور ولتاژ ZMPT101B (AC_Voltage_LM358_V3)',
    dimensionsMm: '49.5 × 19.4 mm',
    pitchMm: 'هدر 4 پین 2.54 mm (VCC, OUT, GND, GND) · ترمینال L/N پیچ‌دار 5.0 mm',
    notes: 'ترمینال سبز 220V روی لبه پایینی برد قرار می‌گیرد و هدر 5V با فاصله ایمن در بالا.',
  },
  {
    moduleName: 'ماژول رله تک‌کانال 5V (JQC3F-05VDC-C)',
    dimensionsMm: '43.5 × 17.5 mm',
    pitchMm: 'هدر 3 پین 2.54 mm (IN, GND, VCC) · ترمینال NO/COM/NC پیچ‌دار 5.08 mm',
    notes: 'ترمینال کنتاکتور دقیقاً هم‌ردیف ترمینال‌های 220V روی لبه پایینی برد قرار می‌گیرد.',
  },
  {
    moduleName: 'ترمینال‌های ورودی 5V DC و سنسور دمای DS18B20',
    dimensionsMm: 'KF301 (2P = 10.2×7.6 mm · 3P = 15.2×7.6 mm)',
    pitchMm: '5.08 mm (سوراخ‌کاری 1.2 mm)',
    notes: 'تمام اتصالات سیم خارجی (5V، دما، کنتاکتور، فاز ۱ تا ۳) در یک ردیف روی لبه پایین برد است.',
  },
  {
    moduleName: 'مقاومت‌های 4.7kΩ (¼ وات) و خازن الکترولیتی 1000µF',
    dimensionsMm: 'مقاومت: گام 10.16 mm (تا 13.2 mm) · خازن: قطر 10 mm، گام 5.0 mm',
    pitchMm: '10.16 mm / 5.0 mm (پد 2.6 mm مناسب اسیدکاری خانگی)',
    notes: 'پدهای ضخیم با مرکز سفید برای راهنمای مته 0.9 mm و ضخامت مسیر حداقل 1.0 تا 2.2 mm.',
  },
];

// --- Pure geometry helpers for DRC ---
function ccw(a: PcbPoint, b: PcbPoint, c: PcbPoint): number {
  return (c.y - a.y) * (b.x - a.x) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(p: PcbPoint, q: PcbPoint, r: PcbPoint): boolean {
  return (
    q.x <= Math.max(p.x, r.x) + 1e-6 &&
    q.x >= Math.min(p.x, r.x) - 1e-6 &&
    q.y <= Math.max(p.y, r.y) + 1e-6 &&
    q.y >= Math.min(p.y, r.y) - 1e-6
  );
}

export function segmentsIntersect(a1: PcbPoint, a2: PcbPoint, b1: PcbPoint, b2: PcbPoint): boolean {
  const d1 = ccw(b1, b2, a1);
  const d2 = ccw(b1, b2, a2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);

  if (((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
      ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))) {
    return true;
  }
  if (Math.abs(d1) <= 1e-6 && onSegment(b1, a1, b2)) return true;
  if (Math.abs(d2) <= 1e-6 && onSegment(b1, a2, b2)) return true;
  if (Math.abs(d3) <= 1e-6 && onSegment(a1, b1, a2)) return true;
  if (Math.abs(d4) <= 1e-6 && onSegment(a1, b2, a2)) return true;
  return false;
}

function segmentHitsRect(p1: PcbPoint, p2: PcbPoint, rx: number, ry: number, rw: number, rh: number): boolean {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  if (maxX < rx || minX > rx + rw || maxY < ry || minY > ry + rh) return false;

  // Check endpoints inside rect
  const inRect = (p: PcbPoint) => p.x >= rx && p.x <= rx + rw && p.y >= ry && p.y <= ry + rh;
  if (inRect(p1) || inRect(p2)) return true;

  // Check intersection with rect edges
  const tl = { x: rx, y: ry };
  const tr = { x: rx + rw, y: ry };
  const br = { x: rx + rw, y: ry + rh };
  const bl = { x: rx, y: ry + rh };
  return (
    segmentsIntersect(p1, p2, tl, tr) ||
    segmentsIntersect(p1, p2, tr, br) ||
    segmentsIntersect(p1, p2, br, bl) ||
    segmentsIntersect(p1, p2, bl, tl)
  );
}

export function runPcbDrc(layout: Omit<PcbLayout, 'drc'>): PcbDrcResult {
  const errors: string[] = [];
  let traceCrossings = 0;
  let outOfBoundsCount = 0;
  let antennaViolations = 0;
  let hvClearanceViolations = 0;

  const { boardWidthMm: W, boardHeightMm: H, pads, traces, keepouts, modules } = layout;

  for (const pad of pads) {
    if (
      pad.x - pad.widthMm / 2 < 0 ||
      pad.x + pad.widthMm / 2 > W ||
      pad.y - pad.heightMm / 2 < 0 ||
      pad.y + pad.heightMm / 2 > H
    ) {
      outOfBoundsCount++;
      errors.push(`پد ${pad.id} از محدوده برد خارج شده است.`);
    }
  }

  for (const tr of traces) {
    for (const pt of tr.points) {
      if (pt.x < 0.5 || pt.x > W - 0.5 || pt.y < 0.5 || pt.y > H - 0.5) {
        outOfBoundsCount++;
        errors.push(`مسیر ${tr.id} به لبه برد نزدیک یا خارج از برد است.`);
      }
    }
  }

  // Segment-vs-segment intersection between distinct electrical nets
  for (let i = 0; i < traces.length; i++) {
    const tA = traces[i];
    for (let j = i + 1; j < traces.length; j++) {
      const tB = traces[j];
      if (tA.net === tB.net) continue;
      for (let a = 0; a < tA.points.length - 1; a++) {
        for (let b = 0; b < tB.points.length - 1; b++) {
          if (segmentsIntersect(tA.points[a], tA.points[a + 1], tB.points[b], tB.points[b + 1])) {
            traceCrossings++;
            errors.push(`تقاطع مس تک‌لایه بین ${tA.id} (${tA.net}) و ${tB.id} (${tB.net})`);
          }
        }
      }
    }
  }

  // Keepout checks: no copper traces inside Antenna keepout or HV AC isolation zone
  const antKeepout = keepouts.find((k) => k.kind === 'antenna');
  if (antKeepout) {
    for (const tr of traces) {
      for (let s = 0; s < tr.points.length - 1; s++) {
        if (
          segmentHitsRect(
            tr.points[s],
            tr.points[s + 1],
            antKeepout.x,
            antKeepout.y,
            antKeepout.widthMm,
            antKeepout.heightMm
          )
        ) {
          antennaViolations++;
          errors.push(`مسیر ${tr.id} وارد ناحیه ممنوعه آنتن Wi-Fi شده است.`);
        }
      }
    }
  }

  const hvKeepout = keepouts.find((k) => k.kind === 'hv_ac');
  if (hvKeepout) {
    for (const tr of traces) {
      for (let s = 0; s < tr.points.length - 1; s++) {
        if (
          segmentHitsRect(
            tr.points[s],
            tr.points[s + 1],
            hvKeepout.x,
            hvKeepout.y,
            hvKeepout.widthMm,
            hvKeepout.heightMm
          )
        ) {
          hvClearanceViolations++;
          errors.push(`مسیر ${tr.id} وارد حریم ایزولاسیون 220VAC شده است.`);
        }
      }
    }
  }

  // All external user terminals sit along the bottom long edge (y >= 88mm)
  const edgeConnectorsAligned = modules
    .filter((m) => m.kind === 'terminal' || m.kind === 'relay' || m.kind === 'zmpt')
    .every((m) => m.y + m.heightMm >= 90);

  return {
    passed:
      errors.length === 0 &&
      traceCrossings === 0 &&
      outOfBoundsCount === 0 &&
      antennaViolations === 0 &&
      hvClearanceViolations === 0 &&
      edgeConnectorsAligned,
    errors,
    traceCrossings,
    outOfBoundsCount,
    antennaViolations,
    hvClearanceViolations,
    edgeConnectorsAligned,
  };
}

export function buildSingleSidedPcbLayout(config: PcbDesignConfig): PcbLayout {
  const boardWidthMm = 150.0;
  const boardHeightMm = 100.0;
  const activePhases = getActivePhaseCount(config.phaseMode);
  const isDivider = config.voltageSenseMode === '5v_divider';

  const pads: PcbPad[] = [];
  const traces: PcbTrace[] = [];
  const jumpers: PcbJumperWire[] = [];
  const modules: PcbModuleOutline[] = [];

  // 1. Mounting Holes (M3: 3.2mm drill, 6.4mm ring) — placed completely clear of GND perimeter trace
  const mountingHoles: PcbMountingHole[] = [
    { id: 'MH1', x: 6.0, y: 6.0, drillMm: 3.2, ringMm: 6.4 },
    { id: 'MH2', x: 139.0, y: 10.5, drillMm: 3.2, ringMm: 6.4 },
    { id: 'MH3', x: 6.0, y: 80.5, drillMm: 3.2, ringMm: 6.4 },
    { id: 'MH4', x: 144.0, y: 80.5, drillMm: 3.2, ringMm: 6.4 },
  ];

  // 2. ESP32 38-Pin CP2102 (Rotated 90 deg CW: Antenna Left, USB Right)
  // Upright orientation had Left=CLK..GND, Right=V5..3V3.
  // Rotated 90 deg CW:
  //   - Top row (Y = rowYTop) is CLK (Right Pin 1) .. GND (Left Pin 19)
  //   - Bot row (Y = rowYBot) is V5  (Right Pin 1) .. 3V3 (Left Pin 19)
  const espPin19X = 40.0;
  const rowYTop = 9.5;
  const rowYBot = Number((rowYTop + config.espRowSpacingMm).toFixed(2)); // 34.90 (25.4mm) or 32.36 (22.86mm)

  modules.push({
    id: 'U1-ESP32',
    title: 'ESP32 CP2102 (38-Pin)',
    subtitle: `فاصله ردیف: ${config.espRowSpacingMm}mm · USB راست`,
    x: espPin19X - 9.0,
    y: rowYTop - 1.5,
    widthMm: 56.5,
    heightMm: config.espRowSpacingMm + 3.0,
    kind: 'esp32',
    active: true,
    details: 'آنتن در سمت چپ بالای برد با حریم خالی بدون مس (Wi-Fi تمیز) و پورت USB در راست آزاد برای کابل.',
  });

  // Top Row: ESP32_38PIN_LEFT (Pin 19=GND at X=40.0 -> Pin 1=CLK at X=85.72)
  ESP32_38PIN_LEFT.forEach((pin) => {
    const px = Number((espPin19X + (19 - pin.pinNum) * 2.54).toFixed(2));
    const net =
      pin.role === 'ds18b20'
        ? 'DATA_G4'
        : pin.role === 'relay'
        ? 'RELAY_G23'
        : pin.pinNum === 13
        ? 'GND'
        : `ESP_NC_L${pin.pinNum}`;
    pads.push({
      id: `U1-L-${pin.pinNum}-${pin.label}`,
      net,
      x: px,
      y: rowYTop,
      shape: 'oval',
      widthMm: 1.85,
      heightMm: 2.75,
      drillMm: 0.9,
      label: pin.label,
    });
  });

  // Bottom Row: ESP32_38PIN_RIGHT (Pin 19=3V3 at X=40.0 -> Pin 1=V5 at X=85.72)
  ESP32_38PIN_RIGHT.forEach((pin) => {
    const px = Number((espPin19X + (19 - pin.pinNum) * 2.54).toFixed(2));
    const net =
      pin.role === 'power5v'
        ? '5V'
        : pin.role === 'power3v3'
        ? '3V3'
        : pin.role === 'adc_l1'
        ? 'ADC_L1'
        : pin.role === 'adc_l2'
        ? 'ADC_L2'
        : pin.role === 'adc_l3'
        ? 'ADC_L3'
        : pin.pinNum === 6
        ? 'GND_NC'
        : `ESP_NC_R${pin.pinNum}`;
    pads.push({
      id: `U1-R-${pin.pinNum}-${pin.label}`,
      net,
      x: px,
      y: rowYBot,
      shape: 'oval',
      widthMm: 1.85,
      heightMm: 2.75,
      drillMm: 0.9,
      label: pin.label,
    });
  });

  const espPinX = (pinNum: number) => Number((espPin19X + (19 - pinNum) * 2.54).toFixed(2));

  // Keepout 1: Wi-Fi PCB Meander Antenna (Left of Pin 19, X=26..38.8, Y=7..35)
  const keepouts: PcbKeepoutZone[] = [
    {
      id: 'KO-ANTENNA',
      label: 'ناحیه ممنوعه مس (آنتن Wi-Fi)',
      x: 26.2,
      y: 7.4,
      widthMm: 12.6,
      heightMm: config.espRowSpacingMm + 4.2,
      kind: 'antenna',
    },
    {
      id: 'KO-HVAC',
      label: 'حریم ایزولاسیون 220VAC (بدون مسیر DC)',
      x: 41.0,
      y: 66.0,
      widthMm: 103.0,
      heightMm: 33.0,
      kind: 'hv_ac',
    },
  ];

  // 3. Bottom Edge External Connector Bank (Y = 92.5mm along 150mm width)
  const edgeY = 92.5;

  // J1: DS18B20 3-Pin Terminal (5.08mm pitch)
  const ds3v3X = 12.92;
  const dsDataX = 18.0;
  const dsGndX = 23.08;
  pads.push(
    { id: 'J_TEMP-1-3V3', net: '3V3', x: ds3v3X, y: edgeY, shape: 'circle', widthMm: 3.1, heightMm: 3.1, drillMm: 1.2, label: '3V3' },
    { id: 'J_TEMP-2-DATA', net: 'DATA_G4', x: dsDataX, y: edgeY, shape: 'circle', widthMm: 3.1, heightMm: 3.1, drillMm: 1.2, label: 'DAT' },
    { id: 'J_TEMP-3-GND', net: 'GND', x: dsGndX, y: edgeY, shape: 'circle', widthMm: 3.1, heightMm: 3.1, drillMm: 1.2, label: 'GND' }
  );
  modules.push({
    id: 'J_TEMP',
    title: 'DS18B20 (دما)',
    subtitle: '3-Pin 5.08mm',
    x: 10.0,
    y: 88.2,
    widthMm: 16.0,
    heightMm: 9.2,
    kind: 'terminal',
    active: true,
    details: 'قرمز: 3V3 · زرد: DATA (G4) · مشکی: GND',
  });

  // J2: 5V DC Adapter Input 2-Pin Terminal (5.08mm pitch, Pin 1=GND left, Pin 2=+5V right)
  const inGndX = 29.5;
  const in5vX = 34.58;
  pads.push(
    { id: 'J_5V-1-GND', net: 'GND', x: inGndX, y: edgeY, shape: 'circle', widthMm: 3.2, heightMm: 3.2, drillMm: 1.2, label: 'GND' },
    { id: 'J_5V-2-VCC', net: '5V', x: in5vX, y: edgeY, shape: 'circle', widthMm: 3.2, heightMm: 3.2, drillMm: 1.2, label: '+5V' }
  );
  modules.push({
    id: 'J_5V',
    title: '5V DC IN',
    subtitle: '2-Pin 5.08mm',
    x: 26.8,
    y: 88.2,
    widthMm: 10.5,
    heightMm: 9.2,
    kind: 'terminal',
    active: true,
    details: 'ورودی مستقیم 5V آداپتور (برای آداپتور زیر 1A یا تغذیه یکپارچه برد).',
  });

  // M_RELAY: 1-Channel Relay JQC3F-05VDC-C (17.5 x 43.5mm)
  // Screw terminals (NO/COM/NC) at bottom edge (Y=94), 3-pin header at Y=52.76 (L->R: IN, GND, VCC)
  const relayInX = 48.46;
  const relayGndX = 51.0;
  const relayVccX = 53.54;
  const relayHdrY = 52.76;
  pads.push(
    { id: 'RELAY-1-IN', net: 'RELAY_G23', x: relayInX, y: relayHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'IN' },
    { id: 'RELAY-2-GND', net: 'GND', x: relayGndX, y: relayHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'GND' },
    { id: 'RELAY-3-VCC', net: '5V', x: relayVccX, y: relayHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'VCC' }
  );
  modules.push({
    id: 'M_RELAY',
    title: 'رله 5V JQC3F',
    subtitle: 'NO / COM / NC',
    x: 42.25,
    y: 50.5,
    widthMm: 17.5,
    heightMm: 44.5,
    kind: 'relay',
    active: true,
    details: 'ابعاد واقعی ماژول آبی: 43.5×17.5 mm · ترمینال کنتاکتور در لبه پایین، هدر فرمان در بالا.',
  });

  // 4. Discrete Filter Capacitor 1000uF (5.0mm pitch, 10mm body: - left, + right)
  const capMinusX = 29.58;
  const capPlusX = 34.58;
  const capY = 52.0;
  pads.push(
    { id: 'C1-MINUS', net: 'GND', x: capMinusX, y: capY, shape: 'circle', widthMm: 2.7, heightMm: 2.7, drillMm: 1.0, label: '-' },
    { id: 'C1-PLUS', net: '5V', x: capPlusX, y: capY, shape: 'circle', widthMm: 2.7, heightMm: 2.7, drillMm: 1.0, label: '+' }
  );
  modules.push({
    id: 'C1-1000uF',
    title: '1000µF',
    subtitle: '± 5.0mm',
    x: 27.08,
    y: 47.0,
    widthMm: 10.0,
    heightMm: 10.0,
    kind: 'capacitor',
    active: true,
    details: 'خازن 1000µF کنار رله و ورودی 5V جهت حذف افت ولتاژ لحظه‌ای.',
  });

  // 5. DS18B20 Pull-Up 4.7kΩ (10.16mm vertical at X=18.0 between 3V3 stub and DATA trace)
  const rPuTopY = 67.84;
  const rPuBotY = 78.0;
  pads.push(
    { id: 'R_PU-3V3', net: '3V3', x: dsDataX, y: rPuTopY, shape: 'circle', widthMm: 2.6, heightMm: 2.6, drillMm: 0.9, label: '4.7k' },
    { id: 'R_PU-DATA', net: 'DATA_G4', x: dsDataX, y: rPuBotY, shape: 'circle', widthMm: 2.6, heightMm: 2.6, drillMm: 0.9, label: '4.7k' }
  );
  modules.push({
    id: 'R_PU',
    title: '4.7kΩ PU',
    subtitle: 'G4 ↔ 3V3',
    x: 16.0,
    y: rPuTopY + 1.5,
    widthMm: 4.0,
    heightMm: 7.2,
    kind: 'resistor',
    active: true,
  });

  // Optional 4.7kΩ Relay Pull-Down (G23 -> GND)
  if (config.includeRelayPulldown) {
    const rPdX = 39.2;
    pads.push(
      { id: 'R_PD-G23', net: 'RELAY_G23', x: rPdX, y: 42.6, shape: 'circle', widthMm: 2.6, heightMm: 2.6, drillMm: 0.9, label: '4.7k' },
      { id: 'R_PD-GND', net: 'GND', x: rPdX, y: 55.3, shape: 'circle', widthMm: 2.6, heightMm: 2.6, drillMm: 0.9, label: '4.7k' }
    );
    modules.push({
      id: 'R_PD',
      title: '4.7kΩ PD',
      subtitle: 'G23 ↔ GND',
      x: rPdX - 1.8,
      y: 44.8,
      widthMm: 3.6,
      heightMm: 8.2,
      kind: 'resistor',
      active: true,
    });
  }

  // 6. Three ZMPT101B Voltage Sensors (19.4 x 49.5mm) along bottom-right edge
  const zmptConfigs = [
    { idx: 1, label: 'L1 / N', xStart: 68.0, adcNet: 'ADC_L1', espPin: 15, active: true },
    { idx: 2, label: 'L2 / N', xStart: 93.0, adcNet: 'ADC_L2', espPin: 14, active: activePhases >= 2 },
    { idx: 3, label: 'L3 / N', xStart: 118.0, adcNet: 'ADC_L3', espPin: 13, active: activePhases >= 3 },
  ];

  const zmptHdrY = 51.5;
  const dividerNodeY = 41.34; // 51.5 - 10.16mm (exact 1/4W resistor pitch!)
  const bus5vY = 46.8;
  const busGndY = 59.5;
  const rBotGndY = 56.0; // 56.0 - 41.34 = 14.66mm clean span bridging over 5V bus, 4.5mm below header pad

  zmptConfigs.forEach((z) => {
    const xVcc = Number((z.xStart + 5.89).toFixed(2));
    const xOut = Number((xVcc + 2.54).toFixed(2));
    const xGnd1 = Number((xVcc + 5.08).toFixed(2));
    const xGnd2 = Number((xVcc + 7.62).toFixed(2));

    modules.push({
      id: `M_ZMPT${z.idx}`,
      title: `ZMPT #${z.idx} (${z.label})`,
      subtitle: '49.5×19.4mm',
      x: z.xStart,
      y: 49.0,
      widthMm: 19.4,
      heightMm: 49.5,
      kind: 'zmpt',
      active: z.active,
      details: `ترمینال 220VAC (${z.label}) در لبه پایین · هدر 4 پین (VCC, OUT, GND, GND) در Y=51.5mm.`,
    });

    pads.push(
      { id: `Z${z.idx}-VCC`, net: isDivider ? '5V' : '3V3_Z', x: xVcc, y: zmptHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'VCC' },
      { id: `Z${z.idx}-OUT`, net: `${z.adcNet}_RAW`, x: xOut, y: zmptHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'OUT' },
      { id: `Z${z.idx}-GND1`, net: 'GND', x: xGnd1, y: zmptHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'GND' },
      { id: `Z${z.idx}-GND2`, net: 'GND', x: xGnd2, y: zmptHdrY, shape: 'oval', widthMm: 1.85, heightMm: 2.75, drillMm: 0.9, label: 'GND' }
    );

    // Top of Ra / Rb divider pads (always present cleanly; in 3V3 mode Rb is unpopulated)
    pads.push(
      { id: `R${z.idx}A-TOP`, net: z.adcNet, x: xOut, y: dividerNodeY, shape: 'circle', widthMm: 2.5, heightMm: 2.5, drillMm: 0.9, label: '4.7k' }
    );

    if (isDivider) {
      pads.push(
        { id: `R${z.idx}B-TOP`, net: z.adcNet, x: xGnd1, y: dividerNodeY, shape: 'circle', widthMm: 2.5, heightMm: 2.5, drillMm: 0.9, label: '4.7k' },
        { id: `R${z.idx}B-BOT`, net: 'GND', x: xGnd1, y: rBotGndY, shape: 'circle', widthMm: 2.5, heightMm: 2.5, drillMm: 0.9, label: 'GND' }
      );
      // Midpoint bridge between Ra top and Rb top
      traces.push({
        id: `T-Z${z.idx}-MID`,
        net: z.adcNet,
        widthMm: 1.0,
        points: [
          { x: xOut, y: dividerNodeY },
          { x: xGnd1, y: dividerNodeY },
        ],
      });
      // Rb bottom pad down to GND bus + GND header pins down to GND bus
      traces.push({
        id: `T-Z${z.idx}-GND1`,
        net: 'GND',
        widthMm: 1.2,
        points: [
          { x: xGnd1, y: zmptHdrY },
          { x: xGnd1, y: busGndY },
        ],
      });
      traces.push({
        id: `T-Z${z.idx}-GND2`,
        net: 'GND',
        widthMm: 1.2,
        points: [
          { x: xGnd2, y: zmptHdrY },
          { x: xGnd2, y: busGndY },
        ],
      });
      modules.push(
        {
          id: `R${z.idx}A`,
          title: `4.7k`,
          subtitle: `R${z.idx}a`,
          x: xOut - 1.4,
          y: dividerNodeY + 1.5,
          widthMm: 2.8,
          heightMm: 7.2,
          kind: 'resistor',
          active: z.active,
        },
        {
          id: `R${z.idx}B`,
          title: `4.7k`,
          subtitle: `R${z.idx}b`,
          x: xGnd1 - 1.4,
          y: dividerNodeY + 2.8,
          widthMm: 2.8,
          heightMm: 7.6,
          kind: 'resistor',
          active: z.active,
        }
      );
    } else {
      traces.push({
        id: `T-Z${z.idx}-GND1`,
        net: 'GND',
        widthMm: 1.2,
        points: [
          { x: xGnd1, y: zmptHdrY },
          { x: xGnd1, y: busGndY },
        ],
      });
      traces.push({
        id: `T-Z${z.idx}-GND2`,
        net: 'GND',
        widthMm: 1.2,
        points: [
          { x: xGnd2, y: zmptHdrY },
          { x: xGnd2, y: busGndY },
        ],
      });
      // In 3.3V direct mode, bridge OUT directly to ADC divider node without pull-down
      jumpers.push({
        id: `JZ${z.idx}`,
        net: z.adcNet,
        label: `JZ${z.idx} (10.16mm)`,
        from: { x: xOut, y: zmptHdrY },
        to: { x: xOut, y: dividerNodeY },
      });
      // Daisy-chain ZMPT VCC on top side to 3V3 rail (instead of 5V bus)
      jumpers.push({
        id: `JZV${z.idx}`,
        net: '3V3_Z',
        label: `JZV${z.idx} (3V3→ZMPT)`,
        from:
          z.idx === 1
            ? { x: espPin19X, y: rowYBot }
            : { x: Number((zmptConfigs[z.idx - 2].xStart + 5.89).toFixed(2)), y: zmptHdrY },
        to: { x: xVcc, y: zmptHdrY },
      });
    }

    // VCC pin up to 5V bus (Y=46.8) ONLY in 5V Divider mode
    if (isDivider) {
      traces.push({
        id: `T-Z${z.idx}-VCC`,
        net: '5V',
        widthMm: 1.4,
        points: [
          { x: xVcc, y: zmptHdrY },
          { x: xVcc, y: bus5vY },
        ],
      });
    }
  });

  // 7. Copper Trace Routing (Strictly Non-Intersecting, 45° Miters, Thick Acid-Safe Traces)

  // --- A. Main 5V Power Bus (2.0mm wide) ---
  // Starts at ESP32 V5 (Pin 1: 85.72, rowYBot) -> Right to 141.5 -> Down to 46.8 -> Left across to 34.58 (C1+) -> J4 bridges GND bus -> J_5V (+5V)
  const j4TopY = 55.2;
  const j4BotY = 65.36; // 10.16mm vertical bridge over GND bus at Y=59.0
  pads.push(
    { id: 'J4-A', net: '5V', x: capPlusX, y: j4TopY, shape: 'circle', widthMm: 2.6, heightMm: 2.6, drillMm: 1.0, label: 'J4' },
    { id: 'J4-B', net: '5V', x: in5vX, y: j4BotY, shape: 'circle', widthMm: 2.6, heightMm: 2.6, drillMm: 1.0, label: 'J4' }
  );
  jumpers.push({
    id: 'J4',
    net: '5V',
    label: 'J4 (10.16mm)',
    from: { x: capPlusX, y: j4TopY },
    to: { x: in5vX, y: j4BotY },
  });
  traces.push({
    id: 'T-5V-MAIN',
    net: '5V',
    widthMm: 2.0,
    points: [
      { x: espPinX(1), y: rowYBot },
      { x: 140.0, y: rowYBot },
      { x: 141.5, y: rowYBot + 1.5 },
      { x: 141.5, y: bus5vY - 1.5 },
      { x: 140.0, y: bus5vY },
      { x: capPlusX, y: bus5vY },
      { x: capPlusX, y: j4TopY },
    ],
  });
  traces.push({
    id: 'T-5V-IN-DROP',
    net: '5V',
    widthMm: 2.0,
    points: [
      { x: in5vX, y: j4BotY },
      { x: in5vX, y: edgeY },
    ],
  });
  traces.push({
    id: 'T-5V-RELAY',
    net: '5V',
    widthMm: 1.6,
    points: [
      { x: relayVccX, y: bus5vY },
      { x: relayVccX, y: relayHdrY },
    ],
  });

  // --- B. Main Star GND Bus (2.2mm wide) ---
  // ESP32 Pin 13 GND (55.24, 9.5) -> Up to Y=2.2 -> Right to 146.5 (cleanly outside MH2) -> Down to Y=59.5 -> Left to 23.08 (DS18B20 GND)
  traces.push({
    id: 'T-GND-MAIN',
    net: 'GND',
    widthMm: 2.2,
    points: [
      { x: espPinX(13), y: rowYTop },
      { x: espPinX(13), y: 2.2 },
      { x: 145.0, y: 2.2 },
      { x: 146.5, y: 3.7 },
      { x: 146.5, y: busGndY - 1.5 },
      { x: 145.0, y: busGndY },
      { x: dsGndX, y: busGndY },
      { x: dsGndX, y: edgeY },
    ],
  });
  traces.push({
    id: 'T-GND-RELAY',
    net: 'GND',
    widthMm: 1.6,
    points: [
      { x: relayGndX, y: relayHdrY },
      { x: relayGndX, y: busGndY },
    ],
  });
  traces.push({
    id: 'T-GND-CAP-5VIN',
    net: 'GND',
    widthMm: 2.0,
    points: [
      { x: capMinusX, y: capY },
      { x: capMinusX, y: busGndY },
      { x: inGndX, y: edgeY },
    ],
  });
  if (config.includeRelayPulldown) {
    traces.push({
      id: 'T-GND-RPD',
      net: 'GND',
      widthMm: 1.2,
      points: [
        { x: 39.2, y: 55.3 },
        { x: 39.2, y: busGndY },
      ],
    });
  }

  // --- C. ADC1 Signals (G34 -> L1, G35 -> L2, G32 -> L3) — 100% Direct Parallel Nested L-Bends ---
  traces.push({
    id: 'T-ADC-L3',
    net: 'ADC_L3',
    widthMm: 1.0,
    points: [
      { x: espPinX(13), y: rowYBot },
      { x: espPinX(13), y: 36.3 },
      { x: espPinX(13) + 1.0, y: 37.3 },
      { x: 122.4, y: 37.3 },
      { x: 126.43, y: dividerNodeY },
    ],
  });
  traces.push({
    id: 'T-ADC-L2',
    net: 'ADC_L2',
    widthMm: 1.0,
    points: [
      { x: espPinX(14), y: rowYBot },
      { x: espPinX(14), y: 38.3 },
      { x: espPinX(14) + 1.0, y: 39.3 },
      { x: 99.4, y: 39.3 },
      { x: 101.43, y: dividerNodeY },
    ],
  });
  traces.push({
    id: 'T-ADC-L1',
    net: 'ADC_L1',
    widthMm: 1.0,
    points: [
      { x: espPinX(15), y: rowYBot },
      { x: espPinX(15), y: 40.34 },
      { x: espPinX(15) + 1.0, y: dividerNodeY },
      { x: 76.43, y: dividerNodeY },
    ],
  });

  // --- D. DS18B20 DATA (G4 Pin 7 Top Row) with J1 Top Jumper over GND ---
  const g4PinX = espPinX(7); // 70.48
  const j1StartX = 58.5;
  const j1EndX = 48.34; // 10.16mm exact horizontal bridge over Pin 13 GND vertical at 55.24!
  const g4BusY = 4.4;
  pads.push(
    { id: 'J1-A', net: 'DATA_G4', x: j1StartX, y: g4BusY, shape: 'circle', widthMm: 2.4, heightMm: 2.4, drillMm: 0.9, label: 'J1' },
    { id: 'J1-B', net: 'DATA_G4', x: j1EndX, y: g4BusY, shape: 'circle', widthMm: 2.4, heightMm: 2.4, drillMm: 0.9, label: 'J1' }
  );
  jumpers.push({
    id: 'J1',
    net: 'DATA_G4',
    label: 'J1 (10.16mm)',
    from: { x: j1StartX, y: g4BusY },
    to: { x: j1EndX, y: g4BusY },
  });
  traces.push({
    id: 'T-DATA-G4-A',
    net: 'DATA_G4',
    widthMm: 1.0,
    points: [
      { x: g4PinX, y: rowYTop },
      { x: g4PinX, y: g4BusY + 0.8 },
      { x: g4PinX - 0.8, y: g4BusY },
      { x: j1StartX, y: g4BusY },
    ],
  });
  traces.push({
    id: 'T-DATA-G4-B',
    net: 'DATA_G4',
    widthMm: 1.0,
    points: [
      { x: j1EndX, y: g4BusY },
      { x: 22.0, y: g4BusY },
      { x: 20.5, y: 5.9 },
      { x: 20.5, y: 75.5 },
      { x: dsDataX, y: rPuBotY },
      { x: dsDataX, y: edgeY },
    ],
  });

  // --- E. Relay IN (G23 Pin 18 Top Row) with J3 Bridge over 5V Bus ---
  const g23PinX = espPinX(18); // 42.54
  const g23TopY = 6.6;
  const g23MidY = 42.6;
  const j3TopY = 42.6; // 52.76 - 42.6 = 10.16mm exact vertical bridge over 5V bus!
  pads.push(
    { id: 'J3-A', net: 'RELAY_G23', x: relayInX, y: j3TopY, shape: 'circle', widthMm: 2.4, heightMm: 2.4, drillMm: 0.9, label: 'J3' }
  );
  jumpers.push({
    id: 'J3',
    net: 'RELAY_G23',
    label: 'J3 (10.16mm)',
    from: { x: relayInX, y: j3TopY },
    to: { x: relayInX, y: relayHdrY },
  });
  traces.push({
    id: 'T-RELAY-G23',
    net: 'RELAY_G23',
    widthMm: 1.0,
    points: [
      { x: g23PinX, y: rowYTop },
      { x: g23PinX, y: g23TopY + 0.6 },
      { x: g23PinX - 0.6, y: g23TopY },
      { x: 25.0, y: g23TopY },
      { x: 23.8, y: g23TopY + 1.2 },
      { x: 23.8, y: g23MidY - 1.2 },
      { x: 25.0, y: g23MidY },
      { x: relayInX, y: g23MidY },
    ],
  });

  // --- F. 3V3 Line (ESP32 Pin 19 Bottom Row X=40.0 -> DS18B20 3V3 + R_PU) with J2 Horizontal Jumper over G4 & G23 ---
  const j2StartX = 27.66;
  const j2EndX = 17.5; // 10.16mm exact horizontal bridge over G23 (X=23.8) & G4 (X=20.5)
  const v33BusY = 37.3;
  pads.push(
    { id: 'J2-A', net: '3V3', x: j2StartX, y: v33BusY, shape: 'circle', widthMm: 2.4, heightMm: 2.4, drillMm: 0.9, label: 'J2' },
    { id: 'J2-B', net: '3V3', x: j2EndX, y: v33BusY, shape: 'circle', widthMm: 2.4, heightMm: 2.4, drillMm: 0.9, label: 'J2' }
  );
  jumpers.push({
    id: 'J2',
    net: '3V3',
    label: 'J2 (10.16mm)',
    from: { x: j2StartX, y: v33BusY },
    to: { x: j2EndX, y: v33BusY },
  });
  traces.push({
    id: 'T-3V3-A',
    net: '3V3',
    widthMm: 1.2,
    points: [
      { x: espPin19X, y: rowYBot },
      { x: espPin19X, y: v33BusY - 1.0 },
      { x: espPin19X - 1.0, y: v33BusY },
      { x: j2StartX, y: v33BusY },
    ],
  });
  traces.push({
    id: 'T-3V3-B',
    net: '3V3',
    widthMm: 1.2,
    points: [
      { x: j2EndX, y: v33BusY },
      { x: ds3v3X + 1.5, y: v33BusY },
      { x: ds3v3X, y: v33BusY + 1.5 },
      { x: ds3v3X, y: edgeY },
    ],
  });
  traces.push({
    id: 'T-3V3-RPU',
    net: '3V3',
    widthMm: 1.0,
    points: [
      { x: ds3v3X, y: rPuTopY },
      { x: dsDataX, y: rPuTopY },
    ],
  });

  // Ensure layout satisfies all DRC constraints
  const draft: Omit<PcbLayout, 'drc'> = {
    boardWidthMm,
    boardHeightMm,
    config,
    pads,
    traces,
    jumpers,
    modules,
    keepouts,
    mountingHoles,
    datasheets: MODULE_DATASHEETS,
  };
  const drc = runPcbDrc(draft);

  return {
    ...draft,
    drc,
  };
}
