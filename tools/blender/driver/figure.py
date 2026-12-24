"""Builds worker/public/js/driver-figure-mesh.js from shapes.py.  python figure.py <out.js> [only,these,parts]

Marching cubes at a few millimetres (the head surround is a plain strip), reduced by edge collapse, then normals and shade from the distance field, bone weights
and texture places by formula. Needs numpy, scikit-image, scipy and pymeshlab.
"""
import base64, hashlib, inspect, json, os, sys, time
import numpy as np
from pathlib import Path
from scipy import sparse
from skimage import measure
import pymeshlab
import shapes as S

B = {n: i for i, n in enumerate(["pelvis", "spine", "chest", "neck", "head"]
     + [a + s for s in "LR" for a in ("clav", "upper", "fore", "half", "twist", "hand", "index1", "index2", "finger1", "finger2", "thumb1", "thumb2")]
     + [a + s for s in "LR" for a in ("thigh", "shin", "foot", "toe")]
     + ["helmet", "hairA", "hairB", "cloth", "wheel", "headrest", "hans"])}
SUIT, GLOVE, BOOT, SKIN, HAIR, HELMET, CARBON, CLOTH, FOAM, SOLE = range(10)
ss = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
MIR = lambda b: (b.replace("L", "R") if b[-1] == "L" else b)

def field(fn, p, chunk=400000):
    out = np.empty(len(p), np.float32)
    for i in range(0, len(p), chunk): out[i:i + chunk] = fn(p[i:i + chunk])
    return out
def surface(fn, lo, hi, h, tris, keep=None):
    """As _surface, kept in the folder FIGURE_CACHE names, so that a change of weights does not cost ten minutes."""
    where = os.environ.get("FIGURE_CACHE"); src = "".join(inspect.getsource(g) for n, g in sorted(vars(S).items()) if inspect.isfunction(g) and (g is fn or n in fn.__code__.co_names or n in ("limb", "cone", "ell", "smin", "smax", "folds", "table", "mirrored")))
    key = hashlib.md5((src + repr((tuple(lo), tuple(hi), h, tris)) + (keep.__name__ if keep else "")).encode()).hexdigest()[:16]; f = Path(where) / f"{fn.__name__}-{key}.npz" if where else None
    if f and f.exists(): d = np.load(f); return d["v"], d["f"], d["n"]
    v, t, n = _surface(fn, lo, hi, h, tris, keep)
    if f: f.parent.mkdir(parents=True, exist_ok=True); np.savez_compressed(f, v=v, f=t, n=n)
    return v, t, n
def _surface(fn, lo, hi, h, tris, keep=None):
    lo = np.array(lo, float); hi = np.array(hi, float); n = np.ceil((hi - lo) / h).astype(int) + 1
    g = np.stack(np.meshgrid(*[lo[i] + h * np.arange(n[i]) for i in range(3)], indexing="ij"), -1).reshape(-1, 3)
    d = field(fn, g).reshape(n); v, f, _, _ = measure.marching_cubes(d, 0.0, spacing=(h, h, h)); v = v + lo; f = f[:, ::-1]
    ms = pymeshlab.MeshSet(); q = np.ones(len(v)) if keep is None else keep(v)
    ms.add_mesh(pymeshlab.Mesh(v.astype(float), f.astype(np.int32), v_scalar_array=q.astype(float)))
    ms.meshing_remove_connected_component_by_face_number(mincomponentsize=60)
    ms.meshing_decimation_quadric_edge_collapse(targetfacenum=tris, qualitythr=0.42, preservenormal=True, optimalplacement=True, planarquadric=True, planarweight=0.0006, qualityweight=keep is not None)
    m = ms.current_mesh(); v = m.vertex_matrix(); f = m.face_matrix()
    nrm = grad(fn, v, h * 0.8)
    fn_ = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])  # outward winding
    if (np.einsum("ij,ij->i", fn_, nrm[f].mean(1)) < 0).mean() > 0.5: f = f[:, ::-1]
    for _ in range(2): v = v - nrm * field(fn, v)[:, None] * 0.8       # back onto the true surface
    return v, f, nrm
def grad(fn, v, e):
    g = np.stack([field(fn, v + e * a) - field(fn, v - e * a) for a in np.eye(3)], -1); return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
def shade(fn, v, n):
    """How open the sky is above each point: 0 closed, 1 open."""
    k = np.ones(len(v))
    for h, w in ((0.012, 0.30), (0.028, 0.30), (0.06, 0.28), (0.12, 0.22)): k -= w * np.clip(1 - field(fn, v + n * h) / h, 0, 1)
    return np.clip(k, 0, 1)
def soften(w, f, n, it):
    e = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]); e = np.concatenate([e, e[:, ::-1]]); A = sparse.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), (n, n)).tocsr(); A.data[:] = 1
    A = sparse.diags(1 / np.maximum(A.sum(1).A1 if hasattr(A.sum(1), "A1") else np.asarray(A.sum(1)).ravel(), 1)) @ A
    for _ in range(it): w = 0.5 * w + 0.5 * (A @ w)
    return w

parts = []
def add(name, v, f, n, ao, w, uv, part):
    """uv(v, tri centre, tri normal) gives chart places per corner; corners that differ become separate vertices."""
    c = v[f].mean(1); corner = uv(v[f], c); key = np.concatenate([f.reshape(-1, 1), np.round(corner.reshape(-1, 2) * 8192).astype(int)], 1)
    u, inv = np.unique(key, axis=0, return_inverse=True); src = u[:, 0]
    order = np.argsort(-w[src], axis=1)[:, :3]; ww = np.take_along_axis(w[src], order, 1); ww /= ww.sum(1, keepdims=True)
    parts.append(dict(name=name, v=v[src], n=n[src], ao=ao[src], i=order, w=ww, uv=u[:, 1:] / 8192.0, f=inv.reshape(-1, 3), part=np.full(len(src), part) if np.isscalar(part) else part[src]))
    print(f"{name}: {len(f)} triangles, {len(src)} corners", flush=True)
def flip(v, f, n, w):
    m = np.array([-1.0, 1, 1]); w2 = w.copy(); names = list(B)
    for b in names:
        if b[-1] == "L" and b[:-1] + "R" in B: w2[:, B[b]], w2[:, B[b[:-1] + "R"]] = w[:, B[b[:-1] + "R"]], w[:, B[b]]
    return v * m, f[:, ::-1], n * m, w2
new = lambda n: np.zeros((n, len(B)))
J = {k: np.array(v, float) for k, v in S.JOINTS.items()}
only = set(sys.argv[2].split(",")) if len(sys.argv) > 2 else None
want = lambda n: only is None or n in only
t0 = time.time()

if want("suit"):
    joint = lambda v: 1 + 2.2 * np.exp(-((np.abs(v[:, 0]) - S.E0[0]) ** 2 + (v[:, 1] - S.E0[1]) ** 2) / 0.07 ** 2) + 1.6 * np.exp(-((v[:, 1] - 0.51) / 0.08) ** 2) + 1.2 * np.exp(-((np.abs(v[:, 0]) - 0.17) ** 2 + (v[:, 1] - 1.40) ** 2) / 0.07 ** 2) + 2.0 * (v[:, 1] > 1.47)
    v, f, n = surface(S.suit, (-0.63, 0.11, -0.19), (0.63, 1.56, 0.19), 0.0065, 5000, joint); ao = shade(S.suit, v, n)
    x, y, z = v.T; w = new(len(v)); a = np.abs(x); tor = np.ones(len(v)); q = v.copy(); q[:, 0] = a
    reach = (q - J["shoulder"]) @ np.array([0.90, -0.436, 0.0]); s = (q - S.S0) @ S.ARM; off = np.linalg.norm(q - S.S0 - np.outer(s, S.ARM), axis=1)
    arm = ss(-0.020, 0.080, reach) * ss(0.125, 0.105, off); arm[(s > 0.12) & (off < 0.10) & (reach > 0.06)] = 1; arm[off > 0.125] = 0
    leg = ss(0.075, -0.085, (q - J["hip"]) @ np.array([-0.30, 0.95, 0.0])) * ss(-0.004, 0.030, a) ** 0.6; leg[y < 0.80] = 1; leg[y > 1.03] = 0; leg *= 1 - arm; leg[a > 0.30] = 0
    tor = np.clip(1 - arm - leg, 0, 1); cl = ss(0.045, 0.140, a) * ss(1.33, 1.43, y) * 0.75
    w[:, B["pelvis"]] = tor * ss(1.135, 1.03, y); up = tor * (1 - ss(1.135, 1.03, y)); w[:, B["spine"]] = up * ss(1.29, 1.17, y); ch = up * (1 - ss(1.29, 1.17, y)); nk = ss(1.495, 1.535, y) * 0.35
    for sd, m in (("L", x > 0), ("R", x <= 0)):
        w[:, B["clav" + sd]] += ch * cl * m; el = ss(-0.050, 0.050, s - S.HUMERUS); tw = ss(0.30, 0.85, (s - S.HUMERUS) / S.FOREARM)
        w[:, B["upper" + sd]] += arm * (1 - el) * m; w[:, B["fore" + sd]] += arm * el * np.clip(1 - 2 * tw, 0, 1) * m; w[:, B["half" + sd]] += arm * el * (1 - np.abs(2 * tw - 1)) * m; w[:, B["twist" + sd]] += arm * el * np.clip(2 * tw - 1, 0, 1) * m
        kn = ss(0.060, -0.060, y - J["knee"][1]); w[:, B["thigh" + sd]] += leg * (1 - kn) * m; w[:, B["shin" + sd]] += leg * kn * m
    w[:, B["chest"]] = ch * (1 - cl) * (1 - nk); w[:, B["neck"]] = ch * (1 - cl) * nk
    w = soften(w, f, len(v), 4); w /= w.sum(1, keepdims=True)
    isarm = lambda c: (np.abs(c[:, 0]) > 0.205) & (((np.stack([np.abs(c[:, 0]), c[:, 1], c[:, 2]], 1) - S.S0) @ S.ARM) > 0.055); isleg = lambda c: (c[:, 1] < 0.855)
    def uv(t, c):
        out = np.zeros(t.shape[:2] + (2,)); A_, L_ = isarm(c), isleg(c) & ~isarm(c); T_ = ~A_ & ~L_; sg = np.where(c[:, 0] > 0, 1, -1)[:, None]
        q = t.copy(); q[..., 0] *= sg
        s = (q - S.S0) @ S.ARM; d = q - S.S0 - s[..., None] * S.ARM; an = np.arctan2(d @ S.THUMB, d @ np.array([0.743, 0.669, 0.0])) / (2 * np.pi)  # 0 outside, forward positive
        an = np.where(an - an.mean(1, keepdims=True) > 0.5, an - 1, np.where(an - an.mean(1, keepdims=True) < -0.5, an + 1, an)); an = an - np.round(an.mean(1, keepdims=True)); u = 0.5 + an * sg
        ua = np.where(sg > 0, 0.0, 0.25) + 0.25 * (0.07 + 0.86 * u); va = 0.56 + 0.43 * np.clip((s + 0.08) / 0.68, 0, 1)
        cx = 0.092 + 0.004 * np.clip((0.94 - q[..., 1]) / 0.43, 0, 1); al = np.arctan2(q[..., 2], q[..., 0] - cx) / (2 * np.pi); al = np.where(al - al.mean(1, keepdims=True) > 0.5, al - 1, np.where(al - al.mean(1, keepdims=True) < -0.5, al + 1, al)); al = al - np.round(al.mean(1, keepdims=True))
        ul = 0.50 + 0.25 * (0.07 + 0.86 * (0.5 + al)); vl = 0.56 + 0.43 * np.clip((0.90 - q[..., 1]) / 0.80, 0, 1)
        fr = c[:, 2] > 0.0; si = np.where(fr, 1, -1)[:, None]; at = np.arctan2(t[..., 0] * si, np.maximum(t[..., 2] * si, -0.06) + 0.05) / np.pi; ut = np.where(fr, 0.0, 0.5)[:, None] + 0.5 * (0.5 - at * si * si * 0.98 * np.where(fr, 1, 1)[:, None]); vt = 0.55 * np.clip((1.56 - t[..., 1]) / 0.76, 0, 1)
        for m, uu, vv in ((A_, ua, va), (L_, ul, vl), (T_, ut, vt)): out[m, :, 0] = uu[m]; out[m, :, 1] = vv[m]
        return np.clip(out, 0, 1)
    add("suit", v, f, n, ao, w, uv, SUIT)

if want("glove"):
    lo = np.minimum(S.W0 - S.ARM * 0.09, S.W0 + S.ARM * 0.21) - 0.08; hi = np.maximum(S.W0 - S.ARM * 0.09, S.W0 + S.ARM * 0.21) + 0.08
    v, f, n = surface(S.glove, lo, hi, 0.0022, 900); ao = shade(S.glove, v, n) * 0.5 + 0.5; w = new(len(v)); q = v - S.W0; s, t, h = q @ S.ARM, q @ S.THUMB, q @ S.PALM
    w[:, B["handL"]] = ss(-0.034, 0.004, s); w[:, B["twistL"]] = 1 - w[:, B["handL"]]
    a0, a1, a2 = (S.W0 + S.ARM * a + S.THUMB * b + S.PALM * c for a, b, c in ((0.024, 0.030, 0.010), (0.056, 0.055, 0.018), (0.083, 0.068, 0.022)))
    d1 = S.cone(v, a0, a1, 0, 0); d2 = S.cone(v, a1, a2 + (a2 - a1), 0, 0); u1 = (a1 - a0) / np.linalg.norm(a1 - a0); along = (v - a0) @ u1; th = (np.minimum(d1, d2) < 0.0185) & (t > 0.036) & (s < 0.122) & ((s < 0.074) | (t > 0.056)); k1 = ss(-0.004, 0.024, along) * th; k2 = ss(-0.008, 0.008, (v - a1) @ ((a2 - a1) / np.linalg.norm(a2 - a1))) * th
    ix = t > 0.0212
    for nm, m, knu, pip in (("index", ix & ~th, 0.086, 0.125), ("finger", ~ix & ~th, 0.0855, 0.1265)):
        b1 = ss(-0.012, 0.010, s - knu) * m; b2 = ss(-0.008, 0.008, s - pip) * m; w[:, B[nm + "1L"]] += b1 * (1 - b2); w[:, B[nm + "2L"]] += b2; w[:, B["handL"]] *= 1 - b1
    w[:, B["thumb1L"]] = k1 * (1 - k2); w[:, B["thumb2L"]] = k2; w[:, B["handL"]] *= 1 - k1; w /= w.sum(1, keepdims=True)
    def uv(tr, c): q = tr - S.W0; s, t, h = q @ S.ARM, q @ S.THUMB, q @ S.PALM; palm = ((c - S.W0) @ S.PALM > 0.004)[:, None]; return np.stack([0.75 + np.where(palm, 0.125, 0.0) + 0.125 * np.clip((t + 0.055) / 0.14, 0, 1), 0.56 + 0.22 * np.clip((s + 0.08) / 0.27, 0, 1)], -1)
    add("gloveL", v, f, n, ao, w, uv, GLOVE); v2, f2, n2, w2 = flip(v, f, n, w)
    add("gloveR", v2, f2, n2, ao, w2, lambda tr, c: uv(tr * np.array([-1.0, 1, 1]), c * np.array([-1.0, 1, 1])), GLOVE)

if want("boot"):
    v, f, n = surface(S.boot, (0.02, -0.012, -0.11), (0.17, 0.205, 0.225), 0.0035, 420); ao = shade(S.boot, v, n); w = new(len(v)); x, y, z = v.T
    ft = ss(0.150, 0.088, y); toe = ss(-0.016, 0.018, z - J["ball"][2]) * ft; w[:, B["shinL"]] = 1 - ft; w[:, B["footL"]] = ft - toe; w[:, B["toeL"]] = toe
    uv = lambda t, c: np.stack([0.75 + 0.25 * np.clip((t[..., 2] + 0.10) / 0.32, 0, 1), 0.79 + 0.12 * np.clip((0.21 - t[..., 1]) / 0.21, 0, 1)], -1); pt = np.where(y < 0.0165, SOLE, BOOT)
    add("bootL", v, f, n, ao, w, uv, pt); v2, f2, n2, w2 = flip(v, f, n, w); add("bootR", v2, f2, n2, ao, w2, uv, pt)

if want("head"):
    face = lambda v: 1 + 3.5 * ss(0.05, 0.085, v[:, 2]) * (np.abs(v[:, 0]) < 0.055) * (v[:, 1] > 1.55) * (v[:, 1] < 1.71) + 1.0 * (np.abs(v[:, 0]) > 0.077)
    v, f, n = surface(S.head, (-0.11, 1.462, -0.125), (0.11, 1.80, 0.135), 0.0024, 1500, face); ao = shade(S.head, v, n); w = new(len(v)); h = ss(1.52, 1.595, v[:, 1] + 0.25 * np.clip(v[:, 2], 0, 0.1)); w[:, B["head"]] = h; w[:, B["neck"]] = 1 - h
    def headuv(t, c): a = np.arctan2(t[..., 0], t[..., 2] + 0.012) / (2 * np.pi); m = a.mean(1, keepdims=True); a = np.where(a - m > 0.5, a - 1, np.where(a - m < -0.5, a + 1, a)); return np.stack([0.875 - 0.125 * 0.94 * 2 * np.clip(a, -0.53, 0.53), 0.915 + 0.085 * np.clip((1.79 - t[..., 1]) / 0.33, 0, 1)], -1)
    add("head", v, f, n, ao, w, headuv, SKIN)
if want("hair"):
    for nm, fn, bone in (("hairA", S.hair_short, "hairA"), ("hairB", S.hair_tied, "hairB")):
        v, f, n = surface(fn, (-0.12, 1.46, -0.17), (0.12, 1.83, 0.13), 0.0032, 620 if nm == "hairA" else 760); w = new(len(v)); w[:, B[bone]] = 1; add(nm, v, f, n, shade(fn, v, n), w, headuv, HAIR)
def solid(nm, fn, lo, hi, h, tris, bone, part):
    v, f, n = surface(fn, lo, hi, h, tris); w = new(len(v)); w[:, B[bone]] = 1; size = np.array(hi) - np.array(lo); add(nm, v, f, n, shade(fn, v, n), w, lambda t, c: np.stack([(t[..., 0] - lo[0]) / size[0], (t[..., 1] - lo[1]) / size[1]], -1) * 0.02, part)
if want("hans"): solid("hans", S.hans, (-0.15, 1.30, -0.16), (0.15, 1.58, 0.16), 0.0032, 420, "hans", CARBON)
if want("wheel"): solid("wheel", S.wheel, (-0.17, -0.11, -0.04), (0.17, 0.11, 0.07), 0.0026, 700, "wheel", CARBON)
def pad(path, r):
    """A padded strip along path: rows of (x, z, half width, half height), rounded edges of radius r, closed ends."""
    path = np.array(path, float); n = len(path); P = path[:, :2]; d = np.gradient(P, axis=0); d /= np.linalg.norm(d, axis=1, keepdims=True); side = np.stack([d[:, 1], -d[:, 0]], 1)
    ring = [(sx, sy, np.cos(a), np.sin(a)) for sx, sy, a0 in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)) for a in np.radians([a0 + 8, a0 + 45, a0 + 82])]; m = len(ring); v, nn, rows = [], [], []
    for k in [0] + list(range(n)) + [n - 1]:
        cap = len(rows) in (0, n + 1); end = -1 if k == 0 else 1; row = []
        for sx, sy, cx, cy in ring:
            hw, hh = path[k, 2] - r, path[k, 3] - r; q = 0.35 if cap else 1.0; out = (sx * hw + cx * r * q, sy * hh + cy * r * q); at = P[k] + side[k] * out[0] + (d[k] * end * r * 0.7 if cap else 0)
            nv = np.array([side[k][0] * cx, cy, side[k][1] * cx]) * (0.45 if cap else 1.0) + (np.array([d[k][0], 0, d[k][1]]) * end * 0.9 if cap else 0); row.append(len(v)); v.append((at[0], out[1], at[1])); nn.append(nv / np.linalg.norm(nv))
        rows.append(row)
    f = [t for a, b in zip(rows, rows[1:]) for i in range(m) for t in ((a[i], b[i], b[(i + 1) % m]), (a[i], b[(i + 1) % m], a[(i + 1) % m]))]
    f += [(rows[0][0], rows[0][i], rows[0][i + 1]) for i in range(1, m - 1)] + [(rows[-1][0], rows[-1][i + 1], rows[-1][i]) for i in range(1, m - 1)]
    v, nn, f = np.array(v), np.array(nn), np.array(f); e = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]); wrong = np.einsum("ij,ij->i", e, nn[f].mean(1)) < 0; f[wrong] = f[wrong][:, ::-1]
    return v, f, nn
if want("headrest"): # too thin for the reduction above, and a plain strip anyway
    arm = [(0.165 + 0.045 * t, 0.355 * t, 0.032, 0.068 - 0.020 * t) for t in (1, 0.72, 0.42, 0.14)]; bend = [(0.165 * np.cos(a), -0.165 * np.sin(a), 0.032, 0.068) for a in np.radians(np.linspace(8, 172, 12))]
    v, f, n = pad(arm + bend + [(-x, z, a, b) for x, z, a, b in arm[::-1]], 0.014); w = new(len(v)); w[:, B["headrest"]] = 1
    add("headrest", v, f, n, shade(S.headrest, v, n), w, lambda t, c: np.stack([(t[..., 0] + 0.26) / 0.52, (t[..., 1] + 0.09) / 0.18], -1) * 0.02, FOAM)
if want("cloth"): solid("cloth", S.cloth, (-0.06, -0.13, -0.07), (0.06, 0.05, 0.07), 0.0035, 200, "cloth", CLOTH)

base = 0; P, N, A, I, W, U, K, F = [], [], [], [], [], [], [], []
for p in parts: P.append(p["v"]); N.append(p["n"]); A.append(p["ao"]); I.append(p["i"]); W.append(p["w"]); U.append(p["uv"]); K.append(p["part"]); F.append(p["f"] + base); base += len(p["v"])
P, N, A, I, W, U, K, F = (np.concatenate(q) for q in (P, N, A, I, W, U, K, F))
lo, hi = P.min(0), P.max(0); q16 = np.round((P - lo) / (hi - lo) * 65535).astype("<u2"); n8 = np.round(N * 127).astype("i1"); w8 = np.round(W[:, :2] * 255).astype("u1"); u16 = np.round(U * 65535).astype("<u2")
blob = b"".join(a.tobytes() for a in (q16, u16, F.astype("<u2"), n8, I.astype("u1"), w8, np.round(A * 255).astype("u1"), K.astype("u1")))
head = dict(vertices=len(P), triangles=len(F), lo=[round(float(a), 5) for a in lo], hi=[round(float(a), 5) for a in hi], bones=list(B), joints=S.JOINTS, arm=S.ARM.tolist(), palm=S.PALM.tolist(), humerus=S.HUMERUS, forearm=S.FOREARM, parts={p["name"]: len(p["f"]) for p in parts})
Path(sys.argv[1]).write_text("// Generated by tools/blender/driver/figure.py. Do not edit.\nexport const FIGURE = " + json.dumps(head) + ";\nexport const FIGURE_DATA = \"" + base64.b64encode(blob).decode() + "\";\n", newline="\n")
print(len(P), "corners", len(F), "triangles", len(blob), "bytes", round(time.time() - t0, 1), "s")
