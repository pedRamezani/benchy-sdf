# Adding or changing an operation

An operation shown in the app exists twice: a method in `src/benchysdf/sdf.py` and an entry in `web/src/lib/ops.ts` (controls, printed Python, GLSL, bounding box). A shared fixture keeps them equal.

1. Write the Python method and its test ([python.md](python.md)).
2. Add the entry to `OPS` in `ops.ts`:
   - `glsl` maps the point back through the operation, calls `f`, then multiplies by the smallest factor by which the map can shorten a distance. `shear()` gives that factor for twists and slopes.
   - Set `distorts` if the returned values are no longer mm, and `needsDistance` if the operation reads its input as mm.
   - If the Python default depends on the shape's bounds (`span`, `center`), print it explicitly. The app only estimates bounds, so relying on the default would give a different shape.
   - An operation along a curve returns its points from `path`; the GLSL reads them with `along(row, ...)` or `spot(row, t)`. `path.ts` must match `src/benchysdf/path.py`.
3. Add `{"name", "ops", "code"}` to `web/tests/fixtures.json`, with `code` being the lines the app should print. An optional `"model"` picks a variant.
4. Run `make fixtures`, then `make web-test`.

Changing what an existing operation does needs steps 1 to 4 too: rerun `make fixtures`, or the shader is tested against the old shape.
