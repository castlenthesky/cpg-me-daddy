// buildServer (U10.1.1, parts 1b.1, 1b.2, 1c and 2a, C-MCP I-1, I-5, I-7, I-24): the static manifest,
// the annotations, each tool's published input schema (C-MCP tools), one envelope per call, and the
// cpg://schema resource, driven in-process by the SDK's own client over a linked in-memory pair.

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { QueryResult } from '@cpg/engine';
import { CPG_SCHEMA } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import { afterEach, describe, expect, it } from 'vitest';
import type { GraphSource, SourceStatus } from './graph-source';
import { schemaText } from './schema';
import { QUERY_CYPHER_EXAMPLES, TRUST_COUNTER_QUERY } from './cypher';
import { buildServer, MAX_TOOLS, TOOLS, toolResult } from './server';
import { PATH_INVALID, PATH_NOTES, PATH_VERDICTS } from './path';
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
  return {
    status,
    read,
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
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
    // U10.1.2's order (sprint 90g): symbol_details after find_symbol, list_files after file_outline;
    // sprint 90h: imports, then importers, after list_files; sprint 90j: query_cypher last (U10.1.2).
    // Eleven of MAX_TOOLS 12.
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

async function schemaOf(name: string) {
  const { tools } = await (
    await connected(
      source(
        () => STARTING,
        () => Promise.resolve(null),
      ),
    )
  ).listTools();
  return tools.find((t) => t.name === name)?.inputSchema;
}

describe('file_outline and wait_for_ready over MCP (part 1b.2)', () => {
  // The workspace /ws does not exist on disk, so a.py is `deleted`: the graph holds it, the disk not.
  const OUTLINE: GraphPayload = {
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

  it('publishes file_outline input schema: path required, the bounds', async () => {
    const schema = await schemaOf('file_outline');
    expect(schema?.required).toEqual(['path']);
    expect(schema?.properties).toMatchObject({
      path: { type: 'string', minLength: 1, maxLength: 4096 },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      cursor: { type: 'string', minLength: 1 },
    });
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual(['cursor', 'limit', 'path']);
  });

  it('publishes wait_for_ready input schema: nothing required, the bounds', async () => {
    const schema = await schemaOf('wait_for_ready');
    expect(schema?.required ?? []).toEqual([]);
    expect(schema?.properties).toMatchObject({
      paths: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 4096 },
        minItems: 1,
        maxItems: 50,
      },
      timeout_ms: { type: 'integer', minimum: 0, maximum: 30_000 },
    });
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual(['paths', 'timeout_ms']);
  });

  it('outlines a file over MCP, forwarding path, limit and the cursor', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(OUTLINE),
      ),
    );
    const first = await client.callTool({
      name: 'file_outline',
      arguments: { path: '/ws/a.py', limit: 2 },
    });
    expect(first.isError).not.toBe(true);
    const env = envelopeOf(first);
    expect(env).toMatchObject({
      status: 'ready',
      truncated: true,
      result: { path: 'a.py', freshness: 'deleted', total: 3, offset: 0 },
    });
    // Not fresh: stale_nodes are the page's two rows, not the answer's three (round two).
    expect(isRecord(env) ? env['stale_nodes'] : undefined).toStrictEqual([
      'a.py:METHOD:run_one',
      'a.py:METHOD:run_two',
    ]);
    const cursor = isRecord(env) ? env['cursor'] : null;
    const second = envelopeOf(
      await client.callTool({
        name: 'file_outline',
        arguments: { path: 'a.py', limit: 2, cursor },
      }),
    );
    expect(second).toMatchObject({
      truncated: false,
      cursor: null,
      result: { offset: 2, rows: [{ id: 'a.py:METHOD:run_three', depth: 0, parent: null }] },
    });
  });

  it('is an error result carrying an invalid-path envelope for a path outside the workspace', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(OUTLINE),
      ),
    );
    const result = await client.callTool({ name: 'file_outline', arguments: { path: '../a.py' } });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      result: null,
      error: { code: 'invalid-path', message: 'not a path inside the workspace: ../a.py' },
    });
  });

  it('waits over MCP, forwarding paths and timeout_ms', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(OUTLINE),
      ),
    );
    const none = envelopeOf(await client.callTool({ name: 'wait_for_ready', arguments: {} }));
    expect(none).toMatchObject({ status: 'ready', result: { ready: true, files: [] } });
    const result = await client.callTool({
      name: 'wait_for_ready',
      arguments: { paths: ['a.py', 'b.py'], timeout_ms: 0 },
    });
    expect(result.isError).not.toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      result: {
        ready: false,
        files: [
          { path: 'a.py', freshness: 'deleted' },
          { path: 'b.py', freshness: 'absent' },
        ],
      },
    });
  });

  it.each([
    ['file_outline', 'no path', {}],
    ['file_outline', 'an empty path', { path: '' }],
    ['file_outline', 'a path over 4096', { path: 'a'.repeat(4097) }],
    ['file_outline', 'limit 0', { path: 'a.py', limit: 0 }],
    ['file_outline', 'limit 501', { path: 'a.py', limit: 501 }],
    ['file_outline', 'an empty cursor', { path: 'a.py', cursor: '' }],
    ['wait_for_ready', 'no paths in the list', { paths: [] }],
    ['wait_for_ready', 'an empty path', { paths: [''] }],
    [
      'wait_for_ready',
      '51 paths',
      { paths: Array.from({ length: 51 }, (_, i) => `f${String(i)}.py`) },
    ],
    ['wait_for_ready', 'timeout_ms -1', { timeout_ms: -1 }],
    ['wait_for_ready', 'timeout_ms 30001', { timeout_ms: 30_001 }],
    ['wait_for_ready', 'a fractional timeout_ms', { timeout_ms: 1.5 }],
  ])('%s refuses %s before any tool body runs (I-5 as amended)', async (name, _what, args) => {
    let reads = 0;
    let states = 0;
    const client = await connected(
      source(
        () => {
          states += 1;
          return READY;
        },
        () => {
          reads += 1;
          return Promise.resolve(OUTLINE);
        },
      ),
    );
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(reads).toBe(0);
    expect(states).toBe(0);
  });
});

describe('callers_of, callees_of and cpg://schema over MCP (part 1c)', () => {
  const CALLS: GraphPayload = {
    seq: -1,
    nodes: [
      { id: 'file:a.py', type: 'FILE', data: { path: 'a.py', revision_id: 'R' } },
      {
        id: 'f',
        type: 'METHOD',
        data: { name: 'f', kind: 'function', file: 'a.py', revision_id: 'R', status: 'ready' },
      },
      { id: 'S:f', type: 'SYMBOL', data: { fqn: '`a.py`/f().' } },
      ...[1, 2, 3].map((i) => ({
        id: `c${String(i)}`,
        type: 'CALL',
        data: {
          callee_name: 'f',
          kind: 'call',
          args_count: 0,
          file: 'a.py',
          range: `${String(i + 5)}:0-${String(i + 5)}:3`,
          revision_id: 'R',
          status: 'ready',
        },
      })),
    ],
    edges: [
      { source: 'f', target: 'S:f', type: 'DEFINES' },
      ...[1, 2, 3].map((i) => ({
        source: `c${String(i)}`,
        target: 'S:f',
        type: 'CALLS',
        data: { status: 'resolved' },
      })),
      ...[1, 2, 3].map((i) => ({ source: `c${String(i)}`, target: 'f', type: 'IN_SCOPE' })),
    ],
  };

  it.each([['callers_of'], ['callees_of']])(
    'publishes %s input schema: target required, the bounds',
    async (name) => {
      const schema = await schemaOf(name);
      expect(schema?.required).toEqual(['target']);
      expect(schema?.properties).toMatchObject({
        target: { type: 'string', minLength: 1, maxLength: 4096 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        cursor: { type: 'string', minLength: 1 },
      });
      expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
        'cursor',
        'limit',
        'target',
      ]);
    },
  );

  it('answers callers_of over MCP, forwarding target, limit and the cursor', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(CALLS),
      ),
    );
    const first = envelopeOf(
      await client.callTool({ name: 'callers_of', arguments: { target: 'f', limit: 2 } }),
    );
    expect(first).toMatchObject({
      status: 'ready',
      truncated: true,
      result: { target: { id: 'f', fqn: '`a.py`/f().' }, total: 3, attributed: 3, offset: 0 },
    });
    const cursor = isRecord(first) ? first['cursor'] : null;
    const second = envelopeOf(
      await client.callTool({ name: 'callers_of', arguments: { target: 'f', cursor } }),
    );
    expect(second).toMatchObject({
      truncated: false,
      result: { offset: 2, rows: [{ id: 'c3', attributed: true, caller: { id: 'f' } }] },
    });
  });

  it('answers callees_of over MCP, forwarding target, limit and the cursor', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(CALLS),
      ),
    );
    const first = envelopeOf(
      await client.callTool({ name: 'callees_of', arguments: { target: '`a.py`/f().', limit: 1 } }),
    );
    expect(first).toMatchObject({
      truncated: true,
      result: { target: { id: 'f' }, total: 3, rows: [{ id: 'c1' }] },
    });
    const cursor = isRecord(first) ? first['cursor'] : null;
    const second = envelopeOf(
      await client.callTool({
        name: 'callees_of',
        arguments: { target: '`a.py`/f().', limit: 1, cursor },
      }),
    );
    expect(second).toMatchObject({
      result: {
        offset: 1,
        rows: [
          {
            id: 'c2',
            resolution: 'resolved',
            callees: [{ fqn: '`a.py`/f().', declaration: { id: 'f' } }],
          },
        ],
      },
    });
  });

  it.each([
    ['callers_of', 'no target', {}],
    ['callers_of', 'an empty target', { target: '' }],
    ['callers_of', 'a target over 4096', { target: 'a'.repeat(4097) }],
    ['callers_of', 'limit 0', { target: 'f', limit: 0 }],
    ['callers_of', 'limit 201', { target: 'f', limit: 201 }],
    ['callers_of', 'a fractional limit', { target: 'f', limit: 1.5 }],
    ['callers_of', 'an empty cursor', { target: 'f', cursor: '' }],
    ['callees_of', 'no target', {}],
    ['callees_of', 'an empty target', { target: '' }],
    ['callees_of', 'a target over 4096', { target: 'a'.repeat(4097) }],
    ['callees_of', 'limit 0', { target: 'f', limit: 0 }],
    ['callees_of', 'limit 201', { target: 'f', limit: 201 }],
    ['callees_of', 'an empty cursor', { target: 'f', cursor: '' }],
  ])('%s refuses %s before any tool body runs (I-5 as amended)', async (name, _what, args) => {
    let reads = 0;
    let states = 0;
    const client = await connected(
      source(
        () => {
          states += 1;
          return READY;
        },
        () => {
          reads += 1;
          return Promise.resolve(CALLS);
        },
      ),
    );
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(reads).toBe(0);
    expect(states).toBe(0);
  });

  it('lists and reads cpg://schema before the store attaches, never touching the source', async () => {
    let touched = 0;
    const client = await connected(
      source(
        () => {
          touched += 1;
          return STARTING;
        },
        () => {
          touched += 1;
          return Promise.resolve(null);
        },
      ),
    );
    const { resources } = await client.listResources();
    expect(resources).toHaveLength(1);
    expect(resources[0]).toMatchObject({
      uri: 'cpg://schema',
      name: 'schema',
      title: 'CPG schema',
      mimeType: 'application/json',
    });
    expect(typeof resources[0]?.description).toBe('string');
    const read = await client.readResource({ uri: 'cpg://schema' });
    expect(read.contents).toStrictEqual([
      { uri: 'cpg://schema', mimeType: 'application/json', text: schemaText() },
    ]);
    expect(touched).toBe(0);
  });
});

// Sprint 90e (controller decisions 265, 266): each tool description says what an agent meets.
const described = (name: string): string => String(TOOLS.find((t) => t.name === name)?.description);

describe('the not-ready wording in the descriptions (sprint 90e)', () => {
  it('ends find_symbol, imports, importers, callers_of and callees_of with one same not_ready sentence', () => {
    // Sprint 90h: imports and importers carry I-27's not_ready too (decision 269).
    const ends = ['find_symbol', 'imports', 'importers', 'callers_of', 'callees_of'].map((name) => {
      const text = described(name);
      return text.slice(text.indexOf(' When the graph holds code files that are not ready'));
    });
    expect(ends[0]).toContain('partial is true and not_ready gives how many');
    expect(ends[0]).toContain('graph_status');
    expect(new Set(ends).size).toBe(1);
  });

  it('names error_files and not_ready_files in graph_status, error_reason in file_outline', () => {
    expect(described('graph_status')).toContain('error_files');
    expect(described('graph_status')).toContain('not_ready_files');
    expect(described('file_outline')).toContain('error_reason');
    expect(described('file_outline')).toContain('partial');
  });

  it('names stale_files and stale_reason where a stale file shows (sprint 90h)', () => {
    expect(described('graph_status')).toContain('stale_files');
    expect(described('graph_status')).toContain('stale_reason');
    for (const name of ['file_outline', 'symbol_details', 'list_files', 'imports']) {
      expect(described(name)).toContain('stale_reason');
    }
    // The not_ready sentence points at both lists graph_status now gives.
    expect(described('find_symbol')).toContain('graph_status lists the failed and the stale ones');
  });
});

const doc = (type: string): string => CPG_SCHEMA.edges.find((e) => e.type === type)?.doc ?? '';

// Issue 127: an agent reads CALLS edges as the whole truth unless the text says they are not.
describe('a missing edge is no proof, in the texts an agent reads (C-MCP I-37)', () => {
  it('query_cypher says so, names the counts and how to list them, and why partial stays false', () => {
    const d = described('query_cypher');
    for (const phrase of [
      'No CALLS or REFERENCES edge does not mean no call or use',
      'trust.unlinked_calls',
      'by_reason',
      'external',
      'list_by_name',
      'partial does not count them',
    ]) {
      expect(d).toContain(phrase);
    }
  });

  it('graph_status names its counts', () => {
    expect(described('graph_status')).toContain('unlinked_calls');
  });

  it('cpg://schema says so on CALLS and on REFERENCES', () => {
    for (const type of ['CALLS', 'REFERENCES']) {
      expect(doc(type)).toMatch(/does not mean/);
      expect(schemaText()).toContain(JSON.stringify(doc(type)));
    }
    expect(doc('CALLS')).toContain('resolution_reason');
  });
});

// Sprint 90g (U10.1 part 2a, C-MCP I-28, I-29): symbol_details and list_files over MCP. The workspace
// /ws does not exist on disk, so a.py is `deleted`: the graph holds it, the disk not, and every node of
// a symbol_details answer on it is stale (I-28).
describe('symbol_details and list_files over MCP (part 2a)', () => {
  const PART2A: GraphPayload = {
    seq: -1,
    nodes: [
      {
        id: 'file:a.py',
        type: 'FILE',
        data: { path: 'a.py', language: 'python', status: 'ready', revision_id: 'R', version: 1 },
      },
      {
        id: 'file:b.py',
        type: 'FILE',
        data: { path: 'b.py', language: 'python', status: 'error', error_reason: 'no-tree: x' },
      },
      { id: 'file:c.txt', type: 'FILE', data: { path: 'c.txt' } },
      {
        id: 'f',
        type: 'METHOD',
        data: {
          name: 'f',
          kind: 'function',
          file: 'a.py',
          revision_id: 'R',
          status: 'ready',
          range: '1:0-2:0',
        },
      },
      {
        id: 'p',
        type: 'PARAM',
        data: { name: 'x', ordinal: 0, file: 'a.py', revision_id: 'R', range: '1:6-1:7' },
      },
    ],
    edges: [{ source: 'f', target: 'p', type: 'HAS_PARAM' }],
  };

  it('publishes symbol_details input schema: target required, the bounds', async () => {
    const schema = await schemaOf('symbol_details');
    expect(schema?.required).toEqual(['target']);
    expect(schema?.properties).toMatchObject({
      target: { type: 'string', minLength: 1, maxLength: 4096 },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      cursor: { type: 'string', minLength: 1 },
    });
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual(['cursor', 'limit', 'target']);
  });

  it('publishes list_files input schema: nothing required, the bounds and the status values', async () => {
    const schema = await schemaOf('list_files');
    expect(schema?.required ?? []).toEqual([]);
    expect(schema?.properties).toMatchObject({
      path: { type: 'string', minLength: 1, maxLength: 4096 },
      language: { type: 'string', minLength: 1, maxLength: 200 },
      status: { enum: ['ready', 'indexing', 'stale', 'error', 'unparsed', 'not_ready'] },
      limit: { type: 'integer', minimum: 1, maximum: 500 },
      cursor: { type: 'string', minLength: 1 },
    });
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
      'cursor',
      'language',
      'limit',
      'path',
      'status',
    ]);
  });

  it('answers symbol_details over MCP, forwarding the target', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(PART2A),
      ),
    );
    const result = await client.callTool({ name: 'symbol_details', arguments: { target: 'f' } });
    expect(result.isError).toBeUndefined();
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      partial: true,
      stale_nodes: ['f', 'p'],
      result: {
        target: { id: 'f', name: 'f', kind: 'function', fqn: null, file: 'a.py' },
        declaration: { id: 'f', parent: null },
        freshness: 'deleted',
        parameters: [{ id: 'p', name: 'x', ordinal: 0, stale: false }],
        total: 0,
        rows: [],
      },
    });
  });

  it('answers list_files over MCP, forwarding the filters, limit and the cursor', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(PART2A),
      ),
    );
    const first = envelopeOf(
      await client.callTool({ name: 'list_files', arguments: { language: 'python', limit: 1 } }),
    );
    expect(first).toMatchObject({
      status: 'ready',
      partial: false,
      truncated: true,
      result: { total: 2, offset: 0, rows: [{ id: 'file:a.py', path: 'a.py' }] },
    });
    const cursor = isRecord(first) ? first['cursor'] : null;
    const second = envelopeOf(
      await client.callTool({ name: 'list_files', arguments: { language: 'python', cursor } }),
    );
    expect(second).toMatchObject({
      truncated: false,
      cursor: null,
      result: {
        offset: 1,
        rows: [{ id: 'file:b.py', path: 'b.py', status: 'error', error_reason: 'no-tree: x' }],
      },
    });
    const errors = envelopeOf(
      await client.callTool({ name: 'list_files', arguments: { status: 'error' } }),
    );
    expect(errors).toMatchObject({ result: { total: 1, rows: [{ path: 'b.py' }] } });
  });

  it.each([
    ['symbol_details', 'no target', {}],
    ['symbol_details', 'an empty target', { target: '' }],
    ['symbol_details', 'a target over 4096', { target: 'a'.repeat(4097) }],
    ['symbol_details', 'limit 0', { target: 'f', limit: 0 }],
    ['symbol_details', 'limit 501', { target: 'f', limit: 501 }],
    ['symbol_details', 'a fractional limit', { target: 'f', limit: 1.5 }],
    ['symbol_details', 'an empty cursor', { target: 'f', cursor: '' }],
    ['list_files', 'an empty path', { path: '' }],
    ['list_files', 'a path over 4096', { path: 'a'.repeat(4097) }],
    ['list_files', 'an empty language', { language: '' }],
    ['list_files', 'a language over 200', { language: 'a'.repeat(201) }],
    ['list_files', 'an unknown status', { status: 'broken' }],
    ['list_files', 'limit 0', { limit: 0 }],
    ['list_files', 'limit 501', { limit: 501 }],
    ['list_files', 'an empty cursor', { cursor: '' }],
  ])('%s refuses %s before any tool body runs (I-5 as amended)', async (name, _what, args) => {
    let reads = 0;
    let states = 0;
    const client = await connected(
      source(
        () => {
          states += 1;
          return READY;
        },
        () => {
          reads += 1;
          return Promise.resolve(PART2A);
        },
      ),
    );
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(reads).toBe(0);
    expect(states).toBe(0);
  });

  it('says in symbol_details what makes it partial, and when it carries not_ready', () => {
    const text = described('symbol_details');
    for (const word of [
      'freshness',
      'parameters',
      'members',
      'error_reason',
      'partial',
      'not_ready',
    ]) {
      expect(text).toContain(word);
    }
  });

  it('names in list_files every status filter and error_reason', () => {
    const text = described('list_files');
    for (const word of ['error_reason', 'unparsed', 'not_ready', 'graph_status']) {
      expect(text).toContain(word);
    }
  });
});

// Sprint 90h (U10.1 part 2b, C-MCP I-30, I-31; controller decisions 269, 273): imports and importers
// over MCP. a.py's one import names g, which the graph resolves to b.py's g: one IMPORTS edge, so the
// site pairs with it. /ws is not on disk, so a.py is `deleted` and imports names its row stale (I-30);
// importers reads no disk. Expected values by imports.ts's and importers.ts's docs, by hand.
describe('imports and importers over MCP (part 2b)', () => {
  const PART2B: GraphPayload = {
    seq: -1,
    nodes: [
      {
        id: 'file:a.py',
        type: 'FILE',
        data: { path: 'a.py', language: 'python', status: 'ready', revision_id: 'RA', version: 1 },
      },
      {
        id: 'file:b.py',
        type: 'FILE',
        data: { path: 'b.py', language: 'python', status: 'ready', revision_id: 'RB', version: 1 },
      },
      {
        id: 'imp',
        type: 'IMPORT',
        data: {
          file: 'a.py',
          revision_id: 'RA',
          status: 'ready',
          range: '1:0-1:15',
          source_text: 'from b import g',
          bound_names: ['g'],
          bound_imports: ['g'],
        },
      },
      {
        id: 'g',
        type: 'METHOD',
        data: {
          name: 'g',
          kind: 'function',
          file: 'b.py',
          revision_id: 'RB',
          status: 'ready',
          range: '1:0-2:0',
        },
      },
      { id: 'sym:b.g', type: 'SYMBOL', data: { fqn: 'b.g' } },
    ],
    edges: [
      { source: 'g', target: 'sym:b.g', type: 'DEFINES' },
      { source: 'imp', target: 'sym:b.g', type: 'IMPORTS', data: { status: 'resolved' } },
    ],
  };
  const EDGE = {
    symbol: 'sym:b.g',
    fqn: 'b.g',
    status: 'resolved',
    declaration: { id: 'g', name: 'g', kind: 'function', file: 'b.py' },
  };

  it.each(['imports', 'importers'])(
    'publishes %s input schema: path required, the bounds',
    async (name) => {
      const schema = await schemaOf(name);
      expect(schema?.required).toEqual(['path']);
      expect(schema?.properties).toMatchObject({
        path: { type: 'string', minLength: 1, maxLength: 4096 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        cursor: { type: 'string', minLength: 1 },
      });
      expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual(['cursor', 'limit', 'path']);
    },
  );

  // ND-17 (U8b): graph_status describes its packages.
  it('graph_status names packages and their coupling', () => {
    expect(described('graph_status')).toContain(
      'packages lists the packages this workspace declares (first_party: each purl, name, ecosystem, root directory and how many import statements import it)',
    );
    expect(described('graph_status')).toContain(
      '(coupling: from, to, imports), most coupled first',
    );
  });

  // ND-17 (U8a): the descriptions name packages, and importers' purl path.
  it('imports names its packages; importers takes a purl as its path', () => {
    expect(described('imports')).toContain(
      'Each statement also lists the packages it imports (packages: each with its purl, name, ecosystem and first_party',
    );
    expect(described('importers')).toContain(
      'path may also be a package purl (pkg:npm/%40scope/name or pkg:pypi/name',
    );
    expect(described('importers')).toContain('the import statements of that package (via package)');
  });

  // ND-17 (U8a): importers answers a purl over MCP.
  it('answers importers of a package over MCP', async () => {
    const purl = 'pkg:npm/%40x/core';
    const payload: GraphPayload = {
      seq: 1,
      nodes: [
        {
          id: 'file:a.ts',
          type: 'FILE',
          data: { path: 'a.ts', language: 'typescript', status: 'ready', revision_id: 'R' },
        },
        { id: purl, type: 'PACKAGE', data: { purl, name: '@x/core', ecosystem: 'npm' } },
        {
          id: 'i1',
          type: 'IMPORT',
          data: { file: 'a.ts', range: '1:0-1:9', status: 'ready', revision_id: 'R' },
        },
      ],
      edges: [{ source: 'i1', target: purl, type: 'IMPORTS_PACKAGE' }],
    };
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(payload),
      ),
    );
    const result = await client.callTool({ name: 'importers', arguments: { path: purl } });
    expect(result.isError).toBeUndefined();
    expect(envelopeOf(result)).toMatchObject({
      result: {
        path: purl,
        package: { purl, name: '@x/core', ecosystem: 'npm', first_party: false },
        total: 1,
        rows: [{ import: 'i1', file: 'a.ts', via: 'package' }],
      },
    });
  });

  it('answers imports over MCP, forwarding the path: the one site paired with the one edge', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(PART2B),
      ),
    );
    const result = await client.callTool({ name: 'imports', arguments: { path: 'a.py' } });
    expect(result.isError).toBeUndefined();
    expect(envelopeOf(result)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: ['imp'],
      truncated: false,
      cursor: null,
      result: {
        path: 'a.py',
        freshness: 'deleted',
        file: {
          language: 'python',
          status: 'ready',
          syntax_error: null,
          unextracted: null,
          version: 1,
          loc: null,
          error_reason: null,
          stale_reason: null,
        },
        total: 1,
        offset: 0,
        rows: [
          {
            id: 'imp',
            range: '1:0-1:15',
            source_text: 'from b import g',
            is_type_only: null,
            is_main_only: false,
            import_fallback: false,
            status: 'ready',
            stale: false,
            damaged: false,
            sites: [
              {
                site: 'imp#0',
                k: 0,
                bound_name: 'g',
                bound_import: 'g',
                whole_module: false,
                answer: 'edge',
                status: 'resolved',
                reason: null,
                target_module: null,
                target: EDGE,
                target_paired: true,
              },
            ],
            edges: [EDGE],
            // BMO-204: PART2B holds no LOADS edge.
            loads: [],
            packages: [],
          },
        ],
      },
    });
  });

  it('answers importers over MCP, forwarding the path: a.py imports b.py by the edge', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(PART2B),
      ),
    );
    const result = await client.callTool({ name: 'importers', arguments: { path: 'b.py' } });
    expect(result.isError).toBeUndefined();
    expect(envelopeOf(result)).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        path: 'b.py',
        file: {
          language: 'python',
          status: 'ready',
          syntax_error: null,
          unextracted: null,
          version: 1,
          loc: null,
          error_reason: null,
          stale_reason: null,
        },
        total: 1,
        offset: 0,
        rows: [
          {
            import: 'imp',
            file: 'a.py',
            range: '1:0-1:15',
            source_text: 'from b import g',
            via: 'edge',
            k: null,
            site: null,
            bound_name: null,
            whole_module: null,
            status: 'resolved',
            reason: null,
            declaration: { id: 'g', name: 'g', kind: 'function', fqn: 'b.g' },
            stale: false,
          },
        ],
        ambiguous: [],
        damaged: [],
      },
    });
  });

  it.each([
    ['imports', 'no path', {}],
    ['imports', 'an empty path', { path: '' }],
    ['imports', 'a path over 4096', { path: 'a'.repeat(4097) }],
    ['imports', 'limit 0', { path: 'a.py', limit: 0 }],
    ['imports', 'limit 501', { path: 'a.py', limit: 501 }],
    ['imports', 'a fractional limit', { path: 'a.py', limit: 1.5 }],
    ['imports', 'an empty cursor', { path: 'a.py', cursor: '' }],
    ['importers', 'no path', {}],
    ['importers', 'an empty path', { path: '' }],
    ['importers', 'a path over 4096', { path: 'a'.repeat(4097) }],
    ['importers', 'limit 0', { path: 'b.py', limit: 0 }],
    ['importers', 'limit 501', { path: 'b.py', limit: 501 }],
    ['importers', 'an empty cursor', { path: 'b.py', cursor: '' }],
  ])('%s refuses %s before any tool body runs (I-5 as amended)', async (name, _what, args) => {
    let reads = 0;
    let states = 0;
    const client = await connected(
      source(
        () => {
          states += 1;
          return READY;
        },
        () => {
          reads += 1;
          return Promise.resolve(PART2B);
        },
      ),
    );
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(reads).toBe(0);
    expect(states).toBe(0);
  });

  it('says plainly in imports that an unpaired target never means an unresolved site (decision 273)', () => {
    const text = described('imports');
    for (const word of ['target_paired', 'edges', 'whole_module', 'target_module', 'freshness']) {
      expect(text).toContain(word);
    }
    expect(text).toContain('that never means the site is unresolved');
    // Round two: a site pairs with its statement's one target whatever that target's status.
    expect(text).toContain('exactly one target, whatever');
    expect(text).not.toContain('single resolved target');
  });

  it('says in importers what is counted, what is listed apart, and what may be missing', () => {
    const text = described('importers');
    // Round two: decision 269 counts a resolved edge, and total counts rows.
    for (const word of [
      'resolved target',
      'ambiguous',
      'never counted',
      'total counts rows',
      'whole_module',
      'damaged',
      'not_ready',
    ]) {
      expect(text).toContain(word);
    }
  });
});

// Sprint 90j (C-MCP I-32, controller decision 280): query_cypher over MCP.
const FALKOR_READY: SourceStatus = { ...READY, store: 'falkor' };
const FILE_COUNTS: QueryResult = {
  columns: ['status', 'language', 'n', 'versions'],
  rows: [{ status: 'ready', language: 'python', n: 2, versions: 2 }],
  rowCount: 1,
  elapsedMs: 1,
};

/** A falkor source whose query answers the counts, `answer` for the agent's query, then the counts. */
/** One write counter reading (sprint 90l): META_DATA's write_seq and created_at. */
const COUNTER: QueryResult = {
  columns: ['write_seq', 'created_at'],
  rows: [{ write_seq: 4, created_at: '2026-12-05T00:00:00.000Z' }],
  rowCount: 1,
  elapsedMs: 1,
};

function cypherSource(
  answer: QueryResult,
  status: SourceStatus = FALKOR_READY,
): {
  source: GraphSource;
  calls: { cypher: string; timeoutMs: number; params: unknown }[];
  states: () => number;
} {
  const calls: { cypher: string; timeoutMs: number; params: unknown }[] = [];
  let states = 0;
  return {
    calls,
    states: () => states,
    source: {
      status: () => {
        states += 1;
        return status;
      },
      read: () => Promise.reject(new Error('read: not used by query_cypher')),
      query: (cypher, timeoutMs, params) => {
        // Sprint 90l: the write counter reads are answered apart and not recorded in calls.
        if (cypher === TRUST_COUNTER_QUERY) return Promise.resolve(COUNTER);
        calls.push({ cypher, timeoutMs, params });
        return Promise.resolve(calls.length === 2 ? answer : FILE_COUNTS);
      },
      analyzeConfig: () => null,
      close: () => Promise.resolve(),
    },
  };
}

describe('query_cypher over MCP (sprint 90j)', () => {
  it('publishes its input schema: query required, the bounds', async () => {
    const schema = await schemaOf('query_cypher');
    expect(schema?.required).toEqual(['query']);
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
      'params',
      'query',
      'timeout_ms',
    ]);
    expect(schema?.properties).toMatchObject({
      query: { type: 'string', maxLength: 16_384 },
      timeout_ms: { type: 'integer', minimum: 1, maximum: 30_000 },
      params: { type: 'object' },
    });
  });

  it.each([
    ['no query', {}],
    ['an empty query', { query: '' }],
    ['a query of spaces', { query: '  \n ' }],
    ['a query over 16384', { query: 'R'.repeat(16_385) }],
    ['timeout_ms 0', { query: 'RETURN 1', timeout_ms: 0 }],
    ['timeout_ms 30001', { query: 'RETURN 1', timeout_ms: 30_001 }],
    ['a fractional timeout_ms', { query: 'RETURN 1', timeout_ms: 1.5 }],
    ['params that are a list', { query: 'RETURN 1', params: [1] }],
    ['a param name starting with a digit', { query: 'RETURN 1', params: { '1a': 1 } }],
    ['a param name with a dash', { query: 'RETURN 1', params: { 'a-b': 1 } }],
    ['a param name with a quote', { query: 'RETURN 1', params: { 'a"': 1 } }],
    ['a param name of 65 characters', { query: 'RETURN 1', params: { ['a'.repeat(65)]: 1 } }],
    [
      '65 params',
      {
        query: 'RETURN 1',
        params: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`p${i}`, i])),
      },
    ],
    ['a map value', { query: 'RETURN 1', params: { a: { b: 1 } } }],
    ['a list holding a map', { query: 'RETURN 1', params: { a: [{ b: 1 }] } }],
    ['a nested list', { query: 'RETURN 1', params: { a: [[1]] } }],
    ['a list of 1001', { query: 'RETURN 1', params: { a: Array.from({ length: 1001 }, () => 1) } }],
    ['a string value over 16384', { query: 'RETURN 1', params: { a: 's'.repeat(16_385) } }],
  ])('refuses %s before any tool body runs', async (_what, args) => {
    const c = cypherSource({ columns: [], rows: [], rowCount: 0, elapsedMs: 0 });
    const client = await connected(c.source);
    const result = await client.callTool({ name: 'query_cypher', arguments: args });
    expect(result.isError).toBe(true);
    expect(c.calls).toStrictEqual([]);
    expect(c.states()).toBe(0);
  });

  it('accepts every bound at its edge, and runs the body', async () => {
    const c = cypherSource({ columns: [], rows: [], rowCount: 0, elapsedMs: 0 });
    const client = await connected(c.source);
    const params: Record<string, unknown> = Object.fromEntries(
      Array.from({ length: 62 }, (_, i) => [`p${i}`, i]),
    );
    params['_' + 'a'.repeat(63)] = Array.from({ length: 1000 }, () => null);
    params['s'] = 's'.repeat(16_384);
    const result = await client.callTool({
      name: 'query_cypher',
      arguments: { query: 'R'.repeat(16_384), timeout_ms: 30_000, params },
    });
    expect(result.isError).not.toBe(true);
    expect(c.calls[1]).toStrictEqual({ cypher: 'R'.repeat(16_384), timeoutMs: 30_000, params });
  });

  it('answers over MCP, forwarding query, timeout_ms and params', async () => {
    const c = cypherSource({ columns: ['n'], rows: [{ n: 7 }], rowCount: 1, elapsedMs: 2 });
    const client = await connected(c.source);
    const result = await client.callTool({
      name: 'query_cypher',
      arguments: {
        query: 'MATCH (n) WHERE n.name = $name RETURN count(n) AS n',
        timeout_ms: 900,
        params: { name: 'f', ids: [1, 'a', true, null] },
      },
    });
    expect(result.isError).not.toBe(true);
    expect(c.calls[1]).toStrictEqual({
      cypher: 'MATCH (n) WHERE n.name = $name RETURN count(n) AS n',
      timeoutMs: 900,
      params: { name: 'f', ids: [1, 'a', true, null] },
    });
    expect(envelopeOf(result)).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        columns: ['n'],
        rows: [[7]],
        row_count: 1,
        returned: 1,
        elapsed_ms: 2,
        trust: {
          state: 'ready',
          generation: READY.generation,
          counted: 'before-and-after',
          write_seq: { before: 4, after: 4 },
          created_at: '2026-12-05T00:00:00.000Z',
          code_files_not_ready: 0,
          stale_files: 0,
          error_files: 0,
        },
      },
    });
  });

  it('is an error result carrying cypher-needs-falkor on the memory store, and queries nothing', async () => {
    const c = cypherSource({ columns: [], rows: [], rowCount: 0, elapsedMs: 0 }, READY);
    const client = await connected(c.source);
    const result = await client.callTool({
      name: 'query_cypher',
      arguments: { query: 'RETURN 1' },
    });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result)).toMatchObject({ error: { code: 'cypher-needs-falkor' } });
    expect(c.calls).toStrictEqual([]);
  });

  it('names every CPG_SCHEMA node label with its key, and every edge type', () => {
    const d = TOOLS.find((t) => t.name === 'query_cypher')?.description ?? '';
    for (const n of CPG_SCHEMA.nodes) {
      expect(d).toContain(n.key.length > 0 ? `${n.label} (key ${n.key[0] ?? ''})` : n.label);
    }
    for (const e of CPG_SCHEMA.edges) expect(d).toMatch(new RegExp(`\\b${e.type}\\b`));
  });

  it('says what agents must not guess: the store, the refusals, ids, params, paging and trust', () => {
    const d = TOOLS.find((t) => t.name === 'query_cypher')?.description ?? '';
    for (const phrase of [
      'consumers.store: falkor',
      'GRAPH.RO_QUERY',
      'cpg://schema',
      'falkor_internal_from',
      'reuses it after a delete',
      'RETURN a, r, b',
      '$name',
      'no cursor',
      'SKIP and LIMIT',
      'before and after the query',
      'changed during the query',
      'default 5000, at most 30000',
      // Round two (RED review): what each error code covers, what the trust count misses, and the
      // traps a query writer cannot see.
      'query-rejected',
      'query-timeout',
      'its own status property',
      'any write was applied meanwhile',
      'no-write-counter',
      'the counter may move with no change, never miss one',
      'filter on status "resolved"',
      'arrives as an integer',
      'also when no row comes back',
      // F1 (post-implementation, BMO-203): an answer at FalkorDB's reply cap is refused, not cut.
      'reply cap (RESULTSET_SIZE',
      'query-rejected, never cut short',
    ]) {
      expect(d).toContain(phrase);
    }
  });

  it('carries the three examples the integration test runs, each with its query text', () => {
    const d = TOOLS.find((t) => t.name === 'query_cypher')?.description ?? '';
    expect(QUERY_CYPHER_EXAMPLES).toHaveLength(3);
    for (const e of QUERY_CYPHER_EXAMPLES) expect(d).toContain(`${e.what}: ${e.query}`);
    expect(QUERY_CYPHER_EXAMPLES.map((e) => e.query).join(' ')).not.toContain('DEPENDS_ON');
  });

  it('an example that walks CALLS or IMPORTS keeps resolved edges only and follows re-exports', () => {
    const walking = QUERY_CYPHER_EXAMPLES.filter((e) => /\[:(CALLS|IMPORTS)/.test(e.query));
    expect(walking.map((e) => e.what)).toHaveLength(2);
    for (const e of walking) {
      const walks = e.query.match(/\[:(CALLS|IMPORTS)[^\]]*\]/g) ?? [];
      expect(walks.every((w) => w.includes('{status: "resolved"}'))).toBe(true);
      expect(e.query).toContain('[:ALIAS_OF*0..');
    }
  });
});

/** A ready source that counts its reads and answers ONE_FILE. */
function counted() {
  let reads = 0;
  const src = source(
    () => READY,
    () => {
      reads += 1;
      return Promise.resolve(ONE_FILE);
    },
  );
  return { src, reads: () => reads };
}

describe('path_between over MCP (sprint 90k)', () => {
  it('is the twelfth tool, the last AM-3 allows', () => {
    expect(TOOLS.map((t) => t.name).at(-1)).toBe('path_between');
    expect(TOOLS).toHaveLength(MAX_TOOLS);
  });

  // Sprint 90l: to is optional (its absence is the reach mode), with limit and cursor for its page.
  // Reworked in sprint 93c (decision 304, Q1): from is optional beside at, exactly one checked in the body.
  it('publishes its input schema: nothing required, the bounds, at and the layer names', async () => {
    const schema = await schemaOf('path_between');
    expect(schema?.required ?? []).toEqual([]);
    expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual([
      'at',
      'cursor',
      'direction',
      'from',
      'layers',
      'limit',
      'max_depth',
      'max_hops',
      'path',
      'paths',
      'to',
      'view',
    ]);
    expect(schema?.properties).toMatchObject({
      from: { type: 'string', minLength: 1, maxLength: 4096 },
      at: {
        type: 'object',
        required: ['file', 'line'],
        properties: {
          file: { type: 'string', minLength: 1, maxLength: 4096 },
          line: { type: 'integer', minimum: 1 },
          column: { type: 'integer', minimum: 1 },
        },
      },
      to: { type: 'string', minLength: 1, maxLength: 4096 },
      layers: {
        type: 'array',
        minItems: 1,
        maxItems: 6,
        items: { enum: ['calls', 'imports', 'inherits', 'cfg', 'cdg', 'dfg'] },
      },
      direction: { enum: ['forward', 'backward'] },
      max_depth: { type: 'integer', minimum: 1, maximum: 200 },
      paths: { type: 'integer', minimum: 1, maximum: 10 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
      cursor: { type: 'string', minLength: 1 },
      // I2 (decision 359): the reach view and the impact view's narrowing.
      view: { enum: ['impact', 'rows'] },
      max_hops: { type: 'integer', minimum: 1, maximum: 50 },
      path: { type: 'string', minLength: 1, maxLength: 4096 },
    });
  });

  it.each([
    ['no from', { to: 'b' }],
    ['limit 0', { from: 'a', limit: 0 }],
    ['limit 201', { from: 'a', limit: 201 }],
    ['a fractional limit', { from: 'a', limit: 2.5 }],
    ['an empty cursor', { from: 'a', cursor: '' }],
    ['an empty from', { from: '', to: 'b' }],
    ['a to over 4096', { from: 'a', to: 'x'.repeat(4097) }],
    ['no layers', { from: 'a', to: 'b', layers: [] }],
    ['an unknown layer', { from: 'a', to: 'b', layers: ['data'] }],
    [
      'seven layers',
      {
        from: 'a',
        to: 'b',
        layers: ['calls', 'imports', 'inherits', 'cfg', 'cdg', 'dfg', 'calls'],
      },
    ],
    ['an unknown direction', { from: 'a', to: 'b', direction: 'both' }],
    ['max_depth 0', { from: 'a', to: 'b', max_depth: 0 }],
    ['max_depth 201', { from: 'a', to: 'b', max_depth: 201 }],
    ['a fractional max_depth', { from: 'a', to: 'b', max_depth: 1.5 }],
    ['paths 0', { from: 'a', to: 'b', paths: 0 }],
    ['paths 11', { from: 'a', to: 'b', paths: 11 }],
    ['at with no line', { at: { file: 'a.py' } }],
    ['at with no file', { at: { line: 3 } }],
    ['at with an empty file', { at: { file: '', line: 3 } }],
    ['at line 0', { at: { file: 'a.py', line: 0 } }],
    ['at a fractional line', { at: { file: 'a.py', line: 2.5 } }],
    ['at column 0', { at: { file: 'a.py', line: 3, column: 0 } }],
    ['at as a string', { at: 'a.py:3' }],
  ])('refuses %s before any tool body runs', async (_what, args) => {
    const c = counted();
    const client = await connected(c.src);
    const result = await client.callTool({ name: 'path_between', arguments: args });
    expect(result.isError).toBe(true);
    expect(c.reads()).toBe(0);
  });

  it('accepts every bound at its edge and runs the body once: an answer, never an error', async () => {
    const c = counted();
    const client = await connected(c.src);
    const result = await client.callTool({
      name: 'path_between',
      arguments: {
        from: 'f',
        to: 'x'.repeat(4096),
        layers: ['calls', 'imports', 'inherits', 'cfg', 'cdg', 'dfg'],
        direction: 'backward',
        max_depth: 200,
        paths: 10,
      },
    });
    expect(result.isError).not.toBe(true);
    expect(c.reads()).toBe(1);
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      result: {
        // I2: a FILE stands for its MODULE in every mode; f holds none, so from is unknown.
        from: null,
        to: null,
        layers: ['calls', 'imports', 'inherits', 'cfg', 'cdg', 'dfg'],
        direction: 'backward',
        max_depth: 200,
        found: false,
        verdict: PATH_VERDICTS.noFrom,
        notes: [PATH_NOTES.dfg, PATH_NOTES.statements, PATH_NOTES.noReturn, PATH_NOTES.shortest],
      },
    });
  });

  it('without to, answers the reach mode with its defaults: backward over calls and imports, one read', async () => {
    const c = counted();
    const client = await connected(c.src);
    const result = await client.callTool({
      name: 'path_between',
      arguments: { from: 'f', limit: 200 },
    });
    expect(result.isError).not.toBe(true);
    expect(c.reads()).toBe(1);
    expect(envelopeOf(result)).toMatchObject({
      status: 'ready',
      // I2 (decision 359): the default view over calls and imports is impact; the FILE f holds no
      // MODULE, so from is unknown.
      result: {
        mode: 'impact',
        from: null,
        layers: ['calls', 'imports'],
        direction: 'backward',
        max_depth: 40,
        complete: false,
        verdict: PATH_VERDICTS.noFrom,
      },
    });
  });

  it.each([
    ['paths without to', { from: 'f', paths: 2 }, PATH_INVALID.pathsInReach],
    ['limit with to', { from: 'f', to: 'g', limit: 5 }, PATH_INVALID.pagingInPath],
    ['cursor with to', { from: 'f', to: 'g', cursor: 'abc' }, PATH_INVALID.pagingInPath],
  ])(
    '%s: invalid-arguments, an envelope (not a protocol error), nothing read',
    async (_w, args, message) => {
      const c = counted();
      const client = await connected(c.src);
      const result = await client.callTool({ name: 'path_between', arguments: args });
      expect(c.reads()).toBe(0);
      expect(envelopeOf(result)).toMatchObject({
        status: 'ready',
        result: null,
        error: { code: 'invalid-arguments', message },
      });
    },
  );

  it('its description says what the reach mode answers and when it is complete', () => {
    const d = TOOLS.find((t) => t.name === 'path_between')?.description ?? '';
    for (const phrase of [
      'Without to',
      'by default backward',
      'over calls and imports',
      'distance',
      'via',
      'certain',
      'complete is true only when the frontier is empty',
      "'every node these layers reach within max_depth'",
      "'a lower bound: the frontier counts what the search could not follow'",
      'limit (default 50, at most 200)',
      'invalid-arguments',
      'a node at max_depth with a step to a node not visited',
    ]) {
      expect(d).toContain(phrase);
    }
  });

  it('its description names the layers, the accuracy rules and what the graph does not write yet', () => {
    const d = TOOLS.find((t) => t.name === 'path_between')?.description ?? '';
    for (const phrase of [
      'only of edges the graph holds',
      'calls',
      'imports',
      'inherits',
      'cfg (CFG)',
      'cdg (CDG)',
      'dfg (REACHING_DEF)',
      'HAS_CALL',
      'HAS_PARAM',
      'crossing call',
      'crossing module-data-flow',
      'the graph does not write ALIAS_OF yet',
      'never one chosen',
      'certain false',
      "'no path among the edges the graph holds'",
      "'no path in these layers'",
      'never unreachable',
      // L6.2b (decision 326e): TypeScript has statement layers; loop 13 decision 589: so has JavaScript.
      'cfg and cdg exist in Python, TypeScript and JavaScript functions with a statement tier',
      'a line inside a function written inline in a statement',
      'direction backward',
      'at most 200',
      'up to 10 shortest paths',
      'not_ready',
    ]) {
      expect(d).toContain(phrase);
    }
    expect(d).not.toContain('no statement layers');
    expect(d).not.toContain('a module or class body, TypeScript)');
  });
});

// ---------------------------------------------------------------------------------------------
// Sprint 93c (controller decision 304, Q5 and Q6): graph_status's findings argument.
// ---------------------------------------------------------------------------------------------
describe('graph_status findings over MCP (sprint 93c)', () => {
  const RULES = [
    'import-cycle',
    'hub',
    'unresolved-import',
    'size',
    'unreachable-code',
    'constant-condition',
    'always-raises',
    // G1a (BMO-215): the eighth rule.
    'centrality',
    // G1b (BMO-216): the ninth.
    'community',
    // ND-17 (U7): the tenth and eleventh.
    'undeclared-dependency',
    'unused-dependency',
    // BMO-226 (U-b): the twelfth.
    'duplicate-definition',
    // Loop 13 decision 625: the thirteenth.
    'unused-function',
    // Loop 14 decision 647: the fourteenth.
    'complexity',
    // Loop 14 decision 651: the fifteenth.
    'cd-depth',
  ];

  // BMO-226 (U-b): the description names duplicate-definition and the Python dunder exemption.
  it('its description names duplicate-definition', () => {
    expect(described('graph_status')).toContain(
      'duplicate-definition: functions with the same name and the same body in more than one module (Python dunder methods such as __init__ are left out)',
    );
  });

  // Loop 13 decision 625: the description names unused-function, what it reports and what it leaves out.
  it('its description names unused-function', () => {
    expect(described('graph_status')).toContain(
      'unused-function: a function that nothing outside the tests calls or uses (one that is exported, or that code the graph cannot see may reach, is left out)',
    );
  });

  // Loop 14 decision 647: the description names complexity, what it ranks and what turns it.
  it('its description names complexity', () => {
    expect(described('graph_status')).toContain(
      'complexity: the functions with the highest cognitive complexity, the hardest to understand, each row giving its cyclomatic complexity, nesting depth, lines and place in the whole workspace (above analyze.rules.complexity.max_cognitive, 15 by default, and at most analyze.rules.complexity.top of them, 25 by default; a path only filters them)',
    );
  });

  // Loop 14 decision 651: the description names cd-depth, what it finds and what turns it.
  it('its description names cd-depth', () => {
    expect(described('graph_status')).toContain(
      'cd-depth: a line that looks as if it always runs and does not, because an exit above can skip it and nothing around it says so, one a function, each row giving how many conditions decide it, the exits and the depth of its function (off by default, on with analyze.rules.cd-depth.enabled; at least analyze.rules.cd-depth.min_hidden conditions that are not around it, 4 by default, at least analyze.rules.cd-depth.min_buried silent exits that skip it from under two of those, 1 by default, and at most analyze.rules.cd-depth.top rows, 25 by default; a function above the floor of complexity is left out)',
    );
  });

  // ND-17 (U7): the description names the dependency rules and what each reads.
  it('its description names the dependency rules', () => {
    const d = described('graph_status');
    expect(d).toContain(
      'undeclared-dependency: an import of a package (first-party or external) that the manifest governing its file does not require',
    );
    expect(d).toContain(
      'unused-dependency: an npm package in the dependencies of a package.json that no import under it uses',
    );
  });

  // G1a (controller decision 355d Q5, Q8): the description names centrality, says how to ask for it
  // alone, and that a path filters its workspace-wide lists rather than ranking within the path.
  it('its description names centrality, how to ask for it alone, and what a path does to it', () => {
    const d = described('graph_status');
    expect(d).toContain('centrality: the most central modules, functions and classes');
    expect(d).toContain('PageRank, betweenness, in-degree and out-degree');
    expect(d).toContain('ask for it alone with rules ["centrality"]');
    expect(d).toContain('a path only filters those workspace-wide lists');
  });

  // G1b (controller decision 355f): the description names community, says what cohesion is, how to ask
  // for it alone, and how to get module communities only (a config key the server reads at start).
  it('its description names community, cohesion, how to ask for it alone and for modules only', () => {
    const d = described('graph_status');
    expect(d).toContain(
      'community: the largest communities of modules and of functions and classes',
    );
    expect(d).toContain(
      'its cohesion (the share of the edges touching the community that stay inside it)',
    );
    expect(d).toContain('its package directories and its top members by degree');
    expect(d).toContain('ask for it alone with rules ["community"]');
    expect(d).toContain('set analyze.rules.community.functions: false in cpg.config.yaml');
    expect(d).toContain('which the server reads when it starts');
  });

  // Loop 14 decision 657: what "at least" on a hub or centrality row means, and the keys that set it.
  it('its description says when a hub or centrality number is a lower bound', () => {
    expect(described('graph_status')).toContain(
      'A hub or centrality number of a function or class that unresolved calls leave open says at least, with how many of them write its name or are its own (analyze.rules.hub.min_resolved and analyze.rules.centrality.min_resolved, 0.8 by default).',
    );
  });

  // BMO-225 follow-up: module communities leave out barrels and shared foundations.
  it('its description notes that module communities leave out barrels and shared foundations', () => {
    expect(described('graph_status')).toContain(
      'Module communities leave out re-export-only barrels and shared foundations (modules imported by more than analyze.rules.community.foundation modules, 30 by default), and a community row of its own lists the foundations.',
    );
  });

  it('publishes findings as an optional object: path, rules, limit and cursor', async () => {
    const schema = await schemaOf('graph_status');
    expect(schema?.required ?? []).toEqual([]);
    expect(Object.keys(schema?.properties ?? {})).toEqual(['findings']);
    expect(schema?.properties).toMatchObject({
      findings: {
        type: 'object',
        properties: {
          path: { type: 'string', minLength: 1, maxLength: 4096 },
          rules: { type: 'array', minItems: 1, maxItems: 15, items: { enum: RULES } },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          cursor: { type: 'string', minLength: 1 },
        },
      },
    });
  });

  it.each([
    ['an unknown rule', { findings: { rules: ['dead-code'] } }],
    ['no rules', { findings: { rules: [] } }],
    ['limit 0', { findings: { limit: 0 } }],
    ['limit 201', { findings: { limit: 201 } }],
    ['an empty path', { findings: { path: '' } }],
    ['findings as a string', { findings: 'all' }],
  ])('refuses %s before any tool body runs', async (_what, args) => {
    const c = counted();
    const client = await connected(c.src);
    const result = await client.callTool({ name: 'graph_status', arguments: args });
    expect(result.isError).toBe(true);
    expect(c.reads()).toBe(0);
  });

  it('describes findings, their frontier and complete', () => {
    for (const word of ['findings', 'cpg analyze', 'frontier', 'complete', 'fresh']) {
      expect(described('graph_status')).toContain(word);
    }
  });

  it('without findings the answer has no findings key; with them, null while no config is loaded', async () => {
    const client = await connected(
      source(
        () => READY,
        () => Promise.resolve(ONE_FILE),
      ),
    );
    const plain = envelopeOf(await client.callTool({ name: 'graph_status', arguments: {} }));
    expect(JSON.stringify(plain)).not.toContain('"findings"');
    const asked = envelopeOf(
      await client.callTool({ name: 'graph_status', arguments: { findings: {} } }),
    );
    expect(asked).toMatchObject({ truncated: false, cursor: null, result: { findings: null } });
  });
});

describe('path_between at over MCP (sprint 93c)', () => {
  it('describes at, the four questions, located and no-statement-tier', () => {
    for (const word of [
      'at { file, line, column? }',
      'what reaches this use',
      'what this definition reaches',
      'what controls this statement',
      'what this statement controls',
      'located',
      'candidates',
      'no-statement-tier',
      'variables',
    ]) {
      expect(described('path_between')).toContain(word);
    }
  });

  it('from and at together are invalid-arguments, read nothing', async () => {
    const c = counted();
    const client = await connected(c.src);
    const result = await client.callTool({
      name: 'path_between',
      arguments: { from: 'a', at: { file: 'a.py', line: 1 } },
    });
    expect(result.isError).toBe(true);
    expect(envelopeOf(result)).toMatchObject({
      error: { code: 'invalid-arguments', message: PATH_INVALID.fromOrAt },
    });
    expect(c.reads()).toBe(0);
  });
});
