// The CpgEngine port (C-CLI), `index`: its request, progress and report, the Python reports included.
// What runs it is ../index-run/. Types only; see ../port.ts.

import type { FloorForm, PythonFloor } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { PythonRelease, PythonTarget } from '../python-versions';
import type { UnreadablePath } from '../walker/walker';
import type { EngineSession, StoreTarget } from './session';

/** The walk scope of one index run. A front door passes its CpgConfigInput, which satisfies it. */
export interface IndexConfig {
  /** Absolute path to the workspace root. */
  readonly root: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly maxFileSizeBytes?: number;
  /**
   * The resolve pass's settings, CpgConfigInput's `resolve` (a front door passes that, which
   * satisfies this). The pass reads `python.sourceRoots` alone (controller decision 131; `'auto'`
   * when absent); the budgets wait for a backend that has one (U8).
   */
  readonly resolve?: {
    readonly perFileMs?: number;
    readonly perSiteMs?: number;
    /** 2026-12-22: the checkers' budget in an index pass (absent: 600000 and 30000). */
    readonly checker?: { readonly perFileMs?: number; readonly perSiteMs?: number };
    readonly python?: {
      readonly sourceRoots?: 'auto' | readonly string[];
      /**
       * Sprint 91a (decision 301): `'auto'` puts the checker first in index passes when found;
       * BMO-161 (decision 323): `'fill'` puts it last, after the shipped links.
       */
      readonly basedpyright?: 'off' | 'auto' | 'fill';
      /** Loop 15 decision 676: `'fill'` puts ty last, and basedpyright is then not used. */
      readonly checker?: 'off' | 'fill';
    };
    /** U9.1.3 (decision 542): `'fill'` puts the TypeScript checker last in index passes when found. */
    readonly typescript?: { readonly checker?: 'off' | 'fill' };
  };
  /**
   * BMO-160 1a R1: the config key `python.requires_python` when it is not `'auto'`: the specifier
   * every Python file's range comes from (`buildPythonTargets`' override). Undefined means auto. A
   * front door sets it from CpgConfigInput's `python.requiresPython`.
   */
  readonly pythonRequiresPython?: string;
}

export interface IndexedFile {
  readonly path: WorkspacePath;
  /** Lowercase hex sha256 of the raw bytes (C-CLI spells it sha256:<hex>; stop-list #9). */
  readonly revision_id: string;
  /** Code-tier nodes the file owns (its NodeElements), not its FILE node or a SYMBOL; 0 when none. */
  readonly nodes: number;
  /** The edge rows of the file's replace-file, SOURCE_FILE included (stop-list 16); 0 when none. */
  readonly edges: number;
  /**
   * The file's FILE.syntax_error (L5f, decisions 327 and 328b; BMO-191, decision 348d Q3): the first
   * damage in its parse tree, `<line>:<column> <kind>`, or, for a Python file the engine judged,
   * `fileSyntaxError` of that and CPython's judgement (kinds `rejected` and `unchecked`); present
   * exactly when that has one. A file the code tier failed has none.
   */
  readonly syntaxError?: string;
  /**
   * BMO-176 (controller decision 340, C2 Q3): the error_reason the index wrote on this file's error
   * FILE (decision 258: `errorReason(code, message)`, e.g. `timeout: the tsx parse passed its 1000 ms
   * budget`); present exactly when the code tier did not extract the file. Such a file has no
   * syntaxError.
   */
  readonly errorReason?: string;
}

export interface IndexRequest {
  readonly config: IndexConfig;
  /** null iff --dry-run: the engine writes to its own NullGraphStore. */
  readonly session: EngineSession | null;
  /** v1 is not resumable: must be null. */
  readonly resumeFrom: readonly IndexedFile[] | null;
  /** false: this run downloads no tool it lacks, and says so (`cpg verify`; sprint 15D). Default true. */
  readonly download?: boolean;
}

/**
 * I-20: `filesSeen === filesIndexed + filesExcluded + filesUnsupported + filesTooLarge + filesFailed`.
 * BMO-188: a file deleted between its directory's listing and its read is not seen; an admitted file
 * the walk could not read is `filesFailed` and is named in `IndexReport.unreadable`.
 */
export interface IndexWalk {
  readonly filesSeen: number;
  readonly filesIndexed: number;
  readonly filesExcluded: number;
  readonly filesUnsupported: number;
  readonly filesTooLarge: number;
  readonly filesFailed: number;
}

export interface IndexReport {
  /** The absolute root that was walked. */
  readonly root: string;
  readonly walk: IndexWalk;
  /** The indexed files (a language claims them), sorted by path in UTF-16 code-unit order. */
  readonly files: readonly IndexedFile[];
  readonly nodesWritten: number;
  readonly edgesWritten: number;
  readonly durationMs: number;
  readonly dryRun: boolean;
  /** The signal fired before the write: nothing was written and `files` is empty. */
  readonly interrupted: boolean;
  readonly warnings: readonly string[];
  /** The FalkorDB endpoint and graph the session wrote; null under --dry-run and for memory alone. */
  readonly target: StoreTarget | null;
  /** The ids of the sinks this run wrote through (P-A); empty under --dry-run. */
  readonly consumers: readonly string[];
  /**
   * BMO-160 1a R3, R7, R8: the Python target ranges of the run, the files that use newer syntax
   * than their range's first release, and the damaged files whose floor is unknown. Always present;
   * all three lists empty when no Python file was indexed and for an interrupted run.
   */
  readonly python: IndexPythonReport;
  /**
   * BMO-188 (controller decisions 348b, 348c): every path the walk could not read (WalkResult's
   * `unreadable`), sorted by path in UTF-16 code-unit order; empty when it read them all, and for an
   * interrupted run too it is the walk's. Nothing the store held at or under one of them was removed.
   */
  readonly unreadable: readonly UnreadablePath[];
}

/** IndexReport.python (BMO-160 1a R3). */
export interface IndexPythonReport {
  /**
   * One entry per distinct target (buildPythonTargets' PythonTarget object) that governs at least one
   * indexed file of language `python`. Order: source `'config'` first, then pyproject paths in UTF-16
   * code-unit order, then `'default'` last.
   */
  readonly targets: readonly PythonTargetReport[];
  /**
   * R7: one entry per indexed Python file whose floor is after its target's first release, by path.
   * R8: a file that carries a syntaxError is never listed here, whatever its pythonFloor says.
   */
  readonly newerSyntax: readonly NewerSyntax[];
  /**
   * R8 (decision 336c): one entry per indexed Python file that carries a syntaxError (L5f), in path
   * order, whether or not the file shows any form. Its floor is unknown: the damage may hide a form.
   */
  readonly floorUnknown: readonly FloorUnknown[];
  /**
   * BMO-191 (PV1a, decision 348d Q4): CPython's judgement of the run's Python files. R7 and R8 read
   * the extraction's own syntaxError (the tree's damage), never the FILE's CPython text.
   */
  readonly validity: PythonValidityReport;
}

/** IndexPythonReport.validity (BMO-191, PV1a). */
export interface PythonValidityReport {
  /**
   * `off`: the engine was built with no `EngineDeps.locatePython`, so no file was judged and
   * `releases` is empty (every host that builds an engine passes one: the CLI, cpg-mcp and the VS Code
   * engine worker). `on` otherwise, an interrupted run included.
   */
  readonly state: 'on' | 'off';
  /** One row per release asked about at least one file, oldest first; empty when interrupted. */
  readonly releases: readonly ReleaseValidity[];
}

/** One release of PythonValidityReport (python-validity.ts, summarizeValidity). */
export interface ReleaseValidity {
  readonly release: PythonRelease;
  /** The interpreter `locatePython` found, or null when it found none. */
  readonly interpreter: string | null;
  /** Why files could not be judged at this release (summarizeValidity), or null. */
  readonly reason: string | null;
  /** Files CPython judged at this release (accepted or rejected). */
  readonly judged: number;
  /** Files asked about at this release that it could not judge. */
  readonly notJudged: number;
  /**
   * Files whose judgement is unchecked at this release (python-validity.ts Judgement), a file whose
   * FILE.syntax_error is its tree's damage included.
   */
  readonly unchecked: number;
}

/** BMO-160 1a R8: a damaged Python file, whose syntax floor the index cannot know. */
export interface FloorUnknown {
  readonly path: WorkspacePath;
  /** The `<line>:<column>` part of the file's syntaxError, its kind dropped. */
  readonly damagedAt: string;
}

/** One target of IndexPythonReport: the PythonTarget's fields, and `files` it governs. */
export interface PythonTargetReport {
  readonly source: PythonTarget['source'];
  readonly releases: readonly PythonRelease[];
  readonly note: string | null;
  /** The indexed files of language `python` the target governs (at least 1). */
  readonly files: number;
}

/**
 * BMO-160 1a R7: an indexed Python file whose ExtractedFile.pythonFloor release is after its target's
 * first release (a floor inside the range but above its first release counts).
 */
export interface NewerSyntax {
  readonly path: WorkspacePath;
  /** The file's pythonFloor.release. */
  readonly floor: PythonFloor['release'];
  /** The file's pythonFloor.form. */
  readonly form: FloorForm;
  /** The file's pythonFloor.at, `<line>:<column>`. */
  readonly at: string;
  /** The target's first release. */
  readonly lowest: PythonRelease;
}

export interface IndexProgress {
  readonly phase: 'walked' | 'written';
  /** Files the walk emitted. */
  readonly filesTotal: number;
}
