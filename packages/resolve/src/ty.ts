// C-RESOLVE's second Python checker link (loop 15 decisions 676 to 679): ty's language server over stdio. It
// fills what python-path leaves open. What ty's answers mean is this file's; the asking is lsp/link.ts's.
import { isRecord, type WorkspacePath } from '@cpg/model';
import type {
  RefSite,
  ResolveBatch,
  ResolveContext,
  Resolution,
  ResolutionReason,
  ResolverCapabilities,
  ResolverWorkspace,
} from './contract';
import { fileURLToPath } from 'node:url';
import {
  absPath,
  isLost,
  LspCheckerLink,
  missOf,
  parseLocations,
  type LinkServerOptions,
  type LspLinkOptions,
  type OutsideKind,
  type PlaceContext,
  type PlaceSources,
} from './lsp/link';
import type { PythonFiles } from './python-scripts';
import { unresolved } from './resolution';
import type { IndexedFiles } from './ts-checker';
import { basesToCut, withSupers, type BaseAnswer, type Cut, type SuperAsk } from './ty-bases';
import { isBehindSuper, placeBlanked, placeKnown, placeSuper, placeTy, typesOf } from './ty-place';
import { withoutModules, type TySearch } from './ty-search';
import {
  namesOf,
  parameterImports,
  perFileOf,
  safely,
  textsOf,
  type TextFacts,
  type Texts,
} from './ty-text';

/** The release every rule here was read off; another one runs, and the user is told (loop 15 decision 677). */
export const TY_VERSION = '1.5.0';

/** What ty reads of the disk itself, and cannot be given (loop 15 decision 770): the folders and its configuration. */
export interface TySurroundings {
  /** What is not as the walk found it, if anything; the first call starts the watch that `moved` reads. */
  readonly differs: () => Promise<string | undefined>;
  /** Whether anything that ty may have read has changed since the last call, though it be back by now. */
  readonly moved: () => Promise<boolean>;
}

export interface TyOptions extends LspLinkOptions {
  /**
   * The files the walk read, of which ty is given each Python one (`files` has those that were extracted alone).
   */
  readonly indexed?: () => IndexedFiles;
  /** Absent: nobody looks, and ty is asked whatever it read. */
  readonly surroundings?: TySurroundings;
  /** Where ty searches beside its own folders, absolute, and what it would misread there (`tySearch`). */
  readonly search: TySearch;
  /** The Python files of the pass: their classes are asked about first (the second look). Absent: none are. */
  readonly files?: PythonFiles;
}

/**
 * What a `file:` location outside the workspace is, by its path: `stdlib/` of a typeshed (ty unpacks its own in
 * its cache, `ty/vendored/typeshed/<commit>/`) `builtin`, its `stubs/`, a `site-packages/` or a `dist-packages/`
 * `library`, a `lib/python3/` or `lib/python3.N/` (an interpreter's standard library) `builtin`. Anything else is
 * not named, nor is ty's own `ty_extensions`: it is where ty sends a value it knows nothing of.
 */
export function tyOutside(uri: string): OutsideKind | undefined {
  if (!uri.startsWith('file:')) return undefined;
  let path: string;
  try {
    path = fileURLToPath(uri);
  } catch {
    return undefined;
  }
  const [, part, rest] =
    /\/ty\/vendored\/typeshed\/[0-9a-f]{40}\/(stdlib|stubs)\/(.*)$/.exec(path) ?? [];
  if (part !== undefined) {
    if (part === 'stubs') return 'library';
    return rest?.startsWith('ty_extensions') === true ? undefined : 'builtin';
  }
  if (path.includes('/typeshed/stdlib/')) return 'builtin';
  if (/\/typeshed\/stubs\/|\/(?:site|dist)-packages\//.test(path)) return 'library';
  return /\/lib\/python3(?:\.\d+)?\//.test(path) ? 'builtin' : undefined;
}

/** How often ty is started, at most, while what it reads itself moves. */
const MAX_STARTS = 5;
/** Said when something moved and was back, or nobody could look: nobody knows what ty read. */
const UNKNOWN_CHANGE = 'a module or a configuration file may have';
/** What ty reads as a module. */
const PYTHON_FILE = /\.pyi?$/;

/** Whether the site names a member of something: `x.m`, `f().m`. */
const isMember = ({ computedReceiver, kind, nameParts }: RefSite): boolean =>
  (kind === 'call' || kind === 'reference') && (computedReceiver === true || nameParts.length > 1);

/**
 * Whether the second look's answer names what the site does. Of the bases left out only `object` still
 * stands behind the class, and `object` declares nothing but dunder names: an answer outside the workspace
 * through any other name is the class's own, a known base's, or the value's. A computed receiver does not
 * say what it goes through: `type(self).__name__.lower()`.
 */
const isKnownMember = ({ status }: Resolution, { computedReceiver, nameParts }: RefSite): boolean =>
  status === 'external'
    ? computedReceiver !== true && !nameParts.some((name) => /^__\w+__$/.test(name))
    : status === 'resolved' || status === 'ambiguous';

/** Whether a base of these types is one ty knows nothing of: a union is no class to it either. */
const isUnknown = (types: readonly string[]): boolean =>
  types.length > 1 ||
  types.some((type) =>
    /^(?:Unknown|Any|<special-form 'typing\.Any'>|type\[(?:Unknown|Any)\]|.*& (?:Unknown|Any))$/s.test(
      type,
    ),
  );

/**
 * id `ty`, precision `checker`; extensions `['.py', '.pyi']`, kinds `['call', 'import', 'base',
 * 'reference', 'type']`, host `headless`, maxConcurrentFiles 1. Which definers an answer reaches is
 * ty-place.ts's; which imports ty would misread, and what it is shown in their place, ty-search.ts's.
 *
 * ty is told to publish no diagnostics, to infer unannotated returns, where to search beside its own
 * folders, and that the workspace is not trusted. The project's own ty configuration is read all the same:
 * its `[[overrides]]` can turn the inference off for some files, and `replace-imports-with-any` makes the
 * modules it lists unknown. Either leaves sites open, with nothing said.
 *
 * THE SECOND LOOK (loop 15 decisions 715 and 809). ty names no member of a class with a base it knows nothing of.
 * When the workspace has such a class, and every file has been asked, ty is shown the same files without those
 * bases (ty-bases.ts), and is asked again (`ResolveBatch.again`) about the sites of a member that it had no
 * location for. It is strict: a member counts only when it is certain which one it is (`placeKnown`), as the class
 * itself or a base before the unknown one declares it. The first look is not: it goes past a base ty does not know
 * to the declaring one after it. In the seven projects of the benchmark it links 188 calls so, which stay as they
 * were, and the second look refuses 16 of the same kind.
 *
 * CODE THAT ty MISJUDGES though the source settles it is shown to it another way (ty-text.ts), in one look or in
 * both. There is a second look too when it is shown a file otherwise than the first.
 *
 * WHAT A LOOK LEAVES is counted in that look and said once, at close (owner rule 346): what ty did not answer, and
 * what it was not asked since the pass was cut, ty was given up, or the disk changed. A site that the second look
 * is to answer is owed from the moment the first leaves it.
 *
 * Known limits. Each is a site left open, but 1, 2, 3, 8 and 9, which can give a WRONG link that says it is
 * certain:
 * 1. A property that returns something callable is its getter, never what the getter gives.
 * 2. A value of type `Base | Child` is a `Base` to ty: the answer is Base's method alone, also where Child
 *    declares its own.
 * 3. Two functions, or two objects with `__call__`, of one signature: ty folds them and names the first only,
 *    also where the source says the other: `[f, g][1]()` is a call of `f`.
 * 4. A module cpg does not index (an excluded file) hides nothing: ty may read it where python-path has none.
 * 5. An import hidden from ty leaves open what rests on it: a path a test runner or `sys.path` adds, and
 *    both branches of `try: import / except ImportError:` and of `if TYPE_CHECKING: / else:`.
 * 6. Under an unknown base: a property whose own value is known in part; what a base declares itself when
 *    what is above it comes again after the unknown one; and what Python finds through `__getattr__`,
 *    `__getitem__` in a loop, or a reflected operator (`REFLECTED`).
 * 7. `super().m()` in a class that is not at module level, or in a module that ends in `sys.exit()`: the
 *    copy that is asked there does not exist, or never runs.
 * 8. WRONG, with and without an unknown base: `self.z` that a class and one above it both assign is what
 *    the class's own methods assign, also when only the other's `__init__` has run.
 * 9. WRONG, not fixed yet (loop 15 decisions 734 and 737): a name that a class body reads before it binds it is
 *    the class's own later member (`made = dict()` above `def dict`), and `self.__class__()` ends at the
 *    class's `__init__`, not at the class.
 */
export class TyResolver extends LspCheckerLink {
  readonly id = 'ty';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.py', '.pyi'],
    kinds: ['call', 'import', 'base', 'reference', 'type'],
    host: 'headless',
    maxConcurrentFiles: 1,
  };
  protected override readonly stopsWhenSilent = true;
  private readonly said = new Set<string>();
  /** The misread files that could not be read yet, each with its absolute path: ty has them empty. */
  private readonly unread = new Map<WorkspacePath, string>();
  /** A rule that throws on a file costs that file alone, which ty is then shown as it is written. */
  private readonly perFile = perFileOf((filePath, error) => {
    this.warn(
      `${filePath} is shown to ty as it is written, since cpg could not read it (${String(error)}); links in it may be missing`,
    );
  });
  /** What ty is shown in place of what it misjudges; absent until it has said what the bases are. */
  private texts: Texts | undefined;
  /** The bases that the second look is shown each file without; absent when there is no second look. */
  private cuts: ReadonlyMap<WorkspacePath, readonly Cut[]> | undefined;
  /** Each file ty has: its text as cpg has it, and as ty was given it last. */
  private readonly given = new Map<
    WorkspacePath,
    { readonly written: string; readonly shown: string }
  >();
  /** Whether the link is open; its server may have been given up all the same. */
  private isOpen = false;
  /** Whether ty is shown the files of the second look. */
  private isSecond = false;
  /** Whether it is being asked about a file. */
  private isAsking = false;
  /** The sites of a member that ty has nothing for, of the file being resolved, by `refId`. */
  private readonly unnamed = new Set<string>();
  /** The sites that the second look has yet to answer, by file. */
  private readonly owed = new Map<WorkspacePath, ReadonlySet<string>>();
  /** Where each `super().m()` of a file ty was given is asked again, by the site's id. */
  private readonly supers = new Map<WorkspacePath, ReadonlyMap<string, SuperAsk>>();
  /** The sites that the second look owed an answer. */
  private missed = 0;
  /** What ty read and the walk did not: it is not asked (loop 15 decision 770). */
  private changed: string | undefined;
  /** The sites of the first look that it was not asked for that, and those a cancel kept from it. */
  private skipped = 0;
  private cancelled = 0;
  /** Whether ty left a base unsaid, so that the second look may lack a class. */
  private isPartial = false;

  constructor(private readonly ty: TyOptions) {
    super(ty);
  }

  /** In the second look, `refs` are the sites that the first gave in `again`. */
  override async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    if (!this.isOpen) throw new Error('workspace-not-open');
    if (this.changed === undefined) {
      const batch = await this.answers(filePath, refs, ctx);
      if (!(await this.hasReadOtherwise())) return this.settled(batch, refs);
      this.changed = UNKNOWN_CHANGE;
      await this.end();
    }
    return this.settled(this.notAsked(filePath, refs, ctx), refs);
  }

  /** What ty says of the sites, as the look it is in takes it. */
  private async answers(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const path = this.unread.get(filePath);
    if (path !== undefined && (await this.textOf(path)) !== undefined) {
      this.unread.delete(filePath);
      await this.fileChanged(filePath, null);
    }
    this.unnamed.clear();
    this.isAsking = true;
    const batch = await super.resolve(filePath, refs, ctx).finally(() => {
      this.isAsking = false;
    });
    if (!this.isSecond) return batch;
    const resolutions = batch.resolutions.map((answer, i) => {
      const ref = refs[i];
      return ref === undefined || answer.status === 'unresolved' || isKnownMember(answer, ref)
        ? answer
        : unresolved(ref, this.id, 'no-definition');
    });
    return { ...batch, resolutions };
  }

  /**
   * The one place where a site's answer is final, or is left for the second look: each site that has none is
   * counted here, in the look that leaves it, but for those the server did not answer in the first (`sayLost`).
   */
  private settled(batch: ResolveBatch, refs: readonly RefSite[]): ResolveBatch {
    const { filePath } = batch.diagnostics;
    const open = batch.resolutions.filter(
      (answer, i) =>
        answer.status === 'unresolved' &&
        refs[i] !== undefined &&
        this.before(refs[i]) === undefined,
    );
    const cancelled = open.filter(({ reason }) => reason === 'cancelled').length;
    let missed = 0;
    let again: readonly string[] = [];
    if (this.isSecond) {
      const owed = this.owed.get(filePath);
      this.owed.delete(filePath);
      missed = open.filter(
        (answer) =>
          owed?.has(answer.refId) === true &&
          (this.isPartial || answer.reason === 'cancelled' || isLost(answer)),
      ).length;
    } else {
      this.cancelled += cancelled;
      const unnamed = open.filter(
        (answer) => this.unnamed.has(answer.refId) && answer.reason === 'no-definition',
      );
      if (this.cuts !== undefined) again = unnamed.map(({ refId }) => refId);
      else if (this.isPartial) missed = unnamed.length;
      if (again.length > 0) this.owed.set(filePath, new Set(again));
    }
    this.missed += missed;
    const degraded = batch.diagnostics.degraded || missed + cancelled > 0;
    return {
      ...batch,
      diagnostics: { ...batch.diagnostics, degraded },
      ...(again.length > 0 ? { again } : {}),
    };
  }

  /** What the server leaves unanswered in the second look is `missed`. */
  protected override unanswered(sites: number): void {
    if (!this.isSecond) super.unanswered(sites);
  }

  /**
   * Starts ty, and again while what it reads of the disk itself moves, so that it is asked only when that is
   * what the walk found (loop 15 decision 770). It lists a folder the first time an import leads there and
   * never again, so it is made to resolve every import first, and what moves later is nothing to it.
   */
  override async open(workspace: ResolverWorkspace): Promise<void> {
    const { surroundings } = this.ty;
    this.isOpen = true;
    this.isSecond = false;
    this.owed.clear();
    if (surroundings === undefined) return this.start(workspace);
    for (let left = MAX_STARTS; left > 0; left -= 1) {
      this.changed = await this.changedSince(surroundings);
      if (this.changed !== undefined) return;
      await this.start(workspace);
      const imports = [...(this.ty.files ?? [])].flatMap(([filePath, { refSites }]) =>
        refSites.flatMap(({ kind, position }) =>
          kind === 'import'
            ? [{ filePath, position, method: 'textDocument/definition' as const }]
            : [],
        ),
      );
      await this.askAll(imports);
      // The second look may write a file's first import that leads to the root folder (ty-text.ts, `parameters`).
      if (this.cuts !== undefined) await this.definitionIn('from typing import TypeVar\n', 5);
      if (!(await surroundings.moved())) return;
      await this.end();
    }
    this.changed = UNKNOWN_CHANGE;
  }

  /** What is not as the walk found it; when nobody can look, that is said, and ty is not asked. */
  private async changedSince({ differs }: TySurroundings): Promise<string | undefined> {
    try {
      return await differs();
    } catch (error) {
      this.warn(
        `what ty reads itself could not be looked at: ${error instanceof Error ? error.message : String(error)}`,
      );
      return UNKNOWN_CHANGE;
    }
  }

  /**
   * Whether a server that started again may have listed the folders after something moved: nobody knows when it
   * did, so once one has, each of its answers is looked at.
   */
  private async hasReadOtherwise(): Promise<boolean> {
    if (this.ty.surroundings === undefined) return false;
    return this.status().restarts > 0 && this.ty.surroundings.moved();
  }

  /**
   * Begins the second look: ty is given its text of every file that it has otherwise, before the first question
   * (loop 15 decision 772). That is the whole document, without the copies for `super()` of the first look. A
   * server that starts again is given the same texts.
   */
  async nextRound(): Promise<void> {
    if (!this.isOpen) throw new Error('workspace-not-open');
    this.isSecond = true;
    this.supers.clear();
    for (const [filePath, { shown, written }] of this.given)
      if (this.isOpen && this.textFor(filePath, written) !== shown)
        await this.fileChanged(filePath, written);
    if (!this.isOpen) throw new Error('workspace-not-open');
  }

  /** Ends the server, and forgets what it said. */
  private async end(): Promise<void> {
    await super.close();
    this.texts = undefined;
    this.cuts = undefined;
    this.given.clear();
    this.supers.clear();
    this.isPartial = false;
    this.unread.clear();
  }

  private notAsked(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): ResolveBatch {
    const isCancelled = ctx?.token?.isCancellationRequested === true;
    const open = refs.filter((ref) => this.before(ref) === undefined).length;
    if (!isCancelled && !this.isSecond) this.skipped += open;
    const reason = isCancelled ? 'cancelled' : 'backend-unavailable';
    return {
      resolutions: refs.map((ref) => unresolved(ref, this.id, reason)),
      diagnostics: {
        resolverId: this.id,
        filePath,
        siteCount: refs.length,
        backend: 'stopped',
        degraded: open > 0,
        elapsedMs: 0,
        timedOutSites: 0,
      },
    };
  }

  /**
   * Opens every file before the first question (`giveAll`), first of all those ty would misread an import of,
   * so no other file's answer rests on it either (loop 15 decision 686). Then asks
   * ty about the bases of the classes, and gives it each file that it misjudges written another way. There is a
   * second look when ty knows nothing of a base, or when that look is shown a file otherwise.
   */
  private async start(workspace: ResolverWorkspace): Promise<void> {
    await super.open(workspace);
    for (const filePath of this.ty.search.misread.keys()) {
      const path = absPath(workspace.rootPath, filePath);
      const text = await this.textOf(path);
      await this.fileChanged(filePath, text ?? '');
      if (text !== undefined) continue;
      // Never the disk's text, whose import ty would misread (loop 15 decision 700).
      this.unread.set(filePath, path);
      this.warn(`${filePath} could not be read; what other files use of it stays unresolved by ty`);
    }
    const { files } = this.ty;
    if (files === undefined) return;
    const written = await this.readAll(workspace.rootPath, [...files.keys()]);
    // Not extracted, and still where an import may lead.
    const others = await this.readAll(
      workspace.rootPath,
      (this.ty.indexed?.().paths ?? []).filter(
        (path) => PYTHON_FILE.test(path) && !files.has(path),
      ),
    );
    await this.giveAll(written);
    await this.giveAll(others);
    const facts = await this.factsOf(files, written);
    const texts = safely(textsOf(files, facts), this.perFile);
    this.texts = texts;
    const cuts = basesToCut(files, facts.answerOf);
    // Every file first: a rule may read another one and throw on it, and ty is to have that one as written.
    const shown = [...written].map(([filePath, text]) => {
      const first = texts.first(filePath, text);
      return { filePath, text, first, isOther: texts.second(filePath, text) !== first };
    });
    for (const { filePath, first, text } of shown)
      if (first !== text) await this.fileChanged(filePath, text);
    if (cuts.size > 0 || shown.some(({ isOther }) => isOther)) this.cuts = cuts;
  }

  /** The text of each file that can be read. */
  private async readAll(
    rootPath: string,
    paths: readonly WorkspacePath[],
  ): Promise<ReadonlyMap<WorkspacePath, string>> {
    const texts = await Promise.all(
      paths.map(async (path) => [path, await this.textOf(absPath(rootPath, path))] as const),
    );
    return new Map(texts.flatMap(([path, text]) => (text === undefined ? [] : [[path, text]])));
  }

  /**
   * Gives the server every file that `open` has not, before its first question: at each file it is given, ty
   * drops the questions it is at and works out again what it knew (loop 15 decision 772).
   */
  private async giveAll(written: ReadonlyMap<WorkspacePath, string>): Promise<void> {
    for (const [filePath, text] of written)
      if (!this.ty.search.misread.has(filePath)) await this.fileChanged(filePath, text);
  }

  /** What ty says of each base of the workspace and of each import that gives a class a parameter. */
  private async factsOf(
    files: PythonFiles,
    written: ReadonlyMap<WorkspacePath, string>,
  ): Promise<TextFacts> {
    const answers = new Map<string, BaseAnswer>();
    const unknown = new Set<string>();
    const facts: TextFacts = Object.assign(namesOf(written, this.perFile), {
      answerOf: (filePath: WorkspacePath, id: string) => answers.get(`${filePath}\0${id}`),
      isUnknown: (filePath: WorkspacePath, id: string) => unknown.has(`${filePath}\0${id}`),
    });
    const bases = [...files].flatMap(([filePath, { refSites }]) =>
      refSites.flatMap(({ builtin, id, kind, nameParts, position }) => {
        if (kind !== 'base') return [];
        if (builtin !== 'certain') return [{ filePath, id, nameParts, position }];
        answers.set(`${filePath}\0${id}`, { isUnknown: false, places: [undefined] });
        return [];
      }),
    );
    const imports = [...files].flatMap(([filePath, file]) =>
      this.perFile(filePath, () => parameterImports(file, written.get(filePath) ?? ''), []).map(
        (site) => ({ ...site, filePath }),
      ),
    );
    if (bases.length + imports.length === 0) return facts;
    const said = await this.askAll([
      ...bases.map((base) => ({ ...base, method: 'textDocument/hover' as const })),
      ...bases.map((base) => ({ ...base, method: 'textDocument/definition' as const })),
      ...imports.map((site) => ({ ...site, method: 'textDocument/hover' as const })),
    ]);
    for (const [i, { filePath, id }] of imports.entries()) {
      const hover = said[i + 2 * bases.length];
      if (hover === undefined) this.isPartial = true;
      else if (isUnknown(typesOf(hover))) unknown.add(`${filePath}\0${id}`);
    }
    const unplaced: { readonly key: string; readonly at: (typeof bases)[number] }[] = [];
    for (const [i, base] of bases.entries()) {
      const { filePath, id } = base;
      const hover = said[i];
      const definition = said[i + bases.length];
      if (hover === undefined || definition === undefined) {
        this.isPartial = true;
        continue;
      }
      const places = (parseLocations(definition) ?? []).map(async ({ uri, position }) => {
        const place = await this.pathOf(uri);
        return place === undefined ? undefined : { filePath: place, position };
      });
      const key = `${filePath}\0${id}`;
      const found = await Promise.all(places);
      const isOpen = isUnknown(typesOf(hover));
      answers.set(key, {
        isUnknown: isOpen,
        places: isOpen ? found.filter((place) => !this.isLibrary(place)) : found,
      });
      if (isOpen && found.length === 0) unplaced.push({ key, at: base });
    }
    await this.placeByFirstName(unplaced, answers);
    return facts;
  }

  /**
   * Whether an unknown base that ty places at `place` is the library's: outside the workspace, or an import
   * of a module that is not installed. A relative import names a file of the workspace that is not indexed,
   * and one that is hidden from ty is a module cpg knows: what those give may lead to any class.
   */
  private isLibrary(place: BaseAnswer['places'][number]): boolean {
    if (place === undefined) return true;
    const misread = this.ty.search.misread.get(place.filePath)?.modules;
    return (this.ty.files?.get(place.filePath)?.refSites ?? []).some(
      ({ importBinding, position }) =>
        importBinding !== undefined &&
        position.row === place.position.row &&
        importBinding.relativeDepth === 0 &&
        !importBinding.module
          .split('.')
          .some((_, i, names) => misread?.has(names.slice(0, i + 1).join('.')) === true),
    );
  }

  /** ty places no `V` of `lib.V` when it does not find `lib`: then it is asked where `lib` comes from. */
  private async placeByFirstName(
    bases: readonly {
      readonly key: string;
      readonly at: Pick<RefSite, 'filePath' | 'position' | 'nameParts'>;
    }[],
    answers: Map<string, BaseAnswer>,
  ): Promise<void> {
    const said = await this.askAll(
      bases.map(({ at: { filePath, nameParts, position } }) => {
        const before = nameParts.slice(0, -1).join('.').length;
        const column = Math.max(0, position.column - before - (before > 0 ? 1 : 0));
        return {
          filePath,
          position: { row: position.row, column },
          method: 'textDocument/definition' as const,
        };
      }),
    );
    for (const [i, { key, at }] of bases.entries()) {
      if (said[i] === undefined) this.isPartial = true;
      const [first] = parseLocations(said[i]) ?? [];
      const filePath = first && (await this.pathOf(first.uri));
      const place = filePath && { filePath, position: first.position };
      // Nowhere at all: the name itself is unknown, and may be any class.
      const isKnown = first !== undefined && this.isLibrary(place);
      answers.set(key, {
        isUnknown: true,
        places: isKnown ? [] : [place ?? { filePath: at.filePath, position: at.position }],
      });
    }
  }

  /** What ty is given at any time; where each `super().m()` of the file is asked again goes with it. */
  protected override shown(filePath: WorkspacePath, written: string): string {
    const shown = this.textFor(filePath, written);
    this.given.set(filePath, { written, shown });
    return shown;
  }

  /** What the look is to be shown of `written`, always without the modules that ty would misread. */
  private textFor(filePath: WorkspacePath, written: string): string {
    const misread = this.ty.search.misread.get(filePath);
    const without = (text: string): string =>
      misread === undefined ? text : withoutModules(text, misread.modules);
    if (this.isSecond)
      return without(this.texts?.second(filePath, written, this.cuts?.get(filePath)) ?? written);
    const first = without(this.texts?.first(filePath, written) ?? written);
    const file = this.ty.files?.get(filePath);
    if (file === undefined) return first;
    const copies = this.perFile(filePath, () => withSupers(first, file), {
      asks: new Map<string, SuperAsk>(),
      text: without(written),
    });
    this.supers.set(filePath, copies.asks);
    return copies.text;
  }

  /** Says once what the pass did not get from ty, and why, before its server ends. */
  override async close(): Promise<void> {
    this.isOpen = false;
    const changed = `${this.changed ?? UNKNOWN_CHANGE} changed while the workspace was indexed`;
    if (this.skipped > 0)
      this.warn(`ty was not asked ${String(this.skipped)} site(s): ${changed}; index again`);
    if (this.cancelled > 0)
      this.warn(
        `ty was not asked ${String(this.cancelled)} site(s): the run was cancelled; they keep python-path's answers`,
      );
    this.sayLost('ty', 'python-path');
    // What the second look was never asked is missing from it too.
    for (const sites of this.owed.values()) this.missed += sites.size;
    if (this.missed > 0) {
      const why = this.changed === undefined ? this.because() : ` (${changed})`;
      this.warn(
        `ty's second look, at classes with a base it does not know, is short of ${String(this.missed)} site(s)${why}; links to what such a class declares or inherits may be missing`,
      );
    }
    this.owed.clear();
    this.skipped = 0;
    this.cancelled = 0;
    this.missed = 0;
    // ty unpacks its standard library into its cache, and says nothing when it cannot. A question that is open
    // ends with the server at once, without this one first.
    const known = this.isAsking ? undefined : await this.definitionIn('len\n');
    if (Array.isArray(known) && known.length === 0)
      this.warn(
        'ty finds no definition in the standard library, as when it cannot write its cache; calls into it stay unresolved',
      );
    await this.end();
  }

  protected reads(filePath: WorkspacePath): boolean {
    return /\.pyi?$/.test(filePath);
  }

  protected override outside(uri: string): OutsideKind | undefined {
    return tyOutside(uri);
  }

  protected override before(ref: RefSite): ResolutionReason | undefined {
    if (ref.kind === 'receiver' || ref.kind === 'receiver-type') return 'no-resolver';
    return ref.importBinding !== undefined && ref.importBinding.imported === undefined
      ? 'module-binding'
      : undefined;
  }

  private textOf(path: string): Promise<string | undefined> {
    return this.ty.readText(path).catch(() => undefined);
  }

  private warn(message: string): void {
    if (this.said.has(message)) return;
    this.said.add(message);
    this.ty.onWarning(message);
  }

  protected override serverOptions(): LinkServerOptions {
    return {
      initializationOptions: {
        diagnosticMode: 'off',
        untrustedWorkspace: true,
        configuration: {
          analysis: { 'return-type-inference': 'always' },
          environment: { 'extra-paths': this.ty.search.extraPaths },
        },
      },
      refuses: (result) => {
        const info = isRecord(result) ? result['serverInfo'] : undefined;
        const { name, version } = isRecord(info) ? info : {};
        if (name !== 'ty') {
          const said =
            typeof name === 'string' ? `names itself ${name}` : 'does not say what it is';
          const refusal = `the server at ${this.ty.command[0]} ${said}, not ty`;
          this.warn(`${refusal}; Python resolves with python-path`);
          return refusal;
        }
        if (version !== TY_VERSION)
          this.warn(`ty ${String(version)} is running; cpg is tested with ty ${TY_VERSION}`);
        return undefined;
      },
      onShowMessage: (type, message) => {
        if (type <= 2) this.warn(`ty: ${message}`);
      },
    };
  }

  protected override async place(
    ref: RefSite,
    result: unknown,
    ctx: PlaceContext,
    sources: PlaceSources,
  ): Promise<Resolution> {
    const ask = this.supers.get(ref.filePath)?.get(ref.id);
    if (await isBehindSuper(ref, result, ctx, sources))
      return ask === undefined ? missOf(ref, ctx) : placeSuper(ref, ask, ctx, sources, true);
    if (isMember(ref) && parseLocations(result)?.length === 0) {
      const answer = ask === undefined ? undefined : await placeSuper(ref, ask, ctx, sources);
      if (answer !== undefined && (answer.status !== 'unresolved' || isLost(answer))) return answer;
      this.unnamed.add(ref.id);
      // Left for the second look, also while the server is warming.
      if (!this.isSecond && this.cuts !== undefined)
        return unresolved(ref, this.id, 'no-definition');
    }
    const misread = this.ty.search.misread.get(ref.filePath);
    const answer = await (misread === undefined
      ? placeTy(ref, result, ctx, sources)
      : placeBlanked(ref, result, ctx, sources, misread));
    return this.isSecond ? placeKnown(ref, answer, ctx, sources) : answer;
  }
}
