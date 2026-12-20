// PythonPathResolver on `C.m()`, the receiver the class itself (BMO-271, controller decision 526). Every
// expected answer is the rule docs' (python-receivers.ts, NAME; python-self.ts, ON THE CLASS and CLASS
// DECORATORS) applied by hand to a hand-built DefinitionLookup; none is read from running code. The rule
// over real Python source is packages/engine/src/python-receivers.test.ts's.
import { makeSymbolFqn } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupImportBinding,
  LookupPythonClass,
  LookupPythonClasses,
  LookupPythonDecorator,
  LookupPythonMember,
  LookupPythonValueType,
  LookupPythonVariable,
  RefSite,
  Resolution,
} from './contract';
import { PythonPathResolver } from './python-path';

const MAIN = 'main.py';
const LIB = 'lib.py';

const member = (name: string, more: Partial<LookupPythonMember> = {}): LookupPythonMember => ({
  name,
  kind: 'def',
  conditional: false,
  ...more,
});
/** A class as a table writes it: its bases by name, its members by name or whole. */
interface Spec extends Partial<Omit<LookupPythonClass, 'bases' | 'members'>> {
  readonly name: string;
  readonly bases?: readonly string[];
  readonly members?: readonly (string | LookupPythonMember)[];
}
interface File {
  readonly classes?: readonly Spec[];
  readonly imports?: readonly LookupImportBinding[];
  readonly variables?: readonly LookupPythonVariable[];
  readonly names?: readonly string[];
  readonly givesBack?: LookupPythonClasses['givesBack'];
}
type World = Readonly<Record<string, File>>;

/** The class entry of `spec`, the `row`-th class of `file`; each def is named by its class. */
function entryOf(file: string, spec: Spec, row: number): LookupPythonClass {
  const { bases = [], members = [], ...more } = spec;
  return {
    position: { row, column: 0 },
    typeFqn: `\`${file}\`/${spec.name}#`,
    container: 'module',
    decorators: [],
    writes: [],
    ...more,
    bases: bases.map((b) => ({ parts: b.split('.'), subscript: false })),
    members: members
      .map((m) => (typeof m === 'string' ? member(m) : m))
      .map((m) => ({
        ...(m.kind === 'def'
          ? { fqn: `\`${file}\`/${spec.name}#${m.name}().`, node: `${file}:${spec.name}.${m.name}` }
          : {}),
        ...m,
      })),
  };
}

function lookupOf(world: World): DefinitionLookup {
  const entries = new Map(
    Object.entries(world).map(([path, f]) => [
      path,
      (f.classes ?? []).map((spec, row) => entryOf(path, spec, row)),
    ]),
  );
  const all = [...entries].flatMap(([path, list]) =>
    list.map((pythonClass) => ({ filePath: wsPath(path), pythonClass })),
  );
  const symbols = new Set([
    ...['type', 'object'].map((name) =>
      makeSymbolFqn({
        form: 'external',
        scheme: 'site',
        package: 'python-stdlib',
        descriptors: [{ kind: 'type', name }],
      }),
    ),
    ...all.flatMap(({ pythonClass: c }) => [c.typeFqn, ...c.members.map((m) => m.fqn)]),
  ]);
  const named = (f: string, n: string): string | undefined => {
    const own = entries.get(f)?.find((c) => c.name === n && c.container === 'module');
    if (own !== undefined) return own.typeFqn;
    if (world[f]?.variables?.some((v) => v.name === n) === true) return `\`${f}\`/${n}.`;
    return world[f]?.names?.includes(n) === true ? `\`${f}\`/${n}().` : undefined;
  };
  return {
    symbolAt: () => undefined,
    symbolNamed: named,
    hasSymbol: (fqn) => symbols.has(fqn),
    isIndexed: (f) => f in world,
    importBindings: (f) => world[f]?.imports ?? [],
    dunderAll: () => undefined,
    pythonClasses: (f) => {
      const file = world[f];
      return (
        file && {
          classes: entries.get(f) ?? [],
          renames: [],
          ...(file.variables && { variables: file.variables }),
          ...(file.givesBack && { givesBack: file.givesBack }),
        }
      );
    },
    pythonSubclassCandidates: (name) =>
      all.filter(({ pythonClass: c }) => c.bases.some((b) => b.parts?.at(-1) === name)),
    pythonAliases: () => [],
  };
}

const from = (module: string, imported: string, local = imported): LookupImportBinding => ({
  module,
  relativeDepth: 0,
  imported,
  local,
});
const SCOPE = `file:${MAIN}:METHOD:f`;
const call = (nameParts: readonly string[], marks: Partial<RefSite> = {}): RefSite => ({
  id: 'call',
  nodeId: 'call',
  filePath: wsPath(MAIN),
  kind: 'call',
  scope: SCOPE,
  position: { row: 9, column: 4 },
  nameParts,
  ...marks,
});
const importSite = (n: number, importBinding: LookupImportBinding): RefSite => ({
  ...call([importBinding.imported ?? importBinding.module]),
  id: `import${String(n)}`,
  nodeId: `import${String(n)}`,
  kind: 'import',
  scope: '$root',
  importBinding,
});

const show = (r: Resolution | undefined): string =>
  r?.target === undefined
    ? `${String(r?.status)} ${String(r?.reason)}`
    : [
        `${r.status} ${r.target.fqn.replace(/\(\)\.$/, '')}`,
        ...(r.candidates ?? []).map((c) => c.fqn.replace(/\(\)\.$/, '')),
      ]
        .join(' | ')
        .replaceAll('`', '');
async function answer(world: World, ...sites: readonly RefSite[]): Promise<string> {
  const resolver = new PythonPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions: lookupOf(world) });
  return show((await resolver.resolve(wsPath(MAIN), sites)).resolutions.at(-1));
}

const NONE = 'unresolved receiver-unknown';
const is = (...parts: readonly string[]): LookupPythonValueType => ({ parts, named: true });
/** What `x.m()` answers, x one of `types`, names of a main.py that imports `names` from lib.py. */
const held = (
  types: readonly LookupPythonValueType[],
  lib: File,
  main: File = {},
  m = 'm',
): Promise<string> =>
  answer(
    {
      [LIB]: lib,
      [MAIN]: {
        ...main,
        imports: [...(lib.classes ?? []).map((c) => from('lib', c.name)), ...(main.imports ?? [])],
      },
    },
    call(['x', m], { boundLocally: true, pythonReceiver: types }),
  );
const C: Spec = { name: 'C', members: ['m'] };

/** The class statement K of main.py at `row`. */
const at = (row: number): LookupPythonValueType => ({
  ...is('K'),
  classAt: { row, column: 0 },
});
/** lib.py's class C with `members`, and the class I of its body. */
const holding = (members: Spec['members'], more: File = {}): File => ({
  ...more,
  classes: [
    { name: 'C', ...(members && { members }) },
    { name: 'I', typeFqn: '`lib.py`/C#I#', container: 'class', members: ['m'] },
  ],
});
const of = (wrapper: string, arg: LookupPythonValueType): LookupPythonValueType => ({
  parts: [wrapper],
  args: [arg],
});
const deco = (name: string, isCall = false): LookupPythonDecorator => ({
  parts: name.split('.'),
  call: isCall,
});
/** `C.m()` when m's decorator derives from a class with `bases` whose statement is `more`. */
const passedOn = (
  more: Partial<Spec>,
  bases: readonly string[] = ['classmethod'],
): Promise<string> =>
  held([is('C')], {
    classes: [
      { name: 'same', bases, members: [member('__get__', { superGet: true })], ...more },
      { name: 'next', bases: ['same'] },
      { name: 'C', members: [member('m', { decorators: [deco('next')] })] },
    ],
  });

describe('C.m(): the name of the class (BMO-271, decision 526b)', () => {
  it.each<readonly [title: string, lib: File, expected: string]>([
    ['a def of its own', { classes: [C] }, 'resolved lib.py/C#m'],
    [
      'an inherited one; a subclass’s override does not matter',
      {
        classes: [
          { name: 'B', members: ['m'] },
          { name: 'C', bases: ['B'] },
          { name: 'D', bases: ['C'], members: ['m'] },
        ],
      },
      'resolved lib.py/B#m',
    ],
    [
      'a nested class, called: an object of it is made',
      {
        classes: [
          { name: 'C', members: [member('m', { kind: 'class', fqn: '`lib.py`/C#m#' })] },
          { name: 'm', typeFqn: '`lib.py`/C#m#', container: 'class' },
        ],
      },
      'resolved lib.py/C#m#',
    ],
    ['a value', { classes: [{ name: 'C', members: [member('m', { kind: 'assign' })] }] }, NONE],
    ['no such name', { classes: [{ name: 'C' }] }, NONE],
    [
      'a base from outside that comes first',
      {
        classes: [
          { name: 'C', bases: ['gone.Out', 'B'] },
          { name: 'B', members: ['m'] },
        ],
      },
      NONE,
    ],
    ['an entry with no such class, declared twice', { classes: [C, C] }, NONE],
  ])('%s', async (_title, lib, expected) => {
    expect(await held([is('C')], lib)).toBe(expected);
  });

  it('a class statement by its place; none there', async () => {
    const main = { classes: [{ ...C, name: 'K' }] };
    expect(await held([at(0)], {}, main)).toBe('resolved main.py/K#m');
    expect(await held([at(5)], {}, main)).toBe(NONE);
  });

  it('a class in the body of another, once, and not written over', async () => {
    const inner = member('I', { kind: 'class', fqn: '`lib.py`/C#I#' });
    const ask = (file: File): Promise<string> => held([is('C', 'I')], file);
    expect(await ask(holding([inner]))).toBe('resolved lib.py/I#m');
    expect(await ask(holding([inner, inner]))).toBe(NONE);
    expect(await ask(holding(['I']))).toBe(NONE);
    expect(await ask(holding([member('I', { kind: 'class' })]))).toBe(NONE);
    expect(
      await ask(holding([inner], { variables: [{ name: 'C', types: [is('C')], writes: ['I'] }] })),
    ).toBe(NONE);
    expect(await held([is('gone', 'I')], holding([inner]))).toBe(NONE);
    // Through another name of the class: what is written on that name, and one that holds either of two.
    const through = (variable: Partial<LookupPythonVariable>): Promise<string> =>
      held(
        [is('S', 'I')],
        holding([inner], { variables: [{ name: 'S', types: [is('C')], ...variable }] }),
        { imports: [from('lib', 'S')] },
      );
    expect(await through({})).toBe('resolved lib.py/I#m');
    expect(await through({ writes: ['I'] })).toBe(NONE);
    expect(await through({ types: [is('C'), is('I')] })).toBe(NONE);
  });

  it('a variable of another file: what it holds, written on or not, and never itself', async () => {
    const ask = (...variables: readonly LookupPythonVariable[]): Promise<string> =>
      held(
        [is('S')],
        { classes: [C, { name: 'D', members: ['m'] }], variables },
        { imports: [from('lib', 'S')] },
      );
    expect(await ask({ name: 'S', types: [is('C')] })).toBe('resolved lib.py/C#m');
    expect(await ask({ name: 'S', types: [is('C')], writes: ['m'] })).toBe(NONE);
    expect(await ask({ name: 'S', types: [is('C'), is('D')] })).toBe(
      'ambiguous lib.py/C#m | lib.py/C#m | lib.py/D#m',
    );
    expect(await ask({ name: 'S', types: [is('C'), {}] })).toBe(NONE);
    expect(await ask({ name: 'S', types: [is('T')] }, { name: 'T', types: [is('S')] })).toBe(NONE);
    // The writes on a name that was read on the way count too.
    const through = { name: 'S', types: [is('T')] };
    expect(await ask(through, { name: 'T', types: [is('C')], writes: ['m'] })).toBe(NONE);
  });

  it('type[C] and typing’s Type[C]: C or a class derived from it; never type[type[C]]', async () => {
    const lib = {
      classes: [C, { name: 'D', bases: ['C'], members: ['m'] }, { name: 'P', bases: ['Protocol'] }],
      imports: [from('typing', 'Protocol')],
    };
    const main = { imports: [from('typing', 'Type'), from('outside', 'Type', 'Other')] };
    const ask = (type: LookupPythonValueType): Promise<string> => held([type], lib, main);
    expect(await ask(of('type', { parts: ['D'] }))).toBe('resolved lib.py/D#m');
    expect(await ask(of('Type', { parts: ['C'] }))).toBe(
      'ambiguous lib.py/C#m | lib.py/C#m | lib.py/D#m',
    );
    expect(await ask(of('Other', { parts: ['D'] }))).toBe(NONE);
    expect(await ask(of('type', of('type', { parts: ['D'] })))).toBe(NONE);
    const shaped = { ...lib, classes: [{ name: 'P', bases: ['Protocol'], members: ['m'] }] };
    expect(await held([of('type', { parts: ['P'] })], shaped, main)).toBe('ambiguous lib.py/P#m');
  });

  it('an object of a class whose name a module binds to another value is refused still', async () => {
    const lib = { classes: [C], variables: [{ name: 'C', types: [is('C'), {}] }] };
    expect(await held([{ parts: ['C'], exact: true }], lib)).toBe(NONE);
    const same = { classes: [C], variables: [{ name: 'C', types: [is('C')], writes: ['z'] }] };
    expect(await held([{ parts: ['C'], exact: true }], same)).toBe('resolved lib.py/C#m');
  });

  it('a private name is mangled with the class around the call', async () => {
    const scope = `${MAIN}:K.go`;
    const ask = (name: string): Promise<string> =>
      answer(
        {
          [MAIN]: {
            classes: [
              { name: 'K', members: [member('go', { node: scope, receiver: 'self' }), '__m'] },
              { name: 'L', members: ['__m'] },
            ],
          },
        },
        call(['x', '__m'], { scope, boundLocally: true, pythonReceiver: [is(name)] }),
      );
    expect(await ask('K')).toBe('resolved main.py/K#__m');
    expect(await ask('L')).toBe(NONE);
  });
});

describe('C.m(): C from an import (BMO-271, decision 526b; decision 278’s dotted rule)', () => {
  const world: World = {
    [LIB]: {
      classes: [C, { name: 'D', members: ['m'] }],
      variables: [{ name: 'S', types: [is('C')] }],
    },
    'again.py': { imports: [from('lib', 'C')] },
    [MAIN]: {},
  };
  const importing = (...bindings: readonly LookupImportBinding[]): Promise<string> =>
    answer(
      { ...world, [MAIN]: { imports: bindings } },
      ...bindings.map((b, n) => importSite(n, b)),
      call(['X', 'm']),
    );
  it('a class, a variable that holds it, either of two, one by two ways', async () => {
    expect(await importing(from('lib', 'C', 'X'))).toBe('resolved lib.py/C#m');
    expect(await importing(from('lib', 'S', 'X'))).toBe('resolved lib.py/C#m');
    expect(await importing(from('lib', 'C', 'X'), from('lib', 'D', 'X'))).toBe(
      'ambiguous lib.py/C#m | lib.py/C#m | lib.py/D#m',
    );
    expect(await importing(from('lib', 'C', 'X'), from('again', 'C', 'X'))).toBe(
      'resolved lib.py/C#m',
    );
    expect(await importing(from('lib', 'C', 'X'), from('gone', 'D', 'X'))).toBe(NONE);
  });
  it('through a module, and through an import of the function', async () => {
    const whole: LookupImportBinding = { module: 'lib', relativeDepth: 0, local: 'lib' };
    expect(
      await answer(
        { ...world, [MAIN]: { imports: [whole] } },
        importSite(0, whole),
        call(['lib', 'C', 'm']),
      ),
    ).toBe('resolved lib.py/C#m');
    const local = { ...importSite(0, from('lib', 'C', 'X')), scope: SCOPE };
    expect(await answer(world, local, call(['X', 'm']))).toBe('resolved lib.py/C#m');
  });
});

describe('C.m(): what may put another value under the name (BMO-271, decision 526c)', () => {
  const meta = (more: Partial<Spec>): File => ({
    classes: [
      { name: 'M', bases: ['type'], ...more },
      { ...C, metaclass: { parts: ['M'], subscript: false } },
    ],
  });
  it.each<readonly [title: string, lib: File, expected: string]>([
    ['a write on the class', { classes: [{ ...C, writes: ['m'], classWrites: ['m'] }] }, NONE],
    ['a write on an object', { classes: [{ ...C, writes: ['m'] }] }, 'resolved lib.py/C#m'],
    [
      'a write on the class whose name is not spelled',
      { classes: [{ ...C, dynamicWrites: true, dynamicClassWrites: true }] },
      'ambiguous lib.py/C#m',
    ],
    [
      'such a write on an object',
      { classes: [{ ...C, dynamicWrites: true }] },
      'resolved lib.py/C#m',
    ],
    ['exec in the body', { classes: [{ ...C, dynamicBody: true }] }, NONE],
    [
      'a write of its module',
      { classes: [C], variables: [{ name: 'C', types: [is('C')], writes: ['m'] }] },
      NONE,
    ],
    ['a plain metaclass', meta({}), 'resolved lib.py/C#m'],
    ['a def m of the metaclass', meta({ members: ['m', '__call__'] }), 'resolved lib.py/C#m'],
    [
      'a property m of it',
      meta({ members: [member('m', { decorators: [{ parts: ['property'], call: false }] })] }),
      NONE,
    ],
    ['a value m of it', meta({ members: [member('m', { kind: 'assign' })] }), NONE],
    ['its __getattribute__', meta({ members: ['__getattribute__'] }), NONE],
    ['its __new__', meta({ members: ['__new__'] }), 'ambiguous lib.py/C#m'],
    ['its own writes of m', meta({ writes: ['m'] }), NONE],
    ['a metaclass nobody can read', meta({ bases: ['gone.Out'] }), NONE],
  ])('%s', async (_title, lib, expected) => {
    expect(await held([is('C')], lib)).toBe(expected);
  });

  const STD = [
    from('dataclasses', 'dataclass'),
    from('typing', 'final'),
    from('outside', 'dataclass', 'other'),
  ];
  const decorated = (
    decorators: readonly LookupPythonDecorator[],
    more: Partial<Spec> = {},
  ): File => ({
    classes: [{ ...C, decorators, ...more }],
    imports: STD,
    names: ['keep', 'make', 'silent'],
    givesBack: [
      { name: 'keep', bare: true },
      { name: 'make', called: true },
    ],
  });
  const KEPT = 'resolved lib.py/C#m';
  it.each<readonly [title: string, lib: File, expected: string]>([
    ['dataclass, called and final', decorated([deco('dataclass', true), deco('final')]), KEPT],
    ['a function that gives it back', decorated([deco('keep')]), KEPT],
    ['one that makes such a function', decorated([deco('make', true)]), KEPT],
    ['the first, called', decorated([deco('keep', true)]), NONE],
    ['the second, not called', decorated([deco('make')]), NONE],
    ['one the file does not list', decorated([deco('silent')]), NONE],
    ['one good, one not', decorated([deco('keep'), deco('silent')]), NONE],
    ['one from outside, whatever its name', decorated([deco('other')]), NONE],
    ['no dotted name', decorated([{ call: false }]), NONE],
  ])('a class under %s', async (_title, lib, expected) => {
    expect(await held([is('C')], lib)).toBe(expected);
  });

  /** `C.__x__()`, C under `decorator`; C itself defines it unless it has `bases`. */
  const special = (decorator: string, bases: readonly string[] = []): Promise<string> =>
    held(
      [is('C')],
      {
        ...decorated([]),
        classes: [
          { name: 'B', members: ['__x__'] },
          {
            name: 'C',
            bases,
            decorators: [deco(decorator)],
            members: bases.length > 0 ? [] : ['__x__'],
          },
        ],
      },
      {},
      '__x__',
    );
  it('a special name: only a marker, or a filler on the class that defines it', async () => {
    expect(await special('final')).toBe('resolved lib.py/C#__x__');
    expect(await special('dataclass')).toBe('resolved lib.py/C#__x__');
    expect(await special('keep')).toBe(NONE);
    expect(await special('final', ['B'])).toBe('resolved lib.py/B#__x__');
    expect(await special('dataclass', ['B'])).toBe(NONE);
  });

  it('a method under a class that only passes on classmethod or staticmethod', async () => {
    expect(await passedOn({})).toBe('resolved lib.py/C#m');
    expect(await passedOn({}, ['staticmethod'])).toBe('resolved lib.py/C#m');
    expect(await passedOn({}, ['property'])).toBe(NONE);
    expect(await passedOn({}, ['classmethod', 'gone.Out'])).toBe(NONE);
    expect(await passedOn({ members: ['__get__'] })).toBe(NONE);
    expect(await passedOn({ decorators: [deco('keep')] })).toBe(NONE);
    expect(await passedOn({ metaclass: { parts: ['type'], subscript: false } })).toBe(NONE);
    expect(await passedOn({ dynamicBody: true })).toBe(NONE);
  });
});
