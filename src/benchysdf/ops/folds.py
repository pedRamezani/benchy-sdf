"""Folds of space: the surface is right, distances are a lower bound."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from benchysdf import sdf
from benchysdf._util import AXES, Axis, Side, side
from benchysdf.path import Path as Curve

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

    from benchysdf.sdf import SDF


class Folds:
    """Folds of space: the surface is right, distances are a lower bound."""

    def elongate(
        self: SDF, x: float = 0.0, y: float = 0.0, z: float = 0.0, center: ArrayLike | None = None
    ) -> sdf.Field:
        """Cut at `center` and insert that many mm of straight extrusion, leaving both ends undistorted."""
        h = np.array([x, y, z], float) / 2
        if (h < 0).any():
            raise ValueError("elongate can only add length")
        c = self.bounds.mean(0) if center is None else np.asarray(center, float)
        return sdf.Field(lambda p: self(p - np.clip(p - c, -h, h)), self.bounds + [-h, h], shrunk=self.shrunk)

    def symmetrize(self: SDF, axis: Axis = "x", at: float = 0.0, keep: Side = "above") -> sdf.Field:
        """Discard one side of a plane and mirror the other onto it."""
        a, s = AXES[axis], side(keep)
        b = self.bounds.copy()
        reach = max(s * (self.bounds[1 if s > 0 else 0, a] - at), 0)
        b[:, a] = at - reach, at + reach

        def f(p: np.ndarray) -> np.ndarray:
            q = p.copy()
            q[:, a] = at + s * np.abs(p[:, a] - at)
            return self(q)

        return sdf.Field(f, b, shrunk=self.shrunk)

    def sweep(self: SDF, path: ArrayLike | Curve, step: float = 0.1) -> sdf.Field:
        """The solid traced out by moving the shape along a path, without turning it.

        path: points the curve runs through, as offsets from where the shape is now, or a Path.
        It is the union of copies at most `step` mm apart, so the surface is within step / 2 of the
        true one. Call it on a bake() of the shape when speed matters more than precision.
        """
        c, src = path if isinstance(path, Curve) else Curve(path), sdf.measured(self)
        levels = int(np.ceil(np.log2(max(c.length / step, 1))))
        n = 2**levels
        stops = c.at(np.linspace(0, c.length, n + 1))

        def f(p: np.ndarray) -> np.ndarray:
            ends = src(p - stops[0]), src(p - stops[-1])
            best, who = np.minimum(*ends), np.arange(len(p))
            lo, dlo, dhi = np.zeros(len(p), int), *ends
            for level in range(levels):
                # Distance changes by at most 1 mm per mm of path, which bounds it between two stops.
                half = n >> (level + 1)
                keep = (dlo + dhi) / 2 - half * c.length / n < best[who]
                who, lo, dlo, dhi = who[keep], lo[keep], dlo[keep], dhi[keep]
                if not len(who):
                    break
                mid = src(p[who] - stops[lo + half])
                np.minimum.at(best, who, mid)
                who, lo = np.concatenate([who, who]), np.concatenate([lo, lo + half])
                dlo, dhi = np.concatenate([dlo, mid]), np.concatenate([mid, dhi])
            return best

        return sdf.Field(f, self.bounds + [c.position.min(0), c.position.max(0)], shrunk=src.shrunk)
