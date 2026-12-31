// What the watch holds between batches: the engine's own record of what it wrote, never a read of
// the store. runWatch owns the one WatchState; each batch and each drain step reads and advances it.

import type { FileAugmentation } from '@cpg/extract';
import { compareCodeUnits, makeNodeId, type WorkspacePath } from '@cpg/model';
import type { ApplyTally, ResolveBatch, TsProjectConfig } from '@cpg/resolve';
import type { NormalizedChange } from '@cpg/watch';
import type { ReadIndex } from '../cascade';
import type { DeclaredNames } from '../checker-answers';
import type { HeldFile } from '../held-files';
import type { PythonTargets } from '../python-versions';
import type { ResolvePassOutcome } from '../resolve-pass';
import type { ViewFeed } from './views';

/**
 * The FILE and DIRECTORY paths the watch's sinks hold (controller decision 81): the engine's own
 * record of what it wrote, never a read of the store (C-EXT may_not). runWatch seeds it with the
 * walk's files and directories (`'.'` included), which `index()` made the store hold exactly
 * (decision 77), then advances it with the initial batch and with every batch it writes.
 */
export class HeldPaths {
  private readonly files: Set<WorkspacePath>;
  private readonly directories: Set<WorkspacePath>;

  constructor(files: Iterable<WorkspacePath>, directories: Iterable<WorkspacePath>) {
    // REAL
    this.files = new Set(files);
    this.directories = new Set(directories);
  }

  /** Whether `path` is held, as a file or as a directory. */
  has(path: WorkspacePath): boolean {
    return this.files.has(path) || this.directories.has(path);
  }

  /** The held files under the directory `path`. */
  filesUnder(path: WorkspacePath): WorkspacePath[] {
    // REAL
    if (!this.directories.has(path)) return [];
    return [...this.files].filter((file) => file.startsWith(`${path}/`));
  }

  /**
   * The node ids the store's merge-filesystem removal of `path` drops: when `path` is a held
   * directory, the DIRECTORY id of every held directory and the FILE id of every held file at or
   * under it; else, when `path` is a held file, its FILE id; else none. In no particular order.
   */
  removedBy(path: WorkspacePath): readonly string[] {
    // REAL
    if (this.directories.has(path)) {
      const prefix = `${path}/`;
      const ids: string[] = [];
      for (const dir of this.directories) {
        if (dir === path || dir.startsWith(prefix)) {
          ids.push(makeNodeId({ form: 'directory', path: dir }));
        }
      }
      for (const file of this.files) {
        if (file === path || file.startsWith(prefix)) {
          ids.push(makeNodeId({ form: 'file', path: file }));
        }
      }
      return ids;
    }
    if (this.files.has(path)) {
      return [makeNodeId({ form: 'file', path })];
    }
    return [];
  }

  /**
   * One written change: a deleted forgets `path` (a held directory with everything under it); a
   * moved forgets `fromPath` the same way, then holds `path`; a created or changed holds `path` as
   * its entry (a file, or a directory).
   */
  advance(change: NormalizedChange): void {
    // REAL
    if (change.kind === 'deleted') {
      this.forget(change.path);
      return;
    }
    if (change.kind === 'moved' && change.fromPath !== undefined) {
      this.forget(change.fromPath);
    }
    if (change.entry === 'directory') {
      this.directories.add(change.path);
    } else {
      this.files.add(change.path);
    }
  }

  private forget(path: WorkspacePath): void {
    if (this.directories.has(path)) {
      const prefix = `${path}/`;
      for (const dir of this.directories) {
        if (dir === path || dir.startsWith(prefix)) this.directories.delete(dir);
      }
      for (const file of this.files) {
        if (file === path || file.startsWith(prefix)) this.files.delete(file);
      }
      return;
    }
    this.files.delete(path);
  }
}

/**
 * The code tier's file-owned node ids per file, as the watch's sinks hold them (controller decision
 * 102): the engine's own record of the replace-files and delete-files it wrote, never a read of the
 * store (C-EXT may_not). runWatch seeds it with `IndexRun.heldCode`. It holds file-owned ids only
 * (an ExtractedFile's NodeElements), never a SYMBOL (C-MODEL I-15): exactly what a replace-file or
 * a delete-file of that file removes from the store.
 */
export class HeldCode {
  private readonly byFile = new Map<WorkspacePath, readonly string[]>();

  /** Copies `entries`; an entry with no ids is not held. */
  constructor(entries: ReadonlyMap<WorkspacePath, readonly string[]>) {
    // REAL
    for (const [file, ids] of entries) {
      if (ids.length > 0) {
        this.byFile.set(file, [...ids]);
      }
    }
  }

  /** The ids held for `file`, in the order they were held; `[]` when it holds none. */
  idsOf(file: WorkspacePath): readonly string[] {
    // REAL
    const ids = this.byFile.get(file);
    return ids === undefined ? [] : [...ids];
  }

  /**
   * Every held file that is `path` or lies under it (starts with `path` + `/`), sorted by code-unit
   * order; never a file that only shares the prefix (`pkg2/a.py` is not under `pkg`).
   */
  filesAt(path: WorkspacePath): readonly WorkspacePath[] {
    // REAL
    const prefix = `${path}/`;
    const files: WorkspacePath[] = [];
    for (const file of this.byFile.keys()) {
      if (file === path || file.startsWith(prefix)) {
        files.push(file);
      }
    }
    return files.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Holds `ids` (copied) for `file`, replacing what it held; an empty `ids` forgets the file. */
  hold(file: WorkspacePath, ids: readonly string[]): void {
    // REAL
    if (ids.length === 0) {
      this.byFile.delete(file);
      return;
    }
    this.byFile.set(file, [...ids]);
  }

  /** Forgets `file`; a file it does not hold is a no-op. */
  forget(file: WorkspacePath): void {
    // REAL
    this.byFile.delete(file);
  }
}

/** A held file that failed alone (loop 13 decision 562). */
export interface HeldFailure {
  /** The message its FILE's stale_reason gives. */
  readonly message: string;
  /** Whether the drain's one retry failed too: it is asked again only once it, or a file it reads, is saved. */
  readonly isRetried: boolean;
}

/**
 * REAL (loop 14 decision 660): the writes the attempts of a batch began and nothing has settled since. A
 * write that was refused may still have landed (one sink of two, a reply lost), so each file is noted before
 * its write. `runWatch`'s doc comment says what each is for and what settles it.
 */
interface AttemptedWrites {
  /** The files of the delete-files and replace-files, the cascade's apart. */
  readonly code: Set<WorkspacePath>;
  /** The files of the cascade's rewrites: the held batch of one says nothing of the store. */
  readonly rewrites: Set<WorkspacePath>;
  /** The files of the mark-stales, each to the ORIGINS it was to be held with. */
  readonly marks: Map<WorkspacePath, ReadonlySet<WorkspacePath>>;
}

/**
 * The state `runWatch` holds across batches. A batch changes none of it until every write of the
 * batch has resolved (`advanceHeld`), so a rejected batch is retried from the same state.
 */
export interface WatchState {
  readonly held: HeldPaths;
  readonly heldCode: HeldCode;
  readonly heldFiles: Map<WorkspacePath, HeldFile>;
  heldBatches: ReadonlyMap<WorkspacePath, ResolveBatch>;
  /** The tallies of the pass that applied `heldBatches` (loop 13 decision 606): they advance and are dropped together. */
  heldTallies: ReadonlyMap<WorkspacePath, ApplyTally>;
  /** U7.1.1: the held reads, INCOMPLETE (untrusted) while `readsIncomplete` is true. */
  readonly heldReads: ReadIndex;
  readsIncomplete: boolean;
  /** BMO-237 (decision 428): each source .d.ts's augmentation channel, never a graph file. */
  heldAmbient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  /** What the stubs and declaration files name; empty with no checker on (C-WATCH INV-36). */
  heldDeclared: DeclaredNames;
  heldConfigTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  heldConfigUnread: ReadonlyMap<WorkspacePath, string>;
  /** Decisions 470 (e), 473: the extends targets the held configuration names, held as configuration. */
  heldExtends: ReadonlySet<WorkspacePath>;
  heldTsProject: TsProjectConfig;
  heldPyprojectTexts: ReadonlyMap<WorkspacePath, string | undefined>;
  /** Schema version 15 (ND-17): each held package.json's revision, for its manifest op. */
  heldManifests: ReadonlyMap<WorkspacePath, string>;
  /** REAL (PV1a): the ranges of the index the watch started with, until the next index. */
  readonly heldPythonTargets: PythonTargets;
  /** The held STALE files, each to its ORIGINS (decision 264). */
  readonly staleOrigins: Map<WorkspacePath, ReadonlySet<WorkspacePath>>;
  /** Loop 13 decision 562: the held files that failed alone when last asked; each is stale too. */
  readonly failures: Map<WorkspacePath, HeldFailure>;
  /** With `feed`, the one part a refused batch does change. */
  readonly attempted: AttemptedWrites;
  /** What the hosts are still to be told; `held` and `heldCode` are what they were told. */
  readonly feed: ViewFeed;
  /** The code-tier failure groups already said by this watch, the index's included. */
  readonly reported: Set<string>;
  /** Whether the watch has said that it takes a checker's answers back (C-WATCH INV-36). */
  isLossTold: boolean;
  /** The graph seq of the watch's last delta; 0 at ready. */
  graphSeq: number;
}

/** `planCodeWrites`'s held files: those whose code the store may hold, an unsettled attempt's included. */
export function codeFilesAt({ heldCode, attempted }: WatchState): Pick<HeldCode, 'filesAt'> {
  return {
    filesAt: (path) => {
      const files = new Set(heldCode.filesAt(path));
      for (const file of attempted.code) {
        if (file === path || file.startsWith(`${path}/`)) files.add(file);
      }
      return [...files].toSorted(compareCodeUnits);
    },
  };
}

/** What a pass is given of the held answers: none for a file an unsettled attempt rewrote (INV-27). */
export function heldAnswers(
  state: WatchState,
): Pick<WatchState, 'heldBatches'> & { readonly failed: ReadonlyMap<WorkspacePath, HeldFailure> } {
  const { heldBatches, failures, attempted } = state;
  if (attempted.rewrites.size === 0) return { heldBatches, failed: failures };
  const batches = new Map(heldBatches);
  const failed = new Map(failures);
  for (const path of attempted.rewrites) {
    batches.delete(path);
    failed.delete(path);
  }
  return { heldBatches: batches, failed };
}

/** After a pass that resolved: its batches, its reads and the files that failed alone are held. */
export function holdResolution(
  state: WatchState,
  outcome: Extract<ResolvePassOutcome, { readonly kind: 'resolved' }>,
  by: 'batch' | 'drain',
): void {
  const { heldReads, failures } = state;
  const asked = new Set(outcome.failedFiles.flatMap((file) => (file.isAsked ? [file.path] : [])));
  for (const [path, reads] of outcome.reads ?? []) {
    if (asked.has(path)) heldReads.extend(path, reads);
    else heldReads.hold(path, reads);
  }
  state.heldBatches = outcome.batches;
  state.heldTallies = outcome.tallies;
  state.readsIncomplete = outcome.reads === undefined;
  state.attempted.rewrites.clear();
  const before = new Map(failures);
  failures.clear();
  for (const { path, message, isAsked } of outcome.failedFiles) {
    const held = before.get(path);
    const isRetried = isAsked ? by === 'drain' && held !== undefined : held?.isRetried === true;
    failures.set(path, { message, isRetried });
  }
}

/** After a pass, or a drain step, that failed whole: the next pass resolves every held file (INV-28). */
export function dropResolution(state: WatchState): void {
  state.heldBatches = new Map();
  state.heldTallies = new Map();
  state.readsIncomplete = true;
  state.failures.clear();
  state.attempted.rewrites.clear();
}
