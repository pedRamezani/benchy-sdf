import { middle } from './camera';
import { rad } from './ops/util';
import { path } from './path';
import { AXES, type Box, create, cutAt, type Op, OPS, route, stations, type Pipe, plan, type Plan, SHAPES, type Source, type Vec3 } from './ops';

/**
 * Something that can be dragged: a whole pipe (`placed`), or a Move operation somewhere in the middle of one.
 * `at` is where its middle ends up in the finished shape, `hub` where that is before the pipe is turned and moved.
 */
export interface Place { pipe: Pipe; item: Source | Op; label: string; at: Vec3; hub: Vec3; placed: boolean; /** Inside an operation that joins two shapes. */ nested: boolean }
export interface Turn { axis: string; degrees: number }
/** How a pipe is placed: turned about the axes one after the other, then moved. */
export interface Stance { turns: Turn[]; move: Vec3 }
type Move = (p: Vec3) => Vec3;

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
    const rest: Move[] = [], { from, move } = tail(pipe.ops), { id } = p.source;
    const maps = p.stages.map(({ op, before }) => (op.on ? OPS[op.id].map?.(op.values, before) : undefined));
    for (let i = maps.length - 1; i >= 0; i--) {
      const map = maps[i], then = after;
      rest[i] = then;
      if (map) after = (q) => then(map(q));
    }
    const start: Vec3 = id === 'model' ? heart : [0, 0, 0];
    out.push({ pipe, item: pipe.source, label: id === 'model' ? 'model' : SHAPES[id].label, at: after(start), hub: maps.slice(0, from).reduce((q, map) => map?.(q) ?? q, start), placed: true, nested });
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

/** How far a cut face reaches past the shape on each side, as a part of the box. */
const OVERHANG = 0.08;
/** Points along each edge of a face, so that a later bend shows on its outline. */
const EDGE = 16;

/** A point of a path that can be dragged: which values hold its x, y and z (none where it cannot move that way). */
export interface Knob { keys: (string | undefined)[]; label: string; at: Vec3; /** What its arms are called, where that is not the axis. */ names?: (string | undefined)[] }
/** What the open operation shows in the view: planes it cuts along, the path it runs on and the points that set it. */
export interface Guides { faces: Vec3[][]; curves: Vec3[][]; knobs: Knob[]; /** Where the open operation is: its index in each pipe on the way down. */ trail: number[] }

/** A rectangle square to axis `a` at `at`, a little larger than the box across it. */
function face(a: number, at: Vec3[number], { lo, hi }: Box, move: Move): Vec3[] {
  const [j, l] = [(a + 1) % 3, (a + 2) % 3], pad = (n: number) => (hi[n] - lo[n]) * OVERHANG, out: Vec3[] = [];
  const corners: [number, number][] = [[lo[j] - pad(j), lo[l] - pad(l)], [hi[j] + pad(j), lo[l] - pad(l)], [hi[j] + pad(j), hi[l] + pad(l)], [lo[j] - pad(j), hi[l] + pad(l)]];
  corners.forEach(([u, w], n) => {
    const [u2, w2] = corners[(n + 1) % 4];
    for (let e = 0; e < EDGE; e++) {
      const t = e / EDGE, q = [0, 0, 0] as Vec3;
      q[a] = at; q[j] = u + (u2 - u) * t; q[l] = w + (w2 - w) * t;
      out.push(move(q));
    }
  });
  return out;
}

/** Points along a bent or wavy line. */
const SAMPLES = 96;
/** Points on a ring. */
const RING = 64;
/** The z axis, from a little below the box to a little above it. */
const upright = ({ lo, hi }: Box): Vec3[] => { const pad = (hi[2] - lo[2]) * OVERHANG; return [[0, 0, lo[2] - pad], [0, 0, hi[2] + pad]]; };

/** A plane across `axis` at `at`, with a dot in its middle that moves it. */
const plane = (v: any, before: Box): Omit<Guides, 'trail'> => {
  const a = AXES.indexOf(v.axis), m = middle(before);
  return { faces: [face(a, v.at, before, (q) => q)], curves: [], knobs: [{ keys: AXES.map((_, i) => (i === a ? 'at' : undefined)), label: 'the plane', at: m.map((x, i) => (i === a ? v.at : x)) as Vec3 }] };
};

/** What the guides of each operation are, in its own space: `before` is the box it gets, `after` the one it makes. */
const GUIDES: Record<string, (v: any, before: Box, after: Box) => Omit<Guides, 'trail'>> = {
  // The faces of the two halves, with the gap Elongate fills between them; one pair per axis it lengthens.
  // A dot in the gap moves the cut, one on each face changes the length.
  elongate: (v, before, after) => {
    const c = cutAt(v, before), m = middle(after), out: Omit<Guides, 'trail'> = { faces: [], curves: [], knobs: [] };
    AXES.forEach((k, a) => {
      if (!v[k]) return;
      const on = (at: number, key: string, label: string) => ({ keys: AXES.map((_, i) => (i === a ? key : undefined)), label, at: m.map((x, i) => (i === a ? at : x)) as Vec3 });
      for (const at of [c[a] - v[k] / 2, c[a] + v[k] / 2]) out.faces.push(face(a, at, after, (q) => q));
      out.knobs.push(on(c[a], `c${k}`, `the cut along ${k}`), on(c[a] - v[k] / 2, k, `a face of the gap along ${k}`), on(c[a] + v[k] / 2, k, `a face of the gap along ${k}`));
    });
    return out;
  },
  // The line it turns about.
  twist: (_, before) => ({ faces: [], curves: [upright(before)], knobs: [] }),
  // The line it is centred on, and rings under the shape where the lift starts and where it is complete. The dot on
  // the outer ring sets how far out that is and, upward, how high.
  bend_radial: (v, before) => {
    const z = before.lo[2], ring = (r: number, h: number) => Array.from({ length: RING + 1 }, (_, n) => [r * Math.cos((2 * Math.PI * n) / RING), r * Math.sin((2 * Math.PI * n) / RING), h] as Vec3);
    return {
      faces: [], curves: [upright({ lo: before.lo, hi: [before.hi[0], before.hi[1], before.hi[2] + Math.max(0, v.dz)] }), ring(v.r0, z), ring(v.r1, z + v.dz)],
      knobs: [
        { keys: ['r0', undefined, undefined], label: 'where the lift starts', at: [v.r0, 0, z], names: ['radius'] },
        { keys: ['r1', undefined, 'dz'], label: 'where the lift is complete, and how high', at: [v.r1, 0, z + v.dz], names: ['radius', undefined, 'lift'] }
      ]
    };
  },
  // The arc the bottom of the length curls into; the dot at its end sets the angle.
  bend: (v, before) => {
    const map = OPS.bend.map!(v, before) ?? ((q: Vec3) => q), [lo, hi] = [before.lo[0], before.hi[0]], z = before.lo[2];
    const arc = Array.from({ length: SAMPLES + 1 }, (_, n) => map([lo + ((hi - lo) * n) / SAMPLES, 0, z]));
    return { faces: [], curves: [arc], knobs: [{ keys: [undefined, undefined, 'degrees'], label: 'the end of the bend', at: arc[SAMPLES], names: [undefined, undefined, 'angle'] }] };
  },
  // The wave through the middle of the shape. A dot on the crest nearest the middle shifts it along and sets its
  // height; one on the neighbouring crest that is more inside the shape sets the length. The line reaches both.
  wave: (v, before) => {
    const a = AXES.indexOf(v.along), b = AXES.indexOf(v.toward), m = middle(before), map = OPS.wave.map!(v, before)!, [lo, hi] = [before.lo[a], before.hi[a]];
    const at = (x: number) => map(m.map((c, i) => (i === a ? x : c)) as Vec3), L = v.wavelength;
    // sin(2 pi x / L + phase) is 1 at a crest. Which crest depends on the length only, so that the dot moves smoothly
    // with the shift while it is dragged, even past 360°.
    const crest = L / 4 - (rad(v.phase) / (2 * Math.PI)) * L + Math.round((m[a] - L / 4) / L) * L;
    const next = crest + (hi - crest >= crest - lo ? L : -L), from = Math.min(lo, next), to = Math.max(hi, next);
    const knob = (x: number, keys: [string, string?], label: string, names: [string, string?]): Knob => ({
      keys: AXES.map((_, i) => (i === a ? keys[0] : i === b ? keys[1] : undefined)), label, at: at(x), names: AXES.map((_, i) => (i === a ? names[0] : i === b ? names[1] : undefined))
    });
    return {
      faces: [], curves: [Array.from({ length: SAMPLES + 1 }, (_, n) => at(from + ((to - from) * n) / SAMPLES))],
      knobs: [knob(crest, ['phase', 'amplitude'], 'a crest of the wave', ['shift', 'height']), knob(next, ['wavelength'], 'the next crest', ['length'])]
    };
  },
  cut: (v, before) => plane(v, before),
  symmetrize: (v, before) => plane(v, before),
  // Where the middle of the shape travels.
  sweep: (v, before) => {
    const m = middle(before), at = (q: Vec3) => q.map((x, i) => x + m[i]) as Vec3;
    return {
      faces: [], curves: [path(route(v)).position.map(at)],
      knobs: [{ keys: ['vx', 'vy', 'vz'], label: 'the point the path passes through', at: at([v.vx, v.vy, v.vz]) }, { keys: ['x', 'y', 'z'], label: 'the end of the path', at: at([v.x, v.y, v.z]) }]
    };
  },
  // The line the length is laid along; the stations keep their place along it.
  follow: (v, before) => {
    const s = stations(v, before);
    return { faces: [], curves: [path(s).position], knobs: ['1/3 of the way', '2/3 of the way', 'the end'].map((label, n) => ({ keys: [undefined, `y${n + 1}`, `z${n + 1}`], label: `the path at ${label}`, at: s[n + 1] })) };
  }
};

/** What the panel says about the handles an operation has in the view, if any. */
export function dragHint(op: Op, before: Box, after: Box): string | undefined {
  if (op.id === 'translate') return 'Drag the dot in the view, or one of its arms to move along one axis.';
  const n = GUIDES[op.id]?.(op.values, before, after).knobs.length ?? 0;
  return n ? `Drag the ${n > 1 ? 'dots' : 'dot'} in the view, or an arm to change one value.` : undefined;
}

/** The guides of the open operation, carried through the operations after it into the finished shape. */
export function guides(base: Box, pipe: Pipe, selected?: Source | Op): Guides {
  const out: Guides = { faces: [], curves: [], knobs: [], trail: [] };
  const walk = (pipe: Pipe, p: Plan, after: Move, trail: number[]) => {
    const maps = p.stages.map(({ op, before }) => (op.on ? OPS[op.id].map?.(op.values, before) : undefined)), rest: Move[] = [];
    for (let i = maps.length - 1; i >= 0; i--) {
      const map = maps[i], then = after;
      rest[i] = then;
      if (map) after = (q) => then(map(q));
    }
    p.stages.forEach((s, i) => {
      if (s.other) walk(pipe.ops[i].other!, s.other, rest[i], [...trail, i]);
      const make = GUIDES[s.op.id];
      if (!s.op.on || s.op !== selected || !make) return;
      const g = make(s.op.values, s.before, s.after), go = rest[i];
      Object.assign(out, { faces: g.faces.map((f) => f.map(go)), curves: g.curves.map((c) => c.map(go)), knobs: g.knobs.map((k) => ({ ...k, at: go(k.at) })), trail: [...trail, i] });
    });
  };
  walk(pipe, plan(base, pipe), (q) => q, []);
  return out;
}
/** The operation a trail leads to. */
export const opAt = (pipe: Pipe, trail: number[]): Op => trail.slice(1).reduce((op, i) => op.other!.ops[i], pipe.ops[trail[0]]);

/** Where something is, and putting it elsewhere. */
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
const spin = (turns: Turn[], p: Vec3) => turns.reduce<Vec3>((q, t) => OPS.rotate.map!(t, undefined as any)!(q), p);

/** The same stance turned further about an axis, with the hub staying where it is. Never needs more than three rotations. */
export function turned({ turns, move }: Stance, hub: Vec3, axis: string, by: number, step: number): Stance {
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

type Dot = [number, number];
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
    if (b) {
      const det = a[0] * b[1] - a[1] * b[0];
      if (Math.abs(det) < 1e-6) break;
      by = [(r[0] * b[1] - r[1] * b[0]) / det, (a[0] * r[1] - a[1] * r[0]) / det];
    } else by = [(r[0] * a[0] + r[1] * a[1]) / (a[0] * a[0] + a[1] * a[1] || 1)];
    v = v.map((x, k) => (free.includes(k) ? limit(x + by[free.indexOf(k)], k) : x)) as Vec3;
    if (Math.hypot(...by) < h) break;
  }
  return v;
}
