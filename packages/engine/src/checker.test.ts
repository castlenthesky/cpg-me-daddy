// Where the engine finds ty (loop 15 decision 677), and the production ProcessHost it spawns a checker
// through (sprint 91a, controller decisions 301 and 174c). Expected values come from that decision and
// from the ProcessHost contract (packages/resolve/src/contract.ts) read by hand; real children are /bin/sh one-liners whose output
// the shell defines. Nothing is captured from running the code under test.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessHost, SubprocessHandle } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import { isFileSync, locateTy, nodeProcessHost } from './checker';

const files = (...paths: string[]) => {
  const set = new Set(paths);
  return (path: string): boolean => set.has(path);
};

describe('locateTy (loop 15 decision 677)', () => {
  const NONE = { kind: 'unavailable', reason: 'no ty on PATH' };
  it.each([
    ['CPG_TY, a file, before PATH', { CPG_TY: '/x/ty', PATH: '/a' }, ['/x/ty', '/a/ty'], '/x/ty'],
    ['an empty CPG_TY is unset', { CPG_TY: '', PATH: '/a' }, ['/a/ty'], '/a/ty'],
    [
      'PATH in order, empty entries skipped',
      { PATH: '::/a:/b:/c' },
      ['ty', '/ty', '/b/ty', '/c/ty'],
      '/b/ty',
    ],
    ['the bundled one last', { PATH: '/a' }, ['/a/ty', '/own/ty'], '/a/ty'],
    ['the bundled one when PATH has none', { PATH: '/a' }, ['/own/ty'], '/own/ty'],
  ])('%s', (_, env, present, command) => {
    expect(locateTy(env, files(...present), '/own/ty')).toEqual({ kind: 'found', command });
  });
  it('a CPG_TY that is not a file is unavailable: neither PATH nor the bundled one', () => {
    expect(locateTy({ CPG_TY: '/x', PATH: '/a' }, files('/a/ty', '/own/ty'), '/own/ty')).toEqual({
      kind: 'unavailable',
      reason: 'CPG_TY is /x, which is not a file',
    });
  });
  it('nowhere: unavailable, with and without a bundled path', () => {
    expect(locateTy({}, files())).toEqual(NONE);
    expect(locateTy({ PATH: '/a' }, files('/a'), '/own/ty')).toEqual(NONE);
  });
});

// ── nodeProcessHost: the ProcessHost contract over node:child_process ──

const dirs: string[] = [];
const handles: SubprocessHandle[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.kill();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Run {
  readonly handle: SubprocessHandle;
  readonly stdout: () => string;
  readonly exit: Promise<number | null>;
  readonly exits: (number | null)[];
}

function run(host: ProcessHost, command: string, args: string[], cwd?: string): Run {
  const handle = cwd === undefined ? host.spawn(command, args) : host.spawn(command, args, { cwd });
  handles.push(handle);
  const chunks: Uint8Array[] = [];
  const exits: (number | null)[] = [];
  handle.onStdout((chunk) => {
    expect(chunk).toBeInstanceOf(Uint8Array);
    chunks.push(chunk);
  });
  const exit = new Promise<number | null>((resolve) => {
    handle.onExit((code) => {
      exits.push(code);
      resolve(code);
    });
  });
  const stdout = () => Buffer.concat(chunks).toString('utf8');
  return { handle, stdout, exit, exits };
}

describe('nodeProcessHost (the production ProcessHost)', () => {
  it('write reaches stdin; every stdout chunk arrives before the exit code', async () => {
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'head -c 5; echo " done"']);
    r.handle.write(new TextEncoder().encode('hello'));
    expect(await r.exit).toBe(0);
    expect(r.stdout()).toBe('hello done\n');
  });

  it('stderr is not stdout', async () => {
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'echo err 1>&2; echo out']);
    expect(await r.exit).toBe(0);
    expect(r.stdout()).toBe('out\n');
  });

  it('reports the exit code, once', async () => {
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'exit 7']);
    expect(await r.exit).toBe(7);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(r.exits).toEqual([7]);
  });

  it('runs in cwd when given one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cpg-host-'));
    dirs.push(dir);
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'pwd -P'], dir);
    expect(await r.exit).toBe(0);
    expect(r.stdout()).toBe(`${realpathSync(dir)}\n`);
  });

  it('kill ends the child: exit null (a signal), once', async () => {
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'exec sleep 30']);
    r.handle.kill();
    expect(await r.exit).toBeNull();
    r.handle.kill();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(r.exits).toEqual([null]);
  });

  it('a command that cannot spawn: no throw, exit null once; write after it is harmless', async () => {
    const r = run(nodeProcessHost(), '/nonexistent/cpg-no-such-binary', []);
    expect(await r.exit).toBeNull();
    expect(() => r.handle.write(new TextEncoder().encode('x'))).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(r.exits).toEqual([null]);
  });

  it('an onExit registered after the exit hears the same code at once', async () => {
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'exit 3']);
    await r.exit;
    const late: (number | null)[] = [];
    r.handle.onExit((code) => late.push(code));
    expect(late).toEqual([3]);
  });

  it('a write after the child exited does not throw', async () => {
    const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'exit 0']);
    await r.exit;
    expect(() => r.handle.write(new TextEncoder().encode('late'))).not.toThrow();
  });

  // Round two (reviews A4, B3): onExit waits for the child's close, so a large output that the
  // child writes just before exiting has all arrived.
  it(
    'every stdout chunk of a 1 MiB output arrives before the exit code',
    { timeout: 20_000 },
    async () => {
      const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'head -c 1048576 /dev/zero']);
      let atExit = -1;
      r.handle.onExit(() => {
        atExit = r.stdout().length;
      });
      expect(await r.exit).toBe(0);
      expect(atExit).toBe(1048576);
    },
  );

  // Round two (reviews A5, B4): stderr is ignored, never an unread pipe a chatty server fills.
  it(
    'a child writing far more than a pipe buffer to stderr still runs to its end',
    { timeout: 20_000 },
    async () => {
      const r = run(nodeProcessHost(), '/bin/sh', [
        '-c',
        'head -c 1048576 /dev/zero 1>&2; echo out',
      ]);
      expect(await r.exit).toBe(0);
      expect(r.stdout()).toBe('out\n');
    },
  );

  // Round two (review B5): kill sends SIGTERM, which a child may trap.
  it('kill sends SIGTERM', { timeout: 20_000 }, async () => {
    const r = run(nodeProcessHost(), '/bin/sh', [
      '-c',
      "trap 'echo term; exit 0' TERM; echo ready; while :; do sleep 0.05; done",
    ]);
    const deadline = Date.now() + 10_000;
    while (!r.stdout().includes('ready') && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- polling the child's output
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    r.handle.kill();
    expect(await r.exit).toBe(0);
    expect(r.stdout()).toBe('ready\nterm\n');
  });
});

// Post-implementation (sabotage M6, M7).
describe('post-implementation cases', () => {
  it(
    'onExit waits until stdout closes, after the child itself exited',
    { timeout: 20_000 },
    async () => {
      // The shell exits at once; a grandchild holds stdout open and writes a moment later.
      const r = run(nodeProcessHost(), '/bin/sh', ['-c', '(sleep 0.3; echo late) & exit 0']);
      let atExit = '';
      r.handle.onExit(() => {
        atExit = r.stdout();
      });
      expect(await r.exit).toBe(0);
      expect(atExit).toBe('late\n');
    },
  );

  it(
    'with a cwd too, far more than a pipe buffer on stderr never blocks',
    { timeout: 20_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'cpg-host-'));
      dirs.push(dir);
      const r = run(
        nodeProcessHost(),
        '/bin/sh',
        ['-c', 'head -c 1048576 /dev/zero 1>&2; echo out'],
        dir,
      );
      expect(await r.exit).toBe(0);
      expect(r.stdout()).toBe('out\n');
    },
  );

  it(
    'a write to a child that closed its stdin (EPIPE) neither throws nor raises an unhandled error',
    { timeout: 20_000 },
    async () => {
      // The child closes stdin, says so, and lives on; a write larger than a pipe buffer then fails
      // with EPIPE on the stdin stream, after write returned.
      const r = run(nodeProcessHost(), '/bin/sh', ['-c', 'exec 0<&-; echo ready; sleep 0.5']);
      const deadline = Date.now() + 10_000;
      while (!r.stdout().includes('ready') && Date.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- polling the child's output
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(() => r.handle.write(new Uint8Array(1048576))).not.toThrow();
      expect(await r.exit).toBe(0);
      expect(r.stdout()).toBe('ready\n');
    },
  );
});

// Round two (reviews A2, B2): a checker is looked for as a file: a directory of its name is not one.
describe('isFileSync', () => {
  it('a regular file: true; a directory, a missing path: false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cpg-isfile-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'f'), 'x');
    mkdirSync(join(dir, 'ty'));
    expect(isFileSync(join(dir, 'f'))).toBe(true);
    expect(isFileSync(join(dir, 'ty'))).toBe(false);
    expect(isFileSync(join(dir, 'missing'))).toBe(false);
  });
});
