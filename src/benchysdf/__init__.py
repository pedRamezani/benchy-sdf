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
    "VARIANTS",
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


VARIANTS = ("original", "no_text", "filled")


def benchy(variant: str = "original") -> MeshSDF:
    """The exact 3DBenchy SDF, from the CAD solid tessellated to 5 microns.

    variant:
        "original": the model as published.
        "no_text": without the "#3DBenchy" plate on the stern, the print under the hull and the
            tiny print in the cabin.
        "filled": no hollow parts. Cabin, cargo box, chimney, rod holder, hawseholes and stern bore
            are solid.
    """
    if variant not in VARIANTS:
        raise ValueError(f"unknown variant {variant!r}; choose from {', '.join(VARIANTS)}")
    name = "benchy_mesh.npz" if variant == "original" else f"benchy_mesh_{variant}.npz"
    with np.load(_DATA / name) as z:
        return MeshSDF(z["V"], z["F"], robust=False)


def benchy_baked(variant: str = "original") -> BakedSDF:
    """The fast approximate 3DBenchy SDF. Variants are baked on the spot, which takes a few seconds."""
    return BakedSDF.load(_DATA / "benchy_baked.npz") if variant == "original" else benchy(variant).bake()
