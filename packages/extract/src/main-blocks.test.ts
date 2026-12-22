// Script-only Python imports (controller decision 164b, owner decision 1C, U6c.2d), on real trees
// (the pinned wasm grammar). Expected values come from the decision and python.ts's mainBlocks doc,
// never from running the code: an import in the BODY (not an elif or else branch) of `if __name__ ==
// "__main__":` or `if "__main__" == __name__:` (either quote), at any depth, is main-only; no other
// condition is. Rows are 0-based, counted by hand from the source; the grammar's shapes
// (comparison_operator with an `operators` field, a parenthesized_expression, a chained comparison)
// were probed on the pinned grammar before RED.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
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
const PATH = wsPath('script.py');

/** Parses `source` as script.py, hands its root to `use`, and releases the tree whatever happens. */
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
  /*  0 */ 'import top',
  /*  1 */ 'if __name__ == "__main__":',
  /*  2 */ '    import a',
  /*  3 */ "elif __name__ == '__main__':",
  /*  4 */ '    import b',
  /*  5 */ 'else:',
  /*  6 */ '    import c',
  /*  7 */ "if '__main__' == __name__:",
  /*  8 */ '    try:',
  /*  9 */ '        from d import e',
  /* 10 */ '    except ImportError:',
  /* 11 */ '        import f',
  /* 12 */ 'if (__name__ == "__main__"):',
  /* 13 */ '    import g',
  /* 14 */ 'if __name__ != "__main__":',
  /* 15 */ '    import h',
  /* 16 */ 'if __name__ is "__main__":',
  /* 17 */ '    import i',
  /* 18 */ 'if __name__ == "__main__" == x:',
  /* 19 */ '    import j',
  /* 20 */ 'if __name__ == "__main__" and x:',
  /* 21 */ '    import k',
  /* 22 */ 'if __name__ == r"__main__":',
  /* 23 */ '    import l',
  /* 24 */ 'if __name__ == """__main__""":',
  /* 25 */ '    import m',
  /* 26 */ 'if __name__ == "__mainx__":',
  /* 27 */ '    import n',
  /* 28 */ 'if __file__ == "__main__":',
  /* 29 */ '    import o',
  /* 30 */ 'if x.__name__ == "__main__":',
  /* 31 */ '    import p',
  /* 32 */ 'if __name__ == __name__:',
  /* 33 */ '    import q',
  /* 34 */ 'if "__main__" == "__main__":',
  /* 35 */ '    import r',
  /* 36 */ 'if __name__ in "__main__":',
  /* 37 */ '    import s',
  /* 38 */ 'class K:',
  /* 39 */ "    if __name__ == '__main__':",
  /* 40 */ '        import t',
  /* 41 */ 'def fn():',
  /* 42 */ '    for x in y:',
  /* 43 */ '        if "__main__" == __name__:',
  /* 44 */ '            import u',
  /* 45 */ 'if x:',
  /* 46 */ '    pass',
  /* 47 */ 'elif y:',
  /* 48 */ '    if __name__ == "__main__":',
  /* 49 */ '        import v',
  /* 50 */ 'if __name__ == "__main__":',
  /* 51 */ '    if TYPE_CHECKING:',
  /* 52 */ '        import w',
  /* 53 */ '    def main():',
  /* 54 */ '        import z',
  /* 55 */ 'if not __name__ == "__main__":',
  /* 56 */ '    import y',
].join('\n')}\n`;

/** Each block as `<first row>-<last row>`. */
const rows = (node: SyntaxNode) => `${node.startPosition.row}-${node.endPosition.row}`;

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

describe('python.ts mainBlocks (decision 164b)', () => {
  it('the body of every `if __name__ == "__main__":` in either order and quote, at any depth, in source order', async () => {
    const got = await withRoot(SOURCE, (root) => pythonAdapter.mainBlocks?.(root)?.map(rows));
    expect(got).toEqual([
      '2-2', // module level, double quotes
      '8-11', // '__main__' == __name__, its try and except included
      '40-40', // a class body
      '44-44', // a for body in a def
      '49-49', // inside the elif branch of another if
      '51-54', // a TYPE_CHECKING block and a def inside it
    ]);
  });

  // Decision 95: an ERROR is never descended. A hand-built tree, as for typeCheckingBlocks.
  it('a guard inside an ERROR node is no block; the same tree without the ERROR is one', () => {
    const block = fake('block', []);
    const condition = fake(
      'comparison_operator',
      [fake('identifier', [], '__name__'), fake('string', [], '"__main__"')],
      '__name__ == "__main__"',
    );
    const withOperator: SyntaxNode = {
      ...condition,
      childForFieldName: (name) => (name === 'operators' ? fake('==', [], '==') : null),
    };
    const guard = fake('if_statement', [withOperator, block], '', { condition: 0, consequence: 1 });
    expect(pythonAdapter.mainBlocks?.(fake('module', [fake('ERROR', [guard])]))).toEqual([]);
    expect(pythonAdapter.mainBlocks?.(fake('module', [guard]))).toEqual([block]);
    // The operator is read from the `operators` field: without it, no block.
    const noOperator = fake('if_statement', [condition, block], '', {
      condition: 0,
      consequence: 1,
    });
    expect(pythonAdapter.mainBlocks?.(fake('module', [noOperator]))).toEqual([]);
  });

  // Round two (review r2-7): a block inside another is found too, after it (pre-order).
  it('a main block inside another one is its own block too', async () => {
    const source = 'if __name__ == "__main__":\n    if __name__ == "__main__":\n        import a\n';
    const got = await withRoot(source, (root) => pythonAdapter.mainBlocks?.(root)?.map(rows));
    expect(got).toEqual(['1-2', '2-2']);
  });

  it('a file with none: no block', async () => {
    const got = await withRoot('import a\nif x:\n    import b\n', (root) =>
      pythonAdapter.mainBlocks?.(root),
    );
    expect(got).toEqual([]);
  });
});

describe('Pass B: IMPORT.is_main_only (decision 164b)', () => {
  it('true for an import in a main block at any depth, absent everywhere else; is_type_only unchanged', async () => {
    const outcome = await withRoot(SOURCE, (root) =>
      createExtractor().extract({
        path: PATH,
        grammarId: 'python',
        root,
        revision_id: 'ab'.repeat(32),
        lineCount: 58,
      }),
    );
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    const imports = outcome.file.nodes.filter((n) => n.label === 'IMPORT');
    const mainOnly = Object.fromEntries(
      imports.map((n) => [
        n.properties['source_text'],
        'is_main_only' in n.properties ? n.properties['is_main_only'] : 'absent',
      ]),
    );
    expect(mainOnly).toStrictEqual({
      top: 'absent',
      a: true,
      b: 'absent', // an elif branch, whatever its condition
      c: 'absent', // the else branch
      d: true,
      f: true, // the except of a try inside the body
      g: 'absent', // a parenthesised condition is not the form
      h: 'absent',
      i: 'absent',
      j: 'absent', // a chained comparison
      k: 'absent',
      l: 'absent', // a prefixed string
      m: 'absent', // a triple-quoted string
      n: 'absent',
      o: 'absent',
      p: 'absent',
      q: 'absent', // no string
      r: 'absent', // no __name__
      s: 'absent', // `in`
      t: true,
      u: true,
      v: true,
      w: true,
      z: true, // a def's import inside the body: main-only too (it is in the block)
      y: 'absent', // `not ...` is not the form
    });
    const typeOnly = imports
      .filter((n) => n.properties['is_type_only'] === true)
      .map((n) => n.properties['source_text']);
    expect(typeOnly).toEqual(['w']);
  });

  it('an import in a main block keeps its id, DECLARES and ref site (only the mark is new)', async () => {
    const outcome = await withRoot('if __name__ == "__main__":\n    from m import x\n', (root) =>
      createExtractor().extract({
        path: PATH,
        grammarId: 'python',
        root,
        revision_id: 'ab'.repeat(32),
        lineCount: 3,
      }),
    );
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    const imp = outcome.file.nodes.find((n) => n.label === 'IMPORT');
    expect([imp?.id, imp?.properties]).toStrictEqual([
      'file:script.py:IMPORT:$root:0',
      {
        source_text: 'm',
        imported_names: ['x'],
        bound_names: ['x'],
        bound_imports: ['x'],
        is_type_only: false,
        is_main_only: true,
        status: 'ready',
      },
    ]);
    expect(withoutUses(outcome.file).refSites.map((s) => `${s.id} ${s.kind}`)).toEqual([
      'file:script.py:IMPORT:$root:0#0 import',
    ]);
  });
});
