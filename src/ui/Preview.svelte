<script lang="ts">
  /**
   * True-scale preview. Ink already plotted (or before the playhead) is drawn in the
   * pen's colour; the remainder in light grey; pen-up travel as hairlines.
   */
  import { onMount, untrack, type Snippet } from "svelte";
  import type { Pt } from "../core/geom";
  import { pointAt } from "../core/geom";
  import type { Job } from "../core/job";

  interface Props {
    job: Job | null;
    /** Paper rectangle in machine coordinates (mm). */
    paper: { x: number; y: number; w: number; h: number };
    margin: number;
    travel: { w: number; h: number };
    /** Drawn up to here. */
    progress: { stroke: number; s: number };
    pen: Pt | null;
    penDown: boolean;
    showTravel: boolean;
    /** Paper colour (#rrggbb). */
    paperColor?: string;
    /** Realistic ink: lines at true nib width, overlapping like ink. */
    inkPreview?: boolean;
    /** Nib width in mm for stroke k (ink preview). */
    nibWidth?: (k: number) => number;
    /** Content centred on the paper (e.g. the empty-state prompt). */
    children?: Snippet;
    /** Preview options, shown next to the zoom controls. */
    tools?: Snippet;
  }

  let {
    job, paper, margin, travel, progress, pen, penDown, showTravel,
    paperColor = "#f4f1e8", inkPreview = false, nibWidth = () => 0.4, children, tools,
  }: Props = $props();
  let paperCenter = $state({ x: 0, y: 0 });

  let host: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let size = $state({ w: 600, h: 600, dpr: 1 });

  // Offscreen layers
  let base: HTMLCanvasElement | null = null;
  let ink: HTMLCanvasElement | null = null;
  let inkDone = { stroke: 0, s: 0 };
  let inkLines: Job["strokes"] | undefined;
  /** What is on screen: mm → CSS px. */
  let view = { s: 1, ox: 0, oy: 0 };
  /** The view the offscreen layers were drawn at (they are scaled while a zoom settles). */
  let rv = { s: 1, ox: 0, oy: 0 };
  /** Zoom on top of the fitted view, in screen space: screen = k · fitted + t. */
  let zoom = $state({ k: 1, tx: 0, ty: 0 });
  const ZMIN = 0.25;
  const ZMAX = 60;

  /** Lines still to plot: the pen's own colour, faded, so multi-pen pieces read correctly. */
  function pendingColor(c: string): string {
    const ink = inkColor(c);
    const n = parseInt(ink.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.32)`;
  }
  const TRAVEL = "rgba(124, 146, 178, 0.5)";

  function lum(c: string): number {
    const n = parseInt(c.slice(1), 16);
    return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  }
  const darkPaper = $derived(lum(paperColor) < 110);

  /** Ink colour, swapped for a contrasting one if it would vanish into the paper. */
  function inkColor(c: string): string {
    if (!c) return darkPaper ? "#f2f2ee" : "#1a1a1a";
    const d = Math.abs(lum(c) - lum(paperColor));
    return d < 45 ? (darkPaper ? "#f2f2ee" : "#1a1a1a") : c;
  }

  function computeView() {
    // Frame the paper (and home). The plotter's whole reach is one zoom-out away, and is
    // framed too when the paper sticks out of it.
    const over = paper.x + paper.w > travel.w + 0.01 || paper.y + paper.h > travel.h + 0.01;
    const minX = Math.min(0, paper.x);
    const minY = Math.min(0, paper.y);
    const maxX = Math.max(over ? travel.w : 0, paper.x + paper.w);
    const maxY = Math.max(over ? travel.h : 0, paper.y + paper.h);
    const pad = 24;
    const foot = 40; // room for the view controls under the paper
    const fs = Math.min((size.w - 2 * pad) / (maxX - minX), (size.h - pad - foot) / (maxY - minY));
    const fox = (size.w - (maxX - minX) * fs) / 2 - minX * fs;
    const foy = (size.h + pad - foot - (maxY - minY) * fs) / 2 - minY * fs;
    const { k, tx, ty } = zoom;
    view = { s: fs * k, ox: fox * k + tx, oy: foy * k + ty };
    const s = view.s;
    paperCenter = { x: view.ox + (paper.x + paper.w / 2) * s, y: view.oy + (paper.y + paper.h / 2) * s };
  }

  function mk(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = Math.round(size.w * size.dpr);
    c.height = Math.round(size.h * size.dpr);
    return c;
  }

  function ctxFor(c: HTMLCanvasElement) {
    const g = c.getContext("2d")!;
    g.setTransform(size.dpr * rv.s, 0, 0, size.dpr * rv.s, size.dpr * rv.ox, size.dpr * rv.oy);
    g.lineJoin = "round";
    g.lineCap = "round";
    return g;
  }

  /** Append the part of stroke k between arclengths s0 and s1 to the current path. */
  function tracePart(g: CanvasRenderingContext2D, j: Job, k: number, s0: number, s1: number) {
    const pts = j.strokes[k].pts;
    const cum = j.cum[k];
    const len = cum[cum.length - 1];
    if (s0 <= 0 && s1 >= len) {
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
      return;
    }
    const a = pointAt(pts, cum, s0);
    const b = pointAt(pts, cum, s1);
    g.moveTo(a.pt.x, a.pt.y);
    for (let i = a.seg + 1; i <= b.seg; i++) g.lineTo(pts[i].x, pts[i].y);
    g.lineTo(b.pt.x, b.pt.y);
  }

  function drawRange(
    g: CanvasRenderingContext2D,
    j: Job,
    from: { stroke: number; s: number },
    to: { stroke: number; s: number },
    color: (k: number) => string,
    width?: (k: number) => number,
  ) {
    const n = j.strokes.length;
    let cur = "";
    let curW = -1;
    let open = false;
    for (let k = from.stroke; k <= Math.min(to.stroke, n - 1); k++) {
      const len = j.cum[k][j.cum[k].length - 1];
      const s0 = k === from.stroke ? from.s : 0;
      const s1 = k === to.stroke ? Math.min(to.s, len) : len;
      if (s1 <= s0) continue;
      const c = color(k);
      const w = width ? width(k) : curW;
      if (c !== cur || w !== curW) {
        if (open) g.stroke();
        g.strokeStyle = c;
        if (width) g.lineWidth = w;
        g.beginPath();
        cur = c;
        curW = w;
        open = true;
      }
      tracePart(g, j, k, s0, s1);
    }
    if (open) g.stroke();
  }

  function buildBase() {
    rv = { ...view };
    base = mk();
    const g = ctxFor(base);
    const px = 1 / view.s; // one CSS pixel in mm
    // Travel envelope
    g.setLineDash([3 * px, 3 * px]);
    g.strokeStyle = "#45423c";
    g.lineWidth = 1 * px;
    g.strokeRect(0, 0, travel.w, travel.h);
    g.setLineDash([]);
    // Paper
    g.fillStyle = paperColor;
    g.fillRect(paper.x, paper.y, paper.w, paper.h);
    if (margin > 0) {
      g.setLineDash([2 * px, 3 * px]);
      g.strokeStyle = "#dcd7ca";
      g.lineWidth = 0.75 * px;
      g.strokeRect(paper.x + margin, paper.y + margin, paper.w - 2 * margin, paper.h - 2 * margin);
      g.setLineDash([]);
    }
    // Home marker
    g.lineWidth = 1 * px;
    g.strokeStyle = "#8f8a7e";
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(8 * px, 0);
    g.moveTo(0, 0);
    g.lineTo(0, 8 * px);
    g.stroke();
    if (!job) return;
    // Pen-up travel
    if (showTravel) {
      g.strokeStyle = TRAVEL;
      g.lineWidth = 0.5 * px;
      g.beginPath();
      let p = job.start;
      for (const s of job.strokes) {
        g.moveTo(p.x, p.y);
        g.lineTo(s.pts[0].x, s.pts[0].y);
        p = s.pts[s.pts.length - 1];
      }
      g.moveTo(p.x, p.y);
      g.lineTo(job.home.x, job.home.y);
      g.stroke();
    }
    // Pending ink
    g.lineWidth = Math.max(0.8 * px, 0.3);
    drawRange(
      g, job, { stroke: 0, s: 0 }, { stroke: job.strokes.length, s: 0 },
      (k) => pendingColor(job!.strokes[k].color),
      inkPreview ? (k) => Math.max(nibWidth(k), 0.8 * px) : undefined,
    );
  }

  function resetInk() {
    ink = mk();
    inkDone = { stroke: 0, s: 0 };
    inkLines = job?.strokes;
  }

  function updateInk() {
    if (!ink || inkLines !== job?.strokes) resetInk();
    if (!job) return;
    const behind = progress.stroke < inkDone.stroke || (progress.stroke === inkDone.stroke && progress.s < inkDone.s - 1e-9);
    if (behind) resetInk();
    const g = ctxFor(ink!);
    g.lineWidth = Math.max(1.3 / rv.s, 0.4);
    if (inkPreview) {
      // Real ink is slightly translucent where strokes overlap.
      g.globalAlpha = 0.88;
      drawRange(g, job, inkDone, progress, (k) => inkColor(job!.strokes[k].color), (k) => Math.max(nibWidth(k), 0.6 / rv.s));
      g.globalAlpha = 1;
    } else drawRange(g, job, inkDone, progress, (k) => inkColor(job!.strokes[k].color));
    inkDone = { ...progress };
  }

  function compose() {
    if (!canvas) return;
    const g = canvas.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    // Layers drawn at an older zoom are scaled into place until they are redrawn.
    const a = view.s / rv.s;
    g.setTransform(a, 0, 0, a, (view.ox - a * rv.ox) * size.dpr, (view.oy - a * rv.oy) * size.dpr);
    if (base) g.drawImage(base, 0, 0);
    if (ink) {
      // On light paper ink darkens what's under it, like the real thing.
      g.globalCompositeOperation = inkPreview && !darkPaper ? "multiply" : "source-over";
      g.drawImage(ink, 0, 0);
      g.globalCompositeOperation = "source-over";
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (pen) {
      const x = (view.ox + pen.x * view.s) * size.dpr;
      const y = (view.oy + pen.y * view.s) * size.dpr;
      g.beginPath();
      g.arc(x, y, (penDown ? 3.5 : 3) * size.dpr, 0, Math.PI * 2);
      g.lineWidth = 1.25 * size.dpr;
      g.strokeStyle = "#ec6b3f";
      if (penDown) {
        g.fillStyle = "#ec6b3f";
        g.fill();
      } else g.stroke();
    }
  }

  /** Changing speed or pressure re-times the job but keeps the same lines: nothing to redraw. */
  const lines = $derived(job?.strokes);

  // Rebuild static layer when geometry/view changes.
  $effect(() => {
    void [lines, paper.x, paper.y, paper.w, paper.h, margin, travel.w, travel.h, showTravel, size.w, size.h, size.dpr, paperColor, inkPreview, inkPreview && nibWidth];
    untrack(() => {
      computeView();
      buildBase();
      resetInk();
      updateInk();
      compose();
    });
  });

  // Incremental ink + pen marker.
  $effect(() => {
    void [progress.stroke, progress.s, pen?.x, pen?.y, penDown];
    untrack(() => {
      updateInk();
      compose();
    });
  });

  // Zooming: move the scaled layers at once, redraw them sharp once the gesture rests.
  let settle: ReturnType<typeof setTimeout> | undefined;
  function rebuild() {
    buildBase();
    resetInk();
    updateInk();
    compose();
  }
  $effect(() => {
    void [zoom.k, zoom.tx, zoom.ty];
    untrack(() => {
      computeView();
      compose();
      clearTimeout(settle);
      if (view.s !== rv.s || view.ox !== rv.ox || view.oy !== rv.oy) settle = setTimeout(rebuild, 140);
    });
  });

  function zoomAt(px: number, py: number, f: number) {
    const k = Math.min(ZMAX, Math.max(ZMIN, zoom.k * f));
    const g = k / zoom.k;
    zoom = { k, tx: px - g * (px - zoom.tx), ty: py - g * (py - zoom.ty) };
  }
  function zoomBy(f: number) {
    zoomAt(size.w / 2, size.h / 2, f);
  }
  function fit() {
    zoom = { k: 1, tx: 0, ty: 0 };
  }
  function local(e: { clientX: number; clientY: number }) {
    const r = host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const p = local(e);
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.h : 1);
    // Pinch on a trackpad arrives as ctrl+wheel with small deltas.
    zoomAt(p.x, p.y, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0025)));
  }
  const pointers = new Map<number, { x: number; y: number }>();
  function onDown(e: PointerEvent) {
    if (e.button !== 0 || (e.target as Element).closest("button, a, input, select, label, .center")) return;
    host.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, local(e));
  }
  function onMove(e: PointerEvent) {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const p = local(e);
    if (pointers.size === 1) zoom = { ...zoom, tx: zoom.tx + p.x - prev.x, ty: zoom.ty + p.y - prev.y };
    else if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
      const d1 = Math.hypot(p.x - other.x, p.y - other.y);
      const mid = { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
      zoom = { ...zoom, tx: zoom.tx + (p.x - prev.x) / 2, ty: zoom.ty + (p.y - prev.y) / 2 };
      if (d0 > 0) zoomAt(mid.x, mid.y, d1 / d0);
    }
    pointers.set(e.pointerId, p);
  }
  function onUp(e: PointerEvent) {
    pointers.delete(e.pointerId);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "+" || e.key === "=") zoomBy(1.25);
    else if (e.key === "-" || e.key === "_") zoomBy(1 / 1.25);
    else if (e.key === "0") fit();
    else {
      const step = 40;
      const d = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
      if (!d) return;
      zoom = { ...zoom, tx: zoom.tx + d[0], ty: zoom.ty + d[1] };
    }
    e.preventDefault();
  }

  onMount(() => {
    host.addEventListener("wheel", onWheel, { passive: false });
    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      size = { w: Math.max(100, r.width), h: Math.max(100, r.height), dpr: window.devicePixelRatio || 1 };
    });
    ro.observe(host);
    return () => {
      ro.disconnect();
      host.removeEventListener("wheel", onWheel);
      clearTimeout(settle);
    };
  });
</script>

<!-- An application region: it takes pan/zoom gestures and arrow keys. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="preview"
  class:zoomed={zoom.k !== 1 || zoom.tx !== 0 || zoom.ty !== 0}
  bind:this={host}
  tabindex="0"
  role="application"
  aria-label="Plot preview. Scroll or pinch to zoom, drag to pan, double-click to fit."
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  ondblclick={fit}
  onkeydown={onKey}
>
  <canvas
    bind:this={canvas}
    width={Math.round(size.w * size.dpr)}
    height={Math.round(size.h * size.dpr)}
    style="width:{size.w}px;height:{size.h}px"
  ></canvas>
  {#if children}
    <div class="center" style="left:{paperCenter.x}px;top:{paperCenter.y}px">{@render children()}</div>
  {/if}
  <div class="zoom" role="group" aria-label="View">
    {#if tools}<span class="tools">{@render tools()}</span>{/if}
    <button class="link" title="Zoom out (−)" aria-label="Zoom out" onclick={() => zoomBy(1 / 1.5)} ondblclick={(e) => e.stopPropagation()}>−</button>
    <button class="link mono" title="Fit to window (0, or double-click the preview)" onclick={fit} ondblclick={(e) => e.stopPropagation()}>{Math.round(zoom.k * 100)}%</button>
    <button class="link" title="Zoom in (+)" aria-label="Zoom in" onclick={() => zoomBy(1.5)} ondblclick={(e) => e.stopPropagation()}>+</button>
  </div>
</div>

<style>
  .preview {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 320px;
    overflow: hidden;
  }
  .preview {
    cursor: grab;
    touch-action: none;
    outline: none;
  }
  .preview:active {
    cursor: grabbing;
  }
  .preview:focus-visible {
    box-shadow: inset 0 0 0 1px var(--line);
  }
  .zoom {
    position: absolute;
    right: 0.6rem;
    bottom: 0.4rem;
    display: flex;
    gap: 0.15rem;
    align-items: baseline;
    color: var(--muted);
    font-size: var(--f-1, 0.83rem);
    opacity: 0.7;
    transition: opacity 0.15s;
  }
  .preview:hover .zoom,
  .zoomed .zoom {
    opacity: 1;
  }
  .tools {
    display: inline-flex;
    gap: 0.9em;
    margin-right: 1.2em;
  }
  .tools :global(label) {
    display: inline-flex;
    gap: 0.35em;
    align-items: baseline;
    cursor: pointer;
  }
  .tools :global(label:hover) {
    color: var(--text);
  }
  .zoom button {
    min-width: 1.6em;
    padding: 0.1em 0.3em;
    color: inherit;
  }
  .zoom button:hover {
    color: var(--text);
  }
  .center {
    position: absolute;
    transform: translate(-50%, -50%);
    text-align: center;
    white-space: nowrap;
  }
  canvas {
    position: absolute;
    inset: 0;
    display: block;
  }
</style>
