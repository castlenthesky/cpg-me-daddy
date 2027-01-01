// REAL (U6c.3a, BMO-58; controller decision 144): measure what ships. The engine indexes the root
// with its own resolve pass; the harness only watches the links and reads the payload.
import { createEngine, defaultResolvers, type EngineDeps } from '@cpg/engine';
import {
  readNodeLocation,
  type CheckState,
  type GraphEdge,
  type GraphNode,
  type NodeLocation,
  type SourceRange,
  type WorkspacePath,
} from '@cpg/model';
import type { PythonPathOptions, RefKind, RefSite, Resolver } from '@cpg/resolve';
import type { HarnessSite, ResolverAnswer } from './compare';

export interface EngineDegradation {
  /** resolution-health's state. */
  readonly state: CheckState;
  /** From resolution-health's detail (the engine's ResolveReport): `degradedBatches <n>`. */
  readonly degradedBatches: number;
  /** From the detail: `restarts <n>`. */
  readonly backendRestarts: number;
  /** From the detail: `backend <state>`. */
  readonly backend: string;
  /** The sum of `diagnostics.timedOutSites` over every batch a link returned. */
  readonly timedOutSites: number;
}

export interface EngineRun {
  /** IndexReport.files' paths, in its order. */
  readonly files: readonly WorkspacePath[];
  /** Every site the pass handled, file by file in the order the links saw them, refs in order. */
  readonly sites: readonly { readonly site: HarnessSite; readonly resolver: ResolverAnswer }[];
  /** Each file's IMPORT nodes' ranges, for placeAnswer. */
  readonly importRanges: ReadonlyMap<string, readonly SourceRange[]>;
  /** Every SYMBOL fqn some DEFINES edge targets, to its source node's location. */
  readonly definitions: ReadonlyMap<string, NodeLocation>;
  readonly degradation: EngineDegradation;
  /**
   * Decision 151b: the in-process resolve time of each file, in ms: the sum over the
   * links of now() after `resolve` returned less now() just before it was called, in the pass that
   * first recorded the file (the one its sites come from). Keyed by file, in that pass's order.
   */
  readonly resolveMs: ReadonlyMap<WorkspacePath, number>;
}

export interface RunEngineOptions {
  readonly root: string;
  readonly sourceRoots: 'auto' | readonly string[];
  /** The links to watch. Default: `defaultResolvers` from @cpg/engine, the ones that ship. */
  readonly links?: (options: PythonPathOptions) => readonly Resolver[];
  /** The clock for resolveMs, in ms. Default: `performance.now()`. */
  readonly now?: () => number;
  /** The engine's parser. Default: the one that ships. */
  readonly createParseService?: EngineDeps['createParseService'];
}

const DEGRADED_BATCHES_RE = /\bdegradedBatches (\d+)\b/;
const BACKEND_RE = /\bbackend (\w+)\b/;
const RESTARTS_RE = /\brestarts (\d+)\b/;

type ResolutionEdgeType = 'CALLS' | 'IMPORTS' | 'INHERITS_FROM';

function edgeTypeForKind(kind: RefKind): ResolutionEdgeType | undefined {
  if (kind === 'call') return 'CALLS';
  if (kind === 'import') return 'IMPORTS';
  if (kind === 'base') return 'INHERITS_FROM';
  return undefined;
}

function edgeToAnswer(
  edgeType: ResolutionEdgeType,
  edge: GraphEdge,
  definitions: ReadonlyMap<string, NodeLocation>,
): ResolverAnswer {
  if (edgeType === 'INHERITS_FROM') {
    const def = definitions.get(edge.target);
    return def !== undefined
      ? { status: 'resolved', target: edge.target, definition: def }
      : { status: 'external', target: edge.target };
  }
  const status = edge.data?.['status'];
  if (status === 'resolved' || status === 'ambiguous') {
    const def = definitions.get(edge.target);
    return def === undefined
      ? { status, target: edge.target }
      : { status, target: edge.target, definition: def };
  }
  if (status === 'external') {
    return { status: 'external', target: edge.target };
  }
  if (status === 'dynamic') {
    return { status: 'dynamic' };
  }
  return { status: 'unresolved' };
}

function parseResolutionHealth(
  state: CheckState | undefined,
  detail: string | undefined,
  timedOutSites: number,
): EngineDegradation {
  const text = detail ?? '';
  const degradedMatch = DEGRADED_BATCHES_RE.exec(text);
  const backendMatch = BACKEND_RE.exec(text);
  const restartsMatch = RESTARTS_RE.exec(text);
  if (
    state === undefined ||
    degradedMatch?.[1] === undefined ||
    backendMatch?.[1] === undefined ||
    restartsMatch?.[1] === undefined
  ) {
    throw new Error(`resolution-health unreadable: ${text}`);
  }
  return {
    state,
    degradedBatches: Number(degradedMatch[1]),
    backendRestarts: Number(restartsMatch[1]),
    backend: backendMatch[1],
    timedOutSites,
  };
}

/**
 * `createEngine({ version: 'harness', consumers: { inspect: false, store: 'memory', vscode: false }
 * }, { createResolvers })`, `connect`, `index` (config `{ root, resolve: { python: { sourceRoots } }
 * }`, resumeFrom null), `inspect`, `verify` (expected null); the session is closed at the end.
 *
 * `createResolvers` wraps each link in a recorder with the link's own id, precision and
 * capabilities, whose every method delegates; `resolve` returns the link's batch unchanged and
 * records it. A file's sites are the refs its first link was handed (the chain hands its first link
 * every ref of the file); a file seen again (a later pass) keeps its first record.
 *
 * Rejects with an Error whose message is `resolution-health unreadable: <detail>` when the check's
 * detail lacks any of `degradedBatches <n>`, `backend <word>` and `restarts <n>` (no pass ran, or the
 * pass failed); any state whose detail has all three (a degraded `fail` included) is reported.
 *
 * Rejects with `not every file was parsed: <the index's code-tier warnings>` when a file stayed at the
 * FILE tier (a parser that does not load, sprint 14X): such a file has no sites to measure.
 *
 * A site's answer (call -> CALLS, import -> IMPORTS, base -> INHERITS_FROM; receiver kinds have no
 * edge type and are `unresolved`): the payload edges of that type whose source is the site's
 * `nodeId`. When any link answered the site with a `target`, only edges to those targets count;
 * otherwise all of them count only when no other site of the same kind shares the `nodeId`. The
 * first counted edge (payload order) is the answer, else `unresolved`. Its status is the edge's
 * `data.status` (`resolved`, `ambiguous`, `external`, `unresolved` or `dynamic`); an INHERITS_FROM
 * edge is `resolved` when `definitions` has its target, else `external`. resolved and ambiguous
 * carry `definition: definitions.get(target)` when present.
 */
export async function runEngine(options: RunEngineOptions): Promise<EngineRun> {
  const buildLinks = options.links ?? defaultResolvers;
  const now = options.now ?? (() => performance.now());
  const recordedFiles = new Set<WorkspacePath>();
  const fileSitesOrder: { readonly filePath: WorkspacePath; readonly refs: readonly RefSite[] }[] =
    [];
  const linkTargetsByRef = new Map<string, Set<string>>();
  const resolveMs = new Map<WorkspacePath, number>();
  let timedOutSites = 0;

  function createResolvers(pythonOptions: PythonPathOptions): readonly Resolver[] {
    return buildLinks(pythonOptions).map((link) => ({
      ...(link.nextRound === undefined ? {} : { nextRound: async () => link.nextRound?.() }),
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: (workspace) => link.open(workspace),
      fileChanged: (filePath, text) => link.fileChanged(filePath, text),
      async resolve(filePath, refs, ctx) {
        if (!recordedFiles.has(filePath)) {
          recordedFiles.add(filePath);
          fileSitesOrder.push({ filePath, refs: [...refs] });
        }
        if (!resolveMs.has(filePath)) {
          resolveMs.set(filePath, 0);
        }
        const t0 = now();
        const batch = await link.resolve(filePath, refs, ctx);
        const elapsed = now() - t0;
        resolveMs.set(filePath, (resolveMs.get(filePath) ?? 0) + elapsed);
        timedOutSites += batch.diagnostics.timedOutSites;
        for (const res of batch.resolutions) {
          if (res.target === undefined) continue;
          const key = `${filePath}\0${res.refId}`;
          let targets = linkTargetsByRef.get(key);
          if (targets === undefined) {
            targets = new Set<string>();
            linkTargetsByRef.set(key, targets);
          }
          targets.add(res.target.fqn);
        }
        return batch;
      },
      status: () => link.status(),
      close: () => link.close(),
    }));
  }

  const engine = createEngine(
    {
      version: 'harness',
      consumers: { inspect: false, store: 'memory', vscode: false },
    },
    {
      createResolvers,
      ...(options.createParseService && { createParseService: options.createParseService }),
    },
  );
  const config = {
    root: options.root,
    resolve: { python: { sourceRoots: options.sourceRoots } },
  };
  const session = await engine.connect(
    { host: 'localhost', port: 0, graph: 'harness' },
    { readOnly: false },
  );

  let indexReport;
  let payload;
  let verifyReport;
  try {
    const controller = new AbortController();
    indexReport = await engine.index(
      { config, session, resumeFrom: null },
      () => {},
      controller.signal,
    );
    const unparsed = indexReport.warnings.filter((warning) => warning.startsWith('code tier: '));
    if (unparsed.length > 0) throw new Error(`not every file was parsed: ${unparsed.join('; ')}`);
    payload = await engine.inspect(session, config);
    verifyReport = await engine.verify(session, config, null);
  } finally {
    await session.close();
  }

  const healthCheck = verifyReport.checks.find((check) => check.id === 'resolution-health');
  const degradation = parseResolutionHealth(healthCheck?.state, healthCheck?.detail, timedOutSites);

  const nodeById = new Map<string, GraphNode>();
  const importRanges = new Map<string, SourceRange[]>();
  for (const node of payload.nodes) {
    nodeById.set(node.id, node);
    if (node.type === 'IMPORT') {
      const loc = readNodeLocation(node);
      if (loc.state === 'present') {
        const list = importRanges.get(loc.value.filePath);
        if (list !== undefined) list.push(loc.value.range);
        else importRanges.set(loc.value.filePath, [loc.value.range]);
      }
    }
  }

  const definitions = new Map<string, NodeLocation>();
  const edgesByTypeAndSource = new Map<string, GraphEdge[]>();
  for (const edge of payload.edges) {
    if (edge.type === 'DEFINES') {
      const sourceNode = nodeById.get(edge.source);
      if (sourceNode === undefined) continue;
      const loc = readNodeLocation(sourceNode);
      if (loc.state === 'present' && !definitions.has(edge.target)) {
        definitions.set(edge.target, loc.value);
      }
      continue;
    }
    if (edge.type === 'CALLS' || edge.type === 'IMPORTS' || edge.type === 'INHERITS_FROM') {
      const key = `${edge.type}\0${edge.source}`;
      const list = edgesByTypeAndSource.get(key);
      if (list !== undefined) list.push(edge);
      else edgesByTypeAndSource.set(key, [edge]);
    }
  }

  const siteCountByNodeKind = new Map<string, number>();
  for (const entry of fileSitesOrder) {
    for (const ref of entry.refs) {
      const key = `${ref.nodeId}\0${ref.kind}`;
      siteCountByNodeKind.set(key, (siteCountByNodeKind.get(key) ?? 0) + 1);
    }
  }

  const sites: { readonly site: HarnessSite; readonly resolver: ResolverAnswer }[] = [];
  for (const entry of fileSitesOrder) {
    for (const ref of entry.refs) {
      const site: HarnessSite = {
        file: ref.filePath,
        row: ref.position.row,
        column: ref.position.column,
        kind: ref.kind,
        name: ref.nameParts.join('.'),
      };
      const edgeType = edgeTypeForKind(ref.kind);
      if (edgeType === undefined) {
        sites.push({ site, resolver: { status: 'unresolved' } });
        continue;
      }

      const candidates = edgesByTypeAndSource.get(`${edgeType}\0${ref.nodeId}`) ?? [];
      const linkTargets = linkTargetsByRef.get(`${entry.filePath}\0${ref.id}`);
      let matchedEdge: GraphEdge | undefined;
      if (linkTargets !== undefined && linkTargets.size > 0) {
        matchedEdge = candidates.find((edge) => linkTargets.has(edge.target));
      } else {
        const shared = (siteCountByNodeKind.get(`${ref.nodeId}\0${ref.kind}`) ?? 0) > 1;
        matchedEdge = shared ? undefined : candidates[0];
      }

      const resolver: ResolverAnswer =
        matchedEdge === undefined
          ? { status: 'unresolved' }
          : edgeToAnswer(edgeType, matchedEdge, definitions);
      sites.push({ site, resolver });
    }
  }

  return {
    files: indexReport.files.map((file) => file.path),
    sites,
    importRanges,
    definitions,
    degradation,
    resolveMs,
  };
}
