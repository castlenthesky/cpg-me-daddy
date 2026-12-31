// Loop 15 decisions 676 and 677 (sprint 15A): `resolve.python.checker: fill` in an index pass. When ty is
// looked for, what else then runs, what the user is told and what resolution-health says. The link is a
// fake built through EngineDeps.createTy; the real server is engine-ty-real.test.ts's. Expected values come
// from those decisions, never from running cpg.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unresolved, type Resolver } from '@cpg/resolve';
import { createMemoryStore } from '@cpg/sink';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckerLocation, TyAsk, TyLinkOptions } from './checker';
import { createEngine, type EngineDeps } from './engine';
import type { IndexConfig, StoreTarget, WatchEvent } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const never = new AbortController().signal;
const FOUND: CheckerLocation = { kind: 'found', command: '/opt/ty' };
const SOURCE = 'def f(x):\n    x.go()\n';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A link that answers nothing, `kinds` and all as TyResolver's. */
const silentLink = (id: string): Resolver => ({
  id,
  precision: 'checker',
  capabilities: {
    extensions: ['.py', '.pyi'],
    kinds: ['call'],
    host: 'headless',
    maxConcurrentFiles: 1,
  },
  open: async () => {},
  fileChanged: async () => {},
  resolve: async (filePath, refs) => ({
    resolutions: refs.map((ref) => unresolved(ref, id, 'no-definition')),
    diagnostics: {
      resolverId: id,
      filePath,
      siteCount: refs.length,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    },
  }),
  status: () => ({ resolverId: id, state: 'ready', restarts: 0 }),
  close: async () => {},
});

async function index(
  python: NonNullable<NonNullable<IndexConfig['resolve']>['python']>,
  ty: CheckerLocation = FOUND,
  name = 'm.py',
  source = SOURCE,
  says: readonly string[] = [],
  request: { readonly download?: boolean; readonly signal?: AbortSignal } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'cpg-ty-'));
  roots.push(root);
  await writeFile(join(root, name), source);
  const seen = {
    lookedForTy: 0,
    tyAsks: [] as TyAsk[],
    lookedForOther: 0,
    made: [] as TyLinkOptions[],
    asked: [] as string[],
  };
  const deps: Partial<EngineDeps> = {
    memoryStore: createMemoryStore(),
    locateTy: async (ask) => {
      seen.lookedForTy += 1;
      seen.tyAsks.push(ask);
      return ty;
    },
    createTy: (options) => {
      seen.made.push(options);
      const link = silentLink('ty');
      return {
        ...link,
        resolve: async (filePath, refs, ctx) => {
          for (const warning of says) options.onWarning(`${warning} during`);
          seen.asked.push(...refs.map(({ nameParts }) => nameParts.join('.')));
          return link.resolve(filePath, refs, ctx);
        },
        close: async () => {
          for (const warning of says) options.onWarning(`${warning} at close`);
        },
      };
    },
    locateChecker: () => {
      seen.lookedForOther += 1;
      return { kind: 'found', command: '/opt/bp' };
    },
    createChecker: () => silentLink('basedpyright'),
  };
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
    deps,
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  const config = {
    root,
    resolve: { checker: { perFileMs: 1234, perSiteMs: 56 }, python },
  };
  const { signal = never, ...download } = request;
  const report = await engine.index(
    { config, session, resumeFrom: null, ...download },
    () => {},
    signal,
  );
  const verified = await engine.verify(
    await engine.connect(TARGET, { readOnly: true }),
    { root },
    null,
  );
  const health = verified.checks.find(({ id }) => id === 'resolution-health');
  return { ...seen, warnings: report.warnings, health, root };
}

describe('resolve.python.checker', () => {
  it.each([[undefined], ['off' as const]])(
    '%s: ty is not looked for, basedpyright is as before',
    async (checker) => {
      const run = await index({
        basedpyright: 'fill',
        ...(checker === undefined ? {} : { checker }),
      });
      expect([run.lookedForTy, run.lookedForOther, run.made.length]).toEqual([0, 1, 0]);
      expect(run.health?.detail).toMatch(/; checker basedpyright on$/);
    },
  );

  it("fill: ty alone, built with the found command and the checkers' budget; health names it", async () => {
    const run = await index({ checker: 'fill', basedpyright: 'off' });
    expect([run.lookedForTy, run.lookedForOther, run.made.length]).toEqual([1, 0, 1]);
    expect(run.made[0]).toMatchObject({
      command: '/opt/ty',
      budget: { perSiteMs: 56, perFileMs: 1234, warmupMs: 4000 },
      outsideExternal: true,
    });
    expect(run.warnings).toEqual([]);
    expect(run.health?.detail).toMatch(/; checker ty on$/);
  });

  it('ty comes last: it is asked only what python-path leaves open', async () => {
    const source = 'def one(): pass\ndef f(x):\n    one()\n    x.go()\n';
    const run = await index({ checker: 'fill', basedpyright: 'off' }, FOUND, 'm.py', source);
    expect(run.asked).toContain('x.go');
    expect(run.asked).not.toContain('one');
  });

  it('what the link says of ty is in the report, also what it says at the end (decision 677: never silent)', async () => {
    const run = await index({ checker: 'fill', basedpyright: 'off' }, FOUND, 'm.py', SOURCE, [
      'ty:',
    ]);
    expect(run.warnings).toEqual(['ty: during', 'ty: at close']);
  });

  it.each([['fill' as const], ['auto' as const]])(
    'fill beside a basedpyright the user set to %s: one warning says ty runs, and basedpyright is not looked for',
    async (basedpyright) => {
      const run = await index({ checker: 'fill', basedpyright });
      expect([run.lookedForTy, run.lookedForOther]).toEqual([1, 0]);
      expect(run.warnings).toHaveLength(1);
      expect(run.warnings[0]).toContain('ty runs');
      expect(run.warnings[0]).toContain('basedpyright does not');
    },
  );

  it('fill, ty not found: one warning with the reason and how to install it; python-path goes on', async () => {
    const run = await index(
      { checker: 'fill', basedpyright: 'off' },
      { kind: 'unavailable', reason: 'no ty on PATH' },
    );
    expect(run.made).toHaveLength(0);
    expect(run.warnings).toHaveLength(1);
    for (const part of ['no ty on PATH', 'uv tool install ty==1.5.0', 'CPG_TY', 'python-path'])
      expect(run.warnings[0]).toContain(part);
    expect(run.health?.detail).toMatch(/; checker ty unavailable: no ty on PATH$/);
  });

  it('health says where ty is and how it was found, when the host says how (sprint 15D)', async () => {
    const run = await index({ checker: 'fill' }, { ...FOUND, how: 'ty 1.5.0, downloaded by cpg' });
    expect(run.health?.detail).toMatch(
      /; checker ty on, \/opt\/ty \(ty 1\.5\.0, downloaded by cpg\)$/,
    );
    expect(run.warnings).toEqual([]);
  });

  it("the location's note is one warning, and that ty is used all the same (decision 731)", async () => {
    const note = 'ty 1.5.0 is not used: its download failed: github.com answered 404';
    const run = await index({ checker: 'fill' }, { ...FOUND, note });
    expect([run.warnings, run.made.length]).toEqual([[note], 1]);
  });

  it("the host is asked with the run's own signal, and may download unless the run says no (C1.6)", async () => {
    const { signal } = new AbortController();
    const run = await index({ checker: 'fill' }, FOUND, 'm.py', SOURCE, [], { signal });
    expect(run.tyAsks).toEqual([{ signal, download: true }]);
    expect(run.tyAsks[0]?.signal).toBe(signal);
    const asked = async (download: boolean) =>
      (await index({ checker: 'fill' }, FOUND, 'm.py', SOURCE, [], { download })).tyAsks[0]
        ?.download;
    expect([await asked(true), await asked(false)]).toEqual([true, false]);
  });

  // C-CLI I-27: a stopped index is reported as interrupted; IndexReport.interrupted: nothing was written.
  it('a run stopped while ty is looked for is interrupted: it writes nothing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-ty-'));
    roots.push(root);
    await writeFile(join(root, 'm.py'), SOURCE);
    const stop = new AbortController();
    const memoryStore = createMemoryStore();
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      {
        memoryStore,
        locateTy: async () => {
          stop.abort();
          return { kind: 'unavailable', reason: 'its download was interrupted' };
        },
      },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const config = { root, resolve: { python: { checker: 'fill' as const } } };
    const report = await engine.index({ config, session, resumeFrom: null }, () => {}, stop.signal);
    expect([report.interrupted, report.nodesWritten, report.files]).toEqual([true, 0, []]);
    expect(await memoryStore.fileStates()).toEqual([]);
  });

  it('a dry run is an index too: it may download', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-ty-'));
    roots.push(root);
    await writeFile(join(root, 'm.py'), SOURCE);
    const asks: TyAsk[] = [];
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      { locateTy: (ask) => (asks.push(ask), FOUND), createTy: () => silentLink('ty') },
    );
    const config = { root, resolve: { python: { checker: 'fill' as const } } };
    await engine.index({ config, session: null, resumeFrom: null }, () => {}, never);
    expect(asks.map(({ download }) => download)).toEqual([true]);
  });

  it('a watch asks once: at its index, never at a save (C1.5)', { timeout: 60_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-ty-'));
    roots.push(root);
    await writeFile(join(root, 'm.py'), SOURCE);
    let asks = 0;
    let save: ((events: readonly RawWatchEvent[]) => void) | undefined;
    const capabilities = {
      id: 'by hand',
      directoryEvents: 'all',
      moveEvents: 'none',
      reportsErrors: true,
      reportsOverflow: true,
      honoursIgnore: 'none',
      pathCase: 'sensitive',
    } as const;
    const watchBackend: WatchBackend = {
      capabilities,
      subscribe: async (_root, onEvents) => {
        save = onEvents;
        return { capabilities, close: async () => {} };
      },
    };
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      {
        watchBackend,
        locateTy: () => {
          asks += 1;
          return { kind: 'unavailable', reason: 'offline' };
        },
      },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const events: WatchEvent[] = [];
    const stop = new AbortController();
    const watching = engine.watch(
      {
        session,
        config: {
          root,
          trailingMs: 1,
          ceilingMs: 20,
          resolve: { python: { checker: 'fill' } },
        },
      },
      (event) => events.push(event),
      stop.signal,
    );
    const batches = (): number => events.filter(({ kind }) => kind === 'batch').length;
    await expect
      .poll(() => events.some(({ kind }) => kind === 'ready'), { timeout: 20_000 })
      .toBe(true);
    for (const [at, name] of ['h', 'k'].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      await writeFile(join(root, 'm.py'), `${SOURCE}\ndef ${name}():\n    pass\n`);
      save?.([
        {
          kind: 'changed',
          path: join(root, 'm.py'),
          entry: 'file',
          observedAt: performance.now(),
        },
      ]);
      // oxlint-disable-next-line no-await-in-loop -- one save after the other
      await expect.poll(batches, { timeout: 20_000 }).toBe(at + 1);
    }
    stop.abort();
    await watching;
    expect(asks).toBe(1);
    const told = JSON.stringify(events).match(/offline/g);
    expect(told).toHaveLength(1);
  });

  it('fill with no Python file: ty is not looked for and nobody is told', async () => {
    const run = await index(
      { checker: 'fill', basedpyright: 'off' },
      FOUND,
      'm.ts',
      'export {};\n',
    );
    expect([run.lookedForTy, run.warnings]).toEqual([0, []]);
  });

  it('a host that does not say where ty is does not look: unavailable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-ty-'));
    roots.push(root);
    await writeFile(join(root, 'm.py'), SOURCE);
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      { memoryStore: createMemoryStore() },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    const config = {
      root,
      resolve: { python: { checker: 'fill' as const, basedpyright: 'off' as const } },
    };
    const { warnings } = await engine.index({ config, session, resumeFrom: null }, () => {}, never);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('this host does not look for ty');
  });
});
