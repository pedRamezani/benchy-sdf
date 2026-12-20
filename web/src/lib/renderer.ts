import { type Camera, look, middle } from './camera';
import { type FieldData, spline } from './data';
import { type Box, MAX_SLOTS, type Model, type Op, type Pipe, plan, without, type Plan, type Vec3 } from './ops';
import { NODES } from './path';
import { field, type Grid, MAX_GRIDS, MEASURE, paths, SAMPLE, uniforms, VERTEX, VIEW } from './shader';

export interface Slice { on: boolean; axis: number; at: number }
/** Distances measured for a part of a shape, and what they were measured for. */
interface Measured { key: string; source: string; program: Program; tex: WebGLTexture; at: number[]; draft: boolean }
/** Points in one of those grids: enough for a step of about 1 mm on the boat, and a quarter of that while a slider moves. */
const POINTS = 6e5;
/** Texture units: the first of those grids, and one for work in progress. 0 to 5 are taken by the rest. */
const GRIDS = 6, SPARE = GRIDS + MAX_GRIDS;
type Program = { id: WebGLProgram; at: Record<string, WebGLUniformLocation | null> };

export class Renderer {
  private gl: WebGL2RenderingContext;
  private key = '';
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
    return grids.filter(({ source, part, seam }, i) => {
      const { gl, data: { unit } } = this, old = this.measured[i], { lo, hi } = part.box;
      // A seam reaches 1.25 times its width out. Offsets stay below 4 mm.
      const pad = Math.max(6 * unit, 1.3 * seam), size = lo.map((x, a) => hi[a] - x + 2 * pad);
      const key = JSON.stringify([this.model, pad, part, source]);
      if (old?.key === key && (draft || !old.draft)) return false;
      if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('this GPU cannot measure distances, which this combination needs');
      const step = Math.max(0.4 * unit, Math.cbrt(size[0] * size[1] * size[2] / (draft ? POINTS / 4 : POINTS))), count = size.map((s) => Math.ceil(s / step) + 1);
      const at = [...lo.map((x) => x - pad), step], tiles = Math.ceil(Math.sqrt((count[2] * count[1]) / count[0])), w = tiles * count[0], h = Math.ceil(count[2] / tiles) * count[1];
      const program = old?.source === source ? old.program : this.compile(source + MEASURE, old?.program), { at: u } = program, fb = gl.createFramebuffer();
      if (old) gl.deleteTexture(old.tex);
      gl.useProgram(program.id);
      this.feed(u, part);
      gl.uniform1i(u.spots, SPARE); gl.uniform3iv(u.count, count); gl.uniform1i(u.tiles, tiles); gl.uniform4fv(u.at, at);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.activeTexture(gl.TEXTURE0 + SPARE);
      let [from, to] = [0, 1].map(() => {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
        for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
        return t;
      });
      gl.viewport(0, 0, w, h);
      const pass = (stage: number, jump: number) => {
        gl.bindTexture(gl.TEXTURE_2D, from);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to, 0);
        gl.uniform1i(u.stage, stage); gl.uniform1i(u.jump, jump);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        [from, to] = [to, from];
      };
      pass(0, 0);
      for (let jump = 2 ** Math.ceil(Math.log2(Math.max(...count)) - 1); jump >= 1; jump /= 2) pass(1, jump);
      pass(1, 1);
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + GRIDS + i);
      gl.bindTexture(gl.TEXTURE_3D, tex);
      gl.texStorage3D(gl.TEXTURE_3D, 1, gl.getExtension('OES_texture_float_linear') ? gl.RG32F : gl.RG16F, count[0], count[1], count[2]);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
      // The program must not read the texture it is about to write.
      gl.bindTexture(gl.TEXTURE_3D, null);
      gl.activeTexture(gl.TEXTURE0 + SPARE);
      gl.bindTexture(gl.TEXTURE_2D, from);
      gl.uniform1i(u.stage, 2);
      gl.viewport(0, 0, count[0], count[1]);
      for (let z = 0; z < count[2]; z++) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, z);
        gl.uniform1i(u.layer, z);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fb); gl.deleteTexture(from); gl.deleteTexture(to);
      gl.activeTexture(gl.TEXTURE0 + GRIDS + i);
      gl.bindTexture(gl.TEXTURE_3D, tex);
      this.measured[i] = { key, source, program, tex, at, draft };
      return true;
    }).length > 0;
  }

  /** Everything about the operations that is not in the shader source. */
  private feed(at: Program['at'], p: Plan) {
    const gl = this.gl, curves = paths(p);
    gl.uniform4fv(at.u, uniforms(p));
    for (let i = 0; i < MAX_GRIDS; i++) if (at[`far${i}`] !== undefined) { gl.uniform1i(at[`far${i}`], GRIDS + i); gl.uniform4fv(at[`at${i}`], this.measured[i].at); }
    if (!curves) return;
    gl.activeTexture(gl.TEXTURE5);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NODES, MAX_SLOTS * 3, gl.RGBA, gl.FLOAT, curves);
  }

  private texture(unit: number, format: number, w: number, h: number, d: number, filter: number) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    const t = gl.createTexture();
    this.textures.push(t);
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texStorage3D(gl.TEXTURE_3D, 1, format, w, h, d);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, filter);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
  }

  private compile(fragment: string, old?: Program): Program {
    const gl = this.gl, id = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(id, s); gl.deleteShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
    }
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`shader link: ${gl.getProgramInfoLog(id)}`);
    if (old) gl.deleteProgram(old.id);
    const at: Program['at'] = {};
    for (let i = 0; i < gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(id, i)!.name;
      at[name.replace('[0]', '')] = gl.getUniformLocation(id, name);
    }
    gl.useProgram(id);
    const d = this.data;
    gl.uniform1i(at.atlas, 0); gl.uniform1i(at.coarse, 1); gl.uniform1i(at.index, 2); gl.uniform1i(at.paths, 5);
    gl.uniform3iv(at.dim, d.dim); gl.uniform3fv(at.origin, d.origin); gl.uniform1f(at.size, d.size); gl.uniform1f(at.unit, d.unit);
    gl.uniform1i(at.B, d.B); gl.uniform1i(at.perRow, Math.ceil(Math.cbrt(d.count)));
    return { id, at };
  }

  /** What to mention when something goes wrong on a device we cannot see. */
  get device(): string {
    const gl = this.gl, info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  /** Milliseconds until the GPU has finished everything asked of it so far. */
  async finished(): Promise<number> {
    const gl = this.gl, from = performance.now(), sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) return 0;
    while (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED && !gl.isContextLost() && performance.now() - from < 5000) await new Promise((r) => setTimeout(r, 1));
    gl.deleteSync(sync);
    return performance.now() - from;
  }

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
