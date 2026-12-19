/** Web Serial transport (Chrome, Edge, Arc, Brave, Opera). */
import { LineBuffer, type Transport } from "./transport";

/** USB IDs worth offering in the port chooser. */
export const KNOWN_USB_IDS: { usbVendorId: number; usbProductId?: number; name: string }[] = [
  { usbVendorId: 0x04d8, usbProductId: 0xfd92, name: "EiBotBoard (AxiDraw / iDraw H SE)" },
  { usbVendorId: 0x1a86, name: "WCH CH340/CH343 USB-serial" },
  { usbVendorId: 0x10c4, name: "Silicon Labs CP210x" },
  { usbVendorId: 0x0403, name: "FTDI" },
  { usbVendorId: 0x2e8a, name: "Raspberry Pi RP2040" },
];

export function webSerialSupported(): boolean {
  return typeof navigator !== "undefined" && "serial" in navigator;
}

export function describePort(port: SerialPort): string {
  const info = port.getInfo();
  const vid = info.usbVendorId;
  const pid = info.usbProductId;
  if (vid == null) return "Serial port";
  const hex = (n: number) => n.toString(16).padStart(4, "0").toUpperCase();
  const known = KNOWN_USB_IDS.find((k) => k.usbVendorId === vid && (k.usbProductId == null || k.usbProductId === pid));
  return `${known ? known.name : "USB serial"} · ${hex(vid)}:${pid != null ? hex(pid) : "????"}`;
}

export class WebSerialTransport implements Transport {
  readonly kind = "webserial" as const;
  readonly label: string;
  onDisconnect?: (err?: unknown) => void;
  private buf = new LineBuffer();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private enc = new TextEncoder();
  private closing = false;

  constructor(readonly port: SerialPort) {
    this.label = describePort(port);
  }

  async open() {
    this.closing = false;
    this.buf.reset();
    // EBB is native USB CDC and ignores baud; USB-serial bridges need a real value.
    await this.port.open({ baudRate: 115200, bufferSize: 4096 });
    this.writer = this.port.writable!.getWriter();
    void this.readLoop();
  }

  private async readLoop() {
    const dec = new TextDecoder();
    try {
      while (this.port.readable && !this.closing) {
        this.reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            if (value) this.buf.push(dec.decode(value, { stream: true }));
          }
        } finally {
          this.reader.releaseLock();
          this.reader = null;
        }
      }
    } catch (e) {
      if (!this.closing) {
        this.buf.fail(e);
        this.onDisconnect?.(e);
        return;
      }
    }
    if (!this.closing) {
      const err = new Error("The plotter was disconnected.");
      this.buf.fail(err);
      this.onDisconnect?.(err);
    }
  }

  async write(text: string) {
    if (!this.writer) throw new Error("Port is not open.");
    await this.writer.write(this.enc.encode(text + "\r"));
  }

  readLine(timeoutMs: number) {
    return this.buf.next(timeoutMs);
  }

  flush() {
    this.buf.clear();
  }

  async close() {
    this.closing = true;
    this.buf.fail(new Error("Port closed."));
    try {
      await this.reader?.cancel();
    } catch {
      /* ignore */
    }
    try {
      this.writer?.releaseLock();
    } catch {
      /* ignore */
    }
    this.writer = null;
    try {
      await this.port.close();
    } catch {
      /* ignore */
    }
  }
}
