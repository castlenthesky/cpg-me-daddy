// GraphService and AdminService over a fake client (27361a3 services/{graph,admin}.ts). The two
// GRAPH.CONFIG reply shapes come from the archive's doc comment (v4.20.4 nested, older flat).

import { describe, expect, test } from 'vitest';
import { FalkorClient, type FalkorDriver } from '../client';
import { AdminService } from './admin';
import { GraphService } from './graph';

type Call = readonly [string, ...unknown[]];

class FakeClient extends FalkorClient {
  static make(rows: unknown[] = [], raw: unknown = [], graphs: string[] = []) {
    const calls: Call[] = [];
    const driver: FalkorDriver = {
      query: async (c, o) => {
        calls.push(['query', c, o]);
        return { data: rows, metadata: [] };
      },
      roQuery: async (c, o) => {
        calls.push(['roQuery', c, o]);
        return { data: rows, metadata: [] };
      },
      explain: async (c) => {
        calls.push(['explain', c]);
        return ['plan'];
      },
      deleteGraph: async () => {
        calls.push(['deleteGraph']);
      },
      sendCommand: async (args) => {
        calls.push(['raw', args]);
        return raw;
      },
      list: async () => graphs,
      isOpen: () => true,
      close: async () => undefined,
    };
    return { client: new FakeClient('graph_a', driver, 100, 200, refuseDial), calls };
  }
}

/** The dial of a client these tests never expect to re-dial. */
function refuseDial(): Promise<FalkorDriver> {
  return Promise.reject(new Error('unexpected dial'));
}

describe('GraphService', () => {
  test('name is the client graph key', () => {
    expect(new GraphService(FakeClient.make().client).name).toBe('graph_a');
  });

  test('write is GRAPH.QUERY and read is GRAPH.RO_QUERY, options passed through', async () => {
    const { client, calls } = FakeClient.make();
    const g = new GraphService(client);
    await g.write('CREATE (n)', { a: 1 }, { timeoutMs: 5 });
    await g.read('MATCH (n) RETURN n', { b: 2 });
    expect(calls).toEqual([
      ['query', 'CREATE (n)', { params: { a: 1 }, TIMEOUT: 5 }],
      ['roQuery', 'MATCH (n) RETURN n', { params: { b: 2 }, TIMEOUT: 100 }],
    ]);
  });

  test('scalar reads the first column of the first row through RO_QUERY', async () => {
    const { client, calls } = FakeClient.make([{ c: 7, d: 9 }, { c: 1 }]);
    expect(await new GraphService(client).scalar('MATCH (n) RETURN count(n) AS c')).toBe(7);
    expect(calls[0]?.[0]).toBe('roQuery');
  });

  test('scalar is 0 with no row and coerces a non-number', async () => {
    expect(await new GraphService(FakeClient.make([]).client).scalar('X')).toBe(0);
    expect(await new GraphService(FakeClient.make([{ c: '12' }]).client).scalar('X')).toBe(12);
  });

  test('explain sends params as the CYPHER prefix', async () => {
    const { client, calls } = FakeClient.make();
    expect(await new GraphService(client).explain('MATCH (n {f: $f})', { f: 'x' })).toEqual([
      'plan',
    ]);
    expect(calls).toEqual([['explain', 'CYPHER f="x" MATCH (n {f: $f})']]);
  });
});

describe('AdminService', () => {
  test('configSnapshot reads GRAPH.CONFIG GET * in the nested v4.20.4 shape', async () => {
    const { client, calls } = FakeClient.make(
      [],
      [['TIMEOUT_DEFAULT', 30000], ['THREAD_COUNT', 8], ['malformed']],
    );
    expect(await new AdminService(client).configSnapshot()).toEqual({
      TIMEOUT_DEFAULT: '30000',
      THREAD_COUNT: '8',
    });
    expect(calls).toEqual([['raw', ['GRAPH.CONFIG', 'GET', '*']]]);
  });

  test('configSnapshot accepts the older flat [k, v, k, v] shape too, never a silent empty record', async () => {
    const { client } = FakeClient.make(
      [],
      ['TIMEOUT_DEFAULT', 30000, 'CACHE_SIZE', 25, 'dangling'],
    );
    expect(await new AdminService(client).configSnapshot()).toEqual({
      TIMEOUT_DEFAULT: '30000',
      CACHE_SIZE: '25',
    });
  });

  test('configSnapshot of an empty reply is an empty record', async () => {
    expect(await new AdminService(FakeClient.make([], []).client).configSnapshot()).toEqual({});
  });

  test('listGraphs, dropGraph and raw delegate to the client', async () => {
    const { client, calls } = FakeClient.make([], 'OK', ['graph_a', 'b']);
    const admin = new AdminService(client);
    expect(await admin.listGraphs()).toEqual(['graph_a', 'b']);
    await admin.dropGraph();
    expect(await admin.raw(['PING'])).toBe('OK');
    expect(calls).toEqual([['deleteGraph'], ['raw', ['PING']]]);
  });
});
