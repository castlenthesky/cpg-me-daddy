#!/usr/bin/env bash
# GitNexus built-in analyses over the built index, through its own MCP server (stdio, closed after):
# `check` (circular imports) and `explain` (taint findings; present only when built with --pdg).
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/env.sh"
node "$HERE/mcp-call.mjs" "$WS" \
  "[{\"name\":\"check\",\"arguments\":{\"repo\":\"$BENCH_REPO\"}},{\"name\":\"explain\",\"arguments\":{\"repo\":\"$BENCH_REPO\",\"limit\":200}}]" \
  >"$RAW/gnx-mcp-findings.json"
gnx_clean_ws
node -e 'const r=require(process.argv[1]).results;for(const[k,v]of Object.entries(r))console.log(k,v.isError?"ERROR":"ok",JSON.stringify(v.value).slice(0,200))' "$RAW/gnx-mcp-findings.json"
