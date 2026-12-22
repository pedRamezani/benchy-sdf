"""Offsets: grow, shrink, shell, hollow, fill with a lattice, displace the surface."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from benchysdf import sdf
from benchysdf._util import Lattice, blend

if TYPE_CHECKING:
    from benchysdf._util import Fn
    from benchysdf.sdf import SDF


class Offsets:
    """Grow, shrink, shell, hollow, fill with a lattice, displace the surface."""

    def inflate(self: SDF, r: float) -> sdf.Field:
        """Grow by r mm in every direction (negative shrinks). r > 0 is exact outside the result."""
        src = sdf.measured(self)
        return sdf.Field(lambda p: src(p) - r, self.bounds + [[-max(r, 0)], [max(r, 0)]])

    def shell(self: SDF, thickness: float) -> sdf.Field:
        """Keep only a wall of the given thickness, centred on the surface."""
        src = sdf.measured(self)
        t = thickness / 2
        return sdf.Field(lambda p: np.abs(src(p)) - t, self.bounds + [[-t], [t]])

    def hollow(self: SDF, wall: float) -> sdf.Field:
        """Empty the inside, leaving a wall of the given thickness behind the original surface."""
        src = sdf.measured(self)

        def f(p: np.ndarray) -> np.ndarray:
            d = src(p)
            return np.maximum(d, -(d + wall))

        return sdf.Field(f, self.bounds)

    def lattice(
        self: SDF,
        cell: float = 8.0,
        wall: float = 0.8,
        skin: float = 0.0,
        kind: Lattice = "gyroid",
        smooth: float = 0.0,
    ) -> sdf.Field:
        """Replace the inside with a lattice repeating every `cell` mm, its walls or rods about `wall` mm thick.

        kind "gyroid" is a curved sheet; "fcc" is the face-centred cubic lattice of rods along the diagonals of
        every cube face. skin > 0 also keeps that much solid wall behind the original surface. smooth > 0 rounds
        the joints where rods meet each other or the skin, with fillets about that many mm wide.
        """
        if kind not in ("gyroid", "fcc"):
            raise ValueError("kind must be 'gyroid' or 'fcc'")
        src = sdf.measured(self)
        k = 2 * np.pi / cell
        # |grad g| <= sqrt(3) k everywhere and averages about 1.5 k on the sheet itself.
        half = wall / 2 * 1.5 / np.sqrt(3)

        def f(p: np.ndarray) -> np.ndarray:
            d = src(p)
            if kind == "fcc":
                inner = _fcc(p, cell, wall / 2, smooth)
            else:
                s, c = np.sin(k * p), np.cos(k * p)
                g = s[:, 0] * c[:, 1] + s[:, 1] * c[:, 2] + s[:, 2] * c[:, 0]
                inner = np.abs(g) / (np.sqrt(3) * k) - half
            if skin > 0:
                solid = -(d + skin)
                inner = np.minimum(inner, solid) - blend(inner, solid, smooth)
            return np.maximum(d, inner)

        return sdf.Field(f, self.bounds, shrunk=True)

    def displace(self: SDF, fn: Fn, slope: float, amplitude: float) -> sdf.Field:
        """Push the surface outward by fn(points) mm.

        `slope` is the steepest |gradient| of fn and `amplitude` its largest absolute value;
        both are needed to keep the result a safe distance bound.
        """
        src = sdf.measured(self)
        return sdf.Field(
            lambda p: (src(p) - fn(p)) / (1 + slope), self.bounds + [[-amplitude], [amplitude]], shrunk=True
        )

    def ripple(self: SDF, amplitude: float = 0.5, wavelength: float = 6.0) -> sdf.Field:
        """Cover the surface in bumps."""
        k = 2 * np.pi / wavelength
        return self.displace(lambda p: amplitude * np.prod(np.sin(k * p), axis=1), abs(amplitude) * k, abs(amplitude))

    def round_edges(self: SDF, r: float, voxel: float = 0.25) -> sdf.Field:
        """Round outside edges to radius r, to within about one voxel. Parts thinner than 2 r disappear."""
        return self.inflate(-r).redistance(voxel).inflate(r)

    def fill_creases(self: SDF, r: float, voxel: float = 0.25) -> sdf.Field:
        """Fillet inside corners to radius r, to within about one voxel. Gaps narrower than 2 r close up."""
        return self.inflate(r).redistance(voxel).inflate(-r)


def _fcc(p: np.ndarray, cell: float, r: float, smooth: float) -> np.ndarray:
    """Distance to rods of radius r along both diagonals of every face of a cubic grid of `cell` mm.

    Seen end on, each of the six families of parallel rods is a rectangular grid, so rounding finds the nearest
    rod of a family. The soft minimum of 1-Lipschitz distances is a weighted mean of their gradients wherever
    it blends, so it stays 1-Lipschitz: a safe bound.
    """

    def wrap(x: np.ndarray) -> np.ndarray:
        return x - cell * np.round(x / cell)

    q, rods = wrap(p), []
    for n in range(3):  # the faces across axis n hold the diagonals of the other two axes
        a, b = p[:, (n + 1) % 3], p[:, (n + 2) % 3]
        rods += [np.hypot(q[:, n], wrap(w) / np.sqrt(2)) - r for w in (a + b, a - b)]
    out = rods[0]
    for d in rods[1:]:
        out = np.minimum(out, d) - blend(out, d, smooth)
    return out
