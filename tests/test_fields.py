"""Offsets, booleans and folds: safe distance bounds, signs and blends."""

from __future__ import annotations

import numpy as np
import pytest
from helpers import brute, cloud, on_surface

from benchysdf import MeshSDF, benchy_baked, box, cylinder, sphere
from benchysdf._mesh import volume


def test_booleans() -> None:
    s = sphere(5).subtract(box((9, 18, 18), (4.5, 0, 0))).redistance(0.2)
    assert s(np.array([[-2.0, 0, 0], [2.0, 0, 0]])) == pytest.approx([-2, 2], abs=0.02)
    assert volume(s.V, s.F) == pytest.approx(2 / 3 * np.pi * 125, rel=0.01)


def test_baked(b: MeshSDF) -> None:
    k = benchy_baked()
    p = on_surface(b, 100000)
    e = np.abs(k(p))
    assert e.mean() < 0.005
    assert e.max() < 0.125
    p = cloud(b, 200000, pad=5)
    e = np.abs(k(p) - b(p))
    assert e.mean() < 0.03
    assert e.max() < 1.0
    p = cloud(b, 200000, pad=500)  # far beyond the grid: an estimate, good to a few percent
    d = b(p)
    e = np.abs(k(p) - d)
    assert e.mean() < 0.02 * d.mean()
    assert (e < 0.2 * np.maximum(d, 5)).all()


FIELDS = {
    "inflate": lambda s: s.inflate(1),
    "shell": lambda s: s.shell(1),
    "hollow": lambda s: s.hollow(1),
    "lattice": lambda s: s.lattice(8, 1, 1),
    "ripple": lambda s: s.ripple(0.5, 6),
    "knit": lambda s: s.ripple(0.4, 3, "knit"),
    "inflatable": lambda s: s.inflatable(1.5, 12, 0.4, 4, 0.3, seed=2),
    "union": lambda s: s.union(sphere(9, (20, 0, 20)), smooth=4),
    "intersect": lambda s: s.intersect(sphere(20, (0, 0, 20)), smooth=4),
    "subtract": lambda s: s.subtract(sphere(12, (0, 0, 20)), smooth=4),
    "xor": lambda s: s.xor(sphere(12, (0, 0, 20))),
    "cut": lambda s: s.cut("z", 20, "below"),
    "morph": lambda s: s.morph(sphere(20, (0, 0, 20)), 0.5),
    "transition": lambda s: s.transition(box((40, 30, 48), (0, 0, 24)), "x"),
    "elongate": lambda s: s.elongate(x=20, z=5),
    "sweep": lambda s: s.sweep([(0, 0, 0), (25, 12, 0), (50, 0, 15)], step=0.5),
    "symmetrize": lambda s: s.symmetrize("x", 0, "below"),
    "voxelize": lambda s: s.voxelize(2),
    "layer_shift": lambda s: s.layer_shift(3, 2, seed=1),
    "layer_shift x": lambda s: s.layer_shift(4, 3, "x"),
    "voxelize spheres": lambda s: s.voxelize(2.5, scale=1.4, jitter=0.5, seed=1, shape="sphere"),
    "voxelize glitched": lambda s: s.voxelize(2.5, scale=0.8, turn=30, jitter=0.5, seed=4),
}


@pytest.mark.parametrize("name", FIELDS)
def test_field_is_a_safe_bound(b: MeshSDF, name: str) -> None:
    """1-Lipschitz (so it never overestimates distance) and entirely inside its stated bounds."""
    s = FIELDS[name](b)
    assert not s.exact
    r = np.random.default_rng(5)
    p = cloud(s, 60000)
    q = p + r.normal(0, 0.3, p.shape)
    assert (np.abs(s(p) - s(q)) <= np.linalg.norm(p - q, axis=1) * (1 + 1e-6) + 1e-9).all()
    p = cloud(s, 200000)
    inside = p[s(p) < 0]
    assert len(inside) > 100
    assert (inside >= s.bounds[0] - 1e-9).all()
    assert (inside <= s.bounds[1] + 1e-9).all()


@pytest.mark.parametrize("name", FIELDS)
def test_redistance_never_flips_the_sign(b: MeshSDF, name: str) -> None:
    """Compared with the field itself and with the exact winding number."""
    s = FIELDS[name](b)
    m = s.redistance(0.4)
    p = cloud(s, 30000)
    d, v = m(p), s(p)
    # Parts thinner than the voxel may vanish, but nothing more than a voxel from the surface flips.
    assert (np.sign(d) == np.sign(v))[(np.abs(d) > 0.4) & (np.abs(v) > 0.4)].all()
    q = p[:2000]
    q = np.concatenate([q, p[(np.sign(d) != np.sign(v)) & (np.abs(d) > 0.4)]])
    _, w = brute(m, q)
    assert ((w > 0.5) == (m(q) < 0)).all()


def test_sign_survives_self_crossing(b: MeshSDF) -> None:
    """A bend this tight drives bow and stern through each other."""
    s = b.bend(500, max_edge=2)
    p = cloud(s, 3000)
    _, w = brute(s, p)
    assert w.max() > 1.5
    assert ((w > 0.5) == (s(p) < 0)).all()


def test_robust_and_fast_signs_agree(b: MeshSDF) -> None:
    p = cloud(b, 100000)
    np.testing.assert_array_equal(MeshSDF(b.V, b.F, robust=True)(p), b(p))


def test_offset_after_a_shrunk_field_is_in_mm() -> None:
    """Ripple divides its values by a safety factor; inflating by 1 must still add 1 mm."""
    s = box(20).ripple(1.0, 8.0)
    assert s.shrunk
    assert s.cut("z", 0).shrunk
    grown = s.inflate(1.0)
    p = s.redistance(0.2).V[::50]
    np.testing.assert_allclose(grown(p), -1, atol=0.1)


def test_elongate_keeps_the_ends(b: MeshSDF) -> None:
    s = b.elongate(x=20)
    p = cloud(b, 20000)
    c = b.bounds.mean(0)
    p = p[p[:, 0] > c[0]]
    np.testing.assert_allclose(s(p + [10, 0, 0]), b(p), atol=1e-9)


def test_lattice_wall_thickness() -> None:
    s = box(40, (20, 20, 20)).lattice(cell=10, wall=1)
    n = 100
    t = (np.arange(n) + 0.5) * 40 / n
    filled = (s(np.stack(np.meshgrid(t, t, t), -1)) < 0).mean()
    # A gyroid sheet has area 3.0915 per unit cell of side 1.
    assert filled * 10 / 3.0915 == pytest.approx(1, rel=0.12)


def test_double_offsets() -> None:
    cube = box(10, (5, 5, 5))
    r = 2.0
    # Distance from the sharp corner to a sphere-rounded one, good to about one voxel.
    assert cube.round_edges(r, 0.2)(np.zeros((1, 3)))[0] == pytest.approx((np.sqrt(3) - 1) * r, abs=0.25)
    ell = cube.union(box((20, 10, 4), (10, 5, 2))).fill_creases(r, 0.2)
    assert ell(np.array([[10 + 0.3, 5, 4 + 0.3]]))[0] < 0


pi, at = np.pi, (1, 2, 3)


def test_operators_and_nested_pipes(b: MeshSDF) -> None:
    hole = cylinder(6, 60).bend(30).translate(z=20)
    p = cloud(b, 5000)
    np.testing.assert_array_equal((b - hole)(p), b.subtract(hole)(p))
    np.testing.assert_array_equal((b | hole)(p), b.union(hole)(p))
    np.testing.assert_array_equal((b & hole)(p), b.intersect(hole)(p))
    mould = box((70, 40, 56), (0, 0, 24)).subtract(b.inflate(0.2))
    np.testing.assert_array_equal(mould(p) < 0, (box((70, 40, 56), (0, 0, 24))(p) < 0) & (b(p) > 0.2))


def test_blend_reads_mm_after_a_shrunk_field() -> None:
    """The seam must not depend on the safety factor that ripple put into the values."""
    flat, ball = box((20, 20, 10)).ripple(1e-6, 1e-5), sphere(5, (0, 0, 8))
    assert flat.shrunk
    p = np.array([[4.5, 0, 5.2], [5.0, 0, 5.3], [0, 4.8, 5.1]])
    want = box((20, 20, 10)).union(ball, smooth=3)(p)
    np.testing.assert_allclose(flat.union(ball, smooth=3)(p), want, atol=0.05)


def test_voxelize_fills_cells_whose_centre_is_inside(b: MeshSDF) -> None:
    """Every cube is a whole cell: its centre is as deep as half a cell exactly when the boat holds that centre."""
    s = b.voxelize(2)
    p = np.floor(cloud(b, 20000, pad=0) / 2) * 2  # cell centres
    inside = b(p) < 0
    assert inside.sum() > 100
    np.testing.assert_allclose(s(p[inside]), -1, atol=1e-9)
    assert (s(p[~inside]) >= 0).all()


def test_layer_shift_moves_whole_slabs(b: MeshSDF) -> None:
    """Inside one slab the result is the boat moved by a single offset, sideways only."""
    s = b.layer_shift(4, 3, seed=2)
    p = cloud(b, 20000, pad=0)
    p = p[(p[:, 2] > 21) & (p[:, 2] < 23)]  # the middle of the slab from 20 to 24
    d = s(p)
    sign = np.sign(d[np.abs(d) > 0.05])
    offsets = [(x, y) for x in np.linspace(-3, 3, 61) for y in np.linspace(-3, 3, 61)]
    match = max((np.sign(b(p - (x, y, 0)))[np.abs(d) > 0.05] == sign).mean() for x, y in offsets)
    assert match > 0.995
