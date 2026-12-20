"""Mesh files for 3D printing. Coordinates are mm."""

from __future__ import annotations

import io
import zipfile
from pathlib import Path
from typing import Any

import numpy as np

from benchysdf import _mesh

_TYPES = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\
<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>"""
_RELS = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\
<Relationship Target="/3D/3dmodel.model" Id="rel0" \
Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>"""


# One triangle of a binary STL: normal, three corners, attribute bytes.
# Typed by hand: numpy < 2.5 stubs call this dtype float64.
_RECORD: Any = np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
STL_RECORD: np.dtype[np.void] = _RECORD


def stl_bytes(V: np.ndarray, F: np.ndarray) -> bytes:
    """A binary STL."""
    v = V[F].astype("<f4")
    n = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    rec: np.ndarray[tuple[int], np.dtype[np.void]] = np.zeros(len(F), STL_RECORD)
    rec["n"], rec["v"] = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-30), v
    return b"benchysdf, units mm".ljust(80, b"\0") + np.array(len(F), "<u4").tobytes() + rec.tobytes()


def threemf_bytes(V: np.ndarray, F: np.ndarray) -> bytes:
    """3MF stores shared vertices and the unit, so slicers need not guess the scale or weld the mesh."""
    xml = io.StringIO()
    xml.write(
        '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        '<resources><object id="1" type="model"><mesh><vertices>'
    )
    xml.writelines(f'<vertex x="{x:.5f}" y="{y:.5f}" z="{z:.5f}"/>' for x, y, z in V.tolist())
    xml.write("</vertices><triangles>")
    xml.writelines(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in F.tolist())
    xml.write('</triangles></mesh></object></resources><build><item objectid="1"/></build></model>')
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", _TYPES)
        z.writestr("_rels/.rels", _RELS)
        z.writestr("3D/3dmodel.model", xml.getvalue())
    return out.getvalue()


def save(path: str | Path, V: np.ndarray, F: np.ndarray) -> dict[str, Any]:
    """Write .stl or .3mf by the file's extension and say what was written."""
    path = Path(path)
    writers = {".stl": stl_bytes, ".3mf": threemf_bytes}
    if path.suffix.lower() not in writers:
        raise ValueError(f"cannot write {path.suffix or 'a file without extension'}; use .stl or .3mf")
    # A loaded file may have surfaces that share an edge. It is still closed, so slicers know what is inside.
    _mesh.check_closed(F, manifold=False)
    path.write_bytes(writers[path.suffix.lower()](V, F))
    return {
        "path": str(path),
        "triangles": len(F),
        "size_mm": tuple(np.ptp(V, axis=0).round(2).tolist()),
        "volume_cm3": round(_mesh.volume(V, F) / 1000, 3),
    }
