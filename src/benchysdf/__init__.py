"""Exact, transformable signed distance field of 3DBenchy. Units: mm, z up, negative inside.

    from benchysdf import benchy
    b = benchy()
    b(points)                                   # exact signed distance, (N, 3) -> (N,)
    b.stretch(z=1.5).twist(1.0).inflate(0.5)    # chain operations
    b.save("out.3mf")

`load("part.stl")` gives the same for any other closed model, and `box`, `sphere`, `cylinder`, `capsule`,
`cone`, `prism` and `torus` are shapes to start from or to put inside `union`, `subtract` and `intersect`.

There are two kinds of field, and `.exact` tells you which one you hold:

* MeshSDF (exact=True): true Euclidean distance everywhere. Rigid motions, stretch, twist, bend,
  taper and deform move the surface and rebuild the field, so they stay exact. The shapes are exact too.
* Field (exact=False): the result of offsets, booleans and folds. The zero surface is right, but
  values away from it can underestimate the distance. Call `.redistance()` to get a true SDF.
"""

from __future__ import annotations

import ctypes as _C
import os as _os
import warnings as _warnings
from pathlib import Path as _FilePath

import numpy as np

from benchysdf._native import core as _core
from benchysdf._native import i64 as _i64
from benchysdf._native import ptr as _ptr
from benchysdf.path import Path
from benchysdf.sdf import SDF, BakedSDF, Field, Mass, MeshSDF
from benchysdf.shapes import box, capsule, cone, cylinder, prism, sphere, torus

__all__ = [
    "SDF",
    "BakedSDF",
    "Field",
    "Mass",
    "MeshSDF",
    "Path",
    "benchy",
    "benchy_baked",
    "box",
    "capsule",
    "cone",
    "cylinder",
    "load",
    "prism",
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


def load(path: str | _os.PathLike[str], *, on_bed: bool = True, wrap: float = 0.0) -> MeshSDF:
    """The exact SDF of any closed STL, binary or ASCII, with its numbers read as mm.

    Small holes are closed, and triangles or whole parts facing the wrong way are turned, with a
    warning. A file that is an open surface raises ValueError, unless `wrap` is given. Parts may overlap: the sign and the
    distances outside are right, but distances inside are to the nearest wall, also a hidden one.
    `.inflate(0).redistance()` measures the fused outer surface instead.

    Args:
        path: the .stl file.
        on_bed: centre the part on the z axis with its lowest point at z = 0, which is where the
            operations expect it. False keeps the coordinates of the file.
        wrap: closes any file, also an open, torn or self-crossing one, with a skin this many mm thick
            around its triangles, keeping only the outside of it. Walls get that much thicker on each side
            and gaps narrower than twice that close. Holes too large to close stay open, so an open
            surface becomes a plate or a shell twice that thick. Detail of about this size rounds off,
            and more detail takes longer: 0.1 to 0.2 mm suits a part of 10 cm.
    """
    data = np.fromfile(path, np.uint8)
    solid = _C.c_void_p(_core.stl_read(_ptr(data), _i64(len(data)), _C.c_int32(on_bed), _C.c_double(wrap)))
    try:
        if error := _core.stl_error(solid).decode():
            hint = "; load(..., wrap=0.2) closes it with a thin skin" if "open surface" in error and not wrap else ""
            raise ValueError(f"{_os.fspath(path)}: {error}{hint}")
        info = np.empty(12)
        _core.stl_info(solid, _ptr(info))
        V, F = np.empty((int(info[0]), 3)), np.empty((int(info[1]), 3), np.int32)
        _core.stl_copy(solid, _ptr(V), _ptr(F))
    finally:
        _core.stl_free(solid)
    holes, flipped = int(info[2]), int(info[3])
    if (holes or flipped) and not wrap:
        _warnings.warn(f"repaired the mesh: {holes} holes closed, {flipped} triangles turned", stacklevel=2)
    return MeshSDF(V, F)
