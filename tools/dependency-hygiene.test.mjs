// BMO-220 (controller decisions 180c/180d; owner decision 369): grammars are compiled into the native
// addon, so web-tree-sitter and @vscode/tree-sitter-wasm are the equivalence suite's oracle only. They
// leave every runtime `dependencies` list: web-tree-sitter moves to @cpg/parse's devDependencies, and
// @cpg/engine drops @vscode/tree-sitter-wasm (nothing at run time loads it or calls resolveGrammarDir).
// The oracle stays installed and pinned for the test suites (C-PARSE pins both versions). Expected
// values come from the ticket's acceptance criteria, never from running the change.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WASM = '@vscode/tree-sitter-wasm';
const WTS = 'web-tree-sitter';

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A JSON (or JSONC: comments, trailing commas, as bun.lock and knip.json are) file under ROOT. */
function readJsonc(path) {
  const text = readFileSync(join(ROOT, path), 'utf8');
  const { config, error } = ts.parseConfigFileTextToJson(path, text);
  if (error !== undefined || !isRecord(config)) throw new Error(`${path}: not a JSON object`);
  return config;
}

/** A section of an object (`dependencies`, a workspace entry...), `{}` when absent. */
const section = (o, key) => (isRecord(o[key]) ? o[key] : {});

describe('BMO-220: the oracle packages leave the runtime dependency lists', () => {
  it('@cpg/parse lists web-tree-sitter only as a devDependency', () => {
    const parse = readJsonc('packages/parse/package.json');
    expect(section(parse, 'dependencies')).toStrictEqual({ '@cpg/model': '*' });
    // Decision NET-1: tree-sitter-c-sharp ships the csharp oracle wasm, a devDependency like the others.
    expect(section(parse, 'devDependencies')).toStrictEqual({
      [WASM]: '0.3.1',
      'tree-sitter-c-sharp': '0.25.0',
      [WTS]: '0.27.0',
    });
  });

  it('@cpg/engine no longer declares @vscode/tree-sitter-wasm', () => {
    const engine = readJsonc('packages/engine/package.json');
    expect(Object.hasOwn(section(engine, 'dependencies'), WASM)).toBe(false);
    expect(Object.hasOwn(section(engine, 'devDependencies'), WASM)).toBe(false);
    expect(section(engine, 'dependencies')).toStrictEqual({
      '@cpg/extract': '*',
      '@cpg/falkordb-service': '*',
      '@cpg/model': '*',
      '@cpg/parse': '*',
      '@cpg/resolve': '*',
      '@cpg/sink': '*',
      '@cpg/store': '*',
      '@cpg/watch': '*',
      yaml: '2.9.1',
      zod: '4.6.7',
    });
  });

  // Loop 15 decisions 696 and 729: ty took its place, and it is an outside judge of the tests alone, which uv
  // installs. A dependency would come back into every install of cpg (some 60 MB), used by nothing.
  it('no manifest, nor the lockfile, nor knip names basedpyright', () => {
    const manifests = [
      'package.json',
      ...['apps', 'packages'].flatMap((dir) =>
        readdirSync(join(ROOT, dir)).map((name) => `${dir}/${name}/package.json`),
      ),
    ].filter((path) => existsSync(join(ROOT, path)));
    expect(manifests).toContain('packages/engine/package.json');
    expect(manifests).toContain('apps/vscode/package.json');
    const named = [...manifests, 'bun.lock', 'knip.json'].filter((path) =>
      readFileSync(join(ROOT, path), 'utf8').includes('basedpyright'),
    );
    expect(named).toEqual([]);
  });

  // The one word is still right in the refusal of the old key, so the names it had in code are looked for.
  it('no code but a test names what basedpyright had: its link, its search, its two engine members, its bench', () => {
    const names =
      'BasedpyrightResolver|(locate|bundled|create)Basedpyright|locateChecker|createChecker|checker-latency';
    const { status, stdout } = spawnSync(
      'git',
      ['grep', '-lE', names, '--', 'package.json', 'packages', 'apps', 'bench', ':!*.test.*'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    expect(stdout).toBe('');
    expect(status).toBe(1); // git grep: 1 is no match, more is a failure
  });

  it("bun.lock's workspace entries match the manifests", () => {
    const workspaces = section(readJsonc('bun.lock'), 'workspaces');
    const engine = section(workspaces, 'packages/engine');
    const parse = section(workspaces, 'packages/parse');
    expect(engine['name']).toBe('@cpg/engine');
    expect(Object.hasOwn(section(engine, 'dependencies'), WASM)).toBe(false);
    expect(Object.hasOwn(section(engine, 'devDependencies'), WASM)).toBe(false);
    expect(parse['name']).toBe('@cpg/parse');
    expect(section(parse, 'devDependencies')[WTS]).toBe('0.27.0');
    expect(Object.hasOwn(section(parse, 'dependencies'), WTS)).toBe(false);
  });

  it('knip no longer exempts the dropped dependency, and its comment is gone', () => {
    const engine = section(section(readJsonc('knip.json'), 'workspaces'), 'packages/engine');
    const ignored = Array.isArray(engine['ignoreDependencies']) ? engine['ignoreDependencies'] : [];
    expect(ignored).not.toContain(WASM);
    const text = readFileSync(join(ROOT, 'knip.json'), 'utf8');
    expect(text).not.toContain('Unread since sprint 82');
    expect(text).not.toContain('BMO-154 unit 3 drops the dependency');
  });

  // Stripping the oracle's pins, or extract's test-only copy, would break the equivalence suite and
  // the extractor's grammar tests. Red before the move only on web-tree-sitter's devDependencies pin.
  it('the dev-only oracle stays installed and pinned for the test suites', () => {
    const parse = readJsonc('packages/parse/package.json');
    expect(section(parse, 'devDependencies')[WASM]).toBe('0.3.1');
    expect(section(parse, 'devDependencies')[WTS]).toBe('0.27.0');
    const extract = readJsonc('packages/extract/package.json');
    expect(section(extract, 'dependencies')).toStrictEqual({ '@cpg/model': '*' });
    expect(section(extract, 'devDependencies')).toStrictEqual({
      '@cpg/parse': '*',
      [WASM]: '0.3.1',
    });
  });
});
