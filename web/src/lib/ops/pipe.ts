/** A list of operations: creating them, and walking it with the box after each. */
import { OPS } from './operations';
import { params } from './params';
import { SHAPES } from './shapes';
import { type Box, type Op, type Pipe, type Source, type Values, type Vec3 } from './types';
import { entry, tidy, warp } from './util';

export const GROUPS = ['Combine', 'Deform', 'Offset', 'Cut and fold', 'Place'] as const;
/** Operations in one shape, with those of nested ones. Each takes a place among the uniforms, as does each source. */
export const MAX_OPS = 24;
export const MAX_SLOTS = 2 * MAX_OPS + 1;
export const count = (pipe: Pipe): number => pipe.ops.reduce((n, op) => n + 1 + (op.other ? count(op.other) : 0), 0);

export const snap = (x: number, step: number) => tidy(Math.round(x / step) * step) || 0;
export const defaults = (id: string, unit: number): Values => Object.fromEntries(params(id, unit).map((p) => [p.key, p.value]));
/** A source with its default size. */
export const shape = (id: string, values: Values = {}, unit = 1): Source => (entry(SHAPES, id) ? { id, values: { ...defaults(id, unit), ...values } } : { id: 'model', values: {} });
/** A Move operation, or none if it would not move anything. */
export const moved = (at: Vec3, unit = 1): Op[] => {
  const [x, y, z] = at.map((v) => snap(v, 0.5 * unit));
  return x || y || z ? [create('translate', { x, y, z }, unit)] : [];
};
/** An operation with its default values. One that joins gets a fitting second shape, inside `box` if that is given. */
export const create = (id: string, values: Values = {}, unit = 1, other?: Pipe, box?: Box): Op => {
  const { joins } = OPS[id];
  return { id, on: true, values: { ...defaults(id, unit), ...values }, ...(joins && { other: other ?? { source: shape(joins.id, {}, unit), ops: box ? moved(joins.at(box), unit) : [] } }) };
};
export const MODEL: Source = { id: 'model', values: {} };

/** One operation in place: its number among the uniforms, the box around the shape before and after it. */
export interface Stage { op: Op; slot: number; before: Box; after: Box; other?: Plan; /** Which inputs (the shape, the second one) are not in mm although this operation reads them so. */ rough: [boolean, boolean] }
export interface Plan { /** With values that fit together. */ source: Source; /** The pipe's own source, to edit. */ given: Source; slot: number; start: Box; stages: Stage[]; box: Box; /** Whether the values are smaller than mm in the end. */ distorted: boolean }

/** The same pipe with one operation switched off, wherever it is nested. */
export const without = (pipe: Pipe, off: Op): Pipe => ({ ...pipe, ops: pipe.ops.map((op) => (op === off ? { ...op, on: false } : op.other ? { ...op, other: without(op.other, off) } : op)) });

/** Whether an operation reads how far away its input is, not only where its surface is. */
export const measures = ({ id, values }: Op): boolean => { const { needsDistance: n } = OPS[id]; return typeof n === 'function' ? n(values) : !!n; };

/** Walks a pipe and everything nested in it once. `base` is the box of the measured model. Switched-off operations change nothing. */
export function plan(base: Box, { source: given, ops }: Pipe, next = { slot: 0 }): Plan {
  const { id, values } = given;
  const source = { id, values: entry(SHAPES, id)?.fit?.(values) ?? values }, slot = next.slot++, start = source.id === 'model' ? base : SHAPES[source.id].box(source.values);
  let box = start, dirty = !!entry(SHAPES, source.id)?.distorts;
  const stages = ops.map((op): Stage => {
    const def = OPS[op.id], slot = next.slot++, before = box, other = op.other && plan(base, op.other, next);
    if (!op.on) return { op, slot, before, after: before, other, rough: [false, false] };
    const needs = measures(op);
    const rough: Stage['rough'] = [needs && dirty, needs && !!other?.distorted];
    dirty = !!def.distorts || (!needs && (dirty || !!other?.distorted));
    const map = def.map?.(op.values, before);
    box = def.box ? def.box(before, op.values, other?.box ?? before) : map ? warp(before, map) : before;
    return { op, slot, before, after: box, other, rough };
  });
  return { source, given, slot, start, stages, box, distorted: dirty };
}
