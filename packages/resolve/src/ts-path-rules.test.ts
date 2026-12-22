// Cases of ts-path's rules that no other test of the package tells from a near miss (loop 13, sprint 13I2: the
// survivors of its sabotage). Every expected answer is worked out by hand from the rules' text (TsPathResolver's
// class doc on master, now above the functions of ts-path/), C-EXTRACT's TypeMember and ECMA-262, over a
// hand-built DefinitionLookup, never from running the resolver.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeBases,
  LookupTypeMember,
  ModuleExport,
  RefSite,
  Resolution,
} from './contract';
import { TsPathResolver } from './ts-path';
import type { TsProjectConfig } from './ts-project';

type Entry = Partial<Omit<LookupTypeMember, 'name' | 'filePath'>>;
interface FileSpec {
  /** The module-level SYMBOLs less the file: `f().`, `C#`, `x.`. */
  readonly symbols?: string;
  readonly exports?: readonly ModuleExport[];
  readonly isCommonJs?: true;
  /** `<local> = <module>` for the whole module, `<local> = <module> <imported>` for one name of it. */
  readonly imports?: readonly string[];
  /** What the file's typeMembers list: `<owner> <name>`, the owner less the file; `-` is the module itself. */
  readonly members?: Readonly<Record<string, readonly Entry[]>>;
  /** Per class, its bases; `undefined` for one the file does not tell. */
  readonly bases?: Readonly<Record<string, readonly string[] | undefined>>;
}
type Files = Readonly<Record<string, FileSpec>>;

const A = 'src/a.js';
const fqn = (rest: string, file = A): string => `\`${file}\`/${rest}`;
const words = (text = ''): string[] => text.split(' ').filter(Boolean);
const own = (...names: string[]): ModuleExport[] => names.map((name) => ({ name, local: name }));

const method = (rest: string, file = A): Entry => ({ kind: 'method', fqn: fqn(rest, file) });
/** What code stores under a name: a function by its SYMBOL, or another value. */
const written = (value: Entry | string): Entry => ({
  overwritten: true,
  ...(typeof value === 'string' ? { fqn: fqn(value) } : value),
});
const statics = (entry: Entry): Entry => ({ ...entry, static: true });

function bindingOf(text: string): ImportBindingRef {
  const [local = '', , module = '', imported] = words(text);
  return { module, relativeDepth: 0, local, ...(imported === undefined ? {} : { imported }) };
}

function lookup(files: Files): DefinitionLookup {
  const named = (file: string, name: string): string[] =>
    words(files[file]?.symbols)
      .filter((symbol) => symbol.replace(/(?:\(\))?[.#]$/, '') === name)
      .map((symbol) => fqn(symbol, file));
  const listed = Object.entries(files).flatMap(([file, { members = {} }]) =>
    Object.entries(members).flatMap(([key, entries]) => {
      const [first = '', name = ''] = key.split(' ');
      const owner = first.startsWith('*') ? first : fqn(first === '-' ? '' : first, file);
      return entries.map((entry) => ({
        owner,
        member: {
          name,
          kind: 'property' as const,
          static: false,
          filePath: wsPath(file),
          ...entry,
        },
      }));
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
      const { exports: entries = [], isCommonJs } = spec;
      return isCommonJs === true
        ? { entries, complete: false, commonJs: true }
        : { entries, complete: true };
    },
    definerExported: (file, name) => (files[file]?.exports ?? []).some((e) => e.local === name),
    typeMembers: (owner, name) =>
      listed.filter((e) => e.owner === owner && e.member.name === name).map((e) => e.member),
    typeBases: (owner) =>
      Object.entries(files).flatMap(([file, { bases = {} }]) =>
        Object.entries(bases)
          .filter(([name]) => fqn(name, file) === owner)
          .map(([, all]): LookupTypeBases => ({
            filePath: wsPath(file),
            bases: all ?? [],
            complete: all !== undefined,
          })),
      ),
    declaredReturns: () => [],
  };
}

const PROJECT: TsProjectConfig = {
  tsconfigs: new Map(),
  packageJsons: new Map(),
  workspacePackages: new Map(),
};

type Extra = Partial<Omit<RefSite, 'nameParts'>>;
const site = (file: string, dotted: string, extra: Extra = {}, id = '0'): RefSite => ({
  id,
  nodeId: `file:${file}:CALL:$root:${id}`,
  filePath: wsPath(file),
  kind: 'call',
  scope: `file:${file}:MODULE`,
  position: { row: 1, column: 4 },
  nameParts: dotted.split('.'),
  ...extra,
});

async function resolveAll(
  definitions: DefinitionLookup,
  sites: readonly RefSite[],
  tsProject = PROJECT,
): Promise<readonly Resolution[]> {
  const resolver = new TsPathResolver({ tsProject });
  await resolver.open({ rootPath: '/ws', definitions });
  const [first] = sites;
  if (first === undefined) throw new Error('no site');
  return (await resolver.resolve(first.filePath, sites)).resolutions;
}

/** `<status> <target>[ | <candidate>..] <confidence>`, the target first; else `<status> <reason>`. */
function read({ status, target, candidates = [], reason, confidence }: Resolution): string {
  if (target === undefined) return `${status} ${reason ?? 'no reason'}`;
  const all = new Set([target, ...candidates].map((c) => c.fqn.replaceAll('`', '')));
  return `${status} ${[...all].join(' | ')} ${String(confidence)}`;
}

async function answer(
  files: Files,
  dotted: string,
  extra: Extra = {},
  file = A,
  project = PROJECT,
): Promise<string> {
  const [got] = await resolveAll(lookup(files), [site(file, dotted, extra)], project);
  if (got === undefined) throw new Error('no answer');
  return read(got);
}

const REFUSED = 'unresolved receiver-unknown';
const one = (target: string, file = A): string => `resolved ${file}/${target} 0.8`;
const either = (...targets: string[]): string =>
  `ambiguous ${targets.map((target) => (target.startsWith('src/') ? target : `${A}/${target}`)).join(' | ')} 0.5`;

/** `this.r.m()` in a method of the class C of a.js: `this` may be of a class that extends C. */
const THIS_R: Extra = { receiverType: fqn('C#'), receiverPath: ['r'], receiverOpen: true };
/** `c.r.m()`, c one `new C`. */
const NEW_R: Extra = { receiverType: fqn('C#'), receiverPath: ['r'] };
/** The objects `one`, `two` and `three` of a.js, each with its own m. */
const OBJECTS: Readonly<Record<string, readonly Entry[]>> = {
  'one. m': [statics(method('one.m().'))],
  'two. m': [statics(method('two.m().'))],
  'three. m': [statics(method('three.m().'))],
};
const object = (name: string): Entry => ({ type: fqn(`${name}.`) });
/** A write of the object to a field that is a statement of the constructor. */
const always = (name: string): Entry => written({ ...object(name), certain: true, settled: true });
/** The parameter at place 0 of C's constructor. */
const PARAMETER: Entry = { type: fqn('C#'), path: ['(0)'] };
/** a.js with the objects, the class C and `members`. */
const withC = (members: FileSpec['members'], spec: FileSpec = {}, others: Files = {}): Files => ({
  [A]: { symbols: 'C# S# one. two. three. f().', members: { ...OBJECTS, ...members }, ...spec },
  ...others,
});

/** `class S extends C`, in a.js. */
const EXTENDS = { 'C#new ()': [{ type: fqn('S#') }] };

const withSubclassMember = (kind: 'method' | 'accessor'): Files =>
  withC({ ...EXTENDS, 'C#= r': [always('one')], 'S# r': [{ ...method('S#r().'), kind }] });

describe('the FIELD VALUES that a subclass has a say in (rule 5b)', () => {
  it('a `#r` of a subclass is another name (ECMA-262 6.2.12)', async () => {
    const files = withC({ ...EXTENDS, 'C#= #r': [always('one')], 'S#= #r': [always('two')] });
    expect(await answer(files, 'm', { ...THIS_R, receiverPath: ['#r'] })).toBe(one('one.m().'));
    const plain = withC({ ...EXTENDS, 'C#= r': [always('one')], 'S#= r': [always('two')] });
    expect(await answer(plain, 'm', THIS_R)).toBe(either('one.m().', 'two.m().'));
  });

  it('a `#r` that the file writes on an object it does not tell refuses nothing', async () => {
    const unknown = [written({})];
    const files = withC({ 'C#= #r': [always('one')], '* #r': unknown });
    expect(await answer(files, 'm', { ...THIS_R, receiverPath: ['#r'] })).toBe(one('one.m().'));
    const plain = withC({ 'C#= r': [always('one')], '* r': unknown });
    expect(await answer(plain, 'm', THIS_R)).toBe(REFUSED);
  });

  it('the declared type of a TypeScript subclass’s field is one, with `null` beside it too', async () => {
    const B = 'src/b.ts';
    const extending = (field: Entry): Files =>
      withC(
        { 'C#= r': [always('one')] },
        { exports: own('C') },
        {
          [B]: {
            symbols: 'S# X#',
            imports: ['C = ./a C'],
            members: {
              '*new/a C()': [{ type: fqn('S#', B), by: 'C' }],
              'S# r': [field],
              'X# m': [method('X#m().', B)],
            },
          },
        },
      );
    const both = either('one.m().', `${B}/X#m().`);
    expect(await answer(extending({ type: 'X' }), 'm', THIS_R)).toBe(both);
    expect(await answer(extending({ type: 'X', nullable: true }), 'm', THIS_R)).toBe(both);
  });

  it('a method r of a subclass is not what `this.r` reads; a getter r is', async () => {
    expect(await answer(withSubclassMember('method'), 'm', THIS_R)).toBe(one('one.m().'));
    expect(await answer(withSubclassMember('accessor'), 'm', THIS_R)).toBe(REFUSED);
  });

  describe('a class that may extend C: its base comes from a module no file holds', () => {
    const B = 'src/b.js';
    const maybe = (members: Readonly<Record<string, readonly Entry[]>>): Files =>
      withC(
        { 'C#= r': [always('one')] },
        { exports: own('C') },
        {
          [B]: {
            symbols: 'S# two.',
            imports: ['C = ../built/a.js C'],
            members: { '*new/a C()': [{ type: fqn('S#', B), by: 'C' }], ...members },
          },
        },
      );

    it('what it writes in the field is not told', async () => {
      expect(await answer(maybe({}), 'm', THIS_R)).toBe(one('one.m().'));
      expect(await answer(maybe({ 'S#= r': [always('two')] }), 'm', THIS_R)).toBe(REFUSED);
    });

    it('nor what it writes on the object in the field', async () => {
      expect(await answer(maybe({ 'S#= r.m': [written('f().')] }), 'm', THIS_R)).toBe(REFUSED);
    });
  });

  it('a name written on a subclass’s object replaces nothing on C’s own', async () => {
    const name = [written({ fqn: fqn('f().'), certain: true })];
    const files = withC({ ...EXTENDS, 'C#= r': [always('one')], 'S#= r.m': name });
    expect(await answer(files, 'm', THIS_R)).toBe(either('one.m().', 'f().'));
    const ofC = withC({ ...EXTENDS, 'C#= r': [always('one')], 'C#= r.m': name });
    expect(await answer(ofC, 'm', THIS_R)).toBe(one('f().'));
  });

  it('a value that is some `this` may be of a subclass; one with no word on it is not', async () => {
    const holder = (value: Entry): Files =>
      withC({
        ...EXTENDS,
        'C#= r': [always('one')],
        'S#= r': [always('two')],
        'o. k': [statics(written({ type: fqn('C#'), path: ['r'], ...value }))],
      });
    const extra: Extra = { receiverType: fqn('o.'), receiverPath: ['k'] };
    expect(await answer(holder({ open: true }), 'm', extra)).toBe(either('one.m().', 'two.m().'));
    expect(await answer(holder({}), 'm', extra)).toBe(one('one.m().'));
  });

  it('`this.a.r.m()`: the object in `a` is no `this`', async () => {
    const T = 'src/t.ts';
    const files = withC(
      { ...EXTENDS, 'C#= r': [always('one')], 'S#= r': [always('two')] },
      { exports: own('C') },
      { [T]: { symbols: 'K#', imports: ['C = ./a C'], members: { 'K# a': [{ type: 'C' }] } } },
    );
    const extra: Extra = { receiverType: 'K', receiverPath: ['a', 'r'], receiverOpen: true };
    expect(await answer(files, 'this.m', extra, T)).toBe(one('one.m().'));
  });
});

const withInstance = (settled: Entry): Files =>
  withC(
    {
      'x.= ': [written({ type: 'X', ...settled })],
      'X# m': [method('X#m().')],
      '* m': [written({})],
    },
    { symbols: 'X# f().' },
  );

describe('what is written on the object in a field (rule 5b)', () => {
  it('a class whose code writes the name has it, though it declares none', async () => {
    const X = { type: 'X', settled: true, certain: true } as const;
    const files = (ofX: FileSpec['members']): Files =>
      withC(
        { 'C#= r': [written(X)], 'C#= r.m': [written('f().')], ...ofX },
        { symbols: 'C# X# f(). g().' },
      );
    expect(await answer(files({}), 'm', THIS_R)).toBe(one('f().'));
    // The call may run before the write to the object.
    const both = files({ 'X# m': [written('g().')] });
    expect(await answer(both, 'm', THIS_R)).toBe(either('g().', 'f().'));
  });

  it('a built-in method stays one when a call may have given the object the name', async () => {
    const files = withC({
      'C#= r': [written({ type: 'Map' })],
      'C#= r()': [written({})],
      '* get': [written({})],
      '* m': [written({})],
    });
    expect(await answer(files, 'get', THIS_R)).toBe('external builtin');
    const linked = withC({
      'C#= r': [always('one')],
      'C#= r()': [written({})],
      '* m': [written({})],
    });
    expect(await answer(linked, 'm', THIS_R)).toBe(REFUSED);
  });

  it('a name some class writes on an unknown object is no word on an object read by its name', async () => {
    const files = withC({ 'o. p': [statics(written(object('one')))], '*= p.m': [written({})] });
    const extra: Extra = { receiverType: fqn('o.'), receiverPath: ['p'] };
    expect(await answer(files, 'm', extra)).toBe(one('one.m().'));
  });

  it('an INSTANCE no other code has keeps its class’s method', async () => {
    const extra: Extra = { receiverType: fqn('x.=') };
    expect(await answer(withInstance({ settled: true }), 'x.m', extra)).toBe(one('X#m().'));
    expect(await answer(withInstance({}), 'x.m', extra)).toBe(REFUSED);
  });
});

const withBases = (bases: FileSpec['bases']): Files =>
  withC(
    {
      'C#= r': [written({ ...PARAMETER, certain: true, settled: true })],
      'C#new (0)': [object('one')],
      '*new this(0)': [object('two')],
    },
    bases === undefined ? {} : { bases },
  );

const throughPackage = (specifier: string): Files =>
  withC(
    {
      'C#= r': [written({ ...PARAMETER, certain: true, settled: true })],
      'C#new (0)': [object('one')],
    },
    { exports: own('C') },
    {
      'lib/index.js': { symbols: 'K#', exports: own('K') },
      'src/b.js': { members: { '*new/a C=': [{ by: specifier }] } },
    },
  );

const withPassingSubclass = (settled: Entry): Files =>
  withC({
    'C#= r': [written({ ...PARAMETER, ...settled })],
    'C#new (0)': [object('one')],
    'C#new ()': [{ type: fqn('S#') }],
    'S#super super': [{}],
    'S#super (0)': [object('two')],
    'S#= r': [always('three')],
  });

describe('what a constructor is given (decision 530)', () => {
  it('a class with a base no file tells may be what `this` names in one with no SYMBOL', async () => {
    expect(await answer(withBases({ 'C#': undefined }), 'm', NEW_R)).toBe(
      either('one.m().', 'two.m().'),
    );
    expect(await answer(withBases(undefined), 'm', NEW_R)).toBe(one('one.m().'));
  });

  it('a use through a package of the workspace, by its name, is of the package’s entries alone', async () => {
    const project: TsProjectConfig = {
      ...PROJECT,
      packageJsons: new Map([
        [wsPath('lib'), { kind: 'package', name: 'lib', main: './index.js' } as const],
      ]),
    };
    expect(await answer(throughPackage('lib'), 'm', NEW_R, A, project)).toBe(one('one.m().'));
    // With no `exports`, any file of the package may be named.
    expect(await answer(throughPackage('lib/a'), 'm', NEW_R, A, project)).toBe(REFUSED);
  });

  it('a subclass’s own write replaces what C’s constructor stores, not what its method may', async () => {
    expect(await answer(withPassingSubclass({}), 'm', NEW_R)).toBe(either('one.m().', 'two.m().'));
    expect(await answer(withPassingSubclass({ settled: true }), 'm', NEW_R)).toBe(one('one.m().'));
  });

  it('a parameter that no `new` gives anything adds nothing to the field’s other value', async () => {
    const files = withC({ 'C#= r': [written(PARAMETER), written(object('one'))] });
    expect(await answer(files, 'm', NEW_R)).toBe(one('one.m().'));
    expect(await answer(withC({ 'C#= r': [written(PARAMETER)] }), 'm', NEW_R)).toBe(REFUSED);
  });

  it('an object that a constructor is given may be any file’s, in the names read from it', async () => {
    const files = (more: FileSpec['members']): Files =>
      withC({
        'C#= r': [written(PARAMETER)],
        'C#new (0)': [object('o')],
        'o. p': [statics(written(object('one')))],
        ...more,
      });
    const extra: Extra = { ...NEW_R, receiverPath: ['r', 'p'] };
    expect(await answer(files({}), 'm', extra)).toBe(one('one.m().'));
    expect(await answer(files({ '*= p.m': [written({})] }), 'm', extra)).toBe(REFUSED);
    // `constructor(r) { r.p.m(); }`
    const inConstructor: Extra = { ...NEW_R, receiverPath: ['(0)', 'p'] };
    expect(await answer(files({}), 'm', inConstructor)).toBe(one('one.m().'));
    expect(await answer(files({ '*= p.m': [written({})] }), 'm', inConstructor)).toBe(REFUSED);
  });

  it('one parameter of two objects, each of its own class', async () => {
    // class S extends C {}  class U extends C {}  new S(new U(one).r).r.m()
    const files = withC(
      {
        'C#= r': [written(PARAMETER)],
        'C#new ()': [{ type: fqn('S#') }, { type: fqn('U#') }],
        'S#new (0)': [{ type: fqn('U#'), path: ['r'] }],
        'U#new (0)': [object('one')],
      },
      { symbols: 'C# S# U# one.', bases: { 'S#': ['C'], 'U#': ['C'] } },
    );
    expect(await answer(files, 'm', { ...NEW_R, receiverType: fqn('S#') })).toBe(one('one.m().'));
  });
});

describe('an object and its modules (rules 5e and 7)', () => {
  it('a name of a function that holds the same name of its prototype', async () => {
    // F.prototype.n = f; F.n = new F().n; F.n()
    const files: Files = {
      [A]: {
        symbols: 'F(). f().',
        members: {
          'F(). n': [statics(written({ type: 'F', path: ['n'] })), written('f().')],
        },
      },
    };
    const extra: Extra = { receiverObject: fqn('F().'), receiverStatic: true };
    expect(await answer(files, 'F.n', extra)).toBe(one('f().'));
  });

  it('`this.go()` of an object that holds a method read through a field', async () => {
    // const o = { go: x.a.b, .. }, x an X, whose field `a` is a D
    const T = 'src/t.ts';
    const files: Files = {
      [T]: {
        symbols: 'o. X# D#',
        members: {
          'o. go': [statics(written({ type: 'X', path: ['a', 'b'] }))],
          'X# a': [{ type: 'D' }],
          'D# b': [method('D#b().', T)],
        },
      },
    };
    const extra: Extra = { receiverObject: fqn('o.', T), receiverStatic: true };
    expect(await answer(files, 'this.go', extra, T)).toBe(one('D#b().', T));
  });

  describe('`u.extend(u, require("./w"))`, then `u.n()`', () => {
    const W = 'src/w.js';
    const copying = (w: FileSpec, others: Files = {}): Files => ({
      [A]: {
        symbols: 'u.',
        members: {
          'u. extend': [statics(method('u.extend().'))],
          'u. n': [statics(method('u.n().'))],
          'u. *': [statics({ by: 'u.extend', module: './w' }), statics(written({ settled: true }))],
          'u.extend(). =': [{}],
        },
      },
      [W]: w,
      ...others,
    });
    const N: Extra = { receiverObject: fqn('u.'), receiverStatic: true };
    const CLOSED = { '- *': [{ settled: true }] } as const;
    const isFunction = (rest: string): FileSpec => ({
      exports: [{ name: 'export=', fqn: fqn(rest, W) }],
      isCommonJs: true,
      members: CLOSED,
    });

    it('w is a function of its statement: it has the names its table lists alone', async () => {
      expect(await answer(copying(isFunction('exports().')), 'u.n', N)).toBe(one('u.n().'));
      expect(await answer(copying(isFunction('exports#')), 'u.n', N)).toBe(REFUSED);
    });

    it('w exports nothing, and its MODULE says that it holds nothing else', async () => {
      expect(await answer(copying({ members: CLOSED }), 'u.n', N)).toBe(one('u.n().'));
      expect(await answer(copying({}), 'u.n', N)).toBe(REFUSED);
    });

    it('w is the whole of another module, but for a name that w declares too', async () => {
      const w: FileSpec = {
        exports: [{ name: 'export=', local: 'v' }],
        isCommonJs: true,
        imports: ['v = ./v'],
        members: CLOSED,
      };
      const v: Files = { 'src/v.js': { symbols: 'k().', exports: own('k') } };
      expect(await answer(copying(w, v), 'u.n', N)).toBe(one('u.n().'));
      expect(await answer(copying({ ...w, symbols: 'v.' }, v), 'u.n', N)).toBe(REFUSED);
    });
  });
});

describe('the exports of a CommonJS module (COMMONJS)', () => {
  const W = 'src/w.js';
  const using = (imported: string, w: FileSpec, others: Files = {}): Files => ({
    [A]: { imports: [`x = ./w ${imported}`] },
    [W]: { isCommonJs: true, ...w },
    ...others,
  });

  it('`default` is `module.exports` first, then what is stored as `exports.default`', async () => {
    const files = using('default', {
      exports: [
        { name: 'default', fqn: fqn('g().', W) },
        { name: 'export=', fqn: fqn('f().', W) },
      ],
    });
    expect(await answer(files, 'x')).toBe(either(`${W}/f().`, `${W}/g().`));
  });

  it('a name of a whole module that the file imports and declares: neither', async () => {
    const w: FileSpec = { exports: [{ name: 'export=', local: 'v' }], imports: ['v = ./v'] };
    const v: Files = { 'src/v.js': { symbols: 'k().', exports: own('k') } };
    expect(await answer(using('k', w, v), 'x')).toBe(one('k().', 'src/v.js'));
    const both = using('k', { ...w, symbols: 'v().' }, v);
    expect(await answer(both, 'x')).toBe('unresolved no-definition');
  });

  it('a static name that the class declares and the code writes: either function', async () => {
    const files = using('k', {
      symbols: 'K# f().',
      exports: [{ name: 'export=', local: 'K' }],
      members: {
        'K# k': [statics(method('K#k().', W)), statics({ overwritten: true, fqn: fqn('f().', W) })],
      },
    });
    expect(await answer(files, 'x')).toBe(either(`${W}/K#k().`, `${W}/f().`));
  });
});

const bothWriting = (file: string): Files => ({
  [file]: {
    symbols: 'C# S# f(). g().',
    members: {
      'C#new ()': [{ type: fqn('S#', file) }],
      'C# m': [{ overwritten: true, certain: true, fqn: fqn('f().', file) }],
      'S# m': [{ overwritten: true, certain: true, fqn: fqn('g().', file) }],
    },
  },
});

describe('`this.m()` where the code writes m (rule 5a)', () => {
  it('a JavaScript class: what a subclass writes too; a TypeScript one: its own chain’s', async () => {
    const extra: Extra = { receiverType: 'C' };
    const T = 'src/t.ts';
    expect(await answer(bothWriting(A), 'this.m', extra)).toBe(either('f().', 'g().'));
    expect(await answer(bothWriting(T), 'this.m', extra, T)).toBe(one('f().', T));
  });
});

describe('the order of the rules, and one batch (rules 5c, 5d, 5e)', () => {
  it('a receiver’s built-in answers before the call it comes from', async () => {
    const sites = [
      site(A, 'make', {}, 'inner'),
      site(A, 'x.trim', { receiverBuiltin: 'String', receiverCall: 'inner' }, 'outer'),
    ];
    const got = await resolveAll(lookup({ [A]: { symbols: 'make().' } }), sites);
    expect(got.map(read)).toEqual([`resolved ${A}/make(). 0.9`, 'external builtin']);
  });

  it('`receiverObject` is a call’s: a base of the same words is read by its name', async () => {
    const files: Files = {
      [A]: { symbols: 'o. K#', members: { 'o. K': [statics(method('o.K().'))] } },
    };
    const extra: Extra = { receiverObject: fqn('o.'), receiverStatic: true };
    expect(await answer(files, 'K', extra)).toBe(one('o.K().'));
    expect(await answer(files, 'K', { ...extra, kind: 'base' })).toBe(`resolved ${A}/K# 0.9`);
  });

  it('two calls, each the receiver of the other, end', async () => {
    const sites = [
      site(A, 'x.m', { receiverCall: 'b' }, 'a'),
      site(A, 'y.m', { receiverCall: 'a' }, 'b'),
    ];
    const got = await resolveAll(lookup({ [A]: {} }), sites);
    expect(got.map(read)).toEqual([REFUSED, REFUSED]);
  });

  it('a call that is another’s receiver is answered once', async () => {
    const asked: string[] = [];
    const definitions = lookup({ [A]: { symbols: 'make().' } });
    const counting: DefinitionLookup = {
      ...definitions,
      symbolNamed: (file, name) => {
        asked.push(name);
        return definitions.symbolNamed(file, name);
      },
    };
    const inner = site(A, 'make', {}, 'inner');
    const outer = site(A, 'x.m', { receiverCall: 'inner' }, 'outer');
    await resolveAll(counting, [outer, inner]);
    expect(asked.filter((name) => name === 'make')).toEqual(['make']);
  });

  it('a file’s own `process` is no host global: its built-in method’s result is followed', async () => {
    const sites = [
      site(A, 'process.trim', { receiverBuiltin: 'String' }, 'inner'),
      site(A, 'toUpperCase', { computedReceiver: true, receiverCall: 'inner' }, 'outer'),
    ];
    const own5d = await resolveAll(lookup({ [A]: { symbols: 'process.' } }), sites);
    expect(own5d.map(read)).toEqual(['external builtin', 'external builtin']);
    const host = await resolveAll(lookup({ [A]: {} }), sites);
    expect(host.map(read)).toEqual(['external builtin', REFUSED]);
  });

  it('a method with a host global’s name, `z.a().process().b()`, is not one', async () => {
    const closed = { computedReceiver: true, receiverCallClosed: true } as const;
    const sites = [
      site(A, 'z.a', {}, '1'),
      site(A, 'process', { ...closed, receiverCall: '1' }, '2'),
      site(A, 'b', { ...closed, receiverCall: '2' }, '3'),
    ];
    const got = await resolveAll(lookup({ [A]: { imports: ['z = zod z'] } }), sites);
    expect(got.map(read)).toEqual(Array.from({ length: 3 }, () => 'external external-root'));
  });
});
