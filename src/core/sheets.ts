/**
 * Multi-sheet plotting:
 *  - editions: the same drawing on N sheets, optionally numbered "3/25"
 *  - tiles:    one large drawing split over cols × rows sheets, with overlap and alignment marks
 */
import { bboxOf, type Pt, type Stroke } from "./geom";
import { clipPolyline, layout, type LayoutResult, type LayoutSettings } from "./layout";

export type SheetMode = "single" | "edition" | "tiles";
export type Corner = "br" | "bl" | "tr" | "tl";

export interface SheetSettings {
  mode: SheetMode;
  copies: number;
  startNumber: number;
  /** Write "n/total" on each sheet. */
  number: boolean;
  numberCorner: Corner;
  /** Cap height of the numbering, mm. */
  numberSize: number;
  cols: number;
  rows: number;
  /** Overlap between neighbouring tiles, mm. */
  overlap: number;
  /** Corner alignment marks on tiles. */
  marks: boolean;
}

export const DEFAULT_SHEETS: SheetSettings = {
  mode: "single",
  copies: 5,
  startNumber: 1,
  number: true,
  numberCorner: "br",
  numberSize: 3,
  cols: 2,
  rows: 2,
  overlap: 10,
  marks: true,
};

export function sheetCount(s: SheetSettings): number {
  if (s.mode === "edition") return Math.max(1, Math.floor(s.copies));
  if (s.mode === "tiles") return Math.max(1, Math.floor(s.cols)) * Math.max(1, Math.floor(s.rows));
  return 1;
}

/** Printable window of one sheet (page minus margins), mm. */
function windowSize(L: LayoutSettings): { w: number; h: number } {
  return { w: Math.max(1, L.pageW - 2 * L.margin), h: Math.max(1, L.pageH - 2 * L.margin) };
}

/** Total poster size for a tiled layout, mm. */
export function posterSize(L: LayoutSettings, s: SheetSettings): { w: number; h: number } {
  const { w, h } = windowSize(L);
  const cols = Math.max(1, Math.floor(s.cols));
  const rows = Math.max(1, Math.floor(s.rows));
  const ov = Math.max(0, Math.min(s.overlap, Math.min(w, h) / 2));
  return { w: cols * w - (cols - 1) * ov, h: rows * h - (rows - 1) * ov };
}

export interface SheetLayout extends LayoutResult {
  /** Extra strokes for this sheet (numbering, marks), machine coords. Not part of the drawing's groups. */
  extras: Stroke[];
  /** Human label, e.g. "3/25" or "B2". */
  label: string;
}

const shift = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => ({ ...s, pts: s.pts.map((p) => ({ x: p.x + dx, y: p.y + dy })) }));

/** Lay out sheet `index` (0-based). */
export function layoutSheet(
  strokes: Stroke[],
  docW: number,
  docH: number,
  L: LayoutSettings,
  s: SheetSettings,
  index: number,
): SheetLayout {
  const n = sheetCount(s);
  const i = Math.min(Math.max(0, index), n - 1);
  if (s.mode !== "tiles") {
    const r = layout(strokes, docW, docH, L);
    let extras: Stroke[] = [];
    let label = "";
    if (s.mode === "edition") {
      label = `${s.startNumber + i}/${s.startNumber + n - 1}`;
      if (s.number) extras = shift(cornerText(label, L, s.numberCorner, s.numberSize), L.offsetX, L.offsetY);
    }
    return { ...r, extras, label };
  }

  // Tiles: lay the drawing out on the whole poster, then cut out this sheet's window.
  const cols = Math.max(1, Math.floor(s.cols));
  const { w, h } = windowSize(L);
  const poster = posterSize(L, s);
  const ov = Math.max(0, Math.min(s.overlap, Math.min(w, h) / 2));
  const P = layout(strokes, docW, docH, { ...L, pageW: poster.w, pageH: poster.h, margin: 0, offsetX: 0, offsetY: 0, clip: true });
  const col = i % cols;
  const row = Math.floor(i / cols);
  const x0 = col * (w - ov);
  const y0 = row * (h - ov);
  const paper: Stroke[] = [];
  let clipped = 0;
  for (const st of P.paperStrokes) {
    const parts = clipPolyline(st.pts, x0, y0, x0 + w, y0 + h);
    if (parts.length !== 1 || parts[0].length !== st.pts.length) clipped++;
    for (const pts of parts)
      if (pts.length >= 2) paper.push({ ...st, pts: pts.map((p) => ({ x: p.x - x0 + L.margin, y: p.y - y0 + L.margin })) });
  }
  const label = `${String.fromCharCode(65 + row)}${col + 1}`;
  const extras: Stroke[] = [];
  if (s.marks) extras.push(...cornerMarks(L));
  if (s.number) extras.push(...cornerText(`${i + 1}/${n}`, L, s.numberCorner, s.numberSize));
  return {
    strokes: shift(paper, L.offsetX, L.offsetY),
    paperStrokes: paper,
    bbox: bboxOf(paper),
    clipped,
    extras: shift(extras, L.offsetX, L.offsetY),
    label,
  };
}

/** L-shaped ticks just outside each corner of the printable window (paper coords). */
function cornerMarks(L: LayoutSettings): Stroke[] {
  const gap = Math.min(1.5, L.margin / 3);
  const len = Math.min(5, Math.max(1, L.margin - gap - 0.5));
  if (L.margin < 2) return [];
  const x0 = L.margin;
  const y0 = L.margin;
  const x1 = L.pageW - L.margin;
  const y1 = L.pageH - L.margin;
  const mk = (pts: [number, number][]): Stroke => ({ pts: pts.map(([x, y]) => ({ x, y })), layer: "", color: "" });
  return [
    mk([[x0 - gap - len, y0], [x0 - gap, y0]]), mk([[x0, y0 - gap - len], [x0, y0 - gap]]),
    mk([[x1 + gap, y0], [x1 + gap + len, y0]]), mk([[x1, y0 - gap - len], [x1, y0 - gap]]),
    mk([[x0 - gap - len, y1], [x0 - gap, y1]]), mk([[x0, y1 + gap], [x0, y1 + gap + len]]),
    mk([[x1 + gap, y1], [x1 + gap + len, y1]]), mk([[x1, y1 + gap], [x1, y1 + gap + len]]),
  ];
}

/** Text placed in a margin corner of the paper (paper coords). */
function cornerText(text: string, L: LayoutSettings, corner: Corner, size: number): Stroke[] {
  const width = textWidth(text, size);
  const inset = Math.max(2, L.margin / 2 - size / 2);
  const right = corner === "br" || corner === "tr";
  const bottom = corner === "br" || corner === "bl";
  const x = right ? L.pageW - L.margin - width : L.margin;
  const y = bottom ? L.pageH - inset - size : inset;
  return textStrokes(text, x, Math.max(0.5, y), size);
}

// ---------------------------------------------------------------- tiny single-stroke font
// Glyphs on a 4 × 6 grid (y down), advance 6 units. Enough for numbering.
const GLYPHS: Record<string, [number, number][][]> = {
  "0": [[[1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0]]],
  "1": [[[1, 1], [2, 0], [2, 6]], [[1, 6], [3, 6]]],
  "2": [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [0, 6], [4, 6]]],
  "3": [[[0, 0], [4, 0], [2, 2.5], [3, 2.5], [4, 3.5], [4, 5], [3, 6], [1, 6], [0, 5]]],
  "4": [[[3, 6], [3, 0], [0, 4], [4, 4]]],
  "5": [[[4, 0], [0, 0], [0, 2.5], [3, 2.5], [4, 3.5], [4, 5], [3, 6], [0, 6]]],
  "6": [[[3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 3.5], [3, 2.5], [0, 2.5]]],
  "7": [[[0, 0], [4, 0], [1.5, 6]]],
  "8": [[[1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3], [1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3]]],
  "9": [[[4, 3.5], [1, 3.5], [0, 2.5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6]]],
  "/": [[[4, 0], [0, 6]]],
  "-": [[[0.5, 3], [3.5, 3]]],
  A: [[[0, 6], [2, 0], [4, 6]], [[0.7, 4], [3.3, 4]]],
  B: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]], [[0, 0], [3, 0], [4, 1], [4, 2], [3, 3]]],
  C: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5]]],
  D: [[[0, 0], [0, 6], [2.5, 6], [4, 4.5], [4, 1.5], [2.5, 0], [0, 0]]],
  E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
  F: [[[4, 0], [0, 0], [0, 6]], [[0, 3], [3, 3]]],
  G: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 3.5], [2.5, 3.5]]],
  H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
};

const ADVANCE = 6;

export function textWidth(text: string, size: number): number {
  const u = size / 6;
  return Math.max(0, text.length * ADVANCE - 2) * u;
}

/** Single-stroke text with its top-left at (x, y), cap height `size` mm. */
export function textStrokes(text: string, x: number, y: number, size: number): Stroke[] {
  const u = size / 6;
  const out: Stroke[] = [];
  [...text.toUpperCase()].forEach((ch, k) => {
    const g = GLYPHS[ch];
    if (!g) return;
    const ox = x + k * ADVANCE * u;
    for (const line of g) out.push({ pts: line.map(([gx, gy]): Pt => ({ x: ox + gx * u, y: y + gy * u })), layer: "", color: "" });
  });
  return out;
}
