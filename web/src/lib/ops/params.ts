/** The controls of an operation or shape, scaled to the size of the model. */
import { OPS } from './operations';
import { SHAPES } from './shapes';
import { type Param, type Pipe, type Values } from './types';
import { entry, factor, isNumber, tidy } from './util';

export const controls = (id: string): readonly Param[] => (entry(OPS, id) ?? entry(SHAPES, id))?.params ?? [];
/** The controls of an operation or shape for a model of that size. */
export const params = (id: string, unit = 1): Param[] => controls(id).map((p) => {
  const f = factor(p, unit);
  return f === 1 || !isNumber(p) ? p : { ...p, min: tidy(p.min * f), max: tidy(p.max * f), step: tidy(p.step * f), value: tidy(p.value * f) };
});
export const grown = (id: string, values: Values, unit: number): Values =>
  Object.fromEntries(controls(id).map((p) => [p.key, isNumber(p) ? tidy((values[p.key] as number) * factor(p, unit)) : values[p.key]]));
/** A pipe meant for the boat, resized. */
export const resize = ({ source, ops }: Pipe, unit: number): Pipe => ({
  source: { ...source, values: grown(source.id, source.values, unit) },
  ops: ops.map((op) => ({ ...op, values: grown(op.id, op.values, unit), ...(op.other && { other: resize(op.other, unit) }) }))
});
