"""Helpers for closed triangle meshes: V is (n, 3) float, F is (m, 3) int."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from numpy.typing import ArrayLike


def check_closed(F: np.ndarray, *, manifold: bool = True) -> None:
    """Raise unless every directed edge appears once and is matched by its reverse.

    manifold=False lets surfaces share an edge, as long as it is used equally often in both directions.
    """
    F = np.asarray(F, np.int64)
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    n = F.max() + 1
    a, b = np.sort(e[:, 0] * n + e[:, 1]), np.sort(e[:, 1] * n + e[:, 0])
    if (manifold and (a[1:] == a[:-1]).any()) or not np.array_equal(a, b):
        raise ValueError("mesh is not a closed, consistently oriented manifold")


def volume(V: np.ndarray, F: np.ndarray) -> float:
    """Enclosed volume, negative if the triangles face inward."""
    v = V[F]
    return float(np.einsum("ij,ij->", v[:, 0], np.cross(v[:, 1], v[:, 2])) / 6)


def moments(V: np.ndarray, F: np.ndarray) -> tuple[float, np.ndarray, np.ndarray]:
    """Volume, first moment and second moment (the integrals of 1, x and x x^T) of the enclosed solid.

    Each triangle and the origin make a tetrahedron, counted with the sign of its orientation (divergence theorem).
    The origin is moved to the middle of the vertices first, so large coordinates do not cost precision.
    """
    o = V.mean(0)
    a, b, c = (V - o)[F].transpose(1, 0, 2)
    det = np.einsum("ij,ij->i", a, np.cross(b, c))
    s = a + b + c
    vol, first = det.sum() / 6, det @ s / 24
    second = np.einsum("i,ij,ik->jk", det, s, s) + sum(np.einsum("i,ij,ik->jk", det, v, v) for v in (a, b, c))
    second /= 120
    # Back to the real origin: x x^T = (y + o)(y + o)^T.
    second += np.outer(first, o) + np.outer(o, first) + vol * np.outer(o, o)
    return float(vol), first + vol * o, second


def rotation(axis: str | ArrayLike, degrees: float) -> np.ndarray:
    """The 3 x 3 matrix that turns by that many degrees about 'x', 'y', 'z' or any direction."""
    a = {"x": (1, 0, 0), "y": (0, 1, 0), "z": (0, 0, 1)}[axis] if isinstance(axis, str) else axis
    a = np.asarray(a, float) / np.linalg.norm(a)
    k = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    t = np.radians(degrees)
    return np.eye(3) + np.sin(t) * k + (1 - np.cos(t)) * k @ k


def subdivide(V: np.ndarray, F: np.ndarray, max_edge: float) -> tuple[np.ndarray, np.ndarray]:
    """Split every edge longer than max_edge at its midpoint until none is left (stays watertight)."""
    while True:
        e = np.sort(F[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2), axis=1)
        key, inv = np.unique(e[:, 0].astype(np.int64) * len(V) + e[:, 1], return_inverse=True)
        u, inv = np.c_[key // len(V), key % len(V)], inv.reshape(-1, 3)
        long = np.linalg.norm(V[u[:, 0]] - V[u[:, 1]], axis=1) > max_edge
        if not long.any():
            return V, F
        mid = np.full(len(u), -1)
        mid[long] = len(V) + np.arange(long.sum())
        V = np.concatenate([V, V[u[long]].mean(1)])
        m = mid[inv]
        cut = m >= 0
        n = cut.sum(1)
        out = [F[n == 0]]
        for k in range(3):  # rotate each triangle into a canonical case
            r = [k, (k + 1) % 3, (k + 2) % 3]
            f, g, c = F[:, r], m[:, r], cut[:, r]
            s = (n == 1) & c[:, 0]
            a, b, d, x = f[s, 0], f[s, 1], f[s, 2], g[s, 0]
            out += [np.c_[a, x, d], np.c_[x, b, d]]
            s = (n == 2) & ~c[:, 2]
            a, b, d, x, y = f[s, 0], f[s, 1], f[s, 2], g[s, 0], g[s, 1]
            out += [np.c_[x, b, y], np.c_[a, x, y], np.c_[a, y, d]]
        s = n == 3
        a, b, d = F[s].T
        x, y, z = m[s].T
        out += [np.c_[a, x, z], np.c_[x, b, y], np.c_[z, y, d], np.c_[x, y, z]]
        F = np.concatenate(out)


def without_folds(V: np.ndarray, W: np.ndarray, F: np.ndarray) -> np.ndarray:
    """Vertices moved from V to W, except where that would tip a triangle over.

    A folded triangle makes the surface cross itself, which slicers report as a defect.
    """

    def normals(P: np.ndarray) -> np.ndarray:
        t = P[F]
        n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
        return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-30)

    before, W = normals(V), W.copy()
    while True:
        tipped = np.einsum("ij,ij->i", before, normals(W)) < 0.5
        move = np.unique(F[tipped])
        move = move[(W[move] != V[move]).any(1)]
        if not len(move):
            return W
        W[move] = V[move]
