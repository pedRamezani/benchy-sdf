/** What the open operation shows in the view: the planes it cuts along, the line it follows, and dots that set it. */
import { middle } from '../camera';
import { AXES, type Axis, type Box, cutAt, type Op, type OpId, OPS, type Pipe, plan, type Plan, route, type Source, stations, type Values, type ValuesFor, type Vec3 } from '../ops';
import { rad } from '../ops/util';
import { path } from '../path';
import { carry, type Move } from './carry';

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
const plane = (v: { axis: Axis; at: number }, before: Box): Shown => {
  const a = AXES.indexOf(v.axis), m = middle(before);
  return { faces: [face(a, v.at, before, (q) => q)], curves: [], knobs: [{ keys: AXES.map((_, i) => (i === a ? 'at' : undefined)), label: 'the plane', at: m.map((x, i) => (i === a ? v.at : x)) as Vec3 }] };
};

/** What one operation shows, before it is carried into the finished shape. */
type Shown = Omit<Guides, 'trail'>;
/** Makes what an operation shows from its values. A method, so that one taking narrower values still fits. */
type Make<V> = { make(v: V, before: Box, after: Box): Shown }['make'];

/** What the guides of each operation are, in its own space: `before` is the box it gets, `after` the one it makes. */
const GUIDES: { [K in OpId]?: Make<ValuesFor<K>> } = {
  // The faces of the two halves, with the gap Elongate fills between them; one pair per axis it lengthens.
  // A dot in the gap moves the cut, one on each face changes the length.
  elongate: (v, before, after) => {
    const c = cutAt(v, before), m = middle(after), out: Shown = { faces: [], curves: [], knobs: [] };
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
const lookup: Partial<Record<string, Make<Values>>> = GUIDES;

export function dragHint(op: Op, before: Box, after: Box): string | undefined {
  if (op.id === 'translate') return 'Drag the dot in the view, or one of its arms to move along one axis.';
  const n = lookup[op.id]?.(op.values, before, after).knobs.length ?? 0;
  return n ? `Drag the ${n > 1 ? 'dots' : 'dot'} in the view, or an arm to change one value.` : undefined;
}

/** The guides of the open operation, carried through the operations after it into the finished shape. */
export function guides(base: Box, pipe: Pipe, selected?: Source | Op): Guides {
  const out: Guides = { faces: [], curves: [], knobs: [], trail: [] };
  const walk = (pipe: Pipe, p: Plan, after: Move, trail: number[]) => {
    const { rest } = carry(p, after);
    p.stages.forEach((s, i) => {
      if (s.other) walk(pipe.ops[i].other!, s.other, rest[i], [...trail, i]);
      const make = lookup[s.op.id];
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
