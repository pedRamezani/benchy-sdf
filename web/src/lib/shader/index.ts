/** The GLSL of a shape: one function per operation, read by the programs in programs.ts. */
import { MAX_SLOTS, measures, type Op, OPS, type Plan, SHAPES, type Stage } from '../ops';
import { NODES, path } from '../path';
import { HEAD, measured, SLOTS } from './glsl';

export { MEASURE, SAMPLE, VERTEX, VIEW } from './programs';

/** Deformed shapes whose distances are measured, at most. Further ones are used as they are. */
export const MAX_GRIDS = 4;
/** A part of a shape whose distances have to be measured before the rest can be drawn. */
export interface Grid { /** Ends in `float map(vec3 p)`. */ source: string; part: Plan; /** Width of the seam that needs them. */ seam: number }

/**
 * GLSL for a pipe and everything nested in it, ending in `float map(vec3 p)`, and the grids it reads. Equal text means nothing to recompile.
 * With `skip`, also `float ghost(vec3 p)`: the same shape without that operation, which the preview shows see-through where it has more.
 */
export function field(p: Plan, skip?: Op): { source: string; grids: Grid[] } {
  let src = HEAD(all(p).some((s) => measures(s.op)));
  const grids: Grid[] = [], end = (f: string) => `${src}float map(vec3 p) { return ${f}(p); }\n`;
  const u = (slot: number) => (i: number) => `u[${slot * 2 + (i >> 2)}].${'xyzw'[i & 3]}`;
  const correct = (f: string, wanted: boolean, part: Plan, seam: number) => {
    if (!wanted || grids.length >= MAX_GRIDS) return f;
    const name = `n${grids.length}`;
    grids.push({ source: end(f), part, seam });
    src += measured(name, grids.length - 1, f);
    return name;
  };
  // Functions come before the ones that call them, so a nested pipe is written out first. The ghost's names start
  // with k; it reads no measured grids, as those belong to the shape with every operation.
  const pipe = (p: Plan, k = ''): string => {
    let f = 'f0';
    if (p.source.id !== 'model') {
      // Code of its own is written once; the ghost's copy of the shape calls the same.
      const def = SHAPES[p.source.id], prefix = `own${p.slot}_`;
      if (!k && def.head) src += def.head(p.source.values, prefix);
      src += `float ${(f = `${k}s${p.slot}`)}(vec3 p) { ${def.glsl(u(p.slot), p.source.values, prefix)} }\n`;
    }
    for (const [i, { op, slot, before, other, rough }] of p.stages.entries()) {
      if (!op.on) continue;
      const seam = other ? (op.values.smooth as number) : 0;
      const g = !other ? '' : k ? pipe(other, k) : correct(pipe(other), rough[1], other, seam);
      if (!k) f = correct(f, rough[0], { ...p, stages: p.stages.slice(0, i), box: before }, seam);
      src += `float ${k}f${slot}(vec3 p) { ${k && op === skip ? `return ${f}(p);` : OPS[op.id].glsl(f, u(slot), slot, g)} }\n`;
      f = `${k}f${slot}`;
    }
    return f;
  };
  const last = pipe(p);
  if (!skip || !all(p).some((s) => s.op === skip)) return { source: end(last), grids };
  const ghost = pipe(p, 'k');
  return { source: `${end(last)}float ghost(vec3 p) { return ${ghost}(p); }\n#define GHOST\n`, grids };
}

/** Every operation in use, nested ones too. */
const all = (p: Plan): Stage[] => p.stages.flatMap((s) => (s.op.on ? [s, ...(s.other ? all(s.other) : [])] : []));

export function uniforms(p: Plan): Float32Array {
  const out = new Float32Array(MAX_SLOTS * SLOTS);
  const sources = (p: Plan) => {
    if (p.source.id !== 'model') out.set(SHAPES[p.source.id].uniforms(p.source.values), p.slot * SLOTS);
    for (const s of p.stages) if (s.other) sources(s.other);
  };
  sources(p);
  for (const { op, slot, before } of all(p)) out.set(OPS[op.id].uniforms(op.values, before), slot * SLOTS);
  return out;
}

/** RGBA texels for the `paths` texture, NODES wide and three rows per slot, or nothing if no operation has a curve. */
export function paths(p: Plan): Float32Array | undefined {
  const curved = all(p).filter((s) => OPS[s.op.id].path !== undefined);
  if (!curved.length) return;
  const out = new Float32Array(NODES * MAX_SLOTS * 3 * 4);
  for (const { op, slot, before } of curved) {
    const c = path(OPS[op.id].path!(op.values, before));
    [c.position, c.tangent, c.up].forEach((row, r) => row.forEach((v, j) => out.set(v, ((slot * 3 + r) * NODES + j) * 4)));
    // With the tangent goes what makes it a plane across the path, so ahead() needs one read.
    c.tangent.forEach((v, j) => (out[((slot * 3 + 1) * NODES + j) * 4 + 3] = -v.reduce((s, x, a) => s + x * c.position[j][a], 0)));
  }
  return out;
}
