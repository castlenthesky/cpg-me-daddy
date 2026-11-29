// Type-only Python imports (controller decision 152, U6d.1b), on real trees (the pinned wasm grammar).
// Expected values come from the decision and python.ts's typeCheckingBlocks doc, never from running
// the code: an import in the BODY (not an elif or else branch) of `if TYPE_CHECKING:` or
// `if <name>.TYPE_CHECKING:`, at any depth, is type-only; no other condition is. Rows are 0-based,
// counted by hand from the source; the grammar's shapes (`consequence`, `elif_clause`, an `attribute`
// condition, `except*` as an `except_clause`) were probed on the pinned grammar before RED.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { SyntaxNode } from './contract';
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
const PATH = wsPath('tc.py');

/** Parses `source` as tc.py, hands its root to `use`, and releases the tree whatever happens. */
async function withRoot<T>(source: string, use: (root: SyntaxNode) => T): Promise<T> {
  const parsed = await service.parse({ key: PATH, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

// One `if` per form and per statement container; each module name is used once (rows on the left).
const SOURCE = `${[
  /*  0 */ 'import typing',
  /*  1 */ 'if TYPE_CHECKING:',
  /*  2 */ '    import a',
  /*  3 */ 'elif TYPE_CHECKING:',
  /*  4 */ '    import b',
  /*  5 */ 'else:',
  /*  6 */ '    import c',
  /*  7 */ 'if typing.TYPE_CHECKING:',
  /*  8 */ '    try:',
  /*  9 */ '        from d import e',
  /* 10 */ '    except ImportError:',
  /* 11 */ '        import f',
  /* 12 */ 'if (TYPE_CHECKING):',
  /* 13 */ '    import g',
  /* 14 */ 'if not TYPE_CHECKING:',
  /* 15 */ '    import h',
  /* 16 */ 'if a.b.TYPE_CHECKING:',
  /* 17 */ '    import i',
  /* 18 */ 'if TYPE_CHECKING or x:',
  /* 19 */ '    import j',
  /* 20 */ 'if TYPE_CHECKING_X:',
  /* 21 */ '    import o',
  /* 22 */ 'if typing.TYPE_CHECKING():',
  /* 23 */ '    import p',
  /* 24 */ 'class K:',
  /* 25 */ '    if TYPE_CHECKING:',
  /* 26 */ '        import k',
  /* 27 */ '    def m(self):',
  /* 28 */ '        if t.TYPE_CHECKING:',
  /* 29 */ '            if TYPE_CHECKING:',
  /* 30 */ '                import l',
  /* 31 */ 'def fn():',
  /* 32 */ '    for x in y:',
  /* 33 */ '        if TYPE_CHECKING:',
  /* 34 */ '            import m',
  /* 35 */ '    else:',
  /* 36 */ '        if TYPE_CHECKING:',
  /* 37 */ '            import n',
  /* 38 */ '    while w:',
  /* 39 */ '        if TYPE_CHECKING:',
  /* 40 */ '            import q',
  /* 41 */ '    with z:',
  /* 42 */ '        if TYPE_CHECKING:',
  /* 43 */ '            import r',
  /* 44 */ '@dec',
  /* 45 */ 'def g():',
  /* 46 */ '    match v:',
  /* 47 */ '        case 1:',
  /* 48 */ '            if TYPE_CHECKING:',
  /* 49 */ '                import s',
  /* 50 */ 'try:',
  /* 51 */ '    pass',
  /* 52 */ 'except E:',
  /* 53 */ '    if TYPE_CHECKING:',
  /* 54 */ '        import t',
  /* 55 */ 'finally:',
  /* 56 */ '    if TYPE_CHECKING:',
  /* 57 */ '        import u',
  /* 58 */ 'if x:',
  /* 59 */ '    pass',
  /* 60 */ 'elif y:',
  /* 61 */ '    if TYPE_CHECKING:',
  /* 62 */ '        import v',
  /* 63 */ 'else:',
  /* 64 */ '    if TYPE_CHECKING:',
  /* 65 */ '        import w',
  /* 66 */ 'if typing.OTHER:', // post-implementation (sabotage #9): another attribute is not the form
  /* 67 */ '    import x',
].join('\n')}\n`;

/** A hand-built node: `fields` names a child by its index among `children`. */
function fake(
  type: string,
  children: readonly SyntaxNode[],
  text = '',
  fields: Readonly<Record<string, number>> = {},
): SyntaxNode {
  const at = { row: 0, column: 0 };
  return {
    type,
    startPosition: at,
    endPosition: at,
    startIndex: 0,
    endIndex: 0,
    namedChildren: children,
    childForFieldName: (name) => {
      const i = fields[name];
      return i === undefined ? null : (children[i] ?? null);
    },
    text,
  };
}

/** Each block as `<first row>-<last row>`. */
const rows = (node: SyntaxNode) => `${node.startPosition.row}-${node.endPosition.row}`;

describe('python.ts typeCheckingBlocks (decision 152)', () => {
  it('the body of every `if TYPE_CHECKING:` and `if <name>.TYPE_CHECKING:`, at any depth, in source order', async () => {
    const got = await withRoot(SOURCE, (root) =>
      pythonAdapter.typeCheckingBlocks?.(root)?.map(rows),
    );
    expect(got).toEqual([
      '2-2', // module level
      '8-11', // typing.TYPE_CHECKING, its try and except included
      '26-26', // a class body
      '29-30', // t.TYPE_CHECKING in a METHOD
      '30-30', // inside another one
      '34-34', // a for body
      '37-37', // a for's else
      '40-40', // a while body
      '43-43', // a with body
      '49-49', // a case of a match in a decorated def
      '54-54', // an except clause
      '57-57', // a finally clause
      '62-62', // an elif branch of another if
      '65-65', // an else branch of another if
    ]);
  });

  // Post-implementation (sabotage #12): the pinned grammar's recovery never left an `if` inside an
  // ERROR in the forms probed, so a hand-built tree pins decision 95: an ERROR is never descended.
  it('an `if TYPE_CHECKING:` inside an ERROR node is no block; the same tree without the ERROR is one', () => {
    const block = fake('block', []);
    const guard = fake('if_statement', [fake('identifier', [], 'TYPE_CHECKING'), block], '', {
      condition: 0,
      consequence: 1,
    });
    expect(pythonAdapter.typeCheckingBlocks?.(fake('module', [fake('ERROR', [guard])]))).toEqual(
      [],
    );
    expect(pythonAdapter.typeCheckingBlocks?.(fake('module', [guard]))).toEqual([block]);
  });

  it('a file with none: no block', async () => {
    const got = await withRoot('import a\nif x:\n    import b\n', (root) =>
      pythonAdapter.typeCheckingBlocks?.(root),
    );
    expect(got).toEqual([]);
  });
});

describe('Pass B: IMPORT.is_type_only (decision 152)', () => {
  it('true for an import in a type-checking body at any depth, false everywhere else', async () => {
    const file = await withRoot(SOURCE, (root) =>
      createExtractor().extract({
        path: PATH,
        grammarId: 'python',
        root,
        revision_id: 'cd'.repeat(32),
        lineCount: 69,
      }),
    );
    if (file.kind !== 'ok') throw new Error(`expected ok, got ${file.kind}`);
    const byModule = Object.fromEntries(
      file.file.nodes
        .filter((n) => n.label === 'IMPORT')
        .map((n) => [n.properties['source_text'], n.properties['is_type_only']]),
    );
    expect(byModule).toStrictEqual({
      typing: false,
      a: true,
      b: false, // an elif branch, whatever its condition
      c: false, // the else branch
      d: true,
      f: true, // the except of a try inside the body
      g: false, // a parenthesised condition is not the form
      h: false,
      i: false, // a.b.TYPE_CHECKING: the object is not a name
      j: false,
      o: false,
      p: false,
      k: true,
      l: true,
      m: true,
      n: true,
      q: true,
      r: true,
      s: true,
      t: true,
      u: true,
      v: true,
      w: true,
      x: false,
    });
  });
});
