// TsPathResolver rules 5b and 5d answer inherited members (BMO-229 R1f, controller decision 419).
// Every expected answer is worked out by hand from the R1f rule (C-RESOLVE, decision 419) and tsc's
// getSymbolAtLocation semantics, over a hand-built DefinitionLookup; none is read from running code.
// Row `then-catch` follows decision 529 (amending 418): Promise#then returns Promise, so `catch` on
// its result is BUILTIN.
//
// The rule: when the declared type D (rule 5b's, or a receiverPath step's) declares no member N, walk
// D's `typeBases` entries: each base name is read in the file of the ENTRY that lists it (decision
// 394) with rule 5b's findDeclared, and the nearest declaration answers. The target's filePath is the
// declaring base's file (the member entry's), not D's. Refused (`receiver-unknown`): any entry
// incomplete, any base not found (external, built-in, two meanings), a cycle, a lookup more than 5
// base hops deep (per lookup, not shared with path steps), and bases answering more than one distinct
// member fqn (a diamond with one fqn resolves). Merged declarations union their bases. The nearest
// declaration wins, so an own accessor or override stops the walk; a static or fqn-less entry that
// answers is refused by the existing member rule. Inherited `this.m()` stays out (decision 334), and a
// type whose base is an external class never becomes B1's external-root.
//
// Files: src/base.ts declares Base and the hop chains; src/alt.ts declares another Base; src/types.ts
// imports src/base.ts's Base and declares the subtypes; src/other.ts imports src/alt.ts's Base and
// holds Two's typeBases entry (an augmentation's), so Two's base is alt's Base, never the Base of
// Two's own file. src/api/** is a service client: BaseResource extends ListResource in
// src/api/core/base.ts, reached by UserService through the src/api/core/index.ts `export *`
// barrel; ServiceApi (extending ApiBase) holds the services; HandlerContext holds `api`.
// src/use.ts, the sites' file, imports the roots. `pkg` and `zod` are npm names FIND answers
// EXTERNAL. Dup (src/types.ts) and Dup2 (src/base.ts, imported) are each a type and
// a value of one name: two meanings. HHold's property h and makeH0's return are H0, five base hops
// from H5, so a hop count shared with the path step or the receiverCall hop would refuse them.
// Sabotage survivors (B2): Two2's own entry comes first and its base is read in the second entry's
// file; IDia2's shared ancestor IG declares no m, so sibling bases must not share the visited set;
// PAB's bases PA and PB each answer p with no fqn, which is two meanings, not one.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupDeclaredReturn,
  LookupTypeBases,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';
import type { TsProjectConfig } from './ts-project';

const rows = (raw: string) =>
  raw
    .trim()
    .split('\n')
    .map((l) => l.split(' :: ').map((c) => c.trim()));

const FILE_OF: Readonly<Record<string, string>> = {
  base: 'src/base.ts',
  alt: 'src/alt.ts',
  types: 'src/types.ts',
  other: 'src/other.ts',
  use: 'src/use.ts',
  sb: 'src/api/core/base.ts',
  si: 'src/api/core/index.ts',
  svc: 'src/api/accounts/service.ts',
  api: 'src/api/index.ts',
};
const fileOf = (key: string): string => {
  const file = FILE_OF[key];
  if (file === undefined) throw new Error(`bad file key ${key}`);
  return file;
};
const USE = fileOf('use');

const named = (module: string, local: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
  imported: local,
});
const star = (module: string): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local: '*',
  imported: '*',
  reexport: true,
});

interface FileSpec {
  readonly types?: string;
  readonly defs?: string;
  readonly imports?: readonly ImportBindingRef[];
}

const BASE_TYPES = 'Base Gp H1 H2 H3 H4 H5 K1 K2 K3 K4 K5 K6 Cyc1 Cyc2 Dup2';
const SUB_TYPES =
  'Sub Over AccSub IA IB IC IDia IX IY IConf ExtFirst ExtLast Inc MergeInc Merged IJ ErrSub ZErr StaticSub TPSub Two H0 K0 CycSub Dup Amb2 Amb3 HHold Mid IncDeep Two2 IZ IG IE IF IDia2 PA PB PAB';
const words = (raw: string | undefined): string[] => (raw ?? '').split(' ').filter(Boolean);

const FILES: Readonly<Record<string, FileSpec>> = {
  [fileOf('base')]: { types: BASE_TYPES, defs: 'Dup2' },
  [fileOf('alt')]: { types: 'Base' },
  [fileOf('types')]: {
    types: SUB_TYPES,
    defs: 'makeSub makeH0 Dup',
    imports: [
      ...words('Base Gp H1 K1 Cyc1 Dup2').map((n) => named('./base', n)),
      named('pkg', 'Ext'),
      named('zod', 'ZodError'),
    ],
  },
  [fileOf('other')]: { imports: [named('./alt', 'Base')] },
  [USE]: {
    imports: [
      ...words(`${SUB_TYPES} makeSub makeH0`).map((n) => named('./types', n)),
      named('./api', 'ServiceApi'),
      named('./api', 'HandlerContext'),
    ],
  },
  [fileOf('sb')]: { types: 'ListResource BaseResource' },
  [fileOf('si')]: { imports: [star('./base')] },
  [fileOf('svc')]: {
    types: 'UserService',
    imports: [named('../core', 'BaseResource')],
  },
  [fileOf('api')]: {
    types: 'ApiBase ServiceApi HandlerContext',
    imports: [named('./accounts/service', 'UserService')],
  },
};

const typeFqn = (fileKey: string, typeName: string): string =>
  `\`${fileOf(fileKey)}\`/${typeName}#`;

// owner (file key, type name) :: member :: entry. Tokens: the kind; `static`; `sym` (D#N(). for a
// method, D#N. otherwise); type=. Each entry's filePath is its owner's file.
const MEMBER_ROWS = `
base Base :: m :: method sym
base Base :: st :: method static sym
base Gp :: v :: property sym
base H5 :: deep :: method sym
base K6 :: deep :: method sym
alt Base :: m :: method sym
types Sub :: own :: method sym
types Over :: m :: method sym
types AccSub :: m :: accessor sym
types IC :: m :: method sym
types IX :: m :: method sym
types IY :: m :: method sym
types IJ :: j :: method sym
types Dup :: m :: method sym
base Dup2 :: m :: method sym
types IZ :: m :: method sym
types PA :: p :: property type=Sub
types PB :: p :: property type=Over
types HHold :: h :: property sym type=H0
sb ListResource :: list :: method sym
sb BaseResource :: findOrNull :: method sym
sb BaseResource :: create :: method sym
svc UserService :: pin :: method sym
api ApiBase :: groups :: property sym type=UserService
api ServiceApi :: items :: property sym type=UserService
api ServiceApi :: users :: property sym type=UserService
api HandlerContext :: api :: property sym type=ServiceApi
`;

function memberEntry(fileKey: string, owner: string, name: string, spec: string): LookupTypeMember {
  let entry: LookupTypeMember = {
    name,
    kind: 'property',
    static: false,
    filePath: wsPath(fileOf(fileKey)),
  };
  for (const token of spec.trim().split(' ')) {
    const [key = '', value = ''] = token.split('=');
    if (key === 'method' || key === 'property' || key === 'accessor')
      entry = { ...entry, kind: key };
    else if (key === 'static') entry = { ...entry, static: true };
    else if (key === 'sym')
      entry = { ...entry, fqn: `${owner}${name}${entry.kind === 'method' ? '().' : '.'}` };
    else if (key === 'type') entry = { ...entry, type: value };
    else throw new Error(`bad member token ${token}`);
  }
  return entry;
}

const MEMBERS = new Map(
  rows(MEMBER_ROWS).map(([owner = '', name = '', spec = '']) => {
    const [fileKey = '', typeName = ''] = owner.split(' ');
    const fqn = typeFqn(fileKey, typeName);
    return [`${fqn}\0${name}`, [memberEntry(fileKey, fqn, name, spec)]] as const;
  }),
);

// owner (file key, type name) :: entries, `;`-separated. Each entry: the base names, comma-separated
// (`-` for none), then `incomplete` when complete is false, then `in=<file key>` when the entry is
// held in another file's channel than its owner's.
const BASE_ROWS = `
base H1 :: H2
base H2 :: H3
base H3 :: H4
base H4 :: H5
base K1 :: K2
base K2 :: K3
base K3 :: K4
base K4 :: K5
base K5 :: K6
base Cyc1 :: Cyc2
base Cyc2 :: Cyc1
types Sub :: Base
types Over :: Base
types AccSub :: Base
types IA :: IC
types IB :: IC
types IDia :: IA,IB
types IConf :: IX,IY
types ExtFirst :: Ext,Base
types ExtLast :: Base,Ext
types Inc :: Base incomplete
types MergeInc :: Base ; - incomplete
types Merged :: Base ; IJ
types ErrSub :: Error
types ZErr :: ZodError
types StaticSub :: Base
types TPSub :: Gp
types Two :: Base in=other
types H0 :: H1
types K0 :: K1
types CycSub :: Cyc1
types Amb2 :: Dup
types Amb3 :: Dup2
types Mid :: Base incomplete
types IncDeep :: Mid
sb BaseResource :: ListResource
svc UserService :: BaseResource
api ServiceApi :: ApiBase
types Two2 :: - ; Base in=other
types IG :: IZ
types IE :: IG
types IF :: IG
types IDia2 :: IE,IF
types PAB :: PA,PB
`;

function basesEntry(fileKey: string, spec: string): LookupTypeBases {
  const [names = '-', ...flags] = spec.trim().split(' ');
  let filePath = wsPath(fileOf(fileKey));
  let complete = true;
  for (const flag of flags) {
    if (flag === 'incomplete') complete = false;
    else if (flag.startsWith('in=')) filePath = wsPath(fileOf(flag.slice(3)));
    else throw new Error(`bad bases flag ${flag}`);
  }
  return { filePath, bases: names === '-' ? [] : names.split(','), complete };
}

const BASES = new Map(
  rows(BASE_ROWS).map(([owner = '', specs = '']) => {
    const [fileKey = '', typeName = ''] = owner.split(' ');
    const entries = specs.split(';').map((spec) => basesEntry(fileKey, spec));
    return [typeFqn(fileKey, typeName), entries] as const;
  }),
);

const MAKE_SUB = '`src/types.ts`/makeSub().';
const MAKE_H0 = '`src/types.ts`/makeH0().';
const RES_GET = `${typeFqn('sb', 'BaseResource')}findOrNull().`;
const RES_LIST = `${typeFqn('sb', 'ListResource')}list().`;
const RETURNS: Readonly<Record<string, LookupDeclaredReturn[]>> = {
  [MAKE_SUB]: [{ filePath: wsPath(fileOf('types')), returnType: 'Sub' }],
  [MAKE_H0]: [{ filePath: wsPath(fileOf('types')), returnType: 'H0' }],
  [RES_GET]: [{ filePath: wsPath(fileOf('sb')), returnType: 'Promise' }],
  [RES_LIST]: [{ filePath: wsPath(fileOf('sb')), returnType: 'Promise' }],
};

const fqnsOf = (f: string, n: string): string[] => [
  ...(words(FILES[f]?.types).includes(n) ? [`\`${f}\`/${n}#`] : []),
  ...(words(FILES[f]?.defs).includes(n) ? [`\`${f}\`/${n}().`] : []),
];

// The lookup with no typeBases member: the answers before R1f.
const NO_BASES: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: (f, n) => fqnsOf(f, n)[0],
  hasSymbol: () => true,
  isIndexed: (f) => Object.hasOwn(FILES, f),
  importBindings: (f) => FILES[f]?.imports ?? [],
  dunderAll: () => undefined,
  moduleExports: (f) => {
    const spec = FILES[f];
    if (spec === undefined) return undefined;
    const names = [...words(spec.types), ...words(spec.defs)];
    return { entries: names.map((n) => ({ name: n, local: n })), complete: true };
  },
  definerExported: (f, n) => (fqnsOf(f, n).length > 0 ? true : undefined),
  symbolsNamed: (f, n) => fqnsOf(f, n),
  typeMembers: (t, n) => MEMBERS.get(`${t}\0${n}`) ?? [],
  declaredReturns: (fqn) => RETURNS[fqn] ?? [],
};

const LOOKUP: DefinitionLookup = { ...NO_BASES, typeBases: (t) => BASES.get(t) ?? [] };

const PROJECT: TsProjectConfig = {
  tsconfigs: new Map(),
  packageJsons: new Map(),
  workspacePackages: new Map(),
};

type Extra = Partial<
  Pick<RefSite, 'receiverType' | 'receiverPath' | 'receiverCall' | 'computedReceiver'>
>;

const siteIdAt = (row: number): string => {
  if (row < 0) throw new Error('receiverCall names no row of its topic');
  return `file:${USE}:CALL:f:${String(row)}#0`;
};

/** t=receiverType, p=receiverPath (comma-separated), c=<row id> receiverCall, computed. */
function extraOf(spec: string, idOf: (ref: string) => string): Extra {
  let extra: Extra = {};
  for (const token of spec === '-' ? [] : spec.split(' ')) {
    const [key = '', value = ''] = token.split('=');
    if (key === 't') extra = { ...extra, receiverType: value };
    else if (key === 'p') extra = { ...extra, receiverPath: value.split(',') };
    else if (key === 'c') extra = { ...extra, receiverCall: idOf(value) };
    else if (key === 'computed') extra = { ...extra, computedReceiver: true };
    else throw new Error(`bad extra ${token}`);
  }
  return extra;
}

function makeSite(dotted: string, row: number, extra: Extra): RefSite {
  return {
    id: siteIdAt(row),
    nodeId: `file:${USE}:CALL:f:${String(row)}`,
    filePath: wsPath(USE),
    kind: 'call',
    scope: '$root',
    position: { row, column: 2 },
    nameParts: dotted.split('.'),
    ...extra,
  };
}

async function run(sites: RefSite[], definitions: DefinitionLookup): Promise<string[]> {
  const r = new TsPathResolver({ tsProject: PROJECT });
  await r.open({ rootPath: '/ws', definitions });
  return (await r.resolve(wsPath(USE), sites)).resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)} ${x.resolvedBy}`,
  );
}

const at = (fileKey: string, fqn: string, confidence = 0.8): string =>
  `resolved - ${fqn} ${fileOf(fileKey)} ${String(confidence)} ts-path`;
const WANT: Readonly<Record<string, string>> = {
  BASE_M: at('base', `${typeFqn('base', 'Base')}m().`),
  ALT_M: at('alt', `${typeFqn('alt', 'Base')}m().`),
  SUB_OWN: at('types', `${typeFqn('types', 'Sub')}own().`),
  OVER_M: at('types', `${typeFqn('types', 'Over')}m().`),
  IC_M: at('types', `${typeFqn('types', 'IC')}m().`),
  IJ_J: at('types', `${typeFqn('types', 'IJ')}j().`),
  IZ_M: at('types', `${typeFqn('types', 'IZ')}m().`),
  H5_DEEP: at('base', `${typeFqn('base', 'H5')}deep().`),
  RES_CREATE: at('sb', `${typeFqn('sb', 'BaseResource')}create().`),
  RES_GET: at('sb', RES_GET),
  RES_LIST: at('sb', RES_LIST),
  SVC_PIN: at('svc', `${typeFqn('svc', 'UserService')}pin().`),
  MAKE_SUB: at('types', MAKE_SUB),
  MAKE_H0: at('types', MAKE_H0),
  BUILTIN: 'external builtin - - 0.6 ts-path',
  RECV: 'unresolved receiver-unknown - - 0 ts-path',
};

// topic :: row id :: dotted name parts :: carrier (extraOf; `-` none) :: answer (WANT). A topic is
// one batch from src/use.ts, each row a site at its row number in the topic.
const SITE_ROWS = rows(`
resolve :: one-hop :: s.m :: t=Sub :: BASE_M
resolve :: own :: s.own :: t=Sub :: SUB_OWN
resolve :: override :: o.m :: t=Over :: OVER_M
resolve :: diamond :: d.m :: t=IDia :: IC_M
resolve :: five-hops :: h.deep :: t=H0 :: H5_DEEP
resolve :: five-hops-after-path-step :: x.h.deep :: t=HHold p=h :: H5_DEEP
resolve :: merged-first :: x.m :: t=Merged :: BASE_M
resolve :: merged-second :: x.j :: t=Merged :: IJ_J
resolve :: entry-file :: w.m :: t=Two :: ALT_M
resolve :: entry-file-second :: w.m :: t=Two2 :: ALT_M
resolve :: diamond-deep :: d.m :: t=IDia2 :: IZ_M
api :: create :: api.items.create :: t=ServiceApi p=items :: RES_CREATE
api :: list-two-hops :: api.items.list :: t=ServiceApi p=items :: RES_LIST
api :: own :: api.items.pin :: t=ServiceApi p=items :: SVC_PIN
api :: inherited-step :: api.groups.create :: t=ServiceApi p=groups :: RES_CREATE
api :: handler-context :: api.items.findOrNull :: t=HandlerContext p=api,items :: RES_GET
api :: get :: api.items.findOrNull :: t=ServiceApi p=items :: RES_GET
api :: get-catch :: catch :: c=get computed :: BUILTIN
api :: users-list :: api.users.list :: t=ServiceApi p=users :: RES_LIST
api :: then :: then :: c=users-list computed :: BUILTIN
api :: then-catch :: catch :: c=then computed :: BUILTIN
call :: mk :: makeSub :: - :: MAKE_SUB
call :: m :: m :: c=mk computed :: BASE_M
call :: own :: own :: c=mk computed :: SUB_OWN
call :: mk0 :: makeH0 :: - :: MAKE_H0
call :: five-hops-after-call-hop :: deep :: c=mk0 computed :: H5_DEEP
refuse :: own-accessor :: a.m :: t=AccSub :: RECV
refuse :: two-fqns :: c.m :: t=IConf :: RECV
refuse :: external-first :: e.m :: t=ExtFirst :: RECV
refuse :: external-last :: e.m :: t=ExtLast :: RECV
refuse :: incomplete :: i.m :: t=Inc :: RECV
refuse :: incomplete-at-depth-one :: i.m :: t=IncDeep :: RECV
refuse :: two-meanings :: a.m :: t=Amb2 :: RECV
refuse :: two-meanings-imported :: a.m :: t=Amb3 :: RECV
refuse :: merged-incomplete :: i.m :: t=MergeInc :: RECV
refuse :: cycle :: c.m :: t=CycSub :: RECV
refuse :: six-hops :: k.deep :: t=K0 :: RECV
refuse :: type-parameter-property :: t.v.run :: t=TPSub p=v :: RECV
refuse :: static :: s.st :: t=StaticSub :: RECV
refuse :: builtin-base :: e.foo :: t=ErrSub :: RECV
refuse :: builtin-base-member :: e.toString :: t=ErrSub :: RECV
refuse :: no-member :: s.nope :: t=Sub :: RECV
refuse :: fqnless-two :: x.p.m :: t=PAB p=p :: RECV
b1 :: external-base :: e.format :: t=ZErr :: RECV
b1 :: external-base-path :: e.issues.map :: t=ZErr p=issues :: RECV
b1 :: public-this :: this.list :: - :: RECV
`);

const TOPICS = [...new Set(SITE_ROWS.map(([topic = '']) => topic))];

async function answersOf(topic: string, definitions: DefinitionLookup) {
  const topicRows = SITE_ROWS.filter(([t]) => t === topic);
  const ids = topicRows.map(([, id = '']) => id);
  const sites = topicRows.map(([, , dotted = '', extra = ''], row) =>
    makeSite(
      dotted,
      row,
      extraOf(extra, (ref) => siteIdAt(ids.indexOf(ref))),
    ),
  );
  const got = await run(sites, definitions);
  return {
    got: topicRows.map(([, id = ''], i) => `${id}: ${got[i] ?? 'no answer'}`),
    want: topicRows.map(
      ([, id = '', , , want = '']) => `${id}: ${WANT[want] ?? `bad key ${want}`}`,
    ),
  };
}

describe('TsPathResolver rules 5b and 5d: inherited members (BMO-229 R1f)', () => {
  it.each(TOPICS)('%s', async (topic) => {
    const { got, want } = await answersOf(topic, LOOKUP);
    expect(got).toEqual(want);
  });

  // A lookup without typeBases answers as before R1f: the inherited member is receiver-unknown,
  // and a member the type declares itself still resolves.
  it('a lookup without typeBases is unchanged', async () => {
    const r = new TsPathResolver({ tsProject: PROJECT });
    await r.open({ rootPath: '/ws', definitions: NO_BASES });
    const got = (
      await r.resolve(wsPath(USE), [
        makeSite('s.m', 0, { receiverType: 'Sub' }),
        makeSite('s.own', 1, { receiverType: 'Sub' }),
        makeSite('api.items.create', 2, {
          receiverType: 'ServiceApi',
          receiverPath: ['items'],
        }),
      ])
    ).resolutions.map((x) => `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'}`);
    expect(got).toEqual([
      'unresolved receiver-unknown -',
      `resolved - ${typeFqn('types', 'Sub')}own().`,
      'unresolved receiver-unknown -',
    ]);
  });
});
