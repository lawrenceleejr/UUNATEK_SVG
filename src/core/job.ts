/**
 * Motion planning and EBB command generation.
 *
 * A Job is the single source of truth for preview, timeline scrubbing, time
 * estimates, plotting and resume: an ordered list of commands, each tagged with
 * its planned time, the pen position after it, and where it is along the drawing
 * (stroke index + arclength).
 */
import { cumulative, dist, pointAt, pointSegDist, tailFrom, type Pt, type Stroke } from "./geom";
import { ebb, lmMove, maxSpeedFor, penDelay, servoPos, toSteps, type MachineConfig, type MotionSettings } from "./machine";
import type { Ordered } from "./optimize";

export type CmdKind = "move" | "pen" | "pause" | "config";

export interface JobCmd {
  kind: CmdKind;
  /** EBB command text ("" for a pause, which is handled by the host). */
  text: string;
  /** Planned start/end time, seconds from job start. */
  t0: number;
  t1: number;
  /** Pen position (mm, machine coords) after this command. */
  x: number;
  y: number;
  /** Pen is down after this command. */
  down: boolean;
  /** Stroke this command belongs to (travel/pen commands belong to the stroke they lead into). */
  stroke: number;
  /** Arclength already drawn along `stroke` after this command, mm. */
  s: number;
  /** For pauses: what to tell the user. */
  message?: string;
}

export interface Job {
  strokes: Stroke[];
  group: string[];
  /** Cumulative arclengths per stroke. */
  cum: Float64Array[];
  cmds: JobCmd[];
  duration: number;
  drawLen: number;
  travelLen: number;
  start: Pt;
  home: Pt;
}

interface SegProfile {
  a: Pt;
  b: Pt;
  L: number;
  v0: number;
  v1: number;
  vc: number;
  acc: number;
  ta: number;
  tc: number;
  td: number;
  da: number;
}

/** Trapezoidal velocity planning with junction-deviation cornering (GRBL-style). */
export function planPath(pts: Pt[], vmax: number, acc: number, jd: number, m: MachineConfig): SegProfile[] {
  const P: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) if (dist(P[P.length - 1], pts[i]) > 1e-9) P.push(pts[i]);
  const n = P.length - 1;
  if (n < 1) return [];
  const L = new Float64Array(n);
  const ux = new Float64Array(n);
  const uy = new Float64Array(n);
  const vlim = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const dx = P[j + 1].x - P[j].x;
    const dy = P[j + 1].y - P[j].y;
    L[j] = Math.hypot(dx, dy);
    ux[j] = dx / L[j];
    uy[j] = dy / L[j];
    vlim[j] = Math.min(vmax, maxSpeedFor(ux[j], uy[j], m));
  }
  const vj = new Float64Array(n + 1);
  for (let j = 1; j < n; j++) {
    const cos = -(ux[j - 1] * ux[j] + uy[j - 1] * uy[j]);
    let v: number;
    if (cos > 0.999999) v = 0;
    else if (cos < -0.999999) v = Infinity;
    else {
      const sh = Math.sqrt(0.5 * (1 - cos));
      v = Math.sqrt((acc * jd * sh) / (1 - sh));
    }
    vj[j] = Math.min(v, vlim[j - 1], vlim[j]);
  }
  vj[0] = 0;
  vj[n] = 0;
  for (let j = n - 1; j >= 0; j--) vj[j] = Math.min(vj[j], Math.sqrt(vj[j + 1] ** 2 + 2 * acc * L[j]));
  for (let j = 0; j < n; j++) vj[j + 1] = Math.min(vj[j + 1], Math.sqrt(vj[j] ** 2 + 2 * acc * L[j]));

  const out: SegProfile[] = [];
  for (let j = 0; j < n; j++) {
    const v0 = vj[j];
    const v1 = vj[j + 1];
    let vc = vlim[j];
    let da = (vc * vc - v0 * v0) / (2 * acc);
    let dd = (vc * vc - v1 * v1) / (2 * acc);
    if (da + dd > L[j]) {
      vc = Math.sqrt(Math.max(acc * L[j] + (v0 * v0 + v1 * v1) / 2, Math.max(v0, v1) ** 2));
      da = Math.max(0, (vc * vc - v0 * v0) / (2 * acc));
      dd = Math.max(0, L[j] - da);
    }
    const ta = (vc - v0) / acc;
    const td = (vc - v1) / acc;
    const tc = vc > 0 ? Math.max(0, (L[j] - da - dd) / vc) : 0;
    out.push({ a: P[j], b: P[j + 1], L: L[j], v0, v1, vc, acc, ta, tc, td, da });
  }
  return out;
}

function distAtTime(p: SegProfile, t: number): number {
  if (t <= 0) return 0;
  let d: number;
  if (t < p.ta) d = p.v0 * t + 0.5 * p.acc * t * t;
  else if (t < p.ta + p.tc) d = p.da + p.vc * (t - p.ta);
  else {
    const u = Math.min(t - p.ta - p.tc, p.td);
    d = p.da + p.vc * p.tc + p.vc * u - 0.5 * p.acc * u * u;
  }
  return Math.min(p.L, Math.max(0, d));
}

interface Sample {
  t: number; // seconds, path-relative
  p: Pt;
  seg: number;
  d: number; // distance along this segment
  v: number; // planned speed here, mm/s
}

function speedAtTime(p: SegProfile, t: number): number {
  if (t <= 0) return p.v0;
  if (t < p.ta) return p.v0 + p.acc * t;
  if (t < p.ta + p.tc) return p.vc;
  return Math.max(p.v1, p.vc - p.acc * (t - p.ta - p.tc));
}

/** Emits commands. Keeps exact integer step bookkeeping and cumulative ms rounding. */
class Emitter {
  cmds: JobCmd[] = [];
  ms = 0; // emitted time, integer ms
  steps: [number, number];
  pos: Pt;
  down = false;
  drawLen = 0;
  travelLen = 0;

  /** Servo positions the plotter currently holds (SC,4 / SC,5). */
  servoUp: number;
  servoDown: number;

  constructor(
    start: Pt,
    public m: MachineConfig,
    public mo: MotionSettings,
  ) {
    this.pos = { ...start };
    this.steps = toSteps(start, m);
    this.servoUp = servoPos(m.penUpPct, m);
    this.servoDown = servoPos(m.penDownPct, m);
  }

  /** Switch pen settings (between pen groups). Emits servo changes only when needed. */
  configure(m: MachineConfig, mo: MotionSettings, stroke: number) {
    this.m = m;
    this.mo = mo;
    const up = servoPos(m.penUpPct, m);
    const down = servoPos(m.penDownPct, m);
    const t = this.ms / 1000;
    const push = (text: string) =>
      this.cmds.push({ kind: "config", text, t0: t, t1: t, x: this.pos.x, y: this.pos.y, down: this.down, stroke, s: 0 });
    if (up !== this.servoUp) push(`SC,4,${up}`);
    if (down !== this.servoDown) push(`SC,5,${down}`);
    this.servoUp = up;
    this.servoDown = down;
  }

  pen(up: boolean, stroke: number, s: number) {
    if (this.down === !up) return;
    const d = penDelay(up, this.m);
    const t0 = this.ms / 1000;
    this.ms += d;
    this.down = !up;
    this.cmds.push({ kind: "pen", text: ebb.pen(up, d), t0, t1: this.ms / 1000, x: this.pos.x, y: this.pos.y, down: this.down, stroke, s });
  }

  pause(message: string, stroke: number) {
    const t = this.ms / 1000;
    this.cmds.push({ kind: "pause", text: "", t0: t, t1: t, x: this.pos.x, y: this.pos.y, down: this.down, stroke, s: 0, message });
  }

  /**
   * Plan and emit a polyline at the current pen state.
   * `where(seg, d)` maps a position along the planned path to (stroke, s).
   */
  path(pts: Pt[], where: (seg: number, d: number) => { stroke: number; s: number }) {
    const drawing = this.down;
    const vmax = drawing ? this.mo.speedDown : this.mo.speedUp;
    const acc = drawing ? this.mo.accelDown : this.mo.accelUp;
    const prof = planPath(pts, vmax, acc, this.mo.cornering, this.m);
    if (!prof.length) return;
    const slice = this.mo.sliceMs / 1000;

    // Time-sample the trajectory: every segment end, plus every `slice` within long segments.
    const samples: Sample[] = [{ t: 0, p: prof[0].a, seg: 0, d: 0, v: prof[0].v0 }];
    let T = 0;
    for (let j = 0; j < prof.length; j++) {
      const p = prof[j];
      const dur = p.ta + p.tc + p.td;
      const k = Math.floor(dur / slice);
      for (let i = 1; i <= k; i++) {
        const tt = i * slice;
        if (dur - tt < slice * 0.25) break;
        const d = distAtTime(p, tt);
        const f = d / p.L;
        samples.push({ t: T + tt, p: { x: p.a.x + (p.b.x - p.a.x) * f, y: p.a.y + (p.b.y - p.a.y) * f }, seg: j, d, v: speedAtTime(p, tt) });
      }
      T += dur;
      samples.push({ t: T, p: p.b, seg: j, d: p.L, v: p.v1 });
    }

    // Greedy merge: extend each command while within `slice` and the chord stays within mergeTol.
    const base = this.ms / 1000;
    let i0 = 0;
    while (i0 < samples.length - 1) {
      let i1 = i0 + 1;
      while (i1 + 1 < samples.length) {
        const cand = i1 + 1;
        if (samples[cand].t - samples[i0].t > slice) break;
        let ok = true;
        for (let q = i0 + 1; q < cand; q++)
          if (pointSegDist(samples[q].p, samples[i0].p, samples[cand].p) > this.mo.mergeTol) {
            ok = false;
            break;
          }
        if (!ok) break;
        i1 = cand;
      }
      // Avoid very short commands (the EBB needs ~2 ms per SM, ~4 ms per LM): extend if possible.
      const minMs = this.mo.firmwareAccel ? 5 : 2;
      while (i1 + 1 < samples.length && Math.round((base + samples[i1].t) * 1000) - this.ms < minMs) i1++;
      const smp = samples[i1];
      this.moveTo(smp.p, Math.round((base + smp.t) * 1000), where(smp.seg, smp.d), samples[i0].v, smp.v);
      i0 = i1;
    }
  }

  private moveTo(p: Pt, targetMs: number, w: { stroke: number; s: number }, vs = 1, ve = 1) {
    const st = toSteps(p, this.m);
    const d1 = st[0] - this.steps[0];
    const d2 = st[1] - this.steps[1];
    let dur = Math.max(1, targetMs - this.ms);
    const minDur = Math.ceil((Math.max(Math.abs(d1), Math.abs(d2)) * 1000) / this.m.maxStepRate);
    if (dur < minDur) dur = minDur;
    const L = dist(this.pos, p);
    if (this.down) this.drawLen += L;
    else this.travelLen += L;
    const t0 = this.ms / 1000;
    this.ms += dur;
    this.steps = st;
    this.pos = { ...p };
    const text = (this.mo.firmwareAccel && lmMove(d1, d2, dur, vs, ve, this.m.maxStepRate)) || ebb.move(dur, d1, d2);
    this.cmds.push({ kind: "move", text, t0, t1: this.ms / 1000, x: p.x, y: p.y, down: this.down, stroke: w.stroke, s: w.s });
  }
}

export interface BuildOptions {
  start?: Pt;
  home?: Pt;
  /** Label used in pen-change pauses, by group key. */
  groupLabel?: (g: string) => string;
  /** Insert pen-change pauses when the group changes. */
  pauseBetweenGroups?: boolean;
  /** Per-group pen settings (speed, pressure, …). Defaults to the global ones. */
  groupConfig?: (g: string) => { machine: MachineConfig; motion: MotionSettings };
}

export function buildJob(ord: Ordered, m: MachineConfig, mo: MotionSettings, o: BuildOptions = {}): Job {
  const start = o.start ?? { x: 0, y: 0 };
  const home = o.home ?? { x: 0, y: 0 };
  const strokes = ord.strokes;
  const E = new Emitter(start, m, mo);
  const cum = strokes.map((s) => cumulative(s.pts));

  let i = 0;
  while (i < strokes.length) {
    const newGroup = i === 0 || ord.group[i] !== ord.group[i - 1];
    if (newGroup && i > 0) {
      E.pen(true, i, 0);
      if (o.pauseBetweenGroups !== false) {
        const label = o.groupLabel ? o.groupLabel(ord.group[i]) : ord.group[i];
        E.pause(`Change pen for “${label || "next group"}”, then continue.`, i);
      }
    }
    if (newGroup && o.groupConfig) {
      const c = o.groupConfig(ord.group[i]);
      E.configure(c.machine, c.motion, i);
    }
    // Build a run of strokes joined without lifting the pen.
    const runPts: Pt[] = [];
    const vStroke: number[] = [];
    const vS: number[] = [];
    let j = i;
    for (;;) {
      const s = strokes[j];
      for (let k = 0; k < s.pts.length; k++) {
        runPts.push(s.pts[k]);
        vStroke.push(j);
        vS.push(cum[j][k]);
      }
      const nx = j + 1;
      if (
        nx < strokes.length &&
        ord.group[nx] === ord.group[j] &&
        dist(s.pts[s.pts.length - 1], strokes[nx].pts[0]) <= mo.joinTol
      ) {
        j = nx;
        continue;
      }
      break;
    }
    // Travel to the run start.
    const first = runPts[0];
    if (E.down && dist(E.pos, first) > mo.joinTol) E.pen(true, i, 0);
    if (dist(E.pos, first) > 1e-6) E.path([E.pos, first], () => ({ stroke: i, s: 0 }));
    E.pen(false, i, 0);
    // Map planned path positions back to (stroke, s). planPath drops zero-length segments,
    // so build the same filtered vertex list here.
    const fv: number[] = [0];
    for (let k = 1; k < runPts.length; k++) if (dist(runPts[fv[fv.length - 1]], runPts[k]) > 1e-9) fv.push(k);
    const fPts = fv.map((k) => runPts[k]);
    E.path(fPts, (seg, d) => {
      const ka = fv[seg];
      const kb = fv[seg + 1];
      if (vStroke[ka] === vStroke[kb]) return { stroke: vStroke[kb], s: vS[ka] + d };
      // connector between joined strokes
      return { stroke: vStroke[kb], s: 0 };
    });
    i = j + 1;
  }
  E.pen(true, strokes.length, 0);
  if (mo.returnHome && dist(E.pos, home) > 1e-6) E.path([E.pos, home], () => ({ stroke: strokes.length, s: 0 }));

  let drawLen = 0;
  for (const c of cum) drawLen += c[c.length - 1] ?? 0;
  return {
    strokes,
    group: ord.group,
    cum,
    cmds: E.cmds,
    duration: E.ms / 1000,
    drawLen,
    travelLen: E.travelLen,
    start,
    home,
  };
}

/** Index of the last command whose end time is ≤ t (−1 if none). */
export function cmdIndexAtTime(job: Job, t: number): number {
  const c = job.cmds;
  let lo = -1;
  let hi = c.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c[mid].t1 <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where along the drawing the job is after command `idx` has completed. */
export function progressAt(job: Job, idx: number): { stroke: number; s: number } {
  if (idx < 0) return { stroke: 0, s: 0 };
  const c = job.cmds[Math.min(idx, job.cmds.length - 1)];
  return { stroke: c.stroke, s: c.s };
}

/** Planned pen position at time t (interpolated). */
export function positionAtTime(job: Job, t: number): { pt: Pt; down: boolean } {
  const idx = cmdIndexAtTime(job, t);
  const prev = idx >= 0 ? job.cmds[idx] : null;
  const p0 = prev ? { x: prev.x, y: prev.y } : job.start;
  const next = job.cmds[idx + 1];
  if (!next) return { pt: p0, down: prev?.down ?? false };
  const span = next.t1 - next.t0;
  const f = span > 0 ? Math.min(1, Math.max(0, (t - next.t0) / span)) : 0;
  return {
    pt: { x: p0.x + (next.x - p0.x) * f, y: p0.y + (next.y - p0.y) * f },
    down: next.kind === "move" ? next.down : prev?.down ?? false,
  };
}

/** Planned time at which the drawing reaches (stroke, s). */
export function timeAt(job: Job, stroke: number, s: number): number {
  const c = job.cmds;
  let lo = 0;
  let hi = c.length - 1;
  // first command with (stroke, s) >= target
  let ans = c.length;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const ge = c[mid].stroke > stroke || (c[mid].stroke === stroke && c[mid].s >= s);
    if (ge) {
      ans = mid;
      hi = mid - 1;
    } else lo = mid + 1;
  }
  if (ans >= c.length) return job.duration;
  return c[ans].t1;
}

/**
 * The remaining work from (stroke, s): the rest of that stroke, then every later stroke.
 * Returns an Ordered list plus the offset that maps its stroke indices back to `job`.
 */
export function remainderFrom(job: Job, stroke: number, s: number): { ord: Ordered; strokeOffset: number; sOffset: number } {
  const strokes: Stroke[] = [];
  const group: string[] = [];
  let first = stroke;
  let sOff = 0;
  if (stroke < job.strokes.length) {
    const st = job.strokes[stroke];
    const len = job.cum[stroke][job.cum[stroke].length - 1];
    if (s > 1e-6 && s < len - 1e-6) {
      strokes.push({ ...st, pts: tailFrom(st.pts, s) });
      group.push(job.group[stroke]);
      sOff = s;
      first = stroke + 1;
    } else if (s >= len - 1e-6) {
      first = stroke + 1;
      return {
        ord: { strokes: job.strokes.slice(first), group: job.group.slice(first) },
        strokeOffset: first,
        sOffset: 0,
      };
    }
  }
  for (let k = first; k < job.strokes.length; k++) {
    strokes.push(job.strokes[k]);
    group.push(job.group[k]);
  }
  return { ord: { strokes, group }, strokeOffset: stroke, sOffset: sOff };
}

/** Map a (stroke, s) in a remainder job back to the original job. */
export function mapBack(stroke: number, s: number, strokeOffset: number, sOffset: number): { stroke: number; s: number } {
  return { stroke: stroke + strokeOffset, s: stroke === 0 ? s + sOffset : s };
}

/** Point on the drawing at (stroke, s). */
export function drawingPoint(job: Job, stroke: number, s: number): Pt | null {
  if (stroke >= job.strokes.length) return null;
  return pointAt(job.strokes[stroke].pts, job.cum[stroke], s).pt;
}
