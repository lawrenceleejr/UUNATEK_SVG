<script lang="ts">
  /** First-run setup: pen height, home, motor directions, scale. */
  import { onMount } from "svelte";
  import type { Dir } from "../core/machine";
  import type { Session } from "./session.svelte";
  import Slider from "./Slider.svelte";

  let { S }: { S: Session } = $props();

  // A native modal dialog: Escape closes it and focus stays inside.
  let dialog: HTMLDialogElement;
  onMount(() => dialog.showModal());

  const STEPS = ["Pen", "Home", "Directions", "Scale", "Done"];
  let step = $state(0);
  let busy = $state(false);
  let note = $state("");

  // Directions
  let phase = $state<"start" | "askX" | "askY" | "verify" | "ok">("start");
  let dirX = $state<Dir | null>(null);

  // Scale
  const SQUARE = 50;
  let drawn = $state(false);
  let measured = $state(SQUARE);

  const connected = $derived(S.conn.state === "ready");

  async function act(fn: () => Promise<unknown>) {
    busy = true;
    note = "";
    try {
      await fn();
    } catch (e) {
      note = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  const startDirections = () =>
    act(async () => {
      S.resetDirections();
      await S.jog(20, 0);
      phase = "askX";
    });

  const answerX = (d: Dir) =>
    act(async () => {
      dirX = d;
      await S.jog(-20, 0);
      await S.jog(0, 20);
      phase = "askY";
    });

  const answerY = (d: Dir) =>
    act(async () => {
      await S.jog(0, -20);
      if (!dirX || !S.applyDirections(dirX, d)) {
        note = "Those two directions don't fit together. Let's try again.";
        phase = "start";
        return;
      }
      await S.jog(20, 0);
      await S.jog(0, 20);
      phase = "verify";
    });

  const verify = (ok: boolean) =>
    act(async () => {
      await S.goHome();
      phase = ok ? "ok" : "start";
      if (!ok) note = "No problem. Let's watch it again.";
    });

  const drawSquare = () =>
    act(async () => {
      await S.drawTestSquare(SQUARE);
      drawn = true;
    });

  function applyScale() {
    if (Math.abs(measured - SQUARE) < 0.05) {
      step = 4;
      return;
    }
    if (S.calibrateScale(SQUARE, measured)) {
      note = `Scale corrected to ${S.machine.stepsPerMm} steps/mm.`;
      step = 4;
    } else note = "That's more than 20 % off. Check the measurement (edge to edge, in mm).";
  }

  const arrows: [Dir, string, string][] = [
    ["away", "↑", "Away from me"],
    ["left", "←", "Left"],
    ["right", "→", "Right"],
    ["toward", "↓", "Toward me"],
  ];
</script>

<dialog class="wizard" bind:this={dialog} aria-labelledby="wz-title" onclose={() => (S.wizardOpen = false)}>
    <header>
      <h2 id="wz-title">Set up your iDraw</h2>
      <ol class="steps">
        {#each STEPS as s, i}<li class:on={i === step} class:done={i < step}>{s}</li>{/each}
      </ol>
    </header>

    {#if !connected}
      <p>First plug the plotter in, switch it on and connect to it. Or rehearse the setup with a simulated plotter.</p>
      <div class="row">
        {#if S.serialSupported}<button class="primary" disabled={S.conn.state === "connecting"} onclick={() => S.choosePort(false)}>Connect USB</button>{/if}
        <button disabled={S.conn.state === "connecting"} onclick={() => S.connectSim()}>Simulate</button>
      </div>
      {#if S.portMissing}
        <p class="hint">Not in the list? Check the cable and the power switch, or <button class="link" onclick={() => S.choosePort(true)}>show every USB port</button>.</p>
      {/if}
      {#if S.conn.error}<p class="note">{S.conn.error}</p>{/if}
    {:else if step === 0}
      <p>Put a pen in the holder. Adjust until the pen <em>just</em> touches the paper when down, and clears it when up.</p>
      <Slider label="Pen pressure" bind:value={() => S.pressure, (v) => (S.pressure = v)} min={0} max={100} unit="%" />
      <Slider label="Lift height" bind:value={S.machine.penUpPct} min={0} max={100} unit="%" />
      <div class="row">
        <button disabled={busy} onclick={() => act(() => S.testPen(false))}>Test pen down</button>
        <button disabled={busy} onclick={() => act(() => S.testPen(true))}>Test pen up</button>
      </div>
      <p class="hint">If “down” lifts the pen and “up” lowers it, swap the two servo pulse values under Plotter → Machine &amp; directions afterwards.</p>
    {:else if step === 1}
      <p>
        Home is the corner the pen starts from. Press <em>Release motors</em>, slide the carriage by hand to the
        <strong>back-left corner</strong> (furthest from you, on the left), then press <em>Set home here</em>.
      </p>
      <div class="row">
        <button disabled={busy} onclick={() => act(() => S.pen(true))}>Pen up</button>
        <button disabled={busy} onclick={() => act(() => S.release())}>Release motors</button>
        <button class="primary" disabled={busy} onclick={() => act(() => S.setHomeHere())}>Set home here</button>
      </div>
    {:else if step === 2}
      {#if phase === "start"}
        <p>The pen will lift and move 20 mm, then 20 mm again. Watch which way it goes each time.</p>
        <button class="primary" disabled={busy} onclick={startDirections}>Move the pen</button>
      {:else if phase === "askX" || phase === "askY"}
        <p>Which way did the pen just move{phase === "askY" ? " this time" : ""}?</p>
        <div class="arrows">
          {#each arrows as [d, a, label]}
            <button class="arrow {d}" disabled={busy} aria-label={label} onclick={() => (phase === "askX" ? answerX(d) : answerY(d))}>
              <span>{a}</span><small>{label}</small>
            </button>
          {/each}
        </div>
      {:else if phase === "verify"}
        <p>It should have moved <strong>right</strong>, then <strong>toward you</strong>. Did it?</p>
        <div class="row">
          <button class="primary" disabled={busy} onclick={() => verify(true)}>Yes</button>
          <button disabled={busy} onclick={() => verify(false)}>No</button>
        </div>
      {:else}
        <p>Directions are set. ✓</p>
      {/if}
    {:else if step === 3}
      <p>Put a sheet of paper in. The plotter will draw a {SQUARE} mm square near the home corner.</p>
      <button class="primary" disabled={busy} onclick={drawSquare}>{drawn ? "Draw it again" : "Draw test square"}</button>
      {#if drawn}
        <p>Measure one side with a ruler:</p>
        <label class="measure">
          <input type="number" step="0.1" min="1" bind:value={measured} /> mm
        </label>
        <button disabled={busy} onclick={applyScale}>Use this measurement</button>
      {/if}
    {:else}
      <p>All set. Drop an SVG on the page and press <em>Plot</em>.</p>
      <p class="hint">You can run this again from Plotter → Setup wizard.</p>
    {/if}

    {#if note}<p class="note">{note}</p>{/if}

    <footer>
      <button class="link" onclick={() => S.finishSetup()}>{step === 4 ? "" : "Skip setup"}</button>
      <span class="nav">
        {#if step > 0 && step < 4}<button disabled={busy} onclick={() => (step -= 1)}>Back</button>{/if}
        {#if step < 4}
          <button class="primary" disabled={busy || !connected || (step === 2 && phase !== "ok")} onclick={() => {
            note = "";
            step += 1;
          }}>{step === 3 ? (drawn ? "Skip" : "Skip this step") : "Next"}</button>
        {:else}
          <button class="primary" onclick={() => S.finishSetup()}>Done</button>
        {/if}
      </span>
    </footer>
</dialog>

<style>
  .wizard::backdrop {
    background: rgba(10, 10, 9, 0.72);
  }
  .wizard {
    width: min(34rem, calc(100vw - 2rem));
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 4px;
    padding: 1.5rem 1.75rem 1.25rem;
    font-size: var(--f-1);
  }
  header {
    margin-bottom: 1rem;
  }
  h2 {
    font-family: var(--serif);
    font-size: var(--f2);
    font-weight: 400;
    letter-spacing: 0;
    text-transform: none;
    color: var(--text);
    margin: 0 0 0.75rem;
  }
  .steps {
    display: flex;
    gap: 1.2rem;
    list-style: none;
    padding: 0;
    margin: 0;
    font-size: var(--f-2);
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .steps li.done {
    color: var(--muted);
  }
  .steps li.on {
    color: var(--text);
    border-bottom: 1px solid var(--accent);
  }
  p {
    line-height: 1.55;
  }
  .hint {
    color: var(--muted);
    font-size: var(--f-2);
  }
  .hint .link {
    font-size: inherit;
  }
  .note {
    color: var(--accent);
  }
  .row {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
    margin: 0.75rem 0;
  }
  .arrows {
    display: grid;
    grid-template-columns: repeat(3, 6.5rem);
    grid-template-areas: ". away ." "left . right" ". toward .";
    gap: 0.4rem;
    justify-content: center;
    margin: 1rem 0;
  }
  .arrow {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 0.4rem;
  }
  .arrow span {
    font-size: var(--f2);
    line-height: 1;
  }
  .arrow small {
    color: var(--muted);
    font-size: var(--f-2);
  }
  .arrow.away { grid-area: away; }
  .arrow.left { grid-area: left; }
  .arrow.right { grid-area: right; }
  .arrow.toward { grid-area: toward; }
  .measure input {
    width: 5em;
    font-size: var(--f1);
  }
  footer {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-top: 1.25rem;
    padding-top: 0.9rem;
    border-top: 1px solid var(--rule);
  }
  .nav {
    display: flex;
    gap: 0.5rem;
  }
</style>
