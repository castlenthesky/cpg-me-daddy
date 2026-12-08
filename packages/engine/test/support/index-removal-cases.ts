// A fresh index removes what the store holds that the walk did not find (sprint 89g; owner
// decision 290, controller decision 291; C-ENGINE decisions 76-80, 138, 139; C-STORE fileStates;
// C-VERIFY filesystem-reconciliation). Each case runs on a durable graph that outlives every engine,
// as a FalkorDB graph outlives `cpg` processes: a fresh engine stands for a fresh `cpg index`. The
// expected value is always the same graph a fresh index of the same disk writes into an EMPTY graph
// (canonical lines, run-specific values redacted), and a verify that passes. The memory-backed and the
// real-FalkorDB suites run these cases with their own harness.
// Orphans (decision 291) are made the way they really happen: an index sends its merge-filesystem
// removal first and the delete-files after it, so a store lost at the delete-file leaves code nodes
// with no FILE. A watch writes each delete-file BEFORE its merge-filesystem (watch.ts), so a watch
// delete lost at either write leaves no orphan: a FILE with its code, or a FILE with none. Those two
// states are made the same way here, and the next fresh index must repair all three.
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CPG_SCHEMA, type GraphPayload } from '@cpg/model';
import type { WriteOp } from '@cpg/store';
import type { RawWatchEvent, WatchBackend } from '@cpg/watch';
import { afterEach, describe, expect, it } from 'vitest';
import type { CpgEngine, StoreTarget, WatchEvent } from '../../src/port';
import { checkOf, indexWith, put, treeIn, verifyWith } from './verify-cases';

/** One durable graph and the engines that write it. */
export interface RemovalGraph {
  /** A fresh engine (a fresh `cpg` process) on this graph. */
  engine(opts?: { watchBackend?: WatchBackend }): CpgEngine;
  /**
   * From now on the graph's store throws at every write of `kind` (the connection is lost there),
   * until called with undefined.
   */
  loseAt(kind: WriteOp['kind'] | undefined): void;
  /** Writes the store refused so far. */
  lost(): number;
  /** Every op the graph's store was sent, in order, refused ones included. */
  writes(): readonly WriteOp[];
  /** The whole graph as canonical lines (canonicalLines). */
  lines(): Promise<string[]>;
}

export interface IndexRemovalHarness {
  readonly target: StoreTarget;
  /** A new, empty, bootstrapped graph. */
  graph(label: string): Promise<RemovalGraph>;
}

/** Properties whose values belong to one run, never to the code (schema `golden: 'redact'`). */
const REDACTED = new Map<string, ReadonlySet<string>>(
  [...CPG_SCHEMA.nodes, ...CPG_SCHEMA.edges].map((spec) => [
    'label' in spec ? spec.label : spec.type,
    new Set(spec.properties.filter((p) => p.golden === 'redact').map((p) => p.name)),
  ]),
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sortKeys = (value: unknown): unknown =>
  isRecord(value)
    ? Object.fromEntries(
        Object.keys(value)
          .toSorted()
          .map((k) => [k, sortKeys(value[k])]),
      )
    : value;

/** The object at `key`, or undefined. */
const recordAt = (row: Record<string, unknown> | undefined, key: string) => {
  const value = row?.[key];
  return isRecord(value) ? value : undefined;
};

const parsed = (line: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(line);
  return isRecord(value) ? value : {};
};

function kept(kind: string, data: Readonly<Record<string, unknown>> | undefined) {
  const redacted = REDACTED.get(kind) ?? new Set<string>();
  // code_seq is the store's own seq on FILE (C-STORE INV-13): it counts writes, so it is run-specific.
  return Object.fromEntries(
    Object.entries(data ?? {}).filter(([k]) => !redacted.has(k) && k !== 'code_seq'),
  );
}

/**
 * Every node and edge, one sorted JSON line each, keys sorted. META_DATA is left out (its values
 * are the run's: created_at, write_seq) and so is every property the schema marks `golden:
 * 'redact'`, and FILE.code_seq. A node line carries its type, id and data; an edge line its type,
 * source, target and data, and the `file` of its source node (`from_file`).
 */
export function canonicalLines(payload: Pick<GraphPayload, 'nodes' | 'edges'>): string[] {
  const fileOf = new Map(payload.nodes.map((n) => [n.id, n.data?.['file']]));
  return [
    ...payload.nodes
      .filter((n) => n.type !== 'META_DATA')
      .map((n) =>
        JSON.stringify(sortKeys({ n: { type: n.type, id: n.id, data: kept(n.type, n.data) } })),
      ),
    ...payload.edges.map((e) =>
      JSON.stringify(
        sortKeys({
          e: {
            type: e.type,
            source: e.source,
            target: e.target,
            from_file: fileOf.get(e.source) ?? null,
            data: kept(e.type ?? '', e.data),
          },
        }),
      ),
    ),
  ].toSorted();
}

/** The lines `file` owns: its nodes (data.file) and the edges leaving them. */
export function ownedBy(lines: readonly string[], file: string): string[] {
  return lines.filter((line) => {
    const row = parsed(line);
    const node = recordAt(row, 'n');
    return node !== undefined
      ? recordAt(node, 'data')?.['file'] === file
      : recordAt(row, 'e')?.['from_file'] === file;
  });
}

/** Paths of the `label` nodes (FILE or DIRECTORY) the lines hold. */
function pathsOf(lines: readonly string[], label: 'FILE' | 'DIRECTORY'): string[] {
  return lines.flatMap((line) => {
    const node = recordAt(parsed(line), 'n');
    const path = recordAt(node, 'data')?.['path'];
    return node?.['type'] === label && typeof path === 'string' ? [path] : [];
  });
}

/** The data of the `label` node at `path` (FILE or DIRECTORY), or undefined. */
function dataOf(
  lines: readonly string[],
  label: 'FILE' | 'DIRECTORY',
  path: string,
): Record<string, unknown> | undefined {
  for (const line of lines) {
    const node = recordAt(parsed(line), 'n');
    const data = recordAt(node, 'data');
    if (node?.['type'] === label && data?.['path'] === path) return data;
  }
  return undefined;
}

/** Paths of the FILE nodes the lines hold. */
export function filePaths(lines: readonly string[]): string[] {
  return pathsOf(lines, 'FILE');
}

/** A watch backend the test fires by hand. */
export function firingBackend(): WatchBackend & { fire(...events: RawWatchEvent[]): void } {
  let onEvents: ((events: readonly RawWatchEvent[]) => void) | undefined;
  const capabilities = {
    id: 'fired',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: true,
    honoursIgnore: 'none',
    pathCase: 'sensitive',
  } as const;
  return {
    capabilities,
    async subscribe(_root, events) {
      onEvents = events;
      return { capabilities, close: async () => void (onEvents = undefined) };
    },
    fire: (...events) => onEvents?.(events),
  };
}

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling the real event loop
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const A = 'def f():\n    return 1\n';
const A_EDITED = 'def f2():\n    return 2\n';
/** b.py imports a and calls a.f(): the caller of a deleted file. */
const B = 'import a\n\n\ndef g():\n    return a.f()\n';
const FILES = {
  'a.py': A,
  'b.py': B,
  'pkg/__init__.py': '',
  'pkg/c.py': 'def c():\n    return 3\n',
};
/** A file the walk admits as a FILE but no extractor reads: a FILE with no code. */
const NOTES = { 'notes.txt': 'notes\n' };

/**
 * One index's writes, as C-ENGINE (decisions 76 to 80, 290, 291) orders them: exactly one
 * merge-filesystem, before every delete-file and replace-file, carrying exactly `removals`; and a
 * delete-file for exactly the removed paths that hold code (`deletes`).
 */
function expectWrites(
  ops: readonly WriteOp[],
  expected: { removals: readonly string[]; deletes: readonly string[] },
): void {
  const merges = ops.flatMap((op, at) => (op.kind === 'merge-filesystem' ? [{ op, at }] : []));
  expect(merges.length).toBe(1);
  const [merge] = merges;
  if (merge === undefined) return;
  const codeAt = ops.findIndex((op) => op.kind === 'delete-file' || op.kind === 'replace-file');
  expect(codeAt === -1 || merge.at < codeAt).toBe(true);
  expect([...merge.op.removals].toSorted()).toEqual([...expected.removals].toSorted());
  expect(ops.flatMap((op) => (op.kind === 'delete-file' ? [op.file] : [])).toSorted()).toEqual(
    [...expected.deletes].toSorted(),
  );
}

/** The error_reason of a path the walk could not read (BMO-188): Node's EACCES message. */
const denied = (syscall: string, path: string): string =>
  `unreadable: EACCES: permission denied, ${syscall} '${path}'`;

/** The writes `graph` is sent while `run` runs. */
async function writesOf(graph: RemovalGraph, run: () => Promise<unknown>): Promise<WriteOp[]> {
  const from = graph.writes().length;
  await run();
  return graph.writes().slice(from);
}
/** The four checks a graph that matches its disk passes (render-reconciliation is unavailable). */
const CHECKS = [
  'filesystem-reconciliation',
  'revision-reconciliation',
  'identity-invariants',
  'id-uniqueness',
] as const;

export function indexRemovalCases(
  name: string,
  harness: IndexRemovalHarness,
  options: { skip?: boolean } = {},
): void {
  const { target } = harness;

  /** The graph a fresh index of `root` writes into an empty graph. */
  const freshLines = async (root: string): Promise<string[]> => {
    const empty = await harness.graph('removals fresh');
    await indexWith(empty.engine(), target, root);
    return empty.lines();
  };

  const expectVerifyPasses = async (graph: RemovalGraph, root: string): Promise<void> => {
    const report = await verifyWith(graph.engine(), target, root);
    expect(Object.fromEntries(CHECKS.map((id) => [id, checkOf(report, id).state]))).toEqual(
      Object.fromEntries(CHECKS.map((id) => [id, 'pass'])),
    );
  };

  describe.skipIf(options.skip === true)(
    `${name}: a fresh index removes what the store holds that the walk did not find (decisions 290, 291)`,
    () => {
      const roots: string[] = [];
      afterEach(async () => {
        await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
      });

      /**
       * Indexes FILES, deletes a.py and indexes again in the same process (its memory store holds
       * a.py, so it sends a.py's removal) with the store lost at the delete-file after it.
       */
      const orphanOnIndex = async (label: string) => {
        const root = await treeIn(roots, FILES);
        const graph = await harness.graph(label);
        const engine = graph.engine();
        await indexWith(engine, target, root);
        await rm(join(root, 'a.py'));
        graph.loseAt('delete-file');
        await expect(indexWith(engine, target, root)).rejects.toThrow(/lost at delete-file/);
        graph.loseAt(undefined);
        expect(graph.lost()).toBeGreaterThan(0);
        const lines = await graph.lines();
        expect(filePaths(lines)).not.toContain('a.py');
        expect(ownedBy(lines, 'a.py')).not.toEqual([]);
        return { root, graph };
      };

      /** A running watch hears a.py deleted while the store is lost at `kind`. */
      const watchDeleteLostAt = async (label: string, kind: WriteOp['kind']) => {
        const root = await treeIn(roots, FILES);
        const graph = await harness.graph(label);
        const backend = firingBackend();
        const engine = graph.engine({ watchBackend: backend });
        await indexWith(engine, target, root);
        const session = await engine.connect(target, { readOnly: false });
        const events: WatchEvent[] = [];
        const controller = new AbortController();
        const watching = engine.watch(
          { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
          (e) => events.push(e),
          controller.signal,
        );
        try {
          await until(() => events.some((e) => e.kind === 'ready'), 'ready');
          graph.loseAt(kind);
          await rm(join(root, 'a.py'));
          backend.fire({
            kind: 'deleted',
            path: join(root, 'a.py'),
            entry: 'file',
            observedAt: Date.now(),
          });
          await until(() => graph.lost() > 0, `the watch's ${kind}`);
        } finally {
          controller.abort();
          await watching;
          await session.close();
          graph.loseAt(undefined);
        }
        return { root, graph };
      };

      it('deleted files: their FILEs, their code nodes and the edges into them leave', async () => {
        const root = await treeIn(roots, { ...FILES, ...NOTES });
        const graph = await harness.graph('removals file');
        await indexWith(graph.engine(), target, root);
        expect(filePaths(await graph.lines())).toEqual(
          expect.arrayContaining(['a.py', 'notes.txt']),
        );
        expect(ownedBy(await graph.lines(), 'notes.txt')).toEqual([]);
        await rm(join(root, 'a.py'));
        await rm(join(root, 'notes.txt'));
        const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
        // notes.txt holds no code: its FILE goes with the removal, and no delete-file is sent for it.
        expectWrites(ops, { removals: ['a.py', 'notes.txt'], deletes: ['a.py'] });
        const lines = await graph.lines();
        expect(filePaths(lines)).not.toContain('a.py');
        expect(filePaths(lines)).not.toContain('notes.txt');
        expect(ownedBy(lines, 'a.py')).toEqual([]);
        expect(lines).toEqual(await freshLines(root));
        await expectVerifyPasses(graph, root);
      });

      // BMO-188 (controller decisions 348b, 348c): what a fresh process cannot read is kept, never
      // removed. Root reads through any permission, so this runs as a normal user only.
      it.skipIf(process.getuid?.() === 0)(
        'unreadable paths: a fresh index keeps and marks them, removes nothing, and verify fails naming them; readable again, the graph is a fresh index',
        async () => {
          // locked/mid holds no FILE of its own: only its DIRECTORY says it is there.
          const root = await treeIn(roots, {
            ...FILES,
            ...NOTES,
            'locked/d.py': 'def h():\n    return 4\n',
            'locked/sub/s.py': 'S = 1\n',
            'locked/mid/leaf/m.py': 'M = 1\n',
          });
          const graph = await harness.graph('removals unreadable');
          await indexWith(graph.engine(), target, root);
          const before = await graph.lines();
          const locked = ['a.py', 'notes.txt', 'locked'].map((p) => join(root, p));
          await Promise.all(locked.map((abs) => chmod(abs, 0o000)));
          try {
            const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
            expectWrites(ops, { removals: [], deletes: [] });
            // A fresh engine's memory store holds nothing: the stored revisions come from the
            // graph's fileStates, and the merge carries every kept FILE (covered or not) at its
            // stored revision after the walk's files, then the DIRECTORYs under `locked` as error.
            const merge = ops.find((op) => op.kind === 'merge-filesystem');
            const rev = (path: string): unknown => dataOf(before, 'FILE', path)?.['revision_id'];
            expect(
              merge?.kind === 'merge-filesystem' &&
                merge.files.map((r) => [
                  r.key,
                  r.properties['revision_id'],
                  r.properties['content_hash'],
                ]),
            ).toEqual(
              [
                'b.py',
                'pkg/__init__.py',
                'pkg/c.py',
                'a.py',
                'locked/d.py',
                'locked/mid/leaf/m.py',
                'locked/sub/s.py',
                'notes.txt',
              ].map((path) => [path, rev(path), rev(path)]),
            );
            expect(
              merge?.kind === 'merge-filesystem' &&
                merge.directories.map((r) => [r.key, r.properties['status']]),
            ).toEqual([
              ['.', 'ready'],
              ['locked', 'error'],
              ['pkg', 'ready'],
              ['locked/mid', 'error'],
              ['locked/mid/leaf', 'error'],
              ['locked/sub', 'error'],
            ]);
            const lines = await graph.lines();
            expect(filePaths(lines)).toEqual(filePaths(before));
            expect(
              ['a.py', 'locked/d.py', 'locked/mid/leaf/m.py', 'locked/sub/s.py'].map((p) => [
                dataOf(lines, 'FILE', p)?.['status'],
                dataOf(lines, 'FILE', p)?.['error_reason'],
                ownedBy(lines, p),
              ]),
            ).toEqual([
              ['error', denied('open', 'a.py'), []],
              ['error', denied('scandir', 'locked'), []],
              ['error', denied('scandir', 'locked'), []],
              ['error', denied('scandir', 'locked'), []],
            ]);
            expect(dataOf(lines, 'FILE', 'notes.txt')).toEqual(dataOf(before, 'FILE', 'notes.txt'));
            expect(
              ['locked', 'locked/mid', 'locked/mid/leaf', 'locked/sub'].map(
                (p) => dataOf(lines, 'DIRECTORY', p)?.['status'],
              ),
            ).toEqual(['error', 'error', 'error', 'error']);
            const report = await verifyWith(graph.engine(), target, root);
            expect(checkOf(report, 'filesystem-reconciliation')).toMatchObject({
              state: 'fail',
              localisedTo: ['a.py', 'locked', 'notes.txt'],
            });
          } finally {
            await Promise.all(locked.map((abs) => chmod(abs, 0o755)));
          }
          await indexWith(graph.engine(), target, root);
          expect(await graph.lines()).toEqual(await freshLines(root));
          await expectVerifyPasses(graph, root);
        },
      );

      // An orphan (decision 291: code nodes with no FILE, a stored revision of '') under an unreadable
      // directory has no stored revision: it is neither written as a FILE nor made an error FILE, and
      // its code is not removed while the directory cannot be read.
      it.skipIf(process.getuid?.() === 0)(
        'an orphan under an unreadable directory: no FILE is written for it, and its code stays',
        async () => {
          const root = await treeIn(roots, {
            ...FILES,
            'locked/d.py': 'def h():\n    return 4\n',
            'locked/o.py': 'def o():\n    return 5\n',
          });
          const graph = await harness.graph('removals unreadable orphan');
          const engine = graph.engine();
          await indexWith(engine, target, root);
          await rm(join(root, 'locked', 'o.py'));
          graph.loseAt('delete-file');
          await expect(indexWith(engine, target, root)).rejects.toThrow(/lost at delete-file/);
          graph.loseAt(undefined);
          const orphaned = await graph.lines();
          expect(filePaths(orphaned)).not.toContain('locked/o.py');
          expect(ownedBy(orphaned, 'locked/o.py')).not.toEqual([]);
          await chmod(join(root, 'locked'), 0o000);
          try {
            const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
            expectWrites(ops, { removals: [], deletes: [] });
            const merge = ops.find((op) => op.kind === 'merge-filesystem');
            expect(
              merge?.kind === 'merge-filesystem' && merge.files.map((r) => r.key).toSorted(),
            ).toEqual(['a.py', 'b.py', 'locked/d.py', 'pkg/__init__.py', 'pkg/c.py']);
            expect(
              ops.flatMap((op) => (op.kind === 'replace-file' ? [op.file] : [])).toSorted(),
            ).toEqual(['a.py', 'b.py', 'locked/d.py', 'pkg/__init__.py', 'pkg/c.py']);
            const lines = await graph.lines();
            expect(filePaths(lines)).not.toContain('locked/o.py');
            expect(ownedBy(lines, 'locked/o.py')).toEqual(ownedBy(orphaned, 'locked/o.py'));
          } finally {
            await chmod(join(root, 'locked'), 0o755);
          }
          await indexWith(graph.engine(), target, root);
          expect(await graph.lines()).toEqual(await freshLines(root));
          await expectVerifyPasses(graph, root);
        },
      );

      it('a deleted directory: its DIRECTORY, every DIRECTORY and FILE under it and their code leave', async () => {
        // pkg/sub holds only a directory: no FILE's parent names it.
        const root = await treeIn(roots, {
          ...FILES,
          'pkg/data.txt': 'data\n',
          'pkg/sub/deeper/x.py': 'X = 1\n',
        });
        const graph = await harness.graph('removals dir');
        await indexWith(graph.engine(), target, root);
        await rm(join(root, 'pkg'), { recursive: true });
        const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
        expectWrites(ops, {
          removals: [
            'pkg',
            'pkg/__init__.py',
            'pkg/c.py',
            'pkg/data.txt',
            'pkg/sub',
            'pkg/sub/deeper',
            'pkg/sub/deeper/x.py',
          ],
          deletes: ['pkg/__init__.py', 'pkg/c.py', 'pkg/sub/deeper/x.py'],
        });
        const lines = await graph.lines();
        expect(filePaths(lines).filter((p) => p.startsWith('pkg/'))).toEqual([]);
        expect(
          pathsOf(lines, 'DIRECTORY').filter((p) => p === 'pkg' || p.startsWith('pkg/')),
        ).toEqual([]);
        expect([
          ...ownedBy(lines, 'pkg/c.py'),
          ...ownedBy(lines, 'pkg/__init__.py'),
          ...ownedBy(lines, 'pkg/sub/deeper/x.py'),
        ]).toEqual([]);
        expect(lines).toEqual(await freshLines(root));
        await expectVerifyPasses(graph, root);
      });

      it('a moved file is a delete plus a create', async () => {
        const root = await treeIn(roots, FILES);
        const graph = await harness.graph('removals move');
        await indexWith(graph.engine(), target, root);
        await rm(join(root, 'pkg/c.py'));
        await put(root, { 'lib/c.py': FILES['pkg/c.py'] });
        const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
        expectWrites(ops, { removals: ['pkg/c.py'], deletes: ['pkg/c.py'] });
        const lines = await graph.lines();
        expect(filePaths(lines)).toContain('lib/c.py');
        expect(filePaths(lines)).not.toContain('pkg/c.py');
        expect(ownedBy(lines, 'pkg/c.py')).toEqual([]);
        expect(lines).toEqual(await freshLines(root));
        await expectVerifyPasses(graph, root);
      });

      it('nothing changed: nothing is removed and the graph is the same', async () => {
        const root = await treeIn(roots, FILES);
        const graph = await harness.graph('removals unchanged');
        await indexWith(graph.engine(), target, root);
        const before = await graph.lines();
        const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
        expectWrites(ops, { removals: [], deletes: [] });
        expect(await graph.lines()).toEqual(before);
        expect(before).toEqual(await freshLines(root));
        await expectVerifyPasses(graph, root);
      });

      it("a deleted callee: the caller's CALLS edge and resolution are a watch delete's", async () => {
        const root = await treeIn(roots, FILES);
        const graph = await harness.graph('removals caller');
        await indexWith(graph.engine(), target, root);
        const callerBefore = ownedBy(await graph.lines(), 'b.py');
        expect(callerBefore.some((l) => l.includes('"CALLS"'))).toBe(true);

        // The same delete through a running watch, on its own graph (C-ENGINE decisions 138, 139).
        const watched = await harness.graph('removals caller watch');
        const backend = firingBackend();
        const engine = watched.engine({ watchBackend: backend });
        await indexWith(engine, target, root);
        const session = await engine.connect(target, { readOnly: false });
        const events: WatchEvent[] = [];
        const controller = new AbortController();
        const watching = engine.watch(
          { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
          (e) => events.push(e),
          controller.signal,
        );
        try {
          await until(() => events.some((e) => e.kind === 'ready'), 'ready');
          await rm(join(root, 'a.py'));
          backend.fire({
            kind: 'deleted',
            path: join(root, 'a.py'),
            entry: 'file',
            observedAt: Date.now(),
          });
          // The batch event can precede the mirror's last write by a tick: wait for the outcome a
          // watch delete must reach, the caller's CALLS edge gone (a timeout fails the test).
          await until(
            async () => !ownedBy(await watched.lines(), 'b.py').some((l) => l.includes('"CALLS"')),
            "the caller's re-resolve",
          );
        } finally {
          controller.abort();
          await watching;
          await session.close();
        }

        await indexWith(graph.engine(), target, root);
        const caller = ownedBy(await graph.lines(), 'b.py');
        expect(caller.some((l) => l.includes('"CALLS"'))).toBe(false);
        expect(caller).not.toEqual(callerBefore);
        expect(caller).toEqual(ownedBy(await watched.lines(), 'b.py'));
        expect(await graph.lines()).toEqual(await freshLines(root));
      });

      describe('code nodes whose FILE is gone (decision 291)', () => {
        it('made on an index: verify reports the path as extra, a fresh index removes it, verify passes', async () => {
          const { root, graph } = await orphanOnIndex('orphan index');
          // b.py, pkg/__init__.py and pkg/c.py on disk; the graph holds those and a.py's code.
          expect(
            checkOf(await verifyWith(graph.engine(), target, root), 'filesystem-reconciliation'),
          ).toMatchObject({ state: 'fail', observed: 4, expected: 3, localisedTo: ['.'] });
          const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
          expectWrites(ops, { removals: ['a.py'], deletes: ['a.py'] });
          const lines = await graph.lines();
          expect(ownedBy(lines, 'a.py')).toEqual([]);
          expect(lines).toEqual(await freshLines(root));
          await expectVerifyPasses(graph, root);
        });

        // The watch writes the delete-file first: lost there, nothing landed, so FILE a.py and its
        // code stay; lost at the merge-filesystem after it, the code went and FILE a.py stays.
        for (const [kind, codeLeft] of [
          ['delete-file', true],
          ['merge-filesystem', false],
        ] as const) {
          // A delete-file only for a path that still holds code (decision 291's entry).
          it(`a watch delete lost at its ${kind}: verify fails, a fresh index repairs it`, async () => {
            const { root, graph } = await watchDeleteLostAt(`watch lost ${kind}`, kind);
            const left = await graph.lines();
            expect(filePaths(left)).toContain('a.py');
            expect(ownedBy(left, 'a.py').length > 0).toBe(codeLeft);
            expect(
              checkOf(await verifyWith(graph.engine(), target, root), 'filesystem-reconciliation'),
            ).toMatchObject({ state: 'fail', observed: 4, expected: 3, localisedTo: ['.'] });
            const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
            expectWrites(ops, { removals: ['a.py'], deletes: codeLeft ? ['a.py'] : [] });
            expect(await graph.lines()).toEqual(await freshLines(root));
            await expectVerifyPasses(graph, root);
          });
        }

        it('the path is on disk again: the index replaces the orphans, never a second copy', async () => {
          const { root, graph } = await orphanOnIndex('orphan on disk');
          // The file comes back, edited: its old code must not survive beside the new.
          await writeFile(join(root, 'a.py'), A_EDITED);
          // a.py is on disk but the graph has no FILE for it: its orphans' row never stands for the
          // file, which counts as missing; their revision_id is '', so revision-reconciliation fails.
          const before = await verifyWith(graph.engine(), target, root);
          expect(checkOf(before, 'filesystem-reconciliation')).toMatchObject({
            state: 'fail',
            observed: 3,
            expected: 4,
            localisedTo: ['.'],
          });
          expect(checkOf(before, 'revision-reconciliation').state).toBe('fail');
          // On disk, so not a removal: the replace-file replaces the orphans; no delete-file.
          const ops = await writesOf(graph, () => indexWith(graph.engine(), target, root));
          expectWrites(ops, { removals: [], deletes: [] });
          const lines = await graph.lines();
          const fresh = await freshLines(root);
          // a.py's nodes are exactly the fresh index's: the old f() is gone, nothing is doubled.
          expect(ownedBy(lines, 'a.py')).toEqual(ownedBy(fresh, 'a.py'));
          expect(lines).toEqual(fresh);
          await expectVerifyPasses(graph, root);
        });

        it("a fresh engine's watch: its initial batch removes a deleted file and orphans", async () => {
          const { root, graph } = await orphanOnIndex('fresh watch');
          await rm(join(root, 'pkg/c.py'));
          const backend = firingBackend();
          const engine = graph.engine({ watchBackend: backend });
          const session = await engine.connect(target, { readOnly: false });
          const events: WatchEvent[] = [];
          const controller = new AbortController();
          const from = graph.writes().length;
          const watching = engine.watch(
            { config: { root, trailingMs: 5, ceilingMs: 50 }, session },
            (e) => events.push(e),
            controller.signal,
          );
          try {
            await until(() => events.some((e) => e.kind === 'ready'), 'ready');
          } finally {
            controller.abort();
            await watching;
            await session.close();
          }
          expectWrites(graph.writes().slice(from), {
            removals: ['a.py', 'pkg/c.py'],
            deletes: ['a.py', 'pkg/c.py'],
          });
          expect(await graph.lines()).toEqual(await freshLines(root));
          await expectVerifyPasses(graph, root);
        });
      });
    },
  );
}
