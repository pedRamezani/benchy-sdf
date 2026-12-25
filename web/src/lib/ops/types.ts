/** Data types of shapes and operations. */

export type Vec3 = [number, number, number];
export interface Box { lo: Vec3; hi: Vec3 }
/** `when` hides the control while it would change nothing. */
export interface NumberParam<K extends string = string> {
  key: K; label: string; min: number; max: number; step: number; value: number; unit: string; when?: (v: Values) => boolean;
}
/** `not` names another choice that must stay different. */
export interface ChoiceParam<K extends string = string, O extends string = string> {
  key: K; label: string; options: readonly O[]; value: O; not?: string;
  /** What each option is called on screen, where that is not the option itself. */
  names?: Readonly<Partial<Record<O, string>>>;
}
/** Text such as code, edited in a box of its own. `check` says what is wrong with a value, or nothing. */
export interface TextParam<K extends string = string> {
  key: K; label: string; value: string; text: true; check: (v: string) => string | undefined;
}
export type Param = NumberParam | ChoiceParam | TextParam;
export type Values = Record<string, number | string>;
/** A function of the values that, like a method, also accepts values of a narrower type. */
type Method<V, R> = { check(v: V): R }['check'];
/** The values a list of controls gives, by key: a number, or one of the options. */
export type ValuesOf<P extends readonly Param[]> = {
  [Q in P[number] as Q['key']]: Q extends { options: readonly (infer O)[] } ? O : Q extends { text: true } ? string : number;
};
/** Where a shape starts: the measured model ("model") or one of SHAPES. */
export interface Source { id: string; values: Values }
/** A source and what happens to it. Operations that join two shapes carry the second one, itself a pipe. */
export interface Pipe { source: Source; ops: Op[] }
export interface Op { id: string; on: boolean; values: Values; other?: Pipe }

/**
 * How an operation works, in both the preview and Python. `V` are its values by key, as `op()` infers them from
 * `params`. The functions are methods so that a definition with its own values still counts as an OpDef.
 */
export interface OpDef<V extends Values = Values> {
  label: string;
  group: 'Combine' | 'Deform' | 'Offset' | 'Cut and fold' | 'Place';
  hint: string;
  params: readonly Param[];
  python(v: V, box: Box): string;
  /** Up to 8 numbers the GLSL reads as u(0) to u(7). */
  uniforms(v: V, box: Box): number[];
  /** Function body taking `vec3 p`, returning a distance. `f` evaluates the shape before this operation, `g` the second one. */
  glsl(f: string, u: (i: number) => string, row: number, g: string): string;
  /** Points of a curve the GLSL can look up with along(row, t, ...). */
  path?(v: V, box: Box): Vec3[];
  /** Where a point of the shape goes, for operations that move it. The box follows from it unless `box` knows a tighter one. */
  map?(v: V, box: Box): ((p: Vec3) => Vec3) | undefined;
  box?(b: Box, v: V, other: Box): Box;
  /** Something worth saying about these values, if anything. */
  warn?(v: V, box: Box): string | undefined;
  /** Reads true distances from its input, so a distorted input has to be corrected first. */
  needsDistance?: boolean | Method<V, boolean>;
  /** Takes a second shape. The value is where it appears at first, in a part of this box. */
  joins?: { id: string; at: (b: Box) => Vec3 };
  /** Returns values smaller than the true distance. */
  distorts?: boolean;
  /** Throws part of the shape away. While its line is open, the preview shows that part see-through. */
  removes?: boolean;
}
/** A shape with a formula. `V` as in OpDef. */
export interface ShapeDef<V extends Values = Values> {
  label: string;
  params: readonly Param[];
  python(v: V): string;
  uniforms(v: V): number[];
  /** Function body taking `vec3 p`, returning the exact distance (or a safe bound, see `distorts`). Numbers come from `u`; `v` only for choices. */
  glsl(u: (i: number) => string, v: V, prefix: string): string;
  /** GLSL written above that function, once, with every name it defines starting with `prefix`. */
  head?(v: V, prefix: string): string;
  box(v: V): Box;
  /** Values that cannot be drawn as they are, put right. */
  fit?(v: V): Values;
  /** Returns values smaller than the true distance, as Python's `shrunk`. */
  distorts?: boolean;
  /** For a call too long for one line: it is printed once above `shape = (`, as this name, and the step shows the name. */
  named?(v: V): string;
  /** Text of a named shape that is edited where its definition is printed. */
  edit?: Edit<V>;
}

/** Text the program lets you edit inside a printed definition. Applying it measures the slope if `measured`. */
export interface Edit<V extends Values = Values> {
  /** What it is, as in "its code". */
  what: string;
  /** The text as printed. */
  shown(v: V): string;
  /** The printed definition around that text: before it and after it. */
  around(line: string, shown: string): [string, string];
  /** The values the text makes, all but the slope. */
  set(v: V, text: string): Values;
  /** What is wrong with the text, or undefined. */
  check(text: string): string | undefined;
  /** Whether these values have a slope measured; otherwise it comes with the shape. */
  measured(v: V): boolean;
  /** One line, where Enter applies. */
  line?: boolean;
  /**
   * For a field held within this many mm of its surface: the slope is measured where it is not held, by steps along
   * the axes, as implicit() in Python does. Otherwise it is measured between close pairs anywhere in the box.
   */
  reach?(v: V): number;
}
