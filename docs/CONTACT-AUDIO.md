# Collision recordings

The [catalog](../worker/public/js/contact-catalog.js) locates 50 takes in eight stereo banks. The player and replay use the same [recording mixer](../worker/public/js/contact-recordings.js) and impact bus.

| Source | Takes | Trigger |
| --- | ---: | --- |
| Contacts `kiss` | 8 | Car contact at 0.5 to 4.6 m/s normal closing speed |
| Contacts `tangle` | 4 | A harder car impact |
| Contacts `rail`, `wall`, `panel` | 5, 5, 4 | First scrape against Armco, concrete or another car |
| Contacts `rail_loop`, `wall_loop`, `panel_loop` | 2 each | Continued sliding against that material |
| Prepared `s_armco`, `s_concrete`, `s_tyrestack` | 2 each | Direct barrier impact |
| Prepared `s_touch`, `s_sidepod`, `s_punt` | 3, 2, 1 | Body of a tap or car shunt, chosen by strength and contact point |
| Prepared `s_wheelbounce`, `s_bolts`, `s_shard` | 2 each | Loose rubber, metal or fragments striking the ground |

## What moves the sound

Impulse times normal closing speed sets the strength of a blow. A tap above 1.1 m/s also excites a lower body knock. The front end rings higher than the rear. Heavier knocks need a stronger blow. The cockpit mix lifts these sounds slightly under throttle so that a loaded engine does not bury them.

Additional force during a sideswipe refreshes sliding speed without retriggering every knock. Two cars travelling together produce no panel rub. For an active rub, the [motion calculation](../worker/public/js/contact-motion.js) uses the relative velocity of the surfaces at their contact point.

A car can rub along a wall below the 2.2 m/s impact threshold. The audio system compares the moving car hull against nearby fixed colliders each frame. A small separation allowance helps a continuing scrape cross a joint. A near miss cannot initiate that scrape. Sustained contact over 2 m/s along the face brings in a loop after 180 ms. The onset and loop overlap for 200 ms. Pitch and level track the slide. The recordings ease off during an urgent wheel cue and share the radio and master gates.

In the car, panning follows the side struck. TV recordings use the listener position and right vector. A change of world, replay reset, large camera jump or mute clears active sources. A rolling voice stops on stale frames. The audio system never writes to the solver or event log.

## Packing and loading

With the approved private contact edits and prepared impact collection available, run `python tools/pack_contacts.py CONTACTS_DIR PREPARED_DIR` with Python 3.11 or newer and FFmpeg on PATH. The first directory holds the 32 approved stereo WAV edits and their index. The second contains the prepared `impact/` collection and its audit. The packer checks source digests against the two manifests, verifies lengths and wraps the supplied loop edits with nonplaying guard samples. Use `--output TEMP_DIR` to verify a separate rebuild. Only the catalog and the eight output MP3s go into the public files.

The steel edits contain short ringing and buckling sounds that become conspicuous when repeated. The packer extracts the steadier stretches within each of the two supplied rail loops and crossfades their ends. Two staggered passes of the shorter stretch soften its periodic accent. The separate onset takes still carry the sharper sounds.

The full set uses 1,886,976 bytes in transit. Loading starts after trusted input in a running race, grid or replay. One recording bank decodes at a time. The decoded cache is limited to 25 MiB or 13 MiB on compact and data-saving devices. At 48 kHz the compact set covers all material types with fewer alternate takes. Higher sample rates may fit fewer banks. Cold or failed one-shots keep the existing procedural impact. A late download cannot trigger an old hit.

## Repeating the listening check

Install the dependencies in `tools` and use local Chrome. From the repository root, run the following through the shared queue on shared machines. The script uses a loopback server and a muted offline audio context. It never opens the game or a physical audio output.

```
node tools/contact-review.mjs --seed 593 --rate 48000 --output TEMP_DIR
node tools/contact-review.mjs --seed 76191 --rate 44100
node tools/contact-review.mjs --seed 9001 --fallback
```

The script schedules 36 driving scenes through the game mixer, including contacts from the car-pair solver, both barrier axis conventions, multi-segment scrapes, pressure below the fresh-hit threshold, a near miss and matched-speed cars. A different seed varies overlap, approach and slip speeds, timing and blind order. Vehicle speed, throttle, RPM and gear are scripted for these scenes. Use lap telemetry for listening tests of gear changes.

The report separates packaged IDs, those that started, and those that produced a measurable signal after their filter, pan and envelope. It also checks stereo direction, quiet gaps, loop counts, clean controls, release and the final stereo peak. Compare the first 50 ms and next 280 ms of the impact bus in the `initial` and `body` figures when investigating overbearing attacks.

With `--output`, listen to the numbered files in `blind/` at one volume. Record side, contact type, duration, distracting repeats and any missed contacts before opening `key.json`. The files carry the complete driving mix with only short boundary fades. The key includes the individual source measurements. These are offline signal checks. A successful detector cannot establish what a listener recognizes under the engine or a radio call.
