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
map was 2048 × 1024 in both passes. A separate Rossavel check advanced
the render clock in 45 ms steps until the active side texture measured
3072 pixels across. This sharpened the number and safety mark, though
small strokes still look soft at close range. Damaged panels, night,
human legibility and target hardware still need review.

## Mainplane joint on 29 December 2026

The black triangle near the front edge of each plate was present
before the paint change. The fixed carbon section reached 570 mm
from the centreline. On all eight shaped cars its leading point
protruded through the paint by 0.318–0.447 mm. The rear assembly
test now checks the contact from both directions, so widening a
gap inside the wing would also fail.

The importer limits the fixed mainplane to 569.3 mm on either
side before computing its texture coordinates. This leaves the
lamp rails, moving flaps, original asset and physics alone. Across
22 distinct section points per side and all eight cars, the
minimum cover was 0.253 mm and the minimum engagement beyond
the inner skin was 0.213 mm. The triangle disappeared in the same
close views of Rossavel's left plate and Amahoshi's right. These
measurements are for the intact car. Check the joint after changes to the
[wing loft](../tools/blender/ar01_hero.py) or team bends.
