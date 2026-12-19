/**
 * Single-line ("engraving") fonts for plotting SVG text: EMS fonts (SIL OFL) and
 * Hershey fonts. Each font is a separate JSON file loaded on demand.
 */
import list from "./data/index.json";

export interface FontData {
  id: string;
  name: string;
  license: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  capHeight: number;
  xHeight: number;
  defaultAdvance: number;
  /** char → [advance, path d in font units, y up, baseline at 0] */
  glyphs: Record<string, [number, string]>;
}

export const FONTS: { id: string; name: string }[] = list;

const loaders = import.meta.glob<FontData>(["./data/*.json", "!./data/index.json"], { import: "default" });
const cache = new Map<string, FontData>();

export function cachedFont(id: string): FontData | undefined {
  return cache.get(id);
}

export async function loadFont(id: string): Promise<FontData> {
  const hit = cache.get(id);
  if (hit) return hit;
  const load = loaders[`./data/${id}.json`];
  if (!load) throw new Error(`Unknown font ${id}`);
  const f = await load();
  cache.set(id, f);
  return f;
}

/** Choose a single-line font that matches an SVG font-family / style. */
export function pickFontId(family: string, italic: boolean, bold: boolean): string {
  const f = family.toLowerCase();
  if (/goth|black ?letter|fraktur|old ?english|unifraktur/.test(f)) return "hershey_goth_english";
  if (/script|cursive|hand|brush|allura|pinyon|great vibes|dancing|pacifico|satisfy|caveat/.test(f))
    return bold ? "hershey_script_med" : "ems_allure";
  if (/mono|courier|code|consol|menlo|typewriter/.test(f)) return "ems_tech";
  if (/serif/.test(f) && !/sans/.test(f)) return italic ? "hershey_serif_med_italic" : bold ? "hershey_serif_bold" : "hershey_serif_med";
  if (/times|georgia|garamond|baskerville|palatino|book|minion|caslon|didot|bodoni/.test(f))
    return italic ? "hershey_serif_med_italic" : bold ? "hershey_serif_bold" : "hershey_serif_med";
  if (italic) return "ems_readability_italic";
  return bold ? "hershey_sans_med" : "ems_readability";
}
