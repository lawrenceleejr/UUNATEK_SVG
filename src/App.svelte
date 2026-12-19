<script lang="ts">
  import { onMount } from "svelte";
  import { PAGE_SIZES } from "./core/layout";
  import { DEFAULT_MACHINE, DEFAULT_MOTION } from "./core/machine";
  import Num from "./ui/Num.svelte";
  import Preview from "./ui/Preview.svelte";
  import { sampleSvg } from "./ui/sample";
  import { Session } from "./ui/session.svelte";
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
  function fmtLen(mm: number): string {
    return mm >= 1000 ? `${(mm / 1000).toFixed(2)} m` : `${mm.toFixed(0)} mm`;
  }

  const job = $derived(S.viewJob);
  const drawing = $derived(S.imported.drawing);
  const connected = $derived(S.conn.state === "ready");
  const canPlot = $derived(!!S.job && connected && !S.locked && !S.machineBusy && S.job.strokes.length > 0);
  const resumable = $derived(!!S.checkpoint && !S.plotting && (S.run.state === "paused" || S.run.state === "error" || S.checkpoint.key === S.planKey));
  const fromHere = $derived(!!S.job && S.playhead > 0 && S.playhead < S.job.duration - 1e-6);
  const outOfTravel = $derived.by(() => {
    const L = S.layout;
    const M = S.machine;
    return L.offsetX + L.pageW > M.travelX + 0.01 || L.offsetY + L.pageH > M.travelY + 0.01;
  });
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
    <h1>iDraw <span class="muted">Studio</span></h1>
    <p class="status small">
      {#if S.conn.state === "ready"}
        <span class="dot on"></span>
        {S.conn.kind === "sim" ? "Simulated plotter" : "iDraw connected"}
        <span class="muted">· {S.conn.label} · EBB {S.conn.firmware}</span>
      {:else if S.conn.state === "connecting"}
        <span class="dot"></span> Connecting…
      {:else}
        <span class="dot off"></span>
        {S.serialSupported ? "No plotter connected" : "USB needs Chrome, Edge, Arc or Brave. Preview and simulation work here."}
      {/if}
      {#if S.conn.error}<span class="accent"> · {S.conn.error}</span>{/if}
    </p>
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
    />
    {#if !S.doc}
      <div class="empty">
        <p>Drop an SVG anywhere, or</p>
        <p>
          <button class="primary" onclick={() => fileInput.click()}>Open SVG…</button>
          <button onclick={() => S.openText("sample.svg", sampleSvg())}>Try a sample</button>
        </p>
      </div>
    {/if}
    {#if S.imported.error}
      <p class="error accent">{S.imported.error}</p>
    {/if}
  </section>

  <aside>
    <!-- Plotter -->
    <h2 style="margin-top:0">Plotter</h2>
    <div class="row">
      {#if S.serialSupported}
        <button class={connected ? "" : "primary"} disabled={S.plotting} onclick={() => S.choosePort(false)}>
          {connected && S.conn.kind === "webserial" ? "Reconnect…" : "Connect USB…"}
        </button>
      {/if}
      <button disabled={S.plotting} onclick={() => S.connectSim()}>Simulate</button>
      {#if connected}<button disabled={S.plotting} onclick={() => S.disconnect()}>Disconnect</button>{/if}
    </div>
    {#if S.serialSupported}
      <p class="small muted">
        Plotter not in the list? <button class="link small" onclick={() => S.choosePort(true)}>Show all serial ports</button>.
      </p>
    {/if}

    <!-- Document -->
    <h2>Document</h2>
    <div class="row">
      <button disabled={S.locked} onclick={() => fileInput.click()}>Open SVG…</button>
      <button class="link small" disabled={S.locked} onclick={() => S.openText("sample.svg", sampleSvg())}>sample</button>
    </div>
    <input bind:this={fileInput} type="file" accept=".svg,image/svg+xml" hidden onchange={(e) => openFile((e.target as HTMLInputElement).files?.[0])} />
    {#if S.doc}
      <p class="small">
        <span class="docname">{S.doc.name}</span>
        {#if drawing}<span class="muted mono"> {drawing.widthMm.toFixed(0)}×{drawing.heightMm.toFixed(0)} mm</span>{/if}
      </p>
      {#each drawing?.warnings ?? [] as w}<p class="small accent">{w}</p>{/each}
    {/if}
    {#if job}
      <table class="stats small">
        <tbody>
          <tr><td>Strokes</td><td class="mono">{job.strokes.length.toLocaleString()}</td></tr>
          <tr><td>Pen down</td><td class="mono">{fmtLen(job.drawLen)}</td></tr>
          <tr><td>Pen up</td><td class="mono">{fmtLen(job.travelLen)}</td></tr>
          <tr><td>Time</td><td class="mono">{fmtTime(job.duration)}</td></tr>
        </tbody>
      </table>
      {#if S.laidOut && S.laidOut.clipped > 0}
        <p class="small accent">{S.laidOut.clipped} stroke(s) cross the paper edge and were clipped.</p>
      {/if}
    {/if}

    <fieldset disabled={S.locked}>
      <!-- Page -->
      <h2>Page</h2>
      <div class="grid2">
        <label class="sel">
          <span>Paper</span>
          <select value={S.opts.pageName} onchange={(e) => S.setPage((e.target as HTMLSelectElement).value)}>
            {#each Object.keys(PAGE_SIZES) as n}<option value={n}>{n}</option>{/each}
            <option value="Custom">Custom</option>
          </select>
        </label>
        <label class="check"><input type="checkbox" checked={S.opts.landscape} onchange={(e) => S.setLandscape((e.target as HTMLInputElement).checked)} /> Landscape</label>
      </div>
      {#if S.opts.pageName === "Custom"}
        <Num label="Width" bind:value={S.layout.pageW} unit="mm" min={10} step={1} />
        <Num label="Height" bind:value={S.layout.pageH} unit="mm" min={10} step={1} />
      {/if}
      <label class="sel">
        <span>Placement</span>
        <select bind:value={S.layout.fit}>
          <option value="original">As in the SVG</option>
          <option value="center">Centred, actual size</option>
          <option value="fit">Fit inside margins</option>
        </select>
      </label>
      {#if S.layout.fit !== "fit"}
        <Num label="Scale" unit="%" min={1} max={1000} step={1}
          bind:value={() => Math.round(S.layout.scale * 1000) / 10, (v) => (S.layout.scale = v / 100)} />
      {/if}
      <Num label="Margin" bind:value={S.layout.margin} unit="mm" min={0} step={1} />
      <label class="sel">
        <span>Rotate</span>
        <select bind:value={S.layout.rotate}>
          <option value={0}>0°</option>
          <option value={90}>90°</option>
          <option value={180}>180°</option>
          <option value={270}>270°</option>
        </select>
      </label>
      <label class="check"><input type="checkbox" bind:checked={S.layout.clip} /> Clip to paper</label>
      <details>
        <summary class="small">Paper position on the plotter</summary>
        <p class="small muted">Distance from the pen's home position to the paper's top-left corner.</p>
        <Num label="Offset X" bind:value={S.layout.offsetX} unit="mm" step={1} />
        <Num label="Offset Y" bind:value={S.layout.offsetY} unit="mm" step={1} />
      </details>
      {#if outOfTravel}
        <p class="small accent">The paper extends past the plotter's travel ({S.machine.travelX}×{S.machine.travelY} mm).</p>
      {/if}

      <!-- Pens -->
      {#if S.groups.length > 1 || S.opts.groupBy !== "auto"}
        <h2>Pens</h2>
        <label class="sel">
          <span>Group by</span>
          <select bind:value={S.opts.groupBy}>
            <option value="auto">Auto ({S.groupBy})</option>
            <option value="layer">Inkscape layer</option>
            <option value="color">Stroke colour</option>
            <option value="none">One pen</option>
          </select>
        </label>
        <ul class="groups">
          {#each S.groups as g, i}
            <li>
              <label class="check">
                <input type="checkbox" checked={!S.opts.disabledGroups.includes(g.key)} onchange={(e) => S.toggleGroup(g.key, (e.target as HTMLInputElement).checked)} />
                <span class="sw" style="background:{g.color || '#111'}"></span>
                <span class="mono muted">{i + 1}</span>
                {S.groupLabel(g.key)}
                <span class="muted small"> · {g.count}</span>
              </label>
            </li>
          {/each}
        </ul>
        {#if S.groups.length > 1}
          <label class="check"><input type="checkbox" bind:checked={S.opts.pauseBetweenGroups} /> Pause to change pen between groups</label>
        {/if}
      {/if}

      <!-- Motion -->
      <h2>Speed</h2>
      <Num label="Drawing" bind:value={S.motion.speedDown} unit="mm/s" min={1} max={200} step={1} />
      <Num label="Travel" bind:value={S.motion.speedUp} unit="mm/s" min={1} max={200} step={1} />
      <details>
        <summary class="small">More motion settings</summary>
        <Num label="Acceleration (drawing)" bind:value={S.motion.accelDown} unit="mm/s²" min={50} max={10000} step={50} />
        <Num label="Acceleration (travel)" bind:value={S.motion.accelUp} unit="mm/s²" min={50} max={10000} step={50} />
        <Num label="Cornering" bind:value={S.motion.cornering} unit="mm" min={0.001} max={1} step={0.005}
          title="Junction deviation. Larger values take corners faster." />
        <Num label="Join gaps under" bind:value={S.motion.joinTol} unit="mm" min={0} max={2} step={0.01} />
        <Num label="Curve tolerance" bind:value={S.opts.tolerance} unit="mm" min={0.002} max={0.5} step={0.005} />
        <label class="check"><input type="checkbox" bind:checked={S.opts.reorder} /> Optimise drawing order</label>
        <label class="check"><input type="checkbox" bind:checked={S.opts.reverse} /> Allow reversing strokes</label>
        <label class="check"><input type="checkbox" bind:checked={S.motion.returnHome} /> Return home when done</label>
        <label class="check"><input type="checkbox" bind:checked={S.opts.showTravel} /> Show pen-up travel</label>
        <button class="link small" onclick={() => (S.motion = { ...DEFAULT_MOTION })}>Reset motion settings</button>
      </details>
    </fieldset>

    <!-- Setup -->
    <h2>Setup</h2>
    <details>
      <summary class="small">Pen height</summary>
      <fieldset disabled={S.plotting}>
        <label class="range"><span>Up</span><input type="range" min="0" max="100" bind:value={S.machine.penUpPct} /><span class="mono">{S.machine.penUpPct}%</span></label>
        <label class="range"><span>Down</span><input type="range" min="0" max="100" bind:value={S.machine.penDownPct} /><span class="mono">{S.machine.penDownPct}%</span></label>
        <div class="row">
          <button disabled={!connected || S.machineBusy} onclick={() => S.testPen(true)}>Test up</button>
          <button disabled={!connected || S.machineBusy} onclick={() => S.testPen(false)}>Test down</button>
        </div>
        <Num label="Raise time (full range)" bind:value={S.machine.penRaiseFullMs} unit="ms" min={0} max={2000} step={10} />
        <Num label="Lower time (full range)" bind:value={S.machine.penLowerFullMs} unit="ms" min={0} max={2000} step={10} />
      </fieldset>
    </details>
    <details>
      <summary class="small">Move the pen</summary>
      <fieldset disabled={S.plotting || !connected}>
        <p class="small muted">
          The spot where the motors are switched on is home (0, 0). Release the motors, slide the carriage to the
          top-left corner, then press <em>Set home here</em>.
        </p>
        <div class="row">
          <button disabled={S.machineBusy} onclick={() => S.release()}>Release motors</button>
          <button disabled={S.machineBusy} onclick={() => S.setHomeHere()}>Set home here</button>
        </div>
        <div class="jog">
          <span></span><button disabled={S.machineBusy} onclick={() => S.jog(0, -jogStep)} aria-label="Up">↑</button><span></span>
          <button disabled={S.machineBusy} onclick={() => S.jog(-jogStep, 0)} aria-label="Left">←</button>
          <select bind:value={jogStep} aria-label="Jog distance">
            <option value={1}>1 mm</option><option value={10}>10 mm</option><option value={50}>50 mm</option>
          </select>
          <button disabled={S.machineBusy} onclick={() => S.jog(jogStep, 0)} aria-label="Right">→</button>
          <span></span><button disabled={S.machineBusy} onclick={() => S.jog(0, jogStep)} aria-label="Down">↓</button><span></span>
        </div>
        <div class="row">
          <button disabled={S.machineBusy} onclick={() => S.pen(true)}>Pen up</button>
          <button disabled={S.machineBusy} onclick={() => S.pen(false)}>Pen down</button>
          <button disabled={S.machineBusy} onclick={() => S.goHome()}>Go home</button>
        </div>
      </fieldset>
    </details>
    <details>
      <summary class="small">Machine &amp; direction check</summary>
      <fieldset disabled={S.plotting}>
        <p class="small muted">
          Jog → 10 mm. The pen should move right; ↓ should move it toward you. If not, flip these until it does.
        </p>
        <label class="check"><input type="checkbox" bind:checked={S.machine.invertX} /> Invert X</label>
        <label class="check"><input type="checkbox" bind:checked={S.machine.invertY} /> Invert Y</label>
        <label class="check"><input type="checkbox" bind:checked={S.machine.swapMotors} /> Swap motors</label>
        <label class="sel">
          <span>Kinematics</span>
          <select bind:value={S.machine.kinematics}><option value="corexy">CoreXY</option><option value="cartesian">Cartesian</option></select>
        </label>
        <Num label="Steps per mm" bind:value={S.machine.stepsPerMm} min={1} max={1000} step={0.01} />
        <Num label="Travel X" bind:value={S.machine.travelX} unit="mm" min={10} step={1} />
        <Num label="Travel Y" bind:value={S.machine.travelY} unit="mm" min={10} step={1} />
        <Num label="Servo 0 %" bind:value={S.machine.servoMin} min={1} max={65535} step={1} />
        <Num label="Servo 100 %" bind:value={S.machine.servoMax} min={1} max={65535} step={1} />
        <button class="link small" onclick={() => (S.machine = { ...DEFAULT_MACHINE })}>Reset machine settings</button>
      </fieldset>
    </details>
    <details>
      <summary class="small">Simulator speed</summary>
      <label class="sel">
        <span>Speed</span>
        <select bind:value={S.opts.simSpeed}>
          <option value={1}>Real time</option><option value={8}>8×</option><option value={32}>32×</option><option value={200}>200×</option>
        </select>
      </label>
      <p class="small muted">Applies the next time you press Simulate.</p>
    </details>
  </aside>

  <footer>
    <Timeline job={S.viewJob} t={S.playhead} disabled={S.locked} onscrub={(t) => (S.playhead = t)} />
    <div class="controls">
      <span class="time mono small">{fmtTime(S.playhead)} <span class="muted">/ {fmtTime(job?.duration ?? 0)}</span></span>

      {#if S.run.state === "penchange"}
        <span class="msg">{S.run.message}</span>
        <button class="primary" onclick={() => S.continueAfterPenChange(true)}>Continue</button>
        <button onclick={() => S.continueAfterPenChange(false)}>Stop here</button>
      {:else if S.plotting}
        <button class="primary" disabled={S.run.state === "pausing"} onclick={() => S.pause()}>Pause</button>
        <span class="msg small muted">{S.run.state === "pausing" ? "Pausing…" : "Plotting — the plotter's button also pauses."}</span>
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
            Move pen to playhead
          </button>
        {/if}
        {#if S.run.message}<span class="msg small {S.run.state === 'error' ? 'accent' : 'muted'}">{S.run.message}</span>{/if}
        {#if !connected && S.doc}<span class="msg small muted">Connect a plotter (or Simulate) to plot.</span>{/if}
      {/if}
    </div>
  </footer>
</div>

<style>
  .app {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 20rem;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-areas: "head head" "stage side" "foot side";
    height: 100vh;
    column-gap: 2rem;
    padding: 1rem 1.5rem 0.75rem;
  }
  .app.drag .stage {
    outline: 1px dashed var(--ink);
    outline-offset: -6px;
  }
  header {
    grid-area: head;
    display: flex;
    align-items: baseline;
    gap: 1.5rem;
    border-bottom: 1px solid var(--rule);
    padding-bottom: 0.5rem;
  }
  h1 {
    font-size: var(--f2);
  }
  .status {
    margin: 0;
  }
  .dot {
    display: inline-block;
    width: 0.5em;
    height: 0.5em;
    border-radius: 50%;
    border: 1px solid var(--muted);
    margin-right: 0.3em;
  }
  .dot.on {
    background: var(--ink);
    border-color: var(--ink);
  }
  .stage {
    grid-area: stage;
    position: relative;
    min-height: 0;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }
  .empty p {
    margin: 0.3em;
    pointer-events: auto;
  }
  .error {
    position: absolute;
    top: 0.5rem;
    left: 0.5rem;
    margin: 0;
  }
  aside {
    grid-area: side;
    overflow-y: auto;
    padding: 0.75rem 0.25rem 2rem 0;
    font-size: var(--f-1);
  }
  aside :global(label) {
    display: block;
    margin: 0.2em 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4em;
    align-items: baseline;
    margin: 0.3em 0;
  }
  .grid2 {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.5em;
    align-items: baseline;
  }
  .sel {
    display: grid !important;
    grid-template-columns: 1fr auto;
    align-items: baseline;
    gap: 0.5em;
  }
  .check {
    display: flex !important;
    gap: 0.4em;
    align-items: baseline;
  }
  .range {
    display: grid !important;
    grid-template-columns: 3em 1fr 3em;
    gap: 0.5em;
    align-items: center;
  }
  .range .mono {
    text-align: right;
  }
  .stats {
    border-collapse: collapse;
    margin: 0.3em 0;
  }
  .stats td {
    padding: 0 1.2em 0 0;
  }
  .stats td.mono {
    text-align: right;
  }
  .docname {
    font-style: italic;
  }
  .groups {
    list-style: none;
    padding: 0;
    margin: 0.3em 0;
  }
  .sw {
    display: inline-block;
    width: 0.8em;
    height: 0.8em;
    border-radius: 50%;
    align-self: center;
  }
  .jog {
    display: grid;
    grid-template-columns: repeat(3, 4.5em);
    gap: 0.3em;
    margin: 0.5em 0;
    justify-items: stretch;
  }
  footer {
    grid-area: foot;
    border-top: 1px solid var(--rule);
    padding-top: 0.5rem;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.6em;
    margin-top: 0.4rem;
  }
  .time {
    min-width: 8.5em;
  }
  .msg {
    margin-left: 0.4em;
  }
  @media (max-width: 800px) {
    .app {
      grid-template-columns: 1fr;
      grid-template-rows: auto 60vh auto auto;
      grid-template-areas: "head" "stage" "foot" "side";
      height: auto;
    }
  }
</style>
