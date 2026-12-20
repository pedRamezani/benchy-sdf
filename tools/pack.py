"""Compresses sampled distances for the web. web/src/lib/data.ts reads them back.

Distances are whole numbers of UNIT. Every second sample is predicted as the average of its two
neighbours along one axis, then the gaps in between, and so on. A distance field is almost straight
lines, so the prediction is nearly always right and what is left to store is mostly zeros.
Far from the surface, where nobody can see it, the error may be a few units.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

UNIT = 0.002  # mm
BAND = 150  # exact within this many units of the surface
FAR = 8  # units between allowed values beyond it
ESCAPE = -128  # marks a residual that does not fit in one byte and is stored in full elsewhere


def step(pred: np.ndarray) -> np.ndarray:
    return np.where(np.abs(pred) < BAND, 1, FAR)


def encode(
    samples: ArrayLike, stride: int, known: np.ndarray | None = None, reference: ArrayLike = 0
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """samples: ints (n, x, y, z). Samples at multiples of `stride` are `known`, or stored in full.

    reference: ints of the same shape that only help to decide what is near the surface.
    Returns (int8 residuals, int16 escapes, the samples as they will be read back).
    """
    a = np.asarray(samples, np.int32)
    ref = np.broadcast_to(reference, a.shape)
    out = np.zeros_like(a)
    s = (slice(None), *[slice(None, None, stride)] * 3)
    residuals = [np.zeros(0, np.int32)]
    if known is None:
        residuals.append(a[s].ravel())
        out[s] = a[s]
    else:
        out[s] = known
    h = stride // 2
    while h:
        for axis in (1, 2, 3):
            at = [np.arange(0, m, h if 0 < i < axis else 2 * h if i else 1) for i, m in enumerate(a.shape)]
            at[axis] = np.arange(h, a.shape[axis], 2 * h)
            low, high = list(at), list(at)
            low[axis] = at[axis] - h
            high[axis] = np.where(at[axis] + h < a.shape[axis], at[axis] + h, at[axis] - h)
            here = np.ix_(*at)
            pred = (out[np.ix_(*low)] + out[np.ix_(*high)]) >> 1
            q = step(pred + ref[here])
            r = (2 * (a[here] - pred) + q) // (2 * q)
            out[here] = pred + r * q
            residuals.append(r.ravel())
        h //= 2
    r = np.concatenate(residuals)
    big = (r <= ESCAPE) | (r > 127)
    if np.abs(r).max() > 32767:
        raise ValueError("a distance is too large to store")
    return np.where(big, ESCAPE, r).astype(np.int8), r[big].astype(np.int16), out
