"""Small helpers and types shared by the field classes and the operations."""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Literal, TypeAlias

import numpy as np

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

AXES = {"x": 0, "y": 1, "z": 2}
Axis = Literal["x", "y", "z"]
Side = Literal["above", "below"]
Lattice = Literal["gyroid", "schwarz_p", "diamond", "neovius", "iwp", "fischer_koch_s", "frd", "split_p", "fcc"]
Ease = Literal["linear", "smooth"] | Callable[[np.ndarray], np.ndarray]
EASE: dict[str, Callable[[np.ndarray], np.ndarray]] = {"linear": lambda t: t, "smooth": lambda t: t * t * (3 - 2 * t)}
Fn: TypeAlias = Callable[[np.ndarray], np.ndarray]
"""A function of (N, 3) points: their distances (N,), or where they move to (N, 3)."""
Span: TypeAlias = tuple[float, float] | None
"""Where along an axis an operation starts and ends; None means the whole shape."""


def points(p: ArrayLike) -> tuple[np.ndarray, tuple[int, ...]]:
    """The points as a contiguous (N, 3) array, and the shape to give results back in."""
    p = np.ascontiguousarray(p, dtype=np.float64)
    if p.shape[-1] != 3:
        raise ValueError(f"points must have shape (..., 3), got {p.shape}")
    return p.reshape(-1, 3), p.shape[:-1]


def easing(e: Ease) -> Fn:
    """The easing function a name stands for, or the function itself."""
    return EASE[e] if isinstance(e, str) else e


def blend(a: np.ndarray, b: np.ndarray, k: float) -> np.ndarray | float:
    """Inigo Quilez's quadratic smooth-min correction: how far to push min(a, b) down."""
    if k <= 0:
        return 0.0
    h = np.maximum(k - np.abs(a - b), 0) / k
    return h * h * k / 4


def side(keep: Side) -> int:
    """+1 to keep what is above a plane, -1 for below."""
    if keep not in ("above", "below"):
        raise ValueError("keep must be 'above' or 'below'")
    return 1 if keep == "above" else -1
