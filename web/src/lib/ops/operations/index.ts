/** Every operation, in the order the menu shows them. */
import { type OpDef } from '../types';
import { COMBINE } from './combine';
import { CUT } from './cut';
import { DEFORM } from './deform';
import { OFFSET } from './offset';
import { PLACE } from './place';

export const OPS: Record<string, OpDef> = { ...COMBINE, ...DEFORM, ...OFFSET, ...CUT, ...PLACE };
