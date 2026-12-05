// L3c (controller decision 270; C-EXTRACT I26): the IMPORT bound-name carrier. Every IMPORT carries
// two lists aligned one-to-one with its import ref sites, entry k for the site `<IMPORT id>#k`:
// - bound_names[k]: the name site k binds in the importing module (its importBinding.local), for EVERY
//   site: a whole-module binding's too (`import os.path` binds `os`), `*` for a star, and for a
//   re-export (which binds no name in the file's own scope, decision 205) the name the file exports;
// - bound_imports[k]: the name site k imports as the target module spells it (importBinding.imported),
//   or '' for a whole-module binding (no imported name; '' is never a name: an empty or MISSING name
//   is no binding in either extractor).
// Both are written on every IMPORT, `[]` when it has no site (a side-effect form), right after
// imported_names, which is unchanged. I26: an IMPORT's import sites are #0..#n-1 and their positions
// strictly increase with k, which is why C-RESOLVE's arrays (ordered by position) are in index order
// too (INV-28). Every expected value below comes from the language rules (the L3c checkpoint's table),
// written before any code ran.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile } from './contract';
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

/** Parses `source` at `path` (its extension picks the grammar) and extracts it. */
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
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

/** One IMPORT's three name lists, as the node carries them (undefined when a list is absent). */
interface Lists {
  readonly imported_names: unknown;
  readonly bound_names: unknown;
  readonly bound_imports: unknown;
}

function listsOf(file: ExtractedFile): Lists[] {
  return file.nodes
    .filter((n) => n.label === 'IMPORT')
    .map(({ properties: p }) => ({
      imported_names: p['imported_names'],
      bound_names: p['bound_names'],
      bound_imports: p['bound_imports'],
    }));
}

/**
 * I26 over every IMPORT of `file`: its import sites (by nodeId) are exactly #0..#n-1, their
 * positions strictly increase with k, both lists hold n entries, and entry k of each is site #k's
 * local name and its imported name ('' for none). Returns the problems found.
 */
function alignmentProblems(file: ExtractedFile): string[] {
  const problems: string[] = [];
  for (const node of file.nodes.filter((n) => n.label === 'IMPORT')) {
    const sites = file.refSites.filter((s) => s.kind === 'import' && s.nodeId === node.id);
    const byK = sites
      .map((s) => ({ k: Number(s.id.slice(node.id.length + 1)), s }))
      .toSorted((a, b) => a.k - b.k);
    const names = node.properties['bound_names'];
    const imports = node.properties['bound_imports'];
    if (!Array.isArray(names) || names.length !== sites.length) {
      problems.push(`${node.id}: bound_names ${JSON.stringify(names)} for ${String(sites.length)}`);
    }
    if (!Array.isArray(imports) || imports.length !== sites.length) {
      problems.push(
        `${node.id}: bound_imports ${JSON.stringify(imports)} for ${String(sites.length)}`,
      );
    }
    for (const [k, { k: index, s }] of byK.entries()) {
      if (s.id !== `${node.id}#${String(k)}` || index !== k)
        problems.push(`${s.id}: not #${String(k)}`);
      const before = byK[k - 1]?.s.position;
      const at = s.position;
      if (
        before !== undefined &&
        !(before.row < at.row || (before.row === at.row && before.column < at.column))
      ) {
        problems.push(`${s.id}: position not after #${String(k - 1)}'s`);
      }
      if (Array.isArray(names) && names[k] !== s.importBinding?.local) {
        problems.push(`${s.id}: bound_names[${String(k)}] ${String(names[k])}`);
      }
      if (Array.isArray(imports) && imports[k] !== (s.importBinding?.imported ?? '')) {
        problems.push(`${s.id}: bound_imports[${String(k)}] ${String(imports[k])}`);
      }
    }
  }
  return problems;
}

/** [statement, bound_names, bound_imports, imported_names]: mutable so it.each spreads it. */
type Row = [source: string, names: string[], imports: string[], importedNames: string[]];

const PYTHON: Row[] = [
  ['import os', ['os'], [''], []],
  // Python binds the first segment; the site is the whole module os.path.
  ['import os.path', ['os'], [''], []],
  ['import numpy as np', ['np'], [''], []],
  ['import a, b.c as d', ['a', 'd'], ['', ''], []],
  // Option A of the checkpoint could not hold these locals: two bindings, so no alias.
  ['import a as x, b as y', ['x', 'y'], ['', ''], []],
  ['from m import a', ['a'], ['a'], ['a']],
  ['from m import a as b, c', ['b', 'c'], ['a', 'c'], ['a', 'c']],
  ['from m import *', ['*'], ['*'], ['*']],
  ['from . import x', ['x'], ['x'], ['x']],
  ['from ..p import (y as z)', ['z'], ['y'], ['y']],
  ['from __future__ import annotations', ['annotations'], ['annotations'], ['annotations']],
  // Round two (review): a repeated name is one entry per site, never merged.
  ['from m import a as x, b as x', ['x', 'x'], ['a', 'b'], ['a', 'b']],
  ['from m import a as x, a as y', ['x', 'y'], ['a', 'a'], ['a', 'a']],
  ['import a, a', ['a', 'a'], ['', ''], []],
  // Twelve names over three lines: #10 and #11 sort before #2 as text, the locals are not in sorted
  // order, and a later name sits at a smaller column on the next line, so only (row, column) order
  // and k agree.
  [
    'from m import (zeta, yak as y1, xi,\n    wolf as w1, vole, urn, tor,\n    sun, rye as r1, quay, pod, oak as o1)',
    ['zeta', 'y1', 'xi', 'w1', 'vole', 'urn', 'tor', 'sun', 'r1', 'quay', 'pod', 'o1'],
    ['zeta', 'yak', 'xi', 'wolf', 'vole', 'urn', 'tor', 'sun', 'rye', 'quay', 'pod', 'oak'],
    ['zeta', 'yak', 'xi', 'wolf', 'vole', 'urn', 'tor', 'sun', 'rye', 'quay', 'pod', 'oak'],
  ],
];

const TYPESCRIPT: Row[] = [
  ["import d from 'm';", ['d'], ['default'], ['default']],
  [
    "import d, { a, b as c } from 'm';",
    ['d', 'a', 'c'],
    ['default', 'a', 'b'],
    ['default', 'a', 'b'],
  ],
  ["import * as ns from 'm';", ['ns'], [''], []],
  // Two bindings, so no alias: only bound_names holds ns.
  ["import d, * as ns from 'm';", ['d', 'ns'], ['default', ''], ['default']],
  // No `as`, so no alias: only bound_names holds x.
  ["import x = require('m');", ['x'], [''], []],
  ["import type { T as U } from 'm';", ['U'], ['T'], ['T']],
  // Round two (review): a repeated name is one entry per site, never merged.
  ["import { a, a as b } from 'm';", ['a', 'b'], ['a', 'a'], ['a', 'a']],
  ["import { a as x, b as x } from 'm';", ['x', 'x'], ['a', 'b'], ['a', 'b']],
  ["import { 'a-b' as c } from 'm';", ['c'], ['a-b'], ['a-b']],
  // The forms that bind nothing: no site, so both lists are empty, and still written.
  ["import 'm';", [], [], []],
  ["import {} from 'm';", [], [], []],
  ["export {} from 'm';", [], [], []],
  // A re-export binds no name in this file's scope: bound_names holds the name it exports.
  ["export { a as b } from 'm';", ['b'], ['a'], ['a']],
  ["export { default as x } from 'm';", ['x'], ['default'], ['default']],
  ["export * from 'm';", ['*'], ['*'], ['*']],
  ["export * as ns from 'm';", ['ns'], [''], []],
  // Twelve names: #10 and #11 sort before #2 as text, and neither list is in sorted order.
  [
    "import d, { z as y, x, w as v, u, t, s as r, q, p, o as n, m, l as k } from 'mod';",
    ['d', 'y', 'x', 'v', 'u', 't', 'r', 'q', 'p', 'n', 'm', 'k'],
    ['default', 'z', 'x', 'w', 'u', 't', 's', 'q', 'p', 'o', 'm', 'l'],
    ['default', 'z', 'x', 'w', 'u', 't', 's', 'q', 'p', 'o', 'm', 'l'],
  ],
];

describe('IMPORT.bound_names and bound_imports (decision 270): Python', () => {
  it.each(PYTHON)('%s', async (source, names, imports, importedNames) => {
    const file = await extract(`${source}\n`, 'main.py');
    expect(listsOf(file)).toStrictEqual([
      { imported_names: importedNames, bound_names: names, bound_imports: imports },
    ]);
    expect(alignmentProblems(file)).toEqual([]);
  });
});

describe('IMPORT.bound_names and bound_imports (decision 270): TypeScript', () => {
  it.each(TYPESCRIPT)('%s', async (source, names, imports, importedNames) => {
    const file = await extract(`${source}\n`, 'main.ts');
    expect(listsOf(file)).toStrictEqual([
      { imported_names: importedNames, bound_names: names, bound_imports: imports },
    ]);
    expect(alignmentProblems(file)).toEqual([]);
  });
});

// Round two (review): the order with an alias, which no toStrictEqual sees: the two lists come right
// after imported_names, so before alias.
describe('the property order on an IMPORT with an alias (decision 270)', () => {
  it('TypeScript `import * as ns`: source_text, imported_names, bound_names, bound_imports, alias, ...', async () => {
    const file = await extract("import * as ns from 'm';\n", 'main.ts');
    const node = file.nodes.find((n) => n.label === 'IMPORT');
    expect(Object.keys(node?.properties ?? {})).toEqual([
      'source_text',
      'imported_names',
      'bound_names',
      'bound_imports',
      'alias',
      'is_type_only',
      'status',
    ]);
  });
});

describe('I26: one file of many IMPORTs, each aligned with its own sites', () => {
  it('Python: every row in one module, plus a METHOD-body and a class-body import', async () => {
    const source = [
      ...PYTHON.map(([statement]) => statement),
      'class K:',
      '    import a.b as ab, c',
      'def f():',
      '    from q import (r as s, t)',
      '',
    ].join('\n');
    const file = await extract(source, 'main.py');
    expect(listsOf(file)).toStrictEqual([
      ...PYTHON.map(([, names, imports, importedNames]) => ({
        imported_names: importedNames,
        bound_names: names,
        bound_imports: imports,
      })),
      { imported_names: [], bound_names: ['ab', 'c'], bound_imports: ['', ''] },
      { imported_names: ['r', 't'], bound_names: ['s', 't'], bound_imports: ['r', 't'] },
    ]);
    expect(alignmentProblems(file)).toEqual([]);
  });

  it('TypeScript: every row in one module, then a default and a namespace import', async () => {
    const source = [
      ...TYPESCRIPT.map(([statement]) => statement),
      "import h, * as hs from './h';",
      '',
    ].join('\n');
    const file = await extract(source, 'main.ts');
    expect(listsOf(file)).toStrictEqual([
      ...TYPESCRIPT.map(([, names, imports, importedNames]) => ({
        imported_names: importedNames,
        bound_names: names,
        bound_imports: imports,
      })),
      { imported_names: ['default'], bound_names: ['h', 'hs'], bound_imports: ['default', ''] },
    ]);
    expect(alignmentProblems(file)).toEqual([]);
  });
});
