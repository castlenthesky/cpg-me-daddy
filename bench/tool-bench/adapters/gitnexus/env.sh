# Shared env for the GitNexus adapter scripts (sourced, not executed).
# License guard: GitNexus is PolyForm Noncommercial; never run it on private code. run.mjs sets
# BENCH_PRIVATE=0 for a repo listed in repos.tsv; unset counts as private.
if [ "${BENCH_PRIVATE:-1}" != "0" ] && [ "${BENCH_ALLOW_LICENSE:-}" != "1" ]; then
  echo "skipped: PolyForm-Noncommercial license; private repo" >&2
  exit 65
fi
WS=$(cd "$WS" && pwd) RAW=$(mkdir -p "$RAW" && cd "$RAW" && pwd)
GNX_TOOL_DIR=${GNX_TOOL_DIR:-$HOME/projects/foss/_tool-bench/tools/gitnexus}
GNX="$GNX_TOOL_DIR/node_modules/.bin/gitnexus"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# Telemetry / network off: scarf install analytics, update notifier, LadybugDB extension download
# (the FTS extension is fetched from extension.ladybugdb.com otherwise; BM25 search is then off).
export SCARF_ANALYTICS=false DO_NOT_TRACK=1 GITNEXUS_NO_UPDATE_NOTIFIER=1 NO_UPDATE_NOTIFIER=1
export GITNEXUS_LBUG_EXTENSION_INSTALL=never
# No LLM / remote embeddings: never hand it keys, never pass --embeddings.
unset OPENAI_API_KEY GITNEXUS_API_KEY MINIMAX_API_KEY GITNEXUS_EMBEDDING_API_KEY GITNEXUS_LLM_BASE_URL GITNEXUS_EMBEDDING_URL
# Keep every byte of tool state under <raw>: index (+ parse cache) and the global registry.
export GITNEXUS_HOME="$RAW/home" GITNEXUS_STORAGE_PATH="$RAW/index" GITNEXUS_TOOL_DIR="$GNX_TOOL_DIR"
# --pdg: opt-in CFG/CDG/REACHING_DEF + taint layer. Set GNX_PDG=0 for the tool's plain default.
GNX_FLAGS=(--index-only --skip-git --name "${BENCH_REPO:-ws}")
[ "${GNX_PDG:-1}" = "1" ] && GNX_FLAGS+=(--pdg)
# Remove anything the tool may have left in the workspace (it should write nothing there).
gnx_clean_ws() { rm -rf "$WS/.gitnexus" "$WS/.claude/skills/gitnexus"* "$WS/.agents/skills/gitnexus"* 2>/dev/null || true; }
