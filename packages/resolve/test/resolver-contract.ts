// The resolver half of C-RESOLVE's suite (verifyResolverContract; stop-list 208), written from
// INV-1, INV-2, INV-6, INV-8, INV-13, INV-14, INV-20, INV-22, INV-31, the Resolution and ResolveBatch type
// rules and the may_not list. Each case returns its problems, so the same cases also run against
// deliberately broken resolvers and are seen to fail. INV-19 (perFileMs) and INV-23 (the restart
// budget) need a backend that can time out or crash: U8's LSP driver adds them. Expected values come
// from the invariants' text and shared_vocabulary.status_rank (unresolved 0, dynamic 1, external 2,
// ambiguous 3, resolved 4). It imports nothing at runtime from src/.
import { RESOLUTION_STATUS, type WorkspacePath } from '@cpg/model';
import type {
  BackendState,
  DefinitionLookup,
  RefSite,
  ResolutionReason,
  ResolveBatch,
  ResolveContext,
  Resolver,
  ResolverWorkspace,
} from '../src/contract';
import { wsPath } from './chain-contract';

export type MakeResolver = () => Resolver;

/** A workspace and one file's sites to resolve: at least one site of every kind. */
export interface ResolverFixture {
  readonly workspace: ResolverWorkspace;
  readonly filePath: WorkspacePath;
  readonly refs: readonly RefSite[];
  /** The fqns defined inside the fixture's indexed files: an external answer never names one. */
  readonly localSymbols: ReadonlySet<string>;
  /**
   * The ids of sites outside the resolver's scope by their specifier's form (controller decision
   * 210: a TypeScript bare or non-code specifier, decisions 205(b), 206.2): declining one is not
   * looking, so INV-14 passes them over. Scope by kind and by file is read from the resolver's own
   * declared capabilities; this names only what they cannot say.
   */
  readonly outOfScope?: ReadonlySet<string>;
}

export interface ResolverCase {
  readonly id: string;
  readonly text: string;
  readonly run: (make: MakeResolver, fixture: ResolverFixture) => Promise<readonly string[]>;
}

const RANK = { unresolved: 0, dynamic: 1, external: 2, ambiguous: 3, resolved: 4 } as const;
const REASONS: Readonly<Record<ResolutionReason, true>> = {
  'no-definition': true,
  'receiver-unknown': true,
  'name-not-exported': true,
  'type-only-namespace': true,
  'module-not-found': true,
  'reexport-depth': true,
  'module-binding': true,
  wildcard: true,
  'truncated-subgraph': true,
  'provider-error': true,
  builtin: true,
  self: true,
  'not-warm': true,
  'no-resolver': true,
  timeout: true,
  cancelled: true,
  'backend-unavailable': true,
  'unsupported-language': true,
  'unsupported-kind': true,
  'external-root': true,
  'too-many-rows': true,
};
const BACKENDS: ReadonlySet<BackendState> = new Set([
  'stopped',
  'starting',
  'warming',
  'ready',
  'degraded',
]);

// ── The default fixture: m.py imports helper from util.py, calls it, a builtin, a receiver, a
// name nothing defines and its own main, and a class takes helper as its base. One site per row,
// so every position is distinct. ──

export const SUITE_FILE = wsPath('m.py');
export const SUITE_UTIL = wsPath('util.py');
export const HELPER_FQN = '`util.py`/helper().';
export const MAIN_FQN = '`m.py`/main().';
export const PRINT_FQN = 'site:python-stdlib`print().';

const NAMED = new Map([
  [`${SUITE_UTIL}\0helper`, HELPER_FQN],
  [`${SUITE_FILE}\0main`, MAIN_FQN],
]);
const SYMBOLS = new Set(['`m.py`/', '`util.py`/', HELPER_FQN, MAIN_FQN, PRINT_FQN]);

/**
 * The definitions' points, exact as C-RESOLVE's symbolAt is since decision 193: each MODULE at 0:0,
 * `def helper():` at util.py 0:4 and `def main():` at m.py 3:4 (their name tokens).
 */
const POINTS = new Map([
  [`${SUITE_FILE} 0:0`, '`m.py`/'],
  [`${SUITE_UTIL} 0:0`, '`util.py`/'],
  [`${SUITE_UTIL} 0:4`, HELPER_FQN],
  [`${SUITE_FILE} 3:4`, MAIN_FQN],
]);

/** util.py's `__all__ = ['helper']`, a literal the file names nowhere else (decision 347f Q3 B). */
const UTIL_ALL: readonly string[] = ['helper'];

/**
 * A table: util.py's helper and m.py's main are module-level, util.py's exact `__all__` lists helper
 * alone, and print is the extractor's builtin.
 */
export const SUITE_DEFINITIONS: DefinitionLookup = {
  symbolAt: (filePath, row, column) => POINTS.get(`${filePath} ${String(row)}:${String(column)}`),
  symbolNamed: (filePath, name) => NAMED.get(`${filePath}\0${name}`),
  hasSymbol: (fqn) => SYMBOLS.has(fqn),
  isIndexed: (filePath) => filePath === SUITE_FILE || filePath === SUITE_UTIL,
  importBindings: () => [],
  dunderAll: (filePath) => (filePath === SUITE_UTIL ? UTIL_ALL : undefined),
  exactDunderAll: (filePath) => (filePath === SUITE_UTIL ? UTIL_ALL : undefined),
};

/** The calls and receivers sit in `def main():`'s body (decision 129: their scope is its id). */
const MAIN_METHOD = 'file:m.py:METHOD:main';

const nodeOf = (kind: 'CALL' | 'IMPORT', row: number) =>
  `file:m.py:${kind}:${kind === 'CALL' ? 'main' : '$root'}:${String(row)}`;

function importAt(row: number, column: number, binding: RefSite['importBinding']): RefSite {
  return {
    id: `${nodeOf('IMPORT', row)}#0`,
    nodeId: nodeOf('IMPORT', row),
    filePath: SUITE_FILE,
    kind: 'import',
    scope: '$root',
    position: { row, column },
    nameParts:
      binding?.imported === undefined ? (binding?.module.split('.') ?? []) : [binding.imported],
    ...(binding === undefined ? {} : { importBinding: binding }),
  };
}

function callAt(
  row: number,
  column: number,
  nameParts: readonly string[],
  builtin?: RefSite['builtin'],
): RefSite {
  return {
    id: nodeOf('CALL', row),
    nodeId: nodeOf('CALL', row),
    filePath: SUITE_FILE,
    kind: 'call',
    scope: MAIN_METHOD,
    position: { row, column },
    nameParts,
    ...(builtin === undefined ? {} : { builtin }),
  };
}

function receiverAt(row: number, kind: 'receiver' | 'receiver-type'): RefSite {
  return {
    id: `${nodeOf('CALL', row)}#${kind === 'receiver' ? 'recv' : 'type'}`,
    nodeId: nodeOf('CALL', row),
    filePath: SUITE_FILE,
    kind,
    scope: MAIN_METHOD,
    position: { row, column: 4 },
    nameParts: ['g'],
    declined: 'receiver-unknown',
  };
}

/** `class <cls>(<name>):` on its own row: the class's one positional base (decision 126). */
function baseAt(row: number, column: number, cls: string, nameParts: readonly string[]): RefSite {
  return {
    id: `file:m.py:TYPE_DECL:${cls}#base0`,
    nodeId: `file:m.py:TYPE_DECL:${cls}`,
    filePath: SUITE_FILE,
    kind: 'base',
    scope: '$root',
    position: { row, column },
    nameParts,
  };
}

/** `from util import helper` */
export const IMPORT_HELPER = importAt(0, 17, {
  module: 'util',
  relativeDepth: 0,
  imported: 'helper',
  local: 'helper',
});
/** `import os` */
export const IMPORT_OS = importAt(1, 7, { module: 'os', relativeDepth: 0, local: 'os' });
/** `from util import *` */
export const IMPORT_STAR = importAt(2, 17, {
  module: 'util',
  relativeDepth: 0,
  imported: '*',
  local: '*',
});
export const CALL_HELPER = callAt(4, 4, ['helper']);
/**
 * `print()`: m.py's `from util import *` may bind print, so the extractor carries 'wildcard'
 * (decision 347e); util.py's exact `__all__` does not list it, so CPython reaches the builtin.
 */
export const CALL_PRINT = callAt(5, 4, ['print'], 'wildcard');
export const CALL_GREET = callAt(6, 6, ['g', 'greet']);
export const RECEIVER = receiverAt(6, 'receiver');
export const RECEIVER_TYPE = receiverAt(6, 'receiver-type');
export const CALL_MISSING = callAt(7, 4, ['missing']);
export const CALL_MAIN = callAt(8, 4, ['main']);
/** `class K(helper):` (row 13), a base bound by the `$root` import of helper. */
export const BASE_HELPER = baseAt(13, 8, 'K', ['helper']);

/**
 * An import site with no binding, a call with no name parts, a call past the file's end, calls
 * whose one name is empty or holds U+0000 (no symbol can be named so: makeSymbolFqn refuses both),
 * and bases with no name parts or an empty name.
 */
export const ODD_SITES: readonly RefSite[] = [
  importAt(9, 0, undefined),
  callAt(10, 0, []),
  callAt(999, 0, ['helper']),
  callAt(11, 0, ['']),
  callAt(12, 0, ['a\u0000b']),
  baseAt(14, 0, 'Bare', []),
  baseAt(15, 0, 'Empty', ['']),
];

export function suiteFixture(): ResolverFixture {
  return {
    workspace: { rootPath: '/ws', definitions: SUITE_DEFINITIONS },
    filePath: SUITE_FILE,
    localSymbols: new Set(['`m.py`/', '`util.py`/', HELPER_FQN, MAIN_FQN]),
    refs: [
      IMPORT_HELPER,
      IMPORT_OS,
      IMPORT_STAR,
      CALL_HELPER,
      CALL_PRINT,
      CALL_GREET,
      RECEIVER,
      RECEIVER_TYPE,
      CALL_MISSING,
      CALL_MAIN,
      BASE_HELPER,
    ],
  };
}

// ── Helpers ──

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function differ(id: string, what: string, expected: unknown, got: unknown): readonly string[] {
  const e = JSON.stringify(expected);
  const g = JSON.stringify(got);
  return e === g ? [] : [`${id} ${what}: expected ${e}, got ${g}`];
}

async function opened(make: MakeResolver, f: ResolverFixture): Promise<Resolver> {
  const resolver = make();
  await resolver.open(f.workspace);
  return resolver;
}

async function batch(
  make: MakeResolver,
  f: ResolverFixture,
  refs: readonly RefSite[] = f.refs,
  ctx?: ResolveContext,
): Promise<{ readonly resolver: Resolver; readonly batch: ResolveBatch }> {
  const resolver = await opened(make, f);
  try {
    return { resolver, batch: await resolver.resolve(f.filePath, refs, ctx) };
  } finally {
    await resolver.close();
  }
}

/** Each answer with the site it answers (by refId; an answer for no site is skipped). */
function pairs(refs: readonly RefSite[], b: ResolveBatch) {
  const byId = new Map(refs.map((s) => [s.id, s]));
  return b.resolutions.flatMap((answer) => {
    const site = byId.get(answer.refId);
    return site === undefined ? [] : [{ site, answer }];
  });
}

const extension = (path: string): string => path.slice(path.lastIndexOf('.'));

// ── The cases ──

export const RESOLVER_CASES: readonly ResolverCase[] = [
  {
    id: 'INV-1',
    text: 'one answer per ref, same refIds, in ref order (the fixture, reversed, and empty)',
    async run(make, f) {
      const out: string[] = [];
      for (const refs of [f.refs, f.refs.toReversed(), []]) {
        const { batch: b } = await batch(make, f, refs);
        const got = b.resolutions.map((r) => r.refId);
        out.push(
          ...differ(
            'INV-1',
            `refIds of ${String(refs.length)}`,
            refs.map((s) => s.id),
            got,
          ),
        );
      }
      return out;
    },
  },
  {
    id: 'INV-2',
    text: 'a rank >= 2 answer only for a kind in capabilities.kinds',
    async run(make, f) {
      const { resolver, batch: b } = await batch(make, f);
      const kinds = new Set(resolver.capabilities.kinds);
      return pairs(f.refs, b)
        .filter(({ site, answer }) => RANK[answer.status] >= 2 && !kinds.has(site.kind))
        .map(
          ({ site, answer }) => `INV-2: ${site.id} ${answer.status} for undeclared ${site.kind}`,
        );
    },
  },
  {
    id: 'INV-6',
    text: 'resolve() before open() rejects workspace-not-open, never an all-unresolved answer',
    async run(make, f) {
      try {
        await make().resolve(f.filePath, f.refs);
      } catch (error) {
        const m = message(error);
        return m.startsWith('workspace-not-open') ? [] : [`INV-6: rejected with ${m}`];
      }
      return ['INV-6: resolve before open answered instead of rejecting'];
    },
  },
  {
    id: 'INV-8',
    text: 'odd sites (no binding, no name parts, past the end of the file) are answered, never rejected',
    async run(make, f) {
      try {
        const { batch: b } = await batch(make, f, ODD_SITES);
        const { batch: all } = await batch(make, f);
        const mute = [...b.resolutions, ...all.resolutions].filter(
          (r) => r.status === 'unresolved' && r.reason === undefined,
        );
        return [
          ...differ(
            'INV-8',
            'refIds',
            ODD_SITES.map((s) => s.id),
            b.resolutions.map((r) => r.refId),
          ),
          ...mute.map((r) => `INV-8: ${r.refId} unresolved without a reason`),
        ];
      } catch (error) {
        return [`INV-8: rejected with ${message(error)}`];
      }
    },
  },
  {
    id: 'INV-13',
    text: 'every target.fqn satisfies definitions.hasSymbol at return time',
    async run(make, f) {
      const { batch: b } = await batch(make, f);
      return b.resolutions
        .filter((r) => r.target !== undefined && !f.workspace.definitions.hasSymbol(r.target.fqn))
        .map((r) => `INV-13: ${r.refId} names ${r.target?.fqn ?? ''}, which hasSymbol denies`);
    },
  },
  {
    id: 'INV-31',
    text: 'candidates: on an ambiguous answer alone, two or more, distinct, in fqn order, the target among them, each with a SYMBOL',
    async run(make, f) {
      const { batch: b } = await batch(make, f);
      return b.resolutions.flatMap(({ refId, status, target, candidates }) => {
        if (candidates === undefined) return [];
        const fqns = candidates.map((c) => c.fqn);
        const out: string[] = [];
        if (status !== 'ambiguous') out.push(`INV-31: ${refId} ${status} carries candidates`);
        if (fqns.length < 2) out.push(`INV-31: ${refId} has ${String(fqns.length)} candidates`);
        if (fqns.some((fqn, i) => i > 0 && (fqns[i - 1] ?? '') >= fqn))
          out.push(`INV-31: ${refId} candidates are not distinct and in order: ${fqns.join(' ')}`);
        if (target === undefined || !fqns.includes(target.fqn))
          out.push(`INV-31: ${refId} target is no candidate`);
        for (const fqn of fqns)
          if (!f.workspace.definitions.hasSymbol(fqn))
            out.push(`INV-31: ${refId} names ${fqn}, which hasSymbol denies`);
        return out;
      });
    },
  },
  {
    id: 'INV-14',
    text: 'a site of a declared kind, in a declared extension, not out of scope by its specifier form, was inspected: never no-resolver',
    async run(make, f) {
      const { resolver, batch: b } = await batch(make, f);
      const { kinds, extensions } = resolver.capabilities;
      if (!extensions.includes(extension(f.filePath))) return [];
      return pairs(f.refs, b)
        .filter(
          ({ site, answer }) =>
            kinds.includes(site.kind) &&
            f.outOfScope?.has(site.id) !== true &&
            answer.reason === 'no-resolver',
        )
        .map(({ site }) => `INV-14: ${site.id} (${site.kind}) answered no-resolver`);
    },
  },
  {
    id: 'INV-20',
    text: 'an already-cancelled token yields a FULL array of cancelled answers, in ref order',
    async run(make, f) {
      const ctx = { token: { isCancellationRequested: true } };
      const { batch: b } = await batch(make, f, f.refs, ctx);
      const got = b.resolutions.map((r) => `${r.refId} ${r.status} ${r.reason ?? '-'}`);
      return differ(
        'INV-20',
        'answers',
        f.refs.map((s) => `${s.id} unresolved cancelled`),
        got,
      );
    },
  },
  {
    id: 'INV-22',
    text: 'run-to-run stable: two runs on one open resolver and a run on a fresh one agree',
    async run(make, f) {
      const resolver = await opened(make, f);
      const first = await resolver.resolve(f.filePath, f.refs);
      const second = await resolver.resolve(f.filePath, f.refs);
      await resolver.close();
      const { batch: fresh } = await batch(make, f);
      return [
        ...differ('INV-22', 'second run', first.resolutions, second.resolutions),
        ...differ('INV-22', 'fresh resolver', first.resolutions, fresh.resolutions),
      ];
    },
  },
  {
    id: 'vocabulary',
    text: 'only the shared statuses and reasons; resolvedBy named; confidence in [0, 1], 0 when rank <= 1',
    async run(make, f) {
      const { batch: b } = await batch(make, f);
      const statuses: readonly string[] = RESOLUTION_STATUS;
      return b.resolutions.flatMap((r) => {
        const out: string[] = [];
        if (!statuses.includes(r.status)) out.push(`vocabulary: ${r.refId} status ${r.status}`);
        if (r.reason !== undefined && !Object.hasOwn(REASONS, r.reason))
          out.push(`vocabulary: ${r.refId} reason ${r.reason}`);
        if (typeof r.resolvedBy !== 'string' || r.resolvedBy === '')
          out.push(`vocabulary: ${r.refId} has no resolvedBy`);
        if (!(r.confidence >= 0 && r.confidence <= 1))
          out.push(`vocabulary: ${r.refId} confidence ${String(r.confidence)}`);
        else if ((RANK[r.status] ?? 0) <= 1 && r.confidence !== 0)
          out.push(
            `vocabulary: ${r.refId} open (${r.status}) with confidence ${String(r.confidence)}`,
          );
        return out;
      });
    },
  },
  {
    id: 'shape',
    text: 'definition only on resolved/ambiguous (never external); those carry a definition or a target; an open answer names nothing',
    async run(make, f) {
      const { batch: b } = await batch(make, f);
      return b.resolutions.flatMap((r) => {
        const rank = RANK[r.status] ?? 0;
        const out: string[] = [];
        if (r.definition !== undefined && rank < 3)
          out.push(`shape: ${r.refId} ${r.status} carries a definition`);
        if (rank >= 3 && r.definition === undefined && r.target === undefined)
          out.push(`shape: ${r.refId} ${r.status} names no definition or target`);
        if (rank <= 1 && r.target !== undefined)
          out.push(`shape: ${r.refId} ${r.status} carries a target`);
        return out;
      });
    },
  },
  {
    id: 'self',
    text: 'a definition never equals the reference position itself (may_not: reason self)',
    async run(make, f) {
      const { batch: b } = await batch(make, f);
      return pairs(f.refs, b)
        .filter(({ site, answer: { definition: d } }) => {
          return (
            d !== undefined &&
            d.filePath === site.filePath &&
            d.position.row === site.position.row &&
            d.position.column === site.position.column
          );
        })
        .map(({ site }) => `self: ${site.id} answers its own position`);
    },
  },
  {
    id: 'paths',
    text: 'resolved/ambiguous paths are indexed, in the walker form; an external names no indexed file',
    async run(make, f) {
      const isIndexed = (p: WorkspacePath) => f.workspace.definitions.isIndexed(p);
      const { batch: b } = await batch(make, f);
      return b.resolutions.flatMap((r) => {
        const rank = RANK[r.status] ?? 0;
        const paths = [r.definition?.filePath, r.target?.filePath].filter((p) => p !== undefined);
        if (rank >= 3)
          return paths
            .filter((p) => !isIndexed(p))
            .map((p) => `paths: ${r.refId} names unindexed ${p}`);
        if (r.status !== 'external') return [];
        const local = r.target !== undefined && f.localSymbols.has(r.target.fqn);
        return [
          ...paths.filter((p) => isIndexed(p)).map((p) => `paths: ${r.refId} external inside ${p}`),
          ...(local ? [`paths: ${r.refId} external names local ${r.target?.fqn ?? ''}`] : []),
        ];
      });
    },
  },
  {
    id: 'lifecycle',
    text: 'status() names the resolver, a known state and a count; fileChanged and close settle',
    async run(make, f) {
      const resolver = make();
      const out: string[] = [];
      const check = (when: string) => {
        const st = resolver.status();
        if (st.resolverId !== resolver.id)
          out.push(`lifecycle: ${when} resolverId ${st.resolverId}`);
        if (!BACKENDS.has(st.state)) out.push(`lifecycle: ${when} state ${st.state}`);
        if (!Number.isInteger(st.restarts) || st.restarts < 0)
          out.push(`lifecycle: ${when} restarts ${String(st.restarts)}`);
      };
      check('before open');
      await resolver.open(f.workspace);
      check('open');
      await resolver.fileChanged(f.filePath, 'x = 1\n');
      await resolver.fileChanged(f.filePath, null);
      check('after fileChanged');
      await resolver.close();
      return out;
    },
  },
  {
    id: 'diagnostics',
    text: 'diagnostics name the resolver, the file and every site; timed-out sites are counted and degrade',
    async run(make, f) {
      const { resolver, batch: b } = await batch(make, f);
      const d = b.diagnostics;
      const out = [
        ...differ('diagnostics', 'resolverId', resolver.id, d.resolverId),
        ...differ('diagnostics', 'filePath', f.filePath, d.filePath),
        ...differ('diagnostics', 'siteCount', f.refs.length, d.siteCount),
      ];
      if (!BACKENDS.has(d.backend)) out.push(`diagnostics: backend ${d.backend}`);
      if (!(d.elapsedMs >= 0)) out.push(`diagnostics: elapsedMs ${String(d.elapsedMs)}`);
      if (
        !Number.isInteger(d.timedOutSites) ||
        d.timedOutSites < 0 ||
        d.timedOutSites > d.siteCount
      )
        out.push(`diagnostics: timedOutSites ${String(d.timedOutSites)}`);
      if (d.timedOutSites > 0 && !d.degraded)
        out.push('diagnostics: timed-out sites without degraded (INV-19)');
      return out;
    },
  },
];

/** One case's problems; a throw (outside INV-6/INV-8's own catch) is a problem too. */
export async function runResolverCase(
  c: ResolverCase,
  make: MakeResolver,
  fixture: ResolverFixture = suiteFixture(),
): Promise<readonly string[]> {
  try {
    return await c.run(make, fixture);
  } catch (error) {
    return [`${c.id}: threw ${message(error)}`];
  }
}

/** C-RESOLVE's `verifyResolverContract(name, make)`: every case's problems, each led by `name`. */
export async function verifyResolverContract(
  name: string,
  make: MakeResolver,
  fixture: ResolverFixture = suiteFixture(),
): Promise<readonly string[]> {
  const out: string[] = [];
  for (const c of RESOLVER_CASES) {
    for (const p of await runResolverCase(c, make, fixture)) out.push(`${name} ${p}`);
  }
  return out;
}
