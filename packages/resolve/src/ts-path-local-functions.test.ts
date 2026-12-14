// TsPathResolver REFERENCE rule 4 on `RefSite.localFunction` (BMO-245, controller decisions 464 and
// 465). Every expected answer is the class doc's rule 4 (as amended) and rules 1, 3 and 6 applied by
// hand to a hand-built DefinitionLookup that records every read; none is read from running code.
// - A `call` site carrying `boundLocally`, one name part and `localFunction` L is resolved, target
//   { fqn: L, filePath: the site's file }, confidence 0.9, when hasSymbol(L); otherwise rule 4 answers
//   as before (no-definition, one part). A classic script answers it too (a nested binding is no
//   global, so rule 6's classic-script refusal does not apply).
// - The carrier is read on that site alone: a site without boundLocally goes to rule 6, a two-part
//   site is receiver-unknown, a `base` site no-definition, a computedReceiver site rule 1's
//   receiver-unknown, `super` rule 3's.
// - C-RESOLVE INV-1 (one answer per site, same order and ids), INV-13 (a target's fqn satisfies
//   hasSymbol), INV-14 (an inspected site is never no-resolver) and INV-27 (rule 4's answer reads the
//   lookup only through hasSymbol(L)).
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type { DefinitionLookup, RefSite, Resolution } from './contract';
import { TsPathResolver } from './ts-path';

const M_TS = 'src/m.ts';
const C_TSX = 'src/c.tsx';
const S_JS = 'src/s.js';
const X_JSX = 'src/x.jsx';
const E_MJS = 'src/e.mjs';
const K_CJS = 'src/k.cjs';
const N_MTS = 'src/n.mts';

/** A nested function's SYMBOL fqn in `file` (decision 399's form). */
const nested = (file: string, path: string): string => `\`${file}\`/${path}`;
/** A module-level function's SYMBOL fqn in `file`. */
const top = (file: string, name: string): string => `\`${file}\`/${name}().`;

interface Marks {
  readonly kind?: 'call' | 'base';
  readonly boundLocally?: true;
  readonly computedReceiver?: true;
  readonly localFunction?: string;
}

/** Site n of `file`, its name parts `dotted` split at `.`. */
function site(file: string, n: number, dotted: string, marks: Marks): RefSite {
  const { kind = 'call', ...rest } = marks;
  const nodeId =
    kind === 'call'
      ? `file:${file}:CALL:outer:${String(n)}`
      : `file:${file}:TYPE_DECL:C${String(n)}`;
  return {
    id: kind === 'call' ? nodeId : `${nodeId}#base0`,
    nodeId,
    filePath: wsPath(file),
    kind,
    scope: kind === 'call' ? `file:${file}:METHOD:outer` : '$root',
    position: { row: n, column: 4 },
    nameParts: dotted.split('.'),
    ...rest,
  };
}

/**
 * Every fqn in `symbols` exists (hasSymbol); `own` maps a file to its module-level definers (name ->
 * fqn), read by symbolNamed and symbolsNamed; nothing imports or exports. Each read is recorded as
 * `member arg1 arg2`.
 */
function recording(
  symbols: ReadonlySet<string>,
  own: Readonly<Record<string, Readonly<Record<string, string>>>> = {},
): { readonly lookup: DefinitionLookup; readonly reads: string[] } {
  const reads: string[] = [];
  const log = (...words: readonly (string | number)[]): void => {
    reads.push(words.map(String).join(' '));
  };
  const definer = (f: string, n: string): string | undefined => own[f]?.[n];
  const lookup: DefinitionLookup = {
    symbolAt: (f, r, c) => (log('symbolAt', f, r, c), undefined),
    symbolNamed: (f, n) => (log('symbolNamed', f, n), definer(f, n)),
    hasSymbol: (fqn) => (log('hasSymbol', fqn), symbols.has(fqn)),
    isIndexed: (f) => (log('isIndexed', f), true),
    importBindings: (f) => (log('importBindings', f), []),
    dunderAll: (f) => (log('dunderAll', f), undefined),
    moduleExports: (f) => (log('moduleExports', f), undefined),
    definerExported: (f, n) => (log('definerExported', f, n), undefined),
    symbolsNamed: (f, n) => {
      log('symbolsNamed', f, n);
      const d = definer(f, n);
      return d === undefined ? [] : [d];
    },
    typeMembers: (t, n) => (log('typeMembers', t, n), []),
    declaredReturns: (fqn) => (log('declaredReturns', fqn), []),
    typeBases: (t) => (log('typeBases', t), []),
  };
  return { lookup, reads };
}

const show = (r: Resolution): string =>
  `${r.refId.slice(r.refId.lastIndexOf(':') + 1)} ${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${r.target?.filePath ?? '-'} ${String(r.confidence)}`;

async function answer(
  file: string,
  sites: readonly RefSite[],
  lookup: DefinitionLookup,
): Promise<readonly Resolution[]> {
  const r = new TsPathResolver({});
  await r.open({ rootPath: '/ws', definitions: lookup });
  return (await r.resolve(wsPath(file), sites)).resolutions;
}

const BL = { boundLocally: true } as const;

describe('TsPathResolver rule 4: localFunction resolves in its own file (BMO-245, decisions 464, 465)', () => {
  it('resolved to L at 0.9 in TypeScript, TSX, and every JavaScript form, a classic script included', async () => {
    const files = [M_TS, C_TSX, S_JS, X_JSX, E_MJS, K_CJS, N_MTS];
    const want: string[] = [];
    const got: string[] = [];
    for (const file of files) {
      const L = nested(file, 'outer().f().');
      const { lookup } = recording(new Set([L]));
      const out = await answer(file, [site(file, 0, 'f', { ...BL, localFunction: L })], lookup);
      got.push(...out.map(show));
      want.push(`0 resolved - ${L} ${file} 0.9`);
    }
    expect(got).toEqual(want);
  });

  it('a nested fqn of any depth or owner is the target as carried', async () => {
    const deep = nested(M_TS, 'C#m().inner().f().');
    const arrow = nested(M_TS, 'top().g().');
    const { lookup } = recording(new Set([deep, arrow]));
    const out = await answer(
      M_TS,
      [
        site(M_TS, 0, 'f', { ...BL, localFunction: deep }),
        site(M_TS, 1, 'g', { ...BL, localFunction: arrow }),
      ],
      lookup,
    );
    expect(out.map(show)).toEqual([
      `0 resolved - ${deep} ${M_TS} 0.9`,
      `1 resolved - ${arrow} ${M_TS} 0.9`,
    ]);
  });

  it('hasSymbol(L) false: no-definition as before, never a target (INV-13), never no-resolver (INV-14)', async () => {
    const L = nested(M_TS, 'outer().f().');
    const { lookup } = recording(new Set());
    const out = await answer(M_TS, [site(M_TS, 0, 'f', { ...BL, localFunction: L })], lookup);
    expect(out.map(show)).toEqual(['0 unresolved no-definition - - 0']);
    expect(out[0]?.target).toBeUndefined();
  });

  it('the answer reads the lookup only through hasSymbol(L) (INV-27): no classic-script or definer read', async () => {
    const L1 = nested(S_JS, 'outer().f().');
    const L2 = nested(S_JS, 'outer().g().');
    const { lookup, reads } = recording(new Set([L1]));
    await answer(
      S_JS,
      [
        site(S_JS, 0, 'f', { ...BL, localFunction: L1 }),
        site(S_JS, 1, 'g', { ...BL, localFunction: L2 }),
      ],
      lookup,
    );
    expect([...new Set(reads)].toSorted()).toEqual([`hasSymbol ${L1}`, `hasSymbol ${L2}`]);
  });
});

describe('TsPathResolver rule 4: the carrier is read on a boundLocally one-name call alone', () => {
  const L = nested(M_TS, 'outer().f().');
  const FILE_F = top(M_TS, 'f');

  it('without boundLocally rule 6 answers (the file defines f); two parts, base, computedReceiver and super keep their rules', async () => {
    const { lookup } = recording(new Set([L, FILE_F]), { [M_TS]: { f: FILE_F } });
    const sites = [
      site(M_TS, 0, 'f', { localFunction: L }),
      site(M_TS, 1, 'f.call', { ...BL, localFunction: L }),
      site(M_TS, 2, 'f', { ...BL, kind: 'base', localFunction: L }),
      site(M_TS, 3, 'f', { ...BL, computedReceiver: true, localFunction: L }),
      site(M_TS, 4, 'super', { ...BL, localFunction: L }),
      site(M_TS, 5, 'f', BL),
    ];
    const out = await answer(M_TS, sites, lookup);
    expect(out.map(show)).toEqual([
      `0 resolved - ${FILE_F} ${M_TS} 0.9`,
      '1 unresolved receiver-unknown - - 0',
      'C2#base0 unresolved no-definition - - 0',
      '3 unresolved receiver-unknown - - 0',
      '4 unresolved receiver-unknown - - 0',
      '5 unresolved no-definition - - 0',
    ]);
  });

  it('one answer per site, in order, with its id, among mixed sites (INV-1)', async () => {
    const G = nested(M_TS, 'outer().g().');
    const { lookup } = recording(new Set([L, G]));
    const sites = [
      site(M_TS, 0, 'g', { ...BL, localFunction: G }),
      site(M_TS, 1, 'h', BL),
      site(M_TS, 2, 'f', { ...BL, localFunction: L }),
      site(M_TS, 3, 'f', { ...BL, localFunction: nested(M_TS, 'outer().gone().') }),
    ];
    const out = await answer(M_TS, sites, lookup);
    expect(out.map((r) => r.refId)).toEqual(sites.map((s) => s.id));
    expect(out.map(show)).toEqual([
      `0 resolved - ${G} ${M_TS} 0.9`,
      '1 unresolved no-definition - - 0',
      `2 resolved - ${L} ${M_TS} 0.9`,
      '3 unresolved no-definition - - 0',
    ]);
  });
});
