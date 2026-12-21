// The search for cpg.config.yaml that every front door runs (C-CLI workspace_root, I-2). It only looks:
// the front door reads the file.

import { lstat, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CONFIG_FILE_NAME } from './file';

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The nearest config file at `dir` or an ancestor, stopping at (and not above) a directory holding `.git`. */
export async function discoverConfigFile(dir: string): Promise<string | null> {
  const candidate = join(dir, CONFIG_FILE_NAME);
  if (await isFile(candidate)) return candidate;
  if (await exists(join(dir, '.git'))) return null;
  const parent = dirname(dir);
  if (parent === dir) return null;
  return discoverConfigFile(parent);
}
