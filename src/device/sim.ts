/**
 * A virtual EiBotBoard. It speaks the legacy EBB protocol, models the 1-deep motion
 * FIFO, and records every motor move so tests and the "Simulate" mode can check
 * exactly what a real plotter would do.
 */
import { LineBuffer, type Transport } from "./transport";

export interface SimMove {
  /** Motor step positions before/after. */
  from: [number, number];
  to: [number, number];
  ms: number;
  penDown: boolean;
}

export interface SimOptions {
  /** Real-time speed factor: 1 = real time, 10 = 10× faster, Infinity = instant. */
  speed?: number;
  firmware?: string;
}

export class SimTransport implements Transport {
  readonly kind = "sim" as const;
  readonly label = "Simulated plotter";
  onDisconnect?: (err?: unknown) => void;
  speed: number;
  firmware: string;

  steps: [number, number] = [0, 0];
  penDown = false;
  motorsOn = false;
  servo = { up: 0, down: 0, rateUp: 0, rateDown: 0 };
  moves: SimMove[] = [];
  log: string[] = [];
  /** Set to make the next QB report a press. */
  buttonPressed = false;

  private buf = new LineBuffer();
  private queue: Promise<void> = Promise.resolve();
  private open_ = false;
  /** Virtual ms timeline: when the queued motion ends. */
  private motionEnd = 0;
  private pendingEnds: number[] = [];
  private t0 = 0;

  constructor(o: SimOptions = {}) {
    this.speed = o.speed ?? Infinity;
    this.firmware = o.firmware ?? "EBBv13_and_above EB Firmware Version 2.8.1";
  }

  /** Virtual time now, ms. */
  private now(): number {
    if (!Number.isFinite(this.speed)) return this.motionEnd; // instant: everything already done
    return (performance.now() - this.t0) * this.speed;
  }

  private async waitUntil(vms: number) {
    if (!Number.isFinite(this.speed)) return;
    const real = (vms - this.now()) / this.speed;
    if (real > 0) await new Promise((r) => setTimeout(r, real));
  }

  async open() {
    this.open_ = true;
    this.buf.reset();
    this.t0 = performance.now();
    this.motionEnd = 0;
    this.pendingEnds = [];
  }

  async close() {
    this.open_ = false;
    this.buf.fail(new Error("Port closed."));
  }

  /** Simulate unplugging the cable. */
  unplug() {
    const err = new Error("The plotter was disconnected.");
    this.open_ = false;
    this.buf.fail(err);
    this.onDisconnect?.(err);
  }

  flush() {
    this.buf.clear();
  }

  readLine(timeoutMs: number) {
    return this.buf.next(timeoutMs);
  }

  async write(text: string) {
    if (!this.open_) throw new Error("Port is not open.");
    for (const line of text.split(/[\r\n]+/)) {
      if (!line.trim()) continue;
      this.queue = this.queue.then(() => this.exec(line.trim()));
    }
    // Like USB, writing returns before the command is processed.
  }

  /** Motion FIFO: one executing + one queued. Blocks (delays the reply) when full. */
  private async enqueueMotion(ms: number) {
    let now = this.now();
    this.pendingEnds = this.pendingEnds.filter((e) => e > now);
    if (this.pendingEnds.length >= 2) {
      await this.waitUntil(this.pendingEnds[0]);
      now = this.now();
      this.pendingEnds = this.pendingEnds.filter((e) => e > now);
    }
    const start = Math.max(now, this.motionEnd);
    this.motionEnd = start + ms;
    this.pendingEnds.push(this.motionEnd);
  }

  /** Durations (ms) of executed LM moves, for tests. */
  lmMs: number[] = [];

  private simulateLM(n: number[]): { ms: number; d: [number, number] } | string {
    const ONE = 2 ** 31;
    let ticks = 0;
    const d: [number, number] = [0, 0];
    let moving = 0;
    for (let ax = 0; ax < 2; ax++) {
      let rate = n[ax * 3] || 0;
      let steps = n[ax * 3 + 1] || 0;
      let acc = n[ax * 3 + 2] || 0;
      let dir = 1;
      if (rate < 0) {
        rate = -rate;
        acc = -acc;
        dir = -1;
      }
      if (steps < 0) {
        steps = -steps;
        dir = -dir;
      }
      if (steps === 0) continue;
      if (rate === 0 && acc === 0) return "!6 Err: Invalid parameter value";
      moving++;
      let r = rate - acc / 2;
      let a = 0;
      let done = 0;
      let t = 0;
      while (done < steps) {
        r += acc;
        if (r <= 0) return `!0 Err: (sim) LM axis ${ax + 1} rate fell to zero with ${steps - done} steps left`;
        a += r;
        if (a >= ONE) {
          done++;
          a -= ONE;
        }
        if (++t > 25000 * 120) return `!0 Err: (sim) LM axis ${ax + 1} would take over two minutes`;
      }
      ticks = Math.max(ticks, t);
      d[ax] = dir * steps;
    }
    if (!moving) return "!6 Err: Invalid parameter value";
    return { ms: ticks * 0.04, d };
  }

  private reply(...lines: string[]) {
    this.buf.push(lines.map((l) => l + "\r\n").join(""));
  }

  private async exec(line: string) {
    if (!this.open_) return;
    this.log.push(line);
    const [cmd, ...a] = line.split(",");
    const n = a.map(Number);
    switch (cmd.toUpperCase()) {
      case "V":
        this.reply(this.firmware);
        return;
      case "SM": {
        const ms = n[0];
        const d1 = n[1] || 0;
        const d2 = n[2] || 0;
        if (!(ms >= 1) || Math.abs(d1) / ms > 25 || Math.abs(d2) / ms > 25) {
          this.reply("!0 Err: <axis1> step rate > 25K steps/second");
          return;
        }
        await this.enqueueMotion(ms);
        const from: [number, number] = [...this.steps];
        this.steps = [this.steps[0] + d1, this.steps[1] + d2];
        if (d1 !== 0 || d2 !== 0) {
          if (!this.motorsOn) this.motorsOn = true;
          this.moves.push({ from, to: [...this.steps], ms, penDown: this.penDown });
        }
        this.reply("OK");
        return;
      }
      case "LM": {
        // Tick-exact model of the documented algorithm (40 µs ticks, 2^31 accumulator).
        const r = this.simulateLM(n);
        if (typeof r === "string") {
          this.reply(r);
          return;
        }
        await this.enqueueMotion(r.ms);
        const from: [number, number] = [...this.steps];
        this.steps = [this.steps[0] + r.d[0], this.steps[1] + r.d[1]];
        this.moves.push({ from, to: [...this.steps], ms: r.ms, penDown: this.penDown });
        this.lmMs.push(r.ms);
        this.reply("OK");
        return;
      }
      case "SP": {
        const up = n[0] === 1 || n[0] === 2 || n[0] === 3;
        await this.enqueueMotion(n[1] || 0);
        this.penDown = !up;
        this.reply("OK");
        return;
      }
      case "SC": {
        if (n[0] === 4) this.servo.up = n[1];
        if (n[0] === 5) this.servo.down = n[1];
        if (n[0] === 11) this.servo.rateUp = n[1];
        if (n[0] === 12) this.servo.rateDown = n[1];
        this.reply("OK");
        return;
      }
      case "EM": {
        await this.enqueueMotion(0);
        this.motorsOn = n[0] > 0;
        this.steps = [0, 0];
        this.reply("OK");
        return;
      }
      case "CS":
        this.steps = [0, 0];
        this.reply("OK");
        return;
      case "QS":
        this.reply(`${this.steps[0]},${this.steps[1]}`, "OK");
        return;
      case "QM": {
        const busy = this.motionEnd > this.now() ? 1 : 0;
        this.buf.push(`QM,${busy},${busy},${busy},${busy}\n\r`);
        return;
      }
      case "QB":
        this.reply(this.buttonPressed ? "1" : "0", "OK");
        this.buttonPressed = false;
        return;
      case "ES": {
        const busy = this.motionEnd > this.now() ? 1 : 0;
        this.motionEnd = this.now();
        this.pendingEnds = [];
        this.reply(String(busy), "OK");
        return;
      }
      case "SR":
      case "R":
        this.reply("OK");
        return;
      default:
        this.reply(`!8 Err: Unknown command '${cmd}:${cmd.charCodeAt(0).toString(16)}'`);
    }
  }
}
