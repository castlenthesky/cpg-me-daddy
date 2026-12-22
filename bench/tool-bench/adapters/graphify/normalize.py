#!/usr/bin/env python3
"""graphify graph.json (+ analysis.json, cycles.json from findings.sh) -> tool-bench schema.

usage: normalize.py <ws> <raw> <norm>
Pure stdlib; reads only files under <raw>.
"""

import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ws, raw, norm = (Path(a) for a in sys.argv[1:4])
out_dir = raw / "graphify-out"
g = json.loads((out_dir / "graph.json").read_text(encoding="utf-8"))
nodes = {n["id"]: n for n in g["nodes"]}
links = g.get("links") or g.get("edges") or []

SRC_EXT = (".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".py", ".pyi")


def loc_line(loc):
    m = re.match(r"L(\d+)", str(loc or ""))
    return int(m.group(1)) if m else None


def is_file_label(label, source_file):
    # graphify.build._is_file_node_label: basename, or a directory-qualified suffix (#2032).
    if not label or not source_file:
        return False
    sf = str(source_file).replace("\\", "/")
    if label == sf.rsplit("/", 1)[-1]:
        return True
    return "/" in label and (sf == label or sf.endswith("/" + label))


def def_kind(n):
    """Map a graphify node to a schema def kind, or None when it is not a callable/type def."""
    sf = n.get("source_file") or ""
    if n.get("file_type") != "code" or not sf.endswith(SRC_EXT):
        return None
    label = n.get("label") or ""
    if is_file_label(label, sf):
        return "module"
    if n.get("_callable_class"):
        return "class"  # graphify lumps class/interface/type alias/enum together
    if label.startswith(".") and label.endswith("()"):
        return "method"
    if label.endswith("()"):
        return "function"
    return None  # variables/constants, docstrings, rationale text


def short(label):
    s = label or ""
    if s.startswith("."):
        s = s[1:]
    if s.endswith("()"):
        s = s[:-2]
    return s


# ---- defs -----------------------------------------------------------------------------------
defs, def_key = [], {}
derived = Counter()
for nid, n in nodes.items():
    k = def_kind(n)
    derived[k or ("other-code" if n.get("file_type") == "code" else "non-code")] += 1
    if not k:
        continue
    line = 1 if k == "module" else loc_line(n.get("source_location"))
    if line is None:
        continue
    d = {"kind": k, "name": n["label"] if k == "module" else short(n["label"]), "file": n["source_file"], "line": line}
    defs.append(d)
    def_key[nid] = f"{d['file']}:{line}"


# ---- calls ----------------------------------------------------------------------------------
def sites_of(primary, rel_file):
    """The edge's own site plus every folded also_seen site (same relation, same endpoints)."""
    out = [primary] + [s for s in (primary.get("also_seen") or []) if isinstance(s, dict)]
    seen, res = set(), []
    for s in out:
        key = (s.get("source_file") or rel_file, s.get("source_location"))
        if key in seen:
            continue
        seen.add(key)
        res.append(s)
    return res


calls = []
siteless = 0


def emit_calls(caller_id, callee_id, site_holder, relation, edge):
    global siteless
    caller, callee = nodes.get(caller_id, {}), nodes.get(callee_id, {})
    tkey = def_key.get(callee_id)
    for s in sites_of(site_holder, caller.get("source_file")):
        rec = {
            "file": s.get("source_file") or caller.get("source_file"),
            "line": loc_line(s.get("source_location")),
            "name": short(callee.get("label")),
        }
        if caller_id in def_key:
            rec["caller"] = def_key[caller_id]
        rec["targets"] = [tkey] if tkey else []
        if not tkey:
            rec["external"] = True
        if rec["line"] is None:
            rec["line"] = loc_line(caller.get("source_location")) or 1
            rec["siteless"] = True
            siteless += 1
        conf = s.get("confidence") or edge.get("confidence")
        if conf:
            rec["confidence"] = conf
        if relation != "calls":
            rec["relation"] = relation
        calls.append(rec)


for e in links:
    rel = e.get("relation")
    if rel not in ("calls", "indirect_call"):
        continue
    emit_calls(e["source"], e["target"], e, rel, e)
    # A mutual-call pair collapses to one undirected edge; the dropped direction's sites are
    # stamped on it as reverse_call (graphify build.py #5944).
    rc = e.get("reverse_call")
    if isinstance(rc, dict):
        emit_calls(e["target"], e["source"], rc, rel, e)

# ---- imports --------------------------------------------------------------------------------
imports = []
for e in links:
    rel = e.get("relation")
    if rel not in ("imports_from", "re_exports"):
        continue
    s, t = nodes.get(e["source"], {}), nodes.get(e["target"], {})
    if def_kind(s) != "module":
        continue
    tf = t.get("source_file") or ""
    rec = {"file": s["source_file"], "line": loc_line(e.get("source_location"))}
    if t.get("file_type") == "code" and tf and is_file_label(t.get("label"), tf):
        rec["module"] = tf  # graphify keeps the resolved file, not the specifier as written
        rec["target"] = tf
    else:
        rec["module"] = t.get("label") or e["target"]  # mangled id-style label, e.g. ref_node_path
        rec["unresolved"] = True
    rec["specifierAsWritten"] = False
    if rel == "re_exports":
        rec["reExport"] = True
    if e.get("type_only"):
        rec["typeOnly"] = True
    imports.append(rec)

# ---- analytics, metrics, findings -----------------------------------------------------------
analysis_p, cycles_p = raw / "analysis.json", raw / "cycles.json"
analysis = json.loads(analysis_p.read_text()) if analysis_p.exists() else None
cycles = json.loads(cycles_p.read_text() or "[]") if cycles_p.exists() else None
comm_cohesion = {}
comm_info = (analysis or {}).get("communities") or {}
for cid, c in comm_info.items():
    comm_cohesion[int(cid)] = c.get("cohesion")

metrics = []
for nid, key in def_key.items():
    n = nodes[nid]
    if n.get("community") is None:
        continue
    m = {"file": n["source_file"], "line": int(key.rsplit(":", 1)[1]), "name": short(n["label"]) if def_kind(n) != "module" else n["label"], "community": n["community"]}
    coh = comm_cohesion.get(int(n["community"]))
    if coh is not None:
        m["cohesion"] = coh  # cohesion of the def's community (graphify has no per-def cohesion)
    metrics.append(m)

by_label_file = defaultdict(list)
for nid, n in nodes.items():
    by_label_file[(n.get("label"), n.get("source_file"))].append(n)


def node_line(label, sf):
    hits = by_label_file.get((label, sf)) or []
    return loc_line(hits[0].get("source_location")) if hits else None


findings = []
if analysis:
    for i, gnode in enumerate(analysis.get("gods") or [], 1):
        ref = gnode.get("ref") or {}
        f = {"rule": "god-node", "severity": "info", "category": "architecture",
             "message": f"#{i} most-connected node {gnode.get('label')} ({gnode.get('degree')} edges)"}
        if ref.get("file"):
            f["file"], f["line"] = ref["file"], loc_line(ref.get("loc")) or 1
        findings.append(f)
    for s in analysis.get("surprises") or []:
        sfs = s.get("source_files") or []
        f = {"rule": "surprising-connection", "severity": "info", "category": "architecture",
             "message": f"{s.get('source')} --{s.get('relation')}--> {s.get('target')} [{s.get('confidence')}]: {s.get('why')}"}
        if sfs:
            f["file"] = sfs[0]
            f["line"] = node_line(s.get("source"), sfs[0]) or 1
        findings.append(f)
    for q in analysis.get("questions") or []:
        findings.append({"rule": f"suggested-question/{q.get('type')}", "severity": "info",
                         "category": "architecture", "message": f"{q.get('question')} ({q.get('why')})"})
    for cid, c in comm_info.items():
        pass  # per-community cohesion goes to metrics/analytics, not findings
for cyc in cycles or []:
    files = cyc.get("files") or cyc.get("cycle") or []
    f = {"rule": "import-cycle", "severity": "warning", "category": "architecture",
         "message": "import cycle: " + " -> ".join(map(str, files))}
    if files:
        f["file"], f["line"] = str(files[0]), 1
    findings.append(f)

# ---- graph.json, analytics.json -------------------------------------------------------------
node_kinds = Counter(
    (n.get("file_type") or "none") + (f"/{n['node_kind']}" if n.get("node_kind") else "") for n in g["nodes"]
)
edge_kinds = Counter(e.get("relation") for e in links)
conf = Counter(e.get("confidence") for e in links)
graph = {
    "tool": "graphify",
    "version": (g.get("graph") or {}).get("graphify_version"),
    "nodes": len(g["nodes"]),
    "edges": len(links),
    "nodeKinds": dict(node_kinds),
    "edgeKinds": dict(edge_kinds),
    "storage": "flatfile",
    "notes": [
        "graph.json is NetworkX node-link JSON (simple undirected Graph; edge direction restored from _src/_tgt on export)",
        "parallel same-relation edges collapse to one edge; extra call sites live in also_seen, mutual calls in reverse_call",
        f"edge confidence: {dict(conf)}",
        f"def mapping (normalize): {dict(derived)}",
        "nodeKinds keyed by native file_type[/node_kind]; graphify has no per-symbol kind field",
        f"siteless calls: {siteless}",
    ],
}

cohs = [c.get("cohesion") for c in comm_info.values() if c.get("cohesion") is not None]
communities_n = len({n.get("community") for n in g["nodes"] if n.get("community") is not None})
analytics = {
    "community": {"available": True, "count": communities_n, "algorithm": "Leiden (graspologic_native)"},
    "cyclomatic": {"available": False},
    "cohesion": {
        "available": True,
        "scope": "community (intra-community edge density, graphify.cluster.cohesion_score)",
        **({"mean": round(sum(cohs) / len(cohs), 4), "min": min(cohs), "max": max(cohs)} if cohs else {}),
    },
    "betweenness": {"available": False, "note": "computed internally (sampled) only to pick bridge-node questions; not exported per node"},
    "pagerank": {"available": False},
    "taint": {"available": False},
    "deadCode": {"available": False},
    "cycles": {"available": cycles is not None, "count": len(cycles or []), "scope": "file-level import cycles"},
    "other": [
        {"name": "godNodes", "count": len((analysis or {}).get("gods") or [])},
        {"name": "surprisingConnections", "count": len((analysis or {}).get("surprises") or [])},
        {"name": "suggestedQuestions", "count": len((analysis or {}).get("questions") or [])},
        {"name": "edgeConfidence", "counts": dict(conf)},
        {"name": "report", "file": "raw/graphify-out/GRAPH_REPORT.md"},
    ],
}

norm.mkdir(parents=True, exist_ok=True)


def jsonl(name, rows):
    with open(norm / name, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


(norm / "graph.json").write_text(json.dumps(graph, indent=2))
(norm / "analytics.json").write_text(json.dumps(analytics, indent=2))
jsonl("defs.jsonl", defs)
jsonl("calls.jsonl", calls)
jsonl("imports.jsonl", imports)
jsonl("metrics.jsonl", metrics)
jsonl("findings.jsonl", findings)
jsonl("flows.jsonl", [])
resolved = sum(1 for c in calls if c["targets"])
print(
    f"defs={len(defs)} calls={len(calls)} resolved={resolved} imports={len(imports)} "
    f"metrics={len(metrics)} findings={len(findings)} flows=0 siteless={siteless}"
)
