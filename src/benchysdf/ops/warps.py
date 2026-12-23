"""Surface deformations: the mesh is moved and the field rebuilt, so they stay exact."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from benchysdf import _mesh, sdf
from benchysdf._util import AXES, Axis, Ease, Fn, Span, easing
from benchysdf.ops.effects import cell_key, rand
from benchysdf.path import Path as Curve

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

    from benchysdf.sdf import SDF


class Warps:
    """Surface deformations that keep the field exact."""

    def to_mesh(self: SDF) -> sdf.MeshSDF:
        """This field as an exact MeshSDF (re-meshed at the default voxel if it is not one)."""
        return self.redistance()

    def deform(self: SDF, fn: Fn, max_edge: float | None = None, *, robust: bool = True) -> sdf.MeshSDF:
        """Move every surface point through fn: (N, 3) -> (N, 3) and rebuild the exact field.

        fn must be continuous. Where it pushes the surface through itself, the overlap counts as
        inside. For nonlinear maps set max_edge (mm) so large flat triangles are subdivided and
        can follow the curve.
        """
        m = self.to_mesh()
        V, F = (m.V, m.F) if max_edge is None else _mesh.subdivide(m.V, m.F, max_edge)
        W = np.asarray(fn(V), float)
        if _mesh.volume(W, F) < 0:  # mirrored
            F = F[:, ::-1]
        return sdf.MeshSDF(W, F, robust=robust)

    def twist(self: SDF, degrees_per_mm: float, max_edge: float = 1.0) -> sdf.MeshSDF:
        """Twist about the z axis."""

        def f(p: np.ndarray) -> np.ndarray:
            t = np.radians(degrees_per_mm) * p[:, 2]
            c, s = np.cos(t), np.sin(t)
            return np.c_[c * p[:, 0] - s * p[:, 1], s * p[:, 0] + c * p[:, 1], p[:, 2]]

        return self.deform(f, max_edge)

    def bend(self: SDF, degrees: float, span: Span = None, max_edge: float = 1.0) -> sdf.MeshSDF:
        """Curl the length (x) upward so that `span` (default: the whole shape) covers the angle."""
        m = self.to_mesh()
        if degrees == 0:
            return m
        lo, hi = m.bounds[:, 0] if span is None else span
        mid, r = (lo + hi) / 2, (hi - lo) / np.radians(degrees)

        def f(p: np.ndarray) -> np.ndarray:
            t, q = (p[:, 0] - mid) / r, r - p[:, 2]
            return np.c_[mid + q * np.sin(t), p[:, 1], r - q * np.cos(t)]

        return m.deform(f, max_edge)

    def bend_linear(
        self: SDF, x: float = 0.0, y: float = 0.0, span: Span = None, ease: Ease = "smooth", max_edge: float = 1.0
    ) -> sdf.MeshSDF:
        """Lean over: shift sideways by (x, y) mm from the bottom to the top of the z `span`."""
        m, e = self.to_mesh(), easing(ease)
        lo, hi = m.bounds[:, 2] if span is None else span

        def f(p: np.ndarray) -> np.ndarray:
            t = e(np.clip((p[:, 2] - lo) / (hi - lo), 0, 1))[:, None]
            return p + t * [x, y, 0]

        return m.deform(f, max_edge)

    def bend_radial(
        self: SDF, dz: float, r0: float = 0.0, r1: float = 30.0, ease: Ease = "smooth", max_edge: float = 1.0
    ) -> sdf.MeshSDF:
        """Lift by dz mm with distance from the z axis, starting at r0 and complete at r1."""
        e = easing(ease)

        def f(p: np.ndarray) -> np.ndarray:
            t = e(np.clip((np.hypot(p[:, 0], p[:, 1]) - r0) / (r1 - r0), 0, 1))
            return np.c_[p[:, :2], p[:, 2] + dz * t]

        return self.deform(f, max_edge)

    def taper(self: SDF, top: float, span: Span = None, max_edge: float = 1.0) -> sdf.MeshSDF:
        """Scale x and y from 1 at the bottom of the z `span` to `top` at its upper end."""
        if top <= 0:
            raise ValueError("top must be positive")
        m = self.to_mesh()
        lo, hi = m.bounds[:, 2] if span is None else span

        def f(p: np.ndarray) -> np.ndarray:
            s = 1 + (top - 1) * np.clip((p[:, 2] - lo) / (hi - lo), 0, 1)
            return np.c_[p[:, 0] * s, p[:, 1] * s, p[:, 2]]

        return m.deform(f, max_edge)

    def melt(
        self: SDF,
        amount: float = 0.3,
        spread: float = 0.4,
        uneven: float = 0.5,
        seed: int = 0,
        span: Span = None,
        center: tuple[float, float] | None = None,
        max_edge: float = 1.0,
    ) -> sdf.MeshSDF:
        """Melt down onto the bed: the top sinks by about `amount` of the z `span` and the base spreads out.

        Near the bottom of the span x and y grow away from `center` (the middle of the shape) by up to `spread`
        times. Heights then sink by amount * t * t of the span, t from 0 at its bottom to 1 at its top, so the base
        stays put. `uneven` varies the sink over the shape with three waves half the span long, set by `seed`.
        """
        if not 0 <= amount <= 0.45 or spread < 0:
            raise ValueError("melt needs 0 <= amount <= 0.45 and spread >= 0")
        m = self.to_mesh()
        lo, hi = m.bounds[:, 2] if span is None else span
        c = m.bounds[:, :2].mean(0) if center is None else np.asarray(center, float)

        def f(p: np.ndarray) -> np.ndarray:
            t = (p[:, 2] - lo) / (hi - lo)
            xy = c + (p[:, :2] - c) * (1 + spread * (1 - np.clip(t, 0, 1)) ** 3)[:, None]
            k = sink(xy, amount, uneven, seed, hi - lo)
            inside = np.clip(t, 0, 1)
            # Below the span nothing sinks; above it the sink keeps the slope it has at the top.
            sunk = inside - k * inside**2 + (1 - 2 * k) * np.maximum(t - 1, 0) + np.minimum(t, 0)
            return np.c_[xy, lo + sunk * (hi - lo)]

        return m.deform(f, max_edge)

    def wave(
        self: SDF,
        along: Axis = "x",
        toward: Axis = "z",
        amplitude: float = 2.0,
        wavelength: float = 20.0,
        phase: float = 0.0,
    ) -> sdf.MeshSDF:
        """Make the whole shape wavy: shift it `toward` one axis by a sine that runs `along` another.

        phase is in degrees. Cross-sections keep their shape and the volume does not change.
        """
        a, b = AXES[along], AXES[toward]
        if a == b:
            raise ValueError("a wave must run along one axis and move toward another")
        k = 2 * np.pi / wavelength

        def f(p: np.ndarray) -> np.ndarray:
            q = p.copy()
            q[:, b] += amplitude * np.sin(k * p[:, a] + np.radians(phase))
            return q

        # Edges short enough that they cut no corner by more than 5 microns.
        edge = np.sqrt(8 * 0.005 / max(abs(amplitude) * k * k, 1e-9))
        return self.deform(f, float(np.clip(edge, 0.2, 1.0)))

    def follow(
        self: SDF, path: ArrayLike | Curve, span: Span = None, *, pin: bool = True, max_edge: float = 1.0
    ) -> sdf.MeshSDF:
        """Curve the shape itself so that its length (x) runs along a path.

        path: points the curve runs through, or a Path. `span` (default: the whole length) is the
        stretch of x that covers the path from start to end. The line y = z = 0 lands on the path,
        so a path along the x axis changes nothing. Beyond the ends it continues straight.
        Bends tighter than the shape is wide (see Path.radius) fold it into itself.
        pin: each point of the path holds its own part of the shape, the points spread evenly over
        the span, so that moving one point stretches only the parts beside it. With pin=False the
        whole length stretches evenly along the path instead.
        """
        m, c = self.to_mesh(), path if isinstance(path, Curve) else Curve(path)
        lo, hi = m.bounds[:, 0] if span is None else span
        k = c.knots if pin else np.array([0, c.length])
        steps = np.linspace(0, 1, len(k))

        def f(p: np.ndarray) -> np.ndarray:
            # How far along the path each point goes, straight on beyond the ends at the pace of the end pieces.
            u = (p[:, 0] - lo) / (hi - lo)
            s = np.interp(u, steps, k)
            s = np.where(u < 0, u * (k[1] - k[0]) / steps[1], s)
            s = np.where(u > 1, k[-1] + (u - 1) * (k[-1] - k[-2]) / (1 - steps[-2]), s)
            t = np.clip(s, 0, c.length)
            q = c.at(t) + (s - t)[:, None] * c.at(t, "tangent")
            return q + p[:, 1:2] * c.at(t, "side") + p[:, 2:3] * c.at(t, "up")

        return m.deform(f, max_edge)

    def repeat(self: SDF, nx: int = 1, ny: int = 1, gap: float = 2.0) -> sdf.MeshSDF:
        """Lay out nx by ny copies on the bed, `gap` mm apart."""
        if gap <= 0 or nx < 1 or ny < 1:
            raise ValueError("repeat needs a positive gap and at least one copy each way")
        m = self.to_mesh()
        step = m.bounds[1] - m.bounds[0] + gap
        shift = [[i * step[0], j * step[1], 0] for i in range(nx) for j in range(ny)]
        V = np.concatenate([m.V + s for s in shift])
        F = np.concatenate([m.F + i * len(m.V) for i in range(len(shift))])
        return sdf.MeshSDF(V, F, robust=m.robust)


def sink(xy: np.ndarray, amount: float, uneven: float, seed: int, height: float) -> np.ndarray:
    """How far each place sinks, as a part of the height: `amount`, varied by three seeded waves (as in the GLSL)."""
    key = cell_key(np.array([[0, 0, 0], [1, 0, 0], [2, 0, 0]]), seed)
    a, phase = np.pi * rand(key, 1), np.pi * rand(key, 2)
    k = 2 * np.pi / (height / 2)
    n = sum(np.sin(k * (np.cos(a[i]) * xy[:, 0] + np.sin(a[i]) * xy[:, 1]) + phase[i]) for i in range(3)) / 3
    return np.clip(amount * (1 + uneven * n), 0, 0.45)
