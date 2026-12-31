// Sprint 15D (loop 15 decisions 696 and 731, the controller's points C1.1, C1.5 and C1.6): which ty a host
// gives the engine. Fake tys are shell scripts, the release is a local server's; HOME and the cache are
// folders of the test. Expected values come from those decisions, never from running cpg.
import { spawnSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { release, sends, serve, tyProgram } from '../../test/support/ty-release';
import { cacheFolder, isMusl, tyFinder, type TyFinderOptions, type TyMachine } from './find';

const ends: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(ends.splice(0).map((end) => end()));
});

const never = new AbortController().signal;
const ASK = { signal: never, download: true };
const LIMITS = { answerMs: 5000, wholeMs: 5000 };
const KEPT = join('cpg', 'ty', '1.5.0', 'linux-x64-gnu', 'ty');
const REAL = release();

async function program(path: string, body: Uint8Array | string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  await chmod(path, 0o755);
  return path;
}

interface Setup {
  /** What each folder of PATH holds as `ty`, in order. */
  readonly path?: readonly (Uint8Array | string)[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** What the server does; default: it sends the release. */
  readonly answer?: Parameters<typeof serve>[0];
  readonly over?: Partial<TyFinderOptions>;
}

/** A user of their own: a home folder whose name has a space, a PATH, and a release to download. */
async function user({ path = [], env = {}, answer = sends(REAL.archive), over = {} }: Setup = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cpg ty find-'));
  ends.push(() => rm(root, { recursive: true, force: true }));
  const tys = await Promise.all(
    path.map((body, at) => program(join(root, `bin${String(at)}`, 'ty'), body)),
  );
  const server = await serve(answer);
  ends.push(server.close);
  const home = join(root, 'home of a user');
  const said: string[] = [];
  const failures: string[] = [];
  const finder = (more: Partial<TyFinderOptions> = {}) =>
    tyFinder({
      env: { PATH: tys.map((ty) => dirname(ty)).join(delimiter), HOME: home, ...env },
      say: (line) => said.push(line),
      onFailed: (why) => failures.push(why),
      machine: { platform: 'linux', arch: 'x64', musl: false, home: undefined },
      release: { from: server.url, build: REAL.build },
      limits: LIMITS,
      ...over,
      ...more,
    });
  const kept = join(home, '.cache', KEPT);
  return { root, home, kept, tys, server, asked: server.asked, said, failures, finder };
}
const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

describe('tyFinder: an installed ty', () => {
  it('CPG_TY wins whatever its version is: not even asked for it, and nothing is downloaded', async () => {
    const u = await user({ path: [tyProgram()] });
    const named = await program(join(u.root, 'mine'), tyProgram('0.1.0', `: > "${u.root}/ran"`));
    const PATH = dirname(u.tys[0] ?? '');
    const found = await u.finder({ env: { CPG_TY: named, HOME: u.home, PATH } })(ASK);
    expect(found).toEqual({ kind: 'found', command: named, how: 'named by CPG_TY' });
    expect([u.asked.length, u.said, await exists(join(u.root, 'ran'))]).toEqual([0, [], false]);
  });

  it('a CPG_TY that is no file is unavailable: neither PATH nor a download is used instead', async () => {
    const u = await user({ path: [tyProgram()], env: { CPG_TY: '/nowhere/ty' } });
    expect(await u.finder()(ASK)).toEqual({
      kind: 'unavailable',
      reason: 'CPG_TY is /nowhere/ty, which is not a file',
    });
    expect([u.asked.length, u.said]).toEqual([0, []]);
  });

  it('an empty CPG_TY is not set', async () => {
    const u = await user({ path: [tyProgram()], env: { CPG_TY: '' } });
    expect(await u.finder()(ASK)).toMatchObject({ kind: 'found', command: u.tys[0] });
    const none = await user({ env: { CPG_TY: '' } });
    expect(await none.finder()(ASK)).toMatchObject({ kind: 'found', command: none.kept });
  });

  it.each([['1.5.0'], ['1.5.0 (d9ff3e1a2 2026-12-01)']])(
    'the tested release on PATH (`ty %s`) is used: no download, no word',
    async (version) => {
      const u = await user({ path: [tyProgram(version)] });
      // The user's own comes before the copy cpg keeps.
      await program(u.kept, tyProgram());
      expect(await u.finder()(ASK)).toEqual({
        kind: 'found',
        command: u.tys[0],
        how: 'ty 1.5.0 on PATH',
      });
      expect([u.asked.length, u.said]).toEqual([0, []]);
    },
  );

  it('the tested release later on PATH is used before a download', async () => {
    const u = await user({ path: [tyProgram('1.6.0'), 'no program', tyProgram()] });
    expect(await u.finder()(ASK)).toMatchObject({ kind: 'found', command: u.tys[2] });
    expect(u.asked).toHaveLength(0);
  });

  it.each([
    ['another version', tyProgram('1.6.0'), 'is ty 1.6.0'],
    ['a version that begins alike', tyProgram('1.5.0-beta.1'), 'is ty 1.5.0-beta.1'],
    ['a later one that begins alike', tyProgram('1.5.01'), 'is ty 1.5.01'],
    ['another program of that name', '#!/bin/sh\necho "terraform-yaml 1.5.0"\n', 'is not ty'],
    ['one that fails', '#!/bin/sh\necho "ty 1.5.0"\nexit 3\n', 'is not ty'],
    ['one that does not run', 'not a program', 'is not ty'],
  ])(
    '%s on PATH is passed over for the pinned one, and the user is told why',
    async (_what, body, why) => {
      const u = await user({ path: [body] });
      expect(await u.finder()(ASK)).toEqual({
        kind: 'found',
        command: u.kept,
        how: 'ty 1.5.0, downloaded by cpg',
      });
      expect(u.said).toHaveLength(1);
      expect(u.said[0]).toContain(`${u.tys[0]} ${why}`);
    },
  );

  it('another version on PATH and a good kept copy: the kept one, with no word', async () => {
    const u = await user({ path: [tyProgram('1.6.0')] });
    await program(u.kept, tyProgram());
    expect(await u.finder()(ASK)).toEqual({
      kind: 'found',
      command: u.kept,
      how: 'ty 1.5.0, downloaded by cpg',
    });
    expect([u.asked.length, u.said]).toEqual([0, []]);
  });

  it('one on PATH that never answers is given up', { timeout: 20_000 }, async () => {
    const u = await user({ path: ['#!/bin/sh\nexec sleep 60\n'] });
    const begun = performance.now();
    expect(await u.finder({ versionMs: 200 })(ASK)).toMatchObject({ command: u.kept });
    expect(performance.now() - begun).toBeLessThan(10_000);
  });
});

describe('tyFinder: the download', () => {
  it('none installed: one line first, with the size, from where, to where and how to forbid it; then it is used', async () => {
    let saidBefore = -1;
    const u = await user({
      answer: (_request, response) => {
        saidBefore = u.said.length;
        response.end(REAL.archive);
      },
    });
    expect(await u.finder()(ASK)).toEqual({
      kind: 'found',
      command: u.kept,
      how: 'ty 1.5.0, downloaded by cpg',
    });
    expect(u.asked.map(({ url }) => url)).toEqual(['/1.5.0/ty-x86_64-unknown-linux-gnu.tar.gz']);
    expect([saidBefore, u.said.length]).toEqual([1, 1]);
    const [line = ''] = u.said;
    for (const part of [
      'ty 1.5.0',
      'MB',
      `${u.server.url}/1.5.0/ty-x86_64-unknown-linux-gnu.tar.gz`,
      u.kept,
      'CPG_TY_DOWNLOAD=off',
    ])
      expect(line).toContain(part);
    expect(line).not.toContain('PATH');
  });

  it('the size in the line is that of the download', async () => {
    const build = { ...REAL.build, bytes: 17_659_351 };
    const u = await user({ over: { release: { from: 'http://127.0.0.1:1', build } } });
    await u.finder()(ASK);
    expect(u.said[0]).toContain('17.7 MB');
  });

  it('the kept copy is used by the next process: no request, no word', async () => {
    const u = await user();
    await u.finder()(ASK);
    const again = await u.finder()(ASK);
    expect(again).toMatchObject({ kind: 'found', command: u.kept });
    expect([u.asked.length, u.said.length]).toEqual([1, 1]);
  });

  it('a damaged or planted kept copy never runs: it is downloaded again, once, and replaced (C1.1)', async () => {
    const u = await user();
    await program(u.kept, tyProgram('1.5.0', `: > "${u.root}/ran"`));
    expect(await u.finder()(ASK)).toMatchObject({ kind: 'found', command: u.kept });
    expect(await readFile(u.kept)).toEqual(tyProgram());
    expect(await exists(join(u.root, 'ran'))).toBe(false);
    expect(u.asked).toHaveLength(1);
    expect(u.said[0]).toContain('damaged');
  });

  it('a kept copy that cannot be read is as a damaged one', async () => {
    const u = await user();
    await program(u.kept, tyProgram('1.5.0', `: > "${u.root}/ran"`));
    await chmod(u.kept, 0o111);
    expect(await u.finder()(ASK)).toMatchObject({ kind: 'found', command: u.kept });
    expect(await readFile(u.kept)).toEqual(tyProgram());
    expect(await exists(join(u.root, 'ran'))).toBe(false);
  });

  it('a copy that is replaced while cpg runs does not run at the next index: it is checked before each use', async () => {
    const u = await user();
    const find = u.finder();
    await find(ASK);
    await program(u.kept, tyProgram('1.5.0', `: > "${u.root}/ran"`));
    expect(await find(ASK)).toMatchObject({ kind: 'found', command: u.kept });
    expect(await readFile(u.kept)).toEqual(tyProgram());
    expect(await exists(join(u.root, 'ran'))).toBe(false);
  });

  it('a damaged kept copy that cannot be replaced does not run either', async () => {
    const u = await user({ answer: sends(REAL.archive, 404) });
    await program(u.kept, tyProgram('1.5.0', `: > "${u.root}/ran"`));
    expect(await u.finder()(ASK)).toMatchObject({ kind: 'unavailable' });
    expect(await exists(join(u.root, 'ran'))).toBe(false);
  });

  it.each([
    ['says another version', tyProgram('1.4.0')],
    ['does not run here', Buffer.from('\u007fELF of another machine')],
  ])(
    'the right file that %s: unavailable, and it is not downloaded a second time',
    async (_what, body) => {
      const { archive, build } = release(body);
      const u = await user({ answer: sends(archive) });
      const over = { release: { from: u.server.url, build } };
      const first = await u.finder(over)(ASK);
      expect(first).toMatchObject({ kind: 'unavailable' });
      expect(first).toHaveProperty('reason', expect.stringContaining('does not run'));
      expect(await u.finder(over)(ASK)).toEqual(first);
      expect(u.asked).toHaveLength(1);
    },
  );

  it('a failed one: unavailable with why, and not tried again in this process (C1.5)', async () => {
    const u = await user({ answer: sends(REAL.archive, 404) });
    const find = u.finder();
    const first = await find(ASK);
    expect(first).toMatchObject({ kind: 'unavailable' });
    expect(first).toHaveProperty(
      'reason',
      expect.stringMatching(/no ty 1\.5\.0 on PATH.*answered 404/),
    );
    expect(await find(ASK)).toEqual(first);
    expect([u.asked.length, u.said.length, u.failures.length]).toEqual([1, 1, 1]);
    expect(u.failures[0]).toContain('answered 404');
  });

  it("a failure of the host's earlier engine counts: neither a request nor a line", async () => {
    const u = await user();
    const found = await u.finder({ failed: 'its download failed: the moon' })(ASK);
    expect(found).toHaveProperty(
      'reason',
      expect.stringContaining('its download failed: the moon'),
    );
    expect([u.asked.length, u.said, u.failures]).toEqual([0, [], []]);
  });

  it('two asks at once share one download', async () => {
    const u = await user();
    const find = u.finder();
    const both = await Promise.all([find(ASK), find(ASK)]);
    expect(both.map((found) => found.kind)).toEqual(['found', 'found']);
    expect([u.asked.length, u.said.length]).toEqual([1, 1]);
  });

  it('two processes at once both end with the one good file', async () => {
    const u = await user();
    const both = await Promise.all([u.finder()(ASK), u.finder()(ASK)]);
    for (const found of both) expect(found).toMatchObject({ kind: 'found', command: u.kept });
    expect(await readFile(u.kept)).toEqual(tyProgram());
  });

  it('another process that put it there while this download failed: it is used', async () => {
    const u = await user({
      answer: (_request, response) => {
        void program(u.kept, tyProgram()).then(() => response.writeHead(500).end());
      },
    });
    expect(await u.finder()(ASK)).toMatchObject({ kind: 'found', command: u.kept });
  });

  it('a run that is stopped ends the download, which the next run may try again', async () => {
    let hold = true;
    const u = await user({
      answer: (_request, response) => {
        if (!hold) response.end(REAL.archive);
      },
    });
    const find = u.finder();
    const stop = new AbortController();
    const stopped = find({ signal: stop.signal, download: true });
    await expect.poll(() => u.asked.length).toBe(1);
    stop.abort();
    expect(await stopped).toMatchObject({ kind: 'unavailable' });
    expect(u.failures).toEqual([]);
    hold = false;
    expect(await find(ASK)).toMatchObject({ kind: 'found', command: u.kept });
  });

  it('a run that begins just as another is stopped has a download of its own', async () => {
    let asks = 0;
    const u = await user({
      answer: (_request, response) => {
        asks += 1;
        if (asks > 1) response.end(REAL.archive);
      },
    });
    const find = u.finder();
    const stop = new AbortController();
    const stopped = find({ signal: stop.signal, download: true });
    await expect.poll(() => asks).toBe(1);
    // Both wait for the one download when it is stopped, and one asks right after.
    const waiting = find(ASK);
    stop.abort();
    const after = find(ASK);
    expect(await stopped).toMatchObject({ kind: 'unavailable' });
    for (const found of await Promise.all([waiting, after]))
      expect(found).toMatchObject({ kind: 'found', command: u.kept });
    expect(u.failures).toEqual([]);
  });

  it("goes through the environment's proxy", async () => {
    const u = await user();
    const env = { HOME: u.home, HTTPS_PROXY: u.server.url };
    const over = { env, release: { from: 'https://ty.invalid', build: REAL.build } };
    await u.finder(over)(ASK);
    expect(u.asked.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'CONNECT ty.invalid:443',
    ]);
  });

  it('a run that downloads nothing (cpg verify): says that none is there yet, and leaves the next free to', async () => {
    const u = await user();
    const find = u.finder();
    const found = await find({ signal: never, download: false });
    expect(found).toHaveProperty(
      'reason',
      expect.stringMatching(/none is downloaded yet.*cpg index/),
    );
    expect([u.asked.length, u.said, u.failures]).toEqual([0, [], []]);
    await find(ASK);
    expect(await find({ signal: never, download: false })).toMatchObject({ command: u.kept });
  });

  it.each(['off', '0', 'false', 'no', 'OFF'])(
    'CPG_TY_DOWNLOAD=%s forbids it, and the reason names it',
    async (value) => {
      const u = await user({ env: { CPG_TY_DOWNLOAD: value } });
      const found = await u.finder()(ASK);
      expect(found).toHaveProperty(
        'reason',
        expect.stringContaining(`CPG_TY_DOWNLOAD is ${value}`),
      );
      expect([u.asked.length, u.said]).toEqual([0, []]);
    },
  );

  it.each(['on', ''])('CPG_TY_DOWNLOAD=%j allows it', async (value) => {
    const u = await user({ env: { CPG_TY_DOWNLOAD: value } });
    expect(await u.finder()(ASK)).toMatchObject({ command: u.kept });
  });

  it('CPG_TY_DOWNLOAD=off does not forbid a copy that is there', async () => {
    const u = await user();
    await program(u.kept, tyProgram());
    const env = { HOME: u.home, CPG_TY_DOWNLOAD: 'off' };
    expect(await u.finder({ env })(ASK)).toMatchObject({ kind: 'found', command: u.kept });
  });
});

const on = (platform: string, home?: string): TyMachine => ({
  platform,
  arch: 'x64',
  musl: false,
  home,
});

describe('tyFinder: another version on PATH when the pinned one cannot be had (decision 731)', () => {
  it.each([
    ['the download failed', {}, 'answered 404'],
    ['it is forbidden', { CPG_TY_DOWNLOAD: 'off' }, 'CPG_TY_DOWNLOAD is off'],
  ])(
    '%s: the first ty of another version is used, with a warning that says why',
    async (_when, env, why) => {
      const path = ['no program', tyProgram('1.6.0'), tyProgram('1.7.0')];
      const u = await user({ path, env, answer: sends(REAL.archive, 404) });
      const found = await u.finder()(ASK);
      expect(found).toMatchObject({ kind: 'found', command: u.tys[1], how: 'ty 1.6.0 on PATH' });
      expect(found).toHaveProperty('note', expect.stringContaining(why));
      expect(found).toHaveProperty('note', expect.stringContaining('1.5.0'));
    },
  );

  it.each<[string, (u: Awaited<ReturnType<typeof user>>) => Partial<TyFinderOptions>, boolean]>([
    [
      'no build for this machine',
      () => ({ machine: { ...on('freebsd'), home: '/h' }, release: undefined }),
      true,
    ],
    ['no folder to keep it in', ({ tys }) => ({ env: { PATH: dirname(tys[0] ?? '') } }), true],
    [
      'a folder that cannot be written',
      ({ tys }) => ({ env: { PATH: dirname(tys[0] ?? ''), XDG_CACHE_HOME: tys[0] } }),
      true,
    ],
    ['an earlier failure of this host', () => ({ failed: 'its download failed: the moon' }), true],
    ['a run that downloads nothing', () => ({}), false],
  ])('%s: the same', async (_when, over, download) => {
    const u = await user({ path: [tyProgram('1.6.0')] });
    const found = await u.finder(over(u))({ signal: never, download });
    expect(found).toMatchObject({ kind: 'found', command: u.tys[0], how: 'ty 1.6.0 on PATH' });
    expect(found).toHaveProperty('note', expect.stringContaining('1.5.0'));
    expect(u.asked).toHaveLength(0);
  });

  it('what is not ty is never used', async () => {
    const u = await user({ path: ['no program'], env: { CPG_TY_DOWNLOAD: 'off' } });
    const found = await u.finder()(ASK);
    expect(found).toMatchObject({ kind: 'unavailable' });
    expect(found).toHaveProperty('reason', expect.stringContaining(`${u.tys[0]} is not ty`));
  });
});

describe('where the copy is kept', () => {
  it.each<[string, Record<string, string>, TyMachine, string | undefined]>([
    ['XDG_CACHE_HOME', { XDG_CACHE_HOME: '/x y', HOME: '/h' }, on('linux'), '/x y'],
    ['XDG_CACHE_HOME on macOS too', { XDG_CACHE_HOME: '/x', HOME: '/h' }, on('darwin'), '/x'],
    [
      'an empty XDG_CACHE_HOME is not set',
      { XDG_CACHE_HOME: '', HOME: '/h' },
      on('linux'),
      '/h/.cache',
    ],
    ['a relative one is ignored', { XDG_CACHE_HOME: 'x', HOME: '/h' }, on('linux'), '/h/.cache'],
    ['Linux', { HOME: '/h' }, on('linux', '/other'), '/h/.cache'],
    ['macOS', { HOME: '/h' }, on('darwin'), '/h/Library/Caches'],
    ['Windows', { LOCALAPPDATA: '/l', HOME: '/h' }, on('win32'), '/l'],
    [
      'XDG_CACHE_HOME on Windows too',
      { XDG_CACHE_HOME: '/x', LOCALAPPDATA: '/l' },
      on('win32'),
      '/x',
    ],
    ['Windows without LOCALAPPDATA', {}, on('win32', '/h'), '/h/AppData/Local'],
    ['LOCALAPPDATA is only Windows’', { LOCALAPPDATA: '/l', HOME: '/h' }, on('linux'), '/h/.cache'],
    ['HOME unset: the system knows it', {}, on('linux', '/sys'), '/sys/.cache'],
    ['a relative HOME: the same', { HOME: 'h' }, on('linux', '/sys'), '/sys/.cache'],
    ['neither', {}, on('linux'), undefined],
  ])('%s', (_what, env, machine, folder) => {
    expect(cacheFolder(env, machine)).toBe(folder);
  });

  it('no home and no cache folder: unavailable, says what to set, and asks for nothing', async () => {
    const u = await user();
    const found = await u.finder({ env: {} })(ASK);
    expect(found).toHaveProperty('reason', expect.stringContaining('XDG_CACHE_HOME'));
    expect([u.asked.length, u.said]).toEqual([0, []]);
  });

  it('a cache folder that cannot be written: unavailable, says which', async () => {
    const u = await user();
    const file = await program(join(u.root, 'file'), '');
    const found = await u.finder({ env: { XDG_CACHE_HOME: file } })(ASK);
    expect(found).toHaveProperty('reason', expect.stringMatching(/file\S* cannot be written/));
    expect(u.asked).toHaveLength(0);
  });
});

/** The line of a run on `machine` with the real release, stopped by that line: nothing is asked for. */
async function stoppedLine(machine: TyMachine | undefined) {
  const u = await user();
  const stop = new AbortController();
  const said: string[] = [];
  const env = { XDG_CACHE_HOME: u.root, HTTPS_PROXY: u.server.url };
  const say = (line: string) => {
    said.push(line);
    stop.abort();
  };
  await u.finder({ env, machine, release: undefined, say })({
    signal: stop.signal,
    download: true,
  });
  expect([said.length, u.asked.length]).toEqual([1, 0]);
  return { root: u.root, line: said[0] ?? '' };
}

describe('the build for the machine', () => {
  // The real pins: each run is stopped by the line that comes before its download, so nothing leaves.
  it.each<[string, string, boolean, string, string]>([
    ['linux', 'x64', false, 'linux-x64-gnu/ty', 'x86_64-unknown-linux-gnu.tar.gz'],
    ['linux', 'x64', true, 'linux-x64-musl/ty', 'x86_64-unknown-linux-musl.tar.gz'],
    ['linux', 'arm64', false, 'linux-arm64-gnu/ty', 'aarch64-unknown-linux-gnu.tar.gz'],
    ['linux', 'arm64', true, 'linux-arm64-musl/ty', 'aarch64-unknown-linux-musl.tar.gz'],
    ['darwin', 'x64', false, 'darwin-x64/ty', 'x86_64-apple-darwin.tar.gz'],
    ['darwin', 'arm64', false, 'darwin-arm64/ty', 'aarch64-apple-darwin.tar.gz'],
    ['win32', 'x64', false, 'win32-x64/ty.exe', 'x86_64-pc-windows-msvc.zip'],
    ['win32', 'arm64', false, 'win32-arm64/ty.exe', 'aarch64-pc-windows-msvc.zip'],
  ])('%s %s, musl %s: %s', async (platform, arch, musl, kept, archive) => {
    const { root, line } = await stoppedLine({ platform, arch, musl, home: undefined });
    const url = `https://github.com/astral-sh/ty/releases/download/1.5.0/ty-${archive}`;
    expect(line).toContain(` ${url} to ${join(root, 'cpg', 'ty', '1.5.0', kept)}`);
  });

  it.each([
    ['linux', 'riscv64'],
    ['freebsd', 'x64'],
  ])('%s %s has none: unavailable, and nothing is asked for', async (platform, arch) => {
    const u = await user();
    const machine = { platform, arch, musl: false, home: undefined };
    const found = await u.finder({ machine, release: undefined })(ASK);
    expect(found).toHaveProperty('reason', expect.stringContaining(`${platform}-${arch}`));
    expect([u.asked.length, u.said]).toEqual([0, []]);
  });

  it('this machine, when none is given: its platform, its processor, and its C library on Linux', async () => {
    const { line } = await stoppedLine(undefined);
    // `ldd` is glibc's or musl's own, and says which in its version.
    const { stdout, stderr } = spawnSync('ldd', ['--version'], { encoding: 'utf8' });
    const libc =
      process.platform === 'linux' ? (/musl/.test(stdout + stderr) ? '-musl' : '-gnu') : '';
    expect(line).toContain(join('1.5.0', `${process.platform}-${process.arch}${libc}`, 'ty'));
  });

  // A report names the peers of the process' sockets, by a DNS question each, unless it is told not to.
  it.runIf(process.platform === 'linux')(
    "a Linux whose report names no glibc gets the musl build; the report asks for no peer's name",
    async () => {
      const { report } = process;
      const flag = (): unknown => Reflect.get(report, 'excludeNetwork');
      Reflect.set(report, 'excludeNetwork', false);
      const during: unknown[] = [];
      const spy = vi.spyOn(report, 'getReport').mockImplementation(() => {
        during.push(flag());
        return { header: {} };
      });
      const { line } = await stoppedLine(undefined).finally(() => spy.mockRestore());
      expect(line).toContain(join('1.5.0', `linux-${process.arch}-musl`, 'ty'));
      expect([during, flag()]).toEqual([[true], false]);
    },
  );

  // Node's docs: header.glibcVersionRuntime is there on glibc alone.
  it.each<[string, unknown, boolean]>([
    ['glibc', { header: { glibcVersionRuntime: '2.39', glibcVersionCompiler: '2.28' } }, false],
    ['musl', { header: { arch: 'x64' } }, true],
  ])('isMusl: a report of a Linux on %s', (_libc, report, musl) => {
    expect(isMusl(report)).toBe(musl);
  });
});
