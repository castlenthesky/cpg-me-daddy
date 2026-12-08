// index() and what the walk cannot read (BMO-188, controller decisions 348b, 348c; C-STORE INV-26 as
// written): unreadable is never deleted. A stored FILE of a covered language at or under an
// unreadable path stays, as an error FILE `unreadable: <reason>` at its stored revision with no code;
// one of no covered language stays as stored; a stored DIRECTORY under an unreadable directory is
// marked `error`; a path never stored is only named; an unreadable root rejects with nothing written.
// Root reads through any permission, so every case runs as a normal user only; each chmod is undone
// before the tree is removed. Expected values come from the spec in engine.ts and walker.ts and an
// independent sha256 of the bytes.

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp, WriteReceipt } from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import { engineFailureOf } from './falkor-session';
import type { IndexProgress, IndexReport, StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const byCodeUnit = (a: unknown, b: unknown): number =>
  String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
const denied = (syscall: string, path: string): string =>
  `EACCES: permission denied, ${syscall} '${path}'`;

const roots: string[] = [];
const locks: { abs: string; mode: number }[] = [];
afterEach(async () => {
  await Promise.all(locks.splice(0).map(({ abs, mode }) => chmod(abs, mode)));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-unreadable-'));
  roots.push(root);
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, contents);
  }
  return root;
}

/** chmod 000 each path (`''` is the root); afterEach, or `unlock`, gives the mode back. */
async function lock(root: string, ...paths: string[]): Promise<void> {
  for (const path of paths) {
    const abs = path === '' ? root : join(root, ...path.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- one chmod after another, in order
    await chmod(abs, 0o000);
    locks.push({ abs, mode: path === '' || !path.includes('.') ? 0o755 : 0o644 });
  }
}
const unlock = async (): Promise<void> => {
  await Promise.all(locks.splice(0).map(({ abs, mode }) => chmod(abs, mode)));
};

/** One store kept across engines (as a graph outlives `cpg index` runs), every op and receipt recorded. */
function store() {
  const memory = createMemoryStore({ id: 'memory' });
  const ops: WriteOp[] = [];
  const receipts: WriteReceipt[] = [];
  const sink: MemoryStore = {
    ...memory,
    write: async (op) => {
      ops.push(op);
      const receipt = await memory.write(op);
      receipts.push(receipt);
      return receipt;
    },
  };
  let builds = 0;
  const engine = () =>
    createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      { memoryStore: sink, extractBuild: async () => `b${String((builds += 1))}` },
    );
  /** One index; `abortAt` fires the run's signal when that progress phase arrives. */
  const index = async (
    root: string,
    dryRun = false,
    abortAt?: IndexProgress['phase'],
  ): Promise<IndexReport> => {
    const e = engine();
    const session = dryRun ? null : await e.connect(TARGET, { readOnly: false });
    const controller = new AbortController();
    return e.index(
      { config: { root }, session, resumeFrom: null },
      (p) => {
        if (p.phase === abortAt) controller.abort();
      },
      controller.signal,
    );
  };
  return { memory, ops, receipts, index, builds: () => builds };
}

/** The one merge-filesystem op among `ops`: its FILE rows and DIRECTORY rows, its links and removals. */
function mergeOf(ops: readonly WriteOp[]) {
  const merges = ops.filter((op) => op.kind === 'merge-filesystem');
  expect(merges.length).toBe(1);
  const [merge] = merges;
  if (merge?.kind !== 'merge-filesystem') throw new Error('no merge-filesystem op');
  return {
    files: merge.files.map((r) => [
      r.key,
      r.properties['revision_id'],
      r.properties['content_hash'],
    ]),
    directories: merge.directories.map((r) => [r.key, r.properties['status']]),
    links: merge.links.map((l) => `${l.fromKey} ${l.toKey}`).toSorted(byCodeUnit),
    removals: [...merge.removals].toSorted(byCodeUnit),
  };
}
const fileOps = (ops: readonly WriteOp[]): string[] =>
  ops.map((op) =>
    op.kind === 'replace-file' || op.kind === 'delete-file' ? `${op.kind} ${op.file}` : op.kind,
  );

const ofType = (g: GraphPayload, type: string): GraphNode[] =>
  g.nodes.filter((n) => n.type === type);
const byPath = (g: GraphPayload, type: string): Map<unknown, GraphNode['data']> =>
  new Map(ofType(g, type).map((n) => [n.data?.['path'], n.data]));
const codeOf = (g: GraphPayload, file: string): string[] =>
  g.nodes.filter((n) => n.data?.['file'] === file).map((n) => n.id);
const edgeSet = (g: GraphPayload): string[] =>
  g.edges.map((e) => `${e.type} ${e.source} ${e.target}`).toSorted();

const A = 'from e import g\n\n\ndef f():\n    return g()\n';
const E = 'def g():\n    return 2\n';
const D = 'def h():\n    return 3\n';
const S = 'S = 1\n';
const M = 'M = 1\n';
// locked/mid holds no FILE of its own: only its DIRECTORY says it is there.
const TREE = {
  'a.py': A,
  'e.py': E,
  'notes.txt': 'n\n',
  'locked/d.py': D,
  'locked/readme.txt': 'r\n',
  'locked/sub/s.py': S,
  'locked/mid/leaf/m.py': M,
};

const AS_ROOT = process.getuid?.() === 0;

describe('index keeps and marks what it cannot read (BMO-188)', () => {
  it.skipIf(AS_ROOT)(
    'a second index: kept, marked, nothing removed; readable again, all ready',
    async () => {
      const root = await tree(TREE);
      const s = store();
      await s.index(root);
      const first = await s.memory.readAll();
      expect(codeOf(first, 'e.py')).not.toEqual([]);
      const from = s.ops.length;

      await lock(root, 'e.py', 'locked', 'notes.txt');
      const report = await s.index(root);
      const graph = await s.memory.readAll();

      const R = {
        e: denied('open', 'e.py'),
        locked: denied('scandir', 'locked'),
        notes: denied('open', 'notes.txt'),
      };
      expect(report.unreadable).toEqual([
        { path: 'e.py', entry: 'file', reason: R.e },
        { path: 'locked', entry: 'directory', reason: R.locked },
        { path: 'notes.txt', entry: 'file', reason: R.notes },
      ]);
      expect(report.warnings[0]).toBe(
        'unreadable, so nothing stored at or under them was removed: ' +
          `e.py (${R.e}), locked (${R.locked}), notes.txt (${R.notes})`,
      );
      expect(report.walk).toMatchObject({ filesSeen: 3, filesIndexed: 1, filesFailed: 2 });
      expect(report.files.map((f) => f.path)).toEqual(['a.py']);

      // Every FILE and DIRECTORY, every HAS_ENTRY: nothing removed.
      expect([...byPath(graph, 'FILE').keys()].toSorted(byCodeUnit)).toEqual(
        [...byPath(first, 'FILE').keys()].toSorted(byCodeUnit),
      );
      expect(edgeSet(graph).filter((e) => e.startsWith('HAS_ENTRY'))).toEqual(
        edgeSet(first).filter((e) => e.startsWith('HAS_ENTRY')),
      );
      // Covered and kept: error FILEs at their stored revision, with no code.
      const files = byPath(graph, 'FILE');
      expect(
        ['e.py', 'locked/d.py', 'locked/mid/leaf/m.py', 'locked/sub/s.py'].map((p) => {
          const d = files.get(p);
          return [p, d?.['status'], d?.['error_reason'], d?.['revision_id'], codeOf(graph, p)];
        }),
      ).toEqual([
        ['e.py', 'error', `unreadable: ${R.e}`, sha256(E), []],
        ['locked/d.py', 'error', `unreadable: ${R.locked}`, sha256(D), []],
        ['locked/mid/leaf/m.py', 'error', `unreadable: ${R.locked}`, sha256(M), []],
        ['locked/sub/s.py', 'error', `unreadable: ${R.locked}`, sha256(S), []],
      ]);
      // Not covered: left exactly as stored.
      for (const p of ['notes.txt', 'locked/readme.txt']) {
        expect(files.get(p)).toEqual(byPath(first, 'FILE').get(p));
      }
      const dirs = byPath(graph, 'DIRECTORY');
      expect(
        ['.', 'locked', 'locked/mid', 'locked/mid/leaf', 'locked/sub'].map(
          (p) => dirs.get(p)?.['status'],
        ),
      ).toEqual(['ready', 'error', 'error', 'error', 'error']);

      // The writes: one merge-filesystem removing nothing, a.py's replace-file, then the error FILEs
      // in code-unit order, each with the run's build; no delete-file.
      const ops = s.ops.slice(from);
      expect(ops[0]?.kind).toBe('merge-filesystem');
      expect(
        ops.slice(1).map((op) => (op.kind === 'replace-file' ? `${op.file} ${op.build}` : op.kind)),
      ).toEqual([
        'a.py b2',
        'e.py b2',
        'locked/d.py b2',
        'locked/mid/leaf/m.py b2',
        'locked/sub/s.py b2',
      ]);
      // The merge carries every kept FILE, covered or not, at its stored revision after the walk's
      // files, and every DIRECTORY under `locked` as error after the walk's, each in code-unit order,
      // each linked from its parent: a store that did not hold them would hold them as stored.
      expect(mergeOf(ops)).toEqual({
        files: [
          ['a.py', sha256(A), sha256(A)],
          ['e.py', sha256(E), sha256(E)],
          ['locked/d.py', sha256(D), sha256(D)],
          ['locked/mid/leaf/m.py', sha256(M), sha256(M)],
          ['locked/readme.txt', sha256('r\n'), sha256('r\n')],
          ['locked/sub/s.py', sha256(S), sha256(S)],
          ['notes.txt', sha256('n\n'), sha256('n\n')],
        ],
        directories: [
          ['.', 'ready'],
          ['locked', 'error'],
          ['locked/mid', 'error'],
          ['locked/mid/leaf', 'error'],
          ['locked/sub', 'error'],
        ],
        links: [
          '. a.py',
          '. e.py',
          '. locked',
          '. notes.txt',
          'locked locked/d.py',
          'locked locked/mid',
          'locked locked/readme.txt',
          'locked locked/sub',
          'locked/mid locked/mid/leaf',
          'locked/mid/leaf locked/mid/leaf/m.py',
          'locked/sub locked/sub/s.py',
        ],
        removals: [],
      });
      // Every receipt of the run is counted, the error FILEs' included.
      const receipts = s.receipts.slice(from);
      const sum = (key: 'nodesWritten' | 'edgesWritten'): number =>
        receipts.reduce((n, r) => n + r[key], 0);
      expect(receipts.slice(2).reduce((n, r) => n + r.nodesWritten, 0)).toBeGreaterThan(0);
      expect([report.nodesWritten, report.edgesWritten]).toEqual([
        sum('nodesWritten'),
        sum('edgesWritten'),
      ]);

      await unlock();
      const again = await s.index(root);
      const healed = await s.memory.readAll();
      expect([again.unreadable, again.warnings.filter((w) => w.startsWith('unreadable'))]).toEqual([
        [],
        [],
      ]);
      expect(ofType(healed, 'DIRECTORY').map((n) => n.data?.['status'])).not.toContain('error');
      expect(ofType(healed, 'FILE').map((n) => n.data?.['status'])).not.toContain('error');
      expect(ofType(healed, 'FILE').filter((n) => n.data?.['error_reason'] !== undefined)).toEqual(
        [],
      );
      expect(healed.nodes.map((n) => n.id).toSorted()).toEqual(
        first.nodes.map((n) => n.id).toSorted(),
      );
      expect(edgeSet(healed)).toEqual(edgeSet(first));
    },
  );

  it.skipIf(AS_ROOT)(
    'what is truly gone is still removed beside an unreadable path, a sibling sharing its prefix included',
    async () => {
      const root = await tree({
        'a.py': 'A = 1\n',
        'locked/d.py': D,
        'locked2.py': 'L = 2\n',
        'lockedx/x.py': 'X = 1\n',
        'swap/w.py': 'W = 1\n',
        'gone.txt': 'g\n',
      });
      const s = store();
      await s.index(root);
      const from = s.ops.length;
      // Gone: locked2.py, lockedx, gone.txt, and the directory swap, now a file it cannot read: an
      // unreadable FILE covers its own path only, never paths under it.
      await Promise.all(['locked2.py', 'gone.txt'].map((p) => unlink(join(root, p))));
      await Promise.all(['lockedx', 'swap'].map((p) => rm(join(root, p), { recursive: true })));
      await writeFile(join(root, 'swap'), 'now a file\n');
      await lock(root, 'locked', 'swap');
      const report = await s.index(root);
      const graph = await s.memory.readAll();
      expect(report.unreadable).toEqual([
        { path: 'locked', entry: 'directory', reason: denied('scandir', 'locked') },
        { path: 'swap', entry: 'file', reason: denied('open', 'swap') },
      ]);
      expect([...byPath(graph, 'FILE').keys()].toSorted(byCodeUnit)).toEqual([
        'a.py',
        'locked/d.py',
      ]);
      expect(byPath(graph, 'DIRECTORY').has('lockedx')).toBe(false);
      expect(['locked2.py', 'lockedx/x.py', 'swap/w.py'].flatMap((p) => codeOf(graph, p))).toEqual(
        [],
      );
      const ops = s.ops.slice(from);
      expect(mergeOf(ops).removals).toEqual([
        'gone.txt',
        'locked2.py',
        'lockedx',
        'lockedx/x.py',
        'swap/w.py',
      ]);
      // The kept error FILE is written before every delete-file.
      expect(fileOps(ops).slice(0, 3)).toEqual([
        'merge-filesystem',
        'replace-file a.py',
        'replace-file locked/d.py',
      ]);
      expect(fileOps(ops).slice(3).toSorted(byCodeUnit)).toEqual([
        'delete-file locked2.py',
        'delete-file lockedx/x.py',
        'delete-file swap/w.py',
      ]);
    },
  );

  it.skipIf(AS_ROOT)('reports, warns and writes in code-unit order, not walk order', async () => {
    // The walk lists `a` (and a/locked under it) before `a.py`; in code units `a.py` comes first.
    const root = await tree({ 'a.py': E, 'a/locked/d.py': D, 'a/ok.py': S });
    const s = store();
    await s.index(root);
    const from = s.ops.length;
    await lock(root, 'a.py', 'a/locked');
    const report = await s.index(root);
    const R = { file: denied('open', 'a.py'), dir: denied('scandir', 'a/locked') };
    expect(report.unreadable).toEqual([
      { path: 'a.py', entry: 'file', reason: R.file },
      { path: 'a/locked', entry: 'directory', reason: R.dir },
    ]);
    expect(report.warnings[0]).toBe(
      `unreadable, so nothing stored at or under them was removed: a.py (${R.file}), a/locked (${R.dir})`,
    );
    const ops = s.ops.slice(from);
    expect(fileOps(ops)).toEqual([
      'merge-filesystem',
      'replace-file a/ok.py',
      'replace-file a.py',
      'replace-file a/locked/d.py',
    ]);
    expect(mergeOf(ops).files.map(([path]) => path)).toEqual(['a/ok.py', 'a.py', 'a/locked/d.py']);
  });

  it.skipIf(AS_ROOT)(
    'an interrupted run reports and warns of them too, sorted, and writes nothing',
    async () => {
      const root = await tree({ 'a.py': E, 'a/locked/d.py': D, 'b.py': S });
      await lock(root, 'a.py', 'a/locked');
      const s = store();
      const report = await s.index(root, false, 'walked');
      const R = { file: denied('open', 'a.py'), dir: denied('scandir', 'a/locked') };
      expect(report.interrupted).toBe(true);
      expect(report.unreadable).toEqual([
        { path: 'a.py', entry: 'file', reason: R.file },
        { path: 'a/locked', entry: 'directory', reason: R.dir },
      ]);
      expect(report.warnings[0]).toBe(
        `unreadable, so nothing stored at or under them was removed: a.py (${R.file}), a/locked (${R.dir})`,
      );
      expect(s.ops).toEqual([]);
    },
  );

  it.skipIf(AS_ROOT)(
    'paths never stored are named, not written: no FILE without a revision',
    async () => {
      const root = await tree({ 'a.py': 'A = 1\n', 'new.py': 'N = 1\n', 'dir2/x.py': 'X = 1\n' });
      await lock(root, 'new.py', 'dir2');
      const s = store();
      const report = await s.index(root);
      const graph = await s.memory.readAll();
      expect(report.unreadable).toEqual([
        { path: 'dir2', entry: 'directory', reason: denied('scandir', 'dir2') },
        { path: 'new.py', entry: 'file', reason: denied('open', 'new.py') },
      ]);
      expect([...byPath(graph, 'FILE').keys()]).toEqual(['a.py']);
      expect(byPath(graph, 'DIRECTORY').get('dir2')).toMatchObject({ status: 'error' });
      expect(s.ops.filter((op) => op.kind === 'replace-file').map((op) => op.file)).toEqual([
        'a.py',
      ]);
    },
  );

  it.skipIf(AS_ROOT)('a dry run names them and warns too, and writes no error FILE', async () => {
    const root = await tree({ 'a.py': 'A = 1\n', 'b.py': 'B = 1\n' });
    const s = store();
    await s.index(root);
    const before = await s.memory.readAll();
    const written = s.ops.length;
    await lock(root, 'b.py');
    const report = await s.index(root, true);
    expect(report.unreadable).toEqual([
      { path: 'b.py', entry: 'file', reason: denied('open', 'b.py') },
    ]);
    expect(report.warnings[0]).toBe(
      `unreadable, so nothing stored at or under them was removed: b.py (${denied('open', 'b.py')})`,
    );
    // The store the earlier index wrote is never sent a write by a dry run.
    expect(s.ops.length).toBe(written);
    expect(await s.memory.readAll()).toEqual(before);
  });

  it.skipIf(AS_ROOT)(
    'an unreadable root rejects as workspace, before any write, dry run or not',
    async () => {
      const root = await tree(TREE);
      const s = store();
      await s.index(root);
      const before = await s.memory.readAll();
      const written = s.ops.length;
      await lock(root, '');
      for (const dryRun of [false, true]) {
        // oxlint-disable-next-line no-await-in-loop -- one run after the other
        const caught: unknown = await s.index(root, dryRun).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(engineFailureOf(caught)).toEqual({
          kind: 'workspace',
          path: root,
          message: `workspace root cannot be read: ${root}: ${denied('scandir', '.')}`,
        });
      }
      expect(s.ops.length).toBe(written);
      expect(await s.memory.readAll()).toEqual(before);
    },
  );

  it.skipIf(AS_ROOT)(
    'extractBuild is asked when the only covered files are kept error FILEs',
    async () => {
      const root = await tree({ 'e.py': E, 'notes.txt': 'n\n' });
      const s = store();
      await s.index(root);
      expect(s.builds()).toBe(1);
      await lock(root, 'e.py');
      await s.index(root);
      expect(s.builds()).toBe(2);
      const last = s.ops.at(-1);
      expect(last?.kind === 'replace-file' && [last.file, last.build]).toEqual(['e.py', 'b2']);
    },
  );

  it.skipIf(AS_ROOT)(
    'an unreadable tsconfig.json or pyproject.toml is unknown, as an undecodable one',
    async () => {
      const PY = '[project]\nrequires-python = ">=3.12"\n';
      const root = await tree({
        'package.json': '{}',
        'tsconfig.json': '{}',
        'a.ts': 'export const a = 1;\n',
        'pyproject.toml': PY,
        'b.py': 'B = 1\n',
        'pkg/tsconfig.json': '{}',
        'pkg/pyproject.toml': PY,
        'pkg/c.py': 'C = 1\n',
      });
      const CONFIGS = [
        'package.json',
        'pkg/pyproject.toml',
        'pkg/tsconfig.json',
        'pyproject.toml',
        'tsconfig.json',
      ];
      await lock(root, ...CONFIGS);
      const report = await store().index(root, true);
      expect(report.warnings[0]).toBe(
        'unreadable, so nothing stored at or under them was removed: ' +
          CONFIGS.map((p) => `${p} (${denied('open', p)})`).join(', '),
      );
      for (const p of ['package.json', 'pkg/tsconfig.json', 'tsconfig.json']) {
        expect(report.warnings).toContain(`ts config: ${p}: could not be read as UTF-8 text`);
      }
      expect(report.python.targets.map((t) => [t.source, t.note]).toSorted(byCodeUnit)).toEqual([
        ['pkg/pyproject.toml', 'pkg/pyproject.toml: could not be read as UTF-8 text'],
        ['pyproject.toml', 'pyproject.toml: could not be read as UTF-8 text'],
      ]);
    },
  );
});

// Post-implementation (sabotage of bf6d483): two rules of the spec in engine.ts no case above told
// apart from a wrong one.
describe('index keeps and marks what it cannot read: sabotage gaps (BMO-188)', () => {
  it.skipIf(AS_ROOT)(
    'a stored DIRECTORY at the path of an unreadable FILE stays as stored, never marked error',
    async () => {
      // Only a DIRECTORY strictly under an unreadable DIRECTORY is written as error; an unreadable
      // FILE covers its own path, so the DIRECTORY stored there is kept, as it was.
      const root = await tree({ 'a.py': 'A = 1\n', 'swap/w.py': 'W = 1\n' });
      const s = store();
      await s.index(root);
      const first = await s.memory.readAll();
      const from = s.ops.length;
      await rm(join(root, 'swap'), { recursive: true });
      await writeFile(join(root, 'swap'), 'now a file\n');
      await lock(root, 'swap');
      const report = await s.index(root);
      const graph = await s.memory.readAll();
      expect(report.unreadable).toEqual([
        { path: 'swap', entry: 'file', reason: denied('open', 'swap') },
      ]);
      expect(mergeOf(s.ops.slice(from)).directories).toEqual([['.', 'ready']]);
      expect(byPath(graph, 'DIRECTORY').get('swap')).toEqual(
        byPath(first, 'DIRECTORY').get('swap'),
      );
      expect(byPath(graph, 'DIRECTORY').get('swap')).toMatchObject({ status: 'ready' });
    },
  );

  it.skipIf(AS_ROOT)(
    'the DIRECTORYs under an unreadable directory are written in code-unit order, not the order stored',
    async () => {
      // The walk (and so the store) has them depth first: locked/a, locked/a/b, locked/a-c. In code
      // units '-' (0x2d) comes before '/' (0x2f): locked/a, locked/a-c, locked/a/b.
      const root = await tree({ 'locked/a/b/x.py': 'X = 1\n', 'locked/a-c/y.py': 'Y = 1\n' });
      const s = store();
      await s.index(root);
      const from = s.ops.length;
      await lock(root, 'locked');
      await s.index(root);
      const merge = mergeOf(s.ops.slice(from));
      expect(merge.directories).toEqual([
        ['.', 'ready'],
        ['locked', 'error'],
        ['locked/a', 'error'],
        ['locked/a-c', 'error'],
        ['locked/a/b', 'error'],
      ]);
      expect(merge.files.map(([path]) => path)).toEqual(['locked/a-c/y.py', 'locked/a/b/x.py']);
    },
  );
});
