"""Booleans and blends between two shapes, and cuts by a plane."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

from benchysdf import sdf
from benchysdf._util import AXES, Axis, Ease, Side, Span, blend, easing, side

if TYPE_CHECKING:
    from benchysdf.sdf import SDF


class Booleans:
    """Booleans and blends between two shapes, and cuts by a plane."""

    def _pair(self: SDF, other: SDF, smooth: float) -> tuple[SDF, SDF]:
        """Both shapes, in mm if a blend is going to compare their distances."""
        return (sdf.measured(self), sdf.measured(other)) if smooth > 0 else (self, other)

    def __or__(self: SDF, other: SDF) -> sdf.Field:
        return self.union(other)

    def __and__(self: SDF, other: SDF) -> sdf.Field:
        return self.intersect(other)

    def __sub__(self: SDF, other: SDF) -> sdf.Field:
        return self.subtract(other)

    def union(self: SDF, other: SDF, smooth: float = 0.0) -> sdf.Field:
        """Merge. smooth > 0 blends the seam, adding at most smooth / 4 mm. Also written a | b."""
        one, two = self._pair(other, smooth)

        def f(p: np.ndarray) -> np.ndarray:
            a, b = one(p), two(p)
            return np.minimum(a, b) - blend(a, b, smooth)

        lo = np.minimum(self.bounds[0], other.bounds[0]) - smooth / 4
        hi = np.maximum(self.bounds[1], other.bounds[1]) + smooth / 4
        return sdf.Field(f, [lo, hi], shrunk=one.shrunk or two.shrunk)

    def intersect(self: SDF, other: SDF, smooth: float = 0.0) -> sdf.Field:
        """Keep what both share. Also written a & b."""
        one, two = self._pair(other, smooth)

        def f(p: np.ndarray) -> np.ndarray:
            a, b = one(p), two(p)
            return np.maximum(a, b) + blend(a, b, smooth)

        lo, hi = np.maximum(self.bounds[0], other.bounds[0]), np.minimum(self.bounds[1], other.bounds[1])
        return sdf.Field(f, [lo, hi], shrunk=one.shrunk or two.shrunk)

    def subtract(self: SDF, other: SDF, smooth: float = 0.0) -> sdf.Field:
        """Cut `other` away. Also written a - b."""
        one, two = self._pair(other, smooth)

        def f(p: np.ndarray) -> np.ndarray:
            a, b = one(p), -two(p)
            return np.maximum(a, b) + blend(a, b, smooth)

        return sdf.Field(f, self.bounds, shrunk=one.shrunk or two.shrunk)

    def xor(self: SDF, other: SDF) -> sdf.Field:
        """Keep what exactly one of the two covers."""

        def f(p: np.ndarray) -> np.ndarray:
            a, b = self(p), other(p)
            return np.maximum(np.minimum(a, b), -np.maximum(a, b))

        lo, hi = np.minimum(self.bounds[0], other.bounds[0]), np.maximum(self.bounds[1], other.bounds[1])
        return sdf.Field(f, [lo, hi], shrunk=self.shrunk or other.shrunk)

    def cut(self: SDF, axis: Axis = "z", at: float = 0.0, keep: Side = "above") -> sdf.Field:
        """Slice along a plane and keep one side."""
        a, s = AXES[axis], side(keep)
        b = self.bounds.copy()
        b[0 if s > 0 else 1, a] = np.clip(at, *self.bounds[:, a])
        return sdf.Field(lambda p: np.maximum(self(p), s * (at - p[:, a])), b, shrunk=self.shrunk)

    def morph(self: SDF, other: SDF, t: float = 0.5) -> sdf.Field:
        """Blend the two distance fields: 0 is this shape, 1 is the other."""
        lo, hi = np.minimum(self.bounds[0], other.bounds[0]), np.maximum(self.bounds[1], other.bounds[1])
        return sdf.Field(lambda p: (1 - t) * self(p) + t * other(p), [lo, hi], shrunk=self.shrunk or other.shrunk)

    def transition(self: SDF, other: SDF, axis: Axis = "z", span: Span = None, ease: Ease = "smooth") -> sdf.Field:
        """Change from this shape into the other along an axis, between the two `span` positions."""
        a, e = AXES[axis], easing(ease)
        bounds = np.array([np.minimum(self.bounds[0], other.bounds[0]), np.maximum(self.bounds[1], other.bounds[1])])
        lo, hi = bounds[:, a] if span is None else span
        # The moving blend weight adds |difference| * slope to the gradient; divide that out.
        grid = np.stack(np.meshgrid(*np.linspace(*bounds, 24).T, indexing="ij"), -1)
        gap = np.abs(self(grid) - other(grid)).max() + np.linalg.norm((bounds[1] - bounds[0]) / 23)
        t = np.linspace(0, 1, 1001)
        steep = np.abs(np.diff(e(t))).max() * 1000 / (hi - lo)

        def f(p: np.ndarray) -> np.ndarray:
            w = e(np.clip((p[:, a] - lo) / (hi - lo), 0, 1))
            return ((1 - w) * self(p) + w * other(p)) / (1 + gap * steep)

        return sdf.Field(f, bounds, shrunk=True)
