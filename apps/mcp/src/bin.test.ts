// cpg-mcp, the built bin (U10.1.1 to part 1c, the U10 gate lines; C-MCP I-1 to I-4, I-8, I-11, I-16
// to I-24): spawned over real stdio. It needs apps/mcp/dist, which `tsc -b` builds before vitest in
// `bun run check`. The falkor cases never reach a FalkorDB: a local socket that accepts and never
// answers, or a closed port.

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { createEngine, resolveConfig, toCpgConfigInput } from '@cpg/engine';
import { CPG_SCHEMA, type GraphPayload } from '@cpg/model';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';
import { USAGE } from './args';

const APP = join(__dirname, '..');
const REPO = join(APP, '..', '..');
/** The gate's budget from stdin EOF to exit 0. */
const EOF_EXIT_MS = 500;
/** A spawned case's own budget (a cold engine index included). */
const SPAWNED_MS = 60_000;

const dirs: string[] = [];
const procs: ReturnType<typeof spawn>[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];
const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  for (const p of procs.splice(0))
    if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
  for (const s of sockets.splice(0)) s.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

async function manifest(): Promise<{ bin: string; version: string }> {
  const pkg: unknown = JSON.parse(await readFile(join(APP, 'package.json'), 'utf8'));
  const bin = isRecord(pkg) && isRecord(pkg['bin']) ? pkg['bin']['cpg-mcp'] : undefined;
  const version = isRecord(pkg) ? pkg['version'] : undefined;
  if (typeof bin !== 'string' || typeof version !== 'string') throw new Error('no cpg-mcp bin');
  return { bin: join(APP, bin), version };
}

/** The caller's environment less anything CPG_ (a stray one proves nothing), and no ty: not the machine's either. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = { CPG_TY: '/nowhere/ty' };
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith('CPG_')) env[k] = v;
  return env;
}

/** The real ty: CI has it (loop 15 decision 677, D7) and fails here without it; a laptop may skip. */
const TY = process.env['CPG_TY'] ?? '';
const NO_TY = TY === '' && process.env['CI'] === undefined;

/** A temp workspace under its own `.git`: a fixture's `ws/` copied in, else `files`. */
async function workspace(
  files: Readonly<Record<string, string>>,
  fixture?: string,
): Promise<string> {
  const top = await mkdtemp(join(tmpdir(), 'cpg-mcp-bin-'));
  dirs.push(top);
  await mkdir(join(top, '.git'));
  const ws = join(top, 'ws');
  if (fixture === undefined) await mkdir(ws);
  else await cp(join(REPO, 'fixtures', 'resolver', fixture, 'ws'), ws, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(ws, path)), { recursive: true });
    await writeFile(join(ws, path), text);
  }
  return ws;
}

/** A local port that accepts connections and never answers: a store whose connect hangs. */
async function silentPort(): Promise<number> {
  const server = createServer((s) => sockets.push(s));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!isRecord(addr) || typeof addr['port'] !== 'number') throw new Error('no port');
  return addr['port'];
}

/** A local port nothing listens on: a store whose connect is refused. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  await new Promise((r) => server.close(r));
  if (!isRecord(addr) || typeof addr['port'] !== 'number') throw new Error('no port');
  return addr['port'];
}

const falkorAt = (port: number): string =>
  `version: 1\nconsumers:\n  store: falkor\nstore:\n  falkor:\n    host: 127.0.0.1\n    port: ${port}\n    graph: g\n`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls `check`; gives up at once when `alive` says the child has ended. */
async function until(
  check: () => boolean,
  what: string,
  alive: () => boolean,
  ms = 20_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    if (!alive()) throw new Error(`the server ended before ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- polling a real child process
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * The bin on raw stdio: newline-delimited JSON-RPC in, every stdout line kept. `env` is added to
 * the clean environment; `node` are node's own flags, before the bin.
 */
async function raw(
  args: readonly string[],
  opts: { readonly env?: Readonly<Record<string, string>>; readonly node?: readonly string[] } = {},
) {
  const proc = spawn(process.execPath, [...(opts.node ?? []), (await manifest()).bin, ...args], {
    env: { ...cleanEnv(), ...opts.env },
    stdio: 'pipe',
  });
  procs.push(proc);
  let out = '';
  let err = '';
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (c: string) => (out += c));
  proc.stderr.on('data', (c: string) => (err += c));
  const exited = new Promise<{ code: number | null; at: number }>((resolve) =>
    proc.on('exit', (code) => resolve({ code, at: performance.now() })),
  );
  const lines = (): string[] => out.split('\n').slice(0, -1);
  const alive = (): boolean => proc.exitCode === null && proc.signalCode === null;
  const messages = (): unknown[] => lines().map((l) => JSON.parse(l) as unknown);
  const send = (msg: object): void => {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  };
  const response = async (id: number): Promise<Record<string, unknown>> => {
    const find = () => messages().find((m) => isRecord(m) && m['id'] === id);
    await until(() => find() !== undefined, `response ${id}`, alive).catch((e: unknown) => {
      throw new Error(`${String(e)}; stderr: ${err}`);
    });
    const m = find();
    if (!isRecord(m)) throw new Error('unreachable');
    return m;
  };
  /** Ends stdin and resolves the exit code and the ms from EOF to exit. */
  const eof = async (): Promise<{ code: number | null; ms: number }> => {
    const t0 = performance.now();
    proc.stdin.end();
    const { code, at } = await exited;
    return { code, ms: at - t0 };
  };
  return { proc, out: () => out, err: () => err, lines, send, response, eof, exited };
}

/** The 2025 handshake on raw stdio. */
async function initialize(srv: Awaited<ReturnType<typeof raw>>): Promise<void> {
  srv.send({
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 't', version: '0' },
    },
  });
  await srv.response(0);
  srv.send({ method: 'notifications/initialized' });
}

/** The envelope in a tools/call response's one text content. */
function envelopeIn(response: Record<string, unknown>): Record<string, unknown> {
  const result = response['result'];
  const content = isRecord(result) ? result['content'] : undefined;
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  const text = isRecord(first) ? first['text'] : undefined;
  const env: unknown = JSON.parse(String(text));
  if (!isRecord(env)) throw new Error(`no envelope in ${JSON.stringify(response)}`);
  return env;
}

/** The SDK's own client over the bin, in one era; `extraEnv` on top of cleanEnv(). */
async function sdk(
  args: readonly string[],
  mode: 'legacy' | { pin: string },
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [(await manifest()).bin, ...args],
    env: { ...cleanEnv(), ...extraEnv },
    stderr: 'pipe',
  });
  // Drained, so a chatty child never blocks on a full stderr pipe.
  transport.stderr?.on('data', () => {});
  const client = new Client({ name: 'bin-test', version: '0' }, { versionNegotiation: { mode } });
  clients.push(client);
  await client.connect(transport);
  return client;
}

async function status(client: Client): Promise<Record<string, unknown>> {
  const r = await client.callTool({ name: 'graph_status', arguments: {} });
  const first = r.content[0];
  const env: unknown = JSON.parse(first?.type === 'text' ? first.text : '');
  if (!isRecord(env)) throw new Error('no envelope');
  return env;
}

async function readyStatus(client: Client): Promise<Record<string, unknown>> {
  for (let i = 0; i < 400; i++) {
    // oxlint-disable-next-line no-await-in-loop -- polling until the index is done
    const env = await status(client);
    if (env['status'] === 'ready') return env;
    if (env['status'] === 'error') throw new Error(`error: ${JSON.stringify(env)}`);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await sleep(50);
  }
  throw new Error('never ready');
}

describe('cpg-mcp: arguments', () => {
  it(
    '--version prints the manifest version on stdout, exit 0',
    async () => {
      const srv = await raw(['--version']);
      expect((await srv.exited).code).toBe(0);
      expect(srv.out()).toBe(`${(await manifest()).version}\n`);
    },
    SPAWNED_MS,
  );

  it(
    '--help prints the usage on stdout, exit 0',
    async () => {
      const srv = await raw(['--help']);
      expect((await srv.exited).code).toBe(0);
      expect(srv.out()).toBe(`${USAGE}\n`);
      expect(srv.err()).toBe('');
    },
    SPAWNED_MS,
  );

  it(
    'refuses a missing --workspace on stderr with the usage, exit 2, nothing on stdout',
    async () => {
      const srv = await raw([]);
      expect((await srv.exited).code).toBe(2);
      expect(srv.err()).toBe(`cpg-mcp: --workspace is required\n${USAGE}\n`);
      expect(srv.out()).toBe('');
    },
    SPAWNED_MS,
  );

  it(
    'takes nothing from CPG_* variables: still no workspace, exit 2 (I-9)',
    async () => {
      const ws = await workspace({});
      const srv = await raw([], {
        env: { CPG_WORKSPACE: ws, CPG_HOST: '127.0.0.1', CPG_PORT: '1', CPG_GRAPH: 'g' },
      });
      expect((await srv.exited).code).toBe(2);
      expect(srv.err()).toBe(`cpg-mcp: --workspace is required\n${USAGE}\n`);
      expect(srv.out()).toBe('');
    },
    SPAWNED_MS,
  );

  it(
    'refuses a workspace that is not a directory, exit 2',
    async () => {
      const ws = await workspace({ 'f.py': 'x = 1\n' });
      const file = join(ws, 'f.py');
      const srv = await raw(['--workspace', file]);
      expect((await srv.exited).code).toBe(2);
      expect(srv.err()).toBe(`cpg-mcp: workspace root is not a directory: ${file}\n`);
      expect(srv.out()).toBe('');
    },
    SPAWNED_MS,
  );
});

describe('cpg-mcp: the stdio gate lines', () => {
  it(
    'writes only JSON-RPC on stdout, its logs (a config warning) on stderr, and exits 0 at EOF',
    async () => {
      const ws = await workspace({
        'cpg.config.yaml': 'version: 1\nlanguages:\n  python: true\n',
        'a.py': 'def f():\n    print("hi")\n',
      });
      const srv = await raw(['--workspace', ws]);
      await initialize(srv);
      srv.send({ id: 1, method: 'tools/list' });
      srv.send({ id: 2, method: 'tools/call', params: { name: 'graph_status', arguments: {} } });
      await srv.response(1);
      await srv.response(2);
      await until(
        () => /\bready\b/.test(srv.err()),
        'the ready log line',
        () => srv.proc.exitCode === null,
      );
      expect(srv.err()).toContain("'languages'");
      for (const line of srv.lines()) {
        const m: unknown = JSON.parse(line);
        expect(isRecord(m) && m['jsonrpc'] === '2.0').toBe(true);
      }
      const { code, ms } = await srv.eof();
      expect(code).toBe(0);
      expect(ms).toBeLessThan(EOF_EXIT_MS);
    },
    SPAWNED_MS,
  );

  it(
    'sends console.log, info, debug and warn to stderr, never stdout (I-2)',
    async () => {
      const ws = await workspace({ 'a.py': 'x = 1\n' });
      // Loaded before the bin by --require; its timer fires after main.ts has run.
      const preload = join(ws, '..', 'console-preload.cjs');
      await writeFile(
        preload,
        "setTimeout(() => { console.log('LOG-MARK'); console.info('INFO-MARK'); console.debug('DEBUG-MARK'); console.warn('WARN-MARK'); }, 50);\n",
      );
      const srv = await raw(['--workspace', ws], { node: ['--require', preload] });
      await initialize(srv);
      await until(
        () => ['LOG', 'INFO', 'DEBUG', 'WARN'].every((m) => srv.err().includes(`${m}-MARK`)),
        'the four console lines on stderr',
        () => srv.proc.exitCode === null,
      );
      srv.send({ id: 1, method: 'tools/list' });
      await srv.response(1);
      expect(srv.out()).not.toContain('-MARK');
      for (const line of srv.lines()) {
        const m: unknown = JSON.parse(line);
        expect(isRecord(m) && m['jsonrpc'] === '2.0').toBe(true);
      }
    },
    SPAWNED_MS,
  );

  it(
    'answers tools/list while the store connect hangs, then exits 0 within the budget at EOF',
    async () => {
      const ws = await workspace({ 'cpg.config.yaml': falkorAt(await silentPort()) });
      const srv = await raw(['--workspace', ws]);
      const t0 = performance.now();
      await initialize(srv);
      srv.send({ id: 1, method: 'tools/list' });
      const list = await srv.response(1);
      expect(performance.now() - t0).toBeLessThan(10_000);
      const result = list['result'];
      const tools = isRecord(result) ? result['tools'] : undefined;
      // Sprint 90h: imports and importers make ten; sprint 90j: query_cypher, eleven; sprint 90k:
      // path_between, twelve (AM-3's MAX_TOOLS).
      expect(Array.isArray(tools) && tools.length).toBe(12);
      // The schema resource needs no store either (part 1c).
      srv.send({ id: 3, method: 'resources/read', params: { uri: 'cpg://schema' } });
      const read = (await srv.response(3))['result'];
      const contents = isRecord(read) ? read['contents'] : undefined;
      const first: unknown = Array.isArray(contents) ? contents[0] : undefined;
      const text = isRecord(first) ? first['text'] : undefined;
      expect(typeof text === 'string' ? JSON.parse(text) : null).toMatchObject({
        version: CPG_SCHEMA.version,
      });
      srv.send({ id: 2, method: 'tools/call', params: { name: 'graph_status', arguments: {} } });
      expect(envelopeIn(await srv.response(2))).toMatchObject({
        status: 'starting',
        partial: true,
      });
      const { code, ms } = await srv.eof();
      expect(code).toBe(0);
      expect(ms).toBeLessThan(EOF_EXIT_MS);
    },
    SPAWNED_MS,
  );

  it(
    'keeps serving after the store refuses the connect: graph_status says error, the process lives',
    async () => {
      const ws = await workspace({ 'cpg.config.yaml': falkorAt(await closedPort()) });
      const srv = await raw(['--workspace', ws]);
      await initialize(srv);
      let env: Record<string, unknown> = {};
      for (let id = 10; id < 400 && env['status'] !== 'error'; id++) {
        srv.send({ id, method: 'tools/call', params: { name: 'graph_status', arguments: {} } });
        // oxlint-disable-next-line no-await-in-loop -- polling until the connect fails
        env = envelopeIn(await srv.response(id));
        // oxlint-disable-next-line no-await-in-loop -- as above
        if (env['status'] !== 'error') await sleep(50);
      }
      expect(env).toMatchObject({ status: 'error', partial: true });
      expect(env['result']).toMatchObject({ store: 'falkor', counts: null });
      const result = env['result'];
      expect(isRecord(result) && typeof result['error']).toBe('string');
      srv.send({ id: 500, method: 'tools/list' });
      await srv.response(500);
      expect(srv.proc.exitCode).toBeNull();
      const { code, ms } = await srv.eof();
      expect(code).toBe(0);
      expect(ms).toBeLessThan(EOF_EXIT_MS);
    },
    SPAWNED_MS,
  );
});

// Loop 15 decision 753 (the controller's C1): a server that died on an old configuration file would show the client
// an empty error. It answers initialize, and each tool says what to write instead.
describe('cpg-mcp: a configuration file that names basedpyright', () => {
  it(
    'answers initialize and lists its tools; graph_status, wait_for_ready and a query say the text, and so does stderr',
    async () => {
      const ws = await workspace({
        'cpg.config.yaml': 'version: 1\nresolve: { python: { basedpyright: fill } }\n',
        'a.py': 'def f():\n    pass\n',
      });
      const srv = await raw(['--workspace', ws]);
      await initialize(srv);
      srv.send({ id: 2, method: 'tools/list' });
      expect((await srv.response(2))['error']).toBeUndefined();
      // The wait ends on the error, long before its own limit: every later call is asked after it.
      const calls = [
        ['wait_for_ready', { timeout_ms: 30_000 }],
        ['graph_status', {}],
        ['find_symbol', { query: 'f' }],
      ] as const;
      for (const [at, [name, args]] of calls.entries()) {
        srv.send({ id: 10 + at, method: 'tools/call', params: { name, arguments: args } });
        // oxlint-disable-next-line no-await-in-loop -- one call after the other
        const said = envelopeIn(await srv.response(10 + at));
        expect([name, said['status']]).toEqual([name, 'error']);
        for (const part of [
          `${join(ws, 'cpg.config.yaml')}: resolve.python.basedpyright: `,
          'ty replaced basedpyright',
          'resolve.python.checker: fill',
          'resolve.python.checker: off',
        ])
          expect(`${name}: ${JSON.stringify(said)}`).toContain(part);
      }
      expect(srv.err()).toContain('cpg-mcp: error: ');
      expect(srv.err()).toContain('ty replaced basedpyright');
      expect((await srv.eof()).code).toBe(0);
    },
    SPAWNED_MS,
  );
});

describe('cpg-mcp: both protocol eras (AM-6)', () => {
  it.each([
    ['legacy (2025, initialize)', 'legacy' as const, 'legacy'],
    ['modern (2026-07-28, pinned)', { pin: '2026-07-28' }, 'modern'],
  ])(
    'serves a %s client',
    async (_name, mode, era) => {
      const ws = await workspace({ 'a.py': 'def f():\n    pass\n' });
      const client = await sdk(['--workspace', ws], mode);
      expect(client.getProtocolEra()).toBe(era);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        'graph_status',
        'find_symbol',
        'symbol_details',
        'file_outline',
        'list_files',
        'imports',
        'importers',
        'callers_of',
        'callees_of',
        'wait_for_ready',
        'query_cypher',
        'path_between',
      ]);
      const { resources } = await client.listResources();
      expect(resources.map((r) => [r.uri, r.mimeType])).toEqual([
        ['cpg://schema', 'application/json'],
      ]);
      const [content] = (await client.readResource({ uri: 'cpg://schema' })).contents;
      expect(
        content !== undefined && 'text' in content ? JSON.parse(content.text) : null,
      ).toMatchObject({ version: CPG_SCHEMA.version });
      expect((await readyStatus(client))['status']).toBe('ready');
    },
    SPAWNED_MS,
  );
});

/**
 * The engine's own graph of a workspace (memory store, the config defaults): the oracle. `ty`: the program that
 * fills it, as CPG_TY names it to the server; without one python-path answers alone in both.
 */
async function enginePayload(root: string, ty?: string): Promise<GraphPayload> {
  const config = toCpgConfigInput(
    resolveConfig([{ layer: 'flag', source: '--workspace', values: { root } }]),
  );
  const engine = createEngine(
    { version: '0', consumers: { inspect: false, vscode: false, store: 'memory' } },
    ty === undefined ? {} : { locateTy: async () => ({ kind: 'found', command: ty }) },
  );
  const target = { host: config.store.host, port: config.store.port, graph: config.store.graph };
  const session = await engine.connect(target, { readOnly: false });
  try {
    await engine.index(
      { config, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    return await engine.inspect(session, config);
  } finally {
    await session.close();
  }
}

function tally(keys: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  return out;
}

// BMO-191 (sprint PV1a; controller decision 348d Q1, Q3): cpg-mcp is a host that tells the engine
// where CPython is (locateCpython over its own environment). CPG_PYTHON_3_11 naming no file leaves a
// file under a declared 3.11 floor unchecked on any machine: graph_status lists it in damaged_files
// with its text (C-MCP: no MCP code change; decision 348d Q3's texts).
/** Whether some python3.11 ... python3.15 is on this process's PATH (locateCpython's step 2). */
function cpythonOnPath(): boolean {
  const pathDirs = (process.env['PATH'] ?? '').split(':').filter((d) => d !== '');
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

describe('cpg-mcp: Python validity (BMO-191)', () => {
  // Controller C2 (PV1): cpg-mcp judges every Python file with a CPython it finds, so the graph
  // comparisons in this file need one on PATH; this case says why they fail without one.
  it('a CPython 3.11 to 3.15 is on PATH (controller C2: fail clearly, never skip silently)', () => {
    expect(cpythonOnPath() ? 'present' : NO_CPYTHON).toBe('present');
  });

  it(
    'a Python FILE CPython could not judge is in damaged_files with its unchecked text',
    async () => {
      const ws = await workspace({
        'pyproject.toml': '[project]\nname = "p"\nrequires-python = ">=3.11"\n',
        'a.py': 'x = 1\n',
      });
      const bogus = join(ws, 'no-such-python');
      const client = await sdk(['--workspace', ws], 'legacy', { CPG_PYTHON_3_11: bogus });
      const env = await readyStatus(client);
      const result = env['result'];
      expect(isRecord(result) ? result['damaged_files'] : undefined).toStrictEqual({
        total: 1,
        truncated: false,
        files: [
          {
            path: 'a.py',
            syntax_error: `1:0 unchecked 3.11: CPG_PYTHON_3_11 is ${bogus}, which is not a file`,
          },
        ],
      });
    },
    SPAWNED_MS,
  );
});

describe('cpg-mcp: graph_status against the engine (layered fixtures)', () => {
  it.each(['python-layered', 'ts-layered'])(
    'counts %s as the engine inspects it',
    async (fixture) => {
      const ws = await workspace({}, fixture);
      const expected = await enginePayload(ws);
      expect(expected.nodes.length).toBeGreaterThan(0);
      const spawned = Date.now();
      const client = await sdk(['--workspace', ws], 'legacy');
      const env = await readyStatus(client);
      expect(env['partial']).toBe(false);
      const result = env['result'];
      // updated_at is the wall clock when the graph became ready (sabotage main #15).
      const updated = Date.parse(String(isRecord(result) ? result['updated_at'] : ''));
      expect(updated).toBeGreaterThanOrEqual(spawned);
      expect(updated).toBeLessThanOrEqual(Date.now());
      const linked = new Set(expected.edges.flatMap((e) => (e.type === 'CALLS' ? [e.source] : [])));
      const unlinked = expected.nodes.filter((n) => n.type === 'CALL' && !linked.has(n.id));
      const outside = unlinked.filter((n) => n.data?.['resolution_status'] === 'external').length;
      expect(isRecord(result) ? result['counts'] : undefined).toStrictEqual({
        nodes: expected.nodes.length,
        edges: expected.edges.length,
        node_labels: tally(expected.nodes.map((n) => n.type)),
        edge_types: tally(expected.edges.map((e) => e.type ?? '(none)')),
        node_status: tally(
          expected.nodes.flatMap((n) =>
            typeof n.data?.['status'] === 'string' ? [n.data['status']] : [],
          ),
        ),
        // Part 1b.2 (I-21): code FILEs the code tier never wrote. With the parser addon built, none.
        unparsed_files: expected.nodes.filter(
          (n) =>
            n.type === 'FILE' &&
            typeof n.data?.['language'] === 'string' &&
            typeof n.data['status'] !== 'string',
        ).length,
        // Sprint 90e (I-25): a string status other than ready, or none with a string language.
        not_ready_files: expected.nodes.filter((n) => {
          const fileStatus = n.data?.['status'];
          return (
            n.type === 'FILE' &&
            (typeof fileStatus === 'string'
              ? fileStatus !== 'ready'
              : typeof n.data?.['language'] === 'string')
          );
        }).length,
        // Issue 127 (I-37): the CALLs no CALLS edge leaves, the external ones apart.
        unlinked_calls: {
          total: unlinked.length - outside,
          by_reason: tally(
            unlinked.flatMap(({ data }) =>
              data?.['resolution_status'] === 'external'
                ? []
                : [String(data?.['resolution_reason'] ?? data?.['resolution_status'])],
            ),
          ),
          external: outside,
          of_calls: expected.nodes.filter((n) => n.type === 'CALL').length,
        },
      });
      // The fixture has such calls, so the counts do not agree by being zero.
      expect(unlinked.length).toBeGreaterThan(0);
      // Sprint 90e: the fixtures are valid source and the addon is built, so no FILE is an error FILE.
      expect(
        expected.nodes.filter((n) => n.type === 'FILE' && n.data?.['status'] === 'error'),
      ).toStrictEqual([]);
      expect(isRecord(result) ? result['error_files'] : undefined).toStrictEqual({
        total: 0,
        truncated: false,
        files: [],
      });
      // Sprint 90h: a fresh index leaves no FILE stale, so stale_files is empty, not null or absent.
      expect(
        expected.nodes.filter((n) => n.type === 'FILE' && n.data?.['status'] === 'stale'),
      ).toStrictEqual([]);
      expect(isRecord(result) ? result['stale_files'] : undefined).toStrictEqual({
        total: 0,
        truncated: false,
        files: [],
      });
    },
    SPAWNED_MS,
  );
});

/** find_symbol's envelope over the bin. */
async function findOver(
  client: Client,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const r = await client.callTool({ name: 'find_symbol', arguments: args });
  const first = r.content[0];
  const env: unknown = JSON.parse(first?.type === 'text' ? first.text : '');
  if (!isRecord(env)) throw new Error('no envelope');
  return env;
}

function rowsIn(env: Record<string, unknown>): Record<string, unknown>[] {
  const result = env['result'];
  const rows = isRecord(result) ? result['rows'] : undefined;
  if (!Array.isArray(rows)) throw new Error(`no rows in ${JSON.stringify(env)}`);
  return rows.filter(isRecord);
}

const DECLARATION_TYPES = new Set(['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER']);

/** The oracle (C-MCP I-16), from the engine's payload alone: each declaration's name, file and fqn. */
function declarationsIn(payload: GraphPayload) {
  const byId = new Map(payload.nodes.map((n) => [n.id, n]));
  const fqnOf = new Map<string, string>();
  for (const e of payload.edges) {
    const fqn = byId.get(e.target)?.data?.['fqn'];
    if (e.type === 'DEFINES' && typeof fqn === 'string' && !fqnOf.has(e.source)) {
      fqnOf.set(e.source, fqn);
    }
  }
  return payload.nodes.flatMap((n) => {
    const name = n.data?.['name'];
    const file = n.data?.['file'];
    if (!DECLARATION_TYPES.has(n.type) || typeof name !== 'string' || typeof file !== 'string') {
      return [];
    }
    return [{ id: n.id, name, file, fqn: fqnOf.get(n.id) ?? null }];
  });
}

describe('cpg-mcp: find_symbol against the engine (layered fixtures, I-14, I-16)', () => {
  it.each([
    ['python-layered', 'get_item'],
    ['python-layered', '__init__'],
    ['python-layered', 'Item'],
    ['ts-layered', 'constructor'],
    ['ts-layered', 'Mode'],
    ['ts-layered', 'item'],
  ])(
    '%s: %s finds exactly the declarations the engine holds, with their file and fqn',
    async (fixture, query) => {
      const ws = await workspace({}, fixture);
      const decls = declarationsIn(await enginePayload(ws));
      const q = query.toLowerCase();
      const expected = decls.filter((d) => d.name.toLowerCase().includes(q) || d.fqn === query);
      expect(expected.length).toBeGreaterThan(0);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await findOver(client, { query, limit: 100 });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      const rows = rowsIn(env);
      expect(rows.map((r) => String(r['id'])).toSorted()).toStrictEqual(
        expected.map((d) => d.id).toSorted(),
      );
      const byId = new Map(expected.map((d) => [d.id, d]));
      for (const row of rows) {
        const d = byId.get(String(row['id']));
        expect({ name: row['name'], file: row['file'], fqn: row['fqn'] }).toStrictEqual({
          name: d?.name,
          file: d?.file,
          fqn: d?.fqn,
        });
        expect(row['stale']).toBe(false);
      }
      expect(
        rows
          .filter((r) => r['match'] === 'exact')
          .map((r) => String(r['id']))
          .toSorted(),
      ).toStrictEqual(
        expected
          .filter((d) => d.name === query || d.fqn === query)
          .map((d) => d.id)
          .toSorted(),
      );
    },
    SPAWNED_MS,
  );

  it(
    'walks the same answer page by page with the cursor, over stdio in the modern era',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const client = await sdk(['--workspace', ws], { pin: '2026-07-28' });
      await readyStatus(client);
      const first = await findOver(client, { query: '_', limit: 100 });
      // Sprint 90e (I-27): every code FILE of the fixture is ready, so the answer is whole.
      expect(first['partial']).toBe(false);
      expect('not_ready' in first).toBe(false);
      const whole = rowsIn(first).map((r) => r['id']);
      expect(whole.length).toBeGreaterThan(6);
      const walked: unknown[] = [];
      let cursor: unknown;
      for (let i = 0; i < 100; i++) {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the previous cursor
        const env = await findOver(client, { query: '_', limit: 3, ...(cursor ? { cursor } : {}) });
        walked.push(...rowsIn(env).map((r) => r['id']));
        cursor = env['cursor'];
        if (cursor === null) break;
      }
      expect(walked).toStrictEqual(whole);
    },
    SPAWNED_MS,
  );

  it(
    'answers a name only an external symbol carries with no row (absent, never guessed)',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const payload = await enginePayload(ws);
      // The graph holds isinstance only as an undeclared SYMBOL that calls resolve to.
      expect(
        payload.nodes.some(
          (n) => n.type === 'SYMBOL' && String(n.data?.['fqn']).includes('isinstance'),
        ),
      ).toBe(true);
      expect(declarationsIn(payload).some((d) => d.name.includes('isinstance'))).toBe(false);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await findOver(client, { query: 'isinstance' });
      expect(env).toMatchObject({
        status: 'ready',
        partial: false,
        truncated: false,
        cursor: null,
        result: { query: 'isinstance', total: 0, offset: 0, rows: [] },
      });
    },
    SPAWNED_MS,
  );
});

/** One tool's envelope over the bin. */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const r = await client.callTool({ name, arguments: args });
  const first = r.content[0];
  const env: unknown = JSON.parse(first?.type === 'text' ? first.text : '');
  if (!isRecord(env)) throw new Error('no envelope');
  return env;
}

function resultIn(env: Record<string, unknown>): Record<string, unknown> {
  const result = env['result'];
  if (!isRecord(result)) throw new Error(`no result in ${JSON.stringify(env)}`);
  return result;
}

/** The oracle for a row's parent: the source of the first DECLARES edge from a declaration. */
function parentsIn(payload: GraphPayload): Map<string, string> {
  const declared = new Set(declarationsIn(payload).map((d) => d.id));
  const parents = new Map<string, string>();
  for (const e of payload.edges) {
    if (e.type !== 'DECLARES' || parents.has(e.target) || e.source === e.target) continue;
    if (declared.has(e.source) && declared.has(e.target)) parents.set(e.target, e.source);
  }
  return parents;
}

describe('cpg-mcp: file_outline against the engine (I-18, I-19)', () => {
  it(
    'outlines ts-layered src/database/db.ts in its nesting order, as the engine holds it',
    async () => {
      const ws = await workspace({}, 'ts-layered');
      const payload = await enginePayload(ws);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'file_outline', { path: 'src/database/db.ts' });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      const result = resultIn(env);
      const fileData = payload.nodes.find(
        (n) => n.type === 'FILE' && n.data?.['path'] === 'src/database/db.ts',
      )?.data;
      expect(result['freshness']).toBe('fresh');
      expect(result['file']).toStrictEqual({
        language: fileData?.['language'],
        status: fileData?.['status'],
        syntax_error: null,
        unextracted: null,
        version: fileData?.['version'],
        loc: fileData?.['loc'],
        // Sprint 90e: a ready FILE holds no error_reason (C-STORE INV-26).
        error_reason: null,
        // Sprint 90h: nor a stale_reason (04-schema: with status stale only).
        stale_reason: null,
      });
      const rows = rowsIn(env);
      // The nesting, read off the fixture source: the module, then each declaration before its members.
      expect(rows.map((r) => [r['name'], r['depth']])).toStrictEqual([
        ['src/database/db', 0],
        ['Row', 1],
        ['id', 2],
        ['name', 2],
        ['Database', 1],
        ['rows', 2],
        ['connect', 2],
        ['insert', 2],
        ['all', 2],
        ['Status', 1],
        ['Active', 2],
        ['Archived', 2],
        ['DEFAULT_PATH', 1],
        ['MAX_ROWS', 1],
        ['Mode', 1],
        ['Mode', 1],
      ]);
      expect(rows.map((r) => r['kind']).slice(-2)).toStrictEqual(['member', 'type_alias']);
      // Ids, parents and fqns as the engine's own payload holds them.
      const parents = parentsIn(payload);
      const decls = new Map(declarationsIn(payload).map((d) => [d.id, d]));
      expect(rows.map((r) => String(r['id'])).toSorted()).toStrictEqual(
        [...decls.values()]
          .filter((d) => d.file === 'src/database/db.ts')
          .map((d) => d.id)
          .toSorted(),
      );
      for (const r of rows) {
        const id = String(r['id']);
        expect(r['parent']).toBe(parents.get(id) ?? null);
        expect(r['fqn']).toBe(decls.get(id)?.fqn ?? null);
        expect(r['stale']).toBe(false);
      }
    },
    SPAWNED_MS,
  );

  it(
    'puts python-layered greeting.py module before the def that starts where it does',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'file_outline', {
        path: join(ws, 'src/services/greeting.py'),
      });
      const rows = rowsIn(env);
      expect(rows.map((r) => [r['name'], r['kind'], r['range'], r['depth']])).toStrictEqual([
        ['src.services.greeting', 'module', '1:0-3:0', 0],
        ['greet_user', 'function', '1:0-2:32', 1],
      ]);
      expect(rows[1]?.['parent']).toBe(rows[0]?.['id']);
      expect(resultIn(env)).toMatchObject({ path: 'src/services/greeting.py', freshness: 'fresh' });
    },
    SPAWNED_MS,
  );

  it(
    'gives a file no grammar claims its facts, fresh against its bytes, and no row',
    async () => {
      const ws = await workspace({}, 'ts-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'file_outline', { path: 'package.json' });
      expect(env['error']).toBeUndefined();
      expect(resultIn(env)).toStrictEqual({
        path: 'package.json',
        freshness: 'fresh',
        file: {
          language: null,
          // Schema version 15 (ND-17): the manifest pass writes package.json, its code-owned half
          // with it.
          status: 'ready',
          syntax_error: null,
          unextracted: null,
          version: 1,
          loc: null,
          error_reason: null,
          stale_reason: null,
        },
        total: 0,
        offset: 0,
        rows: [],
      });
    },
    SPAWNED_MS,
  );
});

describe('cpg-mcp: wait_for_ready against the watch (I-19, I-20)', () => {
  it(
    'waits for a save, a new file and a delete to reach the graph, which then answers from them',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      const indexed = await call(client, 'wait_for_ready', { timeout_ms: 30_000 });
      expect(indexed).toMatchObject({ status: 'ready', result: { ready: true, files: [] } });

      const greeting = 'src/services/greeting.py';
      const before = await readFile(join(ws, greeting), 'utf8');
      await writeFile(
        join(ws, greeting),
        `${before}\n\ndef farewell_user(user_name: str):\n    return user_name\n`,
      );
      await writeFile(join(ws, 'src/services/extra.py'), 'def extra_fn():\n    return 1\n');
      await rm(join(ws, 'src/api/routes.py'));

      const env = await call(client, 'wait_for_ready', {
        paths: [greeting, 'src/services/extra.py', 'src/api/routes.py'],
        timeout_ms: 30_000,
      });
      expect(env).toMatchObject({
        status: 'ready',
        result: {
          ready: true,
          files: [
            { path: greeting, freshness: 'fresh' },
            { path: 'src/services/extra.py', freshness: 'fresh' },
            { path: 'src/api/routes.py', freshness: 'absent' },
          ],
        },
      });

      const outline = await call(client, 'file_outline', { path: greeting });
      expect(rowsIn(outline).map((r) => r['name'])).toStrictEqual([
        'src.services.greeting',
        'greet_user',
        'farewell_user',
      ]);
      expect(resultIn(outline)['freshness']).toBe('fresh');
      expect(resultIn(await call(client, 'find_symbol', { query: 'extra_fn' }))['total']).toBe(1);
      expect(
        resultIn(await call(client, 'file_outline', { path: 'src/api/routes.py' })),
      ).toMatchObject({ freshness: 'absent', file: null, total: 0 });
    },
    SPAWNED_MS,
  );

  it(
    'answers at once for a file the graph already holds, and refuses a path outside the workspace',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'wait_for_ready', {
        paths: ['src/main.py'],
        timeout_ms: 0,
      });
      expect(resultIn(env)).toMatchObject({
        ready: true,
        files: [{ path: 'src/main.py', freshness: 'fresh' }],
      });
      const outside = await call(client, 'wait_for_ready', { paths: ['../escape.py'] });
      expect(outside).toMatchObject({ error: { code: 'invalid-path' }, result: null });
    },
    SPAWNED_MS,
  );
});

describe('cpg-mcp: the calls with no link, across a save (issue 127, I-37)', () => {
  it(
    'graph_status counts them by hand-read reasons on the memory store, and counts again after the edit',
    async () => {
      const ws = await workspace({
        'box.js': [
          'export class Box { open() {} }',
          'export function direct() { const b = new Box(); b.open(); }',
          'export function loose(x) { x.open(); x.shut(); }',
          'export function gone() { missing(); }',
          '',
        ].join('\n'),
        'read.js':
          "import { readFileSync } from 'node:fs';\nexport const read = () => readFileSync('x');\n",
      });
      const client = await sdk(['--workspace', ws], 'legacy');
      expect(await readyStatus(client)).toMatchObject({
        partial: false,
        result: {
          store: 'memory',
          counts: {
            unlinked_calls: {
              total: 3,
              by_reason: { 'no-definition': 1, 'receiver-unknown': 2 },
              external: 1,
              of_calls: 6,
            },
          },
        },
      });

      await writeFile(
        join(ws, 'box.js'),
        'export class Box { open() {} }\nexport function loose(x) { x.open(); new Box(); }\n',
      );
      await call(client, 'wait_for_ready', { paths: ['box.js'], timeout_ms: 30_000 });
      const counts = resultIn(await status(client))['counts'];
      expect(counts).toHaveProperty('unlinked_calls', {
        total: 1,
        by_reason: { 'receiver-unknown': 1 },
        external: 1,
        of_calls: 3,
      });
    },
    SPAWNED_MS,
  );
});

interface OracleCall {
  readonly id: string;
  readonly range: string;
  readonly scope: string | null;
  readonly edges: readonly { readonly symbol: string; readonly status: unknown }[];
  readonly resolution: unknown;
}

/** The oracle (C-MCP I-22, I-23), from the engine's payload alone: each CALL, its scope and answers. */
function callsIn(payload: GraphPayload): Map<string, OracleCall> {
  const out = new Map<string, OracleCall>();
  for (const n of payload.nodes) {
    if (n.type !== 'CALL') continue;
    const scope = payload.edges.find((e) => e.type === 'IN_SCOPE' && e.source === n.id)?.target;
    const edges = payload.edges
      .filter((e) => e.type === 'CALLS' && e.source === n.id)
      .map((e) => ({ symbol: e.target, status: e.data?.['status'] }));
    out.set(n.id, {
      id: n.id,
      range: String(n.data?.['range']),
      scope: scope ?? null,
      edges,
      resolution: edges[0]?.status ?? n.data?.['resolution_status'] ?? null,
    });
  }
  return out;
}

/** The SYMBOL a declaration DEFINES in the engine's payload. */
function symbolIn(payload: GraphPayload, id: string): string | undefined {
  return payload.edges.find((e) => e.type === 'DEFINES' && e.source === id)?.target;
}

const lineOf = (row: Record<string, unknown>): number => Number(String(row['range']).split(':')[0]);

/** A callees_of row's first callee. */
const firstCallee = (r: Record<string, unknown>): unknown =>
  Array.isArray(r['callees']) ? r['callees'][0] : undefined;

/** A range's start, [line, column]. */
const position = (range: string): number[] => range.split('-')[0]?.split(':').map(Number) ?? [];

describe('cpg-mcp: callers_of and callees_of against the engine (I-11, I-22, I-23)', () => {
  it(
    'lists the 13 calls main makes to print_response in python-layered as its callers',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const payload = await enginePayload(ws);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const target = 'file:src/main.py:METHOD:print_response';
      const env = await call(client, 'callers_of', { target });
      expect(env).toMatchObject({ status: 'ready', truncated: false, stale_nodes: [] });
      // Sprint 90e (I-27): every code FILE of the fixture is ready, so the answer is whole.
      expect(env['partial']).toBe(false);
      expect('not_ready' in env).toBe(false);
      // src/main.py spells print_response( 14 times: its def and 13 calls, all in main.
      expect(resultIn(env)).toMatchObject({ total: 13, attributed: 13, offset: 0 });
      const rows = rowsIn(env);
      for (const r of rows) {
        expect(r).toMatchObject({
          file: 'src/main.py',
          callee_name: 'print_response',
          resolution: 'resolved',
          attributed: true,
          via: null,
          caller: { id: 'file:src/main.py:METHOD:main', name: 'main' },
        });
      }
      const lines = rows.map(lineOf);
      expect(lines).toStrictEqual(lines.toSorted((a, b) => a - b));
      const symbol = symbolIn(payload, target);
      expect(rows.map((r) => String(r['id'])).toSorted()).toStrictEqual(
        [...callsIn(payload).values()]
          .filter((c) => c.edges.some((e) => e.symbol === symbol))
          .map((c) => c.id)
          .toSorted(),
      );
    },
    SPAWNED_MS,
  );

  it.skipIf(NO_TY)(
    "answers the get_all_items calls by their receivers' declared types (ty, on by default; skipped when CPG_TY is not set)",
    async () => {
      const ws = await workspace({}, 'python-layered');
      const payload = await enginePayload(ws, TY);
      const client = await sdk(['--workspace', ws], 'legacy', { CPG_TY: TY });
      await readyStatus(client);
      const id = 'file:src/services/item_service.py:METHOD:ItemService.get_all_items';
      const fqn = payload.nodes.find((n) => n.id === symbolIn(payload, id))?.data?.['fqn'];
      expect(typeof fqn).toBe('string');
      const env = await call(client, 'callers_of', { target: fqn });
      // The source: routes.py 49-56 keeps `item_service: ItemService` as self.service, so line 66's
      // self.service.get_all_items() calls ItemService's. item_service.py 23-30 keeps `database:
      // Database` as self.db, so lines 123 and 197 call Database's, not this one (python-path leaves all
      // three receiver-unknown; ty fills them, loop 15 decision 696).
      expect(resultIn(env)).toMatchObject({ total: 1, attributed: 1, target: { id } });
      expect(
        rowsIn(env).map((r) => [r['file'], lineOf(r), r['receiver_text'], r['attributed']]),
      ).toStrictEqual([['src/api/routes.py', 66, 'self.service', true]]);
      const db = 'file:src/database/db.py:METHOD:Database.get_all_items';
      const dbFqn = payload.nodes.find((n) => n.id === symbolIn(payload, db))?.data?.['fqn'];
      const dbEnv = await call(client, 'callers_of', { target: dbFqn });
      expect(
        rowsIn(dbEnv).map((r) => [r['file'], lineOf(r), r['receiver_text'], r['attributed']]),
      ).toStrictEqual([
        ['src/services/item_service.py', 123, 'self.db', true],
        ['src/services/item_service.py', 197, 'self.db', true],
      ]);
    },
    SPAWNED_MS,
  );

  it.skipIf(NO_TY)(
    'lists every call of python-layered main across pages, each with the engine’s answer (skipped when CPG_TY is not set)',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const payload = await enginePayload(ws, TY);
      const client = await sdk(['--workspace', ws], 'legacy', { CPG_TY: TY });
      await readyStatus(client);
      const main = 'file:src/main.py:METHOD:main';
      const rows: Record<string, unknown>[] = [];
      let cursor: unknown = undefined;
      for (let page = 0; page < 10; page++) {
        const args: Record<string, unknown> =
          cursor === undefined ? { target: main } : { target: main, cursor };
        // oxlint-disable-next-line no-await-in-loop -- one page after another
        const env = await call(client, 'callees_of', args);
        expect(env['error']).toBeUndefined();
        rows.push(...rowsIn(env));
        if (env['truncated'] !== true) break;
        cursor = env['cursor'];
      }
      const oracle = [...callsIn(payload).values()].filter((c) => c.scope === main);
      expect(oracle.length).toBeGreaterThan(50);
      expect(rows.map((r) => String(r['id'])).toSorted()).toStrictEqual(
        oracle.map((c) => c.id).toSorted(),
      );
      expect(rows.map((r) => position(String(r['range'])))).toStrictEqual(
        rows
          .map((r) => position(String(r['range'])))
          .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0)),
      );
      const byId = new Map(oracle.map((c) => [c.id, c]));
      const printResponse = 'file:src/main.py:METHOD:print_response';
      for (const r of rows) {
        const c = byId.get(String(r['id']));
        expect(r['resolution']).toBe(c?.resolution);
        expect(Array.isArray(r['callees']) ? r['callees'].length : -1).toBe(c?.edges.length);
      }
      const external = rows.filter((r) => r['resolution'] === 'external').map(firstCallee);
      expect(external.length).toBeGreaterThan(0);
      for (const e of external) {
        expect(e).toMatchObject({ declaration: null, resolution: 'external' });
        expect(isRecord(e) && String(e['fqn']).startsWith('site:')).toBe(true);
      }
      const toPrint = rows
        .map(firstCallee)
        .filter(
          (e) =>
            isRecord(e) && isRecord(e['declaration']) && e['declaration']['id'] === printResponse,
        );
      expect(toPrint).toHaveLength(13);
      // The source: every receiver in main is a local built there, db = Database(..) and
      // api = ItemAPI(..) (BMO-265), and every other call names a function, a class or a builtin.
      expect(new Set(rows.map((r) => r['resolution']))).toStrictEqual(
        new Set(['resolved', 'external']),
      );
      // Database.initialize_schema calls three methods of sqlite3 objects: the standard library,
      // external with no callee in the graph (ty lands in its own typeshed's stdlib).
      const schema = await call(client, 'callees_of', {
        target: 'file:src/database/db.py:METHOD:Database.initialize_schema',
      });
      expect(
        rowsIn(schema)
          .filter((r) => [39, 40, 49].includes(lineOf(r)))
          .map((r) => [lineOf(r), r['resolution'], r['callees']]),
      ).toStrictEqual(
        expect.arrayContaining([
          [39, 'external', []],
          [40, 'external', []],
          [49, 'external', []],
        ]),
      );
    },
    SPAWNED_MS,
  );

  it(
    'names the one new Database() in ts-layered main as the class’s caller',
    async () => {
      const ws = await workspace({}, 'ts-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'callers_of', { target: '`src/database/db.ts`/Database#' });
      // src/main.ts line 6: const db = new Database();
      expect(resultIn(env)).toMatchObject({
        total: 1,
        attributed: 1,
        target: { id: 'file:src/database/db.ts:TYPE_DECL:Database', name: 'Database' },
      });
      expect(rowsIn(env)[0]).toMatchObject({
        file: 'src/main.ts',
        callee_name: 'Database',
        kind: 'new',
        resolution: 'resolved',
        caller: { name: 'main' },
      });
      expect(lineOf(rowsIn(env)[0] ?? {})).toBe(6);
    },
    SPAWNED_MS,
  );
});

// Sprint 90g (U10.1 part 2a, C-MCP I-28, I-29). Names, kinds, order, ordinals, types, defaults,
// signatures and docstrings are read off the fixture source by the Python extractor's documented rules
// (python.ts classifyFunction: 0-based ordinals, `self` a param, `constructor` for a class's __init__,
// the signature `<name>(<p>, ...) -> <return>`); ids, fqns and parents are the engine's own payload.

/** The oracle for a METHOD's parameters: the targets of its HAS_PARAM edges that are PARAM nodes. */
function paramsIn(payload: GraphPayload, method: string): string[] {
  const params = new Set(payload.nodes.filter((n) => n.type === 'PARAM').map((n) => n.id));
  return payload.edges
    .filter((e) => e.type === 'HAS_PARAM' && e.source === method && params.has(e.target))
    .map((e) => e.target);
}

const ITEM_SERVICE = 'src/services/item_service.py';

describe('cpg-mcp: symbol_details against the engine (I-28)', () => {
  it(
    'gives python-layered ItemService its members in source order, as the engine holds them',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const payload = await enginePayload(ws);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const decls = declarationsIn(payload);
      const cls = decls.find((d) => d.name === 'ItemService' && d.file === ITEM_SERVICE);
      expect(cls?.fqn).toEqual(expect.any(String));
      const env = await call(client, 'symbol_details', { target: cls?.id });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      expect(env['not_ready']).toBeUndefined();
      const result = resultIn(env);
      expect(result).toMatchObject({
        target: {
          id: cls?.id,
          name: 'ItemService',
          kind: 'class',
          fqn: cls?.fqn,
          file: ITEM_SERVICE,
        },
        declaration: {
          id: cls?.id,
          stale: false,
          parent: { name: 'src.services.item_service', kind: 'module' },
          // The class body's first statement, a string: its first line, trimmed.
          properties: {
            docstring_head: 'Service for managing items with business logic and validation.',
          },
        },
        file: { status: 'ready', error_reason: null },
        freshness: 'fresh',
        parameters: [],
        total: 11,
      });
      const declaration = result['declaration'];
      const parent = isRecord(declaration) ? declaration['parent'] : undefined;
      expect(isRecord(parent) && parent['id']).toBe(parentsIn(payload).get(String(cls?.id)));
      const rows = rowsIn(env);
      expect(rows.map((r) => [r['name'], r['kind'], r['stale']])).toStrictEqual([
        ['__init__', 'constructor', false],
        ...[
          'validate_item_name',
          'validate_quantity',
          'create_item',
          'get_item',
          'get_all_items',
          'update_item',
          'delete_item',
          'get_low_stock_items',
          'increase_quantity',
          'decrease_quantity',
        ].map((name) => [name, 'method', false]),
      ]);
      const parents = parentsIn(payload);
      expect(rows.map((r) => String(r['id'])).toSorted()).toStrictEqual(
        decls
          .filter((d) => parents.get(d.id) === cls?.id)
          .map((d) => d.id)
          .toSorted(),
      );
      // The same declaration by its fqn.
      const byFqn = await call(client, 'symbol_details', { target: cls?.fqn });
      expect(resultIn(byFqn)).toStrictEqual(result);
      // Members paged: the cursor continues in order.
      const first = await call(client, 'symbol_details', { target: cls?.id, limit: 4 });
      expect(first['truncated']).toBe(true);
      const next = await call(client, 'symbol_details', {
        target: cls?.id,
        cursor: first['cursor'],
      });
      expect(rowsIn(next).map((r) => r['name'])).toStrictEqual(rows.slice(4).map((r) => r['name']));
    },
    SPAWNED_MS,
  );

  it(
    'gives python-layered create_item its parameters in order, with their types and defaults',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const payload = await enginePayload(ws);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const method = declarationsIn(payload).find(
        (d) => d.name === 'create_item' && d.file === ITEM_SERVICE,
      );
      const env = await call(client, 'symbol_details', { target: method?.id });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      const result = resultIn(env);
      expect(result).toMatchObject({
        declaration: {
          kind: 'method',
          signature:
            'create_item(self, name: str, description: Optional[str] = None, quantity: int = 0) -> Dict[str, Any]',
          stale: false,
        },
        total: 0,
        rows: [],
      });
      const parameters = result['parameters'];
      const list = Array.isArray(parameters) ? parameters.filter(isRecord) : [];
      expect(
        list.map((p) => [p['name'], p['ordinal'], p['type_text'], p['default'], p['stale']]),
      ).toStrictEqual([
        ['self', 0, null, null, false],
        ['name', 1, 'str', null, false],
        ['description', 2, 'Optional[str]', 'None', false],
        ['quantity', 3, 'int', '0', false],
      ]);
      expect(list.map((p) => String(p['id'])).toSorted()).toStrictEqual(
        paramsIn(payload, String(method?.id)).toSorted(),
      );
    },
    SPAWNED_MS,
  );

  it(
    'answers a target the ready graph holds nothing for with nulls, whole, with no not_ready',
    async () => {
      const ws = await workspace({}, 'python-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'symbol_details', { target: 'no-such-declaration' });
      expect(env).toStrictEqual({
        status: 'ready',
        partial: false,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: {
          target: null,
          declaration: null,
          file: null,
          freshness: null,
          parameters: [],
          total: 0,
          offset: 0,
          rows: [],
        },
      });
    },
    SPAWNED_MS,
  );
});

// The six TypeScript files of ts-layered/ws (the fixture's file list), in code-unit order.
const TS_FILES = [
  'src/api/routes.ts',
  'src/config.ts',
  'src/database/db.ts',
  'src/main.ts',
  'src/services/item_service.ts',
  'src/services/limits.ts',
];

describe('cpg-mcp: list_files against the engine (I-29)', () => {
  it(
    'lists ts-layered FILEs by path in code-unit order, as the engine holds them, and filters them',
    async () => {
      const ws = await workspace({}, 'ts-layered');
      const payload = await enginePayload(ws);
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      // The oracle: the first FILE node at each string path, by path in code-unit order.
      const seen = new Set<string>();
      const expected: Record<string, unknown>[] = [];
      for (const n of payload.nodes) {
        const path = n.data?.['path'];
        if (n.type !== 'FILE' || typeof path !== 'string' || seen.has(path)) continue;
        seen.add(path);
        const field = (key: string, type: string): unknown => {
          const value = n.data?.[key];
          return typeof value === type ? value : null;
        };
        expected.push({
          id: n.id,
          path,
          language: field('language', 'string'),
          status: field('status', 'string'),
          syntax_error: null,
          unextracted: null,
          error_reason: field('error_reason', 'string'),
          stale_reason: field('stale_reason', 'string'),
          version: field('version', 'number'),
          loc: field('loc', 'number'),
        });
      }
      expected.sort((a, b) => (String(a['path']) < String(b['path']) ? -1 : 1));
      const env = await call(client, 'list_files', {});
      expect(env).toStrictEqual({
        status: 'ready',
        partial: false,
        stale_nodes: [],
        truncated: false,
        cursor: null,
        result: { total: expected.length, offset: 0, rows: expected },
      });
      const rows = rowsIn(env);
      // The fixture holds package.json, which no grammar claims: no language; the manifest pass
      // (schema version 15, ND-17) writes it, so it is ready.
      expect(rows.find((r) => r['path'] === 'package.json')).toMatchObject({
        language: null,
        status: 'ready',
        error_reason: null,
      });
      const ready = await call(client, 'list_files', { status: 'ready' });
      expect(rowsIn(ready).map((r) => r['path'])).toStrictEqual(
        ['package.json', ...TS_FILES, 'src/services/package.json'].toSorted(),
      );
      const language = rows.find((r) => r['path'] === 'src/main.ts')?.['language'];
      const typed = await call(client, 'list_files', { language });
      expect(rowsIn(typed).map((r) => r['path'])).toStrictEqual(TS_FILES);
      const services = await call(client, 'list_files', { path: 'src/services/' });
      expect(rowsIn(services).map((r) => r['path'])).toStrictEqual(
        expected.map((r) => String(r['path'])).filter((p) => p.startsWith('src/services/')),
      );
      expect(resultIn(await call(client, 'list_files', { status: 'not_ready' }))).toStrictEqual({
        total: 0,
        offset: 0,
        rows: [],
      });
    },
    SPAWNED_MS,
  );
});

// Sprint 90h (C-MCP I-30, I-31; controller decisions 269, 273): imports and importers against the
// engine. Expected values from fixtures/resolver/ts-layered/expected.cpg (the ladder: its IMPORT lines
// and its [resolution] IMPORTS edges) and ts-path's module rule (decision 205(d): an unresolved answer
// whose own binding found its module carries it, whatever its reason). limits.ts's first import names
// four bindings: three resolve (three edges, so no site pairs with one) and Mode is unresolved
// `no-definition` with db.ts its module.
const DB = 'src/database/db.ts';
const LIMITS_IMPORT = 'file:src/services/limits.ts:IMPORT:$root';
const dbFqn = (name: string): string => `\`${DB}\`/${name}`;

describe('cpg-mcp: imports and importers against the engine (I-30, I-31)', () => {
  it(
    'gives limits.ts its imports from the ladder: unpaired edge sites, the carrier site, the paired one',
    async () => {
      const ws = await workspace({}, 'ts-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'imports', { path: 'src/services/limits.ts' });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      expect('not_ready' in env).toBe(false);
      expect(resultIn(env)).toMatchObject({ freshness: 'fresh', total: 2, offset: 0 });
      const [first, second] = rowsIn(env);
      const unpaired = (k: number, name: string) => ({
        site: `${LIMITS_IMPORT}:0#${String(k)}`,
        k,
        bound_name: name,
        bound_import: name,
        whole_module: false,
        answer: 'edge',
        status: null,
        reason: null,
        target_module: null,
        target: null,
        target_paired: false,
      });
      expect(first).toMatchObject({
        id: `${LIMITS_IMPORT}:0`,
        range: '1:0-1:69',
        source_text: '../database/db',
        is_type_only: false,
        stale: false,
        damaged: false,
        sites: [
          unpaired(0, 'DEFAULT_PATH'),
          unpaired(1, 'maxRows'),
          {
            site: `${LIMITS_IMPORT}:0#2`,
            k: 2,
            bound_name: 'Mode',
            bound_import: 'Mode',
            whole_module: false,
            answer: 'carrier',
            status: 'unresolved',
            reason: 'no-definition',
            target_module: DB,
            target: null,
            target_paired: null,
          },
          unpaired(3, 'Status'),
        ],
      });
      const edges = first?.['edges'];
      expect(
        Array.isArray(edges)
          ? edges
              .filter(isRecord)
              .map((e) => String(e['fqn']))
              .toSorted()
          : [],
      ).toStrictEqual([dbFqn('DEFAULT_PATH.'), dbFqn('MAX_ROWS.'), dbFqn('Status#')]);
      expect(Array.isArray(edges) ? edges : []).toMatchObject([
        { status: 'resolved', declaration: { file: DB } },
        { status: 'resolved', declaration: { file: DB } },
        { status: 'resolved', declaration: { file: DB } },
      ]);
      expect(second).toMatchObject({
        id: `${LIMITS_IMPORT}:1`,
        range: '2:0-2:45',
        source_text: '../api/routes',
        is_type_only: true,
        stale: false,
        damaged: false,
        sites: [
          {
            k: 0,
            bound_name: 'Handler',
            answer: 'edge',
            status: 'resolved',
            target: {
              fqn: '`src/api/routes.ts`/Handler#',
              declaration: { file: 'src/api/routes.ts' },
            },
            target_paired: true,
          },
        ],
        edges: [{ fqn: '`src/api/routes.ts`/Handler#', status: 'resolved' }],
      });
    },
    SPAWNED_MS,
  );

  it(
    "gives db.ts its importers from the ladder: six edges, then limits.ts's Mode by its module",
    async () => {
      const ws = await workspace({}, 'ts-layered');
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'importers', { path: DB });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      expect('not_ready' in env).toBe(false);
      expect(resultIn(env)).toMatchObject({ total: 7, offset: 0, ambiguous: [], damaged: [] });
      const rows = rowsIn(env);
      expect(rows.map((r) => [r['import'], r['via'], r['k']])).toStrictEqual([
        ['file:src/main.ts:IMPORT:$root:1', 'edge', null],
        ['file:src/services/item_service.ts:IMPORT:$root:0', 'edge', null],
        ['file:src/services/item_service.ts:IMPORT:$root:1', 'edge', null],
        [`${LIMITS_IMPORT}:0`, 'edge', null],
        [`${LIMITS_IMPORT}:0`, 'edge', null],
        [`${LIMITS_IMPORT}:0`, 'edge', null],
        [`${LIMITS_IMPORT}:0`, 'carrier', 2],
      ]);
      expect(
        rows.slice(0, 3).map((r) => isRecord(r['declaration']) && r['declaration']['fqn']),
      ).toStrictEqual([dbFqn('Database#'), dbFqn('Row#'), dbFqn('Database#')]);
      expect(
        rows
          .slice(3, 6)
          .map((r) => String(isRecord(r['declaration']) && r['declaration']['fqn']))
          .toSorted(),
      ).toStrictEqual([dbFqn('DEFAULT_PATH.'), dbFqn('MAX_ROWS.'), dbFqn('Status#')]);
      expect(rows[6]).toMatchObject({
        site: `${LIMITS_IMPORT}:0#2`,
        bound_name: 'Mode',
        whole_module: false,
        status: 'unresolved',
        reason: 'no-definition',
        declaration: null,
        stale: false,
      });
      expect(rows.every((r) => r['stale'] === false && r['status'] !== 'ambiguous')).toBe(true);
    },
    SPAWNED_MS,
  );
});

// Sprint 90j (C-MCP I-32): query_cypher in the built server. FalkorDB itself is
// cypher.integration.test.ts's; here the two answers that need no FalkorDB.
describe('cpg-mcp: query_cypher (sprint 90j)', () => {
  it(
    'refuses on the memory store with how to configure falkor, an error result',
    async () => {
      const ws = await workspace({ 'a.py': 'def f():\n    pass\n' });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const r = await client.callTool({
        name: 'query_cypher',
        arguments: { query: 'MATCH (n) RETURN n' },
      });
      expect(r.isError).toBe(true);
      const env = await call(client, 'query_cypher', { query: 'MATCH (n) RETURN n' });
      expect(env).toMatchObject({
        status: 'ready',
        result: null,
        error: {
          code: 'cypher-needs-falkor',
          message:
            "query_cypher runs Cypher on FalkorDB, and this server's store is memory. Set consumers.store: falkor (with store.falkor host, port and graph) in cpg.config.yaml, run cpg index to fill that graph, and restart the server.",
        },
      });
    },
    SPAWNED_MS,
  );

  it(
    'answers graph-unavailable at once while the falkor session has not opened',
    async () => {
      const ws = await workspace({ 'cpg.config.yaml': falkorAt(await silentPort()) });
      const client = await sdk(['--workspace', ws], 'legacy');
      const t0 = performance.now();
      const env = await call(client, 'query_cypher', { query: 'RETURN 1' });
      expect(performance.now() - t0).toBeLessThan(10_000);
      expect(env).toMatchObject({
        status: 'starting',
        partial: true,
        result: null,
        error: { code: 'graph-unavailable' },
      });
    },
    SPAWNED_MS,
  );
});

// Sprint 90k (C-MCP I-33): path_between in the built server, on the memory store, over a real index:
// the calls layer between two Python functions, a cfg-only search that stays in one method, and a
// TypeScript method, which has statement layers from L6.2b (decision 326e). Ids are read from
// find_symbol, never guessed.
async function idOf(
  client: Client,
  name: string,
  path: string,
): Promise<{ id: string; fqn: unknown }> {
  const env = await call(client, 'find_symbol', { query: name, path });
  const row = rowsIn(env).find((r) => r['name'] === name);
  if (row === undefined || typeof row['id'] !== 'string') throw new Error(`no ${name} in ${path}`);
  return { id: row['id'], fqn: row['fqn'] };
}

describe('cpg-mcp: path_between (sprint 90k)', () => {
  const PY = 'def helper(x):\n    return x + 1\n\n\ndef main():\n    y = helper(2)\n    return y\n';
  const TS =
    'export function helper(x: number): number {\n  return x + 1;\n}\n\nexport function main(): number {\n  return 2;\n}\n';

  it(
    'calls: main to helper through its call, by id and by fqn, crossing at the CALLS step',
    async () => {
      const ws = await workspace({ 'a.py': PY });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const main = await idOf(client, 'main', 'a.py');
      const helper = await idOf(client, 'helper', 'a.py');
      const env = await call(client, 'path_between', { from: main.id, to: helper.id });
      expect(env).toMatchObject({ status: 'ready', partial: false, stale_nodes: [] });
      const result = resultIn(env);
      expect(result).toMatchObject({
        layers: ['calls'],
        direction: 'forward',
        found: true,
        verdict: 'found',
        length: 3,
        frontier: { total: 0, kinds: [] },
        notes: [],
      });
      const paths = result['paths'];
      const [path] = Array.isArray(paths) ? paths : [];
      if (!isRecord(path) || !Array.isArray(path['nodes']) || !Array.isArray(path['steps'])) {
        throw new Error(`no path in ${JSON.stringify(result)}`);
      }
      expect(path['certain']).toBe(true);
      expect(
        path['nodes'].map((n: unknown) => (isRecord(n) ? [n['label'], n['method']] : null)),
      ).toEqual([
        ['METHOD', main.id],
        ['CALL', main.id],
        ['SYMBOL', null],
        ['METHOD', helper.id],
      ]);
      expect(
        path['steps'].map((s: unknown) =>
          isRecord(s) ? [s['type'], s['along'], s['crossing']] : null,
        ),
      ).toEqual([
        ['IN_SCOPE', false, null],
        ['CALLS', true, 'call'],
        ['DEFINES', false, null],
      ]);
      expect(isRecord(path['steps'][1]) ? path['steps'][1]['status'] : null).toBe('resolved');
      expect(typeof main.fqn).toBe('string');
      // Decision 292: an endpoint matching a SYMBOL stands for its declaration, as callers_of reads it,
      // so the fqn answer is the id answer.
      const byFqn = await call(client, 'path_between', { from: main.fqn, to: helper.fqn });
      expect(resultIn(byFqn)['paths']).toEqual(result['paths']);
    },
    SPAWNED_MS,
  );

  it(
    'cfg alone stays inside main: no path to helper in these layers, nothing it could not follow',
    async () => {
      const ws = await workspace({ 'a.py': PY });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const main = await idOf(client, 'main', 'a.py');
      const helper = await idOf(client, 'helper', 'a.py');
      const env = await call(client, 'path_between', {
        from: main.id,
        to: helper.id,
        layers: ['cfg'],
      });
      const result = resultIn(env);
      expect(result).toMatchObject({
        layers: ['cfg'],
        found: false,
        verdict: 'no path in these layers',
        frontier: { total: 0, kinds: [] },
        searched: { cut: 'none' },
      });
      // main, its two statements and its METHOD_RETURN: the tier the Python reader wrote.
      expect(result['searched']).toMatchObject({ visited: 4 });
    },
    SPAWNED_MS,
  );

  it(
    'a TypeScript method has statement layers (L6.2b): a cfg search stays in it, and at locates its return',
    async () => {
      const ws = await workspace({ 'b.ts': TS });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const main = await idOf(client, 'main', 'b.ts');
      const helper = await idOf(client, 'helper', 'b.ts');
      const env = await call(client, 'path_between', {
        from: main.id,
        to: helper.id,
        layers: ['cfg'],
      });
      // main has its tier now, so nothing is unfollowed: no path, and the frontier is empty.
      expect(resultIn(env)).toMatchObject({
        found: false,
        verdict: 'no path in these layers',
        frontier: { total: 0, kinds: [] },
        // Decision 402 (BMO-202): was "in Python and TypeScript; a nested Python function, ..."; nested Python functions now have a tier.
        notes: [
          'cfg and cdg exist in a METHOD with a statement tier, in Python, TypeScript and JavaScript, nested functions included; a function written inline in a statement, module and class bodies, and a method the tier skips (damaged code, a using declaration) have none, so they have no control flow to follow (frontier kind no-statement-tier).',
        ],
      });
      // Line 6 is `  return 2;`: main's RETURN.
      const located = await call(client, 'path_between', {
        at: { file: 'b.ts', line: 6 },
        layers: ['cdg'],
      });
      expect(resultIn(located)).toMatchObject({
        from: { label: 'RETURN', range: '6:2-6:11', method: main.id },
        located: { file: 'b.ts', line: 6, scope: main.id, candidates: [] },
      });
    },
    SPAWNED_MS,
  );

  it(
    'a line inside an arrow in a TypeScript statement is no-statement-tier with its range, never the statement (L6.2b)',
    async () => {
      // 2: `const fns = [...]` is main's STATEMENT 2:2-4:5; its arrow is 2:15-4:3 (the reader's
      // closures). A2a (decision 416): a call-argument arrow is a METHOD with its own tier now, so
      // the arrow here is an array element, which stays inline.
      const C =
        'export function main(items: string[]): void {\n  const fns = [(x: string) => {\n    use(x);\n  }];\n}\n';
      const ws = await workspace({ 'c.ts': C });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const main = await idOf(client, 'main', 'c.ts');
      const inside = await call(client, 'path_between', {
        at: { file: 'c.ts', line: 3 },
        layers: ['dfg'],
      });
      expect(resultIn(inside)).toMatchObject({
        from: null,
        complete: false,
        frontier: { total: 1, kinds: [{ kind: 'no-statement-tier', count: 1, sample: [main.id] }] },
        located: { scope: main.id, closure: '2:15-4:3', candidates: [] },
      });
      const own = await call(client, 'path_between', {
        at: { file: 'c.ts', line: 2 },
        layers: ['dfg'],
      });
      expect(resultIn(own)).toMatchObject({
        from: { label: 'STATEMENT', range: '2:2-4:5', method: main.id },
      });
    },
    SPAWNED_MS,
  );

  it(
    'an fqn no declaration defines names the SYMBOL itself (decision 292): main to len',
    async () => {
      const ws = await workspace({ 'a.py': 'def main():\n    return len([1])\n' });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const main = await idOf(client, 'main', 'a.py');
      const callees = rowsIn(await call(client, 'callees_of', { target: main.id }));
      const edges = callees.flatMap((r) => (Array.isArray(r['callees']) ? r['callees'] : []));
      const external = edges.find((c: unknown) => isRecord(c) && c['declaration'] === null);
      const fqn = isRecord(external) ? external['fqn'] : null;
      if (typeof fqn !== 'string')
        throw new Error(`no external callee in ${JSON.stringify(callees)}`);
      const result = resultIn(await call(client, 'path_between', { from: main.id, to: fqn }));
      expect(result).toMatchObject({ found: true, length: 2, to: { label: 'SYMBOL' } });
      const paths = result['paths'];
      const [path] = Array.isArray(paths) ? paths : [];
      const steps = isRecord(path) && Array.isArray(path['steps']) ? path['steps'] : [];
      expect(steps.map((s: unknown) => (isRecord(s) ? s['type'] : null))).toEqual([
        'IN_SCOPE',
        'CALLS',
      ]);
    },
    SPAWNED_MS,
  );

  it(
    'dfg is statement-level in a Python function with a tier: parameter, statement, call',
    async () => {
      const ws = await workspace({
        'a.py': 'def f(v):\n    return v\n\n\ndef g(p):\n    x = p\n    return f(x)\n',
      });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const g = await idOf(client, 'g', 'a.py');
      // The ids are the engine's own: g's PARAM and the CALL in g, read from its payload.
      const payload = await enginePayload(ws);
      const [param] = paramsIn(payload, g.id);
      const scoped = new Set(
        payload.edges
          .filter((e) => e.type === 'IN_SCOPE' && e.target === g.id)
          .map((e) => e.source),
      );
      const callId = payload.nodes.find((n) => n.type === 'CALL' && scoped.has(n.id))?.id;
      if (param === undefined || callId === undefined) throw new Error('no PARAM or CALL in g');
      const result = resultIn(
        await call(client, 'path_between', { from: param, to: callId, layers: ['dfg'] }),
      );
      expect(result).toMatchObject({ found: true, length: 2 });
      const paths = result['paths'];
      const [path] = Array.isArray(paths) ? paths : [];
      const nodes = isRecord(path) && Array.isArray(path['nodes']) ? path['nodes'] : [];
      const steps = isRecord(path) && Array.isArray(path['steps']) ? path['steps'] : [];
      expect(nodes.map((n: unknown) => (isRecord(n) ? n['label'] : null))).toEqual([
        'PARAM',
        'STATEMENT',
        'CALL',
      ]);
      expect(steps.map((s: unknown) => (isRecord(s) ? s['type'] : null))).toEqual([
        'REACHING_DEF',
        'REACHING_DEF',
      ]);
    },
    SPAWNED_MS,
  );
});

// Sprint 90l (impact_of_change, controller decisions 283, 293): path_between with no to, in the
// built server over a real two-file index. Who reaches helper: main's call in a.py, run's call in
// b.py (through b's import of a.helper), and b's import itself. Distances follow the step table: over
// calls, helper DEFINES its SYMBOL (1), a CALLS edge into it (2), the CALL's method (3). With imports
// too (the default), b's IMPORT is 2 (IMPORTS into helper's SYMBOL). Decision 296 (the fix round):
// reach never walks DECLARES down from a container, so main is 3 by its call, not 2 through module a.
describe('cpg-mcp: path_between reach mode (sprint 90l)', () => {
  const A = 'def helper(x):\n    return x + 1\n\n\ndef main():\n    return helper(2)\n';
  const B = 'from a import helper\n\n\ndef run():\n    return helper(1)\n';

  it(
    'who reaches helper: the callers at 3, the import at 2, never through a module down (decision 296)',
    async () => {
      const ws = await workspace({ 'a.py': A, 'b.py': B });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const helper = await idOf(client, 'helper', 'a.py');
      const main = await idOf(client, 'main', 'a.py');
      const run = await idOf(client, 'run', 'b.py');
      const callers = resultIn(
        await call(client, 'path_between', { from: helper.id, layers: ['calls'], view: 'rows' }),
      );
      const callerRows = Array.isArray(callers['rows']) ? callers['rows'].filter(isRecord) : [];
      const callerOf = (id: string) => callerRows.find((r) => r['id'] === id);
      expect(callerOf(main.id)).toMatchObject({ label: 'METHOD', distance: 3, certain: true });
      expect(callerOf(run.id)).toMatchObject({ label: 'METHOD', distance: 3, certain: true });
      expect(callers).toMatchObject({ layers: ['calls'], complete: true });

      const env = await call(client, 'path_between', { from: helper.id, view: 'rows' });
      expect(env).toMatchObject({
        status: 'ready',
        partial: false,
        truncated: false,
        cursor: null,
      });
      const result = resultIn(env);
      expect(result).toMatchObject({
        mode: 'reach',
        layers: ['calls', 'imports'],
        direction: 'backward',
        complete: true,
        verdict: 'every node these layers reach within max_depth',
        frontier: { total: 0, kinds: [] },
      });
      const rows = Array.isArray(result['rows']) ? result['rows'].filter(isRecord) : [];
      const byId = (id: string) => rows.find((r) => r['id'] === id);
      expect(byId(main.id)).toMatchObject({
        label: 'METHOD',
        distance: 3,
        certain: true,
        via: { type: 'IN_SCOPE', along: true, layer: 'calls' },
      });
      expect(byId(run.id)).toMatchObject({ label: 'METHOD', distance: 3, certain: true });
      const imports = rows.filter((r) => r['label'] === 'IMPORT');
      expect(imports).toHaveLength(1);
      expect(imports[0]).toMatchObject({
        file: 'b.py',
        distance: 2,
        certain: true,
        via: { type: 'IMPORTS', along: false, layer: 'imports', status: 'resolved' },
      });
      // Rows come by distance.
      const distances = rows.map((r) => (typeof r['distance'] === 'number' ? r['distance'] : -1));
      expect(distances).toEqual(distances.toSorted((x, y) => x - y));
      expect(result['total']).toBe(rows.length);
    },
    SPAWNED_MS,
  );

  // I2 (decision 359): with no view, calls and imports answer the impact view, the declarations that
  // depend on helper by file, each 1 declaration away: a.py's module declares helper (contains),
  // main calls it (line 5); b.py's module imports it (import), run calls it (line 4). A Python
  // MODULE's range starts at the file's first row: line 1. Two of two each, so by file.
  it(
    "the default is the impact view, view 'rows' the reach rows, and the description names view 'rows'",
    async () => {
      const ws = await workspace({ 'a.py': A, 'b.py': B });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const helper = await idOf(client, 'helper', 'a.py');
      const main = await idOf(client, 'main', 'a.py');
      const impact = resultIn(await call(client, 'path_between', { from: helper.id }));
      expect(impact).toMatchObject({
        mode: 'impact',
        complete: true,
        verdict: 'every node these layers reach within max_depth',
        declarations: 4,
        files: 2,
        groups: [
          {
            file: 'a.py',
            declarations: 2,
            nearest: 1,
            rows: [
              [1, 'MODULE', null, 1, 'contains', true],
              [1, 'METHOD', 'main', 5, 'call', true],
            ],
          },
          {
            file: 'b.py',
            declarations: 2,
            nearest: 1,
            rows: [
              [1, 'MODULE', null, 1, 'import', true],
              [1, 'METHOD', 'run', 4, 'call', true],
            ],
          },
        ],
      });
      const rows = resultIn(await call(client, 'path_between', { from: helper.id, view: 'rows' }));
      expect(rows['mode']).toBe('reach');
      expect(idsOf(rows)).toContain(main.id);
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === 'path_between');
      expect(tool?.description).toContain("view 'rows'");
    },
    SPAWNED_MS,
  );
});

// The controller's probe over a real index (decisions 296, 298, 299; briefs/90l-probe-expect.md).
// m.py: x, sib, caller (calls x), other (calls sib); n.py: import m, user (calls m.caller), lone.
function reachRowsOf(result: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(result['rows']) ? result['rows'].filter(isRecord) : [];
}
const idsOf = (result: Record<string, unknown>): unknown[] =>
  reachRowsOf(result).map((r) => r['id']);
const labelsOf = (result: Record<string, unknown>): unknown[] =>
  reachRowsOf(result).map((r) => r['label']);

describe('cpg-mcp: path_between reach mode, the dependency rule (sprint 90l fix round)', () => {
  const M =
    'def x():\n    return 1\n\n\ndef sib():\n    return 2\n\n\ndef caller():\n    return x()\n\n\ndef other():\n    return sib()\n';
  const N = 'import m\n\n\ndef user():\n    return m.caller()\n\n\ndef lone():\n    return 3\n';

  it(
    'I1 backward from x: caller, user and both modules, never sib, other or lone; I2 forward from user: caller and x',
    async () => {
      const ws = await workspace({ 'm.py': M, 'n.py': N });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const ids = Object.fromEntries(
        await Promise.all(
          [
            ['x', 'm.py'],
            ['sib', 'm.py'],
            ['caller', 'm.py'],
            ['other', 'm.py'],
            ['user', 'n.py'],
            ['lone', 'n.py'],
          ].map(async ([name, path]) => [name, (await idOf(client, name ?? '', path ?? '')).id]),
        ),
      );

      const i1 = resultIn(await call(client, 'path_between', { from: ids['x'], view: 'rows' }));
      expect(idsOf(i1)).toEqual(expect.arrayContaining([ids['caller'], ids['user']]));
      for (const never of [ids['sib'], ids['other'], ids['lone']])
        expect(idsOf(i1)).not.toContain(never);
      expect(labelsOf(i1).filter((l) => l === 'MODULE')).toHaveLength(2);
      // Sprint 93a (controller decision 303): n.py's import m writes its IMPORTS edge to m.py's own
      // SYMBOL, so it is no longer an unattributed whole-module site; every call and import is
      // linked, so the answer is complete (R3: reachComplete).
      expect(i1).toMatchObject({
        complete: true,
        verdict: 'every node these layers reach within max_depth',
        frontier: { total: 0, kinds: [] },
      });

      const i2 = resultIn(
        await call(client, 'path_between', {
          from: ids['user'],
          direction: 'forward',
          view: 'rows',
        }),
      );
      expect(idsOf(i2)).toEqual(expect.arrayContaining([ids['caller'], ids['x']]));
      for (const never of [ids['sib'], ids['other'], ids['lone']])
        expect(idsOf(i2)).not.toContain(never);
      expect(labelsOf(i2)).not.toContain('MODULE');
      expect(i2).toMatchObject({ complete: true, frontier: { total: 0, kinds: [] } });
    },
    SPAWNED_MS,
  );

  // Round two (reviews A8, B5; decision 303): importers of m.py are n.py's `import m` by its IMPORTS
  // edge to m.py's own SYMBOL, no longer a carrier row.
  it(
    "importers of m.py: n.py's import m by its edge to m.py's own SYMBOL, no carrier row",
    async () => {
      const ws = await workspace({ 'm.py': M, 'n.py': N });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'importers', { path: 'm.py' });
      expect(env).toMatchObject({ status: 'ready', partial: false });
      expect(resultIn(env)).toMatchObject({ total: 1, ambiguous: [], damaged: [] });
      const rows = rowsIn(env);
      expect(rows.map((r) => [r['import'], r['via'], r['k']])).toStrictEqual([
        ['file:n.py:IMPORT:$root:0', 'edge', null],
      ]);
      expect(isRecord(rows[0]?.['declaration']) && rows[0]?.['declaration']['fqn']).toBe('`m.py`/');
    },
    SPAWNED_MS,
  );
});

// Sprint 93c (controller decision 304): flow questions at a line and findings, in the built server
// over a real index. Expected values are Python's own (which definition reaches which use, which
// statement an if controls) and the ranges of the lines below, written down from the source text.
const located = (r: Record<string, unknown>): Record<string, unknown> =>
  isRecord(r['located']) ? r['located'] : {};
const viewOf = (r: Record<string, unknown>, key: string): Record<string, unknown> =>
  isRecord(r[key]) ? r[key] : {};
const rowsWithVariables = (r: Record<string, unknown>): unknown[][] =>
  (Array.isArray(r['rows']) ? r['rows'] : []).map((row: unknown) =>
    isRecord(row)
      ? [row['label'], row['range'], isRecord(row['via']) ? row['via']['variables'] : null]
      : [],
  );
const atLine = (line: number, file = 'a.py'): Record<string, unknown> => ({ file, line });
const askPath = async (
  client: Client,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => resultIn(await call(client, 'path_between', args));

describe('cpg-mcp: path_between at and graph_status findings (sprint 93c)', () => {
  const FLOW = [
    'def f(a, b):', // 1
    '    x = a + 1', // 2
    '    if b:', // 3
    '        y = x * 2', // 4
    '    else:', // 5
    '        y = 0', // 6
    '    print(y)', // 7
    '    return y', // 8
    '', // 9
    'def g(n):', // 10
    '    def inner(k):', // 11
    '        z = k + n', // 12
    '        return z', // 13
    '    return inner(n)', // 14
    '',
  ].join('\n');
  // Decision 402 (BMO-202): was a nested function with no tier says so.
  it(
    'answers the four flow questions at a line, including a nested Python function from its tier',
    async () => {
      const ws = await workspace({ 'a.py': FLOW });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const ask = async (args: Record<string, unknown>): Promise<Record<string, unknown>> =>
        resultIn(await call(client, 'path_between', args));

      const uses = await ask({
        at: atLine(7),
        layers: ['dfg'],
        direction: 'forward',
        max_depth: 1,
      });
      expect(viewOf(uses, 'from')).toMatchObject({ label: 'STATEMENT', range: '7:4-7:12' });
      expect(rowsWithVariables(uses)).toEqual([
        ['STATEMENT', '4:8-4:17', ['y']],
        ['STATEMENT', '6:8-6:13', ['y']],
      ]);
      expect(located(uses)).toMatchObject({ file: 'a.py', line: 7, freshness: 'fresh' });

      const defs = await ask({ at: atLine(2), layers: ['dfg'], max_depth: 1 });
      expect(rowsWithVariables(defs)).toEqual([['STATEMENT', '4:8-4:17', ['x']]]);

      const controlled = await ask({ at: atLine(3), layers: ['cdg'], max_depth: 1 });
      expect(rowsWithVariables(controlled)).toEqual([
        ['STATEMENT', '4:8-4:17', null],
        ['STATEMENT', '6:8-6:13', null],
      ]);
      expect(controlled['complete']).toBe(true);
      const controller = await ask({ at: atLine(6), layers: ['cdg'], direction: 'forward' });
      expect(rowsWithVariables(controller)).toEqual([['CONTROL_STRUCTURE', '3:4-6:13', null]]);

      const inner = await idOf(client, 'inner', 'a.py');
      // Decision 402 (BMO-202): was no-statement-tier for line 12 inside nested Python inner.
      const nested = await ask({ at: atLine(12), layers: ['dfg'] });
      expect(viewOf(nested, 'from')).toMatchObject({
        label: 'STATEMENT',
        range: '12:8-12:17',
        method: inner.id,
      });
      expect(rowsWithVariables(nested)).toEqual([['RETURN', '13:8-13:16', ['z']]]);
      expect(nested).toMatchObject({
        complete: true,
        frontier: { total: 0, kinds: [] },
      });
      expect(located(nested)).toMatchObject({
        file: 'a.py',
        line: 12,
        scope: inner.id,
        freshness: 'fresh',
        candidates: [],
      });
      const nestedUses = await ask({
        at: atLine(12),
        layers: ['dfg'],
        direction: 'forward',
        max_depth: 1,
      });
      expect(rowsWithVariables(nestedUses)).toEqual([['PARAM', '11:14-11:15', ['k']]]);
      expect(nestedUses['complete']).toBe(true);

      const header = await ask({ at: atLine(11), layers: ['dfg'] });
      expect(viewOf(header, 'from')).toMatchObject({ label: 'STATEMENT', range: '11:4-13:16' });
      expect(rowsWithVariables(header)).toEqual([['RETURN', '14:4-14:19', ['inner']]]);

      const blank = await call(client, 'path_between', { at: atLine(5), layers: ['cdg'] });
      expect(blank['error']).toMatchObject({ code: 'invalid-arguments' });
      expect(JSON.stringify(blank['error'])).toContain('a.py:5');
    },
    SPAWNED_MS,
  );

  // Sprint 9N1 (BMO-228 S9; decision 396): path_between at a line in a nested TS function answers
  // from its tier. A2a (decision 416): a line inside the call-argument arrow within a nested TS
  // function answers from that arrow's own METHOD (k.h.map(), no SYMBOL) and its tier: line 13 is
  // its RETURN. Ranges counted by hand from NESTED_TS.
  const NESTED_TS = [
    'export function f(a: number) {', // 1
    '  const g = (x: number) => {', // 2
    '    if (x > 0) {', // 3
    '      return x;', // 4
    '    }', // 5
    '    return -x;', // 6
    '  };', // 7
    '  return g(a);', // 8
    '}', // 9
    'export function k(xs: number[]) {', // 10
    '  function h() {', // 11
    '    return xs.map((y) => {', // 12
    '      return y + 1;', // 13
    '    });', // 14
    '  }', // 15
    '  return h();', // 16
    '}', // 17
    '',
  ].join('\n');

  it(
    'answers cdg at a line in a nested TS function, and at a line in a callback METHOD inside one (A2a)',
    async () => {
      const ws = await workspace({ 'a.ts': NESTED_TS });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const g = await idOf(client, 'g', 'a.ts');

      const controlled = await askPath(client, {
        at: atLine(3, 'a.ts'),
        layers: ['cdg'],
        max_depth: 1,
      });
      expect(viewOf(controlled, 'from')).toMatchObject({
        label: 'CONTROL_STRUCTURE',
        range: '3:4-5:5',
      });
      expect(rowsWithVariables(controlled)).toEqual([
        ['RETURN', '4:6-4:15', null],
        ['RETURN', '6:4-6:14', null],
      ]);
      expect(controlled['complete']).toBe(true);
      expect(located(controlled)['scope']).toBe(g.id);

      const callback = 'file:a.ts:METHOD:k.h.map()';
      const inline = await askPath(client, { at: atLine(13, 'a.ts'), layers: ['cdg'] });
      expect(inline).toMatchObject({
        from: { label: 'RETURN', range: '13:6-13:19', method: callback },
        complete: true,
        rows: [],
        frontier: { total: 0, kinds: [] },
      });
      expect(located(inline)).toMatchObject({ scope: callback });
      expect(located(inline)).not.toHaveProperty('closure');
    },
    SPAWNED_MS,
  );

  // Loop 14 decision 669: both hosts give an exported function one verdict. One function for each reason of
  // exported-function.ts, by its name, and `lone`, the finding.
  const EXPORTS = {
    'package.json': '{ "name": "app", "private": true, "main": "src/main.ts" }\n',
    'src/main.ts': `import { imported, started } from './a';
import * as whole from './whole';
started();
export const kept = whole;
export function start(o: any) { o.named(); }
`,
    'src/a.ts': `export function started() {}
export function lone() {}
export function imported() {}
export function tested() {}
export function shown() {}
export function named() {}
export function read() {}
started();
export const reads = [(read: number) => read];
`,
    'src/a.test.ts': "import { tested } from './a';\n",
    'src/App.vue': '<p>shown</p>\n',
    'src/whole.ts': 'export function held() {}\n',
    'src/alone.ts': 'export function alone() {}\n',
    'pub/package.json': '{ "name": "pub", "main": "index.ts" }\n',
    'pub/index.ts': 'export function api() {}\n',
    'site/package.json': '{ "name": "site", "private": true, "dependencies": { "next": "1" } }\n',
    'site/app/page.tsx': 'export const title = 1;\nexport function Page() {}\n',
    'site/title.ts': "import { title } from './app/page';\nexport const t = title;\n",
    'svc/pyproject.toml': '[project]\nname = "svc"\n',
    'svc/jobs.py': 'def register(f):\n    return f\n\n@register\ndef job():\n    return 1\n',
    'svc/run.py': 'from jobs import register\n\nregister(1)\n',
  };
  const KEPT = {
    'exported-decorated': 1,
    'exported-framework-file': 1,
    'exported-imported': 1,
    'exported-module-not-loaded': 1,
    'exported-module-taken': 1,
    'exported-name-read': 1,
    'exported-name-read-elsewhere': 1,
    // The Python files at the root: dead, cond and boom.
    'exported-no-manifest': 3,
    'exported-package-api': 1,
    'exported-package-entry': 1,
    'exported-test-only': 1,
    'exported-unread-file': 1,
  };
  const KNOWN = new Set([
    'exported-decorated',
    'exported-framework-file',
    'exported-imported',
    'exported-module-not-loaded',
    'exported-package-api',
    'exported-package-entry',
    'exported-test-only',
  ]);

  // Controller decision 304, Q6: on one workspace, the MCP's findings equal cpg analyze --format
  // json's, the config file's analyze keys applied by both.
  it(
    "gives cpg analyze's findings and skipped tallies for the workspace's config",
    async () => {
      const ws = await workspace({
        ...EXPORTS,
        'cpg.config.yaml':
          'version: 1\nanalyze:\n  rules:\n    hub:\n      enabled: false\n    size:\n      severity: error\n      max_params: 2\n',
        'a.py':
          'import b\nimport no_such_module\n\ndef dead(p, q, r):\n    return p\n    print(q)\n\ndef cond():\n    if 0:\n        return 1\n    return 2\n',
        'b.py': 'import a\n\ndef boom():\n    raise ValueError("no")\n',
      });
      const cli = spawn(
        process.execPath,
        [
          join(REPO, 'apps', 'cli', 'dist', 'main.js'),
          'analyze',
          '--format',
          'json',
          '--workspace',
          ws,
        ],
        { env: cleanEnv() },
      );
      procs.push(cli);
      let out = '';
      cli.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
      });
      await new Promise((resolve) => cli.on('close', resolve));
      const doc: unknown = JSON.parse(out);
      const body = isRecord(doc) && isRecord(doc['body']) ? doc['body'] : {};
      const findings = Array.isArray(body['findings']) ? body['findings'] : [];
      const skipped = isRecord(body['skipped']) ? body['skipped'] : {};
      const rules = findings.map((f: unknown) => (isRecord(f) ? f['ruleId'] : null));
      for (const rule of [
        'size',
        'unreachable-code',
        'constant-condition',
        'always-raises',
        'import-cycle',
        'unused-function',
      ])
        expect(rules).toContain(rule);
      const lone = findings.filter(
        (f: unknown) => isRecord(f) && f['ruleId'] === 'unused-function',
      );
      expect(lone).toEqual([
        expect.objectContaining({
          file: 'src/a.ts',
          message:
            'exported but unused in this workspace: nothing imports lone, and no package entry point re-exports it',
        }),
      ]);
      expect(skipped['unused-function']).toEqual({ METHOD: KEPT });

      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const env = await call(client, 'graph_status', { findings: { limit: 200 } });
      const answer = viewOf(resultIn(env), 'findings');
      const rows = Array.isArray(answer['rows']) ? answer['rows'] : [];
      expect(
        rows.map((r: unknown) =>
          isRecord(r)
            ? [r['rule'], r['severity'], r['message'], r['file'], r['range'], r['node_ids']]
            : [],
        ),
      ).toEqual(
        findings.map((f: unknown) =>
          isRecord(f)
            ? [f['ruleId'], f['severity'], f['message'], f['file'], f['range'], f['nodeIds']]
            : [],
        ),
      );
      expect(answer['total']).toBe(findings.length);
      expect(answer['rules_run']).toEqual(Object.keys(skipped).filter((k) => k !== 'hub'));
      const flat: unknown[] = [];
      for (const [rule, ruleTally] of Object.entries(skipped)) {
        if (!isRecord(ruleTally)) continue;
        for (const edge of Object.keys(ruleTally).toSorted()) {
          const keys = ruleTally[edge];
          if (!isRecord(keys)) continue;
          for (const key of Object.keys(keys).toSorted()) {
            // unused-function never judges an exported function: not in the frontier (loop 13 decision 625).
            // Nor one that it knows a use or an outside caller of (loop 14 decision 665).
            if (rule === 'unused-function' && KNOWN.has(key)) continue;
            flat.push({ rule, edge, key, count: keys[key] });
          }
        }
      }
      expect(viewOf(answer, 'frontier')['kinds']).toEqual(flat);
    },
    SPAWNED_MS,
  );
});

// Sprint 93b (controller decision 315 a): a call of a fallback def is ambiguous, so the readers show
// it as uncertain: path_between's step is not certain, callers_of's row says ambiguous.
describe('cpg-mcp: a call whose target is an import fallback (decision 315)', () => {
  const LC =
    "try:\n    from _locale import getencoding\nexcept ImportError:\n    def getencoding():\n        return 'utf-8'\n\n\ndef preferred():\n    return getencoding()\n";

  it(
    'path_between preferred to getencoding: found, not certain; reach from getencoding: preferred, not certain; callers_of: one attributed ambiguous row',
    async () => {
      const ws = await workspace({ 'lc.py': LC });
      const client = await sdk(['--workspace', ws], 'legacy');
      await readyStatus(client);
      const preferred = await idOf(client, 'preferred', 'lc.py');
      const getencoding = await idOf(client, 'getencoding', 'lc.py');

      const point = resultIn(
        await call(client, 'path_between', { from: preferred.id, to: getencoding.id }),
      );
      expect(point).toMatchObject({ found: true, verdict: 'found' });
      const paths = Array.isArray(point['paths']) ? point['paths'].filter(isRecord) : [];
      expect(paths.map((p) => p['certain'])).toEqual([false]);

      const reach = resultIn(
        await call(client, 'path_between', {
          from: getencoding.id,
          layers: ['calls'],
          view: 'rows',
        }),
      );
      const rows = Array.isArray(reach['rows']) ? reach['rows'].filter(isRecord) : [];
      expect(rows.find((r) => r['id'] === preferred.id)).toMatchObject({
        label: 'METHOD',
        certain: false,
      });

      const callers = await call(client, 'callers_of', { target: getencoding.fqn });
      expect(resultIn(callers)).toMatchObject({ total: 1, attributed: 1 });
      expect(rowsIn(callers).map((r) => [r['resolution'], r['attributed']])).toStrictEqual([
        ['ambiguous', true],
      ]);
    },
    SPAWNED_MS,
  );
});
