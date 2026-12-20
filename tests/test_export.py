"""Saving STL and 3MF, and the data files that ship with the package."""

from __future__ import annotations

import pathlib
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import numpy as np
import pytest
from helpers import (
    read_stl,
)

import benchysdf
from benchysdf import MeshSDF
from benchysdf._mesh import check_closed, volume


def test_export_stl(b: MeshSDF, tmp_path: Path) -> None:
    info = b.stretch(z=0.5).save(tmp_path / "a.stl")
    v = read_stl(tmp_path / "a.stl")
    assert len(v) == info["triangles"] == len(b.F)
    assert v[..., 2].min() == pytest.approx(0, abs=1e-5)
    assert np.ptp(v[..., 2]) == pytest.approx(24, abs=1e-4)
    assert info["volume_cm3"] == pytest.approx(volume(b.V, b.F) / 2000, abs=1e-3)


def test_export_3mf_roundtrip(b: MeshSDF, tmp_path: Path) -> None:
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


def test_export_rejects(b: MeshSDF, tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="cannot write"):
        b.save(tmp_path / "a.obj")
    with pytest.raises(ValueError, match="nothing left"):
        b.inflate(-30).save(tmp_path / "a.stl")


def test_data_files_load_on_any_numpy() -> None:
    """Format 1.0 with plain little-endian dtypes and no pickles: readable since numpy 1.0."""
    for path in (pathlib.Path(benchysdf.__file__).parent / "data").glob("*.npz"):
        with zipfile.ZipFile(path) as z:
            for name in z.namelist():
                with z.open(name) as fh:
                    assert np.lib.format.read_magic(fh) == (1, 0)
                    dtype = np.lib.format.read_array_header_1_0(fh)[2]
                    assert dtype.str in ("<f8", "<i4", "<f4", "<f2"), name


def test_open_mesh_rejected(b: MeshSDF) -> None:
    with pytest.raises(ValueError, match="not a closed"):
        MeshSDF(b.V, b.F[1:])
    check_closed(b.F)


# --- load() ----------------------------------------------------------------------------------------
