#!/usr/bin/env bash
# GitHub CodeQL incremental: the CLI's *experimental* overlay databases ("[Wizards only!] ... do not
# use" in `codeql database create --help -vv`; codeql-action uses them for PR analysis). Steps:
#   untimed setup: create an overlay-base database (--overlay-base), run the export queries on it
#                  with --cache-at-frontier, copy it to the overlay dir (stands in for the action's
#                  cache restore)
#   edit:          run BENCH_EDIT_CMD
#   timed:         `database create --overlay-changes` with the edited file, re-run the export
#                  queries, decode -> BENCH_INCR_MS
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/common.sh"
I=$RAW/incr
rm -rf "$I"
mkdir -p "$I/export"
"$CQ" database create "$I/base" --language="$CQ_LANG" --source-root "$WS" --build-mode=none \
  --threads=0 --overwrite --overlay-base --common-caches="$CACHES"
"$CQ" database run-queries "$I/base" "$HERE/ql/$QDIR/" --threads=0 --common-caches="$CACHES" \
  --cache-at-frontier
cp -R "$I/base" "$I/overlay"

sh -c "$BENCH_EDIT_CMD"
t0=$(node -e 'console.log(Date.now())')
printf '{"changes":["%s"]}\n' "$BENCH_EDIT_FILE" > "$I/changes.json"
"$CQ" database create "$I/overlay" --language="$CQ_LANG" --source-root "$WS" --build-mode=none \
  --threads=0 --overlay-changes="$I/changes.json" --common-caches="$CACHES"
"$CQ" database run-queries "$I/overlay" "$HERE/ql/$QDIR/" --threads=0 --common-caches="$CACHES"
for q in defs calls; do
  "$CQ" bqrs decode --format=csv --output="$I/export/$q.csv" "$I/overlay/results/$QPACK/$q.bqrs"
done
t1=$(node -e 'console.log(Date.now())')
echo "BENCH_INCR_MODE=overlay-experimental"
echo "BENCH_INCR_MS=$((t1 - t0))"
if grep -q "\"$BENCH_NEW_DEF\"" "$I/export/defs.csv"; then echo BENCH_PICKED_UP=true; else echo BENCH_PICKED_UP=false; fi
