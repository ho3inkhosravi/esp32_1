import { PhaseMode, VoltageSenseMode, getActivePhaseCount } from './wiringModel';

export type Esp32RowPitchMm = 25.4 | 22.86;

export type PcbNet =
  | 'V5'
  | '3V3'
  | 'GND'
  | 'DS_DATA'
  | 'RLY_IN'
  | 'ZMPT1_OUT'
  | 'ZMPT2_OUT'
  | 'ZMPT3_OUT'
  | 'ADC_L1'
  | 'ADC_L2'
  | 'ADC_L3'
  | 'NC';

export interface PcbPad {
  id: string;
  x: number; // mm from top-left (Top View)
  y: number; // mm from top-left (Top View)
  drillMm: number;
  outerMm: number;
  shape: 'circle' | 'rect' | 'oval';
  net: PcbNet;
  label?: string;
}

export interface PcbTraceSegment {
  id: string;
  net: PcbNet;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  widthMm: number;
}

export interface PcbModuleCourtyard {
  id: string;
  name: string;
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  category: 'mcu' | 'sensor_ac' | 'relay' | 'connector' | 'passive';
  hasExternalEdgeConnector?: boolean;
  externalConnectorY?: number;
  note: string;
}

export interface PcbAxialComponent {
  id: string;
  kind: 'resistor_4k7' | 'cap_1000uf' | 'jumper';
  label: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  bodyWidthMm: number;
}

export interface PcbKeepoutZone {
  id: string;
  label: string;
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  kind: 'antenna' | 'hv_isolation';
}

export interface PcbLayoutDesign {
  boardWidthMm: number;
  boardHeightMm: number;
  espRowPitchMm: Esp32RowPitchMm;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
  pads: PcbPad[];
  traces: PcbTraceSegment[];
  courtyards: PcbModuleCourtyard[];
  axials: PcbAxialComponent[];
  keepouts: PcbKeepoutZone[];
  mountingHoles: { x: number; y: number; drillMm: number }[];
  externalConnectorY: number;
  stats: {
    padCount: number;
    traceCount: number;
    jumperCount: number;
    resistorCount: number;
    minTraceWidthMm: number;
    powerTraceWidthMm: number;
  };
}

export interface PcbValidationResult {
  valid: boolean;
  crossings: string[];
  clearanceIssues: string[];
  courtyardOverlaps: string[];
  antennaViolations: string[];
  connectorAlignmentIssues: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildSingleSidedPcbLayout(
  phaseMode: PhaseMode,
  voltageSenseMode: VoltageSenseMode,
  espRowPitchMm: Esp32RowPitchMm = 25.4
): PcbLayoutDesign {
  const activePhases = getActivePhaseCount(phaseMode);
  const isDivider = voltageSenseMode === '5v_divider';

  const boardHeightMm = 88.0;
  const externalConnectorY = 80.0;

  // Left section geometry (fixed, plenty of spacing for 1-layer DIY acid etching)
  const espLeftX = 56.0;
  const espRightX = r2(espLeftX + espRowPitchMm); // 81.4 (std) or 78.86 (narrow)
  const espPin1Y = 16.0;
  const espPinPitch = 2.54;
  const espPinY = (pin1to19: number) => r2(espPin1Y + (pin1to19 - 1) * espPinPitch);

  // Open resistor corridor between ESP32 right row and ZMPT #1
  const corridorStart = r2(espRightX + 5.0); // 86.4
  const zmptStartX = r2(espRightX + 28.0); // 109.4
  const zmptPitchX = 22.0; // 19.5mm module width + 2.5mm gap between modules
  const boardWidthMm = r2(zmptStartX + activePhases * zmptPitchX + 4.5);

  const pads: PcbPad[] = [];
  const traces: PcbTraceSegment[] = [];
  const courtyards: PcbModuleCourtyard[] = [];
  const axials: PcbAxialComponent[] = [];
  const keepouts: PcbKeepoutZone[] = [];

  const addTrace = (
    id: string,
    net: PcbNet,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    widthMm = 0.9
  ) => {
    const rx1 = r2(x1);
    const ry1 = r2(y1);
    const rx2 = r2(x2);
    const ry2 = r2(y2);
    if (rx1 === rx2 && ry1 === ry2) return;
    traces.push({ id, net, x1: rx1, y1: ry1, x2: rx2, y2: ry2, widthMm });
  };

  // Mounting holes (M3 at 4 corners, inset 4mm)
  const mountingHoles = [
    { x: 4.5, y: 4.5, drillMm: 3.2 },
    { x: r2(boardWidthMm - 4.5), y: 4.5, drillMm: 3.2 },
    { x: 4.5, y: r2(boardHeightMm - 4.5), drillMm: 3.2 },
    { x: r2(boardWidthMm - 4.5), y: r2(boardHeightMm - 4.5), drillMm: 3.2 },
  ];

  // ================= 1. ESP32-WROOM-32 38-PIN FOOTPRINT (TOP VIEW, USB UP) =================
  courtyards.push({
    id: 'esp32-mod',
    name: `ESP32 38-Pin (${espRowPitchMm}mm)`,
    x: r2(espLeftX - 1.5),
    y: 13.5,
    widthMm: r2(espRowPitchMm + 3.0),
    heightMm: 52.0,
    category: 'mcu',
    note: 'پین‌هدر مادگی ۱۹ پینی (ردیف چپ CLK..GND، ردیف راست V5..3V3)',
  });

  // RF Antenna Keep-Out Zone (Bottom of ESP32 module: y=62.8..72.8)
  keepouts.push({
    id: 'esp32-antenna-keepout',
    label: 'ANTENNA KEEP-OUT (NO COPPER)',
    x: r2(espLeftX + 2.2),
    y: 62.6,
    widthMm: r2(espRowPitchMm - 4.4),
    heightMm: 9.8,
    kind: 'antenna',
  });

  const leftPinNets: PcbNet[] = [
    'NC', 'NC', 'NC', 'NC', 'NC', 'NC', // 1..6 (CLK..G0)
    'DS_DATA',                          // 7 (G4)
    'NC', 'NC', 'NC', 'NC', 'NC',       // 8..12
    'GND',                              // 13 (GND)
    'NC', 'NC', 'NC', 'NC',             // 14..17
    'RLY_IN',                           // 18 (G23)
    'GND',                              // 19 (GND)
  ];
  const leftPinLabels = [
    'CLK', 'SD0', 'SD1', 'G15', 'G2', 'G0', 'G4', 'G16', 'G17', 'G5',
    'G18', 'G19', 'GND', 'G21', 'RXD', 'TXD', 'G22', 'G23', 'GND',
  ];

  const rightPinNets: PcbNet[] = [
    'V5',                               // 1 (V5)
    'NC', 'NC', 'NC', 'NC',             // 2..5
    'GND',                              // 6 (GND)
    'NC', 'NC', 'NC', 'NC', 'NC', 'NC', // 7..12
    activePhases >= 3 ? 'ADC_L3' : 'NC',// 13 (G32)
    activePhases >= 2 ? 'ADC_L2' : 'NC',// 14 (G35)
    'ADC_L1',                           // 15 (G34)
    'NC', 'NC', 'NC',                   // 16..18
    '3V3',                              // 19 (3V3)
  ];
  const rightPinLabels = [
    'V5', 'CMD', 'SD3', 'SD2', 'G13', 'GND', 'G12', 'G14', 'G27', 'G26',
    'G25', 'G33', 'G32', 'G35', 'G34', 'SN', 'SP', 'EN', '3V3',
  ];

  for (let i = 0; i < 19; i++) {
    const py = espPinY(i + 1);
    pads.push({
      id: `esp-L-${i + 1}`,
      x: espLeftX,
      y: py,
      drillMm: 0.9,
      outerMm: 1.9,
      shape: i === 12 || i === 18 ? 'rect' : 'oval',
      net: leftPinNets[i],
      label: leftPinLabels[i],
    });
    pads.push({
      id: `esp-R-${i + 1}`,
      x: espRightX,
      y: py,
      drillMm: 0.9,
      outerMm: 1.9,
      shape: i === 0 || i === 5 || i === 18 ? 'rect' : 'oval',
      net: rightPinNets[i],
      label: rightPinLabels[i],
    });
  }

  // GND Bridge inside ESP32 belly: Right Pin 6 (GND @ y=28.70) -> Left Pin 13 (GND @ y=46.48) -> Left Pin 19 (GND @ y=61.72)
  const bellyMidX = r2(espLeftX + 5.0);
  addTrace('gnd-belly-1', 'GND', espRightX, espPinY(6), bellyMidX, espPinY(6), 1.6);
  addTrace('gnd-belly-2', 'GND', bellyMidX, espPinY(6), bellyMidX, espPinY(13), 1.6);
  addTrace('gnd-belly-3', 'GND', bellyMidX, espPinY(13), espLeftX, espPinY(13), 1.6);
  // Keep L19 GND inside belly cleanly clear of G23 (pin 18 @ y=59.18) using x = espLeftX + 5.0
  addTrace('gnd-belly-4', 'GND', bellyMidX, espPinY(13), bellyMidX, espPinY(19), 1.6);
  addTrace('gnd-belly-5', 'GND', bellyMidX, espPinY(19), espLeftX, espPinY(19), 1.6);

  // ================= 2. LEFT-SIDE EXTERNAL CONNECTORS (ALL ON y = 80.0) =================
  // J1: 5V DC IN (2-pin 5.08mm screw terminal at x=10.0, 15.08)
  const j1V5X = 10.0;
  const j1GndX = 15.08;
  courtyards.push({
    id: 'j1-5v-in',
    name: 'J1: 5V DC IN (5.08mm)',
    x: 6.5,
    y: 75.5,
    widthMm: 12.0,
    heightMm: 9.0,
    category: 'connector',
    hasExternalEdgeConnector: true,
    externalConnectorY,
    note: 'ورودی تغذیه ۵ ولت آداپتور (+5V / GND)',
  });
  pads.push(
    { id: 'j1-v5', x: j1V5X, y: externalConnectorY, drillMm: 1.2, outerMm: 2.8, shape: 'rect', net: 'V5', label: '+5V' },
    { id: 'j1-gnd', x: j1GndX, y: externalConnectorY, drillMm: 1.2, outerMm: 2.8, shape: 'circle', net: 'GND', label: 'GND' }
  );

  // J2: DS18B20 3-pin 2.54mm connector at x=21.5, 24.04, 26.58 (y=80.0)
  const j2GndX = 21.5;
  const j2DataX = 24.04;
  const j23v3X = 26.58;
  courtyards.push({
    id: 'j2-ds18b20',
    name: 'J2: DS18B20 (2.54mm)',
    x: 19.5,
    y: 76.5,
    widthMm: 9.2,
    heightMm: 7.0,
    category: 'connector',
    hasExternalEdgeConnector: true,
    externalConnectorY,
    note: 'سنسور دمای ضدآب (مشکی GND / زرد DATA / قرمز 3V3)',
  });
  pads.push(
    { id: 'j2-gnd', x: j2GndX, y: externalConnectorY, drillMm: 0.9, outerMm: 1.9, shape: 'rect', net: 'GND', label: 'BLK' },
    { id: 'j2-data', x: j2DataX, y: externalConnectorY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: 'DS_DATA', label: 'YLW' },
    { id: 'j2-3v3', x: j23v3X, y: externalConnectorY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: '3V3', label: 'RED' }
  );

  // Relay JQC3F-05VDC-C (17.5mm x 43.0mm): placed at x=31.0..48.5, y=40.5..83.5
  const rlyX = 31.0;
  const rlyHeaderY = 43.0;
  const rlyInX = 37.21;
  const rlyGndX = 39.75;
  const rlyVccX = 42.29;
  courtyards.push({
    id: 'relay-jqc3f',
    name: 'Relay JQC3F-05VDC-C (43×17.5mm)',
    x: rlyX,
    y: 40.5,
    widthMm: 17.5,
    heightMm: 43.0,
    category: 'relay',
    hasExternalEdgeConnector: true,
    externalConnectorY,
    note: 'ترمینال پیچ‌خور NO/COM/NC دقیقاً روی لبه پایینی + هدر ۳پین بالا',
  });
  pads.push(
    { id: 'rly-in', x: rlyInX, y: rlyHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: 'RLY_IN', label: 'IN' },
    { id: 'rly-gnd', x: rlyGndX, y: rlyHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'rect', net: 'GND', label: 'GND' },
    { id: 'rly-vcc', x: rlyVccX, y: rlyHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: 'V5', label: 'VCC' }
  );

  // ================= 3. LEFT-SIDE PASSIVES & PLANAR SINGLE-SIDED ROUTING =================
  const capPlusX = 11.5;
  const capMinusX = 16.5;
  const capY = 16.0;
  courtyards.push({
    id: 'c1-1000uf',
    name: 'C1: 1000µF Electrolytic',
    x: 8.5,
    y: 11.0,
    widthMm: 11.0,
    heightMm: 10.0,
    category: 'passive',
    note: 'خازن صافی ۱۰۰۰ میکروفاراد (+ سمت چپ، نوار سفید - به GND)',
  });
  pads.push(
    { id: 'c1-plus', x: capPlusX, y: capY, drillMm: 1.0, outerMm: 2.6, shape: 'rect', net: 'V5', label: '+' },
    { id: 'c1-minus', x: capMinusX, y: capY, drillMm: 1.0, outerMm: 2.6, shape: 'circle', net: 'GND', label: '-' }
  );
  axials.push({
    id: 'ax-c1',
    kind: 'cap_1000uf',
    label: '1000µF',
    x1: capPlusX,
    y1: capY,
    x2: capMinusX,
    y2: capY,
    bodyWidthMm: 9.0,
  });

  // Top +5V Bus (y = 8.0) running left-to-right above ESP32 USB
  const bus5vY = 8.0;
  addTrace('v5-esp', 'V5', espRightX, espPinY(1), espRightX, bus5vY, 1.6);
  addTrace('v5-top-left', 'V5', espRightX, bus5vY, j1V5X, bus5vY, 1.6);
  addTrace('v5-j1', 'V5', j1V5X, bus5vY, j1V5X, externalConnectorY, 1.6);
  addTrace('v5-cap', 'V5', capPlusX, bus5vY, capPlusX, capY, 1.6);
  addTrace('v5-rly', 'V5', rlyVccX, bus5vY, rlyVccX, rlyHeaderY, 1.5);

  // Left GND Bus (joins C1-, J1 GND, J2 GND, Relay GND)
  addTrace('gnd-j1-j2', 'GND', j1GndX, externalConnectorY, j2GndX, externalConnectorY, 1.5);
  addTrace('gnd-c1-j1', 'GND', j1GndX, externalConnectorY, j1GndX, 24.0, 1.5);
  addTrace('gnd-c1-up', 'GND', j1GndX, 24.0, capMinusX, 24.0, 1.5);
  addTrace('gnd-c1-pin', 'GND', capMinusX, 24.0, capMinusX, capY, 1.5);
  addTrace('gnd-rly-up', 'GND', rlyGndX, rlyHeaderY, rlyGndX, 20.5, 1.4);
  addTrace('gnd-rly-cap', 'GND', rlyGndX, 20.5, capMinusX, 20.5, 1.4);
  addTrace('gnd-cap-join', 'GND', capMinusX, 20.5, capMinusX, capY, 1.4);

  // 3.3V trace: ESP32 Pin 19 Right (espRightX, 61.72) -> drops below antenna keepout to y=74.8 -> LEFT to J2 3V3 (26.58)!
  const bus3v3Y = 74.8;
  addTrace('3v3-drop', '3V3', espRightX, espPinY(19), espRightX, bus3v3Y, 1.2);
  addTrace('3v3-across', '3V3', espRightX, bus3v3Y, j23v3X, bus3v3Y, 1.2);
  addTrace('3v3-j2', '3V3', j23v3X, bus3v3Y, j23v3X, externalConnectorY, 1.2);

  // R_ds (4.7kΩ Pull-Up between 3V3 and DS_DATA)
  const rDsX = j23v3X;
  const rDsY1 = 72.5;
  const rDsY2 = 62.34;
  pads.push(
    { id: 'rds-1', x: rDsX, y: rDsY1, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: '3V3', label: 'R7' },
    { id: 'rds-2', x: rDsX, y: rDsY2, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: 'DS_DATA', label: 'R7' }
  );
  axials.push({
    id: 'ax-rds',
    kind: 'resistor_4k7',
    label: '4.7kΩ (DS18B20)',
    x1: rDsX,
    y1: rDsY1,
    x2: rDsX,
    y2: rDsY2,
    bodyWidthMm: 2.6,
  });
  addTrace('rds-to-3v3', '3V3', rDsX, rDsY1, rDsX, bus3v3Y, 1.0);

  // DS_DATA trace: J2 DATA (24.04, 80) -> UP -> JMP1 across Relay VCC/GND -> ESP32 G4 (56, 31.24)
  addTrace('ds-up-1', 'DS_DATA', j2DataX, externalConnectorY, j2DataX, rDsY2, 0.95);
  addTrace('ds-rds-tie', 'DS_DATA', j2DataX, rDsY2, rDsX, rDsY2, 0.95);
  addTrace('ds-up-2', 'DS_DATA', j2DataX, rDsY2, j2DataX, 31.24, 0.95);
  const jG4LeftX = 34.5;
  const jG4RightX = 46.5;
  pads.push(
    { id: 'jg4-1', x: jG4LeftX, y: 31.24, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: 'DS_DATA', label: 'JMP1' },
    { id: 'jg4-2', x: jG4RightX, y: 31.24, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: 'DS_DATA', label: 'JMP1' }
  );
  axials.push({
    id: 'jmp-g4',
    kind: 'jumper',
    label: 'JMP1 (سیم جامپر G4)',
    x1: jG4LeftX,
    y1: 31.24,
    x2: jG4RightX,
    y2: 31.24,
    bodyWidthMm: 1.4,
  });
  addTrace('ds-to-jmp', 'DS_DATA', j2DataX, 31.24, jG4LeftX, 31.24, 0.95);
  addTrace('ds-from-jmp', 'DS_DATA', jG4RightX, 31.24, espLeftX, espPinY(7), 0.95);

  // Relay IN trace: ESP32 G23 (56, 59.18) -> LEFT cleanly under Relay body -> UP to Relay IN (37.21, 43.0)
  addTrace('rly-in-1', 'RLY_IN', espLeftX, espPinY(18), rlyInX, espPinY(18), 1.0);
  addTrace('rly-in-2', 'RLY_IN', rlyInX, espPinY(18), rlyInX, rlyHeaderY, 1.0);

  // ================= 4. RIGHT SIDE: ZMPT101B MODULES + 4.7kΩ DIVIDERS =================
  const zHeaderY = 36.0;
  const gndTopBusY = 25.0;
  const gndBotBusY = 66.0;

  const lastZmptRightEdge = r2(zmptStartX + (activePhases - 1) * zmptPitchX + 19.5);
  const rightPerimeterX = r2(lastZmptRightEdge + 2.2);
  const gndDropX = r2(espRightX + 3.8); // 85.2 (cleanly right of 3V3 at espRightX=81.4!)

  addTrace('gnd-r6-step', 'GND', espRightX, espPinY(6), gndDropX, espPinY(6), 1.5);
  addTrace('gnd-r6-up', 'GND', gndDropX, espPinY(6), gndDropX, gndTopBusY, 1.5);
  addTrace('gnd-top-bus', 'GND', gndDropX, gndTopBusY, rightPerimeterX, gndTopBusY, 1.5);

  // Outer GND ring wrapping cleanly outside 3V3 (y=85.5 bottom rail -> J2 GND) with ZERO crossings!
  addTrace('gnd-r-perim', 'GND', rightPerimeterX, gndTopBusY, rightPerimeterX, gndBotBusY, 1.5);
  addTrace('gnd-bot-bus', 'GND', rightPerimeterX, gndBotBusY, gndDropX, gndBotBusY, 1.5);
  addTrace('gnd-wrap-dn', 'GND', gndDropX, gndBotBusY, gndDropX, 85.5, 1.5);
  addTrace('gnd-wrap-left', 'GND', gndDropX, 85.5, j2GndX, 85.5, 1.5);
  addTrace('gnd-wrap-j2', 'GND', j2GndX, 85.5, j2GndX, externalConnectorY, 1.5);

  const zmptSupplyNet: PcbNet = isDivider ? 'V5' : '3V3';
  const supplyBusY = isDivider ? bus5vY : 11.5;

  if (isDivider) {
    addTrace('v5-top-right', 'V5', espRightX, bus5vY, r2(zmptStartX + (activePhases - 1) * zmptPitchX + 5.94), bus5vY, 1.5);
  } else {
    // Jump cleanly over gnd-wrap-dn (x = gndDropX = 85.2) via axial top-side wire jumper JMP_3V3
    const j3v3LeftX = r2(espRightX + 1.4); // 82.8 (2.4mm left of gndDropX=85.2)
    const j3v3RightX = r2(j3v3LeftX + 10.16); // 92.96 (7.76mm right of gndDropX=85.2)
    pads.push(
      { id: 'j3v3-1', x: j3v3LeftX, y: bus3v3Y, drillMm: 0.9, outerMm: 2.1, shape: 'circle', net: '3V3', label: 'J3V3' },
      { id: 'j3v3-2', x: j3v3RightX, y: bus3v3Y, drillMm: 0.9, outerMm: 2.1, shape: 'circle', net: '3V3', label: 'J3V3' }
    );
    axials.push({
      id: 'jmp-3v3-bridge',
      kind: 'jumper',
      label: 'JMP_3V3 (سیم جامپر 3.3V)',
      x1: j3v3LeftX,
      y1: bus3v3Y,
      x2: j3v3RightX,
      y2: bus3v3Y,
      bodyWidthMm: 1.4,
    });
    addTrace('3v3-r-stub', '3V3', espRightX, bus3v3Y, j3v3LeftX, bus3v3Y, 1.2);
    addTrace('3v3-r-out', '3V3', j3v3RightX, bus3v3Y, r2(rightPerimeterX + 2.5), bus3v3Y, 1.3);
    addTrace('3v3-r-up', '3V3', r2(rightPerimeterX + 2.5), bus3v3Y, r2(rightPerimeterX + 2.5), supplyBusY, 1.3);
    addTrace('3v3-top-right', '3V3', r2(rightPerimeterX + 2.5), supplyBusY, r2(zmptStartX + 5.94), supplyBusY, 1.3);
  }

  // Order ZMPT columns from left-to-right in reverse phase height so horizontal buses NEVER cross vertical drops:
  // 3phase: [L3 (trackY=43.5 -> G32), L2 (trackY=49.5 -> G35), L1 (trackY=55.5 -> G34)]
  // 2phase: [L2 (trackY=43.5 -> G35), L1 (trackY=55.5 -> G34)]
  // 1phase: [L1 (trackY=55.5 -> G34)]
  const phaseSpecs: Array<{
    phaseIdx: 1 | 2 | 3;
    outNet: PcbNet;
    adcNet: PcbNet;
    phaseName: string;
    espAdcPinNum: number;
    trackY: number;
  }> =
    activePhases === 3
      ? [
          { phaseIdx: 3, outNet: 'ZMPT3_OUT', adcNet: 'ADC_L3', phaseName: 'L3 (G32)', espAdcPinNum: 13, trackY: 43.5 },
          { phaseIdx: 2, outNet: 'ZMPT2_OUT', adcNet: 'ADC_L2', phaseName: 'L2 (G35)', espAdcPinNum: 14, trackY: 49.5 },
          { phaseIdx: 1, outNet: 'ZMPT1_OUT', adcNet: 'ADC_L1', phaseName: 'L1 (G34)', espAdcPinNum: 15, trackY: 55.5 },
        ]
      : activePhases === 2
      ? [
          { phaseIdx: 2, outNet: 'ZMPT2_OUT', adcNet: 'ADC_L2', phaseName: 'L2 (G35)', espAdcPinNum: 14, trackY: 43.5 },
          { phaseIdx: 1, outNet: 'ZMPT1_OUT', adcNet: 'ADC_L1', phaseName: 'L1 (G34)', espAdcPinNum: 15, trackY: 55.5 },
        ]
      : [{ phaseIdx: 1, outNet: 'ZMPT1_OUT', adcNet: 'ADC_L1', phaseName: 'L1 (G34)', espAdcPinNum: 15, trackY: 55.5 }];

  for (let k = 0; k < phaseSpecs.length; k++) {
    const ps = phaseSpecs[k];
    const zx = r2(zmptStartX + k * zmptPitchX);
    const vccX = r2(zx + 5.94);
    const outX = r2(zx + 8.48);
    const gnd1X = r2(zx + 11.02);
    const gnd2X = r2(zx + 13.56);

    courtyards.push({
      id: `zmpt-${ps.phaseIdx}`,
      name: `ZMPT101B #${ps.phaseIdx} (${ps.phaseName})`,
      x: zx,
      y: 33.5,
      widthMm: 19.5,
      heightMm: 49.5,
      category: 'sensor_ac',
      hasExternalEdgeConnector: true,
      externalConnectorY,
      note: 'ترمینال سبز ۲۲۰V (L/N) روی لبه پایینی + هدر ۴پین در بالا',
    });

    keepouts.push({
      id: `hv-zone-${ps.phaseIdx}`,
      label: `220VAC ${ps.phaseName.split(' ')[0]}/N`,
      x: r2(zx + 1.5),
      y: 73.5,
      widthMm: 16.5,
      heightMm: 10.0,
      kind: 'hv_isolation',
    });

    pads.push(
      { id: `z${ps.phaseIdx}-vcc`, x: vccX, y: zHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'rect', net: zmptSupplyNet, label: 'VCC' },
      { id: `z${ps.phaseIdx}-out`, x: outX, y: zHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: ps.outNet, label: 'OUT' },
      { id: `z${ps.phaseIdx}-gnd1`, x: gnd1X, y: zHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: 'GND', label: 'GND' },
      { id: `z${ps.phaseIdx}-gnd2`, x: gnd2X, y: zHeaderY, drillMm: 0.9, outerMm: 1.9, shape: 'oval', net: 'GND', label: 'GND' }
    );

    addTrace(`z${ps.phaseIdx}-gnd1-up`, 'GND', gnd1X, zHeaderY, gnd1X, gndTopBusY, 1.2);
    addTrace(`z${ps.phaseIdx}-gnd2-up`, 'GND', gnd2X, zHeaderY, gnd2X, gndTopBusY, 1.2);

    const jmpBotY = 30.2;
    const jmpTopY = r2(jmpBotY - 10.16);
    pads.push(
      { id: `jvcc${ps.phaseIdx}-1`, x: vccX, y: jmpBotY, drillMm: 0.9, outerMm: 2.1, shape: 'circle', net: zmptSupplyNet, label: `JV${ps.phaseIdx}` },
      { id: `jvcc${ps.phaseIdx}-2`, x: vccX, y: jmpTopY, drillMm: 0.9, outerMm: 2.1, shape: 'circle', net: zmptSupplyNet, label: `JV${ps.phaseIdx}` }
    );
    axials.push({
      id: `jmp-vcc-${ps.phaseIdx}`,
      kind: 'jumper',
      label: `JMP_V${ps.phaseIdx} (${isDivider ? '5V' : '3.3V'})`,
      x1: vccX,
      y1: jmpBotY,
      x2: vccX,
      y2: jmpTopY,
      bodyWidthMm: 1.4,
    });
    addTrace(`z${ps.phaseIdx}-vcc-up1`, zmptSupplyNet, vccX, zHeaderY, vccX, jmpBotY, 1.2);
    addTrace(`z${ps.phaseIdx}-vcc-up2`, zmptSupplyNet, vccX, jmpTopY, vccX, supplyBusY, 1.2);

    // Non-crossing nested L-route: OUT drops to ps.trackY and heads straight LEFT to corridor!
    addTrace(`z${ps.phaseIdx}-out-dn`, ps.outNet, outX, zHeaderY, outX, ps.trackY, 0.9);

    const espJogX = r2(espRightX + 2.5); // 83.9 (LEFT of gndDropX=85.2? Wait: gndDropX only occupies y=25..28.7 & y=66..85.5, so x=85.2 is COMPLETELY OPEN between y=29 and y=65.5!)
    // Use jogX = espRightX + 2.2 (83.6) so ADC traces stay strictly LEFT of gndDropX (85.2) everywhere!

    if (isDivider) {
      const rSerRightX = r2(espRightX + 22.5); // ~103.9 (cleanly outside ZMPT courtyard at 109.4)
      const rSerLeftX = r2(rSerRightX - 10.16); // ~93.74
      addTrace(`z${ps.phaseIdx}-out-left`, ps.outNet, outX, ps.trackY, rSerRightX, ps.trackY, 0.9);

      pads.push(
        { id: `r${ps.phaseIdx}s-1`, x: rSerRightX, y: ps.trackY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: ps.outNet, label: `R${ps.phaseIdx * 2 - 1}` },
        { id: `r${ps.phaseIdx}s-2`, x: rSerLeftX, y: ps.trackY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: ps.adcNet, label: `R${ps.phaseIdx * 2 - 1}` }
      );
      axials.push({
        id: `ax-r${ps.phaseIdx}ser`,
        kind: 'resistor_4k7',
        label: `4.7kΩ L${ps.phaseIdx} سری`,
        x1: rSerRightX,
        y1: ps.trackY,
        x2: rSerLeftX,
        y2: ps.trackY,
        bodyWidthMm: 2.6,
      });

      if (ps.trackY <= 44) {
        const rgTopX = rSerLeftX;
        const rgTopY = r2(ps.trackY - 10.16);
        const rNum = ps.phaseIdx * 2;
        pads.push(
          { id: `r${ps.phaseIdx}g-1`, x: rgTopX, y: ps.trackY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: ps.adcNet, label: `R${rNum}` },
          { id: `r${ps.phaseIdx}g-2`, x: rgTopX, y: rgTopY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: 'GND', label: `R${rNum}` }
        );
        axials.push({
          id: `ax-r${ps.phaseIdx}gnd`,
          kind: 'resistor_4k7',
          label: `4.7kΩ L${ps.phaseIdx} GND`,
          x1: rgTopX,
          y1: ps.trackY,
          x2: rgTopX,
          y2: rgTopY,
          bodyWidthMm: 2.6,
        });
        addTrace(`r${ps.phaseIdx}g-to-topgnd`, 'GND', rgTopX, rgTopY, rgTopX, gndTopBusY, 1.0);
      } else if (ps.phaseIdx === 2) {
        const rg2X = r2(espRightX + 8.5); // 89.9 (left of rSerLeftX=93.74, right of gndDropX=85.2)
        const rg2BotY = r2(ps.trackY + 10.16);
        pads.push(
          { id: `r2g-1`, x: rg2X, y: ps.trackY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: ps.adcNet, label: 'R4' },
          { id: `r2g-2`, x: rg2X, y: rg2BotY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: 'GND', label: 'R4' }
        );
        axials.push({
          id: `ax-r2gnd`,
          kind: 'resistor_4k7',
          label: '4.7kΩ L2 GND',
          x1: rg2X,
          y1: ps.trackY,
          x2: rg2X,
          y2: rg2BotY,
          bodyWidthMm: 2.6,
        });
        addTrace('r2g-to-botgnd', 'GND', rg2X, rg2BotY, rg2X, gndBotBusY, 1.0);
      } else {
        const rg1X = rSerLeftX;
        const rg1BotY = r2(ps.trackY + 10.16); // 65.66
        pads.push(
          { id: `r1g-1`, x: rg1X, y: ps.trackY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: ps.adcNet, label: 'R2' },
          { id: `r1g-2`, x: rg1X, y: rg1BotY, drillMm: 0.9, outerMm: 2.2, shape: 'circle', net: 'GND', label: 'R2' }
        );
        axials.push({
          id: `ax-r1gnd`,
          kind: 'resistor_4k7',
          label: '4.7kΩ L1 GND',
          x1: rg1X,
          y1: ps.trackY,
          x2: rg1X,
          y2: rg1BotY,
          bodyWidthMm: 2.6,
        });
        addTrace('r1g-to-botgnd', 'GND', rg1X, rg1BotY, rg1X, gndBotBusY, 1.0);
      }

      addTrace(`adc-l${ps.phaseIdx}-1`, ps.adcNet, rSerLeftX, ps.trackY, espJogX, ps.trackY, 0.9);
      addTrace(`adc-l${ps.phaseIdx}-2`, ps.adcNet, espJogX, ps.trackY, espJogX, espPinY(ps.espAdcPinNum), 0.9);
      addTrace(`adc-l${ps.phaseIdx}-3`, ps.adcNet, espJogX, espPinY(ps.espAdcPinNum), espRightX, espPinY(ps.espAdcPinNum), 0.9);
    } else {
      addTrace(`dir-l${ps.phaseIdx}-1`, ps.outNet, outX, ps.trackY, espJogX, ps.trackY, 0.9);
      addTrace(`dir-l${ps.phaseIdx}-2`, ps.outNet, espJogX, ps.trackY, espJogX, espPinY(ps.espAdcPinNum), 0.9);
      addTrace(`dir-l${ps.phaseIdx}-3`, ps.outNet, espJogX, espPinY(ps.espAdcPinNum), espRightX, espPinY(ps.espAdcPinNum), 0.9);
    }
  }

  return {
    boardWidthMm,
    boardHeightMm,
    espRowPitchMm,
    phaseMode,
    voltageSenseMode,
    pads,
    traces,
    courtyards,
    axials,
    keepouts,
    mountingHoles,
    externalConnectorY,
    stats: {
      padCount: pads.length,
      traceCount: traces.length,
      jumperCount: axials.filter((a) => a.kind === 'jumper').length,
      resistorCount: axials.filter((a) => a.kind === 'resistor_4k7').length,
      minTraceWidthMm: Math.min(...traces.map((t) => t.widthMm)),
      powerTraceWidthMm: Math.max(...traces.map((t) => t.widthMm)),
    },
  };
}

// Segment-to-segment minimum distance in 2D (for strict DRC clearance & planar zero-crossing proof)
function pointToSegmentDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentsIntersect(
  a: { x1: number; y1: number; x2: number; y2: number },
  b: { x1: number; y1: number; x2: number; y2: number }
): boolean {
  const ccw = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
    (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
  const d1 = ccw(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2) !== ccw(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2);
  const d2 = ccw(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1) !== ccw(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  if (d1 && d2) return true;
  // Check collinear endpoint overlaps too
  const eps = 1e-6;
  return (
    pointToSegmentDist(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2) < eps ||
    pointToSegmentDist(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2) < eps ||
    pointToSegmentDist(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2) < eps ||
    pointToSegmentDist(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2) < eps
  );
}

function segmentToSegmentDist(a: PcbTraceSegment, b: PcbTraceSegment): number {
  if (segmentsIntersect(a, b)) return 0;
  return Math.min(
    pointToSegmentDist(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2),
    pointToSegmentDist(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2),
    pointToSegmentDist(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2),
    pointToSegmentDist(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2)
  );
}

export function validateSingleSidedPcb(layout: PcbLayoutDesign): PcbValidationResult {
  const crossings: string[] = [];
  const clearanceIssues: string[] = [];
  const courtyardOverlaps: string[] = [];
  const antennaViolations: string[] = [];
  const connectorAlignmentIssues: string[] = [];

  // 1. Zero trace crossings + minimum edge-to-edge clearance >= 0.45mm across different nets
  for (let i = 0; i < layout.traces.length; i++) {
    for (let j = i + 1; j < layout.traces.length; j++) {
      const a = layout.traces[i];
      const b = layout.traces[j];
      if (a.net === b.net) continue;
      const centerDist = segmentToSegmentDist(a, b);
      if (centerDist === 0) {
        crossings.push(`${a.id} (${a.net}) crosses ${b.id} (${b.net})`);
      } else {
        const edgeGap = centerDist - (a.widthMm + b.widthMm) / 2;
        if (edgeGap < 0.45) {
          clearanceIssues.push(`${a.id} (${a.net}) too close to ${b.id} (${b.net}): gap=${edgeGap.toFixed(2)}mm`);
        }
      }
    }
  }

  // 2. No copper pad or trace inside Antenna Keep-Out zone
  const ant = layout.keepouts.find((k) => k.kind === 'antenna');
  if (ant) {
    for (const p of layout.pads) {
      if (
        p.x + p.outerMm / 2 > ant.x &&
        p.x - p.outerMm / 2 < ant.x + ant.widthMm &&
        p.y + p.outerMm / 2 > ant.y &&
        p.y - p.outerMm / 2 < ant.y + ant.heightMm
      ) {
        antennaViolations.push(`Pad ${p.id} intrudes into antenna keepout`);
      }
    }
    for (const t of layout.traces) {
      const minX = Math.min(t.x1, t.x2) - t.widthMm / 2;
      const maxX = Math.max(t.x1, t.x2) + t.widthMm / 2;
      const minY = Math.min(t.y1, t.y2) - t.widthMm / 2;
      const maxY = Math.max(t.y1, t.y2) + t.widthMm / 2;
      if (
        maxX > ant.x &&
        minX < ant.x + ant.widthMm &&
        maxY > ant.y &&
        minY < ant.y + ant.heightMm
      ) {
        antennaViolations.push(`Trace ${t.id} intrudes into antenna keepout`);
      }
    }
  }

  // 3. No passive (resistor/cap/jumper) solder pads inside any MCU/Relay/ZMPT courtyard
  const moduleBoxes = layout.courtyards.filter(
    (c) => c.category === 'mcu' || c.category === 'relay' || c.category === 'sensor_ac'
  );
  for (const ax of layout.axials) {
    for (const m of moduleBoxes) {
      for (const pt of [
        { x: ax.x1, y: ax.y1 },
        { x: ax.x2, y: ax.y2 },
      ]) {
        if (
          pt.x > m.x &&
          pt.x < m.x + m.widthMm &&
          pt.y > m.y &&
          pt.y < m.y + m.heightMm
        ) {
          courtyardOverlaps.push(`${ax.id} pad (${pt.x},${pt.y}) overlaps module ${m.id}`);
        }
      }
    }
  }

  // 4. All external user connectors aligned along the single bottom long edge
  const externals = layout.courtyards.filter((c) => c.hasExternalEdgeConnector);
  if (externals.length === 0) {
    connectorAlignmentIssues.push('No external edge connectors found');
  }
  for (const ext of externals) {
    if (ext.externalConnectorY !== layout.externalConnectorY) {
      connectorAlignmentIssues.push(`${ext.id} terminal Y=${ext.externalConnectorY} != ${layout.externalConnectorY}`);
    }
  }

  return {
    valid:
      crossings.length === 0 &&
      clearanceIssues.length === 0 &&
      courtyardOverlaps.length === 0 &&
      antennaViolations.length === 0 &&
      connectorAlignmentIssues.length === 0,
    crossings,
    clearanceIssues,
    courtyardOverlaps,
    antennaViolations,
    connectorAlignmentIssues,
  };
}
