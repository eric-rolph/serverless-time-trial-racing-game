# Cloud starts on 28 December 2026

**E.1b · short proxy only.** A virtual workstation missed the 60 FPS mean and 50 FPS slowest 1% goals on every measured start. Retain the physical i7-4790K and GTX 1080 test at native 1920 × 1080. None of these runs covers 60 seconds of sustained driving, physical input latency or human perception.

## Conditions

- Public [be8aaee](https://github.com/eric-rolph/serverless-time-trial-racing-game/commit/be8aaee), app-SVEIBMYM.js and sim.wasm. Rotation 916938, track 82b76602d8a3ce3b. No changes to simulation settings. Start an eight-car Club race from slot eight, chase view, hold throttle before the green light and sample the first 12 seconds of driving. No manual steering or setup changes. All four traces stayed in focus with eight cars, positive speed, no reported game errors and no lap-invalid flag at capture end. Both dry runs ended under a red flag. Both wet runs ended in the racing phase.
- Google Compute Engine G2 standard 8, Oregon. Intel Cascade Lake Xeon reported at 2.20 GHz, four cores and eight vCPUs, 31.35 GiB visible RAM. NVIDIA L4 virtual workstation, driver 620.73.04 and 23,034 MiB visible VRAM. Debian 12, kernel 6.1.0-59-cloud-amd64, Chromium 156.0.8078.159 on X11. The game reported NVIDIA L4 via ANGLE OpenGL 4.5. No software rasterizer. Fullscreen virtual display. The browser output was muted. The first interaction unlocked audio.
- Each start opened a fresh browser process against the same user profile. Bypass the service worker. Clear the HTTP cache before the first start only. Record the actual drawing buffer, visibility, game scale, physical ticks and speed. The game stats overlay was on. A 60 Hz adaptive target can lower the internal resolution even with a 1080p drawing buffer.
- From the first foreground callback with positive physics ticks after countdown, time adjacent callbacks with performance.now(). Keep every interval in integer microseconds, including stalls. The mean rate divides all intervals by total elapsed time. For each low, average the slowest fraction of intervals, rounding its count up, then take the reciprocal. Percentiles use nearest rank. At this sample size the 0.1% figure is one frame. The recorder also retained pre-green intervals separately.

## Results

| Condition | Intervals | Seconds | FPS | 1% low | 0.1% low | p95 ms | p99 ms | Worst ms | >50 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Low dry, native cold | 263 | 12.028 | 21.87 | 4.97 | 4.34 | 67.4 | 182.7 | 230.2 | 62 |
| Low wet, native warm | 208 | 12.128 | 17.15 | 3.56 | 2.80 | 102.3 | 205.7 | 357.3 | 100 |
| Low dry, native warm | 244 | 12.757 | 19.13 | 1.94 | 0.99 | 93.4 | 211.9 | 1,007.2 | 65 |
| Low wet, adaptive 84–100% warm | 192 | 12.016 | 15.98 | 2.66 | 2.55 | 99.4 | 360.5 | 391.8 | 117 |

| Same order | Page ready s | Race request to drive s | Ticks | Busy p95 ms | GPU p95 ms | Guest samples | CPU mean | GPU mean | Peak RAM MiB | Peak VRAM MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Dry cold | 42.09 | 10.90 | 4,849 | 58.4 | 41.16 | 6 | 55% | 28% | 2,931 | 1,209 |
| Wet warm | 38.25 | 11.01 | 4,792 | 70.8 | 62.14 | 6 | 55% | 43% | 2,908 | 1,160 |
| Dry warm | 37.77 | 9.23 | 4,757 | 58.0 | 43.15 | 7 | 55% | 24% | 2,909 | 1,160 |
| Wet adaptive | 38.01 | 10.83 | 4,785 | 73.4 | 59.12 | 3 | 59% | 50% | 2,861 | 1,116 |

The recorder checked every trace against the guest summary. [Raw intervals, game statistics and guest samples](assets/starts-l4-20261228.json) include `data.ts` for driving and `data.start` for the countdown. The in-game busy timer measures elapsed work and can include waits. GPU queries cover a subset of frames. They can overlap CPU work. Guest statistics use two-second samples and cover the whole VM. The adaptive run has only three of those samples because that recorder ended early. Asset timings exclude the document and cross-origin resources with unavailable timing. Cold resource transfer to page readiness was 10,324,957 bytes. Warm reported 300 bytes despite the long wait.

**Before the late slowdown**, take all intervals up to and including the one that reached ten seconds. Mean FPS in table order was 22.83, 16.87, 22.15 and 15.86. The corresponding slowest 1% was 4.97, 3.64, 6.21 and 2.66. The 1,007 ms interval came after that window. Treat dry starts with the red flag as a distinct workload. The exact time and cause of the flag were not recorded.

The fifth launch on medium wet exceeded the five-run batch limit of 320 seconds and produced no driving trace. The earlier setup trial lacked a usable frame record and is excluded. Holding a key through countdown makes the first moving callback unsuitable for input latency. Slow frames, resource timing and short sampling windows warrant a controlled replay and a separate CPU profile before assigning a cause. Investigate the one-second stall and lost wall time against the 400 Hz simulation. Repeat on bare metal. Keep this failure separate from the solo guide test on the development PC.
