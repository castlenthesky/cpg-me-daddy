#!/usr/bin/env bash
# codebase-memory-mcp incremental: the graph from build.sh is in <raw>/cache. Apply the edit, then
# re-run index_repository: an existing valid DB routes to the incremental_manifest pipeline
# (src/pipeline/pipeline.c, file_hashes sha256/mtime/size), which re-extracts the changed file and its
# dependents (closure_repair), but declines to a full rebuild in the same call when the edit adds a
# definition name (incremental.closure_decline reason=added_definition_names), as the bench edit does.
# The CLI never registers the git-polling watcher (only MCP sessions/daemon do), so the re-index
# call is the cheapest deterministic trigger.
set -euo pipefail
WS=$1 RAW=$2
HERE=$(cd "$(dirname "$0")" && pwd)
source "$HERE/env.sh"
P=$(cat "$RAW/project.txt")
DB="$RAW/cache/$P.db"
[ -f "$DB" ] || { echo "no build state at $DB" >&2; exit 1; }
sh -c "$BENCH_EDIT_CMD"
rm -f "$RAW"/cache/logs/.worker-log-*
t0=$(now_ms)
# CBM_PROFILE keeps the index worker's private log (route + pass timings); ~zero overhead (profile.h).
CBM_PROFILE=1 CBM_PROFILE_DIR="$RAW/cache/logs" "$CBM_BIN" cli --quiet index_repository --repo-path "$WS" < /dev/null > "$RAW/index-incr.json"
t1=$(now_ms)
echo "BENCH_INCR_MS=$((t1 - t0))"
WLOG=$(ls "$RAW"/cache/logs/.worker-log-* 2>/dev/null | head -1 || true)
if [ -n "$WLOG" ]; then
  cp "$WLOG" "$RAW/incr-worker.log"
  grep -E 'pipeline.route|incremental\.(route|classify|done_delta|noop|closure_decline|force_full)' "$WLOG" || true
  # The last route wins: incremental_manifest can decline (e.g. reason=added_definition_names) and
  # force a full rebuild inside the same call.
  route=$(grep -oE 'pipeline.route path=[a-z_]+' "$WLOG" | tail -1 | sed 's/.*=//' || true)
  why=$(grep -oE 'incremental.closure_decline reason=[a-z_]+' "$WLOG" | head -1 | sed 's/.*=//' || true)
  [ "$route" = full ] && [ -n "$why" ] && route="full-fallback:$why"
  [ "$route" = incremental_manifest ] && grep -q 'incremental.noop' "$WLOG" && route="incremental-noop"
  pipe=$(grep -oE 'incremental.done_delta elapsed_ms=[0-9]+' "$WLOG" | sed 's/.*=//' || true)
  [ -n "$pipe" ] && echo "BENCH_INCR_PIPELINE_MS=$pipe (worker pipeline only; rest is daemon+worker start-up)"
  echo "BENCH_INCR_MODE=${route:-unknown}"
else
  echo "BENCH_INCR_MODE=reindex"
fi
n=$(sqlite3 -readonly "$DB" "select count(*) from nodes where name='$BENCH_NEW_DEF' and file_path='$BENCH_EDIT_FILE'" < /dev/null)
if [ "$n" -gt 0 ]; then echo "BENCH_PICKED_UP=true"; else echo "BENCH_PICKED_UP=false"; fi
