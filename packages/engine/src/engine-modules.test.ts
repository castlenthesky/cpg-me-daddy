// BMO-249 and BMO-267 (controller decision 518): calls across JavaScript files, end to end through
// createEngine, the memory store and ts-path, on two planted workspaces, one of ES modules and one of
// CommonJS files. Each expected edge is the function Node runs: the CommonJS workspace loads in Node as
// it stands, and the ES modules are what a bundler loads (an import without its extension). `?` is a
// call whose function the source does not tell, with its reason.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

type Workspace = Readonly<Record<string, readonly string[]>>;

const ESM: Workspace = {
  'main.js': [
    "import Slides from './controllers/slides';", // 1
    "import start, { stop } from './controllers/start';", // 2
    "import * as util from './util';", // 3
    "import { default as again, Deck } from './controllers';", // 4
    'new Slides();', // 5
    'start();', // 6
    'stop();', // 7
    'util.clamp();', // 8
    'again();', // 9
    'new Deck();', // 10
    "import quit from './controllers/halt';", // 11
    'quit();', // 12
  ],
  'typed.ts': ["import { clamp } from './util';", 'clamp();'],
  'util.js': ['export function clamp() {}'],
  'controllers/halt.js': ['export default function halt() {}'],
  'controllers/slides.js': ['export default class Slides {}'],
  'controllers/start.js': [
    'function start() {}',
    'export default start;',
    'export const stop = () => {};',
  ],
  'controllers/index.js': [
    "export { default } from './start';",
    "export { default as Deck } from './slides';",
  ],
};

const CJS: Workspace = {
  'index.js': ["module.exports = require('./lib/app');"],
  'lib/app.js': [
    'exports = module.exports = create;', // 1
    'function create() {}', // 2
    "exports.load = require('node:fs').readFile;", // 3
    "exports.route = require('./route');", // 4
    'exports.made = create();', // 5
  ],
  'lib/route.js': ['module.exports = function route() {};'],
  'lib/user.js': [
    'class User {', // 1
    '  static all() {}', // 2
    '}', // 3
    'module.exports = User;', // 4
    'User.count = function () {};', // 5
  ],
  'lib/tools/package.json': ['{ "main": "./src/tools" }'],
  'lib/tools/src/tools.js': [
    'function trim() {}',
    'module.exports = { trim, pad: () => {}, fill() {} };',
  ],
  'lib/pick.js': [
    'if (process.env.FAST) module.exports = function fast() {};',
    'else module.exports = function slow() {};',
  ],
  'bin/run.js': [
    "const app = require('..');", // 1
    "const User = require('../lib/user');", // 2
    "const { pad, fill: fillUp } = require('../lib/tools');", // 3
    "const trim = require('../lib/tools').trim;", // 4
    "const pick = require('../lib/pick');", // 5
    'app();', // 6
    'app.route();', // 7
    'app.load();', // 8
    'app.made();', // 9: the result of a call
    'new User();', // 10
    'User.all();', // 11
    'User.count();', // 12
    'pad();', // 13
    'fillUp();', // 14
    'trim();', // 15
    'pick();', // 16
    'require(process.argv[2]).go();', // 17: a path the source does not tell
  ],
  'bin/esm.mjs': [
    "import app from '../index.js';", // 1
    "import { trim } from '../lib/tools/src/tools.js';", // 2
    'app();', // 3
    'app.route();', // 4
    'trim();', // 5
  ],
};

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** `<file>:<row> <callee> -> <what it runs, and the confidence>` of every call, in order of place. */
async function callsOf(workspace: Workspace): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-modules-'));
  roots.push(root);
  await Promise.all(
    Object.entries(workspace).map(async ([rel, text]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, `${text.join('\n')}\n`);
    }),
  );
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  expect(report.warnings).toEqual([]);
  const { nodes, edges } = await memory.readAll();
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      if (n.type !== 'CALL' || loc.state !== 'present') return [];
      const { filePath, range } = loc.value;
      const runs = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => `${e.target} ${String(e.data?.['confidence'])}`)
        .toSorted();
      const why = [n.data?.['resolution_status'], n.data?.['resolution_reason']]
        .filter((part) => typeof part === 'string')
        .join(' ');
      const row = String(range.startRow + 1).padStart(2, '0');
      const what = runs.length > 0 ? runs.join(', ') : `? ${why}`;
      return [`${filePath}:${row} ${String(n.data?.['callee_name'])} -> ${what}`];
    })
    .toSorted();
}

describe('calls across JavaScript modules', () => {
  it('ES modules: default, named and namespace imports without an extension (BMO-249)', async () => {
    expect(await callsOf(ESM)).toEqual([
      'main.js:05 Slides -> `controllers/slides.js`/Slides# 0.8',
      'main.js:06 start -> `controllers/start.js`/start(). 0.8',
      'main.js:07 stop -> `controllers/start.js`/stop(). 0.8',
      'main.js:08 clamp -> `util.js`/clamp(). 0.8',
      'main.js:09 again -> `controllers/start.js`/start(). 0.8',
      'main.js:10 Deck -> `controllers/slides.js`/Slides# 0.8',
      'main.js:12 quit -> `controllers/halt.js`/halt(). 0.8',
      'typed.ts:02 clamp -> `util.js`/clamp(). 0.8',
    ]);
  });

  it('CommonJS: require, module.exports and exports.p (BMO-267)', async () => {
    const calls = await callsOf(CJS);
    expect(calls.filter((line) => line.startsWith('bin/'))).toEqual([
      'bin/esm.mjs:03 app -> `lib/app.js`/create(). 0.8',
      'bin/esm.mjs:04 route -> `lib/route.js`/module.exports(). 0.8',
      'bin/esm.mjs:05 trim -> `lib/tools/src/tools.js`/trim(). 0.8',
      'bin/run.js:06 app -> `lib/app.js`/create(). 0.8',
      'bin/run.js:07 route -> `lib/route.js`/module.exports(). 0.8',
      'bin/run.js:08 load -> ? external builtin',
      'bin/run.js:09 made -> ? unresolved no-definition',
      'bin/run.js:10 User -> `lib/user.js`/User# 0.8',
      'bin/run.js:11 all -> `lib/user.js`/User#all(). 0.8',
      'bin/run.js:12 count -> `lib/user.js`/User#count(). 0.8',
      'bin/run.js:13 pad -> `lib/tools/src/tools.js`/module.exports.pad(). 0.8',
      'bin/run.js:14 fillUp -> `lib/tools/src/tools.js`/module.exports.fill(). 0.8',
      'bin/run.js:15 trim -> `lib/tools/src/tools.js`/trim(). 0.8',
      'bin/run.js:16 pick -> `lib/pick.js`/module.`exports~1`(). 0.5, `lib/pick.js`/module.exports(). 0.5',
      'bin/run.js:17 go -> ? unresolved receiver-unknown',
      'bin/run.js:17 require -> ? unresolved no-definition',
    ]);
    expect(calls.filter((line) => !line.startsWith('bin/'))).toEqual(
      [
        'lib/app.js:04 require -> ? unresolved no-definition',
        'lib/app.js:05 create -> `lib/app.js`/create(). 0.9',
        'index.js:01 require -> ? unresolved no-definition',
        'lib/app.js:03 require -> ? unresolved no-definition',
      ].toSorted(),
    );
  });
});
