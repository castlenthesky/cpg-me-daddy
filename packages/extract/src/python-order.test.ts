// RefSite.reaches (C-EXTRACT): what the first name of a site can reach where the code runs. The expected
// values follow Python's reference (4.2.2: a class body's free names are the module's, then the builtins; 7
// and 8: what binds a name, and when) and the contract's text; each program that runs was run by CPython.
// What the links then say is packages/engine/src/engine-python-order.test.ts.
import { createHash } from 'node:crypto';
import { isWorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExtractedFile, PythonReach } from './contract';
import { createExtractor } from './extractor';

const registry = createLanguageRegistry();
for (const r of BUILTIN_LANGUAGES) registry.register(r);
registry.freeze();
const service = createParseService({ registry });
afterAll(() => service.dispose());

async function extract(source: string): Promise<ExtractedFile> {
  const path = 'k.py';
  if (!isWorkspacePath(path)) throw new Error('not a workspace path');
  const parsed = await service.parse({ key: path, text: source });
  if (!parsed.ok) throw new Error(parsed.error.message);
  try {
    const outcome = createExtractor().extract({
      path,
      grammarId: parsed.handle.language,
      root: parsed.handle.root,
      revision_id: createHash('sha256').update(source).digest('hex'),
      lineCount: source.split('\n').length,
    });
    if (outcome.kind !== 'ok') throw new Error(`expected ok, got ${outcome.kind}`);
    return outcome.file;
  } finally {
    parsed.handle.release();
  }
}

const at = ({ row, column }: { row: number; column: number }): string => `${row}:${column}`;

/** One reach: where it is bound (0-based, as the contract has it), what is bound there, and its two marks. */
const written = ({ position, fqn, binding, builtin, fallback, unless }: PythonReach): string =>
  [
    ...(position === undefined ? [] : [at(position)]),
    ...(fqn === undefined ? [] : [fqn.replace('`k.py`/', '')]),
    ...(binding === undefined ? [] : [`${binding.module}.${binding.imported ?? ''}`]),
    ...(builtin === true ? ['builtin'] : []),
    ...(fallback === true ? ['fallback'] : []),
    ...(unless === undefined ? [] : [`unless ${unless.map(at).join(' ')}`]),
  ].join(' ');

const saidOf = (reaches: readonly PythonReach[] | undefined): string =>
  reaches === undefined ? 'absent' : `[${reaches.map(written).join(', ')}]`;

const KINDS: ReadonlySet<string> = new Set(['call', 'base', 'reference', 'type']);
/** What the sites that begin with `name` on the 0-based `row` say: one text when they agree. */
const told = ({ refSites }: ExtractedFile, row: number, name: string): string =>
  [
    ...new Set(
      refSites
        .filter((s) => KINDS.has(s.kind) && s.position.row === row && s.nameParts[0] === name)
        .map((s) => saidOf(s.reaches)),
    ),
  ].join(' and ');

type Row = readonly [title: string, source: string, row: number, name: string, expected: string];

describe('what a name can reach', () => {
  it.each<Row>([
    [
      'what stands before it, not the def below',
      'from m import g\ng()\ndef g(): pass',
      1,
      'g',
      '[0:14 m.g]',
    ],
    ['nothing: every binding stands below', 'g()\nfrom m import g\ndef g(): pass', 0, 'g', '[]'],
    ['nothing: `del` took it', 'def g(): pass\ndel g\ng()', 2, 'g', '[]'],
    ['the builtin above its own def', "len('')\ndef len(x): pass", 0, 'len', '[builtin]'],
    ['the builtin after `del`', "def len(x): pass\ndel len\nlen('')", 2, 'len', '[builtin]'],
    [
      'one of each arm, in source order',
      'if c:\n    from m import g\nelse:\n    def g(): pass\ng()',
      4,
      'g',
      '[1:18 m.g, 3:8 g().]',
    ],
    [
      'the builtin too when the arm may not run',
      "if c:\n    def len(x): pass\nlen('')",
      2,
      'len',
      '[1:8 len()., builtin]',
    ],
    [
      'a loop variable, which has no SYMBOL',
      'def g(): pass\nfor g in (f, f):\n    g()',
      2,
      'g',
      '[1:4]',
    ],
    [
      'in a def, what the module ends with',
      'def f(): return g()\ndef g(): pass\ng = 1',
      0,
      'g',
      '[2:0 g.]',
    ],
    [
      'the handler`s def is marked: only a failed import makes it',
      'try:\n    from m import g\nexcept ImportError:\n    def g(): pass\ng()\nclass g: pass',
      4,
      'g',
      '[1:18 m.g, 3:8 g(). fallback]',
    ],
    [
      'a wildcard may bind it, and then hides what ran before',
      'from m import g\nfrom n import *\ng()',
      2,
      'g',
      '[0:14 m.g unless 1:14, 1:14 n.*]',
    ],
    [
      'a wildcard on one way only hides nothing',
      'from m import g\nif c:\n    from n import *\ng()',
      3,
      'g',
      '[0:14 m.g, 2:18 n.*]',
    ],
    [
      'above the class body`s own import, the module`s',
      'def g(): pass\nclass K:\n    a = g()\n    from m import g',
      2,
      'g',
      '[0:4 g().]',
    ],
    [
      'a type under TYPE_CHECKING',
      'if TYPE_CHECKING:\n    from m import T\nelse:\n    class T: pass\ndef f(x: T): pass',
      4,
      'T',
      '[1:18 m.T]',
    ],
    [
      'and the value beside it',
      'if TYPE_CHECKING:\n    from m import T\nelse:\n    class T: pass\nT()',
      4,
      'T',
      '[3:10 T#]',
    ],
    // PEP 649: Python evaluates an annotation at the def up to 3.13, and from 3.14 on when it is asked for.
    [
      'an annotation, what stands before it or what the module ends with',
      'from m import T\ndef f(x: T): pass\nclass T: pass',
      1,
      'T',
      '[0:14 m.T, 2:6 T#]',
    ],
    [
      'under the future import, what the module ends with',
      'from __future__ import annotations\nfrom m import T\ndef f(x: T): pass\nclass T: pass',
      2,
      'T',
      '[3:6 T#]',
    ],
    [
      'and so the value of a `type` statement, on every version',
      'from m import T\ntype X = T\nclass T: pass',
      1,
      'T',
      '[2:6 T#]',
    ],
    ['the first name of a dotted read', 'import m as v\nv.go()\ndef v(): pass', 1, 'v', '[0:7 m.]'],
    // Reference, 8.4: the name of an `except` clause is deleted when the handler ends.
    [
      'below the handler, what stands before it',
      'from m import g\ntry:\n    f()\nexcept E as g:\n    pass\ng()',
      5,
      'g',
      '[0:14 m.g]',
    ],
    [
      'in the handler, the exception',
      'from m import g\ntry:\n    f()\nexcept E as g:\n    g()',
      4,
      'g',
      '[3:12]',
    ],
    [
      'below the handler, not what it binds anew',
      'from m import g\ntry:\n    f()\nexcept E as g:\n    g = 1\ng()',
      5,
      'g',
      '[0:14 m.g]',
    ],
    [
      'below `except*` too',
      'from m import g\ntry:\n    f()\nexcept* E as g:\n    pass\ng()',
      5,
      'g',
      '[0:14 m.g]',
    ],
    [
      'in a def made above the handler, in a branch',
      'from m import g\nif c:\n    def h(): return g()\n    try:\n        f()\n    except E as g:\n        pass',
      2,
      'g',
      '[0:14 m.g]',
    ],
    [
      'the builtin where `del` ran, though the wildcard hides it on the other way',
      "if c:\n    from m import g as len\nif d:\n    def f(): return len('')\n    if e:\n        from n import *\n    else:\n        del len",
      3,
      'len',
      '[1:18 m.g unless 5:22, 5:22 n.*, builtin]',
    ],
    // A name that the class body binds too is a local one for Pass B, and is kept for what it can reach.
    [
      'read as a value above the class body`s own binding, the module`s',
      'from m import T\nclass K:\n    a = [T]\n    T = 1',
      2,
      'T',
      '[0:14 m.T]',
    ],
    [
      'read as a value where the class body may not have bound it, both',
      'from m import T\nclass K:\n    if c:\n        T = 1\n    a = [T]',
      4,
      'T',
      '[0:14 m.T, 3:8 K#T.]',
    ],
    [
      'as a default of the class body`s def',
      'from m import T\nclass K:\n    def f(self, x=T): pass\n    T = 1',
      2,
      'T',
      '[0:14 m.T]',
    ],
    [
      'as what a comprehension in the class body goes over',
      'from m import T\nclass K:\n    a = [x for x in T]\n    T = 1',
      2,
      'T',
      '[0:14 m.T]',
    ],
    [
      'as what a comprehension goes over whose own variable has the name',
      'from m import T\nfrom n import T\na = [T for T in T]',
      2,
      'T',
      '[1:14 n.T]',
    ],
    ...['setter', 'getter', 'deleter'].map((part): Row => [
      `\`@y.${part}\`: what stands above the def it decorates`,
      `class P:\n    y = property(f)\n    @y.${part}\n    def y(self): pass`,
      2,
      'y',
      '[1:4 P#y.]',
    ]),
  ])('%s', async (_title, source, row, name, expected) => {
    expect(told(await extract(source), row, name)).toBe(expected);
  });

  // Order says no more than the name does, or cannot say it.
  it.each([
    ['one binding above the read', 'from m import g\ng()', 1, 'g'],
    // Python raises NameError at the call: no run tells what it reaches.
    ['one binding below the read', 'g()\ndef g(): pass', 0, 'g'],
    [
      'two bindings of one target',
      'if c:\n    from m import g\nelse:\n    from m import g\ng()',
      4,
      'g',
    ],
    [
      'a class body`s own name, bound above',
      'class K:\n    def g(self): pass\n    a = g(1)',
      2,
      'g',
    ],
    [
      'a function writes it through `global`',
      'def g(): pass\ndef f():\n    global g\n    g = 1\ng()\ng = 2',
      4,
      'g',
    ],
    ['a name of a def`s own', 'def f():\n    g()\n    def g(): pass', 1, 'g'],
    ['two submodules of one package', 'import a.b\nimport a.c\na.b.f()', 2, 'a'],
    [
      'a private name in a class',
      'def __g(): pass\nclass K:\n    a = __g()\n    __g = 1',
      2,
      '__g',
    ],
    ['a file with a syntax error', 'from m import g\ng()\ndef g(): pass\ndef (', 1, 'g'],
  ])('absent: %s', async (_title, source, row, name) => {
    expect(told(await extract(source), row, name)).toBe('absent');
  });

  it.each([
    ['a class body`s own, bound above', 'from m import T\nclass K:\n    T = 1\n    a = [T]', 3],
    ['a function`s own', 'from m import T\nfrom n import T\ndef f(T):\n    return [T]', 3],
    [
      'a function`s own, in a class',
      'class T: pass\nclass K:\n    def f(self, T): return [T]\n    T = 1',
      2,
    ],
  ])(
    'no site for a local name read as a value of which order says nothing: %s',
    async (_title, source, row) => {
      expect(told(await extract(source), row, 'T')).toBe('');
    },
  );

  it('a class`s base says what its base site says', async () => {
    const { pythonClasses, ...file } = await extract(
      'from m import T\nclass A(T): pass\nclass T: pass',
    );
    expect(told({ ...file }, 1, 'T')).toBe('[0:14 m.T]');
    expect(pythonClasses?.classes.map(({ bases }) => bases.map((b) => saidOf(b.reaches)))).toEqual([
      ['[0:14 m.T]'],
      [],
    ]);
  });
});

// I11: the extractor writes the CALLS edge of a def of the same file itself.
it('a call has the extractor`s CALLS edge only when it can reach that def alone', async () => {
  const { edges } = await extract(
    'def g(): pass\ng()\nfrom m import g\ng()\nif c:\n    def g(): pass\ng()',
  );
  expect(
    edges.filter(({ type }) => type === 'CALLS').map(({ from, to }) => `${from.key} ${to.key}`),
  ).toEqual(['file:k.py:CALL:$root:0 `k.py`/g().']);
});
