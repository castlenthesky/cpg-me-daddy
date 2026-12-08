// index() under an injected read error (BMO-188, controller decisions 348b, 348c; post-implementation,
// from the sabotage of bf6d483): a .gitignore whose rules read fails and whose read as a file then
// succeeds is both listed unreadable and walked. engine.ts's spec keeps only a stored FILE the walk
// did not emit, so the walked one is written once, at the revision the walk read. No test can make
// the kernel answer EIO on demand, so node:fs/promises is wrapped as walker-retry.test.ts wraps it.

import { createHash } from 'node:crypto';
import * as realFs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMemoryStore, type MemoryStore } from '@cpg/sink';
import type { WriteOp } from '@cpg/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEngine } from './engine';
import type { IndexReport, StoreTarget } from './port';

const faults = new Map<string, Error[]>();
function takeFault(fn: string, path: unknown): void {
  const error = faults.get(`${fn} ${String(path)}`)?.shift();
  if (error !== undefined) throw error;
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      takeFault('readFile', args[0]);
      return fs.readFile(...args);
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  faults.clear();
  await Promise.all(roots.splice(0).map((r) => realFs.rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await realFs.mkdtemp(join(tmpdir(), 'cpg-unreadable-faults-'));
  roots.push(root);
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await realFs.mkdir(dirname(abs), { recursive: true });
    await realFs.writeFile(abs, contents);
  }
  return root;
}

/** Queues `codes` for readFile on `root/path`, each a Node-style error naming the absolute path. */
function failRead(root: string, path: string, ...codes: string[]): void {
  const abs = join(root, ...path.split('/'));
  faults.set(
    `readFile ${abs}`,
    codes.map((code, n) =>
      Object.assign(new Error(`${code}: injected ${String(n + 1)}, open '${abs}'`), { code }),
    ),
  );
}

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** One store kept across engines, every op recorded. */
function store() {
  const memory = createMemoryStore({ id: 'memory' });
  const ops: WriteOp[] = [];
  const sink: MemoryStore = {
    ...memory,
    write: async (op) => {
      ops.push(op);
      return memory.write(op);
    },
  };
  const index = async (root: string): Promise<IndexReport> => {
    const engine = createEngine(
      { version: '0', consumers: { inspect: false, store: 'memory', vscode: false } },
      { memoryStore: sink, extractBuild: async () => 'b' },
    );
    const session = await engine.connect(TARGET, { readOnly: false });
    return engine.index(
      { config: { root }, session, resumeFrom: null },
      () => undefined,
      new AbortController().signal,
    );
  };
  return { memory, ops, index };
}

describe('index and a .gitignore read twice (BMO-188)', () => {
  it('a stored .gitignore its rules read cannot read, then walked, is written once at the walked revision', async () => {
    const root = await tree({ '.gitignore': 'gen/\n', 'a.py': 'A = 1\n' });
    const s = store();
    await s.index(root);
    const from = s.ops.length;
    await realFs.writeFile(join(root, '.gitignore'), 'build/\n');
    // The rules read fails twice (EIO is read once more), and the read as a file succeeds.
    failRead(root, '.gitignore', 'EIO', 'EIO');
    const report = await s.index(root);
    const reason = "EIO: injected 2, open '.gitignore'";
    expect(report.unreadable).toEqual([{ path: '.gitignore', entry: 'file', reason }]);
    expect(report.warnings[0]).toBe(
      `unreadable, so nothing stored at or under them was removed: .gitignore (${reason})`,
    );
    const merges = s.ops.slice(from).filter((op) => op.kind === 'merge-filesystem');
    expect(
      merges.flatMap((op) => op.files.map((row) => [row.key, row.properties['revision_id']])),
    ).toEqual([
      ['.gitignore', sha256('build/\n')],
      ['a.py', sha256('A = 1\n')],
    ]);
    const graph = await s.memory.readAll();
    expect(
      graph.nodes
        .filter((n) => n.type === 'FILE' && n.data?.['path'] === '.gitignore')
        .map((n) => n.data?.['revision_id']),
    ).toEqual([sha256('build/\n')]);
  });
});
