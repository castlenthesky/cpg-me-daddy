// What the stores already hold when a session's run writes: the paths the walk no longer finds, and
// the stored paths an unreadable path covers, which are kept (BMO-188).

import {
  compareCodeUnits,
  isWorkspacePath,
  NODE_LABELS,
  WORKSPACE_ROOT,
  type GraphPayload,
  type WorkspacePath,
} from '@cpg/model';
import type { FileState } from '@cpg/store';
import type { TierFile } from '../walker/filesystem-tier';
import type { WalkedDirectory, WalkResult } from '../walker/walker';
import type { IndexDeps } from './context';
import { coveringOf, type WalkedWorkspace } from './walk';

/** The memory store's graph, and what the session's FalkorDB holds (nothing when it opened none). */
export interface StoredState {
  readonly payload: GraphPayload;
  readonly states: readonly FileState[];
  readonly directories: readonly string[];
}

export async function readStored(deps: IndexDeps): Promise<StoredState> {
  const payload = await deps.memory.readAll();
  const held = deps.storedGraph();
  const states = held === undefined ? [] : await held.fileStates();
  const directories = held === undefined ? [] : await held.directories();
  return { payload, states, directories };
}

/**
 * Paths the store still holds as FILE or DIRECTORY nodes that the walk did not find for that label
 * (decision 77, S25-2): never the root `'.'` (C-STORE INV-7), never non-workspace paths, no
 * duplicates. Every other node type is ignored.
 *
 * Owner decisions 290 and 291 (sprint 89g): `stored` is what the FalkorDB store holds, and a fresh
 * index removes it too. Every stored file path the walk did not find as a file (a path only code
 * nodes hold included) and every stored directory path it did not find as a directory is a removal,
 * never `'.'`, only workspace paths.
 */
function stalePaths(
  payload: GraphPayload,
  walk: WalkResult,
  stored: { readonly files: readonly string[]; readonly directories: readonly string[] },
): readonly WorkspacePath[] {
  const walkedFiles = new Set<string>(walk.files.map((file) => file.path));
  const walkedDirs = new Set<string>(walk.directories.map((dir) => dir.path));
  const removals = new Set<WorkspacePath>();
  for (const node of payload.nodes) {
    if (node.type !== 'FILE' && node.type !== 'DIRECTORY') continue;
    const path = node.data?.['path'];
    if (typeof path !== 'string' || path === WORKSPACE_ROOT || !isWorkspacePath(path)) continue;
    if (node.type === 'FILE' ? !walkedFiles.has(path) : !walkedDirs.has(path)) {
      removals.add(path);
    }
  }
  for (const path of stored.files) {
    if (path !== WORKSPACE_ROOT && isWorkspacePath(path) && !walkedFiles.has(path)) {
      removals.add(path);
    }
  }
  for (const path of stored.directories) {
    if (path !== WORKSPACE_ROOT && isWorkspacePath(path) && !walkedDirs.has(path)) {
      removals.add(path);
    }
  }
  return [...removals];
}

/** The stale paths this run removes: every one no unreadable path covers. */
export function removalsOf(stored: StoredState, walked: WalkedWorkspace): WorkspacePath[] {
  return stalePaths(stored.payload, walked.result, {
    files: stored.states.map((state) => state.file),
    directories: stored.directories,
  }).filter((path) => coveringOf(walked.unreadable, path) === undefined);
}

const FILE_OWNED_LABELS: ReadonlySet<string> = new Set(
  NODE_LABELS.filter((spec) => spec.ownership === 'file-owned').map((spec) => spec.label),
);

/**
 * File-owned node ids grouped by their `data.file` string in `payload` order (decisions 101, 102):
 * decides which removed paths need a `delete-file` op and seeds `IndexRun.heldCode`.
 */
export function heldCodeFromPayload(payload: GraphPayload): Map<WorkspacePath, string[]> {
  const held = new Map<WorkspacePath, string[]>();
  for (const node of payload.nodes) {
    if (!FILE_OWNED_LABELS.has(node.type)) continue;
    const file = node.data?.['file'];
    if (typeof file !== 'string' || !isWorkspacePath(file)) continue;
    const ids = held.get(file);
    if (ids !== undefined) {
      ids.push(node.id);
    } else {
      held.set(file, [node.id]);
    }
  }
  return held;
}

/** A stored FILE an unreadable path covers, written as an error FILE at its stored revision. */
export interface KeptError {
  readonly path: WorkspacePath;
  readonly revision: string;
  readonly reason: string;
}

/** The stored paths an unreadable path covers, each list in code-unit path order. */
export interface KeptPaths {
  readonly files: readonly TierFile[];
  /** The kept files whose language the code tier covers. */
  readonly errors: readonly KeptError[];
  readonly directories: readonly WalkedDirectory[];
}

/** The path up to its last '/', else the root; undefined when that is not a workspace path. */
function parentOf(path: string): WorkspacePath | undefined {
  const slash = path.lastIndexOf('/');
  const parent = slash === -1 ? WORKSPACE_ROOT : path.slice(0, slash);
  return isWorkspacePath(parent) ? parent : undefined;
}

/** Each stored FILE's non-empty revision (FalkorDB's over the memory store's) and each DIRECTORY. */
function storedPaths(stored: StoredState): {
  readonly revisions: ReadonlyMap<WorkspacePath, string>;
  readonly directories: ReadonlySet<WorkspacePath>;
} {
  const storedRevisions = new Map<WorkspacePath, string>();
  const storedDirectoryPaths = new Set<WorkspacePath>();
  for (const node of stored.payload.nodes) {
    const path = node.data?.['path'];
    if (typeof path !== 'string' || !isWorkspacePath(path)) continue;
    if (node.type === 'FILE') {
      const revision = node.data?.['revision_id'];
      if (typeof revision === 'string' && revision !== '') storedRevisions.set(path, revision);
    } else if (node.type === 'DIRECTORY') {
      storedDirectoryPaths.add(path);
    }
  }
  for (const state of stored.states) {
    if (state.revision_id !== '') storedRevisions.set(state.file, state.revision_id);
  }
  for (const path of stored.directories) {
    if (isWorkspacePath(path)) storedDirectoryPaths.add(path);
  }
  return { revisions: storedRevisions, directories: storedDirectoryPaths };
}

export function keptPaths(
  deps: IndexDeps,
  stored: StoredState,
  { result: walkResult, unreadable }: WalkedWorkspace,
): KeptPaths {
  const { revisions, directories } = storedPaths(stored);
  const walkedFilePaths = new Set<string>(walkResult.files.map((file) => file.path));
  const walkedDirectoryPaths = new Set<string>(walkResult.directories.map((dir) => dir.path));
  const keptFiles: TierFile[] = [];
  const keptErrors: KeptError[] = [];
  for (const path of [...revisions.keys()].toSorted(compareCodeUnits)) {
    const covering = coveringOf(unreadable, path);
    const revision = revisions.get(path);
    if (covering === undefined || revision === undefined || walkedFilePaths.has(path)) continue;
    const language = deps.languageOf(path) ?? null;
    const parent = parentOf(path);
    if (parent === undefined) continue;
    keptFiles.push({ path, parent, language, revision_id: revision });
    if (language !== null && deps.codeTier.covers(language)) {
      keptErrors.push({ path, revision, reason: covering.reason });
    }
  }
  const keptDirectories: WalkedDirectory[] = [];
  for (const path of [...directories].toSorted(compareCodeUnits)) {
    if (path === WORKSPACE_ROOT || walkedDirectoryPaths.has(path)) continue;
    const covering = coveringOf(unreadable, path);
    if (covering === undefined || covering.entry !== 'directory') continue;
    const parent = parentOf(path);
    if (parent === undefined) continue;
    keptDirectories.push({ path, parent, unreadable: covering.reason });
  }
  return { files: keptFiles, errors: keptErrors, directories: keptDirectories };
}
