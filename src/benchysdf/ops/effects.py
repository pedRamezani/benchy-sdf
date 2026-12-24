"""Effects: rebuild the shape from cubes, shift it in slabs, texture its surface."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal

import numpy as np

from benchysdf import sdf
from benchysdf._util import AXES, Axis

if TYPE_CHECKING:
    from benchysdf.sdf import SDF

SQRT3 = float(np.sqrt(3))


def mix32(x: np.ndarray) -> np.ndarray:
    """Chris Wellons' lowbias32 integer hash, on uint32 with wraparound, as `mix32` in the app's GLSL."""
    x = x.astype(np.uint32)
    x ^= x >> np.uint32(16)
    x *= np.uint32(0x7FEB352D)
    x ^= x >> np.uint32(15)
    x *= np.uint32(0x846CA68B)
    x ^= x >> np.uint32(16)
    return x


def cell_key(cells: np.ndarray, seed: int) -> np.ndarray:
    """One hash per (N, 3) integer cell, the same for the same cell and seed in Python and GLSL."""
    u = (cells.astype(np.int64) & 0xFFFFFFFF).astype(np.uint32)
    h = mix32(np.full(len(u), seed & 0xFFFFFFFF, np.uint32))
    for a in (2, 1, 0):
        h = mix32(u[:, a] + h)
    return h


def rand(key: np.ndarray, n: int) -> np.ndarray:
    """The n-th random number of each key, in [-1, 1)."""
    return mix32(key + np.uint32(n)).astype(np.float64) / 2**31 - 1


def cube_reach(
    size: float, scale: float, turn: float, jitter: float, *, sphere: bool = False
) -> tuple[float, float, float]:
    """Half side (or radius), how far a piece reaches from its cell's centre along an axis, and the jitter used.

    The field only looks at the 8 cells around a point, so every piece must stay inside the centres of the cells
    next to its own: jitter is capped at what the piece's size and turn leave of that.
    """
    h = scale * size / 2
    extent = h * (1.0 if sphere or not turn else SQRT3)
    j = min(jitter, max(0.0, 0.9 * size - extent))
    return h, extent + j, j


class Effects:
    """Rebuild the shape from cubes, shift it in slabs, texture its surface."""

    def voxelize(
        self: SDF,
        size: float = 2.0,
        scale: float = 1.0,
        turn: float = 0.0,
        jitter: float = 0.0,
        seed: int = 0,
        shape: Literal["cube", "sphere"] = "cube",
    ) -> sdf.Field:
        """Rebuild the shape from cubes on a `size` mm grid: a cell is filled when its centre is inside.

        `shape="sphere"` puts a ball `scale * size` across in each filled cell instead; up to 1.6 they overlap.

        For a glitched look, `scale` shrinks each cube, `turn` tilts it by up to that many degrees about each axis and
        `jitter` pushes it by up to that many mm along each axis, by an amount of its own (fixed by `seed`). A cube
        must not reach past the centres of the cells beside it, so jitter is capped at 0.9 `size` minus the cube's
        reach. The surface is exact; inside, the values are only a bound.
        """
        sphere = shape == "sphere"
        if size <= 0 or not 0 < scale <= (1.6 if sphere else 1):
            raise ValueError("voxelize needs size > 0 and 0 < scale <= 1 (1.6 for spheres)")
        h, reach, j = cube_reach(size, scale, turn, jitter, sphere=sphere)
        t = 0.0 if sphere else np.radians(turn)
        far_gap = size - reach  # Pieces of cells other than the 8 around a point are at least this far away.
        far_reach = (1 if sphere else SQRT3) * h + SQRT3 * j  # Every point of a piece is this close to its centre.

        def f(p: np.ndarray) -> np.ndarray:
            base = np.floor(p / size).astype(np.int64)
            best = np.maximum(far_gap, self(p) - far_reach)
            corners = np.array([[i, k, m] for i in (0, 1) for k in (0, 1) for m in (0, 1)])
            cells = (base[:, None, :] + corners[None]).reshape(-1, 3)
            # Each cell's centre is tested once, however many points share it.
            uniq, back = np.unique(cells, axis=0, return_inverse=True)
            filled = (self(uniq * size) < 0)[back.ravel()].reshape(len(p), 8)
            for c in range(8):
                hit = filled[:, c]
                if not hit.any():
                    continue
                cell = base[hit] + corners[c]
                q = p[hit] - cell * size
                key = cell_key(cell, seed)
                if j:
                    q -= j * np.stack([rand(key, n) for n in (4, 5, 6)], 1)
                if t:
                    q = turned(q, -t * rand(key, 3), (0, 1))
                    q = turned(q, -t * rand(key, 2), (2, 0))
                    q = turned(q, -t * rand(key, 1), (1, 2))
                if sphere:
                    piece = np.linalg.norm(q, axis=1) - h
                else:
                    d = np.abs(q) - h
                    piece = np.linalg.norm(np.maximum(d, 0), axis=1) + np.minimum(d.max(1), 0)
                best[hit] = np.minimum(best[hit], piece)
            return best

        return sdf.Field(f, self.bounds + [[-reach], [reach]], shrunk=True)

    def layer_shift(
        self: SDF, thickness: float = 3.0, shift: float = 1.5, axis: Axis = "z", seed: int = 0
    ) -> sdf.Field:
        """Cut into slabs `thickness` mm thick across `axis` and push each sideways by up to `shift` mm per direction.

        Each slab gets its own push, fixed by `seed`, like layer shifts in a print. Slabs overlap by 1 % of their
        thickness, so the pieces stay joined. The surface is exact; inside, the values are only a bound.
        """
        if thickness <= 0:
            raise ValueError("layer_shift needs thickness > 0")
        a, t = AXES[axis], thickness
        side = ((a + 1) % 3, (a + 2) % 3)
        overlap = t / 100

        def piece(p: np.ndarray, k: np.ndarray) -> np.ndarray:
            key = cell_key(np.stack([k, 0 * k, 0 * k], 1), seed)
            o = np.zeros_like(p)
            o[:, side[0]], o[:, side[1]] = shift * rand(key, 1), shift * rand(key, 2)
            return np.maximum(self(p - o), np.abs(p[:, a] - (k + 0.5) * t) - t / 2 - overlap)

        def f(p: np.ndarray) -> np.ndarray:
            x = p[:, a] / t
            k = np.floor(x).astype(np.int64)
            # Its own slab and the nearer neighbour; all others are at least half a slab away, and pushed copies of
            # the shape at most shift * sqrt(2) from where it was.
            near = k + np.where(x - k > 0.5, 1, -1)
            far = np.maximum(t / 2 - overlap, self(p) - shift * np.sqrt(2))
            return np.minimum(np.minimum(piece(p, k), piece(p, near)), far)

        grow = np.full(3, abs(shift))
        grow[a] = 0
        return sdf.Field(f, self.bounds + [-grow, grow], shrunk=True)


def turned(q: np.ndarray, a: np.ndarray, axes: tuple[int, int]) -> np.ndarray:
    """Turn the two given coordinates of each point by its own angle, as `turn()` does in the GLSL."""
    c, s = np.cos(a), np.sin(a)
    u, v = q[:, axes[0]].copy(), q[:, axes[1]].copy()
    q = q.copy()
    q[:, axes[0]], q[:, axes[1]] = c * u - s * v, s * u + c * v
    return q
