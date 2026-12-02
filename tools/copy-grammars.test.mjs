// U6a.3-3 part 2 (BMO-43; controller decision 112, C-PARSE Q1): tools/copy-grammars.mjs, the last step of
// `bun run compile`. Since BMO-154 unit 2 (decision 180c) it copies the host's native addon, every
// grammar compiled in, from @cpg/parse's native/dist into the extension's install, where the extension
// tells the engine to look; the grammar and runtime .wasm files are no longer copied. Expected values:
// decision 180c, @cpg/parse's NATIVE_ADDONS and the copy's doc comment. The default folder is checked
// by build-inspector.test.mjs ("F5's build task"), which runs compile's steps for real; this file never
// writes there, so the two never race on one file.

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADDONS, copyGrammars, DEFAULT_OUTDIR } from './copy-grammars.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'tools', 'copy-grammars.mjs');
const require = createRequire(import.meta.url);
const { NATIVE_ADDONS } = require('@cpg/parse');
const HOST = `${process.platform}-${process.arch}`;
const ADDON = NATIVE_ADDONS[HOST] ?? '';
// Where `bun run build:native` writes it: native/dist beside the @cpg/parse this repository resolves.
const NATIVE_DIST = join(dirname(require.resolve('@cpg/parse/package.json')), 'native', 'dist');
const BUILT = readFileSync(join(NATIVE_DIST, ADDON));
/** The supported host that is not this one: its addon is never built here. */
const OTHER = Object.keys(NATIVE_ADDONS).find((host) => host !== HOST) ?? '';
// Inside the repository (dist is git-ignored), so a cwd-relative resolution lands somewhere else.
const RELATIVE = `apps/vscode/dist/copy-grammars-test-${String(process.pid)}`;
const RELATIVE_CALL = `${RELATIVE}-call`;

let dir = '';
let elsewhere = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'copy-grammars-'));
  elsewhere = join(dir, 'elsewhere');
  mkdirSync(elsewhere);
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  rmSync(join(REPO, RELATIVE), { recursive: true, force: true });
  rmSync(join(REPO, RELATIVE_CALL), { recursive: true, force: true });
});

const runCli = (args, cwd) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
  return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};
const sameAsBuilt = (file) => readFileSync(file).equals(BUILT);
/** The fragments `error`'s message lacks. */
const lacking = (error, ...fragments) =>
  fragments.filter((f) => !String(error?.message).includes(f));
const rejection = (promise) =>
  promise.then(
    () => undefined,
    (error) => error,
  );

describe('copyGrammars', () => {
  it("restates @cpg/parse's NATIVE_ADDONS, for the extension's apps/vscode/dist/grammars", () => {
    expect([ADDONS, DEFAULT_OUTDIR]).toEqual([NATIVE_ADDONS, 'apps/vscode/dist/grammars']);
    expect(ADDONS).toEqual({
      'linux-x64': 'cpg_parse.linux-x64-gnu.node',
      'darwin-arm64': 'cpg_parse.darwin-arm64.node',
    });
  });

  it("copies this host's addon, byte for byte, into a folder it makes, parents included, and nothing else", async () => {
    const outdir = join(dir, 'made', 'here', 'grammars');
    const file = join(outdir, ADDON);
    expect(await copyGrammars({ outdir })).toEqual({ outdir, files: [file] });
    expect([readdirSync(outdir), sameAsBuilt(file)]).toEqual([[ADDON], true]);
  });

  it('replaces a copy that is already there', async () => {
    const outdir = join(dir, 'stale');
    mkdirSync(outdir);
    writeFileSync(join(outdir, ADDON), 'not an addon');
    await copyGrammars({ outdir });
    expect(sameAsBuilt(join(outdir, ADDON))).toBe(true);
  });

  // Round two (review 9): the function itself resolves, from any cwd, and answers absolute paths.
  it('takes a relative outdir against the repository root, not the cwd', async () => {
    const cwd = process.cwd();
    const outdir = join(REPO, RELATIVE_CALL);
    process.chdir(elsewhere);
    try {
      expect(await copyGrammars({ outdir: RELATIVE_CALL })).toEqual({
        outdir,
        files: [join(outdir, ADDON)],
      });
    } finally {
      process.chdir(cwd);
    }
    expect([sameAsBuilt(join(outdir, ADDON)), existsSync(join(elsewhere, RELATIVE_CALL))]).toEqual([
      true,
      false,
    ]);
  });

  it('a host with no addon is refused, naming it and the supported ones, before anything is written', async () => {
    const outdir = join(dir, 'unsupported');
    const error = await rejection(copyGrammars({ outdir, host: 'win32-x64' }));
    expect(lacking(error, 'win32-x64', 'linux-x64', 'darwin-arm64')).toEqual([]);
    expect(existsSync(outdir)).toBe(false);
  });

  it('an addon never built is refused, naming the missing file and bun run build:native', async () => {
    const outdir = join(dir, 'unbuilt');
    const error = await rejection(copyGrammars({ outdir, host: OTHER }));
    expect(lacking(error, join(NATIVE_DIST, ADDONS[OTHER]), 'bun run build:native')).toEqual([]);
    expect(existsSync(join(outdir, ADDONS[OTHER]))).toBe(false);
  });

  it('rejects when the addon cannot be written', async () => {
    const outdir = join(dir, 'occupied');
    mkdirSync(join(outdir, ADDON), { recursive: true });
    await expect(copyGrammars({ outdir })).rejects.toThrow(ADDON);
  });

  it('rejects when the folder cannot be made', async () => {
    const blocker = join(dir, 'a-file');
    writeFileSync(blocker, '');
    await expect(copyGrammars({ outdir: join(blocker, 'grammars') })).rejects.toThrow(blocker);
  });
});

describe('node tools/copy-grammars.mjs', () => {
  it('takes --outdir relative to the repository root, not the cwd', () => {
    const r = runCli(['--outdir', RELATIVE], elsewhere);
    expect(r).toMatchObject({ status: 0 });
    expect(sameAsBuilt(join(REPO, RELATIVE, ADDON))).toBe(true);
    expect(existsSync(join(elsewhere, RELATIVE))).toBe(false);
  });

  it('exits 1, saying why, when it cannot write', () => {
    const blocker = join(dir, 'another-file');
    writeFileSync(blocker, '');
    const r = runCli(['--outdir', join(blocker, 'grammars')], REPO);
    expect([r.status, r.out.includes(blocker)]).toEqual([1, true]);
  });
});
