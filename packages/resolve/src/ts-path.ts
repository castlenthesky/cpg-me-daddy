// The headless TypeScript resolver (U6c.1-ts part 2, controller decisions 205 and 206; non-relative
// specifiers U6c.1-ts-config part 2, sprint 87, decision 214; call and base sites U6c.2-ts, sprint
// 88b, decisions 233 and 234). Like python-path it reads only the DefinitionLookup and the
// configuration its options carry as data: no file.
// Here are the Resolver itself and the order in which the rules are asked. The rules are in ts-path/, each
// specified above the code that follows it. None of those modules imports this file.
import type { WorkspacePath } from '@cpg/model';
import type {
  DefinitionLookup,
  ModuleQuestion,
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
import { resolved, typeDeclBase } from './ts-path/answers';
import {
  externalRoot,
  externalRootAnswer,
  guardCallsHold,
  prototypeAnswer,
  withArgs,
} from './ts-path/builtins';
import { resolveCallResult } from './ts-path/call-result';
import { classMemberAnswer, inheritedMembers, ownMethodHidden } from './ts-path/class-members';
import { type Answers, type Resolving, RESOLVER_ID } from './ts-path/context';
import { findModule } from './ts-path/find-module';
import { resolveBinding } from './ts-path/module-names';
import { namedAnswer, resolveOneName, resolveTwoNames } from './ts-path/names';
import { objectAnswer, objectMember } from './ts-path/objects';
import { isLookedAtFile } from './ts-path/specifier';
import { resolveTypedReceiver, typedAnswer } from './ts-path/typed';
import type { BatchContext, SiteAnswer } from './ts-path/walk';
import type { TsPathOptions, TsProjectConfig } from './ts-project';
import { answerOfUse, asCall } from './uses';

const ANSWERS: Answers = { objectAnswer, classMemberAnswer, inheritedMembers, typedAnswer };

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
 * `no-definition`; a `call` or `base` site: REFERENCE (`resolveReference`). Diagnostics:
 * `{ resolverId: 'ts-path', filePath, siteCount: refs.length, backend: 'ready', degraded: false,
 * elapsedMs: 0, timedOutSites: 0 }`.
 *
 * `new TsPathResolver(options)`: `options.tsProject` is the workspace's TypeScript configuration
 * (TsProjectConfig, controller decision 214), read as data; without it every non-relative specifier
 * is BARE.
 *
 * The rules, and where each is specified and followed (ts-path/ but for the first line):
 * - REFERENCE, the order of the rules for a `call` or `base` site, and rules 1 to 5 and 5a:
 *   `resolveReference` in this file;
 * - what a specifier names: FIND in find-module.ts; PACKAGE, ENTRY, TARGET, REDIRECT and SOURCE in
 *   packages.ts; AT, RELATIVE and FILE in specifier.ts;
 * - what an import binding names: binding B, FOLLOW, NAME N IN M, COMMONJS, WHOLE M and `module` in
 *   module-names.ts; EXPORTS in bindings.ts;
 * - what a name names: rules 6 and 7 and find-D in names.ts; rule 8 in answers.ts;
 * - rule 5b in typed.ts, its `this` and `super` forms, the INSTANCE PROPERTY and MAY NARROW in
 *   class-members.ts, FIELD VALUES in fields.ts, and what a constructor is given in objects.ts;
 * - rule 5c, the EXTERNAL ROOT and AUGMENTATION in builtins.ts; the ECMAScript globals in globals.ts;
 * - rule 5d in call-result.ts; rule 5e in objects.ts, and what calls copy in copies.ts.
 */
export class TsPathResolver implements Resolver {
  readonly id = RESOLVER_ID;
  readonly precision = 'syntactic';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    kinds: ['call', 'import', 'base', 'reference'],
    host: 'headless',
    maxConcurrentFiles: Number.POSITIVE_INFINITY,
  };

  private definitions: DefinitionLookup | undefined;
  private readonly tsProject: TsProjectConfig | undefined;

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
    const resolving: Resolving = {
      definitions,
      project: this.tsProject,
      answers: ANSWERS,
      builtinOrigins: new WeakMap(),
      typeNamespaces: new WeakMap(),
    };
    const batch: BatchContext = {
      sitesById: new Map(refs.map((ref) => [ref.id, ref])),
      memo: new Map(),
      active: new Set(),
    };
    const resolutions = refs.map((ref) => answerSite(resolving, batch, filePath, ref).resolution);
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
}

/**
 * REAL (BMO-229 R1c): this batch's answer for `ref`, memoized by site id so a site rule 5d reads
 * during another site's answer is answered once, with the same object. `hops` is 0 for a site 5d
 * does not answer. A site met again while its own answer is being computed is `receiver-unknown`.
 */
function answerSite(
  ctx: Resolving,
  batch: BatchContext,
  filePath: WorkspacePath,
  ref: RefSite,
): SiteAnswer {
  const known = batch.memo.get(ref.id);
  if (known !== undefined) return known;
  if (batch.active.has(ref.id)) {
    return { resolution: unresolved(ref, RESOLVER_ID, 'receiver-unknown'), hops: 0 };
  }
  batch.active.add(ref.id);
  const first = computeSite(ctx, batch, filePath, asCall(ref));
  const { resolution, hops } = jsdocAnswer(ctx, batch, filePath, ref, first) ?? first;
  const answer = { resolution: answerOfUse(ref, resolution, ctx.definitions), hops };
  batch.active.delete(ref.id);
  batch.memo.set(ref.id, answer);
  return answer;
}

/**
 * REAL (issue 125): the answer that the JSDoc types of a JavaScript file give `ref` (`RefSite.jsdocReceiver`), by the
 * rules for the same receiver in TypeScript, when what its values tell gave `first`, no target. Undefined when the
 * types give none either.
 */
function jsdocAnswer(
  ctx: Resolving,
  batch: BatchContext,
  filePath: WorkspacePath,
  ref: RefSite,
  first: SiteAnswer,
): SiteAnswer | undefined {
  const { reason } = first.resolution;
  const isUntold = reason === 'receiver-unknown' || reason === 'no-definition';
  if (!isUntold || ref.jsdocReceiver === undefined) return undefined;
  const { jsdocReceiver, ...site } = ref;
  const { narrowed, ...receiver } = jsdocReceiver;
  if (narrowed === true) return undefined;
  const answer = computeSite(
    ctx,
    batch,
    filePath,
    asCall({ ...withoutReceiver(site), ...receiver }),
  );
  return answer.resolution.status === 'unresolved' ? undefined : answer;
}

/** `ref` with nothing its code says of its receiver but its names. */
function withoutReceiver(ref: RefSite): RefSite {
  const {
    thisMethod: _thisMethod,
    thisMethodOpen: _thisMethodOpen,
    receiverObject: _receiverObject,
    receiverType: _receiverType,
    receiverTypes: _receiverTypes,
    receiverStatic: _receiverStatic,
    beforeCopies: _beforeCopies,
    receiverBuiltin: _receiverBuiltin,
    receiverPath: _receiverPath,
    receiverOpen: _receiverOpen,
    ...site
  } = ref;
  return site;
}

function computeSite(
  ctx: Resolving,
  batch: BatchContext,
  filePath: WorkspacePath,
  ref: RefSite,
): SiteAnswer {
  const innerId = receiverCallOf(ref);
  if (innerId === undefined) return { resolution: resolveSite(ctx, filePath, ref), hops: 0 };
  const innerSite = batch.sitesById.get(innerId);
  if (innerSite === undefined) {
    return { resolution: unresolved(ref, RESOLVER_ID, 'receiver-unknown'), hops: 0 };
  }
  const inner = answerSite(ctx, batch, filePath, innerSite);
  return resolveCallResult(ctx, filePath, ref, innerSite, inner);
}

/** The `receiverCall` of a site in one of rule 5d's shapes; undefined for any other site. */
function receiverCallOf(ref: RefSite): string | undefined {
  if (ref.kind !== 'call' || ref.receiverBuiltin !== undefined || ref.receiverType !== undefined) {
    return undefined;
  }
  const { receiverCall, nameParts } = ref;
  const shaped =
    ref.receiverPath !== undefined
      ? nameParts.length >= 1
      : ref.computedReceiver === true
        ? nameParts.length === 1
        : nameParts.length === 2;
  return shaped ? receiverCall : undefined;
}

function resolveSite(ctx: Resolving, filePath: WorkspacePath, ref: RefSite): Resolution {
  if (ref.kind === 'call' || ref.kind === 'base') return resolveReference(ctx, filePath, ref);
  if (ref.kind !== 'import') return unresolved(ref, RESOLVER_ID, 'no-resolver');
  const binding = ref.importBinding;
  if (binding === undefined) return unresolved(ref, RESOLVER_ID, 'no-definition');
  return resolveBinding(ctx, filePath, ref, binding, 0);
}

/**
 * REAL: REFERENCE for a `call` or `base` site. Rules 5e (a `call` carrying
 * `receiverObject`) and 5c (one carrying `receiverBuiltin`) answer before rule 1, in that order, and
 * their answers are final.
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
 * 5. More than two name parts: a `call` site whose first name part is an EXTERNAL ROOT in F (builtins.ts;
 *    BMO-229 R1g, controller decision 418): `external`, no target, confidence 0.6, reason
 *    `external-root` (`process.env.X.split`, `z.coerce.number`). Else unresolved `receiver-unknown`.
 * No `call` or `base` answer carries `module`. Rule 5a is below; the class doc lists where the others are.
 */
function resolveReference(ctx: Resolving, filePath: WorkspacePath, ref: RefSite): Resolution {
  const ofReceiver = receiverAnswer(ctx, filePath, ref);
  if (ofReceiver !== undefined) return ofReceiver;
  if (ref.computedReceiver === true) return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const parts = ref.nameParts;
  const [head, member] = parts;
  if (head === undefined) return unresolved(ref, RESOLVER_ID, 'no-definition');
  if (parts.length === 1 && head === 'super') {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  if (ref.boundLocally === true) return localAnswer(ctx, filePath, ref);
  if (parts.length > 2) {
    return ref.kind === 'call' && externalRoot(ctx, filePath, head)
      ? externalRootAnswer(ctx, ref)
      : namedAnswer(ctx, { ref }, filePath, parts.join('.'));
  }
  if (ref.kind === 'call' && head === 'this' && member !== undefined) {
    const { thisMethod } = ref;
    if (thisMethod !== undefined) return ownMethodAnswer(ctx, filePath, ref, thisMethod);
  }
  const answer =
    member === undefined
      ? resolveOneName(ctx, filePath, head, ref)
      : resolveTwoNames(ctx, filePath, head, member, ref);
  return typeDeclBase(ref, answer);
}

/** What the extractor's word on the receiver decides, asked before rule 1; undefined when it does not. */
function receiverAnswer(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
): Resolution | undefined {
  if (!guardCallsHold(ctx, filePath, ref)) {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  if (ref.kind === 'call' && ref.receiverObject !== undefined) {
    return objectMember(ctx, ref, ref.receiverObject);
  }
  if (ref.kind === 'call' && ref.receiverBuiltin !== undefined) {
    const answer = prototypeAnswer(ctx, ref, ref.receiverBuiltin);
    return withArgs(ctx, answer, ref.receiverTypeArgs, filePath);
  }
  return ref.thisMethod === undefined
    ? resolveTypedReceiver(ctx, filePath, ref)
    : ownMethodHidden(ctx, ref);
}

/** Rule 4. */
function localAnswer(ctx: Resolving, filePath: WorkspacePath, ref: RefSite): Resolution {
  const { localFunction: local } = ref;
  const isOneName = ref.nameParts.length === 1;
  if (ref.kind === 'call' && isOneName && local !== undefined && ctx.definitions.hasSymbol(local)) {
    return resolved(ref, { fqn: local, filePath }, 0.9);
  }
  return unresolved(ref, RESOLVER_ID, isOneName ? 'no-definition' : 'receiver-unknown');
}

/**
 * 5a. A `call` site whose name parts are `this` and one more (`this.m()`, `this.#m()`) and that
 *    carries `thisMethod` (the extractor's: the enclosing class's own method or class field;
 *    controller decision 334, citing 233: `this` is lexical, so this is not receiver typing). When it
 *    carries `receiverType` C too (BMO-174: an open instance method of a class C with an `extends`)
 *    and an instance property of C's bases HIDES N (`instanceProperty`): what that property answers. Else `resolved`, target
 *    `{ fqn: thisMethod, filePath: F }`, confidence 0.9 for a final `#` or
 *    `private` method, 0.8 when the site carries `thisMethodOpen` (decision 420: an overridable
 *    method or a field, a declaration rather than a body certain to run), when
 *    `hasSymbol(thisMethod)`; else unresolved `receiver-unknown`. An inherited one carries
 *    `receiverType` alone (rule 5b). Without either (a `this` a function rebinds, a `this`
 *    parameter), and on any other site, rule 7 answers (`this` is receiver-unknown there). Sound for
 *    code that type-checks; RefSite.thisMethod lists the known limits.
 */
function ownMethodAnswer(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
  thisMethod: string,
): Resolution {
  if (!ctx.definitions.hasSymbol(thisMethod)) {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  // Decision 420: an open answer is a declaration, as rule 5b's typed answers are.
  return resolved(ref, { fqn: thisMethod, filePath }, ref.thisMethodOpen === true ? 0.8 : 0.9);
}
