"""The primitive shapes."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pytest
from helpers import assert_true_sdf, cloud, on_surface

from benchysdf import MeshSDF, box, capsule, cone, cylinder, prism, sphere, torus

if TYPE_CHECKING:
    from pathlib import Path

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
