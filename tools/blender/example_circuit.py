"""Builds the example circuit of docs/CIRCUIT-IMPORT.md in Blender, with the functions of the add-on beside this file.

    blender --background --factory-startup --python tools/blender/example_circuit.py -- trackgen/examples/larkfold.json [larkfold.blend]
"""
import pathlib
import sys

import bpy

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import apex_circuit as apex

# The corners of a polygon, in the order of the lap: x, y, height, radius of the bend, width factor, banking (0 = automatic)
CORNERS = [
    (0, 430, 3, 42, 1.10, 0), (215, 385, 7, 75, 1.0, 0), (340, 525, 14, 62, 1.0, 0), (585, 430, 18, 55, 1.0, 4), (530, 190, 11, 85, 1.0, 0),
    (720, 50, 13, 65, 1.0, 0), (650, -260, 6, 30, 1.08, 0), (415, -95, 9, 70, 1.0, 0), (265, -290, 5, 60, 1.0, 0), (330, -530, 2, 62, 1.0, 4), (0, -610, 0, 50, 1.0, 0),
]


def main():
    out = sys.argv[sys.argv.index("--") + 1:]
    bpy.ops.wm.read_factory_settings(use_empty=True); apex.register()
    road = apex.new_circuit(bpy.context, apex.rounded(CORNERS), "Larkfold", width=12.5); road.apex_circuit.landscape = "eifel"; road.apex_circuit.pits = "right"
    apex.add_marker(bpy.context, "start", (0, 0, 0))
    apex.add_marker(bpy.context, "corner", (0, 430, 3), "Millstone", runoff="gravel")
    apex.add_marker(bpy.context, "corner", (585, 430, 18), "High Fold", kerb="rumble", runoff="gravel")
    apex.add_marker(bpy.context, "corner", (650, -260, 6), "Sheepwash", kerb="sausage")
    apex.add_marker(bpy.context, "corner", (330, -530, 2), "Lark Bend", runoff="grass")
    print("points:", apex.write(bpy.context, out[0]))
    if len(out) > 1:
        bpy.ops.wm.save_as_mainfile(filepath=str(pathlib.Path(out[1]).resolve()))


main()
