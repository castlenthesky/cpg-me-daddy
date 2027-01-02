// assertNotTestHarness + openCpgStore over a fake service: startFalkorService and defineFalkorConfig
// (@cpg/falkordb-service) and bootstrapSchema (bootstrap.ts) are mocked, so no socket is ever
// opened. Expectations from 27361a3 packages/engine/test/unit/store/open.test.ts (harness refusal,
// injected connection, close on a failed bootstrap) and the U5.1.2 brief (RETURN 1, readOnly).

import {
  startFalkorService,
  type FalkorService,
  type FalkorServiceDeps,
} from '@cpg/falkordb-service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storeErrorCode } from '../error';
import { bootstrapSchema } from './bootstrap';
import { assertNotTestHarness, openCpgStore } from './open';
import type { BootstrapReport, CpgStoreConfig } from './types';

vi.mock('@cpg/falkordb-service', () => ({
  defineFalkorConfig: vi.fn<(input: unknown) => unknown>((input) => ({ resolved: input })),
  startFalkorService: vi.fn<() => void>(),
}));
vi.mock('./bootstrap', () => ({
  bootstrapSchema: vi.fn<() => void>(),
  readSchemaVersion: vi.fn<() => void>(),
}));
vi.mock('./cypher', () => ({
  createCypherPlanner: vi.fn<() => unknown>(() => ({ allowedLabels: [], allowedEdgeTypes: [] })),
  DEFAULT_MAX_ROWS_PER_STATEMENT: 400_000, // the real constant
  // F1 (post-implementation): the real constant, which open() now reads for the default planner.
  DEFAULT_FILESYSTEM_CHUNK_ROWS: 5000,
  FILE_CODE_SEQ: 'code_seq',
  FILE_CODE_REVISION: 'code_revision_id',
  WHOLE_GRAPH_CONFIRM: 'I_AM_DROPPING_THE_ENTIRE_GRAPH',
}));

const REPORT: BootstrapReport = {
  indexesCreated: ['FILE(path)'],
  indexesExisting: [],
  constraintsCreated: ['UNIQUE SYMBOL(fqn)'],
  constraintsExisting: [],
  schemaVersion: { expected: 1, found: undefined, action: 'created' },
  tiers: { expected: ['cfg'], found: undefined },
};

const config: CpgStoreConfig = {
  mode: 'remote',
  host: '127.0.0.1',
  port: 6382,
  graph: 'cpg',
  queryTimeoutMs: 1500,
  maxRowsPerFile: 70,
};

interface FakeService {
  readonly service: FalkorService;
  readonly events: string[];
  readonly queries: { cypher: string; params: unknown; opts: unknown }[];
}

/**
 * A service whose client answers GRAPH.CONFIG GET with `cap` (BMO-203: openCpgStore's store reads
 * RESULTSET_SIZE at open) and any other raw command with 'OK'; each raw call is the event
 * `raw <args>`.
 */
function fakeService(
  graphs: readonly string[] = ['cpg'],
  cap: unknown = ['RESULTSET_SIZE', 10_000],
): FakeService {
  const events: string[] = [];
  const queries: FakeService['queries'] = [];
  const client = {
    graphName: 'cpg',
    async query(cypher: string, params: unknown, opts: unknown) {
      queries.push({ cypher, params, opts });
      events.push(`query ${cypher}`);
      return { data: [], wallMs: 0, serverMs: 0, meta: [], columns: [] };
    },
    async roQuery() {
      events.push('roQuery');
      return { data: [], wallMs: 0, serverMs: 0, meta: [], columns: [] };
    },
    async raw(args: readonly string[]) {
      events.push(`raw ${args.join(' ')}`);
      return args[0] === 'GRAPH.CONFIG' ? cap : 'OK';
    },
    async listGraphs() {
      events.push('listGraphs');
      return [...graphs];
    },
    async dropGraph() {
      events.push('dropGraph');
    },
    async close() {
      events.push('client.close');
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fake service: only client, endpoint and close are read
  const service = {
    config: {},
    client,
    graph: {},
    admin: {},
    endpoint: { host: '127.0.0.1', port: 50_123 },
    async close() {
      events.push('service.close');
    },
  } as unknown as FalkorService;
  return { service, events, queries };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(bootstrapSchema).mockResolvedValue(REPORT);
});

describe('assertNotTestHarness', () => {
  it('refuses the harness port, pointing at the cpg-dev instance', () => {
    expect(() => assertNotTestHarness({ ...config, port: 6381 })).toThrow(
      /integration test harness.*6382/s,
    );
  });

  it('refuses a cpg_test_-prefixed graph regardless of port', () => {
    expect(() => assertNotTestHarness({ ...config, graph: 'cpg_test_whatever' })).toThrow(
      /reserved for the integration test harness/,
    );
  });

  // Sprint 89h (owner decision 268): every lane's harness port is refused, not only the default;
  // the ports between and around them (6382 is cpg-dev, the default store) stay open.
  it.each([6381, 6383, 6384, 6385])(
    'refuses harness port %i by name, pointing at cpg-dev',
    (port) => {
      expect(() => assertNotTestHarness({ ...config, port })).toThrow(
        `Refusing to open a store on port ${port}: that is the integration test harness ` +
          '(docker/falkordb.yml), not a database for real data. Use the cpg-owned dev instance ' +
          'instead (`bun run db:dev:up`, port 6382).',
      );
    },
  );

  it('allows the ports around the harness ports: 6379, 6380, 6382, 6386', () => {
    for (const port of [6379, 6380, 6382, 6386]) {
      expect(() => assertNotTestHarness({ ...config, port })).not.toThrow();
    }
  });

  it('allows a normal dev target', () => {
    expect(() => assertNotTestHarness(config)).not.toThrow();
    expect(() => assertNotTestHarness({ ...config, graph: 'my_cpg_test_' })).not.toThrow();
  });
});

describe('openCpgStore', () => {
  it('refuses the harness before ever starting a server', async () => {
    await expect(openCpgStore({ ...config, port: 6381 })).rejects.toThrow(
      /integration test harness/,
    );
    await expect(openCpgStore({ ...config, graph: 'cpg_test_x' })).rejects.toThrow(/reserved/);
    expect(vi.mocked(startFalkorService)).not.toHaveBeenCalled();
  });

  it('refuses every harness port before ever starting a server', async () => {
    for (const port of [6383, 6384, 6385]) {
      // oxlint-disable-next-line no-await-in-loop -- each refusal is checked on its own
      await expect(openCpgStore({ ...config, port })).rejects.toThrow(
        `Refusing to open a store on port ${port}: that is the integration test harness`,
      );
    }
    expect(vi.mocked(startFalkorService)).not.toHaveBeenCalled();
  });

  it("gives the store the config's maxRowsPerFile as the rows one statement may carry (issue 113)", async () => {
    vi.mocked(startFalkorService).mockResolvedValue(fakeService().service);
    const { store } = await openCpgStore(config);
    expect(store.capabilities.maxRowsPerStatement).toBe(70);
  });

  it('starts the service with the cpg config and the injected deps', async () => {
    const fake = fakeService();
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const deps = { connect: vi.fn<NonNullable<FalkorServiceDeps['connect']>>() };
    await openCpgStore(config, { deps });
    const [resolved, passedDeps] = vi.mocked(startFalkorService).mock.calls[0] ?? [];
    expect(resolved).toEqual({
      resolved: {
        branding: expect.objectContaining({ productName: 'cpg' }) as unknown,
        connection: {
          host: '127.0.0.1',
          port: 6382,
          graph: 'cpg',
          queryTimeoutMs: 1500,
          writeSocketTimeoutMs: 3000,
        },
        server: { mode: 'remote' },
      },
    });
    expect(passedDeps).toBe(deps);
  });

  it('materialises the key with RETURN 1 through query(), then bootstraps, by default', async () => {
    const fake = fakeService();
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const opened = await openCpgStore(config);
    expect(fake.queries).toEqual([{ cypher: 'RETURN 1', params: {}, opts: { timeoutMs: 1500 } }]);
    expect(vi.mocked(bootstrapSchema)).toHaveBeenCalledTimes(1);
    const [client, bootstrapOptions] = vi.mocked(bootstrapSchema).mock.calls[0] ?? [];
    expect(client?.graphName).toBe('cpg');
    expect(bootstrapOptions).toEqual({ timeoutMs: 1500 });
    expect(opened.bootstrapReport).toBe(REPORT);
    expect(opened.endpoint).toEqual({ host: '127.0.0.1', port: 50_123 });
    expect(fake.events.indexOf('query RETURN 1')).toBe(0);
  });

  it('passes bootstrapOptions through, over the default timeout', async () => {
    vi.mocked(startFalkorService).mockResolvedValue(fakeService().service);
    await openCpgStore(config, { bootstrapOptions: { timeoutMs: 9, engineVersion: '1.2.3' } });
    expect(vi.mocked(bootstrapSchema).mock.calls[0]?.[1]).toEqual({
      timeoutMs: 9,
      engineVersion: '1.2.3',
    });
  });

  it('skips bootstrap when asked, still materialising the key', async () => {
    const fake = fakeService();
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const opened = await openCpgStore(config, { bootstrap: false });
    expect(vi.mocked(bootstrapSchema)).not.toHaveBeenCalled();
    expect(opened.bootstrapReport).toBeUndefined();
    expect(fake.queries.map((q) => q.cypher)).toEqual(['RETURN 1']);
  });

  it('returns an open store whose client is the service client; close() closes the whole service once', async () => {
    const fake = fakeService();
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const opened = await openCpgStore(config, { bootstrap: false });
    expect(opened.store.graphName).toBe('cpg');
    await opened.store.read('RETURN 2');
    await opened.close();
    await opened.close();
    expect(fake.events.filter((e) => e.endsWith('close'))).toEqual(['service.close']);
    expect(fake.events).toContain('roQuery');
  });

  it('the store client delegates raw, listGraphs and dropGraph to the service client', async () => {
    const fake = fakeService();
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    await openCpgStore(config);
    const client = vi.mocked(bootstrapSchema).mock.calls[0]?.[0];
    expect(await client?.raw(['GRAPH.CONSTRAINT', 'LIST'])).toBe('OK');
    expect(await client?.listGraphs()).toEqual(['cpg']);
    await client?.dropGraph();
    expect(fake.events.slice(-3)).toEqual(['raw GRAPH.CONSTRAINT LIST', 'listGraphs', 'dropGraph']);
  });

  it('readOnly: no RETURN 1 and no bootstrap; the key must already exist', async () => {
    const fake = fakeService(['other', 'cpg']);
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const opened = await openCpgStore(config, { readOnly: true });
    expect(fake.queries).toEqual([]);
    expect(vi.mocked(bootstrapSchema)).not.toHaveBeenCalled();
    expect(opened.bootstrapReport).toBeUndefined();
    // BMO-203 (C-STORE INV-31): the store's open() reads the reply cap, a read like any other.
    expect(fake.events).toEqual(['listGraphs', 'raw GRAPH.CONFIG GET RESULTSET_SIZE']);
  });

  it('a server whose reply cap is 0: the store refuses to open (BACKEND), and the service is closed', async () => {
    const fake = fakeService(['cpg'], ['RESULTSET_SIZE', 0]);
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const error = await openCpgStore(config, { readOnly: true }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('BACKEND');
    expect(String(error)).toContain("FalkorDB's RESULTSET_SIZE is 0");
    expect(fake.events).toEqual([
      'listGraphs',
      'raw GRAPH.CONFIG GET RESULTSET_SIZE',
      'service.close',
    ]);
  });

  it('readOnly on a missing key: StoreError BACKEND naming key and endpoint, never created, service closed', async () => {
    const fake = fakeService(['other']);
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const error = await openCpgStore(config, { readOnly: true }).catch((e: unknown) => e);
    expect(storeErrorCode(error)).toBe('BACKEND');
    expect(String(error)).toContain('"cpg"');
    expect(String(error)).toContain('127.0.0.1:50123');
    expect(fake.queries).toEqual([]);
    expect(fake.events).toEqual(['listGraphs', 'service.close']);
  });

  it('closes the service if bootstrap throws, rather than leaking it', async () => {
    const fake = fakeService();
    vi.mocked(startFalkorService).mockResolvedValue(fake.service);
    const failure = new Error('constraint FAILED');
    vi.mocked(bootstrapSchema).mockRejectedValue(failure);
    await expect(openCpgStore(config)).rejects.toBe(failure);
    expect(fake.events.at(-1)).toBe('service.close');
  });

  it('propagates a start failure untouched (nothing to close)', async () => {
    const failure = new Error('remote_unreachable');
    vi.mocked(startFalkorService).mockRejectedValue(failure);
    await expect(openCpgStore(config)).rejects.toBe(failure);
  });
});
