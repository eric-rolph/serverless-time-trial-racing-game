#!/usr/bin/env python3
"""Fit the driver's cloth under both shoulders, after tools/fit-suits.py.

Record poses with the corrected exit animation, starting at the repository
root. Supply the driver mesh from 4b0948c, before this sleeve fit. Both steps
are offline. The solver runs on the CPU.

node tools/body_shape.mjs --tracks gp,club --from 15 --runs 3 --hurt arm,leg,unconscious,trapped --every 0.26 --poses poses.json --pose-seed 193
python tools/fit-driver-sleeves.py poses.json out --source path/to/original/driver-figure-mesh.js
"""
import argparse
import base64
import json
from pathlib import Path
import runpy

import numpy as np
import torch


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("poses", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--source", type=Path, default=Path("worker/public/js/driver-figure-mesh.js"))
    args = ap.parse_args()
    header, data = args.source.read_text(encoding="utf8").split('export const FIGURE_DATA = "')
    if "fit-driver-sleeves" in header:
        ap.error("already fitted, supply an earlier driver mesh with --source")
    model = json.loads(header.split("export const FIGURE = ")[1].split(";")[0])
    n, m = model["vertices"], model["triangles"]
    raw = bytearray(base64.b64decode(data.split('"')[0]))
    if len(raw) != n * 20 + m * 6:
        raise ValueError("Unknown driver format")
    xyz = np.frombuffer(raw, "<u2", 3 * n).reshape(-1, 3)
    lo = np.array(model["lo"])
    points = lo + xyz / 65535 * (np.array(model["hi"]) - lo)
    faces = np.frombuffer(raw, "<u2", 3 * m, 10 * n).reshape(-1, 3)
    bones = np.frombuffer(raw, "u1", 3 * n, 13 * n + 6 * m).reshape(-1, 3)
    w = np.frombuffer(raw, "u1", 2 * n, 16 * n + 6 * m).reshape(-1, 2)
    cloth = np.frombuffer(raw, "u1", n, len(raw) - n) == 0
    old = np.column_stack((w, 255 - w.sum(axis=1, dtype=np.int32)))

    # Keep one fixed ring of neighbours in the solve along every boundary.
    # Only existing chest/arm blends may move. Equipment, hands, collar
    # and the earlier fit below the waist remain byte for byte identical.
    x, y = abs(points[:, 0]), points[:, 1]
    arm = [model["bones"].index(k) for k in ("clavL", "clavR", "upperL", "upperR")]
    sleeve = cloth & (x > .105) & (x < .34) & (y > 1.12) & (y < 1.57)
    sleeve &= (np.isin(bones, arm) & (old > 0)).any(axis=1)
    pick, patch = np.unique(faces[sleeve[faces].any(axis=1)], return_inverse=True)

    solver = runpy.run_path(str(Path(__file__).with_name("fit-suits.py")))
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.manual_seed(725)
    frames = solver["palette"](json.loads(args.poses.read_text(encoding="utf8"))["driver"], "cpu", False)
    fitted = solver["fit"](points[pick], patch.reshape(-1, 3), bones[pick], old[pick],
                           sleeve[pick], frames, 170, np.ones(len(pick)))
    w[pick] = fitted[:, :2]
    print(np.any(old[pick] != fitted, axis=1).sum(), "corners fitted")
    header = header.replace(" and tools/fit-suits.py.", ", tools/fit-suits.py and tools/fit-driver-sleeves.py.")
    args.out.mkdir(parents=True, exist_ok=False)
    (args.out / "driver-figure-mesh.js").write_text(
        header + 'export const FIGURE_DATA = "' + base64.b64encode(raw).decode() + '";\n',
        encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
