#!/usr/bin/env bash
# Materialize one scoped, test-free workspace per repo at its pinned commit, as a fresh one-commit
# git repo (several tools read git). Every tool is given exactly this directory.
#   Usage: prepare.sh [name...]     Env: BENCH_ROOT (default ~/projects/foss/_tool-bench)
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${BENCH_ROOT:-$HOME/projects/foss/_tool-bench}
mkdir -p "$ROOT/repos" "$ROOT/ws"
LISTS=("$HERE/repos.tsv")
[ -f "$HERE/repos.local.tsv" ] && LISTS+=("$HERE/repos.local.tsv")
grep -hv '^#' "${LISTS[@]}" | while IFS=$'\t' read -r name url commit scope _lang; do
  [ $# -eq 0 ] || [[ " $* " == *" $name "* ]] || continue
  src="$ROOT/repos/$name"; ws="$ROOT/ws/$name"
  [ -d "$src/.git" ] || git clone -q --filter=blob:none "$url" "$src"
  git -C "$src" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$src" fetch -q origin "$commit"
  rm -rf "$ws"; mkdir -p "$ws"
  # shellcheck disable=SC2086
  git -C "$src" archive "$commit" $scope | tar -x -C "$ws"
  # A single subpath scope becomes the workspace root.
  if [ "$scope" != "." ] && [ "$(echo $scope | wc -w)" -eq 1 ]; then
    tmp=$(mktemp -d); mv "$ws/$scope"/* "$ws/$scope"/.[!.]* "$tmp/" 2>/dev/null || true; rm -rf "$ws"; mv "$tmp" "$ws"
  fi
  # Strip tests and non-source noise identically for every tool.
  find "$ws" -type d \( -name tests -o -name test -o -name __tests__ -o -name __mocks__ -o -name node_modules -o -name dist -o -name e2e -o -name __snapshots__ -o -name fixtures -o -name .github \) -prune -exec rm -rf {} +
  find "$ws" -type f \( -name '*.test.*' -o -name '*.spec.*' -o -name 'test_*.py' -o -name '*_test.py' -o -name 'conftest.py' -o -name '*.d.ts' \) -delete
  ( cd "$ws" && git init -q && git add -A && git -c user.name=bench -c user.email=bench@localhost commit -q -m "snapshot $name@$commit" )
  files=$(cd "$ws" && git ls-files | grep -cE '\.(ts|tsx|js|jsx|mjs|cjs|py)$' || true)
  lines=$(cd "$ws" && git ls-files -z | grep -zE '\.(ts|tsx|js|jsx|mjs|cjs|py)$' | xargs -0 cat | wc -l | tr -d ' ')
  printf '%s\t%s\t%s files\t%s lines\t%s\n' "$name" "$commit" "$files" "$lines" "$ws"
  printf '{"name":"%s","commit":"%s","scope":"%s","files":%s,"lines":%s,"ws":"%s"}\n' "$name" "$commit" "$scope" "$files" "$lines" "$ws" > "$ws/../$name.json"
done
