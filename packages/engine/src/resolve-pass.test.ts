// The engine's resolve pass (U6c.2a, BMO-50). Expected values come from the stub's doc comment, from
// python-path.ts's rules applied by hand to the source text (decisions 129, 132: a METHOD's call bound
// through a $root import is rule 3, confidence 0.8; a same-file definition rule 2, 0.9; a builtin rule
// 4, external/builtin, 1), from controller decisions 121 (restarts), 123 (one CALLS edge per pair),
// 131 (auto source roots) and 139 (the resolver's CALLS replaces the I11 edge of that CALL), from the
// stub's step 4 for the held files a save re-resolves (U6c.2b; U7.1.1's cascade over the recorded
// reads, controller decisions 237 and 239), and from the extractor's own output
// for the input files (the pass's input, never its result). The resolution carrier (U6d.1b, decisions
// 148, 155) is read from apply.ts's and python-path.ts's docs applied by hand to the source text.
// Nothing is captured from running the pass.

import { createHash } from 'node:crypto';
import type { EdgeElement, ExtractedFile } from '@cpg/extract';
import { createExtractor } from '@cpg/extract';
import { formatRange, isWorkspacePath, validateRowDelta, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  NullResolver,
  PythonPathResolver,
  TsPathResolver,
  unresolved,
  type PythonPathOptions,
  type DefinitionLookup,
  type RefSite,
  type Resolution,
  type ResolveBatch,
  type Resolver,
  type TsProjectConfig,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { queryKey, ReadIndex, type LookupQuery } from './cascade';
import { createCodeTier } from './code-tier';
import { compactFile } from './held-files';
import {
  autoSourceRoots,
  runResolvePass,
  type ResolvePassOutcome,
  type ResolverOptions,
} from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

/**
 * The extractor's output for each file, in the order given (the pass's input): TypeScript for a
 * path ending `.ts` (sprint 88b), else Python.
 */
async function extract(files: Readonly<Record<string, string>>): Promise<ExtractedFile[]> {
  const out: ExtractedFile[] = [];
  for (const [path, text] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(text);
    const at = path.lastIndexOf('/');
    // oxlint-disable-next-line no-await-in-loop -- one tree at a time, as the engine does
    const result = await tier.run(
      {
        path: wp(path),
        parent: wp(at === -1 ? '.' : path.slice(0, at)),
        language: path.endsWith('.ts') ? 'typescript' : 'python',
        sizeBytes: bytes.byteLength,
        revision_id: createHash('sha256').update(bytes).digest('hex'),
      },
      bytes,
    );
    if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
    out.push(result.file);
  }
  return out;
}

const realLinks = (o: PythonPathOptions): readonly Resolver[] => [
  new PythonPathResolver(o),
  new NullResolver(),
];
const pass = (files: readonly ExtractedFile[], o: Partial<Parameters<typeof runResolvePass>[1]>) =>
  runResolvePass(files, { rootPath: '/ws', sourceRoots: 'auto', createLinks: realLinks, ...o });

function resolved(outcome: ResolvePassOutcome) {
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return outcome;
}
const fileOf = (outcome: ResolvePassOutcome, path: string) => {
  const entry = resolved(outcome).files.get(wp(path));
  if (entry === undefined) throw new Error(`no entry for ${path}`);
  return entry;
};
const lineOf = (e: EdgeElement): string =>
  `${e.type} ${e.from.key} -> ${e.to.key} ${JSON.stringify(e.properties)}`;
const lines = (edges: readonly EdgeElement[]): string[] => edges.map(lineOf).toSorted();
const byPath = (files: readonly ExtractedFile[], path: string): ExtractedFile => {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`no input ${path}`);
  return file;
};

const symbolOf = (f: ExtractedFile, fqn: string) => {
  const found = f.symbols.find((sym) => sym.fqn === fqn);
  if (found === undefined) throw new Error(`no ${fqn} in ${f.path}`);
  return found;
};

const RUNG_06 = {
  'main.py': 'from util import helper\n\n\ndef main():\n    helper()\n',
  'util.py': 'def helper():\n    pass\n',
};
const HELPER = '`util.py`/helper().';
/** BMO-204: util.py's module SYMBOL, the target of main.py's LOADS. */
const UTIL_MODULE = '`util.py`/';
// Decisions 123 and 139: a same-file call (I11 resolved) and a builtin call (I11 external).
const G_PY = 'def g():\n    pass\n\n\ng()\nlen([])\n';
const G_FQN = '`g.py`/g().';
const NOWHERE = '`nowhere.py`/g().';
const LEN_FQN = 'site:python-stdlib`len().';

describe('autoSourceRoots (controller decision 131)', () => {
  // One row per case: the paths (space-separated), then the roots (space-separated, - for none).
  const ROWS = `
    a/src/x.py                         | a/src
    src/p/__init__.py                  | src
    src/ns/deep/m.py                   | src
    a/src/x.pyi                        | a/src
    a/src/b/src/c.py                   | a/src a/src/b/src
    srcx/a.py my_src/b.py a/src.py     | -
    a/src x/src/README.md a/src/x.ts   | -
    src/a.pyc                          | -
    z/src/a.py b/src/c.py b/src/d.py   | b/src z/src
    b/src/a.py B/src/a.py              | B/src b/src
  `;
  const table = ROWS.trim()
    .split('\n')
    .map((row) => row.split('|').map((side) => side.trim().split(/\s+/)));
  it.each(table)('%j -> %j', (paths, want) => {
    const roots = want[0] === '-' ? [] : want;
    expect(autoSourceRoots(paths.map(wp))).toEqual(roots);
  });
});

describe('runResolvePass: edges by file (rung 06, decisions 123 and the carried SYMBOL)', () => {
  it("main.py's ref sites give its IMPORTS and CALLS; util.py gets none", async () => {
    const files = await extract(RUNG_06);
    const outcome = await pass(files, {});
    expect([...resolved(outcome).files.keys()]).toEqual(['main.py', 'util.py']);
    // In applyResolutions' order: the set's refSites order, (path, site id), so the CALL site
    // (`...:CALL:main:0`) comes before the IMPORT site (`...:IMPORT:$root:0#0`). Review r2-5.
    expect(fileOf(outcome, 'main.py').resolved).toEqual([
      {
        type: 'CALLS',
        from: { by: 'id', label: 'CALL', key: 'file:main.py:CALL:main:0' },
        to: { by: 'fqn', label: 'SYMBOL', key: HELPER },
        properties: { status: 'resolved', confidence: 0.8, resolvedBy: 'python-path' },
      },
      {
        type: 'IMPORTS',
        from: { by: 'id', label: 'IMPORT', key: 'file:main.py:IMPORT:$root:0' },
        to: { by: 'fqn', label: 'SYMBOL', key: HELPER },
        properties: { status: 'resolved' },
      },
      // BMO-204: after every site's edge, the statement's LOADS to util.py's module SYMBOL.
      {
        type: 'LOADS',
        from: { by: 'id', label: 'IMPORT', key: 'file:main.py:IMPORT:$root:0' },
        to: { by: 'fqn', label: 'SYMBOL', key: UTIL_MODULE },
        properties: {},
      },
    ]);
    expect(fileOf(outcome, 'util.py').resolved).toEqual([]);
  });

  it("the caller's file carries one copy of the definer's SYMBOL; the definer's file is unchanged", async () => {
    const files = await extract(RUNG_06);
    const main = byPath(files, 'main.py');
    const util = byPath(files, 'util.py');
    const helperSymbol = util.symbols.find((s) => s.fqn === HELPER);
    if (helperSymbol === undefined) throw new Error('the extractor gave util.py no helper SYMBOL');
    const moduleSymbol = symbolOf(util, UTIL_MODULE);
    expect(main.symbols.map((s) => s.fqn)).not.toContain(UTIL_MODULE);
    // Not vacuous: main.py does not mint it itself.
    expect(main.symbols.map((s) => s.fqn)).not.toContain(HELPER);

    const outcome = await pass(files, {});
    // Two edges target it; it is carried once, after main.py's own symbols. Sprint 89c (decision
    // 273): main.py's one IMPORT, whose one name wrote the IMPORTS edge to helper, carries that
    // SYMBOL in target_symbol; every other node is the extracted one. BMO-204: the LOADS edge, last
    // in `resolved`, carries util.py's module SYMBOL after helper, and adds no carrier property.
    expect(fileOf(outcome, 'main.py').file).toEqual({
      ...main,
      nodes: main.nodes.map((n) =>
        n.label === 'IMPORT'
          ? { ...n, properties: { ...n.properties, target_symbol: [HELPER] } }
          : n,
      ),
      symbols: [...main.symbols, helperSymbol, moduleSymbol],
    });
    expect(main.nodes.filter((n) => n.label === 'IMPORT')).toHaveLength(1);
    expect(fileOf(outcome, 'util.py').file).toEqual(util);
  });

  // Review r2-5: two targets in two files are carried in `resolved` order (not fqn order), and a fqn
  // two files hold is copied from the first file in set order (util.py before zz.py).
  it("carried SYMBOLs follow `resolved`'s order; a fqn two files hold comes from the first", async () => {
    const [aux, main, util, zz] = await extract({
      'aux.py': 'def thing():\n    pass\n',
      'main.py': 'from util import helper\nfrom aux import thing\n',
      'util.py': RUNG_06['util.py'],
      'zz.py': 'x = 1\n',
    });
    if (aux === undefined || main === undefined || util === undefined || zz === undefined) {
      throw new Error('missing input');
    }
    const forged = { ...symbolOf(util, HELPER), properties: { kind: 'forged' } };
    const zzForged = { ...zz, symbols: [...zz.symbols, forged] };
    const outcome = await pass([aux, main, util, zzForged], {});
    // BMO-204: the two LOADS edges follow both IMPORTS edges in `resolved`, in IMPORT order.
    expect(fileOf(outcome, 'main.py').file.symbols).toEqual([
      ...main.symbols,
      symbolOf(util, HELPER),
      symbolOf(aux, '`aux.py`/thing().'),
      symbolOf(util, UTIL_MODULE),
      symbolOf(aux, '`aux.py`/'),
    ]);
  });

  it('the set order decides, not the order the files arrive in', async () => {
    const files = (await extract(RUNG_06)).toReversed();
    const outcome = await pass(files, {});
    expect([...resolved(outcome).files.keys()]).toEqual(['main.py', 'util.py']);
    expect([...resolved(outcome).batches.keys()]).toEqual(['main.py', 'util.py']);
  });

  it("decision 123: the resolver's CALLS replaces the extractor's for the same pair", async () => {
    const files = await extract({ 'g.py': G_PY });
    const g = byPath(files, 'g.py');
    // The input has the extractor's two I11 edges (status only).
    expect(lines(g.edges.filter((e) => e.type === 'CALLS'))).toEqual([
      'CALLS file:g.py:CALL:$root:0 -> `g.py`/g(). {"status":"resolved"}',
      'CALLS file:g.py:CALL:$root:1 -> site:python-stdlib`len(). {"status":"external"}',
    ]);
    const entry = fileOf(await pass(files, {}), 'g.py');
    expect(entry.file.edges).toEqual(g.edges.filter((e) => e.type !== 'CALLS'));
    expect(lines(entry.resolved)).toEqual([
      'CALLS file:g.py:CALL:$root:0 -> `g.py`/g(). {"status":"resolved","confidence":0.9,"resolvedBy":"python-path"}',
      'CALLS file:g.py:CALL:$root:1 -> site:python-stdlib`len(). {"status":"external","reason":"builtin","confidence":1,"resolvedBy":"python-path"}',
    ]);
    // Both targets are g.py's own symbols: nothing is carried.
    expect(entry.file.symbols).toEqual(g.symbols);
  });

  it("decision 139: the resolver's CALLS replaces the extractor's whatever the target", async () => {
    // `len` is bound by the import, so python-path answers m.py's len (rule 3). Decision 347e: CPython
    // never reaches the builtin here, so the extractor writes no builtin CALLS for it (it guessed
    // `site:python-stdlib`len().` before); the resolver's answer is the one edge.
    const files = await extract({
      'm.py': 'def len(x):\n    pass\n',
      'x.py': 'from m import len\nlen([])\n',
    });
    const x = byPath(files, 'x.py');
    expect(lines(x.edges.filter((e) => e.type === 'CALLS'))).toEqual([]);
    const entry = fileOf(await pass(files, {}), 'x.py');
    expect(entry.file.edges).toEqual(x.edges.filter((e) => e.type !== 'CALLS'));
    expect(lines(entry.resolved)).toEqual([
      'CALLS file:x.py:CALL:$root:0 -> `m.py`/len(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:x.py:IMPORT:$root:0 -> `m.py`/len(). {"status":"resolved"}',
      'LOADS file:x.py:IMPORT:$root:0 -> `m.py`/ {}',
    ]);
  });

  it('decision 139: a CALL the resolver leaves unresolved keeps its I11 edge', async () => {
    const files = await extract({ 'g.py': G_PY });
    const g = byPath(files, 'g.py');
    const entry = fileOf(await pass(files, { createLinks: () => [fake()] }), 'g.py');
    expect(entry.resolved).toEqual([]);
    expect(entry.file.edges).toEqual(g.edges);
  });

  it('decision 139: a resolved answer that gives no edge (droppedNoSymbol) keeps the I11 edge', async () => {
    const files = await extract({ 'g.py': G_PY });
    const g = byPath(files, 'g.py');
    const outcome = resolved(
      await pass(files, {
        createLinks: () => [fake({ answer: answerCalls('resolved', NOWHERE) })],
      }),
    );
    expect(outcome.summary.report.droppedNoSymbol).toBe(2);
    const entry = fileOf(outcome, 'g.py');
    expect(entry.resolved).toEqual([]);
    expect(entry.file.edges).toEqual(g.edges);
  });

  // Review A4/A5: an external answer naming another target; the other CALL of the file, unanswered,
  // keeps its own I11 edge.
  it("decision 139: an external answer replaces its CALL's I11 edge, and only that CALL's", async () => {
    const files = await extract({ 'g.py': G_PY });
    const g = byPath(files, 'g.py');
    const entry = fileOf(
      await pass(files, {
        createLinks: () => [
          fake({ answer: answerBy({ 'file:g.py:CALL:$root:0': ['external', LEN_FQN] }) }),
        ],
      }),
      'g.py',
    );
    expect(lines(entry.resolved)).toEqual([
      'CALLS file:g.py:CALL:$root:0 -> site:python-stdlib`len(). {"status":"external","confidence":0.5,"resolvedBy":"fake"}',
    ]);
    expect(entry.file.edges).toEqual(
      g.edges.filter((e) => e.type !== 'CALLS' || e.from.key !== 'file:g.py:CALL:$root:0'),
    );
    expect(lines(entry.file.edges.filter((e) => e.type === 'CALLS'))).toEqual([
      'CALLS file:g.py:CALL:$root:1 -> site:python-stdlib`len(). {"status":"external"}',
    ]);
  });

  it('decision 139 names resolved and external only: an ambiguous CALLS replaces the I11 edge of its own pair (123), and no other', async () => {
    const files = await extract({ 'g.py': G_PY });
    const g = byPath(files, 'g.py');
    const entry = fileOf(
      await pass(files, { createLinks: () => [fake({ answer: answerCalls('ambiguous', G_FQN) })] }),
      'g.py',
    );
    expect(lines(entry.resolved)).toEqual([
      'CALLS file:g.py:CALL:$root:0 -> `g.py`/g(). {"status":"ambiguous","confidence":0.5,"resolvedBy":"fake"}',
      'CALLS file:g.py:CALL:$root:1 -> `g.py`/g(). {"status":"ambiguous","confidence":0.5,"resolvedBy":"fake"}',
    ]);
    // CALL:$root:0's I11 edge names g() too, so it goes; CALL:$root:1's names len(), and stays.
    expect(entry.file.edges).toEqual(
      g.edges.filter((e) => e.type !== 'CALLS' || e.from.key !== 'file:g.py:CALL:$root:0'),
    );
    expect(lines(entry.file.edges.filter((e) => e.type === 'CALLS'))).toEqual([
      'CALLS file:g.py:CALL:$root:1 -> site:python-stdlib`len(). {"status":"external"}',
    ]);
  });
});

describe('runResolvePass: source roots (controller decision 131)', () => {
  const SRC_LAYOUT = {
    'app/src/pkg/__init__.py': 'def f():\n    pass\n',
    'main.py': 'from pkg import f\nfrom ns.mod import g\n',
    'svc/src/ns/mod.py': 'def g():\n    pass\n',
  };

  async function withRoots(sourceRoots: 'auto' | readonly string[]) {
    const seen: (readonly WorkspacePath[] | undefined)[] = [];
    const outcome = await pass(await extract(SRC_LAYOUT), {
      sourceRoots,
      createLinks: (o) => {
        seen.push(o.sourceRoots);
        return realLinks(o);
      },
    });
    const targets = fileOf(outcome, 'main.py')
      .resolved.map((e) => e.to.key)
      .toSorted();
    return { seen, targets };
  }

  it("'auto' hands python-path every src that holds a package or module, and both imports resolve", async () => {
    expect(await withRoots('auto')).toEqual({
      seen: [['app/src', 'svc/src']],
      // BMO-204: each import's LOADS target too (ns is a namespace package: no __init__).
      targets: [
        '`app/src/pkg/__init__.py`/',
        '`app/src/pkg/__init__.py`/f().',
        '`svc/src/ns/mod.py`/',
        '`svc/src/ns/mod.py`/g().',
      ],
    });
  });

  it('a list is used as given: [] finds neither, one root finds its own', async () => {
    expect(await withRoots([])).toEqual({ seen: [[]], targets: [] });
    expect(await withRoots(['svc/src'])).toEqual({
      seen: [['svc/src']],
      targets: ['`svc/src/ns/mod.py`/', '`svc/src/ns/mod.py`/g().'],
    });
    // Review r2-8: the list's own order, not a sorted one.
    expect((await withRoots(['svc/src', 'app/src'])).seen).toEqual([['svc/src', 'app/src']]);
  });
});

// ── links that record what the pass does with them ──

const CAPS = {
  extensions: ['.py'],
  kinds: ['call', 'import', 'base'],
  host: 'headless',
  maxConcurrentFiles: 1,
} as const;

interface FakeOptions {
  readonly log?: string[];
  readonly restarts?: number;
  readonly state?: 'ready' | 'degraded';
  readonly degradedFor?: string;
  /** The diagnostics' `backend` for every batch, apart from `degraded` (sabotage #21). */
  readonly batchBackend?: 'ready' | 'degraded';
  readonly fail?: 'open' | 'resolve' | 'status' | 'close';
  /** Each site's answer; absent: unresolved/no-definition. */
  readonly answer?: (ref: RefSite) => Resolution;
  /** Sprint 91a: the diagnostics' `timedOutSites` by file; absent: 0. */
  readonly timedOutFor?: Readonly<Record<string, number>>;
}

/** Answers every site unresolved/no-definition, logging each call. */
function fake(o: FakeOptions = {}): Resolver {
  const log = o.log ?? [];
  const boom = (at: string): void => {
    if (o.fail === at) throw new Error(`${at} broke`);
  };
  return {
    id: 'fake',
    precision: 'syntactic',
    capabilities: CAPS,
    async open(ws) {
      log.push(`open ${ws.rootPath}`);
      boom('open');
    },
    async fileChanged() {
      log.push('fileChanged');
    },
    async resolve(filePath, refs: readonly RefSite[]): Promise<ResolveBatch> {
      log.push(`resolve ${filePath}`);
      boom('resolve');
      // Review r2-4: real time passes inside each resolve, so overlapping calls would interleave.
      await new Promise((done) => setTimeout(done, 2));
      log.push(`answered ${filePath}`);
      const degraded = filePath === o.degradedFor;
      return {
        resolutions: refs.map((r) => o.answer?.(r) ?? unresolved(r, 'fake', 'no-definition')),
        diagnostics: {
          resolverId: 'fake',
          filePath,
          siteCount: refs.length,
          backend: o.batchBackend ?? (degraded ? 'degraded' : 'ready'),
          degraded,
          elapsedMs: 0,
          timedOutSites: o.timedOutFor?.[filePath] ?? 0,
        },
      };
    },
    status() {
      log.push('status');
      boom('status');
      return { resolverId: 'fake', state: o.state ?? 'ready', restarts: o.restarts ?? 0 };
    },
    async close() {
      log.push('close');
      boom('close');
    },
  };
}

/** The sites named by node id answered `[status, fqn]` (confidence 0.5); the rest unresolved. */
const answerBy =
  (table: Readonly<Record<string, readonly ['resolved' | 'external', string]>>) =>
  (ref: RefSite): Resolution => {
    const row = table[ref.nodeId];
    return row === undefined
      ? unresolved(ref, 'fake', 'no-definition')
      : {
          refId: ref.id,
          status: row[0],
          target: { fqn: row[1] },
          resolvedBy: 'fake',
          confidence: 0.5,
        };
  };

/** Call sites answered `status` with `fqn` (confidence 0.5); every other site unresolved. */
const answerCalls =
  (status: 'resolved' | 'ambiguous', fqn: string) =>
  (ref: RefSite): Resolution =>
    ref.kind === 'call'
      ? { refId: ref.id, status, target: { fqn }, resolvedBy: 'fake', confidence: 0.5 }
      : unresolved(ref, 'fake', 'no-definition');

/** Every site answered with three candidates, the target the second of them (BMO-266). */
const answerThree = (ref: RefSite): Resolution => ({
  refId: ref.id,
  status: 'ambiguous',
  target: { fqn: '`y.py`/g().' },
  candidates: [{ fqn: '`x.py`/f().' }, { fqn: '`y.py`/g().' }, { fqn: '`z.py`/h().' }],
  resolvedBy: 'fake',
  confidence: 0.5,
});

const TWO = {
  'a.py': 'def f():\n    pass\n\n\nf()\n',
  'b.py': 'from a import f\nf()\n',
};

describe('runResolvePass: the chain, opened once, closed once (C-RESOLVE lifecycle)', () => {
  it('open with the root, then one resolve per file in set order, one at a time, then status, then close', async () => {
    const log: string[] = [];
    const files = (await extract(TWO)).toReversed();
    resolved(await pass(files, { rootPath: '/r/root', createLinks: () => [fake({ log })] }));
    expect(log.filter((l) => l !== 'status')).toEqual([
      'open /r/root',
      'resolve a.py',
      'answered a.py',
      'resolve b.py',
      'answered b.py',
      'close',
    ]);
    expect(log.indexOf('status')).toBeGreaterThan(log.indexOf('answered b.py'));
    expect(log.indexOf('status')).toBeLessThan(log.indexOf('close'));
  });

  // Reworked in U7.1.1's RED: with the watch's cascade, a held file no changed answer reaches keeps
  // its held batch and no link is asked about it; without one, every held file is resolved whole.
  it('only the files named in `resolve` and the cascade are resolved; the rest reuse their held batch', async () => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    if (heldB === undefined) throw new Error('no batch for b.py');
    const bImport = byPath(files, 'b.py').refSites.find((site) => site.kind === 'import');
    if (bImport === undefined) throw new Error('no import site in b.py');
    // A held batch whose call answer python-path never would give (its import answer is the real
    // one, so the probe agrees): it must be the one applied.
    const odd: ResolveBatch = {
      ...heldB,
      resolutions: heldB.resolutions.map((r) =>
        r.refId === bImport.id ? r : { ...r, status: 'dynamic', confidence: 0 },
      ),
    };
    const heldA = first.batches.get(wp('a.py'));
    if (heldA === undefined) throw new Error('no batch for a.py');
    const oddA: ResolveBatch = {
      ...heldA,
      resolutions: heldA.resolutions.map((r) => ({ ...r, status: 'dynamic', confidence: 0 })),
    };
    const held = new Map([
      [wp('a.py'), oddA],
      [wp('b.py'), odd],
    ]);
    const log: string[] = [];
    // Review r2-1: a.py is both held and named: `resolve` wins, so its held batch is not reused.
    const again = resolved(
      await pass(files, {
        held,
        resolve: new Set([wp('a.py')]),
        createLinks: (o) => [fake({ log }), ...realLinks(o)],
        // No held reads: nothing reaches b.py.
        cascade: {
          index: new ReadIndex(),
          before: new Map([[wp('a.py'), compactFile(byPath(files, 'a.py'))]]),
        },
      }),
    );
    // a.py resolved; b.py not asked.
    expect(log.filter((l) => l.startsWith('resolve'))).toEqual(['resolve a.py']);
    expect(again.batches.get(wp('b.py'))).toBe(odd);
    expect(again.batches.get(wp('a.py'))).not.toBe(oddA);
    expect(again.cascade).toEqual([]);
    expect(again.dependents).toEqual([]);
    // b.py's call is dynamic now (its import is still resolved); a.py's call is resolved afresh.
    expect(again.summary.report.statusCount).toMatchObject({
      import: { resolved: 1 },
      call: { resolved: 1, dynamic: 1 },
    });

    // Without `cascade` (a configuration change): b.py is resolved whole, and its odd batch goes.
    const wholeLog: string[] = [];
    const whole = resolved(
      await pass(files, {
        held,
        resolve: new Set([wp('a.py')]),
        createLinks: (o) => [fake({ log: wholeLog }), ...realLinks(o)],
      }),
    );
    expect(wholeLog.filter((l) => l.startsWith('resolve'))).toEqual([
      'resolve a.py',
      'resolve b.py',
    ]);
    expect(whole.cascade).toEqual(['b.py']);
    expect(whole.dependents).toEqual(['b.py']);
    expect(whole.batches.get(wp('b.py'))).not.toBe(odd);
  });

  // Review r2-12: a held batch for a file no longer in the set (deleted) is dropped, not applied.
  it('a held batch for a file the set does not hold is neither kept nor applied', async () => {
    const gone: ResolveBatch = {
      resolutions: [],
      diagnostics: {
        resolverId: 'fake',
        filePath: wp('gone.py'),
        siteCount: 0,
        backend: 'degraded',
        degraded: true,
        elapsedMs: 0,
        timedOutSites: 0,
      },
    };
    const outcome = resolved(
      await pass(await extract(TWO), { held: new Map([[wp('gone.py'), gone]]) }),
    );
    expect([...outcome.batches.keys()]).toEqual(['a.py', 'b.py']);
    expect(outcome.summary.report.degradedBatches).toBe(0);
    expect(outcome.summary.degradedFiles).toEqual([]);
  });

  it('a file `held` has no batch for is resolved, whatever `resolve` names', async () => {
    const log: string[] = [];
    resolved(
      await pass(await extract(TWO), {
        held: new Map(),
        resolve: new Set(),
        createLinks: () => [fake({ log })],
      }),
    );
    expect(log.filter((l) => l.startsWith('resolve'))).toEqual(['resolve a.py', 'resolve b.py']);
  });
});

// ── U6c.2b, U7.1.1: a save re-resolves the held files whose recorded reads it changes ──

/**
 * chain(link > null), the link (python-path unless `make` builds another: ts-path in sprint 88b)
 * logging each resolve as `<path> <its sites' kinds>`.
 */
const recordingLinks =
  (log: string[], make: (o: ResolverOptions) => Resolver = (o) => new PythonPathResolver(o)) =>
  (o: ResolverOptions): readonly Resolver[] => {
    const link = make(o);
    const recording: Resolver = {
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: (ws) => link.open(ws),
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: (path, refs, ctx) => {
        log.push(`${path} ${refs.map((r) => r.kind).join(',')}`);
        return link.resolve(path, refs, ctx);
      },
      // BMO-204: the link's loads, when it has one, so the second pass answers as the first did.
      ...(link.loads === undefined ? {} : { loads: link.loads.bind(link) }),
      status: () => link.status(),
      close: () => link.close(),
    };
    return [recording, new NullResolver()];
  };

/** ts-path, for `resave` (sprint 88b). */
const tsPath = (o: ResolverOptions): Resolver => new TsPathResolver(o);

/**
 * `held` from a first pass over `before`, then a pass over `after` resolving `saved`, its cascade the
 * first pass's reads with `before` the first pass's file at each saved path (U7.1.1).
 */
async function resave(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  saved: readonly string[],
  make?: (o: ResolverOptions) => Resolver,
  // Decision 264 (sprint 89b): options added to the second pass, given its link log.
  extra: (log: readonly string[]) => Partial<Parameters<typeof runResolvePass>[1]> = () => ({}),
  // BMO-258: options added to the first pass.
  firstExtra: Partial<Parameters<typeof runResolvePass>[1]> = {},
) {
  const old = await extract(before);
  const links =
    make === undefined
      ? {}
      : { createLinks: (o: ResolverOptions) => [make(o), new NullResolver()] };
  const first = resolved(await pass(old, { ...links, ...firstExtra }));
  if (first.reads === undefined) throw new Error('the first pass recorded no reads');
  // A file whose text did not change is the very extraction the first pass saw.
  const now = await extract(after);
  const files = now.map((f) => (before[f.path] === after[f.path] ? byPath(old, f.path) : f));
  const heldBefore = new Map(
    saved.map((path) => {
      const was = old.find((f) => f.path === path);
      return [wp(path), was === undefined ? undefined : compactFile(was)] as const;
    }),
  );
  const log: string[] = [];
  const outcome = resolved(
    await pass(files, {
      held: first.batches,
      resolve: new Set(saved.map(wp)),
      createLinks: recordingLinks(log, make),
      cascade: { index: new ReadIndex(first.reads), before: heldBefore },
      ...extra(log),
    }),
  );
  return { first, outcome, log };
}

const TWO_IMPORTS = {
  'a.py': 'def f():\n    pass\n\n\ndef g():\n    pass\n',
  'b.py': 'from a import f\nfrom a import g\nf()\n',
};
const DEFINITION = { filePath: wp('a.py'), position: { row: 0, column: 4 } } as const;
/** Import sites answered resolved to a.py's f with DEFINITION; the rest unresolved. */
const importsWithDefinition = (ref: RefSite): Resolution =>
  ref.kind === 'import'
    ? {
        refId: ref.id,
        status: 'resolved',
        target: { fqn: '`a.py`/f().', filePath: wp('a.py') },
        definition: { filePath: DEFINITION.filePath, position: { ...DEFINITION.position } },
        resolvedBy: 'fake',
        confidence: 0.5,
      }
    : unresolved(ref, 'fake', 'no-definition');
const definitionLinks = (): readonly Resolver[] => [fake({ answer: importsWithDefinition })];

const A_IMPORTS_B = { 'a.py': 'from b import f\nf()\n', 'b.py': 'def f():\n    pass\n\n\nf()\n' };

// Reworked in U7.1.1's RED (controller decisions 237, 239): the probe of every held file's import
// sites is gone; a held file is resolved whole exactly when an answer it recorded changed.
describe('runResolvePass: the held files a save re-resolves (U6c.2b, U7.1.1, step 4)', () => {
  it('a body-only edit re-resolves no other file: the held files keep their batches, unasked', async () => {
    const body = { ...TWO, 'a.py': 'def f():\n    return 1\n\n\nf()\n' };
    const { first, outcome, log } = await resave(TWO, body, ['a.py']);
    expect(log).toEqual(['a.py call']);
    expect(outcome.batches.get(wp('b.py'))).toBe(first.batches.get(wp('b.py')));
    expect(outcome.cascade).toEqual([]);
    expect(outcome.dependents).toEqual([]);
    // Only the file resolved whole has reads; b.py's held reads stand.
    expect([...(outcome.reads?.keys() ?? ['none'])]).toEqual(['a.py']);
  });

  it('a held file that read nothing of the saved file keeps its held batch, unasked', async () => {
    const { first, outcome, log } = await resave(TWO, TWO, ['b.py']);
    expect(log).toEqual(['b.py import,call']);
    expect(outcome.batches.get(wp('a.py'))).toBe(first.batches.get(wp('a.py')));
    expect(outcome.cascade).toEqual([]);
    expect(outcome.dependents).toEqual([]);
  });

  it('a held file whose recorded answer changed is resolved whole: a cascade file and a dependent', async () => {
    const renamed = { ...A_IMPORTS_B, 'b.py': 'def g():\n    pass\n\n\ng()\n' };
    const { first, outcome, log } = await resave(A_IMPORTS_B, renamed, ['b.py']);
    expect(log).toEqual(['a.py import,call', 'b.py call']);
    expect(outcome.cascade).toEqual(['a.py']);
    expect(outcome.dependents).toEqual(['a.py']);
    expect(outcome.batches.get(wp('a.py'))).not.toBe(first.batches.get(wp('a.py')));
    // Before: a.py's import and call both resolved into b.py.
    expect(lines(fileOf(first, 'a.py').resolved)).toEqual([
      'CALLS file:a.py:CALL:$root:0 -> `b.py`/f(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:a.py:IMPORT:$root:0 -> `b.py`/f(). {"status":"resolved"}',
      'LOADS file:a.py:IMPORT:$root:0 -> `b.py`/ {}',
    ]);
    // Now f is not exported, so the import unbinds f and the call finds nothing (rule 3, then 5).
    // BMO-204: the statement still loads b.py.
    expect(lines(fileOf(outcome, 'a.py').resolved)).toEqual([
      'LOADS file:a.py:IMPORT:$root:0 -> `b.py`/ {}',
    ]);
    expect(outcome.summary.report.statusCount).toMatchObject({
      import: { unresolved: 1 },
      call: { unresolved: 1, resolved: 1 },
    });
    expect(outcome.summary.report.reasonCount).toMatchObject({
      'name-not-exported': 1,
      'no-definition': 1,
    });
  });

  it("through a re-export: the importer's importer is a dependent too; an unrelated import is not asked", async () => {
    const before = {
      'a.py': 'from p import f\nf()\n',
      'p.py': 'from q import f\n',
      'q.py': 'def f():\n    pass\n\n\nf()\n',
      'z.py': 'import os\n',
    };
    const after = { ...before, 'q.py': 'def g():\n    pass\n\n\ng()\n' };
    const { outcome, log } = await resave(before, after, ['q.py']);
    expect(outcome.cascade).toEqual(['a.py', 'p.py']);
    expect(outcome.dependents).toEqual(['a.py', 'p.py']);
    expect(log).toEqual(['a.py import,call', 'p.py import', 'q.py call']);
  });

  // Decision 239's re-export hop: p.py's interface_hash changes, yet a.py's edges never named p.py
  // (they end on q.py's f); a.py read p.py's import bindings, so it is resolved whole.
  it("a re-export hop that re-points: the importer whose edges name the old module's symbol re-resolves", async () => {
    const before = {
      'a.py': 'from p import f\nf()\n',
      'p.py': 'from q import f\n',
      'q.py': 'def f():\n    pass\n',
      'r.py': 'def f():\n    pass\n',
    };
    const after = { ...before, 'p.py': 'from r import f\n' };
    const { first, outcome, log } = await resave(before, after, ['p.py']);
    expect(lines(fileOf(first, 'a.py').resolved)).toEqual([
      'CALLS file:a.py:CALL:$root:0 -> `q.py`/f(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:a.py:IMPORT:$root:0 -> `q.py`/f(). {"status":"resolved"}',
      // BMO-204: the statement loads the module it names, p.py, not the re-export's source.
      'LOADS file:a.py:IMPORT:$root:0 -> `p.py`/ {}',
    ]);
    const [oldP, newP] = [
      byPath(await extract(before), 'p.py'),
      byPath(await extract(after), 'p.py'),
    ];
    expect(newP.interfaceHash).not.toBe(oldP.interfaceHash);
    expect(log).toEqual(['a.py import,call', 'p.py import']);
    expect(outcome.cascade).toEqual(['a.py']);
    expect(outcome.dependents).toEqual(['a.py']);
    expect(lines(fileOf(outcome, 'a.py').resolved)).toEqual([
      'CALLS file:a.py:CALL:$root:0 -> `r.py`/f(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:a.py:IMPORT:$root:0 -> `r.py`/f(). {"status":"resolved"}',
      'LOADS file:a.py:IMPORT:$root:0 -> `p.py`/ {}',
    ]);
  });

  // Sprint 88b (controller decision 233): a.ts's `b.f()` reads b.ts's export table through
  // `import * as b`, whose own answer (module-binding, module b.ts) does not change when b.ts
  // exports g as f; U7.1.1: the table is a recorded read. ts-path's REFERENCE rules 6 and 7 by hand;
  // b.ts's `g()` is its own.
  it('a TypeScript namespace member re-resolves when its module re-points the name', async () => {
    const before = {
      'a.ts': "import * as b from './b';\nimport { g } from './b';\nb.f();\ng();\n",
      'b.ts': 'export function f() {}\nexport function g() {}\ng();\n',
    };
    const after = {
      ...before,
      'b.ts': 'function f() {}\nexport function g() {}\nexport { g as f };\ng();\n',
    };
    const { first, outcome, log } = await resave(before, after, ['b.ts'], tsPath);
    const props = '{"status":"resolved","confidence":0.8,"resolvedBy":"ts-path"}';
    // BMO-204: both statements load b.ts, before the save and after.
    const loadsB = [
      'LOADS file:a.ts:IMPORT:$root:0 -> `b.ts`/ {}',
      'LOADS file:a.ts:IMPORT:$root:1 -> `b.ts`/ {}',
    ];
    expect(lines(fileOf(first, 'a.ts').resolved)).toEqual([
      `CALLS file:a.ts:CALL:$root:0 -> \`b.ts\`/f(). ${props}`,
      `CALLS file:a.ts:CALL:$root:1 -> \`b.ts\`/g(). ${props}`,
      'IMPORTS file:a.ts:IMPORT:$root:1 -> `b.ts`/g(). {"status":"resolved"}',
      ...loadsB,
    ]);
    expect(log).toEqual([
      'a.ts import,import,call,receiver,receiver-type,reference,call',
      'b.ts call',
    ]);
    expect(outcome.cascade).toEqual(['a.ts']);
    expect(outcome.dependents).toEqual(['a.ts']);
    expect(lines(fileOf(outcome, 'a.ts').resolved)).toEqual([
      `CALLS file:a.ts:CALL:$root:0 -> \`b.ts\`/g(). ${props}`,
      `CALLS file:a.ts:CALL:$root:1 -> \`b.ts\`/g(). ${props}`,
      'IMPORTS file:a.ts:IMPORT:$root:1 -> `b.ts`/g(). {"status":"resolved"}',
      ...loadsB,
    ]);
  });

  // r2-1 (round two): a dotted base reads b.ts's table (`import * as b` answers module-binding before
  // and after b.ts re-points Base). ts-path's REFERENCE rules 6, 7 and 8 by hand.
  it('r2-1: a TypeScript base `extends b.Base` re-resolves when its module re-points Base', async () => {
    const before = {
      'a.ts':
        "import * as b from './b';\nclass Local {}\nexport class C extends b.Base {}\nexport class D extends Local {}\n",
      'b.ts': 'export class Base {}\nexport class Other {}\n',
    };
    const after = {
      ...before,
      'b.ts': 'class Base {}\nexport class Other {}\nexport { Other as Base };\n',
    };
    const { first, outcome, log } = await resave(before, after, ['b.ts'], tsPath);
    const props = '{"relation":"extends"}';
    // BMO-204: `import * as b` loads b.ts, before the save and after.
    const loadsB = 'LOADS file:a.ts:IMPORT:$root:0 -> `b.ts`/ {}';
    expect(lines(fileOf(first, 'a.ts').resolved)).toEqual([
      `INHERITS_FROM file:a.ts:TYPE_DECL:C -> \`b.ts\`/Base# ${props}`,
      `INHERITS_FROM file:a.ts:TYPE_DECL:D -> \`a.ts\`/Local# ${props}`,
      loadsB,
    ]);
    // a.ts is asked once, whole (no probe first).
    expect(log.map((l) => l.split(' ')[0]).filter((path) => path === 'a.ts')).toEqual(['a.ts']);
    expect(outcome.cascade).toEqual(['a.ts']);
    expect(outcome.dependents).toEqual(['a.ts']);
    expect(lines(fileOf(outcome, 'a.ts').resolved)).toEqual([
      `INHERITS_FROM file:a.ts:TYPE_DECL:C -> \`b.ts\`/Other# ${props}`,
      `INHERITS_FROM file:a.ts:TYPE_DECL:D -> \`a.ts\`/Local# ${props}`,
      loadsB,
    ]);
  });

  it('a held file `held` has no batch for is resolved and is a dependent (the pass after a failed one)', async () => {
    const files = await extract(TWO);
    const named = resolved(await pass(files, { held: new Map(), resolve: new Set([wp('a.py')]) }));
    expect(named.dependents).toEqual(['b.py']);
    expect(named.cascade).toEqual(['b.py']);
    const none = resolved(await pass(files, { held: new Map(), resolve: new Set() }));
    expect(none.dependents).toEqual(['a.py', 'b.py']);
    // A file with no held batch is resolved even when the cascade does not name it (U7.1.1).
    const index = new ReadIndex();
    const cascaded = resolved(
      await pass(files, {
        held: new Map(),
        resolve: new Set(),
        cascade: { index, before: new Map() },
      }),
    );
    expect(cascaded.dependents).toEqual(['a.py', 'b.py']);
    expect(cascaded.cascade).toEqual(['a.py', 'b.py']);
  });

  it('without `resolve` (an index) every file is resolved and nothing is a dependent', async () => {
    const files = await extract(A_IMPORTS_B);
    const first = resolved(await pass(files, {}));
    expect(first.dependents).toEqual([]);
    expect(first.cascade).toEqual([]);
    const again = resolved(await pass(files, { held: first.batches }));
    expect(again.dependents).toEqual([]);
    expect(again.cascade).toEqual([]);
    expect([...(again.reads?.keys() ?? ['none'])]).toEqual(['a.py', 'b.py']);
  });

  // A held import answer that differs from the probe's in one field only.
  const VARIANTS: readonly (readonly [string, (r: Resolution) => Resolution, boolean])[] = [
    [
      'a clone with its keys in another order',
      ({ refId, status, ...rest }) => ({ ...rest, status, refId }),
      false,
    ],
    ['another status', (r) => ({ ...r, status: 'ambiguous' }), true],
    ['a reason', (r) => ({ ...r, reason: 'no-definition' }), true],
    ['another resolvedBy', (r) => ({ ...r, resolvedBy: 'other' }), true],
    ['another confidence', (r) => ({ ...r, confidence: 0.5 }), true],
    [
      'another target fqn',
      (r) => ({ ...r, target: { fqn: '`a.py`/g().', filePath: wp('a.py') } }),
      true,
    ],
    [
      'another target file',
      (r) => ({ ...r, target: { fqn: '`a.py`/f().', filePath: wp('b.py') } }),
      true,
    ],
    ['no target', ({ target: _target, ...r }) => r, true],
    [
      'a definition',
      (r) => ({ ...r, definition: { filePath: wp('a.py'), position: { row: 0, column: 4 } } }),
      true,
    ],
    // BMO-266: an answer whose candidates alone changed has another edge set.
    ['candidates', (r) => ({ ...r, candidates: [{ fqn: '`a.py`/f().' }] }), true],
  ];
  it.each(VARIANTS)('a held import answer with %s', async (_label, vary, isDependent) => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    const bImport = byPath(files, 'b.py').refSites.find((site) => site.kind === 'import');
    if (heldB === undefined || bImport === undefined) throw new Error('no b.py batch or import');
    // The precondition: the real answer is a resolved one with a target and no definition.
    expect(heldB.resolutions.find((r) => r.refId === bImport.id)).toEqual({
      refId: bImport.id,
      status: 'resolved',
      target: { fqn: '`a.py`/f().', filePath: 'a.py' },
      resolvedBy: 'python-path',
      confidence: 0.6,
    });
    const variant: ResolveBatch = {
      ...heldB,
      resolutions: heldB.resolutions.map((r) => (r.refId === bImport.id ? vary(r) : r)),
    };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), variant]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.dependents).toEqual(isDependent ? ['b.py'] : []);
    expect(outcome.batches.get(wp('b.py')) === variant).toBe(!isDependent);
  });

  // BMO-266: a held answer differs from the probe's, whose candidates are TWO_CANDIDATES, in them alone.
  const TWO_CANDIDATES = [
    { fqn: '`a.py`/f().', filePath: wp('a.py') },
    { fqn: '`a.py`/g().', filePath: wp('a.py') },
  ];
  const HELD_CANDIDATES: readonly (readonly [string, Resolution['candidates'], boolean])[] = [
    ['the same, in new objects', TWO_CANDIDATES.map((c) => ({ ...c })), false],
    ['none', undefined, true],
    ['one less', TWO_CANDIDATES.slice(0, 1), true],
    ['one more', [...TWO_CANDIDATES, { fqn: '`a.py`/h().', filePath: wp('a.py') }], true],
    [
      'another last fqn',
      [...TWO_CANDIDATES.slice(0, 1), { fqn: '`a.py`/h().', filePath: wp('a.py') }],
      true,
    ],
    [
      'another last file',
      [...TWO_CANDIDATES.slice(0, 1), { fqn: '`a.py`/g().', filePath: wp('b.py') }],
      true,
    ],
  ];
  const ambiguousImports = (candidates: Resolution['candidates']) => (): Resolver[] => [
    fake({
      answer: (ref) =>
        ref.kind !== 'import'
          ? unresolved(ref, 'fake', 'no-definition')
          : {
              refId: ref.id,
              status: 'ambiguous',
              target: { fqn: '`a.py`/f().', filePath: wp('a.py') },
              ...(candidates === undefined ? {} : { candidates }),
              resolvedBy: 'fake',
              confidence: 0.5,
            },
    }),
  ];
  it.each(HELD_CANDIDATES)('held candidates: %s', async (_label, candidates, isDependent) => {
    const files = await extract(TWO);
    const { batches } = resolved(await pass(files, { createLinks: ambiguousImports(candidates) }));
    const outcome = resolved(
      await pass(files, {
        createLinks: ambiguousImports(TWO_CANDIDATES),
        held: batches,
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.dependents).toEqual(isDependent ? ['b.py'] : []);
  });

  it('a held batch with no answer for an import site: a dependent', async () => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    const bImport = byPath(files, 'b.py').refSites.find((site) => site.kind === 'import');
    if (heldB === undefined || bImport === undefined) throw new Error('no b.py batch or import');
    const short: ResolveBatch = {
      ...heldB,
      resolutions: heldB.resolutions.filter((r) => r.refId !== bImport.id),
    };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), short]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.dependents).toEqual(['b.py']);
  });

  // Review A6: answers are matched by refId, whatever their place in the held batch.
  it('held answers in another order are still the same answers', async () => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    if (heldB === undefined) throw new Error('no b.py batch');
    expect(heldB.resolutions).toHaveLength(2);
    const reversed: ResolveBatch = { ...heldB, resolutions: heldB.resolutions.toReversed() };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), reversed]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.dependents).toEqual([]);
    expect(outcome.batches.get(wp('b.py'))).toBe(reversed);
  });

  // Review r2-9 (U7.1.1): only the answers decide; diagnostics are not compared.
  it('a held batch whose answers are the same but whose diagnostics differ is kept: not a dependent', async () => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    if (heldB === undefined) throw new Error('no b.py batch');
    const variant: ResolveBatch = {
      ...heldB,
      diagnostics: { ...heldB.diagnostics, backend: 'degraded', degraded: true, elapsedMs: 7 },
    };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), variant]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.cascade).toEqual(['b.py']);
    expect(outcome.dependents).toEqual([]);
    expect(outcome.batches.get(wp('b.py'))).toBe(variant);
  });

  // Post-implementation (sabotage resolve-pass #1): another number of answers is another batch.
  it('a held batch with one answer more than the fresh one: a dependent, its batch the fresh one', async () => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    const [answer] = heldB?.resolutions ?? [];
    if (heldB === undefined || answer === undefined) throw new Error('no b.py answer');
    const variant: ResolveBatch = {
      ...heldB,
      resolutions: [...heldB.resolutions, { ...answer, refId: 'extra' }],
    };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), variant]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.cascade).toEqual(['b.py']);
    expect(outcome.dependents).toEqual(['b.py']);
    expect(outcome.batches.get(wp('b.py'))?.resolutions).toEqual(heldB.resolutions);
  });

  // Review A7: every import answer must hold, not only the first.
  it.each([0, 1])('two import sites, the one at %i answered otherwise: a dependent', async (at) => {
    const files = await extract(TWO_IMPORTS);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    const imports = byPath(files, 'b.py').refSites.filter((site) => site.kind === 'import');
    expect(imports).toHaveLength(2);
    const changed = imports[at];
    if (heldB === undefined || changed === undefined) throw new Error('no b.py batch or import');
    const variant: ResolveBatch = {
      ...heldB,
      resolutions: heldB.resolutions.map((r) =>
        r.refId === changed.id ? { ...r, confidence: 0.5 } : r,
      ),
    };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), variant]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.dependents).toEqual(['b.py']);
  });

  // Review A8: a definition on both sides compares by file, row and column.
  it.each([
    ['an equal definition (a fresh object)', DEFINITION, false],
    ['another row', { ...DEFINITION, position: { row: 1, column: 4 } }, true],
    ['another column', { ...DEFINITION, position: { row: 0, column: 5 } }, true],
    ['another file', { ...DEFINITION, filePath: wp('b.py') }, true],
  ] as const)(
    'a held import answer whose definition has %s',
    async (_label, definition, isDependent) => {
      const files = await extract(TWO);
      const first = resolved(await pass(files, { createLinks: definitionLinks }));
      const heldB = first.batches.get(wp('b.py'));
      if (heldB === undefined) throw new Error('no b.py batch');
      const variant: ResolveBatch = {
        ...heldB,
        resolutions: heldB.resolutions.map((r) =>
          r.definition === undefined
            ? r
            : {
                ...r,
                definition: { filePath: definition.filePath, position: { ...definition.position } },
              },
        ),
      };
      const outcome = resolved(
        await pass(files, {
          held: new Map([...first.batches, [wp('b.py'), variant]]),
          resolve: new Set([wp('a.py')]),
          createLinks: definitionLinks,
        }),
      );
      expect(outcome.dependents).toEqual(isDependent ? ['b.py'] : []);
    },
  );
});

// U7.1.1 (controller decisions 237, 239): the reads step 4 records, which the watch's cascade reads.
describe('runResolvePass: the reads it records (U7.1.1, step 4)', () => {
  it("each file resolved whole has its reads, in set order; another file's queries, never its own", async () => {
    const first = resolved(await pass(await extract(TWO), {}));
    if (first.reads === undefined) throw new Error('no reads');
    expect([...first.reads.keys()]).toEqual(['a.py', 'b.py']);
    // a.py's call finds its own f (python-path rule 2): nothing about another file.
    expect(first.reads.get(wp('a.py'))?.size).toBe(0);
    // b.py's import asks a.py for f, and its answer's target is noted.
    expect([...(first.reads.get(wp('b.py'))?.keys() ?? [])]).toEqual(
      expect.arrayContaining(['["symbolNamed","a.py","f"]', '["hasSymbol","`a.py`/f()."]']),
    );
    for (const query of first.reads.get(wp('b.py'))?.values() ?? []) {
      expect('path' in query ? query.path : 'no path').not.toBe('b.py');
    }
  });

  // Review r2-2, r2-3: a target nothing holds is noted too; a module follows the target or definition.
  // Loop 15 decision 736: before that, the chain weighs a resolved target by the fallbacks of its file.
  it('the queries the answers make are noted in answer order: the fallbacks of a target`s file; hasSymbol of a target, else symbolAt; then isIndexed of a module', async () => {
    const files = await extract({
      'a.py': 'def f():\n    pass\n',
      'b.py': 'from a import f\nfrom a import g\nimport c\n',
    });
    const sites = byPath(files, 'b.py').refSites.filter((site) => site.kind === 'import');
    expect(sites).toHaveLength(3);
    const [targeted, located, missing] = sites;
    const at = { filePath: wp('a.py'), position: { row: 4, column: 4 } };
    const answer = (ref: RefSite): Resolution =>
      ref.id === targeted?.id
        ? {
            refId: ref.id,
            status: 'resolved',
            target: { fqn: '`x.py`/f().', filePath: wp('x.py') },
            definition: at,
            module: wp('a.py'),
            resolvedBy: 'fake',
            confidence: 0.5,
          }
        : ref.id === located?.id
          ? {
              refId: ref.id,
              status: 'resolved',
              definition: at,
              module: wp('d.py'),
              resolvedBy: 'fake',
              confidence: 0.5,
            }
          : ref.id === missing?.id
            ? { ...unresolved(ref, 'fake', 'module-not-found'), module: wp('c.py') }
            : unresolved(ref, 'fake', 'no-definition');
    const outcome = resolved(await pass(files, { createLinks: () => [fake({ answer })] }));
    expect([...(outcome.reads?.get(wp('b.py'))?.values() ?? [])]).toEqual<LookupQuery[]>([
      { method: 'importFallbacks', path: wp('x.py') },
      { method: 'hasSymbol', fqn: '`x.py`/f().' },
      { method: 'isIndexed', path: wp('a.py') },
      { method: 'symbolAt', path: wp('a.py'), row: 4, column: 4 },
      { method: 'isIndexed', path: wp('d.py') },
      { method: 'isIndexed', path: wp('c.py') },
    ]);
  });

  // Round two (BMO-266 test review, #5): applyResolutions asks hasSymbol of every candidate.
  it('each candidate is noted after the target: hasSymbol, once per fqn', async () => {
    const files = await extract({ 'a.py': 'def f():\n    pass\n', 'b.py': 'f()\n' });
    const outcome = resolved(
      await pass(files, { createLinks: () => [fake({ answer: answerThree })] }),
    );
    expect([...(outcome.reads?.get(wp('b.py'))?.values() ?? [])]).toEqual<LookupQuery[]>([
      { method: 'hasSymbol', fqn: '`y.py`/g().' },
      { method: 'hasSymbol', fqn: '`x.py`/f().' },
      { method: 'hasSymbol', fqn: '`z.py`/h().' },
    ]);
  });

  it('a link that reads the lookup outside a resolve call leaves the pass with no reads', async () => {
    const files = await extract(TWO);
    const peeking: Resolver = {
      ...fake(),
      async open(ws) {
        ws.definitions.isIndexed(wp('a.py'));
      },
    };
    const outcome = resolved(await pass(files, { createLinks: () => [peeking] }));
    expect(outcome.reads).toBeUndefined();
    // Review r2-4: a read in status() or close(), after the last file, is outside resolve too.
    for (const member of ['status', 'close'] as const) {
      let definitions: DefinitionLookup | undefined;
      const base = fake();
      const late: Resolver = {
        ...base,
        async open(ws) {
          definitions = ws.definitions;
        },
        status() {
          if (member === 'status') definitions?.isIndexed(wp('a.py'));
          return base.status();
        },
        async close() {
          if (member === 'close') definitions?.isIndexed(wp('a.py'));
          await base.close();
        },
      };
      // oxlint-disable-next-line no-await-in-loop -- one pass after the other
      const after = resolved(await pass(files, { createLinks: () => [late] }));
      expect({ member, reads: after.reads }).toEqual({ member, reads: undefined });
    }
    // The same link reading nothing outside resolve: reads for both files.
    const plain = resolved(await pass(files, { createLinks: () => [fake()] }));
    expect([...(plain.reads?.keys() ?? ['none'])]).toEqual(['a.py', 'b.py']);
  });

  // python-path searches the auto roots (decision 131); a file read only the paths under the roots
  // it was resolved with, so a new root is a change no recorded query sees.
  it("'auto' source roots that move resolve every held file whole; roots that stay do not", async () => {
    const before = { 'a.py': 'import n\n', 'app/src/m.py': 'x = 1\n' };
    const moved = await resave(before, { ...before, 'lib/src/n.py': 'y = 1\n' }, ['lib/src/n.py']);
    expect(autoSourceRoots([wp('a.py'), wp('app/src/m.py'), wp('lib/src/n.py')])).toEqual([
      'app/src',
      'lib/src',
    ]);
    expect(moved.log).toEqual(['a.py import']);
    expect(moved.outcome.cascade).toEqual(['a.py', 'app/src/m.py']);
    expect(moved.outcome.dependents).toEqual(['a.py']);
    // Review r2-5: deleting the only file under a root moves the roots too.
    const withN = { ...before, 'lib/src/n.py': 'y = 1\n' };
    const gone = await resave(withN, before, ['lib/src/n.py']);
    expect(gone.log).toEqual(['a.py import']);
    expect(gone.outcome.cascade).toEqual(['a.py', 'app/src/m.py']);
    expect(gone.outcome.dependents).toEqual(['a.py']);
    const stayed = await resave(before, { ...before, 'app/src/k.py': 'z = 1\n' }, ['app/src/k.py']);
    expect(stayed.log).toEqual([]);
    expect(stayed.outcome.cascade).toEqual([]);
    expect(stayed.outcome.dependents).toEqual([]);
  });

  // Review r2-6: only 'auto' roots move; a configured list is the same before and after.
  it('a configured source-root list never moves: the recorded reads alone decide', async () => {
    const roots = [wp('app/src')];
    const old = await extract({ 'a.py': 'import n\n', 'app/src/m.py': 'x = 1\n' });
    const first = resolved(await pass(old, { sourceRoots: roots }));
    if (first.reads === undefined) throw new Error('no reads');
    const files = [...old, ...(await extract({ 'lib/src/n.py': 'y = 1\n' }))];
    const outcome = resolved(
      await pass(files, {
        sourceRoots: roots,
        held: first.batches,
        resolve: new Set([wp('lib/src/n.py')]),
        cascade: {
          index: new ReadIndex(first.reads),
          before: new Map([[wp('lib/src/n.py'), undefined]]),
        },
      }),
    );
    expect(outcome.cascade).toEqual([]);
    expect(outcome.dependents).toEqual([]);
  });
});

// BMO-258 (controller decisions 488 and 489): step 2's projectPackages, step 3's option and step 4's
// CASCADE. Expected values: the steps' text by hand, over projectPackagesOf's doc.
const PROJECT = 'libs/core/pyproject.toml';
const shipping = (name: string): string =>
  `[build-system]\nbuild-backend = "hatchling.build"\n[tool.hatch.build.targets.wheel]\npackages = ["${name}"]\n`;
const texts = (spec: Readonly<Record<string, string | undefined>>) =>
  new Map(Object.entries(spec).map(([path, text]) => [wp(path), text] as const));

type Projects = NonNullable<Parameters<typeof runResolvePass>[1]['projects']>;

describe('runResolvePass: the projects of the workspace (BMO-258)', () => {
  const FILES = {
    'app/main.py': 'from acme.util import f\nf()\n',
    'libs/core/acme/__init__.py': '',
    'libs/core/acme/util.py': 'def f():\n    pass\n',
    'libs/core/zeta/__init__.py': '',
    'z.py': 'import os\n',
  };
  const SHIPS = { now: texts({ [PROJECT]: shipping('acme') }) };
  const OTHER = { now: texts({ [PROJECT]: shipping('zeta') }) };

  it('python-path gets what the projects ship, and the import and the call link', async () => {
    const files = await extract(FILES);
    const seen: ResolverOptions[] = [];
    const createLinks = (o: ResolverOptions): readonly Resolver[] => {
      seen.push(o);
      return realLinks(o);
    };
    const outcome = resolved(await pass(files, { projects: SHIPS, createLinks }));
    expect([...(seen[0]?.projectPackages ?? [])]).toEqual([['acme', ['libs/core']]]);
    expect(lines(fileOf(outcome, 'app/main.py').resolved)).toEqual([
      'CALLS file:app/main.py:CALL:$root:0 -> `libs/core/acme/util.py`/f(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:app/main.py:IMPORT:$root:0 -> `libs/core/acme/util.py`/f(). {"status":"resolved"}',
      'LOADS file:app/main.py:IMPORT:$root:0 -> `libs/core/acme/__init__.py`/ {}',
      'LOADS file:app/main.py:IMPORT:$root:0 -> `libs/core/acme/util.py`/ {}',
    ]);
  });

  it('no projectPackages key when nothing is shipped, none is given, or the roots are a list', async () => {
    const files = await extract(FILES);
    const keys: string[][] = [];
    const createLinks = (o: ResolverOptions): readonly Resolver[] => {
      keys.push(Object.keys(o));
      return realLinks(o);
    };
    resolved(await pass(files, { projects: { now: new Map() }, createLinks }));
    resolved(await pass(files, { createLinks }));
    const listed = await pass(files, { projects: SHIPS, sourceRoots: ['lib'], createLinks });
    expect(keys).toEqual([['sourceRoots'], ['sourceRoots'], ['sourceRoots']]);
    expect(
      lines(fileOf(resolved(listed), 'app/main.py').resolved).filter((l) => l.includes('acme')),
    ).toEqual([]);
  });

  it('a project under an auto root is searched already', async () => {
    const files = await extract({ 'p/src/acme/__init__.py': '', 'p/one/__init__.py': '' });
    const seen: ResolverOptions[] = [];
    const now = texts({ 'p/pyproject.toml': shipping('src/acme') });
    const createLinks = (o: ResolverOptions): readonly Resolver[] => {
      seen.push(o);
      return realLinks(o);
    };
    resolved(await pass(files, { projects: { now }, createLinks }));
    expect(seen).toEqual([{ sourceRoots: ['p/src'] }]);
  });

  /** A second pass over FILES, its held batches made with `was`: [asked, cascade size, dependents]. */
  async function again(was: Projects, projects: Projects) {
    const first = { projects: was };
    const { outcome, log } = await resave(FILES, FILES, [], undefined, () => ({ projects }), first);
    return [log.map((line) => line.split(' ')[0]), outcome.cascade.length, outcome.dependents];
  }

  it('what is shipped moves: every held file is resolved whole', async () => {
    const moved = { ...OTHER, before: SHIPS.now };
    expect(await again(SHIPS, moved)).toEqual([['app/main.py', 'z.py'], 5, ['app/main.py']]);
    const added = { ...SHIPS, before: new Map() };
    expect(await again({ now: new Map() }, added)).toEqual([
      ['app/main.py', 'z.py'],
      5,
      ['app/main.py'],
    ]);
  });

  it('a text that changes nothing shipped, or no text before: the recorded reads alone decide', async () => {
    const reworded = texts({ [PROJECT]: `# reworded\n${shipping('acme')}` });
    expect(await again(SHIPS, { now: reworded, before: SHIPS.now })).toEqual([[], 0, []]);
    expect(await again(SHIPS, SHIPS)).toEqual([[], 0, []]);
  });

  it('nor does a package that an auto root provides already', async () => {
    const files = { 'a.py': 'from acme import f\n', 'p/src/acme/__init__.py': 'f = 1\n' };
    const now = texts({ 'p/pyproject.toml': shipping('src/acme') });
    const before = texts({ 'p/pyproject.toml': `# reworded\n${shipping('src/acme')}` });
    const second = { projects: { now, before } };
    const { outcome, log } = await resave(files, files, [], undefined, () => second, {
      projects: { now: before },
    });
    expect([log, outcome.cascade]).toEqual([[], []]);
  });

  it('a saved file that changes what is shipped moves it too, with the same texts', async () => {
    // No package is named: the only one of libs/one is acme, until a second stands beside it.
    const now = texts({
      'libs/one/pyproject.toml': '[build-system]\nbuild-backend = "hatchling.build"\n',
    });
    const one = {
      'a.py': 'from acme import f\n',
      'libs/one/acme/__init__.py': 'def f():\n    pass\n',
    };
    const two = { ...one, 'libs/one/beta/__init__.py': '' };
    const args = ['libs/one/beta/__init__.py'];
    const first = { projects: { now } };
    const grown = await resave(one, two, args, undefined, () => first, first);
    expect(grown.outcome.dependents).toEqual(['a.py']);
    expect(fileOf(grown.outcome, 'a.py').resolved).toEqual([]);
    const shrunk = await resave(two, one, args, undefined, () => first, first);
    expect(shrunk.outcome.dependents).toEqual(['a.py']);
    expect(fileOf(shrunk.outcome, 'a.py').resolved).toHaveLength(2);
  });
});

// U6d.1b (decisions 148, 155): a held unresolved import answer's module is part of the answer, so a
// change of the module it found alone makes a dependent (it is the IMPORT's target_module). Since
// sprint 93a (decision 303) `import a` resolves to a.py's own SYMBOL, so the unresolved answer with a
// module is a name a.py does not bind (name-not-exported, module a.py).
const WHOLE = { 'a.py': 'x = 1\n', 'b.py': 'from a import gone\n' };
const MODULE_VARIANTS: readonly (readonly [string, (r: Resolution) => Resolution, boolean])[] = [
  ['an equal module (a fresh string)', (r) => ({ ...r, module: wp(['a', 'py'].join('.')) }), false],
  ['another module', (r) => ({ ...r, module: wp('b.py') }), true],
  ['no module', ({ module: _module, ...r }) => r, true],
];

describe('runResolvePass: the module of a held answer (U6d.1b, decision 155)', () => {
  it.each(MODULE_VARIANTS)('a held unresolved import answer with %s', async (_l, vary, isDep) => {
    const files = await extract(WHOLE);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    const bImport = byPath(files, 'b.py').refSites.find((site) => site.kind === 'import');
    if (heldB === undefined || bImport === undefined) throw new Error('no b.py batch or import');
    // The precondition: `from a import gone` answers name-not-exported and names a.py.
    expect(heldB.resolutions.find((r) => r.refId === bImport.id)).toStrictEqual({
      refId: bImport.id,
      status: 'unresolved',
      resolvedBy: 'python-path',
      confidence: 0,
      reason: 'name-not-exported',
      module: 'a.py',
    });
    const variant: ResolveBatch = {
      ...heldB,
      resolutions: heldB.resolutions.map((r) => (r.refId === bImport.id ? vary(r) : r)),
    };
    const outcome = resolved(
      await pass(files, {
        held: new Map([...first.batches, [wp('b.py'), variant]]),
        resolve: new Set([wp('a.py')]),
      }),
    );
    expect(outcome.dependents).toEqual(isDep ? ['b.py'] : []);
  });
});

// U6d.1b (decisions 148, 155): x.py's first import binds `gone` (y.py has no such name:
// name-not-exported, module y.py) and `f` (resolved: an IMPORTS edge); `import y` resolves to y.py's
// own SYMBOL since sprint 93a (decision 303): an IMPORTS edge, so it carries target_symbol alone;
// `nope()` binds nothing (no-definition, and no I11 edge); `f()` resolves through the $root
// import (a CALLS edge).
const CARRIER = {
  'x.py': 'from y import gone, f\nimport y\nnope()\nf()\n',
  'y.py': 'def f():\n    pass\n',
};
const X_CARRIED: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  'file:x.py:IMPORT:$root:0': {
    resolution_status: ['unresolved', ''],
    resolution_reason: ['name-not-exported', ''],
    target_module: ['y.py', ''],
    // Sprint 89c (decision 273): gone wrote no edge; f wrote the IMPORTS edge to y.py's f.
    target_symbol: ['', '`y.py`/f().'],
  },
  'file:x.py:IMPORT:$root:1': { target_symbol: ['`y.py`/'] },
  'file:x.py:CALL:$root:0': { resolution_status: 'unresolved', resolution_reason: 'no-definition' },
};

describe('runResolvePass: the resolution carrier on the nodes (U6d.1b, decisions 148, 155)', () => {
  it('each IMPORT and CALL with an edgeless answer carries it; every other node is the extracted one', async () => {
    const files = await extract(CARRIER);
    const outcome = resolved(await pass(files, {}));
    const input = byPath(files, 'x.py');
    // The precondition: the extractor gave the nodes named, and none carries anything yet.
    expect(
      Object.keys(X_CARRIED).filter((id) => input.nodes.some((n) => n.id === id)),
    ).toHaveLength(3);
    expect(input.nodes.filter((n) => 'resolution_status' in n.properties)).toEqual([]);
    expect(fileOf(outcome, 'x.py').file.nodes).toStrictEqual(
      input.nodes.map((n) => {
        const carried = X_CARRIED[n.id];
        return carried === undefined ? n : { ...n, properties: { ...n.properties, ...carried } };
      }),
    );
    expect(fileOf(outcome, 'y.py').file.nodes).toStrictEqual(byPath(files, 'y.py').nodes);
    expect(lines(fileOf(outcome, 'x.py').resolved)).toEqual([
      'CALLS file:x.py:CALL:$root:1 -> `y.py`/f(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:x.py:IMPORT:$root:0 -> `y.py`/f(). {"status":"resolved"}',
      'IMPORTS file:x.py:IMPORT:$root:1 -> `y.py`/ {"status":"resolved"}',
      // BMO-204: both statements load y.py (gone's failure changes nothing); no carrier property.
      'LOADS file:x.py:IMPORT:$root:0 -> `y.py`/ {}',
      'LOADS file:x.py:IMPORT:$root:1 -> `y.py`/ {}',
    ]);
  });

  it('every carried node passes the model schema (decision 148: additive properties)', async () => {
    const files = await extract(CARRIER);
    const x = fileOf(resolved(await pass(files, {})), 'x.py').file;
    const carried = x.nodes.filter((n) => 'resolution_status' in n.properties);
    expect(carried.map((n) => n.id).toSorted()).toEqual(
      Object.keys(X_CARRIED)
        .filter((id) => X_CARRIED[id]?.['resolution_status'] !== undefined)
        .toSorted(),
    );
    const rows = carried.map((n) => ({
      labels: ['CPG', n.label],
      properties: {
        ...n.properties,
        id: n.id,
        file: n.file,
        revision_id: n.revision_id,
        range: formatRange(n.range),
      },
    }));
    expect(validateRowDelta({ nodes: rows, edges: [] })).toEqual({ ok: true, problems: [] });
  });
});

describe('runResolvePass: the summary (controller decision 121, INV-25)', () => {
  it('report from applyResolutions, restarts and backend from status(), edge counts by type', async () => {
    const files = await extract({
      'base.py': 'class Shape:\n    pass\n',
      'main.py':
        'from base import Shape\n\n\nclass Square(Shape):\n    pass\n\n\nclass Tile(Square, metaclass=type):\n    pass\n',
    });
    const outcome = resolved(await pass(files, {}));
    // rung 13's [resolution]: one IMPORTS, two INHERITS_FROM, no CALLS; edgeCounts names these
    // three, while the report's edgeCount counts every edge, main.py's LOADS of base.py too (BMO-204).
    expect(outcome.summary.edgeCounts).toEqual({ CALLS: 0, IMPORTS: 1, INHERITS_FROM: 2 });
    expect(outcome.summary.backend).toBe('ready');
    expect(outcome.summary.degradedFiles).toEqual([]);
    expect(outcome.summary.report).toMatchObject({
      siteCount: { import: 1, base: 2, call: 0 },
      edgeCount: 4,
      degradedBatches: 0,
      backendRestarts: 0,
    });
  });

  it("backendRestarts is the chain's status().restarts (summed over links), never apply's 0", async () => {
    const outcome = resolved(
      await pass(await extract(TWO), {
        createLinks: (o) => [fake({ restarts: 2 }), fake({ restarts: 3 }), ...realLinks(o)],
      }),
    );
    expect(outcome.summary.report.backendRestarts).toBe(5);
  });

  // Review r2-3: the batch's diagnostics and the chain's status() are separate sources.
  // Post-implementation (sabotage #21): `degraded` is the batch's own flag, not its backend state.
  it('a batch is degraded by its degraded flag, whatever its backend state says', async () => {
    const flagged = resolved(
      await pass(await extract(TWO), {
        createLinks: () => [fake({ degradedFor: 'b.py', batchBackend: 'ready' })],
      }),
    );
    expect(flagged.summary.degradedFiles).toEqual(['b.py']);
    expect(flagged.summary.report.degradedBatches).toBe(1);
    const unflagged = resolved(
      await pass(await extract(TWO), { createLinks: () => [fake({ batchBackend: 'degraded' })] }),
    );
    expect(unflagged.summary.degradedFiles).toEqual([]);
    expect(unflagged.summary.report.degradedBatches).toBe(0);
  });

  it("a degraded batch is counted and named; the backend is still status()'s state", async () => {
    const outcome = resolved(
      await pass(await extract(TWO), { createLinks: () => [fake({ degradedFor: 'b.py' })] }),
    );
    expect(outcome.summary.report.degradedBatches).toBe(1);
    expect(outcome.summary.degradedFiles).toEqual(['b.py']);
    expect(outcome.summary.backend).toBe('ready');
  });

  // Sprint 91a (controller decision 301, C4 point 2): the timed-out sites of every batch applied,
  // a held one included, so a partial pass is never silent.
  it('timedOutSites sums diagnostics.timedOutSites over the batches applied, held ones included', async () => {
    const files = await extract(TWO);
    const first = resolved(
      await pass(files, {
        createLinks: () => [fake({ timedOutFor: { 'a.py': 2, 'b.py': 3 } }), new NullResolver()],
      }),
    );
    expect(first.summary.timedOutSites).toBe(5);
    if (first.reads === undefined) throw new Error('the first pass recorded no reads');
    const b = byPath(files, 'b.py');
    const second = resolved(
      await pass(files, {
        held: first.batches,
        resolve: new Set([wp('b.py')]),
        createLinks: () => [fake({ timedOutFor: { 'b.py': 1 } }), new NullResolver()],
        cascade: {
          index: new ReadIndex(first.reads),
          before: new Map([[wp('b.py'), compactFile(b)]]),
        },
      }),
    );
    // a.py's held batch (2) and b.py's new one (1).
    expect(second.batches.get(wp('a.py'))).toBe(first.batches.get(wp('a.py')));
    expect(second.summary.timedOutSites).toBe(3);
    const none = resolved(await pass(files, {}));
    expect(none.summary.timedOutSites).toBe(0);
  });

  it('a link whose status() says degraded makes the backend degraded, with no degraded batch', async () => {
    const outcome = resolved(
      await pass(await extract(TWO), { createLinks: () => [fake({ state: 'degraded' })] }),
    );
    expect(outcome.summary.backend).toBe('degraded');
    expect(outcome.summary.report.degradedBatches).toBe(0);
    expect(outcome.summary.degradedFiles).toEqual([]);
  });
});

describe('runResolvePass never throws: every failure is an outcome', () => {
  // Loop 13 decision 562: a resolve that throws fails its file alone (its own suite, below).
  it.each(['open', 'status'] as const)(
    "a link whose %s throws: failed with the error's message, and close still runs once",
    async (at) => {
      const log: string[] = [];
      const outcome = await pass(await extract(TWO), {
        createLinks: () => [fake({ log, fail: at })],
      });
      expect(outcome).toEqual({
        kind: 'failed',
        message: `${at} broke`,
        unresolved: ['a.py', 'b.py'],
      });
      expect(log.filter((l) => l === 'close')).toEqual(['close']);
    },
  );

  // Loop 13 decision 562: the per-file counterpart of the row above that threw in resolve().
  it("a link whose resolve throws: each file asked failed alone with the error's message, and close still runs once", async () => {
    const log: string[] = [];
    const outcome = resolved(
      await pass(await extract(TWO), { createLinks: () => [fake({ log, fail: 'resolve' })] }),
    );
    expect(outcome.failedFiles).toEqual([
      { path: 'a.py', message: 'resolve broke', isAsked: true },
      { path: 'b.py', message: 'resolve broke', isAsked: true },
    ]);
    expect(log.filter((l) => l === 'close')).toEqual(['close']);
  });

  it('a link whose close throws: failed', async () => {
    const outcome = await pass(await extract(TWO), {
      createLinks: () => [fake({ fail: 'close' })],
    });
    expect(outcome).toEqual({
      kind: 'failed',
      message: 'close broke',
      unresolved: ['a.py', 'b.py'],
    });
  });

  it('a chain the constructor refuses (capability parity, INV-4): failed with its message', async () => {
    const accelerator: Resolver = {
      ...fake(),
      capabilities: { ...CAPS, kinds: ['call'], host: 'host-accelerator' },
    };
    const outcome = await pass(await extract(TWO), { createLinks: () => [accelerator] });
    expect(outcome.kind).toBe('failed');
    expect(outcome.kind === 'failed' && outcome.message.startsWith('capability-parity:')).toBe(
      true,
    );
    expect(outcome).toHaveProperty('unresolved', ['a.py', 'b.py']);
  });

  it('two files with one path: failed, naming it', async () => {
    const [a] = await extract({ 'a.py': 'x = 1\n' });
    if (a === undefined) throw new Error('no file');
    const outcome = await pass([a, { ...a }], {});
    expect(outcome).toEqual({ kind: 'failed', message: 'duplicate paths: a.py', unresolved: [] });
  });
});

const unresolvedOf = (outcome: ResolvePassOutcome): unknown => {
  if (outcome.kind !== 'failed') throw new Error('the pass did not fail');
  return Object.entries(outcome).find(([key]) => key === 'unresolved')?.[1];
};
const breaking = (at: NonNullable<FakeOptions['fail']>) => ({
  createLinks: (): readonly Resolver[] => [fake({ fail: at })],
});

const REFUSED_CAPS: Resolver['capabilities'] = {
  ...CAPS,
  kinds: ['call'],
  host: 'host-accelerator',
};
const noLinks = (): never => {
  throw new Error('no links');
};

// Loop 13 decisions 559, 560: a failed pass names the files it had to resolve and did not, so the
// graph can say so. A file with neither a ref site nor an import has nothing to resolve.
describe('runResolvePass: a failed pass names the files it leaves unresolved (loop 13 decision 560)', () => {
  const MIXED = {
    ...TWO,
    // Neither reads anything of a.py; a capital comes first in code-unit order.
    'c.py': 'import os\n',
    'B.py': 'import sys\n',
    'plain.py': 'x = 1\n',
    // An import that binds no name: no ref site, but the pass asks what it loads (decision 354a).
    'side.ts': "import './t';\n",
    't.ts': 'export const t = 1;\n',
  };
  const ALL = ['B.py', 'a.py', 'b.py', 'c.py', 'side.ts'];
  /** MIXED resolved once, then a.py saved with its f renamed: b.py alone read a.py's f. */
  async function saved() {
    const files = await extract(MIXED);
    const first = resolved(await pass(files, {}));
    const [renamed] = await extract({ 'a.py': 'def g():\n    pass\n\n\ng()\n' });
    if (renamed === undefined) throw new Error('no file');
    const before = new Map([[wp('a.py'), compactFile(byPath(files, 'a.py'))]]);
    return {
      files: files.map((file) => (file.path === 'a.py' ? renamed : file)),
      options: {
        held: first.batches,
        resolve: new Set([wp('a.py')]),
        cascade: { index: new ReadIndex(first.reads), before },
      },
    };
  }

  it('an index: each file with a ref site or an import, once, in path order, whatever the input order or form', async () => {
    const files = await extract(MIXED);
    // The ground: which files have a ref site at all.
    expect(files.filter((file) => file.refSites.length > 0).map((file) => file.path)).toEqual([
      'a.py',
      'b.py',
      'c.py',
      'B.py',
    ]);
    const reversed = files.toReversed();
    expect(unresolvedOf(await pass(reversed, breaking('open')))).toEqual(ALL);
    const held = await runResolvePass(reversed.map(compactFile), {
      rootPath: '/ws',
      sourceRoots: 'auto',
      ...breaking('open'),
    });
    expect(unresolvedOf(held)).toEqual(ALL);
    const twice = [...reversed, ...files];
    expect(unresolvedOf(await pass(twice, {}))).toEqual(ALL);
  });

  it.each(['open', 'status', 'close'] as const)(
    'a save whose pass fails in %s: the saved file and the files that read what it changed, no other',
    async (at) => {
      const { files, options } = await saved();
      expect(unresolvedOf(await pass(files, { ...options, ...breaking(at) }))).toEqual([
        'a.py',
        'b.py',
      ]);
    },
  );

  // Loop 13 decision 562: the per-file counterpart of the row above that threw in resolve().
  it('a save whose links throw in resolve: the same two files each fail alone, and no other is asked', async () => {
    const { files, options } = await saved();
    const outcome = resolved(await pass(files, { ...options, ...breaking('resolve') }));
    expect(outcome.failedFiles.map(({ path }) => path)).toEqual(['a.py', 'b.py']);
    for (const path of ['B.py', 'c.py', 'side.ts']) {
      expect(outcome.batches.get(wp(path))).toBe(options.held.get(wp(path)));
    }
  });

  // Round two (review 2): the chain is never built, so no link opens.
  it.each([
    ['a chain the constructor refuses', () => [{ ...fake(), capabilities: REFUSED_CAPS }]],
    ['links that cannot be made', noLinks],
  ] as const)('a save with %s: the same two files', async (_what, createLinks) => {
    const { files, options } = await saved();
    expect(unresolvedOf(await pass(files, { ...options, createLinks }))).toEqual(['a.py', 'b.py']);
  });

  // Round two (review 3): a batch that only deletes resolves no saved file.
  it('a deleted file: the files that read it', async () => {
    const { files, options } = await saved();
    const left = files.filter((file) => file.path !== 'a.py');
    const outcome = await pass(left, { ...options, resolve: new Set(), ...breaking('open') });
    expect(unresolvedOf(outcome)).toEqual(['b.py']);
  });

  it('a saved file with nothing to resolve is not named', async () => {
    const { files, options } = await saved();
    const plain = { ...options, resolve: new Set([wp('plain.py')]) };
    const before = new Map<WorkspacePath, undefined>();
    const cascade = { index: options.cascade.index, before };
    const outcome = await pass(files, { ...plain, cascade, ...breaking('open') });
    expect(unresolvedOf(outcome)).toEqual([]);
  });

  it('a held file with no batch, a stale one and one the budget would leave are named too', async () => {
    const { files, options } = await saved();
    const held = new Map([...options.held].filter(([path]) => path !== 'c.py' && path !== 'B.py'));
    const outcome = await pass(files, {
      ...options,
      held,
      stale: new Set([wp('side.ts')]),
      budget: { deadline: 0, now: () => 1, atLeast: 0 },
      ...breaking('status'),
    });
    expect(unresolvedOf(outcome)).toEqual(ALL);
  });

  it('a save that re-resolves every held file: each with something to resolve', async () => {
    const { files, options } = await saved();
    const { held, resolve } = options;
    expect(unresolvedOf(await pass(files, { held, resolve, ...breaking('open') }))).toEqual(ALL);
  });
});

/** When a file's own resolution throws: before its links read anything, after, or asked its loads. */
type Moment = 'first' | 'last' | 'loads';
/** The real links, every one throwing `<path> broke` for the files `broken` names. */
function throwing(broken: ReadonlySet<string>, moment: Moment = 'last', log: string[] = []) {
  /** Throws for `path` when this is the moment. */
  const boom = (path: string, isMoment: boolean): void => {
    if (isMoment && broken.has(path)) throw new Error(`${path} broke`);
  };
  return (o: PythonPathOptions): readonly Resolver[] =>
    realLinks(o).map((link): Resolver => ({
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: (ws) => link.open(ws),
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: async (path, refs, ctx) => {
        log.push(path);
        boom(path, moment === 'first');
        const batch = await link.resolve(path, refs, ctx);
        boom(path, moment === 'last');
        return batch;
      },
      loads: async (path, questions) => {
        boom(path, moment === 'loads');
        return (await link.loads?.(path, questions)) ?? new Map();
      },
      status: () => link.status(),
      close: () => link.close(),
    }));
}

// Loop 13 decision 562: the pass asks one file at a time, so what throws in one file fails that file.
describe('runResolvePass: a file whose own resolution throws fails alone (loop 13 decision 562)', () => {
  // b.py and c.py import a.py's f; d.py reads neither.
  const FOUR = {
    'a.py': 'def f():\n    return 1\n\n\nf()\n',
    'b.py': 'from a import f\n\nf()\n',
    'c.py': 'from a import f\n\nf()\n',
    'd.py': 'import os\n',
  };
  const F = '`a.py`/f().';
  const B = wp('b.py');
  const broken = new Set(['b.py']);
  const alone = { path: 'b.py', message: 'b.py broke', isAsked: true };

  it.each(['first', 'last', 'loads'] as const)(
    'thrown %s: every other file is as in a pass where nothing throws; the file has no answer at all',
    async (moment) => {
      const files = await extract(FOUR);
      const clean = resolved(await pass(files, {}));
      const outcome = resolved(await pass(files, { createLinks: throwing(broken, moment) }));
      expect(outcome.failedFiles).toEqual([alone]);
      expect(clean.failedFiles).toEqual([]);
      expect([...outcome.batches.keys()]).toEqual(['a.py', 'c.py', 'd.py']);
      for (const path of ['a.py', 'c.py', 'd.py']) {
        expect(fileOf(outcome, path)).toEqual(fileOf(clean, path));
        expect(outcome.reads?.get(wp(path))).toEqual(clean.reads?.get(wp(path)));
      }
      // The ground: c.py's links are there to lose.
      expect(lines(fileOf(outcome, 'c.py').resolved).filter((l) => l.includes(F))).toHaveLength(2);
      expect(outcome.files.get(B)?.resolved ?? []).toEqual([]);
      expect([outcome.dependents, outcome.cascade, outcome.deferred]).toEqual([[], [], []]);
    },
  );

  it('its reads are those it made before it threw', async () => {
    const files = await extract(FOUR);
    const readsOfB = async (moment: Moment): Promise<LookupQuery[]> => {
      const { reads } = resolved(await pass(files, { createLinks: throwing(broken, moment) }));
      return [...(reads?.get(B)?.values() ?? [])];
    };
    expect(await readsOfB('first')).toEqual([]);
    expect((await readsOfB('last')).some((q) => 'path' in q && q.path === 'a.py')).toBe(true);
  });

  it('its recording ends with it: a later read outside resolve() is still one nobody can be held to', async () => {
    const files = await extract({ 'a.py': FOUR['a.py'], 'b.py': FOUR['b.py'] });
    let definitions: DefinitionLookup | undefined;
    const createLinks = (): readonly Resolver[] => [
      {
        ...fake({ fail: 'resolve' }),
        async open(ws) {
          definitions = ws.definitions;
        },
        async close() {
          definitions?.isIndexed(wp('a.py'));
        },
      },
    ];
    const outcome = resolved(await pass(files, { createLinks }));
    expect(outcome.reads).toBeUndefined();
  });

  it('every file throwing is that many failed files, in path order, not a failed pass', async () => {
    const files = (await extract(FOUR)).toReversed();
    const all = Object.keys(FOUR);
    const outcome = resolved(await pass(files, { createLinks: throwing(new Set(all)) }));
    expect(outcome.failedFiles.map(({ path, message }) => [path, message])).toEqual(
      all.map((path) => [path, `${path} broke`]),
    );
    expect(outcome.batches.size).toBe(0);
  });

  /** FOUR resolved with b.py failing, then a pass with a.py saved as `text`; `asked`: who is asked. */
  async function second(
    text: string | undefined,
    o: Partial<Parameters<typeof runResolvePass>[1]> = {},
    now: ReadonlySet<string> = broken,
    held?: ReadIndex,
  ) {
    const files = await extract(FOUR);
    const first = resolved(await pass(files, { createLinks: throwing(broken) }));
    const saved = text === undefined ? [] : await extract({ 'a.py': text });
    const asked: string[] = [];
    const outcome = await pass(
      files.map((file) => saved.find(({ path }) => path === file.path) ?? file),
      {
        held: first.batches,
        resolve: new Set(saved.map(({ path }) => path)),
        failed: new Map([[B, { message: 'b.py broke' }]]),
        cascade: {
          index: held ?? new ReadIndex(first.reads),
          before: new Map(saved.map(({ path }) => [path, compactFile(byPath(files, path))])),
        },
        createLinks: throwing(now, 'last', asked),
        ...o,
      },
    );
    return { outcome, asked: [...new Set(asked)] };
  }

  it('a held failure no rule reaches is not asked, and stays named', async () => {
    const { outcome, asked } = await second(undefined);
    expect(asked).toEqual([]);
    expect(resolved(outcome).failedFiles).toEqual([{ ...alone, isAsked: false }]);
  });

  it('a save of a file it read asks it again, though no answer changed: c.py, which read the same, is left', async () => {
    const { outcome, asked } = await second('def f():\n    return 2\n\n\nf()\n');
    expect(asked).toEqual(['a.py', 'b.py']);
    expect(resolved(outcome).failedFiles).toEqual([alone]);
  });

  // Round two (review 8): pythonAliases names no file, so only the cascade can see its answer move.
  it('a read that names no file asks it again when the cascade says its answer may differ', async () => {
    const query: LookupQuery = { method: 'pythonAliases', name: 'K' };
    const held = new ReadIndex(new Map([[B, new Map([[queryKey(query), query]])]]));
    const { asked } = await second(`class K:\n    pass\n\n\n${FOUR['a.py']}`, {}, broken, held);
    expect(asked).toEqual(['a.py', 'b.py']);
  });

  it.each([
    ['its own save', { resolve: new Set([B]) }],
    ['a drain step it is stale in', { stale: new Set([B]) }],
  ])('%s asks it again; once it answers it is a file like any other', async (_what, o) => {
    const { outcome, asked } = await second(undefined, o, new Set());
    expect(asked).toEqual(['b.py']);
    expect(resolved(outcome).failedFiles).toEqual([]);
    expect(lines(fileOf(outcome, 'b.py').resolved).filter((l) => l.includes(F))).toHaveLength(2);
  });

  it('an attempt that fails spends the budget as one that answers does', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files, {}));
    const outcome = resolved(
      await pass(files, {
        held: first.batches,
        resolve: new Set(),
        stale: new Set([B, wp('c.py')]),
        cascade: { index: new ReadIndex(first.reads), before: new Map() },
        budget: { deadline: 0, now: () => 1, atLeast: 1 },
        createLinks: throwing(broken),
      }),
    );
    expect(outcome.failedFiles).toEqual([alone]);
    expect(outcome.deferred).toEqual(['c.py']);
  });

  // Post-implementation (sabotage: a saved file is none of the budget's `atLeast`).
  it('a saved file does not spend the budget', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files, {}));
    const outcome = resolved(
      await pass(files, {
        held: first.batches,
        resolve: new Set([wp('a.py')]),
        stale: new Set([B, wp('c.py')]),
        cascade: { index: new ReadIndex(first.reads), before: new Map() },
        budget: { deadline: 0, now: () => 1, atLeast: 1 },
      }),
    );
    expect([outcome.cascade, outcome.deferred]).toEqual([['b.py'], ['c.py']]);
  });

  it('a pass that fails whole does not name a held failure it would not have asked', async () => {
    const { outcome } = await second('def g():\n    return 1\n\n\ng()\n', breaking('open'));
    expect(unresolvedOf(outcome)).toEqual(['a.py', 'b.py', 'c.py']);
    const untouched = await second(undefined, breaking('open'));
    expect(unresolvedOf(untouched.outcome)).toEqual([]);
  });
});

// BMO-156 78b (controller decision 193 (4), C-EXTRACT and C-RESOLVE amended_by): a def nested in a
// METHOD is a definer with a name token, so a target-less definition at that token (where basedpyright
// lands) maps to its SYMBOL through the exact symbolAt and the edge is written. n.py row 1 is
// `    def inner():`, so `inner` starts at 1:8; the call `inner()` on row 4 is CALL:outer:0.
const NESTED_DEF = { 'n.py': 'def outer():\n    def inner():\n        pass\n\n    inner()\n' };
const atNestedInner = (ref: RefSite): Resolution =>
  ref.kind === 'call'
    ? {
        refId: ref.id,
        status: 'resolved',
        definition: { filePath: wp('n.py'), position: { row: 1, column: 8 } },
        resolvedBy: 'fake',
        confidence: 1,
      }
    : unresolved(ref, 'fake', 'no-definition');
// r2 (review 2-1): a nested class. Row 1 is `    class Local:`, so `Local` starts at 1:10.
const NESTED_CLASS = { 'n.py': 'def outer():\n    class Local:\n        pass\n\n    Local()\n' };
const atNestedLocal = (ref: RefSite): Resolution =>
  ref.kind === 'call'
    ? {
        refId: ref.id,
        status: 'resolved',
        definition: { filePath: wp('n.py'), position: { row: 1, column: 10 } },
        resolvedBy: 'fake',
        confidence: 1,
      }
    : unresolved(ref, 'fake', 'no-definition');

describe('runResolvePass: a checker landing on a nested def (BMO-156 78b)', () => {
  it('writes the CALLS edge to `outer().inner().`, the nested SYMBOL', async () => {
    const files = await extract(NESTED_DEF);
    const outcome = resolved(
      await pass(files, { createLinks: () => [fake({ answer: atNestedInner })] }),
    );
    expect(lines(fileOf(outcome, 'n.py').resolved)).toEqual([
      'CALLS file:n.py:CALL:outer:0 -> `n.py`/outer().inner(). {"status":"resolved","confidence":1,"resolvedBy":"fake"}',
    ]);
    expect(outcome.summary.report.droppedNoSymbol).toBe(0);
  });

  it('writes the CALLS edge to `outer().Local#`, a nested class (review 2-1)', async () => {
    const files = await extract(NESTED_CLASS);
    const outcome = resolved(
      await pass(files, { createLinks: () => [fake({ answer: atNestedLocal })] }),
    );
    expect(lines(fileOf(outcome, 'n.py').resolved)).toEqual([
      'CALLS file:n.py:CALL:outer:0 -> `n.py`/outer().Local# {"status":"resolved","confidence":1,"resolvedBy":"fake"}',
    ]);
  });

  // r2 (review 2-2), amended by decision 491 (BMO-257): python-path answers the boundLocally call from
  // the extractor's localFunction, and symbolNamed finds no module-level `inner` for m.py's import
  // (name-not-exported).
  // BMO-204: m.py's statement still loads n.py, an edge to its module SYMBOL, not to the nested def.
  it('python-path: the call links to the nested def (BMO-257, decision 491); an import of it gets no edge', async () => {
    const files = await extract({ ...NESTED_DEF, 'm.py': 'from n import inner\n' });
    const outcome = resolved(await pass(files, {}));
    expect([
      lines(fileOf(outcome, 'n.py').resolved),
      lines(fileOf(outcome, 'm.py').resolved),
    ]).toEqual([
      [
        'CALLS file:n.py:CALL:outer:0 -> `n.py`/outer().inner(). {"status":"resolved","confidence":0.9,"resolvedBy":"python-path"}',
      ],
      ['LOADS file:m.py:IMPORT:$root:0 -> `n.py`/ {}'],
    ]);
    expect(outcome.summary.report.reasonCount).toEqual({ 'name-not-exported': 1 });
  });
});

// Sprint 87 part 1 (controller decision 214 (a)): the TypeScript project configuration arrives as
// data in the links' options, beside sourceRoots (resolve-pass.ts, ResolvePassOptions.createLinks).
describe('the TypeScript project configuration reaches the links (sprint 87)', () => {
  it('createLinks gets the very tsProject given, beside sourceRoots; no tsProject key when none is given', async () => {
    const tsProject: TsProjectConfig = {
      tsconfigs: new Map([['', { kind: 'tsconfig', baseUrl: '' }]]),
      packageJsons: new Map(),
      workspacePackages: new Map([['w', 'packages/w']]),
    };
    const files = await extract({ 'src/pkg/m.py': 'x = 1\n' });
    const seen: ResolverOptions[] = [];
    const recording = (o: ResolverOptions): readonly Resolver[] => {
      seen.push(o);
      return realLinks(o);
    };
    resolved(await pass(files, { tsProject, createLinks: recording }));
    resolved(await pass(files, { createLinks: recording }));
    expect(seen.map((o) => o.sourceRoots)).toEqual([['src'], ['src']]);
    expect(seen[0]?.tsProject).toBe(tsProject);
    expect(seen.map((o) => Object.keys(o).toSorted())).toEqual([
      ['sourceRoots', 'tsProject'],
      ['sourceRoots'],
    ]);
  });
});

// ── U7.1.1 part 2 (controller decision 264): step 4's budget and the stale files. Expected values
// from step 4's rules by hand: set order is path order; a deferred file keeps its held batch. ──

/** a.py imports f from p.py, which re-exports it from q.py; z.py imports os (a ref site). */
const RE_EXPORT = {
  'a.py': 'from p import f\nf()\n',
  'p.py': 'from q import f\n',
  'q.py': 'def f():\n    pass\n\n\nf()\n',
  'z.py': 'import os\n',
};
/** q.py renames f: a.py and p.py read it (their cascade), z.py does not. */
const RENAMED_Q = { ...RE_EXPORT, 'q.py': 'def g():\n    pass\n\n\ng()\n' };
const BUDGET_GONE = { deadline: 0, now: () => 0, atLeast: 0 };

describe('runResolvePass: the budget (U7.1.1 part 2, decision 264)', () => {
  it('past the deadline every cascade file keeps its held batch, unasked, and is deferred in set order; the saved file is resolved', async () => {
    const { first, outcome, log } = await resave(RE_EXPORT, RENAMED_Q, ['q.py'], undefined, () => ({
      budget: BUDGET_GONE,
    }));
    expect(log).toEqual(['q.py call']);
    expect(outcome.deferred).toEqual(['a.py', 'p.py']);
    expect(outcome.cascade).toEqual([]);
    expect(outcome.dependents).toEqual([]);
    expect(outcome.batches.get(wp('a.py'))).toBe(first.batches.get(wp('a.py')));
    expect(outcome.batches.get(wp('p.py'))).toBe(first.batches.get(wp('p.py')));
    expect([...(outcome.reads?.keys() ?? ['none'])]).toEqual(['q.py']);
  });

  it('atLeast: that many cascade files are resolved whole before the clock may defer one', async () => {
    const { outcome, log } = await resave(RE_EXPORT, RENAMED_Q, ['q.py'], undefined, () => ({
      budget: { ...BUDGET_GONE, atLeast: 1 },
    }));
    expect(log).toEqual(['a.py import,call', 'q.py call']);
    expect(outcome.cascade).toEqual(['a.py']);
    expect(outcome.dependents).toEqual(['a.py']);
    expect(outcome.deferred).toEqual(['p.py']);
  });

  it('the clock is read before each cascade file: one started before the deadline is resolved whole, the next deferred', async () => {
    // The clock is the number of files the link has resolved so far: a.py starts at 0, p.py at 1.
    const { outcome, log } = await resave(RE_EXPORT, RENAMED_Q, ['q.py'], undefined, (seen) => ({
      budget: { deadline: 1, now: () => seen.length, atLeast: 0 },
    }));
    expect(log).toEqual(['a.py import,call', 'q.py call']);
    expect(outcome.cascade).toEqual(['a.py']);
    expect(outcome.deferred).toEqual(['p.py']);
    expect([...(outcome.reads?.keys() ?? ['none'])]).toEqual(['a.py', 'q.py']);
  });

  it('a deadline not reached defers nothing, and without a budget nothing is deferred', async () => {
    const late = await resave(RE_EXPORT, RENAMED_Q, ['q.py'], undefined, () => ({
      budget: { deadline: Number.MAX_SAFE_INTEGER, now: () => 0, atLeast: 0 },
    }));
    expect(late.outcome.cascade).toEqual(['a.py', 'p.py']);
    expect(late.outcome.dependents).toEqual(['a.py', 'p.py']);
    expect(late.outcome.deferred).toEqual([]);
    const none = await resave(RE_EXPORT, RENAMED_Q, ['q.py']);
    expect(none.outcome.deferred).toEqual([]);
    expect(none.log).toEqual(late.log);
  });

  it('never deferred: every file of an index pass, a file `resolve` names, a file `held` has no batch for', async () => {
    const files = await extract(RE_EXPORT);
    const log: string[] = [];
    const index = resolved(
      await pass(files, { budget: BUDGET_GONE, createLinks: recordingLinks(log) }),
    );
    expect(index.deferred).toEqual([]);
    expect(log).toEqual(['a.py import,call', 'p.py import', 'q.py call', 'z.py import']);
    const unheld = resolved(
      await pass(files, {
        held: new Map(),
        resolve: new Set([wp('q.py')]),
        cascade: { index: new ReadIndex(), before: new Map() },
        budget: BUDGET_GONE,
      }),
    );
    expect(unheld.deferred).toEqual([]);
    expect(unheld.dependents).toEqual(['a.py', 'p.py', 'z.py']);
  });

  it('without `cascade` (a configuration change) every held file may be deferred, but one with no ref site is resolved', async () => {
    const tree = { ...RE_EXPORT, 'n.py': 'x = 1\n' };
    const files = await extract(tree);
    const first = resolved(await pass(files, {}));
    const log: string[] = [];
    const outcome = resolved(
      await pass(files, {
        held: first.batches,
        resolve: new Set(),
        createLinks: recordingLinks(log),
        budget: BUDGET_GONE,
      }),
    );
    expect(log).toEqual([]);
    expect(outcome.deferred).toEqual(['a.py', 'p.py', 'q.py', 'z.py']);
    expect(outcome.cascade).toEqual(['n.py']);
    expect(outcome.dependents).toEqual([]);
  });

  it('`stale` names held files resolved whole though no answer they read changed; past the deadline they are deferred like any', async () => {
    const files = await extract(RE_EXPORT);
    const first = resolved(await pass(files, {}));
    if (first.reads === undefined) throw new Error('the first pass recorded no reads');
    const again = (budget?: { deadline: number; now: () => number; atLeast: number }) => {
      const log: string[] = [];
      const run = pass(files, {
        held: first.batches,
        resolve: new Set(),
        createLinks: recordingLinks(log),
        cascade: { index: new ReadIndex(first.reads), before: new Map() },
        stale: new Set([wp('p.py'), wp('z.py')]),
        ...(budget === undefined ? {} : { budget }),
      });
      return run.then((outcome) => ({ outcome: resolved(outcome), log }));
    };
    const whole = await again();
    expect(whole.log).toEqual(['p.py import', 'z.py import']);
    expect(whole.outcome.cascade).toEqual(['p.py', 'z.py']);
    expect(whole.outcome.dependents).toEqual([]);
    expect(whole.outcome.deferred).toEqual([]);
    const cut = await again({ ...BUDGET_GONE, atLeast: 1 });
    expect(cut.log).toEqual(['p.py import']);
    expect(cut.outcome.cascade).toEqual(['p.py']);
    expect(cut.outcome.deferred).toEqual(['z.py']);
    expect(cut.outcome.batches.get(wp('z.py'))).toBe(first.batches.get(wp('z.py')));
  });
});

// Sprint 89c (controller decisions 270 Q4, 272, 273): through the real extractor and python-path, a
// TYPE_DECL's base carrier and an IMPORT's target_symbol reach the resolved file's nodes. Rung 13's
// main.py (fixtures/ladder/13-inherits): `from base import Shape`, `class Square(Shape)`,
// `class Tile(Square, metaclass=type)`. Its golden INHERITS_FROM lines are Square -> base.py's Shape
// and Tile -> main.py's Square, and its IMPORTS line the import's Shape, so each list's one entry
// names that SYMBOL. Plus `class Odd(Ghost, Shape)`: Ghost is bound nowhere, so it writes no edge.
const RUNG_13 = {
  'base.py': 'class Shape:\n    pass\n',
  'main.py': [
    'from base import Shape',
    '',
    '',
    'class Square(Shape):',
    '    pass',
    '',
    '',
    'class Tile(Square, metaclass=type):',
    '    pass',
    '',
    '',
    'class Odd(Ghost, Shape):',
    '    pass',
    '',
  ].join('\n'),
};

describe('runResolvePass: the base carrier and target_symbol on the resolved nodes (decisions 272, 273)', () => {
  it('each TYPE_DECL with a base site carries four lists naming its INHERITS_FROM targets; the IMPORT its target', async () => {
    const files = await extract(RUNG_13);
    const main = fileOf(resolved(await pass(files, {})), 'main.py');
    const props = (id: string) => main.file.nodes.find((n) => n.id === id)?.properties ?? {};
    const SHAPE = '`base.py`/Shape#';
    const SQUARE = '`main.py`/Square#';
    expect(props('file:main.py:TYPE_DECL:Square')['base_target_symbol']).toEqual([SHAPE]);
    expect(props('file:main.py:TYPE_DECL:Tile')['base_target_symbol']).toEqual([SQUARE]);
    expect(props('file:main.py:TYPE_DECL:Odd')['base_target_symbol']).toEqual(['', SHAPE]);
    expect(props('file:main.py:IMPORT:$root:0')['target_symbol']).toEqual([SHAPE]);
    expect(lines(main.resolved).filter((l) => l.startsWith('INHERITS_FROM'))).toEqual(
      [
        `INHERITS_FROM file:main.py:TYPE_DECL:Odd -> ${SHAPE} {"relation":"extends"}`,
        `INHERITS_FROM file:main.py:TYPE_DECL:Square -> ${SHAPE} {"relation":"extends"}`,
        `INHERITS_FROM file:main.py:TYPE_DECL:Tile -> ${SQUARE} {"relation":"extends"}`,
      ].toSorted(),
    );
    for (const cls of ['Square', 'Tile', 'Odd']) {
      const p = props(`file:main.py:TYPE_DECL:${cls}`);
      const n = Array.isArray(p['base_names']) ? p['base_names'].length : -1;
      // Each list as long as base_names; an edge-writing entry is resolved or external, and has no
      // module; Ghost's entry is unresolved.
      for (const key of [
        'base_resolution_status',
        'base_resolution_reason',
        'base_target_symbol',
        'base_target_module',
      ]) {
        expect([cls, key, Array.isArray(p[key]) ? p[key].length : -1]).toEqual([cls, key, n]);
      }
    }
    expect(props('file:main.py:TYPE_DECL:Odd')['base_resolution_status']).toEqual([
      'unresolved',
      'resolved',
    ]);
    expect(props('file:main.py:TYPE_DECL:Odd')['base_target_module']).toEqual(['', '']);
    expect(props('file:main.py:TYPE_DECL:Odd')['base_names']).toEqual(['Ghost', 'Shape']);
    expect(props('file:main.py:TYPE_DECL:Tile')['bases_complete']).toBe(true);
    // base.py's Shape has no base site: base_names [], and no resolve list.
    const shape = fileOf(resolved(await pass(files, {})), 'base.py').file.nodes.find(
      (n) => n.label === 'TYPE_DECL',
    )?.properties;
    expect([
      shape?.['base_names'],
      shape?.['bases_complete'],
      shape?.['base_target_symbol'],
    ]).toEqual([[], true, undefined]);
  });
});

// Post-implementation (BMO-204 sabotage gaps). Step 4 notes `hasSymbol` of each loaded file's module
// fqn other than the file itself, after the answers' notes; sameBatch compares `loads` key by key, each
// with the same files in the same order. A link whose `loads` answer the test sets: the real links
// cannot change loads while every answer stays the same.
const loading = (answer: { files: readonly string[] }): Resolver => ({
  ...fake(),
  loads: async (_filePath, questions) =>
    new Map(questions.map((question) => [question.id, answer.files.map(wp)])),
});
const importOf = (files: readonly ExtractedFile[]): string =>
  byPath(files, 'app.py').nodes.find((n) => n.label === 'IMPORT')?.id ?? 'no IMPORT';

describe('runResolvePass: the notes for loads and sameBatch over loads (BMO-204)', () => {
  const FILES = { 'a.py': 'x = 1\n', 'b.py': 'y = 1\n', 'c.py': 'z = 1\n', 'app.py': 'import a\n' };

  it("notes hasSymbol of each loaded file's module, in list order, never the file's own", async () => {
    const files = await extract(FILES);
    const answer = { files: ['app.py', 'b.py', 'a.py'] };
    const outcome = resolved(await pass(files, { createLinks: () => [loading(answer)] }));
    expect(outcome.batches.get(wp('app.py'))?.loads).toEqual({
      [importOf(files)]: ['app.py', 'b.py', 'a.py'],
    });
    expect([...(outcome.reads?.get(wp('app.py'))?.values() ?? [])]).toEqual<LookupQuery[]>([
      { method: 'hasSymbol', fqn: '`b.py`/' },
      { method: 'hasSymbol', fqn: '`a.py`/' },
    ]);
  });

  /** A first pass whose link loads `before`, then app.py stale with its link loading `after`. */
  async function stale(before: readonly string[], after: readonly string[]) {
    const files = await extract(FILES);
    const answer = { files: before };
    const createLinks = (): readonly Resolver[] => [loading(answer)];
    const first = resolved(await pass(files, { createLinks }));
    if (first.reads === undefined) throw new Error('the first pass recorded no reads');
    answer.files = after;
    const second = resolved(
      await pass(files, {
        createLinks,
        held: first.batches,
        resolve: new Set(),
        cascade: { index: new ReadIndex(first.reads), before: new Map() },
        stale: new Set([wp('app.py')]),
      }),
    );
    return { first, second, files };
  }

  it('the same loads: no dependent, the held batch kept', async () => {
    const { first, second } = await stale(['a.py', 'b.py'], ['a.py', 'b.py']);
    expect(second.dependents).toEqual([]);
    expect(second.batches.get(wp('app.py'))).toBe(first.batches.get(wp('app.py')));
  });

  it.each([
    ['fewer files, the held list beginning with them', ['a.py']],
    ['as many files, another one', ['a.py', 'c.py']],
    ['no files, so no key', []],
  ])('other loads (%s): a dependent, with the new batch', async (_what, after) => {
    const { second, files } = await stale(['a.py', 'b.py'], after);
    expect(second.dependents).toEqual(['app.py']);
    expect(second.batches.get(wp('app.py'))?.loads).toEqual(
      after.length === 0 ? {} : { [importOf(files)]: after },
    );
  });
});

/** Whether `f` of app/store.py is linked to the `g` of the module beside it. */
const callsRows = (outcome: ResolvePassOutcome): boolean =>
  fileOf(outcome, 'app/store.py').resolved.some(
    (e) => e.type === 'CALLS' && e.to.key === '`app/rows.py`/g().',
  );

// Loop 15 item 3: step 2's besideScripts, step 3's option and step 4's CASCADE. `python app/main.py` puts
// `app` first on sys.path, though `app` is a package.
describe('runResolvePass: the modules beside a script', () => {
  const GUARD = "if __name__ == '__main__':\n    f()\n";
  const FILES = {
    'app/__init__.py': '',
    'app/main.py': `from store import f\n${GUARD}`,
    'app/store.py': 'def f():\n    pass\n',
    'z.py': 'import os\n',
  };
  const NOT_RUN = { ...FILES, 'app/main.py': 'from store import f\nf()\n' };
  const STORE = '`app/store.py`/f().';

  it.each<readonly ['auto' | readonly string[]]>([['auto'], [[]]])(
    'python-path gets them, sourceRoots %j, and the import, the call and the load link',
    async (sourceRoots) => {
      const files = await extract(FILES);
      const seen: ResolverOptions[] = [];
      const createLinks = (o: ResolverOptions): readonly Resolver[] => {
        seen.push(o);
        return realLinks(o);
      };
      const outcome = resolved(
        await pass(files, {
          sourceRoots: sourceRoots === 'auto' ? sourceRoots : sourceRoots.map(wp),
          createLinks,
        }),
      );
      expect(seen).toEqual([
        {
          sourceRoots: [],
          besideScripts: new Map([['app/main.py', new Map([['store', 'app/store.py']])]]),
        },
      ]);
      expect(
        fileOf(outcome, 'app/main.py')
          .resolved.map((e) => `${e.type} ${e.to.key}`)
          .toSorted(),
      ).toEqual([`CALLS ${STORE}`, `IMPORTS ${STORE}`, 'LOADS `app/store.py`/']);
    },
  );

  it('no besideScripts key when no script reads one', async () => {
    const files = await extract(NOT_RUN);
    const keys: string[][] = [];
    const createLinks = (o: ResolverOptions): readonly Resolver[] => {
      keys.push(Object.keys(o));
      return realLinks(o);
    };
    const outcome = resolved(await pass(files, { createLinks }));
    expect(keys).toEqual([['sourceRoots']]);
    expect(fileOf(outcome, 'app/main.py').resolved.filter((e) => e.type === 'IMPORTS')).toEqual([]);
  });

  const linked = (outcome: ResolvePassOutcome): boolean =>
    fileOf(outcome, 'app/main.py').resolved.some((e) => e.type === 'CALLS' && e.to.key === STORE);

  // A file that a script reads reads its own neighbours too, and no recorded query of it says so.
  const MORE = {
    'app/store.py': 'from rows import g\ndef f():\n    g()\n',
    'app/rows.py': 'def g():\n    pass\n',
  };
  it.each<readonly ['auto' | readonly WorkspacePath[]]>([['auto'], [[]]])(
    'a save that makes the file a script, or ends it, resolves what it reaches, sourceRoots %j',
    async (sourceRoots) => {
      const save = (before: object, after: object) =>
        resave(
          { ...before, ...MORE },
          { ...after, ...MORE },
          ['app/main.py'],
          undefined,
          () => ({ sourceRoots }),
          { sourceRoots },
        );
      const made = await save(NOT_RUN, FILES);
      expect([linked(made.first), callsRows(made.first)]).toEqual([false, false]);
      expect([linked(made.outcome), callsRows(made.outcome)]).toEqual([true, true]);
      const ended = await save(FILES, NOT_RUN);
      expect([linked(ended.first), callsRows(ended.first)]).toEqual([true, true]);
      expect([linked(ended.outcome), callsRows(ended.outcome)]).toEqual([false, false]);
    },
  );

  it('so does a save that changes what a script reads, and no more than that', async () => {
    const other = { ...FILES, 'app/main.py': `import os\n${GUARD}` };
    const reads = await resave({ ...other, ...MORE }, { ...FILES, ...MORE }, ['app/main.py']);
    expect([callsRows(reads.first), callsRows(reads.outcome)]).toEqual([false, true]);
    const stops = await resave({ ...FILES, ...MORE }, { ...other, ...MORE }, ['app/main.py']);
    expect([callsRows(stops.first), callsRows(stops.outcome)]).toEqual([true, false]);
  });

  it('the module beside it arrives, or goes', async () => {
    const { 'app/store.py': _store, ...without } = FILES;
    const arrived = await resave(without, FILES, ['app/store.py']);
    expect([linked(arrived.first), linked(arrived.outcome)]).toEqual([false, true]);
    const gone = await resave(FILES, without, ['app/store.py']);
    expect([linked(gone.first), linked(gone.outcome)]).toEqual([true, false]);
  });

  it('a save that moves none of it resolves no other file', async () => {
    const after = { ...FILES, 'app/main.py': `${FILES['app/main.py']}\n\nX = 1\n` };
    const { log, outcome } = await resave(FILES, after, ['app/main.py']);
    expect([...new Set(log.map((line) => line.split(' ')[0]))]).toEqual(['app/main.py']);
    expect(outcome.cascade).toEqual([]);
    expect(linked(outcome)).toBe(true);
  });
});
