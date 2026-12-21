"""The primitive shapes."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pytest
from helpers import assert_true_sdf, brute, cloud, on_surface

from benchysdf import MeshSDF, box, capsule, cone, cylinder, implicit, prism, sphere, torus

if TYPE_CHECKING:
    from benchysdf.shapes import Equation

pi, at = np.pi, (1, 2, 3)
SHAPES = {  # with the volume and the size they must have
    "box": (box((4, 6, 8), at), 192, (4, 6, 8)),
    "cube": (box(5), 125, (5, 5, 5)),
    "round box": (box((4, 6, 8), at, rounding=1), 4 * 6 * 8 - (4 - pi) * (2 + 4 + 6) - (8 - 4 / 3 * pi), (4, 6, 8)),
    "sphere": (sphere(4, at), 4 / 3 * pi * 64, (8, 8, 8)),
    "cylinder": (cylinder(4, 6, "x", at), pi * 96, (6, 8, 8)),
    "capsule": (capsule(2, 10, "y", at), pi * 4 * 6 + 4 / 3 * pi * 8, (4, 10, 4)),
    "ball capsule": (capsule(2, 3), 4 / 3 * pi * 8, (4, 4, 4)),
    "cone": (cone(4, 0, 6, "y", at), pi * 32, (8, 6, 8)),
    "cut cone": (cone(2, 5, 6, "z", at), pi * 2 * (4 + 25 + 10), (10, 10, 6)),
    "prism": (
        prism(6, 3, 5, "z", at),
        6 * 9 * np.tan(pi / 6) * 5,
        (12 / np.sqrt(3) * np.cos(pi / 6), 12 / np.sqrt(3), 5),
    ),
    "triangle": (prism(3, 2, 5, "x", at), 3 * 4 * np.tan(pi / 3) * 5, None),
    "torus": (torus(6, 2, "y", at), 2 * pi**2 * 24, (16, 4, 16)),
}


@pytest.mark.parametrize("name", SHAPES)
def test_shapes_are_exact(name: str) -> None:
    s, solid, size = SHAPES[name]
    m = s.to_mesh()
    assert s.exact
    assert_true_sdf(m, 1000)
    p = np.concatenate([cloud(s, 5000), on_surface(m, 2000)])
    np.testing.assert_allclose(s(p), m(p), atol=0.006)
    assert m.volume == pytest.approx(solid, rel=5e-3)
    assert (s.bounds[0] - 1e-9 <= m.bounds[0]).all()
    assert (m.bounds[1] <= s.bounds[1] + 1e-9).all()
    if size:
        np.testing.assert_allclose(np.ptp(m.bounds, axis=0), size, atol=0.01)


@pytest.mark.parametrize("name", SHAPES)
def test_moving_a_shape_keeps_its_formula(name: str) -> None:
    s = SHAPES[name][0]
    moved = s.rotate((1, 2, 3), 40).mirror("y").scale(1.5).translate(5, -3, 2)
    assert moved.exact
    assert not isinstance(moved, MeshSDF)
    m = s.to_mesh().rotate((1, 2, 3), 40).mirror("y").scale(1.5).translate(5, -3, 2)
    p = cloud(m, 5000)
    np.testing.assert_allclose(moved(p), m(p), atol=0.01)
    np.testing.assert_allclose(moved.to_mesh()(p), m(p), atol=1e-9)


def test_moving_any_field_does_not_mesh_it(b: MeshSDF) -> None:
    s = b.hollow(1).union(sphere(9, (20, 0, 20)), smooth=3)
    p = cloud(s, 5000)
    np.testing.assert_allclose(
        s.translate(1, 2, 3).rotate("z", 90)(np.c_[-p[:, 1] - 2, p[:, 0] + 1, p[:, 2] + 3]), s(p), atol=1e-9
    )


def test_a_deformed_shape_keeps_sharp_edges(tmp_path: Path) -> None:
    assert len(box(20).mesh()[1]) == 16
    s = box((10, 10, 30)).twist(3)
    assert s.volume == pytest.approx(3000, rel=2e-3)
    corner = np.array([5, 5, 0]) @ np.eye(3)
    assert abs(s(corner)) < 1e-3  # no rounding at the edge, which passes here untwisted
    assert box((10, 20, 30)).stretch(x=2).to_mesh().volume == pytest.approx(12000)
    assert cone(5, 2, 9).save(tmp_path / "a.3mf")["size_mm"] == pytest.approx([10, 10, 9], abs=0.02)


def test_shapes_refuse_nonsense() -> None:
    for make in (
        lambda: box((1, 0, 1)),
        lambda: box(2, rounding=1.1),
        lambda: sphere(-1),
        lambda: cone(0, 0),
        lambda: prism(2),
        lambda: torus(2, 2),
    ):
        with pytest.raises(ValueError, match=r"must be|needs"):
            make()


# The equations the app offers: their constant is base - k * level for a level from -1 to 1, and the app prints their clamp
# and slope. web/src/lib/ops/shapes.ts reads the same file.
APP = json.loads((Path(__file__).parent.parent / "web/src/lib/ops/equations.json").read_text())


def equation(name: str, level: float) -> Equation:
    e = APP[name]
    expr = re.sub(r"\b(sin|cos)\(", r"np.\1(", e["expr"])
    return eval(f"lambda x, y, z: {expr} + {e['base'] - e['k'] * level}", {"np": np})


@pytest.mark.parametrize("name", APP)
def test_the_app_divides_its_equations_enough(name: str) -> None:
    e = APP[name]
    for level in np.linspace(-1, 1, 9):
        s = implicit(equation(name, level), e["extent"], clamp=e["clamp"])
        assert s.slope <= e["slope"]
        assert 0 < (s(cloud(s, 5000, pad=0)) < 0).mean() < 1


EQUATIONS = {
    "goursat": implicit(equation("goursat", 1), 15, scale=4, clamp=0.1, slope=1.9),
    "gyroid": implicit(equation("gyroid", -0.3), 15, scale=2, clamp=0.3, slope=1.8),
    "decocube": implicit(equation("decocube", 0), 15, scale=8, clamp=0.03, slope=2.3),
    "ball": implicit(lambda x, y, z: x * x + y * y + z * z - 1, 10, scale=8),
}


@pytest.mark.parametrize("name", EQUATIONS)
def test_an_equation_is_close_to_its_distance_and_never_beyond_it(name: str) -> None:
    s = EQUATIONS[name]
    m = s.redistance(0.15)
    q = cloud(s, 300, pad=2)
    np.testing.assert_allclose(m(q), brute(m, q)[0], atol=1e-9)  # the field of the mesh is exact
    near = on_surface(m, 30000) + np.random.default_rng(2).normal(0, 0.5, (30000, 3))
    p = np.concatenate([cloud(s, 60000, pad=2), near])
    d, v = m(p), s(p)
    # Within the meshing error of the true distance, never more: a safe bound. The mesh rounds edges most.
    assert (np.abs(v) <= np.abs(d) + 0.06).all()
    # The mesh misses slivers thinner than a voxel where the surface meets the box, so the sign skips its faces.
    lo, hi = s.bounds
    away = ((p > lo + 0.5) & (p < hi - 0.5)).all(1) | ((p < lo - 0.5) | (p > hi + 0.5)).any(1)
    assert (np.sign(v) == np.sign(d))[(np.abs(d) > 0.1) & away].all()
    # Near the surface it reads as mm, less what slope divided by.
    close = np.abs(d) < 0.3
    assert np.abs(v * s.slope - d)[close].mean() < 0.03


def test_a_ball_as_an_equation() -> None:
    s = EQUATIONS["ball"]
    assert s.mass(voxel=0.2).volume == pytest.approx(4 / 3 * pi * 512, rel=3e-3)
    given = implicit(
        lambda x, y, z: x * x + y * y + z * z - 1, 10, scale=8, gradient=lambda x, y, z: (2 * x, 2 * y, 2 * z)
    )
    p = cloud(s, 2000)
    np.testing.assert_allclose(given(p), s(p), atol=1e-6)


def test_an_equation_is_held_inside_its_bounds() -> None:
    s = implicit(lambda *p: p[2], [(-3, -4, -5), (3, 4, 1)], clamp=10)  # everything below z = 0
    np.testing.assert_allclose(s.bounds, [[-3, -4, -5], [3, 4, 1]])
    assert s(np.array([[0, 0, -2.0], [0, 0, 0.5], [9, 0, -2]])) == pytest.approx([-2, 0.5, 6])
    assert not s.shrunk
    assert s.mass(voxel=0.1).volume == pytest.approx(6 * 8 * 5, rel=5e-3)  # less its rounded edges


def test_an_equation_can_be_offset_and_joined(tmp_path: Path) -> None:
    s = EQUATIONS["gyroid"].intersect(sphere(14)).shell(1).union(sphere(4), smooth=2)
    assert s.save(tmp_path / "gyroid.stl", 0.3)["triangles"] > 1000


def test_an_equation_refuses_nonsense() -> None:
    with pytest.raises(ValueError, match="must be"):
        implicit(lambda *p: p[0], 10, scale=0)
    with pytest.raises(ValueError, match="must be"):
        implicit(lambda *p: p[0], [(0, 0, 0), (1, 0, 1)])
