// The files a watch's passes share (loop 13 decisions 606 and 611): PassWorkspace, and runResolvePass with
// one kept from pass to pass. Expected values come from their doc comments. A kept workspace changes no
// answer, whatever the pass before it took; and what a save costs does not depend on how many files the
// workspace has: `put`s into the index, and held files read whole, counted at two sizes.

import { createHash } from 'node:crypto';
import { createExtractor, sealExtractedFiles, type ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import { createDefinitionLookup, DefinitionIndex } from '@cpg/resolve';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReadIndex } from './cascade';
import { createCodeTier } from './code-tier';
import { defaultResolvers } from './engine';
import { compactFile, lookupFile, type HeldFile, type PassFile } from './held-files';
import { runResolvePass, type ResolvePassOutcome, type ResolverOptions } from './resolve-pass';
import { PassWorkspace } from './resolve-stages/workspace';

afterEach(() => {
  vi.restoreAllMocks();
});

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

/** `file`, noting each time it is read whole (of a pass, only `lookupFile` reads `calls`, and once). */
const noting = (file: HeldFile, read: string[]): HeldFile => ({
  ...file,
  get calls() {
    read.push(file.path);
    return file.calls;
  },
});

async function extractOne(path: string, text: string, language = 'python'): Promise<ExtractedFile> {
  const bytes = new TextEncoder().encode(text);
  const result = await tier.run(
    {
      path: wp(path),
      parent: wp('.'),
      language,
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

const F_OF_U = '`u.py`/f().';
/** r.py reads u.py; x.py reads neither. */
const THREE = {
  'r.py': 'from u import f\nf()\n',
  'u.py': 'def f():\n    pass\n',
  'x.py': 'def g():\n    pass\n\n\ng()\n',
};
const U_WITHOUT_F = 'def h():\n    pass\n\n\nh()\n';

describe('PassWorkspace', () => {
  it('has the files it took in path order by code unit, and answers as a lookup over them sealed', async () => {
    const files = await extract({ 'b.py': 'B = 1\n', 'a.py': 'A = 1\n', 'B.py': 'C = 1\n' });
    const workspace = new PassWorkspace();
    expect(workspace.take(files)).toEqual([]);
    expect([...workspace.files.keys()]).toEqual(['B.py', 'a.py', 'b.py']);
    expect([...workspace.paths]).toEqual(['B.py', 'a.py', 'b.py']);
    for (const file of files) expect(workspace.files.get(file.path)).toBe(file);
    const sealed = sealExtractedFiles(files);
    if (sealed.kind !== 'ok') throw new Error('seal failed');
    const fresh = createDefinitionLookup(sealed.set);
    for (const [path, name] of [
      ['a.py', 'A'],
      ['b.py', 'B'],
      ['B.py', 'C'],
      ['a.py', 'B'],
    ] as const) {
      const named = workspace.definitions.symbolNamed(wp(path), name);
      expect(named).toBe(fresh.symbolNamed(wp(path), name));
      expect(named === undefined).toBe(path === 'a.py' && name === 'B');
    }
  });

  it('a second take: exactly its files, the ones that came, went and changed', async () => {
    const [r, u, x] = (await extract(THREE)).map(compactFile);
    if (r === undefined || u === undefined || x === undefined) throw new Error('three files');
    const workspace = new PassWorkspace();
    workspace.take([r, u, x]);
    const { definitions } = workspace;
    expect([definitions.hasSymbol(F_OF_U), definitions.isIndexed(x.path)]).toEqual([true, true]);
    workspace.release();
    const changed = await extractOne('u.py', U_WITHOUT_F);
    const y = await extractOne('a.py', 'def k():\n    pass\n');
    workspace.take([y, r, changed]);
    expect([...workspace.files]).toEqual([
      ['a.py', y],
      ['r.py', r],
      ['u.py', changed],
    ]);
    const now = workspace.definitions;
    expect(
      [F_OF_U, '`u.py`/h().', '`a.py`/k().', '`x.py`/g().'].map((s) => now.hasSymbol(s)),
    ).toEqual([false, true, true, false]);
    expect(now.isIndexed(x.path)).toBe(false);
  });

  it('puts into its index only the files that are not the objects it holds', async () => {
    const held = (await extract(THREE)).map(compactFile);
    const workspace = new PassWorkspace();
    workspace.take(held);
    workspace.release();
    const put = vi.spyOn(DefinitionIndex.prototype, 'put');
    workspace.take(held);
    expect(put).not.toHaveBeenCalled();
    // The same text held anew is another object: it may say something else.
    const [r, u, x] = held;
    if (r === undefined || u === undefined || x === undefined) throw new Error('three files');
    workspace.take([r, { ...u }, x]);
    expect(put.mock.calls.map(([{ path }]) => path)).toEqual(['u.py']);
  });

  it('two files of one path: those paths once each, in code-unit order, and nothing is taken', async () => {
    const files = await extract(THREE);
    const [r, u, x] = files;
    if (r === undefined || u === undefined || x === undefined) throw new Error('three files');
    const workspace = new PassWorkspace();
    workspace.take([u.path === 'u.py' ? compactFile(u) : u]);
    expect(workspace.take([x, x, r, r, x])).toEqual(['r.py', 'x.py']);
    expect([...workspace.files.keys()]).toEqual(['u.py']);
    expect([u, r].map(({ path }) => workspace.definitions.isIndexed(path))).toEqual([true, false]);
  });

  it('paths is the same object until a path comes or goes', async () => {
    const [r, u, x] = (await extract(THREE)).map(compactFile);
    if (r === undefined || u === undefined || x === undefined) throw new Error('three files');
    const workspace = new PassWorkspace();
    workspace.take([r, u]);
    const { paths } = workspace;
    workspace.release();
    workspace.take([{ ...u }, r]);
    expect(workspace.paths).toBe(paths);
    // As many paths as before, one of them another.
    workspace.take([r, x]);
    expect(workspace.paths).not.toBe(paths);
    expect([...workspace.paths]).toEqual(['r.py', 'x.py']);
    // Who kept the old set still has it as it was.
    expect([...paths]).toEqual(['r.py', 'u.py']);
  });

  it("extraction: an extracted file itself; lookupFile of a held one, the same object until 'release'", async () => {
    const [r, u] = await extract(THREE);
    if (r === undefined || u === undefined) throw new Error('two files');
    const held = compactFile(r);
    const workspace = new PassWorkspace();
    workspace.take([held, u]);
    expect(workspace.extraction(u)).toBe(u);
    const whole = workspace.extraction(held);
    expect(whole).toEqual(lookupFile(held));
    expect(workspace.extraction(held)).toBe(whole);
    workspace.release();
    workspace.take([held, u]);
    expect(workspace.extraction(held)).not.toBe(whole);
  });

  it('released, it holds no file given extracted: a batch of thousands leaves none of its nodes behind', async () => {
    const [r, u, x] = await extract(THREE);
    if (r === undefined || u === undefined || x === undefined) throw new Error('three files');
    const workspace = new PassWorkspace();
    workspace.take([compactFile(r), u, compactFile(x)]);
    workspace.release();
    expect(workspace.files.size).toBe(0);
    const { definitions } = workspace;
    expect([r, u, x].map(({ path }) => definitions.isIndexed(path))).toEqual([true, false, true]);
    expect(definitions.hasSymbol(F_OF_U)).toBe(false);
  });

  it('a take that throws leaves nothing that a later take does not put right', async () => {
    const [r, u, x] = (await extract(THREE)).map(compactFile);
    if (r === undefined || u === undefined || x === undefined) throw new Error('three files');
    const workspace = new PassWorkspace();
    workspace.take([r, u, x]);
    // As `put` says: when it throws, it holds nothing of the path, not what it held before.
    const put = vi
      .spyOn(DefinitionIndex.prototype, 'put')
      .mockImplementationOnce(function putThatThrows(this: DefinitionIndex, { path }) {
        this.remove(path);
        throw new Error('out of memory');
      });
    expect(() => workspace.take([r, { ...u }])).toThrow('out of memory');
    put.mockRestore();
    // The very files of the first take, u.py's object too.
    workspace.take([r, u, x]);
    const { definitions } = workspace;
    expect([r, u, x].map(({ path }) => definitions.isIndexed(path))).toEqual([true, true, true]);
    expect(definitions.hasSymbol(F_OF_U)).toBe(true);
  });

  // The next four: test review.
  it('the same extracted files taken again after a release: they are there again', async () => {
    const files = await extract(THREE);
    const workspace = new PassWorkspace();
    workspace.take(files);
    workspace.release();
    workspace.take(files);
    expect(workspace.definitions.hasSymbol(F_OF_U)).toBe(true);
    expect(files.map(({ path }) => workspace.definitions.isIndexed(path))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('a take without ambient channels: none, whatever the take before it had', async () => {
    const files = await extract(THREE);
    const workspace = new PassWorkspace();
    workspace.take(
      files,
      new Map([[wp('types/a.d.ts'), { names: ['log'], carries: true, merges: true }]]),
    );
    expect(workspace.definitions.augmented?.('log')).toEqual({
      named: true,
      carried: true,
      merged: true,
    });
    workspace.release();
    workspace.take(files);
    expect(workspace.definitions.augmented?.('log')).toEqual({
      named: false,
      carried: false,
      merged: false,
    });
  });

  it('release lets go of what was read of a held file: the next pass that asks reads it again', async () => {
    const read: string[] = [];
    const held = (await extract(THREE)).map((file) => noting(compactFile(file), read));
    const workspace = new PassWorkspace();
    const ask = (): string | undefined => workspace.definitions.symbolNamed(wp('u.py'), 'f');
    workspace.take(held);
    expect([ask(), ask(), read]).toEqual([F_OF_U, F_OF_U, ['u.py']]);
    workspace.release();
    workspace.take(held);
    expect([ask(), read]).toEqual([F_OF_U, ['u.py', 'u.py']]);
  });

  it('a held classic script is read as it enters, not at every pass', async () => {
    const read: string[] = [];
    const script = await extractOne('d.js', 'function log() {}\n', 'javascript');
    const held = [noting(compactFile(script), read)];
    const workspace = new PassWorkspace();
    workspace.take(held);
    workspace.release();
    read.length = 0;
    workspace.take(held);
    // Its top-level declarations are globals: any name may be one.
    expect(workspace.definitions.augmented?.('log')).toEqual({
      named: false,
      carried: true,
      merged: true,
    });
    expect(read).toEqual([]);
  });
});

type PassOptions = Partial<Parameters<typeof runResolvePass>[1]>;
const pass = (files: readonly PassFile[], o: PassOptions = {}): Promise<ResolvePassOutcome> =>
  runResolvePass(files, {
    rootPath: '/ws',
    sourceRoots: 'auto',
    createLinks: (options) => defaultResolvers(options),
    ...o,
  });
type Resolved = Extract<ResolvePassOutcome, { kind: 'resolved' }>;
function resolved(outcome: ResolvePassOutcome): Resolved {
  if (outcome.kind !== 'resolved') throw new Error(`the pass failed: ${outcome.message}`);
  return outcome;
}

/** What a watch gives the pass of a batch that saved `saved`, after `first` over `held`. */
function savePass(
  held: readonly HeldFile[],
  first: Resolved,
  saved: readonly ExtractedFile[],
): { readonly files: readonly PassFile[]; readonly options: PassOptions } {
  if (first.reads === undefined) throw new Error('the first pass has no reads');
  const paths = new Set(saved.map((file) => file.path));
  return {
    files: [...held.filter((f) => !paths.has(f.path)), ...saved],
    options: {
      held: first.batches,
      tallies: first.tallies,
      resolve: paths,
      cascade: {
        index: new ReadIndex(first.reads),
        before: new Map(
          saved.map(({ path }) => [path, held.find((f) => f.path === path)] as const),
        ),
      },
    },
  };
}
/** An outcome but for the time its links took. */
const untimed = (outcome: ResolvePassOutcome): unknown => {
  const { batches, files, compact, tallies, reads, summary, ...rest } = resolved(outcome);
  const plain = [...batches].map(([path, { diagnostics, ...batch }]) => {
    const { elapsedMs: _elapsedMs, ...said } = diagnostics;
    return [path, batch, said];
  });
  return { ...rest, summary, plain, files, compact, tallies, reads };
};

describe('runResolvePass with the workspace of the passes before it', () => {
  it.each([
    ['nothing: it is new', () => Promise.resolve()],
    [
      'the files as they were held',
      (workspace: PassWorkspace, held: readonly HeldFile[]) => pass(held, { workspace }),
    ],
    [
      'a batch that was never written',
      async (workspace: PassWorkspace, held: readonly HeldFile[]) =>
        pass(
          [
            await extractOne('u.py', 'V = 1\n'),
            await extractOne('z.py', 'def f(): ...\n'),
            ...held.slice(2),
          ],
          {
            workspace,
          },
        ),
    ],
    [
      'the files of a pass that failed',
      (workspace: PassWorkspace, held: readonly HeldFile[]) =>
        pass(held.slice(1), {
          workspace,
          createLinks: () => {
            throw new Error('no links');
          },
        }),
    ],
  ])('the outcome is that of a pass with none, after %s', async (_what, earlier) => {
    const held = (await extract(THREE)).map(compactFile);
    const first = resolved(await pass(held));
    const { files, options } = savePass(held, first, [await extractOne('u.py', U_WITHOUT_F)]);
    const workspace = new PassWorkspace();
    await earlier(workspace, held);
    const kept = await pass(files, { ...options, workspace });
    expect(untimed(kept)).toEqual(untimed(await pass(files, options)));
    // Anti-vacuity: the save reaches r.py.
    expect(resolved(kept).dependents).toEqual(['r.py']);
  });

  it('is released when the pass ends, resolved or failed', async () => {
    const files = await extract(THREE);
    const workspace = new PassWorkspace();
    resolved(await pass(files, { workspace }));
    expect([workspace.files.size, workspace.definitions.isIndexed(wp('u.py'))]).toEqual([0, false]);
    const outcome = await pass(files, {
      workspace,
      createLinks: () => {
        throw new Error('no links');
      },
    });
    expect(outcome).toEqual({ kind: 'failed', message: 'no links', unresolved: ['r.py', 'x.py'] });
    expect([workspace.files.size, workspace.definitions.isIndexed(wp('u.py'))]).toEqual([0, false]);
  });

  // The next two: test review.
  it('a file that makes a source root reaches its importers, in the first pass and in the retry', async () => {
    const held = (await extract({ 'p.py': 'from s import f\nf()\n' })).map(compactFile);
    const first = resolved(await pass(held));
    const s = await extractOne('app/src/s.py', 'def f():\n    pass\n');
    const { files, options } = savePass(held, first, [s]);
    const workspace = new PassWorkspace();
    // The write of the first is refused: what is held, and what the second compares with, is `held`.
    const outcomes = [
      await pass(files, { ...options, workspace }),
      await pass(files, { ...options, workspace }),
    ];
    expect(outcomes.map((o) => resolved(o).dependents)).toEqual([['p.py'], ['p.py']]);
  });

  it('a take that throws: the pass fails, and says which files it leaves unresolved', async () => {
    const workspace = new PassWorkspace();
    vi.spyOn(DefinitionIndex.prototype, 'put').mockImplementationOnce(() => {
      throw new Error('out of memory');
    });
    expect(await pass(await extract(THREE), { workspace })).toEqual({
      kind: 'failed',
      message: 'out of memory',
      unresolved: ['r.py', 'x.py'],
    });
  });
});

/** u.py's k is read by every k*.py, its f by r.py. */
const HUB = 'def k():\n    pass\n\n\ndef f():\n    pass\n\n\nk()\n';

/** The work of the save after the first, in a workspace with `readers` files that read u.py's k. */
async function workOfSave(readers: number, text: string) {
  const more = Array.from({ length: readers }, (_, i) => [
    `k${String(i)}.py`,
    'from u import k\nk()\n',
  ]);
  const extracted = await extract({ ...THREE, ...Object.fromEntries(more), 'u.py': HUB });
  const read: string[] = [];
  const held = extracted.map((file) => noting(compactFile(file), read));
  const first = resolved(await pass(held));
  const workspace = new PassWorkspace();
  await pass(held, { ...savePass(held, first, []).options, workspace });
  read.length = 0;
  const put = vi.spyOn(DefinitionIndex.prototype, 'put');
  const u = await extractOne('u.py', text);
  const { files, options } = savePass(held, first, [u]);
  resolved(await pass(files, { ...options, workspace }));
  const work = { read: [...new Set(read)].toSorted(), puts: put.mock.calls.length };
  put.mockRestore();
  return work;
}

describe('the work of a save does not grow with the workspace (loop 13 decision 611)', () => {
  it.each([
    ['takes away the name one file reads', HUB.replace('def f', 'def f2'), ['r.py', 'u.py']],
    ['changes a body alone', HUB.replace('pass', 'return 1'), ['u.py']],
  ])(
    'a save that %s: the same files read whole and put into an index with 2 other readers or 40',
    async (_what, text, read) => {
      const small = await workOfSave(2, text);
      expect(small.read).toEqual(read);
      // Anti-vacuity: the saved file is put, and in the comparison with what was held.
      expect(small.puts).toBeGreaterThan(0);
      expect(small.puts).toBeLessThan(5);
      expect(await workOfSave(40, text)).toEqual(small);
    },
  );
});

/** What the pass gave its links of the Python layout. */
type Layout = Pick<ResolverOptions, 'sourceRoots' | 'projectPackages'>;

const PROJECT = wp('lib/pyproject.toml');
const shipping = (name: string): ReadonlyMap<WorkspacePath, string> =>
  new Map([
    [
      PROJECT,
      `[build-system]\nbuild-backend = "hatchling.build"\n[tool.hatch.build.targets.wheel]\npackages = ["${name}"]\n`,
    ],
  ]);

/** The layouts of passes over the files and texts given, one after the other, in one workspace. */
async function layoutsOf(
  ...passes: readonly {
    files: readonly PassFile[];
    now: ReadonlyMap<WorkspacePath, string | undefined>;
  }[]
): Promise<Layout[]> {
  const workspace = new PassWorkspace();
  const layouts: Layout[] = [];
  for (const { files, now } of passes) {
    const createLinks = (options: ResolverOptions) => {
      layouts.push(options);
      return defaultResolvers(options);
    };
    // oxlint-disable-next-line no-await-in-loop -- one pass after the other
    resolved(await pass(files, { workspace, projects: { now }, createLinks }));
  }
  return layouts;
}

describe("the auto Python layout is worked out again only when a path or a project's text moved", () => {
  // A project ships a name only when a file of its own has it: lib has k and n.
  const FILES = {
    'lib/k.py': 'K = 1\n',
    'lib/n.py': 'N = 1\n',
    'src/s.py': 'S = 1\n',
    'x.py': 'X = 1\n',
  };
  it('the very objects of the pass before, though a file changed', async () => {
    const files = await extract(FILES);
    const now = shipping('k');
    const [first, second] = await layoutsOf(
      { files, now },
      { files: [...files.slice(0, 3), await extractOne('x.py', 'X = 2\n')], now },
    );
    expect([...(first?.projectPackages ?? [])]).toEqual([['k', ['lib']]]);
    expect(first?.sourceRoots).toEqual(['src']);
    expect(second?.projectPackages).toBe(first?.projectPackages);
    expect(second?.sourceRoots).toBe(first?.sourceRoots);
  });

  it('new ones when a text moved, a path came, or a path went', async () => {
    const files = await extract(FILES);
    const now = shipping('k');
    const other = await extractOne('app/src/t.py', 'T = 1\n');
    const layouts = await layoutsOf(
      { files, now },
      { files, now: shipping('n') },
      { files, now },
      { files: [...files, other], now },
      { files: files.filter(({ path }) => path !== 'src/s.py'), now },
    );
    expect(layouts.map(({ sourceRoots }) => sourceRoots)).toEqual([
      ['src'],
      ['src'],
      ['src'],
      ['app/src', 'src'],
      [],
    ]);
    expect(layouts.map(({ projectPackages }) => [...(projectPackages?.keys() ?? [])])).toEqual([
      ['k'],
      ['n'],
      ['k'],
      ['k'],
      ['k'],
    ]);
  });
});
