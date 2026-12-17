import {
  collectLayerTeardrops,
  CopperLayer,
  getPrintableAlignmentDrillMm,
  getPrintablePilotDrillMm,
  PcbDesign,
  PcbPad,
} from './pcbGenerator';

export type PcbPdfSheetPreset =
  | 'triple_bottom'
  | 'bottom_plus_guide'
  | 'double_bottom'
  | 'two_layer_combo'
  | 'single_bottom'
  | 'single_guide';

const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const PT_PER_MM = 72 / 25.4;
const KAPPA = 0.5522847498;

function fmt(n: number): string {
  return n.toFixed(3);
}

// Crisp font-independent geometric stroke font (5x7 grid, y=0 bottom .. y=6 top)
// Renders identically in Adobe Acrobat, Chrome, Android PDF, laser software, and Ghostscript without any external font files.
const STROKE_GLYPHS: Record<string, number[][][]> = {
  A: [[[0, 0], [0, 4], [2, 6], [4, 4], [4, 0]], [[0, 2.5], [4, 2.5]]],
  B: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]], [[3, 3], [4, 2], [4, 1], [3, 0], [0, 0]]],
  C: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1]]],
  D: [[[0, 0], [0, 6], [2.5, 6], [4, 4.5], [4, 1.5], [2.5, 0], [0, 0]]],
  E: [[[4, 6], [0, 6], [0, 0], [4, 0]], [[0, 3], [3, 3]]],
  F: [[[4, 6], [0, 6], [0, 0]], [[0, 3], [3, 3]]],
  G: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 3], [2, 3]]],
  H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
  I: [[[1, 6], [3, 6]], [[2, 6], [2, 0]], [[1, 0], [3, 0]]],
  J: [[[3, 6], [3, 1], [2, 0], [1, 0], [0, 1]]],
  K: [[[0, 0], [0, 6]], [[4, 6], [0, 2.5], [4, 0]]],
  L: [[[0, 6], [0, 0], [4, 0]]],
  M: [[[0, 0], [0, 6], [2, 3], [4, 6], [4, 0]]],
  N: [[[0, 0], [0, 6], [4, 0], [4, 6]]],
  O: [[[1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6]]],
  P: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]]],
  Q: [[[1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6]], [[2.5, 1.5], [4.2, -0.3]]],
  R: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]], [[2, 3], [4, 0]]],
  S: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 4], [1, 3], [3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]]],
  T: [[[0, 6], [4, 6]], [[2, 6], [2, 0]]],
  U: [[[0, 6], [0, 1], [1, 0], [3, 0], [4, 1], [4, 6]]],
  V: [[[0, 6], [2, 0], [4, 6]]],
  W: [[[0, 6], [1, 0], [2, 3], [3, 0], [4, 6]]],
  X: [[[0, 6], [4, 0]], [[4, 6], [0, 0]]],
  Y: [[[0, 6], [2, 3], [4, 6]], [[2, 3], [2, 0]]],
  Z: [[[0, 6], [4, 6], [0, 0], [4, 0]]],
  '0': [[[1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6]], [[0.5, 1], [3.5, 5]]],
  '1': [[[1, 4.5], [2, 6], [2, 0]], [[1, 0], [3, 0]]],
  '2': [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [0, 0], [4, 0]]],
  '3': [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1.5, 3]], [[3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]]],
  '4': [[[3, 0], [3, 6], [0, 2], [4, 2]]],
  '5': [[[4, 6], [0, 6], [0, 3.5], [3, 3.5], [4, 2.5], [4, 1], [3, 0], [1, 0], [0, 1]]],
  '6': [[[3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2.5], [3, 3.5], [0, 3.5]]],
  '7': [[[0, 6], [4, 6], [1.5, 0]]],
  '8': [[[1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3]]],
  '9': [[[4, 2.5], [1, 2.5], [0, 3.5], [0, 5], [1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0]]],
  '-': [[[0.5, 3], [3.5, 3]]],
  '+': [[[0.5, 3], [3.5, 3]], [[2, 1.5], [2, 4.5]]],
  '.': [[[1.8, 0], [2.2, 0], [2.2, 0.5], [1.8, 0.5], [1.8, 0]]],
  ',': [[[2.2, 0.5], [1.8, -0.7]]],
  ':': [[[1.8, 1], [2.2, 1]], [[1.8, 4], [2.2, 4]]],
  '/': [[[0.5, 0], [3.5, 6]]],
  '(': [[[3, 6], [1.5, 4.5], [1.5, 1.5], [3, 0]]],
  ')': [[[1, 6], [2.5, 4.5], [2.5, 1.5], [1, 0]]],
  '|': [[[2, 0], [2, 6]]],
  '%': [[[0.5, 0], [3.5, 6]], [[0.5, 5], [1.2, 5]], [[2.8, 1], [3.5, 1]]],
  '_': [[[0, 0], [4, 0]]],
  '#': [[[1, 0], [1.5, 6]], [[2.5, 0], [3, 6]], [[0, 2], [4, 2]], [[0, 4], [4, 4]]],
  '&': [[[4, 0], [0.5, 4], [1.5, 6], [3, 6], [3.5, 5], [1, 3], [0, 1.5], [1, 0], [3, 0], [4, 2]]],
  ' ': [],
};

function drawPdfVectorText(
  lines: string[],
  xPt: number,
  yPt: number,
  heightPt: number,
  rawText: string,
  rgb: [number, number, number] = [0, 0, 0],
  align: 'left' | 'center' | 'right' = 'left'
) {
  const clean = rawText
    .replace(/·/g, '.')
    .replace(/[^\x20-\x7e]/g, ' ')
    .toUpperCase();
  const unit = heightPt / 6.0;
  const advance = unit * 5.6;
  const totalW = clean.length * advance - unit * 1.6;
  let cursorX = xPt;
  if (align === 'center') cursorX = xPt - totalW / 2;
  else if (align === 'right') cursorX = xPt - totalW;

  lines.push(
    '1 J 1 j',
    `${fmt(rgb[0])} ${fmt(rgb[1])} ${fmt(rgb[2])} RG`,
    `${fmt(Math.max(0.45, unit * 0.92))} w`,
    '[] 0 d'
  );

  for (let idx = 0; idx < clean.length; idx++) {
    const ch = clean[idx];
    const strokes = STROKE_GLYPHS[ch];
    if (strokes && strokes.length > 0) {
      for (const poly of strokes) {
        if (poly.length < 2) continue;
        lines.push(`${fmt(cursorX + poly[0][0] * unit)} ${fmt(yPt + poly[0][1] * unit)} m`);
        for (let k = 1; k < poly.length; k++) {
          lines.push(`${fmt(cursorX + poly[k][0] * unit)} ${fmt(yPt + poly[k][1] * unit)} l`);
        }
        lines.push('S');
      }
    }
    cursorX += advance;
  }
}

function pdfCirclePath(cx: number, cy: number, r: number): string {
  const kr = r * KAPPA;
  return [
    `${fmt(cx + r)} ${fmt(cy)} m`,
    `${fmt(cx + r)} ${fmt(cy + kr)} ${fmt(cx + kr)} ${fmt(cy + r)} ${fmt(cx)} ${fmt(cy + r)} c`,
    `${fmt(cx - kr)} ${fmt(cy + r)} ${fmt(cx - r)} ${fmt(cy + kr)} ${fmt(cx - r)} ${fmt(cy)} c`,
    `${fmt(cx - r)} ${fmt(cy - kr)} ${fmt(cx - kr)} ${fmt(cy - r)} ${fmt(cx)} ${fmt(cy - r)} c`,
    `${fmt(cx + kr)} ${fmt(cy - r)} ${fmt(cx + r)} ${fmt(cy - kr)} ${fmt(cx + r)} ${fmt(cy)} c`,
    'h',
  ].join('\n');
}

function pdfStadiumPath(
  cx: number,
  cy: number,
  wPt: number,
  hPt: number,
  shape: PcbPad['shape']
): string {
  if (shape === 'rect') {
    return `${fmt(cx - wPt / 2)} ${fmt(cy - hPt / 2)} ${fmt(wPt)} ${fmt(hPt)} re`;
  }
  if (Math.abs(wPt - hPt) < 0.05) {
    return pdfCirclePath(cx, cy, wPt / 2);
  }
  if (wPt > hPt) {
    const r = hPt / 2;
    const kr = r * KAPPA;
    const hs = wPt / 2 - r;
    return [
      `${fmt(cx - hs)} ${fmt(cy + r)} m`,
      `${fmt(cx + hs)} ${fmt(cy + r)} l`,
      `${fmt(cx + hs + kr)} ${fmt(cy + r)} ${fmt(cx + hs + r)} ${fmt(cy + kr)} ${fmt(cx + hs + r)} ${fmt(cy)} c`,
      `${fmt(cx + hs + r)} ${fmt(cy - kr)} ${fmt(cx + hs + kr)} ${fmt(cy - r)} ${fmt(cx + hs)} ${fmt(cy - r)} c`,
      `${fmt(cx - hs)} ${fmt(cy - r)} l`,
      `${fmt(cx - hs - kr)} ${fmt(cy - r)} ${fmt(cx - hs - r)} ${fmt(cy - kr)} ${fmt(cx - hs - r)} ${fmt(cy)} c`,
      `${fmt(cx - hs - r)} ${fmt(cy + kr)} ${fmt(cx - hs - kr)} ${fmt(cy + r)} ${fmt(cx - hs)} ${fmt(cy + r)} c`,
      'h',
    ].join('\n');
  }
  const r = wPt / 2;
  const kr = r * KAPPA;
  const hs = hPt / 2 - r;
  return [
    `${fmt(cx + r)} ${fmt(cy + hs)} m`,
    `${fmt(cx + r)} ${fmt(cy - hs)} l`,
    `${fmt(cx + r)} ${fmt(cy - hs - kr)} ${fmt(cx + kr)} ${fmt(cy - hs - r)} ${fmt(cx)} ${fmt(cy - hs - r)} c`,
    `${fmt(cx - kr)} ${fmt(cy - hs - r)} ${fmt(cx - r)} ${fmt(cy - hs - kr)} ${fmt(cx - r)} ${fmt(cy - hs)} c`,
    `${fmt(cx - r)} ${fmt(cy + hs)} l`,
    `${fmt(cx - r)} ${fmt(cy + hs + kr)} ${fmt(cx - kr)} ${fmt(cy + hs + r)} ${fmt(cx)} ${fmt(cy + hs + r)} c`,
    `${fmt(cx + kr)} ${fmt(cy + hs + r)} ${fmt(cx + r)} ${fmt(cy + hs + kr)} ${fmt(cx + r)} ${fmt(cy + hs)} c`,
    'h',
  ].join('\n');
}

type SlotKind = 'bottom_transfer' | 'top_transfer' | 'silkscreen_guide';

function appendBoardSlotCommands(
  lines: string[],
  design: PcbDesign,
  slot: SlotKind,
  originXMm: number,
  originTopYMm: number,
  boardOnly = false
) {
  const toX = (localXMm: number) => {
    const lx = slot === 'top_transfer' ? design.widthMm - localXMm : localXMm;
    return (originXMm + lx) * PT_PER_MM;
  };
  const toY = (localYMm: number) => (A4_HEIGHT_MM - (originTopYMm + localYMm)) * PT_PER_MM;
  const pageY = (absTopYMm: number) => (A4_HEIGHT_MM - absTopYMm) * PT_PER_MM;

  if (!boardOnly) {
    const titleText =
      slot === 'bottom_transfer'
        ? `BOTTOM COPPER (${design.widthMm}x${design.heightMm}MM) | ESP32 ${design.espWidthMode}MM | PRINT 100% ACTUAL SIZE`
        : slot === 'top_transfer'
        ? `TOP COPPER MIRRORED (${design.widthMm}x${design.heightMm}MM) | AUTO-MIRRORED`
        : `TOP ASSEMBLY & DRILL CIRCLES GUIDE (${design.widthMm}x${design.heightMm}MM) | ESP32 ${design.espWidthMode}MM`;

    drawPdfVectorText(
      lines,
      (originXMm + design.widthMm / 2) * PT_PER_MM,
      pageY(originTopYMm - 17.5),
      5.4,
      titleText,
      [0, 0, 0],
      'center'
    );

    // Horizontal 14.0 cm calibration ruler above board
    const hRulerTopY = originTopYMm - 6.2;
    lines.push('0 0 0 RG', `${fmt(0.32 * PT_PER_MM)} w`, '[] 0 d');
    lines.push(
      `${fmt(originXMm * PT_PER_MM)} ${fmt(pageY(hRulerTopY))} m`,
      `${fmt((originXMm + 140) * PT_PER_MM)} ${fmt(pageY(hRulerTopY))} l`,
      'S'
    );
    for (let halfCm = 0; halfCm <= 28; halfCm++) {
      const mm = halfCm * 5;
      const isCm = halfCm % 2 === 0;
      const tx = (originXMm + mm) * PT_PER_MM;
      const y1 = pageY(hRulerTopY - (isCm ? 2.2 : 1.2));
      const y2 = pageY(hRulerTopY + (isCm ? 1.0 : 0.5));
      lines.push('0 0 0 RG', `${fmt(0.3 * PT_PER_MM)} w`, `${fmt(tx)} ${fmt(y1)} m ${fmt(tx)} ${fmt(y2)} l S`);
      if (isCm && mm % 20 === 0) {
        drawPdfVectorText(lines, tx, pageY(hRulerTopY - 3.3), 4.2, `${mm / 10}CM`, [0, 0, 0], 'center');
      }
    }
    drawPdfVectorText(
      lines,
      (originXMm + 70) * PT_PER_MM,
      pageY(hRulerTopY - 6.8),
      4.6,
      'CHECK 14.0 CM (140.0 MM) WITH RULER',
      [0, 0, 0],
      'center'
    );

    // Vertical calibration ruler to left of board (up to design.heightMm)
    const vRulerX = originXMm - 7.5;
    lines.push('0 0 0 RG', `${fmt(0.32 * PT_PER_MM)} w`);
    lines.push(
      `${fmt(vRulerX * PT_PER_MM)} ${fmt(toY(0))} m`,
      `${fmt(vRulerX * PT_PER_MM)} ${fmt(toY(design.heightMm))} l`,
      'S'
    );
    const maxVHalfCm = Math.floor(design.heightMm / 5);
    for (let halfCm = 0; halfCm <= maxVHalfCm; halfCm++) {
      const mm = halfCm * 5;
      const isCm = halfCm % 2 === 0;
      const ty = toY(mm);
      lines.push(
        '0 0 0 RG',
        `${fmt(0.3 * PT_PER_MM)} w`,
        `${fmt((vRulerX - (isCm ? 2.1 : 1.1)) * PT_PER_MM)} ${fmt(ty)} m`,
        `${fmt((vRulerX + (isCm ? 1.0 : 0.5)) * PT_PER_MM)} ${fmt(ty)} l`,
        'S'
      );
      if (isCm) {
        drawPdfVectorText(lines, (vRulerX - 2.8) * PT_PER_MM, ty - 1.8, 4.2, `${mm / 10}`, [0, 0, 0], 'right');
      }
    }
    const endTy = toY(design.heightMm);
    lines.push(
      '0 0 0 RG',
      `${fmt(0.3 * PT_PER_MM)} w`,
      `${fmt((vRulerX - 1.9) * PT_PER_MM)} ${fmt(endTy)} m`,
      `${fmt((vRulerX + 0.9) * PT_PER_MM)} ${fmt(endTy)} l`,
      'S'
    );
  }

  // Board outline (146.0 x 77.0 mm)
  lines.push(
    slot === 'silkscreen_guide' ? '0 0 0 RG' : '0.28 0.28 0.28 RG',
    `${fmt(0.35 * PT_PER_MM)} w`,
    `${fmt(originXMm * PT_PER_MM)} ${fmt(toY(design.heightMm))} ${fmt(design.widthMm * PT_PER_MM)} ${fmt(design.heightMm * PT_PER_MM)} re S`
  );

  // Enclosure outer bottom wall marker on assembly guide (shows where connectors protrude outside FB80005)
  if (slot === 'silkscreen_guide' && design.heightMm > design.enclosureOuterBottomY) {
    lines.push(
      '0.75 0.45 0.0 RG',
      `${fmt(0.32 * PT_PER_MM)} w`,
      '[4 2] 0 d',
      `${fmt(originXMm * PT_PER_MM)} ${fmt(toY(design.enclosureOuterBottomY))} m`,
      `${fmt((originXMm + design.widthMm) * PT_PER_MM)} ${fmt(toY(design.enclosureOuterBottomY))} l`,
      'S',
      '[] 0 d'
    );
  }

  if (slot === 'silkscreen_guide') {
    // 1. Component boxes + clean non-overlapping labels
    design.components.forEach((comp) => {
      if (!comp.active) return;
      const isHv = comp.kind === 'varistor' || comp.id.includes('snub') || comp.id === 'conn-ac-in' || comp.id === 'conn-contactor-out' || comp.id.startsWith('conn-ac-') || comp.id === 'conn-relay-out';
      lines.push(
        isHv ? '0.62 0.08 0.22 RG' : '0.15 0.2 0.28 RG',
        `${fmt(0.36 * PT_PER_MM)} w`,
        `${fmt((originXMm + comp.x) * PT_PER_MM)} ${fmt(toY(comp.y + comp.height))} ${fmt(comp.width * PT_PER_MM)} ${fmt(comp.height * PT_PER_MM)} re S`
      );

      if (comp.kind === 'esp32') {
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y + 18.0), 4.2, 'ESP32 (USB TOP)', [0, 0, 0], 'center');
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y + 21.2), 3.6, `${design.espWidthMode}MM`, [0.15, 0.2, 0.28], 'center');
      } else if (comp.kind === 'zmpt' || comp.id === 'mod-relay') {
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y + 18.0), 4.0, comp.label, [0, 0, 0], 'center');
        if (comp.subLabel) {
          drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y + 21.2), 3.2, comp.subLabel, [0.15, 0.2, 0.28], 'center');
        }
      } else if (comp.id === 'conn-ds18b20') {
        drawPdfVectorText(lines, toX(comp.x - 1.2), toY(comp.y + 2.8), 3.2, 'DS18B20 SOLDER', [0, 0, 0], 'right');
      } else if (comp.id === 'res-temp-4k7') {
        drawPdfVectorText(lines, toX(comp.x - 1.0), toY(comp.y + 1.9), 3.3, 'R_TEMP 4.7K', [0, 0, 0], 'right');
      } else if (comp.id === 'comp-cap1000') {
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y + 3.0), 3.6, '1000UF', [0, 0, 0], 'center');
      } else if (comp.id === 'comp-cap100n') {
        drawPdfVectorText(lines, toX(comp.x - 1.0), toY(comp.y + 2.5), 3.2, '100NF', [0, 0, 0], 'right');
      } else if (comp.id === 'res-relay-pd') {
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y + 5.2), 3.3, 'R_REL 4.7K', [0, 0, 0], 'center');
      } else if (comp.kind === 'terminal') {
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y - 1.2), 3.0, comp.label, isHv ? [0.62, 0.08, 0.22] : [0, 0, 0], 'center');
      } else if (comp.kind === 'varistor' || isHv) {
        drawPdfVectorText(lines, toX(comp.x + comp.width / 2), toY(comp.y - 1.2), 3.2, comp.label, [0.62, 0.08, 0.22], 'center');
      } else if (comp.id.endsWith('-s')) {
        drawPdfVectorText(lines, toX(comp.x - 0.8), toY(comp.y + 5.6), 3.2, comp.label, [0, 0, 0], 'right');
      } else if (comp.id.endsWith('-g')) {
        drawPdfVectorText(lines, toX(comp.x + comp.width + 0.8), toY(comp.y + 5.6), 3.2, comp.label, [0, 0, 0], 'left');
      }
    });

    // 2. Jumper wire markers with strictly non-overlapping label positions
    design.jumpers.forEach((jmp) => {
      lines.push(
        '0.85 0.12 0.12 RG',
        `${fmt(0.55 * PT_PER_MM)} w`,
        '[3 2] 0 d',
        `${fmt(toX(jmp.x1))} ${fmt(toY(jmp.y1))} m`,
        `${fmt(toX(jmp.x2))} ${fmt(toY(jmp.y2))} l`,
        'S',
        '[] 0 d'
      );
      const isVert = Math.abs(jmp.x1 - jmp.x2) < 1.0;
      const midX = (jmp.x1 + jmp.x2) / 2;
      const midY = (jmp.y1 + jmp.y2) / 2;
      let lblX = midX;
      let lblY = midY - 1.6;
      let lblAlign: 'left' | 'center' | 'right' = 'center';
      if (jmp.id === 'J3V3') {
        lblX = jmp.x1 + (jmp.x2 - jmp.x1) * 0.86;
        lblY = jmp.y1 + (jmp.y2 - jmp.y1) * 0.86 - 1.8;
        lblAlign = 'center';
      } else if (jmp.id === 'J5V') {
        lblX = midX + 1.4;
        lblY = midY;
        lblAlign = 'left';
      } else if (jmp.id === 'J_REL') {
        lblX = midX + 2.5;
        lblY = midY - 1.2;
        lblAlign = 'center';
      } else if (jmp.id === 'J_3V3_Z') {
        lblX = midX - 2.0;
        lblY = midY - 1.6;
        lblAlign = 'right';
      } else if (isVert) {
        lblX = jmp.x1 + 1.3;
        lblY = midY + 1.0;
        lblAlign = 'left';
      }
      drawPdfVectorText(
        lines,
        toX(lblX),
        toY(lblY),
        3.0,
        jmp.id,
        [0.75, 0.08, 0.08],
        lblAlign
      );
    });

    // 3. Crisp concentric Drill Targets (thin 0.13mm rings so even 2.54mm rows stay cleanly hollow)
    const emitDrillTarget = (cx: number, cy: number, outerRMm: number, drillMm: number) => {
      lines.push('1 1 1 rg', pdfCirclePath(cx, cy, outerRMm * PT_PER_MM), 'f');
      lines.push('0 0 0 RG', `${fmt(0.14 * PT_PER_MM)} w`, '[] 0 d', pdfCirclePath(cx, cy, outerRMm * PT_PER_MM), 'S');
      lines.push(`${fmt(0.14 * PT_PER_MM)} w`, pdfCirclePath(cx, cy, (drillMm / 2) * PT_PER_MM), 'S');
      lines.push('0 0 0 rg', pdfCirclePath(cx, cy, 0.09 * PT_PER_MM), 'f');
    };

    design.pads.forEach((pad) => {
      const rMm = Math.min(pad.diameter, pad.height ?? pad.diameter) / 2;
      emitDrillTarget(toX(pad.x), toY(pad.y), Math.max(0.85, rMm), pad.drill);
    });
    design.alignmentMarks.forEach((m) => {
      emitDrillTarget(toX(m.x), toY(m.y), Math.max(2.3, m.drill / 2 + 0.7), m.drill);
    });

    drawPdfVectorText(
      lines,
      (originXMm + design.widthMm / 2) * PT_PER_MM,
      toY(design.heightMm + 6.5),
      4.2,
      `GUIDE: DRILLS + EDGE TERMINALS OUTSIDE y=${design.enclosureOuterBottomY}MM BOX WALL | FB80005 (${design.widthMm}x${design.heightMm}MM)`,
      [0, 0, 0],
      'center'
    );
    return;
  }

  // Copper etching layer (pure solid black toner)
  const targetLayer: CopperLayer = slot === 'bottom_transfer' ? 'bottom' : 'top';

  // Connected GND Copper Pour (anti-noise shielding + even-odd interior holes)
  if (design.pourEnabled && design.groundPours.length > 0) {
    lines.push('0 0 0 rg');
    design.groundPours.forEach((pour) => {
      if (pour.layer !== targetLayer || pour.outerRing.length < 3) return;
      const emitRing = (ring: { x: number; y: number }[]) => {
        if (ring.length < 3) return;
        lines.push(`${fmt(toX(ring[0].x))} ${fmt(toY(ring[0].y))} m`);
        for (let i = 1; i < ring.length; i++) {
          lines.push(`${fmt(toX(ring[i].x))} ${fmt(toY(ring[i].y))} l`);
        }
        lines.push('h');
      };
      emitRing(pour.outerRing);
      pour.holes.forEach(emitRing);
      lines.push('f*');
    });
  }

  lines.push('1 J 1 j', '0 0 0 RG', '[] 0 d');
  design.traces.forEach((trace) => {
    if (trace.layer !== targetLayer || trace.points.length < 2) return;
    lines.push(`${fmt(trace.width * PT_PER_MM)} w`);
    lines.push(`${fmt(toX(trace.points[0].x))} ${fmt(toY(trace.points[0].y))} m`);
    for (let i = 1; i < trace.points.length; i++) {
      lines.push(`${fmt(toX(trace.points[i].x))} ${fmt(toY(trace.points[i].y))} l`);
    }
    lines.push('S');
  });

  // Teardrop anchor fillets
  lines.push('0 0 0 rg');
  collectLayerTeardrops(design, targetLayer).forEach((td) => {
    lines.push(`${fmt(toX(td.points[0].x))} ${fmt(toY(td.points[0].y))} m`);
    for (let i = 1; i < td.points.length; i++) {
      lines.push(`${fmt(toX(td.points[i].x))} ${fmt(toY(td.points[i].y))} l`);
    }
    lines.push('h f');
  });

  // Anti-burr oval/circle/rect pads + 0.58mm white drill center pilot holes
  design.pads.forEach((pad) => {
    if (pad.layers !== 'both' && pad.layers !== targetLayer) return;
    const cx = toX(pad.x);
    const cy = toY(pad.y);
    const wPt = pad.diameter * PT_PER_MM;
    const hPt = (pad.height ?? pad.diameter) * PT_PER_MM;
    lines.push('0 0 0 rg', pdfStadiumPath(cx, cy, wPt, hPt, pad.shape), 'f');
    lines.push('1 1 1 rg', pdfCirclePath(cx, cy, (getPrintablePilotDrillMm(pad) / 2) * PT_PER_MM), 'f');
  });

  // 2 diagonal corner M3 mounting holes
  design.alignmentMarks.forEach((m) => {
    const cx = toX(m.x);
    const cy = toY(m.y);
    lines.push('0 0 0 rg', pdfCirclePath(cx, cy, Math.max(2.3, m.drill / 2 + 0.7) * PT_PER_MM), 'f');
    lines.push('1 1 1 rg', pdfCirclePath(cx, cy, (getPrintableAlignmentDrillMm(m) / 2) * PT_PER_MM), 'f');
  });

  if (!boardOnly) {
    drawPdfVectorText(
      lines,
      (originXMm + design.widthMm / 2) * PT_PER_MM,
      toY(design.heightMm + 6.5),
      4.6,
      slot === 'top_transfer'
        ? `TOP COPPER MIRRORED (TONER DOWN ON TOP) | CUT ${design.widthMm}x${design.heightMm}MM`
        : `BOTTOM COPPER (${design.layerMode === 'single_layer' ? '1-LAYER DIY' : '2-LAYER'}) | CUT ${design.widthMm}x${design.heightMm}MM`,
      [0, 0, 0],
      'center'
    );
  }
}

function appendCutLine(lines: string[], yTopMm: number, label: string) {
  const yPt = (A4_HEIGHT_MM - yTopMm) * PT_PER_MM;
  lines.push(
    '0.4 0.4 0.4 RG',
    '0.7 w',
    '[5 4] 0 d',
    `${fmt(10 * PT_PER_MM)} ${fmt(yPt)} m`,
    `${fmt((A4_WIDTH_MM - 10) * PT_PER_MM)} ${fmt(yPt)} l`,
    'S',
    '[] 0 d'
  );
  drawPdfVectorText(lines, (A4_WIDTH_MM / 2) * PT_PER_MM, yPt + 4.0, 4.5, label, [0.35, 0.35, 0.35], 'center');
}

function appendMinimalCutLine(lines: string[], yTopMm: number) {
  const yPt = (A4_HEIGHT_MM - yTopMm) * PT_PER_MM;
  lines.push(
    '0.55 0.55 0.55 RG',
    '0.5 w',
    '[4 4] 0 d',
    `${fmt(24 * PT_PER_MM)} ${fmt(yPt)} m`,
    `${fmt((A4_WIDTH_MM - 24) * PT_PER_MM)} ${fmt(yPt)} l`,
    'S',
    '[] 0 d'
  );
}

function appendMinimalTopScaleCheck(lines: string[]) {
  const yPt = (A4_HEIGHT_MM - 6.8) * PT_PER_MM;
  const x1 = 55.0 * PT_PER_MM;
  const x2 = 155.0 * PT_PER_MM;
  lines.push(
    '0.25 0.25 0.25 RG',
    `${fmt(0.25 * PT_PER_MM)} w`,
    '[] 0 d',
    `${fmt(x1)} ${fmt(yPt)} m ${fmt(x2)} ${fmt(yPt)} l S`,
    `${fmt(x1)} ${fmt(yPt - 1.1 * PT_PER_MM)} m ${fmt(x1)} ${fmt(yPt + 1.1 * PT_PER_MM)} l S`,
    `${fmt(x2)} ${fmt(yPt - 1.1 * PT_PER_MM)} m ${fmt(x2)} ${fmt(yPt + 1.1 * PT_PER_MM)} l S`
  );
  drawPdfVectorText(
    lines,
    (A4_WIDTH_MM / 2) * PT_PER_MM,
    (A4_HEIGHT_MM - 4.8) * PT_PER_MM,
    3.5,
    '100.0MM CHECK | PRINT 100% ACTUAL SIZE',
    [0.25, 0.25, 0.25],
    'center'
  );
}

function buildMultiPagePdfBytes(pageStreams: string[]): Uint8Array {
  const pageWidthPt = A4_WIDTH_MM * PT_PER_MM;
  const pageHeightPt = A4_HEIGHT_MM * PT_PER_MM;

  const objects: string[] = [];
  const pageIds: number[] = [];

  for (let i = 0; i < pageStreams.length; i++) {
    pageIds.push(3 + i * 2);
  }

  objects.push('<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
  objects.push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);

  for (let i = 0; i < pageStreams.length; i++) {
    const stream = pageStreams[i];
    const pageObjId = 3 + i * 2;
    const contentObjId = pageObjId + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageWidthPt)} ${fmt(pageHeightPt)}] /Resources << >> /Contents ${contentObjId} 0 R >>`
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const bytes = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) {
    bytes[i] = pdf.charCodeAt(i) & 0xff;
  }
  return bytes;
}

export function getMaxBoardCopiesPerA4(design: PcbDesign): number {
  const minOuterMarginMm = 8.0;
  const minCutGapMm = 5.0;
  return Math.max(1, Math.floor((A4_HEIGHT_MM - 2 * minOuterMarginMm + minCutGapMm) / (design.heightMm + minCutGapMm)));
}

export function generatePcbA4PdfBytes(
  design: PcbDesign,
  preset: PcbPdfSheetPreset = 'triple_bottom'
): Uint8Array {
  const originX = (A4_WIDTH_MM - design.widthMm) / 2 + 3.5;
  const topSlotY = 26.0;
  const botSlotY = 176.0;

  const pages: string[] = [];

  if (preset === 'triple_bottom') {
    const copies = getMaxBoardCopiesPerA4(design); // 3 copies for 146.0x89.0mm on 210x297mm A4
    const availAfterCheckMm = A4_HEIGHT_MM - 10.5 - 8.0; // leave >=10.5mm top (for 100mm scale bar) and >=8.0mm bottom
    const gapMm = copies > 1
      ? Math.min(12.0, Math.max(5.0, (availAfterCheckMm - copies * design.heightMm) / (copies - 1)))
      : 0;
    const totalStackMm = copies * design.heightMm + (copies - 1) * gapMm;
    const topStartMm = Math.max(10.5, (A4_HEIGHT_MM - totalStackMm) / 2 + 1.0);
    const centeredX = (A4_WIDTH_MM - design.widthMm) / 2; // 32.0mm left & right margins

    const emitPage = (slot: 'bottom_transfer' | 'top_transfer') => {
      const lines: string[] = [];
      appendMinimalTopScaleCheck(lines);
      for (let i = 0; i < copies; i++) {
        const slotY = topStartMm + i * (design.heightMm + gapMm);
        appendBoardSlotCommands(lines, design, slot, centeredX, slotY, true);
        if (i < copies - 1) {
          appendMinimalCutLine(lines, slotY + design.heightMm + gapMm / 2);
        }
      }
      pages.push(lines.join('\n'));
    };

    emitPage('bottom_transfer');
    if (design.layerMode === 'double_layer') {
      emitPage('top_transfer');
    }
  } else if (preset === 'bottom_plus_guide') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, topSlotY);
    appendCutLine(lines, 148.5, '--- CUT HERE / KHATE BORESH (A4 MIDLINE 148.5MM) ---');
    appendBoardSlotCommands(lines, design, 'silkscreen_guide', originX, botSlotY);
    pages.push(lines.join('\n'));
  } else if (preset === 'double_bottom') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, topSlotY);
    appendCutLine(lines, 148.5, '--- CUT HERE / KHATE BORESH (A4 MIDLINE 148.5MM) ---');
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, botSlotY);
    pages.push(lines.join('\n'));
  } else if (preset === 'single_bottom') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, 95.0);
    pages.push(lines.join('\n'));
  } else if (preset === 'single_guide') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'silkscreen_guide', originX, 95.0);
    pages.push(lines.join('\n'));
  } else {
    const page1: string[] = [];
    appendBoardSlotCommands(page1, design, 'bottom_transfer', originX, topSlotY);
    appendCutLine(page1, 148.5, '--- CUT HERE / KHATE BORESH (A4 MIDLINE 148.5MM) ---');
    appendBoardSlotCommands(page1, design, 'top_transfer', originX, botSlotY);
    pages.push(page1.join('\n'));

    const page2: string[] = [];
    appendBoardSlotCommands(page2, design, 'silkscreen_guide', originX, 95.0);
    pages.push(page2.join('\n'));
  }

  return buildMultiPagePdfBytes(pages);
}
