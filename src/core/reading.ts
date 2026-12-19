/**
 * Reading order: find the lines of text in a drawing so it can be plotted the way it reads,
 * line by line and left to right along each line, like handwriting.
 *
 * Works on bare geometry (text converted to outlines, single-line fonts, anything):
 *  1. Strokes whose boxes touch are joined into glyph clusters (a letter and its counters,
 *     its dot, a joined word), never letting a cluster grow much taller than its parts.
 *  2. Clusters that sit side by side on a shared band are linked into lines. A line counts
 *     as text if it is tall enough to write and about as tall as its tallest letter (so a
 *     cloud of dots, which also links up, does not).
 *  3. Everything else is drawing: pieces near each other form one drawing (a scatter plot,
 *     one side of an ornamental border), drawn whole in its place.
 *  4. Lines sharing a band form rows, read down the page and along each row; small marks
 *     (a full stop, an i's dot) join the row they sit in.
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

/** Sizes in mm. Below FLOOR a box counts as a point or a hairline. */
const FLOOR = 0.3;
/** Shorter than this, a "line" can't be text a pen can write (a row of dots, say). */
const MIN_TEXT = 1;
/** Shapes taller than this and 30 % of the page are frames and the like. */
const BIG_MIN = 30;
/** Pieces of a drawing closer than this (plus their size) belong together. */
const BLOB_GAP = 1.5;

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

  // Page extent: frames and other page-sized shapes are artwork, judged against the page
  // (not against the letters, whose size varies too much on a mixed design to estimate).
  let pv0 = Infinity, pv1 = -Infinity;
  for (const b of boxes) {
    if (b.v0 < pv0) pv0 = b.v0;
    if (b.v1 > pv1) pv1 = b.v1;
  }
  const pageH = pv1 - pv0;
  const isBig = boxes.map((b) => height(b) > Math.max(0.3 * pageH, BIG_MIN));

  // 1. Glyph clusters: touching boxes of comparable size (a letter's outline and its
  // counters; an accent and its letter), never growing much taller than their parts.
  const dsu = new DSU(n);
  const cbox = boxes.map((b) => ({ ...b }));
  let maxH = 0;
  for (let i = 0; i < n; i++) if (!isBig[i]) maxH = Math.max(maxH, height(boxes[i]));
  const padMax = 0.15 * maxH + 0.05;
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
      const hi = height(cbox[ri]), hj = height(cbox[rj]);
      const big = Math.max(hi, hj, FLOOR);
      // A letter inside a much larger shape's box isn't part of it (a letter inside a
      // seal or a flourish): keep them apart. Dots and crossbars do join their letters.
      if (Math.min(hi, hj) < 0.1 * big && Math.min(hi, hj) >= MIN_TEXT) continue;
      const m = join(cbox[ri], cbox[rj]);
      if (height(m) > 1.6 * big) continue;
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
  const text: Cluster[] = [...clusterOf].map(([r, idx]) => ({ box: cbox[r], idx }));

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
      if (hi > 3 * Math.max(lo, FLOOR) && !contained) continue;
      // Generous: letter-spaced capitals leave wide gaps between words.
      if (uGap(a, b) > 2 * Math.max(lo, FLOOR)) continue;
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
    /** Clusters, for text; the pieces of a drawing otherwise. */
    parts: Cluster[];
    art: boolean;
  }
  // A line of text looks like one: tall enough to write, and several letters long (or one
  // long joined-up word). Anything else is drawing: dots, ornaments, diagrams.
  const lines: Item[] = [];
  const loose: Item[] = [];
  for (const members of lineOf.values()) {
    const parts = members.map((i) => text[i]);
    const box = parts.map((c) => c.box).reduce(join);
    const h = height(box), w = box.u1 - box.u0;
    // Links chain: a cloud of dots can link up into one "line" as tall as the cloud. Real
    // lines are hardly taller than their tallest letter.
    const tallest = Math.max(...parts.map((c) => height(c.box)));
    const isText = h >= MIN_TEXT && h <= 1.5 * tallest && (parts.length >= 2 || w >= 2.5 * h);
    (isText ? lines : loose).push({ box, parts, art: !isText });
  }

  // 3. Drawings: pieces close to each other form one drawing (a scatter plot, one side of
  // a border), drawn whole where it sits.
  const blobDsu = new DSU(loose.length);
  const lb = [...loose.keys()].sort((a, b) => loose[a].box.u0 - loose[b].box.u0);
  let reach: number[] = [];
  let maxLoose = 0;
  for (const it of loose) maxLoose = Math.max(maxLoose, height(it.box), it.box.u1 - it.box.u0);
  for (const i of lb) {
    const a = loose[i].box;
    reach = reach.filter((j) => loose[j].box.u1 + BLOB_GAP + maxLoose >= a.u0);
    for (const j of reach) {
      const b = loose[j].box;
      const gap = BLOB_GAP + Math.min(height(a), height(b), a.u1 - a.u0 || FLOOR, b.u1 - b.u0 || FLOOR);
      if (uGap(a, b) > gap || -vOverlap(a, b) > gap) continue;
      const ri = blobDsu.find(i), rj = blobDsu.find(j);
      if (ri !== rj) blobDsu.p[rj] = ri;
    }
    reach.push(i);
  }
  const blobOf = new Map<number, Item[]>();
  loose.forEach((it, i) => {
    const r = blobDsu.find(i);
    let l = blobOf.get(r);
    if (!l) blobOf.set(r, (l = []));
    l.push(it);
  });
  const drawings: Item[] = [];
  for (const group of blobOf.values()) {
    const parts = group.flatMap((it) => it.parts);
    drawings.push({ box: parts.map((c) => c.box).reduce(join), parts, art: true });
  }
  // A clump of dots can pass for a short line of tiny text. A "line" lying inside a
  // drawing and much smaller than it belongs to the drawing.
  const items: Item[] = [...drawings];
  for (const ln of lines) {
    const host = drawings.find((dr) => {
      const b = dr.box;
      const inside = ln.box.u0 >= b.u0 - BLOB_GAP && ln.box.u1 <= b.u1 + BLOB_GAP && ln.box.v0 >= b.v0 - BLOB_GAP && ln.box.v1 <= b.v1 + BLOB_GAP;
      return inside && height(ln.box) <= 0.25 * height(b) && ln.box.u1 - ln.box.u0 <= 0.5 * (b.u1 - b.u0);
    });
    if (host) {
      host.parts.push(...ln.parts);
      host.box = join(host.box, ln.box);
    } else items.push(ln);
  }
  for (let i = 0; i < n; i++) if (isBig[i]) items.push({ box: boxes[i], parts: [{ box: boxes[i], idx: [i] }], art: true });

  // 4. Rows, down the page. A row is seeded by its first (topmost) line; later lines join
  // if they share its band and are of a similar size. Text goes first, so every row exists
  // before the drawings look for one to sit in; drawings that find none stand alone.
  items.sort((a, b) => a.box.v0 - b.box.v0 || a.box.u0 - b.box.u0);
  interface Row {
    seed: Box;
    reach: Box;
    items: Item[];
    /** A drawing standing alone, drawn whole. */
    art: boolean;
  }
  const rows: Row[] = [];
  const similar = (s: Box, b: Box) => {
    const hs = height(s), hi = height(b);
    const lo = Math.min(hs, hi);
    return vOverlap(s, b) >= 0.5 * lo - 1e-9 && Math.max(hs, hi) <= 3 * Math.max(lo, FLOOR);
  };
  for (const it of items) {
    if (it.art) continue;
    let home: Row | null = null;
    for (let r = rows.length - 1; r >= 0 && !home; r--) {
      const s = rows[r].seed;
      if (similar(s, it.box)) home = rows[r];
      // Rows far above can't take this line; stop looking.
      if (s.v1 < it.box.v0 - 2 * Math.max(height(s), height(it.box))) break;
    }
    if (home) {
      home.items.push(it);
      home.reach = join(home.reach, it.box);
    } else rows.push({ seed: it.box, reach: it.box, items: [it], art: false });
  }
  const textRows = rows.length;
  for (const it of items) {
    if (!it.art) continue;
    // A small mark in the text joins its row as text; a drawing standing beside a line
    // (a picture either side of a name) joins it whole, drawn in its place along the row.
    const hi = height(it.box), wi = it.box.u1 - it.box.u0;
    let best: Row | null = null;
    let bestOv = -Infinity;
    let asMark = false;
    for (let r = 0; r < textRows; r++) {
      const row = rows[r];
      const hs = height(row.seed);
      const ov = vOverlap(row.seed, it.box);
      const mark = hi <= 0.6 * hs && wi <= 0.6 * hs && ov > -0.25 * hs && uGap(row.reach, it.box) < 0.5 * hs;
      if ((mark || similar(row.seed, it.box)) && ov > bestOv) {
        best = row;
        bestOv = ov;
        asMark = mark;
      }
    }
    if (best) best.items.push(asMark ? { ...it, art: false } : it);
    else rows.push({ seed: it.box, reach: it.box, items: [it], art: true });
  }
  rows.sort((a, b) => a.seed.v0 - b.seed.v0 || a.seed.u0 - b.seed.u0);

  // Along each row, every glyph in order of where it starts (so a stray dot or comma lands
  // in its place, and two items sharing a row interleave correctly); a drawing beside the
  // text is drawn whole at its place.
  const units: ReadingUnit[] = [];
  let nLines = 0;
  for (const row of rows) {
    if (row.art) {
      units.push({ idx: row.items[0].parts.flatMap((c) => c.idx), kind: "art", h: height(row.seed) });
      continue;
    }
    nLines++;
    const entries: { u0: number; unit: ReadingUnit }[] = [];
    for (const it of row.items)
      if (it.art) entries.push({ u0: it.box.u0, unit: { idx: it.parts.flatMap((c) => c.idx), kind: "art", h: height(it.box) } });
      else for (const c of it.parts) entries.push({ u0: c.box.u0, unit: { idx: c.idx, kind: "glyph", h: height(c.box) } });
    entries.sort((a, b) => a.u0 - b.u0);
    for (const e of entries) units.push(e.unit);
  }
  return { units, lines: nLines };
}

/** Reading order as a point key along the line, for ordering strokes within a glyph. */
export function alongLine(frame: Frame): (p: Pt) => number {
  return (p) => p.x * frame.u[0] + p.y * frame.u[1];
}
