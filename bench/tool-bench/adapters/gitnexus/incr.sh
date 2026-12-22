#!/usr/bin/env bash
# GitNexus incremental: re-run `gitnexus analyze` on the existing index after the edit. analyze is
# hash-incremental (parse-cache replay for unchanged files + changed-file subgraph writeback).
# Then ask the graph for the new definition and its CALLS edge.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
[ -f "$RAW/index/lbug" ] || { echo "no index in $RAW/index: run build.sh first" >&2; exit 1; }
ms() { node -e 'console.log(Math.round(performance.timeOrigin + performance.now()))'; }
sh -c "$BENCH_EDIT_CMD"
t0=$(ms)
"$GNX" analyze "${GNX_FLAGS[@]}" "$WS" 2>"$RAW/incr.stderr.log"
t1=$(ms)
gnx_clean_ws
echo "BENCH_INCR_MS=$((t1 - t0))"
echo "BENCH_INCR_MODE=rerun-incremental"
q="MATCH (f:Function:Method) WHERE f.name = '$BENCH_NEW_DEF' AND f.filePath = '$BENCH_EDIT_FILE' OPTIONAL MATCH (f)-[r:CodeRelation]->(g) WHERE r.type = 'CALLS' RETURN f.id AS def, f.startLine AS line0, g.id AS calls"
out=$("$GNX" cypher -r "$BENCH_REPO" "$q" 2>/dev/null || true)
echo "$out"
if echo "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.exit(JSON.parse(s).row_count>0?0:1))'; then
  echo "BENCH_PICKED_UP=true"
else
  echo "BENCH_PICKED_UP=false"
fi
