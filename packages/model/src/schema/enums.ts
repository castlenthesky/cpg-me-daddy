/**
 * Shared enum value sets for the v1 CPG schema.
 *
 * Declared once, referenced by identity from `nodes.ts`/`edges.ts` — never
 * recreated as a fresh literal array at the call site. `schema.test.ts`
 * asserts that `CALLS.status` and `IMPORTS.status` point at the exact same
 * `RESOLUTION_STATUS` array object, which is what makes "one shared
 * vocabulary, not two parallel enums" (R6) a structural fact rather than a
 * comment that can rot.
 */

/**
 * Resolution status, shared unmodified by `CALLS.status` and `IMPORTS.status`
 * (R6 "ID rule and status enum"). Normative, cross-language-binding
 * definitions:
 *
 * - `resolved`   — target found and unambiguous.
 * - `ambiguous`  — multiple statically-plausible candidates exist (overload
 *                  sets, duplicate/star imports, unresolved re-export fan-out).
 * - `external`   — target resolves to a dependency outside the indexed workspace.
 * - `unresolved` — no static candidate found.
 * - `dynamic`    — target determined by a runtime dispatch mechanism the
 *                  frontend cannot follow statically (`eval`,
 *                  `getattr`/`__getattr__`/`__call__` overrides, `Function()`,
 *                  computed member access `obj[key]()`, computed
 *                  `require`/dynamic `import`).
 */
export const RESOLUTION_STATUS = [
  'resolved',
  'ambiguous',
  'external',
  'unresolved',
  'dynamic',
] as const;

/**
 * A package's ecosystem (schema version 15): `MANIFEST.ecosystem` and `PACKAGE.ecosystem` share it.
 * Each is a Package URL type (purl spec): npm for package.json, pypi for pyproject.toml.
 */
export const PACKAGE_ECOSYSTEM = ['npm', 'pypi'] as const;

/**
 * `REQUIRES.link` (schema version 15): what a declared dependency links to, as the workspace's package
 * manager links it (C-RESOLVE PackageLink, controller decision 349): `workspace`, a package of this
 * workspace; `remote`, installed from a registry; `missing`, a workspace declaration no package
 * satisfies (the manager refuses to install it); `unread`, a declaration the engine does not place.
 */
export const PACKAGE_LINK = ['workspace', 'remote', 'missing', 'unread'] as const;

/** Node lifecycle status on every `:CPG` node and on `FILE` (D21/PR8). */
export const NODE_STATUS = ['ready', 'indexing', 'stale', 'error'] as const;

/** `INHERITS_FROM.relation` (R6 Next Steps #1 / DL6, merging EXTENDS+IMPLEMENTS). */
export const INHERITS_RELATION = ['extends', 'implements'] as const;

/** `relation` on the reserved receiver-type edge (DQ-09, reserved.ts). Unwritten until U8. */
export const EVAL_TYPE_RELATION = ['receiver-type'] as const;

export const TYPE_DECL_KIND = [
  'class',
  'interface',
  'enum',
  'type_alias',
  'protocol',
  'dataclass',
  'struct',
  'record',
  'delegate',
  'union',
] as const;

export const METHOD_KIND = [
  'function',
  'method',
  'constructor',
  'getter',
  'setter',
  'lambda_named',
  // A2a (decision 416; schema 20): an anonymous call or `new` argument function, a named function
  // expression passed as one, or an IIFE's function.
  'lambda',
] as const;

export const CALL_KIND = ['call', 'new', 'decorator', 'await'] as const;

/**
 * `CONTROL_STRUCTURE.control_structure_type` (ND-14): Joern's spelling for the seven values Python shares
 * with it, then Python's own CATCH (an except clause), FINALLY, WITH, MATCH and CASE (also a TypeScript
 * switch's case clause), then Joern's SWITCH and DO, which TypeScript writes (U11.5, controller decisions
 * 312 and 314). Joern's GOTO and ELSE stay out: JavaScript has no goto, and an else is its IF's false edge.
 */
export const CONTROL_STRUCTURE_TYPE = [
  'IF',
  'WHILE',
  'FOR',
  'TRY',
  'BREAK',
  'CONTINUE',
  'THROW',
  'CATCH',
  'FINALLY',
  'WITH',
  'MATCH',
  'CASE',
  'SWITCH',
  'DO',
] as const;

/**
 * `CONTROL_STRUCTURE.for_kind` (U11.5, decision 314): which loop a TypeScript FOR is: `classic`
 * (`for (init; test; update)`, the FOR its test), `in`, `of` or `await` (`for await ... of`). Absent on
 * Python's FOR.
 */
export const FOR_KIND = ['classic', 'in', 'of', 'await'] as const;

/**
 * `STATEMENT.statement_type` (ND-14): a body statement that is not a control structure, a return or an
 * import. `def` and `class` are a nested definition statement, never its METHOD or TYPE_DECL.
 * TypeScript (U11.5, decision 314) adds `variable` (a `let`, `const` or `var` statement, or a classic
 * for's declaration list), `enum` and `debugger`, and reuses `expression`, `class` and the others.
 */
export const STATEMENT_TYPE = [
  'assignment',
  'aug_assignment',
  'ann_assignment',
  'expression',
  'pass',
  'delete',
  'assert',
  'global',
  'nonlocal',
  'def',
  'class',
  'type_alias',
  'variable',
  'enum',
  'debugger',
] as const;

/** `CFG.kind` (ND-14): sequential or unconditional, a branch's two outcomes, or a raise. */
export const CFG_KIND = ['next', 'true', 'false', 'exception'] as const;
