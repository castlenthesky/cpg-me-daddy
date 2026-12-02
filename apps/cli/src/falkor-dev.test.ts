// `cpg query` and `cpg doctor` end to end on a real FalkorDB (sprint 82, controller decision 199a;
// U5.2.1 acceptance, BMO-34): run() with the real createEngine against cpg-dev, 127.0.0.1:6382. The
// CLI's query path cannot run on the 6381 harness: openCpgStore refuses that port (C-STORE, C-CLI
// I-16), so this suite needs cpg-dev and runs only when THIS checkout's `bun run db:dev:up` started
// it: the record it wrote (node_modules/.cache/cpg/falkordb-dev.json) must match GET cpg:dev:instance
// over 6382, else the suite is skipped (nothing else is ever dialled; 6379 never), or fails when
// CPG_DEV_FALKORDB_REQUIRED is 1, as the CI falkordb job sets it (sprint 83, controller decision
// 200c). Each graph key it touches is `cpg_e2e_<hex>`, made by the suite, and deleted after it.
//
// Acceptance: "`cpg query "<cypher>"` uses RO_QUERY; rows on stdout (formatTable with alignment
// asserted via indexOf) or --format=json; `-- N row(s) in X ms` on stderr; a write clause is refused
// server-side and surfaces as engine-rejected exit 1; a missing graph key errors, never created" and
// "`cpg doctor` checks: node version, docker present, dev instance reachable, graph key exists,
// schema_version matches, grammar dir resolvable; every failing check has a remedy an INSTALLED user
// can act on (never 'run bun run x')". The failure kinds are read from the engine's own EngineError
// (engineFailureOf), never from stderr text (I-18).

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createEngine, engineFailureOf, type CpgEngine, type EngineConfig } from '@cpg/engine';
import { CPG_SCHEMA } from '@cpg/model';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { captureIo } from './io';
import { run } from './run';

const HOST = '127.0.0.1';
const PORT = 6382;
const KEY_PREFIX = 'cpg_e2e_';
/** The image cpg pins (docker/falkordb.dev.yml; @cpg/falkordb-service's DEFAULT_DOCKER_IMAGE). */
const PINNED_IMAGE = 'falkordb/falkordb:v4.20.4';
const manifest = { bin: 'cpg', version: '9.8.7' };

/** The checkout's root: the nearest directory above this file holding bun.lock. */
function repoRoot(): string {
  let dir = __dirname;
  while (!existsSync(join(dir, 'bun.lock')) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

function recordedDevNonce(): string | undefined {
  const file = join(repoRoot(), 'node_modules/.cache/cpg/falkordb-dev.json');
  if (!existsSync(file)) return undefined;
  const record: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof record !== 'object' || record === null) return undefined;
  const [nonce, host, port] = ['nonce', 'host', 'port'].map((k) => Reflect.get(record, k));
  return host === HOST && port === PORT && typeof nonce === 'string' ? nonce : undefined;
}

// GET cpg:dev:instance on 6382 in a child (synchronous, so describe.skipIf can use it).
const PROBE = `
const s = require('node:net').connect({ host: '${HOST}', port: ${PORT} });
let b = Buffer.alloc(0);
const done = (code) => { s.destroy(); process.exit(code); };
s.setTimeout(1000, () => done(1));
s.on('error', () => done(1));
s.on('connect', () => s.write('*2\\r\\n$3\\r\\nGET\\r\\n$16\\r\\ncpg:dev:instance\\r\\n'));
s.on('data', (c) => {
  b = Buffer.concat([b, c]);
  const end = b.indexOf('\\r\\n');
  if (end === -1) return;
  const len = Number(b.toString('utf8', 1, end));
  if (b[0] !== 36 || len < 0) done(1);
  if (b.length < end + 2 + len) return;
  process.stdout.write(b.toString('utf8', end + 2, end + 2 + len));
  done(0);
});
`;

interface ProbeAnswer {
  readonly status: number | null;
  readonly stdout: string;
}

function probeDev(): ProbeAnswer {
  return spawnSync(process.execPath, ['-e', PROBE], { encoding: 'utf8', timeout: 5000 });
}

/**
 * Whether this suite runs: this checkout's record names 127.0.0.1:6382 and GET cpg:dev:instance
 * there answers its nonce (nothing is dialled without a record). Otherwise false, the suite
 * skipped; but when CPG_DEV_FALKORDB_REQUIRED is '1' (the CI falkordb job, sprint 83, controller
 * decision 200c) an error naming why, so the suite fails instead. Only '1' means required.
 */
function devAvailable(
  env: Readonly<Record<string, string | undefined>> = process.env,
  // A reader, not a value: an explicit undefined argument would take a value parameter's default.
  readNonce: () => string | undefined = recordedDevNonce,
  probe: () => ProbeAnswer = probeDev,
): boolean {
  const nonce = readNonce();
  const refuse = (why: string): false => {
    if (env['CPG_DEV_FALKORDB_REQUIRED'] === '1') {
      throw new Error(`CPG_DEV_FALKORDB_REQUIRED is 1, but ${why}`);
    }
    return false;
  };
  if (nonce === undefined) return refuse('this checkout has no cpg-dev record for 127.0.0.1:6382');
  const answer = probe();
  if (answer.status !== 0) return refuse('GET cpg:dev:instance on 127.0.0.1:6382 did not answer');
  if (answer.stdout !== nonce) {
    return refuse('the instance on 127.0.0.1:6382 is not the one this checkout started');
  }
  return true;
}

/** One RESP reply at `at`: [value, next offset], or undefined while it is incomplete. */
function parseReply(buf: Buffer, at: number): [unknown, number] | undefined {
  const end = buf.indexOf('\r\n', at);
  if (end === -1) return undefined;
  const type = buf.toString('utf8', at, at + 1);
  const head = buf.toString('utf8', at + 1, end);
  if (type === '$') {
    const len = Number(head);
    if (len < 0) return [null, end + 2];
    if (buf.length < end + 4 + len) return undefined;
    return [buf.toString('utf8', end + 2, end + 2 + len), end + 4 + len];
  }
  if (type === '*') {
    const items: unknown[] = [];
    let next = end + 2;
    for (let i = 0; i < Number(head); i++) {
      const item = parseReply(buf, next);
      if (item === undefined) return undefined;
      [, next] = item;
      items.push(item[0]);
    }
    return [items, next];
  }
  if (type === ':') return [Number(head), end + 2];
  return [type === '-' ? new Error(head) : head, end + 2];
}

/** One command on 6382 over raw RESP, only ever on a key this suite made. */
function resp(command: string, key: string, ...rest: string[]): Promise<unknown> {
  if (!key.startsWith(KEY_PREFIX)) throw new Error(`refusing to touch ${key}`);
  const args = [command, key, ...rest];
  const wire = `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;
  return new Promise((resolve, reject) => {
    const socket = connect({ host: HOST, port: PORT });
    let buf = Buffer.alloc(0);
    socket.setTimeout(5000, () => {
      socket.destroy();
      reject(new Error(`${command} ${key}: no reply`));
    });
    socket.on('error', reject);
    socket.on('connect', () => socket.write(wire));
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const reply = parseReply(buf, 0);
      if (reply === undefined) return;
      socket.destroy();
      if (reply[0] instanceof Error) reject(reply[0]);
      else resolve(reply[0]);
    });
  });
}

/** The keys one test made, deleted after it (the suite's indexed key is deleted after all). */
const keys: string[] = [];
const roots: string[] = [];
const freshKey = (): string => `${KEY_PREFIX}${randomBytes(6).toString('hex')}`;
function newKey(): string {
  const key = freshKey();
  keys.push(key);
  return key;
}
async function dropKey(key: string): Promise<void> {
  if ((await resp('EXISTS', key)) === 1) await resp('GRAPH.DELETE', key);
}

/** pkg/a.py, b.py and c.ts under a .git-bounded root (no stray cpg.config.yaml is read). */
async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-falkor-dev-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  await mkdir(join(root, 'pkg'));
  await writeFile(join(root, 'pkg', 'a.py'), 'def f():\n    return 1\n');
  await writeFile(join(root, 'b.py'), 'from pkg.a import f\n\nf()\n');
  await writeFile(join(root, 'c.ts'), 'export const x = 1;\n');
  return root;
}

interface Ran {
  readonly code: number;
  /** stdout's lines. */
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  /** engineFailureOf of every error connect or read threw, in order. */
  readonly failures: readonly (string | undefined)[];
}

/** run() with the real engine; connect and read record the failure kind they throw. */
async function cli(
  argv: readonly string[],
  cwd: string,
  over: { readonly runtimeDir?: string; readonly nodeVersion?: string } = {},
): Promise<Ran> {
  const io = captureIo();
  const failures: (string | undefined)[] = [];
  const record = (error: unknown): never => {
    failures.push(engineFailureOf(error)?.kind);
    throw error;
  };
  const wrap = (engine: CpgEngine): CpgEngine => ({
    ...engine,
    connect: (target, options) => engine.connect(target, options).catch(record),
    read: (session, cypher, timeoutMs) => engine.read(session, cypher, timeoutMs).catch(record),
  });
  const code = await run(argv, io, {
    manifest,
    cwd,
    createEngine: (config: EngineConfig) =>
      wrap(
        createEngine(
          over.runtimeDir === undefined ? config : { ...config, runtimeDir: over.runtimeDir },
        ),
      ),
    doctorEnv: { nodeVersion: over.nodeVersion ?? process.versions.node },
  });
  // the table is one io.out call: compare it line by line
  return { code, stdout: io.stdout.flatMap((out) => out.split('\n')), stderr: io.stderr, failures };
}

const at = (graph: string): string[] => ['--port', String(PORT), '--graph', graph];
const ROW_COUNT = /^-- (\d+) row\(s\) in \d+\.\d ms$/;
const REPO_SCRIPT = /\bbun\b|\bnpm\b|\bnpx\b|tools\//;

// Sprint 83 (controller decision 200c): the CI falkordb job starts cpg-dev and sets
// CPG_DEV_FALKORDB_REQUIRED=1, so a missing or foreign instance fails this suite there. These need
// no FalkorDB; their probe is a stand-in that records whether it was asked.
describe('the cpg-dev suite runs, skips or, when required, fails (no FalkorDB needed)', () => {
  const asked: string[] = [];
  const answers =
    (status: number | null, stdout: string): (() => ProbeAnswer) =>
    () => {
      asked.push(stdout);
      return { status, stdout };
    };

  it('runs only when the instance answers the recorded nonce, required or not', () => {
    for (const env of [{}, { CPG_DEV_FALKORDB_REQUIRED: '1' }]) {
      expect(devAvailable(env, () => 'n1', answers(0, 'n1'))).toBe(true);
    }
  });

  it('skips when not required: no record (nothing dialled), no answer, another nonce', () => {
    for (const value of [undefined, '0', '', 'true', 'yes']) {
      const env = { CPG_DEV_FALKORDB_REQUIRED: value };
      asked.length = 0;
      expect([
        devAvailable(env, () => undefined, answers(0, 'unasked')),
        devAvailable(env, () => 'n1', answers(1, '')),
        devAvailable(env, () => 'n1', answers(null, 'n1')),
        devAvailable(env, () => 'n1', answers(0, 'n2')),
      ]).toEqual([false, false, false, false]);
      expect(asked).toEqual(['', 'n1', 'n2']);
    }
  });

  it('throws, naming why, where it would skip when CPG_DEV_FALKORDB_REQUIRED is 1', () => {
    const env = { CPG_DEV_FALKORDB_REQUIRED: '1' };
    expect(() => devAvailable(env, () => undefined, answers(0, 'n1'))).toThrow(
      'CPG_DEV_FALKORDB_REQUIRED is 1, but this checkout has no cpg-dev record for 127.0.0.1:6382',
    );
    expect(() => devAvailable(env, () => 'n1', answers(1, ''))).toThrow(
      'GET cpg:dev:instance on 127.0.0.1:6382 did not answer',
    );
    expect(() => devAvailable(env, () => 'n1', answers(0, 'n2'))).toThrow(
      'the instance on 127.0.0.1:6382 is not the one this checkout started',
    );
  });
});

describe.skipIf(!devAvailable())('cpg query and cpg doctor on cpg-dev (127.0.0.1:6382)', () => {
  let ws = '';
  let graph = '';
  const query = (cypher: string, ...flags: string[]): Promise<Ran> =>
    cli(['query', ...at(graph), '--workspace', ws, ...flags, cypher], ws);
  const count = async (cypher: string): Promise<string | undefined> =>
    (await query(cypher)).stdout[1]?.trim();

  beforeAll(async () => {
    ws = await workspace();
    graph = freshKey();
    const indexed = await cli(['index', ws, '--store', 'falkor', ...at(graph)], ws);
    if (indexed.code !== 0) throw new Error(`cpg index failed: ${indexed.stderr.join('\n')}`);
  });
  afterEach(async () => {
    await Promise.all(keys.splice(0).map(dropKey));
  });
  afterAll(async () => {
    if (graph !== '') await dropKey(graph);
    await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
  });

  it('a read returns the indexed rows, each column aligned under its header (indexOf)', async () => {
    const r = await query(
      'MATCH (f:FILE) RETURN f.path AS path, f.language AS language ORDER BY path',
    );
    expect([r.code, r.failures]).toEqual([0, []]);
    const [header = '', ...rows] = r.stdout;
    const column = header.indexOf('language');
    expect([header.indexOf('path'), column > 'path'.length]).toEqual([0, true]);
    const cells = rows.map((line) => [
      line.slice(0, column).trimEnd(),
      line.slice(column).trimEnd(),
    ]);
    expect(cells).toEqual([
      ['b.py', 'python'],
      ['c.ts', 'typescript'],
      ['pkg/a.py', 'python'],
    ]);
    for (const [line, [, language]] of rows.map((l, i) => [l, cells[i] ?? []] as const)) {
      expect(line.indexOf(language ?? '?')).toBe(column);
    }
    expect(r.stderr).toHaveLength(1);
    expect(ROW_COUNT.exec(r.stderr[0] ?? '')?.[1]).toBe('3');
  });

  it('--format=json: one cpg.query.result document; the row count still on stderr', async () => {
    const r = await query(
      'MATCH (d:DIRECTORY) RETURN d.path AS path ORDER BY path',
      '--format',
      'json',
    );
    expect([r.code, r.stdout.length]).toEqual([0, 1]);
    const doc: unknown = JSON.parse(r.stdout[0] ?? '');
    expect(doc).toMatchObject({
      v: 1,
      kind: 'cpg.query.result',
      tool: 'cpg@9.8.7',
      body: { columns: ['path'], rows: [{ path: '.' }, { path: 'pkg' }], rowCount: 2 },
    });
    expect(ROW_COUNT.exec(r.stderr[0] ?? '')?.[1]).toBe('2');
  });

  it.each([
    'CREATE (n:E2E {a: 1}) RETURN n',
    'MERGE (n:E2E {a: 1})',
    'MATCH (f:FILE) SET f.e2e = 1',
    'MATCH (f:FILE) DELETE f',
    'MATCH (f:FILE) REMOVE f.path',
  ])(
    'a write clause is refused by the server: engine-rejected, exit 1, nothing written (%s)',
    async (cypher) => {
      const r = await query(cypher);
      expect([r.code, r.failures, r.stdout]).toEqual([1, ['engine-rejected'], []]);
      // FalkorDB's own refusal (pinned v4.20.4): the statement reached the server as GRAPH.RO_QUERY,
      // not a client-side keyword check
      expect(r.stderr).toEqual([
        'cpg: query: graph.RO_QUERY is to be executed only on read-only queries',
      ]);
      expect(await count('MATCH (f:FILE) RETURN count(f) AS n')).toBe('3');
      expect(await count('MATCH (n:E2E) RETURN count(n) AS n')).toBe('0');
      expect(await count('MATCH (f:FILE) WHERE f.e2e IS NOT NULL RETURN count(f) AS n')).toBe('0');
      expect(await count('MATCH (f:FILE) WHERE f.path IS NULL RETURN count(f) AS n')).toBe('0');
    },
  );

  it('a read whose string literal spells write clauses is a read: it runs', async () => {
    const r = await query("RETURN 'CREATE (n) SET n.a = 1 DELETE n' AS text", '--format', 'json');
    expect([r.code, r.failures]).toEqual([0, []]);
    expect(JSON.parse(r.stdout[0] ?? '')).toMatchObject({
      body: { rows: [{ text: 'CREATE (n) SET n.a = 1 DELETE n' }], rowCount: 1 },
    });
  });

  it('a missing graph key errors (engine-unavailable, exit 1) and is never created', async () => {
    const missing = newKey();
    const r = await cli(['query', ...at(missing), '--workspace', ws, 'RETURN 1'], ws);
    expect([r.code, r.failures, r.stdout]).toEqual([1, ['engine-unavailable'], []]);
    expect(r.stderr.join('\n')).toContain(missing);
    expect(await resp('EXISTS', missing)).toBe(0);
  });

  it('--timeout past its budget: engine-timeout, exit 1', async () => {
    const r = await query('UNWIND range(1, 5000000) AS x RETURN count(x)', '--timeout', '1');
    expect([r.code, r.failures, r.stdout]).toEqual([1, ['engine-timeout'], []]);
  });

  it('doctor on a healthy instance and an indexed key: every check passes, exit 0', async () => {
    const r = await cli(['doctor', ...at(graph), '--workspace', ws], ws);
    expect(r.stdout.map((line) => line.split(' ').slice(0, 2).join(' '))).toEqual([
      'node-version pass',
      'docker pass',
      'store-reachable pass',
      'graph-key pass',
      'schema-version pass',
      'parser pass',
    ]);
    expect([r.code, r.stderr]).toEqual([0, ['cpg: doctor: 6 checks, 0 failed']]);
    const json = await cli(['doctor', ...at(graph), '--workspace', ws, '--format', 'json'], ws);
    const doc: unknown = JSON.parse(json.stdout[0] ?? '');
    expect(doc).toMatchObject({
      kind: 'cpg.doctor.report',
      body: { checks: Array.from({ length: 6 }, () => ({ state: 'pass' })) },
    });
  });

  it('doctor: each failing check names a remedy an installed user can act on, exit 3', async () => {
    const missing = newKey();
    const stale = newKey();
    await resp(
      'GRAPH.QUERY',
      stale,
      `CREATE (:META_DATA {schema_version: ${CPG_SCHEMA.version - 1}})`,
    );
    const empty = await mkdtemp(join(tmpdir(), 'cpg-cli-no-addon-'));
    roots.push(empty);
    const runs = [
      await cli(['doctor', ...at(missing), '--workspace', ws], ws),
      await cli(['doctor', ...at(stale), '--workspace', ws], ws),
      await cli(['doctor', '--port', '1', '--workspace', ws], ws),
      await cli(['doctor', ...at(graph), '--workspace', ws], ws, { runtimeDir: empty }),
      await cli(['doctor', ...at(graph), '--workspace', ws], ws, { nodeVersion: '22.0.0' }),
    ];
    const failing = runs.map((r) =>
      r.stdout.filter((l) => / fail /.test(l)).map((l) => l.split(' ')[0]),
    );
    expect(failing).toEqual([
      ['graph-key'],
      ['schema-version'],
      ['store-reachable'],
      ['parser'],
      ['node-version'],
    ]);
    expect(runs.map((r) => r.code)).toEqual([3, 3, 3, 3, 3]);
    const remedies = runs.map((r) => r.stdout.find((l) => l.startsWith('  remedy: ')) ?? '');
    expect(remedies.map((l) => REPO_SCRIPT.test(l))).toEqual([false, false, false, false, false]);
    expect(remedies[0]).toContain('cpg index <workspace> --store falkor');
    expect(remedies[1]).toContain('cpg index <workspace> --store falkor');
    expect(runs[1]?.stdout).toContain(
      `schema-version fail schema_version ${CPG_SCHEMA.version - 1}; this cpg writes ${CPG_SCHEMA.version}`,
    );
    expect(remedies[2]).toContain(`-p 127.0.0.1:1:6379 ${PINNED_IMAGE}`);
    expect(remedies[3]).toBe(
      '  remedy: reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only',
    );
    expect(remedies[4]).toBe('  remedy: install Node.js 24 or newer (https://nodejs.org)');
    // doctor read: the missing key is still missing, the stale one still stale
    expect(await resp('EXISTS', missing)).toBe(0);
    expect(
      await resp('GRAPH.RO_QUERY', stale, 'MATCH (m:META_DATA) RETURN m.schema_version'),
    ).toEqual([['m.schema_version'], [[CPG_SCHEMA.version - 1]], expect.any(Array)]);
  });
});
