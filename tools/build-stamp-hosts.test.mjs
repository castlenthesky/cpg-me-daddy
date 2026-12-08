// BMO-186 (controller decision 347b, addition A): every shipped host that runs the engine derives the
// extraction build, and it covers all the code that decides extraction and resolution. A host is an
// app whose source calls createEngine; each one's built entry loads @cpg/engine as it does at run time
// (createRequire from the entry), indexes a small tree into memory, and every FILE the code tier wrote
// must carry the stamp this test recomputes from the files by build-stamp.ts's spec: the @cpg/*
// closure of the engine's `dependencies` (each package.json and every dist .js file), plus one line per
// grammar the parse service loads. Expected values come from that spec, never from the engine's own
// stamp functions.

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
/** Each host's built entry, the file that loads @cpg/engine at run time. */
const HOSTS = [
  { app: 'cli', entry: 'apps/cli/dist/main.js' },
  { app: 'mcp', entry: 'apps/mcp/dist/main.js' },
  // The VS Code extension runs the engine in this worker_thread, with the addon copied into its
  // install (runtimeDir): the stamp names the addon's file name and bytes, never where it lies.
  { app: 'vscode', entry: 'apps/vscode/dist/engine-worker.js', copiesAddon: true },
];
const HEADLESS = { inspect: false, store: 'memory', vscode: false };
const TARGET = { host: 'localhost', port: 6382, graph: 'cpg' };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const temps = [];
afterAll(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Every file under `dir` at any depth, as absolute paths. */
function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Source files of an app that are not tests. */
function appSources(app) {
  return filesUnder(join(REPO, 'apps', app, 'src')).filter(
    (file) =>
      /\.(ts|tsx|mts|cts)$/.test(file) && !file.includes('.test.') && !file.includes('.test-d.'),
  );
}

/**
 * The spec's package-mode code lines from the engine's manifest: for each package of the @cpg/*
 * closure of `dependencies` (each resolved as node resolves `<name>/package.json` from the manifest
 * naming it), `<name>/package.json <sha>` and `<name>/<path> <sha>` per .js file under its dist.
 */
function specCodeLines(engineManifest) {
  const lines = [];
  const packages = [];
  const queue = [engineManifest];
  while (queue.length > 0) {
    const manifestPath = queue.shift();
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (packages.includes(manifest.name)) continue;
    packages.push(manifest.name);
    const dir = dirname(manifestPath);
    lines.push(`${manifest.name}/package.json ${sha256(readFileSync(manifestPath))}`);
    for (const file of filesUnder(join(dir, 'dist')).filter((f) => f.endsWith('.js'))) {
      lines.push(
        `${manifest.name}/${relative(dir, file).split(sep).join('/')} ${sha256(readFileSync(file))}`,
      );
    }
    const load = createRequire(manifestPath);
    for (const dep of Object.keys(manifest.dependencies ?? {}).filter((n) =>
      n.startsWith('@cpg/'),
    )) {
      queue.push(load.resolve(`${dep}/package.json`));
    }
  }
  return { lines, packages: packages.toSorted(byCodeUnit) };
}

/** The spec's grammar lines: what a parse service built as the code tier builds it loads. */
async function specGrammarLines(engineManifest, runtimeDir) {
  const load = createRequire(engineManifest);
  const parse = load('@cpg/parse');
  const registry = parse.createLanguageRegistry();
  for (const language of parse.BUILTIN_LANGUAGES) registry.register(language);
  registry.freeze();
  const languages = load('@cpg/extract').createExtractor().grammars;
  const service = parse.createParseService({
    registry,
    ...(runtimeDir === undefined ? {} : { runtimeDir }),
  });
  try {
    const errors = await service.ensureReady(languages);
    const loaded = service.provenance();
    return languages.map((language) => {
      const error = errors.find((e) => e.language === language);
      const entry = loaded.find((p) => p.language === language);
      if (error !== undefined) return `grammar ${language} unavailable ${error.code}`;
      if (entry === undefined) return `grammar ${language} unavailable not-loaded`;
      return `grammar ${language} ${entry.packageName} ${entry.packageVersion ?? '-'} ${entry.wasmFile} ${entry.bytesSha256}`;
    });
  } finally {
    service.dispose();
  }
}

const specStamp = (lines) =>
  sha256(
    lines
      .toSorted(byCodeUnit)
      .map((line) => `${line}\n`)
      .join(''),
  );

/**
 * The spec's stamp for `host` as its built entry resolves @cpg/engine; for a host that copies the
 * addon into its install, the addon is copied into a fresh folder that is its runtimeDir.
 */
async function specOf(host) {
  const engineManifest = createRequire(join(REPO, host.entry)).resolve('@cpg/engine/package.json');
  let runtimeDir;
  if (host.copiesAddon === true) {
    const fromEngine = createRequire(engineManifest);
    const addon = fromEngine('@cpg/parse').NATIVE_ADDONS[`${process.platform}-${process.arch}`];
    const parseDir = dirname(fromEngine.resolve('@cpg/parse/package.json'));
    runtimeDir = tempDir('cpg-stamp-grammars-');
    copyFileSync(join(parseDir, 'native', 'dist', addon), join(runtimeDir, addon));
  }
  const code = specCodeLines(engineManifest);
  const grammar = await specGrammarLines(engineManifest, runtimeDir);
  return {
    packages: code.packages,
    grammar,
    runtimeDir,
    stamp: specStamp([...code.lines, ...grammar]),
  };
}

/** Each FILE the code tier wrote (it has a status) as `<path> <extract_build>`. */
async function indexedBuilds(engineModule, runtimeDir) {
  const root = tempDir('cpg-stamp-host-');
  writeFileSync(join(root, 'a.py'), 'def f():\n    return 1\n');
  writeFileSync(join(root, 'b.ts'), "import { g } from './c';\nexport const b = g;\n");
  writeFileSync(join(root, 'c.ts'), 'export const g = 1;\n');
  writeFileSync(join(root, 'notes.md'), '# n\n');
  const engine = engineModule.createEngine(
    { version: '0', consumers: HEADLESS, ...(runtimeDir === undefined ? {} : { runtimeDir }) },
    {},
  );
  const session = await engine.connect(TARGET, { readOnly: false });
  try {
    await engine.index(
      { config: { root }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    const payload = await engine.inspect(session, { root });
    return payload.nodes
      .filter((node) => node.type === 'FILE')
      .map(
        (node) => `${node.data.path} ${node.data.status ?? '-'} ${node.data.extract_build ?? '-'}`,
      )
      .toSorted(byCodeUnit);
  } finally {
    await session.close();
  }
}

describe('every shipped host derives the extraction build (BMO-186, addition A)', () => {
  it('the apps that run the engine are exactly cli, mcp and vscode, and each depends on @cpg/engine', () => {
    const apps = readdirSync(join(REPO, 'apps'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .toSorted(byCodeUnit);
    const running = apps.filter((app) =>
      appSources(app).some((file) => readFileSync(file, 'utf8').includes('createEngine(')),
    );
    const depending = apps.filter((app) => {
      const manifest = JSON.parse(readFileSync(join(REPO, 'apps', app, 'package.json'), 'utf8'));
      return Object.keys(manifest.dependencies ?? {}).includes('@cpg/engine');
    });
    // A new host fails here until it is listed in HOSTS, so its stamp is proven below.
    expect(running).toEqual(HOSTS.map((host) => host.app));
    expect(depending).toEqual(HOSTS.map((host) => host.app));
  });

  for (const host of HOSTS) {
    it(`${host.app}: ${host.entry} writes the spec's stamp on every FILE the code tier wrote, none elsewhere`, async () => {
      const spec = await specOf(host);
      // C1 Q2: the whole closure, resolve and extract included; no host is in it.
      expect(spec.packages).toEqual(
        expect.arrayContaining([
          '@cpg/engine',
          '@cpg/extract',
          '@cpg/model',
          '@cpg/parse',
          '@cpg/resolve',
        ]),
      );
      expect(
        spec.packages.filter((name) => /^@cpg\/(cli|mcp|vscode|inspector)/.test(name)),
      ).toEqual([]);
      // Every shipped grammar loads, so each line names its addon's bytes.
      expect(spec.grammar.filter((line) => line.includes(' unavailable '))).toEqual([]);
      expect(spec.stamp).toMatch(/^[0-9a-f]{64}$/);
      const engineModule = createRequire(join(REPO, host.entry))('@cpg/engine');
      expect(await indexedBuilds(engineModule, spec.runtimeDir)).toEqual([
        `a.py ready ${spec.stamp}`,
        `b.ts ready ${spec.stamp}`,
        `c.ts ready ${spec.stamp}`,
        'notes.md - -',
      ]);
    });
  }

  // Round two (review A8): computed here, never carried over from the cases above.
  it('the three hosts, one install, one stamp', async () => {
    const stamps = [];
    for (const host of HOSTS) {
      // oxlint-disable-next-line no-await-in-loop -- one parse service at a time
      stamps.push((await specOf(host)).stamp);
    }
    expect(stamps).toHaveLength(3);
    expect(new Set(stamps).size).toBe(1);
  });
});
