import { middle } from './camera';
import { type Box, type Op, OPS, type Pipe, plan, type Plan, SHAPES, type Source, type Vec3 } from './ops';

/** Something in a pipe that has an x, y and z, and where that point ends up in the finished shape. */
export interface Place { item: Source | Op; label: string; at: Vec3; /** Inside an operation that joins two shapes. */ nested: boolean }
type Move = (p: Vec3) => Vec3;

/** Everything that can be dragged, always in the same order. Follows each point through the operations that come after it. */
export function places(base: Box, pipe: Pipe): Place[] {
  const out: Place[] = [];
  const walk = (pipe: Pipe, p: Plan, after: Move, nested: boolean) => {
    const rest: Move[] = [];
    for (let i = p.stages.length - 1; i >= 0; i--) {
      const { op, before } = p.stages[i], map = op.on && OPS[op.id].map?.(op.values, before), then = after;
      rest[i] = then;
      if (map) after = (q) => then(map(q));
    }
    const { id, values } = p.source;
    if (id !== 'model') out.push({ item: pipe.source, label: SHAPES[id].label, at: after([values.x, values.y, values.z] as Vec3), nested });
    p.stages.forEach((s, i) => {
      if (!s.op.on) return;
      if (s.op.id === 'translate') out.push({ item: pipe.ops[i], label: OPS.translate.label, at: rest[i](middle(s.after)), nested });
      if (s.other) walk(pipe.ops[i].other!, s.other, rest[i], true);
    });
  };
  walk(pipe, plan(base, pipe), (q) => q, false);
  return out;
}

/** The same pipe with one item somewhere else. */
export function put({ source, ops }: Pipe, item: Source | Op, [x, y, z]: Vec3): Pipe {
  const moved = <T extends Source | Op>(it: T): T => (it === item ? { ...it, values: { ...it.values, x, y, z } } : it);
  return { source: moved(source), ops: ops.map((op) => (op.other ? { ...moved(op), other: put(op.other, item, [x, y, z]) } : moved(op))) };
}

type Dot = [number, number];
/** How far the dot moves on the screen per mm of each of x, y and z. */
export function slopes(show: (v: Vec3) => Dot, v: Vec3, h = 0.01): Dot[] {
  const a = show(v);
  return v.map((_, k) => { const b = show(v.map((x, i) => (i === k ? x + h : x)) as Vec3); return [(b[0] - a[0]) / h, (b[1] - a[1]) / h]; });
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
