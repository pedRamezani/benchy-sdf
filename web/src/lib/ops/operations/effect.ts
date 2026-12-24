/** Operations that change the look of the whole surface: cubes, slabs, textures. */
import { type OpDef } from '../types';
import { AXES, grow, num, op, pick, rad } from '../util';

/** Half side of a cube, how far it reaches from its cell's centre along an axis, and the jitter actually used (as cube_reach in Python). */
export function cubeReach(size: number, scale: number, turn: number, jitter: number, sphere = false): [number, number, number] {
  const h = (scale * size) / 2, extent = h * (turn && !sphere ? Math.sqrt(3) : 1), j = Math.min(jitter, Math.max(0, 0.9 * size - extent));
  return [h, extent + j, j];
}

const VOXEL_DEFAULTS = { scale: 1, turn: 0, jitter: 0, seed: 0 } as const;
type Voxels = { size: number; scale: number; turn: number; jitter: number; seed: number; shape: 'cube' | 'sphere' };
/** Spheres may be up to 1.6 cells across; cubes up to one. */
const scaleOf = (v: Voxels) => Math.min(v.scale, v.shape === 'sphere' ? 1.6 : 1);
const reach = (v: Voxels) => cubeReach(v.size, scaleOf(v), v.turn, v.jitter, v.shape === 'sphere');

export const EFFECT = {
  voxelize: op({
    label: 'Voxels', group: 'Effect', hint: 'Rebuild from cubes or balls on a grid; turn and jitter them for a glitch',
    params: [
      pick('shape', 'Pieces', ['cube', 'sphere'] as const, 'cube', { cube: 'Cubes', sphere: 'Balls' }),
      num('size', 'Cell', 0.5, 8, 0.1, 2), num('scale', 'Piece size', 0.3, 1.6, 0.01, 1, '×'),
      num('turn', 'Turn', 0, 45, 1, 0, '°'), num('jitter', 'Jitter', 0, 3, 0.05, 0), num('seed', 'Seed', 0, 99, 1, 0, '')
    ],
    python: (v) => {
      const sphere = v.shape === 'sphere', w = { ...v, scale: scaleOf(v) };
      const extra = (Object.keys(VOXEL_DEFAULTS) as (keyof typeof VOXEL_DEFAULTS)[]).filter((k) => w[k] !== VOXEL_DEFAULTS[k] && !(sphere && k === 'turn'));
      return `.voxelize(${[`${v.size}`, ...extra.map((k) => `${k}=${w[k]}`), ...(sphere ? ['shape="sphere"'] : [])].join(', ')})`;
    },
    // u(2) is the turn, or -1 for balls.
    uniforms: (v) => {
      const sphere = v.shape === 'sphere', [h, r, j] = reach(v);
      return [v.size, h, sphere ? -1 : rad(v.turn), j, v.seed, v.size - r, (sphere ? 1 : Math.sqrt(3)) * h + Math.sqrt(3) * j];
    },
    // The cubes of the 8 cells around p, and past them a bound: farther cells are at least u(5) away, and every
    // cube lies within u(6) of its centre, which is inside.
    glsl: (f, u) => `float s = ${u(0)}, h = ${u(1)}, t = ${u(2)}, j = ${u(3)}; uint seed = uint(${u(4)});
      vec3 base = floor(p / s); float best = max(${u(5)}, ${f}(p) - ${u(6)});
      for (int c = 0; c < 8; c++) {
        vec3 cell = base + vec3(c >> 2, (c >> 1) & 1, c & 1);
        if (${f}(cell * s) >= 0.) continue;
        vec3 q = p - cell * s; uint key = cellKey(ivec3(cell), seed);
        if (j > 0.) q -= j * vec3(rand(key, 4u), rand(key, 5u), rand(key, 6u));
        if (t < 0.) { best = min(best, length(q) - h); continue; }
        if (t > 0.) { q.xy = turn(q.xy, -t * rand(key, 3u)); q.zx = turn(q.zx, -t * rand(key, 2u)); q.yz = turn(q.yz, -t * rand(key, 1u)); }
        best = min(best, beyond(abs(q) - h));
      }
      return best;`,
    box: (b, v) => grow(b, reach(v)[1]),
    warn: (v) => {
      const j = reach(v)[2];
      if (v.shape === 'cube' && v.scale > 1) return 'Cubes stop at one cell across; only balls can be larger.';
      return j < v.jitter ? `Jitter stops at ${j.toFixed(2)} mm here: a piece may not reach past the cells beside it. Make the pieces smaller to allow more.` : undefined;
    },
    distorts: true
  }),
  layer_shift: op({
    label: 'Layer shift', group: 'Effect', hint: 'Cut into slabs and push each one sideways',
    params: [num('thickness', 'Slab', 0.5, 12, 0.1, 3), num('shift', 'Shift', 0, 8, 0.05, 1.5), pick('axis', 'Across', AXES, 'z'), num('seed', 'Seed', 0, 99, 1, 0, '')],
    python: (v) => `.layer_shift(${[`${v.thickness}`, `${v.shift}`, ...(v.axis !== 'z' ? [`axis="${v.axis}"`] : []), ...(v.seed ? [`seed=${v.seed}`] : [])].join(', ')})`,
    uniforms: (v) => [v.thickness, v.shift, AXES.indexOf(v.axis), v.seed],
    // Its own slab and the nearer neighbour, each the shape pushed by that slab's offset; the rest is bounded.
    glsl: (f, u) => `float t = ${u(0)}, m = ${u(1)}, e = t / 100.; int a = int(${u(2)}); uint seed = uint(${u(3)});
      float x = p[a] / t, k = floor(x), best = max(t / 2. - e, ${f}(p) - m * 1.4142136);
      for (int i = 0; i < 2; i++) {
        float n = i == 0 ? k : k + (x - k > .5 ? 1. : -1.); uint key = cellKey(ivec3(int(n), 0, 0), seed);
        vec3 o = vec3(0); o[(a + 1) % 3] = m * rand(key, 1u); o[(a + 2) % 3] = m * rand(key, 2u);
        best = min(best, max(${f}(p - o), abs(p[a] - (n + .5) * t) - t / 2. - e));
      }
      return best;`,
    box: (b, v) => {
      const a = AXES.indexOf(v.axis), out = grow(b, Math.abs(v.shift));
      out.lo[a] = b.lo[a]; out.hi[a] = b.hi[a];
      return out;
    },
    distorts: true
  })
} satisfies Record<string, OpDef>;
