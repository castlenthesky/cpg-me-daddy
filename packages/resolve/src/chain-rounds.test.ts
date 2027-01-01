// ChainResolver over links that answer in rounds (loop 15 decision 809, sprint 15R). Expected values come from
// the contract's `ResolveBatch.again` and `Resolver.nextRound`, and from the chain's rules for which answer is
// kept (INV-9, INV-10, decision 127), applied by hand.
import { describe, expect, it } from 'vitest';
import { ans, callSite, FILE, WORKSPACE, wsPath } from '../test/chain-contract';
import type { FixtureAnswer } from '../test/fixture-resolver';
import { ChainResolver } from './chain';
import type { RefSite, Resolver } from './contract';

const A = callSite('a', 0);
const B = callSite('b', 1);
const C = callSite('c', 2);

interface Round {
  /** By site id; a site with none is `unresolved` / `no-resolver`, as a link that has nothing to say. */
  readonly answers?: Readonly<Record<string, FixtureAnswer>>;
  readonly again?: readonly string[];
  readonly degraded?: boolean;
  readonly timedOutSites?: number;
}

/** A link that answers round by round; `log` holds what it was called with, in order. */
function inRounds(id: string, script: readonly Round[], log: string[] = []): Resolver {
  let round = 0;
  return {
    id,
    precision: 'checker',
    capabilities: {
      extensions: ['.py'],
      kinds: ['call'],
      host: 'headless',
      maxConcurrentFiles: 1,
    },
    async open() {},
    async fileChanged() {},
    async resolve(filePath, refs) {
      log.push(`${id} ${filePath} ${refs.map((ref) => ref.id).join()}`);
      const { again, answers = {}, degraded = false, timedOutSites = 0 } = script[round] ?? {};
      // What it has an answer for is in its batch, though it was not sent.
      const ids = new Set([...refs.map((ref) => ref.id), ...Object.keys(answers)]);
      return {
        resolutions: [...ids].map((refId) => ({
          ...(answers[refId] ?? ans('unresolved', 'no-resolver')),
          refId,
          resolvedBy: id,
        })),
        diagnostics: {
          resolverId: id,
          filePath,
          siteCount: refs.length,
          backend: 'ready',
          degraded,
          elapsedMs: 0,
          timedOutSites,
        },
        ...(again === undefined ? {} : { again }),
      };
    },
    async nextRound() {
      log.push(`${id} next`);
      round += 1;
    },
    status: () => ({ resolverId: id, state: 'ready', restarts: 0 }),
    async close() {},
  };
}

/** The link behind something that passes on what it says, and not that a round begins. */
const withoutRounds = (link: Resolver): Resolver => ({
  id: link.id,
  precision: link.precision,
  capabilities: link.capabilities,
  open: (workspace) => link.open(workspace),
  fileChanged: (filePath, text) => link.fileChanged(filePath, text),
  resolve: (filePath, refs, ctx) => link.resolve(filePath, refs, ctx),
  status: () => link.status(),
  close: () => link.close(),
});

async function opened(...links: readonly Resolver[]): Promise<ChainResolver> {
  const chain = new ChainResolver(links);
  await chain.open(WORKSPACE);
  return chain;
}

/** `<id> <status> <who> <reason>` of each answer. */
const said = async (
  chain: ChainResolver,
  refs: readonly RefSite[],
  file = FILE,
): Promise<readonly string[]> =>
  (await chain.resolve(file, refs)).resolutions.map(
    ({ reason, refId, resolvedBy, status }) => `${refId} ${status} ${resolvedBy} ${reason ?? '-'}`,
  );

describe('ChainResolver: a link that asks to be asked again', () => {
  it('is asked again once it was told, about those sites alone, and no other link is', async () => {
    const log: string[] = [];
    const chain = await opened(
      inRounds('first', [{ answers: { b: ans('resolved') } }], log),
      inRounds('ty', [{ again: ['a'] }, { answers: { a: ans('resolved') } }], log),
      inRounds('last', [{}], log),
    );
    const batch = await chain.resolve(FILE, [A, B, C]);
    expect(batch.again).toEqual(['a']);
    await chain.nextRound();
    expect(await said(chain, [A])).toEqual(['a resolved ty -']);
    expect(log).toEqual([
      'first m.py a,b,c',
      'ty m.py a,c',
      'last m.py a,c',
      'ty next',
      'ty m.py a',
    ]);
  });

  it('a chain nobody asks that of says nothing of it', async () => {
    const chain = await opened(inRounds('ty', [{ again: [] }]), inRounds('last', [{}]));
    expect(await chain.resolve(FILE, [A])).not.toHaveProperty('again');
  });

  it.each<readonly [string, FixtureAnswer, FixtureAnswer, string]>([
    ['a link', ans('unresolved', 'receiver-unknown'), ans('resolved'), 'a resolved ty -'],
    [
      'no answer, which leaves the reason there was',
      ans('unresolved', 'receiver-unknown'),
      ans('unresolved', 'no-resolver'),
      'a unresolved first receiver-unknown',
    ],
    [
      'an open answer of one that looked, which counts last',
      ans('unresolved', 'receiver-unknown'),
      ans('unresolved', 'no-definition'),
      'a unresolved ty no-definition',
    ],
    [
      'less than there was, which stands (INV-10)',
      ans('dynamic'),
      ans('unresolved', 'no-definition'),
      'a dynamic first -',
    ],
  ])('the later round gives %s', async (_, before, after, expected) => {
    const chain = await opened(
      inRounds('first', [{ answers: { a: before } }]),
      inRounds('ty', [{ again: ['a'] }, { answers: { a: after } }]),
    );
    await chain.resolve(FILE, [A]);
    await chain.nextRound();
    expect(await said(chain, [A])).toEqual([expected]);
  });

  it('what a later link had left in the first round stands against less (INV-10)', async () => {
    const chain = await opened(
      inRounds('ty', [{ again: ['a'] }, {}]),
      inRounds('last', [{ answers: { a: ans('dynamic') } }]),
    );
    await chain.resolve(FILE, [A]);
    await chain.nextRound();
    expect(await said(chain, [A])).toEqual(['a dynamic last -']);
  });

  it('two links that named one site are both asked, in order, until one answers', async () => {
    const log: string[] = [];
    const chain = await opened(
      inRounds('ty', [{ again: ['a', 'b'] }, { answers: { a: ans('resolved') } }], log),
      inRounds('ts', [{ again: ['a', 'b'] }, { answers: { b: ans('resolved') } }], log),
    );
    expect((await chain.resolve(FILE, [A, B])).again).toEqual(['a', 'b']);
    await chain.nextRound();
    log.length = 0;
    expect(await said(chain, [A, B])).toEqual(['a resolved ty -', 'b resolved ts -']);
    expect(log).toEqual(['ty m.py a,b', 'ts m.py b']);
  });

  it('a cancel in a later round: no link is asked, what was kept stands, and the file is not complete', async () => {
    const log: string[] = [];
    const chain = await opened(
      inRounds('first', [{ answers: { a: ans('unresolved', 'receiver-unknown') } }]),
      inRounds('ty', [{ again: ['a'] }, { answers: { a: ans('resolved') } }], log),
    );
    await chain.resolve(FILE, [A]);
    await chain.nextRound();
    log.length = 0;
    const batch = await chain.resolve(FILE, [A], { token: { isCancellationRequested: true } });
    expect(log).toEqual([]);
    expect(batch.resolutions).toMatchObject([
      { refId: 'a', status: 'unresolved', reason: 'receiver-unknown' },
    ]);
    expect(batch).not.toHaveProperty('again');
    expect(batch.diagnostics.degraded).toBe(true);
  });

  it('nothing is owed of a file that is asked anew, nor after a close', async () => {
    const log: string[] = [];
    const ty = inRounds('ty', [{ again: ['a'] }], log);
    let isAsking = true;
    const chain = await opened({
      ...ty,
      resolve: async (filePath, refs, ctx) => {
        const { again, ...batch } = await ty.resolve(filePath, refs, ctx);
        return isAsking && again !== undefined ? { ...batch, again } : batch;
      },
    });
    await chain.resolve(FILE, [A]);
    await chain.close();
    await chain.open(WORKSPACE);
    await chain.nextRound();
    await chain.resolve(FILE, [A]);
    isAsking = false;
    await chain.resolve(FILE, [A]);
    await chain.nextRound();
    expect(log.filter((line) => line === 'ty next')).toEqual([]);
  });

  it('a site that a later link answers is not asked again, nor one the link was not sent', async () => {
    const log: string[] = [];
    const chain = await opened(
      inRounds('first', [{ answers: { b: ans('external') } }]),
      inRounds('ty', [{ again: ['a', 'b', 'c', 'nobody'] }, {}], log),
      inRounds('last', [{ answers: { a: ans('resolved') } }]),
    );
    expect((await chain.resolve(FILE, [A, B, C])).again).toEqual(['c']);
  });

  it('a link that cannot be told of a round is not asked in one, and the file is not complete', async () => {
    const deaf = withoutRounds(inRounds('ty', [{ again: ['a'] }]));
    const chain = await opened(deaf);
    const batch = await chain.resolve(FILE, [A]);
    expect(batch).not.toHaveProperty('again');
    expect(batch.diagnostics.degraded).toBe(true);
  });

  it('nor is it less than complete when another link answers what that one asked for', async () => {
    const deaf = withoutRounds(inRounds('ty', [{ again: ['a'] }]));
    const chain = await opened(deaf, inRounds('last', [{ answers: { a: ans('resolved') } }]));
    expect((await chain.resolve(FILE, [A])).diagnostics.degraded).toBe(false);
  });

  it('only a link that is owed a question is told, and once per round, however many files there are', async () => {
    const log: string[] = [];
    const other = wsPath('n.py');
    const chain = await opened(
      inRounds(
        'ty',
        [{ again: ['a'] }, { again: ['a'] }, { answers: { a: ans('resolved') } }],
        log,
      ),
      inRounds('idle', [{}], log),
      inRounds('ts', [{ again: ['b'] }, { answers: { b: ans('resolved') } }], log),
    );
    for (const file of [FILE, other]) await chain.resolve(file, [A, B]);
    log.length = 0;
    await chain.nextRound();
    expect(log.toSorted()).toEqual(['ts next', 'ty next']);
    log.length = 0;
    // Each file's sites are its own: the same ids in both. Each link is asked for what it named.
    expect((await chain.resolve(FILE, [A, B])).again).toEqual(['a']);
    expect((await chain.resolve(other, [A, B])).again).toEqual(['a']);
    expect(log).toEqual(['ty m.py a', 'ts m.py b', 'ty n.py a', 'ts n.py b']);
    log.length = 0;
    await chain.nextRound();
    expect(log).toEqual(['ty next']);
    expect(await said(chain, [A])).toEqual(['a resolved ty -']);
    expect(await said(chain, [A], other)).toEqual(['a resolved ty -']);
  });

  // Found by sabotage: a link may say more than it was asked.
  it('in a later round too, what a link says of a site it was not sent is not heard', async () => {
    const chain = await opened(
      inRounds('ty', [
        { again: ['a'] },
        { answers: { a: ans('resolved'), b: ans('resolved') }, again: ['b'] },
      ]),
      inRounds('ts', [{ again: ['b'] }, {}]),
    );
    await chain.resolve(FILE, [A, B]);
    await chain.nextRound();
    const { again, resolutions } = await chain.resolve(FILE, [A, B]);
    expect(resolutions.map(({ status }) => status)).toEqual(['resolved', 'unresolved']);
    expect(again).toBeUndefined();
  });

  it('a file that is asked anew after its later round is asked of every link', async () => {
    const log: string[] = [];
    const chain = await opened(
      inRounds('first', [{}], log),
      inRounds('ty', [{ again: ['a'] }, {}], log),
    );
    await chain.resolve(FILE, [A, B]);
    await chain.nextRound();
    await chain.resolve(FILE, [A]);
    log.length = 0;
    await chain.resolve(FILE, [A, B]);
    expect(log).toEqual(['first m.py a,b', 'ty m.py a,b']);
  });

  it('the diagnostics of a later round are those of the links asked in it', async () => {
    const chain = await opened(
      inRounds('first', [{ degraded: true, timedOutSites: 5 }]),
      inRounds('ty', [{ again: ['a'] }, { timedOutSites: 1 }]),
    );
    await chain.resolve(FILE, [A, B]);
    await chain.nextRound();
    const { diagnostics } = await chain.resolve(FILE, [A]);
    expect(diagnostics).toMatchObject({ siteCount: 1, degraded: false, timedOutSites: 1 });
  });

  // Loop 15 decision 736: a certain link to what stands in for an import is one of two.
  it('an answer of the last round that names an import’s fallback is ambiguous', async () => {
    const definition = { filePath: wsPath('d.py'), position: { row: 7, column: 4 } };
    const target = { fqn: '`d.py`/f().', filePath: wsPath('d.py') };
    const chain = new ChainResolver([
      inRounds('ty', [
        { again: ['a'] },
        { answers: { a: { status: 'resolved', definition, target, confidence: 1 } } },
      ]),
    ]);
    await chain.open({
      ...WORKSPACE,
      definitions: { ...WORKSPACE.definitions, importFallbacks: () => ['`d.py`/f().'] },
    });
    await chain.resolve(FILE, [A]);
    await chain.nextRound();
    expect((await chain.resolve(FILE, [A])).resolutions).toMatchObject([
      { refId: 'a', status: 'ambiguous', confidence: 0.5, target },
    ]);
  });

  it('a link that rejects as it is told rejects the round', async () => {
    const chain = await opened({
      ...inRounds('ty', [{ again: ['a'] }]),
      nextRound: () => Promise.reject(new Error('workspace-not-open')),
    });
    await chain.resolve(FILE, [A]);
    await expect(chain.nextRound()).rejects.toThrow('workspace-not-open');
  });

  it('before open and after close there is no round', async () => {
    const chain = new ChainResolver([inRounds('ty', [{ again: ['a'] }])]);
    await expect(chain.nextRound()).rejects.toThrow('workspace-not-open');
    await chain.open(WORKSPACE);
    await chain.resolve(FILE, [A]);
    await chain.close();
    await expect(chain.nextRound()).rejects.toThrow('workspace-not-open');
  });
});
