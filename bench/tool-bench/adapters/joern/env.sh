# Shared settings for the Joern adapter scripts (sourced, not executed).
JOERN_HOME=${JOERN_HOME:-$HOME/projects/foss/_tool-bench/tools/joern/joern-cli}
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@21}
export PATH=$JAVA_HOME/bin:$PATH
JOERN_XMX=${JOERN_XMX:-16g}
# joern-parse starts the language frontend in a second JVM that -J-Xmx does not reach; cap every JVM
# it starts, or the frontend sizes its heap from physical memory.
export JAVA_TOOL_OPTIONS="-Xmx$JOERN_XMX"
# Joern sends no telemetry (no network calls in console/ or the frontends' main paths).
ADAPTER_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
case "${BENCH_LANG:-ts}" in
  py) JOERN_LANG=pythonsrc ;;
  *) JOERN_LANG=jssrc ;;
esac
