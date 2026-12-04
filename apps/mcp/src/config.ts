// The server's config (U10.1.1, C-MCP; ND-1: the store is discovered through config, no daemon). The
// CLI's discovery rule, through @cpg/engine's pure config functions; the server reads no env.

import { lstat, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CONFIG_FILE_NAME,
  ConfigError,
  configFileLayer,
  parseConfigFile,
  resolveConfig,
  toCpgConfigInput,
} from '@cpg/engine';
import type { CpgConfigInput } from '@cpg/engine';

export interface LoadedConfig {
  readonly config: CpgConfigInput;
  /** The config file read, absolute; null when none was found. */
  readonly file: string | null;
  /** configFileLayer's warnings (keys a front door ignores), in its order. */
  readonly warnings: readonly string[];
}

/**
 * The resolved config of `workspace` (absolute). Layers: the root as a flag layer (`--workspace`),
 * the file's, then the defaults. The file is `configFile` when given, else the nearest
 * `cpg.config.yaml` in the root or an ancestor, stopping at (and not above) a directory holding
 * `.git`; finding one never moves the root (C-CLI workspace_root). Rejects with a ConfigError when
 * the file cannot be read (naming its path) or when parseConfigFile/resolveConfig refuse it.
 */
// SEAT
export async function loadConfig(
  workspace: string,
  configFile: string | undefined,
): Promise<LoadedConfig> {
  void [lstat, readFile, stat, dirname, join, CONFIG_FILE_NAME, ConfigError, configFileLayer];
  void [parseConfigFile, resolveConfig, toCpgConfigInput, workspace, configFile];
  return Promise.reject(new Error('SEAT: loadConfig (U10.1.1)'));
}
