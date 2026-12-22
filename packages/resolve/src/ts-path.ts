// The headless TypeScript resolver (U6c.1-ts part 2, controller decisions 205 and 206; non-relative
// specifiers U6c.1-ts-config part 2, sprint 87, decision 214; call and base sites U6c.2-ts, sprint
// 88b, decisions 233 and 234). Like python-path it reads only the DefinitionLookup and the
// configuration its options carry as data: no file.
// The module-level helpers are in ts-path/: find-module.ts (FIND) over packages.ts and specifier.ts,
// bindings.ts, members.ts, globals.ts and walk.ts. None of them imports this file.
import { makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeArgument,
  LookupTypeMember,
  ModuleExport,
  ModuleQuestion,
  RefSite,
  Resolution,
  ResolutionTarget,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverCapabilities,
  ResolverStatus,
  ResolverWorkspace,
} from './contract';
import {
  ES_ELEMENT_RETURNS,
  ES_PROTOTYPE_MEMBERS,
  ES_PROTOTYPE_RETURNS,
  ES_STATIC_RETURNS,
} from './es-prototypes';
import { ambiguous, unresolved } from './resolution';
import {
  classesBelow,
  type ClassRef,
  type ConstructorAsks,
  givenTo,
  type Subclass,
} from './ts-constructors';
import {
  exportsName,
  importBindsName,
  isDefaultWhole,
  isPlainBinding,
  isReexportBinding,
  isStarBinding,
  MAX_REEXPORT_HOPS,
  WHOLE_MODULE,
} from './ts-path/bindings';
import { Copies, type CopyAsks, type Holder, type Source } from './ts-path/copies';
import { findModule } from './ts-path/find-module';
import {
  ES_GLOBAL_CONSTRUCTORS,
  ES_GLOBAL_FUNCTIONS,
  ES_STATIC_MEMBERS,
  HOST_GLOBAL_ROOTS,
  INTL_CONSTRUCTORS,
} from './ts-path/globals';
import {
  declaredOf,
  type HeldBy,
  heldByClass,
  heldByPrototype,
  isCertain,
  isObject,
  isOpen,
  sameFqns,
  untold,
  withTwins,
} from './ts-path/members';
import { isPackageEntry, truthy } from './ts-path/packages';
import { isJavaScriptFile, isLookedAtFile } from './ts-path/specifier';
import {
  type BatchContext,
  type BuiltinOrigin,
  type FieldValues,
  kept,
  MAX_CALL_RESULT_HOPS,
  REPEATED,
  sameArgs,
  type SiteAnswer,
  type Walk,
} from './ts-path/walk';
import type { TsPathOptions, TsProjectConfig } from './ts-project';

/**
 * `TsPathResolver` (`ts-path`): syntactic, headless, extensions `.ts .tsx .mts .cts .js .jsx .mjs
 * .cjs`, kinds `['call', 'import', 'base']`. A module file is found only when `definitions.isIndexed`
 * holds it (no I/O).
 *
 * `resolve(filePath, refs, ctx)`: before `open`, or after `close`, rejects `workspace-not-open`
 * (INV-6). An already-cancelled `ctx.token`: every site unresolved `cancelled` (INV-20). A `filePath`
 * ending none of those extensions (`.d.ts` ends `.ts`; a `.py`, a `.ts.bak` or a file with no
 * extension does not), and a `receiver` or `receiver-type` site: unresolved `no-resolver` (it never
 * looked, INV-14; a receiver's type is a checker's question, U9, never guessed syntactically:
 * controller decision 233 (a)). Otherwise one
 * answer per ref, in ref order; an `import` site with no `importBinding`: unresolved
 * `no-definition`; a `call` or `base` site: REFERENCE (below). Diagnostics:
 * `{ resolverId: 'ts-path', filePath, siteCount: refs.length, backend: 'ready', degraded: false,
 * elapsedMs: 0, timedOutSites: 0 }`.
 *
 * `new TsPathResolver(options)`: `options.tsProject` is the workspace's TypeScript configuration
 * (TsProjectConfig, controller decision 214), read as data; without it every non-relative specifier
 * is BARE.
 *
 * FIND(F, S), the module a specifier S names from file F:
 * - S holds a `\`: not found (controller decision 204.3: never decoded).
 * - S is relative (`.`, `..`, or starting `./` or `../`): RELATIVE(F's directory, S), whatever
 *   language F is in (sprint 12I, controller decision 518, amending 407): an import without an
 *   extension either fails to load or loads the one file there is.
 * - Else BARE when there is no `tsProject` or S starts `/`. When F is JavaScript (sprint 9J): G is
 *   the nearest directory, F's own then each ancestor to `''`, holding a `tsconfigs` entry or a
 *   `jsconfigs` entry, `tsconfigs` checked before `jsconfigs` in one directory. G unknown with
 *   `governsNoFile` counts as absent. G unknown otherwise, or G known with `paths` or `baseUrl`: BARE,
 *   every non-relative specifier (whether that config covers F turns on `allowJs`, `include`, `files`
 *   and `exclude`, which the engine does not read). Else rules 2 and 3 are skipped and rules 4-8
 *   apply, except S starting `#` is BARE and every PACKAGE those rules would enter (a self name whose
 *   `exports` is truthy, a `workspacePackages` entry, an isolated `workspace` link) is BARE (Node
 *   picks `exports` and `imports` conditions by the site's mode). A TypeScript file never reads
 *   `jsconfigs`, and an unknown `tsconfigs` entry is BARE whatever its mark. Its order is TypeScript's
 *   bundler order (paths,
 *   baseUrl, imports, self name, node_modules; controller decision 214 (b)-(d)), G being the
 *   `tsconfigs` entry of F's directory, else of its nearest ancestor, and C the `packageJsons` entry
 *   found the same way (each absent when there is none):
 *   1. G unknown: BARE.
 *   2. G's `paths`: the entry whose pattern is S; else, of the patterns holding a `*` whose text
 *      before it starts S and whose text after it ends S, the two not overlapping, the one with the
 *      longest text before it, the first on a tie. Its substitutions in order (each `*` replaced by
 *      the text S has at the pattern's `*`; an exact pattern's as written): the first
 *      AT(`paths.base`, it) that is not "not found"; none: not found.
 *   3. G's `baseUrl` B: AT(B, S) when it finds a module.
 *   4. S starts `#`: C unknown: BARE; C absent, or its `imports` not a JSON object: not found; else
 *      ENTRY(C's directory, its `imports`, S, imports).
 *   5. S starts `node:`: EXTERNAL builtin.
 *   6. C or `workspacePackages` unknown: BARE. NAME is S up to its first `/` (its second when S
 *      starts `@`; all of S when it has no such `/`); SUB is `.` when S is NAME, else `./` and the
 *      rest of S. C's `name` NAME and its `exports` truthy (a self name): PACKAGE(C's directory,
 *      SUB). Else (sprint W1, BMO-190, controller decision 349a; pnpm.io/workspaces):
 *      - with `isolated` (pnpm, bun's isolated linker: a package is linked only into the
 *        node_modules of the projects that declare it, and Node.js looks in every directory's
 *        node_modules from F's up): walk the directories F's directory, its parent, ..., `''` that
 *        `isolated` holds, nearest first. One whose `packageJsons` entry is absent or unknown
 *        answers BARE; the first whose `links` hold NAME decides by that link: `workspace`,
 *        PACKAGE(its `dir`, SUB); `missing`, not found; `unread`, BARE; `remote`, rule 7. When the
 *        walk ends with none: not found when NAME is a `workspacePackages` key or the root
 *        package.json's `name` (the manager links it nowhere F can see); else rule 7.
 *      - without (npm, yarn, bun's hoisted linker: every workspace package is visible from every
 *        file): `workspacePackages`' entry D for NAME: PACKAGE(D, SUB). Else, when the `links` of
 *        the root's package.json or of a `workspacePackages` directory's hold NAME as `missing`
 *        (the manager refuses to install the workspace): not found. Else rule 7.
 *   7. NAME is a Node.js built-in module (`fs`, `path`, `stream`, ...: NODE_BUILTINS) and OUTSIDE
 *      holds (a package of that name would come first): EXTERNAL builtin.
 *   8. C's `name` is NAME: not found (a self name with no `exports` is no package). NAME is an npm
 *      package name (`[a-z0-9-][a-z0-9._-]*`, optionally after `@<same>/`) and OUTSIDE holds:
 *      EXTERNAL. Else BARE. OUTSIDE: no `packageJsons` directory has a `node_modules` segment (none
 *      of it is indexed), and no `packageJsons` entry's `localDependencies` holds NAME (a local
 *      directory it installs).
 * - PACKAGE(D, SUB), P being D's `packageJsons` entry (absent or unknown: BARE):
 *   - P's `exports` truthy (TypeScript passes over `null`, `false`, `0` and `''`): a string, an array
 *     or an object with no key starting `.` stands for `{ ".": it }`; an object whose keys all start
 *     `.` is the map itself; any other value: BARE. ENTRY(D, that map, SUB, exports).
 *   - else SUB `.`: AT(D, T) when it finds a module, T being the first of P's `typings`, `types` and
 *     `main` that it has; else REDIRECT over AT's candidates of T from D (the list AT tries, in order),
 *     then JOIN(D, T) when T ends `.js`, `.mjs` or `.cjs`; else AT(D, `.`). SUB `./R`: AT(D, R).
 * - ENTRY(D, MAP, K, KIND) (TypeScript handbook, Modules reference, "package.json "exports"" and
 *   ""imports""; Node.js's pattern rules): MAP's value for key K, when K holds no `*` and does not end
 *   `/`, is TARGET(it, ''). Else, of the keys holding one `*` whose text before it starts K and whose
 *   text after it ends K, the two not overlapping, and of the keys ending `/` that start K, the first
 *   by Node.js's order (the longer text up to and including the `*`, a `/` key counting whole; then
 *   a key with a `*` before one without; then the longer key): a `/` key (a folder mapping): BARE;
 *   else TARGET(its value, the text K has at its `*`). No key: not found.
 *   TARGET(V, STAR):
 *   - a string starting `./`: not found when a segment after its first, or a segment of STAR, is
 *     `.`, `..` or `node_modules` (no target leaves D); else FILE(JOIN(D, V with every `*` replaced
 *     by STAR));
 *   - another string: BARE for `imports` when it starts neither `../` nor `/` (a package), else not
 *     found;
 *   - an array: the first element's TARGET that is not "not found"; none: not found;
 *   - an object: its keys in order that are `types`, `import`, `default` or, for a TypeScript
 *     importer F, one of the `customConditions` of F's governing tsconfig (the nearest entry of F's
 *     directory, when it is known and has them; sprint 11G, decision 470 (c)), the first such
 *     value's TARGET that is not "not found". Every ENTRY and TARGET call FIND makes for F carries
 *     that set (the `#` imports map, a self name's PACKAGE, the isolated walk's and the hoisted
 *     workspace PACKAGE); none: not found;
 *   - anything else (`null`): not found.
 *   FILE(P): P ending `.ts`, `.tsx`, `.mts` or `.cts`: P when indexed, else not found. Else when P's
 *   last segment holds a `.`: the first indexed stem + SUB(E) (E and stem as AT reads them); none:
 *   NON-CODE when E is not a code extension (below), else not found. Else not found. TARGET reads
 *   FILE(P); when that finds no module, REDIRECT over FILE's candidates of P in FILE's order (P
 *   itself when it ends a TypeScript extension), then P itself when it ends `.js`, `.mjs` or `.cjs`
 *   (TypeScript's JavaScript pass); with no source, FILE(P)'s own answer (not found, or NON-CODE).
 * - REDIRECT(CANDIDATES): the first candidate whose SOURCE is defined; that source file is the module.
 * - SOURCE(P), the output redirect (sprint 11G, decision 470 (a): TypeScript's output name read
 *   backwards; a monorepo's packages point `types`, `main` and `exports` at build output the walk
 *   does not index). G is the `tsconfigs` entry of P's directory, else of its nearest ancestor, at
 *   directory GD; absent or unknown: undefined. P's kind is set by the first extension it ends with:
 *   `.d.ts` (declaration; sources `.ts`, `.tsx`), `.d.mts` (declaration; `.mts`), `.d.cts`
 *   (declaration; `.cts`), `.js` (JavaScript; `.ts`, `.tsx`, or `.ts` alone when G has `jsx`
 *   `preserve`), `.mjs` (`.mts`), `.cjs` (`.cts`); any other P: undefined. BARE is P less that
 *   extension. The output directory O is `declarationDir` else `outDir` for a declaration, `outDir`
 *   for JavaScript. O absent: the stem is BARE (the output sits beside its source). Else C, the
 *   common source directory, is G's `rootDir`, else GD when G is `composite`, else undefined (the
 *   engine does not read the program's files: no answer); C undefined, or BARE not under O (O is
 *   `''`, or BARE starts O + `/`): undefined; else the stem is C + `/` + BARE's rest after O (the
 *   rest alone when C is `''`). SOURCE(P) is the one stem + source extension that is a WorkspacePath,
 *   is indexed, and whose own governing tsconfig is the one at GD; none, or more than one: undefined.
 * - AT(D, R), the module relative path R names from directory D, TypeScript 5.9's `moduleResolution:
 *   bundler` restricted to TypeScript and declaration files: P is D joined with R, empty and `.`
 *   segments dropped and `..` popping one (popping above the workspace root: no candidate). Unless R
 *   names a directory (its last `/`-separated part is empty, `.` or `..`):
 *   - when P's last segment holds a `.`: its extension E is the first of `.d.ts .d.mts .d.cts .mjs
 *     .mts .cjs .cts .ts .js .tsx .jsx .json` that P ends with, else the text from its last `.`;
 *     stem + each of SUB(E), stem being P without E;
 *   - then P + `.ts`, P + `.tsx`, P + `.d.ts`.
 *   Then P + `/index.ts`, `/index.tsx`, `/index.d.ts` (`index.*` when P is the root). The first
 *   candidate that is a WorkspacePath and `isIndexed` holds is the module M.
 *   SUB: `.mjs .mts .d.mts` -> `.mts .d.mts`; `.cjs .cts .d.cts` -> `.cts .d.cts`; `.json` ->
 *   `.d.json.ts`; `.tsx .jsx` -> `.tsx .ts .d.ts`; `.ts .d.ts .js` -> `.ts .tsx .d.ts`; any other E
 *   -> `.d<E>.ts`.
 *   No candidate indexed: NON-CODE (controller decision 206.2) when R's last `/`-separated part is
 *   not empty, `.` or `..`, holds a `.`, and the text from its last `.` is not a code extension
 *   (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`; so `.json`, `.css`, `.svg`); else not found.
 * - RELATIVE(D, R): the first indexed file of, P, E and stem as in AT (Node.js's CommonJS algorithm,
 *   https://nodejs.org/api/modules.html#all-together, after TypeScript's own candidates):
 *   - unless R names a directory: AT's candidates of R as a file; then stem + each of JS(E); then
 *     P + `.js`, P + `.jsx`. JS(E): `.js .ts .d.ts` -> `.js .jsx`; `.jsx .tsx` -> `.jsx .js`; `.mjs
 *     .mts .d.mts` -> `.mjs`; `.cjs .cts .d.cts` -> `.cjs`. Node adds neither `.mjs` nor `.cjs`;
 *   - what RELATIVE(P, T) finds for each T of the `typings`, `types` and `main` that P's
 *     `packageJsons` entry has, in that order, less a trailing `/`, this step left out
 *     (LOAD_AS_DIRECTORY; `exports` is read for a package name alone);
 *   - P + `/index.ts`, `/index.tsx`, `/index.d.ts`, `/index.js`, `/index.jsx`.
 *   None indexed: NON-CODE or not found, as in AT.
 *
 * Binding B read from file F with hop count h (0 for the site's own binding):
 * - FIND(F, B.module) EXTERNAL, at any h (a name a package exports is the package's): `external`,
 *   no target, confidence 0.6, reason `builtin` when builtin and none otherwise (controller decision
 *   214 (d): outside the graph, so no edge and no module).
 * - BARE or NON-CODE: unresolved `no-resolver` when h is 0, else `no-definition`.
 *   Both lie outside ts-path's scope (controller decisions 205(b), 206.2): declining one is not
 *   looking (INV-14), so a later link's answer stands. Not found: unresolved `module-not-found`;
 * - found M: `B.imported` `*` (`export * from`): unresolved `wildcard`; no `imported` (`import * as
 *   ns`, `import x = require(..)`, `export * as ns from`): unresolved `module-binding` at an
 *   `import` site, else WHOLE M; else NAME N = `B.imported` IN M at h.
 *
 * FOLLOW binding B' read from M at h: unresolved `reexport-depth` when h is 5, else B' read from M
 * at h + 1 (for the original ref).
 *
 * NAME N IN M at h, with T = `definitions.moduleExports(M)` (undefined from a lookup without the
 * member, as `definerExported` is) and I = `definitions.importBindings(M)`;
 * a PLAIN binding is one with no `reexport` mark and `imported` not `*`, a RE-EXPORT one marked
 * `reexport` with `imported` not `*`, a STAR one marked `reexport` with `imported` `*`. T with
 * `commonJs`: COMMONJS N IN M (below). Else:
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
 * COMMONJS N IN M (sprint 12I, controller decision 518), M's entries being C-EXTRACT's ModuleExport:
 * - an entry's answer: its `fqn`: `resolved`, target `{ fqn, filePath: M }`, confidence 0.6; else its
 *   `module`: FOLLOW the binding of that module with its `imported` (none: the whole of it); else its
 *   `local` L: FOLLOW the one PLAIN element of I with `local` L when `symbolNamed(M, L)` is
 *   undefined, or L's one definer, as in rule 1 (exported or not); else unresolved `no-definition`;
 * - ONE OF several answers: the target they share; `ambiguous` (INV-31) over every target when they
 *   differ; unresolved `no-definition` when one of them has none. Of a single answer: itself;
 * - N `default`: ONE OF the entries `export=` and `default`; another N that entries name: ONE OF them;
 * - else ONE OF, for each entry `export=`, N on what it holds: with a `module` (or an L that is an
 *   import's), NAME N IN that module when it is the whole of it, else `no-definition`; with L or
 *   `fqn`, the static member N of that SYMBOL (`typeMembers`; a class's inherited ones too).
 * WHOLE M: ONE OF the entries `export=` of a `commonJs` T; none: unresolved `module-binding`.
 *
 * EXPORTS(W, N), no file asked twice in one question (M itself counts as asked, so a cycle adds
 * nothing): T(W) undefined: unknown; an entry named N, or a RE-EXPORT binding with `local` N: yes;
 * else each STAR binding of W: FIND finds no module, or EXPORTS of the one it finds is unknown:
 * unknown, unless a later star says yes; yes: yes. No yes: unknown when T(W) is not `complete` or a
 * star was unknown, else no.
 *
 * `module` (controller decisions 148, 155, 205(d)): an `unresolved` answer whose own binding (h = 0)
 * found its module M carries `module: M`, whatever its reason, through every FOLLOW and star; a
 * `resolved` answer, an answer whose own binding found no module (BARE, NON-CODE, EXTERNAL, not
 * found), and a site with no `importBinding` carry none.
 *
 * REFERENCE, a `call` or `base` site R of file F (controller decisions 233 and 234, python-path's
 * precision rules: a dotted name is never resolved by its last segment); the first rule that applies.
 * Rule 5c is checked before rule 1, then rule 5b (BMO-229 R1b, decision 409: before rule 1, so a
 * `this.#P.N` computedReceiver site reaches it), then rule 5d (BMO-229 R1c, decision 411):
 * 1. R `computedReceiver` (`f().m()`, `a[0].m()`): unresolved `receiver-unknown`.
 * 2. No `nameParts`: unresolved `no-definition`.
 * 3. `nameParts` is `super` alone (`super(..)`): unresolved `receiver-unknown`. The constructor it
 *    runs needs the enclosing class's base and, when that class declares none, an inherited one: a
 *    guess (controller decision 233 (b)).
 * 4. R `boundLocally` (for TypeScript, a local binding may shadow its FIRST name part: controller
 *    decision 234): a `call` site with one name part carrying `localFunction` L (C-EXTRACT's: the
 *    SYMBOL fqn of the nested function the nearest enclosing binding of the name declares; BMO-245,
 *    controller decisions 464 and 465) is `resolved`, target `{ fqn: L, filePath: F }`, confidence
 *    0.9 (rule 6's own-file definer), when `hasSymbol(L)`. Otherwise unresolved `no-definition` with one name part,
 *    `receiver-unknown` with more. No module-level binding ever answers it.
 * 5. More than two name parts: a `call` site whose first name part is an EXTERNAL ROOT in F (below;
 *    BMO-229 R1g, controller decision 418): `external`, no target, confidence 0.6, reason
 *    `external-root` (`process.env.X.split`, `z.coerce.number`). Else unresolved `receiver-unknown`.
 *    X is an EXTERNAL ROOT in F when `symbolNamed(F, X)` is undefined and either the PLAIN elements
 *    of `importBindings(F)` with `local` X are exactly one binding B, of any form, and FIND(F,
 *    B.module) is EXTERNAL (an external package's declarations cannot name workspace types, unless
 *    the workspace augments them: AUGMENTATION below), or no element without a `reexport` mark has
 *    `local` X and X is in HOST_GLOBAL_ROOTS.
 * 5a. A `call` site whose name parts are `this` and one more (`this.m()`, `this.#m()`) and that
 *    carries `thisMethod` (the extractor's: the enclosing class's own method or class field;
 *    controller decision 334, citing 233: `this` is lexical, so this is not receiver typing). When it
 *    carries `receiverType` C too (BMO-174: an open instance method of a class C with an `extends`)
 *    and an instance property of C's bases HIDES N (below): what that property answers. Else `resolved`, target
 *    `{ fqn: thisMethod, filePath: F }`, confidence 0.9 for a final `#` or
 *    `private` method, 0.8 when the site carries `thisMethodOpen` (decision 420: an overridable
 *    method or a field, a declaration rather than a body certain to run), when
 *    `hasSymbol(thisMethod)`; else unresolved `receiver-unknown`. An inherited one carries
 *    `receiverType` alone (rule 5b). Without either (a `this` a function rebinds, a `this`
 *    parameter), and on any other site, rule 7 answers (`this` is receiver-unknown there). Sound for
 *    code that type-checks; RefSite.thisMethod lists the known limits.
 *    The INSTANCE PROPERTY N of a class (BMO-174, decisions 498 and 503) HIDES every method N of its
 *    chain, since an own property is read before any prototype (ECMA-262 10.1.8.1). It is the class
 *    field N of the nearest class that declares one, among the class and those its `extends` chain
 *    reaches (`typeBases`, each base read with find-D in its entry's file, with no hop limit), answered
 *    as rule 5b answers a field; failing that, what the code of those classes writes on `this` (C-EXTRACT's
 *    overwritten names), every class of the chain; but a class with a CERTAIN write replaces what its
 *    bases' SETTLED entries store, which are left out. A base that is not found, or an incomplete
 *    entry, adds nothing. A written name answers (BMO-263, controller decision 516) M, the functions the entries
 *    name, and, when no write is certain, the prototypes' N as well, since the call may run before the
 *    write: one function in M `resolved` at 0.8, several `ambiguous` at 0.5 with every one in
 *    `candidates` and the first as the target (the written ones, nearest class first, then the
 *    prototype's). Unresolved `receiver-unknown` when an entry has no `fqn` (a value the source does not
 *    tell), when the nearest N of a prototype is an accessor, which takes the write, and, with no certain
 *    write and no N on a nearer prototype, when a base is not found: it may hold an N.
 * 5b. Checked right after rule 5c, before rule 1 and before rule 4 (its receiver is a local binding by
 *    design): a `call` site carrying `receiverType` T (the extractor's: the plain type name the
 *    receiver's declaration declares; BMO-229 R1a, controller decisions 378 and 379) in one of three
 *    shapes, with N its last name part: two name parts X and N and no computedReceiver; three name
 *    parts `this`, P and N and no computedReceiver (R1b, decision 409: `this.P.N`, T the type the
 *    class's own property P declares); or computedReceiver with the one name part N (R1b:
 *    `this.#P.N`). A site of any other shape is left to the rules below, whatever it carries. D, the
 *    declared type:
 *    - `symbolNamed(F, T)` is an fqn ending `#` that `symbolsNamed(F, T)` holds alone, and no PLAIN
 *      element of `importBindings(F)` has `local` T: D is that fqn, declared in F;
 *    - else `symbolNamed(F, T)` is undefined, the PLAIN elements with `local` T are exactly one
 *      binding B, and B read from F with hop count 0 (an import site's answer for B, above) is
 *      `resolved` with a target whose fqn ends `#`: D is that fqn, declared in the target's file;
 *    - else D is not found (BMO-229 R1-lib). When `symbolNamed(F, T)` is undefined, no element of
 *      `importBindings(F)` without a `reexport` mark has `local` T (a plain, default, namespace `*`
 *      or type-only import of T all bind T: every such element, not the PLAIN filter, which excludes
 *      `imported === '*'`; a re-export binds nothing in F), and T is a key of ES_PROTOTYPE_MEMBERS:
 *      `external`, no target, confidence 0.6, reason `builtin` when N is in T's set, else unresolved
 *      `receiver-unknown`. `receiverMemberTested` does not refuse this built-in answer. Anything else
 *      stays unresolved `receiver-unknown` (T bound by an external package import, a T that is no key
 *      such as `Headers` or `Iterator`, two meanings, a value that is no type).
 *    When D is found and the site carries `receiverMemberTested`, the test MAY NARROW the receiver
 *    (BMO-270, controller decision 524) when the site has no `receiverTestedBy`, or when one of the
 *    names there, read on D as N is below (nearest `extends` base included), has no declaration, or one
 *    with `thisGuard`: unresolved `receiver-unknown`. Any other member returns a plain value, which
 *    narrows nothing, so N is answered as on a site with no test.
 *    Then M = `typeMembers(D, N)` or, when D declares no N, the nearest declaration of N among D's
 *    `extends` bases (BMO-229 R1f, controller decision 419: `typeBases`, each base name read in the
 *    file of the entry that lists it with find-D, at most 5 base hops per lookup; an incomplete
 *    entry, a base not found, a cycle, a deeper chain, or bases answering two fqns refuse; the
 *    `inheritedMembers` helper). Each receiverPath step reads its member the same way: `resolved`,
 *    target `{ fqn, filePath: D's file, or the declaring base's file when inherited }`, confidence 0.8,
 *    when M is not empty, `hasSymbol(fqn)`, and either every entry of M is a `method` with `static`
 *    false and the same defined `fqn` (overloads), or (R1e, decision 409) every entry of M is a
 *    `property` with `static` false and the same defined `fqn` (a property signature or a class
 *    field, a constructor parameter property included, whose MEMBER's SYMBOL is `D#N.`). Else unresolved
 *    `receiver-unknown`: an accessor (tsc answers the getter, but the call runs the value it returns), a
 *    property with no `fqn`, a method beside a property, a static member
 *    beside or instead of the instance one (they share one fqn), a type alias or an enum (no
 *    members), a lookup without `typeMembers`.
 *    When no class of D's chain declares N, or M is a method, and the code of one writes N, the INSTANCE
 *    PROPERTY N (rule 5a) answers instead (decisions 498 and 516).
 *    The `this` and `super` forms (BMO-174, controller decisions 496 to 503), T the enclosing class C,
 *    two name parts and no receiverPath, read what the object ECMA-262 names holds under N, and answer
 *    it as M above, nearest class first; entries of the other placement are passed over:
 *    - an inherited `this.N()`: C's INSTANCE PROPERTY N (rule 5a); failing that, the prototypes' own
 *      instance methods and accessors of C and its bases;
 *    - `super.N()` (13.3.7.3): the prototypes' from C's bases on, whatever C declares, with fields and
 *      written names passed over (no prototype holds them; decisions 501 and 503);
 *    - with `receiverStatic`, either form: the constructors' own static entries, `super` from C's
 *      bases on: a class's static field, which 15.7.14 defines after its methods, else its methods and
 *      accessors with what its code writes under N (the nearest class that declares N ends the walk,
 *      one that only writes it does not): one function `resolved`, several `ambiguous`, the first as
 *      the target (the nearest class's first, its method before what it writes).
 *    A declaration of the other placement with the same fqn refuses (the SYMBOL names both).
 *    The JavaScript forms (BMO-268, controller decision 520):
 *    - find-D also reads T ending `#` as that fqn, declared in F, and T `NS.X` as the class rule 7
 *      answers for NS and X;
 *    - when D is not found and T is a function's name by the same reading, its fqn O ending `().`
 *      (`new F()`): the functions the code stores on O's prototype under N, as rule 5e answers them;
 *    - a `receiverPath` step f on a class D of a JavaScript file, or on one with no declaration of f in a
 *      TypeScript file, reads the FIELD VALUES f of the classes K of D's chain, nearest first
 *      (`typeMembers('K=', f)`, and `'*'` there, which stands for every name but a `#f`), less the
 *      SETTLED ones of a K below which another class defines the field f or writes it with a CERTAIN
 *      write: a class's definitions and constructor run after its base's (ECMA-262 13.3.7.1, 15.7.14).
 *      Each is a class by its `type`, read in the file that lists it; one with `nullable` adds nothing.
 *      Unresolved `receiver-unknown` when none is left, when one has no `type`, when K declares an
 *      accessor or a method f and no class of the chain a field f (a setter takes the write), when a
 *      TypeScript K declares f, and, but for a `#f`, when `typeMembers('*', f)` or
 *      `typeMembers('*=', f)` holds an entry: some file writes f on an object it does not tell. What a
 *      base class not found writes is not seen. With no such value and a TypeScript declaration of f,
 *      the step reads that declaration as above;
 *    - several classes, from `receiverTypes` or from such a step: each is answered on its own.
 *      `external` `builtin` when every one is, unresolved `receiver-unknown` when one has no target; else
 *      `resolved` with the one target they share, or `ambiguous` at 0.5 with every one in `candidates`
 *      (decision 510).
 *    - a first name `(i)` of `receiverPath` (BMO-272, decision 530): the parameter at place i of the
 *      constructor of T, a class of F. The names after it are read from each value of GIVEN(T, i)
 *      (ts-constructors.ts), as from a field's; a field value whose `path` begins so is read alike.
 *      Unresolved `receiver-unknown` when GIVEN has no answer, holds nothing, or one value has no target. A
 *      constructor that gives the parameter back to itself adds nothing.
 *    The edge points at the member the receiver's declared type declares, tsc's answer, an
 *    interface's method signature or property signature included (decisions 378 and 409): dispatch
 *    to overrides and implementations is not followed, and neither is the function value a property
 *    holds. A site carrying `receiverType` that 5b does not resolve is never answered by a
 *    later rule.
 * 5c. Checked before rule 1 and before rule 4 (BMO-229 R1-lib, controller decisions 378, 379, 394
 *    and 406): a `call` site carrying `receiverBuiltin` K. With N its last name part: `external`, no
 *    target, confidence 0.6, reason `builtin` when N is in K's set of ES_PROTOTYPE_MEMBERS, else
 *    unresolved `receiver-unknown`. The answer is final: `computedReceiver` and `boundLocally` do
 *    not refuse it, and a later rule never answers the site (a two-part `JSON.parse` carrying
 *    `receiverBuiltin` String is `receiver-unknown`, not rule 7's builtin).
 * 5d. Checked right after rule 5b, before rule 1 and before rule 4 (BMO-229 R1c, controller decision
 *    411): a `call` site carrying `receiverCall` I (the extractor's: the id of the call site, in F,
 *    whose result the receiver is) in one of two shapes, with N its last name part: two name parts X
 *    and N and no computedReceiver, or computedReceiver with the one name part N. A site of another
 *    shape is left to the rules below. The answer is final: a later rule never answers the site.
 *    - S, the site of this batch (the `refs` of this `resolve` call) whose id is I; none:
 *      unresolved `receiver-unknown`.
 *    - A, this resolver's answer for S under these rules, the inner call first (the second phase).
 *      Answers are memoized per batch, so a site is answered once and A is the answer this batch
 *      returns for S. Following `receiverCall` from a site to S is one hop; a chain of hops longer
 *      than 5 (S's own answer would need a sixth) is unresolved `receiver-unknown`.
 *    - (R1g, decision 418) A `external` with a reason other than `builtin`, the site carrying
 *      `receiverCallClosed`, hops plus `receiverPath`'s length at most 5, and S not host-rooted (S
 *      has two or more name parts and its first is in HOST_GLOBAL_ROOTS with no definer and no
 *      binding in F): `external`, no target, confidence 0.6, reason `external-root`. A host call's
 *      literal key can select a workspace type (`HTMLElementTagNameMap`), so it never propagates.
 *    - (controller decision 529, amending 418) A `external` builtin for member M (S's last name
 *      part) of built-in K, K as the rule that answered S read it: rule 5c's receiverBuiltin, rule
 *      5b's built-in fallback or path step, this rule's returned or followed built-in, or for a
 *      static `NS.M` rule 7's ES static members (rule 6's global functions and constructors are
 *      not followed). K' = ES_PROTOTYPE_RETURNS(K, M), or ES_STATIC_RETURNS(NS, M) for a static:
 *      the key the lib's declared return names over every overload (`self`, a built-in B, or an
 *      iterator interface I). The site is answered as rule 5c answers receiverBuiltin K'. M absent
 *      from the table (`open`: a type parameter, `any`, a union, `void`, a type with no key, as in
 *      `m.get(k).run()`), a `receiverPath`, more than 5 hops and a host-rooted S are unresolved
 *      `receiver-unknown`. The augmentation refusal applies to M (S's own answer) and to N.
 *    - (controller decision 533) M absent there but in ES_ELEMENT_RETURNS(K, M), which names K's type
 *      parameter P and whether `| undefined` comes with it, and S's K carrying the type arguments the
 *      source writes (S's `receiverTypeArgs` beside its receiverBuiltin or built-in receiverType with
 *      no path, or the declared return's `returnTypeArgs` when every entry agrees, read in R's file):
 *      the site is answered from P's argument, a built-in key as rule 5c answers it, a type name T
 *      by rule 5b (found in the file the argument is written in, the member rule and its refusals
 *      included). A nullable P needs `receiverCallNullSafe`. No argument, an unreadable one, a static
 *      and a `self` or other result (which keep no argument) are unresolved `receiver-unknown`.
 *    - A not `resolved`, or with no target: unresolved `receiver-unknown`.
 *    - R = `declaredReturns(A.target.fqn)`. R empty, a lookup without `declaredReturns`, or entries
 *      that disagree (two entries with a different `returnType` or `returnBuiltin`, or one entry
 *      with neither: decision 411 Q3, overloads must agree because tsc picks one by its arguments):
 *      unresolved `receiver-unknown`.
 *    - R's `returnBuiltin` K: rule 5c's answer for K (`external` builtin when N is in K's set of
 *      ES_PROTOTYPE_MEMBERS, else unresolved `receiver-unknown`).
 *    - R's `returnType` T, written in G (R's `filePath`; decision 394: T is read where it is
 *      written): D, the declared type, is found by rule 5b's three bullets with G for F, the
 *      built-in fallback included (G's definers and import bindings, never F's). Then rule 5b's
 *      `receiverMemberTested` refusal (when D is found and the test may narrow it) and its member rule
 *      `typeMembers(D, N)` answer it, confidence 0.8, exactly as for a site carrying `receiverType`.
 *    The edge points at the member the callee's declared return type declares (decisions 378 and
 *    409). The return type is never inferred from a body; a callee with no declared return, an
 *    accessor, a property holding a function, and a `this`, alias, union or type-parameter return
 *    leave the site unresolved `receiver-unknown`.
 * 5e. Checked first, before rules 5c and 1 (BMO-263, controller decision 514): a `call` site carrying
 *    `receiverObject` O (the extractor's: the object, function, class or module its last name part N is
 *    read from). The answer is final.
 *    - O ends `#` (a class): rule 5b's `this` form answers for the type O, its written names included;
 *      with `receiverStatic`, from its static members alone (`C.N()`: BMO-269, decision 522).
 *    - A `this.N()` is unresolved `receiver-unknown` when `typeMembers('*', N)` holds an entry, or
 *      `typeMembers('*', P)` with P the path of F as C-EXTRACT spells a module (`./lib/app`, for an
 *      `index` file its directory too): the function around the call may run with another `this`, whose
 *      N some file of the workspace writes or does not know.
 *    - M = the entries of `typeMembers(O, N)` whose `static` is the site's `receiverStatic`, the
 *      functions the code stores under N there. One: `resolved`, confidence 0.8 (the source stores no
 *      other function, and the call may still run before the write). Several: `ambiguous`, confidence
 *      0.5, with every one in `candidates` (decision 510) and the first written as the target. Rule 5b
 *      answers alike when a class declares a method N and the code stores another under
 *      `C.prototype.N`. None, or an entry with no `fqn` (a write whose value the source does not tell)
 *      or whose `hasSymbol` is false: unresolved `receiver-unknown`.
 *    - (BMO-272, decision 528) Each entry is answered by its VALUE, read in the file that lists it: an `fqn`
 *      as above; `named`, what a call of the name `type`, with `path` read from it, written in that file
 *      gets; else N read from `type` through `path`, as rule 5b reads a `receiverPath`. An object or an
 *      instance itself is no function: an object beside a function is passed over, an instance refuses. Of
 *      several values each is answered, as of several classes (rule 5b). More than 5 values in turn refuse.
 *    - (Loop 13, decision 560; ts-path/copies.ts) An entry with `by` c counts when every function c may run
 *      is a COPY HELPER (`typeMembers(it, '=')` holds an entry); when only some are, a name it would bring
 *      refuses; when none is told to be one, a named entry refuses and an entry `*` says nothing. An entry `*`
 *      that counts adds what its source holds under N: the OBJECT `type` with what is copied onto that in
 *      turn, or the export N of the module `module`, else what its `module.exports` names (an OBJECT, a
 *      function, a module). A source that is neither, is not found, or has no N and no entry `*` `settled`
 *      to say so, refuses. A name before N is not read from a module, nor taken to be missing: a value no
 *      call can run may be there. Copies may lead back to O and c may be a function of O: c is judged from the copies
 *      already known to count, and an object already being read for the same names adds nothing. A site with
 *      `beforeCopies` reads no entry with `by` on the object it is read from.
 *    - A T ending `.` in rule 5b is such an object O: each name of `receiverPath`, then N, is read from its
 *      own entries. Where O was read from a field or a parameter, `typeMembers('*', name)`, and for a name
 *      before N `typeMembers('*=', name)`, refuses as it does for a field, but for an entry that is `certain`:
 *      the objects that were given the name list it themselves (decision 530).
 *    - Rule 7's `o.N()` and `NS.o.N()`, and the same with more names before N, o an object its file exports:
 *      O's own entries answer.
 *    An object whose prototype chain holds O and stores its own N is not followed, as an override of a
 *    class's method is not (rule 5b). Known limits: `O[k] = ..`, a write to O.N through an import of
 *    another file (it refuses `this.N()` alone), and a copy of O that its file reaches by a
 *    bare specifier (an alias, a workspace package) or through another module's re-export.
 * 6. One name part N (a call `f()`, a `new X()` alike, or a base `extends X`), with D =
 *    `symbolNamed(F, N)` and P the PLAIN elements of `importBindings(F)` whose `local` is N (a
 *    re-export binds no name in F):
 *    - D an fqn: when P is empty and `symbolsNamed(F, N)` is that one fqn alone: `resolved`, target
 *      `{ fqn: D, filePath: F }`, confidence 0.9 (exported or not: F's own scope). Else unresolved
 *      `no-definition` (an import beside a definer of N, two meanings, a lookup without
 *      `symbolsNamed`). A `.js` file with no import or export too (BMO-268, decision 520, amending 407's
 *      Q4): Node runs every file as a module of its own, CommonJS or ES by the nearest package.json's
 *      `type`, so no other file can change its names. Known limit: two classic `<script src>` of one
 *      HTML page share their top-level names, and the later declaration of one replaces the earlier.
 *    - D undefined and P exactly one binding B: A = B read from F with hop count 0 (an import site's
 *      answer for B, above; WHOLE M for a whole-module one). A `resolved`: `resolved`, A's target,
 *      confidence 0.8; A `external` (no target, confidence 0.6, reason `builtin` when builtin) or
 *      `ambiguous`: A itself; else unresolved `no-definition`.
 *    - D undefined and P empty (BMO-168, controller decision 334): a `call` site whose N is in
 *      ES_GLOBAL_FUNCTIONS or ES_GLOBAL_CONSTRUCTORS, or a `base` site whose N is in
 *      ES_GLOBAL_CONSTRUCTORS: `external`, no target, confidence 0.6, reason `builtin` (a `node:`
 *      import's answer shape: the language's own global, outside the graph); else unresolved
 *      `no-definition` (a host's global such as `console`, `process` or `setTimeout`, which the
 *      runtime and tsconfig `lib`/`types` decide; 19.1's values; a 19.4 namespace called bare; a name
 *      the graph does not emit).
 *    - Else (several bindings): unresolved `no-definition`.
 * 7. Two name parts NS and N: when `symbolNamed(F, NS)` is undefined and the PLAIN elements of
 *    `importBindings(F)` whose `local` is NS are exactly one binding B with no `imported` (`import *
 *    as NS from`, `import NS = require(..)`: a whole-module binding, so `NS.N` is N as B's module
 *    exports it; a module binding, never a receiver's type), or whose `imported` is `default` and
 *    whose module FIND finds is a `commonJs` one whose entries `default`, if any, hold what its
 *    entries `export=` do (Node binds its whole `module.exports`; decision 518), FIND(F, B.module):
 *    - EXTERNAL: `external`, no target, confidence 0.6, reason `builtin` when builtin (an import's);
 *    - BARE, NON-CODE or not found: unresolved `no-definition`;
 *    - found M: A = NAME N IN M at hop 0 (above), then as A in rule 6.
 *    When `symbolNamed(F, NS)` is undefined and no PLAIN element of `importBindings(F)` has `local`
 *    NS (BMO-168, controller decision 334): a `call` site whose NS is a key of ES_STATIC_MEMBERS
 *    and whose N is among NS's members there, or a `base` site whose NS is `Intl` and whose N is in
 *    INTL_CONSTRUCTORS (a base names a class; no other static member is one): `external`, no
 *    target, confidence 0.6, reason `builtin`. A member the table does not list (one a `declare global` augmentation
 *    adds, a host's such as `Error.captureStackTrace`, a value such as `Math.PI`, a prototype's)
 *    falls to the next sentence.
 *    Then (R1g, decision 418) a `call` site whose NS is an EXTERNAL ROOT in F (rule 5) through a
 *    named or default binding, or through no binding (a host root): `external`, no target,
 *    confidence 0.6, reason `external-root`. A base is never external-root.
 *    Then (BMO-269, controller decision 522) a `call` site whose NS is one named import, or one default
 *    import of a module that is no CommonJS one, and names a class C (found as rule 5b finds a type):
 *    rule 5e's answer for C's own members, confidence 0.8; unresolved `receiver-unknown` when
 *    `typeMembers(C, '*')` holds an entry (C's file gives the name another value). So for three name parts
 *    NS, C and N, with NS a whole-module binding. Known limit: a write to `C.N` in a third file.
 *    Otherwise (a definer named NS, an import that names no class, no binding or several, `this`,
 *    `super`, a global's unlisted member): unresolved `receiver-unknown`.
 * 8. A `base` site whose answer by rule 6 or 7 has a target or a candidate not ending `#` (a
 *    variable or a function, not a TYPE_DECL's SYMBOL; an fqn ends with its last descriptor's suffix,
 *    schema 04 SYMBOL.fqn): unresolved `receiver-unknown` (controller decision 233 (c)).
 * No `call` or `base` answer carries `module`.
 *
 * AUGMENTATION (BMO-237, controller decisions 423, 427 and 428, amending PR 110's decision 418): a
 * workspace `declare module 'x' { .. }`, `declare global { .. }` or global script (a source `.d.ts`
 * included) adds to an external module's, a host interface's or the ES lib's declarations, so tsc
 * can answer a call the rules above call external with a workspace declaration. For a `call` site
 * whose last name part is N, let A = `augmented(N)` (DefinitionLookup.augmented; a lookup without it
 * never refuses):
 * - an `external-root` answer (rules 5, 7 and 5d) is instead unresolved `receiver-unknown` when A is
 *   `named` (some block declares N) or `carried` (some block brings in a type a name list cannot see
 *   through: a reference to another type, an index signature of one, script code; or the set holds a
 *   JavaScript classic script);
 * - a `builtin` answer from rule 5c, rule 5b's built-in fallback, rule 5d's returned or followed
 *   built-in (decision 529), a receiverPath step's built-in, rule 7's ES static members and rule 6's
 *   ES global functions and constructors is instead unresolved `receiver-unknown` when A is `named` or `merged` (some block
 *   has a heritage clause, a parse error or a statement or member of an unlisted kind, so a member
 *   no name lists may reach a built-in type; or the set holds a JavaScript classic script).
 * A `base` site, a typed answer to a workspace member and a plain external import answer (`node:`
 * modules included) never change. The test is workspace-wide, not per tsconfig program.
 *
 * The ECMAScript globals (BMO-168, controller decision 334), ECMA-262 16th edition (ES2025) section
 * 19, "The Global Object", and ECMA-402 12th edition section 8, "The Intl Object"; `boundLocally`,
 * `symbolNamed` and the PLAIN import bindings above are the only test of "bound in scope":
 * - ES_GLOBAL_FUNCTIONS: 19.2's function properties (eval, isFinite, isNaN, parseFloat, parseInt,
 *   decodeURI, decodeURIComponent, encodeURI, encodeURIComponent).
 * - ES_GLOBAL_CONSTRUCTORS: 19.3's constructor properties (AggregateError, Array, ..., WeakSet).
 * - ES_STATIC_MEMBERS: for each 19.3 constructor and each 19.4 object (Atomics, JSON, Math,
 *   Reflect), and for Intl, the function-valued properties the edition gives that object itself (its
 *   "Properties of the X Constructor" or the object's own section), each typed-array constructor
 *   with %TypedArray%'s `from` and `of`; a constructor with none has an empty list.
 *   INTL_CONSTRUCTORS: the constructors among Intl's members (Collator, DateTimeFormat,
 *   DisplayNames, DurationFormat, ListFormat, Locale, NumberFormat, PluralRules,
 *   RelativeTimeFormat, Segmenter). 19.1's values
 *   (globalThis, Infinity, NaN, undefined) and every host global are in no table.
 * - ES_PROTOTYPE_MEMBERS (BMO-229 R1-lib, rules 5b and 5c): ECMA-262 16th edition (ES2025) sections
 *   20-27. Each built-in prototype's own function-valued string-keyed properties, unioned along the
 *   prototype chain (no `constructor`, no accessors, no Symbol keys, no Annex B, nothing after
 *   ES2025). The lists are in es-prototypes.ts. ReadonlyArray, ReadonlyMap and ReadonlySet keep only
 *   the methods whose algorithm never writes `this`.
 */
export class TsPathResolver implements Resolver {
  readonly id = 'ts-path';
  readonly precision = 'syntactic';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    kinds: ['call', 'import', 'base'],
    host: 'headless',
    maxConcurrentFiles: Number.POSITIVE_INFINITY,
  };

  private definitions: DefinitionLookup | undefined;
  private asks: ConstructorAsks | undefined;
  private copies: Copies | undefined;

  private readonly tsProject: TsProjectConfig | undefined;
  /** Decision 529: each `external` builtin answer's table entry, read by rule 5d. */
  private readonly builtinOrigins = new WeakMap<Resolution, BuiltinOrigin>();

  constructor(options: TsPathOptions = {}) {
    this.tsProject = options.tsProject;
  }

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
    if (!isLookedAtFile(filePath)) {
      return {
        resolutions: refs.map((ref) => unresolved(ref, this.id, 'no-resolver')),
        diagnostics,
      };
    }
    this.asks = undefined;
    this.copies = undefined;
    const batch: BatchContext = {
      sitesById: new Map(refs.map((ref) => [ref.id, ref])),
      memo: new Map(),
      active: new Set(),
    };
    const resolutions = refs.map(
      (ref) => this.answerSite(filePath, ref, definitions, batch).resolution,
    );
    return { resolutions, diagnostics };
  }

  /**
   * The module file each question's import loads (BMO-204, controller decisions 354, 354a; C-RESOLVE
   * Resolver.loads). Before `open` or after `close`: rejects `workspace-not-open`. A `filePath` that is
   * not a TypeScript or JavaScript file (the test `resolve` applies): every question maps to `[]`.
   * Otherwise each question maps to `[S]` when `findModule(filePath, Q.module, definitions,
   * options.tsProject)` (the hop-0 search every import answer of this link uses: relative candidates,
   * and for a JavaScript file the extension pass and the implicit project; for a TypeScript file
   * tsconfig `paths` and `baseUrl`, `#` imports, self names and workspace packages through `exports`,
   * wildcards included, else `typings`/`types`/`main`, then `index`) finds an indexed file S other
   * than `filePath`; else `[]` (a bare external name, not found, declined, or the file itself).
   * `Q.relativeDepth` and `Q.imported` are
   * not read: a statement loads its specifier's module whatever it binds, a type-only or side-effect
   * import included. `ctx` is not read. Nothing is cached between calls.
   */
  async loads(
    filePath: WorkspacePath,
    questions: readonly ModuleQuestion[],
    _ctx?: ResolveContext,
  ): Promise<ReadonlyMap<string, readonly WorkspacePath[]>> {
    const definitions = this.definitions;
    if (definitions === undefined) throw new Error('workspace-not-open');
    const answers = new Map<string, readonly WorkspacePath[]>();
    for (const q of questions) {
      let files: readonly WorkspacePath[] = [];
      if (isLookedAtFile(filePath)) {
        const found = findModule(filePath, q.module, definitions, this.tsProject);
        if (found.kind === 'found' && found.file !== filePath) files = [found.file];
      }
      answers.set(q.id, files);
    }
    return answers;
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

  /**
   * REAL (BMO-229 R1c): this batch's answer for `ref`, memoized by site id so a site rule 5d reads
   * during another site's answer is answered once, with the same object. `hops` is 0 for a site 5d
   * does not answer. A site met again while its own answer is being computed is `receiver-unknown`.
   */
  private answerSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    batch: BatchContext,
  ): SiteAnswer {
    const known = batch.memo.get(ref.id);
    if (known !== undefined) return known;
    if (batch.active.has(ref.id)) {
      return { resolution: unresolved(ref, this.id, 'receiver-unknown'), hops: 0 };
    }
    batch.active.add(ref.id);
    const answer = this.computeSite(filePath, ref, definitions, batch);
    batch.active.delete(ref.id);
    batch.memo.set(ref.id, answer);
    return answer;
  }

  private computeSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    batch: BatchContext,
  ): SiteAnswer {
    if (
      ref.kind === 'call' &&
      ref.receiverBuiltin === undefined &&
      ref.receiverType === undefined
    ) {
      const { receiverCall, nameParts } = ref;
      const shaped =
        ref.receiverPath !== undefined
          ? nameParts.length >= 1
          : ref.computedReceiver === true
            ? nameParts.length === 1
            : nameParts.length === 2;
      if (receiverCall !== undefined && shaped) {
        return this.resolveCallResult(filePath, ref, receiverCall, definitions, batch);
      }
    }
    return { resolution: this.resolveSite(filePath, ref, definitions), hops: 0 };
  }

  /** REAL (BMO-229 R1c): REFERENCE rule 5d (class doc). The answer is final. */
  private resolveCallResult(
    filePath: WorkspacePath,
    ref: RefSite,
    innerId: string,
    definitions: DefinitionLookup,
    batch: BatchContext,
  ): SiteAnswer {
    const refused = (hops: number): SiteAnswer => ({
      resolution: unresolved(ref, this.id, 'receiver-unknown'),
      hops,
    });
    const innerSite = batch.sitesById.get(innerId);
    if (innerSite === undefined) return refused(0);
    const inner = this.answerSite(filePath, innerSite, definitions, batch);
    const hops = inner.hops + 1;
    const path = ref.receiverPath ?? [];
    // R1g: a closed call on an import-rooted external chain stays external. A builtin inner result
    // is often a type parameter the caller fills, and a host root's literal key can select a
    // workspace type (`HTMLElementTagNameMap`), so neither propagates.
    const [innerHead] = innerSite.nameParts;
    if (
      inner.resolution.status === 'external' &&
      inner.resolution.reason !== 'builtin' &&
      ref.receiverCallClosed === true &&
      hops + path.length <= MAX_CALL_RESULT_HOPS &&
      !(
        innerSite.nameParts.length >= 2 &&
        innerHead !== undefined &&
        this.hostRoot(filePath, innerHead, definitions)
      )
    ) {
      return { resolution: this.externalRootAnswer(ref, definitions), hops };
    }
    if (inner.resolution.status === 'external' && inner.resolution.reason === 'builtin') {
      return { resolution: this.builtinResult(filePath, ref, innerSite, inner, definitions), hops };
    }
    const target = inner.resolution.status === 'resolved' ? inner.resolution.target : undefined;
    if (hops + path.length > MAX_CALL_RESULT_HOPS || target === undefined) return refused(hops);
    const returns = definitions.declaredReturns?.(target.fqn);
    const [first] = returns ?? [];
    if (
      first === undefined ||
      (first.returnType === undefined && first.returnBuiltin === undefined) ||
      returns?.some(
        (entry) =>
          entry.returnType !== first.returnType || entry.returnBuiltin !== first.returnBuiltin,
      ) === true
    ) {
      return refused(hops);
    }
    const memberName = ref.nameParts[ref.nameParts.length - 1];
    if (memberName === undefined) return refused(hops);
    const agreed = returns?.every((entry) => sameArgs(entry.returnTypeArgs, first.returnTypeArgs));
    const args = agreed === true && path.length === 0 ? first.returnTypeArgs : undefined;
    if (first.returnBuiltin !== undefined) {
      if (path.length > 0) return refused(hops);
      const answer = this.prototypeAnswer(ref, first.returnBuiltin, definitions);
      return { resolution: this.withArgs(answer, args, first.filePath), hops };
    }
    if (first.returnType === undefined) return refused(hops);
    const answer = this.typedAnswer(first.filePath, ref, definitions, first.returnType, memberName);
    return { resolution: this.withArgs(answer, args, first.filePath), hops };
  }

  /**
   * REAL (controller decision 529): rule 5d where A, the inner site's answer, is `external` builtin
   * for member N on built-in K. K' is the key ES_PROTOTYPE_RETURNS (ES_STATIC_RETURNS for a static)
   * gives for (K, N), and the site is answered as rule 5c answers receiverBuiltin K'. An `open` N
   * (absent from the table), an answer with no recorded origin, a receiverPath, more than 5 hops and
   * a host-rooted inner site are receiver-unknown.
   */
  private builtinResult(
    filePath: WorkspacePath,
    ref: RefSite,
    innerSite: RefSite,
    inner: SiteAnswer,
    definitions: DefinitionLookup,
  ): Resolution {
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    const origin = this.builtinOrigins.get(inner.resolution);
    const [head] = innerSite.nameParts;
    const innerName = innerSite.nameParts[innerSite.nameParts.length - 1];
    if (
      origin === undefined ||
      innerName === undefined ||
      (ref.receiverPath ?? []).length > 0 ||
      inner.hops + 1 > MAX_CALL_RESULT_HOPS ||
      (innerSite.nameParts.length >= 2 &&
        head !== undefined &&
        this.hostRoot(filePath, head, definitions))
    ) {
      return refused;
    }
    const table = origin.static ? ES_STATIC_RETURNS : ES_PROTOTYPE_RETURNS;
    const next = table.get(origin.key)?.get(innerName);
    if (next !== undefined) return this.prototypeAnswer(ref, next, definitions);
    // Decision 533: a member that returns one of K's type parameters answers from its argument.
    const element = ES_ELEMENT_RETURNS.get(origin.key)?.get(innerName);
    const arg = element === undefined ? undefined : origin.args?.[element.param];
    const memberName = ref.nameParts[ref.nameParts.length - 1];
    if (
      element === undefined ||
      arg === undefined ||
      memberName === undefined ||
      (element.nullable && ref.receiverCallNullSafe !== true)
    ) {
      return refused;
    }
    if (arg.builtin !== undefined) return this.prototypeAnswer(ref, arg.builtin, definitions);
    if (arg.type === undefined || origin.argsFile === undefined) return refused;
    return this.typedAnswer(origin.argsFile, ref, definitions, arg.type, memberName);
  }

  /**
   * Decision 533: a built-in answer keeps the type arguments the source writes for its key, read in
   * `file`. Callers pass them only for a receiver reached with no path, whose key is the one written.
   */
  private withArgs(
    answer: Resolution,
    args: readonly LookupTypeArgument[] | undefined,
    file: WorkspacePath,
  ): Resolution {
    const origin = this.builtinOrigins.get(answer);
    if (origin !== undefined && args !== undefined) {
      this.builtinOrigins.set(answer, { ...origin, args, argsFile: file });
    }
    return answer;
  }

  private resolveSite(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    if (ref.kind === 'call' || ref.kind === 'base') {
      return this.resolveReference(filePath, ref, definitions);
    }
    if (ref.kind !== 'import') return unresolved(ref, this.id, 'no-resolver');
    const binding = ref.importBinding;
    if (binding === undefined) return unresolved(ref, this.id, 'no-definition');
    return this.resolveBinding(filePath, ref, binding, definitions, 0);
  }

  /**
   * REAL: REFERENCE (class doc) for a `call` or `base` site. Rules 5e (a `call` carrying
   * `receiverObject`) and 5c (one carrying `receiverBuiltin`) answer before rule 1, in that order, and
   * their answers are final.
   */
  private resolveReference(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    if (!this.guardCallsHold(filePath, ref, definitions)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    if (ref.kind === 'call' && ref.receiverObject !== undefined) {
      return this.objectMember(ref, definitions, ref.receiverObject);
    }
    if (ref.kind === 'call' && ref.receiverBuiltin !== undefined) {
      const answer = this.prototypeAnswer(ref, ref.receiverBuiltin, definitions);
      return this.withArgs(answer, ref.receiverTypeArgs, filePath);
    }
    if (ref.thisMethod === undefined) {
      const typed = this.resolveTypedReceiver(filePath, ref, definitions);
      if (typed !== undefined) return typed;
    } else {
      const hidden = this.ownMethodHidden(ref, definitions);
      if (hidden !== undefined) return hidden;
    }
    if (ref.computedReceiver === true) return unresolved(ref, this.id, 'receiver-unknown');
    const parts = ref.nameParts;
    if (parts.length === 0) return unresolved(ref, this.id, 'no-definition');
    const head = parts[0];
    if (head === undefined) return unresolved(ref, this.id, 'no-definition');
    if (parts.length === 1 && head === 'super') return unresolved(ref, this.id, 'receiver-unknown');
    if (ref.boundLocally === true) {
      const local = ref.localFunction;
      if (
        ref.kind === 'call' &&
        parts.length === 1 &&
        local !== undefined &&
        definitions.hasSymbol(local)
      ) {
        return {
          refId: ref.id,
          status: 'resolved',
          target: { fqn: local, filePath },
          resolvedBy: this.id,
          confidence: 0.9,
        };
      }
      return unresolved(ref, this.id, parts.length === 1 ? 'no-definition' : 'receiver-unknown');
    }
    if (parts.length > 2) {
      if (ref.kind === 'call' && this.externalRoot(filePath, head, definitions)) {
        return this.externalRootAnswer(ref, definitions);
      }
      return this.namedAnswer({ ref, definitions }, filePath, parts.join('.'));
    }
    const { thisMethod } = ref;
    if (ref.kind === 'call' && parts.length === 2 && head === 'this' && thisMethod !== undefined) {
      if (!definitions.hasSymbol(thisMethod)) return unresolved(ref, this.id, 'receiver-unknown');
      return {
        refId: ref.id,
        status: 'resolved',
        target: { fqn: thisMethod, filePath },
        resolvedBy: this.id,
        // Decision 420: an open answer is a declaration, as rule 5b's typed answers are.
        confidence: ref.thisMethodOpen === true ? 0.8 : 0.9,
      };
    }
    const member = parts[1];
    const answer =
      parts.length === 1
        ? this.resolveOneName(filePath, head, ref, definitions)
        : member === undefined
          ? unresolved(ref, this.id, 'receiver-unknown')
          : this.resolveTwoNames(filePath, head, member, ref, definitions);
    return this.typeDeclBase(ref, answer);
  }

  /**
   * Rule 5a on a site carrying `receiverType` C beside `thisMethod`: the answer when an instance
   * property of one of C's bases HIDES the method, else undefined. C's own code the extractor judged.
   */
  private ownMethodHidden(ref: RefSite, definitions: DefinitionLookup): Resolution | undefined {
    const { thisMethod, receiverType } = ref;
    const name = ref.nameParts[1];
    if (thisMethod === undefined || receiverType === undefined || name === undefined) {
      return undefined;
    }
    const typeFqn = thisMethod.slice(0, thisMethod.lastIndexOf('#') + 1);
    const hiding = this.instanceProperty(definitions, ref, typeFqn, name, new Set(), true);
    return hiding.length === 0
      ? undefined
      : this.propertyAnswer(ref, definitions, typeFqn, name, hiding);
  }

  /**
   * The instance property `name` that objects of the class `typeFqn` hold (class doc, rule 5a): the
   * class field of the nearest class on the `extends` chain that declares one; failing that, what the
   * code of its classes writes; `[]` for neither. A base that is not found, or an incomplete entry, adds
   * nothing. `skipOwn` starts at the class's bases.
   */
  private instanceProperty(
    definitions: DefinitionLookup,
    ref: RefSite,
    typeFqn: string,
    name: string,
    visited: ReadonlySet<string>,
    skipOwn = false,
  ): readonly LookupTypeMember[] {
    const own = skipOwn ? [] : (definitions.typeMembers?.(typeFqn, name) ?? []);
    const properties = own.filter((m) => !m.static && m.kind === 'property');
    const fields = properties.filter((m) => m.overwritten !== true);
    if (fields.length > 0) return withTwins(own, fields);
    if (visited.has(typeFqn)) return properties;
    const chain = new Set(visited).add(typeFqn);
    for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
      for (const base of entry.bases) {
        const found = this.findDeclared(entry.filePath, ref, definitions, base);
        if (found === undefined) continue;
        const got = this.instanceProperty(definitions, ref, found.fqn, name, chain);
        if (got.length === 0) continue;
        if (got[0]?.overwritten !== true) return got;
        // A constructor's statements run after its base's: a certain write replaces the settled ones.
        const isLast = isCertain(properties);
        return [...properties, ...got.filter((m) => !isLast || m.settled !== true)];
      }
    }
    return properties;
  }

  /**
   * REAL (BMO-263): the answer for N that the INSTANCE PROPERTY N (class doc, rule 5a) of an instance of
   * `typeFqn` decides: a class field, or the functions the code writes, with what the prototypes hold
   * when no write is certain.
   */
  private propertyAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    typeFqn: string,
    name: string,
    property: readonly LookupTypeMember[],
    below: readonly LookupTypeMember[] = [],
  ): Resolution {
    if (property[0]?.overwritten !== true) {
      return this.memberAnswer(ref, definitions, property, false);
    }
    const ofPrototype = this.inheritedMembers(
      definitions,
      ref,
      typeFqn,
      name,
      0,
      new Set(),
      heldByPrototype,
    );
    // A setter takes the write, and an unread base may hold any N.
    const isUnknown = isCertain(property)
      ? ofPrototype?.some((m) => m.kind === 'accessor') === true
      : ofPrototype === undefined;
    if (isUnknown) return unresolved(ref, this.id, 'receiver-unknown');
    const held = [...property, ...(isCertain(property) ? [] : (ofPrototype ?? [])), ...below];
    const members = held.filter(
      (m, i) => held.findIndex((x) => x.fqn === m.fqn && x.static === m.static) === i,
    );
    return (
      this.severalAnswer(ref, definitions, members) ??
      this.memberAnswer(ref, definitions, members, false)
    );
  }

  /**
   * Rule 5b's `this.N` and `super.N` forms on the enclosing class `typeFqn`: what the object ECMA-262
   * reads holds under N.
   */
  private classMemberAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    typeFqn: string,
    name: string,
    isStatic = ref.receiverStatic === true,
  ): Resolution {
    const isSuper = ref.nameParts[0] === 'super';
    const property =
      isSuper || isStatic ? [] : this.instanceProperty(definitions, ref, typeFqn, name, new Set());
    if (property.length > 0) {
      const isWritten = property[0]?.overwritten === true && isJavaScriptFile(ref.filePath);
      const below = isWritten
        ? this.below({ ref, definitions }, { fqn: typeFqn, file: ref.filePath })
        : [];
      const more = below.flatMap(({ fqn }) =>
        (definitions.typeMembers?.(fqn, name) ?? []).filter(
          (m) => !m.static && m.kind === 'property',
        ),
      );
      return this.propertyAnswer(ref, definitions, typeFqn, name, property, more);
    }
    const found =
      this.inheritedMembers(
        definitions,
        ref,
        typeFqn,
        name,
        0,
        new Set(),
        isStatic ? heldByClass : heldByPrototype,
        isSuper,
      ) ?? [];
    return (
      this.severalAnswer(ref, definitions, found) ??
      this.memberAnswer(ref, definitions, found, isStatic)
    );
  }

  /** REAL (BMO-263): rule 5e (class doc), for a site whose last name part is read from `owner`. */
  private objectMember(ref: RefSite, definitions: DefinitionLookup, owner: string): Resolution {
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    const name = ref.nameParts.at(-1);
    if (name === undefined) return refused;
    if (owner.endsWith('#')) return this.classMemberAnswer(ref, definitions, owner, name);
    const entriesOf = (typeFqn: string, n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(typeFqn, n) ?? [];
    if (ref.nameParts[0] === 'this') {
      const own = `./${ref.filePath.replace(/\.[cm]?[jt]sx?$/, '')}`;
      const spelled = [
        name,
        own,
        ...(own.endsWith('/index') ? [own.slice(0, -'/index'.length)] : []),
      ];
      if (spelled.some((n) => entriesOf('*', n).length > 0)) return refused;
    }
    const walk = { ref, definitions, isBefore: ref.beforeCopies === true };
    return this.objectAnswer(walk, owner, [name], ref.receiverStatic === true);
  }

  /**
   * What a call of `names`, read one after the other from the object `owner` (its prototype unless
   * `isStatic`), runs: what each object the first name may be found on holds (copies.ts). An object that is
   * being read for this answer already adds nothing to it.
   */
  private objectAnswer(
    walk: Walk,
    owner: string,
    names: readonly string[],
    isStatic = true,
  ): Resolution {
    const { ref, definitions, isBefore = false, ...rest } = walk;
    const [name = ''] = names;
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    if (walk.isReached === true && isOpen(definitions, name, names.length > 1)) return refused;
    const copies = (this.copies ??= new Copies(this.copyAsks({ ref, definitions })));
    const answers = copies.reading([owner, String(isStatic), ...names].join('\n'), () =>
      copies
        .holdersOf(owner, name, { isStatic, isBefore, isCall: names.length === 1 })
        .flatMap((holder) =>
          holder === 'untold'
            ? [refused]
            : this.heldAnswers({ ...rest, ref, definitions }, holder, names),
        ),
    );
    if (answers === undefined) REPEATED.add(refused);
    return answers === undefined ? refused : this.eachOf(ref, answers);
  }

  /** What a call of `names`, read from what `holder` itself holds, runs. */
  private heldAnswers(walk: Walk, holder: Holder, names: readonly string[]): readonly Resolution[] {
    const { ref, definitions } = walk;
    const [name = '', ...rest] = names;
    if ('file' in holder) {
      const answer = this.readAnswer(ref, this.resolveName(holder.file, name, ref, definitions, 0));
      const isKnown = rest.length === 0 && answer.target !== undefined;
      return [isKnown ? answer : unresolved(ref, this.id, 'receiver-unknown')];
    }
    const { owner, entries } = holder;
    if (rest.length > 0) {
      const values = entries.map((entry) => ({ entry, owner }));
      return [this.fieldAnswer(walk, name, { values, owners: new Map([[owner, true]]) }, rest)];
    }
    return entries
      .filter((entry) => !isObject(entry))
      .map((entry) => this.valueAnswer({ ...walk, self: undefined }, entry, rest));
  }

  /** What copies.ts asks of the files. `ref` is any call site, as `constructorAsks` has it. */
  private copyAsks({ ref, definitions }: Walk): CopyAsks {
    const entries: CopyAsks['entries'] = (owner, name) =>
      definitions.typeMembers?.(owner, name) ?? [];
    const moduleAt = (file: WorkspacePath, specifier: string): Source => {
      const found = findModule(file, specifier, definitions, this.tsProject);
      return found.kind === 'found' ? { file: found.file } : 'untold';
    };
    const wholeOf = (
      file: WorkspacePath,
      { module, imported, local, fqn }: ModuleExport,
    ): Source[] => {
      if (module !== undefined) return [imported === undefined ? moduleAt(file, module) : 'untold'];
      // A function the statement holds has the names the table lists, and no other name leads to it.
      if (local === undefined) return fqn?.endsWith('().') === true ? [] : ['untold'];
      const [binding, other] = this.plainLocals(file, local, definitions);
      const owner = definitions.symbolNamed(file, local);
      // A class declares names of its own that no loop reads.
      if (binding === undefined) return [owner?.endsWith('.') === true ? { owner } : 'untold'];
      const isWhole = binding.imported === undefined && other === undefined && owner === undefined;
      return [isWhole ? moduleAt(file, binding.module) : 'untold'];
    };
    return {
      entries,
      callee: (file, by) => this.namedAnswer({ ref, definitions }, file, by),
      sourceOf: ({ type, module, filePath }) => {
        if (module !== undefined) return moduleAt(filePath, module);
        return type === undefined ? 'untold' : { owner: type };
      },
      exported: (file, name) => {
        const table = definitions.moduleExports?.(file);
        const module = makeSymbolFqn({ form: 'local', path: file, descriptors: [] });
        const isClosed = entries(module, '*').some((entry) => entry.settled === true);
        if (table?.commonJs !== true && !isClosed) {
          const answer = exportsName(file, name, definitions, this.tsProject, new Set());
          // A table with no entry may be of a file whose `module.exports` it does not tell.
          const isKnown = answer === 'no' && (table?.entries.length ?? 0) > 0;
          return answer === 'yes' ? 'held' : isKnown ? [] : ['untold'];
        }
        const own = table?.entries ?? [];
        if (own.some((entry) => entry.name === name)) return 'held';
        // Code of the file writes it on the exports in a way the table does not read (`this.q = f`).
        if (entries(module, name).some((entry) => entry.static)) return ['untold'];
        const wholes = own.filter((entry) => entry.name === WHOLE_MODULE);
        return isClosed ? wholes.flatMap((whole) => wholeOf(file, whole)) : ['untold'];
      },
    };
  }

  /** What a call of `rest`, read from the value `entry` holds, runs; of the value itself when empty. */
  private valueAnswer(from: Walk, entry: LookupTypeMember, rest: readonly string[]): Resolution {
    const { ref, definitions, hops = 0 } = from;
    const walk = { ...from, hops: hops + 1, isThis: entry.open === true };
    const { fqn, filePath, type, path = [], named } = entry;
    const steps = [...path, ...rest];
    const last = steps.at(-1);
    if (hops <= MAX_CALL_RESULT_HOPS) {
      if (fqn !== undefined && last === undefined) {
        return this.memberAnswer(ref, definitions, [entry], entry.static);
      }
      if (type !== undefined && named === true) {
        return this.namedAnswer(walk, filePath, [type, ...steps].join('.'));
      }
      // An object, and an instance of a class, is no function.
      if (type !== undefined && last !== undefined) {
        const before = steps.slice(0, -1);
        return this.typedAnswer(filePath, ref, definitions, type, last, before, walk);
      }
    }
    return unresolved(ref, this.id, 'receiver-unknown');
  }

  /** What a call of `names`, read from what `cls`'s constructor is given at place `index`, runs. */
  private givenAnswer(
    from: Walk,
    cls: ClassRef,
    index: number,
    names: readonly string[],
  ): Resolution {
    const { ref, definitions, self, met = new Set() } = from;
    const refused = unresolved(ref, this.id, 'receiver-unknown');
    const key = [self?.fqn, cls.fqn, index, ...names].join('\n');
    if (met.has(key)) {
      REPEATED.add(refused);
      return refused;
    }
    met.add(key);
    const [name] = names;
    if (name !== undefined && isOpen(definitions, name, names.length > 1)) return refused;
    this.asks ??= this.constructorAsks(ref, definitions);
    const given = givenTo(this.asks, cls, index, self, self?.field);
    if (given === undefined) return refused;
    if (given.length === 0) REPEATED.add(refused);
    return given.length === 0
      ? refused
      : this.eachOf(
          ref,
          given.map(({ entry: { by: _, ...entry }, isPassed }) =>
            this.valueAnswer(
              { ...from, isReached: true, met, self: isPassed ? self : undefined },
              entry,
              names,
            ),
          ),
        );
  }

  /**
   * `ref` is any call site: what a name means does not depend on it. The answers are kept for the file being
   * resolved alone, whose reads a watch records.
   */
  private constructorAsks(ref: RefSite, definitions: DefinitionLookup): ConstructorAsks {
    const { tsProject } = this;
    return {
      given: new Map(),
      below: new Map(),
      entries: (owner, name) => definitions.typeMembers?.(owner, name) ?? [],
      basesOf: (fqn) =>
        (definitions.typeBases?.(fqn) ?? []).flatMap(({ bases, filePath, complete }) => [
          ...bases.map((b) => this.findDeclared(filePath, ref, definitions, b)?.fqn ?? '*'),
          ...(complete ? [] : ['*']),
        ]),
      exportsOf: (file) => definitions.moduleExports?.(file),
      moduleAt: kept((file, specifier) => {
        // A query makes a module of its own, of the same file.
        const found = findModule(file, specifier.replace(/\?.*$/, ''), definitions, tsProject);
        if (found.kind === 'found') return found.file;
        for (const entry of tsProject?.packageJsons.values() ?? []) {
          if (entry.kind !== 'package' || entry.name === undefined) continue;
          // What a package of the workspace gives is its entries (`isEntry`), or with no `exports` any file.
          if (specifier === entry.name) return undefined;
          if (specifier.startsWith(`${entry.name}/`))
            return truthy(entry.exports) ? undefined : 'unknown';
        }
        return found.kind === 'bare' || found.kind === 'not-found' ? 'unknown' : undefined;
      }),
      named: kept((file, name) => {
        const [head = '', member] = name.split('.');
        if (head === '' && member !== undefined) {
          return this.resolveName(file, member, ref, definitions, 0);
        }
        return member === undefined
          ? this.resolveOneName(file, head, ref, definitions)
          : this.resolveTwoNames(file, head, member, ref, definitions);
      }),
      exported: kept((file, name) => this.resolveName(file, name, ref, definitions, 0)),
      importedFrom: (file, local) =>
        this.plainLocals(file, local, definitions).map(({ module }) => module),
      isEntry: (file) => isPackageEntry(file, tsProject, definitions),
    };
  }

  /** What a call of `text`, names written in `filePath`, runs. */
  private namedAnswer(walk: Walk, filePath: WorkspacePath, text: string): Resolution {
    const { ref, definitions } = walk;
    const [head = '', name, ...more] = text.split('.');
    if (name === undefined) {
      return this.readAnswer(ref, this.resolveOneName(filePath, head, ref, definitions));
    }
    const [owner, member] = more.length === 1 ? [`${head}.${name}`, more[0] ?? ''] : [head, name];
    const held =
      more.length < 2 ? this.importedStatic(filePath, owner, member, ref, definitions) : undefined;
    if (held !== undefined) return held;
    return more.length === 0
      ? this.resolveTwoNames(filePath, head, name, ref, definitions)
      : (this.namedObject(walk, filePath, text) ?? unresolved(ref, this.id, 'receiver-unknown'));
  }

  /** The same when `o` or `NS.o`, which `text` begins with, is an OBJECT that tells the next name. */
  private namedObject(walk: Walk, filePath: WorkspacePath, text: string): Resolution | undefined {
    const { ref, definitions } = walk;
    const parts = text.split('.');
    for (let count = 1; count < Math.min(parts.length, 3); count++) {
      const name = parts.slice(0, count).join('.');
      const owner = this.findDeclared(filePath, ref, definitions, name, '.')?.fqn ?? '';
      const held = definitions.typeMembers?.(owner, parts[count] ?? '') ?? [];
      // A call may have copied the name onto it.
      const copied = (definitions.typeMembers?.(owner, '*') ?? []).filter(
        (m) => m.by !== undefined,
      );
      if ([...held, ...copied].some((m) => m.static)) {
        return this.objectAnswer(walk, owner, parts.slice(count));
      }
    }
    return undefined;
  }

  /** REAL (BMO-263): `ambiguous` with each function when `members` are functions of two fqns or more. */
  private severalAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    members: readonly LookupTypeMember[],
  ): Resolution | undefined {
    const targets = new Map<string, ResolutionTarget>();
    for (const { fqn, kind, filePath, static: isStatic, overwritten } of members) {
      const isSame = isStatic === members[0]?.static;
      const isKnown = fqn !== undefined && definitions.hasSymbol(fqn);
      const isFunction = kind === 'method' || overwritten === true;
      if (!isKnown || !isFunction || !isSame) return undefined;
      if (!targets.has(fqn)) targets.set(fqn, { fqn, filePath });
    }
    const [target, ...others] = targets.values();
    return target === undefined || others.length === 0
      ? undefined
      : ambiguous(ref, this.id, target, others);
  }

  /** The answer when the lookup gave `members`: the one method or property they all declare. */
  private memberAnswer(
    ref: RefSite,
    definitions: DefinitionLookup,
    members: readonly LookupTypeMember[],
    isStatic: boolean,
  ): Resolution {
    const [first] = members;
    const agreed =
      first?.fqn !== undefined &&
      first.kind !== 'accessor' &&
      members.every((m) => m.kind === first.kind && m.static === isStatic && m.fqn === first.fqn) &&
      definitions.hasSymbol(first.fqn);
    if (!agreed || first?.fqn === undefined) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    return {
      refId: ref.id,
      status: 'resolved',
      target: { fqn: first.fqn, filePath: first.filePath },
      resolvedBy: this.id,
      confidence: 0.8,
    };
  }

  /**
   * REAL (BMO-229 R1a, R1-lib, BMO-270): REFERENCE rule 5b (class doc), the `receiverMemberTested`
   * refusal when D is found, and the built-in fallback when D is not found. Its answer for a site 5b applies
   * to, else `undefined` so the later rules answer. A site carrying `receiverType` always gets an
   * answer here.
   */
  private resolveTypedReceiver(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution | undefined {
    const { receiverType, receiverTypes, nameParts } = ref;
    const types = receiverTypes ?? (receiverType === undefined ? [] : [receiverType]);
    if (ref.kind !== 'call' || types.length === 0) return undefined;
    const shaped =
      ref.receiverPath !== undefined
        ? nameParts.length >= 1
        : ref.computedReceiver === true
          ? nameParts.length === 1
          : nameParts.length >= 2;
    if (!shaped) return undefined;
    const memberName = nameParts[nameParts.length - 1];
    if (memberName === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    // Decision 533: a built-in reached with no path keeps the type arguments the site carries.
    const args = ref.receiverPath === undefined ? ref.receiverTypeArgs : undefined;
    return this.eachOf(
      ref,
      types.map((type) =>
        this.withArgs(
          this.typedAnswer(filePath, ref, definitions, type, memberName, ref.receiverPath, {
            ref,
            definitions,
            isThis: ref.receiverOpen === true,
            isBefore: ref.beforeCopies === true && type.endsWith('.'),
          }),
          args,
          filePath,
        ),
      ),
    );
  }

  /** What a call answers when its receiver is one of several classes: what it answers for each. */
  private eachOf(ref: RefSite, all: readonly Resolution[]): Resolution {
    const answers = all.filter((answer) => !REPEATED.has(answer));
    if (answers.length === 0 && all[0] !== undefined) return all[0];
    const [first, ...rest] = answers;
    if (first === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    const isBuiltin = answers.every((a) => a.status === 'external' && a.reason === first.reason);
    if (rest.length === 0 || isBuiltin) return first;
    const targets = new Map<string, ResolutionTarget>();
    for (const { target, candidates = [] } of answers) {
      if (target === undefined) return unresolved(ref, this.id, 'receiver-unknown');
      for (const one of [target, ...candidates]) {
        if (!targets.has(one.fqn)) targets.set(one.fqn, one);
      }
    }
    const [target, ...others] = targets.values();
    return target === undefined || others.length === 0
      ? first
      : ambiguous(ref, this.id, target, others);
  }

  /**
   * REAL (BMO-229 R1a, R1-lib, R1c, R1d): rule 5b's find-D (`findDeclared`), the `receiverPath` walk
   * and the member answer for type name `receiverType` written in `filePath` (the site's file for 5b,
   * the callee's file G for 5d). Each member step reads the next type name in that entry's file.
   */
  private typedAnswer(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    receiverType: string,
    memberName: string,
    path: readonly string[] = ref.receiverPath ?? [],
    walk: Walk = { ref, definitions },
  ): Resolution {
    if (path.length > MAX_CALL_RESULT_HOPS) return unresolved(ref, this.id, 'receiver-unknown');
    if (receiverType.endsWith('.')) {
      return this.objectAnswer(walk, receiverType, [...path, memberName]);
    }
    if (receiverType.endsWith('=')) {
      return this.instanceAnswer(walk, receiverType, [...path, memberName]);
    }
    let file = filePath;
    let name = receiverType;
    const [param, ...names] = [...path, memberName];
    if (param !== undefined && param.startsWith('(')) {
      const cls = { fqn: receiverType, file: filePath };
      return this.givenAnswer(walk, cls, Number(param.slice(1, -1)), names);
    }
    for (let i = 0; i < path.length; i++) {
      const step = path[i];
      if (step === undefined || step === '[]') return unresolved(ref, this.id, 'receiver-unknown');
      const nullSafe = step.endsWith('?');
      const field = nullSafe ? step.slice(0, -1) : step;
      const found = this.findDeclared(file, ref, definitions, name);
      const members =
        found === undefined
          ? []
          : (this.inheritedMembers(definitions, ref, found.fqn, field, 0, new Set()) ?? []);
      const self = found && { fqn: found.fqn, file: found.filePath ?? file };
      const below =
        self !== undefined && i === 0 && walk.isThis === true && !field.startsWith('#')
          ? this.below(walk, self)
          : [];
      const held = self && this.heldByField(definitions, ref, self, field, members, below);
      if (self !== undefined && held !== undefined) {
        const rest = [...path.slice(i + 1), memberName];
        return this.fieldAnswer({ ...walk, isReached: true }, field, held, rest);
      }
      const [entry, extra] = members;
      if (
        entry === undefined ||
        extra !== undefined ||
        entry.kind !== 'property' ||
        entry.static ||
        (entry.nullable === true && !nullSafe)
      ) {
        return unresolved(ref, this.id, 'receiver-unknown');
      }
      const element = path[i + 1] === '[]';
      const builtin = element ? entry.elementBuiltin : entry.typeBuiltin;
      const next = element ? entry.elementType : entry.type;
      if (element) i++;
      if (builtin !== undefined) {
        return i === path.length - 1
          ? this.prototypeAnswer(ref, builtin, definitions)
          : unresolved(ref, this.id, 'receiver-unknown');
      }
      if (next === undefined) return unresolved(ref, this.id, 'receiver-unknown');
      file = entry.filePath;
      name = next;
    }
    const declared = this.findDeclared(file, ref, definitions, name);
    if (declared === undefined) {
      if (
        definitions.symbolNamed(file, name) === undefined &&
        !importBindsName(definitions, file, name) &&
        ES_PROTOTYPE_MEMBERS.has(name)
      ) {
        return this.prototypeAnswer(ref, name, definitions);
      }
      const maker = isJavaScriptFile(file)
        ? this.findDeclared(file, ref, definitions, name, '().')
        : undefined;
      return maker === undefined
        ? unresolved(ref, this.id, 'receiver-unknown')
        : this.objectAnswer({ ref, definitions }, maker.fqn, [memberName], false);
    }
    const { fqn: typeFqn, filePath: declFile } = declared;
    if (ref.receiverMemberTested === true && this.mayBeNarrowed(ref, definitions, typeFqn)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }

    const [head] = ref.nameParts;
    if (path.length === 0 && ref.nameParts.length === 2 && (head === 'this' || head === 'super')) {
      return this.classMemberAnswer(ref, definitions, typeFqn, memberName);
    }
    const entries =
      this.inheritedMembers(definitions, ref, typeFqn, memberName, 0, new Set()) ?? [];
    // A static entry is not on the instance; one that shares an instance entry's fqn still refuses below.
    const members = withTwins(
      entries,
      entries.filter((m) => !m.static),
    );
    // A name the class's code writes is the instance's own, so no method of the chain is what it reads.
    const isField = members[0]?.kind === 'property';
    const property = isField
      ? []
      : this.instanceProperty(definitions, ref, typeFqn, memberName, new Set());
    if (property[0]?.overwritten === true) {
      return this.propertyAnswer(ref, definitions, typeFqn, memberName, property);
    }
    if (members.length === 0) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    // R1f: an inherited answer targets the declaring base's file (its member entry's); D's own
    // member keeps D's file, as before R1f.
    const own = declaredOf(definitions.typeMembers?.(typeFqn, memberName) ?? []).length > 0;
    const targetFile = own ? declFile : members[0]?.filePath;
    const firstFqn = members[0]?.fqn;
    if (firstFqn === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    const memberKind = isField ? 'property' : 'method';
    const several =
      members[0]?.static === true ? undefined : this.severalAnswer(ref, definitions, members);
    if (several !== undefined) return several;
    for (const member of members) {
      if (member.kind !== memberKind || member.static || member.fqn !== firstFqn) {
        return unresolved(ref, this.id, 'receiver-unknown');
      }
    }
    if (!definitions.hasSymbol(firstFqn)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    return {
      refId: ref.id,
      status: 'resolved',
      target:
        targetFile === undefined ? { fqn: firstFqn } : { fqn: firstFqn, filePath: targetFile },
      resolvedBy: this.id,
      confidence: 0.8,
    };
  }

  /** The classes of the workspace that extend `cls`. */
  private below({ ref, definitions }: Walk, cls: ClassRef): readonly Subclass[] {
    this.asks ??= this.constructorAsks(ref, definitions);
    return classesBelow(this.asks, cls);
  }

  /** What a call of `names`, read from what the field `field` holds, runs. */
  private fieldAnswer(
    walk: Walk,
    field: string,
    { values, owners }: FieldValues,
    names: readonly string[],
  ): Resolution {
    const { ref, definitions } = walk;
    const [name = '', ...rest] = names;
    const entriesOf = (owner: string, n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(owner, `${field}${n}`) ?? [];
    // What the code writes under `name` on the object in the field.
    const own = [...owners].flatMap(([owner, isSure]) =>
      [...entriesOf(owner, `.${name}`), ...entriesOf(owner, '.*')].map((m) => ({
        owner,
        entry: isSure ? m : untold(m),
      })),
    );
    const isHidden = ({ owner, entry }: FieldValues['values'][number]): boolean =>
      own.length > 0 &&
      (this.lacks(walk, entry, names) ||
        (entry.settled === true &&
          own.some((one) => one.owner === owner && one.entry.certain === true)));
    const answer = this.eachOf(ref, [
      ...values
        .filter((value) => !isHidden(value))
        .map(({ entry, self }) => this.valueAnswer({ ...walk, self }, entry, names)),
      ...own.map(({ entry }) => this.valueAnswer({ ...walk, self: undefined }, entry, rest)),
    ]);
    const isGiven =
      [...owners.keys()].some((owner) => entriesOf(owner, '()').length > 0) &&
      isOpen(definitions, name, rest.length > 0);
    const isWritten = walk.isReached === true && entriesOf('*=', `.${name}`).length > 0;
    return this.unlessReplaced(ref, answer, isGiven || isWritten);
  }

  /** `answer`; none when it links, and code no rule follows `mayBe` writing the name on the object. */
  private unlessReplaced(ref: RefSite, answer: Resolution, mayBe: boolean): Resolution {
    return mayBe && answer.target !== undefined
      ? unresolved(ref, this.id, 'receiver-unknown')
      : answer;
  }

  /** What a call of `names`, read from the object of one `new` that the file writes names on, runs. */
  private instanceAnswer(walk: Walk, owner: string, names: readonly string[]): Resolution {
    const { ref, definitions } = walk;
    const [name = '', ...rest] = names;
    const entriesOf = (n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(owner, n) ?? [];
    const made = entriesOf('')[0];
    if (made === undefined) return unresolved(ref, this.id, 'receiver-unknown');
    const own = [...entriesOf(name), ...entriesOf('*')];
    const isReplaced = isCertain(own) || (own.length > 0 && this.lacks(walk, made, names));
    const answer = this.eachOf(ref, [
      ...(isReplaced ? [] : [this.valueAnswer(walk, made, names)]),
      ...own.map((entry) => this.valueAnswer({ ...walk, self: undefined }, entry, rest)),
    ]);
    const isGiven = made.settled !== true && isOpen(definitions, name, rest.length > 0);
    return this.unlessReplaced(ref, answer, isGiven);
  }

  /** Whether `entry` is an instance of a class that has no member of the one name in `names`. */
  private lacks(
    { ref, definitions }: Walk,
    entry: LookupTypeMember,
    names: readonly string[],
  ): boolean {
    const [name = '', extra] = names;
    const { type, path, filePath } = entry;
    if (type === undefined || path !== undefined || extra !== undefined || /[.=]$/.test(type)) {
      return false;
    }
    const fqn = this.findDeclared(filePath, ref, definitions, type)?.fqn;
    return (
      fqn !== undefined &&
      this.inheritedMembers(definitions, ref, fqn, name, 0, new Set())?.length === 0 &&
      this.instanceProperty(definitions, ref, fqn, name, new Set()).length === 0
    );
  }

  /**
   * REAL (BMO-270, controller decision 524): rule 5b's MAY NARROW (class doc): whether a member that
   * tests the receiver, of the type `typeFqn`, declares `this is S` or is not found.
   */
  private mayBeNarrowed(ref: RefSite, definitions: DefinitionLookup, typeFqn: string): boolean {
    const names = ref.receiverTestedBy ?? [];
    const isGuard = (name: string): boolean => {
      const found = this.inheritedMembers(definitions, ref, typeFqn, name, 0, new Set()) ?? [];
      return found.length === 0 || found.some((member) => member.thisGuard === true);
    };
    return names.length === 0 || names.some(isGuard);
  }

  /**
   * REAL (BMO-268): the FIELD VALUES (class doc, rule 5b) that the field `name` of an object of the class
   * `found` holds; one with no `type` says the source does not tell. Undefined when no JavaScript class
   * has a say: `declared`, the nearest declarations of the name, are then read by their own type.
   */
  private heldByField(
    definitions: DefinitionLookup,
    ref: RefSite,
    found: ClassRef,
    name: string,
    declared: readonly LookupTypeMember[],
    below: readonly Subclass[] = [],
  ): FieldValues | undefined {
    const isTypeScript = !isJavaScriptFile(found.file);
    if (isTypeScript && declared.some((m) => !isJavaScriptFile(m.filePath))) return undefined;
    const isPrivate = name.startsWith('#');
    const entriesOf = (owner: string, n: string): readonly LookupTypeMember[] =>
      definitions.typeMembers?.(owner, n) ?? [];
    const values: { entry: LookupTypeMember; owner: string; self: ClassRef }[] = [];
    const owners = new Map<string, boolean>();
    let isField = false;
    let isTyped = false;
    let isOther = false;
    const visit = (typeFqn: string, isReplaced: boolean, visited: ReadonlySet<string>): void => {
      if (visited.has(typeFqn)) return;
      const own = entriesOf(typeFqn, name).filter((m) => !m.static);
      const fields = own.filter((m) => m.kind === 'property' && m.overwritten !== true);
      isField ||= fields.length > 0;
      isTyped ||= fields.some((m) => !isJavaScriptFile(m.filePath));
      isOther ||= own.some((m) => m.kind !== 'property');
      const given = [
        ...entriesOf(`${typeFqn}=`, name),
        ...(isPrivate ? [] : entriesOf(`${typeFqn}=`, '*')),
      ];
      // A base's constructor is done before the class's own field definitions and statements run.
      const owner = `${typeFqn}=`;
      owners.set(owner, true);
      for (const entry of given) {
        if (!isReplaced || entry.settled !== true) values.push({ entry, owner, self: found });
      }
      const isLast = isReplaced || isCertain(given);
      const chain = new Set(visited).add(typeFqn);
      for (const entry of definitions.typeBases?.(typeFqn) ?? []) {
        for (const base of entry.bases) {
          const next = this.findDeclared(entry.filePath, ref, definitions, base);
          if (next !== undefined) visit(next.fqn, isLast, chain);
        }
      }
    };
    visit(found.fqn, false, new Set());
    for (const sub of below) {
      const { fqn, file, isSure } = sub;
      const own = entriesOf(fqn, name).filter((m) => !m.static);
      const given = [
        ...entriesOf(`${fqn}=`, name),
        ...(isPrivate ? [] : entriesOf(`${fqn}=`, '*')),
        ...(isJavaScriptFile(file) ? [] : own),
      ];
      const owner = `${fqn}=`;
      owners.set(owner, isSure);
      values.push(...given.map((m) => ({ entry: isSure ? m : untold(m), owner, self: sub })));
      // A getter there hides what this class writes, unless a field definition makes the property.
      isOther ||= own.some((m) => m.kind === 'accessor');
    }
    if (isTyped && values.length === 0) return undefined;
    const isWritten = !isPrivate && isOpen(definitions, name, true);
    // An accessor takes the write, unless a field definition made the property (ECMA-262 10.1.9.2).
    const isUntold = isTyped || isWritten || (isOther && !isField);
    const held = values
      .filter(({ entry }) => entry.nullable !== true || entry.overwritten !== true)
      .map(({ entry, owner, self }) => ({
        entry: isUntold ? untold(entry) : entry,
        owner,
        self: { ...self, field: entry.settled === true ? name : undefined },
      }));
    return { values: held, owners };
  }

  /**
   * REAL (BMO-229 R1f, controller decision 419): the member entries named `name` that the type
   * `typeFqn` declares itself or, when it declares none, that its nearest `extends` bases declare:
   * tsc's getSymbolAtLocation answer, since the nearest declaration shadows every farther one (so an
   * own accessor, static or override stops the walk, and the caller's member rule judges it).
   * Each base name is read in the file of the `typeBases` entry that lists it (decision 394), with
   * rule 5b's `findDeclared`, so imports, barrels and two-meaning names answer as they do for D.
   * Merged declarations union their bases. `undefined` refuses, and a refusal anywhere in the walk
   * refuses the whole lookup (a wrong edge is worse than none): an incomplete entry (its unread base
   * may declare `name`), a base not found (external, built-in, two meanings: its members are
   * unknown, even when another base answers), a cycle (`visited` holds the types on the current
   * chain only, so a diamond is not one), more than MAX_CALL_RESULT_HOPS base hops in this lookup
   * (a per-lookup budget, not shared with path steps or call-result hops), and bases answering more
   * than one distinct member fqn (a diamond with one fqn resolves). `[]` when nothing declares it.
   * `heldBy` picks, of the entries a type has under `name`, those the lookup reads there (BMO-174);
   * `skipOwn` (a `super.N()` site) starts at the type's bases.
   */
  private inheritedMembers(
    definitions: DefinitionLookup,
    ref: RefSite,
    typeFqn: string,
    name: string,
    depth: number,
    visited: ReadonlySet<string>,
    heldBy: HeldBy = declaredOf,
    skipOwn = false,
  ): readonly LookupTypeMember[] | undefined {
    const own = skipOwn ? [] : heldBy(definitions.typeMembers?.(typeFqn, name) ?? []);
    // A static name that only the class's code writes may still be its base's when the call runs.
    if (own.some((m) => m.overwritten !== true)) return own;
    const entries = definitions.typeBases?.(typeFqn) ?? [];
    if (entries.length === 0) return own;
    if (visited.has(typeFqn) || depth >= MAX_CALL_RESULT_HOPS) return undefined;
    const chain = new Set(visited).add(typeFqn);
    let answer: readonly LookupTypeMember[] = [];
    for (const entry of entries) {
      if (!entry.complete) return undefined;
      for (const base of entry.bases) {
        const found = this.findDeclared(entry.filePath, ref, definitions, base);
        if (found === undefined) return undefined;
        const got = this.inheritedMembers(
          definitions,
          ref,
          found.fqn,
          name,
          depth + 1,
          chain,
          heldBy,
        );
        if (got === undefined) return undefined;
        if (got.length === 0) continue;
        if (answer.length > 0 && !sameFqns(answer, got)) return undefined;
        answer = got;
      }
    }
    return [...own, ...answer];
  }

  /**
   * REAL (BMO-229 R1a, R1d): rule 5b's find-D for type name `name` written in `filePath`: the file's
   * one TYPE_DECL definer, or its one plain import binding resolved to one; else `undefined`.
   */
  private findDeclared(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    name: string,
    suffix: '#' | '().' | '.' = '#',
  ): { readonly fqn: string; readonly filePath?: WorkspacePath } | undefined {
    if (name.endsWith('#')) return suffix === '#' ? { fqn: name, filePath } : undefined;
    const [namespace = '', member] = name.split('.');
    if (member !== undefined) {
      const { target } = this.resolveTwoNames(filePath, namespace, member, ref, definitions);
      return target?.fqn.endsWith(suffix) === true ? target : undefined;
    }
    const defined = definitions.symbolNamed(filePath, name);
    const plain = this.plainLocals(filePath, name, definitions);
    if (defined !== undefined) {
      const named = definitions.symbolsNamed?.(filePath, name);
      const sole = named !== undefined && named.length === 1 && named[0] === defined;
      return defined.endsWith(suffix) && sole && plain.length === 0
        ? { fqn: defined, filePath }
        : undefined;
    }
    const [only, extra] = plain;
    if (only === undefined || extra !== undefined) return undefined;
    const imported = this.resolveBinding(filePath, ref, only, definitions, 0);
    if (
      imported.status === 'resolved' &&
      imported.target !== undefined &&
      imported.target.fqn.endsWith(suffix)
    ) {
      return {
        fqn: imported.target.fqn,
        ...(imported.target.filePath !== undefined ? { filePath: imported.target.filePath } : {}),
      };
    }
    return undefined;
  }

  /** REFERENCE rule 6: one name part, the file's own definer or its one plain binding. */
  private resolveOneName(
    filePath: WorkspacePath,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    const defined = definitions.symbolNamed(filePath, name);
    const plain = this.plainLocals(filePath, name, definitions);
    if (defined !== undefined) {
      const named = definitions.symbolsNamed?.(filePath, name);
      const sole = named !== undefined && named.length === 1 && named[0] === defined;
      if (plain.length === 0 && sole) {
        return {
          refId: ref.id,
          status: 'resolved',
          target: { fqn: defined, filePath },
          resolvedBy: this.id,
          confidence: 0.9,
        };
      }
      return unresolved(ref, this.id, 'no-definition');
    }
    const [only, extra] = plain;
    if (only !== undefined && extra === undefined) {
      return this.readAnswer(ref, this.resolveBinding(filePath, ref, only, definitions, 0));
    }
    const isGlobal =
      ES_GLOBAL_CONSTRUCTORS.has(name) || (ref.kind === 'call' && ES_GLOBAL_FUNCTIONS.has(name));
    if (only === undefined && isGlobal) return this.builtinAnswer(ref, definitions);
    return unresolved(ref, this.id, 'no-definition');
  }

  /** REFERENCE rule 7: `NS.N` through one whole-module binding of NS. */
  private resolveTwoNames(
    filePath: WorkspacePath,
    namespace: string,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution {
    const plain = this.plainLocals(filePath, namespace, definitions);
    const [only, extra] = plain;
    const defined = definitions.symbolNamed(filePath, namespace) !== undefined;
    if (!defined && only === undefined) {
      const isGlobalMember =
        ref.kind === 'call'
          ? ES_STATIC_MEMBERS.get(namespace)?.has(name) === true
          : namespace === 'Intl' && INTL_CONSTRUCTORS.has(name);
      if (isGlobalMember && ref.kind === 'call') {
        return this.originOf(this.builtinAnswer(ref, definitions), namespace, true);
      }
      if (isGlobalMember) return this.builtinAnswer(ref, definitions);
    }
    if (
      ref.kind === 'call' &&
      (only === undefined || only.imported !== undefined) &&
      this.externalRoot(filePath, namespace, definitions)
    ) {
      return this.externalRootAnswer(ref, definitions);
    }
    const unknown = unresolved(ref, this.id, 'receiver-unknown');
    if (defined || only === undefined || extra !== undefined) return unknown;
    if (only.imported !== undefined && only.imported !== 'default') {
      return this.importedStatic(filePath, namespace, name, ref, definitions) ?? unknown;
    }
    const found = findModule(filePath, only.module, definitions, this.tsProject);
    if (only.imported === 'default') {
      // A default import is the whole module only when that is a CommonJS one.
      const table = found.kind === 'found' ? definitions.moduleExports?.(found.file) : undefined;
      if (table?.commonJs !== true || !isDefaultWhole(table.entries)) {
        return this.importedStatic(filePath, namespace, name, ref, definitions) ?? unknown;
      }
    }
    if (found.kind === 'external') return this.externalAnswer(ref, found.builtin);
    if (found.kind !== 'found') return unresolved(ref, this.id, 'no-definition');
    return this.readAnswer(ref, this.resolveName(found.file, name, ref, definitions, 0));
  }

  /**
   * REAL (BMO-269, controller decision 522): what `owner.name()` calls when the import `owner` (`C`, or
   * `NS.C`) is a class: its static member, as rule 5e answers it in the class's own file. Undefined when
   * it is none, or when that file gives the class's name another value.
   */
  private importedStatic(
    filePath: WorkspacePath,
    owner: string,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): Resolution | undefined {
    const found = this.findDeclared(filePath, ref, definitions, owner);
    if (found === undefined) {
      return this.namedObject({ ref, definitions }, filePath, `${owner}.${name}`);
    }
    const isRebound = (definitions.typeMembers?.(found.fqn, '*') ?? []).length > 0;
    return isRebound ? undefined : this.classMemberAnswer(ref, definitions, found.fqn, name, true);
  }

  /** A's reading in REFERENCE rule 6: resolved at 0.8, external as it is, else no-definition. */
  private readAnswer(ref: RefSite, answer: Resolution): Resolution {
    if (answer.status === 'external' || answer.status === 'ambiguous') return answer;
    if (answer.status === 'resolved') {
      return {
        refId: ref.id,
        status: 'resolved',
        ...(answer.target === undefined ? {} : { target: answer.target }),
        resolvedBy: this.id,
        confidence: 0.8,
      };
    }
    return unresolved(ref, this.id, 'no-definition');
  }

  /** REFERENCE rule 8: a base with a target or a candidate that does not end `#` is receiver-unknown. */
  private typeDeclBase(ref: RefSite, answer: Resolution): Resolution {
    const targets = answer.candidates ?? (answer.target === undefined ? [] : [answer.target]);
    return ref.kind === 'base' && targets.some(({ fqn }) => !fqn.endsWith('#'))
      ? unresolved(ref, this.id, 'receiver-unknown')
      : answer;
  }

  private plainLocals(
    filePath: WorkspacePath,
    name: string,
    definitions: DefinitionLookup,
  ): readonly ImportBindingRef[] {
    return definitions
      .importBindings(filePath)
      .filter((binding) => isPlainBinding(binding) && binding.local === name);
  }

  /**
   * Rules 5b (ii) and 5c: N is the site's last name part. `external` builtin when N is in `key`'s
   * set, else unresolved `receiver-unknown`. Always an answer, so a later rule never runs.
   */
  private prototypeAnswer(ref: RefSite, key: string, definitions: DefinitionLookup): Resolution {
    const name = ref.nameParts[ref.nameParts.length - 1];
    if (name !== undefined && ES_PROTOTYPE_MEMBERS.get(key)?.has(name) === true) {
      return this.originOf(this.builtinAnswer(ref, definitions), key, false);
    }
    return unresolved(ref, this.id, 'receiver-unknown');
  }

  /** Decision 529: remember which table entry an `external` builtin answer came from. */
  private originOf(answer: Resolution, key: string, isStatic: boolean): Resolution {
    if (answer.status === 'external') this.builtinOrigins.set(answer, { key, static: isStatic });
    return answer;
  }

  /**
   * REAL (BMO-229 R1g, controller decision 418): `name` is an EXTERNAL ROOT in `filePath`. No definer
   * of it, and either its one PLAIN binding (any form) finds an EXTERNAL module, whose declarations
   * cannot name workspace types, or nothing in the file binds it and it is a host global root.
   */
  private externalRoot(
    filePath: WorkspacePath,
    name: string,
    definitions: DefinitionLookup,
  ): boolean {
    if (definitions.symbolNamed(filePath, name) !== undefined) return false;
    const [only, extra] = this.plainLocals(filePath, name, definitions);
    if (only === undefined) return this.hostRoot(filePath, name, definitions);
    if (extra !== undefined) return false;
    return findModule(filePath, only.module, definitions, this.tsProject).kind === 'external';
  }

  /** R1g: `name` is in HOST_GLOBAL_ROOTS and nothing in `filePath` binds or defines it. */
  private hostRoot(filePath: WorkspacePath, name: string, definitions: DefinitionLookup): boolean {
    return (
      HOST_GLOBAL_ROOTS.has(name) &&
      !importBindsName(definitions, filePath, name) &&
      definitions.symbolNamed(filePath, name) === undefined
    );
  }

  /**
   * REAL (controller decision 531): whether every `K#M` of the site's `receiverGuardCalls` is a call
   * that cannot narrow: M in ES_PROTOTYPE_MEMBERS for K, no binding of K in the file, and no
   * augmentation block that names or may merge M.
   */
  private guardCallsHold(
    filePath: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
  ): boolean {
    return (ref.receiverGuardCalls ?? []).every((entry) => {
      const [key = '', member = ''] = entry.split('#');
      if (ES_PROTOTYPE_MEMBERS.get(key)?.has(member) !== true) return false;
      if (definitions.symbolNamed(filePath, key) !== undefined) return false;
      if (importBindsName(definitions, filePath, key)) return false;
      const a = definitions.augmented?.(member);
      return a === undefined || !(a.named || a.merged);
    });
  }

  /** REAL (BMO-229 R1g): `external`, no target, confidence 0.6, reason `external-root`. */
  private externalRootAnswer(ref: RefSite, definitions: DefinitionLookup): Resolution {
    const a = definitions.augmented?.(ref.nameParts[ref.nameParts.length - 1] ?? '');
    if (a !== undefined && (a.named || a.carried)) {
      return unresolved(ref, this.id, 'receiver-unknown');
    }
    return {
      refId: ref.id,
      status: 'external',
      resolvedBy: this.id,
      confidence: 0.6,
      reason: 'external-root',
    };
  }

  /**
   * BMO-237: an ES built-in answer (`external`, reason `builtin`). A `call` site whose member name N
   * the workspace's augmentation blocks name or merge (DefinitionLookup.augmented's `named` or
   * `merged`) answers `receiver-unknown` instead; `carried` alone never refuses. A `base` site is
   * unchanged.
   */
  private builtinAnswer(ref: RefSite, definitions: DefinitionLookup): Resolution {
    if (ref.kind === 'call') {
      const a = definitions.augmented?.(ref.nameParts[ref.nameParts.length - 1] ?? '');
      if (a !== undefined && (a.named || a.merged)) {
        return unresolved(ref, this.id, 'receiver-unknown');
      }
    }
    return this.externalAnswer(ref, true);
  }

  /** An import's external answer: no target, confidence 0.6, reason `builtin` when builtin. */
  private externalAnswer(ref: RefSite, builtin: boolean): Resolution {
    return {
      refId: ref.id,
      status: 'external',
      resolvedBy: this.id,
      confidence: 0.6,
      ...(builtin ? { reason: 'builtin' as const } : {}),
    };
  }

  private resolveBinding(
    fromFile: WorkspacePath,
    ref: RefSite,
    binding: ImportBindingRef,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const found = findModule(fromFile, binding.module, definitions, this.tsProject);
    if (found.kind === 'external') return this.externalAnswer(ref, found.builtin);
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
      // An import names the module; a call or a base of the same name runs what the module is.
      answer =
        ref.kind === 'import'
          ? unresolved(ref, this.id, 'module-binding')
          : this.wholeModule(moduleFile, ref, definitions, hops);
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

  /** What a call of the whole of M runs: its `module.exports`; an ES module is no function. */
  private wholeModule(
    moduleFile: WorkspacePath,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const wholes = (definitions.moduleExports?.(moduleFile)?.entries ?? []).filter(
      (entry) => entry.name === WHOLE_MODULE,
    );
    return wholes.length === 0
      ? unresolved(ref, this.id, 'module-binding')
      : this.oneOf(
          wholes.map((v) => this.exported(moduleFile, v, ref, definitions, hops)),
          ref,
        );
  }

  /** NAME N IN M for a CommonJS module M (class doc). */
  private resolveCommonJs(
    moduleFile: WorkspacePath,
    name: string,
    entries: readonly ModuleExport[],
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const wholes = entries.filter((entry) => entry.name === WHOLE_MODULE);
    // `default` is `module.exports`, and what a compiled ES module stores as `exports.default`.
    const named = entries.filter((entry) => entry.name === name);
    const values = name === 'default' ? [...wholes, ...named] : named;
    if (values.length > 0 || name === 'default') {
      return this.oneOf(
        values.map((v) => this.exported(moduleFile, v, ref, definitions, hops)),
        ref,
      );
    }
    return this.oneOf(
      wholes.map((whole) => this.memberOfWhole(moduleFile, whole, name, ref, definitions, hops)),
      ref,
    );
  }

  /** The one answer of several values an export may hold: a set when all are known and differ. */
  private oneOf(answers: readonly Resolution[], ref: RefSite): Resolution {
    const targets = new Map<string, ResolutionTarget>();
    for (const { candidates = [], target } of answers) {
      const known = target === undefined ? candidates : [target, ...candidates];
      if (known.length === 0 && answers.length > 1) {
        return unresolved(ref, this.id, 'no-definition');
      }
      for (const one of known) targets.set(one.fqn, one);
    }
    const [target, ...others] = targets.values();
    return target !== undefined && others.length > 0
      ? ambiguous(ref, this.id, target, others)
      : (answers[0] ?? unresolved(ref, this.id, 'no-definition'));
  }

  /** What `entry` of CommonJS module M holds (class doc). */
  private exported(
    moduleFile: WorkspacePath,
    { name, fqn, module, imported, local }: ModuleExport,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    if (fqn !== undefined) return this.definedIn(moduleFile, fqn, ref);
    if (module !== undefined) {
      const binding = { module, relativeDepth: 0, local: name };
      const passed = imported === undefined ? binding : { ...binding, imported };
      return this.follow(moduleFile, passed, ref, definitions, hops);
    }
    return local === undefined
      ? unresolved(ref, this.id, 'no-definition')
      : this.localAnswer(moduleFile, local, ref, definitions, hops);
  }

  /** N, which no entry names, on what `module.exports` holds (class doc). */
  private memberOfWhole(
    moduleFile: WorkspacePath,
    { module, imported, local, fqn }: ModuleExport,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const refused = unresolved(ref, this.id, 'no-definition');
    const passOn = (from: string): Resolution =>
      this.follow(
        moduleFile,
        { module: from, relativeDepth: 0, imported: name, local: name },
        ref,
        definitions,
        hops,
      );
    if (module !== undefined) return imported === undefined ? passOn(module) : refused;
    // Code stores N on the variable the statement declares, when it declares one.
    const owner = local === undefined ? fqn : definitions.symbolNamed(moduleFile, local);
    const [binding, other] =
      local === undefined ? [] : this.plainLocals(moduleFile, local, definitions);
    if (binding !== undefined) {
      const isWhole = binding.imported === undefined && other === undefined;
      return isWhole && owner === undefined ? passOn(binding.module) : refused;
    }
    if (owner === undefined) return refused;
    if (!owner.endsWith('#')) return this.objectAnswer({ ref, definitions }, owner, [name]);
    const held = this.inheritedMembers(definitions, ref, owner, name, 0, new Set(), heldByClass);
    return (
      this.severalAnswer(ref, definitions, held ?? []) ??
      this.memberAnswer(ref, definitions, held ?? [], true)
    );
  }

  private definedIn(filePath: WorkspacePath, fqn: string, ref: RefSite): Resolution {
    return {
      refId: ref.id,
      status: 'resolved',
      target: { fqn, filePath },
      resolvedBy: this.id,
      confidence: 0.6,
    };
  }

  /** The module-level name `local` a module exports: its one import binding, else its one definer. */
  private localAnswer(
    moduleFile: WorkspacePath,
    local: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const [binding, other] = this.plainLocals(moduleFile, local, definitions);
    const fqn = definitions.symbolNamed(moduleFile, local);
    if (binding !== undefined && other === undefined && fqn === undefined) {
      return this.follow(moduleFile, binding, ref, definitions, hops);
    }
    const isSole = definitions.symbolsNamed?.(moduleFile, local).length === 1;
    return binding === undefined && fqn !== undefined && isSole
      ? this.definedIn(moduleFile, fqn, ref)
      : unresolved(ref, this.id, 'no-definition');
  }

  private resolveName(
    moduleFile: WorkspacePath,
    name: string,
    ref: RefSite,
    definitions: DefinitionLookup,
    hops: number,
  ): Resolution {
    const table = definitions.moduleExports?.(moduleFile);
    if (table?.commonJs === true) {
      return this.resolveCommonJs(moduleFile, name, table.entries, ref, definitions, hops);
    }
    const bindings = definitions.importBindings(moduleFile);

    const entries = table?.entries.filter((entry) => entry.name === name) ?? [];
    const [firstEntry] = entries;
    if (firstEntry !== undefined) {
      const local = firstEntry.local;
      if (local === undefined || entries.some((entry) => entry.local !== local)) {
        return unresolved(ref, this.id, 'no-definition');
      }
      const isImport = this.plainLocals(moduleFile, local, definitions).length > 0;
      return isImport || definitions.definerExported?.(moduleFile, local) === true
        ? this.localAnswer(moduleFile, local, ref, definitions, hops)
        : unresolved(ref, this.id, 'no-definition');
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
        const found = findModule(moduleFile, binding.module, definitions, this.tsProject);
        if (found.kind !== 'found') return unresolved(ref, this.id, 'no-definition');
        const answer = exportsName(
          found.file,
          name,
          definitions,
          this.tsProject,
          new Set([moduleFile]),
        );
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
