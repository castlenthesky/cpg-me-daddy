// Import fallbacks (controller decision 166, U6c.2d part F), on real trees (the pinned wasm grammar).
// Expected values come from the decision and the importFallbacks / functionScope / classScope docs
// in python.ts, walk.ts and pass-b.ts, never from running the code: a statement of an `except
// ImportError:` / `except ModuleNotFoundError:` handler (a tuple holding one, `as` allowed, `except*`
// the same node) that binds again a name its try body binds by import is a fallback, at any depth;
// no other handler, clause or form is. Rows are 0-based, counted by hand from the source; the
// grammar's shapes (except_clause's `value` field, an as_pattern, a tuple, a parenthesized_expression,
// `except*` as an except_clause, a chained assignment's nested `right`) were probed before RED.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, ImportFallback, SyntaxNode } from './contract';
import { createExtractor } from './extractor';
import { pythonAdapter } from './python';

const WASM_DIR = join(dirname(require.resolve('@vscode/tree-sitter-wasm/package.json')), 'wasm');
const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({
  registry,
  source: {
    describe: () => WASM_DIR,
    load: async (ref) => ({
      ok: true,
      bytes: new Uint8Array(await readFile(join(WASM_DIR, ref.wasmFile))),
      origin: ref.wasmFile,
    }),
  },
});
afterAll(() => service.dispose());

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}
const PATH = wsPath('fb.py');

/** Parses `source` as fb.py, hands its root to `use`, and releases the tree whatever happens. */
async function withRoot<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

async function extracted(source: string): Promise<ExtractedFile> {
  const outcome = await withRoot(source, (root) =>
    createExtractor().extract({
      path: PATH,
      grammarId: 'python',
      root,
      revision_id: 'ab'.repeat(32),
      lineCount: source.split('\n').length,
    }),
  );
  if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
  return withoutUses(outcome.file);
}

// One try statement per form; each imported name is used by one try only (rows on the left).
const SOURCE = `${[
  /*  0 */ 'import os',
  /*  1 */ 'try:',
  /*  2 */ '    from gettext import gettext as _, ngettext',
  /*  3 */ '    import json.decoder',
  /*  4 */ 'except ImportError:',
  /*  5 */ '    def _(message):',
  /*  6 */ '        return message',
  /*  7 */ '    @wraps',
  /*  8 */ '    def ngettext(s, p, n):',
  /*  9 */ '        return s',
  /* 10 */ '    json = None',
  /* 11 */ '    other = 1',
  /* 12 */ 'try:',
  /* 13 */ '    from _zoneinfo import ZoneInfo',
  /* 14 */ 'except (OSError, ModuleNotFoundError) as e:',
  /* 15 */ '    from ._zoneinfo import ZoneInfo, extra',
  /* 16 */ 'try:',
  /* 17 */ '    import a1',
  /* 18 */ 'except:',
  /* 19 */ '    a1 = None',
  /* 20 */ 'try:',
  /* 21 */ '    import a2',
  /* 22 */ 'except Exception:',
  /* 23 */ '    a2 = None',
  /* 24 */ 'try:',
  /* 25 */ '    import a3',
  /* 26 */ 'except builtins.ImportError:',
  /* 27 */ '    a3 = None',
  /* 28 */ 'try:',
  /* 29 */ '    import a4',
  /* 30 */ 'except (ImportError):',
  /* 31 */ '    a4 = None',
  /* 32 */ 'try:',
  /* 33 */ '    import a5',
  /* 34 */ 'except ((ImportError, OSError), ValueError):',
  /* 35 */ '    a5 = None',
  /* 36 */ 'try:',
  /* 37 */ '    import a6',
  /* 38 */ 'except ImportError:',
  /* 39 */ '    pass',
  /* 40 */ 'else:',
  /* 41 */ '    a6 = 1',
  /* 42 */ 'finally:',
  /* 43 */ '    a6 = 2',
  /* 44 */ 'try:',
  /* 45 */ '    from m7 import *',
  /* 46 */ 'except ImportError:',
  /* 47 */ '    b7 = None',
  /* 48 */ 'if True:',
  /* 49 */ '    try:',
  /* 50 */ '        if x:',
  /* 51 */ '            import c8 as k8',
  /* 52 */ '    except ImportError as err:',
  /* 53 */ '        if y:',
  /* 54 */ '            class k8: pass',
  /* 55 */ '        else:',
  /* 56 */ '            k8 = d8 = None',
  /* 57 */ '        k8 += 1',
  /* 58 */ '        for k8 in []: pass',
  /* 59 */ 'try:',
  /* 60 */ '    import e9, f9',
  /* 61 */ 'except* ImportError:',
  /* 62 */ '    e9, (f9, g9) = None, (None, None)',
  /* 63 */ '    type f9 = int',
  /* 64 */ 'def outer():',
  /* 65 */ '    try:',
  /* 66 */ '        import h10',
  /* 67 */ '    except ImportError:',
  /* 68 */ '        h10 = None',
  /* 69 */ '        import slow_h10 as h10',
  /* 70 */ 'class K:',
  /* 71 */ '    try:',
  /* 72 */ '        from m11 import i11',
  /* 73 */ '    except ImportError:',
  /* 74 */ '        i11 = None',
  /* 75 */ 'try:',
  /* 76 */ '    try:',
  /* 77 */ '        import j12',
  /* 78 */ '    except ImportError:',
  /* 79 */ '        j12 = 1',
  /* 80 */ 'except ImportError:',
  /* 81 */ '    j12 = 2',
  /* 82 */ 'try:',
  /* 83 */ '    import a13',
  /* 84 */ 'except ImportError:',
  /* 85 */ '    def inner():',
  /* 86 */ '        a13 = None',
  // Round two (review 3, 4, 5, 7, 1): one statement in two entries, a second except clause, a for
  // and a with body, an import in a def in the try body, and bound names out of import order.
  /* 87 */ 'try:',
  /* 88 */ '    import a14',
  /* 89 */ 'except ImportError:',
  /* 90 */ '    try:',
  /* 91 */ '        import b14',
  /* 92 */ '    except ImportError:',
  /* 93 */ '        a14 = b14 = None',
  /* 94 */ 'try:',
  /* 95 */ '    import a15',
  /* 96 */ 'except OSError:',
  /* 97 */ '    a15 = 1',
  /* 98 */ 'except ImportError:',
  /* 99 */ '    a15 = 2',
  /* 100 */ 'try:',
  /* 101 */ '    for _ in range(1):',
  /* 102 */ '        import a16',
  /* 103 */ 'except ImportError:',
  /* 104 */ '    with ctx():',
  /* 105 */ '        a16 = None',
  /* 106 */ 'try:',
  /* 107 */ '    def inner17():',
  /* 108 */ '        import a17',
  /* 109 */ 'except ImportError:',
  /* 110 */ '    a17 = None',
  /* 111 */ 'try:',
  /* 112 */ '    import e18, f18',
  /* 113 */ 'except ImportError:',
  /* 114 */ '    f18, e18 = None, None',
].join('\n')}\n`;

/** An entry as `<statement's first row> <statement type> <names>`. */
const entry = ({ statement, names }: ImportFallback) =>
  `${String(statement.startPosition.row)} ${statement.type} ${names.join(',')}`;

describe('python.ts importFallbacks (decision 166)', () => {
  it('each handler statement that rebinds a try-body import name, at any depth, in source order', async () => {
    const got = await withRoot(SOURCE, (root) => pythonAdapter.importFallbacks?.(root)?.map(entry));
    expect(got).toEqual([
      // A def, a decorated def (its decorated_definition, from the decorator's row), an assignment
      // of `json`, which `import json.decoder` binds; `other` is no import name.
      '5 function_definition _',
      '7 decorated_definition ngettext',
      '10 expression_statement json',
      // A tuple holding ModuleNotFoundError, under `as`: ZoneInfo only, not `extra`.
      '15 import_from_statement ZoneInfo',
      // Rows 16-47: a bare except, Exception, builtins.ImportError, (ImportError), a nested tuple,
      // a handler that binds nothing (else and finally are no handlers), a wildcard: none.
      // Inside an `if`: the try body's import in an `if`, a class and a chained assignment in the
      // handler's if/else (k8 only, not d8); an augmented assignment and a for target are no form.
      '54 class_definition k8',
      '56 expression_statement k8',
      // except* is the same node: a tuple target (e9, f9, not g9) and a `type` alias.
      '62 expression_statement e9,f9',
      '63 type_alias_statement f9',
      // A function body: an assignment and an import.
      '68 expression_statement h10',
      '69 import_statement h10',
      // A class body.
      '74 expression_statement i11',
      // The outer try first (its body holds the inner try's import), then the inner one.
      '81 expression_statement j12',
      '79 expression_statement j12',
      // Rows 82-86: a def in the handler binds `inner`; its body is its own scope: none.
      // r2: row 93 for the outer try (a14) and again for the inner one (b14).
      '93 expression_statement a14',
      '93 expression_statement b14',
      '99 expression_statement a15', // the ImportError clause only, not the OSError one
      '105 expression_statement a16', // through a for in the body and a with in the handler
      // Rows 106-110: the try body's import is a def's: no import name, no entry.
      '114 expression_statement f18,e18', // the statement's order, not the import's
    ]);
  });

  it('a file with no try statement: no entry', async () => {
    const got = await withRoot('import a\nif x:\n    a = 1\n', (root) =>
      pythonAdapter.importFallbacks?.(root),
    );
    expect(got).toEqual([]);
  });
});

describe('Pass A and Pass B: import_fallback and importFallback (decision 166)', () => {
  it('true on exactly the fallback definers, IMPORTs and import sites; absent everywhere else', async () => {
    const file = await extracted(SOURCE);
    const marked = file.nodes
      .filter((n) => n.properties['import_fallback'] === true)
      .map((n) => n.id.replace('file:fb.py:', ''));
    expect(marked.toSorted()).toEqual(
      [
        'METHOD:_',
        'METHOD:ngettext',
        'MEMBER:json',
        'IMPORT:$root:4', // row 15
        'TYPE_DECL:k8',
        'MEMBER:k8', // row 56: a chained assignment's MEMBER is its first target
        'MEMBER:e9',
        'MEMBER:f9',
        'MEMBER:f9:1', // row 63, the `type` alias: f9's repeat
        'IMPORT:outer:1', // row 69
        'MEMBER:K.i11',
        'MEMBER:j12', // row 79, the inner handler's
        'MEMBER:j12:1', // row 81, the outer handler's
        'MEMBER:a14', // r2: row 93's MEMBER is a14, marked by the outer try's entry
        'MEMBER:a15:1', // r2: row 99; row 97's MEMBER:a15 (except OSError) is not
        'MEMBER:a16',
        'MEMBER:f18',
        'MEMBER:e18',
      ].toSorted(),
    );
    // Never `false`: a node without the mark has no such key (unmarked output is unchanged).
    const keyed = file.nodes.filter((n) => 'import_fallback' in n.properties);
    expect(keyed.length).toBe(marked.length);

    const sites = file.refSites.filter((s) => 'importFallback' in s);
    expect(
      sites.map((s) => `${s.id.replace('file:fb.py:', '')} ${String(s.importFallback)}`),
    ).toEqual(['IMPORT:$root:4#0 true', 'IMPORT:outer:1#0 true']);
  });

  it('a fallback keeps its id, DECLARES, SYMBOL and ref site: only the mark is new, and last', async () => {
    const file = await extracted(
      'try:\n    from _c import f, g\nexcept ImportError:\n    from ._py import f, g, h\n    def g():\n        pass\n',
    );
    const imp = file.nodes.find((n) => n.id === 'file:fb.py:IMPORT:$root:1');
    expect(imp?.properties).toStrictEqual({
      source_text: '._py',
      imported_names: ['f', 'g', 'h'],
      bound_names: ['f', 'g', 'h'],
      bound_imports: ['f', 'g', 'h'],
      is_type_only: false,
      import_fallback: true,
      status: 'ready',
    });
    expect(Object.keys(imp?.properties ?? {}).at(-2)).toBe('import_fallback');
    const method = file.nodes.find((n) => n.id === 'file:fb.py:METHOD:g');
    // body_hash (BMO-226 U-a) and cyclomatic_complexity (owner request 2026-12-23, the tier's, written
    // after it) left out: their own suites are body-hash.test.ts and cyclomatic.test.ts
    expect(
      Object.entries(method?.properties ?? {})
        .filter(([k]) => k !== 'body_hash' && k !== 'cyclomatic_complexity')
        .at(-1),
    ).toEqual(['import_fallback', true]);
    expect(file.refSites.map((s) => `${s.id} ${String(s.importFallback)}`)).toEqual([
      'file:fb.py:IMPORT:$root:0#0 undefined',
      'file:fb.py:IMPORT:$root:0#1 undefined',
      'file:fb.py:IMPORT:$root:1#0 true',
      'file:fb.py:IMPORT:$root:1#1 true',
      'file:fb.py:IMPORT:$root:1#2 undefined', // h: the try body never imports it
    ]);
    expect(file.symbols.map((s) => s.fqn)).toContain('`fb.py`/g().');
    expect(
      file.edges.some(
        (e) =>
          e.type === 'DECLARES' && e.to.key === 'file:fb.py:METHOD:g' && e.from.label === 'MODULE',
      ),
    ).toBe(true);
  });
});

// Post-implementation (sabotage #6, #7, #30): a compound statement two deep in the try body, a try
// body's assignment (no import name), and a fallback import aliased to the try body's name.
describe('post-implementation: nesting, a try-body assignment, an aliased fallback (decision 166)', () => {
  it('finds the import two compound statements deep, never an assignment, and marks by local', async () => {
    const source = `${[
      /*  0 */ 'try:',
      /*  1 */ '    if a:',
      /*  2 */ '        if b:',
      /*  3 */ '            import p',
      /*  4 */ '    q = 1',
      /*  5 */ 'except ImportError:',
      /*  6 */ '    p = None',
      /*  7 */ '    q = None',
      /*  8 */ 'try:',
      /*  9 */ '    from fast import f',
      /* 10 */ 'except ImportError:',
      /* 11 */ '    from slow import g as f',
    ].join('\n')}\n`;
    const got = await withRoot(source, (root) => pythonAdapter.importFallbacks?.(root)?.map(entry));
    expect(got).toEqual(['6 expression_statement p', '11 import_from_statement f']);
    const file = await extracted(source);
    expect(file.refSites.filter((s) => s.importFallback === true).map((s) => s.id)).toEqual([
      'file:fb.py:IMPORT:$root:2#0',
    ]);
  });
});

// Round two (review 9): the mark's place among IMPORT's properties when is_main_only is set too.
describe('Pass B: import_fallback beside is_main_only (decision 166, 164b)', () => {
  it('bound_names and bound_imports after imported_names; is_type_only, is_main_only, import_fallback, status, in that order', async () => {
    const file = await extracted(
      'if __name__ == "__main__":\n    try:\n        from a import f\n    except ImportError:\n        from b import f\n',
    );
    const imp = file.nodes.find((n) => n.id === 'file:fb.py:IMPORT:$root:1');
    expect(Object.entries(imp?.properties ?? {})).toEqual([
      ['source_text', 'b'],
      ['imported_names', ['f']],
      ['bound_names', ['f']],
      ['bound_imports', ['f']],
      ['is_type_only', false],
      ['is_main_only', true],
      ['import_fallback', true],
      ['status', 'ready'],
    ]);
  });
});

// boundLocally (decision 147b, 154) with decision 166: a fallback binding is left out of a function
// scope's `bound` and a class body's bindings, so the name stays bound by an import alone there.
const SCOPES = `${[
  /*  0 */ 'def f():',
  /*  1 */ '    try:',
  /*  2 */ '        from a import g',
  /*  3 */ '    except ImportError:',
  /*  4 */ '        def g(): pass',
  /*  5 */ '    g()',
  /*  6 */ '    try:',
  /*  7 */ '        from a import h',
  /*  8 */ '    except Exception:',
  /*  9 */ '        def h(): pass',
  /* 10 */ '    h()',
  /* 11 */ '    try:',
  /* 12 */ '        from a import q',
  /* 13 */ '    except ImportError:',
  /* 14 */ '        q = None',
  /* 15 */ '    q = 2',
  /* 16 */ '    q()',
  // r2 (a case of mine): a fallback statement's other target is no fallback: t stays bound.
  /* 17 */ '    try:',
  /* 18 */ '        from a import s',
  /* 19 */ '    except ImportError:',
  /* 20 */ '        s = t = None',
  /* 21 */ '    t()',
  /* 22 */ 'class C:',
  /* 23 */ '    try:',
  /* 24 */ '        from a import k',
  /* 25 */ '    except ImportError:',
  /* 26 */ '        k = None',
  /* 27 */ '    k()',
  /* 28 */ '    try:',
  /* 29 */ '        from a import m',
  /* 30 */ '    except:',
  /* 31 */ '        m = None',
  /* 32 */ '    m()',
].join('\n')}\n`;

describe('boundLocally with import fallbacks (decisions 147b, 154, 166)', () => {
  it('a fallback def or assignment does not bind the name locally; any other binding still does', async () => {
    const file = await extracted(SCOPES);
    const calls = file.refSites
      .filter((s) => s.kind === 'call')
      .map((s) => `${s.nameParts.join('.')} ${String(s.boundLocally)}`);
    expect(calls).toEqual([
      'g undefined', // f: import, then a fallback def
      'h true', // except Exception: the def binds h locally
      'q true', // the later `q = 2` binds q locally whatever the fallback
      't true', // r2: `s = t = None` rebinds s as a fallback, and binds t locally
      'k undefined', // class C: import, then a fallback assignment
      'm true', // a bare except: the assignment binds m in the class body
    ]);
  });

  it('functionScope and classScope: the fallback binding is gone, the import stays', async () => {
    const got = await withRoot(SCOPES, (root) => {
      const [def, cls] = root.namedChildren;
      const fn = def === undefined ? undefined : pythonAdapter.functionScope?.(def);
      const klass = cls === undefined ? undefined : pythonAdapter.classScope?.(cls);
      return {
        bound: fn?.bound.toSorted(),
        imported: fn?.imported.toSorted(),
        classBindings: klass?.bindings.map((b) => `${b.name} ${String(b.imported)}`),
      };
    });
    expect(got).toStrictEqual({
      bound: ['h', 'q', 't'],
      imported: ['g', 'h', 'q', 's'],
      classBindings: ['k true', 'm true', 'm false'],
    });
  });

  // Round two (review 6): a def that is itself a fallback statement keeps its own body's bindings;
  // only the try statements of a body's own scope count.
  it("a fallback def's own scope: its body's binding of its name stays bound", async () => {
    const got = await withRoot(
      'try:\n    from a import r\nexcept ImportError:\n    def r():\n        r = 1\n',
      (root) => {
        const handler = root.namedChildren[0]?.namedChildren.find(
          (c) => c.type === 'except_clause',
        );
        const def = handler?.namedChildren
          .find((c) => c.type === 'block')
          ?.namedChildren.find((c) => c.type === 'function_definition');
        const scope = def === undefined ? undefined : pythonAdapter.functionScope?.(def);
        return [scope?.bound, scope?.imported];
      },
    );
    expect(got).toStrictEqual([['r'], []]);
  });
});
