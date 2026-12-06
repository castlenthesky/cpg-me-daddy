// Sprint 91a (controller decisions 301, 141, 174c): where the engine finds basedpyright-langserver,
// and the production ProcessHost it spawns it through. Expected values come from decision 141's rule
// (the harness's findOracle, tested there in the same shape) and from the ProcessHost contract
// (packages/resolve/src/contract.ts) read by hand; real children are /bin/sh one-liners whose output
// the shell defines. Nothing is captured from running the code under test.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessHost, SubprocessHandle } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import { locateBasedpyright, nodeProcessHost } from './checker';

const files = (...paths: string[]) => {
  const set = new Set(paths);
  return (path: string): boolean => set.has(path);
};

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
});
