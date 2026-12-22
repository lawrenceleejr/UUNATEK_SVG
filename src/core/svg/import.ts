/**
 * SVG → strokes in millimetres.
 *
 * Works on any DOM-like tree (browser DOMParser, or linkedom in tests). It handles
 * transforms, units/viewBox, <use>, presentation attributes, inline styles, simple
 * <style> rules (type/class/id selectors), hidden elements and Inkscape layers.
 * Text is not converted (convert it to paths first). We report that as a warning.
 */
import type { Fill, Pt, Stroke } from "../geom";
import type { FontData } from "../fonts";
import { flattenSubpaths, parsePath, type SubPath } from "./pathdata";
import { IDENTITY, mul, parseTransform, scale, translate, type Mat } from "./transform";

export interface Drawing {
  strokes: Stroke[];
  /** Document page size in mm. */
  widthMm: number;
  heightMm: number;
  layers: string[];
  colors: string[];
  warnings: string[];
  /** Filled regions in paint order (only elements whose fill isn't "none"). */
  fills: Fill[];
  /** Text elements found, and single-line fonts that still need loading to draw them. */
  text: { count: number; missingFonts: string[] };
}

export interface ImportOptions {
  /** Flattening tolerance in mm. */
  tolerance?: number;
  /** DOMParser constructor (defaults to the global one). */
  DOMParser?: { new (): { parseFromString(s: string, type: string): any } };
  /**
   * Single-line font for SVG text. Return the font id to use and its data if loaded.
   * Without this, text is skipped with a warning.
   */
  fontFor?: (family: string, italic: boolean, bold: boolean) => { id: string; data: FontData | undefined };
}

const PX_PER_MM = 96 / 25.4;

// Minimal element surface we rely on (satisfied by browser DOM and linkedom).
interface El {
  localName?: string;
  tagName: string;
  children: ArrayLike<El>;
  childNodes?: ArrayLike<{ nodeType: number; textContent: string | null }>;
  textContent?: string | null;
  getAttribute(name: string): string | null;
}

const SKIP = new Set([
  "defs", "clippath", "mask", "symbol", "marker", "pattern", "lineargradient", "radialgradient",
  "filter", "metadata", "title", "desc", "style", "script", "foreignobject", "namedview", "image",
]);

interface Style {
  display?: string;
  visibility?: string;
  stroke?: string;
  fill?: string;
  "fill-rule"?: string;
  "font-size"?: string;
  "font-family"?: string;
  "font-style"?: string;
  "font-weight"?: string;
  "text-anchor"?: string;
  "letter-spacing"?: string;
  font?: string;
}

const STYLE_PROPS = [
  "display", "visibility", "stroke", "fill", "fill-rule",
  "font-size", "font-family", "font-style", "font-weight", "text-anchor", "letter-spacing", "font",
] as const;

type Rule = { sel: string; decl: Style };

/** Snapshot of an element's children (live collections can be O(n) per index access). */
function kids(el: El): El[] {
  return Array.from(el.children);
}

function nameOf(el: El): string {
  const n = (el.localName || el.tagName || "").toLowerCase();
  const i = n.indexOf(":");
  return i >= 0 ? n.slice(i + 1) : n;
}

export function parseLength(v: string | null | undefined, ref = 0): number | null {
  if (v == null) return null;
  const m = /^\s*([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)\s*([a-z%]*)\s*$/i.exec(v);
  if (!m) return null;
  const n = parseFloat(m[1]);
  switch (m[2].toLowerCase()) {
    case "":
    case "px":
      return n;
    case "mm":
      return n * PX_PER_MM;
    case "cm":
      return n * PX_PER_MM * 10;
    case "in":
      return n * 96;
    case "pt":
      return (n * 96) / 72;
    case "pc":
      return n * 16;
    case "q":
      return (n * PX_PER_MM) / 4;
    case "%":
      return (n / 100) * ref;
    default:
      return n;
  }
}

function parseDecls(s: string): Style {
  const st: Style = {};
  for (const part of s.split(";")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    const v = part.slice(i + 1).replace(/!important/i, "").trim();
    if ((STYLE_PROPS as readonly string[]).includes(k)) st[k as (typeof STYLE_PROPS)[number]] = v;
  }
  return st;
}

function parseCss(css: string): Rule[] {
  const rules: Rule[] = [];
  css = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const decl = parseDecls(m[2]);
    for (const sel of m[1].split(",")) rules.push({ sel: sel.trim(), decl });
  }
  return rules;
}

function matches(el: El, sel: string): boolean {
  // Simple selectors only: tag, .class, #id, tag.class
  const m = /^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$/.exec(sel);
  if (!m) return false;
  if (m[1] && m[1].toLowerCase() !== nameOf(el)) return false;
  const classes = (el.getAttribute("class") || "").split(/\s+/);
  for (const part of m[2].match(/[.#][\w-]+/g) || []) {
    if (part[0] === "." && !classes.includes(part.slice(1))) return false;
    if (part[0] === "#" && el.getAttribute("id") !== part.slice(1)) return false;
  }
  return true;
}

const NAMED: Record<string, string> = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff",
  yellow: "#ffff00", cyan: "#00ffff", magenta: "#ff00ff", gray: "#808080", grey: "#808080",
  orange: "#ffa500", purple: "#800080", brown: "#a52a2a", pink: "#ffc0cb", navy: "#000080",
  teal: "#008080", maroon: "#800000", olive: "#808000", lime: "#00ff00", silver: "#c0c0c0",
};

export function normColor(v: string | undefined): string {
  if (!v) return "";
  v = v.trim().toLowerCase();
  if (v === "none" || v === "transparent" || v.startsWith("url(")) return "";
  if (NAMED[v]) return NAMED[v];
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return "#" + [...m[1]].map((c) => c + c).join("");
  m = /^#([0-9a-f]{6})/.exec(v);
  if (m) return "#" + m[1];
  m = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)/.exec(v);
  if (m) {
    const c = [m[1], m[2], m[3]].map((x) =>
      Math.max(0, Math.min(255, Math.round(x.endsWith("%") ? parseFloat(x) * 2.55 : parseFloat(x)))),
    );
    return "#" + c.map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  return v;
}

/** First number of a list attribute (x="10 20 30" → 10). */
function firstNum(v: string | null, ref: number): number | null {
  if (v == null) return null;
  const t = v.trim().split(/[\s,]+/)[0];
  return t ? parseLength(t, ref) : null;
}

function num(el: El, a: string, ref = 0): number {
  return parseLength(el.getAttribute(a), ref) ?? 0;
}

function shapeToSubpaths(el: El, tag: string, vw: number, vh: number): SubPath[] {
  const diag = Math.hypot(vw, vh) / Math.SQRT2;
  switch (tag) {
    case "path":
      return parsePath(el.getAttribute("d") || "");
    case "line":
      return [{
        start: { x: num(el, "x1", vw), y: num(el, "y1", vh) },
        segs: [{ k: "L", p: { x: num(el, "x2", vw), y: num(el, "y2", vh) } }],
        closed: false,
      }];
    case "polyline":
    case "polygon": {
      const n = (el.getAttribute("points") || "").match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || [];
      const pts: Pt[] = [];
      for (let i = 0; i + 1 < n.length; i += 2) pts.push({ x: +n[i], y: +n[i + 1] });
      if (pts.length < 2) return [];
      if (tag === "polygon") pts.push(pts[0]);
      return [{ start: pts[0], segs: pts.slice(1).map((p) => ({ k: "L" as const, p })), closed: tag === "polygon" }];
    }
    case "rect": {
      const x = num(el, "x", vw);
      const y = num(el, "y", vh);
      const w = num(el, "width", vw);
      const h = num(el, "height", vh);
      if (w <= 0 || h <= 0) return [];
      let rx = parseLength(el.getAttribute("rx"), vw);
      let ry = parseLength(el.getAttribute("ry"), vh);
      if (rx == null && ry != null) rx = ry;
      if (ry == null && rx != null) ry = rx;
      rx = Math.min(Math.max(rx ?? 0, 0), w / 2);
      ry = Math.min(Math.max(ry ?? 0, 0), h / 2);
      if (rx === 0 || ry === 0)
        return parsePath(`M${x},${y}H${x + w}V${y + h}H${x}Z`);
      return parsePath(
        `M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}` +
          `A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}` +
          `V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z`,
      );
    }
    case "circle":
    case "ellipse": {
      const cx = num(el, "cx", vw);
      const cy = num(el, "cy", vh);
      const rx = tag === "circle" ? num(el, "r", diag) : num(el, "rx", vw);
      const ry = tag === "circle" ? rx : num(el, "ry", vh);
      if (rx <= 0 || ry <= 0) return [];
      return parsePath(
        `M${cx + rx},${cy}A${rx},${ry} 0 0 1 ${cx},${cy + ry}A${rx},${ry} 0 0 1 ${cx - rx},${cy}` +
          `A${rx},${ry} 0 0 1 ${cx},${cy - ry}A${rx},${ry} 0 0 1 ${cx + rx},${cy}Z`,
      );
    }
  }
  return [];
}

/** Matrix mapping a viewBox into a viewport of size w×h honouring preserveAspectRatio. */
export function viewBoxMatrix(vb: number[], w: number, h: number, par: string | null): Mat {
  const [minX, minY, vw, vh] = vb;
  if (!(vw > 0 && vh > 0)) return IDENTITY;
  const p = (par || "xMidYMid meet").trim().split(/\s+/);
  const align = p[0] === "defer" ? p[1] || "xMidYMid" : p[0];
  const mode = (p[0] === "defer" ? p[2] : p[1]) || "meet";
  let sx = w / vw;
  let sy = h / vh;
  let tx = 0;
  let ty = 0;
  if (align !== "none") {
    const s = mode === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = sy = s;
    const ax = align.slice(1, 4); // Min/Mid/Max
    const ay = align.slice(5, 8);
    if (ax === "Mid") tx = (w - vw * s) / 2;
    else if (ax === "Max") tx = w - vw * s;
    if (ay === "Mid") ty = (h - vh * s) / 2;
    else if (ay === "Max") ty = h - vh * s;
  }
  return mul(translate(tx, ty), mul(scale(sx, sy), translate(-minX, -minY)));
}

function parseViewBox(v: string | null): number[] | null {
  if (!v) return null;
  const n = v.trim().split(/[\s,]+/).map(Number);
  return n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? n : null;
}

export function importSvg(text: string, opts: ImportOptions = {}): Drawing {
  const tol = opts.tolerance ?? 0.02;
  const Parser = opts.DOMParser ?? (globalThis as any).DOMParser;
  if (!Parser) throw new Error("No DOMParser available");
  const doc = new Parser().parseFromString(text, "image/svg+xml");
  const root: El | null = doc.documentElement;
  if (!root || nameOf(root) !== "svg") {
    const err = doc.getElementsByTagName?.("parsererror")?.[0];
    throw new Error(err ? "This file is not valid SVG/XML." : "No <svg> root element found.");
  }

  const warnings: string[] = [];
  const counts: Record<string, number> = {};
  const ids = new Map<string, El>();
  const rules: Rule[] = [];
  (function index(el: El) {
    const id = el.getAttribute("id");
    if (id) ids.set(id, el);
    if (nameOf(el) === "style") rules.push(...parseCss((el as any).textContent || ""));
    for (const c of kids(el)) index(c);
  })(root);

  // Page size
  const vb = parseViewBox(root.getAttribute("viewBox"));
  const wAttr = root.getAttribute("width");
  const hAttr = root.getAttribute("height");
  let wPx = wAttr && !wAttr.trim().endsWith("%") ? parseLength(wAttr) : null;
  let hPx = hAttr && !hAttr.trim().endsWith("%") ? parseLength(hAttr) : null;
  if (wPx == null && hPx == null) {
    wPx = vb ? vb[2] : 300 * PX_PER_MM;
    hPx = vb ? vb[3] : 300 * PX_PER_MM;
  } else if (wPx == null) wPx = vb ? (hPx! * vb[2]) / vb[3] : hPx!;
  else if (hPx == null) hPx = vb ? (wPx * vb[3]) / vb[2] : wPx;
  const widthMm = wPx! / PX_PER_MM;
  const heightMm = hPx! / PX_PER_MM;
  const rootMat = mul(
    scale(1 / PX_PER_MM),
    vb ? viewBoxMatrix(vb, wPx!, hPx!, root.getAttribute("preserveAspectRatio")) : IDENTITY,
  );
  const vw = vb ? vb[2] : wPx!;
  const vh = vb ? vb[3] : hPx!;

  const strokes: Stroke[] = [];
  const fills: Fill[] = [];
  let shapeIndex = 0;
  const layers: string[] = [];
  const colorSet = new Set<string>();

  const styleOf = (el: El): Style => {
    const st: Style = {};
    for (const k of STYLE_PROPS) {
      const a = el.getAttribute(k);
      if (a != null) st[k] = a.trim();
    }
    for (const r of rules) if (matches(el, r.sel)) Object.assign(st, r.decl);
    const inline = el.getAttribute("style");
    if (inline) Object.assign(st, parseDecls(inline));
    return st;
  };

  const missingFonts = new Set<string>();
  let textSkipped = 0;

  /** Lay out a <text> element (with <tspan>s) as single-line glyph polylines, in mm. */
  const layoutText = (el: El, st: Style, full: Mat): Pt[][] => {
    if (!opts.fontFor) {
      textSkipped++;
      return [];
    }
    interface Run { text: string; st: Style }
    interface Chunk { x: number; y: number; runs: Run[] }
    const chunks: Chunk[] = [];
    let cx = firstNum(el.getAttribute("x"), vw) ?? 0;
    let cy = firstNum(el.getAttribute("y"), vh) ?? 0;
    let cur: Chunk = { x: cx, y: cy, runs: [] };
    chunks.push(cur);
    const visit = (node: El, nst: Style) => {
      const nodes = node.childNodes ? Array.from(node.childNodes) : [];
      for (const n of nodes) {
        if (n.nodeType === 3) {
          const t = (n.textContent ?? "").replace(/\s+/g, " ");
          if (t) cur.runs.push({ text: t, st: nst });
        } else if (n.nodeType === 1) {
          const c = n as unknown as El;
          if (nameOf(c) !== "tspan" && nameOf(c) !== "a") continue;
          const own = styleOf(c);
          if (own.display === "none") continue;
          const cst = { ...nst, ...own };
          const ax = firstNum(c.getAttribute("x"), vw);
          const ay = firstNum(c.getAttribute("y"), vh);
          const dx = firstNum(c.getAttribute("dx"), vw) ?? 0;
          const dy = firstNum(c.getAttribute("dy"), vh) ?? 0;
          if (ax != null || ay != null || dx || dy) {
            // New text chunk: absolutely positioned (e.g. Inkscape lines) or shifted from
            // where the previous text ended.
            cx = ax ?? cur.x + chunkWidth(cur);
            cy = ay ?? cur.y;
            cur = { x: cx + dx, y: cy + dy, runs: [] };
            chunks.push(cur);
          }
          visit(c, cst);
        }
      }
    };
    const fontOf = (s: Style) => {
      const fam = s["font-family"] ?? /(?:^|\s)([^\s]+(?:\s*,\s*[^\s]+)*)$/.exec(s.font ?? "")?.[1] ?? "sans-serif";
      const italic = /italic|oblique/i.test(s["font-style"] ?? s.font ?? "");
      const wt = s["font-weight"] ?? "";
      const bold = /bold|[6-9]00/i.test(wt);
      const r = opts.fontFor!(fam, italic, bold);
      if (!r.data) missingFonts.add(r.id);
      return r.data;
    };
    const sizeOf = (s: Style) => {
      let v = s["font-size"];
      if (!v && s.font) v = /([\d.]+(?:px|pt|mm|em|%)?)/.exec(s.font)?.[1];
      if (!v) return 16;
      if (/em$/.test(v)) return parseFloat(v) * 16;
      return parseLength(v, 16) ?? 16;
    };
    const runWidth = (r: Run) => {
      const f = fontOf(r.st);
      if (!f) return 0;
      const k = sizeOf(r.st) / f.unitsPerEm;
      const ls = parseLength(r.st["letter-spacing"] ?? "0") ?? 0;
      let w = 0;
      for (const ch of r.text) w += (f.glyphs[ch]?.[0] ?? f.defaultAdvance) * k + ls;
      return w;
    };
    function chunkWidth(c: Chunk) {
      return c.runs.reduce((a, r) => a + runWidth(r), 0);
    }
    visit(el, st);
    // Trim chunk-leading/trailing spaces (xml:space="default").
    for (const c of chunks) {
      const rs = c.runs.filter((r) => r.text !== "");
      if (rs.length) {
        rs[0].text = rs[0].text.replace(/^ /, "");
        rs[rs.length - 1].text = rs[rs.length - 1].text.replace(/ $/, "");
      }
      c.runs = rs;
    }
    const out: Pt[][] = [];
    for (const c of chunks) {
      if (!c.runs.length) continue;
      const anchor = (c.runs[0].st["text-anchor"] ?? "start").trim();
      const w = chunkWidth(c);
      let x = anchor === "middle" ? c.x - w / 2 : anchor === "end" ? c.x - w : c.x;
      for (const r of c.runs) {
        const f = fontOf(r.st);
        if (!f) continue;
        const k = sizeOf(r.st) / f.unitsPerEm;
        const ls = parseLength(r.st["letter-spacing"] ?? "0") ?? 0;
        for (const ch of r.text) {
          const g = f.glyphs[ch] ?? (ch === " " ? undefined : f.glyphs["?"]);
          if (g && g[1]) {
            const gm = mul(full, [k, 0, 0, -k, x, c.y]);
            out.push(...flattenSubpaths(parsePath(g[1]), gm, tol));
          }
          x += (g?.[0] ?? f.defaultAdvance) * k + ls;
        }
      }
    }
    return out;
  };

  let images = 0;
  const walk = (el: El, m: Mat, inh: Style, layer: string, depth: number, useStack: Set<El>) => {
    if (depth > 64) return;
    const tag = nameOf(el);
    if (tag === "image") images++;
    if (SKIP.has(tag)) return;
    const own = styleOf(el);
    if (own.display === "none") return;
    const st: Style = { ...inh, ...own };
    delete st.display;
    const local = mul(m, parseTransform(el.getAttribute("transform")));

    if (tag === "g" || tag === "a" || tag === "switch") {
      let lay = layer;
      if (el.getAttribute("inkscape:groupmode") === "layer" && depth <= 2) {
        lay = el.getAttribute("inkscape:label") || el.getAttribute("id") || `Layer ${layers.length + 1}`;
        if (!layers.includes(lay)) layers.push(lay);
      }
      for (const c of kids(el)) walk(c, local, st, lay, depth + 1, useStack);
      return;
    }
    if (tag === "svg") {
      // nested viewport
      const x = num(el, "x", vw);
      const y = num(el, "y", vh);
      const w = parseLength(el.getAttribute("width"), vw) ?? vw;
      const h = parseLength(el.getAttribute("height"), vh) ?? vh;
      const nvb = parseViewBox(el.getAttribute("viewBox"));
      const nm = mul(local, mul(translate(x, y), nvb ? viewBoxMatrix(nvb, w, h, el.getAttribute("preserveAspectRatio")) : IDENTITY));
      for (const c of kids(el)) walk(c, nm, st, layer, depth + 1, useStack);
      return;
    }
    if (tag === "use") {
      const href = el.getAttribute("href") || el.getAttribute("xlink:href") || "";
      const ref = href.startsWith("#") ? ids.get(href.slice(1)) : undefined;
      if (!ref || useStack.has(ref)) return;
      const um = mul(local, translate(num(el, "x", vw), num(el, "y", vh)));
      const next = new Set(useStack).add(ref);
      if (nameOf(ref) === "symbol") {
        const svb = parseViewBox(ref.getAttribute("viewBox"));
        const w = parseLength(el.getAttribute("width"), vw) ?? (svb ? svb[2] : vw);
        const h = parseLength(el.getAttribute("height"), vh) ?? (svb ? svb[3] : vh);
        const sm = mul(um, svb ? viewBoxMatrix(svb, w, h, ref.getAttribute("preserveAspectRatio")) : IDENTITY);
        for (const c of kids(ref)) walk(c, sm, st, layer, depth + 1, next);
      } else walk(ref, um, st, layer, depth + 1, next);
      return;
    }
    if (tag === "text") {
      counts.text = (counts.text || 0) + 1;
      if (st.visibility === "hidden" || st.visibility === "collapse") return;
      const full = mul(rootMat, local);
      let color = normColor(st.stroke);
      if (!color) color = normColor(st.fill ?? "#000000");
      colorSet.add(color);
      const shape = shapeIndex++;
      for (const pts of layoutText(el, st, full)) strokes.push({ pts, layer, color, shape });
      return;
    }
    const subs = shapeToSubpaths(el, tag, vw, vh);
    if (!subs.length) return;
    if (st.visibility === "hidden" || st.visibility === "collapse") return;
    const full = mul(rootMat, local);
    let color = normColor(st.stroke);
    if (!color) color = normColor(st.fill ?? "#000000");
    colorSet.add(color);
    const shape = shapeIndex++;
    const polys = flattenSubpaths(subs, full, tol);
    for (const pts of polys) strokes.push({ pts, layer, color, shape });
    // SVG's default fill is black; lines have no area.
    if (tag !== "line" && normColor(st.fill ?? "#000000") !== "") {
      const rings = polys.filter((r) => r.length >= 3);
      if (rings.length) fills.push({ shape, rings, rule: st["fill-rule"] === "evenodd" ? "evenodd" : "nonzero" });
    }
  };

  for (const c of kids(root)) walk(c, IDENTITY, {}, "", 1, new Set());

  if (textSkipped)
    warnings.push(
      `${textSkipped} text element(s) were skipped. In Inkscape use Path → Object to Path, then re-open.`,
    );
  if (images)
    warnings.push(
      `${images === 1 ? "A picture was" : `${images} pictures were`} skipped: a pen can only draw lines. In Inkscape, Path → Trace Bitmap turns a picture into lines.`,
    );
  if (!strokes.length && !textSkipped && !missingFonts.size) warnings.push("There are no lines to draw in this file.");
  return {
    strokes,
    widthMm,
    heightMm,
    layers,
    colors: [...colorSet],
    warnings,
    fills,
    text: { count: counts.text ?? 0, missingFonts: [...missingFonts] },
  };
}
