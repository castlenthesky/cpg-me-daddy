// The batch phases about configuration: the Python project files, the TypeScript configuration, the
// ambient `.d.ts` channels (steps 4b and 4c), and the manifests a change of them rewrites.

import { changedPaths, declaredNamesOf, isCheckerInput, isDeclared } from '../checker-answers';
import type { FileAugmentation } from '@cpg/extract';
import { compareCodeUnits, WORKSPACE_ROOT, type WorkspacePath } from '@cpg/model';
import { DAMAGED_AUGMENTATION } from '../ambient';
import { isNpmManifest, npmManifestOp } from '../manifests';
import { pypiManifestOp } from '../pyproject-manifest';
import { isPythonProjectFile } from '../python-projects';
import { isPyprojectFile } from '../python-versions';
import {
  buildTsProject,
  decodeConfigText,
  isTsProjectFile,
  tsProjectWarnings,
  unreadLinkerFiles,
} from '../ts-project';
import { DEFAULT_MAX_FILE_SIZE_BYTES } from '../walker/defaults';
import { lookLinkerFile } from '../watch-probe';
import {
  readText,
  recordCodeWrite,
  removedPathOf,
  type BatchContext,
  type BatchRun,
  type PhaseEnd,
} from './context';
import { parentOf } from './ops';

/**
 * After a configuration change (decisions 470 (e) and 473): builds with a fresh `wanted` set and
 * reads into `texts` each wanted path the texts lack that is a file the walk admits and does not
 * ignore, until none is new (a refused path is looked at once). Returns the final wanted set;
 * undefined when a stop began.
 */
async function readNewExtends(
  run: BatchRun,
  ctx: BatchContext,
  texts: Map<WorkspacePath, string | undefined>,
  unread: ReadonlyMap<WorkspacePath, string>,
): Promise<ReadonlySet<WorkspacePath> | undefined> {
  const { config, probe, linkerWalk: walk, stopped } = run;
  const tried = new Set<WorkspacePath>();
  for (;;) {
    const wanted = new Set<WorkspacePath>();
    buildTsProject(texts, config.root, unread, wanted);
    const fresh = [...wanted].filter((path) => !texts.has(path) && !tried.has(path));
    if (fresh.length === 0) return wanted;
    for (const path of fresh) {
      tried.add(path);
      // oxlint-disable-next-line no-await-in-loop -- one path at a time, as the surrounding reads
      const look = await lookLinkerFile(probe, path);
      if (stopped()) return undefined;
      if (look?.kind !== 'file' || walk.ignored(path)) continue;
      if (walk.check(path, look.sizeBytes) !== 'admitted') continue;
      let text: string | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        text = decodeConfigText((await readText(run, ctx, path)).bytes);
      } catch {
        text = undefined;
      }
      if (stopped()) return undefined;
      texts.set(path, text);
    }
  }
}

/* oxlint-disable no-await-in-loop -- each read and write is awaited before the next (step order) */

/** Step 4c: the batch's Python project texts (schema version 15), before any code write reads them. */
export async function readPythonProjects(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const { heldPyprojectTexts } = run.state;
  const pyTexts = new Map(heldPyprojectTexts);
  for (const change of ctx.batch.changes) {
    const dropAt = removedPathOf(change);
    if (dropAt !== undefined) {
      for (const key of pyTexts.keys()) {
        if (key === dropAt || key.startsWith(`${dropAt}/`)) pyTexts.delete(key);
      }
    }
    if (change.kind === 'deleted' || change.entry !== 'file' || !isPythonProjectFile(change.path)) {
      continue;
    }
    let pyText: string | undefined;
    try {
      pyText = decodeConfigText((await readText(run, ctx, change.path)).bytes);
    } catch {
      pyText = undefined;
    }
    if (run.stopped()) return 'stopped';
    pyTexts.set(change.path, pyText);
  }
  for (const path of new Set([...pyTexts.keys(), ...heldPyprojectTexts.keys()])) {
    const differs =
      pyTexts.get(path) !== heldPyprojectTexts.get(path) ||
      pyTexts.has(path) !== heldPyprojectTexts.has(path);
    if (differs) {
      ctx.configOrigins.add(path);
      ctx.changedProjects = true;
    }
  }
  // The very map otherwise: the pass keeps the Python layout it worked out from it.
  if (ctx.changedProjects) ctx.nextPyprojectTexts = pyTexts;
  return 'done';
}

/** Step 4b: the batch's configuration texts and unread linker files, and its tsProject if changed. */
export async function readConfiguration(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const { config, state, probe, linkerWalk } = run;
  const texts = new Map(state.heldConfigTexts);
  for (const change of ctx.batch.changes) {
    if (run.stopped()) return 'stopped';
    const dropAt = removedPathOf(change);
    if (dropAt !== undefined) {
      for (const key of texts.keys()) {
        if (key === dropAt || key.startsWith(`${dropAt}/`)) {
          texts.delete(key);
          ctx.configOrigins.add(key);
          ctx.changedConfig = true;
        }
      }
    }
    if (
      (change.kind === 'created' || change.kind === 'changed' || change.kind === 'moved') &&
      change.entry === 'file' &&
      (isTsProjectFile(change.path) || state.heldExtends.has(change.path))
    ) {
      let text: string | undefined;
      try {
        text = decodeConfigText((await readText(run, ctx, change.path)).bytes);
      } catch {
        text = undefined;
      }
      if (run.stopped()) return 'stopped';
      texts.set(change.path, text);
      ctx.configOrigins.add(change.path);
      ctx.changedConfig = true;
    }
  }
  const unread = await unreadLinkerFiles(texts, (path) => lookLinkerFile(probe, path), linkerWalk);
  if (run.stopped()) return 'stopped';
  const unreadPaths = new Set<WorkspacePath>([...state.heldConfigUnread.keys(), ...unread.keys()]);
  for (const path of unreadPaths) {
    if (unread.get(path) !== state.heldConfigUnread.get(path)) {
      ctx.configOrigins.add(path);
      ctx.changedConfig = true;
    }
  }
  if (ctx.changedConfig) {
    const wanted = await readNewExtends(run, ctx, texts, unread);
    if (wanted === undefined) return 'stopped';
    for (const path of texts.keys()) {
      if (!isTsProjectFile(path) && !wanted.has(path)) texts.delete(path);
    }
    ctx.nextExtends = wanted;
    ctx.nextConfigTexts = texts;
    ctx.nextConfigUnread = unread;
    ctx.batchTsProject = buildTsProject(texts, config.root, unread);
    ctx.configWarnings = tsProjectWarnings(ctx.batchTsProject);
  }
  return 'done';
}

/** The held channels without those a deleted or moved side file, or directory, took away. */
function keptChannels(run: BatchRun, ctx: BatchContext): Map<WorkspacePath, FileAugmentation> {
  const { batch, sideChanges } = ctx;
  const channels = new Map(run.state.heldAmbient);
  for (const change of [...batch.changes, ...sideChanges]) {
    const dropAt = removedPathOf(change);
    if (dropAt === undefined) continue;
    if (change.entry === 'file' && sideChanges.includes(change)) {
      channels.delete(dropAt);
      continue;
    }
    if (change.entry !== 'directory') continue;
    for (const key of channels.keys()) {
      if (!key.startsWith(`${dropAt}/`)) continue;
      channels.delete(key);
      ctx.configOrigins.add(key);
    }
  }
  return channels;
}

/**
 * BMO-237 (decision 428): re-reads each created or changed side .d.ts, drops each deleted one (and
 * every one under a deleted or moved directory), and compares the channels. Each is an ORIGIN of the
 * batch, its channel changed or not.
 */
export async function readAmbientChannels(run: BatchRun, ctx: BatchContext): Promise<void> {
  const { heldAmbient } = run.state;
  const { sideChanges } = ctx;
  if (sideChanges.length === 0 && !ctx.batch.changes.some((c) => c.entry === 'directory')) return;
  const channels = keptChannels(run, ctx);
  for (const change of sideChanges) {
    ctx.configOrigins.add(change.path);
    if (change.fromPath !== undefined) ctx.configOrigins.add(change.fromPath);
    if (change.kind === 'deleted') continue;
    let channel: FileAugmentation | undefined;
    try {
      const { bytes } = await readText(run, ctx, change.path);
      channel =
        bytes.length > (run.config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES)
          ? DAMAGED_AUGMENTATION
          : await run.deps.codeTier.augment(change.path, bytes);
    } catch {
      channel = DAMAGED_AUGMENTATION;
    }
    if (channel === undefined) channels.delete(change.path);
    else channels.set(change.path, channel);
  }
  const same =
    channels.size === heldAmbient.size &&
    [...channels].every(
      ([path, value]) => JSON.stringify(heldAmbient.get(path)) === JSON.stringify(value),
    );
  if (!same) {
    ctx.changedAmbient = true;
    ctx.nextAmbient = channels;
  }
}

/** Step 4d, with a type checker on: what the batch changed for it, and what its stubs and declaration files name. */
export async function readDeclaredNames(run: BatchRun, ctx: BatchContext): Promise<void> {
  const { deps, state } = run;
  if (deps.isCheckerOn?.() !== true) return;
  const changes = [...ctx.batch.changes, ...ctx.sideChanges];
  const changed = changedPaths(changes, state.held, state.heldDeclared);
  ctx.changedForChecker = changed;
  // The files left stale for one of these name it (ORIGINS).
  for (const path of changed) if (isCheckerInput(path)) ctx.configOrigins.add(path);
  const declared = new Map(state.heldDeclared);
  for (const path of changed) declared.delete(path);
  for (const { kind, entry, path } of changes) {
    if (kind === 'deleted' || entry !== 'file' || !isDeclared(path)) continue;
    try {
      declared.set(path, declaredNamesOf(path, (await readText(run, ctx, path)).bytes));
    } catch {
      // The session reads it again: `readText` has noted it as unread.
      declared.set(path, []);
    }
  }
  ctx.nextDeclared = declared;
}

/**
 * The revision a manifest of the batch carries: that of the text it was made from. One that could not be read has
 * `''`, no text's: at the change's own, the store would keep it when the file reads again, for it compares a
 * manifest's revision and edges, not its status (C-STORE INV-26).
 */
const manifestRevision = (ctx: BatchContext, path: WorkspacePath): string =>
  ctx.read.get(path) ?? '';

/**
 * Schema version 15 (ND-17): on a configuration change, each held package.json's manifest at its
 * revision; the store applies those whose rows or links changed.
 */
export async function writeNpmManifests(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  if (!ctx.changedConfig) return 'done';
  const { deps } = run;
  const manifests = new Map(run.state.heldManifests);
  for (const change of ctx.batch.changes) {
    const dropAt = removedPathOf(change);
    if (dropAt !== undefined) {
      for (const key of manifests.keys()) {
        if (key === dropAt || key.startsWith(`${dropAt}/`)) manifests.delete(key);
      }
    }
    if (change.kind !== 'deleted' && change.entry === 'file' && isNpmManifest(change.path)) {
      manifests.set(change.path, manifestRevision(ctx, change.path));
    }
  }
  ctx.nextManifests = manifests;
  for (const [path, revision] of [...manifests].toSorted(([a], [b]) => compareCodeUnits(a, b))) {
    if (run.stopped()) return 'stopped';
    const build = await deps.extractBuild();
    if (run.stopped()) return 'stopped';
    const writeSeq = deps.nextWriteSeq();
    const dir = parentOf(path);
    const manOp = npmManifestOp(
      path,
      revision,
      ctx.nextConfigTexts.get(path),
      ctx.batchTsProject.packageJsons.get(dir === WORKSPACE_ROOT ? '' : dir),
      writeSeq,
      build,
    );
    run.state.attempted.code.add(path);
    const manReceipt = await run.write(manOp, ctx.attempt);
    recordCodeWrite(ctx, manOp, manReceipt, writeSeq);
  }
  return 'done';
}

/**
 * Schema version 15 (ND-17, U5a): a pyproject.toml's manifest reads its own text alone, so only a
 * batch that creates, changes or moves one writes it.
 */
export async function writePypiManifests(run: BatchRun, ctx: BatchContext): Promise<PhaseEnd> {
  const { deps } = run;
  for (const change of ctx.batch.changes) {
    if (change.kind === 'deleted' || change.entry !== 'file' || !isPyprojectFile(change.path)) {
      continue;
    }
    const build = await deps.extractBuild();
    if (run.stopped()) return 'stopped';
    const writeSeq = deps.nextWriteSeq();
    const pyOp = pypiManifestOp(
      change.path,
      manifestRevision(ctx, change.path),
      ctx.nextPyprojectTexts.get(change.path),
      writeSeq,
      build,
    );
    run.state.attempted.code.add(change.path);
    const pyReceipt = await run.write(pyOp, ctx.attempt);
    recordCodeWrite(ctx, pyOp, pyReceipt, writeSeq);
  }
  return 'done';
}
