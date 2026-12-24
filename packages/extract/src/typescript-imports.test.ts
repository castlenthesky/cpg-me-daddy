// TypeScript and TSX import statements and `export ... from` (U6b.1b, sprint 85, controller decision
// 203), through the Extractor on real trees: the IMPORT nodes, their DECLARES, the import ref sites and
// the interfaceHash re-exports a file gives. Expected values were written by hand from:
// - decision 203(b): one IMPORT per statement. source_text is the module string's text between its
//   quotes, exact (escapes as written, never trimmed or normalised); relativeDepth is 0. A default
//   import binds {imported 'default'}; a named import or re-export binds one name each, a string name
//   by its content, a name with no `as` under itself; `* as ns`, `import x = require('m')` and
//   `export * as ns from` bind the whole module (no imported name); `export * from` is the wildcard
//   ('*', '*', nameParts ['*']). imported_names lists the bindings' imported names in source order.
//   alias only when there is exactly one binding and it was written with `as`. A site sits at the
//   imported name's token, never the alias (I20); a whole-module or wildcard site sits at the module
//   string (the only token naming the module: `*` is anonymous), its name part the module as written.
//   is_type_only only for a statement-level `import type` / `export type`. A re-export's bindings
//   are exported; a plain import's only when `export { a }`, `export default a` or `export = a`
//   names its local name, wherever that statement sits (Pass A's rule for declarations, I21), and
//   only at module level. A side-effect import is an IMPORT with no name and no site.
// - decision 203(c): what gives no IMPORT, each a row of typescript.test.ts's gap list: an import in a
//   namespace, module or ambient block, an import alias, a dynamic, `require()` or type-level import,
//   a re-export with import attributes (the pinned grammar misreads it), an unreadable statement.
// - decision 203(d): never invent, never drop silently. An ERROR directly in a statement before its
//   source, or a module string the grammar could not read (unclosed, holding an ERROR, empty), gives
//   no IMPORT: the grammar can take the next line's string as the source. Inside a clause an ERROR is
//   no binding, and a specifier holding one, or with an empty (MISSING) name or alias, is no binding;
//   the other specifiers keep theirs. A statement left with no binding is an IMPORT only in a
//   side-effect form. U+0000 in the module is no IMPORT, in a name no binding (I19: rewriting it
//   would invent text).
// - decision 205: each binding of an `export ... from` (named, `export *`, `export * as`) carries
//   `importBinding.reexport: true`; a plain import's binding never does, exported or not.
// - decision 204.2: an export specifier whose next non-comment sibling is an ERROR holding only `as`
//   (`export { a as } from 'm'`) is no binding; an ERROR holding anything else leaves it its binding.
// - Pass B (pass-b.ts emitImport, decision 92): `IMPORT:<METHOD or $root>:<n>` numbered in source order
//   per region, status ready, DECLARES from its lexical container, the site `<IMPORT id>#<k>` whose
//   scope is the METHOD's id or `$root`; interfaceHash (digest.ts, decision 94): an exported
//   declaration is [id, kind, signature], a re-export [local, 'reexport', module[:imported]], sorted
//   by JSON text, sha256 over the JSON list. Controller decision 206.1: with the file's own export
//   table (every TypeScript file but one whose root is an ERROR), sha256 over
//   `{"surface":<that list>,"exports":<each entry's [name, local or null], sorted by JSON
//   text>,"complete":<the table's>}`. The table is typescript-exports.test.ts's subject, so here it
//   is the one the extraction gives, folded into the hash of the hand-written entries.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatRange, isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutUses } from '../test/without-uses';
import type { ExtractedFile, ModuleExports } from './contract';
import { createExtractor } from './extractor';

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

/** Parses `source` at `path` (its extension picks the grammar, C-PARSE I5) and extracts it. */
async function extract(source: string, path: string): Promise<ExtractedFile> {
  if (!isWorkspacePath(path)) throw new Error(`${path} is not a workspace path`);
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${JSON.stringify(outcome)}`);
    return withoutUses(outcome.file);
  } finally {
    parsed.handle.release();
  }
}

/**
 * One bound name: where its site sits (`line:column`, the line 1-based as in a range), its name
 * parts, the imported name (undefined for a whole-module binding) and the local name.
 */
type Binding = readonly [
  at: string,
  nameParts: readonly string[],
  imported: string | undefined,
  local: string,
];

/** One IMPORT the file gives. */
interface Want {
  /** Its id's `<scope>:<ordinal>`: `$root:0`, `f:1`. */
  readonly at: string;
  readonly range: string;
  readonly source: string;
  readonly names: readonly string[];
  readonly bindings: readonly Binding[];
  readonly alias?: string;
  readonly typeOnly?: true;
  /** Every specifier is written `type X`: `type_specifiers_only` (loop 13 decision 587). */
  readonly typeSpecifiers?: true;
  /** An `export ... from` statement: each binding carries `reexport: true` (decision 205). */
  readonly reexport?: true;
}

const I = (
  at: string,
  range: string,
  source: string,
  names: readonly string[],
  bindings: readonly Binding[],
  extra: Pick<Want, 'alias' | 'typeOnly' | 'typeSpecifiers' | 'reexport'> = {},
): Want => ({ at, range, source, names, bindings, ...extra });

/** A re-export entry of the interfaceHash: [local, module[:imported]]. */
type ReExport = readonly [local: string, source: string];
/** An exported declaration's entry: [id, kind, signature]. */
type NodeEntry = readonly [id: string, kind: string, signature: string];

/**
 * C-EXTRACT's interfaceHash over hand-written entries: sorted by JSON text, sha256 of the list; with
 * an export table (decision 206.1), sha256 of `{"surface":<the list>,"exports":..,"complete":..}`.
 */
function hashOf(entries: readonly (readonly string[])[], table?: ModuleExports): string {
  const surface = `[${entries
    .map((entry) => JSON.stringify(entry))
    .toSorted()
    .join(',')}]`;
  const exports = `[${(table?.entries ?? [])
    .map((e) => JSON.stringify([e.name, e.local ?? null]))
    .toSorted()
    .join(',')}]`;
  const text =
    table === undefined
      ? surface
      : `{"surface":${surface},"exports":${exports},"complete":${String(table.complete)}}`;
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** The line a side-effect `import 'z';` sentinel sits on, as the file's first IMPORT. */
const Z = "\nimport 'z';";
const z = (line: number, ordinal = 0): Want =>
  I(`$root:${String(ordinal)}`, `${String(line)}:0-${String(line)}:11`, 'z', [], []);

/** What a file's imports give: its IMPORT nodes, the edges that touch one, its ref sites, its hash. */
interface ImportGraph {
  readonly imports: readonly unknown[];
  readonly edges: readonly string[];
  readonly sites: readonly unknown[];
  readonly interfaceHash: string;
  /** The file's own export table as extracted (decision 206.1 folds it into the hash). */
  readonly exports: ModuleExports | undefined;
}

/**
 * Extracts `source` and reads what its imports give: each IMPORT node (id, range, every property but
 * `file` and `revision_id`, a name range if it had one), every edge that touches an IMPORT, every
 * import ref site, and the interfaceHash. Sprint 88a (controller decision 224): a call's ref sites
 * (`import('m').then(f)`'s `then`, `require('fs')`) are typescript-calls.test.ts's subject, not read
 * here.
 */
async function graphOf(source: string, path = 'main.ts'): Promise<ImportGraph> {
  const file = await extract(source, path);
  return {
    imports: file.nodes
      .filter((n) => n.label === 'IMPORT')
      .map((n) => {
        const { file: _file, revision_id: _revision, ...properties } = n.properties;
        return {
          id: n.id,
          range: formatRange(n.range),
          ...(n.nameRange !== undefined ? { nameRange: formatRange(n.nameRange) } : {}),
          properties,
        };
      }),
    edges: file.edges
      .filter((e) => e.from.key.includes(':IMPORT:') || e.to.key.includes(':IMPORT:'))
      .map((e) => `${e.type} ${e.from.key} -> ${e.to.key}`),
    sites: file.refSites.filter((site) => site.kind === 'import'),
    interfaceHash: file.interfaceHash,
    exports: file.exports,
  };
}

/**
 * The graph `want` states, written out in full: each IMPORT with status ready and no name range, one
 * DECLARES from its container and no other edge (no IMPORTS: I11), one import site per binding, and
 * the hash of `nodeEntries` and `reexports` folded with `table`, the file's extracted export table.
 */
function expected(
  table: ModuleExports | undefined,
  want: readonly Want[],
  reexports: readonly ReExport[] = [],
  path = 'main.ts',
  nodeEntries: readonly NodeEntry[] = [],
): ImportGraph {
  const id = (w: Want) => `file:${path}:IMPORT:${w.at}`;
  const scope = (w: Want) => w.at.replace(/:\d+$/, '');
  const container = (w: Want) =>
    scope(w) === '$root' ? `file:${path}:MODULE:$root` : `file:${path}:METHOD:${scope(w)}`;
  return {
    imports: want.map((w) => ({
      id: id(w),
      range: w.range,
      properties: {
        source_text: w.source,
        imported_names: [...w.names],
        // Decision 270: entry k is binding k's local name, and its imported name or '' (whole module).
        bound_names: w.bindings.map((binding) => binding[3]),
        bound_imports: w.bindings.map((binding) => binding[2] ?? ''),
        ...(w.alias !== undefined ? { alias: w.alias } : {}),
        is_type_only: w.typeOnly === true,
        ...(w.typeSpecifiers === true ? { type_specifiers_only: true } : {}),
        // Loop 14 decision 665: an `export .. from` that hands on a name; `export {} from` hands on none.
        ...(w.reexport === true && w.bindings.length > 0 ? { is_reexport: true } : {}),
        status: 'ready',
      },
    })),
    edges: want.map((w) => `DECLARES ${container(w)} -> ${id(w)}`),
    sites: want.flatMap((w) =>
      w.bindings.map(([at, nameParts, imported, local], k) => {
        const [line = 0, column = 0] = at.split(':').map(Number);
        return {
          id: `${id(w)}#${String(k)}`,
          nodeId: id(w),
          filePath: path,
          kind: 'import',
          scope: scope(w) === '$root' ? '$root' : container(w),
          position: { row: line - 1, column },
          nameParts: [...nameParts],
          importBinding: {
            module: w.source,
            relativeDepth: 0,
            ...(imported !== undefined ? { imported } : {}),
            local,
            ...(w.reexport === true ? { reexport: true } : {}),
          },
        };
      }),
    ),
    interfaceHash: hashOf(
      [...nodeEntries, ...reexports.map(([local, from]) => [local, 'reexport', from])],
      table,
    ),
    exports: table,
  };
}

/** One table row; mutable so vitest's `it.each` spreads it as its callback's arguments. */
type Case = [name: string, source: string, want: readonly Want[], reexports?: ReExport[]];

describe('import statements (decision 203(b))', () => {
  it.each<Case>([
    [
      'a default import',
      "import a from './m';",
      [I('$root:0', '1:0-1:20', './m', ['default'], [['1:7', ['default'], 'default', 'a']])],
    ],
    [
      'named imports, one renamed: two bindings, so no alias',
      "import { b, c as d } from 'm';",
      [
        I(
          '$root:0',
          '1:0-1:30',
          'm',
          ['b', 'c'],
          [
            ['1:9', ['b'], 'b', 'b'],
            ['1:12', ['c'], 'c', 'd'],
          ],
        ),
      ],
    ],
    [
      'one renamed named import: its alias',
      "import { b as c } from 'm';",
      [I('$root:0', '1:0-1:27', 'm', ['b'], [['1:9', ['b'], 'b', 'c']], { alias: 'c' })],
    ],
    [
      'one named import with no `as`: no alias',
      "import { b } from 'm';",
      [I('$root:0', '1:0-1:22', 'm', ['b'], [['1:9', ['b'], 'b', 'b']])],
    ],
    [
      'a namespace import: the whole module, its alias, the site at the module string',
      "import * as ns from 'm';",
      [I('$root:0', '1:0-1:24', 'm', [], [['1:20', ['m'], undefined, 'ns']], { alias: 'ns' })],
    ],
    [
      'a default and named imports, in source order',
      "import React, { useState, useEffect as fx } from 'react';",
      [
        I(
          '$root:0',
          '1:0-1:57',
          'react',
          ['default', 'useState', 'useEffect'],
          [
            ['1:7', ['default'], 'default', 'React'],
            ['1:16', ['useState'], 'useState', 'useState'],
            ['1:26', ['useEffect'], 'useEffect', 'fx'],
          ],
        ),
      ],
    ],
    [
      'a default and a namespace import',
      "import h, * as ns from 'm';",
      [
        I(
          '$root:0',
          '1:0-1:27',
          'm',
          ['default'],
          [
            ['1:7', ['default'], 'default', 'h'],
            ['1:23', ['m'], undefined, 'ns'],
          ],
        ),
      ],
    ],
    [
      'a string name reads as its content',
      'import { "a-b" as ab } from \'m\';',
      [I('$root:0', '1:0-1:32', 'm', ['a-b'], [['1:9', ['a-b'], 'a-b', 'ab']], { alias: 'ab' })],
    ],
    [
      'default as a named import',
      "import { default as D } from 'm';",
      [
        I('$root:0', '1:0-1:33', 'm', ['default'], [['1:9', ['default'], 'default', 'D']], {
          alias: 'D',
        }),
      ],
    ],
    [
      'import type: type-only',
      "import type { T } from './t';",
      [I('$root:0', '1:0-1:29', './t', ['T'], [['1:14', ['T'], 'T', 'T']], { typeOnly: true })],
    ],
    [
      'import type of a default',
      "import type D from './d';",
      [
        I('$root:0', '1:0-1:25', './d', ['default'], [['1:12', ['default'], 'default', 'D']], {
          typeOnly: true,
        }),
      ],
    ],
    [
      'import type of a namespace',
      "import type * as N from './n';",
      [
        I('$root:0', '1:0-1:30', './n', [], [['1:24', ['./n'], undefined, 'N']], {
          alias: 'N',
          typeOnly: true,
        }),
      ],
    ],
    [
      'an inline type is not type-only',
      "import { type T, V } from './m';",
      [
        I(
          '$root:0',
          '1:0-1:32',
          './m',
          ['T', 'V'],
          [
            ['1:14', ['T'], 'T', 'T'],
            ['1:17', ['V'], 'V', 'V'],
          ],
        ),
      ],
    ],
    [
      'every name an inline type: still not type-only',
      "import { type T } from './m';",
      [
        I('$root:0', '1:0-1:29', './m', ['T'], [['1:14', ['T'], 'T', 'T']], {
          typeSpecifiers: true,
        }),
      ],
    ],
    [
      '`import type from`: a default import named type, not type-only',
      "import type from './m';",
      [I('$root:0', '1:0-1:23', './m', ['default'], [['1:7', ['default'], 'default', 'type']])],
    ],
    [
      'a comment between import and type: still type-only',
      "import /* c */ type { T } from 't';",
      [I('$root:0', '1:0-1:35', 't', ['T'], [['1:22', ['T'], 'T', 'T']], { typeOnly: true })],
    ],
    [
      'import = require: the whole module, no `as`, so no alias',
      "import fs = require('node:fs');",
      [I('$root:0', '1:0-1:31', 'node:fs', [], [['1:20', ['node:fs'], undefined, 'fs']])],
    ],
    [
      'import type = require: type-only',
      "import type fs = require('fs');",
      [
        I('$root:0', '1:0-1:31', 'fs', [], [['1:25', ['fs'], undefined, 'fs']], {
          typeOnly: true,
        }),
      ],
    ],
    [
      'a side-effect import: no name, no site',
      "import './polyfill';",
      [I('$root:0', '1:0-1:20', './polyfill', [], [])],
    ],
    [
      'empty braces: a side-effect import',
      "import {} from 'm';",
      [I('$root:0', '1:0-1:19', 'm', [], [])],
    ],
    [
      'the module as written: double quotes, dot segments, a query',
      'import a from "../x/./y.js?raw";',
      [
        I(
          '$root:0',
          '1:0-1:32',
          '../x/./y.js?raw',
          ['default'],
          [['1:7', ['default'], 'default', 'a']],
        ),
      ],
    ],
    [
      'the module as written: an escape kept, not decoded',
      "import a from 'x\\u0041';",
      [I('$root:0', '1:0-1:24', 'x\\u0041', ['default'], [['1:7', ['default'], 'default', 'a']])],
    ],
    [
      'import attributes: the module and the name, the range the whole statement',
      "import d from './d.json' with { type: 'json' };",
      [I('$root:0', '1:0-1:47', './d.json', ['default'], [['1:7', ['default'], 'default', 'd']])],
    ],
    [
      'a statement over several lines',
      "import {\n  a,\n  b as c,\n} from 'm';",
      [
        I(
          '$root:0',
          '1:0-4:11',
          'm',
          ['a', 'b'],
          [
            ['2:2', ['a'], 'a', 'a'],
            ['3:2', ['b'], 'b', 'c'],
          ],
        ),
      ],
    ],
    [
      'columns in UTF-16 code units (I23)',
      'import { "\u{1F600}" as e, f } from \'m\';',
      [
        I(
          '$root:0',
          '1:0-1:33',
          'm',
          ['\u{1F600}', 'f'],
          [
            ['1:9', ['\u{1F600}'], '\u{1F600}', 'e'],
            ['1:20', ['f'], 'f', 'f'],
          ],
        ),
      ],
    ],
    // Round two (review F1): alias comes from a written `as`, even one that renames nothing.
    [
      '`a as a`: written with `as`, so its alias',
      "import { a as a } from 'm';",
      [I('$root:0', '1:0-1:27', 'm', ['a'], [['1:9', ['a'], 'a', 'a']], { alias: 'a' })],
    ],
    // Round two (review F2): the keyword prefix never reads a comment's words.
    [
      'a comment saying type is not the keyword',
      "import /* type */ a from 'm';",
      [I('$root:0', '1:0-1:29', 'm', ['default'], [['1:18', ['default'], 'default', 'a']])],
    ],
    // Round two (review F3): a side-effect form keeps its statement-level `type`.
    [
      'import type {}: a type-only side-effect form',
      "import type {} from 'm';",
      [I('$root:0', '1:0-1:24', 'm', [], [], { typeOnly: true })],
    ],
    // Round two (review F5): a comment inside the braces leaves them empty.
    [
      'braces holding only a comment: a side-effect import',
      "import { /* c */ } from 'm';",
      [I('$root:0', '1:0-1:28', 'm', [], [])],
    ],
    // Round two (review F6): single quotes read the same, and an escape stays as written in either.
    [
      'a single-quoted string name',
      "import { 'a-b' as ab } from 'm';",
      [I('$root:0', '1:0-1:32', 'm', ['a-b'], [['1:9', ['a-b'], 'a-b', 'ab']], { alias: 'ab' })],
    ],
    [
      'the module as written: an escape in double quotes kept, not decoded',
      'import a from "x\\u0041";',
      [I('$root:0', '1:0-1:24', 'x\\u0041', ['default'], [['1:7', ['default'], 'default', 'a']])],
    ],
    // Round two (review F8): never trimmed.
    [
      'the module as written: spaces kept',
      "import a from ' m ';",
      [I('$root:0', '1:0-1:20', ' m ', ['default'], [['1:7', ['default'], 'default', 'a']])],
    ],
    ['a module of one space is not empty', "import ' ';", [I('$root:0', '1:0-1:11', ' ', [], [])]],
  ])('%s', async (_name, source, want, reexports = []) => {
    const got = await graphOf(source);
    expect(got).toStrictEqual(expected(got.exports, want, reexports));
  });
});

describe('re-exports: export ... from (decision 203(b))', () => {
  it.each<Case>([
    [
      'named re-exports: each binding exported',
      "export { a, b as c } from './m';",
      [
        I(
          '$root:0',
          '1:0-1:32',
          './m',
          ['a', 'b'],
          [
            ['1:9', ['a'], 'a', 'a'],
            ['1:12', ['b'], 'b', 'c'],
          ],
        ),
      ],
      [
        ['a', './m:a'],
        ['c', './m:b'],
      ],
    ],
    [
      'one renamed re-export: its alias',
      "export { b as c } from './m';",
      [I('$root:0', '1:0-1:29', './m', ['b'], [['1:9', ['b'], 'b', 'c']], { alias: 'c' })],
      [['c', './m:b']],
    ],
    [
      'export *: the wildcard, its site at the module string',
      "export * from './m';",
      [I('$root:0', '1:0-1:20', './m', ['*'], [['1:14', ['*'], '*', '*']])],
      [['*', './m:*']],
    ],
    [
      'export * as ns: the whole module, its alias',
      "export * as ns from './m';",
      [I('$root:0', '1:0-1:26', './m', [], [['1:20', ['./m'], undefined, 'ns']], { alias: 'ns' })],
      [['ns', './m']],
    ],
    [
      'export * as a string name',
      'export * as "x-y" from \'./m\';',
      [
        I('$root:0', '1:0-1:29', './m', [], [['1:23', ['./m'], undefined, 'x-y']], {
          alias: 'x-y',
        }),
      ],
      [['x-y', './m']],
    ],
    [
      'export type from: type-only',
      "export type { T } from './t';",
      [I('$root:0', '1:0-1:29', './t', ['T'], [['1:14', ['T'], 'T', 'T']], { typeOnly: true })],
      [['T', './t:T']],
    ],
    [
      'an inline type re-export is not type-only',
      "export { type T } from './t';",
      [
        I('$root:0', '1:0-1:29', './t', ['T'], [['1:14', ['T'], 'T', 'T']], {
          typeSpecifiers: true,
        }),
      ],
      [['T', './t:T']],
    ],
    [
      'the default re-exported as itself',
      "export { default } from './m';",
      [I('$root:0', '1:0-1:30', './m', ['default'], [['1:9', ['default'], 'default', 'default']])],
      [['default', './m:default']],
    ],
    [
      'the default renamed, and a name re-exported as the default',
      "export { default as X, y as default } from './m';",
      [
        I(
          '$root:0',
          '1:0-1:49',
          './m',
          ['default', 'y'],
          [
            ['1:9', ['default'], 'default', 'X'],
            ['1:23', ['y'], 'y', 'default'],
          ],
        ),
      ],
      [
        ['X', './m:default'],
        ['default', './m:y'],
      ],
    ],
    [
      'string names, renamed and not',
      'export { "a-b" as ab, c as "c-d", "e-f" } from \'m\';',
      [
        I(
          '$root:0',
          '1:0-1:51',
          'm',
          ['a-b', 'c', 'e-f'],
          [
            ['1:9', ['a-b'], 'a-b', 'ab'],
            ['1:22', ['c'], 'c', 'c-d'],
            ['1:34', ['e-f'], 'e-f', 'e-f'],
          ],
        ),
      ],
      [
        ['ab', 'm:a-b'],
        ['c-d', 'm:c'],
        ['e-f', 'm:e-f'],
      ],
    ],
    [
      'export {} from: a side-effect form, nothing re-exported',
      "export {} from './m';",
      [I('$root:0', '1:0-1:21', './m', [], [])],
    ],
    // Round two (review F1, F2, F3, F5, F6, F7).
    [
      '`a as a` re-exported: its alias',
      "export { a as a } from 'm';",
      [I('$root:0', '1:0-1:27', 'm', ['a'], [['1:9', ['a'], 'a', 'a']], { alias: 'a' })],
      [['a', 'm:a']],
    ],
    [
      'a comment saying type is not the keyword',
      "export /* type */ { a } from 'm';",
      [I('$root:0', '1:0-1:33', 'm', ['a'], [['1:20', ['a'], 'a', 'a']])],
      [['a', 'm:a']],
    ],
    [
      'a comment between export and type: still type-only',
      "export /* c */ type { T } from './t';",
      [I('$root:0', '1:0-1:37', './t', ['T'], [['1:22', ['T'], 'T', 'T']], { typeOnly: true })],
      [['T', './t:T']],
    ],
    [
      'export type {} from: a type-only side-effect form',
      "export type {} from 'm';",
      [I('$root:0', '1:0-1:24', 'm', [], [], { typeOnly: true })],
    ],
    [
      'braces holding only a comment: a side-effect re-export',
      "export { /* c */ } from 'm';",
      [I('$root:0', '1:0-1:28', 'm', [], [])],
    ],
    [
      'export * as a single-quoted name',
      "export * as 'x-y' from './m';",
      [
        I('$root:0', '1:0-1:29', './m', [], [['1:23', ['./m'], undefined, 'x-y']], {
          alias: 'x-y',
        }),
      ],
      [['x-y', './m']],
    ],
  ])('%s', async (_name, source, want, reexports = []) => {
    // Every statement here is an `export ... from`: each binding a re-export (decision 205).
    const marked = want.map((w): Want => ({ ...w, reexport: true }));
    const got = await graphOf(source);
    expect(got).toStrictEqual(expected(got.exports, marked, reexports));
  });
});

describe('a plain import is exported when its local name is (decision 203(b), I21)', () => {
  it.each<Case>([
    [
      'export { a } exports the imported a',
      "import { a } from './m';\nexport { a };",
      [I('$root:0', '1:0-1:24', './m', ['a'], [['1:9', ['a'], 'a', 'a']])],
      [['a', './m:a']],
    ],
    [
      'export default d',
      "import d from './m';\nexport default d;",
      [I('$root:0', '1:0-1:20', './m', ['default'], [['1:7', ['default'], 'default', 'd']])],
      [['d', './m:default']],
    ],
    [
      'an exported namespace import',
      "import * as ns from './m';\nexport { ns };",
      [I('$root:0', '1:0-1:26', './m', [], [['1:20', ['./m'], undefined, 'ns']], { alias: 'ns' })],
      [['ns', './m']],
    ],
    [
      'export = x',
      "import x = require('m');\nexport = x;",
      [I('$root:0', '1:0-1:24', 'm', [], [['1:19', ['m'], undefined, 'x']])],
      [['x', 'm']],
    ],
    [
      'the export statement before the import',
      "export { a };\nimport { a } from './m';",
      [I('$root:0', '2:0-2:24', './m', ['a'], [['2:9', ['a'], 'a', 'a']])],
      [['a', './m:a']],
    ],
    [
      'export { a as b }: the entry is the local name a',
      "import { a } from './m';\nexport { a as b };",
      [I('$root:0', '1:0-1:24', './m', ['a'], [['1:9', ['a'], 'a', 'a']])],
      [['a', './m:a']],
    ],
    [
      'an exported type-only import',
      "import type { T } from './t';\nexport type { T };",
      [I('$root:0', '1:0-1:29', './t', ['T'], [['1:14', ['T'], 'T', 'T']], { typeOnly: true })],
      [['T', './t:T']],
    ],
    [
      'the imported name is not the local one: nothing exported',
      "import { a as b } from './m';\nexport { a };",
      [I('$root:0', '1:0-1:29', './m', ['a'], [['1:9', ['a'], 'a', 'b']], { alias: 'b' })],
    ],
    [
      'an export-from of the same name re-exports the other module, not the import',
      "import { a } from './m';\nexport { a } from './n';",
      [
        I('$root:0', '1:0-1:24', './m', ['a'], [['1:9', ['a'], 'a', 'a']]),
        I('$root:1', '2:0-2:24', './n', ['a'], [['2:9', ['a'], 'a', 'a']], { reexport: true }),
      ],
      [['a', './n:a']],
    ],
    [
      'an import in a compound statement at module level is module level',
      "if (ok) {\n  import a from 'm';\n}\nexport { a };",
      [I('$root:0', '2:2-2:20', 'm', ['default'], [['2:9', ['default'], 'default', 'a']])],
      [['a', 'm:default']],
    ],
    [
      'an import in a function body is not module level: its own region, never exported',
      "function f() {\n  import { a } from './m';\n}\nexport { a };",
      [I('f:0', '2:2-2:26', './m', ['a'], [['2:11', ['a'], 'a', 'a']])],
    ],
    // Round two (review F4): each binding on its own.
    [
      'two names imported, one exported: only that one',
      "import { a, b } from './m';\nexport { b };",
      [
        I(
          '$root:0',
          '1:0-1:27',
          './m',
          ['a', 'b'],
          [
            ['1:9', ['a'], 'a', 'a'],
            ['1:12', ['b'], 'b', 'b'],
          ],
        ),
      ],
      [['b', './m:b']],
    ],
  ])('%s', async (_name, source, want, reexports = []) => {
    const got = await graphOf(source);
    expect(got).toStrictEqual(expected(got.exports, want, reexports));
  });
});

describe('several statements and regions (decision 92)', () => {
  it('numbers import statements and re-exports in source order, a declaration between', async () => {
    const source = "import a from 'a';\nexport function f() {}\nexport * from 'b';\nimport 'c';";
    const got = await graphOf(source);
    expect(got).toStrictEqual(
      expected(
        got.exports,
        [
          I('$root:0', '1:0-1:18', 'a', ['default'], [['1:7', ['default'], 'default', 'a']]),
          I('$root:1', '3:0-3:18', 'b', ['*'], [['3:14', ['*'], '*', '*']], { reexport: true }),
          I('$root:2', '4:0-4:11', 'c', [], []),
        ],
        [['*', 'b:*']],
        'main.ts',
        [['file:main.ts:METHOD:f', 'function', 'f()']],
      ),
    );
  });

  it('numbers the imports of a function body in its own region, DECLARES from its METHOD', async () => {
    const source = "function f() {\n  import g from 'g';\n  import 'h';\n}";
    const got = await graphOf(source);
    expect(got).toStrictEqual(
      expected(got.exports, [
        I('f:0', '2:2-2:20', 'g', ['default'], [['2:9', ['default'], 'default', 'g']]),
        I('f:1', '3:2-3:13', 'h', [], []),
      ]),
    );
  });

  it('reads a .tsx file with the same table', async () => {
    const source =
      "import React, { useState } from 'react';\nexport { default as Button } from './button';\nconst App = () => <Button />;";
    const got = await graphOf(source, 'src/view.tsx');
    expect(got).toStrictEqual(
      expected(
        got.exports,
        [
          I(
            '$root:0',
            '1:0-1:40',
            'react',
            ['default', 'useState'],
            [
              ['1:7', ['default'], 'default', 'React'],
              ['1:16', ['useState'], 'useState', 'useState'],
            ],
          ),
          I(
            '$root:1',
            '2:0-2:45',
            './button',
            ['default'],
            [['2:9', ['default'], 'default', 'Button']],
            {
              alias: 'Button',
              reexport: true,
            },
          ),
        ],
        [['Button', './button:default']],
        'src/view.tsx',
      ),
    );
  });
});

describe('what gives no IMPORT: each a declared gap (decision 203(c)); the next statement is read', () => {
  it.each<Case>([
    // BMO-221: a literal import() is an IMPORT now; an empty literal specifier is still the gap.
    ['a dynamic import() of an empty literal', "import('').then(f);" + Z, [z(2)]],
    ['a require() call', "const fs = require('fs');" + Z, [z(2)]],
    ['a type-level import()', "let t: import('./m').T;" + Z, [z(2)]],
    ['an import alias', 'import a = N.b;' + Z, [z(2)]],
    ['an exported import alias', 'export import a = N.b;' + Z, [z(2)]],
    [
      'imports in a namespace block',
      "namespace N {\n  import { a } from 'a';\n  export * from 'b';\n}" + Z,
      [z(5)],
    ],
    ['a re-export in a module block', "module M {\n  export * from 'b';\n}" + Z, [z(4)]],
    [
      'a re-export in a declare module block',
      "declare module 'x' {\n  export * from 'b';\n}" + Z,
      [z(4)],
    ],
    ['an import in declare global', "declare global {\n  import { a } from 'a';\n}" + Z, [z(4)]],
    [
      'a re-export in a declare namespace',
      "declare namespace D {\n  export { q } from 'q';\n}" + Z,
      [z(4)],
    ],
    [
      'a re-export with import attributes (the pinned grammar reads a labeled statement)',
      "export { a } from './a' with { type: 'json' };" + Z,
      [z(2)],
    ],
    ['export * with import attributes', "export * from 'm' with { type: 'json' };" + Z, [z(2)]],
    ['export type * (decision 105)', "export type * from './t';" + Z, [z(2)]],
    ['export type * as (decision 105)', "export type * as TN from './t';" + Z, [z(2)]],
  ])('%s', async (_name, source, want, reexports = []) => {
    const got = await graphOf(source);
    expect(got).toStrictEqual(expected(got.exports, want, reexports));
  });
});

describe('ERROR and MISSING: never invent, never drop silently (decision 203(d))', () => {
  it.each<Case>([
    ['a MISSING alias: no binding, so no IMPORT', "import { a as } from 'm';" + Z, [z(2)]],
    [
      'an alias the grammar folds across an ERROR (`a as , b`): no binding',
      "import { a as , b } from 'm';" + Z,
      [z(2)],
    ],
    [
      'a string alias in an import (an ERROR): no binding',
      'import { a as "q" } from \'m\';' + Z,
      [z(2)],
    ],
    ['an ERROR in the clause position', "import a, from 'm';" + Z, [z(2)]],
    ['an ERROR wrapping the clause', "import * as from 'm';" + Z, [z(2)]],
    ['an ERROR between the clause and the source', "import a b from 'm';" + Z, [z(2)]],
    [
      "no source: the next line's string is not this statement's module",
      'import { a } from ;' + Z,
      [],
    ],
    ['an unclosed module string runs into the next line: no IMPORT', "import a from 'm" + Z, []],
    ['an empty module', "import x from '';" + Z, [z(2)]],
    [
      'an ERROR after a name in the clause: that name kept',
      "import { a b } from 'm';" + Z,
      [I('$root:0', '1:0-1:24', 'm', ['a'], [['1:9', ['a'], 'a', 'a']]), z(2, 1)],
    ],
    [
      'a stray comma: both names kept',
      "import { a, , b } from 'm';" + Z,
      [
        I(
          '$root:0',
          '1:0-1:27',
          'm',
          ['a', 'b'],
          [
            ['1:9', ['a'], 'a', 'a'],
            ['1:14', ['b'], 'b', 'b'],
          ],
        ),
        z(2, 1),
      ],
    ],
    [
      'an ERROR after the source: the module kept, with no name',
      "import 'm' as x;" + Z,
      [I('$root:0', '1:0-1:16', 'm', [], []), z(2, 1)],
    ],
    // Decision 204.2 (reversing sprint 85's reading): the exported name was cut off, so no binding.
    [
      'a dangling `as` beside a re-exported name: no binding',
      "export { a as } from 'm';" + Z,
      [z(2)],
    ],
    [
      'a dangling `as` after a comment beside the name: no binding',
      "export { a /* c */ as } from 'm';" + Z,
      [z(2)],
    ],
    [
      'a dangling `as` before a comment: no binding',
      "export { a as /* c */ } from 'm';" + Z,
      [z(2)],
    ],
    [
      'a dangling `as` drops that specifier alone: its sibling keeps its binding',
      "export { b, a as } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:28', 'm', ['b'], [['1:9', ['b'], 'b', 'b']], { reexport: true }),
        z(2, 1),
      ],
      [['b', 'm:b']],
    ],
    // Round two (review F5, F6): only an ERROR holding the `as` keyword alone drops the specifier.
    [
      'an ERROR holding a name and `as` beside a re-exported name: the name kept',
      "export { a b as } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:27', 'm', ['a'], [['1:9', ['a'], 'a', 'a']], { reexport: true }),
        z(2, 1),
      ],
      [['a', 'm:a']],
    ],
    [
      'an ERROR holding a punctuation token beside a re-exported name: the name kept',
      "export { a ; } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:24', 'm', ['a'], [['1:9', ['a'], 'a', 'a']], { reexport: true }),
        z(2, 1),
      ],
      [['a', 'm:a']],
    ],
    [
      'an ERROR holding the identifier `as` after an intact alias: the renamed name kept',
      "export { a as b as } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:30', 'm', ['a'], [['1:9', ['a'], 'a', 'b']], {
          alias: 'b',
          reexport: true,
        }),
        z(2, 1),
      ],
      [['b', 'm:a']],
    ],
    // After the implementation (sabotage #21, sprint 86): an ERROR that BEGINS with the `as` keyword
    // cuts the rename off as much as one holding `as` alone, so the specifier is no binding (204.2). The
    // round-two cases above keep their names: each ERROR there begins with a name or a punctuation token.
    [
      'an ERROR beginning with `as` then a token: no binding (decision 204.2)',
      "export { a as ; } from 'm';" + Z,
      [z(2)],
    ],
    [
      'an ERROR beginning with `as` then a comment: no binding (decision 204.2)',
      "export { a as /* c */ ; } from 'm';" + Z,
      [z(2)],
    ],
    [
      'an ERROR beginning with `as` beside a re-exported name: that name kept',
      "export { b, a as ; } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:30', 'm', ['b'], [['1:9', ['b'], 'b', 'b']], { reexport: true }),
        z(2, 1),
      ],
      [['b', 'm:b']],
    ],
    // Sabotage round two (R6, sprint 86): the ERROR's FIRST token decides; an `as` after another one does not.
    [
      'an ERROR beginning with a punctuation token, then `as`: the name kept',
      "export { a @ as } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:27', 'm', ['a'], [['1:9', ['a'], 'a', 'a']], { reexport: true }),
        z(2, 1),
      ],
      [['a', 'm:a']],
    ],
    [
      'an ERROR holding a name beside a re-exported name: the name kept (decision 203(d))',
      "export { a b } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:24', 'm', ['a'], [['1:9', ['a'], 'a', 'a']], { reexport: true }),
        z(2, 1),
      ],
      [['a', 'm:a']],
    ],
    // Round two (review F7, F9, F10, F11): an export-from and a require clause follow the same rules;
    // a specifier's ERROR or MISSING drops that specifier alone.
    ['an ERROR before the source of an export-from', "export { a } b from 'm';" + Z, [z(2)]],
    ['an ERROR before a require clause', "import x y = require('m');" + Z, [z(2)]],
    ['an empty required module', "import x = require('');" + Z, [z(2)]],
    // Sabotage survivor #24: a require clause holding an ERROR is a binding holding one, so no binding
    // and, not being a side-effect form, no IMPORT, wherever the ERROR sits in the clause.
    [
      'an ERROR inside a require clause, before its source',
      "import x = require(a 'm');" + Z,
      [z(2)],
    ],
    [
      'an ERROR inside a require clause, after its source',
      "import x = require('m' b);" + Z,
      [z(2)],
    ],
    [
      'a MISSING alias drops that specifier alone',
      "import { a, b as } from 'm';" + Z,
      [I('$root:0', '1:0-1:28', 'm', ['a'], [['1:9', ['a'], 'a', 'a']]), z(2, 1)],
    ],
    [
      'a folded `a as , b` drops that specifier alone',
      "import { a as , b, c } from 'm';" + Z,
      [I('$root:0', '1:0-1:32', 'm', ['c'], [['1:19', ['c'], 'c', 'c']]), z(2, 1)],
    ],
    ['a folded `a as , b` re-export: no binding', "export { a as , b } from 'm';" + Z, [z(2)]],
    [
      'a folded `a as , b` re-export drops that specifier alone',
      "export { a as , b, c } from 'm';" + Z,
      [
        I('$root:0', '1:0-1:32', 'm', ['c'], [['1:19', ['c'], 'c', 'c']], { reexport: true }),
        z(2, 1),
      ],
      [['c', 'm:c']],
    ],
  ])('%s', async (_name, source, want, reexports = []) => {
    const got = await graphOf(source);
    expect(got).toStrictEqual(expected(got.exports, want, reexports));
  });
});

describe('U+0000: never rewritten, the file still extracts (I19)', () => {
  it.each<Case>([
    [
      'in a string name: that name dropped, the next kept',
      'import { "a\u0000b" as c, d } from \'m\';' + Z,
      [I('$root:0', '1:0-1:34', 'm', ['d'], [['1:21', ['d'], 'd', 'd']]), z(2, 1)],
    ],
    ['in the module: no IMPORT', "import a from 'm\u0000x';" + Z, [z(2)]],
    ['in an alias: no binding, so no IMPORT', 'export { a as "b\u0000c" } from \'m\';' + Z, [z(2)]],
    ["in a wildcard's module: no IMPORT", "export * from 'm\u0000';" + Z, [z(2)]],
    // Round two (review F11, F12).
    ['in a required module: no IMPORT', "import x = require('m\u0000x');" + Z, [z(2)]],
    [
      'in an export * as name: no binding, so no IMPORT',
      'export * as "a\u0000b" from \'./m\';' + Z,
      [z(2)],
    ],
  ])('%s', async (_name, source, want, reexports = []) => {
    const got = await graphOf(source);
    expect(got).toStrictEqual(expected(got.exports, want, reexports));
  });
});

describe("C-EXTRACT's invariants on the import forms", () => {
  const SOURCES = [
    "import a, { b as c } from './m';\nimport * as ns from 'n';\nexport * from 'w';\nexport { c };",
    "import x = require('x');\nimport 'side';\nfunction f() {\n  import g from 'g';\n}",
    "import { a b } from 'm';\nimport { a as } from 'm';\nimport { \"a\u0000b\" as c } from 'm';",
  ];

  it.each(SOURCES)(
    'mints no SYMBOL and no edge but DECLARES for an import (I7, I11): %j',
    async (source) => {
      const file = await extract(source, 'main.ts');
      expect(file.symbols.map((s) => s.fqn).toSorted()).toEqual(
        file.edges
          .filter((e) => e.type === 'DEFINES')
          .map((e) => e.to.key)
          .toSorted(),
      );
      expect(
        file.edges.filter((e) => !['DECLARES', 'DEFINES', 'HAS_PARAM'].includes(e.type)),
      ).toEqual([]);
    },
  );

  it.each(SOURCES)('gives byte-identical output for a second parse (I3): %j', async (source) => {
    const first = await extract(source, 'main.ts');
    const second = await extract(source, 'main.ts');
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });
});

// ── BMO-221 (decisions 366, 367, 368, 376, 377): dynamic import() ──

const span = (startRow: number, startColumn: number, endRow: number, endColumn: number) => ({
  startRow,
  startColumn,
  endRow,
  endColumn,
});

const dynImport = (
  id: string,
  range: ReturnType<typeof span>,
  source: string,
  deferred = false,
) => ({
  id,
  range,
  properties: {
    source_text: source,
    imported_names: [] as string[],
    bound_names: [''],
    bound_imports: [''],
    is_type_only: false,
    is_dynamic: true,
    ...(deferred ? { is_deferred: true } : {}),
    status: 'ready',
  },
});

const dynSite = (
  importId: string,
  filePath: string,
  scope: string,
  row: number,
  column: number,
  source: string,
) => ({
  id: `${importId}#0`,
  nodeId: importId,
  filePath,
  kind: 'import',
  scope,
  position: { row, column },
  nameParts: [source],
  importBinding: { module: source, relativeDepth: 0, local: '' },
});

const dynCall = (
  id: string,
  range: ReturnType<typeof span>,
  argsCount: number,
  kind: 'call' | 'await' = 'call',
) => ({
  id,
  range,
  properties: {
    callee_name: 'import',
    args_count: argsCount,
    kind,
    status: 'ready',
    resolution_status: 'dynamic',
  },
});

const plainCall = (
  id: string,
  range: ReturnType<typeof span>,
  calleeName: string,
  argsCount: number,
) => ({
  id,
  range,
  properties: { callee_name: calleeName, args_count: argsCount, kind: 'call', status: 'ready' },
});

const callSite = (
  id: string,
  filePath: string,
  scope: string,
  row: number,
  column: number,
  nameParts: readonly string[],
) => ({
  id,
  nodeId: id,
  filePath,
  kind: 'call',
  scope,
  position: { row, column },
  nameParts: [...nameParts],
});

function dynamicView(file: ExtractedFile) {
  return {
    imports: file.nodes
      .filter((n) => n.label === 'IMPORT')
      .map((n) => ({
        id: n.id,
        range: n.range,
        ...(n.nameRange !== undefined ? { nameRange: n.nameRange } : {}),
        properties: n.properties,
      })),
    declares: file.edges
      .filter((e) => e.type === 'DECLARES' && e.to.label === 'IMPORT')
      .map((e) => `${e.from.key} -> ${e.to.key}`),
    calls: file.nodes
      .filter((n) => n.label === 'CALL')
      .map((n) => ({
        id: n.id,
        range: n.range,
        ...(n.nameRange !== undefined ? { nameRange: n.nameRange } : {}),
        properties: n.properties,
      })),
    inScope: file.edges
      .filter((e) => e.type === 'IN_SCOPE')
      .map((e) => `${e.from.key} -> ${e.to.key}`),
    sites: file.refSites,
  };
}

describe('dynamic import() (BMO-221)', () => {
  it('Scenario 1 (amended by decision 377 Q1): export const arrow is a METHOD that DECLARES a deferred IMPORT, no CALL', async () => {
    const file = await extract("export const load = () => import('./b');", 'a.ts');
    const id = 'file:a.ts:IMPORT:load:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 26, 0, 39), './b', true)],
      declares: [`file:a.ts:METHOD:load -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', 'file:a.ts:METHOD:load', 0, 33, './b')],
    });
  });

  // A2a (decision 416): the arrow is METHOD:setTimeout(), so its import is its own (still deferred).
  it('inline module-level arrow: its METHOD setTimeout() DECLARES a deferred IMPORT beside the module CALL', async () => {
    const file = await extract("setTimeout(() => import('./b'));", 'a.ts');
    const impId = 'file:a.ts:IMPORT:setTimeout():0';
    const callId = 'file:a.ts:CALL:$root:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(impId, span(0, 17, 0, 30), './b', true)],
      declares: [`file:a.ts:METHOD:setTimeout() -> ${impId}`],
      calls: [plainCall(callId, span(0, 0, 0, 31), 'setTimeout', 1)],
      inScope: [`${callId} -> file:a.ts:MODULE:$root`],
      sites: [
        callSite(callId, 'a.ts', '$root', 0, 0, ['setTimeout']),
        dynSite(impId, 'a.ts', 'file:a.ts:METHOD:setTimeout()', 0, 24, './b'),
      ],
    });
  });

  it('template literal with no substitution at module level: IMPORT with no is_deferred', async () => {
    const file = await extract('const m = import(`./b`);', 'a.ts');
    const id = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 10, 0, 23), './b')],
      declares: [`file:a.ts:MODULE:$root -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', '$root', 0, 17, './b')],
    });
  });

  it('non-literal import(name()): no IMPORT, dynamic CALL $root:0 with no site, name() CALL $root:1 with its site', async () => {
    const file = await extract('const m = import(name());', 'a.ts');
    expect(dynamicView(file)).toStrictEqual({
      imports: [],
      declares: [],
      calls: [
        dynCall('file:a.ts:CALL:$root:0', span(0, 10, 0, 24), 1),
        plainCall('file:a.ts:CALL:$root:1', span(0, 17, 0, 23), 'name', 0),
      ],
      inScope: [
        'file:a.ts:CALL:$root:0 -> file:a.ts:MODULE:$root',
        'file:a.ts:CALL:$root:1 -> file:a.ts:MODULE:$root',
      ],
      sites: [callSite('file:a.ts:CALL:$root:1', 'a.ts', '$root', 0, 17, ['name'])],
    });
  });

  it.each([
    ['template with substitution', 'const m = import(`./${n}`);', span(0, 10, 0, 26), 1],
    ['string concatenation', "const m = import('./' + n);", span(0, 10, 0, 26), 1],
    ['parenthesised literal', "const m = import(('./b'));", span(0, 10, 0, 25), 1],
    ['no argument', 'const m = import();', span(0, 10, 0, 18), 0],
    ['spread argument', 'const m = import(...args);', span(0, 10, 0, 25), 1],
  ])(
    'non-literal %s: no IMPORT, one dynamic CALL with no ref site',
    async (_name, source, r, n) => {
      const file = await extract(source, 'a.ts');
      expect(dynamicView(file)).toStrictEqual({
        imports: [],
        declares: [],
        calls: [dynCall('file:a.ts:CALL:$root:0', r, n)],
        inScope: ['file:a.ts:CALL:$root:0 -> file:a.ts:MODULE:$root'],
        sites: [],
      });
    },
  );

  it('awaited literal inside async function: METHOD DECLARES deferred IMPORT covering call only, no CALL', async () => {
    const file = await extract(
      "export async function f() { const m = await import('./b'); return m; }",
      'a.ts',
    );
    const id = 'file:a.ts:IMPORT:f:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 44, 0, 57), './b', true)],
      declares: [`file:a.ts:METHOD:f -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', 'file:a.ts:METHOD:f', 0, 51, './b')],
    });
  });

  it('awaited non-literal inside async function: one dynamic CALL of kind await over await expression, no IMPORT', async () => {
    const file = await extract('export async function f(p) { return await import(p); }', 'a.ts');
    expect(dynamicView(file)).toStrictEqual({
      imports: [],
      declares: [],
      calls: [dynCall('file:a.ts:CALL:f:0', span(0, 36, 0, 51), 1, 'await')],
      inScope: ['file:a.ts:CALL:f:0 -> file:a.ts:METHOD:f'],
      sites: [],
    });
  });

  it('top-level await of literal: MODULE DECLARES non-deferred IMPORT over call only', async () => {
    const file = await extract("const m = await import('./b');", 'a.ts');
    const id = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 16, 0, 29), './b')],
      declares: [`file:a.ts:MODULE:$root -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', '$root', 0, 23, './b')],
    });
  });

  it('import attributes: literal first argument is an IMPORT, and later arguments are walked for CALLs', async () => {
    const attrs = await extract(
      "const j = import('./d.json', { with: { type: 'json' } });",
      'a.ts',
    );
    const id0 = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(attrs)).toStrictEqual({
      imports: [dynImport(id0, span(0, 10, 0, 56), './d.json')],
      declares: [`file:a.ts:MODULE:$root -> ${id0}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id0, 'a.ts', '$root', 0, 17, './d.json')],
    });

    const withCall = await extract("const k = import('./e', { with: f() });", 'a.ts');
    const callId = 'file:a.ts:CALL:$root:0';
    expect(dynamicView(withCall)).toStrictEqual({
      imports: [dynImport(id0, span(0, 10, 0, 38), './e')],
      declares: [`file:a.ts:MODULE:$root -> ${id0}`],
      calls: [plainCall(callId, span(0, 32, 0, 35), 'f', 0)],
      inScope: [`${callId} -> file:a.ts:MODULE:$root`],
      sites: [
        dynSite(id0, 'a.ts', '$root', 0, 17, './e'),
        callSite(callId, 'a.ts', '$root', 0, 32, ['f']),
      ],
    });
  });

  it('object-literal method, inline function/generator expressions and class method are deferred', async () => {
    // A1 (decision 415): the object method is METHOD:obj.load, so its import is its own.
    const objFile = await extract("const obj = { load() { return import('./obj'); } };", 'a.ts');
    const objImp = 'file:a.ts:IMPORT:obj.load:0';
    expect(dynamicView(objFile)).toStrictEqual({
      imports: [dynImport(objImp, span(0, 30, 0, 45), './obj', true)],
      declares: [`file:a.ts:METHOD:obj.load -> ${objImp}`],
      calls: [],
      inScope: [],
      sites: [dynSite(objImp, 'a.ts', 'file:a.ts:METHOD:obj.load', 0, 37, './obj')],
    });
    // A2a (decision 416): each function argument of `run` is a METHOD, run() and run():1; their
    // IMPORTs share one counter as CALLs do (I7): run():0 and run():1.
    const fnExprs = await extract(
      "run(function () { return import('./fn'); }, function* () { yield import('./gen'); });",
      'a.ts',
    );
    const fnImp = 'file:a.ts:IMPORT:run():0';
    const genImp = 'file:a.ts:IMPORT:run():1';
    const runCall = 'file:a.ts:CALL:$root:0';
    expect(dynamicView(fnExprs)).toStrictEqual({
      imports: [
        dynImport(fnImp, span(0, 25, 0, 39), './fn', true),
        dynImport(genImp, span(0, 65, 0, 80), './gen', true),
      ],
      declares: [`file:a.ts:METHOD:run() -> ${fnImp}`, `file:a.ts:METHOD:run():1 -> ${genImp}`],
      calls: [plainCall(runCall, span(0, 0, 0, 84), 'run', 2)],
      inScope: [`${runCall} -> file:a.ts:MODULE:$root`],
      sites: [
        callSite(runCall, 'a.ts', '$root', 0, 0, ['run']),
        dynSite(fnImp, 'a.ts', 'file:a.ts:METHOD:run()', 0, 32, './fn'),
        dynSite(genImp, 'a.ts', 'file:a.ts:METHOD:run():1', 0, 72, './gen'),
      ],
    });

    const clsFile = await extract(
      "class Loader {\n  load() {\n    return import('./cls');\n  }\n}",
      'a.ts',
    );
    const clsImp = 'file:a.ts:IMPORT:Loader.load:0';
    expect(dynamicView(clsFile)).toStrictEqual({
      imports: [dynImport(clsImp, span(2, 11, 2, 26), './cls', true)],
      declares: [`file:a.ts:METHOD:Loader.load -> ${clsImp}`],
      calls: [],
      inScope: [],
      sites: [dynSite(clsImp, 'a.ts', 'file:a.ts:METHOD:Loader.load', 2, 18, './cls')],
    });
  });

  // A2a (decision 416): the module-level IIFE is METHOD:$iife, so its import is its own, deferred.
  it('class field initializer is declared by TYPE_DECL with no is_deferred; a module-level IIFE is METHOD $iife and its import is deferred', async () => {
    const fieldFile = await extract("class C { x = import('./b'); }", 'a.ts');
    const rootImp = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(fieldFile)).toStrictEqual({
      imports: [dynImport(rootImp, span(0, 14, 0, 27), './b')],
      declares: [`file:a.ts:TYPE_DECL:C -> ${rootImp}`],
      calls: [],
      inScope: [],
      sites: [dynSite(rootImp, 'a.ts', 'file:a.ts:TYPE_DECL:C', 0, 21, './b')],
    });

    const iifeFile = await extract("(async () => { await import('./b'); })();", 'a.ts');
    const iifeImp = 'file:a.ts:IMPORT:$iife:0';
    expect(dynamicView(iifeFile)).toStrictEqual({
      imports: [dynImport(iifeImp, span(0, 21, 0, 34), './b', true)],
      declares: [`file:a.ts:METHOD:$iife -> ${iifeImp}`],
      calls: [],
      inScope: [],
      sites: [dynSite(iifeImp, 'a.ts', 'file:a.ts:METHOD:$iife', 0, 28, './b')],
    });
  });

  it('double-quoted string is an IMPORT and never enters interfaceHash as a re-export', async () => {
    const file = await extract('export const m = import("./dq");', 'a.ts');
    const id = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 17, 0, 31), './dq')],
      declares: [`file:a.ts:MODULE:$root -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', '$root', 0, 24, './dq')],
    });
    const wantPayload =
      '{"surface":[["file:a.ts:MEMBER:m",null,null]],"exports":[["m","m"]],"complete":true}';
    expect(file.interfaceHash).toBe(
      `sha256:${createHash('sha256').update(wantPayload, 'utf8').digest('hex')}`,
    );
  });

  it.each([
    ['empty string literal', "import('');"],
    ['U+0000 in string literal', "import('a\u0000b');"],
  ])('%s gives no IMPORT and no CALL', async (_name, source) => {
    const file = await extract(source, 'a.ts');
    expect(dynamicView(file)).toStrictEqual({
      imports: [],
      declares: [],
      calls: [],
      inScope: [],
      sites: [],
    });
  });

  // GUARD: type-level import() must keep giving no IMPORT and no CALL.
  it('GUARD: type-level import() gives no IMPORT and no CALL', async () => {
    const file = await extract("let x: import('./b').T; type U = typeof import('./b');", 'a.ts');
    expect(dynamicView(file)).toStrictEqual({
      imports: [],
      declares: [],
      calls: [],
      inScope: [],
      sites: [],
    });
  });

  // Post-implementation (owner decision 385): tsc reads `f<import('./e').Y>(1)` as a generic call
  // whose type argument is an import type; the pinned grammar misreads it as comparisons
  // (`(f < import('./e').Y) > (1)`). A literal import() that is an operand of `<` or `>` (through
  // member accesses or `typeof`) in a TypeScript file is no runtime import: no IMPORT, no CALL.
  it.each([
    ['one import-type argument', "f<import('./e').Y>(1);"],
    ['a receiver and two arguments', "a.f<import('./e').Y, Z>(1);"],
    ['a typeof import-type argument', "f<typeof import('./e')>(1);"],
    ['two import-type arguments', "f<import('./a').X, import('./b').Y>(1);"],
  ])('a generic call misread as comparisons, %s: no IMPORT and no CALL', async (_name, source) => {
    const file = await extract(source, 'a.ts');
    expect(dynamicView(file)).toStrictEqual({
      imports: [],
      declares: [],
      calls: [],
      inScope: [],
      sites: [],
    });
  });

  it('a comparison elsewhere in the statement leaves a runtime import() an IMPORT', async () => {
    const file = await extract("if (a < b) import('./e');", 'a.ts');
    const id = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 11, 0, 24), './e')],
      declares: [`file:a.ts:MODULE:$root -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', '$root', 0, 18, './e')],
    });
  });
});

// Post-implementation sabotage gaps (sprint 9I, BMO-221): each case kills a mutant the RED tests let
// through; expected values from decisions 366-368, 376 and 385 and the gap rows.
describe('dynamic import(): sabotage gaps (BMO-221)', () => {
  const nothing = { imports: [], declares: [], calls: [], inScope: [], sites: [] };

  it.each([
    ['an empty template literal', 'import(``);'],
    ['a call beside a syntax error', "import.('./b');"],
    ['an as type', "const z = x as import('./b').T;"],
    ['a satisfies type', "const y = x satisfies import('./b').T;"],
  ])('%s gives no IMPORT and no CALL', async (_name, source) => {
    expect(dynamicView(await extract(source, 'a.ts'))).toStrictEqual(nothing);
  });

  it('a webpack magic comment before the specifier leaves one IMPORT of the literal', async () => {
    const file = await extract('import(/* webpackChunkName: "b" */ \'./b\');', 'a.ts');
    const id = 'file:a.ts:IMPORT:$root:0';
    expect(dynamicView(file)).toStrictEqual({
      imports: [dynImport(id, span(0, 0, 0, 41), './b')],
      declares: [`file:a.ts:MODULE:$root -> ${id}`],
      calls: [],
      inScope: [],
      sites: [dynSite(id, 'a.ts', '$root', 0, 35, './b')],
    });
  });

  it.each([
    [
      'an inline arrow parameter annotation',
      "setTimeout((a: import('./b').T) => a);",
      'setTimeout',
    ],
    ['the type arguments of a new', "new Foo<import('./e').Y>();", 'Foo'],
    ['the nested type arguments of a call', "f<Array<import('./e').T>>(1);", 'f'],
  ])('an import type in %s gives no IMPORT; the call stays', async (_name, source, callee) => {
    const file = await extract(source, 'a.ts');
    expect([
      file.nodes.filter((n) => n.label === 'IMPORT'),
      file.nodes.filter((n) => n.label === 'CALL').map((n) => n.properties['callee_name']),
    ]).toStrictEqual([[], [callee]]);
  });

  it.each([
    ['a class field arrow', "class C { load = () => import('./b'); }"],
    [
      'a function declared in a function',
      "function f() { function g() { return import('./b'); } return g; }",
    ],
  ])('an import() in %s is deferred', async (_name, source) => {
    const file = await extract(source, 'a.ts');
    expect(
      file.nodes
        .filter((n) => n.label === 'IMPORT')
        .map((n) => [n.properties['source_text'], n.properties['is_deferred']]),
    ).toStrictEqual([['./b', true]]);
  });
});
