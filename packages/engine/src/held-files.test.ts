// The watch's compact held form (BMO-157; owner decision 187, controller decisions 191 and 192).
// Expected values come from the stubs' doc comments applied to the extractor's own output (the input,
// never the result), and from the full extraction where the contract is "the same as over the full
// extraction": createDefinitionLookup's answers, runResolvePass's outcome, and the op toWriteOp gives
// (decision 191b: identity is the bar). Nothing is captured from running the code under test.

import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  createExtractor,
  sealExtractedFiles,
  type EdgeElement,
  type ExtractedFile,
  type Extractor,
  type NodeElement,
  type PropertyValue,
  type PythonClasses,
} from '@cpg/extract';
import { isWorkspacePath, type SourceRange, type WorkspacePath } from '@cpg/model';
import {
  applyResolutions,
  createDefinitionLookup,
  NullResolver,
  PythonPathResolver,
  type PythonPathOptions,
  type ResolveBatch,
  TsPathResolver,
  type TsPathOptions,
} from '@cpg/resolve';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import { toWriteOp, type WriteOp } from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { attachSourceFile, createCodeTier, type ReplaceFileOp } from './code-tier';
import { createEngine } from './engine';
import {
  compactFile,
  lookupFile,
  rebuildReplaceFile,
  sliceMismatch,
  type CompactResolution,
  type HeldFile,
} from './held-files';
import { runResolvePass, type ResolvedFile, type ResolvePassOutcome } from './resolve-pass';

const WORKSPACE: Readonly<Record<string, string>> = {
  'pkg/__init__.py': "from .core import Engine, run\n\n__all__ = ['Engine', 'run']\n",
  'pkg/core.py': [
    'import os',
    'from .util import helper as h',
    '',
    'try:',
    '    from json import loads',
    'except ImportError:',
    '    def loads(s):',
    '        return s',
    '',
    '',
    'class Base:',
    '    pass',
    '',
    '',
    'class Engine(Base):',
    '    size = 3',
    '',
    '    def start(self, n):',
    '        return h(len(str(n)))',
    '',
    '',
    'def run(items):',
    '    print(len(items))',
    '    return Engine().start(os.sep)',
    '',
  ].join('\n'),
  'pkg/util.py':
    '__all__ = list(globals())\n\n\ndef helper(v):\n    return sorted(v)\n\n\ndef len(x):\n    return 0\n',
  'main.py':
    'from pkg import run\nfrom pkg.util import len, helper\n\n\ndef go():\n    from pkg.core import loads\n    return loads(run([len([]), helper([])]))\n',
};
const UTIL_WITHOUT_HELPER = '__all__ = list(globals())\n\n\ndef len(x):\n    return 0\n';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

async function extractOne(path: string, text: string): Promise<ExtractedFile> {
  const bytes = new TextEncoder().encode(text);
  const at = path.lastIndexOf('/');
  const result = await tier.run(
    {
      path: wp(path),
      parent: wp(at === -1 ? '.' : path.slice(0, at)),
      language: path.endsWith('.tsx') ? 'tsx' : path.endsWith('.ts') ? 'typescript' : 'python',
      sizeBytes: bytes.byteLength,
      revision_id: createHash('sha256').update(bytes).digest('hex'),
    },
    bytes,
  );
  if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
  return result.file;
}
async function extractAll(files: Readonly<Record<string, string>>): Promise<ExtractedFile[]> {
  const out: ExtractedFile[] = [];
  for (const [path, text] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- one tree at a time, as the engine does
    out.push(await extractOne(path, text));
  }
  return out;
}

const links = (o: PythonPathOptions) => [new PythonPathResolver(o), new NullResolver()];
const pass = (files: readonly (ExtractedFile | HeldFile)[], o: object = {}) =>
  runResolvePass(files, { rootPath: '/ws', sourceRoots: 'auto', createLinks: links, ...o });
function resolved(outcome: ResolvePassOutcome) {
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return outcome;
}
// Sprint 89c round two (reviews A C1, B C1; C-RESOLVE INV-28, INV-29): the carrier is the three
// properties of decisions 148 and 155, IMPORT.target_symbol and a TYPE_DECL's four base lists.
const CARRIER = [
  'resolution_status',
  'resolution_reason',
  'target_module',
  'target_symbol',
  'base_resolution_status',
  'base_resolution_reason',
  'base_target_symbol',
  'base_target_module',
];
/** The CompactResolution of a full file's ResolvedFile, as CompactResolution's doc defines it. */
function partsOf(r: ResolvedFile, raw: ExtractedFile): CompactResolution {
  const carrier = new Map<
    string,
    Record<string, ExtractedFile['nodes'][number]['properties'][string]>
  >();
  for (const node of r.file.nodes) {
    const entries = Object.entries(node.properties).filter(([k]) => CARRIER.includes(k));
    if (entries.length > 0) carrier.set(node.id, Object.fromEntries(entries));
  }
  return { carrier, carried: r.file.symbols.slice(raw.symbols.length), resolved: r.resolved };
}
const sorted = <K, V>(m: ReadonlyMap<K, V>): [K, V][] =>
  [...m].toSorted(([a], [b]) => (String(a) < String(b) ? -1 : 1));

/**
 * Round two (review A5): each file's carrier entries in applyResolutions' own `nodeProperties` order,
 * from applyResolutions (@cpg/resolve, not the code under test) over the full extractions sealed and
 * the batches the pass applied, in set order: the order CompactResolution.carrier's doc names.
 */
function carrierEntries(
  files: readonly ExtractedFile[],
  batches: ReadonlyMap<WorkspacePath, ResolveBatch>,
): Map<string, [string, Readonly<Record<string, PropertyValue>>][]> {
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  const inOrder = [...sealed.set.files.keys()].map((path) => {
    const batch = batches.get(path);
    if (batch === undefined) throw new Error(`no batch for ${path}`);
    return batch;
  });
  const owner = new Map(sealed.set.refSites.map((site) => [site.nodeId, site.filePath]));
  const out = new Map<string, [string, Readonly<Record<string, PropertyValue>>][]>();
  for (const [id, props] of applyResolutions(sealed.set, inOrder).nodeProperties) {
    const path = owner.get(id);
    if (path === undefined) continue;
    const list = out.get(path) ?? [];
    list.push([id, props]);
    out.set(path, list);
  }
  return out;
}

/** Checks a CompactResolution against the full file's ResolvedFile, the carrier's order included. */
function expectParts(
  got: CompactResolution | undefined,
  r: ResolvedFile | undefined,
  raw: ExtractedFile,
  entries: Map<string, [string, Readonly<Record<string, PropertyValue>>][]>,
): void {
  if (got === undefined || r === undefined) throw new Error(`no entry for ${raw.path}`);
  const want = partsOf(r, raw);
  expect([...got.carrier]).toEqual(entries.get(raw.path) ?? []);
  expect(sorted(want.carrier)).toEqual(sorted(new Map(entries.get(raw.path) ?? [])));
  expect({ carried: got.carried, resolved: got.resolved }).toEqual({
    carried: want.carried,
    resolved: want.resolved,
  });
}

/** Where a node's name token starts. */
const tokenOf = (n: NodeElement) => `${n.nameRange?.startRow}:${n.nameRange?.startColumn}`;

/** The extraction lookupFile's doc builds from HeldFile.lookup entries, by hand. */
function expectedLookupFile(file: ExtractedFile, entries: ReturnType<typeof expectedLookup>) {
  const firstModule = entries.find((e) => e.label === 'MODULE')?.id ?? '';
  return {
    path: file.path,
    grammarId: file.grammarId,
    revision_id: file.revision_id,
    stats: file.stats,
    elementDigest: file.elementDigest,
    interfaceHash: file.interfaceHash,
    symbols: file.symbols,
    refSites: file.refSites,
    ...(file.exports !== undefined ? { exports: file.exports } : {}),
    ...(file.returnTypes !== undefined ? { returnTypes: file.returnTypes } : {}),
    // BMO-272 (decision 530): the members a class constructor's parameter is looked up in.
    ...(file.typeMembers !== undefined ? { typeMembers: file.typeMembers } : {}),
    // BMO-244 part 1 (decision 446): lookupFile gives the held channel back when the extraction has one.
    ...(file.pythonClasses !== undefined ? { pythonClasses: file.pythonClasses } : {}),
    nodes: entries.map((e) => ({
      label: e.label,
      id: e.id,
      file: file.path,
      revision_id: file.revision_id,
      tier: 'structural',
      range: e.range,
      ...(e.nameRange !== undefined ? { nameRange: e.nameRange } : {}),
      properties: {
        ...(e.name !== undefined ? { name: e.name } : {}),
        ...(e.importFallback === true ? { import_fallback: true } : {}),
        ...(e.exported !== undefined ? { exported: e.exported } : {}),
        ...(e.allNames !== undefined ? { all_names: e.allNames } : {}),
        ...(e.allExact === true ? { all_exact: true } : {}),
        ...(e.annotationOnly === true ? { annotation_only: true } : {}),
        // BMO-263: an assigned function's SYMBOL binds no name.
        ...(e.inline === true ? { inline: true } : {}),
        // BMO-204: a site-less import's specifier.
        ...(e.sourceText !== undefined ? { source_text: e.sourceText } : {}),
      },
    })),
    edges: [
      ...entries.flatMap((e) =>
        e.defines === undefined
          ? []
          : [
              {
                type: 'DEFINES',
                from: { by: 'id', label: e.label, key: e.id },
                to: { by: 'fqn', label: 'SYMBOL', key: e.defines },
                properties: {},
              },
            ],
      ),
      ...entries
        .filter((e) => e.declared)
        .map((e) => ({
          type: 'DECLARES',
          from: { by: 'id', label: 'MODULE', key: firstModule },
          to: { by: 'id', label: e.label, key: e.id },
          properties: {},
        })),
      ...file.edges.filter((e) => e.type === 'CALLS'),
    ],
  };
}

/**
 * Round two (review A1-A3): a hand-built extraction no parser emits, so the lookup subset's every
 * rule is exercised: two MODULEs (the second without DEFINES), a node with two DEFINES edges (the
 * last wins) and one to an id (not a definer), `__all__` MEMBERs declared without DEFINES, defined
 * but not declared, and declared only from a TYPE_DECL, a declared CALL and UNKNOWN (dropped), a
 * fallback IMPORT, an undeclared IMPORT, a definer whose `name` is not a string, and CALLS edges
 * between the others.
 */
const rowRange = (row: number): SourceRange => ({
  startRow: row,
  startColumn: 0,
  endRow: row,
  endColumn: 5,
});
const sid = (s: string): string => `file:s.py:${s}`;
const symRef = (key: string) => ({ by: 'fqn', label: 'SYMBOL', key }) as const;
const edgeOf = (
  type: EdgeElement['type'],
  from: EdgeElement['from'],
  to: EdgeElement['to'],
): EdgeElement => ({ type, from, to, properties: {} });

function synthetic(base: ExtractedFile): ExtractedFile {
  const id = (s: string): string => `file:${base.path}:${s}`;
  const node = (
    label: NodeElement['label'],
    key: string,
    row: number,
    properties: Record<string, PropertyValue> = {},
    nameRange?: SourceRange,
  ): NodeElement => ({
    label,
    id: id(key),
    file: base.path,
    revision_id: base.revision_id,
    tier: 'structural',
    range: rowRange(row),
    ...(nameRange !== undefined ? { nameRange } : {}),
    properties,
  });
  const byId = (label: NodeElement['label'], key: string) =>
    ({ by: 'id', label, key: id(key) }) as const;
  return {
    ...base,
    nodes: [
      node('MODULE', 'm1', 0, { name: 's' }),
      node('MODULE', 'm2', 1),
      node('METHOD', 'f', 2, { name: 'f' }, rowRange(2)),
      node('MEMBER', 'all1', 3, { name: '__all__', all_names: ['f'] }),
      node('MEMBER', 'all2', 4, { name: '__all__', all_names: ['g'] }),
      node('MEMBER', 'all3', 5, { name: '__all__', all_names: ['h'] }),
      node('CALL', 'call', 6, { name: 'f' }),
      node('UNKNOWN', 'unk', 7),
      node('IMPORT', 'imp', 8, { import_fallback: true }),
      node('IMPORT', 'imp2', 9),
      node('TYPE_DECL', 't', 10, { name: 7 }),
      node('PARAM', 'p', 11, { name: 'x' }),
    ],
    edges: [
      edgeOf('DEFINES', byId('MODULE', 'm1'), symRef('`s.py`/')),
      edgeOf('DEFINES', byId('METHOD', 'f'), symRef('`s.py`/a().')),
      edgeOf('CALLS', byId('CALL', 'call'), symRef('`s.py`/a().')),
      edgeOf('DEFINES', byId('METHOD', 'f'), symRef('`s.py`/b().')),
      edgeOf('DEFINES', byId('METHOD', 'f'), byId('PARAM', 'p')),
      edgeOf('DECLARES', byId('MODULE', 'm2'), byId('METHOD', 'f')),
      edgeOf('DECLARES', byId('MODULE', 'm1'), byId('MEMBER', 'all1')),
      edgeOf('DEFINES', byId('MEMBER', 'all2'), symRef('`s.py`/__all__.')),
      edgeOf('DECLARES', byId('TYPE_DECL', 't'), byId('MEMBER', 'all3')),
      edgeOf('DECLARES', byId('MODULE', 'm1'), byId('CALL', 'call')),
      edgeOf('DECLARES', byId('MODULE', 'm1'), byId('UNKNOWN', 'unk')),
      edgeOf('DECLARES', byId('MODULE', 'm1'), byId('IMPORT', 'imp')),
      edgeOf('DEFINES', byId('TYPE_DECL', 't'), symRef('`s.py`/T#')),
      edgeOf('CALLS', byId('CALL', 'call'), symRef('site:python-stdlib`len().')),
      edgeOf('HAS_PARAM', byId('METHOD', 'f'), byId('PARAM', 'p')),
    ],
  };
}

/** What HeldFile.lookup's doc keeps, read off the extraction by hand. */
function expectedLookup(file: ExtractedFile) {
  const modules = new Set(file.nodes.filter((n) => n.label === 'MODULE').map((n) => n.id));
  const defines = new Map<string, string>();
  const declared = new Set<string>();
  for (const e of file.edges) {
    if (e.from.by !== 'id') continue;
    if (e.type === 'DEFINES' && e.to.by === 'fqn') defines.set(e.from.key, e.to.key);
    if (e.type === 'DECLARES' && e.to.by === 'id' && modules.has(e.from.key))
      declared.add(e.to.key);
  }
  const named = new Set(file.refSites.filter((r) => r.kind === 'import').map((r) => r.nodeId));
  // Loop 13 decision 597: the function a field holds is the inline METHOD with the field's name token.
  const fields = new Set(
    file.nodes.filter((n) => n.label === 'MEMBER' && n.nameRange && defines.has(n.id)).map(tokenOf),
  );
  const isHeldInline = (n: NodeElement) =>
    n.label === 'METHOD' && n.properties['inline'] === true && fields.has(tokenOf(n));
  return file.nodes
    .filter(
      (n) =>
        n.label === 'MODULE' ||
        defines.has(n.id) ||
        isHeldInline(n) ||
        (declared.has(n.id) &&
          (n.label === 'IMPORT' || (n.label === 'MEMBER' && n.properties['name'] === '__all__'))),
    )
    .map((n) => {
      const name = n.properties['name'];
      const all = n.label === 'MEMBER' && name === '__all__' && declared.has(n.id);
      return {
        id: n.id,
        label: n.label,
        range: n.range,
        ...(n.nameRange !== undefined ? { nameRange: n.nameRange } : {}),
        ...(typeof name === 'string' ? { name } : {}),
        ...(n.properties['import_fallback'] === true ? { importFallback: true } : {}),
        // Decision 205: `exported` when it is a boolean.
        ...(typeof n.properties['exported'] === 'boolean'
          ? { exported: n.properties['exported'] }
          : {}),
        ...(all && 'all_names' in n.properties ? { allNames: n.properties['all_names'] } : {}),
        // Decision 347f: an exact `__all__` (beside allNames) and an annotation with no value.
        ...(all && n.properties['all_exact'] === true ? { allExact: true } : {}),
        ...(n.properties['annotation_only'] === true ? { annotationOnly: true } : {}),
        // BMO-263: an inline METHOD is kept for its DEFINES, and says it binds no name; decision 597:
        // or for the field that holds it.
        ...((defines.has(n.id) || isHeldInline(n)) && n.properties['inline'] === true
          ? { inline: true }
          : {}),
        // BMO-204: a declared IMPORT no import site names keeps its non-empty source_text.
        ...(n.label === 'IMPORT' &&
        declared.has(n.id) &&
        !named.has(n.id) &&
        typeof n.properties['source_text'] === 'string' &&
        n.properties['source_text'] !== ''
          ? { sourceText: n.properties['source_text'] }
          : {}),
        ...(defines.has(n.id) ? { defines: defines.get(n.id) } : {}),
        declared: declared.has(n.id),
      };
    });
}

/** Every value reachable from `value`, with its path. */
function* walk(value: unknown, path = '$'): Generator<[string, unknown]> {
  yield [path, value];
  if (typeof value !== 'object' || value === null) return;
  for (const [k, v] of Object.entries(value)) yield* walk(v, `${path}.${k}`);
}
const nodeShaped = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && 'tier' in v && 'properties' in v && 'file' in v;
const edgeShaped = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && 'from' in v && 'to' in v && 'type' in v;

const HELD_KEYS = [
  'calls',
  'edgeCount',
  'elementDigest',
  'grammarId',
  'interfaceHash',
  'lookup',
  'nodeCount',
  'path',
  'refSites',
  'revision_id',
  'stats',
  'symbols',
];

describe('compactFile: a held file keeps no nodes array and no full edges array (decisions 191c, 192)', () => {
  it('holds exactly its fields: the CALLS list is its only edges, and no node is a NodeElement', async () => {
    const problems: unknown[] = [];
    const tally = { calls: 0, fallback: 0, allNames: 0, dropped: 0 };
    for (const file of await extractAll(WORKSPACE)) {
      const before = structuredClone(file);
      const held = compactFile(file);
      // Round two (review B1): pure, and `stats` shared like `symbols` and `refSites`.
      expect(file).toEqual(before);
      expect(held.stats === file.stats).toBe(true);
      // BMO-244 part 1 (decision 446): a Python file with a class or a rename holds its channel too.
      const classes = file.pythonClasses !== undefined ? ['pythonClasses'] : [];
      if (
        JSON.stringify(Object.keys(held).toSorted()) !==
        JSON.stringify([...HELD_KEYS, ...classes].toSorted())
      ) {
        problems.push({ file: file.path, keys: Object.keys(held) });
      }
      for (const [path, value] of walk(held)) {
        if (value === file.nodes || value === file.edges || nodeShaped(value))
          problems.push({ file: file.path, path });
        if (edgeShaped(value) && !/^\$\.calls\.\d+\.edge$/.test(path))
          problems.push({ file: file.path, path });
      }
      const calls = [...file.edges.entries()].filter(([, e]) => e.type === 'CALLS');
      expect(held.calls).toEqual(calls.map(([index, edge]) => ({ index, edge })));
      expect(held.calls.every((c, i) => c.edge === calls[i]?.[1])).toBe(true);
      expect([held.symbols, held.refSites, held.stats]).toEqual([
        file.symbols,
        file.refSites,
        file.stats,
      ]);
      expect(held.symbols === file.symbols && held.refSites === file.refSites).toBe(true);
      expect(held.lookup).toStrictEqual(expectedLookup(file));
      expect([
        held.path,
        held.grammarId,
        held.revision_id,
        held.elementDigest,
        held.interfaceHash,
        held.nodeCount,
        held.edgeCount,
      ]).toEqual([
        file.path,
        file.grammarId,
        file.revision_id,
        file.elementDigest,
        file.interfaceHash,
        file.nodes.length,
        file.edges.length,
      ]);
      tally.calls += held.calls.length;
      tally.fallback += held.lookup.filter((n) => n.importFallback === true).length;
      tally.allNames += held.lookup.filter((n) => Array.isArray(n.allNames)).length;
      tally.dropped += file.nodes.length - held.lookup.length;
    }
    expect(problems).toEqual([]);
    expect(Object.entries(tally).filter(([, n]) => n === 0)).toEqual([]);
  });

  it('round two (review A1-A3): every rule of the lookup subset, on an extraction no parser emits', async () => {
    const [base] = await extractAll({ 's.py': 'x = 1\n' });
    if (base === undefined) throw new Error('s.py not extracted');
    const file = synthetic(base);
    const id = sid;
    const held = compactFile(file);
    // From HeldFile's and HeldLookupNode's docs, entry by entry: m1 a MODULE with DEFINES; m2 a
    // MODULE (kept by label); f the LAST of its DEFINES-to-fqn edges, declared from the second
    // MODULE; all1 a declared `__all__` MEMBER with no DEFINES (allNames kept); all2 defined, not
    // declared (allNames left out); imp a declared IMPORT (importFallback); t a definer whose name
    // is a number (no `name`). all3 (declared only from a TYPE_DECL), call, unk, imp2 and p are
    // dropped.
    expect(held).toStrictEqual({
      path: file.path,
      grammarId: file.grammarId,
      revision_id: file.revision_id,
      stats: file.stats,
      elementDigest: file.elementDigest,
      interfaceHash: file.interfaceHash,
      symbols: file.symbols,
      refSites: file.refSites,
      lookup: [
        {
          id: id('m1'),
          label: 'MODULE',
          range: rowRange(0),
          name: 's',
          defines: '`s.py`/',
          declared: false,
        },
        { id: id('m2'), label: 'MODULE', range: rowRange(1), declared: false },
        {
          id: id('f'),
          label: 'METHOD',
          range: rowRange(2),
          nameRange: rowRange(2),
          name: 'f',
          defines: '`s.py`/b().',
          declared: true,
        },
        {
          id: id('all1'),
          label: 'MEMBER',
          range: rowRange(3),
          name: '__all__',
          allNames: ['f'],
          declared: true,
        },
        {
          id: id('all2'),
          label: 'MEMBER',
          range: rowRange(4),
          name: '__all__',
          defines: '`s.py`/__all__.',
          declared: false,
        },
        {
          id: id('imp'),
          label: 'IMPORT',
          range: rowRange(8),
          importFallback: true,
          declared: true,
        },
        {
          id: id('t'),
          label: 'TYPE_DECL',
          range: rowRange(10),
          defines: '`s.py`/T#',
          declared: false,
        },
      ],
      calls: [
        { index: 2, edge: file.edges[2] },
        { index: 13, edge: file.edges[13] },
      ],
      nodeCount: 12,
      edgeCount: 15,
    });
    // lookupFile's doc: DEFINES in entry order, then DECLARES from the FIRST MODULE entry (m1, though
    // f was declared from m2), then the held CALLS.
    const looked = lookupFile(held);
    expect(looked).toStrictEqual(expectedLookupFile(file, expectedLookup(file)));
    expect(looked.edges.filter((e) => e.type === 'DECLARES').map((e) => e.from.key)).toEqual([
      id('m1'),
      id('m1'),
      id('m1'),
    ]);
  });
});

describe('lookupFile: the resolve pass reads a held file as it read the extraction', () => {
  it("round two (review A3): each held file's lookupFile is exactly the extraction its doc names", async () => {
    for (const file of await extractAll(WORKSPACE)) {
      expect(lookupFile(compactFile(file))).toStrictEqual(
        expectedLookupFile(file, expectedLookup(file)),
      );
    }
  });

  it('createDefinitionLookup answers every query as over the full extractions', async () => {
    const full = await extractAll(WORKSPACE);
    const mixed = full.map((f, i) => (i % 2 === 0 ? lookupFile(compactFile(f)) : f));
    const compact = full.map((f) => lookupFile(compactFile(f)));
    const answers = (files: readonly ExtractedFile[]) => {
      const sealed = sealExtractedFiles(files);
      if (sealed.kind !== 'ok') throw new Error('seal failed');
      const lookup = createDefinitionLookup(sealed.set);
      const out: unknown[] = [];
      const paths = [...full.map((f) => f.path), wp('nope.py')];
      for (const p of paths)
        out.push(['file', p, lookup.isIndexed(p), lookup.importBindings(p), lookup.dunderAll(p)]);
      for (const f of full) {
        for (const n of f.nodes) {
          const at = [n.range.startRow, n.range.startColumn, n.range.endRow, n.range.endColumn];
          out.push([
            'at',
            n.id,
            lookup.symbolAt(f.path, at[0] ?? 0, at[1] ?? 0),
            lookup.symbolAt(f.path, at[2] ?? 0, at[3] ?? 0),
          ]);
          if (n.nameRange !== undefined)
            out.push([
              'name-at',
              n.id,
              lookup.symbolAt(f.path, n.nameRange.startRow, n.nameRange.startColumn),
            ]);
          for (const p of paths)
            out.push([
              'named',
              p,
              n.properties['name'],
              lookup.symbolNamed(p, String(n.properties['name'])),
            ]);
        }
        for (const s of f.refSites)
          out.push(['site', s.id, lookup.symbolAt(s.filePath, s.position.row, s.position.column)]);
        for (const s of f.symbols)
          out.push(['has', s.fqn, lookup.hasSymbol(s.fqn), lookup.hasSymbol(`${s.fqn}x`)]);
      }
      return out;
    };
    const want = answers(full);
    expect(answers(mixed)).toEqual(want);
    expect(answers(compact)).toEqual(want);
    // Anti-vacuity: the corpus reaches each kind of answer.
    const flat = JSON.stringify(want);
    expect([
      flat.includes('"named"'),
      want.some((a) => Array.isArray(a) && a[0] === 'file' && a[4] === null),
    ]).toEqual([true, true]);
    expect(want.some((a) => Array.isArray(a) && a[0] === 'file' && Array.isArray(a[4]))).toBe(true);
    expect(want.some((a) => Array.isArray(a) && a[0] === 'named' && typeof a[3] === 'string')).toBe(
      true,
    );
  });

  it('runResolvePass over held files: the same batches, summary and dependents; each held file its CompactResolution', async () => {
    const full = await extractAll(WORKSPACE);
    const first = resolved(await pass(full));
    const held = full.map((f, i) => (i === 0 ? f : compactFile(f)));
    const viaHeld = resolved(await pass(held));
    expect([sorted(viaHeld.batches), viaHeld.summary, viaHeld.dependents]).toEqual([
      sorted(first.batches),
      first.summary,
      first.dependents,
    ]);
    expect([...viaHeld.files.keys()]).toEqual([full[0]?.path]);
    expect(viaHeld.files.get(wp(full[0]?.path ?? ''))).toEqual(
      first.files.get(wp(full[0]?.path ?? '')),
    );
    // Round two (review A4): `compact` holds the HeldFiles alone, in set (path) order; none without
    // a HeldFile.
    expect([...first.compact.keys()]).toEqual([]);
    expect([...viaHeld.compact.keys()]).toEqual(['main.py', 'pkg/core.py', 'pkg/util.py']);
    // Round two (review A5): the carrier in nodeProperties order.
    const firstEntries = carrierEntries(full, first.batches);
    for (const f of full.slice(1)) {
      expectParts(viaHeld.compact.get(f.path), first.files.get(f.path), f, firstEntries);
    }
    expect([...firstEntries.values()].flat().length).toBeGreaterThan(1);

    // A save re-resolves its importers (U6c.2b): the dependents and their parts, held or full.
    const util = await extractOne('pkg/util.py', UTIL_WITHOUT_HELPER);
    const options = { held: first.batches, resolve: new Set([util.path]) };
    const others = full.filter((f) => f.path !== util.path);
    const wantSave = resolved(await pass([util, ...others], options));
    const gotSave = resolved(await pass([util, ...others.map(compactFile)], options));
    expect(wantSave.dependents.length).toBeGreaterThan(0);
    expect([gotSave.dependents, sorted(gotSave.batches), gotSave.summary]).toEqual([
      wantSave.dependents,
      sorted(wantSave.batches),
      wantSave.summary,
    ]);
    // Round two (review A4): every held file has its parts, the dependents and the ones that reused
    // their batch alike; only the extracted file is in `files`.
    expect([...gotSave.files.keys()]).toEqual(['pkg/util.py']);
    expect([...gotSave.compact.keys()]).toEqual(['main.py', 'pkg/__init__.py', 'pkg/core.py']);
    expect(wantSave.dependents.length).toBeLessThan(others.length);
    const saveEntries = carrierEntries([util, ...others], wantSave.batches);
    for (const raw of others) {
      expectParts(gotSave.compact.get(raw.path), wantSave.files.get(raw.path), raw, saveEntries);
    }
  });

  it('round two (review B3): a carried SYMBOL two files hold is the one of the first in set order', async () => {
    const full = await extractAll(WORKSPACE);
    const helper = full
      .find((f) => f.path === 'pkg/util.py')
      ?.symbols.find((s) => s.fqn === '`pkg/util.py`/helper().');
    if (helper === undefined) throw new Error('no helper SYMBOL');
    const marked = { ...helper, properties: { ...helper.properties, marker: 'pkg/__init__.py' } };
    // pkg/__init__.py sorts before pkg/util.py, so its copy is the one the pass carries.
    const doctored = full.map((f) =>
      f.path === 'pkg/__init__.py' ? { ...f, symbols: [...f.symbols, marked] } : f,
    );
    const want = resolved(await pass(doctored));
    const got = resolved(
      await pass(doctored.map((f) => (f.path === 'main.py' ? compactFile(f) : f))),
    );
    const main = doctored.find((f) => f.path === 'main.py');
    if (main === undefined) throw new Error('no main.py');
    expectParts(
      got.compact.get(main.path),
      want.files.get(main.path),
      main,
      carrierEntries(doctored, want.batches),
    );
    // Anti-vacuity, on the full pass's side: the marked copy is what main.py carries.
    expect(want.files.get(main.path)?.file.symbols).toContainEqual(marked);
  });
});

// Controller decision 205: a TypeScript file's export table and its definers' `exported` flags are
// part of what createDefinitionLookup reads (moduleExports, definerExported), so the held form keeps
// both. Expected values come from HeldFile's, HeldLookupNode's and lookupFile's docs applied to the
// extraction, and from the full extraction where the contract is "as over the full extraction".
const TS_WORKSPACE: Readonly<Record<string, string>> = {
  'web/a.ts': [
    'export function f() {}',
    'function g() {}',
    'export default class K {}',
    'export const m = 1;',
    'export { g as h };',
    "export * from './b';",
    '',
  ].join('\n'),
  'web/b.ts': ['export class B {}', "export { f as ff } from './a';", 'class Hidden {}', ''].join(
    '\n',
  ),
  'web/c.tsx': ['export default function App() {', '  return <div />;', '}', ''].join('\n'),
};
const PY_SMALL: Readonly<Record<string, string>> = {
  'p.py': 'def f():\n    pass\n\n\ndef _g():\n    pass\n',
};

interface ExportAnswers {
  readonly path: string;
  readonly table: unknown;
  readonly flags: readonly (readonly [string, boolean | undefined])[];
}

describe('decision 205: the export table and the exported flags survive the held form', () => {
  it("compactFile holds the extraction's exports (the same object) and each lookup node's exported", async () => {
    const files = await extractAll(TS_WORKSPACE);
    for (const file of files) {
      const held = compactFile(file);
      const returns = file.returnTypes !== undefined ? ['returnTypes'] : [];
      const members = file.typeMembers !== undefined ? ['typeMembers'] : [];
      expect(Object.keys(held).toSorted()).toEqual(
        [...HELD_KEYS, 'exports', ...returns, ...members].toSorted(),
      );
      expect(held.exports).toBe(file.exports);
      expect(held.lookup).toStrictEqual(expectedLookup(file));
      const looked = lookupFile(held);
      expect(looked).toStrictEqual(expectedLookupFile(file, expectedLookup(file)));
      expect(looked.exports).toBe(file.exports);
    }
    // Anti-vacuity: each TS file has a table, and held lookup nodes carry exported true and false.
    expect(files.map((f) => f.exports !== undefined)).toEqual([true, true, true]);
    // BMO-229 R1c: a.ts (f, g) and c.tsx (App) list returnTypes; b.ts declares no function or method.
    expect(files.map((f) => f.returnTypes !== undefined)).toEqual([true, false, true]);
    // BMO-272 (decision 530): a.ts and b.ts give names of each other on; c.tsx names no class.
    expect(files.map((f) => f.typeMembers !== undefined)).toEqual([true, true, false]);
    const flags = files.flatMap((f) => compactFile(f).lookup.map((n) => n.exported));
    expect([flags.includes(true), flags.includes(false)]).toEqual([true, true]);
  });

  it('round two (review F12): a lookup node keeps exported only when it is a boolean', async () => {
    const [base] = await extractAll({ 's.py': 'x = 1\n' });
    if (base === undefined) throw new Error('s.py not extracted');
    const plain = synthetic(base);
    const flags: Readonly<Record<string, PropertyValue>> = { m1: true, f: 'yes', t: false };
    const file: ExtractedFile = {
      ...plain,
      nodes: plain.nodes.map((n) => {
        const flag = flags[n.id.slice(sid('').length)];
        return flag === undefined ? n : { ...n, properties: { ...n.properties, exported: flag } };
      }),
    };
    const held = compactFile(file);
    const want = [
      [sid('m1'), true],
      [sid('m2'), 'absent'],
      [sid('f'), 'absent'],
      [sid('all1'), 'absent'],
      [sid('all2'), 'absent'],
      [sid('imp'), 'absent'],
      [sid('t'), false],
    ];
    expect(held.lookup.map((n) => [n.id, 'exported' in n ? n.exported : 'absent'])).toEqual(want);
    expect(
      lookupFile(held).nodes.map((n) => [
        n.id,
        'exported' in n.properties ? n.properties['exported'] : 'absent',
      ]),
    ).toEqual(want);
  });

  it('a file with no export table holds no exports key, and its lookupFile has none', async () => {
    const [py] = await extractAll(PY_SMALL);
    if (py === undefined) throw new Error('p.py not extracted');
    expect('exports' in py).toBe(false);
    expect('exports' in compactFile(py)).toBe(false);
    expect('exports' in lookupFile(compactFile(py))).toBe(false);
  });

  it('createDefinitionLookup answers moduleExports and definerExported as over the full extractions', async () => {
    const full = await extractAll({ ...TS_WORKSPACE, ...PY_SMALL });
    const names = [
      ...new Set(full.flatMap((f) => f.nodes.map((n) => n.properties['name']))),
    ].filter((n): n is string => typeof n === 'string');
    const answers = (files: readonly ExtractedFile[]): ExportAnswers[] => {
      const sealed = sealExtractedFiles(files);
      if (sealed.kind !== 'ok') throw new Error('seal failed');
      const lookup = createDefinitionLookup(sealed.set);
      return [...full.map((f) => f.path), wp('nope.ts')].map((path) => ({
        path,
        table: lookup.moduleExports?.(path),
        flags: names.map((name) => [name, lookup.definerExported?.(path, name)] as const),
      }));
    };
    const want = answers(full);
    expect(answers(full.map((f) => lookupFile(compactFile(f))))).toEqual(want);
    expect(answers(full.map((f, i) => (i % 2 === 0 ? lookupFile(compactFile(f)) : f)))).toEqual(
      want,
    );
    // Anti-vacuity: the corpus reaches a table, no table, and each definerExported answer.
    expect(want.map((a) => a.table !== undefined)).toEqual([true, true, true, false, false]);
    const flat = want.flatMap((a) => a.flags.map(([, v]) => v));
    expect([flat.includes(true), flat.includes(false), flat.includes(undefined)]).toEqual([
      true,
      true,
      true,
    ]);
  });
});

// Controller decision 211 (sprint 86c): an interface, type alias, enum and a module-level variable
// are definers, a MEMBER's `exported` a flag the held form keeps, and symbolsNamed answers over the
// held form as over the full extraction (lookupFile's doc: "as over the full extraction"). Expected
// values by hand from web/t.ts and contract.ts symbolsNamed / definerExported.
const TS_TYPES: Readonly<Record<string, string>> = {
  'web/t.ts': [
    'export const X = 1;',
    'export type X = number;',
    'export interface I { a: number }',
    'export enum E { A }',
    'const c = 2;',
    'export { c as see };',
    'let hidden = 3;',
    '',
  ].join('\n'),
};

const tFqn = (rest: string) => `\`web/t.ts\`/${rest}`;

describe("decision 211: symbolsNamed and a MEMBER's exported survive the held form", () => {
  it('answers each name as over the full extraction, two fqns for a value and a type', async () => {
    const full = await extractAll(TS_TYPES);
    const T = wp('web/t.ts');
    const NAMES = ['X', 'I', 'E', 'c', 'see', 'hidden', 'a', 'A'];
    const answers = (files: readonly ExtractedFile[]) => {
      const sealed = sealExtractedFiles(files);
      if (sealed.kind !== 'ok') throw new Error('seal failed');
      const lookup = createDefinitionLookup(sealed.set);
      return NAMES.map((name) => [
        name,
        lookup.symbolsNamed?.(T, name),
        lookup.definerExported?.(T, name),
      ]);
    };
    const want = [
      ['X', [tFqn('X.'), tFqn('X#')], true],
      ['I', [tFqn('I#')], true],
      ['E', [tFqn('E#')], true],
      ['c', [tFqn('c.')], true],
      ['see', [], undefined],
      ['hidden', [tFqn('hidden.')], false],
      ['a', [], undefined],
      ['A', [], undefined],
    ];
    expect(answers(full)).toEqual(want);
    expect(answers(full.map((f) => lookupFile(compactFile(f))))).toEqual(want);
  });
});

// BMO-187 (controller decision 347f Q2, Q3 B): the watch rebuilds the lookup a file had from its held
// form (cascade.ts ReadIndex.cascade), so a MEMBER's annotation_only and an exact `__all__`'s
// all_exact survive it, and symbolNamed and exactDunderAll answer over the held form as over the full
// extraction (lookupFile's doc). Expected values by hand from the files below and C-RESOLVE.
const PY_347F: Readonly<Record<string, string>> = {
  'ann.py': 'handler: object\ndef run():\n    pass\nrun: object\n',
  'w.py': "__all__ = ['a']\na = 1\n",
  'v.py': "__all__ = ['a']\n__all__ += ['b']\na = b = 1\n",
};

/** The 347f reads over a set of PY_347F's files, full or held. */
function answers347f(files: readonly ExtractedFile[]): unknown[] {
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  const lookup = createDefinitionLookup(sealed.set);
  return [
    lookup.symbolNamed(wp('ann.py'), 'handler'),
    lookup.symbolNamed(wp('ann.py'), 'run'),
    lookup.exactDunderAll?.(wp('w.py')),
    lookup.exactDunderAll?.(wp('v.py')),
  ];
}

/** symbolAt at `run: object` (row 3), the annotation's own name token: an exact point read (C-RESOLVE 347f). */
function annotationAt347f(files: readonly ExtractedFile[]): string | undefined {
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  return createDefinitionLookup(sealed.set).symbolAt(wp('ann.py'), 3, 0);
}

describe('decision 347f: annotation_only and all_exact survive the held form', () => {
  it('symbolNamed passes over the annotation, and exactDunderAll answers, as over the full extractions', async () => {
    const full = await extractAll(PY_347F);
    const answers = answers347f;
    const want = [undefined, '`ann.py`/run().', ['a'], undefined];
    expect(answers(full)).toEqual(want);
    expect(answers(full.map((f) => lookupFile(compactFile(f))))).toEqual(want);
  });

  it('the held form keeps every annotation_only MEMBER, flagged, so symbolAt answers as before', async () => {
    const full = await extractAll(PY_347F);
    for (const file of full) expect(compactFile(file).lookup).toStrictEqual(expectedLookup(file));
    expect(annotationAt347f(full)).toBe('`ann.py`/run.');
    expect(annotationAt347f(full.map((f) => lookupFile(compactFile(f))))).toBe('`ann.py`/run.');
  });
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** The extraction build `indexed` gives its engine, so every replace-file it records (INV-30). */
const BUILD = 'b'.repeat(64);

/** Indexes WORKSPACE into a memory store, recording every replace-file and every extraction. */
async function indexed(): Promise<{
  root: string;
  memory: MemoryStore;
  ops: Map<string, ReplaceFileOp>;
  raws: Map<string, ExtractedFile>;
}> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-held-'));
  roots.push(root);
  for (const [path, text] of Object.entries(WORKSPACE)) {
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(join(root, path)), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(join(root, path), text);
  }
  const memory = createMemoryStore();
  const ops = new Map<string, ReplaceFileOp>();
  const recording: MemoryStore = {
    ...memory,
    async write(op: WriteOp) {
      if (op.kind === 'replace-file') ops.set(op.file, op);
      return memory.write(op);
    },
  };
  const base = createExtractor();
  const raws = new Map<string, ExtractedFile>();
  const extractor: Extractor = {
    contractVersion: base.contractVersion,
    grammars: base.grammars,
    coverage: (grammar) => base.coverage(grammar),
    extract(request) {
      const out = base.extract(request);
      if (out.kind !== 'failed') raws.set(out.file.path, out.file);
      return out;
    },
  };
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    { memoryStore: recording, extractor, extractBuild: () => Promise.resolve(BUILD) },
  );
  const session = await engine.connect(
    { host: 'localhost', port: 6382, graph: 'cpg' },
    { readOnly: false },
  );
  await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  return { root, memory, ops, raws };
}

describe('rebuildReplaceFile: a dependent written from the store slice is byte for byte the full one', () => {
  it("with the pass's own resolution it is the op the index wrote; with none, toWriteOp of the extraction", async () => {
    const { root, memory, ops, raws } = await indexed();
    const full = resolved(
      await runResolvePass([...raws.values()], {
        rootPath: root,
        sourceRoots: 'auto',
        createLinks: links,
      }),
    );
    const problems: unknown[] = [];
    const tally = { restored: 0, carried: 0, carrier: 0 };
    for (const [path, raw] of raws) {
      const op = ops.get(path);
      const r = full.files.get(raw.path);
      if (op === undefined || r === undefined) throw new Error(`nothing written for ${path}`);
      // oxlint-disable-next-line no-await-in-loop -- one file after the other
      const slice = await memory.readFile(raw.path);
      const held = compactFile(raw);
      const parts = partsOf(r, raw);
      const empty: CompactResolution = { carrier: new Map(), carried: [], resolved: [] };
      const before = structuredClone({ held, slice, parts, empty });
      const built = rebuildReplaceFile(held, slice, parts, op.seq, BUILD);
      const same = attachSourceFile(built).op;
      if (JSON.stringify(same) !== JSON.stringify(op)) problems.push({ path, as: 'written' });
      const none = rebuildReplaceFile(held, slice, empty, op.seq, BUILD);
      if (JSON.stringify(none) !== JSON.stringify(toWriteOp(raw, [], op.seq, BUILD)))
        problems.push({ path, as: 'unresolved' });
      // Round two (review B2): pure, and every EdgeElement's row has a copy of its properties.
      expect({ held, slice, parts, empty }).toEqual(before);
      const sources = new Set<object>([
        ...held.calls.map((c) => c.edge.properties),
        ...parts.resolved.map((e) => e.properties),
      ]);
      if ([...built.edges, ...none.edges].some((e) => sources.has(e.properties))) {
        problems.push({ path, as: 'shares an EdgeElement properties object' });
      }
      tally.restored +=
        raw.edges.filter((e) => e.type === 'CALLS').length -
        r.file.edges.filter((e) => e.type === 'CALLS').length;
      tally.carried += r.file.symbols.length - raw.symbols.length;
      tally.carrier += partsOf(r, raw).carrier.size;
    }
    expect(problems).toEqual([]);
    expect(Object.entries(tally).filter(([, n]) => n === 0)).toEqual([]);
  });

  it('refuses a slice that does not match the held file, naming both counts', async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const held = compactFile(raw);
    const slice = await memory.readFile(raw.path);
    const none = { carrier: new Map(), carried: [], resolved: [] };
    const rows = slice.nodes.filter((n) => n.label !== 'FILE').length;
    const extractorEdges = raw.edges.length - held.calls.length;
    const said = (r: number, e: number) =>
      `held file pkg/core.py does not match the store: ${String(r)} file-owned rows and ${String(e)} extractor edges, held ${String(raw.nodes.length)} and ${String(extractorEdges)}`;
    const shortRow = {
      ...slice,
      nodes: slice.nodes.filter(
        (n) => n.label === 'FILE' || n !== slice.nodes.find((m) => m.label !== 'FILE'),
      ),
    };
    expect(() => rebuildReplaceFile(held, shortRow, none, 9, BUILD)).toThrow(
      said(rows - 1, extractorEdges),
    );
    const extra = slice.edges.find((e) => e.type === 'HAS_PARAM' || e.type === 'IN_SCOPE');
    if (extra === undefined) throw new Error('no extractor edge to repeat');
    expect(() =>
      rebuildReplaceFile(held, { ...slice, edges: [...slice.edges, extra] }, none, 9, BUILD),
    ).toThrow(said(rows, extractorEdges + 1));
    // Round two (review A8): one row too many, one extractor edge too few, an empty slice.
    const firstRow = slice.nodes.find((n) => n.label !== 'FILE');
    if (firstRow === undefined) throw new Error('no file-owned row');
    expect(() =>
      rebuildReplaceFile(held, { ...slice, nodes: [...slice.nodes, firstRow] }, none, 9, BUILD),
    ).toThrow(said(rows + 1, extractorEdges));
    expect(() =>
      rebuildReplaceFile(
        held,
        { ...slice, edges: slice.edges.filter((e) => e !== extra) },
        none,
        9,
        BUILD,
      ),
    ).toThrow(said(rows, extractorEdges - 1));
    expect(() => rebuildReplaceFile(held, { nodes: [], edges: [] }, none, 9, BUILD)).toThrow(
      said(0, 0),
    );
    // The same slice passes the check (so the refusals above are the check's, not another throw).
    expect(() => rebuildReplaceFile(held, slice, none, 9, BUILD)).not.toThrow();
  });

  it('decision 197: sliceMismatch names the first row, in slice order, whose revision_id is not the held one (the FILE row too), before the counts', async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const held = compactFile(raw);
    const slice = await memory.readFile(raw.path);
    const none = { carrier: new Map(), carried: [], resolved: [] };
    expect(sliceMismatch(held, slice)).toBeUndefined();
    const at = (label: string, key: string, revision: string) =>
      `held file pkg/core.py does not match the store: ${label} row ${key} is at revision ${revision}, held ${raw.revision_id}`;
    type Row = (typeof slice.nodes)[number];
    const restamp = (row: Row, revision: unknown): Row => ({
      ...row,
      properties: { ...row.properties, revision_id: revision },
    });
    const ahead = 'f'.repeat(64);
    const fileRow = slice.nodes.find((n) => n.label === 'FILE');
    const rows = slice.nodes.filter((n) => n.label !== 'FILE');
    const first = rows[0];
    const last = rows.at(-1);
    if (fileRow === undefined || first === undefined || last === undefined || first === last)
      throw new Error('pkg/core.py has no FILE row or fewer than two file-owned rows');
    const only = (target: Row, revision: unknown) => ({
      ...slice,
      nodes: slice.nodes.map((n) => (n === target ? restamp(n, revision) : n)),
    });
    // FalkorDB down for the whole save: only the FILE row moved on.
    expect(sliceMismatch(held, only(fileRow, ahead))).toBe(at('FILE', fileRow.key, ahead));
    // Every row is checked, not only the first or the FILE row.
    expect(sliceMismatch(held, only(first, ahead))).toBe(at(first.label, first.key, ahead));
    expect(sliceMismatch(held, only(last, ahead))).toBe(at(last.label, last.key, ahead));
    // A row with no revision_id does not match; nor does a revision_id of another type.
    const { revision_id: _dropped, ...bare } = last.properties;
    expect(
      sliceMismatch(held, {
        ...slice,
        nodes: slice.nodes.map((n) => (n === last ? { ...n, properties: bare } : n)),
      }),
    ).toBe(at(last.label, last.key, 'none'));
    expect(sliceMismatch(held, only(last, 7))).toBe(at(last.label, last.key, '7'));
    // All rows ahead: the first in slice order is named.
    const allAhead = { ...slice, nodes: slice.nodes.map((n) => restamp(n, ahead)) };
    const head = slice.nodes[0];
    if (head === undefined) throw new Error('empty slice');
    expect(sliceMismatch(held, allAhead)).toBe(at(head.label, head.key, ahead));
    // A revision is named before the counts: a row too few and the FILE row ahead.
    expect(
      sliceMismatch(held, {
        ...slice,
        nodes: only(fileRow, ahead).nodes.filter((n) => n.key !== first.key),
      }),
    ).toBe(at('FILE', fileRow.key, ahead));
    // The counts' message is rebuildReplaceFile's, unchanged.
    const extractorEdges = raw.edges.length - held.calls.length;
    expect(sliceMismatch(held, { nodes: [], edges: [] })).toBe(
      `held file pkg/core.py does not match the store: 0 file-owned rows and 0 extractor edges, held ${String(raw.nodes.length)} and ${String(extractorEdges)}`,
    );
    // rebuildReplaceFile refuses a revision mismatch with the same message.
    expect(() => rebuildReplaceFile(held, only(fileRow, ahead), none, 9, BUILD)).toThrow(
      at('FILE', fileRow.key, ahead),
    );
    expect(() => rebuildReplaceFile(held, only(first, ahead), none, 9, BUILD)).toThrow(
      at(first.label, first.key, ahead),
    );
  });

  it("round two (review A6): decisions 139 and 123's drop rule, on resolver answers python-path never gives", async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const held = compactFile(raw);
    const slice = await memory.readFile(raw.path);
    const i11 = raw.edges.find((e) => e.type === 'CALLS');
    const otherCall = raw.nodes.find((n) => n.label === 'CALL' && n.id !== i11?.from.key);
    if (i11 === undefined || otherCall === undefined) throw new Error('no I11 CALLS to drop');
    const answer = (status: string, to: string, from = i11.from.key): EdgeElement => ({
      type: 'CALLS',
      from: { by: 'id', label: 'CALL', key: from },
      to: { by: 'fqn', label: 'SYMBOL', key: to },
      properties: { status, resolvedBy: 'test' },
    });
    const without = { ...raw, edges: raw.edges.filter((e) => e !== i11) };
    // [the resolver's CALLS, whether the I11 edge stays]: ambiguous elsewhere keeps it; ambiguous at
    // its own target, external or resolved anywhere drop it (139, 123); an answer from another CALL
    // at the same target keeps it.
    const cases: [EdgeElement, boolean][] = [
      [answer('ambiguous', '`pkg/x.py`/other().'), true],
      [answer('ambiguous', i11.to.key), false],
      [answer('external', '`pkg/x.py`/other().'), false],
      [answer('resolved', '`pkg/x.py`/other().'), false],
      [answer('unresolved', i11.to.key, otherCall.id), true],
    ];
    const problems: unknown[] = [];
    for (const [r, kept] of cases) {
      const got = rebuildReplaceFile(
        held,
        slice,
        { carrier: new Map(), carried: [], resolved: [r] },
        7,
        BUILD,
      );
      const want = toWriteOp(kept ? raw : without, [r], 7, BUILD);
      if (JSON.stringify(got) !== JSON.stringify(want))
        problems.push({ answer: r.properties, kept });
    }
    expect(problems).toEqual([]);
  });

  // Sprint 89c round two (review A C1): the five new carrier properties a slice row holds are resolve
  // output too, so a rebuild drops the stored ones and takes only the new carrier's.
  it('sprint 89c: a stored target_symbol and base lists are replaced by the new carrier, never kept', async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const held = compactFile(raw);
    const slice = await memory.readFile(raw.path);
    const typeRow = slice.nodes.find((n) => n.label === 'TYPE_DECL');
    const importRow = slice.nodes.find((n) => n.label === 'IMPORT');
    if (typeRow === undefined || importRow === undefined)
      throw new Error('no TYPE_DECL or IMPORT row');
    const STALE = {
      target_symbol: ['stale'],
      base_resolution_status: ['stale'],
      base_resolution_reason: ['stale'],
      base_target_symbol: ['stale'],
      base_target_module: ['stale'],
    };
    const stale = {
      ...slice,
      nodes: slice.nodes.map((n) =>
        n === typeRow || n === importRow ? { ...n, properties: { ...n.properties, ...STALE } } : n,
      ),
    };
    const fresh = {
      base_resolution_status: ['unresolved'],
      base_resolution_reason: ['no-definition'],
      base_target_symbol: [''],
      base_target_module: [''],
    };
    const carrier = new Map([[typeRow.key, fresh]]);
    const got = rebuildReplaceFile(held, stale, { carrier, carried: [], resolved: [] }, 7, BUILD);
    const want = toWriteOp(
      {
        ...raw,
        nodes: raw.nodes.map((n) =>
          n.id === typeRow.key ? { ...n, properties: { ...n.properties, ...fresh } } : n,
        ),
      },
      [],
      7,
      BUILD,
    );
    expect(JSON.stringify(got)).toBe(JSON.stringify(want));
  });

  it('round two (review A7): a carrier the store holds is replaced whole, never merged with the new one', async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const held = compactFile(raw);
    const slice = await memory.readFile(raw.path);
    const callRow = slice.nodes.find((n) => n.label === 'CALL');
    if (callRow === undefined) throw new Error('no CALL row');
    const stale = {
      ...slice,
      nodes: slice.nodes.map((n) =>
        n === callRow
          ? {
              ...n,
              properties: {
                ...n.properties,
                resolution_status: 'stale',
                resolution_reason: 'stale',
                target_module: 'stale',
              },
            }
          : n,
      ),
    };
    const carrier = new Map([[callRow.key, { resolution_status: 'unresolved' }]]);
    const got = rebuildReplaceFile(held, stale, { carrier, carried: [], resolved: [] }, 7, BUILD);
    // As the pass merges a carrier into the extraction's node: `{ ...properties, ...carrier }`.
    const want = toWriteOp(
      {
        ...raw,
        nodes: raw.nodes.map((n) =>
          n.id === callRow.key
            ? { ...n, properties: { ...n.properties, resolution_status: 'unresolved' } }
            : n,
        ),
      },
      [],
      7,
      BUILD,
    );
    expect(JSON.stringify(got)).toBe(JSON.stringify(want));
  });
});

// L5f (decisions 327, 328b; R7): the held form keeps ExtractedFile.syntaxError, the sealed extraction
// carries it, and a rebuilt replace-file's FILE row has syntax_error exactly as toWriteOp writes it.
// The extraction is a real one given a syntaxError by hand, so this pins the held form alone.
describe('L5f: syntaxError survives the held form', () => {
  const DAMAGE = '7:4 missing-token';

  it('compactFile keeps syntaxError, and holds no key for a file without one', async () => {
    const [clean] = await extractAll(PY_SMALL);
    if (clean === undefined) throw new Error('p.py not extracted');
    expect('syntaxError' in compactFile(clean)).toBe(false);
    expect(compactFile({ ...clean, syntaxError: DAMAGE }).syntaxError).toBe(DAMAGE);
  });

  it('the sealed extraction for a held file carries it (lookupFile)', async () => {
    const [clean] = await extractAll(PY_SMALL);
    if (clean === undefined) throw new Error('p.py not extracted');
    expect(lookupFile(compactFile({ ...clean, syntaxError: DAMAGE })).syntaxError).toBe(DAMAGE);
    expect('syntaxError' in lookupFile(compactFile(clean))).toBe(false);
  });

  it("rebuildReplaceFile's FILE row has syntax_error after loc and is toWriteOp of the full extraction", async () => {
    const { memory, raws, ops } = await indexed();
    const raw = raws.get('pkg/core.py');
    const op = ops.get('pkg/core.py');
    if (raw === undefined || op === undefined) throw new Error('pkg/core.py not written');
    const damaged: ExtractedFile = { ...raw, syntaxError: DAMAGE };
    const slice = await memory.readFile(raw.path);
    const empty: CompactResolution = { carrier: new Map(), carried: [], resolved: [] };
    const built = rebuildReplaceFile(compactFile(damaged), slice, empty, op.seq, BUILD);
    const fileRow = built.nodes.find((row) => row.label === 'FILE');
    expect(fileRow?.properties).toStrictEqual({
      interface_hash: raw.interfaceHash,
      loc: raw.stats.lineCount,
      syntax_error: DAMAGE,
    });
    expect(Object.keys(fileRow?.properties ?? {})).toEqual([
      'interface_hash',
      'loc',
      'syntax_error',
    ]);
    expect(JSON.stringify(built)).toBe(JSON.stringify(toWriteOp(damaged, [], op.seq, BUILD)));
  });
});

// Loop 13 decision 630: a watch rebuilds a FILE from the held form, so a list lost there would make every
// re-resolved C# FILE read as whole.
describe('unextracted survives the held form (loop 13 decision 630)', () => {
  const MISSING = ['bases', 'calls'];

  it('compactFile and lookupFile keep it, and hold no key for a file without one', async () => {
    const [whole] = await extractAll(PY_SMALL);
    if (whole === undefined) throw new Error('p.py not extracted');
    const partial = compactFile({ ...whole, unextracted: MISSING });
    expect([partial.unextracted, lookupFile(partial).unextracted]).toEqual([MISSING, MISSING]);
    expect('unextracted' in compactFile(whole)).toBe(false);
    expect('unextracted' in lookupFile(compactFile(whole))).toBe(false);
  });

  it("rebuildReplaceFile's op is toWriteOp of the full extraction", async () => {
    const { memory, raws, ops } = await indexed();
    const raw = raws.get('pkg/core.py');
    const op = ops.get('pkg/core.py');
    if (raw === undefined || op === undefined) throw new Error('pkg/core.py not written');
    const partial: ExtractedFile = { ...raw, unextracted: MISSING };
    const slice = await memory.readFile(raw.path);
    const empty: CompactResolution = { carrier: new Map(), carried: [], resolved: [] };
    const built = rebuildReplaceFile(compactFile(partial), slice, empty, op.seq, BUILD);
    expect(built.nodes.find((row) => row.label === 'FILE')?.properties).toStrictEqual({
      interface_hash: raw.interfaceHash,
      loc: raw.stats.lineCount,
      unextracted: MISSING,
    });
    expect(JSON.stringify(built)).toBe(JSON.stringify(toWriteOp(partial, [], op.seq, BUILD)));
  });
});

const tsLinks = (o: TsPathOptions) => [new TsPathResolver(o), new NullResolver()];
const loadsOf = (outcome: ResolvePassOutcome) =>
  [...resolved(outcome).batches.values()].map((b) => b.loads);

describe("BMO-204: a side-effect import's specifier survives the held form", () => {
  const SIDE = {
    'web/main.ts': "import './polyfill';\nimport { x } from './util';\nexport const y = x;\n",
    'web/polyfill.ts': 'export const p = 1;\n',
    'web/util.ts': 'export const x = 1;\n',
  };

  it('compactFile keeps source_text on the site-less IMPORT alone, and lookupFile gives it back', async () => {
    const [main] = await extractAll(SIDE);
    if (main === undefined) throw new Error('no main');
    const imports = compactFile(main).lookup.filter((e) => e.label === 'IMPORT');
    expect(imports.map((e) => e.sourceText)).toEqual(['./polyfill', undefined]);
    const restored = lookupFile(compactFile(main)).nodes.filter((n) => n.label === 'IMPORT');
    expect(restored.map((n) => n.properties['source_text'])).toEqual(['./polyfill', undefined]);
  });

  it('runResolvePass over the held file writes the same LOADS as over the extraction', async () => {
    const full = await extractAll(SIDE);
    const first = await pass(full, { createLinks: tsLinks });
    const viaHeld = await pass(
      full.map((f) => compactFile(f)),
      { createLinks: tsLinks },
    );
    expect(loadsOf(first)[0]).toEqual({
      [full[0]?.nodes.find((n) => n.label === 'IMPORT')?.id ?? '']: ['web/polyfill.ts'],
      [full[0]?.nodes.filter((n) => n.label === 'IMPORT')[1]?.id ?? '']: ['web/util.ts'],
    });
    expect(loadsOf(viaHeld)).toEqual(loadsOf(first));
  });

  // Post-implementation (sabotage gaps): only a non-empty specifier is kept; a stored LOADS edge is a
  // resolve edge, so sliceMismatch never counts it as the extractor's.
  it('compactFile keeps no empty source_text', async () => {
    const [main] = await extractAll(SIDE);
    if (main === undefined) throw new Error('no main');
    const emptied: ExtractedFile = {
      ...main,
      nodes: main.nodes.map((n) =>
        n.label === 'IMPORT' ? { ...n, properties: { ...n.properties, source_text: '' } } : n,
      ),
    };
    const imports = compactFile(emptied).lookup.filter((e) => e.label === 'IMPORT');
    expect(imports.map((e) => e.sourceText)).toEqual([undefined, undefined]);
  });

  it('sliceMismatch passes over the LOADS edges the store holds for the file', async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const slice = await memory.readFile(raw.path);
    // `from .util import helper as h` loads pkg/util.py.
    expect(slice.edges.filter((e) => e.type === 'LOADS')).toHaveLength(1);
    expect(sliceMismatch(compactFile(raw), slice)).toBeUndefined();
  });
});

// BMO-229 R1a (decisions 378, 379): DefinitionLookup.typeMembers reads a file's typeMembers channel,
// so the held form keeps it (HeldFile.typeMembers, lookupFile's doc) and rule 5b answers over a held
// file as over its extraction. Expected values from those docs and the R1a Gherkin, by hand.
const TYPED: Readonly<Record<string, string>> = {
  'web/store.ts': 'export interface Store { put(key: string): void }\nexport class Empty {}\n',
  'web/use.ts': "import { Store } from './store';\nexport function f(s: Store) { s.put('k'); }\n",
};
const callAnswersOf = (outcome: ResolvePassOutcome, path: string): string[] =>
  (resolved(outcome).batches.get(wp(path))?.resolutions ?? [])
    // Post-implementation: a call site's id is its CALL's; its receiver and receiver-type sites add
    // `#recv` and `#type` (pass-b), and answer for themselves.
    .filter((a) => a.refId.includes(':CALL:') && !a.refId.includes('#'))
    .map((a) => `${a.status} ${a.target?.fqn ?? a.reason ?? '-'}`);

describe('BMO-229 R1a: typeMembers survive the held form', () => {
  it('compactFile holds typeMembers (the same array) and lookupFile gives it back; none, no key', async () => {
    const [store, use] = await extractAll(TYPED);
    if (store === undefined || use === undefined) throw new Error('not extracted');
    // Anti-vacuity: store.ts lists put; use.ts declares no type, so it has no channel.
    expect(store.typeMembers).toHaveLength(1);
    expect(use.typeMembers).toBeUndefined();
    const held = compactFile(store);
    expect(Object.keys(held).toSorted()).toEqual(
      [...HELD_KEYS, 'exports', 'typeMembers', 'returnTypes'].toSorted(),
    );
    expect(held.typeMembers).toBe(store.typeMembers);
    expect(lookupFile(held).typeMembers).toBe(store.typeMembers);
    expect(Object.keys(compactFile(use)).toSorted()).toEqual(
      [...HELD_KEYS, 'exports', 'returnTypes'].toSorted(),
    );
    expect('typeMembers' in lookupFile(compactFile(use))).toBe(false);
  });

  it('rule 5b answers over the held file as over the extraction', async () => {
    const full = await extractAll(TYPED);
    const viaHeld = full.map((f, i) => (i === 0 ? compactFile(f) : f));
    const want = ['resolved `web/store.ts`/Store#put().'];
    expect(callAnswersOf(await pass(full, { createLinks: tsLinks }), 'web/use.ts')).toEqual(want);
    expect(callAnswersOf(await pass(viaHeld, { createLinks: tsLinks }), 'web/use.ts')).toEqual(
      want,
    );
  });
});

// BMO-229 R1c (decision 411): DefinitionLookup.declaredReturns reads a file's returnTypes channel, so
// the held form keeps it (HeldFile.returnTypes, lookupFile's doc) and rule 5d answers over a held
// file as over its extraction. Expected values from those docs and the 9F Gherkin, by hand.
const RETURNING: Readonly<Record<string, string>> = {
  'web/store.ts':
    'export interface A { put(): void }\nexport function make(): A { return { put() {} }; }\n',
  'web/use.ts': "import { make } from './store';\nexport function f() { make().put(); }\n",
  'web/plain.ts': 'export const x = 1;\n',
};

describe('BMO-229 R1c: returnTypes survive the held form', () => {
  it('compactFile holds returnTypes (the same array) and lookupFile gives it back; none, no key', async () => {
    const [store, , plain] = await extractAll(RETURNING);
    if (store === undefined || plain === undefined) throw new Error('not extracted');
    // Anti-vacuity: store.ts declares make, returning A; plain.ts has no function or method.
    expect(store.returnTypes ?? []).toContainEqual({
      fqn: '`web/store.ts`/make().',
      returnType: 'A',
    });
    expect(plain.returnTypes).toBeUndefined();
    const held = compactFile(store);
    expect(Object.keys(held).toSorted()).toEqual(
      [...HELD_KEYS, 'exports', 'typeMembers', 'returnTypes'].toSorted(),
    );
    expect(held.returnTypes).toBe(store.returnTypes);
    expect(lookupFile(held).returnTypes).toBe(store.returnTypes);
    expect(Object.keys(compactFile(plain)).toSorted()).toEqual(
      [...HELD_KEYS, 'exports'].toSorted(),
    );
    expect('returnTypes' in lookupFile(compactFile(plain))).toBe(false);
  });

  it('rule 5d answers over the held file as over the extraction', async () => {
    const full = await extractAll(RETURNING);
    const viaHeld = full.map((f, i) => (i === 0 ? compactFile(f) : f));
    const want = ['resolved `web/store.ts`/A#put().', 'resolved `web/store.ts`/make().'];
    expect(
      callAnswersOf(await pass(full, { createLinks: tsLinks }), 'web/use.ts').toSorted(),
    ).toEqual(want);
    expect(
      callAnswersOf(await pass(viaHeld, { createLinks: tsLinks }), 'web/use.ts').toSorted(),
    ).toEqual(want);
  });
});

// BMO-229 R1f (controller decision 419): DefinitionLookup.typeBases reads a file's typeBases channel,
// so the held form keeps it (HeldFile.typeBases, lookupFile's doc) and rule 5b's walk to a base
// answers over a held file as over its extraction. Expected values from those docs and tsc's answer
// (the base's declaration), by hand.
const BASED: Readonly<Record<string, string>> = {
  'web/base.ts': 'export class Base { put(key: string): void { void key; } }\n',
  'web/sub.ts':
    "import { Base } from './base';\nexport class Sub extends Base { own(): void {} }\n",
  'web/use.ts': "import { Sub } from './sub';\nexport function f(s: Sub) { s.put('k'); }\n",
};

describe('BMO-229 R1f: typeBases survive the held form', () => {
  it('compactFile holds typeBases (the same array) and lookupFile gives it back; none, no key', async () => {
    const [base, sub] = await extractAll(BASED);
    if (base === undefined || sub === undefined) throw new Error('not extracted');
    // Anti-vacuity: sub.ts's Sub extends Base; base.ts's Base extends nothing.
    expect(sub.typeBases).toStrictEqual([
      { typeFqn: '`web/sub.ts`/Sub#', bases: ['Base'], complete: true },
    ]);
    expect(base.typeBases).toBeUndefined();
    const held = compactFile(sub);
    expect(Object.keys(held).toSorted()).toEqual(
      [...HELD_KEYS, 'exports', 'typeMembers', 'returnTypes', 'typeBases'].toSorted(),
    );
    expect(held.typeBases).toBe(sub.typeBases);
    expect(lookupFile(held).typeBases).toBe(sub.typeBases);
    expect('typeBases' in compactFile(base)).toBe(false);
    expect('typeBases' in lookupFile(compactFile(base))).toBe(false);
  });

  it('rule 5b walks to the base over the held file as over the extraction', async () => {
    const full = await extractAll(BASED);
    const viaHeld = full.map((f, i) => (i === 1 ? compactFile(f) : f));
    const want = ['resolved `web/base.ts`/Base#put().'];
    expect(callAnswersOf(await pass(full, { createLinks: tsLinks }), 'web/use.ts')).toEqual(want);
    expect(callAnswersOf(await pass(viaHeld, { createLinks: tsLinks }), 'web/use.ts')).toEqual(
      want,
    );
  });
});

// BMO-237 (controller decisions 423 and 427): DefinitionLookup.augmented reads a file's augmentation
// channel, so the held form keeps it (HeldFile.augmentation, the same object) and lookupFile gives it
// back; no key when the extraction has none. The channel is spread onto a plain extraction here, so
// the case does not depend on which sources the extractor reads as blocks.
const AUGMENTATION = { names: ['Console', 'log'], carries: true, merges: false } as const;

describe('BMO-237: augmentation survives the held form', () => {
  it('compactFile holds augmentation (the same object) and lookupFile gives it back; none, no key', async () => {
    const [plain] = await extractAll({ 'web/use.ts': 'export function f(): void {}\n' });
    if (plain === undefined) throw new Error('not extracted');
    expect('augmentation' in plain).toBe(false);
    const held = compactFile({ ...plain, augmentation: AUGMENTATION });
    // The held form of the same extraction without the channel, plus exactly the one key.
    expect(Object.keys(held).toSorted()).toEqual(
      [...Object.keys(compactFile(plain)), 'augmentation'].toSorted(),
    );
    expect(held.augmentation).toBe(AUGMENTATION);
    expect(lookupFile(held).augmentation).toBe(AUGMENTATION);
    expect('augmentation' in compactFile(plain)).toBe(false);
    expect('augmentation' in lookupFile(compactFile(plain))).toBe(false);
  });
});

// BMO-244 part 1 (controller decisions 432 and 437): DefinitionLookup.pythonClasses reads a file's
// pythonClasses channel, so the held form keeps it (HeldFile.pythonClasses, the same object) and
// lookupFile gives it back; no key when the extraction has none. The channel is spread onto a plain
// extraction, as BMO-237's is, so the case does not depend on what the extractor lists.
const PY_CLASSES: PythonClasses = {
  classes: [
    {
      name: 'Engine',
      position: { row: 4, column: 6 },
      typeFqn: '`pkg/core.py`/Engine#',
      container: 'module',
      decorators: [],
      bases: [{ parts: ['Base'], subscript: false }],
      members: [{ name: 'size', kind: 'assign', conditional: false }],
      writes: ['started'],
    },
  ],
  renames: [{ imported: 'helper', local: 'h' }],
};

describe('BMO-244 part 1: pythonClasses survive the held form', () => {
  it('compactFile holds pythonClasses (the same object); none, no key', async () => {
    const [plain] = await extractAll({ 'pkg/plain.py': 'x = 1\n' });
    if (plain === undefined) throw new Error('not extracted');
    expect('pythonClasses' in plain).toBe(false);
    const held = compactFile({ ...plain, pythonClasses: PY_CLASSES });
    // The held form of the same extraction without the channel, plus exactly the one key.
    expect(Object.keys(held).toSorted()).toEqual(
      [...Object.keys(compactFile(plain)), 'pythonClasses'].toSorted(),
    );
    expect(held.pythonClasses).toBe(PY_CLASSES);
    expect('pythonClasses' in compactFile(plain)).toBe(false);
  });

  it('lookupFile gives the held channel back (the same object); none, no key', async () => {
    const [plain] = await extractAll({ 'pkg/plain.py': 'x = 1\n' });
    if (plain === undefined) throw new Error('not extracted');
    const held: HeldFile = { ...compactFile(plain), pythonClasses: PY_CLASSES };
    expect(lookupFile(held).pythonClasses).toBe(PY_CLASSES);
    expect('pythonClasses' in lookupFile(compactFile(plain))).toBe(false);
  });
});

// BMO-263 (controller decision 514b): `app.use`'s METHOD has a SYMBOL and binds no name, so a held file
// must say so: a lookup over the held form would else answer a bare `use()` with it, after an
// incremental update alone. Expected values from HeldLookupNode.inline's and lookupFile's docs.
describe('compactFile and lookupFile keep `inline` beside `defines` (BMO-263)', () => {
  const SRC = [
    'export const app = {};',
    'app.use = function () {};', // stored: inline, with a SYMBOL
    'run(() => {});', // a callback: inline, with no SYMBOL
    'run({ go() {} });', // a named one, of no field: inline, with no SYMBOL
    'export function go() {}',
    'use();',
    '',
  ].join('\n');

  it('the stored function is held with `inline`; the callbacks are not held at all', async () => {
    const file = await extractOne('src/a.ts', SRC);
    const held = compactFile(file);
    expect(held.lookup).toStrictEqual(expectedLookup(file));
    expect(
      held.lookup
        .filter((n) => n.label === 'METHOD')
        .map((n) => `${String(n.name)} ${String(n.inline)} ${String(n.defines)}`)
        .toSorted(),
    ).toEqual(['go undefined `src/a.ts`/go().', 'use true `src/a.ts`/app.use().']);
    expect(lookupFile(held)).toMatchObject({
      nodes: expect.arrayContaining([
        expect.objectContaining({
          id: 'file:src/a.ts:METHOD:app.use',
          properties: expect.objectContaining({ name: 'use', inline: true }),
        }),
      ]),
    });
  });

  it('the lookup answers alike over the held form and over the extraction', async () => {
    const file = await extractOne('src/a.ts', SRC);
    for (const one of [file, lookupFile(compactFile(file))]) {
      const sealed = sealExtractedFiles([one]);
      if (sealed.kind !== 'ok') throw new Error('seal failed');
      const look = createDefinitionLookup(sealed.set);
      expect(look.symbolNamed(wp('src/a.ts'), 'use')).toBeUndefined();
      expect(look.symbolNamed(wp('src/a.ts'), 'go')).toBe('`src/a.ts`/go().');
      expect(look.hasSymbol('`src/a.ts`/app.use().')).toBe(true);
      expect(look.typeMembers?.('`src/a.ts`/app.', 'use').map((m) => m.fqn)).toEqual([
        '`src/a.ts`/app.use().',
      ]);
    }
  });
});

// Loop 13 decision 597: DefinitionLookup.holdsFunction pairs a field with the inline METHOD written as
// its value, which has no SYMBOL. A held file keeps that METHOD, and no other without one.
describe('the function a class field holds survives the held form (decision 597)', () => {
  const SRC = [
    'export class Panel {',
    '  onUnload = () => {};',
    '  onLoad = function () {};',
    '  width = 1;',
    '  open() { run(() => {}); }',
    '}',
    '',
  ].join('\n');
  const path = wp('src/panel.ts');
  const FIELDS = ['onUnload', 'onLoad', 'width'].map((f) => `\`src/panel.ts\`/Panel#${f}.`);

  it('compactFile holds it with `inline` and no `defines`; a callback is not held', async () => {
    const file = await extractOne(path, SRC);
    const held = compactFile(file);
    expect(held.lookup).toStrictEqual(expectedLookup(file));
    expect(
      held.lookup
        .filter((n) => n.label === 'METHOD')
        .map((n) => [n.name, n.inline, n.defines])
        .toSorted((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
    ).toEqual([
      ['onLoad', true, undefined],
      ['onUnload', true, undefined],
      ['open', undefined, '`src/panel.ts`/Panel#open().'],
    ]);
  });

  it('holdsFunction answers over the held file as over the extraction', async () => {
    const file = await extractOne(path, SRC);
    for (const one of [file, lookupFile(compactFile(file))]) {
      const sealed = sealExtractedFiles([one]);
      if (sealed.kind !== 'ok') throw new Error('seal failed');
      const look = createDefinitionLookup(sealed.set);
      expect(FIELDS.map((fqn) => look.holdsFunction?.(path, fqn))).toEqual([true, true, false]);
      // It binds no name of the module.
      expect(look.symbolNamed(path, 'onUnload')).toBeUndefined();
    }
  });

  it('sliceMismatch passes over the REFERENCES the store holds for the file', async () => {
    const { memory, raws } = await indexed();
    const raw = raws.get('pkg/core.py');
    if (raw === undefined) throw new Error('pkg/core.py not extracted');
    const slice = await memory.readFile(raw.path);
    const module = slice.nodes.find((n) => n.label === 'MODULE');
    if (module === undefined) throw new Error('no MODULE');
    const used = {
      type: 'REFERENCES',
      fromLabel: 'MODULE',
      fromKey: module.key,
      toLabel: 'SYMBOL',
      toKey: '`pkg/util.py`/helper().',
      properties: { line: 1, column: 0, status: 'resolved' },
    } as const;
    const held = compactFile(raw);
    expect(sliceMismatch(held, { ...slice, edges: [...slice.edges, used] })).toBeUndefined();
    // None is copied back from the store: the pass that rewrites the file gives them all.
    const parts = { carrier: new Map(), carried: [], resolved: [] };
    const op = rebuildReplaceFile(
      held,
      { ...slice, edges: [...slice.edges, used] },
      parts,
      9,
      BUILD,
    );
    expect(op.edges.filter((e) => e.type === 'REFERENCES')).toEqual([]);
  });
});
