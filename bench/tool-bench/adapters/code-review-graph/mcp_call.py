#!/usr/bin/env python3
"""Minimal stdio JSON-RPC client for `code-review-graph serve`.

Usage: mcp_call.py <crg-binary> <repo> <out.json> [tool[:json-args] ...]
With no tools, writes the tools/list result. Otherwise calls each tool in order and writes
{tool: result}. The server is started once and stopped before exit (no daemon survives).
"""
import json
import subprocess
import sys

crg, repo, out, *calls = sys.argv[1:]
p = subprocess.Popen([crg, "serve", "--repo", repo], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                     stderr=subprocess.DEVNULL, text=True, bufsize=1)
nid = 0


def rpc(method, params=None, notify=False):
    global nid
    msg = {"jsonrpc": "2.0", "method": method}
    if params is not None:
        msg["params"] = params
    if not notify:
        nid += 1
        msg["id"] = nid
    p.stdin.write(json.dumps(msg) + "\n")
    p.stdin.flush()
    if notify:
        return None
    while True:
        line = p.stdout.readline()
        if not line:
            raise SystemExit(f"server closed during {method}")
        r = json.loads(line)
        if r.get("id") == nid:
            return r


try:
    init = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                              "clientInfo": {"name": "tool-bench", "version": "1"}})
    rpc("notifications/initialized", notify=True)
    if not calls:
        res = {"serverInfo": init.get("result", {}).get("serverInfo"),
               "tools": rpc("tools/list", {})["result"]["tools"]}
    else:
        res = {}
        for c in calls:
            name, _, args = c.partition(":")
            r = rpc("tools/call", {"name": name, "arguments": json.loads(args) if args else {}})
            if "error" in r:
                res[name] = {"error": r["error"]}
                continue
            content = r["result"].get("structuredContent")
            if content is None:
                texts = [x.get("text", "") for x in r["result"].get("content", [])]
                try:
                    content = json.loads("".join(texts))
                except ValueError:
                    content = "".join(texts)
            res[name] = content
    with open(out, "w") as f:
        json.dump(res, f, indent=1)
finally:
    p.stdin.close()
    try:
        p.wait(timeout=10)
    except subprocess.TimeoutExpired:
        p.kill()
