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
import { pythonOutside } from './basedpyright';
import {
  absPath,
  LspCheckerLink,
  type LinkServerOptions,
  type LspLinkOptions,
  type OutsideKind,
  type PlaceContext,
  type PlaceSources,
} from './lsp/link';
import type { PythonFiles } from './python-scripts';
import { placeBlanked, placeTy } from './ty-place';
import { withoutModules, type TySearch } from './ty-search';

/** The release every rule here was read off; another one runs, and the user is told (loop 15 decision 677). */
export const TY_VERSION = '1.5.0';

export interface TyOptions extends LspLinkOptions {
  /** Where ty searches beside its own folders, absolute, and what it would misread there (`tySearch`). */
  readonly search: TySearch;
  /** SEAT. The Python files of the pass, whose classes are asked about first (the second look): not yet. */
  readonly files?: PythonFiles;
  /** Each thing the user must hear of, once: a refused server or setting, another version. */
  readonly onWarning: (message: string) => void;
}

/**
 * What a `file:` location outside the workspace is: `stdlib/` of the typeshed ty unpacks in its cache
 * (`ty/vendored/typeshed/<commit>/`) `builtin`, its `stubs/` `library`, else as `pythonOutside`. ty's own
 * `ty_extensions` is not named: it is where ty sends a value it knows nothing of.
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
  if (part === undefined) return pythonOutside(uri);
  if (part === 'stubs') return 'library';
  return rest?.startsWith('ty_extensions') === true ? undefined : 'builtin';
}

/** The reasons of a site ty was asked and gave no answer to. */
const LOST: ReadonlySet<ResolutionReason> = new Set([
  'backend-unavailable',
  'not-warm',
  'provider-error',
  'timeout',
]);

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
 * Known limits, each a site left open and never a wrong link, but for the first two:
 * 1. A property that returns something callable is its getter, never what the getter gives.
 * 2. A value of type `Base | Child` whose child does not redeclare the method is answered with Base's.
 * 3. Two functions, or two objects with `__call__`, of one signature: ty folds them and names the first only.
 * 4. A module cpg does not index (an excluded file) hides nothing: ty may read it where python-path has none.
 * 5. An import hidden from ty leaves open what rests on it: a path a test runner or `sys.path` adds, and
 *    both branches of `try: import / except ImportError:` and of `if TYPE_CHECKING: / else:`.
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
  /** The sites ty gave no answer to: it died, hung or was late. */
  private lost = 0;

  constructor(private readonly ty: TyOptions) {
    super(ty);
  }

  /**
   * `resolve`, degraded whenever ty left a site without an answer: a server that is starting again at the
   * end of a batch is not `degraded`, and the batch's sites are lost all the same.
   */
  override async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const path = this.unread.get(filePath);
    if (path !== undefined && (await this.textOf(path)) !== undefined) {
      this.unread.delete(filePath);
      await this.fileChanged(filePath, null);
    }
    const batch = await super.resolve(filePath, refs, ctx);
    const lost = batch.resolutions.filter(({ reason }) => reason !== undefined && LOST.has(reason));
    this.lost += lost.length;
    return lost.length === 0
      ? batch
      : { ...batch, diagnostics: { ...batch.diagnostics, degraded: true } };
  }

  /**
   * Opens every file ty would misread an import of before the first question, so no other file's answer
   * rests on it either (loop 15 decision 686).
   */
  override async open(workspace: ResolverWorkspace): Promise<void> {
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
  }

  /** Every text ty is given, at any time, is without the modules it would misread. */
  protected override shown(filePath: WorkspacePath, text: string): string {
    const misread = this.ty.search.misread.get(filePath);
    return misread === undefined ? text : withoutModules(text, misread.modules);
  }

  /** Says once what the pass did not get from ty, and why, before its server ends. */
  override async close(): Promise<void> {
    if (this.lost > 0) {
      const why = this.isSilent ? 'it stopped answering' : this.status().lastError?.message;
      this.warn(
        `ty did not answer ${String(this.lost)} site(s)${why === undefined ? '' : ` (${why})`}; they keep python-path's answers`,
      );
    }
    // ty unpacks its standard library into its cache, and says nothing when it cannot.
    const known = await this.definitionIn('len\n');
    if (Array.isArray(known) && known.length === 0)
      this.warn(
        'ty finds no definition in the standard library, as when it cannot write its cache; calls into it stay unresolved',
      );
    await super.close();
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

  protected override place(
    ref: RefSite,
    result: unknown,
    ctx: PlaceContext,
    sources: PlaceSources,
  ): Promise<Resolution> {
    const misread = this.ty.search.misread.get(ref.filePath);
    return misread === undefined
      ? placeTy(ref, result, ctx, sources)
      : placeBlanked(ref, result, ctx, sources, misread);
  }
}
