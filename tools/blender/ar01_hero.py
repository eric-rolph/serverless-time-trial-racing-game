"""Build the AAA 2025 FIA Formula 1 / Super Formula APEX AR-01 Hero Car in Blender 5.3.

Iteration 2: Seamless monocoque-to-engine-cover surfacing, Ferrari SF-24 / SF23
high-shoulder undercut downwash sidepods, swept 52-deg teardrop FIA Halo with
integrated chassis fairing boots, non-mirrored flush APEX/27 livery geometry,
clean DRS pod clearance, and subtle slot-gap front-wing brackets.
"""
import base64
from collections import defaultdict
import math
from pathlib import Path
import struct
import sys

import bpy
import bmesh
from mathutils import Vector

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
OUT_GLB = REPO / "worker/public/models/ar01_body.glb"
OUT_REAR_JS = REPO / "worker/public/js/ar01-mesh.js"
OUT_HERO_BLEND = HERE / "AR-01-Hero.blend"


def to_bl(p):
    """Car-local (x, y, z) [+X left, +Y up, +Z nose] -> Blender (x, -z, y)."""
    return Vector((p[0], -p[2], p[1]))


def srgb_to_lin(hexcode):
    return tuple(((int(hexcode[i:i+2], 16) / 255.0 + 0.055) / 1.055) ** 2.4 for i in (0, 2, 4)) + (1.0,)


def make_mat(name, hexcode, metallic=0.25, roughness=0.25, coat=0.0, coat_rough=0.06, emit=0.0):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    col = srgb_to_lin(hexcode)
    mat.diffuse_color = col
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = col
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    if emit > 0:
        bsdf.inputs["Emission Color"].default_value = col
        bsdf.inputs["Emission Strength"].default_value = emit
    return mat


def make_obj(name, mat_name, verts, faces, *, smooth=True, bevel=0.0, bevel_segs=2,
             uvs=None, col_name="CarBody"):
    data = bpy.data.meshes.new(name)
    data.from_pydata([to_bl(p) for p in verts], [], faces)
    data.update()

    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    uv_layer = bm.loops.layers.uv.verify()
    if uvs is not None:
        for f in bm.faces:
            for loop in f.loops:
                loop[uv_layer].uv = uvs[loop.vert.index]
    else:
        for f in bm.faces:
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * 1.4 - co.y * 0.9, co.z * 1.4 - co.y * 0.5)
    bm.to_mesh(data)
    bm.free()

    if smooth:
        data.polygons.foreach_set("use_smooth", [True] * len(data.polygons))
    data.update()

    obj = bpy.data.objects.new(name, data)
    coll = bpy.data.collections.get(col_name)
    if coll is None:
        coll = bpy.data.collections.new(col_name)
        bpy.context.scene.collection.children.link(coll)
    coll.objects.link(obj)
    obj.data.materials.append(bpy.data.materials[mat_name])

    if bevel > 0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = bevel_segs
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(32)
    return obj


def superellipse_ring(z, cx, cy, rx, ry_top, ry_bot, n_top=2.6, n_bot=3.2,
                      pinch=0.0, skew_x=0.0, dip_top=0.0, n_segs=32):
    pts = []
    for k in range(n_segs):
        a = (k / n_segs) * math.tau
        ca, sa = math.cos(a), math.sin(a)
        is_top = sa >= 0.0
        n = n_top if is_top else n_bot
        ry = ry_top if is_top else ry_bot
        exp = 2.0 / n
        sx = math.copysign(abs(ca) ** exp, ca)
        sy = math.copysign(abs(sa) ** exp, sa)
        p_fac = 1.0 - pinch * max(0.0, sy)
        scoop = -dip_top * (1.0 - min(1.0, (sx / 0.85) ** 2)) * max(0.0, sy) if is_top else 0.0
        x = cx + sx * rx * p_fac + skew_x * sy
        y = cy + sy * ry + scoop
        pts.append((x, y, z))
    return pts


def catmull_rom_stations(ctrl, steps=4):
    if len(ctrl) < 2:
        return ctrl
    keys = list(ctrl[0].keys())
    out = []
    n = len(ctrl)
    for i in range(n - 1):
        p0, p1 = ctrl[max(0, i - 1)], ctrl[i]
        p2, p3 = ctrl[i + 1], ctrl[min(n - 1, i + 2)]
        cnt = steps if i < n - 2 else steps + 1
        for s in range(cnt):
            t = s / steps
            t2, t3 = t * t, t * t * t
            st = {}
            for k in keys:
                v0, v1, v2, v3 = p0[k], p1[k], p2[k], p3[k]
                val = 0.5 * ((2 * v1) + (-v0 + v2) * t + (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 + (-v0 + 3 * v1 - 3 * v2 + v3) * t3)
                if k in ("rx", "ry_top", "ry_bot"):
                    val = max(0.002, val)
                if k in ("n_top", "n_bot"):
                    val = max(1.4, min(8.0, val))
                st[k] = val
            out.append(st)
    return out


def loft_rings(name, mat_name, rings, *, cap_front=True, cap_back=True,
               uv_mode="strip", smooth=True, bevel=0.0, col_name="CarBody"):
    nr = len(rings)
    ns = len(rings[0])
    verts, uvs, faces = [], [], []
    z_vals = [sum(p[2] for p in r) / ns for r in rings]
    z_min, z_max = min(z_vals), max(z_vals)
    z_span = max(1e-4, z_max - z_min)

    for ri, ring in enumerate(rings):
        v = (z_vals[ri] - z_min) / z_span
        for si, pt in enumerate(ring):
            verts.append(pt)
            if uv_mode == "side":
                uvs.append((pt[2] * 0.45 + 0.5, pt[1] * 1.2 + 0.3))
            elif uv_mode == "top":
                uvs.append((pt[0] * 0.8 + 0.5, pt[2] * 0.4 + 0.5))
            else:
                uvs.append((si / ns, v))

    for ri in range(nr - 1):
        b0, b1 = ri * ns, (ri + 1) * ns
        for si in range(ns):
            sn = (si + 1) % ns
            faces.append((b0 + si, b0 + sn, b1 + sn, b1 + si))

    if cap_front:
        c = tuple(sum(p[k] for p in rings[0]) / ns for k in range(3))
        ci = len(verts)
        verts.append(c)
        uvs.append((0.5, 0.0))
        for si in range(ns):
            faces.append((ci, (si + 1) % ns, si))
    if cap_back:
        c = tuple(sum(p[k] for p in rings[-1]) / ns for k in range(3))
        ci = len(verts)
        verts.append(c)
        uvs.append((0.5, 1.0))
        b = (nr - 1) * ns
        for si in range(ns):
            faces.append((ci, b + si, b + (si + 1) % ns))

    return make_obj(name, mat_name, verts, faces, smooth=smooth, bevel=bevel, uvs=uvs, col_name=col_name)


def airfoil_pts(chord, thickness, camber=0.0):
    xs = [0.0, 0.025, 0.07, 0.15, 0.28, 0.45, 0.64, 0.82, 0.94, 1.0]
    upper, lower = [], []
    for f in xs:
        yt = 5.0 * thickness * (
            0.2969 * math.sqrt(max(f, 0.0))
            - 0.1260 * f - 0.3516 * f**2 + 0.2843 * f**3 - 0.1015 * f**4
        )
        yc = camber * 4.0 * f * (1.0 - f)
        z = (0.5 - f) * chord
        upper.append((z, yc + yt))
        if 0.0 < f < 1.0:
            lower.append((z, yc - yt))
    upper[-1] = (-0.5 * chord, 0.0018)
    lower.insert(0, (-0.5 * chord, -0.0018))
    return upper + list(reversed(lower))


def build_swept_wing(name, mat_name, *, span, chord_root, chord_tip, thickness, camber,
                     aoa_root, aoa_tip, sweep, y_center, z_center, center_drop=0.0,
                     dihedral=0.0, arch=0.0, span_segs=24, endplate_roll=0.0, col_name="CarBody"):
    rings = []
    half = span * 0.5
    for i in range(span_segs + 1):
        u = -1.0 + 2.0 * (i / span_segs)
        au = abs(u)
        x = u * half
        chord = chord_root + (chord_tip - chord_root) * (au ** 1.3)
        aoa = aoa_root + (aoa_tip - aoa_root) * (au ** 1.2)
        c_ang, s_ang = math.cos(aoa), math.sin(aoa)
        y_off = y_center - center_drop * math.exp(-((au / 0.24) ** 2)) + dihedral * au + arch * (1.0 - au * au)
        if endplate_roll > 0 and au > 0.78:
            rt = (au - 0.78) / 0.22
            y_off += endplate_roll * (rt ** 2.1)
        z_off = z_center - sweep * (au ** 1.65)
        prof = airfoil_pts(chord, thickness * (1.0 - 0.22 * au), camber)
        ring = []
        for zl, yl in prof:
            zr = zl * c_ang + yl * s_ang
            yr = -zl * s_ang + yl * c_ang
            ring.append((x, y_off + yr, z_off + zr))
        rings.append(ring)
    return loft_rings(name, mat_name, rings, cap_front=True, cap_back=True, smooth=True, col_name=col_name)


def extrude_plate(name, mat_name, x_center, thickness, zy_pts, *, bevel=0.003,
                  yaw=0.0, roll=0.0, col_name="CarBody"):
    n = len(zy_pts)
    zc = sum(p[0] for p in zy_pts) / n
    yc = sum(p[1] for p in zy_pts) / n
    cy, sy = math.cos(yaw), math.sin(yaw)
    cr, sr = math.cos(roll), math.sin(roll)

    def xform(dx, y, z):
        lz, ly = z - zc, y - yc
        x1 = dx * cr - ly * sr
        y1 = dx * sr + ly * cr
        x2 = x1 * cy + lz * sy
        z2 = -x1 * sy + lz * cy
        return (x_center + x2, yc + y1, zc + z2)

    verts = [xform(dx, y, z) for dx in (-thickness * 0.5, thickness * 0.5) for z, y in zy_pts]
    faces = [list(range(n)), list(reversed(range(n, 2 * n)))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    return make_obj(name, mat_name, verts, faces, smooth=False, bevel=bevel, bevel_segs=2, col_name=col_name)


def build_tube_profile(name, mat_name, path_pts, radii_xy, segs=18, col_name="CarBody"):
    rings = []
    n = len(path_pts)
    vecs = [Vector(p) for p in path_pts]
    for i in range(n):
        p = vecs[i]
        if i == 0:
            t = (vecs[1] - vecs[0]).normalized()
        elif i == n - 1:
            t = (vecs[-1] - vecs[-2]).normalized()
        else:
            t = (vecs[i + 1] - vecs[i - 1]).normalized()
        up_ref = Vector((0, 1, 0)) if abs(t.y) < 0.92 else Vector((0, 0, 1))
        right = t.cross(up_ref).normalized()
        up = right.cross(t).normalized()
        rx, ry = radii_xy[i] if isinstance(radii_xy, list) else radii_xy
        ring = []
        for k in range(segs):
            a = (k / segs) * math.tau
            ca, sa = math.cos(a), math.sin(a)
            sx = math.copysign(abs(ca) ** 0.78, ca) * rx
            sy = math.copysign(abs(sa) ** 0.85, sa) * ry
            pt = p + right * sx + up * sy
            ring.append((pt.x, pt.y, pt.z))
        rings.append(ring)
    return loft_rings(name, mat_name, rings, cap_front=True, cap_back=True, smooth=True, col_name=col_name)


def add_graphic_panel(name, mat_name, xy_pts, surface_fn, normal_dir, col_name="RearAero"):
    verts = [surface_fn(x, y) for x, y in xy_pts]
    faces = [list(range(len(verts)))]
    data = bpy.data.meshes.new(name)
    data.from_pydata([to_bl(p) for p in verts], [], faces)
    data.update()
    if data.polygons[0].normal.dot(to_bl(normal_dir)) < 0:
        data.flip_normals()
    obj = bpy.data.objects.new(name, data)
    coll = bpy.data.collections.get(col_name)
    if coll is None:
        coll = bpy.data.collections.new(col_name)
        bpy.context.scene.collection.children.link(coll)
    coll.objects.link(obj)
    obj.data.materials.append(bpy.data.materials[mat_name])
    return obj


def build_materials():
    make_mat("scarlet", "c8161a", metallic=0.42, roughness=0.18, coat=1.0, coat_rough=0.04)
    make_mat("obsidian", "0e1117", metallic=0.18, roughness=0.32, coat=0.60, coat_rough=0.14)
    make_mat("carbon", "181c23", metallic=0.28, roughness=0.30, coat=0.78, coat_rough=0.16)
    make_mat("carbon_matte", "14171d", metallic=0.18, roughness=0.52, coat=0.15, coat_rough=0.35)
    make_mat("ceramic", "f4f6f9", metallic=0.08, roughness=0.22, coat=0.9, coat_rough=0.06)
    make_mat("cyan", "19e8d8", metallic=0.32, roughness=0.20, coat=0.95, coat_rough=0.05, emit=0.25)
    make_mat("titanium", "b6c0ca", metallic=0.92, roughness=0.20)
    make_mat("heat_titanium", "5a6584", metallic=0.94, roughness=0.22)
    make_mat("lining", "14161c", metallic=0.0, roughness=0.94)
    make_mat("radiator", "1b2029", metallic=0.62, roughness=0.58)
    make_mat("brake", "ff1a14", metallic=0.1, roughness=0.16, emit=2.4)
    make_mat("rain", "ff1418", metallic=0.1, roughness=0.16, emit=2.4)
    make_mat("drl", "e2f8ff", metallic=0.1, roughness=0.10, emit=2.2)
    make_mat("tcam_accent", "f2cf1d", metallic=0.12, roughness=0.24, coat=0.8, coat_rough=0.08)


def build_front_and_monocoque():
    # =========================================================================
    # 1. SCULPTED 2025 F1 WIDE-BLADE DROOP NOSE & SURVIVAL CELL MONOCOQUE
    #    Seamless transition into cockpit bulkhead (z = 2.38 -> 0.66)
    # =========================================================================
    nose_ctrl = [
        {"z": 2.38, "cx": 0, "cy": -0.068, "rx": 0.088, "ry_top": 0.022, "ry_bot": 0.018, "n_top": 3.8, "n_bot": 4.2, "pinch": 0.04, "dip_top": 0.0},
        {"z": 2.22, "cx": 0, "cy": -0.042, "rx": 0.132, "ry_top": 0.044, "ry_bot": 0.032, "n_top": 3.6, "n_bot": 4.0, "pinch": 0.06, "dip_top": 0.0},
        {"z": 1.92, "cx": 0, "cy": 0.012,  "rx": 0.168, "ry_top": 0.078, "ry_bot": 0.066, "n_top": 3.4, "n_bot": 3.8, "pinch": 0.08, "dip_top": 0.004},
        {"z": 1.52, "cx": 0, "cy": 0.086,  "rx": 0.218, "ry_top": 0.130, "ry_bot": 0.134, "n_top": 3.3, "n_bot": 4.2, "pinch": 0.08, "dip_top": 0.006},
        {"z": 1.12, "cx": 0, "cy": 0.146,  "rx": 0.276, "ry_top": 0.184, "ry_bot": 0.205, "n_top": 3.4, "n_bot": 4.6, "pinch": 0.07, "dip_top": 0.006},
        {"z": 0.84, "cx": 0, "cy": 0.182,  "rx": 0.318, "ry_top": 0.214, "ry_bot": 0.255, "n_top": 3.6, "n_bot": 4.8, "pinch": 0.05, "dip_top": 0.004},
        {"z": 0.66, "cx": 0, "cy": 0.192,  "rx": 0.338, "ry_top": 0.218, "ry_bot": 0.268, "n_top": 3.6, "n_bot": 4.8, "pinch": 0.04, "dip_top": 0.002},
    ]
    nose_st = catmull_rom_stations(nose_ctrl, steps=4)
    nose_rings = [superellipse_ring(s["z"], 0, s["cy"], s["rx"], s["ry_top"], s["ry_bot"],
                                    s["n_top"], s["n_bot"], s["pinch"], 0.0, s["dip_top"], 44) for s in nose_st]
    loft_rings("Nose_Monocoque", "scarlet", nose_rings, cap_front=True, cap_back=True, uv_mode="top")

    # Carbon nose tip aero cap
    loft_rings("Nose_Carbon_Tip", "carbon", [
        superellipse_ring(2.392, 0, -0.071, 0.064, 0.014, 0.012, 3.8, 4.0, 0.02, 0, 0, 28),
        superellipse_ring(2.310, 0, -0.056, 0.114, 0.032, 0.024, 3.8, 4.0, 0.04, 0, 0, 28),
    ])

    # Crisp central livery stripe along nose (stops cleanly at z=0.88 ahead of carbon cowl)
    nose_stripe_st = [s for s in nose_st if s["z"] >= 0.88]
    for mat_n, w0, w1, y_off in (
        ("obsidian", 0.046, 0.096, 0.0030),
        ("ceramic",  0.053, 0.106, 0.0020),
        ("cyan",     0.058, 0.113, 0.0012),
    ):
        verts, faces = [], []
        for idx, s in enumerate(nose_stripe_st):
            t = idx / max(1, len(nose_stripe_st) - 1)
            w = w0 + (w1 - w0) * (t ** 0.85)
            y_top = s["cy"] + s["ry_top"] - s["dip_top"] + y_off
            y_edge = s["cy"] + s["ry_top"] * max(0.0, 1.0 - min(0.85, (w / s["rx"]) ** s["n_top"])) ** (1.0 / s["n_top"]) + y_off
            verts.extend([(-w, y_edge, s["z"]), (0.0, y_top, s["z"]), (w, y_edge, s["z"])])
            if idx > 0:
                b0, b1 = (idx - 1) * 3, idx * 3
                faces.append((b0, b0 + 1, b1 + 1, b1))
                faces.append((b0 + 1, b0 + 2, b1 + 2, b1 + 1))
        make_obj(f"Nose_Stripe_{mat_n}", mat_n, verts, faces, smooth=True)

    # Crisp nose "27" numeral reading left-to-right when facing the car from the front!
    # Facing the car from +Z looking toward -Z: screen-left is +X, screen-right is -X.
    # Top of digits toward cockpit (-Z), bottom toward nose tip (+Z) — standard F1 nose orientation!
    def nose_surf(x, z):
        # Smooth linear interpolation across nose_st
        for i in range(len(nose_st) - 1):
            s0, s1 = nose_st[i], nose_st[i + 1]
            if (s0["z"] >= z >= s1["z"]) or (s1["z"] >= z >= s0["z"]):
                f = (z - s0["z"]) / (s1["z"] - s0["z"] + 1e-9)
                cy = s0["cy"] + (s1["cy"] - s0["cy"]) * f
                rx = s0["rx"] + (s1["rx"] - s0["rx"]) * f
                ry = s0["ry_top"] + (s1["ry_top"] - s0["ry_top"]) * f
                nt = s0["n_top"] + (s1["n_top"] - s0["n_top"]) * f
                dip = s0["dip_top"] + (s1["dip_top"] - s0["dip_top"]) * f
                u = min(0.92, abs(x) / max(0.05, rx))
                y_top = cy + ry * max(0.0, 1.0 - u ** nt) ** (1.0 / nt) - dip * (1.0 - min(1.0, (u / 0.85) ** 2)) + 0.0085
                return (x, y_top, z)
        return (x, 0.22, z)

    num2 = [(0, .69), (0, .86), (.16, 1), (.84, 1), (1, .86), (1, .57), (.83, .43),
            (.31, .29), (.31, .22), (1, .22), (1, 0), (0, 0), (0, .37), (.15, .49),
            (.7, .63), (.7, .77), (.29, .77), (.29, .69)]
    num7 = [(0, 1), (1, 1), (1, .78), (.48, 0), (.15, 0), (.71, .76), (0, .76)]
    for gi, glyph in enumerate((num2, num7)):
        # Facing the nose from +Z toward -Z: camera-left is -X, camera-right is +X.
        # Top of digits toward cockpit (-Z = 1.45), bottom toward nose tip (+Z = 1.66).
        pts_xz = [(-0.066 + gi * 0.070 + x * 0.056 + y * 0.008, 1.66 - y * 0.21) for x, y in glyph]
        add_graphic_panel(f"Nose_Num_{gi}", "ceramic", pts_xz, nose_surf, (0, 1, 0), col_name="CarBody")

    # Sculpted F1 Nose Camera Pods + Laser DRL Eyebrows
    for s in (-1, 1):
        loft_rings(f"Nose_CamPod_{s}", "carbon", [
            superellipse_ring(1.66, s * 0.206, 0.140, 0.036, 0.015, 0.013, 3.6, 3.6, 0, 0, 0, 18),
            superellipse_ring(1.54, s * 0.228, 0.150, 0.048, 0.019, 0.016, 3.8, 3.8, 0, 0, 0, 18),
            superellipse_ring(1.40, s * 0.236, 0.154, 0.036, 0.015, 0.013, 3.6, 3.6, 0, 0, 0, 18),
        ])
        build_tube_profile(f"Nose_DRL_{s}", "drl",
                           [(s * 0.184, 0.145, 1.655), (s * 0.228, 0.154, 1.595), (s * 0.264, 0.158, 1.525)],
                           (0.007, 0.0045), segs=8)

    # Lower Carbon Survival-Cell Keel (continuous dark carbon lower tub!)
    keel_st = catmull_rom_stations([
        {"z": 1.68, "cx": 0, "cy": -0.022, "rx": 0.088, "ry_top": 0.055, "ry_bot": 0.088, "n_top": 3.4, "n_bot": 4.2},
        {"z": 1.24, "cx": 0, "cy": -0.032, "rx": 0.215, "ry_top": 0.115, "ry_bot": 0.118, "n_top": 3.4, "n_bot": 4.6},
        {"z": 0.80, "cx": 0, "cy": -0.008, "rx": 0.312, "ry_top": 0.165, "ry_bot": 0.148, "n_top": 3.6, "n_bot": 4.8},
        {"z": 0.15, "cx": 0, "cy": -0.008, "rx": 0.348, "ry_top": 0.165, "ry_bot": 0.152, "n_top": 3.6, "n_bot": 5.0},
        {"z": -0.48, "cx": 0, "cy": 0.005, "rx": 0.342, "ry_top": 0.205, "ry_bot": 0.158, "n_top": 3.6, "n_bot": 4.8},
    ], steps=3)
    loft_rings("Survival_Keel", "carbon",
               [superellipse_ring(s["z"], 0, s["cy"], s["rx"], s["ry_top"], s["ry_bot"],
                                  s["n_top"], s["n_bot"], 0, 0, 0, 28) for s in keel_st])

    # =========================================================================
    # 2. SEAMLESS COCKPIT MONOCOQUE COAMING & MATTE CARBON INTERIOR TUB
    #    Smoothly joins nose bulkhead (z=0.84) into rear engine cover (z=-0.46) with ZERO steps!
    # =========================================================================
    for s in (-1, 1):
        coam_st = catmull_rom_stations([
            {"z": 1.02,  "cx": s * 0.165, "cy": 0.195, "rx": 0.042, "ry_top": 0.105, "ry_bot": 0.120, "n_top": 3.0, "n_bot": 3.6},
            {"z": 0.78,  "cx": s * 0.258, "cy": 0.238, "rx": 0.058, "ry_top": 0.145, "ry_bot": 0.175, "n_top": 3.2, "n_bot": 3.8},
            {"z": 0.48,  "cx": s * 0.318, "cy": 0.258, "rx": 0.060, "ry_top": 0.148, "ry_bot": 0.185, "n_top": 3.0, "n_bot": 3.8},
            {"z": 0.06,  "cx": s * 0.330, "cy": 0.285, "rx": 0.058, "ry_top": 0.152, "ry_bot": 0.192, "n_top": 3.0, "n_bot": 3.8},
            {"z": -0.32, "cx": s * 0.258, "cy": 0.308, "rx": 0.056, "ry_top": 0.138, "ry_bot": 0.195, "n_top": 2.8, "n_bot": 3.8},
            {"z": -0.62, "cx": s * 0.155, "cy": 0.295, "rx": 0.048, "ry_top": 0.105, "ry_bot": 0.165, "n_top": 2.6, "n_bot": 3.6},
        ], steps=4)
        loft_rings(f"Cockpit_Coaming_{s}", "scarlet",
                   [superellipse_ring(k["z"], k["cx"], k["cy"], k["rx"], k["ry_top"], k["ry_bot"],
                                      k["n_top"], k["n_bot"], 0.06, -s * 0.015, 0, 28) for k in coam_st],
                   uv_mode="side")

        # Sleek carbon upper cockpit collar lip + subtle cyan pin
        build_tube_profile(f"Cockpit_Carbon_Rim_{s}", "carbon", [
            (s * 0.228, 0.394, 0.82), (s * 0.296, 0.408, 0.52),
            (s * 0.308, 0.440, 0.06), (s * 0.278, 0.495, -0.34), (s * 0.215, 0.545, -0.50),
        ], (0.018, 0.012), segs=12)
        build_tube_profile(f"Cockpit_Cyan_Pin_{s}", "cyan", [
            (s * 0.252, 0.390, 0.78), (s * 0.330, 0.404, 0.48),
            (s * 0.344, 0.436, 0.06), (s * 0.315, 0.490, -0.34),
        ], (0.004, 0.0045), segs=8)

        # Interior matte Nomex/carbon tub padding
        loft_rings(f"Cockpit_Pad_{s}", "lining", [
            superellipse_ring(0.76, s * 0.185, 0.25, 0.026, 0.095, 0.17, 3.0, 3.0, 0, 0, 0, 14),
            superellipse_ring(0.32, s * 0.268, 0.27, 0.026, 0.115, 0.19, 3.0, 3.0, 0, 0, 0, 14),
            superellipse_ring(-0.24, s * 0.272, 0.28, 0.036, 0.145, 0.17, 3.0, 3.0, 0, 0, 0, 14),
        ])

    # Sculpted Front Carbon Dashboard Cowl (blended cleanly onto nose top deck)
    loft_rings("Cockpit_Carbon_Cowl", "carbon_matte", [
        superellipse_ring(0.93, 0, 0.338, 0.268, 0.064, 0.050, 3.2, 3.2, 0.18, 0, 0, 36),
        superellipse_ring(0.76, 0, 0.382, 0.296, 0.062, 0.048, 3.2, 3.2, 0.20, 0, 0, 36),
        superellipse_ring(0.67, 0, 0.390, 0.292, 0.052, 0.040, 3.2, 3.2, 0.18, 0, 0, 36),
        superellipse_ring(0.64, 0, 0.388, 0.272, 0.022, 0.016, 3.2, 3.2, 0.15, 0, 0, 36),
    ])
    extrude_plate("Cockpit_Floor", "lining", 0, 0.56,
                  [(0.76, 0.14), (0.76, 0.20), (0.04, 0.20), (0.04, 0.14)], bevel=0.005)

    # =========================================================================
    # 3. 2025 F1 HIGH-SHOULDER FERRARI SF-24 / RB20 UNDERCUT DOWNWASH SIDEPODS
    #    Unified shoulder flowing into cockpit & engine cover + dramatic dark carbon
    #    lower undercut channel + crisp properly-oriented APEX flank wordmark!
    # =========================================================================
    for s in (-1, 1):
        # Upper sculpted scarlet sidepod body (high sleek shoulder + concave downwash deck!)
        pod_st = catmull_rom_stations([
            {"z": 0.56,  "cx": s * 0.505, "cy": 0.228, "rx": 0.255, "ry_top": 0.118, "ry_bot": 0.072, "n_top": 4.6, "n_bot": 3.4, "pinch": 0.04, "dip_top": 0.004},
            {"z": 0.30,  "cx": s * 0.528, "cy": 0.208, "rx": 0.272, "ry_top": 0.152, "ry_bot": 0.145, "n_top": 4.4, "n_bot": 3.8, "pinch": 0.06, "dip_top": 0.018},
            {"z": -0.14, "cx": s * 0.502, "cy": 0.168, "rx": 0.264, "ry_top": 0.156, "ry_bot": 0.188, "n_top": 3.8, "n_bot": 4.2, "pinch": 0.10, "dip_top": 0.028},
            {"z": -0.66, "cx": s * 0.405, "cy": 0.112, "rx": 0.215, "ry_top": 0.135, "ry_bot": 0.180, "n_top": 3.4, "n_bot": 3.8, "pinch": 0.14, "dip_top": 0.022},
            {"z": -1.18, "cx": s * 0.255, "cy": 0.075, "rx": 0.142, "ry_top": 0.098, "ry_bot": 0.145, "n_top": 3.0, "n_bot": 3.4, "pinch": 0.12, "dip_top": 0.008},
            {"z": -1.66, "cx": s * 0.148, "cy": 0.068, "rx": 0.076, "ry_top": 0.068, "ry_bot": 0.096, "n_top": 2.8, "n_bot": 3.0, "pinch": 0.06, "dip_top": 0.0},
        ], steps=4)
        loft_rings(f"Sidepod_Body_{s}", "scarlet",
                   [superellipse_ring(k["z"], k["cx"], k["cy"], k["rx"], k["ry_top"], k["ry_bot"],
                                      k["n_top"], k["n_bot"], k["pinch"], -s * 0.035, k["dip_top"], 40) for k in pod_st],
                   cap_front=False, cap_back=True, uv_mode="side")

        # Exposed Autoclave Carbon-Fiber Lower Undercut Skirt / Coke-Bottle Channel (signature 2025 F1 black-on-red contrast!)
        skirt_st = catmull_rom_stations([
            {"z": 0.44,  "cx": s * 0.49, "cy": -0.02, "rx": 0.245, "ry_top": 0.105, "ry_bot": 0.125, "n_top": 4.2, "n_bot": 4.8},
            {"z": -0.08, "cx": s * 0.49, "cy": -0.02, "rx": 0.268, "ry_top": 0.120, "ry_bot": 0.130, "n_top": 4.2, "n_bot": 4.8},
            {"z": -0.66, "cx": s * 0.39, "cy": -0.03, "rx": 0.215, "ry_top": 0.110, "ry_bot": 0.120, "n_top": 3.8, "n_bot": 4.6},
            {"z": -1.24, "cx": s * 0.24, "cy": -0.04, "rx": 0.135, "ry_top": 0.085, "ry_bot": 0.105, "n_top": 3.4, "n_bot": 4.2},
            {"z": -1.68, "cx": s * 0.15, "cy": -0.04, "rx": 0.078, "ry_top": 0.060, "ry_bot": 0.085, "n_top": 3.0, "n_bot": 3.8},
        ], steps=3)
        loft_rings(f"Sidepod_Carbon_Undercut_{s}", "obsidian",
                   [superellipse_ring(k["z"], k["cx"], k["cy"], k["rx"], k["ry_top"], k["ry_bot"],
                                      k["n_top"], k["n_bot"], 0.05, 0, 0, 26) for k in skirt_st])

        # Sharp Ferrari SF-24 / RB20 Overbite Carbon Shark-Mouth Radiator Intake Shroud
        loft_rings(f"Sidepod_Inlet_{s}", "carbon", [
            superellipse_ring(0.635, s * 0.502, 0.258, 0.248, 0.092, 0.042, 4.8, 3.6, 0.04, -s * 0.025, 0, 28),
            superellipse_ring(0.550, s * 0.508, 0.228, 0.260, 0.122, 0.074, 4.4, 3.4, 0.05, -s * 0.032, 0, 28),
        ], cap_front=False, cap_back=True)
        # Recessed Honeycomb Radiator Matrix
        loft_rings(f"Sidepod_Radiator_{s}", "radiator", [
            superellipse_ring(0.578, s * 0.506, 0.232, 0.215, 0.086, 0.048, 4.2, 3.4, 0, 0, 0, 18),
            superellipse_ring(0.515, s * 0.506, 0.226, 0.205, 0.082, 0.045, 4.2, 3.4, 0, 0, 0, 18),
        ])

        # Sleek Electric-Cyan & Porcelain White Swept Livery Divider separating Scarlet upper deck from Carbon undercut!
        cyan_line = [
            (s * 0.772, 0.128, 0.44), (s * 0.798, 0.106, 0.06),
            (s * 0.715, 0.072, -0.44), (s * 0.545, 0.045, -0.92), (s * 0.345, 0.032, -1.36),
        ]
        build_tube_profile(f"Sidepod_Cyan_Flash_{s}", "cyan", cyan_line, (0.0055, 0.009), segs=8)
        white_line = [(p[0] - s * 0.003, p[1] + 0.015, p[2]) for p in cyan_line]
        build_tube_profile(f"Sidepod_White_Flash_{s}", "ceramic", white_line, (0.0045, 0.007), segs=8)

        # Recessed Flush Cooling Gill Louver Cassette in Upper Downwash Ramp (8 crisp carbon slats)
        for g in range(8):
            gz = 0.16 - g * 0.090
            gx = s * (0.512 - g * 0.015)
            gy = 0.332 - g * 0.020
            extrude_plate(f"Sidepod_Gill_{s}_{g}", "obsidian", gx, 0.175 - g * 0.009,
                          [(gz + 0.024, gy + 0.005), (gz - 0.024, gy - 0.005),
                           (gz - 0.028, gy - 0.012), (gz + 0.020, gy - 0.002)],
                          bevel=0.001, yaw=s * 0.16, roll=-s * 0.14)

        # Crisp, NON-MIRRORED, Flush "APEX" Wordmark on BOTH outer sidepod flanks!
        # Driver-left (+X) viewed from outside (+X looking toward -X): viewer's left is -Z (rear), viewer's right is +Z (nose)!
        # Driver-right (-X) viewed from outside (-X looking toward +X): viewer's left is +Z (nose), viewer's right is -Z (rear)!
        apex_letters = [
            [(0, 0), (.32, 1), (.67, 1), (1, 0), (.72, 0), (.5, .74), (.39, .36),
             (.57, .36), (.62, .18), (.33, .18), (.27, 0)],
            [(0, 0), (0, 1), (.85, 1), (1, .84), (1, .49), (.85, .32), (.36, .32),
             (.36, .53), (.68, .53), (.73, .59), (.73, .73), (.68, .78), (.27, .78), (.27, 0)],
            [(0, 0), (0, 1), (1, 1), (1, .78), (.28, .78), (.28, .61), (.88, .61),
             (.88, .4), (.28, .4), (.28, .22), (1, .22), (1, 0)],
            [(0, 0), (.32, .51), (.01, 1), (.34, 1), (.51, .72), (.68, 1), (1, 1),
             (.69, .51), (1, 0), (.68, 0), (.5, .30), (.31, 0)],
        ]

        def flank_surf(u_along, v_height, side=s):
            # When viewing +X flank from +X: left-to-right runs from z=-0.38 to z=+0.34!
            # Wait: check right-hand rule! Camera at (+5, 0, 0) looking at (0, 0, 0), up = +Y:
            # forward = (-1, 0, 0), right = forward x up = (0, 0, -1)!
            # So viewer's RIGHT is -Z (rear) and viewer's LEFT is +Z (nose) on the +X side!!
            # And on the -X side, camera at (-5, 0, 0) looking at (0,0,0): forward=(+1,0,0), right=(0,0,+1) -> viewer's LEFT is -Z, RIGHT is +Z!
            z = 0.34 - u_along * 0.72 if side > 0 else -0.38 + u_along * 0.72
            # Interpolate exact pod station at z
            k0, k1 = pod_st[0], pod_st[-1]
            for idx in range(len(pod_st) - 1):
                a, b = pod_st[idx], pod_st[idx + 1]
                if a["z"] >= z >= b["z"]:
                    k0, k1 = a, b
                    break
            f = (z - k0["z"]) / (k1["z"] - k0["z"] + 1e-9)
            cx = k0["cx"] + (k1["cx"] - k0["cx"]) * f
            cy = k0["cy"] + (k1["cy"] - k0["cy"]) * f
            rx = k0["rx"] + (k1["rx"] - k0["rx"]) * f
            ry_t = k0["ry_top"] + (k1["ry_top"] - k0["ry_top"]) * f
            ry_b = k0["ry_bot"] + (k1["ry_bot"] - k0["ry_bot"]) * f
            nt = k0["n_top"] + (k1["n_top"] - k0["n_top"]) * f
            nb = k0["n_bot"] + (k1["n_bot"] - k0["n_bot"]) * f
            pinch = k0["pinch"] + (k1["pinch"] - k0["pinch"]) * f

            y = cy + 0.015 + (v_height - 0.5) * 0.115
            dy = (y - cy) / max(0.02, ry_t if y >= cy else ry_b)
            dy = max(-0.90, min(0.90, dy))
            n_exp = nt if y >= cy else nb
            p_fac = 1.0 - pinch * max(0.0, dy)
            x_mag = rx * p_fac * max(0.0, 1.0 - abs(dy) ** n_exp) ** (1.0 / n_exp)
            x = cx + side * (x_mag + 0.0045) - side * 0.035 * dy
            return (x, y, z)

        for li, glyph in enumerate(apex_letters):
            uvs_g = [(0.05 + li * 0.235 + x * 0.195 + y * 0.032, 0.12 + y * 0.76) for x, y in glyph]
            add_graphic_panel(f"Sidepod_APEX_{s}_{li}", "ceramic", uvs_g, flank_surf, (s, 0, 0), col_name="CarBody")

    # =========================================================================
    # 4. SCULPTED F1 ROLL-HOOP AIRBOX, ENGINE COVER, SHARK FIN & T-CAM
    #    Smoothly tapered into cockpit coaming with dark carbon cooling shoulder accent
    # =========================================================================
    eng_st = catmull_rom_stations([
        {"z": -0.34, "cx": 0, "cy": 0.24, "rx": 0.332, "ry_top": 0.538, "ry_bot": 0.34, "n_top": 2.4, "n_bot": 4.0, "pinch": 0.56},
        {"z": -0.62, "cx": 0, "cy": 0.23, "rx": 0.312, "ry_top": 0.542, "ry_bot": 0.34, "n_top": 2.3, "n_bot": 4.0, "pinch": 0.58},
        {"z": -1.06, "cx": 0, "cy": 0.18, "rx": 0.248, "ry_top": 0.415, "ry_bot": 0.28, "n_top": 2.2, "n_bot": 3.6, "pinch": 0.54},
        {"z": -1.54, "cx": 0, "cy": 0.13, "rx": 0.168, "ry_top": 0.258, "ry_bot": 0.23, "n_top": 2.4, "n_bot": 3.2, "pinch": 0.40},
        {"z": -1.92, "cx": 0, "cy": 0.12, "rx": 0.114, "ry_top": 0.152, "ry_bot": 0.18, "n_top": 2.6, "n_bot": 3.0, "pinch": 0.22},
        {"z": -2.13, "cx": 0, "cy": 0.12, "rx": 0.070, "ry_top": 0.086, "ry_bot": 0.11, "n_top": 2.6, "n_bot": 2.8, "pinch": 0.10},
    ], steps=4)
    loft_rings("Engine_Cover", "scarlet",
               [superellipse_ring(k["z"], 0, k["cy"], k["rx"], k["ry_top"], k["ry_bot"],
                                  k["n_top"], k["n_bot"], k["pinch"], 0, 0, 42) for k in eng_st],
               uv_mode="side")

    # Carbon Roll-Hoop Airbox Intake Scoop + Center Splitter + Honeycomb
    loft_rings("Airbox_Carbon_Lip", "carbon", [
        superellipse_ring(-0.300, 0, 0.658, 0.110, 0.100, 0.060, 2.2, 3.2, 0.38, 0, 0, 28),
        superellipse_ring(-0.338, 0, 0.658, 0.128, 0.114, 0.070, 2.2, 3.2, 0.38, 0, 0, 28),
        superellipse_ring(-0.495, 0, 0.648, 0.096, 0.110, 0.064, 2.2, 3.2, 0.40, 0, 0, 28),
    ], cap_front=False, cap_back=True)
    loft_rings("Airbox_Intake_Core", "radiator", [
        superellipse_ring(-0.332, 0, 0.658, 0.102, 0.094, 0.055, 2.2, 3.0, 0.36, 0, 0, 16),
        superellipse_ring(-0.380, 0, 0.656, 0.096, 0.088, 0.050, 2.2, 3.0, 0.36, 0, 0, 16),
    ])
    extrude_plate("Airbox_Divider", "carbon", 0, 0.015,
                  [(-0.31, 0.59), (-0.38, 0.59), (-0.38, 0.745), (-0.31, 0.745)], bevel=0.002)

    # Dorsal Shark Fin (matte obsidian + electric cyan razor trim)
    extrude_plate("Shark_Fin", "obsidian", 0, 0.015,
                  [(-0.56, 0.768), (-1.16, 0.722), (-1.60, 0.625), (-1.82, 0.455),
                   (-1.80, 0.240), (-1.15, 0.345), (-0.56, 0.475)], bevel=0.002)
    extrude_plate("Shark_Fin_Cyan", "cyan", 0, 0.018,
                  [(-0.58, 0.774), (-1.16, 0.730), (-1.60, 0.633), (-1.82, 0.464),
                   (-1.81, 0.452), (-1.59, 0.621), (-1.15, 0.718), (-0.58, 0.762)], bevel=0.001)

    # FIA Broadcast T-Cam
    extrude_plate("TCam_Stem", "carbon", 0, 0.030,
                  [(-0.46, 0.755), (-0.57, 0.755), (-0.55, 0.885), (-0.48, 0.885)], bevel=0.003)
    build_swept_wing("TCam_Bar", "tcam_accent", span=0.30, chord_root=0.064, chord_tip=0.056,
                     thickness=0.022, camber=0.0, aoa_root=0.0, aoa_tip=0.0, sweep=0.01,
                     y_center=0.888, z_center=-0.515, span_segs=10)
    for s in (-1, 1):
        extrude_plate(f"TCam_Optics_{s}", "obsidian", s * 0.132, 0.026,
                      [(-0.475, 0.874), (-0.555, 0.874), (-0.555, 0.902), (-0.475, 0.902)], bevel=0.003)

    # =========================================================================
    # 5. 2025 FIA 4-ELEMENT CURVED SWEEP FRONT WING + CLEAN MINIATURE BRACKETS
    # =========================================================================
    build_swept_wing("FW_Mainplane", "carbon", span=1.82, chord_root=0.31, chord_tip=0.25,
                     thickness=0.026, camber=-0.026, aoa_root=0.04, aoa_tip=0.07, sweep=0.14,
                     y_center=-0.105, z_center=2.14, center_drop=0.034, span_segs=28, endplate_roll=0.058)
    build_swept_wing("FW_Flap2", "scarlet", span=1.80, chord_root=0.165, chord_tip=0.140,
                     thickness=0.018, camber=-0.030, aoa_root=0.18, aoa_tip=0.22, sweep=0.145,
                     y_center=-0.060, z_center=1.99, center_drop=0.018, span_segs=26, endplate_roll=0.052)
    build_swept_wing("FW_Flap3", "scarlet", span=1.78, chord_root=0.125, chord_tip=0.105,
                     thickness=0.015, camber=-0.026, aoa_root=0.30, aoa_tip=0.34, sweep=0.15,
                     y_center=-0.016, z_center=1.885, center_drop=0.010, span_segs=24, endplate_roll=0.048)
    build_swept_wing("FW_Flap4", "carbon", span=1.75, chord_root=0.088, chord_tip=0.074,
                     thickness=0.012, camber=-0.022, aoa_root=0.42, aoa_tip=0.46, sweep=0.155,
                     y_center=0.022, z_center=1.80, center_drop=0.004, dihedral=0.020, span_segs=22, endplate_roll=0.038)

    for s in (-1, 1):
        ep_zy = [
            (2.14, -0.115), (2.06, -0.025), (1.92, 0.082), (1.76, 0.142),
            (1.66, 0.126), (1.64, 0.025), (1.68, -0.108), (1.88, -0.125),
        ]
        extrude_plate(f"FW_Endplate_{s}", "scarlet", s * 0.915, 0.020, ep_zy,
                      bevel=0.005, yaw=s * 0.045, roll=-s * 0.14)
        extrude_plate(f"FW_Footplate_{s}", "carbon", s * 0.918, 0.024,
                      [(2.14, -0.118), (1.88, -0.128), (1.68, -0.110), (1.68, -0.068), (2.10, -0.082)],
                      bevel=0.003, yaw=s * 0.045, roll=-s * 0.14)
        build_tube_profile(f"FW_Diveplane_{s}", "carbon",
                           [(s * 0.944, -0.032, 2.02), (s * 0.960, 0.008, 1.88), (s * 0.940, 0.050, 1.74)],
                           (0.024, 0.005), segs=10)
        build_tube_profile(f"FW_Cyan_{s}", "cyan",
                           [(s * 0.928, -0.085, 2.11), (s * 0.912, 0.018, 1.98), (s * 0.896, 0.116, 1.82)],
                           (0.0038, 0.0075), segs=8)
        extrude_plate(f"FW_Pylon_{s}", "carbon", s * 0.088, 0.014,
                      [(2.26, -0.12), (2.26, -0.03), (2.06, 0.01), (2.06, -0.11)], bevel=0.002)
        # Sleek low-profile metallic slot-gap separator brackets (tucked cleanly between elements!)
        for bx in (0.32, 0.62):
            sw = 0.145 * ((bx / 0.91) ** 1.65)
            for zf, yf in ((2.02 - sw, -0.072), (1.92 - sw, -0.030), (1.84 - sw, 0.008)):
                extrude_plate(f"FW_Tab_{s}_{bx:.2f}_{zf:.2f}", "titanium", s * bx, 0.006,
                              [(zf + 0.016, yf - 0.010), (zf - 0.016, yf + 0.004),
                               (zf - 0.018, yf - 0.005), (zf + 0.014, yf - 0.018)], bevel=0.001)

    # =========================================================================
    # 6. GROUND-EFFECT VENTURI FLOOR, EDGE WING, FENCES & 4-CHANNEL DIFFUSER
    # =========================================================================
    floor_xz = [
        (-0.34, 0.88), (0.34, 0.88), (0.64, 0.64), (0.81, 0.30),
        (0.81, -0.58), (0.56, -0.92), (0.54, -1.78), (0.46, -2.06),
        (-0.46, -2.06), (-0.54, -1.78), (-0.56, -0.92), (-0.81, -0.58),
        (-0.81, 0.30), (-0.64, 0.64),
    ]
    n_f = len(floor_xz)
    f_verts = [(x, -0.168, z) for x, z in floor_xz] + [(x, -0.132, z) for x, z in floor_xz]
    f_faces = [list(reversed(range(n_f))), list(range(n_f, 2 * n_f))]
    for i in range(n_f):
        j = (i + 1) % n_f
        f_faces.append((i, j, n_f + j, n_f + i))
    make_obj("Venturi_Floor", "carbon_matte", f_verts, f_faces, smooth=False, bevel=0.006)

    for s in (-1, 1):
        for fi, (fx, fz0, fz1, fh) in enumerate(((0.46, 0.78, 0.34, 0.02), (0.62, 0.70, 0.28, 0.045), (0.76, 0.56, 0.16, 0.065))):
            extrude_plate(f"Floor_Fence_{s}_{fi}", "carbon", s * fx, 0.011,
                          [(fz0, -0.155), (fz0 - 0.08, fh), (fz1, fh - 0.04), (fz1, -0.155)],
                          bevel=0.002, yaw=s * (0.06 + fi * 0.03))
        edge_pts = [
            (s * 0.76, -0.122, 0.52), (s * 0.835, -0.115, 0.18),
            (s * 0.835, -0.115, -0.48), (s * 0.61, -0.122, -0.86),
        ]
        build_tube_profile(f"Floor_Edge_Wing_{s}", "carbon", edge_pts, (0.022, 0.007), segs=10)
        build_tube_profile(f"Floor_Edge_Cyan_{s}", "cyan",
                           [(p[0] + s * 0.012, p[1] + 0.004, p[2]) for p in edge_pts], (0.0032, 0.0032), segs=6)

    build_swept_wing("Rear_Diffuser_Ramp", "carbon_matte", span=1.02, chord_root=0.46, chord_tip=0.40,
                     thickness=0.024, camber=0.02, aoa_root=0.32, aoa_tip=0.30, sweep=0.02,
                     y_center=-0.072, z_center=-1.94, span_segs=14)
    for sx in (-0.46, -0.18, 0.18, 0.46):
        extrude_plate(f"Diffuser_Strake_{sx:.2f}", "carbon", sx, 0.015,
                      [(-1.70, -0.160), (-2.13, -0.140), (-2.14, 0.022), (-1.74, -0.055)], bevel=0.003)

    # =========================================================================
    # 7. SWEPT 52-DEG AERODYNAMIC TEARDROP FIA HALO + FLUSH CHASSIS BOOTS
    #    Authentic Ferrari SF-24 / F1 swept rake (NO upright rollbar hoop!)
    # =========================================================================
    halo_pts = [
        (-0.272, 0.492, -0.38), (-0.332, 0.605, -0.08), (-0.326, 0.692, 0.20),
        (-0.228, 0.748, 0.46), (-0.118, 0.770, 0.60), (0.000, 0.776, 0.65),
        (0.118, 0.770, 0.60), (0.228, 0.748, 0.46),
        (0.326, 0.692, 0.20), (0.332, 0.605, -0.08), (0.272, 0.492, -0.38),
    ]
    halo_radii = [
        (0.044, 0.028), (0.040, 0.025), (0.038, 0.023),
        (0.036, 0.022), (0.036, 0.022), (0.038, 0.024),
        (0.036, 0.022), (0.036, 0.022),
        (0.038, 0.023), (0.040, 0.025), (0.044, 0.028),
    ]
    build_tube_profile("FIA_Halo_Bow", "carbon", halo_pts, halo_radii, segs=20)
    build_tube_profile("FIA_Halo_Crest_Accent", "scarlet", [
        (-0.25, 0.742, 0.41), (-0.125, 0.782, 0.58), (0.0, 0.794, 0.655),
        (0.125, 0.782, 0.58), (0.25, 0.742, 0.41),
    ], (0.015, 0.008), segs=12)

    for s in (-1, 1):
        loft_rings(f"Halo_Rear_Boot_{s}", "carbon", [
            superellipse_ring(-0.28, s * 0.305, 0.520, 0.042, 0.038, 0.034, 3.0, 3.0, 0, 0, 0, 16),
            superellipse_ring(-0.42, s * 0.265, 0.482, 0.046, 0.042, 0.040, 3.0, 3.0, 0, 0, 0, 16),
        ])

    # Swept 48-degree Knife-Edge Front Halo Pillar with smooth curved brow transition
    build_tube_profile("Halo_Post", "carbon",
                       [(0, 0.774, 0.650), (0, 0.735, 0.715), (0, 0.585, 0.840), (0, 0.388, 0.965)],
                       [(0.022, 0.030), (0.018, 0.032), (0.015, 0.030), (0.024, 0.040)],
                       segs=16, col_name="HaloPost")

    # =========================================================================
    # 8. SCULPTED 2025 F1 AERO WING MIRRORS (aligned to ±0.54, 0.447, 0.626)
    # =========================================================================
    for s in (-1, 1):
        loft_rings(f"Aero_Mirror_Shell_{s}", "scarlet", [
            superellipse_ring(0.745, s * 0.540, 0.447, 0.026, 0.014, 0.012, 3.6, 3.6, 0, 0, 0, 20),
            superellipse_ring(0.700, s * 0.540, 0.447, 0.088, 0.032, 0.028, 4.0, 4.0, 0, 0, 0, 20),
            superellipse_ring(0.655, s * 0.540, 0.447, 0.106, 0.042, 0.038, 4.4, 4.4, 0, 0, 0, 20),
            superellipse_ring(0.624, s * 0.540, 0.447, 0.108, 0.041, 0.037, 4.4, 4.4, 0, 0, 0, 20),
        ], cap_front=True, cap_back=False)
        build_tube_profile(f"Aero_Mirror_Shroud_{s}", "carbon",
                           [(s * 0.435, 0.495, 0.695), (s * 0.540, 0.506, 0.690), (s * 0.648, 0.495, 0.680)],
                           (0.028, 0.005), segs=10)
        build_tube_profile(f"Aero_Mirror_StayH_{s}", "carbon",
                           [(s * 0.295, 0.365, 0.58), (s * 0.430, 0.408, 0.64), (s * 0.525, 0.435, 0.665)],
                           (0.014, 0.005), segs=10)
        build_tube_profile(f"Aero_Mirror_StayV_{s}", "carbon",
                           [(s * 0.510, 0.335, 0.55), (s * 0.535, 0.415, 0.655)],
                           (0.012, 0.004), segs=8)

    # =========================================================================
    # 9. TWIN HEAT-BLUED TITANIUM EXHAUSTS & INBOARD SUSPENSION SOCKETS
    # =========================================================================
    for s in (-1, 1):
        loft_rings(f"Exhaust_Barrel_{s}", "heat_titanium", [
            superellipse_ring(-1.86, s * 0.092, 0.215, 0.048, 0.048, 0.048, 2.0, 2.0, 0, 0, 0, 22),
            superellipse_ring(-2.13, s * 0.092, 0.215, 0.044, 0.044, 0.044, 2.0, 2.0, 0, 0, 0, 22),
        ], cap_front=False, cap_back=False)
        loft_rings(f"Exhaust_Lip_{s}", "titanium", [
            superellipse_ring(-2.125, s * 0.092, 0.215, 0.046, 0.046, 0.046, 2.0, 2.0, 0, 0, 0, 22),
            superellipse_ring(-2.148, s * 0.092, 0.215, 0.044, 0.044, 0.044, 2.0, 2.0, 0, 0, 0, 22),
            superellipse_ring(-2.148, s * 0.092, 0.215, 0.036, 0.036, 0.036, 2.0, 2.0, 0, 0, 0, 22),
            superellipse_ring(-2.020, s * 0.092, 0.215, 0.030, 0.030, 0.030, 2.0, 2.0, 0, 0, 0, 22),
        ], cap_front=False, cap_back=True)

    hardpoints = [
        (-1, [(-0.21, 0.155, 1.48), (-0.26, 0.145, 1.12), (-0.19, -0.105, 1.46), (-0.25, -0.110, 1.10), (-0.24, 0.205, 1.24)]),
        (1,  [(0.21, 0.155, 1.48), (0.26, 0.145, 1.12), (0.19, -0.105, 1.46), (0.25, -0.110, 1.10), (0.24, 0.205, 1.24)]),
        (-1, [(-0.26, 0.125, -1.06), (-0.18, 0.130, -1.52), (-0.25, -0.115, -1.08), (-0.17, -0.110, -1.54), (-0.20, 0.195, -1.24)]),
        (1,  [(0.26, 0.125, -1.06), (0.18, 0.130, -1.52), (0.25, -0.115, -1.08), (0.17, -0.110, -1.54), (0.20, 0.195, -1.24)]),
    ]
    for hi, (side, pts) in enumerate(hardpoints):
        for pi, (x, y, z) in enumerate(pts):
            build_tube_profile(f"Clevis_{hi}_{pi}", "titanium",
                               [(x - side * 0.08, y, z), (x + side * 0.006, y, z)], (0.015, 0.015), segs=10)


def build_rear_wing_2025():
    col = "RearAero"
    span = 1.16
    half = span * 0.5

    build_swept_wing("RW_Mainplane", "carbon", span=span, chord_root=0.33, chord_tip=0.30,
                     thickness=0.032, camber=-0.034, aoa_root=0.14, aoa_tip=0.16, sweep=0.025,
                     y_center=0.585, z_center=-1.86, center_drop=0.032, span_segs=22,
                     endplate_roll=0.068, col_name=col)
    build_swept_wing("RW_BeamWing", "carbon", span=span * 0.96, chord_root=0.24, chord_tip=0.22,
                     thickness=0.022, camber=-0.026, aoa_root=0.22, aoa_tip=0.24, sweep=0.02,
                     y_center=0.325, z_center=-1.92, arch=0.020, span_segs=18, col_name=col)
    extrude_plate("RW_DRS_Flap", "scarlet", 0, span,
                  [(-1.985, 0.705), (-1.970, 0.715), (-1.972, 0.735), (-2.012, 0.806),
                   (-2.058, 0.868), (-2.104, 0.910), (-2.122, 0.908), (-2.025, 0.720)],
                  bevel=0.002, col_name=col)

    # Central Carbon DRS Actuator Pod tucked forward of flap rear face (NEVER clips "APEX" text!)
    loft_rings("RW_DRS_Pod", "carbon", [
        superellipse_ring(-1.72, 0, 0.675, 0.024, 0.034, 0.026, 3.0, 3.0, 0, 0, 0, 14),
        superellipse_ring(-1.90, 0, 0.735, 0.026, 0.042, 0.030, 3.0, 3.0, 0, 0, 0, 14),
        superellipse_ring(-2.00, 0, 0.785, 0.018, 0.026, 0.018, 2.8, 2.8, 0, 0, 0, 14),
    ], col_name=col)

    def rear_face(x, y):
        return (-x, y, -2.122 + (0.908 - y) * 0.097 / 0.188 - 0.0018)

    rear_n = (0, -0.46, -1.0)
    letters = [
        [(0, 0), (.32, 1), (.67, 1), (1, 0), (.72, 0), (.5, .74), (.39, .36),
         (.57, .36), (.62, .18), (.33, .18), (.27, 0)],
        [(0, 0), (0, 1), (.85, 1), (1, .84), (1, .49), (.85, .32), (.36, .32),
         (.36, .53), (.68, .53), (.73, .59), (.73, .73), (.68, .78), (.27, .78), (.27, 0)],
        [(0, 0), (0, 1), (1, 1), (1, .78), (.28, .78), (.28, .61), (.88, .61),
         (.88, .4), (.28, .4), (.28, .22), (1, .22), (1, 0)],
        [(0, 0), (.32, .51), (.01, 1), (.34, 1), (.51, .72), (.68, 1), (1, 1),
         (.69, .51), (1, 0), (.68, 0), (.5, .30), (.31, 0)],
    ]
    for i, glyph in enumerate(letters):
        xy = [(-0.348 + 0.172 * i + 0.148 * x + 0.022 * y, 0.752 + 0.125 * y) for x, y in glyph]
        add_graphic_panel("RW_APEX_" + "APEX"[i], "ceramic", xy, rear_face, rear_n, col_name=col)

    for s in (-1, 1):
        for x0, w in ((0.418, 0.022), (0.456, 0.072)):
            add_graphic_panel(f"RW_Shoulder_{s}_{x0}", "ceramic",
                              [(s * x0, 0.735), (s * (x0 + w), 0.735),
                               (s * (x0 + w + 0.034), 0.896), (s * (x0 + 0.034), 0.896)],
                              rear_face, rear_n, col_name=col)
        # Sleek 2025 F1 tight-tucked carbon swan-neck rear wing pylon
        extrude_plate(f"RW_SwanNeck_{s}", "carbon", s * 0.065, 0.015,
                      [(-1.79, 0.18), (-1.85, 0.44), (-1.83, 0.56), (-1.89, 0.625),
                       (-1.92, 0.645), (-1.86, 0.652), (-1.77, 0.585), (-1.76, 0.43),
                       (-1.72, 0.18)], bevel=0.002, col_name=col)
        extrude_plate(f"RW_Endplate_{s}", "scarlet", s * (half + 0.008), 0.022,
                      [(-1.69, 0.60), (-1.72, 0.76), (-1.82, 0.86), (-2.10, 0.925),
                       (-2.148, 0.905), (-2.152, 0.345), (-2.095, 0.270), (-1.96, 0.265),
                       (-1.81, 0.335), (-1.73, 0.455)], bevel=0.005, col_name=col)
        extrude_plate(f"RW_CarbonHeel_{s}", "carbon", s * (half + 0.008), 0.028,
                      [(-1.70, 0.51), (-1.96, 0.48), (-2.152, 0.405), (-2.152, 0.330),
                       (-2.098, 0.260), (-1.955, 0.252), (-1.81, 0.320), (-1.73, 0.440)],
                      bevel=0.003, col_name=col)
        extrude_plate(f"RW_LampRail_{s}", "carbon", s * (half + 0.008), 0.036,
                      [(-2.132, 0.898), (-2.162, 0.892), (-2.162, 0.352), (-2.132, 0.358)],
                      bevel=0.004, col_name=col)
        for i in range(3):
            z = -1.78 - 0.042 * i
            y = 0.442 - 0.039 * i
            extrude_plate(f"RW_Louvre_{s}_{i}", "titanium", s * (half + 0.023), 0.007,
                          [(z, y), (z - 0.215, y - 0.030), (z - 0.225, y - 0.042), (z - 0.014, y - 0.018)],
                          bevel=0.001, col_name=col)

        glyphs = [
            [(0, .69), (0, .86), (.16, 1), (.84, 1), (1, .86), (1, .57), (.83, .43),
             (.31, .29), (.31, .22), (1, .22), (1, 0), (0, 0), (0, .37), (.15, .49),
             (.7, .63), (.7, .77), (.29, .77), (.29, .69)],
            [(0, 1), (1, 1), (1, .78), (.48, 0), (.15, 0), (.71, .76), (0, .76)],
        ]
        for i, glyph in enumerate(glyphs):
            add_graphic_panel(f"RW_Num_{s}_{i}", "ceramic",
                              [(-0.142 + i * 0.138 + x * 0.122 + y * 0.024, 0.525 + y * 0.225) for x, y in glyph],
                              lambda u, v, side=s: (side * (half + 0.021), v, -1.93 - side * u),
                              (s, 0, 0), col_name=col)
        for z, y in ((-1.775, 0.75), (-2.08, 0.84), (-2.09, 0.45)):
            bolt = [(0.009 * math.sin(k * math.pi / 3), 0.009 * math.cos(k * math.pi / 3)) for k in range(6)]
            add_graphic_panel(f"RW_Bolt_{s}_{z}", "titanium", bolt,
                              lambda u, v, side=s, yy=y, zz=z: (side * (half + 0.020), yy + v, zz + u),
                              (s, 0, 0), col_name=col)
        for i in range(10):
            y = 0.390 + 0.047 * i
            add_graphic_panel(f"RW_BrakeLED_{s}_{i}", "brake",
                              [(-0.011, 0), (0.011, 0.004), (0.011, 0.038), (-0.011, 0.034)],
                              lambda u, v, side=s, yy=y: (side * (half + 0.008 + u), yy + v, -2.164),
                              (0, 0, -1), col_name=col)

    extrude_plate("RW_RainHousing", "carbon", 0, 0.105,
                  [(-2.08, 0.022), (-2.155, 0.022), (-2.155, 0.198), (-2.08, 0.198)],
                  bevel=0.007, col_name=col)
    for i in range(5):
        for j in range(-1, 2):
            add_graphic_panel(f"RW_RainLED_{i}_{j}", "rain",
                              [(-0.010, -0.007), (-0.007, -0.010), (0.007, -0.010), (0.010, -0.007),
                               (0.010, 0.007), (0.007, 0.010), (-0.007, 0.010), (-0.010, 0.007)],
                              lambda u, v, jj=j, ii=i: (jj * 0.027 + u, 0.048 + ii * 0.031 + v, -2.157),
                              (0, 0, -1), col_name=col)


def bake_rear_aero_js():
    groups = defaultdict(lambda: ({}, []))
    graph = bpy.context.evaluated_depsgraph_get()
    rear_col = bpy.data.collections.get("RearAero")
    for ob in rear_col.objects:
        if ob.type != "MESH" or ob.hide_render:
            continue
        obj = ob.evaluated_get(graph)
        data = obj.to_mesh()
        data.transform(obj.matrix_world)
        data.calc_loop_triangles()
        for tri in data.loop_triangles:
            mat_name = data.materials[tri.material_index].name
            verts, indices = groups[mat_name]
            for i in tri.loops:
                x, y, z = data.vertices[data.loops[i].vertex_index].co
                a, b, c = data.corner_normals[i].vector
                packed = struct.pack("<hhhbbb", *[round(10000 * f) for f in (x, z, -y)],
                                     *[round(127 * f) for f in (a, c, -b)])
                indices.append(verts.setdefault(packed, len(verts)))
        obj.to_mesh_clear()

    allowed = {"carbon", "scarlet", "ceramic", "brake", "rain", "titanium"}
    assert set(groups) == allowed, f"Expected {allowed}, got {set(groups)}"
    lines = ["// Generated by tools/blender/ar01_hero.py. Do not edit.",
             "export const rearAero = {"]
    for name, (verts, indices) in sorted(groups.items()):
        raw = b"".join(verts) + struct.pack(f"<{len(indices)}H", *indices)
        encoded = base64.b64encode(raw).decode("ascii")
        lines.append(f'  {name}: [{len(verts)}, "{encoded}"],')
        print(f"  rearAero.{name}: {len(verts)} verts, {len(indices)//3} tris")
    OUT_REAR_JS.write_text("\n".join(lines + ["};", ""]), encoding="ascii")
    print(f"Wrote {OUT_REAR_JS} ({OUT_REAR_JS.stat().st_size} bytes)")


def export_hero_body_glb():
    bpy.ops.object.select_all(action="DESELECT")
    graph = bpy.context.evaluated_depsgraph_get()
    export_col = bpy.data.collections.new("ExportGLB")
    bpy.context.scene.collection.children.link(export_col)

    def merge_collection_by_mat(src_col_name, prefix):
        by_mat = defaultdict(list)
        src_col = bpy.data.collections.get(src_col_name)
        if not src_col:
            return
        for ob in src_col.objects:
            if ob.type != "MESH":
                continue
            ev = ob.evaluated_get(graph)
            me = ev.to_mesh()
            me.transform(ob.matrix_world)
            mat_name = ob.data.materials[0].name if ob.data.materials else "carbon"
            by_mat[mat_name].append(me)

        for mat_name, meshes in by_mat.items():
            bm = bmesh.new()
            for me in meshes:
                bm.from_mesh(me)
            out_mesh = bpy.data.meshes.new(f"{prefix}_{mat_name}")
            bm.to_mesh(out_mesh)
            bm.free()
            out_mesh.polygons.foreach_set("use_smooth", [True] * len(out_mesh.polygons))
            out_mesh.update()
            out_obj = bpy.data.objects.new(f"{prefix}_{mat_name}", out_mesh)
            out_obj.data.materials.append(bpy.data.materials[mat_name])
            export_col.objects.link(out_obj)
            print(f"  GLB node {out_obj.name}: {len(out_mesh.vertices)} verts, {len(out_mesh.polygons)} polys")

    merge_collection_by_mat("CarBody", "body")
    merge_collection_by_mat("HaloPost", "halopost")

    bpy.ops.object.select_all(action="DESELECT")
    for ob in export_col.objects:
        ob.select_set(True)

    OUT_GLB.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT_GLB),
        export_format="GLB",
        use_selection=True,
        export_normals=True,
        export_texcoords=True,
        export_materials="EXPORT",
    )
    print(f"Wrote {OUT_GLB} ({OUT_GLB.stat().st_size} bytes)")


def render_studio_previews(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    export_col = bpy.data.collections.get("ExportGLB")
    if export_col:
        for ob in export_col.objects:
            ob.hide_render = True

    make_mat("ref_tire", "181a1f", metallic=0.05, roughness=0.82)
    make_mat("ref_rim", "8c949e", metallic=0.88, roughness=0.22)
    make_mat("ref_floor", "1a1f28", metallic=0.05, roughness=0.38)
    for sx in (-0.84, 0.84):
        for sz in (1.30, -1.30):
            bpy.ops.mesh.primitive_cylinder_add(vertices=36, radius=0.33, depth=0.31 if sz > 0 else 0.36,
                                                location=to_bl((sx, -0.02, sz)), rotation=(0, math.pi / 2, 0))
            bpy.context.active_object.data.materials.append(bpy.data.materials["ref_tire"])
            bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=0.225, depth=0.32 if sz > 0 else 0.37,
                                                location=to_bl((sx, -0.02, sz)), rotation=(0, math.pi / 2, 0))
            bpy.context.active_object.data.materials.append(bpy.data.materials["ref_rim"])
    bpy.ops.mesh.primitive_plane_add(size=24, location=(0, 0, -0.35))
    bpy.context.active_object.data.materials.append(bpy.data.materials["ref_floor"])

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 20
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.view_settings.view_transform = "AgX"

    world = bpy.data.worlds.new("Studio")
    scene.world = world
    bg = world.node_tree.nodes.get("Background")
    bg.inputs[0].default_value = (0.04, 0.05, 0.07, 1.0)
    bg.inputs[1].default_value = 0.8

    for name, loc, energy, sz, col in (
        ("Key", (4.5, -5.0, 4.0), 1800, 3.0, (1.0, 0.94, 0.86)),
        ("Rim", (-4.5, 4.8, 3.2), 1400, 2.5, (0.78, 0.92, 1.0)),
        ("Fill", (-3.5, -4.0, 2.5), 500, 4.0, (0.9, 0.94, 1.0)),
    ):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy, ld.size, ld.color = energy, sz, col
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = (Vector((0, 0, 0.25)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lo)

    cam_d = bpy.data.cameras.new("Cam")
    cam_d.lens = 52
    cam = bpy.data.objects.new("Cam", cam_d)
    scene.collection.objects.link(cam)
    scene.camera = cam

    for fname, loc, tgt in (
        ("v2_01_front_3q.png", (3.6, -4.6, 1.45), (0.0, 0.15, 0.18)),
        ("v2_02_rear_3q.png",  (3.6,  4.8, 1.55), (0.0, 0.05, 0.22)),
        ("v2_03_side_prof.png", (5.8, 0.0, 0.72), (0.0, 0.0, 0.20)),
    ):
        cam.location = loc
        cam.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = str(out / fname)
        bpy.ops.render.render(write_still=True)


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    build_materials()
    build_front_and_monocoque()
    build_rear_wing_2025()
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT_HERO_BLEND), compress=True)
    bake_rear_aero_js()
    export_hero_body_glb()
    if "--render" in sys.argv:
        idx = sys.argv.index("--render")
        render_studio_previews(sys.argv[idx + 1] if idx + 1 < len(sys.argv) else str(HERE / "renders"))


if __name__ == "__main__":
    main()
