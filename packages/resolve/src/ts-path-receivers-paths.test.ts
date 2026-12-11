// TsPathResolver rules 5b and 5d read RefSite.receiverPath (BMO-229 R1d, decisions 394, 411, 414).
// Every expected answer is worked out by hand from the sprint's resolver rule (the walk through
// typeMembers, each member's type read in that entry's filePath, a built-in only at the end, the
// shared 5-hop limit) and the 9G Gherkin, over a hand-built DefinitionLookup.
//
// src/types.ts declares the walked types; src/other.ts declares its own Store and Pair and imports
// types.ts's Store as TheStore; src/use.ts, the sites' file, imports the roots and declares decoy
// Store, Io, Map and Pair types that a walk reading the site's file instead of the entry's would find.
// Opts's far and alias entries are held in src/other.ts's channel: a walk reading the owner's file
// instead finds types.ts's Store for far and no TheStore for alias.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupDeclaredReturn,
  LookupTypeBuiltin,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

type FileSpec = { defs?: string; types?: string; exports?: string; imports?: ImportBindingRef[] };
type Extra = Partial<
  Pick<
    RefSite,
    | 'receiverType'
    | 'receiverPath'
    | 'receiverCall'
    | 'boundLocally'
    | 'computedReceiver'
    | 'receiverMemberTested'
  >
>;

const rows = (raw: string) =>
  raw
    .trim()
    .split('\n')
    .map((l) => l.split(' :: ').map((c) => c.trim()));

const USE = 'src/use.ts';
const TYPES = 'src/types.ts';
const OTHER = 'src/other.ts';
const FILE_OF: Readonly<Record<string, string>> = { use: USE, types: TYPES, other: OTHER };

const bind = (module: string, local: string, imported = local): ImportBindingRef => ({
  module,
  relativeDepth: 0,
  local,
  imported,
});

const FILES: Readonly<Record<string, FileSpec>> = {
  [USE]: {
    types: 'Store Io Map Pair',
    imports: [
      ...['Opts', 'Deps', 'Holder', 'N', 'Q', 'makeDeps', 'g'].map((n) => bind('./types', n)),
      bind('./other', 'Wrap'),
      bind('./other', 'mkPair'),
    ],
  },
  [TYPES]: {
    types: 'Store Io Opts Deps Holder N Q',
    defs: 'makeDeps g',
    exports: 'Store Io Opts Deps Holder N Q makeDeps g',
  },
  [OTHER]: {
    types: 'Store- Wrap Pair',
    defs: 'mkPair',
    exports: 'Wrap Pair mkPair',
    imports: [bind('./types', 'TheStore', 'Store')],
  },
};

// owner (file key, type name) :: member :: entries (`;`-separated). Entry tokens: the kind; `static`;
// `sym` (an fqn: D#N(). for a method, D#N. otherwise); type=, tb= (typeBuiltin), et= (elementType),
// eb= (elementBuiltin); `nullable`; in=<file key> (the entry's filePath, when its channel is another
// file's than its owner's, as an augmentation's is). Each other entry's filePath is its owner's file.
const MEMBER_ROWS = `
types Store :: put :: method sym
types Store :: isOpen :: method sym
types Store :: get :: method sym ; method sym
types Io :: err :: method sym
types Io :: onErr :: property sym
types Opts :: s :: property sym type=Store
types Opts :: o :: property sym type=Store nullable
types Opts :: items :: property sym tb=ReadonlyArray et=Store
types Opts :: names :: property sym tb=Array eb=String
types Opts :: set :: property sym type=Set et=Store
types Opts :: arr :: property sym type=Array et=Store
types Opts :: tags :: property sym type=ReadonlySet eb=String
types Opts :: meta :: property sym
types Opts :: pair :: property sym
types Opts :: n :: property sym tb=Number
types Opts :: idx :: property sym type=Map
types Opts :: ghost :: property sym type=Ghost
types Opts :: dup :: property sym type=Store ; property sym type=Store
types Opts :: get :: method sym type=Store
types Opts :: far :: property type=Store in=other
types Opts :: alias :: property type=TheStore in=other
types Opts :: depsList :: property sym tb=Array et=Deps
types Opts :: optN :: property sym tb=Number nullable
types Opts :: optItems :: property sym tb=Array et=Store nullable
types Deps :: io :: property sym type=Io
types Deps :: opts :: property sym type=Opts
types Holder :: s :: property sym type=Store
types Holder :: io :: property type=Io
types Holder :: shared :: property static sym type=Store
types Holder :: g :: accessor sym type=Store
types N :: n :: property sym type=N
types N :: s :: property sym type=Store
types N :: xs :: property sym tb=Array et=Store
types Q :: next :: method sym
types Q :: run :: method sym
types Q :: self :: property sym type=Q
types Q :: up :: property sym type=Io
other Store :: put :: method sym
other Wrap :: s :: property sym type=Store
other Wrap :: t :: property sym type=TheStore
other Pair :: s :: property sym type=Store
use Store :: put :: method sym
use Io :: err :: method sym
use Map :: get :: method sym
use Pair :: s :: property sym type=Store
`;

const BUILTINS: readonly LookupTypeBuiltin[] = ['String', 'Number', 'Array', 'ReadonlyArray'];

function builtin(name: string): LookupTypeBuiltin {
  const found = BUILTINS.find((b) => b === name);
  if (found === undefined) throw new Error(`bad built-in ${name}`);
  return found;
}

function memberEntry(file: string, typeFqn: string, name: string, spec: string): LookupTypeMember {
  let entry: LookupTypeMember = { name, kind: 'property', static: false, filePath: wsPath(file) };
  for (const token of spec.trim().split(' ')) {
    const [key = '', value = ''] = token.split('=');
    if (key === 'method' || key === 'property' || key === 'accessor')
      entry = { ...entry, kind: key };
    else if (key === 'static') entry = { ...entry, static: true };
    else if (key === 'sym')
      entry = { ...entry, fqn: `${typeFqn}${name}${entry.kind === 'method' ? '().' : '.'}` };
    else if (key === 'type') entry = { ...entry, type: value };
    else if (key === 'tb') entry = { ...entry, typeBuiltin: builtin(value) };
    else if (key === 'et') entry = { ...entry, elementType: value };
    else if (key === 'eb') entry = { ...entry, elementBuiltin: builtin(value) };
    else if (key === 'nullable') entry = { ...entry, nullable: true };
    else if (key === 'in') entry = { ...entry, filePath: wsPath(FILE_OF[value] ?? value) };
    else throw new Error(`bad member token ${token}`);
  }
  return entry;
}

const MEMBERS = new Map(
  rows(MEMBER_ROWS).map(([owner = '', name = '', specs = '']) => {
    const [fileKey = '', typeName = ''] = owner.split(' ');
    const file = FILE_OF[fileKey] ?? '';
    const typeFqn = `\`${file}\`/${typeName}#`;
    const entries = specs.split(';').map((spec) => memberEntry(file, typeFqn, name, spec));
    return [`${typeFqn}\0${name}`, entries] as const;
  }),
);

const MAKE_DEPS = '`src/types.ts`/makeDeps().';
const G = '`src/types.ts`/g().';
const MK_PAIR = '`src/other.ts`/mkPair().';
const Q_NEXT = '`src/types.ts`/Q#next().';
const RETURNS: Readonly<Record<string, LookupDeclaredReturn[]>> = {
  [MAKE_DEPS]: [{ filePath: wsPath(TYPES), returnType: 'Deps' }],
  [G]: [{ filePath: wsPath(TYPES), returnBuiltin: 'String' }],
  [MK_PAIR]: [{ filePath: wsPath(OTHER), returnType: 'Pair' }],
  [Q_NEXT]: [{ filePath: wsPath(TYPES), returnType: 'Q' }],
};

function toks(raw?: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const t of (raw ?? '').split(' ').filter(Boolean))
    out.set(t.endsWith('-') ? t.slice(0, -1) : t, !t.endsWith('-'));
  return out;
}

const fqnsOf = (f: string, n: string): string[] => [
  ...(toks(FILES[f]?.types).has(n) ? [`\`${f}\`/${n}#`] : []),
  ...(toks(FILES[f]?.defs).has(n) ? [`\`${f}\`/${n}().`] : []),
];

const LOOKUP: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: (f, n) => fqnsOf(f, n)[0],
  hasSymbol: () => true,
  isIndexed: (f) => Object.hasOwn(FILES, f),
  importBindings: (f) => FILES[f]?.imports ?? [],
  dunderAll: () => undefined,
  moduleExports: (f) => {
    const raw = FILES[f]?.exports;
    if (raw === undefined) return undefined;
    const entries = raw.split(' ').map((n) => ({ name: n, local: n }));
    return { entries, complete: true };
  },
  definerExported: (f, n) => toks(FILES[f]?.defs).get(n) ?? toks(FILES[f]?.types).get(n),
  symbolsNamed: (f, n) => fqnsOf(f, n),
  typeMembers: (t, n) => MEMBERS.get(`${t}\0${n}`) ?? [],
  declaredReturns: (fqn) => RETURNS[fqn] ?? [],
};

// The `shadow` topic's own lookup: src/types.ts, the names entry's file, also declares Array (with a
// join method) and String. A built-in end answers exactly as rule 5c does, which looks no name up.
const SHADOWED = 'Array String';
const SHADOW_ARRAY = '`src/types.ts`/Array#';
const SHADOW_JOIN = memberEntry(TYPES, SHADOW_ARRAY, 'join', 'method sym');
const shadowFqns = (f: string, n: string): string[] =>
  f === TYPES && toks(SHADOWED).has(n) ? [`\`${f}\`/${n}#`] : fqnsOf(f, n);
const SHADOW_LOOKUP: DefinitionLookup = {
  ...LOOKUP,
  symbolNamed: (f, n) => shadowFqns(f, n)[0],
  symbolsNamed: (f, n) => shadowFqns(f, n),
  typeMembers: (t, n) =>
    t === SHADOW_ARRAY && n === 'join' ? [SHADOW_JOIN] : (MEMBERS.get(`${t}\0${n}`) ?? []),
};

const siteIdAt = (file: string, row: number): string => {
  if (row < 0) throw new Error('receiverCall names no row of its topic');
  return `file:${file}:CALL:f:${String(row)}#0`;
};

function makeSite(file: string, dotted: string, row: number, extra: Extra): RefSite {
  return {
    id: siteIdAt(file, row),
    nodeId: `file:${file}:CALL:f:${String(row)}`,
    filePath: wsPath(file),
    kind: 'call',
    scope: '$root',
    position: { row, column: 2 },
    nameParts: dotted.split('.'),
    ...extra,
  };
}

/** t=receiverType, p=receiverPath (comma-separated), c=<row id> receiverCall, local, computed, tested. */
function extraOf(spec: string, idOf: (ref: string) => string): Extra {
  let extra: Extra = {};
  for (const token of spec === '-' ? [] : spec.split(' ')) {
    const [key = '', value = ''] = token.split('=');
    if (key === 't') extra = { ...extra, receiverType: value };
    else if (key === 'p') extra = { ...extra, receiverPath: value.split(',') };
    else if (key === 'c') extra = { ...extra, receiverCall: idOf(value) };
    else if (key === 'local') extra = { ...extra, boundLocally: true };
    else if (key === 'computed') extra = { ...extra, computedReceiver: true };
    else if (key === 'tested') extra = { ...extra, receiverMemberTested: true };
    else throw new Error(`bad extra ${token}`);
  }
  return extra;
}

async function run(
  from: string,
  sites: RefSite[],
  definitions: DefinitionLookup,
): Promise<string[]> {
  const r = new TsPathResolver();
  await r.open({ rootPath: '/ws', definitions });
  return (await r.resolve(wsPath(from), sites)).resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)} ${x.resolvedBy} ${x.module ?? '-'}`,
  );
}

const ok = (f: string, fqn: string) => `resolved - ${fqn} ${f} 0.8 ts-path -`;
const WANT: Readonly<Record<string, string>> = {
  PUT: ok(TYPES, '`src/types.ts`/Store#put().'),
  ISOPEN: ok(TYPES, '`src/types.ts`/Store#isOpen().'),
  ERR: ok(TYPES, '`src/types.ts`/Io#err().'),
  ONERR: ok(TYPES, '`src/types.ts`/Io#onErr.'),
  O_PUT: ok(OTHER, '`src/other.ts`/Store#put().'),
  NEXT: ok(TYPES, Q_NEXT),
  MAKE: ok(TYPES, MAKE_DEPS),
  PAIR: ok(OTHER, MK_PAIR),
  G: ok(TYPES, G),
  GET: ok(TYPES, '`src/types.ts`/Store#get().'),
  A_JOIN: ok(TYPES, '`src/types.ts`/Array#join().'),
  BUILTIN: 'external builtin - - 0.6 ts-path -',
  RECV: 'unresolved receiver-unknown - - 0 ts-path -',
};

// topic :: row id :: dotted name parts :: carrier (extraOf) :: answer (WANT). A topic is one batch
// from src/use.ts (folded: from src/types.ts), each row a site at its row number in the topic.
const SITE_ROWS = rows(`
steps :: r04 :: s.put :: t=Opts p=s :: PUT
steps :: r05 :: deps.io.err :: t=Deps p=io :: ERR
steps :: two :: deps.opts.s.put :: t=Deps p=opts,s :: PUT
steps :: dotted :: o.s.put :: t=Opts p=s :: PUT
steps :: local :: s.put :: t=Opts p=s local :: PUT
steps :: this :: this.deps.io.err :: t=Deps p=io :: ERR
steps :: computed :: err :: t=Deps p=io computed :: ERR
steps :: no-fqn :: h.io.err :: t=Holder p=io :: ERR
where :: own :: w.s.put :: t=Wrap p=s :: O_PUT
where :: alias :: w.t.isOpen :: t=Wrap p=t :: ISOPEN
where :: entry-file :: o.far.put :: t=Opts p=far :: O_PUT
where :: entry-import :: o.alias.isOpen :: t=Opts p=alias :: ISOPEN
builtin :: n :: o.n.toFixed :: t=Opts p=n :: BUILTIN
builtin :: n-lacks :: o.n.trim :: t=Opts p=n :: RECV
builtin :: items :: o.items.some :: t=Opts p=items :: BUILTIN
builtin :: items-lacks :: o.items.push :: t=Opts p=items :: RECV
builtin :: names :: o.names.join :: t=Opts p=names :: BUILTIN
builtin :: map :: o.idx.get :: t=Opts p=idx :: BUILTIN
builtin :: map-lacks :: o.idx.getOrInsert :: t=Opts p=idx :: RECV
builtin :: set :: o.set.has :: t=Opts p=set :: BUILTIN
builtin :: before :: o.n.x.toFixed :: t=Opts p=n,x :: RECV
builtin :: map-before :: o.idx.x.get :: t=Opts p=idx,x :: RECV
builtin :: unbound :: o.ghost.put :: t=Opts p=ghost :: RECV
builtin :: root :: w.size.has :: t=Set p=size :: RECV
element :: items :: st.put :: t=Opts p=items,[] :: PUT
element :: arr :: st.put :: t=Opts p=arr,[] :: PUT
element :: set :: st.put :: t=Opts p=set,[] :: PUT
element :: tags :: t.trim :: t=Opts p=tags,[] :: BUILTIN
element :: tags-lacks :: t.push :: t=Opts p=tags,[] :: RECV
element :: names :: s.trim :: t=Opts p=names,[] :: BUILTIN
element :: no-element :: x.put :: t=Opts p=s,[] :: RECV
element :: before :: t.x.trim :: t=Opts p=tags,[],x :: RECV
element :: mid :: d.io.err :: t=Opts p=depsList,[],io :: ERR
refuse :: control :: h.s.put :: t=Holder p=s :: PUT
refuse :: no-type :: o.meta.tag.trim :: t=Opts p=meta,tag :: RECV
refuse :: no-type-end :: o.pair.toString :: t=Opts p=pair :: RECV
refuse :: no-entry :: o.nope.put :: t=Opts p=nope :: RECV
refuse :: two :: o.dup.put :: t=Opts p=dup :: RECV
refuse :: static :: h.shared.put :: t=Holder p=shared :: RECV
refuse :: accessor :: h.g.put :: t=Holder p=g :: RECV
refuse :: method :: o.get.put :: t=Opts p=get :: RECV
nullable :: plain :: o.o.put :: t=Opts p=o :: RECV
nullable :: marked :: o.o.put :: t=Opts p=o? :: PUT
nullable :: key :: o.put :: t=Opts p=o? :: PUT
nullable :: not-nullable :: o.s.put :: t=Opts p=s? :: PUT
nullable :: two-plain :: deps.opts.o.put :: t=Deps p=opts,o :: RECV
nullable :: two-marked :: deps.opts.o.put :: t=Deps p=opts,o? :: PUT
nullable :: two-wrong-step :: deps.opts.o.put :: t=Deps p=opts?,o :: RECV
nullable :: builtin-plain :: o.optN.toFixed :: t=Opts p=optN :: RECV
nullable :: builtin-marked :: o.optN.toFixed :: t=Opts p=optN? :: BUILTIN
nullable :: element-plain :: st.put :: t=Opts p=optItems,[] :: RECV
nullable :: element-marked :: st.put :: t=Opts p=optItems?,[] :: PUT
end :: property :: deps.io.onErr :: t=Deps p=io :: ONERR
end :: lacks :: o.s.nope :: t=Opts p=s :: RECV
end :: tested :: o.s.put :: t=Opts p=s tested :: RECV
end :: tested-test :: o.s.isOpen :: t=Opts p=s tested :: RECV
end :: tested-builtin :: o.items.some :: t=Opts p=items tested :: BUILTIN
end :: tested-map :: o.idx.get :: t=Opts p=idx tested :: BUILTIN
end :: tested-number :: o.n.toFixed :: t=Opts p=n tested :: BUILTIN
end :: overload :: o.s.get :: t=Opts p=s :: GET
limit :: five :: x.n.n.n.n.s.put :: t=N p=n,n,n,n,s :: PUT
limit :: six :: x.n.n.n.n.n.s.put :: t=N p=n,n,n,n,n,s :: RECV
limit :: five-element :: x.put :: t=N p=n,n,n,xs,[] :: PUT
limit :: six-element :: x.put :: t=N p=n,n,n,n,xs,[] :: RECV
call :: mk :: makeDeps :: - :: MAKE
call :: const :: d.io.err :: c=mk p=io :: ERR
call :: computed :: err :: c=mk p=io computed :: ERR
call :: pattern :: opts.s.put :: c=mk p=opts,s :: PUT
call :: pair-mk :: mkPair :: - :: PAIR
call :: callee-file :: put :: c=pair-mk p=s computed :: O_PUT
call :: g :: g :: - :: G
call :: return-builtin :: trim :: c=g p=x computed :: RECV
hops :: q :: q.next :: t=Q :: NEXT
hops :: h1 :: next :: c=q computed :: NEXT
hops :: h2 :: next :: c=h1 computed :: NEXT
hops :: five :: err :: c=h2 p=self,up computed :: ERR
hops :: six :: err :: c=h2 p=self,self,up computed :: RECV
hops :: q5 :: q.self.self.self.self.self.next :: t=Q p=self,self,self,self,self :: NEXT
hops :: after-q5 :: next :: c=q5 computed :: NEXT
folded :: r02 :: o.s.put :: t=Store :: PUT
folded :: r14 :: o.a.s.put :: t=Store :: PUT
folded :: this :: this.o.s.put :: t=Store :: PUT
shadow :: control :: a.join :: t=Array :: A_JOIN
shadow :: control-string :: s.trim :: t=String :: RECV
shadow :: names :: o.names.join :: t=Opts p=names :: BUILTIN
shadow :: element :: s.trim :: t=Opts p=names,[] :: BUILTIN
`);

// The shadow topic is from src/types.ts too: the entry's file is also the sites' file there.
const FROM: Readonly<Record<string, string>> = { folded: TYPES, shadow: TYPES };
const LOOKUP_OF: Readonly<Record<string, DefinitionLookup>> = { shadow: SHADOW_LOOKUP };
const TOPICS = [...new Set(SITE_ROWS.map(([topic = '']) => topic))];

describe('TsPathResolver rules 5b and 5d: receiverPath (BMO-229 R1d)', () => {
  it.each(TOPICS)('%s', async (topic) => {
    const topicRows = SITE_ROWS.filter(([t]) => t === topic);
    const from = FROM[topic] ?? USE;
    const ids = topicRows.map(([, id = '']) => id);
    const sites = topicRows.map(([, , dotted = '', extra = ''], row) =>
      makeSite(
        from,
        dotted,
        row,
        extraOf(extra, (ref) => siteIdAt(from, ids.indexOf(ref))),
      ),
    );
    const got = await run(from, sites, LOOKUP_OF[topic] ?? LOOKUP);
    expect(topicRows.map(([, id = ''], i) => `${id}: ${got[i] ?? 'no answer'}`)).toEqual(
      topicRows.map(([, id = '', , , want = '']) => `${id}: ${WANT[want] ?? `bad key ${want}`}`),
    );
  });
});
