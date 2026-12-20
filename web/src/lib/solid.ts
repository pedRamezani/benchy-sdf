/** The C++ core as WebAssembly: one STL file, read and repaired exactly as load() in Python does. */
export interface Info { vertices: number; triangles: number; holes: number; flipped: number; area: number; lo: number[]; hi: number[]; /** The skin it was closed with, in mm, or 0. */ wrapped: number }

/** What the core exports. Pointers are numbers, sizes BigInts. */
interface Core {
  memory: WebAssembly.Memory;
  _initialize(): void;
  malloc(bytes: number): number;
  free(at: number): void;
  stl_read(at: number, length: bigint, onBed: number, skin: number): number;
  stl_error(solid: number): number;
  stl_info(solid: number, out: number): void;
  stl_copy(solid: number, vertices: number, faces: number): void;
  stl_mesh(solid: number): number;
  stl_free(solid: number): void;
  mesh_blocks(mesh: number, origin: number, step: number, at: number, count: bigint, dim: number, out: number): void;
}

export class Solid {
  readonly info: Info;
  private core: Core;
  private mesh: number;
  /** After wrapping: the result as a binary STL, so other workers can read it instead of wrapping again. */
  readonly closed?: Uint8Array;

  /** `skin` closes any file, see load() in Python; below 0 it asks for about that many triangles instead. */
  constructor(module: WebAssembly.Module, file: Uint8Array, skin = 0) {
    // The C++ library names a few system calls for printing; nothing here prints.
    const imports: Record<string, Record<string, () => number>> = {};
    for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = () => 0;
    const core = (this.core = new WebAssembly.Instance(module, imports).exports as unknown as Core);
    core._initialize();
    const at = this.give(file), solid = core.stl_read(at, BigInt(file.length), 1, skin);
    core.free(at);
    const text = new Uint8Array(core.memory.buffer, core.stl_error(solid)), error = new TextDecoder().decode(text.slice(0, text.indexOf(0)));
    if (error) throw new Error(error);
    const out = this.space(12 * 8);
    core.stl_info(solid, out);
    const [vertices, triangles, holes, flipped, area, ...rest] = new Float64Array(core.memory.buffer, out, 12);
    core.free(out);
    this.info = { vertices, triangles, holes, flipped, area, lo: rest.slice(0, 3), hi: rest.slice(3, 6), wrapped: rest[6] };
    if (skin) this.closed = this.file(solid);
    this.mesh = core.stl_mesh(solid);
    core.stl_free(solid);
  }

  private file(solid: number): Uint8Array {
    const { core } = this, { vertices, triangles } = this.info, v = this.space(vertices * 24), f = this.space(triangles * 12);
    core.stl_copy(solid, v, f);
    const V = new Float64Array(core.memory.buffer, v, vertices * 3), F = new Int32Array(core.memory.buffer, f, triangles * 3);
    const out = new DataView(new ArrayBuffer(84 + 50 * triangles));
    out.setUint32(80, triangles, true);
    for (let t = 0; t < triangles; t++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) out.setFloat32(84 + 50 * t + 12 + 12 * c + 4 * k, V[F[3 * t + c] * 3 + k], true);
    core.free(v); core.free(f);
    return new Uint8Array(out.buffer);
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
