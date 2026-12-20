// BMO-269 (controller decision 522): `C.m()` on a class, and calls through another name for `this`, end to end
// through createEngine, the memory store and the resolvers, on two planted workspaces. Each runs as it stands,
// and each expected edge is the function the call then runs (ECMA-262 15.7.14, 10.1.8.1, 9.1.2). `?` is a call
// whose function the source does not tell, with its reason.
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

/** shapes.<ext>, main.<ext> and self.<ext>, in one language or the other. */
const workspace = (ext: 'js' | 'ts'): Workspace => {
  const any = ext === 'ts' ? ': any' : '';
  return {
    'package.json': ['{ "type": "module" }'],
    [`shapes.${ext}`]: [
      'export class Shape { static of() {} static kind() {} size() {} }', // 1
      'export class Circle extends Shape { static of() {} }', // 2
      'export default class Square extends Shape {}', // 3
      `export let Late${any} = class {};`, // 4
      'export class Wrapped { static of() {} }', // 5
      `const wrap = (c${any}) => c;`, // 6
      ext === 'ts' ? '// @ts-expect-error a class is no variable for tsc' : '', // 7
      'Wrapped = wrap(Wrapped);', // 8
    ],
    [`index.${ext}`]: ["export { Circle as Round } from './shapes.js';"],
    [`main.${ext}`]: [
      "import Square, { Circle, Wrapped } from './shapes.js';", // 1
      "import * as shapes from './shapes.js';", // 2
      "import { Round } from './index.js';", // 3
      'class Base { static up() {} down() {} }', // 4
      'class Own extends Base { static make() {} made() {} static run() { Own.make(); } }', // 5
      'Own.make();', // 6
      'Own.up();', // 7
      'Own.run();', // 8
      'const Alias = Own;', // 9
      'Alias.make();', // 10
      'class Far extends Circle { static own() {} }', // 11
      'Far.own();', // 12
      'Far.of();', // 13
      'Far.kind();', // 14
      'Circle.of();', // 15
      'Circle.kind();', // 16
      'Square.of();', // 17
      'shapes.Circle.of();', // 18
      'Round.of();', // 19
      'Wrapped.of();', // 20
    ],
    [`self.${ext}`]: [
      "import { Shape } from './shapes.js';", // 1
      `const now = (f${any}) => f();`, // 2
      'class Deck extends Shape {', // 3
      `  top${ext === 'ts' ? ': Shape' : ''} = new Shape();`, // 4
      '  draw() {}', // 5
      '  go() {', // 6
      '    const self = this;', // 7
      '    self.draw();', // 8
      '    now(function () { self.draw(); self.size(); self.top.size(); });', // 9
      '    now(() => self.draw());', // 10
      '  }', // 11
      '  static deal() {}', // 12
      '  static all() { const self = this; now(function () { self.deal(); self.of(); }); }', // 13
      `  other(that${any}) { let self = this; self = that; self.draw(); }`, // 14
      '}', // 15
      'new Deck().go();', // 16
      'Deck.all();', // 17
    ],
  };
};

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** `<row> <callee> -> <what it runs, and the confidence>` of every call of `file`, in order of place. */
async function callsOf(files: Workspace, file: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-static-self-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, text]) => {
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
      if (n.type !== 'CALL' || loc.state !== 'present' || loc.value.filePath !== file) return [];
      const { startRow, startColumn } = loc.value.range;
      const runs = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => `${e.target.replaceAll('`', '')} ${String(e.data?.['confidence'])}`)
        .toSorted();
      const why = [n.data?.['resolution_status'], n.data?.['resolution_reason']]
        .filter((part) => typeof part === 'string')
        .join(' ');
      const what = runs.length > 0 ? runs.join(', ') : `? ${why}`;
      const text = `${String(startRow + 1)} ${String(n.data?.['callee_name'])} -> ${what}`;
      return [{ startRow, startColumn, text }];
    })
    .toSorted((a, b) => a.startRow - b.startRow || a.startColumn - b.startColumn)
    .map(({ text }) => text);
}

describe.each(['js', 'ts'] as const)(
  'a static call and another name for `this` (522, .%s)',
  (ext) => {
    it('`C.m()` runs the static member of the class, its own or the nearest base`s', async () => {
      const main = `main.${ext}`;
      const shapes = `shapes.${ext}`;
      expect(await callsOf(workspace(ext), main)).toEqual([
        `5 make -> ${main}/Own#make(). 0.8`,
        `6 make -> ${main}/Own#make(). 0.8`,
        `7 up -> ${main}/Base#up(). 0.8`,
        `8 run -> ${main}/Own#run(). 0.8`,
        `10 make -> ${main}/Own#make(). 0.8`,
        `12 own -> ${main}/Far#own(). 0.8`,
        `13 of -> ${shapes}/Circle#of(). 0.8`,
        `14 kind -> ${shapes}/Shape#kind(). 0.8`,
        `15 of -> ${shapes}/Circle#of(). 0.8`,
        `16 kind -> ${shapes}/Shape#kind(). 0.8`,
        `17 of -> ${shapes}/Shape#of(). 0.8`,
        `18 of -> ${shapes}/Circle#of(). 0.8`,
        `19 of -> ${shapes}/Circle#of(). 0.8`,
        '20 of -> ? unresolved receiver-unknown',
      ]);
    });

    it('a call through `self` runs what the call on `this` runs', async () => {
      const self = `self.${ext}`;
      const shapes = `shapes.${ext}`;
      const got = await callsOf(workspace(ext), self);
      expect(got.filter((line) => !/ (?:now|f|Shape|Deck) ->/.test(line))).toEqual([
        `8 draw -> ${self}/Deck#draw(). 0.8`,
        `9 draw -> ${self}/Deck#draw(). 0.8`,
        `9 size -> ${shapes}/Shape#size(). 0.8`,
        `9 size -> ${shapes}/Shape#size(). 0.8`,
        `10 draw -> ${self}/Deck#draw(). 0.8`,
        `13 deal -> ${self}/Deck#deal(). 0.8`,
        `13 of -> ${shapes}/Shape#of(). 0.8`,
        '14 draw -> ? unresolved receiver-unknown',
        `16 go -> ${self}/Deck#go(). 0.8`,
        `17 all -> ${self}/Deck#all(). 0.8`,
      ]);
    });
  },
);
