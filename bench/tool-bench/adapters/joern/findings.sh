#!/usr/bin/env bash
# Joern analyses on the cpg.bin build.sh wrote: default joern-scan query bundle, the custom taint pass,
# and cyclomatic complexity (analyze.sc documents each).
# Usage: findings.sh <ws> <raw>
set -euo pipefail
RAW=$(cd "$2" && pwd)
source "$(dirname "$0")/env.sh"
[ -f "$RAW/cpg.bin" ] || { echo "no $RAW/cpg.bin: run build.sh first" >&2; exit 1; }
(cd "$RAW" && "$JOERN_HOME/joern" -J-Xmx"$JOERN_XMX" --script "$ADAPTER_DIR/analyze.sc" \
  --param cpgFile="$RAW/cpg.bin" --param outDir="$RAW" --param lang="${BENCH_LANG:-ts}") \
  >"$RAW/joern-analyze.log" 2>&1 || { tail -60 "$RAW/joern-analyze.log" >&2; exit 1; }
rm -rf "$RAW/workspace"
tail -1 "$RAW/joern-analyze.log"
