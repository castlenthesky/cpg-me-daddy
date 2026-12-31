// A type checker reads more than cpg records, so a watch may not keep its answers for a file that leads to a
// changed one (C-WATCH INV-36, loop 15 decision 773): which held files lose theirs, and which are only named.

import { moduleNamesOf, type FileAugmentation } from '@cpg/extract';
import { compareCodeUnits, type WorkspacePath } from '@cpg/model';
import type { ResolveBatch } from '@cpg/resolve';
import type { NormalizedChange } from '@cpg/watch';
import type { ReadIndex } from './cascade';
import type { HeldFile, PassFile } from './held-files';
import type { HeldPaths } from './watch-batch/held';
import { removedPathOf } from './watch-batch/context';

/** The `Resolver.id`s of the type checkers. */
const CHECKERS: ReadonlySet<string> = new Set(['ty', 'ts-checker']);
const ANSWERS: ReadonlySet<string> = new Set(['resolved', 'external', 'ambiguous']);
const PYTHON = /\.pyi?$/;
const TYPESCRIPT = /\.[cm]?tsx?$/;
const DECLARATION = /\.d\.[cm]?ts$/;
/** What ty reads of the root whatever a file imports. */
const PYTHON_WIDE: ReadonlySet<string> = new Set(['pyproject.toml', 'ty.toml', '__builtins__.pyi']);

/** A stub or a declaration file: no code to cpg, and read by a checker. */
export const isDeclared = (path: string): boolean =>
  path.endsWith('.pyi') || DECLARATION.test(path);

/** The stubs and declaration files of the workspace, each with the modules its text names. */
export type DeclaredNames = ReadonlyMap<WorkspacePath, readonly string[]>;

export const declaredNamesOf = (path: WorkspacePath, bytes: Uint8Array): readonly string[] =>
  moduleNamesOf(
    new TextDecoder().decode(bytes),
    path.endsWith('.pyi') ? 'python' : 'typescript',
    true,
  ) ?? [];

/** Whether a type checker alone reads `path`: a change of it runs a resolve pass that nothing else asks for. */
export const isCheckerInput = (path: WorkspacePath): boolean =>
  PYTHON_WIDE.has(path) || isDeclared(path);

/** What a batch takes back of the held answers. */
export interface TakenBack {
  /** The held files with a checker's answers that lead to the batch: they join the cascade. */
  readonly reached: ReadonlySet<WorkspacePath>;
  /** Those that lead there and hold none, with an open call that a checker might answer now. */
  readonly named: readonly WorkspacePath[];
  /** Every held reader that leads there, the stubs and declaration files among them. */
  readonly leading: ReadonlySet<WorkspacePath>;
}

export interface BatchPaths {
  /** `ResolvePassOptions.changed`. */
  readonly changed: readonly WorkspacePath[];
  /** The files with global declarations that are no code to cpg (`ResolvePassOptions.ambient`). */
  readonly ambient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  readonly index: ReadIndex;
  /** The HeldFile each path had before the batch (`ResolvePassOptions.cascade`). */
  readonly before: ReadonlyMap<WorkspacePath, HeldFile | undefined>;
}

/** Whether `batch` holds a link, an external or an ambiguous answer of a type checker. */
export const holdsAnswers = (batch: ResolveBatch | undefined): boolean =>
  batch?.resolutions.some((r) => CHECKERS.has(r.resolvedBy) && ANSWERS.has(r.status)) === true;

function hasOpenCall(file: PassFile, batch: ResolveBatch): boolean {
  const open = new Set(
    batch.resolutions.flatMap((r) => (r.status === 'unresolved' ? r.refId : [])),
  );
  return open.size > 0 && file.refSites.some(({ id, kind }) => kind === 'call' && open.has(id));
}

/** REAL: what the batch of `paths` takes back of `held`, over the files as they are after it. */
export function takenBack(
  files: ReadonlyMap<WorkspacePath, PassFile>,
  held: ReadonlyMap<WorkspacePath, ResolveBatch>,
  { changed, index, before, ambient }: BatchPaths,
): TakenBack {
  const symbolsOf = (path: WorkspacePath) => (before.get(path) ?? files.get(path))?.symbols ?? [];
  const leading = index.leadingTo(changed, symbolsOf);
  const isWidePython = changed.some((path) => PYTHON_WIDE.has(path));
  // A global declaration is read where nothing names its file.
  const isGlobal = (path: WorkspacePath): boolean =>
    [before.get(path), files.get(path)].some((file) => file?.augmentation !== undefined) ||
    ambient.has(path);
  const isWideTypescript =
    changed.some((path) => DECLARATION.test(path)) || [...leading, ...before.keys()].some(isGlobal);
  const reached = new Set<WorkspacePath>();
  const named: WorkspacePath[] = [];
  for (const [path, file] of files) {
    const batch = held.get(path);
    if (batch === undefined || before.has(path)) continue;
    const isLeading =
      leading.has(path) ||
      (isWidePython && PYTHON.test(path)) ||
      (isWideTypescript && TYPESCRIPT.test(path));
    if (!isLeading) continue;
    if (holdsAnswers(batch)) reached.add(path);
    else if (hasOpenCall(file, batch)) named.push(path);
  }
  return { reached, named, leading };
}

/** The files of a pass's outcome that hold no answers of a checker since its index, in place. */
export function nameFiles(
  names: Set<WorkspacePath>,
  held: ReadonlyMap<WorkspacePath, ResolveBatch>,
  outcome: {
    readonly batches: ReadonlyMap<WorkspacePath, ResolveBatch>;
    readonly unasked: readonly WorkspacePath[];
  },
  isAsked: (path: WorkspacePath) => boolean,
): void {
  const { batches, unasked } = outcome;
  for (const path of names) if (!batches.has(path)) names.delete(path);
  for (const [path, batch] of batches) {
    if (isAsked(path) && held.get(path) !== batch) names.add(path);
  }
  for (const path of unasked) if (isAsked(path)) names.add(path);
}

/**
 * REAL: every path that `changes` changed, created or deleted: a move's old one, and what was held under a directory
 * that went, among them.
 */
export function changedPaths(
  changes: readonly NormalizedChange[],
  held: HeldPaths,
  declared: DeclaredNames,
): WorkspacePath[] {
  const paths = new Set(changes.map(({ path }) => path));
  for (const change of changes) {
    const gone = removedPathOf(change);
    if (gone === undefined) continue;
    paths.add(gone);
    for (const path of held.filesUnder(gone)) paths.add(path);
    for (const path of declared.keys()) if (path.startsWith(`${gone}/`)) paths.add(path);
  }
  return [...paths].toSorted(compareCodeUnits);
}
