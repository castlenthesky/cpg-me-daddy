#!/usr/bin/env bash
# code-review-graph incremental: apply the edit, then `update` (git-diff based re-parse of the
# changed files, then its default postprocess: flows, communities, FTS). Times edit -> updated DB.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
test -f "$CRG_DATA_DIR/graph.db" || { echo "no graph from build.sh" >&2; exit 1; }
cd "$WS"
sh -c "$BENCH_EDIT_CMD"
t0=$("$PY" -c 'import time;print(time.time())')
"$CRG" update --repo "$WS"
t1=$("$PY" -c 'import time;print(time.time())')
echo "BENCH_INCR_MODE=update"
echo "BENCH_INCR_MS=$("$PY" -c "print(round(($t1-$t0)*1000))")"
n=$(sqlite3 "$CRG_DATA_DIR/graph.db" "select count(*) from nodes where name='$BENCH_NEW_DEF' and file_path like '%/$BENCH_EDIT_FILE'")
c=$(sqlite3 "$CRG_DATA_DIR/graph.db" "select group_concat(target_qualified || ' [' || coalesce(target_resolution,'') || ']') from edges where kind='CALLS' and source_qualified like '%::$BENCH_NEW_DEF'")
echo "new def rows: $n; its CALLS: $c"
[ "$n" -gt 0 ] && echo "BENCH_PICKED_UP=true" || echo "BENCH_PICKED_UP=false"
# Risk-scored review of the uncommitted edit (detect-changes; informational, the workspace is reset after).
"$CRG" detect-changes --base HEAD --repo "$WS" > "$RAW/incr-detect-changes.json" 2>/dev/null || true
