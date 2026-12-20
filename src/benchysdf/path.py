"""Smooth curves through points, with a frame that moves along them without spinning."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from numpy.typing import ArrayLike


class Path:
    """The smoothest curve (natural cubic spline) through the given points, measured in mm along its length.

    Two points make a straight line. The frame (tangent, side, up) starts as level as possible and
    is carried along with the least possible rotation (Wang et al. 2008, double reflection).
    `radius` is its tightest bend. `knots` is how far along the path each point is.
    web/src/lib/path.ts is the same construction.
    """

    def __init__(self, points: ArrayLike, samples: int = 1024) -> None:
        """Run the curve through `points`, sampled at `samples` even steps of length."""
        P = np.asarray(points, float)
        if P.ndim != 2 or P.shape[1] != 3 or len(P) < 2:
            raise ValueError("a path needs at least two (x, y, z) points")
        # Spacing the parameter by the distance between points avoids loops; repeated points add nothing.
        P = P[np.concatenate([[True], np.linalg.norm(np.diff(P, axis=0), axis=1) > 1e-9])]
        n = len(P) - 1
        if n < 1:
            raise ValueError("the path has no length")
        h = np.linalg.norm(np.diff(P, axis=0), axis=1)[:, None]
        # Second derivatives M: continuous at the inner points, zero at both ends.
        A, rhs = np.eye(n + 1), np.zeros((n + 1, 3))
        for j in range(1, n):
            A[j, j - 1 : j + 2] = h[j - 1, 0], 2 * (h[j - 1, 0] + h[j, 0]), h[j, 0]
            rhs[j] = 6 * ((P[j + 1] - P[j]) / h[j] - (P[j] - P[j - 1]) / h[j - 1])
        M = np.linalg.solve(A, rhs)
        t = np.linspace(0, n, 256 * n + 1)
        i = np.minimum(t.astype(int), n - 1)
        v, w = (t - i)[:, None], h[i]
        u = 1 - v
        pos = u * P[i] + v * P[i + 1] + w**2 / 6 * ((u**3 - u) * M[i] + (v**3 - v) * M[i + 1])
        vel = (P[i + 1] - P[i]) / w + w / 6 * ((1 - 3 * u**2) * M[i] + (3 * v**2 - 1) * M[i + 1])
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pos, axis=0), axis=1))])
        self.length = float(s[-1])
        self.knots = s[::256].copy()
        self.s = np.linspace(0, self.length, samples)
        self.position = self._resample(s, pos)
        T = self._resample(s, vel)
        self.tangent = T = T / np.maximum(np.linalg.norm(T, axis=1, keepdims=True), 1e-12)
        self.up = self._carry(self.position, T)
        self.side = np.cross(self.up, T)
        bend = np.linalg.norm(np.diff(T, axis=0), axis=1).max() / (self.s[1] - self.s[0])
        self.radius = float(1 / bend) if bend > 1e-9 else np.inf

    def _resample(self, s: np.ndarray, v: np.ndarray) -> np.ndarray:
        return np.stack([np.interp(self.s, s, v[:, a]) for a in range(3)], 1)

    @staticmethod
    def _carry(X: np.ndarray, T: np.ndarray) -> np.ndarray:
        z = np.array([0.0, 0, 1]) if abs(T[0, 2]) < 0.99 else np.array([-1.0, 0, 0])
        up = np.empty_like(X)
        r = z - (z @ T[0]) * T[0]
        up[0] = r = r / np.linalg.norm(r)
        for i in range(len(X) - 1):
            t = T[i]
            for v in (X[i + 1] - X[i], None):
                w = T[i + 1] - t if v is None else v
                k = w @ w
                if k > 1e-18:
                    r, t = r - 2 * (w @ r) / k * w, t - 2 * (w @ t) / k * w
            r = r - (r @ T[i + 1]) * T[i + 1]
            up[i + 1] = r = r / np.linalg.norm(r)
        return up

    def at(self, s: ArrayLike, what: str = "position") -> np.ndarray:
        """Interpolated position, tangent, side or up at distance s along the path."""
        v = getattr(self, what)
        s = np.asarray(s, float)
        return np.stack([np.interp(s, self.s, v[:, a]) for a in range(3)], -1)
