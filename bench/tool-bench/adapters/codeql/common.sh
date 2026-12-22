# Sourced by build.sh / findings.sh / incr.sh. Sets CQ, CQ_LANG, QDIR, QPACK and enforces the license guard.
# shellcheck shell=bash
CODEQL_HOME=${CODEQL_HOME:-$HOME/projects/foss/_tool-bench/tools/codeql/codeql}
CQ=$CODEQL_HOME/codeql
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# License: the CodeQL CLI terms allow use on OSS / academic research only, so never analyze a
# private repo unless explicitly overridden. run.mjs sets BENCH_PRIVATE=0 for a repo listed in
# repos.tsv; unset counts as private.
if [[ "${BENCH_PRIVATE:-1}" != 0 && "${BENCH_ALLOW_LICENSE:-}" != 1 ]]; then
  echo "skipped: CodeQL license does not cover private repo without GHAS" >&2
  exit 65
fi

case "${BENCH_LANG:-}" in
  py) CQ_LANG=python QDIR=python ;;
  ts | js) CQ_LANG=javascript-typescript QDIR=javascript ;;
  *) echo "codeql adapter: unknown BENCH_LANG='${BENCH_LANG:-}'" >&2; exit 2 ;;
esac
QPACK=tool-bench/codeql-export-$QDIR
# Keep compiled query plans and any pack downloads inside the run (cold every build, nothing in ~/.codeql).
CACHES=$RAW/codeql-caches
