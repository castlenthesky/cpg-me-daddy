// Closes a sabotage survivor (loop 13, sprint 13L): the base hops of a receiverPath step's own lookup.
// The rule (inheritedMembers in ts-path/class-members.ts, controller decision 419): a lookup refuses past 5 base
// hops, "a per-lookup budget, not shared with path steps or call-result hops". ts-path-receivers-bases.test.ts
// has it for the last name of a site; here the second path step is the one whose member is far up.
//
// One file: Holder's h is an A0 and its k a B0; A5 (five hops up from A0) and B6 (six from B0) declare
// `box`, a Box; Box declares put().
import { expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, LookupTypeMember, RefSite } from './contract';
import { TsPathResolver } from './ts-path';

const USE = wsPath('src/use.ts');
const fqn = (type: string): string => `\`src/use.ts\`/${type}#`;
const chain = (letter: string, hops: number): [string, string][] =>
  Array.from({ length: hops }, (_, i) => [`${letter}${String(i)}`, `${letter}${String(i + 1)}`]);
const BASES = new Map([...chain('A', 5), ...chain('B', 6)]);
const TYPES = new Set(['Holder', 'Box', 'A5', 'B6', ...BASES.keys()]);

const property = (owner: string, name: string, type: string): [string, LookupTypeMember] => [
  `${fqn(owner)} ${name}`,
  { name, kind: 'property', static: false, filePath: USE, fqn: `${fqn(owner)}${name}.`, type },
];
const PUT = `${fqn('Box')}put().`;
const MEMBERS = new Map<string, LookupTypeMember>([
  property('Holder', 'h', 'A0'),
  property('Holder', 'k', 'B0'),
  property('A5', 'box', 'Box'),
  property('B6', 'box', 'Box'),
  [`${fqn('Box')} put`, { name: 'put', kind: 'method', static: false, filePath: USE, fqn: PUT }],
]);

const LOOKUP: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: (_file, name) => (TYPES.has(name) ? fqn(name) : undefined),
  symbolsNamed: (_file, name) => (TYPES.has(name) ? [fqn(name)] : []),
  hasSymbol: () => true,
  isIndexed: (file) => file === USE,
  importBindings: () => [],
  dunderAll: () => undefined,
  typeMembers: (type, name) => {
    const found = MEMBERS.get(`${type} ${name}`);
    return found === undefined ? [] : [found];
  },
  typeBases: (type) => {
    const base = [...BASES].find(([name]) => fqn(name) === type)?.[1];
    return base === undefined ? [] : [{ filePath: USE, bases: [base], complete: true }];
  },
};

const site = (row: number, step: string): RefSite => ({
  id: `file:src/use.ts:CALL:f:${String(row)}#0`,
  nodeId: `file:src/use.ts:CALL:f:${String(row)}`,
  filePath: USE,
  kind: 'call',
  scope: '$root',
  position: { row, column: 2 },
  nameParts: ['x', step, 'box', 'put'],
  receiverType: 'Holder',
  receiverPath: [step, 'box'],
});

it('a path step finds its member five base hops up, whatever steps came before; not six', async () => {
  const resolver = new TsPathResolver({
    tsProject: {
      tsconfigs: new Map(),
      packageJsons: new Map(),
      workspacePackages: new Map(),
    },
  });
  await resolver.open({ rootPath: '/ws', definitions: LOOKUP });
  const { resolutions } = await resolver.resolve(USE, [site(0, 'h'), site(1, 'k')]);
  expect(resolutions.map((r) => [r.status, r.reason, r.target?.fqn])).toEqual([
    ['resolved', undefined, PUT],
    ['unresolved', 'receiver-unknown', undefined],
  ]);
});
