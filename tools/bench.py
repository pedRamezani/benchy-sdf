"""Speeds on this machine: uv run python tools/bench.py."""

import time
from collections.abc import Callable
from typing import TypeVar

import numpy as np

from benchysdf import benchy, benchy_baked

T = TypeVar("T")


def timed(name: str, fn: Callable[[], T], n: int | None = None) -> T:
    t = time.perf_counter()
    r = fn()
    t = time.perf_counter() - t
    rate = f"   {n / t / 1e6:7.2f} M points/s" if n else ""
    size = f"   {len(r.F):9,d} triangles" if hasattr(r, "F") else ""
    print(f"{name:28s} {t:7.3f} s{rate}{size}")
    return r


b, k = timed("load exact", benchy), timed("load baked", benchy_baked)
r = np.random.default_rng(0)
p = r.uniform(b.bounds[0] - 5, b.bounds[1] + 5, (2_000_000, 3))
timed("exact, random points", lambda: b(p), len(p))
timed("baked, random points", lambda: k(p), len(p))
timed("rotate", lambda: b.rotate("x", 30))
timed("stretch", lambda: b.stretch(z=1.5))
timed("twist", lambda: b.twist(1.5))
timed("inflate + redistance 0.25", lambda: b.inflate(0.5).redistance())
