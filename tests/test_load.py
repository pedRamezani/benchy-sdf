"""load(): reading, repairing and wrapping STL files."""

from __future__ import annotations

import pathlib
from pathlib import Path

import numpy as np
import pytest
from helpers import (
    assert_true_sdf,
    check_cube,
    cube_triangles,
    write_stl,
)

import benchysdf
from benchysdf import MeshSDF, sphere
from benchysdf.export import stl_bytes


def test_load_binary_and_ascii(tmp_path: Path) -> None:
    t = cube_triangles(at=(100, 50, 7))
    path = write_stl(tmp_path / "a.stl", t)
    check_cube(benchysdf.load(path))
    np.testing.assert_allclose(benchysdf.load(path, on_bed=False).bounds, [[100, 50, 7], [120, 70, 27]])
    lines = ["solid x"]
    for f in t:
        lines += [
            "facet normal 0 0 0",
            "outer loop",
            *("vertex " + " ".join(f"{x:.6e}" for x in v) for v in f),
            "endloop",
            "endfacet",
        ]
    (tmp_path / "b.stl").write_text("\n".join([*lines, "endsolid x"]))
    check_cube(benchysdf.load(tmp_path / "b.stl"))


def test_load_reads_back_what_save_wrote(b: MeshSDF, tmp_path: Path) -> None:
    b.save(tmp_path / "boat.stl")
    again = benchysdf.load(tmp_path / "boat.stl")
    p = np.random.default_rng(0).uniform(again.bounds[0] - 5, again.bounds[1] + 5, (5000, 3))
    shift = [*b.bounds.mean(0)[:2], b.bounds[0][2]]
    np.testing.assert_allclose(again(p), b(p + shift), atol=1e-4)


@pytest.mark.parametrize("what", ["hole", "flipped", "inside out", "copies", "gap", "split edge"])
def test_load_repairs(tmp_path: Path, what: str) -> None:
    t = cube_triangles()
    warns = what in ("hole", "flipped")
    if what == "hole":
        t = t[1:]
    elif what == "flipped":
        t[[2, 7]] = t[[2, 7]][:, ::-1]
    elif what == "inside out":
        t = t[:, ::-1]
    elif what == "copies":
        t = np.concatenate([t, t[:2], t[3:4], t[3:4, ::-1], t[3:4]])
    elif what == "gap":
        t[5] += 5e-5
    else:  # one of two neighbours is cut at the middle of their common edge
        a, m, c = t[0], t[0][[0, 1]].mean(0), t[0][2]
        t = np.concatenate([t[1:], [[a[0], m, c], [m, a[1], c]]])
    path = write_stl(tmp_path / "a.stl", t)
    if warns:
        with pytest.warns(UserWarning, match="repaired the mesh"):
            check_cube(benchysdf.load(path))
    else:
        check_cube(benchysdf.load(path))


@pytest.mark.parametrize(
    ("parts", "volume"),  # size, position, whether it is inside out
    [
        ([(4, 0, False), (4, 10, True)], 128),  # a mirrored copy
        ([(10, 0, False), (4, 3, True)], 936),  # a cavity is meant to face the other way
        ([(10, 0, False), (6, 2, True), (2, 4, False)], 792),  # something loose inside a cavity
        ([(12, 20, False), (10, 0, True), (4, 3, False)], 2664),  # a part turns together with its cavity
        ([(10, 0, True), (4, 3, False)], 936),
        ([(10, 0, False), (4, 3, False)], 1064),  # a part buried in another
    ],
)
@pytest.mark.filterwarnings("ignore:repaired the mesh")
def test_load_turns_parts_that_are_inside_out(
    tmp_path: Path, parts: list[tuple[float, float, bool]], volume: float
) -> None:
    t = np.concatenate([cube_triangles(size, at)[:, :: -1 if turn else 1] for size, at, turn in parts])
    assert benchysdf.load(write_stl(tmp_path / "a.stl", t)).volume == pytest.approx(volume)


def test_load_overlapping_and_touching_parts(tmp_path: Path) -> None:
    two = np.concatenate([cube_triangles(), cube_triangles(at=(10, 0, 0)), cube_triangles(at=(30, 20, 0))])
    s = benchysdf.load(write_stl(tmp_path / "a.stl", two), on_bed=False)
    assert (s([[5, 5, 5], [15, 5, 5], [25, 5, 5], [40, 30, 5]]) < 0).all()
    assert (s([[-1, 5, 5], [31, 5, 5], [20, 30, 5]]) > 0).all()
    # The hidden walls at x = 10 and x = 20 go away when it is measured again.
    assert s([15, 10, 10]) == pytest.approx(-5)
    assert s.inflate(0).redistance(0.5)([15, 5, 10]) == pytest.approx(-5, abs=0.1)
    assert s.inflate(0).redistance(0.5)([19, 10, 10]) == pytest.approx(-10, abs=0.5)
    s.twist(2).save(tmp_path / "b.stl")


def test_load_keeps_a_wall_that_two_parts_share(tmp_path: Path) -> None:
    box = cube_triangles()
    roof = np.array([[0, 0, 20], [20, 0, 20], [0, 20, 20], [20, 20, 20.0]])
    # A pyramid hangs inside the box, and both bring the same two triangles at the top.
    sides = lambda tip: np.array([[roof[a], roof[b], tip] for a, b in ((0, 1), (1, 3), (3, 2), (2, 0))])
    inner = np.concatenate([box[2:4], sides([10, 10, 10.0])[:, ::-1]])
    s = benchysdf.load(write_stl(tmp_path / "a.stl", np.concatenate([box, inner])), on_bed=False)
    assert s.volume == pytest.approx(8000 + 4000 / 3)
    assert (s([[10, 10, 5], [10, 10, 15], [2, 10, 12]]) < 0).all()


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"", "not an STL"),
        (b"hello", "not an STL"),
        (b"solid x\nvertex 1 2\nvertex nope", "damaged"),
        (cube_triangles()[4:], "open surface"),
        (cube_triangles() * [1, 1, 0], "no volume"),
        (cube_triangles() * np.nan, "damaged"),
    ],
)
def test_load_refuses(tmp_path: Path, data: bytes | np.ndarray, message: str) -> None:
    path = tmp_path / "a.stl"
    path.write_bytes(data) if isinstance(data, bytes) else write_stl(path, data)
    with pytest.raises(ValueError, match=message):
        benchysdf.load(path)


def test_load_original_stl_matches_the_cad_model(b: MeshSDF, tmp_path: Path) -> None:
    s = benchysdf.load(pathlib.Path(__file__).parent.parent / "models" / "3dbenchy.stl")
    p = np.random.default_rng(1).uniform(s.bounds[0] - 5, s.bounds[1] + 5, (5000, 3))
    np.testing.assert_allclose(s(p), b(p + [*b.bounds.mean(0)[:2], 0]), atol=0.03)
    for name in ("a.stl", "a.3mf"):
        assert s.stretch(z=1.5).save(tmp_path / name)["size_mm"][2] == 72


def test_wrap_closes_any_triangles(tmp_path: Path) -> None:
    V, F = sphere(10).mesh()
    left = F[V[F].mean(1)[:, 2] < 4]  # the top third torn away
    (tmp_path / "torn.stl").write_bytes(stl_bytes(V, left))
    with pytest.raises(ValueError, match="wrap="):
        benchysdf.load(tmp_path / "torn.stl")
    cup = benchysdf.load(tmp_path / "torn.stl", wrap=0.2)
    assert_true_sdf(cup, 1000)
    # Too large to close, so the opening stays: a cup with walls of twice the skin.
    area = 2 * np.pi * 10 * (10 + 4)  # of the part of the ball that is left
    assert cup.volume == pytest.approx(area * 0.4, rel=0.05)
    np.testing.assert_allclose(np.ptp(cup.bounds, axis=0), [20.4, 20.4, V[left][..., 2].max() + 10.4], atol=0.01)
    # A closed solid only gets the skin outside, and comes out filled.
    whole = tmp_path / "ball.stl"
    whole.write_bytes(stl_bytes(V, F))
    ball = benchysdf.load(whole, wrap=0.2)
    assert ball.volume == pytest.approx(4 / 3 * np.pi * 10.2**3, rel=2e-3)
    assert abs(ball([[0, 0, 10.2]])[0] + 10.2) < 0.01  # filled; load() put it on the bed
