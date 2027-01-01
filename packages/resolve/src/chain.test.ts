import { describe, expect, it } from 'vitest';
import { BrokenChain } from '../test/broken-chain';
import {
  ans,
  at,
  callSite,
  caps,
  CHAIN_CASES,
  FILE,
  link,
  NO_DEFINITIONS,
  WORKSPACE,
  wsPath,
  type MakeChain,
} from '../test/chain-contract';
import { ChainResolver } from './chain';
import type {
  BackendState,
  CancellationLike,
  DefinitionLookup,
  RefSite,
  Resolution,
  ResolveContext,
} from './contract';
import { NullResolver } from './null';

const real: MakeChain = (links) => new ChainResolver(links);
const broken: MakeChain = (links) => new BrokenChain(links);

const A = callSite('a', 0);
const B = callSite('b', 1);
const C = callSite('c', 2);

async function failingCases(make: MakeChain): Promise<readonly string[]> {
  const failing: string[] = [];
  for (const c of CHAIN_CASES) {
    if ((await c.run(make)).length > 0) failing.push(c.id);
  }
  return failing;
}

describe('ChainResolver: the chain suite (INV-1, INV-4, INV-9, INV-10)', () => {
  it.each(CHAIN_CASES.map((c) => [`${c.id}: ${c.text}`, c] as const))('%s', async (_name, c) => {
    expect(await c.run(real)).toEqual([]);
  });

  it('the suite fails a deliberately broken chain on INV-4, INV-9d and INV-10c, and only there', async () => {
    // INV-9d is decision 127's amendment, which the archive's last-wins rule predates.
    expect(await failingCases(broken)).toEqual(['INV-4a', 'INV-4b', 'INV-9d', 'INV-10c']);
  });

  it('INV-4: NullResolver declares no kind, so it never covers a host-accelerator link', () => {
    expect(
      () =>
        new ChainResolver([
          link('host', [], caps('host-accelerator', ['call'])),
          new NullResolver(),
        ]),
    ).toThrow(/^capability-parity:/);
  });

  it('INV-4: every kind of a host link is checked, not only its first', () => {
    const links = [
      link('py', [], caps('headless', ['call'])),
      link('host', [], caps('host-accelerator', ['call', 'import'])),
    ];
    expect(() => new ChainResolver(links)).toThrow(/^capability-parity:/);
  });
});

describe('ChainResolver: identity', () => {
  it('id is chain(<link ids joined by >)', () => {
    expect(new ChainResolver([link('l1', []), link('l2', []), new NullResolver()]).id).toBe(
      'chain(l1>l2>null)',
    );
    expect(new ChainResolver([]).id).toBe('chain()');
  });

  it.each([
    ['any checker link makes it checker', ['index', 'checker'], 'checker'],
    ['else the first link precision', ['index', 'syntactic'], 'index'],
    ['the first, not the most precise', ['syntactic', 'index'], 'syntactic'],
    ['no links: syntactic', [], 'syntactic'],
  ] as const)('precision: %s', (_name, precisions, expected) => {
    const links = precisions.map((precision, i) => link(`l${String(i)}`, [], { precision }));
    expect(new ChainResolver(links).precision).toBe(expected);
  });

  it('capabilities: union of extensions and kinds in first-seen order, the minimum maxConcurrentFiles', () => {
    const l1 = link('l1', [], {
      capabilities: { extensions: ['.py'], kinds: ['import', 'call'], maxConcurrentFiles: 4 },
    });
    const l2 = link('l2', [], {
      capabilities: {
        extensions: ['.pyi', '.py'],
        kinds: ['call', 'receiver'],
        maxConcurrentFiles: 2,
      },
    });
    expect(new ChainResolver([l1, l2, new NullResolver()]).capabilities).toEqual({
      extensions: ['.py', '.pyi'],
      kinds: ['import', 'call', 'receiver'],
      host: 'headless',
      maxConcurrentFiles: 2,
    });
  });

  it('capabilities: host-accelerator when any link is; no links declare nothing', () => {
    const host = link('host', [], {
      capabilities: { host: 'host-accelerator', kinds: ['call'], maxConcurrentFiles: 8 },
    });
    const py = link('py', [], { capabilities: { kinds: ['call'], maxConcurrentFiles: 3 } });
    expect(new ChainResolver([host, py]).capabilities).toEqual({
      extensions: ['.py'],
      kinds: ['call'],
      host: 'host-accelerator',
      maxConcurrentFiles: 3,
    });
    expect(new ChainResolver([py, host]).capabilities.host).toBe('host-accelerator');
    expect(new ChainResolver([]).capabilities).toEqual({
      extensions: [],
      kinds: [],
      host: 'headless',
      maxConcurrentFiles: Number.POSITIVE_INFINITY,
    });
  });
});

describe('ChainResolver: lifecycle', () => {
  it('open, fileChanged and close reach every link in order, each awaited before the next', async () => {
    const log: string[] = [];
    const l1 = link('l1', [], { log });
    const l2 = link('l2', [], { log });
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    await chain.fileChanged(FILE, 'x = 1\n');
    await chain.fileChanged(FILE, null);
    await chain.close();
    expect(log).toEqual([
      'l1 open',
      'l1 opened',
      'l2 open',
      'l2 opened',
      'l1 fileChanged m.py x = 1\n',
      'l1 fileChanged done',
      'l2 fileChanged m.py x = 1\n',
      'l2 fileChanged done',
      'l1 fileChanged m.py null',
      'l1 fileChanged done',
      'l2 fileChanged m.py null',
      'l2 fileChanged done',
      'l1 close',
      'l1 closed',
      'l2 close',
      'l2 closed',
    ]);
    expect(l1.workspaces).toEqual([WORKSPACE]);
    expect(l2.workspaces[0]).toBe(WORKSPACE);
  });

  it('INV-6: resolve before open rejects workspace-not-open and asks no link', async () => {
    const l1 = link('l1', [at(A, ans('resolved'))]);
    await expect(new ChainResolver([l1]).resolve(FILE, [A])).rejects.toThrow(/workspace-not-open/);
    expect(l1.calls).toEqual([]);
  });

  it('INV-6: resolve after close rejects workspace-not-open', async () => {
    const chain = new ChainResolver([link('l1', [])]);
    await chain.open(WORKSPACE);
    await chain.close();
    await expect(chain.resolve(FILE, [A])).rejects.toThrow(/workspace-not-open/);
  });
});

describe('ChainResolver: resolve', () => {
  it('passes the same ctx to every link it asks, and asks about open sites in ref order', async () => {
    const ctx: ResolveContext = {
      token: { isCancellationRequested: false },
      budget: { perSiteMs: 250, perFileMs: 500, warmupMs: 4000 },
    };
    const l1 = link('l1', [at(B, ans('resolved'))]);
    const l2 = link('l2', []);
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    await chain.resolve(FILE, [A, B, C], ctx);
    expect(l1.calls.map((c) => [c.filePath, c.refIds, c.ctx])).toEqual([
      [FILE, ['a', 'b', 'c'], ctx],
    ]);
    expect(l2.calls.map((c) => [c.filePath, c.refIds])).toEqual([[FILE, ['a', 'c']]]);
    expect(l2.calls[0]?.ctx).toBe(ctx);
  });

  it('no refs: no answers, no link asked', async () => {
    const l1 = link('l1', []);
    const chain = new ChainResolver([l1]);
    await chain.open(WORKSPACE);
    const batch = await chain.resolve(FILE, []);
    expect(batch.resolutions).toEqual([]);
    expect(l1.calls).toEqual([]);
    expect(batch.diagnostics).toStrictEqual({
      resolverId: 'chain(l1)',
      filePath: FILE,
      siteCount: 0,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    });
  });

  it('no links: every site unresolved no-resolver from the chain', async () => {
    const chain = new ChainResolver([]);
    await chain.open(WORKSPACE);
    const { resolutions } = await chain.resolve(FILE, [A, B]);
    expect(resolutions).toStrictEqual([
      {
        refId: 'a',
        status: 'unresolved',
        resolvedBy: 'chain()',
        confidence: 0,
        reason: 'no-resolver',
      },
      {
        refId: 'b',
        status: 'unresolved',
        resolvedBy: 'chain()',
        confidence: 0,
        reason: 'no-resolver',
      },
    ]);
  });

  it("decision 127: NullResolver's no-resolver keeps an earlier link's whole open answer", async () => {
    const l1 = link('l1', [at(A, ans('unresolved', 'module-not-found')), at(B, ans('dynamic'))]);
    const chain = new ChainResolver([l1, new NullResolver()]);
    await chain.open(WORKSPACE);
    const { resolutions } = await chain.resolve(FILE, [A, B, C]);
    expect(resolutions).toStrictEqual([
      {
        refId: 'a',
        status: 'unresolved',
        resolvedBy: 'l1',
        confidence: 0,
        reason: 'module-not-found',
      },
      { refId: 'b', status: 'dynamic', resolvedBy: 'l1', confidence: 0 },
      // l1 answers c no-definition (the fixture's unlisted answer): still l1's, never null's
      {
        refId: 'c',
        status: 'unresolved',
        resolvedBy: 'l1',
        confidence: 0,
        reason: 'no-definition',
      },
    ]);
  });

  it('decision 127: NullResolver alone, or first, still answers no-resolver; a later inspecting link replaces it', async () => {
    const l2 = link('l2', [at(A, ans('unresolved', 'wildcard'))]);
    const alone = new ChainResolver([new NullResolver()]);
    const first = new ChainResolver([new NullResolver(), l2]);
    await alone.open(WORKSPACE);
    await first.open(WORKSPACE);
    const one = await alone.resolve(FILE, [A]);
    const two = await first.resolve(FILE, [A]);
    expect(
      [...one.resolutions, ...two.resolutions].map((r) => `${r.resolvedBy} ${r.reason ?? '-'}`),
    ).toEqual(['null no-resolver', 'l2 wildcard']);
  });

  it('r2 (review 6): decision 127 is about rank 0 only: a dynamic saying no-resolver still ranks', async () => {
    const l1 = link('l1', [at(A, ans('unresolved', 'module-not-found')), at(B, ans('dynamic'))]);
    const l2 = link('l2', [
      at(A, ans('dynamic', 'no-resolver')),
      at(B, ans('dynamic', 'no-resolver')),
    ]);
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    const { resolutions } = await chain.resolve(FILE, [A, B]);
    // a: rank 1 beats rank 0; b: equal rank 1, the last wins (INV-9), as before decision 127.
    expect(
      resolutions.map((r) => `${r.refId} ${r.status} ${r.resolvedBy} ${r.reason ?? '-'}`),
    ).toEqual(['a dynamic l2 no-resolver', 'b dynamic l2 no-resolver']);
  });

  it('keeps the winning answer whole: definition, target and confidence as the link gave them', async () => {
    const target = { fqn: '`d.py`/g().', filePath: FILE };
    const l1 = link('l1', [at(A, ans('unresolved', 'no-definition'))]);
    const l2 = link('l2', [at(A, { status: 'resolved', target, confidence: 0.6 })]);
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    const { resolutions } = await chain.resolve(FILE, [A]);
    expect(resolutions).toStrictEqual([
      { status: 'resolved', target, confidence: 0.6, refId: 'a', resolvedBy: 'l2' },
    ]);
  });

  it('INV-20: an already-cancelled token answers every site cancelled and asks no link', async () => {
    const l1 = link('l1', [at(A, ans('resolved'))]);
    const chain = new ChainResolver([l1]);
    await chain.open(WORKSPACE);
    const token: CancellationLike = { isCancellationRequested: true };
    const { resolutions, diagnostics } = await chain.resolve(FILE, [A, B], { token });
    expect(diagnostics).toStrictEqual({
      resolverId: 'chain(l1)',
      filePath: FILE,
      siteCount: 2,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    });
    expect(resolutions).toStrictEqual([
      {
        refId: 'a',
        status: 'unresolved',
        resolvedBy: 'chain(l1)',
        confidence: 0,
        reason: 'cancelled',
      },
      {
        refId: 'b',
        status: 'unresolved',
        resolvedBy: 'chain(l1)',
        confidence: 0,
        reason: 'cancelled',
      },
    ]);
    expect(l1.calls).toEqual([]);
  });

  it('INV-20: with no links, an already-cancelled token still answers cancelled', async () => {
    const chain = new ChainResolver([]);
    await chain.open(WORKSPACE);
    const { resolutions } = await chain.resolve(FILE, [A], {
      token: { isCancellationRequested: true },
    });
    expect(resolutions.map((r) => r.reason)).toEqual(['cancelled']);
  });

  it('INV-20: cancelled between links: no later link is asked, kept answers stand, the rest are cancelled', async () => {
    const token = { isCancellationRequested: false };
    const l1 = link('l1', [at(A, ans('dynamic')), at(B, ans('resolved'))], {
      during: () => {
        token.isCancellationRequested = true;
      },
      mangle: (rs) => rs.filter((r) => r.refId !== 'c'),
      diagnostics: { backend: 'warming', elapsedMs: 4, timedOutSites: 1 },
    });
    const l2 = link('l2', [at(A, ans('resolved')), at(C, ans('resolved'))], {
      diagnostics: { backend: 'degraded', degraded: true, elapsedMs: 9, timedOutSites: 2 },
    });
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    const { resolutions, diagnostics } = await chain.resolve(FILE, [A, B, C], { token });
    expect(diagnostics).toStrictEqual({
      resolverId: 'chain(l1>l2)',
      filePath: FILE,
      siteCount: 3,
      backend: 'warming',
      degraded: false,
      elapsedMs: 4,
      timedOutSites: 1,
    });
    expect(resolutions.map((r) => [r.refId, r.status, r.resolvedBy, r.reason])).toEqual([
      ['a', 'dynamic', 'l1', undefined],
      ['b', 'resolved', 'l1', undefined],
      ['c', 'unresolved', 'chain(l1>l2)', 'cancelled'],
    ]);
    expect(l2.calls).toEqual([]);
  });
});

function backendLink(id: string, backend: BackendState): ReturnType<typeof link> {
  return link(id, [at(A, ans('unresolved', 'not-warm'))], { diagnostics: { backend } });
}

// Loop 15 decision 736: which one runs depends on the machine, except for the code of the fallback itself.
describe('ChainResolver: a target that stands in for an import', () => {
  const D = wsPath('d.py');
  const OWN = '`m.py`/Own#';
  // `Kit` of d.py is a fallback, and so is `Own` of m.py, whose first row is inside it.
  const definitions: DefinitionLookup = {
    ...NO_DEFINITIONS,
    importFallbacks: (path, reader) => {
      if (path === D) return reader === undefined ? ['`d.py`/Kit#'] : [];
      return path === FILE && reader?.row !== A.position.row ? [OWN] : [];
    },
  };

  it.each([
    ['the fallback', B, '`d.py`/Kit#', D, 'ambiguous', 0.5],
    ['a member of it', B, '`d.py`/Kit#go().', D, 'ambiguous', 0.5],
    ['a class whose name starts like it', B, '`d.py`/Kitten#', D, 'resolved', 0.9],
    ['the fallback of the same file', B, OWN, FILE, 'ambiguous', 0.5],
    ['the same, read inside it', A, OWN, FILE, 'resolved', 0.9],
  ] as const)('%s', async (_what, site, fqn, filePath, status, confidence) => {
    const target = { fqn, filePath };
    const l1 = link('l1', [at(site, { status: 'resolved', target, confidence: 0.9 })]);
    const chain = new ChainResolver([l1]);
    await chain.open({ ...WORKSPACE, definitions });
    const { resolutions } = await chain.resolve(FILE, [site]);
    expect(resolutions).toStrictEqual([
      { status, target, confidence, refId: site.id, resolvedBy: 'l1' },
    ]);
  });
});

// Decision 764 beside 736: RefSite.reaches says what the name can be at the site. `Own` of m.py is a fallback,
// and so is its `go`; a link names what it found, so where the import is not found it names the fallback alone.
describe('ChainResolver: a fallback, by what the name can reach', () => {
  const OWN = '`m.py`/Own#';
  const GO = `${OWN}go().`;
  const definitions: DefinitionLookup = {
    ...NO_DEFINITIONS,
    importFallbacks: (path) => (path === FILE ? [OWN, GO] : []),
  };
  const fallback = { position: { row: 3, column: 8 }, fqn: OWN, fallback: true } as const;
  const above = { position: { row: 0, column: 6 }, fqn: OWN };
  const binding = { module: 'fastlib', relativeDepth: 0, imported: 'Own', local: 'Own' };
  const imported = { position: { row: 1, column: 20 }, binding };
  const inGo = `${OWN}other().`;

  it.each<readonly [string, string, RefSite['reaches'], Resolution['status']]>([
    ['the import or the fallback', OWN, [imported, fallback], 'ambiguous'],
    ['the class above, the import or the fallback', OWN, [above, imported, fallback], 'ambiguous'],
    ['the class above or the import', OWN, [above, imported], 'ambiguous'],
    ['the class above, or a builtin', OWN, [above, { builtin: true }], 'ambiguous'],
    ['the fallback alone', OWN, [fallback], 'resolved'],
    ['the class above alone', OWN, [above], 'resolved'],
    ['the class above or the fallback: one SYMBOL', OWN, [above, fallback], 'resolved'],
    ['a member of the fallback that alone is there', inGo, [fallback], 'resolved'],
    ['a member of the import or the fallback', inGo, [imported, fallback], 'ambiguous'],
    ['a member that is itself a fallback, of a class that is there', GO, [above], 'ambiguous'],
    ['a member through a variable', inGo, [{ ...above, fqn: '`m.py`/x.' }], 'ambiguous'],
    ['what nothing can reach', OWN, [], 'ambiguous'],
  ])('%s', async (_what, fqn, reaches, status) => {
    const target = { fqn, filePath: FILE };
    const site = { ...B, ...(reaches && { reaches }) };
    const l1 = link('l1', [at(site, { status: 'resolved', target, confidence: 0.9 })]);
    const chain = new ChainResolver([l1]);
    await chain.open({ ...WORKSPACE, definitions });
    const { resolutions } = await chain.resolve(FILE, [site]);
    expect(resolutions).toStrictEqual([
      {
        status,
        target,
        confidence: status === 'resolved' ? 0.9 : 0.5,
        refId: site.id,
        resolvedBy: 'l1',
      },
    ]);
  });
});

describe('ChainResolver: diagnostics and status', () => {
  it('sums elapsed and timed-out sites, ORs degraded, over the links asked', async () => {
    const l1 = link('l1', [at(A, ans('unresolved', 'timeout')), at(B, ans('resolved'))], {
      diagnostics: { backend: 'warming', degraded: false, elapsedMs: 3, timedOutSites: 1 },
    });
    const l2 = link('l2', [at(A, ans('unresolved', 'timeout'))], {
      diagnostics: { backend: 'ready', degraded: true, elapsedMs: 5, timedOutSites: 2 },
    });
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    const { diagnostics } = await chain.resolve(FILE, [A, B, C]);
    expect(diagnostics).toStrictEqual({
      resolverId: 'chain(l1>l2)',
      filePath: FILE,
      siteCount: 3,
      backend: 'warming',
      degraded: true,
      elapsedMs: 8,
      timedOutSites: 3,
    });
  });

  it.each([
    [true, false],
    [false, true],
  ])('degraded is any asked link: %s then %s is degraded', async (d1, d2) => {
    const l1 = link('l1', [at(A, ans('unresolved', 'timeout'))], { diagnostics: { degraded: d1 } });
    const l2 = link('l2', [], { diagnostics: { degraded: d2 } });
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    const { diagnostics } = await chain.resolve(FILE, [A]);
    expect([l2.calls.length, diagnostics.degraded]).toEqual([1, true]);
  });

  it('a link never asked adds nothing to the diagnostics', async () => {
    const l1 = link('l1', [at(A, ans('resolved'))], { diagnostics: { elapsedMs: 2 } });
    const l2 = link('l2', [], {
      diagnostics: { backend: 'degraded', degraded: true, elapsedMs: 9, timedOutSites: 4 },
    });
    const chain = new ChainResolver([l1, l2]);
    await chain.open(WORKSPACE);
    const { diagnostics } = await chain.resolve(FILE, [A]);
    expect(l2.calls).toEqual([]);
    expect([
      diagnostics.backend,
      diagnostics.degraded,
      diagnostics.elapsedMs,
      diagnostics.timedOutSites,
    ]).toEqual(['ready', false, 2, 0]);
  });

  it.each([
    ['ready', 'warming', 'warming'],
    ['starting', 'warming', 'starting'],
    ['starting', 'stopped', 'stopped'],
    ['degraded', 'stopped', 'degraded'],
  ] as const)(
    'backend: %s then %s is %s (ready < warming < starting < stopped < degraded)',
    async (b1, b2, expected) => {
      const chain = new ChainResolver([backendLink('l1', b1), backendLink('l2', b2)]);
      await chain.open(WORKSPACE);
      const { diagnostics } = await chain.resolve(FILE, [A]);
      expect(diagnostics.backend).toBe(expected);
    },
  );

  it('status(): worst state, summed restarts, the first lastError', () => {
    const l1 = link('l1', [], { status: { state: 'starting', restarts: 1 } });
    const l2 = link('l2', [], {
      status: { state: 'ready', restarts: 2, lastError: { message: 'boom' } },
    });
    const l3 = link('l3', [], {
      status: { state: 'warming', restarts: 0, lastError: { message: 'later' } },
    });
    expect(new ChainResolver([l1, l2, l3]).status()).toStrictEqual({
      resolverId: 'chain(l1>l2>l3)',
      state: 'starting',
      restarts: 3,
      lastError: { message: 'boom' },
    });
  });

  it.each([
    ['ready', 'warming', 'warming'],
    ['starting', 'warming', 'starting'],
    ['starting', 'stopped', 'stopped'],
    ['degraded', 'stopped', 'degraded'],
  ] as const)('status(): %s then %s is %s', (s1, s2, expected) => {
    const l1 = link('l1', [], { status: { state: s1 } });
    const l2 = link('l2', [], { status: { state: s2 } });
    expect(new ChainResolver([l1, l2]).status().state).toBe(expected);
  });

  it('status(): with no link reporting an error there is no lastError; no links is ready', () => {
    const l1 = link('l1', [], { status: { state: 'degraded', restarts: 3 } });
    expect(new ChainResolver([l1]).status()).toStrictEqual({
      resolverId: 'chain(l1)',
      state: 'degraded',
      restarts: 3,
    });
    expect(new ChainResolver([]).status()).toStrictEqual({
      resolverId: 'chain()',
      state: 'ready',
      restarts: 0,
    });
  });
});
