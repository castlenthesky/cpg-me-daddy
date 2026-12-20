// BMO-263 part B (controller decisions 516b to 516d): TsPathResolver on the calls that read a name the
// code of a class's `extends` chain writes on `this`: `this.N()`, a typed receiver and receiverObject.
// Every expected answer is worked out by hand from rules 5a, 5b and 5e of ts-path.ts's class doc,
// C-RESOLVE's LookupTypeMember docs and ECMA-262, over a hand-built DefinitionLookup; none is read from
// running code:
// - 10.1.8.1 (OrdinaryGet): the object's own property is read before any prototype, so a certain write
//   hides every method of the chain, a subclass's override included; before an uncertain one has run
//   the prototype's method is what the call reads, so either may be.
// - 10.2.2: a derived constructor's statements run after its base's, so C's certain write replaces what
//   B's constructor stored (a settled entry); a method of B that writes may run after both.
// - 10.1.9.2: an accessor of the name on the prototype chain takes the write; no own property is made.
// - decision 510: an answer with several functions is ambiguous at 0.5 and lists each one.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  LookupTypeBases,
  LookupTypeMember,
  RefSite,
  Resolution,
} from './contract';
import { TsPathResolver } from './ts-path';

/**
 * One entry under `m`: `[static ]method`, `accessor` or `field`, whose SYMBOL the class gives; or what
 * the code writes, `[static ]= <name>` with `<name>` a SYMBOL of the class's file (`= ?`: a value the
 * source does not tell); `!` after it when one of the writes is certain, `!!` when every one is
 * (certain and settled), `?!!` for an unknown value that is settled.
 */
type Entry = string;
/** `bases` undefined: no `extends`; `?`: an incomplete entry; `Gone`: a name nothing declares. */
interface ClassSpec {
  readonly bases?: string;
  readonly m?: readonly Entry[];
}

const FILE = 'src/a.ts';
const path = wsPath(FILE);
const fqnOf = (name: string): string => `\`${FILE}\`/${name}`;

function memberOf(owner: string, given: Entry): LookupTypeMember {
  const text = given.replace('static ', '');
  const isStatic = given !== text;
  const base = { name: 'm', static: isStatic, filePath: path };
  if (text.startsWith('= ')) {
    const name = text.slice(2).replaceAll('!', '');
    return {
      ...base,
      kind: 'property',
      overwritten: true,
      ...(name === '?' ? {} : { fqn: fqnOf(name) }),
      // C-EXTRACT sets `certain` beside an fqn alone, and `settled` with or without one.
      ...(text.endsWith('!') && name !== '?' ? { certain: true as const } : {}),
      ...(text.endsWith('!!') ? { settled: true as const } : {}),
    };
  }
  if (text === 'field') return { ...base, kind: 'property', fqn: fqnOf(`${owner}#m.`) };
  return { ...base, kind: text === 'method' ? 'method' : 'accessor', fqn: fqnOf(`${owner}#m().`) };
}

interface Options {
  /** SYMBOLs the store does not hold. */
  readonly missing?: readonly string[];
  /** A `.js` file with no import and no export. */
  readonly script?: true;
}

function lookupOf(
  classes: Readonly<Record<string, ClassSpec>>,
  options: Options,
): DefinitionLookup {
  const file = options.script === true ? wsPath('src/a.js') : path;
  const members = new Map<string, readonly LookupTypeMember[]>();
  const bases = new Map<string, readonly LookupTypeBases[]>();
  for (const [name, spec] of Object.entries(classes)) {
    const entries = (spec.m ?? []).map((e) => ({ ...memberOf(name, e), filePath: file }));
    members.set(fqnOf(`${name}#`), entries);
    if (spec.bases === undefined) continue;
    const complete = spec.bases !== '?';
    bases.set(fqnOf(`${name}#`), [
      { filePath: file, bases: complete ? [spec.bases] : [], complete },
    ]);
  }
  const named = (n: string): string[] => (Object.hasOwn(classes, n) ? [fqnOf(`${n}#`)] : []);
  return {
    symbolAt: () => undefined,
    symbolNamed: (_f, n) => named(n)[0],
    hasSymbol: (fqn) => !(options.missing ?? []).map(fqnOf).includes(fqn),
    isIndexed: (f) => f === file,
    importBindings: () => [],
    dunderAll: () => undefined,
    moduleExports: () => ({
      entries: options.script === true ? [] : [{ name: 'C', local: 'C' }],
      complete: true,
    }),
    definerExported: () => true,
    symbolsNamed: (_f, n) => named(n),
    typeMembers: (t, n) => (n === 'm' ? (members.get(t) ?? []) : []),
    declaredReturns: () => [],
    typeBases: (t) => bases.get(t) ?? [],
  };
}

type Extra = Partial<RefSite>;

async function resolve(
  classes: Readonly<Record<string, ClassSpec>>,
  dotted: string,
  extra: Extra,
  options: Options = {},
): Promise<Resolution> {
  const file = options.script === true ? wsPath('src/a.js') : path;
  const r = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await r.open({ rootPath: '/ws', definitions: lookupOf(classes, options) });
  const site: RefSite = {
    id: `file:${file}:CALL:C.a:0#0`,
    nodeId: `file:${file}:CALL:C.a:0`,
    filePath: file,
    kind: 'call',
    scope: `file:${file}:METHOD:C.a`,
    position: { row: 1, column: 4 },
    nameParts: dotted.split('.'),
    ...extra,
  };
  const [x, more] = (await r.resolve(file, [site])).resolutions;
  if (x === undefined || more !== undefined) throw new Error('expected 1 resolution');
  return x;
}

/** An fqn less its file. */
const less = (fqn: string): string => fqn.replace(`\`${FILE}\`/`, '');

/** `<fqn> <confidence>`; `<target> | <the other candidates> <confidence>`; or the reason it refuses. */
const read = ({ status, target, candidates, reason, confidence }: Resolution): string => {
  if (status === 'unresolved') return reason ?? 'no reason';
  if (target === undefined) throw new Error('an answer with no target');
  const all = (candidates ?? []).map((c) => less(c.fqn));
  if (status === 'ambiguous' && !all.includes(less(target.fqn))) throw new Error('target left out');
  const others = all.filter((fqn) => fqn !== less(target.fqn)).toSorted();
  return `${[less(target.fqn), ...others].join(' | ')} ${String(confidence)}`;
};

const REFUSED = 'receiver-unknown';
/** C extends B, which extends R, all of one file; `m` as each row gives it. */
const chain = (
  c: readonly Entry[],
  b: readonly Entry[] = [],
  r: readonly Entry[] = [],
): Readonly<Record<string, ClassSpec>> => ({
  C: { bases: 'B', m: c },
  B: { bases: 'R', m: b },
  R: { m: r },
});

describe('a written name of the chain answers with the functions its writes store (516b, 516c)', () => {
  it.each([
    ['one function, nothing else', ['= f().'], [], [], 'f(). 0.8'],
    ['one function, certain', ['= f().!'], [], [], 'f(). 0.8'],
    ['two functions', ['= f().', '= g().'], [], [], 'f(). | g(). 0.5'],
    ['two functions, certain', ['= f().!', '= g().!'], ['method'], [], 'f(). | g(). 0.5'],
    ['an unknown value', ['= ?'], [], [], REFUSED],
    ['an unknown value over a method', ['method', '= ?'], ['method'], [], REFUSED],
    ["over the class's own method", ['method', '= f().'], [], [], 'f(). | C#m(). 0.5'],
    ["over the class's own method, certain", ['method', '= f().!'], [], [], 'f(). 0.8'],
    ["over a base's method", ['= f().'], ['method'], ['method'], 'f(). | B#m(). 0.5'],
    ["over a base's method, certain", ['= f().!'], ['method'], [], 'f(). 0.8'],
    ['a base writes it', [], ['= f().'], [], 'f(). 0.8'],
    ["a base writes it, over the class's method", ['method'], ['= f().'], [], 'f(). | C#m(). 0.5'],
    ["a base's certain write hides the class's override", ['method'], ['= f().!'], [], 'f(). 0.8'],
    ["a base's base writes it", ['method'], ['method'], ['= f().!'], 'f(). 0.8'],
    ['two classes write it', ['= f().'], ['= g().'], ['method'], 'f(). | R#m(). | g(). 0.5'],
    ['the base is certain: no prototype', ['= f().'], ['= g().!'], ['method'], 'f(). | g(). 0.5'],
    [
      "the class's is certain: the base's settled one is replaced",
      ['= f().!'],
      ['= g().!!'],
      [],
      'f(). 0.8',
    ],
    ["both classes' are settled", ['= f().!!'], ['= g().!!'], ['method'], 'f(). 0.8'],
    [
      "a method of the base may write after the class's certain one",
      ['= f().!'],
      ['= g().'],
      [],
      'f(). | g(). 0.5',
    ],
    [
      "only the method's, not the settled one",
      ['= f().!'],
      ['= g().!!', '= h().!'],
      [],
      'f(). | h(). 0.5',
    ],
    [
      'the same beside a certain one',
      ['= f().!'],
      ['= g().!', '= h().!'],
      ['method'],
      'f(). | g(). | h(). 0.5',
    ],
    ['a settled write two classes up', ['= f().!'], [], ['= g().!!'], 'f(). 0.8'],
    [
      'only the settled entries are replaced',
      ['= f().!'],
      ['= g().'],
      ['= h().!!'],
      'f(). | g(). 0.5',
    ],
    [
      'a settled one under a write that is not certain stays',
      ['= f().'],
      ['= g().!!'],
      ['method'],
      'f(). | g(). 0.5',
    ],
    [
      "the class's is certain, the base's unknown and settled",
      ['= f().!'],
      ['= ?!!'],
      [],
      'f(). 0.8',
    ],
    ["the class's is certain, the base's unknown at any time", ['= f().!'], ['= ?'], [], REFUSED],
    ["the class's is not, the base's unknown", ['= f().'], ['= ?'], [], REFUSED],
    ['past a certain one, unknown', ['= f().'], ['= g().!'], ['= ?'], REFUSED],
    [
      'past a certain one, unknown and settled',
      ['= f().'],
      ['= g().!'],
      ['= ?!!'],
      'f(). | g(). 0.5',
    ],
    ['two classes store one function', ['= f().'], ['= f().'], [], 'f(). 0.8'],
    ['a field the base declares', ['= f().!'], ['field'], [], 'B#m. 0.8'],
    ['a field beyond a certain write', [], ['= f().!'], ['field'], 'R#m. 0.8'],
    ['an accessor of the class', ['accessor', '= f().!'], [], [], REFUSED],
    ['an accessor of a base', ['= f().!'], ['accessor'], [], REFUSED],
    ['an accessor between the writer and the object', [], ['accessor'], ['= f().!'], REFUSED],
    ['an accessor behind a nearer method', ['= f().!'], ['method'], ['accessor'], 'f(). 0.8'],
    ['an accessor of a base, not certain', ['= f().'], [], ['accessor'], REFUSED],
    ['a static method is no instance name', ['static method', '= f().'], [], [], 'f(). 0.8'],
    ['a static write of the same function', ['= f().', 'static = f().'], [], [], 'f(). 0.8'],
    ['a static write of another', ['method', 'static = f().'], [], [], 'C#m(). 0.8'],
    [
      'a method that shares its SYMBOL with a static one',
      ['method', 'static method', '= f().'],
      [],
      [],
      REFUSED,
    ],
  ] as const)('%s', async (_label, c, b, r, want) => {
    const classes = chain(c, b, r);
    const asked = [
      await resolve(classes, 'this.m', { receiverType: 'C' }),
      await resolve(classes, 'this.m', { receiverObject: fqnOf('C#') }),
      await resolve(classes, 'm', { receiverObject: fqnOf('C#'), computedReceiver: true }),
    ];
    expect(asked.map(read)).toEqual([want, want, want]);
  });

  // The nearest declaration is what a typed receiver reads (decision 419), a write aside (498, 516).
  it.each([
    ['one function, no method', ['= f().'], [], 'f(). 0.8'],
    ['over a method', ['method', '= f().'], [], 'f(). | C#m(). 0.5'],
    ['certain, over a method', ['method', '= f().!'], [], 'f(). 0.8'],
    ["a base's certain write over the class's method", ['method'], ['= f().!'], 'f(). 0.8'],
    ['an unknown value', ['method', '= ?'], [], REFUSED],
    ['a field the class declares', ['field'], ['= f().!'], 'C#m. 0.8'],
    ['a static write', ['method', 'static = f().'], [], 'C#m(). 0.8'],
  ] as const)('a typed receiver x.m(): %s', async (_label, c, b, want) => {
    expect(read(await resolve(chain(c, b), 'x.m', { receiverType: 'C' }))).toBe(want);
    expect(read(await resolve(chain(c, b), 'this.p.m', { receiverType: 'C' }))).toBe(want);
  });

  it("the class's own open method, which the extractor named, under a base's write", async () => {
    const own = { thisMethod: fqnOf('C#m().'), thisMethodOpen: true, receiverType: 'C' } as const;
    expect([
      read(await resolve(chain(['method'], ['= f().']), 'this.m', own)),
      read(await resolve(chain(['method'], ['= f().!']), 'this.m', own)),
      read(await resolve(chain(['method'], ['= ?']), 'this.m', own)),
      // Its own writes the extractor judged: the call runs before every one.
      read(await resolve(chain(['method', '= f().!'], ['method']), 'this.m', own)),
      // The base's constructor has run by then; what C stores has not.
      read(await resolve(chain(['method', '= f().!'], ['= g().!']), 'this.m', own)),
      read(await resolve(chain(['method', '= f().!'], ['= g().!!']), 'this.m', own)),
      read(await resolve(chain(['method', '= f().!'], ['= g().']), 'this.m', own)),
    ]).toEqual([
      'f(). | C#m(). 0.5',
      'f(). 0.8',
      REFUSED,
      'C#m(). 0.8',
      'g(). 0.8',
      'g(). 0.8',
      'g(). | C#m(). 0.5',
    ]);
  });

  it('super.m() passes every write', async () => {
    expect([
      read(
        await resolve(chain(['= f().!'], ['method', '= g().!']), 'super.m', { receiverType: 'C' }),
      ),
      read(await resolve(chain([], ['= g().!']), 'super.m', { receiverType: 'C' })),
    ]).toEqual(['B#m(). 0.8', REFUSED]);
  });

  it.each(['Gone', '?'])(
    'a base that is not known (%s) may hold an m, unless a write is certain',
    async (bases) => {
      const of = (...m: readonly Entry[]): Readonly<Record<string, ClassSpec>> => ({
        C: { bases, m },
      });
      const site = { receiverType: 'C' } as const;
      expect([
        read(await resolve(of('= f().'), 'this.m', site)),
        read(await resolve(of('= f().!'), 'this.m', site)),
        // The nearest method is what the prototype chain finds first, whatever the base holds.
        read(await resolve(of('method', '= f().'), 'this.m', site)),
        read(await resolve(of('= f().'), 'x.m', site)),
        read(await resolve(of('= f().!'), 'x.m', site)),
        read(await resolve(of('method', '= f().!'), 'x.m', site)),
      ]).toEqual([REFUSED, 'f(). 0.8', 'f(). | C#m(). 0.5', REFUSED, 'f(). 0.8', 'f(). 0.8']);
    },
  );

  it('a function with no SYMBOL in the store refuses; a file with no import or export answers (520c)', async () => {
    const site = { receiverType: 'C' } as const;
    const one = chain(['= f().']);
    const two = chain(['= f().', '= g().']);
    expect([
      read(await resolve(one, 'this.m', site, { missing: ['f().'] })),
      read(await resolve(two, 'this.m', site, { missing: ['g().'] })),
      read(await resolve(one, 'this.m', { receiverObject: fqnOf('C#') }, { script: true })),
      read(await resolve(two, 'this.m', { receiverObject: fqnOf('C#') }, { script: true })),
    ]).toEqual([REFUSED, REFUSED, 'f(). 0.8', 'f(). | g(). 0.5']);
  });
});

describe('a static name the class writes (516c)', () => {
  it.each([
    ['one function', ['static = f().'], [], 'f(). 0.8'],
    ['over its static method', ['static method', 'static = f().'], [], 'C#m(). | f(). 0.5'],
    ["over a base's static method", ['static = f().'], ['static method'], 'f(). | B#m(). 0.5'],
    [
      'two classes',
      ['static = f().'],
      ['static method', 'static = g().'],
      'f(). | B#m(). | g(). 0.5',
    ],
    ['an unknown value', ['static method', 'static = ?'], [], REFUSED],
    ['an unknown value of the base', ['static = f().'], ['static = ?'], REFUSED],
    ['a static field', ['static field', 'static = f().'], [], 'C#m. 0.8'],
    ["the class's own method ends the walk", ['static method'], ['static = f().'], 'C#m(). 0.8'],
    ['a static accessor', ['static accessor', 'static = f().'], [], REFUSED],
    ['an instance write is not one', ['static method', '= f().'], [], 'C#m(). 0.8'],
    ['an instance write of the same function', ['static = f().', '= f().'], [], 'f(). 0.8'],
  ] as const)('%s', async (_label, c, b, want) => {
    const st = { receiverStatic: true } as const;
    expect([
      read(await resolve(chain(c, b), 'this.m', { ...st, receiverType: 'C' })),
      read(await resolve(chain(c, b), 'this.m', { ...st, receiverObject: fqnOf('C#') })),
    ]).toEqual([want, want]);
  });

  it('a base that is not known may hold one', async () => {
    const st = { receiverStatic: true, receiverType: 'C' } as const;
    expect([
      read(await resolve({ C: { bases: 'Gone', m: ['static = f().'] } }, 'this.m', st)),
      read(await resolve({ C: { bases: '?', m: ['static = f().'] } }, 'this.m', st)),
      read(await resolve({ C: { bases: 'Gone', m: ['static method'] } }, 'this.m', st)),
    ]).toEqual([REFUSED, REFUSED, 'C#m(). 0.8']);
  });
});
