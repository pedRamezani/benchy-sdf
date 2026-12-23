"""Offsets, booleans and folds: safe distance bounds, signs and blends."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pytest
from helpers import brute, cloud, on_surface
from scipy.spatial import KDTree
from skimage.measure import marching_cubes

from benchysdf import MeshSDF, benchy_baked, box, cylinder, sphere
from benchysdf._mesh import check_closed, volume
from benchysdf.ops.offsets import _SHEETS

if TYPE_CHECKING:
    from benchysdf._util import Lattice
    from benchysdf.sdf import Field

APP = json.loads((Path(__file__).parent.parent / "web/src/lib/ops/equations.json").read_text())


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
    "lattice fcc": lambda s: s.lattice(8, 1, 1, kind="fcc", smooth=1.5),
    "lattice neovius": lambda s: s.lattice(8, 1, 1, kind="neovius"),
    "lattice frd": lambda s: s.lattice(6, 1.5, 1, kind="frd", smooth=1),
    "ripple": lambda s: s.ripple(0.5, 6),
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


def _rods(p: np.ndarray, cell: float, r: float) -> np.ndarray:
    """Brute force: distance to every face diagonal of the cubes near the points, less the rod radius."""
    c = np.array([[i & 1, i >> 1 & 1, i >> 2] for i in range(8)], float)
    ends = []
    for n in range(3):
        on = c[c[:, n] == 0]  # the four corners of the face across axis n, in the order 00, 10, 01, 11
        ends += [(on[0], on[3]), (on[1], on[2])]
    a0, b0 = (np.array(e) * cell for e in zip(*ends, strict=True))
    shifts = np.stack(np.meshgrid(*[np.arange(-1, 3)] * 3, indexing="ij"), -1).reshape(-1, 1, 3) * cell
    a, b = (a0 + shifts).reshape(-1, 3), (b0 + shifts).reshape(-1, 3)
    base = np.floor(p / cell) * cell
    q = (p - base)[:, None]
    e = b - a
    t = np.clip(np.einsum("nsk,sk->ns", q - a, e) / (e * e).sum(1), 0, 1)
    return np.linalg.norm(q - a - t[..., None] * e, axis=2).min(1) - r


def _components(F: np.ndarray) -> int:
    """Number of separate pieces of a mesh, by passing the smallest vertex number along edges."""
    lab = np.arange(F.max() + 1)
    while True:
        m = lab[F].min(1)
        new = lab.copy()
        np.minimum.at(new, F, m[:, None])
        new = new[new]
        if np.array_equal(new, lab):
            return len(np.unique(lab[np.unique(F)]))
        lab = new


def test_fcc_rods_are_exact_without_smoothing() -> None:
    """smooth=0 is the plain minimum of the rods: exact outside them, as brute force over every rod finds."""
    s = box(200, (0, 0, 0)).lattice(cell=8, wall=0.4, kind="fcc")
    p = np.random.default_rng(3).uniform(-30, 30, (20000, 3))
    np.testing.assert_allclose(s(p), _rods(p, 8, 0.2), atol=1e-9)


def test_without_smoothing_the_skin_is_a_plain_minimum() -> None:
    cube, endless = box(40, (20, 20, 20)), box(1e4)
    p = cloud(cube, 20000)
    d, sheet = cube(p), endless.lattice(10, 1)(p)  # so far inside that only the sheet is left
    np.testing.assert_allclose(cube.lattice(10, 1, 1, smooth=0)(p), np.maximum(d, np.minimum(sheet, -(d + 1))))
    assert cube.lattice(10, 1, 1, smooth=2)(p).min() < sheet.min()  # with smoothing the skin joint grows


SHEETS: dict[Lattice, str] = {
    "gyroid": "gyroid",
    "schwarz_p": "schwarz p",
    "diamond": "diamond",
    "neovius": "neovius",
    "iwp": "i-wp",
}
SHEETS |= {"fischer_koch_s": "fischer-koch s", "frd": "frd", "split_p": "split p"}


@pytest.mark.parametrize("kind", SHEETS)
def test_sheets_are_the_app_equations_and_their_gradients(kind: Lattice) -> None:
    fn = _SHEETS[kind][0]
    expr = re.sub(r"\b(sin|cos)\(", r"np.\1(", APP[SHEETS[kind]]["expr"])
    u = np.random.default_rng(6).uniform(-7, 7, (20000, 3))
    value, grad = fn(u)
    np.testing.assert_allclose(value, eval(f"lambda x, y, z: {expr}", {"np": np})(*u.T), atol=1e-12)
    e = np.eye(3) * 1e-6
    np.testing.assert_allclose(grad, np.stack([fn(u + d)[0] - fn(u - d)[0] for d in e], 1) / 2e-6, atol=1e-7)


@pytest.mark.parametrize("kind", SHEETS)
@pytest.mark.parametrize("wall", [0.3, 1.0, 2.6])
def test_sheets_stay_a_bound(kind: Lattice, wall: float) -> None:
    """Between close pairs of points, for thin walls up to the thickest a sheet of an 8 mm cell gets."""
    s = box(1e4).lattice(cell=8, wall=wall, kind=kind)
    r = np.random.default_rng(7)
    p = r.uniform(0, 8, (300000, 3))
    q = p + r.normal(0, 0.005, p.shape)
    assert (np.abs(s(p) - s(q)) / np.linalg.norm(p - q, axis=1)).max() <= 1


@pytest.mark.parametrize("kind", SHEETS)
def test_sheet_walls_are_about_wall_thick(kind: Lattice) -> None:
    """Points on a wall's surface are about half a wall from the zero surface, as a fine mesh of it finds."""
    cell, wall = 8.0, 1.0
    k = 2 * np.pi / cell
    t = np.linspace(-cell, cell, 161)
    g = np.stack(np.meshgrid(t, t, t, indexing="ij"), -1).reshape(-1, 3)
    mid = marching_cubes(_SHEETS[kind][0](k * g)[0].reshape(161, 161, 161), 0, spacing=(t[1] - t[0],) * 3)[0] - cell
    s = box(1e4).lattice(cell=cell, wall=wall, kind=kind)
    side = on_zero(s, r=np.random.default_rng(8).uniform(-cell / 2, cell / 2, (3000, 3)))
    d = KDTree(mid).query(side)[0]
    # Gyroid, Schwarz P and Diamond stay within 10 %; Neovius and F-RD thin to 0.7 where their surfaces curve most.
    lo, mid, hi = np.percentile(d, [1, 50, 99]) / (wall / 2)
    assert lo > 0.65
    assert 0.85 < mid < 1.15
    assert hi < 1.3


def on_zero(s: Field, r: np.ndarray) -> np.ndarray:
    """Points moved onto the zero surface of s along its gradient."""
    for _ in range(30):
        d = s(r)
        g = np.stack([s(r + e) - s(r - e) for e in np.eye(3) * 1e-4], 1) / 2e-4
        r = r - (d / np.maximum((g * g).sum(1), 1e-12))[:, None] * g
    return r[np.abs(s(r)) < 1e-6]


def test_smoothing_rounds_the_nodes_and_stays_a_bound() -> None:
    sharp = box(200).lattice(cell=8, wall=0.4, kind="fcc")
    soft = box(200).lattice(cell=8, wall=0.4, kind="fcc", smooth=1)
    r = np.random.default_rng(4)
    p = r.uniform(-20, 20, (400000, 3))
    a, b = sharp(p), soft(p)
    assert (b <= a + 1e-12).all()  # it only adds material
    # Halfway along a rod, far from any node, nothing changes; at a node a fillet fills the crotch.
    mid = np.array([[2.0, 2.0, 0.0]]) + [[0.3, -0.3, 0]]
    assert soft(mid) == pytest.approx(sharp(mid))
    crotch = np.array([[0.5, 0.0, 0.0]])  # between the rods leaving a corner at 45 degrees
    assert sharp(crotch)[0] > 0 > soft(crotch)[0]
    # Steepest slope between close pairs of points near the joints: never above 1.
    near = p[np.abs(b) < 1.0]
    q = near + r.normal(0, 0.02, near.shape)
    slope = np.abs(soft(near) - soft(q)) / np.linalg.norm(near - q, axis=1)
    assert slope.max() <= 1 + 1e-6


def test_thin_rounded_rods_mesh_into_one_closed_solid() -> None:
    """0.4 mm rods with rounded nodes inside a 1 mm skin: closed, in one piece, no rod lost, never beyond the mesh."""
    s = box(16, (8, 8, 8)).lattice(cell=8, wall=0.4, skin=1, kind="fcc", smooth=0.6)
    m = s.redistance(0.08)
    check_closed(m.F)
    assert _components(m.F) == 2  # the outside and the one cavity the rods cross: a rod come loose would add one
    p = cloud(s, 200000, pad=0)
    assert volume(m.V, m.F) == pytest.approx((s(p) < 0).mean() * 16**3, rel=0.03)
    # The field never claims more room than there is, as brute force on the mesh measures.
    q = np.concatenate([
        cloud(s, 2000, pad=1),
        on_surface(m, 2000) + np.random.default_rng(5).normal(0, 0.1, (2000, 3)),
    ])
    d, w = brute(m, q)
    v = s(q)
    assert (np.abs(v) <= np.abs(d) + 0.03).all()
    assert (np.sign(v) == np.where(w > 0.5, -1, 1))[np.abs(d) > 0.05].all()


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
