# Short brake and tyre recordings

Three original OpenAI Sound effects supply the contact texture for this edit. These were created for the game. There was no microphone capture of a specific car. The lossless clips contain just the reviewed portions. Production uses the compressed wheel bank.

| Source | Reviewed interval at 48 kHz | Role |
| --- | --- | --- |
| carbon.flac | 308–850 ms | Carbon friction during strong pedal pressure. Excludes the later whistle. |
| slick.flac | 328–1050 ms | Rubber grab at wheel lock. |
| water.flac | 327–923 ms | Water displaced as a tyre stops rotating on a wet track. |

The source edits use a mono fold, band limiting, 3 ms edge fades and a 0.77 peak ceiling. The packer takes four windows per reaction, shapes the onset and tail, then blends in the original family variations. Shorter contacts leave sustained slip, rotation, temperature and release to the simulation.

Run `python tools/pack_events.py --rotors-only` from the repository root with NumPy, SoundFile and FFmpeg. This checks the stored offsets for the other five banks, preserves their encodes and regenerates `events/rotors.mp3` and the event catalog. The new wet accents have separate IDs. The original catalog still points to the same offsets.

Use `node tools/event-check.mjs` for playback and tail checks. Compare the cockpit mix during a pressure ramp, wet and dry lock, staggered lock and release, including concurrent radio. The ordinary-pressure cue must stay distinct from grip loss.