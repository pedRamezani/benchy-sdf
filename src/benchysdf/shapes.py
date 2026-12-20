"""Shapes to start from or to combine with. All are exact.

They are centred on `center`, and `axis` says which way the long or round ones point.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING, TypeAlias

import numpy as np

from benchysdf import _mesh
from benchysdf._util import AXES, Axis
from benchysdf.sdf import Field, MeshSDF

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

    from benchysdf._util import Fn

TOLERANCE = 0.005  # mm between a curved surface and its triangles
Surface: TypeAlias = Callable[[], tuple[np.ndarray, np.ndarray]]
"""Makes the (vertices, faces) of a shape when they are needed."""
Profile: TypeAlias = "ArrayLike"
"""(radius, height) points, in order along the outline of a shape turned about its axis."""


class Primitive(Field):
    """An exact field from a formula that also knows its surface as triangles.

    Deforming or saving it therefore keeps edges sharp, where any other Field is re-meshed on a grid.
    """

    def __init__(self, fn: Fn, bounds: ArrayLike, surface: Surface) -> None:
        """The field `fn` inside `bounds`, whose triangles `surface` makes."""
        super().__init__(fn, bounds)
        self.exact, self._surface = True, surface

    def mesh(self, voxel: float = 0.25) -> tuple[np.ndarray, np.ndarray]:  # noqa: ARG002 knows its surface
        """The surface as (vertices, faces), curved parts to within 0.005 mm."""
        return self._surface()

    def to_mesh(self) -> MeshSDF:
        """The exact field of its own triangles."""
        return MeshSDF(*self._surface(), robust=False)

    def _moved(self, M: np.ndarray, o: np.ndarray) -> Primitive:
        f = super()._moved(M, o)

        def surface() -> tuple[np.ndarray, np.ndarray]:
            V, F = self._surface()
            return V @ M.T + o, F if np.linalg.det(M) > 0 else F[:, ::-1]

        return Primitive(f.fn, f.bounds, surface)


def _positive(**sizes: ArrayLike) -> None:
    for name, x in sizes.items():
        if not np.all(np.asarray(x) > 0):
            raise ValueError(f"{name} must be larger than 0")


def _segments(r: float, part: float = 1.0) -> int:
    """Straight pieces for that part of a circle of radius r, a multiple of 4 for a whole one."""
    sag = max(TOLERANCE / 2 / max(r, 1e-9), 1e-5)  # half, as a ball curves both ways
    quarters = np.pi / np.arccos(max(1 - sag, 0.7)) / 4
    return 4 * max(2, int(np.ceil(quarters))) if part == 1 else max(2, int(np.ceil(4 * quarters * part)))


def _skin(grid: np.ndarray, *, closed: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """Triangles of a (rows, columns, 3) grid of points whose columns go around.

    The first and last row are single points, or the rows go around as well (closed).
    """
    n, m = grid.shape[:2]
    V, at = np.unique((grid + 0.0).reshape(-1, 3).round(12), axis=0, return_inverse=True)
    i, j = np.meshgrid(np.arange(n if closed else n - 1), np.arange(m), indexing="ij")
    a, b, c, d = (at.reshape(n, m)[(i + x) % n, (j + y) % m].ravel() for x, y in ((0, 0), (0, 1), (1, 1), (1, 0)))
    F = np.concatenate([np.c_[a, b, c], np.c_[a, c, d]])
    F = F[(F[:, 0] != F[:, 1]) & (F[:, 1] != F[:, 2]) & (F[:, 2] != F[:, 0])]
    return V, (F if _mesh.volume(V, F) > 0 else F[:, ::-1]).astype(np.int32)


def _turned(
    profile: Profile, around: np.ndarray, center: ArrayLike, axis: Axis, *, closed: bool = False
) -> tuple[np.ndarray, np.ndarray]:
    """The surface made by turning (radius, height) points about the axis, with a column at each angle."""
    (r, h), k = np.asarray(profile, float).T, AXES[axis]
    grid = np.empty((len(r), len(around), 3))
    grid[..., k] = h[:, None]
    grid[..., (k + 1) % 3] = r[:, None] * np.cos(around)
    grid[..., (k + 2) % 3] = r[:, None] * np.sin(around)
    return _skin(grid + np.asarray(center, float), closed=closed)


def _circle(r: float) -> np.ndarray:
    n = _segments(r)
    return np.arange(n) * 2 * np.pi / n


def _round(
    fn: Callable[[np.ndarray, np.ndarray], np.ndarray],
    profile: Callable[[], Profile],
    around: np.ndarray,
    center: ArrayLike,
    axis: Axis,
    radius: float,
    half: float,
    *,
    closed: bool = False,
) -> Primitive:
    """A shape around an axis, from fn(distance from the axis, position along it)."""
    c, k = np.asarray(center, float), AXES[axis]

    def f(p: np.ndarray) -> np.ndarray:
        q = p - c
        return fn(np.hypot(q[:, (k + 1) % 3], q[:, (k + 2) % 3]), q[:, k])

    size = np.full(3, float(radius))
    size[k] = half
    return Primitive(f, [c - size, c + size], lambda: _turned(profile(), around, c, axis, closed=closed))


def _outside(*sides: np.ndarray) -> np.ndarray:
    """Distance to a corner from how far a point is beyond each of its sides."""
    q = np.stack(sides, 1)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0)


def _arc(r: float, start: float, stop: float, at: Sequence[float] = (0.0, 0.0)) -> np.ndarray:
    """Points around a circle of radius r about `at`, from `start` to `stop` degrees."""
    t = np.radians(np.linspace(start, stop, _segments(r, abs(stop - start) / 360) + 1))
    return np.c_[at[0] + r * np.cos(t), at[1] + r * np.sin(t)]


def box(size: ArrayLike = (1.0, 1.0, 1.0), center: ArrayLike = (0, 0, 0), *, rounding: float = 0.0) -> Primitive:
    """A box. `size` is one number for a cube, or (x, y, z). `rounding` is the radius of its edges."""
    h, c = np.broadcast_to(np.asarray(size, float), 3) / 2, np.asarray(center, float)
    _positive(size=h)
    if not 0 <= rounding <= h.min() * (1 + 1e-9):
        raise ValueError("rounding must be between 0 and half of the shortest side")

    def surface() -> tuple[np.ndarray, np.ndarray]:
        n = _segments(rounding, 0.25) if rounding else 1
        # Going round the edge, each quarter belongs to a corner; without a radius it is that corner.
        turn = np.concatenate([np.linspace(0, np.pi / 2, n + 1) + q * np.pi / 2 for q in range(4)])
        side = np.repeat([[1, 1], [-1, 1], [-1, -1], [1, -1]], n + 1, axis=0)
        rise = np.linspace(0, np.pi / 2, n + 1)
        rows = []
        for s, tilt in [*((-1, t) for t in rise[::-1]), *((1, t) for t in rise)]:
            ring = np.c_[np.cos(turn) * np.cos(tilt), np.sin(turn) * np.cos(tilt), np.full(len(turn), s * np.sin(tilt))]
            rows.append(ring * rounding + np.c_[side, np.full(len(turn), s)] * (h - rounding))
        ends = [np.tile([0, 0, s * h[2]], (len(turn), 1)) for s in (-1, 1)]
        return _skin(np.array([ends[0], *rows, ends[1]]) + c)

    return Primitive(lambda p: _outside(*(np.abs(p - c) - h + rounding).T) - rounding, [c - h, c + h], surface)


def sphere(radius: float = 1.0, center: ArrayLike = (0, 0, 0)) -> Primitive:
    """A ball."""
    _positive(radius=radius)

    def profile() -> np.ndarray:
        arc = _arc(radius, -90, 90)
        arc[[0, -1], 0] = 0
        return arc

    return _round(lambda r, h: np.hypot(r, h) - radius, profile, _circle(radius), center, "z", radius, radius)


def cylinder(radius: float = 1.0, height: float = 2.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)) -> Primitive:
    """A round bar with flat ends."""
    _positive(radius=radius, height=height)
    z = height / 2
    return _round(
        lambda r, h: _outside(r - radius, np.abs(h) - z),
        lambda: [(0, -z), (radius, -z), (radius, z), (0, z)],
        _circle(radius), center, axis, radius, z,
    )  # fmt: skip


def capsule(radius: float = 1.0, height: float = 4.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)) -> Primitive:
    """A round bar with round ends. `height` includes them, so twice the radius or less gives a ball."""
    _positive(radius=radius, height=height)
    z = max(height / 2 - radius, 0)

    def profile() -> np.ndarray:
        arc = np.concatenate([_arc(radius, -90, 0, (0, -z)), _arc(radius, 0, 90, (0, z))])
        arc[[0, -1], 0] = 0
        return arc

    return _round(
        lambda r, h: np.hypot(r, np.maximum(np.abs(h) - z, 0)) - radius,
        profile, _circle(radius), center, axis, radius, z + radius,
    )  # fmt: skip


def cone(
    bottom: float = 1.0, top: float = 0.0, height: float = 2.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)
) -> Primitive:
    """A cone, cut off flat where `top` is larger than 0. `bottom` and `top` are radii."""
    _positive(height=height)
    if min(bottom, top) < 0 or max(bottom, top) <= 0:
        raise ValueError("bottom and top must be 0 or larger, and not both 0")
    z, slope = height / 2, np.array([top - bottom, height], float)

    def f(r: np.ndarray, h: np.ndarray) -> np.ndarray:
        # Nearest point on the flat end of that side, and on the slanted wall.
        end = np.stack([r - np.minimum(r, np.where(h < 0, bottom, top)), np.abs(h) - z], 1)
        t = np.clip(((top - r) * slope[0] + (z - h) * slope[1]) / (slope @ slope), 0, 1)
        wall = np.stack([r - top + slope[0] * t, h - z + slope[1] * t], 1)
        inside = (wall[:, 0] < 0) & (end[:, 1] < 0)
        return np.where(inside, -1, 1) * np.sqrt(np.minimum((end**2).sum(1), (wall**2).sum(1)))

    widest = max(bottom, top)
    return _round(
        f, lambda: [(0, -z), (bottom, -z), (top, z), (0, z)], _circle(widest), center, axis, widest, z
    )  # fmt: skip


def prism(
    sides: int = 6, radius: float = 1.0, height: float = 2.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)
) -> Primitive:
    """A bar with a regular polygon as its section.

    `radius` goes to the middle of a side, so for a nut it is half the width across the flats.
    """
    _positive(radius=radius, height=height)
    if sides < 3 or sides != int(sides):
        raise ValueError("a prism needs a whole number of sides, at least 3")
    half, z, c, k = np.pi / sides, height / 2, np.asarray(center, float), AXES[axis]
    corner = radius * np.tan(half)

    def f(p: np.ndarray) -> np.ndarray:
        q = p - c
        u, v = q[:, (k + 1) % 3], q[:, (k + 2) % 3]
        # Turned so that the nearest side faces along the first direction.
        r, t = np.hypot(u, v), np.mod(np.arctan2(v, u) + half, 2 * half) - half
        x, y = r * np.cos(t) - radius, np.maximum(np.abs(r * np.sin(t)) - corner, 0)
        return _outside(np.where(x > 0, np.hypot(x, y), x), np.abs(q[:, k]) - z)

    outer = radius / np.cos(half)
    size = np.full(3, outer)
    size[k] = z
    around = (np.arange(sides) + 0.5) * 2 * half
    ends = [(0, -z), (outer, -z), (outer, z), (0, z)]
    return Primitive(f, [c - size, c + size], lambda: _turned(ends, around, c, axis))


Equation: TypeAlias = Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray]
"""f(x, y, z) of three arrays, negative inside and 0 on the surface."""


class Implicit(Field):
    """The field of an equation. `slope` is what its estimate was divided by to stay a safe bound."""

    def __init__(self, fn: Fn, bounds: ArrayLike, slope: float) -> None:
        """The field `fn` inside `bounds`, already divided by `slope`."""
        super().__init__(fn, bounds, shrunk=slope > 1)
        self.slope = slope


def implicit(
    fn: Equation,
    bounds: ArrayLike,
    *,
    scale: float = 1.0,
    gradient: Callable[[np.ndarray, np.ndarray, np.ndarray], Sequence[np.ndarray]] | None = None,
    clamp: float = 0.2,
    slope: float | None = None,
) -> Implicit:
    """The solid where fn(x, y, z) < 0, inside `bounds`: a (2, 3) box, or one number r for the cube from -r to r.

    fn can be any equation. Its value divided by the length of its gradient is close to the distance near the
    surface, so the result can be offset and joined with `smooth=` like the other shapes. fn is called with the
    coordinates divided by `scale`, so it can be written in its own units. `gradient` gives the three derivatives
    of fn in those units, which are otherwise taken numerically. Values are held within `clamp` of those units
    from the surface (clamp * scale mm), as the estimate gets worse further away.

    The estimate can still overshoot the distance, most where the surface curves tightly. The result is divided
    by `slope`, the steepest gradient of the estimate, to stay a safe bound. By default that is measured at
    random points near the surface, and what it has beyond 1 gets a tenth more, but a spike narrower than their spacing can still pass.
    """
    b = np.asarray(bounds, float)
    lo, hi = (-np.abs(b) * np.ones(3), np.abs(b) * np.ones(3)) if b.ndim == 0 else (b[0], b[1])
    _positive(scale=scale, clamp=clamp, size=hi - lo)
    e, reach = 1e-4, clamp * scale  # the step of the numerical gradient in the units of fn; the clamp in mm

    def estimate(p: np.ndarray) -> np.ndarray:
        x, y, z = (p / scale).T
        f = fn(x, y, z)
        if gradient:
            g = np.stack(np.broadcast_arrays(*gradient(x, y, z)), -1)
        else:
            g = np.stack([fn(*(p / scale + d).T) - fn(*(p / scale - d).T) for d in np.eye(3) * e], -1) / (2 * e)
        size = np.linalg.norm(g, axis=1) / scale
        return np.clip(f / np.maximum(size, 1e-30), -reach, reach)

    if slope is None:
        # The steepest gradient of the estimate, where it is not clamped, at random points. What it has beyond
        # 1 gets a tenth more for the peaks between them.
        p = np.random.default_rng(0).uniform(lo, hi, (200000, 3))
        p = p[np.abs(estimate(p)) < reach]
        steps = np.stack([estimate(p + x) - estimate(p - x) for x in np.eye(3) * 1e-3 * reach], -1) / (2e-3 * reach)
        slope = 1.1 * float(np.linalg.norm(steps, axis=1).max(initial=0)) - 0.1
    if slope < 1 + 1e-6:
        slope = 1.0
    c, h = (lo + hi) / 2, (hi - lo) / 2
    return Implicit(lambda p: np.maximum(estimate(p), _outside(*(np.abs(p - c) - h).T)) / slope, [lo, hi], slope)


def torus(radius: float = 5.0, tube: float = 1.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)) -> Primitive:
    """A ring. `radius` goes to the middle of the tube, `tube` is the radius of the tube."""
    _positive(radius=radius, tube=tube)
    if tube >= radius:
        raise ValueError("tube must be smaller than radius")
    return _round(
        lambda r, h: np.hypot(r - radius, h) - tube,
        lambda: _arc(tube, 0, 360, (radius, 0))[:-1],
        _circle(radius + tube), center, axis, radius + tube, tube, closed=True,
    )  # fmt: skip
