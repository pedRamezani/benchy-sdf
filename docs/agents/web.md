# Web app

Svelte 5 with runes and Vite, no SvelteKit.

- `npm run check` (svelte-check) does the types, `npm run lint` (ESLint with typescript-eslint's strict type-checked rules and eslint-plugin-svelte) catches what the types allow; `npm run lint -- --fix` fixes what it can. Both must be clean, tests included. Disable a rule only on the line, with `--` and the reason.
- Keep files to one job. Logic goes in `src/lib` as plain TypeScript; state with runes that a component would otherwise carry goes in a class in a `.svelte.ts` file (`history.svelte.ts`, `sheet.svelte.ts`); a part of the page with its own markup gets its own component.
- Operations are written with `op({...})` and shapes with `shape({...})` (`ops/util.ts`): they infer each one's values from its `params`, so `python`, `glsl`, `map` and the rest see `v.axis` as `'x' | 'y' | 'z'` and a typo as an error. `ValuesFor<'cut'>` names them elsewhere (`GUIDES` uses it). Look up a table by a key from outside with `entry()`, not `table[key]`.

- `ops/` defines the operations (one file per group in `ops/operations/`) and shapes (`ops/shapes.ts`), the pipe they form (`ops/pipe.ts`) and its Python (`ops/python.ts`); import it as `./ops`. `shader/` turns a list of them into GLSL (`index.ts` builds the field, `glsl.ts` the shared parts, `programs.ts` the programs), `renderer.ts` draws and samples on the GPU with `gl.ts` (compiling, textures) and `measure.ts` (true distances), `export.ts` and `mesher/` make the STL in a worker, `share.ts` keeps the shape in the URL.
- A shape is a `Pipe`: a source and its operations, some of which hold another `Pipe`. `Program.svelte` prints the frame, `Steps.svelte` draws one pipe and calls itself for nested ones.
- The shader is recompiled only when its text changes: operations added, removed, reordered or switched, not slider moves. Parameter values go through the `u` uniform array, 8 numbers per operation or source. Curves (`path` in an operation, built by `path.ts`) go through a small texture.
- `npm run build` writes `web/viewer.html` with the data embedded, so it opens without a server. `npm run dev` fetches `public/benchy.bin` instead.
- Values from the URL end up in printed Python. `decode()` in `share.ts` must keep clamping numbers and checking choices against `OPS`.

- A file refused as an open surface can be opened again with a skin (`wrap` in `open.ts`): one worker wraps and hands the result to the others as a closed STL. The skin goes into the printed `load()`, so the code makes the same solid.
- `open.ts` turns a person's STL into the same brick data in a few workers, each running the C++ core (`solid.ts`, `core.wasm`). The file never leaves the device and is not part of the URL.
- Lengths in `OPS` are written for the boat. `params(id, unit)` and `resize(ops, unit)` scale them to the open model, so use those and not `OPS[id].params` for anything a person sees.
- Shapes have no position of their own in the app. What places one are the last `rotate` and `translate` lines of its pipe, before anything is joined to it: `stance()` reads them, `settle()` writes them. Links from before that still carry x, y and z in the shape, and `decode()` turns them into a Move.
- The view keeps its middle while a line is open or something is dragged, and catches up once the line closes (`hold()` and `release()` in `Viewport.svelte`), so tuning a step never moves the camera.
- While the line of an operation with `removes` is open (Cut, Mirror half, Subtract, Keep the overlap), `field(plan, op)` also writes `ghost()`, the shape without that operation, and the view shader tints it where it has more than the result. It is a second march, so it is left out of drafts.
- `lib/handles/` holds what the view lets a person drag: `places.ts` (shapes), `guides.ts` (the open operation), `drag.ts` (solving a drag), `carry.ts` (following a point through later operations) and `screen.ts` (arms and rings in pixels). `components/handles/` draws them: `Places.svelte` and `Knobs.svelte` under `Handles.svelte`, both with `Arm.svelte`.
- `guides()` in `handles/guides.ts` gives what the open operation shows (planes, curves, and dots that set its values), from one entry per operation in `GUIDES`, carried through the later operations like the dots of shapes. A dot names the values it sets per axis (`keys`); a drag solves for them on a copy of the pipe through `guides()` itself, so any relation between values and position works. Arms compare pixels per mm travelled, not per unit of the value. `lockTo()` keeps a drag that starts along an arm on that arm. `hot.svelte.ts` holds the values under the pointer, so the view and the panel light each other up.
- `handles/places.ts` finds every pipe and Move operation that can be dragged and follows its centre through the later operations with `map` from `OPS`. A drag solves for the coordinates that put the dot under the pointer, on the screen, so it needs no inverse of the operations. `camera.ts` is the one place that knows where a point lands on the screen.
- The boat's variants share one brick atlas; `Renderer.use()` swaps only the coarse grid and the brick index.
- Away from the surface the model is a coarse grid, read as a cubic spline (`wide()` in `shader/glsl.ts`, weights from `spline()` in `data.ts`). Straight interpolation shows as stairs as soon as a wide seam or an offset puts the surface there. It is compiled in only if an operation `measures()` distances.
- A deformed shape answers with values that are too small. Operations that `measures()` distances need real ones, so `renderer.measure()` lets the GPU find the closest spot on the surface for every point of a grid (`MEASURE` in `shader/programs.ts`, run by `measure.ts`) and `map()` reads that. It happens once per change of the deformed part, coarser while a slider moves. Do not go back to dividing by the slope: it is wrong more than a mm or two from the surface, and slow. The STL download reads the same field.
- Everything a pointer does also works from the keyboard, with a visible focus (issue #3). Only the dot of the open line is a tab stop (`tabindex={i === active ? 0 : -1}` in `Places.svelte`), so Tab goes from the view to it and its rings, then to the panel. Its arrow keys use the same axes as the dots of an operation; a ring is a `role="slider"`. A list that opens away from its button (the Add operation menu) takes the focus and gives it back on Escape. A new key goes into the list in `Keys.svelte` and is checked in `keyboard.e2e.ts`.
- On a phone every number field goes to the top of the sheet when tapped (`focused()` in `App.svelte`). Inside another page the keyboard can shrink the app, so its size is not updated while a field is open (`sized()`).
- `touch-action` does nothing on parts of an SVG: set it on the HTML element around them, and test drags with real touch events.
- Once the view rests, `Viewport.svelte` averages eight pictures, each shifted by part of a pixel, for smooth edges. Anything new stops that after the current picture.
- `Viewport.svelte` picks the resolution from the time the GPU took for the last picture. Keep that in mind before adding cost to `map()`: phones run this too.
- The STL export (`meshed()` in `export.ts`, `mesher/` and its `worker.ts`) samples a coarse grid at 4× the Detail to find the surface, then only the blocks near it at the Detail (the GPU fills each block from its corner: `Renderer.blocks`). Dual contouring with the field's gradient at each crossing (`Renderer.probe`) keeps sharp edges sharp; a cell gets one vertex per piece of surface, so the mesh stays manifold. meshoptimizer then merges triangles within a tenth of the Detail; `merge()` in `mesher/merge.ts` locks vertices where that would pinch two sheets and falls back to the unmerged mesh. A fine grid over the whole box does not fit in memory below 0.1 mm, which is why there is no finer option.
- `ExportButton.svelte` is the export button with its target on the arrow (a `bare` `Select`). While it runs, pressing it aborts one `AbortController`, which `meshed()` checks between GPU batches and while the worker has the mesh, and the upload's `fetch` gets too. The target (`slicers.ts`) is a download (STL or 3MF, `threemf.ts` in the mesher writes the same package as Python's `threemf_bytes()`) or a slicer. A slicer gets a link like `orcaslicer://open?file=<https URL>`, so the 3MF is uploaded first and the note shows the link to click: a jump made for the person would come too late after meshing to count as their click, and a browser without the slicer would leave the page. Slicers are offered only where `uploads()` says the page is served by the worker. Only take slicers that fetch from any https host; the comment in `slicers.ts` says where each one's source shows it.
- After an export, the note gives size, volume, weight in PLA (1.24 g/cm³) and centre of mass, measured on the exported mesh by `stl()` in `mesher/stl.ts`. They should match `SDF.mass()`; the e2e test compares them for the boat.

## Worker and R2

`worker/index.ts` is the Cloudflare Worker in front of the app. `wrangler.jsonc` sends only `/api/*` and `/f/*` to it; everything else is the static `dist/`. `POST /api/files` keeps a 3MF in the R2 bucket `benchy-sdf-files` under 128 random bits and answers its URL; `GET /f/<key>/<name>.3mf` serves it for an hour (`KEEP_MINUTES` in `slicers.ts`, which the page also shows). Nothing in the worker deletes files: the bucket's lifecycle rule does, after about a day, and the page says so.

An upload must come from the page itself (`Sec-Fetch-Site`, or `Origin`), say `Content-Type: model/3mf` and its `Content-Length`, be at most 64 MB (`MAX_BYTES`, shared with the page, which offers a larger mesh as a download), and start like the files `threemf.ts` writes (first entry `[Content_Types].xml`). The rate limit allows 10 uploads a minute per address, counting an IPv6 /64 as one, and the bucket holds at most 1 GB (`MAX_STORED`, 503 past it). All of that is checked before any R2 operation. The body is never held in memory: the worker reads its first bytes and streams the rest to R2 through `FixedLengthStream`, so it stays within a worker's 128 MB whatever the size. `Env` types only what it uses, so the tests run it in Node against a bucket kept in a `Map`.

Both buckets are in the EU **jurisdiction**, not only located there by a hint: `wrangler.jsonc` says `"jurisdiction": "eu"` for each, and the worker cannot find them without it. Previews (other branches) inherit no bindings, so `wrangler.jsonc` repeats them under `previews`, with their own bucket `benchy-sdf-files-preview` and rate-limit namespace. A binding missing there makes the worker throw (Cloudflare error 1101). Both buckets and their cleanup are made once, by hand, and any new bucket must be made the same way:

```sh
for b in benchy-sdf-files benchy-sdf-files-preview; do
  npx wrangler r2 bucket create $b --jurisdiction eu
  npx wrangler r2 bucket lifecycle add $b expire-day --expire-days 1 --jurisdiction eu   # a day is the shortest R2 allows
done
```

`npm run build && npx wrangler dev` serves the app with the worker on localhost:8787 and a local bucket; `npx wrangler deploy --dry-run` checks the config and the bindings.

## Tests

- `npm test` covers logic and needs no browser.
- `npm run test:e2e` runs the app in a browser, one file per feature (`parity`, `editing`, `handles`, `guides`, `touch`, `files`, `keyboard`; shared setup in `tests/e2e.ts`). `parity.e2e.ts` compares the shader with Python. It needs a GPU. It uses an installed Chrome or Brave; set `BROWSER_PATH` for another Chromium.

## Design

Colours, fonts and spacing come from `src/tokens.css` (Hallmark theme "Vantage"). Printed code goes through `Code.svelte`: values get one pale tint, brackets step back, and the open line is all lime. Lime is only for the primary action, the operation being edited and its handles and what the tool found (the surface line of a slice, export results). Frames show only their corners (`.ticks`). The mono face is only for code; numbers are tabular Geologica.

On an upright screen (`phone` in `App.svelte`) the preview fills the screen and the operations are a sheet with three stops. `covered` tells the renderer how much of the bottom is hidden, so the boat stays centred in the rest. The slice control stops at the same height and the sheet slides over it.

Icons are Lucide, copied into `Icon.svelte` from Iconify; take new ones from the same set. Only actions everyone knows by sight go without text (undo, redo, up, down, show, remove), and those need an `aria-label`. Everything else is an icon with its word, or just the word.

Use `Select.svelte` for dropdowns, not `<select>`. A dropdown shows state, never just triggers an action: the example box names the example that the operations currently equal, or "Custom".
