// Workspace paths and the disk's side of freshness (U10.1 part 1b.2, C-MCP I-19), per paths.ts's doc.
// readDisk runs against real files, links and directories in a temp dir; the expected hash is the
// sha256 of the bytes the test wrote (04-schema FILE.revision_id).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, openSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileEntry } from '@cpg/engine';
import { freshnessOf, readDisk, workspacePathOf } from './paths';
import type { DiskRead } from './paths';

const sha = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

const entry = (revision_id: string | null): FileEntry => ({
  id: 'file:src/a.py',
  path: 'src/a.py',
  language: 'python',
  status: 'ready',
  error_reason: null,
  stale_reason: null,
  syntax_error: null,
  unextracted: null,
  version: 1,
  loc: 1,
  revision_id,
});
const onDisk = (sha256: string): DiskRead => ({ kind: 'file', sha256 });

describe('workspacePathOf', () => {
  it.each([
    ['src/a.py', 'src/a.py'],
    ['./src/a.py', 'src/a.py'],
    ['src//a.py', 'src/a.py'],
    ['src/./a.py', 'src/a.py'],
    ['src/x/../a.py', 'src/a.py'],
    ['src/', 'src'],
    ['a.py', 'a.py'],
    ['.hidden/..x', '.hidden/..x'],
    ['..x', '..x'],
    ['/ws/src/a.py', 'src/a.py'],
    ['/ws/./src//a.py', 'src/a.py'],
    ['/ws/src/../b.py', 'b.py'],
  ])('names %j as %j', (input, expected) => {
    expect(workspacePathOf('/ws', input)).toBe(expected);
  });

  it.each([
    ['../a.py'],
    ['..'],
    ['src/../../a.py'],
    ['.'],
    ['./'],
    ['/ws'],
    ['/ws/'],
    ['/elsewhere/a.py'],
    ['/ws2/a.py'],
    ['/ws/../ws2/a.py'],
    ['src/a\0.py'],
    ['/ws/src/a\0.py'],
  ])('names nothing inside the workspace for %j', (input) => {
    expect(workspacePathOf('/ws', input)).toBeNull();
  });
});

describe('readDisk', () => {
  let top = '';
  let root = '';

  beforeAll(async () => {
    top = await mkdtemp(join(tmpdir(), 'cpg-mcp-paths-'));
    root = join(top, 'ws');
    await mkdir(join(root, 'src', 'deep'), { recursive: true });
    await writeFile(join(root, 'src', 'a.py'), 'x = 1\n');
    await writeFile(join(root, 'src', 'crlf.py'), 'x = 1\r\n');
    await writeFile(join(root, 'src', 'deep', 'b.py'), Buffer.from([0xff, 0x00, 0x41]));
    await writeFile(join(root, 'empty.py'), '');
    await writeFile(join(top, 'outside.py'), 'secret\n');
    await mkdir(join(top, 'outdir'));
    await writeFile(join(top, 'outdir', 'c.py'), 'c\n');
    // Links, each pointing at a file that exists: none may be read through.
    await symlink(join(root, 'src', 'a.py'), join(root, 'link-in.py'));
    await symlink(join(top, 'outside.py'), join(root, 'link-out.py'));
    await symlink(join(top, 'outdir'), join(root, 'linkdir'));
    await symlink(join(root, 'src'), join(root, 'srclink'));
    // Round two: a pipe (reading it would block until a writer came), and links that loop (ELOOP).
    execFileSync('mkfifo', [join(root, 'pipe')]);
    await symlink('loop-b', join(root, 'loop-a'));
    await symlink('loop-a', join(root, 'loop-b'));
    await symlink('self.py', join(root, 'self.py'));
  });

  afterAll(async () => {
    // A wrong readDisk may still hold the pipe open for reading: open it for writing to free it.
    try {
      closeSync(openSync(join(root, 'pipe'), constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // No reader waits on it.
    }
    await rm(top, { recursive: true, force: true });
  });

  it('hashes the raw bytes of a regular file', async () => {
    expect(await readDisk(root, 'src/a.py')).toStrictEqual({
      kind: 'file',
      sha256: sha('x = 1\n'),
    });
    expect(await readDisk(root, 'src/crlf.py')).toStrictEqual({
      kind: 'file',
      sha256: sha('x = 1\r\n'),
    });
    expect(await readDisk(root, 'src/deep/b.py')).toStrictEqual({
      kind: 'file',
      sha256: sha(Buffer.from([0xff, 0x00, 0x41])),
    });
    expect(await readDisk(root, 'empty.py')).toStrictEqual({ kind: 'file', sha256: sha('') });
  });

  it('gives a lowercase hex sha256', async () => {
    const r = await readDisk(root, 'src/a.py');
    expect(r.kind === 'file' ? r.sha256 : '').toMatch(/^[0-9a-f]{64}$/);
  });

  it('is missing where nothing is, also under a file', async () => {
    expect(await readDisk(root, 'src/gone.py')).toStrictEqual({ kind: 'missing' });
    expect(await readDisk(root, 'nodir/gone.py')).toStrictEqual({ kind: 'missing' });
    expect(await readDisk(root, 'src/a.py/inner.py')).toStrictEqual({ kind: 'missing' });
  });

  it('never reads through a link, inside the root or out of it', async () => {
    expect(await readDisk(root, 'link-in.py')).toStrictEqual({ kind: 'unreadable' });
    expect(await readDisk(root, 'link-out.py')).toStrictEqual({ kind: 'unreadable' });
    expect(await readDisk(root, 'linkdir/c.py')).toStrictEqual({ kind: 'unreadable' });
    expect(await readDisk(root, 'srclink/a.py')).toStrictEqual({ kind: 'unreadable' });
  });

  it('reads no pipe: it is unreadable, and the call returns (round two)', async () => {
    expect(await readDisk(root, 'pipe')).toStrictEqual({ kind: 'unreadable' });
  }, 3000);

  it('is unreadable, not missing, when realpath fails another way: a link loop (round two)', async () => {
    expect(await readDisk(root, 'loop-a')).toStrictEqual({ kind: 'unreadable' });
    expect(await readDisk(root, 'self.py')).toStrictEqual({ kind: 'unreadable' });
  });

  it('reads no directory', async () => {
    expect(await readDisk(root, 'src')).toStrictEqual({ kind: 'unreadable' });
  });

  // Sprint 90g, step 0: a path that is not already a workspace path is unreadable. Each names a real
  // file the later steps would read: the first two top/outside.py, outside the root (node:path join
  // folds '..' on both sides of step 2's comparison), the rest src/a.py by a path no FILE holds.
  it.each([
    ['../outside.py'],
    ['src/../../outside.py'],
    ['src/../src/a.py'],
    ['./src/a.py'],
    ['src//a.py'],
    ['src/./a.py'],
    ['src/a.py/'],
  ])('is unreadable for %j, which is not a workspace path', async (path) => {
    expect(await readDisk(root, path)).toStrictEqual({ kind: 'unreadable' });
  });

  it('is unreadable for an absolute path, inside the root or out', async () => {
    expect(await readDisk(root, join(root, 'src', 'a.py'))).toStrictEqual({ kind: 'unreadable' });
    expect(await readDisk(root, join(top, 'outside.py'))).toStrictEqual({ kind: 'unreadable' });
  });

  it('reads through a root that is itself reached by a link', async () => {
    const via = join(top, 'ws-link');
    await symlink(root, via);
    expect(await readDisk(via, 'src/a.py')).toStrictEqual({ kind: 'file', sha256: sha('x = 1\n') });
    expect(await readDisk(via, 'link-in.py')).toStrictEqual({ kind: 'unreadable' });
  });

  it('is missing for any path when the root itself is gone', async () => {
    expect(await readDisk(join(top, 'no-such-root'), 'src/a.py')).toStrictEqual({
      kind: 'missing',
    });
  });
});

describe('freshnessOf', () => {
  it('is fresh exactly when the FILE holds the disk sha256', () => {
    expect(freshnessOf(onDisk('abc'), entry('abc'))).toBe('fresh');
  });

  it('is changed when the FILE holds another revision, or none', () => {
    expect(freshnessOf(onDisk('abc'), entry('abd'))).toBe('changed');
    expect(freshnessOf(onDisk('abc'), entry('ABC'))).toBe('changed');
    expect(freshnessOf(onDisk('abc'), entry(null))).toBe('changed');
  });

  it('is not-indexed when only the disk holds the file', () => {
    expect(freshnessOf(onDisk('abc'), undefined)).toBe('not-indexed');
  });

  it('is deleted when only the graph holds it, and absent when neither does', () => {
    expect(freshnessOf({ kind: 'missing' }, entry('abc'))).toBe('deleted');
    expect(freshnessOf({ kind: 'missing' }, undefined)).toBe('absent');
  });

  it('claims nothing about an unreadable file', () => {
    expect(freshnessOf({ kind: 'unreadable' }, entry('abc'))).toBe('unreadable');
    expect(freshnessOf({ kind: 'unreadable' }, undefined)).toBe('unreadable');
  });
});
