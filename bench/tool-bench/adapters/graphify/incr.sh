#!/usr/bin/env bash
# graphify incremental: with build state (manifest.json + AST cache) already in <raw>, apply the
# edit, then `graphify update <ws>` re-extracts only files whose content differs from the manifest
# (#4740), merges into graph.json and re-clusters. Times the update command.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
export GRAPHIFY_OUT="$RAW/graphify-out"
[ -f "$GRAPHIFY_OUT/manifest.json" ] || { echo "no build state in $GRAPHIFY_OUT" >&2; exit 1; }
sh -c "$BENCH_EDIT_CMD"
t0=$("$GFY_PY" -c 'import time;print(time.time_ns())')
"$GFY" update "$WS"
t1=$("$GFY_PY" -c 'import time;print(time.time_ns())')
echo "BENCH_INCR_MS=$(( (t1 - t0) / 1000000 ))"
echo "BENCH_INCR_MODE=update"
if grep -qF "$BENCH_NEW_DEF" "$GRAPHIFY_OUT/graph.json"; then echo BENCH_PICKED_UP=true; else echo BENCH_PICKED_UP=false; fi
