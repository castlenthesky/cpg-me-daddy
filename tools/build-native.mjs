#!/usr/bin/env node
// `bun run build:native` (BMO-154): builds the Rust tree-sitter addon in packages/parse/native for
// this host and copies it to packages/parse/native/dist under the name the loader looks for
// (NATIVE_ADDONS in packages/parse/src/native.ts). Two hosts only (decision 170).
// `--if-missing` builds only when dist has no addon for this host: the root test scripts run it so
// vitest outside turbo (a fresh checkout, prove-gates' cases, Stryker) never loads a missing addon.
// turbo's //#build:native runs it without the flag, so an edited crate always rebuilds there.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CRATE = new URL('../packages/parse/native', import.meta.url).pathname;
// cargo's output file and the loader's name for it, per `${platform}-${arch}`.
const HOSTS = {
  'linux-x64': ['libcpg_parse.so', 'cpg_parse.linux-x64-gnu.node'],
  'darwin-arm64': ['libcpg_parse.dylib', 'cpg_parse.darwin-arm64.node'],
};

function fail(message) {
  console.error(`build:native: ${message}`);
  process.exit(1);
}

const host = `${process.platform}-${process.arch}`;
const names = HOSTS[host];
if (!names) fail(`no addon is built for ${host}; supported: ${Object.keys(HOSTS).join(', ')}`);
const addon = join('packages/parse/native/dist', names[1]);
if (process.argv.includes('--if-missing') && existsSync(join(CRATE, 'dist', names[1]))) {
  console.log(`build:native: ${addon} is present (--if-missing)`);
  process.exit(0);
}
// rustup installs cargo here; a non-interactive shell often lacks ~/.cargo/bin on PATH.
const cargo = process.env.CARGO ?? join(homedir(), '.cargo', 'bin', 'cargo');
if (!existsSync(cargo))
  fail(`no cargo at ${cargo}: install Rust with rustup (https://rustup.rs) or set CARGO`);
const manifest = join(CRATE, 'Cargo.toml');
const build = spawnSync(cargo, ['build', '--release', '--locked', '--manifest-path', manifest], {
  stdio: 'inherit',
});
if (build.status !== 0) fail(`cargo build failed (exit ${String(build.status)})`);
mkdirSync(join(CRATE, 'dist'), { recursive: true });
copyFileSync(join(CRATE, 'target', 'release', names[0]), join(CRATE, 'dist', names[1]));
console.log(`build:native: ${addon}`);
