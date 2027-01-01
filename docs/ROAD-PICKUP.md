# The dirt a car brings back

The driver behind should see where the other car went wide and which part of the road it crossed. Read the tyre and road state from the same simulation that determines grip. No change to the forces, track file, driving inputs or saved run format.

## Following a wheel

For a changing road, read `sim.tireDirt(hub, 1)` for fine soil and `sim.tireDirt(hub, 2)` for rubber adhering to each tyre. These values persist independently of contact. Restoring them even with the car stationary makes a reset or new set of tyres visible. Channel 0 is fresh material on the road under a loaded tyre. Use it for new loose particles. A lifted wheel cannot throw new particles from the road.

A supplied replay sample takes precedence over the local simulation. An older circuit or a session without the live grid keeps the existing estimator. Tread grit follows the tyre round once per revolution and gathers at its shoulders. The dark edges of the wet tread channels retain flecks. Reduce that detail into a blur as the wheel turns or becomes small on screen. The two materials clear separately.

## The ribbon

The kernel exports 40 columns across the track including 3 m outside each edge. At each station the three values are rubber, loose fragments and fine soil. Project onto the varying asphalt width. Interpolate laterally before taking the peak within each short interval so narrow tracks survive between samples. The draw stops at the edge of the ribbon. A white line or the pit entry may cover the beginning of a trail.

The original 512 × 32 RGBA8 rows keep the rubber, drying, marble and brake channels. On a changing road the next 32 rows contain the soil. Red, green and blue store three consecutive positions along the circuit. Alpha copies the next red, including across the finish and when the previous column belongs to a different update. One extra linear sample supplies all four values. Clamp both halves to their own texel centres before sampling. Texture wrapping handles the length of the lap.

This costs 64 KiB each on the CPU and GPU, in the same texture and upload. The first read fills the ribbon and later reads change one of eight stripes. A track reset clears both halves. There is no additional draw pass, texture unit or downloaded texture. The existing aggregate textures break up the edges. Settled dust lies low. Fresh deposits scatter the light, darken under water and interrupt reflected lights on a wet film. A deep puddle keeps more of its reflection.

## Regression checks

In the worker suite run `road-state.test.js` and `car-rendering.test.js`. Check lateral interpolation, a one-station peak, changes in either update order, the wrap at zero, preserving brake and drying channels, hub identity, unloaded wheels, a stationary service, an older road and a replay seek. Compare a dirty tyre with no rubber against rubber on a cleared tyre.

For the driving check use the unmodified Distelbach file `rot-970009`, which starts with some dust in every cell. Move off the line on the start straight, hold the outside for 165 m, then return to centre at about 94 km/h. Repeat on the other side. Observe the same pose and grid in midday and rain light. Temporarily restore the initial soil channel to isolate the marks. Check the line from driver height as well as behind and above the car. Keep the same lights, wet condition and traffic when toggling the control. Inspect a fresh, half-coated and nearly clear slick and wet wheel at rest.

## 1 January 2027 · ee8733b5

Chrome, 1,232 × 693. The local study held the background still, replayed the dry simulation under both lighting setups and included four matched 96-frame passes at 30 Hz. Only the soil from the drive differs between the moving views. The wheel close-ups use controlled coating amounts. This isolates the shader. Actual wet driving, spray and wet physics require a separate check.

The table counts pixels where at least one 8-bit colour channel changed by more than ten in two matched stills. It measures visibility potential. It cannot establish recognition or exact tyre alignment.

| Matched case | Dry left | Dry right | Rain left | Rain right |
| --- | ---: | ---: | ---: | ---: |
| Settled dust against zero soil | 0 | 0 | 1 | 0 |
| Re-entry from above | 6,198 | 8,105 | 2,628 | 3,472 |
| Driver height, approaching | 5,163 | 6,832 | 2,790 | 4,837 |
| Driver height, passing the deposit | 21,161 | 17,413 | 15,827 | 10,643 |

The first cut made settled dust look like a grid. A second review found orange patches at the pit entry and unbroken rings on the tyres. Narrower deposits and separate, smaller clumps on the tyre addressed these. An independent simulated reviewer identified all four verge crossings in sampled sequences, rated the picture 8/10 and flagged the bright wet pit lane and faint wet shoulder grit. The broad glare also occurs in the controls. Preserve the thin trail when addressing the underlying highlights. Check human recognition and distraction under load before drawing conclusions about driving aids.

On this PC, isolated queue with full clocks, 1,920 × 1,080 High. The clock steps by 16.7 ms and the probe waits for a GPU readback in cockpit and chase. The within-scene comparison alternates the old and new ribbon in runs of eight draws with the order reversed on repeat. The complete builds use separate eight-car starts in A/B/B/A order, dropping 20 warm-up frames per view.

| Milliseconds | Samples per version | Median | p99 | Mean of slowest 1% | Mean |
| --- | ---: | ---: | ---: | ---: | ---: |
| Paired ribbon | 3,968 | 8.0 → 8.1 | 13.8 → 13.1 | 16.05 → 16.00 | 8.318 → 8.306 |
| Separate starts | 3,200 | 8.0 → 8.1 | 18.1 → 18.4 | 21.86 → 24.81 | 8.367 → 8.492 |
| Separate starts in rain | 1,600 | 8.3 → 8.7 | 19.4 → 19.0 | 22.22 → 26.20 | 8.751 → 9.171 |

Keep the 93.8 ms cockpit spike in the wet candidate. The paired wet shader comparison measured 8.9 ms median both ways, 14.5 → 13.92 ms p99 and 8.938 → 8.913 ms mean. The isolated ribbon shows little cost at that resolution. Startup stalls in a complete race are still open. Collect a continuous trace with CPU, GC and GPU timing before attributing the difference. These fixed-clock samples do not measure sustained frame rate, controls or the required lower-end PC.
