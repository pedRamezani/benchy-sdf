/** Every operation, in the order the menu shows them. */
import { type OpDef } from '../types';
import { COMBINE } from './combine';
import { CUT } from './cut';
import { DEFORM } from './deform';
import { EFFECT } from './effect';
import { OFFSET } from './offset';
import { PLACE } from './place';

const ALL = { ...COMBINE, ...DEFORM, ...OFFSET, ...CUT, ...EFFECT, ...PLACE };
export const OPS: Record<string, OpDef> = ALL;
export type OpId = keyof typeof ALL;
/** The values of one operation, by key, typed as its controls give them. */
export type ValuesFor<K extends OpId> = Parameters<(typeof ALL)[K]['python']>[0];
