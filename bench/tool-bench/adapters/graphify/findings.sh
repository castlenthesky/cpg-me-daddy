#!/usr/bin/env bash
# graphify analyses on the built graph: god nodes, surprising connections, community cohesion,
# suggested questions (graphify.analyze / graphify.cluster library calls, the same ones the
# rebuild uses for GRAPH_REPORT.md) and import cycles (`graphify cycles --json`).
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
export GRAPHIFY_OUT="$RAW/graphify-out"
G="$GRAPHIFY_OUT/graph.json"
"$GFY_PY" -I "$(dirname "$0")/analytics.py" "$G" "$RAW/analysis.json"
"$GFY" god-nodes --json --top 10 --graph "$G" > "$RAW/god-nodes.json"
"$GFY" cycles --json --graph "$G" > "$RAW/cycles.json"
echo "wrote $RAW/analysis.json god-nodes.json cycles.json"
