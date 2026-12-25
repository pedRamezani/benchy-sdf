"""The primitive shapes."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pytest
from helpers import assert_true_sdf, brute, cloud, on_surface

from benchysdf import (
    MeshSDF,
    antiprism,
    box,
    capsule,
    cone,
    cylinder,
    dodecahedron,
    frame,
    icosahedron,
    implicit,
    link,
    octahedron,
    prism,
    pyramid,
    round_cone,
    sector,
    sphere,
    tetrahedron,
    torus,
)

if TYPE_CHECKING:
    from benchysdf.shapes import Equation

pi, at = np.pi, (1, 2, 3)


def _round_cone(r1: float, r2: float, height: float) -> float:
    """Volume of two caps of balls and the cut cone between them."""
    s = (r1 - r2) / (height - r1 - r2)
    cap = lambda r, h: pi * h * h * (3 * r - h) / 3
    a, b = r1 * np.sqrt(1 - s * s), r2 * np.sqrt(1 - s * s)
    wall = (height - r1 - r2) + (r2 - r1) * s  # height of the cut cone
    return cap(r1, r1 * (1 + s)) + pi * wall * (a * a + a * b + b * b) / 3 + cap(r2, r2 * (1 - s))


def _rounded_cylinder(r: float, height: float, k: float) -> float:
    """A cylinder less what rounding its two edges takes off, by Pappus."""
    corner = k * k * (1 - pi / 4)
    return pi * r * r * height - 2 * 2 * pi * ((r - k) * corner + k**3 / 6)


def _edge(name: str, r: float) -> float:
    """The edge of a regular solid whose corners are r from its centre."""
    return (
        r
        * {
            "tetrahedron": np.sqrt(8 / 3),
            "icosahedron": 1 / np.sin(2 * pi / 5),
            "dodecahedron": 4 / (np.sqrt(3) * (1 + np.sqrt(5))),
        }[name]
    )


def _antiprism(sides: int, r: float, height: float) -> float:
    """Volume from the two ends and the section halfway, a polygon with twice the sides."""
    half = pi / sides
    end, middle = r * r * np.tan(half), (r / np.cos(half) * np.cos(half / 2)) ** 2 * np.sin(half)
    return sides * height * (2 * end + 4 * middle) / 6


SHAPES = {  # with the volume and the size they must have
    "box": (box((4, 6, 8), at), 192, (4, 6, 8)),
    "cube": (box(5), 125, (5, 5, 5)),
    "round box": (box((4, 6, 8), at, rounding=1), 4 * 6 * 8 - (4 - pi) * (2 + 4 + 6) - (8 - 4 / 3 * pi), (4, 6, 8)),
    "sphere": (sphere(4, at), 4 / 3 * pi * 64, (8, 8, 8)),
    "cylinder": (cylinder(4, 6, "x", at), pi * 96, (6, 8, 8)),
    "round cylinder": (cylinder(4, 6, "x", at, rounding=1.5), _rounded_cylinder(4, 6, 1.5), (6, 8, 8)),
    "domed cylinder": (cylinder(3, 6, rounding=3), _rounded_cylinder(3, 6, 3), (6, 6, 6)),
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
    "antiprism": (antiprism(5, 3, 5, "y", at), _antiprism(5, 3, 5), None),
    "flat antiprism": (antiprism(8, 6, 1.5), _antiprism(8, 6, 1.5), (12 / np.cos(pi / 8), 12 / np.cos(pi / 8), 1.5)),
    "tall antiprism": (antiprism(3, 2, 12, "x", at), _antiprism(3, 2, 12), None),
    "torus": (torus(6, 2, "y", at), 2 * pi**2 * 24, (16, 4, 16)),
    "frame": (frame((10, 12, 14), 2, at), 8 * 8 + 4 * 4 * (6 + 8 + 10), (10, 12, 14)),
    "thin frame": (frame(20, 1), 8 + 12 * 18, (20, 20, 20)),
    "round cone": (round_cone(4, 2, 14, "y", at), _round_cone(4, 2, 14), (8, 14, 8)),
    "round cone, wide on top": (round_cone(1, 3, 10), _round_cone(3, 1, 10), (6, 6, 10)),
    "link": (link(20, 5, 1.5, "x", at), pi * 1.5**2 * (2 * pi * 5 + 4 * 3.5), (3, 20, 13)),
    "round link": (link(13, 5, 1.5), 2 * pi**2 * 5 * 1.5**2, (13, 13, 3)),
    "octahedron": (octahedron(5, at), 4 / 3 * 125, (10, 10, 10)),
    "pyramid": (pyramid(8, 6, "y", at), 64 * 6 / 3, (8, 6, 8)),
    "arc of a torus": (torus(10, 2, "y", at, angle=90), pi * 4 * 10 * pi / 2 + 4 / 3 * pi * 8, None),
    "torus with a gap": (torus(10, 3, angle=300), pi * 9 * 10 * 5 / 3 * pi + 4 / 3 * pi * 27, None),
    "sector": (sector(10, 60, "x", at), 2 / 3 * pi * 1000 * (1 - np.cos(pi / 6)), None),
    "half a ball": (sector(10, 180), 2 / 3 * pi * 1000, (20, 20, 10)),
    "wide sector": (sector(10, 270), 2 / 3 * pi * 1000 * (1 + np.cos(pi / 4)), (20, 20, 10 + 10 * np.cos(pi / 4))),
    "tetrahedron": (tetrahedron(5, at), _edge("tetrahedron", 5) ** 3 / (6 * np.sqrt(2)), (10 / np.sqrt(3),) * 3),
    "icosahedron": (icosahedron(5), 5 / 12 * (3 + 5**0.5) * _edge("icosahedron", 5) ** 3, None),
    "dodecahedron": (dodecahedron(5, at), (15 + 7 * 5**0.5) / 4 * _edge("dodecahedron", 5) ** 3, None),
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


def test_antiprism_meets_its_relatives() -> None:
    # With three sides and even edges it is an octahedron lying on a face, and its lower end is that of a prism.
    r = 5 / np.sqrt(3) * np.sqrt(2) / 2  # to the middle of a side of an octahedron's face, whose corners are 5 out
    s = antiprism(3, r, 10 / np.sqrt(3))
    p = cloud(s, 5000)
    ends = s.to_mesh().mesh()[0]
    np.testing.assert_allclose(np.linalg.norm(ends, axis=1), 5, atol=1e-9)
    X = np.array([v for v in ends if v[2] > 0]) / 5  # the octahedron's own axes, all at right angles
    np.testing.assert_allclose(X @ X.T, np.eye(3), atol=1e-9)
    np.testing.assert_allclose(s(p), octahedron(5)(p @ X.T), atol=1e-9)
    floor = np.c_[p[:, :2], np.full(len(p), -8.0)]
    under = prism(3, r, 10 / np.sqrt(3))(floor)
    flat = under < 8 - 5 / np.sqrt(3) + 1e-9  # straight below the prism's end
    assert flat.any()
    np.testing.assert_allclose(s(floor)[flat], under[flat], atol=1e-9)


def test_shapes_refuse_nonsense() -> None:
    for make in (
        lambda: box((1, 0, 1)),
        lambda: box(2, rounding=1.1),
        lambda: sphere(-1),
        lambda: cone(0, 0),
        lambda: prism(2),
        lambda: antiprism(2),
        lambda: antiprism(4.5),  # ty: ignore[invalid-argument-type]
        lambda: antiprism(4, 1, 0),
        lambda: torus(2, 2),
        lambda: cylinder(2, 3, rounding=1.6),
        lambda: frame(4, 2),
        lambda: round_cone(2, 1, 4),
        lambda: link(10, 2, 2),
        lambda: link(5, 2, 1),
        lambda: octahedron(0),
        lambda: pyramid(1, -1),
        lambda: torus(5, 1, angle=400),
        lambda: torus(5, 2, angle=340),
        lambda: sector(5, 360),
        lambda: dodecahedron(-2),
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
