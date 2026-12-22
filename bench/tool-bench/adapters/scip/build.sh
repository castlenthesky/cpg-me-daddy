#!/usr/bin/env bash
# Sourcegraph SCIP indexers: scip-typescript (BENCH_LANG=ts) or scip-python (py) -> <raw>/index.scip.
# Batch indexers with no cache, so every run is cold. Nothing is written into the workspace.
set -euo pipefail
WS=$(cd "$1" && pwd -P)   # real path: SCIP document paths are relative to it
mkdir -p "$2"; RAW=$(cd "$2" && pwd -P)
HERE=$(cd "$(dirname "$0")" && pwd)
TOOLS=${SCIP_TOOLS:-$HOME/projects/foss/_tool-bench/tools/scip}
export NODE_OPTIONS="--max-old-space-size=16000"
case "${BENCH_LANG:?}" in
  ts)
    projects=$(node "$HERE/ts-projects.mjs" "$WS" "$RAW" "$TOOLS")
    printf 'projects:\n%s\n' "$projects"
    set -f; IFS=$'\n'
    # shellcheck disable=SC2086
    exec "$TOOLS/node_modules/.bin/scip-typescript" index --cwd "$WS" --output "$RAW/index.scip" \
      --no-progress-bar $projects
    ;;
  py)
    # No venv: an empty environment file keeps scip-python from shelling out to pip and indexing
    # whatever the host interpreter has installed. Source roots (top-level dirs with no .py of their own holding a (namespace) package,
    # i.e. what an editable install of each workspace member would put on sys.path) go on
    # PYTHONPATH so absolute imports between workspace packages resolve. SCIP_PY_NO_SRC_ROOTS=1 skips.
    echo '[]' >"$RAW/environment.json"
    roots=()
    if [ -z "${SCIP_PY_NO_SRC_ROOTS:-}" ]; then
      for d in "$WS"/*/ "$WS"/*/src/; do
        d=${d%/}
        [ -d "$d" ] && [ ! -f "$d/__init__.py" ] || continue
        # a regular subpackage, or (when the dir has no .py of its own) a namespace package
        cands=("$d"/*/__init__.py)
        ls "$d"/*.py >/dev/null 2>&1 || cands+=("$d"/*/*.py)
        for p in "${cands[@]}"; do
          pkg=$(basename "$(dirname "$p")")
          [ -f "$p" ] && [[ $pkg =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && { roots+=("$d"); break; }
        done
      done
    fi
    PYTHONPATH=$(IFS=:; echo "${roots[*]:-}")
    export PYTHONPATH
    echo "PYTHONPATH=$PYTHONPATH"
    exec "$TOOLS/node_modules/.bin/scip-python" index --project-name "${BENCH_REPO:-ws}" --cwd "$WS" \
      --output "$RAW/index.scip" --environment "$RAW/environment.json" --quiet
    ;;
  *) echo "unknown BENCH_LANG=$BENCH_LANG" >&2; exit 2 ;;
esac
