// Loop 13, sprint 13Q2: what ts-path answers for `this.m()` when the extractor lists what `this` may be, and for
// a name that a computed name may write. Every expected answer is worked out by hand from rules 5a, 5b and 5e of
// ts-path.ts's class doc and from ECMA-262, over a hand-built DefinitionLookup, never from running the resolver:
// - 10.2.1.2: `this` is the object a call is given, so each object it may be has a say: several answers are all
//   candidates (decision 510), and one that nothing tells leaves no answer (decision 502);
// - 10.1.8.1 (OrdinaryGet): an own property is read before the prototype's, so a certain write hides it;
// - 13.3.3, 13.15.2: `o[k] = v` writes the name k has then, which may be any (a told v is one of the answers), and
//   nothing is read from it where the file does not tell v (loop 13, decision 514g);
// - 10.2: a function is an object, with names of its own.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, LookupTypeMember, RefSite } from './contract';
import { TsPathResolver } from './ts-path';

const A = 'src/a.js';
const fqn = (rest: string, file = A): string => `\`${file}\`/${rest}`;

type Entry = Partial<Omit<LookupTypeMember, 'filePath'>> & { readonly file?: string };
/** By `<owner> <name>`; the name is empty for what the owner itself may be. */
type Entries = Readonly<Record<string, readonly Entry[]>>;

const run = (symbol: string): Entry => ({ kind: 'method', static: true, fqn: fqn(symbol) });
/** A function the code stores under a name: it may run before the call or after it. */
const written = (symbol: string): Entry => ({ ...run(symbol), overwritten: true });
const method = (symbol: string): Entry => ({ kind: 'method', static: false, fqn: fqn(symbol) });
const UNTOLD: Entry = { overwritten: true };

const mayBe = (symbol: string): Entry => ({ static: true, type: fqn(symbol), overwritten: true });
/** `this` in a method of the class: an instance of it or of a subclass. */
const instanceOf = (symbol: string): Entry => ({
  static: false,
  type: fqn(symbol),
  open: true,
  settled: true,
});

function lookup(entries: Entries, bases: Readonly<Record<string, string>>): DefinitionLookup {
  return {
    symbolAt: () => undefined,
    symbolNamed: (_file, name) => (/^[A-Z]$/.test(name) ? fqn(`${name}#`) : undefined),
    symbolsNamed: (_file, name) => (/^[A-Z]$/.test(name) ? [fqn(`${name}#`)] : []),
    hasSymbol: () => true,
    isIndexed: () => true,
    importBindings: () => [],
    dunderAll: () => undefined,
    moduleExports: () => ({ entries: [], complete: true }),
    definerExported: () => false,
    typeMembers: (owner, name) =>
      (entries[`${owner.replace(`\`${A}\`/`, '')} ${name}`] ?? []).map(
        ({ file = A, ...entry }) => ({
          name,
          kind: 'property' as const,
          static: false,
          filePath: wsPath(file),
          ...entry,
        }),
      ),
    typeBases: (owner) => {
      const base = bases[owner.replace(`\`${A}\`/`, '')];
      return base === undefined ? [] : [{ filePath: wsPath(A), bases: [base], complete: true }];
    },
    declaredReturns: () => [],
  };
}

async function answer(
  entries: Entries,
  dotted: string,
  extra: Partial<RefSite>,
  bases: Readonly<Record<string, string>> = {},
): Promise<string> {
  const resolver = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await resolver.open({ rootPath: '/ws', definitions: lookup(entries, bases) });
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
  const { target, candidates, reason, confidence } = got;
  if (target === undefined) return reason ?? 'no reason';
  const all = new Set([target, ...(candidates ?? [])].map((c) => c.fqn.replace(`\`${A}\`/`, '')));
  return `${[...all].toSorted().join(' | ')} ${String(confidence)}`;
}

const REFUSED = 'receiver-unknown';
const THIS = { receiverType: fqn('this.='), receiverStatic: true } as const;
const ofThis = (entries: Entries, bases?: Readonly<Record<string, string>>): Promise<string> =>
  answer(entries, 'this.m', THIS, bases);

const X: Entries = { 'X# m': [method('X#m().')] };
const O: Entries = { 'o. m': [run('o.m().')] };
const W: Entries = { 'w. m': [run('w.m().')] };

describe('this.m(), where the entries tell what `this` may be (13Q2)', () => {
  it.each<readonly [what: string, entries: Entries, want: string]>([
    ['an instance of X', { ...X, 'this.= ': [instanceOf('X#')] }, 'X#m(). 0.8'],
    [
      'an instance of X, m written on it',
      { ...X, 'this.= ': [instanceOf('X#')], 'this.= m': [written('f().')] },
      'X#m(). | f(). 0.5',
    ],
    [
      'an instance of X, any name written on it',
      { ...X, 'this.= ': [instanceOf('X#')], 'this.= *': [written('f().')] },
      'X#m(). | f(). 0.5',
    ],
    [
      'an instance of X, m written on it with a value nothing tells',
      { ...X, 'this.= ': [instanceOf('X#')], 'this.= m': [UNTOLD] },
      REFUSED,
    ],
    [
      'the class X itself',
      {
        'X# m': [method('X#m().'), run('X#`m~1`().')],
        'this.= ': [{ ...instanceOf('X#'), static: true }],
        'this.= m': [written('f().')],
      },
      'X#`m~1`(). | f(). 0.5',
    ],
    ['an object', { ...O, 'this.= ': [mayBe('o.')] }, 'o.m(). 0.8'],
    [
      'one of two objects',
      { ...O, ...W, 'this.= ': [mayBe('o.'), mayBe('w.')] },
      'o.m(). | w.m(). 0.5',
    ],
    [
      'one of two objects that hold the same function',
      { ...O, 'w. m': [run('o.m().')], 'this.= ': [mayBe('o.'), mayBe('w.')] },
      'o.m(). 0.8',
    ],
    [
      'an object or an instance',
      { ...O, ...X, 'this.= ': [mayBe('o.'), instanceOf('X#')] },
      'X#m(). | o.m(). 0.5',
    ],
    ['an object, or one nothing tells', { ...O, 'this.= ': [mayBe('o.'), UNTOLD] }, REFUSED],
    [
      'an object, or one whose m nothing tells',
      { ...O, 'w. m': [UNTOLD], 'this.= ': [mayBe('o.'), mayBe('w.')] },
      REFUSED,
    ],
    [
      'an object, m written on it',
      { ...O, 'this.= ': [mayBe('o.')], 'this.= m': [written('f().')] },
      'f(). | o.m(). 0.5',
    ],
  ])('%s', async (_what, entries, want) => {
    expect(await ofThis(entries)).toBe(want);
  });

  it('an instance of X, whose m is the one of its base', async () => {
    const entries = {
      'B# m': [method('B#m().')],
      'this.= ': [instanceOf('X#')],
      'this.= m': [written('f().')],
    };
    expect(await ofThis(entries, { 'X#': 'B' })).toBe('B#m(). | f(). 0.5');
  });

  // The entries `*` tell which names a `this` that no entry lists may have (rule 5e).
  it.each<readonly [what: string, star: Entries, want: string]>([
    ['m, all in this file', { '* m': [{ certain: true }] }, 'o.m(). | w.m(). 0.5'],
    ['another name', { '* k': [{}] }, 'o.m(). | w.m(). 0.5'],
    ['m, on an object nothing tells', { '* m': [{}] }, REFUSED],
    ['m, in another file', { '* m': [{ certain: true, file: 'src/b.js' }] }, REFUSED],
    ['the names of this whole module', { '* ./src/a': [{}] }, REFUSED],
  ])('one of two objects, where another object is given %s', async (_what, star, want) => {
    const two = { ...O, ...W, 'this.= ': [mayBe('o.'), mayBe('w.')] };
    expect(await ofThis({ ...two, ...star })).toBe(want);
  });

  // Rule 5a: what another file writes on an object nothing tells is on no instance of a class.
  it('an instance of X, m written on it, and by another file on an object nothing tells', async () => {
    const entries = {
      ...X,
      'this.= ': [instanceOf('X#')],
      'this.= m': [written('f().')],
      '* m': [{ certain: true as const, file: 'src/b.js' }],
    };
    expect(await ofThis(entries)).toBe('X#m(). | f(). 0.5');
  });
});

const ofX = (entries: Entries): Promise<string> => answer(entries, 'x.m', { receiverType: 'X' });
const ofO = (entries: Entries): Promise<string> =>
  answer(entries, 'o.m', { receiverObject: fqn('o.'), receiverStatic: true });
const throughF = (entries: Entries): Promise<string> =>
  answer(entries, 'o.f.m', { receiverType: fqn('o.'), receiverPath: ['f'] });

describe('a name that a computed name may write (13Q2)', () => {
  it('of an object: its own, or the one stored', async () => {
    expect(await ofO({ ...O, 'o. *': [written('f().')] })).toBe('f(). | o.m(). 0.5');
  });

  it('of an object, a value nothing tells: its own (514g)', async () => {
    expect(await ofO({ ...O, 'o. *': [UNTOLD] })).toBe('o.m(). 0.8');
  });

  it('of the prototype of a class: its own, or the one stored', async () => {
    expect(await ofX({ ...X, 'X# *': [method('f().')] })).toBe('X#m(). | f(). 0.5');
  });

  it('of the prototype of a class, a value nothing tells: its own (514g)', async () => {
    expect(await ofX({ ...X, 'X# *': [UNTOLD] })).toBe('X#m(). 0.8');
  });
});

describe('a function that an object holds, as an object (13Q2)', () => {
  it('o.f.m() runs what the function holds under m', async () => {
    expect(await throughF({ 'o. f': [run('g().')], 'g(). m': [run('h().')] })).toBe('h(). 0.8');
  });

  it('with nothing under m, it refuses', async () => {
    expect(await throughF({ 'o. f': [run('g().')] })).toBe(REFUSED);
  });
});
