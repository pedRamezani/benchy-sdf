"""STEP -> watertight mesh -> baked bricks -> the web app's data file.

uv run --group cad python tools/build_data.py models/3dbenchycad.step [--tol 0.005] [--voxel 0.125]
uv run python tools/build_data.py            # re-bake from the existing mesh
"""

from __future__ import annotations

import argparse
import gzip
import itertools
import json
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
import pack

from benchysdf import benchy
from benchysdf._mesh import check_closed

if TYPE_CHECKING:
    from OCP.TopoDS import TopoDS_Shape

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "src/benchysdf/data"
WEB = ROOT / "web/public/benchy.bin"
# What the app calls each variant, and how Python asks for it. The original comes first.
VARIANTS = {
    "original": {},
    "no_text": {"text": False},
    "filled": {"filled": True},
    "filled_no_text": {"text": False, "filled": True},
}


def read_step(step: Path) -> TopoDS_Shape:
    from OCP.STEPControl import STEPControl_Reader

    reader = STEPControl_Reader()
    reader.ReadFile(str(step))
    reader.TransferRoots()
    return reader.OneShape()


def tessellate(shape: TopoDS_Shape, tol: float, angle: float = 0.15) -> tuple[np.ndarray, np.ndarray]:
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


def write_web(voxel: float, out: Path) -> None:
    """One file for all variants: gzip of uint32 header length, JSON header, then little-endian arrays.

    First the bricks of all variants, packed (see pack.py) with their corners and centres left out
    because the coarse grid has them. Then per variant its coarse grid, packed as the difference to
    the original's, and its index: 0 no brick, 1 the original's brick here, 2 the next new one.
    """
    original = benchy().bake(voxel)
    size, origin, dim, B = original.size, original.origin, original.dim, original.B
    # The app offsets the surface beyond the bricks, so give it a coarse level twice as fine.
    axes = [origin[a] + size / 2 * np.arange(2 * dim[a] + 1) for a in range(3)]
    nodes = np.stack(np.meshgrid(*axes, indexing="ij"), -1)
    first, pool, known, parts, variants, total = 0, [], [], [], [], 0
    for name, options in VARIANTS.items():
        b = benchy(**options)
        coarse = np.round(b(nodes) / pack.UNIT).astype(np.int32)
        if total:
            coarse = np.where(np.abs(coarse - first) <= 2, first, coarse)
        small, large, diff = pack.encode((coarse - first)[None], 16, reference=first)
        coarse = diff[0] + first
        if total == 0:
            first, kind = coarse, (original.index >= 0).astype(np.uint8)
            fresh, bricks = kind > 0, original.bricks
        else:
            frame = b.bake(voxel, frame=original.bounds)
            both = (frame.index >= 0) & (original.index >= 0)
            same = np.zeros_like(both)
            gap = np.abs(frame.bricks[frame.index[both]] - original.bricks[original.index[both]])
            same[both] = gap.max((1, 2, 3)) < 0.004
            fresh = (frame.index >= 0) & ~same
            kind, bricks = same + 2 * fresh.astype(np.uint8), frame.bricks[frame.index[fresh]]
        corner = 2 * np.argwhere(fresh)
        grid = np.stack(np.meshgrid(*[np.arange(3)] * 3, indexing="ij"), -1)
        at = corner[:, None, None, None] + grid
        known.append(coarse[at[..., 0], at[..., 1], at[..., 2]])
        pool.append(bricks)
        total += len(bricks)
        parts += [small, large, kind.astype(np.uint8)]
        variants.append({"name": name, "bounds": b.bounds.round(6).tolist()})
        print(f"  {name}: {total} bricks so far")
    exact = np.concatenate(pool)
    small, large, back = pack.encode(np.round(exact / pack.UNIT), B // 2, np.concatenate(known))
    error, near = np.abs(back * pack.UNIT - exact), np.abs(exact) < 0.1
    print(f"  packing error: {error[near].max():.4f} mm within 0.1 mm of the surface, {error.max():.4f} mm anywhere")
    parts = [small, large, *parts]
    meta = {
        "dim": dim.tolist(),
        "B": B,
        "origin": origin.tolist(),
        "size": size,
        "unit": pack.UNIT,
        "band": pack.BAND,
        "far": pack.FAR,
        "variants": variants,
        "bricks": total,
        "bytes": [x.nbytes for x in parts],
    }
    head = json.dumps(meta).encode()
    blob = np.uint32(len(head)).tobytes() + head + b"".join(x.tobytes() for x in parts)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(gzip.compress(blob, 9, mtime=0))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("step", nargs="?")
    ap.add_argument("--tol", type=float, default=0.005, help="max chord error, mm")
    ap.add_argument("--voxel", type=float, default=0.125, help="baked resolution, mm")
    a = ap.parse_args()
    if a.step:
        import variants

        for text, filled in itertools.product((True, False), (False, True)):
            v, f = tessellate(variants.make(read_step(a.step), text=text, filled=filled), a.tol)
            name = "benchy_mesh" + ("" if text else "_plain") + ("_filled" if filled else "")
            np.savez_compressed(DATA / f"{name}.npz", V=v, F=f.astype(np.int32))
            print(f"{name}: {len(v)} vertices, {len(f)} triangles, watertight", flush=True)
    write_web(a.voxel, WEB)
    print(f"{WEB.stat().st_size / 1e6:.1f} MB for the web")
