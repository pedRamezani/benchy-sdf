"""Compiles the C++ core to WebAssembly for the web app.

uv run --group wasm python tools/build_wasm.py

Zig is used only as a C++ compiler that brings its own WebAssembly libraries.
"""

import hashlib
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCES = [ROOT / "src/benchysdf/_core.cpp", *sorted((ROOT / "src/benchysdf/core").glob("*.h"))]
OUT = ROOT / "web/src/lib/core.wasm"
EXPORTS = [
    "malloc",
    "free",
    "stl_read",
    "stl_free",
    "stl_error",
    "stl_info",
    "stl_copy",
    "stl_mesh",
    "mesh_free",
    "mesh_blocks",
]

flags = [
    "-target",
    "wasm32-wasi",
    "-mexec-model=reactor",
    "-std=c++17",
    "-O3",
    "-fno-exceptions",
    "-fno-rtti",
    "-msimd128",
    "-s",
]
subprocess.run(
    [
        sys.executable,
        "-m",
        "ziglang",
        "c++",
        *flags,
        *[f"-Wl,--export={x}" for x in EXPORTS],
        str(SOURCES[0]),
        "-o",
        str(OUT),
    ],
    check=True,
)
# web/tests/solid.test.ts compares this, so a forgotten rebuild does not go unnoticed.
OUT.with_suffix(".sha256").write_text(hashlib.sha256(b"".join(p.read_bytes() for p in SOURCES)).hexdigest() + "\n")
print(f"{OUT.stat().st_size / 1e3:.0f} kB")
