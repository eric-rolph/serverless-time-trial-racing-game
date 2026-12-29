# AR-01 rear endplates

## Paint clearance on 29 December 2026

On `ea78dee` the 9.2 mm fasteners at 577 mm above the car origin cut
through the 2 on Rossavel's left plate and the 6 on Amahoshi's right.
The rearmost fastener interrupted the Y in SAFETY on one side and its
symbol on the other. The check against the shaped hardware flagged 30
of 48 print areas with a 4 mm margin. These are 14 number areas and all
16 safety areas. An area includes the spaces between strokes.

The partner now occupies the band above the bolts. The 115 mm number
and the safety mark sit together below them, clear of the diagonal
carbon boundary. The three cars with a cutaway upper edge can use the
full number height there. All 48 areas clear the fasteners. The
[rear assembly test](../worker/test/car-rear.test.js) also casts 27 rays
per area against the shaped wall to check the side projection.

Run `node tools/vehicle-visual-check.mjs <output-folder> --all` from the
repository root. For a close inspection add a view to that tool using
eye `[1.68, .651, -1.80]`, target `[.570, .57, -1.75]` and 19.7° vertical
field of view. Negate both x coordinates for the right. Check both
wing positions and compare with the side view at 6 m.

Local GP practice used muted Chrome, High, 1600 × 900, midday and
post-processing off on an RTX 5090. Separate scene loads differed by
two draw calls. Holding each pose and swapping only the old and new
side textures gave identical draw and triangle counts in eight team
views and eleven moving Rossavel views through a wing cycle. The colour
map was 2048 × 1024 in both passes. This checks the ordinary texture.
The deferred fine map, damaged panels, night, human legibility and
target hardware still need review. The smallest strokes remain soft
in the close view.
