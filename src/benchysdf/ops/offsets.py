"""Offsets: grow, shrink, shell, hollow, fill with a lattice, displace the surface."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

import numpy as np

from benchysdf import sdf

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

    def lattice(self: SDF, cell: float = 8.0, wall: float = 0.8, skin: float = 0.0) -> sdf.Field:
        """Replace the inside with a gyroid sheet: `cell` mm period, about `wall` mm thick.

        skin > 0 also keeps that much solid wall behind the original surface.
        """
        src = sdf.measured(self)
        k = 2 * np.pi / cell
        # |grad g| <= sqrt(3) k everywhere and averages about 1.5 k on the sheet itself.
        half = wall / 2 * 1.5 / np.sqrt(3)

        def f(p: np.ndarray) -> np.ndarray:
            d = src(p)
            s, c = np.sin(k * p), np.cos(k * p)
            g = s[:, 0] * c[:, 1] + s[:, 1] * c[:, 2] + s[:, 2] * c[:, 0]
            inner = np.abs(g) / (np.sqrt(3) * k) - half
            if skin > 0:
                inner = np.minimum(inner, -(d + skin))
            return np.maximum(d, inner)

        return sdf.Field(f, self.bounds, shrunk=True)

    def displace(self: SDF, fn: Fn, slope: float, amplitude: float) -> sdf.Field:
        """Push the surface outward by fn(points) mm.

        `slope` is the steepest |gradient| of fn and `amplitude` its largest absolute value;
        both are needed to keep the result a safe distance bound.
        """
        return pushed(self, sdf.measured(self), fn, slope, amplitude)

    def ripple(
        self: SDF, amplitude: float = 0.5, wavelength: float = 6.0, pattern: Literal["bumps", "knit"] = "bumps"
    ) -> sdf.Field:
        """Cover the surface in bumps, or in rows of knitted stitches `wavelength` mm wide."""
        a, w = abs(amplitude), wavelength
        if pattern == "bumps":
            k = 2 * np.pi / w
            return self.displace(lambda p: amplitude * np.prod(np.sin(k * p), axis=1), a * k, a)
        src = sdf.measured(self)
        e = w / 2
        tetra = np.array([[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]], float)

        def fn(p: np.ndarray) -> np.ndarray:
            # Which way the surface faces, from a gradient taken over half a stitch and kept inside the unit ball.
            # Each axis plane draws the stitches in its own coordinates, weighted by how squarely it faces them.
            g = sum(k * src(p + e * k)[:, None] for k in tetra) / (4 * e)
            n = g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1)
            n *= n
            x, y, z = p.T
            return amplitude * (n[:, 0] * stitch(y, z, w) + n[:, 1] * stitch(x, z, w) + n[:, 2] * stitch(y, x, w))

        # A stitch's slope is at most 20 / w; the weights change by at most 4 sqrt(3) / w per mm.
        return pushed(self, src, fn, a * (20 + 4 * np.sqrt(3)) / w, a)

    def round_edges(self: SDF, r: float, voxel: float = 0.25) -> sdf.Field:
        """Round outside edges to radius r, to within about one voxel. Parts thinner than 2 r disappear."""
        return self.inflate(-r).redistance(voxel).inflate(r)

    def fill_creases(self: SDF, r: float, voxel: float = 0.25) -> sdf.Field:
        """Fillet inside corners to radius r, to within about one voxel. Gaps narrower than 2 r close up."""
        return self.inflate(r).redistance(voxel).inflate(-r)


def pushed(shape: SDF, src: SDF, fn: Fn, slope: float, amplitude: float) -> sdf.Field:
    """`src` with its surface pushed out by fn, kept within `amplitude` of `src` where that bound is tighter."""

    def f(p: np.ndarray) -> np.ndarray:
        d = src(p)
        return np.clip((d - fn(p)) / (1 + slope), d - amplitude, d + amplitude)

    return sdf.Field(f, shape.bounds + [[-amplitude], [amplitude]], shrunk=True)


def stitch(u: np.ndarray, v: np.ndarray, w: float) -> np.ndarray:
    """Height from -1 to 1 of knitted stitches `w` wide and 0.8 `w` tall, as `stitch` in the app's GLSL.

    Each stitch is a V of two legs, rounded bumps around a segment, that fall to -1 before the edges of the cell.
    """
    s = np.abs(u - w * np.floor(u / w + 0.5))
    t = v - 0.8 * w * np.floor(v / (0.8 * w))
    ox, oy, ex, ey = s - 0.06 * w, t - 0.2 * w, 0.22 * w, 0.4 * w
    h = np.clip((ox * ex + oy * ey) / (ex * ex + ey * ey), 0, 1)
    d = np.hypot(ox - ex * h, oy - ey * h) / (0.2 * w)
    return 2 * np.maximum(0, 1 - d * d) - 1
