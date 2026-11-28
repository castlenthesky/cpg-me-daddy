// The engine's resolve pass (U6c.2a, BMO-50). Expected values come from the stub's doc comment, from
// python-path.ts's rules applied by hand to the source text (decisions 129, 132: a METHOD's call bound
// through a $root import is rule 3, confidence 0.8; a same-file definition rule 2, 0.9; a builtin rule
// 4, external/builtin, 1), from controller decisions 121 (restarts), 123 (one CALLS edge per pair)
// and 131 (auto source roots), and from the extractor's own output for the input files (the pass's
// input, never its result). Nothing is captured from running the pass.

import { createHash } from 'node:crypto';
import type { EdgeElement, ExtractedFile } from '@cpg/extract';
import { createExtractor } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  NullResolver,
  PythonPathResolver,
  unresolved,
  type PythonPathOptions,
  type RefSite,
  type ResolveBatch,
  type Resolver,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { createCodeTier } from './code-tier';
import { autoSourceRoots, runResolvePass, type ResolvePassOutcome } from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

/** The extractor's output for each file, in the order given (the pass's input). */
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
        language: 'python',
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
    ]);
    expect(fileOf(outcome, 'util.py').resolved).toEqual([]);
  });

  it("the caller's file carries one copy of the definer's SYMBOL; the definer's file is unchanged", async () => {
    const files = await extract(RUNG_06);
    const main = byPath(files, 'main.py');
    const util = byPath(files, 'util.py');
    const helperSymbol = util.symbols.find((s) => s.fqn === HELPER);
    if (helperSymbol === undefined) throw new Error('the extractor gave util.py no helper SYMBOL');
    // Not vacuous: main.py does not mint it itself.
    expect(main.symbols.map((s) => s.fqn)).not.toContain(HELPER);

    const outcome = await pass(files, {});
    // Two edges target it; it is carried once, after main.py's own symbols.
    expect(fileOf(outcome, 'main.py').file).toEqual({
      ...main,
      symbols: [...main.symbols, helperSymbol],
    });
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
    expect(fileOf(outcome, 'main.py').file.symbols).toEqual([
      ...main.symbols,
      symbolOf(util, HELPER),
      symbolOf(aux, '`aux.py`/thing().'),
    ]);
  });

  it('the set order decides, not the order the files arrive in', async () => {
    const files = (await extract(RUNG_06)).toReversed();
    const outcome = await pass(files, {});
    expect([...resolved(outcome).files.keys()]).toEqual(['main.py', 'util.py']);
    expect([...resolved(outcome).batches.keys()]).toEqual(['main.py', 'util.py']);
  });

  it("decision 123: the resolver's CALLS replaces the extractor's for the same pair", async () => {
    const files = await extract({ 'g.py': 'def g():\n    pass\n\n\ng()\nlen([])\n' });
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

  it('decision 123: an extractor CALLS whose pair the resolver does not name stays as it is', async () => {
    // `len` is bound by the import, so python-path answers m.py's len (rule 3); the extractor's
    // builtin guess names another pair, and stays.
    const files = await extract({
      'm.py': 'def len(x):\n    pass\n',
      'x.py': 'from m import len\nlen([])\n',
    });
    const x = byPath(files, 'x.py');
    const entry = fileOf(await pass(files, {}), 'x.py');
    expect(entry.file.edges).toEqual(x.edges);
    expect(lines(entry.resolved)).toEqual([
      'CALLS file:x.py:CALL:$root:0 -> `m.py`/len(). {"status":"resolved","confidence":0.8,"resolvedBy":"python-path"}',
      'IMPORTS file:x.py:IMPORT:$root:0 -> `m.py`/len(). {"status":"resolved"}',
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
      targets: ['`app/src/pkg/__init__.py`/f().', '`svc/src/ns/mod.py`/g().'],
    });
  });

  it('a list is used as given: [] finds neither, one root finds its own', async () => {
    expect(await withRoots([])).toEqual({ seen: [[]], targets: [] });
    expect(await withRoots(['svc/src'])).toEqual({
      seen: [['svc/src']],
      targets: ['`svc/src/ns/mod.py`/g().'],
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
        resolutions: refs.map((r) => unresolved(r, 'fake', 'no-definition')),
        diagnostics: {
          resolverId: 'fake',
          filePath,
          siteCount: refs.length,
          backend: o.batchBackend ?? (degraded ? 'degraded' : 'ready'),
          degraded,
          elapsedMs: 0,
          timedOutSites: 0,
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

  it('only the files named in `resolve` are resolved; the rest reuse their held batch', async () => {
    const files = await extract(TWO);
    const first = resolved(await pass(files, {}));
    const heldB = first.batches.get(wp('b.py'));
    if (heldB === undefined) throw new Error('no batch for b.py');
    // A held batch that says something python-path never would: it must be the one applied.
    const odd: ResolveBatch = {
      ...heldB,
      resolutions: heldB.resolutions.map((r) => ({ ...r, status: 'dynamic', confidence: 0 })),
    };
    const heldA = first.batches.get(wp('a.py'));
    if (heldA === undefined) throw new Error('no batch for a.py');
    const oddA: ResolveBatch = {
      ...heldA,
      resolutions: heldA.resolutions.map((r) => ({ ...r, status: 'dynamic', confidence: 0 })),
    };
    const log: string[] = [];
    // Review r2-1: a.py is both held and named: `resolve` wins, so its held batch is not reused.
    const again = resolved(
      await pass(files, {
        held: new Map([
          [wp('a.py'), oddA],
          [wp('b.py'), odd],
        ]),
        resolve: new Set([wp('a.py')]),
        createLinks: (o) => [fake({ log }), ...realLinks(o)],
      }),
    );
    expect(log.filter((l) => l.startsWith('resolve'))).toEqual(['resolve a.py']);
    expect(again.batches.get(wp('b.py'))).toBe(odd);
    expect(again.batches.get(wp('a.py'))).not.toBe(oddA);
    // b.py's two sites (import, call) are dynamic now; a.py's call is resolved afresh.
    expect(again.summary.report.statusCount).toMatchObject({
      import: { dynamic: 1 },
      call: { resolved: 1, dynamic: 1 },
    });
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

describe('runResolvePass: the summary (controller decision 121, INV-25)', () => {
  it('report from applyResolutions, restarts and backend from status(), edge counts by type', async () => {
    const files = await extract({
      'base.py': 'class Shape:\n    pass\n',
      'main.py':
        'from base import Shape\n\n\nclass Square(Shape):\n    pass\n\n\nclass Tile(Square, metaclass=type):\n    pass\n',
    });
    const outcome = resolved(await pass(files, {}));
    // rung 13's [resolution]: one IMPORTS, two INHERITS_FROM, no CALLS
    expect(outcome.summary.edgeCounts).toEqual({ CALLS: 0, IMPORTS: 1, INHERITS_FROM: 2 });
    expect(outcome.summary.backend).toBe('ready');
    expect(outcome.summary.degradedFiles).toEqual([]);
    expect(outcome.summary.report).toMatchObject({
      siteCount: { import: 1, base: 2, call: 0 },
      edgeCount: 3,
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
  it.each(['open', 'resolve', 'status'] as const)(
    "a link whose %s throws: failed with the error's message, and close still runs once",
    async (at) => {
      const log: string[] = [];
      const outcome = await pass(await extract(TWO), {
        createLinks: () => [fake({ log, fail: at })],
      });
      expect(outcome).toEqual({ kind: 'failed', message: `${at} broke` });
      expect(log.filter((l) => l === 'close')).toEqual(['close']);
    },
  );

  it('a link whose close throws: failed', async () => {
    const outcome = await pass(await extract(TWO), {
      createLinks: () => [fake({ fail: 'close' })],
    });
    expect(outcome).toEqual({ kind: 'failed', message: 'close broke' });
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
  });

  it('two files with one path: failed, naming it', async () => {
    const [a] = await extract({ 'a.py': 'x = 1\n' });
    if (a === undefined) throw new Error('no file');
    const outcome = await pass([a, { ...a }], {});
    expect(outcome).toEqual({ kind: 'failed', message: 'duplicate paths: a.py' });
  });
});
