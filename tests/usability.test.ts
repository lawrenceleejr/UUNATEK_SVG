import { describe, expect, it } from "vitest";
import { secondsLeft } from "../src/core/eta";
import { matchPage } from "../src/core/layout";
import { parse } from "./helpers";

describe("matchPage", () => {
  it("recognises standard paper either way up", () => {
    expect(matchPage(279.4, 215.9)).toEqual({ name: "Letter", landscape: true });
    expect(matchPage(279, 216)).toEqual({ name: "Letter", landscape: true });
    expect(matchPage(210, 297)).toEqual({ name: "A4", landscape: false });
    expect(matchPage(100, 100)).toBeNull();
  });
});

describe("secondsLeft", () => {
  const p = { wall: 0, t: 100, waited: 0, guess: 1 };
  it("starts from the plan", () => expect(secondsLeft(p, 0, 100, 400)).toBeCloseTo(300));
  it("follows the measured pace once under way", () => expect(secondsLeft(p, 120_000, 200, 400)).toBeCloseTo(240));
  it("ignores time spent changing pens", () => expect(secondsLeft({ ...p, waited: 60_000 }, 160_000, 200, 400)).toBeCloseTo(200));
  it("is zero at the end", () => expect(secondsLeft(p, 300_000, 400, 400)).toBe(0));
});

describe("files with nothing to draw", () => {
  const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="50mm" viewBox="0 0 50 50">${body}</svg>`;
  it("says so, and mentions skipped pictures", () => {
    const w = parse(svg('<g><image href="a.png" width="9" height="9"/></g>')).warnings.join(" ");
    expect(w).toMatch(/picture was skipped/);
    expect(w).toMatch(/no lines to draw/);
  });
  it("stays quiet for an ordinary drawing", () => {
    expect(parse(svg('<path d="M0 0L9 9" stroke="#000"/>')).warnings).toEqual([]);
  });
});
