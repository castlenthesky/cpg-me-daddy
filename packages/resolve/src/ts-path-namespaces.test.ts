// TsPathResolver on names of a TypeScript namespace (loop 13, sprint 13Y-a). Every expected answer is worked out by
// hand from C-RESOLVE's entry of loop 13 decisions 642 and 643; none is read from running code. The lookup is built by
// hand:
//
//   src/lib.ts   export namespace T { export interface I { m(): void } interface Kept { m(): void } }
//                export namespace V { export const v = 1; export function f() {} export class Q { m() {} } }
//   src/index.ts export { T } from './lib';
//   src/use.ts   the sites' file; it declares `namespace Own { export interface I { m(): void } }` itself.
//
// T and Own hold types alone, so they have no definer: only what they hold has one.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, ImportBindingRef, LookupTypeMember, RefSite } from './contract';
import { TsPathResolver } from './ts-path';

const USE = 'src/use.ts';
const LIB = 'src/lib.ts';
const INDEX = 'src/index.ts';

/** Each file's names, with the SYMBOL less the file, and whether it is exported. */
const NAMES: Readonly<Record<string, readonly (readonly [string, string, boolean])[]>> = {
  [LIB]: [
    ['T/I', 'T/I#', true],
    ['T/Kept', 'T/Kept#', false],
    ['V', 'V.', true],
    ['V/f', 'V/f().', true],
    ['V/Q', 'V/Q#', true],
  ],
  [USE]: [['Own/I', 'Own/I#', true]],
};

const named = (module: string, imported: string | undefined, local: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
  ...(imported === undefined ? {} : { imported }),
});

const found = (file: string, name: string) => (NAMES[file] ?? []).filter(([own]) => own === name);

const fqns = (file: string, name: string): string[] =>
  found(file, name).map(([, symbol]) => `\`${file}\`/${symbol}`);

function lookup(imports: readonly ImportBindingRef[]): DefinitionLookup {
  return {
    symbolAt: () => undefined,
    symbolNamed: (file, name) => fqns(file, name)[0],
    symbolsNamed: fqns,
    hasSymbol: () => true,
    isIndexed: (file) => [USE, LIB, INDEX].includes(file),
    importBindings: (file) => {
      if (file === USE) return imports;
      return file === INDEX ? [{ ...named('./lib', 'T', 'T'), reexport: true }] : [];
    },
    dunderAll: () => undefined,
    moduleExports: (file) =>
      file === LIB
        ? {
            entries: [
              { name: 'T', local: 'T', typeOnlyNamespace: true },
              { name: 'V', local: 'V' },
            ],
            complete: true,
          }
        : { entries: [], complete: true },
    definerExported: (file, name) => found(file, name)[0]?.[2],
    typeMembers: (owner, name) => {
      const method: LookupTypeMember = {
        name: 'm',
        kind: 'method',
        static: false,
        fqn: `${owner}m().`,
        filePath: wsPath(owner.includes(USE) ? USE : LIB),
      };
      return name === 'm' && owner.endsWith('#') ? [method] : [];
    },
    typeBases: () => [],
    declaredReturns: () => [],
  };
}

const HEAD = {
  T: named('./lib', 'T', 'T'),
  X: named('./lib', 'T', 'X'),
  V: named('./lib', 'V', 'V'),
  ns: named('./lib', undefined, 'ns'),
  Through: named('./index', 'T', 'Through'),
} as const;

/** `<status> <reason or target> <confidence>` of one site of src/use.ts. */
async function answer(site: Partial<RefSite>, imports: readonly ImportBindingRef[]) {
  const ref: RefSite = {
    id: 'site',
    nodeId: 'node',
    filePath: wsPath(USE),
    kind: 'call',
    scope: '$root',
    position: { row: 0, column: 0 },
    nameParts: [],
    ...site,
  };
  const resolver = new TsPathResolver();
  await resolver.open({ rootPath: '/ws', definitions: lookup(imports) });
  const { resolutions } = await resolver.resolve(wsPath(USE), [ref]);
  return resolutions
    .map((r) => `${r.status} ${r.target?.fqn ?? r.reason ?? '-'} ${String(r.confidence)}`)
    .join(' | ');
}

describe('s.m() with s: a dotted type name', () => {
  it.each([
    ['Own.I', [], '`src/use.ts`/Own/I#m().'],
    ['T.I', [HEAD.T], '`src/lib.ts`/T/I#m().'],
    ['X.I', [HEAD.X], '`src/lib.ts`/T/I#m().'],
    ['Through.I', [HEAD.Through], '`src/lib.ts`/T/I#m().'],
    ['ns.T.I', [HEAD.ns], '`src/lib.ts`/T/I#m().'],
    ['V.Q', [HEAD.V], '`src/lib.ts`/V/Q#m().'],
    ['ns.V.Q', [HEAD.ns], '`src/lib.ts`/V/Q#m().'],
  ])('%s', async (receiverType, imports, target) => {
    expect(await answer({ nameParts: ['s', 'm'], receiverType }, imports)).toBe(
      `resolved ${target} 0.8`,
    );
  });

  it.each([
    ['T.Kept, which T does not export', 'T.Kept', [HEAD.T]],
    ['T.Missing', 'T.Missing', [HEAD.T]],
    ['V.f, a function', 'V.f', [HEAD.V]],
    ['V.T.I, with a V that has no T', 'V.T.I', [HEAD.V]],
    ['T.I of two imports of T', 'T.I', [HEAD.T, HEAD.T]],
    ['T.I that nothing imports', 'T.I', []],
  ])('not read: %s', async (_what, receiverType, imports) => {
    expect(await answer({ nameParts: ['s', 'm'], receiverType }, imports)).toBe(
      'unresolved receiver-unknown 0',
    );
  });
});

describe('a name of the namespace itself', () => {
  it('a call of what it holds is that, at 0.9; of a type in one of types alone it is unknown', async () => {
    expect(await answer({ nameParts: ['V', 'f'] }, [HEAD.V])).toBe(
      'resolved `src/lib.ts`/V/f(). 0.9',
    );
    expect(await answer({ nameParts: ['T', 'I'] }, [HEAD.T])).toBe('unresolved receiver-unknown 0');
  });

  it('an import of one of types alone says why it has no target, a re-export too', async () => {
    const site = { kind: 'import', nameParts: ['T'] } as const;
    expect(await answer({ ...site, importBinding: HEAD.T }, [HEAD.T])).toBe(
      'unresolved type-only-namespace 0',
    );
    expect(await answer({ ...site, importBinding: HEAD.Through }, [HEAD.Through])).toBe(
      'unresolved type-only-namespace 0',
    );
    expect(await answer({ ...site, importBinding: HEAD.V }, [HEAD.V])).toBe(
      'resolved `src/lib.ts`/V. 0.6',
    );
  });
});
