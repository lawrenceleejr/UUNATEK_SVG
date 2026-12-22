/** When a running plot will finish, corrected by how fast it has really been going. */

export interface Pace {
  /** Wall-clock time the run started, ms. */
  wall: number;
  /** Planned time at which it started, s. */
  t: number;
  /** Time spent waiting for a person (pen changes), ms. */
  waited: number;
  /** Real seconds per planned second, assumed until there is enough to measure. */
  guess: number;
}

/** Planned seconds to watch before trusting the measured pace. */
const MEASURE = 20;

/** Real seconds left at wall-clock time `now`, having reached planned time `t` of `duration`. */
export function secondsLeft(p: Pace, now: number, t: number, duration: number): number {
  const done = t - p.t;
  const real = (now - p.wall - p.waited) / 1000;
  const f = Math.min(1, Math.max(0, done / MEASURE));
  const measured = done > 0 && real > 0 ? real / done : p.guess;
  return Math.max(0, duration - t) * (p.guess * (1 - f) + measured * f);
}
