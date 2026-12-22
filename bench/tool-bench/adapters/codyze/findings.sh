#!/usr/bin/env bash
# Codyze (11.0.6, the CPG repo's successor to Codyze v2/v3): `codyze compliance scan` with defaults.
# Requirements/queries only come from a project.codyze.kts (plus queries/, security-goals/) in the
# project dir; the workspaces have none and the bench adds no custom rules, so the scan translates
# the project and evaluates zero requirements. Its SARIF is kept as raw/findings.sarif.
# --sources is needed: without it (and without project.codyze.kts) the temporary project has no
# component sources and translates nothing.
set -euo pipefail
WS=$1 RAW=$2
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/env.sh"
# The default scan evaluates zero requirements (no project.codyze.kts): it would only
# repeat the full translation for no findings, so it is skipped; set CODYZE_SCAN_ALL=1 to run it anyway.
if [ "${CODYZE_SCAN_ALL:-0}" != 1 ]; then
  echo "codyze scan: skipped on $BENCH_REPO (0 default rules; CODYZE_SCAN_ALL=1 runs it)" >&2
  exit 0
fi
mkdir -p "$RAW/codyze-scan"
cd "$RAW/codyze-scan" # ScanCommand writes ./findings.json
"$CODYZE_JAVA" "${CODYZE_JVM_OPTS[@]}" -cp "$CODYZE_CP" de.fraunhofer.aisec.codyze.ApplicationKt \
  compliance scan --project-dir "$WS" --sources "$WS"
[ -s findings.json ] || { echo "codyze: scan wrote no SARIF" >&2; exit 2; }
mv findings.json "$RAW/findings.sarif"
cd "$RAW" && rmdir codyze-scan
python3 -I -c 'import json,sys; s=json.load(open(sys.argv[1])); r=s["runs"][0]; print("codyze scan: rules=%d results=%d" % (len(r["tool"]["driver"].get("rules") or []), len(r.get("results") or [])))' "$RAW/findings.sarif" >&2
