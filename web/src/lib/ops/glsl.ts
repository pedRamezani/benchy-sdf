/**
 * The part of GLSL a shape of your own may use: the same tokens, grammar and checks as src/benchysdf/_glsl.py, which
 * runs the text in Python. Here it is only checked and rewritten for the app's shader: names defined at the top
 * get a prefix so they cannot meet the shader's own, and every loop counts its steps against LIMIT.
 */

export const LIMIT = 4096;
const TYPES = new Set(['float', 'int', 'bool', 'vec2', 'vec3', 'vec4', 'mat2', 'mat3']);
const KEYWORDS = new Set(['const', 'if', 'else', 'for', 'return', 'break', 'continue', 'in', 'true', 'false', 'void', ...TYPES]);
const UNSUPPORTED = new Set(['while', 'do', 'switch', 'out', 'inout', 'uniform', 'struct', 'discard', 'precision', 'highp']);
/** RESERVED in _glsl.py: words GLSL keeps for itself, which the GPU refuses as names. */
const RESERVED = new Set(`attribute varying coherent volatile restrict readonly writeonly resource atomic_uint noperspective patch sample subroutine common partition active asm class union enum typedef template this goto inline noinline public static extern external interface long short double half fixed unsigned superp input output hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 sizeof cast namespace using lowp mediump invariant smooth flat centroid layout uint uvec2 uvec3 uvec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 sampler2D sampler3D samplerCube sampler2DShadow default case filter texture`.split(' '));
/** BUILTINS in _glsl.py. */
const BUILTINS = new Set([
  'sin', 'cos', 'tan', 'sinh', 'cosh', 'tanh', 'exp', 'log', 'sqrt', 'floor', 'asin', 'acos', 'asinh', 'acosh', 'atanh', 'atan',
  'pow', 'exp2', 'log2', 'inversesqrt', 'ceil', 'trunc', 'round', 'roundEven', 'fract', 'mod', 'radians', 'degrees', 'abs', 'sign',
  'min', 'max', 'clamp', 'mix', 'step', 'smoothstep', 'length', 'distance', 'dot', 'cross', 'normalize', 'reflect', 'transpose'
]);
const TOKEN = /(?<num>(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?)|(?<name>[A-Za-z_]\w*)|(?<op>\+\+|--|[-+*/%]=|==|!=|<=|>=|&&|\|\||\^\^|[-+*/%<>=!?:;,.(){}[\]])|(?<space>\s+)/y;
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=']);
const LEVELS = [['||'], ['^^'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];

/** Code outside the subset. `line` counts from 1, or is 0 when it is not known. */
export class GlslError extends Error {
  constructor(message: string, readonly line = 0) { super(line ? `line ${line}: ${message}` : message); }
}

interface Token { kind: 'num' | 'name' | 'op' | 'end'; text: string; line: number; /** Written instead of `text`. */ as?: string; /** Written before or after it. */ before?: string; after?: string }

/** The tokens of `code`, with comments dropped and `#define NAME value` put in everywhere after it. */
export function tokens(code: string): Token[] {
  code = code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
  const out: Token[] = [], macros = new Map<string, Token[]>(), lines = code.split('\n');
  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.trim().startsWith('#')) {
      const m = /^\s*#\s*define\s+([A-Za-z_]\w*)(\(?)(.*)$/.exec(line);
      if (!m) throw new GlslError('only #define NAME value is supported', n);
      if (m[2]) throw new GlslError('#define with arguments is not supported; write a function', n);
      macros.set(m[1], expand(split(m[3], n), macros));
      return;
    }
    out.push(...expand(split(line, n), macros));
  });
  return [...out, { kind: 'end', text: '', line: lines.length }];
}

function split(text: string, line: number): Token[] {
  const out: Token[] = [];
  for (let at = 0; at < text.length;) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m?.groups) throw new GlslError(`unexpected ${JSON.stringify(text[at])}`, line);
    const kind = (['num', 'name', 'op'] as const).find((k) => m.groups?.[k] !== undefined);
    if (kind) out.push({ kind, text: m[0], line });
    at = TOKEN.lastIndex;
  }
  return out;
}

const expand = (found: Token[], macros: Map<string, Token[]>): Token[] =>
  found.flatMap((t) => (t.kind === 'name' && macros.has(t.text) ? macros.get(t.text)!.map((r) => ({ ...r, line: t.line })) : [t]));

/** An expression as far as the checks need it: the variables it reads. */
type Read = string[];

/** Recursive descent with the checks of Parser in _glsl.py. Marks the tokens to rename and where loops count. */
class Parser {
  at = 0;
  consts = new Set<string>();
  functions = new Map<string, { returns: string; params: string[] }>();
  scopes: Set<string>[] = [];
  counters: string[] = [];
  constructor(readonly t: Token[], readonly prefix: string) {}

  peek(ahead = 0) { return this.t[Math.min(this.at + ahead, this.t.length - 1)]; }
  next() { const t = this.peek(); this.at++; return t; }
  take(text: string) { if (this.peek().text === text && this.peek().kind !== 'end') { this.at++; return true; } return false; }
  expect(text: string) {
    if (!this.take(text)) throw new GlslError(`expected '${text}', found '${this.peek().text || 'the end'}'`, this.peek().line);
    return this.t[this.at - 1];
  }
  name(): Token {
    const t = this.next();
    if (t.kind !== 'name' || KEYWORDS.has(t.text)) throw new GlslError(`expected a name, found '${t.text || 'the end'}'`, t.line);
    if (UNSUPPORTED.has(t.text)) throw new GlslError(`${t.text} is not supported`, t.line);
    if (RESERVED.has(t.text) || t.text.startsWith('gl_') || t.text.includes('__')) throw new GlslError(`${t.text} is a word GLSL keeps for itself; choose another name`, t.line);
    return t;
  }
  type(void_ = false): string {
    const t = this.next();
    if (TYPES.has(t.text) || (void_ && t.text === 'void')) return t.text;
    throw new GlslError(t.kind === 'name' ? `'${t.text}' is not a supported type` : 'expected a type', t.line);
  }
  local(t: Token) { this.scopes[this.scopes.length - 1].add(t.text); }
  global(t: Token) { t.as = this.prefix + t.text; }

  program() {
    while (this.peek().kind !== 'end') {
      const line = this.peek().line;
      if (UNSUPPORTED.has(this.peek().text)) throw new GlslError(`${this.peek().text} is not supported`, line);
      const isConst = this.take('const'), kind = this.type(!isConst);
      if (!isConst && this.peek(1).text === '(') { this.function(kind); continue; }
      if (!isConst) throw new GlslError('a global must be const', line);
      for (const { name, value } of this.declarators()) {
        if (!value) throw new GlslError(`const ${name.text} needs a value`, line);
        if (this.consts.has(name.text) || this.functions.has(name.text)) throw new GlslError(`${name.text} is defined twice`, line);
        this.consts.add(name.text);
        this.global(name);
      }
      this.expect(';');
    }
    const main = this.functions.get('map');
    if (main?.returns !== 'float' || main.params.join() !== 'vec3') throw new GlslError('the code needs a function float map(vec3 p)');
  }

  function(returns: string) {
    const line = this.peek().line, name = this.name();
    if (this.functions.has(name.text) || this.consts.has(name.text)) throw new GlslError(`${name.text} is defined twice`, line);
    this.global(name);
    this.expect('(');
    const params: Token[] = [], types: string[] = [];
    if (!this.take(')')) {
      if (this.peek().text === 'void' && this.peek(1).text === ')') this.at += 2;
      else {
        for (;;) {
          this.take('const'); this.take('in');
          types.push(this.type());
          params.push(this.name());
          if (this.peek().text === '[') throw new GlslError('arrays cannot be passed to a function', this.peek().line);
          if (this.take(')')) break;
          this.expect(',');
        }
      }
    }
    if (this.peek().text !== '{') throw new GlslError(`${name.text} needs a body`, line);
    this.scopes.push(new Set(params.map((p) => p.text)));
    this.block();
    this.scopes.pop();
    this.functions.set(name.text, { returns, params: types });
  }

  /** In a block the names are declared only after their values are read, as in GLSL. */
  declarators(): { name: Token; value: boolean }[] {
    const out: { name: Token; value: boolean }[] = [];
    do {
      const name = this.name();
      if (this.take('[')) { this.expr(); this.expect(']'); }
      const value = this.take('=');
      if (value) this.expr();
      out.push({ name, value });
    } while (this.take(','));
    return out;
  }

  block() {
    this.expect('{');
    this.scopes.push(new Set());
    while (!this.take('}')) {
      if (this.peek().kind === 'end') throw new GlslError('a { is never closed', this.peek().line);
      this.statement();
    }
    this.scopes.pop();
  }

  statement() {
    const t = this.peek();
    if (UNSUPPORTED.has(t.text)) throw new GlslError(`${t.text} is not supported`, t.line);
    if (t.text === '{') return this.block();
    if (this.take(';')) return;
    if (this.take('if')) {
      this.expect('('); this.expr(); this.expect(')');
      this.scoped(() => this.statement());
      if (this.take('else')) this.scoped(() => this.statement());
      return;
    }
    if (this.take('for')) return this.loop(t.line);
    if (this.take('return')) { if (this.peek().text !== ';') this.expr(); this.expect(';'); return; }
    if (t.text === 'break' || t.text === 'continue') { this.at++; this.expect(';'); return; }
    if (this.declares()) { this.declaration(); this.expect(';'); return; }
    this.simple();
    this.expect(';');
  }

  scoped(f: () => void) { this.scopes.push(new Set()); f(); this.scopes.pop(); }
  declares() { const t = this.peek(); return t.text === 'const' || (TYPES.has(t.text) && this.peek(1).kind === 'name'); }
  declaration(): Token[] {
    this.take('const');
    this.type();
    const names = this.declarators().map((d) => d.name);
    names.forEach((n) => this.local(n));
    return names;
  }

  /** An assignment, ++ or --, or an expression such as a call. Returns what it reads. */
  simple(): Read {
    const line = this.peek().line;
    if (this.peek().text === '++' || this.peek().text === '--') { const start = ++this.at; return this.assigned(this.unary(), line, start); }
    const target = this.at, e = this.expr();
    if (ASSIGN.has(this.peek().text) && this.peek().kind === 'op') { this.at++; return [...this.assigned(e, line, target), ...this.expr()]; }
    if (this.peek().text === '++' || this.peek().text === '--') { this.at++; return this.assigned(e, line, target); }
    return e;
  }

  /** Only a variable or a part of one can be assigned: the first token of the target names it. */
  assigned(read: Read, line: number, start: number): Read {
    const root = this.t[start].kind === 'name' ? this.t[start] : this.t[start + 1];
    if (root.kind !== 'name' || !read.includes(root.text)) throw new GlslError('only a variable, or a part of one, can be assigned', line);
    if (this.counters.includes(root.text)) throw new GlslError(`the loop counter ${root.text} can only change in the loop's own step`, line);
    if (this.consts.has(root.text) && !this.isLocal(root.text)) throw new GlslError(`${root.text} is const`, line);
    return read;
  }

  loop(line: number) {
    this.expect('(');
    if (this.peek().text !== 'int' && this.peek().text !== 'float') throw new GlslError('a for loop starts by declaring its counter, as in for (int i = 0; ...)', line);
    this.scopes.push(new Set());
    this.type();
    const counter = this.name(), reads: Read = [];
    if (this.take('[')) throw new GlslError('a for loop declares one counter with a value', line);
    if (!this.take('=')) throw new GlslError('a for loop declares one counter with a value', line);
    reads.push(...this.expr());
    if (this.peek().text === ',') throw new GlslError('a for loop declares one counter with a value', line);
    this.local(counter);
    this.expect(';');
    reads.push(...this.expr());
    this.expect(';');
    reads.push(...this.simple());
    const other = reads.find((used) => used !== counter.text && !this.consts.has(used));
    if (other) throw new GlslError(`a loop's start, test and step can only use its counter and consts, not ${other}`, line);
    const close = this.expect(')');
    close.after = ` { if (++${this.prefix}steps > ${LIMIT}) break;`;
    this.counters.push(counter.text);
    this.scoped(() => this.statement());
    this.counters.pop();
    const last = this.t[this.at - 1];
    last.after = `${last.after ?? ''} }`;
    this.scopes.pop();
  }

  isLocal(name: string) { return this.scopes.some((s) => s.has(name)); }

  expr(): Read {
    const read = this.binary(0);
    if (this.take('?')) { read.push(...this.expr()); this.expect(':'); read.push(...this.expr()); }
    return read;
  }

  binary(level: number): Read {
    if (level === LEVELS.length) return this.unary();
    const read = this.binary(level + 1);
    while (LEVELS[level].includes(this.peek().text) && this.peek().kind === 'op') { this.at++; read.push(...this.binary(level + 1)); }
    return read;
  }

  unary(): Read {
    if (['-', '+', '!'].includes(this.peek().text)) { this.at++; return this.unary(); }
    const read = this.primary();
    for (;;) {
      if (this.take('.')) this.name();
      else if (this.take('[')) { read.push(...this.expr()); this.expect(']'); }
      else return read;
    }
  }

  primary(): Read {
    const t = this.next();
    if (t.kind === 'num' || t.text === 'true' || t.text === 'false') return [];
    if (t.text === '(') { const read = this.expr(); this.expect(')'); return read; }
    if (TYPES.has(t.text)) {
      if (this.take('[')) { this.expr(); this.expect(']'); }
      return this.args();
    }
    if (t.kind === 'name' && !KEYWORDS.has(t.text) && !UNSUPPORTED.has(t.text)) {
      if (this.peek().text === '(') {
        if (this.isLocal(t.text)) throw new GlslError(`${t.text} is not a function`, t.line);
        if (this.functions.has(t.text)) this.global(t);
        else if (!BUILTINS.has(t.text)) throw new GlslError(`${t.text} is not a function defined above this one`, t.line);
        if (!this.scopes.length && !BUILTINS.has(t.text)) throw new GlslError(`${t.text} cannot be called here`, t.line);
        return this.args();
      }
      if (!this.isLocal(t.text)) {
        if (!this.consts.has(t.text)) throw new GlslError(`${t.text} is not defined`, t.line);
        this.global(t);
      }
      return [t.text];
    }
    throw new GlslError(`unexpected '${t.text || 'end'}'`, t.line);
  }

  args(): Read {
    this.expect('(');
    const read: Read = [];
    if (this.take(')')) return read;
    do read.push(...this.expr()); while (this.take(','));
    this.expect(')');
    return read;
  }
}

/** What is wrong with `code`, or nothing if the app and Python can both run it. */
export function problem(code: string): string | undefined {
  try { new Parser(tokens(code), '').program(); } catch (e) { if (e instanceof GlslError) return e.message; throw e; }
}

/**
 * The code for the shader: `int <prefix>steps;` and then the program with its top-level names prefixed, line for
 * line as written, so the GPU's messages name the right lines. Set `<prefix>steps = 0` before calling `<prefix>map`.
 * Throws GlslError for code outside the subset.
 */
export function shader(code: string, prefix: string): string {
  const t = tokens(code), p = new Parser(t, prefix);
  p.program();
  let out = `int ${prefix}steps;\n#line 1\n`, line = 1;
  for (const k of t) {
    if (k.kind === 'end') break;
    for (; line < k.line; line++) out += '\n';
    out += `${k.before ?? ''}${k.as ?? k.text}${k.after ?? ''} `;
  }
  return `${out}\n`;
}

/** A piece of code as the editor colours it. `bad` is a word the checks refuse. */
export interface Lit { text: string; kind: 'comment' | 'define' | 'keyword' | 'type' | 'call' | 'number' | 'bad' | 'plain' }

/** `code` in coloured pieces that join up to it again, unchecked, so it works while the code is half typed. */
export function highlight(code: string): Lit[] {
  const out: Lit[] = [];
  for (const [text, comment, define, number, name] of code.matchAll(/(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(^[ \t]*#[^\n]*)|((?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?)|([A-Za-z_]\w*)|[^/#\w.]+|./gm)) {
    const kind: Lit['kind'] = comment ? 'comment' : define ? 'define' : number ? 'number' : !name ? 'plain'
      : TYPES.has(name) ? 'type' : KEYWORDS.has(name) ? 'keyword' : BUILTINS.has(name) ? 'call'
      : UNSUPPORTED.has(name) || RESERVED.has(name) || name.startsWith('gl_') || name.includes('__') ? 'bad' : 'plain';
    const prev = out.at(-1);
    if (kind === 'plain' && prev?.kind === 'plain') prev.text += text;
    else out.push({ text, kind });
  }
  return out;
}

/**
 * A top-level `const`, or a `#define` of a number, with a range after it, as in `const int SIDES = 6; // 3..12` or
 * `#define TWIST 0.5 // 0..2`, which the app shows as a slider. A `#define` is an int when its number has no point.
 */
export interface Knob { name: string; label: string; int: boolean; value: number; min: number; max: number; step: number; /** Where its value is in the code. */ at: number; length: number }

const NUMBER = String.raw`-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const RANGE = String.raw`[ \t]*//[ \t]*(${NUMBER})[ \t]*\.\.[ \t]*(${NUMBER})[ \t]*$`;
const KNOB = new RegExp(String.raw`^(?:(const[ \t]+(int|float)[ \t]+([A-Za-z_]\w*)[ \t]*=[ \t]*)(${NUMBER})[ \t]*;|([ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)[ \t]+)(${NUMBER}))${RANGE}`, 'gm');

/** The sliders `code` asks for, in order. A range that does not hold its value, or an int with a fraction, asks for none. */
export function knobs(code: string): Knob[] {
  const out: Knob[] = [];
  for (const m of code.matchAll(KNOB)) {
    const [lead, name, text] = m[1] ? [m[1], m[3], m[4]] : [m[5], m[6], m[7]];
    const int = m[1] ? m[2] === 'int' : !/[.eE]/.test(text), value = Number(text), min = Number(m[8]), max = Number(m[9]);
    if (!(min < max) || value < min || value > max || (int && ![value, min, max].every(Number.isInteger))) continue;
    const step = int ? 1 : 10 ** Math.floor(Math.log10((max - min) / 100));
    const label = name.toLowerCase().replace(/_+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());
    out.push({ name, label, int, value, min, max, step, at: m.index + lead.length, length: text.length });
  }
  return out;
}

/** `code` with the knob's value set. A float keeps its point, which GLSL needs to read it as one. */
export function turn(code: string, knob: Knob, value: number): string {
  let text = String(knob.int ? Math.round(value) : Number(value.toPrecision(6)));
  if (!knob.int && !/[.eE]/.test(text)) text += '.0';
  return code.slice(0, knob.at) + text + code.slice(knob.at + knob.length);
}
