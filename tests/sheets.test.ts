import { describe, expect, it } from "vitest";
import { bboxOf, polylineLength, type Stroke } from "../src/core/geom";
import type { LayoutSettings } from "../src/core/layout";
import { DEFAULT_SHEETS, layoutSheet, posterSize, sheetCount, textStrokes } from "../src/core/sheets";

const L: LayoutSettings = { pageW: 210, pageH: 297, margin: 15, fit: "fit", scale: 1, rotate: 0, offsetX: 0, offsetY: 0, clip: true };
const line: Stroke = { pts: [{ x: 0, y: 50 }, { x: 100, y: 50 }], layer: "", color: "" };
const box: Stroke = { pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }], layer: "", color: "" };

describe("sheets", () => {
  it("counts sheets per mode", () => {
    expect(sheetCount({ ...DEFAULT_SHEETS, mode: "single" })).toBe(1);
    expect(sheetCount({ ...DEFAULT_SHEETS, mode: "edition", copies: 7 })).toBe(7);
    expect(sheetCount({ ...DEFAULT_SHEETS, mode: "tiles", cols: 3, rows: 2 })).toBe(6);
  });

  it("numbers editions inside the paper", () => {
    const S = { ...DEFAULT_SHEETS, mode: "edition" as const, copies: 25, startNumber: 1 };
    const r = layoutSheet([line], 100, 100, L, S, 2);
    expect(r.label).toBe("3/25");
    expect(r.extras.length).toBeGreaterThan(3);
    const b = bboxOf(r.extras);
    expect(b.maxX).toBeLessThanOrEqual(L.pageW - L.margin + 1e-9);
    expect(b.maxY).toBeLessThan(L.pageH);
    expect(b.minY).toBeGreaterThan(L.pageH - L.margin);
  });

  it("splits a poster into tiles that cover the drawing, with overlap", () => {
    const S = { ...DEFAULT_SHEETS, mode: "tiles" as const, cols: 2, rows: 2, overlap: 10, marks: true, number: false };
    const poster = posterSize(L, S);
    expect(poster.w).toBeCloseTo(2 * 180 - 10);
    const tiles = [0, 1, 2, 3].map((i) => layoutSheet([box], 100, 100, L, S, i));
    expect(tiles.map((t) => t.label)).toEqual(["A1", "A2", "B1", "B2"]);
    for (const t of tiles) {
      const b = bboxOf(t.strokes);
      expect(b.minX).toBeGreaterThanOrEqual(L.margin - 1e-6);
      expect(b.maxX).toBeLessThanOrEqual(L.pageW - L.margin + 1e-6);
      expect(b.maxY).toBeLessThanOrEqual(L.pageH - L.margin + 1e-6);
      expect(t.extras).toHaveLength(8); // alignment marks
    }
    // total drawn ≥ poster outline (fit) — overlap regions are drawn twice
    const drawn = tiles.reduce((a, t) => a + t.strokes.reduce((q, s) => q + polylineLength(s.pts), 0), 0);
    const side = Math.min(poster.w, poster.h);
    expect(drawn).toBeGreaterThanOrEqual(4 * side - 1e-6);
    expect(drawn).toBeLessThan(4 * side + 4 * 10 + 1);
  });

  it("has glyphs for every digit and the slash", () => {
    for (const ch of "0123456789/") expect(textStrokes(ch, 0, 0, 6).length).toBeGreaterThan(0);
  });
});
