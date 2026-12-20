// BMO-268 (controller decision 520): calls on a JavaScript variable or field that holds a `new X()`, and
// the own calls of a file with no import or export, end to end through createEngine, the memory store and
// ts-path, on three planted workspaces. Each loads in Node as it stands, and each expected edge is the
// function Node then runs (ECMA-262 10.2.2, 10.1.8.1; Node modules.html "The module wrapper"); two edges
// are the two it may run. `?` is a call whose function the source does not tell, with its reason.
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
  'package.json': ['{ "type": "module" }'],
  'shapes.js': [
    'export class Shape { draw() {} size() {} }', // 1
    'export class Circle extends Shape { draw() {} }', // 2
    'export default class Square extends Shape { draw() {} }', // 3
  ],
  'main.js': [
    "import Square, { Circle } from './shapes.js';", // 1
    "import * as shapes from './shapes.js';", // 2
    'class Own { go() {} }', // 3
    'const own = new Own();', // 4
    'own.go();', // 5
    'const square = new Square();', // 6
    'square.draw();', // 7
    'square.size();', // 8: inherited
    'let one = null;', // 9
    'one = own ? new Circle() : new Square();', // 10
    'one.draw();', // 11: either
    'one.size();', // 12: the one both inherit
    'const named = new shapes.Circle();', // 13
    'named.draw();', // 14
    'let any = new Circle();', // 15
    'any = JSON.parse("{}");', // 16
    'any.draw?.();', // 17: a value of another file's making
    'function later(shape) { shape.draw(); }', // 18: a parameter
    'later(new Circle());', // 19
    'const map = new Map();', // 20
    'map.clear();', // 21
    'new Circle().draw();', // 22
  ],
  'deck.js': [
    "import Square, { Circle } from './shapes.js';", // 1
    'export class Deck {', // 2
    '  #back = new Square();', // 3
    '  constructor(given) {', // 4
    '    this.front = new Circle();', // 5
    '    this.given = given;', // 6
    '  }', // 7
    '  render() {', // 8
    '    this.front.draw();', // 9
    '    this.#back.draw();', // 10
    '    this.given.draw();', // 11: a parameter
    '    const { front } = this;', // 12
    '    front.draw();', // 13: read by a pattern
    '  }', // 14
    '}', // 15
  ],
  'use.js': [
    "import { Deck } from './deck.js';", // 1
    'const deck = new Deck({ draw() {} });', // 2
    'deck.render();', // 3
    'deck.front.size();', // 4
  ],
  'chain.js': [
    "import Square, { Circle } from './shapes.js';", // 1
    'class Base {', // 2
    '  held = new Square();', // 3
    '  late = null;', // 4
    '  again() { this.late = new Square(); }', // 5
    '  show() { return this.held.draw(); }', // 6: a Top's holds a Circle (532b)
    '}', // 7
    'class Top extends Base {', // 8
    '  late = new Circle();', // 9
    '  constructor() {', // 10
    '    super();', // 11
    '    this.held = new Circle();', // 12
    '  }', // 13
    '  go() { this.held.draw(); }', // 14: the constructor's, not the base's
    '  stay() { this.late.draw(); }', // 15: the definition's, or what again() wrote
    '}', // 16
    'const top = new Top();', // 17
    'top.go();', // 18
    'top.stay();', // 19
    'top.again();', // 20
    'top.stay();', // 21
    'function wire(o) { o.wired = { draw() {} }; }', // 22
    'class Wired { wired = new Circle(); go() { this.wired.draw(); } }', // 23: wire's, when it ran
    'const w = new Wired();', // 24
    'wire(w);', // 25
    'w.go();', // 26
  ],
};

const CJS: Workspace = {
  'lib/view.js': [
    'class View { render() {} }', // 1
    'module.exports = View;', // 2
  ],
  'lib/old.js': [
    'function Old() {}', // 1
    'Old.prototype.run = function () {};', // 2
    'module.exports = { Old };', // 3
  ],
  'run.js': [
    "const View = require('./lib/view');", // 1
    "const { Old } = require('./lib/old');", // 2
    "const lib = require('./lib/old');", // 3
    'const view = new View();', // 4
    'view.render();', // 5
    'const old = new Old();', // 6
    'old.run();', // 7
    'const again = new lib.Old();', // 8
    'again.run();', // 9
  ],
};

const SCRIPT: Workspace = {
  'tool.js': [
    'class Base { stop() {} }', // 1
    'class Job extends Base {', // 2
    '  start() { this.stop(); }', // 3
    '}', // 4
    'function main() {', // 5
    '  const job = new Job();', // 6
    '  job.start();', // 7
    '}', // 8
    'main();', // 9
    "typeof helper === 'function' && helper();", // 10: no name of this file
  ],
  'other.js': ['function helper() {}'],
};

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** `<file>:<row> <callee> -> <what it runs, and the confidence>` of every call, in order of place. */
async function callsOf(workspace: Workspace): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-js-receivers-'));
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

describe('calls on what `new X()` gives, across JavaScript files (520b)', () => {
  it('ES modules: variables and fields', async () => {
    expect(
      (await callsOf(ESM)).filter(
        (line) => !/ (?:Square|Circle|Own|Deck|Map|Top|Wired|super) ->/.test(line),
      ),
    ).toEqual([
      'chain.js:06 draw -> `shapes.js`/Circle#draw(). 0.5, `shapes.js`/Square#draw(). 0.5',
      'chain.js:14 draw -> `shapes.js`/Circle#draw(). 0.8',
      'chain.js:15 draw -> `shapes.js`/Circle#draw(). 0.5, `shapes.js`/Square#draw(). 0.5',
      'chain.js:18 go -> `chain.js`/Top#go(). 0.8',
      'chain.js:19 stay -> `chain.js`/Top#stay(). 0.8',
      'chain.js:20 again -> `chain.js`/Base#again(). 0.8',
      'chain.js:21 stay -> `chain.js`/Top#stay(). 0.8',
      'chain.js:23 draw -> ? unresolved receiver-unknown',
      'chain.js:25 wire -> `chain.js`/wire(). 0.9',
      'chain.js:26 go -> `chain.js`/Wired#go(). 0.8',
      'deck.js:09 draw -> `shapes.js`/Circle#draw(). 0.8',
      'deck.js:10 draw -> `shapes.js`/Square#draw(). 0.8',
      'deck.js:11 draw -> ? unresolved receiver-unknown',
      'deck.js:13 draw -> ? unresolved receiver-unknown',
      'main.js:05 go -> `main.js`/Own#go(). 0.8',
      'main.js:07 draw -> `shapes.js`/Square#draw(). 0.8',
      'main.js:08 size -> `shapes.js`/Shape#size(). 0.8',
      'main.js:11 draw -> `shapes.js`/Circle#draw(). 0.5, `shapes.js`/Square#draw(). 0.5',
      'main.js:12 size -> `shapes.js`/Shape#size(). 0.8',
      'main.js:14 draw -> `shapes.js`/Circle#draw(). 0.8',
      'main.js:16 parse -> ? external builtin',
      'main.js:17 draw -> ? unresolved receiver-unknown',
      'main.js:18 draw -> ? unresolved receiver-unknown',
      'main.js:19 later -> `main.js`/later(). 0.9',
      'main.js:21 clear -> ? external builtin',
      'main.js:22 draw -> `shapes.js`/Circle#draw(). 0.8',
      'use.js:03 render -> `deck.js`/Deck#render(). 0.8',
      'use.js:04 size -> `shapes.js`/Shape#size(). 0.8',
    ]);
  });

  it('CommonJS: a class and a constructor function of another file', async () => {
    expect((await callsOf(CJS)).filter((line) => / (?:render|run) ->/.test(line))).toEqual([
      'run.js:05 render -> `lib/view.js`/View#render(). 0.8',
      'run.js:07 run -> `lib/old.js`/Old.prototype.run(). 0.8',
      'run.js:09 run -> `lib/old.js`/Old.prototype.run(). 0.8',
    ]);
  });
});

describe('a file with no import or export (520c)', () => {
  it.each(['{}', '{ "type": "commonjs" }', '{ "type": "module" }'])(
    'calls its own names, and none of another file: package.json %s',
    async (manifest) => {
      expect(await callsOf({ ...SCRIPT, 'package.json': [manifest] })).toEqual([
        'tool.js:03 stop -> `tool.js`/Base#stop(). 0.8',
        'tool.js:06 Job -> `tool.js`/Job# 0.9',
        'tool.js:07 start -> `tool.js`/Job#start(). 0.8',
        'tool.js:09 main -> `tool.js`/main(). 0.9',
        'tool.js:10 helper -> ? unresolved no-definition',
      ]);
    },
  );
});
