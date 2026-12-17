import polygonClipping from 'polygon-clipping';
import type { Ring, Polygon } from 'polygon-clipping';
import {
  collectLayerTeardrops,
  type CopperLayer,
  type PcbDesign,
  type PcbPad,
} from './pcbGenerator';
import { buildFiberLaserAblationPolygons } from './pcbPour';

interface PcbPoint {
  x: number;
  y: number;
}

export type DxfStencilMode = 'stencil_combo' | 'stencil_single' | 'fiber_laser_bottom';
export type DxfLaserLayerScope = 'ablate_only' | 'both' | 'copper_only';

export interface DxfExportOptions {
  mirrorX?: boolean;
  includeLaserAblate?: boolean;
  laserLayerScope?: DxfLaserLayerScope;
  includeHatch?: boolean;
}

interface DxfVertex {
  x: number;
  y: number;
  bulge: number; // tan(sweepAngle / 4), +CCW / -CW in right-handed DXF XY
}

interface DxfHatchBoundary {
  isOuter: boolean;
  vertices: DxfVertex[];
}

type DxfPrimitive =
  | { kind: 'circle'; layer: string; cx: number; cy: number; r: number }
  | { kind: 'lwpolyline'; layer: string; closed: boolean; vertices: DxfVertex[] }
  | { kind: 'line'; layer: string; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'hatch'; layer: string; boundaries: DxfHatchBoundary[] };

export interface DxfExportStats {
  circleCount: number;
  polylineCount: number;
  lineCount: number;
  hatchCount: number;
  arcSegmentCount: number;
  totalVertices: number;
  layerNames: string[];
}

const fmt = (n: number): string => {
  const clean = Math.abs(n) < 1e-6 ? 0 : n;
  return clean.toFixed(4);
};

function signedArea(ring: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

function pointToSegDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function pointInRawRing(px: number, py: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInRawPolygon(px: number, py: number, poly: Polygon): boolean {
  if (poly.length === 0 || !pointInRawRing(px, py, poly[0])) return false;
  for (let i = 1; i < poly.length; i++) {
    if (pointInRawRing(px, py, poly[i])) return false;
  }
  return true;
}

function minDistToRawPolygon(px: number, py: number, poly: Polygon): number {
  let minD = Infinity;
  const pt: [number, number] = [px, py];
  for (const ring of poly) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
      const d = pointToSegDist(pt, a, b);
      if (d < minD) minD = d;
    }
  }
  return minD;
}

function makeCircleVertices(cx: number, cy: number, r: number, winding: 'ccw' | 'cw'): DxfVertex[] {
  const b = winding === 'cw' ? -1.0 : 1.0;
  return [
    { x: cx - r, y: cy, bulge: b },
    { x: cx + r, y: cy, bulge: b },
  ];
}

function circumcircle(
  a: [number, number],
  b: [number, number],
  c: [number, number]
): { cx: number; cy: number; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-7) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const cx = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const cy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  if (!Number.isFinite(r) || r < 0.12 || r > 50) return null;
  return { cx, cy, r };
}

function normalizeAngleDiff(target: number, source: number): number {
  let d = target - source;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Generates an intermediate high-density closed ring for polygon-clipping boolean union.
 * Output vertices will later be collapsed back into pure DXF CIRCLE + bulge ARC entities.
 */
function buildArcRing(
  cx: number,
  cy: number,
  r: number,
  segments = 72
): Ring {
  const ring: Ring = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    ring.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

function buildRoundedRectRing(
  cx: number,
  cy: number,
  w: number,
  h: number,
  cornerRadius: number,
  cornerSteps = 14
): Ring {
  const r = Math.max(0.05, Math.min(cornerRadius, w / 2 - 1e-4, h / 2 - 1e-4));
  const hw = w / 2 - r;
  const hh = h / 2 - r;
  const corners = [
    { x: cx + hw, y: cy + hh, a0: 0 },
    { x: cx - hw, y: cy + hh, a0: Math.PI / 2 },
    { x: cx - hw, y: cy - hh, a0: Math.PI },
    { x: cx + hw, y: cy - hh, a0: (Math.PI * 3) / 2 },
  ];
  const ring: Ring = [];
  corners.forEach((c) => {
    for (let s = 0; s <= cornerSteps; s++) {
      const a = c.a0 + (s / cornerSteps) * (Math.PI / 2);
      ring.push([c.x + r * Math.cos(a), c.y + r * Math.sin(a)]);
    }
  });
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

function buildPadPolygon(pad: PcbPad, dx: (x: number) => number, dy: (y: number) => number): Polygon {
  const cx = dx(pad.x);
  const cy = dy(pad.y);
  const w = pad.diameter;
  const h = pad.height ?? pad.diameter;

  if (pad.shape === 'rect') {
    const cr = Math.min(w, h) * 0.24; // Smooth rounded corners so laser never stops dead on 90°
    return [buildRoundedRectRing(cx, cy, w, h, cr, 14)];
  }
  if (Math.abs(w - h) < 0.04) {
    return [buildArcRing(cx, cy, w / 2, 72)];
  }
  return [buildRoundedRectRing(cx, cy, w, h, Math.min(w, h) / 2, 22)];
}

/**
 * Replaces sharp bends along a trace centerline with smooth circular fillet curves,
 * then builds a single smooth ribbon polygon (plus semicircular endcaps) for boolean union.
 */
function buildFilletedTracePolygons(
  rawPoints: PcbPoint[],
  width: number,
  dx: (x: number) => number,
  dy: (y: number) => number
): Polygon[] {
  if (rawPoints.length < 2) return [];
  const pts: [number, number][] = rawPoints.map((p) => [dx(p.x), dy(p.y)]);

  // Deduplicate adjacent identical points and merge strictly collinear intermediate segments
  const deduped: [number, number][] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = deduped[deduped.length - 1];
    if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) > 0.02) {
      deduped.push(pts[i]);
    }
  }
  if (deduped.length < 2) return [];
  const clean: [number, number][] = [deduped[0]];
  for (let i = 1; i < deduped.length - 1; i++) {
    const prev = clean[clean.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    const v1x = curr[0] - prev[0];
    const v1y = curr[1] - prev[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 1e-6 && l2 > 1e-6 && (v1x * v2x + v1y * v2y) / (l1 * l2) > 0.99995) {
      continue;
    }
    clean.push(curr);
  }
  clean.push(deduped[deduped.length - 1]);
  if (clean.length < 2) return [];

  const r = width / 2;
  const subSegs: (
    | { kind: 'line'; a: [number, number]; b: [number, number] }
    | { kind: 'arc'; cx: number; cy: number; rc: number; a0: number; sweep: number }
  )[] = [];

  let cursor = clean[0];
  for (let i = 1; i < clean.length - 1; i++) {
    const pPrev = clean[i - 1];
    const pCurr = clean[i];
    const pNext = clean[i + 1];

    const v1x = pPrev[0] - pCurr[0];
    const v1y = pPrev[1] - pCurr[1];
    const v2x = pNext[0] - pCurr[0];
    const v2y = pNext[1] - pCurr[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    const u1x = v1x / l1;
    const u1y = v1y / l1;
    const u2x = v2x / l2;
    const u2y = v2y / l2;

    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const interiorAngle = Math.acos(dot);

    if (interiorAngle > (174 * Math.PI) / 180 || interiorAngle < (12 * Math.PI) / 180) {
      subSegs.push({ kind: 'line', a: cursor, b: pCurr });
      cursor = pCurr;
      continue;
    }

    // Centerline bend radius smooth enough for laser cutting without violating clearance
    const halfTan = Math.tan(interiorAngle / 2);
    const maxTrim = Math.min(l1 * 0.42, l2 * 0.42, Math.hypot(pCurr[0] - cursor[0], pCurr[1] - cursor[1]) * 0.9);
    const targetRc = Math.max(r * 1.15, 1.35);
    const trim = Math.min(maxTrim, targetRc / halfTan);
    const rc = trim * halfTan;

    if (trim < 0.2 || rc < 0.25) {
      subSegs.push({ kind: 'line', a: cursor, b: pCurr });
      cursor = pCurr;
      continue;
    }

    const t1: [number, number] = [pCurr[0] + u1x * trim, pCurr[1] + u1y * trim];
    const t2: [number, number] = [pCurr[0] + u2x * trim, pCurr[1] + u2y * trim];

    if (Math.hypot(t1[0] - cursor[0], t1[1] - cursor[1]) > 0.02) {
      subSegs.push({ kind: 'line', a: cursor, b: t1 });
    }

    // Arc center sits along angle bisector at distance rc / sin(interiorAngle/2)
    const bx = u1x + u2x;
    const by = u1y + u2y;
    const bLen = Math.hypot(bx, by);
    if (bLen > 1e-6) {
      const distCenter = rc / Math.sin(interiorAngle / 2);
      const cx = pCurr[0] + (bx / bLen) * distCenter;
      const cy = pCurr[1] + (by / bLen) * distCenter;
      const a0 = Math.atan2(t1[1] - cy, t1[0] - cx);
      const a1 = Math.atan2(t2[1] - cy, t2[0] - cx);
      const sweep = normalizeAngleDiff(a1, a0);
      subSegs.push({ kind: 'arc', cx, cy, rc, a0, sweep });
      cursor = t2;
    } else {
      subSegs.push({ kind: 'line', a: cursor, b: pCurr });
      cursor = pCurr;
    }
  }
  const pLast = clean[clean.length - 1];
  if (Math.hypot(pLast[0] - cursor[0], pLast[1] - cursor[1]) > 0.02) {
    subSegs.push({ kind: 'line', a: cursor, b: pLast });
  }

  // Convert each line/arc centerline segment into a clean thick capsule polygon
  const polys: Polygon[] = [];
  subSegs.forEach((seg) => {
    if (seg.kind === 'line') {
      const [ax, ay] = seg.a;
      const [bx, by] = seg.b;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1e-4) {
        polys.push([buildArcRing(ax, ay, r, 48)]);
        return;
      }
      const angle = Math.atan2(by - ay, bx - ax);
      const nx = -Math.sin(angle) * r;
      const ny = Math.cos(angle) * r;
      const ring: Ring = [];
      const capSteps = 24;
      for (let s = 0; s <= capSteps; s++) {
        const a = angle - Math.PI / 2 + (s / capSteps) * Math.PI;
        ring.push([bx + r * Math.cos(a), by + r * Math.sin(a)]);
      }
      for (let s = 0; s <= capSteps; s++) {
        const a = angle + Math.PI / 2 + (s / capSteps) * Math.PI;
        ring.push([ax + r * Math.cos(a), ay + r * Math.sin(a)]);
      }
      // Remove near-identical corners with outer normals if degenerates
      void nx;
      void ny;
      ring.push([ring[0][0], ring[0][1]]);
      polys.push([ring]);
    } else {
      const steps = Math.max(18, Math.ceil((Math.abs(seg.sweep) / Math.PI) * 32));
      const rOut = seg.rc + r;
      const rIn = seg.rc - r;
      const ring: Ring = [];
      for (let s = 0; s <= steps; s++) {
        const a = seg.a0 + (s / steps) * seg.sweep;
        ring.push([seg.cx + rOut * Math.cos(a), seg.cy + rOut * Math.sin(a)]);
      }
      if (rIn > 0.12) {
        for (let s = steps; s >= 0; s--) {
          const a = seg.a0 + (s / steps) * seg.sweep;
          ring.push([seg.cx + rIn * Math.cos(a), seg.cy + rIn * Math.sin(a)]);
        }
      } else {
        ring.push([seg.cx, seg.cy]);
      }
      ring.push([ring[0][0], ring[0][1]]);
      polys.push([ring]);
      // Round endcaps at arc endpoints
      const pStartX = seg.cx + seg.rc * Math.cos(seg.a0);
      const pStartY = seg.cy + seg.rc * Math.sin(seg.a0);
      const pEndX = seg.cx + seg.rc * Math.cos(seg.a0 + seg.sweep);
      const pEndY = seg.cy + seg.rc * Math.sin(seg.a0 + seg.sweep);
      polys.push([buildArcRing(pStartX, pStartY, r, 48)]);
      polys.push([buildArcRing(pEndX, pEndY, r, 48)]);
    }
  });

  return polys;
}

/**
 * Converts a closed boolean-union ring into true native DXF CIRCLE or LWPOLYLINE
 * using exact LINE (`bulge=0`) and circular ARC (`bulge=tan(sweep/4)`) segments — ZERO polygon jitter.
 */
function ringToDxfPrimitive(
  rawRing: Ring,
  layer: string,
  allowNativeCircle = true,
  expectedWinding: 'ccw' | 'cw' = 'ccw'
): DxfPrimitive | null {
  if (rawRing.length < 3) return null;
  const pts: [number, number][] = [];
  for (let i = 0; i < rawRing.length; i++) {
    const p = rawRing[i];
    if (
      pts.length === 0 ||
      Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-4
    ) {
      pts.push([p[0], p[1]]);
    }
  }
  if (pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-4) {
    pts.pop();
  }
  if (pts.length < 3) return null;

  // Enforce outer=CCW (signedArea > 0) and inner holes=CW (signedArea < 0) so Non-Zero & HATCH fills subtract holes properly
  const area = signedArea(pts);
  if ((expectedWinding === 'ccw' && area < 0) || (expectedWinding === 'cw' && area > 0)) {
    pts.reverse();
  }

  // 1. Check if entire ring is a true Circle
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
  }
  cx /= pts.length;
  cy /= pts.length;
  const radii = pts.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  const avgR = radii.reduce((a, b) => a + b, 0) / radii.length;
  const maxRadErr = Math.max(...radii.map((r) => Math.abs(r - avgR)));
  if (pts.length >= 16 && avgR >= 0.12 && maxRadErr < 0.015) {
    if (allowNativeCircle) {
      return { kind: 'circle', layer, cx, cy, r: avgR };
    }
    // Two semicircular bulge=±1.0 segments keep full circles inside LWPOLYLINE contours with exact CCW/CW winding
    return {
      kind: 'lwpolyline',
      layer,
      closed: true,
      vertices: makeCircleVertices(cx, cy, avgR, expectedWinding),
    };
  }

  // 2. Rotate ring so index 0 starts at sharpest direction jump (never splits a continuous straight or arc)
  const n = pts.length;
  let startIdx = 0;
  let maxCornerScore = -1;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const d1x = p1[0] - p0[0];
    const d1y = p1[1] - p0[1];
    const d2x = p2[0] - p1[0];
    const d2y = p2[1] - p1[1];
    const l1 = Math.hypot(d1x, d1y);
    const l2 = Math.hypot(d2x, d2y);
    if (l1 > 1e-6 && l2 > 1e-6) {
      const cosA = Math.max(-1, Math.min(1, (d1x * d2x + d1y * d2y) / (l1 * l2)));
      const score = 1 - cosA;
      if (score > maxCornerScore) {
        maxCornerScore = score;
        startIdx = i;
      }
    }
  }
  const rotated = [...pts.slice(startIdx), ...pts.slice(0, startIdx)];

  // 3. Greedy straight-line + circular-arc compression
  const vertices: DxfVertex[] = [];
  let i = 0;
  while (i < n) {
    const pStart = rotated[i];

    // 3a. Longest valid straight run
    let bestLineEnd = i + 1;
    for (let j = i + 2; j <= n; j++) {
      const pEnd = rotated[j % n];
      const chordLen = Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]);
      if (chordLen < 1e-5) break;
      let ok = true;
      for (let k = i + 1; k < j; k++) {
        if (pointToSegDist(rotated[k], pStart, pEnd) > 0.002) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
      bestLineEnd = j;
    }

    // 3b. Longest valid true circular arc run (>= 3 chords -> j >= i + 3 so 2-chord straight-to-curve junctions never bow inward)
    let bestArcEnd = -1;
    let bestArcBulge = 0;
    for (let j = i + 3; j <= n; j++) {
      const pMid = rotated[Math.floor((i + j) / 2)];
      const pEnd = rotated[j % n];
      const circ = circumcircle(pStart, pMid, pEnd);
      if (!circ) break;

      // Reject flat nearly-straight segments pretending to be giant arcs
      const chordLen = Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]);
      if (circ.r > 25 && chordLen / circ.r < 0.08) break;

      // Verify all intermediate vertices follow the exact circle monotonically with uniform sampled chords
      let ok = true;
      let prevPt = pStart;
      let prevAngle = Math.atan2(pStart[1] - circ.cy, pStart[0] - circ.cx);
      let totalSweep = 0;
      let sign = 0;
      let firstStep = 0;
      let lastStep = 0;
      let minSegLen = Infinity;
      let maxSegLen = 0;
      let firstSegLen = 0;
      let secondSegLen = 0;
      let prevSegLen = 0;
      let lastSegLen = 0;

      for (let k = i + 1; k <= j; k++) {
        const pk = rotated[k % n];
        if (Math.abs(Math.hypot(pk[0] - circ.cx, pk[1] - circ.cy) - circ.r) > 0.012) {
          ok = false;
          break;
        }
        const segLen = Math.hypot(pk[0] - prevPt[0], pk[1] - prevPt[1]);
        if (segLen < 1e-4) {
          ok = false;
          break;
        }
        if (segLen < minSegLen) minSegLen = segLen;
        if (segLen > maxSegLen) maxSegLen = segLen;
        if (k === i + 1) firstSegLen = segLen;
        if (k === i + 2) secondSegLen = segLen;
        prevSegLen = lastSegLen;
        lastSegLen = segLen;

        const ak = Math.atan2(pk[1] - circ.cy, pk[0] - circ.cx);
        const step = normalizeAngleDiff(ak, prevAngle);
        if (Math.abs(step) > (24 * Math.PI) / 180 || Math.abs(step) < 1e-5) {
          ok = false;
          break;
        }
        if (k === i + 1) firstStep = step;
        lastStep = step;

        const s = step > 0 ? 1 : -1;
        if (sign === 0) sign = s;
        else if (s !== sign) {
          ok = false;
          break;
        }
        totalSweep += step;
        prevAngle = ak;
        prevPt = pk;
      }
      if (!ok || Math.abs(totalSweep) > (186 * Math.PI) / 180) break;

      // Reject abrupt straight-to-curve or curve-to-straight chord length jumps
      if (firstSegLen > 0.72 && firstSegLen > 1.85 * secondSegLen) break;
      if (lastSegLen > 0.72 && lastSegLen > 1.85 * prevSegLen) break;
      if (maxSegLen > 1.15 && maxSegLen > 2.25 * minSegLen) break;

      // Check exact circular chord tangents (chord direction = tangent + step/2 at start, tangent - step/2 at end)
      const p1 = rotated[i + 1];
      const dStart = Math.atan2(p1[1] - pStart[1], p1[0] - pStart[0]);
      const a0 = Math.atan2(pStart[1] - circ.cy, pStart[0] - circ.cx);
      const tStartExpected = a0 + sign * (Math.PI / 2) + firstStep / 2;
      if (Math.abs(normalizeAngleDiff(dStart, tStartExpected)) > (9 * Math.PI) / 180) break;

      const pPrevEnd = rotated[j - 1];
      const dEnd = Math.atan2(pEnd[1] - pPrevEnd[1], pEnd[0] - pPrevEnd[0]);
      const aEnd = Math.atan2(pEnd[1] - circ.cy, pEnd[0] - circ.cx);
      const tEndExpected = aEnd + sign * (Math.PI / 2) - lastStep / 2;
      if (Math.abs(normalizeAngleDiff(dEnd, tEndExpected)) > (9 * Math.PI) / 180) break;

      bestArcEnd = j;
      bestArcBulge = Math.tan(totalSweep / 4);
    }

    const lineSpanLen = Math.hypot(
      rotated[bestLineEnd % n][0] - pStart[0],
      rotated[bestLineEnd % n][1] - pStart[1]
    );
    const keepStraightLine = bestLineEnd > i + 1 && lineSpanLen > 0.65;

    if (!keepStraightLine && bestArcEnd > bestLineEnd && bestArcEnd >= i + 3) {
      vertices.push({ x: pStart[0], y: pStart[1], bulge: bestArcBulge });
      i = bestArcEnd;
    } else {
      vertices.push({ x: pStart[0], y: pStart[1], bulge: 0 });
      i = bestLineEnd;
    }
  }

  if (vertices.length < 2) return null;
  return { kind: 'lwpolyline', layer, closed: true, vertices };
}

function padToExactCcwVertices(
  pad: PcbPad,
  dx: (x: number) => number,
  dy: (y: number) => number
): DxfVertex[] {
  const cx = dx(pad.x);
  const cy = dy(pad.y);
  const w = pad.diameter;
  const h = pad.height ?? pad.diameter;

  if (pad.shape !== 'rect' && Math.abs(w - h) < 0.04) {
    return makeCircleVertices(cx, cy, w / 2, 'ccw');
  }
  const bulge90 = Math.tan(Math.PI / 8);
  if (pad.shape !== 'rect') {
    if (w >= h) {
      const r = h / 2;
      const straight = w / 2 - r;
      return [
        { x: cx - straight, y: cy - r, bulge: 0 },
        { x: cx + straight, y: cy - r, bulge: 1.0 },
        { x: cx + straight, y: cy + r, bulge: 0 },
        { x: cx - straight, y: cy + r, bulge: 1.0 },
      ];
    }
    const r = w / 2;
    const straight = h / 2 - r;
    return [
      { x: cx + r, y: cy - straight, bulge: 0 },
      { x: cx + r, y: cy + straight, bulge: 1.0 },
      { x: cx - r, y: cy + straight, bulge: 0 },
      { x: cx - r, y: cy - straight, bulge: 1.0 },
    ];
  }
  const r = Math.min(w, h) * 0.24;
  const hw = w / 2 - r;
  const hh = h / 2 - r;
  return [
    { x: cx - hw, y: cy - h / 2, bulge: 0 },
    { x: cx + hw, y: cy - h / 2, bulge: bulge90 },
    { x: cx + w / 2, y: cy - hh, bulge: 0 },
    { x: cx + w / 2, y: cy + hh, bulge: bulge90 },
    { x: cx + hw, y: cy + h / 2, bulge: 0 },
    { x: cx - hw, y: cy + h / 2, bulge: bulge90 },
    { x: cx - w / 2, y: cy + hh, bulge: 0 },
    { x: cx - w / 2, y: cy - hh, bulge: bulge90 },
  ];
}

function appendBoardStencilPrimitives(
  primitives: DxfPrimitive[],
  design: PcbDesign,
  mode: 'copper' | 'guide' | 'copper_and_drill',
  originXMm: number,
  bottomYMm: number,
  mirrorX = false,
  layerScope: DxfLaserLayerScope = 'both',
  emitHatch = true
) {
  const dx = (localX: number) => originXMm + (mirrorX ? design.widthMm - localX : localX);
  const dy = (localY: number) => bottomYMm + (design.heightMm - localY);
  const emitCopper = layerScope !== 'ablate_only';
  const emitAblate = layerScope === 'ablate_only' || layerScope === 'both';
  const emitGuidesAndBorders = layerScope !== 'ablate_only';

  // 1. Rounded-corner board perimeter (R=2.0mm) on CUT_BORDER (skipped in ablate_only so Ctrl+A Hatch never double-toggles)
  const rCorner = 2.0;
  const bulge90 = Math.tan(Math.PI / 8); // +CCW quarter circle
  const x0 = originXMm;
  const y0 = bottomYMm;
  const x1 = originXMm + design.widthMm;
  const y1 = bottomYMm + design.heightMm;
  if (emitGuidesAndBorders) {
    primitives.push({
      kind: 'lwpolyline',
      layer: 'CUT_BORDER',
      closed: true,
      vertices: [
        { x: x0 + rCorner, y: y0, bulge: 0 },
        { x: x1 - rCorner, y: y0, bulge: bulge90 },
        { x: x1, y: y0 + rCorner, bulge: 0 },
        { x: x1, y: y1 - rCorner, bulge: bulge90 },
        { x: x1 - rCorner, y: y1, bulge: 0 },
        { x: x0 + rCorner, y: y1, bulge: bulge90 },
        { x: x0, y: y1 - rCorner, bulge: 0 },
        { x: x0, y: y0 + rCorner, bulge: bulge90 },
      ],
    });

    // 2. Two diagonal corner mounting holes as native DXF CIRCLEs
    design.alignmentMarks.forEach((mark) => {
      primitives.push({
        kind: 'circle',
        layer: 'CUT_BORDER',
        cx: dx(mark.x),
        cy: dy(mark.y),
        r: mark.drill / 2,
      });
    });

    // 3. Component drill holes as native DXF CIRCLEs on CUT_DRILL_HOLES (on guide panel or single panel)
    if (mode === 'guide' || mode === 'copper_and_drill') {
      design.pads.forEach((pad) => {
        primitives.push({
          kind: 'circle',
          layer: 'CUT_DRILL_HOLES',
          cx: dx(pad.x),
          cy: dy(pad.y),
          r: pad.drill / 2,
        });
      });
    }
  }

  if (mode === 'guide') {
    // Component footprints with smooth rounded corners on ENGRAVE_GUIDE
    design.components.forEach((comp) => {
      if (!comp.active) return;
      const rx0 = dx(comp.x);
      const rx1 = dx(comp.x + comp.width);
      const cx0 = Math.min(rx0, rx1);
      const cx1 = Math.max(rx0, rx1);
      const cy0 = dy(comp.y + comp.height);
      const cy1 = dy(comp.y);
      const rc = comp.kind === 'cap' && comp.id === 'comp-cap1000'
        ? Math.min(comp.width, comp.height) / 2
        : Math.min(1.0, comp.width / 4, comp.height / 4);
      if (comp.kind === 'cap' && comp.id === 'comp-cap1000') {
        primitives.push({
          kind: 'circle',
          layer: 'ENGRAVE_GUIDE',
          cx: (cx0 + cx1) / 2,
          cy: (cy0 + cy1) / 2,
          r: comp.width / 2,
        });
      } else {
        primitives.push({
          kind: 'lwpolyline',
          layer: 'ENGRAVE_GUIDE',
          closed: true,
          vertices: [
            { x: cx0 + rc, y: cy0, bulge: 0 },
            { x: cx1 - rc, y: cy0, bulge: bulge90 },
            { x: cx1, y: cy0 + rc, bulge: 0 },
            { x: cx1, y: cy1 - rc, bulge: bulge90 },
            { x: cx1 - rc, y: cy1, bulge: 0 },
            { x: cx0 + rc, y: cy1, bulge: bulge90 },
            { x: cx0, y: cy1 - rc, bulge: 0 },
            { x: cx0, y: cy0 + rc, bulge: bulge90 },
          ],
        });
      }
    });

    // Jumper lines on ENGRAVE_GUIDE
    design.jumpers.forEach((jmp) => {
      primitives.push({
        kind: 'line',
        layer: 'ENGRAVE_GUIDE',
        x1: dx(jmp.x1),
        y1: dy(jmp.y1),
        x2: dx(jmp.x2),
        y2: dy(jmp.y2),
      });
    });
    return;
  }

  // 4. Unified smooth-arc Bottom Copper openings on CUT_COPPER (merged per net, including GND copper pour!)
  const targetLayer: CopperLayer = 'bottom';
  const netPolys = new Map<string, Polygon[]>();
  const singlePadByKey = new Map<string, PcbPad>();

  const pushPoly = (net: string, poly: Polygon) => {
    const arr = netPolys.get(net);
    if (arr) arr.push(poly);
    else netPolys.set(net, [poly]);
  };

  design.traces.forEach((trace) => {
    if (trace.layer !== targetLayer || trace.points.length < 2) return;
    const polys = buildFilletedTracePolygons(trace.points, trace.width, dx, dy);
    polys.forEach((p) => pushPoly(trace.net, p));
  });

  collectLayerTeardrops(design, targetLayer).forEach((td) => {
    const ring: Ring = td.points.map((p) => [dx(p.x), dy(p.y)]);
    ring.push([ring[0][0], ring[0][1]]);
    let bestNet = 'GND';
    let bestD = Infinity;
    for (const pad of design.pads) {
      const d = Math.hypot(pad.x - td.points[0].x, pad.y - td.points[0].y);
      if (d < bestD) {
        bestD = d;
        bestNet = pad.net;
      }
    }
    pushPoly(bestNet, [ring]);
  });

  design.pads.forEach((pad) => {
    if (pad.layers !== 'both' && pad.layers !== targetLayer) return;
    const key = pad.net === 'NC' ? `NC_${pad.id}` : pad.net;
    if (pad.net === 'NC') singlePadByKey.set(key, pad);
    pushPoly(key, buildPadPolygon(pad, dx, dy));
  });

  // Merge anti-noise GND copper pours directly into the unified GND copper net
  if (design.pourEnabled && design.groundPours.length > 0) {
    const mapRing = (pts: { x: number; y: number }[]): Ring => {
      const r: Ring = pts.map((p) => [dx(p.x), dy(p.y)]);
      if (r.length > 0) r.push([r[0][0], r[0][1]]);
      return r;
    };
    design.groundPours.forEach((pour) => {
      const poly: Polygon = [mapRing(pour.outerRing), ...pour.holes.map(mapRing)];
      pushPoly('GND', poly);
    });
  }

  const sanitizePoly = (poly: Polygon, snap = 1e4): Polygon | null => {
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
        if (Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) > 1e-4) {
          out.push([out[0][0], out[0][1]]);
        } else {
          out[out.length - 1] = [out[0][0], out[0][1]];
        }
        if (out.length >= 4 && Math.abs(signedArea(out.slice(0, -1))) > 1e-5) {
          cleanRings.push(out);
        }
      }
    }
    return cleanRings.length > 0 ? cleanRings : null;
  };

  const safeUnion = (rawPolys: Polygon[]): Polygon[] => {
    const polys = rawPolys.map((p) => sanitizePoly(p, 1e4)).filter((p): p is Polygon => p !== null);
    if (polys.length === 0) return [];
    if (polys.length === 1) return [polys[0]];
    try {
      return polygonClipping.union(polys[0], ...polys.slice(1));
    } catch {
      const snapped = rawPolys.map((p) => sanitizePoly(p, 1e3)).filter((p): p is Polygon => p !== null);
      if (snapped.length === 0) return [];
      let acc: Polygon[] = [snapped[0]];
      for (let i = 1; i < snapped.length; i++) {
        try {
          acc = polygonClipping.union(acc[0], ...acc.slice(1), snapped[i]);
        } catch {
          acc.push(snapped[i]);
        }
      }
      return acc;
    }
  };

  const finalBottomCopperPolys: Polygon[] = [];
  const bottomPads = design.pads.filter((p) => p.layers === 'both' || p.layers === 'bottom');

  netPolys.forEach((polys, key) => {
    if (polys.length === 0) return;
    const isolatedPad = singlePadByKey.get(key);
    if (polys.length === 1 && isolatedPad) {
      const padVerts = padToExactCcwVertices(isolatedPad, dx, dy);
      if (emitCopper) {
        primitives.push({
          kind: 'lwpolyline',
          layer: 'CUT_COPPER',
          closed: true,
          vertices: padVerts,
        });
        if (emitHatch) {
          const boundaries: DxfHatchBoundary[] = [{ isOuter: true, vertices: padVerts }];
          if (isolatedPad.drill > 0.1) {
            boundaries.push({
              isOuter: false,
              vertices: makeCircleVertices(
                dx(isolatedPad.x),
                dy(isolatedPad.y),
                isolatedPad.drill / 2,
                'cw'
              ),
            });
          }
          primitives.push({ kind: 'hatch', layer: 'CUT_COPPER', boundaries });
        }
      }
      finalBottomCopperPolys.push(polys[0]);
      return;
    }
    const merged = safeUnion(polys);
    merged.forEach((poly) => {
      finalBottomCopperPolys.push(poly);
      if (emitCopper) {
        const boundaries: DxfHatchBoundary[] = [];
        poly.forEach((ring, ringIdx) => {
          const winding = ringIdx === 0 ? 'ccw' : 'cw';
          const prim = ringToDxfPrimitive(ring, 'CUT_COPPER', false, winding);
          if (prim) {
            primitives.push(prim);
            if (prim.kind === 'lwpolyline') {
              boundaries.push({ isOuter: ringIdx === 0, vertices: prim.vertices });
            }
          }
        });
        if (emitHatch && boundaries.some((b) => b.isOuter)) {
          // Punch open through-holes into CUT_COPPER HATCH so CAD viewers render copper pad rings cleanly
          for (const pad of bottomPads) {
            if (pad.drill <= 0.1 || pad.net === 'NC') continue;
            const px = dx(pad.x);
            const py = dy(pad.y);
            const rDrill = pad.drill / 2;
            if (pointInRawPolygon(px, py, poly) && minDistToRawPolygon(px, py, poly) >= rDrill + 0.06) {
              boundaries.push({
                isOuter: false,
                vertices: makeCircleVertices(px, py, rDrill, 'cw'),
              });
            }
          }
          primitives.push({ kind: 'hatch', layer: 'CUT_COPPER', boundaries });
        }
      }
    });
  });

  // 5. Fiber Laser Direct Ablation Layer (LASER_ABLATE = Negative Copper Removal Zones & Isolation Channels)
  if (emitAblate) {
    const ablationPolys = buildFiberLaserAblationPolygons(design, dx, dy, finalBottomCopperPolys);
    ablationPolys.forEach((poly) => {
      const boundaries: DxfHatchBoundary[] = [];
      poly.forEach((ring, ringIdx) => {
        const winding = ringIdx === 0 ? 'ccw' : 'cw';
        const prim = ringToDxfPrimitive(ring, 'LASER_ABLATE', false, winding);
        if (prim) {
          primitives.push(prim);
          if (prim.kind === 'lwpolyline') {
            boundaries.push({ isOuter: ringIdx === 0, vertices: prim.vertices });
          }
        }
      });
      if (emitHatch && boundaries.some((b) => b.isOuter)) {
        primitives.push({ kind: 'hatch', layer: 'LASER_ABLATE', boundaries });
      }
    });
  }
}

function serializeDxf(primitives: DxfPrimitive[]): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const trackPt = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  primitives.forEach((p) => {
    if (p.kind === 'circle') {
      trackPt(p.cx - p.r, p.cy - p.r);
      trackPt(p.cx + p.r, p.cy + p.r);
    } else if (p.kind === 'line') {
      trackPt(p.x1, p.y1);
      trackPt(p.x2, p.y2);
    } else if (p.kind === 'hatch') {
      p.boundaries.forEach((b) => b.vertices.forEach((v) => trackPt(v.x, v.y)));
    } else {
      p.vertices.forEach((v) => trackPt(v.x, v.y));
    }
  });
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 146;
    maxY = 90.2;
  }

  const usedLayerSet = new Set(primitives.map((p) => p.layer));
  const allLayerDefs: { name: string; color: number }[] = [
    { name: 'CUT_BORDER', color: 1 }, // Red: full through-cut board perimeter + M3 holes
    { name: 'CUT_COPPER', color: 30 }, // Copper Orange: intact copper traces, pads, GND pour & 220V
    { name: 'LASER_ABLATE', color: 6 }, // Magenta: fiber laser copper removal & isolation channels
    { name: 'CUT_DRILL_HOLES', color: 3 }, // Green: full component pin through-holes
    { name: 'CUT_SEPARATOR', color: 2 }, // Yellow
    { name: 'ENGRAVE_GUIDE', color: 4 }, // Cyan
    { name: 'SCALE_REF_100MM', color: 5 }, // Blue
  ];
  const layers = allLayerDefs.filter((l) => usedLayerSet.has(l.name));

  const out: string[] = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '4',
    '9', '$MEASUREMENT', '70', '1',
    '9', '$LUNITS', '70', '2',
    '9', '$LUPREC', '70', '4',
    '9', '$EXTMIN', '10', fmt(minX), '20', fmt(minY), '30', '0.0',
    '9', '$EXTMAX', '10', fmt(maxX), '20', fmt(maxY), '30', '0.0',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'TABLES',
    '0', 'TABLE',
    '2', 'LTYPE',
    '70', '1',
    '0', 'LTYPE',
    '2', 'CONTINUOUS',
    '70', '0',
    '3', 'Solid line',
    '72', '65',
    '73', '0',
    '40', '0.0',
    '0', 'ENDTAB',
    '0', 'TABLE',
    '2', 'LAYER',
    '70', String(layers.length),
  ];

  layers.forEach((l) => {
    out.push(
      '0', 'LAYER',
      '2', l.name,
      '70', '0',
      '62', String(l.color),
      '6', 'CONTINUOUS'
    );
  });

  out.push(
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES'
  );

  // Draw HATCH fills first (LASER_ABLATE & CUT_COPPER), then outlines, then drills/borders on top
  const hatches = primitives.filter((p): p is Extract<DxfPrimitive, { kind: 'hatch' }> => p.kind === 'hatch');
  const polylines = primitives.filter((p): p is Extract<DxfPrimitive, { kind: 'lwpolyline' }> => p.kind === 'lwpolyline');
  const lines = primitives.filter((p): p is Extract<DxfPrimitive, { kind: 'line' }> => p.kind === 'line');
  const circles = primitives.filter((p): p is Extract<DxfPrimitive, { kind: 'circle' }> => p.kind === 'circle');

  hatches.forEach((p) => {
    out.push(
      '0', 'HATCH',
      '8', p.layer,
      '10', '0.0',
      '20', '0.0',
      '30', '0.0',
      '210', '0.0',
      '220', '0.0',
      '230', '1.0',
      '2', 'SOLID',
      '70', '1',
      '71', '0',
      '91', String(p.boundaries.length)
    );
    p.boundaries.forEach((b) => {
      const hasBulge = b.vertices.some((v) => Math.abs(v.bulge) > 1e-6);
      out.push(
        '92', b.isOuter ? '3' : '2',
        '72', hasBulge ? '1' : '0',
        '73', '1',
        '93', String(b.vertices.length)
      );
      b.vertices.forEach((v) => {
        out.push('10', fmt(v.x), '20', fmt(v.y));
        if (hasBulge) {
          out.push('42', fmt(v.bulge));
        }
      });
      out.push('97', '0');
    });
    out.push('75', '0', '76', '1', '98', '0');
  });

  polylines.forEach((p) => {
    out.push(
      '0', 'LWPOLYLINE',
      '8', p.layer,
      '90', String(p.vertices.length),
      '70', p.closed ? '1' : '0'
    );
    p.vertices.forEach((v) => {
      out.push('10', fmt(v.x), '20', fmt(v.y));
      if (Math.abs(v.bulge) > 1e-6) {
        out.push('42', fmt(v.bulge));
      }
    });
  });

  lines.forEach((p) => {
    out.push(
      '0', 'LINE',
      '8', p.layer,
      '10', fmt(p.x1),
      '20', fmt(p.y1),
      '30', '0.0',
      '11', fmt(p.x2),
      '21', fmt(p.y2),
      '31', '0.0'
    );
  });

  circles.forEach((p) => {
    out.push(
      '0', 'CIRCLE',
      '8', p.layer,
      '10', fmt(p.cx),
      '20', fmt(p.cy),
      '30', '0.0',
      '40', fmt(p.r)
    );
  });

  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n') + '\n';
}

export function generatePcbLaserDxf(
  design: PcbDesign,
  mode: DxfStencilMode = 'stencil_combo',
  options: DxfExportOptions = {}
): { dxfText: string; stats: DxfExportStats } {
  const primitives: DxfPrimitive[] = [];
  const mirrorX = options.mirrorX ?? (mode === 'fiber_laser_bottom');
  const layerScope: DxfLaserLayerScope =
    options.laserLayerScope ??
    (options.includeLaserAblate === true
      ? 'both'
      : options.includeLaserAblate === false
      ? 'copper_only'
      : 'both');
  const emitHatch = options.includeHatch ?? (layerScope !== 'ablate_only');

  if (mode === 'stencil_combo') {
    const gapMm = 16.0;
    // Top panel: Bottom Copper + Laser Isolation Channels
    appendBoardStencilPrimitives(
      primitives,
      design,
      'copper',
      0,
      design.heightMm + gapMm,
      mirrorX,
      layerScope,
      emitHatch
    );
    // Horizontal Cut Separator Line cleanly between Top & Bottom Stencils
    const sepY = design.heightMm + gapMm / 2;
    primitives.push({
      kind: 'line',
      layer: 'CUT_SEPARATOR',
      x1: -4.0,
      y1: sepY,
      x2: design.widthMm + 4.0,
      y2: sepY,
    });
    // Bottom panel: Drill Holes & Component Guide Stencil
    appendBoardStencilPrimitives(primitives, design, 'guide', 0, 0, mirrorX, 'copper_only', false);
  } else {
    appendBoardStencilPrimitives(
      primitives,
      design,
      'copper_and_drill',
      0,
      0,
      mirrorX,
      layerScope,
      emitHatch
    );
  }

  // Exact 100.0000mm x 4.0000mm scale verification bar below origin (omitted in pure ablate_only so Ctrl+A Hatch never burns it)
  if (layerScope !== 'ablate_only') {
    const bulge90 = Math.tan(Math.PI / 8);
    const sr = 0.8;
    primitives.push({
      kind: 'lwpolyline',
      layer: 'SCALE_REF_100MM',
      closed: true,
      vertices: [
        { x: sr, y: -9.0, bulge: 0 },
        { x: 100.0 - sr, y: -9.0, bulge: bulge90 },
        { x: 100.0, y: -9.0 + sr, bulge: 0 },
        { x: 100.0, y: -5.0 - sr, bulge: bulge90 },
        { x: 100.0 - sr, y: -5.0, bulge: 0 },
        { x: sr, y: -5.0, bulge: bulge90 },
        { x: 0, y: -5.0 - sr, bulge: 0 },
        { x: 0, y: -9.0 + sr, bulge: bulge90 },
      ],
    });
  }

  let circleCount = 0;
  let polylineCount = 0;
  let lineCount = 0;
  let hatchCount = 0;
  let arcSegmentCount = 0;
  let totalVertices = 0;
  const layerSet = new Set<string>();

  primitives.forEach((p) => {
    layerSet.add(p.layer);
    if (p.kind === 'circle') {
      circleCount++;
    } else if (p.kind === 'line') {
      lineCount++;
    } else if (p.kind === 'hatch') {
      hatchCount++;
    } else {
      polylineCount++;
      totalVertices += p.vertices.length;
      p.vertices.forEach((v) => {
        if (Math.abs(v.bulge) > 1e-6) arcSegmentCount++;
      });
    }
  });

  return {
    dxfText: serializeDxf(primitives),
    stats: {
      circleCount,
      polylineCount,
      lineCount,
      hatchCount,
      arcSegmentCount,
      totalVertices,
      layerNames: Array.from(layerSet),
    },
  };
}

/**
 * Computes exact SVG path `d` strings (evenodd fill rule) for the inverse copper-removal
 * zones (`FullBoard - FinalBottomCopper`) in top-left PCB SVG coordinates `[0..widthMm, 0..heightMm]`.
 */
export function buildFiberInverseSvgPathData(
  design: PcbDesign,
  options: { mirrorX?: boolean } = {}
): string[] {
  const mirrorX = options.mirrorX ?? false;
  const dx = (localX: number) => (mirrorX ? design.widthMm - localX : localX);
  const dy = (localY: number) => localY;

  const targetLayer: CopperLayer = 'bottom';
  const copperPolys: Polygon[] = [];

  design.traces.forEach((trace) => {
    if (trace.layer !== targetLayer || trace.points.length < 2) return;
    copperPolys.push(...buildFilletedTracePolygons(trace.points, trace.width, dx, dy));
  });

  collectLayerTeardrops(design, targetLayer).forEach((td) => {
    const ring: Ring = td.points.map((p) => [dx(p.x), dy(p.y)]);
    if (ring.length > 0) ring.push([ring[0][0], ring[0][1]]);
    copperPolys.push([ring]);
  });

  design.pads.forEach((pad) => {
    if (pad.layers !== 'both' && pad.layers !== targetLayer) return;
    copperPolys.push(buildPadPolygon(pad, dx, dy));
  });

  if (design.pourEnabled && design.groundPours.length > 0) {
    const mapRing = (pts: { x: number; y: number }[]): Ring => {
      const r: Ring = pts.map((p) => [dx(p.x), dy(p.y)]);
      if (r.length > 0) r.push([r[0][0], r[0][1]]);
      return r;
    };
    design.groundPours.forEach((pour) => {
      copperPolys.push([mapRing(pour.outerRing), ...pour.holes.map(mapRing)]);
    });
  }

  const ablatePolys = buildFiberLaserAblationPolygons(design, dx, dy, copperPolys);
  return ablatePolys
    .map((poly) =>
      poly
        .map((ring) => {
          if (ring.length < 3) return '';
          const parts = ring.map(
            (pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt[0].toFixed(3)} ${pt[1].toFixed(3)}`
          );
          return parts.join(' ') + ' Z';
        })
        .filter(Boolean)
        .join(' ')
    )
    .filter(Boolean);
}

/**
 * Generates a pure 1:1 millimeter SVG where Black (#000000) is ONLY the copper-removal
 * zones to be ablated by the Fiber Laser and White (#ffffff) is intact copper.
 */
export function generatePcbFiberInverseSvg(
  design: PcbDesign,
  options: { mirrorX?: boolean } = {}
): string {
  const mirrorX = options.mirrorX ?? true;
  const paths = buildFiberInverseSvgPathData(design, { mirrorX });
  const w = design.widthMm.toFixed(1);
  const h = design.heightMm.toFixed(1);
  const pathEls = paths
    .map((d) => `  <path d="${d}" fill="#000000" fill-rule="evenodd" stroke="none" />`)
    .join('\n');

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">`,
    `  <!-- SilentSho Pro Fiber Laser INVERSE Copper-Removal Mask (1:1 mm · mirrorX=${mirrorX}) -->`,
    `  <!-- Black = Laser ablates/removes copper | White = Copper traces, pads & GND remain intact -->`,
    `  <rect x="0" y="0" width="${w}" height="${h}" fill="#ffffff" />`,
    pathEls,
    `</svg>`,
  ].join('\n');
}
