"""Rigid motions and even scaling keep the kind of field; anything else rebuilds the mesh."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from benchysdf import _mesh, sdf
from benchysdf._util import AXES, Axis

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

    from benchysdf.sdf import SDF


class Motion:
    """Rigid motions and scaling."""

    def _moved(self: SDF, M: np.ndarray, o: np.ndarray) -> sdf.Field:
        """This field carried along by a motion that only turns, mirrors, moves or scales evenly."""
        s = np.cbrt(abs(np.linalg.det(M)))
        box = np.stack(np.meshgrid(*self.bounds.T, indexing="ij"), -1).reshape(-1, 3) @ M.T + o
        f = sdf.Field(lambda p: s * self((p - o) @ M / s**2), [box.min(0), box.max(0)], shrunk=self.shrunk)
        f.exact = self.exact
        return f

    def affine(self: SDF, matrix: ArrayLike, offset: ArrayLike = (0, 0, 0)) -> SDF:
        """Move each point p to matrix @ p + offset. Keeps the kind of field, unless it changes proportions: then it is rebuilt."""
        M, o = np.asarray(matrix, float), np.asarray(offset, float)
        if abs(np.linalg.det(M)) < 1e-12:
            raise ValueError("matrix is singular")
        S = M.T @ M
        if not isinstance(self, sdf.MeshSDF) and np.allclose(
            S, np.eye(3) * np.trace(S) / 3, rtol=0, atol=1e-12 * np.trace(S)
        ):
            return self._moved(M, o)
        # An affine map cannot make a surface cross itself.
        m = self.to_mesh()
        return m.deform(lambda p: p @ M.T + o, robust=m.robust)

    def translate(self: SDF, x: float = 0.0, y: float = 0.0, z: float = 0.0) -> SDF:
        """Move by that many mm."""
        return self.affine(np.eye(3), (x, y, z))

    def rotate(self: SDF, axis: str | ArrayLike, degrees: float, center: ArrayLike = (0, 0, 0)) -> SDF:
        """axis: 'x', 'y', 'z' or any 3-vector."""
        R, c = _mesh.rotation(axis, degrees), np.asarray(center, float)
        return self.affine(R, c - R @ c)

    def scale(self: SDF, s: float) -> SDF:
        """Grow or shrink evenly by the factor s."""
        return self.affine(np.eye(3) * s)

    def stretch(self: SDF, x: float = 1.0, y: float = 1.0, z: float = 1.0) -> SDF:
        """Scale each axis by its own factor."""
        return self.affine(np.diag([x, y, z]))

    def mirror(self: SDF, axis: Axis = "x") -> SDF:
        """Flip across the plane through the origin across that axis."""
        M = np.eye(3)
        M[AXES[axis], AXES[axis]] = -1
        return self.affine(M)

    def on_bed(self: SDF) -> SDF:
        """Centre on the z axis with the lowest point at z = 0."""
        m = self.to_mesh()
        lo, hi = m.bounds
        return m.translate(*(-(lo + hi) / 2)[:2], -lo[2])
