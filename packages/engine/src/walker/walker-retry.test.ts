// walkWorkspace's reads under injected errors (BMO-188, controller decision 348c Q3): no test can make
// the kernel answer EBUSY or EIO on demand, so node:fs/promises is wrapped: each call first takes the
// next error queued for its (function, absolute path), else runs the real call.

import { createHash } from 'node:crypto';
import * as realFs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { walkWorkspace } from './walker';

const faults = new Map<string, Error[]>();
function takeFault(fn: string, path: unknown): void {
  const error = faults.get(`${fn} ${String(path)}`)?.shift();
  if (error !== undefined) throw error;
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    readdir: async (...args: Parameters<typeof fs.readdir>) => {
      takeFault('readdir', args[0]);
      return fs.readdir(...args);
    },
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      takeFault('readFile', args[0]);
      return fs.readFile(...args);
    },
    stat: async (...args: Parameters<typeof fs.stat>) => {
      takeFault('stat', args[0]);
      return fs.stat(...args);
    },
  };
});

const roots: string[] = [];
afterEach(async () => {
  faults.clear();
  await Promise.all(roots.splice(0).map((r) => realFs.rm(r, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = await realFs.mkdtemp(join(tmpdir(), 'cpg-walker-retry-'));
  roots.push(root);
  for (const [path, contents] of Object.entries(spec)) {
    const abs = join(root, ...path.split('/'));
    await realFs.mkdir(dirname(abs), { recursive: true });
    await realFs.writeFile(abs, contents);
  }
  return root;
}

/** Queues `codes` for `fn` on `root/path`, each a Node-style error naming the absolute path. */
function fail(root: string, fn: string, path: string, ...codes: string[]): void {
  const abs = join(root, ...path.split('/'));
  const syscall = fn === 'readdir' ? 'scandir' : fn === 'stat' ? 'stat' : 'open';
  faults.set(
    `${fn} ${abs}`,
    codes.map((code, n) =>
      Object.assign(new Error(`${code}: injected ${String(n + 1)}, ${syscall} '${abs}'`), { code }),
    ),
  );
}

const languageOf = (path: string): string | undefined =>
  path.endsWith('.py') ? 'python' : undefined;
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

describe('walkWorkspace reads through readPath (BMO-188)', () => {
  it('EBUSY, EMFILE, EAGAIN and EIO once each: every path is read on its one retry', async () => {
    const root = await tree({ 'a.py': 'A', 'pkg/b.py': 'B', 'pkg/c.py': 'C', 'd.py': 'D' });
    fail(root, 'readFile', 'a.py', 'EBUSY');
    fail(root, 'readdir', 'pkg', 'EMFILE');
    fail(root, 'stat', 'pkg/b.py', 'EAGAIN');
    fail(root, 'readFile', 'd.py', 'EIO');
    const r = await walkWorkspace({ root, languageOf });
    expect(r.files.map((f) => [f.path, f.revision_id])).toEqual([
      ['a.py', sha256('A')],
      ['d.py', sha256('D')],
      ['pkg/b.py', sha256('B')],
      ['pkg/c.py', sha256('C')],
    ]);
    expect([r.unreadable, r.stats.filesFailed, r.stats.directoriesUnreadable]).toEqual([[], 0, 0]);
  });

  it('EIO twice: unreadable with the retry error; EPERM once: unreadable, never retried', async () => {
    const root = await tree({ 'a.py': 'A', 'b.py': 'B', 'pkg/c.py': 'C' });
    fail(root, 'readFile', 'b.py', 'EIO', 'EIO');
    fail(root, 'readdir', 'pkg', 'EPERM');
    const r = await walkWorkspace({ root, languageOf });
    expect(r.unreadable).toEqual([
      { path: 'b.py', entry: 'file', reason: "EIO: injected 2, open 'b.py'" },
      { path: 'pkg', entry: 'directory', reason: "EPERM: injected 1, scandir 'pkg'" },
    ]);
    expect(r.files.map((f) => f.path)).toEqual(['a.py']);
    expect(r.stats).toMatchObject({ filesSeen: 2, filesFailed: 1, directoriesUnreadable: 1 });
  });

  it('ENOENT on a file lstat still finds (an atomic save) is read again and emitted', async () => {
    const root = await tree({ 'a.py': 'A' });
    fail(root, 'readFile', 'a.py', 'ENOENT');
    const r = await walkWorkspace({ root, languageOf });
    expect(r.files.map((f) => [f.path, f.revision_id])).toEqual([['a.py', sha256('A')]]);
    expect([r.unreadable, r.stats.filesSeen, r.stats.filesFailed]).toEqual([[], 1, 0]);
  });

  it('gone at the read after its stat: not seen; unreadable at its stat: seen, failed, listed', async () => {
    const root = await tree({ 'a.py': 'A', 'b.py': 'B', 'c.py': 'C' });
    fail(root, 'readFile', 'a.py', 'ENOENT', 'ENOENT');
    fail(root, 'stat', 'b.py', 'EPERM');
    const r = await walkWorkspace({ root, languageOf });
    expect(r.files.map((f) => f.path)).toEqual(['c.py']);
    expect(r.unreadable).toEqual([
      { path: 'b.py', entry: 'file', reason: "EPERM: injected 1, stat 'b.py'" },
    ]);
    expect(r.stats).toMatchObject({ filesSeen: 2, filesFailed: 1 });
  });

  it('a .gitignore its rules read cannot read is listed once, then read and emitted as a file', async () => {
    const root = await tree({ '.gitignore': 'gen/\n', 'gen/x.py': 'X', 'a.py': 'A' });
    fail(root, 'readFile', '.gitignore', 'EIO', 'EIO');
    const r = await walkWorkspace({ root, languageOf });
    expect(r.unreadable).toEqual([
      { path: '.gitignore', entry: 'file', reason: "EIO: injected 2, open '.gitignore'" },
    ]);
    expect(r.files.map((f) => f.path)).toEqual(['.gitignore', 'a.py', 'gen/x.py']);
    expect([r.skippedDirectories, r.stats.filesFailed]).toEqual([[], 0]);
  });
});
