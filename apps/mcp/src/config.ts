// The server's config (U10.1.1, C-MCP; ND-1: the store is discovered through config, no daemon). The
// CLI's discovery rule, through @cpg/engine's config functions; the server reads no env.

import { readFile } from 'node:fs/promises';
import {
  ConfigError,
  configFileLayer,
  discoverConfigFile,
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
// REAL
export async function loadConfig(
  workspace: string,
  configFile: string | undefined,
): Promise<LoadedConfig> {
  const file = configFile ?? (await discoverConfigFile(workspace));
  let built: ReturnType<typeof configFileLayer> | undefined;
  if (file !== null) {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (e: unknown) {
      const detail = e instanceof Error ? e.message : String(e);
      throw new ConfigError('', 'file', file, `${file}: cannot read config file: ${detail}`);
    }
    built = configFileLayer(parseConfigFile(text, file), file, { vscodeHost: false });
  }

  const resolved = resolveConfig([
    { layer: 'flag', source: '--workspace', values: { root: workspace } },
    ...(built === undefined ? [] : [built.layer]),
  ]);
  return {
    config: toCpgConfigInput(resolved),
    file,
    warnings: built === undefined ? [] : built.warnings,
  };
}
