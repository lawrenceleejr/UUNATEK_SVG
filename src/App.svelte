<script lang="ts">
  import { onMount } from "svelte";
  import { matchPage, PAGE_SIZES } from "./core/layout";
  import { DEFAULT_MACHINE, DEFAULT_MOTION } from "./core/machine";
  import Num from "./ui/Num.svelte";
  import Preview from "./ui/Preview.svelte";
  import { sampleSvg } from "./ui/sample";
  import { PRESETS, Session } from "./ui/session.svelte";
  import Slider from "./ui/Slider.svelte";
  import Timeline from "./ui/Timeline.svelte";
  import Wizard from "./ui/Wizard.svelte";
  import { posterSize } from "./core/sheets";
  import { FONTS } from "./core/fonts";

  const PAPERS: [string, string][] = [
    ["White", "#ffffff"],
    ["Cream", "#f4f1e8"],
    ["Kraft", "#c8a77e"],
    ["Grey", "#8d9093"],
    ["Black", "#1c1c1e"],
  ];

  const S = new Session();

  let fileInput: HTMLInputElement;
  let dragOver = $state(false);
  let jogStep = $state(10);
  let openPen = $state<string | null>(null);
  /** Chrome's deferred install prompt, if the app can be installed. */
  let installPrompt = $state<(Event & { prompt: () => Promise<void> }) | null>(null);

  onMount(() => {
    void S.restore();
    const vis = () => S.onVisibility();
    document.addEventListener("visibilitychange", vis);
    const bip = (e: Event) => {
      e.preventDefault();
      installPrompt = e as Event & { prompt: () => Promise<void> };
    };
    const installed = () => (installPrompt = null);
    window.addEventListener("beforeinstallprompt", bip);
    window.addEventListener("appinstalled", installed);
    // Opened as an installed app with an SVG ("Open with…"): load it.
    const lq = (window as unknown as { launchQueue?: { setConsumer: (f: (p: { files: { getFile(): Promise<File> }[] }) => void) => void } }).launchQueue;
    lq?.setConsumer(async (params) => {
      const h = params.files?.[0];
      if (h) await openFile(await h.getFile());
    });
    return () => {
      document.removeEventListener("visibilitychange", vis);
      window.removeEventListener("beforeinstallprompt", bip);
      window.removeEventListener("appinstalled", installed);
    };
  });

  // Fetch single-line fonts when the document has text that needs them.
  $effect(() => {
    if (S.imported.drawing?.text.missingFonts.length) void S.ensureFonts();
  });

  const nibWidth = $derived.by(() => {
    const j = S.viewJob;
    const global = S.opts.penWidth;
    const pens = S.opts.groupPens;
    void pens;
    return (k: number) => (j ? S.groupPen(j.group[k] ?? "").width ?? global : global);
  });

  // Persist settings whenever they change.
  $effect(() => {
    JSON.stringify([S.layout, S.motion, S.machine, S.opts]);
    S.persist();
  });

  // Keep the timeline inside the job when the plan changes.
  $effect(() => {
    const j = S.job;
    if (j && S.playhead > j.duration && !S.locked) S.playhead = j.duration;
  });

  /** A passing remark over the preview, e.g. why a dropped file didn't open. */
  let remark = $state("");
  let remarkTimer: ReturnType<typeof setTimeout> | undefined;
  function say(text: string) {
    remark = text;
    clearTimeout(remarkTimer);
    remarkTimer = setTimeout(() => (remark = ""), 6000);
  }

  async function openFile(f: File | undefined | null) {
    if (!f) return;
    if (S.locked) return say("Finish or stop this plot before opening another drawing.");
    remark = "";
    await S.openText(f.name, await f.text());
  }

  function onPick(e: Event) {
    const input = e.target as HTMLInputElement;
    void openFile(input.files?.[0]);
    // Otherwise picking the same file again, after editing it, does nothing.
    input.value = "";
  }

  /** Space pauses a running plot from anywhere on the page. */
  function onKey(e: KeyboardEvent) {
    if (e.key !== " " || e.repeat || S.run.state !== "plotting") return;
    if ((e.target as Element).closest?.("input:not([type=range]), select, button, summary, dialog")) return;
    e.preventDefault();
    S.pause();
  }

  /** Closing the page mid-plot would strand the pen on the paper. */
  function onLeave(e: BeforeUnloadEvent) {
    if (S.plotting) e.preventDefault();
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragOver = false;
    const f = [...(e.dataTransfer?.files ?? [])].find((x) => /\.svg$/i.test(x.name) || x.type === "image/svg+xml");
    if (!f && e.dataTransfer?.files.length) return say("That isn't an SVG file.");
    void openFile(f);
  }

  function fmtTime(sec: number): string {
    if (!Number.isFinite(sec)) return "–";
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
  }
  function fmtLen(mm: number): [string, string] {
    return mm >= 1000 ? [(mm / 1000).toFixed(2), "m"] : [mm.toFixed(0), "mm"];
  }

  const job = $derived(S.viewJob);
  const drawing = $derived(S.imported.drawing);
  const connected = $derived(S.conn.state === "ready");
  const canPlot = $derived(!!S.job && connected && !S.locked && !S.machineBusy && S.job.strokes.length > 0);
  const resumable = $derived(
    !!S.checkpoint && !S.plotting && (S.run.state === "paused" || S.checkpoint.key === S.planKey),
  );
  /** An unfinished plot that the drawing or settings on screen no longer match. */
  const unfinished = $derived(!!S.checkpoint && !!S.checkpointDoc && !S.locked && S.checkpoint.key !== S.planKey ? S.checkpoint : null);
  /** Why Plot can't be pressed, when the reason isn't the connection. */
  const nothing = $derived(
    !S.job || S.job.strokes.length > 0 || !drawing?.strokes.length
      ? ""
      : S.groups.length > 1 && S.groups.every((g) => S.opts.disabledGroups.includes(g.key))
        ? "Every pen is unticked, so there is nothing to plot."
        : "Nothing falls on this sheet.",
  );
  const fmtClock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  /** Until its fonts arrive a drawing's lines are not the ones that were being plotted. */
  const fontsPending = $derived(!!drawing?.text.missingFonts.length);
  const fromHere = $derived(!!S.job && S.playhead > 0 && S.playhead < S.job.duration - 1e-6);
  const outOfTravel = $derived(
    S.layout.offsetX + S.layout.pageW > S.machine.travelX + 0.01 || S.layout.offsetY + S.layout.pageH > S.machine.travelY + 0.01,
  );
  /** The drawing and the paper point different ways (landscape art on portrait paper). */
  const wrongWay = $derived.by(() => {
    if (!drawing) return false;
    const turned = S.layout.rotate === 90 || S.layout.rotate === 270;
    const w = turned ? drawing.heightMm : drawing.widthMm;
    const h = turned ? drawing.widthMm : drawing.heightMm;
    return w > h * 1.05 !== S.layout.pageW > S.layout.pageH * 1.05 && Math.abs(w - h) > 0.05 * Math.max(w, h);
  });
  /** The standard paper this drawing was made for, when a different one is chosen. */
  const madeFor = $derived.by(() => {
    if (!drawing || S.opts.sheets.mode === "tiles") return null;
    const turned = S.layout.rotate === 90 || S.layout.rotate === 270;
    const m = turned ? matchPage(drawing.heightMm, drawing.widthMm) : matchPage(drawing.widthMm, drawing.heightMm);
    return m && m.name !== S.opts.pageName ? m : null;
  });
  function useMadeFor() {
    if (!madeFor) return;
    const { name, landscape } = madeFor;
    S.setLandscape(landscape);
    S.setPage(name);
  }
  /** The one thing to do next; only its button is emphasised. */
  const next = $derived(!S.doc ? "open" : !connected ? "connect" : !S.setupDone && S.conn.kind === "webserial" ? "setup" : "plot");
  const pctDone = $derived(job && job.duration > 0 ? Math.round((S.playhead / job.duration) * 100) : 0);
  // Progress in the tab's title, for when another tab is in front.
  $effect(() => {
    document.title = S.run.state === "penchange" ? "Change pen · iDraw Studio" : S.locked ? `${pctDone}% · ${S.doc?.name ?? ""}` : "iDraw Studio";
  });
  const presetMatches = (name: string) => {
    const p = PRESETS[name];
    return (
      Object.entries(p.motion).every(([k, v]) => (S.motion as unknown as Record<string, number>)[k] === v) &&
      S.machine.penDownSettleMs === p.settleMs
    );
  };
</script>

<svelte:window
  ondragover={(e) => {
    e.preventDefault();
    dragOver = true;
  }}
  ondragleave={(e) => {
    if (!e.relatedTarget) dragOver = false;
  }}
  ondrop={onDrop}
  onkeydown={onKey}
  onbeforeunload={onLeave}
/>

{#if S.wizardOpen}<Wizard {S} />{/if}

<div class="app" class:drag={dragOver}>
  <header>
    <h1>iDraw <em>Studio</em></h1>
    <div class="conn">
      <span class="status">
        {#if S.conn.state === "ready"}
          <span class="dot on"></span>
          {#if S.conn.kind === "sim"}
            Simulator <span class="muted">· EBB {S.conn.firmware}</span>
          {:else}
            iDraw H SE <span class="muted">· EBB {S.conn.firmware} · {S.conn.label}</span>
          {/if}
        {:else if S.conn.state === "connecting"}
          <span class="dot pulse"></span> Connecting…
        {:else}
          <span class="dot"></span>
          <span class="muted">{S.serialSupported ? "No plotter" : "USB needs Chrome, Edge, Arc or Brave"}</span>
        {/if}
      </span>
      {#if S.serialSupported}
        <button class={next === "connect" ? "primary" : ""} disabled={S.plotting} onclick={() => S.choosePort(false)}>
          {connected && S.conn.kind === "webserial" ? "Reconnect" : "Connect USB"}
        </button>
      {/if}
      <button disabled={S.plotting} onclick={() => S.connectSim()}>Simulate</button>
      {#if installPrompt}
        <button class="link" title="Install iDraw Studio as an app in your Dock; it also works offline"
          onclick={async () => {
            await installPrompt?.prompt();
            installPrompt = null;
          }}>Install app</button>
      {/if}
      {#if connected}<button class="link" disabled={S.plotting} onclick={() => S.disconnect()}>Disconnect</button>{/if}
    </div>
    {#if S.conn.error}<p class="conn-error">{S.conn.error}</p>{/if}
    {#if S.portMissing && !connected && !S.wizardOpen}
      <p class="conn-error quiet">
        Plotter not in the list? Check the cable and the power switch, or
        <button class="link" onclick={() => S.choosePort(true)}>show every USB port</button>.
      </p>
    {/if}
  </header>

  <section class="stage">
    <Preview
      {job}
      paper={{ x: S.layout.offsetX, y: S.layout.offsetY, w: S.layout.pageW, h: S.layout.pageH }}
      margin={S.layout.margin}
      travel={{ w: S.machine.travelX, h: S.machine.travelY }}
      progress={S.viewProgress}
      pen={S.viewPen.pt}
      penDown={S.viewPen.down}
      showTravel={S.opts.showTravel}
      paperColor={S.opts.paperColor}
      inkPreview={S.opts.inkPreview}
      {nibWidth}
    >
      {#snippet tools()}
        <label class="check" title="Show the pen's moves between lines"><input type="checkbox" bind:checked={S.opts.showTravel} /> travel</label>
        <label class="check" title="Draw lines at the nib's real width, overlapping like ink"><input type="checkbox" bind:checked={S.opts.inkPreview} /> ink</label>
      {/snippet}
      {#if !S.doc}
        <div class="empty">
          <p class="lede">Drop an SVG here</p>
          <p>
            <button class="primary" onclick={() => fileInput.click()}>Open SVG…</button>
            <button onclick={() => S.openText("sample.svg", sampleSvg())}>Try a sample</button>
          </p>
        </div>
      {/if}
    </Preview>
    {#if S.imported.error}
      <p class="stage-error accent">{S.imported.error}</p>
    {/if}
    {#if remark}<p class="stage-error accent" role="status">{remark}</p>{/if}
  </section>

  <aside>
    {#if S.locked}
      <p class="note muted lockednote">
        {S.run.state === "paused"
          ? "Paused. You can change pen, pressure and speed; the drawing and paper stay as they are until you resume or stop."
          : "Settings are locked while plotting. Pause to change pen, pressure or speed."}
      </p>
    {/if}
    <!-- 1 · Drawing -->
    <section>
      <h2 style="margin-top:0.25rem">Drawing</h2>
      <div class="doc">
        {#if S.doc}
          <span class="docname" title={S.doc.name}>{S.doc.name}</span>
          {#if drawing}<span class="muted mono small">{drawing.widthMm.toFixed(0)} × {drawing.heightMm.toFixed(0)} mm</span>{/if}
        {:else}
          <span class="muted">Nothing open yet</span>
        {/if}
      </div>
      <div class="row">
        <button disabled={S.locked} onclick={() => fileInput.click()}>{S.doc ? "Open another…" : "Open SVG…"}</button>
        {#if !S.doc}<button class="link small" disabled={S.locked} onclick={() => S.openText("sample.svg", sampleSvg())}>or try a sample</button>{/if}
      </div>
      <input bind:this={fileInput} type="file" accept=".svg,image/svg+xml" hidden onchange={onPick} />
      {#each drawing?.warnings ?? [] as w}<p class="note accent">{w}</p>{/each}
      {#if job}
        {@const d = fmtLen(job.drawLen)}
        {@const u = fmtLen(job.travelLen)}
        <dl class="figures">
          <div><dt>time</dt><dd class="mono">{fmtTime(job.duration)}</dd></div>
          <div><dt>ink</dt><dd class="mono">{d[0]}<small>{d[1]}</small></dd></div>
          <div><dt>travel</dt><dd class="mono">{u[0]}<small>{u[1]}</small></dd></div>
          <div><dt>strokes</dt><dd class="mono">{job.strokes.length.toLocaleString()}</dd></div>
        </dl>
      {/if}
      {#if S.laidOut && S.laidOut.clipped > 0 && !S.locked}
        <div class="fix">
          <p class="note accent">Part of the drawing runs off the paper{S.layout.clip ? " and is cut off" : ""}.</p>
          <div class="row tight">
            {#if S.layout.fit !== "fit"}<button class="small" onclick={() => (S.layout.fit = "fit")}>Fit to paper</button>{/if}
            {#if wrongWay}<button class="small" onclick={() => S.setLandscape(!S.opts.landscape)}>Turn paper to {S.opts.landscape ? "portrait" : "landscape"}</button>{/if}
          </div>
        </div>
      {/if}
      {#if madeFor && !S.locked}
        <p class="note muted suggest">
          The drawing is {madeFor.name}{madeFor.landscape ? " landscape" : ""}, the paper {S.opts.pageName}.
          <button class="link small" onclick={useMadeFor}>Use {madeFor.name}</button>
        </p>
      {:else if wrongWay && !(S.laidOut && S.laidOut.clipped > 0) && !S.locked && S.opts.sheets.mode !== "tiles"}
        <p class="note muted suggest">
          The drawing is {S.opts.landscape ? "upright" : "wide"}, the paper {S.opts.landscape ? "wide" : "upright"}.
          <button class="link small" onclick={() => S.setLandscape(!S.opts.landscape)}>Turn the paper</button>
        </p>
      {/if}
      {#if drawing && drawing.text.count > 0 && S.opts.order !== "text" && !S.locked}
        <p class="note muted suggest">
          This drawing has text.
          <button class="link small" onclick={() => (S.opts.order = "text")}>Write it line by line</button>
        </p>
      {/if}
      {#if drawing && drawing.text.count > 0}
        <label class="field">
          <span>Text font <span class="muted small">· {drawing.text.count} text{drawing.text.count > 1 ? "s" : ""}</span></span>
          <select bind:value={S.opts.textFont} disabled={S.locked}>
            <option value="auto">Match the SVG</option>
            {#each FONTS as f}<option value={f.id}>{f.name}</option>{/each}
          </select>
        </label>
        {#if drawing.text.missingFonts.length}<p class="note muted">Loading fonts…</p>{/if}
      {/if}
      <fieldset disabled={S.locked}>
        <label class="field">
          <span>Drawing order</span>
          <select bind:value={S.opts.order}>
            <option value="text">Reading order (text)</option>
            <option value="ltr">Left to right</option>
            <option value="rtl">Right to left</option>
            <option value="ttb">Top to bottom</option>
            <option value="btt">Bottom to top</option>
            <option value="out">Centre outward</option>
            <option value="shortest">Shortest travel</option>
            <option value="svg">As in the SVG</option>
          </select>
        </label>
        {#if S.opts.order === "text"}
          <p class="note muted">Finds the lines of text and writes them in order, each from start to end. Artwork such as borders is drawn whole, in place.</p>
        {/if}
        <details>
          <summary>More drawing options</summary>
          {#if S.opts.order !== "text" && S.opts.order !== "shortest" && S.opts.order !== "svg"}
            <Slider label="Sweep band" bind:value={S.opts.sweepBand} min={1} max={60} unit="mm"
              hint="The page is drawn one band at a time; narrower bands sweep more strictly but add pen-up travel." />
          {/if}
          <label class="check" title="Lines that retrace an earlier line are drawn once.">
            <input type="checkbox" bind:checked={S.opts.dedupe} /> Remove overlapping lines
            {#if S.opts.dedupe && S.cleaned && S.cleaned.dedupedMm > 0.5}<span class="muted mono small">−{fmtLen(S.cleaned.dedupedMm).join(" ")}</span>{/if}
          </label>
          <label class="check" title="Lines under filled shapes higher in the SVG are cut away, as they would look on screen.">
            <input type="checkbox" bind:checked={S.opts.occlude} /> Hide lines under filled shapes
            {#if S.opts.occlude && S.cleaned && S.cleaned.hiddenMm > 0.5}<span class="muted mono small">−{fmtLen(S.cleaned.hiddenMm).join(" ")}</span>{/if}
          </label>
          <label class="check"><input type="checkbox" bind:checked={S.opts.reverse} /> Allow reversing strokes</label>
          <Num label="Curve tolerance" bind:value={S.opts.tolerance} unit="mm" min={0.002} max={0.5} step={0.005} />
          <Num label="Join gaps under" bind:value={S.motion.joinTol} unit="mm" min={0} max={2} step={0.01} />
        </details>
      </fieldset>
    </section>

    <!-- 2 · Paper -->
    <section>
      <h2>Paper</h2>
      <fieldset disabled={S.locked}>
        <div class="field">
          <span>Size</span>
          <span class="inline">
            <select aria-label="Paper size" value={S.opts.pageName} onchange={(e) => S.setPage((e.target as HTMLSelectElement).value)}>
              {#each Object.keys(PAGE_SIZES) as n}<option value={n}>{n}</option>{/each}
              <option value="Custom">Custom</option>
            </select>
            <label class="check"><input type="checkbox" checked={S.opts.landscape} onchange={(e) => S.setLandscape((e.target as HTMLInputElement).checked)} /> landscape</label>
          </span>
        </div>
        {#if S.opts.pageName === "Custom"}
          <Num label="Width" bind:value={S.layout.pageW} unit="mm" min={10} step={1} />
          <Num label="Height" bind:value={S.layout.pageH} unit="mm" min={10} step={1} />
        {/if}
        <label class="field">
          <span>Placement</span>
          <select bind:value={S.layout.fit}>
            <option value="fit">Fit inside margins</option>
            <option value="center">Centred, actual size</option>
            <option value="original">As in the SVG</option>
          </select>
        </label>
        {#if outOfTravel}
          <p class="note accent">The paper extends past the plotter's travel ({S.machine.travelX} × {S.machine.travelY} mm).</p>
        {/if}
        <details>
          <summary>More paper options</summary>
          {#if S.layout.fit !== "fit"}
            <Num label="Scale" unit="%" min={1} max={1000} step={1}
              bind:value={() => Math.round(S.layout.scale * 1000) / 10, (v) => (S.layout.scale = v / 100)} />
          {/if}
          <Num label="Margin" bind:value={S.layout.margin} unit="mm" min={0} step={1} />
          <label class="field">
            <span>Rotate</span>
            <select bind:value={S.layout.rotate}>
              <option value={0}>0°</option><option value={90}>90°</option><option value={180}>180°</option><option value={270}>270°</option>
            </select>
          </label>
          <div class="field">
            <span>Paper colour</span>
            <span class="papers">
              {#each PAPERS as [name, c]}
                <button class="paper" class:on={S.opts.paperColor === c} style="background:{c}" title={name} aria-label="{name} paper"
                  onclick={() => (S.opts.paperColor = c)}></button>
              {/each}
              <input type="color" aria-label="Custom paper colour" bind:value={S.opts.paperColor} />
            </span>
          </div>
          <label class="check"><input type="checkbox" bind:checked={S.layout.clip} /> Cut lines off at the paper edge</label>
          <p class="note muted">Paper position: distance from the pen's home to the paper's top-left corner.</p>
          <Num label="Offset X" bind:value={S.layout.offsetX} unit="mm" step={1} />
          <Num label="Offset Y" bind:value={S.layout.offsetY} unit="mm" step={1} />
        </details>
      </fieldset>
    </section>

    <!-- 3 · Pen -->
    <section>
      <h2>Pen</h2>
      <fieldset disabled={S.plotting}>
        <div class="chips" role="group" aria-label="Pen presets">
          {#each Object.entries(PRESETS) as [key, p]}
            <button class="chip" class:on={presetMatches(key)} onclick={() => S.applyPreset(key)}>{p.label}</button>
          {/each}
        </div>
        <Slider label="Pressure" bind:value={() => S.pressure, (v) => (S.pressure = v)} min={0} max={100} unit="%"
          hint="Raise it if lines skip; lower it if the pen drags or bleeds." />
        <div class="row tight">
          <button class="small" disabled={!connected || S.machineBusy} onclick={() => S.testPen(false)}>Test pen down</button>
          <button class="small" disabled={!connected || S.machineBusy} onclick={() => S.testPen(true)}>Up</button>
        </div>
        <Slider label="Drawing speed" bind:value={S.motion.speedDown} min={1} max={150} unit="mm/s" />
        <details>
          <summary>More pen settings</summary>
          <Slider label="Travel speed" bind:value={S.motion.speedUp} min={10} max={200} unit="mm/s" />
          <Slider label="Lift height" bind:value={S.machine.penUpPct} min={0} max={100} unit="%" />
          <Slider label="Ink settle" bind:value={S.machine.penDownSettleMs} min={0} max={1000} step={10} unit="ms"
            hint="Pause after touching down, so ink starts flowing." />
          <Slider label="Passes" bind:value={S.opts.passes} min={1} max={5} unit="×" disabled={S.locked} />
          <Slider label="Nib width" bind:value={S.opts.penWidth} min={0.05} max={3} step={0.05} digits={2} unit="mm" hint="For the ink preview." />
          <Num label="Acceleration, drawing" bind:value={S.motion.accelDown} unit="mm/s²" min={50} max={10000} step={50} />
          <Num label="Acceleration, travel" bind:value={S.motion.accelUp} unit="mm/s²" min={50} max={10000} step={50} />
          <Num label="Cornering" bind:value={S.motion.cornering} unit="mm" min={0.001} max={1} step={0.005}
            title="Junction deviation: larger values take corners faster." />
          <Num label="Pen raise time" bind:value={S.machine.penRaiseFullMs} unit="ms" min={0} max={2000} step={10} title="Time to sweep the full 0–100 % range." />
          <Num label="Pen lower time" bind:value={S.machine.penLowerFullMs} unit="ms" min={0} max={2000} step={10} />
          <label class="check"><input type="checkbox" bind:checked={S.motion.returnHome} /> Return home when done</label>
          <label class="check" title="Each move ramps its speed smoothly on the plotter itself (EBB LM command). Smoother curves, fewer USB commands.">
            <input type="checkbox" bind:checked={S.motion.firmwareAccel} /> Firmware acceleration <span class="muted small">(experimental)</span>
          </label>
          {#if S.motion.firmwareAccel}
            <p class="note muted">
              {#if S.lmAvailable === false}
                This plotter's firmware ({S.conn.firmware}) is older than 2.7, so ordinary moves are used.
              {:else}
                Needs EBB firmware 2.7 or newer. Try it on a test drawing first, pen up or with scrap paper.
              {/if}
            </p>
          {/if}
          <button class="link small" onclick={() => (S.motion = { ...DEFAULT_MOTION })}>Reset motion</button>
        </details>
      </fieldset>
    </section>

    <!-- Pens / layers -->
    {#if S.groups.length > 1 || S.opts.groupBy !== "auto"}
      <section>
        <h2>Pens <span class="count">{S.groups.length}</span></h2>
        <fieldset disabled={S.plotting}>
          <ul class="groups">
            {#each S.groups as g, i}
              {@const pen = S.groupPen(g.key)}
              {@const cfg = S.groupConfig(g.key, S.machine, S.motion)}
              {@const custom = Object.keys(pen).length > 0}
              <li class:open={openPen === g.key}>
                <div class="grow">
                  <label class="check">
                    <input type="checkbox" disabled={S.locked} checked={!S.opts.disabledGroups.includes(g.key)} onchange={(e) => S.toggleGroup(g.key, (e.target as HTMLInputElement).checked)} />
                    <span class="sw" style="background:{g.color || '#e9e5db'}"></span>
                    <span class="mono muted">{i + 1}</span>
                    <span class="gname">{S.groupLabel(g.key)}</span>
                  </label>
                  <button class="link small pen-toggle" class:custom onclick={() => (openPen = openPen === g.key ? null : g.key)}
                    aria-expanded={openPen === g.key} title="Pen settings for this group">
                    <span class="mono">{cfg.motion.speedDown}</span><small>mm/s</small>
                    <span class="mono">{100 - cfg.machine.penDownPct}</span><small>%</small>
                    {#if (pen.passes ?? S.opts.passes) > 1}<span class="mono">×{pen.passes ?? S.opts.passes}</span>{/if}
                  </button>
                </div>
                {#if openPen === g.key}
                  <div class="pen-panel">
                    <div class="chips">
                      {#each Object.entries(PRESETS) as [key, p]}
                        <button class="chip" class:on={pen.preset === key} onclick={() => S.applyPresetToGroup(g.key, key)}>{p.label}</button>
                      {/each}
                    </div>
                    <Slider label="Speed" min={1} max={150} unit="mm/s"
                      bind:value={() => cfg.motion.speedDown, (v) => S.setGroupPen(g.key, { speedDown: v, preset: undefined })} />
                    <Slider label="Pressure" min={0} max={100} unit="%"
                      bind:value={() => 100 - cfg.machine.penDownPct, (v) => S.setGroupPen(g.key, { penDownPct: Math.round(100 - v) })} />
                    <Slider label="Ink settle" min={0} max={1000} step={10} unit="ms"
                      bind:value={() => cfg.machine.penDownSettleMs, (v) => S.setGroupPen(g.key, { penDownSettleMs: v, preset: undefined })} />
                    <Slider label="Passes" min={1} max={5} unit="×" disabled={S.locked}
                      bind:value={() => pen.passes ?? S.opts.passes, (v) => S.setGroupPen(g.key, { passes: v })} />
                    <Slider label="Nib width" min={0.05} max={3} step={0.05} digits={2} unit="mm"
                      bind:value={() => pen.width ?? S.opts.penWidth, (v) => S.setGroupPen(g.key, { width: v })} />
                    {#if custom}<button class="link small" onclick={() => S.clearGroupPen(g.key)}>Use the main pen settings</button>{/if}
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
          <p class="note muted">Untick a pen to skip it. Click its numbers to give it its own speed and pressure.</p>
          {#if S.groups.length > 1}
            <label class="check"><input type="checkbox" bind:checked={S.opts.pauseBetweenGroups} /> Pause to change pen between groups</label>
          {/if}
          <label class="field">
            <span>Group by</span>
            <select bind:value={S.opts.groupBy} disabled={S.locked}>
              <option value="auto">Auto ({S.groupBy})</option>
              <option value="layer">Inkscape layer</option>
              <option value="color">Stroke colour</option>
              <option value="none">One pen</option>
            </select>
          </label>
        </fieldset>
      </section>
    {/if}

    <!-- Copies -->
    <section>
      <h2>Copies</h2>
      <fieldset disabled={S.locked}>
        <div class="seg" role="radiogroup" aria-label="Sheet mode">
          {#each [["single", "One sheet"], ["edition", "Edition"], ["tiles", "Poster in tiles"]] as [v, label]}
            <button class="chip" class:on={S.opts.sheets.mode === v} role="radio" aria-checked={S.opts.sheets.mode === v}
              onclick={() => { S.opts.sheets.mode = v as typeof S.opts.sheets.mode; S.setSheet(0); }}>{label}</button>
          {/each}
        </div>
        {#if S.opts.sheets.mode === "edition"}
          <p class="note muted">The same drawing on several sheets. After each one, load fresh paper and plot the next.</p>
          <Num label="Copies" bind:value={S.opts.sheets.copies} min={1} max={999} step={1} />
          <Num label="First number" bind:value={S.opts.sheets.startNumber} min={1} max={9999} step={1} />
        {:else if S.opts.sheets.mode === "tiles"}
          {@const poster = posterSize(S.layout, S.opts.sheets)}
          <p class="note muted">
            One large drawing split over several sheets: <span class="mono">{poster.w.toFixed(0)} × {poster.h.toFixed(0)} mm</span> in total.
            Placement and scale apply to the whole poster.
          </p>
          <Num label="Columns" bind:value={S.opts.sheets.cols} min={1} max={10} step={1} />
          <Num label="Rows" bind:value={S.opts.sheets.rows} min={1} max={10} step={1} />
          <Num label="Overlap" bind:value={S.opts.sheets.overlap} unit="mm" min={0} max={50} step={1} />
          <label class="check"><input type="checkbox" bind:checked={S.opts.sheets.marks} /> Alignment marks in the margins</label>
        {/if}
        {#if S.opts.sheets.mode !== "single"}
          <label class="check"><input type="checkbox" bind:checked={S.opts.sheets.number} /> Number each sheet <span class="muted">(“3/25”)</span></label>
          {#if S.opts.sheets.number}
            <label class="field">
              <span>Number position</span>
              <select bind:value={S.opts.sheets.numberCorner}>
                <option value="br">Bottom right</option><option value="bl">Bottom left</option>
                <option value="tr">Top right</option><option value="tl">Top left</option>
              </select>
            </label>
            <Num label="Number height" bind:value={S.opts.sheets.numberSize} unit="mm" min={1} max={20} step={0.5} />
          {/if}
        {/if}
      </fieldset>
      {#if S.sheetCount > 1}
        <div class="sheetnav">
          <button disabled={S.locked || S.sheetIndex === 0} onclick={() => S.setSheet(S.sheetIndex - 1)} aria-label="Previous sheet">‹</button>
          <span>Sheet <span class="mono">{S.sheetIndex + 1}</span> of <span class="mono">{S.sheetCount}</span>
            {#if S.laidOut?.label && S.opts.sheets.mode === "tiles"}<span class="muted"> · {S.laidOut.label}</span>{/if}</span>
          <button disabled={S.locked || S.sheetIndex >= S.sheetCount - 1} onclick={() => S.setSheet(S.sheetIndex + 1)} aria-label="Next sheet">›</button>
        </div>
        {#if S.opts.sheets.mode === "tiles"}
          <div class="tilemap" style="grid-template-columns: repeat({S.opts.sheets.cols}, 1fr); aspect-ratio: {posterSize(S.layout, S.opts.sheets).w} / {posterSize(S.layout, S.opts.sheets).h}">
            {#each Array(S.sheetCount) as _, i}
              <button class:on={i === S.sheetIndex} disabled={S.locked} onclick={() => S.setSheet(i)}
                aria-label="Tile {String.fromCharCode(65 + Math.floor(i / S.opts.sheets.cols))}{(i % S.opts.sheets.cols) + 1}">
                {String.fromCharCode(65 + Math.floor(i / S.opts.sheets.cols))}{(i % S.opts.sheets.cols) + 1}
              </button>
            {/each}
          </div>
        {/if}
      {/if}
    </section>

    <!-- Plotter -->
    <section>
      <h2>Plotter</h2>
      <div class="row">
        <button class={next === "setup" ? "primary" : ""} disabled={S.plotting} onclick={() => (S.wizardOpen = true)}>Setup wizard</button>
        {#if !S.setupDone}<span class="muted small">do this once, before your first plot</span>{/if}
      </div>
      <label class="check" title="Pen changes, finished sheets, pauses and errors. The screen also stays awake while plotting, as long as this tab is visible.">
        <input type="checkbox" bind:checked={S.opts.notify} onchange={() => S.opts.notify && S.enableNotifications()} />
        Notify me when the plotter needs me
      </label>
      <details>
        <summary>Move the pen &amp; set home</summary>
        <fieldset disabled={S.plotting || !connected}>
          <p class="note muted">
            Home (0, 0) is wherever the carriage is when the motors switch on. Release the motors, slide the carriage to the
            top-left corner, then press <em>Set home here</em>.
          </p>
          <div class="row">
            <button disabled={S.machineBusy} onclick={() => S.release()}>Release motors</button>
            <button disabled={S.machineBusy} onclick={() => S.setHomeHere()}>Set home here</button>
          </div>
          <div class="jog">
            <span></span><button disabled={S.machineBusy} onclick={() => S.jog(0, -jogStep)} aria-label="Move up">↑</button><span></span>
            <button disabled={S.machineBusy} onclick={() => S.jog(-jogStep, 0)} aria-label="Move left">←</button>
            <select bind:value={jogStep} aria-label="Jog distance">
              <option value={1}>1 mm</option><option value={10}>10 mm</option><option value={50}>50 mm</option>
            </select>
            <button disabled={S.machineBusy} onclick={() => S.jog(jogStep, 0)} aria-label="Move right">→</button>
            <span></span><button disabled={S.machineBusy} onclick={() => S.jog(0, jogStep)} aria-label="Move down">↓</button><span></span>
          </div>
          <div class="row">
            <button disabled={S.machineBusy} onclick={() => S.pen(true)}>Pen up</button>
            <button disabled={S.machineBusy} onclick={() => S.pen(false)}>Pen down</button>
            <button disabled={S.machineBusy} onclick={() => S.goHome()}>Go home</button>
          </div>
        </fieldset>
      </details>
      <details>
        <summary>Machine &amp; directions</summary>
        <fieldset disabled={S.plotting}>
          <p class="note muted">The setup wizard sets these for you. By hand: jog → 10 mm; the pen should move right, and ↓ toward you.</p>
          <label class="check"><input type="checkbox" bind:checked={S.machine.swapAxes} /> Swap X and Y</label>
          <label class="check"><input type="checkbox" bind:checked={S.machine.invertX} /> Invert X</label>
          <label class="check"><input type="checkbox" bind:checked={S.machine.invertY} /> Invert Y</label>
          <label class="check"><input type="checkbox" bind:checked={S.machine.swapMotors} /> Swap motors</label>
          <label class="field">
            <span>Kinematics</span>
            <select bind:value={S.machine.kinematics}><option value="corexy">CoreXY</option><option value="cartesian">Cartesian</option></select>
          </label>
          <Num label="Steps per mm" bind:value={S.machine.stepsPerMm} min={1} max={1000} step={0.01} />
          <Num label="Travel X" bind:value={S.machine.travelX} unit="mm" min={10} step={1} />
          <Num label="Travel Y" bind:value={S.machine.travelY} unit="mm" min={10} step={1} />
          <Num label="Servo pulse at 0 %" bind:value={S.machine.servoMin} min={1} max={65535} step={1} />
          <Num label="Servo pulse at 100 %" bind:value={S.machine.servoMax} min={1} max={65535} step={1} />
          <p class="note muted">If more pressure raises the pen instead, swap the two servo pulse values.</p>
          <button class="link small" onclick={() => (S.machine = { ...DEFAULT_MACHINE })}>Reset machine</button>
        </fieldset>
      </details>
      <details>
        <summary>Simulator</summary>
        <p class="note muted">Try everything without a plotter: press <em>Simulate</em> at the top.</p>
        <label class="field">
          <span>Speed</span>
          <select bind:value={S.opts.simSpeed}>
            <option value={1}>Real time</option><option value={8}>8×</option><option value={32}>32×</option><option value={200}>200×</option>
          </select>
        </label>
      </details>
    </section>
  </aside>

  <footer>
    <Timeline job={S.viewJob} t={S.playhead} disabled={S.locked} onscrub={(t) => S.scrub(t)} />
    <div class="controls">
      <span class="clock mono">
        {fmtTime(S.playhead)}&thinsp;<span class="muted">/&thinsp;{fmtTime(job?.duration ?? 0)}</span>
        {#if job}<span class="pct muted">{pctDone}%</span>{/if}
      </span>

      {#if S.run.state === "penchange"}
        <span class="msg">{S.run.message}</span>
        <button class="primary" onclick={() => S.continueAfterPenChange(true)}>Continue</button>
        <button onclick={() => S.continueAfterPenChange(false)}>Stop here</button>
      {:else if S.plotting}
        <button class="primary" disabled={S.run.state === "pausing"} title="Space, or the button on the plotter" onclick={() => S.pause()}>Pause</button>
        {#if S.run.state === "pausing"}
          <span class="msg muted">Pausing…</span>
        {:else}
          {#if S.finishAt}<span class="msg">done about {fmtClock(S.finishAt)}</span>{/if}
          <span class="msg muted">Space or the plotter's button pauses{#if S.awake} · keeping the screen awake{/if}</span>
        {/if}
      {:else}
        {#if resumable}
          <button class="primary" disabled={!connected || S.machineBusy || fontsPending} onclick={() => S.resume(true)}>
            Resume{S.checkpoint ? ` at ${fmtTime(S.checkpointTime())}` : ""}
          </button>
          {#if S.run.state !== "paused"}
            <button disabled={!connected || S.machineBusy || fontsPending} onclick={() => S.resume(false)} title="Use this if the carriage was moved back to home by hand">
              Resume from home
            </button>
          {/if}
          <button disabled={S.machineBusy} onclick={() => (S.run.state === "paused" ? S.stop() : S.discardCheckpoint())}>
            {S.run.state === "paused" ? "Stop" : "Discard"}
          </button>
        {:else}
          <button class="primary" disabled={!canPlot} onclick={() => S.plot()}>
            {fromHere ? `Plot from ${fmtTime(S.playhead)}` : S.sheetCount > 1 ? `Plot sheet ${S.sheetIndex + 1} of ${S.sheetCount}` : "Plot"}
          </button>
          <button disabled={!connected || !S.job || S.machineBusy} onclick={() => S.moveToPlayhead()} title="Pen-up move to the playhead position">
            Move pen here
          </button>
          {#if fromHere}<button class="link small" onclick={() => S.scrub(0)}>back to the start</button>{/if}
        {/if}
        {#if S.run.message}<span class="msg {S.run.state === 'error' ? 'accent' : 'muted'}">{S.run.message}</span>{/if}
        {#if nothing}<span class="msg accent">{nothing}</span>
        {:else if !connected && S.doc}<span class="msg muted">Connect the plotter, or Simulate, to plot.</span>{/if}
      {/if}
    </div>
    {#if unfinished}
      <p class="unfinished muted">
        Unfinished: <em>{unfinished.name}</em>{unfinished.done != null ? `, stopped at ${Math.round(unfinished.done * 100)}%` : ""}.
        {unfinished.name === S.doc?.name ? "The settings have changed since." : ""}
        <button class="link" title="Reopens the drawing with the settings it was plotted with" onclick={() => S.reopenCheckpoint()}>Go back to it</button>
        <button class="link" title="Starting another plot also forgets it" onclick={() => S.discardCheckpoint()}>Forget it</button>
      </p>
    {/if}
  </footer>
</div>

<style>
  .app {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 21rem;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-areas: "head head" "stage side" "foot side";
    height: 100vh;
    column-gap: 2.5rem;
    padding: 0 0 0 1.75rem;
  }
  .app.drag .stage {
    outline: 1px dashed var(--muted);
    outline-offset: -10px;
  }

  header {
    grid-area: head;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem 1.5rem;
    padding: 1rem 1.75rem 0.85rem 0;
    border-bottom: 1px solid var(--rule);
  }
  h1 {
    font-family: var(--serif);
    font-size: var(--f2);
    letter-spacing: 0.01em;
  }
  h1 em {
    color: var(--muted);
  }
  .conn {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    font-size: var(--f-1);
  }
  .status {
    margin-right: 0.5rem;
  }
  .conn-error {
    flex-basis: 100%;
    margin: 0;
    text-align: right;
    color: var(--accent);
    font-size: var(--f-1);
  }
  .conn-error.quiet {
    color: var(--muted);
  }
  .lockednote {
    margin: 0 0 1rem;
    padding-bottom: 0.7rem;
    border-bottom: 1px solid var(--rule);
  }
  .unfinished {
    margin: 0.6rem 0 0;
    font-size: var(--f-1);
  }
  .unfinished em {
    font-family: var(--serif);
    color: var(--text);
  }
  .unfinished .link {
    margin-left: 0.5em;
  }
  .dot {
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    border-radius: 50%;
    border: 1px solid var(--muted);
    margin-right: 0.35em;
    vertical-align: 0.05em;
  }
  .dot.on {
    background: #7fb77e;
    border-color: #7fb77e;
  }
  .dot.pulse {
    animation: pulse 1s ease-in-out infinite alternate;
  }
  @keyframes pulse {
    to {
      background: var(--muted);
    }
  }

  .stage {
    grid-area: stage;
    position: relative;
    min-height: 0;
    padding-top: 0.5rem;
  }
  .empty {
    font-family: var(--serif);
    color: #3a372f;
  }
  .empty .lede {
    font-size: var(--f2);
    font-style: italic;
    margin: 0 0 0.75rem;
  }
  .empty p {
    margin: 0.3em;
  }
  .empty button:not(.primary) {
    color: #2a2823;
    border-color: #b9b4a6;
  }
  .empty button.primary {
    background: #1a1917;
    color: var(--paper);
    border-color: #1a1917;
  }
  .stage-error {
    position: absolute;
    top: 1rem;
    left: 0;
    margin: 0;
  }

  aside {
    grid-area: side;
    overflow-y: auto;
    padding: 1.1rem 1.75rem 3rem 1.5rem;
    border-left: 1px solid var(--rule);
    background: var(--panel);
    font-size: var(--f-1);
  }
  aside :global(label) {
    display: block;
    margin: 0.25em 0;
  }
  .doc {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 0.75rem;
  }
  .docname {
    font-family: var(--serif);
    font-style: italic;
    font-size: var(--f0);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5em;
    align-items: baseline;
    margin: 0.5em 0;
  }
  .row.tight {
    margin-top: -0.3em;
  }
  .note {
    font-size: var(--f-2);
    margin: 0.4em 0;
    line-height: 1.45;
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(4, auto);
    justify-content: space-between;
    margin: 0.9rem 0 0;
    padding-top: 0.6rem;
    border-top: 1px solid var(--rule);
  }
  .figures div {
    display: flex;
    flex-direction: column-reverse;
  }
  .figures dt {
    font-size: var(--f-2);
    color: var(--muted);
    letter-spacing: 0.04em;
  }
  .figures dd {
    margin: 0;
    font-size: var(--f1);
    line-height: 1.2;
  }
  .figures small {
    font-size: var(--f-2);
    color: var(--muted);
    margin-left: 0.15em;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin: 0.2rem 0 0.8rem;
  }
  .field {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: baseline;
    gap: 0.75em;
    margin: 0.35em 0;
  }
  .inline {
    display: flex;
    gap: 0.75em;
    align-items: baseline;
  }
  .check {
    display: flex !important;
    gap: 0.5em;
    align-items: baseline;
  }
  .groups {
    list-style: none;
    padding: 0;
    margin: 0.4em 0;
  }
  .groups li {
    padding: 0.15rem 0;
    border-bottom: 1px solid var(--rule);
  }
  .groups li:last-child {
    border-bottom: none;
  }
  .grow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5em;
  }
  .grow label {
    flex: 1;
    min-width: 0;
  }
  .groups .gname {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pen-toggle {
    text-decoration: none;
    white-space: nowrap;
    display: inline-flex;
    gap: 0.2em;
    align-items: baseline;
  }
  .pen-toggle small {
    color: var(--faint);
    margin-right: 0.45em;
    font-size: var(--f-2);
  }
  .pen-toggle.custom .mono {
    color: var(--text);
  }
  .pen-panel {
    padding: 0.4rem 0 0.6rem 1.6rem;
  }
  aside section + section {
    margin-top: 1.6rem;
    padding-top: 0.1rem;
    border-top: 1px solid var(--rule);
  }
  aside section > h2 {
    margin-top: 1.1rem;
  }
  h2 .count {
    font-family: var(--mono);
    letter-spacing: 0;
    color: var(--faint);
    margin-left: 0.3em;
  }
  .suggest .link {
    margin-left: 0.3em;
    font-size: inherit;
  }
  .fix {
    margin: 0.6rem 0 0.2rem;
  }
  .fix .note {
    margin-bottom: 0.4rem;
  }
  .papers {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
  .paper {
    width: 1.1rem;
    height: 1.1rem;
    padding: 0;
    border-radius: 2px;
    border: 1px solid var(--line);
  }
  .paper.on {
    outline: 1px solid var(--text);
    outline-offset: 2px;
  }
  input[type="color"] {
    width: 1.3rem;
    height: 1.3rem;
    padding: 0;
    border: none;
    background: none;
    cursor: pointer;
  }
  .seg {
    display: flex;
    gap: 0.35rem;
    margin-bottom: 0.6rem;
  }
  .sheetnav {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin: 0.8rem 0 0.5rem;
    padding-top: 0.6rem;
    border-top: 1px solid var(--rule);
  }
  .sheetnav button {
    padding: 0 0.7em;
  }
  .tilemap {
    display: grid;
    gap: 3px;
    max-width: 7.5rem;
    margin: 0.3rem auto 0;
  }
  .tilemap button {
    padding: 0;
    font-size: var(--f-2);
    font-family: var(--mono);
    color: var(--muted);
    border-color: var(--line);
    border-radius: 2px;
    min-height: 1.4rem;
  }
  .tilemap button.on {
    background: var(--paper);
    color: #1a1917;
    border-color: var(--paper);
  }
  .sw {
    display: inline-block;
    width: 0.75em;
    height: 0.75em;
    border-radius: 50%;
    align-self: center;
    box-shadow: 0 0 0 1px var(--line);
  }
  .jog {
    display: grid;
    grid-template-columns: repeat(3, 4.6em);
    gap: 0.35em;
    margin: 0.6em 0;
  }

  footer {
    grid-area: foot;
    border-top: 1px solid var(--rule);
    padding: 0.7rem 0 0.9rem;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.6em;
    margin-top: 0.55rem;
  }
  .clock {
    font-size: var(--f1);
    min-width: 10.5em;
  }
  .pct {
    font-size: var(--f-1);
    margin-left: 0.6em;
  }
  .msg {
    font-size: var(--f-1);
    margin-left: 0.4em;
  }

  @media (max-width: 860px) {
    .app {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto 62vh auto auto;
      grid-template-areas: "head" "stage" "foot" "side";
      height: auto;
      padding: 0 1rem;
    }
    aside {
      border-left: none;
      padding: 1rem 0 3rem;
    }
    header {
      padding-right: 0;
    }
    .conn {
      flex-wrap: wrap;
    }
  }
</style>
