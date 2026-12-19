/** Data types of shapes and operations. */

export type Vec3 = [number, number, number];
export interface Box { lo: Vec3; hi: Vec3 }
/** `when` hides the control while it would change nothing. */
export interface NumberParam { key: string; label: string; min: number; max: number; step: number; value: number; unit: string; when?: (v: Values) => boolean }
/** `not` names another choice that must stay different. */
export interface ChoiceParam { key: string; label: string; options: string[]; value: string; not?: string }
export type Param = NumberParam | ChoiceParam;
export type Values = Record<string, number | string>;
/** Where a shape starts: the measured model ("model") or one of SHAPES. */
export interface Source { id: string; values: Values }
/** A source and what happens to it. Operations that join two shapes carry the second one, itself a pipe. */
export interface Pipe { source: Source; ops: Op[] }
export interface Op { id: string; on: boolean; values: Values; other?: Pipe }

export interface OpDef {
  label: string;
  group: 'Combine' | 'Deform' | 'Offset' | 'Cut and fold' | 'Place';
  hint: string;
  params: Param[];
  python: (v: any, box: Box) => string;
  /** Up to 8 numbers the GLSL reads as u(0) to u(7). */
  uniforms: (v: any, box: Box) => number[];
  /** Function body taking `vec3 p`, returning a distance. `f` evaluates the shape before this operation, `g` the second one. */
  glsl: (f: string, u: (i: number) => string, row: number, g: string) => string;
  /** Points of a curve the GLSL can look up with along(row, t, ...). */
  path?: (v: any, box: Box) => Vec3[];
  /** Where a point of the shape goes, for operations that move it. The box follows from it unless `box` knows a tighter one. */
  map?: (v: any, box: Box) => ((p: Vec3) => Vec3) | undefined;
  box?: (b: Box, v: any, other: Box) => Box;
  /** Something worth saying about these values, if anything. */
  warn?: (v: any, box: Box) => string | undefined;
  /** Reads true distances from its input, so a distorted input has to be corrected first. */
  needsDistance?: boolean | ((v: any) => boolean);
  /** Takes a second shape. The value is where it appears at first, in a part of this box. */
  joins?: { id: string; at: (b: Box) => Vec3 };
  /** Returns values smaller than the true distance. */
  distorts?: boolean;
  /** Throws part of the shape away. While its line is open, the preview shows that part see-through. */
  removes?: boolean;
}
export interface ShapeDef {
  label: string;
  params: Param[];
  python: (v: any) => string;
  uniforms: (v: any) => number[];
  /** Function body taking `vec3 p`, returning the exact distance. */
  glsl: (u: (i: number) => string) => string;
  box: (v: any) => Box;
  /** Values that cannot be drawn as they are, put right. */
  fit?: (v: any) => Values;
}
