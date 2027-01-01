#!/usr/bin/env bash
# build_wasm.sh — build physics/out/sim.wasm, the single deterministic physics
# authority (CONTRACTS §1, ADR-001, ADR-008).
#
# Constraints enforced here:
#   * -O2, -ffp-contract=off, never any fast-math flag
#   * -sSTANDALONE_WASM=1 --no-entry (reactor module, no JS glue)
#   * scalar math (BOX3D_DISABLE_SIMD → no wasm SIMD128)
#   * -DNDEBUG turns B3_ASSERT into a no-op (see box3d/include/box3d/base.h)
#   * box3d sources compiled directly (list mirrors BOX3D_SOURCE_FILES in
#     physics/box3d/src/CMakeLists.txt) — no emcmake needed
#
# Usage: ./build_wasm.sh   (from physics/; EMCC env var overrides discovery)

set -euo pipefail
cd "$(dirname "$0")"

# --- locate emcc ---
if [ -n "${EMCC:-}" ]; then
    :
elif command -v emcc >/dev/null 2>&1; then
    EMCC=emcc
elif [ -f "$HOME/emsdk/upstream/emscripten/emcc" ]; then
    EMCC="$HOME/emsdk/upstream/emscripten/emcc"
else
    echo "error: emcc not found (install emsdk or set EMCC)" >&2
    exit 1
fi
echo "using EMCC=$EMCC"

mkdir -p out

# --- box3d sources: keep in sync with BOX3D_SOURCE_FILES in box3d/src/CMakeLists.txt ---
BOX3D_SRC=(
    aabb.c arena_allocator.c bitset.c block_allocator.c body.c broad_phase.c
    capsule.c compound.c constraint_graph.c contact.c contact_solver.c
    convex_manifold.c core.c distance.c distance_joint.c dynamic_tree.c
    height_field.c hull.c id_pool.c island.c joint.c manifold.c
    math_functions.c mesh.c mesh_contact.c motor_joint.c mover.c
    parallel_for.c parallel_joint.c physics_world.c prismatic_joint.c
    recording.c recording_replay.c world_snapshot.c revolute_joint.c
    scheduler.c sensor.c shape.c simd.c solver.c solver_set.c sphere.c
    spherical_joint.c table.c timer.c triangle_manifold.c types.c
    weld_joint.c wheel_joint.c
)

SRC=( src/sim.c src/road.c src/drs.c src/vehicle.c src/crash.c src/wasm_api.c
      src/car2.c src/surface.c src/surface_relief.c src/tyre2.c src/tyre2_life.c src/roadstate.c src/grip_combine.c )
for f in "${BOX3D_SRC[@]}"; do
    SRC+=( "box3d/src/$f" )
done

# CONTRACTS §1.1 export list, underscore-prefixed for EXPORTED_FUNCTIONS.
# memory is exported automatically by STANDALONE_WASM.
EXPORTS=_sim_abi_version,_sim_alloc,_sim_load_track,_sim_reset,_sim_set_setup,_sim_step,_sim_replay,_sim_state_ptr,_sim_state_size,_sim_state_hash_lo,_sim_state_hash_hi,_sim_lap_time_ticks,_sim_ffb_torque,_sim_tire_temp,_sim_damage,_sim_rpm,_sim_gear,_sim_set_wetness,_sim_tire_load,_sim_tire_fx,_sim_tire_fy,_sim_tire_utilization,_sim_tire_grip,_sim_tire_core,_sim_register_colliders,_sim_impact_count,_sim_impact_ptr,_sim_zone_damage,_sim_part_flags,_sim_wheel_damage,_sim_wheel_toe,_sim_wheel_camber,_sim_engine_damage,_sim_scrape_intensity,_sim_collider_broken,_sim_set_grid_pose,_sim_apply_car_contact,_sim_set_draft_factor,_sim_pit_repair,_sim_set_pit_surface,_sim_moved_count,_sim_moved_ptr,_sim_drs_zone_count,_sim_drs_zone_ptr,_sim_drs_open,_sim_energy,_sim_boost,_sim_set_compound,_sim_set_wear,_sim_tire_wear,_sim_tire_flat,_sim_tire_surface,_sim_tire_material,_sim_limits,_sim_brake_temp,_sim_brake_pressure,_sim_wheel_omega,_sim_wheel_contact,_sim_harvested,_sim_rejoin_pose,_sim_rejoin,_sim_features,_sim_set_setup3,_sim_control,_sim_brake_front,_sim_tire_layer,_sim_tire_pressure,_sim_compound_name,_sim_tire_set_pressure,_sim_tire_leak,_sim_tire_life,_sim_tire_texture,_sim_road_pass,_sim_road_state_ptr,_sim_road_state_rows,_sim_road_hash_lo,_sim_road_hash_hi,_sim_tire_dirt

# A second, opt-in module for timed setup tests only. The ordinary build
# neither includes the practice setter nor changes the size of Vehicle.
output=out/sim.wasm
extra=()
case "${1:-}" in
    "") ;;
    --practice-balance)
        output=out/practice-balance.wasm
        extra=(-DSIM_PRACTICE_BALANCE)
        EXPORTS=${EXPORTS/_sim_set_setup,/_sim_set_setup,_sim_set_practice_balance,}
        ;;
    *) echo "usage: bash physics/build_wasm.sh [--practice-balance]" >&2; exit 2 ;;
esac

"$EMCC" "${extra[@]}" \
    -O2 \
    -std=gnu17 \
    -ffp-contract=off \
    -DNDEBUG \
    -DBOX3D_DISABLE_SIMD \
    -Iinclude \
    -Ibox3d/include \
    -Ibox3d/src \
    -sSTANDALONE_WASM=1 \
    --no-entry \
    -sEXPORTED_FUNCTIONS="$EXPORTS" \
    -sINITIAL_MEMORY=33554432 \
    -sALLOW_MEMORY_GROWTH=1 \
    "${SRC[@]}" \
    -o "$output"

echo "built $output"
ls -la "$output"

# Show the import surface so hot-path WASI leakage is caught early.
if command -v wasm-objdump >/dev/null 2>&1; then
    wasm-objdump -x "$output" | sed -n '/Import\[/,/^$/p' || true
fi
