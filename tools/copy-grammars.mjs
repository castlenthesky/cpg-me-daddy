#!/usr/bin/env node
// `bun run compile`'s last step (U6a.3-3 part 2, BMO-43; controller decision 112, C-PARSE Q1; BMO-154
// unit 2, decision 180c): copies the parser the extension's code tier loads into the extension's own
// install, so a VSIX finds it beside its build and never through node_modules. Since BMO-154 unit 2 that
// is the native addon, every grammar compiled in, which replaces the grammar and runtime .wasm files
// copied before. The extension names the folder as the parse service's runtimeDir
// (apps/vscode/src/extension.ts). This host's addon only: both platforms in one VSIX are unit 3.
//
// Usage: node tools/copy-grammars.mjs [--outdir <path>]

import { access, copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** The addon file for each supported `${platform}-${arch}`: @cpg/parse's NATIVE_ADDONS, restated. */
export const ADDONS = {
  'linux-x64': 'cpg_parse.linux-x64-gnu.node',
  'darwin-arm64': 'cpg_parse.darwin-arm64.node',
};

/** Where `bun run compile` copies it, relative to the repository root (the extension's install). */
export const DEFAULT_OUTDIR = 'apps/vscode/dist/grammars';

/**
 * Copies `host`'s addon, ADDONS[host], from `native/dist` beside the package.json of the @cpg/parse this
 * repository resolves (where `bun run build:native` writes it) into `outdir`, absolute or relative to
 * the repository root (never the cwd), making it and its parents first. The copy is byte-identical; a
 * file already there is replaced. Resolves to the absolute `outdir` and the one absolute path written.
 * Rejects, naming the host and the supported ones, for a host ADDONS lacks, before anything is
 * written; rejects naming the missing file and `bun run build:native` when the addon was never built;
 * rejects when the folder or the file cannot be written. The CLI then prints the error and exits 1.
 *
 * @param {{ outdir?: string, host?: string }} [options] `host` defaults to this process's
 *   `${process.platform}-${process.arch}`.
 * @returns {Promise<{ outdir: string, files: string[] }>}
 */
export async function copyGrammars({
  outdir = DEFAULT_OUTDIR,
  host = `${process.platform}-${process.arch}`,
} = {}) {
  const addon = Object.hasOwn(ADDONS, host) ? ADDONS[host] : undefined;
  if (addon === undefined) {
    throw new Error(
      `copy-grammars: no native addon for ${host}; supported: ${Object.keys(ADDONS).join(', ')}`,
    );
  }
  const requireFromHere = createRequire(import.meta.url);
  const parsePackageJson = requireFromHere.resolve('@cpg/parse/package.json');
  const source = join(dirname(parsePackageJson), 'native', 'dist', addon);
  try {
    await access(source);
  } catch (cause) {
    throw new Error(
      `copy-grammars: native addon not built at ${source}; run \`bun run build:native\` first`,
      { cause },
    );
  }
  const targetDir = resolve(ROOT, outdir);
  await mkdir(targetDir, { recursive: true });
  const dest = join(targetDir, addon);
  await copyFile(source, dest);
  return { outdir: targetDir, files: [dest] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { outdir: { type: 'string' } },
  });

  copyGrammars(values.outdir !== undefined ? { outdir: values.outdir } : {}).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
