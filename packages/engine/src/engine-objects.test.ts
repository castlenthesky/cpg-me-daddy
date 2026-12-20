// BMO-272 (controller decision 528): calls through an object literal's variable, end to end through createEngine,
// the memory store and the resolvers, on one planted workspace in JavaScript and TypeScript. The JavaScript one
// runs as it stands, and each expected edge is the function the call then runs (ECMA-262 13.2.5.5, 13.3.2.1,
// 14.7.5.6, 16.2.1.6). `?` is a call whose function the source does not tell, with its reason; a call with two
// edges may run either.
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

/** Both languages hold the same text but for the annotations of two parameters. */
const workspace = (ext: 'js' | 'ts'): Workspace => {
  const any = ext === 'ts' ? ': any' : '';
  return {
    'package.json': ['{ "type": "module" }'],
    [`util.${ext}`]: [
      `export const extend = (a${any}, b${any}) => {`, // 1
      '  for (const k in b) { a[k] = b[k]; }', // 2
      '  return a;', // 3
      '};', // 4
      `export function most(a${any}, b${any}) {`, // 5
      "  for (const k in b) { if (k !== 'off') a[k] = b[k]; }", // 6
      '}', // 7
    ],
    [`lib.${ext}`]: [
      "import * as Util from './util.js';", // 1
      'function ready() {}', // 2
      'export class Focus { go() {} }', // 3
      'const shared = { on() {}, off: ready };', // 4
      'export const all = {};', // 5
      'Util.extend(all, { ...shared, more() {}, off() {} });', // 6
      'export const some = {};', // 7
      'Util.most(some, { on: ready });', // 8
      'export const api = {', // 9
      '  ready, slide() { this.sync(); }, sync() {}, Focus,', // 10
      '  deep: { er() { this.sub(); }, sub: () => {} }, focus: new Focus(), n: 1,', // 11
      '};', // 12
    ],
    [`index.${ext}`]: [
      "export { api as default, all as every } from './lib.js';", // 1
      "export * from './lib.js';", // 2
    ],
    [`main.${ext}`]: [
      "import api, { every, some } from './index.js';", // 1
      "import * as lib from './lib.js';", // 2
      'api.ready();', // 3
      'api.slide();', // 4
      'api.deep.er();', // 5
      'api.focus.go();', // 6
      'lib.api.sync();', // 7
      'lib.api.deep.er();', // 8
      'every.on();', // 9
      'every.off();', // 10
      'every.more();', // 11
      'some.on();', // 12
      'function local() {', // 13
      '  const own = { ...api, sync() {}, run: lib.api.slide };', // 14
      '  own.sync();', // 15
      '  own.run();', // 16
      '  own.ready();', // 17
      '}', // 18
      'local();', // 19
      'const two = { a() {}, b: api.ready };', // 20
      'if (Math.random() < 0.5) two.a = api.ready;', // 21
      'two.a();', // 22
      'two.b();', // 23
      'let late = { a() {} };', // 24
      'if (Math.random() < 0.5) late = { a: api.ready };', // 25
      'late.a();', // 26
      'const { slide } = api;', // 27
      'const group = { api, lib };', // 28
      'group.api.ready();', // 29
      'group.lib.api.sync();', // 30
      'new lib.api.Focus();', // 31
      `function given(api${any}) { api.ready(); }`, // 32
      'given({ ready() {} });', // 33
    ],
  };
};

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** `<row> <callee> -> <what it runs, and the confidence>` of every call of `file`, in order of place. */
async function callsOf(files: Workspace, file: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-objects-'));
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
  'a call through an object of the workspace (528, .%s)',
  (ext) => {
    it('runs what the object holds under the name, wherever the object is reached from', async () => {
      const main = `main.${ext}`;
      const lib = `lib.${ext}`;
      const unknown = '? unresolved receiver-unknown';
      expect(await callsOf(workspace(ext), main)).toEqual([
        `3 ready -> ${lib}/ready(). 0.8`,
        `4 slide -> ${lib}/api.slide(). 0.8`,
        `5 er -> ${lib}/api.deep.er(). 0.8`,
        `6 go -> ${lib}/Focus#go(). 0.8`,
        `7 sync -> ${lib}/api.sync(). 0.8`,
        `8 er -> ${lib}/api.deep.er(). 0.8`,
        // A COPY HELPER copies the spread's names and the literal's own, the later one last.
        `9 on -> ${lib}/shared.on(). 0.8`,
        `10 off -> ${lib}/all.off(). 0.8`,
        `11 more -> ${lib}/all.more(). 0.8`,
        // `most` leaves a name out, so what it copies is not told.
        `12 on -> ${unknown}`,
        `15 sync -> ${main}/local().own.sync(). 0.8`,
        `16 run -> ${lib}/api.slide(). 0.8`,
        // The spread object is another file's.
        `17 ready -> ${unknown}`,
        `19 local -> ${main}/local(). 0.9`,
        '21 random -> ? external builtin',
        `22 a -> ${lib}/ready(). 0.5, ${main}/two.a(). 0.5`,
        `23 b -> ${lib}/ready(). 0.8`,
        '25 random -> ? external builtin',
        `26 a -> ${unknown}`,
        `29 ready -> ${lib}/ready(). 0.8`,
        `30 sync -> ${lib}/api.sync(). 0.8`,
        `31 Focus -> ${lib}/Focus# 0.8`,
        // The parameter hides the import.
        `32 ready -> ${unknown}`,
        `33 given -> ${main}/given(). 0.9`,
      ]);
    });

    it('`this` in its functions is the object, unless they are copied beside another of the name', async () => {
      const lib = `lib.${ext}`;
      expect(await callsOf(workspace(ext), lib)).toEqual([
        `6 extend -> util.${ext}/extend(). 0.8`,
        `8 most -> util.${ext}/most(). 0.8`,
        // own.run() in main runs slide on an object with its own sync.
        '10 sync -> ? unresolved receiver-unknown',
        `11 sub -> ${lib}/api.deep.sub(). 0.8`,
        `11 Focus -> ${lib}/Focus# 0.9`,
      ]);
    });
  },
);

describe.each(['js', 'ts'] as const)('`this` in a function two objects hold (528, .%s)', (ext) => {
  // Each `this.b()` runs the b of the object the function is called on, which is not p's (F8).
  it.each<readonly [string, readonly string[]]>([
    ['by a spread', ['const o = { ...p, b() {} };', 'o.a();']],
    ['by its name', ['const o = { a: p.a, b() {} };', 'o.a();']],
    ['by a later write', ['const o = { b() {} };', 'o.a = p.a;', 'o.a();']],
  ])('%s', async (_what, lines) => {
    const file = `self.${ext}`;
    const files = { [file]: ['const p = { a() { this.b(); }, b() {} };', ...lines] };
    expect(await callsOf(files, file)).toEqual([
      '1 b -> ? unresolved receiver-unknown',
      `${String(lines.length + 1)} a -> ${file}/p.a(). 0.8`,
    ]);
  });

  it('a function read from an object of another file', async () => {
    const files = {
      [`lib.${ext}`]: ['export const p = { a() { this.b(); }, b() {} };'],
      [`main.${ext}`]: ["import { p } from './lib.js';", 'const o = { a: p.a, b() {} };', 'o.a();'],
    };
    expect((await callsOf(files, `lib.${ext}`))[0]).toBe('1 b -> ? unresolved receiver-unknown');
    expect(await callsOf(files, `main.${ext}`)).toEqual([`3 a -> lib.${ext}/p.a(). 0.8`]);
  });

  it('a declared function the file stores on both', async () => {
    const file = `self.${ext}`;
    const lines = [
      'function f() { this.b(); }',
      'const p = { b() {} };',
      'p.a = f;',
      'const o = { a: f, b() {} };',
      'o.a();',
    ];
    expect(await callsOf({ [file]: lines }, file)).toEqual([
      '1 b -> ? unresolved receiver-unknown',
      `5 a -> ${file}/f(). 0.8`,
    ]);
  });

  it('a name the other object does not write stays the first one’s', async () => {
    const file = `self.${ext}`;
    const lines = ['const p = { a() { this.b(); }, b() {} };', 'const o = { c: p.a };', 'p.a();'];
    expect(await callsOf({ [file]: lines }, file)).toEqual([
      `1 b -> ${file}/p.b(). 0.8`,
      `3 a -> ${file}/p.a(). 0.8`,
    ]);
  });

  it('a literal that a call takes beside an object, which may not be put on it', async () => {
    const file = `self.${ext}`;
    const lines = ['const o = { b() {} };', 'on(o, { a() { this.b(); } });'];
    expect((await callsOf({ [file]: lines }, file))[1]).toBe(
      '2 b -> ? unresolved receiver-unknown',
    );
  });
});
