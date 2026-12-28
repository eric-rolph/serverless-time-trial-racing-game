# Audio coverage

Open **Setup → Sound → More → Sound library**. A separate page lets you search the takes by ID, spoken words, role or surface, and download the current coverage CSV. It loads one compressed bank on a play request. Stop, Escape, choosing another take or leaving the tab cancels the preview. The library uses its own volume control and starts silent.

## What the counts mean

| Type | Available to preview | Direct race IDs |
| --- | ---: | ---: |
| Dialogue | 401 | 60 |
| Single effects | 696 | 69 |
| Loops | 158 | 12 |
| Sequences | 2 | 0 |
| Total | 1,257 | 141 |

The [CSV](../worker/public/listen/coverage.csv) covers every prepared ID. The last three fields before the preview bank describe the race edit. All offsets and lengths count frames at 48 kHz. A blank route means no direct mapping in the five gameplay catalogs. Some recordings contribute to edited cuts under other names. A mapping describes an eligible cue. The car state, listening position, event, preferences, network and voice priority determine what actually plays.

| System | Direct IDs | Additional edits | Trigger checks |
| --- | ---: | ---: | --- |
| [Radio](RACE-RADIO.md) | 49 | 0 | Race control, spotter, tyre advice, repair and strategy |
| [Trackside](TRACKSIDE-AUDIO.md) | 35 | 0 | Crowds, booth, posts and passing cars |
| [Surface](SURFACE-AUDIO.md) | 18 | 4 | Loaded wheels, kerbs, verges, runoff and water |
| [Contact](CONTACT-AUDIO.md) | 18 | 32 | Material, location, force and sustained rubbing |
| [Pit service](PIT-AUDIO.md) | 21 | 0 | Corner timing, drop, gun, wheel, nose and footsteps |

The 406 optional preview banks total 86,950,878 bytes. Opening the library fetches the index. No preview MP3 is required to start the game. The largest preview request is below 620 KB. Unconfirmed radio situations, repeated alternatives, full sequences and competing layers stay out of automatic playback. The live mixer keeps its procedural paths and loads selected banks independently.

Six original Signal Arcade music edits sit outside the 1,257. The opening, menu and setup, victory, classification, retirement, optional cinematic replay and credits use scene-specific edits or different sections of the same edit. The countdown, live laps and technical replay stay clear. Serious incident state takes priority over music, including pause and replay. Credits are manually selected. Keep the master files private.

## Recheck

- Run `node tools/audition-check.mjs PORT --all` against the practice build. It checks the shipped CSV and index, measures every decoded slice, and exercises the player on a narrow viewport. Use `--live` in place of the port for the published site. Omit `--all` for a small playback sample.
- Run `node tools/sound-regression.mjs PORT` against the unbundled practice server for worklet and fallback checks, pit service, mixer controls, musical transitions and silence. Run `node tools/trackside-audio.mjs PORT report.json --advice` against the bundle for three eight-car starts.
- Run `node tools/contact-review.mjs` and `node tools/surface-review.mjs`, then repeat each with `--fallback`. Keep independent physical listening, long sessions, device checks and actual performance measurements separate from these signal tests.
- Rebuild the optional catalog with `python tools/pack_audition.py PREPARED_DIRECTORY COVERAGE_CSV`. Use the named original coverage audit or a CSV with its original headers. The generator reads the authorized MP3 banks and verifies existing routes against the release source. It excludes raw sources and music masters.
