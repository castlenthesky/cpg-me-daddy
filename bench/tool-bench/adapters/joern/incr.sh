#!/usr/bin/env bash
# Joern has no incremental CPG update from source changes: joern-parse rebuilds the whole CPG
# (its options are --language/--output/--namespaces/--nooverlays/--overlaysonly/--max-num-def; no
# incremental, watch or update flag), and the console's importCode/workspace re-imports a project
# from scratch. Verified against `joern-parse --help` for 4.0.707 (logged below). Exit 64 so the
# runner times a full rebuild; BENCH_EDIT_CMD is deliberately not run.
set -uo pipefail
source "$(dirname "$0")/env.sh"
help=$("$JOERN_HOME/joern-parse" --help 2>&1)
echo "$help"
if echo "$help" | grep -qiE 'incremental|watch|update'; then
  echo "joern-parse --help mentions an incremental/update option: revisit incr.sh" >&2
  exit 1
fi
echo "BENCH_INCR_MODE=none"
exit 64
