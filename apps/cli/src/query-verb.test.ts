// `cpg query "<cypher>"` (U5.2.1): "uses RO_QUERY; rows on stdout (formatTable with alignment asserted
// via indexOf) or --format=json; `-- N row(s) in X ms` on stderr; a write clause is refused
// server-side and surfaces as engine-rejected exit 1; a missing graph key errors, never created".
// C-CLI: the CLI reaches FalkorDB only through CpgEngine (connect readOnly, then read); I-12 a
// malformed flag is exit 2 with no connection attempted; I-18 the CLI maps the engine's classified
// failure, never a store error's text. formatCell/formatTable expectations are 27361a3's
// packages/cli/test/unit/query-cmd.test.ts, verbatim.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EngineError,
  type CpgEngine,
  type EngineConfig,
  type EngineFailure,
  type QueryResult,
  type StoreTarget,
} from '@cpg/engine';
import { afterEach, describe, expect, it } from 'vitest';
import { captureIo } from './io';
import { formatCell, formatTable, parseTimeoutMs, queryStatusLine } from './query';
import { EXIT, run } from './run';

const manifest = { bin: 'cpg', version: '9.8.7' };
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

async function workspace(file?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-query-'));
  roots.push(root);
  await mkdir(join(root, '.git'));
  if (file !== undefined) await writeFile(join(root, 'cpg.config.yaml'), file);
  return root;
}

const RESULT: QueryResult = {
  columns: ['label', 'count'],
  rows: [
    { label: 'FILE', count: 12 },
    { label: 'DIRECTORY', count: 3 },
  ],
  rowCount: 2,
  elapsedMs: 4.26,
};

function fakeEngine(
  o: { result?: QueryResult; readFails?: EngineFailure; connectFails?: unknown } = {},
) {
  const log: string[] = [];
  const connects: { target: StoreTarget; readOnly: boolean }[] = [];
  const reads: { cypher: string; timeoutMs: number }[] = [];
  const engine: CpgEngine = {
    identity: { name: 'fake', version: '0', languages: [] },
    connect: (target, opts) => {
      connects.push({ target, readOnly: opts.readOnly });
      log.push('connect');
      if (o.connectFails !== undefined) return Promise.reject(o.connectFails);
      return Promise.resolve({ target, close: () => Promise.resolve(void log.push('close')) });
    },
    read: (_session, cypher, timeoutMs) => {
      log.push('read');
      reads.push({ cypher, timeoutMs });
      if (o.readFails !== undefined) return Promise.reject(new EngineError(o.readFails));
      return Promise.resolve(o.result ?? RESULT);
    },
    index: () => Promise.reject(new Error('cpg query never indexes')),
    verify: () => Promise.reject(new Error('cpg query never verifies')),
    inspect: () => Promise.reject(new Error('cpg query never inspects')),
    watch: () => Promise.reject(new Error('cpg query never watches')),
    doctor: () => Promise.reject(new Error('cpg query never runs doctor')),
    schema: () => {
      throw new Error('cpg query never reads the schema');
    },
  };
  return { engine, log, connects, reads };
}

async function cli(
  argv: string[],
  engine: CpgEngine,
  o: { cwd?: string; configs?: EngineConfig[] } = {},
) {
  const io = captureIo();
  const code = await run(argv, io, {
    manifest,
    createEngine: (config) => {
      o.configs?.push(config);
      return engine;
    },
    ...(o.cwd !== undefined && { cwd: o.cwd }),
  });
  return { code, stdout: io.stdout, stderr: io.stderr };
}

describe('formatCell', () => {
  it('renders null and undefined as an empty string', () => {
    expect(formatCell(null)).toBe('');
    expect(formatCell(undefined)).toBe('');
  });

  it('renders an object cell as JSON', () => {
    expect(formatCell({ a: 1 })).toBe('{"a":1}');
  });

  it('renders scalars via String()', () => {
    expect(formatCell(42)).toBe('42');
    expect(formatCell('x')).toBe('x');
    expect(formatCell(false)).toBe('false');
    expect(formatCell(12n)).toBe('12');
    expect(formatCell(() => 1)).toBe('[function]');
    expect(formatCell(Symbol('s'))).toBe('[symbol]');
  });
});

describe('formatTable', () => {
  it('renders (0 rows) for an empty result', () => {
    expect(formatTable([])).toBe('(0 rows)');
  });

  it('column-aligns a fixed row set, including a null and an object cell', () => {
    const table = formatTable([
      { label: 'METHOD', count: 12, meta: null },
      { label: 'MODULE', count: 3, meta: { extra: true } },
    ]);
    const lines = table.split('\n').map((l) => l.trimEnd());
    expect(lines[0]).toBe('label   count  meta');
    expect(lines[1]).toBe('METHOD  12');
    expect(lines[2]).toBe('MODULE  3      {"extra":true}');
    // Every line lines up on the same column start: the whole point of a table.
    expect(lines[1]?.indexOf('12')).toBe(lines[2]?.indexOf('3'));
  });

  it('given columns, prints them in that order, a key missing from a row as an empty cell', () => {
    const lines = formatTable([{ b: 1 }, { a: 'xyz', b: 22 }], ['a', 'b'])
      .split('\n')
      .map((l) => l.trimEnd());
    expect(lines).toEqual(['a    b', '     1', 'xyz  22']);
    expect(lines[1]?.indexOf('1')).toBe(lines[2]?.indexOf('22'));
  });
});

describe('the small helpers', () => {
  it('the status line is `-- <n> row(s) in <ms to one decimal> ms`', () => {
    expect(queryStatusLine(RESULT)).toBe('-- 2 row(s) in 4.3 ms');
  });

  it.each([
    ['250', 250],
    ['1', 1],
    ['0', undefined],
    ['-5', undefined],
    ['1.5', undefined],
    ['abc', undefined],
    ['', undefined],
    ['99999999999999999999', undefined],
  ])('--timeout %j -> %s', (raw, ms) => {
    expect(parseTimeoutMs(raw)).toBe(ms);
  });
});

describe('cpg query: usage (exit 2, no connection; I-12)', () => {
  it.each([
    ['no cypher', ['query']],
    ['an empty cypher', ['query', '  ']],
    ['two positionals', ['query', 'MATCH (n) RETURN n', 'extra']],
    ['a malformed --port', ['query', 'MATCH (n) RETURN n', '--port', 'nope']],
    ['a malformed --timeout', ['query', 'RETURN 1', '--timeout', '0']],
    ['an unknown --format', ['query', 'RETURN 1', '--format', 'csv']],
  ])('%s', async (_name, argv) => {
    const f = fakeEngine();
    const r = await cli(argv, f.engine, { cwd: await workspace() });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(f.connects).toEqual([]);
  });

  it('a malformed --port names the flag', async () => {
    const r = await cli(['query', 'RETURN 1', '--port', 'nope'], fakeEngine().engine);
    expect(r.stderr.join('\n')).toContain('--port must be an integer');
  });
});

describe('cpg query: the read', () => {
  it('one READ-ONLY session on the resolved target, read with the cypher and the default budget, closed', async () => {
    const f = fakeEngine();
    const configs: EngineConfig[] = [];
    const cwd = await workspace();
    const r = await cli(
      ['query', 'MATCH (n) RETURN n', '--host', 'db', '--port', '7100', '--graph', 'g'],
      f.engine,
      {
        cwd,
        configs,
      },
    );
    expect(r.code).toBe(EXIT.OK);
    expect(f.connects).toEqual([
      { target: { host: 'db', port: 7100, graph: 'g' }, readOnly: true },
    ]);
    expect(f.reads).toEqual([{ cypher: 'MATCH (n) RETURN n', timeoutMs: 30000 }]);
    expect(f.log).toEqual(['connect', 'read', 'close']);
    expect(configs).toEqual([
      {
        version: '9.8.7',
        tiers: { cfg: true },
        consumers: { inspect: false, store: 'falkor', vscode: false },
        store: { mode: 'remote', queryTimeoutMs: 30000, maxRowsPerFile: 400000 },
      },
    ]);
  });

  it('--timeout is the budget read gets', async () => {
    const f = fakeEngine();
    await cli(['query', 'RETURN 1', '--timeout', '250'], f.engine, { cwd: await workspace() });
    expect(f.reads[0]?.timeoutMs).toBe(250);
  });

  it("the config file's store settings reach the engine and the target", async () => {
    const f = fakeEngine();
    const configs: EngineConfig[] = [];
    const cwd = await workspace(
      'version: 1\nstore: { falkor: { host: fh, port: 7200, graph: fg, mode: docker } }\n',
    );
    await cli(['query', 'RETURN 1'], f.engine, { cwd, configs });
    expect(f.connects[0]?.target).toEqual({ host: 'fh', port: 7200, graph: 'fg' });
    expect(configs[0]?.store).toEqual({
      mode: 'docker',
      queryTimeoutMs: 30000,
      maxRowsPerFile: 400000,
    });
  });

  it('text: the aligned table on stdout, the row-count line on stderr', async () => {
    const r = await cli(['query', 'RETURN 1'], fakeEngine().engine, { cwd: await workspace() });
    expect(r.stdout).toEqual([formatTable(RESULT.rows, RESULT.columns)]);
    const lines = (r.stdout[0] ?? '').split('\n');
    expect(lines[0]?.trimEnd()).toBe('label      count');
    expect(lines[1]?.indexOf('12')).toBe(lines[2]?.indexOf('3'));
    expect(r.stderr).toEqual(['-- 2 row(s) in 4.3 ms']);
  });

  it('no rows: (0 rows) on stdout, `-- 0 row(s)` on stderr', async () => {
    const r = await cli(
      ['query', 'MATCH (n:NOPE) RETURN n'],
      fakeEngine({ result: { columns: [], rows: [], rowCount: 0, elapsedMs: 1 } }).engine,
      { cwd: await workspace() },
    );
    expect([r.code, r.stdout, r.stderr]).toEqual([
      EXIT.OK,
      ['(0 rows)'],
      ['-- 0 row(s) in 1.0 ms'],
    ]);
  });

  it('--format=json: exactly one cpg.query.result document on stdout (I-8)', async () => {
    const r = await cli(['query', 'RETURN 1', '--format', 'json'], fakeEngine().engine, {
      cwd: await workspace(),
    });
    expect(r.stdout).toHaveLength(1);
    expect(JSON.parse(r.stdout[0] ?? '')).toEqual({
      v: 1,
      kind: 'cpg.query.result',
      tool: 'cpg@9.8.7',
      producedAt: new Date(0).toISOString(),
      body: RESULT,
    });
    expect(r.stderr).toEqual(['-- 2 row(s) in 4.3 ms']);
  });
});

describe('cpg query: failures (exit 1, the engine classified them; I-18)', () => {
  it('a write clause refused server-side: engine-rejected, exit 1, the session closed', async () => {
    const f = fakeEngine({
      readFails: {
        kind: 'engine-rejected',
        message: 'RO_QUERY refuses a write',
        query: 'CREATE (:X)',
      },
    });
    const r = await cli(['query', 'CREATE (:X)'], f.engine, { cwd: await workspace() });
    expect(r).toEqual({ code: EXIT.FAILED, stdout: [], stderr: ['cpg: RO_QUERY refuses a write'] });
    expect(f.log).toEqual(['connect', 'read', 'close']);
  });

  it('a timeout: engine-timeout, exit 1', async () => {
    const f = fakeEngine({
      readFails: {
        kind: 'engine-timeout',
        budgetMs: 5,
        elapsedMs: 6,
        message: 'past its 5 ms budget',
      },
    });
    const r = await cli(['query', 'RETURN 1', '--timeout', '5'], f.engine, {
      cwd: await workspace(),
    });
    expect([r.code, r.stderr]).toEqual([EXIT.FAILED, ['cpg: past its 5 ms budget']]);
  });

  it('a missing graph key fails the read-only connect: engine-unavailable, exit 1, nothing read', async () => {
    const f = fakeEngine({
      connectFails: new EngineError({
        kind: 'engine-unavailable',
        endpoint: '127.0.0.1:6382/cpg',
        message: "cannot open FalkorDB at 127.0.0.1:6382/cpg: graph key 'cpg' does not exist",
      }),
    });
    const r = await cli(['query', 'RETURN 1'], f.engine, { cwd: await workspace() });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stderr).toEqual([
      "cpg: cannot open FalkorDB at 127.0.0.1:6382/cpg: graph key 'cpg' does not exist",
    ]);
    expect(f.reads).toEqual([]);
  });

  it('a connect that throws a plain error is still engine-unavailable naming the endpoint', async () => {
    const f = fakeEngine({ connectFails: new Error('ECONNREFUSED') });
    const r = await cli(['query', 'RETURN 1'], f.engine, { cwd: await workspace() });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stderr.join('\n')).toContain('127.0.0.1:6382/cpg');
  });
});
