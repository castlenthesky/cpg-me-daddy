// BMO-155 (sprint 71b, controller decisions 177b and 179): the built engine worker's entry,
// apps/vscode/dist/engine-worker.js, run as a real Worker on a real workspace and the memory store.
// The test plays the extension host: it sends the protocol's messages and answers the watch backend
// proxy's `backend-*` messages itself, as the host's main thread will (71c). A watch that subscribes
// through `backend-subscribe` is the engine using the proxy, so @parcel/watcher never loads in the
// worker. Expected values: engine-protocol.ts, serveEngine's doc comment, C-CLI's WatchEvent and
// WatchFailure (port.ts).

import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'));
const ENTRY = join(REPO, 'apps', 'vscode', 'dist', 'engine-worker.js');
const CAPS = {
  id: 'host',
  directoryEvents: 'all',
  moveEvents: 'none',
  reportsErrors: true,
  reportsOverflow: false,
  honoursIgnore: 'advisory',
  pathCase: 'sensitive',
};
const CONFIG = {
  version: '0.0.0-test',
  consumers: { inspect: false, store: 'memory', vscode: true },
};
const TARGET = { host: '127.0.0.1', port: 6379, graph: 'cpg' };
const TIMEOUT = 30_000;

const workers = [];
const dirs = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A workspace of two python files. */
function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cpg-engine-worker-')));
  dirs.push(root);
  mkdirSync(join(root, 'pkg'));
  writeFileSync(join(root, 'a.py'), 'import pkg.b\n');
  writeFileSync(join(root, 'pkg', 'b.py'), 'VALUE = 1\n');
  return root;
}

const scope = (root) => ({ root, include: ['**/*.py'], exclude: ['.git'] });
const watchConfig = (root) => ({ ...scope(root), trailingMs: 20, ceilingMs: 200 });

/**
 * The worker, with the host's half of the backend proxy: every `backend-subscribe` is answered
 * `backend-subscribed` (CAPS) and every `backend-close` `backend-closed`, and each is kept in
 * `backend`. Every other message is read in order with `next`, or up to a match with `until`.
 */
function start(env) {
  const worker = env === undefined ? new Worker(ENTRY) : new Worker(ENTRY, { env });
  workers.push(worker);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a Worker's postMessage takes no targetOrigin (Window's does).
  const send = (message) => worker.postMessage(message);
  const backend = [];
  const queue = [];
  const waiting = [];
  worker.on('message', (message) => {
    if (message.type === 'backend-subscribe') {
      backend.push(message);
      send({ type: 'backend-subscribed', sub: message.sub, capabilities: CAPS });
      return;
    }
    if (message.type === 'backend-close') {
      backend.push(message);
      send({ type: 'backend-closed', sub: message.sub });
      return;
    }
    const take = waiting.shift();
    if (take === undefined) queue.push(message);
    else take(message);
  });
  // A worker that throws or exits fails the read in progress instead of leaving it to time out.
  const ended = new Promise((_, reject) => {
    worker.on('error', reject);
    worker.on('exit', (code) => reject(new Error(`the engine worker exited with code ${code}`)));
  });
  ended.catch(() => undefined);
  const next = () =>
    queue.length > 0
      ? Promise.resolve(queue.shift())
      : Promise.race([
          new Promise((resolve) => {
            waiting.push(resolve);
          }),
          ended,
        ]);
  /** Every message up to and including the first that `match` takes. */
  const until = async (match) => {
    const seen = [];
    for (;;) {
      const message = await next();
      seen.push(message);
      if (match(message)) return seen;
    }
  };
  return { backend, send, next, until };
}

const isEvent = (id, kind) => (message) =>
  message.type === 'event' && message.id === id && message.event.kind === kind;

/**
 * create, connect as call 1, watch as call 2 on `root`, up to its ready; `warnings` are ready's. `env`:
 * the worker's process.env (default: this process's); `config`: the watch's.
 */
async function watching(root, env, config = watchConfig(root)) {
  const w = start(env);
  w.send({ type: 'create', config: CONFIG, watch: CAPS });
  w.send({ type: 'connect', id: 1, target: TARGET, readOnly: false });
  expect(await w.next()).toStrictEqual({ type: 'connected', id: 1, target: TARGET });
  w.send({ type: 'watch', id: 2, session: 1, config, rescan: false });
  const toReady = await w.until(isEvent(2, 'ready'));
  expect(toReady.every((message) => message.type === 'event' && message.id === 2)).toBe(true);
  expect(toReady.at(-1)?.event).toMatchObject({ kind: 'ready', root, graphSeq: 0 });
  return { ...w, warnings: toReady.at(-1)?.event.report.warnings };
}

/** Whether some python3.11 ... python3.15 is on this process's PATH (locateCpython's step 2). */
function cpythonOnPath() {
  const pathDirs = (process.env.PATH ?? '').split(':').filter((d) => d !== '');
  return ['3.11', '3.12', '3.13', '3.14', '3.15'].some((r) =>
    pathDirs.some((d) => {
      try {
        return statSync(join(d, `python${r}`)).isFile();
      } catch {
        return false;
      }
    }),
  );
}
const NO_CPYTHON =
  'no CPython 3.11 to 3.15 on PATH (python3.11 ... python3.15): the hosts judge every Python file with one, so these tests need one; install one (ubuntu-latest has python3.12)';

describe('the engine worker entry (BMO-155, decision 179)', () => {
  // Controller C2 (PV1): the worker judges every Python file with a CPython it finds, so the cases
  // here that expect no warning need one on PATH; this case says why they fail without one.
  it('a CPython 3.11 to 3.15 is on PATH (controller C2: fail clearly, never skip silently)', () => {
    expect(cpythonOnPath() ? 'present' : NO_CPYTHON).toBe('present');
  });

  it(
    'watches through the host’s backend: it subscribes there, and the host’s events become a batch',
    async () => {
      const root = workspace();
      const w = await watching(root);
      expect(w.backend).toHaveLength(1);
      expect(w.backend[0]).toMatchObject({ type: 'backend-subscribe', sub: 1, root });

      writeFileSync(join(root, 'c.py'), 'from pkg.b import VALUE\n');
      w.send({
        type: 'backend-events',
        sub: 1,
        events: [
          { kind: 'created', path: join(root, 'c.py'), entry: 'file', observedAt: Date.now() },
        ],
      });
      const toBatch = await w.until(isEvent(2, 'batch'));
      expect(toBatch.at(-1)?.event).toMatchObject({
        kind: 'batch',
        cause: 'live',
        changes: [{ kind: 'created', path: 'c.py', entry: 'file' }],
      });

      w.send({ type: 'inspect', id: 3, session: 1, config: scope(root) });
      const toInspected = await w.until((message) => message.type === 'inspected');
      const inspected = toInspected.at(-1);
      expect(inspected?.id).toBe(3);
      const files = inspected.payload.nodes
        .filter((node) => node.type === 'FILE')
        .map((node) => node.data.path);
      expect(files).toEqual(expect.arrayContaining(['a.py', 'pkg/b.py', 'c.py']));
      // Sprint 77 (sprint 73's stop-list): the worker parses through the native addon, which napi loads
      // per thread, and a failed load there would leave only FILE nodes and a warning. The code tier
      // comes back: one MODULE per python file (04-schema.yaml's MODULE id), and the index said nothing.
      const modules = inspected.payload.nodes
        .filter((node) => node.type === 'MODULE')
        .map((node) => node.id);
      expect(new Set(modules)).toEqual(
        new Set(['file:a.py:MODULE:$root', 'file:pkg/b.py:MODULE:$root', 'file:c.py:MODULE:$root']),
      );
      expect(w.warnings).toEqual([]);

      w.send({ type: 'abort', id: 2 });
      const toDone = await w.until((message) => message.type === 'done' && message.id === 2);
      expect(toDone.at(-2)).toMatchObject({
        type: 'event',
        id: 2,
        event: { kind: 'closed', reason: 'signal' },
      });
      expect(w.backend.slice(1)).toStrictEqual([{ type: 'backend-close', sub: 1 }]);

      w.send({ type: 'close', id: 4, session: 1 });
      expect(await w.next()).toStrictEqual({ type: 'done', id: 4 });
    },
    TIMEOUT,
  );

  it(
    'a fatal error from the host’s backend ends the watch as a workspace error; the subscription is closed',
    async () => {
      const root = workspace();
      const w = await watching(root);
      w.send({
        type: 'backend-error',
        sub: 1,
        error: {
          code: 'root-missing',
          message: 'root-missing: the root is gone',
          fatal: true,
          rescanRequired: false,
          path: root,
        },
      });
      const toDone = await w.until((message) => message.type === 'done' && message.id === 2);
      const events = toDone
        .filter((message) => message.type === 'event')
        .map((message) => message.event);
      const [error, closed] = events.slice(-2);
      expect(error).toMatchObject({ kind: 'error', error: { kind: 'workspace', path: root } });
      expect(error?.error.message.startsWith('root-missing')).toBe(true);
      expect(closed).toMatchObject({ kind: 'closed', reason: 'error' });
      expect(w.backend.slice(1)).toStrictEqual([{ type: 'backend-close', sub: 1 }]);
    },
    TIMEOUT,
  );
  // BMO-191 (sprint PV1a; controller decision 348d Q1): the worker entry is a host that tells the
  // engine where CPython is (locateCpython over the worker's process.env). CPG_PYTHON_3_11 naming no
  // file leaves a file under a declared 3.11 floor unchecked on any machine: the ready report warns once
  // and the FILE carries the unchecked text (decision 348d Q3, Q4).
  it(
    'tells the engine where CPython is: CPG_PYTHON_3_11 naming no file leaves a.py unchecked',
    async () => {
      const root = workspace();
      writeFileSync(
        join(root, 'pyproject.toml'),
        '[project]\nname = "p"\nrequires-python = ">=3.11"\n',
      );
      const bogus = join(root, 'no-such-python');
      const env = { ...process.env, CPG_PYTHON_3_11: bogus };
      const include = ['**/*.py', '**/pyproject.toml'];
      const w = await watching(root, env, { ...watchConfig(root), include });
      const reason = `CPG_PYTHON_3_11 is ${bogus}, which is not a file`;
      expect(w.warnings).toEqual([
        `${reason}: 2 files unchecked; set CPG_PYTHON_3_11 or install it`,
      ]);
      w.send({ type: 'inspect', id: 3, session: 1, config: { ...scope(root), include } });
      const toInspected = await w.until((message) => message.type === 'inspected');
      const files = toInspected
        .at(-1)
        .payload.nodes.filter((node) => node.type === 'FILE' && node.data.path.endsWith('.py'))
        .map((node) => [node.data.path, node.data.syntax_error])
        .toSorted(([a], [b]) => (a < b ? -1 : 1));
      expect(files).toEqual([
        ['a.py', `1:0 unchecked 3.11: ${reason}`],
        ['pkg/b.py', `1:0 unchecked 3.11: ${reason}`],
      ]);
      w.send({ type: 'abort', id: 2 });
      await w.until((message) => message.type === 'done' && message.id === 2);
    },
    TIMEOUT,
  );
});
