/** What the preview draws to drag things by, in CSS pixels: arms, rings and outlines. */
import { type Frame, project, type View } from '../camera';
import type { NumberParam, Vec3 } from '../ops';
import type { Dot } from './drag';

/** How long the arm along the axis that moves a dot fastest is drawn; the others are shorter in proportion. */
export const ARM = 64;
/** Arms shorter than this point almost at the viewer, where a few pixels would be many mm, and are left out. */
export const SHORTEST = 14;
/** The radius of the rings that turn a shape. */
export const RING = 62;
/** Beyond this part of its radius from a ring, a drag turns in steps of 1° instead of 15°. */
export const OUTSIDE = 1.4;
/** Pixels a pointer moves before a drag starts: enough to tell which way it goes. */
export const START = 6;

/** An SVG path through points of the model. */
export const outline = (view: View, frame: Frame, points: Vec3[]) =>
  `M${points.map((q) => { const { x, y } = project(view, frame, q); return `${x.toFixed(1)} ${y.toFixed(1)}`; }).join('L')}`;

export interface Arm { k: number; x: number; y: number; length: number }
/** An arm per axis from pixels per mm along it (`s`), the fastest `long` drawn ARM long. Those too short to grab are left out. */
export const armsOf = (s: Dot[], long: number): Arm[] =>
  s.map(([x, y], k) => ({ k, x: (x / long) * ARM, y: (y / long) * ARM, length: (Math.hypot(x, y) / long) * ARM })).filter((a) => a.length > SHORTEST);
/** The fastest of the directions `s`, so that an axis pointing at the viewer looks short beside it. */
export const longest = (s: Dot[]) => Math.max(...s.map((d) => Math.hypot(...d)), 1e-9);

/** The two axes the ring about axis `k` lies in, in the order it turns. */
export const across = (k: number): [number, number] => [(k + 1) % 3, (k + 2) % 3];

export interface Ring { k: number; front: string; back: string; x: number; y: number }
/**
 * The ring that turns about axis `k`, as the half in front and the half behind, from pixels per mm along each axis
 * (`s`, the fastest `long`) and the direction to the viewer. `x`, `y` is where its label goes: just outside the point
 * nearest the viewer.
 */
export function ring(k: number, s: Dot[], long: number, toViewer: Vec3): Ring {
  const [i, j] = across(k), N = 72;
  const spot = (n: number) => {
    const t = (2 * Math.PI * n) / N, c = Math.cos(t), d = Math.sin(t);
    return { x: ((c * s[i][0] + d * s[j][0]) / long) * RING, y: ((c * s[i][1] + d * s[j][1]) / long) * RING, near: c * toViewer[i] + d * toViewer[j] };
  };
  let front = '', back = '', best = spot(0);
  // Starts where the ring goes out of sight, so each half is one line.
  const from = Math.round((Math.atan2(toViewer[j], toViewer[i]) / 2 / Math.PI + 0.25) * N);
  for (let n = 0; n < N; n++) {
    const a = spot(from + n), b = spot(from + n + 1), to = `L${b.x.toFixed(1)} ${b.y.toFixed(1)}`, start = `M${a.x.toFixed(1)} ${a.y.toFixed(1)}`;
    if (n >= N / 2) front += (front ? '' : start) + to;
    else back += (back ? '' : start) + to;
    if (a.near > best.near) best = a;
  }
  const far = Math.hypot(best.x, best.y) || 1;
  return { k, front, back, x: best.x * (1 + 14 / far), y: best.y * (1 + 14 / far) };
}

/** An angle that goes all the way round: a drag carries on past 360° instead of stopping, and the control gets it wrapped. */
export const turns = (p: NumberParam) => p.unit === '°' && p.min === 0 && p.max === 360;
/** A value as the control keeps it: on its steps, and for an angle that goes round, from 0 to 360. */
export const snap = (x: number, p: NumberParam) => {
  const w = turns(p) ? ((x % 360) + 360) % 360 : x;
  return Number((Math.round(w / p.step) * p.step).toPrecision(9)) % (turns(p) ? 360 : Infinity) || 0;
};
