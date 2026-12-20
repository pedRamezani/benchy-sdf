import { Solid } from './solid';
import type { Job } from './open';

let solid: Solid;
self.onmessage = ({ data }: MessageEvent<Job>) => {
  try {
    if ('module' in data) { solid = new Solid(data.module, data.file, data.skin); self.postMessage({ info: solid.info, closed: solid.closed }); return; }
    const values = solid.blocks(data.origin, data.step, data.at, data.dim);
    self.postMessage({ values }, { transfer: [values.buffer] });
  } catch (e) {
    // The core was built without exceptions, so running out of memory stops it dead.
    self.postMessage({ error: e instanceof WebAssembly.RuntimeError || e instanceof RangeError ? 'there is not enough memory for this model' : (e as Error).message });
  }
};
