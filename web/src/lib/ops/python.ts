/** The Python that makes the same shape. */
import { type Model, start } from './models';
import { OPS } from './operations';
import { type Plan, type Stage, plan } from './pipe';
import { SHAPES } from './shapes';
import { type Box, type Pipe, type Source } from './types';

/** The first line of a pipe: one of the boats, a file of one's own, or a shape. */
export const source = ({ id, values }: Source, model: Model, file?: string, wrap = 0, name?: string) =>
  name ?? (id !== 'model' ? SHAPES[id].python(values) : file === undefined ? start(model) : `load(${JSON.stringify(file)}${wrap ? `, wrap=${wrap}` : ''})`);
/** The name a result is saved as by default, without its extension. */
export const stem = ({ id, values }: Source, file?: string) => (id !== 'model' ? (SHAPES[id].named?.(values) ?? id) : file === undefined ? 'benchy' : `${file.replace(/\.stl$/i, '')}-sdf`);

/** What one operation prints. For one that joins that is the opening line, and `closing` are the lines after the second shape. */
export const head = ({ op, before }: Stage) => (op.other ? `.${op.id}(` : OPS[op.id].python(op.values, before));
export const closing = ({ op, before }: Stage) => [OPS[op.id].python(op.values, before), ')'].filter(Boolean);
/** The last line that is in use, which is where a nested pipe needs its comma: -1 is the source. */
export const comma = (p: Plan) => p.stages.reduce((last, s, i) => (s.op.on ? i : last), -1);

/**
 * The shapes printed once above `shape = (` and called by name there (see `named`): their lines, and the name of each by
 * the slot of its pipe. The same call twice is one name; two calls that want one name are told apart by a number.
 */
/** A shape defined above `shape = (` and called by name, with the sources it stands for. */
export interface Definition { name: string; line: string; sources: Source[] }

export function definitions(p: Plan): { lines: string[]; names: Map<number, string>; defs: Definition[] } {
  const defs: Definition[] = [], names = new Map<number, string>();
  const visit = (p: Plan) => {
    const def = p.source.id !== 'model' ? SHAPES[p.source.id] : undefined;
    if (def?.named) {
      const call = def.python(p.source.values), want = def.named(p.source.values);
      let found = defs.find((d) => d.line.slice(d.name.length + 3) === call);
      if (!found) {
        let name = want;
        for (let i = 2; defs.some((d) => d.name === name); i++) name = `${want}_${i}`;
        defs.push(found = { name, line: `${name} = ${call}`, sources: [] });
      }
      found.sources.push(p.given);
      names.set(p.slot, found.name);
    }
    for (const s of p.stages) if (s.other) visit(s.other);
  };
  visit(p);
  return { lines: defs.map((d) => d.line), names, defs };
}

export function print(p: Plan, model: Model, file: string | undefined, wrap: number, nested: boolean, names = new Map<number, string>()): string[] {
  const last = nested ? comma(p) : undefined;
  return [source(p.source, model, file, wrap, names.get(p.slot)) + (last === -1 ? ',' : ''), ...p.stages.flatMap((s, i) => {
    const body = s.other ? [head(s), ...print(s.other, model, file, wrap, true, names).map((l) => `    ${l}`), ...closing(s).map((l) => (l === ')' ? l : `    ${l}`))] : [head(s)];
    if (i === last) body[body.length - 1] += ',';
    return s.op.on ? body : body.map((l) => `# ${l}`);
  })];
}
/** The Python of a pipe, source first. */
/** `wrap` is the skin a file was closed with, see load() in Python. */
export function lines(base: Box, pipe: Pipe, model: Model = 'original', file?: string, wrap = 0) {
  const p = plan(base, pipe);
  return print(p, model, file, wrap, false, definitions(p).names);
}
/** The lines above `shape = (` that define shapes called by name. */
export const defined = (base: Box, pipe: Pipe) => definitions(plan(base, pipe)).lines;

export const names = ({ source, ops }: Pipe, file?: string): string[] =>
  [source.id !== 'model' ? source.id : file === undefined ? 'benchy' : 'load', ...ops.flatMap((op) => (op.other ? names(op.other, file) : []))];
export const imports = (pipe: Pipe, file?: string) => `from benchysdf import ${[...new Set(names(pipe, file))].sort().join(', ')}`;

/** `name` is what the file is saved as, without its extension: by default the stem. */
export function python(base: Box, pipe: Pipe, model: Model = 'original', file?: string, wrap = 0, name = stem(pipe.source, file)): string {
  const body = lines(base, pipe, model, file, wrap), defs = defined(base, pipe);
  const numpy = [...defs, ...body].some((l) => l.includes('np.')) ? ['import numpy as np'] : [];
  return [...numpy, imports(pipe, file), '', ...defs, ...(defs.length ? [''] : []), 'shape = (', ...body.map((l) => `    ${l}`), ')', `shape.save(${JSON.stringify(name + '.3mf')})`, ''].join('\n');
}

/** A name typed for the saved file, made safe to save under: no folders or characters file systems refuse, no extension. Empty is the default. */
export const fileName = (typed: string) => typed.replace(/[\\/:*?"<>|]|\p{Cc}/gu, '').trim().replace(/\.(3mf|stl)$/i, '').trim().slice(0, 80);
