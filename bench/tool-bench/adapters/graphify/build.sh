#!/usr/bin/env bash
# graphify: cold full build of the code graph through `graphify update <ws>` (the documented
# "no LLM needed" path: detect -> tree-sitter AST extract -> cross-file resolve -> build NetworkX
# graph -> Leiden communities -> cohesion/god nodes/surprises/questions -> graph.json, graph.html,
# GRAPH_REPORT.md). Output goes to <raw>/graphify-out via GRAPHIFY_OUT.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
export GRAPHIFY_OUT="$RAW/graphify-out"
rm -rf "$GRAPHIFY_OUT"
"$GFY" --version
exec "$GFY" update "$WS"
