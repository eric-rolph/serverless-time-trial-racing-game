# physics/ — NATIVE test build only. The release artifact is built by
# build_wasm.sh (emcc); native builds exist for unit testing and debugging
# (CONTRACTS §1). Configure with clang + Ninja:
#   cmake -G Ninja -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
#         -DCMAKE_BUILD_TYPE=RelWithDebInfo -B build .

cmake_minimum_required(VERSION 3.22)
project(sim_kernel LANGUAGES C CXX)

# --- Box3D (pinned submodule), scalar + single-threaded per ADR-002 ---
set(BOX3D_SAMPLES OFF CACHE BOOL "" FORCE)
set(BOX3D_UNIT_TESTS OFF CACHE BOOL "" FORCE)
set(BOX3D_BENCHMARKS OFF CACHE BOOL "" FORCE)
set(BOX3D_VALIDATE OFF CACHE BOOL "" FORCE)
set(BOX3D_DISABLE_SIMD ON CACHE BOOL "" FORCE)
add_subdirectory(box3d)

# --- Strict FP: no contraction, never fast-math (CONTRACTS §1) ---
if (CMAKE_C_COMPILER_ID MATCHES "Clang|GNU")
    add_compile_options(-ffp-contract=off)
endif()

# --- sim kernel static library ---
add_library(sim STATIC
    src/sim.c
    src/road.c
    src/drs.c
    src/vehicle.c
    src/crash.c
    src/wasm_api.c
    src/car2.c
    src/surface.c
    src/surface_relief.c
    src/tyre2.c
    src/tyre2_life.c
    src/roadstate.c
    src/grip_combine.c
)
target_include_directories(sim PUBLIC include)
target_link_libraries(sim PUBLIC box3d)
set_target_properties(sim PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)

# --- tests ---
enable_testing()

add_executable(test_determinism tests/test_determinism.c tests/make_test_track.c)
target_link_libraries(test_determinism PRIVATE sim)
set_target_properties(test_determinism PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME determinism COMMAND test_determinism)

add_executable(test_vehicle tests/test_vehicle.c tests/make_test_track.c)
target_link_libraries(test_vehicle PRIVATE sim)
set_target_properties(test_vehicle PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME vehicle COMMAND test_vehicle)

# test_tire sweeps the internal brush-patch function directly (vehicle.h
# lives in src/, deliberately not part of the public include/ surface).
add_executable(test_tire tests/test_tire.c)
target_link_libraries(test_tire PRIVATE sim)
target_include_directories(test_tire PRIVATE src)
set_target_properties(test_tire PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME tire COMMAND test_tire)

# test_road drives road_query / vehicle_tire_thermal directly (road.h and
# vehicle.h live in src/, deliberately not part of the public include/ surface).
add_executable(test_road tests/test_road.c)
target_link_libraries(test_road PRIVATE sim)
target_include_directories(test_road PRIVATE src)
set_target_properties(test_road PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME road COMMAND test_road)

# test_relief reads the living road of a version 3 track through road_query
# (docs/ROAD-SURFACE.md §8): levels, single things, the four kinds of kerb.
add_executable(test_relief tests/test_relief.c)
target_link_libraries(test_relief PRIVATE sim)
target_include_directories(test_relief PRIVATE src)
set_target_properties(test_relief PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME relief COMMAND test_relief)

# test_ride drives the car on such a road (docs/SUSPENSION.md §1b): slopes,
# crests, banks, the way off the road, and the matrix of kerbs. ride_vehicle.c
# is vehicle.c with the one force of the living road led through the test.
add_executable(test_ride tests/test_ride.c tests/ride_vehicle.c)
target_link_libraries(test_ride PRIVATE sim)
target_include_directories(test_ride PRIVATE src)
set_target_properties(test_ride PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME ride COMMAND test_ride)

# test_suspension drives vehicle_suspension_step / vehicle_wheel_kinematics /
# vehicle_camber_thrust_sigma directly (docs/SUSPENSION.md §5.2) plus a full
# sim settle on the flat oval.
add_executable(test_suspension tests/test_suspension.c tests/make_test_track.c)
target_link_libraries(test_suspension PRIVATE sim)
target_include_directories(test_suspension PRIVATE src)
set_target_properties(test_suspension PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME suspension COMMAND test_suspension)

# test_damage drives the crash-damage model: vehicle_apply_impact / effect
# readouts / vehicle_reset directly (vehicle.h lives in src/) plus a full clean
# lap on the flat oval asserting zero damage (docs/SOFTBODY.md Phase 2).
add_executable(test_damage tests/test_damage.c tests/make_test_track.c)
target_link_libraries(test_damage PRIVATE sim)
target_include_directories(test_damage PRIVATE src)
set_target_properties(test_damage PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME damage COMMAND test_damage)

# test_crash: crush contacts (deceleration, damage, graze), MOVABLE colliders
# (momentum, rest, reset), tunnelling and pile-up determinism
# (docs/SOFTBODY.md Phase 3).
add_executable(test_crash tests/test_crash.c tests/make_test_track.c)
target_link_libraries(test_crash PRIVATE sim)
set_target_properties(test_crash PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME crash COMMAND test_crash)

# test_balance: spins, brakes, tyre wear, wing and battery, track limits and 200
# random hits on a wide flat oval (docs/DYNAMICS.md).
add_executable(test_balance tests/test_balance.c)
target_link_libraries(test_balance PRIVATE sim)
set_target_properties(test_balance PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME balance COMMAND test_balance)

# test_track_v2 covers the TRK1 v2 format (static props, CONTRACTS §8), the
# off-corridor grass fallback (docs/ROAD-SURFACE.md §6) and the off-corridor
# terrain raycast (docs/TERRAIN.md §2): parse/reject matrix, chassis-vs-prop
# crash damage, road_query grass/legacy modes with a bit-exact pre-change
# capture, a full sim drive off the corridor onto grass, a sloped-mesh climb
# with on-corridor/ray-miss capture-compares, and v2 excursion step==replay.
add_executable(test_track_v2 tests/test_track_v2.c tests/make_test_track.c)
target_link_libraries(test_track_v2 PRIVATE sim)
target_include_directories(test_track_v2 PRIVATE src)
set_target_properties(test_track_v2 PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME track_v2 COMMAND test_track_v2)

# test_drivetrain covers the gearbox/engine/LSD wave (docs/DRIVETRAIN.md §7
# gate 2): ratio table, edge-triggered shifts, cut timing in ticks, limiter,
# engine braking, LSD split, reverse rule, over-rev protection, and the
# shift-heavy step==step==replay crown gate. Drives internal helpers
# (vehicle.h lives in src/) plus the sim on a big flat circle.
add_executable(test_drivetrain tests/test_drivetrain.c tests/make_test_track.c)
target_link_libraries(test_drivetrain PRIVATE sim)
target_include_directories(test_drivetrain PRIVATE src)
set_target_properties(test_drivetrain PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME drivetrain COMMAND test_drivetrain)

# Launch harness (docs/DRIVETRAIN.md §7 gate 4): 0-100 km/h, 1st-gear
# wheelspin, gear/top-speed table, brake-bias stopping-distance check.
add_executable(harness_launch tests/harness_launch.c tests/make_test_track.c)
target_link_libraries(harness_launch PRIVATE sim)
target_include_directories(harness_launch PRIVATE src)
set_target_properties(harness_launch PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME launch COMMAND harness_launch)

# Skidpad harness (docs/DRIVETRAIN.md §7 gate 5): steady-state 1.05-1.10 g,
# mild limit understeer, rollover threshold > 1.25 g.
add_executable(harness_skidpad tests/harness_skidpad.c tests/make_test_track.c)
target_link_libraries(harness_skidpad PRIVATE sim)
target_include_directories(harness_skidpad PRIVATE src)
set_target_properties(harness_skidpad PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME skidpad COMMAND harness_skidpad)

# Tire/road integration, brake release, telemetry and wet-session replay.
add_executable(test_tire_dynamics tests/test_tire_dynamics.c tests/make_test_track.c)
target_link_libraries(test_tire_dynamics PRIVATE sim)
target_include_directories(test_tire_dynamics PRIVATE src)
set_target_properties(test_tire_dynamics PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME tire_dynamics COMMAND test_tire_dynamics)

# The gate of track version 3 (docs/DRIVING-NEXT.md §14, package 0): version 3
# with every feature off drives as version 2, the chunk loader, live controls,
# the grip rule.
add_executable(test_gen3_gate tests/test_gen3_gate.c tests/make_test_track.c)
target_link_libraries(test_gen3_gate PRIVATE sim)
target_include_directories(test_gen3_gate PRIVATE src)
set_target_properties(test_gen3_gate PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME gen3_gate COMMAND test_gen3_gate)

# Surface map, materials and track limit of track version 3 (package 1).
add_executable(test_surface tests/test_surface.c tests/make_test_track.c)
target_link_libraries(test_surface PRIVATE sim)
target_include_directories(test_surface PRIVATE src)
set_target_properties(test_surface PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME surface COMMAND test_surface)
# The same grounds under the controls, the car and the tyre of version 3
# (bits 0, 2 and 3): the limits of package 1 on what a circuit will carry.
add_test(NAME surface_car_tyre COMMAND test_surface 13)

# The car of track version 3 (package 2): heave element, energy rule, brake
# migration, recovery and deployment controls.
add_executable(test_car2 tests/test_car2.c tests/make_test_track.c)
target_link_libraries(test_car2 PRIVATE sim)
target_include_directories(test_car2 PRIVATE src)
set_target_properties(test_car2 PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME car2 COMMAND test_car2)

# The tyre of track version 3 (docs/DRIVING-NEXT.md section 8, package 3).
# Includes src/vehicle.c, as the tyre bench does.
add_executable(test_tyre2 tests/test_tyre2.c tests/make_test_track.c)
target_link_libraries(test_tyre2 PRIVATE sim)
target_include_directories(test_tyre2 PRIVATE src)
set_target_properties(test_tyre2 PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME tyre2 COMMAND test_tyre2)

# The tyre of version 3 in the running car: every place vehicle.c,
# grip_combine.c and car2.c wire it in, through the kernel's public calls.
add_executable(test_tyre2_car tests/test_tyre2_car.c tests/make_test_track.c)
target_link_libraries(test_tyre2_car PRIVATE sim)
target_include_directories(test_tyre2_car PRIVATE src)
set_target_properties(test_tyre2_car PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME tyre2_car COMMAND test_tyre2_car)

# Rubber, marbles and dirt on the road and the tyres (docs/DRIVING-NEXT.md �9, package 6).
add_executable(test_roadstate tests/test_roadstate.c tests/make_test_track.c)
target_link_libraries(test_roadstate PRIVATE sim)
target_include_directories(test_roadstate PRIVATE src)
set_target_properties(test_roadstate PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME roadstate COMMAND test_roadstate)

# Feature bit 9: the revs of the grid, the clutch, upshifts of 30 ms.
add_executable(test_driveline tests/test_driveline.c tests/make_test_track.c)
target_link_libraries(test_driveline PRIVATE sim)
target_include_directories(test_driveline PRIVATE src)
set_target_properties(test_driveline PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME driveline COMMAND test_driveline)

# What a stint does to that tyre (docs/DRIVING-NEXT.md §8, package 7): wear by
# zone, graining, blistering, flat spots, the carcass, the life factor.
add_executable(test_tyre2_life tests/test_tyre2_life.c tests/make_test_track.c)
target_link_libraries(test_tyre2_life PRIVATE sim)
target_include_directories(test_tyre2_life PRIVATE src)
set_target_properties(test_tyre2_life PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME tyre2_life COMMAND test_tyre2_life)

# Works out the brake migration map from the car's own loads. After a change of
# the car's weight, wings, springs or tyres write the table again:
#   brake_envelope > src/car2_brake.inc
add_executable(brake_envelope tests/brake_envelope.c tests/make_test_track.c)
target_link_libraries(brake_envelope PRIVATE sim)
target_include_directories(brake_envelope PRIVATE src)
set_target_properties(brake_envelope PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)

# Replays tick records on a track file and prints the state hashes, for
# tools/native-agree.mjs: native against wasm on a surface track.
add_executable(harness_replay tests/harness_replay.c)
target_link_libraries(harness_replay PRIVATE sim)
set_target_properties(harness_replay PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)

# The table of materials as the game and the generator read it. After a change
# of src/materials.inc write both copies again:
#   materials_dump > ../trackgen/materials.json
#   materials_dump --js > ../worker/public/js/materials.js
add_executable(materials_dump tests/materials_dump.c)
target_include_directories(materials_dump PRIVATE include src box3d/include)
set_target_properties(materials_dump PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME materials COMMAND materials_dump --check
    ${CMAKE_CURRENT_SOURCE_DIR}/../trackgen/materials.json
    ${CMAKE_CURRENT_SOURCE_DIR}/../worker/public/js/materials.js)

# One tyre on a rig (docs/DRIVING-NEXT.md §4). It includes src/vehicle.c, so the
# linker takes no second copy from the library. After an intended change of the
# tyre, write the new table with: tyre_bench > tests/tyre-bench.csv
add_executable(tyre_bench tests/tyre_bench.c)
target_link_libraries(tyre_bench PRIVATE sim)
target_include_directories(tyre_bench PRIVATE src)
set_target_properties(tyre_bench PROPERTIES C_STANDARD 17 C_STANDARD_REQUIRED YES)
add_test(NAME tyre_bench COMMAND tyre_bench ${CMAKE_CURRENT_SOURCE_DIR}/tests/tyre-bench.csv)


if (UNIX)
    target_link_libraries(test_tire_dynamics PRIVATE m)
    target_link_libraries(tyre_bench PRIVATE m)
    target_link_libraries(test_gen3_gate PRIVATE m)
    target_link_libraries(test_surface PRIVATE m)
    target_link_libraries(test_car2 PRIVATE m)
    target_link_libraries(test_tyre2 PRIVATE m)
    target_link_libraries(brake_envelope PRIVATE m)
    target_link_libraries(test_determinism PRIVATE m)
    target_link_libraries(test_vehicle PRIVATE m)
    target_link_libraries(test_tire PRIVATE m)
    target_link_libraries(test_road PRIVATE m)
    target_link_libraries(test_suspension PRIVATE m)
    target_link_libraries(test_crash PRIVATE m)
    target_link_libraries(test_damage PRIVATE m)
    target_link_libraries(test_track_v2 PRIVATE m)
    target_link_libraries(test_drivetrain PRIVATE m)
    target_link_libraries(test_driveline PRIVATE m)
    target_link_libraries(harness_launch PRIVATE m)
    target_link_libraries(harness_skidpad PRIVATE m)
endif()
