"""mass(): volume, weight, centre of mass and inertia."""

from __future__ import annotations

import numpy as np
import pytest
from helpers import solid_box

from benchysdf import MeshSDF, box, sphere
from benchysdf._mesh import rotation


def test_mass_of_a_box_and_a_sphere() -> None:
    m = box((10, 20, 30), center=(1, 2, 3)).mass(density=1)
    assert m.volume == pytest.approx(6000)
    assert m.mass == pytest.approx(6)
    np.testing.assert_allclose(m.center, (1, 2, 3), atol=1e-9)
    np.testing.assert_allclose(m.inertia, solid_box(10, 20, 30, 6), rtol=1e-9)
    np.testing.assert_allclose(m.principal, [650, 500, 250], rtol=1e-9)  # largest first
    s = sphere(10).mass(density=1)
    assert s.inertia[0, 0] == pytest.approx(0.4 * s.mass * 100, rel=1e-3)


def test_mass_turns_with_the_shape(b: MeshSDF) -> None:
    m, R = b.mass(), rotation((1, 2, 3), 40)
    t = b.rotate((1, 2, 3), 40).translate(5, -3, 2).mass()
    assert t.mass == pytest.approx(m.mass, rel=1e-9)
    np.testing.assert_allclose(t.center, R @ m.center + (5, -3, 2), atol=1e-9)
    np.testing.assert_allclose(t.inertia, R @ m.inertia @ R.T, atol=1e-6 * m.principal[0])
    assert m.volume == pytest.approx(b.volume)
    assert (b.bounds[0] < m.center).all()
    assert (m.center < b.bounds[1]).all()
    for i in range(3):  # each principal axis is one: I a = lambda a
        np.testing.assert_allclose(m.inertia @ m.axes[:, i], m.principal[i] * m.axes[:, i], atol=1e-6 * m.principal[0])


def test_mass_of_a_field_is_close() -> None:
    two = sphere(5) | sphere(5, (30, 0, 0))
    m, ball = two.mass(density=1), 4 / 3 * np.pi * 125 / 1000
    assert not two.exact
    assert m.volume == pytest.approx(2000 * ball, rel=2e-3)
    np.testing.assert_allclose(m.center, (15, 0, 0), atol=1e-6)
    own = 2 * 0.4 * ball * 25  # and each ball is 15 mm off the middle
    np.testing.assert_allclose(
        m.inertia, np.diag([own, own + 2 * ball * 225, own + 2 * ball * 225]), rtol=3e-3, atol=1e-3
    )
