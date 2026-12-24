/**
 * Every operation, defined once: its controls, its Python, its GLSL and its effect on the bounding box.
 * tests/parity.e2e.ts checks that the GLSL and the Python really describe the same shape.
 */
export type { Vec3, Box, NumberParam, ChoiceParam, TextParam, Param, Values, Source, Pipe, Op } from './types';
export { unitFor, isNumber, isChoice, isText, AXES, type Axis, cutAt, route, stations } from './util';
export { params, resize } from './params';
export { OPS, type OpId, type ValuesFor } from './operations';
export { MODELS, modelWith, start } from './models';
export type { Model } from './models';
export { SHAPES, quoted } from './shapes';
export { GROUPS, MAX_OPS, MAX_SLOTS, count, shape, moved, create, MODEL, measures, plan, without } from './pipe';
export type { Stage, Plan } from './pipe';
export { source, stem, fileName, head, closing, comma, definitions, defined, lines, imports, python, type Definition } from './python';
