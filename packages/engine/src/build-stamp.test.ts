// BMO-186 (controller decisions 347a, 347b): the extraction build stamp. Expected values come from
// the stamp's documented rules (build-stamp.ts docs, the S1 checkpoint as approved in C1, and C1's
// addition A), computed here by hand from the files each test writes: never from a run of the code.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import type { GrammarProvenance, ParseError } from '@cpg/parse';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildStamp,
  codeLines,
  createExtractBuild,
  grammarLines,
  STAMP_MODULE,
} from './build-stamp';
import { EngineError } from './falkor-session';

const sha = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'cpg-stamp-'));
  roots.push(root);
  return root;
}
/** Writes `files` (relative path -> text) under `root`. */
function plant(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    const full = join(root, ...path.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}
const manifest = (name: string, extra: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ name, version: '1.0.0', ...extra }, null, 2)}\n`;

/** What an EngineError engine-rejected from the stamp looks like; anything else fails. */
async function stampRefusal(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof EngineError)) return `not an EngineError: ${String(error)}`;
    if (error.failure.kind !== 'engine-rejected') return `kind ${error.failure.kind}`;
    if (!error.message.startsWith('extraction build: ')) return `message ${error.message}`;
    return 'engine-rejected';
  }
  return 'resolved';
}
/** The message of what `run` throws or rejects with ('resolved' when it does neither). */
async function thrownMessage(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return 'resolved';
}

// ── a package tree, as node_modules holds the engine ──
// The engine names @cpg/extract (hoisted) and a third-party package; @cpg/extract names @cpg/model,
// which is nested under @cpg/extract's own node_modules (resolved from the manifest that names it)
// and names @cpg/extract back (a cycle). devDependencies and an installed @cpg package nobody
// depends on never count. Every file name below is one the rules include or exclude on purpose.
const PACKAGE_TREE: Readonly<Record<string, string>> = {
  'node_modules/@cpg/engine/package.json': manifest('@cpg/engine', {
    dependencies: { '@cpg/extract': 'workspace:*', 'left-pad': '1.0.0' },
    devDependencies: { '@cpg/dev-only': 'workspace:*' },
  }),
  'node_modules/@cpg/engine/dist/index.js': 'exports.index = 1;\n',
  'node_modules/@cpg/engine/dist/build-stamp.js': 'exports.stamp = 1;\n',
  'node_modules/@cpg/engine/dist/sub/deep.js': 'exports.deep = 1;\n',
  'node_modules/@cpg/engine/dist/index.d.ts': 'export declare const index: number;\n',
  'node_modules/@cpg/engine/dist/index.js.map': '{}\n',
  'node_modules/@cpg/engine/dist/.tsbuildinfo': '{}\n',
  'node_modules/@cpg/engine/src/build-stamp.ts': 'export const stamp = 1;\n',
  'node_modules/@cpg/engine/README.md': '# engine\n',
  'node_modules/@cpg/extract/package.json': manifest('@cpg/extract', {
    dependencies: { '@cpg/model': 'workspace:*' },
  }),
  'node_modules/@cpg/extract/dist/python.js': "exports.construct = 'nested def';\n",
  'node_modules/@cpg/extract/node_modules/@cpg/model/package.json': manifest('@cpg/model', {
    dependencies: { '@cpg/extract': 'workspace:*' },
  }),
  'node_modules/@cpg/extract/node_modules/@cpg/model/dist/model.js': 'exports.model = 1;\n',
  'node_modules/left-pad/package.json': manifest('left-pad'),
  'node_modules/left-pad/dist/pad.js': 'exports.pad = 1;\n',
  'node_modules/@cpg/dev-only/package.json': manifest('@cpg/dev-only'),
  'node_modules/@cpg/dev-only/dist/dev.js': 'exports.dev = 1;\n',
  'node_modules/@cpg/unused/package.json': manifest('@cpg/unused'),
  'node_modules/@cpg/unused/dist/unused.js': 'exports.unused = 1;\n',
};
const ENGINE_DIR = 'node_modules/@cpg/engine';
const SELF_DIST = `${ENGINE_DIR}/dist/build-stamp.js`;

/** The package-mode lines the rules give for PACKAGE_TREE, by hand: no path in any of them. */
const file = (path: string): string => PACKAGE_TREE[path] ?? '';
function expectedPackageLines(): string[] {
  return [
    `@cpg/engine/package.json ${sha(file(`${ENGINE_DIR}/package.json`))}`,
    `@cpg/engine/dist/build-stamp.js ${sha(file(SELF_DIST))}`,
    `@cpg/engine/dist/index.js ${sha(file(`${ENGINE_DIR}/dist/index.js`))}`,
    `@cpg/engine/dist/sub/deep.js ${sha(file(`${ENGINE_DIR}/dist/sub/deep.js`))}`,
    `@cpg/extract/package.json ${sha(file('node_modules/@cpg/extract/package.json'))}`,
    `@cpg/extract/dist/python.js ${sha(file('node_modules/@cpg/extract/dist/python.js'))}`,
    `@cpg/model/package.json ${sha(file('node_modules/@cpg/extract/node_modules/@cpg/model/package.json'))}`,
    `@cpg/model/dist/model.js ${sha(file('node_modules/@cpg/extract/node_modules/@cpg/model/dist/model.js'))}`,
  ].toSorted(byCodeUnit);
}

describe('codeLines, package mode: the @cpg closure of @cpg/engine (decision 347b Q2)', () => {
  it('hashes each closure package manifest and every dist .js at any depth, nothing else, in code-unit order', () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const got = codeLines(join(root, SELF_DIST));
    expect(got.mode).toBe('package');
    expect(got.lines).toEqual(expectedPackageLines());
  });

  it('gives the same lines from src/ (vitest) as from dist/: the nearest package.json decides', () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    expect(codeLines(join(root, ENGINE_DIR, 'src', 'build-stamp.ts'))).toEqual({
      mode: 'package',
      lines: expectedPackageLines(),
    });
  });

  it('is path-independent: the same tree at two paths gives the same lines (decision 347b addition B)', () => {
    const first = tempRoot();
    plant(first, PACKAGE_TREE);
    const second = join(tempRoot(), 'deeper', 'elsewhere');
    cpSync(first, second, { recursive: true });
    const a = codeLines(join(first, SELF_DIST));
    const b = codeLines(join(second, SELF_DIST));
    expect(b).toEqual(a);
    expect(a.lines.join('\n')).not.toContain(first);
    expect(b.lines.join('\n')).not.toContain(second);
  });

  it('moves with one byte of a closure file, and only that line moves', () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const before = codeLines(join(root, SELF_DIST)).lines;
    const changed = "exports.construct = 'nested def.';\n";
    plant(root, { 'node_modules/@cpg/extract/dist/python.js': changed });
    const after = codeLines(join(root, SELF_DIST)).lines;
    const moved = after.filter((line) => !before.includes(line));
    expect(moved).toEqual([`@cpg/extract/dist/python.js ${sha(changed)}`]);
    expect(after).toHaveLength(before.length);
  });

  it('a manifest change moves it too (a version bump with no code change)', () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const before = codeLines(join(root, SELF_DIST)).lines;
    const bumped = manifest('@cpg/extract', {
      version: '1.0.1',
      dependencies: { '@cpg/model': 'workspace:*' },
    });
    plant(root, { 'node_modules/@cpg/extract/package.json': bumped });
    expect(codeLines(join(root, SELF_DIST)).lines.filter((l) => !before.includes(l))).toEqual([
      `@cpg/extract/package.json ${sha(bumped)}`,
    ]);
  });

  it('refuses loudly: a closure package with no dist, no .js under dist, not installed, or an unreadable manifest', async () => {
    const noDist = tempRoot();
    plant(noDist, PACKAGE_TREE);
    rmSync(join(noDist, 'node_modules/@cpg/extract/dist'), { recursive: true });
    expect(await stampRefusal(() => codeLines(join(noDist, SELF_DIST)))).toBe('engine-rejected');

    const noJs = tempRoot();
    plant(noJs, PACKAGE_TREE);
    rmSync(join(noJs, 'node_modules/@cpg/extract/dist/python.js'));
    plant(noJs, { 'node_modules/@cpg/extract/dist/python.d.ts': 'export {};\n' });
    expect(await stampRefusal(() => codeLines(join(noJs, SELF_DIST)))).toBe('engine-rejected');

    const missing = tempRoot();
    plant(missing, PACKAGE_TREE);
    rmSync(join(missing, 'node_modules/@cpg/extract'), { recursive: true });
    expect(await stampRefusal(() => codeLines(join(missing, SELF_DIST)))).toBe('engine-rejected');

    const garbled = tempRoot();
    plant(garbled, PACKAGE_TREE);
    plant(garbled, { 'node_modules/@cpg/extract/package.json': '{ not json' });
    expect(await stampRefusal(() => codeLines(join(garbled, SELF_DIST)))).toBe('engine-rejected');
  });
});

describe('codeLines, bundle mode: a bundler inlined the engine (decision 347b addition A)', () => {
  // An extension bundle: its own package.json above dist, a chunk directory, a stale
  // node_modules/@cpg/engine beside it that must not be read (the running code is the bundle).
  // Round two (review B3): the manifest is named as the real extension's is, an @cpg/ name that is
  // not @cpg/engine and that depends on @cpg/engine: only the engine's own name is package mode.
  const BUNDLE_TREE: Readonly<Record<string, string>> = {
    'ext/package.json': manifest('@cpg/vscode-host', {
      main: './dist/extension.js',
      dependencies: { '@cpg/engine': '*' },
    }),
    'ext/dist/extension.js': 'module.exports = { activate() {} };\n',
    'ext/dist/engine-worker.js': 'require("./chunks/engine.js");\n',
    'ext/dist/chunks/engine.js': 'exports.engine = 1;\n',
    'ext/dist/extension.js.map': '{}\n',
    'ext/dist/types.d.ts': 'export {};\n',
    'ext/node_modules/@cpg/engine/package.json': manifest('@cpg/engine'),
    'ext/node_modules/@cpg/engine/dist/index.js': 'exports.stale = 1;\n',
  };

  const bundleFile = (path: string): string => BUNDLE_TREE[path] ?? '';

  it('hashes every .js under the running file directory and that nearest package.json', () => {
    const root = tempRoot();
    plant(root, BUNDLE_TREE);
    expect(codeLines(join(root, 'ext/dist/engine-worker.js'))).toEqual({
      mode: 'bundle',
      lines: [
        `bundle/chunks/engine.js ${sha(bundleFile('ext/dist/chunks/engine.js'))}`,
        `bundle/engine-worker.js ${sha(bundleFile('ext/dist/engine-worker.js'))}`,
        `bundle/extension.js ${sha(bundleFile('ext/dist/extension.js'))}`,
        `bundle/package.json ${sha(bundleFile('ext/package.json'))}`,
      ].toSorted(byCodeUnit),
    });
  });

  it('is path-independent, and moves with one byte of the bundle', () => {
    const first = tempRoot();
    plant(first, BUNDLE_TREE);
    const second = join(tempRoot(), 'x', 'y');
    cpSync(first, second, { recursive: true });
    const a = codeLines(join(first, 'ext/dist/engine-worker.js'));
    expect(codeLines(join(second, 'ext/dist/engine-worker.js'))).toEqual(a);
    plant(second, { 'ext/dist/chunks/engine.js': 'exports.engine = 2;\n' });
    const b = codeLines(join(second, 'ext/dist/engine-worker.js'));
    expect(b.lines.filter((line) => !a.lines.includes(line))).toEqual([
      `bundle/chunks/engine.js ${sha('exports.engine = 2;\n')}`,
    ]);
  });

  it('refuses loudly: no .js beside the running file, or no package.json at or above it', async () => {
    const noJs = tempRoot();
    plant(noJs, { 'app/package.json': manifest('app'), 'app/dist/main.mjs': 'export {};\n' });
    expect(await stampRefusal(() => codeLines(join(noJs, 'app/dist/main.mjs')))).toBe(
      'engine-rejected',
    );
    // Round two (review A7): a running file in a folder that does not exist, right under the
    // filesystem root, so no package.json can be above it whatever TMPDIR's ancestors hold.
    const top = parse(tmpdir()).root;
    const nowhere = join(top, `cpg-stamp-nowhere-${String(process.pid)}`, 'dist', 'main.js');
    expect([existsSync(dirname(dirname(nowhere))), existsSync(join(top, 'package.json'))]).toEqual([
      false,
      false,
    ]);
    expect(await stampRefusal(() => codeLines(nowhere))).toBe('engine-rejected');
  });
});

const provenance = (
  language: string,
  packageVersion: string | undefined,
  bytesSha256: string,
): GrammarProvenance => ({
  language,
  packageName: `tree-sitter-${language}`,
  ...(packageVersion !== undefined ? { packageVersion } : {}),
  wasmFile: 'cpg_parse.linux-x64-gnu.node',
  origin: `/somewhere/absolute/${language}/cpg_parse.linux-x64-gnu.node`,
  bytesSha256,
  abiVersion: 15,
  abiSupported: { minCompatible: 13, languageVersion: 15 },
});

describe('grammarLines: the grammar artifact the parse service actually loaded (decision 347b addition A)', () => {
  it('asks ensureReady once with the languages, then reads provenance: one line per language, in order', async () => {
    const asked: (readonly string[])[] = [];
    let ready = false;
    const errors: ParseError[] = [
      { code: 'grammar-unavailable', language: 'tsx', message: 'no tsx in the addon' },
    ];
    const service = {
      ensureReady: (ids: readonly string[]) => {
        asked.push([...ids]);
        return new Promise<readonly ParseError[]>((resolve) => {
          setTimeout(() => {
            ready = true;
            resolve(errors);
          }, 1);
        });
      },
      provenance: () => {
        if (!ready) throw new Error('provenance read before ensureReady resolved');
        return [
          provenance('javascript', undefined, 'aa'.repeat(32)),
          provenance('rust', '0.1.0', 'bb'.repeat(32)),
          provenance('python', '0.23.6', 'cc'.repeat(32)),
          provenance('typescript', '0.23.2', 'dd'.repeat(32)),
        ];
      },
    };
    const lines = await grammarLines(service, ['python', 'typescript', 'tsx', 'javascript', 'go']);
    expect(asked).toEqual([['python', 'typescript', 'tsx', 'javascript', 'go']]);
    expect(lines).toEqual([
      `grammar python tree-sitter-python 0.23.6 cpg_parse.linux-x64-gnu.node ${'cc'.repeat(32)}`,
      `grammar typescript tree-sitter-typescript 0.23.2 cpg_parse.linux-x64-gnu.node ${'dd'.repeat(32)}`,
      'grammar tsx unavailable grammar-unavailable',
      `grammar javascript tree-sitter-javascript - cpg_parse.linux-x64-gnu.node ${'aa'.repeat(32)}`,
      'grammar go unavailable not-loaded',
    ]);
    expect(lines.join('\n')).not.toContain('/somewhere');
  });

  it('an error wins over a provenance entry for the same language', async () => {
    const service = {
      ensureReady: () =>
        Promise.resolve([
          { code: 'abi-out-of-range' as const, language: 'python', message: 'abi 16' },
        ]),
      provenance: () => [provenance('python', '0.23.6', 'cc'.repeat(32))],
    };
    expect(await grammarLines(service, ['python'])).toEqual([
      'grammar python unavailable abi-out-of-range',
    ]);
  });

  // Round two (review A1): the real service answers a dead addon with runtime-unavailable naming no
  // language, and provenance() then holds nothing: no error names any language, so each is
  // not-loaded.
  it('an error naming no language names none: each language with no provenance entry is not-loaded', async () => {
    const service = {
      ensureReady: () =>
        Promise.resolve([{ code: 'runtime-unavailable' as const, message: 'no addon loaded' }]),
      provenance: () => [provenance('typescript', '0.23.2', 'dd'.repeat(32))],
    };
    expect(await grammarLines(service, ['python', 'typescript'])).toEqual([
      'grammar python unavailable not-loaded',
      `grammar typescript tree-sitter-typescript 0.23.2 cpg_parse.linux-x64-gnu.node ${'dd'.repeat(32)}`,
    ]);
  });

  it('a rejection from ensureReady passes through', async () => {
    const service = {
      ensureReady: () => Promise.reject(new Error('the addon threw')),
      provenance: () => [],
    };
    await expect(grammarLines(service, ['python'])).rejects.toThrow('the addon threw');
  });
});

describe('buildStamp', () => {
  it('is the sha256 hex of the lines in code-unit order, each followed by a newline', () => {
    expect(buildStamp(['b', 'B', 'a'])).toBe(sha('B\na\nb\n'));
    expect(buildStamp(['a', 'b'])).toBe(buildStamp(['b', 'a']));
    expect(buildStamp(['ab'])).not.toBe(buildStamp(['a', 'b']));
    expect(buildStamp([])).toBe(sha(''));
    expect(buildStamp(['grammar python é'])).toBe(sha(Buffer.from('grammar python é\n', 'utf8')));
  });
});

describe('createExtractBuild: the engine default extractBuild', () => {
  const GRAMMAR =
    'grammar python tree-sitter-python 0.23.6 cpg_parse.linux-x64-gnu.node ' + 'c'.repeat(64);

  it('resolves buildStamp over the code lines and the grammar lines', async () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const extractBuild = createExtractBuild(
      () => Promise.resolve([GRAMMAR]),
      join(root, SELF_DIST),
    );
    const expected = sha(
      [...expectedPackageLines(), GRAMMAR]
        .toSorted(byCodeUnit)
        .map((line) => `${line}\n`)
        .join(''),
    );
    expect(await extractBuild()).toBe(expected);
  });

  it('reads the code once per process, but asks the grammars on every call', async () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const answers = [[GRAMMAR], ['grammar python unavailable runtime-unavailable'], [GRAMMAR]];
    let calls = 0;
    const extractBuild = createExtractBuild(
      () => Promise.resolve(answers[calls++] ?? []),
      join(root, SELF_DIST),
    );
    const first = await extractBuild();
    // A code change after the first answer is not seen: the process runs the code it loaded.
    plant(root, { 'node_modules/@cpg/extract/dist/python.js': 'exports.changed = 1;\n' });
    const second = await extractBuild();
    const third = await extractBuild();
    expect(calls).toBe(3);
    expect(second).not.toBe(first);
    expect(third).toBe(first);
  });

  // Post-implementation (V1 gate, check:gates): the code read is the process's, not one engine's.
  // Kept per extractBuild, an engine made after a rebuild stamped code the process does not run.
  it('every extractBuild in the process shares the first code read of its selfFile', async () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const self = join(root, SELF_DIST);
    const first = await createExtractBuild(() => Promise.resolve([GRAMMAR]), self)();
    const changed = { 'node_modules/@cpg/extract/dist/python.js': 'exports.changed = 1;\n' };
    plant(root, changed);
    const later = createExtractBuild(() => Promise.resolve([GRAMMAR]), self);
    expect(await later()).toBe(first);
    // The change is one the stamp sees: the same tree at a path this process never read differs.
    const other = tempRoot();
    plant(other, PACKAGE_TREE);
    plant(other, changed);
    const fresh = createExtractBuild(() => Promise.resolve([GRAMMAR]), join(other, SELF_DIST));
    expect(await fresh()).not.toBe(first);
  });

  it('a failed code read is tried again on the next call', async () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    rmSync(join(root, 'node_modules/@cpg/extract/dist'), { recursive: true });
    const extractBuild = createExtractBuild(
      () => Promise.resolve([GRAMMAR]),
      join(root, SELF_DIST),
    );
    expect(await stampRefusal(extractBuild)).toBe('engine-rejected');
    // Round two (review A2): codeLines' own EngineError passes as it is, never wrapped again.
    const direct = await thrownMessage(() => codeLines(join(root, SELF_DIST)));
    expect(direct.startsWith('extraction build: extraction build: ')).toBe(false);
    expect(await thrownMessage(extractBuild)).toBe(direct);
    plant(root, PACKAGE_TREE);
    expect(await extractBuild()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a grammar rejection is an EngineError engine-rejected, its message starting "extraction build: "', async () => {
    const root = tempRoot();
    plant(root, PACKAGE_TREE);
    const extractBuild = createExtractBuild(
      () => Promise.reject(new Error('ensureReady threw')),
      join(root, SELF_DIST),
    );
    expect(await thrownMessage(extractBuild)).toBe('extraction build: ensureReady threw');
    expect(await stampRefusal(extractBuild)).toBe('engine-rejected');
  });

  it('defaults to this module own file: the repo engine in package mode, its closure holding what decides extraction and resolution', async () => {
    expect(STAMP_MODULE.endsWith(join('packages', 'engine', 'src', 'build-stamp.ts'))).toBe(true);
    const code = codeLines(STAMP_MODULE);
    expect(code.mode).toBe('package');
    const packages = new Set(code.lines.map((line) => line.slice(0, line.indexOf('/', 5))));
    // C1 Q2: resolve's output is part of revision-unchanged, so a resolver fix must rewrite too.
    for (const name of [
      '@cpg/engine',
      '@cpg/extract',
      '@cpg/parse',
      '@cpg/resolve',
      '@cpg/model',
      '@cpg/store',
      '@cpg/sink',
    ]) {
      expect(packages).toContain(name);
    }
    // No front door: those are hosts, not the engine's code.
    for (const host of ['@cpg/cli', '@cpg/mcp', '@cpg/vscode', '@cpg/inspector']) {
      expect(packages).not.toContain(host);
    }
    const stamp = await createExtractBuild(() => Promise.resolve([GRAMMAR]))();
    expect(stamp).toBe(buildStamp([...code.lines, GRAMMAR]));
  });
});

// Post-implementation (V1 sabotage, survivors #7 and #10): two cases the frozen ones left open.
describe('codeLines: any depth under dist, and the manifest beside the running file (V1 sabotage)', () => {
  it('a .js file two directories down under a closure package dist has its line', () => {
    const root = tempRoot();
    const nested = 'exports.nested = 1;\n';
    plant(root, {
      ...PACKAGE_TREE,
      'node_modules/@cpg/extract/dist/rules/python/nested.js': nested,
    });
    expect(codeLines(join(root, SELF_DIST)).lines).toContain(
      `@cpg/extract/dist/rules/python/nested.js ${sha(nested)}`,
    );
  });

  it('a package.json in the running file own directory is the nearest: a bundle at its package root', () => {
    const root = tempRoot();
    const worker = 'exports.engine = 1;\n';
    const own = manifest('@cpg/vscode-host', { main: './engine-worker.js' });
    plant(root, { 'ext/package.json': own, 'ext/engine-worker.js': worker });
    expect(codeLines(join(root, 'ext/engine-worker.js'))).toEqual({
      mode: 'bundle',
      lines: [`bundle/engine-worker.js ${sha(worker)}`, `bundle/package.json ${sha(own)}`].toSorted(
        byCodeUnit,
      ),
    });
  });
});
