// Loop 14 decision 670: every shipped host that runs the engine asks git over its own environment, so git
// answers for the workspace's repository even when the host was started by a git hook, which names another
// one (GIT_DIR). The engine reads no environment itself (packages/engine/src/no-env.test.ts). Each host's
// built entry runs on one workspace whose `kept.gen.ts` git tracks though a .gitignore matches it. The hosts
// are those of tools/build-stamp-hosts.test.mjs, which fails when there is a new one.

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT = 60_000;
const NO_GIT_NAMES = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(GIT|CPG)_/.test(name)),
);

const dirs = [];
const ends = [];
let root;
/** Two tests are ignored; git tracks the one that names `tested`. */
let analyzed;
let env;

function repository(files, tracked) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cpg-tracked-hosts-')));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  for (const args of [
    ['init', '-q'],
    ['add', '-f', ...tracked],
  ]) {
    execFileSync('git', ['-C', dir, ...args], { env: NO_GIT_NAMES, stdio: 'pipe' });
  }
  return dir;
}

beforeAll(() => {
  const files = {
    '.gitignore': '*.gen.ts\n',
    'a.ts': 'export const a = 1;\n',
    'kept.gen.ts': 'export function keptByGit() {}\n',
    'built.gen.ts': 'export function writtenByABuild() {}\n',
  };
  root = repository(files, ['.gitignore', 'a.ts', 'kept.gen.ts']);
  const app = {
    'package.json': '{ "private": true, "main": "main.ts" }',
    'main.ts': "import { a } from './a';\nconsole.log(a);\n",
    'a.ts': 'export const a = 1;\nexport function tested() {}\nexport function lone() {}\n',
    '.gitignore': '*.test.ts\n',
    'a.test.ts': "import { tested } from './a';\n",
    'b.test.ts': "import { lone } from './a';\n",
  };
  analyzed = repository(app, ['a.test.ts']);
  const other = repository({ 'b.ts': '' }, ['b.ts']);
  env = {
    ...NO_GIT_NAMES,
    GIT_DIR: join(other, '.git'),
    GIT_INDEX_FILE: join(other, '.git', 'index'),
  };
});
afterAll(async () => {
  await Promise.all(ends.splice(0).map((end) => end()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The tools of a cpg-mcp on `workspace`. */
async function mcp(workspace) {
  const entry = join(REPO, 'apps', 'mcp', 'dist', 'main.js');
  const server = spawn(process.execPath, [entry, '--workspace', workspace], {
    cwd: workspace,
    env,
  });
  ends.push(() => server.kill('SIGKILL'));
  const answers = new Map();
  const lines = createInterface({ input: server.stdout });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.(message.result);
  });
  const send = (message) =>
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let id = 0;
  const ask = (method, params) =>
    new Promise((resolve) => {
      id += 1;
      answers.set(id, resolve);
      send({ id, method, params });
    });
  const call = async (name, args) =>
    JSON.parse((await ask('tools/call', { name, arguments: args })).content[0].text);
  await ask('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'tracked-hosts', version: '0' },
  });
  send({ method: 'notifications/initialized' });
  return call;
}

describe("each host asks the workspace's own repository, whatever a git hook names", () => {
  it('cpg', { timeout: TIMEOUT }, () => {
    const cli = join(REPO, 'apps', 'cli', 'dist', 'main.js');
    const args = [cli, 'index', '--dry-run', '--format=json', root];
    const out = execFileSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
    const paths = JSON.parse(out).body.files.map(({ path }) => path);
    expect(paths.toSorted()).toEqual(['a.ts', 'kept.gen.ts']);
  });

  // Loop 14 decision 665: so does what unused-function reads of the files outside the graph.
  it('cpg analyze', { timeout: TIMEOUT }, () => {
    const cli = join(REPO, 'apps', 'cli', 'dist', 'main.js');
    const args = [cli, 'analyze', '--format=json', analyzed];
    const out = execFileSync(process.execPath, args, { cwd: analyzed, env, encoding: 'utf8' });
    const { findings, skipped } = JSON.parse(out).body;
    const found = findings.filter(({ ruleId }) => ruleId === 'unused-function');
    expect(found.map(({ message }) => message)).toEqual([expect.stringContaining('imports lone,')]);
    expect(skipped['unused-function']).toEqual({ METHOD: { 'exported-test-only': 1 } });
  });

  it('cpg-mcp', { timeout: TIMEOUT }, async () => {
    const call = await mcp(root);
    await expect
      .poll(async () => (await call('graph_status', {})).result.counts?.node_labels?.FILE, {
        timeout: TIMEOUT / 2,
      })
      .toBe(3);
    expect(JSON.stringify(await call('find_symbol', { query: 'keptByGit' }))).toContain(
      'kept.gen.ts',
    );
  });

  it('cpg-mcp, its findings', { timeout: TIMEOUT }, async () => {
    const call = await mcp(analyzed);
    const findings = { rules: ['unused-function'] };
    const messages = async () => {
      const { result } = await call('graph_status', { findings });
      return result.findings?.rows?.map(({ message }) => message);
    };
    await expect
      .poll(messages, { timeout: TIMEOUT / 2 })
      .toEqual([expect.stringContaining('imports lone,')]);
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
    const consumers = { inspect: false, store: 'memory', vscode: true };
    const config = { root, trailingMs: 20, ceilingMs: 200 };
    const inspected = new Promise((resolve, reject) => {
      worker.on('error', reject);
      worker.on('message', (message) => {
        if (message.type === 'connected') {
          send({ type: 'watch', id: 2, session: 1, config, rescan: false });
        } else if (message.type === 'backend-subscribe') {
          send({ type: 'backend-subscribed', sub: message.sub, capabilities: watch });
        } else if (message.type === 'event' && message.event.kind === 'ready') {
          send({ type: 'inspect', id: 3, session: 1, config: { root } });
        } else if (message.type === 'inspected') resolve(message.payload);
      });
    });
    send({ type: 'create', config: { version: '0', consumers }, watch });
    const target = { host: '127.0.0.1', port: 6382, graph: 'cpg' };
    send({ type: 'connect', id: 1, target, readOnly: false });
    const paths = (await inspected).nodes
      .filter(({ type }) => type === 'FILE')
      .map(({ data }) => data.path);
    expect(paths.toSorted()).toEqual(['.gitignore', 'a.ts', 'kept.gen.ts']);
  });
});
