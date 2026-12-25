"""Shapes from GLSL: the subset runs as the GPU would, refuses what the app refuses, and stays a safe bound."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pytest
from helpers import cloud

from benchysdf import box, glsl, sphere
from benchysdf._glsl import LIMIT, GLSLError, Program

if TYPE_CHECKING:
    from collections.abc import Callable

ANTIPRISM = (Path(__file__).parent / "glsl/antiprism.glsl").read_text()
P = np.random.default_rng(0).uniform(-2, 2, (3000, 3))


def _antiprism(p: np.ndarray, n: int = 6, r: float = 1, h: float = 1) -> np.ndarray:
    """The same planes as tests/glsl/antiprism.glsl, in NumPy."""
    ring = [r * np.array([np.cos(a), np.sin(a), 0]) for a in 2 * np.pi * np.arange(n) / n]
    top = [r * np.array([np.cos(a), np.sin(a), 0]) + [0, 0, h] for a in 2 * np.pi * (np.arange(n) + 0.5) / n]
    d = np.maximum(-p[:, 2], p[:, 2] - h)
    for i in range(n):
        j = (i + 1) % n
        for a, b, c in ((ring[i], ring[j], top[i]), (top[i], ring[j], top[j])):
            normal = np.cross(b - a, c - a)
            normal /= np.linalg.norm(normal) * (1 if normal @ ([0, 0, h / 2] - a) < 0 else -1)
            d = np.maximum(d, (p - a) @ normal)
    return d


def test_the_antiprism_from_issue_1() -> None:
    np.testing.assert_allclose(Program(ANTIPRISM)(P), _antiprism(P), atol=1e-12)


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("float map(vec3 p) { return length(p) - 1.; }", lambda p: np.linalg.norm(p, axis=1) - 1),
        # A return, a break and a continue that hold for some points only.
        (
            """float map(vec3 p) {
                if (p.x > 0.) return p.x;
                float s = 0.;
                for (int i = 0; i < 4; i++) { if (p.y < float(i) - 1.) break; if (i == 1) continue; s += 1.; }
                return -s;
            }""",
            lambda p: np.where(p[:, 0] > 0, p[:, 0], -np.sum([np.all([p[:, 1] >= k - 1 for k in range(i + 1)], 0) for i in (0, 2, 3)], 0)),
        ),
        # Columns of a matrix, swizzles on both sides, a const array and a #define.
        (
            """#define TURN 0.5
            mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
            const vec2 K[2] = vec2[2](vec2(1, 2), vec2(3, 4));
            float map(vec3 p) { p.yx = rot(TURN) * p.yx; return dot(p.xy, K[1]) + p.z * K[0].y; }""",
            lambda p: (
                (np.cos(0.5) * p[:, 1] - np.sin(0.5) * p[:, 0]) * 4
                + (np.sin(0.5) * p[:, 1] + np.cos(0.5) * p[:, 0]) * 3
                + p[:, 2] * 2
            ),
        ),
        ("float map(vec3 p) { int k = 7 / 2 + 7 % 3; return p.x > 0. ? float(k) : mod(p.y, 1.5); }",
         lambda p: np.where(p[:, 0] > 0, 4.0, p[:, 1] - 1.5 * np.floor(p[:, 1] / 1.5))),
        ("float map(vec3 p) { vec3 q = abs(p) - vec3(1, .5, .25); return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }",
         box((2, 1, 0.5))),
    ],
)  # fmt: skip
def test_runs_like_glsl(code: str, expected: Callable[[np.ndarray], np.ndarray]) -> None:
    np.testing.assert_allclose(Program(code)(P), expected(P), atol=1e-12)


# The app checks the same list in web/tests/ops.test.ts. Only Python finds a missing part such as p.w, which the
# app leaves to the GPU's compiler.
REFUSED = [
    *json.loads((Path(__file__).parent / "glsl/refused.json").read_text()),
    ["float map(vec3 p) { return p.w; }", ".w"],
]


@pytest.mark.parametrize(("code", "says"), REFUSED)
def test_refuses_what_the_app_refuses(code: str, says: str) -> None:
    with pytest.raises(GLSLError, match=re.escape(says)):
        Program(code)(P)


def test_loops_stop_after_the_limit_like_the_shader() -> None:
    code = "float map(vec3 p) { float n = 0.; for (int i = 0; i < 100; i++) for (int j = 0; j < 100; j++) n += 1.; return n; }"
    with pytest.warns(UserWarning, match="loop steps"):
        n = Program(code)(P[:3])
    # The outer loop's steps count too: 40 full rounds take 4040, the 41st gets 55 inner steps, then both stop.
    assert LIMIT == 4096
    assert n[0] == 40 * 100 + 55


def test_shape_is_clipped_to_its_bounds_and_divided_by_its_slope() -> None:
    s = glsl("float map(vec3 p) { return length(p) - 1.; }", 2)
    assert s.slope == 1
    p = cloud(s, 5000, pad=0)
    np.testing.assert_allclose(s(p), sphere(1)(p))
    steep = glsl("float map(vec3 p) { return 3. * (length(p) - 1.); }", 2)
    assert 2.9 < steep.slope < 3.4
    assert steep.shrunk
    np.testing.assert_allclose(steep(p), np.maximum(3 * sphere(1)(p), box(4)(p)) / steep.slope)
    np.testing.assert_allclose(glsl("float map(vec3 p) { return -1.; }", 2)(p), np.maximum(box(4)(p), -1))
    assert glsl("float map(vec3 p) { return 3. * p.x; }", 2, slope=5).slope == 5


def test_antiprism_meshes_closed(tmp_path: Path) -> None:
    s = glsl(ANTIPRISM, [[-1.2, -1.2, -0.2], [1.2, 1.2, 1.2]])
    assert s.slope == 1  # its planes are measured in mm already
    assert s.save(tmp_path / "antiprism.stl", 0.05)["triangles"] > 100
