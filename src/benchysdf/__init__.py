"""Exact, transformable signed distance field of 3DBenchy. Units: mm, z up, negative inside.

    from benchysdf import benchy
    b = benchy()
    b(points)                                   # exact signed distance, (N, 3) -> (N,)
    b.stretch(z=1.5).twist(1.0).inflate(0.5)    # chain operations
    b.save("out.3mf")

There are two kinds of field, and `.exact` tells you which one you hold:

* MeshSDF (exact=True): true Euclidean distance everywhere. Rigid motions, stretch, twist, bend,
  taper and deform move the surface and rebuild the field, so they stay exact.
* Field (exact=False): the result of offsets, booleans and folds. The zero surface is right, but
  values away from it can underestimate the distance. Call `.redistance()` to get a true SDF.
"""

from __future__ import annotations

from pathlib import Path as _FilePath

import numpy as np

from benchysdf.path import Path
from benchysdf.sdf import SDF, BakedSDF, Field, MeshSDF
from benchysdf.shapes import box, cylinder, sphere, torus

__all__ = [
    "SDF",
    "BakedSDF",
    "Field",
    "MeshSDF",
    "Path",
    "benchy",
    "benchy_baked",
    "box",
    "cylinder",
    "sphere",
    "torus",
]

_DATA = _FilePath(__file__).resolve().parent / "data"


def benchy(*, text: bool = True, filled: bool = False) -> MeshSDF:
    """The exact 3DBenchy SDF, from the CAD solid tessellated to 5 microns.

    Args:
        text: keep the lettering: the "#3DBenchy" plate on the stern, the print under the hull and
            the tiny print in the cabin. Without it those places are smooth.
        filled: no hollow parts. Cabin, cargo box, chimney, rod holder, hawseholes and stern bore
            are solid.
    """
    name = "benchy_mesh" + ("" if text else "_plain") + ("_filled" if filled else "") + ".npz"
    with np.load(_DATA / name) as z:
        return MeshSDF(z["V"], z["F"], robust=False)


def benchy_baked(*, text: bool = True, filled: bool = False) -> BakedSDF:
    """The fast approximate 3DBenchy SDF, with the same options as benchy(). Takes a few seconds to prepare."""
    return benchy(text=text, filled=filled).bake()
