// The report stage: IndexRun, the report beside what a watch starts from, for a finished run and for
// one interrupted before it wrote.

import type { ExtractedFile } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { errorReason } from '../code-tier';
import { compactFile, type HeldFile } from '../held-files';
import type {
  FloorUnknown,
  IndexedFile,
  IndexPythonReport,
  NewerSyntax,
  PythonTargetReport,
} from '../port';
import type { PythonTarget, PythonTargets } from '../python-versions';
import type { WalkedFile, WalkResult } from '../walker/walker';
import type { IndexRun } from '../watch-batch/deps';
import type { IndexContext, IndexDeps } from './context';
import { syntaxErrorsOf } from './judge';
import type { WalkedWorkspace } from './walk';
import type { IndexStages, WrittenGraph } from './write';

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function targetRank(t: PythonTarget): number {
  return t.source === 'config' ? 0 : t.source === 'default' ? 2 : 1;
}

/**
 * REAL (BMO-160 1a R3, R7, R8): IndexReport.python over the walk's Python files. Targets: one entry per
 * distinct target object, `config` first, then pyproject paths by code unit, `default` last. A file with
 * a syntaxError is floor-unknown and never newer-syntax; the others are newer-syntax when their floor
 * is after their target's first release. Both lists are in path order.
 */
function pythonReport(
  walked: readonly WalkedFile[],
  targets: PythonTargets,
  extracted: readonly ExtractedFile[],
  syntaxErrors: ReadonlyMap<WorkspacePath, string>,
): Omit<IndexPythonReport, 'validity'> {
  const floors = new Map<WorkspacePath, NonNullable<ExtractedFile['pythonFloor']>>();
  for (const file of extracted) {
    if (file.pythonFloor !== undefined) floors.set(file.path, file.pythonFloor);
  }
  const counts = new Map<PythonTarget, number>();
  const newerSyntax: NewerSyntax[] = [];
  const floorUnknown: FloorUnknown[] = [];
  const pythonFiles = walked.filter((f) => f.language === 'python').toSorted(byPath);
  for (const file of pythonFiles) {
    const target = targets.targetOf(file.path);
    counts.set(target, (counts.get(target) ?? 0) + 1);
    const lowest = target.releases[0];
    const damage = syntaxErrors.get(file.path);
    if (damage !== undefined) {
      floorUnknown.push({ path: file.path, damagedAt: damage.split(' ')[0] ?? damage });
      continue;
    }
    const floor = floors.get(file.path);
    if (floor !== undefined && lowest !== undefined && floor.release > lowest) {
      newerSyntax.push({
        path: file.path,
        floor: floor.release,
        form: floor.form,
        at: floor.at,
        lowest,
      });
    }
  }
  const reports: PythonTargetReport[] = [...counts]
    .toSorted(
      ([a], [b]) =>
        targetRank(a) - targetRank(b) || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
    )
    .map(([t, files]) => ({ source: t.source, releases: t.releases, note: t.note, files }));
  return { targets: reports, newerSyntax, floorUnknown };
}

/** The last warning of a run that indexed nothing. */
function warnNothingIndexed(ctx: IndexContext, { walk }: WalkedWorkspace): void {
  if (walk.filesIndexed === 0) {
    ctx.warnings.push(`no files indexed under ${ctx.req.config.root}`);
  }
}

/** One warning per language the extractor does not read whole yet (FILE.unextracted, loop 13 decision 630). */
function warnUnextracted(ctx: IndexContext, extractedFiles: readonly ExtractedFile[]): void {
  const missing = new Map<string, readonly string[]>();
  for (const { grammarId, unextracted } of extractedFiles) {
    if (unextracted !== undefined) missing.set(grammarId, unextracted);
  }
  for (const [grammarId, kinds] of missing) {
    ctx.warnings.push(
      `${grammarId}: ${kinds.join(', ')} not extracted yet, so its FILEs are not ready`,
    );
  }
}

/** The run of an index whose signal aborted during the walk: it wrote nothing and judged nothing. */
export function interruptedRun(
  deps: IndexDeps,
  ctx: IndexContext,
  walked: WalkedWorkspace,
): IndexRun {
  const { req, warnings } = ctx;
  warnNothingIndexed(ctx, walked);
  return {
    report: {
      root: req.config.root,
      walk: walked.walk,
      files: [],
      nodesWritten: 0,
      edgesWritten: 0,
      durationMs: performance.now() - ctx.start,
      dryRun: req.session === null,
      interrupted: true,
      warnings,
      // REAL: nothing was written, so no target was.
      target: null,
      consumers: [],
      // REAL (BMO-160 1a R3, R8): an interrupted run reports no Python target and no file.
      // REAL (PV1a): an interrupted run judges nothing.
      python: {
        targets: [],
        newerSyntax: [],
        floorUnknown: [],
        validity: { state: deps.locatePython !== undefined ? 'on' : 'off', releases: [] },
      },
      unreadable: walked.unreadable,
    },
    walk: walked.result,
    // REAL
    heldCode: new Map(),
    reportedFailures: walked.reportedFailures,
    heldFiles: new Map(),
    resolved: new Map(),
    unresolved: [],
    failedFiles: [],
    configTexts: new Map(),
    configUnread: new Map(),
    readOtherwise: new Map(),
    pyprojectTexts: new Map(),
    // REAL (BMO-237, decision 428): an interrupted run reads no ambient file.
    ambient: new Map(),
    ambientRevisions: new Map(),
    declared: new Map(),
    // REAL (PV1a)
    pythonTargets: walked.pythonTargets,
  };
}

/** One entry per walked file with a language, by path. */
function indexedFiles(
  ctx: IndexContext,
  walkResult: WalkResult,
  extractedFiles: readonly ExtractedFile[],
  { fileCounts }: WrittenGraph,
): IndexedFile[] {
  const syntaxErrors = syntaxErrorsOf(extractedFiles);
  const errorReasons = new Map<WorkspacePath, string>();
  for (const entry of ctx.codeResults) {
    if (entry.result.kind === 'failed')
      errorReasons.set(entry.file.path, errorReason(entry.result.code, entry.result.message));
  }
  return walkResult.files
    .filter((f) => f.language !== null)
    .map((f) => {
      const counts = fileCounts.get(f.path);
      const syntaxError = syntaxErrors.get(f.path);
      const failedReason = errorReasons.get(f.path);
      return {
        path: f.path,
        revision_id: f.revision_id,
        nodes: counts?.nodes ?? 0,
        edges: counts?.edges ?? 0,
        ...(syntaxError !== undefined ? { syntaxError } : {}),
        ...(failedReason !== undefined ? { errorReason: failedReason } : {}),
      };
    })
    .toSorted(byPath);
}

/** The run of an index that wrote: reports `written`, then builds its IndexRun. */
export function finishedRun(
  deps: IndexDeps,
  ctx: IndexContext,
  { walked, configuration, judged, pass }: IndexStages,
  written: WrittenGraph,
): IndexRun {
  const { req, warnings } = ctx;
  const { result: walkResult, pythonTargets } = walked;
  const { extractedFiles } = judged;
  warnNothingIndexed(ctx, walked);
  warnUnextracted(ctx, extractedFiles);
  ctx.onProgress({ phase: 'written', filesTotal: walkResult.files.length });
  const files = indexedFiles(ctx, walkResult, extractedFiles, written);
  const heldFiles = new Map<WorkspacePath, HeldFile>();
  if (req.session !== null) {
    for (const file of extractedFiles) {
      heldFiles.set(file.path, compactFile(file));
    }
  }
  return {
    report: {
      root: req.config.root,
      walk: walked.walk,
      files,
      nodesWritten: written.nodesWritten,
      edgesWritten: written.edgesWritten,
      durationMs: performance.now() - ctx.start,
      dryRun: req.session === null,
      interrupted: false,
      warnings,
      // REAL: the FalkorDB endpoint the session wrote; the memory store dials none.
      target: req.session !== null ? deps.targetOf(req.session) : null,
      consumers: req.session === null ? [] : deps.writtenIds(),
      // REAL (BMO-160 1a R2, R3, R7, R8)
      // REAL (PV1a): validity is the judging's report (EngineDeps.locatePython).
      python: {
        ...pythonReport(walkResult.files, pythonTargets, extractedFiles, judged.treeDamage),
        validity: judged.validity,
      },
      unreadable: walked.unreadable,
    },
    walk: walkResult,
    // REAL
    heldCode: written.heldCode,
    reportedFailures: walked.reportedFailures,
    heldFiles,
    resolved: pass.kind === 'resolved' ? pass.batches : new Map(),
    reads: pass.kind === 'resolved' ? pass.reads : undefined,
    tallies: pass.kind === 'resolved' ? pass.tallies : undefined,
    unresolved: pass.kind === 'failed' ? pass.unresolved : [],
    failedFiles: pass.kind === 'resolved' ? pass.failedFiles : [],
    configTexts: ctx.configTexts,
    // REAL (sprint W1, round two): unreadLinkerFiles' result.
    configUnread: configuration.configUnread,
    readOtherwise: configuration.readOtherwise,
    // REAL (schema version 15, ND-17, U5b)
    pyprojectTexts: ctx.pyprojectTexts,
    // REAL (BMO-237, decision 428)
    ambient: configuration.ambient,
    ambientRevisions: configuration.ambientRevisions,
    declared: configuration.declared,
    // REAL (PV1a)
    pythonTargets,
  };
}
