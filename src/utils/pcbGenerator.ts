import { PhaseMode, VoltageSenseMode } from './wiringModel';
import {
  buildBottomGroundPour,
  type PcbCopperPour,
  type PcbKeepoutZone,
  verifyGroundPourDrc,
} from './pcbPour';

export type { PcbCopperPour, PcbKeepoutZone } from './pcbPour';

export type PcbLayerMode = 'single_layer' | 'double_layer';
export type EspWidthMode = '27.94' | '25.4' | '22.86';
export type CopperLayer = 'bottom' | 'top';

export interface PcbPad {
  id: string;
  x: number; // mm from top-left origin
  y: number; // mm from top-left origin
  diameter: number; // outer copper width (X) in mm
  height?: number; // outer copper height (Y) in mm for oval / rect pads
  drill: number; // hole diameter mm
  net: string;
  shape: 'circle' | 'rect' | 'oval';
  layers: 'both' | CopperLayer;
  label?: string;
}

export interface PcbTrace {
  id: string;
  net: string;
  layer: CopperLayer;
  width: number; // mm
  points: { x: number; y: number }[];
}

export interface PcbJumper {
  id: string;
  net: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
}

export interface PcbComponentFootprint {
  id: string;
  name: string;
  partNumber: string;
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'esp32' | 'zmpt' | 'relay' | 'resistor' | 'cap' | 'terminal' | 'probe_header' | 'varistor' | 'solder_pads';
  label: string;
  subLabel?: string;
  active: boolean;
  isEdgeConnector?: boolean;
  bodyRect?: { x1: number; y1: number; x2: number; y2: number };
  overhang?: { x: number; y: number; width: number; height: number; label: string };
}

export interface PcbAlignmentMark {
  id: string;
  x: number;
  y: number;
  drill: number;
}

export interface PcbDrcReport {
  passed: boolean;
  shortCircuits: string[];
  disconnectedNets: string[];
  minClearanceMm: number;
}

export interface PcbHeightZone {
  id: string;
  y: number;
  height: number;
  clearanceMm: number;
  label: string;
}

export interface PcbDesign {
  layerMode: PcbLayerMode;
  espWidthMode: EspWidthMode;
  phaseMode: PhaseMode;
  voltageSenseMode: VoltageSenseMode;
  widthMm: number;
  heightMm: number;
  enclosureOuterBottomY: number;
  areaCm2: number;
  pads: PcbPad[];
  traces: PcbTrace[];
  jumpers: PcbJumper[];
  components: PcbComponentFootprint[];
  alignmentMarks: PcbAlignmentMark[];
  heightZones: PcbHeightZone[];
  keepoutAntennaRect: { x: number; y: number; width: number; height: number };
  hvIsolationLineY: number;
  hvIsolationLineX: number;
  pourEnabled: boolean;
  pourClearanceMm: number;
  pourThermalRelief: boolean;
  pourFillPercent: number;
  groundPours: PcbCopperPour[];
  pourKeepouts: PcbKeepoutZone[];
  activeNets: string[];
  drc: PcbDrcReport;
  notes: string[];
}

export interface TeardropPolygon {
  points: { x: number; y: number }[];
}

// Helper: distance from point C to segment AB
function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Helper: exact segment-to-segment minimum distance in 2D
function distSegmentToSegment(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number }
): number {
  const ccw = (p1: { x: number; y: number }, p2: { x: number; y: number }, p3: { x: number; y: number }) =>
    (p3.y - p1.y) * (p2.x - p1.x) - (p2.y - p1.y) * (p3.x - p1.x);

  const d1 = ccw(b1, b2, a1);
  const d2 = ccw(b1, b2, a2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }

  return Math.min(
    distPointToSegment(a1.x, a1.y, b1.x, b1.y, b2.x, b2.y),
    distPointToSegment(a2.x, a2.y, b1.x, b1.y, b2.x, b2.y),
    distPointToSegment(b1.x, b1.y, a1.x, a1.y, a2.x, a2.y),
    distPointToSegment(b2.x, b2.y, a1.x, a1.y, a2.x, a2.y)
  );
}

/**
 * Exact spine & radius representation of any circle / oval / rect pad for true 2D DRC clearance.
 */
function getPadCapsule(pad: PcbPad): {
  a: { x: number; y: number };
  b: { x: number; y: number };
  radius: number;
} {
  const w = pad.diameter;
  const h = pad.height ?? pad.diameter;
  if (pad.shape === 'rect') {
    // Conservative bounding capsule/box check: represent rect using its minor axis radius & spine
    if (w >= h) {
      const r = h / 2;
      const halfSpan = Math.max(0, w / 2 - r);
      return { a: { x: pad.x - halfSpan, y: pad.y }, b: { x: pad.x + halfSpan, y: pad.y }, radius: r };
    }
    const r = w / 2;
    const halfSpan = Math.max(0, h / 2 - r);
    return { a: { x: pad.x, y: pad.y - halfSpan }, b: { x: pad.x, y: pad.y + halfSpan }, radius: r };
  }
  if (w >= h) {
    const r = h / 2;
    const halfSpan = Math.max(0, w / 2 - r);
    return { a: { x: pad.x - halfSpan, y: pad.y }, b: { x: pad.x + halfSpan, y: pad.y }, radius: r };
  }
  const r = w / 2;
  const halfSpan = Math.max(0, h / 2 - r);
  return { a: { x: pad.x, y: pad.y - halfSpan }, b: { x: pad.x, y: pad.y + halfSpan }, radius: r };
}

function distSegmentToPad(
  s1: { x: number; y: number },
  s2: { x: number; y: number },
  traceWidth: number,
  pad: PcbPad
): number {
  const cap = getPadCapsule(pad);
  const d = distSegmentToSegment(s1, s2, cap.a, cap.b);
  return d - (cap.radius + traceWidth / 2);
}

function distPadToPad(pA: PcbPad, pB: PcbPad): number {
  const cA = getPadCapsule(pA);
  const cB = getPadCapsule(pB);
  return distSegmentToSegment(cA.a, cA.b, cB.a, cB.b) - (cA.radius + cB.radius);
}

/**
 * Generates smooth tapered teardrop / copper anchor polygons wherever a copper trace
 * enters or exits a pad so hand-drilling burrs cannot sever the trace-to-pad junction.
 */
export function buildTeardropFillet(
  pad: PcbPad,
  targetPt: { x: number; y: number },
  traceWidth: number
): TeardropPolygon | null {
  const dx = targetPt.x - pad.x;
  const dy = targetPt.y - pad.y;
  const len = Math.hypot(dx, dy);
  const padMinor = Math.min(pad.diameter, pad.height ?? pad.diameter);
  if (len < 1.2 || padMinor <= traceWidth + 0.2) return null;

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const neckLen = Math.min(len * 0.65, Math.max(1.35, padMinor * 0.85));
  const halfPad = Math.max(traceWidth / 2 + 0.12, padMinor * 0.44);
  const halfTrace = traceWidth / 2;

  const baseCenter = { x: pad.x + ux * 0.15, y: pad.y + uy * 0.15 };
  const tipCenter = { x: pad.x + ux * neckLen, y: pad.y + uy * neckLen };

  return {
    points: [
      { x: Number((baseCenter.x + nx * halfPad).toFixed(3)), y: Number((baseCenter.y + ny * halfPad).toFixed(3)) },
      { x: Number((tipCenter.x + nx * halfTrace).toFixed(3)), y: Number((tipCenter.y + ny * halfTrace).toFixed(3)) },
      { x: Number((tipCenter.x - nx * halfTrace).toFixed(3)), y: Number((tipCenter.y - ny * halfTrace).toFixed(3)) },
      { x: Number((baseCenter.x - nx * halfPad).toFixed(3)), y: Number((baseCenter.y - ny * halfPad).toFixed(3)) },
    ],
  };
}

export function collectLayerTeardrops(design: PcbDesign, layer: CopperLayer): TeardropPolygon[] {
  const out: TeardropPolygon[] = [];
  for (const trace of design.traces) {
    if (trace.layer !== layer || trace.points.length < 2) continue;
    for (const pad of design.pads) {
      if (pad.net !== trace.net) continue;
      if (pad.layers !== 'both' && pad.layers !== layer) continue;
      for (let i = 0; i < trace.points.length; i++) {
        const pt = trace.points[i];
        if (Math.hypot(pt.x - pad.x, pt.y - pad.y) <= 0.25) {
          if (i + 1 < trace.points.length) {
            const td = buildTeardropFillet(pad, trace.points[i + 1], trace.width);
            if (td) out.push(td);
          }
          if (i - 1 >= 0) {
            const td = buildTeardropFillet(pad, trace.points[i - 1], trace.width);
            if (td) out.push(td);
          }
        }
      }
    }
  }
  return out;
}

export function runPcbDrc(design: Omit<PcbDesign, 'drc'>): PcbDrcReport {
  const shortCircuits: string[] = [];
  const disconnectedNets: string[] = [];
  let minClearanceMm = 99;

  // 1) Check trace-to-trace clearance & intersections between DIFFERENT nets on same layer
  for (let i = 0; i < design.traces.length; i++) {
    const tA = design.traces[i];
    for (let j = i + 1; j < design.traces.length; j++) {
      const tB = design.traces[j];
      if (tA.layer !== tB.layer || tA.net === tB.net) continue;
      for (let sa = 0; sa < tA.points.length - 1; sa++) {
        for (let sb = 0; sb < tB.points.length - 1; sb++) {
          const dist = distSegmentToSegment(
            tA.points[sa],
            tA.points[sa + 1],
            tB.points[sb],
            tB.points[sb + 1]
          );
          const clearance = dist - (tA.width + tB.width) / 2;
          if (clearance < minClearanceMm) minClearanceMm = clearance;
          if (clearance < 0.5) {
            shortCircuits.push(
              `برخورد یا نزدیکی مسیر ${tA.net} (${tA.id}) و ${tB.net} (${tB.id}) روی لایه ${tA.layer} (فاصله ${clearance.toFixed(2)}mm)`
            );
          }
        }
      }
    }
  }

  // 2) Check trace-to-pad clearance for ALL non-matching pads (including NC pins!) using exact oval/rect bounds
  for (const trace of design.traces) {
    for (const pad of design.pads) {
      if (pad.net === trace.net) continue;
      if (pad.layers !== 'both' && pad.layers !== trace.layer) continue;
      for (let s = 0; s < trace.points.length - 1; s++) {
        const clearance = distSegmentToPad(
          trace.points[s],
          trace.points[s + 1],
          trace.width,
          pad
        );
        if (clearance < minClearanceMm) minClearanceMm = clearance;
        if (clearance < 0.48) {
          shortCircuits.push(
            `نزدیکی یا برخورد مسیر ${trace.net} (${trace.id}) با پد ${pad.id} (${pad.net}) روی لایه ${trace.layer} — فاصله ${clearance.toFixed(2)}mm`
          );
        }
      }
    }
  }

  // 2b) Check pad-to-pad clearance for different nets or NC pads (catches oversized pads crowding neighbors)
  for (let i = 0; i < design.pads.length; i++) {
    const pA = design.pads[i];
    for (let j = i + 1; j < design.pads.length; j++) {
      const pB = design.pads[j];
      if (pA.net === pB.net && pA.net !== 'NC') continue;
      if (pA.layers !== 'both' && pB.layers !== 'both' && pA.layers !== pB.layers) continue;
      const clearance = distPadToPad(pA, pB);
      if (clearance < minClearanceMm) minClearanceMm = clearance;
      if (clearance < 0.48) {
        shortCircuits.push(
          `نزدیکی خطرناک پد ${pA.id} (${pA.net}) و پد ${pB.id} (${pB.net}) — فاصله ${clearance.toFixed(2)}mm`
        );
      }
    }
  }

  // 3) Verify netlist topological connectivity for every required net
  for (const net of design.activeNets) {
    const netPads = design.pads.filter((p) => p.net === net);
    if (netPads.length < 2) continue;

    const nodes: { x: number; y: number; layer: CopperLayer | 'via' }[] = [];
    const addNode = (x: number, y: number, layer: CopperLayer | 'via') => {
      const existing = nodes.findIndex(
        (n) => Math.hypot(n.x - x, n.y - y) < 0.35 && (n.layer === layer || n.layer === 'via' || layer === 'via')
      );
      if (existing !== -1) {
        if (layer === 'via') nodes[existing].layer = 'via';
        return existing;
      }
      nodes.push({ x, y, layer });
      return nodes.length - 1;
    };

    const padIndices = netPads.map((p) => addNode(p.x, p.y, p.layers === 'both' ? 'via' : p.layers));
    const edges: [number, number][] = [];

    for (const t of design.traces) {
      if (t.net !== net) continue;
      for (let k = 0; k < t.points.length - 1; k++) {
        const u = addNode(t.points[k].x, t.points[k].y, t.layer);
        const v = addNode(t.points[k + 1].x, t.points[k + 1].y, t.layer);
        edges.push([u, v]);
      }
    }

    for (const j of design.jumpers) {
      if (j.net !== net) continue;
      const u = addNode(j.x1, j.y1, 'via');
      const v = addNode(j.x2, j.y2, 'via');
      edges.push([u, v]);
    }

    for (const t of design.traces) {
      if (t.net !== net) continue;
      for (let nIdx = 0; nIdx < nodes.length; nIdx++) {
        const nd = nodes[nIdx];
        if (nd.layer !== 'via' && nd.layer !== t.layer) continue;
        for (let k = 0; k < t.points.length - 1; k++) {
          const d = distPointToSegment(nd.x, nd.y, t.points[k].x, t.points[k].y, t.points[k + 1].x, t.points[k + 1].y);
          if (d < 0.4) {
            const u = addNode(t.points[k].x, t.points[k].y, t.layer);
            edges.push([nIdx, u]);
          }
        }
      }
    }

    const adj = new Map<number, number[]>();
    for (const [a, b] of edges) {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a)!.push(b);
      adj.get(b)!.push(a);
    }
    const visited = new Set<number>();
    const queue = [padIndices[0]];
    visited.add(padIndices[0]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nxt of adj.get(cur) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    const missing = padIndices.filter((pi) => !visited.has(pi));
    if (missing.length > 0) {
      disconnectedNets.push(`مسیر ${net} دارای ${missing.length} پد قطع‌شده است.`);
    }
  }

  // 4) Enforce strict HV (220VAC: Snubber + ZMPT AC L/N + Contactor + Relay NO/COM/NC) isolation >= 4.5mm from all LV copper & >= 1.65mm between HV nets
  const isHvNet = (net: string) =>
    net.startsWith('SNUB_') ||
    net.startsWith('AC_') ||
    /^ZMPT\d+_[LN]$/.test(net) ||
    net === 'REL_NO' ||
    net === 'REL_COM' ||
    net === 'REL_NC';
  for (const padA of design.pads) {
    if (!isHvNet(padA.net)) continue;
    for (const padB of design.pads) {
      if (padA.net === padB.net || padB.net === 'NC') continue;
      const d = distPadToPad(padA, padB);
      const reqGap = isHvNet(padB.net) ? 1.65 : 4.5;
      if (d < reqGap) {
        shortCircuits.push(
          `حریم ایمنی 220V نقض شد: ${padA.id} (${padA.net}) تا ${padB.id} (${padB.net}) = ${d.toFixed(2)}mm`
        );
      }
    }
    for (const tr of design.traces) {
      if (tr.net === padA.net) continue;
      const reqGap = isHvNet(tr.net) ? 1.65 : 4.5;
      for (let s = 0; s < tr.points.length - 1; s++) {
        const d = distSegmentToPad(tr.points[s], tr.points[s + 1], tr.width, padA);
        if (d < reqGap) {
          shortCircuits.push(
            `نزدیکی مسیر ${tr.id} (${tr.net}) به بخش 220V ${padA.id}: ${d.toFixed(2)}mm`
          );
        }
      }
    }
  }

  for (const trHv of design.traces) {
    if (!isHvNet(trHv.net)) continue;
    for (const padLv of design.pads) {
      if (isHvNet(padLv.net) || padLv.net === 'NC') continue;
      for (let s = 0; s < trHv.points.length - 1; s++) {
        const d = distSegmentToPad(trHv.points[s], trHv.points[s + 1], trHv.width, padLv);
        if (d < 4.5) {
          shortCircuits.push(
            `نزدیکی مسیر HV ${trHv.id} (${trHv.net}) به پد LV ${padLv.id} (${padLv.net}): ${d.toFixed(2)}mm`
          );
        }
      }
    }
    for (const trOther of design.traces) {
      if (trOther.net === trHv.net) continue;
      const reqGap = isHvNet(trOther.net) ? 1.65 : 4.5;
      for (let sa = 0; sa < trHv.points.length - 1; sa++) {
        for (let sb = 0; sb < trOther.points.length - 1; sb++) {
          const d =
            distSegmentToSegment(
              trHv.points[sa],
              trHv.points[sa + 1],
              trOther.points[sb],
              trOther.points[sb + 1]
            ) -
            (trHv.width + trOther.width) / 2;
          if (d < reqGap) {
            shortCircuits.push(
              `حریم عایق مسیر HV ${trHv.id} (${trHv.net}) تا ${trOther.id} (${trOther.net}): ${d.toFixed(2)}mm`
            );
          }
        }
      }
    }
  }

  // 5) Enforce Home-Etched Non-PTH Soldering Rule:
  const topTraces = design.traces.filter((t) => t.layer === 'top');
  const viaPads = design.pads.filter((p) => p.label === 'VIA');
  const nonViaPads = design.pads.filter((p) => p.label !== 'VIA');

  const isPointAtViaOrTopJunction = (pt: { x: number; y: number }, net: string, traceId: string) => {
    const onVia = viaPads.some((v) => v.net === net && Math.hypot(v.x - pt.x, v.y - pt.y) <= 0.35);
    if (onVia) return true;
    return topTraces.some(
      (other) =>
        other.id !== traceId &&
        other.net === net &&
        other.points.some((_, idx) => {
          if (idx >= other.points.length - 1) return false;
          return (
            distPointToSegment(
              pt.x,
              pt.y,
              other.points[idx].x,
              other.points[idx].y,
              other.points[idx + 1].x,
              other.points[idx + 1].y
            ) <= 0.25
          );
        })
    );
  };

  for (const trTop of topTraces) {
    if (trTop.points.length < 2) continue;
    const startPt = trTop.points[0];
    const endPt = trTop.points[trTop.points.length - 1];
    if (!isPointAtViaOrTopJunction(startPt, trTop.net, trTop.id)) {
      shortCircuits.push(
        `قانون لحیم‌کاری زیر برد نقض شد: سرِ ابتدای مسیر رویه ${trTop.id} (${trTop.net}) به پایه قطعه وصل شده و باید به VIA باز ختم شود.`
      );
    }
    if (!isPointAtViaOrTopJunction(endPt, trTop.net, trTop.id)) {
      shortCircuits.push(
        `قانون لحیم‌کاری زیر برد نقض شد: سرِ انتهای مسیر رویه ${trTop.id} (${trTop.net}) به پایه قطعه وصل شده و باید به VIA باز ختم شود.`
      );
    }
    for (const pad of nonViaPads) {
      for (let s = 0; s < trTop.points.length - 1; s++) {
        const d = distSegmentToPad(trTop.points[s], trTop.points[s + 1], trTop.width, pad);
        if (d < 0.25) {
          shortCircuits.push(
            `مسیر رویه ${trTop.id} (${trTop.net}) روی پد قطعه ${pad.id} افتاده است (پد قطعات فقط از زیر لحیم می‌شوند).`
          );
        }
      }
    }
  }

  // 6) Verify Ground Copper Pour isolation clearance, HV creepage (>= 4.5mm), & Wi-Fi antenna keepout
  if (design.pourEnabled && design.groundPours.length > 0) {
    const pourCheck = verifyGroundPourDrc(design, design.groundPours, design.pourClearanceMm);
    if (pourCheck.violations.length > 0) {
      shortCircuits.push(...pourCheck.violations.slice(0, 6));
    }
    if (pourCheck.minPourClearanceMm < minClearanceMm) {
      minClearanceMm = pourCheck.minPourClearanceMm;
    }
  }

  return {
    passed: shortCircuits.length === 0 && disconnectedNets.length === 0,
    shortCircuits,
    disconnectedNets,
    minClearanceMm: Number(Math.max(0, minClearanceMm).toFixed(2)),
  };
}

export function generatePcbDesign(options: {
  layerMode: PcbLayerMode;
  espWidthMode?: EspWidthMode;
  phaseMode?: PhaseMode;
  voltageSenseMode?: VoltageSenseMode;
  groundPour?: boolean;
  pourClearanceMm?: number;
  pourThermalRelief?: boolean;
}): PcbDesign {
  const layerMode = options.layerMode;
  // Measured directly on user's 38-Pin ESP32 CP2102 DevKit photo & etched PCB comparison:
  // Center-to-center distance between left & right 19-pin rows is exactly 25.40mm (1.00 inch / 10 pitches).
  const espWidthMode = options.espWidthMode ?? '25.4';
  const phaseMode = options.phaseMode ?? '3phase';
  const voltageSenseMode = options.voltageSenseMode ?? '5v_divider';
  const pourEnabled = options.groundPour ?? true;
  const pourClearanceMm = options.pourClearanceMm ?? 1.15;
  const pourThermalRelief = options.pourThermalRelief ?? false;
  const espRowSpacing =
    espWidthMode === '27.94' ? 27.94 : espWidthMode === '25.4' ? 25.4 : 22.86;
  const activePhases = phaseMode === '1phase' ? 1 : phaseMode === '2phase' ? 2 : 3;
  // Universal single-model board: copper pads & traces for all 3 ZMPT channels are ALWAYS fabricated so a 1-phase unit simply mounts ZMPT #1 on the same universal board.
  const isDivider = voltageSenseMode === '5v_divider';
  const isDouble = layerMode === 'double_layer';

  // Larger-than-box PCB for Fadak FB80005 (157 × 87 × 58 mm):
  // - 146.0 × 90.2 mm universal 3-phase-ready board fits raw 150×100mm copper sheets AND 3 copies per A4 PDF
  // - Enclosure bottom outer wall sits at y = 82.0 mm -> PCB protrudes +8.2 mm outside box (y = 82.0..90.2mm)
  // - ALL tall modules (ESP32, ZMPT101B x3, Relay JQC3F, 1000uF, C_SNUB, RV1) sit centered inside the 5cm (y = 15..65mm) tall dome
  // - Direct pin-header mounting under ZMPT101B & Relay (green screw terminals desoldered -> zero external bridge wires!)
  // - ONLY 3 simplified screw terminals along the protruding apron (termY = 83.8mm): 5V IN (2P), AC IN (4P: L1*/N*/L2/L3), CONTACTOR (2P: A1/A2)
  // - Internal copper handles AC L1*->REL_COM, N*->ZMPT1..3+SNUB+A2, and REL_NO->SNUB->A1 with zero crossovers
  const widthMm = 146.0;
  const heightMm = 90.2;
  const enclosureOuterBottomY = 82.0;

  const pads: PcbPad[] = [];
  const traces: PcbTrace[] = [];
  const jumpers: PcbJumper[] = [];
  const components: PcbComponentFootprint[] = [];

  const viaOuterDiam = 3.4;

  // ================= 1. ESP32-WROOM-32 CP2102 (CENTERED INSIDE 5CM TALL DOME y=15..65mm) =================
  const espLeftX = 6.0;
  const espRightX = Number((espLeftX + espRowSpacing).toFixed(2));
  const espPin1Y = 15.0; // pin 1 at y=15.0mm, pin 19 at y=60.72mm -> body & antenna strictly inside 5cm center dome

  const leftLabels = [
    'CLK', 'SD0', 'SD1', 'G15', 'G2', 'G0', 'G4', 'G16', 'G17', 'G5',
    'G18', 'G19', 'GND', 'G21', 'RXD', 'TXD', 'G22', 'G23', 'GND',
  ];
  const rightLabels = [
    'V5', 'CMD', 'SD3', 'SD2', 'G13', 'GND', 'G12', 'G14', 'G27', 'G26',
    'G25', 'G33', 'G32', 'G35', 'G34', 'SN', 'SP', 'EN', '3V3',
  ];

  const pinY = (pin1Based: number) => Number((espPin1Y + (pin1Based - 1) * 2.54).toFixed(2));

  components.push({
    id: 'comp-esp32',
    name: 'ESP32 DevKit CP2102 (38-Pin)',
    partNumber: `Row ${espWidthMode}mm × 45.72mm (Center 5cm Tall Dome)`,
    x: espLeftX - 1.5,
    y: 12.5,
    width: espRowSpacing + 3.0,
    height: 51.5,
    kind: 'esp32',
    label: 'ESP32 (CENTER 5CM)',
    subLabel: `${espWidthMode}mm Pitch`,
    active: true,
    isEdgeConnector: false,
  });

  leftLabels.forEach((lbl, idx) => {
    const pNum = idx + 1;
    const net =
      lbl === 'G4'
        ? 'DS18B20_DATA'
        : lbl === 'G23'
        ? 'RELAY_IN'
        : lbl === 'GND'
        ? 'GND'
        : 'NC';
    const isActivePin = net !== 'NC';
    pads.push({
      id: `esp-L-${pNum}-${lbl}`,
      x: espLeftX,
      y: pinY(pNum),
      diameter: isActivePin ? 2.75 : 2.05,
      height: isActivePin ? 1.56 : 1.54,
      drill: 0.95,
      net,
      shape: pNum === 1 ? 'rect' : 'oval',
      layers: 'both',
      label: lbl,
    });
  });

  rightLabels.forEach((lbl, idx) => {
    const pNum = idx + 1;
    let net = 'NC';
    if (lbl === 'V5') net = '5V';
    else if (lbl === '3V3') net = '3V3';
    else if (lbl === 'GND') net = 'GND';
    else if (lbl === 'G34') net = 'ADC_L1';
    else if (lbl === 'G35') net = 'ADC_L2';
    else if (lbl === 'G32') net = 'ADC_L3';
    const isActivePin = net !== 'NC';
    pads.push({
      id: `esp-R-${pNum}-${lbl}`,
      x: espRightX,
      y: pinY(pNum),
      diameter: isActivePin ? 2.75 : 2.05,
      height: isActivePin ? 1.56 : 1.54,
      drill: 0.95,
      net,
      shape: pNum === 1 ? 'rect' : 'oval',
      layers: 'both',
      label: lbl,
    });
  });

  const keepoutAntennaRect = {
    x: espLeftX + 2.5,
    y: 55.5,
    width: espRowSpacing - 5.0,
    height: 8.5,
  };

  // ================= 2. TOP-RIGHT LOW-VOLTAGE BAY (DS18B20 DIRECT SOLDER PADS - NO CONNECTOR + R_TEMP 4.7k) =================
  const dsDataX = 126.5;
  const dsGndX = 129.5;
  const ds3v3X = 132.5;
  const dsY = 4.5;
  components.push({
    id: 'conn-ds18b20',
    name: 'پد لحیم مستقیم سیم‌های سنسور دمای DS18B20 (بدون کانکتور)',
    partNumber: '3× Direct Wire Solder Pads · 3.0mm Pitch',
    x: 124.7,
    y: 2.4,
    width: 9.6,
    height: 4.2,
    kind: 'solder_pads',
    label: 'DS18B20 (SOLDER)',
    subLabel: 'NO CONN · SOLDER WIRES',
    active: true,
    isEdgeConnector: false,
  });
  pads.push(
    { id: 'ds-data', x: dsDataX, y: dsY, diameter: 2.1, height: 2.1, drill: 1.05, net: 'DS18B20_DATA', shape: 'circle', layers: 'both', label: 'DATA' },
    { id: 'ds-gnd', x: dsGndX, y: dsY, diameter: 2.1, height: 2.1, drill: 1.05, net: 'GND', shape: 'circle', layers: 'both', label: 'GND' },
    { id: 'ds-3v3', x: ds3v3X, y: dsY, diameter: 2.1, height: 2.1, drill: 1.05, net: '3V3', shape: 'circle', layers: 'both', label: '3V3' }
  );

  // R_TEMP 4.7kΩ horizontal Pull-Up directly below DS18B20 solder pads (7.62mm pitch)
  const rTempDataX = 126.5;
  const rTemp3v3X = 134.12;
  const rTempY = 9.5;
  components.push({
    id: 'res-temp-4k7',
    name: 'مقاومت 4.7kΩ Pull-Up دما (بالای اسنابر)',
    partNumber: '1/4W Axial · 7.62mm',
    x: rTempDataX - 1.2,
    y: rTempY - 1.4,
    width: 10.02,
    height: 2.8,
    kind: 'resistor',
    label: 'R_TEMP 4.7k',
    active: true,
    bodyRect: { x1: rTempDataX, y1: rTempY, x2: rTemp3v3X, y2: rTempY },
  });
  pads.push(
    { id: 'rtemp-p2', x: rTempDataX, y: rTempY, diameter: 2.25, height: 2.05, drill: 0.9, net: 'DS18B20_DATA', shape: 'circle', layers: 'both' },
    { id: 'rtemp-p1', x: rTemp3v3X, y: rTempY, diameter: 2.25, height: 2.05, drill: 0.9, net: '3V3', shape: 'circle', layers: 'both' }
  );

  // ================= 3. UNIVERSAL 3-PHASE ZMPT101B x3 & RELAY PIN HEADERS + 3 SIMPLIFIED BOTTOM TERMINALS =================
  const zmptSpecs = [
    { idx: 1, xLeft: 39.5, phase: 'L1 / N', acLNet: 'AC_L1', adcNet: 'ADC_L1', requiredInCurrentPhase: true },
    { idx: 2, xLeft: 61.3, phase: 'L2 / N', acLNet: 'AC_L2', adcNet: 'ADC_L2', requiredInCurrentPhase: activePhases >= 2 },
    { idx: 3, xLeft: 83.1, phase: 'L3 / N', acLNet: 'AC_L3', adcNet: 'ADC_L3', requiredInCurrentPhase: activePhases >= 3 },
  ];
  const zmptYTop = 21.2;
  const zmptHdrY = 24.2; // Top 4P LV header inside 5cm center dome
  const zmptAcPinY = 68.4; // Direct 2P HV pin-header pads inside bottom of ZMPT module (no external wire bridges!)
  const relayAcPinY = 65.6; // Direct 3P HV pin-header pads inside bottom of Relay module (NO, COM, NC)
  const termY = 83.8; // Center of the 3 bottom screw-terminal connectors on protruding apron (outside y = 82.0mm box wall)

  const zmptCoords = zmptSpecs.map((z) => {
    const xVcc = Number((z.xLeft + 5.94).toFixed(2));
    const xOut = Number((z.xLeft + 8.48).toFixed(2));
    const xGnd1 = Number((z.xLeft + 11.02).toFixed(2));
    const xGnd2 = Number((z.xLeft + 13.56).toFixed(2));
    const acLX = Number((z.xLeft + 7.21).toFixed(2));
    const acNX = Number((z.xLeft + 12.29).toFixed(2));

    components.push({
      id: `mod-zmpt-${z.idx}`,
      name: `ZMPT101B #${z.idx} (${z.phase}) — نصب مستقیم با پین‌هدر روی برد یونیورسال`,
      partNumber: 'Top 4P LV + Bottom 2P AC Pin-Header · Center 5cm Dome',
      x: z.xLeft,
      y: zmptYTop,
      width: 19.5,
      height: 49.5,
      kind: 'zmpt',
      label: `ZMPT #${z.idx}`,
      subLabel: z.requiredInCurrentPhase ? z.phase : `${z.phase} (OPT 1P)`,
      active: true,
      isEdgeConnector: false,
    });

    const vccNet = isDivider ? '5V' : '3V3';
    const outNet = isDivider ? `ZMPT${z.idx}_OUT` : z.adcNet;
    const gndNet = 'GND';

    // Top 4P LV header pads + direct bottom 2P AC pin-header pads (5.08mm pitch inside module footprint)
    pads.push(
      { id: `z${z.idx}-vcc`, x: xVcc, y: zmptHdrY, diameter: 1.52, height: 2.85, drill: 0.95, net: vccNet, shape: 'rect', layers: 'both', label: 'VCC' },
      { id: `z${z.idx}-out`, x: xOut, y: zmptHdrY, diameter: 1.52, height: 2.85, drill: 0.95, net: outNet, shape: 'oval', layers: 'both', label: 'OUT' },
      { id: `z${z.idx}-gnd1`, x: xGnd1, y: zmptHdrY, diameter: 1.52, height: 2.85, drill: 0.95, net: gndNet, shape: 'oval', layers: 'both', label: 'GND' },
      { id: `z${z.idx}-gnd2`, x: xGnd2, y: zmptHdrY, diameter: 1.52, height: 2.85, drill: 0.95, net: gndNet, shape: 'oval', layers: 'both', label: 'GND' },
      { id: `z${z.idx}-ac-l`, x: acLX, y: zmptAcPinY, diameter: 3.1, height: 3.4, drill: 1.25, net: z.acLNet, shape: 'rect', layers: 'both', label: 'L' },
      { id: `z${z.idx}-ac-n`, x: acNX, y: zmptAcPinY, diameter: 3.1, height: 3.4, drill: 1.25, net: 'AC_N', shape: 'oval', layers: 'both', label: 'N' }
    );

    return { ...z, active: true, xVcc, xOut, xGnd1, xGnd2, acLX, acNX };
  });

  // 3B. Relay JQC3F-05VDC-C (Direct 3P Top LV + Direct 3P Bottom HV Pin-Headers inside 5cm dome, zero external terminal/bridges!)
  const relayXLeft = 104.9;
  const relayYTop = 24.5; // 43.5mm long -> ends at y = 68.0mm inside center dome
  const relayHdrY = 27.5;
  const relayInX = Number((relayXLeft + 6.71).toFixed(2)); // 111.61
  const relayGndX = Number((relayXLeft + 9.25).toFixed(2)); // 114.15
  const relayVccX = Number((relayXLeft + 11.79).toFixed(2)); // 116.69
  const relNoX = Number((relayXLeft + 4.17).toFixed(2)); // 109.07
  const relComX = Number((relayXLeft + 9.25).toFixed(2)); // 114.15
  const relNcX = Number((relayXLeft + 14.33).toFixed(2)); // 119.23

  components.push({
    id: 'mod-relay',
    name: '5V Relay JQC3F-05VDC-C (نصب مستقیم پین‌هدری · بدون ترمینال جداگانه)',
    partNumber: 'Top 3P LV + Bottom 3P NO/COM/NC Pin-Headers · Center 5cm Dome',
    x: relayXLeft,
    y: relayYTop,
    width: 18.5,
    height: 43.5,
    kind: 'relay',
    label: 'RELAY JQC3F',
    subLabel: 'PIN-HDR · NO→SNUB',
    active: true,
    isEdgeConnector: false,
  });
  pads.push(
    { id: 'rel-in', x: relayInX, y: relayHdrY, diameter: 1.48, height: 2.85, drill: 0.95, net: 'RELAY_IN', shape: 'oval', layers: 'both', label: 'IN' },
    { id: 'rel-gnd', x: relayGndX, y: relayHdrY, diameter: 1.48, height: 2.85, drill: 0.95, net: 'GND', shape: 'oval', layers: 'both', label: 'GND' },
    { id: 'rel-vcc', x: relayVccX, y: relayHdrY, diameter: 1.48, height: 2.85, drill: 0.95, net: '5V', shape: 'rect', layers: 'both', label: 'VCC' },
    { id: 'rel-no', x: relNoX, y: relayAcPinY, diameter: 3.1, height: 3.4, drill: 1.25, net: 'SNUB_A', shape: 'circle', layers: 'both', label: 'NO' },
    { id: 'rel-com', x: relComX, y: relayAcPinY, diameter: 3.1, height: 3.4, drill: 1.25, net: 'AC_L1', shape: 'rect', layers: 'both', label: 'COM' },
    { id: 'rel-nc', x: relNcX, y: relayAcPinY, diameter: 3.1, height: 3.4, drill: 1.25, net: 'REL_NC', shape: 'circle', layers: 'both', label: 'NC' }
  );

  // 3C. TERMINAL #1: Outside-Box 5V DC Screw Terminal (conn-5v at Left Bottom Apron y = 80.5 .. 87.8)
  const p5vPosX = 21.71;
  const p5vGndX = 26.79;
  components.push({
    id: 'conn-5v',
    name: '۱) ترمینال تغذیه ۵V DC (بیرون از باکس — جایگزین/موازی Micro-USB)',
    partNumber: 'KF301 / 2P-5.08mm · +5V · GND',
    x: 18.0,
    y: 80.4,
    width: 12.5,
    height: 7.4,
    kind: 'terminal',
    label: '1. 5V IN',
    subLabel: '+5V · GND',
    active: true,
    isEdgeConnector: true,
  });
  pads.push(
    { id: 'p5v-in-pos', x: p5vPosX, y: termY, diameter: 3.25, drill: 1.25, net: '5V', shape: 'rect', layers: 'both', label: '+5V' },
    { id: 'p5v-in-gnd', x: p5vGndX, y: termY, diameter: 3.25, drill: 1.25, net: 'GND', shape: 'circle', layers: 'both', label: 'GND' }
  );

  // 3D. TERMINAL #2: Single Consolidated AC Mains Input (conn-ac-in: 4P 5.08mm: L1*, N*, L2, L3)
  const acInL1X = zmptCoords[0].acLX; // 46.71 (aligned straight under ZMPT #1 L & bridged internally to REL_COM)
  const acInNX = zmptCoords[0].acNX; // 51.79 (aligned straight under ZMPT #1 N & bridged internally to ZMPT #2/#3 N + SNUB + A2)
  const acInL2X = Number((acInNX + 5.08).toFixed(2)); // 56.87
  const acInL3X = Number((acInL2X + 5.08).toFixed(2)); // 61.95
  components.push({
    id: 'conn-ac-in',
    name: '۲) ترمینال واحد برق شهر ورودی (L1*, N*, L2, L3) — یک سیم‌کشی واحد برای کل برد و رله و اسنابر',
    partNumber: 'KF301 / 4P-5.08mm · L1* · N* · L2 · L3 (1-Phase: wire only L1* & N*)',
    x: 43.2,
    y: 80.4,
    width: 22.3,
    height: 7.4,
    kind: 'terminal',
    label: '2. AC IN',
    subLabel: 'L1* · N* · L2 · L3',
    active: true,
    isEdgeConnector: true,
  });
  pads.push(
    { id: 'ac-in-l1', x: acInL1X, y: termY, diameter: 3.25, drill: 1.25, net: 'AC_L1', shape: 'rect', layers: 'both', label: 'L1*' },
    { id: 'ac-in-n', x: acInNX, y: termY, diameter: 3.25, drill: 1.25, net: 'AC_N', shape: 'circle', layers: 'both', label: 'N*' },
    { id: 'ac-in-l2', x: acInL2X, y: termY, diameter: 3.25, drill: 1.25, net: 'AC_L2', shape: 'circle', layers: 'both', label: 'L2' },
    { id: 'ac-in-l3', x: acInL3X, y: termY, diameter: 3.25, drill: 1.25, net: 'AC_L3', shape: 'circle', layers: 'both', label: 'L3' }
  );

  // Decoupling Caps inside FB80005 Center Tall Dome above Relay
  const capGndX = 110.5;
  const cap5vX = 115.7;
  const capY = 18.2; // y = 12.95 .. 23.45 (fits inside upper step/center dome)
  components.push({
    id: 'comp-cap1000',
    name: 'خازن الکترولیتی 1000µF (در محفظه بلند وسط برای تثبیت تغذیه)',
    partNumber: 'Radial 5.2mm · Ø10.5mm (5cm Center Bay)',
    x: Number((((capGndX + cap5vX) / 2) - 5.25).toFixed(2)),
    y: Number((capY - 5.25).toFixed(2)),
    width: 10.5,
    height: 10.5,
    kind: 'cap',
    label: '1000µF',
    subLabel: '- LEFT / + RIGHT',
    active: true,
  });
  pads.push(
    { id: 'cap-minus', x: capGndX, y: capY, diameter: 2.9, drill: 1.1, net: 'GND', shape: 'circle', layers: 'both', label: '-' },
    { id: 'cap-plus', x: cap5vX, y: capY, diameter: 2.9, drill: 1.1, net: '5V', shape: 'rect', layers: 'both', label: '+' }
  );

  const chfY = 11.8;
  components.push({
    id: 'comp-cap100n',
    name: 'خازن سرامیکی اختیاری 100nF (ضدنویز فرکانس بالا)',
    partNumber: 'Ceramic 5.2mm (OPT)',
    x: Number((capGndX - 1.5).toFixed(2)),
    y: Number((chfY - 1.9).toFixed(2)),
    width: 8.2,
    height: 3.8,
    kind: 'cap',
    label: '100nF',
    subLabel: 'OPT',
    active: true,
  });
  pads.push(
    { id: 'chf-gnd', x: capGndX, y: chfY, diameter: 2.5, drill: 0.9, net: 'GND', shape: 'circle', layers: 'both' },
    { id: 'chf-5v', x: cap5vX, y: chfY, diameter: 2.5, drill: 0.9, net: '5V', shape: 'rect', layers: 'both' }
  );

  // Optional Relay Pull-Down 4.7kΩ (G23 -> GND) cleanly below Relay Header
  const rRelPadInX = Number((relayGndX - 7.62).toFixed(2)); // 106.53
  const rRelPadGndX = relayGndX; // 114.15
  const rRelY = 35.0;
  components.push({
    id: 'res-relay-pd',
    name: 'مقاومت اختیاری 4.7kΩ Pull-Down رله',
    partNumber: '1/4W Axial · 7.62mm',
    x: rRelPadInX - 1.2,
    y: rRelY - 1.4,
    width: 10.0,
    height: 2.8,
    kind: 'resistor',
    label: 'R_REL 4.7k',
    active: true,
    bodyRect: { x1: rRelPadInX, y1: rRelY, x2: rRelPadGndX, y2: rRelY },
  });
  pads.push(
    { id: 'rrel-in', x: rRelPadInX, y: rRelY, diameter: 2.45, drill: 0.9, net: 'RELAY_IN', shape: 'circle', layers: 'both' },
    { id: 'rrel-gnd', x: rRelPadGndX, y: rRelY, diameter: 2.45, drill: 0.9, net: 'GND', shape: 'circle', layers: 'both' }
  );

  // ================= 4. INTERNAL 220VAC SNUBBER + TERMINAL #3: CONTACTOR A1 / A2 =================
  const cSnubM15x = 128.2;
  const cSnubM10x = 133.2;
  const cSnubAx = 143.2;
  const cSnubY = 38.5;
  components.push({
    id: 'comp-snub-cap',
    name: 'خازن زرد مکعبی X2 104K (اسنابر داخلی موازی بوبین کنتاکتور)',
    partNumber: 'Dual Pitch 10mm / 15mm (Center 5cm Dome)',
    x: cSnubM15x - 1.5,
    y: cSnubY - 2.9,
    width: 18.0,
    height: 5.8,
    kind: 'cap',
    label: 'C_SNUB X2 104K',
    subLabel: '100nF 275/310VAC',
    active: true,
  });
  pads.push(
    { id: 'csnub-m15', x: cSnubM15x, y: cSnubY, diameter: 3.1, drill: 1.0, net: 'SNUB_MID', shape: 'circle', layers: 'both' },
    { id: 'csnub-m10', x: cSnubM10x, y: cSnubY, diameter: 3.1, drill: 1.0, net: 'SNUB_MID', shape: 'circle', layers: 'both' },
    { id: 'csnub-a', x: cSnubAx, y: cSnubY, diameter: 3.2, drill: 1.0, net: 'SNUB_A', shape: 'circle', layers: 'both' }
  );

  // RV1: Blue Disc Varistor 14D431K (7.5mm radial pitch, 275VAC)
  const rvAx = 135.7;
  const rvBx = 143.2;
  const rvY = 48.0;
  components.push({
    id: 'comp-snub-mov',
    name: 'وریستور دیسکی آبی 14D431K (اسنابر داخلی 275VAC)',
    partNumber: '14D431K · 7.5mm Pitch (Center 5cm Dome)',
    x: 131.9,
    y: rvY - 2.4,
    width: 14.1,
    height: 4.8,
    kind: 'varistor',
    label: 'RV1 14D431K',
    subLabel: '275VAC MOV',
    active: true,
  });
  pads.push(
    { id: 'rv1-a', x: rvAx, y: rvY, diameter: 3.2, drill: 1.05, net: 'SNUB_A', shape: 'circle', layers: 'both' },
    { id: 'rv1-b', x: rvBx, y: rvY, diameter: 3.2, drill: 1.05, net: 'AC_N', shape: 'circle', layers: 'both' }
  );

  // R_SNUB: 100Ω 1W / 2W Damping Resistor (15.0mm compact horizontal pitch -> right leg aligned at x=143.2)
  const rSnubMidX = 128.2;
  const rSnubBX = 143.2;
  const rSnubY = 57.5;
  components.push({
    id: 'comp-snub-res',
    name: 'مقاومت اسنابر 100Ω (1W یا 2W قهوه‌ای-مشکی-قهوه‌ای)',
    partNumber: 'Axial 15.0mm Flat (Center 5cm Dome)',
    x: rSnubMidX - 1.5,
    y: rSnubY - 2.4,
    width: 18.0,
    height: 4.8,
    kind: 'resistor',
    label: 'R_SNUB 100R 2W',
    subLabel: '100Ω 1W/2W',
    active: true,
    bodyRect: { x1: rSnubMidX, y1: rSnubY, x2: rSnubBX, y2: rSnubY },
  });
  pads.push(
    { id: 'rsnub-mid', x: rSnubMidX, y: rSnubY, diameter: 3.3, drill: 1.05, net: 'SNUB_MID', shape: 'circle', layers: 'both' },
    { id: 'rsnub-b', x: rSnubBX, y: rSnubY, diameter: 3.3, drill: 1.05, net: 'AC_N', shape: 'circle', layers: 'both' }
  );

  // TERMINAL #3: Simplified 2P 5.08mm Contactor Coil Output (A1 = switched NO + snubber, A2 = internal N*)
  const contA1X = 133.28;
  const contA2X = 138.36;
  components.push({
    id: 'conn-contactor-out',
    name: '۳) ترمینال خروجی بوبین کنتاکتور (A1 · A2) با اسنابر داخلی',
    partNumber: 'KF301 / 2P-5.08mm · Direct to Contactor A1 & A2',
    x: 129.6,
    y: 80.4,
    width: 12.5,
    height: 7.4,
    kind: 'terminal',
    label: '3. CONTACTOR',
    subLabel: 'A1 (NO) · A2 (N)',
    active: true,
    isEdgeConnector: true,
  });
  pads.push(
    { id: 'cont-coil-a1', x: contA1X, y: termY, diameter: 3.25, drill: 1.25, net: 'SNUB_A', shape: 'rect', layers: 'both', label: 'A1' },
    { id: 'cont-coil-a2', x: contA2X, y: termY, diameter: 3.25, drill: 1.25, net: 'AC_N', shape: 'circle', layers: 'both', label: 'A2' }
  );

  // ================= 5. VERTICAL 4.7kΩ VOLTAGE DIVIDERS ABOVE ZMPTs (y = 12.80 .. 20.42) =================
  const divTopY = 12.8;
  const divBotY = 20.42;
  const supplyRailY = 16.61; // Midpoint under 7.62mm axial resistor bodies

  if (isDivider) {
    zmptCoords.forEach((z) => {
      components.push(
        {
          id: `res-l${z.idx}-s`,
          name: `مقاومت 4.7kΩ سری فاز ${z.idx}`,
          partNumber: '1/4W Axial · 7.62mm',
          x: z.xOut - 1.4,
          y: divTopY - 1.1,
          width: 2.8,
          height: 9.8,
          kind: 'resistor',
          label: `R${z.idx}S`,
          active: true,
          bodyRect: { x1: z.xOut, y1: divTopY, x2: z.xOut, y2: divBotY },
        },
        {
          id: `res-l${z.idx}-g`,
          name: `مقاومت 4.7kΩ زمین فاز ${z.idx}`,
          partNumber: '1/4W Axial · 7.62mm',
          x: z.xGnd2 - 1.4,
          y: divTopY - 1.1,
          width: 2.8,
          height: 9.8,
          kind: 'resistor',
          label: `R${z.idx}G`,
          active: true,
          bodyRect: { x1: z.xGnd2, y1: divTopY, x2: z.xGnd2, y2: divBotY },
        }
      );
      pads.push(
        { id: `rl${z.idx}s-adc`, x: z.xOut, y: divTopY, diameter: 2.15, drill: 0.9, net: z.adcNet, shape: 'circle', layers: 'both' },
        { id: `rl${z.idx}s-out`, x: z.xOut, y: divBotY, diameter: 1.8, height: 2.3, drill: 0.9, net: `ZMPT${z.idx}_OUT`, shape: 'oval', layers: 'both' },
        { id: `rl${z.idx}g-adc`, x: z.xGnd2, y: divTopY, diameter: 2.15, drill: 0.9, net: z.adcNet, shape: 'circle', layers: 'both' },
        { id: `rl${z.idx}g-gnd`, x: z.xGnd2, y: divBotY, diameter: 1.8, height: 2.3, drill: 0.9, net: 'GND', shape: 'oval', layers: 'both' }
      );
    });
  }

  // ================= 6. CLEAN WIDE-CLEARANCE COPPER TRACES (ZERO CROSSOVERS + INTERNAL AC/SNUBBER ROUTING) =================

  // 6A. INTERNAL 220VAC MAINS + RELAY + SNUBBER + CONTACTOR TRACES (0 wire bridges, >= 1.65mm HV-HV, >= 4.5mm HV-LV)
  traces.push(
    {
      id: 't-ac-l1',
      net: 'AC_L1',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: acInL1X, y: termY },
        { x: zmptCoords[0].acLX, y: zmptAcPinY },
        { x: zmptCoords[0].acLX, y: 58.2 },
        { x: relComX, y: 58.2 },
        { x: relComX, y: relayAcPinY },
      ],
    },
    {
      id: 't-ac-l2',
      net: 'AC_L2',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: acInL2X, y: termY },
        { x: acInL2X, y: 73.5 },
        { x: zmptCoords[1].acLX, y: 73.5 },
        { x: zmptCoords[1].acLX, y: zmptAcPinY },
      ],
    },
    {
      id: 't-ac-l3',
      net: 'AC_L3',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: acInL3X, y: termY },
        { x: acInL3X, y: 78.8 },
        { x: zmptCoords[2].acLX, y: 78.8 },
        { x: zmptCoords[2].acLX, y: zmptAcPinY },
      ],
    },
    {
      id: 't-ac-n-main',
      net: 'AC_N',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: acInNX, y: termY },
        { x: zmptCoords[0].acNX, y: zmptAcPinY },
        { x: zmptCoords[0].acNX, y: 62.6 },
        { x: zmptCoords[2].acNX, y: 62.6 },
        { x: zmptCoords[2].acNX, y: zmptAcPinY },
        { x: 101.8, y: zmptAcPinY },
        { x: 101.8, y: 79.5 },
        { x: 126.5, y: 79.5 },
        { x: 126.5, y: 88.2 },
        { x: contA2X, y: 88.2 },
        { x: contA2X, y: termY },
        { x: rSnubBX, y: termY },
        { x: rSnubBX, y: rSnubY },
        { x: rvBx, y: rvY },
      ],
    },
    {
      id: 't-ac-n-zmpt2',
      net: 'AC_N',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: zmptCoords[1].acNX, y: 62.6 },
        { x: zmptCoords[1].acNX, y: zmptAcPinY },
      ],
    },
    {
      id: 't-snub-mid',
      net: 'SNUB_MID',
      layer: 'bottom',
      width: 1.75,
      points: [
        { x: cSnubM10x, y: cSnubY },
        { x: cSnubM15x, y: cSnubY },
        { x: rSnubMidX, y: rSnubY },
      ],
    },
    {
      id: 't-snub-a',
      net: 'SNUB_A',
      layer: 'bottom',
      width: 1.75,
      points: [
        { x: cSnubAx, y: cSnubY },
        { x: 137.0, y: 43.2 },
        { x: rvAx, y: rvY },
        { x: rvAx, y: 73.2 },
        { x: contA1X, y: 73.2 },
        { x: contA1X, y: termY },
      ],
    },
    {
      id: 't-rel-no-to-snub',
      net: 'SNUB_A',
      layer: 'bottom',
      width: 1.75,
      points: [
        { x: relNoX, y: relayAcPinY },
        { x: relNoX, y: 73.2 },
        { x: contA1X, y: 73.2 },
      ],
    }
  );

  // 6B. ADC LINES (G34->L1, G35->L2, G32->L3) — ALWAYS ROUTED FOR UNIVERSAL 3-PHASE BOARD
  const adcSpecs = [
    { z: zmptCoords[0], espY: pinY(15), dropX: Number((espRightX + 6.7).toFixed(2)), railY: divTopY, active: true },
    { z: zmptCoords[1], espY: pinY(14), dropX: Number((espRightX + 4.65).toFixed(2)), railY: 10.2, active: true },
    { z: zmptCoords[2], espY: pinY(13), dropX: Number((espRightX + 2.6).toFixed(2)), railY: 7.6, active: true },
  ];

  adcSpecs.forEach((a) => {
    if (!a.active) return;
    if (isDivider) {
      traces.push(
        {
          id: `t-zmpt${a.z.idx}-out`,
          net: `ZMPT${a.z.idx}_OUT`,
          layer: 'bottom',
          width: 1.25,
          points: [
            { x: a.z.xOut, y: zmptHdrY },
            { x: a.z.xOut, y: divBotY },
          ],
        },
        {
          id: `t-${a.z.adcNet}-div`,
          net: a.z.adcNet,
          layer: 'bottom',
          width: 1.25,
          points: [
            { x: a.z.xGnd2, y: divTopY },
            { x: a.z.xOut, y: divTopY },
          ],
        },
        {
          id: `t-${a.z.adcNet}-esp`,
          net: a.z.adcNet,
          layer: 'bottom',
          width: 1.25,
          points: [
            { x: a.z.xOut, y: divTopY },
            { x: a.z.xOut, y: a.railY },
            { x: a.dropX, y: a.railY },
            { x: a.dropX, y: a.espY },
            { x: espRightX, y: a.espY },
          ],
        }
      );
    } else if (isDouble) {
      traces.push({
        id: `t-${a.z.adcNet}-direct`,
        net: a.z.adcNet,
        layer: 'bottom',
        width: 1.25,
        points: [
          { x: a.z.xOut, y: zmptHdrY },
          { x: a.z.xOut, y: a.railY },
          { x: a.dropX, y: a.railY },
          { x: a.dropX, y: a.espY },
          { x: espRightX, y: a.espY },
        ],
      });
    } else {
      const jzTopY = Number((divTopY + 0.35).toFixed(2));
      pads.push(
        { id: `pad-jz${a.z.idx}-a`, x: a.z.xOut, y: divBotY, diameter: 1.9, height: 2.55, drill: 0.9, net: a.z.adcNet, shape: 'oval', layers: 'both', label: `JZ${a.z.idx}` },
        { id: `pad-jz${a.z.idx}-b`, x: a.z.xOut, y: jzTopY, diameter: 2.35, drill: 0.9, net: a.z.adcNet, shape: 'circle', layers: 'both', label: `JZ${a.z.idx}` }
      );
      jumpers.push({
        id: `JZ${a.z.idx}`,
        net: a.z.adcNet,
        x1: a.z.xOut,
        y1: divBotY,
        x2: a.z.xOut,
        y2: jzTopY,
        label: `جامپر 7.27mm خروجی ZMPT #${a.z.idx} (حالت 3.3V مستقیم)`,
      });
      traces.push(
        {
          id: `t-${a.z.adcNet}-outstub`,
          net: a.z.adcNet,
          layer: 'bottom',
          width: 1.25,
          points: [
            { x: a.z.xOut, y: zmptHdrY },
            { x: a.z.xOut, y: divBotY },
          ],
        },
        {
          id: `t-${a.z.adcNet}-esp`,
          net: a.z.adcNet,
          layer: 'bottom',
          width: 1.25,
          points: [
            { x: a.z.xOut, y: jzTopY },
            { x: a.z.xOut, y: a.railY },
            { x: a.dropX, y: a.railY },
            { x: a.dropX, y: a.espY },
            { x: espRightX, y: a.espY },
          ],
        }
      );
    }
  });

  // 6C. DS18B20 DATA (G4 L-7 -> Left Outer Border x=2.4 -> Very Top Corridor y=1.8 -> DS18B20 Solder Pad -> R_TEMP)
  const topDsDataY = 1.8;
  traces.push({
    id: 't-g4-left-ds',
    net: 'DS18B20_DATA',
    layer: 'bottom',
    width: 1.4,
    points: [
      { x: espLeftX, y: pinY(7) },
      { x: 2.4, y: pinY(7) },
      { x: 2.4, y: topDsDataY },
      { x: dsDataX, y: topDsDataY },
      { x: dsDataX, y: dsY },
      { x: rTempDataX, y: rTempY },
    ],
  });

  // 6D. RELAY IN (G23 L-18 -> Left/Bottom Border x=2.4, y=67.4 -> Jumper/Via over conn-5v GND & GND climb -> y=50.2 -> R_REL -> Relay IN)
  const relJumpA = { x: 23.0, y: 67.4 };
  const relJumpB = { x: 47.0, y: 50.2 };
  if (isDouble) {
    pads.push(
      { id: 'via-rel-a', x: relJumpA.x, y: relJumpA.y, diameter: 3.2, drill: 1.0, net: 'RELAY_IN', shape: 'circle', layers: 'both', label: 'VIA' },
      { id: 'via-rel-b', x: relJumpB.x, y: relJumpB.y, diameter: 3.2, drill: 1.0, net: 'RELAY_IN', shape: 'circle', layers: 'both', label: 'VIA' }
    );
    traces.push({
      id: 't-relay-top-bridge',
      net: 'RELAY_IN',
      layer: 'top',
      width: 1.3,
      points: [
        relJumpA,
        { x: 39.8, y: 67.4 },
        { x: 39.8, y: 50.2 },
        relJumpB,
      ],
    });
  } else {
    pads.push(
      { id: 'pad-jrel-a', x: relJumpA.x, y: relJumpA.y, diameter: 2.45, drill: 0.95, net: 'RELAY_IN', shape: 'circle', layers: 'both', label: 'J_REL' },
      { id: 'pad-jrel-b', x: relJumpB.x, y: relJumpB.y, diameter: 2.45, drill: 0.95, net: 'RELAY_IN', shape: 'circle', layers: 'both', label: 'J_REL' }
    );
    jumpers.push({
      id: 'J_REL',
      net: 'RELAY_IN',
      x1: relJumpA.x,
      y1: relJumpA.y,
      x2: relJumpB.x,
      y2: relJumpB.y,
      label: 'جامپر فرمان رله (عبور ایمن از روی مسیر GND به سمت R_REL)',
    });
  }
  traces.push(
    {
      id: 't-relay-in-esp',
      net: 'RELAY_IN',
      layer: 'bottom',
      width: 1.35,
      points: [
        { x: espLeftX, y: pinY(18) },
        { x: 2.4, y: pinY(18) },
        { x: 2.4, y: 67.4 },
        relJumpA,
      ],
    },
    {
      id: 't-relay-in-bottom',
      net: 'RELAY_IN',
      layer: 'bottom',
      width: 1.35,
      points: [
        relJumpB,
        { x: 104.2, y: 50.2 },
        { x: 104.2, y: rRelY },
        { x: rRelPadInX, y: rRelY },
        { x: relayInX, y: 31.2 },
        { x: relayInX, y: relayHdrY },
      ],
    }
  );

  // 6E. 5V POWER BUS (conn-5v Screw Terminal + V5 Pin 1 -> Top Corridor y=4.6 -> 100nF & 1000uF -> Relay VCC + ZMPTs)
  const bus5vY = 4.6;
  const zmpt5vDropX = 103.5;
  const v5EntryX = Number((espRightX - 3.6).toFixed(2));
  const v5TapA = { x: 18.0, y: 72.0 };

  if (isDouble) {
    const v5TapB = { x: 21.5, y: 11.0 };
    pads.push(
      { id: 'via-5v-a', x: v5TapA.x, y: v5TapA.y, diameter: 3.3, drill: 1.0, net: '5V', shape: 'circle', layers: 'both', label: 'VIA' },
      { id: 'via-5v-b', x: v5TapB.x, y: v5TapB.y, diameter: 3.3, drill: 1.0, net: '5V', shape: 'circle', layers: 'both', label: 'VIA' }
    );
    traces.push(
      {
        id: 't-5v-top-bridge',
        net: '5V',
        layer: 'top',
        width: 1.4,
        points: [
          v5TapA,
          { x: 18.0, y: 66.2 },
          { x: 2.4, y: 66.2 },
          { x: 2.4, y: 11.0 },
          v5TapB,
        ],
      },
      {
        id: 't-5v-via-to-esp',
        net: '5V',
        layer: 'bottom',
        width: 1.65,
        points: [v5TapB, { x: 21.5, y: pinY(1) }, { x: v5EntryX, y: pinY(1) }],
      }
    );
  } else {
    const j5vB = { x: 21.5, y: 22.0 };
    pads.push(
      { id: 'pad-j5v-a', x: v5TapA.x, y: v5TapA.y, diameter: 2.6, drill: 0.95, net: '5V', shape: 'circle', layers: 'both', label: 'J5V' },
      { id: 'pad-j5v-b', x: j5vB.x, y: j5vB.y, diameter: 2.5, drill: 0.95, net: '5V', shape: 'circle', layers: 'both', label: 'J5V' }
    );
    jumpers.push({
      id: 'J5V',
      net: '5V',
      x1: v5TapA.x,
      y1: v5TapA.y,
      x2: j5vB.x,
      y2: j5vB.y,
      label: 'جامپر تغذیه +5V از ترمینال 5V IN بیرون باکس به ریل V5 (زیر سوکت ESP32)',
    });
    traces.push({
      id: 't-5v-jmp-to-esp',
      net: '5V',
      layer: 'bottom',
      width: 1.65,
      points: [j5vB, { x: 21.5, y: pinY(1) }, { x: v5EntryX, y: pinY(1) }],
    });
  }

  traces.push(
    {
      id: 't-5v-term-in',
      net: '5V',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: p5vPosX, y: termY },
        { x: 18.0, y: 78.0 },
        v5TapA,
      ],
    },
    {
      id: 't-5v-main-bus',
      net: '5V',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: espRightX, y: pinY(1) },
        { x: v5EntryX, y: pinY(1) },
        { x: v5EntryX, y: bus5vY },
        { x: cap5vX, y: bus5vY },
        { x: cap5vX, y: chfY },
        { x: cap5vX, y: capY },
      ],
    },
    {
      id: 't-5v-cap-relay',
      net: '5V',
      layer: 'bottom',
      width: 1.45,
      points: [
        { x: cap5vX, y: capY },
        { x: relayVccX, y: 22.8 },
        { x: relayVccX, y: relayHdrY },
      ],
    }
  );

  if (isDivider) {
    traces.push({
      id: 't-5v-zmpt-rail',
      net: '5V',
      layer: 'bottom',
      width: 1.55,
      points: [
        { x: zmpt5vDropX, y: bus5vY },
        { x: zmpt5vDropX, y: supplyRailY },
        { x: zmptCoords[0].xVcc, y: supplyRailY },
      ],
    });
    zmptCoords.forEach((z) => {
      if (!z.active) return;
      traces.push({
        id: `t-5v-zmpt-${z.idx}`,
        net: '5V',
        layer: 'bottom',
        width: 1.35,
        points: [
          { x: z.xVcc, y: supplyRailY },
          { x: z.xVcc, y: zmptHdrY },
        ],
      });
    });
  }

  // 6F. 3.3V SUPPLY (ESP32 3V3 -> R_TEMP 3V3 / DS18B20 3V3 + optional ZMPT 3V3 direct)
  const j3v3EspPad = { x: Number((espRightX + 2.7).toFixed(2)), y: pinY(19) };
  const j3v3TopPad = { x: 139.0, y: rTempY };

  if (isDouble) {
    pads.push(
      { id: 'via-3v3-a', x: j3v3EspPad.x, y: j3v3EspPad.y, diameter: viaOuterDiam, drill: 1.0, net: '3V3', shape: 'circle', layers: 'both', label: 'VIA' },
      { id: 'via-3v3-b', x: j3v3TopPad.x, y: j3v3TopPad.y, diameter: viaOuterDiam, drill: 1.0, net: '3V3', shape: 'circle', layers: 'both', label: 'VIA' }
    );
    traces.push(
      {
        id: 't-3v3-esp-to-via',
        net: '3V3',
        layer: 'bottom',
        width: 1.35,
        points: [{ x: espRightX, y: pinY(19) }, j3v3EspPad],
      },
      {
        id: 't-3v3-rtemp-ds',
        net: '3V3',
        layer: 'bottom',
        width: 1.35,
        points: [
          j3v3TopPad,
          { x: rTemp3v3X, y: rTempY },
          { x: ds3v3X, y: 7.2 },
          { x: ds3v3X, y: dsY },
        ],
      }
    );

    if (isDivider) {
      traces.push({
        id: 't-3v3-top-bridge',
        net: '3V3',
        layer: 'top',
        width: 1.25,
        points: [
          j3v3EspPad,
          { x: j3v3EspPad.x, y: 7.0 },
          { x: 120.5, y: 7.0 },
          { x: 120.5, y: 13.2 },
          { x: j3v3TopPad.x, y: 13.2 },
          j3v3TopPad,
        ],
      });
    } else {
      const zVias = zmptCoords
        .filter((z) => z.active)
        .map((z) => ({ idx: z.idx, x: Number((z.xVcc - 0.85).toFixed(2)), xVcc: z.xVcc, y: 19.8 }));

      zVias.forEach((zv) => {
        pads.push({
          id: `via-3v3-z${zv.idx}`,
          x: zv.x,
          y: zv.y,
          diameter: 3.0,
          drill: 1.0,
          net: '3V3',
          shape: 'circle',
          layers: 'both',
          label: 'VIA',
        });
      });

      const lastZVia = zVias[zVias.length - 1];
      traces.push({
        id: 't-3v3-top-bridge',
        net: '3V3',
        layer: 'top',
        width: 1.25,
        points: [
          j3v3EspPad,
          { x: j3v3EspPad.x, y: 7.0 },
          { x: zVias[0].x, y: 7.0 },
          { x: zVias[0].x, y: zVias[0].y },
        ],
      });

      for (let i = 0; i < zVias.length - 1; i++) {
        traces.push({
          id: `t-3v3-top-z${zVias[i].idx}-z${zVias[i + 1].idx}`,
          net: '3V3',
          layer: 'top',
          width: 1.25,
          points: [
            { x: zVias[i].x, y: zVias[i].y },
            { x: zVias[i + 1].x, y: zVias[i + 1].y },
          ],
        });
      }

      traces.push({
        id: 't-3v3-top-zlast-to-rtemp',
        net: '3V3',
        layer: 'top',
        width: 1.25,
        points: [
          { x: lastZVia.x, y: lastZVia.y },
          { x: lastZVia.x, y: 7.0 },
          { x: 120.5, y: 7.0 },
          { x: 120.5, y: 13.2 },
          { x: j3v3TopPad.x, y: 13.2 },
          j3v3TopPad,
        ],
      });

      zVias.forEach((zv) => {
        traces.push({
          id: `t-3v3-zmpt-${zv.idx}`,
          net: '3V3',
          layer: 'bottom',
          width: 1.15,
          points: [
            { x: zv.x, y: zv.y },
            { x: zv.xVcc, y: 21.8 },
            { x: zv.xVcc, y: zmptHdrY },
          ],
        });
      });
    }
  } else {
    pads.push(
      { id: 'pad-j3v3-a', x: j3v3EspPad.x, y: j3v3EspPad.y, diameter: 2.6, drill: 0.95, net: '3V3', shape: 'circle', layers: 'both', label: 'J3V3' },
      { id: 'pad-j3v3-b', x: j3v3TopPad.x, y: j3v3TopPad.y, diameter: 2.6, drill: 0.95, net: '3V3', shape: 'circle', layers: 'both', label: 'J3V3' }
    );
    jumpers.push({
      id: 'J3V3',
      net: '3V3',
      x1: j3v3EspPad.x,
      y1: j3v3EspPad.y,
      x2: j3v3TopPad.x,
      y2: j3v3TopPad.y,
      label: 'جامپر روکش‌دار 3.3V از پایه 3V3 برد ESP32 مستقیم به مقاومت R_TEMP و پد لحیم DS18B20',
    });
    traces.push(
      {
        id: 't-3v3-esp-to-j1',
        net: '3V3',
        layer: 'bottom',
        width: 1.35,
        points: [{ x: espRightX, y: pinY(19) }, j3v3EspPad],
      },
      {
        id: 't-3v3-rtemp-ds',
        net: '3V3',
        layer: 'bottom',
        width: 1.35,
        points: [
          j3v3TopPad,
          { x: rTemp3v3X, y: rTempY },
          { x: ds3v3X, y: 7.2 },
          { x: ds3v3X, y: dsY },
        ],
      }
    );

  if (!isDivider) {
      const j3v3ZA = { x: j3v3EspPad.x, y: 54.0 };
      const j3v3ZB = { x: Number((zmptCoords[0].xVcc - 0.85).toFixed(2)), y: supplyRailY };
      pads.push(
        { id: 'pad-j3v3z-a', x: j3v3ZA.x, y: j3v3ZA.y, diameter: 2.45, drill: 0.95, net: '3V3', shape: 'circle', layers: 'both', label: 'J_3V3_Z' },
        { id: 'pad-j3v3z-b', x: j3v3ZB.x, y: j3v3ZB.y, diameter: 2.35, drill: 0.95, net: '3V3', shape: 'circle', layers: 'both', label: 'J_3V3_Z' }
      );
      jumpers.push({
        id: 'J_3V3_Z',
        net: '3V3',
        x1: j3v3ZA.x,
        y1: j3v3ZA.y,
        x2: j3v3ZB.x,
        y2: j3v3ZB.y,
        label: 'جامپر تغذیه 3.3V ماژول‌های ZMPT از روی خطوط ADC (فقط حالت 3.3V مستقیم)',
      });
      traces.push(
        {
          id: 't-3v3-j1-to-z',
          net: '3V3',
          layer: 'bottom',
          width: 1.35,
          points: [j3v3EspPad, j3v3ZA],
        },
        {
          id: 't-3v3-zmpt-rail-1l',
          net: '3V3',
          layer: 'bottom',
          width: 1.45,
          points: [
            j3v3ZB,
            { x: zmptCoords[2].xVcc, y: supplyRailY },
          ],
        }
      );
      zmptCoords.forEach((z) => {
        traces.push({
          id: `t-3v3-zmpt-${z.idx}`,
          net: '3V3',
          layer: 'bottom',
          width: 1.35,
          points: [
            { x: z.xVcc, y: supplyRailY },
            { x: z.xVcc, y: zmptHdrY },
          ],
        });
      });
    }
  }

  // 6G. CONTINUOUS 0-JUMPER THICK STAR GROUND BUS (1.35-1.70mm feeding connected GND Copper Pour & conn-5v GND)
  const botGndY = 30.8;
  const espBellyGndX = Number((espLeftX + 8.0).toFixed(2)); // 14.0
  const espLowerGndX = Number((espLeftX + 3.8).toFixed(2)); // 9.8
  const gndRightClimbX = 121.2;

  traces.push(
    {
      id: 't-gnd-esp-belly',
      net: 'GND',
      layer: 'bottom',
      width: 1.55,
      points: [
        { x: espRightX, y: pinY(6) },
        { x: espBellyGndX, y: pinY(6) },
        { x: espBellyGndX, y: pinY(13) },
        { x: espLeftX, y: pinY(13) },
        { x: Number((espLeftX + 6.2).toFixed(2)), y: pinY(13) },
        { x: Number((espLeftX + 6.2).toFixed(2)), y: 50.2 },
        { x: espLowerGndX, y: 50.2 },
        { x: espLowerGndX, y: pinY(19) },
        { x: espLeftX, y: pinY(19) },
      ],
    },
    {
      id: 't-gnd-esp-to-zmpt',
      net: 'GND',
      layer: 'bottom',
      width: 1.65,
      points: [
        { x: espLowerGndX, y: pinY(19) },
        { x: espLowerGndX, y: 64.15 },
        { x: 40.4, y: 64.15 },
        { x: 40.4, y: 52.8 },
        { x: 43.0, y: 52.8 },
        { x: 43.0, y: botGndY },
        { x: zmptCoords[0].xGnd1, y: botGndY },
      ],
    },
    {
      id: 't-gnd-5v-conn',
      net: 'GND',
      layer: 'bottom',
      width: 1.7,
      points: [
        { x: p5vGndX, y: termY },
        { x: p5vGndX, y: 64.15 },
      ],
    },
    {
      id: 't-gnd-bot-rail',
      net: 'GND',
      layer: 'bottom',
      width: 1.55,
      points: [
        { x: zmptCoords[0].xGnd1, y: botGndY },
        { x: 100.8, y: botGndY },
        { x: 100.8, y: 22.8 },
        { x: capGndX, y: 22.8 },
      ],
    },
    {
      id: 't-gnd-caps-drop',
      net: 'GND',
      layer: 'bottom',
      width: 1.55,
      points: [
        { x: capGndX, y: chfY },
        { x: capGndX, y: capY },
        { x: capGndX, y: 22.8 },
        { x: relayGndX, y: 22.8 },
        { x: relayGndX, y: relayHdrY },
      ],
    },
    {
      id: 't-gnd-relay-to-ds',
      net: 'GND',
      layer: 'bottom',
      width: 1.45,
      points: [
        { x: relayGndX, y: relayHdrY },
        { x: relayGndX, y: botGndY },
        { x: rRelPadGndX, y: rRelY },
        { x: gndRightClimbX, y: rRelY },
        { x: gndRightClimbX, y: 13.8 },
        { x: dsGndX, y: 13.8 },
        { x: dsGndX, y: dsY },
      ],
    }
  );

  zmptCoords.forEach((z) => {
    if (!z.active) return;
    traces.push(
      {
        id: `t-gnd-zmpt-${z.idx}-a`,
        net: 'GND',
        layer: 'bottom',
        width: 1.35,
        points: [
          { x: z.xGnd1, y: zmptHdrY },
          { x: z.xGnd1, y: botGndY },
        ],
      },
      {
        id: `t-gnd-zmpt-${z.idx}-b`,
        net: 'GND',
        layer: 'bottom',
        width: 1.35,
        points: [
          { x: z.xGnd2, y: zmptHdrY },
          { x: z.xGnd2, y: botGndY },
        ],
      }
    );
    if (isDivider) {
      traces.push({
        id: `t-gnd-div-${z.idx}`,
        net: 'GND',
        layer: 'bottom',
        width: 1.35,
        points: [
          { x: z.xGnd2, y: divBotY },
          { x: z.xGnd2, y: zmptHdrY },
        ],
      });
    }
  });

  // ================= 7. TWO DIAGONAL CORNER M3 SCREW MOUNTING HOLES INSIDE BOX FLOOR (Ø3.2mm DRILL) =================
  const alignmentMarks: PcbAlignmentMark[] = [
    { id: 'M_TR', x: widthMm - 3.6, y: 3.6, drill: 3.2 },
    { id: 'M_BL', x: 3.6, y: 73.4, drill: 3.2 },
  ];

  // ================= 8. FADAK BOX FB80005 STEPPED HEIGHT CLEARANCE ZONES (CENTER 5CM DOME + +8.2MM APRON) =================
  const heightZones: PcbHeightZone[] = [
    { id: 'zone-top-lip', y: 0, height: 7.5, clearanceMm: 17.5, label: 'TOP LIP (~17.5mm H) · DS18B20 SOLDER / 5V BUS' },
    { id: 'zone-top-step', y: 7.5, height: 7.5, clearanceMm: 35.0, label: 'UPPER STEP (~35mm H)' },
    { id: 'zone-center-tall', y: 15.0, height: 50.0, clearanceMm: 50.0, label: '50mm CENTER TALL DOME (~50mm CLEARANCE)' },
    { id: 'zone-bot-step', y: 65.0, height: 7.5, clearanceMm: 35.0, label: 'LOWER STEP (~35mm H)' },
    { id: 'zone-bot-terminal', y: 72.5, height: 9.5, clearanceMm: 17.5, label: 'INSIDE BOX INTERNAL HV BUS BAY (AC L2/L3/N + SNUBBER)' },
    { id: 'zone-protruding-apron', y: enclosureOuterBottomY, height: heightMm - enclosureOuterBottomY, clearanceMm: 99.0, label: 'OUTSIDE BOX WALL (+8.2mm APRON · 3 SIMPLIFIED TERMINALS)' },
  ];

  const activeNets = [
    '5V',
    'GND',
    '3V3',
    'DS18B20_DATA',
    'RELAY_IN',
    'AC_L1',
    'AC_L2',
    'AC_L3',
    'AC_N',
    'SNUB_A',
    'SNUB_MID',
    'REL_NC',
    'ADC_L1',
    'ADC_L2',
    'ADC_L3',
    ...(isDivider ? ['ZMPT1_OUT', 'ZMPT2_OUT', 'ZMPT3_OUT'] : []),
  ];

  const basePartial: Omit<PcbDesign, 'drc' | 'groundPours' | 'pourKeepouts' | 'pourFillPercent'> = {
    layerMode,
    espWidthMode,
    phaseMode,
    voltageSenseMode,
    widthMm,
    heightMm,
    enclosureOuterBottomY,
    areaCm2: Number(((widthMm * heightMm) / 100).toFixed(1)),
    pads,
    traces,
    jumpers,
    components,
    alignmentMarks,
    heightZones,
    keepoutAntennaRect,
    hvIsolationLineY: 32.5,
    hvIsolationLineX: 124.2,
    pourEnabled,
    pourClearanceMm,
    pourThermalRelief,
    activeNets,
    notes: [],
  };

  const pourResult = pourEnabled
    ? buildBottomGroundPour(
        {
          ...basePartial,
          pourFillPercent: 0,
          groundPours: [],
          pourKeepouts: [],
        },
        pourClearanceMm,
        pourThermalRelief
      )
    : { pours: [], keepouts: [], fillPercent: 0 };

  const partial: Omit<PcbDesign, 'drc'> = {
    ...basePartial,
    pourFillPercent: pourResult.fillPercent,
    groundPours: pourResult.pours,
    pourKeepouts: pourResult.keepouts,
    notes: isDouble
      ? [
          `برد یونیورسال تک‌مدله سه‌فاز/تک‌فاز (${widthMm}×${heightMm}mm، باکس فدک FB80005): همه مسیرهای ۳ ماژول ZMPT همیشه روی فیبر آماده هستند؛ در نصب تک‌فاز کافیست فقط ZMPT #1 (و جفت مقاومت آن) روی همین برد لحیم شود.`,
          `نصب مستقیم پین‌هدری (بدون سیم پل اضافه): ترمینال‌های سبز ماژول‌های ZMPT و رله باز شده و با پین‌هدر مستقیم داخل برد لحیم می‌شوند؛ رله داخلی به L1* و اسنابر و کنتاکتور وصل است.`,
          `فقط ۳ ترمینال ساده روی لبه بیرون‌زده (y=${termY}mm خارج از جداره ${enclosureOuterBottomY}mm): ۱) ترمینال 5V IN (+5V/GND)، ۲) ترمینال برق شهر AC IN (L1*/N*/L2/L3)، ۳) ترمینال کنتاکتور CONTACTOR (A1/A2).`,
          pourEnabled
            ? `صفحه زمین ضدنویز متصل به GND (${pourResult.fillPercent}% سطح ایمن برد): زیر آنتن وای‌فای و کل حریم ۲۲۰V (>=4.5mm) خالی مانده و سوراخ‌های چاپ برای دریل‌کاری دستی درشت‌تر شده‌اند.`
            : `خطوط افقی بالایی (5V در 4.6mm و کانال‌های ADC در 7.6 / 10.2 / 12.8mm) با فاصله هوایی باز تفکیک شده‌اند.`,
        ]
      : [
          `برد یونیورسال تک‌مدله سه‌فاز/تک‌فاز (${widthMm}×${heightMm}mm، باکس فدک FB80005): نیازی به طراحی جدا برای تک‌فاز نیست؛ روی همین برد برای تک‌فاز فقط ZMPT #1 و ورودی L1*/N* را ببندید.`,
          `سیم‌کشی‌های داخلی به جای سیم‌بندی بیرونی: L1* داخل مس به REL_COM، نول N* داخل مس به هر ۳ ZMPT + اسنابر + A2، و NO رله داخل مس به اسنابر + A1 وصل شده است (نیازی به دادن سیم جدا برای اسنابر یا تغذیه جدا به رله نیست).`,
          `فقط ۳ ترمینال ساده روی لبه پایینی (y=${termY}mm): ۱) 5V IN، ۲) AC IN (L1*·N*·L2·L3)، ۳) CONTACTOR (A1·A2) + ۳ پد لحیم مستقیم سنسور دما در بالا-راست.`,
          `سپر ضدنویز GND (${pourEnabled ? `${pourResult.fillPercent}%` : 'خاموش'} با لاین ${pourClearanceMm.toFixed(2)}mm)، پدهای اشکی، سوراخ‌های مته درشت‌تر و قابل‌دید روی پرینت، فقط ${jumpers.length} جامپر روکش‌دار و ۲ سوراخ M3 داخل باکس.`,
        ],
  };

  return {
    ...partial,
    drc: runPcbDrc(partial),
  };
}

export function getPrintablePilotDrillMm(pad: PcbPad): number {
  const minSide = Math.min(pad.diameter, pad.height ?? pad.diameter);
  // Preserve >= 0.25mm copper annular rim per side so toner transfer pads never detach while drilling
  const maxSafeDrill = Math.max(0.85, minSide - 0.5);
  return Number(Math.max(0.9, Math.min(pad.drill, maxSafeDrill, 1.35)).toFixed(2));
}

export function getPrintableAlignmentDrillMm(mark: PcbAlignmentMark): number {
  return Number(Math.min(mark.drill, 2.2).toFixed(2));
}

function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Injects an exact PNG pHYs chunk (pixels per meter) so printers, Word, Paint,
 * and Windows Photo Viewer print 600 DPI exports at exact 1:1 physical mm scale.
 */
export function injectPngDpiChunk(pngBytes: Uint8Array, dpi = 600): Uint8Array {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (pngBytes.length < 33 || sig.some((b, idx) => pngBytes[idx] !== b)) {
    return pngBytes;
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const ihdrLen = view.getUint32(8, false);
  const insertOffset = 8 + 4 + 4 + ihdrLen + 4;
  if (insertOffset > pngBytes.length) return pngBytes;

  const ppu = Math.round(dpi / 0.0254); // 600 DPI -> 23622 px/m
  const physChunk = new Uint8Array(21);
  const pv = new DataView(physChunk.buffer);
  pv.setUint32(0, 9, false);
  physChunk[4] = 0x70;
  physChunk[5] = 0x48;
  physChunk[6] = 0x59;
  physChunk[7] = 0x73;
  pv.setUint32(8, ppu, false);
  pv.setUint32(12, ppu, false);
  physChunk[16] = 1;
  const crc = crc32Bytes(physChunk.subarray(4, 17));
  pv.setUint32(17, crc, false);

  const out = new Uint8Array(pngBytes.length + physChunk.length);
  out.set(pngBytes.subarray(0, insertOffset), 0);
  out.set(physChunk, insertOffset);
  out.set(pngBytes.subarray(insertOffset), insertOffset + physChunk.length);
  return out;
}

export function setPngDpiDataUrl(dataUrl: string, dpi = 600): string {
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return dataUrl;
  const b64 = dataUrl.slice(prefix.length);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const updated = injectPngDpiChunk(bytes, dpi);
  let outBin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < updated.length; i += chunkSize) {
    outBin += String.fromCharCode(...updated.subarray(i, i + chunkSize));
  }
  return prefix + btoa(outBin);
}

export function getPcbSheetPhysicalSizeMm(design: PcbDesign): { totalWidthMm: number; totalHeightMm: number } {
  return {
    totalWidthMm: Math.max(design.widthMm + 42, 192),
    totalHeightMm: Math.max(design.heightMm + 46, 126),
  };
}

function drawCanvasStadiumPad(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  wPx: number,
  hPx: number,
  shape: PcbPad['shape']
) {
  if (shape === 'rect') {
    const r = Math.min(wPx, hPx) * 0.12;
    ctx.beginPath();
    ctx.roundRect(cx - wPx / 2, cy - hPx / 2, wPx, hPx, r);
    ctx.fill();
    return;
  }
  if (Math.abs(wPx - hPx) < 0.5) {
    ctx.beginPath();
    ctx.arc(cx, cy, wPx / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const r = Math.min(wPx, hPx) / 2;
  ctx.beginPath();
  ctx.roundRect(cx - wPx / 2, cy - hPx / 2, wPx, hPx, r);
  ctx.fill();
}

export function renderTonerTransferPngDataUrl(
  design: PcbDesign,
  sheet: 'bottom_transfer' | 'top_transfer' | 'silkscreen_guide' | 'fiber_inverse_ablate',
  dpi = 600,
  options: { mirrorX?: boolean } = {}
): string {
  const pxPerMm = dpi / 25.4;

  if (sheet === 'fiber_inverse_ablate') {
    const mirrorX = options.mirrorX ?? true;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(design.widthMm * pxPerMm);
    canvas.height = Math.round(design.heightMm * pxPerMm);
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const mapX = (xMm: number) => (mirrorX ? design.widthMm - xMm : xMm) * pxPerMm;
    const mapY = (yMm: number) => yMm * pxPerMm;

    // White border outer margin, pure Black (#000000) inside board perimeter = Laser burns away copper here
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.roundRect(0, 0, design.widthMm * pxPerMm, design.heightMm * pxPerMm, 2.0 * pxPerMm);
    ctx.fill();

    // Paint all bottom copper (GND pour + traces + teardrops + pads) in pure White (#ffffff) so laser leaves them untouched
    ctx.fillStyle = '#ffffff';
    if (design.pourEnabled && design.groundPours.length > 0) {
      design.groundPours
        .filter((p) => p.layer === 'bottom')
        .forEach((pour) => {
          if (pour.outerRing.length < 3) return;
          ctx.beginPath();
          ctx.moveTo(mapX(pour.outerRing[0].x), mapY(pour.outerRing[0].y));
          for (let i = 1; i < pour.outerRing.length; i++) {
            ctx.lineTo(mapX(pour.outerRing[i].x), mapY(pour.outerRing[i].y));
          }
          ctx.closePath();
          pour.holes.forEach((hole) => {
            if (hole.length < 3) return;
            ctx.moveTo(mapX(hole[0].x), mapY(hole[0].y));
            for (let i = 1; i < hole.length; i++) {
              ctx.lineTo(mapX(hole[i].x), mapY(hole[i].y));
            }
            ctx.closePath();
          });
          ctx.fill('evenodd');
        });
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#ffffff';
    design.traces.forEach((trace) => {
      if (trace.layer !== 'bottom' || trace.points.length < 2) return;
      ctx.lineWidth = trace.width * pxPerMm;
      ctx.beginPath();
      ctx.moveTo(mapX(trace.points[0].x), mapY(trace.points[0].y));
      for (let i = 1; i < trace.points.length; i++) {
        ctx.lineTo(mapX(trace.points[i].x), mapY(trace.points[i].y));
      }
      ctx.stroke();
    });

    ctx.fillStyle = '#ffffff';
    collectLayerTeardrops(design, 'bottom').forEach((td) => {
      ctx.beginPath();
      ctx.moveTo(mapX(td.points[0].x), mapY(td.points[0].y));
      for (let i = 1; i < td.points.length; i++) {
        ctx.lineTo(mapX(td.points[i].x), mapY(td.points[i].y));
      }
      ctx.closePath();
      ctx.fill();
    });

    design.pads.forEach((pad) => {
      if (pad.layers !== 'both' && pad.layers !== 'bottom') return;
      drawCanvasStadiumPad(
        ctx,
        mapX(pad.x),
        mapY(pad.y),
        pad.diameter * pxPerMm,
        (pad.height ?? pad.diameter) * pxPerMm,
        pad.shape
      );
    });

    return setPngDpiDataUrl(canvas.toDataURL('image/png'), dpi);
  }

  const { totalWidthMm, totalHeightMm } = getPcbSheetPhysicalSizeMm(design);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(totalWidthMm * pxPerMm);
  canvas.height = Math.round(totalHeightMm * pxPerMm);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const originX = 26;
  const originY = 24.5;

  const mapX = (xMm: number) => {
    const localX = sheet === 'top_transfer' ? design.widthMm - xMm : xMm;
    return (originX + localX) * pxPerMm;
  };
  const mapY = (yMm: number) => (originY + yMm) * pxPerMm;

  // Header & Dual Physical Scale Verification Rulers (Horizontal 100mm + Vertical 80mm)
  ctx.fillStyle = '#000000';
  ctx.font = `bold ${Math.round(2.3 * pxPerMm)}px monospace`;
  ctx.textAlign = 'center';
  const titleMap = {
    bottom_transfer: `SilentSho Pro FB80005 PCB (${design.widthMm}x${design.heightMm}mm) - BOTTOM COPPER (PRINT 100% - NO MIRROR)`,
    top_transfer: `SilentSho Pro FB80005 PCB (${design.widthMm}x${design.heightMm}mm) - TOP COPPER (AUTO-MIRRORED FOR TONER)`,
    silkscreen_guide: `SilentSho Pro FB80005 PCB (${design.widthMm}x${design.heightMm}mm) - TOP ASSEMBLY & DRILL CIRCLES GUIDE`,
  };
  ctx.fillText(titleMap[sheet], (totalWidthMm / 2) * pxPerMm, 5.0 * pxPerMm);

  // 1) HORIZONTAL 140.0 mm Calibration Ruler at Top
  const hRulerStartX = originX * pxPerMm;
  const hRulerY = 15.6 * pxPerMm;
  const hRulerLenPx = 140 * pxPerMm;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = Math.max(2, 0.35 * pxPerMm);
  ctx.beginPath();
  ctx.moveTo(hRulerStartX, hRulerY);
  ctx.lineTo(hRulerStartX + hRulerLenPx, hRulerY);
  ctx.font = `bold ${Math.round(1.85 * pxPerMm)}px monospace`;
  for (let halfCm = 0; halfCm <= 28; halfCm++) {
    const mm = halfCm * 5;
    const tx = hRulerStartX + mm * pxPerMm;
    const isCm = halfCm % 2 === 0;
    ctx.moveTo(tx, hRulerY - (isCm ? 2.4 : 1.3) * pxPerMm);
    ctx.lineTo(tx, hRulerY + (isCm ? 1.2 : 0.6) * pxPerMm);
    if (isCm && mm % 20 === 0) {
      ctx.fillText(`${mm / 10}`, tx, hRulerY - 3.0 * pxPerMm);
    }
  }
  ctx.stroke();
  ctx.font = `bold ${Math.round(2.0 * pxPerMm)}px monospace`;
  ctx.fillText('HORIZONTAL CHECK: 14.0 cm (140.0 mm) — CHECK WITH RULER', (totalWidthMm / 2) * pxPerMm, 9.2 * pxPerMm);

  // 2) VERTICAL Calibration Ruler on Left (up to design.heightMm)
  const vRulerX = 16.5 * pxPerMm;
  const vRulerStartY = originY * pxPerMm;
  const vRulerLenPx = design.heightMm * pxPerMm;
  ctx.beginPath();
  ctx.moveTo(vRulerX, vRulerStartY);
  ctx.lineTo(vRulerX, vRulerStartY + vRulerLenPx);
  ctx.textAlign = 'right';
  ctx.font = `bold ${Math.round(1.9 * pxPerMm)}px monospace`;
  const maxVHalfCm = Math.floor(design.heightMm / 5);
  for (let halfCm = 0; halfCm <= maxVHalfCm; halfCm++) {
    const mm = halfCm * 5;
    const ty = vRulerStartY + mm * pxPerMm;
    const isCm = halfCm % 2 === 0;
    ctx.moveTo(vRulerX - (isCm ? 2.4 : 1.3) * pxPerMm, ty);
    ctx.lineTo(vRulerX + (isCm ? 1.2 : 0.6) * pxPerMm, ty);
    if (isCm) {
      ctx.fillText(`${mm / 10}`, vRulerX - 3.0 * pxPerMm, ty + 0.65 * pxPerMm);
    }
  }
  const vEndY = vRulerStartY + design.heightMm * pxPerMm;
  ctx.moveTo(vRulerX - 2.0 * pxPerMm, vEndY);
  ctx.lineTo(vRulerX + 1.0 * pxPerMm, vEndY);
  ctx.stroke();

  ctx.save();
  ctx.translate(6.2 * pxPerMm, (originY + design.heightMm / 2) * pxPerMm);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.font = `bold ${Math.round(2.0 * pxPerMm)}px monospace`;
  ctx.fillText(`VERTICAL: ${design.heightMm.toFixed(1)} mm (${(design.heightMm / 10).toFixed(1)} cm)`, 0, 0);
  ctx.restore();
  ctx.textAlign = 'start';

  // Board outline (thin hairline guide for cutting copper board)
  ctx.strokeStyle = sheet === 'silkscreen_guide' ? '#000000' : '#444444';
  ctx.lineWidth = 0.4 * pxPerMm;
  ctx.strokeRect(originX * pxPerMm, originY * pxPerMm, design.widthMm * pxPerMm, design.heightMm * pxPerMm);

  if (sheet === 'silkscreen_guide') {
    // Draw dashed enclosure outer wall line at y = design.enclosureOuterBottomY
    ctx.save();
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 0.35 * pxPerMm;
    ctx.setLineDash([2.0 * pxPerMm, 1.2 * pxPerMm]);
    ctx.beginPath();
    ctx.moveTo(originX * pxPerMm, (originY + design.enclosureOuterBottomY) * pxPerMm);
    ctx.lineTo((originX + design.widthMm) * pxPerMm, (originY + design.enclosureOuterBottomY) * pxPerMm);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#b45309';
    ctx.font = `bold ${Math.round(1.15 * pxPerMm)}px monospace`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `FB80005 WALL (y=${design.enclosureOuterBottomY}mm)`,
      (originX + 2.4) * pxPerMm,
      (originY + design.enclosureOuterBottomY + 2.9) * pxPerMm
    );
    ctx.fillText(
      `+${(design.heightMm - design.enclosureOuterBottomY).toFixed(1)}mm OUTSIDE`,
      (originX + 2.4) * pxPerMm,
      (originY + design.enclosureOuterBottomY + 4.7) * pxPerMm
    );
    ctx.restore();

    // 1. Clean component outlines & NON-OVERLAPPING labels placed strictly away from every drill circle!
    design.components.forEach((comp) => {
      if (!comp.active) return;
      const isHv = comp.kind === 'varistor' || comp.id.includes('snub') || comp.id.startsWith('conn-ac-') || comp.id === 'conn-relay-out';
      ctx.strokeStyle = isHv ? '#9f1239' : '#1e293b';
      ctx.lineWidth = 0.45 * pxPerMm;
      ctx.strokeRect(
        (originX + comp.x) * pxPerMm,
        (originY + comp.y) * pxPerMm,
        comp.width * pxPerMm,
        comp.height * pxPerMm
      );

      ctx.fillStyle = '#0f172a';
      ctx.font = `bold ${Math.round(1.65 * pxPerMm)}px monospace`;
      ctx.textAlign = 'center';
      if (comp.kind === 'esp32') {
        ctx.fillText('ESP32 (CENTER 5CM)', (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + 18.0) * pxPerMm);
        ctx.font = `${Math.round(1.35 * pxPerMm)}px monospace`;
        ctx.fillText(`${design.espWidthMode}mm Pitch`, (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + 21.0) * pxPerMm);
      } else if (comp.kind === 'zmpt' || comp.id === 'mod-relay') {
        ctx.fillText(comp.label, (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + 18.0) * pxPerMm);
        if (comp.subLabel) {
          ctx.font = `${Math.round(1.35 * pxPerMm)}px monospace`;
          ctx.fillText(comp.subLabel, (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + 21.0) * pxPerMm);
        }
      } else if (comp.kind === 'terminal') {
        ctx.fillStyle = isHv ? '#9f1239' : '#0f172a';
        ctx.font = `bold ${Math.round(1.25 * pxPerMm)}px monospace`;
        ctx.fillText(comp.label, (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y - 1.1) * pxPerMm);
      } else if (comp.id === 'conn-ds18b20') {
        ctx.textAlign = 'right';
        ctx.font = `bold ${Math.round(1.35 * pxPerMm)}px monospace`;
        ctx.fillText('DS18B20 SOLDER', (originX + comp.x - 1.0) * pxPerMm, (originY + comp.y + 3.0) * pxPerMm);
      } else if (comp.id === 'res-temp-4k7') {
        ctx.textAlign = 'center';
        ctx.font = `bold ${Math.round(1.3 * pxPerMm)}px monospace`;
        ctx.fillText('R_TEMP 4.7k', (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + comp.height + 2.3) * pxPerMm);
      } else if (comp.id === 'comp-cap1000') {
        ctx.fillText('1000uF', (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + 3.0) * pxPerMm);
      } else if (comp.id === 'comp-cap100n') {
        ctx.textAlign = 'right';
        ctx.font = `bold ${Math.round(1.3 * pxPerMm)}px monospace`;
        ctx.fillText('100nF', (originX + comp.x - 1.0) * pxPerMm, (originY + comp.y + 2.5) * pxPerMm);
      } else if (comp.id === 'res-relay-pd') {
        ctx.font = `bold ${Math.round(1.3 * pxPerMm)}px monospace`;
        ctx.fillText('R_REL 4.7k', (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y + 5.2) * pxPerMm);
      } else if (comp.kind === 'varistor' || isHv) {
        ctx.fillText(comp.label, (originX + comp.x + comp.width / 2) * pxPerMm, (originY + comp.y - 1.2) * pxPerMm);
      } else if (comp.id.endsWith('-s')) {
        ctx.textAlign = 'right';
        ctx.font = `bold ${Math.round(1.3 * pxPerMm)}px monospace`;
        ctx.fillText(comp.label, (originX + comp.x - 0.8) * pxPerMm, (originY + comp.y + 5.6) * pxPerMm);
      } else if (comp.id.endsWith('-g')) {
        ctx.textAlign = 'left';
        ctx.font = `bold ${Math.round(1.3 * pxPerMm)}px monospace`;
        ctx.fillText(comp.label, (originX + comp.x + comp.width + 0.8) * pxPerMm, (originY + comp.y + 5.6) * pxPerMm);
      }
      ctx.textAlign = 'start';
    });

    // 2. Jumper wire paths with non-overlapping label positions
    design.jumpers.forEach((jmp) => {
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 0.65 * pxPerMm;
      ctx.setLineDash([2 * pxPerMm, 1.4 * pxPerMm]);
      ctx.beginPath();
      ctx.moveTo(mapX(jmp.x1), mapY(jmp.y1));
      ctx.lineTo(mapX(jmp.x2), mapY(jmp.y2));
      ctx.stroke();
      ctx.setLineDash([]);

      const midX = (jmp.x1 + jmp.x2) / 2;
      const midY = (jmp.y1 + jmp.y2) / 2;
      let lblX = midX;
      let lblY = midY - 1.2;
      let lblAlign: CanvasTextAlign = 'center';
      if (jmp.id === 'J3V3') {
        lblX = jmp.x1 + (jmp.x2 - jmp.x1) * 0.86;
        lblY = jmp.y1 + (jmp.y2 - jmp.y1) * 0.86 - 1.8;
        lblAlign = 'center';
      } else if (jmp.id === 'J_3V3_Z') {
        lblX = midX - 2.0;
        lblY = midY - 1.6;
        lblAlign = 'right';
      } else if (jmp.id === 'J5V') {
        lblX = jmp.x1 - 1.6;
        lblY = jmp.y1 - 1.6;
        lblAlign = 'right';
      } else if (jmp.id === 'J_REL') {
        lblX = midX;
        lblY = midY - 1.5;
        lblAlign = 'center';
      }

      ctx.fillStyle = '#b91c1c';
      ctx.font = `bold ${Math.round(1.3 * pxPerMm)}px monospace`;
      ctx.textAlign = lblAlign;
      ctx.fillText(jmp.id, mapX(lblX), mapY(lblY));
      ctx.textAlign = 'start';
    });

    // 3. Crisp circular Drill Targets (thin 0.15mm rings so 2.54mm headers remain clearly hollow)
    const drawDrillTarget = (cx: number, cy: number, outerRmm: number, drillMm: number) => {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx, cy, outerRmm * pxPerMm, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 0.15 * pxPerMm;
      ctx.beginPath();
      ctx.arc(cx, cy, outerRmm * pxPerMm, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, (drillMm / 2) * pxPerMm, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#000000';
      ctx.beginPath();
      ctx.arc(cx, cy, 0.10 * pxPerMm, 0, Math.PI * 2);
      ctx.fill();
    };

    design.pads.forEach((pad) => {
      const rMm = Math.min(pad.diameter, pad.height ?? pad.diameter) / 2;
      drawDrillTarget(mapX(pad.x), mapY(pad.y), Math.max(0.85, rMm), pad.drill);
    });
    design.alignmentMarks.forEach((m) => {
      drawDrillTarget(mapX(m.x), mapY(m.y), Math.max(2.3, m.drill / 2 + 0.7), m.drill);
    });

    ctx.fillStyle = '#000000';
    ctx.font = `bold ${Math.round(1.8 * pxPerMm)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(
      `FB80005 CUT: ${design.widthMm.toFixed(1)} x ${design.heightMm.toFixed(1)} mm | +7.0mm PROTRUDING TERMINALS (OUTSIDE 82mm WALL) | ESP32 ${design.espWidthMode}mm`,
      (originX + design.widthMm / 2) * pxPerMm,
      (originY + design.heightMm + 11.2) * pxPerMm
    );
    ctx.textAlign = 'start';
    return setPngDpiDataUrl(canvas.toDataURL('image/png'), dpi);
  }

  // Copper etching sheet (pure solid black toner)
  const targetLayer: CopperLayer = sheet === 'bottom_transfer' ? 'bottom' : 'top';

  // Render connected GND copper pour cleanly (even-odd winding cuts out all isolation moats & thermal reliefs)
  if (design.pourEnabled && design.groundPours.length > 0) {
    ctx.fillStyle = '#000000';
    design.groundPours
      .filter((p) => p.layer === targetLayer)
      .forEach((pour) => {
        if (pour.outerRing.length < 3) return;
        ctx.beginPath();
        ctx.moveTo(mapX(pour.outerRing[0].x), mapY(pour.outerRing[0].y));
        for (let i = 1; i < pour.outerRing.length; i++) {
          ctx.lineTo(mapX(pour.outerRing[i].x), mapY(pour.outerRing[i].y));
        }
        ctx.closePath();
        pour.holes.forEach((hole) => {
          if (hole.length < 3) return;
          ctx.moveTo(mapX(hole[0].x), mapY(hole[0].y));
          for (let i = 1; i < hole.length; i++) {
            ctx.lineTo(mapX(hole[i].x), mapY(hole[i].y));
          }
          ctx.closePath();
        });
        ctx.fill('evenodd');
      });
  }

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#000000';
  design.traces.forEach((trace) => {
    if (trace.layer !== targetLayer || trace.points.length < 2) return;
    ctx.lineWidth = trace.width * pxPerMm;
    ctx.beginPath();
    ctx.moveTo(mapX(trace.points[0].x), mapY(trace.points[0].y));
    for (let i = 1; i < trace.points.length; i++) {
      ctx.lineTo(mapX(trace.points[i].x), mapY(trace.points[i].y));
    }
    ctx.stroke();
  });

  // Anti-tear copper teardrop fillets at every trace-to-pad junction
  ctx.fillStyle = '#000000';
  collectLayerTeardrops(design, targetLayer).forEach((td) => {
    ctx.beginPath();
    ctx.moveTo(mapX(td.points[0].x), mapY(td.points[0].y));
    for (let i = 1; i < td.points.length; i++) {
      ctx.lineTo(mapX(td.points[i].x), mapY(td.points[i].y));
    }
    ctx.closePath();
    ctx.fill();
  });

  // Elongated oval / circle / rect anti-burr pads + enlarged crisp visible pilot drill center
  design.pads.forEach((pad) => {
    if (pad.layers !== 'both' && pad.layers !== targetLayer) return;
    const cx = mapX(pad.x);
    const cy = mapY(pad.y);
    const wPx = pad.diameter * pxPerMm;
    const hPx = (pad.height ?? pad.diameter) * pxPerMm;

    ctx.fillStyle = '#000000';
    drawCanvasStadiumPad(ctx, cx, cy, wPx, hPx, pad.shape);

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, (getPrintablePilotDrillMm(pad) / 2) * pxPerMm, 0, Math.PI * 2);
    ctx.fill();
  });

  design.alignmentMarks.forEach((mark) => {
    const cx = mapX(mark.x);
    const cy = mapY(mark.y);
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2.3, mark.drill / 2 + 0.7) * pxPerMm, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, (getPrintableAlignmentDrillMm(mark) / 2) * pxPerMm, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = '#000000';
  ctx.font = `bold ${Math.round(1.85 * pxPerMm)}px monospace`;
  ctx.textAlign = 'center';
  ctx.fillText('[TOP BAY: ESP32 5CM + DS18B20 SOLDER]', mapX(45.0), (originY - 2.2) * pxPerMm);
  ctx.fillText('[OUTSIDE BOX: 5V IN + AC IN (L1/N/L2/L3) + CONTACTOR (A1/A2)]', mapX(82.0), (originY + design.heightMm + 3.6) * pxPerMm);
  ctx.fillText(
    `FB80005 CUT: ${design.widthMm.toFixed(1)} x ${design.heightMm.toFixed(1)} mm  |  ESP32: ${design.espWidthMode} mm`,
    (originX + design.widthMm / 2) * pxPerMm,
    (originY + design.heightMm + 8.5) * pxPerMm
  );
  ctx.fillText(
    sheet === 'top_transfer'
      ? 'TOP COPPER: TONER FACE-DOWN ON TOP (VIA-TO-VIA BRIDGES ONLY - PINS SOLDER ON BOTTOM)'
      : 'BOTTOM COPPER: TONER FACE-DOWN ON BOTTOM (THICK DIY TRACES + ANTI-BURR PADS)',
    (originX + design.widthMm / 2) * pxPerMm,
    (originY + design.heightMm + 13.0) * pxPerMm
  );
  ctx.fillText(
    `VERIFY HORIZONTAL 14.0cm & VERTICAL ${(design.heightMm / 10).toFixed(1)}cm BARS BEFORE ETCHING`,
    (originX + design.widthMm / 2) * pxPerMm,
    (originY + design.heightMm + 17.5) * pxPerMm
  );
  ctx.textAlign = 'start';

  return setPngDpiDataUrl(canvas.toDataURL('image/png'), dpi);
}
