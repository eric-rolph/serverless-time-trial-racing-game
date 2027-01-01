# Drive a circuit you drew

Draw a closed curve in Blender, build it into a circuit file, open that file in the game. The first lap takes about 15 minutes of work.

![The example Larkfold: the curve with its points and markers, and the first corner in the game](assets/circuit-import.jpg)

You need [Blender 4.5](https://www.blender.org/download/lts/4-5/), Python 3.11 or newer, Node.js 20 or newer and a copy of this repository. Run once: `pip install -r trackgen/requirements.txt`.

## The steps

1. **Install the add-on.** Blender: Edit > Preferences > Add-ons > arrow at the top right > Install from Disk, then `tools/blender/apex_circuit.py`. Press `N` over the 3D view and open the tab **Apex**.
2. **Make a curve.** Press **New circuit**. Press `7` on the number pad to look from above and `Home` to see all of it. One Blender unit is one metre.
3. **Draw.** Press `Tab` to edit. Select the points and use:

   | You want | Do |
   |---|---|
   | Move a point, or raise it | `G`, or `G` then `Z` |
   | Add a point | Select two neighbours, right click, Subdivide |
   | A straight | Select the points of it, then `S` `X` `0` (along Y) or `S` `Y` `0` (along X) |
   | A smooth corner | `V` > Automatic |
   | A wider or narrower road | `Alt+S` (a radius of 1 is the **Road width** of the panel) |
   | Banking | `Ctrl+T`. Positive lowers the right edge, negative the left. 0 lets the game choose |
   | The other direction | Segments > Switch Direction |

4. **Put down markers.** Move the 3D cursor with `Shift` + right click, then press **Start here** or **Corner here**. A corner marker belongs to the nearest corner. It can hold a name, a kerb and gravel or grass as run-off.
5. **Choose** name, landscape, character and the side of the pits in the panel. Press **Export circuit**.
6. **Build it.** This takes about 15 seconds:

   ```sh
   python trackgen/circuit_import.py my-circuit.json
   ```

   If something cannot work, it says what and where, in metres from the start line: `The corner at 1,240 m is tighter than 17 m: its radius is 12 m. Open it, or make the road narrower there.` Change the curve, export and build again.
7. **Drive.** In the game: Practice > More circuits > **Open a file**, or drop `my-circuit.bin` on that page. Time trial, practice and races against AI drivers work as on any other circuit.

The file is not uploaded. The circuit and your best laps stay in this browser, and nothing driven there is ranked. To share a circuit, send the `.bin` file.

## What a circuit needs

| | |
|---|---|
| Lap | 2,000 to 6,000 m, and 55 to 135 s for a steady lap |
| Road | 10 to 15 m wide. The start straight becomes 15 m |
| Corners | Radius of 17 m or more. The inside shoulder needs the room |
| Start | 135 m of level, straight road on both sides of the line. 49 m free on the pit side, 45 m on the other |
| Two parts of the road | 45 m apart, measured between the middles. No crossings |
| Hills | 13 % at most. Crests that are too sharp for the speed are rounded, and you are told where |
| Banking | 7 degrees at most |
| Straights | Two of 190 m or more, for overtaking |
| Size | No point farther than 900 m from the middle of the lap |

Kerbs follow the curve. Corners tighter than 45 m get a raised kerb (ramped or sausage), wider ones a painted one (flat, rumble or none). Without a wish, gravel lies at the four tightest corners. Barriers, stands, trees and the land between the roads are placed by the game.

## The example

[`trackgen/examples/larkfold.json`](../trackgen/examples/larkfold.json) is finished: start at step 6 to try the whole path. [`tools/blender/example_circuit.py`](../tools/blender/example_circuit.py) builds the same circuit in Blender and can save it as a `.blend` file to play with:

```sh
blender --background --factory-startup --python tools/blender/example_circuit.py -- larkfold.json larkfold.blend
```

## The drawing as JSON

Any program can write it. Lengths in metres, `z` is up, points in driving order, the curve closes by itself.

```json
{
 "format": "apex-circuit/1",
 "name": "Larkfold",
 "landscape": "alpine | eifel | moab",
 "character": "flowing | technical | power | stadium | mountain",
 "pits": "right | left",
 "start": [0, 0],
 "corners": [{"at": [585, 430], "name": "High Fold", "kerb": "auto | none | flat | rumble | ramped | sausage", "runoff": "auto | gravel | grass"}],
 "points": [[x, y, height, width, banking in degrees], ...]
}
```

Write a point every 2 to 5 m. `name` and `points` are required, the rest has defaults. Without `start` the lap begins at the first point.

## For developers

`trackgen/circuit_import.py` replaces only the search for a plan. Land, barriers, mesh, surfaces and gates are those of the three-day circuits (`circuit_build.py`, `surface_map.py`, `check_apron.py`, `tools/venue-check.mjs`, `tools/track_gate.mjs`). Rules that only ask for variety do not apply. The result is a [TRK1 v3 file](CONTRACTS.md#8-track-data-trk1-little-endian) with two more fields in its `TRX1` chunk: `pits` and `gravel`.

In the browser `own-circuit-file.js` checks every count, index and number before anything else reads the file. `own-circuit-trial.js` then builds the world and steps the physics in a worker that is stopped after 30 seconds. `own-circuits.js` keeps the file in IndexedDB. The page opens it with `?own=<track hash>` on the path of the past circuits. Tests: `trackgen/test_import.py`, `worker/test/own-circuits.test.js`.
