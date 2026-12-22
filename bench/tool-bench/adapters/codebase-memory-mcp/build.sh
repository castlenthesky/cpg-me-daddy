#!/usr/bin/env bash
# codebase-memory-mcp: cold one-shot CLI index into <raw>/cache, then exit.
# `cli index_repository` starts a session daemon (child of this process) and a supervised index
# worker (child of the daemon); both exit before the command returns, so the runner sees them.
set -euo pipefail
WS=$1 RAW=$2
HERE=$(cd "$(dirname "$0")" && pwd)
source "$HERE/env.sh"
rm -rf "$RAW/cache"
mkdir -p "$RAW/cache" && chmod 700 "$RAW/cache"
"$CBM_BIN" --version > "$RAW/version.txt"
"$CBM_BIN" cli --quiet index_repository --repo-path "$WS" < /dev/null > "$RAW/index.json"
PROJECT=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).project' "$RAW/index.json")
echo "$PROJECT" > "$RAW/project.txt"
echo "{\"project\":\"$PROJECT\",\"format\":\"json\"}" | "$CBM_BIN" cli --quiet get_graph_schema > "$RAW/schema.json"
