"""Loads the C++ core that tools/hatch_build.py compiles when the package is installed."""

from __future__ import annotations

import ctypes
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import numpy as np

_PATH = Path(__file__).with_name("_core.so")
if not _PATH.exists():
    raise ImportError("The native core is missing. Reinstall with `uv sync --reinstall-package benchysdf`.")

core = ctypes.CDLL(str(_PATH))
core.mesh_new.restype = core.stl_read.restype = ctypes.c_void_p
core.stl_error.restype = ctypes.c_char_p
for _name in ("stl_free", "stl_info", "stl_copy", "mesh_free", "mesh_query", "mesh_brute", "brick_sample"):
    getattr(core, _name).restype = None

i64 = ctypes.c_int64


def ptr(a: np.ndarray) -> ctypes.c_void_p:
    """The address of an array's data, to pass to the core."""
    return a.ctypes.data_as(ctypes.c_void_p)
