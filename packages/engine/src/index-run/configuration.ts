// The configuration stage: the ambient .d.ts channels, the TypeScript project (with its linker files
// and extends targets), the manifests the run will write, and the package scope they give.

import type { FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { TsProjectConfig } from '@cpg/resolve';
import { readAmbient } from '../ambient';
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
import { createWatchProbe, lookLinkerFile, type NodeWatchProbe } from '../watch-probe';
import type { IndexContext, IndexDeps } from './context';

export interface ProjectConfiguration {
  /** REAL (BMO-237, decision 428): each source .d.ts's augmentation channel, no node. */
  readonly ambient: ReadonlyMap<WorkspacePath, FileAugmentation>;
  readonly ambientRevisions: ReadonlyMap<WorkspacePath, string>;
  /** The root linker files on disk the walk did not read, each with its reason. */
  readonly configUnread: ReadonlyMap<WorkspacePath, string>;
  readonly tsProject: TsProjectConfig;
  /** Schema version 15 (ND-17): each walked package.json and pyproject.toml, one replace-file each. */
  readonly manifestFiles: readonly WalkedFile[];
  readonly packageScope: PackageScope;
}

/**
 * Reads, into `texts`, every extends target `buildTsProject` names (its `wanted` set) that the walk
 * admitted and `texts` lacks, until none is new (decisions 470 (e) and 473): a target may itself
 * extend another. A file the probe cannot read is held as `undefined`.
 */
async function readExtendsTargets(
  texts: Map<WorkspacePath, string | undefined>,
  root: string,
  unread: ReadonlyMap<WorkspacePath, string>,
  admitted: ReadonlySet<WorkspacePath>,
  probe: NodeWatchProbe,
): Promise<void> {
  for (;;) {
    const wanted = new Set<WorkspacePath>();
    buildTsProject(texts, root, unread, wanted);
    const fresh = [...wanted].filter((path) => !texts.has(path) && admitted.has(path));
    if (fresh.length === 0) return;
    // oxlint-disable-next-line no-await-in-loop -- each round's reads name the next round's targets
    const read = await Promise.all(
      fresh.map(async (path) => {
        try {
          return decodeConfigText(await probe.read(path));
        } catch {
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
  );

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
  await readExtendsTargets(
    configTexts,
    config.root,
    configUnread,
    new Set(walkResult.files.map((file) => file.path)),
    linkerProbe,
  );
  const tsProject = buildTsProject(configTexts, config.root, configUnread);
  ctx.warnings.push(...tsProjectWarnings(tsProject));
  const manifestFiles = walkResult.files.filter(
    (file) => isNpmManifest(file.path) || isPyprojectFile(file.path),
  );
  const packageScope = packageScopeOf(tsProject, pyprojectTexts);
  return { ambient, ambientRevisions, configUnread, tsProject, manifestFiles, packageScope };
}
