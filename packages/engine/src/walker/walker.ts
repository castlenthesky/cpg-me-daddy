// The workspace walker, ported from 27361a3:packages/engine/src/workspace/walker.ts (+ hash.ts).
// The cold walk is the WATCH stage's first batch, so it mints `revision_id` here: the sha256 of the
// raw bytes (a CRLF -> LF edit IS a change).

import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isWorkspacePath, WORKSPACE_ROOT, type WorkspacePath } from '@cpg/model';
import { createAdmission, type AdmissionEntry } from './admission';
import { readPath } from './read-error';
import { createGitignoreRules, GITIGNORE_FILE_NAME, type GitignoreRules } from './gitignore';
import { trackedIgnored as askGit, type TrackedIgnored } from './tracked';

export interface WalkOptions {
  /** Absolute path to the workspace root. */
  readonly root: string;
  /** The language id that claims a path, or undefined. The composition root passes the registry's. */
  readonly languageOf: (path: string) => string | undefined;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly maxFileSizeBytes?: number;
  /**
   * The byte hand-off (controller decision 100): awaited once per emitted file (a `language: null`
   * file included), in walk order, right after its bytes are hashed and before the walk moves on,
   * with the WalkedFile as emitted and the very bytes its revision_id hashes. The walker keeps no
   * bytes, so the hook is the only other reader. A rejection rejects the walk.
   */
  readonly onFile?: (file: WalkedFile, bytes: Uint8Array) => Promise<void>;
  /** Which of the admitted files the walk is about: any other is not read, as if `include` left it out. */
  readonly only?: (path: WorkspacePath) => boolean;
  /** An earlier walk's answer from git, for a second walk of the same run. By default the walk asks git. */
  readonly trackedIgnored?: TrackedIgnored;
}

export interface WalkedFile {
  readonly path: WorkspacePath;
  readonly parent: WorkspacePath;
  /** null when no grammar claims the file; the file is still emitted. */
  readonly language: string | null;
  readonly sizeBytes: number;
  /** Lowercase hex sha256 of the raw bytes. */
  readonly revision_id: string;
}

export interface WalkedDirectory {
  /** `'.'` for the root. */
  readonly path: WorkspacePath;
  /** undefined only for the root. */
  readonly parent: WorkspacePath | undefined;
  /**
   * BMO-188: present when the walk could not list this directory, with the reason (readPath): nothing
   * under it was seen, so nothing under it is known. Absent for a directory it listed.
   */
  readonly unreadable?: string;
}

/** The names of a folder: a regular file's as it is, anything else's, a symlink's too, with a `/` after it. */
export const namesOf = (entries: readonly Dirent[]): readonly string[] =>
  entries.map((entry) => (entry.isFile() ? entry.name : `${entry.name}/`));

/**
 * BMO-188 (controller decisions 348b, 348c): a path the walk could not read. `entry` `'file'`: an
 * admitted file it could not stat or read (also counted in `filesFailed`), or a `.gitignore` it could
 * not read, so its rules were not applied (listed once, even when the walk then reads the file).
 * `entry` `'directory'`: a directory it could not list (the root included). `reason` is readPath's.
 */
export interface UnreadablePath {
  readonly path: WorkspacePath;
  readonly entry: 'file' | 'directory';
  readonly reason: string;
}

/**
 * `filesSeen === files.length + filesExcluded + filesTooLarge + filesFailed` (C-CLI I-20). A file
 * confirmed gone when the walk reads it (readPath `gone`: deleted after its directory was listed) is
 * not seen: the walk is as if its directory had been listed after the delete.
 */
export interface WalkStats {
  /** Every directory in `directories`, the unreadable ones included. */
  readonly directoriesVisited: number;
  /** BMO-188: the directories in `directories` that carry `unreadable`. */
  readonly directoriesUnreadable: number;
  readonly directoriesSkipped: number;
  readonly filesSeen: number;
  readonly filesExcluded: number;
  /** Emitted files with `language: null` (a subset of `files`, not a separate bucket). */
  readonly filesUnsupported: number;
  readonly filesTooLarge: number;
  /** Seen, admitted, but unreadable (readPath `unreadable`: permissions, a lock, an I/O error). */
  readonly filesFailed: number;
  readonly symlinksSkipped: number;
}

export interface WalkResult {
  /** Depth-first, entries sorted by name (UTF-16 code units) within each directory. */
  readonly files: readonly WalkedFile[];
  /** Every visited directory including the root, in the same descent order. */
  readonly directories: readonly WalkedDirectory[];
  /** Every name in each directory it listed, left out or not, as `namesOf` spells them. */
  readonly names: ReadonlyMap<WorkspacePath, readonly string[]>;
  /** The directories excluded, by `exclude` or .gitignore, and so never entered, in walk order. */
  readonly skippedDirectories: readonly WorkspacePath[];
  /** The rules of every .gitignore the walk read, for judging what changes after it. */
  readonly gitignore: GitignoreRules;
  /** What git said of the files it tracks though a .gitignore matches them: `gitignore` keeps to it. */
  readonly trackedIgnored: TrackedIgnored;
  /** BMO-188: every path the walk could not read, in walk order; empty when it read them all. */
  readonly unreadable: readonly UnreadablePath[];
  readonly stats: WalkStats;
}

/**
 * The walk (BMO-79; BMO-188 for what it cannot read). Every read goes through readPath
 * (`./read-error`), so a transient code is read once more and only a confirmed `gone` is a delete:
 * - a directory is listed BEFORE it is added to `directories`. `read`: added, visited, descended.
 *   `unreadable`: added with `unreadable` (its reason), counted in `directoriesUnreadable`, listed in
 *   `unreadable` (`entry: 'directory'`), and not descended. `gone` (deleted after its parent was
 *   listed): neither added nor counted, as if the parent had been listed after the delete. The root
 *   is always added: `unreadable` as any directory is, and `gone` as a root with nothing under it;
 * - a directory's `.gitignore` (a regular file among its entries) is read before any entry is judged.
 *   `unreadable`: listed (`entry: 'file'`) and the walk goes on without its rules; `gone`: no rules;
 * - git is asked once, before anything is judged (`./tracked`): a file it tracks is never left out for a
 *   .gitignore, and an ignored directory that holds one is entered for it. `include` and `exclude` still
 *   apply to it. When git cannot say, the walk goes on by the patterns alone, and the result says why;
 * - an admitted file is stat'ed, then read. `gone` at either: not seen, not counted at all.
 *   `unreadable` at either: seen, counted in `filesFailed`, listed (`entry: 'file'`) unless its
 *   `.gitignore` read already listed it, and never handed to `onFile`. An excluded file is seen and
 *   counted `filesExcluded` without a read.
 */
export async function walkWorkspace(options: WalkOptions): Promise<WalkResult> {
  // REAL
  const trackedIgnored = options.trackedIgnored ?? (await askGit(options.root));
  const gitignore = createGitignoreRules(trackedIgnored.paths);
  const admission = createAdmission({ ...options, gitignore });

  const files: WalkedFile[] = [];
  const directories: WalkedDirectory[] = [];
  const names = new Map<WorkspacePath, readonly string[]>();
  const skippedDirectories: WorkspacePath[] = [];
  const stats = {
    directoriesVisited: 0,
    directoriesSkipped: 0,
    filesSeen: 0,
    filesExcluded: 0,
    filesUnsupported: 0,
    filesTooLarge: 0,
    filesFailed: 0,
    symlinksSkipped: 0,
    directoriesUnreadable: 0,
  };
  const unreadable: UnreadablePath[] = [];

  async function visitDir(
    absDir: string,
    relDir: WorkspacePath,
    parent: WorkspacePath | undefined,
  ): Promise<void> {
    const listing = await readPath(absDir, relDir, () => readdir(absDir, { withFileTypes: true }));
    if (listing.kind === 'gone' && parent !== undefined) {
      return;
    }
    stats.directoriesVisited++;
    if (listing.kind === 'unreadable') {
      stats.directoriesUnreadable++;
      directories.push({ path: relDir, parent, unreadable: listing.reason });
      unreadable.push({ path: relDir, entry: 'directory', reason: listing.reason });
      return;
    }
    directories.push({ path: relDir, parent });
    if (listing.kind === 'gone') {
      return;
    }
    const entries = listing.value;
    names.set(relDir, namesOf(entries));
    let listedGitignore: WorkspacePath | undefined;

    const sorted = entries.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    // Before any entry is judged: the rules cover this directory's own entries. A symlinked
    // .gitignore is not followed, as in git; one that cannot be read adds nothing.
    if (entries.some((entry) => entry.name === GITIGNORE_FILE_NAME && entry.isFile())) {
      const giName =
        relDir === WORKSPACE_ROOT ? GITIGNORE_FILE_NAME : `${relDir}/${GITIGNORE_FILE_NAME}`;
      const giPath = isWorkspacePath(giName) ? giName : undefined;
      const giAbs = join(absDir, GITIGNORE_FILE_NAME);
      const rules = await readPath(giAbs, giPath ?? relDir, () => readFile(giAbs, 'utf8'));
      if (rules.kind === 'read') {
        gitignore.add(relDir, rules.value);
      } else if (rules.kind === 'unreadable' && giPath !== undefined) {
        listedGitignore = giPath;
        unreadable.push({ path: giPath, entry: 'file', reason: rules.reason });
      }
    }

    // Sequential by design: depth-first deterministic ordering across platforms.
    /* oxlint-disable no-await-in-loop */
    for (const entry of sorted) {
      const relPath = relDir === WORKSPACE_ROOT ? entry.name : `${relDir}/${entry.name}`;
      if (!isWorkspacePath(relPath)) {
        continue;
      }
      const absPath = join(absDir, entry.name);

      const kind: AdmissionEntry | undefined = entry.isSymbolicLink()
        ? 'symlink'
        : entry.isDirectory()
          ? 'directory'
          : entry.isFile()
            ? 'file'
            : undefined;
      if (kind === undefined) {
        // Sockets, FIFOs, devices: never source, never worth counting.
        continue;
      }

      const isLeftOut = kind === 'file' && options.only?.(relPath) === false;
      const verdict = isLeftOut ? 'excluded' : admission.check(relPath, kind);
      if (verdict === 'symlink') {
        stats.symlinksSkipped++;
        continue;
      }

      if (kind === 'directory') {
        if (verdict === 'excluded') {
          stats.directoriesSkipped++;
          skippedDirectories.push(relPath);
          continue;
        }
        await visitDir(absPath, relPath, relDir);
        continue;
      }

      if (verdict === 'excluded') {
        stats.filesSeen++;
        stats.filesExcluded++;
        continue;
      }

      const failed = (reason: string): void => {
        stats.filesSeen++;
        stats.filesFailed++;
        if (relPath !== listedGitignore) {
          unreadable.push({ path: relPath, entry: 'file', reason });
        }
      };

      const statted = await readPath(absPath, relPath, () => stat(absPath));
      if (statted.kind === 'gone') {
        continue;
      }
      if (statted.kind === 'unreadable') {
        failed(statted.reason);
        continue;
      }
      const fileStat = statted.value;

      if (admission.check(relPath, 'file', fileStat.size) === 'too-large') {
        stats.filesSeen++;
        stats.filesTooLarge++;
        continue;
      }

      const content = await readPath(absPath, relPath, () => readFile(absPath));
      if (content.kind === 'gone') {
        continue;
      }
      if (content.kind === 'unreadable') {
        failed(content.reason);
        continue;
      }
      const bytes = content.value;
      stats.filesSeen++;

      const language = options.languageOf(relPath) ?? null;
      if (language === null) {
        stats.filesUnsupported++;
      }

      const revision_id = createHash('sha256').update(bytes).digest('hex');
      const file: WalkedFile = {
        path: relPath,
        parent: relDir,
        language,
        sizeBytes: bytes.byteLength,
        revision_id,
      };
      files.push(file);
      await options.onFile?.(file, bytes);
    }
    /* oxlint-enable no-await-in-loop */
  }

  await visitDir(options.root, WORKSPACE_ROOT, undefined);

  return {
    files,
    directories,
    names,
    skippedDirectories,
    gitignore,
    trackedIgnored,
    unreadable,
    stats: { ...stats },
  };
}
