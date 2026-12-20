// TsPathResolver rules 5b and 5d on a site that carries receiverMemberTested (BMO-270, controller
// decision 524): a member call that is a test narrows the receiver only when the member it calls
// declares `this is S`. Every expected answer is worked out by hand from the class doc of ts-path.ts
// (rule 5b, "MAY NARROW"), over a hand-built DefinitionLookup. src/t.ts declares:
//   class T { m(); has(): boolean; isS(): this is S; ready: () => boolean; isOpen: () => this is S;
//             get size(): number; over(a): boolean; over(b): this is S }
//   class Sub extends T { m() }       class Odd extends Unknown { m(); own(): boolean }
//   class Box { t: T; has(): this is S }        function make(): T
// src/use.ts holds the sites and imports them all.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupTypeBases,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

const T_TS = 'src/t.ts';
const USE = 'src/use.ts';
const TYPES = ['T', 'Sub', 'Odd', 'Box'];
const fqnOf = (name: string): string => `\`${T_TS}\`/${name}${name === 'make' ? '().' : '#'}`;

type Shape = Partial<Pick<LookupTypeMember, 'kind' | 'thisGuard' | 'type'>>;
const entry = (owner: string, name: string, shape: Shape = {}): LookupTypeMember => ({
  name,
  kind: 'method',
  static: false,
  fqn: `${fqnOf(owner)}${name}${(shape.kind ?? 'method') === 'method' ? '().' : '.'}`,
  filePath: wsPath(T_TS),
  ...shape,
});
const MEMBERS: Readonly<Record<string, readonly LookupTypeMember[]>> = {
  T: [
    entry('T', 'm'),
    entry('T', 'has'),
    entry('T', 'isS', { thisGuard: true }),
    entry('T', 'ready', { kind: 'property' }),
    entry('T', 'isOpen', { kind: 'property', thisGuard: true }),
    entry('T', 'size', { kind: 'accessor' }),
    entry('T', 'over'),
    entry('T', 'over', { thisGuard: true }),
  ],
  Sub: [entry('Sub', 'm')],
  Odd: [entry('Odd', 'm'), entry('Odd', 'own')],
  Box: [
    entry('Box', 't', { kind: 'property', type: 'T' }),
    entry('Box', 'has', { thisGuard: true }),
  ],
};
const bases = (names: readonly string[], complete: boolean): LookupTypeBases[] => [
  { filePath: wsPath(T_TS), bases: names, complete },
];
const BASES: Readonly<Record<string, LookupTypeBases[]>> = {
  Sub: bases(['T'], true),
  Odd: bases(['Unknown'], true),
};
const ownerOf = (typeFqn: string): string => TYPES.find((name) => fqnOf(name) === typeFqn) ?? '';
const IMPORTS: ImportBindingRef[] = [...TYPES, 'make'].map((name) => ({
  module: './t',
  relativeDepth: 0,
  local: name,
  imported: name,
}));
const declares = (file: string, name: string): boolean =>
  file === T_TS && (TYPES.includes(name) || name === 'make');
const LOOKUP: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: (file, name) => (declares(file, name) ? fqnOf(name) : undefined),
  symbolsNamed: (file, name) => (declares(file, name) ? [fqnOf(name)] : []),
  hasSymbol: () => true,
  isIndexed: (file) => file === T_TS || file === USE,
  importBindings: (file) => (file === USE ? IMPORTS : []),
  dunderAll: () => undefined,
  moduleExports: (file) =>
    file === T_TS
      ? { entries: [...TYPES, 'make'].map((name) => ({ name, local: name })), complete: true }
      : undefined,
  definerExported: (file, name) => (declares(file, name) ? true : undefined),
  typeMembers: (typeFqn, name) =>
    (MEMBERS[ownerOf(typeFqn)] ?? []).filter((member) => member.name === name),
  typeBases: (typeFqn) => BASES[ownerOf(typeFqn)] ?? [],
  declaredReturns: (fqn) =>
    fqn === fqnOf('make') ? [{ filePath: wsPath(T_TS), returnType: 'T' }] : [],
};

const site = (dotted: string, column: number, extra: Partial<RefSite>): RefSite => ({
  id: `file:${USE}:CALL:f:${String(column)}#0`,
  nodeId: `file:${USE}:CALL:f:${String(column)}`,
  filePath: wsPath(USE),
  kind: 'call',
  scope: '$root',
  position: { row: 0, column },
  nameParts: dotted.split('.'),
  ...extra,
});
/** The target (without its file), or the status and reason, of `dotted` tested by each of `tests`. */
async function answers(
  dotted: string,
  receiver: Partial<RefSite>,
  tests: readonly (readonly string[] | undefined)[],
  beside: readonly RefSite[] = [],
): Promise<string[]> {
  const resolver = new TsPathResolver();
  await resolver.open({ rootPath: '/ws', definitions: LOOKUP });
  const sites = tests.map((names, i) =>
    site(dotted, i, {
      ...receiver,
      receiverMemberTested: true,
      ...(names === undefined ? {} : { receiverTestedBy: names }),
    }),
  );
  const { resolutions } = await resolver.resolve(wsPath(USE), [...sites, ...beside]);
  return resolutions
    .slice(0, tests.length)
    .map((one) =>
      one.target === undefined
        ? `${one.status} ${String(one.reason)}`
        : `${one.target.fqn.replace(`\`${T_TS}\`/`, '')} ${String(one.confidence)}`,
    );
}

const REFUSED = 'unresolved receiver-unknown';
const M = 'T#m(). 0.8';

describe('a member call that tests the receiver narrows it only by a `this is S` member (BMO-270)', () => {
  it.each(['this.p.m', 'p.m', 'o.p.m'])('%s: one tested member, and several', async (dotted) => {
    expect(
      await answers(dotted, { receiverType: 'T' }, [
        ['has'],
        ['isS'],
        ['has', 'ready'],
        ['has', 'isS'],
        ['isS', 'ready'],
      ]),
    ).toEqual([M, REFUSED, M, REFUSED, REFUSED]);
  });

  it('a property, an accessor, and overloads of which one is a guard', async () => {
    expect(
      await answers('this.p.m', { receiverType: 'T' }, [['ready'], ['isOpen'], ['size'], ['over']]),
    ).toEqual([M, REFUSED, M, REFUSED]);
  });

  it('a member the type does not declare, one of two such, and no name at all', async () => {
    expect(
      await answers('this.p.m', { receiverType: 'T' }, [['has'], ['gone'], ['gone', 'has'], []]),
    ).toEqual([M, REFUSED, REFUSED, REFUSED]);
  });

  it('a site that does not say which member tests it', async () => {
    expect(await answers('this.p.m', { receiverType: 'T' }, [undefined, ['has']])).toEqual([
      REFUSED,
      M,
    ]);
  });

  // Already so before BMO-270: no workspace type declares `has` or `gone` here.
  it('a built-in type: the mark refuses nothing', async () => {
    expect(
      await answers('this.c.get', { receiverType: 'Map' }, [['has'], ['gone'], undefined]),
    ).toEqual(['external builtin', 'external builtin', 'external builtin']);
  });

  it('a member the nearest base declares; one of a type whose base is not found', async () => {
    expect(await answers('this.p.m', { receiverType: 'Sub' }, [['has'], ['isS']])).toEqual([
      'Sub#m(). 0.8',
      REFUSED,
    ]);
    expect(await answers('this.p.m', { receiverType: 'Odd' }, [['own'], ['gone']])).toEqual([
      'Odd#m(). 0.8',
      REFUSED,
    ]);
  });

  it('through receiverPath the tested member is one of the last type (Box has a guard `has` too)', async () => {
    expect(
      await answers('this.b.t.m', { receiverType: 'Box', receiverPath: ['t'] }, [['has'], ['isS']]),
    ).toEqual([M, REFUSED]);
  });

  it('rule 5d: the result of a call', async () => {
    const inner = site('make', 90, {});
    expect(await answers('v.m', { receiverCall: inner.id }, [['has'], ['isS']], [inner])).toEqual([
      M,
      REFUSED,
    ]);
  });

  it('the call that is the test is answered like any other', async () => {
    expect(await answers('p.has', { receiverType: 'T' }, [['has']])).toEqual(['T#has(). 0.8']);
    expect(await answers('p.isS', { receiverType: 'T' }, [['isS']])).toEqual([REFUSED]);
  });
});
