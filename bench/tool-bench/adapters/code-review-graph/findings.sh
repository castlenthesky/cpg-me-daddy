#!/usr/bin/env bash
# Every analysis code-review-graph ships, default settings, on the graph build.sh left in <raw>.
# CLI: dead-code, large-functions, flows, communities, architecture, refactor suggest, wiki.
# Library (same functions as the MCP tools, without their 100-row caps): hub nodes, bridge nodes
# (betweenness), knowledge gaps (isolated, thin/single-file communities, untested hotspots,
# import cycles), surprising connections, suggested questions.
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
F="$RAW/findings"
mkdir -p "$F"
cd "$WS"
"$CRG" dead-code --json --limit 0 --repo "$WS" > "$F/dead-code.json"
for k in Function Class; do
  "$CRG" large-functions --kind $k --limit 1000000 --repo "$WS" > "$F/large-$k.json"
done
"$CRG" flows --limit 1000000 --repo "$WS" > "$F/flows.json"
"$CRG" communities --min-size 0 --repo "$WS" > "$F/communities.json"
"$CRG" architecture --repo "$WS" > "$F/architecture.json"
"$CRG" refactor suggest --repo "$WS" > "$F/refactor-suggest.json"
"$CRG" wiki --repo "$WS" > "$F/wiki.log" 2>&1 || echo "wiki failed (non-fatal)" >&2
"$PY" "$HERE/analyses.py" "$WS" "$CRG_DATA_DIR/graph.db" "$F/analyses.json"
