// PythonPathResolver on `RefSite.pythonReceiver` and a file's `variables` (BMO-265, controller decision
// 506). Every expected answer is PythonReceiverRule's doc (python-receivers.ts) applied by hand to a
// hand-built DefinitionLookup that records every read; none is read from running code. The rule over
// real Python source is packages/engine/src/python-receivers.test.ts's. C-RESOLVE INV-1 (one answer per
// site, same order and ids), INV-13 (a target's fqn satisfies hasSymbol) and INV-27 (another file is
// read through the lookup alone).
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupImportBinding,
  LookupPythonClass,
  LookupPythonMember,
  LookupPythonValueType,
  LookupPythonVariable,
  RefSite,
  Resolution,
} from './contract';
import { PythonPathResolver } from './python-path';

const MAIN = 'main.py';
const fqnOf = (file: string, name: string): string => `\`${file}\`/${name}`;

/** An undecorated def `name` of class `owner`. */
const def = (file: string, owner: string, name: string): LookupPythonMember => ({
  name,
  kind: 'def',
  conditional: false,
  fqn: fqnOf(file, `${owner}#${name}().`),
  node: `${file}:${owner}.${name}`,
  receiver: 'self',
});
/** A module-level class of `file`: its bases by name, its defs by name. */
const klass = (
  file: string,
  name: string,
  bases: readonly string[],
  defs: readonly string[],
  more: Partial<LookupPythonClass> = {},
): LookupPythonClass => ({
  name,
  position: { row: 0, column: 0 },
  typeFqn: fqnOf(file, `${name}#`),
  container: 'module',
  decorators: [],
  bases: bases.map((b) => ({ parts: [b], subscript: false })),
  members: defs.map((d) => def(file, name, d)),
  writes: [],
  ...more,
});

interface File {
  readonly classes?: readonly LookupPythonClass[];
  readonly imports?: readonly LookupImportBinding[];
  readonly variables?: readonly LookupPythonVariable[];
  readonly names?: readonly string[];
}
type World = Readonly<Record<string, File>>;

function lookupOf(
  world: World,
  without: { readonly symbols?: readonly string[]; readonly channel?: true } = {},
): { readonly lookup: DefinitionLookup; readonly reads: string[] } {
  const reads: string[] = [];
  const classes = Object.entries(world).flatMap(([path, f]) =>
    (f.classes ?? []).map((pythonClass) => ({ path, pythonClass })),
  );
  const named = (f: string, n: string): string | undefined => {
    if (world[f]?.classes?.some((c) => c.name === n) === true) return fqnOf(f, `${n}#`);
    if (world[f]?.variables?.some((v) => v.name === n) === true) return fqnOf(f, `${n}.`);
    return world[f]?.names?.includes(n) === true ? fqnOf(f, `${n}().`) : undefined;
  };
  const symbols = new Set(
    classes.flatMap(({ pythonClass: c }) => [c.typeFqn, ...c.members.map((m) => m.fqn)]),
  );
  const base: DefinitionLookup = {
    symbolAt: () => undefined,
    symbolNamed: (f, n) => (reads.push(`symbolNamed ${f}`), named(f, n)),
    hasSymbol: (fqn) => symbols.has(fqn) && without.symbols?.includes(fqn) !== true,
    isIndexed: (f) => f in world,
    importBindings: (f) => (reads.push(`importBindings ${f}`), world[f]?.imports ?? []),
    dunderAll: () => undefined,
  };
  if (without.channel === true) return { lookup: base, reads };
  return {
    reads,
    lookup: {
      ...base,
      pythonClasses: (f) => {
        reads.push(`pythonClasses ${f}`);
        const file = world[f];
        return file === undefined
          ? undefined
          : {
              classes: file.classes ?? [],
              renames: [],
              ...(file.variables !== undefined ? { variables: file.variables } : {}),
            };
      },
      pythonSubclassCandidates: (name) =>
        classes
          .filter(({ pythonClass: c }) => c.bases.some((b) => b.parts?.at(-1) === name))
          .map(({ path, pythonClass }) => ({ filePath: wsPath(path), pythonClass })),
      pythonAliases: () => [],
    },
  };
}

const from = (module: string, imported: string, local = imported): LookupImportBinding => ({
  module,
  relativeDepth: 0,
  imported,
  local,
});

const site = (n: number, marks: Partial<RefSite> = {}): RefSite => ({
  id: `file:${MAIN}:CALL:f:${String(n)}`,
  nodeId: `file:${MAIN}:CALL:f:${String(n)}`,
  filePath: wsPath(MAIN),
  kind: 'call',
  scope: `file:${MAIN}:METHOD:f`,
  position: { row: n, column: 4 },
  nameParts: ['x', 'save'],
  boundLocally: true,
  ...marks,
});
const typed = (n: number, ...pythonReceiver: readonly LookupPythonValueType[]): RefSite =>
  site(n, { pythonReceiver });
const made = (...parts: readonly string[]): LookupPythonValueType => ({ parts, exact: true });
const noted = (...parts: readonly string[]): LookupPythonValueType => ({ parts });

async function answers(
  sites: readonly RefSite[],
  lookup: DefinitionLookup,
): Promise<readonly Resolution[]> {
  const resolver = new PythonPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookup });
  return (await resolver.resolve(wsPath(MAIN), sites)).resolutions;
}
const show = (r: Resolution): string =>
  r.target === undefined
    ? `${r.status} ${String(r.reason)}`
    : [
        `${r.status} ${r.target.fqn} ${String(r.target.filePath)} ${String(r.confidence)}`,
        ...(r.candidates ?? []).map((c) => `${c.fqn} ${String(c.filePath)}`),
      ].join(' | ');
const NONE = 'unresolved receiver-unknown';

const WORLD: World = {
  'lib.py': {
    classes: [
      klass('lib.py', 'Base', [], ['save', 'only']),
      klass('lib.py', 'Child', ['Base'], ['save']),
      klass('lib.py', 'Other', [], ['save']),
      klass('lib.py', 'Wrapped', [], ['save']),
      klass('lib.py', 'Torn', [], ['save'], { damaged: true }),
      klass('lib.py', 'Twice', [], ['save']),
      klass('lib.py', 'Twice', [], ['save']),
    ],
    variables: [{ name: 'Wrapped', types: [made('undefined')] }],
    names: ['build'],
  },
  [MAIN]: {
    imports: [
      from('lib', 'Base'),
      from('lib', 'Child'),
      from('lib', 'Other'),
      from('lib', 'Torn'),
      from('lib', 'Twice'),
      from('lib', 'build'),
      from('typing', 'Optional'),
      from('state', 'shared'),
      from('state', 'loose'),
      from('state', 'hooked'),
      from('outside', 'External'),
      from('lib', 'Other', 'Mine'),
      from('lib', 'Wrapped'),
    ],
    variables: [{ name: 'Mine', types: [made('undefined')] }],
    names: ['helper'],
  },
  'state.py': {
    imports: [from('lib', 'Child', 'Kid')],
    variables: [
      { name: 'hooked', types: [made('Kid')], writes: ['save'] },
      { name: 'loose', types: [made('Kid'), {}] },
      { name: 'shared', types: [made('Kid')] },
    ],
  },
};
const SAVE = (owner: string): string => `\`lib.py\`/${owner}#save(). lib.py`;
/** An ambiguous answer on the first owner's save; BMO-266: each owner's save is a candidate, in `order`. */
const anyOf = (target: string, ...order: readonly string[]): string =>
  [`ambiguous ${SAVE(target)} 0.5`, ...order.map(SAVE)].join(' | ');

describe('PythonPathResolver: a receiver whose class the source names (BMO-265, decision 506)', () => {
  it('answers each site in order, resolved at 0.8 and ambiguous at 0.5, as python-path (INV-1)', async () => {
    const sites = [typed(0, made('Base')), typed(1, noted('Base')), typed(2, {}), site(3)];
    expect(await answers(sites, lookupOf(WORLD).lookup)).toEqual([
      {
        refId: sites[0]?.id,
        status: 'resolved',
        target: { fqn: '`lib.py`/Base#save().', filePath: 'lib.py' },
        resolvedBy: 'python-path',
        confidence: 0.8,
      },
      {
        refId: sites[1]?.id,
        status: 'ambiguous',
        target: { fqn: '`lib.py`/Base#save().', filePath: 'lib.py' },
        // BMO-266 (INV-31): Child derives from Base and overrides save.
        candidates: [
          { fqn: '`lib.py`/Base#save().', filePath: 'lib.py' },
          { fqn: '`lib.py`/Child#save().', filePath: 'lib.py' },
        ],
        resolvedBy: 'python-path',
        confidence: 0.5,
      },
      ...sites.slice(2).map((s) => ({
        refId: s.id,
        status: 'unresolved',
        resolvedBy: 'python-path',
        confidence: 0,
        reason: 'receiver-unknown',
      })),
    ]);
  });

  it.each<readonly [title: string, types: readonly LookupPythonValueType[], expected: string]>([
    ['two values of one class', [made('Child'), noted('Child')], `resolved ${SAVE('Child')} 0.8`],
    [
      'two classes: the first value, and both are candidates',
      [made('Other'), made('Child')],
      anyOf('Other', 'Child', 'Other'),
    ],
    [
      'a built class adds no override: the object is of that class',
      [made('Other'), made('Base')],
      anyOf('Other', 'Base', 'Other'),
    ],
    [
      'an annotated class adds its overrides, beside another value',
      [made('Other'), noted('Base')],
      anyOf('Other', 'Base', 'Child', 'Other'),
    ],
    [
      'one class, built and annotated: the annotated value may be of a subclass',
      [made('Base'), noted('Base')],
      anyOf('Base', 'Base', 'Child'),
    ],
    [
      'an override that is another value’s own def: one candidate',
      [noted('Child'), noted('Base')],
      anyOf('Child', 'Base', 'Child'),
    ],
    [
      'an overridden class that has an outside value beside it',
      [noted('str'), noted('Base')],
      anyOf('Base', 'Base', 'Child'),
    ],
    ['a value nobody can read', [made('Child'), {}], NONE],
    [
      'a class that has an outside value beside it',
      [noted('str'), noted('Child')],
      `ambiguous ${SAVE('Child')} 0.5`,
    ],
    ['outside values alone', [noted('str')], NONE],
    ['a call of a name nobody binds, beside a class', [made('next'), made('Child')], NONE],
    ['a call of an outside import, beside a class', [made('External'), made('Child')], NONE],
    [
      'an outside import as an annotation, beside a class',
      [noted('External'), noted('Child')],
      `ambiguous ${SAVE('Child')} 0.5`,
    ],
    ['a class whose name the calling file binds to a value', [made('Mine')], NONE],
    ['a class whose name its own file binds to a value', [made('Wrapped')], NONE],
    ['a function of the workspace', [made('build')], NONE],
    ['a damaged class', [made('Torn')], NONE],
    ['a class declared twice', [made('Twice')], NONE],
    [
      'what the annotation says when the call is no class',
      [{ ...made('build'), declared: [noted('Child')] }],
      `resolved ${SAVE('Child')} 0.8`,
    ],
    [
      'the built class before the annotation',
      [{ ...made('Child'), declared: [noted('Other')] }],
      `resolved ${SAVE('Child')} 0.8`,
    ],
    ['an annotation nobody can read', [{ ...made('build'), declared: [{}] }], NONE],
    [
      "typing's Optional",
      [{ parts: ['Optional'], args: [noted('Child')] }],
      `resolved ${SAVE('Child')} 0.8`,
    ],
    ['a wrapper that is not typing’s', [{ parts: ['build'], args: [noted('Child')] }], NONE],
    [
      'a wrapper that is not typing’s, beside a class',
      [{ parts: ['build'], args: [noted('Child')] }, made('Child')],
      NONE,
    ],
    ['a name the file binds to no class, beside a class', [noted('helper'), noted('Child')], NONE],
    [
      'a function the calling function imports, beside a class',
      [{ ...noted('tool'), binding: from('lib', 'build', 'tool') }, noted('Child')],
      NONE,
    ],
    [
      'a relative import that finds no file, beside a class: it is the project’s own',
      [
        { ...noted('Gone'), binding: { ...from('gone', 'Gone'), relativeDepth: 1 } },
        noted('Child'),
      ],
      NONE,
    ],
    ['a wrapper the file does not bind', [{ parts: ['Union'], args: [noted('Child')] }], NONE],
    [
      'an import of the function, before the module’s of that name',
      [{ ...made('Other'), binding: from('lib', 'Child', 'Other') }],
      `resolved ${SAVE('Child')} 0.8`,
    ],
    [
      'an import of the function from outside the project',
      [{ ...made('Child'), binding: from('outside', 'Child') }],
      NONE,
    ],
  ])('%s', async (_title, types, expected) => {
    expect((await answers([typed(0, ...types)], lookupOf(WORLD).lookup)).map(show)).toEqual([
      expected,
    ]);
  });

  it('a name that a wildcard import may bind is never outside the project', async () => {
    const main = WORLD[MAIN];
    const star = {
      ...WORLD,
      [MAIN]: { ...main, imports: [...(main?.imports ?? []), from('gone', '*')] },
    };
    const sites = [typed(0, noted('str'), noted('Child'))];
    expect((await answers(sites, lookupOf(star).lookup)).map(show)).toEqual([NONE]);
  });

  it('a computed receiver is answered alike', async () => {
    const computed = site(0, {
      nameParts: ['save'],
      computedReceiver: true,
      pythonReceiver: [made('Child')],
    });
    const { pythonReceiver: _, ...bare } = computed;
    expect(
      (await answers([computed, { ...bare, id: 'b' }], lookupOf(WORLD).lookup)).map(show),
    ).toEqual([`resolved ${SAVE('Child')} 0.8`, NONE]);
  });

  it('never names a def that has no SYMBOL (INV-13), nor answers without the class channel', async () => {
    const sites = [typed(0, made('Base'))];
    const ghost = lookupOf(WORLD, { symbols: ['`lib.py`/Base#save().'] }).lookup;
    expect((await answers(sites, ghost)).map(show)).toEqual([NONE]);
    expect((await answers(sites, lookupOf(WORLD, { channel: true }).lookup)).map(show)).toEqual([
      NONE,
    ]);
  });
});

const imported = (n: number, name: string, marks: Partial<RefSite> = {}): RefSite => {
  const { boundLocally: _, ...bare } = site(n, { nameParts: [name, 'save'], ...marks });
  return bare;
};
const importSite = (n: number, name: string): RefSite => ({
  id: `file:${MAIN}:IMPORT:$root:${String(n)}`,
  nodeId: `file:${MAIN}:IMPORT:$root:${String(n)}`,
  filePath: wsPath(MAIN),
  kind: 'import',
  scope: '$root',
  position: { row: n, column: 0 },
  nameParts: [name],
  importBinding: { module: 'state', relativeDepth: 0, imported: name, local: name },
});

describe('PythonPathResolver: an imported module-level variable (BMO-265, decision 506a)', () => {
  it('reads the variable’s values in its own file, through the lookup (INV-27)', async () => {
    const { lookup, reads } = lookupOf(WORLD);
    const sites = [
      importSite(0, 'shared'),
      importSite(1, 'loose'),
      importSite(1, 'hooked'),
      imported(2, 'shared'),
      imported(3, 'loose'),
      imported(4, 'shared', { pythonReceiver: [{}] }),
      imported(5, 'shared', { nameParts: ['shared', 'x', 'save'] }),
      imported(6, 'hooked'),
      imported(7, 'hooked', { nameParts: ['hooked', 'only'] }),
    ];
    expect((await answers(sites, lookup)).slice(3).map(show)).toEqual([
      `resolved ${SAVE('Child')} 0.8`,
      NONE,
      NONE,
      NONE,
      NONE,
      'resolved `lib.py`/Base#only(). lib.py 0.8',
    ]);
    expect(reads).toEqual(
      expect.arrayContaining([
        'pythonClasses state.py',
        'importBindings state.py',
        'pythonClasses lib.py',
      ]),
    );
  });
});
