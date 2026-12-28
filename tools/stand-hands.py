#!/usr/bin/env python3
"""Use the close mesh as a reference for the second row's fingers.

Rebuild with the original packed cast (from 22b07a3) as input.
  node tools/crowd-escape.mjs --landmarks > contacts.json  (GPU queue)
  python tools/stand-hands.py contacts.json input.bin output.bin

Each replacement uses the original rest points and skin bindings. Keep the
first and third levels, the hair and the texture sheets exactly as supplied.
"""
import argparse
import collections
import gzip
import json
import math
from pathlib import Path
import struct


def sub(a, b):
    return a[0] - b[0], a[1] - b[1], a[2] - b[2]


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def normal(a, b, c):
    x, y, z = sub(b, a)
    u, v, w = sub(c, a)
    n = (y * w - z * v, z * u - x * w, x * v - y * u)
    r = max(1e-12, math.sqrt(dot(n, n)))
    return tuple(t / r for t in n)


def edges(face):
    a, b, c = face
    return (a, b), (b, c), (c, a)


def rim(points, faces, arm):
    # UV seams share positions but can have different indices.
    border = {}
    for tri in faces:
        for a, b in edges(tri):
            if min(arm[a], arm[b]) < 60:
                continue
            x, y = points[a], points[b]
            if (y, x) in border:
                del border[y, x]
            elif x != y:
                assert (x, y) not in border
                border[x, y] = (a, b)
    start = {x: (a, b) for (x, _), (a, b) in border.items()}
    assert len(start) == len(border)
    loops = {}
    while start:
        p = first = next(iter(start))
        loop = []
        while p in start:
            a, b = start.pop(p)
            loop.append((a, b))
            p = points[b]
        assert first == p and len(loop) >= 3
        loops[p[0] > 0] = loop
    assert len(loops) == 2
    return loops


def stitch(points, normals, sleeve, hand):
    # Unroll the two boundaries. Find the shortest path advancing once
    # along each edge. Penalize inward faces and long diagonals.
    def facing(tri):
        n = normal(*(points[v] for v in tri))
        return sum(dot(n, normals[v]) for v in tri) / 381

    h = [(b, a) for a, b in reversed(hand)]
    width, height = len(sleeve), len(h)
    best = math.inf
    for off in range(height):
        path = {(0, 0): (0, [])}
        for x in range(width + 1):
            a, b = sleeve[x % width]
            for y in range(height + 1):
                c, d = h[(off + y) % height]
                score, chain = path[x, y]
                for i, j, tri in ((x + 1, y, (b, a, c)), (x, y + 1, (c, d, a))):
                    if i > width or j > height:
                        continue
                    alignment = facing(tri)
                    span = sub(points[a], points[c])
                    cost = score + dot(span, span) + 23_000_000 * (1 - alignment) ** 2 + 1e10 * max(0, .28 - alignment)
                    if (i, j) not in path or cost < path[i, j][0]:
                        path[i, j] = cost, chain + [tri]
        score, strip = path[width, height]
        if score < best:
            best, winner = score, strip

    # Two edges on the hand rim can form a notch pointing away from
    # the cuff. A sliver fanning out to the cuff then turns inside out
    # under wrist flexion. Bridge that notch with a diagonal on the hand
    # itself, keeping all skin bindings and the triangle count intact.
    def quality(face):
        # Altitude divided by the longest side, independent of scale.
        a, b, c = (points[v] for v in face)
        x, y = sub(b, a), sub(c, a)
        area = math.sqrt(max(0, dot(x, x) * dot(y, y) - dot(x, y) ** 2))
        z = sub(c, b)
        return area / max(1, dot(x, x), dot(y, y), dot(z, z))

    for i in range(len(winner)):
        u, v, cuff = winner[i - 1]
        w, y, end = winner[i]
        if points[v] != points[w] or points[cuff] != points[end]:
            continue
        old = min(quality(winner[i - 1]), quality(winner[i]))
        if old >= .08:
            continue
        trial = (u, v, y), (u, y, cuff)
        if min(map(quality, trial)) < max(.18, 2 * old):
            continue
        if all(facing(t) > .45 for t in trial):
            winner[i - 1], winner[i] = trial
    return winner


def simplify(points, faces, locked, budget, normals):
    # Weld positions only for the topology test. A surviving corner keeps
    # its original normal and bone weights. UVs are refitted later. End-point
    # collapses preserve the artist's grip and the clearance at the wrist.
    source = collections.defaultdict(set)
    for face in faces:
        for v in face:
            source[points[v]].add(v)
    active = {}
    planes = collections.defaultdict(list)
    for k, face in enumerate(faces):
        p = tuple(points[v] for v in face)
        if len(set(p)) < 3:
            continue
        active[k] = face
        n = normal(*p)
        for q in p:
            planes[q].append((n, dot(q, n)))
    while len(active) > budget:
        links = collections.defaultdict(set)
        near = collections.defaultdict(set)
        norms = {}
        for k, face in active.items():
            p = tuple(points[v] for v in face)
            norms[k] = normal(*p)
            for x, y in edges(p):
                near[x].add(k)
                links[x].add(y)
                links[y].add(x)

        # Avoid joining separate fingers across a small gap. Only a
        # manifold internal edge with two common neighbours can collapse.
        choices = []
        for x, neighbours in links.items():
            if x in locked:
                continue
            for y in sorted(neighbours):
                if len(neighbours & links[y]) != 2 or len(near[x] & near[y]) != 2:
                    continue
                cost = sum((dot(y, n) - d) ** 2 for n, d in planes[x])
                diff = sub(x, y)
                cost += .07 * dot(diff, diff)
                choices.append((cost, x, y))
        blocked = set()
        before = len(active)
        for cost, x, y in sorted(choices):
            if len(active) <= budget:
                break
            if x in blocked or y in blocked:
                continue
            patch = {}
            for k in near[x] - near[y]:
                n = normal(*(y if points[v] == x else points[v] for v in active[k]))
                pick = max(source[y], key=lambda v: (dot(normals[v], n), -v))
                face = tuple(pick if points[v] == x else v for v in active[k])
                if dot(norms[k], n) < .32 or sum(dot(normals[v], n) for v in face) < 40:
                    break
                patch[k] = face
            else:
                for k in near[x] & near[y]:
                    del active[k]
                active.update(patch)
                planes[y].extend(planes[x])
                blocked.update(links[x] | links[y])
        if len(active) == before:
            raise ValueError("No safe collapse left")
    return list(active.values())


FIELDS = {"pos": "h", "nrm": "b", "uv": "H", "bone": "B", "wt": "B", "ex": "B", "idx": "H"}



def lip(points, body, arrays, faces, target):
    # Recover the central lip line. Index it on the existing front face,
    # preserving texture coordinates and all skin weights. In profile
    # the lower-detail chin otherwise misses the cup or projects over it.
    y, z = target
    mat = body["bind"][2]
    local = {}
    for tri in faces:
        for v in tri:
            if arrays["bone"][v][0] != 2 or arrays["ex"][v][0]:
                continue
            xyz = tuple(sum(points[v][j] * mat[3*k+j] * 2 / 32767 for j in range(3))
                        + mat[k+9] for k in range(3))
            if xyz[2] > .05 and abs(xyz[0]) < .08 and abs(xyz[1]-y) < .08:
                local[v] = xyz
    for i, tri in enumerate(faces):
        if not all(v in local for v in tri):
            continue
        a, b, c = [local[v] for v in tri]
        bx, by, _ = sub(b, a)
        cx, cy, _ = sub(c, a)
        area = bx*cy - by*cx
        if area <= 1e-9:
            continue
        u = (-a[0]*cy - (y-a[1])*cx) / area
        v = ((y-a[1])*bx + a[0]*by) / area
        bary = 1-u-v, u, v
        if min(bary) < 0:
            continue
        # Match the depth measured on the detailed mesh (<= 4 mm).
        at = len(points)
        nearest = tri[bary.index(max(bary))]
        depth = z - sum(t * local[v][2] for v, t in zip(tri, bary))
        if abs(depth) > .004:
            raise ValueError("Lip reference outside expected surface")
        for name, table in arrays.items():
            if name in ("bone", "wt", "ex"):
                table.append(table[nearest])
                continue
            row = [sum(t * table[v][k] for v, t in zip(tri, bary)) for k in range(4)]
            if name == "pos":
                for k in range(3):
                    row[k] += depth * mat[6+k] * 32767 / 2
            table.append(tuple(map(round, row)))
        points.append(arrays["pos"][-1][:3])
        # A central patch attached partly to either shoulder can move
        # the mouth off the straw as the head turns. Fade those residual
        # weights through the cheek. Keep the original neck blend.
        local[at] = (0, y, z)
        for v, xyz in local.items():
            radius = math.dist(xyz, local[at])
            if radius >= .061:
                continue
            t = radius / .061
            gain = .60 + .40 * t*t * (3 - 2*t)
            rest = [round(w * gain) for w in arrays["wt"][v][1:]]
            arrays["wt"][v] = (255 - sum(rest), *rest)
        faces[i:i+1] = [(a, b, at) for a, b in edges(tri)]
        return
    raise ValueError("No central lip triangle on " + body["name"])

def hand_uv(arrays, reference, triangles):
    """Transfer the original medium-detail skin, including both UV seams.

    The low-poly forearm occupies two panels in the mask atlas. A seam
    triangle joining its edge to a finger from the fine mesh would otherwise
    interpolate over unrelated garments. Use one panel per face and split
    shared corners only for UVs. All skinning and contact data stay intact.
    """
    pos, uv, nrm = arrays["pos"], arrays["uv"], arrays["nrm"]
    panels = collections.defaultdict(list)
    for i in reference:
        # The sheet has two rows of people, each with two arm panels.
        panels[pos[i][0] > 0, (uv[i][1] >> 14) & 1].append(i)

    samples = {}
    for v in sorted({i for t in triangles for i in t}):
        for panel in (0, 1):
            # Include a small normal penalty so the back and palm take
            # different panels even at the thin end of a finger. In packed
            # units a 90 degree difference counts like 19 mm of distance.
            pool = panels[pos[v][0] > 0, panel]
            dist = []
            for j in pool:
                d = sub(pos[v], pos[j])
                dn = sub(nrm[v], nrm[j])
                dist.append((dot(d, d) + 3 * dot(dn, dn), j))
            dist.sort()
            near = dist[:4]
            weights = [1 / (d + 1) for d, _ in near]
            xy = tuple(round(sum(w * uv[i][k] for w, (_, i) in zip(weights, near))
                             / sum(weights)) for k in range(2))
            samples[v, panel] = dist[0][0], xy

    corners = {}

    def corner(v, panel):
        xy = samples[v, panel][1]
        if uv[v][:2] == xy:
            return v
        if (v, panel) not in corners:
            corners[v, panel] = len(pos)
            for name, field in arrays.items():
                field.append(xy + field[v][2:] if name == "uv" else field[v])
        return corners[v, panel]

    fitted = []
    for tri in triangles:
        panel = min((0, 1), key=lambda k: sum(samples[v, k][0] for v in tri))
        mapped = tuple(corner(v, panel) for v in tri)
        # A continuous strip on the 1920 x 768 masks runs around 100
        # pixels per metre. Allow foreshortening and sub-texel edges,
        # but reject any collapsed edge that jumps across the atlas.
        for a, b in edges(mapped):
            du = (uv[a][0] - uv[b][0]) * 1920 / 65535
            dv = (uv[a][1] - uv[b][1]) * 768 / 65535
            delta = sub(pos[a], pos[b])
            if du*du + dv*dv > 1 + (512 * 2 / 32767)**2 * dot(delta, delta):
                raise ValueError("Discontinuous hand UV")
        fitted.append(mapped)
    return fitted


# Elbow quads in the original 22b07a3 medium mesh. Each entry lists
# the tip, the shared edge in winding order and the opposite tip. Apply
# them in order because the next quad can share a triangle with the last.
# The new diagonals follow a bent elbow without stretching across its
# inside crease. Keep all four corners, their bindings and the UV islands.
ELBOWS = {
    "woman": [(563, 564, 548, 561)],
    "child": [(588, 583, 596, 587), (588, 583, 587, 578)],
    "heavy": [(486, 460, 489, 469), (991, 1003, 977, 980)],
    "dress": [(577, 586, 575, 600), (577, 600, 575, 582)],
}


def fit_elbow(name, base, faces, uv):
    def area(t):
        x, y, z = (uv[j] for j in t)
        return (y[0] - x[0]) * (z[1] - x[1]) - (y[1] - x[1]) * (z[0] - x[0])

    for quad in ELBOWS.get(name, ()):
        a, b, c, d = (base + i for i in quad)
        pair = [(i, t) for i, t in enumerate(faces) if b in t and c in t]
        if len(pair) != 2:
            raise ValueError("Missing elbow edge on " + name)
        for i, old in pair:
            if a in old and (b, c) in edges(old):
                new = (a, b, d)
            elif d in old and (c, b) in edges(old):
                new = (d, c, a)
            else:
                raise ValueError("Unexpected elbow topology on " + name)
            if area(old) * area(new) <= 0:
                raise ValueError("Inverted elbow UV on " + name)
            faces[i] = new


# Decimation loses the rounded upper surface of the thighs. Recover
# its depth in millimetres at the original second-level vertices (incl.
# duplicate corners at UV seams). Fitted to the signed palm clearance
# over seated poses, using barycentric weights and smoothing between
# adjacent vertices. Keep the silhouettes, skin weights and UVs.
LAP_MM = {
    "man": {
        132: 6, 172: 7, 176: 13, 199: 13, 317: 4, 327: 7, 351: 8, 372: 10,
        385: 9, 393: 7, 415: 11, 423: 4, 755: 13,
    },
    "woman": {
        106: 4, 129: 5, 152: 4, 159: 4, 203: 8, 344: 5, 346: 3, 387: 2,
        408: 6, 632: 4, 651: 5, 905: 2, 924: 6,
    },
    "child": {
        97: 17, 139: 7, 140: 1, 149: 5, 173: 11, 180: 5, 188: 6, 203: 4,
        210: 7, 211: 7, 238: 6, 333: 11, 362: 17, 380: 2, 403: 12, 423: 13,
        439: 14, 447: 16,
    },
    "heavy": {
        146: 4, 176: 4, 209: 13, 258: 22, 301: 13, 303: 6, 367: 12, 407: 8,
    },
    "elder": {
        99: 6, 121: 9, 137: 10, 141: 4, 143: 10, 188: 5, 190: 13, 213: 11,
        218: 11, 287: 22, 300: 2, 327: 13, 337: 6, 341: 8, 371: 4, 376: 10,
        395: 9, 402: 5, 433: 6, 638: 6, 662: 9, 764: 11,
    },
    "jacket": {
        104: 14, 129: 16, 135: 8, 143: 22, 145: 17, 163: 16, 175: 13, 192: 21,
        235: 13, 340: 4, 345: 7, 371: 3, 396: 14,
    },
    "dress": {
        126: 22, 132: 22, 141: 19, 145: 5, 163: 7, 169: 9, 196: 16, 200: 7,
        201: 8, 241: 11, 383: 3, 393: 13, 424: 22, 679: 22, 741: 8, 927: 3,
        941: 13, 971: 22,
    },
}


def fit_lap(name, base, arrays, faces):
    pos = arrays["pos"]
    before = pos.copy()
    changes = LAP_MM[name]
    for i, dz in changes.items():
        v = base + i
        x, y, z, w = pos[v]
        if any(arrays["ex"][v][:2]) or not 7100 < y < 14500 or z < -100:
            raise ValueError(f"Expected front trouser or skirt panel on {name} at {i}")
        pos[v] = x, y, z + round(dz * 16.384), w
    # Never split the fabric along a texture seam or turn a face inward.
    panel = {}
    for v in range(base, len(pos)):
        if panel.setdefault(before[v][:3], pos[v][:3]) != pos[v][:3]:
            raise ValueError(f"Open cloth seam on {name} at {v-base}")
    for tri in faces:
        if not any(v-base in changes for v in tri):
            continue
        a, b = (normal(*(points[v] for v in tri)) for points in (before, pos))
        if dot(a, b) <= 0:
            raise ValueError(f"Folded lap on {name} at {[v-base for v in tri]}")


def rebuild(raw, body, budget, anchors, lip_yz):
    arrays = {name: [] for name in FIELDS if name != "idx"}
    layers = []
    for level, model in enumerate(body["lods"][:2]):
        base = len(arrays["pos"])
        for name, out in arrays.items():
            off, n = model[name]
            a = raw[off:].cast(FIELDS[name])[:n]
            out.extend(tuple(a[i:i + 4]) for i in range(0, n, 4))
        off, n = model["idx"]
        idx = raw[off:].cast("H")[:n]
        arm = [a[1] if a[0] == 0 else 0 for a in arrays["ex"]]
        if level == 1:
            reference = [i for i in range(base, len(arm)) if arm[i] >= 60]
        keep = []
        for i in range(0, n, 3):
            face = tuple(base + k for k in idx[i:i + 3])
            coords = [arm[v] for v in face]
            if (min(coords) >= 157 if level == 0 else max(coords) < 157):
                keep.append(face)
        layers.append(keep)

    hands, body_faces = layers
    fit_elbow(body["name"], body["lods"][0]["n"], body_faces, arrays["uv"])
    fit_lap(body["name"], body["lods"][0]["n"], arrays, body_faces)
    points = [p[:3] for p in arrays["pos"]]
    ends = rim(points, hands, arm)
    cuffs = rim(points, body_faces, arm)
    locked = {points[a] for loop in ends.values() for a, b in loop}
    locked.update(tuple(map(int, p.split("/"))) for p in anchors)
    lip(points, body, arrays, body_faces, lip_yz)
    arm.append(0)
    seam = []
    for right in (False, True):
        seam.extend(stitch(points, arrays["nrm"], cuffs[right], ends[right]))
    fingers = simplify(points, hands, locked, budget - len(body_faces) - len(seam), arrays["nrm"])
    faces = body_faces + seam + fingers
    # The UV seam can duplicate corners, but every physical edge of the
    # replacement must have exactly one neighbour in the opposite winding.
    uses = collections.Counter((points[a], points[b]) for tri in faces
                               for a, b in edges(tri) if min(arm[a], arm[b]) >= 125)
    if not all(x != y and uses[x, y] == uses[y, x] == 1 for x, y in uses):
        raise ValueError("Open or folded wrist on " + body["name"])
    if any(sum(dot(normal(*(points[v] for v in tri)), arrays["nrm"][j])
               for j in tri) <= 0 for tri in seam):
        raise ValueError("Inward seam on " + body["name"])
    faces = body_faces + hand_uv(arrays, reference, seam + fingers)
    used = sorted({v for tri in faces for v in tri})
    mapping = {v: i for i, v in enumerate(used)}
    data = {k: [c for v in used for c in array[v]] for k, array in arrays.items()}
    data["idx"] = [mapping[v] for face in faces for v in face]
    print(body["name"], len(hands), "to", len(fingers), "hand triangles,", len(seam),
          "at wrists,", len(faces), "total before hair and hats")
    return data


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("contacts", type=Path, help="JSON from crowd-escape.mjs --landmarks")
    p.add_argument("source", type=Path)
    p.add_argument("destination", type=Path)
    args = p.parse_args()
    if args.source.resolve() == args.destination.resolve():
        p.error("Provide a separate output file to keep the original mesh.")
    data = gzip.decompress(args.source.read_bytes())
    size, = struct.unpack_from("<I", data)
    header = json.loads(data[4:4 + size])
    raw = memoryview(data)[4 + size:]
    packed = bytearray()

    def emit(kind, values):
        packed.extend(b"\0" * (-len(packed) % 4))
        pos = len(packed)
        packed.extend(struct.pack(f"<{len(values)}{kind}", *values))
        return [pos, len(values)]

    budget = 1998 - 2 * (header["nt"] // 2) * (2 * 5 - 3)
    if any(body["lods"][1]["tris"] >= budget for body in header["sexes"]):
        p.error("Expected the original people.bin from 22b07a3")
    report = json.loads(args.contacts.read_text(encoding="utf-8-sig"))
    for i, body in enumerate(header["sexes"]):
        refined = rebuild(raw, body, budget, report["gestures"]["anchors"][i], report["gestures"]["lips"][i])
        for lod, model in enumerate(body["lods"]):
            for name, kind in FIELDS.items():
                off, n = model[name]
                values = refined[name] if lod == 1 else raw[off:].cast(kind)[:n]
                model[name] = emit(kind, values)
            if lod == 1:
                model.update(n=len(refined["pos"]) // 4, tris=len(refined["idx"]) // 3)
        off, n = body["grid"]
        body["grid"] = emit("h", raw[off:].cast("h")[:n])

    info = json.dumps(header, separators=(",", ":")).encode()
    info += b" " * (-len(info) % 4)
    args.destination.write_bytes(gzip.compress(struct.pack("<I", len(info)) + info + packed, mtime=0))


if __name__ == "__main__":
    main()
