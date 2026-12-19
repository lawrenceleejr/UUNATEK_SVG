<script lang="ts">
  import { onMount } from "svelte";
  import { PAGE_SIZES } from "./core/layout";
  import { DEFAULT_MACHINE, DEFAULT_MOTION } from "./core/machine";
  import Num from "./ui/Num.svelte";
  import Preview from "./ui/Preview.svelte";
  import { sampleSvg } from "./ui/sample";
  import { PRESETS, Session } from "./ui/session.svelte";
  import Slider from "./ui/Slider.svelte";
  import Timeline from "./ui/Timeline.svelte";

  const S = new Session();

  let fileInput: HTMLInputElement;
  let dragOver = $state(false);
  let jogStep = $state(10);

  onMount(() => {
    void S.restore();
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

  async function openFile(f: File | undefined | null) {
    if (!f) return;
    await S.openText(f.name, await f.text());
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    dragOver = false;
    const f = [...(e.dataTransfer?.files ?? [])].find((x) => /\.svg$/i.test(x.name) || x.type === "image/svg+xml");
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
    !!S.checkpoint && !S.plotting && (S.run.state === "paused" || S.run.state === "error" || S.checkpoint.key === S.planKey),
  );
  const fromHere = $derived(!!S.job && S.playhead > 0 && S.playhead < S.job.duration - 1e-6);
  const outOfTravel = $derived(
    S.layout.offsetX + S.layout.pageW > S.machine.travelX + 0.01 || S.layout.offsetY + S.layout.pageH > S.machine.travelY + 0.01,
  );
  const pctDone = $derived(job && job.duration > 0 ? Math.round((S.playhead / job.duration) * 100) : 0);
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
/>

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
        <button class={connected ? "" : "primary"} disabled={S.plotting} onclick={() => S.choosePort(false)}>
          {connected && S.conn.kind === "webserial" ? "Reconnect" : "Connect USB"}
        </button>
      {/if}
      <button disabled={S.plotting} onclick={() => S.connectSim()}>Simulate</button>
      {#if connected}<button class="link" disabled={S.plotting} onclick={() => S.disconnect()}>Disconnect</button>{/if}
    </div>
    {#if S.conn.error}<p class="conn-error">{S.conn.error}</p>{/if}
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
    >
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
  </section>

  <aside>
    <!-- Document -->
    <h2 style="margin-top:0.25rem">Document</h2>
    <div class="doc">
      {#if S.doc}
        <span class="docname" title={S.doc.name}>{S.doc.name}</span>
        {#if drawing}<span class="muted mono small">{drawing.widthMm.toFixed(0)} × {drawing.heightMm.toFixed(0)} mm</span>{/if}
      {:else}
        <span class="muted">Nothing open</span>
      {/if}
    </div>
    <div class="row">
      <button disabled={S.locked} onclick={() => fileInput.click()}>Open SVG…</button>
      <button class="link small" disabled={S.locked} onclick={() => S.openText("sample.svg", sampleSvg())}>Load sample</button>
    </div>
    <input bind:this={fileInput} type="file" accept=".svg,image/svg+xml" hidden onchange={(e) => openFile((e.target as HTMLInputElement).files?.[0])} />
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
      {#if S.laidOut && S.laidOut.clipped > 0}
        <p class="note accent">{S.laidOut.clipped} stroke(s) cross the paper edge and were clipped.</p>
      {/if}
    {/if}

    <!-- Pen & speed -->
    <h2>Pen &amp; speed</h2>
    {#if S.run.state === "paused"}<p class="note muted">Paused: speed and pen changes apply when you resume.</p>{/if}
    <fieldset disabled={S.plotting}>
      <div class="chips" role="group" aria-label="Pen presets">
        {#each Object.entries(PRESETS) as [key, p]}
          <button class="chip" class:on={presetMatches(key)} onclick={() => S.applyPreset(key)}>{p.label}</button>
        {/each}
      </div>
      <Slider label="Drawing speed" bind:value={S.motion.speedDown} min={1} max={150} unit="mm/s" />
      <Slider label="Travel speed" bind:value={S.motion.speedUp} min={10} max={200} unit="mm/s" />
      <Slider label="Pen pressure" bind:value={() => S.pressure, (v) => (S.pressure = v)} min={0} max={100} unit="%"
        hint="How far the pen is lowered. Raise it if lines skip; lower it if the pen drags or bleeds." />
      <div class="row tight">
        <button class="small" disabled={!connected || S.machineBusy || S.plotting} onclick={() => S.testPen(false)}>Test pen down</button>
        <button class="small" disabled={!connected || S.machineBusy || S.plotting} onclick={() => S.testPen(true)}>Test pen up</button>
      </div>
      <Slider label="Lift height" bind:value={S.machine.penUpPct} min={0} max={100} unit="%" hint="Pen-up position. Higher clears bumpy paper." />
      <Slider label="Ink settle" bind:value={S.machine.penDownSettleMs} min={0} max={1000} step={10} unit="ms"
        hint="Pause after the pen touches down, so ink starts flowing." />
      <Slider label="Passes" bind:value={S.opts.passes} min={1} max={5} unit="×" disabled={S.locked} hint="Draw every line more than once for faint pens." />
      <details>
        <summary>Motion details</summary>
        <Num label="Acceleration, drawing" bind:value={S.motion.accelDown} unit="mm/s²" min={50} max={10000} step={50} />
        <Num label="Acceleration, travel" bind:value={S.motion.accelUp} unit="mm/s²" min={50} max={10000} step={50} />
        <Num label="Cornering" bind:value={S.motion.cornering} unit="mm" min={0.001} max={1} step={0.005}
          title="Junction deviation: larger values take corners faster." />
        <Num label="Pen raise time" bind:value={S.machine.penRaiseFullMs} unit="ms" min={0} max={2000} step={10} title="Time to sweep the full 0–100 % range." />
        <Num label="Pen lower time" bind:value={S.machine.penLowerFullMs} unit="ms" min={0} max={2000} step={10} />
        <Num label="Join gaps under" bind:value={S.motion.joinTol} unit="mm" min={0} max={2} step={0.01} />
        <Num label="Curve tolerance" bind:value={S.opts.tolerance} unit="mm" min={0.002} max={0.5} step={0.005} disabled={S.locked} />
        <label class="check"><input type="checkbox" bind:checked={S.opts.reorder} disabled={S.locked} /> Optimise drawing order</label>
        <label class="check"><input type="checkbox" bind:checked={S.opts.reverse} disabled={S.locked} /> Allow reversing strokes</label>
        <label class="check"><input type="checkbox" bind:checked={S.motion.returnHome} /> Return home when done</label>
        <button class="link small" onclick={() => (S.motion = { ...DEFAULT_MOTION })}>Reset motion</button>
      </details>
    </fieldset>

    <!-- Page -->
    <h2>Page</h2>
    <fieldset disabled={S.locked}>
      <div class="field">
        <span>Paper</span>
        <span class="inline">
          <select value={S.opts.pageName} onchange={(e) => S.setPage((e.target as HTMLSelectElement).value)}>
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
      <div class="field">
        <span>Placement</span>
        <select bind:value={S.layout.fit}>
          <option value="original">As in the SVG</option>
          <option value="center">Centred, actual size</option>
          <option value="fit">Fit inside margins</option>
        </select>
      </div>
      {#if S.layout.fit !== "fit"}
        <Num label="Scale" unit="%" min={1} max={1000} step={1}
          bind:value={() => Math.round(S.layout.scale * 1000) / 10, (v) => (S.layout.scale = v / 100)} />
      {/if}
      <Num label="Margin" bind:value={S.layout.margin} unit="mm" min={0} step={1} />
      <div class="field">
        <span>Rotate</span>
        <select bind:value={S.layout.rotate}>
          <option value={0}>0°</option><option value={90}>90°</option><option value={180}>180°</option><option value={270}>270°</option>
        </select>
      </div>
      <label class="check"><input type="checkbox" bind:checked={S.layout.clip} /> Clip to paper</label>
      <label class="check"><input type="checkbox" bind:checked={S.opts.showTravel} /> Show pen-up travel</label>
      <details>
        <summary>Paper position on the plotter</summary>
        <p class="note muted">Distance from the pen's home position to the paper's top-left corner.</p>
        <Num label="Offset X" bind:value={S.layout.offsetX} unit="mm" step={1} />
        <Num label="Offset Y" bind:value={S.layout.offsetY} unit="mm" step={1} />
      </details>
      {#if outOfTravel}
        <p class="note accent">The paper extends past the plotter's travel ({S.machine.travelX} × {S.machine.travelY} mm).</p>
      {/if}
    </fieldset>

    <!-- Pens / layers -->
    {#if S.groups.length > 1 || S.opts.groupBy !== "auto"}
      <h2>Pens</h2>
      <fieldset disabled={S.locked}>
        <div class="field">
          <span>Group by</span>
          <select bind:value={S.opts.groupBy}>
            <option value="auto">Auto ({S.groupBy})</option>
            <option value="layer">Inkscape layer</option>
            <option value="color">Stroke colour</option>
            <option value="none">One pen</option>
          </select>
        </div>
        <ul class="groups">
          {#each S.groups as g, i}
            <li>
              <label class="check">
                <input type="checkbox" checked={!S.opts.disabledGroups.includes(g.key)} onchange={(e) => S.toggleGroup(g.key, (e.target as HTMLInputElement).checked)} />
                <span class="sw" style="background:{g.color || '#e9e5db'}"></span>
                <span class="mono muted">{i + 1}</span>
                <span class="gname">{S.groupLabel(g.key)}</span>
                <span class="muted mono small">{g.count}</span>
              </label>
            </li>
          {/each}
        </ul>
        {#if S.groups.length > 1}
          <label class="check"><input type="checkbox" bind:checked={S.opts.pauseBetweenGroups} /> Pause to change pen between groups</label>
        {/if}
      </fieldset>
    {/if}

    <!-- Setup -->
    <h2>Setup</h2>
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
      <summary>Machine &amp; direction check</summary>
      <fieldset disabled={S.plotting}>
        <p class="note muted">Jog → 10 mm: the pen should move right, and ↓ toward you. If not, flip these until it does.</p>
        <label class="check"><input type="checkbox" bind:checked={S.machine.invertX} /> Invert X</label>
        <label class="check"><input type="checkbox" bind:checked={S.machine.invertY} /> Invert Y</label>
        <label class="check"><input type="checkbox" bind:checked={S.machine.swapMotors} /> Swap motors</label>
        <div class="field">
          <span>Kinematics</span>
          <select bind:value={S.machine.kinematics}><option value="corexy">CoreXY</option><option value="cartesian">Cartesian</option></select>
        </div>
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
      <div class="field">
        <span>Speed</span>
        <select bind:value={S.opts.simSpeed}>
          <option value={1}>Real time</option><option value={8}>8×</option><option value={32}>32×</option><option value={200}>200×</option>
        </select>
      </div>
      <p class="note muted">Applies the next time you press Simulate.</p>
    </details>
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
        <button class="primary" disabled={S.run.state === "pausing"} onclick={() => S.pause()}>Pause</button>
        <span class="msg muted">{S.run.state === "pausing" ? "Pausing…" : "Plotting · the plotter's button also pauses"}</span>
      {:else}
        {#if resumable}
          <button class="primary" disabled={!connected || S.machineBusy} onclick={() => S.resume(true)}>
            Resume{S.checkpoint ? ` at ${fmtTime(S.checkpointTime())}` : ""}
          </button>
          {#if S.run.state !== "paused"}
            <button disabled={!connected || S.machineBusy} onclick={() => S.resume(false)} title="Use this if the carriage was moved back to home by hand">
              Resume from home
            </button>
          {/if}
          <button disabled={S.machineBusy} onclick={() => (S.run.state === "paused" ? S.stop() : S.discardCheckpoint())}>
            {S.run.state === "paused" ? "Stop" : "Discard"}
          </button>
        {:else}
          <button class="primary" disabled={!canPlot} onclick={() => S.plot()}>
            {fromHere ? `Plot from ${fmtTime(S.playhead)}` : "Plot"}
          </button>
          <button disabled={!connected || !S.job || S.machineBusy} onclick={() => S.moveToPlayhead()} title="Pen-up move to the playhead position">
            Move pen here
          </button>
        {/if}
        {#if S.run.message}<span class="msg {S.run.state === 'error' ? 'accent' : 'muted'}">{S.run.message}</span>{/if}
        {#if !connected && S.doc}<span class="msg muted">Connect the plotter, or Simulate, to plot.</span>{/if}
      {/if}
    </div>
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
  .groups .gname {
    flex: 1;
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
      grid-template-columns: 1fr;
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
  }
</style>
