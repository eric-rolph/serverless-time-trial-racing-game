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

## Rear wing lettering on 29 December 2026

The title occupied the upper flap, with a second compressed copy along
the lower flap. On `086d5bb`, interpolating the texture coordinate
toward blank paint as the surface turned upward took it back through
the lettering. Use height in the closed wing's local frame throughout
the turn. The title field covers 631–689 mm and the lower flap reaches
613 mm. Both move with the same hinge.

Run `node tools/vehicle-visual-check.mjs <output-folder> --banner-only`
through the GPU queue. The tool samples both faces at 0, 50 and 100%
opening. It switches only the title field between black and white on an
isolated copy of the moving mesh with its real paint shader. It counts
changed pixels in a 640 mm strip at 1 mm per pixel. Both faces must
respond on the upper flap and neither may respond below the slot.

| Held local race | Lower, rear | Lower, front | Upper, either face |
|---|---:|---:|---:|
| Dry GP High, Amahoshi 63 | 3,796 → 0 | 1,272 → 0 | 37,120 unchanged |
| Wet Club Low, Rossavel 27 | 3,798 → 0 | 1,270 → 0 | 37,120 unchanged |

Muted Chrome, RTX 5090, 1600 × 900. The counts held at each opening.
In the eight-car starts we also compared the normal paint at identical
poses by swapping the flap projection. All 38 pairs kept the same draw
calls, triangles, texture counts and simulation state hash. The second
copy was clear on the close rear view, including rival Solmira 4.
Use eye `[0, .79, -3.93]`, target `[0, .63, -1.83]` and 19.7° vertical
field of view. The effect was much smaller in normal chase and TV.
Full opening still foreshortens the title, and Low looks soft up close.
These checks cover intact panels and scripted wing travel. Night,
physical display readability and target frame pacing remain open.
