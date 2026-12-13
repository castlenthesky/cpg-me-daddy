"""Record every call edge executed while a Python program runs: the runtime referee.

Usage (inside the project's venv):
    python pytrace.py <workspace-root> <out.jsonl> -- <python args, e.g. -m pytest tests/x.py>

For each Python-level call whose CALLER frame is in a file under <workspace-root>, records
    {"site": "<rel file>:<caller line>", "target": "<rel file>:<def line>" | "external:<qualname>",
     "name": "<callee name>"}
once per distinct edge. Builtins (c_call) are recorded as external. A call site that never
executes yields no rows: absence is "not exercised", never "no call".
"""

import json
import os
import runpy
import sys
import threading

root = os.path.realpath(sys.argv[1]) + os.sep
out_path = sys.argv[2]
args = sys.argv[sys.argv.index("--") + 1 :]

edges = set()


def rel(path):
    # Frozen and generated modules ("<frozen _collections_abc>", "<string>") are never workspace
    # files; realpath would otherwise resolve them against the working directory.
    if path.startswith("<"):
        return None
    p = os.path.realpath(path)
    return p[len(root) :] if p.startswith(root) else None


def prof(frame, event, arg):
    if event == "call":
        caller = frame.f_back
        if caller is None:
            return
        site = rel(caller.f_code.co_filename)
        if site is None:
            return
        code = frame.f_code
        tgt = rel(code.co_filename)
        name = getattr(code, "co_qualname", code.co_name)
        target = f"{tgt}:{code.co_firstlineno}" if tgt is not None else f"external:{name}"
        edges.add((f"{site}:{caller.f_lineno}", target, code.co_name))
    elif event == "c_call":
        site = rel(frame.f_code.co_filename)
        if site is None:
            return
        name = getattr(arg, "__qualname__", getattr(arg, "__name__", "?"))
        edges.add((f"{site}:{frame.f_lineno}", f"external:{name}", getattr(arg, "__name__", "?")))


def dump():
    sys.setprofile(None)
    with open(out_path, "w") as f:
        for site, target, name in sorted(edges):
            f.write(json.dumps({"site": site, "target": target, "name": name}) + "\n")


threading.setprofile(prof)
sys.setprofile(prof)
try:
    if args[0] == "-m":
        sys.argv = [args[1], *args[2:]]
        runpy.run_module(args[1], run_name="__main__", alter_sys=True)
    else:
        sys.argv = args
        runpy.run_path(args[0], run_name="__main__")
except SystemExit:
    pass
finally:
    dump()
    print(f"pytrace: {len(edges)} distinct edges -> {out_path}", file=sys.stderr)
