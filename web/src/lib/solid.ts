/** The C++ core as WebAssembly: one STL file, read and repaired exactly as load() in Python does. */
export interface Info { vertices: number; triangles: number; holes: number; flipped: number; area: number; lo: number[]; hi: number[] }

export class Solid {
  readonly info: Info;
  private core: any;
  private mesh: number;

  constructor(module: WebAssembly.Module, file: Uint8Array) {
    // The C++ library names a few system calls for printing; nothing here prints.
    const imports: Record<string, Record<string, () => number>> = {};
    for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = () => 0;
    const core = (this.core = new WebAssembly.Instance(module, imports).exports as any);
    core._initialize();
    const at = this.give(file), solid = core.stl_read(at, BigInt(file.length), 1);
    core.free(at);
    const text = new Uint8Array(core.memory.buffer, core.stl_error(solid)), error = new TextDecoder().decode(text.slice(0, text.indexOf(0)));
    if (error) throw new Error(error);
    const out = this.space(11 * 8);
    core.stl_info(solid, out);
    const [vertices, triangles, holes, flipped, area, ...box] = new Float64Array(core.memory.buffer, out, 11);
    core.free(out);
    this.info = { vertices, triangles, holes, flipped, area, lo: box.slice(0, 3), hi: box.slice(3) };
    this.mesh = core.stl_mesh(solid);
    core.stl_free(solid);
  }

  private space(bytes: number): number {
    const at = this.core.malloc(bytes) >>> 0;
    if (!at) throw new Error('there is not enough memory for this model');
    return at;
  }
  private give(a: Uint8Array | Int32Array | Float64Array): number {
    const at = this.space(a.byteLength);
    new Uint8Array(this.core.memory.buffer, at).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    return at;
  }

  /** Distances as half floats on blocks of dim nodes; `at` holds the first node of each, counted in steps from origin. */
  blocks(origin: number[], step: number, at: Int32Array, dim: number[]): Uint16Array {
    const { core } = this, n = at.length / 3, count = n * dim[0] * dim[1] * dim[2];
    const given = [this.give(Float64Array.from(origin)), this.give(at), this.give(Int32Array.from(dim)), this.space(count * 2)];
    core.mesh_blocks(this.mesh, given[0], step, given[1], BigInt(n), given[2], given[3]);
    const out = new Uint16Array(core.memory.buffer, given[3], count).slice();
    given.forEach((p) => core.free(p));
    return out;
  }
}

export const fromHalf = (h: number) => {
  const e = (h >> 10) & 31, m = h & 1023, x = e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * (m / 1024);
  return h & 0x8000 ? -x : x;
};
