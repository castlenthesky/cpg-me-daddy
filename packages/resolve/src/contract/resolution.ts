// C-RESOLVE, the answer to one ref site. Types only; see ../contract.ts.

import type { RESOLUTION_STATUS, WorkspacePath } from '@cpg/model';
import type { RefPosition, ResolutionReason } from './ref-vocabulary';

/** Where a definition lives; mapped back to a symbol through `DefinitionLookup.symbolAt`. */
export interface DefinitionSite {
  readonly filePath: WorkspacePath;
  /**
   * The definition's name token when the resolver could narrow to it; otherwise the construct's extent.
   * Only a name token's start (or a module's 0:0) maps to a symbol (controller decision 193).
   */
  readonly position: RefPosition;
}

/** Model's shared five-value vocabulary (R6), so the two never fork. */
export type ResolutionStatus = (typeof RESOLUTION_STATUS)[number];

/** The symbol an answer names, read from the DefinitionLookup, and its file when the resolver knows it. */
export interface ResolutionTarget {
  readonly fqn: string;
  readonly filePath?: WorkspacePath;
}

export interface Resolution {
  /** The `RefSite.id` this answers. */
  readonly refId: string;
  readonly status: ResolutionStatus;
  /**
   * Where the definition lives, when the resolver only knows a location (all a language server
   * reports). Set iff status is resolved or ambiguous; never for external, which is outside the graph.
   * A `reference` site may be resolved with neither this nor a `target`: what it reads is found and is
   * no function (loop 13 decision 596).
   */
  readonly definition?: DefinitionSite;
  /** The resolved symbol, when the resolver already has it from the DefinitionLookup. Wins over `definition`. */
  readonly target?: ResolutionTarget;
  /**
   * Every symbol an `ambiguous` answer may reach, when the resolver knows two or more (BMO-266,
   * controller decision 510): distinct by `fqn`, in code-unit order of `fqn`, `target` among them.
   * Absent on every other status, and on an ambiguous answer that knows only its `target`: what else
   * the call may reach has no symbol (an import that was not found, an attribute written at run time,
   * a class the source does not let it read). applyResolutions writes one CALLS edge per candidate.
   */
  readonly candidates?: readonly ResolutionTarget[];
  /** `Resolver.id` of the link that produced this, mirrored onto the edge (provenance per edge). */
  readonly resolvedBy: string;
  /** In [0, 1]; 0 when the answer ranks no better than unresolved. */
  readonly confidence: number;
  readonly reason?: ResolutionReason;
  /**
   * An `unresolved` import answer's module file, when the resolver found one (controller decisions
   * 148, 155): for a whole-module import (`import a.b`), the module it names; for a name a package
   * binds as its submodule at the site's own binding (`from . import sub`, module-binding), that
   * submodule; otherwise (name-not-exported, reexport-depth, and any answer reached through a
   * re-export) the module the site's own binding names. Absent when that module was not found, and
   * on every other answer. The resolve pass writes it as the IMPORT's `target_module`.
   */
  readonly module?: WorkspacePath;
}
