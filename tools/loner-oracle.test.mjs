// tools/loner-oracle.mjs (owner request 2026-12-22): the function graph's loner oracle. Each verdict is
// planted once in a small workspace and a hand-built payload, and the expected verdict is the file
// comment's rule for that plant, never the tool's output. Then the CLI's usage exit.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { isTestFile, lonersOf, referencesOf, summaryLines, verdicts } from './loner-oracle.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'tools', 'loner-oracle.mjs');
const ts = createRequire(import.meta.url)('typescript');
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspace(files) {
  const root = mkdtempSync(join(tmpdir(), 'cpg-loner-oracle-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return root;
}

// Rows are 1-based in the graph's strings; each name's column is counted from the text below.
const A_TS = [
  'export function called(): void {}', //       1: called at 16
  'export function passed(): void {}', //       2: passed at 16
  'export function onlyTests(): void {}', //    3: onlyTests at 16
  'export function nobody(): void {}', //       4: nobody at 16
  'export interface I {', //                    5: I at 17
  '  m(): void;', //                            6: m at 2
  '}',
  'export class C implements I {', //           8: C at 13
  '  constructor() {}', //                      9: constructor at 2
  '  m(): void {}', //                          10: m at 2
  '}',
  '',
].join('\n');
const MAIN_TS = [
  "import { called, passed, C, type I } from './a';",
  'called();',
  '[1].map(passed);',
  'const i: I = new C();',
  'i.m();',
  '',
].join('\n');
const TEST_TS = "import { onlyTests } from './a';\nonlyTests();\n";
const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    module: 'esnext',
    moduleResolution: 'bundler',
    target: 'es2022',
    noEmit: true,
  },
  include: ['*.ts'],
});

const method = (id, file, row, column, length, extra = {}) => ({
  id,
  type: 'METHOD',
  data: {
    file,
    range: `${row}:0-${row}:40`,
    name_range: `${row}:${column}-${row}:${column + length}`,
    ...extra,
  },
});
const NODES = [
  { id: 'M:a', type: 'MODULE', data: { file: 'a.ts', range: '1:0-12:0' } },
  method('called', 'a.ts', 1, 16, 6),
  method('passed', 'a.ts', 2, 16, 6),
  method('onlyTests', 'a.ts', 3, 16, 9),
  method('nobody', 'a.ts', 4, 16, 6),
  {
    id: 'I',
    type: 'TYPE_DECL',
    data: { file: 'a.ts', kind: 'interface', range: '5:0-7:1', name_range: '5:17-5:18' },
  },
  method('I.m', 'a.ts', 6, 2, 1, { bodiless: true }),
  {
    id: 'C',
    type: 'TYPE_DECL',
    data: { file: 'a.ts', kind: 'class', range: '8:0-11:1', name_range: '8:13-8:14' },
  },
  method('C.constructor', 'a.ts', 9, 2, 11),
  method('C.m', 'a.ts', 10, 2, 1),
  method('top.map()', 'a.ts', 3, 0, 0, { inline: true, kind: 'lambda' }),
  method('nobody.map()', 'a.ts', 4, 0, 0, { inline: true, kind: 'lambda' }),
  method('py', 'x.py', 1, 4, 2),
  method('ghost', 'a.ts', 12, 0, 5),
];
const EDGES = [
  { source: 'M:a', target: 'top.map()', type: 'DECLARES' },
  { source: 'nobody', target: 'nobody.map()', type: 'DECLARES' },
];

describe('lonersOf', () => {
  it('a node with no edge in or out; an edge marks both its ends', () => {
    const nodes = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    expect(lonersOf({ nodes, out: [[1], [], [], [2]] }).map((n) => n.id)).toEqual([]);
    expect(lonersOf({ nodes, out: [[1], [], [], []] }).map((n) => n.id)).toEqual(['c', 'd']);
  });
});

describe('isTestFile (the walker test excludes)', () => {
  it.each([
    ['a.test.ts', true],
    ['src/a.spec.mjs', true],
    ['x/tests/a.ts', true],
    ['x/__tests__/a.ts', true],
    ['pkg/host-tests/a.ts', true],
    ['a.test-d.ts', true],
    ['src/testing.ts', false],
    ['src/latest.ts', false],
  ])('%s -> %s', (file, expected) => {
    expect(isTestFile(file)).toBe(expected);
  });
});

describe('verdicts over a planted workspace', () => {
  it('gives each plant the first rule that holds', () => {
    const root = workspace({
      'a.ts': A_TS,
      'main.ts': MAIN_TS,
      'a.test.ts': TEST_TS,
      'tsconfig.json': TSCONFIG,
    });
    const payload = { nodes: NODES, edges: EDGES };
    const loners = NODES.filter((n) => n.type !== 'MODULE');
    const targets = new Map();
    for (const n of loners) {
      const [row, column] = n.data.name_range.split('-')[0].split(':').map(Number);
      const key = `${n.data.file}|${row - 1}:${column}`;
      targets.set(key, [...(targets.get(key) ?? []), n]);
    }
    const { refs, declared } = referencesOf(ts, root, targets);
    const got = verdicts(payload, loners, refs, declared);
    expect(Object.fromEntries(got)).toEqual({
      called: 'called', // called();
      passed: 'used', // [1].map(passed): a value, not a call
      onlyTests: 'test-only', // only a.test.ts names it
      nobody: 'unreferenced',
      I: 'not-a-function',
      'I.m': 'bodiless',
      C: 'called', // new C()
      'C.constructor': 'called', // new C() names its class
      'C.m': 'called', // i.m() binds to I.m, which C.m implements
      'top.map()': 'inline', // DECLARED by a MODULE
      'nobody.map()': 'inline-in-dead', // DECLARED by an unreferenced loner
      py: 'python',
      ghost: 'unmatched', // no declaration at 12:0
    });
  });
});

describe('summaryLines', () => {
  it('counts every verdict, sums the graph misses and lists the named ones', () => {
    const loners = [
      { id: 'a', data: { file: 'a.ts', range: '3:0-4:0', exported: true }, name: 'a' },
      { id: 'b', data: { file: 'b.ts', range: '7:0-8:0' }, name: 'b' },
      { id: 'c', data: { file: 'c.ts', range: '1:0-2:0' }, name: 'c' },
      { id: 'd', data: { file: 'd.ts', range: '1:0-2:0' }, name: 'd' },
    ];
    const judged = new Map([
      ['a', 'unreferenced'],
      ['b', 'called'],
      ['c', 'inline'],
      ['d', 'unreferenced'],
    ]);
    expect(summaryLines(10, loners, judged, 1)).toEqual([
      'function graph: 10 nodes, 4 with no edge',
      'graph misses (live code with no edge): 2',
      '  called 1',
      '  used 0',
      '  inline 1',
      '  dunder 0',
      '  decorated 0',
      '  not-a-function 0',
      '  bodiless 0',
      '  python 0',
      '  timeout 0',
      '  unmatched 0',
      '  inline-in-dead 0',
      '  test-only 0',
      '  unreferenced 2',
      'unreferenced:',
      '  a.ts:3 a (exported)',
      '  ... and 1 more',
      'called:',
      '  b.ts:7 b',
    ]);
  });
});

describe('the CLI', () => {
  it.each([[[]], [['a', 'b']], [['.', '--list', '-1']]])('usage error %j exits 2', (args) => {
    const run = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, encoding: 'utf8' });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('usage: node tools/loner-oracle.mjs');
  });
});
