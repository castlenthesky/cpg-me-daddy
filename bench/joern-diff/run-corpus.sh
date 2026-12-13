#!/usr/bin/env bash
# Run every project in corpus.tsv, one at a time, into <runs-root>/<date>/.
# Prefer pipeline.sh, which checks pins.tsv first and runs every later stage too.
# Usage: run-corpus.sh [runs-root=~/projects/foss/_cpg-vs-joern/runs] [date=today UTC] [only-name...]
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${1:-$HOME/projects/foss/_cpg-vs-joern/runs}
DATE=${2:-$(date -u +%Y-%m-%d)}
shift 2 2>/dev/null || shift $#
ONLY=" $* "
OUT=$ROOT/$DATE
mkdir -p "$OUT"
cp "$HERE/corpus.tsv" "$OUT/corpus.tsv"
grep -v '^#' "$HERE/corpus.tsv" | while IFS=$'\t' read -r name dir sub lang _why fargs; do
  [ -z "$name" ] && continue
  if [ "$ONLY" != "  " ] && [[ "$ONLY" != *" $name "* ]]; then continue; fi
  JOERN_FRONTEND_ARGS="${fargs:-}" "$HERE/run-project.sh" "$name" "$HOME/projects/foss/$dir/$sub" "$lang" "$OUT"
  node "$HERE/sample.mjs" "$OUT/$name" "$HOME/projects/foss/$dir/$sub" >/dev/null 2>&1 || true
done
echo "corpus done: $OUT"
