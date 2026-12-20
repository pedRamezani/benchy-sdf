"""The models to start from: the boat, and any closed STL."""

from __future__ import annotations

import ctypes
import os
import warnings
from pathlib import Path

import numpy as np

from benchysdf._native import core, i64, ptr
from benchysdf.sdf import BakedSDF, MeshSDF

_DATA = Path(__file__).resolve().parent / "data"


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


def load(path: str | os.PathLike[str], *, on_bed: bool = True, wrap: float = 0.0) -> MeshSDF:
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
    solid = ctypes.c_void_p(core.stl_read(ptr(data), i64(len(data)), ctypes.c_int32(on_bed), ctypes.c_double(wrap)))
    try:
        if error := core.stl_error(solid).decode():
            hint = "; load(..., wrap=0.2) closes it with a thin skin" if "open surface" in error and not wrap else ""
            raise ValueError(f"{os.fspath(path)}: {error}{hint}")
        info = np.empty(12)
        core.stl_info(solid, ptr(info))
        V, F = np.empty((int(info[0]), 3)), np.empty((int(info[1]), 3), np.int32)
        core.stl_copy(solid, ptr(V), ptr(F))
    finally:
        core.stl_free(solid)
    holes, flipped = int(info[2]), int(info[3])
    if (holes or flipped) and not wrap:
        warnings.warn(f"repaired the mesh: {holes} holes closed, {flipped} triangles turned", stacklevel=2)
    return MeshSDF(V, F)
