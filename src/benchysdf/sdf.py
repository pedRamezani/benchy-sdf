"""The field classes.

SDF gets its operations from the mixins in benchysdf.ops; see the package docstring for which operations stay exact.

The mixins build fields of the classes here, which subclass SDF in turn. That is a cycle, and it works because only
this module imports the mixins: they find it partly loaded and look up its classes when an operation runs.
"""

from __future__ import annotations

import ctypes
from typing import TYPE_CHECKING, Any

import numpy as np

from benchysdf import _mesh
from benchysdf._native import core, i64, ptr
from benchysdf._util import Fn, points
from benchysdf.ops.booleans import Booleans
from benchysdf.ops.convert import Convert
from benchysdf.ops.effects import Effects
from benchysdf.ops.folds import Folds
from benchysdf.ops.motion import Motion
from benchysdf.ops.offsets import Offsets
from benchysdf.ops.warps import Warps

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import ArrayLike


class SDF(Offsets, Booleans, Folds, Motion, Warps, Effects, Convert):
    """Base field: call it with (..., 3) points. `bounds` is a (2, 3) box containing the solid."""

    exact = False
    # True when values were shrunk to stay a safe bound, so they no longer read as mm near the surface.
    shrunk = False
    bounds: np.ndarray

    def __call__(self, p: ArrayLike) -> np.ndarray:
        """Signed distance at each point: (..., 3) -> (...)."""
        raise NotImplementedError

    def gradient(self, p: ArrayLike, eps: float | None = 1e-4) -> np.ndarray:
        """Unit direction away from the surface."""
        q, shape = points(p)
        g = np.stack([self(q + d) - self(q - d) for d in np.eye(3) * (eps or 1e-4)], -1)
        return (g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-30)).reshape(*shape, 3)


def measured(f: SDF) -> SDF:
    """The field, re-measured first if its values cannot be read as mm."""
    return f.redistance() if f.shrunk else f


class Field(SDF):
    """A field from any function of (N, 3) points that is negative inside and has |gradient| <= 1."""

    def __init__(self, fn: Fn, bounds: ArrayLike, *, shrunk: bool = False) -> None:
        """Wrap `fn`, whose solid lies inside the (2, 3) `bounds`. `shrunk` marks values that are not mm."""
        self.fn, self.bounds, self.shrunk = fn, np.array(bounds, float), shrunk

    def __call__(self, p: ArrayLike) -> np.ndarray:
        """The value of fn at each point."""
        q, shape = points(p)
        return self.fn(q).reshape(shape)


class MeshSDF(SDF):
    """True Euclidean signed distance to a closed triangle mesh.

    robust=False reads the sign from surface normals: fastest, and right if the mesh never crosses
    itself. robust=True uses the winding number instead, which stays right when it does.
    """

    exact = True

    def __init__(self, V: ArrayLike, F: ArrayLike, *, robust: bool = True) -> None:
        """The field of the triangles F, which index the vertices V."""
        self.V = np.ascontiguousarray(V, np.float64)
        self.F = np.ascontiguousarray(F, np.int32)
        if not np.isfinite(self.V).all():
            raise ValueError("mesh has non-finite vertices")
        _mesh.check_closed(self.F, manifold=not robust)
        self.bounds = np.array([self.V.min(0), self.V.max(0)])
        self.robust = robust
        self._h = ctypes.c_void_p(
            core.mesh_new(ptr(self.V), i64(len(self.V)), ptr(self.F), i64(len(self.F)), ctypes.c_int32(robust))
        )

    def __del__(self) -> None:
        if getattr(self, "_h", None):
            core.mesh_free(self._h)

    @property
    def volume(self) -> float:
        """Enclosed volume in cubic mm."""
        return _mesh.volume(self.V, self.F)

    def query(self, p: ArrayLike) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(distance, unit gradient, index of nearest triangle) in one pass."""
        q, shape = points(p)
        d, g, f = np.empty(len(q)), np.empty((len(q), 3)), np.empty(len(q), np.int32)
        core.mesh_query(self._h, ptr(q), i64(len(q)), ptr(d), ptr(g), ptr(f))
        return d.reshape(shape), g.reshape(*shape, 3), f.reshape(shape)

    def __call__(self, p: ArrayLike) -> np.ndarray:
        """Exact signed distance at each point."""
        q, shape = points(p)
        d = np.empty(len(q))
        core.mesh_query(self._h, ptr(q), i64(len(q)), ptr(d), None, None)
        return d.reshape(shape)

    def gradient(self, p: ArrayLike, eps: float | None = None) -> np.ndarray:  # noqa: ARG002 exact, so no step
        """Exact unit direction away from the surface, from the nearest triangle."""
        return self.query(p)[1]

    def closest(self, p: ArrayLike) -> np.ndarray:
        """Nearest surface point."""
        d, g, _ = self.query(p)
        return np.asarray(p, float) - d[..., None] * g

    def to_mesh(self) -> MeshSDF:
        """This field itself, as it is already a mesh."""
        return self

    def mesh(self, voxel: float = 0.25) -> tuple[np.ndarray, np.ndarray]:  # noqa: ARG002 already a mesh
        """Its own (vertices, faces)."""
        return self.V, self.F


class BakedSDF(SDF):
    """Trilinear samples: full resolution around the surface, one value per brick corner elsewhere."""

    def __init__(
        self, origin: ArrayLike, size: float, coarse: ArrayLike, index: np.ndarray, bricks: ArrayLike, bounds: ArrayLike
    ) -> None:
        """Bricks of `size` mm from `origin`: `index` says which brick each coarse cell has, or -1 for none."""
        self.origin, self.size, self.bounds = np.asarray(origin, float), float(size), np.asarray(bounds, float)
        self.coarse = np.ascontiguousarray(coarse, np.float32)
        self.index = np.ascontiguousarray(index, np.int32)
        self.bricks = np.ascontiguousarray(bricks, np.float32)
        self.dim, self.B = np.array(index.shape, np.int32), self.bricks.shape[-1] - 1

    def __call__(self, p: ArrayLike) -> np.ndarray:
        """Interpolated distance at each point."""
        q, shape = points(p)
        d = np.empty(len(q))
        core.brick_sample(
            *(ptr(self.coarse), ptr(self.index), ptr(self.bricks), ptr(self.dim), ctypes.c_int32(self.B)),
            *(ptr(self.origin), ctypes.c_double(self.size), ptr(q), i64(len(q)), ptr(d)),
        )
        return d.reshape(shape)

    def gradient(self, p: ArrayLike, eps: float | None = None) -> np.ndarray:
        """Unit direction away from the surface, by default with a step of half a sample."""
        return super().gradient(p, eps or self.size / self.B / 2)

    def arrays(self) -> dict[str, Any]:
        """The samples by name, as save_npz writes them."""
        return {
            "origin": self.origin,
            "size": self.size,
            "coarse": self.coarse,
            "index": self.index,
            "bricks": self.bricks.astype(np.float16),
            "bounds": self.bounds,
        }

    def save_npz(self, path: str | Path) -> None:
        """Write the samples to a compressed .npz, which load reads back."""
        np.savez_compressed(path, **self.arrays())

    @classmethod
    def load(cls, path: str | Path) -> BakedSDF:
        """Read samples written by save_npz."""
        with np.load(path) as z:
            return cls(**{k: z[k] for k in z.files})
