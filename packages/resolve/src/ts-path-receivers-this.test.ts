// TsPathResolver on the `this` forms of BMO-229 R1i + R1h (controller decision 420, amending 334
// and 409). Every expected answer is worked out by hand from decision 420's rule text and rules 5a
// and 5b of ts-path.ts's class doc (with decision 419's inherited walk), over a hand-built
// DefinitionLookup; none is read from running code.
// - Rule 5a: a `this.N()` site carrying `thisMethod` resolves to it in the site's file when
//   `hasSymbol` holds: confidence 0.8 with `thisMethodOpen` (an overridable method or a class field:
//   a declaration, not a body certain to run), 0.9 without (334's final private/`#` method).
// - (b): `this.N()` carrying receiverType C (the enclosing class) and no receiverPath: rule 5b finds
//   C in the site's file, C declares no N, so the nearest base declaration answers, its target file
//   the base's, 0.8; every 419 refusal holds (accessor, static, a base not found, an incomplete
//   entry), and an external base is never B1's external-root.
// - (d) R1h: `this.P.N()` carrying receiverType C and receiverPath [P]: the path step finds P on C's
//   nearest base, reads P's type in that base's file (decision 394), and N on it answers.
//
// Files: src/z.ts (the sites' file) declares Z..Z6 and S..S5, importing X..X4 from ./x, the
// EventEmitter of `events` (a Node built-in: FIND is EXTERNAL) and Base, Base2, Base3, Mid from
// ./base; src/base.ts imports Client and Special from ./client.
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
import type { TsProjectConfig } from './ts-project';

const Z_TS = 'src/z.ts';
const X_TS = 'src/x.ts';
const BASE_TS = 'src/base.ts';
const CLIENT_TS = 'src/client.ts';

const named = (module: string, local: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
  imported: local,
});

interface FileSpec {
  readonly types: readonly string[];
  readonly imports: readonly ImportBindingRef[];
}
const FILES: Readonly<Record<string, FileSpec>> = {
  [Z_TS]: {
    types: ['Z', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'S', 'S2', 'S3', 'S4', 'S5'],
    imports: [
      ...['X', 'X2', 'X3', 'X4'].map((n) => named('./x', n)),
      named('events', 'EventEmitter'),
      ...['Base', 'Base2', 'Base3', 'Mid'].map((n) => named('./base', n)),
    ],
  },
  [X_TS]: { types: ['X', 'X2', 'X3', 'X4'], imports: [] },
  [BASE_TS]: {
    types: ['Base', 'Base2', 'Base3', 'Mid'],
    imports: [named('./client', 'Client'), named('./client', 'Special')],
  },
  [CLIENT_TS]: { types: ['Client', 'Special'], imports: [] },
};

const typeFqn = (file: string, name: string): string => `\`${file}\`/${name}#`;

const member = (
  file: string,
  owner: string,
  name: string,
  extra: Partial<LookupTypeMember> & { readonly noSymbol?: true },
): readonly [string, readonly LookupTypeMember[]] => {
  const { noSymbol, ...rest } = extra;
  const kind = rest.kind ?? 'method';
  const fqn = `${typeFqn(file, owner)}${name}${kind === 'method' ? '().' : '.'}`;
  return [
    `${typeFqn(file, owner)}\0${name}`,
    [
      {
        name,
        kind,
        static: false,
        ...(noSymbol === true ? {} : { fqn }),
        filePath: wsPath(file),
        ...rest,
      },
    ],
  ];
};

const MEMBERS = new Map<string, readonly LookupTypeMember[]>([
  member(X_TS, 'X', 'm', {}),
  member(X_TS, 'X2', 'm', { kind: 'property' }),
  member(X_TS, 'X3', 'm', { kind: 'accessor' }),
  member(X_TS, 'X4', 'm', { static: true }),
  member(BASE_TS, 'Base', 'client', { kind: 'property', noSymbol: true, type: 'Client' }),
  member(BASE_TS, 'Base2', 'client', { kind: 'property', noSymbol: true }),
  member(BASE_TS, 'Base3', 'client', {
    kind: 'property',
    noSymbol: true,
    type: 'Client',
    nullable: true,
  }),
  member(BASE_TS, 'Mid', 'client', { kind: 'property', type: 'Special' }),
  member(CLIENT_TS, 'Client', 'get', {}),
  member(CLIENT_TS, 'Special', 'get', {}),
]);

const entry = (bases: readonly string[], complete = true): LookupTypeBases => ({
  filePath: wsPath(Z_TS),
  bases,
  complete,
});
const BASES = new Map<string, readonly LookupTypeBases[]>([
  [typeFqn(Z_TS, 'Z'), [entry(['X'])]],
  [typeFqn(Z_TS, 'Z2'), [entry(['X2'])]],
  [typeFqn(Z_TS, 'Z3'), [entry(['X3'])]],
  [typeFqn(Z_TS, 'Z4'), [entry(['X4'])]],
  [typeFqn(Z_TS, 'Z5'), [entry(['EventEmitter'])]],
  [typeFqn(Z_TS, 'Z6'), [entry([], false)]],
  [typeFqn(Z_TS, 'S'), [entry(['Base'])]],
  [typeFqn(Z_TS, 'S2'), [entry(['Base2'])]],
  [typeFqn(Z_TS, 'S3'), [entry(['Base3'])]],
  [typeFqn(Z_TS, 'S4'), [entry(['Mid'])]],
  [typeFqn(Z_TS, 'S5'), [entry(['Base'])]],
  [typeFqn(BASE_TS, 'Mid'), [{ filePath: wsPath(BASE_TS), bases: ['Base'], complete: true }]],
]);

const fqnsOf = (f: string, n: string): string[] =>
  (FILES[f]?.types.includes(n) ?? false) ? [typeFqn(f, n)] : [];

/** Every symbol exists, except the ones a row names as missing. */
const lookupWith = (missing: ReadonlySet<string> = new Set()): DefinitionLookup => ({
  symbolAt: () => undefined,
  symbolNamed: (f, n) => fqnsOf(f, n)[0],
  hasSymbol: (fqn) => !missing.has(fqn),
  isIndexed: (f) => Object.hasOwn(FILES, f),
  importBindings: (f) => FILES[f]?.imports ?? [],
  dunderAll: () => undefined,
  moduleExports: (f) => {
    const spec = FILES[f];
    if (spec === undefined) return undefined;
    return { entries: spec.types.map((n) => ({ name: n, local: n })), complete: true };
  },
  definerExported: (f, n) => (fqnsOf(f, n).length > 0 ? true : undefined),
  symbolsNamed: (f, n) => fqnsOf(f, n),
  typeMembers: (t, n) => MEMBERS.get(`${t}\0${n}`) ?? [],
  declaredReturns: () => [],
  typeBases: (t) => BASES.get(t) ?? [],
});

const PROJECT: TsProjectConfig = {
  tsconfigs: new Map(),
  packageJsons: new Map(),
  workspacePackages: new Map(),
};

type Extra = Partial<
  Pick<
    RefSite,
    'thisMethod' | 'thisMethodOpen' | 'receiverType' | 'receiverPath' | 'receiverMemberTested'
  >
>;

function site(dotted: string, row: number, extra: Extra): RefSite {
  return {
    id: `file:${Z_TS}:CALL:Z.c:${String(row)}#0`,
    nodeId: `file:${Z_TS}:CALL:Z.c:${String(row)}`,
    filePath: wsPath(Z_TS),
    kind: 'call',
    scope: `file:${Z_TS}:METHOD:Z.c`,
    position: { row, column: 4 },
    nameParts: dotted.split('.'),
    ...extra,
  };
}

async function answers(
  rows: readonly (readonly [string, Extra])[],
  definitions = lookupWith(),
): Promise<string[]> {
  const r = new TsPathResolver({ tsProject: PROJECT });
  await r.open({ rootPath: '/ws', definitions });
  const sites = rows.map(([dotted, extra], i) => site(dotted, i, extra));
  return (await r.resolve(wsPath(Z_TS), sites)).resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)}`,
  );
}

const RU = 'unresolved receiver-unknown - - 0';
const at = (file: string, fqn: string, confidence: number): string =>
  `resolved - ${fqn} ${file} ${String(confidence)}`;

const PUB = `${typeFqn(Z_TS, 'Z')}pub().`;
const PRIV = `${typeFqn(Z_TS, 'Z')}priv().`;
const FIELD = `${typeFqn(Z_TS, 'Z')}h.`;

describe('TsPathResolver rule 5a: thisMethodOpen answers at 0.8 (BMO-229 R1i, decision 420)', () => {
  it('open method 0.8, final method 0.9, a missing symbol receiver-unknown, an open field 0.8', async () => {
    expect(
      await answers(
        [
          ['this.pub', { thisMethod: PUB, thisMethodOpen: true }],
          ['this.priv', { thisMethod: PRIV }],
          ['this.gone', { thisMethod: `${typeFqn(Z_TS, 'Z')}gone().`, thisMethodOpen: true }],
          ['this.h', { thisMethod: FIELD, thisMethodOpen: true }],
        ],
        lookupWith(new Set([`${typeFqn(Z_TS, 'Z')}gone().`])),
      ),
    ).toEqual([at(Z_TS, PUB, 0.8), at(Z_TS, PRIV, 0.9), RU, at(Z_TS, FIELD, 0.8)]);
  });

  it('a this.N() site with neither thisMethod nor receiverType stays receiver-unknown', async () => {
    expect(await answers([['this.pub', {}]])).toEqual([RU]);
  });
});

describe("TsPathResolver rule 5b: inherited this.m() (R1i (b)) through decision 419's walk", () => {
  it('the nearest base answers in its own file; every 419 refusal holds', async () => {
    expect(
      await answers([
        ['this.m', { receiverType: 'Z' }],
        ['this.m', { receiverType: 'Z2' }],
        ['this.m', { receiverType: 'Z3' }],
        ['this.m', { receiverType: 'Z4' }],
        ['this.m', { receiverType: 'Z5' }],
        ['this.m', { receiverType: 'Z6' }],
      ]),
    ).toEqual([
      at(X_TS, `${typeFqn(X_TS, 'X')}m().`, 0.8),
      at(X_TS, `${typeFqn(X_TS, 'X2')}m.`, 0.8),
      RU,
      RU,
      RU,
      RU,
    ]);
  });
});

describe("TsPathResolver rule 5b's path step: inherited this.P.m() (R1h, (d))", () => {
  it('P on the nearest base, its type read in that base file (394); refusals', async () => {
    const CLIENT_GET = `${typeFqn(CLIENT_TS, 'Client')}get().`;
    expect(
      await answers([
        ['this.client.get', { receiverType: 'S', receiverPath: ['client'] }],
        ['this.client.get', { receiverType: 'S2', receiverPath: ['client'] }],
        ['this.client.get', { receiverType: 'S3', receiverPath: ['client'] }],
        ['this.client.get', { receiverType: 'S3', receiverPath: ['client?'] }],
        ['this.client.get', { receiverType: 'S4', receiverPath: ['client'] }],
        [
          'this.client.get',
          { receiverType: 'S5', receiverPath: ['client'], receiverMemberTested: true },
        ],
      ]),
    ).toEqual([
      at(CLIENT_TS, CLIENT_GET, 0.8),
      RU,
      RU,
      at(CLIENT_TS, CLIENT_GET, 0.8),
      at(CLIENT_TS, `${typeFqn(CLIENT_TS, 'Special')}get().`, 0.8),
      RU,
    ]);
  });
});
