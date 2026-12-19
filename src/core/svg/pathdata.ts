/**
 * SVG path data: parse `d`, normalise every command to absolute lines and
 * cubic Béziers, then flatten to polylines after transformation.
 */
import type { Pt } from "../geom";
import { apply, type Mat } from "./transform";

export type Seg =
  | { k: "L"; p: Pt }
  | { k: "C"; c1: Pt; c2: Pt; p: Pt };

export interface SubPath {
  start: Pt;
  segs: Seg[];
  closed: boolean;
}

const NUM = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;

class Tokens {
  i = 0;
  constructor(private s: string) {}
  private skip() {
    const s = this.s;
    while (this.i < s.length) {
      const ch = s.charCodeAt(this.i);
      // whitespace or comma
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 44) this.i++;
      else break;
    }
  }
  done(): boolean {
    this.skip();
    return this.i >= this.s.length;
  }
  peekCommand(): string | null {
    this.skip();
    const ch = this.s[this.i];
    return ch && /[MmLlHhVvCcSsQqTtAaZz]/.test(ch) ? ch : null;
  }
  command(): string {
    const c = this.peekCommand();
    if (!c) throw new Error(`Expected path command at ${this.i}`);
    this.i++;
    return c;
  }
  hasNumber(): boolean {
    this.skip();
    NUM.lastIndex = this.i;
    return NUM.test(this.s);
  }
  num(): number {
    this.skip();
    NUM.lastIndex = this.i;
    const m = NUM.exec(this.s);
    if (!m) throw new Error(`Expected number at ${this.i}`);
    this.i = NUM.lastIndex;
    return parseFloat(m[0]);
  }
  /** Arc flags may be written without separators ("a1 1 0 01 5 5"). */
  flag(): number {
    this.skip();
    const ch = this.s[this.i];
    if (ch === "0" || ch === "1") {
      this.i++;
      return ch === "1" ? 1 : 0;
    }
    throw new Error(`Expected arc flag at ${this.i}`);
  }
}

/** Parse path data into absolute subpaths of lines and cubics. Malformed tails are dropped. */
export function parsePath(d: string): SubPath[] {
  const out: SubPath[] = [];
  const t = new Tokens(d);
  let cur: SubPath | null = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  // reflection control points for S/T
  let lastC: Pt | null = null;
  let lastQ: Pt | null = null;

  const ensure = () => {
    if (!cur) {
      cur = { start: { x, y }, segs: [], closed: false };
      out.push(cur);
    }
    return cur;
  };
  const lineTo = (nx: number, ny: number) => {
    ensure().segs.push({ k: "L", p: { x: nx, y: ny } });
    x = nx;
    y = ny;
  };
  const cubicTo = (c1: Pt, c2: Pt, p: Pt) => {
    ensure().segs.push({ k: "C", c1, c2, p });
    x = p.x;
    y = p.y;
  };

  try {
    while (!t.done()) {
      const cmd = t.command();
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      let first = true;
      do {
        const ox = rel ? x : 0;
        const oy = rel ? y : 0;
        let isC = false;
        let isQ = false;
        switch (C) {
          case "M": {
            const nx = t.num() + ox;
            const ny = t.num() + oy;
            if (first) {
              cur = { start: { x: nx, y: ny }, segs: [], closed: false };
              out.push(cur);
              x = sx = nx;
              y = sy = ny;
            } else lineTo(nx, ny); // implicit lineto
            break;
          }
          case "L":
            lineTo(t.num() + ox, t.num() + oy);
            break;
          case "H":
            lineTo(t.num() + ox, y);
            break;
          case "V":
            lineTo(x, t.num() + oy);
            break;
          case "C": {
            const c1 = { x: t.num() + ox, y: t.num() + oy };
            const c2 = { x: t.num() + ox, y: t.num() + oy };
            const p = { x: t.num() + ox, y: t.num() + oy };
            cubicTo(c1, c2, p);
            lastC = c2;
            isC = true;
            break;
          }
          case "S": {
            const c1: Pt = lastC ? { x: 2 * x - lastC.x, y: 2 * y - lastC.y } : { x, y };
            const c2 = { x: t.num() + ox, y: t.num() + oy };
            const p = { x: t.num() + ox, y: t.num() + oy };
            cubicTo(c1, c2, p);
            lastC = c2;
            isC = true;
            break;
          }
          case "Q": {
            const q = { x: t.num() + ox, y: t.num() + oy };
            const p = { x: t.num() + ox, y: t.num() + oy };
            quadTo(q, p);
            lastQ = q;
            isQ = true;
            break;
          }
          case "T": {
            const q: Pt = lastQ ? { x: 2 * x - lastQ.x, y: 2 * y - lastQ.y } : { x, y };
            const p = { x: t.num() + ox, y: t.num() + oy };
            quadTo(q, p);
            lastQ = q;
            isQ = true;
            break;
          }
          case "A": {
            const rx = t.num();
            const ry = t.num();
            const rot = t.num();
            const large = t.flag();
            const sweep = t.flag();
            const p = { x: t.num() + ox, y: t.num() + oy };
            for (const c of arcToCubics({ x, y }, rx, ry, rot, large, sweep, p)) cubicTo(c.c1, c.c2, c.p);
            break;
          }
          case "Z": {
            const c = ensure();
            if (x !== sx || y !== sy) c.segs.push({ k: "L", p: { x: sx, y: sy } });
            c.closed = true;
            x = sx;
            y = sy;
            cur = null; // a following command without M starts at the subpath start
            break;
          }
        }
        if (!isC) lastC = null;
        if (!isQ) lastQ = null;
        first = false;
        if (C === "Z") break;
      } while (t.hasNumber());
    }
  } catch {
    // SVG spec: render up to the first error.
  }

  function quadTo(q: Pt, p: Pt) {
    const c1 = { x: x + (2 / 3) * (q.x - x), y: y + (2 / 3) * (q.y - y) };
    const c2 = { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) };
    cubicTo(c1, c2, p);
  }

  return out;
}

/** Convert an SVG elliptical arc to cubic Béziers (endpoint → centre parameterisation). */
export function arcToCubics(
  p0: Pt,
  rx: number,
  ry: number,
  phiDeg: number,
  largeArc: number,
  sweep: number,
  p1: Pt,
): { c1: Pt; c2: Pt; p: Pt }[] {
  if (p0.x === p1.x && p0.y === p1.y) return [];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return [{ c1: p0, c2: p1, p: p1 }];
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2;
  const dy = (p0.y - p1.y) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) {
    const s = Math.sqrt(lam);
    rx *= s;
    ry *= s;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = Math.sqrt(Math.max(0, num / den));
  if (largeArc === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (p0.x + p1.x) / 2;
  const cy = sin * cxp + cos * cyp + (p0.y + p1.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  else if (sweep && dth < 0) dth += 2 * Math.PI;

  const n = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9));
  const delta = dth / n;
  const k = (4 / 3) * Math.tan(delta / 4);
  const pt = (th: number) => ({
    x: cx + rx * Math.cos(th) * cos - ry * Math.sin(th) * sin,
    y: cy + rx * Math.cos(th) * sin + ry * Math.sin(th) * cos,
  });
  const der = (th: number) => ({
    x: -rx * Math.sin(th) * cos - ry * Math.cos(th) * sin,
    y: -rx * Math.sin(th) * sin + ry * Math.cos(th) * cos,
  });
  const res: { c1: Pt; c2: Pt; p: Pt }[] = [];
  let th = th1;
  for (let i = 0; i < n; i++) {
    const a = pt(th);
    const da = der(th);
    const thn = th + delta;
    const b = i === n - 1 ? p1 : pt(thn);
    const db = der(thn);
    res.push({
      c1: { x: a.x + k * da.x, y: a.y + k * da.y },
      c2: { x: b.x - k * db.x, y: b.y - k * db.y },
      p: b,
    });
    th = thn;
  }
  return res;
}

/** Adaptive cubic flattening: append points (excluding p0) to `out`. */
export function flattenCubic(p0: Pt, c1: Pt, c2: Pt, p3: Pt, tol: number, out: Pt[], depth = 0): void {
  // Flatness: max distance of control points from the chord (conservative bound).
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const L = Math.hypot(dx, dy);
  let d1: number;
  let d2: number;
  if (L < 1e-12) {
    d1 = Math.hypot(c1.x - p0.x, c1.y - p0.y);
    d2 = Math.hypot(c2.x - p0.x, c2.y - p0.y);
  } else {
    d1 = Math.abs((c1.x - p0.x) * dy - (c1.y - p0.y) * dx) / L;
    d2 = Math.abs((c2.x - p0.x) * dy - (c2.y - p0.y) * dx) / L;
  }
  // 3/4 factor: the curve lies within 3/4 of the control polygon's offset.
  if (depth >= 18 || 0.75 * Math.max(d1, d2) <= tol) {
    out.push(p3);
    return;
  }
  const m01 = mid(p0, c1);
  const m12 = mid(c1, c2);
  const m23 = mid(c2, p3);
  const a = mid(m01, m12);
  const b = mid(m12, m23);
  const m = mid(a, b);
  flattenCubic(p0, m01, a, m, tol, out, depth + 1);
  flattenCubic(m, b, m23, p3, tol, out, depth + 1);
}

function mid(a: Pt, b: Pt): Pt {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Transform subpaths with `m` and flatten to polylines with tolerance `tol` (output units). */
export function flattenSubpaths(subs: SubPath[], m: Mat, tol: number): Pt[][] {
  const res: Pt[][] = [];
  for (const sp of subs) {
    let prev = apply(m, sp.start);
    const pts: Pt[] = [prev];
    for (const s of sp.segs) {
      if (s.k === "L") {
        const p = apply(m, s.p);
        pts.push(p);
        prev = p;
      } else {
        const p = apply(m, s.p);
        flattenCubic(prev, apply(m, s.c1), apply(m, s.c2), p, tol, pts);
        prev = p;
      }
    }
    if (pts.length >= 2) res.push(pts);
  }
  return res;
}
