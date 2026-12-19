import { describe, expect, it } from "vitest";
import sans from "../src/core/fonts/data/ems_readability.json";
import script from "../src/core/fonts/data/ems_allure.json";
import { pickFontId, type FontData } from "../src/core/fonts";
import { orderStrokes } from "../src/core/optimize";
import { findReading } from "../src/core/reading";
import { readingFrame, layout, type LayoutSettings } from "../src/core/layout";
import type { Stroke } from "../src/core/geom";
import { parse } from "./helpers";

const fonts: Record<string, FontData> = { ems_readability: sans as unknown as FontData, ems_allure: script as unknown as FontData };
const fontFor = (family: string, italic: boolean, bold: boolean) => {
  const id = pickFontId(family, italic, bold);
  return { id, data: fonts[id] };
};

/**
 * A certificate: a double border, a seal, a script title, centred body lines with tight
 * leading, and a signature row with two items and rules. Every text line is its own
 * <text> element, listed here in reading order, so `shape` tells which line a stroke is on.
 */
const LINES: [number, number, number, string, string][] = [
  // x, y, size, family, text
  [148, 52, 16, "Brush Script, cursive", "Certificate of Achievement"],
  [148, 72, 6, "sans-serif", "This certifies that"],
  [148, 90, 11, "sans-serif", "Ada Lovelace"],
  [148, 104, 5, "sans-serif", "has completed the course in analytical engines with"],
  [148, 110.5, 5, "sans-serif", "distinction, and is hereby awarded all the honours,"],
  [148, 117, 5, "sans-serif", "rights and privileges belonging to that degree."],
];
const SIG = [
  [60, 165, "December 19, 2026"],
  [200, 165, "Charles Babbage"],
] as const;

function certificate(): string {
  let body = `<rect x="8" y="8" width="281" height="194" fill="none" stroke="#000"/>
    <rect x="12" y="12" width="273" height="186" fill="none" stroke="#000"/>
    <circle cx="148" cy="142" r="14" fill="none" stroke="#000"/>
    <circle cx="148" cy="142" r="11" fill="none" stroke="#000"/>`;
  for (const [x, y, size, fam, t] of LINES)
    body += `<text x="${x}" y="${y}" font-size="${size}" font-family="${fam}" text-anchor="middle">${t}</text>`;
  for (const [x, y, t] of SIG) {
    body += `<line x1="${x - 35}" y1="${y - 7}" x2="${x + 35}" y2="${y - 7}" stroke="#000"/>`;
    body += `<text x="${x}" y="${y}" font-size="5" font-family="sans-serif" text-anchor="middle">${t}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">${body}</svg>`;
}

// shape ids: 0,1 borders; 2,3 seal; then the text lines; then rule, text, rule, text.
const lineRank = (shape: number): number | null => {
  if (shape >= 4 && shape < 4 + LINES.length) return shape - 4;
  const k = shape - 4 - LINES.length;
  if (k === 1) return LINES.length; // date
  if (k === 3) return LINES.length + 1; // signature
  return null;
};

/** Each line is written in one go, lines in reading order, and along each line forwards. */
function checkReading(strokes: Stroke[], along: (s: Stroke) => number, size: (rank: number) => number) {
  const seq = strokes.map((s) => lineRank(s.shape!)).filter((r): r is number => r !== null);
  const runs: number[] = [];
  for (const r of seq) if (runs[runs.length - 1] !== r) runs.push(r);
  expect(runs).toEqual([...Array(LINES.length + 2).keys()]);
  let prev: { rank: number; u: number } | null = null;
  let back = 0;
  for (const s of strokes) {
    const rank = lineRank(s.shape!);
    if (rank === null) continue;
    const u = along(s);
    // Within a letter the pen may step back a little; never by more than a letter.
    // An i's dot after its joined-up word is fine: that is how handwriting goes.
    const xs = s.pts.map((p) => p.x), ys = s.pts.map((p) => p.y);
    const dot = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 0.1 * size(rank);
    if (prev && prev.rank === rank && u < prev.u - 0.9 * size(rank) && !dot) back++;
    prev = { rank, u };
  }
  expect(back).toBe(0);
}

const fontSize = (rank: number) => (rank < LINES.length ? LINES[rank][2] : 5);

describe("reading order finds lines of text", () => {
  const d = parse(certificate(), { fontFor });

  it("finds every line, and keeps the artwork whole", () => {
    const r = findReading(d.strokes);
    // Six lines, the signature rules, and the row holding the date and the signature.
    expect(r.lines).toBe(LINES.length + 2);
    // The borders and the seal each come out as one unit.
    const art = r.units.filter((u) => u.kind === "art");
    expect(art.length).toBeGreaterThanOrEqual(3);
  });

  it("writes the certificate line by line, left to right", () => {
    const o = orderStrokes(d.strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none", sweep: "text" });
    expect(o.strokes).toHaveLength(d.strokes.length);
    checkReading(o.strokes, (s) => Math.min(...s.pts.map((p) => p.x)), fontSize);
  });

  it("reads the design's way when it is rotated on the paper", () => {
    const L: LayoutSettings = { pageW: 210, pageH: 297, margin: 0, fit: "original", scale: 1, rotate: 90, offsetX: 0, offsetY: 0, clip: false };
    const placed = layout(d.strokes, d.widthMm, d.heightMm, L).strokes;
    const frame = readingFrame(90);
    const o = orderStrokes(placed, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none", sweep: "text", frame });
    const u = (s: Stroke) => Math.min(...s.pts.map((p) => p.x * frame.u[0] + p.y * frame.u[1]));
    checkReading(o.strokes, u, fontSize);
  });
});

describe("reading order on a busy certificate", () => {
  // The same certificate, plus what made a real one fail: a border of small ovals all the
  // way round, two clouds of tiny dots beside the name (which once dragged the size
  // estimate down so far that letters counted as artwork), and a letter-spaced line with a
  // two-letter word.
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const base = certificate().replace("</svg>", "");
  let extra = "";
  const groups: Record<string, number[]> = { left: [], right: [], dotsL: [], dotsR: [] };
  let shape = 4 + LINES.length + 2 * SIG.length; // shapes in the base certificate
  for (let y = 22; y < 190; y += 13) {
    extra += `<ellipse cx="4" cy="${y}" rx="2" ry="4.5" fill="none" stroke="#000"/>`;
    groups.left.push(shape++);
    extra += `<ellipse cx="293" cy="${y}" rx="2" ry="4.5" fill="none" stroke="#000"/>`;
    groups.right.push(shape++);
  }
  for (const [x0, key] of [[22, "dotsL"], [255, "dotsR"]] as const)
    for (let i = 0; i < 300; i++) {
      extra += `<circle cx="${(x0 + rnd() * 18).toFixed(2)}" cy="${(76 + rnd() * 18).toFixed(2)}" r="0.06" fill="none" stroke="#000"/>`;
      groups[key].push(shape++);
    }
  extra += `<text x="148" y="30" font-size="3" font-family="sans-serif" text-anchor="middle" letter-spacing="1.2">THE US MUON COLLIDER</text>`;
  const tracked = shape;
  const d = parse(base + extra + "</svg>", { fontFor });

  it("draws each dot cloud and each side of the border in one go", () => {
    const o = orderStrokes(d.strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none", sweep: "text" });
    for (const [name, ids] of Object.entries(groups)) {
      const set = new Set(ids);
      const at = o.strokes.map((s, i) => (set.has(s.shape!) ? i : -1)).filter((i) => i >= 0);
      expect(at.length, name).toBe(ids.length);
      expect(at[at.length - 1] - at[0] + 1, `${name} drawn without interruption`).toBe(ids.length);
    }
  });

  it("draws pictures beside a line in their place: left cloud, name, right cloud", () => {
    const o = orderStrokes(d.strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none", sweep: "text" });
    const where = (pred: (s: Stroke) => boolean) => o.strokes.map((s, i) => (pred(s) ? i : -1)).filter((i) => i >= 0);
    const name = where((s) => lineRank(s.shape!) === 2);
    const left = where((s) => groups.dotsL.includes(s.shape!));
    const right = where((s) => groups.dotsR.includes(s.shape!));
    expect(left[left.length - 1]).toBeLessThan(name[0]);
    expect(right[0]).toBeGreaterThan(name[name.length - 1]);
  });

  it("still writes every line in order, the letter-spaced one first", () => {
    const o = orderStrokes(d.strokes, { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none", sweep: "text" });
    const top = o.strokes.filter((s) => s.shape === tracked);
    expect(top.length).toBeGreaterThan(10);
    // The top line, left to right, before anything of the main lines.
    const firstMain = o.strokes.findIndex((s) => lineRank(s.shape!) !== null);
    expect(o.strokes.indexOf(top[top.length - 1])).toBeLessThan(firstMain);
    const xs = top.map((s) => Math.min(...s.pts.map((p) => p.x)));
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1] - 3);
    checkReading(o.strokes, (s) => Math.min(...s.pts.map((p) => p.x)), fontSize);
  });
});
