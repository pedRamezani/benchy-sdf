"""Shared helpers: random points around a shape, brute-force distances, small STL files."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pytest

from benchysdf._native import core, i64, ptr
from benchysdf.export import STL_RECORD

if TYPE_CHECKING:
    from pathlib import Path

    from numpy.typing import ArrayLike

    from benchysdf import SDF, MeshSDF


def cloud(s: SDF, n: int, pad: float = 5, seed: int = 0) -> np.ndarray:
    r = np.random.default_rng(seed)
    return r.uniform(s.bounds[0] - pad, s.bounds[1] + pad, (n, 3))


def on_surface(s: MeshSDF, n: int, seed: int = 0) -> np.ndarray:
    r = np.random.default_rng(seed)
    v = s.V[s.F]
    a = np.linalg.norm(np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), axis=1)
    u, w = np.sqrt(r.random(n)), r.random(n)
    return np.einsum("nk,nkj->nj", np.c_[1 - u, u * (1 - w), u * w], v[r.choice(len(a), n, p=a / a.sum())])


def brute(s: MeshSDF, p: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Distance to every triangle and the winding number, without the core's shortcuts."""
    d, w = np.empty(len(p)), np.empty(len(p))
    core.mesh_brute(s._h, ptr(p), i64(len(p)), ptr(d), ptr(w))  # noqa: SLF001 the handle the core knows the mesh by
    return d, w


def assert_true_sdf(s: MeshSDF, n: int = 3000) -> None:
    """Distance and sign against brute force + winding number, half of the points hugging the surface."""
    near = on_surface(s, n) + np.random.default_rng(1).normal(0, 0.02, (n, 3))
    p = np.concatenate([cloud(s, n), near])
    d, w = brute(s, p)
    assert np.abs(w - np.round(w)).max() < 1e-6  # watertight
    np.testing.assert_allclose(s(p), d, atol=1e-9)


def read_stl(path: Path) -> np.ndarray:
    raw = path.read_bytes()
    n = int(np.frombuffer(raw, "<u4", 1, 80)[0])
    assert len(raw) == 84 + 50 * n
    tri = np.frombuffer(raw, STL_RECORD, n, 84)["v"]
    return tri.astype(float)


def cube_triangles(size: float = 20.0, at: ArrayLike = (0, 0, 0)) -> np.ndarray:
    p = np.array([[i & 1, i >> 1 & 1, i >> 2] for i in range(8)], float) * size + at
    f = [
        [0, 2, 3],
        [0, 3, 1],
        [4, 5, 7],
        [4, 7, 6],
        [0, 1, 5],
        [0, 5, 4],
        [2, 6, 7],
        [2, 7, 3],
        [0, 4, 6],
        [0, 6, 2],
        [1, 3, 7],
        [1, 7, 5],
    ]
    return p[np.array(f)]


def write_stl(path: Path, t: np.ndarray) -> Path:
    rec: np.ndarray[tuple[int], np.dtype[np.void]] = np.zeros(len(t), STL_RECORD)
    rec["v"] = t
    path.write_bytes(b"solid but binary".ljust(80) + np.uint32(len(t)).tobytes() + rec.tobytes())
    return path


INSIDE = np.array([[0, 0, 10.0], [5, -5, 3], [9, 9, 19]])
OUTSIDE = np.array([[0, 0, 21.0], [15, 0, 10], [13, 14, 10]])


def check_cube(s: MeshSDF) -> None:
    np.testing.assert_allclose(s.bounds, [[-10, -10, 0], [10, 10, 20]], atol=1e-4)
    np.testing.assert_allclose(s(INSIDE), [-10, -3, -1], atol=1e-4)
    np.testing.assert_allclose(s(OUTSIDE), [1, 5, 5], atol=1e-4)
    assert s.volume == pytest.approx(8000, rel=1e-5)


def solid_box(a: float, b: float, c: float, m: float) -> np.ndarray:
    """Moments of inertia of a block about its centre."""
    return np.diag([b * b + c * c, a * a + c * c, a * a + b * b]) * m / 12
