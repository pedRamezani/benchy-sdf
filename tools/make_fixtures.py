"""Runs the Python snippets in web/tests/fixtures.json and stores points on and around each result.

uv run python tools/make_fixtures.py

web/tests/ops.test.ts checks that the app prints exactly this code for each stack, and
web/tests/parity.e2e.ts checks that the app's shader agrees with these points.
"""

import json
from pathlib import Path

import numpy as np
from build_data import VARIANTS

import benchysdf

PATH = Path(__file__).resolve().parent.parent / "web/tests/fixtures.json"

cases = json.loads(PATH.read_text())
rng = np.random.default_rng(0)
for case in cases:
    boat = benchysdf.benchy(**VARIANTS[case.get("model", "original")])
    names = {**vars(benchysdf), "np": np, "benchy": lambda boat=boat: boat}
    exec("\n".join(case.get("define", [])), names)
    shape = eval(
        "\n".join(["(", case.get("start", "benchy()"), *case["code"], ")"]), names
    )  # our own file, not user input
    V, F = shape.mesh(0.3)
    v = V[F]
    area = np.linalg.norm(np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0]), axis=1)
    on = v[rng.choice(len(F), 1000, p=area / area.sum())].mean(1)
    true = benchysdf.MeshSDF(V, F)
    p = rng.uniform(shape.bounds[0] - 3, shape.bounds[1] + 3, (20000, 3))
    d = true(p)
    case["surface"] = on[np.abs(shape(on)) < 0.02][:300].round(4).ravel().tolist()
    case["inside"] = p[d < -0.15][:150].round(4).ravel().tolist()
    case["outside"] = p[d > 0.15][:150].round(4).ravel().tolist()
    print(case["name"], len(case["surface"]) // 3, len(case["inside"]) // 3, len(case["outside"]) // 3)
PATH.write_text(json.dumps(cases) + "\n")
