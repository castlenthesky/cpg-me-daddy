// buildServer (U10.1.1 and part 1b.1, C-MCP I-1, I-5, I-7): the static manifest, the annotations,
// find_symbol's published input schema (C-MCP tools), and one envelope per call, driven in-process by
// the SDK's own client over a linked in-memory transport pair.

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import type { GraphSource, SourceStatus } from './graph-source';
import { buildServer, MAX_TOOLS, TOOLS, toolResult } from './server';
import { DECLARATION_KINDS } from './symbols';

const STARTING: SourceStatus = {
  state: 'starting',
  root: '/ws',
  store: null,
  engine: null,
  configFile: null,
  warnings: [],
  generation: 0,
  updatedAt: null,
  error: null,
};
const READY: SourceStatus = {
  ...STARTING,
  state: 'ready',
  store: 'memory',
  engine: { name: '@cpg/engine', version: '1.0.0', languages: ['python'] },
  generation: 1,
  updatedAt: 0,
};
const ONE_FILE: GraphPayload = { seq: -1, nodes: [{ id: 'f', type: 'FILE' }], edges: [] };

/** A source frozen in one state; its read is the given function. */
function source(status: () => SourceStatus, read: () => Promise<GraphPayload | null>): GraphSource {
  return { status, read, close: () => Promise.resolve() };
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});

async function connected(src: GraphSource, version = '0.0.1'): Promise<Client> {
  const server = buildServer(src, version);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await server.connect(serverSide);
  await client.connect(clientSide);
  closers.push(
    () => client.close(),
    () => server.close(),
  );
  return client;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** The text of a tool result's one content, which must be text. */
function textOf(result: { readonly content?: unknown }): string {
  const { content } = result;
  expect(Array.isArray(content) && content.length).toBe(1);
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  expect(isRecord(first) && first['type']).toBe('text');
  const text = isRecord(first) ? first['text'] : undefined;
  return typeof text === 'string' ? text : '';
}

/** The envelope a tool result carries in its one text content. */
function envelopeOf(result: { readonly content?: unknown }): unknown {
  return JSON.parse(textOf(result));
}

describe('the manifest', () => {
  it('registers at most MAX_TOOLS tools, and MAX_TOOLS is the 12 AM-3 sets', async () => {
    expect(MAX_TOOLS).toBe(12);
    const { tools } = await (
      await connected(
        source(
          () => STARTING,
          () => Promise.resolve(null),
        ),
      )
    ).listTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.length).toBeLessThanOrEqual(MAX_TOOLS);
  });

  it('lists TOOLS in order with their titles, descriptions and object input schemas', async () => {
    const { tools } = await (
      await connected(
        source(
          () => STARTING,
          () => Promise.resolve(null),
        ),
      )
    ).listTools();
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(tools.map((t) => t.name)).toEqual(['graph_status', 'find_symbol']);
    for (const [i, t] of tools.entries()) {
      expect(t.title).toBe(TOOLS[i]?.title);
      expect(t.description).toBe(TOOLS[i]?.description);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('marks every tool read-only, not destructive, idempotent and closed-world', async () => {
    const { tools } = await (
      await connected(
        source(
          () => STARTING,
          () => Promise.resolve(null),
        ),
      )
    ).listTools();
    for (const t of tools) {
      expect(t.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it('answers tools/list while the source never settles a read', async () => {
    const stuck = source(
      () => STARTING,
      () => new Promise<never>(() => {}),
    );
    const { tools } = await (await connected(stuck)).listTools();
    expect(tools).toHaveLength(TOOLS.length);
  });

  it('names itself cpg at the version it is given', async () => {
    const client = await connected(
      source(
        () => STARTING,
        () => Promise.resolve(null),
      ),
      '4.5.6',
    );
    expect(client.getServerVersion()).toMatchObject({ name: 'cpg', version: '4.5.6' });
  });
});

describe('graph_status over MCP', () => {
  it('carries the envelope as one text content, not an error', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(ONE_FILE),
      ),
    );
    const result = await client.callTool({ name: 'graph_status', arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: { root: '/ws', counts: { nodes: 1, edges: 0 } },
    });
  });

  it('answers while starting, partial, with no counts', async () => {
    const client = await connected(
      source(
        () => STARTING,
        () => Promise.resolve(null),
      ),
    );
    const result = await client.callTool({ name: 'graph_status', arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      status: 'starting',
      partial: true,
      result: { counts: null },
    });
  });

  it('is an error result carrying a read-failed envelope when the read rejects', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.reject(new Error('lost')),
      ),
    );
    const result = await client.callTool({ name: 'graph_status', arguments: {} });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'read-failed', message: 'lost' },
    });
  });

  it('turns a tool body that throws into a read-failed envelope under the state, never a throw', async () => {
    let calls = 0;
    const flaky = source(
      () => {
        calls += 1;
        if (calls === 1) throw new Error('status broke');
        return READY;
      },
      () => Promise.resolve(ONE_FILE),
    );
    const client = await connected(flaky);
    const result = await client.callTool({ name: 'graph_status', arguments: {} });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      partial: true,
      result: null,
      error: { code: 'read-failed', message: 'status broke' },
    });
  });
});

describe('toolResult', () => {
  const whole = {
    status: 'ready',
    partial: false,
    stale_nodes: [],
    truncated: false,
    cursor: null,
    result: { a: [1, 'b'] },
  } as const;

  it('is one text content holding the JSON, without isError true', () => {
    const r = toolResult(whole);
    expect(r.content).toEqual([{ type: 'text', text: JSON.stringify(whole) }]);
    expect(r.isError).not.toBe(true);
  });

  it('sets isError exactly when the envelope has an error', () => {
    const failed = {
      ...whole,
      partial: true,
      result: null,
      error: { code: 'read-failed', message: 'x' },
    } as const;
    const r = toolResult(failed);
    expect(r.isError).toBe(true);
    expect(envelopeOf(r)).toStrictEqual(failed);
  });
});

describe('find_symbol over MCP (part 1b.1)', () => {
  const DECLS: GraphPayload = {
    seq: -1,
    nodes: [
      { id: 'file:a.py', type: 'FILE', data: { path: 'a.py', revision_id: 'R', version: 1 } },
      ...['one', 'two', 'three'].map((n, i) => ({
        id: `a.py:METHOD:run_${n}`,
        type: 'METHOD',
        data: {
          name: `run_${n}`,
          kind: 'function',
          file: 'a.py',
          revision_id: 'R',
          status: 'ready',
          range: `${i + 1}:0-${i + 1}:9`,
        },
      })),
    ],
    edges: [],
  };

  it('publishes the input schema C-MCP tools gives: query required, the bounds and the kinds', async () => {
    const { tools } = await (
      await connected(
        source(
          () => STARTING,
          () => Promise.resolve(null),
        ),
      )
    ).listTools();
    const schema = tools.find((t) => t.name === 'find_symbol')?.inputSchema;
    expect(schema?.required).toEqual(['query']);
    expect(schema?.properties).toMatchObject({
      query: { type: 'string', minLength: 1, maxLength: 200 },
      kind: { type: 'string', enum: [...DECLARATION_KINDS] },
      exported_only: { type: 'boolean' },
      path: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      cursor: { type: 'string', minLength: 1 },
    });
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
      'cursor',
      'exported_only',
      'kind',
      'limit',
      'path',
      'query',
    ]);
    expect(DECLARATION_KINDS).toEqual([
      'class',
      'interface',
      'enum',
      'type_alias',
      'protocol',
      'dataclass',
      'function',
      'method',
      'constructor',
      'getter',
      'setter',
      'lambda_named',
      'module',
      'member',
    ]);
  });

  it('answers with one envelope, and its cursor continues over MCP', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(DECLS),
      ),
    );
    const first = await client.callTool({
      name: 'find_symbol',
      arguments: { query: 'run_', limit: 2 },
    });
    expect(first.isError).not.toBe(true);
    const env = envelopeOf(first);
    expect(env).toMatchObject({ status: 'ready', partial: false, truncated: true });
    const cursor = isRecord(env) ? env['cursor'] : null;
    expect(typeof cursor).toBe('string');
    const second = envelopeOf(
      await client.callTool({
        name: 'find_symbol',
        arguments: { query: 'run_', limit: 2, cursor },
      }),
    );
    expect(second).toMatchObject({
      truncated: false,
      cursor: null,
      result: { total: 3, offset: 2, rows: [{ id: 'a.py:METHOD:run_three', match: 'prefix' }] },
    });
  });

  it('forwards kind, exported_only and path to the tool body (round two)', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(DECLS),
      ),
    );
    const total = async (args: Record<string, unknown>): Promise<unknown> => {
      const env = envelopeOf(await client.callTool({ name: 'find_symbol', arguments: args }));
      const result = isRecord(env) ? env['result'] : undefined;
      return isRecord(result) ? result['total'] : undefined;
    };
    expect(await total({ query: 'run_' })).toBe(3);
    expect(await total({ query: 'run_', kind: 'class' })).toBe(0);
    expect(await total({ query: 'run_', exported_only: true })).toBe(0);
    expect(await total({ query: 'run_', path: 'b.py' })).toBe(0);
    expect(await total({ query: 'run_', kind: 'function', path: 'a.py' })).toBe(3);
  });

  it('is an error result carrying a graph-unavailable envelope while no graph is open', async () => {
    const client = await connected(
      source(
        () => STARTING,
        () => Promise.resolve(null),
      ),
    );
    const result = await client.callTool({ name: 'find_symbol', arguments: { query: 'x' } });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      status: 'starting',
      result: null,
      error: { code: 'graph-unavailable', message: 'no graph is open yet (state starting)' },
    });
  });

  it.each([
    ['no query', {}],
    ['an empty query', { query: '' }],
    ['limit 0', { query: 'x', limit: 0 }],
    ['limit 101', { query: 'x', limit: 101 }],
    ['an unknown kind', { query: 'x', kind: 'variable' }],
  ])('refuses %s before any tool body runs (I-5 as amended)', async (_what, args) => {
    let reads = 0;
    const client = await connected(
      source(
        () => READY,
        () => {
          reads += 1;
          return Promise.resolve(DECLS);
        },
      ),
    );
    const result = await client.callTool({ name: 'find_symbol', arguments: args });
    expect(result.isError).toBe(true);
    expect(reads).toBe(0);
  });
});
