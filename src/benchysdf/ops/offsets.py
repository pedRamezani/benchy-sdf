"""Offsets: grow, shrink, shell, hollow, fill with a lattice, displace the surface."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from benchysdf import sdf
from benchysdf._util import Lattice, blend

if TYPE_CHECKING:
    from collections.abc import Callable

    from benchysdf._util import Fn

    Fn2 = Callable[[np.ndarray], tuple[np.ndarray, np.ndarray]]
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

        kind "fcc" is the face-centred cubic lattice of rods along the diagonals of every cube face; the others are
        sheets around a triply periodic surface: "gyroid", "schwarz_p", "diamond", "neovius", "iwp",
        "fischer_koch_s", "frd" (F-RD) or "split_p". A sheet is at most about a third of `cell` thick. skin > 0
        also keeps that much solid wall behind the original surface. smooth > 0 rounds the joints where rods meet
        each other or the skin, with fillets about that many mm wide.
        """
        if kind != "fcc" and kind not in _SHEETS:
            raise ValueError(f"kind must be one of {', '.join(map(repr, [*_SHEETS, 'fcc']))}")
        src = sdf.measured(self)
        k = 2 * np.pi / cell
        half, reach, slope = _sheet_reach(kind, k * wall / 2) if kind != "fcc" else (0, 0, 1)

        def f(p: np.ndarray) -> np.ndarray:
            d = src(p)
            if kind == "fcc":
                inner = _fcc(p, cell, wall / 2, smooth)
            else:
                value, grad = _SHEETS[kind][0](k * p)
                near = np.abs(value) / np.maximum(np.linalg.norm(grad, axis=1), 1e-30)  # in radians
                inner = (np.minimum(near, reach) - half) / (k * slope)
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


# Triply periodic surfaces with a period of 2 pi along each axis, as a value and its gradient. They are written
# with the sines and cosines of the coordinates and of twice them; _yzx and _zxy move every axis to the next one
# or the one after, like the GLSL swizzles, as most of these repeat their terms in that cycle.
def _trig(u: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    return np.sin(u), np.cos(u), np.sin(2 * u), np.cos(2 * u)


def _yzx(a: np.ndarray) -> np.ndarray:
    return np.roll(a, -1, 1)


def _zxy(a: np.ndarray) -> np.ndarray:
    return np.roll(a, 1, 1)


def _gyroid(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c = np.sin(u), np.cos(u)
    return (s * _yzx(c)).sum(1), c * _yzx(c) - s * _zxy(s)


def _schwarz_p(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c = np.sin(u), np.cos(u)
    return c.sum(1), -s


def _diamond(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c = np.sin(u), np.cos(u)
    sy, sz, cy, cz = _yzx(s), _zxy(s), _yzx(c), _zxy(c)
    value = (s * sy * sz + s * cy * cz + c * sy * cz + c * cy * sz)[:, 0]
    return value, c * sy * sz + c * cy * cz - s * sy * cz - s * cy * sz


def _neovius(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c = np.sin(u), np.cos(u)
    return 3 * c.sum(1) + 4 * c.prod(1), -3 * s - 4 * s * _yzx(c) * _zxy(c)


def _iwp(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c, s2, c2 = _trig(u)
    return 2 * (c * _yzx(c)).sum(1) - c2.sum(1), 2 * s2 - 2 * s * (_yzx(c) + _zxy(c))


def _fischer_koch_s(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c, s2, c2 = _trig(u)
    return (c2 * _yzx(s) * _zxy(c)).sum(1), c * _yzx(c) * _zxy(c2) - 2 * s2 * _yzx(s) * _zxy(c) - s * _yzx(c2) * _zxy(s)


def _frd(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c, s2, c2 = _trig(u)
    return 4 * c.prod(1) - (c2 * _yzx(c2)).sum(1), 2 * s2 * (_yzx(c2) + _zxy(c2)) - 4 * s * _yzx(c) * _zxy(c)


def _split_p(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    s, c, s2, c2 = _trig(u)
    value = 1.1 * (s2 * _yzx(c) * _zxy(s)).sum(1) - 0.2 * (c2 * _yzx(c2)).sum(1) - 0.4 * c2.sum(1)
    first = 2 * c2 * _yzx(c) * _zxy(s) + c * _yzx(s2) * _zxy(c) - s * _yzx(s) * _zxy(s2)
    return value, 1.1 * first + 0.4 * s2 * (_yzx(c2) + _zxy(c2) + 2)


# Each sheet's value divided by its gradient is close to the distance to the surface, so walls come out nearly
# even, but it gets steeper further out. Held at `reach`, its steepest gradient is below 1 + a reach + b reach²,
# fitted over 1.5 million points of a cell for reach 0.1 to 1.3 and 5 % above every measured value; see
# test_sheets_stay_a_bound. The app has the same numbers in web/src/lib/ops/operations/offset.ts.
_SHEETS: dict[str, tuple[Fn2, float, float]] = {
    "gyroid": (_gyroid, 0.59, 0.98),
    "schwarz_p": (_schwarz_p, 0.95, 0.47),
    "diamond": (_diamond, 0.65, 1.65),
    "neovius": (_neovius, 2.18, 5.95),
    "iwp": (_iwp, 1.15, 1.36),
    "fischer_koch_s": (_fischer_koch_s, 1.24, 4.67),
    "frd": (_frd, 2.03, 6.75),
    "split_p": (_split_p, 1.07, 5.01),
}


def _sheet_reach(kind: str, half: float) -> tuple[float, float, float]:
    """Half the wall in the sheet's own units (radians), at most 1; where the estimate is held; and its slope there."""
    half = min(half, 1.0)
    reach = half + 0.3
    _, a, b = _SHEETS[kind]
    return half, reach, 1 + a * reach + b * reach**2
