// What a name written in a file names: rule 6 (`N`), rule 7 (`NS.N`), rule 5b's find-D, and the names an
// entry of another file is written with.
import { makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type { RefSite, Resolution } from '../contract';
import { unresolved } from '../resolution';
import { readAnswer, resolved } from './answers';
import { isDefaultWhole, plainLocals } from './bindings';
import {
  builtinAnswer,
  externalAnswer,
  externalRoot,
  externalRootAnswer,
  originOf,
} from './builtins';
import { type Declared, type Resolving, RESOLVER_ID } from './context';
import { findModule } from './find-module';
import {
  ES_GLOBAL_CONSTRUCTORS,
  ES_GLOBAL_FUNCTIONS,
  ES_STATIC_MEMBERS,
  INTL_CONSTRUCTORS,
} from './globals';
import { namespaceSymbol, resolveBinding, resolveName } from './module-names';
import { type FindResult, isJavaScriptFile } from './specifier';
import type { Walk } from './walk';

/**
 * REFERENCE rule 6: one name part, the file's own definer or its one plain binding.
 *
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
 *      answer for B, `resolveBinding`; WHOLE M for a whole-module one). A `resolved`: `resolved`, A's target,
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
 */
export function resolveOneName(
  ctx: Resolving,
  filePath: WorkspacePath,
  name: string,
  ref: RefSite,
): Resolution {
  const { definitions } = ctx;
  const defined = definitions.symbolNamed(filePath, name);
  const plain = plainLocals(filePath, name, definitions);
  if (defined !== undefined) {
    const named = definitions.symbolsNamed?.(filePath, name);
    const sole = named !== undefined && named.length === 1 && named[0] === defined;
    if (plain.length === 0 && sole) {
      return resolved(ref, { fqn: defined, filePath }, 0.9);
    }
    return unresolved(ref, RESOLVER_ID, 'no-definition');
  }
  const [only, extra] = plain;
  if (only !== undefined && extra === undefined) {
    return readAnswer(ref, resolveBinding(ctx, filePath, ref, only, 0));
  }
  const isGlobal =
    ES_GLOBAL_CONSTRUCTORS.has(name) || (ref.kind === 'call' && ES_GLOBAL_FUNCTIONS.has(name));
  if (only === undefined && isGlobal) return builtinAnswer(ctx, ref);
  return unresolved(ref, RESOLVER_ID, 'no-definition');
}

/**
 * REFERENCE rule 7: `NS.N` through one whole-module binding of NS.
 *
 * 7. Two name parts NS and N: when `symbolNamed(F, NS)` is undefined and the PLAIN elements of
 *    `importBindings(F)` whose `local` is NS are exactly one binding B with no `imported` (`import *
 *    as NS from`, `import NS = require(..)`: a whole-module binding, so `NS.N` is N as B's module
 *    exports it; a module binding, never a receiver's type), or whose `imported` is `default` and
 *    whose module FIND finds is a `commonJs` one whose entries `default`, if any, hold what its
 *    entries `export=` do (Node binds its whole `module.exports`; decision 518), FIND(F, B.module):
 *    - EXTERNAL: `external`, no target, confidence 0.6, reason `builtin` when builtin (an import's);
 *    - BARE, NON-CODE or not found: unresolved `no-definition`;
 *    - found M: A = NAME N IN M at hop 0 (`resolveName`), then as A in rule 6.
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
 *    Otherwise (a definer named NS, an import that names no class, no binding or several, `this`,
 *    `super`, a global's unlisted member): unresolved `receiver-unknown`.
 */
export function resolveTwoNames(
  ctx: Resolving,
  filePath: WorkspacePath,
  namespace: string,
  name: string,
  ref: RefSite,
): Resolution {
  const { definitions } = ctx;
  const plain = plainLocals(filePath, namespace, definitions);
  const [only, extra] = plain;
  const defined = definitions.symbolNamed(filePath, namespace) !== undefined;
  if (!defined && only === undefined) {
    const ofGlobal = globalMember(ctx, namespace, name, ref);
    if (ofGlobal !== undefined) return ofGlobal;
  }
  if (
    ref.kind === 'call' &&
    (only === undefined || only.imported !== undefined) &&
    externalRoot(ctx, filePath, namespace)
  ) {
    return externalRootAnswer(ctx, ref);
  }
  const unknown = unresolved(ref, RESOLVER_ID, 'receiver-unknown');
  const inNamespace = (): Resolution =>
    readNamespace(ctx, filePath, [namespace, name], ref) ?? unknown;
  if (defined || only === undefined || extra !== undefined) return inNamespace();
  if (only.imported !== undefined && only.imported !== 'default') {
    return importedStatic(ctx, filePath, namespace, name, ref) ?? inNamespace();
  }
  const found = findModule(filePath, only.module, definitions, ctx.project);
  if (only.imported === 'default' && !isWholeByDefault(ctx, found)) {
    return importedStatic(ctx, filePath, namespace, name, ref) ?? inNamespace();
  }
  if (found.kind === 'external') return externalAnswer(ref, found.builtin);
  if (found.kind !== 'found') return unresolved(ref, RESOLVER_ID, 'no-definition');
  return readAnswer(ref, resolveName(ctx, found.file, name, ref, 0));
}

/**
 * What `parts` names when it begins with a namespace of the workspace (loop 13, sprint 13Y): `A.B.f` of the file
 * itself, of the file an import of `A` names, or `NS.A.B.f` of a module's; and `A.Q.s`, a static member of the
 * class Q it holds. Undefined when no namespace holds it, or when it is another file's and that keeps it. Only a
 * type (`isType`) is read from a namespace of types alone: no code runs what it holds.
 */
function readNamespace(
  ctx: Resolving,
  filePath: WorkspacePath,
  parts: readonly string[],
  ref: RefSite,
  isType = false,
): Resolution | undefined {
  const { definitions } = ctx;
  for (let count = 1; count < Math.min(parts.length, 3); count++) {
    const names = parts.slice(0, count);
    const owner =
      findNamed(ctx, filePath, ref, names.join('.'), '') ??
      (isType ? typeNamespaceOf(ctx, filePath, names, ref) : undefined);
    const file = owner?.filePath;
    if (owner === undefined || file === undefined) continue;
    const moduleFqn = makeSymbolFqn({ form: 'local', path: file, descriptors: [] });
    const nameIn = (fqn: string): string =>
      fqn
        .slice(moduleFqn.length)
        .replaceAll('`', '')
        .replace(/(?:\(\))?[.#/]$/, '');
    const held = (path: string): string | undefined => {
      const [fqn, other] = definitions.symbolsNamed?.(file, path) ?? [];
      const isSeen = file === filePath || definitions.definerExported?.(file, path) === true;
      // Its SYMBOL tells what a namespace holds (`A/f().`) from what code stores (`A.f().`), and may store again.
      return other === undefined && isSeen && fqn !== undefined && nameIn(fqn) === path
        ? fqn
        : undefined;
    };
    const around = [nameIn(owner.fqn), ...parts.slice(count, -1)].join('/');
    const last = parts.at(-1) ?? '';
    const fqn = held(`${around}/${last}`);
    if (fqn !== undefined) return resolved(ref, { fqn, filePath: file }, 0.9);
    const type = held(around);
    const isClass =
      type?.endsWith('#') === true && definitions.typeMembers?.(type, '*').length === 0;
    if (type !== undefined && isClass)
      return ctx.answers.classMemberAnswer(ctx, ref, type, last, true);
  }
  return undefined;
}

/**
 * The namespace that `names` names where it is no one definer's name: A of the file itself or of the one an import
 * names, or NS.A. One of types alone has none; what it holds has (loop 13 decision 643).
 */
function typeNamespaceOf(
  ctx: Resolving,
  filePath: WorkspacePath,
  [head = '', member]: readonly string[],
  ref: RefSite,
): Declared | undefined {
  const { definitions } = ctx;
  const [only, extra] = plainLocals(filePath, head, definitions);
  if (extra !== undefined) return undefined;
  if (only === undefined) return member === undefined ? namespaceSymbol(filePath, head) : undefined;
  if (member === undefined) {
    return ctx.typeNamespaces.get(resolveBinding(ctx, filePath, ref, only, 0));
  }
  const found = findModule(filePath, only.module, definitions, ctx.project);
  return found.kind === 'found' && only.imported === undefined
    ? ctx.typeNamespaces.get(resolveName(ctx, found.file, member, ref, 0))
    : undefined;
}

/** Rule 7 where nothing in the file binds or defines `namespace`: a member of an ECMAScript global. */
function globalMember(
  ctx: Resolving,
  namespace: string,
  name: string,
  ref: RefSite,
): Resolution | undefined {
  if (ref.kind === 'call') {
    return ES_STATIC_MEMBERS.get(namespace)?.has(name) === true
      ? originOf(ctx, builtinAnswer(ctx, ref), namespace, true)
      : undefined;
  }
  return namespace === 'Intl' && INTL_CONSTRUCTORS.has(name) ? builtinAnswer(ctx, ref) : undefined;
}

/** Whether a default import of the module `found` is the whole of it: only when that is a CommonJS one. */
function isWholeByDefault({ definitions }: Resolving, found: FindResult): boolean {
  const table = found.kind === 'found' ? definitions.moduleExports?.(found.file) : undefined;
  return table?.commonJs === true && isDefaultWhole(table.entries);
}

/**
 * REAL (BMO-229 R1a, R1d): rule 5b's find-D for type name `name` written in `filePath`: the file's
 * one TYPE_DECL definer, or its one plain import binding resolved to one; else `undefined`.
 *
 * The JavaScript forms (BMO-268, controller decision 520):
 * - find-D also reads T ending `#` as that fqn, declared in F, and T `NS.X` as the class rule 7
 *   answers for NS and X;
 *
 * In a TypeScript file (loop 13 decision 643) T `A.B.Q` is what a namespace holds: NS.Q of an `import * as NS`,
 * or the Q of a namespace. A dotted name whose head is any other value names no type.
 */
export function findDeclared(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
  name: string,
  suffix?: Suffix,
): Declared | undefined {
  const parts = name.split('.');
  const [head = ''] = parts;
  const isPlain = parts.length === 1 || name.endsWith('#') || isJavaScriptFile(filePath);
  const [only] = plainLocals(filePath, head, ctx.definitions);
  const isOfModule = parts.length === 2 && only !== undefined && only.imported === undefined;
  if (isPlain || isOfModule) return findNamed(ctx, filePath, ref, name, suffix);
  const target = readNamespace(ctx, filePath, parts, ref, true)?.target;
  return target?.fqn.endsWith(suffix ?? '#') === true ? target : undefined;
}

type Suffix = '#' | '().' | '.' | '';

/** What `name`, dotted or not, names in `filePath`, when its SYMBOL ends `suffix`. */
function findNamed(
  ctx: Resolving,
  filePath: WorkspacePath,
  ref: RefSite,
  name: string,
  suffix: Suffix = '#',
): Declared | undefined {
  const { definitions } = ctx;
  if (name.endsWith('#')) return suffix === '#' ? { fqn: name, filePath } : undefined;
  const [namespace = '', member, ...more] = name.split('.');
  if (member !== undefined) {
    const answer =
      more.length === 0
        ? resolveTwoNames(ctx, filePath, namespace, member, ref)
        : readNamespace(ctx, filePath, name.split('.'), ref);
    return answer?.target?.fqn.endsWith(suffix) === true ? answer.target : undefined;
  }
  const defined = definitions.symbolNamed(filePath, name);
  const plain = plainLocals(filePath, name, definitions);
  if (defined !== undefined) {
    const named = definitions.symbolsNamed?.(filePath, name);
    const sole = named !== undefined && named.length === 1 && named[0] === defined;
    return defined.endsWith(suffix) && sole && plain.length === 0
      ? { fqn: defined, filePath }
      : undefined;
  }
  const [only, extra] = plain;
  if (only === undefined || extra !== undefined) return undefined;
  const imported = resolveBinding(ctx, filePath, ref, only, 0);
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

/**
 * REAL (BMO-269, controller decision 522): what `owner.name()` calls when the import `owner` (`C`, or
 * `NS.C`) is a class: its static member, as rule 5e answers it in the class's own file. Undefined when
 * it is none, or when that file gives the class's name another value.
 *
 * Then (BMO-269, controller decision 522) a `call` site whose NS is one named import, or one default
 * import of a module that is no CommonJS one, and names a class C (found as rule 5b finds a type):
 * rule 5e's answer for C's own members, confidence 0.8; unresolved `receiver-unknown` when
 * `typeMembers(C, '*')` holds an entry (C's file gives the name another value). So for three name parts
 * NS, C and N, with NS a whole-module binding. Known limit: a write to `C.N` in a third file.
 */
function importedStatic(
  ctx: Resolving,
  filePath: WorkspacePath,
  owner: string,
  name: string,
  ref: RefSite,
): Resolution | undefined {
  const { definitions } = ctx;
  const found = findNamed(ctx, filePath, ref, owner);
  if (found === undefined) {
    return namedObject(ctx, { ref }, filePath, `${owner}.${name}`);
  }
  const isRebound = (definitions.typeMembers?.(found.fqn, '*') ?? []).length > 0;
  if (isRebound) return undefined;
  const held = ctx.answers.classMemberAnswer(ctx, ref, found.fqn, name, true);
  // An enum's own names are no functions; its namespace's may be.
  return held.status === 'unresolved'
    ? (readNamespace(ctx, filePath, [...owner.split('.'), name], ref) ?? held)
    : held;
}

/** What a call of `text`, names written in `filePath`, runs. */
export function namedAnswer(
  ctx: Resolving,
  walk: Walk,
  filePath: WorkspacePath,
  text: string,
): Resolution {
  const { ref } = walk;
  const [head = '', name, ...more] = text.split('.');
  if (name === undefined) {
    return readAnswer(ref, resolveOneName(ctx, filePath, head, ref));
  }
  const [owner, member] = more.length === 1 ? [`${head}.${name}`, more[0] ?? ''] : [head, name];
  const held = more.length < 2 ? importedStatic(ctx, filePath, owner, member, ref) : undefined;
  if (held !== undefined) return held;
  return more.length === 0
    ? resolveTwoNames(ctx, filePath, head, name, ref)
    : (namedObject(ctx, walk, filePath, text) ??
        readNamespace(ctx, filePath, text.split('.'), ref) ??
        unresolved(ref, RESOLVER_ID, 'receiver-unknown'));
}

/**
 * The same when `o` or `NS.o`, which `text` begins with, is an OBJECT that tells the next name.
 *
 * - Rule 7's `o.N()` and `NS.o.N()`, and the same with more names before N, o an object its file exports:
 *   O's own entries answer.
 */
function namedObject(
  ctx: Resolving,
  walk: Walk,
  filePath: WorkspacePath,
  text: string,
): Resolution | undefined {
  const { definitions } = ctx;
  const { ref } = walk;
  const parts = text.split('.');
  for (let count = 1; count < parts.length; count++) {
    const name = parts.slice(0, count).join('.');
    const owner = findNamed(ctx, filePath, ref, name, '.')?.fqn ?? '';
    const held = definitions.typeMembers?.(owner, parts[count] ?? '') ?? [];
    // A call may have copied the name onto it.
    const copied = (definitions.typeMembers?.(owner, '*') ?? []).filter((m) => m.by !== undefined);
    if ([...held, ...copied].some((m) => m.static)) {
      return ctx.answers.objectAnswer(ctx, walk, owner, parts.slice(count));
    }
  }
  return undefined;
}
