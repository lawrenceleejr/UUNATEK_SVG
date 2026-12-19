// Convert the single-line SVG fonts shipped with `hersheytext` into compact JSON
// (one file per font, lazy-loaded by the app). Run: node scripts/build-fonts.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SRC = "node_modules/hersheytext/svg_fonts";
const OUT = "src/core/fonts/data";
const index = JSON.parse(readFileSync(join(SRC, "index.json"), "utf8"));

const attr = (tag, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
};
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
// Round coordinates to 0.1 units to keep files small.
const slim = (d) => d.replace(/-?\d+\.\d+/g, (n) => String(Math.round(+n * 10) / 10)).replace(/\s+/g, " ").trim();

const list = [];
for (const [id, { file, name }] of Object.entries(index)) {
  const svg = readFileSync(join(SRC, file), "utf8");
  const fontTag = /<font\b[^>]*>/s.exec(svg)[0];
  const face = /<font-face\b[^>]*>/s.exec(svg)[0];
  const license = /License:\s*([^\n]+)/.exec(svg)?.[1]?.trim() ?? "Hershey Fonts licence (see LICENSE-fonts.md)";
  const glyphs = {};
  for (const g of svg.matchAll(/<glyph\b[^>]*>/gs)) {
    const tag = g[0];
    const u = attr(tag, "unicode");
    if (u == null) continue;
    const ch = decode(u);
    if ([...ch].length !== 1) continue;
    glyphs[ch] = [Number(attr(tag, "horiz-adv-x") ?? attr(fontTag, "horiz-adv-x")), slim(attr(tag, "d") ?? "")];
  }
  const data = {
    id,
    name,
    license,
    unitsPerEm: Number(attr(face, "units-per-em") ?? 1000),
    ascent: Number(attr(face, "ascent") ?? 800),
    descent: Number(attr(face, "descent") ?? -200),
    capHeight: Number(attr(face, "cap-height") ?? 500),
    xHeight: Number(attr(face, "x-height") ?? 300),
    defaultAdvance: Number(attr(fontTag, "horiz-adv-x") ?? 378),
    glyphs,
  };
  writeFileSync(join(OUT, `${id}.json`), JSON.stringify(data));
  list.push({ id, name, glyphs: Object.keys(glyphs).length });
}
writeFileSync(join(OUT, "index.json"), JSON.stringify(list.map(({ id, name }) => ({ id, name })), null, 1));
console.log(list.map((f) => `${f.id} (${f.glyphs} glyphs)`).join("\n"));
