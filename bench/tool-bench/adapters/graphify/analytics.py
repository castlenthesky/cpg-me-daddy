"""Run graphify's own analyses on a built graph.json and write them as one JSON file.

Uses the library functions the rebuild path (graphify.watch._rebuild_code) calls before it
writes GRAPH_REPORT.md: cluster.score_all, analyze.god_nodes, analyze.surprising_connections,
analyze.suggest_questions. Communities and their names are the ones stored on graph.json nodes
by that rebuild (Leiden via graspologic_native); nothing is re-clustered here.

usage: analytics.py <graph.json> <out.json>
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

from networkx.readwrite import json_graph

from graphify.analyze import god_nodes, suggest_questions, surprising_connections
from graphify.cluster import score_all
from graphify.paths import consumed, read_graph_json

graph_path, out_path = Path(sys.argv[1]), Path(sys.argv[2])
raw = read_graph_json(graph_path)
directed = bool(raw.get("directed"))
raw = dict(raw, nodes=consumed(raw["nodes"]), links=consumed(raw["links"]))
# Same graph type the rebuild analysed (graph.json records directed=false for the default build).
G = json_graph.node_link_graph(raw, edges="links")

communities: dict[int, list[str]] = defaultdict(list)
labels: dict[int, str] = {}
for nid, attrs in G.nodes(data=True):
    c = attrs.get("community")
    if c is None:
        continue
    communities[int(c)].append(nid)
    if attrs.get("community_name"):
        labels.setdefault(int(c), attrs["community_name"])
communities = {k: sorted(v) for k, v in sorted(communities.items())}

cohesion = score_all(G, communities)
gods = god_nodes(G)
surprises = surprising_connections(G, communities)
questions = suggest_questions(G, communities, labels)


def node_ref(nid):
    a = G.nodes.get(nid, {})
    return {
        "id": nid,
        "label": a.get("label"),
        "file": a.get("source_file"),
        "loc": a.get("source_location"),
    }


out = {
    "graphDirected": directed,
    "nodes": G.number_of_nodes(),
    "edges": G.number_of_edges(),
    "communities": {
        str(k): {"size": len(v), "label": labels.get(k), "cohesion": cohesion.get(k)}
        for k, v in communities.items()
    },
    "gods": [dict(g, ref=node_ref(g.get("id"))) for g in gods],
    "surprises": surprises,
    "questions": questions,
}
out_path.write_text(json.dumps(out, indent=1, default=str), encoding="utf-8")
print(
    f"analytics: {len(communities)} communities, {len(gods)} god nodes, "
    f"{len(surprises)} surprises, {len(questions)} questions"
)
