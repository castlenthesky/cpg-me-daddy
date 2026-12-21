// TsPathResolver rule 5c on a JavaScript site that carries receiverBuiltin (controller decision 545).
// Expected answers from decision 545's text: rule 5c answers it as for TypeScript, under the
// augmentation refusal (decisions 423, 427, 428): a member augmented(N) names or may merge is
// unresolved receiver-unknown; `carried` alone refuses no built-in answer. Array has push; it has no trim.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, LookupAugmentation, RefSite } from './contract';
import { TsPathResolver } from './ts-path';

const USE = 'src/use.js';
const NONE: LookupAugmentation = { named: false, carried: false, merged: false };

async function answer(member: string, augmented: LookupAugmentation): Promise<string> {
  const definitions: DefinitionLookup = {
    symbolAt: () => undefined,
    symbolNamed: () => undefined,
    symbolsNamed: () => [],
    hasSymbol: () => true,
    isIndexed: (file) => file === USE,
    importBindings: () => [],
    dunderAll: () => undefined,
    moduleExports: () => undefined,
    definerExported: () => undefined,
    augmented: () => augmented,
  };
  const resolver = new TsPathResolver({});
  await resolver.open({ rootPath: '/ws', definitions });
  const site: RefSite = {
    id: `file:${USE}:CALL:$root:0#0`,
    nodeId: `file:${USE}:CALL:$root:0`,
    filePath: wsPath(USE),
    kind: 'call',
    scope: '$root',
    position: { row: 0, column: 15 },
    nameParts: ['xs', member],
    receiverBuiltin: 'Array',
  };
  const [r] = (await resolver.resolve(wsPath(USE), [site])).resolutions;
  return `${r?.status ?? '?'} ${r?.reason ?? '-'}`;
}

describe('decision 545: rule 5c on a JavaScript site', () => {
  it.each([
    ['a table member', 'push', NONE, 'external builtin'],
    ['no table member', 'trim', NONE, 'unresolved receiver-unknown'],
    ['a block naming N', 'push', { ...NONE, named: true }, 'unresolved receiver-unknown'],
    [
      'a merged block (a classic script included)',
      'push',
      { ...NONE, merged: true },
      'unresolved receiver-unknown',
    ],
    ['a carried block alone', 'push', { ...NONE, carried: true }, 'external builtin'],
  ] as const)('%s', async (_label, member, augmented, want) => {
    expect(await answer(member, augmented)).toBe(want);
  });
});
