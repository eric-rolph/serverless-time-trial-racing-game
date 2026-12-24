# APEX browser engine measurements

The browser client uses WebGL 2 and a fixed 400 Hz WebAssembly simulation. This comparison measures the browser renderer against commit `4384d9e` on the same PC. It cannot establish handling or performance parity with another simulator.

## Matched replay frames

The new renderer submitted **36.2% fewer draws** and **30.8% fewer triangles** across the six views below. It combines rigid car parts by material within each moving assembly and skips off-camera sections of the track and landscape separately for each camera. Wheels, suspension, steering, driver, lamps, damage and ghost visibility still update independently.

| Summit Crest view | Prior draws | New draws | Prior triangles | New triangles |
| --- | ---: | ---: | ---: | ---: |
| Golden hour · chase | 685 | 471 | 1,163,270 | 870,342 |
| Midday · cockpit | 466 | 284 | 856,739 | 583,695 |
| Night · chase | 578 | 358 | 899,761 | 593,931 |
| Golden hour · trackside | 543 | 317 | 830,444 | 467,988 |
| Rain · chase | 684 | 466 | 1,134,536 | 852,576 |
| Rain · cockpit | 471 | 291 | 978,199 | 685,835 |

Chrome on Windows, RTX 5090 via ANGLE D3D11, 1920 × 1080, HDR, 4× MSAA, full resolution. For each surface we ran the previous build, this build twice and the previous build again. Each view advances the paused guide in 1/60 s increments with 18 warm-up frames and 72 measured frames. The counts include auxiliary passes. Each row reports the per-run median, which repeated exactly. Percentages compare the sums of the six rows.

Across the twelve run medians per build, median CPU time inside the render call changed from 1.55 to 1.45 ms. Median GPU time was essentially flat at 3.366 and 3.375 ms respectively. Individual scenes varied. These measurements omit the live physics loop and display scheduling. **No sustained FPS gain was established.**

## Driving and replay

- The accumulator now handles a 160 ms frame by applying all 64 simulation ticks. The test compares position, orientation and speed for four schedules using the same input. After 250 ms the client stops catching up to bound work following a long suspension.
- An eight-byte input buffer records the original LAPLOG v1 bytes in place. The completed log owns its copy. The WebAssembly view is refreshed if the memory buffer or state pointer changes.
- Guide generation and verification run on a cancellable worker. The largest interval observed between browser animation callbacks during preparation ranged from 27 to 32 ms across four runs after the change. Previously this was 65 to 71 ms in three runs and 596 ms on the first cold run. Shader warm-up and browser scheduling influence these numbers. The dry and wet guides remained 46,265 and 53,775 ticks.
- The grid and photo mode reuse stationary shadows and add a local reflection capture for the car. PNG export combines eight jittered subpixel samples in linear light on the HDR path up to 9 MP. The temporary half-float target costs eight bytes per pixel and is released after export.

## Frame target

The controller uses asynchronous WebGL GPU queries. Five consecutive high filtered samples lower resolution. Recovery needs 24 low samples, with a settling period after each change. Scale levels are 100%, 92%, 84%, 76%, 68% and 60% per dimension relative to the driver's render scale. The HUD stays at browser resolution. Pausing restores the requested scale. The scale learned while driving is kept for this graphics card, window and target, and a restart begins with it. CPU stalls and low monitor refresh rates alone should never reduce image quality.

In a separate wet replay at a 3840 × 2160 viewport, 140% render scale and a 165 fps target, the 3D buffer stepped from 5376 × 3024 to 4945 × 2782. Entering photo mode restored 5376 × 3024. This is one hardware check. The browser regression injects controlled timer samples to exercise both directions on fast machines.

## Reproduce

Use a local practice server on port 8788 and a Chrome installation with hardware acceleration. Run these commands from the repository root, with the first command in a separate terminal.

```sh
node tools/practice.mjs --port 8788
npm ci --prefix tools
npm run test:engine --prefix tools
npm test --prefix tools
node tools/camera-regression.mjs 8788 180
npm run benchmark --prefix tools
```

To repeat the paired run, also serve the baseline checkout on port 8791. In the updated checkout run `node tools/engine-benchmark.mjs 8791 8788 8788 8791`. Each line is JSON. GPU timings are null when the timer extension is unavailable or measurements are disjoint. Use matching circuit assets and keep other GPU workloads idle.

Run `npm run check --prefix worker` and `npm test --prefix worker` with the worker dependencies installed to check the type definitions, simulation, recordings, rendering and visibility separately.
