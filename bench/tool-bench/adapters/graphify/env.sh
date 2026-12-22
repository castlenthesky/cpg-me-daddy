# Shared environment for the graphify adapter (sourced). Local AST path only: no LLM backend,
# no API keys, output kept under <raw>, never inside the workspace.
GFY_HOME=${GFY_HOME:-$HOME/projects/foss/_tool-bench/tools/graphify}
GFY=$GFY_HOME/.venv/bin/graphify
GFY_PY=$GFY_HOME/.venv/bin/python
unset ANTHROPIC_API_KEY ANTHROPIC_BASE_URL OPENAI_API_KEY OPENAI_BASE_URL GEMINI_API_KEY GOOGLE_API_KEY \
  MOONSHOT_API_KEY DEEPSEEK_API_KEY OLLAMA_BASE_URL AWS_PROFILE AWS_ACCESS_KEY_ID GRAPHIFY_QUERY_LOG \
  GRAPHIFY_QUERY_LOG_ENABLE
export GRAPHIFY_BACKEND=none          # refuse every LLM step (cli.py: backend_disabled_by_env)
export GRAPHIFY_NO_TIPS=1
export GRAPHIFY_NO_AUTO_REFRESH=1
export GRAPHIFY_QUERY_LOG_DISABLE=1
export PYTHONHASHSEED=0
