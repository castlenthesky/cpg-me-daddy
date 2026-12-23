#!/usr/bin/env bash
# cpg-me-daddy: index + full graph read + analyze rules, through the real CLI code path.
set -euo pipefail
WS=$1 RAW=$2
CPG_REPO=$(cd "$(dirname "$0")/../../../.." && pwd)
# CPG_BENCH_CONFIG (optional): a cpg.config.yaml outside the workspace, passed as --config.
exec node --max-old-space-size=16000 "$CPG_REPO/bench/joern-diff/cpg-dump.mjs" "$CPG_REPO" "$WS" "$RAW" \
  ${CPG_BENCH_CONFIG:+-- --config "$CPG_BENCH_CONFIG"}
