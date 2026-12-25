import { create, isChoice, isNumber, isText, MAX_OPS, MODEL, type Model, MODELS, moved, type Op, OPS, type Param, params, type Pipe, shape, SHAPES, type Source, type Values, type Vec3 } from './ops';

/** A pipe, and which boat `model` means in it. */
export interface Shape extends Pipe { model: Model }

/** [source, ...operations]. The measured model is left out as a source, so a link without one starts from it. */
const pack = ({ source, ops }: Pipe): unknown[] => [
  ...(source.id === 'model' ? [] : [[source.id, source.values]]),
  ...ops.map((o) => [o.id, o.values, +o.on, ...(o.other ? [pack(o.other)] : [])])
];

/** The longest text a link may carry for one value. */
const MAX_TEXT = 20000;

/** The shape as a URL hash, so it can be bookmarked and sent: the model unless it is the original, then the pipe. */
export function encode({ model, ...pipe }: Shape): string {
  const list = pack(pipe);
  const hash = (model === 'original' ? '' : model) + (list.length ? encodeURIComponent(JSON.stringify(list)) : '');
  return hash && '#' + hash;
}

/** Reads a hash back. It may be hand edited or from an older version, so anything unknown is dropped or clamped. */
export function decode(hash: string, unit = 1): Shape {
  const name = /^#([a-z_]*)/.exec(hash)?.[1] ?? '';
  const model = Object.hasOwn(MODELS, name) ? (name as Model) : 'original';
  let raw: unknown;
  try { raw = JSON.parse(decodeURIComponent(hash.slice(1 + name.length))); } catch { /* nothing but a model */ }
  return { model, ...unpack(raw, unit, { left: MAX_OPS }) };
}

function unpack(raw: unknown, unit: number, room: { left: number }): Pipe {
  const list: unknown[] = Array.isArray(raw) ? raw : [], first = list[0];
  let source: Source = MODEL;
  const ops: Op[] = [];
  if (Array.isArray(first) && typeof first[0] === 'string' && Object.hasOwn(SHAPES, first[0])) {
    source = shape(first[0], checked(params(first[0], unit), first[1]), unit);
    // Shapes used to hold their own place, so older links do.
    const at = checked(params('translate', unit), first[1]);
    if (room.left) ops.push(...moved(['x', 'y', 'z'].map((k) => at[k] ?? 0) as Vec3, unit));
    room.left -= ops.length;
  }
  for (const item of list) {
    if (!Array.isArray(item) || typeof item[0] !== 'string' || !Object.hasOwn(OPS, item[0])) continue;
    if (!room.left) break;
    room.left--;
    const values = checked(params(item[0], unit), item[1]), joins = OPS[item[0]].joins;
    const op = { ...create(item[0], values, unit, joins && Array.isArray(item[3]) ? unpack(item[3], unit, room) : undefined), on: item[2] !== 0 };
    // Two choices that must differ but do not: fall back to both defaults.
    for (const p of OPS[op.id].params) if (isChoice(p) && p.not && op.values[p.key] === op.values[p.not]) Object.assign(op.values, pickDefaults(op.id, [p.key, p.not]));
    ops.push(op);
  }
  return { source, ops };
}

function checked(params: readonly Param[], given: unknown): Values {
  const values: Values = {};
  for (const p of params) {
    const v: unknown = typeof given === 'object' && given ? (given as Record<string, unknown>)[p.key] : undefined;
    if (isNumber(p) && typeof v === 'number' && Number.isFinite(v)) values[p.key] = Math.min(p.max, Math.max(p.min, v));
    else if (isChoice(p) && typeof v === 'string' && p.options.includes(v)) values[p.key] = v;
    // Text is code that goes into the shader and the printed Python, so only what the checks let through.
    else if (isText(p) && typeof v === 'string' && v.length <= MAX_TEXT && !p.check(v)) values[p.key] = v;
  }
  return values;
}

const pickDefaults = (id: string, keys: string[]): Values => Object.fromEntries(OPS[id].params.filter((p) => keys.includes(p.key)).map((p) => [p.key, p.value]));

const boat = (...ops: Op[]): Pipe => ({ source: MODEL, ops });
const from = (source: Source, ...ops: Op[]): Pipe => ({ source, ops });
export const EXAMPLES: Record<string, Pipe> = {
  Twister: boat(create('stretch', { z: 1.5 }), create('twist', { rate: 1.2 })),
  Gondola: boat(create('elongate', { x: 40 }), create('bend', { degrees: 60 })),
  'Gyroid cutaway': boat(create('lattice', { cell: 8, wall: 1, skin: 1 }), create('cut', { axis: 'y', at: 0, keep: 'above' })),
  'Rough sea': boat(create('wave', { along: 'x', toward: 'z', amplitude: 4, wavelength: 35 })),
  'S-bend': boat(create('follow', { y1: 3, y2: -3, y3: 0, z2: 0, z3: 0 })),
  'Two bows': boat(create('symmetrize', { axis: 'x', at: 0, keep: 'above' })),
  Bubbly: boat(create('inflate', { r: 1 }), create('ripple', { amplitude: 0.9, wavelength: 5 })),
  'Boat imprint': from(shape('box', { dx: 72, dy: 24, dz: 58, rounding: 3 }), create('translate', { x: 1, y: 12, z: 24 }), create('subtract', {}, 1, boat(create('inflate', { r: 0.2 })))),
  'Twisted vase': from(shape('prism', { sides: 6, radius: 18, height: 60 }), create('translate', { x: 0, z: 30 }), create('twist', { rate: 1.5 }),
    create('subtract', {}, 1, from(shape('prism', { sides: 6, radius: 16, height: 60 }), create('translate', { x: 0, z: 32 }), create('twist', { rate: 1.5 })))),
  'Ship in a ring': boat(create('union', { smooth: 4 }, 1, from(shape('torus', { radius: 30, tube: 3 }), create('translate', { x: 0, z: 6 }))))
};
