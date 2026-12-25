import { type Camera, look, middle } from './camera';
import { type FieldData, spline } from './data';
import { compile, finished, type Program, texture3D } from './gl';
import { extent, measure, type Measured } from './measure';
import { type Box, MAX_SLOTS, type Model, type Op, type Pipe, plan, without, type Plan, type Vec3 } from './ops';
import { NODES } from './path';
import { field, type Grid, MAX_GRIDS, MEASURE, paths, SAMPLE, uniforms, VIEW } from './shader';

export interface Slice { on: boolean; axis: number; at: number }
/** Texture units: the first grid of measured distances, and one for work in progress. 0 to 5 are taken by the rest. */
const GRIDS = 6, SPARE = GRIDS + MAX_GRIDS;

export class Renderer {
  private gl: WebGL2RenderingContext;
  /** The field source the view shader was built from. */
  key = '';
  private view?: Program;
  private sampler?: Program;
  private samplerKey = '';
  private model?: Model;
  private bounds!: Box;
  private data!: FieldData;
  private textures: WebGLTexture[] = [];
  /** The coarse grid of each variant seen so far, as spline weights. */
  private weights = new Map<Uint16Array, Uint16Array>();
  private measured: Measured[] = [];

  constructor(private canvas: HTMLCanvasElement, data: FieldData) {
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('this browser has no WebGL2');
    this.gl = gl;
    gl.bindVertexArray(gl.createVertexArray());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, NODES, MAX_SLOTS * 3);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    this.load(data);
  }

  /** Replace the model with another one. */
  load(data: FieldData) {
    const gl = this.gl;
    this.textures.forEach((t) => gl.deleteTexture(t));
    for (const p of [this.view, this.sampler, ...this.measured.map((m) => m.program)]) if (p) gl.deleteProgram(p.id); // they hold the old grid's numbers
    this.measured.forEach((m) => gl.deleteTexture(m.tex));
    this.measured = [];
    this.textures = []; this.weights.clear(); this.view = this.sampler = this.model = undefined; this.data = data;
    const { B, count, dim: [x, y, z] } = data, M = B + 1, per = Math.ceil(Math.cbrt(count));
    this.texture(0, gl.R16F, per * M, per * M, per * M, gl.LINEAR);
    // One upload per layer of bricks: tens of thousands of small ones can stall a phone.
    const row = per * M, layer = new Uint16Array(row * row * M);
    for (let l = 0; l * per * per < count; l++) {
      for (let i = l * per * per, end = Math.min(count, i + per * per), n = 0; i < end; i++, n++) {
        const to = Math.floor(n / per) * M * row + (n % per) * M;
        for (let a = 0; a < M; a++) for (let b = 0; b < M; b++) {
          const from = ((i * M + a) * M + b) * M;
          layer.set(data.bricks.subarray(from, from + M), a * row * row + b * row + to);
        }
      }
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, l * M, row, row, M, gl.RED, gl.HALF_FLOAT, layer);
    }
    this.texture(1, gl.R16F, 2 * z + 1, 2 * y + 1, 2 * x + 1, gl.LINEAR);
    this.texture(2, gl.R32I, z, y, x, gl.NEAREST);
    this.use('original');
    const error = gl.getError();
    if (error || gl.isContextLost()) throw new Error(`the GPU did not accept the distance field (${error || 'context lost'})`);
  }

  /** Switch to another variant of the boat. All share one brick atlas, so only the two small grids change. */
  use(model: Model) {
    if (model === this.model) return;
    const { gl, data: { variants, size, dim: [x, y, z] } } = this, v = variants[model], weights = this.weights.get(v.coarse) ?? spline(v.coarse, [x, y, z].map((n) => 2 * n + 1), size);
    this.weights.set(v.coarse, weights);
    gl.activeTexture(gl.TEXTURE1);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, 2 * z + 1, 2 * y + 1, 2 * x + 1, gl.RED, gl.HALF_FLOAT, weights);
    gl.activeTexture(gl.TEXTURE2);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, z, y, x, gl.RED_INTEGER, gl.INT, v.index);
    this.model = model;
    this.bounds = v.bounds;
  }

  /** Measures the distances a shape needs, unless that was done before. Returns whether there was anything to do. */
  private measure(grids: Grid[], draft = false): boolean {
    return grids.filter((grid, i) => {
      const { gl, data: { unit } } = this, old = this.measured[i] as Measured | undefined, { key, pad } = extent(grid, this.model, unit);
      if (old?.key === key && (draft || !old.draft)) return false;
      const program = old?.source === grid.source ? old.program : this.compile(grid.source + MEASURE, old?.program);
      if (old) gl.deleteTexture(old.tex);
      const { tex, at } = measure(gl, grid, pad, unit, draft, program, () => this.feed(program.at, grid.part), GRIDS + i, SPARE);
      this.measured[i] = { key, source: grid.source, program, tex, at, draft };
      return true;
    }).length > 0;
  }

  /** Everything about the operations that is not in the shader source. */
  private feed(at: Program['at'], p: Plan) {
    const gl = this.gl, curves = paths(p);
    gl.uniform4fv(at.u, uniforms(p));
    for (let i = 0; i < MAX_GRIDS; i++) if (`far${i}` in at) { gl.uniform1i(at[`far${i}`], GRIDS + i); gl.uniform4fv(at[`at${i}`], this.measured[i].at); }
    if (!curves) return;
    gl.activeTexture(gl.TEXTURE5);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NODES, MAX_SLOTS * 3, gl.RGBA, gl.FLOAT, curves);
  }

  private texture(unit: number, format: number, w: number, h: number, d: number, filter: number) {
    this.textures.push(texture3D(this.gl, unit, format, [w, h, d], filter));
  }

  /** A program that reads this model's distance field. */
  private compile(fragment: string, old?: Program): Program {
    const { gl, data: d } = this, { id, at } = compile(gl, fragment, old);
    gl.uniform1i(at.atlas, 0); gl.uniform1i(at.coarse, 1); gl.uniform1i(at.index, 2); gl.uniform1i(at.paths, 5);
    gl.uniform3iv(at.dim, d.dim); gl.uniform3fv(at.origin, d.origin); gl.uniform1f(at.size, d.size); gl.uniform1f(at.unit, d.unit);
    gl.uniform1i(at.B, d.B); gl.uniform1i(at.perRow, Math.ceil(Math.cbrt(d.count)));
    return { id, at };
  }

  /** What the GPU says about a fragment shader that does not compile, or nothing if it does. */
  complaint(fragment: string): string | undefined {
    try { this.gl.deleteProgram(compile(this.gl, fragment).id); } catch (e) { return e instanceof Error ? e.message : String(e); }
  }

  /** What to mention when something goes wrong on a device we cannot see. */
  get device(): string {
    const gl = this.gl, info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  /** Milliseconds until the GPU has finished everything asked of it so far. */
  finished(): Promise<number> { return finished(this.gl); }

  /** `covered` is how many CSS pixels at the bottom are hidden; the shape is centred in what is left, or the point `aim` is. `pass` counts the pictures of the same view that are averaged to smooth the edges. `draft` allows rougher distances for a shape that just changed. Returns whether this took longer than drawing alone. */
  draw(pipe: Pipe, cam: Camera, slice: Slice, quality: number, covered = 0, aim?: Vec3, pass = 0, draft = false, ghost?: Op, strength = 1): boolean {
    const { gl, canvas } = this;
    const shape = plan(this.bounds, pipe), { source: key, grids } = field(shape, ghost), fresh = !this.view || key !== this.key;
    const measured = this.measure(grids, draft);
    if (!this.view || fresh) { this.view = this.compile(key + VIEW, this.view); this.key = key; }
    const s = Math.min(devicePixelRatio, 2) * quality;
    const w = Math.max(1, Math.round(canvas.clientWidth * s)), h = Math.max(1, Math.round(canvas.clientHeight * s));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const { at, id } = this.view;
    // The see-through part can reach past what is kept, so the march has to reach it too.
    const whole = ghost && plan(this.bounds, without(pipe, ghost)).box, box: Box = whole ? { lo: shape.box.lo.map((x, i) => Math.min(x, whole.lo[i])) as Vec3, hi: shape.box.hi.map((x, i) => Math.max(x, whole.hi[i])) as Vec3 } : shape.box;
    const center = middle(box), radius = Math.hypot(...box.lo.map((x, i) => box.hi[i] - x)) / 2 + this.data.unit;
    const { eye, right, up, back } = look(cam, aim ?? center, shape.start);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(id);
    gl.viewport(0, 0, w, h);
    this.feed(at, shape);
    gl.uniform3fv(at.center, center); gl.uniform1f(at.radius, radius);
    gl.uniform3fv(at.eye, eye); gl.uniformMatrix3fv(at.cam, false, [...right, ...up, ...back]);
    gl.uniform3f(at.res, w, h, covered * s);
    gl.uniform1i(at.axis, slice.on ? slice.axis : -1); gl.uniform1f(at.slice, slice.at);
    gl.uniform1i(at.distorted, +shape.distorted); gl.uniform1f(at.bed, Math.max(60 * this.data.unit, Math.hypot(center[0], center[1]) + radius));
    // Each picture looks through another spot of the pixel. Spread by the R2 sequence, the first in the middle.
    gl.uniform1f(at.ghosted, ghost ? strength : 0);
    gl.uniform2f(at.shift, ...([0.7549, 0.5698].map((a) => ((0.5 + pass * a) % 1) - 0.5) as [number, number]));
    if (pass) { gl.enable(gl.BLEND); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); gl.blendColor(0, 0, 0, 1 / (pass + 1)); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    return fresh || measured;
  }

  private target(shape: Plan, w: number, h: number): { p: Program; done: () => void } {
    const gl = this.gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('this browser cannot read the field back from the GPU');
    const { source: key, grids } = field(shape);
    this.measure(grids);
    if (!this.sampler || key !== this.samplerKey) { this.sampler = this.compile(key + SAMPLE, this.sampler); this.samplerKey = key; }
    const tex = gl.createTexture(), fb = gl.createFramebuffer();
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { p: this.sampler, done: () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(tex); } };
  }

  /** Field values at arbitrary points (x, y, z triples). */
  sample(pipe: Pipe, xyz: ArrayLike<number>): Float32Array {
    const out = this.values(plan(this.bounds, pipe), xyz, 0);
    return Float32Array.from({ length: xyz.length / 3 }, (_, i) => out[i * 4]);
  }

  /** Value and gradient at many points, four numbers each, in batches that keep the page responsive. */
  async probe(pipe: Pipe, xyz: Float32Array, slope: number, progress: (t: number) => void): Promise<Float32Array> {
    const shape = plan(this.bounds, pipe), n = xyz.length / 3, out = new Float32Array(n * 4), batch = 1 << 18;
    for (let i = 0; i < n; i += batch) {
      const m = Math.min(batch, n - i);
      out.set(this.values(shape, xyz.subarray(i * 3, (i + m) * 3), slope).subarray(0, m * 4), i * 4);
      progress((i + m) / n);
      await new Promise((r) => setTimeout(r));
    }
    return out;
  }

  /**
   * The field on blocks of FINE³ points `step` apart, given their first corners: FINE³ values per block, x fastest.
   * Only the corners go to the GPU, which works out the rest.
   */
  async blocks(pipe: Pipe, origins: Float32Array, step: number, progress: (t: number) => void): Promise<Float32Array> {
    const shape = plan(this.bounds, pipe), n = origins.length / 3, out = new Float32Array(n * 64), batch = 4096;
    for (let i = 0; i < n; i += batch) {
      const m = Math.min(batch, n - i), got = this.values(shape, origins.subarray(i * 3, (i + m) * 3), 0, step);
      for (let k = 0; k < m * 64; k++) out[i * 64 + k] = got[k * 4];
      progress((i + m) / n);
      await new Promise((r) => setTimeout(r));
    }
    return out;
  }

  private values(shape: Plan, xyz: ArrayLike<number>, slope: number, block = 0): Float32Array {
    const gl = this.gl, n = xyz.length / 3, tw = Math.min(n, 1024), th = Math.ceil(n / tw);
    // In blocks, every point given stands for 64 in the result.
    const w = block ? Math.min(n * 64, 1024) : tw, h = block ? Math.ceil((n * 64) / w) : th;
    const { p, done } = this.target(shape, w, h), src = new Float32Array(tw * th * 4), out = new Float32Array(w * h * 4);
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) src[i * 4 + a] = xyz[i * 3 + a];
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, tw, th, 0, gl.RGBA, gl.FLOAT, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.useProgram(p.id);
    gl.viewport(0, 0, w, h);
    gl.uniform1i(p.at.points, 3); gl.uniform1i(p.at.grid, 0); gl.uniform1f(p.at.slope, slope); gl.uniform1f(p.at.block, block); this.feed(p.at, shape);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
    gl.deleteTexture(tex);
    done();
    return out;
  }

  /** Field values on a regular grid that encloses the shape, x fastest. */
  async grid(pipe: Pipe, voxel: number, progress: (t: number) => void) {
    const gl = this.gl, shape = plan(this.bounds, pipe), { box } = shape;
    const start = box.lo.map((x) => x - 1.5 * voxel), dim = box.lo.map((x, i) => Math.ceil((box.hi[i] - x) / voxel) + 4);
    const [nx, ny, nz] = dim, total = nx * ny * nz;
    if (total > 45e6 || Math.max(nx, ny) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('the shape is too large for this detail; choose a coarser one');
    const values = new Float32Array(total), row = new Float32Array(nx * ny * 4);
    for (let z = 0; z < nz; z += 16) {
      // Set up again for every batch: the view may have drawn in between.
      const { p, done } = this.target(shape, nx, ny);
      gl.useProgram(p.id);
      gl.uniform1i(p.at.grid, 1); gl.uniform1i(p.at.points, 3); gl.uniform1f(p.at.step_, voxel); gl.uniform1f(p.at.slope, 0); gl.uniform1f(p.at.block, 0); this.feed(p.at, shape);
      for (let k = z; k < Math.min(nz, z + 16); k++) {
        gl.viewport(0, 0, nx, ny);
        gl.uniform3f(p.at.start, start[0], start[1], start[2] + k * voxel);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.readPixels(0, 0, nx, ny, gl.RGBA, gl.FLOAT, row);
        for (let i = 0, o = k * nx * ny; i < nx * ny; i++) values[o + i] = row[i * 4];
      }
      done();
      progress(Math.min(1, (z + 16) / nz));
      await new Promise((r) => setTimeout(r));
    }
    return { values, dim: dim as [number, number, number], start: start as [number, number, number], voxel };
  }
}
