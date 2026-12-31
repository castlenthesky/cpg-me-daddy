// LspCheckerLink (U8.1.1, U9.1.2), the body every checker link shares, on scripted servers: opening, the budgets,
// the readiness gate, restarts, cancellation, placeAnswer. Expected values come from link.ts's doc comments, the
// archive's nine behaviours and C-RESOLVE (INV-1..23, may_not), never from running it. What a link adds of its own
// is tested in ty.test.ts and ts-checker.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspacePath } from '@cpg/model';
import { wsPath } from '../../test/chain-contract';
import {
  askedAt,
  fakeLsp,
  link,
  loc,
  settle,
  type FakeLsp,
  type Handler,
} from '../../test/fake-lsp';
import {
  HELPER_FQN,
  MAIN_FQN,
  SUITE_DEFINITIONS,
  suiteFixture,
  verifyResolverContract,
} from '../../test/resolver-contract';
import type {
  DefinitionLookup,
  RefKind,
  RefSite,
  Resolution,
  ResolutionReason,
  ResolveBudget,
  ResolverCapabilities,
} from '../contract';
import {
  canonicalPath,
  DEFAULT_BUDGET,
  LspCheckerLink,
  placeAnswer,
  type LspLinkOptions,
  type OutsideKind,
} from './link';

const M = wsPath('m.py');
const UTIL = 'file:///ws/util.py';
const OTHER = 'file:///ws/other.py';
const MPY = 'file:///ws/m.py';
const OUTSIDE = 'file:///usr/lib/python3.12/os.py';
const INDEXED = new Set(['m.py', 'util.py', 'other.py']);
// other.py 2:6 is a definition's point (a class name token): the receiver-type answer the resolve
// tests script lands there, and since decision 193 an answer maps to a target only at such a point.
// Round two (review of cd88522): hasSymbol holds for that fqn too, as the real lookup's does for every
// fqn its symbolAt names (C-EXTRACT I9), so the target satisfies INV-13.
const LOOKUP: DefinitionLookup = {
  ...SUITE_DEFINITIONS,
  isIndexed: (p) => INDEXED.has(p),
  hasSymbol: (fqn) => fqn === '`other.py`/Shape#' || SUITE_DEFINITIONS.hasSymbol(fqn),
  symbolAt: (p, row, column) =>
    p === 'other.py' && row === 2 && column === 6
      ? '`other.py`/Shape#'
      : SUITE_DEFINITIONS.symbolAt(p, row, column),
};

const STDLIB_STUB = 'file:///opt/typeshed/stdlib/builtins.pyi';
const SITE_PACKAGE = 'file:///opt/homebrew/lib/python3.12/site-packages/bs4/element.py';

/** The least a link must say: it reads Python files, leaves whole-module imports, and names two places outside. */
class PlainLink extends LspCheckerLink {
  readonly id = 'plain';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.py', '.pyi'],
    kinds: ['call', 'import', 'receiver', 'receiver-type', 'base'],
    host: 'headless',
    maxConcurrentFiles: 1,
  };

  protected reads(filePath: WorkspacePath): boolean {
    return /\.pyi?$/.test(filePath);
  }

  protected override outside(uri: string): OutsideKind | undefined {
    return new Map([
      [STDLIB_STUB, 'builtin' as const],
      [SITE_PACKAGE, 'library' as const],
    ]).get(uri);
  }

  protected before({ importBinding }: RefSite): ResolutionReason | undefined {
    return importBinding !== undefined && importBinding.imported === undefined
      ? 'module-binding'
      : undefined;
  }
}

const made: PlainLink[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const r of made.splice(0)) await r.close();
});

function resolver(fake: FakeLsp, extra: Partial<LspLinkOptions> = {}): PlainLink {
  const r = new PlainLink({
    onWarning: () => {},
    host: fake.host,
    command: ['bp', '--stdio'],
    readText: async (path) => `# ${path}\n`,
    realpath: async (path) => path,
    ...extra,
  });
  made.push(r);
  return r;
}

async function opened(fake: FakeLsp, extra: Partial<LspLinkOptions> = {}, root = '/ws') {
  const r = resolver(fake, extra);
  await r.open({ rootPath: root, definitions: LOOKUP });
  return r;
}

function site(row: number, column: number, kind: RefKind = 'call'): RefSite {
  const id = `${kind}@${String(row)}:${String(column)}`;
  return {
    id,
    nodeId: id,
    filePath: M,
    kind,
    scope: '$root',
    position: { row, column },
    nameParts: ['x'],
  };
}

/** Definitions answered from a table keyed `row:column` (`type row:column` for typeDefinition). */
function table(rows: Readonly<Record<string, unknown>>): Handler {
  return (method, params) => {
    if (method !== 'textDocument/definition' && method !== 'textDocument/typeDefinition')
      return undefined;
    const key = `${method === 'textDocument/typeDefinition' ? 'type ' : ''}${askedAt(params)}`;
    return { result: rows[key] ?? null };
  };
}

const line = (r: Resolution): string => {
  const d = r.definition;
  const at =
    d === undefined ? '-' : `${d.filePath} ${String(d.position.row)}:${String(d.position.column)}`;
  return `${r.status} ${r.reason ?? '-'} ${at} ${String(r.confidence)}`;
};
const lines = (rs: readonly Resolution[]): string[] => rs.map(line);
const methods = (fake: FakeLsp, server = 0) =>
  fake.requests.filter((q) => q.server === server).map((q) => `${q.method} ${askedAt(q.params)}`);
const budget = (perSiteMs: number, perFileMs: number, warmupMs = 4000): ResolveBudget => ({
  perSiteMs,
  perFileMs,
  warmupMs,
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  const parts: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((resolve) => (parts.resolve = resolve));
  return { promise, resolve: (value) => parts.resolve?.(value) };
}

/** Definitions held until `open()`: the cap test sees every request in flight at once. */
function gated() {
  const gate = deferred<undefined>();
  const handler: Handler = (method) =>
    method === 'textDocument/definition' ? gate.promise.then(() => ({ result: null })) : undefined;
  return { handler, open: () => gate.resolve(undefined) };
}

const later = (ms: number, result: unknown) =>
  new Promise<{ result: unknown }>((resolve) => setTimeout(() => resolve({ result }), ms));
/** A read that takes 300 ms (fake timers). */
const slowRead = () => new Promise<string>((resolve) => setTimeout(() => resolve('src'), 300));
const tokenOf = (kind: string) => ({
  jsonrpc: '2.0',
  method: '$/progress',
  params: { token: 1, value: { kind } },
});
const hang: Handler = (method) => (method === 'textDocument/definition' ? 'hang' : undefined);
const rootReal = async (p: string) => (p === '/tmp/ws' ? '/private/tmp/ws' : p);
const rootRefused = async (p: string) =>
  p === '/tmp/ws' ? Promise.reject(new Error('EACCES')) : p;

/** One hanging site under fake timers: the batch's elapsedMs is the per-site budget it ran under. */
async function timedAt(r: PlainLink, ctxBudget?: ResolveBudget): Promise<number> {
  const pending = r.resolve(
    M,
    [site(4, 4)],
    ctxBudget === undefined ? undefined : { budget: ctxBudget },
  );
  await vi.advanceTimersByTimeAsync(1000);
  return (await pending).diagnostics.elapsedMs;
}

// ── C-RESOLVE's resolver suite on a scripted server: m.py and util.py of the suite fixture ──

const SUITE_ANSWERS = table({
  '0:17': [loc(UTIL, 0, 4)],
  '1:7': [loc(OUTSIDE, 0, 0)],
  '4:4': [link(UTIL, [0, 0], [0, 4])],
  '5:4': [
    loc('file:///typeshed/builtins.pyi', 100, 4),
    loc('file:///typeshed/builtins.pyi', 120, 4),
  ],
  '6:6': [loc(UTIL, 0, 4), loc(MPY, 3, 4)],
  '6:4': [loc(MPY, 6, 4)],
  'type 6:4': [loc(UTIL, 0, 4)],
  '8:4': [loc(MPY, 3, 4)],
  '13:8': loc(UTIL, 0, 4),
});

describe('verifyResolverContract (C-RESOLVE suite) on a scripted server', () => {
  it('conforms', async () => {
    const fake = fakeLsp(SUITE_ANSWERS);
    expect(await verifyResolverContract('plain', () => resolver(fake))).toEqual([]);
  });

  it('answers the suite fixture as link.ts says (the cases are not vacuous)', async () => {
    const f = suiteFixture();
    const r = resolver(fakeLsp(SUITE_ANSWERS));
    await r.open(f.workspace);
    const { resolutions } = await r.resolve(f.filePath, f.refs);
    expect(lines(resolutions)).toEqual([
      'resolved - util.py 0:4 1',
      // import os, a whole-module site: python-path's to answer, never asked (decision 305 A)
      'unresolved module-binding - 0',
      'unresolved no-definition - 0',
      'resolved - util.py 0:4 1',
      'unresolved no-definition - 0',
      'ambiguous - util.py 0:4 0.5',
      'unresolved self - 0',
      'resolved - util.py 0:4 1',
      'unresolved no-definition - 0',
      'resolved - m.py 3:4 1',
      'resolved - util.py 0:4 1',
    ]);
    // decision 193: every answered location is a definition's point, so each answer names its target
    // (INV-13: an fqn of the set); the ambiguous one names its first location's
    expect(resolutions.map((x) => x.target?.fqn ?? '-')).toEqual([
      HELPER_FQN,
      '-',
      '-',
      HELPER_FQN,
      '-',
      HELPER_FQN,
      '-',
      HELPER_FQN,
      '-',
      MAIN_FQN,
      HELPER_FQN,
    ]);
    expect(new Set(resolutions.map((x) => x.resolvedBy))).toEqual(new Set(['plain']));
  });
});

describe('the link', () => {
  it('the budget it has when nobody gives one', () => {
    expect(DEFAULT_BUDGET).toEqual({ perSiteMs: 250, perFileMs: 900, warmupMs: 4000 });
  });

  it('open starts the server through the host (INV-18); status follows it; close stops it', async () => {
    const fake = fakeLsp();
    const r = resolver(fake);
    expect(r.status()).toEqual({ resolverId: 'plain', state: 'stopped', restarts: 0 });
    await expect(r.resolve(M, [site(4, 4)])).rejects.toThrow('workspace-not-open');
    await expect(r.resolve(M, [])).rejects.toThrow('workspace-not-open');
    await r.open({ rootPath: '/ws/', definitions: LOOKUP });
    expect(fake.servers.map((s) => [s.command, s.args])).toEqual([['bp', ['--stdio']]]);
    await settle();
    expect(fake.requests[0]?.params).toMatchObject({ rootUri: 'file:///ws' });
    expect(r.status()).toEqual({ resolverId: 'plain', state: 'ready', restarts: 0 });
    await r.close();
    expect(r.status().state).toBe('stopped');
    expect(fake.events).toEqual(['kill 0']);
    await expect(r.resolve(M, [site(4, 4)])).rejects.toThrow('workspace-not-open');
    await expect(r.resolve(M, [])).rejects.toThrow('workspace-not-open');
  });

  it('options.restartBudget reaches the server: with 1, the first exit degrades it (review r2)', async () => {
    const fake = fakeLsp();
    const r = await opened(fake, { restartBudget: 1 });
    await settle();
    fake.servers[0]?.exit(1);
    await settle();
    expect(r.status()).toEqual({
      resolverId: 'plain',
      state: 'degraded',
      restarts: 0,
      lastError: { message: 'language server exited with code 1' },
    });
    expect(fake.servers).toHaveLength(1);
  });

  it('diagnostics of a plain batch', async () => {
    const r = await opened(fakeLsp(table({ '4:4': [loc(UTIL, 0, 4)] })));
    const { diagnostics: d } = await r.resolve(M, [site(4, 4), site(5, 4)]);
    expect({ ...d, elapsedMs: 0 }).toEqual({
      resolverId: 'plain',
      filePath: 'm.py',
      siteCount: 2,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    });
    expect(d.elapsedMs).toBeGreaterThanOrEqual(0);
  });
});

describe('before asking', () => {
  it('no refs: no answers; a cancelled token: all cancelled; another language: unsupported-language', async () => {
    const read: string[] = [];
    const fake = fakeLsp(table({ '4:4': [loc(UTIL, 0, 4)] }));
    const r = await opened(fake, { readText: async (p) => (read.push(p), '') });
    const token = { isCancellationRequested: true };
    const sites = [site(4, 4), site(5, 4)];
    expect((await r.resolve(M, [])).resolutions).toEqual([]);
    expect(lines((await r.resolve(M, sites, { token })).resolutions)).toEqual([
      'unresolved cancelled - 0',
      'unresolved cancelled - 0',
    ]);
    const ts = await r.resolve(wsPath('a.ts'), sites);
    expect(ts.resolutions.map((x) => x.reason)).toEqual([
      'unsupported-language',
      'unsupported-language',
    ]);
    // A site nobody asked the server about is not one it left without an answer.
    expect(ts.diagnostics.degraded).toBe(false);
    expect((await r.resolve(M, sites, { token })).diagnostics.degraded).toBe(false);
    expect([read, methods(fake), fake.notifications.map((n) => n.method)]).toEqual([
      [],
      ['initialize -'],
      ['initialized'],
    ]);
  });

  it('a cancelled token and another language answer before the gate: no wait, no backend-unavailable (review r2)', async () => {
    const token = { isCancellationRequested: true };
    const dead = fakeLsp();
    dead.spawnErrors.push(new Error('x'), new Error('x'), new Error('x'));
    const rd = await opened(dead);
    await settle();
    expect(rd.status().state).toBe('degraded');
    expect(lines((await rd.resolve(M, [site(4, 4)], { token })).resolutions)).toEqual([
      'unresolved cancelled - 0',
    ]);
    expect((await rd.resolve(wsPath('a.ts'), [site(4, 4)])).resolutions[0]?.reason).toBe(
      'unsupported-language',
    );

    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? 'hang' : undefined));
    const r = await opened(fake);
    const answers: string[] = [];
    const record = (b: { readonly resolutions: readonly Resolution[] }) =>
      answers.push(...b.resolutions.map((x) => x.reason ?? '-'));
    void r.resolve(M, [site(4, 4)], { token }).then(record);
    void r.resolve(wsPath('a.ts'), [site(4, 4)]).then(record);
    await vi.advanceTimersByTimeAsync(1);
    expect(answers.toSorted()).toEqual(['cancelled', 'unsupported-language']);
    expect([r.status().state, fake.events]).toEqual(['starting', []]);
  });

  it('a .pyi file is Python too: read, opened, asked; fileChanged forwards it (review r2)', async () => {
    const read: string[] = [];
    const fake = fakeLsp(table({ '4:4': [loc(UTIL, 0, 4)] }));
    const r = await opened(fake, { readText: async (p) => (read.push(p), 'stub') });
    const stub = wsPath('m.pyi');
    await r.fileChanged(wsPath('util.pyi'), 'u');
    const { resolutions } = await r.resolve(stub, [{ ...site(4, 4), filePath: stub }]);
    expect(lines(resolutions)).toEqual(['resolved - util.py 0:4 1']);
    expect(read).toEqual(['/ws/m.pyi']);
    const opens = fake.notifications.filter((x) => x.method === 'textDocument/didOpen');
    expect(opens.map((x) => x.params)).toEqual([
      {
        textDocument: {
          uri: 'file:///ws/util.pyi',
          languageId: 'python',
          version: 1,
          text: 'u',
        },
      },
      {
        textDocument: {
          uri: 'file:///ws/m.pyi',
          languageId: 'python',
          version: 1,
          text: 'stub',
        },
      },
    ]);
    expect(fake.requests.at(-1)?.params).toEqual({
      textDocument: { uri: 'file:///ws/m.pyi' },
      position: { line: 4, character: 4 },
    });
  });

  it('reads the file once, opens it before the first request, asks each site with its method', async () => {
    const read: string[] = [];
    const fake = fakeLsp(table({ '4:4': [loc(UTIL, 0, 4)], 'type 6:4': [loc(OTHER, 2, 6)] }));
    const r = await opened(fake, { readText: async (p) => (read.push(p), 'src') }, '/ws/');
    const first = await r.resolve(M, [
      site(4, 4),
      site(6, 4, 'receiver-type'),
      site(6, 4, 'receiver'),
    ]);
    expect(lines(first.resolutions)).toEqual([
      'resolved - util.py 0:4 1',
      'resolved - other.py 2:6 1',
      'unresolved no-definition - 0',
    ]);
    await r.resolve(M, [site(4, 4)]);
    expect(read).toEqual(['/ws/m.py']);
    expect(fake.notifications.map((n) => n.params)).toEqual([
      {},
      { textDocument: { uri: MPY, languageId: 'python', version: 1, text: 'src' } },
    ]);
    expect(methods(fake)).toEqual([
      'initialize -',
      'textDocument/definition 4:4',
      'textDocument/typeDefinition 6:4',
      'textDocument/definition 6:4',
      'textDocument/definition 4:4',
    ]);
    expect(fake.requests[1]?.params).toEqual({
      textDocument: { uri: MPY },
      position: { line: 4, character: 4 },
    });
  });

  it('a document fileChanged sets while the file is read wins over the read text', async () => {
    const read = deferred<string>();
    const fake = fakeLsp(table({}));
    const r = await opened(fake, { readText: () => read.promise });
    const pending = r.resolve(M, [site(4, 4)]);
    await settle();
    await r.fileChanged(M, 'edited');
    read.resolve('on disk');
    await pending;
    const texts = fake.notifications.map((n) => JSON.stringify(n.params));
    expect(texts.filter((t) => t.includes('on disk'))).toEqual([]);
    expect(texts.filter((t) => t.includes('edited'))).toHaveLength(1);
  });

  it('a read that rejects: every site provider-error, nothing asked', async () => {
    const fake = fakeLsp(table({ '4:4': [loc(UTIL, 0, 4)] }));
    const r = await opened(fake, { readText: () => Promise.reject(new Error('EACCES')) });
    const { resolutions, diagnostics } = await r.resolve(M, [site(4, 4), site(5, 4)]);
    expect(resolutions.map((x) => x.reason)).toEqual(['provider-error', 'provider-error']);
    expect(diagnostics.degraded).toBe(true);
    expect(methods(fake)).toEqual(['initialize -']);
  });
});

// ── The nine behaviours on one answer: placeAnswer, for a call at m.py 4:4 ──

// Controller decision 193 (C-RESOLVE amendment, BMO-156): each kept location maps through the exact
// symbolAt. When every one maps, the answer carries `target`: the fqn of the first location, in its file
// (INV-13: an fqn the lookup read from the set). When any one maps to nothing (a parameter, a loop
// target, a statement keyword, a point two definers share), the answer is the miss: unresolved
// no-definition (decision 147's precedent), not-warm while warming (C-RESOLVE may_not). The points
// below are the lookup double's: every other indexed position is on no definition's point.
const POINTS = new Map<string, string>([
  ['util.py 0:4', '`util.py`/helper().'],
  ['util.py 0:9', '`util.py`/nine().'],
  ['util.py 1:4', '`util.py`/one().'],
  ['util.py 3:0', '`util.py`/Three#'],
  ['util.py 4:4', '`util.py`/four().'],
  // round two: a second definition point of helper's one SYMBOL (a property's setter defines its
  // getter's), so two distinct locations name one fqn
  ['util.py 6:4', '`util.py`/helper().'],
  ['other.py 1:2', '`other.py`/h().'],
  ['other.py 2:4', '`other.py`/g().'],
  ['m.py 5:4', '`m.py`/f().'],
]);
const pointAt = (p: WorkspacePath, row: number, column: number): string | undefined =>
  POINTS.get(`${p} ${String(row)}:${String(column)}`);

/** `line`, then the target as `fqn@file`, or `-`. */
const placed = (r: Resolution): string =>
  `${line(r)} ${r.target === undefined ? '-' : `${r.target.fqn}@${r.target.filePath ?? '?'}`}`;

const AT = site(4, 4);
const PLACE: readonly (readonly [string, unknown, string])[] = [
  ['null', null, 'unresolved no-definition - 0 -'],
  ['an empty array', [], 'unresolved no-definition - 0 -'],
  ['a Location', [loc(UTIL, 0, 4)], 'resolved - util.py 0:4 1 `util.py`/helper().@util.py'],
  [
    'one Location, not in an array',
    loc(UTIL, 0, 4),
    'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
  ],
  [
    'a LocationLink: targetSelectionRange',
    [link(UTIL, [0, 0], [0, 4])],
    'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
  ],
  [
    'a LocationLink with no selection: targetRange',
    [link(UTIL, [3, 0])],
    'resolved - util.py 3:0 1 `util.py`/Three#@util.py',
  ],
  ['outside the workspace', [loc(OUTSIDE, 0, 0)], 'unresolved no-definition - 0 -'],
  [
    'in the root, not indexed',
    [loc('file:///ws/lib/x.py', 0, 4)],
    'unresolved no-definition - 0 -',
  ],
  ['not a file URI', [loc('untitled:Untitled-1', 0, 0)], 'unresolved no-definition - 0 -'],
  ['itself', [loc(MPY, 4, 4)], 'unresolved self - 0 -'],
  [
    'itself and another',
    [loc(MPY, 4, 4), loc(UTIL, 0, 4)],
    'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
  ],
  ['itself and outside', [loc(MPY, 4, 4), loc(OUTSIDE, 0, 0)], 'unresolved no-definition - 0 -'],
  // decision 193: an indexed landing on no definition's point (here the next column: a parameter
  // or a loop target in real code) is no-definition, never the definition around it
  ['the next column of its own file', [loc(MPY, 4, 5)], 'unresolved no-definition - 0 -'],
  ['the next row of its own file', [loc(MPY, 5, 4)], 'resolved - m.py 5:4 1 `m.py`/f().@m.py'],
  [
    'its position in another file',
    [loc(UTIL, 4, 4)],
    'resolved - util.py 4:4 1 `util.py`/four().@util.py',
  ],
  [
    'two files',
    [loc(UTIL, 0, 4), loc(OTHER, 2, 4)],
    'ambiguous - util.py 0:4 0.5 `util.py`/helper().@util.py',
  ],
  [
    'two files, the other first',
    [loc(OTHER, 2, 4), loc(UTIL, 0, 4)],
    'ambiguous - other.py 2:4 0.5 `other.py`/g().@other.py',
  ],
  [
    'one file, two columns',
    [loc(UTIL, 0, 4), loc(UTIL, 0, 9)],
    'ambiguous - util.py 0:4 0.5 `util.py`/helper().@util.py',
  ],
  [
    'one file, two rows',
    [loc(UTIL, 0, 4), loc(UTIL, 1, 4)],
    'ambiguous - util.py 0:4 0.5 `util.py`/helper().@util.py',
  ],
  [
    'the same place twice',
    [loc(UTIL, 0, 4), loc(UTIL, 0, 4)],
    'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
  ],
  [
    'outside, then indexed',
    [loc(OUTSIDE, 0, 0), loc(UTIL, 0, 4)],
    'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
  ],
  // round two (review of cd88522): ambiguity counts distinct kept locations, not distinct fqns
  [
    'two locations, one fqn',
    [loc(UTIL, 0, 4), loc(UTIL, 6, 4)],
    'ambiguous - util.py 0:4 0.5 `util.py`/helper().@util.py',
  ],
  // round two: an in-root location the lookup does not index is dropped before any mapping
  [
    'in the root not indexed, then a mapped one',
    [loc('file:///ws/lib/x.py', 0, 4), loc(UTIL, 0, 4)],
    'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
  ],
  // decision 193: every kept location must map; one that does not makes the whole answer the miss
  ['an indexed location on no point', [loc(UTIL, 2, 0)], 'unresolved no-definition - 0 -'],
  [
    'a mapped location, then one on no point',
    [loc(UTIL, 0, 4), loc(UTIL, 2, 0)],
    'unresolved no-definition - 0 -',
  ],
  [
    'a location on no point, then a mapped one',
    [loc(UTIL, 2, 0), loc(UTIL, 0, 4)],
    'unresolved no-definition - 0 -',
  ],
  [
    'itself, then a location on no point',
    [loc(MPY, 4, 4), loc(UTIL, 2, 0)],
    'unresolved no-definition - 0 -',
  ],
  [
    'outside, then a location on no point',
    [loc(OUTSIDE, 0, 0), loc(UTIL, 2, 0)],
    'unresolved no-definition - 0 -',
  ],
  ['a name token column on another row', [loc(UTIL, 2, 4)], 'unresolved no-definition - 0 -'],
  ['a number', 5, 'unresolved provider-error - 0 -'],
  ['an array holding junk', [loc(UTIL, 0, 4), 'junk'], 'unresolved provider-error - 0 -'],
  [
    'a range with no character',
    [{ uri: UTIL, range: { start: { line: 0 } } }],
    'unresolved provider-error - 0 -',
  ],
  ['a link with no range', [{ targetUri: UTIL }], 'unresolved provider-error - 0 -'],
  [
    'a uri that is not a string',
    [{ uri: 7, range: { start: { line: 0, character: 0 } } }],
    'unresolved provider-error - 0 -',
  ],
];

const placeContext = (warming: boolean) => ({
  canonical: (uri: string) =>
    canonicalPath(uri, {
      rootPath: '/ws',
      realRoot: '/ws',
      realpath: (p) => Promise.reject(new Error(p)),
    }),
  isIndexed: (p: WorkspacePath) => INDEXED.has(p),
  symbolAt: pointAt,
  warming,
  resolvedBy: 'plain',
});
const warmLine = async (result: unknown) =>
  placed(await placeAnswer(AT, result, placeContext(true)));

describe('placeAnswer', () => {
  it.each(PLACE)('%s', async (_name, result, expected) => {
    expect(placed(await placeAnswer(AT, result, placeContext(false)))).toBe(expected);
  });

  it('the resolved and ambiguous shapes, exactly, each with its target (decision 193)', async () => {
    expect(await placeAnswer(AT, [loc(UTIL, 0, 4)], placeContext(false))).toStrictEqual({
      refId: AT.id,
      status: 'resolved',
      definition: { filePath: 'util.py', position: { row: 0, column: 4 } },
      target: { fqn: '`util.py`/helper().', filePath: 'util.py' },
      resolvedBy: 'plain',
      confidence: 1,
    });
    expect(
      await placeAnswer(AT, [loc(UTIL, 0, 4), loc(OTHER, 1, 2)], placeContext(false)),
    ).toStrictEqual({
      refId: AT.id,
      status: 'ambiguous',
      definition: { filePath: 'util.py', position: { row: 0, column: 4 } },
      target: { fqn: '`util.py`/helper().', filePath: 'util.py' },
      // BMO-266 (INV-31): every location's symbol, in fqn order, not the server's.
      candidates: [
        { fqn: '`other.py`/h().', filePath: 'other.py' },
        { fqn: '`util.py`/helper().', filePath: 'util.py' },
      ],
      resolvedBy: 'plain',
      confidence: 0.5,
    });
  });

  // BMO-266: the third location is helper's second definition point (one SYMBOL), so it adds nothing.
  it('every location is a candidate, each fqn once; locations of one fqn give no candidates key', async () => {
    const three = [loc(UTIL, 4, 4), loc(UTIL, 0, 4), loc(UTIL, 6, 4), loc(OTHER, 2, 4)];
    const many = await placeAnswer(AT, three, placeContext(false));
    expect(many.target).toStrictEqual({ fqn: '`util.py`/four().', filePath: 'util.py' });
    expect(many.candidates).toStrictEqual([
      { fqn: '`other.py`/g().', filePath: 'other.py' },
      { fqn: '`util.py`/four().', filePath: 'util.py' },
      { fqn: '`util.py`/helper().', filePath: 'util.py' },
    ]);
    expect(
      await placeAnswer(AT, [loc(UTIL, 0, 4), loc(UTIL, 6, 4)], placeContext(false)),
    ).toStrictEqual({
      refId: AT.id,
      status: 'ambiguous',
      definition: { filePath: 'util.py', position: { row: 0, column: 4 } },
      target: { fqn: '`util.py`/helper().', filePath: 'util.py' },
      resolvedBy: 'plain',
      confidence: 0.5,
    });
  });

  it('a location on no point is the miss exactly: no definition, no target (decision 193)', async () => {
    expect(await placeAnswer(AT, [loc(UTIL, 2, 0)], placeContext(false))).toStrictEqual(
      await placeAnswer(AT, null, placeContext(false)),
    );
    const miss = await placeAnswer(AT, [loc(UTIL, 0, 4), loc(UTIL, 2, 0)], placeContext(false));
    expect([miss.definition, miss.target, miss.status, miss.reason]).toEqual([
      undefined,
      undefined,
      'unresolved',
      'no-definition',
    ]);
  });

  it('asks symbolAt with the canonical path and the location start, for each kept location', async () => {
    const asked: string[] = [];
    await placeAnswer(AT, [loc(MPY, 4, 4), loc(OUTSIDE, 0, 0), link(OTHER, [9, 9], [2, 4])], {
      ...placeContext(false),
      symbolAt: (p: WorkspacePath, row: number, column: number) => {
        asked.push(`${p} ${String(row)}:${String(column)}`);
        return pointAt(p, row, column);
      },
    });
    expect(asked).toEqual(['other.py 2:4']);
  });

  it('while warming, a no-definition is not-warm; other answers stand', async () => {
    expect([
      await warmLine(null),
      await warmLine([loc(OUTSIDE, 0, 0)]),
      await warmLine([loc(MPY, 4, 4)]),
      await warmLine([loc(UTIL, 0, 4)]),
      await warmLine(5),
      // decision 193: a location on no point while warming is not-warm (the may_not), never no-definition
      await warmLine([loc(UTIL, 2, 0)]),
      await warmLine([loc(UTIL, 0, 4), loc(UTIL, 2, 0)]),
    ]).toEqual([
      'unresolved not-warm - 0 -',
      'unresolved not-warm - 0 -',
      'unresolved self - 0 -',
      'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
      'unresolved provider-error - 0 -',
      'unresolved not-warm - 0 -',
      'unresolved not-warm - 0 -',
    ]);
  });
});

describe('canonicalPath: the walker literal form, async (the archive realpathSync hazard)', () => {
  const REAL = new Map([
    ['/home/u/link/a.py', '/private/tmp/ws/a.py'],
    ['/private/tmp/ws/pkg/b.py', '/private/tmp/ws/pkg/b.py'],
    ['/usr/lib/os.py', '/usr/lib/os.py'],
  ]);
  const ROWS: readonly (readonly [string, string, string | undefined])[] = [
    ['/tmp/ws', 'file:///tmp/ws/util.py', 'util.py'],
    ['/tmp/ws/', 'file:///tmp/ws/util.py', 'util.py'],
    ['/tmp/ws', 'file:///tmp/ws', '.'],
    ['/tmp/ws', 'file:///tmp/ws/a%20b.py', 'a b.py'],
    ['/tmp/ws', 'file:///private/tmp/ws/pkg/b.py', 'pkg/b.py'],
    ['/tmp/ws', 'file:///home/u/link/a.py', 'a.py'],
    ['/tmp/ws', 'file:///tmp/wsx/a.py', undefined],
    ['/tmp/ws', 'file:///usr/lib/os.py', undefined],
    ['/tmp/ws', 'untitled:Untitled-1', undefined],
    ['/tmp/ws', 'not a uri', undefined],
    // review r2: a file: URI fileURLToPath refuses, and an under-root path toWorkspacePath refuses
    ['/tmp/ws', 'file://remote/ws/a.py', undefined],
    ['/tmp/ws', 'file:///tmp/ws/a%2Fb.py', undefined],
    ['/tmp/ws', 'file:///tmp/ws//a.py', undefined],
  ];

  it('maps each URI, and calls realpath only off the literal root', async () => {
    const asked: string[] = [];
    const realpath = async (p: string) => {
      asked.push(p);
      const real = REAL.get(p);
      if (real === undefined) throw new Error(`ENOENT ${p}`);
      return real;
    };
    const got = [];
    for (const [rootPath, uri] of ROWS)
      got.push(await canonicalPath(uri, { rootPath, realRoot: '/private/tmp/ws', realpath }));
    expect(got).toEqual(ROWS.map(([, , expected]) => expected));
    expect(asked).toEqual([
      '/private/tmp/ws/pkg/b.py',
      '/home/u/link/a.py',
      '/tmp/wsx/a.py',
      '/usr/lib/os.py',
    ]);
  });

  it('through the resolver: the root realpath taken at open spells a symlinked answer in the root form', async () => {
    const answer = table({ '4:4': [loc('file:///private/tmp/ws/util.py', 0, 4)] });
    const r = await opened(fakeLsp(answer), { realpath: rootReal }, '/tmp/ws');
    expect(lines((await r.resolve(M, [site(4, 4)])).resolutions)).toEqual([
      'resolved - util.py 0:4 1',
    ]);

    const r2 = await opened(fakeLsp(answer), { realpath: rootRefused }, '/tmp/ws');
    expect(lines((await r2.resolve(M, [site(4, 4)])).resolutions)).toEqual([
      'unresolved no-definition - 0',
    ]);
  });
});

describe('concurrency and cancellation', () => {
  const thirty = Array.from({ length: 30 }, (_, i) => site(i, 0));

  it.each([
    [undefined, 12],
    [3, 3],
  ])(
    'concurrency %s: at most %i requests in flight, every site asked once',
    async (concurrency, cap) => {
      const g = gated();
      const fake = fakeLsp(g.handler);
      const r = await opened(fake, concurrency === undefined ? {} : { concurrency });
      const pending = r.resolve(M, thirty, { budget: budget(60_000, 60_000) });
      await settle(60);
      expect(fake.load.inFlight).toBe(cap);
      g.open();
      const { resolutions } = await pending;
      expect(fake.load.max).toBe(cap);
      expect(methods(fake).toSorted()).toEqual(
        [
          'initialize -',
          ...thirty.map((s) => `textDocument/definition ${String(s.position.row)}:0`),
        ].toSorted(),
      );
      expect(new Set(resolutions.map((x) => x.reason))).toEqual(new Set(['no-definition']));
    },
  );

  it('a slow site holds only its own worker: a pool, not chunks (review r2)', async () => {
    const gate = deferred<undefined>();
    const fake = fakeLsp((method, params) =>
      method !== 'textDocument/definition'
        ? undefined
        : askedAt(params) === '0:0'
          ? gate.promise.then(() => ({ result: null }))
          : { result: null },
    );
    const r = await opened(fake, { concurrency: 2 });
    const four = [site(0, 0), site(1, 0), site(2, 0), site(3, 0)];
    const pending = r.resolve(M, four, { budget: budget(60_000, 60_000) });
    await settle(60);
    expect(methods(fake)).toEqual([
      'initialize -',
      'textDocument/definition 0:0',
      'textDocument/definition 1:0',
      'textDocument/definition 2:0',
      'textDocument/definition 3:0',
    ]);
    gate.resolve(undefined);
    const { resolutions } = await pending;
    expect(resolutions.map((x) => x.reason)).toEqual([
      'no-definition',
      'no-definition',
      'no-definition',
      'no-definition',
    ]);
    expect(fake.load.max).toBe(2);
  });

  it('a token cancelled during a request: every site not yet asked is cancelled (INV-20)', async () => {
    const token = { isCancellationRequested: false };
    const fake = fakeLsp((method) => {
      if (method !== 'textDocument/definition') return undefined;
      token.isCancellationRequested = true;
      return { result: [loc(UTIL, 0, 4)] };
    });
    const r = await opened(fake, { concurrency: 1 });
    const { resolutions } = await r.resolve(M, [site(4, 4), site(5, 4), site(6, 4)], { token });
    expect(lines(resolutions)).toEqual([
      'resolved - util.py 0:4 1',
      'unresolved cancelled - 0',
      'unresolved cancelled - 0',
    ]);
    expect(methods(fake)).toEqual(['initialize -', 'textDocument/definition 4:4']);
  });
});

describe('budgets (INV-19) and the readiness gate', () => {
  it('perFileMs: sites past the deadline time out, asked or not; counted, and degraded', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) =>
      method === 'textDocument/definition' ? later(400, [loc(UTIL, 0, 4)]) : undefined,
    );
    const r = await opened(fake, { concurrency: 1 });
    const sites = [site(1, 0), site(2, 0), site(3, 0), site(4, 0), site(5, 0)];
    const pending = r.resolve(M, sites, { budget: budget(1000, 900) });
    await vi.advanceTimersByTimeAsync(900);
    const { resolutions, diagnostics } = await pending;
    expect(lines(resolutions)).toEqual([
      'resolved - util.py 0:4 1',
      'resolved - util.py 0:4 1',
      'unresolved timeout - 0',
      'unresolved timeout - 0',
      'unresolved timeout - 0',
    ]);
    expect(diagnostics).toMatchObject({
      timedOutSites: 3,
      degraded: true,
      backend: 'ready',
      elapsedMs: 900,
    });
    expect(methods(fake)).toHaveLength(4);
  });

  it('perSiteMs: a site that never answers times out while the others answer', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method, params) =>
      method !== 'textDocument/definition'
        ? undefined
        : askedAt(params) === '5:4'
          ? 'hang'
          : { result: [loc(UTIL, 0, 4)] },
    );
    const r = await opened(fake);
    let done = false;
    const pending = r.resolve(M, [site(4, 4), site(5, 4), site(6, 4)], {
      budget: budget(250, 900),
    });
    void pending.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(249);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { resolutions, diagnostics } = await pending;
    expect(resolutions.map((x) => x.reason ?? x.status)).toEqual([
      'resolved',
      'timeout',
      'resolved',
    ]);
    expect(diagnostics).toMatchObject({ timedOutSites: 1, degraded: true, elapsedMs: 250 });
  });

  it('perFileMs runs from after the gate and the read, elapsedMs from the call (review r2)', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) =>
      method === 'initialize'
        ? later(500, { capabilities: {} })
        : method === 'textDocument/definition'
          ? later(400, [loc(UTIL, 0, 4)])
          : undefined,
    );
    const r = await opened(fake, { concurrency: 1, readText: slowRead });
    let done = false;
    // initialize answers at 500 and the read ends at 800: the deadline is 1700, and the third site,
    // asked at 1600, times out there.
    const pending = r.resolve(M, [site(1, 0), site(2, 0), site(3, 0)], {
      budget: budget(1000, 900),
    });
    void pending.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1699);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    const { resolutions, diagnostics } = await pending;
    expect(lines(resolutions)).toEqual([
      'resolved - util.py 0:4 1',
      'resolved - util.py 0:4 1',
      'unresolved timeout - 0',
    ]);
    expect(diagnostics).toMatchObject({ timedOutSites: 1, degraded: true, elapsedMs: 1700 });
  });

  it('perSiteMs runs from each site, not from the batch (review r2)', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) =>
      method === 'textDocument/definition' ? later(200, [loc(UTIL, 0, 4)]) : undefined,
    );
    const r = await opened(fake, { concurrency: 1 });
    const pending = r.resolve(M, [site(1, 0), site(2, 0), site(3, 0)], {
      budget: budget(250, 60_000),
    });
    await vi.advanceTimersByTimeAsync(600);
    const { resolutions, diagnostics } = await pending;
    expect(resolutions.map((x) => x.status)).toEqual(['resolved', 'resolved', 'resolved']);
    expect(diagnostics).toMatchObject({ timedOutSites: 0, elapsedMs: 600 });
  });

  it("a site waiting on a restarted server's initialize times out at its perSiteMs (review r2)", async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method, params, n) => {
      if (method === 'initialize') return n === 0 ? undefined : 'hang';
      if (method !== 'textDocument/definition') return undefined;
      return askedAt(params) === '4:4' ? 'exit' : { result: [loc(UTIL, 0, 4)] };
    });
    const r = await opened(fake, { concurrency: 1 });
    let done = false;
    const pending = r.resolve(M, [site(4, 4), site(5, 4)], {
      budget: budget(250, 60_000, 4000),
    });
    void pending.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(250);
    expect(done).toBe(true);
    const { resolutions, diagnostics } = await pending;
    expect(lines(resolutions)).toEqual([
      'unresolved backend-unavailable - 0',
      'unresolved timeout - 0',
    ]);
    expect(diagnostics).toMatchObject({
      backend: 'starting',
      timedOutSites: 1,
      degraded: true,
      elapsedMs: 250,
    });
  });

  it('the budget: ctx.budget, else options.budget, else DEFAULT_BUDGET', async () => {
    vi.useFakeTimers();
    expect(await timedAt(await opened(fakeLsp(hang)))).toBe(250);
    const withOptions = await opened(fakeLsp(hang), { budget: budget(50, 900) });
    expect(await timedAt(withOptions)).toBe(50);
    expect(await timedAt(withOptions, budget(80, 900))).toBe(80);
  });

  it('an initialize that does not answer within warmupMs: every site not-warm, the life killed', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? 'hang' : undefined));
    const r = await opened(fake);
    const pending = r.resolve(M, [site(4, 4), site(5, 4)], { budget: budget(250, 900, 4000) });
    await vi.advanceTimersByTimeAsync(4000);
    const { resolutions, diagnostics } = await pending;
    expect(resolutions.map((x) => x.reason)).toEqual(['not-warm', 'not-warm']);
    expect(diagnostics).toMatchObject({ backend: 'starting', degraded: true, timedOutSites: 0 });
    expect(r.status()).toEqual({
      resolverId: 'plain',
      state: 'starting',
      restarts: 1,
      lastError: { message: 'initialize did not answer within 4000 ms' },
    });
    expect(fake.requests.map((q) => q.method)).toEqual(['initialize', 'initialize']);
  });

  it('a server still warming after warmupMs is asked; an empty answer is then not-warm', async () => {
    vi.useFakeTimers();
    const fake: FakeLsp = fakeLsp((method, params, n) => {
      if (method === 'initialize')
        fake.servers[n]?.send({
          jsonrpc: '2.0',
          method: '$/progress',
          params: { token: 1, value: { kind: 'begin' } },
        });
      return table({ '4:4': [loc(UTIL, 0, 4)] })(method, params, n);
    });
    const r = await opened(fake);
    const pending = r.resolve(M, [site(4, 4), site(5, 4)], { budget: budget(250, 900, 100) });
    await vi.advanceTimersByTimeAsync(100);
    const { resolutions, diagnostics } = await pending;
    expect(lines(resolutions)).toEqual(['resolved - util.py 0:4 1', 'unresolved not-warm - 0']);
    expect(diagnostics).toMatchObject({ backend: 'warming', degraded: true });
  });

  it('warming is read as each answer arrives: a token that ends mid-batch leaves no-definition (review r2)', async () => {
    vi.useFakeTimers();
    const fake: FakeLsp = fakeLsp((method, params, n) => {
      if (method === 'initialize') fake.servers[n]?.send(tokenOf('begin'));
      if (method === 'textDocument/definition' && askedAt(params) === '4:4')
        fake.servers[n]?.send(tokenOf('end'));
      return table({})(method, params, n);
    });
    const r = await opened(fake);
    const pending = r.resolve(M, [site(4, 4), site(5, 4)], { budget: budget(250, 900, 100) });
    await vi.advanceTimersByTimeAsync(200);
    const { resolutions, diagnostics } = await pending;
    expect(lines(resolutions)).toEqual([
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
    ]);
    expect(diagnostics).toMatchObject({ backend: 'ready', degraded: false });
  });
});

describe('every failure is an answer (INV-8, INV-23)', () => {
  it('a JSON-RPC error: provider-error', async () => {
    const fake = fakeLsp((method) =>
      method === 'textDocument/definition'
        ? { error: { code: -32603, message: 'boom' } }
        : undefined,
    );
    const r = await opened(fake);
    const { resolutions, diagnostics } = await r.resolve(M, [site(4, 4)]);
    expect(lines(resolutions)).toEqual(['unresolved provider-error - 0']);
    expect(diagnostics).toMatchObject({ backend: 'ready', degraded: true });
  });

  it('a malformed frame from the server: the connection reads on and the site is answered', async () => {
    const enc = new TextEncoder();
    const fake: FakeLsp = fakeLsp((method, params, n) => {
      if (method === 'textDocument/definition') {
        fake.servers[n]?.sendBytes(enc.encode('Content-Length: 5\r\n\r\nnot j'));
        fake.servers[n]?.sendBytes(enc.encode('X-Nothing: 1\r\n\r\n'));
      }
      return table({ '4:4': [loc(UTIL, 0, 4)] })(method, params, n);
    });
    const r = await opened(fake);
    expect(lines((await r.resolve(M, [site(4, 4)])).resolutions)).toEqual([
      'resolved - util.py 0:4 1',
    ]);
  });

  it('a crash mid-request: that site backend-unavailable, later ones asked of the restarted server', async () => {
    const fake = fakeLsp((method, params, n) => {
      if (method !== 'textDocument/definition') return undefined;
      return n === 0 && askedAt(params) === '5:4' ? 'exit' : { result: [loc(UTIL, 0, 4)] };
    });
    const r = await opened(fake, { concurrency: 1 });
    const { resolutions, diagnostics } = await r.resolve(M, [site(4, 4), site(5, 4), site(6, 4)]);
    expect(lines(resolutions)).toEqual([
      'resolved - util.py 0:4 1',
      'unresolved backend-unavailable - 0',
      'resolved - util.py 0:4 1',
    ]);
    expect([methods(fake, 0), methods(fake, 1)]).toEqual([
      ['initialize -', 'textDocument/definition 4:4', 'textDocument/definition 5:4'],
      ['initialize -', 'textDocument/definition 6:4'],
    ]);
    expect(fake.notifications.filter((x) => x.server === 1).map((x) => x.method)).toEqual([
      'initialized',
      'textDocument/didOpen',
    ]);
    expect(r.status()).toEqual({
      resolverId: 'plain',
      state: 'ready',
      restarts: 1,
      lastError: { message: 'language server exited with code 1' },
    });
    // The server is up again, and the site it died on is lost all the same (loop 15, sprint 15E).
    expect(diagnostics).toMatchObject({ backend: 'ready', degraded: true, timedOutSites: 0 });
  });

  it('kill the subprocess 3 times: permanently degraded, every site backend-unavailable (INV-23)', async () => {
    const fake = fakeLsp(table({ '4:4': [loc(UTIL, 0, 4)] }));
    const r = await opened(fake);
    for (const n of [0, 1, 2]) {
      await settle();
      fake.servers[n]?.exit(1);
    }
    for (const _ of [1, 2]) {
      const { resolutions, diagnostics } = await r.resolve(M, [site(4, 4), site(5, 4)]);
      expect(resolutions.map((x) => x.reason)).toEqual([
        'backend-unavailable',
        'backend-unavailable',
      ]);
      expect(diagnostics).toMatchObject({ backend: 'degraded', degraded: true, timedOutSites: 0 });
    }
    expect(r.status()).toEqual({
      resolverId: 'plain',
      state: 'degraded',
      restarts: 2,
      lastError: { message: 'language server exited with code 1' },
    });
    expect([fake.servers.length, fake.requests.every((q) => q.method === 'initialize')]).toEqual([
      3,
      true,
    ]);
  });

  it('a missing binary: open settles, then every site backend-unavailable, lastError the spawn error', async () => {
    const fake = fakeLsp();
    fake.spawnErrors.push(
      new Error('spawn bp ENOENT'),
      new Error('spawn bp ENOENT'),
      new Error('spawn bp ENOENT'),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(M, [site(4, 4)]);
    expect(resolutions.map((x) => x.reason)).toEqual(['backend-unavailable']);
    expect(r.status()).toMatchObject({
      state: 'degraded',
      restarts: 2,
      lastError: { message: 'spawn bp ENOENT' },
    });
  });
});

describe('fileChanged (no position cache until fileChanged carries content)', () => {
  it('forwards didChange for an opened document, didOpen for a new one, didClose for a deletion', async () => {
    const read: string[] = [];
    let seen: string[] = [];
    const fake: FakeLsp = fakeLsp((method, params, n) => {
      if (method === 'textDocument/definition') seen = fake.notifications.map((x) => x.method);
      return table({})(method, params, n);
    });
    const r = resolver(fake, { readText: async (p) => (read.push(p), 'v1') });
    await r.fileChanged(M, 'before open');
    await r.open({ rootPath: '/ws', definitions: LOOKUP });
    await r.resolve(M, [site(4, 4)]);
    await r.fileChanged(M, 'v2');
    await r.resolve(M, [site(4, 4)]);
    expect(seen.at(-1)).toBe('textDocument/didChange');
    await r.fileChanged(wsPath('util.py'), 'u1');
    await r.fileChanged(wsPath('a.ts'), 'ts');
    await r.fileChanged(M, null);
    await r.resolve(M, [site(4, 4)]);
    const sent = fake.notifications.map((x) => [x.method, JSON.stringify(x.params)]);
    expect(sent).toEqual([
      ['initialized', '{}'],
      [
        'textDocument/didOpen',
        JSON.stringify({
          textDocument: { uri: MPY, languageId: 'python', version: 1, text: 'v1' },
        }),
      ],
      [
        'textDocument/didChange',
        JSON.stringify({
          textDocument: { uri: MPY, version: 2 },
          contentChanges: [{ text: 'v2' }],
        }),
      ],
      [
        'textDocument/didOpen',
        JSON.stringify({
          textDocument: { uri: UTIL, languageId: 'python', version: 1, text: 'u1' },
        }),
      ],
      ['textDocument/didClose', JSON.stringify({ textDocument: { uri: MPY } })],
      [
        'textDocument/didOpen',
        JSON.stringify({
          textDocument: { uri: MPY, languageId: 'python', version: 1, text: 'v1' },
        }),
      ],
    ]);
    expect(read).toEqual(['/ws/m.py', '/ws/m.py']);
    await r.close();
    await r.fileChanged(M, 'after close');
    expect(fake.notifications).toHaveLength(sent.length + 1);
  });
});

// Sprint 93a (controller decisions 303, 305): a module is python-path's to answer. A server is asked
// for the definition at the start of the dotted name, so `import pkg.m as x` landed on pkg's
// __init__ (a wrong edge), and `from .keys import keys` where keys.py defines keys answered
// ambiguous, the module first, stopping the chain before python-path's exact answer.
const imp = (row: number, binding: NonNullable<RefSite['importBinding']>, aliased = false) => ({
  ...site(row, 7, 'import'),
  importBinding: binding,
  ...(aliased ? { aliased: true as const } : {}),
});

describe('import sites that name a module (decision 305)', () => {
  it('a whole-module site is unresolved module-binding and never asked; a from-import naming a module, by any location, is too', async () => {
    // util.py 0:0 is util's MODULE point (its SYMBOL `util.py`/), util.py 0:4 helper's.
    const fake = fakeLsp(
      table({
        '1:7': loc(UTIL, 0, 0),
        '2:7': loc(UTIL, 0, 4),
        '3:7': loc(UTIL, 0, 4),
        '4:7': loc(UTIL, 0, 0),
        '5:7': [loc(UTIL, 0, 4), loc(UTIL, 0, 0)],
        '6:7': [loc(UTIL, 0, 0), loc(UTIL, 0, 4)],
        '7:7': loc(UTIL, 0, 0),
        // round two (review A1): two non-module definitions at a from-import stay ambiguous
        '8:7': [loc(UTIL, 0, 4), loc(OTHER, 2, 6)],
        // round two (review A2): an import site with no importBinding is asked, as any other
      }),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(M, [
      imp(1, { module: 'util', relativeDepth: 0, local: 'util' }),
      imp(2, { module: 'pkg.m', relativeDepth: 0, local: 'x' }, true),
      imp(3, { module: 'util', relativeDepth: 0, imported: 'helper', local: 'helper' }),
      imp(4, { module: '', relativeDepth: 1, imported: 'util', local: 'util' }),
      imp(5, { module: 'util', relativeDepth: 0, imported: 'helper', local: 'helper' }),
      imp(6, { module: 'util', relativeDepth: 0, imported: 'util', local: 'util' }),
      site(7, 7, 'call'),
      imp(8, { module: 'util', relativeDepth: 0, imported: 'helper', local: 'helper' }),
      site(9, 7, 'import'),
    ]);
    expect(lines(resolutions)).toEqual([
      'unresolved module-binding - 0',
      'unresolved module-binding - 0',
      'resolved - util.py 0:4 1',
      'unresolved module-binding - 0',
      'unresolved module-binding - 0',
      'unresolved module-binding - 0',
      // Round two (reviews A7, B1; decision 303: a call never lands on a module, a wrong edge is
      // worse than a missing one): a call whose definition is a module point is the miss.
      'unresolved no-definition - 0',
      'ambiguous - util.py 0:4 0.5',
      'unresolved no-definition - 0',
    ]);
    expect(resolutions.map((x) => x.resolvedBy)).toEqual(Array(9).fill('plain'));
    expect(resolutions.slice(0, 2).map((x) => x.target)).toEqual([undefined, undefined]);
    // the whole-module sites (rows 1 and 2) were never asked
    expect(
      methods(fake)
        .filter((m) => m.startsWith('textDocument/definition'))
        .toSorted(),
    ).toEqual(
      ['3:7', '4:7', '5:7', '6:7', '7:7', '8:7', '9:7'].map(
        (at) => `textDocument/definition ${at}`,
      ),
    );
  });

  // Round two (review B2): a module point is told by its SYMBOL, never by its place: a definition at
  // 0:0 that is not a module (other.py's first line `X = 1`) is the definition.
  it('a from-import landing at 0:0 on a definition that is not a module: resolved to it', async () => {
    const fake = fakeLsp(table({ '1:7': loc(OTHER, 0, 0), '2:7': loc(OTHER, 0, 0) }));
    const r = resolver(fake);
    await r.open({
      rootPath: '/ws',
      definitions: {
        ...LOOKUP,
        hasSymbol: (f) => f === '`other.py`/X.' || LOOKUP.hasSymbol(f),
        symbolAt: (p, row, column) =>
          p === 'other.py' && row === 0 && column === 0
            ? '`other.py`/X.'
            : LOOKUP.symbolAt(p, row, column),
      },
    });
    const { resolutions } = await r.resolve(M, [
      imp(1, { module: 'other', relativeDepth: 0, imported: 'X', local: 'X' }),
      site(2, 7, 'call'),
    ]);
    expect(lines(resolutions)).toEqual(['resolved - other.py 0:0 1', 'resolved - other.py 0:0 1']);
    expect(resolutions.map((x) => x.target?.fqn)).toEqual(['`other.py`/X.', '`other.py`/X.']);
  });

  it('an unanswered whole-module site costs no budget: a 1 ms file budget still answers it module-binding', async () => {
    const fake = fakeLsp(table({}));
    const r = await opened(fake, { budget: budget(1, 1) });
    const { resolutions, diagnostics } = await r.resolve(M, [
      imp(1, { module: 'util', relativeDepth: 0, local: 'util' }),
    ]);
    expect(lines(resolutions)).toEqual(['unresolved module-binding - 0']);
    expect(diagnostics.timedOutSites).toBe(0);
  });
});

// BMO-227: switching the link's isRecord to the array-rejecting guard keeps array Location and
// LocationLink answers placed, and keeps nested-array items and array ranges malformed.
describe('array-shaped definition answers (BMO-227)', () => {
  it('places array Location and LocationLink answers at row 2, column 4 and rejects nested/array ranges as provider-error', async () => {
    const location = { uri: OTHER, range: { start: { line: 2, character: 4 } } };
    const locationLink = {
      targetUri: OTHER,
      targetSelectionRange: { start: { line: 2, character: 4 } },
    };
    const fake = fakeLsp(
      table({
        '4:4': [location],
        '5:4': [locationLink],
        '6:4': [[location]],
        '7:4': { uri: OTHER, range: [] },
      }),
    );
    const r = resolver(fake);
    await r.open({
      rootPath: '/ws',
      definitions: {
        ...LOOKUP,
        hasSymbol: (f) => f === '`other.py`/g().' || LOOKUP.hasSymbol(f),
        symbolAt: (p, row, column) =>
          p === 'other.py' && row === 2 && column === 4
            ? '`other.py`/g().'
            : LOOKUP.symbolAt(p, row, column),
      },
    });
    const { resolutions } = await r.resolve(M, [site(4, 4), site(5, 4), site(6, 4), site(7, 4)]);
    expect(lines(resolutions)).toEqual([
      'resolved - other.py 2:4 1',
      'resolved - other.py 2:4 1',
      'unresolved provider-error - 0',
      'unresolved provider-error - 0',
    ]);
    expect(resolutions.map((x) => x.target?.fqn)).toEqual([
      '`other.py`/g().',
      '`other.py`/g().',
      undefined,
      undefined,
    ]);
  });
});

// ── Outside the workspace (owner request 2026-12-22): a filling checker's answer that lands in the
// standard library or an installed library is external, not lost ──

const outsideContext = {
  ...placeContext(false),
  outside: (uri: string) =>
    uri === STDLIB_STUB || uri === OUTSIDE
      ? ('builtin' as const)
      : uri === SITE_PACKAGE
        ? ('library' as const)
        : undefined,
};

describe('placeAnswer with outside', () => {
  it.each([
    ['a standard library location', [loc(STDLIB_STUB, 10, 4)], 'external builtin - 1 -'],
    [
      'two standard library locations',
      [loc(STDLIB_STUB, 10, 4), loc(OUTSIDE, 3, 0)],
      'external builtin - 1 -',
    ],
    ['an installed library', [loc(SITE_PACKAGE, 1, 4)], 'external external-root - 1 -'],
    [
      'the standard library and a library: not every one builtin',
      [loc(STDLIB_STUB, 10, 4), loc(SITE_PACKAGE, 1, 4)],
      'external external-root - 1 -',
    ],
    [
      'itself and the standard library',
      [loc(MPY, 4, 4), loc(STDLIB_STUB, 10, 4)],
      'external builtin - 1 -',
    ],
    [
      'a place outside that it does not name',
      [loc('file:///home/u/x.py', 0, 0)],
      'unresolved no-definition - 0 -',
    ],
    [
      'one it names and one it does not',
      [loc(STDLIB_STUB, 10, 4), loc('file:///home/u/x.py', 0, 0)],
      'unresolved no-definition - 0 -',
    ],
    [
      'the standard library and a file in the root that is not indexed',
      [loc(STDLIB_STUB, 10, 4), loc('file:///ws/lib/x.py', 0, 4)],
      'unresolved no-definition - 0 -',
    ],
    [
      'the standard library and the workspace: the workspace is kept',
      [loc(STDLIB_STUB, 10, 4), loc(UTIL, 0, 4)],
      'resolved - util.py 0:4 1 `util.py`/helper().@util.py',
    ],
    ['null', null, 'unresolved no-definition - 0 -'],
    ['itself alone', [loc(MPY, 4, 4)], 'unresolved self - 0 -'],
  ])('%s', async (_name, result, expected) => {
    expect(placed(await placeAnswer(AT, result, outsideContext))).toBe(expected);
  });

  it('the external shape, exactly: no target, no definition', async () => {
    expect(await placeAnswer(AT, [loc(STDLIB_STUB, 10, 4)], outsideContext)).toStrictEqual({
      refId: AT.id,
      status: 'external',
      reason: 'builtin',
      resolvedBy: 'plain',
      confidence: 1,
    });
  });
});

describe('outsideExternal', () => {
  it('a link with it answers a standard library location external; one without, no-definition', async () => {
    const answers = table({ '4:4': [loc(STDLIB_STUB, 10, 4)], '5:4': [loc(SITE_PACKAGE, 1, 4)] });
    const on = await opened(fakeLsp(answers), { outsideExternal: true });
    expect(lines((await on.resolve(M, [site(4, 4), site(5, 4)])).resolutions)).toEqual([
      'external builtin - 1',
      'external external-root - 1',
    ]);
    const off = await opened(fakeLsp(answers));
    expect(lines((await off.resolve(M, [site(4, 4), site(5, 4)])).resolutions)).toEqual([
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
    ]);
  });
});
