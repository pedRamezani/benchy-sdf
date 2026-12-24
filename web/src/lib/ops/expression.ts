/**
 * An equation of your own for Equation: a Python expression in x, y and z that is also checked and written as GLSL.
 * Only what reads the same in both is allowed: numbers, + - * /, whole powers with **, parentheses, pi, and the
 * functions below, whose names NumPy and GLSL share (np.min, for one, means something else, so it is not here).
 */
import { GlslError } from './glsl';

export const FUNCTIONS = ['sin', 'cos', 'tan', 'sinh', 'cosh', 'tanh', 'exp', 'log', 'sqrt', 'abs', 'floor', 'ceil', 'sign'];
const NAMES = ['x', 'y', 'z', 'pi', ...FUNCTIONS];
/** The highest power multiplied out; GLSL's pow() is undefined below 0, where Python's ** is not. */
const MOST = 12;
export const MAX_EXPRESSION = 1000;
const TOKEN = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|(?:np\.)?([A-Za-z_]\w*)|(\*\*|[-+*/()]))/y;

/** The expression as GLSL, or a GlslError that says what is wrong. `np.` in front of a function or pi is optional. */
export function expression(text: string): string {
  if (text.length > MAX_EXPRESSION) throw new GlslError(`longer than ${MAX_EXPRESSION} characters`);
  const tokens: { kind: 'num' | 'name' | 'op'; text: string }[] = [];
  for (let at = 0; at < text.trimEnd().length;) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(text);
    if (!m) throw new GlslError(`unexpected ${JSON.stringify(text.slice(at).trim()[0])}`);
    if (m[2] && !NAMES.includes(m[2])) throw new GlslError(`unknown name '${m[2]}': use x, y, z, pi or ${FUNCTIONS.join(', ')}`);
    tokens.push(m[1] ? { kind: 'num', text: m[1] } : m[2] ? { kind: 'name', text: m[2] } : { kind: 'op', text: m[3] });
    at = TOKEN.lastIndex;
  }
  let i = 0;
  const peek = () => tokens.at(i)?.text, take = (t: string) => (peek() === t ? (i++, true) : false);
  const want = (t: string) => { if (!take(t)) throw new GlslError(`expected '${t}', found ${peek() ? `'${peek()}'` : 'the end'}`); };
  const float = (n: string) => (/[.eE]/.test(n) ? n : `${n}.`);
  // Python's order: + and - below * and /, then a sign, then **, which binds tighter than a sign on its left.
  const sum = (): string => { let a = product(); while (peek() === '+' || peek() === '-') a = `${a} ${tokens[i++].text} ${product()}`; return a; };
  const product = (): string => { let a = signed(); while (peek() === '*' || peek() === '/') a = `${a} ${tokens[i++].text} ${signed()}`; return a; };
  const signed = (): string => (take('-') ? `-(${signed()})` : take('+') ? signed() : power());
  const power = (): string => {
    const base = atom();
    if (!take('**')) return base;
    const n = tokens.at(i++);
    if (n?.kind !== 'num' || !/^\d+$/.test(n.text) || Number(n.text) > MOST) throw new GlslError(`** takes a whole number up to ${MOST}; use sqrt() or exp() for others`);
    return Number(n.text) ? `(${Array<string>(Number(n.text)).fill(base).join(' * ')})` : '1.';
  };
  const atom = (): string => {
    const t = tokens.at(i++);
    if (!t) throw new GlslError('the expression ends too soon');
    if (t.kind === 'num') return float(t.text);
    if (t.text === '(') { const inner = sum(); want(')'); return `(${inner})`; }
    if (t.kind === 'name' && ['x', 'y', 'z'].includes(t.text)) return t.text;
    if (t.kind === 'name' && t.text === 'pi') return '3.14159265358979';
    if (t.kind === 'name' && FUNCTIONS.includes(t.text)) { want('('); const inner = sum(); want(')'); return `${t.text}(${inner})`; }
    throw new GlslError(t.kind === 'name' ? `${t.text} needs parentheses` : `unexpected '${t.text}'`);
  };
  if (!tokens.length) throw new GlslError('the expression is empty');
  const out = sum();
  if (i < tokens.length) throw new GlslError(`unexpected '${peek()}'`);
  return out;
}

/** What is wrong with an expression, for a link that brings one, or undefined. */
export function wrongExpression(text: string): string | undefined {
  try { expression(text); return undefined; } catch (e) { if (e instanceof GlslError) return e.message; throw e; }
}

/** The expression as Python: np. in front of the functions and pi, whether it was typed or not. */
export const pythonOf = (text: string) => text.replace(/\bnp\./g, '').replace(new RegExp(String.raw`\b(${FUNCTIONS.join('|')})\s*\(`, 'g'), 'np.$1(').replace(/\bpi\b/g, 'np.pi');
