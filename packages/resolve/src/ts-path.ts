// The headless TypeScript resolver for relative import specifiers (U6c.1-ts part 2, controller
// decisions 205 and 206). Like python-path it reads only the DefinitionLookup: no file, no config.
import type { WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  RefSite,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';

/**
 * SEAT (controller decision 205): `resolve` throws until implemented; the rest is REAL.
 *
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
 *    - none: `symbolNamed(M, L)` is an fqn and `definerExported(M, L)` is `true`: `resolved`,
 *      target `{ fqn, filePath: M }`, confidence 0.6; else unresolved `no-definition` (a MEMBER, an
 *      interface, type alias or enum the graph does not emit);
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
    _filePath: WorkspacePath,
    _refs: readonly RefSite[],
    _ctx?: ResolveContext,
  ): Promise<ResolveBatch> {
    throw new Error('SEAT: TsPathResolver.resolve (controller decision 205)');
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
}
