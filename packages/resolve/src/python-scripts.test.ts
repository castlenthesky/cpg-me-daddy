// The modules a script reads beside itself, and a folder that is run by its name (loop 15 item 3, sprint
// 15C). Expected values are Python's: `python D/main.py` puts D first on `sys.path`, whether D is a package
// or not; `python -m H` is run from the folder above H. What only looks like either is refused (C1): a file
// that is no script, and `from H import N` in a folder named as the library it wraps.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ImportBindingRef, RefSite } from './contract';
import { PythonPathResolver, type PythonPathOptions } from './python-path';
import { modulesBesideScripts, type PythonFile } from './python-scripts';

/** `from a.b import c`, `from . import c` or `import a.b`. */
function bindingOf(statement: string): ImportBindingRef {
  const [, dots = '', module = '', imported = ''] =
    /^from (\.*)(\S*) import (\S+)$/.exec(statement) ?? [];
  if (imported !== '') return { module, relativeDepth: dots.length, imported, local: imported };
  const whole = statement.replace('import ', '');
  return { module: whole, relativeDepth: 0, local: whole.split('.')[0] ?? '' };
}
const importSite = (file: string, statement: string, scope = '$root'): RefSite => ({
  id: statement,
  nodeId: statement,
  filePath: wsPath(file),
  kind: 'import',
  scope,
  position: { row: 0, column: 0 },
  nameParts: [],
  importBinding: bindingOf(statement),
});

/** `path` or `path!` (a script), then what it imports. */
type Source = Readonly<Record<string, readonly string[]>>;
const filesOf = (source: Source) =>
  new Map(
    Object.entries(source).map(([name, statements]) => {
      const path = name.replace('!', '');
      const file: PythonFile = {
        refSites: statements.map((statement) => importSite(path, statement)),
        ...(name.endsWith('!')
          ? { pythonClasses: { classes: [], renames: [], script: true as const } }
          : {}),
      };
      return [wsPath(path), file] as const;
    }),
  );
/** `<file> <module> <file read>` for each. */
const besideOf = (source: Source, layout: PythonPathOptions = {}): readonly string[] =>
  [...modulesBesideScripts('/ws', layout, filesOf(source))].flatMap(([file, modules]) =>
    [...modules].map(([module, path]) => `${file} ${module} ${path}`),
  );

describe('modulesBesideScripts: what a script in a package reads of its own folder', () => {
  it.each<readonly [string, Source, readonly string[]]>([
    [
      'a module beside it',
      { 'd/__init__.py': [], 'd/main.py!': ['from store import Store'], 'd/store.py': [] },
      ['d/main.py store d/store.py'],
    ],
    [
      'a package beside it, and a module in that package',
      {
        'd/__init__.py': [],
        'd/main.py!': ['import kit', 'from kit.part import Part'],
        'd/kit/__init__.py': [],
        'd/kit/part.py': [],
      },
      ['d/main.py kit d/kit/__init__.py', 'd/main.py kit.part d/kit/part.py'],
    ],
    [
      'the module it reads beside itself runs with the same search path, and so does the next',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from store import Store'],
        'd/store.py': ['from rows import Row'],
        'd/rows.py': ['from store import Store'],
      },
      ['d/main.py store d/store.py', 'd/store.py rows d/rows.py', 'd/rows.py store d/store.py'],
    ],
    [
      'a module further down: still the script’s folder, not the module’s own',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from kit.part import Part'],
        'd/store.py': [],
        'd/kit/__init__.py': [],
        'd/kit/part.py': ['from store import Store'],
        'd/kit/store.py': [],
      },
      ['d/main.py kit.part d/kit/part.py', 'd/kit/part.py store d/store.py'],
    ],
    [
      'two scripts that read one module, and would give it two others: neither',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from kit.part import Part'],
        'd/store.py': [],
        'd/kit/__init__.py': [],
        'd/kit/run.py!': ['from part import Part'],
        'd/kit/part.py': ['from store import Store'],
        'd/kit/store.py': [],
      },
      ['d/main.py kit.part d/kit/part.py', 'd/kit/run.py part d/kit/part.py'],
    ],
    [
      'a folder beside it with no `__init__.py` is a package too (PEP 420)',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from plain.part import V'],
        'd/two.py!': ['from plain import part'],
        'd/plain/part.py': [],
      },
      ['d/main.py plain.part d/plain/part.py', 'd/two.py plain.part d/plain/part.py'],
    ],
    [
      'also when the script names that module in full',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from d.store import Store'],
        'd/store.py': ['from rows import Row'],
        'd/rows.py': [],
      },
      ['d/store.py rows d/rows.py'],
    ],
    [
      'no script in the folder: nothing (`openai` is the library, not the file beside)',
      { 'd/__init__.py': [], 'd/main.py': ['from openai import Client'], 'd/openai.py': [] },
      [],
    ],
    [
      'a file beside a script that no script reads: nothing',
      {
        'd/__init__.py': [],
        'd/main.py!': [],
        'd/other.py': ['from store import Store'],
        'd/store.py': [],
      },
      [],
    ],
    [
      'the file beside imports the name itself: the name is the library both mean',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from openai import Client', 'from store import Store'],
        'd/openai.py': ['from openai.types import Model'],
        'd/store.py': [],
      },
      ['d/main.py store d/store.py'],
    ],
    [
      'a package beside it whose modules name it',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from kit.part import Part'],
        'd/kit/__init__.py': [],
        'd/kit/part.py': ['from kit.other import Other'],
        'd/kit/other.py': [],
      },
      ['d/main.py kit.part d/kit/part.py', 'd/kit/part.py kit.other d/kit/other.py'],
    ],
    [
      'a package beside it that wraps the library of its name',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from openai.part import Part'],
        'd/openai/__init__.py': [],
        'd/openai/part.py': ['from openai.types import Model'],
      },
      [],
    ],
    [
      'a package beside it whose `__init__.py` reads its own module of that name',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from kit import Kit'],
        'd/kit/__init__.py': ['from .kit import Kit'],
        'd/kit/kit.py': [],
      },
      ['d/main.py kit d/kit/__init__.py'],
    ],
    [
      'the file beside imports the library of its name whole',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from openai import Client'],
        'd/openai.py': ['import openai'],
      },
      [],
    ],
    [
      'a package and its module in one import: Python loads the package first and asks it for the name',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from kit import part'],
        'd/kit/__init__.py': [],
        'd/kit/part.py': ['from store import Store'],
        'd/store.py': [],
      },
      ['d/main.py kit d/kit/__init__.py', 'd/kit/part.py store d/store.py'],
    ],
    [
      '`__main__` is the script itself, not the file of that name beside it (loop 15 decision 736)',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from __main__ import task', 'from store import Store'],
        'd/__main__.py': [],
        'd/store.py': [],
      },
      ['d/main.py store d/store.py'],
    ],
    [
      'the script’s folder is no package, that of the module it reads is',
      {
        'd/main.py!': ['from kit.part import Part'],
        'd/store.py': [],
        'd/kit/__init__.py': [],
        'd/kit/part.py': ['from store import Store'],
      },
      ['d/kit/part.py store d/store.py'],
    ],
    [
      'a module outside the script’s folder may run without the script',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from lib.use import Use'],
        'd/store.py': [],
        'lib/__init__.py': [],
        'lib/use.py': ['from store import Store'],
      },
      [],
    ],
    [
      'a relative import that finds nothing is not looked for beside the script',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from kit.part import Part'],
        'd/store.py': [],
        'd/kit/__init__.py': [],
        'd/kit/part.py': ['from .store import Store'],
      },
      ['d/main.py kit.part d/kit/part.py'],
    ],
    [
      'a module of a folder with no `__init__.py` that python-path finds elsewhere',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from plain import part'],
        'd/plain/part.py': [],
        'plain/part.py': [],
      },
      [],
    ],
    [
      'a module of the standard library',
      { 'd/__init__.py': [], 'd/main.py!': ['import logging'], 'd/logging.py': [] },
      [],
    ],
    [
      'a module python-path finds elsewhere',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from store import Store', 'from kit.part import Part'],
        'd/store.py': [],
        'store.py': [],
        'd/kit/part.py': [],
        'kit/__init__.py': [],
      },
      [],
    ],
    [
      'a folder that is no package: python-path searches it for every file already',
      { 'd/main.py!': ['from store import Store'], 'd/store.py': [] },
      [],
    ],
    [
      'a relative import, and a module that is not there',
      {
        'd/__init__.py': [],
        'd/main.py!': ['from .store import Store', 'from absent import x'],
        'd/store.py': [],
      },
      [],
    ],
    [
      "two scripts' folders with one module name: each reads its own",
      {
        'a/__init__.py': [],
        'a/main.py!': ['from store import Store'],
        'a/store.py': [],
        'b/__init__.py': [],
        'b/main.py!': ['from store import Store'],
        'b/store.py': [],
      },
      ['a/main.py store a/store.py', 'b/main.py store b/store.py'],
    ],
  ])('%s', (_, source, expected) => {
    expect(besideOf(source).toSorted()).toEqual([...expected].toSorted());
  });

  // `python pkg/main.py` stops at a relative import: a file with one runs as `python -m pkg.main`, which
  // searches the folder it is started in, not the file's own.
  it.each<readonly [string, readonly RefSite[], readonly string[]]>([
    [
      'a relative import: it cannot be run by its path',
      [importSite('d/main.py', 'from .config import load')],
      [],
    ],
    [
      'one with a fallback for the same name: it is written to run both ways',
      [
        importSite('d/main.py', 'from .config import load'),
        { ...importSite('d/main.py', 'from config import load'), importFallback: true },
      ],
      ['d/main.py store', 'd/main.py config'],
    ],
    [
      'a relative import as the fallback',
      [
        importSite('d/main.py', 'from config import load'),
        { ...importSite('d/main.py', 'from .config import load'), importFallback: true },
      ],
      ['d/main.py store', 'd/main.py config'],
    ],
    [
      'a relative import in a function, which may never run',
      [importSite('d/main.py', 'from .config import load', 'file:d/main.py:METHOD:f')],
      ['d/main.py store'],
    ],
  ])('a script with %s', (_, sites, expected) => {
    const files = filesOf({
      'd/__init__.py': [],
      'd/main.py!': [],
      'd/store.py': [],
      'd/config.py': [],
    });
    files.set(wsPath('d/main.py'), {
      pythonClasses: { classes: [], renames: [], script: true },
      refSites: [importSite('d/main.py', 'from store import Store'), ...sites],
    });
    const got = [...modulesBesideScripts('/ws', {}, files)].flatMap(([file, modules]) =>
      [...modules.keys()].map((module) => `${file} ${module}`),
    );
    expect(got.toSorted()).toEqual(expected.toSorted());
  });

  // Each script's own walk over all 150 modules took 22,500 readings; one walk of the folder takes 300.
  it('scripts of one folder that read the same modules: each file is read once', () => {
    const n = 150;
    const source: Record<string, readonly string[]> = { 'd/__init__.py': [] };
    for (let i = 0; i < n; i += 1) {
      source[`d/run${String(i)}.py!`] = [`from mod${String(i)} import x`];
      source[`d/mod${String(i)}.py`] = [`from mod${String((i + 1) % n)} import x`];
    }
    let reads = 0;
    const files = new Map(
      [...filesOf(source)].map(([path, { refSites, ...rest }]) => [
        path,
        {
          ...rest,
          get refSites() {
            reads += 1;
            return refSites;
          },
        },
      ]),
    );
    expect(modulesBesideScripts('/ws', {}, files).size).toBe(2 * n);
    expect(reads).toBeLessThan(10 * n);
  });

  it('a module with classes is no script by that', () => {
    const files = filesOf({ 'd/__init__.py': [], 'd/main.py': [], 'd/store.py': [] });
    files.set(wsPath('d/main.py'), {
      pythonClasses: { classes: [], renames: [] },
      refSites: [importSite('d/main.py', 'from store import Store')],
    });
    expect(modulesBesideScripts('/ws', {}, files)).toEqual(new Map());
  });

  it('an import inside a function is read there too', () => {
    const files = filesOf({ 'd/__init__.py': [], 'd/main.py!': [], 'd/store.py': [] });
    files.set(wsPath('d/main.py'), {
      pythonClasses: { classes: [], renames: [], script: true },
      refSites: [importSite('d/main.py', 'from store import Store', 'f')],
    });
    expect(modulesBesideScripts('/ws', {}, files).get(wsPath('d/main.py'))).toEqual(
      new Map([['store', 'd/store.py']]),
    );
  });

  it('a module under a source root is found there, not beside', () => {
    const source = {
      'd/__init__.py': [],
      'd/main.py!': ['from store import Store'],
      'd/store.py': [],
      'lib/store.py': [],
    };
    expect(besideOf(source, { sourceRoots: [wsPath('lib')] })).toEqual([]);
    expect(besideOf(source)).toEqual(['d/main.py store d/store.py']);
  });
});

/** Every file defines `N`. */
const lookupOf = (files: readonly string[]): DefinitionLookup => ({
  symbolAt: () => undefined,
  symbolNamed: (file, name) =>
    files.includes(file) && name === 'N' ? `\`${file}\`/N().` : undefined,
  hasSymbol: () => true,
  isIndexed: (file) => files.includes(file),
  importBindings: () => [],
  dunderAll: () => undefined,
  exactDunderAll: () => undefined,
});

/** What the import `statement` of `file` is linked to, else why it is not; then what it loads. */
async function answerOf(
  file: string,
  statement: string,
  others: readonly string[],
  options: PythonPathOptions = {},
): Promise<readonly string[]> {
  const resolver = new PythonPathResolver(options);
  await resolver.open({ rootPath: '/ws', definitions: lookupOf([file, ...others]) });
  const site = importSite(file, statement);
  const { resolutions } = await resolver.resolve(wsPath(file), [site]);
  const { module, relativeDepth, imported } = bindingOf(statement);
  const loads = await resolver.loads(wsPath(file), [
    {
      id: 'q',
      nodeId: 'q',
      module,
      relativeDepth,
      ...(imported === undefined ? {} : { imported }),
    },
  ]);
  const [answer] = resolutions;
  return [answer?.target?.fqn ?? answer?.reason ?? 'none', ...(loads.get('q') ?? [])];
}

const storeBeside = (path: string) => ({
  besideScripts: new Map([[wsPath('d/main.py'), new Map([['store', wsPath(path)]])]]),
});

describe('python-path, beside a script', () => {
  const FILES = ['d/__init__.py', 'd/store.py'];

  it('reads the module it is given for that file, and for no other', async () => {
    const options = storeBeside('d/store.py');
    expect(await answerOf('d/main.py', 'from store import N', FILES, options)).toEqual([
      '`d/store.py`/N().',
      'd/store.py',
    ]);
    expect(await answerOf('d/other.py', 'from store import N', FILES, options)).toEqual([
      'module-not-found',
    ]);
  });

  it('a module of a folder with no `__init__.py`: `from plain import part` is `plain.part`', async () => {
    const part = wsPath('d/plain/part.py');
    const besideScripts = new Map([[wsPath('d/main.py'), new Map([['plain.part', part]])]]);
    const files = ['d/__init__.py', part];
    for (const [statement, target] of [
      ['from plain import part', '`d/plain/part.py`/'],
      ['from plain.part import N', '`d/plain/part.py`/N().'],
    ] as const)
      expect(await answerOf('d/main.py', statement, files, { besideScripts })).toEqual([
        target,
        part,
      ]);
  });

  it('only when no root has one', async () => {
    const files = [...FILES, 'store.py'];
    expect(
      await answerOf('d/main.py', 'from store import N', files, storeBeside('d/store.py')),
    ).toEqual(['`store.py`/N().', 'store.py']);
  });
});

describe('python-path, in a folder that is run by its name', () => {
  const IN = 'tools/check/deep/use.py';
  const RUN = [
    'tools/__init__.py',
    'tools/check/__init__.py',
    'tools/check/__main__.py',
    'tools/check/models.py',
    'tools/check/deep/__init__.py',
  ];
  it.each<readonly [string, string, readonly string[], readonly string[]]>([
    [
      'its module, by its name',
      'from check.models import N',
      RUN,
      ['`tools/check/models.py`/N().', 'tools/check/models.py'],
    ],
    [
      'its module, from the folder: `from check import models` is `check.models`',
      'from check import models',
      RUN,
      ['`tools/check/models.py`/', 'tools/check/models.py'],
    ],
    [
      'the folder has no `__main__`: it may wrap a library of that name',
      'from check.models import N',
      RUN.filter((path) => !path.endsWith('__main__.py')),
      ['module-not-found'],
    ],
    [
      'a name of the folder itself may be the library’s',
      'from check import N',
      RUN,
      ['module-not-found'],
    ],
    ['the folder alone', 'import check', RUN, ['module-not-found']],
    ['a module it does not hold', 'from check.absent import N', RUN, ['module-not-found']],
    [
      'the name is found at the root: that one is meant, and it has no such module',
      'from check.models import N',
      [...RUN, 'check.py'],
      ['module-not-found'],
    ],
    [
      'two such folders, one in the other',
      'from check.models import N',
      [
        'tools/__init__.py',
        'tools/check/__init__.py',
        'tools/check/__main__.py',
        'tools/check/models.py',
        'tools/check/deep/__init__.py',
        'tools/check/deep/check/__init__.py',
        'tools/check/deep/check/__main__.py',
        'tools/check/deep/check/models.py',
      ],
      ['module-not-found'],
    ],
  ])('%s', async (title, statement, files, expected) => {
    const file = title.startsWith('two such') ? 'tools/check/deep/check/use.py' : IN;
    expect(await answerOf(file, statement, files)).toEqual(expected);
  });

  it('a file outside the folder does not read it', async () => {
    expect(await answerOf('tools/use.py', 'from check.models import N', RUN)).toEqual([
      'module-not-found',
    ]);
  });

  it('a name of the standard library is never the folder', async () => {
    const files = RUN.map((path) => path.replace('/check', '/logging'));
    expect(await answerOf('tools/logging/use.py', 'from logging.models import N', files)).toEqual([
      'module-not-found',
    ]);
  });

  it('a name that a project ships is that project’s', async () => {
    const projectPackages = new Map([['check', [wsPath('lib')]]]);
    expect(
      await answerOf(IN, 'from check.models import N', [...RUN, 'lib/check/__init__.py'], {
        projectPackages,
      }),
    ).toEqual(['module-not-found']);
  });
});
