import { describe, expect, it } from "vitest";
import { bboxOf } from "../src/core/geom";
import { parse } from "./helpers";

const wrap = (body: string, attrs = 'width="100mm" height="50mm" viewBox="0 0 100 50"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ${attrs}>${body}</svg>`;

describe("SVG import", () => {
  it("maps viewBox units to millimetres", () => {
    const d = parse(wrap('<line x1="0" y1="0" x2="100" y2="50"/>'));
    expect(d.widthMm).toBeCloseTo(100);
    expect(d.heightMm).toBeCloseTo(50);
    expect(d.strokes[0].pts.at(-1)!.x).toBeCloseTo(100);
    expect(d.strokes[0].pts.at(-1)!.y).toBeCloseTo(50);
  });

  it("treats unitless width as CSS px (96 dpi)", () => {
    const d = parse(wrap('<line x1="0" y1="0" x2="96" y2="0"/>', 'width="96" height="96"'));
    expect(d.widthMm).toBeCloseTo(25.4);
    expect(d.strokes[0].pts[1].x).toBeCloseTo(25.4);
  });

  it("applies nested transforms and use/xlink:href", () => {
    const d = parse(
      wrap(`<defs><rect id="r" width="10" height="10"/></defs>
        <g transform="translate(20,10)"><use xlink:href="#r" x="5" y="0" transform="scale(2)"/></g>`),
    );
    expect(d.strokes).toHaveLength(1);
    const b = bboxOf(d.strokes);
    // use: translate(20,10) · scale(2) · translate(5,0) → x from 30 to 50, y from 10 to 30
    expect(b.minX).toBeCloseTo(30);
    expect(b.maxX).toBeCloseTo(50);
    expect(b.minY).toBeCloseTo(10);
    expect(b.maxY).toBeCloseTo(30);
  });

  it("skips hidden elements, defs and reports text", () => {
    const d = parse(
      wrap(`<rect width="5" height="5" style="display:none"/><g visibility="hidden"><circle r="3" cx="5" cy="5"/></g>
        <text x="0" y="10">hi</text><circle r="3" cx="5" cy="5"/>`),
    );
    expect(d.strokes).toHaveLength(1);
    expect(d.warnings[0]).toMatch(/text/);
  });

  it("collects Inkscape layers and colours (incl. <style> classes)", () => {
    const d = parse(
      wrap(`<style>.red{stroke:#f00}</style>
        <g inkscape:groupmode="layer" inkscape:label="Outline"><path class="red" d="M0 0L10 0"/></g>
        <g inkscape:groupmode="layer" inkscape:label="Fill"><path d="M0 5L10 5" stroke="blue"/></g>`),
    );
    expect(d.layers).toEqual(["Outline", "Fill"]);
    expect(d.strokes.map((s) => [s.layer, s.color])).toEqual([
      ["Outline", "#ff0000"],
      ["Fill", "#0000ff"],
    ]);
  });

  it("handles rounded rects, ellipses, polygons", () => {
    const d = parse(
      wrap(`<rect x="10" y="10" width="20" height="10" rx="3"/><ellipse cx="50" cy="25" rx="10" ry="5"/>
        <polygon points="70,10 90,10 80,30"/>`),
    );
    expect(d.strokes).toHaveLength(3);
    const tri = d.strokes[2].pts;
    expect(tri[0]).toEqual(tri[tri.length - 1]);
  });

  it("honours preserveAspectRatio meet centring", () => {
    // 100×100 viewBox into a 200×100 mm page → scale 1 mm/unit, centred horizontally (+50)
    const d = parse(
      wrap('<line x1="0" y1="0" x2="100" y2="0"/>', 'width="200mm" height="100mm" viewBox="0 0 100 100"'),
    );
    expect(d.strokes[0].pts[0].x).toBeCloseTo(50);
    expect(d.strokes[0].pts[1].x).toBeCloseTo(150);
  });

  it("rejects non-SVG input", () => {
    expect(() => parse("<html><body/></html>")).toThrow();
  });
});
