// Loop 15 decisions 677 and 696: every shipped host that runs the engine looks for ty over its own
// environment (the engine reads none itself), and does so with no configuration at all. CPG_TY names no file,
// so what each built host says holds the one thing only its own lookup can know: that path. The hosts are those of
// tools/build-stamp-hosts.test.mjs, which fails when there is a new one.

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT = 60_000;
const SAID = 'ty unavailable: CPG_TY is /nowhere/ty, which is not a file';
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT|CPG)_/.test(name))),
  CPG_TY: '/nowhere/ty',
};
/** How often `text` tells the user. */
const times = (text) => text.split(SAID).length - 1;
const ends = [];
let root;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cpg-ty-hosts-')));
  // .git bounds the search for a configuration file: there is none.
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, 'a.py'), 'def a(): pass\n');
});
afterAll(async () => {
  await Promise.all(ends.splice(0).map((end) => end()));
  rmSync(root, { recursive: true, force: true });
});

describe('each host looks for ty over its own environment', () => {
  it('cpg', { timeout: TIMEOUT }, () => {
    const cli = join(REPO, 'apps', 'cli', 'dist', 'main.js');
    const { stderr } = spawnSync(process.execPath, [cli, 'verify', root], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
    expect(times(stderr)).toBe(1);
  });

  it('cpg-mcp', { timeout: TIMEOUT }, async () => {
    const entry = join(REPO, 'apps', 'mcp', 'dist', 'main.js');
    const server = spawn(process.execPath, [entry, '--workspace', root], { cwd: root, env });
    ends.push(() => server.kill('SIGKILL'));
    let said = '';
    let out = '';
    server.stderr.setEncoding('utf8').on('data', (chunk) => (said += chunk));
    server.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    await expect.poll(() => said, { timeout: TIMEOUT / 2 }).toContain(SAID);
    // stdout is the protocol's alone: one request, one line, its answer.
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' })}\n`);
    await expect.poll(() => out, { timeout: TIMEOUT / 2 }).toContain('\n');
    expect(JSON.parse(out)).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect(times(said)).toBe(1);
  });

  it("the VS Code extension's engine worker", { timeout: TIMEOUT }, async () => {
    const worker = new Worker(join(REPO, 'apps', 'vscode', 'dist', 'engine-worker.js'), { env });
    ends.push(() => worker.terminate());
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's postMessage takes no targetOrigin (Window's does).
    const send = (message) => worker.postMessage(message);
    const watch = {
      id: 'host',
      directoryEvents: 'all',
      moveEvents: 'none',
      reportsErrors: true,
      reportsOverflow: false,
      honoursIgnore: 'advisory',
      pathCase: 'sensitive',
    };
    const config = {
      root,
      trailingMs: 20,
      ceilingMs: 200,
      resolve: { python: { checker: 'fill' } },
    };
    const events = [];
    worker.on('message', (message) => {
      if (message.type === 'connected') {
        send({ type: 'watch', id: 2, session: 1, config, rescan: false });
      } else if (message.type === 'backend-subscribe') {
        send({ type: 'backend-subscribed', sub: message.sub, capabilities: watch });
      } else if (message.type === 'event') events.push(JSON.stringify(message.event));
    });
    const consumers = { inspect: false, store: 'memory', vscode: true };
    send({ type: 'create', config: { version: '0', consumers }, watch });
    const target = { host: '127.0.0.1', port: 1, graph: 'cpg' };
    send({ type: 'connect', id: 1, target, readOnly: false });
    await expect.poll(() => events.join('\n'), { timeout: TIMEOUT / 2 }).toContain(SAID);
    expect(times(events.join('\n'))).toBe(1);
  });
});
