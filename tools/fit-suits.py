#!/usr/bin/env python3
"""Fit the existing skin weights to recorded poses. No runtime dependencies.

Start with the unmodified assets and use the same pose file for all bodies.
See docs/QUALITY.md for the capture and the independent checks.

To round the driver's collar on an already fitted suit, without poses or
PyTorch, run python tools/fit-suits.py --collar-only out
"""
from pathlib import Path
import argparse
import base64
import gzip
import json
import struct

import numpy as np


def palette(frames, device, crew):
    import torch
    # Native layout is four columns of three numbers. Remove world translation
    # before converting to floats, and remove the scale of the whole performer.
    p = np.asarray(frames, dtype=np.float64).reshape(len(frames), -1, 4, 3)
    p[:, :, 3] -= p[:, :1, 3].copy()
    if crew:
        p /= np.linalg.norm(p[:, 0, 0], axis=1)[:, None, None, None]
    if not np.isfinite(p).all():
        raise ValueError("Non-finite pose matrix")
    return torch.as_tensor(p.transpose(1, 0, 2, 3).copy(), device=device, dtype=torch.float32)


def fit(points, faces, bones, original, free, frames, steps, influence):
    import torch
    # Tie duplicate UV corners. The same weld must survive the fit and the
    # final byte rounding. Leave rigid parts and single-weight vertices alone.
    key = np.column_stack((np.rint(points * 65536), bones, original))
    _, pick, parent = np.unique(key, axis=0, return_index=True, return_inverse=True)
    parent = parent.ravel()
    pts, ids, old = points[pick], bones[pick], original[pick]
    movable = np.logical_and(free[pick], np.count_nonzero(old, axis=1) > 1)
    face = parent[faces]
    edge = np.concatenate([face[:, [0, 1]], face[:, [1, 2]], face[:, [2, 0]]])
    a, b = np.unique(np.sort(edge, axis=1), axis=0).T
    distance = np.linalg.norm(pts[a] - pts[b], axis=1)
    take = (movable[a] | movable[b]) & (distance > .003) & (distance < .18)
    if not take.any():
        return original
    device = frames.device
    left, right = (torch.as_tensor(i[take], device=device, dtype=torch.long) for i in (a, b))
    inv = torch.as_tensor(1 / distance[take], device=device, dtype=torch.float32)
    source = torch.as_tensor(old / 255, device=device, dtype=torch.float32)
    active = torch.as_tensor(movable, device=device)[:, None] & (source > 0)
    P = torch.as_tensor(np.column_stack((pts, np.ones(len(pts)))), device=device, dtype=torch.float32)
    actions = []
    for j in range(ids.shape[1]):
        A = frames[torch.as_tensor(ids[:, j], device=device, dtype=torch.long)]
        actions.append(torch.einsum('nsij,ni->nsj', A, P))
    bank = torch.stack(actions, dim=2)
    del A, actions
    weights = source.clone().requires_grad_(True)
    opt = torch.optim.Adam([weights], lr=.006)
    for step in range(steps):
        if step == int(steps * .72):
            opt.param_groups[0]['lr'] = .0014
        batch = torch.randperm(bank.shape[1], device=device)[:48]
        sample = bank.index_select(1, batch)
        posed = (weights[:, None, :, None] * sample).sum(2)
        drift = ((weights - source)[:, None, :, None] * sample).sum(2)
        direction = (posed[left] - posed[right]) * inv[:, None, None]
        change = (drift[left] - drift[right]) * inv[:, None, None]
        ratio = torch.linalg.vector_norm(direction, dim=-1)
        # Discourage a strip of cloth turning inside out to get a better
        # length. Reversals are especially easy at a deeply bent elbow.
        original_direction = direction - change
        facing = (direction * original_direction).sum(-1) / torch.linalg.vector_norm(original_direction, dim=-1).clamp_min(.05)
        # A wrinkle is fine. The expensive errors are a collapsing fold or
        # fabric stretched thin. Limit movement away from the sculpted body.
        strain = ((ratio - 1).square() + 12 * (ratio - 1.45).relu().square()
                  + 35 * (.62 - ratio).relu().square() + 8 * (.39 - facing).relu().square()
                  + .15 * change.square().sum(-1))
        loss = strain.mean() + 19 * drift.square().sum(-1).mean() + .12 * (weights - source).square().sum(-1).mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        with torch.no_grad():
            # The sum of the weights is fixed. Center the gradient in that
            # plane so that a common translation cannot influence the fit.
            g = weights.grad
            g -= (g * active).sum(1, keepdim=True) / active.sum(1, keepdim=True).clamp_min(1)
            g.mul_(active)
            opt.step()
            w = torch.where(active, weights.clamp_min(0), source)
            w = w / w.sum(1, keepdim=True).clamp_min(.1)
            delta = w - source
            limit = delta.abs().amax(dim=1, keepdim=True).clamp_min(.14)
            weights.copy_(source + delta * (.14 / limit))

    # Largest remainder keeps byte weights summing to exactly 255.
    raw = weights.detach().cpu().numpy().astype(np.float64)
    if not np.isfinite(raw).all():
        raise ValueError("Non-finite fit")
    strength = influence[pick, None]
    raw = old / 255 + strength * (raw - old / 255)
    raw *= 255 / raw.sum(axis=1, keepdims=True)
    integer = np.floor(raw).astype(int)
    order = np.argsort(integer - raw, axis=1, kind="stable")
    for k in range(ids.shape[1]):
        rows = np.flatnonzero(integer.sum(axis=1) < 255)
        integer[rows, order[rows, k]] += 1
    integer[~movable] = old[~movable]
    if not (np.all(integer.sum(axis=1) == 255) and np.all(integer >= 0) and np.all(integer[old == 0] == 0)):
        raise ValueError("Invalid output weights")
    return integer[parent].astype(np.uint8)


def round_collar(xyz, normals, faces, suit, lo, span):
    # shapes.py raises the back of the stand collar by 12 mm at z = 0.
    # Turn that vertical step into a ramp along each side of the ellipse.
    points = lo + xyz / 65535 * span
    x, y, z = points.T
    band = suit & (np.abs(x) < .080) & (np.abs(z) < .041) & (y > 1.510)
    if not np.any(band & (np.abs(z) < .004) & (y > 1.545)):
        return 0  # no raised edge at the seam, including an already rounded asset

    def smooth(t):
        t = np.clip(t, 0, 1)
        return t * t * (3 - 2 * t)

    # Ease the two lips toward their midpoint at 1.544 m. Separate them
    # along the 70 mm ellipse to keep the top faces from collapsing.
    fade = smooth((y - 1.510) / .025) * smooth((.041 - np.abs(z)) / .036)
    d = fade[band] * np.clip(y[band] - 1.544, -.006, .006)
    old = z[band] + .017
    adjusted = points[band]
    adjusted[:, 0] *= np.sqrt((.070**2 - (old - d)**2) / (.070**2 - old**2))
    adjusted[:, 1] -= .82 * d
    adjusted[:, 2] -= d
    xyz[band] = np.rint((adjusted - lo) / span * 65535)

    # Rebuild only the local normals from the final, quantized triangles.
    # Sum by position so duplicated texture seams share their lighting.
    tris = faces[band[faces].any(axis=1)]
    rounded = lo + xyz / 65535 * span

    def area(p):
        a, b, c = p[tris.T]
        return np.cross(b - a, c - a)

    def unit(v):
        size = np.linalg.norm(v, axis=1, keepdims=True)
        if not np.all(size > 0):
            raise ValueError("Invalid collar normal")
        return v / size

    before, after = area(points), area(rounded)
    if np.any((before * after).sum(axis=1) <= 0):
        raise ValueError("Folded collar triangle")
    _, weld = np.unique(xyz, axis=0, return_inverse=True)
    weld = weld.ravel()
    total = np.zeros_like(points)
    length = np.linalg.norm(after, axis=1)
    for i, j, k in ((0, 1, 2), (1, 2, 0), (2, 0, 1)):
        v = tris[:, i]
        a, b = rounded[tris[:, j]] - rounded[v], rounded[tris[:, k]] - rounded[v]
        angle = np.arctan2(length, (a * b).sum(axis=1))
        np.add.at(total, weld[v], after * (angle / length)[:, None])
    source = normals[band] / 127
    n = source + fade[band, None] * (unit(total[weld[band]]) - source)
    normals[band] = np.rint(unit(n) * 127)
    return int(band.sum())


def driver(root, out, frames, steps):
    name = 'driver-figure-mesh.js'
    text = (root / 'js' / name).read_text(encoding='utf-8')
    header, data = text.split('export const FIGURE_DATA = "')
    model = json.loads(header.split('export const FIGURE = ')[1].split(';')[0])
    n, m = model['vertices'], model['triangles']
    raw = bytearray(base64.b64decode(data.split('"')[0]))
    if len(raw) != n * 20 + m * 6:
        raise ValueError('Unknown driver format')
    xyz = np.frombuffer(raw, '<u2', 3 * n).reshape(-1, 3)
    lo = np.array(model['lo'])
    span = np.array(model['hi']) - lo
    faces = np.frombuffer(raw, '<u2', m * 3, n * 10).reshape(-1, 3)
    bones = np.frombuffer(raw, 'u1', n * 3, 13 * n + m * 6).reshape(-1, 3)
    w = np.frombuffer(raw, 'u1', 2 * n, 16 * n + m * 6).reshape(-1, 2)
    free = np.frombuffer(raw, 'u1', n, len(raw) - n) == 0
    if frames is not None:
        points = lo + xyz / 65535 * span
        old = np.column_stack((w, 255 - w.sum(axis=1, dtype=np.int32)))
        # The legs meet at the gusset. Blend back to the prior fit by the waist.
        influence = np.clip((1.03 - points[:, 1]) / .12, 0, 1)
        tuned = fit(points, faces, bones, old, free, frames, steps, influence)
        w[:] = tuned[:, :2]
        print('driver', int(np.any(tuned != old, axis=1).sum()), 'corners fitted', flush=True)
    normals = np.frombuffer(raw, 'i1', n * 3, 10 * n + 6 * m).reshape(-1, 3)
    print('collar', round_collar(xyz, normals, faces, free, lo, span), 'corners rounded', flush=True)
    head = header.replace('figure.py. Do not edit.', 'figure.py and tools/fit-suits.py. Do not edit.')
    (out / name).write_text(head + 'export const FIGURE_DATA = "' + base64.b64encode(raw).decode() + '";\n',
                            encoding='utf-8', newline='\n')

def crew(root, out, frames, steps):
    raw = bytearray(gzip.decompress((root / 'models' / 'crew.bin').read_bytes()))
    if raw[:8] != b'CREW\x01\x00\x00\x00':
        raise ValueError('Unknown crew format')
    # Eight body styles at three distances. Leave all ten equipment meshes
    # after these untouched. Positions use zig-zag coded deltas in mm/4.096.
    at = 16 + 34 * 16
    for part in range(24):
        n, count = struct.unpack_from('<II', raw, 16 + part * 16)
        def words(offset, size):
            a = np.frombuffer(raw, 'u1', 2 * size, offset).astype(np.int32)
            return a[:size] + (a[size:] << 8)
        bits = np.stack([words(at + k * 2 * n, n) for k in range(3)], axis=1)
        points = np.cumsum((bits >> 1) ^ -(bits & 1), axis=0) / 4096
        bones = np.frombuffer(raw, 'u1', 4 * n, at + n * 12).reshape(4, n).T
        w = np.frombuffer(raw, 'u1', 3 * n, at + n * 16).reshape(3, n).T
        old = np.column_stack((w, 255 - w.sum(axis=1, dtype=np.int32)))
        at += 20 * n
        code = words(at, count)
        faces = (np.cumsum(code == 0) - (code == 0) - code).reshape(-1, 3)
        at += count * 2
        if faces.min() < 0 or faces.max() >= n:
            raise ValueError('Invalid crew topology')
        # Skip any vertex controlled by head, hands or boots. Keep the
        # fitted palm and sole contacts and the head/face join identical.
        anchor = [3, 4, 9, 10, 11, 12, 17, 22, 23, 24, 25, 30]
        free = ~np.any(np.isin(bones, anchor) & (old > 0), axis=1)
        free &= points[:, 1] > .17
        # Anchor the front zipper and belt. Let the correction grow
        # gradually onto the sleeves, hips and knees.
        x, y, _ = points.T
        influence = np.maximum(np.clip((np.abs(x) - .10) / .12, 0, 1),
                               np.clip((1.0 - y) / .14, 0, 1))
        tuned = fit(points, faces, bones, old, free, frames, steps, influence)
        w[:] = tuned[:, :3]
        print('crew', part, int(np.any(tuned != old, axis=1).sum()), 'corners fitted', flush=True)
    (out / 'crew.bin').write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('poses', nargs='?', type=Path, help='JSON from body_shape.mjs --poses')
    ap.add_argument('out', type=Path, help='new directory for generated files')
    ap.add_argument('--collar-only', action='store_true', help='round the driver collar without fitting weights')
    ap.add_argument('--assets', type=Path, default=Path('worker/public'))
    ap.add_argument('--device', choices=['cpu', 'cuda'], default='cpu')
    ap.add_argument('--steps', type=int, default=145)
    args = ap.parse_args()
    if args.collar_only:
        if args.poses is not None:
            ap.error('omit the pose file with --collar-only')
        args.out.mkdir(parents=True, exist_ok=False)
        driver(args.assets, args.out, None, 0)
        return
    if args.poses is None:
        ap.error('a pose file is required unless using --collar-only')
    import torch
    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    torch.manual_seed(725)
    args.out.mkdir(parents=True, exist_ok=False)
    data = json.loads(args.poses.read_text(encoding='utf-8'))
    driver(args.assets, args.out, palette(data['driver'], args.device, False), args.steps)
    crew(args.assets, args.out, palette(data['crew'], args.device, True), args.steps)


if __name__ == '__main__':
    main()
