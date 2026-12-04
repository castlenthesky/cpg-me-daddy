// The MCP server instance (U10.1.1, C-MCP; AM-3, AM-6): a static tool manifest registered before the
// store attaches, so tools/list never waits on it. Inputs are validated by zod at this boundary.

import { McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { graphStatus } from './answers';
import { errorEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState } from './graph-source';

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

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Each tool's body, by name: a tool in TOOLS without one does not compile. */
const ANSWERS: Record<(typeof TOOLS)[number]['name'], (source: GraphSource) => Promise<Envelope>> =
  {
    graph_status: graphStatus,
  };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One envelope as a tool result: its JSON the one text content, isError exactly with an error. */
// REAL
export function toolResult(envelope: Envelope): CallToolResult {
  const content = [{ type: 'text' as const, text: JSON.stringify(envelope) }];
  if (envelope.error === undefined) return { content };
  return { content, isError: true };
}

/**
 * A server named `cpg` at `version` with TOOLS registered in order, each with the annotations
 * readOnlyHint true, destructiveHint false, idempotentHint true and openWorldHint false. A handler
 * never throws: a rejection becomes a `read-failed` envelope with the error's message, under the
 * source's state.
 */
// REAL
export function buildServer(source: GraphSource, version: string): McpServer {
  const server = new McpServer({ name: 'cpg', version });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: ANNOTATIONS,
      },
      async () => {
        try {
          return toolResult(await ANSWERS[tool.name](source));
        } catch (error: unknown) {
          let state: GraphState = 'error';
          try {
            state = source.status().state;
          } catch {
            // The state itself cannot be read: report the failure as `error`.
          }
          return toolResult(errorEnvelope(state, 'read-failed', messageOf(error)));
        }
      },
    );
  }
  return server;
}
