// tools/loner-oracle-python.mjs: the loner oracle's basedpyright half. The pure rules are pinned from
// its file comment; then one workspace is judged by the real basedpyright-langserver, each expected
// verdict written from what the plant is, never from the tool's output. basedpyright is no dependency of cpg
// (loop 15 decision 729): the nightly resolver-harness.yml installs it and runs that case, and names it in
// CPG_BASEDPYRIGHT, so a night without it fails; elsewhere it runs where basedpyright is on PATH.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  findBasedpyright,
  isPythonTest,
  pythonVerdict,
  pythonVerdicts,
  referenceKind,
  serverCommand,
} from './loner-oracle-python.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Loop 15 decision 729: the judge is found as the resolver harness finds its oracle (decision 141).
describe('where basedpyright is', () => {
  const NAME = 'basedpyright-langserver';
  /** A folder with an executable of that name, and one with a folder of that name. */
  function folders() {
    const root = mkdtempSync(join(tmpdir(), 'cpg-judge-'));
    roots.push(root);
    for (const dir of ['has', 'not']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'has', NAME), '');
    chmodSync(join(root, 'has', NAME), 0o755);
    mkdirSync(join(root, 'not', NAME));
    return { has: join(root, 'has'), not: join(root, 'not') };
  }

  it('CPG_BASEDPYRIGHT before PATH; PATH in order, empty entries and a folder of its name skipped', () => {
    const { has, not } = folders();
    const own = join(has, NAME);
    expect(findBasedpyright({ CPG_BASEDPYRIGHT: own, PATH: '' })).toBe(own);
    expect(findBasedpyright({ CPG_BASEDPYRIGHT: '', PATH: `:${not}:${has}` })).toBe(own);
    expect(findBasedpyright({ PATH: not })).toBeUndefined();
    expect(findBasedpyright({})).toBeUndefined();
  });

  it('a CPG_BASEDPYRIGHT that is no file never falls back to PATH', () => {
    const { has } = folders();
    expect(findBasedpyright({ CPG_BASEDPYRIGHT: '/nowhere/bp', PATH: has })).toBeUndefined();
  });

  it('nowhere: the error says how to install it and which variable names it', () => {
    expect(() => serverCommand({ PATH: '' })).toThrow(
      /uv tool install basedpyright==1\.40\.2.*CPG_BASEDPYRIGHT/,
    );
    const { has } = folders();
    expect(serverCommand({ PATH: has })).toBe(join(has, NAME));
  });
});

/** Where nobody named one and PATH has none, the case is skipped. */
const NO_JUDGE =
  (process.env.CPG_BASEDPYRIGHT ?? '') === '' && findBasedpyright(process.env) === undefined;

describe('isPythonTest', () => {
  it.each([
    ['tests/a.py', true],
    ['pkg/test/a.py', true],
    ['pkg/test_a.py', true],
    ['pkg/a_test.py', true],
    ['conftest.py', true],
    ['pkg/__tests__/a.py', true],
    ['pkg/test_a.pyi', true],
    ['pkg/testing.py', false],
    ['pkg/latest.py', false],
  ])('%s -> %s', (file, expected) => expect(isPythonTest(file)).toBe(expected));
});

describe('referenceKind: a declaration', () => {
  it('a reference on a def or class header names a declaration (an @overload, a redefinition), never a call', () => {
    const lines = [
      '    def iter(self): ...',
      'async def iter(x): ...',
      'class Box(Base): ...',
      'x = iter(1)',
    ];
    expect(referenceKind(lines, 0, 8, 4)).toBe('declaration');
    expect(referenceKind(lines, 1, 10, 4)).toBe('declaration');
    expect(referenceKind(lines, 2, 6, 3)).toBe('declaration');
    expect(referenceKind(lines, 3, 4, 4)).toBe('call');
  });
});

describe('referenceKind', () => {
  it('a token followed by `(`, past spaces, is a call; anything else a use', () => {
    const lines = ['x = f(1)', 'y = f (2)', 'z = f', 'g(f)', '@f'];
    expect(referenceKind(lines, 0, 4, 1)).toBe('call');
    expect(referenceKind(lines, 1, 4, 1)).toBe('call');
    expect(referenceKind(lines, 2, 4, 1)).toBe('use');
    expect(referenceKind(lines, 3, 2, 1)).toBe('use');
    expect(referenceKind(lines, 4, 1, 1)).toBe('use');
  });
});

/** A reference in a product file, and one in a test file. */
const product = (call) => ({ file: 'pkg/a.py', call });
const inTest = (call) => ({ file: 'tests/t.py', call });

describe('pythonVerdict', () => {
  const lines = [
    'import x', //                   0
    '', //                           1
    '@app.get(', //                  2
    '    "/a",', //                  3
    ')', //                          4
    'def route(): ...', //           5
    '', //                           6
    'def plain(): ...', //           7
    'class K:', //                   8
    '    def __enter__(self): ...', // 9
  ];
  it('the first rule that holds', () => {
    expect(pythonVerdict('plain', 'timeout', lines, 7)).toBe('timeout');
    expect(pythonVerdict('plain', 'error', lines, 7)).toBe('unmatched');
    expect(pythonVerdict('plain', [product(false), product(true)], lines, 7)).toBe('called');
    expect(pythonVerdict('plain', [product(false), inTest(true)], lines, 7)).toBe('used');
    expect(pythonVerdict('plain', [inTest(true)], lines, 7)).toBe('test-only');
    expect(pythonVerdict('__enter__', [], lines, 9)).toBe('dunder');
    expect(pythonVerdict('route', [], lines, 5)).toBe('decorated'); // a decorator over three lines
    expect(pythonVerdict('plain', [], lines, 7)).toBe('unreferenced'); // a blank line, then `def route`
    // Round two (test review): the order. Test-only before dunder and decorated; a reference before both;
    // dunder before decorated.
    expect(pythonVerdict('__enter__', [inTest(true)], lines, 9)).toBe('test-only');
    expect(pythonVerdict('route', [product(true)], lines, 5)).toBe('called');
    const decoratedDunder = ['@functools.cache', 'def __hash__(self): ...'];
    expect(pythonVerdict('__hash__', [], decoratedDunder, 1)).toBe('dunder');
    // A declaration (another @overload of it) is no reference at all.
    const decl = { file: 'pkg/a.py', call: false, declaration: true };
    expect(pythonVerdict('plain', [decl], lines, 7)).toBe('unreferenced');
    expect(pythonVerdict('plain', [decl, product(false)], lines, 7)).toBe('used');
    // A reference beats the structural labels: a dunder someone calls by name is called.
    expect(pythonVerdict('__enter__', [product(true)], lines, 9)).toBe('called');
  });
});

/** A Python loner of pkg/a.py, its name at row:col (rows 1-based). */
const loner = (id, row, col, length) => ({
  id,
  name: id,
  data: {
    file: 'pkg/a.py',
    range: `${row}:0-${row}:30`,
    name_range: `${row}:${col}-${row}:${col + length}`,
  },
});

describe('pythonVerdicts with basedpyright', () => {
  it.skipIf(NO_JUDGE)(
    'judges every plant of a small workspace (skipped without basedpyright on PATH)',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'cpg-loner-py-'));
      roots.push(root);
      mkdirSync(join(root, 'pkg'));
      mkdirSync(join(root, 'tests'));
      const files = {
        'pkg/__init__.py': '',
        'pkg/a.py': [
          'def called(): ...', //            1: called at 4
          'def passed(): ...', //            2: passed at 4
          'def only_tests(): ...', //        3: only_tests at 4
          'def nobody(): ...', //            4: nobody at 4
          'class Box:', //                   5
          '    def run(self): ...', //       6: run at 8
          '    def __len__(self): ...', //   7: __len__ at 8
          'def imported(): ...', //          8: imported at 4
          '',
        ].join('\n'),
        // Round two (test review): a name only an import names is used.
        'pkg/reexport.py': 'from pkg.a import imported\n',
        'pkg/main.py': [
          'from pkg.a import called, passed, Box',
          'called()',
          'handlers = [passed]',
          'Box().run()',
          '',
        ].join('\n'),
        'tests/test_a.py': 'from pkg.a import only_tests\nonly_tests()\n',
      };
      for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
      const loners = [
        loner('called', 1, 4, 6),
        loner('passed', 2, 4, 6),
        loner('only_tests', 3, 4, 10),
        loner('nobody', 4, 4, 6),
        loner('run', 6, 8, 3),
        loner('__len__', 7, 8, 7),
        // No name_range: the range's start is asked (here the name's own position).
        { id: 'imported', name: 'imported', data: { file: 'pkg/a.py', range: '8:4-8:12' } },
      ];
      const got = await pythonVerdicts(root, loners);
      expect(Object.fromEntries(got)).toEqual({
        called: 'called', // called()
        passed: 'used', // [passed]: a value
        only_tests: 'test-only', // only tests/test_a.py names it
        nobody: 'unreferenced',
        run: 'called', // Box().run(): basedpyright types the receiver
        __len__: 'dunder', // len() would call it; nothing names it
        imported: 'used', // only pkg/reexport.py's import names it
      });
    },
    120_000,
  );
});
