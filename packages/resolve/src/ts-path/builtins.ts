// The answers outside the workspace: the ECMAScript built-ins (rules 5b, 5c, 6 and 7), external and host
// roots (rules 5, 5d and 7), and AUGMENTATION, which turns some of them down.
import type { WorkspacePath } from '@cpg/model';
import type { LookupTypeArgument, RefSite, Resolution } from '../contract';
import { ES_PROTOTYPE_MEMBERS } from '../es-prototypes';
import { unresolved } from '../resolution';
import { importBindsName, plainLocals } from './bindings';
import { type Resolving, RESOLVER_ID } from './context';
import { findModule } from './find-module';
import { HOST_GLOBAL_ROOTS } from './globals';

/**
 * Rules 5b (ii) and 5c: N is the site's last name part. `external` builtin when N is in `key`'s
 * set, else unresolved `receiver-unknown`. Always an answer, so a later rule never runs.
 *
 * 5c. Checked before rule 1 and before rule 4 (BMO-229 R1-lib, controller decisions 378, 379, 394
 *    and 406): a `call` site carrying `receiverBuiltin` K. With N its last name part: `external`, no
 *    target, confidence 0.6, reason `builtin` when N is in K's set of ES_PROTOTYPE_MEMBERS, else
 *    unresolved `receiver-unknown`. The answer is final: `computedReceiver` and `boundLocally` do
 *    not refuse it, and a later rule never answers the site (a two-part `JSON.parse` carrying
 *    `receiverBuiltin` String is `receiver-unknown`, not rule 7's builtin).
 */
export function prototypeAnswer(ctx: Resolving, ref: RefSite, key: string): Resolution {
  const name = ref.nameParts[ref.nameParts.length - 1];
  if (name !== undefined && ES_PROTOTYPE_MEMBERS.get(key)?.has(name) === true) {
    return originOf(ctx, builtinAnswer(ctx, ref), key, false);
  }
  return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
}

/** Decision 529: remember which table entry an `external` builtin answer came from. */
export function originOf(
  ctx: Resolving,
  answer: Resolution,
  key: string,
  isStatic: boolean,
): Resolution {
  if (answer.status === 'external') ctx.builtinOrigins.set(answer, { key, static: isStatic });
  return answer;
}

/**
 * Decision 533: a built-in answer keeps the type arguments the source writes for its key, read in
 * `file`. Callers pass them only for a receiver reached with no path, whose key is the one written.
 */
export function withArgs(
  ctx: Resolving,
  answer: Resolution,
  args: readonly LookupTypeArgument[] | undefined,
  file: WorkspacePath,
): Resolution {
  const origin = ctx.builtinOrigins.get(answer);
  if (origin !== undefined && args !== undefined) {
    ctx.builtinOrigins.set(answer, { ...origin, args, argsFile: file });
  }
  return answer;
}

/**
 * REAL (BMO-229 R1g, controller decision 418): `name` is an EXTERNAL ROOT in `filePath`. No definer
 * of it, and either its one PLAIN binding (any form) finds an EXTERNAL module, whose declarations
 * cannot name workspace types, or nothing in the file binds it and it is a host global root.
 *
 * X is an EXTERNAL ROOT in F when `symbolNamed(F, X)` is undefined and either the PLAIN elements
 * of `importBindings(F)` with `local` X are exactly one binding B, of any form, and FIND(F,
 * B.module) is EXTERNAL (an external package's declarations cannot name workspace types, unless
 * the workspace augments them: AUGMENTATION below), or no element without a `reexport` mark has
 * `local` X and X is in HOST_GLOBAL_ROOTS.
 */
export function externalRoot(ctx: Resolving, filePath: WorkspacePath, name: string): boolean {
  const { definitions } = ctx;
  if (definitions.symbolNamed(filePath, name) !== undefined) return false;
  const [only, extra] = plainLocals(filePath, name, definitions);
  if (only === undefined) return hostRoot(ctx, filePath, name);
  if (extra !== undefined) return false;
  return findModule(filePath, only.module, definitions, ctx.project).kind === 'external';
}

/** R1g: `name` is in HOST_GLOBAL_ROOTS and nothing in `filePath` binds or defines it. */
export function hostRoot(ctx: Resolving, filePath: WorkspacePath, name: string): boolean {
  const { definitions } = ctx;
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
export function guardCallsHold(ctx: Resolving, filePath: WorkspacePath, ref: RefSite): boolean {
  const { definitions } = ctx;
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
export function externalRootAnswer(ctx: Resolving, ref: RefSite): Resolution {
  const { definitions } = ctx;
  const a = definitions.augmented?.(ref.nameParts[ref.nameParts.length - 1] ?? '');
  if (a !== undefined && (a.named || a.carried)) {
    return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  }
  return {
    refId: ref.id,
    status: 'external',
    resolvedBy: RESOLVER_ID,
    confidence: 0.6,
    reason: 'external-root',
  };
}

/**
 * BMO-237: an ES built-in answer (`external`, reason `builtin`). A `call` site whose member name N
 * the workspace's augmentation blocks name or merge (DefinitionLookup.augmented's `named` or
 * `merged`) answers `receiver-unknown` instead; `carried` alone never refuses. A `base` site is
 * unchanged.
 *
 * AUGMENTATION (BMO-237, controller decisions 423, 427 and 428, amending PR 110's decision 418): a
 * workspace `declare module 'x' { .. }`, `declare global { .. }` or global script (a source `.d.ts`
 * included) adds to an external module's, a host interface's or the ES lib's declarations, so tsc
 * can answer a call the rules call external with a workspace declaration. For a `call` site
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
 */
export function builtinAnswer(ctx: Resolving, ref: RefSite): Resolution {
  const { definitions } = ctx;
  if (ref.kind === 'call') {
    const a = definitions.augmented?.(ref.nameParts[ref.nameParts.length - 1] ?? '');
    if (a !== undefined && (a.named || a.merged)) {
      return unresolved(ref, RESOLVER_ID, 'receiver-unknown');
    }
  }
  return externalAnswer(ref, true);
}

/** An import's external answer: no target, confidence 0.6, reason `builtin` when builtin. */
export function externalAnswer(ref: RefSite, builtin: boolean): Resolution {
  return {
    refId: ref.id,
    status: 'external',
    resolvedBy: RESOLVER_ID,
    confidence: 0.6,
    ...(builtin ? { reason: 'builtin' as const } : {}),
  };
}
