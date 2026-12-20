/**
 * Measuring true distances on the GPU, for operations that read them from a shape whose values are no longer mm:
 * the zero surface is found on a grid, spread outward by jump flooding, and stored as a 3D texture.
 */
import { type Program, scratch } from './gl';
import type { Grid } from './shader';

/** Distances measured for a part of a shape, and what they were measured for. */
export interface Measured { key: string; source: string; program: Program; tex: WebGLTexture; at: number[]; draft: boolean }
/** Points in one grid: enough for a step of about 1 mm on the boat, and a quarter of that while a slider moves. */
const POINTS = 6e5;

/** How far around its part a grid reaches, and what it depends on, so that it is only measured again when that changes. */
export function extent({ source, part, seam }: Grid, model: string | undefined, unit: number): { key: string; pad: number } {
  // A seam reaches 1.25 times its width out. Offsets stay below 4 mm.
  const pad = Math.max(6 * unit, 1.3 * seam);
  return { key: JSON.stringify([model, pad, part, source]), pad };
}

/**
 * Measures one grid with `program`, whose uniforms `feed` has to fill in first, into a texture on unit `target`.
 * `spare` is a texture unit free for the work in between.
 */
export function measure(gl: WebGL2RenderingContext, { part }: Grid, pad: number, unit: number, draft: boolean, program: Program, feed: () => void, target: number, spare: number): { tex: WebGLTexture; at: number[] } {
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('this GPU cannot measure distances, which this combination needs');
  const { lo, hi } = part.box, size = lo.map((x, a) => hi[a] - x + 2 * pad);
  const step = Math.max(0.4 * unit, Math.cbrt((size[0] * size[1] * size[2]) / (draft ? POINTS / 4 : POINTS))), count = size.map((s) => Math.ceil(s / step) + 1);
  const at = [...lo.map((x) => x - pad), step], tiles = Math.ceil(Math.sqrt((count[2] * count[1]) / count[0])), w = tiles * count[0], h = Math.ceil(count[2] / tiles) * count[1];
  const { at: u } = program, fb = gl.createFramebuffer();
  gl.useProgram(program.id);
  feed();
  gl.uniform1i(u.spots, spare); gl.uniform3iv(u.count, count); gl.uniform1i(u.tiles, tiles); gl.uniform4fv(u.at, at);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.activeTexture(gl.TEXTURE0 + spare);
  let [from, to] = [scratch(gl, w, h), scratch(gl, w, h)];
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
  gl.activeTexture(gl.TEXTURE0 + target);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.getExtension('OES_texture_float_linear') ? gl.RG32F : gl.RG16F, count[0], count[1], count[2]);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
  // The program must not read the texture it is about to write.
  gl.bindTexture(gl.TEXTURE_3D, null);
  gl.activeTexture(gl.TEXTURE0 + spare);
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
  gl.activeTexture(gl.TEXTURE0 + target);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  return { tex, at };
}
