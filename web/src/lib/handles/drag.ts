/** Turning a drag on the screen into a change of values: which way the dot moves, and solving for where it should be. */
import type { Vec3 } from '../ops';

export type Dot = [number, number];
/** How far the dot moves on the screen per mm of each of x, y and z. */
export function slopes(show: (v: Vec3) => Dot, v: Vec3, h = 0.01): Dot[] {
  const a = show(v);
  return v.map((_, k) => { const b = show(v.map((x, i) => (i === k ? x + h : x)) as Vec3); return [(b[0] - a[0]) / h, (b[1] - a[1]) / h]; });
}

/** How close, in degrees, the start of a drag has to run to an arm to move along that arm alone. */
export const LOCK = 20;
/**
 * Which of the axes in `among` a drag that starts in direction `d` on the screen moves along alone: the one whose arm
 * (direction `s`, either way) it runs within LOCK° of, or with `force` (Shift held) the nearest. None for a drag across.
 */
export function lockTo(s: Dot[], among: number[], d: Dot, force = false): number | undefined {
  const angle = (a: number) => {
    const n = Math.hypot(...s[a]) * Math.hypot(...d);
    return n ? (Math.acos(Math.min(1, Math.abs(s[a][0] * d[0] + s[a][1] * d[1]) / n)) * 180) / Math.PI : 90;
  };
  const best = among.reduce<number | undefined>((b, a) => (b === undefined || angle(a) < angle(b) ? a : b), undefined);
  return best !== undefined && (force || angle(best) < LOCK) ? best : undefined;
}

/** The two directions that can follow a pointer best, which is the plane that faces the viewer most. */
export function facing(s: Dot[]): number[] {
  const area = ([i, j]: number[]) => Math.abs(s[i][0] * s[j][1] - s[i][1] * s[j][0]);
  return [[0, 1], [0, 2], [1, 2]].reduce((a, b) => (area(b) > area(a) ? b : a));
}

/** Changes the coordinates named in `free` (one or two) until the dot is at `to`, or as close as it gets. */
export function reach(show: (v: Vec3) => Dot, from: Vec3, free: number[], to: Dot, limit: (v: number, k: number) => number, h = 0.01): Vec3 {
  let v = [...from] as Vec3;
  for (let step = 0; step < 4; step++) {
    const now = show(v), r: Dot = [to[0] - now[0], to[1] - now[1]], s = slopes(show, v, h);
    const [a, b] = free.map((k) => s[k]);
    let by: number[];
    if (free.length > 1) {
      const det = a[0] * b[1] - a[1] * b[0];
      if (Math.abs(det) < 1e-6) break;
      by = [(r[0] * b[1] - r[1] * b[0]) / det, (a[0] * r[1] - a[1] * r[0]) / det];
    } else by = [(r[0] * a[0] + r[1] * a[1]) / (a[0] * a[0] + a[1] * a[1] || 1)];
    v = v.map((x, k) => (free.includes(k) ? limit(x + by[free.indexOf(k)], k) : x)) as Vec3;
    if (Math.hypot(...by) < h) break;
  }
  return v;
}
