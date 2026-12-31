// The configuration stage: the ambient .d.ts channels, the TypeScript project (with its linker files
// and extends targets), the manifests the run will write, and the package scope they give.

import type { FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { TsProjectConfig } from '@cpg/resolve';
import { readAmbient } from '../ambient';
import type { DeclaredNames } from '../checker-answers';
import { isNpmManifest } from '../manifests';
import { packageScopeOf, type PackageScope } from '../package-imports';
import { isPyprojectFile } from '../python-versions';
import {
  buildTsProject,
  decodeConfigText,
  tsProjectWarnings,
  unreadLinkerFiles,
  type LinkerWalk,
} from '../ts-project';
import { createAdmission } from '../walker/admission';
import { DEFAULT_MAX_FILE_SIZE_BYTES } from '../walker/defaults';
import type { WalkedFile, WalkResult } from '../walker/walker';
import { createWatchProbe, lookLinkerFile, revisionOf, type NodeWatchProbe } from '../watch-probe';
import type { IndexContext, IndexDeps } from './context';
import type { WalkedWorkspace } from './walk';

export interface ProjectConfiguration {
  /** REAL (BMO-237, decision 428): each source .d.ts's augmentation channel, no node. */
  readonly ambient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  readonly ambientRevisions: ReadonlyMap<WorkspacePath, string>;
  /** What the stubs and declaration files name; none without a checker's texts. */
  readonly declared: DeclaredNames;
  /** The root linker files on disk the walk did not read, each with its reason. */
  readonly configUnread: ReadonlyMap<WorkspacePath, string>;
  readonly tsProject: TsProjectConfig;
  /** Schema version 15 (ND-17): each walked package.json and pyproject.toml, one replace-file each. */
  readonly manifestFiles: readonly WalkedFile[];
  readonly packageScope: PackageScope;
  /**
   * Each extends target that was another text, or none, when it was read again after the walk: the revision its
   * FILE carries, the second text's, or the walk's when there was none.
   */
  readonly readOtherwise: ReadonlyMap<WorkspacePath, string>;
}

/**
 * Reads, into `texts`, every extends target `buildTsProject` names (its `wanted` set) that the walk
 * admitted and `texts` lacks, until none is new (decisions 470 (e) and 473): a target may itself
 * extend another. A file the probe cannot read is held as `undefined`. Resolves with `readOtherwise`: the
 * file may have changed since the walk hashed it (C-WATCH INV-26), and `onOther` is given its text then.
 */
async function readExtendsTargets(
  texts: Map<WorkspacePath, string | undefined>,
  root: string,
  unread: ReadonlyMap<WorkspacePath, string>,
  walked: ReadonlyMap<WorkspacePath, string>,
  probe: NodeWatchProbe,
  onOther: (path: WorkspacePath, bytes: Uint8Array) => void,
): Promise<ReadonlyMap<WorkspacePath, string>> {
  const readOtherwise = new Map<WorkspacePath, string>();
  for (;;) {
    const wanted = new Set<WorkspacePath>();
    buildTsProject(texts, root, unread, wanted);
    const fresh = [...wanted].filter((path) => !texts.has(path) && walked.has(path));
    if (fresh.length === 0) return readOtherwise;
    // oxlint-disable-next-line no-await-in-loop -- each round's reads name the next round's targets
    const read = await Promise.all(
      fresh.map(async (path) => {
        const first = walked.get(path) ?? '';
        try {
          const bytes = await probe.read(path);
          const revision = revisionOf(bytes);
          if (revision !== first) {
            readOtherwise.set(path, revision);
            onOther(path, bytes);
          }
          return decodeConfigText(bytes);
        } catch {
          readOtherwise.set(path, first);
          return undefined;
        }
      }),
    );
    fresh.forEach((path, index) => texts.set(path, read[index]));
  }
}

/** Reads the workspace's configuration, adding the extends targets to `ctx.configTexts`. */
export async function readConfiguration(
  deps: IndexDeps,
  ctx: IndexContext,
  walkResult: WalkResult,
): Promise<ProjectConfiguration> {
  const { configTexts, pyprojectTexts } = ctx;
  const { config } = ctx.req;
  const { channels: ambient, revisions: ambientRevisions } = await readAmbient(
    config,
    deps.languageOf,
    deps.codeTier,
    walkResult.trackedIgnored,
    ctx.texts?.add,
  );
  ctx.texts?.setWalk(walkResult);

  const linkerProbe = createWatchProbe(config.root);
  const linkerAdmission = createAdmission({ ...config, gitignore: walkResult.gitignore });
  const linkerWalk: LinkerWalk = {
    check: (path, sizeBytes) => linkerAdmission.check(path, 'file', sizeBytes),
    ignored: (path) => walkResult.gitignore.ignores(path, false),
    maxFileSizeBytes: config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
  };
  const configUnread = await unreadLinkerFiles(
    configTexts,
    (path) => lookLinkerFile(linkerProbe, path),
    linkerWalk,
  );
  const readOtherwise = await readExtendsTargets(
    configTexts,
    config.root,
    configUnread,
    new Map(walkResult.files.map((file) => [file.path, file.revision_id])),
    linkerProbe,
    (path, bytes) => ctx.texts?.replace(path, bytes),
  );
  const tsProject = buildTsProject(configTexts, config.root, configUnread);
  ctx.warnings.push(...tsProjectWarnings(tsProject));
  const manifestFiles = walkResult.files.filter(
    (file) => isNpmManifest(file.path) || isPyprojectFile(file.path),
  );
  const packageScope = packageScopeOf(tsProject, pyprojectTexts);
  return {
    ambient,
    ambientRevisions,
    declared: ctx.texts?.declared() ?? new Map(),
    configUnread,
    tsProject,
    manifestFiles,
    packageScope,
    readOtherwise,
  };
}

/**
 * REAL (C-WATCH INV-26, loop 15 decision 711): the walk with each file that was read again as another text at
 * the revision of that text, the one its links come from. A code file's own facts are of the walk's text and at
 * its revision, so verify finds them stale and the next index or watch rebuilds them.
 */
export function atReadRevisions(
  walked: WalkedWorkspace,
  { readOtherwise }: Pick<ProjectConfiguration, 'readOtherwise'>,
): WalkedWorkspace {
  const files = walked.result.files.map((file) => ({
    ...file,
    revision_id: readOtherwise.get(file.path) ?? file.revision_id,
  }));
  return { ...walked, result: { ...walked.result, files } };
}
