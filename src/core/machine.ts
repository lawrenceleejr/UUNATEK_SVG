/** Machine configuration for the iDraw H SE (EBB firmware, CoreXY) and EBB command builders. */
import type { Pt } from "./geom";

export interface MachineConfig {
  /** Axis resolution. 0.0125 mm/step at 16× microstepping → 80 steps/mm. */
  stepsPerMm: number;
  kinematics: "corexy" | "cartesian";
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
}

export const DEFAULT_MACHINE: MachineConfig = {
  stepsPerMm: 80,
  kinematics: "corexy",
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
};

/** Motor step positions for a point (absolute, from home). */
export function toSteps(p: Pt, m: MachineConfig): [number, number] {
  const x = (m.invertX ? -p.x : p.x) * m.stepsPerMm;
  const y = (m.invertY ? -p.y : p.y) * m.stepsPerMm;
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
  return { x: m.invertX ? -x : x, y: m.invertY ? -y : y };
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
