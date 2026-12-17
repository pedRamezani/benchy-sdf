"""Small helpers and types shared by the field classes and the operations."""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

import numpy as np

AXES = {"x": 0, "y": 1, "z": 2}
Axis = Literal["x", "y", "z"]
Side = Literal["above", "below"]
Ease = Literal["linear", "smooth"] | Callable[[np.ndarray], np.ndarray]
EASE: dict[str, Callable] = {"linear": lambda t: t, "smooth": lambda t: t * t * (3 - 2 * t)}


def points(p):
    p = np.ascontiguousarray(p, dtype=np.float64)
    if p.shape[-1] != 3:
        raise ValueError(f"points must have shape (..., 3), got {p.shape}")
    return p.reshape(-1, 3), p.shape[:-1]


def easing(e):
    return EASE[e] if isinstance(e, str) else e


def blend(a, b, k):
    """iq's quadratic smooth-min correction: how far to push min(a, b) down."""
    if k <= 0:
        return 0.0
    h = np.maximum(k - np.abs(a - b), 0) / k
    return h * h * k / 4


def side(keep):
    if keep not in ("above", "below"):
        raise ValueError("keep must be 'above' or 'below'")
    return 1 if keep == "above" else -1
