"""Apex circuit: draw a circuit as a curve in Blender 4.5 and write it down for trackgen/circuit_import.py.

Install: Edit > Preferences > Add-ons > Install from Disk, this file. Or run it once from the Scripting tab.
It adds the tab "Apex" to the sidebar of the 3D view (key N). The guide is docs/CIRCUIT-IMPORT.md.

What counts: one closed curve (Bezier or Poly), one Blender unit is one metre, +Z is up.
  point position   the middle of the road and its height
  point radius     width of the road = the circuit's road width times the radius (Alt+S in edit mode)
  point tilt       banking: + lowers the right edge, - the left one (Ctrl+T); 0 lets the game choose
  point order      the direction of the lap (Segments > Switch Direction turns it round)
  empties          markers made by the buttons: one for the start, one for each corner with wishes of its own
"""
bl_info = {"name": "Apex circuit", "author": "Apex", "version": (1, 0, 0), "blender": (4, 5, 0), "location": "3D View > Sidebar > Apex",
           "description": "Draw a circuit and write it down for the game", "category": "Import-Export"}

import json
import math

import bpy
from bpy.props import EnumProperty, FloatProperty, PointerProperty, StringProperty
from bpy_extras.io_utils import ExportHelper
from mathutils import Vector
from mathutils.geometry import interpolate_bezier

FORMAT = "apex-circuit/1"
STEP = 2.0          # metres between two written points, about


def choices(*rows):
    return [(key, label, text) for key, label, text in rows]


class ApexCircuit(bpy.types.PropertyGroup):
    title: StringProperty(name="Name", default="My circuit", maxlen=26)
    width: FloatProperty(name="Road width", default=12.5, min=10, max=15, unit="LENGTH", description="Width where the radius of a point is 1",
                         update=lambda self, context: show_width(self.id_data))
    landscape: EnumProperty(name="Landscape", items=choices(("alpine", "Alpine", "Mountain meadows"), ("eifel", "Forest", "Low hills with forest"), ("moab", "Desert", "Red rock")))
    character: EnumProperty(name="Character", default="flowing", description="How the surface is laid and how the land rolls", items=choices(
        ("flowing", "Flowing", "Fast and smooth"), ("technical", "Technical", "Patched asphalt"), ("power", "Power", "Classic, long straights"),
        ("stadium", "Stadium", "Concrete slabs, flat land"), ("mountain", "Mountain", "Frost and hills")))
    pits: EnumProperty(name="Pits", items=choices(("right", "Right", "Right of the start straight"), ("left", "Left", "Left of the start straight")))


class ApexMarker(bpy.types.PropertyGroup):
    kind: EnumProperty(name="Marker", items=choices(("none", "None", ""), ("start", "Start", "The start line"), ("corner", "Corner", "The corner beside it")))
    title: StringProperty(name="Name", maxlen=32)
    kerb: EnumProperty(name="Kerb", items=choices(
        ("auto", "Automatic", ""), ("none", "None", "Corners wider than 45 m"), ("flat", "Flat", "Corners wider than 45 m"), ("rumble", "Rumble", "Corners wider than 45 m"),
        ("ramped", "Ramped", "Corners tighter than 45 m"), ("sausage", "Sausage", "Corners tighter than 45 m")))
    runoff: EnumProperty(name="Run-off", items=choices(("auto", "Automatic", "Gravel at the four tightest corners"), ("gravel", "Gravel", ""), ("grass", "Grass", "")))


# ---------------------------------------------------------------- reading the scene
def circuit_of(context):
    """The selected curve, or the only closed curve of the scene."""
    ob = context.object
    if ob and ob.type == "CURVE" and ob.data.splines and ob.data.splines[0].use_cyclic_u:
        return ob
    found = [o for o in context.scene.objects if o.type == "CURVE" and any(s.use_cyclic_u for s in o.data.splines)]
    if len(found) == 1:
        return found[0]
    raise ValueError("Select the curve of the circuit first." if found else "There is no closed curve. Make one with New circuit, or close yours with Alt+C.")


def points_of(ob):
    """[x, y, height, width, banking in degrees] about every STEP metres, in the order of the lap."""
    if len(ob.data.splines) != 1:
        raise ValueError("The circuit has to be one single curve.")
    spline, to, rows = ob.data.splines[0], ob.matrix_world, []
    if spline.type == "NURBS":
        raise ValueError("Set the curve to Bezier: edit mode, Curve > Set Spline Type > Bezier.")
    bezier = spline.type == "BEZIER"; points = spline.bezier_points if bezier else spline.points
    for i, a in enumerate(points):
        b = points[(i + 1) % len(points)]; p, q = to @ a.co.to_3d(), to @ b.co.to_3d()
        if bezier:
            p1, q1 = to @ a.handle_right, to @ b.handle_left; count = min(1000, max(2, round(((p1 - p).length + (q1 - p1).length + (q - q1).length) / STEP)))
            line = interpolate_bezier(p, p1, q1, q, count + 1)[:-1]
        else:
            count = min(1000, max(1, round((q - p).length / STEP))); line = [p.lerp(q, k / count) for k in range(count)]
        for k, x in enumerate(line):
            t = k / count; radius, tilt = (a.radius + (b.radius - a.radius) * t, a.tilt + (b.tilt - a.tilt) * t)
            rows.append([round(v, 3) + 0. for v in (x.x, x.y, x.z, radius * ob.apex_circuit.width, math.degrees(tilt))])
    return rows


def circuit_data(context):
    context.view_layer.update(); ob = circuit_of(context); set_ = ob.apex_circuit; start, corners = None, []
    for o in sorted(context.scene.objects, key=lambda o: o.name):
        m = o.apex_marker; at = [round(v, 2) + 0. for v in o.matrix_world.translation[:2]]
        if m.kind == "start":
            start = at
        elif m.kind == "corner":
            corners.append({"at": at, "name": m.title, "kerb": m.kerb, "runoff": m.runoff})
    return {"format": FORMAT, "name": set_.title.strip(), "landscape": set_.landscape, "character": set_.character, "pits": set_.pits, "start": start, "corners": corners, "points": points_of(ob)}


def write(context, path):
    data = circuit_data(context); rows = data.pop("points")
    text = json.dumps(data, indent=1, ensure_ascii=False)[:-2] + ',\n "points": [\n' + ",\n".join("  " + json.dumps(r) for r in rows) + "\n ]\n}\n"
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return len(rows)


# ---------------------------------------------------------------- making one
def show_width(ob):
    """A flat profile, so that the curve looks like the road: its width, its banking."""
    profile = ob.data.bevel_object
    if profile:
        for p, x in zip(profile.data.splines[0].points, (-.5, .5)):
            p.co = (x * ob.apex_circuit.width, 0, 0, 1)


def new_circuit(context, points, title="My circuit", width=12.5):
    """points: [(x, y, z, left handle or None, right handle or None, width factor, banking in degrees)]."""
    flat = bpy.data.curves.new("Road profile", "CURVE"); flat.splines.new("POLY").points.add(1); profile = bpy.data.objects.new("Road profile", flat)
    context.scene.collection.objects.link(profile); profile.hide_render = True
    curve = bpy.data.curves.new(title, "CURVE"); curve.dimensions = "3D"; curve.twist_mode = "Z_UP"; curve.resolution_u = 24; curve.bevel_mode = "OBJECT"; curve.bevel_object = profile
    spline = curve.splines.new("BEZIER"); spline.bezier_points.add(len(points) - 1); spline.use_cyclic_u = True
    for p, (x, y, z, left, right, factor, banking) in zip(spline.bezier_points, points):
        p.co = (x, y, z); p.radius = factor; p.tilt = math.radians(banking)
        if left is None:
            p.handle_left_type = p.handle_right_type = "AUTO"
        else:
            p.handle_left_type = p.handle_right_type = "ALIGNED"; p.handle_left, p.handle_right = left, right
    ob = bpy.data.objects.new(title, curve); context.scene.collection.objects.link(ob); ob.apex_circuit.title = title[:26]; ob.apex_circuit.width = width; show_width(ob)
    profile.hide_set(True); context.view_layer.objects.active = ob; ob.select_set(True)
    return ob


def rounded(corners):
    """Points of new_circuit() for a polygon [(x, y, z, radius, width factor, banking)] with round corners."""
    out = []; n = len(corners)
    for i, (x, y, z, r, factor, banking) in enumerate(corners):
        p, a, b = Vector((x, y)), Vector(corners[i - 1][:2]), Vector(corners[(i + 1) % n][:2]); u, v = (a - p).normalized(), (b - p).normalized()
        turn = math.pi - u.angle(v); cut = r * math.tan(turn / 2); arm = 4 / 3 * math.tan(turn / 4) * r
        for way, entry in ((u, True), (v, False)):
            q = p + way * cut; inner, outer = q - way * arm, q + way * arm * 1.0
            left, right = (outer, inner) if entry else (inner, outer)
            out.append((q.x, q.y, z, (*left, z), (*right, z), factor, banking))
    return out


def add_marker(context, kind, at, title="", kerb="auto", runoff="auto"):
    ob = bpy.data.objects.new("Start" if kind == "start" else title or "Corner", None); ob.empty_display_type = "SINGLE_ARROW" if kind == "start" else "SPHERE"
    ob.empty_display_size = 25 if kind == "start" else 8; ob.location = (*at[:2], at[2] if len(at) > 2 else 0); context.scene.collection.objects.link(ob)
    m = ob.apex_marker; m.kind, m.title, m.kerb, m.runoff = kind, title, kerb, runoff
    return ob


STARTER = [(0, 420, 0, 60, 1, 0), (330, 480, 6, 70, 1, 0), (560, 300, 12, 60, 1, 0), (380, 60, 8, 60, 1, 0), (620, -160, 4, 45, 1, 0), (420, -520, 2, 70, 1, 0), (0, -560, 0, 60, 1, 0)]


class APEX_OT_new(bpy.types.Operator):
    """A first circuit to push and pull into shape"""
    bl_idname = "apex.new_circuit"; bl_label = "New circuit"; bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        context.scene.unit_settings.system = "METRIC"; new_circuit(context, rounded(STARTER))
        add_marker(context, "start", (0, 0, 0))
        for area in context.screen.areas if context.screen else ():
            if area.type == "VIEW_3D":
                area.spaces.active.clip_end = max(area.spaces.active.clip_end, 10000)
        return {"FINISHED"}


class APEX_OT_marker(bpy.types.Operator):
    """Put a marker at the 3D cursor. It goes to the nearest place of the road"""
    bl_idname = "apex.add_marker"; bl_label = "Add marker"; bl_options = {"REGISTER", "UNDO"}
    kind: EnumProperty(items=choices(("start", "Start", ""), ("corner", "Corner", "")))

    def execute(self, context):
        if self.kind == "start":
            for o in [o for o in context.scene.objects if o.apex_marker.kind == "start"]:
                bpy.data.objects.remove(o)
        ob = add_marker(context, self.kind, context.scene.cursor.location); context.view_layer.objects.active = ob
        return {"FINISHED"}


class APEX_OT_export(bpy.types.Operator, ExportHelper):
    """Write the circuit down as JSON for trackgen/circuit_import.py"""
    bl_idname = "apex.export_circuit"; bl_label = "Export circuit"; filename_ext = ".json"
    filter_glob: StringProperty(default="*.json", options={"HIDDEN"})

    def execute(self, context):
        try:
            count = write(context, self.filepath)
        except (ValueError, OSError) as e:
            self.report({"ERROR"}, str(e)); return {"CANCELLED"}
        self.report({"INFO"}, f"Written with {count} points. Now run trackgen/circuit_import.py on it.")
        return {"FINISHED"}


class APEX_PT_panel(bpy.types.Panel):
    bl_idname = "APEX_PT_panel"; bl_label = "Apex circuit"; bl_space_type = "VIEW_3D"; bl_region_type = "UI"; bl_category = "Apex"

    def draw(self, context):
        box = self.layout.column(); ob = context.object
        box.operator("apex.new_circuit")
        row = box.row(align=True); row.operator("apex.add_marker", text="Start here").kind = "start"; row.operator("apex.add_marker", text="Corner here").kind = "corner"
        if ob and ob.apex_marker.kind == "corner":
            for key in ("title", "kerb", "runoff"):
                box.prop(ob.apex_marker, key)
        try:
            road = circuit_of(context)
        except ValueError as e:
            box.label(text=str(e)); return
        box.separator()
        for key in ("title", "width", "landscape", "character", "pits"):
            box.prop(road.apex_circuit, key)
        box.label(text=f"Lap: {road.data.splines[0].calc_length():,.0f} m (2,000 to 6,000)")
        box.operator("apex.export_circuit")


CLASSES = (ApexCircuit, ApexMarker, APEX_OT_new, APEX_OT_marker, APEX_OT_export, APEX_PT_panel)


def register():
    for c in CLASSES:
        bpy.utils.register_class(c)
    bpy.types.Object.apex_circuit = PointerProperty(type=ApexCircuit); bpy.types.Object.apex_marker = PointerProperty(type=ApexMarker)


def unregister():
    del bpy.types.Object.apex_circuit, bpy.types.Object.apex_marker
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)


if __name__ == "__main__":
    register()
