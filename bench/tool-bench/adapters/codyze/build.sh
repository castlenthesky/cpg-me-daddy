#!/usr/bin/env bash
# Fraunhofer AISEC CPG 11.0.6 (cpg-neo4j app, Maven Central jars): translate <ws> with all default
# passes (+ CDG/PDG, as the app registers them) and export nodes+edges as JSON. No Neo4j is started.
set -euo pipefail
WS=$1 RAW=$2
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/env.sh"
mkdir -p "$RAW"
# Python module names are computed from the path below the component root. A monorepo whose
# sub-projects each carry a pyproject.toml (pydantic-ai: pydantic_graph/pydantic_graph/...) gets one
# software component per sub-project (-S name=dir), the way a user would set up the project;
# otherwise the whole workspace is one auto-detected project.
inputs=("$WS")
if [ "${BENCH_LANG:-}" = py ]; then
  comps=()
  for d in "$WS"/*/; do
    d=${d%/}
    [ -f "$d/pyproject.toml" ] && comps+=(-S "$(basename "$d")=$d")
  done
  [ ${#comps[@]} -gt 0 ] && inputs=("${comps[@]}")
fi
"$CODYZE_JAVA" "${CODYZE_JVM_OPTS[@]}" -cp "$CODYZE_CP" de.fraunhofer.aisec.cpg_vis_neo4j.ApplicationKt \
  --no-neo4j --export-json "$RAW/cpg.json" --benchmark-json "$RAW/benchmark.json" "${inputs[@]}"
[ -s "$RAW/cpg.json" ] || { echo "codyze: no JSON export produced" >&2; exit 2; }
case ${BENCH_LANG:-} in ts) ext='\.(ts|tsx|js|jsx|mjs|cjs)"' ;; py) ext='\.py"' ;; *) ext='"' ;; esac
tus=$(grep -oE '"artifact":"file:[^"]*'"$ext" "$RAW/cpg.json" | sort -u | wc -l | tr -d ' ')
echo "codyze: export has nodes from $tus distinct ${BENCH_LANG:-?} source files" >&2
if [ "$tus" -eq 0 ]; then
  echo "codyze: the ${BENCH_LANG:-?} frontend produced no translation units for $WS" >&2
  exit 3
fi
