// BMO-268 (controller decision 520): what ts-path answers for a call on a JavaScript variable or field the
// extractor read a class for (RefSite.receiverType, receiverPath, receiverTypes, TypeMember.type), and for
// the own names of a file with no import or export. Every expected answer is worked out by hand from
// decision 520b and 520c, C-RESOLVE's rules 5a, 5b and 6, and ECMA-262, over a hand-built
// DefinitionLookup, never from running the resolver:
// - a receiver that is an X runs X's member, or its nearest base's (10.1.8.1); one that may be an X or a Y
//   has both as candidates (decision 510), and a class the file does not tell leaves no answer (502);
// - `new F()` of a function gives an object whose prototype is `F.prototype` (10.2.2, 10.1.14);
// - a field is an own property: what the class and its bases write to it is all it holds, a subclass's
//   constructor last (15.7.14, 13.3.7.1);
// - Node runs a file as a module of its own, CommonJS or ES (modules.html "The module wrapper", esm.md
//   "Enabling"), so its top-level names are its alone, with or without an import or export.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeBases,
  LookupTypeMember,
  ModuleExport,
  ModuleExports,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

interface FileSpec {
  /** The module-level SYMBOLs less the file: `f().`, `C#`, `x.`. */
  readonly symbols?: string;
  /** The names an ES module exports, each under its own name; undefined for a file with no export. */
  readonly esm?: string;
  /** A CommonJS file's table. */
  readonly cjs?: readonly ModuleExport[];
  /** `<local> = <module>` for the whole module, `<local> = <module> <imported>` for one name of it. */
  readonly imports?: readonly string[];
  /** `<owner> [static ]<method|accessor|field|own> <name>[: <type>][ settled][ -> <SYMBOL>]`. */
  readonly members?: readonly string[];
  /** `C < B`, or `C < ?` for a base the file does not tell. */
  readonly bases?: readonly string[];
}
type Files = Readonly<Record<string, FileSpec>>;

const fqn = (file: string, rest: string): string => `\`${file}\`/${rest}`;
const nameOf = (symbol: string): string => symbol.replace(/(?:\(\))?[.#]$/, '');
const words = (text = ''): string[] => text.split(' ').filter(Boolean);

function tableOf({ cjs, esm }: FileSpec): ModuleExports | undefined {
  if (cjs !== undefined) return { entries: cjs, complete: false, commonJs: true };
  return { entries: words(esm).map((name) => ({ name, local: name })), complete: true };
}

function bindingOf(text: string): ImportBindingRef {
  const [local = '', , module = '', imported] = words(text);
  return { module, relativeDepth: 0, local, ...(imported === undefined ? {} : { imported }) };
}

const MEMBER =
  /^(\S+) (static )?(method|accessor|field|own) (\S+?)(?:: (\S+))?( settled)?(?: -> (\S+))?$/;

function memberOf(file: string, text: string): { owner: string; member: LookupTypeMember } {
  const [, owner = '', isStatic, kind = '', name = '', type, settled, target] =
    MEMBER.exec(text) ?? [];
  if (kind === '') throw new Error(`no member: ${text}`);
  const own = kind === 'own' ? undefined : `${owner}${name}${kind === 'field' ? '.' : '().'}`;
  const symbol = target ?? own;
  return {
    owner: owner === '*' ? '*' : fqn(file, owner),
    member: {
      name,
      kind:
        kind === 'field' || kind === 'own' ? 'property' : kind === 'method' ? 'method' : 'accessor',
      static: isStatic !== undefined,
      filePath: wsPath(file),
      ...(symbol === undefined ? {} : { fqn: fqn(file, symbol) }),
      ...(type === undefined ? {} : { type: type.endsWith('#') ? fqn(file, type) : type }),
      ...(kind === 'own' ? { overwritten: true as const } : {}),
      ...(settled === undefined ? {} : { settled: true as const }),
    },
  };
}

function lookup(files: Files): DefinitionLookup {
  const named = (file: string, name: string): string[] =>
    words(files[file]?.symbols)
      .filter((symbol) => nameOf(symbol) === name)
      .map((symbol) => fqn(file, symbol));
  const members = Object.entries(files).flatMap(([file, spec]) =>
    (spec.members ?? []).map((text) => memberOf(file, text)),
  );
  const bases = Object.entries(files).flatMap(([file, spec]) =>
    (spec.bases ?? []).map((text): { owner: string; entry: LookupTypeBases } => {
      const [name = '', , base = ''] = words(text);
      const complete = base !== '?';
      return {
        owner: fqn(file, `${name}#`),
        entry: { filePath: wsPath(file), bases: complete ? [base] : [], complete },
      };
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
    moduleExports: (file) => tableOf(files[file] ?? {}),
    definerExported: (file, name) => words(files[file]?.esm).includes(name),
    typeMembers: (owner, name) =>
      members.filter((m) => m.owner === owner && m.member.name === name).map((m) => m.member),
    typeBases: (owner) => bases.filter((b) => b.owner === owner).map((b) => b.entry),
    declaredReturns: () => [],
  };
}

type Extra = Partial<Omit<RefSite, 'nameParts'>>;

const less = (text: string): string => text.replaceAll('`', '');

/** The answer for one site of `from`: `<target>[ | <candidate>..] <confidence>`, else its reason. */
async function answer(files: Files, from: string, dotted: string, extra: Extra): Promise<string> {
  const resolver = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const nodeId = `file:${from}:CALL:$root:0`;
  const site: RefSite = {
    id: `${nodeId}#0`,
    nodeId,
    filePath: wsPath(from),
    kind: 'call',
    scope: `file:${from}:MODULE`,
    position: { row: 1, column: 4 },
    nameParts: dotted.split('.'),
    ...extra,
  };
  const [got, more] = (await resolver.resolve(wsPath(from), [site])).resolutions;
  if (got === undefined || more !== undefined) throw new Error('expected 1 resolution');
  const { status, target, candidates, reason, confidence } = got;
  if (target === undefined) return `${status} ${reason ?? 'no reason'}`;
  const all = (candidates ?? []).map((c) => less(c.fqn));
  if (status === 'ambiguous' && !all.includes(less(target.fqn))) throw new Error('target left out');
  const others = all.filter((text) => text !== less(target.fqn)).toSorted();
  return `${status} ${[less(target.fqn), ...others].join(' | ')} ${String(confidence)}`;
}

const REFUSED = 'unresolved receiver-unknown';
const A = 'src/a.js';

/** What the file `src/x.js` exports: X and Y, each with a method m, and Z, which inherits X's. */
const LIB: FileSpec = {
  symbols: 'X# Y# Z# make().',
  esm: 'X Y Z make',
  members: ['X# method m', 'X# method n', 'Y# method m'],
  bases: ['Z < X'],
};
const USES = ['X = ./x.js X', 'Y = ./x.js Y', 'Z = ./x.js Z', 'make = ./x.js make', 'NS = ./x.js'];

const maker = (...members: string[]): FileSpec => ({ symbols: 'F().', esm: 'F', members });

/** A `new F()` receiver's m, F declared in the file and F imported. */
const ofMaker = async (spec: FileSpec, from = A): Promise<string[]> => [
  await answer({ [from]: spec }, from, 'x.m', { receiverType: 'F' }),
  await answer({ [from]: { imports: ['F = ./f.js F'] }, 'src/f.js': spec }, from, 'x.m', {
    receiverType: 'F',
  }),
];

describe('the class a receiver holds: `receiverType` in JavaScript (520b)', () => {
  const world = (own: FileSpec = {}): Files => ({
    [A]: { imports: USES, ...own },
    'src/x.js': LIB,
  });
  it.each<readonly [string, FileSpec, string, string]>([
    ['an imported class', {}, 'X', 'resolved src/x.js/X#m(). 0.8'],
    ['an inherited method', {}, 'Z', 'resolved src/x.js/X#m(). 0.8'],
    ['a member of a namespace import', {}, 'NS.Y', 'resolved src/x.js/Y#m(). 0.8'],
    ['a name the namespace has not', {}, 'NS.Gone', REFUSED],
    ['a function of the namespace', {}, 'NS.make', REFUSED],
    ['a member of a name that is no module', {}, 'X.Y', REFUSED],
    ['a name nothing binds', {}, 'Gone', REFUSED],
    ['an imported function with nothing stored on its prototype', {}, 'make', REFUSED],
    [
      'a class of the file',
      { symbols: 'K#', members: ['K# method m'] },
      'K',
      'resolved src/a.js/K#m(). 0.8',
    ],
    [
      'a class in a function, by its SYMBOL',
      { members: ['f().K# method m'] },
      '`src/a.js`/f().K#',
      'resolved src/a.js/f().K#m(). 0.8',
    ],
    ['one with no such method', { members: ['f().K# method n'] }, '`src/a.js`/f().K#', REFUSED],
    ['a variable of the file', { symbols: 'K.' }, 'K', REFUSED],
  ])('%s', async (_what, own, type, want) => {
    expect(await answer(world(own), A, 'x.m', { receiverType: type, boundLocally: true })).toBe(
      want,
    );
  });

  it('a class a CommonJS file exports, as a whole and as a property', async () => {
    const files: Files = {
      [A]: { imports: ['X = ./x.js', 'r = ./r.js', 'K = ./r.js K'] },
      'src/x.js': {
        symbols: 'X#',
        cjs: [{ name: 'export=', local: 'X' }],
        members: ['X# method m'],
      },
      'src/r.js': { symbols: 'K#', cjs: [{ name: 'K', local: 'K' }], members: ['K# method m'] },
    };
    expect([
      await answer(files, A, 'x.m', { receiverType: 'X' }),
      await answer(files, A, 'x.m', { receiverType: 'K' }),
      await answer(files, A, 'x.m', { receiverType: 'r.K' }),
    ]).toEqual([
      'resolved src/x.js/X#m(). 0.8',
      'resolved src/r.js/K#m(). 0.8',
      'resolved src/r.js/K#m(). 0.8',
    ]);
  });

  it('a constructor function: what the code stores on its prototype', async () => {
    const one = maker('F(). method m -> F.prototype.m().');
    const two = maker('F(). method m -> F.prototype.m().', 'F(). method m -> g().');
    const own = maker('F(). static method m -> F.m().');
    const open = maker('F(). method m -> F.prototype.m().', 'F(). own m');
    expect([
      await ofMaker(one),
      await ofMaker(two),
      await ofMaker(own),
      await ofMaker(open),
    ]).toEqual([
      ['resolved src/a.js/F.prototype.m(). 0.8', 'resolved src/f.js/F.prototype.m(). 0.8'],
      [
        'ambiguous src/a.js/F.prototype.m(). | src/a.js/g(). 0.5',
        'ambiguous src/f.js/F.prototype.m(). | src/f.js/g(). 0.5',
      ],
      [REFUSED, REFUSED],
      [REFUSED, REFUSED],
    ]);
    // A TypeScript file's `receiverType` is a type's name, and a function is no type.
    expect(await ofMaker(one, 'src/a.ts')).toEqual([REFUSED, REFUSED]);
  });

  it('a name with no computed part before it: `new X().m()`', async () => {
    const site = { receiverType: 'X', computedReceiver: true } as const;
    expect(await answer(world(), A, 'm', site)).toBe('resolved src/x.js/X#m(). 0.8');
  });
});

describe('several classes: `receiverTypes` (520b, decision 510)', () => {
  const own: FileSpec = {
    symbols: 'K#',
    members: ['K# own m -> g().', 'K# own m -> h().'],
    imports: USES,
  };
  const files: Files = { [A]: own, 'src/x.js': LIB };
  it.each<readonly [string, string, readonly string[], string]>([
    ['each has its own', 'x.m', ['X', 'Y'], 'ambiguous src/x.js/X#m(). | src/x.js/Y#m(). 0.5'],
    [
      'the first is the target',
      'x.m',
      ['Y', 'X'],
      'ambiguous src/x.js/Y#m(). | src/x.js/X#m(). 0.5',
    ],
    ['one method for both', 'x.m', ['X', 'Z'], 'resolved src/x.js/X#m(). 0.8'],
    [
      'one of them has two',
      'x.m',
      ['Y', 'K'],
      'ambiguous src/x.js/Y#m(). | src/a.js/g(). | src/a.js/h(). 0.5',
    ],
    ['one has no such method', 'x.n', ['X', 'Y'], REFUSED],
    ['one is not found', 'x.m', ['X', 'Gone'], REFUSED],
    ['the first is not found', 'x.m', ['Gone', 'X'], REFUSED],
    ['a class and a built-in', 'x.has', ['X', 'Map'], REFUSED],
    ['two built-ins that have it', 'x.has', ['Set', 'Map'], 'external builtin'],
    ['two built-ins, one without it', 'x.get', ['Map', 'Set'], REFUSED],
  ])('%s', async (_what, call, receiverTypes, want) => {
    expect(await answer(files, A, call, { receiverTypes, boundLocally: true })).toBe(want);
  });

  it('on a call with no name before it, and on no base', async () => {
    const receiverTypes = ['X', 'Y'];
    expect([
      await answer(files, A, 'm', { receiverTypes, computedReceiver: true }),
      await answer(files, A, 'm', { receiverTypes }),
      await answer(files, A, 'NS.X', { receiverTypes, kind: 'base' }),
    ]).toEqual([
      'ambiguous src/x.js/X#m(). | src/x.js/Y#m(). 0.5',
      'unresolved no-definition',
      'resolved src/x.js/X# 0.8',
    ]);
  });
});

/** C extends B of another file, with these entries under f. */
const fieldWorld = (c: readonly string[], b: readonly string[] = [], base = 'B'): Files => ({
  [A]: {
    symbols: 'C#',
    imports: [...USES, 'B = ./b.js B'],
    members: c.map((text) => `C# ${text}`),
    bases: [`C < ${base}`],
  },
  'src/b.js': {
    symbols: 'B#',
    esm: 'B',
    // The base's file knows the same classes by other names.
    imports: ['Ex = ./x.js X', 'Why = ./x.js Y'],
    members: b.map((text) => `B# ${text}`),
  },
  'src/x.js': LIB,
});
/** The same, beside a file that writes f and g on an object it does not tell. */
const openWorld = (c: string): Files => ({
  ...fieldWorld([c]),
  'src/o.js': { members: ['* own f', '* own g'] },
});
const through = (...receiverPath: string[]) => ({ receiverType: 'C', receiverPath });

describe('the field of a JavaScript class: `receiverPath` (520b)', () => {
  const C = { receiverType: 'C', receiverPath: ['f'] } as const;
  const BOTH = 'ambiguous src/x.js/X#m(). | src/x.js/Y#m(). 0.5';
  const X = 'resolved src/x.js/X#m(). 0.8';
  const Y = 'resolved src/x.js/Y#m(). 0.8';
  it.each<readonly [string, readonly string[], readonly string[], string]>([
    ['declared', ['field f: X'], [], X],
    ['written alone', ['own f: X'], [], X],
    ['two classes declared', ['field f: X', 'field f: Y'], [], BOTH],
    ['two classes written', ['own f: X', 'own f: Y'], [], BOTH],
    ['no class', ['field f'], [], REFUSED],
    ['written, no class', ['own f'], [], REFUSED],
    ['nothing', [], [], REFUSED],
    ["a base's, read in its file", [], ['field f: Ex'], X],
    ['what a base writes', [], ['own f: Why'], Y],
    ['both write it', ['own f: X'], ['own f: Why'], BOTH],
    ["the class writes it last: not the base's", ['own f: X settled'], ['own f: Why settled'], X],
    ['a method of the base may write after', ['own f: X settled'], ['own f: Why'], BOTH],
    ['a base writes another value', ['own f: X'], ['own f'], REFUSED],
    ['an accessor takes the write', ['accessor f', 'own f: X'], [], REFUSED],
    ['a method of the name', ['method f', 'own f: X'], [], REFUSED],
    ['a static field', ['static field f: X'], [], REFUSED],
    ['of a class with no method m', ['field f: make'], [], REFUSED],
    ['a built-in', ['field f: Map'], [], REFUSED],
  ])('%s', async (_what, c, b, want) => {
    expect(await answer(fieldWorld(c, b), A, 'this.f.m', C)).toBe(want);
    expect(await answer(fieldWorld(c, b), A, 'c.f.m', { ...C, boundLocally: true })).toBe(want);
  });

  it('a base no file tells may hold anything, and adds nothing to what the class writes', async () => {
    expect([
      await answer(fieldWorld(['own f: X'], [], '?'), A, 'this.f.m', C),
      await answer(fieldWorld(['field f: X'], [], 'Gone'), A, 'this.f.m', C),
      await answer(fieldWorld([], [], '?'), A, 'this.f.m', C),
    ]).toEqual([X, X, REFUSED]);
  });

  it('a built-in method of what it holds, and a private field by its name alone', async () => {
    const priv = { receiverType: 'C', receiverPath: ['#f'], computedReceiver: true } as const;
    expect([
      await answer(fieldWorld(['field f: Map']), A, 'this.f.get', C),
      await answer(fieldWorld(['field #f: X']), A, 'm', priv),
    ]).toEqual(['external builtin', X]);
  });

  it('a field of a field, a null-safe step, and a step the source does not tell', async () => {
    const files: Files = {
      ...fieldWorld(['field a: D']),
      'src/d.js': { symbols: 'D#', esm: 'D', imports: ['X = ./x.js X'], members: ['D# own f: X'] },
    };
    const linked: Files = {
      ...files,
      [A]: { ...files[A], imports: [...USES, 'D = ./d.js D'] },
    };
    expect([
      await answer(linked, A, 'this.a.f.m', through('a', 'f')),
      await answer(linked, A, 'this.a.f.m', through('a?', 'f?')),
      await answer(linked, A, 'this.a.g.m', through('a', 'g')),
      await answer(linked, A, 'this.a.f.m', through('a', 'f', '[]')),
      // `D` is bound in no import of the file.
      await answer(files, A, 'this.a.f.m', through('a', 'f')),
    ]).toEqual([X, X, REFUSED, REFUSED, REFUSED]);
  });

  it('a file that writes the name on an object it does not tell (514d): no answer', async () => {
    expect([
      await answer(openWorld('field f: X'), A, 'this.f.m', C),
      await answer(openWorld('own f: X'), A, 'this.f.m', C),
      await answer(openWorld('field #f: X'), A, 'm', {
        receiverType: 'C',
        receiverPath: ['#f'],
        computedReceiver: true,
      }),
    ]).toEqual([REFUSED, REFUSED, X]);
  });

  it('a TypeScript class keeps its declared type, whatever a file writes', async () => {
    const ts: Files = {
      [A]: { imports: ['C = ./c.ts C'] },
      'src/c.ts': {
        symbols: 'C#',
        esm: 'C',
        imports: ['X = ./x.js X'],
        members: ['C# field f: X', 'C# field g: X', 'C# field g: X', '* own f'],
      },
      'src/x.js': LIB,
    };
    expect([
      await answer(ts, A, 'c.f.m', C),
      // Two declarations of one name: rule 5b refuses, as before.
      await answer(ts, A, 'c.g.m', { receiverType: 'C', receiverPath: ['g'] }),
    ]).toEqual([X, REFUSED]);
  });

  it('a TypeScript file reads a JavaScript class alike', async () => {
    const files = fieldWorld(['own f: X']);
    const ts: Files = {
      ...files,
      [A]: { ...files[A], esm: 'C' },
      'src/t.ts': { imports: ['C = ./a.js C'] },
    };
    expect(await answer(ts, 'src/t.ts', 'c.f.m', C)).toBe(X);
  });
});

describe('a file with no import or export answers its own names (520c, amending 407 Q4)', () => {
  const own: FileSpec = {
    symbols: 'f(). B# C#',
    members: ['B# method m', 'C# method n', 'C# own p -> f().', 'C# own p -> g().'],
    bases: ['C < B'],
  };
  it.each(['src/a.js', 'src/a.jsx', 'src/a.mjs', 'src/a.cjs'])('%s', async (file) => {
    const ask = (call: string, extra: Extra = {}) => answer({ [file]: own }, file, call, extra);
    const self = { receiverType: 'C' } as const;
    expect([
      await ask('f'),
      await ask('C'),
      await ask('B', { kind: 'base' }),
      await ask('c.m', self),
      await ask('this.m', self),
      await ask('super.m', self),
      await ask('this.p', self),
      await ask('gone'),
      await ask('alert'),
      await ask('gone.m'),
    ]).toEqual([
      `resolved ${file}/f(). 0.9`,
      `resolved ${file}/C# 0.9`,
      `resolved ${file}/B# 0.9`,
      `resolved ${file}/B#m(). 0.8`,
      `resolved ${file}/B#m(). 0.8`,
      `resolved ${file}/B#m(). 0.8`,
      `ambiguous ${file}/f(). | ${file}/g(). 0.5`,
      'unresolved no-definition',
      'unresolved no-definition',
      REFUSED,
    ]);
  });

  it('a name another such file declares stays unresolved: no global is guessed', async () => {
    const files: Files = { [A]: {}, 'src/lib.js': own };
    expect([await answer(files, A, 'f', {}), await answer(files, A, 'C', {})]).toEqual([
      'unresolved no-definition',
      'unresolved no-definition',
    ]);
  });
});
