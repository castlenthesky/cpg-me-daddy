// FalkorClient and queryParamsToString. Expected strings come from the falkordb driver's own
// serializer format (27361a3 test/unit/client.test.ts) and from C-STORE INV-17/18 (RO_QUERY for
// reads, TIMEOUT <ms> as a trailing argument). No live server: a fake driver for the method shapes,
// and a local RESP fake on an OS-chosen port for the one test that drives the real driver.

import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { FalkorClient, type FalkorDriver, now, queryParamsToString } from './client';
import type { FalkorConnectionConfig } from './config';

describe('queryParamsToString', () => {
  test('joins multiple params space-separated', () => {
    expect(queryParamsToString({ a: 1, b: 2 })).toBe('a=1 b=2');
  });
  test('quotes strings', () => {
    expect(queryParamsToString({ file: 'src/a.ts' })).toBe('file="src/a.ts"');
  });
  test('escapes embedded quotes and backslashes in strings', () => {
    expect(queryParamsToString({ s: 'a"b\\c' })).toBe('s="a\\"b\\\\c"');
  });
  test('renders numbers and booleans literally, unquoted', () => {
    expect(queryParamsToString({ n: 42, f: 3.5, t: true, f2: false })).toBe(
      'n=42 f=3.5 t=true f2=false',
    );
  });
  test('renders null as the literal null', () => {
    expect(queryParamsToString({ x: null })).toBe('x=null');
  });
  test('renders arrays as [...] and plain objects as {key:value,...}, nested', () => {
    expect(queryParamsToString({ ids: ['a', 'b', 1] })).toBe('ids=["a","b",1]');
    expect(queryParamsToString({ row: { id: 'x', n: 1, tags: ['t'] } })).toBe(
      'row={id:"x",n:1,tags:["t"]}',
    );
  });
  test('an empty record is the empty string', () => {
    expect(queryParamsToString({})).toBe('');
  });
  test('anything else is a TypeError, never a silently dropped value', () => {
    expect(() => queryParamsToString({ u: undefined })).toThrow(TypeError);
    expect(() => queryParamsToString({ f: () => 1 })).toThrow(TypeError);
    expect(() => queryParamsToString({ b: 1n })).toThrow(TypeError);
  });
});

describe('now', () => {
  test('is monotonic fractional milliseconds', () => {
    const a = now();
    const b = now();
    expect(typeof a).toBe('number');
    expect(b).toBeGreaterThanOrEqual(a);
  });
});

/** Every call the fake driver saw, in order. */
type Call = readonly [string, ...unknown[]];

interface FakeReplies {
  readonly query?: { data?: unknown[]; metadata: string[] };
  readonly explain?: unknown;
  readonly graphs?: string[];
  readonly raw?: unknown;
}

class TestClient extends FalkorClient {
  static make(replies: FakeReplies = {}, queryTimeoutMs = 30_000) {
    const calls: Call[] = [];
    const reply = replies.query ?? { metadata: [] };
    const driver: FalkorDriver = {
      query: async (cypher, options) => {
        calls.push(['query', cypher, options]);
        return reply;
      },
      roQuery: async (cypher, options) => {
        calls.push(['roQuery', cypher, options]);
        return reply;
      },
      explain: async (cypher) => {
        calls.push(['explain', cypher]);
        return replies.explain ?? ['plan'];
      },
      deleteGraph: async () => {
        calls.push(['deleteGraph']);
      },
      sendCommand: async (args) => {
        calls.push(['sendCommand', args]);
        return replies.raw;
      },
      list: async () => {
        calls.push(['list']);
        return replies.graphs ?? [];
      },
      close: async () => {
        calls.push(['close']);
      },
    };
    return { client: new TestClient('g', driver, queryTimeoutMs), calls };
  }
}

describe('FalkorClient over a driver', () => {
  test('query is GRAPH.QUERY with params as driver params and the connection TIMEOUT', async () => {
    const { client, calls } = TestClient.make({}, 1234);
    await client.query('CREATE (n)', { a: 1 });
    expect(calls).toEqual([['query', 'CREATE (n)', { params: { a: 1 }, TIMEOUT: 1234 }]]);
  });

  test('opts.timeoutMs overrides the connection TIMEOUT; no params means no params key', async () => {
    const { client, calls } = TestClient.make({}, 1234);
    await client.query('RETURN 1', undefined, { timeoutMs: 77 });
    expect(calls).toEqual([['query', 'RETURN 1', { TIMEOUT: 77 }]]);
  });

  test('roQuery is GRAPH.RO_QUERY, never GRAPH.QUERY', async () => {
    const { client, calls } = TestClient.make({}, 500);
    await client.roQuery('MATCH (n) RETURN n', { x: 'y' }, { timeoutMs: 9 });
    expect(calls).toEqual([['roQuery', 'MATCH (n) RETURN n', { params: { x: 'y' }, TIMEOUT: 9 }]]);
  });

  test('Timed carries data, meta, the server time parsed from metadata, and a wall time', async () => {
    const metadata = ['Nodes created: 3', 'Query internal execution time: 0.512 milliseconds'];
    const { client } = TestClient.make({ query: { data: [{ n: 1 }], metadata } });
    const r = await client.query('X');
    expect(r.data).toEqual([{ n: 1 }]);
    expect(r.meta).toEqual(metadata);
    expect(r.serverMs).toBe(0.512);
    expect(r.wallMs).toBeGreaterThanOrEqual(0);
  });

  test('serverMs is NaN without an execution-time line, and data [] when the reply has none', async () => {
    const { client } = TestClient.make({ query: { metadata: ['Nodes created: 1'] } });
    const r = await client.roQuery('X');
    expect(r.serverMs).toBeNaN();
    expect(r.data).toEqual([]);
  });

  test('explain sends params as the CYPHER k=v prefix, and the bare text without params', async () => {
    const { client, calls } = TestClient.make({ explain: ['Results', 'Node By Label Scan'] });
    expect(await client.explain('MATCH (n:FILE {file: $file}) RETURN n', { file: 'a"b' })).toEqual([
      'Results',
      'Node By Label Scan',
    ]);
    await client.explain('MATCH (n) RETURN n');
    expect(calls).toEqual([
      ['explain', 'CYPHER file="a\\"b" MATCH (n:FILE {file: $file}) RETURN n'],
      ['explain', 'MATCH (n) RETURN n'],
    ]);
  });

  test('explain stringifies a non-array plan into one line', async () => {
    const { client } = TestClient.make({ explain: 'one line' });
    expect(await client.explain('X')).toEqual(['one line']);
  });

  test('raw passes args through and returns the reply untouched', async () => {
    const { client, calls } = TestClient.make({ raw: ['k', 'v'] });
    expect(await client.raw(['GRAPH.CONFIG', 'GET', '*'])).toEqual(['k', 'v']);
    expect(calls).toEqual([['sendCommand', ['GRAPH.CONFIG', 'GET', '*']]]);
  });

  test('listGraphs is the instance-wide list', async () => {
    const { client } = TestClient.make({ graphs: ['g', 'other'] });
    expect(await client.listGraphs()).toEqual(['g', 'other']);
  });

  test('dropGraph deletes an existing key', async () => {
    const { client, calls } = TestClient.make({ graphs: ['other', 'g'] });
    await client.dropGraph();
    expect(calls).toEqual([['list'], ['deleteGraph']]);
  });

  test('dropGraph tolerates a missing key without sending GRAPH.DELETE', async () => {
    const { client, calls } = TestClient.make({ graphs: ['other'] });
    await client.dropGraph();
    expect(calls).toEqual([['list']]);
  });

  test('close closes the driver once, however often it is called', async () => {
    const { client, calls } = TestClient.make();
    await client.close();
    await client.close();
    expect(calls).toEqual([['close']]);
    expect(client.graphName).toBe('g');
  });
});

// A RESP2 fake that understands just what node-redis + falkordb send on connect and on one query.
function encodeReply(v: unknown): string {
  if (v === null) return '$-1\r\n';
  if (typeof v === 'number') return `:${v}\r\n`;
  if (typeof v === 'string') return `$${Buffer.byteLength(v)}\r\n${v}\r\n`;
  if (Array.isArray(v)) return `*${v.length}\r\n${v.map(encodeReply).join('')}`;
  if (typeof v === 'object' && 'status' in v) return `+${String(v.status)}\r\n`;
  return `-ERR unsupported\r\n`;
}

/** Splits complete RESP arrays of bulk strings off the front of `buf`. */
function parseCommands(buf: string): { commands: string[][]; rest: string } {
  const commands: string[][] = [];
  let pos = 0;
  outer: while (pos < buf.length) {
    const head = buf.indexOf('\r\n', pos);
    if (head === -1) break;
    const n = Number(buf.slice(pos + 1, head));
    let p = head + 2;
    const args: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const lenEnd = buf.indexOf('\r\n', p);
      if (lenEnd === -1) break outer;
      const len = Number(buf.slice(p + 1, lenEnd));
      const bytes = Buffer.from(buf.slice(lenEnd + 2), 'utf8');
      if (bytes.length < len + 2) break outer;
      const arg = bytes.subarray(0, len).toString('utf8');
      args.push(arg);
      p = lenEnd + 2 + arg.length + 2;
    }
    commands.push(args);
    pos = p;
  }
  return { commands, rest: buf.slice(pos) };
}

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.close();
    // oxlint-disable-next-line no-await-in-loop -- one server after the other
    await once(s, 'close');
  }
});

async function startRespFake(answer: (args: string[]) => unknown) {
  const seen: string[][] = [];
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    let buf = '';
    socket.on('data', (chunk: Buffer) => {
      const parsed = parseCommands(buf + chunk.toString('utf8'));
      buf = parsed.rest;
      for (const args of parsed.commands) {
        seen.push(args);
        const reply = answer(args);
        // undefined: never answer (a hung server).
        if (reply !== undefined) socket.write(encodeReply(reply));
      }
    });
  });
  server.on('close', () => sockets.forEach((s) => s.destroy()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fake did not bind');
  return { port: address.port, seen, closeSockets: () => sockets.forEach((s) => s.destroy()) };
}

describe('FalkorClient.connect (real driver, RESP fake)', () => {
  test('sends GRAPH.QUERY / GRAPH.RO_QUERY with the trailing TIMEOUT argument', async () => {
    const exec = 'Query internal execution time: 1.5 milliseconds';
    const fake = await startRespFake((args) => {
      const cmd = args[0]?.toUpperCase();
      if (cmd === 'INFO') return 'redis_mode:standalone\r\n';
      if (cmd === 'GRAPH.QUERY' || cmd === 'GRAPH.RO_QUERY') return [[exec]];
      if (cmd === 'GRAPH.LIST') return ['g'];
      if (cmd === 'GRAPH.EXPLAIN') return ['Results', '    Project'];
      if (cmd === 'GRAPH.CONFIG') return [['TIMEOUT_DEFAULT', 30000]];
      return { status: 'OK' };
    });
    const config: FalkorConnectionConfig = {
      host: '127.0.0.1',
      port: fake.port,
      graph: 'g',
      queryTimeoutMs: 250,
      writeSocketTimeoutMs: 500,
    };
    const client = await FalkorClient.connect(config);
    try {
      expect(client.graphName).toBe('g');
      const w = await client.query('CREATE (:A {k: $k})', { k: 'v' });
      expect(w.serverMs).toBe(1.5);
      await client.roQuery('MATCH (n) RETURN n', undefined, { timeoutMs: 40 });
      expect(await client.listGraphs()).toEqual(['g']);
      const graphCalls = fake.seen.filter(
        (a) => a[0]?.startsWith('GRAPH.Q') || a[0] === 'GRAPH.RO_QUERY',
      );
      expect(graphCalls[0]?.slice(0, 5)).toEqual([
        'GRAPH.QUERY',
        'g',
        'CYPHER k="v" CREATE (:A {k: $k})',
        'TIMEOUT',
        '250',
      ]);
      expect(graphCalls[1]?.slice(0, 5)).toEqual([
        'GRAPH.RO_QUERY',
        'g',
        'MATCH (n) RETURN n',
        'TIMEOUT',
        '40',
      ]);
      // INV-18: the timeout never travels as a Cypher pragma.
      expect(fake.seen.some((a) => a.some((x) => x.includes('timeout=')))).toBe(false);
      expect(await client.explain('MATCH (n {f: $f}) RETURN n', { f: 1 })).toEqual([
        'Results',
        '    Project',
      ]);
      expect(fake.seen.find((a) => a[0] === 'GRAPH.EXPLAIN')).toEqual([
        'GRAPH.EXPLAIN',
        'g',
        'CYPHER f=1 MATCH (n {f: $f}) RETURN n',
      ]);
      expect(await client.raw(['GRAPH.CONFIG', 'GET', '*'])).toEqual([['TIMEOUT_DEFAULT', 30000]]);
      await client.dropGraph();
      expect(fake.seen.find((a) => a[0] === 'GRAPH.DELETE')).toEqual(['GRAPH.DELETE', 'g']);
    } finally {
      await client.close();
    }
  });

  test('a reply slower than writeSocketTimeoutMs rejects instead of hanging (INV-19 socket timeout)', async () => {
    const fake = await startRespFake((args) => {
      const cmd = args[0]?.toUpperCase();
      if (cmd === 'INFO') return 'redis_mode:standalone\r\n';
      if (cmd === 'GRAPH.QUERY') return undefined;
      return { status: 'OK' };
    });
    const client = await FalkorClient.connect({
      host: '127.0.0.1',
      port: fake.port,
      graph: 'g',
      queryTimeoutMs: 100,
      writeSocketTimeoutMs: 200,
    });
    try {
      const started = Date.now();
      await expect(client.query('CREATE (n)')).rejects.toThrow(/timeout/i);
      expect(Date.now() - started).toBeGreaterThanOrEqual(150);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await client.close().catch(() => undefined);
    }
  });

  test('a password reaches the server as AUTH', async () => {
    const fake = await startRespFake((args) => {
      if (args[0]?.toUpperCase() === 'INFO') return 'redis_mode:standalone\r\n';
      return { status: 'OK' };
    });
    const client = await FalkorClient.connect({
      host: '127.0.0.1',
      port: fake.port,
      password: 'pw',
      graph: 'g',
      queryTimeoutMs: 250,
      writeSocketTimeoutMs: 500,
    });
    await client.close();
    expect(fake.seen.some((a) => a[0]?.toUpperCase() === 'AUTH' && a.includes('pw'))).toBe(true);
  });
});
