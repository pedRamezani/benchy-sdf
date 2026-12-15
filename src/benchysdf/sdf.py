"""The field classes. See the package docstring for which operations stay exact."""

from __future__ import annotations

import ctypes as C
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np

from benchysdf import _mesh, export
from benchysdf._native import core, i64, ptr
from benchysdf.path import Path as Curve

AXES = {"x": 0, "y": 1, "z": 2}
Axis = Literal["x", "y", "z"]
Side = Literal["above", "below"]
Ease = Literal["linear", "smooth"] | Callable[[np.ndarray], np.ndarray]
EASE: dict[str, Callable] = {"linear": lambda t: t, "smooth": lambda t: t * t * (3 - 2 * t)}


def _points(p):
    p = np.ascontiguousarray(p, dtype=np.float64)
    if p.shape[-1] != 3:
        raise ValueError(f"points must have shape (..., 3), got {p.shape}")
    return p.reshape(-1, 3), p.shape[:-1]


def _ease(e):
    return EASE[e] if isinstance(e, str) else e


def _smooth(a, b, k):
    """iq's quadratic smooth-min correction: how far to push min(a, b) down."""
    if k <= 0:
        return 0.0
    h = np.maximum(k - np.abs(a - b), 0) / k
    return h * h * k / 4


def _side(keep):
    if keep not in ("above", "below"):
        raise ValueError("keep must be 'above' or 'below'")
    return 1 if keep == "above" else -1


class SDF:
    """Base field: call it with (..., 3) points. `bounds` is a (2, 3) box containing the solid."""

    exact = False
    # True when values were shrunk to stay a safe bound, so they no longer read as mm near the surface.
    shrunk = False
    bounds: np.ndarray

    def __call__(self, p) -> np.ndarray:
        raise NotImplementedError

    def gradient(self, p, eps=1e-4) -> np.ndarray:
        """Unit direction away from the surface."""
        p, shape = _points(p)
        g = np.stack([self(p + d) - self(p - d) for d in np.eye(3) * eps], -1)
        return (g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-30)).reshape(*shape, 3)

    def _measured(self) -> SDF:
        """This field, re-measured first if its values cannot be read as mm."""
        return self.redistance() if self.shrunk else self

    # --- offsets ------------------------------------------------------------------------------
    def inflate(self, r) -> Field:
        """Grow by r mm in every direction (negative shrinks). r > 0 is exact outside the result."""
        src = self._measured()
        return Field(lambda p: src(p) - r, self.bounds + [[-max(r, 0)], [max(r, 0)]])

    def shell(self, thickness) -> Field:
        """Keep only a wall of the given thickness, centred on the surface."""
        src = self._measured()
        t = thickness / 2
        return Field(lambda p: np.abs(src(p)) - t, self.bounds + [[-t], [t]])

    def hollow(self, wall) -> Field:
        """Empty the inside, leaving a wall of the given thickness behind the original surface."""
        src = self._measured()

        def f(p):
            d = src(p)
            return np.maximum(d, -(d + wall))

        return Field(f, self.bounds)

    def lattice(self, cell=8.0, wall=0.8, skin=0.0) -> Field:
        """Replace the inside with a gyroid sheet: `cell` mm period, about `wall` mm thick.

        skin > 0 also keeps that much solid wall behind the original surface.
        """
        src = self._measured()
        k = 2 * np.pi / cell
        # |grad g| <= sqrt(3) k everywhere and averages about 1.5 k on the sheet itself.
        half = wall / 2 * 1.5 / np.sqrt(3)

        def f(p):
            d = src(p)
            s, c = np.sin(k * p), np.cos(k * p)
            g = s[:, 0] * c[:, 1] + s[:, 1] * c[:, 2] + s[:, 2] * c[:, 0]
            inner = np.abs(g) / (np.sqrt(3) * k) - half
            if skin > 0:
                inner = np.minimum(inner, -(d + skin))
            return np.maximum(d, inner)

        return Field(f, self.bounds, shrunk=True)

    def displace(self, fn, slope, amplitude) -> Field:
        """Push the surface outward by fn(points) mm.

        `slope` is the steepest |gradient| of fn and `amplitude` its largest absolute value;
        both are needed to keep the result a safe distance bound.
        """
        src = self._measured()
        return Field(lambda p: (src(p) - fn(p)) / (1 + slope), self.bounds + [[-amplitude], [amplitude]], shrunk=True)

    def ripple(self, amplitude=0.5, wavelength=6.0) -> Field:
        """Cover the surface in bumps."""
        k = 2 * np.pi / wavelength
        return self.displace(lambda p: amplitude * np.prod(np.sin(k * p), axis=1), abs(amplitude) * k, abs(amplitude))

    def round_edges(self, r, voxel=0.25) -> Field:
        """Round outside edges to radius r, to within about one voxel. Parts thinner than 2 r disappear."""
        return self.inflate(-r).redistance(voxel).inflate(r)

    def fill_creases(self, r, voxel=0.25) -> Field:
        """Fillet inside corners to radius r, to within about one voxel. Gaps narrower than 2 r close up."""
        return self.inflate(r).redistance(voxel).inflate(-r)

    # --- booleans and blends ------------------------------------------------------------------
    def _pair(self, other: SDF, smooth) -> tuple[SDF, SDF]:
        """Both shapes, in mm if a blend is going to compare their distances."""
        return (self._measured(), other._measured()) if smooth > 0 else (self, other)

    def __or__(self, other: SDF) -> Field:
        return self.union(other)

    def __and__(self, other: SDF) -> Field:
        return self.intersect(other)

    def __sub__(self, other: SDF) -> Field:
        return self.subtract(other)

    def union(self, other: SDF, smooth=0.0) -> Field:
        """Merge. smooth > 0 blends the seam, adding at most smooth / 4 mm. Also written a | b."""
        one, two = self._pair(other, smooth)

        def f(p):
            a, b = one(p), two(p)
            return np.minimum(a, b) - _smooth(a, b, smooth)

        lo = np.minimum(self.bounds[0], other.bounds[0]) - smooth / 4
        hi = np.maximum(self.bounds[1], other.bounds[1]) + smooth / 4
        return Field(f, [lo, hi], shrunk=one.shrunk or two.shrunk)

    def intersect(self, other: SDF, smooth=0.0) -> Field:
        """Keep what both share. Also written a & b."""
        one, two = self._pair(other, smooth)

        def f(p):
            a, b = one(p), two(p)
            return np.maximum(a, b) + _smooth(a, b, smooth)

        lo, hi = np.maximum(self.bounds[0], other.bounds[0]), np.minimum(self.bounds[1], other.bounds[1])
        return Field(f, [lo, hi], shrunk=one.shrunk or two.shrunk)

    def subtract(self, other: SDF, smooth=0.0) -> Field:
        """Cut `other` away. Also written a - b."""
        one, two = self._pair(other, smooth)

        def f(p):
            a, b = one(p), -two(p)
            return np.maximum(a, b) + _smooth(a, b, smooth)

        return Field(f, self.bounds, shrunk=one.shrunk or two.shrunk)

    def xor(self, other: SDF) -> Field:
        """Keep what exactly one of the two covers."""

        def f(p):
            a, b = self(p), other(p)
            return np.maximum(np.minimum(a, b), -np.maximum(a, b))

        lo, hi = np.minimum(self.bounds[0], other.bounds[0]), np.maximum(self.bounds[1], other.bounds[1])
        return Field(f, [lo, hi], shrunk=self.shrunk or other.shrunk)

    def cut(self, axis: Axis = "z", at=0.0, keep: Side = "above") -> Field:
        """Slice along a plane and keep one side."""
        a, s = AXES[axis], _side(keep)
        b = self.bounds.copy()
        b[0 if s > 0 else 1, a] = np.clip(at, *self.bounds[:, a])
        return Field(lambda p: np.maximum(self(p), s * (at - p[:, a])), b, shrunk=self.shrunk)

    def morph(self, other: SDF, t=0.5) -> Field:
        """Blend the two distance fields: 0 is this shape, 1 is the other."""
        lo, hi = np.minimum(self.bounds[0], other.bounds[0]), np.maximum(self.bounds[1], other.bounds[1])
        return Field(lambda p: (1 - t) * self(p) + t * other(p), [lo, hi], shrunk=self.shrunk or other.shrunk)

    def transition(self, other: SDF, axis: Axis = "z", span=None, ease: Ease = "smooth") -> Field:
        """Change from this shape into the other along an axis, between the two `span` positions."""
        a, e = AXES[axis], _ease(ease)
        bounds = np.array([np.minimum(self.bounds[0], other.bounds[0]), np.maximum(self.bounds[1], other.bounds[1])])
        lo, hi = bounds[:, a] if span is None else span
        # The moving blend weight adds |difference| * slope to the gradient; divide that out.
        grid = np.stack(np.meshgrid(*np.linspace(*bounds, 24).T, indexing="ij"), -1)
        gap = np.abs(self(grid) - other(grid)).max() + np.linalg.norm((bounds[1] - bounds[0]) / 23)
        t = np.linspace(0, 1, 1001)
        steep = np.abs(np.diff(e(t))).max() * 1000 / (hi - lo)

        def f(p):
            w = e(np.clip((p[:, a] - lo) / (hi - lo), 0, 1))
            return ((1 - w) * self(p) + w * other(p)) / (1 + gap * steep)

        return Field(f, bounds, shrunk=True)

    # --- folds of space: correct surface, distance is a lower bound ---------------------------
    def elongate(self, x=0.0, y=0.0, z=0.0, center=None) -> Field:
        """Cut at `center` and insert that many mm of straight extrusion, leaving both ends undistorted."""
        h = np.array([x, y, z], float) / 2
        if (h < 0).any():
            raise ValueError("elongate can only add length")
        c = self.bounds.mean(0) if center is None else np.asarray(center, float)
        return Field(lambda p: self(p - np.clip(p - c, -h, h)), self.bounds + [-h, h], shrunk=self.shrunk)

    def symmetrize(self, axis: Axis = "x", at=0.0, keep: Side = "above") -> Field:
        """Discard one side of a plane and mirror the other onto it."""
        a, s = AXES[axis], _side(keep)
        b = self.bounds.copy()
        reach = max(s * (self.bounds[1 if s > 0 else 0, a] - at), 0)
        b[:, a] = at - reach, at + reach

        def f(p):
            q = p.copy()
            q[:, a] = at + s * np.abs(p[:, a] - at)
            return self(q)

        return Field(f, b, shrunk=self.shrunk)

    def sweep(self, path, step=0.1) -> Field:
        """The solid traced out by moving the shape along a path, without turning it.

        path: points the curve runs through, as offsets from where the shape is now, or a Path.
        It is the union of copies at most `step` mm apart, so the surface is within step / 2 of the
        true one. Call it on a bake() of the shape when speed matters more than precision.
        """
        c, src = path if isinstance(path, Curve) else Curve(path), self._measured()
        levels = int(np.ceil(np.log2(max(c.length / step, 1))))
        n = 2**levels
        stops = c.at(np.linspace(0, c.length, n + 1))

        def f(p):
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

        return Field(f, self.bounds + [c.position.min(0), c.position.max(0)], shrunk=src.shrunk)

    # --- surface deformations: rebuilt, so always exact ---------------------------------------
    def to_mesh(self) -> MeshSDF:
        """This field as an exact MeshSDF (re-meshed at the default voxel if it is not one)."""
        return self.redistance()

    def deform(self, fn, max_edge=None, robust=True) -> MeshSDF:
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
        return MeshSDF(W, F, robust)

    def _moved(self, M, o) -> Field:
        """This field carried along by a motion that only turns, mirrors, moves or scales evenly."""
        s = np.cbrt(abs(np.linalg.det(M)))
        box = np.stack(np.meshgrid(*self.bounds.T, indexing="ij"), -1).reshape(-1, 3) @ M.T + o
        f = Field(lambda p: s * self((p - o) @ M / s**2), [box.min(0), box.max(0)], shrunk=self.shrunk)
        f.exact = self.exact
        return f

    def affine(self, matrix, offset=(0, 0, 0)) -> SDF:
        """p -> matrix @ p + offset. Keeps the kind of field, unless it changes proportions: then it is rebuilt."""
        M, o = np.asarray(matrix, float), np.asarray(offset, float)
        if abs(np.linalg.det(M)) < 1e-12:
            raise ValueError("matrix is singular")
        S = M.T @ M
        if not isinstance(self, MeshSDF) and np.allclose(
            S, np.eye(3) * np.trace(S) / 3, rtol=0, atol=1e-12 * np.trace(S)
        ):
            return self._moved(M, o)
        # An affine map cannot make a surface cross itself.
        m = self.to_mesh()
        return m.deform(lambda p: p @ M.T + o, robust=m.robust)

    def translate(self, x=0.0, y=0.0, z=0.0) -> SDF:
        return self.affine(np.eye(3), (x, y, z))

    def rotate(self, axis, degrees, center=(0, 0, 0)) -> SDF:
        """axis: 'x', 'y', 'z' or any 3-vector."""
        R, c = _mesh.rotation(axis, degrees), np.asarray(center, float)
        return self.affine(R, c - R @ c)

    def scale(self, s) -> SDF:
        return self.affine(np.eye(3) * s)

    def stretch(self, x=1.0, y=1.0, z=1.0) -> SDF:
        return self.affine(np.diag([x, y, z]))

    def mirror(self, axis: Axis = "x") -> SDF:
        M = np.eye(3)
        M[AXES[axis], AXES[axis]] = -1
        return self.affine(M)

    def on_bed(self) -> SDF:
        """Centre on the z axis with the lowest point at z = 0."""
        m = self.to_mesh()
        lo, hi = m.bounds
        return m.translate(*(-(lo + hi) / 2)[:2], -lo[2])

    def twist(self, degrees_per_mm, max_edge=1.0) -> MeshSDF:
        """Twist about the z axis."""

        def f(p):
            t = np.radians(degrees_per_mm) * p[:, 2]
            c, s = np.cos(t), np.sin(t)
            return np.c_[c * p[:, 0] - s * p[:, 1], s * p[:, 0] + c * p[:, 1], p[:, 2]]

        return self.deform(f, max_edge)

    def bend(self, degrees, span=None, max_edge=1.0) -> MeshSDF:
        """Curl the length (x) upward so that `span` (default: the whole shape) covers the angle."""
        m = self.to_mesh()
        if degrees == 0:
            return m
        lo, hi = m.bounds[:, 0] if span is None else span
        mid, r = (lo + hi) / 2, (hi - lo) / np.radians(degrees)

        def f(p):
            t, q = (p[:, 0] - mid) / r, r - p[:, 2]
            return np.c_[mid + q * np.sin(t), p[:, 1], r - q * np.cos(t)]

        return m.deform(f, max_edge)

    def bend_linear(self, x=0.0, y=0.0, span=None, ease: Ease = "smooth", max_edge=1.0) -> MeshSDF:
        """Lean over: shift sideways by (x, y) mm from the bottom to the top of the z `span`."""
        m, e = self.to_mesh(), _ease(ease)
        lo, hi = m.bounds[:, 2] if span is None else span

        def f(p):
            t = e(np.clip((p[:, 2] - lo) / (hi - lo), 0, 1))[:, None]
            return p + t * [x, y, 0]

        return m.deform(f, max_edge)

    def bend_radial(self, dz, r0=0.0, r1=30.0, ease: Ease = "smooth", max_edge=1.0) -> MeshSDF:
        """Lift by dz mm with distance from the z axis, starting at r0 and complete at r1."""
        e = _ease(ease)

        def f(p):
            t = e(np.clip((np.hypot(p[:, 0], p[:, 1]) - r0) / (r1 - r0), 0, 1))
            return np.c_[p[:, :2], p[:, 2] + dz * t]

        return self.deform(f, max_edge)

    def taper(self, top, span=None, max_edge=1.0) -> MeshSDF:
        """Scale x and y from 1 at the bottom of the z `span` to `top` at its upper end."""
        if top <= 0:
            raise ValueError("top must be positive")
        m = self.to_mesh()
        lo, hi = m.bounds[:, 2] if span is None else span

        def f(p):
            s = 1 + (top - 1) * np.clip((p[:, 2] - lo) / (hi - lo), 0, 1)
            return np.c_[p[:, 0] * s, p[:, 1] * s, p[:, 2]]

        return m.deform(f, max_edge)

    def wave(self, along: Axis = "x", toward: Axis = "z", amplitude=2.0, wavelength=20.0, phase=0.0) -> MeshSDF:
        """Make the whole shape wavy: shift it `toward` one axis by a sine that runs `along` another.

        phase is in degrees. Cross-sections keep their shape and the volume does not change.
        """
        a, b = AXES[along], AXES[toward]
        if a == b:
            raise ValueError("a wave must run along one axis and move toward another")
        k = 2 * np.pi / wavelength

        def f(p):
            q = p.copy()
            q[:, b] += amplitude * np.sin(k * p[:, a] + np.radians(phase))
            return q

        # Edges short enough that they cut no corner by more than 5 microns.
        edge = np.sqrt(8 * 0.005 / max(abs(amplitude) * k * k, 1e-9))
        return self.deform(f, float(np.clip(edge, 0.2, 1.0)))

    def follow(self, path, span=None, max_edge=1.0) -> MeshSDF:
        """Curve the shape itself so that its length (x) runs along a path.

        path: points the curve runs through, or a Path. `span` (default: the whole length) is the
        stretch of x that covers the path from start to end. The line y = z = 0 lands on the path,
        so a path along the x axis changes nothing. Beyond the ends it continues straight.
        Bends tighter than the shape is wide (see Path.radius) fold it into itself.
        """
        m, c = self.to_mesh(), path if isinstance(path, Curve) else Curve(path)
        lo, hi = m.bounds[:, 0] if span is None else span

        def f(p):
            s = (p[:, 0] - lo) / (hi - lo) * c.length
            t = np.clip(s, 0, c.length)
            q = c.at(t) + (s - t)[:, None] * c.at(t, "tangent")
            return q + p[:, 1:2] * c.at(t, "side") + p[:, 2:3] * c.at(t, "up")

        return m.deform(f, max_edge)

    def repeat(self, nx=1, ny=1, gap=2.0) -> MeshSDF:
        """Lay out nx by ny copies on the bed, `gap` mm apart."""
        if gap <= 0 or nx < 1 or ny < 1:
            raise ValueError("repeat needs a positive gap and at least one copy each way")
        m = self.to_mesh()
        step = m.bounds[1] - m.bounds[0] + gap
        shift = [[i * step[0], j * step[1], 0] for i in range(nx) for j in range(ny)]
        V = np.concatenate([m.V + s for s in shift])
        F = np.concatenate([m.F + i * len(m.V) for i in range(len(shift))])
        return MeshSDF(V, F, m.robust)

    # --- conversion ---------------------------------------------------------------------------
    def _sparse_grid(self, voxel, block=8, band=0.0, pad=0.0, frame=None):
        """Coarse node values plus the blocks that may touch |f| <= band. Relies on |grad f| <= 1."""
        size = voxel * block
        lo, hi = self.bounds if frame is None else frame
        lo, hi = lo - 2 * voxel - pad, hi + 2 * voxel + pad
        dim = np.maximum(np.ceil((hi - lo) / size - 1e-9).astype(int), 1)
        origin = (lo + hi) / 2 - dim * size / 2
        axes = [origin[a] + size * np.arange(dim[a] + 1) for a in range(3)]
        coarse = self(np.stack(np.meshgrid(*axes, indexing="ij"), -1))
        mids = [x[:-1] + size / 2 for x in axes]
        centre = self(np.stack(np.meshgrid(*mids, indexing="ij"), -1))
        active = np.argwhere(np.abs(centre) <= size * np.sqrt(3) / 2 + band)
        return origin, size, dim, coarse, centre, active

    def _blocks(self, origin, size, active, block):
        t = np.arange(block + 1) * (size / block)
        local = np.stack(np.meshgrid(t, t, t, indexing="ij"), -1)
        out = np.empty((len(active), *local.shape[:3]), np.float32)
        for i in range(0, len(active), 2048):
            a = active[i : i + 2048]
            out[i : i + 2048] = self(origin + size * a[:, None, None, None] + local)
        return out

    def mesh(self, voxel=0.25) -> tuple[np.ndarray, np.ndarray]:
        """Closed surface as (vertices, faces): marching cubes, then vertices pulled onto the surface."""
        from skimage.measure import marching_cubes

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

    def redistance(self, voxel=0.25) -> MeshSDF:
        """Re-mesh at `voxel` mm and return the true SDF of that surface.

        Sharp edges are rounded at about the voxel size; everything else is far more accurate.
        """
        return MeshSDF(*self.mesh(voxel))

    def bake(self, voxel=0.125, pad=10.0, frame=None) -> BakedSDF:
        """Sample into a sparse grid: far faster, approximate. Best within `pad` mm of the bounds.

        frame: bounds to lay the grid out for instead of this shape's own, so two grids can match.
        """
        B = 8
        origin, size, dim, coarse, _, active = self._sparse_grid(voxel, B, band=2 * voxel, pad=pad, frame=frame)
        index = np.full(dim, -1, np.int32)
        index[tuple(active.T)] = np.arange(len(active))
        return BakedSDF(origin, size, coarse, index, self._blocks(origin, size, active, B), self.bounds)

    def save(self, path, voxel=0.25, on_bed=True) -> dict:
        """Write a watertight .stl or .3mf in mm for 3D printing and return what was written.

        `voxel` is the mesh resolution and only matters for fields that are not already a mesh.
        on_bed centres the part and puts its lowest point at z = 0.
        """
        V, F = self.mesh(voxel)
        if on_bed:
            lo, hi = V.min(0), V.max(0)
            V = V - [*((lo + hi) / 2)[:2], lo[2]]
        return export.save(path, V, F)

    def mass(self, density=1.24, voxel=0.25) -> Mass:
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


@dataclass(frozen=True)
class Mass:
    """What `SDF.mass()` returns. Lengths in mm, mass in g."""

    volume: float
    """In mm³."""
    mass: float
    center: np.ndarray
    """Centre of mass."""
    inertia: np.ndarray
    """3 x 3, about the centre of mass along x, y and z, in g mm²."""
    principal: np.ndarray
    """The principal moments, largest first: the turn about axes[:, 0] is the hardest to start."""
    axes: np.ndarray
    """The principal axes as columns, in the same order."""

    def __str__(self) -> str:
        x, y, z = self.center
        return f"{self.volume / 1000:.3f} cm³, {self.mass:.2f} g, centre of mass at ({x:.2f}, {y:.2f}, {z:.2f}) mm"


class Field(SDF):
    """A field from any function of (N, 3) points that is negative inside and has |gradient| <= 1."""

    def __init__(self, fn, bounds, shrunk=False):
        self.fn, self.bounds, self.shrunk = fn, np.array(bounds, float), shrunk

    def __call__(self, p):
        p, shape = _points(p)
        return self.fn(p).reshape(shape)


class MeshSDF(SDF):
    """True Euclidean signed distance to a closed triangle mesh.

    robust=False reads the sign from surface normals: fastest, and right if the mesh never crosses
    itself. robust=True uses the winding number instead, which stays right when it does.
    """

    exact = True

    def __init__(self, V, F, robust=True):
        self.V = np.ascontiguousarray(V, np.float64)
        self.F = np.ascontiguousarray(F, np.int32)
        if not np.isfinite(self.V).all():
            raise ValueError("mesh has non-finite vertices")
        _mesh.check_closed(self.F, manifold=not robust)
        self.bounds = np.array([self.V.min(0), self.V.max(0)])
        self.robust = robust
        self._h = C.c_void_p(
            core.mesh_new(ptr(self.V), i64(len(self.V)), ptr(self.F), i64(len(self.F)), C.c_int32(robust))
        )

    def __del__(self):
        if getattr(self, "_h", None):
            core.mesh_free(self._h)

    @property
    def volume(self) -> float:
        """Enclosed volume in cubic mm."""
        return _mesh.volume(self.V, self.F)

    def query(self, p) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(distance, unit gradient, index of nearest triangle) in one pass."""
        q, shape = _points(p)
        d, g, f = np.empty(len(q)), np.empty((len(q), 3)), np.empty(len(q), np.int32)
        core.mesh_query(self._h, ptr(q), i64(len(q)), ptr(d), ptr(g), ptr(f))
        return d.reshape(shape), g.reshape(*shape, 3), f.reshape(shape)

    def __call__(self, p):
        q, shape = _points(p)
        d = np.empty(len(q))
        core.mesh_query(self._h, ptr(q), i64(len(q)), ptr(d), None, None)
        return d.reshape(shape)

    def gradient(self, p, eps=None):
        return self.query(p)[1]

    def closest(self, p) -> np.ndarray:
        """Nearest surface point."""
        d, g, _ = self.query(p)
        return np.asarray(p, float) - d[..., None] * g

    def to_mesh(self):
        return self

    def mesh(self, voxel=None):
        return self.V, self.F


class BakedSDF(SDF):
    """Trilinear samples: full resolution around the surface, one value per brick corner elsewhere."""

    def __init__(self, origin, size, coarse, index, bricks, bounds):
        self.origin, self.size, self.bounds = np.asarray(origin, float), float(size), np.asarray(bounds, float)
        self.coarse = np.ascontiguousarray(coarse, np.float32)
        self.index = np.ascontiguousarray(index, np.int32)
        self.bricks = np.ascontiguousarray(bricks, np.float32)
        self.dim, self.B = np.array(index.shape, np.int32), self.bricks.shape[-1] - 1

    def __call__(self, p):
        q, shape = _points(p)
        d = np.empty(len(q))
        core.brick_sample(
            *(ptr(self.coarse), ptr(self.index), ptr(self.bricks), ptr(self.dim), C.c_int32(self.B)),
            *(ptr(self.origin), C.c_double(self.size), ptr(q), i64(len(q)), ptr(d)),
        )
        return d.reshape(shape)

    def gradient(self, p, eps=None):
        return super().gradient(p, eps or self.size / self.B / 2)

    def arrays(self) -> dict:
        return {
            "origin": self.origin,
            "size": self.size,
            "coarse": self.coarse,
            "index": self.index,
            "bricks": self.bricks.astype(np.float16),
            "bounds": self.bounds,
        }

    def save_npz(self, path) -> None:
        np.savez_compressed(path, **self.arrays())

    @classmethod
    def load(cls, path: str | Path) -> BakedSDF:
        with np.load(path) as z:
            return cls(**{k: z[k] for k in z.files})
