// The resolve pass applies only the files whose answers can change (loop 13 decisions 606 and 611).
// Expected values come from the doc comments of runResolvePass, ResolvePassOptions.tallies and
// ResolvePassOutcome, and from applyFile's rules worked out by hand. A tally given to a pass is a
// `mark`: one no file can have, so a sum that holds it can only have kept it.

import { createHash } from 'node:crypto';
import { createExtractor, sealExtractedFiles, type ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  applyFile,
  createDefinitionLookup,
  NullResolver,
  PythonPathResolver,
  sumTallies,
  TsPathResolver,
  unresolved,
  type ApplyTally,
  type DefinitionLookup,
  type RefSite,
  type Resolution,
  type ResolveBatch,
  type Resolver,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { queryKey, ReadIndex, type FileReads } from './cascade';
import { createCodeTier } from './code-tier';
import { compactFile, type HeldFile } from './held-files';
import { runResolvePass, type ResolvePassOutcome, type ResolverOptions } from './resolve-pass';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

async function extractOne(path: string, text: string): Promise<ExtractedFile> {
  const bytes = new TextEncoder().encode(text);
  const result = await tier.run(
    {
      path: wp(path),
      parent: wp('.'),
      language: path.endsWith('.ts') ? 'typescript' : 'python',
      sizeBytes: bytes.byteLength,
      revision_id: createHash('sha256').update(bytes).digest('hex'),
    },
    bytes,
  );
  if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code} ${result.message}`);
  return result.file;
}
async function extract(files: Readonly<Record<string, string>>): Promise<ExtractedFile[]> {
  const out: ExtractedFile[] = [];
  for (const [path, text] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- one tree at a time, as the engine does
    out.push(await extractOne(path, text));
  }
  return out;
}

const realLinks = (o: ResolverOptions): readonly Resolver[] => [
  new PythonPathResolver(o),
  new TsPathResolver(o),
  new NullResolver(),
];
type PassOptions = Partial<Parameters<typeof runResolvePass>[1]>;
const pass = (files: readonly (ExtractedFile | HeldFile)[], o: PassOptions = {}) =>
  runResolvePass(files, { rootPath: '/ws', sourceRoots: 'auto', createLinks: realLinks, ...o });
type Resolved = Extract<ResolvePassOutcome, { kind: 'resolved' }>;
function resolved(outcome: ResolvePassOutcome): Resolved {
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return outcome;
}
const keys = (map: ReadonlyMap<string, unknown>): string[] => [...map.keys()];

const NO_SITES: ApplyTally = {
  siteCount: {
    call: 0,
    import: 0,
    receiver: 0,
    'receiver-type': 0,
    base: 0,
    reference: 0,
    type: 0,
  },
  statusCount: {
    call: {},
    import: {},
    receiver: {},
    'receiver-type': {},
    base: {},
    reference: {},
    type: {},
  },
  reasonCount: {},
  byResolver: {},
  droppedNoSymbol: 0,
  edgesByType: {},
};
const mark = (droppedNoSymbol: number): ApplyTally => ({ ...NO_SITES, droppedNoSymbol });
const marks = (...paths: readonly string[]): Map<WorkspacePath, ApplyTally> =>
  new Map(paths.map((path, i) => [wp(path), mark(1000 * (i + 1))]));

/** What a watch gives the pass of a batch that saved `saved`, after `first` over `before`. */
function saving(
  before: readonly ExtractedFile[],
  first: Resolved,
  saved: readonly ExtractedFile[],
  o: PassOptions = {},
): Promise<ResolvePassOutcome> {
  if (first.reads === undefined) throw new Error('the first pass has no reads');
  const paths = new Set(saved.map((file) => file.path));
  const heldBefore = new Map(
    saved.map(({ path }) => {
      const file = before.find((f) => f.path === path);
      return [path, file === undefined ? undefined : compactFile(file)] as const;
    }),
  );
  return pass([...before.filter((f) => !paths.has(f.path)).map(compactFile), ...saved], {
    held: first.batches,
    tallies: first.tallies,
    resolve: paths,
    cascade: { index: new ReadIndex(first.reads), before: heldBefore },
    ...o,
  });
}

/** r.py reads u.py; x.py reads neither; bare.py has no site, so an empty batch. */
const FOUR = {
  'bare.py': 'V = 1\n',
  'r.py': 'from u import f\nf()\n',
  'u.py': 'def f():\n    pass\n\n\nf()\n',
  'x.py': 'def g():\n    pass\n\n\ng()\n',
};
const U_WITHOUT_F = 'def h():\n    pass\n\n\nh()\n';
/** u.py read by many: r.py reads its f, every k*.py its k. */
const HUB = 'def k():\n    pass\n\n\ndef f():\n    pass\n\n\nk()\n';
const HUB_WITHOUT_F = HUB.replace('def f', 'def f2');
const HUB_NEW_BODY = HUB.replace('pass', 'return 1');

/** The shipped links; the resolution of `broken` throws. */
const throwingAt =
  (broken: string) =>
  (o: ResolverOptions): readonly Resolver[] =>
    realLinks(o).map((link) => ({
      id: link.id,
      precision: link.precision,
      capabilities: link.capabilities,
      open: (ws) => link.open(ws),
      fileChanged: (path, text) => link.fileChanged(path, text),
      resolve: (path, refs, ctx) =>
        path === broken ? Promise.reject(new Error('broke')) : link.resolve(path, refs, ctx),
      status: () => link.status(),
      close: () => link.close(),
    }));

describe('tallies: what applyFile counted of each file with a batch', () => {
  it('one per file of `batches`, in set order; the summary is their sum', async () => {
    const files = await extract(FOUR);
    const { batches, tallies, summary } = resolved(await pass(files.toReversed()));
    expect(keys(tallies)).toEqual(keys(batches));
    expect(keys(tallies)).toEqual(['bare.py', 'r.py', 'u.py', 'x.py']);
    expect(tallies.get(wp('bare.py'))).toEqual(NO_SITES);
    // r.py: its import and its call, each resolved to u.py's f, and the LOADS of u.py.
    expect(tallies.get(wp('r.py'))).toEqual({
      ...NO_SITES,
      siteCount: { ...NO_SITES.siteCount, call: 1, import: 1 },
      statusCount: { ...NO_SITES.statusCount, call: { resolved: 1 }, import: { resolved: 1 } },
      byResolver: { 'python-path': 2 },
      edgesByType: { CALLS: 1, IMPORTS: 1, LOADS: 1 },
    });
    expect(tallies.get(wp('x.py'))?.edgesByType).toEqual({ CALLS: 1 });
    expect(summary.edgeCounts).toEqual({ CALLS: 3, IMPORTS: 1, INHERITS_FROM: 0 });
    expect([summary.report.siteCount.call, summary.report.edgeCount]).toEqual([3, 5]);
  });

  it('a file whose resolution throws has none', async () => {
    const files = await extract(FOUR);
    const { failedFiles, tallies, batches } = resolved(
      await pass(files, { createLinks: throwingAt('x.py') }),
    );
    expect(failedFiles.map(({ path }) => path)).toEqual(['x.py']);
    expect([tallies.has(wp('x.py')), keys(tallies)]).toEqual([false, keys(batches)]);
  });

  it('nor one a save reaches: the tally it was held with is not counted', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files));
    const u = await extractOne('u.py', U_WITHOUT_F);
    const next = resolved(
      await saving(files, first, [u], {
        createLinks: throwingAt('r.py'),
        tallies: marks('r.py', 'x.py'),
      }),
    );
    expect(next.failedFiles.map(({ path }) => path)).toEqual(['r.py']);
    expect([next.tallies.has(wp('r.py')), next.batches.has(wp('r.py'))]).toEqual([false, false]);
    // x.py's mark (2000) alone.
    expect(next.summary.report.droppedNoSymbol).toBe(2000);
  });
});

describe('a held file nothing reaches keeps its tally and is not applied again', () => {
  it('the very object given, counted in the summary; no `compact` entry; the reached file and the saved one are applied', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files));
    const u = await extractOne('u.py', U_WITHOUT_F);
    const given = marks('r.py', 'u.py', 'x.py');
    const next = resolved(await saving(files, first, [u], { tallies: given }));
    expect(next.cascade).toEqual(['r.py']);
    expect(next.tallies.get(wp('x.py'))).toBe(given.get(wp('x.py')));
    // r.py's import and call now name nothing; u.py calls its own h.
    expect(next.tallies.get(wp('r.py'))?.edgesByType).toEqual({ LOADS: 1 });
    expect(next.tallies.get(wp('u.py'))?.edgesByType).toEqual({ CALLS: 1 });
    // x.py's mark (3000), and no other given one.
    expect(next.summary.report.droppedNoSymbol).toBe(3000);
    expect([next.compact.has(wp('x.py')), next.compact.has(wp('r.py'))]).toEqual([false, true]);
    expect(keys(next.files)).toEqual(['u.py']);
    expect(keys(next.tallies)).toEqual(keys(next.batches));
  });

  it('the same outcome as the pass that applies every file, `compact` apart', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files));
    const u = await extractOne('u.py', U_WITHOUT_F);
    const { compact: kept, ...next } = resolved(await saving(files, first, [u]));
    const without = resolved(await saving(files, first, [u], { tallies: new Map() }));
    const { compact: all, ...applied } = without;
    expect(next).toEqual(applied);
    // Every held file, when none has a tally to keep.
    expect(keys(all)).toEqual(['bare.py', 'r.py', 'x.py']);
    expect(kept.get(wp('r.py'))).toEqual(all.get(wp('r.py')));
  });

  it('a held file with no tally given is applied', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files));
    const u = await extractOne('u.py', U_WITHOUT_F);
    const next = resolved(await saving(files, first, [u], { tallies: marks('r.py') }));
    expect(next.tallies.get(wp('x.py'))?.edgesByType).toEqual({ CALLS: 1 });
    expect(next.compact.has(wp('x.py'))).toBe(true);
  });

  it('a file given extracted is applied, whatever its tally: it has its `files` entry', async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files));
    const next = resolved(
      await pass(files, {
        held: first.batches,
        tallies: marks('r.py', 'u.py', 'x.py'),
        resolve: new Set([wp('u.py')]),
        cascade: { index: new ReadIndex(first.reads ?? new Map()), before: new Map() },
      }),
    );
    expect(next.cascade).toEqual([]);
    expect(keys(next.files)).toEqual(['bare.py', 'r.py', 'u.py', 'x.py']);
    expect(next.tallies.get(wp('x.py'))?.edgesByType).toEqual({ CALLS: 1 });
    expect(next.tallies).toEqual(first.tallies);
    expect(next.files.get(wp('x.py'))).toEqual(first.files.get(wp('x.py')));
  });

  it("its batch still counts in the summary's degraded and timed-out figures", async () => {
    const files = await extract(FOUR);
    const first = resolved(await pass(files));
    const x = first.batches.get(wp('x.py'));
    if (x === undefined) throw new Error('no batch for x.py');
    const bad: ResolveBatch = {
      ...x,
      diagnostics: { ...x.diagnostics, degraded: true, timedOutSites: 7 },
    };
    const u = await extractOne('u.py', U_WITHOUT_F);
    const held = new Map([...first.batches, [wp('x.py'), bad] as const]);
    const { summary, compact } = resolved(await saving(files, first, [u], { held }));
    expect(compact.has(wp('x.py'))).toBe(false);
    expect([summary.report.degradedBatches, summary.degradedFiles, summary.timedOutSites]).toEqual([
      1,
      ['x.py'],
      7,
    ]);
  });
});

/** Every call names u.py's f, whatever the set holds: its answers never change. */
const stubborn = (): readonly Resolver[] => [
  {
    id: 'stubborn',
    precision: 'syntactic',
    capabilities: {
      extensions: ['.py'],
      kinds: ['call', 'import'],
      host: 'headless',
      maxConcurrentFiles: 1,
    },
    open: () => Promise.resolve(),
    fileChanged: () => Promise.resolve(),
    resolve: (filePath, refs) =>
      Promise.resolve({
        resolutions: refs.map((ref) => ({
          refId: ref.id,
          status: 'resolved' as const,
          target: { fqn: '`u.py`/f().', filePath: wp('u.py') },
          resolvedBy: 'stubborn',
          confidence: 0.5,
        })),
        diagnostics: {
          resolverId: 'stubborn',
          filePath,
          siteCount: refs.length,
          backend: 'ready',
          degraded: false,
          elapsedMs: 0,
          timedOutSites: 0,
        },
      }),
    status: () => ({ resolverId: 'stubborn', state: 'ready', restarts: 0 }),
    close: () => Promise.resolve(),
  },
];

describe('a file whose recorded reads answer differently is applied again', () => {
  it('though its links answer as before and it keeps its batch: its edge names a symbol that is gone', async () => {
    const files = await extract({ 'r.py': 'f()\n', 'u.py': FOUR['u.py'] });
    const first = resolved(await pass(files, { createLinks: stubborn }));
    expect(first.tallies.get(wp('r.py'))?.edgesByType).toEqual({ CALLS: 1 });
    const u = await extractOne('u.py', 'V = 1\n');
    const next = resolved(await saving(files, first, [u], { createLinks: stubborn }));
    expect([next.cascade, next.dependents]).toEqual([['r.py'], []]);
    expect(next.batches.get(wp('r.py'))).toBe(first.batches.get(wp('r.py')));
    const { edgesByType, droppedNoSymbol } = next.tallies.get(wp('r.py')) ?? NO_SITES;
    expect([edgesByType, droppedNoSymbol]).toEqual([{}, 1]);
    expect(next.compact.get(wp('r.py'))?.resolved).toEqual([]);
  });

  it('a deferred file too: its old answers, its edges as the set is now', async () => {
    const files = await extract({ 'r.py': 'f()\n', 'u.py': FOUR['u.py'] });
    const first = resolved(await pass(files, { createLinks: stubborn }));
    const u = await extractOne('u.py', 'V = 1\n');
    const budget = { deadline: 0, now: () => 1, atLeast: 0 };
    const next = resolved(await saving(files, first, [u], { createLinks: stubborn, budget }));
    expect([next.deferred, next.cascade]).toEqual([['r.py'], []]);
    const { edgesByType, droppedNoSymbol } = next.tallies.get(wp('r.py')) ?? NO_SITES;
    expect([edgesByType, droppedNoSymbol]).toEqual([{}, 1]);
    expect(next.compact.has(wp('r.py'))).toBe(true);
  });
});

/**
 * The held files whose answers a save of u.py as `text` read, and the files it applied, in a workspace with
 * `readers` files that read u.py's k.
 */
async function appliedBySave(readers: number, text: string, o: PassOptions = {}) {
  const more = Array.from({ length: readers }, (_, i) => [
    `k${String(i)}.py`,
    'from u import k\nk()\n',
  ]);
  const files = await extract({ ...FOUR, ...Object.fromEntries(more), 'u.py': HUB });
  const first = resolved(await pass(files));
  const read = new Set<string>();
  const held = new Map(
    [...first.batches].map(([path, batch]) => [
      path,
      {
        ...batch,
        get resolutions() {
          read.add(path);
          return batch.resolutions;
        },
      },
    ]),
  );
  const u = await extractOne('u.py', text);
  const next = resolved(await saving(files, first, [u], { held, ...o }));
  return { read: [...read].toSorted(), applied: [...keys(next.compact), ...keys(next.files)] };
}

describe('the work of a save does not grow with the workspace (loop 13 decision 611)', () => {
  it.each([
    ['takes away the name one file reads', HUB_WITHOUT_F, ['r.py']],
    ['changes a body alone', HUB_NEW_BODY, []],
  ])(
    'a save that %s: the same answers read and files applied with 2 other readers or 40',
    async (_what, text, reached) => {
      const small = await appliedBySave(2, text);
      expect(small).toEqual({ read: reached, applied: [...reached, 'u.py'] });
      expect(await appliedBySave(40, text)).toEqual(small);
    },
  );

  it('the count sees an application: with no tally kept, every held file is read and applied', async () => {
    const every = ['bare.py', 'k0.py', 'k1.py', 'r.py', 'x.py'];
    expect(await appliedBySave(2, HUB_NEW_BODY, { tallies: new Map() })).toEqual({
      read: every,
      applied: [...every, 'u.py'],
    });
  });
});

// ── Loop 13 decision 611, guard (a): every query applyFile makes is one the pass recorded for the file ──

/** Python and TypeScript files that load, call, extend and use each other's functions. */
const CORPUS = {
  'a.py':
    'from b import B, f\nimport c\n\n\nclass A(B):\n    def m(self):\n        return f(c.g())\n',
  'b.py':
    'import c\nfrom c import g as h, nothing\n\n\ndef f(x):\n    return h()\n\n\nclass B:\n    pass\n',
  'c.py': 'import a\n\n\ndef g():\n    return sorted([], key=g)\n\n\ng(a.A().m())\n',
  'p.ts':
    "import { Q, q } from './q';\nimport './s';\nclass P extends Q { m() { return [1].map(q); } }\nnew P().m();\n",
  'q.ts':
    "export function q(x: number) { return x; }\nexport class Q { m() { return q(1); } }\nexport * from './s';\n",
  's.ts': "import { q, missing } from './q';\nq(2);\nmissing();\n",
};

/** Each member applyFile may ask, as the query the recorder records for it. */
const RECORDED = {
  hasSymbol: (fqn: string) => queryKey({ method: 'hasSymbol', fqn }),
  symbolAt: (path: WorkspacePath, row: number, column: number) =>
    queryKey({ method: 'symbolAt', path, row, column }),
  isIndexed: (path: WorkspacePath) => queryKey({ method: 'isIndexed', path }),
};

/**
 * `inner`, throwing on what was not recorded for `file`: any member but the three, and any arguments not
 * among `reads`, unless they are about the file itself or the symbol a recorded symbolAt answered.
 */
function strict(
  inner: DefinitionLookup,
  file: ExtractedFile,
  reads: FileReads,
  asked: Set<string>,
): DefinitionLookup {
  const own = new Set<string>(file.symbols.map((sym) => sym.fqn));
  const located = new Set<string>();
  const check = (method: string, key: string, isOwn: boolean): void => {
    if (!isOwn && !reads.has(key)) throw new Error(`${file.path}: ${key} is no recorded read`);
    if (!isOwn) asked.add(method);
  };
  const members: Partial<DefinitionLookup> = {
    hasSymbol: (fqn) => {
      check('hasSymbol', RECORDED.hasSymbol(fqn), own.has(fqn) || located.has(fqn));
      return inner.hasSymbol(fqn);
    },
    symbolAt: (path, row, column) => {
      check('symbolAt', RECORDED.symbolAt(path, row, column), path === file.path);
      const fqn = inner.symbolAt(path, row, column);
      if (fqn !== undefined) located.add(fqn);
      return fqn;
    },
    isIndexed: (path) => {
      check('isIndexed', RECORDED.isIndexed(path), path === file.path);
      return inner.isIndexed(path);
    },
  };
  return new Proxy(inner, {
    get(_target, member) {
      const recorded: unknown = Reflect.get(members, member);
      if (recorded === undefined) {
        throw new Error(`${file.path}: applyFile read ${String(member)}, which nothing records`);
      }
      return recorded;
    },
  });
}

/** The pass over `files`, then each file applied again through the strict lookup of its own reads. */
async function applyStrictly(files: readonly ExtractedFile[], o: PassOptions) {
  const outcome = resolved(await pass(files, o));
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('seal failed');
  const lookup = createDefinitionLookup(sealed.set);
  const asked = new Set<string>();
  const tallies: ApplyTally[] = [];
  for (const file of files) {
    const batch = outcome.batches.get(file.path);
    const reads = outcome.reads?.get(file.path);
    if (batch === undefined || reads === undefined) continue;
    const applied = applyFile(file, [batch], strict(lookup, file, reads, asked));
    expect(applied).toEqual(applyFile(file, [batch], lookup));
    tallies.push(applied.tally);
  }
  return { asked: [...asked].toSorted(), tally: sumTallies(tallies) };
}

/** Every site answered in one form, or not at all; with `loaded`, every import loads those files. */
const inForm =
  (form: Partial<Resolution> | undefined, loaded?: readonly WorkspacePath[]) =>
  (): readonly Resolver[] =>
    stubborn().map((base) => ({
      ...base,
      capabilities: { ...base.capabilities, extensions: ['.py', '.ts'] },
      resolve: async (path, refs) => ({
        ...(await base.resolve(path, refs)),
        resolutions: refs.map((ref: RefSite) =>
          form === undefined
            ? unresolved(ref, 'forms', 'no-definition')
            : {
                refId: ref.id,
                status: 'resolved',
                resolvedBy: 'forms',
                confidence: 0.5,
                ...form,
              },
        ),
      }),
      ...(loaded === undefined
        ? {}
        : {
            loads: (_path, questions) =>
              Promise.resolve(new Map(questions.map((q) => [q.id, loaded]))),
          }),
    }));

describe('every query applyFile makes is among the reads the pass recorded for its file', () => {
  it('for what the shipped links answer', async () => {
    const { tally } = await applyStrictly(await extract(CORPUS), {});
    // Anti-vacuity: each kind of edge is made.
    expect(Object.keys(tally.edgesByType).toSorted()).toEqual([
      'CALLS',
      'IMPORTS',
      'INHERITS_FROM',
      'LOADS',
      'REFERENCES',
    ]);
  });

  // One form per pass: a read one form's answers record would hide a query of another's that records none.
  const at = { filePath: wp('b.py'), position: { row: 4, column: 4 } };
  const G = '`c.py`/g().';
  const FORMS: readonly (readonly [string, Partial<Resolution>, readonly string[]])[] = [
    ['a target', { target: { fqn: G, filePath: wp('c.py') } }, ['hasSymbol']],
    ['a target and a definition', { target: { fqn: G }, definition: at }, ['hasSymbol']],
    ['a target nothing holds', { target: { fqn: '`gone.py`/g().' } }, ['hasSymbol']],
    ['a definition alone', { definition: at }, ['symbolAt']],
    [
      'a definition of no symbol',
      { definition: { ...at, position: { row: 1, column: 0 } } },
      ['symbolAt'],
    ],
    [
      'candidates',
      {
        status: 'ambiguous',
        target: { fqn: '`b.py`/f().', filePath: wp('b.py') },
        candidates: [
          { fqn: G, filePath: wp('q.ts') },
          { fqn: '`b.py`/B#', filePath: wp('s.ts') },
          { fqn: '`gone.py`/g().', filePath: wp('gone.py') },
        ],
      },
      ['hasSymbol'],
    ],
    [
      'a module and no target',
      { status: 'unresolved', confidence: 0, module: wp('b.py') },
      ['isIndexed'],
    ],
    ['a module nothing holds', { status: 'external', module: wp('gone.py') }, ['isIndexed']],
  ];
  it.each(FORMS)('for answers with %s', async (_form, form, members) => {
    const { asked } = await applyStrictly(await extract(CORPUS), { createLinks: inForm(form) });
    expect(asked).toEqual(members);
  });

  it('for the files an import loads: itself, others, and one that is not there', async () => {
    const files = await extract(CORPUS);
    const loaded = [...files.map((f) => f.path), wp('gone.py')];
    const createLinks = inForm(undefined, loaded);
    const { asked, tally } = await applyStrictly(files, { createLinks });
    expect(asked).toEqual(['hasSymbol']);
    expect(tally.edgesByType.LOADS ?? 0).toBeGreaterThan(5);
  });
});
