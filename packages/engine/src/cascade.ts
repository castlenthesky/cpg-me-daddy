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

import { sealExtractedFiles, type ExtractedFile, type PythonClasses } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import {
  createDefinitionLookup,
  type DefinitionLookup,
  type WorkspaceDefinitions,
} from '@cpg/resolve';
import { extractionOf, lookupFile, type HeldFile, type PassFile } from './held-files';

/** One DefinitionLookup call: its member and its arguments. */
export type LookupQuery =
  | {
      readonly method:
        | 'isIndexed'
        | 'importBindings'
        | 'dunderAll'
        | 'moduleExports'
        | 'exactDunderAll'
        | 'importFallbacks'
        | 'pythonClasses';
      readonly path: WorkspacePath;
    }
  | {
      readonly method: 'symbolNamed' | 'definerExported' | 'symbolsNamed' | 'fallbackNamed';
      readonly path: WorkspacePath;
      readonly name: string;
    }
  | {
      readonly method: 'symbolAt';
      readonly path: WorkspacePath;
      readonly row: number;
      readonly column: number;
    }
  | { readonly method: 'hasSymbol'; readonly fqn: string }
  | { readonly method: 'holdsFunction'; readonly path: WorkspacePath; readonly fqn: string }
  | { readonly method: 'typeMembers'; readonly typeFqn: string; readonly name: string }
  | { readonly method: 'declaredReturns'; readonly fqn: string }
  | { readonly method: 'typeBases'; readonly typeFqn: string }
  | { readonly method: 'augmented'; readonly name: string }
  | { readonly method: 'pythonSubclassCandidates'; readonly name: string }
  | { readonly method: 'pythonAliases'; readonly name: string };

/** The queries recorded while one file was resolved, by `queryKey`, in first-recorded order. */
export type FileReads = ReadonlyMap<string, LookupQuery>;

/**
 * The JSON text of the array `[method, ...arguments]`, the arguments in the member's own parameter
 * order: `[method, fqn]` for hasSymbol, `[method, path, row, column]` for symbolAt, `[method, path,
 * name]` for symbolNamed, definerExported and symbolsNamed, `[method, typeFqn, name]` for
 * typeMembers (BMO-229 R1a), `[method, fqn]` for declaredReturns (BMO-229 R1c), `[method, typeFqn]`
 * for typeBases (BMO-229 R1f), `[method, name]` for augmented (BMO-237), pythonSubclassCandidates and
 * pythonAliases (BMO-244 part 2), `[method, path]` for the rest (pythonClasses among them, BMO-244
 * part 1). Two
 * queries have one key exactly when they ask the same member the same arguments.
 */
export function queryKey(query: LookupQuery): string {
  // REAL
  switch (query.method) {
    case 'hasSymbol':
      return JSON.stringify([query.method, query.fqn]);
    case 'typeMembers':
      return JSON.stringify([query.method, query.typeFqn, query.name]);
    case 'declaredReturns':
      return JSON.stringify([query.method, query.fqn]);
    case 'typeBases':
      return JSON.stringify([query.method, query.typeFqn]);
    case 'augmented':
      return JSON.stringify([query.method, query.name]);
    case 'pythonSubclassCandidates':
    case 'pythonAliases':
      return JSON.stringify([query.method, query.name]);
    case 'symbolAt':
      return JSON.stringify([query.method, query.path, query.row, query.column]);
    case 'holdsFunction':
      return JSON.stringify([query.method, query.path, query.fqn]);
    case 'symbolNamed':
    case 'definerExported':
    case 'symbolsNamed':
    case 'fallbackNamed':
      return JSON.stringify([query.method, query.path, query.name]);
    default:
      // isIndexed, importBindings, dunderAll, moduleExports, exactDunderAll, importFallbacks, pythonClasses.
      return JSON.stringify([query.method, query.path]);
  }
}

/** JSON.stringify of `value`, or `'undefined'` when it is undefined. */
const answerText = (value: unknown): string =>
  value === undefined ? 'undefined' : JSON.stringify(value);

/**
 * What `lookup` answers to `query`, as text: `JSON.stringify` of the member's return value, or
 * `'undefined'` when that is undefined (JSON.stringify gives no text for it). An optional member
 * `lookup` does not have (moduleExports, definerExported, symbolsNamed, fallbackNamed, importFallbacks,
 * exactDunderAll, typeMembers, declaredReturns, typeBases, augmented, pythonClasses,
 * pythonSubclassCandidates, pythonAliases) answers undefined. So two
 * answers are the same exactly when their JSON is.
 */
export function askLookup(lookup: DefinitionLookup, query: LookupQuery): string {
  // REAL
  switch (query.method) {
    case 'hasSymbol':
      return answerText(lookup.hasSymbol(query.fqn));
    case 'typeMembers':
      return answerText(lookup.typeMembers?.(query.typeFqn, query.name));
    case 'declaredReturns':
      return answerText(lookup.declaredReturns?.(query.fqn));
    case 'typeBases':
      return answerText(lookup.typeBases?.(query.typeFqn));
    case 'augmented':
      return answerText(lookup.augmented?.(query.name));
    case 'pythonSubclassCandidates':
      return answerText(lookup.pythonSubclassCandidates?.(query.name));
    case 'pythonAliases':
      return answerText(lookup.pythonAliases?.(query.name));
    case 'symbolAt':
      return answerText(lookup.symbolAt(query.path, query.row, query.column));
    case 'symbolNamed':
      return answerText(lookup.symbolNamed(query.path, query.name));
    case 'holdsFunction':
      return answerText(lookup.holdsFunction?.(query.path, query.fqn));
    case 'definerExported':
      return answerText(lookup.definerExported?.(query.path, query.name));
    case 'symbolsNamed':
      return answerText(lookup.symbolsNamed?.(query.path, query.name));
    case 'fallbackNamed':
      return answerText(lookup.fallbackNamed?.(query.path, query.name));
    case 'importFallbacks':
      return answerText(lookup.importFallbacks?.(query.path));
    case 'isIndexed':
      return answerText(lookup.isIndexed(query.path));
    case 'importBindings':
      return answerText(lookup.importBindings(query.path));
    case 'dunderAll':
      return answerText(lookup.dunderAll(query.path));
    case 'exactDunderAll':
      return answerText(lookup.exactDunderAll?.(query.path));
    case 'pythonClasses':
      return answerText(lookup.pythonClasses?.(query.path));
    default:
      // moduleExports.
      return answerText(lookup.moduleExports?.(query.path));
  }
}

/** What a ReadRecorder records for the file it is resolving. */
interface Recording {
  readonly path: WorkspacePath;
  readonly own: ReadonlySet<string>;
  readonly reads: Map<string, LookupQuery>;
}

/**
 * Records the queries the links make while the resolve pass resolves one file at a time.
 * - `lookup` answers every member exactly as `inner` does (the very values `inner` returns), and has
 *   `moduleExports`, `definerExported`, `symbolsNamed`, `fallbackNamed`, `exactDunderAll`, `importFallbacks`,
 *   `typeMembers` (BMO-229 R1a), `declaredReturns` (BMO-229 R1c), `typeBases` (BMO-229 R1f), `augmented` (BMO-237), `pythonClasses` (BMO-244 part 1), `pythonSubclassCandidates` and `pythonAliases` (BMO-244 part 2) exactly when `inner` has them. Each call is first given to `note` as its LookupQuery.
 * - `begin(path, own)` starts recording for the file `path`; `own` is the fqns of that file's own
 *   `symbols`. A `begin` while recording drops what was recorded and starts again.
 * - `note(query)`, while recording for P: a query whose `path` is P, a hasSymbol query whose fqn
 *   `own` holds, or a typeMembers or typeBases query whose typeFqn `own` holds (a type P declares), is not recorded (a file's own data changes only with a save of that file, which
 *   resolves it whole); any other query is recorded under its `queryKey`, once: an augmented,
 *   pythonSubclassCandidates or pythonAliases query always (it has no path, and its answer spans
 *   every file). While not recording
 *   (before the first `begin`, or after an `end`), it records nothing and `untracked` becomes true:
 *   a link read the lookup outside a resolve call, so its reads cannot be attributed to a file.
 * - `end()` returns what was recorded since `begin` (FileReads) and stops recording; without a
 *   `begin`, an empty map.
 * - `untracked` is false until such a note.
 */
export class ReadRecorder {
  readonly lookup: DefinitionLookup;
  private recording: Recording | undefined;
  private readOutside = false;

  constructor(inner: DefinitionLookup) {
    // REAL
    const lookup: DefinitionLookup = {
      symbolAt: (path, row, column) => {
        this.note({ method: 'symbolAt', path, row, column });
        return inner.symbolAt(path, row, column);
      },
      symbolNamed: (path, name) => {
        this.note({ method: 'symbolNamed', path, name });
        return inner.symbolNamed(path, name);
      },
      hasSymbol: (fqn) => {
        this.note({ method: 'hasSymbol', fqn });
        return inner.hasSymbol(fqn);
      },
      isIndexed: (path) => {
        this.note({ method: 'isIndexed', path });
        return inner.isIndexed(path);
      },
      importBindings: (path) => {
        this.note({ method: 'importBindings', path });
        return inner.importBindings(path);
      },
      dunderAll: (path) => {
        this.note({ method: 'dunderAll', path });
        return inner.dunderAll(path);
      },
    };
    const moduleExports = inner.moduleExports?.bind(inner);
    if (moduleExports !== undefined) {
      lookup.moduleExports = (path) => {
        this.note({ method: 'moduleExports', path });
        return moduleExports(path);
      };
    }
    const exactDunderAll = inner.exactDunderAll?.bind(inner);
    if (exactDunderAll !== undefined) {
      lookup.exactDunderAll = (path) => {
        this.note({ method: 'exactDunderAll', path });
        return exactDunderAll(path);
      };
    }
    const pythonClasses = inner.pythonClasses?.bind(inner);
    if (pythonClasses !== undefined) {
      lookup.pythonClasses = (path) => {
        this.note({ method: 'pythonClasses', path });
        return pythonClasses(path);
      };
    }
    const holdsFunction = inner.holdsFunction?.bind(inner);
    if (holdsFunction !== undefined) {
      lookup.holdsFunction = (path, fqn) => {
        this.note({ method: 'holdsFunction', path, fqn });
        return holdsFunction(path, fqn);
      };
    }
    const definerExported = inner.definerExported?.bind(inner);
    if (definerExported !== undefined) {
      lookup.definerExported = (path, name) => {
        this.note({ method: 'definerExported', path, name });
        return definerExported(path, name);
      };
    }
    const symbolsNamed = inner.symbolsNamed?.bind(inner);
    if (symbolsNamed !== undefined) {
      lookup.symbolsNamed = (path, name) => {
        this.note({ method: 'symbolsNamed', path, name });
        return symbolsNamed(path, name);
      };
    }
    const fallbackNamed = inner.fallbackNamed?.bind(inner);
    if (fallbackNamed !== undefined) {
      lookup.fallbackNamed = (path, name) => {
        this.note({ method: 'fallbackNamed', path, name });
        return fallbackNamed(path, name);
      };
    }
    const importFallbacks = inner.importFallbacks?.bind(inner);
    if (importFallbacks !== undefined) {
      lookup.importFallbacks = (path, reader) => {
        // A `reader` is a place of the file being resolved, whose own reads are not recorded.
        this.note({ method: 'importFallbacks', path });
        return importFallbacks(path, reader);
      };
    }
    const typeMembers = inner.typeMembers?.bind(inner);
    if (typeMembers !== undefined) {
      lookup.typeMembers = (typeFqn, name) => {
        this.note({ method: 'typeMembers', typeFqn, name });
        return typeMembers(typeFqn, name);
      };
    }
    const declaredReturns = inner.declaredReturns?.bind(inner);
    if (declaredReturns !== undefined) {
      lookup.declaredReturns = (fqn) => {
        this.note({ method: 'declaredReturns', fqn });
        return declaredReturns(fqn);
      };
    }
    const typeBases = inner.typeBases?.bind(inner);
    if (typeBases !== undefined) {
      lookup.typeBases = (typeFqn) => {
        this.note({ method: 'typeBases', typeFqn });
        return typeBases(typeFqn);
      };
    }
    const augmented = inner.augmented?.bind(inner);
    if (augmented !== undefined) {
      lookup.augmented = (name) => {
        this.note({ method: 'augmented', name });
        return augmented(name);
      };
    }
    const pythonSubclassCandidates = inner.pythonSubclassCandidates?.bind(inner);
    if (pythonSubclassCandidates !== undefined) {
      lookup.pythonSubclassCandidates = (name) => {
        this.note({ method: 'pythonSubclassCandidates', name });
        return pythonSubclassCandidates(name);
      };
    }
    const pythonAliases = inner.pythonAliases?.bind(inner);
    if (pythonAliases !== undefined) {
      lookup.pythonAliases = (name) => {
        this.note({ method: 'pythonAliases', name });
        return pythonAliases(name);
      };
    }
    this.lookup = lookup;
  }

  get untracked(): boolean {
    // REAL
    return this.readOutside;
  }

  begin(path: WorkspacePath, own: ReadonlySet<string>): void {
    // REAL
    this.recording = { path, own, reads: new Map() };
  }

  note(query: LookupQuery): void {
    // REAL
    const at = this.recording;
    if (at === undefined) {
      this.readOutside = true;
      return;
    }
    if (
      query.method === 'hasSymbol' || query.method === 'declaredReturns'
        ? at.own.has(query.fqn)
        : query.method === 'typeMembers' || query.method === 'typeBases'
          ? at.own.has(query.typeFqn)
          : query.method === 'augmented' ||
              query.method === 'pythonSubclassCandidates' ||
              query.method === 'pythonAliases'
            ? false
            : query.path === at.path
    ) {
      return;
    }
    const key = queryKey(query);
    if (!at.reads.has(key)) at.reads.set(key, query);
  }

  end(): FileReads {
    // REAL
    const at = this.recording;
    this.recording = undefined;
    return at === undefined ? new Map() : at.reads;
  }
}

/** A pythonClasses channel as text with every class entry's `position` left out (e1, BMO-244 part 2). */
const channelText = (channel: PythonClasses | undefined): string =>
  channel === undefined
    ? 'undefined'
    : JSON.stringify({
        ...channel,
        classes: channel.classes.map(({ position: _position, ...rest }) => rest),
      });

/** `path` with the other files its Python module can be; any other file alone. */
function sameModule(path: WorkspacePath): WorkspacePath[] {
  const module = /^(.*?)(?:(?:^|\/)__init__)?\.pyi?$/.exec(path)?.[1];
  if (module === undefined || module === '') return [path];
  return ['.py', '.pyi', '/__init__.py', '/__init__.pyi']
    .map((end) => `${module}${end}`)
    .filter(isWorkspacePath);
}

/** One held query and the readers that hold it. */
interface HeldQuery {
  readonly key: string;
  readonly query: LookupQuery;
  readonly readers: Set<WorkspacePath>;
  /** The held queries about the same path (the same fqn, for hasSymbol) by key, this one among them. */
  readonly peers: Map<string, HeldQuery>;
}

/** The files after a batch: the pass's own workspace, or a sealed set. */
interface FilesNow {
  readonly files: ReadonlyMap<WorkspacePath, PassFile>;
}

/** One batch as `ReadIndex.cascade` compares it, and the readers it has reached so far. */
interface BatchChange {
  readonly before: ReadonlyMap<WorkspacePath, HeldFile | undefined>;
  readonly set: FilesNow;
  /** The pass's own lookup: every file of `set`. */
  readonly now: WorkspaceDefinitions;
  /** OLD: the batch's files as the watch held them before it. */
  readonly old: DefinitionLookup;
  readonly reached: Set<WorkspacePath>;
}

/** `createDefinitionLookup` over `files` alone. */
function lookupOver(files: readonly ExtractedFile[]): DefinitionLookup {
  const sealed = sealExtractedFiles(files);
  if (sealed.kind === 'failed') {
    throw new Error(`duplicate paths: ${sealed.duplicatePaths.join(', ')}`);
  }
  return createDefinitionLookup(sealed.set);
}

/** OLD: the lookup over the files the watch held for the batch's paths. */
function lookupBefore(before: BatchChange['before']): DefinitionLookup {
  const files: ExtractedFile[] = [];
  for (const held of before.values()) {
    if (held !== undefined) files.push(lookupFile(held));
  }
  return lookupOver(files);
}

/** NEW: the lookup over the files `set` has at the batch's paths. */
function lookupAfter({ before, set }: BatchChange): DefinitionLookup {
  const files: ExtractedFile[] = [];
  for (const path of before.keys()) {
    const file = set.files.get(path);
    if (file !== undefined) files.push(extractionOf(file));
  }
  return lookupOver(files);
}

function reach(batch: BatchChange, entry: HeldQuery): void {
  for (const reader of entry.readers) batch.reached.add(reader);
}

/** Reaches the readers of each of `entries` that OLD and `after` answer differently. */
function reachChanged(
  batch: BatchChange,
  entries: Iterable<HeldQuery>,
  after: DefinitionLookup,
): void {
  for (const entry of entries) {
    if (askLookup(batch.old, entry.query) !== askLookup(after, entry.query)) reach(batch, entry);
  }
}

/** The fqns that exactly one of `path`'s old and new symbols holds: those that went, then those that came. */
function movedFqns({ before, set }: BatchChange, path: WorkspacePath): string[] {
  const oldFqns = new Set((before.get(path)?.symbols ?? []).map((sym) => sym.fqn));
  const newFqns = new Set((set.files.get(path)?.symbols ?? []).map((sym) => sym.fqn));
  return [
    ...[...oldFqns].filter((fqn) => !newFqns.has(fqn)),
    ...[...newFqns].filter((fqn) => !oldFqns.has(fqn)),
  ];
}

/** The fqns `fqnsOf` reads from the batch's files, held and new. */
function touchedFqns(
  { before, set }: BatchChange,
  fqnsOf: (file: HeldFile | ExtractedFile) => readonly string[] | undefined,
): Set<string> {
  const touched = new Set<string>();
  for (const [path, held] of before) {
    for (const file of [held, set.files.get(path)]) {
      if (file === undefined) continue;
      for (const fqn of fqnsOf(file) ?? []) touched.add(fqn);
    }
  }
  return touched;
}

/** Whether the batch can change what an `augmented` query answers (BMO-237). */
function mayAugment({ before, set }: BatchChange): boolean {
  for (const [path, held] of before) {
    if (
      held?.augmentation !== undefined ||
      set.files.get(path)?.augmentation !== undefined ||
      path.endsWith('.js') ||
      path.endsWith('.jsx')
    ) {
      return true;
    }
  }
  return false;
}

/** Whether some file of the batch has another Python channel than it had, positions aside (BMO-244 part 2). */
function channelChanged({ before, set }: BatchChange): boolean {
  for (const [path, held] of before) {
    if (channelText(held?.pythonClasses) !== channelText(set.files.get(path)?.pythonClasses)) {
      return true;
    }
  }
  return false;
}

/**
 * The watch's held reads (U7.1.1): for each held file (a READER), the queries recorded the last time
 * the pass resolved it whole, indexed by the file each query is about. The watch's own record, never
 * a store read.
 */
export class ReadIndex {
  /** Each reader's held queries, one per key of the reads it holds. */
  private readonly byReader = new Map<WorkspacePath, readonly HeldQuery[]>();
  /** Each key some reader holds. */
  private readonly byKey = new Map<string, HeldQuery>();
  /** Each path a held query with a `path` is about, to those queries by key. */
  private readonly byPath = new Map<string, Map<string, HeldQuery>>();
  /** Each fqn a held hasSymbol query asks about, to those queries by key. */
  private readonly byFqn = new Map<string, Map<string, HeldQuery>>();
  /** Each typeFqn a held typeMembers query asks about, to those queries by key. */
  private readonly byType = new Map<string, Map<string, HeldQuery>>();
  /** Each fqn a held declaredReturns query asks about, to those queries by key. */
  private readonly byReturn = new Map<string, Map<string, HeldQuery>>();
  /** Each typeFqn a held typeBases query asks about, to those queries by key (BMO-229 R1f). */
  private readonly byBases = new Map<string, Map<string, HeldQuery>>();
  /** Each name a held augmented query asks about, to those queries by key (BMO-237). */
  private readonly byAugmented = new Map<string, Map<string, HeldQuery>>();
  /** Each name a held pythonSubclassCandidates or pythonAliases query asks about, by key (BMO-244 part 2). */
  private readonly byReverse = new Map<string, Map<string, HeldQuery>>();

  /** Holds each entry of `entries` as `hold` does, in order. */
  constructor(entries: ReadonlyMap<WorkspacePath, FileReads> = new Map()) {
    // REAL
    for (const [reader, reads] of entries) {
      this.hold(reader, reads);
    }
  }

  /** The index `query` is filed under, and the path or fqn it is about. */
  private aboutOf(query: LookupQuery): readonly [Map<string, Map<string, HeldQuery>>, string] {
    if (query.method === 'declaredReturns') return [this.byReturn, query.fqn];
    if (query.method === 'typeMembers') return [this.byType, query.typeFqn];
    if (query.method === 'typeBases') return [this.byBases, query.typeFqn];
    if (query.method === 'augmented') return [this.byAugmented, query.name];
    if (query.method === 'pythonSubclassCandidates' || query.method === 'pythonAliases') {
      return [this.byReverse, query.name];
    }
    return query.method === 'hasSymbol' ? [this.byFqn, query.fqn] : [this.byPath, query.path];
  }

  /** Holds `reads` (the map given, not copied) for `reader`, replacing what it held for it. */
  hold(reader: WorkspacePath, reads: FileReads): void {
    // REAL
    this.forget(reader);
    const held: HeldQuery[] = [];
    for (const [key, query] of reads) {
      let entry = this.byKey.get(key);
      if (entry === undefined) {
        const [index, about] = this.aboutOf(query);
        let peers = index.get(about);
        if (peers === undefined) {
          peers = new Map();
          index.set(about, peers);
        }
        entry = { key, query, readers: new Set(), peers };
        peers.set(key, entry);
        this.byKey.set(key, entry);
      }
      entry.readers.add(reader);
      held.push(entry);
    }
    this.byReader.set(reader, held);
  }

  /**
   * Holds `reads` beside what it holds for `reader`: a file that failed alone may not have read all it
   * reads (loop 13 decision 562).
   */
  extend(reader: WorkspacePath, reads: FileReads): void {
    // REAL
    const held = this.byReader.get(reader) ?? [];
    this.hold(reader, new Map([...held.map(({ key, query }) => [key, query] as const), ...reads]));
  }

  /** Forgets `reader` and its reads; a reader it does not hold is a no-op. */
  forget(reader: WorkspacePath): void {
    // REAL
    const held = this.byReader.get(reader);
    if (held === undefined) return;
    this.byReader.delete(reader);
    for (const entry of held) {
      entry.readers.delete(reader);
      if (entry.readers.size > 0) continue;
      this.byKey.delete(entry.key);
      entry.peers.delete(entry.key);
      if (entry.peers.size === 0) {
        const [index, about] = this.aboutOf(entry.query);
        index.delete(about);
      }
    }
  }

  /** Every reader whose held reads have a query under `key`, in no particular order. */
  readers(key: string): ReadonlySet<WorkspacePath> {
    // REAL
    return new Set(this.byKey.get(key)?.readers);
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
   * - A typeMembers query (BMO-229 R1a) CHANGED when `askLookup(OLD, query)` differs from
   *   `askLookup(NEW, query)`, NEW being `createDefinitionLookup` over the sealed set of the files of
   *   `set` at the paths `before` names (a type's entries come from the files that declare it, and
   *   no other file changed; so a type no batch file declares, before or after, is unchanged).
   * - A declaredReturns query (BMO-229 R1c) CHANGED by the same test as a typeMembers query, over the
   *   fqns of the `returnTypes` entries of the files `before` names, held and new (a callee no batch
   *   file declares, before or after, is unchanged).
   * - A typeBases query (BMO-229 R1f) CHANGED by the same test, over the typeFqns of the
   *   `typeBases` entries of the files `before` names, held and new (a type whose `extends` no batch
   *   file writes, before or after, is unchanged).
   * - An augmented query (BMO-237) CHANGED by the same test, when some path of `before` held or has
   *   an `augmentation`, or ends `.js` or `.jsx` (a possible classic script); NEW is as for a
   *   typeMembers query (a name no batch file augments, before or after, and no batch classic
   *   script, is unchanged).
   * - Every pythonSubclassCandidates and pythonAliases query (BMO-244 part 2, controller decisions 437
   *   and 457: e1, coarse) CHANGED when some path of `before` has a HELD channel (its HeldFile's
   *   `pythonClasses`) and a NEW one (the `pythonClasses` of `set`'s file at that path; none when `set`
   *   has no such file) that differ once every class entry's `position` is left out of both (one
   *   absent and the other present differ; both absent do not); else none is. A reader of these never
   *   reads a `position` (C-RESOLVE), so a save that only moves class statements re-resolves nothing.
   * - The result: every reader of a CHANGED query, less every path `before` names (those the batch
   *   resolves whole anyway, or deleted). Empty when nothing changed: a body-only edit.
   * Pure: the index is read, never changed.
   */
  cascade(
    before: ReadonlyMap<WorkspacePath, HeldFile | undefined>,
    set: FilesNow,
    lookup: WorkspaceDefinitions,
  ): Set<WorkspacePath> {
    // REAL
    const reached = new Set<WorkspacePath>();
    if (before.size === 0) return reached;
    const batch: BatchChange = { before, set, now: lookup, old: lookupBefore(before), reached };
    this.reachPaths(batch);
    this.reachSymbols(batch);
    this.reachTypes(batch);
    this.reachReverse(batch);
    for (const path of before.keys()) reached.delete(path);
    return reached;
  }

  /**
   * The paths of `among` that read a file `before` names, whatever it answers now (loop 13 decision
   * 562): they hold a query with its path, or about an fqn that a symbol of it, old or new, has.
   */
  readersOf(
    before: ReadonlyMap<WorkspacePath, HeldFile | undefined>,
    set: FilesNow,
    among: readonly WorkspacePath[],
  ): WorkspacePath[] {
    // REAL
    if (among.length === 0) return [];
    const fqns = new Set<string>();
    for (const [path, held] of before) {
      for (const file of [held, set.files.get(path)]) {
        for (const { fqn } of file?.symbols ?? []) fqns.add(fqn);
      }
    }
    const isRead = ({ query }: HeldQuery): boolean => {
      if ('path' in query) return before.has(query.path);
      if ('fqn' in query) return fqns.has(query.fqn);
      return 'typeFqn' in query && fqns.has(query.typeFqn);
    };
    return among.filter((reader) => this.byReader.get(reader)?.some(isRead) === true);
  }

  /**
   * Every held reader that leads to one of `starts`: a query it holds is about that path, about a symbol of its
   * file (`symbolsOf`), or about another reader that leads there (C-WATCH INV-36). The files one Python module
   * can be are one path.
   */
  leadingTo(
    starts: Iterable<WorkspacePath>,
    symbolsOf: (path: WorkspacePath) => readonly { readonly fqn: string }[],
  ): Set<WorkspacePath> {
    // REAL
    const leading = new Set<WorkspacePath>();
    const next = new Set<WorkspacePath>([...starts].flatMap(sameModule));
    // A Set gives what is added to it while it is read.
    for (const path of next) {
      const about = [
        this.byPath.get(path),
        ...symbolsOf(path).map(({ fqn }) => this.byFqn.get(fqn)),
      ];
      for (const { readers } of about.flatMap((queries) => [...(queries?.values() ?? [])])) {
        for (const reader of readers) {
          if (leading.has(reader)) continue;
          leading.add(reader);
          for (const same of sameModule(reader)) next.add(same);
        }
      }
    }
    return leading;
  }

  /** The queries with a `path` the batch names. */
  private reachPaths(batch: BatchChange): void {
    for (const path of batch.before.keys()) {
      reachChanged(batch, this.byPath.get(path)?.values() ?? [], batch.now);
    }
  }

  /** The hasSymbol queries. */
  private reachSymbols(batch: BatchChange): void {
    const asked = new Set<string>();
    for (const path of batch.before.keys()) {
      for (const fqn of movedFqns(batch, path)) {
        if (asked.has(fqn)) continue;
        asked.add(fqn);
        const entries = this.byFqn.get(fqn);
        if (entries === undefined) continue;
        const now = batch.now.hasSymbol(fqn);
        // OLD lacks `fqn` only when a path of `before` gained it, so it was held before exactly
        // when a file of `set` outside `before` holds it.
        const was = batch.old.hasSymbol(fqn) || batch.now.isHeldOutside(fqn, batch.before);
        if (was !== now) {
          for (const entry of entries.values()) reach(batch, entry);
        }
      }
    }
  }

  /** The typeMembers, declaredReturns, typeBases and augmented queries: OLD against NEW. */
  private reachTypes(batch: BatchChange): void {
    const touched = [
      [this.byType, touchedFqns(batch, (file) => file.typeMembers?.map((m) => m.typeFqn))],
      [this.byReturn, touchedFqns(batch, (file) => file.returnTypes?.map((r) => r.fqn))],
      [this.byBases, touchedFqns(batch, (file) => file.typeBases?.map((b) => b.typeFqn))],
    ] as const;
    const augmentedHeld = this.byAugmented.size > 0 && mayAugment(batch);
    const typesHeld = touched.some(([index, fqns]) => [...fqns].some((fqn) => index.has(fqn)));
    if (!typesHeld && !augmentedHeld) return;
    // Built only when some held query needs it.
    const after = lookupAfter(batch);
    for (const [index, fqns] of touched) {
      for (const fqn of fqns) reachChanged(batch, index.get(fqn)?.values() ?? [], after);
    }
    if (!augmentedHeld) return;
    for (const peers of this.byAugmented.values()) reachChanged(batch, peers.values(), after);
  }

  /** The pythonSubclassCandidates and pythonAliases queries: all of them, or none. */
  private reachReverse(batch: BatchChange): void {
    if (this.byReverse.size === 0 || !channelChanged(batch)) return;
    for (const peers of this.byReverse.values()) {
      for (const entry of peers.values()) reach(batch, entry);
    }
  }
}
