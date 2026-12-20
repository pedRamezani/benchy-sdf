/** Small WebGL2 helpers the renderer builds on. */
import { VERTEX } from './shader';

/** A linked program and where each of its uniforms is, by name without `[0]`. */
export interface Program { id: WebGLProgram; at: Record<string, WebGLUniformLocation | null> }

/** Compiles and links a program from the shared vertex shader and `fragment`, deleting `old` once it worked. */
export function compile(gl: WebGL2RenderingContext, fragment: string, old?: Program): Program {
  const id = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(id, s); gl.deleteShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`shader: ${gl.getShaderInfoLog(s) ?? ''}`);
  }
  gl.linkProgram(id);
  if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`shader link: ${gl.getProgramInfoLog(id) ?? ''}`);
  if (old) gl.deleteProgram(old.id);
  const at: Program['at'] = {}, count = gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(id, i)!.name;
    at[name.replace('[0]', '')] = gl.getUniformLocation(id, name);
  }
  gl.useProgram(id);
  return { id, at };
}

/** A 3D texture on texture unit `unit`, clamped at its edges. */
export function texture3D(gl: WebGL2RenderingContext, unit: number, format: number, [w, h, d]: number[], filter: number): WebGLTexture {
  gl.activeTexture(gl.TEXTURE0 + unit);
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texStorage3D(gl.TEXTURE_3D, 1, format, w, h, d);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, filter);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
  return t;
}

/** A 2D texture of four floats per texel that is read exactly, for work in progress. */
export function scratch(gl: WebGL2RenderingContext, w: number, h: number): WebGLTexture {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
  return t;
}

/** Milliseconds until the GPU has finished everything asked of it so far. */
export async function finished(gl: WebGL2RenderingContext): Promise<number> {
  const from = performance.now(), sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  if (!sync) return 0;
  while (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED && !gl.isContextLost() && performance.now() - from < 5000) await new Promise((r) => setTimeout(r, 1));
  gl.deleteSync(sync);
  return performance.now() - from;
}
