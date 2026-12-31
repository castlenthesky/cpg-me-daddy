// Sprint 15D: the download of ty and its write, against a local server that sends planted archives. Each
// expected value comes from the sprint's rules 2, 3 and 5 and the controller's points C1.2 and C1.3.
import { rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  pinned,
  release,
  sends,
  serve,
  tarGz,
  tyProgram,
  zip,
  type Entry,
} from '../../test/support/ty-release';
import { installTy, redirected, TY_LIMITS, type TyRequest } from './install';
import type { TyBuild } from './release';

/** What the file system does in place of the real thing; empty between tests. */
interface Broken {
  writeFile?: () => Promise<never>;
  rename?: (from: string) => Promise<never>;
  /** Told of each file that is synced, by the path it was opened at. */
  synced?: (path: string) => void;
}
const broken = vi.hoisted((): Broken => ({}));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    rename: (from: string, to: string) => broken.rename?.(from) ?? real.rename(from, to),
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      if (broken.writeFile !== undefined) handle.writeFile = broken.writeFile;
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        broken.synced?.(String(args[0]));
      };
      return handle;
    },
  };
});

const ends: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  delete broken.writeFile;
  delete broken.rename;
  delete broken.synced;
  await Promise.all(ends.splice(0).map((end) => end()));
});

const LIMITS = { answerMs: 5000, wholeMs: 5000 };
const TY = tyProgram();
const requestTo = (url: string): TyRequest => ({
  url,
  env: {},
  signal: new AbortController().signal,
  limits: LIMITS,
});
const no = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), 'cpg-ty-install-'));
  ends.push(() => rm(made, { recursive: true, force: true }));
  return made;
}

async function server(answer: Parameters<typeof serve>[0]) {
  const made = await serve(answer);
  ends.push(made.close);
  return made;
}

/** installTy into `<a new folder>/kept/ty`: what it threw, and all that is there afterwards. */
async function install(url: string, build: TyBuild, over: Partial<TyRequest> = {}) {
  const root = await folder();
  const to = join(root, 'kept', 'ty');
  const request = { url, env: {}, signal: new AbortController().signal, limits: LIMITS, ...over };
  const failed = await installTy(build, to, request).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failed === undefined || failed instanceof Error).toBe(true);
  return {
    failed: failed instanceof Error ? failed.message : undefined,
    left: (await readdir(root, { recursive: true })).toSorted(),
    to,
  };
}
const NOTHING = ['kept'];

describe('installTy: the archive', () => {
  it('a .tar.gz: its ty stands at the path, whole and executable, and nothing else is there', async () => {
    const { archive, build } = release();
    const { url } = await server(sends(archive));
    const { failed, left, to } = await install(url, build);
    expect([failed, left]).toEqual([undefined, ['kept', join('kept', 'ty')]]);
    expect(await readFile(to)).toEqual(TY);
    expect((await stat(to)).mode & 0o777).toBe(0o755);
  });

  it.each([
    ['deflated', false],
    ['stored', true],
  ])('a .zip, %s: its ty.exe', async (_how, stored) => {
    const entries = [
      { name: 'README', body: Buffer.from('ty.exe') },
      { name: 'ty.exe', body: TY },
    ];
    const archive = zip(entries, stored);
    const { url } = await server(sends(archive));
    const { failed, to } = await install(url, pinned('x-pc-windows-msvc.zip', archive, TY));
    expect(failed).toBeUndefined();
    expect(await readFile(to)).toEqual(TY);
  });

  const evil: readonly Entry[] = [
    { name: '../evil', body: Buffer.from('evil') },
    { name: '../ty', body: Buffer.from('evil') },
    { name: 'x/../ty-x/ty', body: Buffer.from('evil') },
    { name: 'ty-x/ty.txt', body: Buffer.from('evil') },
  ];
  it.each([
    ['tar.gz', 'ty-x/ty', tarGz],
    ['zip', 'ty.exe', zip],
  ])('a .%s that names paths outside the folder: only ty is taken', async (kind, ty, pack) => {
    // An absolute path of the test's own, so that a wrong program harms nothing else.
    const elsewhere = await folder();
    const all = [...evil, { name: join(elsewhere, 'evil'), body: Buffer.from('evil') }];
    const archive = pack([...all, { name: ty, body: TY }, ...all]);
    const name = `x.${kind}`;
    const { url } = await server(sends(archive));
    const { failed, left, to } = await install(url, pinned(name, archive, TY));
    expect([failed, left]).toEqual([undefined, ['kept', join('kept', 'ty')]]);
    expect(await readFile(to)).toEqual(TY);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it.each<[string, string, Buffer]>([
    ['a .tar.gz without ty', 'x.tar.gz', tarGz([{ name: 'ty-x/tz', body: TY }])],
    [
      'a .tar.gz whose ty is a link',
      'x.tar.gz',
      tarGz([{ name: 'ty-x/ty', type: '2', link: '/bin/sh' }]),
    ],
    ['a .zip without ty.exe', 'x.zip', zip([{ name: 'bin/ty.exe', body: TY }])],
    ['a ty with another sha256', 'x.tar.gz', tarGz([{ name: 'ty-x/ty', body: tyProgram('9') }])],
  ])('%s: refused, nothing is written', async (_what, name, archive) => {
    const { url } = await server(sends(archive));
    const { failed, left } = await install(url, pinned(name, archive, TY));
    expect(failed).toContain('archive does not hold the ty it should');
    expect(left).toEqual(NOTHING);
  });
});

describe('installTy: what does not come', () => {
  it("a host's limits are C-RESOLVE's: 10 s to the answer, 120 s in all", () => {
    expect(TY_LIMITS).toEqual({ answerMs: 10_000, wholeMs: 120_000 });
  });

  const { archive, build } = release();

  it('an archive with another sha256 is refused before it is unpacked, with both sums', async () => {
    // Not even a gzip: unpacked first, the failure would be zlib's.
    const other = Buffer.alloc(archive.length, 'x');
    const { url } = await server(sends(other));
    const { failed, left } = await install(url, build);
    expect(failed).toContain('not the release');
    expect(failed).toContain(pinned('', other, other).sha256);
    expect(failed).toContain(build.sha256);
    expect(left).toEqual(NOTHING);
  });

  it("a proxy's login page is not the release", async () => {
    const { url } = await server(sends(Buffer.from('<html>Please log in</html>')));
    const { failed, left } = await install(url, build);
    expect(failed).toContain('not the release');
    expect(left).toEqual(NOTHING);
  });

  it.each([404, 403, 500, 204])('a %i: says so', async (status) => {
    const { url } = await server(sends(archive, status));
    const { failed, left } = await install(url, build);
    expect(failed).toContain(`answered ${String(status)}`);
    expect(left).toEqual(NOTHING);
  });

  it('more bytes than the release has: the read stops there', async () => {
    let sent = 0;
    let gone = false;
    const { url } = await server((_request, response) => {
      const more = setInterval(() => {
        sent += 1000;
        response.write(Buffer.alloc(1000));
      }, 1);
      response.on('close', () => {
        clearInterval(more);
        gone = true;
      });
    });
    const { failed, left } = await install(url, build);
    expect(failed).toContain(`more than ${String(build.bytes)} bytes`);
    expect(left).toEqual(NOTHING);
    await expect.poll(() => gone).toBe(true);
    expect(sent).toBeLessThan(1_000_000);
  });

  it('nobody there: says the host could not be reached', async () => {
    const { url, close } = await server(sends(archive));
    await close();
    const { failed, left } = await install(url, build);
    expect(failed).toContain('could not be reached (ECONNREFUSED)');
    expect(left).toEqual(NOTHING);
  });

  it('no answer: given up after answerMs', async () => {
    const { url } = await server(() => {});
    const begun = performance.now();
    const { failed, left } = await install(url, build, {
      limits: { answerMs: 100, wholeMs: 60_000 },
    });
    expect(failed).toContain('did not answer in 0.1 s');
    expect(performance.now() - begun).toBeLessThan(5000);
    expect(left).toEqual(NOTHING);
  });

  it('answerMs is for all the redirects together', async () => {
    const { url } = await server((_request, response) => {
      setTimeout(() => response.writeHead(302, { location: '/again' }).end(), 80);
    });
    const limits = { answerMs: 200, wholeMs: 60_000 };
    expect((await install(url, build, { limits })).failed).toContain('did not answer in 0.2 s');
  });

  it('a body that never ends: given up after wholeMs, though bytes still come', async () => {
    const { url } = await server((_request, response) => {
      const more = setInterval(() => response.write('x'), 10);
      response.on('close', () => clearInterval(more));
    });
    const limits = { answerMs: 60_000, wholeMs: 200 };
    const { failed, left } = await install(url, build, { limits });
    expect(failed).toContain('did not send it all in 0.2 s');
    expect(left).toEqual(NOTHING);
  });

  it('a body slower than answerMs still arrives: that limit is for the answer alone', async () => {
    const { url } = await server((_request, response) => {
      response.writeHead(200).flushHeaders();
      setTimeout(() => response.end(archive), 1300);
    });
    const limits = { answerMs: 1000, wholeMs: 60_000 };
    expect((await install(url, build, { limits })).failed).toBeUndefined();
  });

  it('a body cut short is not the release', async () => {
    const { url } = await server((_request, response) => {
      response.writeHead(200, { 'content-length': archive.length });
      response.write(archive.subarray(0, 100), () => response.destroy());
    });
    const { failed, left } = await install(url, build);
    expect(failed).toBeDefined();
    expect(left).toEqual(NOTHING);
  });

  it.each([
    ['before the answer', false],
    ['while the file arrives', true],
  ])('the signal ends it at once, %s, and the connection with it', async (_when, begins) => {
    let gone = false;
    const { url, asked } = await server((_request, response) => {
      response.on('close', () => (gone = true));
      if (begins) response.write(archive.subarray(0, 100));
    });
    const stop = new AbortController();
    const installing = install(url, build, {
      signal: stop.signal,
      limits: { answerMs: 60_000, wholeMs: 60_000 },
    });
    await expect.poll(() => asked.length).toBe(1);
    // Time for the first bytes to come, when some do.
    await sleep(50);
    stop.abort();
    const { failed, left } = await installing;
    expect(failed).toBeDefined();
    expect(left).toEqual(NOTHING);
    await expect.poll(() => gone).toBe(true);
  });
});

describe('installTy: the request', () => {
  const { archive, build } = release();

  it('one GET that carries the name cpg and nothing of the user, the machine or the workspace', async () => {
    const { url, asked } = await server(sends(archive));
    await install(`${url}/1.5.0/ty-x.tar.gz`, build);
    expect(asked.map(({ method, url: path }) => `${method} ${path}`)).toEqual([
      'GET /1.5.0/ty-x.tar.gz',
    ]);
    expect(asked[0]?.headers).toEqual({
      host: url.slice('http://'.length),
      'user-agent': 'cpg',
      connection: 'close',
    });
  });

  it.each([301, 302, 303, 307, 308])('follows a %i, to another host too', async (status) => {
    const there = await server(sends(archive));
    const { url } = await server((_request, response) => {
      response.writeHead(status, { location: `${there.url}/file` }).end();
    });
    expect((await install(url, build)).failed).toBeUndefined();
    expect(there.asked.map((request) => request.url)).toEqual(['/file']);
  });

  /** A server that redirects `times` times, by relative addresses, before it sends the archive. */
  const redirecting = (times: number) =>
    server((request, response) => {
      const hop = Number(request.url?.slice(1));
      if (hop < times) response.writeHead(302, { location: String(hop + 1) }).end();
      else response.end(archive);
    });

  it('follows 5 redirects and not a 6th', async () => {
    const five = await redirecting(5);
    expect((await install(`${five.url}/0`, build)).failed).toBeUndefined();
    const six = await redirecting(6);
    const { failed, left } = await install(`${six.url}/0`, build);
    expect(failed).toContain('redirects more than 5 times');
    expect(six.asked).toHaveLength(6);
    expect(left).toEqual(NOTHING);
  });

  it('a redirect to another scheme is not followed', async () => {
    const { url } = await server((_request, response) => {
      response.writeHead(302, { location: 'ftp://ty.invalid/x' }).end();
    });
    const { failed, left } = await install(url, build);
    expect(failed).toContain('is not followed');
    expect(left).toEqual(NOTHING);
  });

  const from = new URL('https://github.com/a/b');
  it.each([
    ['https://other.example/x?y=1', 'https://other.example/x?y=1'],
    ['/c', 'https://github.com/c'],
    ['//other.example/x', 'https://other.example/x'],
  ])('redirected: from https to %s', (location, to) => {
    expect(redirected(from, location).href).toBe(to);
  });

  it.each(['http://github.com/a/b', 'file:///etc/passwd', 'ftp://github.com/x', 'data:,x'])(
    'redirected: never from https to %s',
    (location) => {
      expect(() => redirected(from, location)).toThrow('is not followed');
    },
  );

  it.each([undefined, 'http://['])('redirected: %s is no address', (location) => {
    expect(() => redirected(from, location)).toThrow('github.com redirects to nowhere');
  });

  it('goes through the proxy the environment names, and not for a host NO_PROXY names', async () => {
    const proxy = await server(sends(archive));
    const { url, asked } = await server(sends(archive));
    const env = { http_proxy: proxy.url };
    expect((await install(`${url}/x`, build, { env })).failed).toBeUndefined();
    expect([proxy.asked.map((request) => request.url), asked.length]).toEqual([[`${url}/x`], 0]);
    await install(`${url}/x`, build, { env: { ...env, no_proxy: '127.0.0.1' } });
    expect([proxy.asked.length, asked.length]).toEqual([1, 1]);
  });

  // Node's own abort and time limit do not reach a tunnel that is still being made.
  it.each([
    ['never answers', ''],
    ['makes the tunnel, and then nothing comes through it', 'HTTP/1.1 200 OK\r\n\r\n'],
  ])(
    'a proxy that %s: given up after answerMs, or at once by the signal; its connection ends',
    async (_how, answer) => {
      let open = 0;
      const proxy = createServer((socket) => {
        open += 1;
        socket.on('close', () => (open -= 1));
        socket.on('error', () => {});
        socket.once('data', () => socket.write(answer));
        socket.resume();
      });
      await new Promise<void>((resolve) => {
        proxy.listen(0, '127.0.0.1', resolve);
      });
      ends.push(
        () =>
          new Promise((resolve) => {
            proxy.close(resolve);
          }),
      );
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server's address
      const { port } = proxy.address() as AddressInfo;
      const env = { HTTPS_PROXY: `http://127.0.0.1:${String(port)}` };
      const late = await install('https://ty.invalid/x', build, {
        env,
        limits: { answerMs: 100, wholeMs: 60_000 },
      });
      expect(late.failed).toContain('did not answer in 0.1 s');
      await expect.poll(() => open).toBe(0);
      const stop = new AbortController();
      const stopped = install('https://ty.invalid/x', build, {
        env,
        signal: stop.signal,
        limits: { answerMs: 60_000, wholeMs: 60_000 },
      });
      await expect.poll(() => open).toBe(1);
      stop.abort();
      expect((await stopped).failed).toBeDefined();
      await expect.poll(() => open).toBe(0);
    },
  );

  it.each(['HTTPS_PROXY', 'https_proxy'])(
    'https goes through %s, which learns the host and no more; one that refuses is named',
    async (name) => {
      const proxy = await server(sends(archive));
      const env = { [name]: proxy.url };
      const { failed } = await install('https://ty.invalid/a/secret/path', build, { env });
      expect(proxy.asked.map(({ method, url }) => `${method} ${url}`)).toEqual([
        'CONNECT ty.invalid:443',
      ]);
      expect(Object.keys(proxy.asked[0]?.headers ?? {})).not.toContain('user-agent');
      expect(failed).toContain('could not be reached (ERR_PROXY_TUNNEL)');
    },
  );
});

describe('installTy: https and NO_PROXY', () => {
  it.each(['NO_PROXY', 'no_proxy'])('%s keeps a host from HTTPS_PROXY', async (name) => {
    const proxy = await server(() => {});
    const closed = await server(() => {});
    await closed.close();
    const env = { HTTPS_PROXY: proxy.url, [name]: '127.0.0.1' };
    const { failed } = await install(closed.url.replace('http:', 'https:'), release().build, {
      env,
    });
    expect(failed).toContain('could not be reached (ECONNREFUSED)');
    expect(proxy.asked).toHaveLength(0);
  });
});

describe('installTy: the write', () => {
  const { archive, build } = release();
  it('a folder that cannot be made or written: says so, and nothing is asked for', async () => {
    const { url, asked } = await server(sends(archive));
    const root = await folder();
    await writeFile(join(root, 'file'), '');
    await expect(installTy(build, join(root, 'file', 'a', 'ty'), requestTo(url))).rejects.toThrow(
      /file.a cannot be written \(ENOTDIR\)$/,
    );
    expect(asked).toHaveLength(0);
  });

  // The superuser writes everywhere.
  it.skipIf(process.getuid?.() === 0)('a folder closed to the user: the same', async () => {
    const { url, asked } = await server(sends(archive));
    const closed = join(await folder(), 'closed');
    await mkdir(closed);
    await chmod(closed, 0o555);
    await expect(installTy(build, join(closed, 'ty'), requestTo(url))).rejects.toThrow(
      /closed cannot be written \(EACCES\)$/,
    );
    expect(asked).toHaveLength(0);
  });

  it('a folder that is gone when the download ends: the write is what failed, not the tidying after it', async () => {
    const root = await folder();
    const kept = join(root, 'kept');
    const { url } = await server((request, response) => {
      rmSync(kept, { recursive: true });
      writeFileSync(kept, 'a file now');
      sends(archive)(request, response);
    });
    const to = join(kept, 'ty');
    await expect(installTy(build, to, requestTo(url))).rejects.toThrow(
      `${to} could not be written (ENOTDIR)`,
    );
  });

  it('what stood there is replaced', async () => {
    const { url } = await server(sends(archive));
    const to = join(await folder(), 'ty');
    await writeFile(to, 'damaged');
    await installTy(build, to, requestTo(url));
    expect(await readFile(to)).toEqual(TY);
  });

  it.each([
    ['a full disk', { writeFile: no('ENOSPC') }, 'ENOSPC'],
    ['a rename that is refused', { rename: no('EPERM') }, 'EPERM'],
  ])('%s: says so, what stood there stands, and no part is left', async (_what, how, code) => {
    const { url } = await server(sends(archive));
    const root = await folder();
    const to = join(root, 'ty');
    await writeFile(to, 'before');
    Object.assign(broken, how);
    await expect(installTy(build, to, requestTo(url))).rejects.toThrow(
      `${to} could not be written (${code})`,
    );
    expect(await readFile(to, 'utf8')).toBe('before');
    expect(await readdir(root)).toEqual(['ty']);
  });

  it('the file is whole and executable, in the same folder and under another name, before it takes its place', async () => {
    const { url } = await server(sends(archive));
    const to = join(await folder(), 'ty');
    const seen: unknown[] = [];
    broken.rename = async (from) => {
      seen.push(join(from, '..') === join(to, '..'), from === to, await readFile(from));
      seen.push((await stat(from)).mode & 0o777);
      throw new Error('stopped here');
    };
    await expect(installTy(build, to, requestTo(url))).rejects.toThrow('stopped here');
    expect(seen).toEqual([true, false, TY, 0o755]);
  });

  it('two writers never share a part, and each part is synced before it takes its place', async () => {
    const { url } = await server(sends(archive));
    const to = join(await folder(), 'ty');
    const steps: string[] = [];
    broken.synced = (path) => steps.push(`synced ${path}`);
    broken.rename = async (from) => {
      steps.push(`renamed ${from}`);
      throw new Error('stopped here');
    };
    // One after the other: a name by the clock or by the process would do for two at once.
    await expect(installTy(build, to, requestTo(url))).rejects.toThrow('stopped here');
    await expect(installTy(build, to, requestTo(url))).rejects.toThrow('stopped here');
    const [first = '', second = ''] = steps
      .filter((step) => step.startsWith('renamed '))
      .map((step) => step.slice('renamed '.length));
    expect(first).not.toBe(second);
    expect(steps).toEqual([first, second].flatMap((part) => [`synced ${part}`, `renamed ${part}`]));
  });
});
