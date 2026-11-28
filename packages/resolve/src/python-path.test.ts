// PythonPathResolver (U6c.1b). Expected values are written from python-path.ts's doc (the module
// search, the import, call and receiver rules), Python's import system (a package's __init__ beats a
// module file; a relative import counts from the importing file's package) and C-RESOLVE (INV-1, 6,
// 20; the reason vocabulary), never from running the code. The lookup is a table of files and the
// module-level names each declares, so every answer shows which entry it came from.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, RefSite, Resolution } from './contract';
import { PythonPathResolver, type PythonPathOptions } from './python-path';

const fqn = (file: string, name: string) => `\`${file}\`/${name}().`;
const builtinFqn = (name: string) => `site:python-stdlib\`${name}().`;

/** `app/util.py:helper,run app/__init__.py:` = two files, util declaring helper and run. */
function lookup(index: string, builtins: readonly string[] = []): DefinitionLookup {
  const files = new Map<string, string[]>();
  for (const entry of index.split(' ').filter(Boolean)) {
    const [file = '', names = ''] = entry.split(':');
    files.set(file, names.split(',').filter(Boolean));
  }
  const symbols = new Set(builtins.map(builtinFqn));
  for (const [file, names] of files) for (const n of names) symbols.add(fqn(file, n));
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => (files.get(file)?.includes(name) ? fqn(file, name) : undefined),
    hasSymbol: (f) => symbols.has(f),
    isIndexed: (file) => files.has(file),
  };
}

const FROM = /^from (\.*)(\S*) import (\S+)(?: as (\S+))?$/;
const IMPORT = /^import (\S+)(?: as (\S+))?$/;
const OTHER = /^(call|receiver|receiver-type) ?(\S*)$/;

/**
 * One site per spec, row n of `file`: `from ..a.b import c as d`, `import a.b as c`, `no binding`
 * (an import site without importBinding), `call a.b` (nameParts a, b), `call` (none), `receiver g`.
 */
function sites(file: string, specs: readonly string[]): RefSite[] {
  return specs.map((spec, n) => {
    const common = { filePath: wsPath(file), position: { row: n, column: 4 } };
    const node = (kind: string) => `file:${file}:${kind}:$root:${String(n)}`;
    const from = FROM.exec(spec);
    const whole = IMPORT.exec(spec);
    if (from !== null || whole !== null || spec === 'no binding') {
      const [, dots = '', fm = '', imported, fl] = from ?? [];
      const [, wm = '', wl] = whole ?? [];
      const module = from ? fm : wm;
      const local = (from ? (fl ?? imported) : (wl ?? wm.split('.')[0])) ?? '';
      const binding = {
        module,
        relativeDepth: dots.length,
        ...(imported ? { imported } : {}),
        local,
      };
      return {
        ...common,
        id: `i${String(n)}`,
        nodeId: node('IMPORT'),
        kind: 'import',
        nameParts: imported ? [imported] : module.split('.'),
        ...(spec === 'no binding' ? {} : { importBinding: binding }),
      };
    }
    const [, kind = 'call', parts = ''] = OTHER.exec(spec) ?? [];
    return {
      ...common,
      id: `${kind}${String(n)}`,
      nodeId: node('CALL'),
      kind: kind === 'receiver' || kind === 'receiver-type' ? kind : 'call',
      nameParts: parts.split('.').filter(Boolean),
    };
  });
}

const summary = (r: Resolution): string =>
  [
    r.status,
    r.reason ?? '-',
    r.target?.fqn ?? '-',
    r.target?.filePath ?? '-',
    String(r.confidence),
  ].join(' ');

/** `app/util.py helper 0.6` = resolved to that file's helper; `builtin print`; else a reason. */
function expected(text: string): string {
  const [a = '', b = '', c] = text.split(' ');
  if (c !== undefined) return `resolved - ${fqn(a, b)} ${a} ${c}`;
  if (a === 'builtin') return `external builtin ${builtinFqn(b)} - 1`;
  return `unresolved ${a} - - 0`;
}

async function answers(
  file: string,
  specs: readonly string[],
  index: string,
  options: PythonPathOptions = {},
  builtins: readonly string[] = [],
): Promise<string[]> {
  const resolver = new PythonPathResolver(options);
  await resolver.open({ rootPath: '/ws', definitions: lookup(index, builtins) });
  const { resolutions } = await resolver.resolve(wsPath(file), sites(file, specs));
  return resolutions.map(summary);
}

/** `what | file | sites ; separated (the LAST is checked) | index | builtins | sourceRoots | answer` */
function table(text: string) {
  return text
    .trim()
    .split('\n')
    .map((line) => {
      const [what = '', file = '', specs = '', index = '', builtins = '', roots = '', answer = ''] =
        line.split('|').map((cell) => cell.trim());
      const sourceRoots = roots.split(' ').filter(Boolean).map(wsPath);
      return [
        what,
        file,
        specs.split(';').map((s) => s.trim()),
        index,
        builtins.split(' ').filter(Boolean),
        sourceRoots,
        answer,
      ] as const;
    });
}

const IMPORT_ROWS = table(`
the importing directory                    | app/main.py     | from util import helper          | app/util.py:helper                                       |  |            | app/util.py helper 0.6
the directory beats the root               | app/main.py     | from util import helper          | app/util.py:helper util.py:helper                        |  |            | app/util.py helper 0.6
the root                                   | app/main.py     | from util import helper          | util.py:helper                                           |  |            | util.py helper 0.6
the root beats src                         | app/main.py     | from util import helper          | util.py:helper src/util.py:helper                        |  |            | util.py helper 0.6
src                                        | app/main.py     | from util import helper          | src/util.py:helper                                       |  |            | src/util.py helper 0.6
src beats sourceRoots                      | app/main.py     | from util import helper          | src/util.py:helper lib/util.py:helper                    |  | lib        | src/util.py helper 0.6
sourceRoots in their order                 | app/main.py     | from util import helper          | lib/util.py:helper vendor/util.py:helper                 |  | vendor lib | vendor/util.py helper 0.6
no sourceRoots: lib is not searched        | app/main.py     | from util import helper          | lib/util.py:helper                                       |  |            | module-not-found
a package beats a module file              | app/main.py     | from shapes import area          | app/shapes/__init__.py:area app/shapes.py:area           |  |            | app/shapes/__init__.py area 0.6
.py beats .pyi                             | app/main.py     | from util import helper          | app/util.py:helper app/util.pyi:helper                   |  |            | app/util.py helper 0.6
a .py module beats a .pyi package          | app/main.py     | from util import helper          | app/util.py:helper app/util/__init__.pyi:helper          |  |            | app/util.py helper 0.6
a .pyi package beats a .pyi module         | app/main.py     | from util import helper          | app/util/__init__.pyi:helper app/util.pyi:helper         |  |            | app/util/__init__.pyi helper 0.6
a .pyi module alone                        | app/main.py     | from util import helper          | app/util.pyi:helper                                      |  |            | app/util.pyi helper 0.6
each root is searched whole before the next | app/main.py    | from util import helper          | app/util.pyi:helper util.py:helper                       |  |            | app/util.pyi helper 0.6
a dotted module                            | app/main.py     | from shapes.square import area   | app/shapes/square.py:area                                |  |            | app/shapes/square.py area 0.6
a dotted package                           | app/main.py     | from shapes.square import area   | app/shapes/square/__init__.py:area                       |  |            | app/shapes/square/__init__.py area 0.6
the name is not in the module              | app/main.py     | from util import helper          | app/util.py:other                                        |  |            | name-not-exported
the first root found decides               | app/main.py     | from util import helper          | app/util.py:other util.py:helper                         |  |            | name-not-exported
the first candidate found decides          | app/main.py     | from util import helper          | app/util.py:other app/util.pyi:helper                    |  |            | name-not-exported
no module                                  | app/main.py     | from util import helper          | app/main.py:helper                                       |  |            | module-not-found
a submodule                                | app/main.py     | from shapes import square        | app/shapes/__init__.py: app/shapes/square.py:area        |  |            | module-binding
a subpackage                               | app/main.py     | from shapes import square        | app/shapes/__init__.py: app/shapes/square/__init__.py:   |  |            | module-binding
the package's own name beats its submodule | app/main.py     | from shapes import square        | app/shapes/__init__.py:square app/shapes/square.py:      |  |            | app/shapes/__init__.py square 0.6
a .pyi package has submodules too          | app/main.py     | from shapes import square        | app/shapes/__init__.pyi: app/shapes/square.py:           |  |            | module-binding
a plain module has no submodules           | app/main.py     | from shapes import square        | app/shapes.py: app/shapes/square.py:                     |  |            | name-not-exported
import util: found                         | app/main.py     | import util                      | app/util.py:helper                                       |  |            | module-binding
import util: not found                     | app/main.py     | import util                      | app/main.py:                                             |  |            | module-not-found
import a dotted module: found under src    | app/main.py     | import shapes.square             | src/shapes/square.py:                                    |  |            | module-binding
import a dotted module: only the package   | app/main.py     | import shapes.square as sq       | app/shapes/__init__.py:square                            |  |            | module-not-found
a wildcard, module found                   | app/main.py     | from util import *               | app/util.py:helper                                       |  |            | wildcard
a wildcard, module missing                 | app/main.py     | from util import *               |                                                          |  |            | wildcard
no importBinding                           | app/main.py     | no binding                       | app/util.py:helper                                       |  |            | no-definition
from . import a name                       | app/main.py     | from . import helper             | app/__init__.py:helper                                   |  |            | app/__init__.py helper 0.6
from . import a submodule                  | app/main.py     | from . import util               | app/__init__.py: app/util.py:helper                      |  |            | module-binding
from . import with no __init__             | app/main.py     | from . import util               | app/util.py:helper                                       |  |            | module-not-found
from . import a submodule of the root      | main.py         | from . import util               | __init__.py: util.py:                                    |  |            | module-binding
from . import: __init__.py beats .pyi      | app/main.py     | from . import helper             | app/__init__.py:helper app/__init__.pyi:helper           |  |            | app/__init__.py helper 0.6
from . import: __init__.pyi                | app/main.py     | from . import helper             | app/__init__.pyi:helper                                  |  |            | app/__init__.pyi helper 0.6
from .util import a name                   | app/main.py     | from .util import helper         | app/util.py:helper util.py:helper                        |  |            | app/util.py helper 0.6
relative never tries the absolute roots    | app/main.py     | from .util import helper         | util.py:helper src/util.py:helper lib/util.py:helper     |  | lib        | module-not-found
from ..util import a name                  | app/sub/main.py | from ..util import helper        | app/util.py:helper app/sub/util.py:helper                |  |            | app/util.py helper 0.6
from ...util import a name                 | a/b/c/main.py   | from ...util import helper       | a/util.py:helper a/b/util.py:helper util.py:helper       |  |            | a/util.py helper 0.6
from .. import, the base is the root       | app/main.py     | from .. import helper            | __init__.py:helper                                       |  |            | __init__.py helper 0.6
from ... above the root                    | app/main.py     | from ... import helper           | __init__.py:helper                                       |  |            | module-not-found
from ..util above the root                 | main.py         | from ..util import helper        | util.py:helper                                           |  |            | module-not-found
from .util in a root file                  | main.py         | from .util import helper         | util.py:helper                                           |  |            | util.py helper 0.6
`);

const CALL_ROWS = table(`
a same-file name                          | app/main.py | call run                                                       | app/main.py:run                  |       |  | app/main.py run 0.9
through an import                         | app/main.py | from util import helper; call helper                           | app/util.py:helper               |       |  | app/util.py helper 0.8
through an alias                          | app/main.py | from util import helper as h; call h                           | app/util.py:helper               |       |  | app/util.py helper 0.8
an aliased import leaves its name unbound | app/main.py | from util import helper as h; call helper                      | app/util.py:helper               |       |  | no-definition
same-file beats an import                 | app/main.py | from util import helper; call helper                           | app/util.py:helper app/main.py:helper |  |  | app/main.py helper 0.9
the last binding decides: unresolved      | app/main.py | from a import f; from b import f; call f                       | app/a.py:f                       |       |  | no-definition
the last binding decides: resolved        | app/main.py | from b import f; from a import f; call f                       | app/a.py:f                       |       |  | app/a.py f 0.8
the last of two resolved bindings         | app/main.py | from a import f; from b import f; call f                       | app/a.py:f app/b.py:f            |       |  | app/b.py f 0.8
a builtin                                 | app/main.py | call print                                                     |                                  | print |  | builtin print
a builtin name with no builtin SYMBOL     | app/main.py | call print                                                     |                                  |       |  | no-definition
another builtin's SYMBOL does not answer  | app/main.py | call len                                                       |                                  | print |  | no-definition
an import-bound builtin name, unresolved  | app/main.py | from os import open; call open                                 |                                  | open  |  | no-definition
an import-bound builtin name, resolved    | app/main.py | from io import open; call open                                 | app/io.py:open                   | open  |  | app/io.py open 0.8
a whole-module import binds its name      | app/main.py | import print; call print                                       | app/print.py:                    | print |  | no-definition
same-file beats a builtin                 | app/main.py | call print                                                     | app/main.py:print                | print |  | app/main.py print 0.9
a wildcard binds nothing                  | app/main.py | from util import *; call helper                                | app/util.py:helper               |       |  | no-definition
a wildcard does not hide a builtin        | app/main.py | from util import *; call print                                 | app/util.py:helper               | print |  | builtin print
a dotted call                             | app/main.py | from util import helper; call helper.run                       | app/util.py:helper               |       |  | receiver-unknown
no name parts                             | app/main.py | call                                                           | app/main.py:run                  |       |  | no-definition
a receiver site, even for a known name    | app/main.py | receiver run                                                   | app/main.py:run                  |       |  | receiver-unknown
a receiver-type site                      | app/main.py | receiver-type run                                              | app/main.py:run                  |       |  | receiver-unknown
`);

describe('PythonPathResolver: one site at a time', () => {
  it.each([...IMPORT_ROWS, ...CALL_ROWS])(
    '%s',
    async (_what, file, specs, index, builtins, sourceRoots, answer) => {
      const got = await answers(file, specs, index, { sourceRoots }, builtins);
      expect(got.at(-1)).toBe(expected(answer));
    },
  );

  it('the tables hold every row they were written with', () => {
    expect([IMPORT_ROWS.length, CALL_ROWS.length]).toEqual([46, 21]);
  });
});

const state = (s: string) => ({ resolverId: 'python-path', state: s, restarts: 0 });

describe('PythonPathResolver: lifecycle and batch shape', () => {
  const MAIN = 'app/main.py';
  const MIXED = sites(MAIN, [
    'call helper',
    'receiver g',
    'from util import helper',
    'call print',
    'call run',
  ]);
  const ws = {
    rootPath: '/ws',
    definitions: lookup('app/util.py:helper app/main.py:run', ['print']),
  };

  it('declares python-path, syntactic, .py, call and import, headless, no file cap', () => {
    const r = new PythonPathResolver();
    expect([r.id, r.precision]).toEqual(['python-path', 'syntactic']);
    expect(r.capabilities).toStrictEqual({
      extensions: ['.py'],
      kinds: ['call', 'import'],
      host: 'headless',
      maxConcurrentFiles: Number.POSITIVE_INFINITY,
    });
  });

  it('INV-1: every ref in ref order, by refId, resolvedBy python-path; exact fields', async () => {
    const r = new PythonPathResolver();
    await r.open(ws);
    const { resolutions } = await r.resolve(wsPath(MAIN), MIXED);
    expect(resolutions.map((x) => `${x.refId} ${x.resolvedBy} ${summary(x)}`)).toEqual([
      `call0 python-path ${expected('app/util.py helper 0.8')}`,
      `receiver1 python-path ${expected('receiver-unknown')}`,
      `i2 python-path ${expected('app/util.py helper 0.6')}`,
      `call3 python-path ${expected('builtin print')}`,
      `call4 python-path ${expected('app/main.py run 0.9')}`,
    ]);
    const [, recv, imp, builtin] = resolutions;
    expect([recv, imp, builtin]).toStrictEqual([
      {
        refId: 'receiver1',
        status: 'unresolved',
        resolvedBy: 'python-path',
        confidence: 0,
        reason: 'receiver-unknown',
      },
      {
        refId: 'i2',
        status: 'resolved',
        target: { fqn: fqn('app/util.py', 'helper'), filePath: 'app/util.py' },
        resolvedBy: 'python-path',
        confidence: 0.6,
      },
      {
        refId: 'call3',
        status: 'external',
        target: { fqn: builtinFqn('print') },
        resolvedBy: 'python-path',
        confidence: 1,
        reason: 'builtin',
      },
    ]);
  });

  it('diagnostics: python-path, the file, every site, ready, not degraded, 0 ms, none timed out', async () => {
    const r = new PythonPathResolver();
    await r.open(ws);
    const d = {
      resolverId: 'python-path',
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    expect((await r.resolve(wsPath(MAIN), MIXED)).diagnostics).toStrictEqual({
      ...d,
      filePath: MAIN,
      siteCount: 5,
    });
    const empty = await r.resolve(wsPath('app/other.py'), []);
    expect(empty).toStrictEqual({
      resolutions: [],
      diagnostics: { ...d, filePath: 'app/other.py', siteCount: 0 },
    });
  });

  it('INV-6: resolve before open and after close rejects workspace-not-open', async () => {
    const r = new PythonPathResolver();
    await expect(r.resolve(wsPath(MAIN), MIXED)).rejects.toThrow(/^workspace-not-open$/);
    await r.open(ws);
    await r.close();
    await expect(r.resolve(wsPath(MAIN), MIXED)).rejects.toThrow(/^workspace-not-open$/);
  });

  it('status(): stopped, ready while open, stopped after close; no restarts, no lastError', async () => {
    const r = new PythonPathResolver();
    const states = [r.status()];
    await r.open(ws);
    states.push(r.status());
    await r.close();
    states.push(r.status());
    expect(states).toStrictEqual([state('stopped'), state('ready'), state('stopped')]);
  });

  it('INV-20: an already-cancelled token answers every site cancelled; an uncancelled one changes nothing', async () => {
    const r = new PythonPathResolver();
    await r.open(ws);
    const cancelled = await r.resolve(wsPath(MAIN), MIXED, {
      token: { isCancellationRequested: true },
    });
    expect(cancelled.resolutions.map((x) => `${x.refId} ${summary(x)}`)).toEqual(
      MIXED.map((s) => `${s.id} ${expected('cancelled')}`),
    );
    const live = await r.resolve(wsPath(MAIN), MIXED, {
      token: { isCancellationRequested: false },
    });
    expect(live.resolutions).toStrictEqual((await r.resolve(wsPath(MAIN), MIXED)).resolutions);
  });

  it.each(['app/main.pyi', 'app/main.ts', 'app/main.py.bak'])(
    '%s is not .py: every site unsupported-language',
    async (file) => {
      expect(
        await answers(
          file,
          ['call run', 'from util import helper'],
          'app/util.py:helper app/main.pyi:run',
        ),
      ).toEqual([expected('unsupported-language'), expected('unsupported-language')]);
    },
  );

  it('INV-20 before the language rule; both early answers carry the full diagnostics', async () => {
    const r = new PythonPathResolver();
    await r.open(ws);
    const ts = wsPath('app/main.ts');
    const refs = sites(ts, ['call run', 'from util import helper']);
    const cancelled = await r.resolve(ts, refs, { token: { isCancellationRequested: true } });
    const unsupported = await r.resolve(ts, refs);
    expect(cancelled.resolutions.map(summary)).toEqual([
      expected('cancelled'),
      expected('cancelled'),
    ]);
    const main = await r.resolve(wsPath(MAIN), MIXED, { token: { isCancellationRequested: true } });
    const d = {
      resolverId: 'python-path',
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    expect([cancelled.diagnostics, unsupported.diagnostics, main.diagnostics]).toStrictEqual([
      { ...d, filePath: ts, siteCount: 2 },
      { ...d, filePath: ts, siteCount: 2 },
      { ...d, filePath: MAIN, siteCount: 5 },
    ]);
  });

  it('reads the lookup at resolve time; fileChanged caches and clears nothing', async () => {
    let index = '';
    const live: DefinitionLookup = {
      symbolAt: () => undefined,
      symbolNamed: (f, n) => lookup(index).symbolNamed(f, n),
      hasSymbol: (f) => lookup(index).hasSymbol(f),
      isIndexed: (f) => lookup(index).isIndexed(f),
    };
    const r = new PythonPathResolver();
    await r.open({ rootPath: '/ws', definitions: live });
    const refs = sites(MAIN, ['from util import helper']);
    const first = await r.resolve(wsPath(MAIN), refs);
    index = 'app/util.py:helper';
    const second = await r.resolve(wsPath(MAIN), refs);
    index = '';
    await expect(r.fileChanged(wsPath('app/util.py'), null)).resolves.toBeUndefined();
    index = 'app/util.py:helper';
    const third = await r.resolve(wsPath(MAIN), refs);
    expect([first, second, third].flatMap((b) => b.resolutions.map(summary))).toEqual([
      expected('module-not-found'),
      expected('app/util.py helper 0.6'),
      expected('app/util.py helper 0.6'),
    ]);
  });
});
