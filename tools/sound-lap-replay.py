"""Turn one OpenF1 lap into a ten-second dry diagnostic input, without audio.

Usage: python sound-lap-replay.py LAP_JSON CAR_JSON LAUNCH_TRACE START OUTPUT
START is seconds after the lap begins. The 60 Hz interpolation is for playback
only. It does not measure the timing or duration of an ignition cut.
"""
import argparse
import copy
from datetime import datetime
import json
from pathlib import Path
import re

import numpy as np


def replay(laps, data, template, start, name):
    lap = min((v for v in laps if (v.get("lap_duration") or 0) > 0), key=lambda v: v["lap_duration"])
    epoch = datetime.fromisoformat(lap["date_start"])
    rows = []
    for row in data:
        if any(row[key] != lap[key] for key in ("session_key", "driver_number")):
            continue
        time = (datetime.fromisoformat(row["date"]) - epoch).total_seconds()
        if -2 < time < lap["lap_duration"] + 2:
            rows.append((time, row["rpm"], row["n_gear"], row["speed"], row["throttle"], row["brake"]))
    t, rpm, gears, kph, pedal, brakes = np.array(sorted(rows)).T
    grid = start + np.arange(600) / 60
    if start < 0 or start + 10 > lap["lap_duration"] or max(np.diff(t)) > 1:
        raise ValueError("Choose ten seconds of a lap with continuous telemetry")
    # Use loaded samples to estimate overall gearing, with defaults for
    # unsampled gears. Convert km/h to wheel speed at 0.33 m rolling radius.
    slopes = [120, 118, 95, 75, 62, 53, 46, 40, 35]
    for gear in range(1, 9):
        good = (gears == gear) & (pedal > 85) & (kph > 15)
        if good.sum() > 3:
            slopes[gear] = float(np.median(rpm[good] / kph[good]))
    ratios = [s * .33 * 2 * np.pi * 3.6 / 60 for s in slopes]
    speed = np.interp(grid, t, kph) / 3.6
    crank = np.interp(grid, t, rpm)
    gas = np.clip(np.interp(grid, t, pedal) / 100, 0, 1)
    brake = np.interp(grid, t, brakes) / 100
    selected = gears[np.searchsorted((t[1:] + t[:-1]) / 2, grid)]
    # Centre a nominal 60 ms speed drop in each observed upshift bracket.
    for i in np.where(np.diff(gears) == 1)[0]:
        mid = (t[i] + t[i+1]) / 2
        if not grid[0] <= mid <= grid[-1] or pedal[i] < 70:
            continue
        lo, hi = mid - .03, mid + .03
        before = slopes[int(gears[i])] * np.interp(lo, t, kph)
        after = slopes[int(gears[i+1])] * np.interp(hi, t, kph)
        span = (grid >= mid - .25) & (grid <= mid + .20)
        crank[span] = np.interp(grid[span], [mid - .25, lo, hi, mid + .20],
                                [np.interp(mid - .25, t, rpm), before, after, np.interp(mid + .20, t, rpm)])
        selected[(grid >= mid) & (grid < hi)] = gears[i]
    # Fixed dry controls isolate the powertrain from changes in grip and scenery.
    frames = []
    z = 0
    if template["hits"]:
        raise ValueError("Expected a clean practice launch")
    for j, v in enumerate(speed):
        frame = copy.deepcopy(template)
        frame.update(gas=gas[j], brake=brake[j], rpm=crank[j], gear=int(selected[j]))
        tick = int(500 + j * 400 / 60)
        z += v / 60
        state = frame["state"]
        state.update(tick=tick, pos=[0, .8, z], speed=v, quat=[0, 0, 0, 1], angVel=[0, 0, 0], linVel=[0, 0, v])
        frame["rotors"].update(tick=tick, omega=[v / .33] * 4, pressure=brake[j])
        for k, wheel in enumerate(state["wheels"]):
            wheel.update(pos=[-.84 if k % 2 == 0 else .84, .33, z + (1.3 if k < 2 else -1.3)],
                         steer=0, slipRatio=0, slipAngle=0)
        frames.append(frame)
    return dict(mode=name, redline=13500, dry=True, lookForward=True, lookForward=True, ratios=ratios, trace=frames)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ("laps", "car_data", "launch"):
        parser.add_argument(field, type=Path)
    parser.add_argument("start", type=float)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z][a-z0-9-]*\.trace\.json", args.output.name):
        parser.error("Use a lowercase filename such as spain.trace.json")
    laps, data, launch = (json.loads(p.read_text(encoding="utf-8")) for p in (args.laps, args.car_data, args.launch))
    result = replay(laps, data, launch[575], args.start, args.output.name.split(".")[0])
    args.output.write_text(json.dumps(result, allow_nan=False, separators=(",", ":")), encoding="utf-8")
