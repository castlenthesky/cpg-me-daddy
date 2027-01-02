// Issue 113: a file of more rows than one FalkorDB write may carry (`store.falkor.max_rows_per_file`) is
// named with why, and everything else is indexed. C-STORE INV-3 and INV-4 keep a file's replacement one
// whole statement, so there is no half of such a file to write. What holds for it is what already holds for
// a file the code tier could not read (decisions 258, 259; INV-26): an error FILE with no code, and the
// files that name it resolved without it. What holds for a file that fits alone but not with its links is
// what already holds for a saved file whose resolution threw (loop 13 decision 562): its own code, no link,
// stale with the reason; and, since the links were found and not written, every site of it says so
// (`unresolved`, `too-many-rows`). The durable-fake and the real-FalkorDB suites run these cases with their
// own harness.
// Row counts are never written down here: they are those of the op the store takes when nothing limits it.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createExtractor, type Extractor } from '@cpg/extract';
import type { Resolver } from '@cpg/resolve';
import type { WriteOp } from '@cpg/store';
import type { WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import type { CpgEngine, IndexedFile, IndexReport, StoreTarget, WatchEvent } from '../../src/port';
import { defaultResolvers } from '../../src/engine';
import type { ResolverOptions } from '../../src/resolve-pass';
import { firingBackend, ownedBy } from './index-removal-cases';
import { put, treeIn } from './verify-cases';

/** One durable graph and the engines that write it. */
export interface RowLimitGraph {
  /** A fresh engine (a fresh `cpg` process) on this graph, its store taking at most `maxRowsPerFile`. */
  engine(opts: {
    readonly maxRowsPerFile: number;
    readonly watchBackend?: WatchBackend;
    readonly extractor?: Extractor;
    readonly createResolvers?: (given: ResolverOptions) => readonly Resolver[];
  }): CpgEngine;
  /** Every op the graph's store was sent, in order. */
  writes(): readonly WriteOp[];
  /** The whole graph as canonical lines (canonicalLines). */
  lines(): Promise<string[]>;
}

export interface RowLimitHarness {
  readonly target: StoreTarget;
  /** A new, empty, bootstrapped graph. */
  graph(label: string): Promise<RowLimitGraph>;
}

const KEY = 'store.falkor.max_rows_per_file';
const UNLIMITED = 10_000_000;

/** `count` functions: each at least a METHOD, a SYMBOL, a DEFINES and a DECLARES. */
const functions = (count: number): string =>
  Array.from({ length: count }, (_, i) => `export function f${String(i)}() {}\n`).join('');

/** big.ts has at least 400 rows, and every other file fewer than 100. */
const LIMIT = 200;
const FILES = {
  'big.ts': functions(100),
  'uses.ts': "import { f1 } from './big';\nexport function g() {\n  return f1();\n}\n",
  'alone.ts': "import { g } from './uses';\nexport const h = g();\n",
};
/** calls.ts has a row per call, and one more per call once f is known. */
const LINKED = {
  'lib.ts': 'export function f() {}\nexport class B {}\n',
  'calls.ts': `import { f, B } from './lib';\nclass K extends B {}\n${'f();\n'.repeat(50)}`,
};

/** A pyproject.toml that requires `required`. */
const requiring = (required: readonly string[]): string =>
  `[project]\nname = "q"\ndependencies = [${required.map((n) => `"${n}"`).join(', ')}]\n`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The data of the FILE at `path`. */
function fileAt(lines: readonly string[], path: string): Record<string, unknown> {
  for (const line of lines) {
    const row: unknown = JSON.parse(line);
    const node = isRecord(row) ? row['n'] : undefined;
    if (!isRecord(node) || node['type'] !== 'FILE') continue;
    const data = node['data'];
    if (isRecord(data) && data['path'] === path) return data;
  }
  throw new Error(`no FILE ${path}`);
}

/** The lines but the FILE of `path`. */
const without = (lines: readonly string[], path: string): string[] => {
  const own = JSON.stringify(path);
  return lines.filter((l) => !(l.includes('"type":"FILE"') && l.includes(`"path":${own}`)));
};

/** The rows of the last replace-file the store took for `path` (INV-4 counts nodes and edges). */
function rowsSent(ops: readonly WriteOp[], path: string): number {
  const op = ops.findLast((o) => o.kind === 'replace-file' && o.file === path);
  if (op?.kind !== 'replace-file') throw new Error(`no replace-file of ${path}`);
  return op.nodes.length + op.edges.length;
}

/** What names an oversized file: how many rows, how many are allowed, and the key that raises it. */
function expectNamed(text: unknown, rows: number, limit: number): void {
  expect(text).toContain(`${String(rows)} rows`);
  expect(text).toContain(String(limit));
  expect(text).toContain(KEY);
}

/** How many nodes or edges of `type` calls.ts owns. */
const owned = (lines: readonly string[], type: 'CALL' | 'CALLS'): number =>
  ownedBy(lines, 'calls.ts').filter((l) => l.includes(`"type":"${type}"`)).length;

/** The data of each node of `type` calls.ts owns. */
const ownData = (lines: readonly string[], type: string): Record<string, unknown>[] =>
  ownedBy(lines, 'calls.ts').flatMap((line) => {
    const row: unknown = JSON.parse(line);
    const node = isRecord(row) ? row['n'] : undefined;
    const data = isRecord(node) && node['type'] === type ? node['data'] : undefined;
    return isRecord(data) ? [data] : [];
  });

/** The edges a resolve pass writes, and the packages its answers bring. */
const LINKS = /"type":"(CALLS|IMPORTS|LOADS|INHERITS_FROM|REFERENCES|USES_TYPE|IMPORTS_PACKAGE)"/;

/** calls.ts has no link, and no node of it says that one was made: each says why there is none. */
function expectUnlinked(lines: readonly string[]): void {
  expect(ownedBy(lines, 'calls.ts').filter((l) => LINKS.test(l))).toEqual([]);
  const WHY = 'too-many-rows';
  const calls = ownData(lines, 'CALL');
  expect(calls).toHaveLength(50);
  for (const call of calls) {
    expect([call['resolution_status'], call['resolution_reason']]).toEqual(['unresolved', WHY]);
  }
  expect(ownData(lines, 'IMPORT')).toEqual([
    expect.objectContaining({
      resolution_status: ['unresolved', 'unresolved'],
      resolution_reason: [WHY, WHY],
      target_symbol: ['', ''],
      target_module: ['', ''],
    }),
  ]);
  expect(ownData(lines, 'TYPE_DECL')).toEqual([
    expect.objectContaining({
      base_resolution_status: ['unresolved'],
      base_resolution_reason: [WHY],
      base_target_symbol: [''],
      base_target_module: [''],
    }),
  ]);
}

/** `link` as an object whose members keep it as `this`. */
const bound = (link: Resolver): Resolver => ({
  id: link.id,
  precision: link.precision,
  capabilities: link.capabilities,
  open: (workspace) => link.open(workspace),
  fileChanged: (path, text) => link.fileChanged(path, text),
  resolve: (path, refs, ctx) => link.resolve(path, refs, ctx),
  ...(link.loads === undefined ? {} : { loads: link.loads.bind(link) }),
  status: () => link.status(),
  close: () => link.close(),
});

/** How many replace-files of calls.ts, and how many writes that name it. */
const replacesOfCalls = (ops: readonly WriteOp[]): number =>
  ops.filter((op) => op.kind === 'replace-file' && op.file === 'calls.ts').length;
const writesOfCalls = (ops: readonly WriteOp[]): number =>
  replacesOfCalls(ops) +
  ops.filter((op) => op.kind === 'mark-stale' && op.files.some(({ file }) => file === 'calls.ts'))
    .length;

const naming = (warnings: readonly string[], path: string): string[] =>
  warnings.filter((w) => w.includes(KEY) && w.includes(path));

export function rowLimitCases(
  name: string,
  harness: RowLimitHarness,
  options: { readonly skip?: boolean } = {},
): void {
  const { target } = harness;
  const roots: string[] = [];

  async function index(engine: CpgEngine, root: string): Promise<IndexReport> {
    const session = await engine.connect(target, { readOnly: false });
    try {
      const signal = new AbortController().signal;
      return await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, signal);
    } finally {
      await session.close();
    }
  }

  /** What a fresh index of `root` under `maxRowsPerFile` writes into an empty graph. */
  async function fresh(root: string, maxRowsPerFile: number) {
    const graph = await harness.graph('row limit fresh');
    const report = await index(graph.engine({ maxRowsPerFile }), root);
    return { report, lines: await graph.lines(), ops: graph.writes() };
  }

  /** A running watch of `root`; `save` writes the files and fires their events together. */
  async function watch(
    graph: RowLimitGraph,
    root: string,
    maxRowsPerFile: number,
    cascadeBudgetMs = 60_000,
  ) {
    const backend = firingBackend();
    /** Each file a pass asked its links about, once per pass. */
    const asked: string[] = [];
    const createResolvers = (given: ResolverOptions): readonly Resolver[] => {
      const seen = new Set<string>();
      return defaultResolvers(given).map((link) => ({
        ...bound(link),
        resolve: (path, refs, ctx) => {
          if (!seen.has(path)) asked.push(path);
          seen.add(path);
          return link.resolve(path, refs, ctx);
        },
      }));
    };
    const engine = graph.engine({ maxRowsPerFile, watchBackend: backend, createResolvers });
    const session = await engine.connect(target, { readOnly: false });
    const events: WatchEvent[] = [];
    const controller = new AbortController();
    const done = engine.watch(
      { config: { root, trailingMs: 5, ceilingMs: 50, cascadeBudgetMs }, session },
      (e) => events.push(e),
      controller.signal,
    );
    onTestFinished(async () => {
      controller.abort();
      await done;
      await session.close();
    });
    await expect.poll(() => events.some((e) => e.kind === 'ready'), { timeout: 20_000 }).toBe(true);
    return {
      /** How many passes asked about calls.ts since the last call. */
      askedOfCalls: () => asked.splice(0).filter((path) => path === 'calls.ts').length,
      /** The warnings since the last call. */
      warnings: () => events.splice(0).flatMap((e) => (e.kind === 'warning' ? [e.message] : [])),
      async save(files: Readonly<Record<string, string>>) {
        await put(root, files);
        backend.fire(
          ...Object.keys(files).map((file) => ({
            kind: 'changed' as const,
            path: join(root, file),
            entry: 'file' as const,
            observedAt: Date.now(),
          })),
        );
      },
      /** The graph comes to be what a fresh index of the tree under the same limit writes. */
      async settlesAsFresh(what: string) {
        const want = (await fresh(root, maxRowsPerFile)).lines;
        await expect.poll(() => graph.lines(), { timeout: 20_000, message: what }).toEqual(want);
        return want;
      },
    };
  }

  describe.skipIf(options.skip === true)(
    `${name}: a file over ${KEY} (issue 113)`,
    { timeout: 90_000 },
    () => {
      afterEach(async () => {
        await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
      });

      it('an index names it with its rows, the limit and the key, and indexes every other file', async () => {
        const root = await treeIn(roots, FILES);
        const rows = rowsSent((await fresh(root, UNLIMITED)).ops, 'big.ts');
        const { report, lines } = await fresh(root, LIMIT);

        const entries = new Map<string, IndexedFile>(report.files.map((file) => [file.path, file]));
        const big = entries.get('big.ts');
        expect([big?.nodes, big?.edges]).toEqual([0, 0]);
        expectNamed(big?.errorReason, rows, LIMIT);
        for (const path of ['uses.ts', 'alone.ts']) {
          expect(entries.get(path)?.errorReason).toBeUndefined();
          expect(entries.get(path)?.nodes).toBeGreaterThan(0);
          expect(fileAt(lines, path)['status']).toBe('ready');
        }
        expect(naming(report.warnings, 'big.ts')).toHaveLength(1);

        const file = fileAt(lines, 'big.ts');
        expect([file['status'], file['error_reason']]).toEqual(['error', big?.errorReason]);
        expect(ownedBy(lines, 'big.ts')).toEqual([]);
      });

      it('the other files are resolved as beside a file the extractor failed on: no edge into it is wrong or missing', async () => {
        const root = await treeIn(roots, FILES);
        const limited = (await fresh(root, LIMIT)).lines;
        const own = createExtractor();
        const extractor: Extractor = {
          ...own,
          extract: (req) =>
            req.path === 'big.ts'
              ? { kind: 'failed', error: { code: 'internal', message: 'no', path: req.path } }
              : own.extract(req),
        };
        const graph = await harness.graph('row limit failed');
        await index(graph.engine({ maxRowsPerFile: UNLIMITED, extractor }), root);
        const failed = await graph.lines();
        expect(fileAt(failed, 'big.ts')['status']).toBe('error');
        expect(without(limited, 'big.ts')).toEqual(without(failed, 'big.ts'));
      });

      it('indexed before and then over the limit, nothing of it is left; under the limit again, it is back', async () => {
        const root = await treeIn(roots, FILES);
        const graph = await harness.graph('row limit again');
        await index(graph.engine({ maxRowsPerFile: UNLIMITED }), root);
        const whole = await graph.lines();
        expect(ownedBy(whole, 'big.ts')).not.toEqual([]);

        await index(graph.engine({ maxRowsPerFile: LIMIT }), root);
        const over = await graph.lines();
        expect(fileAt(over, 'big.ts')['status']).toBe('error');
        expect(ownedBy(over, 'big.ts')).toEqual([]);
        expect(over).toEqual((await fresh(root, LIMIT)).lines);

        await index(graph.engine({ maxRowsPerFile: UNLIMITED }), root);
        expect(await graph.lines()).toEqual(whole);
      });

      it('a watch: a save that grows a file over the limit leaves no old code, and the rest of the save is indexed; a smaller one brings it back', async () => {
        const root = await treeIn(roots, { ...FILES, 'big.ts': functions(3) });
        const graph = await harness.graph('row limit watch');
        const running = await watch(graph, root, LIMIT);
        expect(fileAt(await graph.lines(), 'big.ts')['status']).toBe('ready');
        expect(naming(running.warnings(), 'big.ts')).toEqual([]);

        await running.save({
          'big.ts': FILES['big.ts'],
          'alone.ts': `${FILES['alone.ts']}export const more = 1;\n`,
        });
        const over = await running.settlesAsFresh('big.ts over the limit');
        expect(fileAt(over, 'big.ts')['status']).toBe('error');
        expectNamed(
          fileAt(over, 'big.ts')['error_reason'],
          rowsSent((await fresh(root, UNLIMITED)).ops, 'big.ts'),
          LIMIT,
        );
        expect(ownedBy(over, 'big.ts')).toEqual([]);
        expect(over.some((line) => line.includes('"name":"more"'))).toBe(true);
        await expect.poll(() => naming(running.warnings(), 'big.ts').length).toBe(1);

        await running.save({ 'big.ts': functions(4) });
        const back = await running.settlesAsFresh('big.ts under the limit again');
        expect(fileAt(back, 'big.ts')['status']).toBe('ready');
      });

      it('a file that only its links put over the limit keeps its own code, has no link, and is stale with why', async () => {
        const root = await treeIn(roots, LINKED);
        const whole = await fresh(root, UNLIMITED);
        const rows = rowsSent(whole.ops, 'calls.ts');
        const limit = rows - 1;
        const { report, lines } = await fresh(root, limit);

        const file = fileAt(lines, 'calls.ts');
        expect(file['status']).toBe('stale');
        expectNamed(file['stale_reason'], rows, limit);
        expect(naming(report.warnings, 'calls.ts')).toHaveLength(1);
        expect(fileAt(lines, 'lib.ts')['status']).toBe('ready');

        expect([owned(whole.lines, 'CALL'), owned(whole.lines, 'CALLS')]).toEqual([50, 50]);
        expectUnlinked(lines);
      });

      it('indexed with its links and then over the limit with them, none of them is left; the limit raised, they are back', async () => {
        const root = await treeIn(roots, LINKED);
        const graph = await harness.graph('row limit relink');
        await index(graph.engine({ maxRowsPerFile: UNLIMITED }), root);
        const whole = await graph.lines();
        const limit = rowsSent(graph.writes(), 'calls.ts') - 1;

        await index(graph.engine({ maxRowsPerFile: limit }), root);
        const over = await graph.lines();
        expect(fileAt(over, 'calls.ts')['status']).toBe('stale');
        expectUnlinked(over);
        expect(over).toEqual((await fresh(root, limit)).lines);

        await index(graph.engine({ maxRowsPerFile: UNLIMITED }), root);
        expect(await graph.lines()).toEqual(whole);
      });

      it('each file its links put over the limit is named, beside one whose links fit', async () => {
        const root = await treeIn(roots, {
          ...LINKED,
          'a.ts': LINKED['calls.ts'],
          'few.ts': "import { f } from './lib';\nf();\n",
        });
        const whole = await fresh(root, UNLIMITED);
        const rows = rowsSent(whole.ops, 'calls.ts');
        const { report, lines } = await fresh(root, rows - 1);
        for (const path of ['a.ts', 'calls.ts']) {
          expect(fileAt(lines, path)['status']).toBe('stale');
          expectNamed(fileAt(lines, path)['stale_reason'], rows, rows - 1);
        }
        expect(ownedBy(lines, 'few.ts')).toEqual(ownedBy(whole.lines, 'few.ts'));
        // One message, so one warning, its files in path order.
        const [warning, ...others] = report.warnings.filter((w) => w.includes(KEY));
        expect(warning).toContain('2 file(s) left stale: a.ts, calls.ts');
        expect(others).toEqual([]);
      });

      // An IMPORT row may name several modules, and each may be a package: rows nothing but the pass brings.
      it('the packages one import statement names count', async () => {
        const names = Array.from({ length: 40 }, (_, i) => `pack${String(i)}`);
        const root = await treeIn(roots, {
          'pyproject.toml': requiring(names),
          'many.py': `import ${names.join(', ')}\n`,
        });
        const whole = await fresh(root, UNLIMITED);
        const reached = ownedBy(whole.lines, 'many.py').filter((l) =>
          l.includes('"IMPORTS_PACKAGE"'),
        );
        expect(reached).toHaveLength(names.length);
        const rows = rowsSent(whole.ops, 'many.py');
        const file = fileAt((await fresh(root, rows - 1)).lines, 'many.py');
        expect(file['status']).toBe('stale');
        expectNamed(file['stale_reason'], rows, rows - 1);
        expect((await fresh(root, rows)).lines).toEqual(whole.lines);
      });

      // The budget decides who finds calls.ts over the limit: the save, or the drain that follows it.
      it.each([
        ['the save', 60_000],
        ['the drain', 0],
      ])(
        'a watch, found by %s: an unedited file whose links go over the limit loses the old ones and is stale with why, once; it is ready again when they fit',
        async (_by, cascadeBudgetMs) => {
          const root = await treeIn(roots, {
            ...LINKED,
            'alone.ts': 'export const a = 1;\n',
          });
          const whole = await fresh(root, UNLIMITED);
          const limit = rowsSent(whole.ops, 'calls.ts') - 1;
          // Without B, one link fewer: calls.ts fits, its calls linked.
          const fits = 'export function f() {}\n';
          await put(root, { 'lib.ts': fits });
          const graph = await harness.graph('row limit links');
          const running = await watch(graph, root, limit, cascadeBudgetMs);
          const before = await graph.lines();
          expect(fileAt(before, 'calls.ts')['status']).toBe('ready');
          expect(owned(before, 'CALLS')).toBe(50);
          running.warnings();
          running.askedOfCalls();

          await running.save({ 'lib.ts': LINKED['lib.ts'] });
          const over = await running.settlesAsFresh('calls.ts over the limit with its links');
          expectNamed(fileAt(over, 'calls.ts')['stale_reason'], limit + 1, limit);
          expect(fileAt(over, 'calls.ts')['status']).toBe('stale');
          expect(fileAt(over, 'lib.ts')['status']).toBe('ready');
          expectUnlinked(over);
          await expect.poll(() => naming(running.warnings(), 'calls.ts').length).toBe(1);

          // The same links would be refused again, so no drain step retries it; and while nothing it reads
          // changes, no save asks, writes, marks or warns of it again.
          await new Promise((resolve) => setTimeout(resolve, 200));
          expect(running.askedOfCalls()).toBe(1);
          const writes = writesOfCalls(graph.writes());
          for (const n of [2, 3]) {
            // oxlint-disable-next-line no-await-in-loop -- one save after the other
            await running.save({ 'alone.ts': `export const a = ${String(n)};\n` });
            // oxlint-disable-next-line no-await-in-loop
            await running.settlesAsFresh(`alone.ts saved, ${String(n)}`);
          }
          expect(running.askedOfCalls()).toBe(0);
          expect(writesOfCalls(graph.writes())).toBe(writes);
          expect(naming(running.warnings(), 'calls.ts')).toEqual([]);

          // Asked again, for a file it reads was saved, and refused again: the store holds it so already.
          const replaces = replacesOfCalls(graph.writes());
          await running.save({ 'lib.ts': `${LINKED['lib.ts']}export const more = 1;\n` });
          await running.settlesAsFresh('lib.ts saved, calls.ts still over the limit');
          expect(running.askedOfCalls()).toBe(1);
          expect(replacesOfCalls(graph.writes())).toBe(replaces);

          await running.save({ 'lib.ts': fits });
          const back = await running.settlesAsFresh('calls.ts with one link fewer');
          expect(fileAt(back, 'calls.ts')['status']).toBe('ready');
          expect(owned(back, 'CALLS')).toBe(50);
        },
      );

      // What a file's project requires is no read of the file: only the saved pyproject.toml says it may fit.
      it('a watch: a file over the limit with the packages it imports is ready again once its project requires fewer', async () => {
        const names = Array.from({ length: 40 }, (_, i) => `pack${String(i)}`);
        const root = await treeIn(roots, {
          'pyproject.toml': requiring(names),
          'many.py': `import ${names.join(', ')}\n`,
        });
        const limit = rowsSent((await fresh(root, UNLIMITED)).ops, 'many.py') - 1;
        const graph = await harness.graph('row limit packages');
        const running = await watch(graph, root, limit);
        expect(fileAt(await graph.lines(), 'many.py')['status']).toBe('stale');

        await running.save({ 'pyproject.toml': requiring(names.slice(1)) });
        const back = await running.settlesAsFresh('one requirement fewer');
        expect(fileAt(back, 'many.py')['status']).toBe('ready');
      });

      it('a watch: a save of the file itself that its links put over the limit leaves no old link; a smaller one links it again', async () => {
        const root = await treeIn(roots, LINKED);
        const limit = rowsSent((await fresh(root, UNLIMITED)).ops, 'calls.ts') - 1;
        const small = LINKED['calls.ts'].replace('f();\n', '');
        await put(root, { 'calls.ts': small });
        const graph = await harness.graph('row limit own save');
        const running = await watch(graph, root, limit);
        expect(owned(await graph.lines(), 'CALLS')).toBe(49);

        await running.save({ 'calls.ts': LINKED['calls.ts'] });
        const over = await running.settlesAsFresh('calls.ts saved over the limit');
        expect(fileAt(over, 'calls.ts')['status']).toBe('stale');
        expectUnlinked(over);

        await running.save({ 'calls.ts': small });
        const back = await running.settlesAsFresh('calls.ts saved smaller');
        expect(fileAt(back, 'calls.ts')['status']).toBe('ready');
        expect(owned(back, 'CALLS')).toBe(49);
      });

      it('a manifest over the limit is an error FILE too, in an index and in a watch', async () => {
        const dependencies = Object.fromEntries(
          Array.from({ length: LIMIT }, (_, i) => [`dep-${String(i)}`, '1.0.0']),
        );
        const large = JSON.stringify({ name: 'p', dependencies });
        const requirements = Array.from({ length: LIMIT }, (_, i) => `"dep-${String(i)}"`).join(
          ', ',
        );
        const pyproject = `[project]\nname = "q"\ndependencies = [${requirements}]\n`;
        const root = await treeIn(roots, {
          'package.json': large,
          'pyproject.toml': pyproject,
          'a.ts': 'export function a() {}\n',
        });
        const { report, lines } = await fresh(root, LIMIT);
        for (const path of ['package.json', 'pyproject.toml']) {
          const file = fileAt(lines, path);
          expect(file['status']).toBe('error');
          expect(file['error_reason']).toContain(KEY);
          expect(ownedBy(lines, path)).toEqual([]);
          expect(naming(report.warnings, path)).toHaveLength(1);
        }
        expect(fileAt(lines, 'a.ts')['status']).toBe('ready');

        const graph = await harness.graph('row limit manifest');
        await put(root, {
          'package.json': '{"name":"p"}',
          'pyproject.toml': '[project]\nname = "q"\n',
        });
        const running = await watch(graph, root, LIMIT);
        await running.save({ 'package.json': large, 'pyproject.toml': pyproject });
        const over = await running.settlesAsFresh('both manifests over the limit');
        expect(fileAt(over, 'package.json')['status']).toBe('error');
        const warnings = running.warnings();
        expect(naming(warnings, 'package.json')).toHaveLength(1);
        expect(naming(warnings, 'pyproject.toml')).toHaveLength(1);
      });
    },
  );
}
