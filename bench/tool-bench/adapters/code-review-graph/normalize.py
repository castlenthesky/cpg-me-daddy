#!/usr/bin/env python3
"""code-review-graph graph.db (+ findings/*.json) -> tool-bench normalized schema (SCHEMA.md).

Reads the SQLite store directly. Paths in the DB are absolute; they are made relative to the
repo_root the DB records. Non-code nodes (YAML/JSON paths, Terraform blocks, Markdown sections)
are counted in graph.json but kept out of defs/calls/findings/metrics.
"""
import collections
import json
import os
import re
import sqlite3
import sys

ws, raw, norm = sys.argv[1:]
db = sqlite3.connect(f"file:{os.path.join(raw, 'crg', 'graph.db')}?mode=ro", uri=True)
db.row_factory = sqlite3.Row
meta = {r["key"]: r["value"] for r in db.execute("select key, value from metadata")}
root = meta.get("repo_root", ws).rstrip("/")
NONCODE = {"yaml", "json", "hcl", "markdown", "toml", "xml", "html", "css", "helm", "dockerfile", "sql", "properties", "liquid", "xslt"}


def rel(p):
    if p and p.startswith(root + "/"):
        return p[len(root) + 1:]
    return p


def out(name, rows):
    with open(os.path.join(norm, name), "w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")


_src = {}


def lines_of(path):
    if path not in _src:
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                _src[path] = f.read().split("\n")
        except OSError:
            _src[path] = []
    return _src[path]


def name_line(n):
    """line_start is the node's first line (TS: `export function` may sit on the line before the
    name). Move to the first line in the node that contains the name as a word."""
    start = n["line_start"] or 1
    end = n["line_end"] or start
    short = n["name"].rsplit(".", 1)[-1]
    pat = re.compile(r"(?<![\w$])" + re.escape(short) + r"(?![\w$])")
    src = lines_of(n["file_path"])
    for ln in range(start, min(end, start + 15) + 1):
        if ln - 1 < len(src) and pat.search(src[ln - 1]):
            return ln
    return start


nodes = {}
node_kinds = collections.Counter()
langs = collections.Counter()
file_lang = {}
for r in db.execute("select * from nodes"):
    node_kinds[r["kind"]] += 1
    langs[r["language"]] += 1
    nodes[r["qualified_name"]] = r
    if r["kind"] == "File":
        file_lang[r["file_path"]] = r["language"]
edge_kinds = collections.Counter(
    {r[0]: r[1] for r in db.execute("select kind, count(*) from edges group by kind")}
)


def is_code(n):
    return n is not None and n["language"] not in NONCODE


DEF_KINDS = {"Function", "Test", "Class", "Type"}
keys = {}


def key(qn):
    n = nodes.get(qn)
    if n is None or n["kind"] not in DEF_KINDS or not is_code(n):
        return None
    if qn not in keys:
        keys[qn] = f"{rel(n['file_path'])}:{name_line(n)}"
    return keys[qn]


# defs ---------------------------------------------------------------------------------------
defs = []
for qn, n in nodes.items():
    if not is_code(n):
        continue
    k = n["kind"]
    if k == "File":
        defs.append({"kind": "module", "name": rel(n["file_path"]), "file": rel(n["file_path"]), "line": 1})
        continue
    if k not in DEF_KINDS:
        continue
    extra = json.loads(n["extra"] or "{}")
    if k in ("Function", "Test"):
        kind = "method" if n["parent_name"] else "function"
    elif k == "Type":
        kind = "other"
    else:
        tk = extra.get("typescript_kind", "")
        kind = "interface" if tk == "interface_declaration" else (
            "other" if tk in ("type_alias_declaration", "enum_declaration") else "class")
    d = {"kind": kind, "name": n["name"], "file": rel(n["file_path"]), "line": int(key(qn).rsplit(":", 1)[1])}
    if n["line_end"]:
        d["endLine"] = n["line_end"]
    defs.append(d)
out("defs.jsonl", defs)

# calls --------------------------------------------------------------------------------------
calls = []
for e in db.execute("select * from edges where kind='CALLS'"):
    if file_lang.get(e["file_path"]) in NONCODE:
        continue
    tgt = nodes.get(e["target_qualified"])
    name = tgt["name"] if tgt is not None else e["target_qualified"].rsplit("::", 1)[-1]
    name = name.rsplit(".", 1)[-1]
    c = {"file": rel(e["file_path"]), "line": e["line"], "name": name}
    caller = key(e["source_qualified"])
    if caller:
        c["caller"] = caller
    if not e["line"]:  # no call-site line recorded: fall back to the caller's def line
        c["line"] = int(caller.rsplit(":", 1)[1]) if caller else 1
        c["siteless"] = True
    t = key(e["target_qualified"])
    c["targets"] = [t] if t else []
    calls.append(c)
out("calls.jsonl", calls)

# imports ------------------------------------------------------------------------------------
imports = []
for e in db.execute("select * from edges where kind='IMPORTS_FROM'"):
    if file_lang.get(e["file_path"]) in NONCODE:
        continue
    src = nodes.get(e["source_qualified"])
    f = rel(src["file_path"] if src is not None else e["source_qualified"].split("::", 1)[0])
    t = e["target_qualified"]
    i = {"file": f, "line": e["line"]}
    tn = nodes.get(t) or nodes.get(t.split("::", 1)[0])
    if t.startswith(root + "/") or tn is not None:
        # resolved: the DB keeps only the resolved file, not the specifier as written
        i["module"] = rel(t.split("::", 1)[0])
        i["target"] = rel(t.split("::", 1)[0])
    else:
        i["module"] = t
    imports.append(i)
out("imports.jsonl", imports)

# analyses -----------------------------------------------------------------------------------
F = os.path.join(raw, "findings")


def load(name):
    p = os.path.join(F, name)
    if not os.path.exists(p):
        return None
    with open(p) as f:
        txt = f.read()
    try:
        starts = [i for i in (txt.find("{"), txt.find("[")) if i >= 0]
        return json.loads(txt[min(starts):]) if starts else None
    except ValueError:
        return None


an = load("analyses.json") or {}
communities = {r["id"]: r for r in db.execute("select * from communities")}

findings = []
dropped = collections.Counter()


def finding(rule, category, severity, qn, message, file=None):
    n = nodes.get(qn) if qn else None
    if qn and not is_code(n):
        dropped[rule] += 1
        return
    f = {"rule": rule, "severity": severity, "category": category}
    if n is not None:
        f["file"] = rel(n["file_path"])
        f["line"] = name_line(n)
    elif file:
        if file_lang.get(file) in NONCODE:
            dropped[rule] += 1
            return
        f["file"] = rel(file)
    f["message"] = message
    findings.append(f)


for d in load("dead-code.json") or []:
    finding("dead-code", "deadcode", "warning", d["qualified_name"],
            f"{d['kind']} '{d['name']}' has no callers, test references or importers")
for k in ("Function", "Class"):
    for d in (load(f"large-{k}.json") or {}).get("results", []):
        finding("large-function", "quality", "info", d["qualified_name"],
                f"{d['kind']} '{d['name']}' is {d['line_count']} lines (>= 50)")
gaps = an.get("knowledge_gaps", {})
for d in gaps.get("isolated_nodes", []):
    finding("isolated-node", "deadcode", "info", d["qualified_name"],
            f"'{d['name']}' has degree {d['degree']}: disconnected from the graph")
for d in gaps.get("untested_hotspots", []):
    finding("untested-hotspot", "quality", "warning", d["qualified_name"],
            f"'{d['name']}' has degree {d['degree']} and no TESTED_BY edge")
for d in gaps.get("single_file_communities", []):
    finding("single-file-community", "architecture", "info", None,
            f"community '{d['name']}' ({d['size']} nodes) lies in one file", file=d.get("file"))
for d in gaps.get("import_cycles", []):
    files = d.get("files") or []
    finding("import-cycle", "architecture", "warning", None, f"import cycle: {d.get('name')}",
            file=files[0] if files else None)
for d in an.get("surprising_connections", []):
    finding("surprising-connection", "architecture", "info", d["source_qualified"],
            f"{d['edge_kind']} {d['source']} -> {d['target']} (score {d['surprise_score']}: "
            f"{', '.join(d.get('reasons', []))})")
out("findings.jsonl", findings)

# metrics ------------------------------------------------------------------------------------
bet = {d["qualified_name"]: d["betweenness"] for d in an.get("bridge_nodes", [])}
deg = {d["qualified_name"]: d for d in an.get("hub_nodes", [])}
metrics = []
for qn, n in nodes.items():
    if n["kind"] not in DEF_KINDS or not is_code(n):
        continue
    m = {"file": rel(n["file_path"]), "line": name_line(n), "name": n["name"]}
    if n["community_id"] is not None:
        m["community"] = n["community_id"]
        c = communities.get(n["community_id"])
        if c is not None:
            m["cohesion"] = c["cohesion"]
    if qn in bet:
        m["betweenness"] = bet[qn]
    if qn in deg:  # degree over every edge kind (CALLS, CONTAINS, REFERENCES, ...), as the tool counts it
        m["inDegree"] = deg[qn]["in_degree"]
        m["outDegree"] = deg[qn]["out_degree"]
    if len(m) > 3:
        metrics.append(m)
out("metrics.jsonl", metrics)
out("flows.jsonl", [])  # no taint/data flows; execution flows are summarised in analytics.json

# analytics / graph --------------------------------------------------------------------------
flows = list(db.execute("select depth, node_count, file_count, criticality from flows"))
coh = [c["cohesion"] for c in communities.values()]
n_nodes = sum(node_kinds.values())
code_dead = sum(1 for f in findings if f["rule"] == "dead-code")
analytics = {
    "community": {"available": True, "count": len(communities), "algorithm": meta.get("community_detector"),
                  "avgCohesion": round(sum(coh) / len(coh), 4) if coh else None,
                  "note": "Leiden (igraph) over all node kinds incl. YAML/JSON; no modularity stored"},
    "cyclomatic": {"available": False},
    "cohesion": {"available": True, "kind": "community internal-edge ratio, not class LCOM"},
    "betweenness": {"available": True, "count": len(bet),
                    "note": "networkx betweenness; sampled k=500 when >5000 nodes (nondeterministic)"
                    if n_nodes > 5000 else "networkx betweenness, exact"},
    "pagerank": {"available": False},
    "taint": {"available": False},
    "deadCode": {"available": True, "count": code_dead,
                 "nonCodeDropped": dropped.get("dead-code", 0)},
    "cycles": {"available": True, "kind": "file import cycles", "count": len(gaps.get("import_cycles", []))},
    "other": [
        {"name": "executionFlows", "count": len(flows),
         "maxDepth": max((f["depth"] for f in flows), default=0),
         "avgNodes": round(sum(f["node_count"] for f in flows) / len(flows), 1) if flows else 0,
         "maxCriticality": max((f["criticality"] for f in flows), default=0)},
        {"name": "hubNodes", "count": len(deg)},
        {"name": "knowledgeGaps", "counts": {k: len(v) for k, v in gaps.items()}},
        {"name": "surprisingConnections", "count": len(an.get("surprising_connections", []))},
        {"name": "suggestedQuestions", "count": len(an.get("suggested_questions", []))},
        {"name": "largeFunctions", "count": sum(1 for f in findings if f["rule"] == "large-function")},
        {"name": "nonCodeFindingsDropped", "counts": dict(dropped)},
    ],
}
with open(os.path.join(norm, "analytics.json"), "w") as f:
    json.dump(analytics, f, indent=2)

version = open(os.path.join(raw, "version.txt")).read().strip() if os.path.exists(os.path.join(raw, "version.txt")) else "?"
graph = {
    "tool": "code-review-graph",
    "version": version,
    "nodes": n_nodes,
    "edges": sum(edge_kinds.values()),
    "nodeKinds": dict(node_kinds),
    "edgeKinds": dict(edge_kinds),
    "storage": "sqlite",
    "notes": [
        f"languages (node counts): {dict(langs)}",
        "defs/calls/imports/findings/metrics exclude non-code languages: " + ", ".join(sorted(NONCODE)),
        "CALLS edges carry the call-site line; targets only for target_resolution='direct' edges to a node",
        "imports: the DB keeps the resolved file, not the specifier as written; resolved imports use the file as module",
        "defs.line is moved from line_start to the first line naming the def (TS `export function` on its own line)",
        "flows.jsonl empty: execution flows (call paths from entry points) are not taint flows; see analytics.other",
    ],
}
with open(os.path.join(norm, "graph.json"), "w") as f:
    json.dump(graph, f, indent=2)
print(json.dumps({"defs": len(defs), "calls": len(calls), "resolvedCalls": sum(1 for c in calls if c["targets"]),
                  "imports": len(imports), "resolvedImports": sum(1 for i in imports if "target" in i),
                  "findings": len(findings), "metrics": len(metrics), "flows": 0,
                  "findingsByRule": dict(collections.Counter(f["rule"] for f in findings))}))
