# Guide

Units are mm, z is up, distances are negative inside.

## Install and first steps

```bash
uv sync          # needs a C++ compiler; on macOS: xcode-select --install
```

```python
import numpy as np
from benchysdf import benchy

b = benchy()  # or benchy(text=False), benchy(filled=True), or both
b(points)  # exact signed distance in mm, negative inside
b.gradient(points)
b.closest(points)

b.stretch(z=1.5).twist(1.2).save("twister.3mf")
b.lattice(cell=8, wall=1, skin=1).cut("y", 0).save("gyroid.stl", voxel=0.2)
b.wave("x", "z", amplitude=4, wavelength=35).save("rough_sea.3mf")
b.follow([(-29, 0, 0), (-9, 3, 0), (11, 10, 2), (31, 22, 6)]).save("turning.3mf")  # curve the boat along a path, each point keeping its part
b.sweep([(0, 0, 0), (20, 10, 0), (40, 0, 15)]).save("trail.3mf")  # everything it passes through
b.deform(lambda p: p + [0, 0, 1] * np.sin(p[:, :1] / 5), max_edge=1.0)  # your own
```

| Kind | Operations | Distance afterwards |
|---|---|---|
| Place | translate, rotate, scale, mirror, on_bed, affine, repeat | same as before |
| Deform | stretch, twist, bend, bend_linear, bend_radial, taper, wave, follow, deform | exact |
| Offset | inflate, shell, hollow, lattice, ripple, displace, round_edges, fill_creases | surface right, distance a safe lower bound |
| Combine | union, intersect, subtract (also written `\|`, `&`, `-`; each with `smooth=`), xor, morph, transition, sweep | same |
| Cut and fold | cut, elongate, symmetrize | same |

## Weight and balance

```python
m = benchy().mass()  # density in g/cm³, PLA (1.24) if left out
print(m)             # 15.546 cm³, 19.28 g, centre of mass at (1.38, -0.00, 13.52) mm
m.inertia            # 3 x 3 about the centre of mass, g mm²; also m.principal and m.axes
```

This is the solid filled throughout; a print with infill weighs less. Meshes and shapes give exact numbers, combined shapes are meshed at `voxel` first (about 0.1% low at 0.25 mm on curved parts).

## Shapes to combine

`box`, `frame` (the edges of a box), `sphere`, `sector` (a cone with a round top, cut from a ball), `cylinder`, `capsule`, `cone`, `round_cone` (two balls and the cone between them), `prism`, `pyramid`, `tetrahedron`, `octahedron`, `dodecahedron`, `icosahedron`, `torus` and `link` (a chain link) are exact and take every operation the boat does. `box` and `cylinder` take `rounding=` for round edges, and `torus(angle=)` keeps an arc of the ring with round ends. Start from one, or put it, with its own operations, inside another shape:

```python
from benchysdf import benchy, box, cylinder, prism

benchy().subtract(cylinder(6, 60, center=(1, 0, 24)).bend(50), smooth=2).save("hole.3mf")
box((72, 24, 58), rounding=3, center=(1, 12, 24)).subtract(benchy().inflate(0.2)).save("imprint.3mf")
nut = prism(6, 5.5 / 2, 2.4)  # an M3 nut: 5.5 mm across the flats
benchy() - nut.translate(z=1.2)
```

Sizes are in mm and come first, then `axis` and `center`. Twisting, stretching or saving a shape keeps its edges sharp. Once shapes are combined, the result is meshed at `voxel` when it is saved or deformed.

In the viewer these are **Add a shape**, **Subtract a shape** and **Keep the overlap**. The second shape can be any of these, or the boat or your STL again. One STL can be open at a time.

## Models

| Option | What it does |
|---|---|
| `text=False` | Removes the "#3DBenchy" plate on the stern, the print under the hull and the tiny print in the cabin |
| `filled=True` | Makes it solid: cabin, cargo box, chimney, rod holder, hawseholes and stern bore are filled |

They combine, and `benchy_baked()` takes the same options. Both are edits of the CAD solid, so the result is as exact as the original.

## Your own STL

```python
from benchysdf import load

load("part.stl").twist(1.5).save("twisted.3mf")
```

In the viewer, press **Open STL** or drop a file on the page. It is measured on your device and not uploaded; only **Open in** a slicer uploads the mesh made from it. Both read the file with the same code: small holes are closed, triangles and whole parts that face the wrong way are turned, and an open surface is refused. Numbers count as mm.

Parts may overlap, but then distances inside are to the nearest wall, also a hidden one. `.inflate(0).redistance()` fuses them.

A file whose holes are too large to close, or that is only a surface, can still be used if you allow its walls to get a little thicker:

```python
load("terrain.stl", wrap=0.2)  # a 0.2 mm skin around every triangle, of which the outside is kept
```

Walls get 0.2 mm thicker on each side, gaps narrower than 0.4 mm close, and detail of that size rounds off. An open surface becomes a plate or a shell 0.4 mm thick. A smaller skin takes longer: about 5 seconds for 0.2 mm on a Benchy-sized part, 30 for 0.1 mm. In the viewer, a file that is refused as an open surface offers **Close it with a thin skin**, which picks a skin from the size of the part and prints it in the code.

## How it works

Warping the input of an SDF gives wrong distances, so deformations here move the surface and rebuild the field.
After any of the others, `.redistance(voxel)` gives a true SDF again; sharp edges are rounded at about the voxel size.

Order matters: `.inflate(1).stretch(x=2)` stretches the added skin, `.stretch(x=2).inflate(1)` adds an even one.

## Printing

`save()` writes `.3mf` or `.stl`, closed, in mm, centred on the bed. Prefer 3MF: it records the unit, so a slicer cannot guess the scale wrong. `voxel` sets the detail for shapes that have to be meshed; keep it below half of your thinnest wall. `hollow()` leaves a sealed cavity, so cut a drain hole for resin.

## Speed

`benchy()` is exact. `benchy_baked()`, or `.bake()` on any field, is about 200 times faster and approximate: on average 0.001 mm off at the surface and 0.02 mm nearby. `uv run python tools/bench.py` measures your machine.

## In the app

Open [benchysdf.fyi](https://benchysdf.fyi/). Build a shape from a list of operations, look inside it, download an STL or 3MF, or copy the Python that makes the same shape. Shapes have a dot in the preview: drag it, or one of the x, y and z arms it then shows, and tap it again for rings that turn the shape. Angles snap to 15°, or to 1° with the pointer further out.

The arrow on the button in the top right chooses what it makes: a 3MF (the default, about a quarter of the size of the same STL and with its unit recorded), an STL, or the shape opened in OrcaSlicer, Cura or Creality Print. A slicer cannot read a file from the page, so for those the app uploads the mesh as a 3MF behind a random link that works for 1 hour, and then shows **Open in** with that link, and the same file as a download in case the slicer does not open or the upload is refused. The link is meant only for you, to open in a slicer on the device you pressed the button on. The file is stored in the EU and deleted after about a day. A mesh over 64 MB is not uploaded; download it instead. While it works, the button shows how far it is in a ring; press it to cancel. Nothing else is uploaded. Bambu Studio and PrusaSlicer are not offered: they only open links from their own lists of sites.

While an operation is open, the preview shows what it works with, and the view keeps still until you close it:

- **Planes** for Cut, Mirror half and Elongate, with a dot that moves each one.
- **Paths** for Sweep and Follow a path, with a dot on each point.
- **Rings and lines** for Dish and Twist, the arc of a Bend and the crests of a Wave.
- **What is thrown away**, see-through, for Cut, Mirror half, Subtract and Keep the overlap.

The point under the pointer shows an arm for each value it sets. Pointing at a dot or an arm lights up its control in the panel, and pointing at a control lights up its arm. Dragging a dot follows the pointer; a drag that starts along an arm changes that value alone, and Shift always does. A focused dot also takes the arrow keys: left and right for its first value, up and down for its last, one step of the control at a time, or ten with Shift.

Everything works from the keyboard too, and **Keys** in the lower right corner of the preview (in the sheet on a phone), or `?`, lists the keys. Tab goes from the view to the dots of the open line, then to the panel. The dot of a shape moves with the arrow keys like the others: left and right along x, up and down along z, Page Up and Page Down along y. Enter on it shows its rings, and a focused ring turns the shape by 1° per press, or to the next 15° with Shift. Undo is Ctrl+Z (⌘Z on a Mac), redo Ctrl+Shift+Z or Ctrl+Y. Lists open with Enter or the arrow keys, and Escape closes them. On a phone, the arrow keys on the handle of the sheet move it between its stops.
