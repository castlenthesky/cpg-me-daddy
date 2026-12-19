// PythonPathResolver.loads (BMO-204, controller decisions 354 and 354a). Expected values are written
// by hand from python-path.ts's `loads` doc and CPython's import system (importlib._bootstrap:
// `_gcd_import` imports each prefix package of the absolute name, then the module; `_handle_fromlist`
// imports a from-name as a submodule when the package does not bind it; `*` reads `__all__`), checked
// against CPython 3.13 on yggdrasil (reports/R1-entry-importers-checkpoint.md), never from running the
// code. Decision 354a: a statement loads every module whose code it needs to have run, except the
// packages that contain the importer, which are necessarily already initialised; a sibling package is
// not such a package.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ImportBindingRef, ModuleQuestion } from './contract';
import { PythonPathResolver } from './python-path';

const FROM = /^from (\.*)(\S*) import (\S+)$/;
const IMPORT = /^import (\S+)$/;

/** `from ..a import b` / `import a.b` as a binding (the lookup's) or a question (`loads`'). */
function parse(spec: string): { module: string; relativeDepth: number; imported?: string } {
  const from = FROM.exec(spec);
  if (from !== null) {
    const [, dots = '', module = '', imported = ''] = from;
    return { module, relativeDepth: dots.length, imported };
  }
  const whole = IMPORT.exec(spec);
  if (whole === null) throw new Error(`not an import spec: ${spec}`);
  return { module: whole[1] ?? '', relativeDepth: 0 };
}

const fqn = (file: string, name: string) => `\`${file}\`/${name}().`;

/**
 * index: `a/b.py:f,g pkg/__init__.py:` (files and the module-level names each defines); bindings:
 * `;`-separated `<file>: <import spec>` (that file's module-level imports, in order); alls:
 * `;`-separated `<file>: <names>` (a literal, exact `__all__`), or `<file>~: <names>` (an `__all__`
 * that is no literal list: `dunderAll` reads the names, `exactDunderAll` has none).
 */
function lookup(index: string, bindings: string, alls: string): DefinitionLookup {
  const files = new Map<string, string[]>();
  for (const entry of index.split(' ').filter(Boolean)) {
    const [file = '', names = ''] = entry.split(':');
    files.set(file, names.split(',').filter(Boolean));
  }
  const imports = new Map<string, ImportBindingRef[]>();
  for (const entry of bindings
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean)) {
    const [file = '', spec = ''] = entry.split(': ');
    const q = parse(spec);
    const local = q.imported ?? q.module.split('.')[0] ?? '';
    imports.set(file, [...(imports.get(file) ?? []), { ...q, local }]);
  }
  const all = new Map<string, readonly string[]>();
  const exact = new Set<string>();
  for (const entry of alls
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean)) {
    const [named = '', names = ''] = entry.split(': ');
    const file = named.endsWith('~') ? named.slice(0, -1) : named;
    if (file === named) exact.add(file);
    all.set(file, names.split(','));
  }
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => (files.get(file)?.includes(name) ? fqn(file, name) : undefined),
    hasSymbol: () => true,
    isIndexed: (file) => files.has(file),
    importBindings: (file) => imports.get(file) ?? [],
    dunderAll: (file) => all.get(file),
    exactDunderAll: (file) => (exact.has(file) ? all.get(file) : undefined),
  };
}

async function loadsOf(
  file: string,
  spec: string,
  index: string,
  bindings = '',
  alls = '',
  roots: readonly string[] = [],
  projects: Readonly<Record<string, readonly string[]>> = {},
): Promise<string> {
  const resolver = new PythonPathResolver({
    sourceRoots: roots.map(wsPath),
    projectPackages: new Map(Object.entries(projects).map(([n, dirs]) => [n, dirs.map(wsPath)])),
  });
  await resolver.open({ rootPath: '/ws', definitions: lookup(index, bindings, alls) });
  const question: ModuleQuestion = { id: 'q#0', nodeId: 'q', ...parse(spec) };
  const answer = await resolver.loads(wsPath(file), [question]);
  const files = answer.get('q#0') ?? [];
  return files.length === 0 ? '-' : files.join(' ');
}

/** One row per line: what | importing file | import spec | index | bindings | alls | roots | loads. */
function rows(text: string) {
  return text
    .trim()
    .split('\n')
    .map((line) => {
      const [
        what = '',
        file = '',
        spec = '',
        index = '',
        bindings = '',
        alls = '',
        roots = '',
        want = '',
      ] = line.split('|').map((cell) => cell.trim());
      return [
        what,
        file,
        spec,
        index,
        bindings,
        alls,
        roots.split(' ').filter(Boolean),
        want,
      ] as const;
    });
}

const ROWS = rows(`
every package __init__ on the dotted path, then the module | main.py | import a.b.c | a/__init__.py: a/b/__init__.py: a/b/c.py: main.py: | | | | a/__init__.py a/b/__init__.py a/b/c.py
a namespace portion (no __init__) names nothing | main.py | import a.b.c | a/b/__init__.py: a/b/c.py: main.py: | | | | a/b/__init__.py a/b/c.py
a package's .pyi stands for it when no .py | main.py | import a.m | a/__init__.pyi: a/m.py: main.py: | | | | a/__init__.pyi a/m.py
a whole package: its __init__ | main.py | import pkg | pkg/__init__.py: main.py: | | | | pkg/__init__.py
from pkg import a name the package defines: the package alone | app.py | from pkg import f | pkg/__init__.py:f pkg/impl.py:f app.py: | | | | pkg/__init__.py
from pkg import a name it re-exports: the package alone (its own LOADS reach impl) | app.py | from pkg import f | pkg/__init__.py: pkg/impl.py:f app.py: | pkg/__init__.py: from .impl import f | | | pkg/__init__.py
from pkg import a submodule it does not bind: the package and the submodule | app.py | from pkg import impl | pkg/__init__.py: pkg/impl.py:f app.py: | | | | pkg/__init__.py pkg/impl.py
a submodule that is a package: its __init__ | app.py | from pkg import sub | pkg/__init__.py: pkg/sub/__init__.py: pkg/sub.py: app.py: | | | | pkg/__init__.py pkg/sub/__init__.py
a package binding the name by definition beats its submodule (decision 303 Q1) | app.py | from pkg import impl | pkg/__init__.py:impl pkg/impl.py: app.py: | | | | pkg/__init__.py
a package binding the name by import beats its submodule | app.py | from pkg import impl | pkg/__init__.py: pkg/impl.py: pkg/other.py:impl app.py: | pkg/__init__.py: from .other import impl | | | pkg/__init__.py
the package's own unaliased from . import N is passed over (decision 135): the submodule | app.py | from pkg import impl | pkg/__init__.py: pkg/impl.py: app.py: | pkg/__init__.py: from . import impl | | | pkg/__init__.py pkg/impl.py
a visible wildcard binding beats the submodule (decision 136) | app.py | from pkg import impl | pkg/__init__.py: pkg/base.py:impl pkg/impl.py: app.py: | pkg/__init__.py: from .base import * | | | pkg/__init__.py
a plain module's from-name is an attribute, never a submodule | app.py | from util import helper | util.py:helper helper.py: app.py: | | | | util.py
a wildcard loads each __all__ name the package does not bind | app.py | from pkg import * | pkg/__init__.py:f pkg/impl.py: pkg/f.py: app.py: | | pkg/__init__.py: impl,f | | pkg/__init__.py pkg/impl.py
a wildcard with no literal __all__ loads the package alone | app.py | from pkg import * | pkg/__init__.py:f pkg/impl.py: app.py: | | | | pkg/__init__.py
a module found under src: its prefixes under src | main.py | import app.core | src/app/__init__.py: src/app/core.py: main.py: | | | | src/app/__init__.py src/app/core.py
a module found under a source root: its prefixes under that root | main.py | from app.core import f | lib/app/__init__.py: lib/app/core.py:f main.py: | | | lib | lib/app/__init__.py lib/app/core.py
not found: nothing | main.py | import nowhere.x | main.py: nowhere/__init__.py: | | | | -
own packages left out (decision 354a): an absolute import into the importer's package | pkg/sub/mod.py | import pkg.sub.helper | pkg/__init__.py: pkg/sub/__init__.py: pkg/sub/helper.py: pkg/sub/mod.py: | | | | pkg/sub/helper.py
boundary: a sibling package of the importer's is loaded | pkg/sub/mod.py | import pkg.sib.helper | pkg/__init__.py: pkg/sub/__init__.py: pkg/sib/__init__.py: pkg/sib/helper.py: pkg/sub/mod.py: | | | | pkg/sib/__init__.py pkg/sib/helper.py
boundary, relative: a sibling package on the dotted path is loaded | pkg/sub/mod.py | from ..sib.x import g | pkg/__init__.py: pkg/sub/__init__.py: pkg/sib/__init__.py: pkg/sib/x.py:g pkg/sub/mod.py: | | | | pkg/sib/__init__.py pkg/sib/x.py
own packages left out, relative: the base package contains the importer | pkg/sub/mod.py | from . import helper | pkg/__init__.py: pkg/sub/__init__.py: pkg/sub/helper.py: pkg/sub/mod.py: | | | | pkg/sub/helper.py
own packages left out: a name the importer's own package binds loads nothing more | pkg/sub/mod.py | from . import g | pkg/__init__.py: pkg/sub/__init__.py:g pkg/sub/mod.py: | | | | -
the importing file itself is left out: a package __init__'s relative import of its submodule | pkg/__init__.py | from .impl import f | pkg/__init__.py: pkg/impl.py:f | | | | pkg/impl.py
the importing file itself is left out: from . import in a package __init__ | pkg/__init__.py | from . import impl | pkg/__init__.py: pkg/impl.py: | pkg/__init__.py: from . import impl | | | pkg/impl.py
PEP 420 (decision 163b): from . import N with no __init__ is the sibling module | ns/mod.py | from . import other | ns/mod.py: ns/other.py: | | | | ns/other.py
a top-level importer's sibling package is loaded whole | tools/run.py | import pkg.m | pkg/__init__.py: pkg/m.py: tools/run.py: | | | | pkg/__init__.py pkg/m.py
the importing file itself is left out: a plain module importing itself | mod.py | import mod | mod.py: | | | | -
the importing file itself is left out: PEP 420's sibling is the importer | ns/mod.py | from . import mod | ns/mod.py: | | | | -
a wildcard whose __all__ is no literal list loads the package alone (exactDunderAll) | app.py | from pkg import * | pkg/__init__.py: pkg/impl.py: app.py: | | pkg/__init__.py~: impl | | pkg/__init__.py
a wildcard binding whose module's __all__ hides the name binds nothing: the submodule | app.py | from pkg import impl | pkg/__init__.py: pkg/base.py:impl,other pkg/impl.py: app.py: | pkg/__init__.py: from .base import * | pkg/base.py: other | | pkg/__init__.py pkg/impl.py
a wildcard binding never binds an underscore name with no __all__: the submodule | app.py | from pkg import _impl | pkg/__init__.py: pkg/base.py:_impl pkg/_impl.py: app.py: | pkg/__init__.py: from .base import * | | | pkg/__init__.py pkg/_impl.py
boundary: a sibling package whose name the importer's package's extends is loaded | pkg/sub2/mod.py | import pkg.sub.x | pkg/__init__.py: pkg/sub/__init__.py: pkg/sub/x.py: pkg/sub2/__init__.py: pkg/sub2/mod.py: | | | | pkg/sub/__init__.py pkg/sub/x.py
prefixes under the root M was found from, not a shadowing root-level package (python-path's search; CPython refuses this layout) | main.py | import app.x | app/__init__.py: src/app/__init__.py: src/app/x.py: main.py: | | | | src/app/__init__.py src/app/x.py
a namespace prefix names nothing, even beside a plain module of its name (python-path's search; CPython refuses this layout) | main.py | import a.b | a.py: a/b.py: main.py: | | | | a/b.py
a plain module's from-name it does not bind is still no submodule (step 3: M must be a package) | app.py | from util import helper | util.py: helper.py: app.py: | | | | util.py
a package's import binding of another name does not bind N: the submodule | app.py | from pkg import impl | pkg/__init__.py: pkg/impl.py: pkg/other.py:x app.py: | pkg/__init__.py: from .other import x | | | pkg/__init__.py pkg/impl.py
a visible wildcard binding binds N only when its module binds N (decision 136): the submodule | app.py | from pkg import impl | pkg/__init__.py: pkg/base.py:other pkg/impl.py: app.py: | pkg/__init__.py: from .base import * | | | pkg/__init__.py pkg/impl.py
an __all__ naming a submodule twice loads it once (no repeats) | app.py | from pkg import * | pkg/__init__.py: pkg/impl.py: app.py: | | pkg/__init__.py: impl,impl | | pkg/__init__.py pkg/impl.py
a root __init__.py's directory contains every file: left out | pkg/mod.py | from .. import x | __init__.py: pkg/__init__.py: pkg/mod.py: x.py: | | | | x.py
the own package under no root: the packages below its top (decision 482) | libs/pkg/main.py | import pkg.sub.mod | libs/pkg/__init__.py: libs/pkg/sub/__init__.py: libs/pkg/sub/mod.py: libs/pkg/main.py: | | | | libs/pkg/sub/__init__.py libs/pkg/sub/mod.py
the own package is the root: the packages below the root (decision 482) | main.py | import ws.sub.mod | __init__.py: sub/__init__.py: sub/mod.py: main.py: | | | | sub/__init__.py sub/mod.py
the root package holds a package of its name (decision 482) | main.py | import ws.ws.mod | __init__.py: ws/__init__.py: ws/mod.py: main.py: | | | | ws/__init__.py ws/mod.py
a submodule of the own package (decision 482) | libs/pkg/main.py | from pkg import util | libs/pkg/__init__.py: libs/pkg/util.py:f libs/pkg/main.py: | | | | libs/pkg/util.py
the own package lacks the module: the search root's packages (decision 482) | libs/pkg/main.py | import pkg.more.mod | libs/pkg/__init__.py: src/pkg/__init__.py: src/pkg/more/__init__.py: src/pkg/more/mod.py: libs/pkg/main.py: | | | | src/pkg/__init__.py src/pkg/more/__init__.py src/pkg/more/mod.py
`);

describe('loads: every module whose code the statement needs to have run (decision 354a)', () => {
  it.each(ROWS)('%s', async (_what, file, spec, index, bindings, alls, roots, want) => {
    expect(await loadsOf(file, spec, index, bindings, alls, roots)).toBe(want);
  });
});

// BMO-258 (controller decision 488): a module found IN THE PROJECTS loads as one found under a root does.
describe('loads: a module another project of the workspace ships (decision 488)', () => {
  const ACME =
    'libs/core/acme/__init__.py: libs/core/acme/sub/__init__.py: libs/core/acme/sub/m.py:f';
  const NS =
    'a/ns/one/__init__.py: a/ns/one/m.py: a/ns/one/one.py: b/ns/two.py: libs/core/acme/data/m.py:';
  it.each([
    [
      'import acme.sub.m',
      'libs/core/acme/__init__.py libs/core/acme/sub/__init__.py libs/core/acme/sub/m.py',
    ],
    [
      'from acme.sub import m',
      'libs/core/acme/__init__.py libs/core/acme/sub/__init__.py libs/core/acme/sub/m.py',
    ],
    ['from acme.data import m', 'libs/core/acme/__init__.py libs/core/acme/data/m.py'],
    ['import ns.one.m', 'a/ns/one/__init__.py a/ns/one/m.py'],
    ['from ns import two', 'b/ns/two.py'],
    ['from ns import one', 'a/ns/one/__init__.py'],
    ['from .ns import two', '-'],
    ['from ns import *', '-'],
    ['from ns import three', '-'],
    ['import zeta', '-'],
  ])('%s: %s', async (spec, want) => {
    const projects = { acme: ['libs/core'], ns: ['a', 'b'] };
    const index = `apps/web/main.py: zeta/zeta/__init__.py: ${ACME} ${NS}`;
    expect(await loadsOf('apps/web/main.py', spec, index, '', '', [], projects)).toBe(want);
  });
});

const q = (id: string, spec: string): ModuleQuestion => ({ id, nodeId: 'n', ...parse(spec) });

describe('loads: questions, files and lifecycle', () => {
  const INDEX = 'pkg/__init__.py: pkg/impl.py: util.py:helper main.py:';
  const definitions = lookup(INDEX, '', '');

  it('answers each question by its id, in one call', async () => {
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath: '/ws', definitions });
    const answer = await resolver.loads(wsPath('main.py'), [
      q('n#0', 'from pkg import impl'),
      q('n#1', 'from util import helper'),
    ]);
    expect([answer.get('n#0'), answer.get('n#1')]).toEqual([
      ['pkg/__init__.py', 'pkg/impl.py'],
      ['util.py'],
    ]);
  });

  it('answers nothing for a file that is not .py (INV-14: it never looked)', async () => {
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath: '/ws', definitions });
    const answer = await resolver.loads(wsPath('main.ts'), [q('n#0', 'import pkg')]);
    expect(answer.get('n#0') ?? []).toEqual([]);
  });

  it('rejects workspace-not-open before open and after close', async () => {
    const resolver = new PythonPathResolver();
    await expect(resolver.loads(wsPath('main.py'), [q('n#0', 'import pkg')])).rejects.toThrow(
      'workspace-not-open',
    );
    await resolver.open({ rootPath: '/ws', definitions });
    await resolver.close();
    await expect(resolver.loads(wsPath('main.py'), [q('n#0', 'import pkg')])).rejects.toThrow(
      'workspace-not-open',
    );
  });
});
