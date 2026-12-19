/** Basic geometry types. All core coordinates are millimetres unless noted. */

export interface Pt {
  x: number;
  y: number;
}

/** A pen-down polyline plus where it came from in the source document. */
export interface Stroke {
  pts: Pt[];
  /** Inkscape layer label (or "" when the document has no layers). */
  layer: string;
  /** Stroke colour (falls back to fill colour), normalised to #rrggbb, or "" if none. */
  color: string;
  /** Paint-order index of the SVG element this came from (for hidden-line removal). */
  shape?: number;
}

/** The filled area of one SVG element, used to hide lines painted underneath it. */
export interface Fill {
  shape: number;
  rings: Pt[][];
  rule: "nonzero" | "evenodd";
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function polylineLength(pts: Pt[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

export function emptyBBox(): BBox {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function bboxOf(strokes: Stroke[]): BBox {
  const b = emptyBBox();
  for (const s of strokes)
    for (const p of s.pts) {
      if (p.x < b.minX) b.minX = p.x;
      if (p.y < b.minY) b.minY = p.y;
      if (p.x > b.maxX) b.maxX = p.x;
      if (p.y > b.maxY) b.maxY = p.y;
    }
  return b;
}

export function bboxValid(b: BBox): boolean {
  return Number.isFinite(b.minX) && Number.isFinite(b.maxX);
}

/** Distance from point p to the segment a–b. */
export function pointSegDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  if (L2 === 0) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Cumulative arclength array for a polyline (cum[0] = 0). */
export function cumulative(pts: Pt[]): Float64Array {
  const c = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) c[i] = c[i - 1] + dist(pts[i - 1], pts[i]);
  return c;
}

/** Point at arclength s along a polyline with precomputed cumulative lengths. */
export function pointAt(pts: Pt[], cum: Float64Array, s: number): { pt: Pt; seg: number } {
  const n = pts.length;
  if (s <= 0 || n < 2) return { pt: { ...pts[0] }, seg: 0 };
  if (s >= cum[n - 1]) return { pt: { ...pts[n - 1] }, seg: n - 2 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const segLen = cum[hi] - cum[lo];
  const t = segLen > 0 ? (s - cum[lo]) / segLen : 0;
  const a = pts[lo];
  const b = pts[hi];
  return { pt: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, seg: lo };
}

/** The part of a polyline from arclength s to its end. */
export function tailFrom(pts: Pt[], s: number): Pt[] {
  const cum = cumulative(pts);
  const { pt, seg } = pointAt(pts, cum, s);
  return [pt, ...pts.slice(seg + 1)];
}
