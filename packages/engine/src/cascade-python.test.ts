// BMO-244 part 2a (controller decisions 437 and 457): the reverse class queries pythonSubclassCandidates
// and pythonAliases are keyed by their one argument and recorded always (they have no path, and their
// answers span every file), and the cascade's e1 (coarse): a batch whose held and new pythonClasses
// channels differ, positions left out, names the reader of every held reverse query. Expected values
// from cascade.ts's docs (LookupQuery, queryKey, askLookup, ReadRecorder, ReadIndex.cascade) and
// C-RESOLVE's two members, by hand.
import { createHash } from 'node:crypto';
import {
  createExtractor,
  sealExtractedFiles,
  type ExtractedFile,
  type PythonClass,
} from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  createDefinitionLookup,
  type DefinitionLookup,
  type LookupPythonClass,
  type LookupPythonClassEntry,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { askLookup, queryKey, ReadIndex, ReadRecorder, type LookupQuery } from './cascade';
import { createCodeTier } from './code-tier';
import { compactFile, type HeldFile } from './held-files';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}

const registry = createLanguageRegistry();
for (const lang of BUILTIN_LANGUAGES) registry.register(lang);
registry.freeze();
const tier = createCodeTier({ registry, extractor: createExtractor(), createParseService });

async function extract(path: string, text: string): Promise<ExtractedFile> {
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
  if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code}`);
  return result.file;
}

const sub = (name: string): LookupQuery => ({ method: 'pythonSubclassCandidates', name });
const ali = (name: string): LookupQuery => ({ method: 'pythonAliases', name });
const reads = (...queries: LookupQuery[]) => new Map(queries.map((x) => [queryKey(x), x]));
const sorted = (paths: Iterable<string>): string[] => [...paths].toSorted();

const KID: LookupPythonClass = {
  name: 'Kid',
  position: { row: 3, column: 6 },
  container: 'module',
  decorators: [],
  bases: [{ parts: ['Base'], subscript: false }],
  members: [],
  writes: [],
};
const KID_ENTRY: readonly LookupPythonClassEntry[] = [{ filePath: wp('k.py'), pythonClass: KID }];
const ALIASES: readonly string[] = ['B2'];
const lean: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: () => undefined,
  hasSymbol: () => false,
  isIndexed: () => false,
  importBindings: () => [],
  dunderAll: () => undefined,
};
const withReverse: DefinitionLookup = {
  ...lean,
  pythonSubclassCandidates: (name) => (name === 'Base' ? KID_ENTRY : []),
  pythonAliases: (name) => (name === 'Base' ? ALIASES : []),
};

// Round two (review): an inner lookup with one member and not the other.
const onlyCandidates: DefinitionLookup = { ...lean, pythonSubclassCandidates: () => KID_ENTRY };
const onlyAliases: DefinitionLookup = { ...lean, pythonAliases: () => ALIASES };

describe('pythonSubclassCandidates and pythonAliases: keyed, answered and recorded (BMO-244 part 2a)', () => {
  it('queryKey: [method, name]', () => {
    expect([queryKey(sub('Base')), queryKey(ali('Base'))]).toEqual([
      '["pythonSubclassCandidates","Base"]',
      '["pythonAliases","Base"]',
    ]);
  });

  it('askLookup: the JSON of the answer, undefined for a lookup without the member', () => {
    expect(askLookup(withReverse, sub('Base'))).toBe(JSON.stringify(KID_ENTRY));
    expect(askLookup(withReverse, sub('Other'))).toBe('[]');
    expect(askLookup(withReverse, ali('Base'))).toBe('["B2"]');
    expect(askLookup(withReverse, ali('Other'))).toBe('[]');
    expect([askLookup(lean, sub('Base')), askLookup(lean, ali('Base'))]).toEqual([
      'undefined',
      'undefined',
    ]);
  });

  it('the recorder has each member exactly when the inner lookup has it, and answers its very value', () => {
    const { lookup } = new ReadRecorder(withReverse);
    expect(['pythonSubclassCandidates' in lookup, 'pythonAliases' in lookup]).toEqual([true, true]);
    const bare = new ReadRecorder(lean).lookup;
    expect(['pythonSubclassCandidates' in bare, 'pythonAliases' in bare]).toEqual([false, false]);
    expect(lookup.pythonSubclassCandidates?.('Base')).toBe(KID_ENTRY);
    expect(lookup.pythonAliases?.('Base')).toBe(ALIASES);
  });

  it('an inner lookup with one of the two members gives the recorder that one alone', () => {
    const a = new ReadRecorder(onlyCandidates).lookup;
    const b = new ReadRecorder(onlyAliases).lookup;
    expect([
      ['pythonSubclassCandidates' in a, 'pythonAliases' in a],
      ['pythonSubclassCandidates' in b, 'pythonAliases' in b],
    ]).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("records every reverse query once, in first order, the file being resolved's own included", () => {
    const recorder = new ReadRecorder(withReverse);
    const { lookup } = recorder;
    // k.py declares Kid, and its own symbols happen to hold the names asked.
    recorder.begin(wp('k.py'), new Set(['Base', 'Other', '`k.py`/Kid#']));
    lookup.pythonSubclassCandidates?.('Base');
    lookup.pythonAliases?.('Base');
    lookup.pythonSubclassCandidates?.('Base'); // again
    lookup.pythonSubclassCandidates?.('Other');
    lookup.pythonAliases?.('Base'); // again
    expect([...recorder.end()]).toEqual([
      ['["pythonSubclassCandidates","Base"]', sub('Base')],
      ['["pythonAliases","Base"]', ali('Base')],
      ['["pythonSubclassCandidates","Other"]', sub('Other')],
    ]);
    expect(recorder.untracked).toBe(false);
  });

  it('outside a recording each reverse query sets untracked', () => {
    const first = new ReadRecorder(withReverse);
    first.lookup.pythonSubclassCandidates?.('Base');
    const second = new ReadRecorder(withReverse);
    second.lookup.pythonAliases?.('Base');
    expect([first.untracked, second.untracked]).toEqual([true, true]);
  });

  it("the watch's recorder over createDefinitionLookup has both members, answering the inner values", async () => {
    const sealed = sealExtractedFiles([
      await extract('k.py', 'from m import Base as B2\n\n\nclass Kid(B2):\n    pass\n'),
    ]);
    if (sealed.kind !== 'ok') throw new Error('duplicate paths');
    const inner = createDefinitionLookup(sealed.set);
    const { lookup } = new ReadRecorder(inner);
    expect(lookup.pythonAliases?.('Base')).toEqual(['B2']);
    expect(
      lookup.pythonSubclassCandidates?.('B2').map((e) => [e.filePath, e.pythonClass.name]),
    ).toEqual([['k.py', 'Kid']]);
    expect(lookup.pythonSubclassCandidates?.('B2')).toStrictEqual(
      inner.pythonSubclassCandidates?.('B2'),
    );
  });

  it('ReadIndex holds and forgets reverse readers by key', () => {
    const index = new ReadIndex(
      new Map([
        [wp('r1.py'), reads(sub('Base'))],
        [wp('r2.py'), reads(sub('Base'), ali('Base'))],
      ]),
    );
    expect(sorted(index.readers(queryKey(sub('Base'))))).toEqual(['r1.py', 'r2.py']);
    expect(sorted(index.readers(queryKey(ali('Base'))))).toEqual(['r2.py']);
    index.forget(wp('r2.py'));
    expect(sorted(index.readers(queryKey(sub('Base'))))).toEqual(['r1.py']);
    expect(sorted(index.readers(queryKey(ali('Base'))))).toEqual([]);
  });
});

const CLASS = 'from m import Base\n\n\nclass S(Base):\n    def m(self):\n        return 1\n';
const PLAIN = 'def m(self):\n    return 1\n';
// r1, r2, r3: reverse readers (r3 asks a name no batch here writes); r4 reads u.py's channel, outside
// every batch; r5 reads the batch file's `__all__`, which every batch here leaves absent.
/** Built per test, so a failing queryKey fails each test rather than the file's collection. */
const readersAll = (): Map<WorkspacePath, ReadonlyMap<string, LookupQuery>> =>
  new Map([
    [wp('r1.py'), reads(sub('Base'))],
    [wp('r2.py'), reads(ali('Base'))],
    [wp('r3.py'), reads(sub('Unrelated'))],
    [wp('r4.py'), reads({ method: 'pythonClasses', path: wp('u.py') })],
    [wp('r5.py'), reads({ method: 'dunderAll', path: wp('w.py') })],
  ]);
const REVERSE = ['r1.py', 'r2.py', 'r3.py'];

/** One path of a batch: its path, its text before (undefined: no file) and after (likewise). */
type Step = readonly [string, string | undefined, string | undefined];

/**
 * The readers `cascade` names for a batch of `steps` (in that order in `before`), beside u.py, which
 * has a class of its own and is never in the batch (so an untouched channel there never counts), with
 * `readers` held.
 */
async function cascadeBatch(
  steps: readonly Step[],
  readers: ReadonlyMap<WorkspacePath, ReadonlyMap<string, LookupQuery>> = readersAll(),
): Promise<string[]> {
  const before = new Map<WorkspacePath, HeldFile | undefined>();
  const files = [await extract('u.py', 'class U(Base):\n    pass\n')];
  for (const [path, was, now] of steps) {
    // oxlint-disable-next-line no-await-in-loop -- a handful of tiny files, in batch order
    before.set(wp(path), was === undefined ? undefined : compactFile(await extract(path, was)));
    // oxlint-disable-next-line no-await-in-loop -- as above
    if (now !== undefined) files.push(await extract(path, now));
  }
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = new ReadIndex(readers);
  return sorted(index.cascade(before, sealed.set, createDefinitionLookup(sealed.set)));
}

/** cascadeBatch for a batch of the one path `path`, from `was` to `now`. */
const cascadeP = (
  path: string,
  was: string | undefined,
  now: string | undefined,
  readers: ReadonlyMap<WorkspacePath, ReadonlyMap<string, LookupQuery>> = readersAll(),
): Promise<string[]> => cascadeBatch([[path, was, now]], readers);

// Round two (review): each edit changes ONE field of S's entry that no name, base or member list
// shows; checked in the test, so a comparison over a projection of the channel cannot pass.
const ONE_FIELD: readonly (readonly [keyof PythonClass, string, string])[] = [
  ['writes', 'return 1', 'self.x = 1\n        return 1'],
  ['dynamicWrites', 'return 1', 'setattr(self, name, 1)\n        return 1'],
  ['members', '    def m', '    @staticmethod\n    def m'],
  ['members', 'return 1', 'self = 2\n        return 1'],
  // BMO-256 (decision 482): a nested def, so `captures` alone of the member changes.
  ['members', 'return 1', 'def g():\n            pass\n\n        return 1'],
  ['decorators', 'class S', '@final\nclass S'],
  ['metaclass', 'S(Base)', 'S(Base, metaclass=Meta)'],
  ['dynamicBody', '    def m', '    exec("")\n\n    def m'],
];

/** S's entry without `position` and `field`, as JSON. */
const restOf = (c: PythonClass | undefined, field: keyof PythonClass): string =>
  JSON.stringify(
    Object.fromEntries(Object.entries(c ?? {}).filter(([k]) => k !== 'position' && k !== field)),
  );

describe('ReadIndex.cascade: e1, the reverse class queries (BMO-244 part 2a)', () => {
  it('a class created, or deleted, names the reader of every reverse query, whatever name it asks', async () => {
    expect(await cascadeP('w.py', undefined, CLASS)).toEqual(REVERSE);
    expect(await cascadeP('w.py', CLASS, undefined)).toEqual(REVERSE);
  });

  it('a member added, a base changed and a class renamed each name every reverse reader', async () => {
    const member = CLASS.replace('return 1\n', 'return 1\n\n    def n(self):\n        pass\n');
    expect(await cascadeP('w.py', CLASS, member)).toEqual(REVERSE);
    expect(await cascadeP('w.py', CLASS, CLASS.replace('S(Base)', 'S(Base, Mixin)'))).toEqual(
      REVERSE,
    );
    expect(await cascadeP('w.py', CLASS, CLASS.replace('class S', 'class T'))).toEqual(REVERSE);
  });

  it('an edit of one other field (writes, dynamicWrites, a member decorator or receiver, a class decorator, the metaclass, dynamicBody) names every reverse reader', async () => {
    const rows = await Promise.all(
      ONE_FIELD.map(async ([field, from, to]) => {
        const now = CLASS.replace(from, to);
        const a = (await extract('w.py', CLASS)).pythonClasses?.classes[0];
        const b = (await extract('w.py', now)).pythonClasses?.classes[0];
        // Anti-vacuity: `field` differs, and nothing else but position does.
        const changed = JSON.stringify(a?.[field]) !== JSON.stringify(b?.[field]);
        return [changed, restOf(a, field) === restOf(b, field), await cascadeP('w.py', CLASS, now)];
      }),
    );
    expect(rows).toEqual(ONE_FIELD.map(() => [true, true, REVERSE]));
  });

  it('a batch of two paths names every reverse reader when either one channel changes, in either order', async () => {
    const changed: Step = ['w.py', CLASS, CLASS.replace('class S', 'class T')];
    const same: Step = ['v.py', CLASS, CLASS.replace('return 1', 'return 2')];
    const calm: Step = ['w.py', CLASS, CLASS.replace('return 1', 'return 3')];
    expect(await cascadeBatch([changed, same])).toEqual(REVERSE);
    expect(await cascadeBatch([same, changed])).toEqual(REVERSE);
    expect(await cascadeBatch([same, calm])).toEqual([]);
  });

  it('a rename changed in a file with no class names every reverse reader', async () => {
    const renamed = 'from m import Base as B2\n';
    expect(await cascadeP('w.py', renamed, renamed.replace('B2', 'B3'))).toEqual(REVERSE);
  });

  it('a plain file created, edited or deleted names no reader (no channel before or after)', async () => {
    expect(await cascadeP('w.py', undefined, PLAIN)).toEqual([]);
    expect(await cascadeP('w.py', PLAIN, PLAIN.replace('return 1', 'return 2'))).toEqual([]);
    expect(await cascadeP('w.py', PLAIN, undefined)).toEqual([]);
  });

  it('a body-only edit that leaves the channel equal names no reader', async () => {
    expect(await cascadeP('w.py', CLASS, CLASS.replace('return 1', 'return 2'))).toEqual([]);
  });

  it('a class statement that only moves (a line shift) names no reader', async () => {
    const moved = CLASS.replace('\n\n\nclass S', '\n# moved\n\n\nclass S');
    // Anti-vacuity: the channels differ, and only in the class's position.
    const [was, now] = [
      (await extract('w.py', CLASS)).pythonClasses,
      (await extract('w.py', moved)).pythonClasses,
    ];
    expect(was?.classes[0]?.position).toEqual({ row: 3, column: 6 });
    expect(now?.classes[0]?.position).toEqual({ row: 4, column: 6 });
    expect(JSON.stringify(was)).not.toBe(JSON.stringify(now));
    expect(await cascadeP('w.py', CLASS, moved)).toEqual([]);
  });

  it('a file that is itself a reverse reader is never named (the batch resolves it whole)', async () => {
    const readers = new Map([...readersAll(), [wp('w.py'), reads(sub('Base'))]]);
    expect(await cascadeP('w.py', undefined, CLASS, readers)).toEqual(REVERSE);
  });

  it('with one reverse query held, a changed channel names its reader (sabotage gap)', async () => {
    const readers = new Map([[wp('r1.py'), reads(sub('Base'))]]);
    expect(await cascadeP('w.py', undefined, CLASS, readers)).toEqual(['r1.py']);
  });

  it('with no reverse reader held, a changed channel names only the readers of its other queries', async () => {
    const readers = new Map([
      [wp('r4.py'), reads({ method: 'pythonClasses', path: wp('u.py') })],
      [wp('r6.py'), reads({ method: 'pythonClasses', path: wp('w.py') })],
    ]);
    expect(await cascadeP('w.py', undefined, CLASS, readers)).toEqual(['r6.py']);
  });
});
