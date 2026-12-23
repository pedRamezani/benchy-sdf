"""Fields that stay exact: the boat, its variants, motions and deformations."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pytest
from helpers import assert_true_sdf, cloud, on_surface

from benchysdf import SDF, MeshSDF, Path, benchy, sphere
from benchysdf._mesh import volume

if TYPE_CHECKING:
    from collections.abc import Callable


def test_exact(b: MeshSDF) -> None:
    assert_true_sdf(b, 10000)


def test_eikonal_and_closest(b: MeshSDF) -> None:
    p = cloud(b, 100000)
    _, g, _ = b.query(p)
    np.testing.assert_allclose(np.linalg.norm(g, axis=1), 1, atol=1e-9)
    assert np.abs(b(b.closest(p))).max() < 1e-9
    q = cloud(b, 100000, seed=3)
    assert (np.abs(b(p) - b(q)) <= np.linalg.norm(p - q, axis=1) + 1e-9).all()
    far = cloud(b, 1000, pad=1000)
    assert np.isfinite(b(far)).all()


DEFORMS: dict[str, Callable[[MeshSDF], SDF]] = {
    "stretch": lambda s: s.stretch(1.3, 0.8, 1.6),
    "mirror": lambda s: s.stretch(x=-1),
    "rotate": lambda s: s.rotate((1, 2, 3), 40),
    "twist": lambda s: s.twist(1.5),
    "bend": lambda s: s.bend(60),
    "taper": lambda s: s.taper(0.5),
    "melt": lambda s: s.melt(0.35, 0.5, 0.8, seed=2),
    "bend_linear": lambda s: s.bend_linear(x=10, y=5),
    "bend_radial": lambda s: s.bend_radial(8),
    "repeat": lambda s: s.repeat(2, 2),
    "wave": lambda s: s.wave("x", "y", 3, 25),
    "follow": lambda s: s.follow([(-30, 0, 0), (-10, 3, 0), (10, 10, 2), (30, 22, 6)]),
    "follow_even": lambda s: s.follow([(-30, 0, 0), (-10, 3, 0), (10, 10, 2), (30, 22, 18)], pin=False),
}


@pytest.mark.parametrize("fn", DEFORMS.values(), ids=DEFORMS.keys())
def test_deformed_is_still_exact(b: MeshSDF, fn: Callable[[MeshSDF], SDF]) -> None:
    s = fn(b)
    assert isinstance(s, MeshSDF)
    assert s.exact
    assert_true_sdf(s, 1000)


def test_rigid_matches_domain_transform(b: MeshSDF) -> None:
    p = cloud(b, 20000)
    np.testing.assert_allclose(
        b.rotate("z", 90).translate(1, 2, 3).scale(2)(2 * (np.c_[-p[:, 1], p[:, 0], p[:, 2]] + [1, 2, 3])),
        2 * b(p),
        atol=1e-9,
    )


def test_wave_preserves_volume_and_sections(b: MeshSDF) -> None:
    s = b.wave("x", "z", 4, 30, phase=40)
    assert s.volume == pytest.approx(b.volume, rel=1e-3)
    p = cloud(b, 20000)
    shift = 4 * np.sin(2 * np.pi / 30 * p[:, 0] + np.radians(40))
    far = np.abs(b(p)) > 0.1
    np.testing.assert_array_equal(np.sign(s(p + shift[:, None] * [0, 0, 1]))[far], np.sign(b(p))[far])
    with pytest.raises(ValueError, match="another"):
        b.wave("x", "x")


def test_follow_straight_path_changes_nothing(b: MeshSDF) -> None:
    lo, hi = b.bounds[:, 0]
    p = cloud(b, 5000)
    np.testing.assert_allclose(b.follow([(lo, 0, 0), (hi, 0, 0)])(p), b(p), atol=1e-6)


def test_pinned_follow_stretches_only_beside_the_moved_point(b: MeshSDF) -> None:
    lo, hi = b.bounds[:, 0]
    w = hi - lo
    path = [(lo, 0, 0), (lo + w / 3, 0, 0), (lo + 2 * w / 3, 0, 0), (hi + 30, 0, 0)]
    p = cloud(b, 20000)
    stern = (p[:, 0] < lo + w / 2) & (np.abs(b(p)) > 0.1)
    np.testing.assert_array_equal(np.sign(b.follow(path)(p))[stern], np.sign(b(p))[stern])
    # Unpinned, the whole length stretches to the longer path, the stern too.
    assert (np.sign(b.follow(path, pin=False)(p))[stern] != np.sign(b(p))[stern]).any()
    assert b.follow(path).bounds[1, 0] == pytest.approx(hi + 30, abs=0.5)


def test_path_knows_where_its_points_are() -> None:
    c = Path([(0, 0, 0), (10, 0, 0), (10, 10, 0)])
    np.testing.assert_allclose(c.knots[[0, -1]], [0, c.length])
    assert len(c.knots) == 3
    assert 0 < c.knots[1] < c.length
    np.testing.assert_allclose(c.at(c.knots[1]), [10, 0, 0], atol=0.05)


def test_path_passes_through_its_points_with_a_square_frame() -> None:
    pts = np.array([(0, 0, 0), (10, 5, 0), (20, -5, 8), (25, 0, 30)], float)
    c = Path(pts)
    for q in pts:
        assert np.linalg.norm(c.position - q, axis=1).min() < 0.05
    frame = np.stack([c.tangent, c.side, c.up], 1)
    np.testing.assert_allclose(frame @ frame.transpose(0, 2, 1), np.broadcast_to(np.eye(3), frame.shape), atol=1e-6)
    np.testing.assert_allclose(np.linalg.det(frame), 1, atol=1e-6)


def test_sweep_of_a_sphere_is_a_capsule() -> None:
    s = sphere(5).sweep([(0, 0, 0), (20, 0, 0)])
    p = cloud(s, 20000)
    axis = np.c_[np.clip(p[:, 0], 0, 20), np.zeros((len(p), 2))]
    true = np.linalg.norm(p - axis, axis=1) - 5
    near = np.abs(true) < 1
    np.testing.assert_allclose(s(p)[near], true[near], atol=0.01)


def test_variants(b: MeshSDF) -> None:
    plain, solid, both = benchy(text=False), benchy(filled=True), benchy(text=False, filled=True)
    assert_true_sdf(plain, 1000)
    assert_true_sdf(solid, 1000)
    assert_true_sdf(both, 1000)
    # The print under the hull is recessed to z = 0.3; without text that is solid plastic.
    letters = on_surface(b, 400000)
    letters = letters[np.abs(letters[:, 2] - 0.3) < 1e-6]
    assert len(letters) > 100
    assert (plain(letters) < -0.05).all()
    assert (both(letters) < -0.05).all()
    # Cabin, cargo box and chimney are air in the original and deep inside the filled one.
    voids = np.array([[2, 0, 25], [-12, 0, 12], [-4, 0, 42]], float)
    assert (b(voids) > 1).all()
    assert (plain(voids) > 1).all()
    assert (solid(voids) < -1).all()
    assert (both(voids) < -1).all()


def test_twist_preserves_volume(b: MeshSDF) -> None:
    s = b.twist(1.5)
    assert volume(s.V, s.F) == pytest.approx(volume(b.V, b.F), rel=1e-3)


def test_redistance(b: MeshSDF) -> None:
    f = b.inflate(0.5)
    s = f.redistance(0.25)
    assert_true_sdf(s, 1000)
    p = cloud(b, 50000)
    p = p[f(p) > 0]  # inflate is exact outside
    assert np.abs(s(p) - f(p)).max() < 0.25
    assert np.abs(s(p) - f(p)).mean() < 0.005
