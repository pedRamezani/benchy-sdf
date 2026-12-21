import { create, MODEL, type Model, type Pipe, shape, SHAPES, type Values } from '../src/lib/ops';

/** A shape to start from, in short form: its id and values. */
export type ShortSource = [string, Values];
/** An operation in short form: its id and values, and for one that joins a second shape, that shape's pipe as a list. */
export type ShortOp = [string, Values, (ShortSource | ShortOp)[]?];
/** A pipe in short form. */
export interface Short { source?: ShortSource; ops: ShortOp[] }
/** A shape Python built and measured, see tools/make_fixtures.py: the code it printed, and points on, inside and outside it. */
export interface Fixture extends Short { name: string; model?: Model; start?: string; define?: string[]; code: string[]; surface: number[]; inside: number[]; outside: number[] }

/** A pipe from its short form. In a nested list, a first entry that names a shape is where it starts. */
export const build = ({ source, ops }: Short): Pipe => ({
  source: source ? shape(source[0], source[1]) : MODEL,
  ops: ops.map(([id, values, other]) => {
    const head = other?.[0], first = head && Object.hasOwn(SHAPES, head[0]) ? (head as ShortSource) : undefined;
    const rest = (first ? other!.slice(1) : other) as ShortOp[] | undefined; // eslint-disable-line @typescript-eslint/no-unnecessary-type-assertion -- a shape entry only ever comes first
    return create(id, values, 1, rest && build({ source: first, ops: rest }));
  })
});
