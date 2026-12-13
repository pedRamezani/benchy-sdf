"""Primitive shapes to combine with. All are exact."""

from __future__ import annotations

import numpy as np

from benchysdf.sdf import AXES, Axis, Field


def _exact(fn, bounds) -> Field:
    f = Field(fn, bounds)
    f.exact = True
    return f


def _local(p, center, axis):
    """(distance from the axis, position along it), both relative to center."""
    q = p - np.asarray(center, float)
    a = AXES[axis]
    return np.linalg.norm(np.delete(q, a, axis=1), axis=1), q[:, a]


def _round_bounds(center, axis, radius, half):
    h = np.full(3, float(radius))
    h[AXES[axis]] = half
    return [np.asarray(center, float) - h, np.asarray(center, float) + h]


def sphere(center=(0, 0, 0), radius=1.0) -> Field:
    c = np.asarray(center, float)
    return _exact(lambda p: np.linalg.norm(p - c, axis=1) - radius, [c - radius, c + radius])


def box(lo, hi) -> Field:
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)

    def f(p):
        q = np.abs(p - (lo + hi) / 2) - (hi - lo) / 2
        return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0)

    return _exact(f, [lo, hi])


def cylinder(center=(0, 0, 0), radius=1.0, height=2.0, axis: Axis = "z") -> Field:
    def f(p):
        r, h = _local(p, center, axis)
        q = np.c_[r - radius, np.abs(h) - height / 2]
        return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0)

    return _exact(f, _round_bounds(center, axis, radius, height / 2))


def torus(center=(0, 0, 0), radius=5.0, tube=1.0, axis: Axis = "z") -> Field:
    def f(p):
        r, h = _local(p, center, axis)
        return np.hypot(r - radius, h) - tube

    return _exact(f, _round_bounds(center, axis, radius + tube, tube))
