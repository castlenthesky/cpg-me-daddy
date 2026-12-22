# Shared env for the codebase-memory-mcp adapter scripts. Source with RAW set.
CBM_BIN=${CBM_BIN:-$HOME/projects/foss/_tool-bench/tools/codebase-memory-mcp/bin/codebase-memory-mcp}
# All indexes, _config.db, activity.db and logs go under <raw>/cache, never ~/.cache.
export CBM_CACHE_DIR="$RAW/cache"
# Thin frontends default to warn; keep stderr small. (No telemetry exists in 0.13.0, and there is no
# production update-check provider: src/daemon/application.c.)
export CBM_LOG_LEVEL=${CBM_LOG_LEVEL:-warn}
# Never download anything (update URL points nowhere).
export CBM_DOWNLOAD_URL=http://127.0.0.1:9/
now_ms() { perl -MTime::HiRes=time -e 'printf "%d\n", time*1000'; }
