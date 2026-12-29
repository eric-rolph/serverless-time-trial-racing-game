# Food and drinks during an incident

The local reaction ends two seconds after the cue's nominal duration.
The circuit can still be quiet while spectators wait for news. Previously a
hand with a cup or roll could jump when the local cue vanished. Some rolls
also lost a bite while the spectator held them away from their face.

[Stand poses](../worker/public/js/crowd-mesh.js) now budget enough time
for late witnesses to lower their hands before that cutoff. Each keeps
their individual delay. A continuing hush lowers the hand along the same
curve on either side of the cutoff. The exposed tip of a roll shortens
during an uninterrupted bite and slides out again as the hand comes down.
This is a repeating gesture. The shader keeps no history of food consumed.

## Recheck in Chrome

Run `node tools/crowd-escape.mjs` through the shared GPU queue. The
[meal check](../tools/stand-reactions.mjs) uses WebGL 2 transform feedback
on 480 seated and standing spectators with six adult builds. Everyone in
this stress test holds a snack or drink. Compare `reactions.meals` and
`gestures.dining`. The second check covers ordinary meals, hand contact,
lip alignment and the start of a nearby alarm.

* Freeze the clock at 27.01 s. Compare the same unresolved incident at
  age 12 s with and without its ten-second local cue. Three positions and
  three hush levels must each move the grip and tip by less than 2 mm.
* Sample every 100 ms from incident ages 3 through 19 s. During a sustained
  strong hush require hands down and the roll tip over 113 mm from the grip.
  With no incident require ordinary lifts, visible bites and an unchanged
  157 mm straw.

On 29 December 2026, compared with `e5af371`, maximum grip and tip
movement fell from 231.97 and 247.22 mm to zero across the nine pairs.
In the strong hush 133 of 480 had partial lifts and 185 had shortened
rolls. Both counts fell to zero. The ordinary control retained 436 lifts.
These are counts of distinct actors in scripted conditions. They do not
estimate how often the problem occurs during a race.

Two sets of 330 fresh poses also passed. At a fixed time, eight matched
cup and roll views in a generated stand had identical pixels before and
after cue removal once the level of detail settled. Across all 58 paired
renders, draw and triangle counts matched the previous version. These
checks used the detailed crowd in isolation and did not measure frame time.

Inspect nearby arms as well as props. Close views still show pinching at
the inside elbow during withdrawal and stretching around one spectator's
ear and shoulder. Check those separately on the detailed models, then
repeat with a moving race camera and an unscripted incident.
