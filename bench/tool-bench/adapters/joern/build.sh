#!/usr/bin/env bash
# Joern: joern-parse (frontend + default overlays incl. ossdataflow) -> cpg.bin, then export JSONL.
# Usage: build.sh <ws> <raw>
set -euo pipefail
WS=$(cd "$1" && pwd) RAW=$(mkdir -p "$2" && cd "$2" && pwd)
source "$(dirname "$0")/env.sh"
rm -rf "$RAW/cpg.bin" "$RAW/workspace"

# joern-parse applies the default overlays (base, controlflow, typerel, callgraph) and then
# OssDataFlow (DefaultOverlays.create), so REACHING_DEF edges exist; export.sc records the overlays.
"$JOERN_HOME/joern-parse" -J-Xmx"$JOERN_XMX" --language "$JOERN_LANG" "$WS" -o "$RAW/cpg.bin" \
  >"$RAW/joern-parse.log" 2>&1 || { tail -40 "$RAW/joern-parse.log" >&2; exit 1; }

# The console copies an imported graph into ./workspace; run from $RAW and drop the copy.
(cd "$RAW" && "$JOERN_HOME/joern" -J-Xmx"$JOERN_XMX" --script "$ADAPTER_DIR/export.sc" \
  --param cpgFile="$RAW/cpg.bin" --param outDir="$RAW") >"$RAW/joern-export.log" 2>&1 \
  || { tail -40 "$RAW/joern-export.log" >&2; exit 1; }
rm -rf "$RAW/workspace"
"$JOERN_HOME/joern" --version 2>/dev/null | tail -1 >"$RAW/joern-version.txt" || true
tail -1 "$RAW/joern-export.log"
