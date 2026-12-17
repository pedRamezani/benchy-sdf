"""The field classes. SDF gets its operations from the mixins in benchysdf.ops; see the package docstring for which
operations stay exact.

The mixins build fields of the classes here, which subclass SDF in turn. That is a cycle, and it works because only
this module imports the mixins: they find it partly loaded and look up its classes when an operation runs.
"""

from __future__ import annotations

import ctypes as C
from pathlib import Path

import numpy as np

from benchysdf import _mesh
from benchysdf._native import core, i64, ptr
from benchysdf._util import points
from benchysdf.ops.booleans import Booleans
from benchysdf.ops.convert import Convert
from benchysdf.ops.folds import Folds
from benchysdf.ops.motion import Motion
from benchysdf.ops.offsets import Offsets
from benchysdf.ops.warps import Warps


class SDF(Offsets, Booleans, Folds, Motion, Warps, Convert):
    """Base field: call it with (..., 3) points. `bounds` is a (2, 3) box containing the solid."""

    exact = False
    # True when values were shrunk to stay a safe bound, so they no longer read as mm near the surface.
    shrunk = False
    bounds: np.ndarray

    def __call__(self, p) -> np.ndarray:
        raise NotImplementedError

    def gradient(self, p, eps=1e-4) -> np.ndarray:
        """Unit direction away from the surface."""
        p, shape = points(p)
        g = np.stack([self(p + d) - self(p - d) for d in np.eye(3) * eps], -1)
        return (g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-30)).reshape(*shape, 3)

    def _measured(self) -> SDF:
        """This field, re-measured first if its values cannot be read as mm."""
        return self.redistance() if self.shrunk else self


class Field(SDF):
    """A field from any function of (N, 3) points that is negative inside and has |gradient| <= 1."""

    def __init__(self, fn, bounds, shrunk=False):
        self.fn, self.bounds, self.shrunk = fn, np.array(bounds, float), shrunk

    def __call__(self, p):
        p, shape = points(p)
        return self.fn(p).reshape(shape)


class MeshSDF(SDF):
    """True Euclidean signed distance to a closed triangle mesh.

    robust=False reads the sign from surface normals: fastest, and right if the mesh never crosses
    itself. robust=True uses the winding number instead, which stays right when it does.
    """

    exact = True

    def __init__(self, V, F, robust=True):
        self.V = np.ascontiguousarray(V, np.float64)
        self.F = np.ascontiguousarray(F, np.int32)
        if not np.isfinite(self.V).all():
            raise ValueError("mesh has non-finite vertices")
        _mesh.check_closed(self.F, manifold=not robust)
        self.bounds = np.array([self.V.min(0), self.V.max(0)])
        self.robust = robust
        self._h = C.c_void_p(
            core.mesh_new(ptr(self.V), i64(len(self.V)), ptr(self.F), i64(len(self.F)), C.c_int32(robust))
        )

    def __del__(self):
        if getattr(self, "_h", None):
            core.mesh_free(self._h)

    @property
    def volume(self) -> float:
        """Enclosed volume in cubic mm."""
        return _mesh.volume(self.V, self.F)

    def query(self, p) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(distance, unit gradient, index of nearest triangle) in one pass."""
        q, shape = points(p)
        d, g, f = np.empty(len(q)), np.empty((len(q), 3)), np.empty(len(q), np.int32)
        core.mesh_query(self._h, ptr(q), i64(len(q)), ptr(d), ptr(g), ptr(f))
        return d.reshape(shape), g.reshape(*shape, 3), f.reshape(shape)

    def __call__(self, p):
        q, shape = points(p)
        d = np.empty(len(q))
        core.mesh_query(self._h, ptr(q), i64(len(q)), ptr(d), None, None)
        return d.reshape(shape)

    def gradient(self, p, eps=None):
        return self.query(p)[1]

    def closest(self, p) -> np.ndarray:
        """Nearest surface point."""
        d, g, _ = self.query(p)
        return np.asarray(p, float) - d[..., None] * g

    def to_mesh(self):
        return self

    def mesh(self, voxel=None):
        return self.V, self.F


class BakedSDF(SDF):
    """Trilinear samples: full resolution around the surface, one value per brick corner elsewhere."""

    def __init__(self, origin, size, coarse, index, bricks, bounds):
        self.origin, self.size, self.bounds = np.asarray(origin, float), float(size), np.asarray(bounds, float)
        self.coarse = np.ascontiguousarray(coarse, np.float32)
        self.index = np.ascontiguousarray(index, np.int32)
        self.bricks = np.ascontiguousarray(bricks, np.float32)
        self.dim, self.B = np.array(index.shape, np.int32), self.bricks.shape[-1] - 1

    def __call__(self, p):
        q, shape = points(p)
        d = np.empty(len(q))
        core.brick_sample(
            *(ptr(self.coarse), ptr(self.index), ptr(self.bricks), ptr(self.dim), C.c_int32(self.B)),
            *(ptr(self.origin), C.c_double(self.size), ptr(q), i64(len(q)), ptr(d)),
        )
        return d.reshape(shape)

    def gradient(self, p, eps=None):
        return super().gradient(p, eps or self.size / self.B / 2)

    def arrays(self) -> dict:
        return {
            "origin": self.origin,
            "size": self.size,
            "coarse": self.coarse,
            "index": self.index,
            "bricks": self.bricks.astype(np.float16),
            "bounds": self.bounds,
        }

    def save_npz(self, path) -> None:
        np.savez_compressed(path, **self.arrays())

    @classmethod
    def load(cls, path: str | Path) -> BakedSDF:
        with np.load(path) as z:
            return cls(**{k: z[k] for k in z.files})
