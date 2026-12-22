#!/usr/bin/env python3
"""Run code-review-graph's graph analyses (analysis.py) without the MCP's 100-row caps.

These are the same functions the MCP tools get_hub_nodes / get_bridge_nodes /
get_knowledge_gaps / get_surprising_connections / get_suggested_questions wrap; the MCP
wrappers only slice the full ranking to <=100 (50 per gap category). Run with the tool's venv
python. Usage: analyses.py <repo> <db> <out.json>
"""
import json
import sys
from pathlib import Path

from code_review_graph import analysis
from code_review_graph.graph import GraphStore

repo, db, out = sys.argv[1:]
ALL = 10**9
store = GraphStore(Path(db))
try:
    res = {
        "hub_nodes": analysis.find_hub_nodes(store, top_n=ALL),
        "bridge_nodes": analysis.find_bridge_nodes(store, top_n=ALL),
        "knowledge_gaps": analysis.find_knowledge_gaps(store, repo_root=Path(repo)),
        "surprising_connections": analysis.find_surprising_connections(store, top_n=ALL),
        "suggested_questions": analysis.generate_suggested_questions(store),
    }
finally:
    store.close()
with open(out, "w") as f:
    json.dump(res, f, indent=1, default=str)
print({k: len(v) for k, v in res.items()})
