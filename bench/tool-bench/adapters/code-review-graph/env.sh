# Sourced by the adapter scripts. Keeps the graph DB and all per-user state out of the workspace
# and out of $HOME: CRG_DATA_DIR puts graph.db under <raw>, CRG_HOME the registry/logs.
T=${CRG_TOOL_DIR:-$HOME/projects/foss/_tool-bench/tools/code-review-graph}
CRG="$T/.venv/bin/code-review-graph"
PY="$T/.venv/bin/python"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export CRG_DATA_DIR="$RAW/crg" CRG_HOME="$RAW/crg-home"
# No telemetry exists in 2.4.0.1 (checked: no analytics/HTTP client outside embeddings.py).
# Embeddings stay off (default); the opt-in context-savings log stays off.
export CRG_CONTEXT_HISTORY=0 CRG_ACCEPT_CLOUD_EMBEDDINGS=0 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
