#!/usr/bin/env bash
# Designs the circuit of one rotation seed: builds six variants, puts each through every gate and keeps
# the best of those that pass (trackgen/circuit_quality.py --pick).
#
#   bash tools/design_circuit.sh <seed> <work folder> [variants at a time, default 3]
#
# Prints "variant=N" as its last line; the circuit is in <work folder>/vN/rot-<seed>/. Exit 1: none passed.
# The gate needs the kernel in worker/assets/sim.wasm and the packages of worker/ (npm ci).
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
SEED=$1 WORK=$2 JOBS=${3:-3} VARIANTS=${VARIANTS:-"0 1 2 3 4 5"}
export PYTHON=${PYTHON:-python} SEED WORK OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1

# One variant. A search that takes over 10 minutes counts as a rejection.
design() {
  local OUT="$WORK/v$1/rot-$SEED"
  mkdir -p "$OUT"
  if timeout 600 "$PYTHON" trackgen/generate_track.py --circuit designer --seed "$SEED" --variant "$1" --check "node tools/venue-check.mjs" --out-dir "$OUT" &&
     "$PYTHON" trackgen/check_apron.py "$OUT/track.json" &&
     "$PYTHON" trackgen/pack_track.py "$OUT/track.json" &&
     node tools/track_gate.mjs "$OUT/track.bin" --wasm worker/assets/sim.wasm &&
     (cd worker && EXTRA_TRACKS="$(realpath "$WORK/v$1")" npx vitest run test/race-day-and-pits.test.ts -t "Venue layout rules"); then
    touch "$OUT/passed"
  fi >"$WORK/v$1.log" 2>&1
  rm -f "$OUT/track.json" # large, and it can be made again
}
export -f design

mkdir -p "$WORK"
rm -f "$WORK"/v?/rot-"$SEED"/passed
printf '%s\n' $VARIANTS | xargs -P "$JOBS" -I{} bash -c 'design {}'

PASSED=()
for V in $VARIANTS; do
  echo "::group::Seed $SEED, variant $V"
  cat "$WORK/v$V.log"
  echo "::endgroup::"
  if [ -f "$WORK/v$V/rot-$SEED/passed" ]; then PASSED+=("$WORK/v$V/rot-$SEED")
  else echo "::warning::Seed $SEED variant $V was rejected; see its log group for the reasons"; fi
done
if [ ${#PASSED[@]} -eq 0 ]; then
  echo "::error::No variant of seed $SEED passed."
  exit 1
fi

# Every one of these may go live, so a fault in the comparison costs the best choice and not the rotation.
BEST=${PASSED[0]}
if "$PYTHON" trackgen/circuit_quality.py --pick --before assets/tracks "${PASSED[@]}" >"$WORK/ranking.jsonl" && [ -s "$WORK/ranking.jsonl" ]; then
  cat "$WORK/ranking.jsonl"
  BEST=$("$PYTHON" -c 'import json, sys; print(json.loads(open(sys.argv[1], encoding="utf-8").readline())["folder"])' "$WORK/ranking.jsonl" | tr -d '\r')
else
  echo "::warning::The variants could not be compared; taking the first that passed"
fi
echo "variant=$(basename "$(dirname "${BEST//\\//}")" | tr -d v)"
