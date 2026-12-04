// The MCP server instance (U10.1.1, C-MCP; AM-3, AM-6): a static tool manifest registered before the
// store attaches, so tools/list never waits on it. Inputs are validated by zod at this boundary.

import { McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { graphStatus } from './answers';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';

/** AM-3: never more than 12 tools (Cursor drops past ~40 across servers; OpenAI advises < 20). */
export const MAX_TOOLS = 12;

/** The manifest, in tools/list order. Every tool is read-only and reaches only this workspace. */
export const TOOLS = [
  {
    name: 'graph_status',
    title: 'Graph status',
    description:
      'The state of this workspace graph: starting, indexing, ready or error (with why), the store (memory or falkor), the engine, the config file, and node and edge counts by label, edge type and node status. Call it first.',
    inputSchema: z.object({}),
  },
] as const;

/** One envelope as a tool result: its JSON the one text content, isError exactly with an error. */
// SEAT
export function toolResult(envelope: Envelope): CallToolResult {
  void envelope;
  throw new Error('SEAT: toolResult (U10.1.1)');
}

/**
 * A server named `cpg` at `version` with TOOLS registered in order, each with the annotations
 * readOnlyHint true, destructiveHint false, idempotentHint true and openWorldHint false. A handler
 * never throws: a rejection becomes a `read-failed` envelope with the error's message, under the
 * source's state.
 */
// SEAT
export function buildServer(source: GraphSource, version: string): McpServer {
  void [McpServer, graphStatus, source, version];
  throw new Error('SEAT: buildServer (U10.1.1)');
}
