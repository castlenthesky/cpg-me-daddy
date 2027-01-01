// The resolve pass over a link that answers in rounds (loop 15 decision 809, sprint 15R; C-RESOLVE's `again`
// and `nextRound`). Expected values come from the contract's text and the source text of each case, never from
// running the pass. The link here stands for ty: it leaves `x.m()` open until every file has been asked.

import { createHash } from 'node:crypto';
import { createExtractor, type ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  PythonPathResolver,
  unresolved,
  type DefinitionLookup,
  type RefSite,
  type Resolution,
  type Resolver,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { ReadIndex } from './cascade';
import { createCodeTier } from './code-tier';
import { fillAdapter } from './fill-adapter';
import { compactFile } from './held-files';
import { runResolvePass, type ResolvePassOutcome } from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

async function extract(files: Readonly<Record<string, string>>): Promise<ExtractedFile[]> {
  return Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      const bytes = new TextEncoder().encode(text);
      const result = await tier.run(
        {
          path: wp(path),
          parent: wp('.'),
          language: 'python',
          sizeBytes: bytes.byteLength,
          revision_id: createHash('sha256').update(bytes).digest('hex'),
        },
        bytes,
      );
      if (result.kind !== 'extracted') throw new Error(`${path}: ${result.message}`);
      return result.file;
    }),
  );
}

const A = wp('a.py');
const B = wp('b.py');
const C = wp('c.py');
const D = wp('d.py');
/** b.py and d.py call `m` on something nobody but the link knows; neither imports a.py. */
const FILES = {
  'a.py': 'class K:\n    def m(self):\n        return 1\n',
  'b.py': 'import os\n\n\ndef f(x):\n    x.m()\n    os.getcwd()\n',
  'c.py': 'def g(y):\n    y.other()\n',
  'd.py': 'def h(z):\n    z.m()\n',
};
const M = '`a.py`/K#m().';

interface Script {
  /** What the sites left open are in the last round; default: `m` is K's, if the lookup has it. */
  readonly later?: (ref: RefSite, definitions: DefinitionLookup) => Resolution;
  /** What a site is in the first round, if anything. */
  readonly first?: (ref: RefSite) => Resolution | undefined;
  /** The link's status once it has been told of a round. */
  readonly status?: Partial<ReturnType<Resolver['status']>>;
  /** How many later rounds the link asks for; default 1. */
  readonly rounds?: number;
  readonly degraded?: (path: string, round: number) => boolean;
  readonly timedOut?: (path: string, round: number) => number;
  readonly elapsed?: () => number;
  readonly throws?: (path: string, round: number) => boolean;
  /** Called in `nextRound`. */
  readonly next?: (definitions: DefinitionLookup) => void | Promise<void>;
  /** Called as a file is asked. */
  readonly asked?: (path: string, round: number) => void;
}

/** A definition lookup question that only `path` asks, in that round alone. */
const markOf = (path: string, round: number): string => `asked-by-${path}-in-${String(round)}.py`;

function inRounds(script: Script, log: string[]): Resolver {
  let round = 0;
  let definitions: DefinitionLookup | undefined;
  return {
    id: 'ty',
    precision: 'checker',
    capabilities: {
      extensions: ['.py'],
      kinds: ['call', 'import', 'base', 'reference', 'type'],
      host: 'headless',
      maxConcurrentFiles: 1,
    },
    async open(workspace) {
      definitions = workspace.definitions;
    },
    async fileChanged() {},
    async resolve(filePath, refs) {
      if (definitions === undefined) throw new Error('workspace-not-open');
      const lookup = definitions;
      script.asked?.(filePath, round);
      const open = refs.filter(({ nameParts }) => nameParts.at(-1) === 'm').map(({ id }) => id);
      log.push(`${filePath} ${String(round)}${round === 0 ? '' : ` ${String(refs.length)}`}`);
      // Real time passes, so that two files asked at once would mix their reads.
      await new Promise((done) => setTimeout(done, 2));
      lookup.isIndexed(wp(markOf(filePath, round)));
      if (script.throws?.(filePath, round) === true) throw new Error(`${filePath} broke`);
      // A site is open until the last round: only then does the link name it.
      const isLast = round > 0 && round >= (script.rounds ?? 1);
      const again = round < (script.rounds ?? 1) && open.length > 0 ? { again: open } : {};
      const named = (ref: RefSite): Resolution =>
        lookup.hasSymbol(M)
          ? {
              refId: ref.id,
              status: 'resolved',
              target: { fqn: M },
              resolvedBy: 'ty',
              confidence: 1,
            }
          : unresolved(ref, 'ty', 'no-definition');
      return {
        resolutions: refs.map((ref) =>
          isLast
            ? (script.later ?? named)(ref, lookup)
            : (script.first?.(ref) ?? unresolved(ref, 'ty', 'no-resolver')),
        ),
        diagnostics: {
          resolverId: 'ty',
          filePath,
          siteCount: refs.length,
          backend: (round > 0 ? script.status?.state : undefined) ?? 'ready',
          degraded: script.degraded?.(filePath, round) === true,
          elapsedMs: script.elapsed?.() ?? 0,
          timedOutSites: script.timedOut?.(filePath, round) ?? 0,
        },
        ...again,
      };
    },
    async nextRound() {
      log.push('next');
      if (definitions !== undefined) await script.next?.(definitions);
      round += 1;
    },
    status: () => ({
      resolverId: 'ty',
      state: 'ready',
      restarts: 0,
      ...(round > 0 ? script.status : {}),
    }),
    async close() {
      log.push('close');
    },
  };
}

type PassOptions = Parameters<typeof runResolvePass>[1];
async function pass(
  files: readonly ExtractedFile[],
  script: Script = {},
  over: Partial<PassOptions> = {},
) {
  const log: string[] = [];
  const outcome = await runResolvePass(files, {
    rootPath: '/ws',
    sourceRoots: 'auto',
    createLinks: (options) => [new PythonPathResolver(options), fillAdapter(inRounds(script, log))],
    ...over,
  });
  return { log, outcome };
}
function resolved(outcome: ResolvePassOutcome) {
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return outcome;
}
/** What the calls of `path` lead to, by the edges of the pass. */
const callsOf = (outcome: ResolvePassOutcome, path: WorkspacePath): readonly string[] =>
  (resolved(outcome).files.get(path)?.resolved ?? [])
    .filter(({ type }) => type === 'CALLS')
    .map(({ to }) => to.key);
/** Whether `hasSymbol` of `fqn` is among the reads recorded for `path`. */
const asksFor = (outcome: ResolvePassOutcome, path: WorkspacePath, fqn: string): boolean =>
  [...(resolved(outcome).reads?.get(path)?.values() ?? [])].some(
    (query) => query.method === 'hasSymbol' && query.fqn === fqn,
  );
/** The marks in the reads recorded for `path`. */
const marksOf = (outcome: ResolvePassOutcome, path: WorkspacePath): readonly string[] =>
  [...(resolved(outcome).reads?.get(path)?.values() ?? [])]
    .flatMap((query) => ('path' in query && query.path.startsWith('asked-by-') ? [query.path] : []))
    .toSorted();

/** FILES resolved, then `saved` over them: the files that are asked, and the outcome. */
async function save(
  saved: Readonly<Record<string, string>>,
  over: Partial<PassOptions> = {},
  script: Script = {},
) {
  const files = await extract(FILES);
  const first = resolved((await pass(files)).outcome);
  const now = await extract(saved);
  const asked = new Set<string>();
  const { log, outcome } = await pass(
    files.map((file) => now.find(({ path }) => path === file.path) ?? file),
    { ...script, asked: (path) => asked.add(path) },
    {
      held: first.batches,
      resolve: new Set(now.map(({ path }) => path)),
      cascade: {
        index: new ReadIndex(first.reads),
        before: new Map(
          files.flatMap((file) =>
            now.some(({ path }) => path === file.path) ? [[file.path, compactFile(file)]] : [],
          ),
        ),
      },
      ...over,
    },
  );
  return { asked: [...asked], first, log, outcome: resolved(outcome) };
}

describe('runResolvePass: a link that answers in rounds', () => {
  it('asks every file first, then tells the link, then asks the open sites of each file again, in path order', async () => {
    const files = await extract(FILES);
    const { log, outcome } = await pass(files.toReversed());
    expect(log).toEqual(['b.py 0', 'c.py 0', 'd.py 0', 'next', 'b.py 1 1', 'd.py 1 1', 'close']);
    expect(callsOf(outcome, B)).toContain(M);
    expect(callsOf(outcome, D)).toEqual([M]);
    // What comes of them is in the order of the set, c.py with no later round between the two.
    const { batches, reads } = resolved(outcome);
    expect([...batches.keys()]).toEqual([A, B, C, D]);
    expect([...(reads?.keys() ?? [])]).toEqual([A, B, C, D]);
  });

  it('goes on while the link asks for it', async () => {
    const { log, outcome } = await pass(await extract(FILES), { rounds: 2 });
    expect(log.slice(3)).toEqual([
      'next',
      'b.py 1 1',
      'd.py 1 1',
      'next',
      'b.py 2 1',
      'd.py 2 1',
      'close',
    ]);
    expect(callsOf(outcome, D)).toEqual([M]);
  });

  it('a later round replaces answers alone: what a file loads stays, and what other sites have', async () => {
    const files = await extract(FILES);
    const { outcome } = await pass(files);
    const { outcome: without } = await pass(files, { rounds: 0 });
    const [batch, before] = [outcome, without].map((one) => resolved(one).batches.get(B));
    // c.py has no site that is asked again: all it has is the first round's.
    expect(resolved(outcome).batches.get(C)).toEqual(resolved(without).batches.get(C));
    expect(batch?.loads).toEqual(before?.loads);
    const isOpen = ({ refId }: Resolution): boolean =>
      files.some(({ refSites }) =>
        refSites.some(({ id, nameParts }) => id === refId && nameParts.at(-1) === 'm'),
      );
    expect(batch?.resolutions.filter((one) => !isOpen(one))).toEqual(
      before?.resolutions.filter((one) => !isOpen(one)),
    );
    expect(batch?.resolutions.map(({ refId }) => refId)).toEqual(
      before?.resolutions.map(({ refId }) => refId),
    );
  });

  it('what a file loads is asked once, and is there for a file that is asked again', async () => {
    const files = await extract({ ...FILES, 'b.py': `import a\n\n\n${FILES['b.py']}` });
    const { outcome } = await pass(files);
    expect(Object.values(resolved(outcome).batches.get(B)?.loads ?? {})).toEqual([[A]]);
    expect(callsOf(outcome, B)).toContain(M);
    expect(asksFor(outcome, B, '`a.py`/')).toBe(true);
  });

  it('a batch the pass gives has no site left to ask, and one answer for each', async () => {
    const { batches } = resolved((await pass(await extract(FILES))).outcome);
    for (const batch of batches.values()) {
      expect(batch).not.toHaveProperty('again');
      expect(batch.diagnostics.siteCount).toBe(batch.resolutions.length);
    }
  });

  // The link counts no site it asks for again, so what each round says is about other sites.
  it.each<readonly [string, number, number, number]>([
    ['one that timed out at first and is answered later is no longer counted', 0, 0, 0],
    ['one that is asked later and times out then is', 0, 1, 1],
    ['one that timed out at first and is not asked again stays', 2, 0, 2],
    ['each of both', 2, 1, 3],
  ])(
    'the batch says how the file stands after its last round: %s',
    async (_, first, later, all) => {
      const { outcome } = await pass(await extract(FILES), {
        degraded: (path, round) => path === B && (round === 0 ? first : later) > 0,
        timedOut: (path, round) => (path === B ? ([first, later][round] ?? 0) : 0),
      });
      const { batches, summary } = resolved(outcome);
      expect(batches.get(B)?.diagnostics).toMatchObject({ degraded: all > 0, timedOutSites: all });
      expect(batches.get(D)?.diagnostics).toMatchObject({ degraded: false, timedOutSites: 0 });
      expect(summary.degradedFiles).toEqual(all > 0 ? [B] : []);
      expect(summary.timedOutSites).toBe(all);
    },
  );

  it('its time is that of every round', async () => {
    const { outcome } = await pass(await extract(FILES), { elapsed: () => 7 });
    const { batches } = resolved(outcome);
    // python-path's own time is added to it, and is next to none.
    expect(batches.get(B)?.diagnostics.elapsedMs).toBeGreaterThanOrEqual(14);
    expect(batches.get(C)?.diagnostics.elapsedMs).toBeLessThan(14);
  });

  it('a link that is closed between the rounds: no file is complete without its later one', async () => {
    const { log, outcome } = await pass(await extract(FILES), {
      throws: (_, round) => round === 1,
    });
    const { failedFiles } = resolved(outcome);
    expect(failedFiles.map(({ path }) => path)).toEqual([B, D]);
    expect(log.filter((line) => line === 'next')).toHaveLength(1);
  });

  it('a file that throws in a later round fails alone, with the reads of both', async () => {
    const { outcome } = await pass(await extract(FILES), {
      throws: (path, round) => path === B && round === 1,
    });
    const { batches, failedFiles } = resolved(outcome);
    expect(failedFiles).toEqual([{ path: B, message: 'b.py broke', isAsked: true }]);
    expect(batches.has(B)).toBe(false);
    expect(marksOf(outcome, B)).toEqual([markOf(B, 0), markOf(B, 1)]);
    expect(callsOf(outcome, D)).toEqual([M]);
  });

  it('a file that threw in the first round is not asked again', async () => {
    const { log, outcome } = await pass(await extract(FILES), {
      throws: (path, round) => path === B && round === 0,
    });
    expect(log).not.toContain('b.py 1 1');
    expect(resolved(outcome).failedFiles.map(({ path }) => path)).toEqual([B]);
    expect(callsOf(outcome, D)).toEqual([M]);
  });

  it('files that throw in different rounds are in the order of the set', async () => {
    const { outcome } = await pass(await extract(FILES), {
      throws: (path, round) => (path === D ? round === 0 : path === B && round === 1),
    });
    expect(resolved(outcome).failedFiles.map(({ path }) => path)).toEqual([B, D]);
  });

  it('the state of the links is read after the last round', async () => {
    const { outcome } = await pass(await extract(FILES), {
      status: { state: 'degraded', restarts: 3 },
    });
    const { batches, summary } = resolved(outcome);
    expect([summary.backend, summary.report.backendRestarts]).toEqual(['degraded', 3]);
    // Each batch says it as of its own last round.
    expect([B, C].map((path) => batches.get(path)?.diagnostics.backend)).toEqual([
      'degraded',
      'ready',
    ]);
  });

  it('a link that cannot go on fails the pass, as one that cannot open does', async () => {
    const { log, outcome } = await pass(await extract(FILES), {
      next: () => Promise.reject(new Error('workspace-not-open')),
    });
    expect(outcome).toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('workspace-not-open'),
      unresolved: [B, C, D],
    });
    expect(log.at(-1)).toBe('close');
  });
});

describe('runResolvePass: whose reads are those of a later round', () => {
  it('each file has its own, of every round, and no other file’s', async () => {
    const { outcome } = await pass(await extract(FILES));
    expect(marksOf(outcome, B)).toEqual([markOf(B, 0), markOf(B, 1)]);
    expect(marksOf(outcome, C)).toEqual([markOf(C, 0)]);
    expect(marksOf(outcome, D)).toEqual([markOf(D, 0), markOf(D, 1)]);
  });

  it('a link that reads between the rounds leaves the reads of the pass unknown', async () => {
    const { outcome } = await pass(await extract(FILES), {
      next: (definitions) => void definitions.isIndexed(A),
    });
    expect(resolved(outcome).reads).toBeUndefined();
  });

  it('what is asked of the answers that stand at the end is among them', async () => {
    const target = '`a.py`/K#';
    const { outcome } = await pass(await extract(FILES), {
      // It names the class and reads nothing for it.
      later: (ref) => ({
        refId: ref.id,
        status: 'resolved',
        target: { fqn: target },
        resolvedBy: 'ty',
        confidence: 1,
      }),
    });
    expect([B, C, D].map((path) => asksFor(outcome, path, target))).toEqual([true, false, true]);
  });

  it('so are those of an answer of the first round that stands, in a file that is asked again', async () => {
    const target = '`a.py`/K#';
    const files = await extract({
      ...FILES,
      'b.py': 'def f(x):\n    x.m()\n    x.other()\n',
    });
    const { log, outcome } = await pass(files, {
      // It names the class and reads nothing for it.
      first: (ref) =>
        ref.filePath === B && ref.nameParts.at(-1) === 'other'
          ? {
              refId: ref.id,
              status: 'resolved',
              target: { fqn: target },
              resolvedBy: 'ty',
              confidence: 1,
            }
          : undefined,
    });
    expect(log).toContain('b.py 1 1');
    expect(callsOf(outcome, B).toSorted()).toEqual([target, M].toSorted());
    expect([B, C, D].map((path) => asksFor(outcome, path, target))).toEqual([true, false, false]);
  });

  it('a save asks a file again for what its later round alone read', async () => {
    // Nothing of b.py or d.py names a.py: that `m` is K's was read in the second round.
    const { asked, outcome } = await save({ 'a.py': FILES['a.py'].replace('def m', 'def n') });
    expect(asked).toEqual([B, D]);
    expect(outcome.dependents).toEqual([B, D]);
    expect(callsOf(outcome, D)).toEqual([]);
  });

  it('a save that leaves that as it was asks no file', async () => {
    const { asked, outcome } = await save({
      'a.py': FILES['a.py'].replace('return 1', 'return 2'),
    });
    expect(asked).toEqual([]);
    expect(outcome.dependents).toEqual([]);
  });

  it('a file that is asked again and says the same in its last round is no dependent', async () => {
    const { asked, first, outcome } = await save(
      { 'a.py': FILES['a.py'] },
      { stale: new Set([B]) },
    );
    expect(asked).toEqual([B]);
    expect(outcome.cascade).toEqual([B]);
    expect(outcome.dependents).toEqual([]);
    expect(outcome.batches.get(B)).toEqual(first.batches.get(B));
  });

  it('the files that are asked anew are in the order of the set, with a later round or none', async () => {
    const { outcome } = await save(
      { 'a.py': FILES['a.py'] },
      { stale: new Set([B, C, D]) },
      { later: (ref) => unresolved(ref, 'ty', 'no-definition') },
    );
    expect(outcome.cascade).toEqual([B, C, D]);
    expect(outcome.dependents).toEqual([B, D]);
  });

  it('a file of the cascade that throws in its later round is no part of it', async () => {
    const { outcome } = await save(
      { 'a.py': FILES['a.py'] },
      { stale: new Set([B]) },
      { throws: (path, round) => path === B && round === 1 },
    );
    expect(outcome.failedFiles.map(({ path }) => path)).toEqual([B]);
    expect([outcome.cascade, outcome.dependents]).toEqual([[], []]);
  });

  it('which files are asked is settled before the first question: none joins after a round', async () => {
    const asked = new Set<string>();
    const script: Script = {
      asked: (path) => asked.add(path),
      later: (ref) => unresolved(ref, 'ty', 'no-definition'),
    };
    // b.py loses the link it holds in its later round, and d.py, which holds the same, is not stale.
    const { outcome } = await save(
      { 'a.py': FILES['a.py'] },
      {
        stale: new Set([B]),
        createLinks: (options) => [
          new PythonPathResolver(options),
          fillAdapter(inRounds(script, [])),
        ],
      },
    );
    expect([...asked]).toEqual([B]);
    expect(outcome.dependents).toEqual([B]);
    expect(callsOf(outcome, B)).not.toContain(M);
    expect(outcome.batches.get(D)?.resolutions.map(({ status }) => status)).toContain('resolved');
  });

  it('the budget and a batch that arrives cut the first round alone: a file that was asked gets its later ones', async () => {
    // The time is up once b.py has been begun.
    let looks = 0;
    const now = (): number => {
      looks += 1;
      return looks === 1 ? 0 : 10;
    };
    const { first, log, outcome } = await save(
      { 'a.py': FILES['a.py'].replace('return 1', 'return 2') },
      { stale: new Set([B, D]), budget: { deadline: 5, now, atLeast: 0 } },
    );
    expect(log).toEqual(['b.py 0', 'next', 'b.py 1 1', 'close']);
    expect(outcome.cascade).toEqual([B]);
    expect(outcome.deferred).toEqual([D]);
    // b.py says what it said before, which only its later round does.
    expect(outcome.dependents).toEqual([]);
    expect(callsOf(outcome, B)).toContain(M);
    expect(outcome.batches.get(D)).toEqual(first.batches.get(D));
  });
});
