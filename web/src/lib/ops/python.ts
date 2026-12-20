/** The Python that makes the same shape. */
import { type Model, start } from './models';
import { OPS } from './operations';
import { type Plan, type Stage, plan } from './pipe';
import { SHAPES } from './shapes';
import { type Box, type Pipe, type Source } from './types';

/** The first line of a pipe: one of the boats, a file of one's own, or a shape. */
export const source = ({ id, values }: Source, model: Model, file?: string, wrap = 0) =>
  id !== 'model' ? SHAPES[id].python(values) : file === undefined ? start(model) : `load(${JSON.stringify(file)}${wrap ? `, wrap=${wrap}` : ''})`;
export const stem = ({ id }: Source, file?: string) => (id !== 'model' ? id : file === undefined ? 'benchy' : `${file.replace(/\.stl$/i, '')}-sdf`);

/** What one operation prints. For one that joins that is the opening line, and `closing` are the lines after the second shape. */
export const head = ({ op, before }: Stage) => (op.other ? `.${op.id}(` : OPS[op.id].python(op.values, before));
export const closing = ({ op, before }: Stage) => [OPS[op.id].python(op.values, before), ')'].filter(Boolean);
/** The last line that is in use, which is where a nested pipe needs its comma: -1 is the source. */
export const comma = (p: Plan) => p.stages.reduce((last, s, i) => (s.op.on ? i : last), -1);

export function print(p: Plan, model: Model, file: string | undefined, wrap: number, nested: boolean): string[] {
  const last = nested ? comma(p) : undefined;
  return [source(p.source, model, file, wrap) + (last === -1 ? ',' : ''), ...p.stages.flatMap((s, i) => {
    const body = s.other ? [head(s), ...print(s.other, model, file, wrap, true).map((l) => `    ${l}`), ...closing(s).map((l) => (l === ')' ? l : `    ${l}`))] : [head(s)];
    if (i === last) body[body.length - 1] += ',';
    return s.op.on ? body : body.map((l) => `# ${l}`);
  })];
}
/** The Python of a pipe, source first. */
/** `wrap` is the skin a file was closed with, see load() in Python. */
export const lines = (base: Box, pipe: Pipe, model: Model = 'original', file?: string, wrap = 0) => print(plan(base, pipe), model, file, wrap, false);

export const names = ({ source, ops }: Pipe, file?: string): string[] =>
  [source.id !== 'model' ? source.id : file === undefined ? 'benchy' : 'load', ...ops.flatMap((op) => (op.other ? names(op.other, file) : []))];
export const imports = (pipe: Pipe, file?: string) => `from benchysdf import ${[...new Set(names(pipe, file))].sort().join(', ')}`;

export function python(base: Box, pipe: Pipe, model: Model = 'original', file?: string, wrap = 0): string {
  const body = lines(base, pipe, model, file, wrap), numpy = body.some((l) => l.includes('np.')) ? ['import numpy as np'] : [];
  return [...numpy, imports(pipe, file), '', 'shape = (', ...body.map((l) => `    ${l}`), ')', `shape.save(${JSON.stringify(stem(pipe.source, file) + '.3mf')})`, ''].join('\n');
}
