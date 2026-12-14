import type { Box, Vec3 } from './ops';

export interface Camera { az: number; el: number; zoom: number }
/** A camera in place. `right`, `up` and `back` are its axes. */
export interface View { eye: Vec3; right: Vec3; up: Vec3; back: Vec3 }
/** The preview in CSS pixels. `covered` of them at the bottom are hidden, and the picture is centred in the rest. */
export interface Frame { width: number; height: number; covered: number }

/** Half the width of the picture at distance 1. The shader in shader.ts has the same number. */
export const LENS = 0.35;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const middle = (b: Box) => b.lo.map((x, i) => (x + b.hi[i]) / 2) as Vec3;

/** Looks at `aim` from a distance that fits a shape the size of `start`. */
export function look({ az, el, zoom }: Camera, aim: Vec3, start: Box): View {
  const back: Vec3 = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)], right: Vec3 = [-Math.sin(az), Math.cos(az), 0];
  const up: Vec3 = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  const far = (zoom * 3.9 * 0.93 * Math.hypot(...start.lo.map((x, i) => start.hi[i] - x))) / 2;
  return { eye: back.map((x, i) => x * far + aim[i]) as Vec3, right, up, back };
}

/** Where a point shows up, in CSS pixels from the top left, and how many of them a mm is there. */
export function project(v: View, { width, height, covered }: Frame, p: Vec3): { x: number; y: number; scale: number } {
  const q = p.map((x, i) => x - v.eye[i]) as Vec3, depth = Math.max(1e-6, -dot(q, v.back)), scale = Math.min(width, height - covered) / 2 / LENS / depth;
  return { x: width / 2 + dot(q, v.right) * scale, y: (height - covered) / 2 - dot(q, v.up) * scale, scale };
}
