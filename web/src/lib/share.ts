import { create, isNumber, MAX_OPS, type Model, MODELS, type Op, OPS, params, type Values } from './ops';

export interface Shape { model: Model; ops: Op[] }

/** The shape as a URL hash, so it can be bookmarked and sent: the model unless it is the original, then the stack. */
export function encode({ model, ops }: Shape): string {
  const hash = (model === 'original' ? '' : model) + (ops.length ? encodeURIComponent(JSON.stringify(ops.map((o) => [o.id, o.values, +o.on]))) : '');
  return hash && '#' + hash;
}

/** Reads a hash back. It may be hand edited or from an older version, so anything unknown is dropped or clamped. */
export function decode(hash: string, unit = 1): Shape {
  const name = /^#([a-z_]*)/.exec(hash)?.[1] ?? '';
  const model = Object.hasOwn(MODELS, name) ? (name as Model) : 'original';
  return { model, ops: stack(hash.slice(1 + name.length), unit) };
}

function stack(text: string, unit: number): Op[] {
  let raw: unknown;
  try { raw = JSON.parse(decodeURIComponent(text)); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: Op[] = [];
  for (const item of raw.slice(0, MAX_OPS)) {
    if (!Array.isArray(item) || typeof item[0] !== 'string' || !Object.hasOwn(OPS, item[0])) continue;
    const given = (typeof item[1] === 'object' && item[1]) || {}, values: Values = {};
    for (const p of params(item[0], unit)) {
      const v = given[p.key];
      if (isNumber(p) && typeof v === 'number' && Number.isFinite(v)) values[p.key] = Math.min(p.max, Math.max(p.min, v));
      else if (!isNumber(p) && p.options.includes(v)) values[p.key] = v;
    }
    const op = { ...create(item[0], values, unit), on: item[2] !== 0 };
    // Two choices that must differ but do not: fall back to both defaults.
    for (const p of OPS[op.id].params) if (!isNumber(p) && p.not && op.values[p.key] === op.values[p.not]) Object.assign(op.values, pickDefaults(op.id, [p.key, p.not]));
    out.push(op);
  }
  return out;
}

const pickDefaults = (id: string, keys: string[]): Values => Object.fromEntries(OPS[id].params.filter((p) => keys.includes(p.key)).map((p) => [p.key, p.value]));

export const EXAMPLES: Record<string, Op[]> = {
  Twister: [create('stretch', { z: 1.5 }), create('twist', { rate: 1.2 })],
  Gondola: [create('elongate', { x: 40 }), create('bend', { degrees: 60 })],
  'Gyroid cutaway': [create('lattice', { cell: 8, wall: 1, skin: 1 }), create('cut', { axis: 'y', at: 0, keep: 'above' })],
  'Rough sea': [create('wave', { along: 'x', toward: 'z', amplitude: 4, wavelength: 35 })],
  'S-bend': [create('follow', { y1: 3, y2: -3, y3: 0, z2: 0, z3: 0 })],
  'Two bows': [create('symmetrize', { axis: 'x', at: 0, keep: 'above' })],
  Bubbly: [create('inflate', { r: 1 }), create('ripple', { amplitude: 0.9, wavelength: 5 })]
};
