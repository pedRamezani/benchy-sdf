# Data files

| File | Made from | Used by |
|---|---|---|
| `src/benchysdf/data/benchy_mesh*.npz`, one per combination of options | `models/3dbenchycad.step` | `benchy(text=, filled=)` |
| `web/public/benchy.bin` | the meshes | the app |

- `make data` rebuilds `benchy.bin` from the meshes. Run `make web-build` afterwards.
- `uv run --group cad python tools/build_data.py models/3dbenchycad.step` rebuilds everything from the CAD file. Use the STEP, not `models/3dbenchy.stl`: the STL is not a clean manifold and is 25 microns off in one spot.
- Variants are made in `tools/variants.py` by removing and adding CAD faces. To add an option: `make()` there, the keyword in `benchy()`, `VARIANTS` in `build_data.py`, and `MODELS` in `web/src/lib/ops/models.ts`.
- `benchy.bin` is written by `write_web()` in `build_data.py` and packed by `pack.py`: each sample is predicted from its neighbours and only the error is stored. `unpack()` in `web/src/lib/data.ts` must do exactly the same integer arithmetic. Variants only add the bricks that differ from the original.
- `cadquery-ocp` is pinned because the tessellation depends on its version. NumPy is not: the files are plain arrays that every version reads, and a test guards that.
