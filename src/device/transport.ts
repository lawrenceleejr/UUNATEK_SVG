/** Byte-stream transports (Web Serial, virtual EBB) with a shared line reader. */

export interface Transport {
  readonly kind: "webserial" | "sim";
  readonly label: string;
  open(): Promise<void>;
  close(): Promise<void>;
  write(text: string): Promise<void>;
  /** Next non-empty response line. Rejects on timeout or disconnect. */
  readLine(timeoutMs: number): Promise<string>;
  /** Drop any buffered input. */
  flush(): void;
  /** Called once if the device goes away. */
  onDisconnect?: (err?: unknown) => void;
}

export class TimeoutError extends Error {
  constructor(what: string) {
    super(`Timed out waiting for the plotter (${what}).`);
  }
}

/** Splits incoming text on CR/LF, queues lines, and hands them to waiting readers. */
export class LineBuffer {
  private partial = "";
  private lines: string[] = [];
  private waiters: { resolve: (s: string) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  private closedErr: unknown = null;

  push(text: string) {
    this.partial += text;
    const parts = this.partial.split(/[\r\n]+/);
    this.partial = parts.pop() ?? "";
    for (const p of parts) {
      const line = p.trim();
      if (!line) continue;
      const w = this.waiters.shift();
      if (w) {
        clearTimeout(w.timer);
        w.resolve(line);
      } else this.lines.push(line);
    }
  }

  next(timeoutMs: number, what = "response"): Promise<string> {
    const l = this.lines.shift();
    if (l !== undefined) return Promise.resolve(l);
    if (this.closedErr) return Promise.reject(this.closedErr);
    return new Promise((resolve, reject) => {
      const w = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const i = this.waiters.indexOf(w);
          if (i >= 0) this.waiters.splice(i, 1);
          reject(new TimeoutError(what));
        }, timeoutMs),
      };
      this.waiters.push(w);
    });
  }

  clear() {
    this.lines = [];
    this.partial = "";
  }

  fail(err: unknown) {
    this.closedErr = err;
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  reset() {
    this.closedErr = null;
    this.clear();
  }
}
