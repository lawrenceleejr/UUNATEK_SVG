/** 2-D affine matrices in SVG order [a, b, c, d, e, f]. */
import type { Pt } from "../geom";

export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/** m1 · m2 — apply m2 first, then m1. */
export function mul(m1: Mat, m2: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function apply(m: Mat, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

export function translate(tx: number, ty: number): Mat {
  return [1, 0, 0, 1, tx, ty];
}

export function scale(sx: number, sy: number = sx): Mat {
  return [sx, 0, 0, sy, 0, 0];
}

export function rotate(deg: number, cx = 0, cy = 0): Mat {
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const R: Mat = [cos, sin, -sin, cos, 0, 0];
  if (cx === 0 && cy === 0) return R;
  return mul(translate(cx, cy), mul(R, translate(-cx, -cy)));
}

/** Approximate uniform scale factor of a matrix (for tolerance conversion). */
export function meanScale(m: Mat): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
}

/** Parse an SVG transform attribute. */
export function parseTransform(src: string | null | undefined): Mat {
  let m: Mat = IDENTITY;
  if (!src) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(src))) {
    const args = (match[2].match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || []).map(Number);
    let t: Mat = IDENTITY;
    switch (match[1]) {
      case "matrix":
        if (args.length === 6) t = args as Mat;
        break;
      case "translate":
        t = translate(args[0] || 0, args[1] || 0);
        break;
      case "scale":
        t = scale(args[0] ?? 1, args[1] ?? args[0] ?? 1);
        break;
      case "rotate":
        t = rotate(args[0] || 0, args[1] || 0, args[2] || 0);
        break;
      case "skewX":
        t = [1, 0, Math.tan(((args[0] || 0) * Math.PI) / 180), 1, 0, 0];
        break;
      case "skewY":
        t = [1, Math.tan(((args[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
        break;
    }
    m = mul(m, t);
  }
  return m;
}
