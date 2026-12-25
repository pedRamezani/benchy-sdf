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


def cylinder(
    radius: float = 1.0, height: float = 2.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0), *, rounding: float = 0.0
) -> Primitive:
    """A round bar with flat ends. `rounding` is the radius of the edges around them."""
    _positive(radius=radius, height=height)
    z, k = height / 2, rounding
    if not 0 <= k <= min(radius, z) * (1 + 1e-9):
        raise ValueError("rounding must be between 0 and the radius, and at most half of the height")

    def profile() -> Profile:
        if not k:
            return [(0, -z), (radius, -z), (radius, z), (0, z)]
        edges = np.concatenate([_arc(k, -90, 0, (radius - k, k - z)), _arc(k, 0, 90, (radius - k, z - k))])
        return [(0, -z), *edges, (0, z)]

    return _round(
        lambda r, h: _outside(r - radius + k, np.abs(h) - z + k) - k,
        profile, _circle(radius), center, axis, radius, z,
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


def antiprism(
    sides: int = 6, radius: float = 1.0, height: float = 2.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)
) -> Primitive:
    """Two regular polygons, the upper one turned by half a side, joined by a band of triangles.

    `radius` goes to the middle of a side of either polygon, so the lower one is the end of a `prism` of that size.
    """
    _positive(radius=radius, height=height)
    if sides < 3 or sides != int(sides):
        raise ValueError("an antiprism needs a whole number of sides, at least 3")
    n, half, z, c, k = int(sides), np.pi / sides, height / 2, np.asarray(center, float), AXES[axis]
    co, si, outer = np.cos(half), np.sin(half), radius / np.cos(half)
    # Folded into half a side, the band is half of a triangle standing on its side and half of one standing on its tip.
    low, low_corner = (radius, 0, -z), (radius, outer * si, -z)
    top, top_corner = (radius * co, radius * si, z), (outer, 0, z)
    lean, slant = outer - radius, np.hypot(height, outer - radius)

    def f(p: np.ndarray) -> np.ndarray:
        u, v, h = _local(p, c, k)
        r, t = np.hypot(u, v), np.mod(np.arctan2(v, u) + half, 2 * half) - half
        x, y = r * np.cos(t), np.abs(r * np.sin(t))
        q = np.c_[x, y, h]
        band = np.maximum(height * (x - radius) - lean * (h + z), height * (x * co + y * si - radius) + lean * (h - z))
        inside = np.maximum(band / slant, np.abs(h) - z)
        # Of the two ends, only the one on this side of the middle can be the nearest.
        upper, lower = _to_triangle(q, (0, 0, z), top_corner, top), _to_triangle(q, (0, 0, -z), low, low_corner)
        ends = np.where(h > 0, upper, lower)
        out = np.stack([
            _to_triangle(q, low, low_corner, top_corner),
            _to_triangle(q, low_corner, top, top_corner),
            ends,
        ])
        return np.where(inside > 0, out.min(0), inside)

    def surface() -> tuple[np.ndarray, np.ndarray]:
        i = np.arange(n)
        turn = np.concatenate([2 * i + 1, 2 * i]) * half  # the lower corners, then the upper ones
        V = np.c_[outer * np.cos(turn), outer * np.sin(turn), np.repeat([-z, z], n)]
        j, fan = (i + 1) % n, np.arange(1, n - 1)
        F = [np.c_[i, j, n + j], np.c_[i, n + j, n + i], np.c_[0 * fan, fan + 1, fan], n + np.c_[0 * fan, fan, fan + 1]]
        return _polyhedron(_placed(V, c, k), np.concatenate(F))

    size = np.full(3, outer)
    size[k] = z
    return Primitive(f, [c - size, c + size], surface)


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


def torus(
    radius: float = 5.0, tube: float = 1.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0), *, angle: float = 360.0
) -> Primitive:
    """A ring. `radius` goes to the middle of the tube, `tube` is the radius of the tube.

    Below 360, `angle` keeps only that many degrees of it, with round ends, centred on the direction after
    the axis (x for z, y for x, z for y). The ring's centre stays at `center`.
    """
    _positive(radius=radius, tube=tube, angle=angle)
    if tube >= radius:
        raise ValueError("tube must be smaller than radius")
    if angle > 360:
        raise ValueError("angle must be at most 360")
    if angle < 360:
        return _bow(radius, tube, np.radians(angle) / 2, AXES[axis], np.asarray(center, float))
    return _round(
        lambda r, h: np.hypot(r - radius, h) - tube,
        lambda: _arc(tube, 0, 360, (radius, 0))[:-1],
        _circle(radius + tube), center, axis, radius + tube, tube, closed=True,
    )  # fmt: skip


def _bow(radius: float, tube: float, half: float, k: int, c: np.ndarray) -> Primitive:
    """A tube along an arc of `half` either side of the first direction, with round ends."""
    co, si = np.cos(half), np.sin(half)
    if half > np.pi / 2 and radius * si < tube:
        raise ValueError("angle must be small enough to leave a gap for the round ends")
    end = radius * np.array([co, si])

    def f(p: np.ndarray) -> np.ndarray:
        x, y, h = _local(p, c, k)
        y = np.abs(y)  # the end on this side is the nearer one
        along = co * y - si * x <= 0  # within the arc's angle
        return (
            np.where(
                along, np.hypot(np.hypot(x, y) - radius, h), np.sqrt((x - end[0]) ** 2 + (y - end[1]) ** 2 + h * h)
            )
            - tube
        )

    def surface() -> tuple[np.ndarray, np.ndarray]:
        t = np.linspace(-half, half, _segments(radius + tube, half / np.pi) + 1)
        cap = np.linspace(0, np.pi / 2, _segments(tube, 0.25) + 1)
        a = _circle(tube)
        rows = []
        for th, b, side in [
            *((-half, x, -1) for x in cap[::-1]),
            *((x, 0.0, 0) for x in t),
            *((half, x, 1) for x in cap),
        ]:
            out, ahead = np.array([np.cos(th), np.sin(th), 0]), np.array([-np.sin(th), np.cos(th), 0])
            ring = np.cos(a)[:, None] * out + np.sin(a)[:, None] * np.array([0, 0, 1.0])
            rows.append(radius * out + tube * (np.cos(b) * ring + side * np.sin(b) * ahead))
        V, F = _skin(np.array(rows))
        return _placed(V, c, k), F

    lo = np.array([radius * co if half < np.pi else -radius, -radius * si if half < np.pi / 2 else -radius, 0]) - tube
    hi = np.array([radius, radius * si if half < np.pi / 2 else radius, 0]) + tube
    return Primitive(f, [_placed(lo[None], c, k)[0], _placed(hi[None], c, k)[0]], surface)


def _local(p: np.ndarray, c: np.ndarray, k: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Coordinates about `c` with the axis k last, in the order the app's axial() gives them."""
    q = p - c
    return q[:, (k + 1) % 3], q[:, (k + 2) % 3], q[:, k]


def _placed(V: np.ndarray, center: np.ndarray, k: int) -> np.ndarray:
    """Points given as (first, second, along the axis) turned so that the axis is k, then moved to `center`."""
    out = np.empty_like(V)
    out[:, (k + 1) % 3], out[:, (k + 2) % 3], out[:, k] = V.T
    return out + center


def _to_segment(p: np.ndarray, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    e = b - a
    t = np.clip((p - a) @ e / (e @ e), 0, 1)
    return np.linalg.norm(p - a - t[:, None] * e, axis=1)


def _to_triangle(p: np.ndarray, a: ArrayLike, b: ArrayLike, c: ArrayLike) -> np.ndarray:
    """Unsigned distance from each point to the triangle abc."""
    a, b, c = (np.asarray(x, float) for x in (a, b, c))
    n = np.cross(b - a, c - a)
    # Over the triangle when inward of all three edges; otherwise its nearest point is on an edge.
    over = np.all([(p - u) @ np.cross(n, v - u) >= 0 for u, v in ((a, b), (b, c), (c, a))], axis=0)
    edges = np.stack([_to_segment(p, u, v) for u, v in ((a, b), (b, c), (c, a))]).min(0)
    return np.where(over, np.abs((p - a) @ n) / np.linalg.norm(n), edges)


def _polyhedron(V: np.ndarray, F: ArrayLike) -> tuple[np.ndarray, np.ndarray]:
    F = np.asarray(F, np.int32)
    return V, F if _mesh.volume(V, F) > 0 else F[:, ::-1]


def frame(size: ArrayLike = (1.0, 1.0, 1.0), bar: float = 0.1, center: ArrayLike = (0, 0, 0)) -> Primitive:
    """The twelve edges of a box, as square bars `bar` thick. `size` is one number for a cube, or (x, y, z)."""
    h, c = np.broadcast_to(np.asarray(size, float), 3) / 2, np.asarray(center, float)
    _positive(size=h, bar=bar)
    if bar >= h.min():
        raise ValueError("bar must be less than half of the shortest side")

    def f(p: np.ndarray) -> np.ndarray:
        e = np.abs(p - c) - h  # beyond each outer side
        i = np.abs(e + bar / 2) - bar / 2  # beyond the bars that run the other two ways
        out = np.stack([_outside(*np.where(np.arange(3) == k, e, i).T) for k in range(3)]).min(0)
        # Inside, the nearest empty space is outside the box or in one of the three square holes through it.
        holes = [_outside(e[:, (k + 1) % 3] + bar, e[:, (k + 2) % 3] + bar) for k in range(3)]
        return np.where(out > 0, out, np.stack([_outside(*e.T), *(-x for x in holes)]).max(0))

    def surface() -> tuple[np.ndarray, np.ndarray]:
        # A 3 x 3 x 3 grid of blocks, solid where at most one of its three places is the middle.
        cuts = np.stack([-h, bar - h, h - bar, h], 1)
        solid = np.zeros((5, 5, 5), bool)  # with an empty block all around
        ijk = np.indices((3, 3, 3)).reshape(3, -1).T
        solid[tuple((ijk + 1).T)] = (ijk == 1).sum(1) <= 1
        quads = []
        for k in range(3):
            j, m = (k + 1) % 3, (k + 2) % 3
            lo, hi = np.take(solid, range(4), k), np.take(solid, range(1, 5), k)
            for at in np.argwhere(lo != hi):  # a face at cut at[k], the others name blocks
                corner = [cuts[x, at[x] - 1] if x != k else cuts[k, at[k]] for x in range(3)]
                quad = []
                for dj, dm in ((0, 0), (1, 0), (1, 1), (0, 1)):
                    v = list(corner)
                    v[j], v[m] = cuts[j, at[j] - 1 + dj], cuts[m, at[m] - 1 + dm]
                    quad.append(v)
                quads.append(quad if lo[tuple(at)] else quad[::-1])  # in that order it faces along k
        q = np.array(quads)
        V, at = np.unique(q.reshape(-1, 3).round(12), axis=0, return_inverse=True)
        at = at.reshape(-1, 4)
        F = np.concatenate([at[:, [0, 1, 2]], at[:, [0, 2, 3]]]).astype(np.int32)
        return V + c, F

    return Primitive(f, [c - h, c + h], surface)


def round_cone(
    bottom: float = 1.0, top: float = 0.5, height: float = 4.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)
) -> Primitive:
    """Two balls of radius `bottom` and `top` and the cone that just touches both. `height` includes the balls."""
    _positive(bottom=bottom, top=top, height=height)
    if height <= 2 * max(bottom, top):
        raise ValueError("height must be more than twice the larger radius, or one ball holds the other")
    z = height / 2
    a, b = bottom - z, z - top  # heights of the two centres
    s = (bottom - top) / (b - a)  # the cone's wall leans by this sine
    co, n = np.sqrt(1 - s * s), np.degrees(np.arcsin(s))

    def f(r: np.ndarray, h: np.ndarray) -> np.ndarray:
        along = co * (h - a) - s * r  # along the wall, from where it touches the lower ball
        wall = co * r + s * (h - a) - bottom
        low, high = np.hypot(r, h - a) - bottom, np.hypot(r, h - b) - top
        return np.where(along < 0, low, np.where(along > co * (b - a), high, wall))

    def profile() -> np.ndarray:
        arc = np.concatenate([_arc(bottom, -90, n, (0, a)), _arc(top, n, 90, (0, b))])
        arc[[0, -1], 0] = 0
        return arc

    return _round(f, profile, _circle(max(bottom, top)), center, axis, max(bottom, top), z)


def link(
    length: float = 4.0, radius: float = 1.0, tube: float = 0.25, axis: Axis = "z", center: ArrayLike = (0, 0, 0)
) -> Primitive:
    """A chain link: a ring drawn out to `length` overall, lying across `axis`.

    It is long in the direction after the axis: x for z, y for x and z for y. `radius` goes to the
    middle of the tube at the round ends, `tube` is the radius of the tube.
    """
    _positive(length=length, radius=radius, tube=tube)
    if tube >= radius:
        raise ValueError("tube must be smaller than radius")
    if length < 2 * (radius + tube):
        raise ValueError("length must be at least twice radius plus tube")
    c, k, s = np.asarray(center, float), AXES[axis], length / 2 - radius - tube

    def f(p: np.ndarray) -> np.ndarray:
        x, y, h = _local(p, c, k)
        return np.hypot(np.hypot(np.maximum(np.abs(x) - s, 0), y) - radius, h) - tube

    def surface() -> tuple[np.ndarray, np.ndarray]:
        n = _segments(radius + tube, 0.5)
        t = np.radians(np.concatenate([np.linspace(-90, 90, n + 1), np.linspace(90, 270, n + 1)]))
        mid = np.c_[radius * np.cos(t) + np.where(np.arange(len(t)) <= n, s, -s), radius * np.sin(t), 0 * t]
        out = np.c_[np.cos(t), np.sin(t), 0 * t]
        a = _circle(tube)[:, None, None]
        grid = mid + tube * (np.cos(a) * out + np.sin(a) * np.array([0, 0, 1.0]))
        V, F = _skin(grid, closed=True)
        return _placed(V, c, k), F  # turning the axes round keeps the faces' order

    size = np.empty(3)
    size[(k + 1) % 3], size[(k + 2) % 3], size[k] = s + radius + tube, radius + tube, tube
    return Primitive(f, [c - size, c + size], surface)


def octahedron(radius: float = 1.0, center: ArrayLike = (0, 0, 0)) -> Primitive:
    """Eight triangles, with its six corners `radius` from the centre along x, y and z."""
    _positive(radius=radius)
    c = np.asarray(center, float)
    corners = radius * np.eye(3)

    def f(p: np.ndarray) -> np.ndarray:
        q = np.abs(p - c)  # one face does, the others are mirror images
        inside = (q.sum(1) - radius) / np.sqrt(3)
        return np.where(inside > 0, _to_triangle(q, *corners), inside)

    def surface() -> tuple[np.ndarray, np.ndarray]:
        V = np.concatenate([corners, -corners])  # +x +y +z -x -y -z
        F = [(i, j, 2) for i, j in ((0, 1), (1, 3), (3, 4), (4, 0))]
        F += [(j, i, 5) for i, j in ((0, 1), (1, 3), (3, 4), (4, 0))]
        return _polyhedron(V + c, F)

    return Primitive(f, [c - radius, c + radius], surface)


def pyramid(base: float = 1.0, height: float = 1.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)) -> Primitive:
    """A square base `base` wide with its tip `height` above, pointing along `axis`."""
    _positive(base=base, height=height)
    c, k, w, z = np.asarray(center, float), AXES[axis], base / 2, height / 2
    side = ((w, 0, -z), (w, w, -z), (0, 0, z))  # half of one side, the rest are mirror images
    floor = ((0, 0, -z), (w, w, -z), (w, 0, -z))

    def f(p: np.ndarray) -> np.ndarray:
        x, y, h = _local(p, c, k)
        x, y = np.abs(x), np.abs(y)
        q = np.c_[np.maximum(x, y), np.minimum(x, y), h]
        inside = np.maximum((height * q[:, 0] + w * h - w * z) / np.hypot(height, w), -z - h)
        return np.where(inside > 0, np.minimum(_to_triangle(q, *side), _to_triangle(q, *floor)), inside)

    def surface() -> tuple[np.ndarray, np.ndarray]:
        V = np.array([(w, w, -z), (-w, w, -z), (-w, -w, -z), (w, -w, -z), (0, 0, z)])
        return _polyhedron(_placed(V, c, k), [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4), (0, 2, 1), (0, 3, 2)])

    size = np.empty(3)
    size[(k + 1) % 3], size[(k + 2) % 3], size[k] = w, w, z
    return Primitive(f, [c - size, c + size], surface)


def sector(radius: float = 1.0, angle: float = 60.0, axis: Axis = "z", center: ArrayLike = (0, 0, 0)) -> Primitive:
    """The part of a ball within `angle` degrees of the axis about its centre: a cone with a round top.

    `angle` is the whole opening, so 180 gives half a ball. The tip points down the axis.
    """
    _positive(radius=radius, angle=angle)
    if angle >= 360:
        raise ValueError("angle must be less than 360, a ball is sphere()")
    half = np.radians(angle) / 2
    co, si = np.cos(half), np.sin(half)
    low = min(0.0, radius * co)
    tip = (low + radius) / 2  # how far below the middle of its box the tip is
    rim = radius * np.array([si, co])

    def f(r: np.ndarray, h: np.ndarray) -> np.ndarray:
        h = h + tip
        within = co * r - si * h <= 0  # inside the cone, at any distance
        ball = np.hypot(r, h)
        to_rim = np.hypot(r - rim[0], h - rim[1])
        t = np.clip((r * rim[0] + h * rim[1]) / radius**2, 0, 1)
        wall = np.hypot(r - t * rim[0], h - t * rim[1])
        d = np.minimum(np.where(within, np.abs(ball - radius), to_rim), wall)
        return np.where(within & (ball < radius), -d, d)

    def profile() -> np.ndarray:
        arc = _arc(radius, 90 - np.degrees(half), 90, (0, -tip))
        arc[-1, 0] = 0
        return np.concatenate([[(0, -tip)], arc])

    wide = radius if half > np.pi / 2 else radius * si
    return _round(f, profile, _circle(wide), center, axis, wide, (radius - low) / 2)


_GOLD = (1 + 5**0.5) / 2


def _cycled(*points: Sequence[float]) -> np.ndarray:
    """Each point with every sign of its nonzero coordinates, in its three cyclic orders."""
    out = []
    for p in points:
        for signs in np.array(np.meshgrid(*[[1, -1] if x else [1] for x in p])).reshape(len(p), -1).T:
            out += [np.roll(np.asarray(p, float) * signs, i) for i in range(3)]
    return np.unique(np.round(out, 12), axis=0)


_SOLIDS = {
    # corners, and the directions of its faces: the corners of the solid that pairs with it
    "tetrahedron": (np.array([(1, 1, 1), (1, -1, -1), (-1, 1, -1), (-1, -1, 1)], float),) * 2,
    # (the pair is mirrored: its cyclic orders run the other way round)
    "icosahedron": (_cycled((0, 1, _GOLD)), _cycled((1, 1, 1), (0, _GOLD, 1 / _GOLD))),
    "dodecahedron": (_cycled((1, 1, 1), (0, 1 / _GOLD, _GOLD)), _cycled((0, _GOLD, 1))),
}
_SOLIDS["tetrahedron"] = (_SOLIDS["tetrahedron"][0], -_SOLIDS["tetrahedron"][0])


def _faces(corners: np.ndarray, normals: np.ndarray) -> list[np.ndarray]:
    """Each face as its corners in order around its outward normal."""
    faces = []
    for n in normals:
        on = corners[corners @ n > (corners @ n).max() - 1e-9]
        m = on.mean(0)
        u = on[0] - m
        v = np.cross(n, u)
        faces.append(on[np.argsort(np.arctan2((on - m) @ v, (on - m) @ u))])
    return faces


def _solid(name: str, radius: float, center: ArrayLike) -> Primitive:
    """A regular solid with its corners `radius` from the centre."""
    _positive(radius=radius)
    corners, normals = _SOLIDS[name]
    scale = radius / np.linalg.norm(corners[0])
    faces = [x * scale for x in _faces(corners, normals)]
    n = np.array([x / np.linalg.norm(x) for x in normals])
    offset = np.array([fc[0] @ nn for fc, nn in zip(faces, n, strict=True)])
    triangles = [(fc[0], fc[i], fc[i + 1]) for fc in faces for i in range(1, len(fc) - 1)]
    c = np.asarray(center, float)

    def f(p: np.ndarray) -> np.ndarray:
        q = p - c
        inside = (q @ n.T - offset).max(1)
        out = np.stack([_to_triangle(q, *t) for t in triangles]).min(0)
        return np.where(inside > 0, out, inside)

    def surface() -> tuple[np.ndarray, np.ndarray]:
        V = np.array([v for t in triangles for v in t])
        V, at = np.unique(V.round(12), axis=0, return_inverse=True)
        return V + c, at.reshape(-1, 3).astype(np.int32)

    reach = np.abs(corners * scale).max(0)
    return Primitive(f, [c - reach, c + reach], surface)


def tetrahedron(radius: float = 1.0, center: ArrayLike = (0, 0, 0)) -> Primitive:
    """Four triangles, with its corners `radius` from the centre. One edge lies along x on top, one along y below."""
    return _solid("tetrahedron", radius, center)


def icosahedron(radius: float = 1.0, center: ArrayLike = (0, 0, 0)) -> Primitive:
    """Twenty triangles, with its corners `radius` from the centre."""
    return _solid("icosahedron", radius, center)


def dodecahedron(radius: float = 1.0, center: ArrayLike = (0, 0, 0)) -> Primitive:
    """Twelve pentagons, with its corners `radius` from the centre."""
    return _solid("dodecahedron", radius, center)
