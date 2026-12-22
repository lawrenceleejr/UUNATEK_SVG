/**
 * App state and actions: document → job pipeline, connection, plotting,
 * pause/resume with persistent checkpoints.
 */
import type { Pt } from "../core/geom";
import {
  buildJob,
  cmdIndexAtTime,
  drawingPoint,
  mapBack,
  positionAtTime,
  progressAt,
  remainderFrom,
  timeAt,
  type Job,
} from "../core/job";
import { PAGE_SIZES, readingFrame, rotateSweep, type LayoutSettings } from "../core/layout";
import { DEFAULT_MACHINE, DEFAULT_MOTION, solveDirections, supportsLM, type Dir, type MachineConfig, type MotionSettings } from "../core/machine";
import { expandPasses, listGroups, orderStrokes, type GroupBy, type Sweep } from "../core/optimize";
import { importSvg, type Drawing } from "../core/svg/import";
import { dedupe, occlude, snapColors } from "../core/cleanup";
import type { Stroke } from "../core/geom";
import { DEFAULT_SHEETS, layoutSheet, sheetCount, type SheetSettings } from "../core/sheets";
import { cachedFont, loadFont, pickFontId } from "../core/fonts";
import { Plotter } from "../device/plotter";
import { SimTransport } from "../device/sim";
import type { Transport } from "../device/transport";
import { KNOWN_USB_IDS, WebSerialTransport, webSerialSupported } from "../device/webserial";
import { secondsLeft, type Pace } from "../core/eta";
import { hash, idbDel, idbGet, idbSet, loadJSON, saveJSON } from "./storage";

export interface Options {
  pageName: string;
  landscape: boolean;
  groupBy: "auto" | GroupBy;
  reorder: boolean;
  reverse: boolean;
  pauseBetweenGroups: boolean;
  showTravel: boolean;
  tolerance: number;
  disabledGroups: string[];
  simSpeed: number;
  passes: number;
  preset: string;
  /** Remove line portions that retrace earlier lines (per layer + colour). */
  dedupe: boolean;
  /** Hide lines under filled shapes painted above them. */
  occlude: boolean;
  /** Per-pen overrides, keyed by `${groupBy}:${groupKey}`. */
  groupPens: Record<string, GroupPen>;
  sheets: SheetSettings;
  /** Single-line font for SVG text: "auto" matches the SVG's font-family. */
  textFont: string;
  /** Drawing order: shortest travel, a sweep across the page, or the SVG's own order. */
  order: "shortest" | "svg" | Exclude<Sweep, "none">;
  /** Band width for sweeps, mm. */
  sweepBand: number;
  /** Desktop notifications when the plotter needs you. */
  notify: boolean;
  /** Realistic ink preview: nib width and paper colour. */
  inkPreview: boolean;
  penWidth: number;
  paperColor: string;
}

/** Settings a single pen (group) can override. */
export interface GroupPen {
  /** Nib width for the ink preview, mm. */
  width?: number;
  speedDown?: number;
  accelDown?: number;
  cornering?: number;
  penDownPct?: number;
  penDownSettleMs?: number;
  passes?: number;
  preset?: string;
}

/** Pen presets: motion + ink-settle settings that suit common pens. */
export const PRESETS: Record<string, { label: string; motion: Partial<MotionSettings>; settleMs: number }> = {
  fineliner: { label: "Fine liner", motion: { speedDown: 40, speedUp: 120, accelDown: 800, accelUp: 1500, cornering: 0.02 }, settleMs: 80 },
  gel: { label: "Gel / ballpoint", motion: { speedDown: 55, speedUp: 140, accelDown: 1200, accelUp: 1800, cornering: 0.03 }, settleMs: 60 },
  marker: { label: "Marker", motion: { speedDown: 25, speedUp: 120, accelDown: 600, accelUp: 1500, cornering: 0.02 }, settleMs: 150 },
  brush: { label: "Brush pen", motion: { speedDown: 15, speedUp: 100, accelDown: 400, accelUp: 1200, cornering: 0.01 }, settleMs: 220 },
  draft: { label: "Fast draft", motion: { speedDown: 100, speedUp: 180, accelDown: 2500, accelUp: 3000, cornering: 0.05 }, settleMs: 40 },
};

export const DEFAULT_LAYOUT: LayoutSettings = {
  pageW: 210,
  pageH: 297,
  margin: 15,
  fit: "fit",
  scale: 1,
  rotate: 0,
  offsetX: 0,
  offsetY: 0,
  clip: true,
};

export const DEFAULT_OPTIONS: Options = {
  pageName: "A4",
  landscape: false,
  groupBy: "auto",
  reorder: true,
  reverse: true,
  pauseBetweenGroups: true,
  showTravel: true,
  tolerance: 0.02,
  disabledGroups: [],
  simSpeed: 8,
  passes: 1,
  preset: "fineliner",
  // Overlapping lines are drawn as designed unless asked otherwise.
  dedupe: false,
  occlude: false,
  groupPens: {},
  sheets: { ...DEFAULT_SHEETS },
  textFont: "auto",
  order: "ltr",
  sweepBand: 10,
  notify: true,
  inkPreview: false,
  penWidth: 0.4,
  paperColor: "#f4f1e8",
};

/** One-time changes to saved settings when a default changes meaning. */
function migrateOptions(o: Options): Options {
  const v = loadJSON("idraw.settingsVersion", 1);
  if (v < 2) o.dedupe = false; // version 2: keep overlapping lines by default
  saveJSON("idraw.settingsVersion", 2);
  return o;
}

export interface Checkpoint {
  key: string;
  name: string;
  stroke: number;
  s: number;
  pos: Pt;
  when: number;
  layout: LayoutSettings;
  motion: MotionSettings;
  opts: Options;
  sheetIndex?: number;
  /** How far through the plot, 0–1. */
  done?: number;
}

/** Paper people are likely to have: Letter in the US and Canada, A4 elsewhere. */
function localPaper(): string {
  return /-(US|CA)\b/i.test(navigator.language) ? "Letter" : "A4";
}

type RunState = "idle" | "plotting" | "pausing" | "paused" | "penchange" | "error";
type ConnState = "disconnected" | "connecting" | "ready" | "error";

export class Session {
  // ---- settings (persisted) ----
  layout = $state<LayoutSettings>(loadJSON("idraw.layout", DEFAULT_LAYOUT));
  motion = $state<MotionSettings>(loadJSON("idraw.motion", DEFAULT_MOTION));
  machine = $state<MachineConfig>(loadJSON("idraw.machine", DEFAULT_MACHINE));
  opts = $state<Options>(migrateOptions(loadJSON("idraw.options", DEFAULT_OPTIONS)));

  constructor() {
    if (localStorage.getItem("idraw.layout") == null) this.setPage(localPaper());
  }

  // ---- document ----
  doc = $state.raw<{ name: string; text: string } | null>(null);

  /** Bumped when a font finishes loading, so text is re-laid out. */
  fontVersion = $state(0);

  imported = $derived.by((): { drawing: Drawing | null; error: string } => {
    if (!this.doc) return { drawing: null, error: "" };
    void this.fontVersion;
    const override = this.opts.textFont;
    try {
      const d = importSvg(this.doc.text, {
        tolerance: this.opts.tolerance,
        fontFor: (family, italic, bold) => {
          const id = override !== "auto" ? override : pickFontId(family, italic, bold);
          return { id, data: cachedFont(id) };
        },
      });
      const snapped = snapColors(d.strokes);
      return { drawing: { ...d, strokes: snapped.strokes, colors: snapped.colors }, error: "" };
    } catch (e) {
      return { drawing: null, error: e instanceof Error ? e.message : String(e) };
    }
  });

  groupBy = $derived.by((): GroupBy => {
    const g = this.opts.groupBy;
    if (g !== "auto") return g;
    const d = this.imported.drawing;
    if (d && d.layers.length > 1) return "layer";
    if (d && d.colors.length > 1) return "color";
    return "none";
  });

  groups = $derived.by(() => {
    const d = this.imported.drawing;
    if (!d) return [] as { key: string; count: number; color: string }[];
    const keys = listGroups(d.strokes, this.groupBy);
    return keys.map((key) => {
      const members = d.strokes.filter((s) =>
        this.groupBy === "layer" ? s.layer === key : this.groupBy === "color" ? s.color === key : true,
      );
      return { key, count: members.length, color: members[0]?.color ?? "" };
    });
  });

  /** Strokes after duplicate / hidden-line removal, with how much was removed. */
  cleaned = $derived.by((): { strokes: Stroke[]; dedupedMm: number; hiddenMm: number } | null => {
    const d = this.imported.drawing;
    if (!d) return null;
    let strokes = d.strokes;
    let hiddenMm = 0;
    let dedupedMm = 0;
    if (this.opts.occlude) {
      const r = occlude(strokes, d.fills);
      strokes = r.strokes;
      hiddenMm = r.stats.removedMm;
    }
    if (this.opts.dedupe) {
      // Per layer + colour, so different pens never cancel each other out.
      const parts = new Map<string, Stroke[]>();
      for (const st of strokes) {
        const k = st.layer + "\u0000" + st.color;
        let l = parts.get(k);
        if (!l) parts.set(k, (l = []));
        l.push(st);
      }
      const out: Stroke[] = [];
      for (const l of parts.values()) {
        const r = dedupe(l);
        out.push(...r.strokes);
        dedupedMm += r.stats.removedMm;
      }
      strokes = out;
    }
    return { strokes, dedupedMm, hiddenMm };
  });

  /** Which sheet (edition copy or tile) is shown and plotted next. */
  sheetIndex = $state(0);
  sheetCount = $derived(sheetCount(this.opts.sheets));

  laidOut = $derived.by(() => {
    const d = this.imported.drawing;
    const c = this.cleaned;
    if (!d || !c) return null;
    return layoutSheet(c.strokes, d.widthMm, d.heightMm, this.layout, this.opts.sheets, Math.min(this.sheetIndex, this.sheetCount - 1));
  });

  /** Passes for each pen, as text, so other pen settings don't trigger re-ordering. */
  private passKey = $derived(JSON.stringify(this.groups.map((g) => [g.key, this.groupPen(g.key).passes ?? this.opts.passes])));

  /** The lines in drawing order. Kept apart from `job` so speed and pressure sliders stay quick. */
  private ordered = $derived.by(() => {
    const L = this.laidOut;
    if (!L) return null;
    const passes = new Map<string, number>(JSON.parse(this.passKey));
    const disabled = new Set(this.opts.disabledGroups);
    const groups = this.groups.map((g) => g.key).filter((k) => !disabled.has(k));
    // Numbering and alignment marks are drawn with the last pen.
    const lastKey = groups[groups.length - 1] ?? "";
    const extras = L.extras.map((e) => ({
      ...e,
      layer: this.groupBy === "layer" ? lastKey : e.layer,
      color: this.groupBy === "color" ? lastKey : e.color,
    }));
    return expandPasses(
      orderStrokes([...L.strokes, ...extras], { x: 0, y: 0 }, {
        reorder: this.opts.reorder && this.opts.order !== "svg",
        // Directions are relative to the design, so they turn with the layout's rotation.
        sweep: this.opts.order === "shortest" || this.opts.order === "svg" ? "none" : rotateSweep(this.opts.order, this.layout.rotate),
        sweepBand: this.opts.sweepBand,
        frame: readingFrame(this.layout.rotate),
        allowReverse: this.opts.reverse,
        groupBy: this.groupBy,
        groups,
      }),
      (g) => passes.get(g) ?? 1,
    );
  });

  job = $derived.by((): Job | null => {
    const ord = this.ordered;
    if (!ord) return null;
    const home = { x: 0, y: 0 };
    const machine = $state.snapshot(this.machine);
    const motion = $state.snapshot(this.motion);
    return buildJob(ord, machine, motion, {
      start: home,
      home,
      pauseBetweenGroups: this.opts.pauseBetweenGroups,
      groupLabel: (k) => this.groupLabel(k),
      groupConfig: (g) => this.groupConfig(g, machine, motion),
    });
  });

  /** Key identifying document + plan-affecting settings, for checkpoints. */
  planKey = $derived.by(() =>
    this.doc
      ? // Only settings that change *which lines are drawn, in what order* — speed and
        // pen settings may change between pause and resume.
        hash(
          this.doc.text +
            JSON.stringify([
              this.layout,
              this.opts.groupBy,
              this.opts.reorder,
              this.opts.reverse,
              this.opts.disabledGroups,
              this.opts.tolerance,
              this.opts.passes,
              this.opts.dedupe,
              this.opts.occlude,
              this.opts.sheets,
              this.sheetIndex,
              this.opts.textFont,
              this.opts.order,
              this.opts.sweepBand,
              Object.entries(this.opts.groupPens).map(([k, v]) => [k, v.passes]),
            ]),
        )
      : "",
  );

  // ---- connection ----
  conn = $state<{ state: ConnState; label: string; firmware: string; error: string; kind: "" | "webserial" | "sim" }>({
    state: "disconnected",
    label: "",
    firmware: "",
    error: "",
    kind: "",
  });
  plotter: Plotter | null = null;
  readonly serialSupported = webSerialSupported();

  // ---- plotting ----
  run = $state<{ state: RunState; message: string }>({ state: "idle", message: "" });
  /** Drawing progress during/after a plot (in `job` stroke indices). */
  plotProgress = $state<{ stroke: number; s: number }>({ stroke: 0, s: 0 });
  plotPen = $state<Pt | null>(null);
  plotPenDown = $state(false);
  /** Timeline position (seconds into `job`). */
  playhead = $state(0);
  checkpoint = $state.raw<Checkpoint | null>(null);
  /** The drawing the checkpoint belongs to, so it can be reopened after another one. */
  checkpointDoc = $state.raw<{ name: string; text: string } | null>(null);
  private pace: Pace | null = null;
  /** Wall-clock finish time of the running plot (ms), or null. */
  finishAt = $state<number | null>(null);
  /** Job being plotted (frozen while running). */
  activeJob = $state.raw<Job | null>(null);
  machineBusy = $state(false);

  private pauseRequested = false;
  private penChangeResolve: ((go: boolean) => void) | null = null;
  private lastSave = 0;

  // ---- derived view state ----
  plotting = $derived(this.run.state === "plotting" || this.run.state === "pausing" || this.run.state === "penchange");
  /** Lock settings that change the drawing (geometry/order) while a plot is running or paused mid-way. */
  locked = $derived(this.plotting || this.run.state === "paused");

  viewJob = $derived(this.locked && this.activeJob ? this.activeJob : this.job);

  viewProgress = $derived.by(() => {
    const j = this.viewJob;
    if (!j) return { stroke: 0, s: 0 };
    if (this.locked) return this.plotProgress;
    return progressAt(j, cmdIndexAtTime(j, this.playhead));
  });

  viewPen = $derived.by((): { pt: Pt | null; down: boolean } => {
    const j = this.viewJob;
    if (this.locked) return { pt: this.plotPen, down: this.plotPenDown };
    if (!j) return { pt: this.plotter ? this.plotter.pos : null, down: false };
    const p = positionAtTime(j, this.playhead);
    return { pt: p.pt, down: p.down };
  });

  groupLabel(k: string): string {
    if (this.groupBy === "color") return k ? `${colorName(k)} ${k}` : "no colour";
    if (this.groupBy === "layer") return k || "(no layer)";
    return k || "all";
  }

  // ---------------------------------------------------------------- lifecycle
  async restore() {
    const d = await idbGet<{ name: string; text: string }>("doc");
    if (d) this.doc = d;
    const cp = await idbGet<Checkpoint>("checkpoint");
    // Checkpoints saved by older versions don't carry their drawing.
    const cd = (await idbGet<{ name: string; text: string }>("checkpointDoc")) ?? (cp && d && cp.name === d.name ? d : undefined);
    if (cp && cd) {
      this.checkpoint = cp;
      this.checkpointDoc = cd;
      // Same drawing: also show the sheet it stopped on. Settings are remembered separately;
      // if they no longer match the plot, the user is offered `reopenCheckpoint`.
      if (d && d.text === cd.text) this.sheetIndex = cp.sheetIndex ?? 0;
    }
    if (this.serialSupported) {
      navigator.serial.addEventListener("connect", (e) => {
        if (this.conn.state !== "ready" && this.conn.state !== "connecting") void this.connectPort(e.target as SerialPort);
      });
      navigator.serial.addEventListener("disconnect", (e) => {
        const t = this.plotter?.transport;
        if (t instanceof WebSerialTransport && t.port === e.target) this.onLost();
      });
      // Auto-connect to a previously granted port, preferring the EBB's USB ID.
      const ports = await navigator.serial.getPorts();
      const ebbPort = ports.find((p) => {
        const i = p.getInfo();
        return i.usbVendorId === 0x04d8 && i.usbProductId === 0xfd92;
      });
      const pick = ebbPort ?? (ports.length === 1 ? ports[0] : undefined);
      if (pick) void this.connectPort(pick);
    }
  }

  persist() {
    saveJSON("idraw.layout", $state.snapshot(this.layout));
    saveJSON("idraw.motion", $state.snapshot(this.motion));
    saveJSON("idraw.machine", $state.snapshot(this.machine));
    saveJSON("idraw.options", $state.snapshot(this.opts));
  }

  // ---------------------------------------------------------------- document
  async openText(name: string, text: string) {
    if (this.locked) return;
    this.doc = { name, text };
    this.opts.disabledGroups = [];
    this.sheetIndex = 0;
    this.playhead = 0;
    this.plotProgress = { stroke: 0, s: 0 };
    this.run = { state: "idle", message: "" };
    await idbSet("doc", { name, text });
  }

  /** Bring back the drawing and settings of an unfinished plot, so it can be resumed exactly. */
  async reopenCheckpoint() {
    const cp = this.checkpoint;
    const d = this.checkpointDoc;
    if (!cp || !d || this.locked) return;
    this.doc = d;
    this.layout = { ...DEFAULT_LAYOUT, ...cp.layout };
    this.motion = { ...DEFAULT_MOTION, ...cp.motion };
    this.opts = { ...DEFAULT_OPTIONS, ...cp.opts };
    this.sheetIndex = cp.sheetIndex ?? 0;
    this.playhead = 0;
    this.run = { state: "idle", message: "" };
    await idbSet("doc", d);
  }

  setPage(name: string) {
    this.opts.pageName = name;
    const sz = PAGE_SIZES[name];
    if (sz) this.applyPageSize(sz);
  }

  setLandscape(v: boolean) {
    this.opts.landscape = v;
    const sz = PAGE_SIZES[this.opts.pageName];
    if (sz) this.applyPageSize(sz);
    else [this.layout.pageW, this.layout.pageH] = [this.layout.pageH, this.layout.pageW];
  }

  private applyPageSize([w, h]: [number, number]) {
    const [a, b] = this.opts.landscape ? [h, w] : [w, h];
    this.layout.pageW = a;
    this.layout.pageH = b;
  }

  /** Motion settings for this plotter: firmware acceleration only if its firmware has LM. */
  private motionFor(p: Plotter): MotionSettings {
    const m = $state.snapshot(this.motion);
    return { ...m, firmwareAccel: m.firmwareAccel && supportsLM(p.firmware) };
  }

  /** Whether the connected plotter can use firmware acceleration. */
  get lmAvailable(): boolean | null {
    if (this.conn.state !== "ready" || !this.plotter) return null;
    return supportsLM(this.plotter.firmware);
  }

  // ---------------------------------------------------------------- setup wizard
  /** Whether the first-run setup has been completed on this browser. */
  setupDone = $state(loadJSON("idraw.setupDone", false));
  wizardOpen = $state(false);

  finishSetup() {
    this.setupDone = true;
    saveJSON("idraw.setupDone", true);
    this.wizardOpen = false;
  }

  /** Clear direction flags so the wizard observes the raw machine. */
  resetDirections() {
    this.machine.swapAxes = false;
    this.machine.invertX = false;
    this.machine.invertY = false;
    this.machine.swapMotors = false;
  }

  /** Apply the user's observations; false if they are inconsistent. */
  applyDirections(plusX: Dir, plusY: Dir): boolean {
    const fix = solveDirections(plusX, plusY);
    if (!fix) return false;
    Object.assign(this.machine, fix);
    return true;
  }

  /** Draw a square of `size` mm with its corner at (20, 20) mm from home. */
  drawTestSquare = (size: number) =>
    this.withMachine(async (p) => {
      const o = 20;
      const sq = {
        strokes: [{ pts: [{ x: o, y: o }, { x: o + size, y: o }, { x: o + size, y: o + size }, { x: o, y: o + size }, { x: o, y: o }], layer: "", color: "" }],
        group: [""],
      };
      const motion = { ...this.motionFor(p), returnHome: true };
      await p.run(buildJob(sq, p.machine, motion, { start: { ...p.pos }, home: { x: 0, y: 0 } }));
    });

  /** Scale steps/mm from a measured test square. */
  calibrateScale(drawn: number, measured: number): boolean {
    if (!(measured > 0) || measured / drawn < 0.8 || measured / drawn > 1.25) return false;
    this.machine.stepsPerMm = Math.round(((this.machine.stepsPerMm * drawn) / measured) * 1000) / 1000;
    return true;
  }

  // ---------------------------------------------------------------- fonts
  /** Load any single-line fonts the current document's text needs. */
  async ensureFonts() {
    const missing = this.imported.drawing?.text.missingFonts ?? [];
    if (!missing.length) return;
    await Promise.all(missing.map((id) => loadFont(id).catch(() => undefined)));
    this.fontVersion++;
  }

  // ---------------------------------------------------------------- wake lock & notifications
  private wakeLock: WakeLockSentinel | null = null;
  /** Whether the screen is being kept awake right now (for the UI). */
  awake = $state(false);

  private async keepAwake(on: boolean) {
    try {
      if (on && !this.wakeLock && "wakeLock" in navigator && document.visibilityState === "visible") {
        this.wakeLock = await navigator.wakeLock.request("screen");
        this.wakeLock.addEventListener("release", () => {
          this.wakeLock = null;
          this.awake = false;
        });
        this.awake = true;
      } else if (!on && this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
        this.awake = false;
      }
    } catch {
      this.awake = false;
    }
  }

  /** The browser drops the wake lock when the tab is hidden; take it back when visible again. */
  onVisibility() {
    if (this.plotting && document.visibilityState === "visible") void this.keepAwake(true);
  }

  async enableNotifications() {
    if (!("Notification" in window)) return;
    if (Notification.permission === "default") await Notification.requestPermission();
  }

  private notify(title: string, body: string) {
    if (!this.opts.notify || !("Notification" in window) || Notification.permission !== "granted") return;
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    try {
      const n = new Notification(title, { body, tag: "idraw", icon: "icon-192.png" });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      /* some platforms only allow notifications from a service worker */
    }
  }

  // ---------------------------------------------------------------- per-pen settings
  private penKey(g: string) {
    return `${this.groupBy}:${g}`;
  }

  groupPen(g: string): GroupPen {
    return this.opts.groupPens[this.penKey(g)] ?? {};
  }

  setGroupPen(g: string, patch: GroupPen) {
    const k = this.penKey(g);
    this.opts.groupPens = { ...this.opts.groupPens, [k]: { ...(this.opts.groupPens[k] ?? {}), ...patch } };
  }

  clearGroupPen(g: string) {
    const next = { ...this.opts.groupPens };
    delete next[this.penKey(g)];
    this.opts.groupPens = next;
  }

  applyPresetToGroup(g: string, name: string) {
    const p = PRESETS[name];
    if (!p) return;
    this.setGroupPen(g, {
      preset: name,
      speedDown: p.motion.speedDown,
      accelDown: p.motion.accelDown,
      cornering: p.motion.cornering,
      penDownSettleMs: p.settleMs,
    });
  }

  /** Effective machine + motion settings for one pen group. */
  groupConfig(g: string, machine: MachineConfig, motion: MotionSettings) {
    const o = this.groupPen(g);
    return {
      machine: {
        ...machine,
        ...(o.penDownPct != null ? { penDownPct: o.penDownPct } : {}),
        ...(o.penDownSettleMs != null ? { penDownSettleMs: o.penDownSettleMs } : {}),
      },
      motion: {
        ...motion,
        ...(o.speedDown != null ? { speedDown: o.speedDown } : {}),
        ...(o.accelDown != null ? { accelDown: o.accelDown } : {}),
        ...(o.cornering != null ? { cornering: o.cornering } : {}),
      },
    };
  }

  // ---------------------------------------------------------------- sheets
  setSheet(i: number) {
    if (this.locked) return;
    this.sheetIndex = Math.max(0, Math.min(this.sheetCount - 1, i));
    this.playhead = 0;
    if (this.run.state === "idle") this.run = { state: "idle", message: "" };
  }

  applyPreset(name: string) {
    const p = PRESETS[name];
    if (!p) return;
    this.opts.preset = name;
    Object.assign(this.motion, p.motion);
    this.machine.penDownSettleMs = p.settleMs;
  }

  /** Pen pressure as shown to the user: how far below the top the pen is lowered (0–100). */
  get pressure(): number {
    return 100 - this.machine.penDownPct;
  }
  set pressure(v: number) {
    this.machine.penDownPct = Math.max(0, Math.min(100, Math.round(100 - v)));
  }

  toggleGroup(key: string, on: boolean) {
    const set = new Set(this.opts.disabledGroups);
    if (on) set.delete(key);
    else set.add(key);
    this.opts.disabledGroups = [...set];
  }

  // ---------------------------------------------------------------- connection
  /** The chooser was closed without picking a port: perhaps the plotter wasn't listed. */
  portMissing = $state(false);

  async choosePort(showAll = false) {
    if (!this.serialSupported) return;
    this.portMissing = false;
    try {
      const port = await navigator.serial.requestPort(
        showAll ? {} : { filters: KNOWN_USB_IDS.map(({ usbVendorId, usbProductId }) => (usbProductId == null ? { usbVendorId } : { usbVendorId, usbProductId })) },
      );
      await this.connectPort(port);
    } catch (e) {
      if (e instanceof DOMException && e.name === "NotFoundError") {
        this.portMissing = true;
        return;
      }
      this.conn = { ...this.conn, state: "error", error: msg(e) };
    }
  }

  async connectPort(port: SerialPort) {
    await this.connect(new WebSerialTransport(port));
  }

  async connectSim() {
    await this.connect(new SimTransport({ speed: this.opts.simSpeed }));
  }

  private async connect(t: Transport) {
    await this.disconnect();
    this.portMissing = false;
    this.conn = { state: "connecting", label: t.label, firmware: "", error: "", kind: t.kind };
    try {
      await t.open();
      t.onDisconnect = () => this.onLost();
      const p = new Plotter(t, $state.snapshot(this.machine));
      await p.init();
      this.plotter = p;
      this.conn = { state: "ready", label: t.label, firmware: p.firmware, error: "", kind: t.kind };
      if (t.kind === "webserial" && !this.setupDone) this.wizardOpen = true;
    } catch (e) {
      try {
        await t.close();
      } catch {
        /* ignore */
      }
      this.plotter = null;
      const hint =
        t.kind === "webserial"
          ? " No EBB reply. Check that this is the plotter's port and that it is powered on (the USB cable alone may not power the motors)."
          : "";
      this.conn = { state: "error", label: t.label, firmware: "", error: msg(e) + hint, kind: t.kind };
    }
  }

  async disconnect() {
    const p = this.plotter;
    this.plotter = null;
    if (p) {
      try {
        await p.close();
      } catch {
        /* ignore */
      }
    }
    this.conn = { state: "disconnected", label: "", firmware: "", error: "", kind: "" };
  }

  private onLost() {
    this.plotter = null;
    this.conn = { ...this.conn, state: "disconnected", error: "Plotter disconnected." };
    // A running plot will end with an error result and save its checkpoint.
  }

  // ---------------------------------------------------------------- manual control
  private async withMachine(fn: (p: Plotter) => Promise<void>) {
    const p = this.plotter;
    if (!p || this.plotting || this.machineBusy) return;
    this.machineBusy = true;
    try {
      p.machine = $state.snapshot(this.machine);
      await p.applyServo();
      await fn(p);
    } catch (e) {
      this.conn = { ...this.conn, error: msg(e) };
    } finally {
      this.machineBusy = false;
    }
  }

  pen = (up: boolean) => this.withMachine((p) => p.pen(up));
  testPen = (up: boolean) => this.withMachine((p) => p.previewPenHeight(up));
  jog = (dx: number, dy: number) => this.withMachine((p) => p.jog(dx, dy, this.motionFor(p)));
  goHome = () => this.withMachine((p) => p.moveTo({ x: 0, y: 0 }, this.motionFor(p)));
  release = () => this.withMachine((p) => p.release());
  setHomeHere = () => this.withMachine((p) => p.engage());

  /** Pen-up move to where the playhead is on the drawing (for checking registration). */
  moveToPlayhead = () =>
    this.withMachine(async (p) => {
      const j = this.job;
      if (!j) return;
      const pr = progressAt(j, cmdIndexAtTime(j, this.playhead));
      const pt = drawingPoint(j, pr.stroke, pr.s) ?? j.home;
      await p.moveTo(pt, this.motionFor(p));
    });

  // ---------------------------------------------------------------- plotting
  /** Plot the current job from the playhead (or from the start if at either end). */
  async plot() {
    const j = this.job;
    if (!j || !this.plotter || this.plotting) return;
    const atEnd = this.playhead >= j.duration - 1e-6;
    const from = this.playhead > 0 && !atEnd ? progressAt(j, cmdIndexAtTime(j, this.playhead)) : { stroke: 0, s: 0 };
    await this.runFrom(j, from.stroke, from.s);
  }

  /** Resume from the saved checkpoint. `penAtCheckpoint`: carriage is still where it stopped. */
  async resume(penAtCheckpoint = true) {
    const cp = this.checkpoint;
    const j = this.locked && this.activeJob ? this.activeJob : this.job;
    if (!cp || !j || !this.plotter || this.plotting) return;
    if (cp.key !== this.planKey && !this.locked) {
      this.run = { state: "error", message: "The document or settings changed since this plot was paused, so it can't be resumed exactly." };
      return;
    }
    const p = this.plotter;
    if (penAtCheckpoint && !p.engaged) {
      // Reconnected: trust that the carriage hasn't moved; continue from the saved position.
      await p.engage();
      p.pos = { ...cp.pos };
    }
    await this.runFrom(j, cp.stroke, cp.s);
  }

  private async runFrom(base: Job, stroke: number, s: number) {
    const p = this.plotter!;
    p.machine = $state.snapshot(this.machine);
    this.activeJob = base;
    const rem = remainderFrom(base, stroke, s);
    const motion = this.motionFor(p);
    const sub = buildJob(rem.ord, p.machine, motion, {
      start: { ...p.pos },
      home: base.home,
      pauseBetweenGroups: this.opts.pauseBetweenGroups,
      groupLabel: (k) => this.groupLabel(k),
      groupConfig: (g) => this.groupConfig(g, p.machine, motion),
    });
    const t0 = timeAt(base, stroke, s);
    this.pauseRequested = false;
    this.run = { state: "plotting", message: "" };
    this.checkpointDoc = this.doc;
    if (this.doc) void idbSet("checkpointDoc", this.doc);
    this.pace = { wall: Date.now(), t: t0, waited: 0, guess: this.conn.kind === "sim" ? 1 / this.opts.simSpeed : 1 };
    void this.keepAwake(true);
    if (this.opts.notify) void this.enableNotifications();
    this.plotProgress = { stroke, s };
    this.plotPen = { ...p.pos };
    this.plotPenDown = false;
    const key = this.planKey;

    const mapIdx = (idx: number) => {
      const c = sub.cmds[idx];
      return mapBack(c.stroke, c.s, rem.strokeOffset, rem.sOffset);
    };

    const result = await p.run(sub, {
      shouldPause: () => this.pauseRequested,
      onProgress: (idx) => {
        const c = sub.cmds[idx];
        const m = mapIdx(idx);
        this.plotProgress = m;
        this.plotPen = { x: c.x, y: c.y };
        this.plotPenDown = c.down;
        this.playhead = Math.min(base.duration, t0 + c.t1);
        const now = Date.now();
        if (this.pace) this.finishAt = now + secondsLeft(this.pace, now, this.playhead, base.duration) * 1000;
        if (now - this.lastSave > 1000) {
          this.lastSave = now;
          void this.saveCheckpoint(key, m, { x: c.x, y: c.y });
        }
      },
      onPenChange: (message) => {
        this.run = { state: "penchange", message };
        this.notify("Pen change", message);
        const asked = Date.now();
        return new Promise<boolean>((resolve) => {
          this.penChangeResolve = (go) => {
            this.penChangeResolve = null;
            if (this.pace) this.pace.waited += Date.now() - asked;
            this.run = { state: "plotting", message: "" };
            resolve(go);
          };
        });
      },
    });

    void this.keepAwake(false);
    this.finishAt = null;
    if (result.status === "done") {
      this.plotPenDown = false;
      await this.forgetCheckpoint();
      this.activeJob = null;
      const n = this.sheetCount;
      if (n > 1 && this.sheetIndex < n - 1) {
        const done = this.sheetIndex + 1;
        this.sheetIndex = done;
        this.playhead = 0;
        this.plotProgress = { stroke: 0, s: 0 };
        this.run = { state: "idle", message: `Sheet ${done} of ${n} done. Load a fresh sheet, then plot sheet ${done + 1}.` };
        this.notify(`Sheet ${done} of ${n} done`, "Load a fresh sheet, then plot the next one.");
      } else {
        this.run = { state: "idle", message: n > 1 ? `All ${n} sheets done.` : "Plot finished." };
        this.notify("Plot finished", this.doc?.name ?? "");
        this.plotProgress = { stroke: base.strokes.length, s: 0 };
        this.playhead = base.duration;
      }
      return;
    }
    const last = result.lastIdx;
    const m = last >= 0 ? mapIdx(last) : { stroke, s };
    const pos = last >= 0 ? { x: sub.cmds[last].x, y: sub.cmds[last].y } : { ...p.pos };
    this.plotProgress = m;
    this.plotPenDown = false;
    await this.saveCheckpoint(key, m, pos);
    if (result.status === "paused") {
      const why =
        result.reason === "button" ? "Paused by the plotter's button." : result.reason === "pen-change" ? "Stopped at a pen change." : "Paused.";
      this.run = { state: "paused", message: why };
      if (result.reason === "button") this.notify("Plot paused", why);
    } else {
      this.run = {
        state: "error",
        message: `Stopped: ${msg(result.error)} Progress is saved. Reconnect, then press Resume.`,
      };
      this.notify("Plot stopped", msg(result.error));
    }
  }

  private async saveCheckpoint(key: string, m: { stroke: number; s: number }, pos: Pt) {
    if (!this.doc) return;
    const cp: Checkpoint = {
      key,
      name: this.doc.name,
      stroke: m.stroke,
      s: m.s,
      pos,
      when: Date.now(),
      layout: $state.snapshot(this.layout),
      motion: $state.snapshot(this.motion),
      opts: $state.snapshot(this.opts),
      sheetIndex: this.sheetIndex,
      done: this.activeJob && this.activeJob.duration > 0 ? timeAt(this.activeJob, m.stroke, m.s) / this.activeJob.duration : 0,
    };
    this.checkpoint = cp;
    await idbSet("checkpoint", cp);
  }

  scrub(t: number) {
    if (this.locked) return;
    this.playhead = t;
    if (this.run.state === "idle") this.run = { state: "idle", message: "" };
  }

  pause() {
    if (this.run.state === "plotting") {
      this.pauseRequested = true;
      this.run = { state: "pausing", message: "Pausing…" };
    }
  }

  continueAfterPenChange(go: boolean) {
    this.penChangeResolve?.(go);
  }

  /** Abandon the paused plot: lift the pen and go home. */
  async stop() {
    if (this.plotting) return;
    await this.forgetCheckpoint();
    this.activeJob = null;
    this.run = { state: "idle", message: "" };
    this.plotProgress = { stroke: 0, s: 0 };
    if (this.plotter) await this.goHome();
  }

  private async forgetCheckpoint() {
    this.checkpoint = null;
    this.checkpointDoc = null;
    await Promise.all([idbDel("checkpoint"), idbDel("checkpointDoc")]);
  }

  async discardCheckpoint() {
    await this.forgetCheckpoint();
    if (!this.plotting) {
      this.run = { state: "idle", message: "" };
      this.activeJob = null;
    }
  }

  /** Fraction (0–1) the checkpoint represents, for display. */
  checkpointTime(): number {
    const cp = this.checkpoint;
    const j = this.viewJob;
    if (!cp || !j) return 0;
    return timeAt(j, cp.stroke, cp.s);
  }
}

const NAMED_COLOURS: [string, number, number, number][] = [
  ["Black", 0, 0, 0], ["Grey", 128, 128, 128], ["White", 255, 255, 255], ["Red", 210, 30, 30],
  ["Orange", 240, 140, 20], ["Yellow", 240, 220, 40], ["Green", 30, 150, 60], ["Teal", 0, 128, 128],
  ["Cyan", 0, 200, 220], ["Blue", 30, 70, 220], ["Navy", 0, 0, 128], ["Purple", 128, 40, 160],
  ["Pink", 240, 120, 180], ["Brown", 130, 80, 40],
];

/** Nearest friendly name for a #rrggbb colour. */
export function colorName(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  let best = "";
  let bd = Infinity;
  for (const [name, R, G, B] of NAMED_COLOURS) {
    const d = (r - R) ** 2 * 0.3 + (g - G) ** 2 * 0.59 + (b - B) ** 2 * 0.11;
    if (d < bd) {
      bd = d;
      best = name;
    }
  }
  return best;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
