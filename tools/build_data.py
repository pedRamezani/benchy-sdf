"""STEP -> watertight mesh -> baked bricks -> the web app's data file.

uv run --group cad python tools/build_data.py 3dbenchycad.step [--tol 0.005] [--voxel 0.125]
uv run python tools/build_data.py            # re-bake from the existing mesh
"""

import argparse
import gzip
import json
from pathlib import Path

import numpy as np

from benchysdf import VARIANTS, BakedSDF, benchy
from benchysdf._mesh import check_closed

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "src/benchysdf/data"
WEB = ROOT / "web/public/benchy.bin"


def read_step(step):
    from OCP.STEPControl import STEPControl_Reader

    reader = STEPControl_Reader()
    reader.ReadFile(str(step))
    reader.TransferRoots()
    return reader.OneShape()


def tessellate(shape, tol, angle=0.15):
    from OCP.BRep import BRep_Tool
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopLoc import TopLoc_Location
    from OCP.TopoDS import TopoDS

    BRepMesh_IncrementalMesh(shape, tol, False, angle, True)
    verts, faces, n = [], [], 0
    ex = TopExp_Explorer(shape, TopAbs_FACE)
    while ex.More():
        face, loc = TopoDS.Face(ex.Current()), TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, loc)
        if tri is None:
            raise RuntimeError("a CAD face could not be triangulated")
        pts = [tri.Node(i + 1).Transformed(loc.Transformation()) for i in range(tri.NbNodes())]
        verts += [(p.X(), p.Y(), p.Z()) for p in pts]
        f = np.array([tri.Triangle(i + 1).Get() for i in range(tri.NbTriangles())]) - 1 + n
        faces.append(f[:, ::-1] if face.Orientation() == TopAbs_REVERSED else f)
        n += len(pts)
        ex.Next()
    # Neighbouring faces share edge points; weld them.
    v, inv = np.unique(np.round(verts, 6), axis=0, return_inverse=True)
    f = inv.ravel()[np.concatenate(faces)]
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 2] != f[:, 0])]
    check_closed(f)
    return v, f


def write_web(original: BakedSDF, voxel: float, out: Path):
    """One file for all variants: gzip of uint32 header length, JSON header, then little-endian arrays.

    bricks (f2), shared by all variants; then per variant the coarse grid (f2) and the brick index (i4).
    Variants reuse every brick of the original they do not visibly change, and their coarse grid is
    stored as the uint16 difference to the original's, which compresses to almost nothing.
    """
    size, origin, dim = original.size, original.origin, original.dim
    # The app offsets the surface beyond the bricks, so give it a coarse level twice as fine.
    axes = [origin[a] + size / 2 * np.arange(2 * dim[a] + 1) for a in range(3)]
    nodes = np.stack(np.meshgrid(*axes, indexing="ij"), -1)
    pool, first, parts, variants = [original.bricks.astype(np.float16)], None, [], []
    count = len(original.bricks)
    for name in VARIANTS:
        b = benchy(name)
        coarse = b(nodes).astype(np.float16)
        if first is None:
            first, index, delta = coarse, original.index, coarse.view(np.uint16)
        else:
            near = np.abs(coarse.astype(np.float32) - first) < 0.005
            delta = np.where(near, first, coarse).view(np.uint16) - first.view(np.uint16)
            frame = b.bake(voxel, frame=original.bounds)
            index = frame.index.copy()
            both = (frame.index >= 0) & (original.index >= 0)
            same = np.zeros_like(both)
            gap = np.abs(frame.bricks[frame.index[both]] - original.bricks[original.index[both]])
            same[both] = gap.max((1, 2, 3)) < 0.004
            fresh = (frame.index >= 0) & ~same
            index[same] = original.index[same]
            pool.append(frame.bricks[frame.index[fresh]].astype(np.float16))
            index[fresh] = count + np.arange(fresh.sum())
            count += int(fresh.sum())
        parts += [delta, index.astype(np.int32)]
        variants.append({"name": name, "bounds": b.bounds.round(6).tolist()})
        print(f"  {name}: {count} bricks so far")
    parts = [np.concatenate(pool), *parts]
    meta = {
        "dim": dim.tolist(),
        "B": original.B,
        "origin": origin.tolist(),
        "size": size,
        "variants": variants,
        "bricks": count,
        "bytes": [x.nbytes for x in parts],
    }
    head = json.dumps(meta).encode()
    head = head.ljust(-(-len(head) // 4) * 4)
    blob = np.uint32(len(head)).tobytes() + head + b"".join(x.tobytes() for x in parts)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(gzip.compress(blob, 9, mtime=0))


def mesh_path(name):
    return DATA / ("benchy_mesh.npz" if name == "original" else f"benchy_mesh_{name}.npz")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("step", nargs="?")
    ap.add_argument("--tol", type=float, default=0.005, help="max chord error, mm")
    ap.add_argument("--voxel", type=float, default=0.125, help="baked resolution, mm")
    a = ap.parse_args()
    if a.step:
        import variants

        shape = read_step(a.step)
        makers = {"original": lambda s: s, "no_text": variants.no_text, "filled": variants.filled}
        for name in VARIANTS:
            v, f = tessellate(makers[name](shape), a.tol)
            np.savez_compressed(mesh_path(name), V=v, F=f.astype(np.int32))
            print(f"{name}: {len(v)} vertices, {len(f)} triangles, watertight", flush=True)
    baked = benchy().bake(a.voxel)
    baked.save_npz(DATA / "benchy_baked.npz")
    write_web(baked, a.voxel, WEB)
    print(f"{WEB.stat().st_size / 1e6:.1f} MB for the web")
