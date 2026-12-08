#!/usr/bin/env python3
"""BMO-187 (sprint B7, controller decisions 347e and 347f): CPython's own answer, for every bare-name use
of a name in cpg's builtin tables, to "does CPython look this name up in builtins at run time, given
every binding in the file?". The expected values of builtin-reach.test.ts and the engine's
engine-builtin-reach.test.ts come from this script's output, never from cpg's code.

usage (from this directory):
  python3.12 -I cpython-oracle.py ws --import-wildcards > cpython-3.12.jsonl
  python3.14 -I cpython-oracle.py ws --import-wildcards > cpython-3.14.jsonl
Without --import-wildcards it reads a corpus without running any of it (the sprint's corpus census).

Two CPython sources, which the script cross-checks:
- symtable: the scope of the name at the use, and whether the module binds it (the module table's
  is_assigned or is_imported; any table that declares it global and binds it).
- the compiled code: the instruction that loads the name at the use's exact position (LOAD_GLOBAL and
  LOAD_NAME read the globals, then builtins; the LOAD_FAST family and LOAD_DEREF do not; a class body's
  LOAD_NAME reads its own namespace first), and every instruction that writes the module namespace
  (STORE_NAME, DELETE_NAME and import-star in the module's code; STORE_GLOBAL and DELETE_GLOBAL in any
  code). symtable alone misreads two forms, which the code settles: `x: int` with no value at module or
  class level (symtable: assigned; the code stores nothing), and a walrus in a module-level comprehension
  (symtable: declared global only; the code stores the name).

One JSON line per use, in file then source order:
  {file, kind: call|base, line, col, name, op, verdict, ...}
  verdict: builtin (CPython reaches the builtin) | wildcard (the module binds the name by nothing but a
  module-level wildcard import may) | module-bound | class-bound | local | free.
  With --import-wildcards a wildcard row also has `truth`: exported (some wildcard module exports the
  name), not-exported (every wildcard module was imported and none exports it) or unknown.
One JSON line per annotated assignment with no value (`x: int`) whose target is one name, in a
module or class body (compound statements included, function bodies not: there it makes the name
local, as any binding does):
  {file, kind: annotation, line, col, name, scope: module|class, stored}
  `stored`: that body's code stores or deletes the name somewhere else (the annotation itself never
  does: CPython compiles no store for it).
Uses: a call whose callee is one bare name (decorators included, as `@name`), and a class's positional
base that is one bare name or a subscript of one. Summary counts on stderr.
"""
import ast, dis, importlib, json, os, sys, symtable, warnings
warnings.simplefilter('ignore')

CALLS = set(('abs all any bool bytes callable chr classmethod dict dir divmod enumerate filter float format '
    'frozenset getattr hasattr hash hex id input int isinstance issubclass iter len list map max min '
    'next object oct open ord pow print property range repr reversed round set setattr slice sorted '
    'staticmethod str sum super tuple type vars zip').split())
TYPES = set(('bool bytearray bytes classmethod complex dict enumerate filter float frozenset int list map '
    'memoryview object property range reversed set slice staticmethod str super tuple type zip '
    'ArithmeticError AssertionError AttributeError BaseException BaseExceptionGroup BlockingIOError '
    'BrokenPipeError BufferError BytesWarning ChildProcessError ConnectionAbortedError ConnectionError '
    'ConnectionRefusedError ConnectionResetError DeprecationWarning EOFError EncodingWarning '
    'EnvironmentError Exception ExceptionGroup FileExistsError FileNotFoundError FloatingPointError '
    'FutureWarning GeneratorExit IOError ImportError ImportWarning IndentationError IndexError '
    'InterruptedError IsADirectoryError KeyError KeyboardInterrupt LookupError MemoryError '
    'ModuleNotFoundError NameError NotADirectoryError NotImplementedError OSError OverflowError '
    'PendingDeprecationWarning PermissionError ProcessLookupError RecursionError ReferenceError '
    'ResourceWarning RuntimeError RuntimeWarning StopAsyncIteration StopIteration SyntaxError '
    'SyntaxWarning SystemError SystemExit TabError TimeoutError TypeError UnboundLocalError '
    'UnicodeDecodeError UnicodeEncodeError UnicodeError UnicodeTranslateError UnicodeWarning '
    'UserWarning ValueError Warning ZeroDivisionError').split())
WATCH = CALLS | TYPES
CLASS_LOADS = ('LOAD_NAME', 'LOAD_FROM_DICT_OR_GLOBALS', 'LOAD_FROM_DICT_OR_DEREF', 'LOAD_CLASSDEREF')
SKIP_DIRS = {'node_modules', '__pycache__', 'test', 'tests', 'site-packages', 'idle_test'}

def code_objects(co, parent=None):
    yield co, parent
    for c in co.co_consts:
        if hasattr(c, 'co_code'): yield from code_objects(c, co)

def is_class_code(co):
    return '__qualname__' in co.co_names and '__module__' in co.co_names

def uses_of(tree):
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in CALLS:
            out.append(('call', node.func))
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out += [('call', d) for d in node.decorator_list if isinstance(d, ast.Name) and d.id in CALLS]
        if isinstance(node, ast.ClassDef):
            for b in node.bases:
                v = b.value if isinstance(b, ast.Subscript) else b
                if isinstance(v, ast.Name) and v.id in TYPES: out.append(('base', v))
    return sorted(out, key=lambda u: (u[1].lineno, u[1].col_offset))

def wildcard_modules(tree, rel):
    """The module names of the file's module-level wildcard imports (relative ones made absolute)."""
    package = rel[:-3].replace(os.sep, '.').split('.')[:-1]
    names = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and any(a.name == '*' for a in node.names):
            base = package[:len(package) - node.level + 1] if node.level else []
            names.append('.'.join(base + ([node.module] if node.module else [])))
    return names

_exports = {}
def exports_of(module):
    if module not in _exports:
        try:
            m = importlib.import_module(module)
            a = getattr(m, '__all__', None)
            _exports[module] = set(a) if a is not None else {n for n in dir(m) if not n.startswith('_')}
        except Exception:
            _exports[module] = None
    return _exports[module]

def analyse(path, rel, import_wildcards):
    src = open(path, 'rb').read()
    try:
        tree = ast.parse(src, path)
        top = compile(tree, path, 'exec', dont_inherit=True)
        table = symtable.symtable(src.decode('utf-8', 'replace'), path, 'exec')
    except (SyntaxError, ValueError, UnicodeDecodeError, RecursionError, MemoryError) as e:
        return None, type(e).__name__
    module_writes, class_writes, loads, fused, wildcard = {}, {}, {}, set(), False
    for co, parent in code_objects(top):
        in_class = parent is not None and is_class_code(co)
        for ins in dis.get_instructions(co):
            op, name, pos = ins.opname, ins.argval, ins.positions
            line = pos.lineno or 10**9
            if co is top and op in ('STORE_NAME', 'DELETE_NAME'): module_writes.setdefault(name, []).append(line)
            elif op in ('STORE_GLOBAL', 'DELETE_GLOBAL'): module_writes.setdefault(name, []).append(line)
            elif co is top and (op == 'IMPORT_STAR' or 'IMPORT_STAR' in str(ins.argrepr)): wildcard = True
            elif in_class and op in ('STORE_NAME', 'DELETE_NAME'):
                class_writes.setdefault(id(co), {}).setdefault(name, []).append(line)
            if op.startswith('LOAD') and isinstance(name, str) and name in WATCH and pos.lineno:
                loads[(pos.lineno, pos.col_offset, pos.end_col_offset, name)] = (op, co, in_class)
            if isinstance(name, tuple) and 'LOAD_FAST' in op and pos.lineno:
                for n in name:  # 3.13+ fuses loads (STORE_FAST_LOAD_FAST) under one position
                    if n in WATCH: fused.add((pos.lineno, n))
    st_binds = set()
    def walk_tables(t):
        for s in t.get_symbols():
            if t.get_type() == 'module' and (s.is_assigned() or s.is_imported()): st_binds.add(s.get_name())
            if t.get_type() != 'module' and s.is_declared_global() and (s.is_assigned() or s.is_imported()):
                st_binds.add(s.get_name())
        for c in t.get_children(): walk_tables(c)
    walk_tables(table)
    out = []
    modules = wildcard_modules(tree, rel) if wildcard else []
    for kind, f in uses_of(tree):
        n = f.id
        op, co, in_class = loads.get((f.lineno, f.col_offset, f.end_col_offset, n), (None, None, False))
        if op is None and (f.lineno, n) in fused: op = 'LOAD_FAST (fused)'
        rec = {'file': rel, 'kind': kind, 'line': f.lineno, 'col': f.col_offset, 'name': n, 'op': op}
        if op is None: rec['verdict'] = 'no-load'
        elif 'LOAD_FAST' in op: rec['verdict'] = 'local'
        # Only a name load reads a class body's namespace (LOAD_NAME; 3.12+ LOAD_FROM_DICT_OR_* and
        # LOAD_CLASSDEREF read it, then the globals or a cell). A LOAD_GLOBAL in a class's code (an
        # inlined comprehension, PEP 709) skips it, so the verdict follows the op, not the code object.
        elif in_class and op in CLASS_LOADS and class_writes.get(id(co), {}).get(n): rec['verdict'] = 'class-bound'
        elif op in ('LOAD_DEREF', 'LOAD_CLOSURE', 'LOAD_FROM_DICT_OR_DEREF', 'LOAD_CLASSDEREF'): rec['verdict'] = 'free'
        elif n in module_writes: rec['verdict'] = 'module-bound'
        elif wildcard:
            rec['verdict'] = 'wildcard'
            if import_wildcards:
                sets = [exports_of(m) for m in modules]
                rec['truth'] = ('exported' if any(s is not None and n in s for s in sets)
                                else 'not-exported' if all(s is not None for s in sets) else 'unknown')
        else: rec['verdict'] = 'builtin'
        if rec['verdict'] in ('builtin', 'module-bound', 'wildcard') and (n in st_binds) != (n in module_writes):
            rec['symtable_differs'] = True  # only the two forms the docstring names
        out.append(rec)
    class_names = {}  # each class body's code object, by the class's first line
    for co, parent in code_objects(top):
        if parent is not None and is_class_code(co): class_names[co.co_firstlineno] = id(co)
    def annotations(body, scope, owner):
        for t in body:
            if isinstance(t, ast.AnnAssign) and t.value is None and isinstance(t.target, ast.Name):
                n = t.target.id
                stored = n in (module_writes if scope == 'module' else class_writes.get(owner, {}))
                out.append({'file': rel, 'kind': 'annotation', 'line': t.target.lineno,
                            'col': t.target.col_offset, 'name': n, 'scope': scope, 'stored': stored})
            if isinstance(t, ast.ClassDef):
                first = min([t.lineno] + [d.lineno for d in t.decorator_list])
                annotations(t.body, 'class', class_names.get(first, class_names.get(t.lineno)))
            elif not isinstance(t, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for field in ('body', 'orelse', 'finalbody', 'handlers', 'cases'):
                    for part in getattr(t, field, []) or []:
                        annotations(part.body if isinstance(part, (ast.ExceptHandler, ast.match_case)) else [part],
                                    scope, owner)
    annotations(tree.body, 'module', None)
    return out, None

def main():
    root = os.path.abspath(sys.argv[1])
    import_wildcards = '--import-wildcards' in sys.argv
    if import_wildcards: sys.path.insert(0, root)
    counts, errors = {}, {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith('.') and d not in SKIP_DIRS)
        for fn in sorted(filenames):
            if not fn.endswith('.py'): continue
            p = os.path.join(dirpath, fn)
            recs, err = analyse(p, os.path.relpath(p, root), import_wildcards)
            if err: errors[err] = errors.get(err, 0) + 1; continue
            for r in recs:
                k = r['kind'] + (':' + r['verdict'] if 'verdict' in r else '')
                counts[k] = counts.get(k, 0) + 1
                print(json.dumps(r, sort_keys=True))
    print(json.dumps({'counts': counts, 'errors': errors}, sort_keys=True), file=sys.stderr)

main()
