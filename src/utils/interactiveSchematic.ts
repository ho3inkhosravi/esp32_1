import { PhaseMode, VoltageSenseMode, getActivePhaseCount } from './wiringModel';

export type NodeId =
  | 'psu5v'
  | 'cap1000'
  | 'esp32'
  | 'ds18b20'
  | 'relay'
  | 'zmpt1'
  | 'zmpt2'
  | 'zmpt3'
  | 'contactor';

export type WireGroup = 'power' | 'voltage' | 'temp' | 'relay' | 'ac';

export interface SchematicPoint {
  x: number;
  y: number;
}

export interface SchematicNodeDef {
  id: NodeId;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  width: number;
  height: number;
  accent: string;
  bg: string;
  /** Pin offsets relative to node top-left (x, y) */
  pins: Record<string, { dx: number; dy: number; label: string; color: string }>;
}

export interface SchematicWireDef {
  id: string;
  group: WireGroup;
  fromNode: NodeId;
  fromPin: string;
  toNode: NodeId;
  toPin: string;
  /** Complete orthogonal polyline waypoints in canvas coordinates */
  points: SchematicPoint[];
  color: string;
  strokeWidth?: number;
  dashed?: boolean;
  active: boolean;
  /** Explicit coordinates for inline badge (resistor or wire label) */
  badge?: {
    x: number;
    y: number;
    text: string;
    isResistor?: boolean;
    width?: number;
  };
  /** Optional solder-junction dots along shared buses */
  junctions?: SchematicPoint[];
}

export const CANVAS_WIDTH = 1560;
export const CANVAS_HEIGHT = 910;

export const SCHEMATIC_NODES: Record<NodeId, SchematicNodeDef> = {
  psu5v: {
    id: 'psu5v',
    title: 'آداپتور 5V (1A) / Micro-USB',
    subtitle: 'ورودی به پورت Micro-USB یا ریل V5',
    x: 32,
    y: 36,
    width: 224,
    height: 142,
    accent: '#dc2626',
    bg: '#fef2f2',
    pins: {
      v5: { dx: 224, dy: 78, label: '+5V (Micro-USB / V5)', color: '#dc2626' },
      gnd: { dx: 224, dy: 118, label: 'GND (-)', color: '#1e293b' },
    },
  },
  cap1000: {
    id: 'cap1000',
    title: 'خازن 1000µF الکترولیتی',
    subtitle: 'الزامی برای آداپتور 1A · روی V5 و GND',
    x: 32,
    y: 214,
    width: 224,
    height: 120,
    accent: '#334155',
    bg: '#f8fafc',
    pins: {
      plus: { dx: 224, dy: 58, label: '+ (پایه بلند ← V5)', color: '#dc2626' },
      minus: { dx: 224, dy: 96, label: '- (نوار سفید ← GND)', color: '#1e293b' },
    },
  },
  ds18b20: {
    id: 'ds18b20',
    title: 'سنسور دمای DS18B20',
    subtitle: 'پراب استیل ضدآب (۳ سیم)',
    x: 32,
    y: 382,
    width: 224,
    height: 162,
    accent: '#ca8a04',
    bg: '#fefce8',
    pins: {
      data: { dx: 224, dy: 50, label: 'زرد (DATA ← G4)', color: '#ca8a04' },
      gnd: { dx: 224, dy: 98, label: 'مشکی (GND)', color: '#1e293b' },
      vcc: { dx: 224, dy: 134, label: 'قرمز (3V3)', color: '#ea580c' },
    },
  },
  esp32: {
    id: 'esp32',
    title: 'ESP32 CP2102 (38-Pin)',
    subtitle: 'Micro-USB بالا · آنتن Wi-Fi پایین',
    x: 446,
    y: 158,
    width: 224,
    height: 422,
    accent: '#0f172a',
    bg: '#1e293b',
    pins: {
      usb: { dx: 112, dy: -18, label: '', color: '#dc2626' },
      // Left rail (physical side opposite V5/ADC1)
      g4: { dx: 0, dy: 274, label: 'G4 (1-Wire)', color: '#ca8a04' },
      gnd_l: { dx: 0, dy: 322, label: 'GND', color: '#0f172a' },
      g23: { dx: 0, dy: 368, label: 'G23 (Relay)', color: '#16a34a' },
      gnd_l2: { dx: 0, dy: 400, label: 'GND', color: '#0f172a' },
      // Right rail (exact physical order top -> bottom: V5, GND, G32, G35, G34, 3V3)
      v5: { dx: 224, dy: 42, label: 'V5 (~4.65V/5V)', color: '#dc2626' },
      gnd_r: { dx: 224, dy: 84, label: 'GND', color: '#0f172a' },
      g32: { dx: 224, dy: 148, label: 'G32 (ADC1·L1)', color: '#d97706' },
      g35: { dx: 224, dy: 204, label: 'G35 (ADC1·L2)', color: '#0284c7' },
      g34: { dx: 224, dy: 260, label: 'G34 (ADC1·L3)', color: '#7c3aed' },
      v33: { dx: 224, dy: 374, label: '3V3 (3.3V)', color: '#ea580c' },
    },
  },
  zmpt1: {
    id: 'zmpt1',
    title: 'ZMPT101B #1 (فاز ۱ · L1)',
    subtitle: 'AC_Voltage_LM358_V3 + W104',
    x: 900,
    y: 132,
    width: 234,
    height: 146,
    accent: '#d97706',
    bg: '#fffbeb',
    pins: {
      vcc: { dx: 0, dy: 42, label: 'VCC', color: '#dc2626' },
      out: { dx: 0, dy: 78, label: 'OUT', color: '#d97706' },
      gnd: { dx: 0, dy: 114, label: 'GND', color: '#1e293b' },
      ac_l: { dx: 234, dy: 50, label: 'L (فاز ۱)', color: '#d97706' },
      ac_n: { dx: 234, dy: 100, label: 'N (نول)', color: '#0d9488' },
    },
  },
  zmpt2: {
    id: 'zmpt2',
    title: 'ZMPT101B #2 (فاز ۲ · L2)',
    subtitle: 'AC_Voltage_LM358_V3 + W104',
    x: 900,
    y: 312,
    width: 234,
    height: 146,
    accent: '#0284c7',
    bg: '#f0f9ff',
    pins: {
      vcc: { dx: 0, dy: 42, label: 'VCC', color: '#dc2626' },
      out: { dx: 0, dy: 78, label: 'OUT', color: '#0284c7' },
      gnd: { dx: 0, dy: 114, label: 'GND', color: '#1e293b' },
      ac_l: { dx: 234, dy: 50, label: 'L (فاز ۲)', color: '#0284c7' },
      ac_n: { dx: 234, dy: 100, label: 'N (نول)', color: '#0d9488' },
    },
  },
  zmpt3: {
    id: 'zmpt3',
    title: 'ZMPT101B #3 (فاز ۳ · L3)',
    subtitle: 'AC_Voltage_LM358_V3 + W104',
    x: 900,
    y: 492,
    width: 234,
    height: 146,
    accent: '#7c3aed',
    bg: '#faf5ff',
    pins: {
      vcc: { dx: 0, dy: 42, label: 'VCC', color: '#dc2626' },
      out: { dx: 0, dy: 78, label: 'OUT', color: '#7c3aed' },
      gnd: { dx: 0, dy: 114, label: 'GND', color: '#1e293b' },
      ac_l: { dx: 234, dy: 50, label: 'L (فاز ۳)', color: '#7c3aed' },
      ac_n: { dx: 234, dy: 100, label: 'N (نول)', color: '#0d9488' },
    },
  },
  relay: {
    id: 'relay',
    title: 'رله 5V JQC3F-05VDC-C',
    subtitle: 'فقط فرمان بوبین کنتاکتور (A1/A2)',
    x: 900,
    y: 690,
    width: 234,
    height: 178,
    accent: '#16a34a',
    bg: '#f0fdf4',
    pins: {
      vcc: { dx: 0, dy: 46, label: 'VCC (5V)', color: '#dc2626' },
      gnd: { dx: 0, dy: 88, label: 'GND', color: '#1e293b' },
      in: { dx: 0, dy: 130, label: 'IN (G23)', color: '#16a34a' },
      no: { dx: 234, dy: 54, label: 'NO', color: '#dc2626' },
      com: { dx: 234, dy: 122, label: 'COM', color: '#ea580c' },
    },
  },
  contactor: {
    id: 'contactor',
    title: 'برق شهر + کنتاکتور صنعتی',
    subtitle: 'فاز به نول 220V · خروجی به ماینرها',
    x: 1280,
    y: 118,
    width: 244,
    height: 750,
    accent: '#334155',
    bg: '#f8fafc',
    pins: {
      l1: { dx: 0, dy: 64, label: 'L1 (فاز ۱ · 220V)', color: '#d97706' },
      l2: { dx: 0, dy: 244, label: 'L2 (فاز ۲ · 220V)', color: '#0284c7' },
      l3: { dx: 0, dy: 424, label: 'L3 (فاز ۳ · 220V)', color: '#7c3aed' },
      n: { dx: 0, dy: 530, label: 'نول مشترک N', color: '#0d9488' },
      a1: { dx: 0, dy: 626, label: 'بوبین A1 (از NO)', color: '#dc2626' },
      l_feed: { dx: 0, dy: 694, label: 'فاز فیوز (به COM)', color: '#ea580c' },
    },
  },
};

export function getPinCoord(nodeId: NodeId, pinKey: string): SchematicPoint {
  const node = SCHEMATIC_NODES[nodeId];
  const pin = node.pins[pinKey];
  if (!pin) return { x: node.x, y: node.y };
  return { x: node.x + pin.dx, y: node.y + pin.dy };
}

/**
 * Builds crisp 90-degree Manhattan SVG paths with subtle rounded bends (radius=6px)
 * so every wire traces cleanly along open channels without curves or clutter.
 */
export function buildOrthogonalSvgPath(points: SchematicPoint[], radius = 6): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;

    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);

    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;

    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x} ${curr.y} ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }

  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

/**
 * Returns fixed, non-overlapping orthogonal wires routed purely through open corridors.
 * Zero wires ever pass over or under any component bounding box.
 */
export function buildSchematicWires(
  phaseMode: PhaseMode,
  voltageSenseMode: VoltageSenseMode
): SchematicWireDef[] {
  const activePhases = getActivePhaseCount(phaseMode);
  const isDivider = voltageSenseMode === '5v_divider';
  const zmptSupplyPin = isDivider ? 'v5' : 'v33';
  const zmptSupplyX = isDivider ? 696 : 744;
  const zmptSupplyColor = isDivider ? '#dc2626' : '#ea580c';

  return [
    // ======================== POWER & 1000µF CAPACITOR ========================
    {
      id: 'psu-usb-main',
      group: 'power',
      fromNode: 'psu5v',
      fromPin: 'v5',
      toNode: 'esp32',
      toPin: 'usb',
      points: [
        { x: 256, y: 114 },
        { x: 282, y: 114 },
        { x: 282, y: 84 },
        { x: 558, y: 84 },
        { x: 558, y: 140 },
      ],
      color: '#dc2626',
      strokeWidth: 3,
      active: true,
      badge: { x: 420, y: 84, text: 'Micro-USB +5V (یا مستقیم به V5)', width: 198 },
      junctions: [{ x: 306, y: 84 }, { x: 558, y: 84 }],
    },
    {
      id: 'psu-v5-bus',
      group: 'power',
      fromNode: 'psu5v',
      fromPin: 'v5',
      toNode: 'esp32',
      toPin: 'v5',
      points: [
        { x: 256, y: 114 },
        { x: 282, y: 114 },
        { x: 282, y: 84 },
        { x: 696, y: 84 },
        { x: 696, y: 200 },
        { x: 670, y: 200 },
      ],
      color: '#dc2626',
      strokeWidth: 3,
      active: true,
      junctions: [{ x: 696, y: 200 }],
    },
    {
      id: 'cap-plus-v5',
      group: 'power',
      fromNode: 'cap1000',
      fromPin: 'plus',
      toNode: 'esp32',
      toPin: 'v5',
      points: [
        { x: 256, y: 272 },
        { x: 306, y: 272 },
        { x: 306, y: 84 },
        { x: 696, y: 84 },
        { x: 696, y: 200 },
        { x: 670, y: 200 },
      ],
      color: '#dc2626',
      strokeWidth: 2.6,
      active: true,
      badge: { x: 306, y: 196, text: '1000µF (+) به V5', width: 122 },
    },
    {
      id: 'psu-gnd-spine',
      group: 'power',
      fromNode: 'psu5v',
      fromPin: 'gnd',
      toNode: 'esp32',
      toPin: 'gnd_l',
      points: [
        { x: 256, y: 154 },
        { x: 334, y: 154 },
        { x: 334, y: 480 },
        { x: 446, y: 480 },
      ],
      color: '#1e293b',
      strokeWidth: 2.8,
      active: true,
      junctions: [
        { x: 334, y: 310 },
        { x: 334, y: 480 },
      ],
    },
    {
      id: 'cap-minus-gnd',
      group: 'power',
      fromNode: 'cap1000',
      fromPin: 'minus',
      toNode: 'esp32',
      toPin: 'gnd_l',
      points: [
        { x: 256, y: 310 },
        { x: 334, y: 310 },
        { x: 334, y: 480 },
        { x: 446, y: 480 },
      ],
      color: '#1e293b',
      strokeWidth: 2.6,
      active: true,
    },
    {
      id: 'gnd-left-right-bridge',
      group: 'power',
      fromNode: 'esp32',
      fromPin: 'gnd_l2',
      toNode: 'esp32',
      toPin: 'gnd_r',
      points: [
        { x: 446, y: 558 },
        { x: 422, y: 558 },
        { x: 422, y: 650 },
        { x: 720, y: 650 },
        { x: 720, y: 242 },
        { x: 670, y: 242 },
      ],
      color: '#1e293b',
      strokeWidth: 2.4,
      active: true,
      badge: { x: 620, y: 650, text: 'GND مشترک کل مدار', width: 112 },
      junctions: [{ x: 720, y: 242 }],
    },

    // ======================== DS18B20 TEMPERATURE ========================
    {
      id: 'ds-data-g4',
      group: 'temp',
      fromNode: 'ds18b20',
      fromPin: 'data',
      toNode: 'esp32',
      toPin: 'g4',
      points: [
        { x: 256, y: 432 },
        { x: 446, y: 432 },
      ],
      color: '#ca8a04',
      strokeWidth: 3,
      active: true,
      badge: { x: 356, y: 432, text: 'Pull-Up 4.7kΩ ← 3V3', isResistor: true, width: 122 },
    },
    {
      id: 'ds-gnd',
      group: 'temp',
      fromNode: 'ds18b20',
      fromPin: 'gnd',
      toNode: 'esp32',
      toPin: 'gnd_l',
      points: [
        { x: 256, y: 480 },
        { x: 446, y: 480 },
      ],
      color: '#1e293b',
      strokeWidth: 2.4,
      active: true,
    },
    {
      id: 'ds-vcc-3v3',
      group: 'temp',
      fromNode: 'ds18b20',
      fromPin: 'vcc',
      toNode: 'esp32',
      toPin: 'v33',
      points: [
        { x: 256, y: 516 },
        { x: 362, y: 516 },
        { x: 362, y: 622 },
        { x: 744, y: 622 },
        { x: 744, y: 532 },
        { x: 670, y: 532 },
      ],
      color: '#ea580c',
      strokeWidth: 2.6,
      active: true,
      badge: { x: 492, y: 622, text: 'تغذیه 3.3V سنسور دما', width: 124 },
      junctions: [{ x: 744, y: 532 }],
    },

    // ======================== RELAY & CONTACTOR DRIVE ========================
    {
      id: 'relay-vcc',
      group: 'relay',
      fromNode: 'esp32',
      fromPin: 'v5',
      toNode: 'relay',
      toPin: 'vcc',
      points: [
        { x: 670, y: 200 },
        { x: 696, y: 200 },
        { x: 696, y: 736 },
        { x: 900, y: 736 },
      ],
      color: '#dc2626',
      strokeWidth: 2.6,
      active: true,
      badge: { x: 800, y: 736, text: '+5V بوبین رله', width: 92 },
    },
    {
      id: 'relay-gnd',
      group: 'relay',
      fromNode: 'esp32',
      fromPin: 'gnd_r',
      toNode: 'relay',
      toPin: 'gnd',
      points: [
        { x: 670, y: 242 },
        { x: 720, y: 242 },
        { x: 720, y: 778 },
        { x: 900, y: 778 },
      ],
      color: '#1e293b',
      strokeWidth: 2.6,
      active: true,
    },
    {
      id: 'relay-in-g23',
      group: 'relay',
      fromNode: 'esp32',
      fromPin: 'g23',
      toNode: 'relay',
      toPin: 'in',
      points: [
        { x: 446, y: 526 },
        { x: 396, y: 526 },
        { x: 396, y: 820 },
        { x: 900, y: 820 },
      ],
      color: '#16a34a',
      strokeWidth: 3,
      active: true,
      badge: { x: 632, y: 820, text: 'فرمان G23 + اختیاری 4.7kΩ → GND', isResistor: true, width: 178 },
    },
    {
      id: 'relay-no-a1',
      group: 'relay',
      fromNode: 'relay',
      fromPin: 'no',
      toNode: 'contactor',
      toPin: 'a1',
      points: [
        { x: 1134, y: 744 },
        { x: 1280, y: 744 },
      ],
      color: '#dc2626',
      strokeWidth: 3,
      active: true,
      badge: { x: 1207, y: 744, text: 'NO + اسنابر داخلی → A1', width: 118 },
    },
    {
      id: 'relay-com-feed',
      group: 'relay',
      fromNode: 'contactor',
      fromPin: 'l_feed',
      toNode: 'relay',
      toPin: 'com',
      points: [
        { x: 1280, y: 812 },
        { x: 1134, y: 812 },
      ],
      color: '#ea580c',
      strokeWidth: 2.8,
      active: true,
      badge: { x: 1207, y: 812, text: 'از L1* داخلی برد ← COM', width: 118 },
    },

    // ======================== ZMPT #1 (PHASE L1 -> G32) ========================
    {
      id: 'zmpt1-vcc',
      group: 'power',
      fromNode: 'esp32',
      fromPin: zmptSupplyPin,
      toNode: 'zmpt1',
      toPin: 'vcc',
      points: isDivider
        ? [
            { x: 670, y: 200 },
            { x: 696, y: 200 },
            { x: 696, y: 174 },
            { x: 900, y: 174 },
          ]
        : [
            { x: 670, y: 532 },
            { x: 744, y: 532 },
            { x: 744, y: 174 },
            { x: 900, y: 174 },
          ],
      color: zmptSupplyColor,
      strokeWidth: 2.4,
      active: true,
      junctions: [{ x: zmptSupplyX, y: 174 }],
    },
    {
      id: 'zmpt1-out-g32',
      group: 'voltage',
      fromNode: 'zmpt1',
      fromPin: 'out',
      toNode: 'esp32',
      toPin: 'g32',
      points: [
        { x: 900, y: 210 },
        { x: 874, y: 210 },
        { x: 874, y: 306 },
        { x: 670, y: 306 },
      ],
      color: '#d97706',
      strokeWidth: 3.2,
      active: true,
      badge: {
        x: 806,
        y: 306,
        text: isDivider ? '۲× 4.7kΩ (۱:۲)' : 'مستقیم 3.3V',
        isResistor: isDivider,
        width: 98,
      },
    },
    {
      id: 'zmpt1-gnd',
      group: 'power',
      fromNode: 'esp32',
      fromPin: 'gnd_r',
      toNode: 'zmpt1',
      toPin: 'gnd',
      points: [
        { x: 670, y: 242 },
        { x: 720, y: 242 },
        { x: 720, y: 246 },
        { x: 900, y: 246 },
      ],
      color: '#1e293b',
      strokeWidth: 2.2,
      active: true,
      junctions: [{ x: 720, y: 246 }],
    },
    {
      id: 'zmpt1-ac-l1',
      group: 'ac',
      fromNode: 'zmpt1',
      fromPin: 'ac_l',
      toNode: 'contactor',
      toPin: 'l1',
      points: [
        { x: 1134, y: 182 },
        { x: 1280, y: 182 },
      ],
      color: '#d97706',
      strokeWidth: 3,
      active: true,
      badge: { x: 1207, y: 182, text: 'فاز L1', width: 54 },
    },
    {
      id: 'zmpt1-ac-n',
      group: 'ac',
      fromNode: 'zmpt1',
      fromPin: 'ac_n',
      toNode: 'contactor',
      toPin: 'n',
      points: [
        { x: 1134, y: 232 },
        { x: 1206, y: 232 },
        { x: 1206, y: 648 },
        { x: 1280, y: 648 },
      ],
      color: '#0d9488',
      strokeWidth: 2.2,
      dashed: true,
      active: true,
      junctions: [{ x: 1206, y: 232 }, { x: 1206, y: 648 }],
    },

    // ======================== ZMPT #2 (PHASE L2 -> G35) ========================
    {
      id: 'zmpt2-vcc',
      group: 'power',
      fromNode: 'esp32',
      fromPin: zmptSupplyPin,
      toNode: 'zmpt2',
      toPin: 'vcc',
      points: isDivider
        ? [
            { x: 670, y: 200 },
            { x: 696, y: 200 },
            { x: 696, y: 354 },
            { x: 900, y: 354 },
          ]
        : [
            { x: 670, y: 532 },
            { x: 744, y: 532 },
            { x: 744, y: 354 },
            { x: 900, y: 354 },
          ],
      color: zmptSupplyColor,
      strokeWidth: 2.4,
      active: activePhases >= 2,
      junctions: [{ x: zmptSupplyX, y: 354 }],
    },
    {
      id: 'zmpt2-out-g35',
      group: 'voltage',
      fromNode: 'zmpt2',
      fromPin: 'out',
      toNode: 'esp32',
      toPin: 'g35',
      points: [
        { x: 900, y: 390 },
        { x: 860, y: 390 },
        { x: 860, y: 362 },
        { x: 670, y: 362 },
      ],
      color: '#0284c7',
      strokeWidth: 3.2,
      active: activePhases >= 2,
      badge: {
        x: 806,
        y: 362,
        text: isDivider ? '۲× 4.7kΩ (۱:۲)' : 'مستقیم 3.3V',
        isResistor: isDivider,
        width: 98,
      },
    },
    {
      id: 'zmpt2-gnd',
      group: 'power',
      fromNode: 'esp32',
      fromPin: 'gnd_r',
      toNode: 'zmpt2',
      toPin: 'gnd',
      points: [
        { x: 670, y: 242 },
        { x: 720, y: 242 },
        { x: 720, y: 426 },
        { x: 900, y: 426 },
      ],
      color: '#1e293b',
      strokeWidth: 2.2,
      active: activePhases >= 2,
      junctions: [{ x: 720, y: 426 }],
    },
    {
      id: 'zmpt2-ac-l2',
      group: 'ac',
      fromNode: 'zmpt2',
      fromPin: 'ac_l',
      toNode: 'contactor',
      toPin: 'l2',
      points: [
        { x: 1134, y: 362 },
        { x: 1280, y: 362 },
      ],
      color: '#0284c7',
      strokeWidth: 3,
      active: activePhases >= 2,
      badge: { x: 1207, y: 362, text: 'فاز L2', width: 54 },
    },
    {
      id: 'zmpt2-ac-n',
      group: 'ac',
      fromNode: 'zmpt2',
      fromPin: 'ac_n',
      toNode: 'contactor',
      toPin: 'n',
      points: [
        { x: 1134, y: 412 },
        { x: 1206, y: 412 },
        { x: 1206, y: 648 },
        { x: 1280, y: 648 },
      ],
      color: '#0d9488',
      strokeWidth: 2.2,
      dashed: true,
      active: activePhases >= 2,
      junctions: [{ x: 1206, y: 412 }],
    },

    // ======================== ZMPT #3 (PHASE L3 -> G34) ========================
    {
      id: 'zmpt3-vcc',
      group: 'power',
      fromNode: 'esp32',
      fromPin: zmptSupplyPin,
      toNode: 'zmpt3',
      toPin: 'vcc',
      points: isDivider
        ? [
            { x: 670, y: 200 },
            { x: 696, y: 200 },
            { x: 696, y: 534 },
            { x: 900, y: 534 },
          ]
        : [
            { x: 670, y: 532 },
            { x: 744, y: 532 },
            { x: 744, y: 534 },
            { x: 900, y: 534 },
          ],
      color: zmptSupplyColor,
      strokeWidth: 2.4,
      active: activePhases >= 3,
      junctions: [{ x: zmptSupplyX, y: 534 }],
    },
    {
      id: 'zmpt3-out-g34',
      group: 'voltage',
      fromNode: 'zmpt3',
      fromPin: 'out',
      toNode: 'esp32',
      toPin: 'g34',
      points: [
        { x: 900, y: 570 },
        { x: 874, y: 570 },
        { x: 874, y: 418 },
        { x: 670, y: 418 },
      ],
      color: '#7c3aed',
      strokeWidth: 3.2,
      active: activePhases >= 3,
      badge: {
        x: 806,
        y: 418,
        text: isDivider ? '۲× 4.7kΩ (۱:۲)' : 'مستقیم 3.3V',
        isResistor: isDivider,
        width: 98,
      },
    },
    {
      id: 'zmpt3-gnd',
      group: 'power',
      fromNode: 'esp32',
      fromPin: 'gnd_r',
      toNode: 'zmpt3',
      toPin: 'gnd',
      points: [
        { x: 670, y: 242 },
        { x: 720, y: 242 },
        { x: 720, y: 606 },
        { x: 900, y: 606 },
      ],
      color: '#1e293b',
      strokeWidth: 2.2,
      active: activePhases >= 3,
      junctions: [{ x: 720, y: 606 }],
    },
    {
      id: 'zmpt3-ac-l3',
      group: 'ac',
      fromNode: 'zmpt3',
      fromPin: 'ac_l',
      toNode: 'contactor',
      toPin: 'l3',
      points: [
        { x: 1134, y: 542 },
        { x: 1280, y: 542 },
      ],
      color: '#7c3aed',
      strokeWidth: 3,
      active: activePhases >= 3,
      badge: { x: 1207, y: 542, text: 'فاز L3', width: 54 },
    },
    {
      id: 'zmpt3-ac-n',
      group: 'ac',
      fromNode: 'zmpt3',
      fromPin: 'ac_n',
      toNode: 'contactor',
      toPin: 'n',
      points: [
        { x: 1134, y: 592 },
        { x: 1206, y: 592 },
        { x: 1206, y: 648 },
        { x: 1280, y: 648 },
      ],
      color: '#0d9488',
      strokeWidth: 2.2,
      dashed: true,
      active: activePhases >= 3,
      badge: { x: 1244, y: 648, text: 'نول N', width: 46 },
      junctions: [{ x: 1206, y: 592 }],
    },
  ];
}

/**
 * Computes which nodes & wires should stay fully highlighted when the user clicks a component.
 */
export function getSelectionHighlightSets(
  selectedNode: NodeId | null,
  wires: SchematicWireDef[]
): {
  highlightedWireIds: Set<string>;
  highlightedNodeIds: Set<NodeId>;
} {
  if (!selectedNode) {
    return {
      highlightedWireIds: new Set(wires.filter((w) => w.active).map((w) => w.id)),
      highlightedNodeIds: new Set(Object.keys(SCHEMATIC_NODES) as NodeId[]),
    };
  }

  const highlightedWireIds = new Set<string>();
  const highlightedNodeIds = new Set<NodeId>([selectedNode]);

  for (const w of wires) {
    if (!w.active) continue;
    if (w.fromNode === selectedNode || w.toNode === selectedNode) {
      highlightedWireIds.add(w.id);
      highlightedNodeIds.add(w.fromNode);
      highlightedNodeIds.add(w.toNode);
    }
  }

  return { highlightedWireIds, highlightedNodeIds };
}

/**
 * Geometry helper (also verified by unit tests) to prove no orthogonal wire segment
 * crosses the interior of any component box.
 */
export function segmentCrossesNodeInterior(
  p1: SchematicPoint,
  p2: SchematicPoint,
  node: SchematicNodeDef
): boolean {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);

  const left = node.x + 1;
  const right = node.x + node.width - 1;
  const top = node.y + 1;
  const bottom = node.y + node.height - 1;

  // Vertical segment
  if (p1.x === p2.x) {
    return p1.x > left && p1.x < right && maxY > top && minY < bottom;
  }
  // Horizontal segment
  if (p1.y === p2.y) {
    return p1.y > top && p1.y < bottom && maxX > left && minX < right;
  }
  return false;
}
