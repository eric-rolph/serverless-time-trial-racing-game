# Broadcast look

The aim, set on 29 December 2026: the simulation, the generated circuits and everything
around them look as good as a television broadcast, or better. This page extends
D02, D05, D06, D07 and S1, S3 of the [scorecard](../APEX-QUALITY-SCORECARD.md).

## How it is judged

`node tools/broadcast-shots.mjs <folder>` photographs fixed moments of a recorded lap and of
a rival pack. A critic who did not build the change gets shuffled pairs of before and after,
and scores the better one against real footage. A still never settles something that moves.

## Targets

Set by the user on 30 December 2026: photo-realistic on an RTX 5090 at 60 to 120 fps, 30 to 60 fps
on a GTX 1080, with graphics that adapt by themselves, and without giving up quality to get there.

| Picture level | For | Frame rate | What gives way first |
| --- | --- | --- | --- |
| Ultra (new) | RTX 5090 class | 60 to 120 fps at 1440p and 4K | dots per pixel, then reflections and shadows far away |
| High | strong cards | 60 fps at 1080p and 1440p | dots per pixel |
| Medium | GTX 1080 class | 30 to 60 fps at 1080p | resolution between 100 and 70 %, then crowd, grass and spray far away |
| Low | older cards and phones | 30 fps or more | as today |

- **Adapting must not show.** Resolution moves in small steps with a sharp rebuild of the picture.
  Details change far away or behind the camera. A level never changes in the middle of a corner.
- **What makes the picture real stays on every level from Medium up:** correct light and exposure,
  contact shade, wet road, material quality near the camera, spray that hides a car.
- **A steady 30 beats an uneven 45.** Below 60 the picture locks to an even step.
- Physics runs at 400 Hz on every level. Grip, braking points and hit boxes are the same.
- Input feels the same: controls are read as late as possible before a picture.

Each round ends with numbers from this machine for Ultra and High, and a stated gap for the GTX 1080
until one has been measured. A smaller card can be imitated, not replaced, by a limit on this one.

## First wave: what is there gets better

Car, rain, road and ground, trackside, light and lens. Looks only, no new standings.

## Second wave: further than today

1. **Ultra level, now first in line.** A picture built up over several frames (sharper than extra
   dots per pixel, and cheaper), light that bounces from road, walls and cars. Finer and farther shadows, reflections and contact shade in full size,
   trees, grass and people in full detail much farther out, thicker spray with light in it.
2. **Landscapes.** The generator knows alpine, Eifel and desert. Add parkland first (hedgerows,
   broad trees, mown grass, gravel traps), then a coast. Circuits that exist keep their look
   and their standings: only new seeds may choose a new landscape.
3. **Venues with a face.** Each circuit gets a few places one remembers: a stand complex, a
   bridge, a landmark on the axis of a straight, a colour family of boards per corner, woods
   and hills placed as a backdrop. All of it comes from the seed.
4. **Camera places as part of the design.** Score a candidate circuit by what its TV cameras
   see: car size, free sight, background depth, crowd and boards behind the car. Reject
   circuits with empty pictures, as the gate rejects those that cannot be raced.
5. **Car, second pass** on whatever the critics still find.

## Open

- The i7-4790K with a GTX 1080 has not been measured.
- Whether players and drivers prefer the result needs people, not simulated reviews.
