// Sprint 91a (controller decisions 301, 141, 174c): where the engine finds basedpyright-langserver,
// and the production ProcessHost it spawns it through. Expected values come from decision 141's rule
// (the harness's findOracle, tested there in the same shape) and from the ProcessHost contract
// (packages/resolve/src/contract.ts) read by hand; real children are /bin/sh one-liners whose output
// the shell defines. Nothing is captured from running the code under test.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessHost, SubprocessHandle } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bundledBasedpyright,
  createBasedpyright,
  isFileSync,
  locateBasedpyright,
  locateTy,
  nodeProcessHost,
} from './checker';

const files = (...paths: string[]) => {
  const set = new Set(paths);
  return (path: string): boolean => set.has(path);
};

describe('locateBasedpyright: the one installed with cpg (owner decision 2026-12-22, on by default)', () => {
  const OWN = '/cpg/node_modules/basedpyright/langserver.index.js';
  it('is the last place asked: after PATH', () => {
    expect(locateBasedpyright({ PATH: '/a' }, files(OWN), OWN)).toEqual({
      kind: 'found',
      command: OWN,
    });
    expect(
      locateBasedpyright({ PATH: '/a' }, files(OWN, '/a/basedpyright-langserver'), OWN),
    ).toEqual({ kind: 'found', command: '/a/basedpyright-langserver' });
  });
  it('never in place of a CPG_BASEDPYRIGHT that is not a file', () => {
    expect(locateBasedpyright({ CPG_BASEDPYRIGHT: '/x', PATH: '' }, files(OWN), OWN)).toEqual({
      kind: 'unavailable',
      reason: 'CPG_BASEDPYRIGHT is /x, which is not a file',
    });
  });
  it('one that is not a file is not found', () => {
    expect(locateBasedpyright({ PATH: '' }, files(), OWN)).toEqual({
      kind: 'unavailable',
      reason: 'no basedpyright-langserver on PATH, and none installed with cpg',
    });
  });
  it("bundledBasedpyright is basedpyright's langserver.index.js, a file", () => {
    const own = bundledBasedpyright();
    expect(own).toMatch(/\/basedpyright\/langserver\.index\.js$/);
    expect(isFileSync(own ?? '')).toBe(true);
  });
  it("a .js server is run by this process's node: [execPath, server, --stdio]", async () => {
    const spawned: string[][] = [];
    const host: ProcessHost = {
      spawn(command, args) {
        spawned.push([command, ...args]);
        throw new Error('not spawned in this test');
      },
    };
    const link = createBasedpyright({
      command: OWN,
      host,
      budget: { perSiteMs: 1, perFileMs: 1, warmupMs: 1 },
    }) as { warm?: (root: string) => void; close: () => Promise<void> };
    link.warm?.('/ws');
    await link.close();
    expect(spawned[0]).toEqual([process.execPath, OWN, '--stdio']);
  });
});

describe('locateBasedpyright (decision 141)', () => {
  it('a non-empty CPG_BASEDPYRIGHT that is a file wins over PATH', () => {
    expect(
      locateBasedpyright(
        { CPG_BASEDPYRIGHT: '/opt/bp/server', PATH: '/usr/bin' },
        files('/opt/bp/server', '/usr/bin/basedpyright-langserver'),
      ),
    ).toEqual({ kind: 'found', command: '/opt/bp/server' });
  });

  it('a CPG_BASEDPYRIGHT that is not a file is unavailable, never PATH', () => {
    expect(
      locateBasedpyright(
        { CPG_BASEDPYRIGHT: '/opt/missing', PATH: '/usr/bin' },
        files('/usr/bin/basedpyright-langserver'),
      ),
    ).toEqual({
      kind: 'unavailable',
      reason: 'CPG_BASEDPYRIGHT is /opt/missing, which is not a file',
    });
  });

  it('an empty CPG_BASEDPYRIGHT counts as unset: PATH is searched', () => {
    expect(
      locateBasedpyright(
        { CPG_BASEDPYRIGHT: '', PATH: '/usr/bin' },
        files('/usr/bin/basedpyright-langserver'),
      ),
    ).toEqual({ kind: 'found', command: '/usr/bin/basedpyright-langserver' });
  });

  it('PATH in order, empty entries skipped, the first basedpyright-langserver that is a file', () => {
    const isFile = files('/b/basedpyright-langserver', '/c/basedpyright-langserver');
    expect(locateBasedpyright({ PATH: '::/a:/b:/c' }, isFile)).toEqual({
      kind: 'found',
      command: '/b/basedpyright-langserver',
    });
    // A directory entry is not asked about as itself.
    expect(locateBasedpyright({ PATH: '/a' }, files('/a'))).toEqual({
      kind: 'unavailable',
      reason: 'no basedpyright-langserver on PATH',
    });
  });

  it.each([
    ['PATH unset', {}],
    ['PATH empty', { PATH: '' }],
    ['PATH of empty entries', { PATH: ':::' }],
    ['no entry holds it', { PATH: '/a:/b' }],
  ])('%s: unavailable', (_name, env) => {
    expect(locateBasedpyright(env, files('/a/basedpyright', '/b/pyright-langserver'))).toEqual({
      kind: 'unavailable',
      reason: 'no basedpyright-langserver on PATH',
    });
  });
});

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

// Post-implementation (sabotage M3, M6, M7).
describe('post-implementation cases', () => {
  it('an empty PATH entry is never read as the working directory', () => {
    // join('', name) is the relative `basedpyright-langserver`: a file of that name in the cwd.
    const isFile = files('basedpyright-langserver', '/b/basedpyright-langserver');
    expect(locateBasedpyright({ PATH: ':/b' }, isFile)).toEqual({
      kind: 'found',
      command: '/b/basedpyright-langserver',
    });
    expect(locateBasedpyright({ PATH: '::' }, isFile)).toEqual({
      kind: 'unavailable',
      reason: 'no basedpyright-langserver on PATH',
    });
  });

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

// Round two (reviews A2, B2): decision 141 says "if it is a file": a directory is not one.
describe('isFileSync', () => {
  it('a regular file: true; a directory, a missing path: false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cpg-isfile-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'f'), 'x');
    mkdirSync(join(dir, 'basedpyright-langserver'));
    expect(isFileSync(join(dir, 'f'))).toBe(true);
    expect(isFileSync(join(dir, 'basedpyright-langserver'))).toBe(false);
    expect(isFileSync(join(dir, 'missing'))).toBe(false);
  });
});
