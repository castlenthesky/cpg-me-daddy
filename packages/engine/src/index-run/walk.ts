// The walk stage: every admitted file's bytes go through the code tier once, then what the walk said
// (unreadable paths, languages without an extractor, code tier failures) becomes the first warnings.

import { WORKSPACE_ROOT } from '@cpg/model';
import { failureWarnings, type CodeTierFailure } from '../code-tier';
import { EngineError } from '../falkor-session';
import type { IndexWalk } from '../port';
import { isPythonProjectFile } from '../python-projects';
import { buildPythonTargets, type PythonTargets } from '../python-versions';
import { decodeConfigText, isTsProjectFile } from '../ts-project';
import {
  walkWorkspace,
  type UnreadablePath,
  type WalkedFile,
  type WalkResult,
} from '../walker/walker';
import type { CodeTierEntry, IndexContext, IndexDeps } from './context';

/** What the walk stage leaves the later ones. */
export interface WalkedWorkspace {
  readonly result: WalkResult;
  /** The report's counts. */
  readonly walk: IndexWalk;
  /** The walk's unreadable paths, by path in code-unit order. */
  readonly unreadable: readonly UnreadablePath[];
  /** The failure groups the warnings have said; the row limit stage adds its own. */
  readonly reportedFailures: Set<string>;
  /** REAL (PV1a): one value for the report, the judging and the watch. */
  readonly pythonTargets: PythonTargets;
}

/**
 * Walks the workspace, keeping each configuration file's text and running the code tier over each
 * covered file. Once the signal aborts it only keeps configuration texts.
 */
export async function walkFiles(deps: IndexDeps, ctx: IndexContext): Promise<WalkResult> {
  const { codeTier, languageOf, locatePython } = deps;
  const { codeResults, configTexts, pyprojectTexts, pythonBytes, req, signal } = ctx;
  return walkWorkspace({
    root: req.config.root,
    languageOf,
    trackedIgnored: await deps.askGit(req.config.root),
    ...(req.config.include !== undefined ? { include: req.config.include } : {}),
    ...(req.config.exclude !== undefined ? { exclude: req.config.exclude } : {}),
    ...(req.config.maxFileSizeBytes !== undefined
      ? { maxFileSizeBytes: req.config.maxFileSizeBytes }
      : {}),
    onFile: async (file, bytes) => {
      ctx.texts?.add(file.path, bytes);
      if (isTsProjectFile(file.path)) configTexts.set(file.path, decodeConfigText(bytes));
      if (isPythonProjectFile(file.path)) pyprojectTexts.set(file.path, decodeConfigText(bytes));
      if (signal.aborted || file.language === null || !codeTier.covers(file.language)) {
        return;
      }
      const coveredFile: WalkedFile & { readonly language: string } = {
        ...file,
        language: file.language,
      };
      const result = await codeTier.run(coveredFile, bytes);
      codeResults.push({ file: coveredFile, result });
      if (
        locatePython !== undefined &&
        coveredFile.language === 'python' &&
        result.kind === 'extracted'
      ) {
        pythonBytes.set(coveredFile.path, bytes);
      }
    },
  });
}

/** The unreadable entry that covers `path`: its own, or a directory's it lies under. */
export function coveringOf(
  unreadable: readonly UnreadablePath[],
  path: string,
): UnreadablePath | undefined {
  return unreadable.find(
    (entry) =>
      entry.path === path ||
      (entry.entry === 'directory' &&
        (entry.path === WORKSPACE_ROOT || path.startsWith(`${entry.path}/`))),
  );
}

/** An unreadable root rejects the run, before any write. */
function assertRootRead(root: string, walkResult: WalkResult): void {
  const rootEntry = walkResult.unreadable.find((entry) => entry.path === WORKSPACE_ROOT);
  if (rootEntry !== undefined) {
    throw new EngineError({
      kind: 'workspace',
      path: root,
      message: `workspace root cannot be read: ${root}: ${rootEntry.reason}`,
    });
  }
}

/** An unreadable configuration file is known to be there, its text unknown. */
function holdUnreadableTexts(ctx: IndexContext, walkResult: WalkResult): void {
  const { configTexts, pyprojectTexts } = ctx;
  for (const entry of walkResult.unreadable) {
    if (entry.entry !== 'file') continue;
    if (isTsProjectFile(entry.path) && !configTexts.has(entry.path)) {
      configTexts.set(entry.path, undefined);
    }
    if (isPythonProjectFile(entry.path) && !pyprojectTexts.has(entry.path)) {
      pyprojectTexts.set(entry.path, undefined);
    }
  }
}

function walkWarnings(
  deps: IndexDeps,
  walkResult: WalkResult,
  unreadable: readonly UnreadablePath[],
): string[] {
  const warnings: string[] = [];
  if (unreadable.length > 0) {
    warnings.push(
      'unreadable, so nothing stored at or under them was removed: ' +
        unreadable.map((entry) => `${entry.path} (${entry.reason})`).join(', '),
    );
  }
  const { failure } = walkResult.trackedIgnored;
  if (failure !== undefined) {
    warnings.push(
      `git could not say which ignored files it tracks, so one that a .gitignore matches is left out: ${failure}`,
    );
  }
  const uncovered = new Set<string>();
  for (const file of walkResult.files) {
    if (file.language !== null && !deps.codeTier.covers(file.language)) {
      uncovered.add(file.language);
    }
  }
  if (uncovered.size > 0) {
    const langs = [...uncovered].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    warnings.push(
      `no extractor for ${langs.join(', ')} (C-PARSE Q2: parseable, not extractable): FILE tier only`,
    );
  }
  return warnings;
}

export function failuresOf(codeResults: readonly CodeTierEntry[]): CodeTierFailure[] {
  const failures: CodeTierFailure[] = [];
  for (const entry of codeResults) {
    if (entry.result.kind === 'failed') {
      failures.push({
        path: entry.file.path,
        language: entry.file.language,
        code: entry.result.code,
        message: entry.result.message,
      });
    }
  }
  return failures;
}

/**
 * Reads the finished walk: rejects on an unreadable root, reports `walked`, and says the walk's
 * warnings. It awaits nothing, so the caller's abort check still follows the walk at once.
 */
export function finishWalk(
  deps: IndexDeps,
  ctx: IndexContext,
  walkResult: WalkResult,
): WalkedWorkspace {
  const { config } = ctx.req;
  assertRootRead(config.root, walkResult);
  ctx.onProgress({ phase: 'walked', filesTotal: walkResult.files.length });
  holdUnreadableTexts(ctx, walkResult);
  const unreadable = walkResult.unreadable.toSorted((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const { stats } = walkResult;
  const walk: IndexWalk = {
    filesSeen: stats.filesSeen,
    filesIndexed: walkResult.files.length - stats.filesUnsupported,
    filesExcluded: stats.filesExcluded,
    filesUnsupported: stats.filesUnsupported,
    filesTooLarge: stats.filesTooLarge,
    filesFailed: stats.filesFailed,
  };
  ctx.warnings.push(...walkWarnings(deps, walkResult, unreadable));
  const reportedFailures = new Set<string>();
  ctx.warnings.push(...failureWarnings(failuresOf(ctx.codeResults), reportedFailures));
  const pythonTargets = buildPythonTargets(ctx.pyprojectTexts, config.pythonRequiresPython);
  return { result: walkResult, walk, unreadable, reportedFailures, pythonTargets };
}
