// imports (U10.1 part 2b, sprint 90h, C-MCP I-30): a file's IMPORT statements, each with its import
// ref sites and the answer the graph holds for each, paired by index and never by guesswork.

import { packageIndexOf } from './packages';
import type { GraphPayload } from '@cpg/model';
import { callIndexOf, followAliases } from './calls';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { fileNotReady, indexOf } from './graph-index';
import { pageOf } from './page';
import { freshnessOf, readDisk, workspacePathOf } from './paths';
import { graphUnavailable, positionOf } from './symbols';

export const IMPORTS_DEFAULT_LIMIT = 100;

/** One IMPORTS edge of an IMPORT, to a SYMBOL node (the first per SYMBOL, in payload order). */
interface ImportEdge {
  readonly symbol: string;
  readonly fqn: string | null;
  readonly status: string | null;
  readonly declaration: {
    readonly id: string;
    readonly name: string;
    readonly kind: string | null;
    readonly fqn: string | null;
    readonly file: string;
  } | null;
}

/** One IMPORT node as both tools read it. `names`/`bound` are null when I26 is broken. */
export interface ImportRecord {
  readonly id: string;
  readonly file: string;
  readonly range: string | null;
  readonly source_text: string | null;
  readonly is_type_only: boolean | null;
  readonly is_main_only: boolean;
  readonly import_fallback: boolean;
  readonly status: string | null;
  /** The rule Declaration.stale states, for this node and the FILE at `file`. */
  readonly stale: boolean;
  readonly names: readonly string[] | null;
  readonly bound: readonly string[] | null;
  /** The carrier: absent, valid (three arrays of the sites' length) or broken. */
  readonly carrier:
    | { readonly kind: 'absent' | 'broken' }
    | {
        readonly kind: 'valid';
        readonly status: readonly string[];
        readonly reason: readonly string[];
        readonly module: readonly string[];
      };
  readonly edges: readonly ImportEdge[];
  /**
   * BMO-204 (controller decisions 354, 354a): the IMPORT's LOADS edges whose target is a SYMBOL node,
   * one per target SYMBOL (the first in payload order), in payload order: `symbol` the SYMBOL's id,
   * `fqn` its data.fqn when a string, else null, `status` null (LOADS has no status), and
   * `declaration` the declaration declarationOf (calls.ts; no ALIAS_OF followed) maps that SYMBOL to,
   * when it is a MODULE (kind 'module'), as for `edges`, else null.
   */
  readonly loads: readonly ImportEdge[];
}

const RECORDS = new WeakMap<GraphPayload, readonly ImportRecord[]>();

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function strings(value: unknown, length?: number): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const list: unknown[] = value;
  if (!list.every((v) => typeof v === 'string')) return null;
  if (length !== undefined && list.length !== length) return null;
  return list.filter((v): v is string => typeof v === 'string');
}

/**
 * Every IMPORT node whose data.file is a string, in payload order, read once per payload object
 * (C-MCP I-17). Shared by imports and importers.
 */
// REAL
export function importRecordsOf(payload: GraphPayload): readonly ImportRecord[] {
  const cached = RECORDS.get(payload);
  if (cached !== undefined) return cached;
  const index = indexOf(payload);
  const calls = callIndexOf(payload);
  // The first SYMBOL node of each id, its fqn: the call index's, not a second whole-graph map (R9).
  const symbols = calls.symbolFqn;
  // Index loops, not for-of: see graph-index.ts build (R9).
  const nodes = payload.nodes;
  const edges = payload.edges;
  const edgesOf = new Map<string, ImportEdge[]>();
  const loadsOf = new Map<string, ImportEdge[]>();
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined || e.type !== 'IMPORTS' || !symbols.has(e.target)) continue;
    const list = edgesOf.get(e.source) ?? [];
    if (list.some((x) => x.symbol === e.target)) continue;
    const id = calls.declarationOf.get(followAliases(calls, e.target));
    const d = id === undefined ? undefined : calls.declarations.get(id);
    list.push({
      symbol: e.target,
      fqn: symbols.get(e.target) ?? null,
      status: str(e.data?.['status']),
      declaration:
        d === undefined ? null : { id: d.id, name: d.name, kind: d.kind, fqn: d.fqn, file: d.file },
    });
    edgesOf.set(e.source, list);
  }
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (e === undefined || e.type !== 'LOADS' || !symbols.has(e.target)) continue;
    const list = loadsOf.get(e.source) ?? [];
    if (list.some((x) => x.symbol === e.target)) continue;
    const id = calls.declarationOf.get(e.target);
    const d = id === undefined ? undefined : calls.declarations.get(id);
    list.push({
      symbol: e.target,
      fqn: symbols.get(e.target) ?? null,
      status: null,
      declaration:
        d === undefined || d.kind !== 'module'
          ? null
          : { id: d.id, name: d.name, kind: d.kind, fqn: d.fqn, file: d.file },
    });
    loadsOf.set(e.source, list);
  }
  const records: ImportRecord[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n === undefined || n.type !== 'IMPORT') continue;
    const data = n.data ?? {};
    const file = str(data['file']);
    if (file === null) continue;
    const status = str(data['status']);
    const revision = str(data['revision_id']);
    const fileEntry = index.files.get(file);
    const names = strings(data['bound_names']);
    const bound = names === null ? null : strings(data['bound_imports'], names.length);
    const n0 = names?.length;
    const cs = strings(data['resolution_status'], n0);
    const cr = strings(data['resolution_reason'], n0);
    const ct = strings(data['target_module'], n0);
    const present =
      data['resolution_status'] !== undefined ||
      data['resolution_reason'] !== undefined ||
      data['target_module'] !== undefined;
    records.push({
      id: n.id,
      file,
      range: str(data['range']),
      source_text: str(data['source_text']),
      is_type_only: typeof data['is_type_only'] === 'boolean' ? data['is_type_only'] : null,
      is_main_only: data['is_main_only'] === true,
      import_fallback: data['import_fallback'] === true,
      status,
      stale:
        (status !== null && status !== 'ready') ||
        fileEntry === undefined ||
        revision === null ||
        fileEntry.revision_id === null ||
        revision !== fileEntry.revision_id,
      names: bound === null ? null : names,
      bound,
      carrier: !present
        ? { kind: 'absent' }
        : bound !== null && cs !== null && cr !== null && ct !== null
          ? { kind: 'valid', status: cs, reason: cr, module: ct }
          : { kind: 'broken' },
      edges: edgesOf.get(n.id) ?? [],
      loads: loadsOf.get(n.id) ?? [],
    });
  }
  RECORDS.set(payload, records);
  return records;
}

/** The order of two start ranges: line, then column, a null or unparsable range last. */
// REAL
export function compareRanges(a: string | null, b: string | null): number {
  const pa = positionOf(a);
  const pb = positionOf(b);
  if (pa !== null && pb !== null) return pa[0] - pb[0] || pa[1] - pb[1];
  return pa === null ? (pb === null ? 0 : 1) : -1;
}

/** Code-unit order. */
// REAL
export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** An edge as imports prints it: the declaration without its fqn. */
function edgeView(e: ImportEdge) {
  const d = e.declaration;
  return {
    symbol: e.symbol,
    fqn: e.fqn,
    status: e.status,
    declaration: d && { id: d.id, name: d.name, kind: d.kind, file: d.file },
  };
}

function siteRows(r: ImportRecord) {
  if (r.names === null || r.bound === null) return [];
  const { carrier } = r;
  const only = r.edges.length === 1 ? r.edges[0] : undefined;
  const none = { answer: null, status: null, reason: null, target_module: null, target: null };
  return r.names.map((bound_name, k) => {
    const bound_import = r.bound?.[k] ?? '';
    const head = {
      site: `${r.id}#${k}`,
      k,
      bound_name,
      bound_import,
      whole_module: bound_import === '',
    };
    if (carrier.kind === 'broken') return { ...head, ...none, target_paired: null };
    const cs = carrier.kind === 'valid' ? (carrier.status[k] ?? '') : '';
    if (carrier.kind === 'valid' && cs !== '') {
      return {
        ...head,
        answer: 'carrier',
        status: cs,
        reason: carrier.reason[k] === '' ? null : (carrier.reason[k] ?? null),
        target_module: carrier.module[k] === '' ? null : (carrier.module[k] ?? null),
        target: null,
        target_paired: null,
      };
    }
    if (r.edges.length === 0) return { ...head, ...none, target_paired: null };
    return {
      ...head,
      answer: 'edge',
      status: only?.status ?? null,
      reason: null,
      target_module: null,
      target: only === undefined ? null : edgeView(only),
      target_paired: only !== undefined,
    };
  });
}

export interface ImportsArgs {
  readonly path: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * imports, answered from the payload source.read() gives, through indexOf and callIndexOf, under the
 * state of source.status(), read once and before anything else.
 *
 * The file is workspacePathOf(status.root, path) (paths.ts). Null is `invalid-path`, "not a path
 * inside the workspace: <path as given>", before any read.
 *
 * Rows: the IMPORT nodes whose data.file is the file, each once, ordered by start line, then start
 * column (positionOf(data.range), numerically; a null or unparsable range after every parsable one),
 * then id (code-unit order). Each row is `{ id, range, source_text, is_type_only, is_main_only,
 * import_fallback, status, stale, damaged, sites, edges, loads }`:
 * - range, source_text and status: data's values of those names when strings, else null.
 * - is_type_only: data.is_type_only when a boolean, else null. is_main_only and import_fallback: true
 *   exactly when data's value is true (04-schema writes them only when true).
 * - stale: the rule Declaration.stale states (graph-index.ts) for this node: a string status other
 *   than 'ready', no FILE at data.file, data.revision_id not a string, the FILE's revision_id null, or
 *   the two differ.
 * - edges: the IMPORT's IMPORTS edges whose target is a SYMBOL node, one per target SYMBOL (the first
 *   in payload order), in payload order. The resolve pass writes IMPORTS edges only to SYMBOLs and one
 *   per IMPORT and SYMBOL pair, so in a graph it wrote, `edges` holds one entry per IMPORTS edge, and
 *   "exactly one entry" below is decision 273's "exactly one IMPORTS edge".
 *   Each is `{ symbol, fqn, status, declaration }`: the SYMBOL's id; its data.fqn when a string, else
 *   null; the edge's data.status when a string, else null; and the declaration the SYMBOL stands for
 *   (followAliases, then declarationOf, calls.ts) as `{ id, name, kind, file }`, else null (an
 *   external symbol).
 * - sites: one entry per import ref site `<id>#k` (C-EXTRACT I26), k from 0, from data.bound_names
 *   and data.bound_imports (decision 270), entry k for site k. Each is `{ site, k, bound_name,
 *   bound_import, whole_module, answer, status, reason, target_module, target, target_paired }`:
 *   - site `<id>#<k>`; bound_name bound_names[k]; bound_import bound_imports[k]; whole_module true
 *     exactly when bound_imports[k] is '' (a whole-module binding).
 *   - The resolution carrier (data.resolution_status, resolution_reason, target_module: C-RESOLVE
 *     INV-28, entry k for site k) is present when any of the three is not undefined (null counts as
 *     present, and is then broken: see damaged).
 *   - A site whose carrier entry resolution_status[k] is not '' wrote no edge: answer 'carrier',
 *     status resolution_status[k], reason resolution_reason[k] and target_module target_module[k]
 *     (each null when ''), target null, target_paired null.
 *   - Any other site (no carrier, or resolution_status[k] is '') wrote an edge. With exactly one entry
 *     in `edges`: answer 'edge', status that edge's status, reason null, target_module null, target
 *     that entry, target_paired true: every site that wrote an edge wrote that one (its status is
 *     the edge's, which the first site to write it set: the graph records no other). With two or more:
 *     answer 'edge', status null, reason null, target_module null, target null, target_paired false:
 *     the graph does not record which of the IMPORT's edges this site wrote (one edge per IMPORT and
 *     SYMBOL pair, from the IMPORT, not the site; controller decision 273), so the site is NOT
 *     unresolved: its edge is one of `edges`, never guessed by name or order. With none: answer null
 *     and every other answer field null: the graph holds no answer for the site.
 * - loads (BMO-204, controller decision 354a Q5): the module files the statement loads, one entry per
 *   ImportRecord.loads entry, in that order: `{ symbol, fqn, file }`, file the MODULE declaration's
 *   file when there is one, else null (a LOADS edge to a SYMBOL no MODULE defines: never written by
 *   the resolve pass, INV-13). `[]` when the IMPORT has no LOADS edge (an external or unfound module,
 *   a graph written before schema 14, or a JavaScript importer: BMO-170).
 * - packages (schema version 15, ND-17, U8a): the packages the statement imports, one `PackageView`
 *   (packages.ts: `{ purl, name, ecosystem, first_party }`) per id of packageIndexOf(payload)
 *   .ofImport for the IMPORT, in that order; `[]` when it has none (a relative import, an unresolved
 *   one with no required package, or a graph written before schema 15).
 * - damaged: true when bound_names and bound_imports are not two arrays of strings of one length n,
 *   or the carrier is present and its three are not arrays of strings each of length n (C-EXTRACT
 *   I26, C-RESOLVE INV-28 broken). Nothing is then read by position: with the bound names broken,
 *   sites is []; with only the carrier broken, each site keeps site, k, bound_name, bound_import and
 *   whole_module, and every answer field is null (target_paired null). Else damaged is false.
 *
 * Freshness: freshnessOf(readDisk(status.root, file), index.files.get(file)), the disk read after the
 * graph read.
 *
 * The rows are paged by pageOf: tool `imports`; args `{ path: <the workspace path> }`; limit `limit` or
 * IMPORTS_DEFAULT_LIMIT; and the cursor.
 *
 * The result is `{ path, freshness, file, total, offset, rows }`: file `{ language, status,
 * syntax_error, version, loc, error_reason, stale_reason }` from the FileEntry, or null when the graph
 * holds no FILE there. syntax_error (L5f, owner decision 328: damage is never silent; controller
 * decision 328d, R11): the FILE's data.syntax_error when a string, else null.
 *
 * Partial (C-MCP I-30):
 * - stale_nodes: every page row's id when freshness is not `fresh` or the FileEntry is present and
 *   fileNotReady(its status, its language, its syntax_error !== null) (I-26's rule, its own file;
 *   L5f, decision 328b); otherwise the page rows whose
 *   stale or damaged is true. A FILE that is not ready makes the answer partial even with no row.
 * - The envelope gets notReadyFiles = index.notReadyFiles (I-27): an answer the resolve pass gave may
 *   be unresolved because its target's code FILE is not ready.
 *
 * Failures, each under the state read first: a rejected read is `read-failed`, with the error's
 * message (String() of a non-Error); a null read is `graph-unavailable`, with find_symbol's messages;
 * a refused cursor is its code and message.
 */
// REAL
export async function imports(source: GraphSource, args: ImportsArgs): Promise<Envelope> {
  const status = source.status();
  const { state } = status;
  const file = workspacePathOf(status.root, args.path);
  if (file === null) {
    return errorEnvelope(state, 'invalid-path', `not a path inside the workspace: ${args.path}`);
  }
  let payload: GraphPayload | null;
  try {
    payload = await source.read();
  } catch (error: unknown) {
    return errorEnvelope(
      state,
      'read-failed',
      error instanceof Error ? error.message : String(error),
    );
  }
  if (payload === null) return graphUnavailable(state, status.error);
  const index = indexOf(payload);
  const packageIndex = packageIndexOf(payload);
  const records = importRecordsOf(payload)
    .filter((r) => r.file === file)
    .toSorted((a, b) => compareRanges(a.range, b.range) || compareIds(a.id, b.id));
  const rows = records.map((r) => ({
    id: r.id,
    range: r.range,
    source_text: r.source_text,
    is_type_only: r.is_type_only,
    is_main_only: r.is_main_only,
    import_fallback: r.import_fallback,
    status: r.status,
    stale: r.stale,
    damaged: r.names === null || r.carrier.kind === 'broken',
    sites: siteRows(r),
    edges: r.edges.map(edgeView),
    loads: r.loads.map((l) => ({
      symbol: l.symbol,
      fqn: l.fqn,
      file: l.declaration?.file ?? null,
    })),
    packages: (packageIndex.ofImport.get(r.id) ?? []).flatMap((id) => {
      const view = packageIndex.byId.get(id);
      return view === undefined ? [] : [view];
    }),
  }));
  const entry = index.files.get(file);
  const notReady =
    entry !== undefined && fileNotReady(entry.status, entry.language, entry.syntax_error !== null);
  const freshness = freshnessOf(await readDisk(status.root, file), entry);
  const page = pageOf(rows, {
    tool: 'imports',
    args: { path: file },
    limit: args.limit ?? IMPORTS_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const stale = page.rows
    .filter((r) => notReady || freshness !== 'fresh' || r.stale || r.damaged)
    .map((r) => r.id);
  const envelope = pagedEnvelope(
    state,
    {
      path: file,
      freshness,
      file:
        entry === undefined
          ? null
          : {
              language: entry.language,
              status: entry.status,
              syntax_error: entry.syntax_error,
              version: entry.version,
              loc: entry.loc,
              error_reason: entry.error_reason,
              stale_reason: entry.stale_reason,
            },
      total: page.total,
      offset: page.offset,
      rows: page.rows,
    },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    index.notReadyFiles,
  );
  return notReady ? { ...envelope, partial: true } : envelope;
}
