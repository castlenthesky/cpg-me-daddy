#!/usr/bin/env bash
# cpg watch: index, wait for ready, apply the edit, time edit -> the batch that carries the file.
set -euo pipefail
exec node "$(dirname "$0")/watch-incr.mjs" "$@"
