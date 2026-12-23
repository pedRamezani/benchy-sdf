# Adding or changing an operation

An operation shown in the app exists twice: a method in one of the mixins in `src/benchysdf/ops/` and an entry in `web/src/lib/ops/operations/`, in the file of its group (controls, printed Python, GLSL, bounding box). A shared fixture keeps them equal.

1. Write the Python method and its test ([python.md](python.md)).
2. Add the entry, wrapped in `op({...})`, to the table of its group in `web/src/lib/ops/operations/`; `OPS` joins them in menu order. `op()` types the values each function gets from `params`:
   - `glsl` maps the point back through the operation, calls `f`, then multiplies by the smallest factor by which the map can shorten a distance. `shear()` gives that factor for twists and slopes.
   - `map` says where a point of the shape goes, the opposite direction of `glsl`. The bounding box and the dots in the preview follow from it. Leave it out if the operation moves nothing, and add `box` if a tighter box is known.
   - Set `distorts` if the returned values are no longer mm, and `needsDistance` if the operation reads its input as mm.
   - If the Python default depends on the shape's bounds (`span`, `center`), print it explicitly. The app only estimates bounds, so relying on the default would give a different shape.
   - An operation along a curve returns its points from `path`; the GLSL reads them with `along(row, ...)` or `spot(row, t)`. `path.ts` must match `src/benchysdf/path.py`.
   - If something about it is easier to set by pointing (a plane, a path, a radius), add an entry to `GUIDES` in `web/src/lib/handles/guides.ts`: what to draw, and dots with the values they set. Set `removes` if it throws part of the shape away, so the preview shows that part see-through while it is open.
3. Add `{"name", "ops", "code"}` to `web/tests/fixtures.json`, with `code` being the lines the app should print. Each entry of `ops` is `[id, values]`, plus for an operation that joins a list with the second shape: `[[shape, values], ...its ops]`. To start from a shape, give `source` (`[shape, values]`) and `start` (its printed line). An optional `"model"` picks a variant.
4. Run `make fixtures`, then `make web-test`.

## Shapes and nesting

- In the app a shape is centred on the origin and is placed by operations. `center=` is a convenience of the Python functions only.
- A shape is a function in `shapes.py` and an entry in `SHAPES` in `web/src/lib/ops/shapes.ts`, and needs a fixture like an operation. Its Python needs the formula and its triangles; add it to `SHAPES` in `tests/test_shapes.py`. A shape that only bounds the distance (`implicit`, which Python marks `shrunk`) sets `distorts`, so offsets after it are measured in the app as they are re-measured in Python; it is tested in `tests/test_shapes.py` instead.
- The GLSL shape (`glsl` in `shapes.ts` and `shapes.py`) runs code a person typed. Its subset is checked twice, by `web/src/lib/ops/glsl.ts` and `src/benchysdf/_glsl.py`, which must accept and refuse the same code: `tests/glsl/refused.json` is checked by both test suites, so add a case there when changing either. `head()` writes the code above the shape's function with every top-level name prefixed by slot, and the loop budget, `LIMIT`, is the same in both.
- An operation with `joins` carries a second pipe in `other`. Its `glsl` gets that shape as `g`, its `box` gets that box. `plan()` walks the whole tree once and hands every operation and source a slot for its numbers; the panel, the code, the shader and the uniforms all read the plan.

Changing what an existing operation does needs steps 1 to 4 too: rerun `make fixtures`, or the shader is tested against the old shape.
