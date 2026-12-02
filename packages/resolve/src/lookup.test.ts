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
