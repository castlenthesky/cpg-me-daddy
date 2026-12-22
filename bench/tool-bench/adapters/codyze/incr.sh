#!/usr/bin/env bash
# No incremental mode: cpg-neo4j / codyze always re-translate the whole project (TranslationManager
# has no file-level cache or watch mode). The cpg-mcp server's keepLive + add-code path can append
# new code to a live in-memory project, but it does not re-translate an edited file and does not
# export, so it is not a like-for-like incremental update. Exit 64 -> the runner times a full rebuild.
exit 64
