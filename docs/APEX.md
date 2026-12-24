# Look of the game

The rules for picture, type and color. They bind the browser game in
`worker/public/`. The native client follows where it can. Nothing here changes the
track format or the physics.

## Type

| Font | Use |
| --- | --- |
| Barlow | Headlines, speed and gear, in bold italics |
| Titillium Web | Texts, labels and buttons |
| JetBrains Mono | Times and other numbers that change, so that digits do not jump |

The fonts lie in `worker/public/vendor/fonts/`. The game loads nothing from other
sites.

## Color

| Token | Hex | Use |
| --- | --- | --- |
| ink | `#eef2f6` | Text |
| ink-dim | `#c8cfd6` | Secondary text |
| muted | `#98a2ae` | Labels |
| faint | `#5c6570` | Lines and place numbers |
| accent | `#22e0d0` | Active buttons and the player's own things |
| red | `#ff3b2e` | Warnings |
| purple | `#b57bff` | Fastest of all |
| green | `#37d67a` | Faster than your best |
| yellow | `#ffcb2b` | Slower |

The three timing colors mean the same everywhere and are used for nothing else.

## Words

Short sentences in plain English, sentence case, no abbreviations a newcomer has to
look up. No text under 12 pixels on a computer. A message says what happened and
what the player can do.

## The display while driving

- The road stays free. Lap time and rivals are on the left, the map below them, speed
  and tires on the right, and only warnings and the gap appear in the middle.
- The display grows with the window and has its own size setting. On very wide screens
  it stays in the middle part.
- A number is written only when it changes.

## Light and world

- One sun drives sky, shadows, reflections and haze. The conditions are golden hour,
  midday, hazy, overcast, rain and night.
- Worn tarmac, painted lines, kerbs, run-off, barriers and stands follow the track
  file. Every solid object looks like what it is, and every wreck can be read from
  the traces it left.
- Teams, drivers, sponsors and circuits are invented.
- People are drawn seriously. An accident is never a joke, and no wounds are shown.

## Speed

- 60 frames a second on a GTX 1080 with an old quad-core.
- Everything a drive can need is prepared while loading. No shader is compiled after
  the start screen appears.
- Repeated things are drawn as instances. Nothing is allocated in every frame that
  could be used again.
- On lower steps of picture detail the world gets simpler. Kerbs, braking boards, other
  cars and everything the car can touch stay.
