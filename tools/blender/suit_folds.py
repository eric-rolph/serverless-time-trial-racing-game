# Folds of the driver's suit, simulated as cloth and measured as heights over the smooth limb.
#   blender --factory-startup -b --python tools/blender/suit_folds.py -- sleeve|leg|leg2 <out folder>
# leg2 is the other leg: the same limb, bent another way before, so that the two do not wear the same folds.
# Writes <out>/<part>_<n>.npy: float32 [rows along the limb, columns around it], metres over the game's own surface.
# tools/suit_folds_pack.py turns them into worker/public/textures/suit_folds.webp.
# The limb's sections are those of driver-rig.js (arm) and cockpit-interior.js (leg): change them there and here.
import bpy, sys, math, os
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

name, out = sys.argv[sys.argv.index("--") + 1], sys.argv[sys.argv.index("--") + 2]
part = "leg" if name.startswith("leg") else name
os.makedirs(out, exist_ok=True)
L1, L2 = 0.308, 0.263
UNDER = 0.0025           # the body lies this far under the game's surface: room for the cloth to lie on it
# Blender's cloth is made for things of a metre with faces of centimetres: at true size it crumples along its own mesh.
# So everything is built four times as large, and the heights are divided again. FOLD_* in the environment are for trying
# other cloths; what stands here made the strip in the game.
SCALE = float(os.environ.get("FOLD_SCALE", "4"))

def smooth(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)

if part == "sleeve":
    # [z, cx, cy, rx, ry top, ry bottom, n top, n bottom] as in buildSkinnedArmGeometry
    ROWS = [
        [-0.044, 0, -0.002, 0.029, 0.031, 0.026, 2.1, 2.1], [-0.026, 0, -0.001, 0.043, 0.047, 0.040, 2.1, 2.2],
        [-0.010, 0, 0.000, 0.048, 0.052, 0.045, 2.2, 2.2], [0.000, 0, 0.001, 0.049, 0.053, 0.046, 2.2, 2.2],
        [L1 * 0.16, 0, 0.002, 0.051, 0.054, 0.047, 2.2, 2.3], [L1 * 0.36, 0, 0.002, 0.049, 0.052, 0.046, 2.3, 2.3],
        [L1 * 0.58, 0, 0.001, 0.046, 0.048, 0.044, 2.3, 2.4], [L1 - 0.048, 0, 0.0000, 0.0422, 0.0428, 0.0416, 2.3, 2.4],
        [L1 - 0.032, 0, -0.0005, 0.0414, 0.0415, 0.0420, 2.3, 2.4], [L1 - 0.016, 0, -0.0012, 0.0408, 0.0404, 0.0426, 2.2, 2.4],
        [L1, 0, -0.0020, 0.0406, 0.0398, 0.0432, 2.2, 2.4], [L1 + 0.016, 0, -0.0012, 0.0408, 0.0405, 0.0424, 2.2, 2.4],
        [L1 + 0.032, 0, -0.0004, 0.0412, 0.0414, 0.0412, 2.3, 2.4], [L1 + 0.048, 0, 0.0010, 0.0415, 0.0420, 0.0398, 2.4, 2.5],
        [L1 + L2 * 0.26, 0, 0.0030, 0.0418, 0.0440, 0.0382, 2.3, 2.5], [L1 + L2 * 0.36, 0, 0.0030, 0.0402, 0.0428, 0.0366, 2.3, 2.5],
        [L1 + L2 * 0.48, 0, 0.0020, 0.0362, 0.0384, 0.0332, 2.4, 2.5], [L1 + L2 * 0.62, 0, 0.0010, 0.0314, 0.0332, 0.0300, 2.5, 2.5],
        [L1 + L2 * 0.75, 0, 0.000, 0.0280, 0.0302, 0.0280, 2.5, 2.5], [L1 + L2 * 0.84, 0, 0.000, 0.0268, 0.0292, 0.0274, 2.6, 2.6],
        [L1 + L2 * 0.91, 0, 0.000, 0.0240, 0.0270, 0.0262, 2.5, 2.5], [L1 + L2 + 0.012, 0, 0.000, 0.0200, 0.0262, 0.0252, 2.8, 2.8],
    ]
    Z0, Z1 = 0.0, L1 + 0.84 * L2          # what is measured: shoulder seam to the sleeve's end under the glove
    BODY0, BODY1 = -0.044, L1 + L2 + 0.012
    JOINT = L1
    # Elbow (degrees) over the frames; the heights are read at the frames of POSES: the two ends of what the game's arms bend.
    KEYS = [(1, 0), (14, 0), (44, 38), (60, 38), (86, 67), (102, 67)]
    POSES = [60, 102]
    BEND_SIGN = 1                          # the forearm comes up towards +y: the crook of the elbow lies at +y
    WIDE = 0.003
    def SLACK(z):
        # A sleeve is cut wider than the wrist and drawn in by its cuff: the cloth gathers above it
        return float(os.environ.get("FOLD_SLACK", "0.08")) + 0.14 * smooth((z - (Z1 - 0.085)) / 0.085)
    TWIST = 50                             # the forearm is turned over, palm down on the wheel: the cuff goes with it
    NU, NV = 96, 216
    def weight(z):                         # share of the forearm's bone; the game's span is 96 mm, flesh gives way over more
        return smooth((z - (JOINT - 0.065)) / 0.13)
else:
    # [z, cx, cy, rx, r top, r bottom, n] as LEG in cockpit-interior.js, the thigh's sag already taken off cy below
    LEG = [
        [-0.010, 0.082, 0.214, 0.074, 0.022, 0.012, 2.3], [0.080, 0.079, 0.212, 0.072, 0.020, 0.011, 2.3],
        [0.210, 0.077, 0.204, 0.069, 0.028, 0.024, 2.1], [0.310, 0.075, 0.192, 0.064, 0.0405, 0.044, 2.0],
        [0.360, 0.074, 0.184, 0.060, 0.049, 0.050, 2.0], [0.410, 0.073, 0.178, 0.056, 0.056, 0.052, 2.0],
        [0.470, 0.073, 0.172, 0.052, 0.047, 0.054, 2.0], [0.550, 0.073, 0.164, 0.049, 0.042, 0.058, 2.0],
        [0.640, 0.072, 0.156, 0.044, 0.040, 0.050, 2.0], [0.710, 0.071, 0.154, 0.041, 0.040, 0.042, 2.0],
        [0.748, 0.070, 0.152, 0.047, 0.047, 0.047, 2.0],
    ]
    def sag(z):
        return 0.030 * smooth((z - 0.02) / 0.08) * (1 - smooth((z - 0.22) / 0.12))
    # A leg's own frame: the thigh is flat in the seat, so the hip end is rounded out towards a pelvis behind it
    ROWS = [[-0.26, 0.082, 0.236, 0.074, 0.060, 0.050, 2.3, 2.3], [-0.12, 0.082, 0.226, 0.074, 0.046, 0.036, 2.3, 2.3]]
    ROWS += [[z, cx, cy - sag(z), rx, rt, rb, n, n] for z, cx, cy, rx, rt, rb, n in LEG]
    ROWS += [[0.80, 0.070, 0.152, 0.040, 0.040, 0.040, 2.0, 2.0]]
    Z0, Z1 = -0.010, 0.748
    BODY0, BODY1 = -0.26, 0.80
    JOINT = 0.410
    HIP = -0.010
    # The knee is bent as for climbing in and laid out again: what stays are the folds of a leg that is nearly straight.
    # The trunk behind the hip comes up to the seated back and stays there.
    KEYS = [(1, 0), (12, 0), (40, 55), (64, 8), (90, 0), (104, 0)] if name == "leg" else [(1, 0), (12, 0), (36, 38), (54, 0), (72, 24), (92, 0), (104, 0)]
    POSES = [104]
    BEND_SIGN = -1                         # the shin goes down: the crook of the knee lies at -y
    WIDE = 0.004
    def SLACK(z):
        return float(os.environ.get("FOLD_SLACK", "0.04")) * (1 if name == "leg" else 0.9) + 0.10 * smooth((z - (Z1 - 0.07)) / 0.07)
    TWIST = 0
    NU, NV = 120, 300
    def weight(z):
        return smooth((z - (JOINT - 0.06)) / 0.12)

ROWS = np.array(ROWS, dtype=np.float64)

def section(z, a, grow):
    """A place on the limb at z and the angle a around it, `grow` metres off the game's surface."""
    row = np.array([np.interp(z, ROWS[:, 0], ROWS[:, k]) for k in range(8)])
    ca, sa = math.cos(a), math.sin(a)
    ry, n = (row[4], row[6]) if sa >= 0 else (row[5], row[7])
    x = math.copysign(abs(ca) ** (2 / n), ca) * (row[3] + grow)
    y = math.copysign(abs(sa) ** (2 / n), sa) * (ry + grow)
    return (row[1] + x) * SCALE, (row[2] + y) * SCALE, z * SCALE

def tube(name, nu, zs, grow, cloth=False):
    if cloth:
        # Triangles with every other ring half a step round: a square grid buckles along its own lines
        verts = [section(z, 2 * math.pi * (i + 0.5 * (j % 2)) / nu, grow) for j, z in enumerate(zs) for i in range(nu)]
        faces = []
        for j in range(len(zs) - 1):
            for i in range(nu):
                a, b, c, d = j * nu + i, j * nu + (i + 1) % nu, (j + 1) * nu + i, (j + 1) * nu + (i + 1) % nu
                faces += [(a, b, c), (b, d, c)] if j % 2 == 0 else [(a, b, d), (a, d, c)]
    else:
        verts = [section(z, 2 * math.pi * i / nu, grow) for z in zs for i in range(nu)]
        faces = [(j * nu + i, j * nu + (i + 1) % nu, (j + 1) * nu + (i + 1) % nu, (j + 1) * nu + i) for j in range(len(zs) - 1) for i in range(nu)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    for p in mesh.polygons:
        p.use_smooth = True
    return obj

# --- Bones: one before the joint, one after it; the leg has the trunk behind the hip as a third
arm_data = bpy.data.armatures.new("rig")
rig = bpy.data.objects.new("rig", arm_data)
bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
mid = section(JOINT, 0, 0)
cy = float(np.interp(JOINT, ROWS[:, 0], ROWS[:, 2])) * SCALE; cx = float(np.interp(JOINT, ROWS[:, 0], ROWS[:, 1])) * SCALE
def bone(name, z0, z1, parent=None):
    b = arm_data.edit_bones.new(name)
    b.head, b.tail = (cx, cy, z0 * SCALE), (cx, cy, z1 * SCALE)
    b.roll = 0
    if parent:
        b.parent = arm_data.edit_bones[parent]
    return b
bone("upper", BODY0 if part == "sleeve" else HIP, JOINT)
bone("lower", JOINT, BODY1, "upper")
if TWIST:
    bone("twist", JOINT + 0.05, BODY1, "lower")
if part == "leg":
    b = arm_data.edit_bones.new("trunk")
    b.head, b.tail = (cx, 0.214 * SCALE, HIP * SCALE), (cx, 0.214 * SCALE, BODY0 * SCALE)
    b.roll = 0
bpy.ops.object.mode_set(mode="POSE")
scene = bpy.context.scene
scene.frame_start, scene.frame_end = 1, POSES[-1]
for frame, deg in KEYS:
    pb = rig.pose.bones["lower"]
    pb.rotation_mode = "XYZ"
    # A turn about the bone's own x; which way that swings the tail is measured below and the sign put right
    pb.rotation_euler = (math.radians(deg), 0, 0)
    pb.keyframe_insert("rotation_euler", frame=frame)
if TWIST:
    pb = rig.pose.bones["twist"]
    pb.rotation_mode = "XYZ"
    for frame, deg in [(1, 0), (KEYS[1][0], 0), (KEYS[2][0], TWIST), (POSES[-1], TWIST)]:
        pb.rotation_euler = (0, math.radians(deg), 0)
        pb.keyframe_insert("rotation_euler", frame=frame)
if part == "leg":
    pb = rig.pose.bones["trunk"]
    pb.rotation_mode = "XYZ"
    for frame, deg in [(1, 0), (12, 0), (40, 58), (POSES[-1], 58)]:
        pb.rotation_euler = (math.radians(deg), 0, 0)
        pb.keyframe_insert("rotation_euler", frame=frame)
bpy.ops.object.mode_set(mode="OBJECT")
# Which way does +x turn the lower bone's tail? It must go to BEND_SIGN * y.
scene.frame_set(KEYS[2][0])
bpy.context.view_layer.update()
tail = rig.matrix_world @ rig.pose.bones["lower"].tail
flip = 1 if (tail.y - cy) * BEND_SIGN > 0 else -1
if part == "leg":
    ttail = rig.matrix_world @ rig.pose.bones["trunk"].tail
    tflip = 1 if ttail.y > 0.214 * SCALE else -1            # the trunk comes up
else:
    tflip = 1
for fc in rig.animation_data.action.fcurves:
    if "twist" in fc.data_path:
        continue
    k = tflip if "trunk" in fc.data_path else flip
    if k < 0 and fc.array_index == 0:
        for kp in fc.keyframe_points:
            kp.co.y = -kp.co.y
            kp.handle_left.y = -kp.handle_left.y; kp.handle_right.y = -kp.handle_right.y
        fc.update()
scene.frame_set(1)

def skin(obj, nu, zs, pin=None):
    groups = {n: obj.vertex_groups.new(name=n) for n in (["upper", "lower"] + (["trunk"] if part == "leg" else []) + (["twist"] if TWIST else []))}
    pins = obj.vertex_groups.new(name="pin") if pin else None
    for j, z in enumerate(zs):
        w = weight(z)
        t = smooth((HIP + 0.05 - z) / 0.10) if part == "leg" else 0
        ids = list(range(j * nu, (j + 1) * nu))
        if part == "leg":
            groups["trunk"].add(ids, t, "REPLACE")
        turn = smooth((z - (JOINT + 0.05)) / (Z1 - JOINT - 0.05)) if TWIST else 0
        groups["upper"].add(ids, (1 - w) * (1 - t), "REPLACE")
        groups["lower"].add(ids, w * (1 - t) * (1 - turn), "REPLACE")
        if TWIST:
            groups["twist"].add(ids, w * turn, "REPLACE")
        if pins and pin(z) > 0:
            pins.add(ids, pin(z), "REPLACE")
    mod = obj.modifiers.new("rig", "ARMATURE")
    mod.object = rig

# --- The limb, and the same limb at the game's surface for measuring
BNU = 96
bzs = np.linspace(BODY0, BODY1, int((BODY1 - BODY0) / 0.004) + 1)
body = tube("body", BNU, bzs, -UNDER)
skin(body, BNU, bzs)
col = body.modifiers.new("col", "COLLISION")
body.collision.thickness_outer = 0.0012 * SCALE
body.collision.thickness_inner = 0.004 * SCALE
body.collision.cloth_friction = 40

# --- The cloth: a tube a little wider than the limb whose threads are SLACK longer than it is
c0, c1 = (Z0 - 0.012, Z1 + 0.010) if part == "sleeve" else (BODY0 + 0.02, Z1 + 0.012)
czs = np.linspace(c0, c1, NV + 1)
cloth = tube("cloth", NU, czs, WIDE - UNDER, True)
# Its threads at rest are longer than it lies on the limb, so that it must fold: by SLACK, more where a cuff gathers it.
# (Blender 4.5.4 takes this from a share per point; a rest shape key of its own had no effect.)
grow = cloth.vertex_groups.new(name="grow")
least, most = SLACK(c0), SLACK(c1)
# No bolt of cloth is even: a little unevenness, another for each part, decides where the folds begin
rng = np.random.default_rng(sum(map(ord, name)))
for j, z in enumerate(czs):
    share = (SLACK(z) - least) / max(1e-6, most - least)
    for i in range(NU):
        grow.add([j * NU + i], min(1.0, max(0.0, share + rng.normal(0, 0.04))), "REPLACE")
def pin(z):
    if part == "sleeve":
        return 1.0 if z < Z0 - 0.004 or z > Z1 + 0.002 else 0.0
    return 1.0 if z < c0 + 0.012 or z > Z1 + 0.004 else 0.0
skin(cloth, NU, czs, pin)
cm = cloth.modifiers.new("cloth", "CLOTH")
s = cm.settings
s.quality = 7
s.vertex_group_shrink = "grow"
s.shrink_min, s.shrink_max = -least, -most
s.mass = 0.3
s.tension_stiffness = s.compression_stiffness = 15
s.shear_stiffness = 5
# A suit of two or three plies is stiff for its weight: it stands in a few soft folds some centimetres wide. With
# 30 here the slack crumples in zigzags as fine as the mesh.
s.bending_stiffness = float(os.environ.get("FOLD_BEND", "150"))
s.tension_damping = s.compression_damping = s.shear_damping = 5
s.bending_damping = 0.5
s.air_damping = 2
s.vertex_group_mass = "pin"
s.pin_stiffness = 1
cc = cm.collision_settings
cc.use_collision = True
cc.distance_min = 0.0012 * SCALE
cc.collision_quality = 2
cc.use_self_collision = True
cc.self_distance_min = 0.0009 * SCALE
cc.self_friction = 8
cc.friction = 40
# Gravity pulls from the crook's side: the arm's crook looks up at the driver, the leg lies in the seat
scene.gravity = (0, -9.81 * SCALE / float(os.environ.get("FOLD_LIGHT", "10")), 0)
cm.point_cache.frame_start, cm.point_cache.frame_end = 1, POSES[-1]

def grid(obj, nu, rows):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    me = ev.to_mesh()
    co = np.empty(len(me.vertices) * 3, dtype=np.float64)
    me.vertices.foreach_get("co", co)
    ev.to_mesh_clear()
    return co.reshape(rows, nu, 3)

W, H = 256, 512
def measure(n):
    """Height of the cloth's outer side over the game's surface, for every place of the picture."""
    b = grid(body, BNU, len(bzs))
    # Normals of the bent limb from its own grid
    du = np.roll(b, -1, axis=1) - np.roll(b, 1, axis=1)
    dv = np.gradient(b, axis=0)
    nor = np.cross(du, dv)
    nor /= np.linalg.norm(nor, axis=2, keepdims=True) + 1e-12
    if np.sum(nor[0, :, :2] * (b[0, :, :2] - b[0, :, :2].mean(axis=0))) < 0:
        nor = -nor
    dg = bpy.context.evaluated_depsgraph_get()
    tree = BVHTree.FromObject(cloth, dg)
    h = np.full((H, W), np.nan, dtype=np.float32)
    for j in range(H):
        z = Z0 + (Z1 - Z0) * (j + 0.5) / H
        fj = (z - BODY0) / (BODY1 - BODY0) * (len(bzs) - 1)   # rows of the body are counted in true metres
        j0 = min(len(bzs) - 2, int(fj)); tj = fj - j0
        for i in range(W):
            fi = (i + 0.5) / W * BNU
            i0 = int(fi) % BNU; i1 = (i0 + 1) % BNU; ti = fi - int(fi)
            p = (b[j0, i0] * (1 - ti) + b[j0, i1] * ti) * (1 - tj) + (b[j0 + 1, i0] * (1 - ti) + b[j0 + 1, i1] * ti) * tj
            d = (nor[j0, i0] * (1 - ti) + nor[j0, i1] * ti) * (1 - tj) + (nor[j0 + 1, i0] * (1 - ti) + nor[j0 + 1, i1] * ti) * tj
            d = Vector(d).normalized(); o = Vector(p) - d * 0.001 * SCALE
            far, start = None, 0.0
            # The outermost layer within 40 mm: folded cloth has several, and it stands far off the crook of a joint
            for _ in range(6):
                hit = tree.ray_cast(o + d * start, d, 0.041 * SCALE - start)
                if hit[0] is None:
                    break
                far = start + hit[3]; start = far + 0.0004 * SCALE
            if far is not None:
                h[j, i] = far / SCALE - 0.001 - UNDER
    np.save(os.path.join(out, f"{name}_{n}.npy"), h)
    print("measured", name, n, "frame", scene.frame_current, "mean mm", float(np.nanmean(h)) * 1000, "max", float(np.nanmax(h)) * 1000, "holes", int(np.isnan(h).sum()), flush=True)

for frame in range(1, POSES[-1] + 1):
    scene.frame_set(frame)
    if frame in POSES:
        n = POSES.index(frame)
        measure(n)
print("done", flush=True)
