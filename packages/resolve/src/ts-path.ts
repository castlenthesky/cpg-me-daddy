// The headless TypeScript resolver for relative import specifiers (U6c.1-ts part 2, controller
// decisions 205 and 206). Like python-path it reads only the DefinitionLookup: no file, no config.
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  ImportBindingRef,
  RefSite,
  Resolution,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import { unresolved } from './resolution';

const MAX_REEXPORT_HOPS = 5;

const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'] as const;

const KNOWN_EXTENSIONS = [
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.mjs',
  '.mts',
  '.cjs',
  '.cts',
  '.ts',
  '.js',
  '.tsx',
  '.jsx',
  '.json',
] as const;

const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

type FindResult =
  | { readonly kind: 'found'; readonly file: WorkspacePath }
  | { readonly kind: 'bare' }
  | { readonly kind: 'non-code' }
  | { readonly kind: 'not-found' };

type ExportAnswer = 'yes' | 'no' | 'unknown';

function isTypeScriptFile(filePath: WorkspacePath): boolean {
  return TS_EXTENSIONS.some((ext) => filePath.endsWith(ext));
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../')
  );
}

function subExtensions(ext: string): readonly string[] {
  switch (ext) {
    case '.mjs':
    case '.mts':
    case '.d.mts':
      return ['.mts', '.d.mts'];
    case '.cjs':
    case '.cts':
    case '.d.cts':
      return ['.cts', '.d.cts'];
    case '.json':
      return ['.d.json.ts'];
    case '.tsx':
    case '.jsx':
      return ['.tsx', '.ts', '.d.ts'];
    case '.ts':
    case '.d.ts':
    case '.js':
      return ['.ts', '.tsx', '.d.ts'];
    default:
      return [`.d${ext}.ts`];
  }
}

function joinRelative(fromFile: WorkspacePath, specifier: string): readonly string[] | undefined {
  const segments = fromFile.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return undefined;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments;
}

function candidatesFor(
  fromFile: WorkspacePath,
  specifier: string,
  lastPart: string,
  namesDir: boolean,
): readonly string[] {
  const segments = joinRelative(fromFile, specifier);
  if (segments === undefined) return [];
  const base = segments.join('/');
  const candidates: string[] = [];
  if (!namesDir) {
    const dot = lastPart.lastIndexOf('.');
    if (dot !== -1) {
      const ext = KNOWN_EXTENSIONS.find((known) => base.endsWith(known)) ?? lastPart.slice(dot);
      const stem = base.slice(0, base.length - ext.length);
      for (const sub of subExtensions(ext)) {
        candidates.push(`${stem}${sub}`);
      }
    }
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.d.ts`);
  }
  const indexPrefix = base === '' ? 'index' : `${base}/index`;
  candidates.push(`${indexPrefix}.ts`, `${indexPrefix}.tsx`, `${indexPrefix}.d.ts`);
  return candidates;
}

function findModule(
  fromFile: WorkspacePath,
  specifier: string,
  definitions: DefinitionLookup,
): FindResult {
  if (specifier.includes('\\')) return { kind: 'not-found' };
  if (!isRelativeSpecifier(specifier)) return { kind: 'bare' };
  const slash = specifier.lastIndexOf('/');
  const lastPart = slash === -1 ? specifier : specifier.slice(slash + 1);
  const namesDir = lastPart === '' || lastPart === '.' || lastPart === '..';
  for (const candidate of candidatesFor(fromFile, specifier, lastPart, namesDir)) {
    if (isWorkspacePath(candidate) && definitions.isIndexed(candidate)) {
      return { kind: 'found', file: candidate };
    }
  }
  if (!namesDir) {
    const dot = lastPart.lastIndexOf('.');
    if (dot !== -1 && !CODE_EXTENSIONS.has(lastPart.slice(dot))) {
      return { kind: 'non-code' };
    }
  }
  return { kind: 'not-found' };
}

function isPlainBinding(binding: ImportBindingRef): boolean {
  return binding.reexport !== true && binding.imported !== '*';
}

function isReexportBinding(binding: ImportBindingRef): boolean {
  return binding.reexport === true && binding.imported !== '*';
}

function isStarBinding(binding: ImportBindingRef): boolean {
  return binding.reexport === true && binding.imported === '*';
}

function exportsName(
  file: WorkspacePath,
  name: string,
  definitions: DefinitionLookup,
  asked: Set<WorkspacePath>,
): ExportAnswer {
  if (asked.has(file)) return 'no';
  asked.add(file);
  const table = definitions.moduleExports?.(file);
  if (table === undefined) return 'unknown';
  if (table.entries.some((entry) => entry.name === name)) return 'yes';
  const bindings = definitions.importBindings(file);
  if (bindings.some((binding) => isReexportBinding(binding) && binding.local === name)) {
    return 'yes';
  }
  let sawUnknown = false;
  for (const binding of bindings) {
    if (!isStarBinding(binding)) continue;
    const found = findModule(file, binding.module, definitions);
    if (found.kind !== 'found') {
      sawUnknown = true;
      continue;
    }
    const answer = exportsName(found.file, name, definitions, asked);
    if (answer === 'yes') return 'yes';
    if (answer === 'unknown') sawUnknown = true;
  }
  return !table.complete || sawUnknown ? 'unknown' : 'no';
}

/**
 * `TsPathResolver` (`ts-path`): syntactic, headless, extensions `.ts .tsx .mts .cts`, kinds
 * `['import']`. A module file is found only when `definitions.isIndexed` holds it (no I/O).
 *
 * `resolve(filePath, refs, ctx)`: before `open`, or after `close`, rejects `workspace-not-open`
 * (INV-6). An already-cancelled `ctx.token`: every site unresolved `cancelled` (INV-20). A `filePath`
 * not ending `.ts`, `.tsx`, `.mts` or `.cts` (`.d.ts` ends `.ts`), and a site whose kind is not
 * `import`: unresolved `no-resolver` (it never looked, INV-14). Otherwise one answer per ref, in ref
 * order; an `import` site with no `importBinding`: unresolved `no-definition`. Diagnostics:
 * `{ resolverId: 'ts-path', filePath, siteCount: refs.length, backend: 'ready', degraded: false,
 * elapsedMs: 0, timedOutSites: 0 }`.
 *
 * FIND(F, S), the module a specifier S names from file F:
 * - S holds a `\`: not found (controller decision 204.3: never decoded).
 * - S is not relative (not `.`, `..`, nor starting `./` or `../`: a package, `#`, `@` or `node:`
 *   specifier): BARE.
 * - Else the candidates, TypeScript 5.9's `moduleResolution: bundler` restricted to TypeScript and
 *   declaration files: P is F's directory joined with S, empty and `.` segments dropped and `..`
 *   popping one (popping above the workspace root: no candidate). Unless S names a directory (its
 *   last `/`-separated part is empty, `.` or `..`):
 *   - when P's last segment holds a `.`: its extension E is the first of `.d.ts .d.mts .d.cts .mjs
 *     .mts .cjs .cts .ts .js .tsx .jsx .json` that P ends with, else the text from its last `.`;
 *     stem + each of SUB(E), stem being P without E;
 *   - then P + `.ts`, P + `.tsx`, P + `.d.ts`.
 *   Then P + `/index.ts`, `/index.tsx`, `/index.d.ts` (`index.*` when P is the root). The first
 *   candidate that is a WorkspacePath and `isIndexed` holds is the module M.
 *   SUB: `.mjs .mts .d.mts` -> `.mts .d.mts`; `.cjs .cts .d.cts` -> `.cts .d.cts`; `.json` ->
 *   `.d.json.ts`; `.tsx .jsx` -> `.tsx .ts .d.ts`; `.ts .d.ts .js` -> `.ts .tsx .d.ts`; any other E
 *   -> `.d<E>.ts`.
 * - No candidate indexed: NON-CODE (controller decision 206.2) when S's last `/`-separated part is
 *   not empty, `.` or `..`, holds a `.`, and the text from its last `.` is none of `.ts .tsx .mts
 *   .cts .js .jsx .mjs .cjs` (`.json`, `.css`, `.svg`); else not found.
 *
 * Binding B read from file F with hop count h (0 for the site's own binding):
 * - FIND(F, B.module) BARE or NON-CODE: unresolved `no-resolver` when h is 0, else `no-definition`.
 *   Both lie outside ts-path's scope (controller decisions 205(b), 206.2): declining one is not
 *   looking (INV-14), so a later link's answer stands. Not found: unresolved `module-not-found`;
 * - found M: `B.imported` `*` (`export * from`): unresolved `wildcard`; no `imported` (`import * as
 *   ns`, `import x = require(..)`, `export * as ns from`): unresolved `module-binding`; else NAME N =
 *   `B.imported` IN M at h.
 *
 * FOLLOW binding B' read from M at h: unresolved `reexport-depth` when h is 5, else B' read from M
 * at h + 1 (for the original ref).
 *
 * NAME N IN M at h, with T = `definitions.moduleExports(M)` (undefined from a lookup without the
 * member, as `definerExported` is) and I = `definitions.importBindings(M)`;
 * a PLAIN binding is one with no `reexport` mark and `imported` not `*`, a RE-EXPORT one marked
 * `reexport` with `imported` not `*`, a STAR one marked `reexport` with `imported` `*`:
 * 1. T has entries named N: when their `local`s are all one present name L:
 *    - PLAIN elements of I with `local` L: exactly one and `symbolNamed(M, L)` undefined: FOLLOW it;
 *      more than one, or one beside a definer: unresolved `no-definition`;
 *    - none: `symbolNamed(M, L)` is an fqn, `definerExported(M, L)` is `true` and
 *      `symbolsNamed(M, L)` is that one fqn alone: `resolved`, target `{ fqn, filePath: M }`,
 *      confidence 0.6; else unresolved `no-definition`: a definer not exported, a name with two
 *      meanings (a value and a type, two fqns: decision 193's "two fqns: refused", controller
 *      decision 211), a declaration the graph does not emit (a namespace), or a lookup without
 *      `definerExported` or `symbolsNamed`. A function, class, interface, type alias, enum or
 *      module-level variable (MEMBER) is a definer (controller decision 211), at an `import type`
 *      site as at any other;
 *    two different locals, or an entry with none (`export default <expression>`): unresolved
 *    `no-definition`.
 * 2. Else the RE-EXPORT elements of I with `local` N: exactly one: FOLLOW it; more: `no-definition`.
 * 3. Else, N not `default` (`export *` never re-exports it), the STAR elements of I in order: when
 *    FIND(M, its module) finds no module, or EXPORTS(W, N) is unknown for the one it finds:
 *    unresolved `no-definition`. Exactly one STAR element whose W says yes: `reexport-depth` when h
 *    is 5, else NAME N IN W at h + 1; more than one (even naming one W twice): `no-definition`;
 *    none: rule 4.
 * 4. Else unresolved `name-not-exported` when T is defined and `complete`, else `no-definition`.
 *
 * EXPORTS(W, N), no file asked twice in one question (M itself counts as asked, so a cycle adds
 * nothing): T(W) undefined: unknown; an entry named N, or a RE-EXPORT binding with `local` N: yes;
 * else each STAR binding of W: FIND finds no module, or EXPORTS of the one it finds is unknown:
 * unknown, unless a later star says yes; yes: yes. No yes: unknown when T(W) is not `complete` or a
 * star was unknown, else no.
 *
 * `module` (controller decisions 148, 155, 205(d)): an `unresolved` answer whose own binding (h = 0)
 * found its module M carries `module: M`, whatever its reason, through every FOLLOW and star; a
 * `resolved` answer, an answer whose own binding found no module (BARE, NON-CODE, not found), and a
 * site with no `importBinding` carry none.
 */
export class TsPathResolver implements Resolver {
  readonly id = 'ts-path';
  readonly precision = 'syntactic';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    kinds: ['import'],
    host: 'headless',
    maxConcurrentFiles: Number.POSITIVE_INFINITY,
  };

  private definitions: DefinitionLookup | undefined;

  async open(workspace: ResolverWorkspace): Promise<void> {
    this.definitions = workspace.definitions;
  }

  async fileChanged(_filePath: WorkspacePath, _text: string | null): Promise<void> {}

  async resolve(
    filePath: WorkspacePath,
    refs: readonly RefSite[],
    ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    const definitions = this.definitions;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const diagnostics = {
      resolverId: this.id,
      filePath,
      siteCount: refs.length,
      backend: 'ready' as const,
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    if (ctx?.token?.isCancellationRequested) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'cancelled')),
        diagnostics,
      };
    }
    if (!isTypeScriptFile(filePath)) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'no-resolver')),
        diagnostics,
      };
    }
    const resolutions = refs.map((ref) => this.resolveSite(filePath, ref, definitions));
    return { resolutions, diagnostics };
  }

  status(): ResolverStatus {
    return {
      resolverId: this.id,
      state: this.definitions !== undefined ? 'ready' : 'stopped',
      restarts: 0,
    };
  }

  async close(): Promise<void> {
    this.definitions = undefined;
  }

  private resolveSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    if (ref.kind !== 'import') return unresolved(ref, this.id, 'no-resolver');
    const binding = ref.importBinding;
    if (binding === undefined) return unresolved(ref, this.id, 'no-definition');
    return this.resolveBinding(filePath, ref, binding, definitions, 0);
  }

  private resolveBinding(
    fromFile: WorkspacePath,
    ref: RefSite,
    binding: ImportBindingRef,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const found = findModule(fromFile, binding.module, definitions);
    if (found.kind === 'bare' || found.kind === 'non-code') {
      return unresolved(ref, this.id, hops === 0 ? 'no-resolver' : 'no-definition');
    }
    if (found.kind === 'not-found') {
      return unresolved(ref, this.id, 'module-not-found');
    }
    const moduleFile = found.file;
    let answer: Resolution;
    if (binding.imported === '*') {
      answer = unresolved(ref, this.id, 'wildcard');
    } else if (binding.imported === undefined) {
      answer = unresolved(ref, this.id, 'module-binding');
    } else {
      answer = this.resolveName(moduleFile, binding.imported, ref, definitions, hops);
    }
    return hops === 0 && answer.status === 'unresolved'
      ? { ...answer, module: moduleFile }
      : answer;
  }

  private follow(
    moduleFile: WorkspacePath,
    binding: ImportBindingRef,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, this.id, 'reexport-depth');
    return this.resolveBinding(moduleFile, ref, binding, definitions, hops + 1);
  }

  private resolveName(
    moduleFile: WorkspacePath,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const table = definitions.moduleExports?.(moduleFile);
    const bindings = definitions.importBindings(moduleFile);

    const entries = table?.entries.filter((entry) => entry.name === name) ?? [];
    const [firstEntry] = entries;
    if (firstEntry !== undefined) {
      const local = firstEntry.local;
      if (local === undefined || entries.some((entry) => entry.local !== local)) {
        return unresolved(ref, this.id, 'no-definition');
      }
      const plain = bindings.filter(
        (binding) => isPlainBinding(binding) && binding.local === local,
      );
      const fqn = definitions.symbolNamed(moduleFile, local);
      const [firstPlain, secondPlain] = plain;
      if (firstPlain !== undefined) {
        if (secondPlain === undefined && fqn === undefined) {
          return this.follow(moduleFile, firstPlain, ref, definitions, hops);
        }
        return unresolved(ref, this.id, 'no-definition');
      }
      if (
        fqn !== undefined &&
        definitions.definerExported?.(moduleFile, local) === true &&
        definitions.symbolsNamed?.(moduleFile, local).length === 1
      ) {
        return {
          refId: ref.id,
          status: 'resolved',
          target: { fqn, filePath: moduleFile },
          resolvedBy: this.id,
          confidence: 0.6,
        };
      }
      return unresolved(ref, this.id, 'no-definition');
    }

    const reexports = bindings.filter(
      (binding) => isReexportBinding(binding) && binding.local === name,
    );
    const [firstReexport, secondReexport] = reexports;
    if (firstReexport !== undefined) {
      if (secondReexport === undefined) {
        return this.follow(moduleFile, firstReexport, ref, definitions, hops);
      }
      return unresolved(ref, this.id, 'no-definition');
    }

    if (name !== 'default') {
      const providers: WorkspacePath[] = [];
      for (const binding of bindings) {
        if (!isStarBinding(binding)) continue;
        const found = findModule(moduleFile, binding.module, definitions);
        if (found.kind !== 'found') return unresolved(ref, this.id, 'no-definition');
        const answer = exportsName(found.file, name, definitions, new Set([moduleFile]));
        if (answer === 'unknown') return unresolved(ref, this.id, 'no-definition');
        if (answer === 'yes') providers.push(found.file);
      }
      const [firstProvider, secondProvider] = providers;
      if (firstProvider !== undefined) {
        if (secondProvider !== undefined) return unresolved(ref, this.id, 'no-definition');
        if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, this.id, 'reexport-depth');
        return this.resolveName(firstProvider, name, ref, definitions, hops + 1);
      }
    }

    return unresolved(
      ref,
      this.id,
      table !== undefined && table.complete ? 'name-not-exported' : 'no-definition',
    );
  }
}
