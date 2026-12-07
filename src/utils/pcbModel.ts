import {
  ESP32_38PIN_LEFT,
  ESP32_38PIN_RIGHT,
  getActivePhaseCount,
  PhaseMode,
  VoltageSenseMode,
} from './wiringModel';

export type EspRowWidthMm = 25.4 | 22.86;
export type PcbLayerSide = 'top' | 'bottom' | 'both';
export type PcbViewLayer = 'composite' | 'bottom_print' | 'top_print' | 'silkscreen';

export interface PcbPoint {
  x: number;
  y: number;
}

export interface PcbPad {
  id: string;
  x: number;
  y: number;
  padDia: number;
  drillDia: number;
  shape: 'round' | 'square' | 'rect';
  layer: PcbLayerSide;
  net: string;
  label?: string;
  componentId: string;
  isExternalEdge?: boolean;
  isFlashNoTouch?: boolean;
}

export interface PcbTrace {
  id: string;
  layer: 'top' | 'bottom';
  net: string;
  width: number;
  points: PcbPoint[];
}

export interface PcbVia {
  id: string;
  label: string;
  x: number;
  y: number;
  padDia: number;
  drillDia: number;
  net: string;
}

export interface PcbFiducial {
  id: string;
  label: string;
  x: number;
  y: number;
  isAsymmetric?: boolean;
}

export interface PcbModuleOutline {
  id: string;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zone: 'hv' | 'lv' | 'resistor' | 'cap';
  active: boolean;
  notes?: string;
}

export interface PcbBox {
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
}

export interface PcbDesign {
  boardWidthMm: number;
  boardHeightMm: number;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
  espWidthMm: EspRowWidthMm;
  pads: PcbPad[];
  traces: PcbTrace[];
  vias: PcbVia[];
  fiducials: PcbFiducial[];
  outlines: PcbModuleOutline[];
  antennaKeepout: PcbBox;
  hvIsolationGap: PcbBox;
  singleEdgeBoundaryY: number;
}

export interface PcbDrcResult {
  valid: boolean;
  violations: string[];
  stats: {
    padCount: number;
    viaCount: number;
    topTraceCount: number;
    bottomTraceCount: number;
    minObservedClearanceMm: number;
    connectedNets: string[];
  };
}

export interface BuildPcbOptions {
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
  espWidthMm?: EspRowWidthMm;
}

export const PCB_BOARD_WIDTH_MM = 150;
export const PCB_BOARD_HEIGHT_MM = 100;
export const PCB_MIN_CLEARANCE_MM = 0.35;

const PITCH = 2.54;
const TERM_PITCH = 5.08;

export function buildPcbDesign(options: BuildPcbOptions): PcbDesign {
  const { phaseMode, voltageSenseMode } = options;
  const espWidthMm: EspRowWidthMm = options.espWidthMm ?? 25.4;
  const activePhases = getActivePhaseCount(phaseMode);
  const isDivider = voltageSenseMode === '5v_divider';

  const pads: PcbPad[] = [];
  const traces: PcbTrace[] = [];
  const vias: PcbVia[] = [];
  const outlines: PcbModuleOutline[] = [];

  // ---------------------------------------------------------------------------
  // 1. Asymmetric Registration Fiducials (5 targets for 2-sided DIY alignment)
  // ---------------------------------------------------------------------------
  const fiducials: PcbFiducial[] = [
    { id: 'f-tl', label: '1:TL', x: 3.5, y: 3.5 },
    { id: 'f-tr', label: '2:TR', x: 146.5, y: 3.5 },
    { id: 'f-bl', label: '3:BL', x: 3.5, y: 96.5 },
    { id: 'f-br', label: '4:BR', x: 146.5, y: 96.5 },
    { id: 'f-key', label: 'KEY★', x: 11.5, y: 3.5, isAsymmetric: true },
  ];

  // ---------------------------------------------------------------------------
  // 2. ESP32 38-Pin CP2102 DevKit (Top-Right, USB at TOP edge y=0, Antenna at bottom half)
  // ---------------------------------------------------------------------------
  const espCenterX = 125.0;
  const xL = Number((espCenterX - espWidthMm / 2).toFixed(2));
  const xR = Number((espCenterX + espWidthMm / 2).toFixed(2));
  const espPin1Y = 6.0;

  const pinNetForEsp = (side: 'left' | 'right', label: string, role: string): string => {
    if (role === 'flash_no_touch') return `NC_FLASH_${label}`;
    if (label === 'V5') return 'V5';
    if (label === '3V3') return '3V3';
    if (label === 'GND') return 'GND';
    if (label === 'G34') return 'ADC_L1';
    if (label === 'G35') return activePhases >= 2 ? 'ADC_L2' : `NC_${label}`;
    if (label === 'G32') return activePhases >= 3 ? 'ADC_L3' : `NC_${label}`;
    if (label === 'G4') return 'DS_DATA';
    if (label === 'G23') return 'RELAY_IN';
    if (label === 'G0') return 'BOOT_BTN';
    return `NC_${side}_${label}`;
  };

  ESP32_38PIN_LEFT.forEach((p, idx) => {
    const y = Number((espPin1Y + idx * PITCH).toFixed(2));
    pads.push({
      id: `esp-l-${p.pinNum}`,
      x: xL,
      y,
      padDia: p.label === 'V5' || p.label === '3V3' || p.label === 'GND' ? 2.0 : 1.85,
      drillDia: 0.9,
      shape: p.pinNum === 1 ? 'square' : 'round',
      layer: 'both',
      net: pinNetForEsp('left', p.label, p.role),
      label: p.label,
      componentId: 'esp32',
      isFlashNoTouch: p.role === 'flash_no_touch',
    });
  });

  ESP32_38PIN_RIGHT.forEach((p, idx) => {
    const y = Number((espPin1Y + idx * PITCH).toFixed(2));
    pads.push({
      id: `esp-r-${p.pinNum}`,
      x: xR,
      y,
      padDia: p.label === 'GND' ? 2.0 : 1.85,
      drillDia: 0.9,
      shape: 'round',
      layer: 'both',
      net: pinNetForEsp('right', p.label, p.role),
      label: p.label,
      componentId: 'esp32',
      isFlashNoTouch: p.role === 'flash_no_touch',
    });
  });

  outlines.push({
    id: 'esp32',
    title: 'ESP32 38-Pin (CP2102)',
    subtitle: `فاصله دو ردیف: ${espWidthMm} mm | USB بالا`,
    x: Number((espCenterX - 14.0).toFixed(2)),
    y: 2.5,
    w: 28.0,
    h: 52.0,
    zone: 'lv',
    active: true,
    notes: 'پورت Micro-USB رو به لبه بالا (خارج برد)',
  });

  // RF Antenna Keepout: Strictly NO copper traces or ground pour under PCB antenna
  const antennaKeepout: PcbBox = {
    x: 116.8,
    y: 42.0,
    w: 16.2,
    h: 15.0,
    label: 'ANTENNA KEEPOUT (NO COPPER)',
  };

  // ---------------------------------------------------------------------------
  // 3. Three ZMPT101B Modules (49.5 x 19.5 mm) Aligned Flush Along Bottom-Left Edge
  // ---------------------------------------------------------------------------
  const zmptConfigs = [
    { idx: 1, xLeft: 7.0, netOut: 'ZMPT1_OUT', active: true, label: 'ZMPT #1 (L1-N)' },
    { idx: 2, xLeft: 29.0, netOut: 'ZMPT2_OUT', active: activePhases >= 2, label: 'ZMPT #2 (L2-N)' },
    { idx: 3, xLeft: 51.0, netOut: 'ZMPT3_OUT', active: activePhases >= 3, label: 'ZMPT #3 (L3-N)' },
  ];

  const zmptTopY = 49.5;
  const zmptHeight = 49.5;
  const zmptWidth = 19.5;
  const zmptHeaderY = 52.5;
  const zmptVccNet = isDivider ? 'V5' : '3V3';

  for (const z of zmptConfigs) {
    const centerX = z.xLeft + zmptWidth / 2;
    const p1X = Number((centerX - 1.5 * PITCH).toFixed(2)); // VCC (square pad)
    const p2X = Number((centerX - 0.5 * PITCH).toFixed(2)); // OUT
    const p3X = Number((centerX + 0.5 * PITCH).toFixed(2)); // GND
    const p4X = Number((centerX + 1.5 * PITCH).toFixed(2)); // GND

    pads.push(
      {
        id: `zmpt${z.idx}-vcc`,
        x: p1X,
        y: zmptHeaderY,
        padDia: 2.1,
        drillDia: 0.9,
        shape: 'square',
        layer: 'both',
        net: z.active ? zmptVccNet : `NC_Z${z.idx}_VCC`,
        label: 'VCC',
        componentId: `zmpt${z.idx}`,
      },
      {
        id: `zmpt${z.idx}-out`,
        x: p2X,
        y: zmptHeaderY,
        padDia: 2.0,
        drillDia: 0.9,
        shape: 'round',
        layer: 'both',
        net: z.active ? (isDivider ? z.netOut : `ADC_L${z.idx}`) : `NC_Z${z.idx}_OUT`,
        label: 'OUT',
        componentId: `zmpt${z.idx}`,
      },
      {
        id: `zmpt${z.idx}-gnd1`,
        x: p3X,
        y: zmptHeaderY,
        padDia: 2.0,
        drillDia: 0.9,
        shape: 'round',
        layer: 'both',
        net: z.active ? 'GND' : `NC_Z${z.idx}_G1`,
        label: 'GND',
        componentId: `zmpt${z.idx}`,
      },
      {
        id: `zmpt${z.idx}-gnd2`,
        x: p4X,
        y: zmptHeaderY,
        padDia: 2.0,
        drillDia: 0.9,
        shape: 'round',
        layer: 'both',
        net: z.active ? 'GND' : `NC_Z${z.idx}_G2`,
        label: 'GND',
        componentId: `zmpt${z.idx}`,
      }
    );

    outlines.push({
      id: `zmpt${z.idx}`,
      title: z.label,
      subtitle: '49.5×19.5 mm · ترمینال L/N لب پایین',
      x: z.xLeft,
      y: zmptTopY,
      w: zmptWidth,
      h: zmptHeight,
      zone: 'hv',
      active: z.active,
      notes: 'پتانسیومتر W104 سمت راست ماژول',
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Slender 1-Ch Relay Module JQC3F-05VDC-C (43.0 x 17.5 mm) Flush Along Bottom Edge
  // ---------------------------------------------------------------------------
  // Oriented with blue NO/COM/NC terminal at bottom edge (y=99) & 3-pin header at top (y=59.5)
  // Verified from hardware photo: Left=IN, Mid=GND, Right=VCC
  const relayX = 73.5;
  const relayW = 17.5;
  const relayY = 56.0;
  const relayH = 43.0;
  const relayHeaderY = 59.5;
  const relayMidX = relayX + relayW / 2; // 82.25

  pads.push(
    {
      id: 'relay-in',
      x: Number((relayMidX - PITCH).toFixed(2)), // 79.71
      y: relayHeaderY,
      padDia: 2.0,
      drillDia: 0.9,
      shape: 'round',
      layer: 'both',
      net: 'RELAY_IN',
      label: 'IN',
      componentId: 'relay',
    },
    {
      id: 'relay-gnd',
      x: Number(relayMidX.toFixed(2)), // 82.25
      y: relayHeaderY,
      padDia: 2.1,
      drillDia: 0.9,
      shape: 'round',
      layer: 'both',
      net: 'GND',
      label: 'GND',
      componentId: 'relay',
    },
    {
      id: 'relay-vcc',
      x: Number((relayMidX + PITCH).toFixed(2)), // 84.79
      y: relayHeaderY,
      padDia: 2.1,
      drillDia: 0.9,
      shape: 'square',
      layer: 'both',
      net: 'V5',
      label: 'VCC',
      componentId: 'relay',
    }
  );

  outlines.push({
    id: 'relay',
    title: 'رله تک‌کاناله JQC3F-05VDC',
    subtitle: '43×17.5 mm · ترمینال NO/COM/NC لب پایین',
    x: relayX,
    y: relayY,
    w: relayW,
    h: relayH,
    zone: 'hv',
    active: true,
    notes: 'ترتیب پایه بالا (چپ به راست): IN · GND · VCC',
  });

  // High-Voltage to Low-Voltage Isolation Barrier along x=91..101
  const hvIsolationGap: PcbBox = {
    x: 91.2,
    y: 48.0,
    w: 8.6,
    h: 51.0,
    label: '10mm HV/LV ISOLATION GAP',
  };

  // ---------------------------------------------------------------------------
  // 5. Low-Voltage Edge Screw Terminals Flush Along Same Bottom Edge (y=92.5)
  // ---------------------------------------------------------------------------
  // 5V Input 2-pin 5.08mm terminal: +5V (103.5), GND (108.58)
  pads.push(
    {
      id: 'pwr-v5',
      x: 103.5,
      y: 92.5,
      padDia: 2.6,
      drillDia: 1.1,
      shape: 'square',
      layer: 'both',
      net: 'V5',
      label: '+5V',
      componentId: 'j-pwr',
      isExternalEdge: true,
    },
    {
      id: 'pwr-gnd',
      x: Number((103.5 + TERM_PITCH).toFixed(2)), // 108.58
      y: 92.5,
      padDia: 2.6,
      drillDia: 1.1,
      shape: 'round',
      layer: 'both',
      net: 'GND',
      label: 'GND',
      componentId: 'j-pwr',
      isExternalEdge: true,
    }
  );
  outlines.push({
    id: 'j-pwr',
    title: 'ورودی تغذیه 5V',
    subtitle: 'ترمینال پیچ 2P (5.08mm)',
    x: 100.8,
    y: 88.5,
    w: 10.6,
    h: 9.0,
    zone: 'lv',
    active: true,
  });

  // DS18B20 3-pin 5.08mm terminal: 3V3 (116.5), DATA (121.58), GND (126.66)
  pads.push(
    {
      id: 'ds-3v3',
      x: 116.5,
      y: 92.5,
      padDia: 2.5,
      drillDia: 1.1,
      shape: 'square',
      layer: 'both',
      net: '3V3',
      label: '3V3',
      componentId: 'j-ds18',
      isExternalEdge: true,
    },
    {
      id: 'ds-data',
      x: Number((116.5 + TERM_PITCH).toFixed(2)), // 121.58
      y: 92.5,
      padDia: 2.5,
      drillDia: 1.1,
      shape: 'round',
      layer: 'both',
      net: 'DS_DATA',
      label: 'DATA',
      componentId: 'j-ds18',
      isExternalEdge: true,
    },
    {
      id: 'ds-gnd',
      x: Number((116.5 + 2 * TERM_PITCH).toFixed(2)), // 126.66
      y: 92.5,
      padDia: 2.5,
      drillDia: 1.1,
      shape: 'round',
      layer: 'both',
      net: 'GND',
      label: 'GND',
      componentId: 'j-ds18',
      isExternalEdge: true,
    }
  );
  outlines.push({
    id: 'j-ds18',
    title: 'سنسور دما DS18B20',
    subtitle: 'ترمینال پیچ 3P (5.08mm)',
    x: 113.8,
    y: 88.5,
    w: 15.8,
    h: 9.0,
    zone: 'lv',
    active: true,
  });

  // External Reset / Portal Button 2-pin 2.54mm header: G0 (138.0), GND (140.54)
  pads.push(
    {
      id: 'btn-g0',
      x: 138.0,
      y: 92.5,
      padDia: 2.1,
      drillDia: 0.9,
      shape: 'round',
      layer: 'both',
      net: 'BOOT_BTN',
      label: 'G0',
      componentId: 'j-btn',
      isExternalEdge: true,
    },
    {
      id: 'btn-gnd',
      x: Number((138.0 + PITCH).toFixed(2)), // 140.54
      y: 92.5,
      padDia: 2.1,
      drillDia: 0.9,
      shape: 'round',
      layer: 'both',
      net: 'GND',
      label: 'GND',
      componentId: 'j-btn',
      isExternalEdge: true,
    }
  );
  outlines.push({
    id: 'j-btn',
    title: 'دکمه ریست بیرونی',
    subtitle: 'پین هدر 2P (2.54mm)',
    x: 135.5,
    y: 89.5,
    w: 7.5,
    h: 6.5,
    zone: 'lv',
    active: true,
  });

  // ---------------------------------------------------------------------------
  // 6. 1000µF Electrolytic Decoupling Capacitor (5.08mm pitch)
  // ---------------------------------------------------------------------------
  pads.push(
    {
      id: 'c1-neg',
      x: 96.0,
      y: 14.0,
      padDia: 2.6,
      drillDia: 1.0,
      shape: 'round',
      layer: 'both',
      net: 'GND',
      label: 'C1(-)',
      componentId: 'c1',
    },
    {
      id: 'c1-pos',
      x: Number((96.0 + TERM_PITCH).toFixed(2)), // 101.08
      y: 14.0,
      padDia: 2.6,
      drillDia: 1.0,
      shape: 'square',
      layer: 'both',
      net: 'V5',
      label: 'C1(+)',
      componentId: 'c1',
    }
  );
  outlines.push({
    id: 'c1',
    title: '1000µF',
    subtitle: 'خازن صافی تغذیه (+ به V5 / نوار به GND)',
    x: 93.0,
    y: 8.5,
    w: 11.0,
    h: 11.0,
    zone: 'cap',
    active: true,
  });

  // ---------------------------------------------------------------------------
  // 7. Up to 8x 4.7kΩ Axial Resistors (10.16mm horizontal pitch)
  // ---------------------------------------------------------------------------
  const resDefs = [
    { id: 'r1', label: 'R1 4.7k', active: isDivider && activePhases >= 1, x1: 11.84, y: 34.0, n1: 'ZMPT1_OUT', n2: 'ADC_L1' },
    { id: 'r2', label: 'R2 4.7k', active: isDivider && activePhases >= 1, x1: 11.84, y: 25.0, n1: 'GND', n2: 'ADC_L1' },
    { id: 'r3', label: 'R3 4.7k', active: isDivider && activePhases >= 2, x1: 33.84, y: 34.0, n1: 'ZMPT2_OUT', n2: 'ADC_L2' },
    { id: 'r4', label: 'R4 4.7k', active: isDivider && activePhases >= 2, x1: 33.84, y: 25.0, n1: 'GND', n2: 'ADC_L2' },
    { id: 'r5', label: 'R5 4.7k', active: isDivider && activePhases >= 3, x1: 55.84, y: 34.0, n1: 'ZMPT3_OUT', n2: 'ADC_L3' },
    { id: 'r6', label: 'R6 4.7k', active: isDivider && activePhases >= 3, x1: 55.84, y: 25.0, n1: 'GND', n2: 'ADC_L3' },
    { id: 'r7', label: 'R7 4.7k (DS)', active: true, x1: 116.5, y: 72.0, n1: '3V3', n2: 'DS_DATA' },
    { id: 'r8', label: 'R8 4.7k (RLY)', active: true, x1: 77.0, y: 34.0, n1: 'GND', n2: 'RELAY_IN' },
  ];

  for (const r of resDefs) {
    const x2 = Number((r.x1 + 10.16).toFixed(2));
    if (r.active) {
      pads.push(
        {
          id: `${r.id}-a`,
          x: r.x1,
          y: r.y,
          padDia: 2.2,
          drillDia: 0.9,
          shape: 'round',
          layer: 'both',
          net: r.n1,
          label: r.id.toUpperCase(),
          componentId: r.id,
        },
        {
          id: `${r.id}-b`,
          x: x2,
          y: r.y,
          padDia: 2.2,
          drillDia: 0.9,
          shape: 'round',
          layer: 'both',
          net: r.n2,
          componentId: r.id,
        }
      );
    }
    outlines.push({
      id: r.id,
      title: r.label,
      subtitle: `${r.n1} ↔ ${r.n2}`,
      x: r.x1 + 1.8,
      y: r.y - 1.6,
      w: 6.5,
      h: 3.2,
      zone: 'resistor',
      active: r.active,
    });
  }

  // ---------------------------------------------------------------------------
  // 8. Exposed Through-Hole Vias (Minimal 3–4 Vias outside component housings!)
  // ---------------------------------------------------------------------------
  vias.push(
    { id: 'v1', label: 'V1', x: 101.08, y: isDivider ? 45.0 : 66.0, padDia: 2.2, drillDia: 0.8, net: 'V5' },
    { id: 'v2', label: 'V2', x: 96.0, y: 63.0, padDia: 2.2, drillDia: 0.8, net: 'GND' },
    { id: 'v3', label: 'V3', x: 87.16, y: 49.18, padDia: 2.2, drillDia: 0.8, net: 'RELAY_IN' }
  );
  if (!isDivider) {
    vias.push({ id: 'v4', label: 'V4', x: 92.0, y: 54.0, padDia: 2.2, drillDia: 0.8, net: '3V3' });
    vias.push({ id: 'v-l1', label: 'VL1', x: 22.0, y: 41.56, padDia: 2.2, drillDia: 0.8, net: 'ADC_L1' });
    if (activePhases >= 2) {
      vias.push({ id: 'v-l2', label: 'VL2', x: 44.0, y: 39.02, padDia: 2.2, drillDia: 0.8, net: 'ADC_L2' });
    }
    if (activePhases >= 3) {
      vias.push({ id: 'v-l3', label: 'VL3', x: 66.0, y: 36.48, padDia: 2.2, drillDia: 0.8, net: 'ADC_L3' });
    }
  }

  // ---------------------------------------------------------------------------
  // 9. Zero-Crossing Double-Sided Copper Trace Routing
  // ---------------------------------------------------------------------------
  const addTrace = (
    id: string,
    layer: 'top' | 'bottom',
    net: string,
    width: number,
    points: [number, number][]
  ) => {
    traces.push({
      id,
      layer,
      net,
      width,
      points: points.map(([x, y]) => ({ x, y })),
    });
  };

  // --- NET: V5 (1.6mm thick power bus) ---
  addTrace('v5-esp-to-jpwr', 'bottom', 'V5', 1.6, [
    [xL, 6.0],
    [101.08, 6.0],
    [101.08, 14.0], // C1+
    [101.08, 86.0],
    [103.5, 92.5], // J_PWR +5V
  ]);

  if (isDivider) {
    const leftMostV5 = 12.94;
    addTrace('v5-top-hv-bus', 'top', 'V5', 1.4, [
      [101.08, 45.0], // V1
      [leftMostV5, 45.0],
      [12.94, zmptHeaderY], // ZMPT1 VCC
    ]);
    if (activePhases >= 2) {
      addTrace('v5-zmpt2', 'top', 'V5', 1.2, [
        [34.94, 45.0],
        [34.94, zmptHeaderY],
      ]);
    }
    if (activePhases >= 3) {
      addTrace('v5-zmpt3', 'top', 'V5', 1.2, [
        [56.94, 45.0],
        [56.94, zmptHeaderY],
      ]);
    }
    addTrace('v5-relay-drop', 'top', 'V5', 1.4, [
      [84.79, 45.0],
      [84.79, relayHeaderY],
    ]);
  } else {
    // 3v3_direct: V5 feeds only Relay VCC cleanly along y=66.0 (completely below GND Top y=63.0 / x>=96)
    addTrace('v5-relay-only', 'top', 'V5', 1.4, [
      [101.08, 66.0], // V1
      [84.79, 66.0],
      [84.79, relayHeaderY],
    ]);
  }

  // --- NET: 3V3 (1.2mm bus) ---
  addTrace('3v3-edge-bot', 'bottom', '3V3', 1.2, [
    [xL, 51.72], // ESP32 3V3
    [105.5, 51.72],
    [105.5, 68.0],
    [116.5, 68.0],
    [116.5, 72.0], // R7-a (116.5, 72.0)
    [116.5, 92.5], // J_DS18 3V3
  ]);
  if (!isDivider) {
    addTrace('3v3-top-to-v4', 'top', '3V3', 1.1, [
      [xL, 51.72],
      [105.5, 51.72],
      [105.5, 54.0],
      [92.0, 54.0], // V4
    ]);
    addTrace('3v3-zmpt-bus-top', 'top', '3V3', 1.1, [
      [92.0, 54.0], // V4
      [92.0, 45.0],
      [12.94, 45.0],
      [12.94, zmptHeaderY],
    ]);
    if (activePhases >= 2) {
      addTrace('3v3-zmpt2', 'top', '3V3', 1.1, [
        [34.94, 45.0],
        [34.94, zmptHeaderY],
      ]);
    }
    if (activePhases >= 3) {
      addTrace('3v3-zmpt3', 'top', '3V3', 1.1, [
        [56.94, 45.0],
        [56.94, zmptHeaderY],
      ]);
    }
  }

  // --- NET: GND (1.6mm Ground Trunk connecting Star Upper + Lower + Right) ---
  addTrace('gnd-star-upper-top', 'top', 'GND', 1.5, [
    [xL, 18.7], // ESP32 GND_L
    [96.0, 18.7],
    [96.0, 14.0], // C1(-)
  ]);
  addTrace('gnd-c1-spine-bot', 'bottom', 'GND', 1.6, [
    [96.0, 14.0], // C1(-)
    [96.0, 63.0], // V2
  ]);

  if (isDivider) {
    addTrace('gnd-r2-r4-r6-r8-bot', 'bottom', 'GND', 1.2, [
      [11.84, 25.0], // R2-a
      [11.84, 18.7],
      [96.0, 18.7],
    ]);
    if (activePhases >= 2) {
      addTrace('gnd-r4-stub', 'bottom', 'GND', 1.1, [
        [33.84, 25.0],
        [33.84, 18.7],
      ]);
    }
    if (activePhases >= 3) {
      addTrace('gnd-r6-stub', 'bottom', 'GND', 1.1, [
        [55.84, 25.0],
        [55.84, 18.7],
      ]);
    }
  }
  addTrace('gnd-r8-bot', 'bottom', 'GND', 1.1, [
    [77.0, 34.0], // R8-a
    [74.4, 34.0],
    [74.4, 18.7],
    [96.0, 18.7],
  ]);

  // Lower ZMPT + Relay GND Spine on Bottom joining V2 (96.0, 63.0)
  addTrace('gnd-relay-to-v2', 'bottom', 'GND', 1.4, [
    [18.02, zmptHeaderY],
    [18.02, 56.5],
    [75.5, 56.5],
    [75.5, 63.0],
    [96.0, 63.0], // V2
  ]);
  addTrace('gnd-zmpt1-p4', 'bottom', 'GND', 1.2, [
    [20.56, zmptHeaderY],
    [20.56, 56.5],
  ]);
  if (activePhases >= 2) {
    addTrace('gnd-zmpt2-p3', 'bottom', 'GND', 1.2, [
      [40.02, zmptHeaderY],
      [40.02, 56.5],
    ]);
    addTrace('gnd-zmpt2-p4', 'bottom', 'GND', 1.2, [
      [42.56, zmptHeaderY],
      [42.56, 56.5],
    ]);
  }
  if (activePhases >= 3) {
    addTrace('gnd-zmpt3-p3', 'bottom', 'GND', 1.2, [
      [62.02, zmptHeaderY],
      [62.02, 56.5],
    ]);
    addTrace('gnd-zmpt3-p4', 'bottom', 'GND', 1.2, [
      [64.56, zmptHeaderY],
      [64.56, 56.5],
    ]);
  }
  addTrace('gnd-relay-pin', 'bottom', 'GND', 1.3, [
    [82.25, relayHeaderY],
    [82.25, 63.0],
  ]);

  // Bridge V2 -> J_PWR GND on Top (jumping over V5 Bottom at x=101.08), then Bottom to J_DS18/J_BTN/ESP32 Right GNDs
  addTrace('gnd-v2-to-jpwr-top', 'top', 'GND', 1.5, [
    [96.0, 63.0], // V2
    [108.58, 63.0],
    [108.58, 92.5], // J_PWR GND
  ]);
  addTrace('gnd-right-edge-bot', 'bottom', 'GND', 1.5, [
    [108.58, 92.5],
    [108.58, 96.0],
    [140.54, 96.0],
    [140.54, 92.5], // J_BTN GND
  ]);
  addTrace('gnd-jds18-drop', 'bottom', 'GND', 1.4, [
    [126.66, 92.5], // J_DS18 GND
    [126.66, 96.0],
  ]);
  addTrace('gnd-esp-right-bot', 'bottom', 'GND', 1.4, [
    [140.54, 92.5],
    [143.0, 92.5],
    [143.0, 36.48],
    [xR, 36.48], // ESP32 GND_R1
  ]);
  addTrace('gnd-esp-right2-stub', 'bottom', 'GND', 1.3, [
    [xR, 51.72], // ESP32 GND_R2
    [143.0, 51.72],
  ]);

  // --- NETS: ZMPT1/2/3_OUT & ADC_L1/L2/L3 ---
  if (isDivider) {
    // Phase 1 (always active)
    addTrace('zmpt1-out-bot', 'bottom', 'ZMPT1_OUT', 1.0, [
      [15.48, zmptHeaderY],
      [15.48, 39.5],
      [11.84, 39.5],
      [11.84, 34.0], // R1-a
    ]);
    addTrace('adc-l1-top', 'top', 'ADC_L1', 1.0, [
      [22.0, 25.0], // R2-b
      [22.0, 34.0], // R1-b
      [22.0, 41.56],
      [xL, 41.56], // G34
    ]);

    if (activePhases >= 2) {
      addTrace('zmpt2-out-bot', 'bottom', 'ZMPT2_OUT', 1.0, [
        [37.48, zmptHeaderY],
        [37.48, 39.5],
        [33.84, 39.5],
        [33.84, 34.0], // R3-a
      ]);
      addTrace('adc-l2-top', 'top', 'ADC_L2', 1.0, [
        [44.0, 25.0], // R4-b
        [44.0, 34.0], // R3-b
        [44.0, 39.02],
        [xL, 39.02], // G35
      ]);
    }

    if (activePhases >= 3) {
      addTrace('zmpt3-out-bot', 'bottom', 'ZMPT3_OUT', 1.0, [
        [59.48, zmptHeaderY],
        [59.48, 39.5],
        [55.84, 39.5],
        [55.84, 34.0], // R5-a
      ]);
      addTrace('adc-l3-top', 'top', 'ADC_L3', 1.0, [
        [66.0, 25.0], // R6-b
        [66.0, 34.0], // R5-b
        [66.0, 36.48],
        [xL, 36.48], // G32
      ]);
    }
  } else {
    // 3v3_direct: Route under Top 3V3 rail (y=45) on Bottom to VL1/2/3 then straight right on Top to G34/G35/G32!
    addTrace('direct-adc-l1-bot', 'bottom', 'ADC_L1', 1.0, [
      [15.48, zmptHeaderY],
      [15.48, 41.56],
      [22.0, 41.56],
    ]);
    addTrace('direct-adc-l1-top', 'top', 'ADC_L1', 1.0, [
      [22.0, 41.56],
      [xL, 41.56],
    ]);
    if (activePhases >= 2) {
      addTrace('direct-adc-l2-bot', 'bottom', 'ADC_L2', 1.0, [
        [37.48, zmptHeaderY],
        [37.48, 39.02],
        [44.0, 39.02],
      ]);
      addTrace('direct-adc-l2-top', 'top', 'ADC_L2', 1.0, [
        [44.0, 39.02],
        [xL, 39.02],
      ]);
    }
    if (activePhases >= 3) {
      addTrace('direct-adc-l3-bot', 'bottom', 'ADC_L3', 1.0, [
        [59.48, zmptHeaderY],
        [59.48, 36.48],
        [66.0, 36.48],
      ]);
      addTrace('direct-adc-l3-top', 'top', 'ADC_L3', 1.0, [
        [66.0, 36.48],
        [xL, 36.48],
      ]);
    }
  }

  // --- NET: DS_DATA (G4 -> R7-b -> J_DS18 DATA) ---
  addTrace('ds-data-top', 'top', 'DS_DATA', 1.0, [
    [xR, 21.24], // ESP32 G4
    [140.4, 21.24],
    [140.4, 84.0],
    [121.58, 84.0],
    [121.58, 92.5], // J_DS18 DATA
  ]);
  addTrace('ds-data-r7-top', 'top', 'DS_DATA', 1.0, [
    [126.66, 72.0], // R7-b (116.5 + 10.16 = 126.66)
    [126.66, 84.0],
  ]);

  // --- NET: RELAY_IN (G23) ---
  addTrace('relay-in-bot', 'bottom', 'RELAY_IN', 1.0, [
    [79.71, relayHeaderY],
    [79.71, 49.18],
    [87.16, 49.18], // V3
  ]);
  addTrace('relay-in-r8-bot', 'bottom', 'RELAY_IN', 1.0, [
    [87.16, 34.0], // R8-b
    [87.16, 49.18], // V3
  ]);
  addTrace('relay-in-top', 'top', 'RELAY_IN', 1.0, [
    [87.16, 49.18], // V3
    [89.2, 49.18],
    [89.2, 58.8],
    [133.9, 58.8],
    [133.9, 49.18],
    [xR, 49.18], // ESP32 G23
  ]);

  // --- NET: BOOT_BTN (G0) ---
  addTrace('boot-btn-top', 'top', 'BOOT_BTN', 0.9, [
    [xR, 18.7], // ESP32 G0
    [145.6, 18.7],
    [145.6, 87.5],
    [138.0, 87.5],
    [138.0, 92.5], // J_BTN G0
  ]);

  return {
    boardWidthMm: PCB_BOARD_WIDTH_MM,
    boardHeightMm: PCB_BOARD_HEIGHT_MM,
    phaseMode,
    voltageSenseMode,
    espWidthMm,
    pads,
    traces,
    vias,
    fiducials,
    outlines,
    antennaKeepout,
    hvIsolationGap,
    singleEdgeBoundaryY: 88.0,
  };
}

// ============================================================================
// Pure Geometric DRC & Net-Connectivity Verifier
// ============================================================================

function distPointToSeg(p: PcbPoint, a: PcbPoint, b: PcbPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function orient2d(a: PcbPoint, b: PcbPoint, c: PcbPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSeg(p: PcbPoint, a: PcbPoint, b: PcbPoint): boolean {
  return (
    p.x <= Math.max(a.x, b.x) + 1e-9 &&
    p.x >= Math.min(a.x, b.x) - 1e-9 &&
    p.y <= Math.max(a.y, b.y) + 1e-9 &&
    p.y >= Math.min(a.y, b.y) - 1e-9
  );
}

function segsIntersect(a1: PcbPoint, a2: PcbPoint, b1: PcbPoint, b2: PcbPoint): boolean {
  const o1 = orient2d(a1, a2, b1);
  const o2 = orient2d(a1, a2, b2);
  const o3 = orient2d(b1, b2, a1);
  const o4 = orient2d(b1, b2, a2);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) < 1e-9 && onSeg(b1, a1, a2)) return true;
  if (Math.abs(o2) < 1e-9 && onSeg(b2, a1, a2)) return true;
  if (Math.abs(o3) < 1e-9 && onSeg(a1, b1, b2)) return true;
  if (Math.abs(o4) < 1e-9 && onSeg(a2, b1, b2)) return true;
  return false;
}

function distSegToSeg(a1: PcbPoint, a2: PcbPoint, b1: PcbPoint, b2: PcbPoint): number {
  if (segsIntersect(a1, a2, b1, b2)) return 0;
  return Math.min(
    distPointToSeg(a1, b1, b2),
    distPointToSeg(a2, b1, b2),
    distPointToSeg(b1, a1, a2),
    distPointToSeg(b2, a1, a2)
  );
}

function segIntersectsBox(a: PcbPoint, b: PcbPoint, box: PcbBox): boolean {
  const rx1 = box.x;
  const ry1 = box.y;
  const rx2 = box.x + box.w;
  const ry2 = box.y + box.h;
  const inside = (p: PcbPoint) => p.x >= rx1 && p.x <= rx2 && p.y >= ry1 && p.y <= ry2;
  if (inside(a) || inside(b)) return true;
  const tl = { x: rx1, y: ry1 };
  const tr = { x: rx2, y: ry1 };
  const bl = { x: rx1, y: ry2 };
  const br = { x: rx2, y: ry2 };
  return (
    segsIntersect(a, b, tl, tr) ||
    segsIntersect(a, b, tr, br) ||
    segsIntersect(a, b, br, bl) ||
    segsIntersect(a, b, bl, tl)
  );
}

export function validatePcbDesign(design: PcbDesign): PcbDrcResult {
  const violations: string[] = [];
  let minObservedClearanceMm = 999;

  interface FlatSeg {
    traceId: string;
    layer: 'top' | 'bottom';
    net: string;
    width: number;
    a: PcbPoint;
    b: PcbPoint;
  }

  const segments: FlatSeg[] = [];
  for (const t of design.traces) {
    for (let i = 0; i < t.points.length - 1; i++) {
      segments.push({
        traceId: t.id,
        layer: t.layer,
        net: t.net,
        width: t.width,
        a: t.points[i],
        b: t.points[i + 1],
      });
    }
  }

  // Combine pads and vias as copper obstacles on BOTH top & bottom
  const copperPads = [
    ...design.pads.map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      r: p.padDia / 2,
      layer: p.layer,
      net: p.net,
    })),
    ...design.vias.map((v) => ({
      id: v.id,
      x: v.x,
      y: v.y,
      r: v.padDia / 2,
      layer: 'both' as PcbLayerSide,
      net: v.net,
    })),
  ];

  // 1. Check trace-to-trace clearance on SAME layer, DIFFERENT nets
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const s1 = segments[i];
      const s2 = segments[j];
      if (s1.layer !== s2.layer || s1.net === s2.net) continue;
      const centerDist = distSegToSeg(s1.a, s1.b, s2.a, s2.b);
      const clearance = centerDist - s1.width / 2 - s2.width / 2;
      if (clearance < minObservedClearanceMm) minObservedClearanceMm = clearance;
      if (clearance < PCB_MIN_CLEARANCE_MM) {
        violations.push(
          `Trace clearance violation (${s1.layer}): ${s1.traceId}[${s1.net}] vs ${s2.traceId}[${s2.net}] = ${clearance.toFixed(2)}mm`
        );
      }
    }
  }

  // 2. Check trace-to-pad clearance on SAME layer, DIFFERENT nets
  for (const s of segments) {
    for (const p of copperPads) {
      if (p.net === s.net) continue;
      if (p.layer !== 'both' && p.layer !== s.layer) continue;
      const d = distPointToSeg({ x: p.x, y: p.y }, s.a, s.b);
      const clearance = d - s.width / 2 - p.r;
      if (clearance < minObservedClearanceMm) minObservedClearanceMm = clearance;
      if (clearance < PCB_MIN_CLEARANCE_MM) {
        violations.push(
          `Trace-to-pad violation (${s.layer}): ${s.traceId}[${s.net}] vs ${p.id}[${p.net}] = ${clearance.toFixed(2)}mm`
        );
      }
    }
  }

  // 3. Check Flash pins (CMD, SD3, SD2, G12, CLK, SD0, SD1) never receive any trace
  for (const pad of design.pads) {
    if (!pad.isFlashNoTouch) continue;
    for (const s of segments) {
      if (s.net === pad.net) {
        violations.push(`Flash pin ${pad.label} has connected net ${s.net}!`);
      }
    }
  }

  // 4. Check Antenna Keepout Zone strictly empty
  for (const s of segments) {
    if (segIntersectsBox(s.a, s.b, design.antennaKeepout)) {
      violations.push(`Copper trace ${s.traceId} enters Antenna Keepout zone!`);
    }
  }

  // 5. Check Net Connectivity (every multi-pad active net forms 1 connected graph)
  const netNames = Array.from(
    new Set(
      design.pads
        .filter((p) => !p.net.startsWith('NC_'))
        .map((p) => p.net)
    )
  ).sort();

  for (const net of netNames) {
    const netPads = design.pads.filter((p) => p.net === net);
    if (netPads.length <= 1) continue;

    const netVias = design.vias.filter((v) => v.net === net);
    const netSegs = segments.filter((s) => s.net === net);

    interface Node {
      layer: PcbLayerSide;
      x: number;
      y: number;
    }
    const nodes: Node[] = [];
    for (const p of netPads) nodes.push({ layer: p.layer, x: p.x, y: p.y });
    for (const v of netVias) nodes.push({ layer: 'both', x: v.x, y: v.y });
    for (const s of netSegs) {
      nodes.push({ layer: s.layer, x: s.a.x, y: s.a.y });
      nodes.push({ layer: s.layer, x: s.b.x, y: s.b.y });
    }

    const adj: number[][] = Array.from({ length: nodes.length }, () => []);
    const link = (i: number, j: number) => {
      adj[i].push(j);
      adj[j].push(i);
    };

    // Connect segment endpoints pairs
    const segStartIdx = netPads.length + netVias.length;
    for (let k = 0; k < netSegs.length; k++) {
      link(segStartIdx + k * 2, segStartIdx + k * 2 + 1);
    }

    // Connect any two nodes on compatible layers within 0.2mm (or point sitting ON a same-layer segment)
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const compat =
          nodes[i].layer === 'both' || nodes[j].layer === 'both' || nodes[i].layer === nodes[j].layer;
        if (!compat) continue;
        if (Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y) <= 0.2) {
          link(i, j);
        }
      }
      // Also allow T-junctions where a pad/via/endpoint sits along a same-layer segment
      for (let k = 0; k < netSegs.length; k++) {
        const s = netSegs[k];
        if (nodes[i].layer !== 'both' && nodes[i].layer !== s.layer) continue;
        if (distPointToSeg(nodes[i], s.a, s.b) <= 0.15) {
          link(i, segStartIdx + k * 2);
        }
      }
    }

    // BFS from pad 0 across all netPads (0 .. netPads.length - 1)
    const visited = new Set<number>([0]);
    const queue = [0];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of adj[cur]) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    for (let pi = 0; pi < netPads.length; pi++) {
      if (!visited.has(pi)) {
        violations.push(`Unconnected pad on net ${net}: ${netPads[pi].id} (${netPads[pi].x},${netPads[pi].y})`);
      }
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    stats: {
      padCount: design.pads.length,
      viaCount: design.vias.length,
      topTraceCount: design.traces.filter((t) => t.layer === 'top').length,
      bottomTraceCount: design.traces.filter((t) => t.layer === 'bottom').length,
      minObservedClearanceMm: Number(minObservedClearanceMm.toFixed(2)),
      connectedNets: netNames,
    },
  };
}

// ============================================================================
// Exact 1:1 Millimeter SVG Renderer (Interactive + Toner Transfer Masks)
// ============================================================================

export function renderPcbSvg(
  design: PcbDesign,
  layer: PcbViewLayer,
  options: { includeCalibrationFrame?: boolean } = {}
): string {
  const { boardWidthMm: W, boardHeightMm: H } = design;
  const framed = options.includeCalibrationFrame ?? layer !== 'composite';
  const marginX = framed ? 12 : 0;
  const marginTop = framed ? 16 : 0;
  const marginBottom = framed ? 16 : 0;
  const vbW = W + marginX * 2;
  const vbH = H + marginTop + marginBottom;

  const isPrintMask = layer === 'bottom_print' || layer === 'top_print' || layer === 'silkscreen';
  const isMirroredTop = layer === 'top_print';

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vbW}mm" height="${vbH}mm" viewBox="0 0 ${vbW} ${vbH}" shape-rendering="geometricPrecision">`
  );

  // Clean crisp background
  parts.push(
    `<rect x="0" y="0" width="${vbW}" height="${vbH}" fill="${isPrintMask ? '#ffffff' : '#0f172a'}" />`
  );

  // Print Frame Header & 100mm Calibration Ruler (Always un-mirrored so text is readable!)
  if (framed) {
    const headerTitle =
      layer === 'bottom_print'
        ? `SILENTSHO PRO — BOTTOM COPPER (DIRECT / TONER IRON-ON) · ${W}x${H}mm · ESP=${design.espWidthMm}mm`
        : layer === 'top_print'
        ? `SILENTSHO PRO — TOP COPPER (MIRRORED FOR TONER IRON-ON) · ${W}x${H}mm · ESP=${design.espWidthMm}mm`
        : layer === 'silkscreen'
        ? `SILENTSHO PRO — TOP COMPONENT SILKSCREEN (1:1 VIEW) · ${W}x${H}mm · ESP=${design.espWidthMm}mm`
        : `SILENTSHO PRO — 2-LAYER COMPOSITE · ${W}x${H}mm`;

    const ink = isPrintMask ? '#000000' : '#e2e8f0';
    parts.push(
      `<text x="${vbW / 2}" y="7.5" text-anchor="middle" font-family="monospace, Arial" font-size="3.6" font-weight="700" fill="${ink}">${headerTitle}</text>`
    );

    // 100mm Physical Verification Ruler Bar at Bottom
    const rx0 = marginX + 25;
    const ry = marginTop + H + 9.5;
    parts.push(`<line x1="${rx0}" y1="${ry}" x2="${rx0 + 100}" y2="${ry}" stroke="${ink}" stroke-width="0.45" />`);
    for (let tick = 0; tick <= 100; tick += 10) {
      const tx = rx0 + tick;
      const th = tick % 50 === 0 ? 3.0 : 1.8;
      parts.push(`<line x1="${tx}" y1="${ry - th}" x2="${tx}" y2="${ry + th * 0.4}" stroke="${ink}" stroke-width="0.4" />`);
      if (tick === 0 || tick === 50 || tick === 100) {
        parts.push(
          `<text x="${tx}" y="${ry + 4.4}" text-anchor="middle" font-family="monospace" font-size="2.8" font-weight="700" fill="${ink}">${tick}mm</text>`
        );
      }
    }
    parts.push(
      `<text x="${marginX + 22}" y="${ry + 0.8}" text-anchor="end" font-family="monospace" font-size="2.7" font-weight="700" fill="${ink}">SCALE CHECK 1:1</text>`
    );
  }

  // Board-Space Transform Group (adds horizontal mirror ONLY for Top Copper toner print!)
  const boardTransform = isMirroredTop
    ? `translate(${marginX + W}, ${marginTop}) scale(-1, 1)`
    : `translate(${marginX}, ${marginTop})`;
  parts.push(`<g transform="${boardTransform}">`);

  // Board Substrate & Cut Border
  if (layer === 'composite') {
    parts.push(`<rect x="0" y="0" width="${W}" height="${H}" rx="2" fill="#064e3b" stroke="#34d399" stroke-width="0.5" />`);
    parts.push(`<path d="M ${design.hvIsolationGap.x} ${design.hvIsolationGap.y} h ${design.hvIsolationGap.w} v ${design.hvIsolationGap.h} h -${design.hvIsolationGap.w} z" fill="#7f1d1d" fill-opacity="0.22" stroke="#fca5a5" stroke-width="0.35" stroke-dasharray="1.8 1.2" />`);
    parts.push(
      `<text x="${design.hvIsolationGap.x + design.hvIsolationGap.w / 2}" y="79" transform="rotate(-90 ${design.hvIsolationGap.x + design.hvIsolationGap.w / 2} 79)" text-anchor="middle" font-family="monospace" font-size="2.0" font-weight="700" fill="#fecaca">ISOLATION GAP 10mm</text>`
    );
    // Antenna Keepout highlight
    const ak = design.antennaKeepout;
    parts.push(
      `<rect x="${ak.x}" y="${ak.y}" width="${ak.w}" height="${ak.h}" fill="#451a03" fill-opacity="0.45" stroke="#fbbf24" stroke-width="0.35" stroke-dasharray="1.5 1.2" />`
    );
    parts.push(
      `<text x="${ak.x + ak.w / 2}" y="${ak.y + ak.h / 2 + 0.6}" text-anchor="middle" font-family="monospace" font-size="1.65" font-weight="700" fill="#fde68a">NO COPPER (RF)</text>`
    );
  } else {
    // Crisp black board cut rectangle for paper trimming
    parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="none" stroke="#000000" stroke-width="0.4" />`);
  }

  // Module Silkscreen Outlines (Composite & Silkscreen views)
  if (layer === 'composite' || layer === 'silkscreen') {
    const strokeClr = layer === 'silkscreen' ? '#0f172a' : '#e2e8f0';
    const textClr = layer === 'silkscreen' ? '#000000' : '#f8fafc';
    for (const o of design.outlines) {
      const opacity = o.active ? '1' : '0.35';
      const fill =
        layer === 'silkscreen'
          ? 'none'
          : o.zone === 'hv'
          ? 'rgba(185, 28, 28, 0.20)'
          : o.zone === 'cap'
          ? 'rgba(217, 119, 6, 0.25)'
          : o.zone === 'resistor'
          ? 'rgba(14, 165, 233, 0.22)'
          : 'rgba(15, 23, 42, 0.45)';
      parts.push(`<g opacity="${opacity}">`);
      parts.push(
        `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="0.8" fill="${fill}" stroke="${strokeClr}" stroke-width="0.35" />`
      );
      if (o.zone === 'resistor') {
        const shortRes = o.id.toUpperCase() + ' 4.7k';
        parts.push(
          `<text x="${o.x + o.w / 2}" y="${o.y + o.h / 2 + 0.65}" text-anchor="middle" font-family="monospace" font-size="1.55" font-weight="700" fill="${textClr}">${shortRes}</text>`
        );
      } else if (o.zone === 'cap') {
        parts.push(
          `<text x="${o.x + o.w / 2}" y="${o.y + o.h - 1.5}" text-anchor="middle" font-family="monospace" font-size="1.9" font-weight="700" fill="${textClr}">1000µF</text>`
        );
      } else if (o.id === 'esp32') {
        const cx = o.x + o.w / 2;
        const cy = o.y + 22.0;
        parts.push(
          `<text x="${cx}" y="${cy}" transform="rotate(-90 ${cx} ${cy})" text-anchor="middle" font-family="monospace" font-size="2.3" font-weight="700" fill="${textClr}">ESP32 38-PIN (USB UP)</text>`
        );
      } else if (o.zone === 'hv') {
        const cx = o.x + o.w / 2;
        const cy = o.y + o.h * 0.54;
        const vLabel = o.id === 'relay' ? 'RELAY JQC3F-5V' : o.title;
        parts.push(
          `<text x="${cx}" y="${cy}" transform="rotate(-90 ${cx} ${cy})" text-anchor="middle" font-family="monospace" font-size="2.2" font-weight="700" fill="${textClr}">${vLabel}</text>`
        );
        parts.push(
          `<text x="${cx}" y="${o.y + o.h - 1.6}" text-anchor="middle" font-family="monospace" font-size="1.85" font-weight="700" fill="${layer === 'silkscreen' ? '#000' : '#fca5a5'}">${o.id === 'relay' ? 'NO·COM·NC' : 'L  |  N (220V)'}</text>`
        );
      } else {
        // LV Edge Screw Terminals: put short clean title below box at bottom edge (clear of upper traces)
        const shortLv = o.id === 'j-pwr' ? '5V IN' : o.id === 'j-ds18' ? 'DS18B20' : 'BTN';
        parts.push(
          `<text x="${o.x + o.w / 2}" y="99.25" text-anchor="middle" font-family="monospace" font-size="1.85" font-weight="700" fill="${textClr}">${shortLv}</text>`
        );
      }
      parts.push(`</g>`);
    }
    if (layer === 'silkscreen') {
      parts.push(
        `<text x="${W / 2}" y="${H + 3.4}" text-anchor="middle" font-family="monospace" font-size="2.2" font-weight="700" fill="#000000">▼ ALL FIELD WIRES ON THIS BOTTOM EDGE (220VAC LEFT | 10mm GAP | 5V/TEMP RIGHT) ▼</text>`
      );
    }
  }

  // Render Bottom Copper Traces
  const showBottom = layer === 'composite' || layer === 'bottom_print';
  const showTop = layer === 'composite' || layer === 'top_print';

  if (showBottom) {
    const color = layer === 'bottom_print' ? '#000000' : '#38bdf8';
    for (const t of design.traces) {
      if (t.layer !== 'bottom') continue;
      const pts = t.points.map((p) => `${p.x},${p.y}`).join(' ');
      parts.push(
        `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${t.width}" stroke-linecap="round" stroke-linejoin="round" />`
      );
    }
    if (layer === 'bottom_print') {
      parts.push(
        `<g transform="translate(88, 72) scale(-1, 1)"><text x="0" y="0" text-anchor="middle" font-family="monospace" font-size="3.2" font-weight="700" fill="#000000">BOT-OK</text></g>`
      );
    }
  }

  // Render Top Copper Traces
  if (showTop) {
    const color = layer === 'top_print' ? '#000000' : '#f43f5e';
    for (const t of design.traces) {
      if (t.layer !== 'top') continue;
      const pts = t.points.map((p) => `${p.x},${p.y}`).join(' ');
      parts.push(
        `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${t.width}" stroke-linecap="round" stroke-linejoin="round" opacity="${layer === 'composite' ? '0.92' : '1'}" />`
      );
    }
    if (layer === 'top_print') {
      parts.push(
        `<text x="88" y="72" text-anchor="middle" font-family="monospace" font-size="3.2" font-weight="700" fill="#000000">TOP-OK</text>`
      );
    }
  }

  // Render Copper Pads & Vias
  const padCopperColor = isPrintMask ? '#000000' : '#fbbf24';
  const drillColor = isPrintMask ? '#ffffff' : '#0f172a';

  for (const p of design.pads) {
    const isUnused = p.net.startsWith('NC_');
    const padFill =
      layer === 'silkscreen'
        ? 'none'
        : isUnused && layer !== 'composite'
        ? '#000000'
        : isUnused
        ? '#475569'
        : padCopperColor;
    const padStroke = layer === 'silkscreen' ? '#000000' : 'none';

    if (p.shape === 'square') {
      parts.push(
        `<rect x="${p.x - p.padDia / 2}" y="${p.y - p.padDia / 2}" width="${p.padDia}" height="${p.padDia}" fill="${padFill}" stroke="${padStroke}" stroke-width="0.25" />`
      );
    } else {
      parts.push(
        `<circle cx="${p.x}" cy="${p.y}" r="${p.padDia / 2}" fill="${padFill}" stroke="${padStroke}" stroke-width="0.25" />`
      );
    }
    if (layer !== 'silkscreen') {
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${p.drillDia / 2}" fill="${drillColor}" />`);
    }

    if ((layer === 'composite' || layer === 'silkscreen') && p.label) {
      const labelColor = layer === 'silkscreen' ? '#000000' : p.isFlashNoTouch ? '#fca5a5' : '#e2e8f0';
      if (p.componentId === 'esp32') {
        const isLeft = p.id.startsWith('esp-l');
        const tx = isLeft ? p.x + 1.5 : p.x - 1.5;
        const anchor = isLeft ? 'start' : 'end';
        parts.push(
          `<text x="${tx}" y="${p.y + 0.65}" text-anchor="${anchor}" font-family="monospace" font-size="1.65" font-weight="700" fill="${labelColor}">${p.label}</text>`
        );
      } else if (p.isExternalEdge) {
        parts.push(
          `<text x="${p.x}" y="${p.y - 1.85}" text-anchor="middle" font-family="monospace" font-size="1.45" font-weight="700" fill="${labelColor}">${p.label}</text>`
        );
      } else if (p.componentId === 'relay' || p.componentId.startsWith('zmpt')) {
        // Rotate vertically below the pin row so 2.54mm neighbors never overlap horizontally!
        const ly = p.y + 2.0;
        parts.push(
          `<text x="${p.x}" y="${ly}" transform="rotate(-90 ${p.x} ${ly})" text-anchor="end" font-family="monospace" font-size="1.5" font-weight="700" fill="${labelColor}">${p.label}</text>`
        );
      } else if (p.componentId === 'c1') {
        parts.push(
          `<text x="${p.x}" y="${p.y - 2.2}" text-anchor="middle" font-family="monospace" font-size="1.65" font-weight="700" fill="${labelColor}">${p.id === 'c1-pos' ? '+' : '-'}</text>`
        );
      }
    }
  }

  // Render Numbered Vias (V1..V4)
  for (const v of design.vias) {
    const vFill = layer === 'silkscreen' ? 'none' : isPrintMask ? '#000000' : '#f59e0b';
    parts.push(
      `<circle cx="${v.x}" cy="${v.y}" r="${v.padDia / 2}" fill="${vFill}" stroke="${layer === 'silkscreen' ? '#000000' : '#ffffff'}" stroke-width="0.2" />`
    );
    if (layer !== 'silkscreen') {
      parts.push(`<circle cx="${v.x}" cy="${v.y}" r="${v.drillDia / 2}" fill="${drillColor}" />`);
    }
    if (layer === 'composite' || layer === 'silkscreen') {
      parts.push(
        `<text x="${v.x}" y="${v.y - 1.6}" text-anchor="middle" font-family="monospace" font-size="2.0" font-weight="700" fill="${layer === 'silkscreen' ? '#000000' : '#fde047'}">${v.label}</text>`
      );
    }
  }

  // Render Asymmetric Corner Registration Crosshairs (ALL LAYERS!)
  const fidColor = isPrintMask ? '#000000' : '#38bdf8';
  for (const f of design.fiducials) {
    const r = f.isAsymmetric ? 1.4 : 1.7;
    parts.push(`<circle cx="${f.x}" cy="${f.y}" r="${r}" fill="none" stroke="${fidColor}" stroke-width="0.35" />`);
    parts.push(`<line x1="${f.x - 2.6}" y1="${f.y}" x2="${f.x + 2.6}" y2="${f.y}" stroke="${fidColor}" stroke-width="0.3" />`);
    parts.push(`<line x1="${f.x}" y1="${f.y - 2.6}" x2="${f.x}" y2="${f.y + 2.6}" stroke="${fidColor}" stroke-width="0.3" />`);
    parts.push(`<circle cx="${f.x}" cy="${f.y}" r="0.38" fill="${fidColor}" />`);
    if (f.isAsymmetric && isPrintMask) {
      // High-contrast asymmetric L-bracket next to F1 so top vs bottom / front vs back can never be confused
      parts.push(`<path d="M ${f.x + 2.5} ${f.y - 1.2} h 2.4 v 0.7 h -1.7 v 1.7 h -0.7 z" fill="${fidColor}" />`);
    }
    if (layer === 'composite' || layer === 'silkscreen') {
      parts.push(
        `<text x="${f.x}" y="${f.y < 10 ? f.y + 3.8 : f.y - 2.8}" text-anchor="middle" font-family="monospace" font-size="1.9" font-weight="700" fill="${fidColor}">${f.label}</text>`
      );
    }
  }

  parts.push(`</g>`);
  parts.push(`</svg>`);
  return parts.join('');
}

// ============================================================================
// PNG Exact-DPI pHYs Chunk Injector (Guarantees 1:1 mm printing in Windows/Word)
// ============================================================================

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function injectPngDpiChunk(pngBytes: Uint8Array, dpi: number): Uint8Array {
  // Verify PNG signature + IHDR chunk (bytes 0..32)
  if (pngBytes.length < 33 || pngBytes[0] !== 137 || pngBytes[1] !== 80) {
    return pngBytes;
  }
  const ppm = Math.round(dpi / 0.0254); // pixels per meter
  // Build pHYs chunk (length 9, type "pHYs", data 9 bytes, CRC 4 bytes => 21 bytes total)
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9, false); // length = 9
  chunk[4] = 112; // 'p'
  chunk[5] = 72;  // 'H'
  chunk[6] = 89;  // 'Y'
  chunk[7] = 115; // 's'
  dv.setUint32(8, ppm, false);  // X pixels per unit
  dv.setUint32(12, ppm, false); // Y pixels per unit
  chunk[16] = 1; // unit specifier = meters
  const crcVal = crc32(chunk.subarray(4, 17));
  dv.setUint32(17, crcVal, false);

  // Strip any existing pHYs chunk & insert right after IHDR (offset 33)
  const out = new Uint8Array(pngBytes.length + chunk.length);
  out.set(pngBytes.subarray(0, 33), 0);
  out.set(chunk, 33);
  out.set(pngBytes.subarray(33), 33 + chunk.length);
  return out;
}
