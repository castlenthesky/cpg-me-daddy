# Shared settings for the codyze adapter scripts (sourced, not executed).
CODYZE_HOME=${CODYZE_HOME:-$HOME/projects/foss/_tool-bench/tools/codyze}
CODYZE_JAVA=${JAVA_HOME:-/opt/homebrew/opt/openjdk@21}/bin/java
CODYZE_CP="$CODYZE_HOME/dist/lib/*"
CODYZE_SITE=$CODYZE_HOME/venv/lib/python3.12/site-packages
# Python frontend: JEP native lib from the uv venv; PYTHONPATH so the embedded interpreter finds `jep`.
export CPG_JEP_LIBRARY=$CODYZE_SITE/jep/libjep.jnilib
export PYTHONPATH=$CODYZE_SITE
# cpg-neo4j's own launcher uses -Xss515m -Xmx8g; heap raised so the bigger repos fit.
CODYZE_JVM_OPTS=(-Dlog4j2.configurationFile="$(dirname "${BASH_SOURCE[0]}")/log4j2.xml" -Xss515m "-Xmx${CODYZE_XMX:-24g}" --enable-native-access=ALL-UNNAMED)
