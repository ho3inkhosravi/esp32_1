import polygonClipping from 'polygon-clipping';
import type { Ring, Polygon } from 'polygon-clipping';
import type { CopperLayer, PcbDesign, PcbPad } from './pcbGenerator';

export interface PcbCopperPour {
  id: string;
  net: 'GND';
  layer: CopperLayer;
  outerRing: { x: number; y: number }[];
  holes: { x: number; y: number }[][];
  areaMm2: number;
}

export interface PcbKeepoutZone {
  id: string;
  kind: 'antenna' | 'hv_220v' | 'mounting_hole' | 'terminal_bay';
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

const isHvCopperNet = (net: string): boolean =>
  net.startsWith('AC_') || net.startsWith('SNUB_') || /^ZMPT\d+_[LN]$/.test(net) || net === 'REL_NO' || net === 'REL_COM' || net === 'REL_NC';

function signedAreaRing(ring: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

function closeRing(pts: [number, number][]): Ring {
  if (pts.length === 0) return [];
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-6) {
    return [...pts, [first[0], first[1]]];
  }
  return [...pts.slice(0, -1), [first[0], first[1]]];
}

function ringToPoints(ring: Ring): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (i === ring.length - 1 && out.length > 0 && Math.hypot(x - out[0].x, y - out[0].y) < 1e-4) {
      continue;
    }
    if (out.length === 0 || Math.hypot(x - out[out.length - 1].x, y - out[out.length - 1].y) > 1e-4) {
      out.push({ x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) });
    }
  }
  return out;
}

export function buildCircleRing(cx: number, cy: number, r: number, steps = 40): Ring {
  const pts: [number, number][] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return closeRing(pts);
}

export function buildRoundedRectRing(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cornerRadius: number,
  cornerSteps = 10
): Ring {
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  const minX = Math.min(x1, x2);
  const minY = Math.min(y1, y2);
  const r = Math.max(0.05, Math.min(cornerRadius, w / 2 - 1e-4, h / 2 - 1e-4));
  const corners = [
    { cx: minX + w - r, cy: minY + h - r, a0: 0 },
    { cx: minX + r, cy: minY + h - r, a0: Math.PI / 2 },
    { cx: minX + r, cy: minY + r, a0: Math.PI },
    { cx: minX + w - r, cy: minY + r, a0: (Math.PI * 3) / 2 },
  ];
  const pts: [number, number][] = [];
  corners.forEach((c) => {
    for (let s = 0; s <= cornerSteps; s++) {
      const a = c.a0 + (s / cornerSteps) * (Math.PI / 2);
      pts.push([c.cx + r * Math.cos(a), c.cy + r * Math.sin(a)]);
    }
  });
  return closeRing(pts);
}

function buildCapsuleRing(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
  capSteps = 20
): Ring {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return buildCircleRing(ax, ay, r, capSteps * 2);
  const angle = Math.atan2(dy, dx);
  const pts: [number, number][] = [];
  for (let s = 0; s <= capSteps; s++) {
    const a = angle - Math.PI / 2 + (s / capSteps) * Math.PI;
    pts.push([bx + r * Math.cos(a), by + r * Math.sin(a)]);
  }
  for (let s = 0; s <= capSteps; s++) {
    const a = angle + Math.PI / 2 + (s / capSteps) * Math.PI;
    pts.push([ax + r * Math.cos(a), ay + r * Math.sin(a)]);
  }
  return closeRing(pts);
}

function buildPadExpandedPolygon(pad: PcbPad, expandMm: number): Polygon {
  const w = pad.diameter + expandMm * 2;
  const h = (pad.height ?? pad.diameter) + expandMm * 2;
  const minX = pad.x - w / 2;
  const minY = pad.y - h / 2;
  const maxX = pad.x + w / 2;
  const maxY = pad.y + h / 2;
  if (pad.shape === 'rect') {
    const cr = Math.min(pad.diameter, pad.height ?? pad.diameter) * 0.24 + expandMm;
    return [buildRoundedRectRing(minX, minY, maxX, maxY, cr, 10)];
  }
  if (Math.abs(w - h) < 0.04) {
    return [buildCircleRing(pad.x, pad.y, w / 2, 40)];
  }
  return [buildRoundedRectRing(minX, minY, maxX, maxY, Math.min(w, h) / 2, 12)];
}

/**
 * Generates 4-spoke thermal relief isolation arc moats around a GND pad (optional).
 */
function buildThermalReliefMoatPolygons(
  pad: PcbPad,
  innerRadiusMarginMm = 0.14,
  moatWidthMm = 0.85,
  spokeWidthMm = 0.78
): Polygon[] {
  const baseR = Math.max(pad.diameter, pad.height ?? pad.diameter) / 2;
  const rIn = baseR + innerRadiusMarginMm;
  const rOut = rIn + moatWidthMm;
  const halfSpoke = spokeWidthMm / 2;

  const halfAngIn = Math.asin(Math.min(0.8, halfSpoke / rIn));
  const halfAngOut = Math.asin(Math.min(0.8, halfSpoke / rOut));

  const quadrants = [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2];
  const outPolys: Polygon[] = [];

  for (const q0 of quadrants) {
    const q1 = q0 + Math.PI / 2;
    const aStartOut = q0 + halfAngOut;
    const aEndOut = q1 - halfAngOut;
    const aStartIn = q0 + halfAngIn;
    const aEndIn = q1 - halfAngIn;

    if (aEndOut <= aStartOut + 0.1 || aEndIn <= aStartIn + 0.1) continue;
    const steps = 16;
    const pts: [number, number][] = [];
    for (let s = 0; s <= steps; s++) {
      const a = aStartOut + (s / steps) * (aEndOut - aStartOut);
      pts.push([pad.x + rOut * Math.cos(a), pad.y + rOut * Math.sin(a)]);
    }
    for (let s = steps; s >= 0; s--) {
      const a = aStartIn + (s / steps) * (aEndIn - aStartIn);
      pts.push([pad.x + rIn * Math.cos(a), pad.y + rIn * Math.sin(a)]);
    }
    outPolys.push([closeRing(pts)]);
  }
  return outPolys;
}

function sanitizePolygon(poly: Polygon, snap = 1e4): Polygon | null {
  const cleanRings: Ring[] = [];
  for (const ring of poly) {
    const out: Ring = [];
    for (const pt of ring) {
      const sx = Math.round(pt[0] * snap) / snap;
      const sy = Math.round(pt[1] * snap) / snap;
      if (out.length === 0 || Math.hypot(sx - out[out.length - 1][0], sy - out[out.length - 1][1]) > 1e-4) {
        out.push([sx, sy]);
      }
    }
    if (out.length >= 3) {
      const closed = closeRing(out);
      const area = Math.abs(signedAreaRing(closed.slice(0, -1)));
      if (closed.length >= 4 && area > 0.02) {
        cleanRings.push(closed);
      }
    }
  }
  return cleanRings.length > 0 ? cleanRings : null;
}

export function safePolygonUnion(rawPolys: Polygon[]): Polygon[] {
  const polys = rawPolys.map((p) => sanitizePolygon(p, 1e4)).filter((p): p is Polygon => p !== null);
  if (polys.length === 0) return [];
  if (polys.length === 1) return [polys[0]];
  try {
    return polygonClipping.union(polys[0], ...polys.slice(1));
  } catch {
    let acc: Polygon[] = [polys[0]];
    for (let i = 1; i < polys.length; i++) {
      try {
        acc = polygonClipping.union(acc[0], ...acc.slice(1), polys[i]);
      } catch {
        acc.push(polys[i]);
      }
    }
    return acc;
  }
}

function polygonNetArea(poly: Polygon): number {
  if (poly.length === 0) return 0;
  let area = Math.abs(signedAreaRing(poly[0].slice(0, -1)));
  for (let i = 1; i < poly.length; i++) {
    area -= Math.abs(signedAreaRing(poly[i].slice(0, -1)));
  }
  return Math.max(0, area);
}

/**
 * Generates an engineered, RF/HV-safe, anti-noise connected GND copper pour
 * for Fiber Laser PCB ablation & DIY etching:
 * - Uniformly fills empty low-voltage regions on the bottom copper sheet
 * - Enforces thick isolation moats (`isolationMm`, default 1.15mm) around every non-GND trace & pad (including NC)
 * - Strictly excludes Wi-Fi antenna keepout, 220VAC Snubber HV pocket (>=4.5mm), bottom AC terminal bay, & M3 holes
 * - Adds 4-spoke thermal relief moats on GND pads for effortless soldering
 * - Prunes tiny pinhole slivers and any disconnected/floating dead copper islands!
 */
export function buildBottomGroundPour(
  design: Omit<PcbDesign, 'drc'>,
  isolationMm = 1.15,
  gndThermalRelief = false
): { pours: PcbCopperPour[]; keepouts: PcbKeepoutZone[]; fillPercent: number } {
  const edgeInset = 0.95;
  const baseBoard: Polygon = [
    buildRoundedRectRing(
      edgeInset,
      edgeInset,
      design.widthMm - edgeInset,
      design.heightMm - edgeInset,
      1.6,
      10
    ),
  ];

  const exclusions: Polygon[] = [];
  const keepouts: PcbKeepoutZone[] = [];

  // 1. Wi-Fi / BT 2.4GHz Antenna Keepout (zero GND copper under RF antenna)
  const ka = design.keepoutAntennaRect;
  const antPad = 0.85;
  const antZone: PcbKeepoutZone = {
    id: 'ko-antenna',
    kind: 'antenna',
    x: Number((ka.x - antPad).toFixed(2)),
    y: Number((ka.y - antPad).toFixed(2)),
    width: Number((ka.width + antPad * 2).toFixed(2)),
    height: Number((ka.height + antPad * 2).toFixed(2)),
    label: 'WIFI ANTENNA KEEPOUT',
  };
  keepouts.push(antZone);
  exclusions.push([
    buildRoundedRectRing(antZone.x, antZone.y, antZone.x + antZone.width, antZone.y + antZone.height, 0.8, 8),
  ]);

  // 2. Right-Bottom 220VAC Snubber & COIL/SNUB HV Isolation Pocket (>= 4.5mm creepage, derived dynamically)
  const snubPads = design.pads.filter((p) => p.net.startsWith('SNUB_'));
  const minSnubPadX = snubPads.length > 0
    ? Math.min(...snubPads.map((p) => p.x - p.diameter / 2))
    : design.hvIsolationLineX + 2.5;
  const minSnubPadY = snubPads.length > 0
    ? Math.min(...snubPads.map((p) => p.y - (p.height ?? p.diameter) / 2))
    : design.hvIsolationLineY + 5.0;
  const hvMinX = Math.max(0, Math.min(design.hvIsolationLineX - 2.3, minSnubPadX - 4.65));
  const hvMinY = Math.max(0, Math.min(design.hvIsolationLineY - 0.5, minSnubPadY - 4.65));
  const hvZone: PcbKeepoutZone = {
    id: 'ko-hv-snubber',
    kind: 'hv_220v',
    x: Number(hvMinX.toFixed(2)),
    y: Number(hvMinY.toFixed(2)),
    width: Number((design.widthMm - hvMinX).toFixed(2)),
    height: Number((design.heightMm - hvMinY).toFixed(2)),
    label: 'HV 220V SNUBBER (>=4.5mm)',
  };
  keepouts.push(hvZone);
  exclusions.push([
    buildRoundedRectRing(hvZone.x, hvZone.y, design.widthMm, design.heightMm, 1.0, 8),
  ]);

  // 3. Bottom 220V AC Screw Terminal Bay (computed dynamically from ZMPT L/N, Relay NO/COM/NC, and COIL/SNUB pads/terminals, keeping LV conn-5v grounded)
  const hvTermComps = design.components.filter(
    (c) => c.id === 'conn-ac-in' || c.id === 'conn-contactor-out' || c.id.startsWith('conn-ac-') || c.id === 'conn-relay-out' || c.id === 'conn-snubber'
  );
  const hvTermPads = design.pads.filter((p) => isHvCopperNet(p.net) && !p.net.startsWith('SNUB_'));
  const termMinX = hvTermComps.length > 0
    ? Math.max(
        0,
        Math.min(
          ...hvTermComps.map((c) => c.x),
          ...(hvTermPads.length > 0 ? hvTermPads.map((p) => p.x - p.diameter / 2 - 4.75) : [999])
        )
      )
    : 39.5;
  const termStartY = hvTermPads.length > 0
    ? Math.min(...hvTermPads.map((p) => p.y - (p.height ?? p.diameter) / 2)) - 4.75
    : design.heightMm - 18.0;
  const termZone: PcbKeepoutZone = {
    id: 'ko-ac-terminal-bay',
    kind: 'terminal_bay',
    x: Number(termMinX.toFixed(2)),
    y: Number(termStartY.toFixed(2)),
    width: Number((design.widthMm - termMinX).toFixed(2)),
    height: Number((design.heightMm - termStartY).toFixed(2)),
    label: '220V TERMINAL KEEPOUT',
  };
  keepouts.push(termZone);
  exclusions.push([
    buildRoundedRectRing(termZone.x, termZone.y, design.widthMm, design.heightMm, 0.8, 8),
  ]);

  // 4. 2 Diagonal Corner M3 Mounting Holes (keep copper 3.85mm clear so steel screw never shorts GND)
  for (const m of design.alignmentMarks) {
    const rHole = Math.max(3.85, m.drill / 2 + 2.25);
    keepouts.push({
      id: `ko-mount-${m.id}`,
      kind: 'mounting_hole',
      x: Number((m.x - rHole).toFixed(2)),
      y: Number((m.y - rHole).toFixed(2)),
      width: Number((rHole * 2).toFixed(2)),
      height: Number((rHole * 2).toFixed(2)),
      label: `${m.id} M3 CLEARANCE`,
    });
    exclusions.push([buildCircleRing(m.x, m.y, rHole, 40)]);
  }

  // 5. Strict Isolation Moats around EVERY non-GND trace (220V HV nets get >= 4.70mm HV halo)
  for (const trace of design.traces) {
    if (trace.layer !== 'bottom' || trace.net === 'GND' || trace.points.length < 2) continue;
    const moat = isHvCopperNet(trace.net) ? Math.max(4.7, isolationMm) : isolationMm;
    const expandR = trace.width / 2 + moat;
    for (let s = 0; s < trace.points.length - 1; s++) {
      const a = trace.points[s];
      const b = trace.points[s + 1];
      exclusions.push([buildCapsuleRing(a.x, a.y, b.x, b.y, expandR, 20)]);
    }
  }

  // 6. Strict Isolation Moats around EVERY non-GND pad (including NC pins!) + Direct Solid Connect (or optional Thermal Relief) on GND pads
  const gndSeedPolys: Polygon[] = [];

  for (const trace of design.traces) {
    if (trace.layer !== 'bottom' || trace.net !== 'GND' || trace.points.length < 2) continue;
    const r = trace.width / 2;
    for (let s = 0; s < trace.points.length - 1; s++) {
      const a = trace.points[s];
      const b = trace.points[s + 1];
      gndSeedPolys.push([buildCapsuleRing(a.x, a.y, b.x, b.y, r, 16)]);
    }
  }

  for (const pad of design.pads) {
    if (pad.layers !== 'both' && pad.layers !== 'bottom') continue;
    if (pad.net === 'GND') {
      gndSeedPolys.push(buildPadExpandedPolygon(pad, 0));
      if (gndThermalRelief) {
        const reliefMoats = buildThermalReliefMoatPolygons(pad, 0.14, 0.85, 0.78);
        reliefMoats.forEach((rm) => exclusions.push(rm));
      }
      continue;
    }
    const moat = isHvCopperNet(pad.net) ? Math.max(4.7, isolationMm) : isolationMm;
    exclusions.push(buildPadExpandedPolygon(pad, moat));
  }

  // 7. Also exclude non-GND teardrops so thickened junctions retain exact isolation clearance
  for (const trace of design.traces) {
    if (trace.layer !== 'bottom' || trace.net === 'GND' || trace.points.length < 2) continue;
    const moat = isHvCopperNet(trace.net) ? Math.max(4.7, isolationMm) : isolationMm;
    for (const pad of design.pads) {
      if (pad.net !== trace.net) continue;
      if (pad.layers !== 'both' && pad.layers !== 'bottom') continue;
      for (let i = 0; i < trace.points.length; i++) {
        const pt = trace.points[i];
        if (Math.hypot(pt.x - pad.x, pt.y - pad.y) <= 0.25) {
          const neighbor = trace.points[i + 1] ?? trace.points[i - 1];
          if (neighbor) {
            exclusions.push([
              buildCapsuleRing(pad.x, pad.y, neighbor.x, neighbor.y, trace.width / 2 + moat, 18),
            ]);
          }
        }
      }
    }
  }

  // 8. Boolean Subtraction: Base Copper - Union(All Exclusions)
  const mergedExclusions = safePolygonUnion(exclusions);
  let rawPourPolys: Polygon[] = [];
  if (mergedExclusions.length === 0) {
    rawPourPolys = [baseBoard];
  } else {
    try {
      rawPourPolys = polygonClipping.difference(baseBoard, ...mergedExclusions);
    } catch {
      rawPourPolys = [baseBoard];
      for (const ex of mergedExclusions) {
        try {
          rawPourPolys = polygonClipping.difference(rawPourPolys[0], ...rawPourPolys.slice(1), ex);
        } catch {
          // continue safely on degenerate sliver
        }
      }
    }
  }

  const gndSeedUnion = safePolygonUnion(gndSeedPolys);

  // 9. Prune tiny pinhole interior holes (< 0.55 mm²) and remove ANY island disconnected from GND!
  const finalPours: PcbCopperPour[] = [];
  let totalAreaMm2 = 0;

  rawPourPolys.forEach((poly, idx) => {
    if (poly.length === 0) return;
    const outer = poly[0];
    const outerArea = Math.abs(signedAreaRing(outer.slice(0, -1)));
    if (outerArea < 7.0) return; // Skip tiny slivers / dead islands

    const cleanHoles = poly.slice(1).filter((hole) => {
      const hArea = Math.abs(signedAreaRing(hole.slice(0, -1)));
      return hArea >= 0.95;
    });
    const cleanPoly: Polygon = [outer, ...cleanHoles];

    // Check overlap with grounded copper seed net to prevent floating EMI islands
    let connectedToGnd = false;
    if (gndSeedUnion.length > 0) {
      try {
        const inter = polygonClipping.intersection(cleanPoly, ...gndSeedUnion);
        const interArea = inter.reduce((sum, p) => sum + polygonNetArea(p), 0);
        if (interArea >= 0.35) {
          connectedToGnd = true;
        }
      } catch {
        connectedToGnd = outerArea >= 25.0;
      }
    }
    if (!connectedToGnd) return;

    const netArea = polygonNetArea(cleanPoly);
    if (netArea < 6.5) return;

    totalAreaMm2 += netArea;
    finalPours.push({
      id: `gnd-pour-${idx + 1}`,
      net: 'GND',
      layer: 'bottom',
      outerRing: ringToPoints(outer),
      holes: cleanHoles.map((h) => ringToPoints(h)),
      areaMm2: Number(netArea.toFixed(2)),
    });
  });

  const boardArea = design.widthMm * design.heightMm;
  const fillPercent = Number(((totalAreaMm2 / boardArea) * 100).toFixed(1));

  return {
    pours: finalPours,
    keepouts,
    fillPercent,
  };
}

/**
 * Computes exact negative copper-ablation zones (`LASER_ABLATE` DXF layer)
 * for direct Fiber Laser machining:
 * `Board Perimeter (146×77mm) - Union(All Final Bottom Copper)`
 * Burning ONLY these regions removes all isolation moats, thermal relief slots,
 * RF keepouts, and HV 220V creepage zones while keeping all traces, pads, and GND planes intact!
 */
export function buildFiberLaserAblationPolygons(
  design: PcbDesign,
  dx: (x: number) => number,
  dy: (y: number) => number,
  finalBottomCopperPolys: Polygon[]
): Polygon[] {
  const x0 = Math.min(dx(0), dx(design.widthMm));
  const x1 = Math.max(dx(0), dx(design.widthMm));
  const y0 = Math.min(dy(0), dy(design.heightMm));
  const y1 = Math.max(dy(0), dy(design.heightMm));

  const fullBoard: Polygon = [buildRoundedRectRing(x0, y0, x1, y1, 2.0, 14)];
  const mergedCopper = safePolygonUnion(finalBottomCopperPolys);
  if (mergedCopper.length === 0) return [fullBoard];

  let ablate: Polygon[];
  try {
    ablate = polygonClipping.difference(fullBoard, ...mergedCopper);
  } catch {
    ablate = [fullBoard];
    for (const c of mergedCopper) {
      try {
        ablate = polygonClipping.difference(ablate[0], ...ablate.slice(1), c);
      } catch {
        // ignore degenerate sliver
      }
    }
  }

  return ablate
    .map((poly) => {
      if (poly.length === 0) return null;
      const outerArea = Math.abs(signedAreaRing(poly[0].slice(0, -1)));
      if (outerArea < 0.25) return null;
      const holes = poly.slice(1).filter((h) => Math.abs(signedAreaRing(h.slice(0, -1))) >= 0.45);
      return [poly[0], ...holes] as Polygon;
    })
    .filter((p): p is Polygon => p !== null);
}

function pointToSegDist2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segToSegDist2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): number {
  const ccw = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) =>
    (y3 - y1) * (x2 - x1) - (y2 - y1) * (x3 - x1);
  const d1 = ccw(cx, cy, dx, dy, ax, ay);
  const d2 = ccw(cx, cy, dx, dy, bx, by);
  const d3 = ccw(ax, ay, bx, by, cx, cy);
  const d4 = ccw(ax, ay, bx, by, dx, dy);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }
  return Math.min(
    pointToSegDist2D(ax, ay, cx, cy, dx, dy),
    pointToSegDist2D(bx, by, cx, cy, dx, dy),
    pointToSegDist2D(cx, cy, ax, ay, bx, by),
    pointToSegDist2D(dx, dy, ax, ay, bx, by)
  );
}

/**
 * Verifies LV clearance, HV 220V creepage (>= 4.50mm), and Wi-Fi antenna keepout
 * across all generated GND pour polygons using fast bounding-box pre-filtering.
 */
export function verifyGroundPourDrc(
  design: Omit<PcbDesign, 'drc'>,
  pours: PcbCopperPour[],
  isolationMm: number
): { violations: string[]; minPourClearanceMm: number } {
  const violations: string[] = [];
  let minPourClearanceMm = 99;
  if (pours.length === 0) return { violations, minPourClearanceMm };

  const ka = design.keepoutAntennaRect;
  const reqLvClearance = Math.max(0.76, isolationMm * 0.8);

  // Extract boundary segments with bounding boxes for fast distance queries
  const segs: { ax: number; ay: number; bx: number; by: number; minX: number; maxX: number; minY: number; maxY: number }[] = [];
  for (const pour of pours) {
    const allRings = [pour.outerRing, ...pour.holes];
    for (const ring of allRings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        segs.push({
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
          minX: Math.min(a.x, b.x),
          maxX: Math.max(a.x, b.x),
          minY: Math.min(a.y, b.y),
          maxY: Math.max(a.y, b.y),
        });
        // Antenna keepout check
        if (
          a.x > ka.x + 0.15 &&
          a.x < ka.x + ka.width - 0.15 &&
          a.y > ka.y + 0.15 &&
          a.y < ka.y + ka.height - 0.15
        ) {
          violations.push(`صفحه GND وارد حریم آنتن وای‌فای شده است (${a.x.toFixed(1)}, ${a.y.toFixed(1)})`);
        }
      }
    }
  }

  // Check against all non-GND traces
  for (const tr of design.traces) {
    if (tr.layer !== 'bottom' || tr.net === 'GND' || tr.points.length < 2) continue;
    const isHv = isHvCopperNet(tr.net);
    const minReq = isHv ? 4.5 : reqLvClearance;
    const padRadius = tr.width / 2;
    const searchMargin = minReq + padRadius + 0.5;

    for (let k = 0; k < tr.points.length - 1; k++) {
      const p1 = tr.points[k];
      const p2 = tr.points[k + 1];
      const tMinX = Math.min(p1.x, p2.x) - searchMargin;
      const tMaxX = Math.max(p1.x, p2.x) + searchMargin;
      const tMinY = Math.min(p1.y, p2.y) - searchMargin;
      const tMaxY = Math.max(p1.y, p2.y) + searchMargin;

      for (const s of segs) {
        if (s.maxX < tMinX || s.minX > tMaxX || s.maxY < tMinY || s.minY > tMaxY) continue;
        const d = segToSegDist2D(p1.x, p1.y, p2.x, p2.y, s.ax, s.ay, s.bx, s.by) - padRadius;
        if (d < minPourClearanceMm) minPourClearanceMm = d;
        if (d < minReq) {
          violations.push(
            `نزدیکی صفحه GND به مسیر ${tr.id} (${tr.net}): ${d.toFixed(2)}mm (حداقل ${minReq.toFixed(2)}mm)`
          );
          break;
        }
      }
    }
  }

  // Check against all non-GND pads (including NC pins)
  for (const pad of design.pads) {
    if ((pad.layers !== 'both' && pad.layers !== 'bottom') || pad.net === 'GND') continue;
    const isHv = isHvCopperNet(pad.net);
    const minReq = isHv ? 4.5 : reqLvClearance;
    const padHalfW = pad.diameter / 2;
    const padHalfH = (pad.height ?? pad.diameter) / 2;
    const padMaxR = Math.max(padHalfW, padHalfH);
    const searchMargin = minReq + padMaxR + 0.5;

    for (const s of segs) {
      if (
        s.maxX < pad.x - searchMargin ||
        s.minX > pad.x + searchMargin ||
        s.maxY < pad.y - searchMargin ||
        s.minY > pad.y + searchMargin
      ) {
        continue;
      }
      // Compute capsule spine of pad
      let ax = pad.x;
      let ay = pad.y;
      let bx = pad.x;
      let by = pad.y;
      let r = padHalfW;
      if (pad.diameter >= (pad.height ?? pad.diameter)) {
        r = padHalfH;
        const hs = Math.max(0, padHalfW - r);
        ax -= hs;
        bx += hs;
      } else {
        r = padHalfW;
        const hs = Math.max(0, padHalfH - r);
        ay -= hs;
        by += hs;
      }
      const d = segToSegDist2D(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by) - r;
      if (d < minPourClearanceMm) minPourClearanceMm = d;
      if (d < minReq) {
        violations.push(
          `نزدیکی صفحه GND به پد ${pad.id} (${pad.net}): ${d.toFixed(2)}mm (حداقل ${minReq.toFixed(2)}mm)`
        );
        break;
      }
    }
  }

  return { violations, minPourClearanceMm };
}
