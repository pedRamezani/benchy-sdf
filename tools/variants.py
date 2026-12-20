"""Derives the model variants from the CAD solid. Needs the `cad` dependency group.

Face numbers are positions in models/3dbenchycad.step, found by inspecting it; they mean nothing in another file.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Defeaturing, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepFilletAPI import BRepFilletAPI_MakeFillet
from OCP.BRepOffsetAPI import BRepOffsetAPI_ThruSections
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeHalfSpace
from OCP.gp import gp_Ax2, gp_Dir, gp_Pln, gp_Pnt
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_ShapeEnum, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS, TopoDS_Face, TopoDS_Shape

if TYPE_CHECKING:
    from numpy.typing import ArrayLike

# Boxes (lo, hi) that contain exactly the faces of one piece of lettering.
HULL_TEXT = ((-25.0, -8.0, 0.0), (13.8, 8.0, 0.3))  # "CT3D.xyz" under the hull
STERN_TEXT = ((-28.6, -7.01, 5.1), (-27.3, 7.01, 8.05))  # "#3DBenchy" and the plate it sits on
CABIN_TEXT = ((-5.9, -4.7, 34.0), (-5.4, 4.7, 36.2))  # tiny print inside the cabin
HULL_BOTTOM = 136

CHIMNEY, CARGO_BOX, ROD_HOLDER = [1380, 1381], [868, 869, 870, 871, 936], [842, 929]
CABIN_REAR, CABIN_FRONT, CABIN_SIDES = 158, 175, (160, 166)
# Bores that cross several faces, which defeaturing cannot close: the stern bore and both hawseholes.
BORES = [845, 68, 119]
HAIR = 0.03


def explore(shape: TopoDS_Shape, kind: TopAbs_ShapeEnum) -> list[TopoDS_Shape]:
    out, ex = [], TopExp_Explorer(shape, kind)
    while ex.More():
        out.append(ex.Current())
        ex.Next()
    return out


def vec(p: gp_Pnt | gp_Dir) -> np.ndarray:
    return np.array([p.X(), p.Y(), p.Z()])


def pnt(a: ArrayLike) -> gp_Pnt:
    return gp_Pnt(*map(float, a))


def direction(a: ArrayLike) -> gp_Dir:
    return gp_Dir(*map(float, a))


def bounds(face: TopoDS_Shape) -> tuple[np.ndarray, np.ndarray]:
    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(face, b, False, False)
    return vec(b.CornerMin()), vec(b.CornerMax())


def single(shape: TopoDS_Shape) -> TopoDS_Shape:
    solids = explore(shape, TopAbs_SOLID)
    if len(solids) != 1 or not BRepCheck_Analyzer(shape).IsValid():
        raise RuntimeError("a variant did not stay one valid solid")
    return solids[0]


def remove(shape: TopoDS_Shape, faces: list[TopoDS_Face]) -> TopoDS_Shape:
    """Delete faces and extend their neighbours to close the gap."""
    d = BRepAlgoAPI_Defeaturing()
    d.SetShape(shape)
    for f in faces:
        d.AddFaceToRemove(f)
    d.Build()
    return single(d.Shape())


def fuse(a: TopoDS_Shape, b: TopoDS_Shape) -> TopoDS_Shape:
    return single(BRepAlgoAPI_Fuse(a, b).Shape())


def lettering(faces: list[TopoDS_Face]) -> list[TopoDS_Face]:
    found = []
    for i, f in enumerate(faces):
        lo, hi = bounds(f)
        if i != HULL_BOTTOM and any(
            (lo >= np.array(a) - 1e-3).all() and (hi <= np.array(b) + 1e-3).all()
            for a, b in (HULL_TEXT, STERN_TEXT, CABIN_TEXT)
        ):
            found.append(f)
    return found


def bore_plug(face: TopoDS_Face) -> TopoDS_Shape:
    """The cylinder that fills a bore, trimmed flat at both mouths.

    It is a hair wider than the bore and ends a hair below the mouths: surfaces that coincide give
    edges the mesher cannot share.
    """
    c = BRepAdaptor_Surface(face).Cylinder()
    axis, origin = vec(c.Axis().Direction()), vec(c.Location())
    edges = []
    for e in explore(face, TopAbs_EDGE):
        q = BRepAdaptor_Curve(TopoDS.Edge(e))
        edges.append(np.array([vec(q.Value(t)) for t in np.linspace(q.FirstParameter(), q.LastParameter(), 40)]))
    heights = np.concatenate([(p - origin) @ axis for p in edges])
    lo, hi = heights.min(), heights.max()
    start = gp_Ax2(pnt(origin + axis * (lo - 1)), direction(axis))
    plug = BRepPrimAPI_MakeCylinder(start, c.Radius() + HAIR, hi - lo + 2).Shape()
    for side in (-1, 1):
        rim = []
        for p in edges:
            if np.linalg.norm(np.cross(p[-1] - p[0], axis)) < 1e-3 and np.ptp((p - origin) @ axis) > 0.6 * (hi - lo):
                continue  # the seam that runs along the bore
            rim.append(p[side * ((p - origin) @ axis - (lo + hi) / 2) > 0])
        rim = np.concatenate(rim)
        mid = rim.mean(0)
        n = np.linalg.svd(rim - mid)[2][2]
        n *= np.sign(n @ axis) * side
        mid = mid + n * (((rim - mid) @ n).min() - HAIR)
        cut = BRepBuilderAPI_MakeFace(gp_Pln(pnt(mid), direction(n))).Face()
        plug = BRepAlgoAPI_Cut(plug, BRepPrimAPI_MakeHalfSpace(cut, pnt(mid + n * 50)).Solid()).Shape()
    return plug


def cabin_block(faces: list[TopoDS_Face]) -> TopoDS_Shape:
    """The cabin as one solid block, bounded by the outside of its four walls."""

    def plane(i: int) -> tuple[np.ndarray, np.ndarray]:
        p = BRepAdaptor_Surface(faces[i]).Plane()
        return vec(p.Axis().Direction()), vec(p.Location())

    def corner(a: int, b: int, z: float) -> np.ndarray:
        (n1, o1), (n2, o2) = plane(a), plane(b)
        return np.linalg.solve(np.array([n1, n2, [0, 0, 1]]), np.array([n1 @ o1, n2 @ o2, z]))

    left, right = CABIN_SIDES
    loft = BRepOffsetAPI_ThruSections(True, True)
    for z in (8.3, 36.8):  # just inside the deck and the roof
        wire = BRepBuilderAPI_MakePolygon()
        for a, b in ((CABIN_REAR, left), (CABIN_FRONT, left), (CABIN_FRONT, right), (CABIN_REAR, right)):
            wire.Add(pnt(corner(a, b, z)))
        wire.Close()
        loft.AddWire(wire.Wire())
    loft.Build()
    block = loft.Shape()
    # Round the upright edges a little more than the walls do, so they stay hidden.
    fillet, done = BRepFilletAPI_MakeFillet(block), []
    for e in map(TopoDS.Edge, explore(block, TopAbs_EDGE)):
        c = BRepAdaptor_Curve(e)
        rise = c.Value(c.LastParameter()).Z() - c.Value(c.FirstParameter()).Z()
        if abs(rise) > 10 and not any(e.IsSame(d) for d in done):
            fillet.Add(1.5, e)
            done.append(e)
    return fillet.Shape()


def make(shape: TopoDS_Shape, *, text: bool, filled: bool) -> TopoDS_Shape:
    """The boat as benchy(text=..., filled=...) returns it."""
    faces = [TopoDS.Face(f) for f in explore(shape, TopAbs_FACE)]
    unwanted = [] if text else lettering(faces)
    if filled:
        unwanted += [faces[i] for i in CHIMNEY + CARGO_BOX + ROD_HOLDER]
    out = remove(shape, unwanted) if unwanted else shape
    if filled:
        for part in [cabin_block(faces), *(bore_plug(faces[i]) for i in BORES)]:
            out = fuse(out, part)
    return out
