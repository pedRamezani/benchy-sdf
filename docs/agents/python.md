# Python package and C++ core

- `sdf.py` holds the field classes, `shapes.py` the shapes with a formula, `export.py` the STL and 3MF writers, `_mesh.py` mesh helpers, `_core.cpp` the exact distance and the baked sampler.
- `hatch_build.py` compiles `_core.cpp` at install time. `uv run` recompiles it after an edit; nothing compiles at import.

- `mass()` integrates over the closed surface (`moments()` in `_mesh.py`), so it is exact wherever `mesh()` is.

- `_stl.h` reads and repairs STL files for `load()`. `load(wrap=)` instead closes anything with `wrap()` in `_core.cpp`, which needs the distance search and so cannot live in `_stl.h`. The app runs the same C++ as WebAssembly (`web/src/lib/core.wasm`): run `make wasm` after editing `_core.cpp` or `_stl.h`. A web test fails if you forget.

## What "exact" means here

- `MeshSDF` is exact everywhere. Anything that can be expressed as moving the surface goes through `deform()` and returns a `MeshSDF`. Never warp query coordinates instead: that breaks the distances.
- `Field` has the right zero surface and must satisfy |gradient| <= 1. `_sparse_grid()` skips blocks based on that, so a field that breaks it loses pieces of the mesh. Its `bounds` must contain the solid.
- If a field divides its values to stay under that limit, pass `shrunk=True`. Offsets then re-measure it first, because its values are no longer mm.

- A `Primitive` (`shapes.py`) is an exact `Field` that also knows its own triangles, so `to_mesh()` and `save()` keep edges sharp. Moving, turning, mirroring or scaling any field evenly keeps its formula (`_moved()`); everything else goes through `to_mesh()`.
- `smooth=` compares distances, so `_pair()` re-measures shrunk fields first.

## Inside or outside

- `robust=False` takes the sign from surface normals: 4 times faster, valid only if the mesh never crosses itself. It is used for the original boat and its affine copies.
- `robust=True` (default) uses the winding number. Re-meshed and deformed surfaces need it.

## Tests

- New `Field` operations go in `FIELDS` in `tests/test_sdf.py`, new deformations in `test_deformed_is_still_exact`. Both lists check against brute force.
- After changing `_stl.h`, also run `uv run python tools/thingi10k.py 100`. It downloads real, often broken files one at a time and checks `load()` on them. Not part of `make test`, because it needs the network. Add `--wrap` to also load the refused ones with a skin and check that against their raw triangles; open files are rare there (1 in about 400).
