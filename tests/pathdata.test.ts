import { describe, expect, it } from "vitest";
import { flattenSubpaths, parsePath } from "../src/core/svg/pathdata";
import { IDENTITY, apply, parseTransform } from "../src/core/svg/transform";

describe("path data", () => {
  it("parses absolute and relative lines, H/V and Z", () => {
    const sp = parsePath("M10 10 h5 v5 H10 z m 1 1 l 2 0");
    expect(sp).toHaveLength(2);
    expect(sp[0].closed).toBe(true);
    const ends = sp[0].segs.map((s) => [s.p.x, s.p.y]);
    expect(ends).toEqual([[15, 10], [15, 15], [10, 15], [10, 10]]);
    // after z, relative m is from the subpath start (10,10)
    expect(sp[1].start).toEqual({ x: 11, y: 11 });
  });

  it("handles implicit lineto after M and packed numbers", () => {
    const sp = parsePath("M0,0 10,0 10-10.5.5,1");
    expect(sp[0].segs.map((s) => [s.p.x, s.p.y])).toEqual([[10, 0], [10, -10.5], [0.5, 1]]);
  });

  it("parses packed arc flags", () => {
    const sp = parsePath("M0 0a5 5 0 1010 0");
    const last = sp[0].segs[sp[0].segs.length - 1];
    expect(last.p.x).toBeCloseTo(10);
    expect(last.p.y).toBeCloseTo(0);
  });

  it("flattens a circle (arcs) within tolerance", () => {
    const r = 20;
    const sp = parsePath(`M${r} 0 A${r} ${r} 0 0 1 0 ${r} A${r} ${r} 0 0 1 ${-r} 0 A${r} ${r} 0 0 1 0 ${-r} A${r} ${r} 0 0 1 ${r} 0Z`);
    const [pts] = flattenSubpaths(sp, IDENTITY, 0.01);
    for (const p of pts) expect(Math.abs(Math.hypot(p.x, p.y) - r)).toBeLessThan(0.02);
    // midpoints of chords stay within tolerance too
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i].x + pts[i - 1].x) / 2;
      const my = (pts[i].y + pts[i - 1].y) / 2;
      expect(r - Math.hypot(mx, my)).toBeLessThan(0.02);
    }
  });

  it("smooth cubic S reflects the previous control point", () => {
    const sp = parsePath("M0 0 C0 10 10 10 10 0 S20 -10 20 0");
    const s2 = sp[0].segs[1];
    expect(s2.k).toBe("C");
    if (s2.k === "C") expect(s2.c1).toEqual({ x: 10, y: -10 });
  });

  it("stops at the first error but keeps what came before", () => {
    const sp = parsePath("M0 0 L10 0 L oops");
    expect(sp[0].segs).toHaveLength(1);
  });
});

describe("transforms", () => {
  it("composes left to right", () => {
    const m = parseTransform("translate(10,0) scale(2)");
    expect(apply(m, { x: 1, y: 1 })).toEqual({ x: 12, y: 2 });
  });
  it("rotates about a centre", () => {
    const m = parseTransform("rotate(90 5 5)");
    const p = apply(m, { x: 10, y: 5 });
    expect(p.x).toBeCloseTo(5);
    expect(p.y).toBeCloseTo(10);
  });
});
