# Python package and C++ core

- `sdf.py` holds the field classes, `shapes.py` the primitives, `export.py` the STL and 3MF writers, `_mesh.py` mesh helpers, `_core.cpp` the exact distance and the baked sampler.
- `hatch_build.py` compiles `_core.cpp` at install time. `uv run` recompiles it after an edit; nothing compiles at import.

- `_stl.h` reads and repairs STL files for `load()`. The app runs the same C++ as WebAssembly (`web/src/lib/core.wasm`): run `make wasm` after editing `_core.cpp` or `_stl.h`. A web test fails if you forget.

## What "exact" means here

- `MeshSDF` is exact everywhere. Anything that can be expressed as moving the surface goes through `deform()` and returns a `MeshSDF`. Never warp query coordinates instead: that breaks the distances.
- `Field` has the right zero surface and must satisfy |gradient| <= 1. `_sparse_grid()` skips blocks based on that, so a field that breaks it loses pieces of the mesh. Its `bounds` must contain the solid.
- If a field divides its values to stay under that limit, pass `shrunk=True`. Offsets then re-measure it first, because its values are no longer mm.

## Inside or outside

- `robust=False` takes the sign from surface normals: 4 times faster, valid only if the mesh never crosses itself. It is used for the original boat and its affine copies.
- `robust=True` (default) uses the winding number. Re-meshed and deformed surfaces need it.

## Tests

- New `Field` operations go in `FIELDS` in `tests/test_sdf.py`, new deformations in `test_deformed_is_still_exact`. Both lists check against brute force.
- After changing `_stl.h`, also run `uv run python tools/thingi10k.py 100`. It downloads real, often broken files one at a time and checks `load()` on them. Not part of `make test`, because it needs the network.
