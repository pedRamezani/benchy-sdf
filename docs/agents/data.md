# Data files

| File | Made from | Used by |
|---|---|---|
| `src/benchysdf/data/benchy_mesh.npz`, `benchy_mesh_no_text.npz`, `benchy_mesh_filled.npz` | `3dbenchycad.step` | `benchy(variant)` |
| `src/benchysdf/data/benchy_baked.npz` | the mesh | `benchy_baked()` |
| `web/public/benchy.bin` | the meshes and the baked field | the app |

- `make data` rebuilds the last two from the meshes. Run `make web-build` afterwards.
- `uv run --group cad python tools/build_data.py 3dbenchycad.step` rebuilds everything from the CAD file. Use the STEP, not `3dbenchy.stl`: the STL is not a clean manifold and is 25 microns off in one spot.
- Variants are made in `tools/variants.py` by removing and adding CAD faces. To add one: a function there, its name in `VARIANTS` (`src/benchysdf/__init__.py`) and `makers` (`build_data.py`), and a label in `MODELS` (`web/src/lib/ops.ts`).
- In `benchy.bin`, variants only add the bricks that differ from the original.
- `cadquery-ocp` is pinned because the tessellation depends on its version. NumPy is not: the files are plain arrays that every version reads, and a test guards that.
