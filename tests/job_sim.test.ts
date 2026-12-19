import { describe, expect, it } from "vitest";
import { dist, type Pt, type Stroke } from "../src/core/geom";
import { buildJob, cmdIndexAtTime, mapBack, positionAtTime, progressAt, remainderFrom, timeAt } from "../src/core/job";
import { DEFAULT_MACHINE, DEFAULT_MOTION, fromSteps, solveDirections, toSteps, type MachineConfig } from "../src/core/machine";
import { orderStrokes } from "../src/core/optimize";
import { Plotter } from "../src/device/plotter";
import { SimTransport } from "../src/device/sim";

const M = DEFAULT_MACHINE;
const MO = DEFAULT_MOTION;
const S = (pts: [number, number][], layer = ""): Stroke => ({ pts: pts.map(([x, y]) => ({ x, y })), layer, color: "" });

function circle(cx: number, cy: number, r: number, n = 180): Stroke {
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) pts.push([cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
  return S(pts);
}

function drawing(): Stroke[] {
  return [S([[10, 10], [60, 10], [60, 60], [10, 60], [10, 10]]), circle(100, 50, 20), S([[150, 20], [180, 80]])];
}

/** Pen-down length actually drawn by the simulated plotter, mm. */
function simDrawn(sim: SimTransport, m: MachineConfig = M): number {
  let L = 0;
  for (const mv of sim.moves) if (mv.penDown) L += dist(fromSteps(...mv.from, m), fromSteps(...mv.to, m));
  return L;
}

async function connect(speed = Infinity) {
  const sim = new SimTransport({ speed });
  await sim.open();
  const p = new Plotter(sim, M);
  await p.init();
  return { sim, p };
}

describe("kinematics", () => {
  it("CoreXY steps round-trip for every orientation flag", () => {
    for (const invertX of [false, true])
      for (const invertY of [false, true])
        for (const swapMotors of [false, true]) {
          const m = { ...M, invertX, invertY, swapMotors };
          const p: Pt = { x: 12.5, y: -3.25 };
          const [a, b] = toSteps(p, m);
          const q = fromSteps(a, b, m);
          expect(q.x).toBeCloseTo(p.x, 6);
          expect(q.y).toBeCloseTo(p.y, 6);
        }
  });
  it("pure X move drives both CoreXY motors equally", () => {
    expect(toSteps({ x: 10, y: 0 }, M)).toEqual([800, 800]);
    expect(toSteps({ x: 0, y: 10 }, M)).toEqual([800, -800]);
  });
});

describe("job planning", () => {
  const ord = orderStrokes(drawing(), { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none" });
  const job = buildJob(ord, M, MO);

  it("respects the 25 kHz step-rate limit and positive durations", () => {
    for (const c of job.cmds)
      if (c.kind === "move") {
        const [, ms, a, b] = c.text.split(",").map(Number);
        expect(ms).toBeGreaterThanOrEqual(1);
        expect(Math.abs(a) / ms).toBeLessThanOrEqual(25);
        expect(Math.abs(b) / ms).toBeLessThanOrEqual(25);
      }
  });

  it("has monotonic times and (stroke, s) progress", () => {
    for (let i = 1; i < job.cmds.length; i++) {
      const a = job.cmds[i - 1];
      const b = job.cmds[i];
      expect(b.t0).toBeCloseTo(a.t1, 9);
      expect(b.stroke > a.stroke || (b.stroke === a.stroke && b.s >= a.s - 1e-9)).toBe(true);
    }
    expect(job.cmds.at(-1)!.t1).toBeCloseTo(job.duration);
  });

  it("does not exceed the drawing speed by more than rounding", () => {
    for (const c of job.cmds)
      if (c.kind === "move" && c.down) {
        const prev = job.cmds[job.cmds.indexOf(c) - 1];
        const v = dist(prev, c) / (c.t1 - c.t0);
        expect(v).toBeLessThan(MO.speedDown * 1.15 + 1);
      }
  });

  it("estimates a sensible duration", () => {
    const minimum = job.drawLen / MO.speedDown + job.travelLen / MO.speedUp;
    expect(job.duration).toBeGreaterThan(minimum);
    expect(job.duration).toBeLessThan(minimum * 2 + 5);
  });

  it("timeline lookups agree", () => {
    const t = job.duration * 0.4;
    const i = cmdIndexAtTime(job, t);
    expect(job.cmds[i].t1).toBeLessThanOrEqual(t);
    expect(job.cmds[i + 1].t1).toBeGreaterThan(t);
    const pr = progressAt(job, i);
    expect(timeAt(job, pr.stroke, pr.s)).toBeLessThanOrEqual(job.cmds[i].t1 + 1e-9);
    const pos = positionAtTime(job, job.duration + 1);
    expect(pos.pt.x).toBeCloseTo(0);
  });

  it("inserts pen-change pauses between groups", () => {
    const o = orderStrokes(
      [S([[0, 0], [10, 0]], "black"), S([[0, 5], [10, 5]], "red")],
      { x: 0, y: 0 },
      { reorder: true, allowReverse: true, groupBy: "layer" },
    );
    const j = buildJob(o, M, MO);
    const pauses = j.cmds.filter((c) => c.kind === "pause");
    expect(pauses).toHaveLength(1);
    expect(pauses[0].message).toMatch(/red/);
    // pen is up at the pause
    expect(pauses[0].down).toBe(false);
  });

  it("joins touching strokes without lifting the pen", () => {
    const o = { strokes: [S([[0, 0], [10, 0]]), S([[10, 0], [10, 10]])], group: ["", ""] };
    const j = buildJob(o, M, MO);
    expect(j.cmds.filter((c) => c.kind === "pen")).toHaveLength(2); // one down, one up
  });
});

describe("plotting on the simulated EBB", () => {
  const ord = orderStrokes(drawing(), { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none" });
  const job = buildJob(ord, M, MO);

  it("draws the whole job and returns home", async () => {
    const { sim, p } = await connect();
    const r = await p.run(job);
    expect(r.status).toBe("done");
    expect(sim.steps).toEqual([0, 0]);
    expect(sim.penDown).toBe(false);
    expect(simDrawn(sim)).toBeCloseTo(job.drawLen, 0);
    expect(sim.log[0]).toBe("V");
    expect(sim.log).toContain("EM,1,1");
  });

  it("pauses at an exact point and resumes to complete the drawing", async () => {
    const { sim, p } = await connect();
    let n = 0;
    const r1 = await p.run(job, { shouldPause: () => ++n > Math.floor(job.cmds.length / 2) });
    expect(r1.status).toBe("paused");
    if (r1.status !== "paused") return;
    expect(sim.penDown).toBe(false);
    const at = job.cmds[r1.lastIdx];
    expect(fromSteps(...sim.steps, M).x).toBeCloseTo(at.x, 1);

    const pr = progressAt(job, r1.lastIdx);
    const rem = remainderFrom(job, pr.stroke, pr.s);
    const job2 = buildJob(rem.ord, M, MO, { start: p.pos });
    // the remainder's first stroke maps back to where we stopped
    const back = mapBack(0, 0, rem.strokeOffset, rem.sOffset);
    expect(back.stroke).toBe(pr.stroke);
    const r2 = await p.run(job2);
    expect(r2.status).toBe("done");
    expect(simDrawn(sim)).toBeCloseTo(job.drawLen, 0);
    expect(sim.steps).toEqual([0, 0]);
  });

  it("start-from-here plots only the rest", async () => {
    const { sim, p } = await connect();
    const t = job.duration * 0.5;
    const pr = progressAt(job, cmdIndexAtTime(job, t));
    const rem = remainderFrom(job, pr.stroke, pr.s);
    const r = await p.run(buildJob(rem.ord, M, MO, { start: p.pos }));
    expect(r.status).toBe("done");
    const drawn = simDrawn(sim);
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(job.drawLen);
  });

  it("pauses when the plotter's button is pressed", async () => {
    const { sim, p } = await connect();
    let n = 0;
    const r = await p.run(job, {
      buttonEvery: 5,
      onProgress: () => {
        if (++n === 12) sim.buttonPressed = true;
      },
    });
    expect(r.status).toBe("paused");
    if (r.status === "paused") expect(r.reason).toBe("button");
  });

  it("reports an error with progress when unplugged", async () => {
    const { sim, p } = await connect();
    let n = 0;
    const r = await p.run(job, {
      onProgress: () => {
        if (++n === 20) sim.unplug();
      },
    });
    expect(r.status).toBe("error");
    if (r.status === "error") expect(r.lastIdx).toBe(19);
  });

  it("models FIFO back-pressure in real time", async () => {
    const { p } = await connect(50); // 50× speed
    const short = buildJob({ strokes: [S([[0, 0], [20, 0]])], group: [""] }, M, MO);
    const t0 = performance.now();
    const r = await p.run(short);
    const elapsed = (performance.now() - t0) / 1000;
    expect(r.status).toBe("done");
    expect(elapsed).toBeGreaterThan((short.duration / 50) * 0.6);
  });

  it("jogs relative to the tracked position", async () => {
    const { sim, p } = await connect();
    await p.jog(10, 0, MO);
    await p.jog(0, 5, MO);
    expect(fromSteps(...sim.steps, M)).toEqual({ x: 10, y: 5 });
    expect(p.pos).toEqual({ x: 10, y: 5 });
  });
});

describe("audit regressions", () => {
  it("sends current servo heights and lifts the pen at the start of every run", async () => {
    const { sim, p } = await connect();
    p.machine = { ...M, penDownPct: 10 };
    const j = buildJob({ strokes: [S([[0, 0], [5, 0]])], group: [""] }, p.machine, MO);
    sim.log.length = 0;
    await p.run(j);
    const i4 = sim.log.findIndex((l) => l.startsWith("SC,5,"));
    const iUp = sim.log.findIndex((l) => l.startsWith("SP,1"));
    const iMove = sim.log.findIndex((l) => l.startsWith("SM,"));
    expect(sim.log[i4]).toBe(`SC,5,${Math.round(M.servoMin + (M.servoMax - M.servoMin) * 0.1)}`);
    expect(i4).toBeLessThan(iMove);
    expect(iUp).toBeLessThan(iMove);
  });

  it("rejects a board that is not an EBB", async () => {
    const sim = new SimTransport({ firmware: "Grbl 1.1h ['$' for help]" });
    await sim.open();
    await expect(new Plotter(sim, M).init()).rejects.toThrow(/EBB/);
  });
});

describe("per-pen settings", () => {
  it("switches servo pressure and speed between groups", async () => {
    const o = orderStrokes(
      [S([[0, 0], [50, 0]], "fine"), S([[0, 10], [50, 10]], "brush")],
      { x: 0, y: 0 },
      { reorder: true, allowReverse: true, groupBy: "layer" },
    );
    const cfg = (g: string) =>
      g === "brush"
        ? { machine: { ...M, penDownPct: 15 }, motion: { ...MO, speedDown: 10 } }
        : { machine: M, motion: MO };
    const j = buildJob(o, M, MO, { groupConfig: cfg });
    const configs = j.cmds.filter((c) => c.kind === "config");
    expect(configs.map((c) => c.text)).toEqual([`SC,5,${Math.round(M.servoMin + (M.servoMax - M.servoMin) * 0.15)}`]);
    // the brush stroke is drawn 4× slower
    const drawTime = (stroke: number) =>
      j.cmds.filter((c) => c.kind === "move" && c.down && c.stroke === stroke).reduce((a, c) => a + c.t1 - c.t0, 0);
    expect(drawTime(1) / drawTime(0)).toBeGreaterThan(3);
    // config comes after the pen is lifted and before the brush stroke's pen-down
    const iCfg = j.cmds.indexOf(configs[0]);
    expect(j.cmds[iCfg - 1].kind === "pause" || !j.cmds[iCfg - 1].down).toBe(true);

    const { sim, p } = await connect();
    const r = await p.run(j, { onPenChange: async () => true });
    expect(r.status).toBe("done");
    expect(sim.servo.down).toBe(Math.round(M.servoMin + (M.servoMax - M.servoMin) * 0.15));
  });

  it("expands passes per group", async () => {
    const { expandPasses } = await import("../src/core/optimize");
    const o = expandPasses({ strokes: [S([[0, 0], [1, 0]], "a"), S([[0, 1], [1, 1]], "b")], group: ["a", "b"] }, (g) => (g === "b" ? 3 : 1));
    expect(o.group).toEqual(["a", "b", "b", "b"]);
  });
});

describe("direction calibration", () => {
  // A pretend machine: physical motion = Mphys · (motor-space x, y) for each kind of wiring.
  const machines: [string, (x: number, y: number) => [number, number]][] = [
    ["normal", (x, y) => [x, y]],
    ["x reversed", (x, y) => [-x, y]],
    ["axes exchanged", (x, y) => [y, x]],
    ["exchanged + flipped", (x, y) => [-y, x]],
    ["both reversed", (x, y) => [-x, -y]],
  ];
  const dirOf = ([x, y]: [number, number]) => (x > 0 ? "right" : x < 0 ? "left" : y > 0 ? "toward" : "away") as never;
  for (const [name, phys] of machines)
    it(`fixes a ${name} machine`, () => {
      const base = { ...M, invertX: false, invertY: false, swapAxes: false, swapMotors: false, kinematics: "cartesian" as const };
      const observe = (p: Pt, m: typeof base) => {
        const [a, b] = toSteps(p, m);
        return phys(a / m.stepsPerMm, b / m.stepsPerMm);
      };
      const fix = solveDirections(dirOf(observe({ x: 10, y: 0 }, base)), dirOf(observe({ x: 0, y: 10 }, base)));
      expect(fix).not.toBeNull();
      const m = { ...base, ...fix! };
      expect(observe({ x: 10, y: 0 }, m)).toEqual([10, 0]);
      expect(observe({ x: 0, y: 10 }, m)).toEqual([0, 10]);
      // round trip still holds with the new flags
      const q = fromSteps(...toSteps({ x: 3, y: -7 }, m), m);
      expect(q.x).toBeCloseTo(3);
      expect(q.y).toBeCloseTo(-7);
    });
  it("rejects inconsistent answers", () => expect(solveDirections("right", "left")).toBeNull());
});

describe("firmware acceleration (LM)", () => {
  const MO_LM = { ...MO, firmwareAccel: true };
  const ord = orderStrokes(drawing(), { x: 0, y: 0 }, { reorder: true, allowReverse: true, groupBy: "none" });
  const jobLM = buildJob(ord, M, MO_LM);
  const jobSM = buildJob(ord, M, MO);

  it("uses LM for most moves and keeps the same plan", () => {
    const moves = jobLM.cmds.filter((c) => c.kind === "move");
    const lm = moves.filter((c) => c.text.startsWith("LM,"));
    expect(lm.length / moves.length).toBeGreaterThan(0.9);
    expect(jobLM.drawLen).toBeCloseTo(jobSM.drawLen);
    expect(Math.abs(jobLM.duration - jobSM.duration) / jobSM.duration).toBeLessThan(0.05);
  });

  it("every LM move finishes, in about its planned time, ending exactly where planned", async () => {
    const { sim, p } = await connect();
    const r = await p.run(jobLM);
    expect(r.status).toBe("done");
    expect(sim.steps).toEqual([0, 0]);
    expect(simDrawn(sim)).toBeCloseTo(jobLM.drawLen, 0);
    // simulated LM timing vs plan
    const planned = jobLM.cmds.filter((c) => c.text.startsWith("LM,")).map((c) => (c.t1 - c.t0) * 1000);
    expect(sim.lmMs).toHaveLength(planned.length);
    let worst = 0;
    sim.lmMs.forEach((ms, i) => (worst = Math.max(worst, Math.abs(ms - planned[i]) / planned[i])));
    expect(worst).toBeLessThan(0.15);
    const total = sim.lmMs.reduce((a, b) => a + b, 0);
    const plannedTotal = planned.reduce((a, b) => a + b, 0);
    expect(Math.abs(total - plannedTotal) / plannedTotal).toBeLessThan(0.02);
  });

  it("starts from rest and ramps without stalling on short and long moves", async () => {
    const { lmMove } = await import("../src/core/machine");
    for (const [d1, d2, ms, vs, ve] of [
      [800, 800, 300, 0, 0],
      [1, 0, 30, 0, 0],
      [3, -2, 5, 0, 40],
      [-1200, 0, 100, 40, 0],
      [500, 37, 25, 40, 40],
    ] as const) {
      const cmd = lmMove(d1, d2, ms, vs, ve, 24000);
      expect(cmd).not.toBeNull();
      const sim = new SimTransport();
      await sim.open();
      const p = new Plotter(sim, M);
      await p.init();
      await p.ebb.cmd(cmd!);
      expect(sim.steps).toEqual([d1, d2]);
      expect(sim.lmMs[0]).toBeLessThan(ms * 1.5 + 5);
    }
  });
});

it("refuses LM moves that would exceed the step-rate limit (falls back to SM)", async () => {
  const { lmMove } = await import("../src/core/machine");
  expect(lmMove(-2400, 0, 100, 40, 0, 24000)).toBeNull();
});
