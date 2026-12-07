// Decision 327 (U11.5 L6.2a): @cpg/extract's SyntaxNode carries tree-sitter's `hasError`, and the
// TypeScript statement reader answers no tier for a METHOD body whose flag is true. This pins the flag
// on both real runtimes (the native addon C-PARSE serves, and web-tree-sitter, whose Node the extract
// contract also admits), so it cannot silently go missing from either. The fixture's only damage is an
// anonymous MISSING ")": no ERROR node, and no zero-width named node, so only the flag sees it.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { Language, Parser } from 'web-tree-sitter';
import type { GrammarRef } from './contract';
import { loadNativeParser, type NativeParser } from './native';
import { BUILTIN_LANGUAGES } from './registry';

const ADDON_DIR = join(__dirname, '../native/dist');
/**
 * The wasm a grammar ref names, at its package anchor (`<package dir>/wasm`, as resolveGrammarDir finds
 * it), gunzipped when it is `.gz`: typescript and tsx are vendored in @cpg/parse (decision 337d).
 */
function oracleWasm(ref: GrammarRef): Uint8Array {
  const dir = join(dirname(require.resolve(`${ref.packageName}/package.json`)), 'wasm');
  const bytes = readFileSync(join(dir, ref.wasmFile));
  return ref.wasmFile.endsWith('.gz') ? gunzipSync(bytes) : bytes;
}

/** The node shape both runtimes give, as far as this test reads it. */
interface Flagged {
  readonly type: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly hasError: boolean;
  readonly namedChildren: readonly (Flagged | null)[];
  childForFieldName(name: string): Flagged | null;
}

const DAMAGED = 'function f() { if (a { g(); } }\n';
const VALID = 'function f() { if (a) { g(); } }\n';
const ASI = 'function f() {\n  g()\n  h()\n}\n';

let native: NativeParser;
let wasm: Parser;
beforeAll(async () => {
  native = loadNativeParser({ dir: ADDON_DIR });
  await Parser.init();
  wasm = new Parser();
  const ref = BUILTIN_LANGUAGES.find((r) => r.id === 'typescript')?.grammar;
  if (ref === undefined) throw new Error('no builtin typescript');
  wasm.setLanguage(await Language.load(oracleWasm(ref)));
});

/** `function f`'s body, from the program's first named child. */
function bodyOf(root: Flagged): Flagged {
  const body = root.namedChildren[0]?.childForFieldName('body');
  if (body === null || body === undefined) throw new Error('no body');
  return body;
}

/** Every named descendant of `node`, `node` itself excluded. */
function descendants(node: Flagged): Flagged[] {
  const out: Flagged[] = [];
  for (const child of node.namedChildren) {
    if (child === null) continue;
    out.push(child, ...descendants(child));
  }
  return out;
}

const runtimes: readonly (readonly [string, (source: string) => Flagged])[] = [
  [
    'native',
    (source) => {
      const tree = native.parse('typescript', source);
      if (tree === undefined) throw new Error('no typescript grammar');
      return tree.root;
    },
  ],
  [
    'wasm',
    (source) => {
      const tree = wasm.parse(source);
      if (tree === null) throw new Error('no tree');
      return tree.rootNode;
    },
  ],
];

describe.each(runtimes)('hasError on the %s runtime (decision 327)', (_name, parse) => {
  it('is true on a body whose only damage is an anonymous MISSING token', () => {
    const body = bodyOf(parse(DAMAGED));
    expect(body.hasError).toBe(true);
    const named = descendants(body);
    expect(named.filter((node) => node.type === 'ERROR')).toEqual([]);
    expect(named.filter((node) => node.startIndex === node.endIndex)).toEqual([]);
  });

  it('is false on the same body written correctly, and on one relying on semicolon insertion', () => {
    expect(bodyOf(parse(VALID)).hasError).toBe(false);
    expect(bodyOf(parse(ASI)).hasError).toBe(false);
  });
});
