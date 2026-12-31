// Which imports ty would read as another module than python-path (loop 15 decisions 686, 694; sprint 15A),
// and the text it is given instead. ty's own search order was probed on ty 1.5.0 and is stated in
// ty-search.ts; the expected values are read off each layout by hand from python-path's rules and those.
import type { WorkspacePath } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { ImportBindingRef } from './contract';
import type { PythonPathOptions } from './python-path';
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
    ['the same, in the project ty reads it from', 'a/t/use.py', from('t.fake', 'F'), FAKES, []],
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
    [
      'a module in `python`, where ty looks and python-path does not',
      'use.py',
      from('t.fake', 'F'),
      ['python/t/__init__.py', 'python/t/fake.py'],
      ['t.fake'],
    ],
    [
      'a module both the root and `src` hold',
      'use.py',
      from('t.fake', 'F'),
      ['t/__init__.py', 't/fake.py', 'src/t/__init__.py', 'src/t/fake.py'],
      ['t.fake'],
    ],
    [
      'a module in a folder X that holds an X',
      'use.py',
      from('pkg.m', 'F'),
      ['pkg/pkg/__init__.py', 'pkg/pkg/m.py'],
      ['pkg.m'],
    ],
    [
      'a package beside a module file of its name: both read the package',
      'b/bb/use.py',
      from('aa', 'F'),
      ['a/aa.py', 'a/aa/__init__.py'],
      [],
    ],
    [
      'a file in a folder above the importing one',
      'x/y/use.py',
      from('helper', 'F'),
      ['x/helper.py'],
      ['helper'],
    ],
    [
      'the same, where that folder is a package',
      'x/y/use.py',
      from('helper', 'F'),
      ['x/__init__.py', 'x/helper.py'],
      [],
    ],
    ['a standard library name in a folder above', 'x/y/use.py', whole('json'), ['x/json.py'], []],
    [
      'a module of a folder with no `__init__.py`, which only ty finds',
      'b/bb/use.py',
      from('t', 'fake'),
      ['a/t/fake.py'],
      ['t'],
    ],
    [
      'the same, relative, in the second project',
      'b/t/use.py',
      from('', 'fake', 1),
      ['a/t/fake.py', 'b/t/fake.py'],
      ['.'],
    ],
    ['a name nothing holds', 'b/bb/use.py', whole('requests'), ['a/aa/m.py'], []],
  ])('%s', (_, file, binding, others, expected) => {
    expect(misreadIn(file, binding, ...others).toSorted()).toEqual([...expected].toSorted());
  });
});

const hide = (text: string, ...modules: string[]) => withoutModules(text, new Set(modules));

describe('tySearch: where ty looks (decisions 678, 686)', () => {
  it.each([
    [['a', 'b'], ['b/t/use.py']],
    [['b', 'a'], ['a/t/use.py']],
  ])(
    'of two copies, ty reads the one in the first of %j: only the other package is shown less',
    (order, hidden) => {
      const files = ['a/t/__init__.py', 'a/t/fake.py', 'b/t/__init__.py', 'b/t/fake.py'];
      const { misread } = tySearch(
        '/ws',
        { projectPackages: new Map([['t', order.map((root) => wsPath(root))]]) },
        new Map([
          ...files.map((file): [WorkspacePath, ImportBindingRef[]] => [wsPath(file), []]),
          [wsPath('a/t/use.py'), [from('t.fake', 'F')]],
          [wsPath('b/t/use.py'), [from('t.fake', 'F')]],
        ]),
      );
      expect([...misread.keys()]).toEqual(hidden);
    },
  );

  it("python-path's source roots, then its projects' package roots, each once", () => {
    const { extraPaths } = tySearch(
      '/ws',
      {
        sourceRoots: [wsPath('lib'), wsPath('a')],
        projectPackages: new Map([
          ['aa', [wsPath('a')]],
          ['bb', [wsPath('b')]],
        ]),
      },
      new Map(),
    );
    expect(extraPaths).toEqual(['lib', 'a', 'b']);
  });
});

describe('tySearch: a hidden wildcard', () => {
  it('may bind the names of either copy', () => {
    const files = ['a/t/__init__.py', 'a/t/fake.py', 'b/t/__init__.py', 'b/t/fake.py'];
    const { misread } = tySearch(
      '/ws',
      {
        projectPackages: new Map([
          ['aa', [wsPath('a')]],
          ['bb', [wsPath('b')]],
        ]),
      },
      new Map([
        ...files.map((file): [WorkspacePath, ImportBindingRef[]] => [wsPath(file), []]),
        [wsPath('b/t/use.py'), [from('fake', '*', 1)]],
      ]),
    );
    expect(misread.get(wsPath('b/t/use.py'))?.wildcards.toSorted()).toEqual([
      'a/t/fake.py',
      'b/t/fake.py',
    ]);
  });
});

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
    'import a.b as x, c;y()',
    'import a,b;y()',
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

  it('an `import` keeps its other modules', () => {
    expect(hide('import a.b, json, c as d\n', 'a', 'a.b', 'c')).toMatch(/\bimport json\b/);
  });

  it('with only `a.b` hidden, `a` itself stays what it is', () => {
    const shown = hide('import a.b\n', 'a.b');
    expect(shown).not.toMatch(/\ba\.b\b/);
    expect(shown).not.toMatch(/\ba\s*=/);
  });

  it('two hidden modules of one file are both gone', () => {
    const shown = hide('from .f import x\nfrom ..g import y\nfrom .h import z\n', '.f', '..g');
    expect(shown).not.toMatch(/\.f|\.\.g/);
    expect(shown).toContain('from .h import z');
  });
});

/** `extraPaths`, then `<file> <module>` of each misread import. `file: statement, statement; file`. */
function searchOf(spec: string, layout: PythonPathOptions = {}) {
  const imports = new Map(
    spec.split('; ').map((entry) => {
      const [path = '', statements = ''] = entry.split(': ');
      const bindings = statements.split(', ').flatMap((statement) => {
        const [, dots = '', module = '', name] =
          /^from (\.*)(\S*) import (\S+)$/.exec(statement) ?? [];
        if (name !== undefined) return [from(module, name, dots.length)];
        return statement === '' ? [] : [whole(statement.replace('import ', ''))];
      });
      return [wsPath(path), bindings] as const;
    }),
  );
  const { extraPaths, misread } = tySearch('/ws', layout, imports);
  const hidden = [...misread].flatMap(([path, { modules }]) =>
    [...modules].map((module) => `${path} ${module}`),
  );
  return { extraPaths, hidden };
}
const besideOf = (...entries: readonly (readonly [string, string, string])[]) => ({
  besideScripts: new Map(
    entries.map(([file, module, path]) => [wsPath(file), new Map([[module, wsPath(path)]])]),
  ),
});

// Loop 15 item 3: ty is told of each folder python-path reads a module in and ty would not, as long as no
// file reads anything else for it: the folders hold for every file, before the standard library.
describe('tySearch: the folders only python-path would search', () => {
  it.each<readonly [string, string, PythonPathOptions, readonly string[], readonly string[]]>([
    [
      "a script's own folder",
      'd/__init__.py; d/store.py; d/main.py: from store import N',
      besideOf(['d/main.py', 'store', 'd/store.py']),
      ['d'],
      [],
    ],
    [
      'the folder above one that is run by its name',
      'tools/__init__.py; tools/check/__init__.py; tools/check/__main__.py; tools/check/models.py; tools/check/use.py: from check.models import N',
      {},
      ['tools'],
      [],
    ],
    [
      'the folder above a package that no name leads to',
      '.github/scripts/pkg/__init__.py; .github/scripts/pkg/deep/__init__.py; .github/scripts/pkg/m.py; .github/scripts/pkg/deep/use.py: from ..m import N',
      {},
      ['.github/scripts'],
      [],
    ],
    [
      'none when ty finds the module by itself',
      'pkg/__init__.py; pkg/m.py; pkg/use.py: from .m import N; use.py: from pkg.m import N',
      {},
      [],
      [],
    ],
    [
      'not a folder with a module named as one of the standard library',
      'd/__init__.py; d/store.py; d/logging.py; d/main.py: from store import N',
      besideOf(['d/main.py', 'store', 'd/store.py']),
      [],
      [],
    ],
    [
      'nor with a package named so',
      'd/__init__.py; d/store.py; d/json/__init__.py; d/main.py: from store import N',
      besideOf(['d/main.py', 'store', 'd/store.py']),
      [],
      [],
    ],
    [
      'not when another file would read its module for a library',
      'd/__init__.py; d/store.py; d/requests.py; d/main.py: from store import N; use.py: import requests',
      besideOf(['d/main.py', 'store', 'd/store.py']),
      [],
      [],
    ],
    [
      'nor when another file would read its module for the one it reads now',
      'utils.py; d/__init__.py; d/store.py; d/utils.py; d/main.py: from store import N; use.py: from utils import N',
      besideOf(['d/main.py', 'store', 'd/store.py']),
      [],
      [],
    ],
    [
      'two scripts with a module of one name: the second loses only what ty never found',
      'a/__init__.py; a/store.py; a/main.py: from store import N; b/__init__.py; b/store.py; b/main.py: from store import N',
      besideOf(['a/main.py', 'store', 'a/store.py'], ['b/main.py', 'store', 'b/store.py']),
      ['a', 'b'],
      ['b/main.py store'],
    ],
  ])('%s', (_, spec, layout, extraPaths, hidden) => {
    expect(searchOf(spec, layout)).toEqual({ extraPaths, hidden });
  });

  it('they come after the source roots and the projects', () => {
    const { extraPaths } = searchOf('d/__init__.py; d/store.py; d/main.py: from store import N', {
      sourceRoots: [wsPath('lib')],
      projectPackages: new Map([['aa', [wsPath('a')]]]),
      ...besideOf(['d/main.py', 'store', 'd/store.py']),
    });
    expect(extraPaths).toEqual(['lib', 'a', 'd']);
  });
});
