/** Place document strokes on the paper and in machine coordinates. */
import { bboxOf, bboxValid, type BBox, type Pt, type Stroke } from "./geom";

export type FitMode = "original" | "center" | "fit";

export interface LayoutSettings {
  /** Paper size in mm, as it lies on the plotter (x = machine X). */
  pageW: number;
  pageH: number;
  margin: number;
  fit: FitMode;
  /** Extra scale (1 = 100 %) for "original" and "center". */
  scale: number;
  rotate: 0 | 90 | 180 | 270;
  /** Paper top-left corner relative to the pen's home position, mm. */
  offsetX: number;
  offsetY: number;
  /** Clip strokes to the paper (minus nothing — margins only guide fitting). */
  clip: boolean;
}

export interface LayoutResult {
  /** Strokes in machine coordinates (mm from home). */
  strokes: Stroke[];
  /** Strokes in paper coordinates, for preview. */
  paperStrokes: Stroke[];
  bbox: BBox;
  /** Number of strokes changed by clipping. */
  clipped: number;
}

export const PAGE_SIZES: Record<string, [number, number]> = {
  A3: [297, 420],
  A4: [210, 297],
  A5: [148, 210],
  Letter: [215.9, 279.4],
  "Tabloid / 11×17": [279.4, 431.8],
};

/** The standard paper a drawing of this size was made for, if any (within 1.5 mm). */
export function matchPage(w: number, h: number): { name: string; landscape: boolean } | null {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1.5;
  for (const [name, [pw, ph]] of Object.entries(PAGE_SIZES)) {
    if (near(w, pw) && near(h, ph)) return { name, landscape: false };
    if (near(w, ph) && near(h, pw)) return { name, landscape: true };
  }
  return null;
}

function mapStrokes(strokes: Stroke[], f: (p: Pt) => Pt): Stroke[] {
  return strokes.map((s) => ({ ...s, pts: s.pts.map(f) }));
}

export function layout(strokes: Stroke[], docW: number, docH: number, L: LayoutSettings): LayoutResult {
  // 1. Rotate the document about its page so it stays in the positive quadrant.
  let rs: Stroke[];
  switch (L.rotate) {
    case 90:
      rs = mapStrokes(strokes, (p) => ({ x: docH - p.y, y: p.x }));
      break;
    case 180:
      rs = mapStrokes(strokes, (p) => ({ x: docW - p.x, y: docH - p.y }));
      break;
    case 270:
      rs = mapStrokes(strokes, (p) => ({ x: p.y, y: docW - p.x }));
      break;
    default:
      rs = strokes;
  }

  // 2. Scale & place on paper.
  let s = L.scale > 0 ? L.scale : 1;
  let tx = 0;
  let ty = 0;
  if (L.fit === "fit" || L.fit === "center") {
    const b = bboxOf(rs);
    if (bboxValid(b)) {
      const bw = Math.max(b.maxX - b.minX, 1e-9);
      const bh = Math.max(b.maxY - b.minY, 1e-9);
      const availW = Math.max(L.pageW - 2 * L.margin, 1);
      const availH = Math.max(L.pageH - 2 * L.margin, 1);
      if (L.fit === "fit") s = Math.min(availW / bw, availH / bh);
      tx = L.margin + (availW - bw * s) / 2 - b.minX * s;
      ty = L.margin + (availH - bh * s) / 2 - b.minY * s;
    }
  }
  let paper = mapStrokes(rs, (p) => ({ x: p.x * s + tx, y: p.y * s + ty }));

  // 3. Clip to paper.
  let clipped = 0;
  if (L.clip) {
    const out: Stroke[] = [];
    for (const st of paper) {
      const parts = clipPolyline(st.pts, 0, 0, L.pageW, L.pageH);
      if (parts.length !== 1 || parts[0].length !== st.pts.length) clipped++;
      for (const pts of parts) if (pts.length >= 2) out.push({ ...st, pts });
    }
    paper = out;
  }

  const machine = mapStrokes(paper, (p) => ({ x: p.x + L.offsetX, y: p.y + L.offsetY }));
  return { strokes: machine, paperStrokes: paper, bbox: bboxOf(paper), clipped };
}

/** Clip a polyline to an axis-aligned rectangle; returns the visible pieces. */
export function clipPolyline(pts: Pt[], x0: number, y0: number, x1: number, y1: number): Pt[][] {
  const res: Pt[][] = [];
  let cur: Pt[] | null = null;
  const eps = 1e-9;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let t0 = 0;
    let t1 = 1;
    const p = [-dx, dx, -dy, dy];
    const q = [a.x - x0, x1 - a.x, a.y - y0, y1 - a.y];
    let visible = true;
    for (let k = 0; k < 4; k++) {
      if (Math.abs(p[k]) < eps) {
        if (q[k] < 0) {
          visible = false;
          break;
        }
      } else {
        const r = q[k] / p[k];
        if (p[k] < 0) {
          if (r > t1) {
            visible = false;
            break;
          }
          if (r > t0) t0 = r;
        } else {
          if (r < t0) {
            visible = false;
            break;
          }
          if (r < t1) t1 = r;
        }
      }
    }
    if (!visible) {
      cur = null;
      continue;
    }
    const pa = t0 > 0 ? { x: a.x + t0 * dx, y: a.y + t0 * dy } : a;
    const pb = t1 < 1 ? { x: a.x + t1 * dx, y: a.y + t1 * dy } : b;
    if (!cur || t0 > 0) {
      cur = [pa];
      res.push(cur);
    }
    cur.push(pb);
    if (t1 < 1) cur = null;
  }
  return res;
}

type Dir4 = "ltr" | "rtl" | "ttb" | "btt";
const DIR_VEC: Record<Dir4, [number, number]> = { ltr: [1, 0], rtl: [-1, 0], ttb: [0, 1], btt: [0, -1] };

/**
 * A sweep direction given relative to the design, as a direction on the plotter after the
 * layout's rotation (same linear map as `layout`: 90° sends design +x to plotter +y).
 */
/** The design's reading frame on the plotter: u = along its lines, v = down its page. */
export function readingFrame(rotate: LayoutSettings["rotate"]): { u: [number, number]; v: [number, number] } {
  return { u: DIR_VEC[rotateSweep("ltr" as Dir4, rotate)], v: DIR_VEC[rotateSweep("ttb" as Dir4, rotate)] };
}

export function rotateSweep<S extends string>(sweep: S, rotate: LayoutSettings["rotate"]): S {
  if (!(sweep in DIR_VEC)) return sweep; // "out", "none", …
  let [dx, dy] = DIR_VEC[sweep as unknown as Dir4];
  for (let r = 0; r < rotate; r += 90) [dx, dy] = [-dy, dx];
  const hit = (Object.keys(DIR_VEC) as Dir4[]).find((k) => DIR_VEC[k][0] === dx && DIR_VEC[k][1] === dy)!;
  return hit as unknown as S;
}
