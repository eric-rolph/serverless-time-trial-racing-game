"""Model and bake the first AR-01 aero kit in Blender 5.3.

ar01_hero.py builds the car that the game shows today, its rear wing included. Running
this file puts the older wing back into ar01-mesh.js until ar01_hero.py runs again.

Run in a fresh process: uv run --python 3.13 --with bpy==5.3.1 tools/blender/ar01.py
The default exports the saved .blend. Pass --rebuild to replace the source
assembly with the procedural model or --export-only to require an existing file.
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
SOURCE = HERE / "AR-01.blend"
OUT = HERE.parents[1] / "worker/public/js/ar01-mesh.js"


def blender(p):
    x, y, z = p  # chassis coordinates in metres, +Z toward the nose
    return Vector((x, -z, y))


def color(hexcode):
    return tuple(((float(int(hexcode[i:i+2], 16)) / 255 + .055) / 1.055) ** 2.4
                 for i in (0, 2, 4)) + (1,)


def material(name, hexcode, metallic=.25, roughness=.3):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = color(hexcode)
    mat.metallic = metallic
    mat.roughness = roughness
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = mat.diffuse_color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    if name in ("rain", "brake"):
        shader.inputs["Emission Color"].default_value = mat.diffuse_color
        shader.inputs["Emission Strength"].default_value = 1.5


def mesh(name, mat, verts, faces, *, bevel=0, out=None):
    data = bpy.data.meshes.new(name)
    data.from_pydata([blender(p) for p in verts], [], faces)
    data.update()
    if out is None:
        bm = bmesh.new()
        bm.from_mesh(data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.to_mesh(data)
        bm.free()
    elif data.polygons[0].normal.dot(blender(out)) < 0:
        data.flip_normals()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(bpy.data.materials[mat])
    if bevel:
        mod = obj.modifiers.new(name="Mould radius", type="BEVEL")
        mod.width, mod.segments = bevel, 2
        mod.harden_normals = True
        obj.modifiers.new(name="Panel normals", type="WEIGHTED_NORMAL")
    return obj


def loft(name, mat, sections, bevel=0):
    n = len(sections[0])
    v = [pt for section in sections for pt in section]
    faces = [list(range(n)), list(range(len(v)-n, len(v)))]
    for offset in range(0, len(v) - n, n):
        for i in range(n):
            a, b = offset+i, offset+(i+1) % n
            faces.append((a, b, b+n, a+n))
    mesh(name, mat, v, faces, bevel=bevel)


def plate(name, mat, x, width, zy, bevel=.003):
    loft(name, mat, [[(x + d, y, z) for z, y in zy]
                     for d in (-width/2, width/2)], bevel)


def graphic(name, mat, xy, surface, normal):
    mesh(name, mat, [surface(x,y) for x,y in xy], [list(range(len(xy)))], out=normal)


def sculpture():
    material("carbon", "181c23", .25, .35)
    material("scarlet", "ed3b31", .44, .21)
    material("ceramic", "f8f8f6", .1, .23)
    material("titanium", "acb7be", .8, .24)
    material("brake", "ff1c15")
    material("rain", "ff191c")

    # Gull-shaped mainplane and a thinner beam wing. Curved profiles close into
    # the endplates, with a crown to clear the engine cover at the centreline.
    for name, z0, y0, chord, span, lift, arch in (
        ("Mainplane", -1.704, .56, .404, .734, .128, .042),
        ("Beam", -1.80, .32, .316, .734, .116, .016)
    ):
        profile = [(0,0),(.025,.013),(.1,.019),(.25,.023),(.46,.022),
                   (.74,.014),(1,.003),(1,-.004),(.74,-.015),(.46,-.023),
                   (.25,-.022),(.1,-.016),(.025,-.01)]
        parts = []
        for i in range(-8, 9):
            t = i / 8
            parts.append([(t*span, y0 + lift*f*f + arch*(1-t*t) + h,
                           z0 - chord*f - .019*t*t*(1-f)) for f,h in profile])
        loft(name, "carbon", parts)

    # The rear face is planar across its centre; graphics follow this face,
    # avoiding intersecting or floating sponsor planes in the chase camera.
    plate("High incidence flap", "scarlet", 0, 1.469,
          [(-2.042,.713),(-2.027,.718),(-2.024,.736),(-2.049,.807),
           (-2.093,.874),(-2.134,.923),(-2.15,.923),(-2.058,.727)], .002)
    def rear(x,y):
        return (-x, y, -2.15 + (.923-y) * .092 / .196 - .0015)
    rear_n = (0,-.47,-1)
    # A custom, open-counter wordmark, drawn as geometry in the ink layer.
    letters = [
        [(0,0),(.32,1),(.67,1),(1,0),(.72,0),(.5,.74),(.39,.36),
         (.57,.36),(.62,.18),(.33,.18),(.27,0)],
        [(0,0),(0,1),(.85,1),(1,.84),(1,.49),(.85,.32),(.36,.32),
         (.36,.53),(.68,.53),(.73,.59),(.73,.73),(.68,.78),(.27,.78),(.27,0)],
        [(0,0),(0,1),(1,1),(1,.78),(.28,.78),(.28,.61),(.88,.61),
         (.88,.4),(.28,.4),(.28,.22),(1,.22),(1,0)],
        [(0,0),(.32,.51),(.01,1),(.34,1),(.51,.72),(.68,1),(1,1),
         (.69,.51),(1,0),(.68,0),(.5,.30),(.31,0)],
    ]
    for i, glyph in enumerate(letters):
        xy = [(-.428 + .212*i + .184*x + .026*y, .757 + .135*y) for x,y in glyph]
        graphic("APEX / " + "APEX"[i], "ceramic", xy, rear, rear_n)

    for sign in (-1,1):
        s = sign
        for x,w in ((.526,.027),(.573,.105)):
            graphic("Shoulder", "ceramic",
                    [(s*x,.732),(s*(x+w),.732),(s*(x+w+.042),.914),(s*(x+.042),.914)],
                    rear, rear_n)
        plate("Swan neck", "carbon", s*.108,.026,
              [(-1.771,.163),(-1.83,.453),(-1.79,.581),(-1.942,.64),
               (-1.981,.653),(-1.926,.69),(-1.718,.655),(-1.681,.618),
               (-1.72,.438),(-1.688,.156)], .004)
        plate("End fence", "scarlet", s*.738,.028,
              [(-1.677,.589),(-1.711,.764),(-1.81,.862),(-2.131,.94),
               (-2.182,.921),(-2.185,.341),(-2.127,.267),(-1.972,.26),
               (-1.792,.329),(-1.718,.446)], .006)
        plate("Carbon heel", "carbon", s*.738,.034,
              [(-1.689,.5),(-1.97,.473),(-2.184,.396),(-2.184,.326),
               (-2.13,.255),(-1.965,.245),(-1.798,.309),(-1.718,.426)], .004)
        plate("Lamp rail", "carbon", s*.738,.045,
              [(-2.164,.916),(-2.193,.908),(-2.193,.348),(-2.164,.356)], .005)
        for i in range(3):
            z = -1.78 - .044*i
            y = .442 - .041*i
            plate("Louvre", "titanium", s*.756,.008,
                  [(z,y),(z-.245,y-.033),(z-.256,y-.046),(z-.016,y-.021)], .001)
        # Apply the car number to both exterior faces, never mirrored.
        glyphs = [
            [(0,.69),(0,.86),(.16,1),(.84,1),(1,.86),(1,.57),(.83,.43),
             (.31,.29),(.31,.22),(1,.22),(1,0),(0,0),(0,.37),(.15,.49),
             (.7,.63),(.7,.77),(.29,.77),(.29,.69)],
            [(0,1),(1,1),(1,.78),(.48,0),(.15,0),(.71,.76),(0,.76)],
        ]
        for i, glyph in enumerate(glyphs):
            graphic("Race " + "27"[i], "ceramic",
                    [(-.168+i*.164 + x*.144 + y*.028,.512+y*.249) for x,y in glyph],
                    lambda u,v: (s*.754,v,-1.945-s*u), (s,0,0))
        for z,y in [(-1.775,.764),(-2.11,.862),(-2.12,.45)]:
            bolt = [(.011*math.sin(i*math.pi/3),.011*math.cos(i*math.pi/3)) for i in range(6)]
            graphic("Flush fastener", "titanium", bolt,
                    lambda u,v:(s*.753, y+v, z+u), (s,0,0))

        for i in range(10):
            y = .388 + .048*i
            graphic("Brake", "brake", [(-.014,0),(.014,.005),(.014,.041),(-.014,.036)],
                    lambda u,v:(s*(.738+u),y+v,-2.194), (0,0,-1))

    plate("Rain housing", "carbon", 0,.117,
          [(-2.1,.014),(-2.174,.014),(-2.174,.204),(-2.1,.204)], .008)
    for i in range(5):
        for j in range(-1,2):
            graphic("Rain", "rain",
                    [(-.012,-.008),(-.008,-.012),(.008,-.012),(.012,-.008),
                     (.012,.008),(.008,.012),(-.008,.012),(-.012,.008)],
                    lambda u,v: (j*.031+u,.043+i*.033+v,-2.175), (0,0,-1))


def bake():
    """Merge by material. Split hard normals at creases and index the corners.

    Store signed 0.1 mm xyz positions and signed normalized 8-bit normals
    followed by unsigned 16-bit triangle indices per material.
    """
    groups = defaultdict(lambda: ({}, []))
    graph = bpy.context.evaluated_depsgraph_get()
    for ob in bpy.context.scene.objects:
        if ob.type != "MESH" or ob.hide_render:
            continue
        obj = ob.evaluated_get(graph)
        data = obj.to_mesh()
        data.transform(obj.matrix_world)
        data.calc_loop_triangles()
        for tri in data.loop_triangles:
            verts, indices = groups[data.materials[tri.material_index].name]
            for i in tri.loops:
                x, y, z = data.vertices[data.loops[i].vertex_index].co
                a, b, c = data.corner_normals[i].vector
                packed = struct.pack("<hhhbbb", *[round(10000*f) for f in (x,z,-y)],
                                     *[round(127*f) for f in (a,c,-b)])
                indices.append(verts.setdefault(packed, len(verts)))
        obj.to_mesh_clear()
    allowed = {"carbon", "scarlet", "ceramic", "brake", "rain", "titanium"}
    if set(groups) != allowed:
        raise ValueError(f"Expected the original material slots {sorted(allowed)}")
    lines = ["// Generated by tools/blender/ar01.py from AR-01.blend. Do not edit.",
             "export const rearAero = {"]
    for name, (verts, indices) in sorted(groups.items()):
        raw = b"".join(verts) + struct.pack(f"<{len(indices)}H", *indices)
        encoded = base64.b64encode(raw).decode("ascii")
        lines.append(f'  {name}: [{len(verts)}, "{encoded}"],')
        print(name, len(verts), "verts,", len(indices)//3, "tris")
    OUT.write_text("\n".join(lines + ["};", ""]), encoding="ascii")


if __name__ == "__main__":
    if not bpy.app.background:
        raise RuntimeError("Run in a fresh background process")
    if "--export-only" in sys.argv or (SOURCE.exists() and "--rebuild" not in sys.argv):
        bpy.ops.wm.open_mainfile(filepath=str(SOURCE))
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.context.preferences.filepaths.save_version = 0
        sculpture()
        for area in bpy.context.screen.areas:
            if area.type == "VIEW_3D":
                space = area.spaces.active
                space.overlay.show_overlays = False
                space.shading.color_type = "MATERIAL"
                space.region_3d.view_location = (0,1.96,.49)
                space.region_3d.view_distance = 2.28
                space.region_3d.view_rotation = Vector((.45,-1,-.22)).to_track_quat("-Z","Y")
        bpy.ops.wm.save_as_mainfile(filepath=str(SOURCE), compress=True)
    bake()
