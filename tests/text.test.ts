import { describe, expect, it } from "vitest";
import sans from "../src/core/fonts/data/ems_readability.json";
import script from "../src/core/fonts/data/ems_allure.json";
import { pickFontId, type FontData } from "../src/core/fonts";
import { bboxOf } from "../src/core/geom";
import { parse } from "./helpers";

const fonts: Record<string, FontData> = { ems_readability: sans as unknown as FontData, ems_allure: script as unknown as FontData };
const fontFor = (family: string, italic: boolean, bold: boolean) => {
  const id = pickFontId(family, italic, bold);
  return { id, data: fonts[id] };
};
const wrap = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="100mm" viewBox="0 0 200 100">${body}</svg>`;

describe("SVG text with single-line fonts", () => {
  it("draws text on the baseline at the right size", () => {
    const d = parse(wrap('<text x="10" y="50" font-size="20" font-family="Helvetica">HELLO</text>'), { fontFor });
    expect(d.warnings).toEqual([]);
    expect(d.text.count).toBe(1);
    const b = bboxOf(d.strokes);
    expect(b.minX).toBeGreaterThanOrEqual(10);
    expect(b.minX).toBeLessThan(13);
    expect(b.maxY).toBeCloseTo(50, 0); // capitals sit on the baseline
    const capH = 50 - b.minY;
    expect(capH).toBeGreaterThan(20 * 0.55);
    expect(capH).toBeLessThan(20 * 0.8);
  });

  it("centres with text-anchor=middle", () => {
    const d = parse(wrap('<text x="100" y="50" font-size="10" text-anchor="middle">MIDDLE</text>'), { fontFor });
    const b = bboxOf(d.strokes);
    expect((b.minX + b.maxX) / 2).toBeCloseTo(100, 0);
  });

  it("lays out Inkscape-style tspan lines and inherits styles", () => {
    const d = parse(
      wrap(`<text style="font-size:10px;font-family:sans-serif" x="10" y="20">
        <tspan x="10" y="20">One</tspan><tspan x="10" y="40" style="font-size:5px">Two</tspan></text>`),
      { fontFor },
    );
    const lines = [d.strokes.filter((s) => s.pts[0].y < 30), d.strokes.filter((s) => s.pts[0].y > 30)];
    expect(lines[0].length).toBeGreaterThan(0);
    expect(lines[1].length).toBeGreaterThan(0);
    const h0 = bboxOf(lines[0]);
    const h1 = bboxOf(lines[1]);
    expect(h1.maxY - h1.minY).toBeLessThan((h0.maxY - h0.minY) * 0.7);
  });

  it("follows transforms", () => {
    const d = parse(wrap('<text transform="translate(100,0) rotate(90)" x="0" y="0" font-size="10">I</text>'), { fontFor });
    const b = bboxOf(d.strokes);
    // rotate(90) maps (x, y) → (−y, x): the upright "I" (y from 0 up to −cap) lies flat, right of x = 100
    expect(b.maxX - b.minX).toBeGreaterThan(b.maxY - b.minY);
    expect(b.minX).toBeGreaterThanOrEqual(99.99);
  });

  it("picks a script font for cursive families and reports fonts not yet loaded", () => {
    expect(pickFontId("'Great Vibes', cursive", false, false)).toBe("ems_allure");
    expect(pickFontId("Times New Roman", true, false)).toBe("hershey_serif_med_italic");
    const d = parse(wrap('<text x="0" y="10" font-family="Courier">abc</text>'), { fontFor });
    expect(d.text.missingFonts).toEqual(["ems_tech"]);
    expect(d.strokes).toHaveLength(0);
  });
});
