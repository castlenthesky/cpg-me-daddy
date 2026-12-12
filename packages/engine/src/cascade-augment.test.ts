// BMO-237 (controller decisions 423 and 427): ts-path reads DefinitionLookup.augmented, so the
// watch's cascade (INV-27) records it, keyed by its one argument, never as the file's own read (it
// has no path), and a batch that changes what the workspace's augmentation says of a name names the
// readers of that name. Expected values from cascade.ts's docs (LookupQuery, queryKey, askLookup,
// ReadRecorder, ReadIndex.cascade), the BMO-237 brief's watch rule, C-RESOLVE augmented and
// C-EXTRACT FileAugmentation, by hand. A batch-only test: OLD over the batch's held files, NEW over
// its new files.
import { createHash } from 'node:crypto';
import { createExtractor, sealExtractedFiles, type ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  createDefinitionLookup,
  type DefinitionLookup,
  type LookupAugmentation,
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

const languageOf = (path: string): string =>
  path.endsWith('.ts') ? 'typescript' : path.endsWith('.js') ? 'javascript' : 'python';

async function extract(path: string, text: string): Promise<ExtractedFile> {
  const bytes = new TextEncoder().encode(text);
  const result = await tier.run(
    {
      path: wp(path),
      parent: wp('.'),
      language: languageOf(path),
      sizeBytes: bytes.byteLength,
      revision_id: createHash('sha256').update(bytes).digest('hex'),
    },
    bytes,
  );
  if (result.kind !== 'extracted') throw new Error(`${path}: ${result.code}`);
  return result.file;
}

const au = (name: string): LookupQuery => ({ method: 'augmented', name });
const reads = (...queries: LookupQuery[]) => new Map(queries.map((x) => [queryKey(x), x]));
const sorted = (paths: Iterable<string>): string[] => [...paths].toSorted();

const LOG: LookupAugmentation = { named: true, carried: false, merged: true };
const NONE: LookupAugmentation = { named: false, carried: false, merged: false };
const lean: DefinitionLookup = {
  symbolAt: () => undefined,
  symbolNamed: () => undefined,
  hasSymbol: () => false,
  isIndexed: () => false,
  importBindings: () => [],
  dunderAll: () => undefined,
};
const withAug: DefinitionLookup = { ...lean, augmented: (name) => (name === 'log' ? LOG : NONE) };

describe('augmented: keyed, answered and recorded (BMO-237)', () => {
  it('queryKey: [method, name]', () => {
    expect(queryKey(au('log'))).toBe('["augmented","log"]');
  });

  it('askLookup: the JSON of the answer, undefined for a lookup without the member', () => {
    expect(askLookup(withAug, au('log'))).toBe('{"named":true,"carried":false,"merged":true}');
    expect(askLookup(withAug, au('zap'))).toBe('{"named":false,"carried":false,"merged":false}');
    expect(askLookup(lean, au('log'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its value', () => {
    expect('augmented' in new ReadRecorder(withAug).lookup).toBe(true);
    expect('augmented' in new ReadRecorder(lean).lookup).toBe(false);
    expect(new ReadRecorder(withAug).lookup.augmented?.('log')).toBe(LOG);
  });

  it("records every augmented query once, the file being resolved's own included", () => {
    const recorder = new ReadRecorder(withAug);
    const { lookup } = recorder;
    // aug.ts is itself an augmenting file, and its own symbols happen to hold the name asked.
    recorder.begin(wp('aug.ts'), new Set(['log', '`aug.ts`/']));
    lookup.augmented?.('log');
    lookup.augmented?.('zap');
    lookup.augmented?.('log'); // again
    expect([...recorder.end()]).toEqual([
      ['["augmented","log"]', au('log')],
      ['["augmented","zap"]', au('zap')],
    ]);
  });

  it('outside a recording an augmented query sets untracked', () => {
    const recorder = new ReadRecorder(withAug);
    expect(recorder.untracked).toBe(false);
    recorder.lookup.augmented?.('log');
    expect(recorder.untracked).toBe(true);
  });

  // Decision 427 Q3: no production lookup may lack the member silently.
  it("the watch's recorder over createDefinitionLookup has augmented, answering the inner value", async () => {
    const sealed = sealExtractedFiles([await extract('u.ts', 'export const u = 1;\n')]);
    if (sealed.kind !== 'ok') throw new Error('duplicate paths');
    const inner = createDefinitionLookup(sealed.set);
    const { lookup } = new ReadRecorder(inner);
    expect([typeof inner.augmented, typeof lookup.augmented]).toEqual(['function', 'function']);
    expect(lookup.augmented?.('log')).toStrictEqual(inner.augmented?.('log'));
  });

  it('ReadIndex holds and forgets augmented readers by name', () => {
    const index = new ReadIndex(
      new Map([
        [wp('r1.ts'), reads(au('log'))],
        [wp('r2.ts'), reads(au('log'), au('zap'))],
      ]),
    );
    expect(sorted(index.readers(queryKey(au('log'))))).toEqual(['r1.ts', 'r2.ts']);
    expect(sorted(index.readers(queryKey(au('zap'))))).toEqual(['r2.ts']);
    index.forget(wp('r2.ts'));
    expect(sorted(index.readers(queryKey(au('log'))))).toEqual(['r1.ts']);
    expect(sorted(index.readers(queryKey(au('zap'))))).toEqual([]);
  });
});

const CARRY =
  "import type { Mailer } from './mailer';\ndeclare module 'di-lib' { interface Registry { mailer: Mailer } }\n";
const INERT_LOG = 'export {};\ndeclare global { interface Console { log(x: number): void } }\n';
const INERT_LOGX = INERT_LOG.replace('log(', 'logx(');
const CARRY_LOG =
  "import type { Mailer } from './mailer';\ndeclare global { interface Console { log(x: Mailer): void } }\n";
const MERGE_LOG =
  "import type { Mailer } from './mailer';\nimport type { Mixin } from './mixin';\ndeclare global { interface Console extends Mixin { log(x: Mailer): void } }\n";

/**
 * The readers `cascade` names when the batch takes `path` from `was` to `now` (undefined: no file),
 * beside u.ts and each `untouched` [path, text], which the batch does not touch (in the sealed set,
 * never in `before`): r1 reads augmented('log'), r2 augmented('zap'), r3 augmented('logx').
 */
async function cascadeA(
  path: string,
  was: string | undefined,
  now: string | undefined,
  untouched: readonly (readonly [string, string])[] = [],
): Promise<string[]> {
  const held: HeldFile | undefined =
    was === undefined ? undefined : compactFile(await extract(path, was));
  const before = new Map<WorkspacePath, HeldFile | undefined>([[wp(path), held]]);
  const files = [await extract('u.ts', 'export const u = 1;\n')];
  for (const [other, text] of untouched) files.push(await extract(other, text));
  if (now !== undefined) files.push(await extract(path, now));
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = new ReadIndex(
    new Map([
      [wp('r1.ts'), reads(au('log'))],
      [wp('r2.ts'), reads(au('zap'))],
      [wp('r3.ts'), reads(au('logx'))],
    ]),
  );
  return sorted(index.cascade(before, sealed.set, createDefinitionLookup(sealed.set)));
}

describe('ReadIndex.cascade: augmented reads (BMO-237)', () => {
  it('a carrying block created, or deleted, names the reader of every name', async () => {
    expect(await cascadeA('aug.ts', undefined, CARRY)).toEqual(['r1.ts', 'r2.ts', 'r3.ts']);
    expect(await cascadeA('aug.ts', CARRY, undefined)).toEqual(['r1.ts', 'r2.ts', 'r3.ts']);
  });

  it('an inert block naming log names its reader alone; a rename names both names', async () => {
    expect(await cascadeA('aug.ts', undefined, INERT_LOG)).toEqual(['r1.ts']);
    expect(await cascadeA('aug.ts', INERT_LOG, INERT_LOGX)).toEqual(['r1.ts', 'r3.ts']);
  });

  it('carries flipped, then merges flipped, with the names unchanged, names every reader', async () => {
    expect(await cascadeA('aug.ts', INERT_LOG, CARRY_LOG)).toEqual(['r1.ts', 'r2.ts', 'r3.ts']);
    expect(await cascadeA('aug.ts', CARRY_LOG, MERGE_LOG)).toEqual(['r1.ts', 'r2.ts', 'r3.ts']);
  });

  it('a JavaScript classic script appearing names every reader; a JavaScript module none', async () => {
    expect(await cascadeA('legacy.js', undefined, 'function helper() {}\n')).toEqual([
      'r1.ts',
      'r2.ts',
      'r3.ts',
    ]);
    expect(
      await cascadeA('legacy.js', undefined, "import { u } from './u';\nfunction helper() {}\n"),
    ).toEqual([]);
  });

  it('a JavaScript classic script deleted, or turned into a module, names every reader', async () => {
    const all = ['r1.ts', 'r2.ts', 'r3.ts'];
    expect(await cascadeA('legacy.js', 'function helper() {}\n', undefined)).toEqual(all);
    expect(
      await cascadeA(
        'legacy.js',
        'function helper() {}\n',
        "import { u } from './u';\nfunction helper() {}\n",
      ),
    ).toEqual(all);
  });

  it('a body-only edit, or an augmenting file saved with an equal channel, names no reader', async () => {
    expect(
      await cascadeA(
        't.ts',
        'export function f() { return 1; }\n',
        'export function f() { return 2; }\n',
      ),
    ).toEqual([]);
    expect(await cascadeA('aug.ts', INERT_LOG, `${INERT_LOG}// saved again\n`)).toEqual([]);
  });

  it('a body-only edit beside an untouched augmenting file names no reader', async () => {
    const edit = [
      'export function f() { return 1; }\n',
      'export function f() { return 2; }\n',
    ] as const;
    expect(await cascadeA('t.ts', ...edit, [['other.ts', CARRY]])).toEqual([]);
    expect(await cascadeA('t.ts', ...edit, [['legacy.js', 'function helper() {}\n']])).toEqual([]);
  });

  // OLD is read against the batch's NEW t.ts, never against the whole set's lookup (where other.ts
  // carries): t.ts's channel, names ['x'] and inert, is the same before and after.
  it('a body-only edit of a file whose inert channel is unchanged, beside an untouched carrying file, names no reader', async () => {
    const block = 'declare global { var x: string; }\n';
    expect(
      await cascadeA(
        't.ts',
        `export function f() { return 1; }\n${block}`,
        `export function f() { return 2; }\n${block}`,
        [['other.ts', CARRY]],
      ),
    ).toEqual([]);
  });
});
