"""Try load() on random models of Thingi10K, real files from Thingiverse with every kind of defect.

    uv run python tools/thingi10k.py 100 --seed 3

Each file is fetched from Hugging Face, compared with brute force on its raw triangles and deleted.
Distances and signs may differ from a raw file that had to be repaired; whether the repair was right is
judged by counting how many walls a ray crosses, which does not depend on the way triangles face.

With --wrap, a refused file is loaded again with load(wrap=), with the skin the viewer picks, and checked against its
raw triangles: everything within the skin is inside, and outside the distance is the one to the triangles minus the skin.
"""

from __future__ import annotations

import argparse
import pathlib
import random
import re
import tempfile
import time
import urllib.error
import urllib.request
import warnings
from collections import Counter

import numpy as np

import benchysdf

URL = "https://huggingface.co/datasets/Thingi10K/Thingi10K/resolve/main"
STL = np.dtype([("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])


def triangles(path: pathlib.Path) -> np.ndarray:
    """The raw triangles, read without benchysdf."""
    data = path.read_bytes()
    n = int(np.frombuffer(data[80:84], "<u4")[0]) if len(data) >= 84 else 0
    if n and (84 + 50 * n == len(data) or (84 + 50 * n < len(data) and data[:5] != b"solid")):
        return np.frombuffer(data[84 : 84 + 50 * n], STL)["v"].astype(float)
    lines = (line.split() for line in data.decode("latin1").splitlines())
    return np.array([x[1:4] for x in lines if x[:1] == ["vertex"]], np.float32).astype(float).reshape(-1, 3, 3)


def distance(t: np.ndarray, p: np.ndarray) -> float:
    """From one point to the nearest triangle."""
    normal = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    size, over, best = (normal**2).sum(1), np.ones(len(t), bool), np.inf
    for a, b in ((0, 1), (1, 2), (2, 0)):
        e, q = t[:, b] - t[:, a], p - t[:, a]
        long = (e**2).sum(1)
        s = np.clip((q * e).sum(1) / np.where(long > 0, long, 1), 0, 1)
        best = min(best, ((q - s[:, None] * e) ** 2).sum(1).min())
        over &= (np.cross(e, q) * normal).sum(1) >= 0
    over &= size > 0
    if over.any():
        best = min(best, (((p - t[over, 0]) * normal[over]).sum(1) ** 2 / size[over]).min())
    return float(np.sqrt(best))


def crossings(t: np.ndarray, p: np.ndarray, ray: np.ndarray) -> int:
    """How many triangles a ray from p goes through."""
    a, e, g = t[:, 0] - p, t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]
    normal, q = np.cross(e, g), np.cross(a, ray)
    det = -(normal @ ray)
    hit = np.abs(det) > 1e-30
    det = np.where(hit, det, 1)
    u, v, far = -(g * q).sum(1) / det, (e * q).sum(1) / det, -(a * normal).sum(1) / det
    return int((hit & (u >= 0) & (v >= 0) & (u + v <= 1) & (far > 0)).sum())


def skin(t: np.ndarray) -> float:
    """The skin the viewer picks: about 3e5 triangles, rounded up to two digits."""
    area = float(np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1).sum() / 2)
    v = t.reshape(-1, 3)
    x = max(np.sqrt(8.4 * area / 3e5), float(np.linalg.norm(v.max(0) - v.min(0))) * 1e-3)
    unit = 10.0 ** (np.floor(np.log10(x)) - 1)
    return float(np.ceil(x / unit - 1e-9) * unit)


def wrapped(path: pathlib.Path, rng: np.random.Generator) -> str:
    t = triangles(path)
    t = t[np.isfinite(t).all((1, 2))]
    w = skin(t)
    start = time.perf_counter()
    try:
        s = benchysdf.load(path, on_bed=False, wrap=w)
    except ValueError as e:
        return f"WRAP refused: {str(e).split(': ', 1)[-1]}"
    took = time.perf_counter() - start
    normal = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-30)
    pick = rng.integers(len(t), size=60)
    corner = rng.dirichlet(np.ones(3), 60)
    p = (t[pick] * corner[:, :, None]).sum(1) + normal[pick] * rng.uniform(-3, 3, (60, 1)) * w
    for x, mine in zip(p, s(p), strict=True):
        d = distance(t, x)
        if d < 0.8 * w and mine >= 0:
            return f"WRAP HOLE {mine:.3g} within the skin at {x.tolist()}"
        if mine > 0 and abs(mine - (d - w)) > 0.25 * w:
            return f"WRAP DISTANCE {mine:.3g} where {d - w:.3g} at {x.tolist()}"
    return f"wrapped: {w:g} mm, {len(s.F)} triangles, {took:.1f} s"


def check(path: pathlib.Path, rng: np.random.Generator, *, wrap: bool = False) -> str:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        try:
            s = benchysdf.load(path, on_bed=False)
        except ValueError as e:
            why = f"refused: {str(e).split(': ', 1)[-1]}"
            return f"{why}; {wrapped(path, rng)}" if wrap else why
    t, (lo, hi) = triangles(path), s.bounds
    diag = float(np.linalg.norm(hi - lo))
    p = rng.uniform(lo, hi, (30, 3))
    d = s(p)
    rays = rng.normal(size=(15, 3))
    for x, mine in zip(p, d, strict=True):
        if abs(mine) < 1e-5 * diag:
            continue
        n = np.array([crossings(t, x, r) for r in rays])
        if (mine > 0 and (n % 2).mean() > 0.8) or (mine < 0 and (n == 0).any()):
            return f"WRONG SIDE at {x.tolist()}"
    if caught:
        return "repaired"
    off = max(abs(abs(mine) - distance(t, x)) for x, mine in zip(p, d, strict=True)) / diag
    # A wall without thickness encloses nothing and is dropped, so a few files differ here without being wrong.
    return "exact" if off < 1e-6 else f"DISTANCE differs by {off:.1e} of the diagonal"


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("count", type=int, nargs="?", default=50)
    args.add_argument("--seed", type=int, default=0)
    args.add_argument("--max-mb", type=float, default=30)
    args.add_argument("--wrap", action="store_true", help="load refused files again with a skin")
    a = args.parse_args()
    with urllib.request.urlopen(f"{URL}/metadata/file_ids.txt") as r:
        ids = random.Random(a.seed).sample(r.read().decode().split(), a.count)
    tally: Counter[str] = Counter()
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / "model.stl"
        for i in ids:
            try:
                with urllib.request.urlopen(f"{URL}/raw_meshes/{i}.stl") as r:
                    big = int(r.headers.get("Content-Length") or 0) > a.max_mb * 1e6
                    if not big:
                        path.write_bytes(r.read())
                result = "skipped: too large" if big else check(path, np.random.default_rng(int(i)), wrap=a.wrap)
            except urllib.error.URLError as e:
                result = f"skipped: {e.reason}"
            tally[re.sub(r"(wrapped):.*", r"\1", result.split(" at ")[0].split(" by ")[0])] += 1
            if result not in ("exact", "repaired"):
                print(i, result, flush=True)
    for name, n in tally.most_common():
        print(f"{n:5d}  {name}")


if __name__ == "__main__":
    main()
