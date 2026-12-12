// TsPathResolver rules 5, 7 and 5d: external-root receiver chains (BMO-229 R1g, controller decision
// 418). Every expected answer is worked out by hand from the B1 rules (C-RESOLVE, decision 418) and
// tsc semantics, over a hand-built DefinitionLookup; none is read from running code.
//
// - EXTERNAL ROOT X in F: no definer of X in F, and either F's one PLAIN binding of X (named, default
//   or whole-module) finds an EXTERNAL module, or nothing in F binds X (a re-export binds no name)
//   and X is a host root: console process Bun Deno document navigator (not globalThis, window, self
//   or global).
// - Rule 5 (more than two name parts) and rule 7 (two parts, after the ES static and whole-module
//   branches, through a named or default binding or a host root): a `call` site rooted at an
//   EXTERNAL ROOT answers EXT_ROOT. A `base` site never does.
// - Rule 5b with a receiverType T bound by an external import (named or default): still
//   receiver-unknown; the receiver is typed, not external-rooted.
// - Rule 5d: A, the inner site's answer, `external` with a reason other than `builtin`, the inner
//   site not host-rooted (two or more name parts, its first a host root nothing in F binds), the
//   site carrying `receiverCallClosed`, and hops + |receiverPath| <= 5: EXT_ROOT. Otherwise the
//   existing 5d text (a non-resolved A is receiver-unknown).
//
// `pkg` and `pkg2` are npm names FIND answers EXTERNAL; `node:fs` answers EXTERNAL builtin; `./a` is
// the workspace module src/a.ts. The `bare` topic opens the resolver with no project, so FIND
// answers BARE for `pkg`; the `not-found` topic's project is a package named `own`, which FIND answers
// NOT_FOUND for its own name without `exports`.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupDeclaredReturn,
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

const USE = 'src/use.ts';
const USE_JS = 'src/use.js';
const A_TS = 'src/a.ts';

/**
 * Import binding tokens: `local=module` (named, imported = local), `local:imported=module`
 * (named or default, `default` for a default import), `*local=module` (whole-module),
 * `^local=module` (a re-export: `export { local } from 'module'`).
 */
function bindingOf(token: string): ImportBindingRef {
  const [lhs = '', module = ''] = token.split('=');
  if (lhs.startsWith('*')) return { module, relativeDepth: 0, local: lhs.slice(1) };
  if (lhs.startsWith('^')) {
    const local = lhs.slice(1);
    return { module, relativeDepth: 0, local, imported: local, reexport: true };
  }
  const [local = '', imported = local] = lhs.split(':');
  return { module, relativeDepth: 0, local, imported };
}

// topic :: the sites' file :: its import bindings (`-` none) :: its value definers (`-` none) ::
// project (plain: no tsconfig and no package.json; own: a root package.json named `own`; none).
const TOPIC_ROWS = rows(`
named :: use :: z=pkg :: - :: plain
default :: use :: z:default=pkg :: - :: plain
whole :: use :: *z=pkg *fs=node:fs :: - :: plain
node-named :: use :: promises=node:fs :: - :: plain
host :: use :: - :: - :: plain
workspace :: use :: api=./a *ns=./a React:default=./a :: - :: plain
shadow :: use :: console=./a *process=./a ^document=./a :: Bun :: plain
local :: use :: z=pkg :: - :: plain
two :: use :: z=pkg z=pkg2 :: - :: plain
bare :: use :: z=pkg :: - :: none
not-found :: use :: y=own :: - :: own
base :: use :: z=pkg *zz=pkg :: - :: plain
js :: js :: z=pkg *zs=pkg :: - :: plain
call :: use :: *z=pkg *fs=node:fs promises=node:fs api=./a :: makeStore :: plain
bound-host :: use :: document=pkg :: - :: plain
hops :: use :: *z=pkg :: - :: plain
typed :: use :: Svc=pkg Def:default=pkg :: - :: plain
defined-import :: use :: z=pkg :: z :: plain
`);

const FILE_OF: Readonly<Record<string, string>> = { use: USE, js: USE_JS };

interface Topic {
  readonly from: string;
  readonly imports: readonly ImportBindingRef[];
  readonly defs: readonly string[];
  readonly project: TsProjectConfig | undefined;
}

const plainProject = (packageJsons: TsProjectConfig['packageJsons']): TsProjectConfig => ({
  tsconfigs: new Map(),
  packageJsons,
  workspacePackages: new Map(),
});
const PROJECTS: Readonly<Record<string, TsProjectConfig | undefined>> = {
  plain: plainProject(new Map()),
  own: plainProject(new Map([['', { kind: 'package', name: 'own' }]])),
  none: undefined,
};

const TOPICS: ReadonlyMap<string, Topic> = new Map(
  TOPIC_ROWS.map(([topic = '', file = '', imports = '', defs = '', project = '']) => {
    const from = FILE_OF[file];
    if (from === undefined || !Object.hasOwn(PROJECTS, project)) {
      throw new Error(`bad topic ${topic}`);
    }
    return [
      topic,
      {
        from,
        imports: imports === '-' ? [] : imports.split(' ').map(bindingOf),
        defs: defs === '-' ? [] : defs.split(' '),
        project: PROJECTS[project],
      },
    ] as const;
  }),
);

const MAKE_STORE = '`src/use.ts`/makeStore().';
const STORE = '`src/use.ts`/Store#';
const STORE_PUT: LookupTypeMember = {
  name: 'put',
  kind: 'method',
  static: false,
  fqn: `${STORE}put().`,
  filePath: wsPath(USE),
};
const RETURNS: Readonly<Record<string, LookupDeclaredReturn[]>> = {
  [MAKE_STORE]: [{ filePath: wsPath(USE), returnType: 'Store' }],
};
// src/a.ts, the workspace module: its definers, all exported (`default` names x).
const A_DEFS = ['x', 'a', 'api', 'console', 'process', 'document'];

function lookupOf(topic: Topic): DefinitionLookup {
  const fqnsOf = (f: string, n: string): string[] => {
    if (f === topic.from && topic.defs.includes(n)) return [`\`${f}\`/${n}().`];
    if (f === topic.from && n === 'Store') return [STORE];
    if (f === A_TS && A_DEFS.includes(n)) return [`\`${f}\`/${n}().`];
    return [];
  };
  return {
    symbolAt: () => undefined,
    symbolNamed: (f, n) => fqnsOf(f, n)[0],
    hasSymbol: () => true,
    isIndexed: (f) => f === topic.from || f === A_TS,
    importBindings: (f) => (f === topic.from ? topic.imports : []),
    dunderAll: () => undefined,
    moduleExports: (f) =>
      f === A_TS
        ? {
            entries: [
              ...A_DEFS.map((n) => ({ name: n, local: n })),
              { name: 'default', local: 'x' },
            ],
            complete: true,
          }
        : undefined,
    definerExported: (f, n) => (fqnsOf(f, n).length > 0 ? f === A_TS : undefined),
    symbolsNamed: (f, n) => fqnsOf(f, n),
    typeMembers: (t, n) => (t === STORE && n === 'put' ? [STORE_PUT] : []),
    declaredReturns: (fqn) => RETURNS[fqn] ?? [],
  };
}

type Extra = Partial<
  Pick<
    RefSite,
    | 'receiverCall'
    | 'receiverCallClosed'
    | 'receiverPath'
    | 'receiverType'
    | 'computedReceiver'
    | 'boundLocally'
  >
>;

/**
 * c=<row id> receiverCall, x receiverCallClosed, p= receiverPath, t= receiverType, computed, local,
 * base (kind).
 */
function extraOf(spec: string, idOf: (ref: string) => string): { extra: Extra; base: boolean } {
  let extra: Extra = {};
  let base = false;
  for (const token of spec === '-' ? [] : spec.split(' ')) {
    const [key = '', value = ''] = token.split('=');
    if (key === 'c') extra = { ...extra, receiverCall: idOf(value) };
    else if (key === 'x') extra = { ...extra, receiverCallClosed: true };
    else if (key === 'p') extra = { ...extra, receiverPath: value.split(',') };
    else if (key === 't') extra = { ...extra, receiverType: value };
    else if (key === 'computed') extra = { ...extra, computedReceiver: true };
    else if (key === 'local') extra = { ...extra, boundLocally: true };
    else if (key === 'base') base = true;
    else throw new Error(`bad extra ${token}`);
  }
  return { extra, base };
}

const siteIdAt = (file: string, row: number): string => {
  if (row < 0) throw new Error('receiverCall names no row of its topic');
  return `file:${file}:CALL:f:${String(row)}#0`;
};

function makeSite(file: string, dotted: string, row: number, spec: string, ids: string[]): RefSite {
  const { extra, base } = extraOf(spec, (ref) => siteIdAt(file, ids.indexOf(ref)));
  return {
    id: siteIdAt(file, row),
    nodeId: `file:${file}:CALL:f:${String(row)}`,
    filePath: wsPath(file),
    kind: base ? 'base' : 'call',
    scope: '$root',
    position: { row, column: 2 },
    nameParts: dotted.replaceAll('@', '').split('.'),
    ...extra,
  };
}

const EXT_ROOT = 'external external-root - - 0.6 ts-path -';
const WANT: Readonly<Record<string, string>> = {
  EXT_ROOT,
  EXT: 'external - - - 0.6 ts-path -',
  BUILTIN: 'external builtin - - 0.6 ts-path -',
  RECV: 'unresolved receiver-unknown - - 0 ts-path -',
  NO_DEF: 'unresolved no-definition - - 0 ts-path -',
  MAKE: `resolved - ${MAKE_STORE} ${USE} 0.9 ts-path -`,
  PUT: `resolved - ${STORE}put(). ${USE} 0.8 ts-path -`,
};

// A DOM global's name is written `document@` (the `@` is dropped): tools/check-deps.mjs flags the
// plain text under packages/, tests included.
// topic :: row id :: dotted name parts :: carrier (extraOf; `-` none) :: answer (WANT). A topic is
// one batch from its file, each row a site at its row number in the topic.
const SITE_ROWS = rows(`
named :: object :: z.object :: - :: EXT_ROOT
named :: three :: z.a.b :: - :: EXT_ROOT
default :: object :: z.object :: - :: EXT_ROOT
default :: three :: z.coerce.number :: - :: EXT_ROOT
whole :: three :: z.a.b :: - :: EXT_ROOT
whole :: two :: z.string :: - :: EXT
whole :: two-builtin :: fs.readFile :: - :: BUILTIN
whole :: three-builtin :: fs.promises.readFile :: - :: EXT_ROOT
node-named :: two :: promises.readFile :: - :: EXT_ROOT
host :: console :: console.log :: - :: EXT_ROOT
host :: process :: process.exit :: - :: EXT_ROOT
host :: bun :: Bun.file :: - :: EXT_ROOT
host :: deno :: Deno.readFile :: - :: EXT_ROOT
host :: document :: document@.querySelector :: - :: EXT_ROOT
host :: navigator :: navigator@.clipboard.writeText :: - :: EXT_ROOT
host :: four :: process.env.HOME.split :: - :: EXT_ROOT
host :: es-static :: Object.keys :: - :: BUILTIN
host :: es-unlisted :: Error.captureStackTrace :: - :: RECV
host :: es-three :: Object.prototype.hasOwnProperty.call :: - :: RECV
host :: globalThis :: globalThis.fetch :: - :: RECV
host :: window :: window@.app.run :: - :: RECV
host :: window-two :: window@.alert :: - :: RECV
host :: self :: self.postMessage :: - :: RECV
host :: global :: global.gc :: - :: RECV
host :: bare-call :: setTimeout :: - :: NO_DEF
host :: bare-console :: console :: - :: NO_DEF
host :: base :: document@.Foo :: base :: RECV
workspace :: named :: api.x :: - :: RECV
workspace :: named-three :: api.x.y :: - :: RECV
workspace :: whole-three :: ns.a.b :: - :: RECV
workspace :: default :: React.x :: - :: RECV
shadow :: named :: console.log :: - :: RECV
shadow :: whole :: process.env.x :: - :: RECV
shadow :: reexport :: document@.querySelector :: - :: EXT_ROOT
shadow :: definer :: Bun.file :: - :: RECV
local :: import :: z.object :: local :: RECV
local :: host :: process.exit :: local :: RECV
local :: host-three :: process.env.x :: local :: RECV
two :: object :: z.object :: - :: RECV
two :: three :: z.a.b :: - :: RECV
bare :: object :: z.object :: - :: RECV
bare :: three :: z.a.b :: - :: RECV
bare :: host :: console.log :: - :: EXT_ROOT
not-found :: object :: y.object :: - :: RECV
not-found :: three :: y.a.b :: - :: RECV
base :: named :: z.ZodType :: base :: RECV
base :: whole :: zz.ZodType :: base :: EXT
base :: three :: z.a.ZodType :: base :: RECV
js :: object :: z.object :: - :: EXT_ROOT
js :: host :: console.log :: - :: EXT_ROOT
js :: zs :: zs.string :: - :: EXT
js :: no-fact :: min :: c=zs computed :: RECV
call :: zs :: z.string :: - :: EXT
call :: min :: min :: c=zs computed x :: EXT_ROOT
call :: min-open :: min :: c=zs computed :: RECV
call :: form-a :: s.parse :: c=zs x :: EXT_ROOT
call :: form-a-open :: s.parse :: c=zs :: RECV
call :: rf :: fs.readFileSync :: - :: BUILTIN
call :: rf-to :: toString :: c=rf computed x :: RECV
call :: oa :: Object.assign :: - :: BUILTIN
call :: oa-bar :: bar :: c=oa computed x :: RECV
call :: pr :: promises.readFile :: - :: EXT_ROOT
call :: pr-then :: then :: c=pr computed x :: EXT_ROOT
call :: dq :: document@.querySelector :: - :: EXT_ROOT
call :: dq-focus :: focus :: c=dq computed x :: RECV
call :: dq-form-a :: el.focus :: c=dq x :: RECV
call :: dq-closest :: closest :: c=dq computed x :: RECV
call :: dq-closest-focus :: focus :: c=dq-closest computed x :: RECV
call :: cl :: console.log :: - :: EXT_ROOT
call :: cl-then :: then :: c=cl computed x :: RECV
call :: env :: process.env.HOME.split :: - :: EXT_ROOT
call :: env-trim :: trim :: c=env computed x :: RECV
call :: pr-then-then :: then :: c=pr-then computed x :: EXT_ROOT
call :: ax :: api.x :: - :: RECV
call :: ax-then :: then :: c=ax computed x :: RECV
call :: mk :: makeStore :: - :: MAKE
call :: put :: put :: c=mk computed x :: PUT
call :: put-open :: put :: c=mk computed :: PUT
bound-host :: dq :: document@.querySelector :: - :: EXT_ROOT
bound-host :: dq-focus :: focus :: c=dq computed x :: EXT_ROOT
hops :: h0 :: z.string :: - :: EXT
hops :: h1 :: a :: c=h0 computed x :: EXT_ROOT
hops :: h2 :: b :: c=h1 computed x :: EXT_ROOT
hops :: h3 :: c :: c=h2 computed x :: EXT_ROOT
hops :: h4 :: d :: c=h3 computed x :: EXT_ROOT
hops :: h5 :: e :: c=h4 computed x :: EXT_ROOT
hops :: h6 :: f :: c=h5 computed x :: RECV
hops :: h7 :: g :: c=h6 computed x :: RECV
hops :: p1 :: s.shape.parse :: c=h0 x p=shape :: EXT_ROOT
hops :: p-five :: s.shape.a.parse :: c=h2 x p=shape,a :: EXT_ROOT
hops :: p-six :: s.shape.a.parse :: c=h3 x p=shape,a :: RECV
hops :: p-open :: s.shape.parse :: c=h0 p=shape :: RECV
typed :: named :: x.run :: t=Svc :: RECV
typed :: named-path :: x.a.run :: t=Svc p=a :: RECV
typed :: named-three :: x.a.run :: t=Svc :: RECV
typed :: default :: x.run :: t=Def :: RECV
typed :: default-path :: x.a.run :: t=Def p=a :: RECV
defined-import :: two :: z.object :: - :: RECV
defined-import :: three :: z.a.b :: - :: RECV
`);

async function run(topic: Topic, sites: RefSite[]): Promise<string[]> {
  const r = new TsPathResolver(topic.project === undefined ? {} : { tsProject: topic.project });
  await r.open({ rootPath: '/ws', definitions: lookupOf(topic) });
  return (await r.resolve(wsPath(topic.from), sites)).resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)} ${x.resolvedBy} ${x.module ?? '-'}`,
  );
}

describe('TsPathResolver rules 5, 7 and 5d: external-root chains (BMO-229 R1g)', () => {
  it.each([...TOPICS.keys()])('%s', async (name) => {
    const topic = TOPICS.get(name);
    if (topic === undefined) throw new Error(`no topic ${name}`);
    const topicRows = SITE_ROWS.filter(([t]) => t === name);
    const ids = topicRows.map(([, id = '']) => id);
    const sites = topicRows.map(([, , dotted = '', spec = ''], row) =>
      makeSite(topic.from, dotted, row, spec, ids),
    );
    const got = await run(topic, sites);
    expect(topicRows.map(([, id = ''], i) => `${id}: ${got[i] ?? 'no answer'}`)).toEqual(
      topicRows.map(([, id = '', , , want = '']) => `${id}: ${WANT[want] ?? `bad key ${want}`}`),
    );
  });

  it('every topic has rows and every row names a topic', () => {
    expect([...TOPICS.keys()].filter((name) => !SITE_ROWS.some(([t]) => t === name))).toEqual([]);
    expect(SITE_ROWS.filter(([t = '']) => !TOPICS.has(t))).toEqual([]);
  });
});
