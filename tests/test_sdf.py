import pathlib
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
import pytest

import benchysdf
from benchysdf import MeshSDF, Path, benchy, benchy_baked, box, capsule, cone, cylinder, prism, sphere, torus
from benchysdf._mesh import check_closed, rotation, volume
from benchysdf._native import core, i64, ptr


@pytest.fixture(scope="module")
def b():
    return benchy()


def cloud(s, n, pad=5, seed=0):
    r = np.random.default_rng(seed)
    return r.uniform(s.bounds[0] - pad, s.bounds[1] + pad, (n, 3))


def on_surface(s, n, seed=0):
    r = np.random.default_rng(seed)
    v = s.V[s.F]
    a = np.linalg.norm(np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), axis=1)
    u, w = np.sqrt(r.random(n)), r.random(n)
    return np.einsum("nk,nkj->nj", np.c_[1 - u, u * (1 - w), u * w], v[r.choice(len(a), n, p=a / a.sum())])


def brute(s, p):
    d, w = np.empty(len(p)), np.empty(len(p))
    core.mesh_brute(s._h, ptr(p), i64(len(p)), ptr(d), ptr(w))
    return d, w


def assert_true_sdf(s, n=3000):
    """Distance and sign against brute force + winding number, half of the points hugging the surface."""
    near = on_surface(s, n) + np.random.default_rng(1).normal(0, 0.02, (n, 3))
    p = np.concatenate([cloud(s, n), near])
    d, w = brute(s, p)
    assert np.abs(w - np.round(w)).max() < 1e-6  # watertight
    np.testing.assert_allclose(s(p), d, atol=1e-9)


def test_exact(b):
    assert_true_sdf(b, 10000)


def test_eikonal_and_closest(b):
    p = cloud(b, 100000)
    _, g, _ = b.query(p)
    np.testing.assert_allclose(np.linalg.norm(g, axis=1), 1, atol=1e-9)
    assert np.abs(b(b.closest(p))).max() < 1e-9
    q = cloud(b, 100000, seed=3)
    assert (np.abs(b(p) - b(q)) <= np.linalg.norm(p - q, axis=1) + 1e-9).all()
    far = cloud(b, 1000, pad=1000)
    assert np.isfinite(b(far)).all()


@pytest.mark.parametrize(
    "name,fn",
    {
        "stretch": lambda s: s.stretch(1.3, 0.8, 1.6),
        "mirror": lambda s: s.stretch(x=-1),
        "rotate": lambda s: s.rotate((1, 2, 3), 40),
        "twist": lambda s: s.twist(1.5),
        "bend": lambda s: s.bend(60),
        "taper": lambda s: s.taper(0.5),
        "bend_linear": lambda s: s.bend_linear(x=10, y=5),
        "bend_radial": lambda s: s.bend_radial(8),
        "repeat": lambda s: s.repeat(2, 2),
        "wave": lambda s: s.wave("x", "y", 3, 25),
        "follow": lambda s: s.follow([(-30, 0, 0), (-10, 3, 0), (10, 10, 2), (30, 22, 6)]),
    }.items(),
)
def test_deformed_is_still_exact(b, name, fn):
    s = fn(b)
    assert s.exact
    assert_true_sdf(s, 1000)


def test_rigid_matches_domain_transform(b):
    p = cloud(b, 20000)
    np.testing.assert_allclose(
        b.rotate("z", 90).translate(1, 2, 3).scale(2)(2 * (np.c_[-p[:, 1], p[:, 0], p[:, 2]] + [1, 2, 3])),
        2 * b(p),
        atol=1e-9,
    )


def test_wave_preserves_volume_and_sections(b):
    s = b.wave("x", "z", 4, 30, phase=40)
    assert s.volume == pytest.approx(b.volume, rel=1e-3)
    p = cloud(b, 20000)
    shift = 4 * np.sin(2 * np.pi / 30 * p[:, 0] + np.radians(40))
    far = np.abs(b(p)) > 0.1
    np.testing.assert_array_equal(np.sign(s(p + shift[:, None] * [0, 0, 1]))[far], np.sign(b(p))[far])
    with pytest.raises(ValueError, match="another"):
        b.wave("x", "x")


def test_follow_straight_path_changes_nothing(b):
    lo, hi = b.bounds[:, 0]
    p = cloud(b, 5000)
    np.testing.assert_allclose(b.follow([(lo, 0, 0), (hi, 0, 0)])(p), b(p), atol=1e-6)


def test_path_passes_through_its_points_with_a_square_frame():
    pts = np.array([(0, 0, 0), (10, 5, 0), (20, -5, 8), (25, 0, 30)], float)
    c = Path(pts)
    for q in pts:
        assert np.linalg.norm(c.position - q, axis=1).min() < 0.05
    frame = np.stack([c.tangent, c.side, c.up], 1)
    np.testing.assert_allclose(frame @ frame.transpose(0, 2, 1), np.broadcast_to(np.eye(3), frame.shape), atol=1e-6)
    np.testing.assert_allclose(np.linalg.det(frame), 1, atol=1e-6)


def test_sweep_of_a_sphere_is_a_capsule():
    s = sphere(5).sweep([(0, 0, 0), (20, 0, 0)])
    p = cloud(s, 20000)
    axis = np.c_[np.clip(p[:, 0], 0, 20), np.zeros((len(p), 2))]
    true = np.linalg.norm(p - axis, axis=1) - 5
    near = np.abs(true) < 1
    np.testing.assert_allclose(s(p)[near], true[near], atol=0.01)


def test_variants(b):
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


def test_twist_preserves_volume(b):
    s = b.twist(1.5)
    assert volume(s.V, s.F) == pytest.approx(volume(b.V, b.F), rel=1e-3)


def test_redistance(b):
    f = b.inflate(0.5)
    s = f.redistance(0.25)
    assert_true_sdf(s, 1000)
    p = cloud(b, 50000)
    p = p[f(p) > 0]  # inflate is exact outside
    assert np.abs(s(p) - f(p)).max() < 0.25
    assert np.abs(s(p) - f(p)).mean() < 0.005


def test_booleans():
    s = sphere(5).subtract(box((9, 18, 18), (4.5, 0, 0))).redistance(0.2)
    assert s(np.array([[-2.0, 0, 0], [2.0, 0, 0]])) == pytest.approx([-2, 2], abs=0.02)
    assert volume(s.V, s.F) == pytest.approx(2 / 3 * np.pi * 125, rel=0.01)


def test_baked(b):
    k = benchy_baked()
    p = on_surface(b, 100000)
    e = np.abs(k(p))
    assert e.mean() < 0.005 and e.max() < 0.125
    p = cloud(b, 200000, pad=5)
    e = np.abs(k(p) - b(p))
    assert e.mean() < 0.03 and e.max() < 1.0
    p = cloud(b, 200000, pad=500)  # far beyond the grid: an estimate, good to a few percent
    d = b(p)
    e = np.abs(k(p) - d)
    assert e.mean() < 0.02 * d.mean() and (e < 0.2 * np.maximum(d, 5)).all()


FIELDS = {
    "inflate": lambda s: s.inflate(1),
    "shell": lambda s: s.shell(1),
    "hollow": lambda s: s.hollow(1),
    "lattice": lambda s: s.lattice(8, 1, 1),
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
def test_field_is_a_safe_bound(b, name):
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
def test_redistance_never_flips_the_sign(b, name):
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


def test_sign_survives_self_crossing(b):
    """A bend this tight drives bow and stern through each other."""
    s = b.bend(500, max_edge=2)
    p = cloud(s, 3000)
    _, w = brute(s, p)
    assert w.max() > 1.5
    assert ((w > 0.5) == (s(p) < 0)).all()


def test_robust_and_fast_signs_agree(b):
    p = cloud(b, 100000)
    np.testing.assert_array_equal(MeshSDF(b.V, b.F, robust=True)(p), b(p))


def test_offset_after_a_shrunk_field_is_in_mm():
    """ripple divides its values by a safety factor; inflating by 1 must still add 1 mm."""
    s = box(20).ripple(1.0, 8.0)
    assert s.shrunk
    assert s.cut("z", 0).shrunk
    grown = s.inflate(1.0)
    p = s.redistance(0.2).V[::50]
    np.testing.assert_allclose(grown(p), -1, atol=0.1)


def test_elongate_keeps_the_ends(b):
    s = b.elongate(x=20)
    p = cloud(b, 20000)
    c = b.bounds.mean(0)
    p = p[p[:, 0] > c[0]]
    np.testing.assert_allclose(s(p + [10, 0, 0]), b(p), atol=1e-9)


def test_lattice_wall_thickness():
    s = box(40, (20, 20, 20)).lattice(cell=10, wall=1)
    n = 100
    t = (np.arange(n) + 0.5) * 40 / n
    filled = (s(np.stack(np.meshgrid(t, t, t), -1)) < 0).mean()
    # A gyroid sheet has area 3.0915 per unit cell of side 1.
    assert filled * 10 / 3.0915 == pytest.approx(1, rel=0.12)


def test_double_offsets():
    cube = box(10, (5, 5, 5))
    r = 2.0
    # Distance from the sharp corner to a sphere-rounded one, good to about one voxel.
    assert cube.round_edges(r, 0.2)(np.zeros((1, 3)))[0] == pytest.approx((np.sqrt(3) - 1) * r, abs=0.25)
    ell = cube.union(box((20, 10, 4), (10, 5, 2))).fill_creases(r, 0.2)
    assert ell(np.array([[10 + 0.3, 5, 4 + 0.3]]))[0] < 0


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
def test_shapes_are_exact(name):
    s, solid, size = SHAPES[name]
    m = s.to_mesh()
    assert s.exact
    assert_true_sdf(m, 1000)
    p = np.concatenate([cloud(s, 5000), on_surface(m, 2000)])
    np.testing.assert_allclose(s(p), m(p), atol=0.006)
    assert m.volume == pytest.approx(solid, rel=5e-3)
    assert (s.bounds[0] - 1e-9 <= m.bounds[0]).all() and (m.bounds[1] <= s.bounds[1] + 1e-9).all()
    if size:
        np.testing.assert_allclose(np.ptp(m.bounds, axis=0), size, atol=0.01)


@pytest.mark.parametrize("name", SHAPES)
def test_moving_a_shape_keeps_its_formula(name):
    s = SHAPES[name][0]
    moved = s.rotate((1, 2, 3), 40).mirror("y").scale(1.5).translate(5, -3, 2)
    assert moved.exact and not isinstance(moved, MeshSDF)
    m = s.to_mesh().rotate((1, 2, 3), 40).mirror("y").scale(1.5).translate(5, -3, 2)
    p = cloud(m, 5000)
    np.testing.assert_allclose(moved(p), m(p), atol=0.01)
    np.testing.assert_allclose(moved.to_mesh()(p), m(p), atol=1e-9)


def test_moving_any_field_does_not_mesh_it(b):
    s = b.hollow(1).union(sphere(9, (20, 0, 20)), smooth=3)
    p = cloud(s, 5000)
    np.testing.assert_allclose(
        s.translate(1, 2, 3).rotate("z", 90)(np.c_[-p[:, 1] - 2, p[:, 0] + 1, p[:, 2] + 3]), s(p), atol=1e-9
    )


def test_a_deformed_shape_keeps_sharp_edges(tmp_path):
    assert len(box(20).mesh()[1]) == 16
    s = box((10, 10, 30)).twist(3)
    assert s.volume == pytest.approx(3000, rel=2e-3)
    corner = np.array([5, 5, 0]) @ np.eye(3)
    assert abs(s(corner)) < 1e-3  # no rounding at the edge, which passes here untwisted
    assert box((10, 20, 30)).stretch(x=2).to_mesh().volume == pytest.approx(12000)
    assert cone(5, 2, 9).save(tmp_path / "a.3mf")["size_mm"] == pytest.approx([10, 10, 9], abs=0.02)


def test_shapes_refuse_nonsense():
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


def test_operators_and_nested_pipes(b):
    hole = cylinder(6, 60).bend(30).translate(z=20)
    p = cloud(b, 5000)
    np.testing.assert_array_equal((b - hole)(p), b.subtract(hole)(p))
    np.testing.assert_array_equal((b | hole)(p), b.union(hole)(p))
    np.testing.assert_array_equal((b & hole)(p), b.intersect(hole)(p))
    mould = box((70, 40, 56), (0, 0, 24)).subtract(b.inflate(0.2))
    np.testing.assert_array_equal(mould(p) < 0, (box((70, 40, 56), (0, 0, 24))(p) < 0) & (b(p) > 0.2))


def test_blend_reads_mm_after_a_shrunk_field():
    """The seam must not depend on the safety factor that ripple put into the values."""
    flat, ball = box((20, 20, 10)).ripple(1e-6, 1e-5), sphere(5, (0, 0, 8))
    assert flat.shrunk
    p = np.array([[4.5, 0, 5.2], [5.0, 0, 5.3], [0, 4.8, 5.1]])
    want = box((20, 20, 10)).union(ball, smooth=3)(p)
    np.testing.assert_allclose(flat.union(ball, smooth=3)(p), want, atol=0.05)


def read_stl(path):
    raw = path.read_bytes()
    n = int(np.frombuffer(raw, "<u4", 1, 80)[0])
    assert len(raw) == 84 + 50 * n
    tri = np.frombuffer(raw, np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]), n, 84)["v"]
    return tri.astype(float)


def test_export_stl(b, tmp_path):
    info = b.stretch(z=0.5).save(tmp_path / "a.stl")
    v = read_stl(tmp_path / "a.stl")
    assert len(v) == info["triangles"] == len(b.F)
    assert v[..., 2].min() == pytest.approx(0, abs=1e-5)
    assert np.ptp(v[..., 2]) == pytest.approx(24, abs=1e-4)
    assert info["volume_cm3"] == pytest.approx(volume(b.V, b.F) / 2000, abs=1e-3)


def test_export_3mf_roundtrip(b, tmp_path):
    s = b.hollow(1.2).cut("z", 10, "above")
    info = s.save(tmp_path / "a.3mf", voxel=0.5)
    with zipfile.ZipFile(tmp_path / "a.3mf") as z:
        assert z.testzip() is None
        assert {"[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"} == set(z.namelist())
        root = ET.fromstring(z.read("3D/3dmodel.model"))
    assert root.attrib["unit"] == "millimeter"
    ns = {"m": "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"}
    V = np.array([[float(v.attrib[a]) for a in "xyz"] for v in root.iterfind(".//m:vertex", ns)])
    F = np.array([[int(t.attrib[a]) for a in ("v1", "v2", "v3")] for t in root.iterfind(".//m:triangle", ns)])
    check_closed(F)
    assert volume(V, F) / 1000 == pytest.approx(info["volume_cm3"], abs=1e-3)


def test_export_rejects(b, tmp_path):
    with pytest.raises(ValueError, match="cannot write"):
        b.save(tmp_path / "a.obj")
    with pytest.raises(ValueError, match="nothing left"):
        b.inflate(-30).save(tmp_path / "a.stl")


def test_data_files_load_on_any_numpy():
    """Format 1.0 with plain little-endian dtypes and no pickles: readable since numpy 1.0."""
    for path in (pathlib.Path(benchysdf.__file__).parent / "data").glob("*.npz"):
        with zipfile.ZipFile(path) as z:
            for name in z.namelist():
                with z.open(name) as fh:
                    assert np.lib.format.read_magic(fh) == (1, 0)
                    dtype = np.lib.format.read_array_header_1_0(fh)[2]
                    assert dtype.str in ("<f8", "<i4", "<f4", "<f2"), name


def test_open_mesh_rejected(b):
    with pytest.raises(ValueError):
        MeshSDF(b.V, b.F[1:])
    check_closed(b.F)


# --- load() ----------------------------------------------------------------------------------------
def cube_triangles(size=20.0, at=(0, 0, 0)):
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


def write_stl(path, t):
    rec = np.zeros(len(t), np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")]))
    rec["v"] = t
    path.write_bytes(b"solid but binary".ljust(80) + np.uint32(len(t)).tobytes() + rec.tobytes())
    return path


INSIDE = np.array([[0, 0, 10.0], [5, -5, 3], [9, 9, 19]])
OUTSIDE = np.array([[0, 0, 21.0], [15, 0, 10], [13, 14, 10]])


def check_cube(s):
    np.testing.assert_allclose(s.bounds, [[-10, -10, 0], [10, 10, 20]], atol=1e-4)
    np.testing.assert_allclose(s(INSIDE), [-10, -3, -1], atol=1e-4)
    np.testing.assert_allclose(s(OUTSIDE), [1, 5, 5], atol=1e-4)
    assert s.volume == pytest.approx(8000, rel=1e-5)


def test_load_binary_and_ascii(tmp_path):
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


def test_load_reads_back_what_save_wrote(b, tmp_path):
    b.save(tmp_path / "boat.stl")
    again = benchysdf.load(tmp_path / "boat.stl")
    p = np.random.default_rng(0).uniform(again.bounds[0] - 5, again.bounds[1] + 5, (5000, 3))
    shift = [*b.bounds.mean(0)[:2], b.bounds[0][2]]
    np.testing.assert_allclose(again(p), b(p + shift), atol=1e-4)


@pytest.mark.parametrize("what", ["hole", "flipped", "inside out", "copies", "gap", "split edge"])
def test_load_repairs(tmp_path, what):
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
def test_load_turns_parts_that_are_inside_out(tmp_path, parts, volume):
    t = np.concatenate([cube_triangles(size, at)[:, :: -1 if turn else 1] for size, at, turn in parts])
    assert benchysdf.load(write_stl(tmp_path / "a.stl", t)).volume == pytest.approx(volume)


def test_load_overlapping_and_touching_parts(tmp_path):
    two = np.concatenate([cube_triangles(), cube_triangles(at=(10, 0, 0)), cube_triangles(at=(30, 20, 0))])
    s = benchysdf.load(write_stl(tmp_path / "a.stl", two), on_bed=False)
    assert (s([[5, 5, 5], [15, 5, 5], [25, 5, 5], [40, 30, 5]]) < 0).all()
    assert (s([[-1, 5, 5], [31, 5, 5], [20, 30, 5]]) > 0).all()
    # The hidden walls at x = 10 and x = 20 go away when it is measured again.
    assert s([15, 10, 10]) == pytest.approx(-5)
    assert s.inflate(0).redistance(0.5)([15, 5, 10]) == pytest.approx(-5, abs=0.1)
    assert s.inflate(0).redistance(0.5)([19, 10, 10]) == pytest.approx(-10, abs=0.5)
    s.twist(2).save(tmp_path / "b.stl")


def test_load_keeps_a_wall_that_two_parts_share(tmp_path):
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
def test_load_refuses(tmp_path, data, message):
    path = tmp_path / "a.stl"
    path.write_bytes(data) if isinstance(data, bytes) else write_stl(path, data)
    with pytest.raises(ValueError, match=message):
        benchysdf.load(path)


def test_load_original_stl_matches_the_cad_model(b, tmp_path):
    s = benchysdf.load(pathlib.Path(__file__).parent.parent / "3dbenchy.stl")
    p = np.random.default_rng(1).uniform(s.bounds[0] - 5, s.bounds[1] + 5, (5000, 3))
    np.testing.assert_allclose(s(p), b(p + [*b.bounds.mean(0)[:2], 0]), atol=0.03)
    for name in ("a.stl", "a.3mf"):
        assert s.stretch(z=1.5).save(tmp_path / name)["size_mm"][2] == 72


def solid_box(a, b, c, m):
    """Moments of inertia of a block about its centre."""
    return np.diag([b * b + c * c, a * a + c * c, a * a + b * b]) * m / 12


def test_mass_of_a_box_and_a_sphere():
    m = box((10, 20, 30), center=(1, 2, 3)).mass(density=1)
    assert m.volume == pytest.approx(6000) and m.mass == pytest.approx(6)  # 6 cm³ at 1 g/cm³
    np.testing.assert_allclose(m.center, (1, 2, 3), atol=1e-9)
    np.testing.assert_allclose(m.inertia, solid_box(10, 20, 30, 6), rtol=1e-9)
    np.testing.assert_allclose(m.principal, [650, 500, 250], rtol=1e-9)  # largest first
    s = sphere(10).mass(density=1)
    assert s.inertia[0, 0] == pytest.approx(0.4 * s.mass * 100, rel=1e-3)


def test_mass_turns_with_the_shape(b):
    m, R = b.mass(), rotation((1, 2, 3), 40)
    t = b.rotate((1, 2, 3), 40).translate(5, -3, 2).mass()
    assert t.mass == pytest.approx(m.mass, rel=1e-9)
    np.testing.assert_allclose(t.center, R @ m.center + (5, -3, 2), atol=1e-9)
    np.testing.assert_allclose(t.inertia, R @ m.inertia @ R.T, atol=1e-6 * m.principal[0])
    assert m.volume == pytest.approx(b.volume) and (b.bounds[0] < m.center).all() and (m.center < b.bounds[1]).all()
    for i in range(3):  # each principal axis is one: I a = lambda a
        np.testing.assert_allclose(m.inertia @ m.axes[:, i], m.principal[i] * m.axes[:, i], atol=1e-6 * m.principal[0])


def test_mass_of_a_field_is_close():
    two = sphere(5) | sphere(5, (30, 0, 0))
    m, ball = two.mass(density=1), 4 / 3 * np.pi * 125 / 1000
    assert not two.exact and m.volume == pytest.approx(2000 * ball, rel=2e-3)
    np.testing.assert_allclose(m.center, (15, 0, 0), atol=1e-6)
    own = 2 * 0.4 * ball * 25  # and each ball is 15 mm off the middle
    np.testing.assert_allclose(
        m.inertia, np.diag([own, own + 2 * ball * 225, own + 2 * ball * 225]), rtol=3e-3, atol=1e-3
    )


def test_wrap_closes_any_triangles(tmp_path):
    from benchysdf.export import stl_bytes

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
