#!/usr/bin/env bash
# One entry point for a benchmark run. Every step that gathers or derives data is a script with
# pinned inputs (pins.tsv) and fixed seeds, so two runs of the same stage on the same inputs give
# the same bytes. Grading is the one step done by people or model agents: the pipeline writes the
# grader briefs, then refuses to roll up until every sample is graded.
#
# Usage: pipeline.sh <stage> <date> [project...]
#   preflight  check tools, the cpg tree and every project's commit against pins.tsv
#   run        preflight, then build both graphs, compare and sample, one project at a time
#   grade      write grader briefs for every project with ungraded samples (_grading/<project>-NN.md)
#   audit      after grading: pick the blind second-grade sample and write its briefs
#   finalize   check every sample and audit sample is graded, then: audit compare, aggregate,
#              report pages (docs/evals), dashboard CSVs (<run>/_dashboard), run manifest
#   verify     recompute compare and sample from the stored raw graphs into a scratch dir and
#              check that the bytes match what the run holds
#   all        preflight + run + grade (then grade, run `audit`, grade again, run `finalize`)
#
# Env: RUNS_ROOT (default ~/projects/foss/_cpg-vs-joern/runs), FOSS_ROOT (default ~/projects/foss),
#      PIN_CHECKOUT=1 to move a clean project clone to its pinned commit instead of failing,
#      ALLOW_DIRTY=1 to run from a cpg tree with uncommitted changes (recorded in run.json).
set -euo pipefail
# C.UTF-8: byte-order sorting, but Java must still read non-ASCII file names (express has one).
export TZ=UTC LC_ALL=C.UTF-8

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
RUNS_ROOT=${RUNS_ROOT:-$HOME/projects/foss/_cpg-vs-joern/runs}
FOSS_ROOT=${FOSS_ROOT:-$HOME/projects/foss}
JOERN_HOME=${JOERN_HOME:-$HOME/tools/joern/joern-cli}
export JAVA_HOME=${JAVA_HOME:-$HOME/tools/jdk21}

STAGE=${1:?usage: pipeline.sh <stage> <date> [project...]}
DATE=${2:?usage: pipeline.sh <stage> <date> [project...]}
shift 2
ONLY=("$@")
RUN="$RUNS_ROOT/$DATE"

die() { echo "pipeline: $*" >&2; exit 1; }
pin() { awk -F'\t' -v k="$1" -v n="$2" '$1==k && $2==n {print $3}' "$HERE/pins.tsv"; }
wanted() { [ ${#ONLY[@]} -eq 0 ] && return 0; local p; for p in "${ONLY[@]}"; do [ "$p" = "$1" ] && return 0; done; return 1; }
# Projects of corpus.tsv, in file order: name dir sub
projects() { grep -v '^#' "$HERE/corpus.tsv" | awk -F'\t' 'NF>=4 {print $1"\t"$2"\t"$3}'; }

preflight() {
  local bad=0
  local jv; jv=$("$JOERN_HOME/joern" --version 2>/dev/null | tail -1)
  [ "$jv" = "$(pin tool joern)" ] || { echo "joern: have '$jv', pinned '$(pin tool joern)'"; bad=1; }
  local java; java=$("$JAVA_HOME/bin/java" -version 2>&1 | head -1 | sed -E 's/.*version "([0-9]+).*/\1/')
  [ "$java" = "$(pin tool java)" ] || { echo "java: have '$java', pinned '$(pin tool java)'"; bad=1; }
  local node; node=$(node -p 'process.versions.node.split(".")[0]')
  [ "$node" = "$(pin tool node)" ] || { echo "node: have '$node', pinned '$(pin tool node)'"; bad=1; }
  if [ -n "$(git -C "$REPO" status --porcelain -- packages apps)" ] && [ "${ALLOW_DIRTY:-0}" != 1 ]; then
    echo "cpg: uncommitted changes under packages/ or apps/ (set ALLOW_DIRTY=1 to run anyway)"; bad=1
  fi
  while IFS=$'\t' read -r name dir _sub; do
    wanted "$name" || continue
    local want; want=$(pin project "$name")
    [ -n "$want" ] || { echo "$name: no pin in pins.tsv"; bad=1; continue; }
    local have; have=$(git -C "$FOSS_ROOT/$dir" rev-parse HEAD 2>/dev/null || echo missing)
    if [ "$have" != "$want" ]; then
      if [ "${PIN_CHECKOUT:-0}" = 1 ] && [ -z "$(git -C "$FOSS_ROOT/$dir" status --porcelain)" ]; then
        git -C "$FOSS_ROOT/$dir" fetch -q origin "$want" 2>/dev/null || true
        git -C "$FOSS_ROOT/$dir" checkout -q --detach "$want" || { echo "$name: cannot check out $want"; bad=1; }
      else
        echo "$name: at ${have:0:12}, pinned ${want:0:12} (PIN_CHECKOUT=1 moves a clean clone)"; bad=1
      fi
    fi
  done < <(projects)
  [ $bad -eq 0 ] || die "preflight failed"
  echo "preflight ok: $(pin tool joern), java $(pin tool java), node $(pin tool node), cpg $(git -C "$REPO" rev-parse --short=12 HEAD)"
}

run_stage() {
  preflight
  mkdir -p "$RUN"
  cp "$HERE/corpus.tsv" "$HERE/pins.tsv" "$RUN/"
  local seed; seed=$(pin seed sample)
  while IFS=$'\t' read -r name dir sub; do
    wanted "$name" || continue
    local fargs; fargs=$(grep -v '^#' "$HERE/corpus.tsv" | awk -F'\t' -v n="$name" '$1==n {print $6}')
    JOERN_FRONTEND_ARGS="$fargs" "$HERE/run-project.sh" "$name" "$FOSS_ROOT/$dir/$sub" \
      "$(grep -v '^#' "$HERE/corpus.tsv" | awk -F'\t' -v n="$name" '$1==n {print $4}')" "$RUN"
    [ -f "$RUN/$name/cmp-summary.json" ] || die "$name: no comparison was written; see $RUN/$name/run.log"
    node "$HERE/sample.mjs" "$RUN/$name" "$FOSS_ROOT/$dir/$sub" 30 "$seed" >/dev/null
  done < <(projects)
}

# Lines in a jsonl file that hold a record.
records() { [ -f "$1" ] && grep -c '^{' "$1" || echo 0; }

grade_stage() {
  local any=0
  while IFS=$'\t' read -r name _dir _sub; do
    wanted "$name" || continue
    [ -d "$RUN/$name/samples" ] || continue
    if node "$HERE/grade-tasks.mjs" "$RUN" "$name" | grep -q .; then any=1; fi
  done < <(projects)
  [ $any -eq 1 ] && echo "briefs in $RUN/_grading: give each to one grader, then rerun this stage until none are written" \
    || echo "every sample is graded"
}

# Every samples/<bucket>.jsonl has a graded/<bucket>.jsonl with the same number of records.
check_graded() {
  local sub=$1 src=$2 missing=0
  while IFS=$'\t' read -r name _dir _sub; do
    wanted "$name" || continue
    [ -d "$RUN/$name/$src" ] || continue
    for s in "$RUN/$name/$src"/*.jsonl; do
      local b; b=$(basename "$s")
      local want; want=$(records "$s")
      local have; have=$(records "$RUN/$name/$sub/$b")
      [ "$want" = "$have" ] || { echo "$name/$sub/$b: $have of $want graded"; missing=1; }
    done
  done < <(projects)
  return $missing
}

audit_stage() {
  check_graded graded samples || die "grading is incomplete"
  node "$HERE/audit.mjs" pick "$RUN" 0.1 "${ONLY[@]}"
  echo "audit briefs in $RUN/_grading/audit-*.md: give each to a grader who has not seen graded/, then run finalize"
}

finalize_stage() {
  check_graded graded samples || die "grading is incomplete"
  check_graded audit-graded audit || die "the audit is incomplete"
  node "$HERE/audit.mjs" compare "$RUN"
  node "$HERE/aggregate.mjs" "$RUN"
  python3 -I "$HERE/reconcile-v2.py" "$RUN" >"$RUN/_report/reconcile.txt" || true
  node "$HERE/report.mjs" "$RUN" "$REPO/docs/evals"
  # Dashboard CSVs accumulate: start from the latest earlier run's, then replace this run's rows.
  local prev; prev=$(ls -d "$RUNS_ROOT"/*/_dashboard 2>/dev/null | grep -v "/$DATE/" | sort | tail -1 || true)
  mkdir -p "$RUN/_dashboard"
  [ -n "$prev" ] && cp "$prev"/*.csv "$RUN/_dashboard/"
  python3 -I "$HERE/dashboard-data.py" "$RUN" "$RUN/_dashboard" >/dev/null
  manifest
  echo "finalized: $RUN/_report, $RUN/_dashboard, docs/evals/*/$DATE"
}

# A manifest of what produced the run: pins, script hashes, and a hash of every derived file.
manifest() {
  {
    echo "# run $DATE  cpg $(git -C "$REPO" rev-parse HEAD)"
    echo "## pins"; if [ -f "$RUN/pins.tsv" ]; then cat "$RUN/pins.tsv"; else echo "# (run predates pins.tsv; current pins:)"; cat "$HERE/pins.tsv"; fi
    echo "## scripts (sha256)"; (cd "$HERE" && sha256sum *.mjs *.py *.sh *.sc corpus.tsv dashboard-gaps.csv GRADING.md)
    echo "## derived files (sha256)"
    (cd "$RUN" && find . -path ./_grading -prune -o \( -name 'cmp-*' -o -path '*/samples/*' -o -path './_dashboard/*' \) -type f -print0 | sort -z | xargs -0 sha256sum)
  } >"$RUN/MANIFEST.txt"
}

verify_stage() {
  local tmp; tmp=$(mktemp -d); local bad=0
  local seed; seed=$(pin seed sample)
  while IFS=$'\t' read -r name dir sub; do
    wanted "$name" || continue
    [ -f "$RUN/$name/cmp-summary.json" ] || continue
    mkdir -p "$tmp/$name"
    ln -s "$RUN/$name"/cpg-*.jsonl "$RUN/$name"/joern-*.jsonl "$RUN/$name"/joern-meta.json "$tmp/$name/" 2>/dev/null || true
    (cd "$tmp/$name" && node --max-old-space-size=16000 "$HERE/compare.mjs" . "$FOSS_ROOT/$dir/$sub" >/dev/null 2>&1)
    node "$HERE/sample.mjs" "$tmp/$name" "$FOSS_ROOT/$dir/$sub" 30 "$seed" >/dev/null
    for f in cmp-calls.jsonl cmp-methods.jsonl samples/index.json; do
      if cmp -s "$RUN/$name/$f" "$tmp/$name/$f"; then :; else echo "$name/$f differs"; bad=1; fi
    done
    for f in "$RUN/$name"/samples/*.jsonl; do
      cmp -s "$f" "$tmp/$name/samples/$(basename "$f")" || { echo "$name/samples/$(basename "$f") differs"; bad=1; }
    done
    echo "$name: checked"
  done < <(projects)
  rm -rf "$tmp"
  [ $bad -eq 0 ] && echo "verify ok: compare and sample reproduce byte for byte" || die "verify found differences"
}

case "$STAGE" in
  preflight) preflight ;;
  run) run_stage ;;
  grade) grade_stage ;;
  audit) audit_stage ;;
  finalize) finalize_stage ;;
  verify) verify_stage ;;
  all) run_stage; grade_stage ;;
  *) die "unknown stage $STAGE" ;;
esac
