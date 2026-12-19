/**
 * Geometry clean-up before plotting:
 *  - dedupe:  drop line portions that retrace an earlier line (no double inking)
 *  - occlude: hide line portions that lie under filled shapes painted above them
 */
import { cumulative, pointAt, type BBox, type Fill, type Pt, type Stroke } from "./geom";

type Interval = [number, number];

/** Rebuild polylines from a stroke, keeping only the given parameter intervals of each segment. */
function assemble(st: Stroke, keep: Interval[][], out: Stroke[]) {
  let cur: Pt[] | null = null;
  const pts = st.pts;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const at = (t: number): Pt => (t <= 0 ? a : t >= 1 ? b : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const ks = keep[i];
    if (!ks.length) {
      cur = null;
      continue;
    }
    for (const [t0, t1] of ks) {
      if (cur && t0 <= 1e-9) cur.push(at(t1));
      else {
        cur = [at(t0), at(t1)];
        out.push({ ...st, pts: cur });
      }
      if (t1 < 1 - 1e-9) cur = null;
    }
  }
}

function mergeIntervals(iv: Interval[]): Interval[] {
  if (!iv.length) return iv;
  iv.sort((p, q) => p[0] - q[0]);
  const res: Interval[] = [[...iv[0]] as Interval];
  for (let i = 1; i < iv.length; i++) {
    const last = res[res.length - 1];
    if (iv[i][0] <= last[1] + 1e-6) last[1] = Math.max(last[1], iv[i][1]);
    else res.push([...iv[i]] as Interval);
  }
  return res;
}

/** The part of a polyline between arclengths s0 and s1. */
function slice(pts: Pt[], cum: Float64Array, s0: number, s1: number): Pt[] {
  const a = pointAt(pts, cum, s0);
  const b = pointAt(pts, cum, s1);
  const out = [a.pt];
  for (let i = a.seg + 1; i <= b.seg; i++) out.push(pts[i]);
  out.push(b.pt);
  return out;
}

/** Complement of `covered` within [0, 1], dropping pieces shorter than `minT`. */
function complement(covered: Interval[], minT: number): Interval[] {
  const res: Interval[] = [];
  let t = 0;
  for (const [a, b] of covered) {
    if (a - t > minT) res.push([t, a]);
    t = Math.max(t, b);
  }
  if (1 - t > minT) res.push([t, 1]);
  return res;
}

/** Uniform grid of items keyed by bounding box. */
class Grid<T> {
  private cells = new Map<number, T[]>();
  constructor(
    private x0: number,
    private y0: number,
    private cell: number,
  ) {}
  private key(ix: number, iy: number) {
    return ix * 73856093 + iy * 19349663;
  }
  private range(b: BBox): [number, number, number, number] {
    return [
      Math.floor((b.minX - this.x0) / this.cell),
      Math.floor((b.minY - this.y0) / this.cell),
      Math.floor((b.maxX - this.x0) / this.cell),
      Math.floor((b.maxY - this.y0) / this.cell),
    ];
  }
  insert(b: BBox, item: T) {
    const [ax, ay, bx, by] = this.range(b);
    for (let ix = ax; ix <= bx; ix++)
      for (let iy = ay; iy <= by; iy++) {
        const k = this.key(ix, iy);
        let c = this.cells.get(k);
        if (!c) this.cells.set(k, (c = []));
        c.push(item);
      }
  }
  query(b: BBox, fn: (item: T) => void) {
    const [ax, ay, bx, by] = this.range(b);
    for (let ix = ax; ix <= bx; ix++)
      for (let iy = ay; iy <= by; iy++) {
        const c = this.cells.get(this.key(ix, iy));
        if (c) for (const it of c) fn(it);
      }
  }
}

function segBox(a: Pt, b: Pt, pad = 0): BBox {
  return {
    minX: Math.min(a.x, b.x) - pad,
    minY: Math.min(a.y, b.y) - pad,
    maxX: Math.max(a.x, b.x) + pad,
    maxY: Math.max(a.y, b.y) + pad,
  };
}

function extent(strokes: Stroke[]): BBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const s of strokes)
    for (const p of s.pts) {
      if (p.x < b.minX) b.minX = p.x;
      if (p.y < b.minY) b.minY = p.y;
      if (p.x > b.maxX) b.maxX = p.x;
      if (p.y > b.maxY) b.maxY = p.y;
    }
  return b;
}

export interface CleanupStats {
  removedMm: number;
}

function totalLen(strokes: Stroke[]): number {
  let L = 0;
  for (const s of strokes) for (let i = 1; i < s.pts.length; i++) L += Math.hypot(s.pts[i].x - s.pts[i - 1].x, s.pts[i].y - s.pts[i - 1].y);
  return L;
}

/**
 * Remove portions of lines that retrace earlier lines (within `tol` mm, nearly parallel).
 * Gaps or leftovers shorter than `minPiece` mm are ignored to avoid needless pen lifts.
 */
export function dedupe(strokes: Stroke[], tol = 0.05, minPiece = 0.3): { strokes: Stroke[]; stats: CleanupStats } {
  const b = extent(strokes);
  if (!Number.isFinite(b.minX)) return { strokes, stats: { removedMm: 0 } };
  const grid = new Grid<number>(b.minX, b.minY, Math.max(1, Math.max(b.maxX - b.minX, b.maxY - b.minY) / 256));
  const segA: Pt[] = [];
  const segB: Pt[] = [];
  const stamp: number[] = [];
  let query = 0;
  const out: Stroke[] = [];
  const sinMax = Math.sin((8 * Math.PI) / 180);

  for (const st of strokes) {
    const cum = cumulative(st.pts);
    const runs: Interval[] = [];
    for (let i = 0; i + 1 < st.pts.length; i++) {
      const a = st.pts[i];
      const c = st.pts[i + 1];
      const s0 = cum[i];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const L = Math.hypot(dx, dy);
      if (L < 1e-9) continue;
      const ux = dx / L;
      const uy = dy / L;
      const covered: Interval[] = [];
      query++;
      grid.query(segBox(a, c, tol), (id) => {
        if (stamp[id] === query) return;
        stamp[id] = query;
        const p = segA[id];
        const q = segB[id];
        const ex = q.x - p.x;
        const ey = q.y - p.y;
        const el = Math.hypot(ex, ey);
        if (el < 1e-9 || Math.abs(ux * ey - uy * ex) / el > sinMax) return;
        // both endpoints close to our line
        const dp = Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
        const dq = Math.abs((q.x - a.x) * uy - (q.y - a.y) * ux);
        if (dp > tol || dq > tol) return;
        const tp = ((p.x - a.x) * ux + (p.y - a.y) * uy) / L;
        const tq = ((q.x - a.x) * ux + (q.y - a.y) * uy) / L;
        const lo = Math.max(0, Math.min(tp, tq));
        const hi = Math.min(1, Math.max(tp, tq));
        if (hi > lo) covered.push([lo, hi]);
      });
      // In arclength along the whole stroke, so runs that cross vertices join up.
      for (const [lo, hi] of covered) if (hi > lo) runs.push([s0 + lo * L, s0 + hi * L]);
      const id = segA.length;
      segA.push(a);
      segB.push(c);
      grid.insert(segBox(a, c), id);
    }
    const len = cum[cum.length - 1];
    // Tiny overlaps aren't worth a pen lift; a stroke retraced end to end goes entirely.
    const cov = mergeIntervals(runs).filter(([lo, hi]) => hi - lo >= minPiece || (lo <= 1e-6 && hi >= len - 1e-6));
    if (!cov.length) {
      out.push(st);
      continue;
    }
    // What's left, minus slivers next to a removed run.
    for (const [lo, hi] of complement(cov.map(([x, y]): Interval => [x / len, y / len]), minPiece / len))
      out.push({ ...st, pts: slice(st.pts, cum, lo * len, hi * len) });
  }
  return { strokes: out, stats: { removedMm: Math.max(0, totalLen(strokes) - totalLen(out)) } };
}

interface Occluder {
  rings: Pt[][];
  rule: "nonzero" | "evenodd";
  box: BBox;
}

function inside(o: Occluder, p: Pt): boolean {
  if (p.x < o.box.minX || p.x > o.box.maxX || p.y < o.box.minY || p.y > o.box.maxY) return false;
  let wind = 0;
  let cross = 0;
  for (const r of o.rings) {
    const n = r.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = r[j];
      const b = r[i];
      if (a.y <= p.y) {
        if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) {
          wind++;
          cross++;
        }
      } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) {
        wind--;
        cross++;
      }
    }
  }
  return o.rule === "evenodd" ? (cross & 1) === 1 : wind !== 0;
}

/** Parameter t on a→b where it crosses c→d, or null. */
function crossT(a: Pt, b: Pt, c: Pt, d: Pt): number | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * Hidden-line removal: each shape's lines are cut where they pass under a filled
 * shape painted later (higher in the SVG). A shape's own fill never hides its outline.
 */
export function occlude(strokes: Stroke[], fills: Fill[]): { strokes: Stroke[]; stats: CleanupStats } {
  if (!fills.length) return { strokes, stats: { removedMm: 0 } };
  const b = extent(strokes);
  if (!Number.isFinite(b.minX)) return { strokes, stats: { removedMm: 0 } };
  const cell = Math.max(1, Math.max(b.maxX - b.minX, b.maxY - b.minY) / 128);
  const edges = new Grid<[Pt, Pt]>(b.minX, b.minY, cell);
  const areas = new Grid<Occluder>(b.minX, b.minY, cell);
  let any = false;

  const byShape = new Map<number, Stroke[]>();
  const free: Stroke[] = [];
  for (const s of strokes) {
    if (s.shape == null) free.push(s);
    else {
      let l = byShape.get(s.shape);
      if (!l) byShape.set(s.shape, (l = []));
      l.push(s);
    }
  }
  const fillOf = new Map(fills.map((f) => [f.shape, f]));
  const order = [...new Set([...byShape.keys(), ...fillOf.keys()])].sort((p, q) => q - p);
  const kept = new Map<number, Stroke[]>();

  for (const shape of order) {
    const res: Stroke[] = [];
    for (const st of byShape.get(shape) ?? []) {
      if (!any) {
        res.push(st);
        continue;
      }
      const keep: Interval[][] = [];
      for (let i = 0; i + 1 < st.pts.length; i++) {
        const a = st.pts[i];
        const c = st.pts[i + 1];
        const ts = [0, 1];
        edges.query(segBox(a, c), ([p, q]) => {
          const t = crossT(a, c, p, q);
          if (t != null) ts.push(t);
        });
        ts.sort((x, y) => x - y);
        const iv: Interval[] = [];
        for (let k = 0; k + 1 < ts.length; k++) {
          const t0 = ts[k];
          const t1 = ts[k + 1];
          if (t1 - t0 < 1e-9) continue;
          const tm = (t0 + t1) / 2;
          const m = { x: a.x + (c.x - a.x) * tm, y: a.y + (c.y - a.y) * tm };
          let hidden = false;
          areas.query({ minX: m.x, minY: m.y, maxX: m.x, maxY: m.y }, (o) => {
            if (!hidden && inside(o, m)) hidden = true;
          });
          if (hidden) continue;
          const last = iv[iv.length - 1];
          if (last && Math.abs(last[1] - t0) < 1e-9) last[1] = t1;
          else iv.push([t0, t1]);
        }
        keep.push(iv);
      }
      assemble(st, keep, res);
    }
    kept.set(shape, res);
    const f = fillOf.get(shape);
    if (f) {
      const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const r of f.rings)
        for (let i = 0; i < r.length; i++) {
          const p = r[i];
          const q = r[(i + 1) % r.length];
          edges.insert(segBox(p, q), [p, q]);
          if (p.x < box.minX) box.minX = p.x;
          if (p.y < box.minY) box.minY = p.y;
          if (p.x > box.maxX) box.maxX = p.x;
          if (p.y > box.maxY) box.maxY = p.y;
        }
      const o: Occluder = { rings: f.rings, rule: f.rule, box };
      areas.insert(box, o);
      any = true;
    }
  }
  // Restore paint order.
  const out: Stroke[] = [];
  for (const shape of [...kept.keys()].sort((p, q) => p - q)) out.push(...kept.get(shape)!);
  out.push(...free);
  return { strokes: out, stats: { removedMm: Math.max(0, totalLen(strokes) - totalLen(out)) } };
}

/**
 * Merge colours that are visually the same pen (e.g. #000000 and #111111) so they
 * don't become separate pen groups. The first colour seen in each cluster wins.
 */
export function snapColors(strokes: Stroke[], threshold = 40): { strokes: Stroke[]; colors: string[] } {
  const reps: [string, number, number, number][] = [];
  const map = new Map<string, string>();
  for (const st of strokes) {
    const c = st.color;
    if (map.has(c)) continue;
    if (!/^#[0-9a-f]{6}$/i.test(c)) {
      map.set(c, c);
      continue;
    }
    const n = parseInt(c.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const hit = reps.find(([, R, G, B]) => Math.hypot(r - R, g - G, b - B) < threshold);
    if (hit) map.set(c, hit[0]);
    else {
      reps.push([c, r, g, b]);
      map.set(c, c);
    }
  }
  const out = strokes.map((s) => (map.get(s.color) === s.color ? s : { ...s, color: map.get(s.color)! }));
  return { strokes: out, colors: [...new Set(out.map((s) => s.color))] };
}
