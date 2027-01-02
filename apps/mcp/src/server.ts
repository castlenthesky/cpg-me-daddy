// The MCP server instance (U10.1.1, C-MCP; AM-3, AM-6): a static tool manifest registered before the
// store attaches, so tools/list never waits on it. Inputs are validated by zod at this boundary.

import { McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { errorMessage } from '@cpg/model';
import { graphStatus } from './answers';
import { callersOf, calleesOf } from './callers';
import { FINDING_RULES, FINDINGS_MAX_LIMIT } from './findings';
import {
  PATH_LAYERS,
  PATH_MAX_DEPTH,
  PATH_MAX_PATHS,
  PATH_REACH_MAX_LIMIT,
  pathBetween,
  PATH_MAX_HOPS,
  PATH_VIEWS,
  pathBetweenDescription,
} from './path';
import {
  CYPHER_MAX_LIST,
  CYPHER_MAX_PARAMS,
  CYPHER_MAX_QUERY,
  CYPHER_MAX_TIMEOUT_MS,
  CYPHER_PARAM_NAME,
  queryCypher,
  queryCypherDescription,
} from './cypher';
import { FILE_STATUS_FILTERS, listFiles } from './list-files';
import { fileOutline } from './outline';
import { importers } from './importers';
import { imports } from './imports';
import { waitForReady } from './ready';
import { errorEnvelope } from './envelope';
import { SCHEMA_URI, schemaText } from './schema';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState } from './graph-source';
import { symbolDetails } from './symbol-details';
import { DECLARATION_KINDS, findSymbol } from './symbols';

/** AM-3: never more than 12 tools (Cursor drops past ~40 across servers; OpenAI advises < 20). */
export const MAX_TOOLS = 12;

/**
 * The one sentence find_symbol, callers_of and callees_of end with (controller decision 266): an answer
 * over a graph holding code files that are not ready says so, the same way in all three.
 */
const NOT_READY_NOTE =
  ' When the graph holds code files that are not ready (failed to parse, stale, being indexed, or never parsed), what they hold is missing from the answer: partial is true and not_ready gives how many such files there are; graph_status lists the failed and the stale ones.';

/** A query_cypher param value: a string, finite number, boolean or null (zod refuses NaN and Infinity). */
const CYPHER_SCALAR = z.union([
  z.string().max(CYPHER_MAX_QUERY),
  z.number(),
  z.boolean(),
  z.null(),
]);

/** The manifest, in tools/list order. Every tool is read-only and reaches only this workspace. */
export const TOOLS = [
  {
    name: 'graph_status',
    title: 'Graph status',
    description:
      'The state of this workspace graph: starting, indexing, ready or error (with why), the store (memory or falkor), the engine, the config file, node and edge counts by label, edge type and node status, how many code files are not ready (not_ready_files) or were never parsed (unparsed_files), how many calls have no CALLS edge and may be calls an answer misses (unlinked_calls: total and by_reason, those known to call outside code apart as external; callers_of lists the ones that name its target), the files whose code failed to index, with why (error_files: the first 20 by path, each with its error_reason, and the total), and the files whose code is out of date after a save they depend on or a failed resolve pass, with which saves or the failure (stale_files: the first 20 by path, each with its stale_reason, and the total). packages lists the packages this workspace declares (first_party: each purl, name, ecosystem, root directory and how many import statements import it), counts the external packages it requires or imports (external), and says which of its packages import which, by import count (coupling: from, to, imports), most coupled first. Call it first. Pass findings ({} for the whole workspace, or path for a file or directory, rules to choose rules) to get the findings of cpg analyze on the graph as it is, under the workspace config: unreachable code, constant conditions, functions that always raise, import cycles, hubs, unresolved imports, size smells, and centrality: the most central modules, functions and classes, each row giving its PageRank, betweenness, in-degree and out-degree with their ranks over the whole workspace (ask for it alone with rules ["centrality"]; a path only filters those workspace-wide lists, it does not rank within the path), and community: the largest communities of modules and of functions and classes, each row giving its size, its cohesion (the share of the edges touching the community that stay inside it), its package directories and its top members by degree (ask for it alone with rules ["community"]; for module communities only, set analyze.rules.community.functions: false in cpg.config.yaml, which the server reads when it starts), undeclared-dependency: an import of a package (first-party or external) that the manifest governing its file does not require, unused-dependency: an npm package in the dependencies of a package.json that no import under it uses, duplicate-definition: functions with the same name and the same body in more than one module (Python dunder methods such as __init__ are left out), unused-function: a function that nothing outside the tests calls or uses (one that is exported, or that code the graph cannot see may reach, is left out), and complexity: the functions with the highest cognitive complexity, the hardest to understand, each row giving its cyclomatic complexity, nesting depth, lines and place in the whole workspace (above analyze.rules.complexity.max_cognitive, 15 by default, and at most analyze.rules.complexity.top of them, 25 by default; a path only filters them); cd-depth: a line that looks as if it always runs and does not, because an exit above can skip it and nothing around it says so, one a function, each row giving how many conditions decide it, the exits and the depth of its function (off by default, on with analyze.rules.cd-depth.enabled; at least analyze.rules.cd-depth.min_hidden conditions that are not around it, 4 by default, at least analyze.rules.cd-depth.min_buried silent exits that skip it from under two of those, 1 by default, and at most analyze.rules.cd-depth.top rows, 25 by default; a function above the floor of complexity is left out). Module communities leave out re-export-only barrels and shared foundations (modules imported by more than analyze.rules.community.foundation modules, 30 by default), and a community row of its own lists the foundations. A hub or centrality number of a function or class that unresolved calls leave open says at least, with how many of them write its name or are its own (analyze.rules.hub.min_resolved and analyze.rules.centrality.min_resolved, 0.8 by default). Each finding has its file, range, the nodes it names and whether its file is fresh on disk. Findings are paged (limit, cursor); their frontier counts what the rules skipped (calls and imports with no usable edge, functions with no statement tier), and complete is true only when nothing was skipped on a ready graph with every listed file fresh.',
    inputSchema: z.object({
      findings: z
        .object({
          path: z.string().min(1).max(4096).optional(),
          rules: z.array(z.enum(FINDING_RULES)).min(1).max(FINDING_RULES.length).optional(),
          limit: z.number().int().min(1).max(FINDINGS_MAX_LIMIT).optional(),
          cursor: z.string().min(1).optional(),
        })
        .optional(),
    }),
  },
  {
    name: 'find_symbol',
    title: 'Find symbol',
    description:
      'Find declarations (modules, classes, interfaces, enums, type aliases, functions, methods, members) by name or exact fqn, as the graph holds them. Each row says how it matched (exact, exact-ignoring-case, prefix, substring) and gives the file, range, fqn, status, file version and whether it is stale; a name the graph does not declare gives no rows. Filter by kind, exported_only or path (a workspace file or directory). Results are paged: to continue, pass the cursor back with the same arguments.' +
      NOT_READY_NOTE,
    inputSchema: z.object({
      query: z.string().min(1).max(200),
      kind: z.enum(DECLARATION_KINDS).optional(),
      exported_only: z.boolean().optional(),
      path: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'symbol_details',
    title: 'Symbol details',
    description:
      "One declaration as the graph holds it: its kind, signature, range, fqn, status, every property the graph stores for it (docstring, async and so on) and the declaration it sits in; its parameters in order, for a function or method; and its members, for a class or module. It says whether the graph holds the bytes now on disk for its file (freshness) and gives that file's language, status, error_reason and stale_reason: when the file is out of date or not ready, every node of the answer is stale and the answer is partial. target is a declaration id (from find_symbol or file_outline) or an exact fqn. A target the graph holds no declaration for gives declaration null; then, when the graph holds code files that are not ready, the answer is partial and not_ready gives how many, since the declaration may be in one of them. Members are paged: to continue, pass the cursor back with the same target.",
    inputSchema: z.object({
      target: z.string().min(1).max(4096),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'file_outline',
    title: 'File outline',
    description:
      "The declarations of one file (its module, classes, interfaces, enums, type aliases, functions, methods and members) as the graph holds them, in nesting order: each row gives its parent, depth, kind, range, fqn, status and whether it is stale. The result says whether the graph holds the bytes now on disk (freshness: fresh, changed, not-indexed, deleted, absent or unreadable) and gives the file's language, status, version, line count, error_reason and stale_reason. A file whose status is error holds no code in the graph (error_reason says why), a file with a language and no status was never parsed, and a file of any other status but ready is out of date (a stale file's stale_reason names the saves that left it so): for each the answer is partial, rows or none. path is a workspace path or an absolute path inside the workspace. Results are paged: to continue, pass the cursor back with the same path.",
    inputSchema: z.object({
      path: z.string().min(1).max(4096),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'list_files',
    title: 'List files',
    description:
      "The files the graph holds, by path, each with its language, status (ready, indexing, stale or error), error_reason (why a file's code failed to index), stale_reason (which saves, or which resolve pass failure, left a stale file out of date), version and line count; a file with a language and no status was never parsed. Filter by path (a workspace file or directory), language, or status: ready, indexing, stale, error, unparsed, or not_ready for every code file that is not ready. Use it to read every failed file past graph_status's first 20. Results are paged: to continue, pass the cursor back with the same arguments.",
    inputSchema: z.object({
      path: z.string().min(1).max(4096).optional(),
      language: z.string().min(1).max(200).optional(),
      status: z.enum(FILE_STATUS_FILTERS).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'imports',
    title: 'Imports',
    description:
      "The import statements of one file as the graph holds them, in source order, each with its import sites: the name each site binds and the name it imports (whole_module for a whole-module import such as import os), and the graph's answer for it. A site the resolver answered without an edge gives its status (unresolved, external, ambiguous and so on), its reason and the module file it found (target_module). A site with a target in the graph (resolved, external or ambiguous) gets it when its statement has exactly one target, whatever that target's status, and shows that target's status; when the statement has several (from m import a, b), target is null and target_paired is false: the graph does not record which of the statement's targets (listed in edges) belongs to which site, and that never means the site is unresolved. Each statement also says whether it is stale. Each statement also lists the packages it imports (packages: each with its purl, name, ecosystem and first_party, true for a package of this workspace), which importers takes as a path. The result says whether the graph holds the bytes now on disk (freshness) and gives the file's language, status, error_reason and stale_reason: when the file is out of date or not ready, every row is stale and the answer is partial. path is a workspace path or an absolute path inside the workspace. Results are paged: to continue, pass the cursor back with the same path." +
      NOT_READY_NOTE,
    inputSchema: z.object({
      path: z.string().min(1).max(4096),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'importers',
    title: 'Importers',
    description:
      'Who imports a file: every import statement in the graph whose resolved target is a declaration in that file, and every import site whose module the resolver found to be that file even though the name itself wrote no target (whole_module for a whole-module import such as import pkg.mod; from mod import missing still depends on the file), each with its file, range, status and whether it is stale. There is one row per statement and declaration of the file it reaches, and one per such site, so total counts rows, not statements. Ambiguous answers are listed apart (ambiguous) and never counted; damaged lists import statements whose stored sites cannot be read, which may hide an importer. path is a workspace path or an absolute path inside the workspace. path may also be a package purl (pkg:npm/%40scope/name or pkg:pypi/name, as imports lists them): the rows are then the import statements of that package (via package), and package says whether it is first_party. Results are paged: to continue, pass the cursor back with the same path.' +
      NOT_READY_NOTE,
    inputSchema: z.object({
      path: z.string().min(1).max(4096),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'callers_of',
    title: 'Callers of',
    description:
      "Who calls a declaration: the call sites the graph resolves to it, a call through a re-export included, each with the declaration it sits in. An ambiguous call is listed under every declaration it may reach. target is a declaration id (from find_symbol or file_outline) or an exact fqn, an external one included. After them come the call sites the resolver could not answer (unresolved or dynamic, with the reason) whose callee name is the target's name, marked attributed false: they are not callers the graph knows, and are listed so that what the answer may miss is visible. A target the graph holds nothing for gives target null and no rows. Results are paged: to continue, pass the cursor back with the same target." +
      NOT_READY_NOTE,
    inputSchema: z.object({
      target: z.string().min(1).max(4096),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'callees_of',
    title: 'Callees of',
    description:
      "What a function, method or module body calls: every call site whose enclosing body is the target, in source order, each with the graph's answer. Resolved and ambiguous calls name the declarations they reach, external calls the external fqn (a builtin, say), and unresolved or dynamic calls give their reason instead of a callee. Calls inside a nested function belong to that function. target is a declaration id (from find_symbol or file_outline) or an exact fqn. Results are paged: to continue, pass the cursor back with the same target." +
      NOT_READY_NOTE,
    inputSchema: z.object({
      target: z.string().min(1).max(4096),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().min(1).optional(),
    }),
  },
  {
    name: 'wait_for_ready',
    title: 'Wait for ready',
    description:
      "Wait until the graph is ready and holds what the named files contain on disk now (each file fresh, or absent from both disk and graph), or until timeout_ms passes (default 10000, at most 30000). Call it after editing files and before asking about them. Returns ready, the time waited, the graph generation and each file's freshness; a file the configuration excludes stays not-indexed until the timeout. Without paths it waits only for the first index.",
    inputSchema: z.object({
      paths: z.array(z.string().min(1).max(4096)).min(1).max(50).optional(),
      timeout_ms: z.number().int().min(0).max(30_000).optional(),
    }),
  },
  {
    name: 'query_cypher',
    title: 'Query the graph with Cypher',
    description: queryCypherDescription(),
    inputSchema: z.object({
      query: z
        .string()
        .max(CYPHER_MAX_QUERY)
        .refine((q) => q.trim() !== '', 'query is empty'),
      params: z
        .record(
          z.string().regex(CYPHER_PARAM_NAME),
          z.union([CYPHER_SCALAR, z.array(CYPHER_SCALAR).max(CYPHER_MAX_LIST)]),
        )
        .refine((p) => Object.keys(p).length <= CYPHER_MAX_PARAMS, 'at most 64 params')
        .optional(),
      timeout_ms: z.number().int().min(1).max(CYPHER_MAX_TIMEOUT_MS).optional(),
    }),
  },
  {
    name: 'path_between',
    title: 'Path between two nodes, or what one reaches',
    description: pathBetweenDescription() + NOT_READY_NOTE,
    inputSchema: z.object({
      from: z.string().min(1).max(4096).optional(),
      at: z
        .object({
          file: z.string().min(1).max(4096),
          line: z.number().int().min(1),
          column: z.number().int().min(1).optional(),
        })
        .optional(),
      to: z.string().min(1).max(4096).optional(),
      layers: z.array(z.enum(PATH_LAYERS)).min(1).max(PATH_LAYERS.length).optional(),
      direction: z.enum(['forward', 'backward']).optional(),
      max_depth: z.number().int().min(1).max(PATH_MAX_DEPTH).optional(),
      paths: z.number().int().min(1).max(PATH_MAX_PATHS).optional(),
      limit: z.number().int().min(1).max(PATH_REACH_MAX_LIMIT).optional(),
      cursor: z.string().min(1).optional(),
      view: z.enum(PATH_VIEWS).optional(),
      max_hops: z.number().int().min(1).max(PATH_MAX_HOPS).optional(),
      path: z.string().min(1).max(4096).optional(),
    }),
  },
] as const;

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Each tool's body, by name: a tool in TOOLS without one does not compile. */
type Tool = (typeof TOOLS)[number];
type Bodies = {
  [T in Tool as T['name']]: (
    source: GraphSource,
    args: z.infer<T['inputSchema']>,
  ) => Promise<Envelope>;
};
const ANSWERS: Bodies = {
  graph_status: (source, args) => graphStatus(source, args),
  find_symbol: findSymbol,
  symbol_details: symbolDetails,
  file_outline: fileOutline,
  list_files: listFiles,
  imports,
  importers,
  callers_of: callersOf,
  callees_of: calleesOf,
  wait_for_ready: (source, args) => waitForReady(source, args),
  query_cypher: queryCypher,
  path_between: pathBetween,
};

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
 * source's state. The cpg://schema resource is registered after them; reading it reads no graph.
 */
// REAL
export function buildServer(source: GraphSource, version: string): McpServer {
  const server = new McpServer({ name: 'cpg', version });
  const guarded = async (body: () => Promise<Envelope>): Promise<CallToolResult> => {
    try {
      return toolResult(await body());
    } catch (error: unknown) {
      let state: GraphState = 'error';
      try {
        state = source.status().state;
      } catch {
        // The state itself cannot be read: report the failure as `error`.
      }
      return toolResult(errorEnvelope(state, 'read-failed', errorMessage(error)));
    }
  };
  const [
    statusTool,
    findTool,
    detailsTool,
    outlineTool,
    filesTool,
    importsTool,
    importersTool,
    callersTool,
    calleesTool,
    waitTool,
    cypherTool,
    pathTool,
  ] = TOOLS;
  server.registerTool(
    statusTool.name,
    {
      title: statusTool.title,
      description: statusTool.description,
      inputSchema: statusTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.graph_status(source, args)),
  );
  server.registerTool(
    findTool.name,
    {
      title: findTool.title,
      description: findTool.description,
      inputSchema: findTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.find_symbol(source, args)),
  );
  server.registerTool(
    detailsTool.name,
    {
      title: detailsTool.title,
      description: detailsTool.description,
      inputSchema: detailsTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.symbol_details(source, args)),
  );
  server.registerTool(
    outlineTool.name,
    {
      title: outlineTool.title,
      description: outlineTool.description,
      inputSchema: outlineTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.file_outline(source, args)),
  );
  server.registerTool(
    filesTool.name,
    {
      title: filesTool.title,
      description: filesTool.description,
      inputSchema: filesTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.list_files(source, args)),
  );
  server.registerTool(
    importsTool.name,
    {
      title: importsTool.title,
      description: importsTool.description,
      inputSchema: importsTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.imports(source, args)),
  );
  server.registerTool(
    importersTool.name,
    {
      title: importersTool.title,
      description: importersTool.description,
      inputSchema: importersTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.importers(source, args)),
  );
  server.registerTool(
    callersTool.name,
    {
      title: callersTool.title,
      description: callersTool.description,
      inputSchema: callersTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.callers_of(source, args)),
  );
  server.registerTool(
    calleesTool.name,
    {
      title: calleesTool.title,
      description: calleesTool.description,
      inputSchema: calleesTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.callees_of(source, args)),
  );
  server.registerTool(
    waitTool.name,
    {
      title: waitTool.title,
      description: waitTool.description,
      inputSchema: waitTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.wait_for_ready(source, args)),
  );
  server.registerTool(
    cypherTool.name,
    {
      title: cypherTool.title,
      description: cypherTool.description,
      inputSchema: cypherTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.query_cypher(source, args)),
  );
  server.registerTool(
    pathTool.name,
    {
      title: pathTool.title,
      description: pathTool.description,
      inputSchema: pathTool.inputSchema,
      annotations: ANNOTATIONS,
    },
    (args) => guarded(() => ANSWERS.path_between(source, args)),
  );
  server.registerResource(
    'schema',
    SCHEMA_URI,
    {
      title: 'CPG schema',
      description:
        'The graph schema as JSON: its version, id rule, node labels and edge types with their properties, indexes and constraints, sorted. It needs no graph and is the same on every host.',
      mimeType: 'application/json',
    },
    (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: schemaText() }] }),
  );
  return server;
}
