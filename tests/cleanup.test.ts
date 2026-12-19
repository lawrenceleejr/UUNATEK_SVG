import { describe, expect, it } from "vitest";
import { dedupe, occlude } from "../src/core/cleanup";
import { polylineLength, type Stroke } from "../src/core/geom";
import { parse } from "./helpers";

const S = (pts: [number, number][], shape?: number): Stroke => ({ pts: pts.map(([x, y]) => ({ x, y })), layer: "", color: "", shape });
const total = (ss: Stroke[]) => ss.reduce((a, s) => a + polylineLength(s.pts), 0);

describe("dedupe", () => {
  it("drops an exact duplicate, including reversed", () => {
    const r = dedupe([S([[0, 0], [10, 0]]), S([[10, 0], [0, 0]]), S([[0, 0], [10, 0]])]);
    expect(total(r.strokes)).toBeCloseTo(10);
    expect(r.stats.removedMm).toBeCloseTo(20);
  });

  it("keeps only the new part of a partial overlap", () => {
    const r = dedupe([S([[0, 0], [10, 0]]), S([[5, 0.01], [15, 0.01]])]);
    expect(r.strokes).toHaveLength(2);
    expect(r.strokes[1].pts[0].x).toBeCloseTo(10);
    expect(r.strokes[1].pts[1].x).toBeCloseTo(15);
  });

  it("does not touch crossing or merely nearby lines", () => {
    const r = dedupe([S([[0, 0], [10, 0]]), S([[5, -5], [5, 5]]), S([[0, 1], [10, 1]])]);
    expect(total(r.strokes)).toBeCloseTo(30);
  });

  it("removes the shared edge of two adjacent squares", () => {
    const a = S([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]);
    const b = S([[10, 0], [20, 0], [20, 10], [10, 10], [10, 0]]);
    const r = dedupe([a, b]);
    expect(total(r.strokes)).toBeCloseTo(70);
  });

  it("dedupes a circle drawn twice from the SVG", () => {
    const d = parse(
      `<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="50mm" viewBox="0 0 50 50"><circle cx="25" cy="25" r="10"/><circle cx="25" cy="25" r="10"/></svg>`,
    );
    const before = total(d.strokes);
    const r = dedupe(d.strokes);
    expect(total(r.strokes)).toBeCloseTo(before / 2, 0);
  });

  it("leaves small, finely curved lines alone (small text)", () => {
    // A 2 mm circle in 0.2 mm segments: every segment is shorter than the sliver limit.
    const ring = S(Array.from({ length: 33 }, (_, i): [number, number] => [Math.cos((i / 32) * 2 * Math.PI), Math.sin((i / 32) * 2 * Math.PI)]));
    const r = dedupe([ring, S([[3, 0], [3.1, 0.05], [3.2, 0]])]);
    expect(total(r.strokes)).toBeCloseTo(total([ring]) + 0.2236, 3);
    expect(r.stats.removedMm).toBeCloseTo(0, 6);
  });

  it("removes a retrace that runs across many short segments", () => {
    const arc = S(Array.from({ length: 41 }, (_, i): [number, number] => [5 * Math.cos(i / 40), 5 * Math.sin(i / 40)]));
    const back = { ...arc, pts: arc.pts.slice().reverse() };
    const r = dedupe([arc, back]);
    expect(total(r.strokes)).toBeCloseTo(total([arc]), 3);
  });
});

describe("occlude", () => {
  it("hides the part of a lower outline under a higher filled square", () => {
    const d = parse(
      `<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="50mm" viewBox="0 0 50 50">
        <rect x="0" y="0" width="10" height="10"/>
        <rect x="5" y="5" width="10" height="10" fill="white"/>
      </svg>`,
    );
    expect(d.fills).toHaveLength(2);
    const r = occlude(d.strokes, d.fills);
    // lower square loses 5 + 5 mm inside the upper one; upper square intact (40)
    expect(total(r.strokes)).toBeCloseTo(40 + 30);
    expect(r.stats.removedMm).toBeCloseTo(10);
  });

  it("respects fill='none' and even-odd holes", () => {
    const d = parse(
      `<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="50mm" viewBox="0 0 50 50">
        <path d="M0 5 L40 5"/>
        <rect x="10" y="0" width="5" height="10" fill="none"/>
        <path fill-rule="evenodd" d="M20 0 H40 V10 H20 Z M25 2 H35 V8 H25 Z"/>
      </svg>`,
    );
    const r = occlude(d.strokes, d.fills);
    const line = r.strokes.filter((s) => s.shape === 0);
    // the horizontal line survives 0–20 and 25–35 (through the hole), hidden 20–25 and 35–40
    expect(total(line)).toBeCloseTo(30);
    expect(line).toHaveLength(2);
  });

  it("keeps a shape's own outline", () => {
    const r = occlude([S([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], 0)], [
      { shape: 0, rings: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]], rule: "nonzero" },
    ]);
    expect(total(r.strokes)).toBeCloseTo(40);
  });
});

import { snapColors } from "../src/core/cleanup";
describe("snapColors", () => {
  it("merges near-identical colours but keeps distinct pens", () => {
    const mk = (color: string): Stroke => ({ pts: [{ x: 0, y: 0 }, { x: 1, y: 0 }], layer: "", color });
    const r = snapColors([mk("#000000"), mk("#111111"), mk("#1f4fbf"), mk("#cc0000"), mk("#d00000")]);
    expect(r.colors).toEqual(["#000000", "#1f4fbf", "#cc0000"]);
  });
});
