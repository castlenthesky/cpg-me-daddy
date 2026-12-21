// importers (U10.1 part 2b, sprint 90h, C-MCP I-31): the IMPORTs across the graph that depend on a
// file, by the resolved edge or by the module the resolver found (controller decisions 269, 273).

import { packageIndexOf } from './packages';
import { compareCodeUnits } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import { errorEnvelope, pagedEnvelope } from './envelope';
import type { Envelope } from './envelope';
import type { GraphSource, GraphState } from './graph-source';
import { fileNotReady, indexOf } from '@cpg/engine';
import { compareRanges, importRecordsOf } from './imports';
import { pageOf } from './page';
import { workspacePathOf } from './paths';
import { graphUnavailable } from './symbols';

export const IMPORTERS_DEFAULT_LIMIT = 100;

export interface ImportersArgs {
  readonly path: string;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

/**
 * importers, answered from the payload source.read() gives, through indexOf and callIndexOf, under
 * the state of source.status(), read once and before anything else.
 *
 * The file is workspacePathOf(status.root, path) (paths.ts). Null is `invalid-path`, "not a path
 * inside the workspace: <path as given>", before any read. No disk is read.
 *
 * A package (schema version 15, ND-17, U8a): a `path` that starts with `pkg:` is a purl, not a file,
 * and is never refused as a path. The rows are then the IMPORTs (each once, `data.file` a string) whose
 * packageIndexOf(payload).ofImport entry holds a PACKAGE whose PackageView purl is the purl, in the
 * order below, each `{ import, file, range, source_text, via: 'package', k: null, site: null,
 * bound_name: null, whole_module: null, status: null, reason: null, declaration: null, stale }`, every
 * one counted. The result is `{ path: <the purl>, file: null, package, total, offset, rows, ambiguous:
 * [], damaged: [] }`, package that PACKAGE's PackageView, or null (and no row) when the payload holds
 * no PACKAGE of that purl. Partial, paging (args `{ path: <the purl> }`) and failures as below; a file
 * path's result has no `package` key.
 *
 * Every IMPORT node whose data.file is a string is read, in the order below. It gives entries of two
 * kinds (controller decision 269, as confirmed by decision 273):
 * - edge: its IMPORTS edges to a SYMBOL node whose data.status is 'resolved' or 'ambiguous', in
 *   payload order, whose SYMBOL stands for (followAliases, then declarationOf, calls.ts) a declaration
 *   whose file is the file, one entry per (IMPORT, declaration): the first such edge in payload order
 *   gives it, and a later edge to that declaration (through another SYMBOL, or with the other status)
 *   adds none. Each is `{ import, file, range, source_text, via: 'edge', k: null, site: null,
 *   bound_name: null, whole_module: null, status, reason: null, declaration, stale }`, status that
 *   edge's status, declaration that one's `{ id, name, kind, fqn }`. The edge belongs to the IMPORT,
 *   not to a site (decision 273), so it names no site. An edge of any other status (external, or a
 *   status that is not a string) makes no importer: decision 269 counts a resolved edge, and the
 *   resolve pass writes no other status to a workspace declaration.
 * - carrier: for each site k, in k order, whose carrier entry target_module[k] is the file (the
 *   module the resolver found for a name that wrote no edge, whatever its status: `from m import
 *   missing` still depends on m's file): `{ import, file, range, source_text, via: 'carrier', k, site:
 *   '<import>#<k>', bound_name: bound_names[k], whole_module: bound_imports[k] is '', status:
 *   resolution_status[k], reason: resolution_reason[k] or null when '', declaration: null, stale }`.
 *   Only an IMPORT whose bound_names and bound_imports are arrays of strings of one length n and whose
 *   resolution_status, resolution_reason and target_module are arrays of strings each of length n
 *   (C-EXTRACT I26, C-RESOLVE INV-28) gives carrier entries; one whose arrays break that, when its
 *   carrier is present (any of the three not undefined: null counts as present), gives none, and is
 *   `damaged`; its edge entries are read as any IMPORT's.
 * - module (BMO-204, controller decisions 354 and 354a; I-31 amended): its LOADS edges, in payload
 *   order, to a SYMBOL that declarationOf (calls.ts; no ALIAS_OF is followed: a LOADS target is a
 *   module's own SYMBOL) maps to a MODULE declaration whose file is the file. At most one entry per
 *   IMPORT, and only when the IMPORT gives no edge entry and no carrier entry (so `from m import f`,
 *   whose IMPORTS edge or carrier already names m's file, adds no second row, and the importers of a
 *   module that defines what they import are as before): `{ import, file, range, source_text, via:
 *   'module', k: null, site: null, bound_name: null, whole_module: null, status: 'resolved', reason:
 *   null, declaration, stale }`, declaration that MODULE's `{ id, name, kind: 'module', fqn }`. Like
 *   an edge entry it names no site: the LOADS edge belongs to the IMPORT. So the importers of a
 *   package __init__ or a barrel index, which define nothing their importers import, are rows.
 * In each entry: import the IMPORT's id; file its data.file; range and source_text its data's values
 * when strings, else null; stale true when the IMPORT is stale by the rule Declaration.stale states
 * (graph-index.ts: a string status other than 'ready', no FILE at data.file, data.revision_id not a
 * string, the FILE's revision_id null, or the two differ) or its FILE is present and fileNotReady
 * (L5f, decision 328b: with its FileEntry's syntax_error !== null as `damaged`).
 *
 * Counted: an entry whose status is not 'ambiguous' (a resolved edge entry, or a carrier entry of any
 * other status). Each such entry is a row, and `total` counts rows, not IMPORTs: an IMPORT reaching
 * two declarations of the file, or with two carrier sites naming it, gives two rows. An entry whose
 * status is 'ambiguous' (an edge or a carrier site) is listed in `ambiguous`, never counted, as
 * callers_of keeps unattributed sites apart.
 *
 * Order, for rows and for `ambiguous`: by the IMPORT's file in code-unit order, then its start line,
 * then start column (positionOf(range), numerically; a null or unparsable range after every parsable
 * one), then its id (code-unit order); within one IMPORT, its edge entries in the order above, then
 * its carrier entries by k, then its module entry.
 *
 * The rows are paged by pageOf: tool `importers`; args `{ path: <the workspace path> }`; limit `limit`
 * or IMPORTERS_DEFAULT_LIMIT; and the cursor. `ambiguous` is listed whole, unpaged.
 *
 * The result is `{ path, file, total, offset, rows, ambiguous, damaged }`: file `{ language, status,
 * syntax_error, version, loc, error_reason, stale_reason }` from the FileEntry at the path, or null;
 * damaged the ids of the IMPORTs whose carrier broke I26 or INV-28, in the order above. syntax_error
 * (L5f, owner decision 328: damage is never silent; controller decision 328d, R11): the FILE's
 * data.syntax_error when a string, else null.
 *
 * Partial (C-MCP I-31): stale_nodes are the import ids of the page rows whose stale is true, each once,
 * in row order, then each id in `damaged` not already listed (an IMPORT whose names cannot be read
 * may be an importer the answer cannot show). The envelope gets notReadyFiles = index.notReadyFiles
 * (I-27, decision 269): an importer may be missing because its code FILE is not ready.
 *
 * Failures, each under the state read first: a rejected read is `read-failed`, with the error's
 * message (String() of a non-Error); a null read is `graph-unavailable`, with find_symbol's messages;
 * a refused cursor is its code and message.
 */
// REAL
export async function importers(source: GraphSource, args: ImportersArgs): Promise<Envelope> {
  const status = source.status();
  const { state } = status;
  if (args.path.startsWith('pkg:')) return packageImporters(source, state, status.error, args);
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
  const records = importRecordsOf(payload).toSorted(
    (a, b) =>
      compareCodeUnits(a.file, b.file) ||
      compareRanges(a.range, b.range) ||
      compareCodeUnits(a.id, b.id),
  );
  const counted: { id: string; row: Entry }[] = [];
  const ambiguous: Entry[] = [];
  const damaged: string[] = [];
  for (const r of records) {
    const fileEntry = index.files.get(r.file);
    const stale =
      r.stale ||
      (fileEntry !== undefined &&
        fileNotReady(fileEntry.status, fileEntry.language, fileEntry.syntax_error !== null));
    const base = { import: r.id, file: r.file, range: r.range, source_text: r.source_text };
    const entries: { key: string; entry: Entry }[] = [];
    const seen = new Set<string>();
    for (const e of r.edges) {
      const d = e.declaration;
      if ((e.status !== 'resolved' && e.status !== 'ambiguous') || d?.file !== file) continue;
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      entries.push({
        key: `edge|${e.symbol}`,
        entry: {
          ...base,
          via: 'edge',
          k: null,
          site: null,
          bound_name: null,
          whole_module: null,
          status: e.status,
          reason: null,
          declaration: { id: d.id, name: d.name, kind: d.kind, fqn: d.fqn },
          stale,
        },
      });
    }
    const { carrier } = r;
    if (carrier.kind !== 'absent' && (r.names === null || carrier.kind === 'broken')) {
      damaged.push(r.id);
    } else if (carrier.kind === 'valid' && r.names !== null) {
      r.names.forEach((name, k) => {
        if (carrier.module[k] !== file) return;
        entries.push({
          key: `carrier|${k}`,
          entry: {
            ...base,
            via: 'carrier',
            k,
            site: `${r.id}#${k}`,
            bound_name: name,
            whole_module: r.bound?.[k] === '',
            status: carrier.status[k] ?? null,
            reason: carrier.reason[k] === '' ? null : (carrier.reason[k] ?? null),
            declaration: null,
            stale,
          },
        });
      });
    }
    if (entries.length === 0) {
      const loaded = r.loads.find((l) => l.declaration?.file === file);
      const d = loaded?.declaration;
      if (loaded !== undefined && d !== null && d !== undefined) {
        entries.push({
          key: `module|${loaded.symbol}`,
          entry: {
            ...base,
            via: 'module',
            k: null,
            site: null,
            bound_name: null,
            whole_module: null,
            status: 'resolved',
            reason: null,
            declaration: { id: d.id, name: d.name, kind: d.kind, fqn: d.fqn },
            stale,
          },
        });
      }
    }
    for (const { key, entry } of entries) {
      if (entry.status === 'ambiguous') ambiguous.push(entry);
      else counted.push({ id: `${r.id}|${key}`, row: entry });
    }
  }
  const page = pageOf(counted, {
    tool: 'importers',
    args: { path: file },
    limit: args.limit ?? IMPORTERS_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const rows = page.rows.map((w) => w.row);
  const stale = [...new Set(rows.filter((r) => r.stale).map((r) => r.import)), ...damaged];
  const entry = index.files.get(file);
  return pagedEnvelope(
    state,
    {
      path: file,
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
      rows,
      ambiguous,
      damaged,
    },
    stale,
    { truncated: page.truncated, cursor: page.cursor },
    index.notReadyFiles,
  );
}

/** importers of a package (ND-17, U8a): `args.path` is a purl. */
async function packageImporters(
  source: GraphSource,
  state: GraphState,
  statusError: string | null,
  args: ImportersArgs,
): Promise<Envelope> {
  const purl = args.path;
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
  if (payload === null) return graphUnavailable(state, statusError);
  const index = indexOf(payload);
  const packages = packageIndexOf(payload);
  const found = [...packages.byId].find(([, view]) => view.purl === purl);
  const records = importRecordsOf(payload).toSorted(
    (a, b) =>
      compareCodeUnits(a.file, b.file) ||
      compareRanges(a.range, b.range) ||
      compareCodeUnits(a.id, b.id),
  );
  const counted: { id: string; row: Entry }[] = [];
  for (const r of records) {
    if (found === undefined || !(packages.ofImport.get(r.id) ?? []).includes(found[0])) continue;
    const fileEntry = index.files.get(r.file);
    const stale =
      r.stale ||
      (fileEntry !== undefined &&
        fileNotReady(fileEntry.status, fileEntry.language, fileEntry.syntax_error !== null));
    counted.push({
      id: r.id,
      row: {
        import: r.id,
        file: r.file,
        range: r.range,
        source_text: r.source_text,
        via: 'package',
        k: null,
        site: null,
        bound_name: null,
        whole_module: null,
        status: null,
        reason: null,
        declaration: null,
        stale,
      },
    });
  }
  const page = pageOf(counted, {
    tool: 'importers',
    args: { path: purl },
    limit: args.limit ?? IMPORTERS_DEFAULT_LIMIT,
    cursor: args.cursor,
  });
  if (page.kind === 'refused') return errorEnvelope(state, page.code, page.message);
  const rows = page.rows.map((w) => w.row);
  return pagedEnvelope(
    state,
    {
      path: purl,
      file: null,
      package: found?.[1] ?? null,
      total: page.total,
      offset: page.offset,
      rows,
      ambiguous: [],
      damaged: [],
    },
    [...new Set(rows.filter((r) => r.stale).map((r) => r.import))],
    { truncated: page.truncated, cursor: page.cursor },
    index.notReadyFiles,
  );
}

interface Entry {
  readonly import: string;
  readonly file: string;
  readonly range: string | null;
  readonly source_text: string | null;
  readonly via: 'edge' | 'carrier' | 'module' | 'package';
  readonly k: number | null;
  readonly site: string | null;
  readonly bound_name: string | null;
  readonly whole_module: boolean | null;
  readonly status: string | null;
  readonly reason: string | null;
  readonly declaration: {
    readonly id: string;
    readonly name: string;
    readonly kind: string | null;
    readonly fqn: string | null;
  } | null;
  readonly stale: boolean;
}
