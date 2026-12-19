/** Stroke ordering to minimise pen-up travel (greedy nearest neighbour with reversal). */
import { dist, polylineLength, type Pt, type Stroke } from "./geom";
import { alongLine, findReading, UPRIGHT, type Frame } from "./reading";

export type GroupBy = "none" | "layer" | "color";

/** Visual drawing order (useful when filming a plot), or none for pure shortest travel. */
export type Sweep = "none" | "ltr" | "rtl" | "ttb" | "btt" | "out" | "text";

export interface OrderOptions {
  reorder: boolean;
  /** Sweep across the page in bands, shortest-travel order within each band. */
  sweep?: Sweep;
  /** Band width for sweeps, mm. Smaller = stricter sweep, more pen-up travel. */
  sweepBand?: number;
  /** Reading frame for "text" (which way the design's lines run on the plotter). */
  frame?: Frame;
  allowReverse: boolean;
  groupBy: GroupBy;
  /** Groups to plot, in order. Groups not listed are skipped. Undefined = all, in first-seen order. */
  groups?: string[];
  /** Drop strokes shorter than this (mm). */
  minLength?: number;
}

export function groupKey(s: Stroke, by: GroupBy): string {
  return by === "layer" ? s.layer : by === "color" ? s.color : "";
}

/** Group keys in first-seen order. */
export function listGroups(strokes: Stroke[], by: GroupBy): string[] {
  const seen: string[] = [];
  const set = new Set<string>();
  for (const s of strokes) {
    const k = groupKey(s, by);
    if (!set.has(k)) {
      set.add(k);
      seen.push(k);
    }
  }
  return seen;
}

export interface Ordered {
  strokes: Stroke[];
  /** Group key for each stroke (parallel to strokes). */
  group: string[];
}

export function orderStrokes(strokes: Stroke[], start: Pt, o: OrderOptions): Ordered {
  const minLen = o.minLength ?? 0.01;
  const usable = strokes.filter((s) => s.pts.length >= 2 && polylineLength(s.pts) >= minLen);
  const groups = o.groups ?? listGroups(usable, o.groupBy);
  const out: Stroke[] = [];
  const gOut: string[] = [];
  let pos = start;
  const sweep = o.sweep ?? "none";
  // Centre for "out" sweeps: middle of everything being plotted, so all pens share it.
  let centre = start;
  if (sweep === "out" && usable.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of usable)
      for (const p of s.pts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    centre = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }
  for (const g of groups) {
    const members = usable.filter((s) => groupKey(s, o.groupBy) === g);
    const ordered = !o.reorder
      ? members
      : sweep === "none"
        ? greedy(members, pos, o.allowReverse)
        : sweep === "text"
          ? readingOrder(members, pos, o.allowReverse, o.frame ?? UPRIGHT)
          : sweepOrder(members, pos, o.allowReverse, sweepKey(sweep, centre), Math.max(0.5, o.sweepBand ?? 10));
    for (const s of ordered) {
      out.push(s);
      gOut.push(g);
    }
    if (ordered.length) pos = ordered[ordered.length - 1].pts[ordered[ordered.length - 1].pts.length - 1];
  }
  return { strokes: out, group: gOut };
}

function sweepKey(sweep: Exclude<Sweep, "none" | "text">, centre: Pt): (p: Pt) => number {
  switch (sweep) {
    case "ltr":
      return (p) => p.x;
    case "rtl":
      return (p) => -p.x;
    case "ttb":
      return (p) => p.y;
    case "btt":
      return (p) => -p.y;
    case "out":
      return (p) => Math.hypot(p.x - centre.x, p.y - centre.y);
  }
}

/**
 * Sweep order: each stroke joins the band where the sweep first reaches it (its leftmost
 * point for left-to-right, nearest point for centre-out); bands are drawn in sweep order,
 * shortest-travel order within a band.
 */
function sweepOrder(strokes: Stroke[], start: Pt, allowReverse: boolean, key: (p: Pt) => number, band: number): Stroke[] {
  const bands = new Map<number, Stroke[]>();
  for (const s of strokes) {
    let k = Infinity;
    for (const p of s.pts) k = Math.min(k, key(p));
    const b = Math.floor(k / band);
    let l = bands.get(b);
    if (!l) bands.set(b, (l = []));
    l.push(s);
  }
  const out: Stroke[] = [];
  let pos = start;
  for (const b of [...bands.keys()].sort((x, y) => x - y)) {
    const part = greedy(bands.get(b)!, pos, allowReverse);
    out.push(...part);
    if (part.length) pos = part[part.length - 1].pts[part[part.length - 1].pts.length - 1];
  }
  return out;
}

/**
 * Reading order: lines of text top to bottom, each written along its line; within a
 * letter (or joined word) a short sweep along the line; artwork drawn whole where it sits.
 */
function readingOrder(strokes: Stroke[], start: Pt, allowReverse: boolean, frame: Frame): Stroke[] {
  const key = alongLine(frame);
  const out: Stroke[] = [];
  let pos = start;
  for (const u of findReading(strokes, frame).units) {
    const members = u.idx.map((i) => strokes[i]);
    const part = u.kind === "art" ? greedy(members, pos, allowReverse) : sweepOrder(members, pos, allowReverse, key, Math.max(0.3, u.h / 2));
    out.push(...part);
    if (part.length) pos = part[part.length - 1].pts[part[part.length - 1].pts.length - 1];
  }
  return out;
}

/** Total pen-up travel for an ordered stroke list starting (and ending) at `home`. */
export function travelLength(strokes: Stroke[], home: Pt, returnHome = true): number {
  let pos = home;
  let L = 0;
  for (const s of strokes) {
    L += dist(pos, s.pts[0]);
    pos = s.pts[s.pts.length - 1];
  }
  if (returnHome) L += dist(pos, home);
  return L;
}

function greedy(strokes: Stroke[], start: Pt, allowReverse: boolean): Stroke[] {
  const n = strokes.length;
  if (n <= 1) return strokes.slice();
  // Spatial hash of endpoints.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of strokes) {
    for (const p of [s.pts[0], s.pts[s.pts.length - 1]]) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const dim = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(n / 2))));
  const cell = span / dim + 1e-9;
  const grid: number[][] = Array.from({ length: dim * dim }, () => []);
  const cx = (x: number) => Math.min(dim - 1, Math.max(0, Math.floor((x - minX) / cell)));
  const cy = (y: number) => Math.min(dim - 1, Math.max(0, Math.floor((y - minY) / cell)));
  // entry id = stroke*2 + (0 = start, 1 = end)
  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    const a = s.pts[0];
    grid[cy(a.y) * dim + cx(a.x)].push(i * 2);
    if (allowReverse) {
      const b = s.pts[s.pts.length - 1];
      grid[cy(b.y) * dim + cx(b.x)].push(i * 2 + 1);
    }
  }
  const used = new Uint8Array(n);
  const out: Stroke[] = [];
  let pos = start;
  for (let k = 0; k < n; k++) {
    const gx = cx(pos.x);
    const gy = cy(pos.y);
    // Any endpoint in a cell at Chebyshev ring r is at least (r - 1) * cell away from pos
    // (also when pos lies outside the grid and was clamped), so the stop test is safe.
    let best = -1;
    let bestD = Infinity;
    for (let r = 0; r < dim * 2 + 2; r++) {
      if (best >= 0 && bestD <= Math.max(0, (r - 1) * cell)) break;
      const y0 = gy - r, y1 = gy + r, x0 = gx - r, x1 = gx + r;
      for (let y = y0; y <= y1; y++) {
        if (y < 0 || y >= dim) continue;
        const edgeRow = y === y0 || y === y1;
        for (let x = x0; x <= x1; x += edgeRow ? 1 : x1 - x0 || 1) {
          if (x < 0 || x >= dim) continue;
          const bucket = grid[y * dim + x];
          for (let j = bucket.length - 1; j >= 0; j--) {
            const e = bucket[j];
            const si = e >> 1;
            if (used[si]) {
              bucket[j] = bucket[bucket.length - 1];
              bucket.pop();
              continue;
            }
            const s = strokes[si];
            const p = e & 1 ? s.pts[s.pts.length - 1] : s.pts[0];
            const d = Math.hypot(p.x - pos.x, p.y - pos.y);
            if (d < bestD) {
              bestD = d;
              best = e;
            }
          }
        }
      }
    }
    if (best < 0) break; // should not happen
    const si = best >> 1;
    used[si] = 1;
    const s = strokes[si];
    const chosen = best & 1 ? { ...s, pts: s.pts.slice().reverse() } : s;
    out.push(chosen);
    pos = chosen.pts[chosen.pts.length - 1];
  }
  return out;
}

/**
 * Draw every stroke `passes` times, alternating direction so the pen stays down
 * between passes (useful for faint pens or rough paper).
 */
export function expandPasses(ord: Ordered, passes: number | ((group: string) => number)): Ordered {
  const per = typeof passes === "number" ? () => passes : passes;
  if (ord.group.every((g) => Math.max(1, Math.floor(per(g))) === 1)) return ord;
  const strokes: Stroke[] = [];
  const group: string[] = [];
  ord.strokes.forEach((s, i) => {
    const n = Math.max(1, Math.floor(per(ord.group[i])));
    for (let k = 0; k < n; k++) {
      strokes.push(k % 2 === 0 ? s : { ...s, pts: s.pts.slice().reverse() });
      group.push(ord.group[i]);
    }
  });
  return { strokes, group };
}
