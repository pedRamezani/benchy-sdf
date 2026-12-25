# Python package and C++ core

- `sdf.py` holds the field classes and gets the operations from one mixin per kind in `ops/` (`offsets`, `booleans`, `folds`, `motion`, `warps`, `convert`); a new operation goes in the mixin it belongs to. `loading.py` has `benchy()` and `load()`, `mass.py` what `mass()` returns, `_util.py` shared helpers, `shapes.py` the shapes with a formula, `export.py` the STL and 3MF writers, `_mesh.py` mesh helpers, `_core.cpp` the C API of the C++ core, whose parts are in `core/`: `geometry.h`, `mesh.h` (the exact distance), `stl.h` (reading and repairing STL), `wrap.h` (the skin of `load(wrap=)`) and `parallel.h`.
- `tools/hatch_build.py` compiles `_core.cpp` at install time. `uv run` recompiles it after an edit; nothing compiles at import.

- `mass()` integrates over the closed surface (`moments()` in `_mesh.py`), so it is exact wherever `mesh()` is.

- `core/stl.h` reads and repairs STL files for `load()`. `load(wrap=)` instead closes anything with `wrap()` in `core/wrap.h`, which needs the distance search. The app runs the same C++ as WebAssembly (`web/src/lib/core.wasm`): run `make wasm` after editing `_core.cpp` or anything in `core/`. A web test fails if you forget. `core.sha256` hashes the source bytes, so run it after the pre-commit fixers have touched the files, not before.

## What "exact" means here

- `MeshSDF` is exact everywhere. Anything that can be expressed as moving the surface goes through `deform()` and returns a `MeshSDF`. Never warp query coordinates instead: that breaks the distances.
- `Field` has the right zero surface and must satisfy |gradient| <= 1. `_sparse_grid()` skips blocks based on that, so a field that breaks it loses pieces of the mesh. Its `bounds` must contain the solid.
- If a field divides its values to stay under that limit, pass `shrunk=True`. Offsets then re-measure it first, because its values are no longer mm.

- A `Primitive` (`shapes.py`) is an exact `Field` that also knows its own triangles, so `to_mesh()` and `save()` keep edges sharp. Moving, turning, mirroring or scaling any field evenly keeps its formula (`_moved()`); everything else goes through `to_mesh()`.
- `smooth=` compares distances, so `_pair()` re-measures shrunk fields first.

## Inside or outside

- `robust=False` takes the sign from surface normals: about twice as fast, valid only if the mesh never crosses itself. It is used for the original boat and its affine copies. The boat's CAD faces overlap by microns in two spots on the hull sides, so building such a mesh finds every triangle in an overlap (the point just in front of it is not outside) and those beside it, and points nearest to them use the winding number (`overlaps()` in `core/mesh.h`). That costs a quarter of a second when `benchy()` loads, nothing per query.
- `robust=True` (default) uses the winding number. Re-meshed and deformed surfaces need it.

## Style

- Ruff runs with most rule families on (`pyproject.toml` says which are left out and why), Google-style docstrings, and `ty` checks types; tests and tools are annotated too. Flags are keyword-only (`deform(fn, robust=True)`, `save(path, voxel, on_bed=True)`), so a call always names what a `True` turns on. Silence a rule only on the line, with `# noqa: CODE` and a reason when it is not obvious.

## Tests

- CI type-checks on Python 3.10 to 3.14, and the lock gives older versions an older NumPy whose stubs type some things differently (a structured `np.dtype` comes out as float64). Locally `make check` sees only one version; check another with `UV_PROJECT_ENVIRONMENT=<tmp dir> uv run --python 3.10 ty check --python <tmp dir> src tests`.
- New `Field` operations go in `FIELDS` in `tests/test_fields.py`, new deformations in `test_deformed_is_still_exact` in `tests/test_exact.py`. Both lists check against brute force.
- After changing `core/stl.h`, also run `uv run python tools/thingi10k.py 100`. It downloads real, often broken files one at a time and checks `load()` on them. Not part of `make test`, because it needs the network. Add `--wrap` to also load the refused ones with a skin and check that against their raw triangles; open files are rare there (1 in about 400).
