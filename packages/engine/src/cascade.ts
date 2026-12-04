// The watch's cascade (U7.1.1; ND-9, F-4, VD-21; controller decisions 237 and 239): which held files
// a save re-resolves. A link answers a file's sites from that file's own extraction, its options and
// what the DefinitionLookup answers while it resolves that file (C-RESOLVE INV-27), so the resolve
// pass records, per file, every lookup query its links made about ANOTHER file, and a later save
// re-resolves exactly the held files one of whose recorded queries now answers differently.
//
// interfaceHash alone is not that gate (decision 239): python-path answers `from a import _private`
// (an underscore name never enters the hash), digest.ts leaves Python's `__all__` out, and the files
// with edges into a changed file miss a re-export hop (a.py imports f from p.py, which re-exports it
// from q.py; when p.py re-points to r.py, a.py's edges named q.py's f, never p.py, yet a.py read
// p.py's bindings). A body-only edit changes no answer, so it re-resolves no other file; a
// parameter-signature edit changes the hash and no answer of the default chain.

import type { ExtractedFileSet } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { DefinitionLookup } from '@cpg/resolve';
import type { HeldFile } from './held-files';

/** One DefinitionLookup call: its member and its arguments. */
export type LookupQuery =
  | {
      readonly method: 'isIndexed' | 'importBindings' | 'dunderAll' | 'moduleExports';
      readonly path: WorkspacePath;
    }
  | {
      readonly method: 'symbolNamed' | 'definerExported' | 'symbolsNamed';
      readonly path: WorkspacePath;
      readonly name: string;
    }
  | {
      readonly method: 'symbolAt';
      readonly path: WorkspacePath;
      readonly row: number;
      readonly column: number;
    }
  | { readonly method: 'hasSymbol'; readonly fqn: string };

/** The queries recorded while one file was resolved, by `queryKey`, in first-recorded order. */
export type FileReads = ReadonlyMap<string, LookupQuery>;

const seat = (what: string): Error => new Error(`SEAT: ${what} is U7.1.1 (sprint 89)`);

/**
 * The JSON text of the array `[method, ...arguments]`, the arguments in the member's own parameter
 * order: `[method, fqn]` for hasSymbol, `[method, path, row, column]` for symbolAt, `[method, path,
 * name]` for symbolNamed, definerExported and symbolsNamed, `[method, path]` for the rest. Two
 * queries have one key exactly when they ask the same member the same arguments.
 */
export function queryKey(_query: LookupQuery): string {
  // SEAT
  throw seat('queryKey');
}

/**
 * What `lookup` answers to `query`, as text: `JSON.stringify` of the member's return value, or
 * `'undefined'` when that is undefined (JSON.stringify gives no text for it). An optional member
 * `lookup` does not have (moduleExports, definerExported, symbolsNamed) answers undefined. So two
 * answers are the same exactly when their JSON is.
 */
export function askLookup(_lookup: DefinitionLookup, _query: LookupQuery): string {
  // SEAT
  throw seat('askLookup');
}

/**
 * Records the queries the links make while the resolve pass resolves one file at a time.
 * - `lookup` answers every member exactly as `inner` does (the very values `inner` returns), and has
 *   `moduleExports`, `definerExported` and `symbolsNamed` exactly when `inner` has them. Each call is
 *   first given to `note` as its LookupQuery.
 * - `begin(path, own)` starts recording for the file `path`; `own` is the fqns of that file's own
 *   `symbols`. A `begin` while recording drops what was recorded and starts again.
 * - `note(query)`, while recording for P: a query whose `path` is P, or a hasSymbol query whose fqn
 *   `own` holds, is not recorded (a file's own data changes only with a save of that file, which
 *   resolves it whole); any other query is recorded under its `queryKey`, once. While not recording
 *   (before the first `begin`, or after an `end`), it records nothing and `untracked` becomes true:
 *   a link read the lookup outside a resolve call, so its reads cannot be attributed to a file.
 * - `end()` returns what was recorded since `begin` (FileReads) and stops recording; without a
 *   `begin`, an empty map.
 * - `untracked` is false until such a note.
 */
export class ReadRecorder {
  readonly lookup: DefinitionLookup;

  constructor(inner: DefinitionLookup) {
    // SEAT
    this.lookup = inner;
    throw seat('ReadRecorder');
  }

  get untracked(): boolean {
    // SEAT
    throw seat('ReadRecorder.untracked');
  }

  begin(_path: WorkspacePath, _own: ReadonlySet<string>): void {
    // SEAT
    throw seat('ReadRecorder.begin');
  }

  note(_query: LookupQuery): void {
    // SEAT
    throw seat('ReadRecorder.note');
  }

  end(): FileReads {
    // SEAT
    throw seat('ReadRecorder.end');
  }
}

/**
 * The watch's held reads (U7.1.1): for each held file (a READER), the queries recorded the last time
 * the pass resolved it whole, indexed by the file each query is about. The watch's own record, never
 * a store read.
 */
export class ReadIndex {
  /** Holds each entry of `entries` as `hold` does, in order. */
  constructor(_entries: ReadonlyMap<WorkspacePath, FileReads> = new Map()) {
    // SEAT
    throw seat('ReadIndex');
  }

  /** Holds `reads` (the map given, not copied) for `reader`, replacing what it held for it. */
  hold(_reader: WorkspacePath, _reads: FileReads): void {
    // SEAT
    throw seat('ReadIndex.hold');
  }

  /** Forgets `reader` and its reads; a reader it does not hold is a no-op. */
  forget(_reader: WorkspacePath): void {
    // SEAT
    throw seat('ReadIndex.forget');
  }

  /** Every reader whose held reads have a query under `key`, in no particular order. */
  readers(_key: string): ReadonlySet<WorkspacePath> {
    // SEAT
    throw seat('ReadIndex.readers');
  }

  /**
   * The held readers a batch must resolve whole again, a new set (decision 237 (b)):
   * - `before` maps every path the batch deleted or extracted to the HeldFile the watch held for it
   *   before the batch, or undefined when it held none (a created file); `set` is the pass's sealed
   *   set after the batch and `lookup` is `createDefinitionLookup(set)`, the pass's own (never a
   *   recording one). OLD is `createDefinitionLookup` over the sealed `lookupFile` of every HeldFile
   *   `before` holds.
   * - A held query with a `path` that `before` names CHANGED when `askLookup(OLD, query)` differs
   *   from `askLookup(lookup, query)`; one about any other path did not (no other file changed).
   * - A hasSymbol query for fqn F CHANGED when, for some path of `before`, exactly one of its old
   *   symbols (its HeldFile's) and its new ones (`set`'s file at that path; none when `set` has no
   *   such file) holds F, and F's presence differs: before, OLD holds F or a file of `set` at a path
   *   `before` does not name holds it; after, `lookup.hasSymbol(F)`.
   * - The result: every reader of a CHANGED query, less every path `before` names (those the batch
   *   resolves whole anyway, or deleted). Empty when nothing changed: a body-only edit.
   * Pure: the index is read, never changed.
   */
  cascade(
    _before: ReadonlyMap<WorkspacePath, HeldFile | undefined>,
    _set: ExtractedFileSet,
    _lookup: DefinitionLookup,
  ): Set<WorkspacePath> {
    // SEAT
    throw seat('ReadIndex.cascade');
  }
}
