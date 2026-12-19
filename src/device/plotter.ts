/** High-level plotter control: setup, manual moves, and running a Job with pause/resume. */
import type { Pt } from "../core/geom";
import { buildJob, type Job } from "../core/job";
import { ebb, penDelay, supportsLM, type MachineConfig, type MotionSettings } from "../core/machine";
import { EBB, EBBError, parseFirmware } from "./ebb";
import type { Transport } from "./transport";

export type RunResult =
  | { status: "done" }
  | { status: "paused"; lastIdx: number; reason: "user" | "button" | "pen-change" }
  | { status: "error"; lastIdx: number; error: unknown };

export interface RunHooks {
  /** Command `idx` has been accepted by the plotter. */
  onProgress?: (idx: number) => void;
  /** Return true to pause after the current command. */
  shouldPause?: () => boolean;
  /** A pen-change pause was reached; resolve true to continue, false to stop here. */
  onPenChange?: (message: string, idx: number) => Promise<boolean>;
  /** Poll the plotter's physical button every N commands (0 = never). */
  buttonEvery?: number;
}

export class Plotter {
  readonly ebb: EBB;
  firmware = "";
  version = "";
  /** Tracked pen position, mm from home. */
  pos: Pt = { x: 0, y: 0 };
  /**
   * Motors hold position. When released, the carriage can be pushed by hand; the
   * spot where they are next engaged becomes home (0, 0).
   */
  engaged = false;
  penIsUp = true;
  busy = false;

  constructor(
    readonly transport: Transport,
    public machine: MachineConfig,
  ) {
    this.ebb = new EBB(transport);
  }

  /** Handshake and configure. The current carriage position becomes home (0, 0). */
  async init(): Promise<void> {
    this.version = await this.ebb.version();
    if (!/EBB|EiBot|Firmware Version/i.test(this.version)) {
      throw new Error(
        `This board doesn't answer like an EBB (AxiDraw-protocol) controller. It replied “${this.version.slice(0, 60)}”. ` +
          `The iDraw H SE uses EBB firmware; GRBL-based iDraw models (2.0, H) aren't supported yet.`,
      );
    }
    this.firmware = parseFirmware(this.version) ?? "?";
    await this.applyServo();
    await this.ebb.cmd(ebb.pen(true, penDelay(true, this.machine)));
    this.penIsUp = true;
  }

  async applyServo() {
    for (const c of ebb.servoSetup(this.machine)) await this.ebb.cmd(c);
  }

  /** Enable motors; this zeroes the step counters, so the carriage position becomes home. */
  async engage() {
    await this.ebb.cmd(ebb.enableMotors());
    this.pos = { x: 0, y: 0 };
    this.engaged = true;
  }

  async release() {
    await this.waitIdle();
    await this.ebb.cmd(ebb.disableMotors());
    this.pos = { x: 0, y: 0 };
    this.engaged = false;
  }

  async pen(up: boolean) {
    await this.ebb.cmd(ebb.pen(up, penDelay(up, this.machine)));
    this.penIsUp = up;
  }

  /** Re-send servo positions and move the pen so the user sees the new height. */
  async previewPenHeight(up: boolean) {
    await this.applyServo();
    await this.ebb.cmd(ebb.pen(!up, 1));
    await this.ebb.cmd(ebb.pen(up, penDelay(up, this.machine)));
    this.penIsUp = up;
  }

  /** Firmware without QM (very old EBB): fall back to a fixed wait. */
  private noQM = false;

  async waitIdle(timeoutMs = 120000) {
    const t0 = Date.now();
    for (;;) {
      if (this.noQM) {
        await new Promise((r) => setTimeout(r, 1500));
        return;
      }
      let busy: boolean;
      try {
        busy = await this.ebb.motorsBusy();
      } catch (e) {
        if (e instanceof EBBError) {
          this.noQM = true;
          continue;
        }
        throw e;
      }
      if (!busy) return;
      if (Date.now() - t0 > timeoutMs) throw new Error("Plotter did not finish moving.");
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** Pen-up travel to an absolute point (mm from home). */
  async moveTo(p: Pt, motion: MotionSettings) {
    if (!this.engaged) await this.engage();
    if (!this.penIsUp) await this.pen(true);
    const job = buildJob(
      { strokes: [], group: [] },
      this.machine,
      { ...motion, returnHome: true, firmwareAccel: motion.firmwareAccel && supportsLM(this.firmware) },
      { start: this.pos, home: p },
    );
    for (const c of job.cmds) if (c.kind === "move") await this.ebb.cmd(c.text);
    this.pos = { ...p };
  }

  async jog(dx: number, dy: number, motion: MotionSettings) {
    if (!this.engaged) await this.engage();
    await this.moveTo({ x: this.pos.x + dx, y: this.pos.y + dy }, motion);
  }

  /**
   * Stream a job. Starts with the pen up at `job.start` (which should equal `this.pos`).
   * Pausing waits for queued motion to finish so the pen position is exact.
   */
  async run(job: Job, hooks: RunHooks = {}): Promise<RunResult> {
    if (this.busy) throw new Error("Plotter is busy.");
    this.busy = true;
    let last = -1;
    const every = hooks.buttonEvery ?? 25;
    try {
      if (!this.engaged) await this.engage();
      // Servo heights may have changed since connect (pressure / lift sliders).
      await this.applyServo();
      // Always start with the pen up: the servo may have powered down (EBB SR timeout)
      // or been moved by hand since we last knew its state.
      await this.pen(true);
      // QB reports presses since the last query: clear any stale press first.
      if (every > 0) await this.ebb.buttonPressed().catch(() => false);
      for (let i = 0; i < job.cmds.length; i++) {
        let reason: "user" | "button" | null = hooks.shouldPause?.() ? "user" : null;
        if (!reason && every > 0 && i > 0 && i % every === 0 && (await this.ebb.buttonPressed().catch(() => false))) reason = "button";
        if (reason) {
          await this.liftAndSettle();
          return { status: "paused", lastIdx: last, reason };
        }
        const c = job.cmds[i];
        if (c.kind === "pause") {
          await this.waitIdle();
          hooks.onProgress?.(i);
          last = i;
          const go = hooks.onPenChange ? await hooks.onPenChange(c.message ?? "Change pen", i) : true;
          if (!go) return { status: "paused", lastIdx: last, reason: "pen-change" };
          // The user may have bumped the pen holder or the servo may have powered down.
          await this.pen(true);
          continue;
        }
        // Long moves can legitimately block for their full duration plus the queued one.
        await this.ebb.cmd(c.text, 15000 + (c.t1 - c.t0) * 2000);
        last = i;
        this.pos = { x: c.x, y: c.y };
        if (c.kind === "pen") this.penIsUp = !c.down;
        hooks.onProgress?.(i);
      }
      await this.waitIdle();
      return { status: "done" };
    } catch (error) {
      return { status: "error", lastIdx: last, error };
    } finally {
      this.busy = false;
    }
  }

  private async liftAndSettle() {
    await this.ebb.cmd(ebb.pen(true, penDelay(true, this.machine)));
    this.penIsUp = true;
    await this.waitIdle();
  }

  async close() {
    await this.transport.close();
  }
}
