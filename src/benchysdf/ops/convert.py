"""Meshing, baking, saving and measuring a field."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np

from benchysdf import _mesh, export, sdf
from benchysdf.mass import Mass

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import ArrayLike

    from benchysdf.sdf import SDF


class Convert:
    """Meshing, baking, saving and measuring a field."""

    def _sparse_grid(
        self: SDF, voxel: float, block: int = 8, band: float = 0.0, pad: float = 0.0, frame: ArrayLike | None = None
    ) -> tuple[np.ndarray, float, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Coarse node values plus the blocks that may touch |f| <= band. Relies on |grad f| <= 1."""
        size = voxel * block
        lo, hi = self.bounds if frame is None else np.asarray(frame, float)
        lo, hi = lo - 2 * voxel - pad, hi + 2 * voxel + pad
        dim = np.maximum(np.ceil((hi - lo) / size - 1e-9).astype(int), 1)
        origin = (lo + hi) / 2 - dim * size / 2
        axes = [origin[a] + size * np.arange(dim[a] + 1) for a in range(3)]
        coarse = self(np.stack(np.meshgrid(*axes, indexing="ij"), -1))
        mids = [x[:-1] + size / 2 for x in axes]
        centre = self(np.stack(np.meshgrid(*mids, indexing="ij"), -1))
        active = np.argwhere(np.abs(centre) <= size * np.sqrt(3) / 2 + band)
        return origin, size, dim, coarse, centre, active

    def _blocks(self: SDF, origin: np.ndarray, size: float, active: np.ndarray, block: int) -> np.ndarray:
        t = np.arange(block + 1) * (size / block)
        local = np.stack(np.meshgrid(t, t, t, indexing="ij"), -1)
        out = np.empty((len(active), *local.shape[:3]), np.float32)
        for i in range(0, len(active), 2048):
            a = active[i : i + 2048]
            out[i : i + 2048] = self(origin + size * a[:, None, None, None] + local)
        return out

    def mesh(self: SDF, voxel: float = 0.25) -> tuple[np.ndarray, np.ndarray]:
        """Closed surface as (vertices, faces): marching cubes, then vertices pulled onto the surface."""
        from skimage.measure import marching_cubes  # noqa: PLC0415 takes a second to import, and only meshing needs it

        B = 8
        origin, size, _, _, centre, active = self._sparse_grid(voxel, B)
        if not len(active):
            raise ValueError("nothing left: the operations removed the whole solid")
        g = np.repeat(np.repeat(np.repeat(np.sign(centre).astype(np.float32) * size, B, 0), B, 1), B, 2)
        g: np.ndarray = np.pad(g, (0, 1), mode="edge")
        for (i, j, k), b in zip(active * B, self._blocks(origin, size, active, B), strict=True):
            g[i : i + B + 1, j : j + B + 1, k : k + B + 1] = b
        # Nodes exactly on the surface give zero-area triangles; nudge them off it. The sign stays, also that
        # of -0: a node can sit on a wall hidden inside overlapping parts.
        g = np.where(np.abs(g) < 1e-4 * voxel, np.copysign(1e-4 * voxel, g), g)
        if not (g < 0).any():
            raise ValueError(f"nothing left at voxel={voxel}: the solid is empty or thinner than the grid")
        V, F, _, _ = marching_cubes(g, 0.0)
        V = V.astype(float) * voxel + origin
        v = self(V)
        W = V - np.clip(v, -voxel / 4, voxel / 4)[:, None] * self.gradient(V, voxel * 1e-2)
        # Keep the pull only where it helped: it can overshoot at sharp creases.
        W = np.where((np.abs(self(W)) < np.abs(v))[:, None], W, V)
        V = _mesh.without_folds(V, W, F)
        F = F.astype(np.int32)
        F = F if _mesh.volume(V, F) > 0 else F[:, ::-1]
        _mesh.check_closed(F)
        return V, F

    def redistance(self: SDF, voxel: float = 0.25) -> sdf.MeshSDF:
        """Re-mesh at `voxel` mm and return the true SDF of that surface.

        Sharp edges are rounded at about the voxel size; everything else is far more accurate.
        """
        return sdf.MeshSDF(*self.mesh(voxel))

    def bake(self: SDF, voxel: float = 0.125, pad: float = 10.0, frame: ArrayLike | None = None) -> sdf.BakedSDF:
        """Sample into a sparse grid: far faster, approximate. Best within `pad` mm of the bounds.

        frame: bounds to lay the grid out for instead of this shape's own, so two grids can match.
        """
        B = 8
        origin, size, dim, coarse, _, active = self._sparse_grid(voxel, B, band=2 * voxel, pad=pad, frame=frame)
        index = np.full(dim, -1, np.int32)
        index[tuple(active.T)] = np.arange(len(active))
        return sdf.BakedSDF(origin, size, coarse, index, self._blocks(origin, size, active, B), self.bounds)

    def save(self: SDF, path: str | Path, voxel: float = 0.25, *, on_bed: bool = True) -> dict[str, Any]:
        """Write a watertight .stl or .3mf in mm for 3D printing and return what was written.

        `voxel` is the mesh resolution and only matters for fields that are not already a mesh.
        on_bed centres the part and puts its lowest point at z = 0.
        """
        V, F = self.mesh(voxel)
        if on_bed:
            lo, hi = V.min(0), V.max(0)
            V = V - [*((lo + hi) / 2)[:2], lo[2]]
        return export.save(path, V, F)

    def mass(self: SDF, density: float = 1.24, voxel: float = 0.25) -> Mass:
        """Volume, weight, centre of mass and moments of inertia of the solid, filled throughout.

        density: in g/cm³; the default is PLA. Exact for a mesh or a shape. Other fields are meshed at `voxel` first: at 0.25 mm that
        loses about 0.1% of a 10 mm ball, a quarter of that at 0.125 mm.
        Parts of a loaded STL that overlap count twice; `.inflate(0).redistance()` fuses them first.
        """
        vol, first, second = _mesh.moments(*self.mesh(voxel))
        rho = density / 1000  # g per mm³
        center = first / vol
        c = (second - vol * np.outer(center, center)) * rho  # about the centre, in g mm²
        inertia = np.trace(c) * np.eye(3) - c
        principal, axes = np.linalg.eigh(inertia)
        return Mass(vol, vol * rho, center, inertia, principal[::-1], axes[:, ::-1])
