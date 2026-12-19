/** Request/response layer for the EBB legacy protocol. */
import type { Transport } from "./transport";

export class EBBError extends Error {}

export class EBB {
  private lock: Promise<unknown> = Promise.resolve();
  constructor(readonly t: Transport) {}

  /** Serialise access so replies are never interleaved. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private check(line: string): string {
    if (line.startsWith("!")) throw new EBBError(`Plotter error: ${line}`);
    return line;
  }

  /** Send a command that answers "OK". */
  cmd(c: string, timeoutMs = 15000): Promise<void> {
    return this.exclusive(async () => {
      await this.t.write(c);
      const l = this.check(await this.t.readLine(timeoutMs));
      if (l !== "OK") {
        // Some firmware echoes a data line first; accept a following OK.
        const l2 = this.check(await this.t.readLine(timeoutMs));
        if (l2 !== "OK") throw new EBBError(`Unexpected reply to ${c}: ${l} / ${l2}`);
      }
    });
  }

  /** Query that answers a single line (V, QM). */
  line(c: string, timeoutMs = 3000): Promise<string> {
    return this.exclusive(async () => {
      await this.t.write(c);
      return this.check(await this.t.readLine(timeoutMs));
    });
  }

  /** Query that answers a data line followed by OK (QS, QB, ES). */
  dataOk(c: string, timeoutMs = 3000): Promise<string> {
    return this.exclusive(async () => {
      await this.t.write(c);
      const data = this.check(await this.t.readLine(timeoutMs));
      const ok = this.check(await this.t.readLine(timeoutMs));
      if (ok !== "OK") throw new EBBError(`Unexpected reply to ${c}: ${data} / ${ok}`);
      return data;
    });
  }

  async version(): Promise<string> {
    // Clear any boot noise, then ask twice if the first reply is garbage.
    this.t.flush();
    let v = await this.line("V");
    if (!/EBB|Firmware/i.test(v)) v = await this.line("V");
    return v;
  }

  async motorsBusy(): Promise<boolean> {
    const l = await this.line("QM");
    const f = l.split(",").slice(1).map(Number);
    return f.some((x) => x === 1);
  }

  async steps(): Promise<[number, number]> {
    const d = await this.dataOk("QS");
    const [a, b] = d.split(",").map(Number);
    return [a, b];
  }

  async buttonPressed(): Promise<boolean> {
    return (await this.dataOk("QB")).trim() === "1";
  }
}

/** "EBBv13_and_above EB Firmware Version 2.8.1" → "2.8.1" */
export function parseFirmware(v: string): string | null {
  const m = /Version\s+([\d.]+)/i.exec(v);
  return m ? m[1] : null;
}
