/** The integer hash and random numbers per grid cell of the GLSL (mix32, cellKey, rand) and effects.py. */
export function mix32(x: number): number {
  x >>>= 0; x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0; x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0; x ^= x >>> 16;
  return x >>> 0;
}
export const cellKey = (c: readonly [number, number, number], seed: number) =>
  mix32(c[0] + mix32(c[1] + mix32(c[2] + mix32(seed))));
/** The n-th random number of a key, in [-1, 1). */
export const rand = (key: number, n: number) => mix32(key + n) / 2 ** 31 - 1;
