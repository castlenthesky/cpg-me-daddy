#!/usr/bin/env bash
# Fraunhofer AISEC CPG JSON export (raw/cpg.json, cpg-neo4j --export-json) -> tool-bench schema.
# Runs the Python half below with the tool venv's interpreter (it has ijson for streaming the
# multi-GB single-line export).
''':'
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/env.sh"
exec "$CODYZE_HOME/venv/bin/python" -I "$0" "$@"
'''
import collections
import json
import os
import re
import sys
from urllib.parse import unquote, urlparse

import ijson

ws, raw, norm = sys.argv[1:4]
WS = os.path.realpath(ws)
EXPORT = os.path.join(raw, "cpg.json")
DEF_LABELS = {"Function": "function", "Method": "method", "Constructor": "method"}
SCOPE_LABELS = {"NamespaceScope", "GlobalScope", "RecordScope", "FunctionScope", "BlockScope"}


def rel(artifact):
    if not artifact:
        return None
    p = os.path.realpath(unquote(urlparse(artifact).path))
    r = os.path.relpath(p, WS)
    return None if r.startswith("..") else r.replace(os.sep, "/")


def name_line(p, local):
    """Line of the definition's name: skip leading decorator lines of the node's own code."""
    start = p.get("startLine")
    code = p.get("code") or ""
    if not start or not code.lstrip().startswith("@") or not local:
        return start
    pat = re.compile(r"\b(def|class|function|async)\b.*\b" + re.escape(local) + r"\b|^\s*" + re.escape(local) + r"\s*\(")
    for i, ln in enumerate(code.split("\n")):
        if not ln.lstrip().startswith("@") and pat.search(ln):
            return start + i
    return start


node_kinds = collections.Counter()
problems = collections.Counter()
keep = {}  # id -> (label, props) for nodes the normalizer needs
n_nodes = 0
with open(EXPORT, "rb") as f:
    for n in ijson.items(f, "nodes.item", use_float=True):
        n_nodes += 1
        label = n["labels"][-1]
        node_kinds[label] += 1
        p = n["properties"]
        if label.startswith("Problem"):
            problems[p.get("problem", "")] += 1
        if (
            label in DEF_LABELS
            or label in ("Record", "TranslationUnit", "Import", "Namespace")
            or "Call" in n["labels"]
            or label in SCOPE_LABELS
        ):
            if label not in DEF_LABELS and label != "Record":
                p.pop("code", None)  # only defs need code (decorator skipping)
            keep[n["id"]] = (label, p, n["labels"])

edge_kinds = collections.Counter()
ast_parent = {}
invokes = collections.defaultdict(list)
scope_of = {}
imports_scope = collections.defaultdict(list)
n_edges = 0
with open(EXPORT, "rb") as f:
    for e in ijson.items(f, "edges.item", use_float=True):
        n_edges += 1
        t = e["type"]
        edge_kinds[t] += 1
        s, d = e["startNode"], e["endNode"]
        if t == "AST":
            ast_parent[d] = s
        elif t == "INVOKES":
            invokes[s].append(d)
        elif t == "SCOPE" and s in keep and keep[s][0] == "Import":
            scope_of[s] = d
        elif t == "IMPORTS_SCOPE":
            imports_scope[s].append(d)

# ---- defs
defs, def_key = [], {}
for nid, (label, p, _) in keep.items():
    if label not in DEF_LABELS and label != "Record" and label != "TranslationUnit":
        continue
    if p.get("isInferred") or p.get("isImplicit"):
        continue
    file = rel(p.get("artifact"))
    if not file or not p.get("startLine"):
        continue
    if label == "TranslationUnit":
        defs.append({"kind": "module", "name": file, "file": file, "line": 1})
        def_key[nid] = f"{file}:1"
        continue
    local = p.get("localName") or ""
    if not local:  # lambdas / anonymous function expressions
        continue
    line = name_line(p, local)
    if label == "Record":
        k = p.get("kind")
        kind = "class" if k == "class" else "interface" if k == "interface" else "other"
    else:
        kind = DEF_LABELS[label]
    d = {"kind": kind, "name": local, "file": file, "line": line}
    if p.get("endLine"):
        d["endLine"] = p["endLine"]
    defs.append(d)
    def_key[nid] = f"{file}:{line}"


def enclosing_def(nid):
    seen = 0
    cur = ast_parent.get(nid)
    while cur is not None and seen < 10000:
        if cur in def_key and keep[cur][0] != "TranslationUnit":
            return def_key[cur]
        if cur in keep and keep[cur][0] == "TranslationUnit":
            return None
        cur = ast_parent.get(cur)
        seen += 1
    return None


# ---- calls
calls = []
for nid, (label, p, labels) in keep.items():
    if "Call" not in labels or p.get("isImplicit"):
        continue
    file = rel(p.get("artifact"))
    if not file or not p.get("startLine"):
        continue
    name = p.get("localName") or (p.get("name") or "").rsplit(".", 1)[-1]
    tids = invokes.get(nid, [])
    targets = sorted({def_key[t] for t in tids if t in def_key and keep[t][0] != "TranslationUnit"})
    c = {"file": file, "line": p["startLine"], "name": name, "targets": targets}
    caller = enclosing_def(nid)
    if caller:
        c["caller"] = caller
    if tids and not targets and all(t in keep and keep[t][1].get("isInferred") for t in tids):
        c["external"] = True
    calls.append(c)

# ---- imports (the TS frontend has no ImportDeclaration handler, so only Python produces these)
ns_file = collections.defaultdict(set)
for nid, (label, p, _) in keep.items():
    if label != "Namespace" or p.get("isInferred"):
        continue
    cur, hops = ast_parent.get(nid), 0
    while cur is not None and hops < 50 and not (cur in keep and keep[cur][0] == "TranslationUnit"):
        cur, hops = ast_parent.get(cur), hops + 1
    if cur in keep:
        f = rel(keep[cur][1].get("artifact"))
        if f:
            ns_file[p.get("fullName") or p.get("name")].add(f)


def ns_target(fq):
    """The translation unit that declares namespace `fq` (a parent namespace node is repeated in
    every child module's file, so pick the file whose path spells the namespace)."""
    files = ns_file.get(fq, set())
    if len(files) == 1:
        return next(iter(files))
    stem = fq.replace(".", "/")
    own = [f for f in files if f.endswith(stem + ".py") or f.endswith(stem + "/__init__.py")]
    return own[0] if len(own) == 1 else None


imports = []
for nid, (label, p, _) in keep.items():
    if label != "Import" or p.get("isImplicit"):
        continue
    file = rel(p.get("artifact"))
    if not file:
        continue
    imp = p.get("import") or p.get("name") or ""
    module = imp.rsplit(".", 1)[0] if p.get("style") == "IMPORT_SINGLE_SYMBOL_FROM_NAMESPACE" and "." in imp else imp
    o = {"file": file, "module": module}
    if p.get("startLine"):
        o["line"] = p["startLine"]
    # target: the namespace scope the tool's ImportResolver linked (IMPORTS_SCOPE) from this file's
    # scope, longest name that prefixes the imported symbol, mapped to its translation unit.
    best = None
    for t in imports_scope.get(scope_of.get(nid), []):
        tn = keep[t][1].get("name") if t in keep else None
        if tn and (imp == tn or imp.startswith(tn + ".")) and (best is None or len(tn) > len(best)):
            best = tn
    if best:
        tf = ns_target(best)
        if tf:
            o["target"] = tf
    imports.append(o)

# ---- metrics: Function.complexity (cyclomatic heuristic over the function body's AST)
metrics = []
for nid, (label, p, _) in keep.items():
    if label in DEF_LABELS and nid in def_key and "complexity" in p:
        f, ln = def_key[nid].rsplit(":", 1)
        metrics.append({"file": f, "line": int(ln), "name": p.get("localName"), "cyclomatic": p["complexity"]})

# ---- findings: codyze compliance scan SARIF (findings.sh), if present
findings = []
sarif = os.path.join(raw, "findings.sarif")
if os.path.exists(sarif):
    with open(sarif) as fh:
        s = json.load(fh)
    for run in s.get("runs", []):
        for r in run.get("results") or []:
            loc = ((r.get("locations") or [{}])[0].get("physicalLocation") or {})
            uri = (loc.get("artifactLocation") or {}).get("uri")
            findings.append(
                {
                    "rule": r.get("ruleId"),
                    "severity": r.get("level", "warning"),
                    "category": "security",
                    "file": rel(uri if uri and ":" in uri else "file:" + os.path.join(WS, uri or "")),
                    "line": (loc.get("region") or {}).get("startLine"),
                    "message": (r.get("message") or {}).get("text"),
                }
            )

os.makedirs(norm, exist_ok=True)


def jsonl(name, rows):
    with open(os.path.join(norm, name), "w") as fh:
        for r in rows:
            fh.write(json.dumps(r) + "\n")


jsonl("defs.jsonl", sorted(defs, key=lambda d: (d["file"], d["line"])))
jsonl("calls.jsonl", sorted(calls, key=lambda d: (d["file"], d["line"])))
jsonl("imports.jsonl", imports)
jsonl("metrics.jsonl", metrics)
jsonl("findings.jsonl", findings)
jsonl("flows.jsonl", [])

n_problem = sum(v for k, v in node_kinds.items() if k.startswith("Problem"))
graph = {
    "tool": "fraunhofer-cpg+codyze",
    "version": "11.0.6",
    "nodes": n_nodes,
    "edges": n_edges,
    "nodeKinds": dict(node_kinds.most_common()),
    "edgeKinds": dict(edge_kinds.most_common()),
    "storage": "in-memory (JSON export; Neo4j push optional)",
    "notes": [
        "node kind = most specific label; edge kind = relationship type",
        f"{n_problem} Problem* nodes (constructs the frontend could not translate); top: "
        + "; ".join(f"{k} x{v}" for k, v in problems.most_common(8)),
        "calls.targets = INVOKES edges to non-inferred workspace Function/Method/Constructor nodes",
        "imports.module is the resolved absolute namespace (relative Python imports are already resolved by the frontend)",
    ],
}
with open(os.path.join(norm, "graph.json"), "w") as fh:
    json.dump(graph, fh, indent=2)

cyc = [m["cyclomatic"] for m in metrics]
analytics = {
    "community": {"available": False},
    "cyclomatic": {
        "available": True,
        "count": len(cyc),
        "max": max(cyc) if cyc else None,
        "mean": round(sum(cyc) / len(cyc), 2) if cyc else None,
        "note": "Function.complexity heuristic (Block.cyclomaticComplexity); TS values are low because the TS frontend leaves if/for/try untranslated",
    },
    "cohesion": {"available": False},
    "betweenness": {"available": False},
    "pagerank": {"available": False},
    "taint": {"available": False, "note": "dataflow (DFG/PDG/points-to) exists, but no default source/sink rules; Codyze needs a project.codyze.kts with queries"},
    "deadCode": {"available": False},
    "cycles": {"available": False, "note": "SccPass computes SCCs of the EOG internally, not exported as findings"},
    "other": [{"name": "codyze-compliance", "available": True, "findings": len(findings)}],
}
with open(os.path.join(norm, "analytics.json"), "w") as fh:
    json.dump(analytics, fh, indent=2)

print(
    f"codyze normalize: defs={len(defs)} calls={len(calls)} resolved={sum(1 for c in calls if c['targets'])} "
    f"imports={len(imports)} importTargets={sum(1 for i in imports if 'target' in i)} findings={len(findings)} flows=0"
)
