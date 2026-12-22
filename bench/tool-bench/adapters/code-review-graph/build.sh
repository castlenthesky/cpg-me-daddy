#!/usr/bin/env bash
# code-review-graph: cold full build (parse + postprocess: flows, communities, FTS) into <raw>/crg.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
rm -rf "$CRG_DATA_DIR" "$CRG_HOME" "$WS/.code-review-graph" "$WS/.code-review-graph.db"
"$CRG" build --repo "$WS"
"$CRG" status --json --repo "$WS" > "$RAW/status.json"
"$CRG" --version > "$RAW/version.txt"
