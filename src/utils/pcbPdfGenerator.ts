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

  // Board outline (150.0 x 90.2 mm)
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

function appendOptimizedHorizontalRuler(
  lines: string[],
  originXMm: number,
  widthMm: number,
  yTopMm: number,
  ticksUp: boolean,
  label: string
) {
  const yPt = (A4_HEIGHT_MM - yTopMm) * PT_PER_MM;
  const xStartPt = originXMm * PT_PER_MM;
  const xEndPt = (originXMm + widthMm) * PT_PER_MM;
  lines.push('0 0 0 RG', `${fmt(0.28 * PT_PER_MM)} w`, '[] 0 d');
  lines.push(`${fmt(xStartPt)} ${fmt(yPt)} m ${fmt(xEndPt)} ${fmt(yPt)} l S`);

  const maxHalfCm = Math.floor(widthMm / 5);
  const dir = ticksUp ? -1 : 1; // yTopMm increases downward
  for (let halfCm = 0; halfCm <= maxHalfCm; halfCm++) {
    const mm = halfCm * 5;
    const isCm = halfCm % 2 === 0;
    const tx = (originXMm + mm) * PT_PER_MM;
    const len = isCm ? 1.8 : 1.0;
    const y1 = (A4_HEIGHT_MM - (yTopMm + dir * len)) * PT_PER_MM;
    const y2 = (A4_HEIGHT_MM - (yTopMm - dir * 0.45)) * PT_PER_MM;
    lines.push('0 0 0 RG', `${fmt((isCm ? 0.28 : 0.2) * PT_PER_MM)} w`, `${fmt(tx)} ${fmt(y1)} m ${fmt(tx)} ${fmt(y2)} l S`);
    if (isCm && (mm % 20 === 0 || mm === Math.floor(widthMm / 10) * 10)) {
      const baselineMm = ticksUp ? yTopMm - 2.4 : yTopMm + 3.8;
      const lblY = (A4_HEIGHT_MM - baselineMm) * PT_PER_MM;
      drawPdfVectorText(lines, tx, lblY, 3.4, `${mm / 10}`, [0, 0, 0], 'center');
    }
  }
  // Exact end-edge tick if widthMm is not a multiple of 5
  if (Math.abs(widthMm - maxHalfCm * 5) > 0.05) {
    const y1 = (A4_HEIGHT_MM - (yTopMm + dir * 2.0)) * PT_PER_MM;
    const y2 = (A4_HEIGHT_MM - (yTopMm - dir * 0.5)) * PT_PER_MM;
    lines.push('0 0 0 RG', `${fmt(0.32 * PT_PER_MM)} w`, `${fmt(xEndPt)} ${fmt(y1)} m ${fmt(xEndPt)} ${fmt(y2)} l S`);
  }
  // Place title strictly on the opposite side of the ruler line from the ticks so it never overlaps ticks or cm numbers
  const titleBaselineMm = ticksUp ? yTopMm + 2.2 : yTopMm - 0.8;
  const titleY = (A4_HEIGHT_MM - titleBaselineMm) * PT_PER_MM;
  drawPdfVectorText(lines, (originXMm + widthMm / 2) * PT_PER_MM, titleY, 3.1, label, [0.15, 0.15, 0.15], 'center');
}

function appendOptimizedVerticalRuler(
  lines: string[],
  xMm: number,
  originTopYMm: number,
  heightMm: number
) {
  const xPt = xMm * PT_PER_MM;
  const yStartPt = (A4_HEIGHT_MM - originTopYMm) * PT_PER_MM;
  const yEndPt = (A4_HEIGHT_MM - (originTopYMm + heightMm)) * PT_PER_MM;
  lines.push('0 0 0 RG', `${fmt(0.28 * PT_PER_MM)} w`, '[] 0 d');
  lines.push(`${fmt(xPt)} ${fmt(yStartPt)} m ${fmt(xPt)} ${fmt(yEndPt)} l S`);

  const maxHalfCm = Math.floor(heightMm / 5);
  for (let halfCm = 0; halfCm <= maxHalfCm; halfCm++) {
    const mm = halfCm * 5;
    const isCm = halfCm % 2 === 0;
    const ty = (A4_HEIGHT_MM - (originTopYMm + mm)) * PT_PER_MM;
    const tickLeft = (xMm - (isCm ? 1.8 : 1.0)) * PT_PER_MM;
    const tickRight = (xMm + (isCm ? 0.5 : 0.25)) * PT_PER_MM;
    lines.push('0 0 0 RG', `${fmt((isCm ? 0.28 : 0.2) * PT_PER_MM)} w`, `${fmt(tickLeft)} ${fmt(ty)} m ${fmt(tickRight)} ${fmt(ty)} l S`);
    if (isCm && (mm % 20 === 0 || mm === 90)) {
      drawPdfVectorText(lines, (xMm - 2.4) * PT_PER_MM, ty - 1.3, 3.4, `${mm / 10}`, [0, 0, 0], 'right');
    }
  }
  // Exact bottom endpoint tick matching board heightMm (e.g. 90.2mm)
  lines.push(
    '0 0 0 RG',
    `${fmt(0.32 * PT_PER_MM)} w`,
    `${fmt((xMm - 2.0) * PT_PER_MM)} ${fmt(yEndPt)} m ${fmt((xMm + 0.7) * PT_PER_MM)} ${fmt(yEndPt)} l S`
  );
  drawPdfVectorText(lines, (xMm - 2.5) * PT_PER_MM, (yStartPt + yEndPt) / 2 - 1.4, 3.1, `${heightMm.toFixed(1)}MM`, [0.2, 0.2, 0.2], 'right');
}

function appendMinimalCutLine(lines: string[], yTopMm: number, boardLeftXMm: number, boardWidthMm: number) {
  const yPt = (A4_HEIGHT_MM - yTopMm) * PT_PER_MM;
  // Full-width subtle dashed guide inside margins, avoiding heavy toner ink near copper
  lines.push(
    '0.45 0.45 0.45 RG',
    '0.45 w',
    '[4 4] 0 d',
    `${fmt(Math.max(8, boardLeftXMm - 18) * PT_PER_MM)} ${fmt(yPt)} m`,
    `${fmt(Math.min(A4_WIDTH_MM - 8, boardLeftXMm + boardWidthMm + 18) * PT_PER_MM)} ${fmt(yPt)} l`,
    'S',
    '[] 0 d'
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

function canFitFourBoardsRotatedOnA4(design: PcbDesign): boolean {
  // Rotate board 90° CCW -> cell width = design.heightMm (84.0), cell height = design.widthMm (138.0)
  const cellW = design.heightMm;
  const cellH = design.widthMm;
  const marginLeft = 8.0;
  const marginTop = 8.0;
  const gapX = 6.0;
  const gapY = 5.0;
  return (
    marginLeft + 2 * cellW + gapX <= A4_WIDTH_MM - 6.0 &&
    marginTop + 2 * cellH + gapY <= A4_HEIGHT_MM - 6.0
  );
}

export function getMaxBoardCopiesPerA4(design: PcbDesign): number {
  if (canFitFourBoardsRotatedOnA4(design)) return 4;
  const minOuterMarginMm = 8.0;
  const minCutGapMm = 5.0;
  return Math.max(1, Math.floor((A4_HEIGHT_MM - 2 * minOuterMarginMm + minCutGapMm) / (design.heightMm + minCutGapMm)));
}

export function generatePcbA4PdfBytes(
  design: PcbDesign,
  preset: PcbPdfSheetPreset = 'triple_bottom'
): Uint8Array {
  // Anchor all presets strictly from top-left corner of A4 so paper edges stay crisp & easy to trim
  const originX = 16.0;
  const topSlotY = 24.0;
  const botSlotY = Math.min(A4_HEIGHT_MM - design.heightMm - 10.0, topSlotY + design.heightMm + 32.0);

  const pages: string[] = [];

  if (preset === 'triple_bottom') {
    if (canFitFourBoardsRotatedOnA4(design)) {
      // 4-up rotated 2x2 grid anchored at top-left (8.0mm, 8.0mm): 84.0x138.0mm per cell
      const cellW = design.heightMm;
      const cellH = design.widthMm;
      const marginLeft = 8.0;
      const marginTop = 8.0;
      const gapX = 6.0;
      const gapY = 5.0;

      const emitFourUpPage = (slot: 'bottom_transfer' | 'top_transfer') => {
        const lines: string[] = [];
        for (let row = 0; row < 2; row++) {
          for (let col = 0; col < 2; col++) {
            const cellLeftMm = marginLeft + col * (cellW + gapX);
            const cellTopMm = marginTop + row * (cellH + gapY);
            // 90° CCW transform mapping (0..widthMm, 0..heightMm) -> (cellLeftMm..+cellW, cellTopMm..+cellH)
            const txPt = (cellLeftMm + A4_HEIGHT_MM) * PT_PER_MM;
            const tyPt = (A4_HEIGHT_MM - cellTopMm - design.widthMm) * PT_PER_MM;
            lines.push(`q 0 1 -1 0 ${fmt(txPt)} ${fmt(tyPt)} cm`);
            appendBoardSlotCommands(lines, design, slot, 0, 0, true);
            lines.push('Q');
          }
        }
        // Subtle dashed cut guides between the 2 columns and 2 rows
        const cutXPt = (marginLeft + cellW + gapX / 2) * PT_PER_MM;
        const cutYPt = (A4_HEIGHT_MM - (marginTop + cellH + gapY / 2)) * PT_PER_MM;
        lines.push(
          '0.45 0.45 0.45 RG',
          '0.45 w',
          '[4 4] 0 d',
          `${fmt(cutXPt)} ${fmt((A4_HEIGHT_MM - (marginTop + 2 * cellH + gapY)) * PT_PER_MM)} m ${fmt(cutXPt)} ${fmt((A4_HEIGHT_MM - marginTop) * PT_PER_MM)} l S`,
          `${fmt(marginLeft * PT_PER_MM)} ${fmt(cutYPt)} m ${fmt((marginLeft + 2 * cellW + gapX) * PT_PER_MM)} ${fmt(cutYPt)} l S`,
          '[] 0 d'
        );
        // Right-margin calibration header (keeps top-left flush for the 4 boards)
        drawPdfVectorText(
          lines,
          (marginLeft + 2 * cellW + gapX + 4.0) * PT_PER_MM,
          (A4_HEIGHT_MM - (marginTop + 12.0)) * PT_PER_MM,
          3.4,
          `4-UP ${design.widthMm.toFixed(0)}x${design.heightMm.toFixed(0)}`,
          [0.2, 0.2, 0.2],
          'left'
        );
        drawPdfVectorText(
          lines,
          (marginLeft + 2 * cellW + gapX + 4.0) * PT_PER_MM,
          (A4_HEIGHT_MM - (marginTop + 17.5)) * PT_PER_MM,
          3.0,
          slot === 'top_transfer' ? 'TOP MIRROR' : 'BOTTOM 100%',
          [0.25, 0.25, 0.25],
          'left'
        );
        pages.push(lines.join('\n'));
      };

      emitFourUpPage('bottom_transfer');
      if (design.layerMode === 'double_layer') {
        emitFourUpPage('top_transfer');
      }
    } else {
      const copies = getMaxBoardCopiesPerA4(design);
      const topSafeMm = 10.0;
      const gapMm = copies > 1 ? 5.0 : 0;
      const totalStackMm = copies * design.heightMm + (copies - 1) * gapMm;
      const boardLeftX = 16.0;
      const vRulerX = boardLeftX - 5.0;

      const emitPage = (slot: 'bottom_transfer' | 'top_transfer') => {
        const lines: string[] = [];
        appendOptimizedHorizontalRuler(
          lines,
          boardLeftX,
          design.widthMm,
          topSafeMm - 2.5,
          true,
          `W: ${design.widthMm.toFixed(1)}MM (${(design.widthMm / 10).toFixed(1)}CM) | 100% ACTUAL SIZE`
        );
        for (let i = 0; i < copies; i++) {
          const slotY = topSafeMm + i * (design.heightMm + gapMm);
          appendBoardSlotCommands(lines, design, slot, boardLeftX, slotY, true);
          appendOptimizedVerticalRuler(lines, vRulerX, slotY, design.heightMm);
          drawPdfVectorText(
            lines,
            (boardLeftX + design.widthMm + 3.0) * PT_PER_MM,
            (A4_HEIGHT_MM - (slotY + design.heightMm / 2)) * PT_PER_MM + 1.8,
            3.6,
            `#${i + 1}`,
            [0.2, 0.2, 0.2],
            'left'
          );
          if (i < copies - 1) {
            appendMinimalCutLine(lines, slotY + design.heightMm + gapMm / 2, boardLeftX, design.widthMm);
          }
        }
        appendOptimizedHorizontalRuler(
          lines,
          boardLeftX,
          design.widthMm,
          topSafeMm + totalStackMm + 2.8,
          false,
          `CHECK BOTTOM: ${design.widthMm.toFixed(1)}MM x ${design.heightMm.toFixed(1)}MM`
        );
        pages.push(lines.join('\n'));
      };

      emitPage('bottom_transfer');
      if (design.layerMode === 'double_layer') {
        emitPage('top_transfer');
      }
    }
  } else if (preset === 'bottom_plus_guide') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, topSlotY);
    appendCutLine(lines, topSlotY + design.heightMm + 18.0, '--- CUT HERE / KHATE BORESH ---');
    appendBoardSlotCommands(lines, design, 'silkscreen_guide', originX, botSlotY);
    pages.push(lines.join('\n'));
  } else if (preset === 'double_bottom') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, topSlotY);
    appendCutLine(lines, topSlotY + design.heightMm + 18.0, '--- CUT HERE / KHATE BORESH ---');
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, botSlotY);
    pages.push(lines.join('\n'));
  } else if (preset === 'single_bottom') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'bottom_transfer', originX, topSlotY);
    pages.push(lines.join('\n'));
  } else if (preset === 'single_guide') {
    const lines: string[] = [];
    appendBoardSlotCommands(lines, design, 'silkscreen_guide', originX, topSlotY);
    pages.push(lines.join('\n'));
  } else {
    const page1: string[] = [];
    appendBoardSlotCommands(page1, design, 'bottom_transfer', originX, topSlotY);
    appendCutLine(page1, topSlotY + design.heightMm + 18.0, '--- CUT HERE / KHATE BORESH ---');
    appendBoardSlotCommands(page1, design, 'top_transfer', originX, botSlotY);
    pages.push(page1.join('\n'));

    const page2: string[] = [];
    appendBoardSlotCommands(page2, design, 'silkscreen_guide', originX, topSlotY);
    pages.push(page2.join('\n'));
  }

  return buildMultiPagePdfBytes(pages);
}
