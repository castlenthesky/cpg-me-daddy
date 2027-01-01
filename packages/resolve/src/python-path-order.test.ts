// RefSite.reaches in python-path (C-RESOLVE, loop 15 decision 764): what order says a name can reach decides
// alone. Every expected answer is that decision's text, or the doc of resolveReached and of stdlibName, applied
// by hand to a lookup made by hand. What the extractor says of real programs, and the links that follow, is
// packages/engine/src/engine-python-order.test.ts.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupPythonClass,
  LookupPythonReach,
  RefSite,
  Resolution,
} from './contract';
import { PythonPathResolver } from './python-path';

const FILE = 'app.py';
/** The module-level names of each file. `app.py` binds its own again, which alone would decide. */
const FILES: Readonly<Record<string, readonly string[]>> = {
  [FILE]: ['g', 'T', 'ABC', 'Protocol'],
  'm.py': ['g'],
  'n.py': ['g'],
  'without.py': ['other'],
  'has.py': ['T'],
};
const fqn = (file: string, name: string): string => `\`${file}\`/${name}().`;
const classFqn = (file: string, name: string): string => `\`${file}\`/${name}#`;
const symbolOf = (file: string, name: string): string =>
  (file === 'has.py' ? classFqn : fqn)(file, name);

const classOf = (
  file: string,
  name: string,
  method: string,
  bases: LookupPythonClass['bases'],
): LookupPythonClass => ({
  name,
  position: { row: 0, column: 6 },
  typeFqn: classFqn(file, name),
  container: 'module',
  decorators: [],
  bases,
  members: [
    {
      name: method,
      kind: 'def',
      conditional: false,
      fqn: `${classFqn(file, name)}${method}().`,
      node: `${file}:${name}.${method}`,
      receiver: 'self',
    },
  ],
  writes: [],
});

/** The lookup; `bases`: those of the class A of `app.py`, whose method f calls `self.go()`. */
function lookupOf(bases: LookupPythonClass['bases'] = []): DefinitionLookup {
  const classes = new Map([
    [FILE, [classOf(FILE, 'A', 'f', bases)]],
    ['has.py', [classOf('has.py', 'T', 'go', [])]],
  ]);
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) =>
      (FILES[file] ?? []).includes(name) ? symbolOf(file, name) : undefined,
    // A builtin has a SYMBOL once some file calls it; none here calls `abs`.
    hasSymbol: (symbol) => !symbol.includes('`abs'),
    isIndexed: (file) => file in FILES,
    importBindings: () => [],
    dunderAll: () => undefined,
    pythonClasses: (file) => ({ classes: classes.get(file) ?? [], renames: [] }),
    pythonSubclassCandidates: () => [],
    pythonAliases: () => [],
  };
}

const ask = async (site: Partial<RefSite>, lookup = lookupOf()): Promise<Resolution[]> => {
  const resolver = new PythonPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookup });
  const call: RefSite = {
    id: 's',
    nodeId: 's',
    filePath: wsPath(FILE),
    kind: 'call',
    scope: '$root',
    position: { row: 9, column: 0 },
    nameParts: ['g'],
    ...site,
  };
  return [...(await resolver.resolve(wsPath(FILE), [call])).resolutions];
};

/** `resolved m.py g`, `ambiguous m.py g, n.py g`, or the status and its reason. */
const show = ({ status, reason, target, candidates }: Resolution): string => {
  const named = candidates ?? (target === undefined ? [] : [target]);
  const all = named.map((t) => t.fqn.replace(/^`(.*)`\//, '$1 ').replace(/\(\)\.$/, ''));
  return [status, ...(reason === undefined ? [] : [reason]), all.join(', ')].join(' ').trim();
};

const place = (row: number) => ({ row, column: 0 });
const def = (row: number): LookupPythonReach => ({ position: place(row), fqn: fqn(FILE, 'g') });
const from = (row: number, module: string, imported = 'g'): LookupPythonReach => ({
  position: place(row),
  binding: { module, relativeDepth: 0, imported, local: imported },
});
const whole = (row: number, module: string): LookupPythonReach => ({
  position: place(row),
  binding: { module, relativeDepth: 0, local: 'v', aliased: true },
});
const BUILTIN: LookupPythonReach = { builtin: true };

type Row = readonly [
  title: string,
  name: string,
  reaches: readonly LookupPythonReach[],
  expected: string,
];

const ROWS: readonly Row[] = [
  ['the one def', 'g', [def(0)], 'resolved app.py g'],
  ['the one import', 'g', [from(0, 'm')], 'resolved m.py g'],
  ['two imports of one def', 'g', [from(0, 'm'), from(1, 'm')], 'resolved m.py g'],
  ['several', 'g', [def(0), from(1, 'm')], 'ambiguous app.py g, m.py g'],
  ['one beside the builtin', 'g', [def(0), BUILTIN], 'ambiguous app.py g'],
  ['one beside a module not found', 'g', [def(0), from(1, 'gone')], 'ambiguous app.py g'],
  ['the builtin alone', 'len', [BUILTIN], 'external builtin site:python-stdlib`len'],
  ['a builtin alone that no file calls: no SYMBOL', 'abs', [BUILTIN], 'external builtin'],
  ['one beside a loop variable', 'g', [def(0), { position: place(1) }], 'unresolved no-definition'],
  ['none', 'g', [], 'unresolved no-definition'],
  [
    'the import, not its fallback (decision 166)',
    'g',
    [from(0, 'm'), { ...def(1), fallback: true }],
    'resolved m.py g',
  ],
  [
    'the fallback of an import that is not found',
    'g',
    [from(0, 'gone'), { ...def(1), fallback: true }],
    'ambiguous app.py g',
  ],
  [
    'a wildcard that gives the name, which hides what ran before it',
    'g',
    [{ ...def(0), unless: [place(1)] }, from(1, 'n', '*')],
    'resolved n.py g',
  ],
  [
    'a wildcard that does not give it',
    'g',
    [{ ...def(0), unless: [place(1)] }, from(1, 'without', '*')],
    'resolved app.py g',
  ],
  [
    'a wildcard whose module is not found: it may give it',
    'g',
    [{ ...def(0), unless: [place(1)] }, from(1, 'gone', '*')],
    'ambiguous app.py g',
  ],
  ['a wildcard on one way only', 'g', [def(0), from(1, 'n', '*')], 'ambiguous app.py g, n.py g'],
  ['a dotted name through one module', 'v.g', [whole(0, 'm')], 'resolved m.py g'],
  ['a dotted name through two', 'v.g', [whole(0, 'm'), whole(1, 'n')], 'ambiguous m.py g, n.py g'],
  [
    'a dotted name through two, one of them not found',
    'v.g',
    [whole(0, 'm'), whole(1, 'gone')],
    'ambiguous m.py g',
  ],
  [
    'a dotted name that may be read through something other than an import',
    'v.g',
    [whole(0, 'm'), def(1)],
    'unresolved receiver-unknown',
  ],
];

describe('PythonPathResolver: what order says a name can reach (decision 764)', () => {
  it.each(ROWS)('%s', async (_title, name, reaches, expected) => {
    const answers = await ask({ nameParts: name.split('.'), reaches });
    expect(answers.map(show)).toEqual([expected]);
  });

  it.each(ROWS)('%s, whatever else the site says', async (_title, name, reaches, expected) => {
    const answers = await ask({
      nameParts: name.split('.'),
      reaches,
      boundLocally: true,
      builtin: 'certain',
    });
    expect(answers.map(show)).toEqual([expected]);
  });
});

describe('PythonSelfRule: a base is what its name can reach where the class stands', () => {
  const T = { parts: ['T'], subscript: false, reaches: [from(0, 'has', 'T')] };
  /** `self.go()` in a class with the base `name`, then T, which has the method. */
  const inherited = async (
    name: string,
    reaches: readonly LookupPythonReach[],
  ): Promise<string[]> => {
    const lookup = lookupOf([{ parts: [name], subscript: false, reaches }, T]);
    const site = { nameParts: ['self', 'go'], scope: `${FILE}:A.f` };
    return (await ask(site, lookup)).map(show);
  };

  it('the import above, though the file binds the name again', async () => {
    expect(await inherited('ABC', [from(0, 'abc', 'ABC')])).toEqual(['resolved has.py T#go']);
  });

  it('one class of the library by either of two imports', async () => {
    const reaches = [from(0, 'typing', 'Protocol'), from(1, 'typing_extensions', 'Protocol')];
    expect(await inherited('Protocol', reaches)).toEqual(['resolved has.py T#go']);
  });

  it('no known class where something else can stand there', async () => {
    const reaches = [from(0, 'abc', 'ABC'), { position: place(1) }];
    expect(await inherited('ABC', reaches)).toEqual(['unresolved receiver-unknown']);
  });
});
