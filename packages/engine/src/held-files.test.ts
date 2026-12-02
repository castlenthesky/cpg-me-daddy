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
  type ExtractedFile,
  type Extractor,
} from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  createDefinitionLookup,
  NullResolver,
  PythonPathResolver,
  type PythonPathOptions,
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
      language: 'python',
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
const CARRIER = ['resolution_status', 'resolution_reason', 'target_module'];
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
  return file.nodes
    .filter(
      (n) =>
        n.label === 'MODULE' ||
        defines.has(n.id) ||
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
        ...(all && 'all_names' in n.properties ? { allNames: n.properties['all_names'] } : {}),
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
      const held = compactFile(file);
      if (JSON.stringify(Object.keys(held).toSorted()) !== JSON.stringify(HELD_KEYS)) {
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
});

describe('lookupFile: the resolve pass reads a held file as it read the extraction', () => {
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
    for (const f of full.slice(1)) {
      const r = first.files.get(f.path);
      if (r === undefined) throw new Error(`no entry for ${f.path}`);
      const got = viaHeld.compact.get(f.path);
      expect(got && { ...got, carrier: sorted(got.carrier) }).toEqual({
        ...partsOf(r, f),
        carrier: sorted(partsOf(r, f).carrier),
      });
    }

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
    for (const path of wantSave.dependents) {
      const r = wantSave.files.get(path);
      const raw = others.find((f) => f.path === path);
      const got = gotSave.compact.get(path);
      if (r === undefined || raw === undefined || got === undefined)
        throw new Error(`no entry for ${path}`);
      expect({ ...got, carrier: sorted(got.carrier) }).toEqual({
        ...partsOf(r, raw),
        carrier: sorted(partsOf(r, raw).carrier),
      });
    }
  });
});

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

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
    { memoryStore: recording, extractor },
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
      const same = attachSourceFile(rebuildReplaceFile(held, slice, partsOf(r, raw), op.seq)).op;
      if (JSON.stringify(same) !== JSON.stringify(op)) problems.push({ path, as: 'written' });
      const none = rebuildReplaceFile(
        held,
        slice,
        { carrier: new Map(), carried: [], resolved: [] },
        op.seq,
      );
      if (JSON.stringify(none) !== JSON.stringify(toWriteOp(raw, [], op.seq)))
        problems.push({ path, as: 'unresolved' });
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
    expect(() => rebuildReplaceFile(held, shortRow, none, 9)).toThrow(
      said(rows - 1, extractorEdges),
    );
    const extra = slice.edges.find((e) => e.type === 'HAS_PARAM' || e.type === 'IN_SCOPE');
    if (extra === undefined) throw new Error('no extractor edge to repeat');
    expect(() =>
      rebuildReplaceFile(held, { ...slice, edges: [...slice.edges, extra] }, none, 9),
    ).toThrow(said(rows, extractorEdges + 1));
  });
});
