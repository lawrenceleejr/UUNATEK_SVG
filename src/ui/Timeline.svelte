<script lang="ts">
  /**
   * Scrub bar. The strip is a sparkline of pen-down time per bin, so long
   * pen-up stretches are visible as gaps. Ticks mark pen changes.
   */
  import { onMount, untrack } from "svelte";
  import type { Job } from "../core/job";

  interface Props {
    job: Job | null;
    t: number;
    disabled?: boolean;
    onscrub?: (t: number) => void;
  }
  let { job, t, disabled = false, onscrub }: Props = $props();

  let host: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let w = $state(600);
  let dpr = $state(1);
  const H = 34;
  let bins: Float32Array = new Float32Array(0);
  let pauses: number[] = [];

  function computeBins() {
    const n = Math.max(10, Math.floor(w / 2));
    bins = new Float32Array(n);
    pauses = [];
    if (!job || job.duration <= 0) return;
    const D = job.duration;
    const bw = D / n;
    for (const c of job.cmds) {
      if (c.kind === "pause") pauses.push(c.t0);
      if (c.kind !== "move" || !c.down) continue;
      let a = c.t0;
      const b = c.t1;
      while (a < b) {
        const i = Math.min(n - 1, Math.floor(a / bw));
        const end = Math.min(b, (i + 1) * bw);
        bins[i] += (end - a) / bw;
        if (end <= a) break;
        a = end;
      }
    }
  }

  function draw() {
    if (!canvas) return;
    const g = canvas.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, H);
    const n = bins.length;
    const bw = w / n;
    const D = job?.duration ?? 0;
    const xT = D > 0 ? (t / D) * w : 0;
    const top = 4;
    const bh = H - 12;
    for (let i = 0; i < n; i++) {
      const h = Math.min(1, bins[i]) * bh;
      if (h <= 0) continue;
      g.fillStyle = (i + 0.5) * bw <= xT ? "#e9e5db" : "#4a4740";
      g.fillRect(i * bw, top + bh - h, Math.max(1, bw - 0.5), h);
    }
    if (!job) return;
    // baseline
    g.fillStyle = "#45423c";
    g.fillRect(0, top + bh + 0.5, w, 1);
    // pen-change ticks
    g.fillStyle = "#8f8a7e";
    for (const p of pauses) {
      const x = D > 0 ? (p / D) * w : 0;
      g.fillRect(Math.round(x), top + bh + 1, 1, 6);
    }
    // playhead
    if (D > 0) {
      g.fillStyle = "#ec6b3f";
      g.fillRect(Math.round(xT) - 1, 0, 2, H);
    }
  }

  $effect(() => {
    void [job, w, dpr];
    untrack(() => {
      computeBins();
      draw();
    });
  });
  $effect(() => {
    void t;
    untrack(draw);
  });

  function tFromEvent(e: PointerEvent): number {
    const r = canvas.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return f * (job?.duration ?? 0);
  }
  let dragging = false;
  function down(e: PointerEvent) {
    if (disabled || !job) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    onscrub?.(tFromEvent(e));
  }
  function move(e: PointerEvent) {
    if (dragging) onscrub?.(tFromEvent(e));
  }
  function up() {
    dragging = false;
  }
  function key(e: KeyboardEvent) {
    if (disabled || !job) return;
    const D = job.duration;
    const step = e.shiftKey ? D / 10 : D / 100;
    let nt = t;
    if (e.key === "ArrowRight") nt = t + step;
    else if (e.key === "ArrowLeft") nt = t - step;
    else if (e.key === "Home") nt = 0;
    else if (e.key === "End") nt = D;
    else return;
    e.preventDefault();
    onscrub?.(Math.min(D, Math.max(0, nt)));
  }

  onMount(() => {
    const ro = new ResizeObserver(() => {
      w = Math.max(100, host.getBoundingClientRect().width);
      dpr = window.devicePixelRatio || 1;
    });
    ro.observe(host);
    return () => ro.disconnect();
  });
</script>

<div class="timeline" bind:this={host}>
  <canvas
    bind:this={canvas}
    width={Math.round(w * dpr)}
    height={Math.round(H * dpr)}
    style="width:{w}px;height:{H}px"
    class:disabled
    tabindex={disabled ? -1 : 0}
    role="slider"
    aria-label="Plot timeline"
    aria-valuemin={0}
    aria-valuemax={Math.round(job?.duration ?? 0)}
    aria-valuenow={Math.round(t)}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onkeydown={key}
  ></canvas>
</div>

<style>
  .timeline {
    width: 100%;
  }
  canvas {
    display: block;
    cursor: ew-resize;
    touch-action: none;
  }
  canvas.disabled {
    cursor: default;
  }
  canvas:focus-visible {
    outline: 1px dotted var(--accent);
    outline-offset: 2px;
  }
</style>
