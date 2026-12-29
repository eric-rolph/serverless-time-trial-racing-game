# AR-01 engine cover lettering

## Reproduction

Run `node tools/vehicle-visual-check.mjs <output-folder> --fin-only` in
the shared GPU queue. The tool checks the rear wing first. Then it reads
the finished side pictures on both flanks of each car. It tests the six
stock partner marks, those six marks on Star dust, Test car and Honeycomb
with Polar colours, and the eight side numbers on all three custom
designs. Cars 4 and 31 have no partner mark on this panel.

A ring 4–6 mm inside the proposed field must stay within eight luma
levels. The four-millimetre inset excludes outside edge antialiasing.
To reject a blank panel, more than 6% of the interior must differ from
the ring by over 52 levels. These are texture checks. Inspect the views
as well, especially wet paint and the transition over the trailing edge.

Run `npx vitest run test/car-rear.test.js` from `worker` in the queue
with local dependencies. The test casts 660 rays through the tilted
partner fields on the actual shaped engine covers. Each ray must find
the correct face at full side paint weight and leave at least 40 mm to
the number field.

## What changed on 29 December 2026

The dots on Amahoshi 63 broke up the GRIPSTONE symbol and first few
letters. Give the mark a field in the team's original accent colour.
Norvane 11 keeps its petrol panel. The larger panel on Tidemere 14
would cross the edge of the fin. Constrain the aft end of the baseline,
moving the mark forward by 29 mm on 14 and 5 mm on 63. The engine cover
mesh, type sizes, graphics and number positions stay the same.

On a custom design, fine marks can cross a letter or a digit between
the ten samples used to choose its ink. On 14 in Polar Honeycomb this
made part of the 4 disappear. Keep the sampled median background behind
the side number and partner, and choose ink against that colour. This
uses the existing paint and finish pictures. It adds no texture reads
in the shader, no extra draws and no new textures.

On `d19009f`, 38 of 48 partner rims showed pattern intrusion in High.
With only the partner fix, all 48 passed and 16 of 48 custom number
rims still showed interference. The panel fit test found ten misses
or side normals below 0.68. After the correction, all 660 rays passed.
All 96 picture checks passed on both High and Low. The least ink coverage
was 9.51% on High and 9.74% on Low.

Muted local Chrome on an RTX 5090 at 1600 × 900, grid of eight,
seed 214. On GP dry High, 63 was the player. On Club wet Low, it was
a rival. We held each moving pose and swapped paint pictures with no
simulation tick between views. Some custom cases substitute paint on a
rival's existing mesh. All 28 pairs kept the same simulation hash,
draw calls, triangles and warmed texture count. Negative controls
Norvane 11 and Rossavel 27 had zero pixels changing by over four levels
in any RGB channel. For close inspection use the car-relative eye
`[±1.76, .72, -.93]`, target `[0, .588, -.878]` and vertical field of view
20°. Check the wide view at `[±4.7, 1.3, -.1]`, `[0, .27, .05]`, 32°.

## Remaining checks

Independent simulated review found the white TORQWELL letters on cyan
still hard to read in the wide Polar Honeycomb view. Cells also touch
the first T in TIDEMERE on the sidepod. Check ink choice under real
lighting and sidepod clearance separately. Amahoshi's GRIPSTONE mark
is readable in the wide dry view. Its edges still look soft and stepped
under magnification, especially with the Low atlas. The colour test
cannot establish human readability in motion, at night or on a damaged
car. Retest those conditions and frame pacing on the target hardware.
