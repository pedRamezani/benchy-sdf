import { type Grid, mesh, stl } from './mesher';

self.onmessage = (e: MessageEvent<Grid>) => {
  const out = stl(mesh(e.data));
  self.postMessage(out, { transfer: [out.file] });
};
