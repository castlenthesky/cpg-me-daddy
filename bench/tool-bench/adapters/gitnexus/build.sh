#!/usr/bin/env bash
# GitNexus: cold `gitnexus analyze` (index in <raw>/index), then export the LadybugDB graph to JSONL.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
rm -rf "$RAW/index" "$RAW/home"
mkdir -p "$RAW/home"
echo "gitnexus $("$GNX" --version) flags: ${GNX_FLAGS[*]}"
# pino warnings (thousands of lines on big repos) go to a file; the summary stays on stdout.
"$GNX" analyze "${GNX_FLAGS[@]}" "$WS" 2>"$RAW/analyze.stderr.log"
gnx_clean_ws
node "$HERE/export.mjs" "$RAW/index/lbug" "$RAW"
"$GNX" --version >"$RAW/version.txt"
