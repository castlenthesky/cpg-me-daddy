// FalkorClient and queryParamsToString. Expected strings come from the falkordb driver's own
// serializer format (27361a3 test/unit/client.test.ts) and from C-STORE INV-17/18 (RO_QUERY for
// reads, TIMEOUT <ms> as a trailing argument). No live server: a fake driver for the method shapes,
// and a local RESP fake on an OS-chosen port for the tests that drive the real driver.
// Sprint 74 (controller decision 181): an idle connection never ends the client, a dropped one is
// re-dialled before the next command, and every reply wait is bounded at
// max(writeSocketTimeoutMs, 2 * the statement TIMEOUT) (C-STORE INV-19).

import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, test, vi } from 'vitest';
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
  readonly query?: { data?: unknown[]; metadata: string[]; columns?: string[] };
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
      isOpen: () => true,
      close: async () => {
        calls.push(['close']);
      },
    };
    return { client: new TestClient('g', driver, queryTimeoutMs, 60_000, refuseDial), calls };
  }
}

/** The dial of a client whose test never expects one. */
function refuseDial(): Promise<FalkorDriver> {
  return Promise.reject(new Error('unexpected dial'));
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

  // Sprint 89e (controller decision 285): the reply's header names, in the server's order.
  test('Timed.columns is the reply header order, on GRAPH.QUERY and GRAPH.RO_QUERY', async () => {
    const reply = { data: [{ '1': 2, b: 1, a: 3 }], metadata: [], columns: ['b', '1', 'a'] };
    const { client } = TestClient.make({ query: reply });
    expect((await client.query('X')).columns).toEqual(['b', '1', 'a']);
    expect((await client.roQuery('X')).columns).toEqual(['b', '1', 'a']);
  });

  test('Timed.columns names the columns of a reply with no rows', async () => {
    const { client } = TestClient.make({ query: { data: [], metadata: [], columns: ['n', 'm'] } });
    const r = await client.roQuery('X');
    expect(r.data).toEqual([]);
    expect(r.columns).toEqual(['n', 'm']);
  });

  test('Timed.columns is [] for a reply that carries no result set', async () => {
    const { client } = TestClient.make({ query: { metadata: ['Properties set: 1'] } });
    expect((await client.query('X')).columns).toEqual([]);
  });

  // Post (sabotage): the columns come from the reply's headers only, never guessed from row keys
  // (which put an integer-like alias first). A reply that names none has none.
  test('Timed.columns is never the row keys: rows without named columns give []', async () => {
    const { client } = TestClient.make({ query: { data: [{ '1': 2, b: 1 }], metadata: [] } });
    expect((await client.query('X')).columns).toEqual([]);
    expect((await client.roQuery('X')).columns).toEqual([]);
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

/** A hung server's reply. */
const NEVER = new Promise<never>(() => {
  // never settles
});

/**
 * One fake connection: it logs what it is sent and answers, unless it is closed or hung. A command
 * handed to it once closed is logged as `<name> refused <what>` and rejects 'The client is closed',
 * unsent, as node-redis rejects it (ClientClosedError). Closing it twice rejects the same way.
 */
class FakeLife implements FalkorDriver {
  open = true;
  /** A hung server: every command waits forever. */
  hang = false;
  /** Set: the next command reaches the server, then the connection dies and it rejects with this. */
  dies: Error | undefined = undefined;

  constructor(
    readonly name: string,
    private readonly log: string[],
  ) {}

  private answer<R>(what: string, value: R): Promise<R> {
    if (!this.open) {
      this.log.push(`${this.name} refused ${what}`);
      return Promise.reject(new Error('The client is closed'));
    }
    this.log.push(`${this.name} ${what}`);
    if (this.dies !== undefined) {
      this.open = false;
      return Promise.reject(this.dies);
    }
    return this.hang ? NEVER : Promise.resolve(value);
  }

  query(cypher: string): Promise<{ metadata: string[] }> {
    return this.answer(`query ${cypher}`, { metadata: [] });
  }
  roQuery(cypher: string): Promise<{ metadata: string[] }> {
    return this.answer(`roQuery ${cypher}`, { metadata: [] });
  }
  explain(cypher: string): Promise<unknown> {
    return this.answer(`explain ${cypher}`, ['plan']);
  }
  deleteGraph(): Promise<void> {
    return this.answer('deleteGraph', undefined);
  }
  sendCommand(args: readonly string[]): Promise<unknown> {
    return this.answer(`raw ${args.join(' ')}`, 'OK');
  }
  list(): Promise<string[]> {
    return this.answer('list', ['g']);
  }
  isOpen(): boolean {
    return this.open;
  }
  close(): Promise<void> {
    this.log.push(`${this.name} close`);
    if (!this.open) return Promise.reject(new Error('The client is closed'));
    this.open = false;
    return Promise.resolve();
  }
}

/** What one dial yields: a connection, one that lands later, or a refusal. */
type DialResult = FalkorDriver | Promise<FalkorDriver> | Error;

class SeamClient extends FalkorClient {
  /** A client on `first`; each dial logs 'dial' and takes the next of `dials`. */
  static over(
    first: FalkorDriver,
    dials: DialResult[],
    log: string[],
    queryTimeoutMs = 100,
    replyWaitMs = 250,
  ): SeamClient {
    const dial = (): Promise<FalkorDriver> => {
      log.push('dial');
      const next = dials.shift();
      if (next === undefined) return Promise.reject(new Error('no connection left to dial'));
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    };
    return new SeamClient('g', first, queryTimeoutMs, replyWaitMs, dial);
  }
}

interface Outcome {
  settled: boolean;
  error: unknown;
}

/** Watches a promise settle without awaiting it. */
function track(promise: Promise<unknown>): Outcome {
  const outcome: Outcome = { settled: false, error: undefined };
  void promise.then(
    () => {
      outcome.settled = true;
    },
    (error: unknown) => {
      outcome.settled = true;
      outcome.error = error;
    },
  );
  return outcome;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A dial that lands when the test says so. */
function heldDial(): { readonly landing: Promise<FalkorDriver>; land(d: FalkorDriver): void } {
  const resolvers: ((d: FalkorDriver) => void)[] = [];
  const landing = new Promise<FalkorDriver>((resolve) => {
    resolvers.push(resolve);
  });
  return { landing, land: (d) => resolvers.forEach((resolve) => resolve(d)) };
}

describe('FalkorClient over the driver seam: idle, re-dial, a bounded reply (decision 181)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('idle 10x past the reply bound, then commands: the same driver answers; nothing dials or closes', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const client = SeamClient.over(new FakeLife('A', log), [], log);
    await vi.advanceTimersByTimeAsync(2_500);
    await client.query('CREATE (n)');
    await vi.advanceTimersByTimeAsync(2_500);
    await client.roQuery('MATCH (n) RETURN n');
    expect(log).toEqual(['A query CREATE (n)', 'A roQuery MATCH (n) RETURN n']);
  });

  test('a driver the server dropped is replaced by one dial before the next command; later ones reuse it', async () => {
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const b = new FakeLife('B', log);
    const client = SeamClient.over(a, [b, new FakeLife('C', log)], log);
    a.open = false;
    await client.query('CREATE (n)', { k: 1 });
    await client.raw(['GRAPH.CONFIG', 'GET', '*']);
    b.open = false;
    await client.listGraphs();
    expect(log).toEqual([
      'dial',
      'B query CREATE (n)',
      'B raw GRAPH.CONFIG GET *',
      'dial',
      'C list',
    ]);
  });

  test('a command whose driver dies mid-flight rejects with the driver error, is never resent, and the next command dials', async () => {
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const client = SeamClient.over(a, [new FakeLife('B', log)], log);
    const lost = new Error('Socket closed unexpectedly');
    a.dies = lost;
    await expect(client.query('CREATE (n)')).rejects.toBe(lost);
    await client.query('CREATE (m)');
    expect(log).toEqual(['A query CREATE (n)', 'dial', 'B query CREATE (m)']);
  });

  test('commands waiting on a dropped driver share one dial', async () => {
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const client = SeamClient.over(a, [new FakeLife('B', log), new FakeLife('C', log)], log);
    a.open = false;
    await Promise.all([client.query('X'), client.roQuery('Y'), client.listGraphs()]);
    expect(log.toSorted()).toEqual(['B list', 'B query X', 'B roQuery Y', 'dial']);
  });

  test('a refused dial rejects its caller with the dial error itself; the next command dials again', async () => {
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6382'), {
      code: 'ECONNREFUSED',
    });
    const client = SeamClient.over(a, [refused, new FakeLife('B', log)], log);
    a.open = false;
    await expect(client.query('X')).rejects.toBe(refused);
    await client.query('Y');
    expect(log).toEqual(['dial', 'dial', 'B query Y']);
  });

  test('a reply that never comes rejects at 2 x its TIMEOUT (above writeSocketTimeoutMs); that driver is closed and the next command dials', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const client = SeamClient.over(a, [new FakeLife('B', log)], log, 100, 250);
    a.hang = true;
    const outcome = track(client.query('CREATE (n)', undefined, { timeoutMs: 400 }));
    await vi.advanceTimersByTimeAsync(799);
    expect(outcome.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.settled).toBe(true);
    expect(messageOf(outcome.error)).toMatch(/timeout/i);
    expect(messageOf(outcome.error)).not.toContain('Query timed out');
    await client.roQuery('MATCH (n) RETURN n');
    expect(log).toEqual(['A query CREATE (n)', 'A close', 'dial', 'B roQuery MATCH (n) RETURN n']);
  });

  test('a read whose 2 x TIMEOUT is below writeSocketTimeoutMs is bounded at writeSocketTimeoutMs', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const client = SeamClient.over(a, [], log, 100, 250);
    a.hang = true;
    const outcome = track(client.roQuery('MATCH (n) RETURN n', undefined, { timeoutMs: 50 }));
    await vi.advanceTimersByTimeAsync(249);
    expect(outcome.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(messageOf(outcome.error)).toMatch(/timeout/i);
  });

  test('a command without a TIMEOUT is bounded at writeSocketTimeoutMs, not at 2 x the connection TIMEOUT', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const client = SeamClient.over(a, [], log, 100, 300);
    a.hang = true;
    const outcome = track(client.raw(['GRAPH.CONFIG', 'GET', '*']));
    await vi.advanceTimersByTimeAsync(299);
    expect(outcome.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(messageOf(outcome.error)).toMatch(/timeout/i);
    expect(log).toEqual(['A raw GRAPH.CONFIG GET *', 'A close']);
  });

  test('a command whose bound expires while its dial is pending is never sent', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const held = heldDial();
    const client = SeamClient.over(a, [held.landing, new FakeLife('C', log)], log);
    a.open = false;
    const outcome = track(client.query('CREATE (n)'));
    await vi.advanceTimersByTimeAsync(250);
    expect(messageOf(outcome.error)).toMatch(/timeout/i);
    held.land(new FakeLife('B', log));
    await vi.advanceTimersByTimeAsync(1);
    await client.roQuery('RETURN 1');
    expect(log.filter((line) => line.includes('CREATE'))).toEqual([]);
    expect(log.filter((line) => line.endsWith('roQuery RETURN 1'))).toHaveLength(1);
    expect(log).not.toContain('A close');
  });

  test('the bound covers the dial and the reply together: a dial that lands late leaves only the rest of it', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const b = new FakeLife('B', log);
    b.hang = true;
    const held = heldDial();
    const client = SeamClient.over(a, [held.landing], log, 100, 250);
    a.open = false;
    const outcome = track(client.query('CREATE (n)'));
    await vi.advanceTimersByTimeAsync(150);
    held.land(b);
    await vi.advanceTimersByTimeAsync(99);
    expect(outcome.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(messageOf(outcome.error)).toMatch(/timeout/i);
    expect(log).toEqual(['dial', 'B query CREATE (n)', 'B close']);
  });

  test('a bound that expires after its driver was replaced never closes the replacement', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const b = new FakeLife('B', log);
    const client = SeamClient.over(a, [b], log, 100, 250);
    a.hang = true;
    const first = track(client.query('CREATE (x)'));
    const second = track(client.query('CREATE (y)', undefined, { timeoutMs: 400 }));
    await vi.advanceTimersByTimeAsync(250);
    expect(first.settled).toBe(true);
    await client.roQuery('RETURN 1');
    await vi.advanceTimersByTimeAsync(550);
    expect(messageOf(second.error)).toMatch(/timeout/i);
    expect(b.open).toBe(true);
    expect(log.filter((line) => line.startsWith('B'))).toEqual(['B roQuery RETURN 1']);
  });

  test('close() after the server dropped the driver resolves without closing it again', async () => {
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const client = SeamClient.over(a, [], log);
    a.open = false;
    await client.close();
    await client.close();
    expect(log).toEqual([]);
  });

  test('after close() a command dials nothing and rejects', async () => {
    const log: string[] = [];
    const client = SeamClient.over(new FakeLife('A', log), [new FakeLife('B', log)], log);
    await client.close();
    await expect(client.query('X')).rejects.toThrow('The client is closed');
    expect(log).toEqual(['A close', 'A refused query X']);
  });

  test('a dial still pending when close() runs is closed when it lands, and nothing is sent on it', async () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const a = new FakeLife('A', log);
    const held = heldDial();
    const client = SeamClient.over(a, [held.landing], log);
    a.open = false;
    const outcome = track(client.query('X'));
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(['dial']);
    const closing = client.close();
    held.land(new FakeLife('B', log));
    await closing;
    await vi.advanceTimersByTimeAsync(1);
    expect(log.filter((line) => !line.includes(' refused '))).toEqual(['dial', 'B close']);
    expect(outcome.settled).toBe(true);
    expect(outcome.error).toBeInstanceOf(Error);
    expect(messageOf(outcome.error)).not.toMatch(/timeout/i);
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
/** Every connection a fake accepted, destroyed before its server is closed. */
const fakeSockets: Socket[] = [];
afterEach(async () => {
  for (const s of fakeSockets.splice(0)) s.destroy();
  for (const s of servers.splice(0)) {
    // A server a test stopped is already closed.
    if (!s.listening) continue;
    s.close();
    // oxlint-disable-next-line no-await-in-loop -- one server after the other
    await once(s, 'close');
  }
});

/** An answer that destroys the connection instead of replying: the server died mid-command. */
const DROP = Symbol('drop');

async function startRespFake(answer: (args: string[]) => unknown) {
  const seen: string[][] = [];
  const sockets: Socket[] = [];
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    sockets.push(socket);
    fakeSockets.push(socket);
    // A client that destroys its end can reset this one; that is not a test failure.
    socket.on('error', () => undefined);
    let buf = '';
    socket.on('data', (chunk: Buffer) => {
      const parsed = parseCommands(buf + chunk.toString('utf8'));
      buf = parsed.rest;
      for (const args of parsed.commands) {
        seen.push(args);
        const reply = answer(args);
        if (reply === DROP) {
          socket.destroy();
          return;
        }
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
  /** Ends every open connection (FIN) and resolves once each is closed on both sides. */
  const dropConnections = async (): Promise<void> => {
    const open = sockets.filter((s) => !s.destroyed);
    const closed = Promise.all(open.map((s) => once(s, 'close')));
    open.forEach((s) => s.end());
    await closed;
  };
  return {
    port: address.port,
    seen,
    /** Connections accepted so far. */
    connections: () => connections,
    closeSockets: () => sockets.forEach((s) => s.destroy()),
    dropConnections,
    /** The server goes down for good: it stops listening and ends every connection. */
    stop: async (): Promise<void> => {
      const closed = once(server, 'close');
      server.close();
      await dropConnections();
      await closed;
    },
  };
}

/** A FalkorDB that answers every command the client sends. */
function answerGraph(args: string[]): unknown {
  const cmd = args[0]?.toUpperCase();
  if (cmd === 'INFO') return 'redis_mode:standalone\r\n';
  if (cmd === 'GRAPH.QUERY' || cmd === 'GRAPH.RO_QUERY') {
    return [['Query internal execution time: 1.5 milliseconds']];
  }
  if (cmd === 'GRAPH.LIST') return ['g'];
  return { status: 'OK' };
}

/** queryTimeoutMs 100, writeSocketTimeoutMs 200 (the INV-19 minimum) on the fake's port. */
function shortTimeouts(port: number): FalkorConnectionConfig {
  return { host: '127.0.0.1', port, graph: 'g', queryTimeoutMs: 100, writeSocketTimeoutMs: 200 };
}

/** queryTimeoutMs 100 with a roomy writeSocketTimeoutMs, for a test that re-dials. */
function roomyTimeouts(port: number, writeSocketTimeoutMs = 2_000): FalkorConnectionConfig {
  return { ...shortTimeouts(port), writeSocketTimeoutMs };
}

describe('FalkorClient.connect (real driver, RESP fake)', () => {
  // Post (gate): the header recorder runs through the real driver without a FalkorDB, on a compact
  // result set as FalkorDB sends it: headers as [column type, name], each value as [value type, v]
  // (1 a scalar column; 3 an integer). Two replies in flight each keep their own names.
  test("Timed.columns comes from the reply's headers through the real driver, in their order", async () => {
    const exec = 'Query internal execution time: 1 milliseconds';
    const fake = await startRespFake((args) => {
      const cmd = args[0]?.toUpperCase();
      if (cmd === 'INFO') return 'redis_mode:standalone\r\n';
      if (cmd === 'GRAPH.RO_QUERY' && args[2] === 'R1') {
        return [
          [
            [1, 'b'],
            [1, '1'],
            [1, 'a'],
          ],
          [
            [
              [3, 1],
              [3, 2],
              [3, 3],
            ],
          ],
          [exec],
        ];
      }
      if (cmd === 'GRAPH.RO_QUERY' && args[2] === 'R2')
        return [
          [
            [1, 'q'],
            [1, '7'],
          ],
          [],
          [exec],
        ];
      if (cmd === 'GRAPH.QUERY') return [[exec]];
      if (cmd === 'GRAPH.CONFIG') return [['TIMEOUT_DEFAULT', 30000]];
      return { status: 'OK' };
    });
    const client = await FalkorClient.connect({
      host: '127.0.0.1',
      port: fake.port,
      graph: 'g',
      queryTimeoutMs: 250,
      writeSocketTimeoutMs: 500,
    });
    try {
      const [first, second] = await Promise.all([client.roQuery('R1'), client.roQuery('R2')]);
      expect(first.columns).toEqual(['b', '1', 'a']);
      expect(first.data).toEqual([{ b: 1, '1': 2, a: 3 }]);
      expect(second.columns).toEqual(['q', '7']);
      expect(second.data).toEqual([]);
      expect((await client.query('CREATE ()')).columns).toEqual([]);
    } finally {
      await client.close();
    }
  });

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

describe('FalkorClient.connect over idle, a dropped connection and a hung reply (decision 181)', () => {
  test('an idle connection outlives writeSocketTimeoutMs: the next query runs on the same connection', async () => {
    const fake = await startRespFake(answerGraph);
    const client = await FalkorClient.connect(shortTimeouts(fake.port));
    try {
      await sleep(500);
      expect((await client.query('CREATE (n)')).serverMs).toBe(1.5);
      expect(fake.connections()).toBe(1);
    } finally {
      await client.close();
    }
  });

  test('a connection the server drops stays dropped (node-redis does not re-dial) until the next query, which dials once and is sent once', async () => {
    const fake = await startRespFake(answerGraph);
    const client = await FalkorClient.connect(roomyTimeouts(fake.port));
    try {
      await fake.dropConnections();
      // Past node-redis's first reconnect delay (50 ms + up to 200 ms jitter): it must not have dialled.
      await sleep(300);
      expect(fake.connections()).toBe(1);
      expect((await client.query('CREATE (n)')).serverMs).toBe(1.5);
      expect(fake.connections()).toBe(2);
      expect(fake.seen.filter((a) => a[0] === 'GRAPH.QUERY')).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  test('a connection that dies mid-query rejects that query with the driver error; it is not resent and the next query dials', async () => {
    const fake = await startRespFake((args) =>
      args[2] === 'CREATE (dies)' ? DROP : answerGraph(args),
    );
    const client = await FalkorClient.connect(roomyTimeouts(fake.port));
    try {
      await expect(client.query('CREATE (dies)')).rejects.toThrow(
        /Socket closed unexpectedly|ECONNRESET/,
      );
      expect((await client.query('CREATE (n)')).serverMs).toBe(1.5);
      expect(fake.connections()).toBe(2);
      expect(fake.seen.filter((a) => a[2] === 'CREATE (dies)')).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  test('after a reply that never came the next query runs on a fresh connection; the hung one is not resent', async () => {
    const fake = await startRespFake((args) =>
      args[2] === 'CREATE (hung)' ? undefined : answerGraph(args),
    );
    const client = await FalkorClient.connect(shortTimeouts(fake.port));
    try {
      await expect(client.query('CREATE (hung)')).rejects.toThrow(/timeout/i);
      const next = await client.query('CREATE (n)', undefined, { timeoutMs: 1_000 });
      expect(next.serverMs).toBe(1.5);
      expect(fake.connections()).toBe(2);
      expect(fake.seen.filter((a) => a[2] === 'CREATE (hung)')).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  test('a query while the server is down fails fast with the dial error, not after waiting in a queue', async () => {
    const fake = await startRespFake(answerGraph);
    const client = await FalkorClient.connect(roomyTimeouts(fake.port, 5_000));
    try {
      await fake.stop();
      const started = Date.now();
      await expect(client.query('CREATE (lost)')).rejects.toThrow(/ECONNREFUSED/);
      await expect(client.query('CREATE (again)')).rejects.toThrow(/ECONNREFUSED/);
      expect(Date.now() - started).toBeLessThan(2_500);
      expect(fake.seen.filter((a) => a[0] === 'GRAPH.QUERY')).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
