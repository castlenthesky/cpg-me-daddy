#!/usr/bin/env bash
# GitHub CodeQL: the default <lang>-security-and-quality suite to SARIF, plus the shipped
# per-function cyclomatic complexity metric query (decoded with entity locations).
set -euo pipefail
WS=$1 RAW=$2
source "$(dirname "$0")/common.sh"
[[ -d "$RAW/db" ]] || { echo "no database in $RAW/db: run build.sh first" >&2; exit 1; }
case $QDIR in
  python) SUITE=codeql/python-queries:codeql-suites/python-security-and-quality.qls
          CC=codeql/python-queries:Metrics/CyclomaticComplexity.ql ;;
  javascript) SUITE=codeql/javascript-queries:codeql-suites/javascript-security-and-quality.qls
          CC=codeql/javascript-queries:Metrics/FunCyclomaticComplexity.ql ;;
esac
"$CQ" database analyze "$RAW/db" "$SUITE" --format=sarif-latest --output="$RAW/findings.sarif" \
  --threads=0 --common-caches="$CACHES" --no-sarif-add-snippets
CCQ=${CC#*:}
"$CQ" database run-queries "$RAW/db" "$CC" --threads=0 --common-caches="$CACHES"
"$CQ" bqrs decode --format=json --entities=url,string --output="$RAW/cyclomatic.json" \
  "$RAW/db/results/${CC%%:*}/${CCQ%.ql}.bqrs"
ls -la "$RAW/findings.sarif" "$RAW/cyclomatic.json"
