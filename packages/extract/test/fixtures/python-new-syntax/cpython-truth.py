"""CPython's own reading of each row of forms.tsv: the truth python-new-syntax.test.ts judges our tree by.

The test never runs this file. It reads what this file wrote: cpython-3.14.jsonl and cpython-3.15.jsonl.
Expected values come from these files and never from our parser's output (BMO-165, sprint Y1t, controller
decisions 343d and 343e).

Regenerate both files from this directory after changing forms.tsv (standard library only; run with -I so no
file next to the script is imported):

    python3.14 -I cpython-truth.py forms.tsv > cpython-3.14.jsonl
    docker run --rm --network none --read-only -v "$PWD":/f:ro python:3.15-slim \\
        python -I /f/cpython-truth.py /f/forms.tsv > cpython-3.15.jsonl

The committed files came from these interpreters:
- CPython 3.14.2: uv's cpython-3.14.2-linux-x86_64-gnu build;
- CPython 3.15.2: the python:3.15-slim image,
  sha256:08a4c22c92b79ec821a7ad49768480039ee5b7accac3955228e75366e30abc8e.

Output: one JSON object per forms.tsv row, in the table's order, keys sorted:
- "id", "source": the row's;
- "python": the interpreter's version (sys.version's first word);
- "parse": "ok" or "SyntaxError", and for a SyntaxError "error": {"msg", "lineno", "offset"};
- after a clean parse, "compile": "ok" or "<msg> <lineno>:<offset>" (compile() at optimize 0), and "ast":
  the Module as JSON.
An AST node is {"_type": <class name>, <each field>: <value>, plus "lineno", "col_offset", "end_lineno" and
"end_col_offset" when the node has them}. Lines are 1-based, columns 0-based in UTF-8 bytes (CPython's own).
A list stays a list. A constant JSON cannot hold (bytes, a float that is not finite, Ellipsis, a complex) is
{"_repr": repr(value)}.
"""

import ast
import json
import sys

POSITIONS = ("lineno", "col_offset", "end_lineno", "end_col_offset")


def to_json(value):
    if isinstance(value, ast.AST):
        out = {"_type": type(value).__name__}
        for field in value._fields:
            out[field] = to_json(getattr(value, field, None))
        for name in POSITIONS:
            if hasattr(value, name):
                out[name] = getattr(value, name)
        return out
    if isinstance(value, list):
        return [to_json(item) for item in value]
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float) and value - value == 0:
        return value
    return {"_repr": repr(value)}


def rows(path):
    with open(path, encoding="utf-8", newline="\n") as table:
        header = table.readline().rstrip("\n").split("\t")
        for line in table:
            cells = dict(zip(header, line.rstrip("\n").split("\t")))
            yield cells["id"], json.loads(cells["source"])


def main():
    for row_id, source in rows(sys.argv[1]):
        row = {"id": row_id, "python": sys.version.split()[0], "source": source}
        try:
            tree = ast.parse(source, filename=row_id + ".py")
        except SyntaxError as error:
            row.update(parse="SyntaxError", error={"msg": error.msg, "lineno": error.lineno, "offset": error.offset})
        else:
            row["parse"] = "ok"
            try:
                compile(source, row_id + ".py", "exec", dont_inherit=True, optimize=0)
                row["compile"] = "ok"
            except SyntaxError as error:
                row["compile"] = f"{error.msg} {error.lineno}:{error.offset}"
            row["ast"] = to_json(tree)
        print(json.dumps(row, sort_keys=True, separators=(",", ":")))


main()
