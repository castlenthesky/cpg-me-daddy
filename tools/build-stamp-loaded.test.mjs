// BMO-186, controller decision 347c (C2): the stamp's code read describes the code the process runs.
// The engine reads its code once per process, on the tick after build-stamp loads, when the host's
// static module graph is loaded. Each case runs in its own node process from the built dist (package
// mode), so require.cache starts empty there:
// (a) a process that loaded the engine stamps that code even after a covered file changes on disk,
//     while a fresh process loading the changed tree stamps another build: the read is taken at load,
//     not when an engine is made or first asked;
// (b) the read is seen as it happens (the stamp hashes a covered .js with no encoding; the module
//     loader always reads one as utf8), before the process does any work, and after it indexing,
//     verifying, inspecting and watching a tree load no covered module: none enters require.cache
//     later without having been loaded when the read was taken.

import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_MANIFEST = join(REPO, 'packages', 'engine', 'package.json');

const temps = [];
afterAll(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** The engine's @cpg/* closure of `dependencies`, as name -> package directory (its real path). */
function closure() {
  const found = new Map();
  const queue = [ENGINE_MANIFEST];
  while (queue.length > 0) {
    const manifestPath = queue.shift();
    const load = createRequire(manifestPath);
    const manifest = load(manifestPath);
    if (found.has(manifest.name)) continue;
    found.set(manifest.name, realpathSync(dirname(manifestPath)));
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (dep.startsWith('@cpg/')) queue.push(load.resolve(`${dep}/package.json`));
    }
  }
  return found;
}

// The child: loads the engine, waits one macrotask, then runs `mode` and prints one JSON line.
// CommonJS, so its loads are what a host's are.
const CHILD = `
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const [enginePath, mode, arg] = process.argv.slice(1);
const HEADLESS = { inspect: false, store: 'memory', vscode: false };
const TARGET = { host: 'localhost', port: 6382, graph: 'cpg' };
const dirs = mode === 'cache' ? JSON.parse(arg) : [];
const isCovered = (file) =>
  dirs.some((dir) => file.startsWith(dir + path.sep + 'dist' + path.sep) && file.endsWith('.js'));
const covered = () => Object.keys(require.cache).filter(isCovered);
// The covered modules loaded when the stamp first hashes a covered file: the read, as it happens.
let atRead;
const readFileSync = fs.readFileSync;
fs.readFileSync = function (file, options) {
  if (atRead === undefined && options === undefined && typeof file === 'string' && isCovered(file)) {
    atRead = covered();
  }
  return readFileSync.apply(this, arguments);
};
const engineModule = require(enginePath);
function tree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cpg-stamp-loaded-'));
  fs.writeFileSync(path.join(root, 'a.py'), 'import b\\n\\ndef f():\\n    return b.g()\\n');
  fs.writeFileSync(path.join(root, 'b.py'), 'def g():\\n    return 1\\n');
  fs.writeFileSync(path.join(root, 'bad.py'), 'def (:\\n');
  fs.writeFileSync(path.join(root, 'c.ts'), "import { d } from './d';\\nexport const c = d();\\n");
  fs.writeFileSync(path.join(root, 'd.ts'), 'export function d(): number { return 1; }\\n');
  fs.writeFileSync(path.join(root, 'e.tsx'), 'export const E = () => <div />;\\n');
  fs.writeFileSync(path.join(root, 'f.js'), "const { d } = require('./d');\\nmodule.exports = d;\\n");
  fs.writeFileSync(path.join(root, 'notes.md'), '# n\\n');
  return root;
}
async function indexInto(engine, root) {
  const session = await engine.connect(TARGET, { readOnly: false });
  await engine.index({ config: { root }, session, resumeFrom: null }, () => {}, new AbortController().signal);
  return session;
}
async function watchOnce(engine, root) {
  const session = await engine.connect(TARGET, { readOnly: false });
  const controller = new AbortController();
  const events = [];
  let wrote = false;
  const timer = setTimeout(() => controller.abort(), 30000);
  await engine.watch(
    { config: { root, trailingMs: 20, ceilingMs: 200 }, session },
    (event) => {
      events.push(event.kind);
      if (event.kind === 'ready' && !wrote) {
        wrote = true;
        fs.writeFileSync(path.join(root, 'g.py'), 'def h():\\n    return 2\\n');
        fs.writeFileSync(path.join(root, 'd.ts'), 'export function d(): number { return 2; }\\n');
      }
      if (event.kind === 'batch') controller.abort();
    },
    controller.signal,
  );
  clearTimeout(timer);
  await session.close();
  return events;
}
setImmediate(async () => {
  try {
    if (mode === 'stamp') {
      if (arg !== '') fs.appendFileSync(arg, '\\n// changed after the engine loaded\\n');
      const engine = engineModule.createEngine({ version: '0', consumers: HEADLESS }, {});
      const root = tree();
      const session = await indexInto(engine, root);
      const payload = await engine.inspect(session, { root });
      await session.close();
      const builds = payload.nodes
        .filter((node) => node.type === 'FILE' && node.data.status !== undefined)
        .map((node) => node.data.extract_build);
      process.stdout.write(JSON.stringify({ builds: [...new Set(builds)] }) + '\\n');
      return;
    }
    const readBeforeWork = atRead !== undefined;
    const root = tree();
    const engine = engineModule.createEngine({ version: '0', consumers: HEADLESS }, {});
    const session = await indexInto(engine, root);
    const report = await engine.verify(session, { root }, null);
    const payload = await engine.inspect(session, { root });
    await session.close();
    const events = await watchOnce(engine, root);
    const late = covered().filter((file) => atRead === undefined || !atRead.includes(file));
    process.stdout.write(
      JSON.stringify({
        readBeforeWork,
        atRead: atRead ?? [],
        late,
        checks: report.checks.length,
        files: payload.nodes.filter((node) => node.type === 'FILE').length,
        events,
      }) + '\\n',
    );
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: String(error && error.stack) }) + '\\n');
  }
});
`;

/** Runs CHILD with `args`; its one JSON line. `nodePath` lets a copied install find third-party deps. */
function child(args, nodePath) {
  const env = { ...process.env };
  delete env.CPG_GRAMMAR_DIR;
  if (nodePath !== undefined) env.NODE_PATH = nodePath;
  const run = spawnSync(process.execPath, ['-e', CHILD, ...args], {
    cwd: tmpdir(),
    encoding: 'utf8',
    env,
    timeout: 90_000,
  });
  expect({ status: run.status, stderr: run.stderr }).toMatchObject({ status: 0 });
  const result = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}');
  expect(result.error).toBeUndefined();
  return result;
}

/** A copy of the built closure (each package.json and dist, the parse addon) in a fresh node_modules. */
function copiedInstall(packages) {
  const root = tempDir('cpg-stamp-install-');
  for (const [name, dir] of packages) {
    const to = join(root, 'node_modules', ...name.split('/'));
    mkdirSync(to, { recursive: true });
    copyFileSync(join(dir, 'package.json'), join(to, 'package.json'));
    cpSync(join(dir, 'dist'), join(to, 'dist'), { recursive: true });
  }
  const parse = packages.get('@cpg/parse');
  cpSync(
    join(parse, 'native', 'dist'),
    join(root, 'node_modules', '@cpg', 'parse', 'native', 'dist'),
    { recursive: true },
  );
  return root;
}

describe('the stamp reads the code the process runs (BMO-186, decision 347c)', () => {
  it('a process stamps the code it loaded, though a covered file changes after; a fresh process stamps the change', () => {
    const packages = closure();
    const install = copiedInstall(packages);
    const engine = join(install, 'node_modules', '@cpg', 'engine');
    const nodePath = join(REPO, 'node_modules');
    const changed = join(install, 'node_modules', '@cpg', 'extract', 'dist', 'python.js');
    const loaded = child([engine, 'stamp', ''], nodePath).builds;
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatch(/^[0-9a-f]{64}$/);
    // Changed after this process loaded the engine: it runs the old code, so it stamps it.
    expect(child([engine, 'stamp', changed], nodePath).builds).toEqual(loaded);
    // A process that loads the changed file runs it, and stamps another build.
    const fresh = child([engine, 'stamp', ''], nodePath).builds;
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(fresh[0]).not.toBe(loaded[0]);
  }, 120_000);

  it('no covered module enters require.cache after the read: index, verify, inspect and watch load none', () => {
    const dirs = [...closure().values()];
    const result = child([join(REPO, 'packages', 'engine'), 'cache', JSON.stringify(dirs)]);
    // Taken once the engine loaded, before it was made or asked for a build.
    expect(result.readBeforeWork).toBe(true);
    // The read saw the closure loaded: the extractors, the resolvers and the watch among it.
    expect(result.atRead).toEqual(
      expect.arrayContaining([
        join(REPO, 'packages', 'extract', 'dist', 'python.js'),
        join(REPO, 'packages', 'resolve', 'dist', 'index.js'),
        join(REPO, 'packages', 'watch', 'dist', 'index.js'),
      ]),
    );
    expect(result.checks).toBeGreaterThan(0);
    expect(result.files).toBe(8);
    expect(result.events).toEqual(expect.arrayContaining(['ready', 'batch']));
    expect(result.late).toEqual([]);
  }, 120_000);
});
