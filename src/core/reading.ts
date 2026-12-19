/**
 * Reading order: find the lines of text in a drawing so it can be plotted the way it reads,
 * line by line and left to right along each line, like handwriting.
 *
 * Works on bare geometry (text that was converted to paths, single-line fonts, anything):
 *  1. Strokes whose boxes touch are joined into glyph clusters (a letter, its dot, a joined
 *     word), never letting a cluster grow taller than ~1.6× its parts, so lines can't fuse.
 *  2. Clusters of similar size that sit side by side on a shared band are linked into lines.
 *  3. Lines that share a band (and small marks such as commas) form rows; rows go down the
 *     page, items along each row. Large artwork (borders, seals) stays whole, in its place.
 *
 * Everything happens in a reading frame (u along the line, v down the page), so a design
 * that was rotated on the paper is still read the way it was designed.
 */
import type { Pt, Stroke } from "./geom";

/** Unit vectors in machine coordinates: u = reading direction, v = next-line direction. */
export interface Frame {
  u: [number, number];
  v: [number, number];
}

export const UPRIGHT: Frame = { u: [1, 0], v: [0, 1] };

export interface ReadingUnit {
  /** Indices into the input strokes. */
  idx: number[];
  /** "glyph": part of a line of text; "art": anything else, kept whole. */
  kind: "glyph" | "art";
  /** Height across the line, mm. */
  h: number;
}

export interface Reading {
  /** Units in reading order. */
  units: ReadingUnit[];
  /** Rows of text found (a rule or a row of two items counts once). */
  lines: number;
}

interface Box {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

class DSU {
  p: Int32Array;
  constructor(n: number) {
    this.p = new Int32Array(n);
    for (let i = 0; i < n; i++) this.p[i] = i;
  }
  find(i: number): number {
    while (this.p[i] !== i) i = this.p[i] = this.p[this.p[i]];
    return i;
  }
}

const height = (b: Box) => b.v1 - b.v0;
const join = (a: Box, b: Box): Box => ({
  u0: Math.min(a.u0, b.u0),
  u1: Math.max(a.u1, b.u1),
  v0: Math.min(a.v0, b.v0),
  v1: Math.max(a.v1, b.v1),
});
/** Overlap of the v ranges (negative = gap). */
const vOverlap = (a: Box, b: Box) => Math.min(a.v1, b.v1) - Math.max(a.v0, b.v0);
/** Gap between the u ranges (negative = overlap). */
const uGap = (a: Box, b: Box) => Math.max(a.u0, b.u0) - Math.min(a.u1, b.u1);

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
}

export function findReading(strokes: Stroke[], frame: Frame = UPRIGHT): Reading {
  const n = strokes.length;
  if (!n) return { units: [], lines: 0 };
  const [ux, uy] = frame.u;
  const [vx, vy] = frame.v;
  const boxes: Box[] = strokes.map((s) => {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of s.pts) {
      const u = p.x * ux + p.y * uy;
      const v = p.x * vx + p.y * vy;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    return { u0, u1, v0, v1 };
  });

  // Typical stroke height: a scale for "small" and "large". Text-heavy pages put it near
  // the size of a letter; anything many times taller is artwork.
  const medH = Math.max(0.2, median(boxes.map(height).filter((h) => h > 1e-6)) || 1);
  const bigH = 8 * medH;
  const isBig = boxes.map((b) => height(b) > bigH);

  // 1. Glyph clusters: sort-and-sweep along u for touching boxes.
  const dsu = new DSU(n);
  const cbox = boxes.map((b) => ({ ...b }));
  const padMax = 0.15 * bigH;
  const byU = [...Array(n).keys()].filter((i) => !isBig[i]).sort((a, b) => boxes[a].u0 - boxes[b].u0);
  let active: number[] = [];
  for (const i of byU) {
    const bi = boxes[i];
    active = active.filter((j) => boxes[j].u1 + padMax >= bi.u0);
    for (const j of active) {
      const bj = boxes[j];
      const pad = Math.max(0.05, 0.15 * Math.max(height(bi), height(bj)));
      if (uGap(bi, bj) > pad || -vOverlap(bi, bj) > pad) continue;
      const ri = dsu.find(i), rj = dsu.find(j);
      if (ri === rj) continue;
      const m = join(cbox[ri], cbox[rj]);
      const cap = 1.6 * Math.max(height(cbox[ri]), height(cbox[rj]), 0.5 * medH);
      if (height(m) > cap) continue;
      dsu.p[rj] = ri;
      cbox[ri] = m;
    }
    active.push(i);
  }
  const clusterOf = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (isBig[i]) continue;
    const r = dsu.find(i);
    let l = clusterOf.get(r);
    if (!l) clusterOf.set(r, (l = []));
    l.push(i);
  }
  interface Cluster {
    box: Box;
    idx: number[];
  }
  const clusters: Cluster[] = [...clusterOf].map(([r, idx]) => ({ box: cbox[r], idx }));
  const art: Cluster[] = [];
  for (let i = 0; i < n; i++) if (isBig[i]) art.push({ box: boxes[i], idx: [i] });
  // A cluster that is itself far taller than a letter (a seal, a frame of short strokes)
  // is artwork, not text.
  const text: Cluster[] = [];
  for (const c of clusters) (height(c.box) > bigH ? art : text).push(c);

  // 2. Lines: link side-by-side clusters that share a band.
  const m = text.length;
  const lineDsu = new DSU(m);
  const byV = [...Array(m).keys()].sort((a, b) => text[a].box.v0 - text[b].box.v0);
  let act: number[] = [];
  for (const i of byV) {
    const a = text[i].box;
    act = act.filter((j) => text[j].box.v1 >= a.v0);
    for (const j of act) {
      const b = text[j].box;
      const ha = height(a), hb = height(b);
      const lo = Math.min(ha, hb), hi = Math.max(ha, hb);
      const ov = vOverlap(a, b);
      if (ov < 0.5 * lo - 1e-9) continue;
      const contained = ov >= lo - 1e-9;
      if (hi > 3 * Math.max(lo, 0.25 * medH) && !contained) continue;
      if (uGap(a, b) > 1.2 * Math.max(hi, 0.5 * medH)) continue;
      const ri = lineDsu.find(i), rj = lineDsu.find(j);
      if (ri !== rj) lineDsu.p[rj] = ri;
    }
    act.push(i);
  }
  const lineOf = new Map<number, number[]>();
  for (let i = 0; i < m; i++) {
    const r = lineDsu.find(i);
    let l = lineOf.get(r);
    if (!l) lineOf.set(r, (l = []));
    l.push(i);
  }

  interface Item {
    box: Box;
    /** Clusters, for text; a single art cluster otherwise. */
    parts: Cluster[];
    art: boolean;
  }
  const items: Item[] = [];
  for (const members of lineOf.values()) {
    const parts = members.map((i) => text[i]);
    const box = parts.map((c) => c.box).reduce(join);
    items.push({ box, parts, art: false });
  }
  for (const c of art) items.push({ box: c.box, parts: [c], art: true });

  // 3. Rows, down the page. A row is seeded by its first (topmost) item; later items join
  // if they share its band and are of a similar size, or are small marks inside its reach.
  items.sort((a, b) => a.box.v0 - b.box.v0 || a.box.u0 - b.box.u0);
  interface Row {
    seed: Box;
    reach: Box;
    items: Item[];
  }
  const rows: Row[] = [];
  for (const it of items) {
    let home: Row | null = null;
    if (!it.art) {
      for (let r = rows.length - 1; r >= 0 && !home; r--) {
        const row = rows[r];
        if (row.items[0].art) continue;
        const s = row.seed;
        const hs = height(s), hi = height(it.box);
        const ov = vOverlap(s, it.box);
        const lo = Math.min(hs, hi);
        const similar = ov >= 0.5 * lo - 1e-9 && Math.max(hs, hi) <= 3 * Math.max(lo, 0.25 * medH);
        const mark = hi <= 0.6 * hs && ov > -0.25 * hs && uGap(row.reach, it.box) < hs;
        if (similar || mark) home = row;
        // Rows far above can't take this item; stop looking.
        if (s.v1 < it.box.v0 - 2 * Math.max(hs, hi)) break;
      }
    }
    if (home) {
      home.items.push(it);
      home.reach = join(home.reach, it.box);
    } else rows.push({ seed: it.box, reach: it.box, items: [it] });
  }

  // Along each row, every glyph in order of where it starts (so a stray dot or comma lands
  // in its place, and two items sharing a row interleave correctly).
  const units: ReadingUnit[] = [];
  let lines = 0;
  for (const row of rows) {
    const parts = row.items.flatMap((it) => it.parts.map((c) => ({ c, art: it.art })));
    parts.sort((a, b) => a.c.box.u0 - b.c.box.u0);
    if (!row.items[0].art) lines++;
    for (const { c, art } of parts) units.push({ idx: c.idx, kind: art ? "art" : "glyph", h: height(c.box) });
  }
  return { units, lines };
}

/** Reading order as a point key along the line, for ordering strokes within a glyph. */
export function alongLine(frame: Frame): (p: Pt) => number {
  return (p) => p.x * frame.u[0] + p.y * frame.u[1];
}
