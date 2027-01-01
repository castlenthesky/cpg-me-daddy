import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { declares, defines, extracted, node, seal } from '../test/files';
import type { PropertyValue } from '@cpg/extract';
import type { DefinitionLookup } from './contract';
import { createDefinitionLookup } from './lookup';

// pkg/shapes.py, 0-based rows:
//  0 import os
//  1 class Square:
//  2     side = 1
//  3     def area(self):
//  4         return self.side ** 2
//  5 def area(x):
//  6     return x
//  7 LIMIT = 3
//  8 if True:
//  9     def late(): pass
// 10 def LIMIT(): pass
const SHAPES = wsPath('pkg/shapes.py');
const id = (rest: string) => `file:pkg/shapes.py:${rest}`;
const fqn = (rest: string) => `\`pkg/shapes.py\`/${rest}`;
const MODULE = id('MODULE:$root');

const shapes = extracted(SHAPES, {
  nodes: [
    node('MODULE', MODULE, SHAPES, [0, 0, 11, 0], { name: 'pkg.shapes', status: 'ready' }),
    node('IMPORT', id('IMPORT:$root:0'), SHAPES, [0, 0, 0, 9], {
      source_text: 'os',
      status: 'ready',
    }),
    node(
      'TYPE_DECL',
      id('TYPE_DECL:Square'),
      SHAPES,
      [1, 0, 4, 29],
      { name: 'Square' },
      [1, 6, 1, 12],
    ),
    node('MEMBER', id('MEMBER:Square.side'), SHAPES, [2, 4, 2, 12], { name: 'side' }, [2, 4, 2, 8]),
    node(
      'METHOD',
      id('METHOD:Square.area'),
      SHAPES,
      [3, 4, 4, 29],
      { name: 'area' },
      [3, 8, 3, 12],
    ),
    node('METHOD', id('METHOD:area'), SHAPES, [5, 0, 6, 12], { name: 'area' }, [5, 4, 5, 8]),
    node('MEMBER', id('MEMBER:LIMIT'), SHAPES, [7, 0, 7, 9], { name: 'LIMIT' }, [7, 0, 7, 5]),
    node('METHOD', id('METHOD:late'), SHAPES, [9, 4, 9, 20], { name: 'late' }, [9, 8, 9, 12]),
    node('METHOD', id('METHOD:LIMIT'), SHAPES, [10, 0, 10, 17], { name: 'LIMIT' }, [10, 4, 10, 9]),
  ],
  symbols: [
    fqn(''),
    fqn('Square#'),
    fqn('Square#side.'),
    fqn('Square#area().'),
    fqn('area().'),
    fqn('LIMIT.'),
    fqn('late().'),
    fqn('LIMIT().'),
  ],
  edges: [
    defines('MODULE', MODULE, fqn('')),
    declares('MODULE', MODULE, 'IMPORT', id('IMPORT:$root:0')),
    declares('MODULE', MODULE, 'TYPE_DECL', id('TYPE_DECL:Square')),
    defines('TYPE_DECL', id('TYPE_DECL:Square'), fqn('Square#')),
    declares('TYPE_DECL', id('TYPE_DECL:Square'), 'MEMBER', id('MEMBER:Square.side')),
    defines('MEMBER', id('MEMBER:Square.side'), fqn('Square#side.')),
    declares('TYPE_DECL', id('TYPE_DECL:Square'), 'METHOD', id('METHOD:Square.area')),
    defines('METHOD', id('METHOD:Square.area'), fqn('Square#area().')),
    declares('MODULE', MODULE, 'METHOD', id('METHOD:area')),
    defines('METHOD', id('METHOD:area'), fqn('area().')),
    declares('MODULE', MODULE, 'MEMBER', id('MEMBER:LIMIT')),
    defines('MEMBER', id('MEMBER:LIMIT'), fqn('LIMIT.')),
    declares('MODULE', MODULE, 'METHOD', id('METHOD:late')),
    defines('METHOD', id('METHOD:late'), fqn('late().')),
    declares('MODULE', MODULE, 'METHOD', id('METHOD:LIMIT')),
    defines('METHOD', id('METHOD:LIMIT'), fqn('LIMIT().')),
  ],
});

// util.py: 0 def helper():  1     pass
const UTIL = wsPath('util.py');
const PRINT = 'site:python-stdlib`print().';
const util = extracted(UTIL, {
  nodes: [
    node('MODULE', 'file:util.py:MODULE:$root', UTIL, [0, 0, 2, 0], { name: 'util' }),
    node(
      'METHOD',
      'file:util.py:METHOD:helper',
      UTIL,
      [0, 0, 1, 8],
      { name: 'helper' },
      [0, 4, 0, 10],
    ),
  ],
  symbols: ['`util.py`/', '`util.py`/helper().'],
  builtins: [PRINT],
  edges: [
    defines('MODULE', 'file:util.py:MODULE:$root', '`util.py`/'),
    declares('MODULE', 'file:util.py:MODULE:$root', 'METHOD', 'file:util.py:METHOD:helper'),
    defines('METHOD', 'file:util.py:METHOD:helper', '`util.py`/helper().'),
  ],
});

// odd.py: shapes the extractor does not produce, legal by type, for the rules' edges. f's name token
// sits inside m's tighter range; m, p and q have no name token (no point, decision 193); g, h and j
// share a name token and name three fqns (round two: three, so clearing a collision cannot leave the
// third); r and r:1 share a name token and name one fqn; k has a name token and a name but defines
// nothing.
const ODD = wsPath('odd.py');
const odd = extracted(ODD, {
  nodes: [
    node('MODULE', 'file:odd.py:MODULE:$root', ODD, [0, 0, 10, 0], { name: 'odd' }),
    node('METHOD', 'file:odd.py:METHOD:f', ODD, [0, 0, 3, 0], { name: 'f' }, [1, 2, 1, 6]),
    node('MEMBER', 'file:odd.py:MEMBER:m', ODD, [1, 0, 1, 8], { name: 'm' }),
    node('MEMBER', 'file:odd.py:MEMBER:p', ODD, [3, 0, 3, 10], { name: 'p' }),
    node('MEMBER', 'file:odd.py:MEMBER:q', ODD, [3, 4, 3, 12], { name: 'q' }),
    node('METHOD', 'file:odd.py:METHOD:g', ODD, [5, 0, 6, 0], { name: 'g' }, [5, 4, 5, 5]),
    node('METHOD', 'file:odd.py:METHOD:h', ODD, [5, 0, 6, 0], { name: 'h' }, [5, 4, 5, 5]),
    node('METHOD', 'file:odd.py:METHOD:j', ODD, [5, 0, 6, 0], { name: 'j' }, [5, 4, 5, 5]),
    node('METHOD', 'file:odd.py:METHOD:r', ODD, [7, 0, 7, 9], { name: 'r' }, [7, 4, 7, 5]),
    node('METHOD', 'file:odd.py:METHOD:r:1', ODD, [7, 0, 7, 9], { name: 'r' }, [7, 4, 7, 5]),
    node('METHOD', 'file:odd.py:METHOD:k', ODD, [8, 0, 9, 0], { name: 'k' }, [8, 4, 8, 5]),
  ],
  symbols: [
    '`odd.py`/',
    '`odd.py`/f().',
    '`odd.py`/m.',
    '`odd.py`/p.',
    '`odd.py`/q.',
    '`odd.py`/g().',
  ],
  edges: [
    defines('MODULE', 'file:odd.py:MODULE:$root', '`odd.py`/'),
    defines('METHOD', 'file:odd.py:METHOD:f', '`odd.py`/f().'),
    defines('MEMBER', 'file:odd.py:MEMBER:m', '`odd.py`/m.'),
    defines('MEMBER', 'file:odd.py:MEMBER:p', '`odd.py`/p.'),
    defines('MEMBER', 'file:odd.py:MEMBER:q', '`odd.py`/q.'),
    defines('METHOD', 'file:odd.py:METHOD:g', '`odd.py`/g().'),
    defines('METHOD', 'file:odd.py:METHOD:h', '`odd.py`/h().'),
    defines('METHOD', 'file:odd.py:METHOD:j', '`odd.py`/j().'),
    defines('METHOD', 'file:odd.py:METHOD:r', '`odd.py`/r().'),
    defines('METHOD', 'file:odd.py:METHOD:r:1', '`odd.py`/r().'),
    declares('MODULE', 'file:odd.py:MODULE:$root', 'METHOD', 'file:odd.py:METHOD:k'),
  ],
});

// first.py: 0 X = 1. X's name token starts at 0:0, the MODULE's point (decision 193): a checker
// answer there (pyright lands `import first` at an empty range at 0:0) names two fqns.
const FIRST = wsPath('first.py');
const first = extracted(FIRST, {
  nodes: [
    node('MODULE', 'file:first.py:MODULE:$root', FIRST, [0, 0, 1, 0], { name: 'first' }),
    node('MEMBER', 'file:first.py:MEMBER:X', FIRST, [0, 0, 0, 5], { name: 'X' }, [0, 0, 0, 1]),
  ],
  symbols: ['`first.py`/', '`first.py`/X.'],
  edges: [
    defines('MODULE', 'file:first.py:MODULE:$root', '`first.py`/'),
    declares('MODULE', 'file:first.py:MODULE:$root', 'MEMBER', 'file:first.py:MEMBER:X'),
    defines('MEMBER', 'file:first.py:MEMBER:X', '`first.py`/X.'),
  ],
});

// wide.py (sabotage gap, sprint 78a mutant #11): points whose row and column digits run together the
// same way, 1:23 and 12:3, and 2:11 beside an empty 21:1, so a point is its row AND its column.
const WIDE = wsPath('wide.py');
const wide = extracted(WIDE, {
  nodes: [
    node('MODULE', 'file:wide.py:MODULE:$root', WIDE, [0, 0, 13, 0], { name: 'wide' }),
    node('METHOD', 'file:wide.py:METHOD:a', WIDE, [1, 19, 1, 30], { name: 'a' }, [1, 23, 1, 24]),
    node('METHOD', 'file:wide.py:METHOD:b', WIDE, [12, 0, 12, 10], { name: 'b' }, [12, 3, 12, 4]),
    node('METHOD', 'file:wide.py:METHOD:c', WIDE, [2, 7, 2, 20], { name: 'c' }, [2, 11, 2, 12]),
  ],
  symbols: ['`wide.py`/', '`wide.py`/a().', '`wide.py`/b().', '`wide.py`/c().'],
  edges: [
    defines('MODULE', 'file:wide.py:MODULE:$root', '`wide.py`/'),
    defines('METHOD', 'file:wide.py:METHOD:a', '`wide.py`/a().'),
    defines('METHOD', 'file:wide.py:METHOD:b', '`wide.py`/b().'),
    defines('METHOD', 'file:wide.py:METHOD:c', '`wide.py`/c().'),
  ],
});

const SET = seal(util, shapes, odd, first, wide);
let built: DefinitionLookup | undefined;
/** Built on first use, so a failure lands in each test rather than at file load. */
function lookup(): DefinitionLookup {
  built ??= createDefinitionLookup(SET);
  return built;
}

// Controller decision 193 (C-RESOLVE amendment, BMO-156): symbolAt is EXACT. A definer's point is its
// nameRange's start; a MODULE, which has no name token, has 0:0; any other definer without a nameRange
// has none. The answer is the one fqn the definers at that point name; none, or two, is undefined. No
// enclosing range answers any more: a checker landing on a parameter, a loop target or a statement
// keyword maps to nothing rather than to the definition around it (owner decision 188).
describe('createDefinitionLookup: symbolAt (exact name-token start)', () => {
  it.each([
    ['a METHOD name token', 3, 8, fqn('Square#area().')],
    ['a TYPE_DECL name token', 1, 6, fqn('Square#')],
    ['a class MEMBER name token', 2, 4, fqn('Square#side.')],
    ['a module MEMBER name token at column 0', 7, 0, fqn('LIMIT.')],
    ['a def inside a module-level if', 9, 8, fqn('late().')],
    ['a def named as an earlier MEMBER: its own token', 10, 4, fqn('LIMIT().')],
    ['the MODULE at 0:0', 0, 0, fqn('')],
  ] as const)('pkg/shapes.py, at %s: that fqn', (_name, row, column, expected) => {
    expect(lookup().symbolAt(SHAPES, row, column)).toBe(expected);
  });

  it.each([
    ['inside a method body (the METHOD encloses it)', 4, 15],
    ['inside a name token, past its start', 3, 9],
    ['a name token end column (exclusive, and no start)', 5, 8],
    ['inside a MEMBER name token', 2, 5],
    ['a class statement start (the `class` keyword)', 1, 0],
    ['a def statement start (the `def` keyword)', 5, 0],
    ["a MEMBER's value, inside its statement", 7, 8],
    ['an import statement (only the MODULE encloses it)', 0, 7],
    ['a name token column on another row', 4, 8],
    ['a name token row at another column', 3, 2],
    ['past every range of the file', 11, 0],
  ] as const)('pkg/shapes.py, at %s: undefined', (_name, row, column) => {
    expect(lookup().symbolAt(SHAPES, row, column)).toBeUndefined();
  });

  it('an unindexed file: undefined, even at 0:0', () => {
    expect(lookup().symbolAt(wsPath('nope.py'), 0, 0)).toBeUndefined();
  });

  it('answers from the file asked, never another at the same position', () => {
    expect(lookup().symbolAt(UTIL, 0, 4)).toBe('`util.py`/helper().');
    expect(lookup().symbolAt(SHAPES, 0, 4)).toBeUndefined();
    expect(lookup().symbolAt(UTIL, 0, 0)).toBe('`util.py`/');
    expect(lookup().symbolAt(SHAPES, 3, 8)).toBe(fqn('Square#area().'));
    expect(lookup().symbolAt(UTIL, 3, 8)).toBeUndefined();
  });

  it("a name token inside another definer's range is that token's; the range answers nothing", () => {
    expect(lookup().symbolAt(ODD, 1, 2)).toBe('`odd.py`/f().');
    expect(lookup().symbolAt(ODD, 1, 3)).toBeUndefined();
    expect(lookup().symbolAt(ODD, 1, 5)).toBeUndefined();
  });

  it('a definer with no name token, other than the MODULE, has no point: not its range start, not 0:0', () => {
    expect(lookup().symbolAt(ODD, 1, 0)).toBeUndefined();
    expect(lookup().symbolAt(ODD, 3, 0)).toBeUndefined();
    expect(lookup().symbolAt(ODD, 3, 4)).toBeUndefined();
    expect(lookup().symbolAt(ODD, 3, 5)).toBeUndefined();
    expect(lookup().symbolAt(ODD, 0, 0)).toBe('`odd.py`/');
  });

  it('three definers at one point naming three fqns: undefined, never the first or the last in node order', () => {
    expect(lookup().symbolAt(ODD, 5, 4)).toBeUndefined();
    expect(lookup().symbolAt(ODD, 5, 1)).toBeUndefined();
  });

  it('two definers at one point naming one fqn: that fqn', () => {
    expect(lookup().symbolAt(ODD, 7, 4)).toBe('`odd.py`/r().');
  });

  it("a name token at 0:0 shares the MODULE's point: undefined, neither the MEMBER nor the MODULE", () => {
    expect(lookup().symbolAt(FIRST, 0, 0)).toBeUndefined();
    expect(lookup().symbolAt(FIRST, 0, 1)).toBeUndefined();
  });

  it('a node that defines nothing is no candidate, even at its name token', () => {
    expect(lookup().symbolAt(ODD, 8, 4)).toBeUndefined();
  });

  it('a point is its row and its column: 1:23 and 12:3 are two points, and 21:1 is not 2:11', () => {
    expect(lookup().symbolAt(WIDE, 1, 23)).toBe('`wide.py`/a().');
    expect(lookup().symbolAt(WIDE, 12, 3)).toBe('`wide.py`/b().');
    expect(lookup().symbolAt(WIDE, 2, 11)).toBe('`wide.py`/c().');
    expect(lookup().symbolAt(WIDE, 21, 1)).toBeUndefined();
  });
});

describe('createDefinitionLookup: symbolNamed', () => {
  it.each([
    ['a module-level def, not the class method of that name', 'area', fqn('area().')],
    ['a class', 'Square', fqn('Square#')],
    ['a def inside a module-level if', 'late', fqn('late().')],
    ['a later module-level binding replaces an earlier one', 'LIMIT', fqn('LIMIT().')],
  ] as const)('pkg/shapes.py: %s', (_name, name, expected) => {
    expect(lookup().symbolNamed(SHAPES, name)).toBe(expected);
  });

  it.each([
    ['a class member is not module-level', SHAPES, 'side'],
    ['an import binding mints no symbol', SHAPES, 'os'],
    ['an unknown name', SHAPES, 'missing'],
    ['a name defined in another file', UTIL, 'area'],
    ['a module-level declaration that defines nothing', ODD, 'k'],
    ['an unindexed file', wsPath('nope.py'), 'helper'],
  ] as const)('undefined: %s', (_name, path, name) => {
    expect(lookup().symbolNamed(path, name)).toBeUndefined();
  });

  it('finds a name in its own file', () => {
    expect(lookup().symbolNamed(UTIL, 'helper')).toBe('`util.py`/helper().');
  });
});

describe('createDefinitionLookup: hasSymbol and isIndexed', () => {
  it('hasSymbol reads every file symbols channel, builtins included', () => {
    expect(lookup().hasSymbol(fqn('area().'))).toBe(true);
    expect(lookup().hasSymbol('`util.py`/helper().')).toBe(true);
    expect(lookup().hasSymbol(PRINT)).toBe(true);
  });

  it('hasSymbol: a DEFINES target alone is no symbol, and an invented fqn is none', () => {
    expect(lookup().hasSymbol('`odd.py`/h().')).toBe(false);
    expect(lookup().hasSymbol(fqn('ghost().'))).toBe(false);
  });

  it('isIndexed: exactly the paths of the set', () => {
    expect([SHAPES, UTIL, ODD].map((p) => lookup().isIndexed(p))).toEqual([true, true, true]);
    const others = ['pkg', 'pkg/shapes', 'other.py', 'pkg/util.py'].map(wsPath);
    expect(others.map((p) => lookup().isIndexed(p))).toEqual([false, false, false, false]);
  });
});

// ── importBindings (controller decision 130): a file's module-level import bindings ──

// pkg/__init__.py, 0-based rows (ordinals as the extractor counts them; 9 and 10 sort the other way
// by id, so source order must come from the file, not the set's id order):
//  0 from .core import Engine          IMPORT:$root:9, the MODULE's
//  1 import os, sys as s               IMPORT:$root:10, the MODULE's, two sites
//  2 try:
//  3     from .fast import speed       IMPORT:$root:11, the MODULE's (a compound block is no scope)
//  4 except ImportError: pass
//  5 class K:
//  6     from .k import kk             IMPORT:$root:12, the class's
//  7 def f():
//  8     from .m import mm             IMPORT:f:0, the METHOD's
//  9     f()                           CALL:f:0
// 10 from .everything import *         IMPORT:$root:13, the MODULE's
// 11 (an IMPORT the MODULE declares whose site has no importBinding: not legal output, legal by type)
const PKG = wsPath('pkg/__init__.py');
const pid = (rest: string) => `file:pkg/__init__.py:${rest}`;
const PKG_MODULE = pid('MODULE:$root');
const importSite = (
  importId: string,
  k: number,
  row: number,
  scope: string,
  binding?: { module: string; relativeDepth: number; imported?: string; local: string },
) => ({
  id: `${pid(importId)}#${String(k)}`,
  nodeId: pid(importId),
  filePath: PKG,
  kind: 'import' as const,
  scope,
  position: { row, column: 4 },
  nameParts: [binding?.imported ?? binding?.module ?? ''],
  ...(binding === undefined ? {} : { importBinding: binding }),
});
const ENGINE = { module: 'core', relativeDepth: 1, imported: 'Engine', local: 'Engine' };
const OS = { module: 'os', relativeDepth: 0, local: 'os' };
const SYS = { module: 'sys', relativeDepth: 0, local: 's' };
const SPEED = { module: 'fast', relativeDepth: 1, imported: 'speed', local: 'speed' };
const KK = { module: 'k', relativeDepth: 1, imported: 'kk', local: 'kk' };
const MM = { module: 'm', relativeDepth: 1, imported: 'mm', local: 'mm' };
const STAR = { module: 'everything', relativeDepth: 1, imported: '*', local: '*' };
const imp = (n: string, row: number) =>
  node('IMPORT', pid(n), PKG, [row, 0, row, 20], { source_text: '', status: 'ready' });
const pkg = extracted(PKG, {
  nodes: [
    node('MODULE', PKG_MODULE, PKG, [0, 0, 12, 0], { name: 'pkg' }),
    imp('IMPORT:$root:9', 0),
    imp('IMPORT:$root:10', 1),
    imp('IMPORT:$root:11', 3),
    node('TYPE_DECL', pid('TYPE_DECL:K'), PKG, [5, 0, 6, 25], { name: 'K' }),
    imp('IMPORT:$root:12', 6),
    node('METHOD', pid('METHOD:f'), PKG, [7, 0, 9, 7], { name: 'f' }, [7, 4, 7, 5]),
    imp('IMPORT:f:0', 8),
    node('CALL', pid('CALL:f:0'), PKG, [9, 4, 9, 7], { callee_name: 'f' }),
    imp('IMPORT:$root:13', 10),
    imp('IMPORT:$root:14', 11),
  ],
  symbols: ['`pkg/__init__.py`/'],
  edges: [
    defines('MODULE', PKG_MODULE, '`pkg/__init__.py`/'),
    declares('MODULE', PKG_MODULE, 'IMPORT', pid('IMPORT:$root:9')),
    declares('MODULE', PKG_MODULE, 'IMPORT', pid('IMPORT:$root:10')),
    declares('MODULE', PKG_MODULE, 'IMPORT', pid('IMPORT:$root:11')),
    declares('MODULE', PKG_MODULE, 'TYPE_DECL', pid('TYPE_DECL:K')),
    declares('TYPE_DECL', pid('TYPE_DECL:K'), 'IMPORT', pid('IMPORT:$root:12')),
    declares('MODULE', PKG_MODULE, 'METHOD', pid('METHOD:f')),
    declares('METHOD', pid('METHOD:f'), 'IMPORT', pid('IMPORT:f:0')),
    declares('MODULE', PKG_MODULE, 'IMPORT', pid('IMPORT:$root:13')),
    declares('MODULE', PKG_MODULE, 'IMPORT', pid('IMPORT:$root:14')),
  ],
  refSites: [
    importSite('IMPORT:$root:9', 0, 0, '$root', ENGINE),
    importSite('IMPORT:$root:10', 0, 1, '$root', OS),
    importSite('IMPORT:$root:10', 1, 1, '$root', SYS),
    importSite('IMPORT:$root:11', 0, 3, '$root', SPEED),
    importSite('IMPORT:$root:12', 0, 6, '$root', KK),
    importSite('IMPORT:f:0', 0, 8, pid('METHOD:f'), MM),
    {
      id: pid('CALL:f:0'),
      nodeId: pid('CALL:f:0'),
      filePath: PKG,
      kind: 'call',
      scope: pid('METHOD:f'),
      position: { row: 9, column: 4 },
      nameParts: ['f'],
    },
    importSite('IMPORT:$root:13', 0, 10, '$root', STAR),
    importSite('IMPORT:$root:14', 0, 11, '$root'),
  ],
});

describe('createDefinitionLookup: importBindings (decision 130)', () => {
  const both = createDefinitionLookup(seal(util, pkg));

  it("is the bindings of the MODULE's own imports, compound blocks included, in source order", () => {
    // Not the class's import, not the METHOD's, not the call; the binding-less site adds nothing.
    expect(both.importBindings(PKG)).toStrictEqual([ENGINE, OS, SYS, SPEED, STAR]);
  });

  it('is empty for a file with no import site, a declared IMPORT with no site, and a path not held', () => {
    // pkg/shapes.py's MODULE declares IMPORT:$root:0, but it has no ref site.
    expect(
      [UTIL, SHAPES, wsPath('pkg/core.py')].map((p) => lookup().importBindings(p)),
    ).toStrictEqual([[], [], []]);
    expect(both.importBindings(wsPath('pkg'))).toStrictEqual([]);
  });

  it('takes nothing from another file: each file answers only its own', () => {
    expect([both.importBindings(UTIL), both.importBindings(PKG).length]).toStrictEqual([[], 5]);
  });
});

// Decision 134: hand-built `__all__` MEMBERs, as Pass A writes them (a literal one carries
// all_names), in node order. api.py:
//  0 __all__ = ['a']              MEMBER:__all__     the MODULE's
//  1 __all__ = ['b', 'c']         MEMBER:__all__:1   the MODULE's, the last of them
//  2 class K:
//  3     __all__ = ['k']          MEMBER:K.__all__   the class's, last in node order
// dyn.py: a literal __all__, then a non-literal one (no all_names). lit.py: the other way round.
// odd.py: an all_names that is not a list of names (not legal output, legal by type).
// cls.py: a class-level __all__ alone.
const allFile = (
  path: string,
  members: readonly (readonly [string, 'MODULE' | 'TYPE_DECL', PropertyValue | undefined])[],
) => {
  const file = wsPath(path);
  const at = (rest: string) => `file:${path}:${rest}`;
  const module = at('MODULE:$root');
  const nodes = [node('MODULE', module, file, [0, 0, 9, 0], { name: path.replace('.py', '') })];
  const edges = [defines('MODULE', module, `\`${path}\`/`)];
  const symbols = [`\`${path}\`/`];
  if (members.some(([, owner]) => owner === 'TYPE_DECL')) {
    nodes.push(node('TYPE_DECL', at('TYPE_DECL:K'), file, [2, 0, 3, 19], { name: 'K' }));
    edges.push(declares('MODULE', module, 'TYPE_DECL', at('TYPE_DECL:K')));
  }
  for (const [row, [memberId, owner, names]] of members.entries()) {
    const sym = `\`${path}\`/${owner === 'MODULE' ? '' : 'K#'}__all__.`;
    nodes.push(
      node('MEMBER', at(memberId), file, [row, 0, row, 16], {
        name: '__all__',
        ...(names === undefined ? {} : { all_names: names }),
      }),
    );
    edges.push(
      owner === 'MODULE'
        ? declares('MODULE', module, 'MEMBER', at(memberId))
        : declares('TYPE_DECL', at('TYPE_DECL:K'), 'MEMBER', at(memberId)),
      defines('MEMBER', at(memberId), sym),
    );
    symbols.push(sym);
  }
  return extracted(path, { nodes, symbols: [...new Set(symbols)], edges });
};

const ALL_SET = seal(
  util,
  allFile('api.py', [
    ['MEMBER:__all__', 'MODULE', ['a']],
    ['MEMBER:__all__:1', 'MODULE', ['b', 'c']],
    ['MEMBER:K.__all__', 'TYPE_DECL', ['k']],
  ]),
  allFile('dyn.py', [
    ['MEMBER:__all__', 'MODULE', ['x']],
    ['MEMBER:__all__:1', 'MODULE', undefined],
  ]),
  allFile('lit.py', [
    ['MEMBER:__all__', 'MODULE', undefined],
    ['MEMBER:__all__:1', 'MODULE', ['y']],
  ]),
  allFile('odd.py', [['MEMBER:__all__', 'MODULE', 'a']]),
  allFile('cls.py', [['MEMBER:K.__all__', 'TYPE_DECL', ['k']]]),
  // r2 (review 4): an empty literal; a module-level def named __all__ (no MEMBER) is none.
  allFile('empty.py', [['MEMBER:__all__', 'MODULE', []]]),
  extracted(wsPath('fn.py'), {
    nodes: [
      node('MODULE', 'file:fn.py:MODULE:$root', wsPath('fn.py'), [0, 0, 2, 0], { name: 'fn' }),
      node(
        'METHOD',
        'file:fn.py:METHOD:__all__',
        wsPath('fn.py'),
        [0, 0, 1, 8],
        { name: '__all__' },
        [0, 4, 0, 11],
      ),
    ],
    symbols: ['`fn.py`/', '`fn.py`/__all__().'],
    edges: [
      defines('MODULE', 'file:fn.py:MODULE:$root', '`fn.py`/'),
      declares('MODULE', 'file:fn.py:MODULE:$root', 'METHOD', 'file:fn.py:METHOD:__all__'),
      defines('METHOD', 'file:fn.py:METHOD:__all__', '`fn.py`/__all__().'),
    ],
  }),
);

describe('createDefinitionLookup: dunderAll (decision 134)', () => {
  const all = createDefinitionLookup(ALL_SET);

  it("is the last module-level __all__ MEMBER's all_names: never an earlier one, never a class's", () => {
    expect(all.dunderAll(wsPath('api.py'))).toStrictEqual(['b', 'c']);
    expect(all.dunderAll(wsPath('lit.py'))).toStrictEqual(['y']);
    // r2 (review 4): an empty literal is a list, not null.
    expect(all.dunderAll(wsPath('empty.py'))).toStrictEqual([]);
  });

  it('is null when that MEMBER has no all_names (not a literal), or one that is not a list of names', () => {
    expect([all.dunderAll(wsPath('dyn.py')), all.dunderAll(wsPath('odd.py'))]).toStrictEqual([
      null,
      null,
    ]);
  });

  it('is undefined with no module-level __all__ (a class-level one aside), and for a path not held', () => {
    expect(
      [wsPath('cls.py'), wsPath('fn.py'), UTIL, wsPath('gone.py')].map((p) => all.dunderAll(p)),
    ).toStrictEqual([undefined, undefined, undefined, undefined]);
    // pkg/shapes.py has module-level MEMBERs, none named __all__.
    expect(lookup().dunderAll(SHAPES)).toBeUndefined();
  });
});

// ── import fallbacks (controller decision 166): the try body's import answers ──

// fb.py, 0-based rows (the marks as the extractor sets them; rows 6-18 are shapes it does not
// produce, legal by type, for the rules' edges):
//  0 try:
//  1     from gettext import gettext as _, ngettext  IMPORT:$root:0 #0 _, #1 ngettext
//  2     from _zoneinfo import ZoneInfo               IMPORT:$root:1 #0 ZoneInfo
//  3 except ImportError:
//  4     def _(m): pass                               METHOD:_, import_fallback
//  5     from ._zoneinfo import ZoneInfo, extra       IMPORT:$root:2 #0 ZoneInfo (importFallback), #1 extra
//  6 def LIMIT(): pass                                METHOD:LIMIT
//  7 LIMIT = 1                                        MEMBER:LIMIT, import_fallback (later, yet passed over)
//  8 only = None                                      MEMBER:only, import_fallback (nothing else binds only)
//  9 twice = None                                     MEMBER:twice, import_fallback
// 10 from .t import twice                             IMPORT:$root:3 #0 twice (importFallback)
// 11 def f():
// 12     from .local import solo                      IMPORT:f:0 #0 solo, the METHOD's
// 13 solo = None                                      MEMBER:solo, import_fallback
// 14 from .s import solo                              IMPORT:$root:4 #0 solo (importFallback)
// 15 class K:
// 16     from .k import kk                            IMPORT:$root:5 #0 kk, the class's
// 17 kk = None                                        MEMBER:kk, import_fallback
// 18 def ngettext(): pass                             METHOD:ngettext, import_fallback
// 19 from .slow import late                           IMPORT:$root:6 #0 late (importFallback; r2: before
// 20 from .fast import late                           IMPORT:$root:7 #0 late    the unmarked site)
const FB = wsPath('fb.py');
const fbId = (rest: string) => `file:fb.py:${rest}`;
const fbFqn = (rest: string) => `\`fb.py\`/${rest}`;
const FB_MODULE = fbId('MODULE:$root');
const FALLBACK = { import_fallback: true } as const;
/** [id, label, declaring container id, name, row, fallback, fqn] */
const FB_DEFINERS = [
  ['METHOD:_', 'METHOD', FB_MODULE, '_', 4, true, '_().'],
  ['METHOD:LIMIT', 'METHOD', FB_MODULE, 'LIMIT', 6, false, 'LIMIT().'],
  ['MEMBER:LIMIT', 'MEMBER', FB_MODULE, 'LIMIT', 7, true, 'LIMIT.'],
  ['MEMBER:only', 'MEMBER', FB_MODULE, 'only', 8, true, 'only.'],
  ['MEMBER:twice', 'MEMBER', FB_MODULE, 'twice', 9, true, 'twice.'],
  ['METHOD:f', 'METHOD', FB_MODULE, 'f', 11, false, 'f().'],
  ['MEMBER:solo', 'MEMBER', FB_MODULE, 'solo', 13, true, 'solo.'],
  ['TYPE_DECL:K', 'TYPE_DECL', FB_MODULE, 'K', 15, false, 'K#'],
  ['MEMBER:kk', 'MEMBER', FB_MODULE, 'kk', 17, true, 'kk.'],
  ['METHOD:ngettext', 'METHOD', FB_MODULE, 'ngettext', 18, true, 'ngettext().'],
] as const;
const from = (module: string, imported: string, relativeDepth = 1, local = imported) => ({
  module,
  relativeDepth,
  imported,
  local,
});
/** [IMPORT id, row, declaring container id, bindings with their importFallback] */
const FB_IMPORTS = [
  [
    'IMPORT:$root:0',
    1,
    FB_MODULE,
    [
      [from('gettext', 'gettext', 0, '_'), false],
      [from('gettext', 'ngettext', 0), false],
    ],
  ],
  ['IMPORT:$root:1', 2, FB_MODULE, [[from('_zoneinfo', 'ZoneInfo', 0), false]]],
  [
    'IMPORT:$root:2',
    5,
    FB_MODULE,
    [
      [from('_zoneinfo', 'ZoneInfo'), true],
      [from('_zoneinfo', 'extra'), false],
    ],
  ],
  ['IMPORT:$root:3', 10, FB_MODULE, [[from('t', 'twice'), true]]],
  ['IMPORT:f:0', 12, fbId('METHOD:f'), [[from('local', 'solo'), false]]],
  ['IMPORT:$root:4', 14, FB_MODULE, [[from('s', 'solo'), true]]],
  ['IMPORT:$root:5', 16, fbId('TYPE_DECL:K'), [[from('k', 'kk'), false]]],
  ['IMPORT:$root:6', 19, FB_MODULE, [[from('slow', 'late'), true]]],
  ['IMPORT:$root:7', 20, FB_MODULE, [[from('fast', 'late'), false]]],
] as const;
const labelOf = (container: string) =>
  container.includes(':METHOD:')
    ? 'METHOD'
    : container.includes(':TYPE_DECL:')
      ? 'TYPE_DECL'
      : 'MODULE';
const fb = extracted(FB, {
  nodes: [
    node('MODULE', FB_MODULE, FB, [0, 0, 21, 0], { name: 'fb' }),
    ...FB_DEFINERS.map(([rest, label, , name, row, fallback]) =>
      node(label, fbId(rest), FB, [row, 0, row, 20], { name, ...(fallback ? FALLBACK : {}) }),
    ),
    ...FB_IMPORTS.map(([rest, row, , bindings]) =>
      node('IMPORT', fbId(rest), FB, [row, 4, row, 40], {
        source_text: '',
        status: 'ready',
        ...(bindings.some(([, fallback]) => fallback) ? FALLBACK : {}),
      }),
    ),
  ],
  symbols: [fbFqn(''), ...FB_DEFINERS.map(([, , , , , , f]) => fbFqn(f))],
  edges: [
    defines('MODULE', FB_MODULE, fbFqn('')),
    ...FB_DEFINERS.flatMap(([rest, label, container, , , , f]) => [
      declares('MODULE', container, label, fbId(rest)),
      defines(label, fbId(rest), fbFqn(f)),
    ]),
    ...FB_IMPORTS.map(([rest, , container]) =>
      declares(labelOf(container), container, 'IMPORT', fbId(rest)),
    ),
  ],
  refSites: FB_IMPORTS.flatMap(([rest, row, container, bindings]) =>
    bindings.map(([binding, fallback], k) => ({
      id: `${fbId(rest)}#${String(k)}`,
      nodeId: fbId(rest),
      filePath: FB,
      kind: 'import' as const,
      scope: container === FB_MODULE ? '$root' : container,
      position: { row, column: 4 },
      nameParts: [binding.imported],
      importBinding: binding,
      ...(fallback ? { importFallback: true as const } : {}),
    })),
  ),
});

describe('createDefinitionLookup: import fallbacks (decision 166)', () => {
  const fallbacks = createDefinitionLookup(seal(fb));

  it.each([
    ['a fallback def, when an unmarked module-level import site binds its name', '_', undefined],
    ['the same for a second name of that import', 'ngettext', undefined],
    [
      'a fallback MEMBER after an unmarked def of its name: the def, though earlier',
      'LIMIT',
      fbFqn('LIMIT().'),
    ],
    ['a fallback MEMBER that nothing else binds', 'only', fbFqn('only.')],
    [
      'a fallback MEMBER whose only other binding is a fallback import site',
      'twice',
      fbFqn('twice.'),
    ],
    [
      "a fallback MEMBER whose unmarked import is a METHOD's, not module-level",
      'solo',
      fbFqn('solo.'),
    ],
    ["a fallback MEMBER whose unmarked import is a class's, not module-level", 'kk', fbFqn('kk.')],
  ] as const)('symbolNamed: %s', (_what, name, expected) => {
    expect(fallbacks.symbolNamed(FB, name)).toBe(expected);
  });

  it('importBindings: a fallback site is left out only when an unmarked module-level site binds its local; order kept', () => {
    expect(
      fallbacks.importBindings(FB).map((b) => `${b.module}:${b.imported ?? ''}:${b.local}`),
    ).toEqual([
      'gettext:gettext:_',
      'gettext:ngettext:ngettext',
      '_zoneinfo:ZoneInfo:ZoneInfo', // row 2; row 5's ZoneInfo is left out
      '_zoneinfo:extra:extra', // row 5's unmarked second name stays
      't:twice:twice', // marked, but no unmarked site binds twice
      's:solo:solo', // marked; the unmarked solo is the METHOD's
      'fast:late:late', // r2 (review 8): the marked late is left out though the unmarked one is later
    ]);
  });
});

// Controller decision 205: moduleExports and definerExported, over hand-built files as Pass A and B
// would write them (a TypeScript file's definers carry `exported`, a MEMBER none: stop-list d).
// web/api.ts, 0-based rows:
//  0 export function f() {}              METHOD:f       exported true
//  1 function g() {}                     METHOD:g       exported false
//  2 export class C {}                   TYPE_DECL:C    exported true
//  3 class C {}   (a later C)            TYPE_DECL:C2   exported false
//  4 export const m = 1;                 MEMBER:m       no exported
//  5 class K { method() {} }             TYPE_DECL:K    exported false; METHOD:K.method exported true
//  6 export { x } from './x';            IMPORT:$root:0, its site's binding a re-export
//  7 import { fb } from './y';           IMPORT:$root:1, an unmarked module-level binding of fb
//  8 a fallback definer of fb            METHOD:fb      exported true, import_fallback
//  9 a fallback definer nothing else binds  METHOD:only exported false, import_fallback
// 10 a definer whose exported is no boolean   METHOD:odd exported 'yes'
// 11 export function n() {}              METHOD:n       exported true
// 12 n = 1   (a later module-level n)    MEMBER:n       no exported
// 13 let p = 1                           MEMBER:p       no exported
// 14 export function p() {}              METHOD:p       exported true
// Round two (review F7, F8, F11):
// 15 export class D {}                   TYPE_DECL:D    exported true, defining D#
// 16 class D {}   (a later D)            TYPE_DECL:D:1  exported false, defining the same D#
// 17 export function q() {}              METHOD:q       exported true
// 18 a fallback definer of q             METHOD:q:1     exported false, import_fallback
// 19 a module-level node with a name and no DEFINES edge   METHOD:nodef exported true
const API = wsPath('web/api.ts');
const aid = (rest: string) => `file:web/api.ts:${rest}`;
const afqn = (rest: string) => `\`web/api.ts\`/${rest}`;
const API_MODULE = aid('MODULE:$root');
const TABLE = {
  entries: [
    { name: 'f', local: 'f' },
    { name: 'C', local: 'C' },
    { name: 'm', local: 'm' },
    { name: 'default' },
  ],
  complete: false,
};
const X_REEXPORT = { module: './x', relativeDepth: 0, imported: 'x', local: 'x', reexport: true };
const FB_IMPORT = { module: './y', relativeDepth: 0, imported: 'fb', local: 'fb' };
const apiSite = (importId: string, row: number, binding: typeof FB_IMPORT) => ({
  id: `${aid(importId)}#0`,
  nodeId: aid(importId),
  filePath: API,
  kind: 'import' as const,
  scope: '$root',
  position: { row, column: 9 },
  nameParts: [binding.imported],
  importBinding: binding,
});
const definer = (
  label: 'METHOD' | 'TYPE_DECL' | 'MEMBER',
  name: string,
  rowAt: number,
  fqnRest: string,
  properties: Readonly<Record<string, PropertyValue>>,
  idRest = `${label}:${name}`,
) => ({
  node: node(label, aid(idRest), API, [rowAt, 0, rowAt, 20], { name, ...properties }, [
    rowAt,
    9,
    rowAt,
    9 + name.length,
  ]),
  fqn: afqn(fqnRest),
  id: aid(idRest),
  label,
});
const API_DEFINERS = [
  definer('METHOD', 'f', 0, 'f().', { exported: true }),
  definer('METHOD', 'g', 1, 'g().', { exported: false }),
  definer('TYPE_DECL', 'C', 2, 'C#', { exported: true }),
  definer('TYPE_DECL', 'C', 3, 'C2#', { exported: false }, 'TYPE_DECL:C2'),
  definer('MEMBER', 'm', 4, 'm.', {}),
  definer('TYPE_DECL', 'K', 5, 'K#', { exported: false }),
  definer('METHOD', 'fb', 8, 'fb().', { exported: true, import_fallback: true }),
  definer('METHOD', 'only', 9, 'only().', { exported: false, import_fallback: true }),
  definer('METHOD', 'odd', 10, 'odd().', { exported: 'yes' }),
  definer('METHOD', 'n', 11, 'n().', { exported: true }),
  definer('MEMBER', 'n', 12, 'n.', {}, 'MEMBER:n'),
  definer('MEMBER', 'p', 13, 'p.', {}),
  definer('METHOD', 'p', 14, 'p().', { exported: true }),
  definer('TYPE_DECL', 'D', 15, 'D#', { exported: true }),
  definer('TYPE_DECL', 'D', 16, 'D#', { exported: false }, 'TYPE_DECL:D:1'),
  definer('METHOD', 'q', 17, 'q().', { exported: true }),
  definer('METHOD', 'q', 18, 'q1().', { exported: false, import_fallback: true }, 'METHOD:q:1'),
];
const NO_DEFINES = node('METHOD', aid('METHOD:nodef'), API, [19, 0, 19, 20], {
  name: 'nodef',
  exported: true,
});
const classMethod = definer(
  'METHOD',
  'method',
  5,
  'K#method().',
  { exported: true },
  'METHOD:K.method',
);
const api = {
  ...extracted(API, {
    nodes: [
      node('MODULE', API_MODULE, API, [0, 0, 20, 0], { name: 'web/api' }),
      ...API_DEFINERS.slice(0, 6).map((d) => d.node),
      classMethod.node,
      node('IMPORT', aid('IMPORT:$root:0'), API, [6, 0, 6, 24], { source_text: './x' }),
      node('IMPORT', aid('IMPORT:$root:1'), API, [7, 0, 7, 25], { source_text: './y' }),
      ...API_DEFINERS.slice(6).map((d) => d.node),
      NO_DEFINES,
    ],
    symbols: [afqn(''), ...API_DEFINERS.map((d) => d.fqn), classMethod.fqn],
    edges: [
      defines('MODULE', API_MODULE, afqn('')),
      ...API_DEFINERS.flatMap((d) => [
        declares('MODULE', API_MODULE, d.label, d.id),
        defines(d.label, d.id, d.fqn),
      ]),
      declares('TYPE_DECL', aid('TYPE_DECL:K'), 'METHOD', classMethod.id),
      defines('METHOD', classMethod.id, classMethod.fqn),
      declares('MODULE', API_MODULE, 'IMPORT', aid('IMPORT:$root:0')),
      declares('MODULE', API_MODULE, 'IMPORT', aid('IMPORT:$root:1')),
      declares('MODULE', API_MODULE, 'METHOD', aid('METHOD:nodef')),
    ],
    refSites: [apiSite('IMPORT:$root:0', 6, X_REEXPORT), apiSite('IMPORT:$root:1', 7, FB_IMPORT)],
  }),
  exports: TABLE,
};
// web/other.ts: `function f() {}`, no export table.
const OTHER = wsPath('web/other.ts');
const other = extracted(OTHER, {
  nodes: [
    node('MODULE', 'file:web/other.ts:MODULE:$root', OTHER, [0, 0, 1, 0], { name: 'web/other' }),
    node(
      'METHOD',
      'file:web/other.ts:METHOD:f',
      OTHER,
      [0, 0, 0, 15],
      { name: 'f', exported: false },
      [0, 9, 0, 10],
    ),
  ],
  symbols: ['`web/other.ts`/', '`web/other.ts`/f().'],
  edges: [
    defines('MODULE', 'file:web/other.ts:MODULE:$root', '`web/other.ts`/'),
    declares('MODULE', 'file:web/other.ts:MODULE:$root', 'METHOD', 'file:web/other.ts:METHOD:f'),
    defines('METHOD', 'file:web/other.ts:METHOD:f', '`web/other.ts`/f().'),
  ],
});

/** The lookup's moduleExports; a missing member fails the test rather than answering undefined. */
function exportsOf(over: DefinitionLookup, path: Parameters<DefinitionLookup['isIndexed']>[0]) {
  if (over.moduleExports === undefined) throw new Error('moduleExports is missing');
  return over.moduleExports(path);
}
/** The lookup's definerExported; a missing member fails the test rather than answering undefined. */
function exportedOf(
  over: DefinitionLookup,
  path: Parameters<DefinitionLookup['isIndexed']>[0],
  name: string,
) {
  if (over.definerExported === undefined) throw new Error('definerExported is missing');
  return over.definerExported(path, name);
}

describe('createDefinitionLookup: moduleExports (decision 205)', () => {
  const both = createDefinitionLookup(seal(api, other));

  it("is the file's own exports, the same object", () => {
    expect(exportsOf(both, API)).toBe(TABLE);
  });

  it('is undefined for a file with no exports, and for a path not held', () => {
    expect([exportsOf(both, OTHER), exportsOf(both, wsPath('web/nope.ts'))]).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe('createDefinitionLookup: definerExported (decision 205)', () => {
  const both = createDefinitionLookup(seal(api, other));

  it.each([
    ['an exported function', 'f', true],
    ['a function not exported', 'g', false],
    ['two classes of one name: the later one, as symbolNamed picks', 'C', false],
    ['a fallback definer nothing else binds', 'only', false],
    ['a later METHOD after a MEMBER of its name: the METHOD', 'p', true],
    // Round two (review F7, F11).
    ['two classes of one name defining one fqn: the later node, never by fqn', 'D', false],
    ['a fallback definer after an unmarked definer of its name: the unmarked one', 'q', true],
  ] as const)('%s', (_what, name, expected) => {
    expect(exportedOf(both, API, name)).toBe(expected);
    // The definer is the one symbolNamed names.
    expect(both.symbolNamed(API, name)).toBeDefined();
  });

  it.each([
    ['a MEMBER: no exported property (stop-list d)', 'm'],
    ['a later MEMBER after an exported METHOD of its name: the MEMBER, never the METHOD', 'n'],
    ['a class member is not module-level', 'method'],
    ['a fallback definer passed over for an unmarked import binding of its name', 'fb'],
    ['a definer whose exported is no boolean', 'odd'],
    ['a re-export binding mints no definer', 'x'],
    ['an unknown name', 'missing'],
    // Round two (review F8).
    ['a module-level node with a name and no DEFINES edge is no definer', 'nodef'],
  ] as const)('undefined: %s', (_what, name) => {
    expect(exportedOf(both, API, name)).toBeUndefined();
  });

  it('answers from the file asked: another file, and a path not held', () => {
    expect([
      exportedOf(both, OTHER, 'f'),
      exportedOf(both, API, 'f'),
      exportedOf(both, wsPath('web/nope.ts'), 'f'),
    ]).toEqual([false, true, undefined]);
  });
});

describe('createDefinitionLookup: importBindings keeps a re-export mark (decision 205)', () => {
  it("is each binding as extracted, `reexport: true` kept on an `export ... from` binding's", () => {
    expect(createDefinitionLookup(seal(api)).importBindings(API)).toStrictEqual([
      X_REEXPORT,
      FB_IMPORT,
    ]);
  });
});

/** The lookup's symbolsNamed; a missing member fails the test rather than answering []. */
function fqnsOf(
  over: DefinitionLookup,
  path: Parameters<DefinitionLookup['isIndexed']>[0],
  name: string,
) {
  if (over.symbolsNamed === undefined) throw new Error('symbolsNamed is missing');
  return over.symbolsNamed(path, name);
}

/** web/order.ts (review round 2): a node id and an fqn. */
const oid = (rest: string) => `file:web/order.ts:${rest}`;
const ofqn = (rest: string) => `\`web/order.ts\`/${rest}`;

// Controller decision 211 (sprint 86c, an additive member; contract.ts symbolsNamed): every distinct
// fqn among the definers symbolNamed chooses among, the import_fallback rule applied, in node order of
// first appearance; [] when there are none or the file is not held. Over web/api.ts and fb.py above.
describe('createDefinitionLookup: symbolsNamed (decision 211)', () => {
  const both = createDefinitionLookup(seal(api, other));
  const fallbacks = createDefinitionLookup(seal(fb));

  it.each([
    ['one function', 'f', ['f().']],
    ['two classes of one name defining two fqns: both, in node order', 'C', ['C#', 'C2#']],
    ['two classes of one name defining one fqn: that fqn once', 'D', ['D#']],
    ['a MEMBER', 'm', ['m.']],
    ['a METHOD then a MEMBER of its name: two fqns, the METHOD first', 'n', ['n().', 'n.']],
    ['a MEMBER then a METHOD of its name: two fqns, the MEMBER first', 'p', ['p.', 'p().']],
    ['a fallback definer nothing else binds', 'only', ['only().']],
    ['a fallback definer beside an unmarked definer of its name: only the unmarked', 'q', ['q().']],
  ] as const)('%s', (_what, name, expected) => {
    expect(fqnsOf(both, API, name)).toEqual(expected.map(afqn));
  });

  it.each([
    ['a class member is not module-level', 'method'],
    ['a fallback definer passed over for an unmarked import binding of its name', 'fb'],
    ['a re-export binding mints no definer', 'x'],
    ['a module-level node with a name and no DEFINES edge is no definer', 'nodef'],
    ['an unknown name', 'missing'],
  ] as const)('[]: %s', (_what, name) => {
    expect(fqnsOf(both, API, name)).toEqual([]);
  });

  it('the import_fallback rule as symbolNamed applies it (decision 166)', () => {
    expect(
      ['_', 'ngettext', 'LIMIT', 'only', 'twice', 'solo', 'kk'].map((name) => [
        name,
        fqnsOf(fallbacks, FB, name),
      ]),
    ).toEqual([
      ['_', []],
      ['ngettext', []],
      ['LIMIT', [fbFqn('LIMIT().')]],
      ['only', [fbFqn('only.')]],
      ['twice', [fbFqn('twice.')]],
      // Review round 2: an unmarked import a METHOD or a class holds is not module-level.
      ['solo', [fbFqn('solo.')]],
      ['kk', [fbFqn('kk.')]],
    ]);
  });

  // Review round 2: web/order.ts, 0-based rows: 0 function r; 1 const r; 2 function r (again, one
  // fqn with row 0); 3 function s, marked import_fallback, fqn s1(); 4 function s, unmarked.
  it('first appearance around a repeat; a fallback definer before the unmarked one is passed over', () => {
    const ORDER = wsPath('web/order.ts');
    const rows = [
      ['METHOD:r', 'METHOD', 'r', {}, 'r().'],
      ['MEMBER:r', 'MEMBER', 'r', {}, 'r.'],
      ['METHOD:r:1', 'METHOD', 'r', {}, 'r().'],
      ['METHOD:s', 'METHOD', 's', { import_fallback: true }, 's1().'],
      ['METHOD:s:1', 'METHOD', 's', {}, 's().'],
    ] as const;
    const order = extracted(ORDER, {
      nodes: [
        node('MODULE', oid('MODULE:$root'), ORDER, [0, 0, 5, 0], { name: 'web/order' }),
        ...rows.map(([rest, label, name, more], row) =>
          node(label, oid(rest), ORDER, [row, 0, row, 20], { name, ...more }),
        ),
      ],
      symbols: [ofqn(''), ofqn('r().'), ofqn('r.'), ofqn('s1().'), ofqn('s().')],
      edges: [
        defines('MODULE', oid('MODULE:$root'), ofqn('')),
        ...rows.flatMap(([rest, label, , , f]) => [
          declares('MODULE', oid('MODULE:$root'), label, oid(rest)),
          defines(label, oid(rest), ofqn(f)),
        ]),
      ],
    });
    const over = createDefinitionLookup(seal(order));
    expect([fqnsOf(over, ORDER, 'r'), fqnsOf(over, ORDER, 's')]).toEqual([
      [ofqn('r().'), ofqn('r.')],
      [ofqn('s().')],
    ]);
  });

  it('agrees with symbolNamed: no fqn when it answers none, and its one fqn when there is one', () => {
    const rows = ['f', 'g', 'C', 'D', 'm', 'K', 'n', 'p', 'q', 'odd', 'only', 'fb', 'x'].map(
      (name) => ({ name, fqns: fqnsOf(both, API, name), picked: both.symbolNamed(API, name) }),
    );
    // symbolNamed picks one of them, and none when there are none.
    expect(
      rows.filter(({ fqns, picked }) =>
        fqns.length === 0 ? picked !== undefined : picked === undefined || !fqns.includes(picked),
      ),
    ).toEqual([]);
    expect(rows.filter(({ fqns, picked }) => fqns.length === 1 && picked !== fqns[0])).toEqual([]);
    // Not vacuous: none, one and two fqns are all reached.
    expect([0, 1, 2].map((k) => rows.some((r) => r.fqns.length === k))).toEqual([true, true, true]);
  });

  it('answers from the file asked: another file, and a path not held', () => {
    expect([
      fqnsOf(both, OTHER, 'f'),
      fqnsOf(both, API, 'f'),
      fqnsOf(both, wsPath('web/nope.ts'), 'f'),
    ]).toEqual([['`web/other.ts`/f().'], [afqn('f().')], []]);
  });
});

// Sprint 93a (controller decision 305 B): an importBinding of a whole-module site written with `as`
// carries `aliased: true`, copied from the site (decision 278's mark), so python-path can tell at a
// re-export hop that `import a.b` binds a and `import a.b as ab` binds a.b. No other binding has the key.
const aliId = (rest: string) => `file:ali.py:${rest}`;

describe('createDefinitionLookup: importBindings carry a whole-module site aliased (decision 305 B)', () => {
  const ALI = wsPath('ali.py');
  const ALI_MODULE = aliId('MODULE:$root');
  const AB = { module: 'a.b', relativeDepth: 0, local: 'a' };
  const AB_AS = { module: 'a.b', relativeDepth: 0, local: 'ab' };
  const FROM_AS = { module: 'c', relativeDepth: 0, imported: 'd', local: 'e' };
  // Round two (reviews A3, B3): `import a.b as a` binds the local of its first part, aliased all
  // the same: only the site's own mark tells it from `import a.b`.
  const AB_AS_A = { module: 'a.b', relativeDepth: 0, local: 'a' };
  const site = (n: number, binding: typeof AB | typeof FROM_AS, aliased: boolean) => ({
    id: `${aliId(`IMPORT:$root:${String(n)}`)}#0`,
    nodeId: aliId(`IMPORT:$root:${String(n)}`),
    filePath: ALI,
    kind: 'import' as const,
    scope: '$root',
    position: { row: n, column: 0 },
    nameParts: [binding.local],
    importBinding: binding,
    ...(aliased ? { aliased: true as const } : {}),
  });
  const ali = extracted(ALI, {
    nodes: [
      node('MODULE', ALI_MODULE, ALI, [0, 0, 4, 0], { name: 'ali' }),
      ...[0, 1, 2, 3].map((n) =>
        node('IMPORT', aliId(`IMPORT:$root:${String(n)}`), ALI, [n, 0, n, 20], {
          source_text: '',
          status: 'ready',
        }),
      ),
    ],
    symbols: ['`ali.py`/'],
    edges: [
      defines('MODULE', ALI_MODULE, '`ali.py`/'),
      ...[0, 1, 2, 3].map((n) =>
        declares('MODULE', ALI_MODULE, 'IMPORT', aliId(`IMPORT:$root:${String(n)}`)),
      ),
    ],
    refSites: [
      site(0, AB, false),
      site(1, AB_AS, true),
      site(2, FROM_AS, false),
      site(3, AB_AS_A, true),
    ],
  });
  const set = seal(ali);

  it('import a.b: no aliased key; import a.b as ab: aliased true; a from-import: no key', () => {
    expect(createDefinitionLookup(set).importBindings(ALI)).toStrictEqual([
      AB,
      { ...AB_AS, aliased: true },
      FROM_AS,
      { ...AB_AS_A, aliased: true },
    ]);
  });

  it("leaves the site's own importBinding as the extractor wrote it", () => {
    createDefinitionLookup(set).importBindings(ALI);
    // Post-implementation (sabotage #23): a fresh literal, since the fixture's site holds AB_AS
    // itself, so a lookup that wrote aliased onto it would change both sides of the comparison.
    expect(set.files.get(ALI)?.refSites[1]?.importBinding).toStrictEqual({
      module: 'a.b',
      relativeDepth: 0,
      local: 'ab',
    });
    expect(AB_AS).not.toHaveProperty('aliased');
  });
});

// ── Sprint 93b (controller decision 315 a): fallbackNamed, the fallback symbolNamed passed over ──
// Expected values from the contract text (contract.ts fallbackNamed) over decision 166's fb.py above
// and fb2.py below, written by hand.

describe('createDefinitionLookup: fallbackNamed over fb.py (decision 315)', () => {
  const fbLookup = createDefinitionLookup(seal(fb));

  it.each([
    ['a fallback def an unmarked module-level import passes over', '_', fbFqn('_().')],
    ['the same for a second name of that import', 'ngettext', fbFqn('ngettext().')],
    ['a fallback MEMBER after an unmarked def: the def binds, so none', 'LIMIT', undefined],
    ['a fallback MEMBER nothing else binds (symbolNamed answers it)', 'only', undefined],
    ['a fallback MEMBER whose other binding is a fallback import', 'twice', undefined],
    ["a fallback MEMBER whose unmarked import is a METHOD's", 'solo', undefined],
    ["a fallback MEMBER whose unmarked import is a class's", 'kk', undefined],
    ['a name only imports bind', 'ZoneInfo', undefined],
    ['a name nothing binds', 'gone', undefined],
  ] as const)('%s', (_what, name, expected) => {
    expect(fbLookup.fallbackNamed?.(FB, name)).toBe(expected);
  });

  it('a file the set does not hold: undefined', () => {
    expect(fbLookup.fallbackNamed?.(wsPath('nope.py'), '_')).toBeUndefined();
  });

  it('symbolNamed is unchanged: it still passes the fallback def over', () => {
    expect(fbLookup.symbolNamed(FB, '_')).toBeUndefined();
  });
});

// fb2.py, 0-based rows:
//  0 try:
//  1     from _c import Box, half, both, rev         IMPORT:$root:0 #0..#3
//  2 except ImportError:
//  3     class Box: pass                             TYPE_DECL:Box, import_fallback
//  4     half = None                                 MEMBER:half, import_fallback
//  5     def both(): pass                            METHOD:both, import_fallback
//  6     both = None                                 MEMBER:both, import_fallback (the last is an assignment)
//  7     rev = None                                  MEMBER:rev, import_fallback
//  8     def rev(): pass                             METHOD:rev, import_fallback (the last is a def)
const FB2 = wsPath('fb2.py');
const fb2Id = (rest: string) => `file:fb2.py:${rest}`;
const fb2Fqn = (rest: string) => `\`fb2.py\`/${rest}`;
const FB2_MODULE = fb2Id('MODULE:$root');
/** [id, label, name, row, fqn] */
const FB2_DEFINERS = [
  ['TYPE_DECL:Box', 'TYPE_DECL', 'Box', 3, 'Box#'],
  ['MEMBER:half', 'MEMBER', 'half', 4, 'half.'],
  ['METHOD:both', 'METHOD', 'both', 5, 'both().'],
  ['MEMBER:both', 'MEMBER', 'both', 6, 'both.'],
  ['MEMBER:rev', 'MEMBER', 'rev', 7, 'rev.'],
  ['METHOD:rev', 'METHOD', 'rev', 8, 'rev().'],
] as const;
const FB2_NAMES = ['Box', 'half', 'both', 'rev'] as const;
const fb2 = extracted(FB2, {
  nodes: [
    node('MODULE', FB2_MODULE, FB2, [0, 0, 9, 0], { name: 'fb2' }),
    ...FB2_DEFINERS.map(([rest, label, name, row]) =>
      node(label, fb2Id(rest), FB2, [row, 4, row, 30], { name, ...FALLBACK }),
    ),
    node('IMPORT', fb2Id('IMPORT:$root:0'), FB2, [1, 4, 1, 40], {
      source_text: '',
      status: 'ready',
    }),
  ],
  symbols: [fb2Fqn(''), ...FB2_DEFINERS.map(([, , , , f]) => fb2Fqn(f))],
  edges: [
    defines('MODULE', FB2_MODULE, fb2Fqn('')),
    ...FB2_DEFINERS.flatMap(([rest, label, , , f]) => [
      declares('MODULE', FB2_MODULE, label, fb2Id(rest)),
      defines(label, fb2Id(rest), fb2Fqn(f)),
    ]),
    declares('MODULE', FB2_MODULE, 'IMPORT', fb2Id('IMPORT:$root:0')),
  ],
  refSites: FB2_NAMES.map((name, k) => ({
    id: `${fb2Id('IMPORT:$root:0')}#${String(k)}`,
    nodeId: fb2Id('IMPORT:$root:0'),
    filePath: FB2,
    kind: 'import' as const,
    scope: '$root',
    position: { row: 1, column: 4 },
    nameParts: [name],
    importBinding: { module: '_c', relativeDepth: 0, imported: name, local: name },
  })),
});

describe('createDefinitionLookup: fallbackNamed, defs and classes only (decision 315)', () => {
  const fb2Lookup = createDefinitionLookup(seal(fb2));

  it.each([
    ['a fallback class', 'Box', fb2Fqn('Box#')],
    ['a fallback assignment: never answered', 'half', undefined],
    ['a def, then an assignment: the last is an assignment, so none', 'both', undefined],
    ['an assignment, then a def: the last is the def', 'rev', fb2Fqn('rev().')],
  ] as const)('%s', (_what, name, expected) => {
    expect(fb2Lookup.fallbackNamed?.(FB2, name)).toBe(expected);
  });

  it('the member is there (an additive member the real lookup has)', () => {
    expect(typeof fb2Lookup.fallbackNamed).toBe('function');
  });
});

// Loop 15 decision 736: importFallbacks. Expected values from the member's contract text. ret.py's defs and
// classes, by the 0-based rows of their statements: early (1:0, no mark) and early again (11:4, a fallback
// after it), Kit (3:4 to 6:12, a fallback), Kit#go (4:8, inside it, no mark: a member, not a fallback), pick
// (7:4 to 7:30) and pick again (13:4), both fallbacks, twin (8:4, a fallback) and twin again (9:0, no mark,
// after it), late (10:4, a fallback variable), deep (12:8, a fallback in a function).
const RET = wsPath('ret.py');
const retId = (rest: string) => `file:ret.py:${rest}`;
const retFqn = (rest: string) => `\`ret.py\`/${rest}`;
const RET_NODES = [
  ['METHOD', 'early', [1, 0, 1, 30], false, 'early().'],
  ['TYPE_DECL', 'Kit', [3, 4, 6, 12], true, 'Kit#'],
  ['METHOD', 'Kit.go', [4, 8, 6, 12], false, 'Kit#go().'],
  ['METHOD', 'pick', [7, 4, 7, 30], true, 'pick().'],
  ['METHOD', 'twin', [8, 4, 8, 30], true, 'twin().'],
  ['METHOD', 'twin~1', [9, 0, 9, 30], false, 'twin().'],
  ['MEMBER', 'late', [10, 4, 10, 15], true, 'late.'],
  ['METHOD', 'early~1', [11, 4, 11, 30], true, 'early().'],
  ['METHOD', 'f.deep', [12, 8, 12, 30], true, 'f().deep().'],
  ['METHOD', 'pick~1', [13, 4, 13, 30], true, 'pick().'],
] as const;
const ret = extracted(RET, {
  nodes: [
    node('MODULE', retId('MODULE:$root'), RET, [0, 0, 14, 0], { name: 'ret' }),
    ...RET_NODES.map(([label, name, at, isFallback]) =>
      node(label, retId(`${label}:${name}`), RET, at, { name, ...(isFallback ? FALLBACK : {}) }),
    ),
  ],
  symbols: [retFqn(''), ...new Set(RET_NODES.map(([, , , , symbol]) => retFqn(symbol)))],
  edges: RET_NODES.map(([label, name, , , symbol]) =>
    defines(label, retId(`${label}:${name}`), retFqn(symbol)),
  ),
});

describe('createDefinitionLookup: importFallbacks, what stands in for an import that failed (decision 736)', () => {
  const retLookup = createDefinitionLookup(seal(ret));
  const ALL = ['Kit#', 'pick().', 'early().', 'f().deep().'];

  it.each([
    [
      'no reader: the SYMBOL of each marked def and class, once, but one that an unmarked def binds later',
      undefined,
      ALL,
    ],
    ['a reader at the first place of Kit', [3, 4], ALL.slice(1)],
    ['just before it', [3, 3], ALL],
    ['on a line inside Kit, left of its first column', [5, 0], ALL.slice(1)],
    ['at the last place of Kit', [6, 11], ALL.slice(1)],
    ['at its end, which is outside', [6, 12], ALL],
    ['in the def beside Kit', [7, 20], ['Kit#', 'early().', 'f().deep().']],
    ['in the other def of its name', [13, 20], ['Kit#', 'early().', 'f().deep().']],
    ['in a nested one', [12, 20], ALL.slice(0, 3)],
    ['in the unmarked def of a name that is marked later', [1, 5], ALL],
    ['outside them all', [2, 5], ALL],
  ] as const)('%s', (_what, at, expected) => {
    const reader = at === undefined ? undefined : { row: at[0], column: at[1] };
    expect(retLookup.importFallbacks?.(RET, reader)).toEqual(expected.map(retFqn));
  });

  it('a file the set does not hold: none', () => {
    expect(retLookup.importFallbacks?.(wsPath('nope.py'))).toEqual([]);
  });
});

// Round two (review A1): the precondition, with every fallback a def or class, so a missing check
// cannot hide behind the MEMBER rule. fb3.py, 0-based rows:
//  0 def lone(): pass                      METHOD:lone, import_fallback (nothing else binds lone)
//  1 def tw(): pass                        METHOD:tw, import_fallback
//  2 from .t import tw                     IMPORT:$root:0 #0 tw (importFallback): only a fallback site
//  3 def m():                              METHOD:m
//  4     from .x import inm                IMPORT:m:0 #0 inm, the METHOD's
//  5     def inner(): pass                 METHOD:m.inner, import_fallback (not module level)
//  6 class K:                              TYPE_DECL:K
//  7     from .k import InK                IMPORT:$root:1 #0 InK, the class's
//  8 def inm(): pass                       METHOD:inm, import_fallback
//  9 class InK: pass                       TYPE_DECL:InK, import_fallback
// 10 def dup(): pass                       METHOD:dup (unmarked)
// 11 def dup(): pass                       METHOD:dup:1, import_fallback (an unmarked def binds dup)
// 12 from _c import dup, inner            IMPORT:$root:2 #0 dup, #1 inner (unmarked, module level)
const FB3 = wsPath('fb3.py');
const fb3Id = (rest: string) => `file:fb3.py:${rest}`;
const fb3Fqn = (rest: string) => `\`fb3.py\`/${rest}`;
const FB3_MODULE = fb3Id('MODULE:$root');
/** [id, label, declaring container id, name, row, fallback, fqn] */
const FB3_DEFINERS = [
  ['METHOD:lone', 'METHOD', FB3_MODULE, 'lone', 0, true, 'lone().'],
  ['METHOD:tw', 'METHOD', FB3_MODULE, 'tw', 1, true, 'tw().'],
  ['METHOD:m', 'METHOD', FB3_MODULE, 'm', 3, false, 'm().'],
  ['METHOD:m.inner', 'METHOD', fb3Id('METHOD:m'), 'inner', 5, true, 'm().inner().'],
  ['TYPE_DECL:K', 'TYPE_DECL', FB3_MODULE, 'K', 6, false, 'K#'],
  ['METHOD:inm', 'METHOD', FB3_MODULE, 'inm', 8, true, 'inm().'],
  ['TYPE_DECL:InK', 'TYPE_DECL', FB3_MODULE, 'InK', 9, true, 'InK#'],
  ['METHOD:dup', 'METHOD', FB3_MODULE, 'dup', 10, false, 'dup().'],
  ['METHOD:dup:1', 'METHOD', FB3_MODULE, 'dup', 11, true, 'dup().'],
] as const;
/** [IMPORT id, row, declaring container id, bindings with their importFallback] */
const FB3_IMPORTS = [
  ['IMPORT:$root:0', 2, FB3_MODULE, [[from('t', 'tw'), true]]],
  ['IMPORT:m:0', 4, fb3Id('METHOD:m'), [[from('x', 'inm'), false]]],
  ['IMPORT:$root:1', 7, fb3Id('TYPE_DECL:K'), [[from('k', 'InK'), false]]],
  [
    'IMPORT:$root:2',
    12,
    FB3_MODULE,
    [
      [from('_c', 'dup', 0), false],
      [from('_c', 'inner', 0), false],
    ],
  ],
] as const;
const fb3LabelOf = (container: string) =>
  container.includes(':METHOD:')
    ? 'METHOD'
    : container.includes(':TYPE_DECL:')
      ? 'TYPE_DECL'
      : 'MODULE';
const fb3 = extracted(FB3, {
  nodes: [
    node('MODULE', FB3_MODULE, FB3, [0, 0, 13, 0], { name: 'fb3' }),
    ...FB3_DEFINERS.map(([rest, label, , name, row, fallback]) =>
      node(label, fb3Id(rest), FB3, [row, 0, row, 20], { name, ...(fallback ? FALLBACK : {}) }),
    ),
    ...FB3_IMPORTS.map(([rest, row, , bindings]) =>
      node('IMPORT', fb3Id(rest), FB3, [row, 4, row, 40], {
        source_text: '',
        status: 'ready',
        ...(bindings.some(([, fallback]) => fallback) ? FALLBACK : {}),
      }),
    ),
  ],
  symbols: [fb3Fqn(''), ...new Set(FB3_DEFINERS.map(([, , , , , , f]) => fb3Fqn(f)))],
  edges: [
    defines('MODULE', FB3_MODULE, fb3Fqn('')),
    ...FB3_DEFINERS.flatMap(([rest, label, container, , , , f]) => [
      declares(fb3LabelOf(container), container, label, fb3Id(rest)),
      defines(label, fb3Id(rest), fb3Fqn(f)),
    ]),
    ...FB3_IMPORTS.map(([rest, , container]) =>
      declares(fb3LabelOf(container), container, 'IMPORT', fb3Id(rest)),
    ),
  ],
  refSites: FB3_IMPORTS.flatMap(([rest, row, container, bindings]) =>
    bindings.map(([binding, fallback], k) => ({
      id: `${fb3Id(rest)}#${String(k)}`,
      nodeId: fb3Id(rest),
      filePath: FB3,
      kind: 'import' as const,
      scope: container === FB3_MODULE ? '$root' : container,
      position: { row, column: 4 },
      nameParts: [binding.imported],
      importBinding: binding,
      ...(fallback ? { importFallback: true as const } : {}),
    })),
  ),
});

describe('createDefinitionLookup: fallbackNamed only for a fallback symbolNamed passed over (decision 315, r2 A1)', () => {
  const fb3Lookup = createDefinitionLookup(seal(fb3));

  it.each([
    ['a fallback def nothing else binds (symbolNamed answers it)', 'lone'],
    ['a fallback def whose only other binding is a fallback import site', 'tw'],
    ["a fallback def whose unmarked import is a METHOD's", 'inm'],
    ["a fallback class whose unmarked import is a class's", 'InK'],
    ['a fallback def beside an unmarked def of its name', 'dup'],
    [
      'a fallback def that is not module level, though a module-level import binds its name',
      'inner',
    ],
  ] as const)('%s: undefined', (_what, name) => {
    expect(fb3Lookup.fallbackNamed?.(FB3, name)).toBeUndefined();
  });

  it('the fixture is what the rows say: symbolNamed answers lone and the unmarked dup', () => {
    expect(fb3Lookup.symbolNamed(FB3, 'lone')).toBe(fb3Fqn('lone().'));
    expect(fb3Lookup.symbolNamed(FB3, 'dup')).toBe(fb3Fqn('dup().'));
    expect(typeof fb3Lookup.fallbackNamed).toBe('function');
  });
});

// Post-implementation (sabotage #5): among several fallback defs and classes of one name, the last
// in node order is the answer. fb4.py, 0-based rows:
//  0 try:
//  1     from _c import x                  IMPORT:$root:0 #0 x (unmarked)
//  2 except ImportError:
//  3     def x(): pass                     METHOD:x, import_fallback
//  4     class x: pass                     TYPE_DECL:x, import_fallback (the last)
const FB4 = wsPath('fb4.py');
const fb4Id = (rest: string) => `file:fb4.py:${rest}`;
const fb4Fqn = (rest: string) => `\`fb4.py\`/${rest}`;
const FB4_MODULE = fb4Id('MODULE:$root');
const fb4 = extracted(FB4, {
  nodes: [
    node('MODULE', FB4_MODULE, FB4, [0, 0, 5, 0], { name: 'fb4' }),
    node('METHOD', fb4Id('METHOD:x'), FB4, [3, 4, 3, 20], { name: 'x', ...FALLBACK }),
    node('TYPE_DECL', fb4Id('TYPE_DECL:x'), FB4, [4, 4, 4, 20], { name: 'x', ...FALLBACK }),
    node('IMPORT', fb4Id('IMPORT:$root:0'), FB4, [1, 4, 1, 20], {
      source_text: '',
      status: 'ready',
    }),
  ],
  symbols: [fb4Fqn(''), fb4Fqn('x().'), fb4Fqn('x#')],
  edges: [
    defines('MODULE', FB4_MODULE, fb4Fqn('')),
    declares('MODULE', FB4_MODULE, 'METHOD', fb4Id('METHOD:x')),
    defines('METHOD', fb4Id('METHOD:x'), fb4Fqn('x().')),
    declares('MODULE', FB4_MODULE, 'TYPE_DECL', fb4Id('TYPE_DECL:x')),
    defines('TYPE_DECL', fb4Id('TYPE_DECL:x'), fb4Fqn('x#')),
    declares('MODULE', FB4_MODULE, 'IMPORT', fb4Id('IMPORT:$root:0')),
  ],
  refSites: [
    {
      id: `${fb4Id('IMPORT:$root:0')}#0`,
      nodeId: fb4Id('IMPORT:$root:0'),
      filePath: FB4,
      kind: 'import' as const,
      scope: '$root',
      position: { row: 1, column: 4 },
      nameParts: ['x'],
      importBinding: { module: '_c', relativeDepth: 0, imported: 'x', local: 'x' },
    },
  ],
});

describe('createDefinitionLookup: fallbackNamed, the last of several fallback defs and classes (post #5)', () => {
  it('a def, then a class, both fallbacks: the class', () => {
    expect(createDefinitionLookup(seal(fb4)).fallbackNamed?.(FB4, 'x')).toBe(fb4Fqn('x#'));
  });
});

// BMO-187, sprint B7 (controller decision 347f Q2): a MEMBER whose annotation_only is true (`x: int`,
// no value) binds nothing at run time, so symbolNamed, definerExported, symbolsNamed and
// fallbackNamed pass over it always; symbolAt, an exact point read, is unchanged. Written from that
// decision and lookup.ts's doc, never from running the code.
// ann.py, 0-based rows:
//  0 handler: object      MEMBER:handler     annotation_only
//  1 def run(): pass      METHOD:run         exported true
//  2 run: object          MEMBER:run         annotation_only, after the def in node order
//  3 flag: bool           MEMBER:flag        annotation_only false (legal by type)
//  4 limit: int           MEMBER:limit       annotation_only
//  5 limit = 3            MEMBER:limit:1
const ANN = wsPath('ann.py');
const annId = (rest: string) => `file:ann.py:${rest}`;
const annFqn = (rest: string) => `\`ann.py\`/${rest}`;
const ANN_MODULE = annId('MODULE:$root');
const annMember = (memberId: string, name: string, row: number, annotationOnly?: boolean) =>
  node(
    'MEMBER',
    annId(memberId),
    ANN,
    [row, 0, row, 14],
    { name, ...(annotationOnly === undefined ? {} : { annotation_only: annotationOnly }) },
    [row, 0, row, name.length],
  );
const ann = extracted(ANN, {
  nodes: [
    node('MODULE', ANN_MODULE, ANN, [0, 0, 6, 0], { name: 'ann' }),
    annMember('MEMBER:handler', 'handler', 0, true),
    node(
      'METHOD',
      annId('METHOD:run'),
      ANN,
      [1, 0, 1, 17],
      { name: 'run', exported: true },
      [1, 4, 1, 7],
    ),
    annMember('MEMBER:run', 'run', 2, true),
    annMember('MEMBER:flag', 'flag', 3, false),
    annMember('MEMBER:limit', 'limit', 4, true),
    annMember('MEMBER:limit:1', 'limit', 5),
  ],
  symbols: [
    annFqn(''),
    annFqn('handler.'),
    annFqn('run().'),
    annFqn('run.'),
    annFqn('flag.'),
    annFqn('limit.'),
  ],
  edges: [
    defines('MODULE', ANN_MODULE, annFqn('')),
    ...(
      [
        ['MEMBER:handler', 'handler.'],
        ['METHOD:run', 'run().'],
        ['MEMBER:run', 'run.'],
        ['MEMBER:flag', 'flag.'],
        ['MEMBER:limit', 'limit.'],
        ['MEMBER:limit:1', 'limit.'],
      ] as const
    ).flatMap(([nodeId, sym]) => {
      const label = nodeId.startsWith('METHOD') ? 'METHOD' : 'MEMBER';
      return [
        declares('MODULE', ANN_MODULE, label, annId(nodeId)),
        defines(label, annId(nodeId), annFqn(sym)),
      ];
    }),
  ],
});

describe('createDefinitionLookup: an annotation_only MEMBER binds nothing (decision 347f Q2)', () => {
  const look = createDefinitionLookup(seal(ann));

  it('symbolNamed passes over it: none when it is the only one, the def when it comes later', () => {
    expect(look.symbolNamed(ANN, 'handler')).toBeUndefined();
    expect(look.symbolNamed(ANN, 'run')).toBe(annFqn('run().'));
    expect(look.symbolNamed(ANN, 'limit')).toBe(annFqn('limit.'));
  });

  it('only annotation_only true: false is any other MEMBER', () => {
    expect(look.symbolNamed(ANN, 'flag')).toBe(annFqn('flag.'));
  });

  it('definerExported and symbolsNamed read the same definers', () => {
    expect(look.definerExported?.(ANN, 'handler')).toBeUndefined();
    expect(look.definerExported?.(ANN, 'run')).toBe(true);
    expect(look.symbolsNamed?.(ANN, 'handler')).toStrictEqual([]);
    expect(look.symbolsNamed?.(ANN, 'run')).toStrictEqual([annFqn('run().')]);
  });

  it('symbolAt still answers at its name token (an exact point read, unchanged)', () => {
    // (row 0's MEMBER shares 0:0 with the MODULE: two fqns, refused, as for any definer)
    expect(look.symbolAt(ANN, 2, 0)).toBe(annFqn('run.'));
    expect(look.symbolAt(ANN, 4, 0)).toBe(annFqn('limit.'));
  });
});

// BMO-263 (controller decision 514b): a function stored on a property (`app.use = function () {}`) is
// declared by the MODULE and DEFINES a SYMBOL, but it binds no name of the module (ECMA-262 13.15.2: an
// assignment to a property reference creates no binding), so a bare `use()` is never it. Its METHOD is
// `inline: true`. Written from lookup.ts's doc, never from running the code.
// app.js, 0-based rows:
//  0 app.use = () => {}     METHOD:app.use   inline
//  1 function use() {}      METHOD:use       exported true
//  2 app.run = () => {}     METHOD:app.run   inline
//  3 const go = () => {}    METHOD:go        inline false (legal by type)
//  4 app.go = () => {}      METHOD:app.go    inline, after `go` in node order
const APPJS = wsPath('app.js');
const appId = (rest: string) => `file:app.js:${rest}`;
const appFqn = (rest: string) => `\`app.js\`/${rest}`;
const APP_MODULE = appId('MODULE:$root');
const appMethods = [
  ['METHOD:app.use', 'use', 'app.use().', { inline: true, exported: false }],
  ['METHOD:use', 'use', 'use().', { exported: true }],
  ['METHOD:app.run', 'run', 'app.run().', { inline: true, exported: false }],
  ['METHOD:go', 'go', 'go().', { inline: false, exported: false }],
  ['METHOD:app.go', 'go', 'app.go().', { inline: true, exported: false }],
] as const;
const appjs = extracted(APPJS, {
  nodes: [
    node('MODULE', APP_MODULE, APPJS, [0, 0, 5, 0], { name: 'app' }),
    ...appMethods.map(([id_, name, , props], row) =>
      node('METHOD', appId(id_), APPJS, [row, 10, row, 20], { name, ...props }, [row, 4, row, 7]),
    ),
  ],
  symbols: [appFqn(''), ...appMethods.map(([, , sym]) => appFqn(sym))],
  edges: [
    defines('MODULE', APP_MODULE, appFqn('')),
    ...appMethods.flatMap(([id_, , sym]) => [
      declares('MODULE', APP_MODULE, 'METHOD', appId(id_)),
      defines('METHOD', appId(id_), appFqn(sym)),
    ]),
  ],
});

describe('createDefinitionLookup: an inline METHOD with a SYMBOL binds no name (decision 514b)', () => {
  const look = createDefinitionLookup(seal(appjs));

  it('symbolNamed, definerExported and symbolsNamed pass over it, before or after a declared one', () => {
    expect(look.symbolNamed(APPJS, 'run')).toBeUndefined();
    expect(look.definerExported?.(APPJS, 'run')).toBeUndefined();
    expect(look.symbolsNamed?.(APPJS, 'run')).toStrictEqual([]);
    expect(look.symbolNamed(APPJS, 'use')).toBe(appFqn('use().'));
    expect(look.definerExported?.(APPJS, 'use')).toBe(true);
    expect(look.symbolsNamed?.(APPJS, 'use')).toStrictEqual([appFqn('use().')]);
    expect(look.symbolNamed(APPJS, 'go')).toBe(appFqn('go().'));
  });

  it('hasSymbol and symbolAt hold it: a link to it is a link to a function of the graph', () => {
    expect(look.hasSymbol(appFqn('app.run().'))).toBe(true);
    expect(look.symbolAt(APPJS, 2, 4)).toBe(appFqn('app.run().'));
  });
});

// BMO-187 (decision 347f Q2, review): fallbackNamed passes over an annotation_only MEMBER too, so
// the annotation is no plain definer that hides a fallback def. fb5.py, 0-based rows:
//  0 x: Callable                MEMBER:x, annotation_only
//  1 try:
//  2     from m import x        IMPORT:$root:0, the plain binding
//  3 except ImportError:
//  4     def x(): pass          METHOD:x, import_fallback
const FB5 = wsPath('fb5.py');
const fb5Id = (rest: string) => `file:fb5.py:${rest}`;
const fb5Fqn = (rest: string) => `\`fb5.py\`/${rest}`;
const FB5_MODULE = fb5Id('MODULE:$root');
const fb5 = extracted(FB5, {
  nodes: [
    node('MODULE', FB5_MODULE, FB5, [0, 0, 5, 0], { name: 'fb5' }),
    node(
      'MEMBER',
      fb5Id('MEMBER:x'),
      FB5,
      [0, 0, 0, 11],
      { name: 'x', annotation_only: true },
      [0, 0, 0, 1],
    ),
    node('IMPORT', fb5Id('IMPORT:$root:0'), FB5, [2, 4, 2, 21], {
      source_text: '',
      status: 'ready',
    }),
    node('METHOD', fb5Id('METHOD:x'), FB5, [4, 4, 4, 17], { name: 'x', ...FALLBACK }),
  ],
  symbols: [fb5Fqn(''), fb5Fqn('x.'), fb5Fqn('x().')],
  edges: [
    defines('MODULE', FB5_MODULE, fb5Fqn('')),
    declares('MODULE', FB5_MODULE, 'MEMBER', fb5Id('MEMBER:x')),
    defines('MEMBER', fb5Id('MEMBER:x'), fb5Fqn('x.')),
    declares('MODULE', FB5_MODULE, 'IMPORT', fb5Id('IMPORT:$root:0')),
    declares('MODULE', FB5_MODULE, 'METHOD', fb5Id('METHOD:x')),
    defines('METHOD', fb5Id('METHOD:x'), fb5Fqn('x().')),
  ],
  refSites: [
    {
      id: `${fb5Id('IMPORT:$root:0')}#0`,
      nodeId: fb5Id('IMPORT:$root:0'),
      filePath: FB5,
      kind: 'import' as const,
      scope: '$root',
      position: { row: 2, column: 18 },
      nameParts: ['x'],
      importBinding: { module: 'm', relativeDepth: 0, imported: 'x', local: 'x' },
    },
  ],
});

describe('createDefinitionLookup: fallbackNamed passes over an annotation_only MEMBER (347f Q2)', () => {
  const look = createDefinitionLookup(seal(fb5));

  it('the annotation is no plain definer: the fallback def is the one passed over', () => {
    expect(look.fallbackNamed?.(FB5, 'x')).toBe(fb5Fqn('x().'));
    expect(look.symbolNamed(FB5, 'x')).toBeUndefined();
  });
});

// BMO-187 (controller decision 347f Q3 B): exactDunderAll is dunderAll when the last module-level
// __all__ MEMBER, the one dunderAll reads, carries all_exact true and its all_names is a list of
// names; else undefined. Written from that decision and lookup.ts's doc.
const exactFile = (
  path: string,
  members: readonly (readonly [
    string,
    'MODULE' | 'TYPE_DECL',
    PropertyValue | undefined,
    PropertyValue | undefined,
  ])[],
) => {
  const file = wsPath(path);
  const at = (rest: string) => `file:${path}:${rest}`;
  const module = at('MODULE:$root');
  const nodes = [node('MODULE', module, file, [0, 0, 9, 0], { name: path.replace('.py', '') })];
  const edges = [defines('MODULE', module, `\`${path}\`/`)];
  const symbols = [`\`${path}\`/`];
  if (members.some(([, owner]) => owner === 'TYPE_DECL')) {
    nodes.push(node('TYPE_DECL', at('TYPE_DECL:K'), file, [2, 0, 3, 19], { name: 'K' }));
    edges.push(declares('MODULE', module, 'TYPE_DECL', at('TYPE_DECL:K')));
  }
  for (const [row, [memberId, owner, names, exact]] of members.entries()) {
    const sym = `\`${path}\`/${owner === 'MODULE' ? '' : 'K#'}__all__.`;
    nodes.push(
      node('MEMBER', at(memberId), file, [row, 0, row, 16], {
        name: '__all__',
        ...(names === undefined ? {} : { all_names: names }),
        ...(exact === undefined ? {} : { all_exact: exact }),
      }),
    );
    edges.push(
      owner === 'MODULE'
        ? declares('MODULE', module, 'MEMBER', at(memberId))
        : declares('TYPE_DECL', at('TYPE_DECL:K'), 'MEMBER', at(memberId)),
      defines('MEMBER', at(memberId), sym),
    );
    symbols.push(sym);
  }
  return extracted(path, { nodes, symbols: [...new Set(symbols)], edges });
};

const EXACT_SET = seal(
  exactFile('one.py', [['MEMBER:__all__', 'MODULE', ['a'], true]]),
  exactFile('plain.py', [['MEMBER:__all__', 'MODULE', ['a'], undefined]]),
  exactFile('empty.py', [['MEMBER:__all__', 'MODULE', [], true]]),
  exactFile('later.py', [
    ['MEMBER:__all__', 'MODULE', ['a'], true],
    ['MEMBER:__all__:1', 'MODULE', ['b'], undefined],
  ]),
  exactFile('last.py', [
    ['MEMBER:__all__', 'MODULE', ['a'], undefined],
    ['MEMBER:__all__:1', 'MODULE', ['b'], true],
  ]),
  exactFile('nolist.py', [['MEMBER:__all__', 'MODULE', undefined, true]]),
  exactFile('odd.py', [['MEMBER:__all__', 'MODULE', 'a', true]]),
  exactFile('notrue.py', [['MEMBER:__all__', 'MODULE', ['a'], false]]),
  exactFile('cls.py', [['MEMBER:K.__all__', 'TYPE_DECL', ['k'], true]]),
  exactFile('beside.py', [
    ['MEMBER:__all__', 'MODULE', ['a'], true],
    ['MEMBER:K.__all__', 'TYPE_DECL', ['k'], undefined],
  ]),
);

describe('createDefinitionLookup: exactDunderAll (decision 347f Q3 B)', () => {
  const look = createDefinitionLookup(EXACT_SET);
  const exact = (path: string) => look.exactDunderAll?.(wsPath(path));

  it('is the names of an exact last module-level __all__', () => {
    expect(exact('one.py')).toStrictEqual(['a']);
    expect(exact('empty.py')).toStrictEqual([]);
    expect(exact('last.py')).toStrictEqual(['b']);
    // a class-level __all__ later in node order is not the module's
    expect(exact('beside.py')).toStrictEqual(['a']);
  });

  it('is undefined when the last module-level __all__ is not exact, or its all_names no list of names', () => {
    expect(
      ['plain.py', 'later.py', 'nolist.py', 'odd.py', 'notrue.py'].map((p) => exact(p)),
    ).toStrictEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('is undefined with no module-level __all__, and for a path not held', () => {
    expect([exact('cls.py'), exact('gone.py')]).toStrictEqual([undefined, undefined]);
  });

  it('leaves dunderAll as it was (decision 134)', () => {
    expect(look.dunderAll(wsPath('later.py'))).toStrictEqual(['b']);
    expect(look.dunderAll(wsPath('notrue.py'))).toStrictEqual(['a']);
  });
});

const panelField = (name: string): string => `\`panel.ts\`/Panel#${name}.`;

// Loop 13 decision 597: DefinitionLookup.holdsFunction. The fields of `class Panel` in panel.ts:
//  1 onUnload = () => {};  2 width = 1;  3 both = () => {}; 3:20 both (another token of that name)
describe('holdsFunction: a field whose value is a function written there', () => {
  const PANEL = wsPath('panel.ts');
  const field = (name: string, row: number, column = 2) =>
    node('MEMBER', `file:panel.ts:MEMBER:Panel.${name}`, PANEL, [row, column, row, 30], { name }, [
      row,
      column,
      row,
      column + name.length,
    ]);
  const inline = (name: string, row: number, column: number, properties = { inline: true }) =>
    node(
      'METHOD',
      `file:panel.ts:METHOD:Panel.${name}`,
      PANEL,
      [row, column, row, 30],
      { name, kind: 'lambda_named', ...properties },
      [row, column, row, column + name.length],
    );
  const names = ['onUnload', 'width', 'both', 'shown', 'plain', 'stored'];
  const panel = extracted(PANEL, {
    nodes: [
      field('onUnload', 1),
      // Before or after its field: the order of the nodes says nothing.
      inline('onUnload', 1, 2),
      field('width', 2),
      inline('both', 3, 20),
      field('both', 3),
      // A function that is not the field's own value.
      inline('shown', 5, 2),
      field('shown', 4),
      inline('plain', 6, 2, { inline: false }),
      field('plain', 6),
      // A function with a SYMBOL of its own is linked by that.
      inline('stored', 8, 2),
      field('stored', 8),
      field('unnamed', 7),
      inline('unnamed', 7, 2),
      node('METHOD', 'file:panel.ts:METHOD:Panel.x', PANEL, [2, 2, 2, 9], { inline: true }),
    ],
    symbols: names.map(panelField),
    edges: names
      .map((name) => defines('MEMBER', `file:panel.ts:MEMBER:Panel.${name}`, panelField(name)))
      .concat(defines('METHOD', 'file:panel.ts:METHOD:Panel.stored', '`panel.ts`/stored().')),
  });
  const ofPanel = createDefinitionLookup(seal(panel, util));
  const holds = (path: typeof PANEL, symbol: string) => ofPanel.holdsFunction?.(path, symbol);

  it('only for an inline METHOD that has the field`s own name token', () => {
    expect(names.map((name) => [name, holds(PANEL, panelField(name))])).toEqual([
      ['onUnload', true],
      ['width', false],
      ['both', false],
      ['shown', false],
      ['plain', false],
      ['stored', false],
    ]);
  });

  it('false for a field with no SYMBOL, another file, a file not indexed, and a function', () => {
    expect([
      holds(PANEL, panelField('unnamed')),
      holds(UTIL, panelField('onUnload')),
      holds(wsPath('gone.ts'), panelField('onUnload')),
      holds(UTIL, '`util.py`/helper().'),
    ]).toEqual([false, false, false, false]);
  });
});
