// L5f (owner decision 328 (a); controller decisions 327, 328b, 328c): syntaxErrorOf, the first damage in
// a parse tree, on real trees (the pinned wasm grammars). Expected values come from the L5f spec's R2
// rule; each tree shape the value depends on (where the ERROR or MISSING sits) is guarded in the test.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type { SyntaxNode } from './contract';
import { syntaxErrorOf } from './syntax-error';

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

type Lang = 'python' | 'typescript';

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

/** Parses `text` as `language` and runs `use` on its root, releasing the tree whatever happens. */
async function onTree<T>(text: string, language: Lang, use: (root: SyntaxNode) => T): Promise<T> {
  const key = wsPath(language === 'python' ? 'm.py' : 'm.ts');
  const parsed = await service.parse({ key, text, language });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    return use(parsed.handle.root);
  } finally {
    parsed.handle.release();
  }
}

/** The named nodes in pre-order, as `type@row:column`, with `!` for hasError and `~` for zero width. */
function shape(root: SyntaxNode): string[] {
  const out: string[] = [];
  const visit = (n: SyntaxNode) => {
    const flags = `${n.hasError === true ? '!' : ''}${n.startIndex === n.endIndex ? '~' : ''}`;
    out.push(`${n.type}@${String(n.startPosition.row)}:${String(n.startPosition.column)}${flags}`);
    for (const c of n.namedChildren) visit(c);
  };
  visit(root);
  return out;
}

/** The nodes of `shape` that are an ERROR or zero-width. */
const damaged = (root: SyntaxNode) =>
  shape(root).filter((s) => s.startsWith('ERROR@') || s.endsWith('~'));

/** The nodes of `shape` whose hasError is true. */
const flagged = (root: SyntaxNode) => shape(root).filter((s) => s.includes('!'));

describe('syntaxErrorOf (L5f, R2)', () => {
  it('gives undefined for a clean Python and a clean TypeScript tree', async () => {
    const py = await onTree('def f():\n    return 1\n', 'python', (root) => {
      expect(root.hasError).toBe(false);
      return syntaxErrorOf(root);
    });
    const ts = await onTree(
      'export function f(): number {\n  return 1;\n}\n',
      'typescript',
      (root) => {
        expect(root.hasError).toBe(false);
        return syntaxErrorOf(root);
      },
    );
    expect([py, ts]).toEqual([undefined, undefined]);
  });

  it('gives `error` at the start of an ERROR node', async () => {
    const value = await onTree('x = 1\ny = [1,\nz = 2\n', 'python', (root) => {
      expect(damaged(root)).toEqual(['ERROR@1:2!']);
      return syntaxErrorOf(root);
    });
    expect(value).toBe('2:2 error');
  });

  it('gives `missing` at a zero-width named node (a named MISSING)', async () => {
    const py = await onTree('x = a[]\n', 'python', (root) => {
      expect(damaged(root)).toEqual(['identifier@0:6!~']);
      return syntaxErrorOf(root);
    });
    const ts = await onTree('const x = {a: };\n', 'typescript', (root) => {
      expect(damaged(root)).toEqual(['identifier@0:13!~']);
      return syntaxErrorOf(root);
    });
    expect([py, ts]).toEqual(['1:6 missing', '1:13 missing']);
  });

  it('gives `missing-token` at the smallest named node holding an anonymous MISSING', async () => {
    const value = await onTree(
      'def f():\n    for x in (a, b:\n        pass\n',
      'python',
      (root) => {
        // No ERROR, no zero-width named node; the flag leads to the `tuple` and no named child of it
        // carries it (the missing `)` is anonymous).
        expect(damaged(root)).toEqual([]);
        expect(flagged(root)).toEqual([
          'module@0:0!',
          'function_definition@0:0!',
          'block@1:4!',
          'for_statement@1:4!',
          'tuple@1:13!',
        ]);
        return syntaxErrorOf(root);
      },
    );
    expect(value).toBe('2:13 missing-token');
  });

  it('gives `1:0 error` for an ERROR root', async () => {
    const value = await onTree('class C:\n    def f(self', 'python', (root) => {
      expect(shape(root)[0]).toBe('ERROR@0:0!');
      return syntaxErrorOf(root);
    });
    expect(value).toBe('1:0 error');
  });

  it('stops at an ERROR that holds a flagged zero-width named node: `error`, not `missing`', async () => {
    const value = await onTree('f(a[], b\n', 'python', (root) => {
      // The ERROR at 0:0 is the root's first flagged child; inside it the `subscript` holds the
      // zero-width identifier at 0:4. R2 stops at the ERROR, never descending to the MISSING.
      expect(flagged(root)).toEqual([
        'module@0:0!',
        'ERROR@0:0!',
        'subscript@0:2!',
        'identifier@0:4!~',
      ]);
      return syntaxErrorOf(root);
    });
    expect(value).toBe('1:0 error');
  });

  it('takes the first damage in pre-order when there are two', async () => {
    const tokenFirst = 'def f():\n    for x in (a, b:\n        pass\ny = [1,\nz = 2\n';
    const errorFirst = 'y = [1,\nz = 2\ndef f():\n    for x in (a, b:\n        pass\n';
    const a = await onTree(tokenFirst, 'python', (root) => {
      expect(damaged(root)).toEqual(['ERROR@3:2!']);
      return syntaxErrorOf(root);
    });
    const b = await onTree(errorFirst, 'python', (root) => {
      expect(damaged(root)).toEqual(['ERROR@0:2!']);
      expect(shape(root).filter((s) => s.startsWith('tuple@'))).toEqual(['tuple@3:13!']);
      return syntaxErrorOf(root);
    });
    expect([a, b]).toEqual(['2:13 missing-token', '1:2 error']);
  });

  it('counts the column in UTF-16 code units after a non-BMP character', async () => {
    const text = "const s = '😀' + b.;\n";
    // The emoji is two UTF-16 units and four UTF-8 bytes: column 18 in units, 20 in bytes.
    expect(['😀'.length, Buffer.byteLength('😀')]).toEqual([2, 4]);
    const value = await onTree(text, 'typescript', (root) => {
      expect(damaged(root)).toEqual(['ERROR@0:18!']);
      return syntaxErrorOf(root);
    });
    expect(value).toBe('1:18 error');
  });

  it('pins fixtures/ladder/12-tsx-routing/ws/misrouted.ts read as typescript (decision 328c)', async () => {
    const path = join(__dirname, '../../../fixtures/ladder/12-tsx-routing/ws/misrouted.ts');
    const text = await readFile(path, 'utf8');
    expect(text).toBe('export function View() {\n  return <div>hi</div>;\n}\n');
    const value = await onTree(text, 'typescript', (root) => {
      // `<div>` reads as a type assertion, `/div>;` as a regex missing its closing `/` (anonymous):
      // no ERROR, no zero-width named node, and the flag's deepest named holder is the `regex`.
      expect(damaged(root)).toEqual([]);
      expect(flagged(root)).toEqual([
        'program@0:0!',
        'export_statement@0:0!',
        'function_declaration@0:7!',
        'statement_block@0:23!',
        'return_statement@1:2!',
        'type_assertion@1:9!',
        'binary_expression@1:14!',
        'regex@1:17!',
      ]);
      return syntaxErrorOf(root);
    });
    expect(value).toBe('2:17 missing-token');
  });

  it('gives `error` for `export type * from` in typescript', async () => {
    const value = await onTree("export type * from './x';\n", 'typescript', (root) => {
      expect(damaged(root)).toEqual(['ERROR@0:7!']);
      return syntaxErrorOf(root);
    });
    expect(value).toBe('1:7 error');
  });

  it('gives undefined for a tree without hasError true, whatever it holds', () => {
    const error: SyntaxNode = {
      type: 'ERROR',
      startPosition: { row: 0, column: 0 },
      endPosition: { row: 0, column: 1 },
      startIndex: 0,
      endIndex: 1,
      namedChildren: [],
      childForFieldName: () => null,
      text: ')',
    };
    const root: SyntaxNode = { ...error, type: 'module', namedChildren: [error] };
    expect([syntaxErrorOf(root), syntaxErrorOf({ ...root, hasError: false })]).toEqual([
      undefined,
      undefined,
    ]);
  });
});

// D2 (controller decision 346d; C-EXTRACT, C-SCHEMA FILE.syntax_error): the adapter's misread point is
// reported as kind `misread` when it comes before the tree's first damage, by row and then column; at
// the same point the damage wins, and with no misread point the L5f value stands.
describe('syntaxErrorOf with a misread point (D2)', () => {
  it('reports the earlier of the misread point and the first damage', async () => {
    const values = await onTree('x = 1\ny = [1,\nz = 2\n', 'python', (root) => {
      expect(damaged(root)).toEqual(['ERROR@1:2!']);
      return [
        syntaxErrorOf(root, { row: 1, column: 1 }),
        syntaxErrorOf(root, { row: 0, column: 50 }),
        syntaxErrorOf(root, { row: 1, column: 2 }),
        syntaxErrorOf(root, { row: 1, column: 3 }),
        syntaxErrorOf(root, { row: 2, column: 0 }),
        syntaxErrorOf(root, undefined),
      ];
    });
    expect(values).toEqual([
      '2:1 misread',
      '1:50 misread',
      '2:2 error',
      '2:2 error',
      '2:2 error',
      '2:2 error',
    ]);
  });

  it('reports a misread point in a tree with no damage', async () => {
    const values = await onTree('x = 1\n', 'python', (root) => [
      syntaxErrorOf(root, { row: 4, column: 7 }),
      syntaxErrorOf(root),
    ]);
    expect(values).toEqual(['5:7 misread', undefined]);
  });
});
