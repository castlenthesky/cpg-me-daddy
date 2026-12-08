// readPath, errorCode and unreadableReason (BMO-188, controller decisions 348b, 348c): only a path an
// lstat confirms gone is gone; EBUSY, EMFILE, EIO and EAGAIN are read once more, at once, and the
// retry's outcome is the one reported; every other failure is unreadable with its reason. Reads are
// scripted; the lstat that confirms a gone path runs on real temp paths.

import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import { errorCode, readPath, unreadableReason } from './read-error';

const roots: string[] = [];
const locked: string[] = [];
afterEach(async () => {
  await Promise.all(locked.splice(0).map((p) => chmod(p, 0o700)));
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

/** A temp root holding `p.py` (present); `gone.py` is never made. */
async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cpg-read-error-'));
  roots.push(dir);
  await writeFile(join(dir, 'p.py'), 'P = 1\n');
  return dir;
}

/** A Node-style system error: `code` set, the message as given. */
const sysErr = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

/** A read that answers each call with the next step: an Error rejects, a string resolves. */
function script(...steps: readonly (Error | string)[]) {
  let calls = 0;
  const read = async (): Promise<string> => {
    const step = steps[calls];
    calls += 1;
    if (step === undefined) throw new Error(`read called ${String(calls)} times`);
    if (step instanceof Error) throw step;
    return step;
  };
  return { read, calls: () => calls };
}

const RETRIED = ['EBUSY', 'EMFILE', 'EIO', 'EAGAIN'];
const UNREAD = ['EACCES', 'EPERM', 'ELOOP', 'EISDIR', 'ENFILE', 'EINTR'];

describe('readPath (BMO-188)', () => {
  it('a read that resolves is read, and runs once', async () => {
    const r = await root();
    const s = script('bytes');
    expect(await readPath(join(r, 'p.py'), wp('p.py'), s.read)).toEqual({
      kind: 'read',
      value: 'bytes',
    });
    expect(s.calls()).toBe(1);
  });

  it.each(UNREAD)('%s is unreadable at once, with its reason, never read again', async (code) => {
    const r = await root();
    const abs = join(r, 'p.py');
    const s = script(sysErr(code, `${code}: no way, open '${abs}'`), 'late');
    expect(await readPath(abs, wp('p.py'), s.read)).toEqual({
      kind: 'unreadable',
      reason: `${code}: no way, open 'p.py'`,
    });
    expect(s.calls()).toBe(1);
  });

  it.each(RETRIED)('%s then a good read is read: one retry, at once', async (code) => {
    const r = await root();
    const s = script(sysErr(code, `${code}: busy`), 'second');
    expect(await readPath(join(r, 'p.py'), wp('p.py'), s.read)).toEqual({
      kind: 'read',
      value: 'second',
    });
    expect(s.calls()).toBe(2);
  });

  // A retry after any timer (setTimeout, setImmediate) runs after the marker's setImmediate: an
  // immediate one runs on promise jobs alone, before it.
  it.each(RETRIED)('%s is retried at once, with no timer between the two reads', async (code) => {
    const r = await root();
    let macrotaskRan = false;
    const seen: boolean[] = [];
    const read = async (): Promise<string> => {
      seen.push(macrotaskRan);
      if (seen.length === 1) {
        setImmediate(() => {
          macrotaskRan = true;
        });
        throw sysErr(code, `${code}: busy`);
      }
      return 'second';
    };
    expect(await readPath(join(r, 'p.py'), wp('p.py'), read)).toEqual({
      kind: 'read',
      value: 'second',
    });
    expect(seen).toEqual([false, false]);
  });

  it.each(RETRIED)(
    '%s twice is unreadable with the retry error, never a third read',
    async (code) => {
      const r = await root();
      const abs = join(r, 'p.py');
      const s = script(
        sysErr(code, `${code}: first`),
        sysErr(code, `${code}: second, '${abs}'`),
        'x',
      );
      expect(await readPath(abs, wp('p.py'), s.read)).toEqual({
        kind: 'unreadable',
        reason: `${code}: second, 'p.py'`,
      });
      expect(s.calls()).toBe(2);
    },
  );

  it.each(['ENOENT', 'ENOTDIR'])(
    '%s on a path lstat cannot find is gone, read once',
    async (code) => {
      const r = await root();
      const s = script(sysErr(code, `${code}: no such file`), 'x');
      expect(await readPath(join(r, 'gone.py'), wp('gone.py'), s.read)).toEqual({ kind: 'gone' });
      expect(s.calls()).toBe(1);
    },
  );

  it('ENOENT where lstat answers ENOTDIR (its parent is a file): gone, read once', async () => {
    const r = await root();
    const s = script(sysErr('ENOENT', 'ENOENT: no such file'), 'x');
    expect(await readPath(join(r, 'p.py', 'sub.py'), wp('p.py/sub.py'), s.read)).toEqual({
      kind: 'gone',
    });
    expect(s.calls()).toBe(1);
  });

  it.each([
    ['a good read: read', ['ENOENT', 'again'], { kind: 'read', value: 'again' }],
    ['ENOENT again: gone', ['ENOENT', 'ENOENT'], { kind: 'gone' }],
    ['ENOTDIR, then ENOTDIR: gone', ['ENOTDIR', 'ENOTDIR'], { kind: 'gone' }],
    [
      'EACCES: unreadable, with the last error',
      ['ENOENT', 'EACCES'],
      { kind: 'unreadable', reason: "EACCES: last, open 'p.py'" },
    ],
    [
      'EBUSY: unreadable, never retried after the lstat',
      ['ENOENT', 'EBUSY'],
      { kind: 'unreadable', reason: "EBUSY: last, open 'p.py'" },
    ],
  ])('gone, but lstat finds it again (an atomic save), then %s', async (_name, steps, expected) => {
    const r = await root();
    const abs = join(r, 'p.py');
    const s = script(
      ...steps.map((step) =>
        /^E[A-Z]+$/.test(step) ? sysErr(step, `${step}: last, open '${abs}'`) : step,
      ),
      'never',
    );
    expect(await readPath(abs, wp('p.py'), s.read)).toEqual(expected);
    expect(s.calls()).toBe(2);
  });

  it('a transient code, then ENOENT, and lstat finds it: read on the third read', async () => {
    const r = await root();
    const s = script(sysErr('EBUSY', 'EBUSY: busy'), sysErr('ENOENT', 'ENOENT: gone'), 'third');
    expect(await readPath(join(r, 'p.py'), wp('p.py'), s.read)).toEqual({
      kind: 'read',
      value: 'third',
    });
    expect(s.calls()).toBe(3);
  });

  it.each([
    ['an Error with no code', new Error('boom'), 'UNKNOWN: boom'],
    ['a value that is not an Error', 'thrown string', 'UNKNOWN: thrown string'],
  ])('a read that rejects with %s: unreadable, never thrown', async (_name, thrown, reason) => {
    const r = await root();
    let calls = 0;
    const read = async (): Promise<string> => {
      calls += 1;
      // oxlint-disable-next-line no-throw-literal -- a read may reject with anything
      throw thrown;
    };
    expect(await readPath(join(r, 'p.py'), wp('p.py'), read)).toEqual({
      kind: 'unreadable',
      reason,
    });
    expect(calls).toBe(1);
  });

  it('a transient code, then ENOENT on a path lstat cannot find: gone after two reads', async () => {
    const r = await root();
    const s = script(sysErr('EBUSY', 'EBUSY: busy'), sysErr('ENOENT', 'ENOENT: gone'), 'x');
    expect(await readPath(join(r, 'gone.py'), wp('gone.py'), s.read)).toEqual({ kind: 'gone' });
    expect(s.calls()).toBe(2);
  });

  // Root reads through any permission, so the locked directory is only locked for a normal user.
  it.skipIf(process.getuid?.() === 0)(
    'ENOENT where the lstat itself fails EACCES: unreadable, with the lstat reason',
    async () => {
      const r = await root();
      await mkdir(join(r, 'locked'));
      await writeFile(join(r, 'locked', 'x.py'), 'X = 1\n');
      await chmod(join(r, 'locked'), 0o000);
      locked.push(join(r, 'locked'));
      const s = script(sysErr('ENOENT', 'ENOENT: scripted'), 'x');
      expect(await readPath(join(r, 'locked', 'x.py'), wp('locked/x.py'), s.read)).toEqual({
        kind: 'unreadable',
        reason: "EACCES: permission denied, lstat 'locked/x.py'",
      });
      expect(s.calls()).toBe(1);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "a real locked file: Node's own message, with the workspace path",
    async () => {
      const r = await root();
      const abs = join(r, 'p.py');
      await chmod(abs, 0o000);
      locked.push(abs);
      expect(await readPath(abs, wp('p.py'), () => readFile(abs))).toEqual({
        kind: 'unreadable',
        reason: "EACCES: permission denied, open 'p.py'",
      });
    },
  );
});

describe('errorCode and unreadableReason (BMO-188)', () => {
  it.each([
    ['a system error', sysErr('EIO', 'x'), 'EIO'],
    ['an Error without a code', new Error('boom'), 'UNKNOWN'],
    ['a code that is not a string', Object.assign(new Error('x'), { code: 42 }), 'UNKNOWN'],
    ['not an Error', 'just a string', 'UNKNOWN'],
    ['undefined', undefined, 'UNKNOWN'],
  ])('errorCode: %s', (_name, error, code) => {
    expect(errorCode(error)).toBe(code);
  });

  const ABS = '/work/space/src/e.py';
  it.each([
    [
      "Node's message keeps its code once",
      sysErr('EACCES', `EACCES: permission denied, open '${ABS}'`),
      "EACCES: permission denied, open 'src/e.py'",
    ],
    [
      'every occurrence of the absolute path is replaced',
      sysErr('EBUSY', `EBUSY: busy, rename '${ABS}' -> '${ABS}'`),
      "EBUSY: busy, rename 'src/e.py' -> 'src/e.py'",
    ],
    [
      'a message without its code gets it',
      sysErr('EIO', `bad sector under ${ABS}`),
      'EIO: bad sector under src/e.py',
    ],
    [
      'a message that starts with its code but not `<code>: ` gets the prefix',
      sysErr('EIO', 'EIO bad'),
      'EIO: EIO bad',
    ],
    ['an Error without a code', new Error('boom'), 'UNKNOWN: boom'],
    ['not an Error', 'weird', 'UNKNOWN: weird'],
    ['not an Error, naming the absolute path', `lost ${ABS}`, 'UNKNOWN: lost src/e.py'],
  ])('unreadableReason: %s', (_name, error, reason) => {
    expect(unreadableReason(error, ABS, wp('src/e.py'))).toBe(reason);
  });

  // A replacement string's `$&` and a pattern's `+`, `(`, `)` and `.` are plain text here.
  it.each([
    ['/w/src/$&.py', 'src/$&.py'],
    ['/w/a+b/(x).py', 'a+b/(x).py'],
  ])('unreadableReason: the path %s is replaced as plain text', (abs, path) => {
    expect(unreadableReason(sysErr('EACCES', `EACCES: no, open '${abs}'`), abs, wp(path))).toBe(
      `EACCES: no, open '${path}'`,
    );
  });
});
