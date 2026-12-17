/** A hash table of numbers, growing sums and the eigenvectors of a 3 x 3 matrix, for meshing millions of cells. */

export class Ids {
  private keys = new Float64Array(1 << 16).fill(-1);
  private ids = new Int32Array(1 << 16);
  size = 0;
  get(key: number, make: boolean): number {
    const mask = this.keys.length - 1;
    let i = (Math.imul(key | 0, 0x9e3779b1) ^ Math.imul(Math.floor(key / 4294967296), 0x85ebca6b)) & mask;
    while (this.keys[i] !== -1) { if (this.keys[i] === key) return this.ids[i]; i = (i + 1) & mask; }
    if (!make) return -1;
    this.keys[i] = key; this.ids[i] = this.size++;
    if (this.size * 2 > this.keys.length) this.grow();
    return this.size - 1;
  }
  private grow() {
    const keys = this.keys, ids = this.ids;
    this.keys = new Float64Array(keys.length * 2).fill(-1); this.ids = new Int32Array(keys.length * 2);
    const mask = this.keys.length - 1;
    for (let j = 0; j < keys.length; j++) if (keys[j] !== -1) {
      let i = (Math.imul(keys[j] | 0, 0x9e3779b1) ^ Math.imul(Math.floor(keys[j] / 4294967296), 0x85ebca6b)) & mask;
      while (this.keys[i] !== -1) i = (i + 1) & mask;
      this.keys[i] = keys[j]; this.ids[i] = ids[j];
    }
  }
  /** Every key with its number. */
  *entries(): Generator<[number, number]> { for (let i = 0; i < this.keys.length; i++) if (this.keys[i] !== -1) yield [this.keys[i], this.ids[i]]; }
}

/** A Float64Array that grows. */
export class Sums {
  data = new Float64Array(1 << 16);
  ensure(n: number) { if (n > this.data.length) { const d = new Float64Array(Math.max(n, this.data.length * 2)); d.set(this.data); this.data = d; } }
}

/** Eigenvalues and eigenvectors (columns of q) of a symmetric 3x3 matrix, by Jacobi rotations. */
export function eigen(m: number[]): { w: number[]; q: number[] } {
  const a = m.slice(), q = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 12; sweep++) {
    const off = a[1] ** 2 + a[2] ** 2 + a[5] ** 2;
    if (off < 1e-20 * (a[0] ** 2 + a[4] ** 2 + a[8] ** 2 + 1e-30)) break;
    for (const [p, r] of [[0, 1], [0, 2], [1, 2]]) {
      const apr = a[p * 3 + r];
      if (Math.abs(apr) < 1e-30) continue;
      const theta = (a[r * 3 + r] - a[p * 3 + p]) / (2 * apr);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { // a = J^T a J
        const akp = a[k * 3 + p], akr = a[k * 3 + r];
        a[k * 3 + p] = c * akp - s * akr; a[k * 3 + r] = s * akp + c * akr;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p * 3 + k], ark = a[r * 3 + k];
        a[p * 3 + k] = c * apk - s * ark; a[r * 3 + k] = s * apk + c * ark;
      }
      for (let k = 0; k < 3; k++) {
        const qkp = q[k * 3 + p], qkr = q[k * 3 + r];
        q[k * 3 + p] = c * qkp - s * qkr; q[k * 3 + r] = s * qkp + c * qkr;
      }
    }
  }
  return { w: [a[0], a[4], a[8]], q };
}
