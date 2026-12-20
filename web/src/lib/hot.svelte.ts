import type { Op } from './ops';

/** The values under the pointer, in the view or the panel, so that the other side lights them up too. */
export const hot = $state<{ op?: Op; keys: string[] }>({ keys: [] });
export function heat(op?: Op, keys: string[] = []) {
  hot.op = op;
  hot.keys = op ? keys : [];
}
