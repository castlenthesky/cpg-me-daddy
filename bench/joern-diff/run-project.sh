#!/usr/bin/env bash
# Run cpg and Joern on one workspace, export both graphs, and compare them.
#
# Usage: run-project.sh <name> <workspace-dir> <joern-language> <runs-root>
#   joern-language: pythonsrc | jssrc
# Env: JOERN_HOME (default ~/tools/joern/joern-cli), JAVA_HOME (default ~/tools/jdk21),
#      JOERN_XMX (default 12g), CPG_REPO (default: this repo), CPG_ARGS (extra cpg analyze args),
#      JOERN_FRONTEND_ARGS (passed to the Joern frontend after --frontend-args, e.g. --ignore-dir-names tests)
#
#      STEPS (default "cpg joern compare"): the steps to run; "cpg" alone measures cpg again
#
# Writes <runs-root>/<name>/: cpg-*, joern-*, cmp-*, *.time (GNU time -v), *.mem.json, *.log, run.json.
# Each tool runs alone (never concurrently), so its memory and wall clock are its own.
# MEMORY is *.mem.json's peakMB: the most that the tool's whole process tree held at one moment, sampled by
# tree-mem.py in the same way for cpg (with ty) and for Joern (whose parse starts a second JVM). GNU time's
# "Maximum resident set size" stays in *.time and in run.json as maxRssMB: it is the largest single process.
set -uo pipefail

NAME=$1
WS=$(realpath "$2")
LANG_J=$3
OUT=$(realpath -m "$4")/$NAME
HERE=$(cd "$(dirname "$0")" && pwd)
CPG_REPO=${CPG_REPO:-$(cd "$HERE/../.." && pwd)}
JOERN_HOME=${JOERN_HOME:-$HOME/tools/joern/joern-cli}
export JAVA_HOME=${JAVA_HOME:-$HOME/tools/jdk21}
export PATH=$JAVA_HOME/bin:$PATH
JOERN_XMX=${JOERN_XMX:-12g}
# joern-parse starts the language frontend in a second JVM that -J-Xmx does not reach; cap every
# JVM it starts, or the frontend sizes its heap from physical memory (pydantic-ai: OOM at 20 GB).
export JAVA_TOOL_OPTIONS="-Xmx$JOERN_XMX ${JAVA_TOOL_OPTIONS:-}"
TOOL_TIMEOUT=${TOOL_TIMEOUT:-3600}  # seconds per tool step; exit 124 means it timed out
mkdir -p "$OUT"
STEPS=" ${STEPS:-cpg joern compare} "
wants() { [[ "$STEPS" == *" $1 "* ]]; }
# measured <step> <command...>: wall and CPU time to <step>.time, the memory of the tree to <step>.mem.json
measured() {
  local step=$1; shift
  python3 -I "$HERE/tree-mem.py" "$OUT/$step.mem.json" /usr/bin/time -v -o "$OUT/$step.time" timeout "$TOOL_TIMEOUT" "$@"
}

stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { echo "[$(stamp)] $NAME: $*" | tee -a "$OUT/run.log"; }

log "workspace $WS ($LANG_J) -> $OUT"

CPG_EXIT=-1
if wants cpg; then
log "cpg: index + analyze + dump"
measured cpg \
  node --max-semi-space-size=4 --max-old-space-size=16000 "$HERE/cpg-dump.mjs" "$CPG_REPO" "$WS" "$OUT" -- ${CPG_ARGS:-} >"$OUT/cpg.log" 2>&1
CPG_EXIT=$?
log "cpg exit $CPG_EXIT"
fi

# JOERN_FROM=<earlier run root>: reuse that run's Joern output for this project when the project's
# commit and the Joern version are unchanged (Joern is deterministic on the same input); saves hours.
JOERN_REUSED=0
JP_EXIT=-1
JE_EXIT=-1
if wants joern && [ -n "${JOERN_FROM:-}" ] && [ -f "$JOERN_FROM/$NAME/run.json" ] && [ -f "$JOERN_FROM/$NAME/joern-calls.jsonl" ]; then
  PREV_COMMIT=$(jq -r '.commit // empty' "$JOERN_FROM/$NAME/run.json")
  PREV_JOERN=$(jq -r '.joern.version // empty' "$JOERN_FROM/$NAME/run.json")
  NOW_COMMIT=$(git -C "$WS" rev-parse HEAD 2>/dev/null)
  NOW_JOERN=$("$JOERN_HOME/joern" --version 2>/dev/null | tail -1)
  if [ -n "$PREV_COMMIT" ] && [ "$PREV_COMMIT" = "$NOW_COMMIT" ] && { [ -z "$PREV_JOERN" ] || [ "$PREV_JOERN" = "$NOW_JOERN" ] || [ "${JOERN_FROM_TRUST_VERSION:-0}" = 1 ]; }; then
    # A run from before tree-mem.py has no joern-*.mem.json, and an older one of $OUT's own is not its.
    rm -f "$OUT"/joern-*.mem.json
    cp "$JOERN_FROM/$NAME"/joern-* "$OUT/" && JOERN_REUSED=1
    log "joern: reused from $JOERN_FROM/$NAME (commit $NOW_COMMIT)"
  else
    log "joern: not reused (commit $PREV_COMMIT vs $NOW_COMMIT, joern '$PREV_JOERN' vs '$NOW_JOERN')"
  fi
fi
if [ "$JOERN_REUSED" = 1 ]; then JP_EXIT=0; JE_EXIT=0; elif wants joern; then
log "joern: parse"
measured joern-parse \
  "$JOERN_HOME/joern-parse" -J-Xmx"$JOERN_XMX" --language "$LANG_J" "$WS" -o "$OUT/joern.cpg.bin" \
    ${JOERN_FRONTEND_ARGS:+--frontend-args $JOERN_FRONTEND_ARGS} \
  >"$OUT/joern-parse.log" 2>&1
JP_EXIT=$?
log "joern-parse exit $JP_EXIT"

if [ "$JP_EXIT" -eq 0 ] && [ -f "$OUT/joern.cpg.bin" ]; then
  log "joern: export"
  # joern copies the imported graph into ./workspace/; run it from $OUT so that copy lands with the
  # run (and is removed below) instead of in the caller's directory.
  (cd "$OUT" && measured joern-export \
    "$JOERN_HOME/joern" -J-Xmx"$JOERN_XMX" --script "$HERE/joern-export.sc" \
    --param cpgFile="$OUT/joern.cpg.bin" --param outDir="$OUT" >"$OUT/joern-export.log" 2>&1)
  JE_EXIT=$?
  rm -rf "$OUT/workspace"
  log "joern export exit $JE_EXIT"
fi
fi

CMP_EXIT=-1
if wants compare && [ "$CPG_EXIT" -eq 0 ] && [ "$JE_EXIT" -eq 0 ]; then
  log "compare"
  /usr/bin/time -v -o "$OUT/compare.time" \
    node --max-old-space-size=16000 "$HERE/compare.mjs" "$OUT" "$WS" >"$OUT/compare.log" 2>&1
  CMP_EXIT=$?
  log "compare exit $CMP_EXIT: $(tail -1 "$OUT/compare.log")"
fi

# The parsed CPG binary is large and reproducible from the pinned commit; keep it only on request.
[ "${KEEP_CPG_BIN:-0}" = 1 ] || rm -f "$OUT/joern.cpg.bin"

node "$HERE/manifest.mjs" "$OUT" "$NAME" "$WS" "$LANG_J" "$CPG_REPO" "$JOERN_HOME" \
  "$CPG_EXIT" "$JP_EXIT" "$JE_EXIT" "$CMP_EXIT" "$JOERN_XMX"
log "done"
