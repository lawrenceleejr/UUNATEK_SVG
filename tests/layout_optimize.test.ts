import { describe, expect, it } from "vitest";
import { bboxOf, type Stroke } from "../src/core/geom";
import { clipPolyline, layout, type LayoutSettings } from "../src/core/layout";
import { expandPasses, orderStrokes, travelLength } from "../src/core/optimize";

const L: LayoutSettings = {
  pageW: 200, pageH: 100, margin: 10, fit: "fit", scale: 1, rotate: 0, offsetX: 5, offsetY: 7, clip: true,
};
const S = (pts: [number, number][], layer = "", color = ""): Stroke => ({ pts: pts.map(([x, y]) => ({ x, y })), layer, color });

describe("layout", () => {
  it("fits content inside the margins and centres it", () => {
    const r = layout([S([[0, 0], [10, 10]])], 10, 10, L);
    const b = bboxOf(r.paperStrokes);
    expect(b.minY).toBeCloseTo(10);
    expect(b.maxY).toBeCloseTo(90);
    expect((b.minX + b.maxX) / 2).toBeCloseTo(100);
    // machine coords include the paper offset
    expect(r.strokes[0].pts[0].x).toBeCloseTo(b.minX + 5);
    expect(r.strokes[0].pts[0].y).toBeCloseTo(b.minY + 7);
  });

  it("rotates 90° keeping the page in the positive quadrant", () => {
    const r = layout([S([[0, 0], [30, 0]])], 30, 10, { ...L, fit: "original", rotate: 90, offsetX: 0, offsetY: 0 });
    // (x, y) → (docH − y, x)
    expect(r.paperStrokes[0].pts[0]).toEqual({ x: 10, y: 0 });
    expect(r.paperStrokes[0].pts[1]).toEqual({ x: 10, y: 30 });
  });

  it("clips strokes that leave the paper", () => {
    const parts = clipPolyline([{ x: -5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 15 }, { x: 5, y: 5 }], 0, 0, 10, 10);
    expect(parts).toHaveLength(2);
    expect(parts[0][0]).toEqual({ x: 0, y: 5 });
    expect(parts[0][2]).toEqual({ x: 5, y: 10 });
  });
});

describe("ordering", () => {
  it("visits strokes greedily and reverses when shorter", () => {
    const strokes = [S([[100, 0], [90, 0]]), S([[50, 0], [60, 0]]), S([[20, 0], [10, 0]])];
    const o = orderStrokes(strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none" });
    expect(o.strokes.map((s) => s.pts[0].x)).toEqual([10, 50, 90]);
    expect(travelLength(o.strokes, { x: 0, y: 0 }, false)).toBeCloseTo(10 + 30 + 30);
  });

  it("reduces travel on a random field vs. document order", () => {
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 200;
    const strokes = Array.from({ length: 2000 }, () => {
      const x = rnd();
      const y = rnd();
      return S([[x, y], [x + 1, y + 1]]);
    });
    const home = { x: 0, y: 0 };
    const o = orderStrokes(strokes, home, { reorder: true, allowReverse: true, groupBy: "none" });
    expect(o.strokes).toHaveLength(2000);
    expect(new Set(o.strokes.map((s) => s.pts[0].x + s.pts[1].x)).size).toBe(2000);
    expect(travelLength(o.strokes, home)).toBeLessThan(travelLength(strokes, home) / 5);
  });

  it("keeps groups in the requested order and drops unlisted ones", () => {
    const strokes = [S([[0, 0], [1, 0]], "a"), S([[0, 1], [1, 1]], "b"), S([[0, 2], [1, 2]], "a")];
    const o = orderStrokes(strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "layer", groups: ["b", "a"] });
    expect(o.group).toEqual(["b", "a", "a"]);
    const o2 = orderStrokes(strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "layer", groups: ["a"] });
    expect(o2.strokes).toHaveLength(2);
  });
});

describe("passes", () => {
  it("repeats strokes with alternating direction", () => {
    const o = expandPasses({ strokes: [S([[0, 0], [10, 0]])], group: ["g"] }, 3);
    expect(o.strokes.map((s) => s.pts[0].x)).toEqual([0, 10, 0]);
    expect(o.group).toEqual(["g", "g", "g"]);
  });
});

describe("sweep order", () => {
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 200;
  const field = Array.from({ length: 1500 }, () => {
    const x = rnd();
    const y = rnd();
    return S([[x, y], [x + 2, y + 1]]);
  });
  const home = { x: 0, y: 0 };

  it("left to right: strokes come in band order, and travel stays reasonable", () => {
    const o = orderStrokes(field, home, { reorder: true, allowReverse: true, groupBy: "none", sweep: "ltr", sweepBand: 10 });
    expect(o.strokes).toHaveLength(1500);
    const bands = o.strokes.map((s) => Math.floor(Math.min(...s.pts.map((p) => p.x)) / 10));
    for (let i = 1; i < bands.length; i++) expect(bands[i]).toBeGreaterThanOrEqual(bands[i - 1]);
    const greedyTravel = travelLength(orderStrokes(field, home, { reorder: true, allowReverse: true, groupBy: "none" }).strokes, home);
    const docTravel = travelLength(field, home);
    const sweepTravel = travelLength(o.strokes, home);
    expect(sweepTravel).toBeLessThan(docTravel / 3);
    expect(sweepTravel).toBeLessThan(greedyTravel * 3);
  });

  it("top to bottom and centre-out progress monotonically", () => {
    const ttb = orderStrokes(field, home, { reorder: true, allowReverse: true, groupBy: "none", sweep: "ttb", sweepBand: 10 });
    const yb = ttb.strokes.map((s) => Math.floor(Math.min(...s.pts.map((p) => p.y)) / 10));
    for (let i = 1; i < yb.length; i++) expect(yb[i]).toBeGreaterThanOrEqual(yb[i - 1]);
    const out = orderStrokes(field, home, { reorder: true, allowReverse: true, groupBy: "none", sweep: "out", sweepBand: 10 });
    const d = (s: Stroke) => Math.min(...s.pts.map((p) => Math.hypot(p.x - 101, p.y - 100.5)));
    expect(d(out.strokes[0])).toBeLessThan(d(out.strokes[out.strokes.length - 1]));
  });
});

import { rotateSweep } from "../src/core/layout";
describe("sweep follows the design's rotation", () => {
  it("maps design directions to plotter directions", () => {
    expect(rotateSweep("ltr", 0)).toBe("ltr");
    expect(rotateSweep("ltr", 90)).toBe("ttb");
    expect(rotateSweep("ttb", 90)).toBe("rtl");
    expect(rotateSweep("ltr", 180)).toBe("rtl");
    expect(rotateSweep("ltr", 270)).toBe("btt");
    expect(rotateSweep("ttb", 270)).toBe("ltr");
    expect(rotateSweep("out", 90)).toBe("out");
  });

  it("matches what layout() actually does to the drawing", () => {
    // A design line pointing right (design +x); after layout, its direction on the plotter
    // must equal the rotated sweep direction.
    const vec = { ltr: [1, 0], rtl: [-1, 0], ttb: [0, 1], btt: [0, -1] } as const;
    for (const rot of [0, 90, 180, 270] as const) {
      const r = layout([S([[10, 20], [11, 20]])], 100, 50, { ...L, fit: "original", rotate: rot, offsetX: 0, offsetY: 0, clip: false });
      const [a, b] = r.paperStrokes[0].pts;
      const [ex, ey] = vec[rotateSweep("ltr", rot)];
      expect(b.x - a.x).toBeCloseTo(ex);
      expect(b.y - a.y).toBeCloseTo(ey);
    }
  });
});
