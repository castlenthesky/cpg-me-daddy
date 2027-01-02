// BMO-268 (controller decision 520): what ts-path answers for a call on a JavaScript variable or field the
// extractor read a class for (RefSite.receiverType, receiverPath, receiverTypes, the FIELD VALUES), and for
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
import { requiredName } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  JsdocReceiver,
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
  /**
   * `<owner> [static ]<method|accessor|field|own|said> <name>[: <type>][ -> <SYMBOL>]` (`said`: by a comment), and a
   * FIELD VALUE:
   * `<owner>= holds <name>: <type, ? or null>[ certain][ settled]`.
   */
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
  /^(\S+) (static )?(method|accessor|field|own|said|holds) (\S+?)(?:: (\S+))?( certain)?( settled)?(?: -> (\S+))?$/;

function memberOf(file: string, text: string): { owner: string; member: LookupTypeMember } {
  const [, owner = '', isStatic, kind = '', name = '', type, certain, settled, target] =
    MEMBER.exec(text) ?? [];
  if (kind === '') throw new Error(`no member: ${text}`);
  const isNamed = /^(?:method|accessor|field)$/.test(kind);
  const own = isNamed ? `${owner}${name}${kind === 'field' ? '.' : '().'}` : undefined;
  const symbol = target ?? own;
  const isTold = type !== undefined && type !== '?' && type !== 'null';
  return {
    owner: owner.startsWith('*') ? owner : fqn(file, owner),
    member: {
      name,
      kind: kind === 'method' || kind === 'accessor' ? kind : 'property',
      static: isStatic !== undefined,
      filePath: wsPath(file),
      ...(symbol === undefined ? {} : { fqn: fqn(file, symbol) }),
      ...(isTold ? { type: type } : {}),
      ...(type === 'null' ? { nullable: true as const } : {}),
      ...(kind === 'own' || kind === 'holds' ? { overwritten: true as const } : {}),
      ...(certain === undefined ? {} : { certain: true as const }),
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

  it.each<readonly [string, readonly string[], string]>([
    ['one', ['F(). method m -> F.prototype.m().'], 'resolved src/f.js/F.prototype.m(). 0.8'],
    [
      'two',
      ['F(). method m -> F.prototype.m().', 'F(). method m -> g().'],
      'ambiguous src/f.js/F.prototype.m(). | src/f.js/g(). 0.5',
    ],
    ['one not told', ['F(). method m -> F.prototype.m().', 'F(). own m'], REFUSED],
  ])('a constructor function of a namespace import: %s', async (_what, members, want) => {
    const files = { [A]: { imports: ['NS = ./f.js'] }, 'src/f.js': maker(...members) };
    expect(await answer(files, A, 'x.m', { receiverType: 'NS.F' })).toBe(want);
  });

  it('a function of a namespace import is no type in a TypeScript file either', async () => {
    const files = {
      'src/a.ts': { imports: ['NS = ./f.js'] },
      'src/f.js': maker('F(). method m -> F.prototype.m().'),
    };
    expect(await answer(files, 'src/a.ts', 'x.m', { receiverType: 'NS.F' })).toBe(REFUSED);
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

/**
 * What a class's code says of a field, as C-EXTRACT lists it: `field f: X` (a definition, `f = new X()`),
 * `own f: X` (written on `this`, not declared), then `later` when a method writes the X of a field
 * definition, or `first` when the constructor's own statement makes the write; `?` is a value the source
 * does not tell, `null` none; `any` is `this[k] = v`. Any other text is a member as `memberOf` reads it.
 */
function saysOf(owner: string, text: string): readonly string[] {
  if (text === 'any') return [`${owner}= holds *: ?`];
  const [, kind = '', name = '', type = '', when] =
    /^(field|own) (\S+): (\S+)(?: (later|first))?$/.exec(text) ?? [];
  if (kind === '') return [`${owner} ${text}`];
  const isCertain = kind === 'field' || when === 'first';
  const how = `${isCertain ? ' certain' : ''}${isCertain && when !== 'later' ? ' settled' : ''}`;
  return [`${owner} ${kind} ${name}`, `${owner}= holds ${name}: ${type}${how}`];
}

/** C extends B of another file, and what the code of each says of its fields. */
const fieldWorld = (c: readonly string[], b: readonly string[] = [], base = 'B'): Files => ({
  [A]: {
    symbols: 'C#',
    imports: [...USES, 'B = ./b.js B'],
    members: ['k().D# method m', ...c.flatMap((text) => saysOf('C#', text))],
    bases: [`C < ${base}`],
  },
  'src/b.js': {
    symbols: 'B#',
    esm: 'B',
    // The base's file knows the same classes by other names.
    imports: ['Ex = ./x.js X', 'Why = ./x.js Y'],
    members: ['k().D# method m', ...b.flatMap((text) => saysOf('B#', text))],
  },
  'src/x.js': LIB,
});
/** The same, beside a file that writes f and g on an object it does not tell. */
const openWorld = (c: string, owner: '*' | '*='): Files => ({
  ...fieldWorld([c]),
  'src/o.js': { members: [`${owner} own f`, `${owner} own g`] },
});
/** The same C over a TypeScript B that declares f a Y. */
const overTypeScript = (...c: string[]): Files => {
  const files = fieldWorld(c);
  return {
    [A]: { ...files[A], imports: [...USES, 'B = ./b.ts B'] },
    'src/b.ts': {
      symbols: 'B#',
      esm: 'B',
      imports: ['Why = ./x.js Y'],
      members: ['B# field f: Why'],
    },
    'src/x.js': LIB,
  };
};
const through = (...receiverPath: string[]) => ({ receiverType: 'C', receiverPath });

describe('the field of a JavaScript class: `receiverPath` (520b)', () => {
  const C = { receiverType: 'C', receiverPath: ['f'] } as const;
  const BOTH = 'ambiguous src/x.js/X#m(). | src/x.js/Y#m(). 0.5';
  const X = 'resolved src/x.js/X#m(). 0.8';
  const Y = 'resolved src/x.js/Y#m(). 0.8';
  it.each<readonly [string, readonly string[], readonly string[], string]>([
    ['declared', ['field f: X'], [], X],
    ['written alone', ['own f: X'], [], X],
    ['two classes declared', ['field f: X', 'field f: Y later'], [], BOTH],
    ['two classes written', ['own f: X', 'own f: Y'], [], BOTH],
    ['no class', ['field f: null'], [], REFUSED],
    ['written, no class', ['own f: ?'], [], REFUSED],
    ['a class and an unknown value', ['field f: X', 'field f: ? later'], [], REFUSED],
    ['a class, and any name written', ['field f: X', 'any'], [], REFUSED],
    ['nothing', [], [], REFUSED],
    ["a base's, read in its file", [], ['field f: Ex'], X],
    ['what a base writes', [], ['own f: Why'], Y],
    ['a base writes any name', ['field f: X'], ['any'], REFUSED],
    ['both write it', ['own f: X'], ['own f: Why'], BOTH],
    ["the class writes it last: not the base's", ['own f: X first'], ['own f: Why first'], X],
    ['a method of the base may write after', ['own f: X first'], ['own f: Why'], BOTH],
    ['a base writes another value', ['own f: X'], ['own f: ?'], REFUSED],
    // ECMA-262 10.2.2, 13.3.7.1, 15.7.14: `super(..)` runs the base's definitions and constructor, then
    // the class's own definitions run, then the rest of its constructor; a method may run at any time.
    ['the base declares it, the class writes it', ['own f: X'], ['field f: Why'], BOTH],
    ['... in its constructor', ['own f: X first'], ['field f: Why'], X],
    ['... and the base again in a method', ['own f: X first'], ['field f: Why later'], BOTH],
    ['... a value it does not tell', ['own f: ?'], ['field f: Why'], REFUSED],
    ['... null', ['own f: null'], ['field f: Why'], Y],
    ['the class declares it, a base method writes it', ['field f: X'], ['own f: Why'], BOTH],
    ["... the base's constructor", ['field f: X'], ['own f: Why first'], X],
    ['... a value it does not tell', ['field f: X'], ['own f: ?'], REFUSED],
    ['... in its constructor', ['field f: X'], ['own f: ? first'], X],
    ['both declare it', ['field f: X'], ['field f: Why'], X],
    ['both, and a base method writes it', ['field f: X'], ['field f: Why later'], BOTH],
    ['the class declares it and gives nothing', ['field f: null'], ['field f: Why'], REFUSED],
    ['an accessor takes the write', ['accessor f', 'own f: X'], [], REFUSED],
    ["a base's accessor takes the write", ['own f: X'], ['accessor f'], REFUSED],
    ["the class's accessor takes the base's", ['accessor f'], ['own f: Why'], REFUSED],
    ['a field definition makes its own property (10.1.9.2)', ['field f: X'], ['accessor f'], X],
    ['an own property comes before an accessor', ['accessor f'], ['field f: Why'], Y],
    ['a method of the name', ['method f', 'own f: X'], [], REFUSED],
    ['a static field', ['static field f'], [], REFUSED],
    ['of a class with no method m', ['field f: make'], [], REFUSED],
    ['a built-in', ['field f: Map'], [], REFUSED],
    [
      'a class in a function',
      ['field f: `src/a.js`/k().D#'],
      [],
      'resolved src/a.js/k().D#m(). 0.8',
    ],
    [
      "... of the base's file",
      [],
      ['field f: `src/b.js`/k().D#'],
      'resolved src/b.js/k().D#m(). 0.8',
    ],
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
      // No computed name is a private one (ECMA-262 15.7.1).
      await answer(fieldWorld(['field #f: X', 'any']), A, 'm', priv),
    ]).toEqual(['external builtin', X, X]);
  });

  it('a field of a field, a null-safe step, and a step the source does not tell', async () => {
    const files: Files = {
      ...fieldWorld(['field a: D']),
      'src/d.js': {
        symbols: 'D#',
        esm: 'D',
        imports: ['X = ./x.js X'],
        members: saysOf('D#', 'own f: X'),
      },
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

  it('a step through a field with two classes, then another step', async () => {
    const world = (e: readonly string[], more: readonly string[] = []): Files => {
      const files = fieldWorld(['field a: D', 'field a: E later']);
      return {
        ...files,
        [A]: { ...files[A], imports: [...USES, 'D = ./d.js D', 'E = ./d.js E'] },
        'src/d.js': {
          symbols: 'D# E#',
          esm: 'D E',
          imports: ['X = ./x.js X', 'Y = ./x.js Y'],
          members: [
            ...saysOf('D#', 'own f: X'),
            ...e.flatMap((text) => saysOf('E#', text)),
            ...more,
          ],
        },
      };
    };
    expect([
      await answer(world(['own f: Y']), A, 'this.a.f.m', through('a', 'f')),
      await answer(world([]), A, 'this.a.f.m', through('a', 'f')),
      await answer(world(['own f: Y'], ['* own a']), A, 'this.a.f.m', through('a', 'f')),
      await answer(world(['own f: Y'], ['*= own f']), A, 'this.a.f.m', through('a', 'f')),
    ]).toEqual([BOTH, REFUSED, REFUSED, REFUSED]);
  });

  it.each(['*', '*='] as const)(
    'a file that writes the name on an object it does not tell (514d), under %s: no answer',
    async (owner) => {
      expect([
        await answer(openWorld('field f: X', owner), A, 'this.f.m', C),
        await answer(openWorld('own f: X', owner), A, 'this.f.m', C),
        await answer(openWorld('field #f: X', owner), A, 'm', {
          receiverType: 'C',
          receiverPath: ['#f'],
          computedReceiver: true,
        }),
      ]).toEqual([REFUSED, REFUSED, X]);
    },
  );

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

  it.each([[[]], [['own g: ?']]])(
    'what a base of a base stores is replaced too, the base writing %j',
    async (b) => {
      const two = fieldWorld(['own f: X first'], b);
      const files: Files = {
        ...two,
        'src/b.js': { ...two['src/b.js'], bases: ['B < G'], imports: ['G = ./g.js G'] },
        'src/g.js': {
          symbols: 'G#',
          esm: 'G',
          imports: ['Y = ./x.js Y'],
          members: saysOf('G#', 'field f: Y'),
        },
      };
      expect(await answer(files, A, 'this.f.m', C)).toBe(X);
    },
  );

  it('a TypeScript class over a JavaScript one: its declared type', async () => {
    const ts: Files = {
      ...fieldWorld([], ['own f: Why']),
      [A]: { imports: ['C = ./c.ts C'] },
      'src/c.ts': {
        symbols: 'C#',
        esm: 'C',
        imports: ['X = ./x.js X', 'B = ./b.js B'],
        members: ['C# field f: X'],
        bases: ['C < B'],
      },
    };
    expect(await answer(ts, A, 'c.f.m', C)).toBe(X);
  });

  it('a JavaScript class over a TypeScript one: the declared type, unless its code writes the field', async () => {
    expect([
      await answer(overTypeScript(), A, 'this.f.m', C),
      await answer(overTypeScript('own f: X first'), A, 'this.f.m', C),
      await answer(overTypeScript('field f: X'), A, 'this.f.m', C),
    ]).toEqual([Y, REFUSED, REFUSED]);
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

/** What a comment calls `imported` of `src/x.js`. */
const inX = (imported: string): string => requiredName({ module: './x.js', imported });
const saying = (...members: string[]): Files => ({
  [A]: { imports: USES },
  'src/x.js': { ...LIB, members: [...(LIB.members ?? []), ...members] },
});

/**
 * Issue 125, as the contract has it: a reader takes the values first, and asks `jsdocReceiver` only where they give no
 * target (`receiver-unknown` or `no-definition`); a type a comment gives a field is that of the nearest class with one.
 */
describe('what a JSDoc comment says the call is on: `jsdocReceiver` (issue 125)', () => {
  const X = 'resolved src/x.js/X#m(). 0.8';
  const Y = 'resolved src/x.js/Y#m(). 0.8';

  it.each<readonly [string, Extra, string]>([
    ['the code tells nothing', { jsdocReceiver: { receiverType: 'X' } }, X],
    ['the code tells a class', { receiverType: 'Y', jsdocReceiver: { receiverType: 'X' } }, Y],
    [
      'the code tells a class with no such method',
      { receiverType: 'Gone', receiverPath: ['f'], jsdocReceiver: { receiverType: 'X' } },
      X,
    ],
    ['the comment names nothing', { jsdocReceiver: { receiverType: 'Gone' } }, REFUSED],
    ['a class a comment imports', { jsdocReceiver: { receiverType: inX('X') } }, X],
    ['a name its file has not', { jsdocReceiver: { receiverType: inX('Gone') } }, REFUSED],
  ])('%s', async (_what, extra, want) => {
    expect(await answer(saying(), A, 't.m', { boundLocally: true, ...extra })).toBe(want);
  });

  it.each<readonly [string, readonly string[], Extra, string]>([
    ['its class', ['X#: said tool: Y'], { receiverType: 'X' }, Y],
    ['the class it extends', ['X#: said tool: Y'], { receiverType: 'Z' }, Y],
    ['the nearest of two', ['X#: said tool: X', 'Z#: said tool: Y'], { receiverType: 'Z' }, Y],
    [
      'a nearer class stores what nobody tells',
      ['X#: said tool: Y', 'Z#= holds tool: ? certain'],
      { receiverType: 'Z' },
      REFUSED,
    ],
    [
      'the code tests it',
      ['X#: said tool: Y'],
      { receiverType: 'X', jsdocReceiver: { narrowed: true } },
      REFUSED,
    ],
    ['no comment', [], { receiverType: 'X' }, REFUSED],
  ])('the type of a field: %s', async (_what, members, extra, want) => {
    const site: Extra = { boundLocally: true, receiverPath: ['tool'], ...extra };
    expect(await answer(saying(...members), A, 't.tool.m', site)).toBe(want);
  });

  it.each<readonly [string, readonly string[], JsdocReceiver, string]>([
    ['a property', ['Box: said tool: Y'], { receiverType: inX('Box'), receiverPath: ['tool'] }, Y],
    [
      'a property of a property',
      [`Box: said in: ${requiredName({ module: '', imported: 'Box/in' })}`, 'Box/in: said tool: Y'],
      { receiverType: inX('Box'), receiverPath: ['in', 'tool'] },
      Y,
    ],
    [
      'another name of an object',
      [`Same: said =: ${requiredName({ module: '', imported: 'Box' })}`, 'Box: said tool: Y'],
      { receiverType: inX('Same'), receiverPath: ['tool'] },
      Y,
    ],
    [
      'two that name each other',
      [
        `One: said =: ${requiredName({ module: '', imported: 'Two' })}`,
        `Two: said =: ${requiredName({ module: '', imported: 'One' })}`,
      ],
      { receiverType: inX('One'), receiverPath: ['tool'] },
      REFUSED,
    ],
    [
      'a property it has not',
      ['Box: said tool: Y'],
      { receiverType: inX('Box'), receiverPath: ['gone'] },
      REFUSED,
    ],
    [
      'a file that is not there',
      ['Box: said tool: Y'],
      {
        receiverType: requiredName({ module: './gone.js', imported: 'Box' }),
        receiverPath: ['tool'],
      },
      REFUSED,
    ],
  ])('a @typedef of another file: %s', async (_what, members, jsdocReceiver, want) => {
    const site: Extra = { boundLocally: true, jsdocReceiver };
    expect(await answer(saying(...members), A, 't.m', site)).toBe(want);
  });
});
