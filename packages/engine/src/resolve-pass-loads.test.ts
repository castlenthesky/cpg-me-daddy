// The resolve pass asks Resolver.loads (BMO-204, controller decisions 354 and 354a). Expected values
// are written from resolve-pass.ts's step 4 (module questions from the import sites and the site-less
// IMPORTs, asked inside the recording, sameBatch comparing `loads`), apply.ts's LOADS paragraph and
// python-path's and ts-path's `loads` docs, over files the real extractor parses (controller decision
// 125), never from running the code. CPython: `from pkg import f` runs pkg/__init__.py; `import
// pkg.impl` runs pkg/__init__.py then pkg/impl.py; a package's own `from .impl import f` runs
// pkg/impl.py alone (its own package is already running).
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtractedFile } from '@cpg/extract';
import { createExtractor } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  NullResolver,
  PythonPathResolver,
  TsPathResolver,
  unresolved,
  type RefSite,
  type Resolver,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { importsModuleEdges, indexGraph } from './analyze/graph';
import { ReadIndex } from './cascade';
import { createCodeTier } from './code-tier';
import { createEngine } from './engine';
import { compactFile } from './held-files';
import { runResolvePass, type ResolvePassOutcome, type ResolverOptions } from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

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

const pyLinks = (o: ResolverOptions): readonly Resolver[] => [
  new PythonPathResolver(o),
  new NullResolver(),
];
const tsLinks = (o: ResolverOptions): readonly Resolver[] => [
  new TsPathResolver(o),
  new NullResolver(),
];
/** A checker in front (decision 354a Q1): no `loads`, every site answered external, so python-path never sees one. */
const checker: Resolver = {
  id: 'checker',
  precision: 'checker',
  capabilities: {
    extensions: ['.py'],
    kinds: ['import', 'call'],
    host: 'headless',
    maxConcurrentFiles: 1,
  },
  open: async () => {},
  fileChanged: async () => {},
  resolve: async (filePath, refs: readonly RefSite[]) => ({
    resolutions: refs.map((ref) => ({
      ...unresolved(ref, 'checker', 'no-definition'),
      status: 'external' as const,
      confidence: 1,
    })),
    diagnostics: {
      resolverId: 'checker',
      filePath,
      siteCount: refs.length,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    },
  }),
  status: () => ({ resolverId: 'checker', state: 'ready', restarts: 0 }),
  close: async () => {},
};
const checkerFirst = (o: ResolverOptions): readonly Resolver[] => [checker, ...pyLinks(o)];

const pass = (
  files: Parameters<typeof runResolvePass>[0],
  o: Partial<Parameters<typeof runResolvePass>[1]> = {},
) => runResolvePass(files, { rootPath: '/ws', sourceRoots: 'auto', createLinks: pyLinks, ...o });

function resolved(outcome: ResolvePassOutcome) {
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return outcome;
}

/** `<file>:<row of its IMPORT> -> <loaded file>` for every LOADS edge of every file, sorted. */
function loadsLines(outcome: ResolvePassOutcome, files: readonly ExtractedFile[]): string[] {
  const where = new Map<string, string>();
  for (const f of files) {
    for (const n of f.nodes)
      if (n.label === 'IMPORT') where.set(n.id, `${f.path}:${String(n.range.startRow)}`);
  }
  const out: string[] = [];
  for (const file of resolved(outcome).files.values()) {
    for (const e of file.resolved) {
      if (e.type !== 'LOADS') continue;
      expect([e.from.label, e.to.label, e.to.by]).toEqual(['IMPORT', 'SYMBOL', 'fqn']);
      out.push(`${where.get(e.from.key) ?? e.from.key} -> ${e.to.key}`);
    }
  }
  return out.toSorted();
}

const PKG = {
  'pkg/__init__.py': 'from .impl import f\n',
  'pkg/impl.py': 'def f():\n    pass\n',
  'app.py': 'from pkg import f\nimport pkg.impl\n',
  'tool.py': 'def g():\n    import pkg.impl\n',
};
const PKG_LOADS = [
  'app.py:0 -> `pkg/__init__.py`/',
  'app.py:1 -> `pkg/__init__.py`/',
  'app.py:1 -> `pkg/impl.py`/',
  'pkg/__init__.py:0 -> `pkg/impl.py`/',
  'tool.py:1 -> `pkg/__init__.py`/',
  'tool.py:1 -> `pkg/impl.py`/',
].toSorted();

describe('runResolvePass: LOADS (decision 354a)', () => {
  it('each import statement loads its package __init__s and module; a package import of its own submodule loads the submodule alone; a function-level import too', async () => {
    const files = await extract(PKG);
    expect(loadsLines(await pass(files), files)).toEqual(PKG_LOADS);
  });

  it('a checker link in front that answers every site changes no LOADS (Q1: asked through the chain, whatever link answered)', async () => {
    const files = await extract(PKG);
    expect(loadsLines(await pass(files, { createLinks: checkerFirst }), files)).toEqual(PKG_LOADS);
  });

  it('the batch carries loads by IMPORT id; a file with no import question has no loads key', async () => {
    const files = await extract(PKG);
    const { batches } = resolved(await pass(files));
    const app = files.find((f) => f.path === 'app.py');
    const ids = app?.nodes.filter((n) => n.label === 'IMPORT').map((n) => n.id) ?? [];
    expect(batches.get(wp('app.py'))?.loads).toEqual({
      [ids[0] ?? '']: ['pkg/__init__.py'],
      [ids[1] ?? '']: ['pkg/__init__.py', 'pkg/impl.py'],
    });
    expect(batches.get(wp('pkg/impl.py'))).not.toHaveProperty('loads');
  });

  // Round two (review): one IMPORT, two sites. sub's question loads the package and pkg/sub.py, f's
  // the package alone: the IMPORT's entry is the union in question order, without repeats.
  it("a statement's sites share one entry: the union of their answers, without repeats", async () => {
    const files = await extract({
      'pkg/__init__.py': 'def f():\n    pass\n',
      'pkg/sub.py': 'x = 1\n',
      'app.py': 'from pkg import sub, f\n',
    });
    const { batches } = resolved(await pass(files));
    const app = files.find((f) => f.path === 'app.py');
    const [id = ''] = app?.nodes.filter((n) => n.label === 'IMPORT').map((n) => n.id) ?? [];
    expect(app?.refSites.filter((r) => r.nodeId === id)).toHaveLength(2);
    expect(batches.get(wp('app.py'))?.loads).toEqual({ [id]: ['pkg/__init__.py', 'pkg/sub.py'] });
  });

  // Round two (review): a question answered `[]` (not indexed, or external) gives its IMPORT no key;
  // a file whose every answer is empty still asked, so its batch has `loads`, with no key.
  it('an import that loads nothing has no key; a file whose imports all load nothing has loads {}', async () => {
    const files = await extract({
      'util.py': 'def h():\n    pass\n',
      'app.py': 'import os\nfrom util import h\nimport nowhere\n',
      'ext.py': 'import os\n',
    });
    const { batches } = resolved(await pass(files));
    const app = files.find((f) => f.path === 'app.py');
    const ids = app?.nodes.filter((n) => n.label === 'IMPORT').map((n) => n.id) ?? [];
    expect(ids).toHaveLength(3);
    expect(batches.get(wp('app.py'))?.loads).toEqual({ [ids[1] ?? '']: ['util.py'] });
    expect(batches.get(wp('ext.py'))).toHaveProperty('loads', {});
  });

  it('a TypeScript side-effect import (no site, Q3) loads its module', async () => {
    const files = await extract({
      'web/main.ts': "import './polyfill';\nimport { x } from './util';\nexport const y = x;\n",
      'web/polyfill.ts': 'export const p = 1;\n',
      'web/util.ts': 'export const x = 1;\n',
    });
    expect(loadsLines(await pass(files, { createLinks: tsLinks }), files)).toEqual([
      'web/main.ts:0 -> `web/polyfill.ts`/',
      'web/main.ts:1 -> `web/util.ts`/',
    ]);
  });
});

/** A first pass over `before`, then a pass over `after` with `changed` saved (created, changed or deleted). */
async function across(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  changed: string,
) {
  const old = await extract(before);
  const first = resolved(await pass(old));
  if (first.reads === undefined) throw new Error('the first pass recorded no reads');
  const now = await extract(after);
  const files = now.map((f) =>
    before[f.path] === after[f.path] ? (old.find((o) => o.path === f.path) ?? f) : f,
  );
  const was = old.find((f) => f.path === changed);
  const second = resolved(
    await pass(files, {
      held: first.batches,
      resolve: new Set([wp(changed)]),
      cascade: {
        index: new ReadIndex(first.reads),
        before: new Map([[wp(changed), was === undefined ? undefined : compactFile(was)]]),
      },
    }),
  );
  return { first, second, files };
}

describe('runResolvePass: the cascade sees a package file appear and go (U7.1.1, C-RESOLVE INV-27)', () => {
  const NS = { 'ns/mod.py': 'def f():\n    pass\n', 'app.py': 'from ns.mod import f\n' };
  const WITH_INIT = { ...NS, 'ns/__init__.py': '' };

  it('ns/__init__.py created: app.py, its answers the same, is resolved whole and a dependent for its loads alone', async () => {
    const { first, second, files } = await across(NS, WITH_INIT, 'ns/__init__.py');
    expect(second.cascade).toContain('app.py');
    expect(second.dependents).toContain('app.py');
    expect(second.batches.get(wp('app.py'))?.resolutions).toEqual(
      first.batches.get(wp('app.py'))?.resolutions,
    );
    expect(loadsLines(second, files).filter((l) => l.startsWith('app.py'))).toEqual([
      'app.py:0 -> `ns/__init__.py`/',
      'app.py:0 -> `ns/mod.py`/',
    ]);
  });

  it('ns/__init__.py deleted: app.py is a dependent, and loads ns/mod.py alone', async () => {
    const { second, files } = await across(WITH_INIT, NS, 'ns/__init__.py');
    expect(second.dependents).toContain('app.py');
    expect(loadsLines(second, files).filter((l) => l.startsWith('app.py'))).toEqual([
      'app.py:0 -> `ns/mod.py`/',
    ]);
  });

  it('a stale file whose answers and loads are the same is resolved whole but is no dependent, and keeps its held batch', async () => {
    const files = await extract(WITH_INIT);
    const first = resolved(await pass(files));
    if (first.reads === undefined) throw new Error('the first pass recorded no reads');
    const second = resolved(
      await pass(files, {
        held: first.batches,
        resolve: new Set(),
        cascade: { index: new ReadIndex(first.reads), before: new Map() },
        stale: new Set([wp('app.py')]),
      }),
    );
    expect(second.cascade).toContain('app.py');
    expect(second.dependents).toEqual([]);
    expect(second.batches.get(wp('app.py'))).toBe(first.batches.get(wp('app.py')));
  });
});

// BMO-221 (decisions 366, 377 Q1): indexed end to end — a dynamic import() of an indexed TS module
// gets a LOADS edge to the target's own SYMBOL and joins importsModuleEdges under both loads and wholeModule.
describe('index end to end: dynamic import() LOADS and module graph (BMO-221)', () => {
  it("a.ts arrow METHOD load importing './b' gets LOADS to b.ts's SYMBOL and module edges under loads and wholeModule", async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-dyn-loads-'));
    try {
      await writeFile(join(root, 'a.ts'), "export const load = () => import('./b');\n");
      await writeFile(join(root, 'b.ts'), 'export const y = 1;\n');
      const engine = createEngine({
        version: '0',
        consumers: { inspect: false, store: 'memory', vscode: false },
      });
      const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
      try {
        const config = { root };
        await engine.index(
          { config, session, resumeFrom: null },
          () => {},
          new AbortController().signal,
        );
        const payload = await engine.inspect(session, config);
        const impId = 'file:a.ts:IMPORT:load:0';
        const modA = 'file:a.ts:MODULE:$root';
        const modB = 'file:b.ts:MODULE:$root';
        const loads = payload.edges
          .filter((e) => e.type === 'LOADS' && e.source === impId)
          .map((e) => e.target);
        expect(loads).toStrictEqual(['`b.ts`/']);
        const index = indexGraph(payload);
        const wantEdge = [{ from: modA, to: modB, via: impId }];
        expect(importsModuleEdges(index, 'any', { loads: true }).edges).toStrictEqual(wantEdge);
        expect(importsModuleEdges(index, 'any', { wholeModule: true }).edges).toStrictEqual(
          wantEdge,
        );
      } finally {
        await session.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}, 60_000);
