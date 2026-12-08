// index() and what the walk cannot read (BMO-188, controller decisions 348b, 348c; C-STORE INV-26 as
// written): unreadable is never deleted. A stored FILE of a covered language at or under an
// unreadable path stays, as an error FILE `unreadable: <reason>` at its stored revision with no code;
// one of no covered language stays as stored; a stored DIRECTORY under an unreadable directory is
// marked `error`; a path never stored is only named; an unreadable root rejects with nothing written.
// Root reads through any permission, so every case runs as a normal user only; each chmod is undone
// before the tree is removed. Expected values come from the spec in engine.ts and walker.ts and an
// independent sha256 of the bytes.

import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import { engineFailureOf } from './falkor-session';
import type { IndexReport, StoreTarget } from './port';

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

/** One store kept across engines (as a graph outlives `cpg index` runs), every op recorded. */
function store() {
  const memory = createMemoryStore({ id: 'memory' });
  const ops: WriteOp[] = [];
  const sink: MemoryStore = { ...memory, write: (op) => (ops.push(op), memory.write(op)) };
  let builds = 0;
  const engine = () =>
    createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      { memoryStore: sink, extractBuild: async () => `b${String((builds += 1))}` },
    );
  const index = async (root: string, dryRun = false): Promise<IndexReport> => {
    const e = engine();
    const session = dryRun ? null : await e.connect(TARGET, { readOnly: false });
    return e.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
  };
  return { memory, ops, index, builds: () => builds };
}

const ofType = (g: GraphPayload, type: string): GraphNode[] =>
  g.nodes.filter((n) => n.type === type);
const byPath = (g: GraphPayload, type: string): Map<unknown, GraphNode['data']> =>
  new Map(ofType(g, type).map((n) => [n.data?.['path'], n.data]));
const codeOf = (g: GraphPayload, file: string): string[] =>
  g.nodes.filter((n) => n.data?.['file'] === file).map((n) => n.id);
const edgeSet = (g: GraphPayload): string[] =>
  g.edges.map((e) => `${e.type} ${e.source} ${e.target}`).toSorted();

const E = 'def g():\n    return 2\n';
const D = 'def h():\n    return 3\n';
const S = 'S = 1\n';
const TREE = {
  'a.py': 'from e import g\n\n\ndef f():\n    return g()\n',
  'e.py': E,
  'notes.txt': 'n\n',
  'locked/d.py': D,
  'locked/readme.txt': 'r\n',
  'locked/sub/s.py': S,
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
        ['e.py', 'locked/d.py', 'locked/sub/s.py'].map((p) => {
          const d = files.get(p);
          return [p, d?.['status'], d?.['error_reason'], d?.['revision_id'], codeOf(graph, p)];
        }),
      ).toEqual([
        ['e.py', 'error', `unreadable: ${R.e}`, sha256(E), []],
        ['locked/d.py', 'error', `unreadable: ${R.locked}`, sha256(D), []],
        ['locked/sub/s.py', 'error', `unreadable: ${R.locked}`, sha256(S), []],
      ]);
      // Not covered: left exactly as stored.
      for (const p of ['notes.txt', 'locked/readme.txt']) {
        expect(files.get(p)).toEqual(byPath(first, 'FILE').get(p));
      }
      const dirs = byPath(graph, 'DIRECTORY');
      expect(['.', 'locked', 'locked/sub'].map((p) => dirs.get(p)?.['status'])).toEqual([
        'ready',
        'error',
        'error',
      ]);

      // The writes: one merge-filesystem removing nothing, a.py's replace-file, then the error FILEs
      // in code-unit order, each with the run's build; no delete-file.
      const ops = s.ops.slice(from);
      expect(ops[0]?.kind === 'merge-filesystem' && ops[0].removals).toEqual([]);
      expect(
        ops.slice(1).map((op) => (op.kind === 'replace-file' ? `${op.file} ${op.build}` : op.kind)),
      ).toEqual(['a.py b2', 'e.py b2', 'locked/d.py b2', 'locked/sub/s.py b2']);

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
    await lock(root, 'b.py');
    const s = store();
    const report = await s.index(root, true);
    expect(report.unreadable).toEqual([
      { path: 'b.py', entry: 'file', reason: denied('open', 'b.py') },
    ]);
    expect(report.warnings[0]).toBe(
      `unreadable, so nothing stored at or under them was removed: b.py (${denied('open', 'b.py')})`,
    );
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
      const root = await tree({
        'tsconfig.json': '{}',
        'a.ts': 'export const a = 1;\n',
        'pyproject.toml': '[project]\nrequires-python = ">=3.12"\n',
        'b.py': 'B = 1\n',
      });
      await lock(root, 'tsconfig.json', 'pyproject.toml');
      const report = await store().index(root, true);
      expect(report.warnings).toContain(
        'ts config: tsconfig.json: could not be read as UTF-8 text',
      );
      expect(report.python.targets.map((t) => [t.source, t.note])).toEqual([
        ['pyproject.toml', 'pyproject.toml: could not be read as UTF-8 text'],
      ]);
    },
  );
});
