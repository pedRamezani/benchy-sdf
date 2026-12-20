/** Following a point through the operations that come after it. */
import { OPS, type Plan, type Vec3 } from '../ops';

/** Where a point goes. */
export type Move = (p: Vec3) => Vec3;

/**
 * For a plan whose result goes on through `after`: where each stage moves its points (`maps`, none for one that keeps
 * them), where a point of each stage's result ends up (`rest`), and where a point of its start does (`all`).
 */
export function carry(p: Plan, after: Move): { maps: (Move | undefined)[]; rest: Move[]; all: Move } {
  const maps = p.stages.map(({ op, before }) => (op.on ? OPS[op.id].map?.(op.values, before) : undefined)), rest: Move[] = [];
  let all = after;
  for (let i = maps.length - 1; i >= 0; i--) {
    const map = maps[i], then = all;
    rest[i] = then;
    if (map) all = (q) => then(map(q));
  }
  return { maps, rest, all };
}
