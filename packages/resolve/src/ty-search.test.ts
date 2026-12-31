// Which imports ty would read as another module than python-path (loop 15 decisions 686, 694; sprint 15A),
// and the text it is given instead. ty's own search order was probed on ty 1.5.0 and is stated in
// ty-search.ts; the expected values are read off each layout by hand from python-path's rules and those.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { ImportBindingRef } from './contract';
import { tySearch, withoutModules } from './ty-search';

const from = (module: string, imported: string, relativeDepth = 0): ImportBindingRef => ({
  module,
  relativeDepth,
  imported,
  local: imported,
});
const whole = (module: string): ImportBindingRef => ({ module, relativeDepth: 0, local: module });

/** The files of a workspace whose projects are `a` and `b`, one of them importing. */
function misreadIn(file: string, binding: ImportBindingRef, ...others: string[]): string[] {
  const imports = new Map(others.map((path) => [wsPath(path), [] as ImportBindingRef[]]));
  imports.set(wsPath(file), [binding]);
  const { misread } = tySearch(
    '/ws',
    {
      projectPackages: new Map([
        ['aa', [wsPath('a')]],
        ['bb', [wsPath('b')]],
      ]),
    },
    imports,
  );
  return [...(misread.get(wsPath(file))?.modules ?? [])];
}

describe('tySearch: which imports are misread', () => {
  const FAKES = ['a/t/__init__.py', 'a/t/fake.py', 'b/t/__init__.py', 'b/t/fake.py'];
  it.each<readonly [string, string, ImportBindingRef, readonly string[], readonly string[]]>([
    ['one name in two projects', 'b/t/use.py', from('t.fake', 'F'), FAKES, ['t.fake']],
    ['the same, relative', 'b/t/use.py', from('fake', 'F', 1), FAKES, ['.fake']],
    [
      'the same, whole: the package is another one too',
      'b/t/use.py',
      whole('t.fake'),
      FAKES,
      ['t', 't.fake'],
    ],
    [
      'one name in one project',
      'b/bb/use.py',
      from('aa.m', 'F'),
      ['a/aa/__init__.py', 'a/aa/m.py'],
      [],
    ],
    [
      'a standard library name a project root holds',
      'b/bb/use.py',
      whole('logging'),
      ['a/logging.py'],
      ['logging'],
    ],
    ['a standard library name nothing holds', 'b/bb/use.py', whole('logging'), ['a/aa/m.py'], []],
    ['a name nothing holds', 'b/bb/use.py', whole('requests'), ['a/aa/m.py'], []],
  ])('%s', (_, file, binding, others, expected) => {
    expect(misreadIn(file, binding, ...others).toSorted()).toEqual([...expected].toSorted());
  });
});

const hide = (text: string, ...modules: string[]) => withoutModules(text, new Set(modules));

describe('withoutModules: the text ty is given', () => {
  it.each([
    'import a.b',
    'import a.b as x',
    'import a.b, json',
    'import json, a.b',
    'from a.b import x, y',
    'from a.b import (x,\n    y)',
    'from a.b import *',
    'from a.b\\\n  import x',
    'import json, \\\n    a.b',
    'if x: import a.b',
    'x = 1; import a.b; y()',
    'x = 1;import a.b,json;y()',
    'import a.b, json  # why',
    '\timport a.b\r',
  ])('%j: the module is gone, every line stays, and what follows on them does not move', (text) => {
    const shown = hide(`${text}\nafter()\n`, 'a', 'a.b');
    expect(shown).not.toMatch(/\ba\.b\b/);
    expect(shown.split('\n')).toHaveLength(`${text}\nafter()\n`.split('\n').length);
    expect(shown.endsWith('\nafter()\n')).toBe(true);
    expect(shown.indexOf('y()')).toBe(text.indexOf('y()'));
    expect(shown.includes('\r')).toBe(text.includes('\r'));
  });

  it('what is not one of the modules is untouched, a longer name and a string among them', () => {
    const text = [
      'import a.bc, xa.b',
      'from a.bc import a',
      'from .a.b import x',
      'x = "a.b"',
      'a.b.c()',
      '# import nothing',
      '',
    ].join('\n');
    expect(hide(text, 'a.b')).toBe(text);
  });

  it('with only `a.b` misread, `import a.b` still binds the package `a`', () => {
    expect(hide('import a.b\n', 'a.b')).toMatch(/^import a\.\S+ *\n$/u);
  });

  it('an `import` keeps its other modules and binds the names of the hidden ones', () => {
    const shown = hide('import a.b, json, c as d\n', 'a', 'a.b', 'c');
    expect(shown).toMatch(/\bimport json\b/);
    expect(shown).toMatch(/\ba\s*=/);
    expect(shown).toMatch(/\bd\s*=/);
  });

  it('two hidden modules of one file are both gone', () => {
    const shown = hide('from .f import x\nfrom ..g import y\nfrom .h import z\n', '.f', '..g');
    expect(shown).not.toMatch(/\.f|\.\.g/);
    expect(shown).toContain('from .h import z');
  });
});
