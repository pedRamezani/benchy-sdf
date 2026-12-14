import { create, MODEL, type Pipe, shape, SHAPES } from '../src/lib/ops';

/** A pipe from its short form: { source?: [id, values], ops: [id, values, nested list?][] }. */
export const build = ({ source, ops }: { source?: any; ops: any[] }): Pipe => ({
  source: source ? shape(source[0], source[1]) : MODEL,
  ops: ops.map(([id, values, other]) => {
    const first = other?.[0] && SHAPES[other[0][0]] ? other[0] : undefined;
    return create(id, values, 1, other && build({ source: first, ops: first ? other.slice(1) : other }));
  })
});
