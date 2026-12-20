// BMO-272 (controller decision 530): what ts-path answers for a call through a parameter of a class's
// constructor. Every expected answer is worked out by hand from decision 530, C-EXTRACT's CONSTRUCTOR USES,
// the rules in ts-constructors.ts's header and ECMA-262, over a hand-built DefinitionLookup, never from
// running the resolver:
// - 13.3.5.1, 13.3.7.1, 15.7.14: the parameter holds what some `new` or `super` gives its place, and a class
//   that writes no constructor passes on all it is given;
// - 16.2.1.6: an import binds what the module exports under the name, through every re-export;
// - 530b: one construction the workspace does not show, or one value it does not tell, refuses;
// - 530c: so does a class that a package's entry gives to code outside.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeMember,
  ModuleExport,
  RefSite,
  Resolution,
} from './contract';
import { TsPathResolver } from './ts-path';
import type { PackageJsonFields, TsConfigUnknown } from './ts-project';

type Value =
  | string
  | (Pick<LookupTypeMember, 'type' | 'path' | 'named' | 'by' | 'certain' | 'settled' | 'nullable'> &
      Partial<Pick<LookupTypeMember, 'static' | 'kind' | 'fqn'>>);
interface FileSpec {
  /** The module-level SYMBOLs less the file: `f().`, `C#`, `o.`. */
  readonly symbols?: string;
  readonly exports?: readonly ModuleExport[];
  readonly commonJs?: true;
  /** `<local> = <module>[ <imported>[ re-exported]]`. */
  readonly imports?: readonly string[];
  /** Per owner and name, `C#new (0)`: the entries. */
  holds?: Readonly<Record<string, readonly Value[]>>;
  /** Per class, the names it extends. */
  readonly bases?: Readonly<Record<string, readonly string[]>>;
}
type Files = Record<string, FileSpec>;

const fqn = (file: string, rest: string): string => `\`${file}\`/${rest}`;
const words = (text = ''): string[] => text.split(' ').filter(Boolean);
const own = (...names: string[]): ModuleExport[] => names.map((name) => ({ name, local: name }));

function bindingOf(text: string): ImportBindingRef {
  const [local = '', , module = '', imported, reexport] = words(text);
  return {
    module,
    relativeDepth: 0,
    local,
    ...(imported === undefined ? {} : { imported }),
    ...(reexport === undefined ? {} : { reexport: true as const }),
  };
}

function entryOf(file: string, name: string, held: Value): LookupTypeMember {
  const base = { name, static: true, filePath: wsPath(file) } as const;
  if (typeof held === 'string') return { ...base, kind: 'method', fqn: fqn(file, held) };
  const type = /[.#]$/.test(held.type ?? '') ? fqn(file, held.type ?? '') : held.type;
  return {
    ...base,
    kind: 'property',
    // A method a class declares is no write.
    ...(held.kind !== 'method' && { overwritten: true as const }),
    ...held,
    ...(type === undefined ? {} : { type }),
  };
}

function lookup(files: Files): DefinitionLookup {
  const named = (file: string, name: string): string[] =>
    words(files[file]?.symbols)
      .filter((symbol) => symbol.replace(/(?:\(\))?[.#]$/, '') === name)
      .map((symbol) => fqn(file, symbol));
  const entries = Object.entries(files).flatMap(([file, { holds = {} }]) =>
    Object.entries(holds).flatMap(([key, values]) => {
      const [owner = '', name = ''] = words(key);
      const typeFqn = owner.startsWith('*') ? owner : fqn(file, owner);
      return values.map((held) => ({ typeFqn, entry: entryOf(file, name, held) }));
    }),
  );
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => named(file, name)[0],
    symbolsNamed: named,
    hasSymbol: () => true,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => (files[file]?.imports ?? []).map(bindingOf),
    dunderAll: () => undefined,
    moduleExports: (file) => {
      const spec = files[file];
      if (spec === undefined) return undefined;
      const { exports = [], commonJs } = spec;
      return { entries: exports, complete: true, ...(commonJs && { commonJs }) };
    },
    definerExported: (file, name) =>
      (files[file]?.exports ?? []).some((entry) => entry.local === name),
    typeMembers: (owner, name) =>
      entries.filter((e) => e.typeFqn === owner && e.entry.name === name).map((e) => e.entry),
    typeBases: (typeFqn) =>
      Object.entries(files).flatMap(([file, { bases = {} }]) =>
        Object.entries(bases).flatMap(([type, names]) =>
          fqn(file, type) === typeFqn
            ? [{ filePath: wsPath(file), bases: names, complete: true }]
            : [],
        ),
      ),
    declaredReturns: () => [],
  };
}

const UNREAD: TsConfigUnknown = { kind: 'unknown', reason: 'invalid JSON' };
type Packages = Readonly<Record<string, Partial<PackageJsonFields> | TsConfigUnknown>>;

/** The answer for one call site of its class's file: `<target>[ | <candidate>..]`, sorted, else its reason. */
async function answer(
  files: Files,
  site: Partial<RefSite> = AT_0,
  packages: Packages = {},
): Promise<string> {
  const { status, target, candidates, reason } = await resolutionOf(files, site, packages);
  if (target === undefined) return `${status} ${reason ?? 'no reason'}`;
  const all = [target, ...(candidates ?? [])].map((c) => c.fqn.replaceAll('`', ''));
  return [...new Set(all)].toSorted().join(' | ');
}

/** The one resolution of a call site of its class's file. */
async function resolutionOf(
  files: Files,
  site: Partial<RefSite>,
  packages: Packages,
): Promise<Resolution> {
  const packageJsons = new Map(
    Object.entries(packages).map(([dir, fields]) => [dir, { kind: 'package' as const, ...fields }]),
  );
  const resolver = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons, workspacePackages: new Map() },
  });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const file = wsPath(/`(.*)`/.exec(site.receiverType ?? '')?.[1] ?? C);
  const nodeId = `file:${file}:CALL:$root:0`;
  const ref: RefSite = {
    id: `${nodeId}#0`,
    nodeId,
    filePath: file,
    kind: 'call',
    scope: `file:${file}:MODULE`,
    position: { row: 1, column: 4 },
    nameParts: ['r', 'm'],
    ...site,
  };
  const [got, more] = (await resolver.resolve(file, [ref])).resolutions;
  if (got === undefined || more !== undefined) throw new Error('expected 1 resolution');
  return got;
}

const C = 'src/c.ts';
const MAIN = 'src/main.ts';
const REFUSED = 'unresolved receiver-unknown';
/** `r.m()` in the constructor of C, r its first parameter, and its second. */
const AT_0 = { receiverType: fqn(C, 'C#'), receiverPath: ['(0)'] } as const;
const AT_1 = { receiverType: fqn(C, 'C#'), receiverPath: ['(1)'] } as const;
const ONE = `${MAIN}/one.m().`;
const TWO = `${MAIN}/two.m().`;
const BOTH = `${ONE} | ${TWO}`;
const THREE = 'src/s.ts/three.m().';

const OBJECTS: FileSpec = {
  symbols: 'one. two. f(). X# Y#',
  holds: { 'one. m': ['one.m().'], 'two. m': ['two.m().'], 'one. in': [{ type: 'two.' }] },
};
/** main.ts: the objects one and two, what it imports and what it does with the classes. */
const main = (
  imports: readonly string[],
  holds: NonNullable<FileSpec['holds']>,
  spec: FileSpec = {},
): FileSpec => ({ ...OBJECTS, imports, ...spec, holds: { ...OBJECTS.holds, ...holds } });
const one = (by = 'C'): Value => ({ type: 'one.', by });
const two = (by = 'C'): Value => ({ type: 'two.', by });
const CLASS: FileSpec = { symbols: 'C#', exports: own('C') };
const IMPORT = ['C = ./c.js C'];
/** C in c.ts, and main.ts, which constructs it with `one` and does what `holds` says too. */
const withOne = (
  holds: NonNullable<FileSpec['holds']> = {},
  others: Files = {},
  imports: readonly string[] = [],
): Files => ({
  [C]: CLASS,
  [MAIN]: main([...IMPORT, ...imports], { '*new/c C(0)': [one()], ...holds }),
  ...others,
});

/** main.ts, which also constructs what b.ts exports as `name`. */
const usesOfB = (name: string) =>
  main([...IMPORT, `K = ./b.js ${name}`], {
    '*new/c C(0)': [one()],
    [`*new/b ${name}(0)`]: [two('K')],
  });

/** A file that gives on all that b.ts or c.ts exports. */
const allOf = (from: 'b' | 'c'): FileSpec => ({
  imports: [`* = ./${from}.js * re-exported`],
  holds: { [`*new/${from} *=`]: [{ by: `./${from}.js` }] },
});

/** c.ts itself holds an entry named `key`. */
const inOwnFile = (name: string): Files => ({
  ...withOne(),
  [C]: { ...CLASS, holds: { [name]: [{}] } },
});

/** s.ts: S extends C, with what it holds. */
const sub = (holds: NonNullable<FileSpec['holds']>, more: FileSpec = {}): FileSpec => ({
  symbols: 'S#',
  exports: own('S'),
  imports: IMPORT,
  bases: { 'S#': ['C'] },
  ...more,
  holds: { '*new/c C()': [{ type: 'S#', by: 'C' }], ...holds },
});

/** The class `name` gives its base the first parameter of its own constructor. */
const passesOn = (name: string) => ({
  [`${name}super super`]: [{}],
  [`${name}super (0)`]: [{ type: name, path: ['(0)'] }],
});

/** The `default` of c.ts given on as `type`. */
const defaultAs = (type: string) => ({ '*new/c default=': [{ type, by: './c.js' }] });

/** `o.r.m()`, o an object of the class. */
const on = (file: string, type: string) => ({
  receiverType: fqn(file, type),
  receiverPath: ['r'],
});

describe('GIVEN: the values every `new` gives the place (530b)', () => {
  it.each<readonly [string, NonNullable<FileSpec['holds']>, string]>([
    ['one value', { '*new/c C(0)': [one()] }, ONE],
    ['one value twice', { '*new/c C(0)': [one(), one()] }, ONE],
    ['two values', { '*new/c C(0)': [one(), two()] }, BOTH],
    ['none: nothing constructs it', {}, REFUSED],
    ['one, and one the source does not tell', { '*new/c C(0)': [one(), { by: 'C' }] }, REFUSED],
    ['a property of an object', { '*new/c C(0)': [{ type: 'one.', path: ['in'], by: 'C' }] }, TWO],
    ['another place only', { '*new/c C(1)': [one()] }, REFUSED],
    [
      'another place beside it',
      { '*new/c C(0)': [one()], '*new/c C(1)': [two(), { by: 'C' }] },
      ONE,
    ],
    [
      'a spread at the place',
      { '*new/c C(0)': [one()], '*new/c C(+)': [{ path: ['0'], by: 'C' }] },
      REFUSED,
    ],
    [
      'a spread after it',
      { '*new/c C(0)': [one()], '*new/c C(+)': [{ path: ['1'], by: 'C' }] },
      ONE,
    ],
  ])('%s', async (_what, holds, want) => {
    expect(await answer({ [C]: CLASS, [MAIN]: main(IMPORT, holds) })).toBe(want);
  });

  it('reads the place the parameter has', async () => {
    const holds = {
      '*new/c C(0)': [one()],
      '*new/c C(1)': [two()],
      '*new/c C(+)': [{ path: ['1'], by: 'C' }],
    };
    const files = { [C]: CLASS, [MAIN]: main(IMPORT, holds) };
    expect([await answer(files), await answer(files, AT_1)]).toEqual([ONE, REFUSED]);
  });

  it('counts what the class’s own file does, with no name to look up', async () => {
    const files = {
      [C]: {
        ...CLASS,
        symbols: 'C# o.',
        holds: { 'C#new (0)': [{ type: 'o.' }], 'o. m': ['o.m().'] },
      },
    };
    expect(await answer(files)).toBe(`${C}/o.m().`);
    expect(await answer({ ...withOne(), ...files })).toBe(`${C}/o.m(). | ${ONE}`);
  });

  it('refuses when a file writes the name on an object it does not tell (514, 528)', async () => {
    const write = (value: Value) => withOne({ '* m': [value] });
    expect(await answer(write({}))).toBe(REFUSED);
    // Every object that holds the name is told, so none of them is this one unless an entry says so.
    expect(await answer(write({ certain: true }))).toBe(ONE);
    // A value no call can run hides a name that is read on, and is nothing a call of `m` finds.
    const inner = { receiverType: fqn(C, 'C#'), receiverPath: ['(0)', 'in'] };
    const value = (name: string) => withOne({ [`*= ${name}`]: [{}] });
    expect(await answer(value('in'), inner)).toBe(REFUSED);
    expect(await answer(withOne(), inner)).toBe(TWO);
    expect(await answer(value('m'))).toBe(ONE);
  });
});

describe('whose use an import is (530b, decision 394)', () => {
  const D = 'src/d.ts';
  it.each<readonly [string, FileSpec, Files, string]>([
    ['under another name', main(['K = ./c.js C'], { '*new/c C(0)': [one('K')] }), {}, ONE],
    ['of a namespace', main(['N = ./c.js'], { '*new/c C(0)': [one('N.C')] }), {}, ONE],
    [
      'a class of the same name in a file of the same name is another',
      main([...IMPORT, 'K = ../lib/c.js C'], {
        '*new/c C(0)': [one(), two('K')],
        '*new/c C': [{ by: 'K' }],
      }),
      { 'lib/c.ts': CLASS },
      ONE,
    ],
    [
      'a name that two imports bind may be it',
      main([...IMPORT, 'K = ./c.js C', 'K = ./d.js C'], { '*new/c C(0)': [one(), one('K')] }),
      { [D]: CLASS },
      REFUSED,
    ],
    [
      'a module that is not found may be its file',
      main([...IMPORT, 'K = @/c.js C'], { '*new/c C(0)': [one()], '*new C(0)': [two('K')] }),
      {},
      REFUSED,
    ],
    // `./dist/c.js` may be built from c.ts.
    [
      'a relative one that no file answers may be built from it',
      main([...IMPORT, 'K = ./gone/c.js C'], { '*new/c C(0)': [one(), two('K')] }),
      {},
      REFUSED,
    ],
    [
      'another name of one is not it',
      main([...IMPORT, 'K = ./gone/c.js X'], {
        '*new/c C(0)': [one()],
        '*new/c X(0)': [two('K')],
      }),
      {},
      ONE,
    ],
    // Node evaluates the same file once more.
    [
      'a specifier with a query names its file',
      main([...IMPORT, 'K = ./c.js?v=2 C'], { '*new/c C(0)': [one(), two('K')] }),
      {},
      REFUSED,
    ],
    [
      'a package from outside is none',
      main([...IMPORT, 'K = left-pad C'], { '*new/c C(0)': [one()], '*new C(0)': [two('K')] }),
      {},
      ONE,
    ],
  ])('%s', async (_what, spec, others, want) => {
    expect(await answer({ [C]: CLASS, [MAIN]: spec, ...others })).toBe(want);
  });

  it.each([
    ['src/lib/c.ts', './lib/c.js', '*new/c'],
    ['src/lib/c.tsx', './lib/c', '*new/c'],
    ['src/lib/index.ts', './lib', '*new/lib'],
    ['src/lib/index.ts', './lib/', '*new/'],
    ['src/index.ts', '.', '*new/'],
    ['src/chart.js/index.ts', './chart.js', '*new/chart'],
    ['src/lib/all.d.ts', './lib/all', '*new/all'],
  ])('a class of %s is found under the owner of `%s`', async (file, specifier, owner) => {
    const site = { receiverType: fqn(file, 'C#'), receiverPath: ['(0)'] };
    const files = {
      [C]: {},
      [file]: CLASS,
      [MAIN]: main([`C = ${specifier} C`], { [`${owner} C(0)`]: [one()] }),
    };
    expect(await answer(files, site)).toBe(ONE);
  });
});

/** `file`, c.ts or another file of its name, holds an entry too. */
const inFile = (file: string, name: string, held: Value): Files => {
  const files = withOne({}, { 'lib/c.ts': CLASS });
  files[file] = { ...files[file], holds: { [name]: [held] } };
  return files;
};

describe('what a file does with its own exports (530b)', () => {
  const own2 = { type: 'C#', path: ['(1)'], by: '.C' };
  it('constructs the class, or gives it away', async () => {
    const both = inFile(C, '*new/c C(0)', own2);
    both[MAIN] = main(IMPORT, { '*new/c C(0)': [one()], '*new/c C(1)': [two()] });
    expect(await answer(both)).toBe(BOTH);
    expect(await answer(inFile(C, '*new/c C', { by: '.C' }))).toBe(REFUSED);
    expect(await answer(inFile(C, '*new/c *', { by: './c.js' }))).toBe(REFUSED);
  });
  it('a file of the same name has its own', async () => {
    expect(await answer(inFile('lib/c.ts', '*new/c C(0)', { by: '.C' }))).toBe(ONE);
    expect(await answer(inFile('lib/c.ts', '*new/c C', { by: '.C' }))).toBe(ONE);
    expect(await answer(inFile('lib/c.ts', '*new/c *', { by: './c.js' }))).toBe(ONE);
  });
});

describe('PLACES: the names a class is exported under (530b)', () => {
  const B = 'src/b.ts';
  const D = 'src/d.ts';
  /** b.ts gives C on as D. */
  const BARREL: FileSpec = {
    imports: ['D = ./c.js C re-exported'],
    holds: { '*new/c C=': [{ type: 'D', by: './c.js' }] },
  };
  it('a re-export under another name, and one of that', async () => {
    const use = main([...IMPORT, 'D = ./b.js D'], {
      '*new/c C(0)': [one()],
      '*new/b D(0)': [two('D')],
    });
    expect(await answer({ [C]: CLASS, [B]: BARREL, [MAIN]: use })).toBe(BOTH);
    const next: FileSpec = {
      imports: ['E = ./b.js D re-exported'],
      holds: { '*new/b D=': [{ type: 'E', by: './b.js' }] },
    };
    const far = main([...IMPORT, 'E = ./d.js E'], {
      '*new/c C(0)': [one()],
      '*new/d E(0)': [two('E')],
    });
    expect(await answer({ [C]: CLASS, [B]: BARREL, [D]: next, [MAIN]: far })).toBe(BOTH);
  });

  it('a name a CommonJS file reads from a module it requires', async () => {
    const commonJs: FileSpec = {
      exports: [{ name: 'D', module: './c.js', imported: 'C' }],
      commonJs: true,
      holds: BARREL.holds ?? {},
    };
    const use = main([...IMPORT, 'D = ./b.js D'], {
      '*new/c C(0)': [one()],
      '*new/b D(0)': [two('D')],
    });
    expect(await answer({ [C]: CLASS, [B]: commonJs, [MAIN]: use })).toBe(BOTH);
  });

  it('every name, the default aside (16.2.3.7)', async () => {
    const star: FileSpec = {
      imports: ['* = ./c.js * re-exported'],
      holds: { '*new/c *=': [{ by: './c.js' }] },
    };
    const both = { symbols: 'C#', exports: [...own('C'), { name: 'default', local: 'C' }] };
    expect(await answer({ [C]: both, [B]: star, [MAIN]: usesOfB('C') })).toBe(BOTH);
    expect(await answer({ [C]: both, [B]: star, [MAIN]: usesOfB('default') })).toBe(ONE);
  });

  it('two files that give each other all they export', async () => {
    const c = { ...allOf('b'), ...CLASS };
    expect(await answer({ ...withOne(), [C]: c, [B]: allOf('c') })).toBe(ONE);
  });

  it('a re-export from a module that is not found may be of its file', async () => {
    const holds = { '*new C=': [{ type: 'D', by: '@/c.js' }] };
    expect(await answer(withOne({}, { [B]: { holds } }))).toBe(REFUSED);
    const other = { '*new X=': [{ type: 'D', by: '@/c.js' }] };
    expect(await answer(withOne({}, { [B]: { holds: other } }))).toBe(ONE);
  });

  it('a class no file exports has none, so what others import is not it', async () => {
    const files = { ...withOne({ '*new/c C(0)': [two()] }), [C]: { symbols: 'C# o.' } };
    expect(await answer(files)).toBe(REFUSED);
  });
});

/** C extends B, which extends `base`. */
const withBase = (base: string, holds: NonNullable<FileSpec['holds']>): Files => ({
  ...withOne(),
  [C]: {
    ...CLASS,
    symbols: 'B# C#',
    bases: { 'C#': ['B'], 'B#': base === '' ? [] : [base] },
    holds,
  },
});

describe('an ESCAPE and a module used as a value (530b)', () => {
  it.each<readonly [string, NonNullable<FileSpec['holds']>, string]>([
    ['of the import', { '*new/c C': [{ by: 'C' }] }, REFUSED],
    ['of some object’s class', { '*new ': [{}] }, REFUSED],
    ['of the module', { '*new/c *': [{ by: './c.js' }] }, REFUSED],
    [
      'of another module',
      { '*new/d *': [{ by: './d.js' }], '*new/c *': [{ by: '../lib/c.js' }] },
      ONE,
    ],
    ['of a module that is not found', { '*new *': [{ by: '@/c.js' }] }, REFUSED],
    ['of a package from outside', { '*new *': [{ by: 'left-pad' }] }, ONE],
    ['all of a package from outside given on', { '*new *=': [{ by: 'left-pad' }] }, ONE],
    ['all of a module that is not found given on', { '*new *=': [{ by: '@/c.js' }] }, REFUSED],
    ['the module given on under a name', { '*new/c *': [{ type: 'ns', by: './c.js' }] }, REFUSED],
  ])('%s', async (_what, holds, want) => {
    const others = { 'src/d.ts': CLASS, 'lib/c.ts': CLASS };
    expect(await answer(withOne(holds, others))).toBe(want);
  });

  it('of the class in its own file, and of `this` there', async () => {
    expect(await answer(inOwnFile('C#new '))).toBe(REFUSED);
    expect(await answer(inOwnFile('C#new this'))).toBe(REFUSED);
    expect(await answer(inOwnFile('X#new '))).toBe(ONE);
  });

  it('of `this` in a class it extends, whose `this` may be C, and not in one that extends it', async () => {
    const file = (holds: NonNullable<FileSpec['holds']>): Files => ({
      ...withOne(),
      [C]: { ...CLASS, symbols: 'A# B# C#', bases: { 'C#': ['B'], 'B#': ['A'] }, holds },
    });
    expect(await answer(file({ 'A#new this': [{}] }))).toBe(REFUSED);
    expect(await answer(file({ 'A#new ': [{}] }))).toBe(ONE);
    const value = { ...file({ 'A#new this(0)': [{ type: 'one', named: true }] }) };
    value[C] = { ...value[C], imports: ['one = ./main.js one'] };
    value[MAIN] = { ...main(IMPORT, { '*new/c C(0)': [two()] }), exports: own('one') };
    expect(await answer(value)).toBe(BOTH);
  });

  // A class with no SYMBOL, or a function, constructs its `this`: it may be C when C extends what nobody tells.
  it('of a `this` no SYMBOL names, which is C’s when the source does not tell a base of it', async () => {
    expect(await answer(withBase('Gone', { '*new this': [{}] }))).toBe(REFUSED);
    expect(await answer(withBase('Gone', { '*new this(0)': [{}] }))).toBe(REFUSED);
    expect(await answer(withBase('Gone', {}))).toBe(ONE);
    expect(await answer(withBase('', { '*new this': [{}] }))).toBe(ONE);
    expect(await answer(withBase('', { '*new this(0)': [{}] }))).toBe(ONE);
  });

  it('a CommonJS module that is the class is no more than the class', async () => {
    const is = {
      symbols: 'C#',
      exports: [{ name: 'export=', local: 'C' }],
      commonJs: true,
    } as const;
    const has = { symbols: 'C#', exports: own('C'), commonJs: true } as const;
    const given = { '*new/c *': [{ type: 'K', by: './c.js' }] };
    const use = (name: string, extra: NonNullable<FileSpec['holds']>): FileSpec =>
      main([name === 'C' ? 'C = ./c.js C' : 'C = ./c.js'], {
        [`*new/c ${name}(0)`]: [one()],
        ...extra,
      });
    expect(await answer({ [C]: is, [MAIN]: use('default', given) })).toBe(ONE);
    expect(await answer({ [C]: has, [MAIN]: use('C', given) })).toBe(REFUSED);
    // Its `default` is all it exports (Node's interop), which is the class or an object that has it.
    const passed = { '*new/c default': [{ by: 'C' }] };
    expect(await answer({ [C]: has, [MAIN]: main(['C = ./c.js default'], passed) })).toBe(REFUSED);
    // Given on as a name (`export { default as D } from './c.js'`), or as all of another CommonJS module, whose
    // own entries then say what is done with it.
    expect(await answer({ [C]: has, [MAIN]: use('C', defaultAs('D')) })).toBe(REFUSED);
    expect(await answer({ [C]: is, [MAIN]: use('default', defaultAs('D')) })).toBe(ONE);
    expect(await answer({ [C]: has, [MAIN]: use('C', defaultAs('export=')) })).toBe(ONE);
  });
});

describe('subclasses (530b)', () => {
  const S = 'src/s.ts';
  const files = (s: FileSpec, uses: NonNullable<FileSpec['holds']> = {}): Files => ({
    [C]: CLASS,
    [S]: s,
    [MAIN]: main([...IMPORT, 'S = ./s.js S'], { '*new/c C(0)': [one()], ...uses }),
  });

  it('one with no constructor passes on what it is given', async () => {
    expect(await answer(files(sub({}), { '*new/s S(0)': [two('S')] }))).toBe(BOTH);
    expect(await answer(files(sub({})))).toBe(ONE);
    expect(await answer(files(sub({}), { '*new/s S': [{ by: 'S' }] }))).toBe(REFUSED);
    expect(await answer(files(sub({}), { '*new/s S(0)': [{ by: 'S' }] }))).toBe(REFUSED);
  });

  it('one with a constructor gives what its own super() says, and may ESCAPE', async () => {
    const gives = (...values: Value[]) => sub({ 'S#super super': [{}], 'S#super (0)': values });
    const uses = { '*new/s S': [{ by: 'S' }], '*new/s S(0)': [two('S')] };
    expect(await answer(files(gives(), uses))).toBe(ONE);
    expect(await answer(files(gives({}), uses))).toBe(REFUSED);
    const spread = sub({ 'S#super super': [{}], 'S#super (+)': [{ path: ['0'] }] });
    expect(await answer(files(spread))).toBe(REFUSED);
    // Its own parameter, given on: what `new S(..)` gives.
    const passes = gives({ type: 'S#', path: ['(0)'] });
    expect(await answer(files(passes, { '*new/s S(0)': [two('S')] }))).toBe(BOTH);
  });

  it('one that may extend another class tells nothing', async () => {
    const imports = [...IMPORT, 'K = @/c.js C'];
    const spec = (holds: NonNullable<FileSpec['holds']>): Files => ({
      [C]: CLASS,
      [MAIN]: main(imports, { '*new/c C(0)': [one()], ...holds }, { symbols: 'one. two. S#' }),
    });
    const may = { '*new C()': [{ type: 'S#', by: 'K' }], 'S#super super': [{}] };
    expect(await answer(spec({ ...may, 'S#super (0)': [two()] }))).toBe(REFUSED);
    expect(await answer(spec({ '*new C(+)': [{ path: ['0'], by: 'K' }] }))).toBe(REFUSED);
    expect(await answer(spec({ '*new C(+)': [{ path: ['1'], by: 'K' }] }))).toBe(ONE);
  });

  it('one that extends a subclass passes on what it is given too', async () => {
    const u: FileSpec = {
      symbols: 'U#',
      exports: own('U'),
      imports: ['S = ./s.js S'],
      bases: { 'U#': ['S'] },
      holds: { '*new/s S()': [{ type: 'U#', by: 'S' }] },
    };
    const uses = main([...IMPORT, 'U = ./u.js U'], {
      '*new/c C(0)': [one()],
      '*new/u U(0)': [two('U')],
    });
    const all = { ...files(sub({})), 'src/u.ts': u, [MAIN]: uses };
    expect(await answer(all)).toBe(BOTH);
    uses.holds = { ...uses.holds, '*new/u U': [{ by: 'U' }] };
    expect(await answer(all)).toBe(REFUSED);
  });

  it('a class that extends itself, or two that extend each other, end', async () => {
    const loop = { ...CLASS, bases: { 'C#': ['C'] }, holds: { 'C#new ()': [{ type: 'C#' }] } };
    expect(await answer({ ...withOne(), [C]: loop })).toBe(ONE);
  });

  it('a field read on an object of S holds what the classes from S to C pass', async () => {
    const T = 'src/t.ts';
    const kept = {
      'C#= r': [{ type: 'C#', path: ['(0)'], certain: true, settled: true } as const],
    };
    const t = {
      ...sub({}),
      symbols: 'T#',
      exports: own('T'),
      bases: { 'T#': ['C'] },
      holds: { '*new/c C()': [{ type: 'T#', by: 'C' }] },
    };
    const filesWith = (more: NonNullable<FileSpec['holds']>): Files => ({
      [C]: { ...CLASS, holds: kept },
      [S]: sub({}),
      [T]: t,
      [MAIN]: main(['S = ./s.js S', 'T = ./t.js T'], {
        '*new/s S(0)': [one('S')],
        '*new/t T(0)': [two('T')],
        ...more,
      }),
    });
    const given = filesWith({});
    expect(await answer(given, on(S, 'S#'))).toBe(ONE);
    expect(await answer(given, on(T, 'T#'))).toBe(TWO);
    expect(await answer(given, on(C, 'C#'))).toBe(BOTH);
    // S ESCAPES: that says nothing of an object of T.
    const escaped = filesWith({ '*new/s S': [{ by: 'S' }] });
    expect(await answer(escaped, on(T, 'T#'))).toBe(TWO);
    expect(await answer(escaped, on(S, 'S#'))).toBe(REFUSED);
    // So does C itself: whatever else is made of it is no T.
    const base = filesWith({ 'C#new ': [{}] });
    base[C] = { ...base[C], holds: { ...kept, 'C#new ': [{}] } };
    expect(await answer(base, on(T, 'T#'))).toBe(TWO);
    expect(await answer(base, on(C, 'C#'))).toBe(REFUSED);
    // Both are given away: `Reflect.construct(C, [x], T)` makes a T of what it gives C (28.1.2).
    base[MAIN] = { ...base[MAIN], holds: { ...base[MAIN]?.holds, '*new/t T': [{ by: 'T' }] } };
    expect(await answer(base, on(T, 'T#'))).toBe(REFUSED);
    const ofThis = filesWith({});
    ofThis[C] = { ...ofThis[C], holds: { ...kept, 'C#new ': [{}], 'C#new this': [{}] } };
    expect(await answer(ofThis, on(T, 'T#'))).toBe(REFUSED);
  });

  // Decision 532b: `this.r` in C may be read on an object of S, so it holds what S writes there too. An object
  // that `new C()` made holds only what C does. S passes `two` to C, which counts for either (530b), unless
  // S always puts another value there after.
  const ALWAYS = { certain: true, settled: true } as const;
  it.each<readonly [string, NonNullable<FileSpec['holds']>, string, string]>([
    ['nothing', {}, BOTH, BOTH],
    ['a value', { 'S#= r': [{ type: 'three.' }] }, `${BOTH} | ${THREE}`, BOTH],
    ['always a value', { 'S#= r': [{ type: 'three.', ...ALWAYS }] }, `${ONE} | ${THREE}`, ONE],
    ['a value nobody tells', { 'S#= r': [{}] }, REFUSED, BOTH],
    ['a static one', { 'S# r': [{ static: true }] }, BOTH, BOTH],
    ['an accessor', { 'S# r': [{ static: false, kind: 'accessor' }] }, REFUSED, BOTH],
    ['null alone', { 'S#= r': [{ nullable: true }] }, BOTH, BOTH],
    [
      'null and a value',
      { 'S#= r': [{ nullable: true }, { type: 'three.' }] },
      `${BOTH} | ${THREE}`,
      BOTH,
    ],
    ['names nobody tells', { 'S#= *': [{}] }, REFUSED, BOTH],
    ['another name', { 'S#= q': [{}] }, BOTH, BOTH],
  ])('a subclass keeps %s in the field', async (_what, holds, want, exact) => {
    const kept = {
      'C#= r': [{ type: 'C#', path: ['(0)'], certain: true, settled: true } as const],
    };
    const three = { 'three. m': ['three.m().'] };
    const given = files(sub({ ...three, ...holds }), { '*new/s S(0)': [two('S')] });
    given[C] = { ...CLASS, holds: kept };
    expect(await answer(given, { ...on(C, 'C#'), receiverOpen: true })).toBe(want);
    expect(await answer(given, on(C, 'C#'))).toBe(exact);
    // The parameter itself is what it was given.
    expect(await answer(given)).toBe(BOTH);
  });

  const KEPT = {
    'C#= r': [{ type: 'C#', path: ['(0)'], certain: true, settled: true } as const],
  };

  // Decision 532b (510): the value of the class the call sits in is the target, then those below, though
  // a class below sorts first.
  it('answers first with what the class the call sits in keeps there', async () => {
    const given: Files = {
      [C]: {
        symbols: 'C# zz.',
        exports: own('C'),
        holds: { 'C#= r': [{ type: 'zz.', ...ALWAYS }], 'zz. m': ['zz.m().'] },
      },
      'src/a.ts': sub(
        { 'S#= r': [{ type: 'aa.', ...ALWAYS }], 'aa. m': ['aa.m().'] },
        { symbols: 'S# aa.' },
      ),
    };
    const got = await resolutionOf(given, { ...on(C, 'C#'), receiverOpen: true }, {});
    expect([got.target, ...(got.candidates ?? [])].map((t) => t?.fqn.replaceAll('`', ''))).toEqual([
      'src/c.ts/zz.m().',
      'src/a.ts/aa.m().',
      'src/c.ts/zz.m().',
    ]);
  });

  it('an object of the last of three classes holds what that class was given', async () => {
    const U = 'src/u.ts';
    const given: Files = {
      [C]: { ...CLASS, holds: KEPT },
      [S]: sub(passesOn('S#')),
      [U]: {
        symbols: 'U#',
        exports: own('U'),
        imports: ['S = ./s.js S'],
        bases: { 'U#': ['S'] },
        holds: { '*new/s S()': [{ type: 'U#', by: 'S' }], ...passesOn('U#') },
      },
      [MAIN]: main(['S = ./s.js S', 'U = ./u.js U'], {
        '*new/s S(0)': [two('S')],
        '*new/u U(0)': [one('U')],
      }),
    };
    expect(await answer(given, on(U, 'U#'))).toBe(ONE);
    expect(await answer(given, on(S, 'S#'))).toBe(BOTH);
  });

  // No program runs so (ECMA-262 15.7.14: one of the two is not yet initialized), but a workspace may hold it.
  it('classes that extend each other end', async () => {
    const given = withOne({}, { [S]: sub({}) });
    given[C] = {
      ...CLASS,
      imports: ['S = ./s.js S'],
      bases: { 'C#': ['S'] },
      holds: { ...KEPT, '*new/s S()': [{ type: 'C#', by: 'S' }] },
    };
    expect(await answer(given, on(C, 'C#'))).toBe(ONE);
  });
});

describe('a parameter given on from class to class (530b)', () => {
  it('follows it, and a class that only gives itself its own parameter adds nothing', async () => {
    const given = (holds: NonNullable<FileSpec['holds']>): Files => ({
      ...withOne(),
      [C]: { ...CLASS, symbols: 'C# E#', holds },
    });
    expect(await answer(given({ 'C#new (0)': [{ type: 'C#', path: ['(0)'] }] }))).toBe(ONE);
    const pair = {
      'C#new (0)': [{ type: 'E#', path: ['(0)'] }],
      'E#new (0)': [{ type: 'C#', path: ['(0)'] }],
    };
    expect(await answer(given(pair))).toBe(ONE);
    const alone = { [C]: { ...CLASS, holds: { 'C#new (0)': [{ type: 'C#', path: ['(0)'] }] } } };
    expect(await answer(alone)).toBe(REFUSED);
  });
});

describe('a class that a package’s entry gives to code outside (530c)', () => {
  it.each<readonly [string, Packages, string]>([
    ['main', { '': { main: './src/c.js' } }, REFUSED],
    ['typings', { '': { main: './x.js', typings: './src/c.ts' } }, REFUSED],
    ['exports', { '': { exports: { '.': { import: './src/c.js' } } } }, REFUSED],
    ['a pattern', { '': { exports: { './*': './src/*.js' } } }, REFUSED],
    [
      'a pattern of a package around it',
      { '': { exports: { './*': './src/*.js' } }, src: {} },
      REFUSED,
    ],
    ['a pattern of built files', { '': { exports: { './*': './dist/*.js' } } }, REFUSED],
    // Two builds of one source: `dist/esm/c.js` and `dist/cjs/c.js`.
    ['a pattern of files built deeper', { '': { exports: { './*': './dist/esm/*.js' } } }, REFUSED],
    ['a pattern of no extension', { '': { exports: { './*': './dist/*' } } }, REFUSED],
    // It may give styles, and c.ts is in no `theme` folder.
    ['one of another folder', { '': { exports: { './*': './dist/theme/*' } } }, ONE],
    ['a pattern of another source folder', { '': { exports: { './*': './src/lib/*.js' } } }, ONE],
    ['a pattern of styles', { '': { exports: { './*.css': './src/*.css' } } }, ONE],
    [
      'a key that only looks like a file',
      { '': { exports: { './src/c.js': './src/main.js' } } },
      ONE,
    ],
    ['another file', { '': { main: './src/main.js' } }, ONE],
    ['built from a file of its name', { '': { main: './dist/c.js' } }, REFUSED],
    ['built deeper from a file of its name', { '': { main: './dist/esm/c.js' } }, REFUSED],
    ['built from a file of another name', { '': { main: './dist/main.js' } }, ONE],
    ['built from a file nobody can tell', { '': { main: './dist/lib.js' } }, REFUSED],
    ['a file with no extension', { '': { main: './src/c' } }, REFUSED],
    ['built, in another package', { '': {}, other: { main: './dist/c.js' } }, ONE],
    ['no entry of its own', { '': {} }, ONE],
    ['a pattern of other built files', { '': { exports: { './*': './dist/*-view.js' } } }, ONE],
    ['a package.json nobody can read', { '': UNREAD }, REFUSED],
    ['one of another package', { '': {}, other: UNREAD }, ONE],
    ['main beside exports', { '': { exports: './src/main.js', main: './src/c.js' } }, REFUSED],
  ])('%s', async (_what, packages, want) => {
    expect(await answer(withOne(), AT_0, packages)).toBe(want);
  });

  it('a built entry is of the file that ends alike, of an index, or else of any', async () => {
    const packages = { '': { main: './dist/lib.js' } };
    const gives: FileSpec = {
      imports: ['C = ./c.js C re-exported'],
      holds: { '*new/c C=': [{ type: 'C', by: './c.js' }] },
    };
    const given = (file: string, spec: FileSpec) =>
      answer(withOne({}, { [file]: spec }), AT_0, packages);
    expect(await given('src/lib.ts', {})).toBe(ONE);
    expect(await given('lib.ts', {})).toBe(ONE);
    expect(await given('src/lib/index.ts', {})).toBe(ONE);
    expect(await given('src/lib.ts', gives)).toBe(REFUSED);
    expect(await given('src/all.ts', {})).toBe(REFUSED);
    const both = withOne({}, { 'src/lib.ts': {}, 'src/index.ts': gives });
    expect(await answer(both, AT_0, packages)).toBe(REFUSED);
    expect(await answer(both)).toBe(ONE);
  });

  it('an import by a workspace package’s name is of its entries, or with no `exports` of any file', async () => {
    const spec = main([...IMPORT, 'K = p/src/c.js C'], {
      '*new/c C(0)': [one()],
      '*new C(0)': [two('K')],
    });
    const files = { [C]: CLASS, [MAIN]: spec, 'x.js': {} };
    const entry = { '': { name: 'p', exports: { './x': './x.js' } } };
    expect(await answer(files, AT_0, entry)).toBe(ONE);
    expect(await answer(files, AT_0, { '': { name: 'p', main: './x.js' } })).toBe(REFUSED);
    expect(await answer(files, AT_0, { '': { name: 'pp', main: './x.js' } })).toBe(ONE);
    // No package.json links p here, so the import may be of a p that is installed from outside.
    expect(await answer(files, AT_0, { '': {}, lib: { name: 'p' } })).toBe(REFUSED);
  });
});

// Decision 532c: what a JavaScript file writes on the object of one `new` (an INSTANCE, the owner ending `.=`)
// and through a field (`C#= r.m`) is read before the value's own member (ECMA-262 10.1.8.1); X's own member
// stays a candidate unless the write is `certain` or X has none.
describe('what the file writes on an instance, or through a field (532c)', () => {
  const OWN = 'f().x.=';
  const AT_X = { receiverType: fqn(MAIN, OWN), nameParts: ['x', 'm'] } as const;
  const X_M = `${MAIN}/X#m().`;
  const OWN_M = `${MAIN}/f().x.m().`;
  const METHOD = { kind: 'method', static: false, fqn: fqn(MAIN, 'X#m().') } as const;
  const made = (type: string, isGiven = false) => ({
    [`${OWN} `]: [{ type, ...(isGiven ? {} : { settled: true as const }) }],
  });
  const at = (holds: NonNullable<FileSpec['holds']>): Files => ({
    [MAIN]: main([], { 'X# m': [METHOD], ...holds }),
  });

  it.each<readonly [string, NonNullable<FileSpec['holds']>, string]>([
    [
      'a name written on one way',
      { ...made('X'), [`${OWN} m`]: ['f().x.m().'] },
      `${X_M} | ${OWN_M}`,
    ],
    [
      'a name always written first',
      { ...made('X'), [`${OWN} m`]: [{ fqn: fqn(MAIN, 'f().x.m().'), certain: true }] },
      OWN_M,
    ],
    ['a name its class lacks', { ...made('Y'), [`${OWN} m`]: ['f().x.m().'] }, OWN_M],
    ['a name nobody tells', { ...made('X'), [`${OWN} *`]: [{}] }, REFUSED],
    [
      'given away, a name written on an object nobody tells',
      { ...made('X', true), [`${OWN} m`]: ['f().x.m().'], '* m': [{}] },
      REFUSED,
    ],
    [
      'given away, nothing else written',
      { ...made('X', true), [`${OWN} m`]: ['f().x.m().'] },
      `${X_M} | ${OWN_M}`,
    ],
    ['no word on what made it', { [`${OWN} m`]: ['f().x.m().'] }, REFUSED],
  ])('%s', async (_what, holds, want) => {
    expect(await answer(at(holds), AT_X)).toBe(want);
  });

  const G = `${C}/g().`;
  const KEPT_R = {
    'C#= r': [{ type: 'C#', path: ['(0)'], certain: true, settled: true } as const],
  };
  it.each<readonly [string, NonNullable<FileSpec['holds']>, string]>([
    ['nothing through it', {}, ONE],
    ['a name written through it', { 'C#= r.m': ['g().'] }, `${G} | ${ONE}`],
    [
      'a name always written through it',
      { 'C#= r.m': [{ fqn: fqn(C, 'g().'), certain: true }] },
      G,
    ],
    ['a name nobody tells', { 'C#= r.*': [{}] }, REFUSED],
    ['the name through a field of an object nobody tells', { '*= r.m': [{}] }, REFUSED],
    ['the field given away', { 'C#= r()': [{}] }, ONE],
    [
      'the field given away, the name on an object nobody tells',
      { 'C#= r()': [{}], '* m': [{}] },
      REFUSED,
    ],
  ])('through the field: %s', async (_what, holds, want) => {
    const files = withOne();
    files[C] = { symbols: 'C# g().', exports: own('C'), holds: { ...KEPT_R, ...holds } };
    expect(await answer(files, on(C, 'C#'))).toBe(want);
  });

  it('a field of some `this` holds what each class below keeps there, by name', async () => {
    const files = withOne();
    files[C] = { ...CLASS, holds: KEPT_R };
    const ALWAYS = { certain: true, settled: true } as const;
    files['src/s.ts'] = sub({
      'S#= r': [{ type: 'three.', ...ALWAYS }],
      'three. m': ['three.m().'],
    });
    files['src/u.ts'] = {
      symbols: 'U# uu.',
      exports: own('U'),
      imports: IMPORT,
      bases: { 'U#': ['C'] },
      holds: {
        '*new/c C()': [{ type: 'U#', by: 'C' }],
        'U#= r': [{ type: 'uu.', ...ALWAYS }],
        'uu. m': ['uu.m().'],
      },
    };
    expect(await answer(files, { ...on(C, 'C#'), receiverOpen: true })).toBe(
      `${ONE} | src/s.ts/three.m(). | src/u.ts/uu.m().`,
    );
  });

  it('`this.m()` in JavaScript: what each class below writes as m too', async () => {
    const CJS = 'src/c.js';
    const written = (file: string, name: string) =>
      ({ static: false, fqn: fqn(file, name), settled: true }) as const;
    const files: Files = {
      [CJS]: { symbols: 'C#', exports: own('C'), holds: { 'C# m': [written(CJS, 'C#m().')] } },
      'src/s.js': sub({ 'S# m': [written('src/s.js', 'S#m().')] }),
    };
    const site = { receiverType: fqn(CJS, 'C#'), nameParts: ['this', 'm'] };
    expect(await answer(files, site)).toBe('src/c.js/C#m(). | src/s.js/S#m().');
  });
});
