// Sprint 15D: the download of ty as the built hosts and real processes do it. No test here reaches the
// internet: the hosts' only way out is a proxy of the test, which refuses (a laptop offline, a firm's
// firewall) or accepts and never answers (the slow server of the controller's point C1.4). Whole processes
// that download at once, or are killed while they write, run on the built engine with a release of our own.
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { release, serve } from '../packages/engine/test/support/ty-release.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(REPO, 'apps', 'cli', 'dist', 'main.js');
const TIMEOUT = 60_000;
/** What a host answers in while a download hangs: far below the download's own 10 s limit. */
const LIVE = 5_000;

const ends = [];
afterEach(async () => {
  for (const end of ends.splice(0).toReversed()) await end();
});

function folder(name) {
  const made = realpathSync(mkdtempSync(join(tmpdir(), name)));
  ends.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

/** A Python workspace with no configuration: ty is the default (loop 15 decision 696). */
function workspace(files = { 'a.py': 'def a(): pass\n' }) {
  const root = folder('cpg-ty-download-');
  // .git bounds the search for a configuration file.
  mkdirSync(join(root, '.git'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}
const OFF = 'version: 1\nresolve: { python: { checker: off } }\n';

/** A proxy that answers each request with `answer`, or not at all; `asked` holds their first lines. */
async function proxy(answer) {
  const asked = [];
  const open = new Set();
  const server = createServer((socket) => {
    open.add(socket);
    socket.on('error', () => {});
    socket.once('data', (data) => {
      asked.push(String(data).split('\r\n')[0]);
      if (answer !== undefined) socket.end(answer);
    });
  });
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  ends.push(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        for (const socket of open) socket.destroy();
      }),
  );
  return { url: `http://127.0.0.1:${server.address().port}`, asked };
}
const REFUSES = 'HTTP/1.1 403 Forbidden\r\n\r\n';
const CONNECT = 'CONNECT github.com:443 HTTP/1.1';

/** The environment of a user without ty, whose only way out is `url`. */
function userEnv(url) {
  return { PATH: '/usr/bin:/bin', HOME: folder('cpg ty home-'), HTTPS_PROXY: url };
}

/** A process that is killed with the test. */
function start(args, options) {
  const child = spawn(process.execPath, args, options);
  const said = { out: '', err: '' };
  child.stdout.setEncoding('utf8').on('data', (chunk) => (said.out += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (said.err += chunk));
  const ended = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  ends.push(() => {
    child.kill('SIGKILL');
    return ended;
  });
  return { child, said, ended };
}
const lines = (text, part) => text.split('\n').filter((line) => line.includes(part));

describe('cpg', () => {
  it(
    'cannot download: one line, one warning with what to do, and the index ends as without ty',
    { timeout: TIMEOUT },
    async () => {
      const { url, asked } = await proxy(REFUSES);
      const root = workspace();
      const { said, ended } = start([CLI, 'index', root], { cwd: root, env: userEnv(url) });
      expect(await ended).toEqual({ code: 0, signal: null });
      expect(asked).toEqual([CONNECT]);
      expect(lines(said.err, 'downloading ty')).toHaveLength(1);
      const warnings = lines(said.err, 'ty unavailable');
      expect(warnings).toHaveLength(1);
      for (const part of ['github.com', 'uv tool install ty==', 'CPG_TY'])
        expect(warnings[0]).toContain(part);
      expect(said.err.indexOf('downloading ty')).toBeLessThan(said.err.indexOf('ty unavailable'));
      expect(said.out).toContain('written nodes=');
      expect(said.out).not.toContain('downloading');
    },
  );

  // Only a workspace that wants ty and may not have it is told so.
  it.each([
    ['no Python file', { 'a.ts': 'export {};\n' }, {}, 0],
    ['the checker off', { 'cpg.config.yaml': OFF, 'a.py': '' }, {}, 0],
    ['CPG_TY_DOWNLOAD=off', { 'a.py': '' }, { CPG_TY_DOWNLOAD: 'off' }, 1],
  ])(
    '%s: nothing is asked of the network',
    { timeout: TIMEOUT },
    async (_why, files, more, warnings) => {
      const { url, asked } = await proxy(REFUSES);
      const root = workspace(files);
      const env = { ...userEnv(url), ...more };
      const { said, ended } = start([CLI, 'index', root], { cwd: root, env });
      expect(await ended).toEqual({ code: 0, signal: null });
      expect([asked, lines(said.err, 'downloading')]).toEqual([[], []]);
      expect(lines(said.err, 'ty unavailable')).toHaveLength(warnings);
      expect(lines(said.err, 'basedpyright')).toEqual([]);
    },
  );

  it(
    'verify downloads nothing: it says that there is none yet (C1.6)',
    { timeout: TIMEOUT },
    async () => {
      const { url, asked } = await proxy(REFUSES);
      const root = workspace();
      const { said, ended } = start([CLI, 'verify', root], { cwd: root, env: userEnv(url) });
      expect(await ended).toEqual({ code: 0, signal: null });
      expect([asked, lines(said.err, 'downloading ')]).toEqual([[], []]);
      expect(lines(said.out, 'resolution-health')[0]).toMatch(
        /checker ty unavailable: .*none is downloaded yet/,
      );
    },
  );

  it(
    'a download that hangs is given up after 10 s, once, and the index ends',
    { timeout: TIMEOUT },
    async () => {
      const { url, asked } = await proxy();
      const root = workspace();
      const { said, ended } = start([CLI, 'index', root], { cwd: root, env: userEnv(url) });
      expect(await ended).toEqual({ code: 0, signal: null });
      expect(asked).toEqual([CONNECT]);
      const warnings = lines(said.err, 'ty unavailable');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('github.com did not answer in 10 s');
    },
  );

  // C-CLI I-27: exit 130 in 2 s, and nothing is written.
  it('Ctrl-C ends an index whose download hangs', { timeout: TIMEOUT }, async () => {
    const { url, asked } = await proxy();
    const root = workspace();
    const { child, said, ended } = start([CLI, 'index', root], { cwd: root, env: userEnv(url) });
    await expect.poll(() => asked, { timeout: TIMEOUT / 2 }).toEqual([CONNECT]);
    const begun = performance.now();
    child.kill('SIGINT');
    expect(await ended).toEqual({ code: 130, signal: null });
    expect(performance.now() - begun).toBeLessThan(2000);
    expect(said.out).toContain('written nodes=0 edges=0');
  });
});

// Their own word against a download: vitest's guard (tools/no-download.mjs) does not reach a gate.
describe('the gates that index the ladder, which has Python files', () => {
  it.each(['check-sparsity.mjs', 'purity-proof.mjs'])(
    '%s asks nothing of the network',
    { timeout: TIMEOUT },
    async (gate) => {
      const { url, asked } = await proxy(REFUSES);
      // The gates run bun, so the PATH is the machine's, less any folder that holds a ty.
      const PATH = (process.env.PATH ?? '')
        .split(':')
        .filter((dir) => dir !== '' && !existsSync(join(dir, 'ty')))
        .concat(dirname(process.execPath))
        .join(':');
      const env = { ...userEnv(url), PATH };
      const { ended } = start([join(REPO, 'tools', gate)], { cwd: REPO, env });
      expect(await ended).toEqual({ code: 0, signal: null });
      expect(asked).toEqual([]);
    },
  );
});

describe('cpg-mcp, while the download hangs (C1.4)', () => {
  it(
    'answers initialize, the tool list and graph_status; stdout is the protocol alone',
    { timeout: TIMEOUT },
    async () => {
      const { url, asked } = await proxy();
      const root = workspace();
      const entry = join(REPO, 'apps', 'mcp', 'dist', 'main.js');
      const { child, said } = start([entry, '--workspace', root], { cwd: root, env: userEnv(url) });
      await expect.poll(() => asked, { timeout: TIMEOUT / 2 }).toEqual([CONNECT]);
      const begun = performance.now();
      const send = (message) =>
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      const clientInfo = { name: 'test', version: '0' };
      const params = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo };
      send({ id: 1, method: 'initialize', params });
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
      send({ id: 3, method: 'tools/call', params: { name: 'graph_status', arguments: {} } });
      await expect.poll(() => said.out.trim().split('\n').length, { timeout: LIVE }).toBe(3);
      expect(performance.now() - begun).toBeLessThan(LIVE);
      const answers = said.out
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(new Set(answers.map(({ id }) => id))).toEqual(new Set([1, 2, 3]));
      const { result } = answers.find(({ id }) => id === 3);
      expect(JSON.stringify(result)).toContain('indexing');
      expect(lines(said.err, 'cpg-mcp: downloading ty')).toHaveLength(1);
    },
  );
});

describe("the VS Code extension's engine worker", () => {
  const watch = {
    id: 'host',
    directoryEvents: 'all',
    moveEvents: 'none',
    reportsErrors: true,
    reportsOverflow: false,
    honoursIgnore: 'advisory',
    pathCase: 'sensitive',
  };
  /** A worker that watches `root`; `heard` holds each message it posts. */
  function watching(root, env, tyFailed) {
    const worker = new Worker(join(REPO, 'apps', 'vscode', 'dist', 'engine-worker.js'), { env });
    ends.push(() => worker.terminate());
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's postMessage takes no targetOrigin (Window's does).
    const send = (message) => worker.postMessage(message);
    const python = { checker: 'fill' };
    const config = { root, trailingMs: 20, ceilingMs: 200, resolve: { python } };
    const heard = [];
    worker.on('message', (message) => {
      heard.push(message);
      if (message.type === 'connected')
        send({ type: 'watch', id: 2, session: 1, config, rescan: false });
      else if (message.type === 'backend-subscribe')
        send({ type: 'backend-subscribed', sub: message.sub, capabilities: watch });
      else if (message.type === 'backend-close') send({ type: 'backend-closed', sub: message.sub });
    });
    const consumers = { inspect: false, store: 'memory', vscode: true };
    const failed = tyFailed === undefined ? {} : { tyFailed };
    send({ type: 'create', config: { version: '0', consumers }, watch, ...failed });
    const target = { host: '127.0.0.1', port: 1, graph: 'cpg' };
    send({ type: 'connect', id: 1, target, readOnly: false });
    const event = (kind) =>
      heard.find((message) => message.type === 'event' && message.event.kind === kind)?.event;
    return { send, heard, event };
  }

  it(
    'says that it downloads, and its watch stops at once while the download hangs (C1.4)',
    { timeout: TIMEOUT },
    async () => {
      const { url, asked } = await proxy();
      const { send, heard, event } = watching(workspace(), userEnv(url));
      await expect.poll(() => asked, { timeout: TIMEOUT / 2 }).toEqual([CONNECT]);
      const said = heard.filter(({ type }) => type === 'say');
      expect(said).toEqual([{ type: 'say', line: expect.stringContaining('downloading ty') }]);
      const begun = performance.now();
      send({ type: 'abort', id: 2 });
      await expect
        .poll(() => event('closed'), { timeout: LIVE })
        .toMatchObject({ reason: 'signal' });
      expect(performance.now() - begun).toBeLessThan(LIVE);
      expect(heard.filter(({ type }) => type === 'ty-failed')).toEqual([]);
    },
  );

  it(
    'a failure is told to the host once; a worker that is given it asks for nothing (C1.5)',
    { timeout: TIMEOUT },
    async () => {
      const { url, asked } = await proxy(REFUSES);
      const root = workspace();
      const env = userEnv(url);
      const first = watching(root, env);
      await expect.poll(() => first.event('ready'), { timeout: TIMEOUT / 2 }).toBeDefined();
      const failures = first.heard.filter(({ type }) => type === 'ty-failed');
      expect(failures).toEqual([{ type: 'ty-failed', why: expect.stringContaining('github.com') }]);
      expect(asked).toEqual([CONNECT]);
      const next = watching(root, env, failures[0].why);
      await expect.poll(() => next.event('ready'), { timeout: TIMEOUT / 2 }).toBeDefined();
      expect(asked).toEqual([CONNECT]);
      expect(next.heard.filter(({ type }) => type === 'say' || type === 'ty-failed')).toEqual([]);
      expect(JSON.stringify(next.event('ready'))).toContain('ty unavailable');
    },
  );
});

describe('whole processes on one cache', () => {
  const PROGRAM = Buffer.concat([
    Buffer.from('#!/bin/sh\necho "ty 1.5.0"\nexit 0\n'),
    Buffer.alloc(10_000_000, 'x'),
  ]);
  const { archive, build } = release(PROGRAM);
  /** Finds ty in a process of its own and prints what it found. */
  const FIND = `
    const [from, build, half] = process.argv.slice(1);
    if (half !== undefined) {
      // Each file this process writes is cut in the middle of its bytes, by SIGKILL.
      const files = require('node:fs/promises');
      const { open } = files;
      files.open = async (...args) => {
        const handle = await open(...args);
        const write = handle.writeFile.bind(handle);
        handle.writeFile = async (bytes) => {
          await write(bytes.subarray(0, bytes.length / 2));
          process.kill(process.pid, 'SIGKILL');
          await new Promise(() => {});
        };
        return handle;
      };
    }
    const { tyFinder } = require(${JSON.stringify(join(REPO, 'packages/engine/dist/ty/find.js'))});
    const find = tyFinder({
      env: process.env,
      say: () => {},
      machine: { platform: 'linux', arch: 'x64', musl: false, home: undefined },
      release: { from, build: JSON.parse(build) },
    });
    find({ signal: new AbortController().signal, download: true })
      .then((found) => console.log(JSON.stringify(found)));
  `;
  async function cache() {
    const server = await serve((_request, response) => response.end(archive));
    ends.push(server.close);
    const env = { XDG_CACHE_HOME: folder('cpg ty cache-') };
    const kept = join(env.XDG_CACHE_HOME, 'cpg', 'ty', '1.5.0', 'linux-x64-gnu');
    const find = (...half) =>
      start(['-e', FIND, server.url, JSON.stringify(build), ...half], { env });
    const left = () => {
      try {
        return readdirSync(kept);
      } catch {
        return [];
      }
    };
    return { find, kept, left, server };
  }

  it(
    'two at once: both find the one good file, and nothing else is left',
    { timeout: TIMEOUT },
    async () => {
      const c = await cache();
      const both = [c.find(), c.find()];
      for (const { said, ended } of both) {
        expect(await ended).toEqual({ code: 0, signal: null });
        expect(JSON.parse(said.out)).toMatchObject({ kind: 'found', command: join(c.kept, 'ty') });
      }
      expect(readFileSync(join(c.kept, 'ty')).equals(PROGRAM)).toBe(true);
      expect(c.left()).toEqual(['ty']);
    },
  );

  it(
    'killed while it writes: no ty stands there in part, and the next process gets a whole one',
    { timeout: TIMEOUT },
    async () => {
      const c = await cache();
      expect(await c.find('half').ended).toEqual({ code: null, signal: 'SIGKILL' });
      const [part, ...more] = c.left();
      expect([part === 'ty', more]).toEqual([false, []]);
      expect(statSync(join(c.kept, part)).size).toBe(Math.floor(PROGRAM.length / 2));
      const next = c.find();
      await next.ended;
      expect(JSON.parse(next.said.out)).toMatchObject({ kind: 'found' });
      expect(readFileSync(join(c.kept, 'ty')).equals(PROGRAM)).toBe(true);
    },
  );
});
