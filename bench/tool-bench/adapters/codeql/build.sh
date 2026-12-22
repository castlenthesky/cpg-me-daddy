#!/usr/bin/env bash
# GitHub CodeQL: create a database (build-mode none, all cores), then run the adapter's export
# queries (defs, calls with resolved callees, imports, native counts) and decode them to CSV.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/common.sh"
rm -rf "$RAW/db" "$RAW/export" "$CACHES"
mkdir -p "$RAW/export"
"$CQ" version --format=terse > "$RAW/version.txt"
"$CQ" database create "$RAW/db" --language="$CQ_LANG" --source-root "$WS" --build-mode=none \
  --threads=0 --overwrite --common-caches="$CACHES"
"$CQ" database run-queries "$RAW/db" "$HERE/ql/$QDIR/" --threads=0 --common-caches="$CACHES" \
  --no-default-compilation-cache
for q in defs calls imports stats; do
  "$CQ" bqrs decode --format=csv --output="$RAW/export/$q.csv" "$RAW/db/results/$QPACK/$q.bqrs"
done
wc -l "$RAW"/export/*.csv
