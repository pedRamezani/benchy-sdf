"""Loads the C++ core that tools/hatch_build.py compiles when the package is installed."""

from __future__ import annotations

import ctypes as C
from pathlib import Path

import numpy as np

_PATH = Path(__file__).with_name("_core.so")
if not _PATH.exists():
    raise ImportError("The native core is missing. Reinstall with `uv sync --reinstall-package benchysdf`.")

core = C.CDLL(str(_PATH))
core.mesh_new.restype = core.stl_read.restype = C.c_void_p
core.stl_error.restype = C.c_char_p
for _name in ("stl_free", "stl_info", "stl_copy", "mesh_free", "mesh_query", "mesh_brute", "brick_sample"):
    getattr(core, _name).restype = None

i64 = C.c_int64


def ptr(a: np.ndarray) -> C.c_void_p:
    return a.ctypes.data_as(C.c_void_p)
