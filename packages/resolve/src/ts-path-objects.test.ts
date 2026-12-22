// BMO-272 (controller decision 528): what ts-path answers for a call through an OBJECT, the variable an object
// literal makes. Every expected answer is worked out by hand from decision 528, C-EXTRACT's TypeMember
// (`type`, `path`, `named`, `by`, the name `=`), C-RESOLVE's rules 5b, 5e and 7, and ECMA-262, over a
// hand-built DefinitionLookup, never from running the resolver:
// - 13.3.2.1: `o.p.m` reads p from o, then m from what that gives;
// - 16.2.1.6: an import binds what the module exports under the name, through every re-export;
// - a name an entry spells is read in the entry's own file, never in the caller's (decision 394);
// - two functions a name may hold are both candidates; one value the file does not tell refuses (502).
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeMember,
  ModuleExport,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

/** A value: the SYMBOL of a function, or what TypeMember says of another value; `{}` is an unknown one. */
type Value =
  | string
  | Pick<
      Partial<LookupTypeMember>,
      'type' | 'path' | 'named' | 'by' | 'module' | 'settled' | 'certain'
    >
  | { by: string; fqn: string };
interface FileSpec {
  /** The module-level SYMBOLs less the file: `f().`, `C#`, `o.`. */
  readonly symbols?: string;
  readonly exports?: readonly ModuleExport[];
  /** A CommonJS file: `closed` when its exports hold no function under a name `exports` lacks. */
  readonly commonJs?: 'open' | 'closed';
  /** An ES module with a statement that may export a name `exports` lacks. */
  readonly isIncomplete?: true;
  /** `<local> = <module>[ <imported>[ re-exported]]`. */
  readonly imports?: readonly string[];
  /** Per owner and name, `o. m`: the values the name may hold on the object itself. */
  readonly holds?: Readonly<Record<string, readonly Value[]>>;
}
type Files = Readonly<Record<string, FileSpec>>;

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
  if ('fqn' in held) return { ...base, kind: 'method', fqn: fqn(file, held.fqn), by: held.by };
  const type = held.type?.endsWith('.') === true ? fqn(file, held.type) : held.type;
  return {
    ...base,
    kind: 'property',
    overwritten: true,
    ...held,
    ...(type === undefined ? {} : { type }),
  };
}

function lookup(files: Files): DefinitionLookup {
  const named = (file: string, name: string): string[] =>
    words(files[file]?.symbols)
      .filter((symbol) => symbol.replace(/(?:\(\))?[.#]$/, '') === name)
      .map((symbol) => fqn(file, symbol));
  const entries = Object.entries(files).flatMap(([file, { holds = {}, commonJs }]) =>
    Object.entries(holds)
      .flatMap(([key, values]) => {
        const [owner = '', name = ''] = words(key);
        // `-` is the module itself.
        const typeFqn = owner.startsWith('*') ? owner : fqn(file, owner === '-' ? '' : owner);
        return values.map((held) => ({ typeFqn, entry: entryOf(file, name, held) }));
      })
      .concat(
        commonJs === 'closed'
          ? [{ typeFqn: fqn(file, ''), entry: entryOf(file, '*', { settled: true }) }]
          : [],
      ),
  );
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => named(file, name)[0],
    symbolsNamed: named,
    hasSymbol: () => true,
    isIndexed: (file) => Object.hasOwn(files, file),
    importBindings: (file) => (files[file]?.imports ?? []).map(bindingOf),
    dunderAll: () => undefined,
    moduleExports: (file) =>
      files[file] === undefined
        ? undefined
        : {
            entries: files[file]?.exports ?? [],
            complete: files[file]?.commonJs === undefined && files[file]?.isIncomplete !== true,
            ...(files[file]?.commonJs === undefined ? {} : { commonJs: true as const }),
          },
    definerExported: (file, name) =>
      (files[file]?.exports ?? []).some((entry) => entry.local === name),
    typeMembers: (owner, name) =>
      entries.filter((e) => e.typeFqn === owner && e.entry.name === name).map((e) => e.entry),
    typeBases: () => [],
    declaredReturns: () => [],
  };
}

/** The answer for one call site of a.ts: `<target>[ | <candidate>..] <confidence>`, else its reason. */
async function answer(files: Files, dotted: string, extra: Partial<RefSite> = {}): Promise<string> {
  const resolver = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await resolver.open({ rootPath: '/ws', definitions: lookup(files) });
  const nodeId = `file:${A}:CALL:$root:0`;
  const site: RefSite = {
    id: `${nodeId}#0`,
    nodeId,
    filePath: wsPath(A),
    kind: 'call',
    scope: `file:${A}:MODULE`,
    position: { row: 1, column: 4 },
    nameParts: dotted.split('.'),
    ...extra,
  };
  const [got, more] = (await resolver.resolve(wsPath(A), [site])).resolutions;
  if (got === undefined || more !== undefined) throw new Error('expected 1 resolution');
  const { status, target, candidates, reason, confidence } = got;
  if (target === undefined) return `${status} ${reason ?? 'no reason'}`;
  const all = new Set([target, ...(candidates ?? [])].map((c) => c.fqn.replaceAll('`', '')));
  return `${status} ${[...all].join(' | ')} ${String(confidence)}`;
}

const A = 'src/a.ts';
const REFUSED = 'unresolved receiver-unknown';
const runs = (target: string): string => `resolved src/${target} 0.8`;
/** `o.m()` in a.ts, o an OBJECT of a.ts. */
const ON_O: Partial<RefSite> = { receiverObject: fqn(A, 'o.'), receiverStatic: true };
/** `o.<names>.m()`. */
const under = (...receiverPath: string[]): Partial<RefSite> => ({
  receiverType: fqn(A, 'o.'),
  receiverPath,
});
/** a.ts with the object o, beside what the other files hold. */
const withO = (holds: FileSpec['holds'], spec: FileSpec = {}, others: Files = {}): Files => ({
  [A]: { symbols: 'o. p. f(). g(). C#', holds: holds ?? {}, ...spec },
  ...others,
});

describe('`o.m()` runs what o holds under m (528b, rule 5e)', () => {
  it.each<readonly [string, readonly Value[], string]>([
    ['one function', ['o.m().'], runs('a.ts/o.m().')],
    ['either of two', ['o.m().', 'f().'], 'ambiguous src/a.ts/o.m(). | src/a.ts/f(). 0.5'],
    ['the same one twice', ['f().', 'f().'], runs('a.ts/f().')],
    ['nothing the file writes', [], REFUSED],
    ['a value it does not tell', [{}], REFUSED],
    ['a function, or a value it does not tell', ['f().', {}], REFUSED],
    ['an object of a class, which no call can run', [{ type: 'C' }], REFUSED],
    [
      'a function, or an object, which no call can run',
      ['f().', { type: 'p.' }],
      runs('a.ts/f().'),
    ],
    ['a function a name of the file names', [{ type: 'f', named: true }], runs('a.ts/f().')],
    ['what another object holds', [{ type: 'p.', path: ['q'] }], runs('a.ts/g().')],
    ['what another object does not hold', [{ type: 'p.', path: ['none'] }], REFUSED],
    // One value with no answer refuses, whatever the others are (F10).
    ['a function, or what no object holds', ['f().', { type: 'p.', path: ['none'] }], REFUSED],
    ['a function, or an object of a class', ['f().', { type: 'C' }], REFUSED],
    ['a function, or a name nothing declares', ['f().', { type: 'z', named: true }], REFUSED],
    // An entry whose `by` is no COPY HELPER is a write the source does not tell, not one that is not there.
    [
      'a function, or one a call that is no copy wrote (F1)',
      ['o.m().', { fqn: 'f().', by: 'g' }],
      REFUSED,
    ],
    ['a name such a call wrote (F11)', [{ type: 'f', named: true, by: 'g' }], REFUSED],
  ])('%s', async (_what, values, want) => {
    expect(await answer(withO({ 'o. m': values, 'p. q': ['g().'] }), 'o.m', ON_O)).toBe(want);
  });

  it('a name whose own function has the same name on the prototype is not it', async () => {
    const files = withO({ 'o. m': ['o.m().'] });
    expect(await answer(files, 'o.m', { receiverObject: fqn(A, 'o.') })).toBe(REFUSED);
  });

  it('a value that leads back to itself ends with no answer', async () => {
    const files = withO({
      'o. m': [{ type: 'p.', path: ['m'] }],
      'p. m': [{ type: 'o.', path: ['m'] }],
    });
    expect(await answer(files, 'o.m', ON_O)).toBe(REFUSED);
  });
});

/** An entry under `*` that is from the object `type`, or from no one object. */
const listed = (type?: string): Value => ({
  certain: true,
  ...(type === undefined ? {} : { type }),
});

// Loop 13, sprint 13P. A function of o runs with another `this` when another object holds it too, and `*` lists
// the names such an object may hold. An entry that names one object, by its `type`, is that object's
// own name: on o itself, `this.m()` is still o.m() (ECMA-262 13.3.6.2).
describe('`this.m()` in a function of o, and the names under `*`', () => {
  it.each<readonly [string, readonly Value[], string]>([
    ['none', [], runs('a.ts/o.m().')],
    ["o's own", [listed('o.')], runs('a.ts/o.m().')],
    ["another object's", [listed('p.')], REFUSED],
    ["o's own, and another's", [listed('o.'), listed('p.')], REFUSED],
    ['of no one object', [listed()], REFUSED],
    ["o's own, and of no one object", [listed('o.'), listed()], REFUSED],
  ])('%s', async (_what, values, want) => {
    const files = withO({ 'o. m': ['o.m().'], '* m': values });
    expect(await answer(files, 'this.m', ON_O)).toBe(want);
  });

  it("the file's module under `*` stands for every name", async () => {
    const files = withO({ 'o. m': ['o.m().'], '* m': [listed('o.')], '* ./src/a': [listed()] });
    expect(await answer(files, 'this.m', ON_O)).toBe(REFUSED);
  });
});

/** `o.m` is `o1.m`, that is `o2.m`, .. and the last of `count` names holds f. */
const chain = (count: number): Record<string, readonly Value[]> =>
  Object.fromEntries(
    Array.from({ length: count + 1 }, (_, i) => [
      i === 0 ? 'o. m' : `o${String(i)}. m`,
      i === count ? ['f().'] : [{ type: `o${String(i + 1)}.`, path: ['m'] }],
    ]),
  );

describe('a value read from value to value (528b, rule 5e)', () => {
  it.each([
    [1, runs('a.ts/f().')],
    [5, runs('a.ts/f().')],
    [6, REFUSED],
  ])('%i in turn (F21)', async (count, want) => {
    expect(await answer(withO(chain(count)), 'o.m', ON_O)).toBe(want);
  });
});

describe('`o.p.m()` reads p first (528b, rule 5b)', () => {
  it.each<readonly [string, Record<string, readonly Value[]>, string[], string]>([
    [
      'an object in it',
      { 'o. in': [{ type: 'o.in.' }], 'o.in. m': ['o.in.m().'] },
      ['in'],
      runs('a.ts/o.in.m().'),
    ],
    [
      'two objects in turn',
      { 'o. in': [{ type: 'p.' }], 'p. er': [{ type: 'p.er.' }], 'p.er. m': ['f().'] },
      ['in', 'er'],
      runs('a.ts/f().'),
    ],
    [
      'either of two objects',
      { 'o. in': [{ type: 'p.' }, { type: 'q.' }], 'p. m': ['f().'], 'q. m': ['g().'] },
      ['in'],
      'ambiguous src/a.ts/f(). | src/a.ts/g(). 0.5',
    ],
    [
      'one of two has no such name',
      { 'o. in': [{ type: 'p.' }, { type: 'q.' }], 'p. m': ['f().'] },
      ['in'],
      REFUSED,
    ],
    [
      'a function on the way, beside an object (F10)',
      { 'o. in': ['f().', { type: 'p.' }], 'p. m': ['g().'] },
      ['in'],
      REFUSED,
    ],
    [
      'an object a call that is no copy wrote (F11)',
      { 'o. in': [{ type: 'p.', by: 'g' }], 'p. m': ['f().'] },
      ['in'],
      REFUSED,
    ],
    ['an object of a class', { 'o. in': [{ type: 'C' }], 'C# m': [] }, ['in'], REFUSED],
    ['a function', { 'o. in': ['f().'] }, ['in'], REFUSED],
    ['a value the file does not tell', { 'o. in': [{}] }, ['in'], REFUSED],
  ])('%s', async (_what, holds, path, want) => {
    expect(await answer(withO(holds), 'm', under(...path))).toBe(want);
  });
});

describe('a name an entry spells is read in its own file (394, 528b)', () => {
  const lib: FileSpec = {
    symbols: 'o. f(). C#',
    exports: own('o', 'f', 'C'),
    holds: {
      'o. m': [{ type: 'f', named: true }],
      'o. in': [{ type: 'o.in.' }],
      'o.in. k': ['f().'],
    },
  };
  const F = runs('lib.ts/f().');
  it.each<readonly [string, Files, string, string]>([
    ['a named import', { [A]: { symbols: 'f().', imports: ['o = ./lib o'] } }, 'o.m', F],
    ['a renamed one', { [A]: { imports: ['x = ./lib o'] } }, 'x.m', F],
    ['a namespace', { [A]: { imports: ['NS = ./lib'] } }, 'NS.o.m', F],
    ['an object in it', { [A]: { imports: ['o = ./lib o'] } }, 'o.in.k', F],
    ['an object in one of a namespace', { [A]: { imports: ['NS = ./lib'] } }, 'NS.o.in.k', F],
    ['a name it does not hold', { [A]: { imports: ['o = ./lib o'] } }, 'o.none', REFUSED],
    [
      'through a re-export',
      {
        [A]: { imports: ['o = ./index o'] },
        'src/index.ts': { imports: ['o = ./lib o re-exported'] },
      },
      'o.m',
      F,
    ],
  ])('%s', async (_what, files, dotted, want) => {
    expect(await answer({ ...files, 'src/lib.ts': lib }, dotted)).toBe(want);
  });

  // The answer is the one a call of that name, written in that file, gets.
  it.each<readonly [string, Value, string]>([
    ['a function it imports', { type: 'f', named: true }, F],
    ['one read from an object it imports', { type: 'x', path: ['m'], named: true }, F],
    ['a name of a package', { type: 'z', path: ['string'], named: true }, 'external external-root'],
    ['one the module does not export', { type: 'gone', named: true }, 'unresolved no-definition'],
  ])('%s', async (_what, held, want) => {
    const imports = ['f = ./lib f', 'x = ./lib o', 'z = zod z', 'gone = ./lib gone'];
    const files = withO({ 'o. m': [held] }, { symbols: 'o.', imports }, { 'src/lib.ts': lib });
    expect(await answer(files, 'o.m', ON_O)).toBe(want);
  });

  it('one read from an object it imports, beside a function of that name here (F25)', async () => {
    const holds = { 'o. m': [{ type: 'x', path: ['m'], named: true as const }] };
    const spec = { symbols: 'o. f().', imports: ['x = ./lib o'] };
    expect(await answer(withO(holds, spec, { 'src/lib.ts': lib }), 'o.m', ON_O)).toBe(F);
  });

  it('an import that an object holds, read on the way (F20)', async () => {
    const holds = {
      'o. in': [{ type: 'x', named: true as const }],
      'o. all': [{ type: 'NS', named: true as const }],
    };
    const imports = ['x = ./lib o', 'NS = ./lib'];
    const files = withO(holds, { symbols: 'o.', imports }, { 'src/lib.ts': lib });
    expect(await answer(files, 'm', under('in'))).toBe(F);
    expect(await answer(files, 'k', under('in', 'in'))).toBe(F);
    expect(await answer(files, 'f', under('all'))).toBe(F);
    expect(await answer(files, 'm', under('all', 'o'))).toBe(F);
  });
});

describe('a property a call may have copied (528c)', () => {
  const BY = { fqn: 'f().', by: 'copy' };
  it.each<readonly [string, FileSpec, Files, string]>([
    ['by a COPY HELPER of the file', { symbols: 'o. copy().' }, {}, runs('a.ts/f().')],
    [
      'by one it imports',
      { symbols: 'o.', imports: ['copy = ./util copy'] },
      { 'src/util.ts': { symbols: 'copy().', exports: own('copy'), holds: { 'copy(). =': [{}] } } },
      runs('a.ts/f().'),
    ],
    ['by a function that is none', { symbols: 'o. copy().', holds: { 'o. m': [BY] } }, {}, REFUSED],
    ['by one of a package', { symbols: 'o.', imports: ['copy = lodash extend'] }, {}, REFUSED],
    ['by a name nothing declares', { symbols: 'o.' }, {}, REFUSED],
  ])('%s', async (_what, spec, others, want) => {
    const holds = { 'o. m': [BY], ...(spec.symbols === 'o. copy().' ? { 'copy(). =': [{}] } : {}) };
    expect(await answer(withO(holds, spec, others), 'o.m', ON_O)).toBe(want);
  });

  it('one of two functions, of which one is a COPY HELPER, refuses', async () => {
    const holds = {
      'o. m': [{ fqn: 'f().', by: 'p.copy' }],
      'p. copy': ['f().', 'g().'],
      'f(). =': [{}],
    };
    expect(await answer(withO(holds), 'o.m', ON_O)).toBe(REFUSED);
  });

  it('the function it held before stays a candidate beside the copied one', async () => {
    const holds = { 'o. m': ['o.m().', { fqn: 'f().', by: 'copy' }], 'copy(). =': [{}] };
    const files = withO(holds, { symbols: 'o. copy().' });
    expect(await answer(files, 'o.m', ON_O)).toBe('ambiguous src/a.ts/o.m(). | src/a.ts/f(). 0.5');
  });
});

describe('a call that may have copied an object no file tells onto o (528c)', () => {
  it.each<readonly [string, Record<string, readonly Value[]>, string]>([
    ['a COPY HELPER: any name may be another', { 'copy(). =': [{}] }, REFUSED],
    ['a function that is none', {}, runs('a.ts/o.m().')],
  ])('%s', async (_what, more, want) => {
    const holds = { 'o. m': ['o.m().'], 'o. *': [{ by: 'copy' }], ...more };
    expect(await answer(withO(holds, { symbols: 'o. copy().' }), 'o.m', ON_O)).toBe(want);
  });

  const COPIED = { 'copy(). =': [{}] };
  it('the name of the function is read in the file that lists the entry (F14)', async () => {
    const lib: FileSpec = {
      symbols: 'o. copy().',
      exports: own('o'),
      holds: { 'o. m': ['o.m().'], 'o. *': [{ by: 'copy' }], ...COPIED },
    };
    const files = { [A]: { symbols: 'copy().', imports: ['o = ./lib o'] }, 'src/lib.ts': lib };
    expect(await answer(files, 'o.m')).toBe(REFUSED);
  });

  it.each<readonly [string, Record<string, readonly Value[]>, Partial<RefSite>]>([
    [
      'an object on the way',
      { 'o. in': [{ type: 'o.in.' }], 'o.in. *': [{ by: 'copy' }], 'o.in. m': ['f().'] },
      under('in'),
    ],
    [
      'an object a value is read from',
      { 'o. m': [{ type: 'p.', path: ['q'] }], 'p. q': ['g().'], 'p. *': [{ by: 'copy' }] },
      ON_O,
    ],
  ])('onto %s (F14)', async (_what, holds, site) => {
    const files = withO({ ...holds, ...COPIED }, { symbols: 'o. p. copy(). f(). g().' });
    expect(await answer(files, 'o.m', site)).toBe(REFUSED);
  });

  it('says nothing of an object in o', async () => {
    const holds = {
      'o. *': [{ by: 'copy' }],
      'copy(). =': [{}],
      'o. in': [{ type: 'o.in.' }],
      'o.in. m': ['f().'],
    };
    const files = withO(holds, { symbols: 'o. copy().' });
    // `o.in` itself may be another now, while a call on the object that literal made is not.
    expect(await answer(files, 'm', under('in'))).toBe(REFUSED);
    const onIn = { receiverObject: fqn(A, 'o.in.'), receiverStatic: true as const };
    expect(await answer(files, 'm', onIn)).toBe(runs('a.ts/f().'));
  });
});

describe('an object read from a field of a JavaScript class (520b, 528b)', () => {
  const JS = 'src/k.js';
  const files = (holds: Record<string, readonly Value[]>): Files => ({
    [A]: { imports: ['K = ./k.js K'] },
    [JS]: {
      symbols: 'K# o.',
      exports: own('K'),
      holds: { 'K#= f': [{ type: 'o.' }], 'o. m': ['o.m().'], ...holds },
    },
  });
  const THIS_F: Partial<RefSite> = { receiverType: 'K', receiverPath: ['f'] };
  it.each<readonly [string, Record<string, readonly Value[]>, string]>([
    ['runs what the object holds', {}, runs('k.js/o.m().')],
    ['some file writes m on an object it does not tell', { '* m': [{}] }, REFUSED],
    ['some file gives the field of an object it does not tell a value', { '*= f': [{}] }, REFUSED],
    [
      'some file gives a FIELD m of one a value: a field is no call',
      { '*= m': [{}] },
      runs('k.js/o.m().'),
    ],
  ])('%s', async (_what, holds, want) => {
    expect(await answer(files(holds), 'm', THIS_F)).toBe(want);
  });

  it.each<readonly [string, Record<string, readonly Value[]>, string]>([
    ['a name on the way is read as a field is', {}, runs('k.js/o.in.k().')],
    ['so a write of it elsewhere refuses', { '*= in': [{}] }, REFUSED],
    ['and one of either kind does', { '* in': [{}] }, REFUSED],
  ])('%s', async (_what, more, want) => {
    const holds = { 'o. in': [{ type: 'o.in.' }], 'o.in. k': ['o.in.k().'], ...more };
    const site = { receiverType: 'K', receiverPath: ['f', 'in'] };
    expect(await answer(files(holds), 'k', site)).toBe(want);
  });
});

// ── loop 13, decision 560: an object that calls copy onto, by a function of its own ──

/** `const o = { copy(a, b) {..}, m() {} }`, a COPY HELPER and a function, with `o.copy(o, <source>)`. */
const selfCopy = (
  source: Pick<LookupTypeMember, 'type' | 'module'>,
  more: Record<string, readonly Value[]> = {},
): Record<string, readonly Value[]> => ({
  'o. copy': ['o.copy().'],
  'o. m': ['o.m().'],
  'o. *': [{ by: 'o.copy', ...source }, { settled: true }],
  'o.copy(). =': [{}],
  ...more,
});

const copiedModule = (specifier: string, name: string): FileSpec => ({
  symbols: 'o. copy().',
  exports: [{ name: 'export=', local: 'o' }],
  commonJs: 'closed',
  holds: {
    [`o. ${name}`]: [`o.${name}().`],
    'o. *': [{ by: 'copy', module: specifier }, { settled: true }],
    'copy(). =': [{}],
  },
});

/** Every name of an object that holds none but those listed. */
const ONLY = { settled: true } as const;

/** The same with these entries `*`. */
const self = (...sources: readonly Value[]): Record<string, readonly Value[]> =>
  selfCopy({}, { 'o. *': [...sources, ONLY] });

/** o copies from p, and p from what `more` says. */
const viaP = (more: Value): Record<string, readonly Value[]> => ({
  'o. m': ['o.m().'],
  'o. *': [{ by: 'copy', type: 'p.' }, ONLY],
  'p. *': [more, ONLY],
  'q. m': ['q.m().'],
  'q. *': [ONLY],
  'copy(). =': [{}],
});

/** o copies from w.ts, an ES module with its own `bar` and the import `imports`; v.ts exports `m`. */
const reexporting = (imports: string): Files =>
  withO(
    selfCopy({ module: './w' }),
    { symbols: 'o.' },
    {
      'src/w.ts': { symbols: 'bar().', exports: own('bar'), imports: [imports] },
      'src/v.ts': { symbols: 'm().', exports: own('m') },
    },
  );

describe('a call that copies onto the object whose function it runs (loop 13, decision 560)', () => {
  const W = 'src/w.ts';
  const barOf = (commonJs: 'open' | 'closed'): Files => ({
    [W]: { exports: [{ name: 'bar', fqn: fqn(W, 'exports.bar().') }], commonJs },
  });
  /** What `o.copy()`, `o.m()` and `o.bar()` run after the call. */
  const after = async (files: Files): Promise<string[]> => [
    await answer(files, 'o.copy', ON_O),
    await answer(files, 'o.m', ON_O),
    await answer(files, 'o.bar', ON_O),
  ];
  const OWN = [runs('a.ts/o.copy().'), runs('a.ts/o.m().')];

  it('a module that names all it exports: its names, and the object’s own that it lacks', async () => {
    const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, barOf('closed'));
    expect(await after(files)).toEqual([...OWN, runs('w.ts/exports.bar().')]);
  });

  it('a module that may export other names: only a name it lists is told', async () => {
    const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, barOf('open'));
    expect(await after(files)).toEqual([REFUSED, REFUSED, runs('w.ts/exports.bar().')]);
  });

  it('a name both have: either function', async () => {
    const exports = ['copy', 'bar'].map((name) => ({ name, fqn: fqn(W, `exports.${name}().`) }));
    const files = withO(
      selfCopy({ module: './w' }),
      { symbols: 'o.' },
      { [W]: { exports, commonJs: 'closed' } },
    );
    const either = 'ambiguous src/a.ts/o.copy(). | src/w.ts/exports.copy(). 0.5';
    // `exports.copy` is no COPY HELPER, so a second `o.copy(o, ..)` may have copied nothing; the first did.
    expect(await after(files)).toEqual([either, runs('a.ts/o.m().'), runs('w.ts/exports.bar().')]);
  });

  it('a value the module does not tell refuses its own name alone', async () => {
    const files = withO(
      selfCopy({ module: './w' }),
      { symbols: 'o.' },
      { [W]: { exports: [{ name: 'm' }], commonJs: 'closed' } },
    );
    expect(await after(files)).toEqual([runs('a.ts/o.copy().'), REFUSED, REFUSED]);
  });

  it.each<readonly [string, Files]>([
    ['an ES module', { [W]: { symbols: 'bar().', exports: own('bar') } }],
    [
      'a module that is another one',
      {
        [W]: { exports: [{ name: 'export=', module: './v' }], commonJs: 'closed' },
        'src/v.ts': { symbols: 'bar().', exports: own('bar') },
      },
    ],
    [
      'a module that is an object of its file',
      {
        [W]: {
          symbols: 'w. bar().',
          exports: [{ name: 'export=', local: 'w' }],
          commonJs: 'closed',
          holds: { 'w. bar': ['bar().'], 'w. *': [{ settled: true }] },
        },
      },
    ],
  ])('%s is read the same way', async (_what, others) => {
    const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, others);
    const file = 'src/v.ts' in others ? 'v.ts' : 'w.ts';
    expect(await after(files)).toEqual([...OWN, runs(`${file}/bar().`)]);
  });

  describe('round two of the tests: named by the review', () => {
    const W_COPY = { by: 'o.copy', module: './w' } as const;

    it('a module that is a function: the names it has, and the object’s own that it lacks', async () => {
      const exports = [
        { name: 'export=', local: 'f' },
        { name: 'bar', fqn: fqn(W, 'exports.bar().') },
      ];
      const holds = { 'f(). *': [ONLY], 'f(). k': ['g().'], 'f(). default': [{}] };
      const file: FileSpec = { symbols: 'f(). g().', exports, commonJs: 'closed' };
      const more = { 'o. default': ['o.default().'] };
      const files = (w: FileSpec): Files =>
        withO(selfCopy({ module: './w' }, more), { symbols: 'o.' }, { [W]: w });
      const told = files({ ...file, holds });
      expect(await after(told)).toEqual([...OWN, runs('w.ts/exports.bar().')]);
      expect(await answer(told, 'o.k', ON_O)).toBe(runs('w.ts/g().'));
      expect(await answer(told, 'o.default', ON_O)).toBe(REFUSED);
      // `module.exports = f` alone gives no property `default`, though an importer reads one.
      const plain = files({ ...file, holds: { 'f(). *': [ONLY] } });
      expect(await answer(plain, 'o.default', ON_O)).toBe(runs('a.ts/o.default().'));
      // Without its own word, f may have been given any name.
      expect(await after(files(file))).toEqual([REFUSED, REFUSED, runs('w.ts/exports.bar().')]);
    });

    it('a name the module’s object gets outside its export table is not told', async () => {
      const w = { exports: [{ name: 'n' }], commonJs: 'closed' } as const;
      const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, { [W]: w });
      expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/o.m().'));
      const late = { ...w, symbols: 'f().', holds: { '- m': ['f().'] } };
      expect(await answer({ ...files, [W]: late }, 'o.m', ON_O)).toBe(REFUSED);
    });

    it('what is copied onto a source comes with it', async () => {
      const symbols = 'o. p. q. copy().';
      const told = withO(viaP({ by: 'copy', type: 'q.' }), { symbols });
      const either = 'ambiguous src/a.ts/o.m(). | src/a.ts/q.m(). 0.5';
      expect(await answer(told, 'o.m', ON_O)).toBe(either);
      expect(await answer(withO(viaP({ by: 'copy' }), { symbols }), 'o.m', ON_O)).toBe(REFUSED);
    });

    it('a source that may have replaced the helper: what later calls copy is not told', async () => {
      const w: FileSpec = {
        exports: [{ name: 'copy', fqn: fqn(W, 'exports.copy().') }],
        commonJs: 'closed',
      };
      const V = 'src/v.ts';
      const v: FileSpec = {
        exports: [{ name: 'k', fqn: fqn(V, 'exports.k().') }],
        commonJs: 'closed',
      };
      const literal = { ...self(W_COPY), 'o. n': [{ fqn: 'g().', by: 'o.copy' }] };
      const symbols = 'o. g().';
      expect(await answer(withO(literal, { symbols }, { [W]: w }), 'o.n', ON_O)).toBe(REFUSED);
      const two = withO(self(W_COPY, { by: 'o.copy', module: './v' }), { symbols }, { [W]: w });
      expect(await answer({ ...two, [V]: v }, 'o.k', ON_O)).toBe(REFUSED);
      // The object's own m: neither module has one, copied or not.
      expect(await answer({ ...two, [V]: v }, 'o.m', ON_O)).toBe(runs('a.ts/o.m().'));
    });

    it('several sources: every one that has the name, and any that may', async () => {
      const symbols = 'o. p.';
      const more = { 'p. bar': ['p.bar().'], 'p. *': [ONLY] };
      const both = { ...self(W_COPY, { by: 'o.copy', type: 'p.' }), ...more };
      const either = 'ambiguous src/w.ts/exports.bar(). | src/a.ts/p.bar(). 0.5';
      const files = withO(both, { symbols }, barOf('closed'));
      expect(await answer(files, 'o.bar', ON_O)).toBe(either);
      const untold = withO(self(W_COPY, { by: 'o.copy' }), { symbols }, barOf('closed'));
      expect(await answer(untold, 'o.bar', ON_O)).toBe(REFUSED);
    });

    it('an ES module that exports what another one does', async () => {
      const BAR = runs('w.ts/bar().');
      expect(await after(reexporting('* = lodash * re-exported'))).toEqual([REFUSED, REFUSED, BAR]);
      const either = 'ambiguous src/a.ts/o.m(). | src/v.ts/m(). 0.5';
      expect(await after(reexporting('m = ./v m re-exported'))).toEqual([
        runs('a.ts/o.copy().'),
        either,
        BAR,
      ]);
    });

    it('a function that is no COPY HELPER copies nothing, whatever it is given', async () => {
      const more = { 'p. bar': ['p.bar().'], 'p. m': ['p.m().'], 'p. *': [ONLY] };
      const holds = { 'o. m': ['o.m().'], 'o. *': [{ by: 'g', type: 'p.' }, ONLY], ...more };
      const files = withO(holds, { symbols: 'o. p. g().' });
      expect(await answer(files, 'o.bar', ON_O)).toBe(REFUSED);
      expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/o.m().'));
    });

    it('a call that may have copied nothing: a name its source lacks is the object’s own', async () => {
      const holds = {
        'p. copy': ['p.copy().'],
        'p. *': [{ by: 'p.copy' }],
        'p.copy(). =': [{}],
        'o. k': ['o.k().'],
        'o. *': [{ by: 'p.copy', type: 'w.' }, ONLY],
        'w. m': ['w.m().'],
        'w. *': [ONLY],
      };
      const files = withO(holds, { symbols: 'o. p. w.' });
      expect(await answer(files, 'o.k', ON_O)).toBe(runs('a.ts/o.k().'));
    });

    it('a name read on the way: before the copies, and what a source without it leaves open', async () => {
      const more = { 'o. in': [{ type: 'o.in.' }], 'o.in. m': ['f().'], 'p. *': [ONLY] };
      const symbols = 'o. p. f().';
      const site = { ...under('in'), beforeCopies: true as const };
      expect(await answer(withO(selfCopy({}, more), { symbols }), 'm', site)).toBe(
        runs('a.ts/f().'),
      );
      // p may hold a value no call can run there (`in: []`), whose own m would run.
      const files = withO(selfCopy({ type: 'p.' }, more), { symbols });
      expect(await answer(files, 'm', under('in'))).toBe(REFUSED);
    });

    it('a name written through a property whose value no entry tells', async () => {
      const files = withO({ 'o. in.m': ['f().'] }, { symbols: 'o. f().' });
      expect(await answer(files, 'm', under('in'))).toBe(runs('a.ts/f().'));
    });

    it('a helper that a copy brought copies too', async () => {
      const holds = {
        'o. *': [{ by: 'copy', type: 'q.' }, ONLY],
        'q. copy': ['q.copy().'],
        'q. *': [ONLY],
        'copy(). =': [{}],
        'q.copy(). =': [{}],
        'p. m': ['p.m().'],
        'p. *': [{ by: 'o.copy', type: 'w.' }, ONLY],
        'w. m': ['w.m().'],
        'w. *': [ONLY],
      };
      const files = withO(holds, { symbols: 'o. p. q. w. copy().' });
      const site = { receiverObject: fqn(A, 'p.'), receiverStatic: true as const };
      const either = 'ambiguous src/a.ts/p.m(). | src/a.ts/w.m(). 0.5';
      expect(await answer(files, 'p.m', site)).toBe(either);
    });
  });

  it.each<readonly [string, Files]>([
    [
      'an ES module with a statement no one can read',
      { [W]: { exports: own('n'), isIncomplete: true } },
    ],
    ['a file with no export, whose `module.exports` no table tells', { [W]: {} }],
    ['one the workspace does not hold', {}],
    [
      'one that is a class',
      { [W]: { symbols: 'K#', exports: [{ name: 'export=', local: 'K' }], commonJs: 'closed' } },
    ],
    [
      'one that is what a call gives',
      { [W]: { exports: [{ name: 'export=' }], commonJs: 'closed' } },
    ],
    [
      'one that is an object with names no one can tell',
      {
        [W]: {
          symbols: 'w.',
          exports: [{ name: 'export=', local: 'w' }],
          commonJs: 'closed',
          holds: { 'w. n': ['w.n().'] },
        },
      },
    ],
  ])('%s may have any name', async (_what, others) => {
    const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, others);
    expect(await after(files)).toEqual([REFUSED, REFUSED, REFUSED]);
  });

  it('itself: nothing changes', async () => {
    const files = withO(selfCopy({ type: 'o.' }), { symbols: 'o.' });
    expect(await after(files)).toEqual([...OWN, REFUSED]);
  });

  it('another object of the file: its functions beside the object’s own', async () => {
    const more = {
      'p. bar': ['p.bar().'],
      'p. m': ['p.m().'],
      'p. *': [{ settled: true }],
    } as const;
    const files = withO(selfCopy({ type: 'p.' }, more), { symbols: 'o. p.' });
    const either = 'ambiguous src/a.ts/o.m(). | src/a.ts/p.m(). 0.5';
    expect(await after(files)).toEqual([runs('a.ts/o.copy().'), either, runs('a.ts/p.bar().')]);
  });

  it('a source the file does not tell: any name may be another', async () => {
    expect(await after(withO(selfCopy({}), { symbols: 'o.' }))).toEqual([
      REFUSED,
      REFUSED,
      REFUSED,
    ]);
  });

  it('a call before any copy reads what the object’s own code wrote', async () => {
    const holds = selfCopy({}, { 'o. copy': ['o.copy().', { fqn: 'f().', by: 'o.copy' }] });
    const files = withO(holds, { symbols: 'o. f().' });
    const site = { ...ON_O, beforeCopies: true as const };
    expect(await answer(files, 'o.copy', site)).toBe(runs('a.ts/o.copy().'));
    expect(await answer(files, 'o.m', site)).toBe(runs('a.ts/o.m().'));
    const typed = { receiverType: fqn(A, 'o.'), beforeCopies: true as const };
    expect(await answer(files, 'o.m', typed)).toBe(runs('a.ts/o.m().'));
    // Nothing was copied yet, so nothing of the source is there.
    expect(await answer(files, 'o.bar', typed)).toBe(REFUSED);
  });

  it('a call before any copy onto o says nothing of the object that o’s value is read from', async () => {
    const holds = {
      'o. m': [{ type: 'p.', path: ['q'] }],
      'p. q': ['g().'],
      'p. *': [{ by: 'copy' }],
      'copy(). =': [{}],
    };
    const site = { ...ON_O, beforeCopies: true as const };
    const files = withO(holds, { symbols: 'o. p. copy(). g().' });
    expect(await answer(files, 'o.m', site)).toBe(REFUSED);
    // The same copy onto o itself had not run.
    const onto = withO(
      { 'o. m': ['g().'], 'o. *': holds['p. *'], 'copy(). =': [{}] },
      { symbols: 'o. copy(). g().' },
    );
    expect(await answer(onto, 'o.m', site)).toBe(runs('a.ts/g().'));
  });

  it('a name read on the way is not told by a module: it may export an object under it', async () => {
    const more = { 'o. in': [{ type: 'o.in.' }], 'o.in. m': ['f().'] };
    const files = withO(selfCopy({ module: './w' }, more), { symbols: 'o. f().' }, barOf('closed'));
    expect(await answer(files, 'm', under('in'))).toBe(REFUSED);
  });

  describe('a literal whose key is the function that copies', () => {
    const replaced = { 'o. copy': ['o.copy().', { fqn: 'f().', by: 'o.copy' }], 'o. *': [] };
    it('either function runs after it', async () => {
      const files = withO(selfCopy({}, replaced), { symbols: 'o. f().' });
      const either = 'ambiguous src/a.ts/o.copy(). | src/a.ts/f(). 0.5';
      expect(await answer(files, 'o.copy', ON_O)).toBe(either);
    });

    it('so a second literal may not have been copied', async () => {
      const holds = selfCopy({}, { ...replaced, 'o. n': [{ fqn: 'g().', by: 'o.copy' }] });
      const files = withO(holds, { symbols: 'o. f(). g().' });
      expect(await answer(files, 'o.n', ON_O)).toBe(REFUSED);
    });

    it('unless the new function is a COPY HELPER too', async () => {
      const more = { 'o. n': [{ fqn: 'g().', by: 'o.copy' }], 'f(). =': [{}] };
      const files = withO(selfCopy({}, { ...replaced, ...more }), { symbols: 'o. f(). g().' });
      expect(await answer(files, 'o.n', ON_O)).toBe(runs('a.ts/g().'));
    });
  });

  describe('survivors of the sabotage', () => {
    it('a callee that may be a COPY HELPER or what no one tells: the names it would bring refuse', async () => {
      const more = { 'o. copy': ['o.copy().', {}], 'p. m': ['p.m().'], 'p. *': [ONLY] };
      const files = withO(selfCopy({ type: 'p.' }, more), { symbols: 'o. p.' });
      expect(await answer(files, 'o.m', ON_O)).toBe(REFUSED);
    });

    it('what one call may have copied and another is sure to have is told', async () => {
      const holds = {
        'p. copy': ['p.copy().'],
        'p. *': [{ by: 'p.copy' }],
        'p.copy(). =': [{}],
        'copy(). =': [{}],
        'o. *': [{ by: 'p.copy', type: 'w.' }, { by: 'copy', type: 'w.' }, ONLY],
        'w. m': ['w.m().'],
        'w. *': [ONLY],
      };
      const files = withO(holds, { symbols: 'o. p. w. copy().' });
      expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/w.m().'));
    });

    it('a name given itself again adds nothing', async () => {
      const files = withO(
        { 'o. m': ['g().', { type: 'o.', path: ['m'] }] },
        { symbols: 'o. g().' },
      );
      expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/g().'));
    });

    it('a name given another name of the same object', async () => {
      const holds = { 'o. m': [{ type: 'o.', path: ['q'] }], 'o. q': ['g().'] };
      expect(await answer(withO(holds, { symbols: 'o. g().' }), 'o.m', ON_O)).toBe(
        runs('a.ts/g().'),
      );
    });

    it('a module no file holds may have any name, whatever the copying file exports', async () => {
      const files = withO(selfCopy({ module: './w' }), { symbols: 'o.', exports: own('o') });
      expect(await after(files)).toEqual([REFUSED, REFUSED, REFUSED]);
    });

    const V: Files = { 'src/v.ts': { symbols: 'bar().', exports: own('bar') } };
    const closedAs = (spec: FileSpec): Files => ({ [W]: { commonJs: 'closed', ...spec }, ...V });
    it.each<readonly [string, Files]>([
      [
        'one name of another module',
        closedAs({ exports: [{ name: 'export=', module: './v', imported: 'x' }] }),
      ],
      [
        'a variable given one name of another module',
        closedAs({ exports: [{ name: 'export=', local: 'x' }], imports: ['x = ./v x'] }),
      ],
      [
        // ECMA-262 15.7.14: a class's methods are not enumerable, so no loop copies them.
        'a class with a static method',
        closedAs({
          symbols: 'K#',
          exports: [{ name: 'export=', local: 'K' }],
          holds: { 'K# bar': ['K#bar().'] },
        }),
      ],
    ])('a module that is %s is not told', async (_what, others) => {
      const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, others);
      expect(await after(files)).toEqual([REFUSED, REFUSED, REFUSED]);
    });

    it('a module that is a variable given the whole of another', async () => {
      const w = closedAs({ exports: [{ name: 'export=', local: 'x' }], imports: ['x = ./v'] });
      const files = withO(selfCopy({ module: './w' }), { symbols: 'o.' }, w);
      expect(await after(files)).toEqual([...OWN, runs('v.ts/bar().')]);
    });
  });

  it('two objects that copy from each other hold the functions of both', async () => {
    const holds = {
      'o. m': ['o.m().'],
      'p. n': ['p.n().'],
      'o. *': [{ by: 'copy', type: 'p.' }, { settled: true as const }],
      'p. *': [{ by: 'copy', type: 'o.' }, { settled: true as const }],
      'copy(). =': [{}],
    };
    const files = withO(holds, { symbols: 'o. p. copy().' });
    expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/o.m().'));
    expect(await answer(files, 'o.n', ON_O)).toBe(runs('a.ts/p.n().'));
    expect(await answer(files, 'o.k', ON_O)).toBe(REFUSED);
  });

  it('a helper of an object that may have lost it: what it copied is not told', async () => {
    // p.copy(p, <untold>) may have replaced p.copy before p.copy(o, w), so o.m is o's own or w's.
    const holds = {
      'p. copy': ['p.copy().'],
      'p. *': [{ by: 'p.copy' }],
      'p.copy(). =': [{}],
      'o. m': ['o.m().'],
      'o. *': [{ by: 'p.copy', type: 'w.' }, { settled: true as const }],
      'w. m': ['w.m().'],
      'w. *': [{ settled: true as const }],
    };
    expect(await answer(withO(holds, { symbols: 'o. p. w.' }), 'o.m', ON_O)).toBe(REFUSED);
  });

  it('two objects, each copying onto the other by its own function', async () => {
    const holds = {
      'o. copy': ['o.copy().'],
      'p. copy': ['p.copy().'],
      'o. m': ['o.m().'],
      'o. *': [{ by: 'p.copy', type: 'p.' }, { settled: true as const }],
      'p. *': [{ by: 'o.copy', type: 'o.' }, { settled: true as const }],
      'o.copy(). =': [{}],
      'p.copy(). =': [{}],
    };
    const files = withO(holds, { symbols: 'o. p.' });
    expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/o.m().'));
    const either = 'ambiguous src/a.ts/o.copy(). | src/a.ts/p.copy(). 0.5';
    expect(await answer(files, 'o.copy', ON_O)).toBe(either);
  });

  it('two modules that are objects, each copied onto the other', async () => {
    const files = { [A]: copiedModule('./w', 'm'), [W]: copiedModule('./a', 'n') };
    expect(await answer(files, 'o.m', ON_O)).toBe(runs('a.ts/o.m().'));
    expect(await answer(files, 'o.n', ON_O)).toBe(runs('w.ts/o.n().'));
  });

  it('a module that exports a name read back from the copying one: nothing tells it', async () => {
    const files: Files = {
      [A]: {
        symbols: 'o. copy().',
        exports: [{ name: 'export=', local: 'o' }],
        commonJs: 'closed',
        holds: { 'o. *': [{ by: 'copy', module: './w' }, { settled: true }], 'copy(). =': [{}] },
      },
      [W]: { exports: [{ name: 'bar', module: './a', imported: 'bar' }], commonJs: 'closed' },
    };
    expect(await answer(files, 'o.bar', ON_O)).toBe(REFUSED);
    const told: Files = { ...files, ...barOf('closed') };
    expect(await answer(told, 'o.bar', ON_O)).toBe(runs('w.ts/exports.bar().'));
  });

  it('two names, each read from the other through an import, end', async () => {
    const files: Files = {
      [A]: {
        symbols: 'o.',
        exports: own('o'),
        imports: ['w = ./w w'],
        holds: { 'o. m': [{ type: 'w', path: ['m', 'n'], named: true }] },
      },
      [W]: {
        symbols: 'w.',
        exports: own('w'),
        imports: ['o = ./a o'],
        holds: { 'w. m': [{ type: 'o', path: ['m', 'n'], named: true }] },
      },
    };
    expect(await answer(files, 'o.m', ON_O)).toBe(REFUSED);
  });

  it('twenty objects, each copying from every other by its own function', async () => {
    const all = Array.from({ length: 20 }, (_, i) => `o${String(i)}`);
    const holds = Object.fromEntries(
      all.flatMap((name): [string, readonly Value[]][] => [
        [`${name}. copy`, [`${name}.copy().`]],
        [`${name}. m${name}`, [`${name}.m().`]],
        [`${name}.copy(). =`, [{}]],
        [
          `${name}. *`,
          [
            ...all.filter((n) => n !== name).map((n) => ({ by: `${n}.copy`, type: `${n}.` })),
            { settled: true },
          ],
        ],
      ]),
    );
    const files = withO(holds, { symbols: all.map((name) => `${name}.`).join(' ') });
    const site = { receiverObject: fqn(A, 'o0.'), receiverStatic: true as const };
    expect(await answer(files, 'o0.mo19', site)).toBe(runs('a.ts/o19.m().'));
  });
});
