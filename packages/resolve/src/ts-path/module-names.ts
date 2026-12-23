// What an import binding and a module's name answer: a binding read from its file, FOLLOW, NAME N IN M, and
// the same for a CommonJS module.
import { makeSymbolFqn, type WorkspacePath } from '@cpg/model';
import type { ImportBindingRef, ModuleExport, RefSite, Resolution } from '../contract';
import { unresolved } from '../resolution';
import { memberAnswer, oneOf, resolved, severalAnswer } from './answers';
import {
  exportsName,
  isReexportBinding,
  isStarBinding,
  MAX_REEXPORT_HOPS,
  plainLocals,
  WHOLE_MODULE,
} from './bindings';
import { externalAnswer } from './builtins';
import { type Declared, type Resolving, RESOLVER_ID } from './context';
import { findModule } from './find-module';
import { heldByClass } from './members';

/**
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
 * `module` (controller decisions 148, 155, 205(d)): an `unresolved` answer whose own binding (h = 0)
 * found its module M carries `module: M`, whatever its reason, through every FOLLOW and star; a
 * `resolved` answer, an answer whose own binding found no module (BARE, NON-CODE, EXTERNAL, not
 * found), and a site with no `importBinding` carry none.
 */
export function resolveBinding(
  ctx: Resolving,
  fromFile: WorkspacePath,
  ref: RefSite,
  binding: ImportBindingRef,
  hops: number,
): Resolution {
  const { definitions } = ctx;
  const found = findModule(fromFile, binding.module, definitions, ctx.project);
  if (found.kind === 'external') return externalAnswer(ref, found.builtin);
  if (found.kind === 'bare' || found.kind === 'non-code') {
    return unresolved(ref, RESOLVER_ID, hops === 0 ? 'no-resolver' : 'no-definition');
  }
  if (found.kind === 'not-found') {
    return unresolved(ref, RESOLVER_ID, 'module-not-found');
  }
  const moduleFile = found.file;
  let answer: Resolution;
  if (binding.imported === '*') {
    answer = unresolved(ref, RESOLVER_ID, 'wildcard');
  } else if (binding.imported === undefined) {
    // An import names the module; a call or a base of the same name runs what the module is.
    answer =
      ref.kind === 'import'
        ? unresolved(ref, RESOLVER_ID, 'module-binding')
        : wholeModule(ctx, moduleFile, ref, hops);
  } else {
    answer = resolveName(ctx, moduleFile, binding.imported, ref, hops);
  }
  if (hops !== 0 || answer.status !== 'unresolved') return answer;
  const own = { ...answer, module: moduleFile };
  const namespace = ctx.typeNamespaces.get(answer);
  if (namespace !== undefined) ctx.typeNamespaces.set(own, namespace);
  return own;
}

/**
 * FOLLOW binding B' read from M at h: unresolved `reexport-depth` when h is 5, else B' read from M
 * at h + 1 (for the original ref).
 */
function follow(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  binding: ImportBindingRef,
  ref: RefSite,
  hops: number,
): Resolution {
  if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, RESOLVER_ID, 'reexport-depth');
  return resolveBinding(ctx, moduleFile, ref, binding, hops + 1);
}

/**
 * What a call of the whole of M runs: its `module.exports`; an ES module is no function.
 *
 * WHOLE M: ONE OF the entries `export=` of a `commonJs` T; none: unresolved `module-binding`.
 */
function wholeModule(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  ref: RefSite,
  hops: number,
): Resolution {
  const { definitions } = ctx;
  const wholes = (definitions.moduleExports?.(moduleFile)?.entries ?? []).filter(
    (entry) => entry.name === WHOLE_MODULE,
  );
  return wholes.length === 0
    ? unresolved(ref, RESOLVER_ID, 'module-binding')
    : oneOf(
        wholes.map((v) => exported(ctx, moduleFile, v, ref, hops)),
        ref,
      );
}

/**
 * NAME N IN M at h, with T = `definitions.moduleExports(M)` (undefined from a lookup without the
 * member, as `definerExported` is) and I = `definitions.importBindings(M)`;
 * a PLAIN binding is one with no `reexport` mark and `imported` not `*`, a RE-EXPORT one marked
 * `reexport` with `imported` not `*`, a STAR one marked `reexport` with `imported` `*`. T with
 * `commonJs`: COMMONJS N IN M (`resolveCommonJs`). Else:
 * 1. T has entries named N: when their `local`s are all one present name L:
 *    - PLAIN elements of I with `local` L: exactly one and `symbolNamed(M, L)` undefined: FOLLOW it;
 *      more than one, or one beside a definer: unresolved `no-definition`;
 *    - none: `symbolNamed(M, L)` is an fqn, `definerExported(M, L)` is `true` and
 *      `symbolsNamed(M, L)` is that one fqn alone: `resolved`, target `{ fqn, filePath: M }`,
 *      confidence 0.6; else unresolved `no-definition`: a definer not exported, a name with two
 *      meanings (a value and a type, two fqns: decision 193's "two fqns: refused", controller
 *      decision 211), a declaration the graph does not emit (for a namespace of types alone, T's
 *      `typeOnlyNamespace`, `type-only-namespace` instead: loop 13 decision 642), or a lookup without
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
 */
export function resolveName(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  name: string,
  ref: RefSite,
  hops: number,
): Resolution {
  const { definitions } = ctx;
  const table = definitions.moduleExports?.(moduleFile);
  if (table?.commonJs === true) {
    return resolveCommonJs(ctx, moduleFile, name, table.entries, ref, hops);
  }
  const bindings = definitions.importBindings(moduleFile);

  const entries = table?.entries.filter((entry) => entry.name === name) ?? [];
  const [firstEntry] = entries;
  if (firstEntry !== undefined) {
    const local = firstEntry.local;
    if (local === undefined || entries.some((entry) => entry.local !== local)) {
      return unresolved(ref, RESOLVER_ID, 'no-definition');
    }
    const isImport = plainLocals(moduleFile, local, definitions).length > 0;
    if (isImport || definitions.definerExported?.(moduleFile, local) === true) {
      return localAnswer(ctx, moduleFile, local, ref, hops);
    }
    if (firstEntry.typeOnlyNamespace !== true) return unresolved(ref, RESOLVER_ID, 'no-definition');
    const answer = unresolved(ref, RESOLVER_ID, 'type-only-namespace');
    ctx.typeNamespaces.set(answer, namespaceSymbol(moduleFile, local));
    return answer;
  }

  const reexports = bindings.filter(
    (binding) => isReexportBinding(binding) && binding.local === name,
  );
  const [firstReexport, secondReexport] = reexports;
  if (firstReexport !== undefined) {
    if (secondReexport === undefined) {
      return follow(ctx, moduleFile, firstReexport, ref, hops);
    }
    return unresolved(ref, RESOLVER_ID, 'no-definition');
  }

  if (name !== 'default') {
    const providers = starProviders(ctx, moduleFile, name, bindings);
    if (providers === undefined) return unresolved(ref, RESOLVER_ID, 'no-definition');
    const [firstProvider, secondProvider] = providers;
    if (firstProvider !== undefined) {
      if (secondProvider !== undefined) return unresolved(ref, RESOLVER_ID, 'no-definition');
      if (hops === MAX_REEXPORT_HOPS) return unresolved(ref, RESOLVER_ID, 'reexport-depth');
      return resolveName(ctx, firstProvider, name, ref, hops + 1);
    }
  }

  return unresolved(
    ref,
    RESOLVER_ID,
    table !== undefined && table.complete ? 'name-not-exported' : 'no-definition',
  );
}

/** NAME's rule 3: the module of each STAR element of M that exports N; undefined when one does not tell. */
function starProviders(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  name: string,
  bindings: readonly ImportBindingRef[],
): readonly WorkspacePath[] | undefined {
  const { definitions, project } = ctx;
  const providers: WorkspacePath[] = [];
  for (const binding of bindings) {
    if (!isStarBinding(binding)) continue;
    const found = findModule(moduleFile, binding.module, definitions, project);
    if (found.kind !== 'found') return undefined;
    const answer = exportsName(found.file, name, definitions, project, new Set([moduleFile]));
    if (answer === 'unknown') return undefined;
    if (answer === 'yes') providers.push(found.file);
  }
  return providers;
}

/** The SYMBOL of the namespace `name` of `filePath`. */
export const namespaceSymbol = (filePath: WorkspacePath, name: string): Declared => ({
  fqn: makeSymbolFqn({ form: 'local', path: filePath, descriptors: [{ kind: 'namespace', name }] }),
  filePath,
});

/** The module-level name `local` a module exports: its one import binding, else its one definer. */
function localAnswer(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  local: string,
  ref: RefSite,
  hops: number,
): Resolution {
  const { definitions } = ctx;
  const [binding, other] = plainLocals(moduleFile, local, definitions);
  const fqn = definitions.symbolNamed(moduleFile, local);
  if (binding !== undefined && other === undefined && fqn === undefined) {
    return follow(ctx, moduleFile, binding, ref, hops);
  }
  const isSole = definitions.symbolsNamed?.(moduleFile, local).length === 1;
  return binding === undefined && fqn !== undefined && isSole
    ? resolved(ref, { fqn, filePath: moduleFile }, 0.6)
    : unresolved(ref, RESOLVER_ID, 'no-definition');
}

/**
 * NAME N IN M for a CommonJS module M.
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
 */
function resolveCommonJs(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  name: string,
  entries: readonly ModuleExport[],
  ref: RefSite,
  hops: number,
): Resolution {
  const wholes = entries.filter((entry) => entry.name === WHOLE_MODULE);
  // `default` is `module.exports`, and what a compiled ES module stores as `exports.default`.
  const named = entries.filter((entry) => entry.name === name);
  const values = name === 'default' ? [...wholes, ...named] : named;
  if (values.length > 0 || name === 'default') {
    return oneOf(
      values.map((v) => exported(ctx, moduleFile, v, ref, hops)),
      ref,
    );
  }
  return oneOf(
    wholes.map((whole) => memberOfWhole(ctx, moduleFile, whole, name, ref, hops)),
    ref,
  );
}

/** What `entry` of CommonJS module M holds: COMMONJS's first rule. */
function exported(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  { name, fqn, module, imported, local }: ModuleExport,
  ref: RefSite,
  hops: number,
): Resolution {
  if (fqn !== undefined) return resolved(ref, { fqn, filePath: moduleFile }, 0.6);
  if (module !== undefined) {
    const binding = { module, relativeDepth: 0, local: name };
    const passed = imported === undefined ? binding : { ...binding, imported };
    return follow(ctx, moduleFile, passed, ref, hops);
  }
  return local === undefined
    ? unresolved(ref, RESOLVER_ID, 'no-definition')
    : localAnswer(ctx, moduleFile, local, ref, hops);
}

/** N, which no entry names, on what `module.exports` holds: COMMONJS's last rule. */
function memberOfWhole(
  ctx: Resolving,
  moduleFile: WorkspacePath,
  { module, imported, local, fqn }: ModuleExport,
  name: string,
  ref: RefSite,
  hops: number,
): Resolution {
  const { definitions } = ctx;
  const refused = unresolved(ref, RESOLVER_ID, 'no-definition');
  const passOn = (from: string): Resolution =>
    follow(
      ctx,
      moduleFile,
      { module: from, relativeDepth: 0, imported: name, local: name },
      ref,
      hops,
    );
  if (module !== undefined) return imported === undefined ? passOn(module) : refused;
  // Code stores N on the variable the statement declares, when it declares one.
  const owner = local === undefined ? fqn : definitions.symbolNamed(moduleFile, local);
  const [binding, other] = local === undefined ? [] : plainLocals(moduleFile, local, definitions);
  if (binding !== undefined) {
    const isWhole = binding.imported === undefined && other === undefined;
    return isWhole && owner === undefined ? passOn(binding.module) : refused;
  }
  if (owner === undefined) return refused;
  if (!owner.endsWith('#')) return ctx.answers.objectAnswer(ctx, { ref }, owner, [name]);
  const held = ctx.answers.inheritedMembers(ctx, ref, owner, name, {
    depth: 0,
    visited: new Set(),
    heldBy: heldByClass,
  });
  return severalAnswer(ctx, ref, held ?? []) ?? memberAnswer(ctx, ref, held ?? [], true);
}
