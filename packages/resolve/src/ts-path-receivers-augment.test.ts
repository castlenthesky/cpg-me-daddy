// TsPathResolver under workspace augmentation (BMO-237, controller decisions 423 and 427). Every
// expected answer is worked out by hand from the rule, over a hand-built DefinitionLookup whose
// `augmented(name)` returns the flags each case chooses; none is read from running code. N is the
// site's LAST name part:
// - an external-root answer (rules 5, 7, 5d) becomes unresolved receiver-unknown when
//   `augmented(N).named || augmented(N).carried`;
// - a built-in answer (rule 5c receiverBuiltin, rule 5b's built-in fallback, rule 5d returnBuiltin,
//   rule 7's ES static members, rule 6's ES global functions and constructors) becomes unresolved
//   receiver-unknown when `augmented(N).named || augmented(N).merged`; carried alone never refuses it;
// - base sites, typed answers (5b/5d to a workspace member) and plain external import answers
//   (rule 6 named import, rule 7 whole-module, a `node:` whole-module import's builtin) never change;
// - a lookup without `augmented` never refuses (decision 427 Q3).
// Rule 5d reads A, "the answer this batch returns for S": when S's own answer refuses, A is
// receiver-unknown, so the outer site is too (case `inner`); naming only the outer site's N refuses
// it alone (case `outer`).
//
// `pkg` is an npm name FIND answers EXTERNAL; `node:fs` answers EXTERNAL builtin. src/use.ts defines
// makeStore (declared return Store), mkStr (declared return string), mkMap (declared return Map, a
// type name no workspace file declares, so rule 5d falls back to the built-in) and the interface
// Store { put; label: string }.
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import type {
  DefinitionLookup,
  ImportBindingRef,
  LookupAugmentation,
  LookupDeclaredReturn,
  LookupTypeMember,
  RefSite,
} from './contract';
import { TsPathResolver } from './ts-path';

const rows = (raw: string) =>
  raw
    .trim()
    .split('\n')
    .map((l) => l.split(' :: ').map((c) => c.trim()));

const USE = 'src/use.ts';

/** `local=module` (named), `local:imported=module` (default), `*local=module` (whole-module). */
function bindingOf(token: string): ImportBindingRef {
  const [lhs = '', module = ''] = token.split('=');
  if (lhs.startsWith('*')) return { module, relativeDepth: 0, local: lhs.slice(1) };
  const [local = '', imported = local] = lhs.split(':');
  return { module, relativeDepth: 0, local, imported };
}

const BINDINGS = 'z=pkg d:default=pkg *ns=pkg *fs=node:fs promises=node:fs f=pkg readFile=node:fs'
  .split(' ')
  .map(bindingOf);
const DEFS = ['makeStore', 'mkStr', 'mkMap'];
const MAKE_STORE = '`src/use.ts`/makeStore().';
const MK_STR = '`src/use.ts`/mkStr().';
const MK_MAP = '`src/use.ts`/mkMap().';
const STORE = '`src/use.ts`/Store#';
const STORE_PUT: LookupTypeMember = {
  name: 'put',
  kind: 'method',
  static: false,
  fqn: `${STORE}put().`,
  filePath: wsPath(USE),
};
const STORE_LABEL: LookupTypeMember = {
  name: 'label',
  kind: 'property',
  static: false,
  fqn: `${STORE}label.`,
  filePath: wsPath(USE),
  typeBuiltin: 'String',
};
const MEMBERS: Readonly<Record<string, LookupTypeMember>> = { put: STORE_PUT, label: STORE_LABEL };
const RETURNS: Readonly<Record<string, LookupDeclaredReturn[]>> = {
  [MAKE_STORE]: [{ filePath: wsPath(USE), returnType: 'Store' }],
  [MK_STR]: [{ filePath: wsPath(USE), returnBuiltin: 'String' }],
  [MK_MAP]: [{ filePath: wsPath(USE), returnType: 'Map' }],
};

const fqnsOf = (f: string, n: string): string[] => {
  if (f !== USE) return [];
  if (DEFS.includes(n)) return [`\`${f}\`/${n}().`];
  return n === 'Store' ? [STORE] : [];
};

const BASE_LOOKUP: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: (f, n) => fqnsOf(f, n)[0],
  hasSymbol: () => true,
  isIndexed: (f) => f === USE,
  importBindings: (f) => (f === USE ? BINDINGS : []),
  dunderAll: () => undefined,
  moduleExports: () => undefined,
  definerExported: (f, n) => (fqnsOf(f, n).length > 0 ? false : undefined),
  symbolsNamed: (f, n) => fqnsOf(f, n),
  typeMembers: (t, n) => {
    const member = t === STORE && Object.hasOwn(MEMBERS, n) ? MEMBERS[n] : undefined;
    return member === undefined ? [] : [member];
  },
  declaredReturns: (fqn) => RETURNS[fqn] ?? [],
};

type Extra = Partial<
  Pick<
    RefSite,
    | 'receiverCall'
    | 'receiverCallClosed'
    | 'receiverType'
    | 'receiverBuiltin'
    | 'computedReceiver'
    | 'receiverPath'
  >
>;

/**
 * c=<row id> receiverCall, x receiverCallClosed, t= receiverType, b=String, computed, base,
 * path=<steps, comma-separated> receiverPath.
 */
function extraOf(spec: string, idOf: (ref: string) => string): { extra: Extra; base: boolean } {
  let extra: Extra = {};
  let base = false;
  for (const token of spec === '-' ? [] : spec.split(' ')) {
    const [key = '', value = ''] = token.split('=');
    if (key === 'c') extra = { ...extra, receiverCall: idOf(value) };
    else if (key === 'x') extra = { ...extra, receiverCallClosed: true };
    else if (key === 't') extra = { ...extra, receiverType: value };
    else if (key === 'b' && value === 'String') extra = { ...extra, receiverBuiltin: 'String' };
    else if (key === 'computed') extra = { ...extra, computedReceiver: true };
    else if (key === 'path') extra = { ...extra, receiverPath: value.split(',') };
    else if (key === 'base') base = true;
    else throw new Error(`bad extra ${token}`);
  }
  return { extra, base };
}

const siteIdAt = (row: number): string => {
  if (row < 0) throw new Error('receiverCall names no row');
  return `file:${USE}:CALL:f:${String(row)}#0`;
};

function makeSite(dotted: string, row: number, spec: string, ids: readonly string[]): RefSite {
  const { extra, base } = extraOf(spec, (ref) => siteIdAt(ids.indexOf(ref)));
  return {
    id: siteIdAt(row),
    nodeId: `file:${USE}:CALL:f:${String(row)}`,
    filePath: wsPath(USE),
    kind: base ? 'base' : 'call',
    scope: '$root',
    position: { row, column: 2 },
    nameParts: dotted.split('.'),
    ...extra,
  };
}

const WANT: Readonly<Record<string, string>> = {
  ER: 'external external-root - - 0.6 ts-path -',
  RU: 'unresolved receiver-unknown - - 0 ts-path -',
  BI: 'external builtin - - 0.6 ts-path -',
  EXT: 'external - - - 0.6 ts-path -',
  MAKE: `resolved - ${MAKE_STORE} ${USE} 0.9 ts-path -`,
  MKSTR: `resolved - ${MK_STR} ${USE} 0.9 ts-path -`,
  MKMAP: `resolved - ${MK_MAP} ${USE} 0.9 ts-path -`,
  PUT: `resolved - ${STORE}put(). ${USE} 0.8 ts-path -`,
};

// Columns of the answers, one per case (CASES below).
const CASE_NAMES = [
  'absent',
  'none',
  'other',
  'named',
  'inner',
  'carried',
  'merged',
  'all',
  'outer',
];

// row id :: dotted name parts :: carrier (extraOf) :: the answer under each case, in CASE_NAMES order.
// One batch of src/use.ts, each row a site at its row number.
const SITE_ROWS = rows(`
z3 :: z.a.b :: - :: ER ER ER RU ER RU ER RU ER
env :: process.env.HOME.split :: - :: ER ER ER RU ER RU ER RU ER
zo :: z.object :: - :: ER ER ER RU ER RU ER RU ER
do :: d.object :: - :: ER ER ER RU ER RU ER RU ER
cl :: console.log :: - :: ER ER ER RU ER RU ER RU ER
zs :: z.string :: - :: ER ER ER RU RU RU ER RU ER
min :: min :: c=zs computed x :: ER ER ER RU RU RU ER RU RU
pr :: promises.readFile :: - :: ER ER ER RU ER RU ER RU ER
then :: then :: c=pr computed x :: ER ER ER RU ER RU ER RU RU
st :: s.trim :: b=String :: BI BI BI RU BI BI RU RU BI
mg :: m.get :: t=Map :: BI BI BI RU BI BI RU RU BI
ms :: mkStr :: - :: MKSTR MKSTR MKSTR MKSTR MKSTR MKSTR MKSTR MKSTR MKSTR
tr :: trim :: c=ms computed :: BI BI BI RU BI BI RU RU BI
jp :: JSON.parse :: - :: BI BI BI RU BI BI RU RU BI
mm :: Math.max :: - :: BI BI BI RU BI BI RU RU BI
pi :: parseInt :: - :: BI BI BI RU BI BI RU RU BI
nm :: Map :: - :: BI BI BI RU BI BI RU RU BI
eb :: Error :: base :: BI BI BI BI BI BI BI BI BI
ib :: Intl.Collator :: base :: BI BI BI BI BI BI BI BI BI
zb :: ns.ZodType :: base :: EXT EXT EXT EXT EXT EXT EXT EXT EXT
sp :: s.put :: t=Store :: PUT PUT PUT PUT PUT PUT PUT PUT PUT
pl :: s.label.trim :: t=Store path=label :: BI BI BI RU BI BI RU RU BI
mk :: makeStore :: - :: MAKE MAKE MAKE MAKE MAKE MAKE MAKE MAKE MAKE
mp :: put :: c=mk computed x :: PUT PUT PUT PUT PUT PUT PUT PUT PUT
mkMap :: mkMap :: - :: MKMAP MKMAP MKMAP MKMAP MKMAP MKMAP MKMAP MKMAP MKMAP
mmg :: get :: c=mkMap computed :: BI BI BI RU BI BI RU RU BI
fc :: f :: - :: EXT EXT EXT EXT EXT EXT EXT EXT EXT
fm :: send :: c=fc computed x :: ER ER ER RU ER RU ER RU ER
nr :: ns.run :: - :: EXT EXT EXT EXT EXT EXT EXT EXT EXT
fr :: fs.readFile :: - :: BI BI BI BI BI BI BI BI BI
rf :: readFile :: - :: BI BI BI BI BI BI BI BI BI
`);

const lastPart = (dotted: string): string => dotted.split('.').at(-1) ?? '';
const LAST_PARTS = new Set(SITE_ROWS.map(([, dotted = '']) => lastPart(dotted)));
/** Every first or middle name part of the rows; none is a row's last part (checked below). */
const OTHER_NAMES = new Set(
  'z d ns fs promises s m process env HOME console JSON Math Intl label'.split(' '),
);

const answer =
  (named: (name: string) => boolean, carried: boolean, merged: boolean) =>
  (name: string): LookupAugmentation => ({ named: named(name), carried, merged });
const never = (): boolean => false;
const always = (): boolean => true;

/** Each case's `augmented` member; `absent` has none. */
const CASES: Readonly<Record<string, DefinitionLookup['augmented']>> = {
  absent: undefined,
  none: answer(never, false, false),
  other: answer((n) => OTHER_NAMES.has(n), false, false),
  named: answer((n) => LAST_PARTS.has(n), false, false),
  inner: answer((n) => n === 'string', false, false),
  carried: answer(never, true, false),
  merged: answer(never, false, true),
  all: answer(always, true, true),
  outer: answer((n) => n === 'min' || n === 'then', false, false),
};

async function run(augmented: DefinitionLookup['augmented']): Promise<string[]> {
  const definitions: DefinitionLookup =
    augmented === undefined ? BASE_LOOKUP : { ...BASE_LOOKUP, augmented };
  const r = new TsPathResolver({
    tsProject: { tsconfigs: new Map(), packageJsons: new Map(), workspacePackages: new Map() },
  });
  await r.open({ rootPath: '/ws', definitions });
  const ids = SITE_ROWS.map(([id = '']) => id);
  const sites = SITE_ROWS.map(([, dotted = '', spec = ''], row) =>
    makeSite(dotted, row, spec, ids),
  );
  return (await r.resolve(wsPath(USE), sites)).resolutions.map(
    (x) =>
      `${x.status} ${x.reason ?? '-'} ${x.target?.fqn ?? '-'} ${x.target?.filePath ?? '-'} ${String(x.confidence)} ${x.resolvedBy} ${x.module ?? '-'}`,
  );
}

describe('TsPathResolver: external-root and built-in answers under augmentation (BMO-237)', () => {
  it.each(CASE_NAMES.map((name, column) => [name, column] as const))(
    'case %s',
    async (name, column) => {
      if (!Object.hasOwn(CASES, name)) throw new Error(`no case ${name}`);
      const got = await run(CASES[name]);
      expect(SITE_ROWS.map(([id = ''], i) => `${id}: ${got[i] ?? 'no answer'}`)).toEqual(
        SITE_ROWS.map(([id = '', , , answers = '']) => {
          const key = answers.split(' ')[column] ?? '';
          return `${id}: ${WANT[key] ?? `bad key ${key}`}`;
        }),
      );
    },
  );

  it('every row has one answer per case, and no other-name is a last part', () => {
    expect(SITE_ROWS.filter(([, , , a = '']) => a.split(' ').length !== CASE_NAMES.length)).toEqual(
      [],
    );
    expect([...OTHER_NAMES].filter((n) => LAST_PARTS.has(n))).toEqual([]);
  });
});
