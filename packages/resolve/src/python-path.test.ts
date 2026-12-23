// PythonPathResolver (U6c.1b, U6c.1c). Expected values are written from python-path.ts's doc (the
// module search, the import, call and receiver rules), Python's import system (a package's __init__
// beats a module file; a relative import counts from the importing file's package; a function's own
// import is local to it) and C-RESOLVE (INV-1, 6, 20; the reason vocabulary), plus controller
// decisions 126 (a base is answered as a bare call at $root), 129 (imports bind per scope), 130
// (re-exports are followed up to 5 hops), 132 (a base naming a builtin type answers external with
// the type SYMBOL `site:python-stdlib`<name>#`), 133 (a class-level import binds its class body
// alone, never its METHODs) and 134 (a wildcard re-export is followed when its module defines the
// name and, with a literal `__all__`, lists it) and 147 (an attribute of an expression is never a
// bare name; a name bound in an enclosing function scope is never an outer definition), and
// U6c.2d's 163a (an absolute import never searches a package's own directory, and a plain
// directory last), 163b (PEP 420: `from . import N` with no __init__ is the sibling module), 135 (a
// package's own `from . import N` answers an earlier binding of N) and 136 (a wildcard exports the
// names its module binds by import), checked
// against CPython 3.12 (design notes), never from running the code. The lookup is a table of files, the module-level names each declares, the
// module-level imports each holds and each one's `__all__`, so every answer shows which entry it
// came from.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ImportBindingRef, RefSite, Resolution } from './contract';
import { PythonPathResolver, type PythonPathOptions } from './python-path';

const fqn = (file: string, name: string) => `\`${file}\`/${name}().`;
/** A module's own SYMBOL, the MODULE's DEFINES target (C-EXTRACT; decision 303). */
const moduleFqn = (file: string) => `\`${file}\`/`;
const builtinFqn = (name: string) => `site:python-stdlib\`${name}().`;
const typeFqn = (name: string) => `site:python-stdlib\`${name}#`;

const FROM = /^from (\.*)(\S*) import (\S+)(?: as (\S+))?$/;
const IMPORT = /^import (\S+)(?: as (\S+))?$/;
const OTHER = /^(call|receiver|receiver-type|base) ?(\S*)$/;
/**
 * `in f: <spec>` puts a site in METHOD f's body (decision 129), `in class K: <spec>` in class K's
 * body (decision 133); otherwise it is at `$root`.
 */
const IN = /^in (class )?([\w.]+): (.*)$/;
/**
 * A call spec ending ` !computed` or ` !local` carries the extractor's decision 147 mark; a base
 * spec ending ` !local` carries decision 278's dotted-site mark. A call or base spec ending
 * ` !certain` or ` !wildcard` carries RefSite.builtin (decisions 347e, 347f): the extractor's word
 * that CPython reaches the builtins there, or that only a module-level wildcard import may bind it.
 * A spec may end in several marks (` !computed !certain`): the site carries each.
 */
const MARK = /^(.*) !(computed|local|certain|wildcard)$/;
/** A spec's trailing ` !mark`s (one or more, in any order), and the spec without them. */
function marksOf(spec: string): { readonly rest: string; readonly marks: ReadonlySet<string> } {
  const marks = new Set<string>();
  let rest = spec;
  for (let m = MARK.exec(rest); m !== null; m = MARK.exec(rest)) {
    rest = m[1] ?? '';
    marks.add(m[2] ?? '');
  }
  return { rest, marks };
}
const carrier = (marks: ReadonlySet<string>): Pick<RefSite, 'builtin'> =>
  marks.has('certain')
    ? { builtin: 'certain' }
    : marks.has('wildcard')
      ? { builtin: 'wildcard' }
      : {};
/** An import spec ending ` !fallback` carries decision 166's importFallback. */
const FALLBACK = / !fallback$/;

/** The binding a `from ..a.b import c as d` or `import a.b as c` spec writes; else undefined. */
function bindingOf(spec: string): ImportBindingRef | undefined {
  const from = FROM.exec(spec);
  if (from !== null) {
    const [, dots = '', module = '', imported = '', local] = from;
    return { module, relativeDepth: dots.length, imported, local: local ?? imported };
  }
  const whole = IMPORT.exec(spec);
  if (whole === null) return undefined;
  const [, module = '', local] = whole;
  return { module, relativeDepth: 0, local: local ?? module.split('.')[0] ?? '' };
}

/**
 * `app/core.py: a,b` (a literal `__all__`), `app/core.py: []` (an empty one), `app/core.py: dynamic`;
 * a literal one may end ` exact` (`app/core.py: a,b exact`: its MEMBER carries all_exact, decision
 * 347f Q3 B), which `exactDunderAll` answers.
 */
function dunderAlls(alls: string): {
  readonly all: Map<string, readonly string[] | null>;
  readonly exact: Map<string, readonly string[]>;
} {
  const all = new Map<string, readonly string[] | null>();
  const exact = new Map<string, readonly string[]>();
  for (const entry of alls
    .split(';')
    .map((e) => e.trim())
    .filter(Boolean)) {
    const [file = '', written = ''] = entry.split(': ');
    const isExact = written.endsWith(' exact');
    const names = isExact ? written.slice(0, -' exact'.length) : written;
    const value = names === 'dynamic' ? null : names === '[]' ? [] : names.split(',');
    all.set(file, value);
    if (isExact && value !== null) exact.set(file, value);
  }
  return { all, exact };
}

/**
 * `app/util.py:helper,run app/__init__.py:` = two files, util declaring helper and run.
 * `builtins`: `print` is the call form `print().`, `Exception#` the type form (decision 132).
 * `bindings` = `;`-separated `<file>: <import spec>`, that file's module-level imports in order.
 * `alls` = `;`-separated `<file>: <names>`, that file's module-level `__all__` (dunderAlls).
 */
function lookup(
  index: string,
  builtins: readonly string[] = [],
  bindings = '',
  alls = '',
): DefinitionLookup {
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
    const binding = bindingOf(spec);
    if (binding === undefined) throw new Error(`not an import spec: ${entry}`);
    // As the real lookup: a whole-module `import a.b as c` binding carries aliased (decision 305 B).
    const aliased =
      IMPORT.exec(spec)?.[2] !== undefined ? { ...binding, aliased: true as const } : binding;
    imports.set(file, [...(imports.get(file) ?? []), aliased]);
  }
  const symbols = new Set(
    builtins.map((b) => (b.endsWith('#') ? typeFqn(b.slice(0, -1)) : builtinFqn(b))),
  );
  for (const [file, names] of files) for (const n of names) symbols.add(fqn(file, n));
  // Round two (reviews A6, B4): as the real lookup, every indexed file's MODULE DEFINES its own
  // SYMBOL (C-EXTRACT), so a module answer's target satisfies INV-13.
  for (const file of files.keys()) symbols.add(moduleFqn(file));
  const { all, exact } = dunderAlls(alls);
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => (files.get(file)?.includes(name) ? fqn(file, name) : undefined),
    hasSymbol: (f) => symbols.has(f),
    isIndexed: (file) => files.has(file),
    importBindings: (file) => imports.get(file) ?? [],
    dunderAll: (file) => all.get(file),
    exactDunderAll: (file) => exact.get(file),
  };
}

/**
 * One site per spec, row n of `file`: `from ..a.b import c as d`, `import a.b as c`, `no binding`
 * (an import site without importBinding), `call a.b` (nameParts a, b), `call` (none), `receiver g`,
 * `base a.b` (a class K<n>'s base); any of them prefixed `in f: ` sits in METHOD f's body, `in class
 * K: ` in class K's body. A call spec may end ` !computed` (computedReceiver) or ` !local`
 * (boundLocally), an import spec ` !fallback` (importFallback, decision 166).
 */
function sites(file: string, specs: readonly string[]): RefSite[] {
  return specs.map((written, n) => {
    const within = IN.exec(written);
    const marked166 = within?.[3] ?? written;
    const spec = marked166.replace(FALLBACK, '');
    const label = within?.[1] === undefined ? 'METHOD' : 'TYPE_DECL';
    const scope = within === null ? '$root' : `file:${file}:${label}:${within[2] ?? ''}`;
    const common = { filePath: wsPath(file), scope, position: { row: n, column: 4 } };
    const node = (kind: string) => `file:${file}:${kind}:$root:${String(n)}`;
    const binding = bindingOf(spec);
    if (binding !== undefined || spec === 'no binding') {
      return {
        ...common,
        id: `i${String(n)}`,
        nodeId: node('IMPORT'),
        kind: 'import',
        nameParts: binding?.imported ? [binding.imported] : (binding?.module.split('.') ?? []),
        ...(binding === undefined ? {} : { importBinding: binding }),
        ...(FALLBACK.test(marked166) ? { importFallback: true } : {}),
        // Decision 278: a whole-module import written with `as` carries `aliased`.
        ...(IMPORT.exec(spec)?.[2] !== undefined ? { aliased: true } : {}),
      };
    }
    const { rest, marks } = marksOf(spec);
    const [, kind = 'call', parts = ''] = OTHER.exec(rest) ?? [];
    const nameParts = parts.split('.').filter(Boolean);
    if (kind === 'base') {
      const typeDecl = `file:${file}:TYPE_DECL:K${String(n)}`;
      return {
        ...common,
        id: `${typeDecl}#base0`,
        nodeId: typeDecl,
        kind: 'base',
        nameParts,
        ...(marks.has('local') ? { boundLocally: true } : {}),
        ...carrier(marks),
      };
    }
    return {
      ...common,
      id: `${kind}${String(n)}`,
      nodeId: node('CALL'),
      kind: kind === 'receiver' || kind === 'receiver-type' ? kind : 'call',
      nameParts,
      ...(marks.has('computed') ? { computedReceiver: true } : {}),
      ...(marks.has('local') ? { boundLocally: true } : {}),
      ...carrier(marks),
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

/**
 * `app/util.py helper 0.6` = resolved to that file's helper; `builtin print` (the call form),
 * `builtin-type Exception` (the type form, decision 132); else a reason.
 */
function expected(text: string): string {
  const [a = '', b = '', c] = text.split(' ');
  // `module app/util.py`: resolved to that module's own SYMBOL, confidence 0.6 (decision 303).
  if (a === 'module') return `resolved - ${moduleFqn(b)} ${b} 0.6`;
  if (c !== undefined) return `resolved - ${fqn(a, b)} ${a} ${c}`;
  if (a === 'builtin') return `external builtin ${builtinFqn(b)} - 1`;
  if (a === 'builtin-type') return `external builtin ${typeFqn(b)} - 1`;
  return `unresolved ${a} - - 0`;
}

async function answers(
  file: string,
  specs: readonly string[],
  index: string,
  options: PythonPathOptions = {},
  builtins: readonly string[] = [],
  bindings = '',
  alls = '',
): Promise<string[]> {
  const resolver = new PythonPathResolver(options);
  await resolver.open({ rootPath: '/ws', definitions: lookup(index, builtins, bindings, alls) });
  const { resolutions } = await resolver.resolve(wsPath(file), sites(file, specs));
  return resolutions.map(summary);
}

/**
 * `what | file | sites ; separated (the LAST is checked) | index | builtins | sourceRoots | answer
 * | bindings | alls` (the last two optional: lookup()'s module-level imports and `__all__`s).
 */
function table(text: string) {
  return text
    .trim()
    .split('\n')
    .map((line) => {
      const cells = line.split('|').map((cell) => cell.trim());
      const [what = '', file = '', specs = '', index = '', builtins = '', roots = '', answer = ''] =
        cells;
      const sourceRoots = roots.split(' ').filter(Boolean).map(wsPath);
      return [
        what,
        file,
        specs.split(';').map((s) => s.trim()),
        index,
        builtins.split(' ').filter(Boolean),
        sourceRoots,
        answer,
        cells[7] ?? '',
        cells[8] ?? '',
      ] as const;
    });
}

const IMPORT_ROWS = table(`
the importing directory                    | app/main.py     | from util import helper          | app/util.py:helper                                       |  |            | app/util.py helper 0.6
the root beats a non-package directory (163a) | app/main.py     | from util import helper          | app/util.py:helper util.py:helper                        |  |            | util.py helper 0.6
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
each root is searched whole before the next | app/main.py    | from util import helper          | util.pyi:helper src/util.py:helper                       |  |            | util.pyi helper 0.6
a dotted module                            | app/main.py     | from shapes.square import area   | app/shapes/square.py:area                                |  |            | app/shapes/square.py area 0.6
a dotted package                           | app/main.py     | from shapes.square import area   | app/shapes/square/__init__.py:area                       |  |            | app/shapes/square/__init__.py area 0.6
the name is not in the module              | app/main.py     | from util import helper          | app/util.py:other                                        |  |            | name-not-exported
the first root found decides               | app/main.py     | from util import helper          | util.py:other src/util.py:helper                         |  |            | name-not-exported
the first candidate found decides          | app/main.py     | from util import helper          | app/util.py:other app/util.pyi:helper                    |  |            | name-not-exported
no module                                  | app/main.py     | from util import helper          | app/main.py:helper                                       |  |            | module-not-found
a submodule                                | app/main.py     | from shapes import square        | app/shapes/__init__.py: app/shapes/square.py:area        |  |            | module app/shapes/square.py
a subpackage                               | app/main.py     | from shapes import square        | app/shapes/__init__.py: app/shapes/square/__init__.py:   |  |            | module app/shapes/square/__init__.py
the package's own name beats its submodule | app/main.py     | from shapes import square        | app/shapes/__init__.py:square app/shapes/square.py:      |  |            | app/shapes/__init__.py square 0.6
a .pyi package has submodules too          | app/main.py     | from shapes import square        | app/shapes/__init__.pyi: app/shapes/square.py:           |  |            | module app/shapes/square.py
a plain module has no submodules           | app/main.py     | from shapes import square        | app/shapes.py: app/shapes/square.py: app/square.py:      |  |            | name-not-exported
import util: found                         | app/main.py     | import util                      | app/util.py:helper                                       |  |            | module app/util.py
import util: not found                     | app/main.py     | import util                      | app/main.py:                                             |  |            | module-not-found
import a dotted module: found under src    | app/main.py     | import shapes.square             | src/shapes/square.py:                                    |  |            | module src/shapes/square.py
import a dotted module: only the package   | app/main.py     | import shapes.square as sq       | app/shapes/__init__.py:square                            |  |            | module-not-found
a wildcard, module found                   | app/main.py     | from util import *               | app/util.py:helper                                       |  |            | wildcard
a wildcard, module missing                 | app/main.py     | from util import *               |                                                          |  |            | wildcard
no importBinding                           | app/main.py     | no binding                       | app/util.py:helper                                       |  |            | no-definition
from . import a name                       | app/main.py     | from . import helper             | app/__init__.py:helper                                   |  |            | app/__init__.py helper 0.6
from . import a submodule                  | app/main.py     | from . import util               | app/__init__.py: app/util.py:helper                      |  |            | module app/util.py
from . import with no __init__: the sibling (163b) | app/main.py | from . import util               | app/util.py:helper                                       |  |            | module app/util.py
from . import a submodule of the root      | main.py         | from . import util               | __init__.py: util.py:                                    |  |            | module util.py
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
a builtin                                 | app/main.py | call print !certain                                            |                                  | print |  | builtin print
a builtin name with no builtin SYMBOL     | app/main.py | call print !certain                                            |                                  |       |  | no-definition
another builtin's SYMBOL does not answer  | app/main.py | call len !certain                                              |                                  | print |  | no-definition
an import-bound builtin name, unresolved  | app/main.py | from os import open; call open                                 |                                  | open  |  | no-definition
an import-bound builtin name, resolved    | app/main.py | from io import open; call open                                 | app/io.py:open                   | open  |  | app/io.py open 0.8
a whole-module import binds its name      | app/main.py | import print; call print                                       | app/print.py:                    | print |  | no-definition
same-file beats a builtin                 | app/main.py | call print                                                     | app/main.py:print                | print |  | app/main.py print 0.9
a wildcard binds nothing                  | app/main.py | from util import *; call helper                                | app/util.py:helper               |       |  | no-definition
a wildcard: no exact __all__, no builtin (347f) | app/main.py | from util import *; call print !wildcard                      | app/util.py:helper               | print |  | wildcard
a dotted call                             | app/main.py | from util import helper; call helper.run                       | app/util.py:helper               |       |  | receiver-unknown
no name parts                             | app/main.py | call                                                           | app/main.py:run                  |       |  | no-definition
a receiver site, even for a known name    | app/main.py | receiver run                                                   | app/main.py:run                  |       |  | receiver-unknown
a receiver-type site                      | app/main.py | receiver-type run                                              | app/main.py:run                  |       |  | receiver-unknown
`);

// Decision 126: a base is answered exactly as a bare call at $root.
const BASE_ROWS = table(`
a same-file base                              | app/main.py | base Shape                                   | app/main.py:Shape                     |        |  | app/main.py Shape 0.9
a base through an import                      | app/main.py | from shapes import Shape; base Shape          | app/shapes.py:Shape                   |        |  | app/shapes.py Shape 0.8
same-file beats an import                     | app/main.py | from shapes import Shape; base Shape          | app/shapes.py:Shape app/main.py:Shape |        |  | app/main.py Shape 0.9
the last $root binding decides                | app/main.py | from a import B; from b import B; base B      | app/a.py:B app/b.py:B                 |        |  | app/b.py B 0.8
an unresolved import unbinds the name         | app/main.py | from a import B; from gone import B; base B   | app/a.py:B                            |        |  | no-definition
a builtin base: the type SYMBOL (decision 132) | app/main.py | base object !certain                         |                                       | object# |  | builtin-type object
an import-bound builtin name is no builtin    | app/main.py | from gone import object; base object          |                                       | object# |  | no-definition
a builtin name with no builtin SYMBOL         | app/main.py | base object !certain                         |                                       |        |  | no-definition
a dotted base through its import (278)        | app/main.py | import abc; base abc.ABC                      | app/abc.py:ABC                        |        |  | app/abc.py ABC 0.8
no name parts                                 | app/main.py | base                                         | app/main.py:Shape                     |        |  | no-definition
a name nothing binds                          | app/main.py | base Missing                                 | app/main.py:Shape                     |        |  | no-definition
a METHOD's import does not bind a base        | app/main.py | in f: from shapes import Shape; base Shape    | app/shapes.py:Shape                   |        |  | no-definition
a base through a re-export                    | app/main.py | from shapes import Shape; base Shape          | app/shapes/__init__.py: app/shapes/impl.py:Shape | |  | app/shapes/impl.py Shape 0.8 | app/shapes/__init__.py: from .impl import Shape
`);

// Decision 132: a base naming a builtin type answers external/builtin with its type SYMBOL, read
// only through hasSymbol (Pass B mints it for the base site); never the call form, and never for a
// call. The rule's order (scope, same file, $root import, builtin) is decision 126's.
const BUILTIN_TYPE_ROWS = table(`
a builtin exception base                         | app/main.py | base Exception !certain                                         |                                       | Exception#        |  | builtin-type Exception
the call-form SYMBOL does not answer a base      | app/main.py | base object                                                     |                                       | object            |  | no-definition
the type SYMBOL beside the call form             | app/main.py | base object !certain                                            |                                       | object object#    |  | builtin-type object
the type SYMBOL does not answer a call           | app/main.py | call Exception                                                  |                                       | Exception#        |  | no-definition
a call keeps the call form beside a type SYMBOL  | app/main.py | call object !certain                                            |                                       | object# object    |  | builtin object
another type's SYMBOL does not answer            | app/main.py | base ValueError                                                 |                                       | Exception#        |  | no-definition
same-file beats a builtin type                   | app/main.py | base Exception                                                  | app/main.py:Exception                 | Exception#        |  | app/main.py Exception 0.9
a $root import beats a builtin type              | app/main.py | from errors import Exception; base Exception                    | app/errors.py:Exception               | Exception#        |  | app/errors.py Exception 0.8
an unresolved $root import hides a builtin type  | app/main.py | from gone import Exception; base Exception                      |                                       | Exception#        |  | no-definition
a dotted builtin type base                       | app/main.py | base builtins.Exception                                         |                                       | Exception#        |  | receiver-unknown
a builtin type base in a class body              | app/main.py | in class K: base Exception !certain                             |                                       | Exception#        |  | builtin-type Exception
a class-level import beats a builtin type        | app/main.py | in class K: from errors import Exception; in class K: base Exception | app/errors.py:Exception          | Exception#        |  | app/errors.py Exception 0.8
`);

// Decision 129: an import binds in its own scope; a METHOD's binding shadows module level, the
// module's definitions included (Python's local scope), and binds nowhere else.
const SCOPE_ROWS = table(`
a METHOD's import binds in its METHOD               | app/main.py | in m: from util import helper; in m: call helper           | app/util.py:helper                    |       |  | app/util.py helper 0.8
a METHOD's import does not bind at $root            | app/main.py | in m: from util import helper; call helper                 | app/util.py:helper                    |       |  | no-definition
nor in another METHOD                               | app/main.py | in m: from util import helper; in g: call helper           | app/util.py:helper                    |       |  | no-definition
a $root import binds in every METHOD                | app/main.py | from util import helper; in g: call helper                 | app/util.py:helper                    |       |  | app/util.py helper 0.8
a METHOD's import shadows a $root import            | app/main.py | from a import f; in m: from b import f; in m: call f       | app/a.py:f app/b.py:f                 |       |  | app/b.py f 0.8
the $root import still binds at $root               | app/main.py | from a import f; in m: from b import f; call f             | app/a.py:f app/b.py:f                 |       |  | app/a.py f 0.8
and in another METHOD                               | app/main.py | from a import f; in m: from b import f; in g: call f       | app/a.py:f app/b.py:f                 |       |  | app/a.py f 0.8
a METHOD's import shadows a same-file def           | app/main.py | in m: from util import helper; in m: call helper           | app/util.py:helper app/main.py:helper |       |  | app/util.py helper 0.8
a same-file def beats a $root import in a METHOD    | app/main.py | from util import helper; in m: call helper                 | app/util.py:helper app/main.py:helper |       |  | app/main.py helper 0.9
a METHOD's unresolved import unbinds its name       | app/main.py | from a import f; in m: from gone import f; in m: call f    | app/a.py:f                            |       |  | no-definition
a METHOD's unresolved import hides a builtin        | app/main.py | in m: from gone import print; in m: call print             |                                       | print |  | no-definition
the builtin answers in another METHOD               | app/main.py | in m: from gone import print; in g: call print !certain    |                                       | print |  | builtin print
the last binding in the METHOD decides              | app/main.py | in m: from a import f; in m: from b import f; in m: call f | app/a.py:f app/b.py:f                 |       |  | app/b.py f 0.8
a later $root binding does not beat the METHOD's    | app/main.py | in m: from a import f; from b import f; in m: call f       | app/a.py:f app/b.py:f                 |       |  | app/a.py f 0.8
a METHOD's wildcard binds nothing                   | app/main.py | from a import f; in m: from b import *; in m: call f       | app/a.py:f app/b.py:f                 |       |  | app/a.py f 0.8
a METHOD's whole-module import binds its name       | app/main.py | in m: import f; in m: call f                               | app/f.py: app/main.py:f               |       |  | no-definition
a METHOD's import answers as at $root               | app/main.py | in m: from util import helper                              | app/util.py:helper                    |       |  | app/util.py helper 0.6
`);

// Decision 133: a class-level import's scope is its TYPE_DECL id; it binds that class body alone,
// shadowing module level there, and never its METHODs (Python's class scope).
const CLASS_SCOPE_ROWS = table(`
a class-level import binds in its class body             | app/main.py | in class K: from util import helper; in class K: call helper   | app/util.py:helper                    |       |  | app/util.py helper 0.8
a class-level import does not bind at $root              | app/main.py | in class K: from util import helper; call helper               | app/util.py:helper                    |       |  | no-definition
nor in its class's METHOD                                | app/main.py | in class K: from util import helper; in K.m: call helper       | app/util.py:helper                    |       |  | no-definition
nor in another class body                                | app/main.py | in class K: from util import helper; in class J: call helper   | app/util.py:helper                    |       |  | no-definition
nor in a nested class's body                             | app/main.py | in class K: from util import helper; in class K.J: call helper | app/util.py:helper                    |       |  | no-definition
a $root import binds in a class body                     | app/main.py | from util import helper; in class K: call helper               | app/util.py:helper                    |       |  | app/util.py helper 0.8
a class-level import shadows a $root import in its body  | app/main.py | from a import f; in class K: from b import f; in class K: call f | app/a.py:f app/b.py:f               |       |  | app/b.py f 0.8
the $root import still binds in the class's METHOD       | app/main.py | from a import f; in class K: from b import f; in K.m: call f   | app/a.py:f app/b.py:f                 |       |  | app/a.py f 0.8
a class-level import shadows a same-file def in its body | app/main.py | in class K: from util import helper; in class K: call helper   | app/util.py:helper app/main.py:helper |       |  | app/util.py helper 0.8
a class-level unresolved import unbinds its name there   | app/main.py | from a import f; in class K: from gone import f; in class K: call f | app/a.py:f                       |       |  | no-definition
a class-level unresolved import hides a builtin there    | app/main.py | in class K: from gone import print; in class K: call print     |                                       | print |  | no-definition
the builtin still answers in the class's METHOD          | app/main.py | in class K: from gone import print; in K.m: call print !certain |                                       | print |  | builtin print
a class-level import answers as at $root                 | app/main.py | in class K: from util import helper                            | app/util.py:helper                    |       |  | app/util.py helper 0.6
`);

// Decision 130: a name a module binds by importing it is followed to its definition, from that
// module's own place (its directory, its package), at most 5 hops; a 6th, or a cycle, is
// reexport-depth. As in Python, a package's own binding of a name comes before its submodule of
// that name, except a package __init__'s unaliased `from . import N`, which is how it imports
// submodule N (r2, review 7: an aliased one is followed like any other).
const A6 =
  'a1.py: from a2 import X; a2.py: from a3 import X; a3.py: from a4 import X; a4.py: from a5 import X; a5.py: from a6 import X';
const REEXPORT_ROWS = table(`
one hop                                         | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine          |  |     | app/core.py Engine 0.6     | app/__init__.py: from .core import Engine
an absolute re-export                           | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine          |  |     | app/core.py Engine 0.6     | app/__init__.py: from app.core import Engine
an aliased re-export, by the alias              | main.py | from app import Motor               | app/__init__.py: app/core.py:Engine          |  |     | app/core.py Engine 0.6     | app/__init__.py: from .core import Engine as Motor
an aliased re-export, not by its imported name  | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine          |  |     | name-not-exported          | app/__init__.py: from .core import Engine as Motor
through a plain module                          | main.py | from util import helper             | util.py: lib.py:helper                        |  |     | lib.py helper 0.6          | util.py: from lib import helper
a package's directory is no root for its absolute re-export (163a) | main.py | from pkg import X | pkg/__init__.py: pkg/helpers.py:X helpers.py:X |  |    | helpers.py X 0.6           | pkg/__init__.py: from helpers import X
sourceRoots serve the next hop too              | main.py | from pkg import X                   | pkg/__init__.py: lib/deep.py:X                |  | lib | lib/deep.py X 0.6          | pkg/__init__.py: from deep import X
a relative re-export counts from its own file   | main.py | from app.sub import X               | app/sub/__init__.py: app/x.py:X               |  |     | app/x.py X 0.6             | app/sub/__init__.py: from ..x import X
five hops                                       | main.py | from a1 import X                    | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py:X     |  |     | a6.py X 0.6                | ${A6}
six hops: reexport-depth                        | main.py | from a1 import X                    | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X |  |  | reexport-depth             | ${A6}; a6.py: from a7 import X
a cycle: reexport-depth                         | main.py | from a import X                     | a.py: b.py:                                   |  |     | reexport-depth             | a.py: from b import X; b.py: from a import X
a module importing its own name                 | main.py | from a import X                     | a.py:                                         |  |     | reexport-depth             | a.py: from a import X
the next module is not found                    | main.py | from app import Engine              | app/__init__.py:                              |  |     | module-not-found           | app/__init__.py: from .gone import Engine
the next module lacks the name                  | main.py | from app import Engine              | app/__init__.py: app/core.py:Other            |  |     | name-not-exported          | app/__init__.py: from .core import Engine
a whole-module re-export, found                 | main.py | from app import util                | app/__init__.py: util.py:helper               |  |     | module util.py             | app/__init__.py: import util
a whole-module re-export, not found             | main.py | from app import os                  | app/__init__.py:                              |  |     | module-not-found           | app/__init__.py: import os
a wildcard re-export is followed (decision 134) | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine           |  |     | app/core.py Engine 0.6     | app/__init__.py: from .core import *
the module's own definition beats its import    | main.py | from app import Engine              | app/__init__.py:Engine app/core.py:Engine     |  |     | app/__init__.py Engine 0.6 | app/__init__.py: from .core import Engine
a package's own from-dot import is its submodule | main.py | from app import core                | app/__init__.py: app/core.py:Engine           |  |     | module app/core.py             | app/__init__.py: from . import core
a package's own from-dot import of no submodule | main.py | from app import core                | app/__init__.py:                              |  |     | name-not-exported          | app/__init__.py: from . import core
a re-export beats a submodule of its name      | main.py | from app import core                | app/__init__.py: app/core.py:core             |  |     | app/core.py core 0.6       | app/__init__.py: from .core import core
a sibling's re-export beats the submodule      | main.py | from app import core                | app/__init__.py: app/other.py:core app/core.py: |  |   | app/other.py core 0.6      | app/__init__.py: from .other import core
a plain module's from-dot import follows       | main.py | from app.m import X                 | app/m.py: app/__init__.py:X                   |  |     | app/__init__.py X 0.6      | app/m.py: from . import X
the last binding of the name decides            | main.py | from app import X                   | app/__init__.py: app/a.py:X app/b.py:X        |  |     | app/b.py X 0.6             | app/__init__.py: from .a import X; app/__init__.py: from .b import X
the last binding decides even when it fails     | main.py | from app import X                   | app/__init__.py: app/a.py:X                   |  |     | module-not-found           | app/__init__.py: from .a import X; app/__init__.py: from .gone import X
another name's binding is not followed          | main.py | from app import X                   | app/__init__.py: app/a.py:X                   |  |     | name-not-exported          | app/__init__.py: from .a import Y
a call through a re-exported import             | main.py | from app import Engine; call Engine | app/__init__.py: app/core.py:Engine           |  |     | app/core.py Engine 0.8     | app/__init__.py: from .core import Engine
a subpackage __init__'s from-dot-dot import follows | main.py | from app.sub import X     | app/__init__.py:X app/sub/__init__.py:        |  |     | app/__init__.py X 0.6      | app/sub/__init__.py: from .. import X
a bounce back under another name is no cycle   | main.py | from a import X                     | a.py:Z b.py:                                  |  |     | a.py Z 0.6                 | a.py: from b import Y as X; b.py: from a import Z as Y
a package's own aliased from-dot import follows | main.py | from app import c                  | app/__init__.py: app/core.py:Engine           |  |     | module app/core.py             | app/__init__.py: from . import core as c
an aliased from-dot import of its own name      | main.py | from app import c                  | app/__init__.py:core                          |  |     | app/__init__.py core 0.6   | app/__init__.py: from . import core as c
`);

// Decision 134: M's wildcard `from W import *` binds N when W's module level defines N and, with a
// literal `__all__`, lists it; with no `__all__`, a name starting `_` is not exported; a non-literal
// `__all__` is not followed (name-not-exported). As in CPython, the LAST of M's bindings that binds
// N decides (an explicit one, or a wildcard whose module defines N); a wildcard that binds nothing
// visible (its module not found, lacking N, or its __all__ omitting N) is passed over. Following
// it is one hop of decision 130's 5. M's own `__all__` plays no part in `from M import N`.
const A5W =
  'a1.py: from a2 import X; a2.py: from a3 import X; a3.py: from a4 import X; a4.py: from a5 import X; a5.py: from a6 import *';
const WILDCARD_ROWS = table(`
a literal __all__ that lists it                  | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine,Other      |  |  | app/core.py Engine 0.6 | app/__init__.py: from .core import *                                    | app/core.py: Engine,Other
a literal __all__ that omits it                  | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine,Other      |  |  | name-not-exported      | app/__init__.py: from .core import *                                    | app/core.py: Other
an empty literal __all__                         | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine            |  |  | name-not-exported      | app/__init__.py: from .core import *                                    | app/core.py: []
a non-literal __all__ is not followed            | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine            |  |  | name-not-exported      | app/__init__.py: from .core import *                                    | app/core.py: dynamic
a _name with no __all__ is not exported          | main.py | from app import _engine             | app/__init__.py: app/core.py:_engine           |  |  | name-not-exported      | app/__init__.py: from .core import *
a _name a literal __all__ lists is               | main.py | from app import _engine             | app/__init__.py: app/core.py:_engine           |  |  | app/core.py _engine 0.6 | app/__init__.py: from .core import *                                   | app/core.py: _engine
the re-exporting module's own __all__: no part   | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine            |  |  | app/core.py Engine 0.6 | app/__init__.py: from .core import *                                    | app/__init__.py: dynamic
nor when it omits the name                       | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine            |  |  | app/core.py Engine 0.6 | app/__init__.py: from .core import *                                    | app/__init__.py: Other
the wildcard module only imports it: followed (136) | main.py | from app import Engine           | app/__init__.py: app/core.py: app/impl.py:Engine |  |  | app/impl.py Engine 0.6 | app/__init__.py: from .core import *; app/core.py: from .impl import Engine
the wildcard module is not found                 | main.py | from app import Engine              | app/__init__.py:                               |  |  | name-not-exported      | app/__init__.py: from .gone import *
the wildcard module lacks the name               | main.py | from app import Engine              | app/__init__.py: app/core.py:Other             |  |  | name-not-exported      | app/__init__.py: from .core import *
an absolute wildcard re-export                   | main.py | from app import Engine              | app/__init__.py: app/core.py:Engine            |  |  | app/core.py Engine 0.6 | app/__init__.py: from app.core import *
a relative wildcard counts from its own file     | main.py | from app.sub import X               | app/sub/__init__.py: app/x.py:X app/sub/x.py:X |  |  | app/x.py X 0.6         | app/sub/__init__.py: from ..x import *
through a plain module                           | main.py | from util import helper             | util.py: lib.py:helper                         |  |  | lib.py helper 0.6      | util.py: from lib import *
into a package's __init__                        | main.py | from app import X                   | app/__init__.py: app/sub/__init__.py:X         |  |  | app/sub/__init__.py X 0.6 | app/__init__.py: from .sub import *
an explicit binding, then a wildcard: the wildcard | main.py | from app import X                 | app/__init__.py: app/a.py:X app/b.py:X         |  |  | app/a.py X 0.6         | app/__init__.py: from .b import X; app/__init__.py: from .a import *
a wildcard, then an explicit binding: the explicit | main.py | from app import X                 | app/__init__.py: app/a.py:X app/b.py:X         |  |  | app/b.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .b import X
an explicit binding after a wildcard decides even when it fails | main.py | from app import X    | app/__init__.py: app/a.py:X                    |  |  | module-not-found       | app/__init__.py: from .a import *; app/__init__.py: from .gone import X
a wildcard after a failing explicit binding      | main.py | from app import X                   | app/__init__.py: app/a.py:X                    |  |  | app/a.py X 0.6         | app/__init__.py: from .gone import X; app/__init__.py: from .a import *
two wildcards that export it: the last           | main.py | from app import X                   | app/__init__.py: app/a.py:X app/b.py:X         |  |  | app/b.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .b import *
a later wildcard whose __all__ omits it          | main.py | from app import X                   | app/__init__.py: app/a.py:X app/b.py:X,Y       |  |  | app/a.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .b import *    | app/b.py: Y
a later wildcard whose module lacks it           | main.py | from app import X                   | app/__init__.py: app/a.py:X app/b.py:Y         |  |  | app/a.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .b import *
a later wildcard to a module not found           | main.py | from app import X                   | app/__init__.py: app/a.py:X                    |  |  | app/a.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .gone import *
a later wildcard with a non-literal __all__ decides | main.py | from app import X                | app/__init__.py: app/a.py:X app/b.py:X         |  |  | name-not-exported      | app/__init__.py: from .a import *; app/__init__.py: from .b import *    | app/b.py: dynamic
a later _name wildcard with no __all__ is passed over | main.py | from app import _x             | app/__init__.py: app/a.py:_x app/b.py:_x       |  |  | app/a.py _x 0.6        | app/__init__.py: from .a import *; app/__init__.py: from .b import *    | app/a.py: _x
a wildcard export beats a submodule of its name  | main.py | from app import core                | app/__init__.py: app/impl.py:core app/core.py: |  |  | app/impl.py core 0.6   | app/__init__.py: from .impl import *
wildcards in a cycle that define nothing         | main.py | from a import X                     | a.py: b.py:                                    |  |  | name-not-exported      | a.py: from b import *; b.py: from a import *
a wildcard as the fifth hop                      | main.py | from a1 import X                    | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py:X     |  |  | a6.py X 0.6            | ${A5W}
a wildcard as a sixth hop: reexport-depth        | main.py | from a1 import X                    | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X |  |  | reexport-depth     | ${A6}; a6.py: from a7 import *
a call through a wildcard re-export              | main.py | from app import Engine; call Engine | app/__init__.py: app/core.py:Engine            |  |  | app/core.py Engine 0.8 | app/__init__.py: from .core import *
a base through a wildcard re-export              | main.py | from app import Engine; base Engine | app/__init__.py: app/core.py:Engine            |  |  | app/core.py Engine 0.8 | app/__init__.py: from .core import *
a later wildcard, non-literal __all__, lacking it | main.py | from app import X                  | app/__init__.py: app/a.py:X app/b.py:Y         |  |  | app/a.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .b import *    | app/b.py: dynamic
the wildcard module's __all__ lists what it only imports (136) | main.py | from app import Engine | app/__init__.py: app/core.py: app/impl.py:Engine |  |  | app/impl.py Engine 0.6 | app/__init__.py: from .core import *; app/core.py: from .impl import Engine | app/core.py: Engine
a wildcard as a sixth hop, its module lacking it | main.py | from a1 import X                    | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py: |  |  | name-not-exported   | ${A6}; a6.py: from a7 import *
a wildcard as a sixth hop, non-literal __all__   | main.py | from a1 import X                    | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X |  |  | name-not-exported  | ${A6}; a6.py: from a7 import *                                           | a7.py: dynamic
a later wildcard whose empty __all__ omits it    | main.py | from app import X                   | app/__init__.py: app/a.py:X app/b.py:X         |  |  | app/a.py X 0.6         | app/__init__.py: from .a import *; app/__init__.py: from .b import *    | app/b.py: []
`);

// Decision 147: (a) an attribute of an expression is never answered as a bare name, whatever binds
// its attribute's name; (b) a name bound in an enclosing function scope is never an outer
// definition, and no nested def has a SYMBOL (decision 92), so it is no-definition. The extractor
// marks (b) only when the innermost binding is not an import alone, so the mark beats rule 1 too
// (a lambda's parameter inside a METHOD that imports the name).
const PRECISION_ROWS = table(`
a computed receiver beats a same-file name     | app/main.py | call run !computed                                         | app/main.py:run    |       |  | receiver-unknown
a computed receiver beats a $root import       | app/main.py | from util import helper; call helper !computed             | app/util.py:helper |       |  | receiver-unknown
a computed receiver beats a METHOD's import    | app/main.py | in m: from util import helper; in m: call helper !computed | app/util.py:helper |       |  | receiver-unknown
a computed receiver beats a builtin            | app/main.py | call print !computed                                       |                    | print |  | receiver-unknown
a computed receiver with nothing in scope      | app/main.py | call run !computed                                         |                    |       |  | receiver-unknown
a local name beats a same-file name            | app/main.py | in f: call run !local                                      | app/main.py:run    |       |  | no-definition
a local name beats a $root import              | app/main.py | from util import helper; in f: call helper !local          | app/util.py:helper |       |  | no-definition
a local name beats a builtin                   | app/main.py | in f: call print !local                                    |                    | print |  | no-definition
a local name beats the METHOD's own import     | app/main.py | in f: from util import helper; in f: call helper !local    | app/util.py:helper |       |  | no-definition
a local name at $root (a module-level lambda)  | app/main.py | call run !local                                            | app/main.py:run    |       |  | no-definition
a local name in a class body (a comprehension) | app/main.py | in class K: from util import helper; in class K: call helper !local | app/util.py:helper | |  | no-definition
`);

// Decisions 347e and 347f (BMO-187, sprint B7): a call or base is answered builtin only from the
// extractor's RefSite.builtin carrier. Without one, a builtin SYMBOL alone answers nothing (some site
// of the file minted it; this one is bound). 'certain' answers before rule 1 (the extractor read every
// binding of the file). 'wildcard' answers builtin only when the batch's module-level ($root) wildcard
// import sites are at least one, each one's module is found, each module's __all__ is exact
// (exactDunderAll) and none lists the name; else unresolved wildcard. Either answer needs the
// builtin SYMBOL (INV-13), else no-definition. Written from those decisions' text.
const BUILTIN_REACH_ROWS = table(`
no carrier: a builtin SYMBOL alone answers nothing     | app/main.py | call print                                                  |                                  | print      |  | no-definition
no carrier in a METHOD either                          | app/main.py | in f: call print                                            |                                  | print      |  | no-definition
no carrier on a base: the type SYMBOL alone            | app/main.py | base Exception                                              |                                  | Exception# |  | no-definition
'certain' answers before the same-file rule            | app/main.py | call print !certain                                         | app/main.py:print                | print      |  | builtin print
'certain' answers before a METHOD's own import         | app/main.py | in f: from util import print; in f: call print !certain     | app/util.py:print                | print      |  | builtin print
'wildcard': one module, exact, without the name        | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper               | print      |  | builtin print        |  | app/util.py: helper exact
'wildcard': an exact empty __all__                     | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper               | print      |  | builtin print        |  | app/util.py: [] exact
'wildcard': the exact __all__ lists the name           | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper,print         | print      |  | wildcard             |  | app/util.py: helper,print exact
'wildcard': a literal __all__ that is not exact        | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper               | print      |  | wildcard             |  | app/util.py: helper
'wildcard': no __all__                                 | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper               | print      |  | wildcard
'wildcard': a dynamic __all__                          | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper               | print      |  | wildcard             |  | app/util.py: dynamic
'wildcard': the module is not found                    | app/main.py | from gone import *; call print !wildcard                    | app/util.py:helper               | print      |  | wildcard             |  | app/util.py: helper exact
'wildcard': no wildcard import site in the batch       | app/main.py | call print !wildcard                                        | app/util.py:helper               | print      |  | wildcard             |  | app/util.py: helper exact
'wildcard': two modules, both exact, neither lists it  | app/main.py | from util import *; from core import *; call print !wildcard | app/util.py:helper app/core.py:run | print  |  | builtin print        |  | app/util.py: helper exact; app/core.py: run exact
'wildcard': two modules, the second not exact          | app/main.py | from util import *; from core import *; call print !wildcard | app/util.py:helper app/core.py:run | print  |  | wildcard             |  | app/util.py: helper exact; app/core.py: run
'wildcard': two modules, the first lists the name      | app/main.py | from util import *; from core import *; call print !wildcard | app/util.py:helper app/core.py:run | print  |  | wildcard             |  | app/util.py: print exact; app/core.py: run exact
'wildcard': the second module is not found             | app/main.py | from util import *; from gone import *; call print !wildcard | app/util.py:helper               | print      |  | wildcard             |  | app/util.py: helper exact
'wildcard': a relative wildcard's module               | app/main.py | from .util import *; call print !wildcard                   | app/util.py:helper               | print      |  | builtin print        |  | app/util.py: helper exact
'wildcard': an import fallback's wildcard counts too   | app/main.py | from util import *; from core import * !fallback; call print !wildcard | app/util.py:helper app/core.py:run | print | | wildcard | | app/util.py: helper exact; app/core.py: run
'wildcard': a METHOD's wildcard-free scope, $root's    | app/main.py | from util import *; in f: call print !wildcard              | app/util.py:helper               | print      |  | builtin print        |  | app/util.py: helper exact
'wildcard': exact, but no builtin SYMBOL               | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper               |            |  | no-definition        |  | app/util.py: helper exact
'wildcard': the call form, not the type form           | app/main.py | from util import *; call object !wildcard                   | app/util.py:helper               | object#    |  | no-definition        |  | app/util.py: helper exact
'wildcard' on a base: exact, the type SYMBOL           | app/main.py | from util import *; base Exception !wildcard                | app/util.py:helper               | Exception# |  | builtin-type Exception |  | app/util.py: helper exact
'wildcard' on a base: not exact                        | app/main.py | from util import *; base Exception !wildcard                | app/util.py:helper               | Exception# |  | wildcard             |  | app/util.py: helper
'certain' with no builtin SYMBOL in a METHOD           | app/main.py | in f: call print !certain                                   |                                  |            |  | no-definition
'certain' never takes the call form for a base         | app/main.py | base object !certain                                        |                                  | object     |  | no-definition
'certain' never takes the type form for a call         | app/main.py | call Exception !certain                                     |                                  | Exception# |  | no-definition
'wildcard' on a base never takes the call form         | app/main.py | from util import *; base Exception !wildcard                | app/util.py:helper               | Exception  |  | no-definition        |  | app/util.py: helper exact
a computed receiver beats 'certain'                    | app/main.py | call print !computed !certain                               |                                  | print      |  | receiver-unknown
a local name beats 'certain'                           | app/main.py | in f: call print !local !certain                            |                                  | print      |  | no-definition
'wildcard': a same-file definer answers first (rule 2) | app/main.py | from util import *; call print !wildcard                    | app/util.py:helper app/main.py:print | print  |  | app/main.py print 0.9 |  | app/util.py: helper exact
'wildcard': a $root import answers first (rule 3)      | app/main.py | from util import *; from core import print; call print !wildcard | app/util.py:helper app/core.py:print | print | | app/core.py print 0.8 | | app/util.py: helper exact
'wildcard': a METHOD's own import answers first (rule 1) | app/main.py | from util import *; in f: from core import print; in f: call print !wildcard | app/util.py:helper app/core.py:print | print | | app/core.py print 0.8 | | app/util.py: helper exact
`);

// Decision 163a (U6c.2d): an absolute import searches the root, src and sourceRoots, then the
// importing file's directory last, and only when that directory is not a package (no indexed
// __init__.py or __init__.pyi): Python 3 never searches a package's own directory for an absolute
// import (CPython 3.12: pkg/mod.py `import sibling` takes the root's sibling.py, and fails without
// it). The same search serves each re-export hop and each wildcard's module, from that file's own
// directory. The stdlib and yggdrasil rows are the decision's named cases.
const ABSOLUTE_ROWS = table(`
a package's directory is not searched                   | app/main.py       | from util import helper         | app/__init__.py: app/util.py:helper                            |  |     | module-not-found
an __init__.pyi makes it a package too                  | app/main.py       | from util import helper         | app/__init__.pyi: app/util.py:helper                           |  |     | module-not-found
src beats a non-package directory                       | app/main.py       | from util import helper         | app/util.py:helper src/util.py:helper                          |  |     | src/util.py helper 0.6
sourceRoots beat a non-package directory                | app/main.py       | from util import helper         | app/util.py:helper lib/util.py:helper                          |  | lib | lib/util.py helper 0.6
a root file in a root package searches the root         | main.py           | from util import helper         | __init__.py: util.py:helper                                    |  |     | util.py helper 0.6
a src package's file still searches src                 | src/main.py       | from util import helper         | src/__init__.py: src/util.py:helper                            |  |     | src/util.py helper 0.6
only the importing file's own directory counts          | app/sub/main.py   | from util import helper         | app/__init__.py: app/sub/util.py:helper                        |  |     | app/sub/util.py helper 0.6
importlib/_abc.py: the root's abc                       | importlib/_abc.py | from abc import ABC             | importlib/__init__.py: importlib/abc.py:ABC abc.py:ABC         |  |     | abc.py ABC 0.6
asyncio/events.py: the root's subprocess                | asyncio/events.py | from subprocess import Popen    | asyncio/__init__.py: asyncio/subprocess.py:Popen subprocess.py:Popen |  | | subprocess.py Popen 0.6
wsgiref/types.py: the root's types, not itself          | wsgiref/types.py  | from types import TracebackType | wsgiref/__init__.py: wsgiref/types.py: types.py:TracebackType  |  |     | types.py TracebackType 0.6 | wsgiref/types.py: from types import TracebackType
yggdrasil clients/openai.py: not itself                 | clients/openai.py | from openai import AsyncOpenAI  | clients/__init__.py: clients/openai.py:                        |  |     | module-not-found          | clients/openai.py: from openai import AsyncOpenAI
a plain module's directory: its re-export's last root   | main.py           | from tools.m import X           | tools/m.py: tools/helper.py:X                                  |  |     | tools/helper.py X 0.6     | tools/m.py: from helper import X
the root beats a plain module's directory for its re-export | main.py       | from tools.m import X           | tools/m.py: tools/helper.py:X helper.py:X                      |  |     | helper.py X 0.6           | tools/m.py: from helper import X
a package's absolute wildcard skips its directory       | main.py           | from pkg import X               | pkg/__init__.py: pkg/w.py:X w.py:X                             |  |     | w.py X 0.6                | pkg/__init__.py: from w import *
a package's re-export never searches its own directory (r2) | main.py     | from pkg import X               | pkg/__init__.py: pkg/helpers.py:X                              |  |     | module-not-found          | pkg/__init__.py: from helpers import X
a package's wildcard never searches its own directory (r2) | main.py      | from pkg import X               | pkg/__init__.py: pkg/w.py:X                                    |  |     | name-not-exported         | pkg/__init__.py: from w import *
a plain module's absolute wildcard: its directory last (r2) | main.py     | from tools.m import X           | tools/m.py: tools/w.py:X                                       |  |     | tools/w.py X 0.6          | tools/m.py: from w import *
an ancestor directory is never searched (r2)            | app/sub/main.py   | from util import helper         | app/util.py:helper                                             |  |     | module-not-found
a package's file finds a module under sourceRoots (r2)  | app/main.py       | from util import helper         | app/__init__.py: lib/util.py:helper                            |  | lib | lib/util.py helper 0.6
`);

// Decision 163b (U6c.2d, PEP 420): `from . import N` (or `from .. import N`) whose base holds no
// indexed __init__ answers the base's module N, found as the module search finds a module, as a
// submodule: its module (decision 303; was unresolved module-binding). CPython 3.12: ns/a.py `from . import b` binds ns.b, and
// ns/sub/c.py `from .. import b` too; with no such module, ImportError. The base may be the root,
// as for every relative import here.
const NAMESPACE_ROWS = table(`
a namespace sibling package                        | ns/a.py     | from . import b      | ns/b/__init__.py:     |  |  | module ns/b/__init__.py
a namespace sibling: none                          | ns/a.py     | from . import b      | ns/c.py:              |  |  | module-not-found
a namespace sibling's name is not looked up        | ns/a.py     | from . import X      | ns/b.py:X             |  |  | module-not-found
a namespace sibling, aliased                       | ns/a.py     | from . import b as c | ns/b.py:              |  |  | module ns/b.py
a namespace sibling from two dots                  | ns/sub/c.py | from .. import b     | ns/b.py:              |  |  | module ns/b.py
from ... above the root, in a namespace            | ns/a.py     | from ... import b    | b.py:                 |  |  | module-not-found
a namespace from-dot wildcard is still a wildcard  | ns/a.py     | from . import *      | ns/b.py:              |  |  | wildcard
a namespace from-dot import through a re-export    | main.py     | from ns.m import b   | ns/m.py: ns/b.py:     |  |  | module ns/b.py | ns/m.py: from . import b
`);

// Decision 135 (U6c.2d): a package __init__'s own unaliased `from . import N` answers the earlier
// binding of N in that __init__ (an explicit one, or a wildcard that exports N) when one exists;
// only with none is it the submodule N (S45-7). CPython 3.12 _handle_fromlist imports the
// submodule only when the package lacks the attribute.
const OWN_SUBMODULE_ROWS = table(`
an earlier binding answers                         | main.py         | from app import core                        | app/__init__.py: app/impl.py:core app/core.py:   |  |  | app/impl.py core 0.6 | app/__init__.py: from .impl import core; app/__init__.py: from . import core
an earlier wildcard binding answers                | main.py         | from app import core                        | app/__init__.py: app/impl.py:core app/core.py:   |  |  | app/impl.py core 0.6 | app/__init__.py: from .impl import *; app/__init__.py: from . import core
an earlier binding that fails still answers        | main.py         | from app import core                        | app/__init__.py: app/core.py:                    |  |  | module-not-found     | app/__init__.py: from .gone import core; app/__init__.py: from . import core
an earlier binding of another name: the submodule  | main.py         | from app import core                        | app/__init__.py: app/impl.py:other app/core.py:  |  |  | module app/core.py       | app/__init__.py: from .impl import other; app/__init__.py: from . import core
an earlier wildcard lacking N: the submodule       | main.py         | from app import core                        | app/__init__.py: app/impl.py:other app/core.py:  |  |  | module app/core.py       | app/__init__.py: from .impl import *; app/__init__.py: from . import core
two own from-dot imports after an earlier binding  | main.py         | from app import core                        | app/__init__.py: app/impl.py:core app/core.py:   |  |  | app/impl.py core 0.6 | app/__init__.py: from .impl import core; app/__init__.py: from . import core; app/__init__.py: from . import core
the package's own site answers the earlier binding | app/__init__.py | from .impl import core; from . import core  | app/__init__.py: app/impl.py:core app/core.py:   |  |  | app/impl.py core 0.6 | app/__init__.py: from .impl import core; app/__init__.py: from . import core
a call after the package's own from-dot import     | app/__init__.py | from .impl import core; from . import core; call core | app/__init__.py: app/impl.py:core app/core.py: | | | app/impl.py core 0.8 | app/__init__.py: from .impl import core; app/__init__.py: from . import core
a binding after the own from-dot import decides (r2)  | main.py         | from app import core                        | app/__init__.py: app/impl.py:core app/core.py:   |  |  | app/impl.py core 0.6 | app/__init__.py: from . import core; app/__init__.py: from .impl import core
an earlier wildcard that only imports N answers (r2, 136) | main.py     | from app import core                        | app/__init__.py: app/impl.py: app/deep.py:core app/core.py: |  |  | app/deep.py core 0.6 | app/__init__.py: from .impl import *; app/impl.py: from .deep import core; app/__init__.py: from . import core
`);

// Decision 136 (U6c.2d): a wildcard's module W exports the names it binds by import too: an
// explicit binding of N (its local name), or a wildcard of W's own whose module exports N; then N
// is answered in W as `from W import N` would be, one hop on. W's own __all__ rules are decision
// 134's. CPython 3.12: `import *` copies W's namespace, imports included (a chained wildcard and a
// whole-module import too); a `_name` with no __all__, or one __all__ omits, is not copied.
const A4W =
  'a1.py: from a2 import X; a2.py: from a3 import X; a3.py: from a4 import X; a4.py: from a5 import *; a5.py: from a6 import X';
const WILDCARD_IMPORT_ROWS = table(`
an import-bound name with no __all__               | main.py | from app import Engine | app/__init__.py: app/core.py: app/impl.py:Engine              |  |  | app/impl.py Engine 0.6  | app/__init__.py: from .core import *; app/core.py: from .impl import Engine
an import-bound _name with no __all__ is not exported | main.py | from app import _engine | app/__init__.py: app/core.py: app/impl.py:_engine         |  |  | name-not-exported       | app/__init__.py: from .core import *; app/core.py: from .impl import _engine
an import-bound _name a literal __all__ lists      | main.py | from app import _engine | app/__init__.py: app/core.py: app/impl.py:_engine            |  |  | app/impl.py _engine 0.6 | app/__init__.py: from .core import *; app/core.py: from .impl import _engine | app/core.py: _engine
an import-bound name a literal __all__ omits       | main.py | from app import Engine | app/__init__.py: app/core.py: app/impl.py:Engine              |  |  | name-not-exported       | app/__init__.py: from .core import *; app/core.py: from .impl import Engine | app/core.py: Other
an import-bound name, non-literal __all__, decides | main.py | from app import Engine | app/__init__.py: app/a.py:Engine app/core.py: app/impl.py:Engine |  |  | name-not-exported    | app/__init__.py: from .a import Engine; app/__init__.py: from .core import *; app/core.py: from .impl import Engine | app/core.py: dynamic
a later import-bound wildcard beats an explicit one | main.py | from app import X     | app/__init__.py: app/a.py:X app/core.py: app/impl.py:X        |  |  | app/impl.py X 0.6       | app/__init__.py: from .a import X; app/__init__.py: from .core import *; app/core.py: from .impl import X
its import's module missing: the wildcard decides  | main.py | from app import Engine | app/__init__.py: app/a.py:Engine app/core.py:                 |  |  | module-not-found        | app/__init__.py: from .a import Engine; app/__init__.py: from .core import *; app/core.py: from .gone import Engine
an aliased import binds its alias                  | main.py | from app import Motor  | app/__init__.py: app/core.py: app/impl.py:Engine              |  |  | app/impl.py Engine 0.6  | app/__init__.py: from .core import *; app/core.py: from .impl import Engine as Motor
an aliased import does not bind its imported name  | main.py | from app import Engine | app/__init__.py: app/core.py: app/impl.py:Engine              |  |  | name-not-exported       | app/__init__.py: from .core import *; app/core.py: from .impl import Engine as Motor
a whole-module import in the wildcard module       | main.py | from app import util   | app/__init__.py: app/core.py: util.py:                        |  |  | module util.py          | app/__init__.py: from .core import *; app/core.py: import util
a chained wildcard                                 | main.py | from app import Engine | app/__init__.py: app/core.py: app/mid.py: app/impl.py:Engine  |  |  | app/impl.py Engine 0.6  | app/__init__.py: from .core import *; app/core.py: from .mid import *; app/mid.py: from .impl import Engine
a chained wildcard whose inner __all__ hides it    | main.py | from app import Engine | app/__init__.py: app/core.py: app/mid.py: app/impl.py:Engine  |  |  | name-not-exported       | app/__init__.py: from .core import *; app/core.py: from .mid import *; app/mid.py: from .impl import Engine | app/mid.py: []
a chained wildcard hiding it is passed over (post-impl, sabotage 19) | main.py | from app import Engine | app/__init__.py: app/a.py:Engine app/core.py: app/mid.py: app/impl.py:Engine |  |  | app/a.py Engine 0.6 | app/__init__.py: from .a import Engine; app/__init__.py: from .core import *; app/core.py: from .mid import *; app/mid.py: from .impl import Engine | app/mid.py: []
a chained wildcard that defines it                 | main.py | from app import Engine | app/__init__.py: app/core.py: app/mid.py:Engine               |  |  | app/mid.py Engine 0.6   | app/__init__.py: from .core import *; app/core.py: from .mid import *
a wildcard cycle that imports it                   | main.py | from a import X        | a.py: b.py: c.py:X                                            |  |  | c.py X 0.6              | a.py: from b import *; b.py: from a import *; b.py: from c import X
a wildcard module that imports and defines it      | main.py | from app import Engine | app/__init__.py: app/core.py:Engine app/impl.py:Engine        |  |  | app/core.py Engine 0.6  | app/__init__.py: from .core import *; app/core.py: from .impl import Engine
a package wildcard whose module imports a submodule | main.py | from app import leaf  | app/__init__.py: app/sub/__init__.py: app/sub/leaf.py:        |  |  | module app/sub/leaf.py          | app/__init__.py: from .sub import *; app/sub/__init__.py: from . import leaf
its import as the fifth hop, after a fourth-hop wildcard | main.py | from a1 import X | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py:X                    |  |  | a6.py X 0.6             | ${A4W}
its import as a sixth hop: reexport-depth          | main.py | from a1 import X       | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X             |  |  | reexport-depth          | ${A5W}; a6.py: from a7 import X
a call through a wildcard's import-bound name      | main.py | from app import Engine; call Engine | app/__init__.py: app/core.py: app/impl.py:Engine |  |  | app/impl.py Engine 0.8  | app/__init__.py: from .core import *; app/core.py: from .impl import Engine
a chained wildcard, its inner __all__ non-literal, decides (r2) | main.py | from app import Engine | app/__init__.py: app/a.py:Engine app/core.py: app/mid.py: app/impl.py:Engine |  |  | name-not-exported | app/__init__.py: from .a import Engine; app/__init__.py: from .core import *; app/core.py: from .mid import *; app/mid.py: from .impl import Engine | app/mid.py: dynamic
`);

// Decision 166: a site marked importFallback (an `except ImportError` handler's rebinding of a name
// its try body imports) binds nothing when its scope already binds the local; its own answer is
// its module's. The lookup's own fallback rules (symbolNamed, importBindings) are lookup.ts's.
// Controller decision 278 (sprint 89d): a call or base site H.P1...Pk.N (two or more name parts,
// no computedReceiver) through a whole-module import of H. Written from C-RESOLVE's python-path
// dotted rule and Python's import system (CPython 3.12: `import a.b` binds `a` and sets `b` on
// package a; `import a.b as s` binds `s` to a.b; `from p import sub` binds the submodule when p
// names no `sub`; an attribute of a package is a submodule only once something imported it, which
// this file's own imports or the package's __init__ show; a wildcard may bind any name), never from
// running the code. Every row's answer is a site that answers receiver-unknown before this unit.
const DOTTED_ROWS = table(`
D1 a whole-module import                           | app/main.py | import util; call util.helper                                       | app/util.py:helper                                        |  |  | app/util.py helper 0.8
D2 a base through it                               | app/main.py | import shapes; base shapes.Shape                                    | app/shapes.py:Shape                                       |  |  | app/shapes.py Shape 0.8
D3 the module lacks the name                       | app/main.py | import util; call util.missing                                      | app/util.py:helper                                        |  |  | name-not-exported
D4 the module is not in the graph                  | app/main.py | import os; call os.getcwd                                           | app/main.py:                                              |  |  | module-not-found
D5 a base whose module is not in the graph         | app/main.py | import abc; base abc.ABC                                            | app/main.py:                                              |  |  | module-not-found
D6 the extractor's mark                            | app/main.py | import util; call util.helper !local                                | app/util.py:helper                                        |  |  | receiver-unknown
D7 the extractor's mark on a base                  | app/main.py | import shapes; base shapes.Shape !local                             | app/shapes.py:Shape                                       |  |  | receiver-unknown
D8 a module-level definer of the first name        | app/main.py | import util; call util.helper                                       | app/util.py:helper app/main.py:util                       |  |  | receiver-unknown
D9 a computed receiver                             | app/main.py | import util; call util.helper !computed                             | app/util.py:helper                                        |  |  | receiver-unknown
D10 nothing binds the first name                   | app/main.py | call util.helper                                                    | app/util.py:helper                                        |  |  | receiver-unknown
D11 the module search: the root's, not the package's own directory (163a) | importlib/_abc.py | import abc; call abc.f        | importlib/__init__.py: importlib/abc.py:f abc.py:g        |  |  | name-not-exported
D12 the module search: src                         | app/main.py | import util; call util.helper                                       | src/util.py:helper                                        |  |  | src/util.py helper 0.8
D13 an alias names the dotted module               | app/main.py | import shapes.square as sq; call sq.area                            | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8
D14 an alias that reuses the package's name        | app/main.py | import shapes.square as shapes; call shapes.area                    | app/shapes/__init__.py:area app/shapes/square.py:other    |  |  | name-not-exported
D15 an aliased module not in the graph             | app/main.py | import shapes.square as sq; call sq.area                            | app/shapes/__init__.py:                                   |  |  | module-not-found
D16 import a.b binds the package a                 | app/main.py | import shapes.square; call shapes.area                              | app/shapes/__init__.py:area app/shapes/square.py:area     |  |  | app/shapes/__init__.py area 0.8
D17 a submodule the file imports                   | app/main.py | import shapes.square; call shapes.square.area                       | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8
D18 three levels                                   | app/main.py | import a.b.c; call a.b.c.f                                          | app/a/__init__.py: app/a/b/__init__.py: app/a/b/c.py:f    |  |  | app/a/b/c.py f 0.8
D19 a prefix of an imported path                   | app/main.py | import a.b.c; call a.b.f                                            | app/a/__init__.py: app/a/b/__init__.py:f app/a/b/c.py:    |  |  | app/a/b/__init__.py f 0.8
D20 a submodule nothing imports                    | app/main.py | import shapes; call shapes.square.area                              | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | receiver-unknown
D21 a submodule a from-import loads                | app/main.py | from shapes.square import other; import shapes; call shapes.square.area | app/shapes/__init__.py: app/shapes/square.py:area     |  |  | app/shapes/square.py area 0.8
D22 a submodule the package's __init__ imports     | app/main.py | import shapes; call shapes.square.area                              | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8 | app/shapes/__init__.py: from . import square
D23 __init__'s last binding of the name decides    | app/main.py | import shapes; call shapes.square.area                              | app/shapes/__init__.py: app/shapes/square.py:area app/other.py:square |  |  | receiver-unknown | app/shapes/__init__.py: from . import square; app/shapes/__init__.py: from other import square
D24 __init__ defines the name itself               | app/main.py | import shapes; call shapes.square.area                              | app/shapes/__init__.py:square app/shapes/square.py:area   |  |  | receiver-unknown | app/shapes/__init__.py: from . import square
D25 a METHOD's import is not the module's reach    | app/main.py | in f: import shapes.square; import shapes; call shapes.square.area  | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | receiver-unknown
D26 the module's import is a METHOD's reach        | app/main.py | import shapes.square; in f: import shapes; in f: call shapes.square.area | app/shapes/__init__.py: app/shapes/square.py:area    |  |  | app/shapes/square.py area 0.8
D27 a middle part of a plain module                | app/main.py | import util; call util.Helper.run                                   | app/util.py:Helper                                        |  |  | receiver-unknown
D28 the last part is a submodule                   | app/main.py | import shapes; call shapes.square                                   | app/shapes/__init__.py: app/shapes/square.py:             |  |  | module-binding
D29 through a re-export                            | app/main.py | import shapes; call shapes.Shape                                    | app/shapes/__init__.py: app/shapes/impl.py:Shape          |  |  | app/shapes/impl.py Shape 0.8 | app/shapes/__init__.py: from .impl import Shape
D30 a from-import of a submodule                   | app/main.py | from shapes import square; call square.area                         | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8
D31 a from-dot sibling (163b)                      | app/main.py | from . import util; call util.helper                                | app/util.py:helper                                        |  |  | app/util.py helper 0.8
D32 a from-import of a name, not a module          | app/main.py | from util import helper; call helper.run                            | app/util.py:helper                                        |  |  | receiver-unknown
D33 a from-import whose module is missing          | app/main.py | from gone import sub; call sub.f                                    | app/main.py:                                              |  |  | receiver-unknown
D34 two imports of different modules               | app/main.py | import a as m; import b as m; call m.f                              | app/a.py:f app/b.py:f                                     |  |  | receiver-unknown
D35 one package imported twice                     | app/main.py | import shapes; import shapes.square; call shapes.area               | app/shapes/__init__.py:area app/shapes/square.py:         |  |  | app/shapes/__init__.py area 0.8
D36 an alias beside a plain import                 | app/main.py | import shapes; import shapes.square as shapes; call shapes.area     | app/shapes/__init__.py:area app/shapes/square.py:area     |  |  | receiver-unknown
D37 a from-import beside a whole-module import     | app/main.py | import util; from x import util; call util.helper                   | app/util.py:helper app/x.py:util                          |  |  | receiver-unknown
D38 an import fallback is passed over (166)        | app/main.py | import json; import simplejson as json !fallback; call json.dumps   | app/json.py:dumps app/simplejson.py:other                 |  |  | app/json.py dumps 0.8
D39 a METHOD's own import                          | app/main.py | in f: import util; in f: call util.helper                           | app/util.py:helper                                        |  |  | app/util.py helper 0.8
D40 a METHOD's import binds nothing at $root       | app/main.py | in f: import util; call util.helper                                 | app/util.py:helper                                        |  |  | receiver-unknown
D41 the module's import in a METHOD                | app/main.py | import util; in f: call util.helper                                 | app/util.py:helper                                        |  |  | app/util.py helper 0.8
D42 a METHOD's import shadows the module's         | app/main.py | import a as m; in f: import b as m; in f: call m.f                  | app/a.py:f app/b.py:g                                     |  |  | name-not-exported
D43 a class-body import                            | app/main.py | in class K: import util; in class K: call util.helper               | app/util.py:helper                                        |  |  | app/util.py helper 0.8
D44 a class-body base through the module's import  | app/main.py | import shapes; in class K: base shapes.Shape                        | app/shapes.py:Shape                                       |  |  | app/shapes.py Shape 0.8
D45 a wildcard that may bind the first name        | app/main.py | import util; from star import *; call util.helper                   | app/util.py:helper app/star.py:util                       |  |  | receiver-unknown
D46 a wildcard whose module is missing             | app/main.py | import util; from gone import *; call util.helper                   | app/util.py:helper                                        |  |  | receiver-unknown
D47 a wildcard that does not bind it               | app/main.py | import util; from star import *; call util.helper                   | app/util.py:helper app/star.py:other                      |  |  | app/util.py helper 0.8
D48 a wildcard whose __all__ leaves it out         | app/main.py | import util; from star import *; call util.helper                   | app/util.py:helper app/star.py:util                       |  |  | app/util.py helper 0.8 |  | app/star.py: other
D49 a wildcard that binds it by import (136)       | app/main.py | import util; from star import *; call util.helper                   | app/util.py:helper app/star.py: app/other.py:             |  |  | receiver-unknown | app/star.py: import other as util
D50 a receiver site stays declined                 | app/main.py | import util; receiver util                                          | app/util.py:helper                                        |  |  | receiver-unknown
D51 r2: a $root wildcard seen from a METHOD site    | app/main.py | import util; from star import *; in f: call util.helper            | app/util.py:helper app/star.py:util                       |  |  | receiver-unknown
D52 r2: a plain module is no package               | app/main.py | import shapes.square; call shapes.square.area                       | app/shapes.py: app/shapes/square.py:area                  |  |  | receiver-unknown
D53 r2: the last module's wildcard keeps its __all__ | app/main.py | import shapes; call shapes.Shape                                  | app/shapes/__init__.py: app/shapes/impl.py:Shape          |  |  | name-not-exported | app/shapes/__init__.py: from .impl import * | app/shapes/impl.py: other
D54 r2: the last module's re-exports, past depth 5 | main.py     | import a1; call a1.X                                                | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X         |  |  | reexport-depth | ${A6}; a6.py: from a7 import X
D55 r2: a from-import of a submodule, aliased      | app/main.py | from shapes import square as sq; call sq.area                       | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8
D56 r2: a from-import of a submodule loads it      | app/main.py | from shapes import square; import shapes; call shapes.square.area   | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8
D57 r2: the package's own name, not its submodule  | app/main.py | from shapes import square; call square.area                         | app/shapes/__init__.py:square app/shapes/square.py:area   |  |  | receiver-unknown
D58 r2: a whole-module import after a from-import  | app/main.py | from x import util; import util; call util.helper                   | app/util.py:helper app/x.py:util                          |  |  | receiver-unknown
D59 r2: a whole-module import after an aliased one | app/main.py | import a as util; import util; call util.helper                     | app/a.py:helper app/util.py:helper                        |  |  | receiver-unknown
D60 r2: a relative from-import inside a package    | pkg/main.py | from . import util; call util.helper                                | pkg/__init__.py: pkg/util.py:helper util.py:helper        |  |  | pkg/util.py helper 0.8
D61 r2: a wildcard before the import               | app/main.py | from star import *; import util; call util.helper                   | app/util.py:helper app/star.py:util                       |  |  | receiver-unknown
D62 post: a plain module's import is no submodule step | app/main.py | import shapes; call shapes.square.area             | app/shapes.py: app/square.py:area                         |  |  | receiver-unknown | app/shapes.py: import square
D63 post: a METHOD's own import loads the submodule | app/main.py | in f: import shapes.square; in f: call shapes.square.area     | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | app/shapes/square.py area 0.8
D64 post: a middle part no submodule names       | app/main.py | import shapes; call shapes.missing.area                             | app/shapes/__init__.py: app/shapes/square.py:area         |  |  | receiver-unknown
D65 post: a wildcard loads no submodule           | app/main.py | from star import *; import shapes; call shapes.square.area          | app/star.py:other app/shapes/__init__.py: app/shapes/square.py:area |  |  | receiver-unknown
D66 post: a from-dot import loads its sibling only | app/main.py | from . import other; import shapes; call shapes.square.area        | app/other.py: app/shapes/__init__.py: app/shapes/square.py:area |  |  | receiver-unknown
D67 post: __init__'s last binding of the name, past others | main.py | import shapes; call shapes.square.area                            | shapes/__init__.py: shapes/square.py:area shapes/x.py:other shapes/other.py: |  |  | shapes/square.py area 0.8 | shapes/__init__.py: from . import square; shapes/__init__.py: from .x import *; shapes/__init__.py: from . import other
D68 post: __init__ binds it by an aliased whole-module import | main.py | import shapes; call shapes.square.area                        | shapes/__init__.py: shapes/square.py:area                 |  |  | shapes/square.py area 0.8 | shapes/__init__.py: import shapes.square as square
D69 post: __init__'s import square.sub binds the top-level square | main.py | import shapes; call shapes.square.area                   | shapes/__init__.py: shapes/square.py:area square/__init__.py: square/sub.py: |  |  | receiver-unknown | shapes/__init__.py: import square.sub
`);

const FALLBACK_ROWS = table(`
a fallback site does not shadow the try body's binding    | main.py | from fast import f; from slow import f !fallback; call f                      | fast.py:f slow.py:f,g            |  |  | fast.py f 0.8
without the mark the last binding decides                  | main.py | from fast import f; from slow import f; call f                                | fast.py:f slow.py:f,g            |  |  | slow.py f 0.8
the try body's unresolved import leaves the name unbound   | main.py | from _c import f; from slow import f !fallback; call f                        | slow.py:f,g                      |  |  | no-definition
r2: unbound in a METHOD, before the same-file def (rule 1)  | main.py | in m: from _c import f; in m: from slow import f !fallback; in m: call f      | slow.py:f,g main.py:f            |  |  | no-definition
a fallback site binds when its scope has no binding yet    | main.py | from slow import f !fallback; call f                                          | slow.py:f,g                      |  |  | slow.py f 0.8
in a METHOD                                                | main.py | in m: from fast import f; in m: from slow import f !fallback; in m: call f    | fast.py:f slow.py:f,g            |  |  | fast.py f 0.8
per scope: a $root binding leaves a METHOD's fallback free | main.py | from fast import f; in m: from slow import f !fallback; in m: call f          | fast.py:f slow.py:f,g            |  |  | slow.py f 0.8
in a class body                                            | main.py | in class K: from fast import f; in class K: from slow import f !fallback; in class K: call f | fast.py:f slow.py:f,g |  |  | fast.py f 0.8
an unmarked later import still rebinds                     | main.py | from fast import f; from slow import f !fallback; from other import f; call f | fast.py:f slow.py:f,g other.py:f |  |  | other.py f 0.8
a fallback of another name binds that name                 | main.py | from fast import f; from slow import g !fallback; call g                      | fast.py:f slow.py:f,g            |  |  | slow.py g 0.8
the fallback site's own answer is its own module's         | main.py | from fast import f; from slow import f !fallback                              | fast.py:f slow.py:f,g            |  |  | slow.py f 0.6
`);

// BMO-256 (controller decision 482): an absolute import whose first segment names the importing file's
// OWN outermost package is looked up in that package before the roots, or after them when its directory
// is a root itself, so that no root's answer changes (CPython 3.12: the package is in sys.modules while
// its module runs, so its __path__ is read and sys.path is not; a package's import name is its
// directory's name). The rootPath is /ws, so a root that is itself a package is named `ws`. The fourth
// column is the index, the bindings and alls follow the answer.
const OWN_PACKAGE_ROWS = table(`
a package under no root finds its own module               | libs/pkg/main.py     | from pkg.util import helper     | libs/pkg/__init__.py: libs/pkg/util.py:helper                          |  |     | libs/pkg/util.py helper 0.6
the outermost package counts, from a package inside it     | libs/pkg/sub/main.py | from pkg.util import helper     | libs/pkg/__init__.py: libs/pkg/sub/__init__.py: libs/pkg/util.py:helper |  |    | libs/pkg/util.py helper 0.6
a module of three segments, down from the outermost        | libs/pkg/main.py     | from pkg.sub.deep import helper | libs/pkg/__init__.py: libs/pkg/sub/__init__.py: libs/pkg/sub/deep.py:helper |  |  | libs/pkg/sub/deep.py helper 0.6
the package itself is its __init__                         | libs/pkg/main.py     | from pkg import helper          | libs/pkg/__init__.py:helper libs/pkg/pkg.py:helper                     |  |     | libs/pkg/__init__.py helper 0.6
the package itself by an __init__.pyi                      | libs/pkg/main.py     | from pkg import helper          | libs/pkg/__init__.pyi:helper                                           |  |     | libs/pkg/__init__.pyi helper 0.6
its __init__.py before its __init__.pyi                    | libs/pkg/main.py     | from pkg import helper          | libs/pkg/__init__.pyi:helper libs/pkg/__init__.py:helper               |  |     | libs/pkg/__init__.py helper 0.6
a whole-module import                                      | libs/pkg/main.py     | import pkg.util                 | libs/pkg/__init__.py: libs/pkg/util.py:helper                          |  |     | module libs/pkg/util.py
its own package beats the root's of that name              | libs/pkg/main.py     | from pkg.util import helper     | libs/pkg/__init__.py: libs/pkg/util.py:helper pkg/__init__.py: pkg/util.py:helper |  | | libs/pkg/util.py helper 0.6
and src's, and a sourceRoot's                              | libs/pkg/main.py     | from pkg.util import helper     | libs/pkg/__init__.py: libs/pkg/util.py:helper src/pkg/util.py:helper lib/pkg/util.py:helper |  | lib | libs/pkg/util.py helper 0.6
a module its own package lacks: the roots, as before       | libs/pkg/main.py     | from pkg.more import helper     | libs/pkg/__init__.py: src/pkg/more.py:helper                           |  |     | src/pkg/more.py helper 0.6
a file of no package has no own package                    | libs/pkg/main.py     | from pkg.util import helper     | libs/pkg/util.py:helper                                                |  |     | module-not-found
a plain directory below the package breaks the chain       | libs/pkg/sub/main.py | from pkg.util import helper     | libs/pkg/__init__.py: libs/pkg/util.py:helper                          |  |     | module-not-found
a plain directory in the middle: the inner package is the top | libs/pkg/a/b/main.py | from pkg.util import helper  | libs/pkg/__init__.py: libs/pkg/a/b/__init__.py: libs/pkg/util.py:helper |  |    | module-not-found
the known limit: a package in a namespace directory reads as top-level | libs/pkg/a/b/main.py | from b.util import helper | libs/pkg/a/b/__init__.py: libs/pkg/a/b/util.py:helper          |  |     | libs/pkg/a/b/util.py helper 0.6
the library's name in a namespace directory is the library's | google/cloud/logging/a.py | from logging import getLogger | google/cloud/logging/__init__.py:getLogger                      |  |     | module-not-found
and a submodule of it                                      | google/cloud/logging/a.py | import logging.handlers      | google/cloud/logging/__init__.py: google/cloud/logging/handlers.py: |  |    | module-not-found
a name the library no longer has is a package's             | ns/distutils/a.py    | from distutils import X         | ns/distutils/__init__.py:X                                             |  |     | ns/distutils/__init__.py X 0.6
a name with a leading _ too                                | ns/_thread/a.py      | from _thread import X           | ns/_thread/__init__.py:X                                               |  |     | ns/_thread/__init__.py X 0.6
the last public library name too                           | ns/zoneinfo/a.py     | from zoneinfo import ZoneInfo   | ns/zoneinfo/__init__.py:ZoneInfo                                       |  |     | module-not-found
a search root's own package of a library name, as before   | src/logging/a.py     | from logging import getLogger   | src/logging/__init__.py:getLogger                                      |  |     | src/logging/__init__.py getLogger 0.6
a library name inside the package is no top's              | libs/pkg/logging/a.py | from pkg.util import helper    | libs/pkg/__init__.py: libs/pkg/logging/__init__.py: libs/pkg/util.py:helper |  | | libs/pkg/util.py helper 0.6
the outermost package by an __init__.pyi                   | libs/pkg/sub/main.py | from pkg.util import helper     | libs/pkg/__init__.pyi: libs/pkg/sub/__init__.py: libs/pkg/util.py:helper |  |   | libs/pkg/util.py helper 0.6
an inner package's own name is not the top's               | libs/pkg/sub/main.py | from sub.util import helper     | libs/pkg/__init__.py: libs/pkg/sub/__init__.py: libs/pkg/sub/util.py:helper |  | | module-not-found
a sibling package is not its own                           | libs/pkg/main.py     | from other.util import helper   | libs/pkg/__init__.py: libs/other/__init__.py: libs/other/util.py:helper |  |    | module-not-found
a name that only starts as the package's                   | libs/pkg/main.py     | from pkgs.util import helper    | libs/pkg/__init__.py: libs/pkg/util.py:helper                          |  |     | module-not-found
a relative import never reads the own package first        | libs/pkg/main.py     | from .pkg import helper         | libs/pkg/__init__.py:helper libs/pkg/pkg.py:helper                     |  |     | libs/pkg/pkg.py helper 0.6
the root itself a package: the root directory's name       | main.py              | from ws.util import helper      | __init__.py: util.py:helper                                            |  |     | util.py helper 0.6
the root a package, from a package inside it               | sub/main.py          | from ws.util import helper      | __init__.py: sub/__init__.py: util.py:helper                           |  |     | util.py helper 0.6
the root package itself                                    | sub/main.py          | from ws import helper           | __init__.py:helper sub/__init__.py:                                    |  |     | __init__.py helper 0.6
the root package holds a package of its name               | main.py              | from ws.ws.util import helper   | __init__.py: ws/__init__.py: ws/util.py:helper util.py:helper          |  |     | ws/util.py helper 0.6
a root's package of the root's name first, as before       | main.py              | from ws.util import helper      | __init__.py: ws/__init__.py: ws/util.py:helper util.py:helper          |  |     | ws/util.py helper 0.6
from a file in it too                                      | ws/main.py           | from ws.util import helper      | __init__.py: ws/__init__.py: ws/util.py:helper util.py:helper          |  |     | ws/util.py helper 0.6
and the package itself                                     | main.py              | from ws import helper           | __init__.py: ws/__init__.py:helper                                     |  |     | ws/__init__.py helper 0.6
the root package beats nothing src holds                   | tests/t.py           | from ws import helper           | __init__.py: tests/__init__.py: src/ws/__init__.py:helper              |  |     | src/ws/__init__.py helper 0.6
what that inner package lacks, the root package            | main.py              | from ws.other import helper     | __init__.py: ws/__init__.py: other.py:helper                           |  |     | other.py helper 0.6
but not from a file in the inner one                       | ws/main.py           | from ws.other import helper     | __init__.py: ws/__init__.py: other.py:helper                           |  |     | module-not-found
a sourceRoot that is a package: the roots first            | services/app/tests/t.py | from app.util import helper  | services/app/__init__.py: services/app/tests/__init__.py: services/app/app/__init__.py: services/app/app/util.py:helper services/app/util.py:helper |  | services/app | services/app/app/util.py helper 0.6
a sourceRoot that is a package: then its own name          | libs/pkg/main.py     | from pkg.util import helper     | libs/pkg/__init__.py: libs/pkg/util.py:helper                          |  | libs/pkg | libs/pkg/util.py helper 0.6
a package of the top's name between it and the file        | libs/app/app/main.py | from app.util import helper     | libs/app/__init__.py: libs/app/app/__init__.py: libs/app/app/util.py:helper libs/app/util.py:helper |  | | module-not-found
at any depth between them                                  | libs/app/sub/app/in/main.py | from app.util import helper | libs/app/__init__.py: libs/app/sub/__init__.py: libs/app/sub/app/__init__.py: libs/app/sub/app/in/__init__.py: libs/app/util.py:helper |  | | module-not-found
the root not a package: its name means nothing             | sub/main.py          | from ws.util import helper      | sub/__init__.py: util.py:helper                                        |  |     | module-not-found
the root a package, but a plain directory between          | sub/main.py          | from ws.util import helper      | __init__.py: util.py:helper                                            |  |     | module-not-found
a re-export hop reads the hop file's own package           | main.py              | from libs.pkg.api import X      | libs/pkg/__init__.py: libs/pkg/api.py: libs/pkg/core.py:X              |  |     | libs/pkg/core.py X 0.6 | libs/pkg/api.py: from pkg.core import X
a wildcard hop reads the hop file's own package            | main.py              | from libs.pkg.api import X      | libs/pkg/__init__.py: libs/pkg/api.py: libs/pkg/core.py:X              |  |     | libs/pkg/core.py X 0.6 | libs/pkg/api.py: from pkg.core import *
a dotted call through the own package                      | libs/pkg/main.py     | import pkg.util; call pkg.util.helper | libs/pkg/__init__.py: libs/pkg/util.py:helper                    |  |     | libs/pkg/util.py helper 0.8
a call of an imported name                                 | libs/pkg/main.py     | from pkg.util import helper; call helper | libs/pkg/__init__.py: libs/pkg/util.py:helper                 |  |     | libs/pkg/util.py helper 0.8
`);

describe('PythonPathResolver: the importing file’s own package is searched first (decision 482)', () => {
  it.each(OWN_PACKAGE_ROWS)(
    '%s',
    async (_what, file, specs, index, builtins, sourceRoots, answer, bindings, alls) => {
      const got = await answers(file, specs, index, { sourceRoots }, builtins, bindings, alls);
      expect(got.at(-1)).toBe(expected(answer));
    },
  );

  it('the table holds every row it was written with', () => {
    expect(OWN_PACKAGE_ROWS).toHaveLength(46);
  });

  // Every public module name of CPython 3.12, written by
  // `python3.12 -I -c "import sys; print(*sorted(x for x in sys.stdlib_module_names if x[0] != '_'))"`.
  it('no package in a namespace directory is the own package under a standard library name', async () => {
    const names = `
abc aifc antigravity argparse array ast asyncio atexit audioop base64 bdb binascii bisect builtins
bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall
concurrent configparser contextlib contextvars copy copyreg crypt csv ctypes curses dataclasses
datetime dbm decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl
filecmp fileinput fnmatch fractions ftplib functools gc genericpath getopt getpass gettext glob
graphlib grp gzip hashlib heapq hmac html http idlelib imaplib imghdr importlib inspect io ipaddress
itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes
mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib nt ntpath nturl2path numbers
opcode operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform
plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data
pyexpat queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select
selectors shelve shlex shutil signal site smtplib sndhdr socket socketserver spwd sqlite3
sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau
symtable sys sysconfig syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading
time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types
typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound
wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo
`
      .trim()
      .split(/\s+/);
    expect(names).toHaveLength(212);
    const got = await Promise.all(
      names.map(async (name) => {
        const index = `ns/${name}/__init__.py:X`;
        const [answer] = await answers(`ns/${name}/a.py`, [`from ${name} import X`], index);
        return answer;
      }),
    );
    expect(got).toEqual(names.map(() => expected('module-not-found')));
  });

  it.each([
    ['/home/dev/ws', 'util.py helper 0.6'],
    ['/home/dev/ws/', 'util.py helper 0.6'],
    ['C:\\dev\\ws', 'util.py helper 0.6'],
    ['/home/ws/other', 'module-not-found'],
    ['/home/dev/ws2', 'module-not-found'],
    ['/', 'module-not-found'],
  ])('a root package at %s: from ws.util import helper is %s', async (rootPath, answer) => {
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath, definitions: lookup('__init__.py: util.py:helper') });
    const specs = ['from ws.util import helper'];
    const { resolutions } = await resolver.resolve(wsPath('main.py'), sites('main.py', specs));
    expect(resolutions.map(summary)).toEqual([expected(answer)]);
  });
});

// BMO-258 (controller decisions 488 and 489): an absolute import that the roots and the importing file's
// own package leave not found is searched IN THE PROJECTS, last, as CPython's PathFinder searches a
// sys.path that ends with the roots of the first segment's entry. The FIFTH column is that map here
// (`acme=libs/core ns=a,b`), not the builtins.
const PROJECT_ROWS = table(`
a module of another project                                | apps/web/main.py | from acme.util import helper     | libs/core/acme/__init__.py: libs/core/acme/util.py:helper                  | acme=libs/core |  | libs/core/acme/util.py helper 0.6
no entry: not found, as before                             | apps/web/main.py | from acme.util import helper     | libs/core/acme/__init__.py: libs/core/acme/util.py:helper                  |                |  | module-not-found
an entry is for its own name alone                         | apps/web/main.py | from zeta.util import helper     | libs/core/acme/__init__.py: libs/core/zeta/__init__.py: libs/core/zeta/util.py:helper | acme=libs/core |  | module-not-found
the package itself                                         | apps/web/main.py | from acme import helper          | libs/core/acme/__init__.py:helper                                          | acme=libs/core |  | libs/core/acme/__init__.py helper 0.6
a whole-module import                                      | apps/web/main.py | import acme.util                 | libs/core/acme/__init__.py: libs/core/acme/util.py:                        | acme=libs/core |  | module libs/core/acme/util.py
a submodule by a from-import                               | apps/web/main.py | from acme import util            | libs/core/acme/__init__.py: libs/core/acme/util.py:                        | acme=libs/core |  | module libs/core/acme/util.py
past a package, its own directory alone                    | apps/web/main.py | from acme.util import helper     | util.py:helper src/util.py:helper libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | libs/core/acme/util.py helper 0.6
a module file                                              | apps/web/main.py | from one import helper           | libs/core/one.py:helper                                                    | one=libs/core  |  | libs/core/one.py helper 0.6
a plain module holds no submodule                          | apps/web/main.py | from one.util import helper      | libs/core/one.py: libs/core/one/util.py:helper                             | one=libs/core  |  | module-not-found
a name the module lacks                                    | apps/web/main.py | from acme.util import nope       | libs/core/acme/__init__.py: libs/core/acme/util.py:helper                  | acme=libs/core |  | name-not-exported
from a package of another project                          | apps/web/app/main.py | from acme.util import helper | apps/web/app/__init__.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | libs/core/acme/util.py helper 0.6
what the root holds stays                                  | apps/web/main.py | from acme.util import helper     | acme/util.py:helper libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | acme/util.py helper 0.6
what src holds stays                                       | apps/web/main.py | from acme.util import helper     | src/acme/util.py:helper libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | src/acme/util.py helper 0.6
what a sourceRoot holds stays                              | apps/web/main.py | from acme.util import helper     | lib/acme/util.py:helper libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core | lib | lib/acme/util.py helper 0.6
what the importing directory holds stays                   | apps/web/main.py | from acme.util import helper     | apps/web/acme/util.py:helper libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | apps/web/acme/util.py helper 0.6
a package of the root hides the project's                  | apps/web/main.py | from acme.util import helper     | acme/__init__.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | module-not-found
a module file of src too                                   | apps/web/main.py | from acme.util import helper     | src/acme.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper     | acme=libs/core |  | module-not-found
a package of a sourceRoot too                              | apps/web/main.py | from acme.util import helper     | lib/acme/__init__.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core | lib | module-not-found
a package of the importing directory too                   | apps/web/main.py | from acme.util import helper     | apps/web/acme/__init__.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | module-not-found
a package directory is not searched, so hides nothing      | apps/web/main.py | from acme.util import helper     | apps/web/__init__.py: apps/web/acme/__init__.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | libs/core/acme/util.py helper 0.6
a directory with no __init__ in the root hides nothing     | apps/web/main.py | from acme.util import helper     | acme/other.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper   | acme=libs/core |  | libs/core/acme/util.py helper 0.6
the importing file's own package is never another's        | libs/app/acme/main.py | from acme.util import helper | libs/app/acme/__init__.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper | acme=libs/core |  | module-not-found
a standard library name is the library's                   | apps/web/main.py | from logging import getLogger    | libs/core/logging/__init__.py:getLogger                                    | logging=libs/core |  | module-not-found
a name the library no longer has is the project's          | apps/web/main.py | from distutils import X          | libs/core/distutils/__init__.py:X                                          | distutils=libs/core |  | libs/core/distutils/__init__.py X 0.6
a relative import never searches the projects              | apps/web/main.py | from .acme import helper         | libs/core/acme/__init__.py:helper                                          | acme=libs/core |  | module-not-found
nor for a submodule                                        | apps/web/main.py | from .ns import one              | a/ns/one.py:f                                                              | ns=a           |  | module-not-found
two regular packages: none is picked                       | apps/web/main.py | from acme.util import helper     | a/acme/__init__.py: a/acme/util.py:helper b/acme/__init__.py:              | acme=a,b       |  | module-not-found
a regular package before a portion, whatever the order     | apps/web/main.py | from acme.util import helper     | a/acme/util.py:helper b/acme/__init__.py: b/acme/util.py:helper            | acme=a,b       |  | b/acme/util.py helper 0.6
and the portion never fills what it lacks                  | apps/web/main.py | from acme.util import helper     | a/acme/util.py:helper b/acme/__init__.py:                                  | acme=a,b       |  | module-not-found
a namespace package: its first portion                     | apps/web/main.py | from ns.one.m import f           | a/ns/one/m.py:f b/ns/two/m.py:f                                            | ns=a,b         |  | a/ns/one/m.py f 0.6
and its second                                             | apps/web/main.py | from ns.two.m import f           | a/ns/one/m.py:f b/ns/two/m.py:f                                            | ns=a,b         |  | b/ns/two/m.py f 0.6
one level down, the regular package again                  | apps/web/main.py | from ns.two.m import f           | a/ns/two/m.py:f b/ns/two/__init__.py: b/ns/two/m.py:f                      | ns=a,b         |  | b/ns/two/m.py f 0.6
one level down, two regular packages                       | apps/web/main.py | from ns.two.m import f           | a/ns/two/__init__.py: b/ns/two/__init__.py: b/ns/two/m.py:f                | ns=a,b         |  | module-not-found
the last segment in two portions                           | apps/web/main.py | from ns.m import f               | a/ns/m.py:f b/ns/m.py:f                                                    | ns=a,b         |  | module-not-found
a portion in the root and one in a project                 | apps/web/main.py | from ns.one import f             | ns/zero.py: a/ns/one.py:f                                                  | ns=a           |  | a/ns/one.py f 0.6
one level down, the root's package hides the project's     | apps/web/main.py | from ns.one.m import f           | ns/one/__init__.py: a/ns/one/m.py:f                                        | ns=a           |  | module-not-found
a namespace package's module by a from-import              | apps/web/main.py | from ns import one               | a/ns/one.py:f b/ns/two.py:                                                 | ns=a,b         |  | module a/ns/one.py
of a namespace directory inside a regular package          | apps/web/main.py | from acme.sub import m           | libs/core/acme/__init__.py: libs/core/acme/sub/m.py:                       | acme=libs/core |  | module libs/core/acme/sub/m.py
in two portions: none is picked                            | apps/web/main.py | from ns import one               | a/ns/one.py: b/ns/one.py:                                                  | ns=a,b         |  | module-not-found
the root's own portion is as before                        | apps/web/main.py | from ns import zero              | ns/zero.py: a/ns/one.py:                                                   | ns=a           |  | module-not-found
its own package's namespace directory is never another's   | libs/app/acme/main.py | from acme.sub import m      | libs/app/acme/__init__.py: libs/core/acme/__init__.py: libs/core/acme/sub/m.py: | acme=libs/core |  | module-not-found
a namespace package itself has no file                     | apps/web/main.py | import ns                        | a/ns/one.py:                                                               | ns=a           |  | module-not-found
a re-export hop                                            | apps/web/main.py | from x import helper             | x.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper            | acme=libs/core |  | libs/core/acme/util.py helper 0.6 | x.py: from acme.util import helper
a wildcard hop                                             | apps/web/main.py | from x import helper             | x.py: libs/core/acme/__init__.py: libs/core/acme/util.py:helper            | acme=libs/core |  | libs/core/acme/util.py helper 0.6 | x.py: from acme.util import *
a call of an imported name                                 | apps/web/main.py | from acme.util import helper; call helper | libs/core/acme/__init__.py: libs/core/acme/util.py:helper         | acme=libs/core |  | libs/core/acme/util.py helper 0.8
a dotted call                                              | apps/web/main.py | import acme.util; call acme.util.helper | libs/core/acme/__init__.py: libs/core/acme/util.py:helper           | acme=libs/core |  | libs/core/acme/util.py helper 0.8
a base                                                     | apps/web/main.py | from acme.util import Base; base Base | libs/core/acme/__init__.py: libs/core/acme/util.py:Base               | acme=libs/core |  | libs/core/acme/util.py Base 0.8
`);

describe('PythonPathResolver: the projects are searched last (decisions 488, 489)', () => {
  it.each(PROJECT_ROWS)(
    '%s',
    async (_what, file, specs, index, projects, sourceRoots, answer, bindings, alls) => {
      const projectPackages = new Map(
        projects.map((entry) => {
          const [name = '', roots = ''] = entry.split('=');
          return [name, roots.split(',').map(wsPath)] as const;
        }),
      );
      const options = { sourceRoots, projectPackages };
      const got = await answers(file, specs, index, options, [], bindings, alls);
      expect(got.at(-1)).toBe(expected(answer));
    },
  );

  it('the table holds every row it was written with', () => {
    expect(PROJECT_ROWS).toHaveLength(47);
  });
});

describe('PythonPathResolver: one site at a time', () => {
  it.each([
    ...IMPORT_ROWS,
    ...CALL_ROWS,
    ...BASE_ROWS,
    ...SCOPE_ROWS,
    ...REEXPORT_ROWS,
    ...BUILTIN_TYPE_ROWS,
    ...CLASS_SCOPE_ROWS,
    ...WILDCARD_ROWS,
    ...PRECISION_ROWS,
    ...BUILTIN_REACH_ROWS,
    ...ABSOLUTE_ROWS,
    ...NAMESPACE_ROWS,
    ...OWN_SUBMODULE_ROWS,
    ...WILDCARD_IMPORT_ROWS,
    ...FALLBACK_ROWS,
    ...DOTTED_ROWS,
    ...MODULE_ANSWER_ROWS,
  ])('%s', async (_what, file, specs, index, builtins, sourceRoots, answer, bindings, alls) => {
    const got = await answers(file, specs, index, { sourceRoots }, builtins, bindings, alls);
    expect(got.at(-1)).toBe(expected(answer));
  });

  // Decisions 347f Q1 A and 347j: every wildcard site of the batch counts, one after the call too, so
  // these read the call's own answer (the second site), not the last site's (the trailing import's).
  it.each([
    [
      'an inexact wildcard after the call counts',
      'app/core.py:run',
      'app/core.py: run',
      'wildcard',
    ],
    [
      'an exact wildcard after the call counts',
      'app/core.py:print',
      'app/core.py: print exact',
      'wildcard',
    ],
    [
      'between two exact wildcards without it',
      'app/core.py:run',
      'app/core.py: run exact',
      'builtin print',
    ],
  ] as const)("'wildcard': %s", async (_what, core, coreAll, answer) => {
    const specs = ['from util import *', 'call print !wildcard', 'from core import *'];
    const got = await answers(
      'app/main.py',
      specs,
      `app/util.py:helper ${core}`,
      { sourceRoots: [] },
      ['print'],
      '',
      `app/util.py: helper exact; ${coreAll}`,
    );
    expect(got[1]).toBe(expected(answer));
  });

  it('the tables hold every row they were written with', () => {
    const rows = [
      IMPORT_ROWS,
      CALL_ROWS,
      BASE_ROWS,
      SCOPE_ROWS,
      REEXPORT_ROWS,
      BUILTIN_TYPE_ROWS,
      CLASS_SCOPE_ROWS,
      WILDCARD_ROWS,
      PRECISION_ROWS,
      BUILTIN_REACH_ROWS,
      ABSOLUTE_ROWS,
      NAMESPACE_ROWS,
      OWN_SUBMODULE_ROWS,
      WILDCARD_IMPORT_ROWS,
      FALLBACK_ROWS,
      DOTTED_ROWS,
    ];
    expect(rows.map((t) => t.length)).toEqual([
      46, 21, 13, 17, 31, 12, 13, 36, 11, 33, 19, 8, 10, 21, 11, 69,
    ]);
  });
});

// Decisions 148, 155 (U6d.1b): an unresolved import answer names the module file it found, as the
// IMPORT's target_module. Written from python-path.ts's doc: the module the site's own binding (hop
// 0) found, or the submodule when that binding is a package's submodule; through a re-export, hop
// 0's module whatever the reason; none for a wildcard, a module not found at hop 0, a resolved
// answer, a site with no binding, and every call. Each answer reads `<reason, or status> <module>`,
// `-` when the answer has no `module` key.
// Sprint 93a (controller decisions 303, 305 B): a module found is answered resolved, target its own
// SYMBOL `<file>`/ (the MODULE's DEFINES), confidence 0.6. The site's own binding (hop 0) is the module
// the statement names (303 (a): `import a.b` is a/b.py though it binds a). At a re-export hop an
// unaliased dotted binding denotes its first part, an aliased one the named module (305 B; CPython
// binds `a` to sys.modules['a'] for `import a.b`). A binding of N in a package's __init__ beats its
// submodule N (CPython reads the attribute first). A call or base never lands on a module.
const MODULE_ANSWER_ROWS = table(`
an aliased dotted whole-module import              | app/main.py | import shapes.square as sq                 | app/shapes/__init__.py: app/shapes/square.py:          |  |  | module app/shapes/square.py
an unaliased dotted import: the module it names    | app/main.py | import shapes.square                       | app/shapes/__init__.py: app/shapes/square.py:          |  |  | module app/shapes/square.py
a three-part dotted import: the last part          | app/main.py | import shapes.square.edge                  | app/shapes/__init__.py: app/shapes/square/__init__.py: app/shapes/square/edge.py: |  |  | module app/shapes/square/edge.py
a module not in the graph: no target               | app/main.py | import os.path                             | app/util.py:                                           |  |  | module-not-found
hop: an unaliased dotted binding is its first part | main.py     | from app import a                          | app/__init__.py: a/__init__.py: a/b.py:                |  |  | module a/__init__.py      | app/__init__.py: import a.b
hop: three parts, still the first part             | main.py     | from app import a                          | app/__init__.py: a/__init__.py: a/b/__init__.py: a/b/c.py: |  |  | module a/__init__.py  | app/__init__.py: import a.b.c
hop: an aliased dotted binding is its module       | main.py     | from app import a                          | app/__init__.py: a/__init__.py: a/b.py:                |  |  | module a/b.py             | app/__init__.py: import a.b as a
hop: aliased under another name                    | main.py     | from app import ab                         | app/__init__.py: a/__init__.py: a/b.py:                |  |  | module a/b.py             | app/__init__.py: import a.b as ab
hop: a one-part binding is its module              | main.py     | from app import u                          | app/__init__.py: util.py:                              |  |  | module util.py            | app/__init__.py: import util as u
hop: a first part with no file is not found        | main.py     | from app import a                          | app/__init__.py: a/b.py:                               |  |  | module-not-found          | app/__init__.py: import a.b
hop: two hops, then the first part                 | main.py     | from app import a                          | app/__init__.py: app/mid.py: a/__init__.py: a/b.py:    |  |  | module a/__init__.py      | app/__init__.py: from .mid import a; app/mid.py: import a.b
binding wins: a def beats the submodule            | main.py     | from app import core                       | app/__init__.py:core app/core.py:                      |  |  | app/__init__.py core 0.6
binding wins: an import of another module          | main.py     | from app import core                       | app/__init__.py: app/core.py:                          |  |  | module-not-found          | app/__init__.py: import json as core
binding wins: an aliased from-import               | main.py     | from app import core                       | app/__init__.py: app/impl.py:thing app/core.py:        |  |  | app/impl.py thing 0.6     | app/__init__.py: from .impl import thing as core
binding wins: an aliased import of a found module  | main.py     | from app import core                       | app/__init__.py: app/core.py: app/other.py:            |  |  | module app/other.py       | app/__init__.py: from . import other as core
a call of a whole-module name: no edge             | app/main.py | import util; call util                     | app/util.py:helper                                     |  |  | no-definition
a call of a submodule name: no edge                | app/main.py | from shapes import square; call square     | app/shapes/__init__.py: app/shapes/square.py:area      |  |  | no-definition
a base naming a submodule: no edge                 | app/main.py | from shapes import square; base square     | app/shapes/__init__.py: app/shapes/square.py:area      |  |  | no-definition
a call of a module name in a METHOD: no edge       | app/main.py | in f: import util; in f: call util         | app/util.py:helper                                     |  |  | no-definition
a dotted call into a submodule still resolves      | app/main.py | from shapes import square; call square.area | app/shapes/__init__.py: app/shapes/square.py:area     |  |  | app/shapes/square.py area 0.8
a dotted call into a whole module still resolves   | app/main.py | import util; call util.helper              | app/util.py:helper                                     |  |  | app/util.py helper 0.8
a dotted call into an aliased module               | app/main.py | import shapes.square as sq; call sq.area   | app/shapes/__init__.py: app/shapes/square.py:area      |  |  | app/shapes/square.py area 0.8
r2 A4: a call of a module reached by a hop          | main.py     | from app import util; call util            | app/__init__.py: util.py:helper                        |  |  | no-definition             | app/__init__.py: import util
r2 A4: a dotted call ending on a module, by a hop   | main.py     | import app; call app.util                  | app/__init__.py: util.py:helper                        |  |  | module-binding            | app/__init__.py: import util
r2 A4: a dotted base ending on a module, by a hop   | main.py     | import app; base app.util                  | app/__init__.py: util.py:helper                        |  |  | module-binding            | app/__init__.py: import util
r2 A5: a dotted call through a module a hop found   | main.py     | from app import util; call util.helper     | app/__init__.py: util.py:helper                        |  |  | util.py helper 0.8        | app/__init__.py: import util
r2 B6: the first part is searched from the hop file | x/main.py   | from app import a                          | app/__init__.py: x/a/__init__.py: x/a/b.py:            |  |  | module-not-found          | app/__init__.py: import a.b
r2 B6: a package hop's own directory is not searched | x/main.py  | from app import a                          | app/__init__.py: app/a/__init__.py: a/__init__.py: a/b.py: |  |  | module a/__init__.py | app/__init__.py: import a.b
`);

const MODULE_ROWS = table(`
a whole module                                    | app/main.py | import util                    | app/util.py:helper                                     |  |  | resolved module app/util.py
a whole dotted module under src                   | app/main.py | import shapes.square           | src/shapes/square.py:                                  |  |  | resolved module src/shapes/square.py
a whole module in a METHOD                        | app/main.py | in f: import util              | app/util.py:helper                                     |  |  | resolved module app/util.py
a whole module not found                          | app/main.py | import util                    | app/main.py:                                           |  |  | module-not-found -
from . import a submodule: the submodule          | app/main.py | from . import util             | app/__init__.py: app/util.py:helper                    |  |  | resolved module app/util.py
a subpackage: its __init__                        | app/main.py | from shapes import square      | app/shapes/__init__.py: app/shapes/square/__init__.py: |  |  | resolved module app/shapes/square/__init__.py
a .pyi package's submodule                        | app/main.py | from shapes import square      | app/shapes/__init__.pyi: app/shapes/square.py:         |  |  | resolved module app/shapes/square.py
name-not-exported: the module                     | app/main.py | from util import helper        | app/util.py:other                                      |  |  | name-not-exported app/util.py
name-not-exported from a .pyi module              | app/main.py | from util import helper        | app/util.pyi:other                                     |  |  | name-not-exported app/util.pyi
a plain module has no submodules: the module      | app/main.py | from shapes import square      | app/shapes.py: app/shapes/square.py: app/square.py:    |  |  | name-not-exported app/shapes.py
relative name-not-exported                        | app/main.py | from .util import helper       | app/util.py:other                                      |  |  | name-not-exported app/util.py
relative module not found                         | app/main.py | from .gone import helper       | app/util.py:helper                                     |  |  | module-not-found -
from . import with no __init__: the sibling (163b)  | app/main.py | from . import util             | app/util.py:helper                                     |  |  | resolved module app/util.py
a wildcard, module found                          | app/main.py | from util import *             | app/util.py:helper                                     |  |  | wildcard -
no importBinding                                  | app/main.py | no binding                     | app/util.py:helper                                     |  |  | no-definition -
resolved: no module                               | app/main.py | from util import helper        | app/util.py:helper                                     |  |  | resolved -
resolved through a re-export: no module           | main.py     | from app import Engine         | app/__init__.py: app/core.py:Engine                    |  |  | resolved -                 | app/__init__.py: from .core import Engine
six hops: hop 0's module                          | main.py     | from a1 import X               | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X      |  |  | reexport-depth a1.py       | ${A6}; a6.py: from a7 import X
a cycle: hop 0's module                           | main.py     | from a import X                | a.py: b.py:                                            |  |  | reexport-depth a.py        | a.py: from b import X; b.py: from a import X
the next module not found: hop 0's module         | main.py     | from app import Engine         | app/__init__.py:                                       |  |  | module-not-found app/__init__.py | app/__init__.py: from .gone import Engine
the next module lacks the name: hop 0's module    | main.py     | from app import Engine         | app/__init__.py: app/core.py:Other                     |  |  | name-not-exported app/__init__.py | app/__init__.py: from .core import Engine
a whole-module re-export: hop 0's module          | main.py     | from app import util           | app/__init__.py: util.py:helper                        |  |  | resolved module util.py | app/__init__.py: import util
a package's own from-dot import: its submodule    | main.py     | from app import core           | app/__init__.py: app/core.py:Engine                    |  |  | resolved module app/core.py | app/__init__.py: from . import core
an aliased from-dot re-export: hop 0's module     | main.py     | from app import c              | app/__init__.py: app/core.py:Engine                    |  |  | resolved module app/core.py | app/__init__.py: from . import core as c
a non-literal __all__ wildcard: hop 0's module    | main.py     | from app import Engine         | app/__init__.py: app/core.py:Engine                    |  |  | name-not-exported app/__init__.py | app/__init__.py: from .core import *  | app/core.py: dynamic
a wildcard as a sixth hop: hop 0's module         | main.py     | from a1 import X               | a1.py: a2.py: a3.py: a4.py: a5.py: a6.py: a7.py:X      |  |  | reexport-depth a1.py       | ${A6}; a6.py: from a7 import *
a call never names a module                       | app/main.py | import util; call util         | app/util.py:helper                                     |  |  | no-definition -
a whole package: its __init__ (round two, review 4) | app/main.py | import shapes              | app/shapes/__init__.py: app/shapes.py:                 |  |  | resolved module app/shapes/__init__.py
a whole dotted package: its __init__              | app/main.py | import shapes.square           | app/shapes/square/__init__.py:                         |  |  | resolved module app/shapes/square/__init__.py
a whole .pyi module                               | app/main.py | import util                    | app/util.pyi:helper                                    |  |  | resolved module app/util.pyi
`);

// U6c.2d (decisions 163a, 163b, 135, 136): the module an unresolved import names under the new rules.
const PART_R_MODULE_ROWS = table(`
importlib/_abc.py import abc: the root's abc.py (163a)     | importlib/_abc.py | import abc        | importlib/__init__.py: importlib/abc.py: abc.py:           |  |  | resolved module abc.py
asyncio/events.py import subprocess: the root's (163a)     | asyncio/events.py | import subprocess | asyncio/__init__.py: asyncio/subprocess.py: subprocess.py: |  |  | resolved module subprocess.py
a package module naming itself: none found (163a)          | clients/openai.py | from openai import AsyncOpenAI | clients/__init__.py: clients/openai.py:       |  |  | module-not-found -               | clients/openai.py: from openai import AsyncOpenAI
a namespace sibling: a package beats a module (163b)       | ns/a.py     | from . import b      | ns/b/__init__.py: ns/b.py:  |  |  | resolved module ns/b/__init__.py
a namespace sibling .pyi                                   | ns/a.py     | from . import b      | ns/b.pyi:                   |  |  | resolved module ns/b.pyi
a namespace sibling from two dots: the parent's            | ns/sub/c.py | from .. import b     | ns/b.py: ns/sub/b.py:       |  |  | resolved module ns/b.py
a namespace sibling at the root                            | app/main.py | from .. import util  | util.py:                    |  |  | resolved module util.py
a namespace from-dot re-export: hop 0's module             | main.py     | from ns.m import b   | ns/m.py: ns/b.py:           |  |  | resolved module ns/b.py           | ns/m.py: from . import b
an earlier binding that fails: hop 0's module (135)        | main.py     | from app import core | app/__init__.py: app/core.py:            |  |  | module-not-found app/__init__.py | app/__init__.py: from .gone import core; app/__init__.py: from . import core
an earlier aliased from-dot import: hop 0's module (135)   | main.py     | from app import c    | app/__init__.py: app/core.py: app/c.py:  |  |  | resolved module app/core.py   | app/__init__.py: from . import core as c; app/__init__.py: from . import c
a wildcard's import-bound module: hop 0's module (136)     | main.py     | from app import util   | app/__init__.py: app/core.py: util.py: |  |  | resolved module util.py   | app/__init__.py: from .core import *; app/core.py: import util
a wildcard's failing import: hop 0's module (136)          | main.py     | from app import Engine | app/__init__.py: app/core.py:          |  |  | module-not-found app/__init__.py | app/__init__.py: from .core import *; app/core.py: from .gone import Engine
an earlier binding of another name: the submodule (r2, 135) | main.py   | from app import core | app/__init__.py: app/impl.py:other app/core.py: |  |  | resolved module app/core.py | app/__init__.py: from .impl import other; app/__init__.py: from . import core
an earlier wildcard lacking N: the submodule (r2, 135)    | main.py     | from app import core | app/__init__.py: app/impl.py:other app/core.py: |  |  | resolved module app/core.py | app/__init__.py: from .impl import *; app/__init__.py: from . import core
a namespace sibling: .py beats __init__.pyi (r2, 163b)    | ns/a.py     | from . import b      | ns/b.py: ns/b/__init__.pyi: |  |  | resolved module ns/b.py
`);

// Decision 278 Q3: a call or base answer names no module, whatever its reason.
// Sprint 93a: a resolved module answer carries no module; a hop that finds no first part is
// module-not-found carrying hop 0's module (decisions 148, 155).
const MODULE_ANSWER_MODULE_ROWS = table(`
a resolved module answer carries no module       | app/main.py | import shapes.square as sq | app/shapes/__init__.py: app/shapes/square.py: |  |  | resolved module app/shapes/square.py
a hop to a first part with no file: hop 0's module | main.py   | from app import a          | app/__init__.py: a/b.py:                      |  |  | module-not-found app/__init__.py | app/__init__.py: import a.b
a hop to the first part                          | main.py     | from app import a          | app/__init__.py: a/__init__.py: a/b.py:       |  |  | resolved module a/__init__.py    | app/__init__.py: import a.b
`);

const DOTTED_MODULE_ROWS = table(`
a resolved dotted call                    | app/main.py | import util; call util.helper              | app/util.py:helper                                   |  |  | resolved -
the module lacks the name                 | app/main.py | import util; call util.missing             | app/util.py:helper                                   |  |  | name-not-exported -
the module is not in the graph            | app/main.py | import os; call os.getcwd                  | app/main.py:                                         |  |  | module-not-found -
the last part is a submodule              | app/main.py | import shapes; call shapes.square          | app/shapes/__init__.py: app/shapes/square.py:        |  |  | module-binding -
a base whose module lacks the name        | app/main.py | import shapes; base shapes.Shape           | app/shapes.py:Other                                  |  |  | name-not-exported -
a re-export that fails at its next module | app/main.py | import app; call app.Engine                | app/__init__.py:                                     |  |  | module-not-found - | app/__init__.py: from .gone import Engine
`);

/** Decision 303: a resolved module answer reads `resolved module <file>` and carries no module. */
const moduleOf = (r: Resolution): string =>
  r.status === 'resolved' &&
  r.target?.filePath !== undefined &&
  r.target.fqn === moduleFqn(r.target.filePath) &&
  !Object.hasOwn(r, 'module')
    ? `resolved module ${r.target.filePath}`
    : `${r.reason ?? r.status} ${Object.hasOwn(r, 'module') ? String(r.module) : '-'}`;

describe('PythonPathResolver: the module an unresolved import found (decisions 148, 155)', () => {
  it.each([
    ...MODULE_ROWS,
    ...PART_R_MODULE_ROWS,
    ...DOTTED_MODULE_ROWS,
    ...MODULE_ANSWER_MODULE_ROWS,
  ])('%s', async (_what, file, specs, index, builtins, sourceRoots, answer, bindings, alls) => {
    const resolver = new PythonPathResolver({ sourceRoots });
    const definitions = lookup(index, builtins, bindings, alls);
    await resolver.open({ rootPath: '/ws', definitions });
    const { resolutions } = await resolver.resolve(wsPath(file), sites(file, specs));
    expect(resolutions.map(moduleOf).at(-1)).toBe(answer);
  });

  it('the table holds every row it was written with', () => {
    expect([MODULE_ROWS.length, PART_R_MODULE_ROWS.length, DOTTED_MODULE_ROWS.length]).toEqual([
      30, 15, 6,
    ]);
  });
});

const state = (s: string) => ({ resolverId: 'python-path', state: s, restarts: 0 });

describe("PythonPathResolver: the 'wildcard' carrier reads exactDunderAll (decision 347f Q3 B)", () => {
  const specs = ['from util import *', 'from core import *', 'call print !wildcard'];
  const index = 'app/util.py:helper app/core.py:run';

  it("'certain' on a call with no name parts: no-definition, never a SYMBOL of an empty name", async () => {
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath: '/ws', definitions: lookup('', ['print'], '', '') });
    const [site] = sites('app/main.py', ['call print !certain']);
    if (site === undefined) throw new Error('no site');
    const { resolutions } = await resolver.resolve(wsPath('app/main.py'), [
      { ...site, nameParts: [] },
    ]);
    expect(resolutions.map(summary)).toEqual([expected('no-definition')]);
  });

  it('asks exactDunderAll of every wildcard module, so the watch can record the read', async () => {
    const asked: string[] = [];
    const base = lookup(index, ['print'], '', 'app/util.py: helper exact; app/core.py: run exact');
    const spy: DefinitionLookup = {
      ...base,
      exactDunderAll: (file) => {
        asked.push(file);
        return base.exactDunderAll?.(file);
      },
    };
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath: '/ws', definitions: spy });
    const { resolutions } = await resolver.resolve(
      wsPath('app/main.py'),
      sites('app/main.py', specs),
    );
    expect(resolutions.map(summary).at(-1)).toBe(expected('builtin print'));
    expect(asked.toSorted()).toEqual(['app/core.py', 'app/util.py']);
  });

  it('a lookup without exactDunderAll: no __all__ is exact, so unresolved wildcard', async () => {
    const full = lookup(index, ['print'], '', 'app/util.py: helper exact; app/core.py: run exact');
    const lean: DefinitionLookup = {
      symbolAt: (f, row, column) => full.symbolAt(f, row, column),
      symbolNamed: (f, n) => full.symbolNamed(f, n),
      hasSymbol: (f) => full.hasSymbol(f),
      isIndexed: (f) => full.isIndexed(f),
      importBindings: (f) => full.importBindings(f),
      dunderAll: (f) => full.dunderAll(f),
    };
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath: '/ws', definitions: lean });
    const { resolutions } = await resolver.resolve(
      wsPath('app/main.py'),
      sites('app/main.py', specs),
    );
    expect(resolutions.map(summary).at(-1)).toBe(expected('wildcard'));
  });

  it('the answer is exact: external, reason builtin, the SYMBOL, confidence 1; else unresolved wildcard, confidence 0', async () => {
    const resolver = new PythonPathResolver();
    await resolver.open({
      rootPath: '/ws',
      definitions: lookup('app/util.py:helper', ['print'], '', 'app/util.py: helper exact'),
    });
    const { resolutions } = await resolver.resolve(
      wsPath('app/main.py'),
      sites('app/main.py', ['from util import *', 'call print !wildcard', 'call print !certain']),
    );
    expect(resolutions.slice(1)).toStrictEqual([
      {
        refId: 'call1',
        status: 'external',
        target: { fqn: builtinFqn('print') },
        resolvedBy: 'python-path',
        confidence: 1,
        reason: 'builtin',
      },
      {
        refId: 'call2',
        status: 'external',
        target: { fqn: builtinFqn('print') },
        resolvedBy: 'python-path',
        confidence: 1,
        reason: 'builtin',
      },
    ]);
    const inexact = new PythonPathResolver();
    await inexact.open({
      rootPath: '/ws',
      definitions: lookup('app/util.py:helper', ['print'], '', 'app/util.py: helper'),
    });
    const second = await inexact.resolve(
      wsPath('app/main.py'),
      sites('app/main.py', ['from util import *', 'call print !wildcard']),
    );
    expect(second.resolutions[1]).toStrictEqual({
      refId: 'call1',
      status: 'unresolved',
      resolvedBy: 'python-path',
      confidence: 0,
      reason: 'wildcard',
    });
  });
});

describe('PythonPathResolver: lifecycle and batch shape', () => {
  const MAIN = 'app/main.py';
  const MIXED = sites(MAIN, [
    'call helper',
    'receiver g',
    'from util import helper',
    'call print !certain',
    'call run',
  ]);
  const ws = {
    rootPath: '/ws',
    definitions: lookup('app/util.py:helper app/main.py:run', ['print']),
  };

  it('declares python-path, syntactic, .py, call, import and base, headless, no file cap', () => {
    const r = new PythonPathResolver();
    expect([r.id, r.precision]).toEqual(['python-path', 'syntactic']);
    expect(r.capabilities).toStrictEqual({
      extensions: ['.py'],
      kinds: ['call', 'import', 'base', 'reference', 'type'],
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

  // Reworked for controller decision 205: python-path never looks at a file not ending `.py`, so it
  // answers `no-resolver` (INV-14), which never replaces a later link's answer (INV-9, decision 127).
  it.each(['app/main.pyi', 'app/main.ts', 'app/main.tsx', 'app/main.py.bak'])(
    '%s is not .py: every site no-resolver',
    async (file) => {
      expect(
        await answers(
          file,
          ['call run', 'from util import helper'],
          'app/util.py:helper app/main.pyi:run',
        ),
      ).toEqual([expected('no-resolver'), expected('no-resolver')]);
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
      importBindings: (f) => lookup(index).importBindings(f),
      dunderAll: (f) => lookup(index).dunderAll(f),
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

// ── Sprint 93b (controller decision 315): a fallback def is not the call's only target (a); a
// package's submodule after a rebinding (b). Expected values from decision 315 and C-RESOLVE's
// python-path rules, written by hand. ──

/** `<file>:<name>` -> the fqn the lookup's fallbackNamed answers (a def or class it passed over). */
async function fallbackAnswers(
  specs: readonly string[],
  index: string,
  fallbacks: Readonly<Record<string, string>>,
  bindings = '',
): Promise<{ got: string[]; asked: string[] }> {
  const asked: string[] = [];
  const base = lookup(index, [], bindings);
  const definitions: DefinitionLookup = {
    ...base,
    fallbackNamed: (file, name) => {
      asked.push(`${file}:${name}`);
      return fallbacks[`${file}:${name}`];
    },
  };
  const resolver = new PythonPathResolver();
  await resolver.open({ rootPath: '/ws', definitions });
  const { resolutions } = await resolver.resolve(wsPath('main.py'), sites('main.py', specs));
  return { got: resolutions.map(summary), asked };
}

const FALLBACK_F = { 'main.py:f': fqn('main.py', 'f') };
const ambiguousTo = (target: string, file = 'main.py') => `ambiguous - ${target} ${file} 0.5`;

describe('PythonPathResolver: a call of a name the try import left unbound and a fallback def binds (decision 315 a)', () => {
  it.each([
    [
      'a call in a METHOD, the $root try import not in the graph: ambiguous to the fallback def',
      ['from _c import f', 'in m: call f'],
      '',
      FALLBACK_F,
      ambiguousTo(fqn('main.py', 'f')),
    ],
    [
      'a call at $root: the same',
      ['from _c import f', 'call f'],
      '',
      FALLBACK_F,
      ambiguousTo(fqn('main.py', 'f')),
    ],
    [
      'a fallback class: ambiguous to the class',
      ['from _c import Box', 'in m: call Box'],
      '',
      { 'main.py:Box': '`main.py`/Box#' },
      ambiguousTo('`main.py`/Box#'),
    ],
    [
      'the try import resolves in the workspace: that target, as today',
      ['from fast import f', 'in m: call f'],
      'fast.py:f',
      FALLBACK_F,
      expected('fast.py f 0.8'),
    ],
    [
      'the try import is a module the workspace holds: no-definition, as today (a module binds no call)',
      ['import fast as f', 'in m: call f'],
      'fast.py:',
      FALLBACK_F,
      expected('no-definition'),
    ],
    [
      'no fallback def or class (an assignment, or none): no-definition, as today',
      ['from _c import f', 'in m: call f'],
      '',
      {},
      expected('no-definition'),
    ],
    [
      "a METHOD's own unresolved import of the name: no-definition (the module-level fallback is not its binding)",
      ['in m: from _c import f', 'in m: call f'],
      '',
      FALLBACK_F,
      expected('no-definition'),
    ],
    [
      'a base naming the fallback class: no-definition, as today (an ambiguous base writes nothing)',
      ['from _c import Box', 'base Box'],
      '',
      { 'main.py:Box': '`main.py`/Box#' },
      expected('no-definition'),
    ],
    [
      'a dotted call through the name: receiver-unknown, as today',
      ['from _c import f', 'in m: call f.go'],
      '',
      FALLBACK_F,
      expected('receiver-unknown'),
    ],
    [
      'a boundLocally call: no-definition, as today',
      ['from _c import f', 'in m: call f !local'],
      '',
      FALLBACK_F,
      expected('no-definition'),
    ],
    // Round two (reviews A2, B1): the try import's module is in the workspace but lacks the name; the
    // import is not resolved (name-not-exported), so decision 315's "did not resolve" holds.
    [
      "the try import's module lacks the name: ambiguous to the fallback",
      ['from fast import f', 'in m: call f'],
      'fast.py:g',
      FALLBACK_F,
      ambiguousTo(fqn('main.py', 'f')),
    ],
    // Round two (review A4): a from-import that resolves to a submodule binds no call; it resolved,
    // so the fallback is not the answer.
    [
      'the try import resolves to a submodule: no-definition, as today',
      ['from pkg import sub', 'in m: call sub'],
      'pkg/__init__.py: pkg/sub.py:',
      { 'main.py:sub': fqn('main.py', 'sub') },
      expected('no-definition'),
    ],
    // Round two (review A5): symbolNamed answering wins (rule 2) before the $root binding is read.
    [
      'symbolNamed answers the name: rule 2, never the fallback',
      ['from _c import f', 'in m: call f'],
      'main.py:f',
      FALLBACK_F,
      expected('main.py f 0.9'),
    ],
    // Post-implementation (sabotage #7): a METHOD's own resolved import of the name is not the $root
    // try import; the call in another METHOD still reads the $root import, which did not resolve.
    [
      "another METHOD's resolved import of the name leaves the $root try import unresolved: ambiguous",
      ['from _c import f', 'in g: from fast import f', 'in m: call f'],
      'fast.py:f',
      FALLBACK_F,
      ambiguousTo(fqn('main.py', 'f')),
    ],
  ] as const)('%s', async (_what, specs, index, fallbacks, answer) => {
    const { got } = await fallbackAnswers(specs, index, fallbacks);
    expect(got.at(-1)).toBe(answer);
  });

  it('the try import itself keeps its answer: module-not-found, never the fallback', async () => {
    const { got } = await fallbackAnswers(['from _c import f', 'in m: call f'], '', FALLBACK_F);
    expect(got[0]).toBe(expected('module-not-found'));
  });

  it('asks the lookup (fallbackNamed, the file and the name), so the watch can record the read', async () => {
    const { asked } = await fallbackAnswers(['from _c import f', 'in m: call f'], '', FALLBACK_F);
    expect(asked).toContain('main.py:f');
  });

  it('a lookup without fallbackNamed: no-definition, as today', async () => {
    const resolver = new PythonPathResolver();
    await resolver.open({ rootPath: '/ws', definitions: lookup('') });
    const { resolutions } = await resolver.resolve(
      wsPath('main.py'),
      sites('main.py', ['from _c import f', 'in m: call f']),
    );
    expect(resolutions.map(summary).at(-1)).toBe(expected('no-definition'));
  });
});

// Decision 315 b: several import sites binding H go on when every one denotes the same module file
// (an unaliased whole-module import: its first part's module; an aliased one: its module; a
// from-import: its resolved module SYMBOL's file); step (4) is unchanged.
const REBIND_INDEX =
  'a/__init__.py: a/b.py:f pkg/__init__.py: c/__init__.py: x/__init__.py: x/y.py:f';
const REBIND_ROWS = table(`
b: import a.b, then from pkg import a: one package a     | main.py | import a.b; from pkg import a; in m: call a.b.f        | ${REBIND_INDEX} |  |  | a/b.py f 0.8     | pkg/__init__.py: import a.b
b: the other order                                     | main.py | from pkg import a; import a.b; in m: call a.b.f        | ${REBIND_INDEX} |  |  | a/b.py f 0.8     | pkg/__init__.py: import a.b
b: an aliased import of a itself: the same module      | main.py | import a.b; import a as a; in m: call a.b.f            | ${REBIND_INDEX} |  |  | a/b.py f 0.8     | pkg/__init__.py: import a.b
b: in a METHOD's own imports                           | main.py | in m: import a.b; in m: from pkg import a; in m: call a.b.f | ${REBIND_INDEX} |  |  | a/b.py f 0.8 | pkg/__init__.py: import a.b
b: no import of a.b in this file: refused              | main.py | from pkg import a; in m: call a.b.f                    | ${REBIND_INDEX} |  |  | receiver-unknown | pkg/__init__.py: import a.b
b: pkg's a is another package: refused                 | main.py | import a.b; from pkg import a; in m: call a.b.f        | ${REBIND_INDEX} |  |  | receiver-unknown | pkg/__init__.py: import c as a
b: an aliased import of another module: refused        | main.py | import a.b; import x.y as a; in m: call a.b.f          | ${REBIND_INDEX} |  |  | receiver-unknown
b: pkg binds a to a function: refused                  | main.py | import a.b; from pkg import a; in m: call a.b.f        | a/__init__.py: a/b.py:f pkg/__init__.py:a |  |  | receiver-unknown
b: one binder not found: refused                       | main.py | import a.b; from nowhere import a; in m: call a.b.f    | ${REBIND_INDEX} |  |  | receiver-unknown
b: (r2 A3) import a.b as a names a/b.py, not a: refused | main.py | import a.b; import a.b as a; in m: call a.b.f          | ${REBIND_INDEX} |  |  | receiver-unknown | pkg/__init__.py: import a.b
b: (r2 B2) unaliased whole-module imports of a module not in the graph: as today | main.py | import a; import a.b; in m: call a.b.f | pkg/__init__.py: |  |  | module-not-found
b: (r2 B3) pkg's a is a function of a/__init__.py itself: refused | main.py | import a.b; from pkg import a; in m: call a.b.f | a/__init__.py:a a/b.py:f pkg/__init__.py: |  |  | receiver-unknown | pkg/__init__.py: from a import a
b: (post #18) no binder denotes a module (import a.b, a not in the graph; from x import a not found): refused | main.py | import a.b; from x import a; in m: call a.b.f | pkg/__init__.py: |  |  | receiver-unknown
b: (post #20) a from-import's own module read at hop 0: a chain of four re-exports, then import a.b at the depth limit | main.py | import a.b; from a1 import a; in m: call a.b.f | ${REBIND_INDEX} a1.py: a2.py: a3.py: a4.py: a5.py: |  |  | a/b.py f 0.8 | a1.py: from a2 import a; a2.py: from a3 import a; a3.py: from a4 import a; a4.py: from a5 import a; a5.py: import a.b
`);

describe('PythonPathResolver: a dotted call after a rebinding to the same package (decision 315 b)', () => {
  it.each(REBIND_ROWS)(
    '%s',
    async (_what, file, specs, index, builtins, sourceRoots, answer, bindings) => {
      const got = await answers(file, specs, index, { sourceRoots }, builtins, bindings);
      expect(got.at(-1)).toBe(expected(answer));
    },
  );

  it('the table holds every row it was written with', () => {
    expect(REBIND_ROWS).toHaveLength(14);
  });
});
