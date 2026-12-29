# Rain on sloping roads

## Reproduce the two checks

Use local practice with `?layout=club&surface=wet`. Leave lighting at
Rain. The debug hook `setLighting("midday")` overrides rain even when
the kernel still reports wet grip. In an eight-car start from P8, the
ordinary wet sky, road sheen and streaks were visible with post-processing
off, including before launch. Turning it on added visor droplets. Check
dry practice separately. A lighting override cannot test dry grip.

Run [rain-ground.test.js](../worker/test/rain-ground.test.js) in the
Worker suite. It checks 21,990 road samples on Club, GP and week 902651.
Every fifth station supplies a starting position. The next six stations
each contribute five lateral positions, out to 85% of the half-width.
The reference is the crown of the rendered road at each station.

## Local evidence on 29 December 2026

On `33215ca` every splash used the player's wheel height. On Club,
park at stations 190 and 485 facing the tangent, with the bumper
camera, Low, 1600 × 900 and post-processing off. Measure along the
centreline five stations ahead. The uphill layer was 245 mm below
the road and the downhill layer 530 mm above it. The corrected heights
were 13 and 20 mm above the road respectively.

Chrome on an RTX 5090, D3D11. For each frozen pose, render with and
without the splash mesh at six times from 3.2 s at 1/60 s intervals.
Count pixels changing by more than two levels in any RGB channel.
Uphill changed from 44–63 to 282–869 pixels per frame. The difference
is subtle. All 36 paired renders attributed one draw, 480 triangles
and no extra textures to splashes. Separate full scenes varied by up
to two draws.

The shader interpolates a 22 × 22 grid of terrain heights at 1.25 m
spacing. This kept all 21,990 sampled heights within 37 mm above the
crown, including the existing 18 mm lift. The grid uses 1,936 bytes of
vertex uniform data. Moving one cell along an axis takes 22 new terrain
reads. In 123 wet GP updates, 79 needed none and two needed 484. The
local effects module grew by 2,051 bytes with no additional request.

These checks cover the main road. A wider TV probe across the scene
still found 19 of 361 locations over 50 mm above terrain, peaking at
51.5 mm. Check verges, abrupt drops, raised kerbs and mobile shader
support separately. Target hardware timing remains open.
