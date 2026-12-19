/** Machine configuration for the iDraw H SE (EBB firmware, CoreXY) and EBB command builders. */
import type { Pt } from "./geom";

export interface MachineConfig {
  /** Axis resolution. 0.0125 mm/step at 16× microstepping → 80 steps/mm. */
  stepsPerMm: number;
  kinematics: "corexy" | "cartesian";
  /** Exchange X and Y before anything else (for machines whose axes are the other way round). */
  swapAxes: boolean;
  invertX: boolean;
  invertY: boolean;
  swapMotors: boolean;
  /** Usable travel from the home corner, mm. */
  travelX: number;
  travelY: number;
  /** EBB hard limit is 25 000 steps/s per motor; leave headroom. */
  maxStepRate: number;
  /** Servo pulse range in 83.3 ns units mapped to 0 %…100 % pen height. */
  servoMin: number;
  servoMax: number;
  penUpPct: number;
  penDownPct: number;
  /** Time for the servo to sweep the full 0–100 % range, ms (sets SC,11/12 rate). */
  penRaiseFullMs: number;
  penLowerFullMs: number;
  /** Extra settle time after the servo arrives, ms. */
  penUpSettleMs: number;
  penDownSettleMs: number;
}

export interface MotionSettings {
  /** Pen-down drawing speed, mm/s. */
  speedDown: number;
  /** Pen-up travel speed, mm/s. */
  speedUp: number;
  /** Acceleration, mm/s². */
  accelDown: number;
  accelUp: number;
  /** Junction deviation (cornering tolerance), mm. Larger = faster corners. */
  cornering: number;
  /** Target command duration, ms. */
  sliceMs: number;
  /** Max deviation when merging tiny segments into one command, mm. */
  mergeTol: number;
  /** Pen-up gaps shorter than this keep the pen down, mm. */
  joinTol: number;
  returnHome: boolean;
  /**
   * Use the EBB's own acceleration (LM command, firmware ≥ 2.7): each command ramps its
   * speed smoothly instead of holding one speed, so curves run smoother.
   */
  firmwareAccel: boolean;
}

export const DEFAULT_MACHINE: MachineConfig = {
  stepsPerMm: 80,
  kinematics: "corexy",
  swapAxes: false,
  invertX: false,
  invertY: false,
  swapMotors: false,
  travelX: 297,
  travelY: 420,
  maxStepRate: 24000,
  servoMin: 9855,
  servoMax: 27831,
  penUpPct: 60,
  penDownPct: 30,
  penRaiseFullMs: 300,
  penLowerFullMs: 400,
  penUpSettleMs: 50,
  penDownSettleMs: 80,
};

export const DEFAULT_MOTION: MotionSettings = {
  speedDown: 40,
  speedUp: 120,
  accelDown: 800,
  accelUp: 1500,
  cornering: 0.02,
  sliceMs: 30,
  mergeTol: 0.01,
  joinTol: 0.05,
  returnHome: true,
  firmwareAccel: false,
};

/** Motor step positions for a point (absolute, from home). */
export function toSteps(p: Pt, m: MachineConfig): [number, number] {
  const px = m.swapAxes ? p.y : p.x;
  const py = m.swapAxes ? p.x : p.y;
  const x = (m.invertX ? -px : px) * m.stepsPerMm;
  const y = (m.invertY ? -py : py) * m.stepsPerMm;
  let a: number;
  let b: number;
  if (m.kinematics === "corexy") {
    a = x + y;
    b = x - y;
  } else {
    a = x;
    b = y;
  }
  if (m.swapMotors) [a, b] = [b, a];
  return [Math.round(a), Math.round(b)];
}

/** Inverse of toSteps (used by the simulator and for QS readback). */
export function fromSteps(s1: number, s2: number, m: MachineConfig): Pt {
  let a = s1;
  let b = s2;
  if (m.swapMotors) [a, b] = [b, a];
  let x: number;
  let y: number;
  if (m.kinematics === "corexy") {
    x = (a + b) / 2;
    y = (a - b) / 2;
  } else {
    x = a;
    y = b;
  }
  x /= m.stepsPerMm;
  y /= m.stepsPerMm;
  x = m.invertX ? -x : x;
  y = m.invertY ? -y : y;
  return m.swapAxes ? { x: y, y: x } : { x, y };
}

export type Dir = "right" | "left" | "toward" | "away";
const DIR_VEC: Record<Dir, [number, number]> = { right: [1, 0], left: [-1, 0], toward: [0, 1], away: [0, -1] };

/**
 * Direction calibration. With swapAxes/invert/swapMotors all off, the user reports where
 * the pen went for a +X command and a +Y command. Returns the flags that make +X go right
 * and +Y go toward the user, or null if the answers are inconsistent (e.g. both "right").
 */
export function solveDirections(plusX: Dir, plusY: Dir): Pick<MachineConfig, "swapAxes" | "invertX" | "invertY" | "swapMotors"> | null {
  // Observed matrix O: columns = physical motion for commanded +X and +Y (a signed permutation).
  const [a, c] = DIR_VEC[plusX];
  const [b, d] = DIR_VEC[plusY];
  if (Math.abs(a * d - b * c) !== 1) return null;
  // Correction S' = Oᵀ (inverse of a signed permutation), decomposed as diag(sx, sy) · (swap?).
  const s00 = a, s01 = c, s10 = b, s11 = d; // Oᵀ
  if (s01 === 0 && s10 === 0) return { swapAxes: false, invertX: s00 < 0, invertY: s11 < 0, swapMotors: false };
  return { swapAxes: true, invertX: s01 < 0, invertY: s10 < 0, swapMotors: false };
}

/** Largest speed (mm/s) along unit direction (ux, uy) that respects the motor step-rate limit. */
export function maxSpeedFor(ux: number, uy: number, m: MachineConfig): number {
  const k = m.kinematics === "corexy" ? Math.max(Math.abs(ux + uy), Math.abs(ux - uy)) : Math.max(Math.abs(ux), Math.abs(uy));
  return k > 1e-12 ? m.maxStepRate / (m.stepsPerMm * k) : Infinity;
}

export function servoPos(pct: number, m: MachineConfig): number {
  const p = Math.max(0, Math.min(100, pct));
  return Math.round(m.servoMin + ((m.servoMax - m.servoMin) * p) / 100);
}

/** SC,11/12 rate: position units per 24 ms tick to sweep the full range in `fullMs`. */
export function servoRate(fullMs: number, m: MachineConfig): number {
  const ticks = Math.max(1, fullMs / 24);
  return Math.max(1, Math.round(Math.abs(m.servoMax - m.servoMin) / ticks));
}

/** How long (ms) a pen move takes, including settle. */
export function penDelay(up: boolean, m: MachineConfig): number {
  const frac = Math.abs(m.penUpPct - m.penDownPct) / 100;
  const travel = (up ? m.penRaiseFullMs : m.penLowerFullMs) * frac;
  return Math.max(1, Math.min(65535, Math.round(travel + (up ? m.penUpSettleMs : m.penDownSettleMs))));
}

/** True for EBB firmware that has the LM command (2.7.0 and later). */
export function supportsLM(firmware: string): boolean {
  const [a, b] = firmware.split(".").map(Number);
  return Number.isFinite(a) && (a > 2 || (a === 2 && (b ?? 0) >= 7));
}

/** LM rate units per step/s: Rate = 2^31 × 40 µs × F. */
export const LM_RATE_PER_SPS = 2 ** 31 * 40e-6;
const LM_TICKS_PER_S = 25000;

/**
 * An LM command that moves (d1, d2) motor steps in `ms` milliseconds with the speed
 * ramping linearly from `vs` to `ve` (any units, only their ratio matters).
 * Returns null if the move is better sent as SM (too fast, or no motion).
 *
 * Safety: the end rate of every moving axis is kept well above zero, so the firmware
 * can never stall waiting for a last step, and its rate can never wrap around.
 */
export function lmMove(d1: number, d2: number, ms: number, vs: number, ve: number, maxRate: number): string | null {
  if ((d1 === 0 && d2 === 0) || ms < 1) return null;
  const T = ms / 1000;
  const sum = vs + ve;
  const fStart = sum > 1e-9 ? (2 * vs) / sum : 1; // start rate as a fraction of the average
  const parts: string[] = [];
  for (const d of [d1, d2]) {
    const n = Math.abs(d);
    if (n === 0) {
      parts.push("0,0,0");
      continue;
    }
    const avg = n / T; // steps/s
    let r0 = avg * fStart;
    let r1 = 2 * avg - r0;
    const floor = Math.min(avg, Math.max(50, 0.25 * avg));
    if (r1 < floor) {
      r1 = floor;
      r0 = 2 * avg - r1;
    }
    if (r0 < 0) {
      r0 = 0;
      r1 = 2 * avg;
    }
    if (Math.max(r0, r1) > maxRate) return null;
    // At least 1 unit (~0.00001 steps/s), so the sign of Rate always carries the direction
    // (a zero rate can't be negative, which would leave a reverse move with the wrong-signed Accel).
    const R0 = Math.max(1, Math.round(r0 * LM_RATE_PER_SPS));
    const R1 = r1 * LM_RATE_PER_SPS;
    const A = Math.round((R1 - R0) / (T * LM_TICKS_PER_S));
    // Direction from the sign of Rate (works on every LM firmware; Accel flips with it).
    const sgn = d < 0 ? -1 : 1;
    parts.push(`${sgn * R0},${n},${sgn * A}`);
  }
  return `LM,${parts.join(",")}`;
}

export const ebb = {
  version: () => "V",
  enableMotors: () => "EM,1,1", // 1/16 microstepping, also zeroes step position
  disableMotors: () => "EM,0,0",
  move: (ms: number, s1: number, s2: number) => `SM,${ms},${s1},${s2}`,
  pen: (up: boolean, delayMs: number) => `SP,${up ? 1 : 0},${Math.max(1, Math.min(65535, Math.round(delayMs)))}`,
  /** Configure servo: SC,4 = pen-up (Servo_Min), SC,5 = pen-down (Servo_Max), rates. */
  servoSetup: (m: MachineConfig) => [
    `SC,4,${servoPos(m.penUpPct, m)}`,
    `SC,5,${servoPos(m.penDownPct, m)}`,
    `SC,11,${servoRate(m.penRaiseFullMs, m)}`,
    `SC,12,${servoRate(m.penLowerFullMs, m)}`,
  ],
  queryMotors: () => "QM",
  querySteps: () => "QS",
  queryButton: () => "QB",
  estop: () => "ES",
};
