// Loop 13 decision 604 (sprint 13W): what a call on `this` or on a property of it runs, in what a class field holds
// and in a static block, end to end through createEngine, the memory store and the default resolvers.
//
// The bar is what Node runs. A program is one plain script that is TypeScript and JavaScript alike, so the same text is
// read by both passes. The test calls what the member holds with ANOTHER object as `this`, whose members
// are other functions: a function that has the `this` of the code around it (ECMA-262 10.2.1.1, 9.1.2) runs
// the class's all the same, and one with a `this` of its own runs the other object's. A link is right when it names
// the function that ran; where what runs depends on the caller, there is none (decision 502).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** `<file>:<row> <callee> -> <functions, less the file>` of every call but those of `hit`, by row; `? <reason>` for none. */
async function callsOf(files: Readonly<Record<string, string>>): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-field-this-'));
  roots.push(root);
  await Promise.all(Object.entries(files).map(([rel, text]) => writeFile(join(root, rel), text)));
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
      if (n.type !== 'CALL' || loc.state !== 'present' || n.data?.['callee_name'] === 'hit') {
        return [];
      }
      const { filePath, range } = loc.value;
      const runs = edges
        .filter((e) => e.type === 'CALLS' && e.source === n.id)
        .map((e) => e.target.replaceAll('`', ''))
        .toSorted();
      const what = runs.join(' | ') || `? ${String(n.data?.['resolution_reason'])}`;
      const row = range.startRow + 1;
      const text = `${filePath}:${String(row)} ${String(n.data?.['callee_name'])} -> ${what}`;
      return [{ row, col: range.startColumn, text }];
    })
    .toSorted((a, b) => a.row - b.row || a.col - b.col)
    .map(({ text }) => text);
}

/** The program of a member: its line is the ninth. */
const programOf = (member: string): string =>
  [
    "class Cursor { reset() { hit('Cursor#reset().'); } }",
    "class Shared { reset() { hit('Shared#reset().'); } }",
    'class App {',
    '  cursor = new Cursor();',
    '  #hidden = new Cursor();',
    '  static shared = new Shared();',
    "  own() { hit('App#own().'); }",
    "  static make() { hit('App#make().'); }",
    `  ${member}`,
    '}',
    '',
  ].join('\n');
const LINE = 9;

/** What Node runs for `go`, called on another object whose members say `other`. */
function runsOf(member: string, go: string): string {
  const ran = new Set<string>();
  const other = (): void => {
    ran.add('other');
  };
  const scope = {
    hit: (what: string) => ran.add(what),
    that: { cursor: { reset: other }, shared: { reset: other }, own: other, make: other },
  };
  runInNewContext(`${programOf(member)}const app = new App(); ${go}`, scope);
  return [...ran].toSorted().join(' | ');
}

/** The functions that the calls on the member's line link to, or the reasons they link to none. */
async function linksOf(member: string, file: string): Promise<string> {
  const calls = await callsOf({ [file]: programOf(member) });
  const own = calls.filter((line) => line.startsWith(`${file}:${String(LINE)} `));
  return own.map((line) => line.replace(/^.* -> (?:[^/]*\/)?/, '')).join(' | ');
}

type Row = readonly [member: string, go: string, runs: string];
const RESET = 'Cursor#reset().';

const CLASS_THIS: readonly Row[] = [
  ['go = () => { this.cursor.reset(); };', 'app.go.call(that);', RESET],
  ['go = () => () => { this.cursor.reset(); };', 'app.go.call(that).call(that);', RESET],
  ['go = async () => { this.cursor.reset(); };', 'app.go.call(that);', RESET],
  ['go = { run: () => this.cursor.reset() };', 'app.go.run.call(that);', RESET],
  ['go = (x = this.cursor.reset()) => x;', 'app.go.call(that);', RESET],
  ['go = this.cursor.reset();', '', RESET],
  ['go = () => this.#hidden.reset();', 'app.go.call(that);', RESET],
  ['go = () => this.own();', 'app.go.call(that);', 'App#own().'],
  ['static go = () => this.make();', 'App.go.call(that);', 'App#make().'],
  ['static { this.make(); }', '', 'App#make().'],
];
/** TypeScript only: JavaScript reads no static field of a class, in a static method either (a known gap). */
const STATIC_FIELD: readonly Row[] = [
  ['static go = () => { this.shared.reset(); };', 'App.go.call(that);', 'Shared#reset().'],
  ['static { this.shared.reset(); }', '', 'Shared#reset().'],
  ['static go = { run: () => this.shared.reset() };', 'App.go.run.call(that);', 'Shared#reset().'],
];
const OWN_THIS: readonly Row[] = [
  ['go = function () { this.cursor.reset(); };', 'app.go.call(that);', 'other'],
  ['go = { run() { this.cursor.reset(); } };', 'app.go.run.call(that);', 'other'],
  [
    'go = () => { function f() { this.cursor.reset(); } return f; };',
    'app.go().call(that);',
    'other',
  ],
  ['static go = function () { this.shared.reset(); };', 'App.go.call(that);', 'other'],
];

describe('what a field holds, called with another object as `this` (loop 13 decision 604)', () => {
  it.each(CLASS_THIS)('%s: Node and both languages say the same', async (member, go, runs) => {
    expect(runsOf(member, go)).toBe(runs);
    expect([await linksOf(member, 'a.ts'), await linksOf(member, 'a.js')]).toEqual([runs, runs]);
  });
  it.each(STATIC_FIELD)('%s: Node and TypeScript say the same', async (member, go, runs) => {
    expect(runsOf(member, go)).toBe(runs);
    expect(await linksOf(member, 'a.ts')).toBe(runs);
  });
  it.each(OWN_THIS)('%s: runs what the caller gives, so no link', async (member, go, runs) => {
    expect(runsOf(member, go)).toBe(runs);
    const none = '? receiver-unknown';
    expect([await linksOf(member, 'a.ts'), await linksOf(member, 'a.js')]).toEqual([none, none]);
  });
});

describe('the class of the property in another file', () => {
  it('a method, an arrow, one inside it, a static one and a static block link alike', async () => {
    const calls = await callsOf({
      'cursor.ts': 'export class Cursor { reset() {} at?: Cursor; }\n',
      'base.ts': "import { Cursor } from './cursor';\nexport class Base { held = new Cursor(); }\n",
      'app.ts': [
        "import { Base } from './base';",
        "import type { Cursor } from './cursor';",
        'export class App extends Base {',
        '  public cursor!: Cursor; static last: Cursor;',
        '  constructor(private given: Cursor) { super(); }',
        '  viaMethod() { this.cursor.reset(); }',
        '  viaArrow = () => { this.cursor.reset(); };',
        '  nested = () => () => { this.given.reset(); };',
        '  inherited = () => { this.held.reset(); };',
        '  further = () => { this.cursor.at?.reset(); };',
        '  static latest = () => { this.last.reset(); };',
        '  static { this.last.reset(); }',
        '  wrong = () => { this.last.reset(); };',
        '  static wrongToo = () => { this.cursor.reset(); };',
        '}',
        '',
      ].join('\n'),
    });
    const link = 'reset -> cursor.ts/Cursor#reset().';
    const none = 'reset -> ? receiver-unknown';
    expect(calls.filter((line) => line.includes('reset'))).toEqual([
      ...[6, 7, 8, 9, 10, 11, 12].map((row) => `app.ts:${String(row)} ${link}`),
      ...[13, 14].map((row) => `app.ts:${String(row)} ${none}`),
    ]);
  });
});
