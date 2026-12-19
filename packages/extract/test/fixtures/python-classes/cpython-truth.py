"""CPython's own reading of each fixture file's class statements: the truth python-classes.test.ts judges
ExtractedFile.pythonClasses by (BMO-244 part 1, controller decisions 432 and 437).

The test never runs this file. It reads what this file wrote: cpython-3.12.jsonl. Expected values come from
CPython's parser (the ast module) and the rules of packages/extract/src/python-classes.ts, written here a
second time over CPython's tree; never from our extractor's output.

Regenerate from this directory after changing a fixture (standard library only; -I so no file next to the
script is imported):

    python3.12 -I cpython-truth.py forms/*.py > cpython-3.12.jsonl

The committed file came from Ubuntu's CPython 3.12 (/usr/bin/python3.12).

Output: one JSON object per file argument, in argument order, keys sorted: "file" (the argument's base name),
"python" (sys.version's first word) and "pythonClasses": {"classes", "renames"} or null when the file has no
class statement and no rename. Each class holds the fields a CPython tree can say: name, row (0-based line of
the name token), column (0-based, the fixtures are ASCII), container, decorators, bases, metaclass (absent or
an object), members, writes, dynamicWrites (absent or true), dynamicBody (absent or true). A base, metaclass
or decorator has "parts" only when it is a dotted name. A member has decorators, receiver and captures only
as the rules give them; captures names each nested def by its dotted path in the file (the METHOD id's last
part), where the extractor gives the METHOD's id. The cpg-only fields (typeFqn, damaged, site, boundLocally, fqn, node) are not written.
"""

import ast
import copy
import json
import os
import re
import symtable
import sys

LITERAL_NAME = re.compile(r"""^[uUrR]?('''|\"\"\"|'|")([^\W\d]\w*)\1$""")
COMPOUND = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.TryStar, ast.With, ast.AsyncWith, ast.Match)
FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)


def dotted(node):
    if isinstance(node, ast.Name):
        return [node.id]
    if isinstance(node, ast.Attribute):
        inner = dotted(node.value)
        return None if inner is None else inner + [node.attr]
    return None


def base_of(node):
    sub = isinstance(node, ast.Subscript)
    parts = dotted(node.value if sub else node)
    out = {"subscript": sub}
    if parts is not None:
        out["parts"] = parts
    return out


def decorator_of(node):
    call = isinstance(node, ast.Call)
    parts = dotted(node.func if call else node)
    out = {"call": call}
    if parts is not None:
        out["parts"] = parts
    return out


def target_names(node, out):
    """Python's binding targets as collectTargetBindings reads them (names only, attributes and subscripts none)."""
    if isinstance(node, ast.Name):
        out.append((node.id, node))
    elif isinstance(node, (ast.Tuple, ast.List)):
        for elt in node.elts:
            target_names(elt, out)
    elif isinstance(node, ast.Starred):
        target_names(node.value, out)


def capture_names(pattern, out):
    if isinstance(pattern, ast.MatchAs):
        if pattern.pattern is not None:
            capture_names(pattern.pattern, out)
        if pattern.name is not None:
            out.append((pattern.name, pattern))
    elif isinstance(pattern, ast.MatchStar):
        if pattern.name is not None:
            out.append((pattern.name, pattern))
    elif isinstance(pattern, ast.MatchMapping):
        for p in pattern.patterns:
            capture_names(p, out)
        if pattern.rest is not None:
            out.append((pattern.rest, pattern))
    elif isinstance(pattern, ast.MatchClass):
        for p in pattern.patterns + pattern.kwd_patterns:
            capture_names(p, out)
    elif isinstance(pattern, (ast.MatchSequence, ast.MatchOr)):
        for p in pattern.patterns:
            capture_names(p, out)


def scope_bindings(body):
    """Every binding of a body's own scope, as collectScopeBindings walks it: (name, kind, statement chain)."""
    out = []  # (name, kind, ancestors)
    declared = set()

    def add(names, kind, chain):
        for name, _node in names:
            out.append((name, kind, chain))

    def walk(node, chain):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                if alias.name == "*":
                    continue
                local = alias.asname or alias.name.split(".")[0]
                out.append((local, "import", chain))
            return
        if isinstance(node, (ast.Global, ast.Nonlocal)):
            declared.update(node.names)
            return
        if isinstance(node, FUNCS + (ast.ClassDef,)):
            for dec in node.decorator_list:
                walk(dec, chain)
            out.append((node.name, "def" if isinstance(node, FUNCS) else "class", chain))
            return
        if isinstance(node, ast.Lambda):
            for d in node.args.defaults + [d for d in node.args.kw_defaults if d is not None]:
                walk(d, chain)
            return
        here = chain + [node]
        if isinstance(node, ast.Assign):
            names = []
            for t in node.targets:
                target_names(t, names)
            add(names, "assign", chain)
        elif isinstance(node, ast.AugAssign):
            names = []
            target_names(node.target, names)
            add(names, "assign", chain)
        elif isinstance(node, ast.AnnAssign):
            names = []
            target_names(node.target, names)
            add(names, "assign" if node.value is not None else "annotation", chain)
        elif isinstance(node, (ast.For, ast.AsyncFor)):
            names = []
            target_names(node.target, names)
            add(names, "assign", here)
        elif isinstance(node, ast.withitem):
            if node.optional_vars is not None:
                names = []
                target_names(node.optional_vars, names)
                add(names, "assign", chain)
        elif isinstance(node, ast.ExceptHandler):
            if node.name is not None:
                out.append((node.name, "assign", chain))
        elif isinstance(node, ast.NamedExpr):
            out.append((node.target.id, "assign", chain))
        elif isinstance(node, ast.Delete):
            names = []
            for t in node.targets:
                target_names(t, names)
            add(names, "del", chain)
        elif isinstance(node, ast.match_case):
            names = []
            capture_names(node.pattern, names)
            add(names, "assign", chain)
        elif isinstance(node, ast.TypeAlias):
            out.append((node.name.id, "assign", chain))
            return
        elif isinstance(node, ast.comprehension):
            # Its targets are the comprehension's own; search the rest.
            walk(node.iter, chain)
            for cond in node.ifs:
                walk(cond, chain)
            return
        for child in ast.iter_child_nodes(node):
            if isinstance(node, ast.withitem) and child is node.optional_vars:
                continue
            walk(child, here)

    for stmt in body:
        walk(stmt, [])
    return out, declared


def first_param(fn):
    params = fn.args.posonlyargs + fn.args.args
    return params[0].arg if params else None


def class_lambdas(body):
    """The lambdas a class body runs, nested classes' bodies and nested defs' headers included."""
    found, stack = [], list(body)
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Lambda):
            found.append(node)
        elif isinstance(node, FUNCS):
            stack.extend(node.decorator_list + [node.args] + node.type_params)
            stack.extend([node.returns] if node.returns is not None else [])
        else:
            stack.extend(ast.iter_child_nodes(node))
    return found


def names_it(node, p):
    """Whether an identifier p is written anywhere in node: a name, a parameter, an attribute, a keyword."""
    return any(
        p in (getattr(n, "id", None), getattr(n, "arg", None), getattr(n, "attr", None))
        for n in ast.walk(node)
    )


def shadowed(fn, p):
    """BMO-244 part 2 (decision 457a): whether, anywhere in fn's body, a lambda's parameter, a
    comprehension's target or a walrus binds p. A nested def's or class's own body is not searched (its
    own scope); its decorators, parameters (defaults and annotations), return annotation, type
    parameters, bases and keywords are (they run in fn's scope). A lambda in a nested class's body that
    names p anywhere counts whatever it does with it (decision 482): cpg gives a call in it fn's scope,
    and there p may be another binding, or `p.__x` another name."""
    stack = list(fn.body)
    while stack:
        node = stack.pop()
        if isinstance(node, FUNCS):
            stack.extend(node.decorator_list)
            stack.append(node.args)
            stack.extend([node.returns] if node.returns is not None else [])
            stack.extend(node.type_params)
            continue
        if isinstance(node, ast.ClassDef):
            stack.extend(node.decorator_list + node.bases + node.keywords + node.type_params)
            if any(names_it(x, p) for x in class_lambdas(node.body)):
                return True
            continue
        if isinstance(node, ast.Lambda):
            a = node.args
            params = a.posonlyargs + a.args + a.kwonlyargs + [x for x in (a.vararg, a.kwarg) if x]
            if any(x.arg == p for x in params):
                return True
        elif isinstance(node, ast.comprehension):
            names = []
            target_names(node.target, names)
            if any(name == p for name, _n in names):
                return True
        elif isinstance(node, ast.NamedExpr) and node.target.id == p:
            return True
        stack.extend(ast.iter_child_nodes(node))
    return False


def receiver_of(fn):
    p = first_param(fn)
    if p is None:
        return None
    bindings, declared = scope_bindings(fn.body)
    # BMO-256 (decision 482): `del p` binds no other value, so it alone keeps the receiver.
    if p in declared or any(name == p and kind != "del" for name, kind, _c in bindings):
        return None
    for stmt in fn.body:
        for node in ast.walk(stmt):
            if isinstance(node, ast.Nonlocal) and p in node.names:
                return None
    if shadowed(fn, p):
        return None
    return p


def nested_defs(fn):
    """The function definitions in fn's body at any depth, in source order, except those in a nested
    class's body: each with its names from fn's own down to it."""
    out = []

    def walk(node, names):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                continue
            if isinstance(child, FUNCS):
                out.append((child, names + [child.name]))
                walk(child, names + [child.name])
            else:
                walk(child, names)

    for stmt in fn.body:
        if isinstance(stmt, FUNCS):
            out.append((stmt, [stmt.name]))
            walk(stmt, [stmt.name])
        elif not isinstance(stmt, ast.ClassDef):
            walk(stmt, [])
    return out


def captures_of(fn, p, tree):
    """BMO-256 (decision 482): the nested defs of fn in which the name p is fn's own parameter, by
    CPython's symbol table of the module `tree`. In a copy of the module each nested def gets one more
    statement that reads p, so its table must say where p comes from: `free`, and every def between it
    and fn the same, so fn gives it. Left out as well: a def that decision 457a's clause (shadowed)
    covers, and everything inside one."""
    nested = nested_defs(fn)
    if not nested:
        return []
    at = next(i for i, node in enumerate(ast.walk(tree)) if node is fn)
    module = copy.deepcopy(tree)
    for node, _names in nested_defs(list(ast.walk(module))[at]):
        node.body.append(ast.Expr(ast.Name(p, ast.Load())))
    text = ast.unparse(module)
    # The same walk order finds fn again: the added statements hold no function and come after each body.
    defs = [node for node in ast.walk(tree) if isinstance(node, FUNCS)]
    module = ast.parse(text)
    again = [node for node in ast.walk(module) if isinstance(node, FUNCS)][defs.index(fn)]
    tables = {}

    def collect(table):
        if table.get_type() == "function":
            tables[(table.get_name(), table.get_lineno())] = table
        for child in table.get_children():
            collect(child)

    collect(symtable.symtable(text, "fixture", "exec"))
    out = []
    covered = []
    for (node, names), (original, same) in zip(nested_defs(again), nested, strict=True):
        assert names == same, (names, same)
        if any(names[: len(c)] == c for c in covered):
            continue
        # Inside a def that binds p, p may be free again: that def covers everything in it.
        if not tables[(node.name, node.lineno)].lookup(p).is_free() or shadowed(original, p):
            covered.append(names)
            continue
        out.append(names)
    return out


def literal_name(node, source):
    if not isinstance(node, ast.Constant) or not isinstance(node.value, str):
        return None
    m = LITERAL_NAME.match(ast.get_source_segment(source, node) or "")
    return m.group(2) if m else None


def writes_of(fn, source, events):
    """Appends ((line, column), name or None) for each write through fn's first positional parameter."""
    w = first_param(fn)
    if w is None:
        return

    def is_w(node):
        return isinstance(node, ast.Name) and node.id == w

    def is_dict(node):
        if isinstance(node, ast.Attribute) and node.attr == "__dict__" and is_w(node.value):
            return True
        return (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "vars"
            and len(node.args) == 1
            and not node.keywords
            and is_w(node.args[0])
        )

    def wrote(at, name):
        events.append(((at.lineno, at.col_offset), name))

    def targets(node):
        if isinstance(node, ast.Attribute) and is_w(node.value):
            wrote(node, node.attr)
        elif isinstance(node, ast.Subscript) and is_dict(node.value):
            wrote(node, literal_name(node.slice, source))
        elif isinstance(node, (ast.Tuple, ast.List)):
            for elt in node.elts:
                targets(elt)
        elif isinstance(node, ast.Starred):
            targets(node.value)

    def arg(call, k):
        positional = list(call.args)
        return positional[k] if k < len(positional) else None

    def visit(node):
        if isinstance(node, ast.Assign):
            for t in node.targets:
                targets(t)
        elif isinstance(node, ast.AugAssign):
            targets(node.target)
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets(node.target)
        elif isinstance(node, (ast.For, ast.AsyncFor, ast.comprehension)):
            targets(node.target)
        elif isinstance(node, ast.withitem) and node.optional_vars is not None:
            targets(node.optional_vars)
        elif isinstance(node, ast.Delete):
            for t in node.targets:
                targets(t)
        elif isinstance(node, ast.Call):
            f = node.func
            if isinstance(f, ast.Name) and f.id == "setattr" and is_w(arg(node, 0)):
                wrote(node, literal_name(arg(node, 1), source))
            elif isinstance(f, ast.Attribute) and f.attr == "__setattr__":
                obj = f.value
                if is_w(obj) or (isinstance(obj, ast.Call) and isinstance(obj.func, ast.Name) and obj.func.id == "super"):
                    wrote(node, literal_name(arg(node, 0), source))
                elif is_w(arg(node, 0)):
                    wrote(node, literal_name(arg(node, 1), source))
            elif isinstance(f, ast.Attribute) and f.attr in ("setdefault", "__setitem__") and is_dict(f.value):
                wrote(node, literal_name(arg(node, 0), source))
            elif isinstance(f, ast.Attribute) and f.attr == "update" and is_dict(f.value):
                wrote(node, None)
        for child in ast.iter_child_nodes(node):
            visit(child)

    for stmt in fn.body:
        visit(stmt)


def dynamic_body(body):
    found = False

    def walk(node):
        nonlocal found
        if isinstance(node, ast.Lambda):
            # Decision 447: its parameter defaults run in this scope; its body does not.
            for default in node.args.defaults + [d for d in node.args.kw_defaults if d is not None]:
                walk(default)
            return
        if isinstance(node, FUNCS + (ast.ClassDef,)):
            # Its decorators are outside the definition (tree-sitter's decorated_definition): read them.
            for dec in node.decorator_list:
                walk(dec)
            # Decision 447: the rest of its header runs in this scope too, but not its type parameters
            # (PEP 695: a bound is evaluated lazily in its own annotation scope) and not its body.
            if isinstance(node, ast.ClassDef):
                for base in node.bases:
                    walk(base)
                for keyword in node.keywords:
                    walk(keyword.value)
            else:
                a = node.args
                for default in a.defaults + [d for d in a.kw_defaults if d is not None]:
                    walk(default)
                params = a.posonlyargs + a.args + a.kwonlyargs
                params += [p for p in (a.vararg, a.kwarg) if p is not None]
                for param in params:
                    if param.annotation is not None:
                        walk(param.annotation)
                if node.returns is not None:
                    walk(node.returns)
            return
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            name = node.func.id
            if name in ("exec", "eval") or (name in ("locals", "vars") and not node.args and not node.keywords):
                found = True
        for child in ast.iter_child_nodes(node):
            walk(child)

    for stmt in body:
        walk(stmt)
    return found


def class_entry(cls, container, source, lines, path, tree):
    line = lines[cls.lineno - 1]
    m = re.compile(r"class\s+").match(line, cls.col_offset)
    entry = {
        "name": cls.name,
        "row": cls.lineno - 1,
        "column": m.end(),
        "container": container,
        "decorators": [decorator_of(d) for d in cls.decorator_list],
        "bases": [base_of(b) for b in cls.bases],
    }
    meta = next((k for k in cls.keywords if k.arg == "metaclass"), None)
    if meta is not None:
        entry["metaclass"] = base_of(meta.value)
    elif any(k.arg is None for k in cls.keywords):
        entry["metaclass"] = {"subscript": False}

    bindings, declared = scope_bindings(cls.body)
    members = []
    member_defs = []
    def_nodes = []
    for stmt in cls.body:
        for node in walk_own(stmt):
            if isinstance(node, FUNCS):
                def_nodes.append(node)
    def_iter = iter(def_nodes)
    for name, kind, chain in bindings:
        if name in declared:
            if kind == "def":
                next(def_iter)
            continue
        member = {"name": name, "kind": kind, "conditional": any(isinstance(a, COMPOUND + (ast.ExceptHandler, ast.match_case)) for a in chain)}
        if kind == "def":
            fn = next(def_iter)
            member_defs.append(fn)
            member["decorators"] = [decorator_of(d) for d in fn.decorator_list]
            r = receiver_of(fn)
            if r is not None:
                member["receiver"] = r
                captures = captures_of(fn, r, tree)
                if captures:
                    member["captures"] = [".".join(path + [cls.name, fn.name] + names) for names in captures]
        members.append(member)
    events = []
    for fn in member_defs:
        writes_of(fn, source, events)
    writes = []
    for _at, name in sorted(events, key=lambda e: e[0]):
        if name is not None and name not in writes:
            writes.append(name)
    entry["members"] = members
    entry["writes"] = writes
    if any(name is None for _at, name in events):
        entry["dynamicWrites"] = True
    if dynamic_body(cls.body):
        entry["dynamicBody"] = True
    return entry


def walk_own(stmt):
    """The function definitions of a class body's own scope, in source order (compound blocks entered)."""
    if isinstance(stmt, FUNCS):
        yield stmt
        return
    if isinstance(stmt, (ast.ClassDef, ast.Lambda)):
        return
    for child in ast.iter_child_nodes(stmt):
        yield from walk_own(child)


def classes_of(tree, source):
    lines = source.split("\n")
    out = []

    def walk(node, container, path):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                out.append(class_entry(child, container, source, lines, path, tree))
                walk(child, "class", path + [child.name])
            elif isinstance(child, FUNCS):
                walk(child, "function", path + [child.name])
            elif isinstance(child, ast.Lambda):
                walk(child, "function", path)
            else:
                walk(child, container, path)

    walk(tree, "module", [])
    return out


def renames_of(tree):
    out = []
    for node in sorted(
        (n for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module != "__future__"),
        key=lambda n: (n.lineno, n.col_offset),
    ):
        for alias in node.names:
            if alias.asname is not None and alias.asname != alias.name and "." not in alias.name:
                out.append({"imported": alias.name, "local": alias.asname})
    return out


def main():
    for path in sys.argv[1:]:
        source = open(path, encoding="utf-8").read()
        tree = ast.parse(source)
        classes = classes_of(tree, source)
        renames = renames_of(tree)
        facts = {"classes": classes, "renames": renames} if classes or renames else None
        print(
            json.dumps(
                {"file": os.path.basename(path), "python": sys.version.split()[0], "pythonClasses": facts},
                sort_keys=True,
            )
        )


if __name__ == "__main__":
    main()
