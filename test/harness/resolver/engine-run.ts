// SEAT (U6c.3a, BMO-58; controller decision 144): measure what ships. The engine indexes the root
// with its own resolve pass; the harness only watches the links and reads the payload.
import type { CheckState, NodeLocation, SourceRange, WorkspacePath } from '@cpg/model';
import type { PythonPathOptions, Resolver } from '@cpg/resolve';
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
}

export interface RunEngineOptions {
  readonly root: string;
  readonly sourceRoots: 'auto' | readonly string[];
  /** The links to watch. Default: `defaultResolvers` from @cpg/engine, the ones that ship. */
  readonly links?: (options: PythonPathOptions) => readonly Resolver[];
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
 * A site's answer (call -> CALLS, import -> IMPORTS, base -> INHERITS_FROM; receiver kinds have no
 * edge type and are `unresolved`): the payload edges of that type whose source is the site's
 * `nodeId`. When any link answered the site with a `target`, only edges to those targets count;
 * otherwise all of them count only when no other site of the same kind shares the `nodeId`. The
 * first counted edge (payload order) is the answer, else `unresolved`. Its status is the edge's
 * `data.status` (`resolved`, `ambiguous`, `external`, `unresolved` or `dynamic`); an INHERITS_FROM
 * edge is `resolved` when `definitions` has its target, else `external`. resolved and ambiguous
 * carry `definition: definitions.get(target)` when present.
 */
export function runEngine(_options: RunEngineOptions): Promise<EngineRun> {
  throw new Error('SEAT: runEngine (U6c.3a)');
}
