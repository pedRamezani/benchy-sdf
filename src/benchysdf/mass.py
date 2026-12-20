"""What SDF.mass() returns."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import numpy as np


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
