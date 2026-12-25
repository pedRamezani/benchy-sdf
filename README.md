# BenchySDF

[![CI](https://github.com/pedRamezani/benchy-sdf/actions/workflows/main.yml/badge.svg?branch=main)](https://github.com/pedRamezani/benchy-sdf/actions/workflows/main.yml)
[![Docs](https://github.com/pedRamezani/benchy-sdf/actions/workflows/docs.yml/badge.svg?branch=main)](https://docs.benchysdf.fyi/)
[![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue)](https://github.com/pedRamezani/benchy-sdf/blob/main/pyproject.toml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/pedRamezani/benchy-sdf/blob/main/LICENSE)
[![Open the app](https://img.shields.io/badge/app-open-d4f25a)](https://benchysdf.fyi/)

An exact signed distance field of 3DBenchy, built from the CAD solid. You can deform it, combine it with other shapes and print it. It comes as a Python package and as an app in the browser.

[![The app with the Twister example: a stretched and twisted Benchy next to the Python that makes it](https://raw.githubusercontent.com/pedRamezani/benchy-sdf/main/docs/assets/app.jpg)](https://benchysdf.fyi/)

| Gyroid cutaway | Ship in a ring | Twisted vase |
|:-:|:-:|:-:|
| ![A Benchy cut in half with gyroid infill inside](https://raw.githubusercontent.com/pedRamezani/benchy-sdf/main/docs/assets/gyroid.jpg) | ![A Benchy joined smoothly to a torus](https://raw.githubusercontent.com/pedRamezani/benchy-sdf/main/docs/assets/ring.jpg) | ![A twisted hexagonal vase](https://raw.githubusercontent.com/pedRamezani/benchy-sdf/main/docs/assets/vase.jpg) |

## Try it

**In the browser:** [open the app](https://benchysdf.fyi/). Stack operations, drag their planes and paths in the preview, look inside the shape, download an STL or 3MF or open it in OrcaSlicer, Cura or Creality Print, and copy the Python that makes the same shape. Nothing is uploaded unless you open the shape in a slicer.

**In Python** (clone the repo; needs a C++ compiler):

```bash
uv sync
```

```python
from benchysdf import benchy, cylinder

b = benchy()
b([[0, 0, 10]])  # exact signed distance in mm, negative inside

b.stretch(z=1.5).twist(1.2).save("twister.3mf")
b.lattice(cell=8, wall=1, skin=1).cut("y", 0).save("gyroid.stl", voxel=0.2)
(b - cylinder(6, 60, center=(1, 0, 24)).bend(50)).save("hole.3mf")
print(b.mass())  # 15.546 cm³, 19.28 g, centre of mass at (1.38, -0.00, 13.52) mm
```

## What you get

- **Exact distances**, also after stretching, twisting, bending and following a path
- **Shapes to combine:** box, box frame, sphere, sector, cylinder, capsule, cone, round cone, prism, pyramid, the four regular solids beyond the cube, torus (or an arc of one) and chain link, any equation, or your own GLSL distance function, with smooth unions and cuts
- **Infill and shells:** gyroid and seven other triply periodic sheets, rod lattices with rounded nodes, hollowing, offsets and rounded edges
- **Your own STL**, with small holes closed, or wrapped in a thin skin if it is open
- **Weight and balance:** volume, mass, centre of mass and inertia
- **Print-ready files:** closed 3MF or STL in mm

## Learn more

- [Guide](https://docs.benchysdf.fyi/guide/): every operation, models, STL files, printing, speed
- [Reference](https://docs.benchysdf.fyi/reference/): the Python API
- [AGENTS.md](https://github.com/pedRamezani/benchy-sdf/blob/main/AGENTS.md): contributing, or working with a coding agent

## Credits and license

3DBenchy by Daniel Norée, CC0. The model comes from the [3D Benchy CAD/STEP file](https://www.printables.com/model/1263390-3d-benchy-cadstep-file/files) on Printables. Operations follow [fogleman/sdf](https://github.com/fogleman/sdf) and [Inigo Quilez](https://iquilezles.org/articles/distfunctions/). The inside test follows Barill et al., *Fast Winding Numbers for Soups and Clouds* (2018).

The code is MIT, see [LICENSE](https://github.com/pedRamezani/benchy-sdf/blob/main/LICENSE). The app bundles Geologica and Atkinson Hyperlegible Mono (SIL OFL 1.1) and icons from [Lucide](https://lucide.dev) (ISC).
