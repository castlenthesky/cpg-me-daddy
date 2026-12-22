#!/usr/bin/env bash
# codebase-memory-mcp built-in analyses, default settings: get_architecture (hotspots, Louvain
# clusters, layers, boundaries, cycles) and the two dead-code recipes its README documents
# (query_graph "no CALLS callers", search_graph max_degree=0 exclude_entry_points=true).
set -euo pipefail
WS=$1 RAW=$2
HERE=$(cd "$(dirname "$0")" && pwd)
source "$HERE/env.sh"
P=$(cat "$RAW/project.txt")
run() { echo "$2" | "$CBM_BIN" cli --quiet "$1" > "$3"; }
run get_architecture "{\"project\":\"$P\",\"aspects\":[\"all\",\"cycles\"],\"format\":\"json\"}" "$RAW/architecture.json"
for L in Function Method; do
  run query_graph "{\"project\":\"$P\",\"query\":\"MATCH (f:$L) WHERE NOT EXISTS { (f)<-[:CALLS]-() } RETURN f.name, f.file_path, f.start_line\",\"max_rows\":99998,\"format\":\"json\"}" "$RAW/dead-nocallers-$L.json"
  run search_graph "{\"project\":\"$P\",\"label\":\"$L\",\"max_degree\":0,\"exclude_entry_points\":true,\"limit\":100000,\"max_output_tokens\":4000000,\"format\":\"json\"}" "$RAW/dead-isolated-$L.json"
done
