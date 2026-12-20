/** The shapes and Move operations that can be dragged about, and turning or moving them. */
import { middle } from '../camera';
import { AXES, type Axis, type Box, create, type Op, OPS, type Pipe, plan, type Plan, SHAPES, type Source, type Vec3 } from '../ops';
import { carry, type Move } from './carry';

/**
 * Something that can be dragged: a whole pipe (`placed`), or a Move operation somewhere in the middle of one.
 * `at` is where its middle ends up in the finished shape, `hub` where that is before the pipe is turned and moved.
 */
export interface Place { pipe: Pipe; item: Source | Op; label: string; at: Vec3; hub: Vec3; placed: boolean; /** Inside an operation that joins two shapes. */ nested: boolean }
export type Turn = { axis: Axis; degrees: number };
/** How a pipe is placed: turned about the axes one after the other, then moved. */
export interface Stance { turns: Turn[]; move: Vec3 }

/** The operations that place a pipe: the last rotations and the Move after them, before another shape is joined to it. */
function tail(ops: Op[]): { from: number; move?: number; end: number } {
  const join = ops.findIndex((op) => op.other), end = join < 0 ? ops.length : join, is = (i: number, id: string) => ops[i]?.on && ops[i].id === id;
  const move = is(end - 1, 'translate') ? end - 1 : undefined;
  let from = move ?? end;
  while (is(from - 1, 'rotate')) from--;
  return { from, move, end };
}
export const placing = ({ ops }: Pipe): Op[] => { const { from, end } = tail(ops); return ops.slice(from, end); };
const coords = ({ values: v }: Source | Op) => [v.x, v.y, v.z] as Vec3;
export function stance(pipe: Pipe): Stance {
  const ops = placing(pipe), move = ops.at(-1)?.id === 'translate' ? ops.pop() : undefined;
  return { turns: ops.map(({ values: { axis, degrees } }) => ({ axis, degrees }) as Turn), move: move ? coords(move) : [0, 0, 0] };
}

/** Writes a stance into a pipe, adding the operations it needs. `done` removes those that do nothing. Returns false if there is no room for them. */
export function settle(pipe: Pipe, { turns, move }: Stance, unit: number, room = Infinity, done = false): boolean {
  const { from, move: at } = tail(pipe.ops), old = placing(pipe);
  const want = turns.filter((t) => !done || t.degrees).map((t) => create('rotate', { ...t }, unit));
  if (move.some(Boolean) || (at !== undefined && !done)) want.push(create('translate', { x: move[0], y: move[1], z: move[2] }, unit));
  if (want.length - old.length > room) return false;
  const next = want.map((op, i) => (old[i]?.id === op.id ? Object.assign(old[i], { values: op.values }) : op));
  if (next.length !== old.length || next.some((op, i) => op !== old[i])) pipe.ops.splice(from, old.length, ...next);
  return true;
}

/** Everything that can be dragged, always in the same order. Follows each point through the operations that come after it. */
export function places(base: Box, pipe: Pipe): Place[] {
  const out: Place[] = [], m = middle(base);
  // A model turns about its own z axis if it stands around it, so that a plain turn needs no Move.
  const heart: Vec3 = [base.lo[0] < 0 && base.hi[0] > 0 ? 0 : m[0], base.lo[1] < 0 && base.hi[1] > 0 ? 0 : m[1], m[2]];
  const walk = (pipe: Pipe, p: Plan, after: Move, nested: boolean) => {
    const { from, move } = tail(pipe.ops), { id } = p.source, { maps, rest, all } = carry(p, after);
    const start: Vec3 = id === 'model' ? heart : [0, 0, 0];
    out.push({ pipe, item: pipe.source, label: id === 'model' ? 'model' : SHAPES[id].label, at: all(start), hub: maps.slice(0, from).reduce((q, map) => map?.(q) ?? q, start), placed: true, nested });
    p.stages.forEach((s, i) => {
      if (!s.op.on) return;
      const item = pipe.ops[i], at = middle(s.after);
      if (s.op.id === 'translate' && i !== move) out.push({ pipe, item, label: OPS.translate.label, at: rest[i](at), hub: at, placed: false, nested });
      if (s.other) walk(item.other!, s.other, rest[i], true);
    });
  };
  walk(pipe, plan(base, pipe), (q) => q, false);
  return out;
}

/** Which place the open line belongs to: the first line of a pipe, one of the lines that place it, or a Move elsewhere. */
export const opened = (all: Place[], item?: Source | Op): number => (item ? all.findIndex((p) => p.item === item || (p.placed && placing(p.pipe).includes(item as Op))) : -1);
export const where = (p: Place): Vec3 => (p.placed ? stance(p.pipe).move : coords(p.item));
export function put(p: Place, move: Vec3, unit: number, room?: number): boolean {
  if (p.placed) return settle(p.pipe, { turns: stance(p.pipe).turns, move }, unit, room);
  Object.assign(p.item.values, { x: move[0], y: move[1], z: move[2] });
  return true;
}

const tidy = (x: number) => Math.round(x * 10) / 10 || 0;
/** An angle from -180 (not included) to 180. */
export const wrap = (a: number) => tidy(a - 360 * Math.ceil((a - 180) / 360));
/** Rotate's map ignores the box. */
const NOWHERE: Box = { lo: [0, 0, 0], hi: [0, 0, 0] };
const spin = (turns: Turn[], p: Vec3) => turns.reduce<Vec3>((q, t) => OPS.rotate.map!(t, NOWHERE)!(q), p);

/** The same stance turned further about an axis, with the hub staying where it is. Never needs more than three rotations. */
export function turned({ turns, move }: Stance, hub: Vec3, axis: Axis, by: number, step: number): Stance {
  let next = turns;
  if (by && turns.at(-1)?.axis === axis) next = [...turns.slice(0, -1), { axis, degrees: wrap(turns.at(-1)!.degrees + by) }];
  else if (by) next = [...turns, { axis, degrees: wrap(by) }];
  if (next.length > 3) {
    const [x, y, z] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((e) => spin(next, e)), deg = 180 / Math.PI, flat = Math.hypot(x[0], x[1]) < 1e-6;
    const about = [flat ? Math.atan2(-z[1], y[1]) : Math.atan2(y[2], z[2]), -Math.asin(Math.min(1, Math.max(-1, x[2]))), flat ? 0 : Math.atan2(x[1], x[0])];
    next = about.map((a, i) => ({ axis: AXES[i], degrees: wrap(a * deg) })).filter((t) => t.degrees);
  }
  const a = spin(turns, hub), b = spin(next, hub);
  return { turns: next, move: move.map((x, i) => (Math.abs(a[i] - b[i]) < step / 2 ? x : Number((Math.round((x + a[i] - b[i]) / step) * step).toPrecision(9)) || 0)) as Vec3 };
}
