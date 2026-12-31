// REAL (loop 13 decision 606): the definitions of a workspace whose files come and go. What it answers is
// createDefinitionLookup's over the files it holds, whatever came and went before them; lookup.ts's doc
// comment is the specification of every answer.
import type { ExtractedFile, FileAugmentation, SymbolElement } from '@cpg/extract';
import { compareCodeUnits, type SourceRange, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  LookupDeclaredReturn,
  LookupPythonClassEntry,
  LookupTypeBases,
  LookupTypeMember,
} from './contract';
import { fileDefinitions, pointKey, type FileDefinitions } from './file-definitions';

/**
 * The channels the index reads of a file as it enters. Its nodes and edges are read when an answer needs
 * them, but for a JavaScript file that exports nothing: whether it is a classic script (it imports nothing
 * either) is read as it enters, since `augmented` asks that of every file.
 */
export type DefinitionSource = Pick<ExtractedFile, 'path' | 'symbols'> & {
  readonly [
    Channel in
      | 'exports'
      | 'typeMembers'
      | 'returnTypes'
      | 'typeBases'
      | 'augmentation'
      | 'pythonClasses'
  ]?: ExtractedFile[Channel] | undefined;
};

/** A DefinitionLookup over whole files, with what the resolve pass itself asks of them. */
export interface WorkspaceDefinitions extends DefinitionLookup {
  /** The SymbolElement of `fqn` in the first file, in path order, whose `symbols` hold it. */
  definerOf(fqn: string): SymbolElement | undefined;
  /** Whether a file that `paths` does not name holds `fqn` in its `symbols`. */
  isHeldOutside(fqn: string, paths: { has(path: WorkspacePath): boolean }): boolean;
}

interface OfFile {
  readonly filePath: WorkspacePath;
}

/** Lists by key, each in (file path, channel) order whatever order the files came in. */
class FileLists<T extends OfFile> {
  private readonly byKey = new Map<string, T[]>();

  get(key: string): readonly T[] {
    return this.byKey.get(key) ?? [];
  }

  has(key: string): boolean {
    return this.byKey.has(key);
  }

  /** Adds `item` after every item of its own file and of the files before it. */
  add(key: string, item: T): void {
    const list = this.byKey.get(key);
    if (list === undefined) {
      this.byKey.set(key, [item]);
      return;
    }
    let at = list.length;
    for (; at > 0; at -= 1) {
      const before = list[at - 1];
      if (before === undefined || compareCodeUnits(before.filePath, item.filePath) <= 0) break;
    }
    list.splice(at, 0, item);
  }

  /** Removes what the file `path` has under each of `keys`. */
  removeFile(path: WorkspacePath, keys: Iterable<string>): void {
    for (const key of new Set(keys)) {
      const kept = this.get(key).filter((item) => item.filePath !== path);
      if (kept.length === 0) this.byKey.delete(key);
      else this.byKey.set(key, kept);
    }
  }
}

interface SymbolHolder extends OfFile {
  readonly symbol: SymbolElement;
}

/** One class statement; `at` is its place in its file's channel. */
interface HeldClass extends OfFile {
  readonly at: number;
  readonly entry: LookupPythonClassEntry;
}

interface IndexedFile {
  readonly source: DefinitionSource;
  /** The file's extraction, or what stands for it (`lookupFile` of a held file). */
  readonly extraction: () => ExtractedFile;
}

type PythonClass = LookupPythonClassEntry['pythonClass'];
type TypeMember = NonNullable<DefinitionSource['typeMembers']>[number];
type DeclaredReturn = NonNullable<DefinitionSource['returnTypes']>[number];

/** The names a class statement's bases and metaclass end in. */
function lastNamesOf({ bases, metaclass }: PythonClass): string[] {
  return [...bases, metaclass].flatMap((base) => base?.parts?.at(-1) ?? []);
}

const typeKey = (typeFqn: string, name: string): string => `${typeFqn}\0${name}`;

/** One `typeMembers` entry as DefinitionLookup.typeMembers gives it: without its `typeFqn`. */
function lookupMember(filePath: WorkspacePath, member: TypeMember): LookupTypeMember {
  return {
    name: member.name,
    kind: member.kind,
    static: member.static,
    ...(member.fqn !== undefined ? { fqn: member.fqn } : {}),
    filePath,
    ...(member.type !== undefined ? { type: member.type } : {}),
    ...(member.typeBuiltin !== undefined ? { typeBuiltin: member.typeBuiltin } : {}),
    ...(member.elementType !== undefined ? { elementType: member.elementType } : {}),
    ...(member.elementBuiltin !== undefined ? { elementBuiltin: member.elementBuiltin } : {}),
    ...(member.nullable === true ? { nullable: true as const } : {}),
    ...(member.overwritten === true ? { overwritten: true as const } : {}),
    ...(member.thisGuard === true ? { thisGuard: true as const } : {}),
    ...(member.certain === true ? { certain: true as const } : {}),
    ...(member.settled === true ? { settled: true as const } : {}),
    ...(member.path !== undefined ? { path: member.path } : {}),
    ...(member.named === true ? { named: true as const } : {}),
    ...(member.by !== undefined ? { by: member.by } : {}),
    ...(member.module !== undefined ? { module: member.module } : {}),
    ...(member.open === true ? { open: true as const } : {}),
  };
}

/** One `returnTypes` entry as DefinitionLookup.declaredReturns gives it: without its `fqn`. */
function lookupReturn(filePath: WorkspacePath, entry: DeclaredReturn): LookupDeclaredReturn {
  return {
    filePath,
    ...(entry.returnType !== undefined ? { returnType: entry.returnType } : {}),
    ...(entry.returnBuiltin !== undefined ? { returnBuiltin: entry.returnBuiltin } : {}),
    ...(entry.returnTypeArgs !== undefined ? { returnTypeArgs: entry.returnTypeArgs } : {}),
  };
}

/** Several channels as one. */
const joined = (channels: readonly FileAugmentation[]) => ({
  names: new Set(channels.flatMap(({ names }) => names)),
  carries: channels.some(({ carries }) => carries),
  merges: channels.some(({ merges }) => merges),
});

const inFileOrder = (a: HeldClass, b: HeldClass): number =>
  compareCodeUnits(a.filePath, b.filePath) || a.at - b.at;

/** Whether the place lies in the range. */
const holdsPlace = (
  { startRow, startColumn, endRow, endColumn }: SourceRange,
  { row, column }: { readonly row: number; readonly column: number },
): boolean =>
  (row > startRow || (row === startRow && column >= startColumn)) &&
  (row < endRow || (row === endRow && column < endColumn));

export class DefinitionIndex {
  readonly lookup: WorkspaceDefinitions;
  private readonly files = new Map<WorkspacePath, IndexedFile>();
  /** What was asked of a file's nodes and edges, until `forgetRead`. */
  private readonly read = new Map<WorkspacePath, FileDefinitions>();
  private readonly symbols = new FileLists<SymbolHolder>();
  private readonly members = new FileLists<LookupTypeMember>();
  private readonly returns = new FileLists<LookupDeclaredReturn>();
  private readonly bases = new FileLists<LookupTypeBases>();
  private readonly classes = new FileLists<HeldClass>();
  private readonly aliases = new FileLists<OfFile & { readonly local: string }>();
  private readonly augmented = new FileLists<OfFile>();
  /** Every damaged class statement: a candidate for any name. */
  private damaged: HeldClass[] = [];
  /** The files whose augmentation carries, those whose merges, and the JavaScript classic scripts. */
  private readonly carrying = new Set<WorkspacePath>();
  private readonly merging = new Set<WorkspacePath>();
  private readonly scripts = new Set<WorkspacePath>();
  private ambient = joined([]);

  constructor() {
    this.lookup = this.createLookup();
  }

  /** The ambient declaration files' channels (decision 428), in place of those before; no files of the index. */
  setAmbient(ambient?: ReadonlyMap<WorkspacePath, FileAugmentation>): void {
    this.ambient = joined([...(ambient?.values() ?? [])]);
  }

  /**
   * Holds `source`, in place of what it held for its path; when this throws, nothing. `source` must not
   * change while it is held: its keys say what `remove` takes out.
   */
  put(source: DefinitionSource, extraction: () => ExtractedFile): void {
    const { path } = source;
    this.remove(path);
    this.files.set(path, { source, extraction });
    try {
      for (const symbol of source.symbols) this.symbols.add(symbol.fqn, { filePath: path, symbol });
      this.addTypes(source);
      this.addPythonClasses(source);
      this.addAugmentation(source);
    } catch (error) {
      this.remove(path);
      throw error;
    }
  }

  /** Forgets the file at `path`; a path it does not hold is a no-op. */
  remove(path: WorkspacePath): void {
    const held = this.files.get(path);
    if (held === undefined) return;
    const { source } = held;
    this.files.delete(path);
    this.read.delete(path);
    this.symbols.removeFile(
      path,
      source.symbols.map((s) => s.fqn),
    );
    this.members.removeFile(
      path,
      (source.typeMembers ?? []).map((m) => typeKey(m.typeFqn, m.name)),
    );
    this.returns.removeFile(
      path,
      (source.returnTypes ?? []).map((r) => r.fqn),
    );
    this.bases.removeFile(
      path,
      (source.typeBases ?? []).map((b) => b.typeFqn),
    );
    const classes = source.pythonClasses?.classes ?? [];
    this.classes.removeFile(path, classes.flatMap(lastNamesOf));
    if (classes.some((c) => c.damaged === true)) {
      this.damaged = this.damaged.filter((c) => c.filePath !== path);
    }
    this.aliases.removeFile(
      path,
      (source.pythonClasses?.renames ?? []).map((r) => r.imported),
    );
    this.augmented.removeFile(path, source.augmentation?.names ?? []);
    for (const flagged of [this.carrying, this.merging, this.scripts]) flagged.delete(path);
  }

  /** Forgets what it read of the files' nodes and edges, but which are classic scripts: it reads them again when asked. */
  forgetRead(): void {
    this.read.clear();
  }

  private addTypes({ path, typeMembers, returnTypes, typeBases }: DefinitionSource): void {
    for (const member of typeMembers ?? []) {
      this.members.add(typeKey(member.typeFqn, member.name), lookupMember(path, member));
    }
    for (const entry of returnTypes ?? []) this.returns.add(entry.fqn, lookupReturn(path, entry));
    for (const { typeFqn, bases, complete } of typeBases ?? []) {
      this.bases.add(typeFqn, { filePath: path, bases, complete });
    }
  }

  private addPythonClasses({ path, pythonClasses }: DefinitionSource): void {
    for (const [at, pythonClass] of (pythonClasses?.classes ?? []).entries()) {
      const held = { filePath: path, at, entry: { filePath: path, pythonClass } };
      for (const name of new Set(lastNamesOf(pythonClass))) this.classes.add(name, held);
      if (pythonClass.damaged === true) this.damaged.push(held);
    }
    for (const { imported, local } of pythonClasses?.renames ?? []) {
      this.aliases.add(imported, { filePath: path, local });
    }
  }

  private addAugmentation({ path, augmentation, exports }: DefinitionSource): void {
    for (const name of augmentation?.names ?? []) this.augmented.add(name, { filePath: path });
    if (augmentation?.carries === true) this.carrying.add(path);
    if (augmentation?.merges === true) this.merging.add(path);
    // A JavaScript classic script, as tsc reads it: its top-level declarations are globals.
    if (
      (path.endsWith('.js') || path.endsWith('.jsx')) &&
      (exports === undefined || (exports.complete && exports.entries.length === 0)) &&
      this.readOf(path)?.importBindings.length === 0
    ) {
      this.scripts.add(path);
    }
  }

  private readOf(path: WorkspacePath): FileDefinitions | undefined {
    const known = this.read.get(path);
    if (known !== undefined) return known;
    const file = this.files.get(path);
    if (file === undefined) return undefined;
    const read = fileDefinitions(file.extraction());
    this.read.set(path, read);
    return read;
  }

  private subclassCandidates(name: string): readonly LookupPythonClassEntry[] {
    const named = this.classes.get(name);
    const all =
      this.damaged.length === 0
        ? named
        : [...new Set([...named, ...this.damaged])].toSorted(inFileOrder);
    return all.map(({ entry }) => entry);
  }

  private createLookup(): WorkspaceDefinitions {
    const { files, symbols, members, returns, bases } = this;
    const sourceOf = (path: WorkspacePath): DefinitionSource | undefined => files.get(path)?.source;
    const readOf = (path: WorkspacePath): FileDefinitions | undefined => this.readOf(path);
    return {
      symbolAt: (path, row, column) => readOf(path)?.points.get(pointKey(row, column)) ?? undefined,
      symbolNamed: (path, name) => readOf(path)?.named.get(name)?.fqn,
      hasSymbol: (fqn) => symbols.has(fqn),
      isIndexed: (path) => files.has(path),
      importBindings: (path) => readOf(path)?.importBindings ?? [],
      dunderAll: (path) => readOf(path)?.dunderAll,
      exactDunderAll: (path) => readOf(path)?.exactDunderAll,
      moduleExports: (path) => sourceOf(path)?.exports,
      pythonClasses: (path) => sourceOf(path)?.pythonClasses,
      definerExported: (path, name) => readOf(path)?.named.get(name)?.exported,
      holdsFunction: (path, fqn) => readOf(path)?.functionFields.has(fqn) === true,
      symbolsNamed: (path, name) => readOf(path)?.namedSymbols.get(name) ?? [],
      fallbackNamed: (path, name) => readOf(path)?.fallbackNamed.get(name),
      importFallbacks: (path, reader) =>
        [...(readOf(path)?.importFallbacks ?? [])]
          .filter(
            ([, statements]) =>
              reader === undefined || !statements.some((range) => holdsPlace(range, reader)),
          )
          .map(([fqn]) => fqn),
      typeMembers: (typeFqn, name) => members.get(typeKey(typeFqn, name)),
      declaredReturns: (fqn) => returns.get(fqn),
      typeBases: (typeFqn) => bases.get(typeFqn),
      augmented: (name) => {
        const hasScript = this.scripts.size > 0;
        return {
          named: this.augmented.has(name) || this.ambient.names.has(name),
          carried: hasScript || this.carrying.size > 0 || this.ambient.carries,
          merged: hasScript || this.merging.size > 0 || this.ambient.merges,
        };
      },
      pythonSubclassCandidates: (name) => this.subclassCandidates(name),
      pythonAliases: (name) => [...new Set(this.aliases.get(name).map(({ local }) => local))],
      definerOf: (fqn) => symbols.get(fqn)[0]?.symbol,
      isHeldOutside: (fqn, paths) => symbols.get(fqn).some((h) => !paths.has(h.filePath)),
    };
  }
}
