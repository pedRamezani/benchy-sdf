"""Exact, transformable signed distance field of 3DBenchy. Units: mm, z up, negative inside.

    from benchysdf import benchy
    b = benchy()
    b(points)                                   # exact signed distance, (N, 3) -> (N,)
    b.stretch(z=1.5).twist(1.0).inflate(0.5)    # chain operations
    b.save("out.3mf")

`load("part.stl")` gives the same for any other closed model, and `box`, `frame`, `sphere`, `sector`,
`cylinder`, `capsule`, `cone`, `round_cone`, `prism`, `pyramid`, `tetrahedron`, `octahedron`, `dodecahedron`,
`icosahedron`, `torus` and `link` are shapes to start from or to put inside `union`, `subtract` and `intersect`.
`implicit` makes one from any equation f(x, y, z) = 0, and `glsl` from a GLSL distance function.

There are two kinds of field, and `.exact` tells you which one you hold:

* MeshSDF (exact=True): true Euclidean distance everywhere. Rigid motions, stretch, twist, bend,
  taper and deform move the surface and rebuild the field, so they stay exact. The shapes are exact too.
* Field (exact=False): the result of offsets, booleans and folds. The zero surface is right, but
  values away from it can underestimate the distance. Call `.redistance()` to get a true SDF.
"""

from benchysdf.loading import benchy, benchy_baked, load
from benchysdf.mass import Mass
from benchysdf.path import Path
from benchysdf.sdf import SDF, BakedSDF, Field, MeshSDF
from benchysdf.shapes import (
    box,
    capsule,
    cone,
    cylinder,
    dodecahedron,
    frame,
    glsl,
    icosahedron,
    implicit,
    link,
    octahedron,
    prism,
    pyramid,
    round_cone,
    sector,
    sphere,
    tetrahedron,
    torus,
)

__all__ = [
    "SDF",
    "BakedSDF",
    "Field",
    "Mass",
    "MeshSDF",
    "Path",
    "benchy",
    "benchy_baked",
    "box",
    "capsule",
    "cone",
    "cylinder",
    "dodecahedron",
    "frame",
    "glsl",
    "icosahedron",
    "implicit",
    "link",
    "load",
    "octahedron",
    "prism",
    "pyramid",
    "round_cone",
    "sector",
    "sphere",
    "tetrahedron",
    "torus",
]
