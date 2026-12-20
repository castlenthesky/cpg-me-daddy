// BMO-263 and BMO-250 (controller decision 514): calls to functions the code stores on an object, a
// prototype or the module, end to end through createEngine, the memory store and ts-path, on a planted
// CommonJS workspace. Every expected edge is worked out by hand from assigned-functions.ts's header,
// ts-path's rule 5e and ECMA-262 (an ordinary call `o.m()` runs m with `this` o, 13.3.6.2; `new F()`
// gives an object whose prototype is F.prototype, 10.2.2; an arrow keeps the `this` around it):
// - src/app.js makes the object it exports: `this.mount()` from a function stored on it, `pick` stored
//   twice, `late` given a value the file does not tell, `handle` that web.js hides;
// - src/view.js has a constructor function and its prototype; src/text.js stores on `exports`;
// - src/web.js copies app's functions onto an object of its own and stores its own `handle` there.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphEdge, type GraphNode } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

const WORKSPACE: Readonly<Record<string, string>> = {
  'src/app.js': [
    'const app = (exports = module.exports = {});', // 1
    'app.use = function use(fn) {', // 2
    '  this.mount(fn);', // 3
    '  [fn].forEach((f) => this.mount(f));', // 4
    '  [fn].forEach(function (f) { this.mount(f); });', // 5: its own `this`
    '};', // 6
    'app.mount = function () {};', // 7
    'app.pick = function () {};', // 8
    'app.pick = () => {};', // 9
    'app.late = wrap(app.use);', // 10
    'app.handle = function () {};', // 11
    'app.boot = function () {', // 12
    '  this.pick();', // 13
    '  this.late();', // 14
    '  this.handle();', // 15
    '  app.handle();', // 16
    '  this.none();', // 17
    '  mount();', // 18: no such binding
    '};', // 19
    'app.use();', // 20
    '',
  ].join('\n'),
  'src/view.js': [
    'module.exports = View;', // 1
    'function View(name) {', // 2
    '  this.lookup(name);', // 3
    '}', // 4
    'View.prototype.lookup = function lookup() {};', // 5
    'View.prototype.render = function () {', // 6
    '  this.lookup();', // 7
    '};', // 8
    'View.make = () => new View();', // 9
    "new View('a').render();", // 10
    'View.make();', // 11
    'View.render();', // 12: not a static one
    '',
  ].join('\n'),
  'src/text.js': [
    'exports.trim = (s) => s;', // 1
    'exports.parse = function (s) {', // 2
    '  return exports.trim(s);', // 3
    '};', // 4
    '',
  ].join('\n'),
  'src/web.js': [
    "const mixin = require('some-mixin');", // 1
    "const app = require('./app');", // 2
    'module.exports = function create() {', // 3
    '  const web = function () {};', // 4
    '  mixin(web, app);', // 5
    '  web.handle = () => {};', // 6
    '  return web;', // 7
    '};', // 8
    '',
  ].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

describe('functions stored on objects, prototypes and the module (BMO-263, BMO-250)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-assigned-'));
    root = dir;
    await Promise.all(
      Object.entries(WORKSPACE).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  /** `<file>:<1-based row> <callee>` of each CALL node, by id. */
  const places = (g: IndexedGraph): Map<string, string> =>
    new Map(
      g.nodes.flatMap((n) => {
        const loc = readNodeLocation(n);
        if (n.type !== 'CALL' || loc.state !== 'present') return [];
        const at = `${loc.value.filePath.replace('src/', '')}:${String(loc.value.range.startRow + 1)}`;
        return [[n.id, `${at} ${String(n.data?.['callee_name'])}`] as const];
      }),
    );
  const indexed = (): IndexedGraph => {
    if (graph === undefined) throw new Error('workspace not indexed');
    return graph;
  };

  it('every call the source determines has its CALLS edge, and one that may run either function has two', () => {
    const g = indexed();
    const at = places(g);
    expect(g.warnings).toEqual([]);
    expect(
      g.edges
        .filter((e) => e.type === 'CALLS' && e.target.startsWith('`src/'))
        .map((e) =>
          [at.get(e.source), e.target, e.data?.['status'], e.data?.['confidence']].join(' '),
        )
        .toSorted(),
    ).toEqual(
      [
        'app.js:3 mount `src/app.js`/app.mount(). resolved 0.8',
        'app.js:4 mount `src/app.js`/app.mount(). resolved 0.8',
        'app.js:13 pick `src/app.js`/app.pick(). ambiguous 0.5',
        'app.js:13 pick `src/app.js`/app.`pick~1`(). ambiguous 0.5',
        'app.js:16 handle `src/app.js`/app.handle(). resolved 0.8',
        'app.js:20 use `src/app.js`/app.use(). resolved 0.8',
        'view.js:3 lookup `src/view.js`/View.prototype.lookup(). resolved 0.8',
        'view.js:7 lookup `src/view.js`/View.prototype.lookup(). resolved 0.8',
        // `new View()`: ts-path's rule 6, a name the file declares.
        'view.js:9 View `src/view.js`/View(). resolved 0.9',
        'view.js:10 View `src/view.js`/View(). resolved 0.9',
        'view.js:10 render `src/view.js`/View.prototype.render(). resolved 0.8',
        'view.js:11 make `src/view.js`/View.make(). resolved 0.8',
        'text.js:3 trim `src/text.js`/exports.trim(). resolved 0.8',
      ].toSorted(),
    );
  });

  it('a call it cannot determine says why, and has no edge', () => {
    const g = indexed();
    const at = places(g);
    const refused = g.nodes
      .filter((n) => n.type === 'CALL' && n.data?.['resolution_reason'] === 'receiver-unknown')
      .map((n) => at.get(n.id) ?? '')
      .filter((text) => /mount|pick|late|handle|none|render|lookup|trim/.test(text));
    expect(refused.toSorted()).toEqual(
      [
        'app.js:5 mount', // another `this`
        'app.js:14 late', // an unknown value
        'app.js:15 handle', // web.js stores its own on the object it copies app to
        'app.js:17 none', // nothing is stored under it
        'view.js:12 render', // the prototype's, not View's own
      ].toSorted(),
    );
  });

  it('each stored function is one SYMBOL its METHOD DEFINES, and binds no name', () => {
    const g = indexed();
    const inline = new Set(
      g.nodes.filter((n) => n.type === 'METHOD' && n.data?.['inline'] === true).map((n) => n.id),
    );
    expect(
      g.edges
        .filter((e) => e.type === 'DEFINES' && inline.has(e.source))
        .map((e) => e.target)
        .toSorted(),
    ).toEqual(
      [
        '`src/app.js`/app.boot().',
        '`src/app.js`/app.handle().',
        '`src/app.js`/app.mount().',
        '`src/app.js`/app.pick().',
        '`src/app.js`/app.`pick~1`().',
        '`src/app.js`/app.use().',
        '`src/text.js`/exports.parse().',
        '`src/text.js`/exports.trim().',
        '`src/view.js`/View.make().',
        '`src/view.js`/View.prototype.lookup().',
        '`src/view.js`/View.prototype.render().',
        // What web.js exports (BMO-267).
        '`src/web.js`/module.exports().',
      ].toSorted(),
    );
  });
});
