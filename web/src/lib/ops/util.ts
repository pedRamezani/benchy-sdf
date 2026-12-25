/** Small helpers for defining operations: controls, rounding, boxes. */
import { type Box, type ChoiceParam, type NumberParam, type OpDef, type Param, type ShapeDef, type TextParam, type Values, type ValuesOf, type Vec3 } from './types';

export const num = <K extends string>(key: K, label: string, min: number, max: number, step: number, value: number, unit = ' mm'): NumberParam<K> =>
  ({ key, label, min, max, step, value, unit });
export const pick = <K extends string, O extends string>(key: K, label: string, options: readonly O[], value: O = options[0], names?: Partial<Record<O, string>>): ChoiceParam<K, O> =>
  ({ key, label, options, value, ...(names && { names }) });
export const text = <K extends string>(key: K, label: string, value: string, check: (v: string) => string | undefined): TextParam<K> =>
  ({ key, label, value, text: true, check });
/** An operation whose functions get its values typed by its controls. */
export const op = <const P extends readonly Param[]>(d: OpDef<ValuesOf<P>> & { params: P }) => d;
/** A shape whose functions get its values typed by its controls. */
export const shape = <const P extends readonly Param[]>(d: ShapeDef<ValuesOf<P>> & { params: P }): ShapeDef => d;

/**
 * How many times larger than the boat a model is, as 1, 2 or 5 times a power of ten. Every length a control
 * offers is multiplied by it, so the ranges suit a ring as well as a vase.
 */
export function unitFor(b: Box): number {
  const x = Math.hypot(...b.lo.map((l, i) => b.hi[i] - l)) / 82.6, p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return tidy(p * (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10));
}
export const tidy = (x: number) => Number(x.toPrecision(9));
export const factor = (p: Param, unit: number) => (!isNumber(p) ? 1 : p.unit === ' mm' ? unit : p.unit === '°/mm' ? 1 / unit : 1);
export const isNumber = (p: Param): p is NumberParam => 'min' in p;
export const isChoice = (p: Param): p is ChoiceParam => 'options' in p;
export const isText = (p: Param): p is TextParam => 'text' in p;
/** The entry of a table under a name that may not be in it, such as one read from a link. */
export const entry = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
export const AXES = ['x', 'y', 'z'] as const;
export type Axis = (typeof AXES)[number];
export const r2 = (x: number) => Math.round(x * 100) / 100;
export const span = (b: Box, a: number): [number, number] => [r2(b.lo[a]), r2(b.hi[a])];
export const center = (b: Box) => b.lo.map((x, i) => r2((x + b.hi[i]) / 2)) as Vec3;
/** Where Elongate cuts: the middle of the box, moved by its Cut values. */
export const cutAt = (v: Values, b: Box) => center(b).map((c, i) => r2(c + Number(v[`c${AXES[i]}`] ?? 0))) as Vec3;
export const rad = (d: number) => (d * Math.PI) / 180;
export const smooth = (t: number) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
export const grow = (b: Box, r: number): Box => ({ lo: b.lo.map((x) => x - r) as Vec3, hi: b.hi.map((x) => x + r) as Vec3 });

/** Bounding box of a box pushed through a continuous map, sampled on a lattice with a small margin. */
export function warp(b: Box, fn: (p: Vec3) => Vec3): Box {
  const N = 10, lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) for (let k = 0; k <= N; k++) {
    const t = [i, j, k], q = fn(b.lo.map((x, a) => x + ((b.hi[a] - x) * t[a]) / N) as Vec3);
    for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); }
  }
  return grow({ lo, hi }, 0.5);
}

export const named = (v: Values, keys: readonly string[], skip: number) =>
  keys.filter((k) => v[k] !== skip).map((k) => `${k}=${v[k]}`).join(', ');

export const tuple = (p: Vec3) => `(${p.join(', ')})`;
export const route = (v: Record<'vx' | 'vy' | 'vz' | 'x' | 'y' | 'z', number>): Vec3[] => [[0, 0, 0], [v.vx, v.vy, v.vz], [v.x, v.y, v.z]];
/** Four stations at equal steps along the length; the stern one stays where it is. */
export const stations = (v: Record<`${'y' | 'z'}${1 | 2 | 3}`, number>, b: Box): Vec3[] => {
  const [lo, hi] = span(b, 0);
  return [[lo, 0, 0], [r2(lo + (hi - lo) / 3), v.y1, v.z1], [r2(lo + ((hi - lo) * 2) / 3), v.y2, v.z2], [hi, v.y3, v.z3]];
};
