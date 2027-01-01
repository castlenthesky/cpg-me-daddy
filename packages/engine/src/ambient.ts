// Ambient declaration files (BMO-237, controller decision 428): a SOURCE `.d.ts` is one the walker
// excludes only because of its default `'**/*.d.ts'` exclude. The engine reads each for its
// augmentation channel alone: no node, no store write, never part of the ExtractedFileSet.

import type { FileAugmentation } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import type { CodeTier } from './code-tier';
import { DEFAULT_EXCLUDES, DEFAULT_INCLUDES, DEFAULT_MAX_FILE_SIZE_BYTES } from './walker/defaults';
import { compileMatcher } from './walker/glob';
import type { TrackedIgnored } from './walker/tracked';
import { walkWorkspace } from './walker/walker';

/** The channel of a source `.d.ts` that cannot be read (decision 346, fail safe). */
export const DAMAGED_AUGMENTATION: FileAugmentation = { names: [], carries: true, merges: true };

/**
 * REAL (decision 428): the exclude list that admits a source `.d.ts`: `exclude ?? DEFAULT_EXCLUDES`
 * without `'**\/*.d.ts'`, plus `'**\/*.d.ts/'` so that a directory named `x.d.ts` stays pruned.
 */
export function ambientExclude(exclude: readonly string[] | undefined): readonly string[] {
  return [...(exclude ?? DEFAULT_EXCLUDES).filter((p) => p !== '**/*.d.ts'), '**/*.d.ts/'];
}

/** The walk settings `readAmbient` takes: the config's root, include, exclude and size limit. */
export interface AmbientConfig {
  readonly root: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly maxFileSizeBytes?: number;
}

/**
 * REAL (decision 428): the augmentation channel of every source `.d.ts` of the workspace, by path
 * (a file whose channel is undefined is left out). A second walk with `include: ['**\/*.d.ts']` and
 * `ambientExclude`; only paths the config include also matches are read. The walk is given no size
 * limit so that a too-large file reaches `onFile`: it gets the damaged channel unread, as does a
 * file the walk could not read. Nothing is silently dropped. `revisions` is the walk's revision_id
 * of each file it read (the watch seeds its session with them). `trackedIgnored` is what git said to the
 * walk before it. `onText` is given every `.d.ts` it read, for a type checker.
 */
export async function readAmbient(
  config: AmbientConfig,
  languageOf: (path: string) => string | undefined,
  codeTier: Pick<CodeTier, 'augment'>,
  trackedIgnored: TrackedIgnored,
  onText?: (path: WorkspacePath, bytes: Uint8Array) => void,
): Promise<{
  readonly channels: Map<WorkspacePath, FileAugmentation>;
  readonly revisions: Map<WorkspacePath, string>;
}> {
  const out = new Map<WorkspacePath, FileAugmentation>();
  const revisions = new Map<WorkspacePath, string>();
  const configInclude = compileMatcher(config.include ?? DEFAULT_INCLUDES);
  const limit = config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
  const result = await walkWorkspace({
    root: config.root,
    languageOf,
    include: ['**/*.d.ts'],
    exclude: ambientExclude(config.exclude),
    maxFileSizeBytes: Number.MAX_SAFE_INTEGER,
    trackedIgnored,
    onFile: async (file, bytes) => {
      onText?.(file.path, bytes);
      if (!configInclude.test(file.path, false)) return;
      revisions.set(file.path, file.revision_id);
      const channel =
        file.sizeBytes > limit ? DAMAGED_AUGMENTATION : await codeTier.augment(file.path, bytes);
      if (channel !== undefined) out.set(file.path, channel);
    },
  });
  for (const entry of result.unreadable) {
    if (entry.path.endsWith('.d.ts') && configInclude.test(entry.path, false)) {
      out.set(entry.path, DAMAGED_AUGMENTATION);
    }
  }
  return { channels: out, revisions };
}
