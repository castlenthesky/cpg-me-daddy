// U7.1.1 (controller decisions 237, 239): the cascade's recorded reads and their index. Expected
// values come from cascade.ts's doc comments, and from DefinitionLookup's documented answers
// (lookup.ts) applied by hand to each source text; nothing is captured from running the code. The
// readers' reads are written by hand here, so these cases do not depend on what a link asks.

import { createHash } from 'node:crypto';
import { createExtractor, sealExtractedFiles, type ExtractedFile } from '@cpg/extract';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { BUILTIN_LANGUAGES, createLanguageRegistry, createParseService } from '@cpg/parse';
import {
  createDefinitionLookup,
  type DefinitionLookup,
  type ImportBindingRef,
  type LookupPythonClasses,
  type Resolution,
  type ResolveDiagnostics,
} from '@cpg/resolve';
import { describe, expect, it } from 'vitest';
import { askLookup, queryKey, ReadIndex, ReadRecorder, type LookupQuery } from './cascade';
import { takenBack } from './checker-answers';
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

const q = {
  at: (path: string, row: number, column: number): LookupQuery => ({
    method: 'symbolAt',
    path: wp(path),
    row,
    column,
  }),
  named: (path: string, name: string): LookupQuery => ({
    method: 'symbolNamed',
    path: wp(path),
    name,
  }),
  exported: (path: string, name: string): LookupQuery => ({
    method: 'definerExported',
    path: wp(path),
    name,
  }),
  all: (path: string, name: string): LookupQuery => ({
    method: 'symbolsNamed',
    path: wp(path),
    name,
  }),
  indexed: (path: string): LookupQuery => ({ method: 'isIndexed', path: wp(path) }),
  bindings: (path: string): LookupQuery => ({ method: 'importBindings', path: wp(path) }),
  dunder: (path: string): LookupQuery => ({ method: 'dunderAll', path: wp(path) }),
  exports: (path: string): LookupQuery => ({ method: 'moduleExports', path: wp(path) }),
  has: (fqn: string): LookupQuery => ({ method: 'hasSymbol', fqn }),
};

describe('queryKey: the JSON of [method, ...arguments in parameter order]', () => {
  it.each([
    [q.has('`a.py`/f().'), '["hasSymbol","`a.py`/f()."]'],
    [q.at('a.py', 3, 4), '["symbolAt","a.py",3,4]'],
    [q.named('a.py', 'f'), '["symbolNamed","a.py","f"]'],
    [q.exported('a.py', 'f'), '["definerExported","a.py","f"]'],
    [q.all('a.py', 'f'), '["symbolsNamed","a.py","f"]'],
    [q.indexed('a.py'), '["isIndexed","a.py"]'],
    [q.bindings('a.py'), '["importBindings","a.py"]'],
    [q.dunder('a.py'), '["dunderAll","a.py"]'],
    [q.exports('a.py'), '["moduleExports","a.py"]'],
  ] as const)('%j', (query, key) => {
    expect(queryKey(query)).toBe(key);
  });
});

const BINDINGS: readonly ImportBindingRef[] = [{ module: 'm', relativeDepth: 1, local: 'x' }];
const EXPORTS = { entries: [{ name: 'x', local: 'y' }], complete: false };
const NAMED: readonly string[] = ['`a.py`/f().', '`a.py`/f#'];
/** A lookup whose every member answers something distinct; `full` adds the optional ones. */
const lean: DefinitionLookup = {
  symbolAt: (path, row, column) =>
    row === 9 ? undefined : `${path}@${String(row)}:${String(column)}`,
  symbolNamed: (path, name) => (name === 'none' ? undefined : `${path}#${name}`),
  hasSymbol: (fqn) => fqn === 'held',
  isIndexed: (path) => path === 'a.py',
  importBindings: (path) => (path === 'a.py' ? BINDINGS : []),
  dunderAll: (path) => (path === 'a.py' ? ['x', 'y'] : path === 'b.py' ? null : undefined),
};
const full: DefinitionLookup = {
  ...lean,
  moduleExports: (path) => (path === 'a.py' ? EXPORTS : undefined),
  definerExported: (_path, name) => (name === 'none' ? undefined : name === 'f'),
  symbolsNamed: (_path, name) => (name === 'f' ? NAMED : []),
};

describe('askLookup: the JSON of the answer, `undefined` for none', () => {
  it.each([
    [q.at('a.py', 1, 2), '"a.py@1:2"'],
    [q.at('a.py', 9, 2), 'undefined'],
    [q.named('a.py', 'f'), '"a.py#f"'],
    [q.named('a.py', 'none'), 'undefined'],
    [q.has('held'), 'true'],
    [q.has('gone'), 'false'],
    [q.indexed('a.py'), 'true'],
    [q.indexed('b.py'), 'false'],
    [q.bindings('a.py'), '[{"module":"m","relativeDepth":1,"local":"x"}]'],
    [q.bindings('b.py'), '[]'],
    [q.dunder('a.py'), '["x","y"]'],
    [q.dunder('b.py'), 'null'],
    [q.dunder('c.py'), 'undefined'],
    [q.exports('a.py'), '{"entries":[{"name":"x","local":"y"}],"complete":false}'],
    [q.exports('b.py'), 'undefined'],
    [q.exported('a.py', 'f'), 'true'],
    [q.exported('a.py', 'g'), 'false'],
    [q.exported('a.py', 'none'), 'undefined'],
    [q.all('a.py', 'f'), '["`a.py`/f().","`a.py`/f#"]'],
    [q.all('a.py', 'g'), '[]'],
  ] as const)('%j', (query, text) => {
    expect(askLookup(full, query)).toBe(text);
  });

  it.each([q.exports('a.py'), q.exported('a.py', 'f'), q.all('a.py', 'f')])(
    'a lookup without the optional member answers %j undefined',
    (query) => {
      expect(askLookup(lean, query)).toBe('undefined');
    },
  );
});

describe('ReadRecorder: what the links read while one file resolves', () => {
  it('answers every member with the very value the inner lookup gives', () => {
    const { lookup } = new ReadRecorder(full);
    expect(lookup.importBindings(wp('a.py'))).toBe(BINDINGS);
    expect(lookup.moduleExports?.(wp('a.py'))).toBe(EXPORTS);
    expect(lookup.symbolsNamed?.(wp('a.py'), 'f')).toBe(NAMED);
    expect(lookup.symbolAt(wp('a.py'), 1, 2)).toBe('a.py@1:2');
    expect(lookup.symbolNamed(wp('a.py'), 'g')).toBe('a.py#g');
    expect([lookup.hasSymbol('held'), lookup.hasSymbol('x')]).toEqual([true, false]);
    expect([lookup.isIndexed(wp('a.py')), lookup.isIndexed(wp('z.py'))]).toEqual([true, false]);
    expect(lookup.dunderAll(wp('b.py'))).toBeNull();
    expect(lookup.definerExported?.(wp('a.py'), 'f')).toBe(true);
  });

  it('has the optional members exactly when the inner lookup has them', () => {
    const optional = ['moduleExports', 'definerExported', 'symbolsNamed'];
    const { lookup: withAll } = new ReadRecorder(full);
    const { lookup: without } = new ReadRecorder(lean);
    expect(optional.map((member) => member in withAll)).toEqual([true, true, true]);
    expect(optional.map((member) => member in without)).toEqual([false, false, false]);
  });

  it("records another file's queries once each, in first order; never the file's own", () => {
    const recorder = new ReadRecorder(full);
    const { lookup } = recorder;
    recorder.begin(wp('b.py'), new Set(['own']));
    lookup.isIndexed(wp('a.py'));
    lookup.symbolNamed(wp('b.py'), 'f'); // its own path
    lookup.hasSymbol('own'); // its own symbol
    lookup.hasSymbol('held');
    lookup.dunderAll(wp('b.py')); // its own path
    lookup.isIndexed(wp('a.py')); // again
    lookup.symbolsNamed?.(wp('c.py'), 'f');
    recorder.note(q.named('a.py', 'g'));
    recorder.note(q.has('own'));
    expect([...recorder.end()]).toEqual([
      ['["isIndexed","a.py"]', q.indexed('a.py')],
      ['["hasSymbol","held"]', q.has('held')],
      ['["symbolsNamed","c.py","f"]', q.all('c.py', 'f')],
      ['["symbolNamed","a.py","g"]', q.named('a.py', 'g')],
    ]);
    expect(recorder.untracked).toBe(false);
  });

  // Post-implementation (sabotage cascade #8, #9): each member notes its own query.
  it('each member notes its own query, with its own arguments in order', () => {
    const recorder = new ReadRecorder(full);
    const { lookup } = recorder;
    recorder.begin(wp('b.py'), new Set());
    lookup.symbolAt(wp('a.py'), 3, 7);
    lookup.symbolNamed(wp('a.py'), 'g');
    lookup.hasSymbol('held');
    lookup.isIndexed(wp('c.py'));
    lookup.importBindings(wp('c.py'));
    lookup.dunderAll(wp('c.py'));
    lookup.moduleExports?.(wp('d.py'));
    lookup.definerExported?.(wp('d.py'), 'h');
    lookup.symbolsNamed?.(wp('d.py'), 'k');
    expect([...recorder.end().values()]).toEqual<LookupQuery[]>([
      q.at('a.py', 3, 7),
      q.named('a.py', 'g'),
      q.has('held'),
      q.indexed('c.py'),
      q.bindings('c.py'),
      q.dunder('c.py'),
      q.exports('d.py'),
      q.exported('d.py', 'h'),
      q.all('d.py', 'k'),
    ]);
  });

  it('a second begin drops what the first recorded; each end gives its own file', () => {
    const recorder = new ReadRecorder(full);
    recorder.begin(wp('b.py'), new Set());
    recorder.lookup.isIndexed(wp('x.py'));
    recorder.begin(wp('c.py'), new Set());
    recorder.lookup.isIndexed(wp('y.py'));
    expect([...recorder.end().keys()]).toEqual(['["isIndexed","y.py"]']);
    recorder.begin(wp('d.py'), new Set());
    recorder.lookup.dunderAll(wp('c.py'));
    expect([...recorder.end().keys()]).toEqual(['["dunderAll","c.py"]']);
  });

  it('a read outside begin and end is untracked and recorded nowhere', () => {
    const before = new ReadRecorder(full);
    expect(before.untracked).toBe(false);
    expect(before.end().size).toBe(0);
    before.lookup.isIndexed(wp('a.py'));
    expect(before.untracked).toBe(true);

    const after = new ReadRecorder(full);
    after.begin(wp('b.py'), new Set());
    after.lookup.isIndexed(wp('a.py'));
    expect(after.end().size).toBe(1);
    after.note(q.has('held'));
    expect(after.untracked).toBe(true);
    after.begin(wp('c.py'), new Set());
    expect(after.end().size).toBe(0);

    // Review r2-1: a lookup call after `end`, not only a direct note.
    const late = new ReadRecorder(full);
    late.begin(wp('b.py'), new Set());
    late.end();
    late.lookup.dunderAll(wp('a.py'));
    expect(late.untracked).toBe(true);
    late.begin(wp('c.py'), new Set());
    expect(late.end().size).toBe(0);
  });
});

const reads = (...queries: LookupQuery[]) => new Map(queries.map((x) => [queryKey(x), x]));
const sorted = (paths: Iterable<string>): string[] => [...paths].toSorted();

describe('ReadIndex: each held reader by the queries it recorded', () => {
  it('holds, replaces and forgets readers; a key keeps its other readers', () => {
    const index = new ReadIndex(
      new Map([
        [wp('r1.py'), reads(q.named('a.py', 'f'), q.indexed('a.py'))],
        [wp('r2.py'), reads(q.named('a.py', 'f'))],
      ]),
    );
    const named = queryKey(q.named('a.py', 'f'));
    const indexed = queryKey(q.indexed('a.py'));
    expect(sorted(index.readers(named))).toEqual(['r1.py', 'r2.py']);
    expect(sorted(index.readers(indexed))).toEqual(['r1.py']);
    index.hold(wp('r1.py'), reads(q.indexed('b.py')));
    expect(sorted(index.readers(named))).toEqual(['r2.py']);
    expect(sorted(index.readers(indexed))).toEqual([]);
    expect(sorted(index.readers(queryKey(q.indexed('b.py'))))).toEqual(['r1.py']);
    index.forget(wp('r2.py'));
    index.forget(wp('nobody.py'));
    expect(sorted(index.readers(named))).toEqual([]);
    expect(sorted(index.readers(queryKey(q.indexed('b.py'))))).toEqual(['r1.py']);
  });
});

// Loop 13 decision 562: a file that failed alone is asked again when a file it reads is saved.
describe('ReadIndex: the reads of a file that failed alone (loop 13 decision 562)', () => {
  it('extend keeps what the reader read before beside what it read now', () => {
    const index = new ReadIndex(new Map([[wp('r1.py'), reads(q.named('a.py', 'f'))]]));
    index.extend(wp('r1.py'), reads(q.indexed('b.py')));
    index.extend(wp('r2.py'), reads(q.indexed('b.py')));
    expect(sorted(index.readers(queryKey(q.named('a.py', 'f'))))).toEqual(['r1.py']);
    expect(sorted(index.readers(queryKey(q.indexed('b.py'))))).toEqual(['r1.py', 'r2.py']);
    index.extend(wp('r1.py'), reads());
    expect(sorted(index.readers(queryKey(q.named('a.py', 'f'))))).toEqual(['r1.py']);
    // An answer after that replaces them all, as ever.
    index.hold(wp('r1.py'), reads());
    expect(sorted(index.readers(queryKey(q.indexed('b.py'))))).toEqual(['r2.py']);
  });

  it('readersOf: those named that asked about a saved file, or a symbol it has or had, changed or not', async () => {
    const was = compactFile(await extract('a.py', 'def f():\n    pass\n\n\nclass K:\n    pass\n'));
    const sealed = sealExtractedFiles([
      await extract('a.py', 'def g():\n    pass\n'),
      await extract('b.py', 'def h():\n    pass\n'),
    ]);
    if (sealed.kind !== 'ok') throw new Error('duplicate paths');
    const index = new ReadIndex(
      new Map([
        [wp('path.py'), reads(q.indexed('a.py'))],
        [wp('old.py'), reads(q.has('`a.py`/f().'))],
        [wp('new.py'), reads(q.has('`b.py`/h().'), q.has('`a.py`/g().'))],
        [wp('other.py'), reads(q.indexed('b.py'), q.has('`b.py`/h().'))],
        // Round two (review 8): an fqn asked about by another query than hasSymbol.
        [wp('returns.py'), reads({ method: 'declaredReturns', fqn: '`a.py`/f().' })],
        // Post-implementation (sabotage: a read keyed by a type's fqn).
        [wp('member.py'), reads({ method: 'typeMembers', typeFqn: '`a.py`/K#', name: 'm' })],
        [wp('unnamed.py'), reads(q.indexed('a.py'))],
      ]),
    );
    const among = [
      'path.py',
      'old.py',
      'new.py',
      'other.py',
      'returns.py',
      'member.py',
      'nobody.py',
    ].map(wp);
    const before = new Map([[wp('a.py'), was]]);
    expect(sorted(index.readersOf(before, sealed.set, among))).toEqual([
      'member.py',
      'new.py',
      'old.py',
      'path.py',
      'returns.py',
    ]);
    expect(index.readersOf(new Map(), sealed.set, among)).toEqual([]);
  });
});

// ── cascade: the readers a batch re-resolves ──

const A_OLD = 'def f():\n    pass\n\n\ndef _p():\n    pass\n\n\nlen([])\n';
const LEN = 'site:python-stdlib`len().';
/** Hand-written reads: each reader asked one thing about a.py, n.py or a symbol. */
const readers = () =>
  new Map([
    [wp('r1.py'), reads(q.named('a.py', 'f'))],
    [wp('r2.py'), reads(q.named('a.py', 'g'))],
    [wp('r3.py'), reads(q.indexed('n.py'))],
    [wp('r4.py'), reads(q.named('a.py', '_p'))],
    [wp('r5.py'), reads(q.bindings('a.py'))],
    [wp('r6.py'), reads(q.has('`a.py`/f().'))],
    [wp('r7.py'), reads(q.indexed('a.py'))],
    [wp('r8.py'), reads(q.has(LEN))],
    [wp('r9.py'), reads(q.dunder('a.py'))],
  ]);

interface CascadeCase {
  /** Other paths the batch extracted (their text) or deleted (undefined). */
  readonly extra?: Readonly<Record<string, string | undefined>>;
  /** The old text of a path of `extra`: `before` holds its HeldFile (else none: created). */
  readonly was?: Readonly<Record<string, string>>;
  /** Paths of `extra` the batch did not touch: in the set, not in `before`. */
  readonly unchanged?: readonly string[];
  /** The held reads; `readers()` when absent. */
  readonly index?: ReadIndex;
}

/** The readers `cascade` names when a.py goes from A_OLD to `after` (undefined: deleted). */
async function cascadeOf(after: string | undefined, o: CascadeCase = {}): Promise<string[]> {
  const before = new Map<WorkspacePath, HeldFile | undefined>([
    [wp('a.py'), compactFile(await extract('a.py', A_OLD))],
  ]);
  const files: ExtractedFile[] = [];
  if (after !== undefined) files.push(await extract('a.py', after));
  for (const [path, text] of Object.entries(o.extra ?? {})) {
    // oxlint-disable-next-line no-await-in-loop -- one tree at a time
    if (text !== undefined) files.push(await extract(path, text));
    const was = o.was?.[path];
    // oxlint-disable-next-line no-await-in-loop -- one tree at a time
    before.set(wp(path), was === undefined ? undefined : compactFile(await extract(path, was)));
  }
  for (const path of o.unchanged ?? []) before.delete(wp(path));
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = o.index ?? new ReadIndex(readers());
  return sorted(index.cascade(before, sealed.set, createDefinitionLookup(sealed.set)));
}

/**
 * The readers of hasSymbol(LEN) when b.py goes from `x = 1` to `len([])`, beside `others`; the batch
 * created those of `created`.
 */
async function gainOf(
  others: Readonly<Record<string, string>>,
  created: readonly string[] = [],
): Promise<string[]> {
  const files = [await extract('b.py', 'len([])\n')];
  for (const [path, text] of Object.entries(others)) {
    // oxlint-disable-next-line no-await-in-loop -- one tree at a time
    files.push(await extract(path, text));
  }
  const sealed = sealExtractedFiles(files);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const before = new Map<WorkspacePath, HeldFile | undefined>([
    [wp('b.py'), compactFile(await extract('b.py', 'x = 1\n'))],
    ...created.map((path) => [wp(path), undefined] as const),
  ]);
  const index = new ReadIndex(new Map([[wp('r8.py'), reads(q.has(LEN))]]));
  return sorted(index.cascade(before, sealed.set, createDefinitionLookup(sealed.set)));
}

/** A reader of symbolAt(a.py, 0, 4), def f's name token in A_OLD. */
const at = () => new ReadIndex(new Map([[wp('r10.py'), reads(q.at('a.py', 0, 4))]]));

describe('ReadIndex.cascade: every reader of an answer the batch changed (decision 237 (b))', () => {
  it('a body-only edit changes no answer: no reader, and interface_hash is unchanged', async () => {
    const body = A_OLD.replace('def f():\n    pass', 'def f():\n    return 1');
    expect((await extract('a.py', body)).interfaceHash).toBe(
      (await extract('a.py', A_OLD)).interfaceHash,
    );
    expect(await cascadeOf(body)).toEqual([]);
  });

  it('an export rename: the reader of the old name and the symbol, not the others', async () => {
    expect(await cascadeOf(A_OLD.replace('def f()', 'def h()'))).toEqual(['r1.py', 'r6.py']);
  });

  it('a new export: the reader that asked for it and got nothing', async () => {
    expect(await cascadeOf(`${A_OLD}\n\ndef g():\n    pass\n`)).toEqual(['r2.py']);
  });

  it('decision 239: a private rename keeps interface_hash and still reaches its reader', async () => {
    const after = A_OLD.replace('def _p()', 'def _q()');
    expect((await extract('a.py', after)).interfaceHash).toBe(
      (await extract('a.py', A_OLD)).interfaceHash,
    );
    expect(await cascadeOf(after)).toEqual(['r4.py']);
  });

  it("decision 239: __all__ (not in Python's interface_hash) reaches its reader", async () => {
    const after = `__all__ = ['f']\n${A_OLD}`;
    expect((await extract('a.py', after)).interfaceHash).toBe(
      (await extract('a.py', A_OLD)).interfaceHash,
    );
    expect(await cascadeOf(after)).toEqual(['r9.py']);
  });

  it("a new import binding reaches the reader of a.py's bindings", async () => {
    expect(await cascadeOf(`from os import path\n${A_OLD}`)).toEqual(['r5.py']);
  });

  it('a delete: every reader whose answer about a.py changed; an unchanged empty answer is not', async () => {
    // a.py had no bindings and no __all__: r5's [] and r9's undefined hold; r2's g was never there.
    expect(await cascadeOf(undefined)).toEqual(['r1.py', 'r4.py', 'r6.py', 'r7.py', 'r8.py']);
  });

  it('a created file: the reader that asked whether it is indexed', async () => {
    expect(await cascadeOf(A_OLD, { extra: { 'n.py': 'x = 1\n' } })).toEqual(['r3.py']);
  });

  it('a symbol another unchanged file still holds is no change; with no holder left it is', async () => {
    const noLen = A_OLD.replace('len([])\n', '');
    expect(await cascadeOf(noLen)).toEqual(['r8.py']);
    // u.py is in the set and not in `before`: its own len() keeps LEN, so hasSymbol(LEN) holds.
    expect(await cascadeOf(noLen, { extra: { 'u.py': 'len([])\n' }, unchanged: ['u.py'] })).toEqual(
      [],
    );
    // Review r2-8: b.py is in `before` too and keeps its len(): LEN is still held.
    expect(
      await cascadeOf(noLen, { extra: { 'b.py': 'len([])\n' }, was: { 'b.py': 'len([])\n' } }),
    ).toEqual([]);
  });

  // Post-implementation (sabotage cascade #22, #24, #25): an fqn a path of `before` gains.
  it('a hasSymbol fqn a batch path gains: changed, unless a file outside the batch held it already', async () => {
    expect((await extract('b.py', 'len([])\n')).symbols.map((s) => s.fqn)).toContain(LEN);
    expect(await gainOf({})).toEqual(['r8.py']);
    expect(await gainOf({ 'u.py': 'len([])\n' })).toEqual([]);
  });

  // Sprint 13X-b test review: neither of two files that gain an fqn together held it before.
  it('a hasSymbol fqn two batch paths gain at once: changed', async () => {
    expect(await gainOf({ 'c.py': 'len([])\n' }, ['c.py'])).toEqual(['r8.py']);
  });

  // Review r2-7: a symbolAt query (def f's name token is at 0:4).
  it('a reader of symbolAt: the point names another definer after the edit', async () => {
    expect(await cascadeOf(A_OLD.replace('def f()', 'def h()'), { index: at() })).toEqual([
      'r10.py',
    ]);
    const body = A_OLD.replace('def f():\n    pass', 'def f():\n    return 1');
    expect(await cascadeOf(body, { index: at() })).toEqual([]);
  });

  it('a reader the batch itself saved or deleted is never named', async () => {
    expect(
      await cascadeOf(A_OLD.replace('def f()', 'def h()'), {
        extra: { 'r1.py': 'x = 1\n', 'r6.py': undefined },
      }),
    ).toEqual([]);
  });
});

// Sprint 93b (controller decision 315 a): fallbackNamed is a lookup read like symbolsNamed, so the
// watch's cascade (INV-27) records it. Expected values from cascade.ts's rules for symbolsNamed.
const fb = (path: string, name: string): LookupQuery => ({
  method: 'fallbackNamed',
  path: wp(path),
  name,
});

describe('fallbackNamed: keyed, answered and recorded like symbolsNamed (decision 315)', () => {
  const withFallback: DefinitionLookup = {
    ...full,
    fallbackNamed: (path, name) => (name === 'f' ? `${path}!${name}` : undefined),
  };

  it('queryKey: [method, path, name]', () => {
    expect(queryKey(fb('a.py', 'f'))).toBe('["fallbackNamed","a.py","f"]');
  });

  it('askLookup: the JSON of the answer, undefined for none or a lookup without the member', () => {
    expect(askLookup(withFallback, fb('a.py', 'f'))).toBe('"a.py!f"');
    expect(askLookup(withFallback, fb('a.py', 'g'))).toBe('undefined');
    expect(askLookup(full, fb('a.py', 'f'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its value', () => {
    expect('fallbackNamed' in new ReadRecorder(withFallback).lookup).toBe(true);
    expect('fallbackNamed' in new ReadRecorder(full).lookup).toBe(false);
    expect(new ReadRecorder(withFallback).lookup.fallbackNamed?.(wp('a.py'), 'f')).toBe('a.py!f');
  });

  it("records another file's fallbackNamed query, never the file's own", () => {
    const recorder = new ReadRecorder(withFallback);
    const { lookup } = recorder;
    recorder.begin(wp('b.py'), new Set());
    lookup.fallbackNamed?.(wp('b.py'), 'f'); // its own path
    lookup.fallbackNamed?.(wp('c.py'), 'g');
    lookup.fallbackNamed?.(wp('c.py'), 'g'); // again
    expect([...recorder.end()]).toEqual([['["fallbackNamed","c.py","g"]', fb('c.py', 'g')]]);
  });
});

// Loop 15 decision 736: importFallbacks is a read of another file like dunderAll, by path alone. A `reader` is
// a place of the file being resolved, so it only comes with that file's own read, which is not recorded.
describe('importFallbacks: answered and recorded by path (decision 736)', () => {
  const ofB: LookupQuery = { method: 'importFallbacks', path: wp('b.py') };
  const withFallbacks: DefinitionLookup = {
    ...full,
    importFallbacks: (path, reader) =>
      reader === undefined ? [`${path}!K#`] : [`${path}!${String(reader.row)}`],
  };

  it('askLookup: the JSON of the answer with no reader, undefined for a lookup without the member', () => {
    expect(askLookup(withFallbacks, ofB)).toBe('["b.py!K#"]');
    expect(askLookup(full, ofB)).toBe('undefined');
  });

  it('the recorder answers as the lookup does, reader and all, and notes the other file once', () => {
    const recorder = new ReadRecorder(withFallbacks);
    const { lookup } = recorder;
    recorder.begin(wp('a.py'), new Set());
    expect(lookup.importFallbacks?.(wp('a.py'), { row: 7, column: 0 })).toEqual(['a.py!7']);
    expect(lookup.importFallbacks?.(wp('b.py'))).toEqual(['b.py!K#']);
    lookup.importFallbacks?.(wp('b.py'));
    expect([...recorder.end().values()]).toEqual([ofB]);
    expect('importFallbacks' in new ReadRecorder(full).lookup).toBe(false);
  });
});

// BMO-187 (controller decision 347f Q3 B): exactDunderAll is a lookup read like dunderAll (path
// only), so the watch's cascade (INV-27) records it, and a save that changes it, or changes which
// definer symbolNamed passes over (347f Q2), names its readers. Expected values from cascade.ts's
// rules for dunderAll and from C-RESOLVE's exactDunderAll and symbolNamed.
const ex = (path: string): LookupQuery => ({ method: 'exactDunderAll', path: wp(path) });

describe('exactDunderAll: keyed, answered and recorded like dunderAll (decision 347f)', () => {
  const withExact: DefinitionLookup = {
    ...full,
    exactDunderAll: (path) => (path === 'a.py' ? ['x'] : undefined),
  };

  it('queryKey: [method, path]', () => {
    expect(queryKey(ex('a.py'))).toBe('["exactDunderAll","a.py"]');
  });

  it('askLookup: the JSON of the answer, undefined for none or a lookup without the member', () => {
    expect(askLookup(withExact, ex('a.py'))).toBe('["x"]');
    expect(askLookup(withExact, ex('b.py'))).toBe('undefined');
    expect(askLookup(full, ex('a.py'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its value', () => {
    expect('exactDunderAll' in new ReadRecorder(withExact).lookup).toBe(true);
    expect('exactDunderAll' in new ReadRecorder(full).lookup).toBe(false);
    expect(new ReadRecorder(withExact).lookup.exactDunderAll?.(wp('a.py'))).toEqual(['x']);
  });

  it("records another file's exactDunderAll query, never the file's own", () => {
    const recorder = new ReadRecorder(withExact);
    const { lookup } = recorder;
    recorder.begin(wp('b.py'), new Set());
    lookup.exactDunderAll?.(wp('b.py')); // its own path
    lookup.exactDunderAll?.(wp('c.py'));
    lookup.exactDunderAll?.(wp('c.py')); // again
    expect([...recorder.end()]).toEqual([['["exactDunderAll","c.py"]', ex('c.py')]]);
  });
});

/** The readers `cascade` names when w.py goes from `before` to `after`. */
async function cascadeW(
  before: string,
  after: string,
  readerOf: Readonly<Record<string, LookupQuery>>,
): Promise<string[]> {
  const held = new Map<WorkspacePath, HeldFile | undefined>([
    [wp('w.py'), compactFile(await extract('w.py', before))],
  ]);
  const sealed = sealExtractedFiles([await extract('w.py', after)]);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = new ReadIndex(
    new Map(Object.entries(readerOf).map(([path, query]) => [wp(path), reads(query)])),
  );
  return sorted(index.cascade(held, sealed.set, createDefinitionLookup(sealed.set)));
}

describe('ReadIndex.cascade: the 347f reads (INV-27)', () => {
  const EXACT = "__all__ = ['a']\na = 1\n";
  const readersOf = { 'r1.py': ex('w.py'), 'r2.py': q.named('w.py', 'handler') };

  it('an exact __all__ made inexact names the reader of exactDunderAll', async () => {
    expect(await cascadeW(EXACT, `${EXACT}__all__ += ['b']\nb = 2\n`, readersOf)).toEqual([
      'r1.py',
    ]);
  });

  it('an inexact __all__ made exact names it too', async () => {
    expect(
      await cascadeW("__all__ = ['a']\n__all__.append('b')\na = b = 1\n", EXACT, readersOf),
    ).toEqual(['r1.py']);
  });

  it('an exact __all__ that stays exact and lists the same names names no reader', async () => {
    expect(await cascadeW(EXACT, "__all__ = ['a']\na = 2\n", readersOf)).toEqual([]);
  });

  it('an annotation given a value names the reader of symbolNamed; an unchanged annotation none', async () => {
    expect(await cascadeW('handler: object\n', 'handler: object = None\n', readersOf)).toEqual([
      'r2.py',
    ]);
    expect(await cascadeW('handler: object\n', 'handler: object\nx = 1\n', readersOf)).toEqual([]);
  });
});

// BMO-229 R1a (decisions 378, 379): rule 5b reads typeMembers, so the watch's cascade (INV-27)
// records it, keyed by its own arguments as hasSymbol is, and a batch that changes a type's members
// names its readers. Expected values from cascade.ts's docs and C-RESOLVE typeMembers, by hand.
const tm = (typeFqn: string, name: string): LookupQuery => ({
  method: 'typeMembers',
  typeFqn,
  name,
});
const PUT = {
  name: 'put',
  kind: 'method',
  static: false,
  fqn: '`a.ts`/S#put().',
  filePath: wp('a.ts'),
} as const;

describe('typeMembers: keyed, answered and recorded (BMO-229 R1a)', () => {
  const withMembers: DefinitionLookup = {
    ...full,
    typeMembers: (typeFqn, name) => (typeFqn === '`a.ts`/S#' && name === 'put' ? [PUT] : []),
  };

  it('queryKey: [method, typeFqn, name]', () => {
    expect(queryKey(tm('`a.ts`/S#', 'put'))).toBe('["typeMembers","`a.ts`/S#","put"]');
  });

  it('askLookup: the JSON of the answer, undefined for a lookup without the member', () => {
    expect(askLookup(withMembers, tm('`a.ts`/S#', 'put'))).toBe(JSON.stringify([PUT]));
    expect(askLookup(withMembers, tm('`a.ts`/S#', 'get'))).toBe('[]');
    expect(askLookup(full, tm('`a.ts`/S#', 'put'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its value', () => {
    expect('typeMembers' in new ReadRecorder(withMembers).lookup).toBe(true);
    expect('typeMembers' in new ReadRecorder(full).lookup).toBe(false);
    expect(new ReadRecorder(withMembers).lookup.typeMembers?.('`a.ts`/S#', 'put')).toEqual([PUT]);
  });

  it("records a query about another file's type, never one about a type the file declares", () => {
    const recorder = new ReadRecorder(withMembers);
    const { lookup } = recorder;
    recorder.begin(wp('b.ts'), new Set(['`b.ts`/T#']));
    lookup.typeMembers?.('`b.ts`/T#', 'put'); // its own type
    lookup.typeMembers?.('`a.ts`/S#', 'put');
    lookup.typeMembers?.('`a.ts`/S#', 'put'); // again
    expect([...recorder.end()]).toEqual([
      ['["typeMembers","`a.ts`/S#","put"]', tm('`a.ts`/S#', 'put')],
    ]);
  });
});

/**
 * The readers `cascade` names when t.ts goes from `before` to `after`, beside u.ts, which the batch
 * does not touch: r1 and r2 read t.ts's S (put, get), r3 reads u.ts's U (put).
 */
async function cascadeT(before: string, after: string): Promise<string[]> {
  const held = new Map<WorkspacePath, HeldFile | undefined>([
    [wp('t.ts'), compactFile(await extract('t.ts', before))],
  ]);
  const unchanged = await extract('u.ts', 'export interface U { put(): void }\n');
  const sealed = sealExtractedFiles([await extract('t.ts', after), unchanged]);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = new ReadIndex(
    new Map([
      [wp('r1.ts'), reads(tm('`t.ts`/S#', 'put'))],
      [wp('r2.ts'), reads(tm('`t.ts`/S#', 'get'))],
      [wp('r3.ts'), reads(tm('`u.ts`/U#', 'put'))],
    ]),
  );
  return sorted(index.cascade(held, sealed.set, createDefinitionLookup(sealed.set)));
}

describe('ReadIndex.cascade: typeMembers reads (BMO-229 R1a)', () => {
  const IFACE = 'export interface S { put(): void; get(): void }\n';
  const CLASS = 'export class S { put(): void {} get(): void {} }\n';

  it('a method made a function-valued property names the reader of that member alone', async () => {
    expect(await cascadeT(IFACE, 'export interface S { put: () => void; get(): void }\n')).toEqual([
      'r1.ts',
    ]);
  });

  it('a static method added beside the instance one names its reader', async () => {
    expect(
      await cascadeT(
        CLASS,
        'export class S { put(): void {} static put(): void {} get(): void {} }\n',
      ),
    ).toEqual(['r1.ts']);
  });

  it('the type removed names the reader of each of its members', async () => {
    expect(await cascadeT(IFACE, 'export const x = 1;\n')).toEqual(['r1.ts', 'r2.ts']);
  });

  // Post-implementation (sabotage C#3): the type exists only in the batch's NEW file, so OLD answers
  // nothing and NEW answers each member: both readers change (cascade CHANGED, OLD vs NEW).
  it('a type the batch adds names the reader of each of its members', async () => {
    expect(await cascadeT('export const x = 1;\n', IFACE)).toEqual(['r1.ts', 'r2.ts']);
  });

  it('a body-only edit names no reader; a type no batch file declares never is', async () => {
    expect(
      await cascadeT(CLASS, 'export class S { put(): void { return; } get(): void {} }\n'),
    ).toEqual([]);
  });
});

// BMO-229 R1c (decision 411): rule 5d reads declaredReturns, so the watch's cascade (INV-27) records
// it, keyed by its own argument as hasSymbol is, and a batch that changes a callee's declared return
// names the readers of that fqn. Expected values from cascade.ts's docs (LookupQuery, queryKey,
// askLookup, ReadRecorder) and C-RESOLVE declaredReturns, by hand.
const dr = (fqn: string): LookupQuery => ({ method: 'declaredReturns', fqn });
const RET = { filePath: wp('a.ts'), returnType: 'S' } as const;

describe('declaredReturns: keyed, answered and recorded (BMO-229 R1c)', () => {
  const withReturns: DefinitionLookup = {
    ...full,
    declaredReturns: (fqn) => (fqn === '`a.ts`/make().' ? [RET] : []),
  };

  it('queryKey: [method, fqn]', () => {
    expect(queryKey(dr('`a.ts`/make().'))).toBe('["declaredReturns","`a.ts`/make()."]');
  });

  it('askLookup: the JSON of the answer, undefined for a lookup without the member', () => {
    expect(askLookup(withReturns, dr('`a.ts`/make().'))).toBe(JSON.stringify([RET]));
    expect(askLookup(withReturns, dr('`a.ts`/other().'))).toBe('[]');
    expect(askLookup(full, dr('`a.ts`/make().'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its value', () => {
    expect('declaredReturns' in new ReadRecorder(withReturns).lookup).toBe(true);
    expect('declaredReturns' in new ReadRecorder(full).lookup).toBe(false);
    expect(new ReadRecorder(withReturns).lookup.declaredReturns?.('`a.ts`/make().')).toEqual([RET]);
  });

  it("records a query about another file's fqn, never one about an fqn the file declares", () => {
    const recorder = new ReadRecorder(withReturns);
    const { lookup } = recorder;
    recorder.begin(wp('b.ts'), new Set(['`b.ts`/own().']));
    lookup.declaredReturns?.('`b.ts`/own().'); // its own fqn
    lookup.declaredReturns?.('`a.ts`/make().');
    lookup.declaredReturns?.('`a.ts`/make().'); // again
    expect([...recorder.end()]).toEqual([
      ['["declaredReturns","`a.ts`/make()."]', dr('`a.ts`/make().')],
    ]);
  });
});

/**
 * The readers `cascade` names when t.ts goes from `before` to `after`, beside u.ts, which the batch
 * does not touch: r1 reads the declared returns of t.ts's make, r2 of t.ts's other, r3 of u.ts's u.
 */
async function cascadeR(before: string, after: string): Promise<string[]> {
  const held = new Map<WorkspacePath, HeldFile | undefined>([
    [wp('t.ts'), compactFile(await extract('t.ts', before))],
  ]);
  const unchanged = await extract('u.ts', 'export function u(): number { return 1; }\n');
  const sealed = sealExtractedFiles([await extract('t.ts', after), unchanged]);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = new ReadIndex(
    new Map([
      [wp('r1.ts'), reads(dr('`t.ts`/make().'))],
      [wp('r2.ts'), reads(dr('`t.ts`/other().'))],
      [wp('r3.ts'), reads(dr('`u.ts`/u().'))],
    ]),
  );
  return sorted(index.cascade(held, sealed.set, createDefinitionLookup(sealed.set)));
}

describe('ReadIndex.cascade: declaredReturns reads (BMO-229 R1c)', () => {
  const TYPES = 'export interface A { put(): void }\nexport interface B { put(): void }\n';
  const BOTH = `${TYPES}export function make(): A { return { put() {} }; }\nexport function other(): A { return { put() {} }; }\n`;

  it("a callee's return type changed names the reader of that fqn alone", async () => {
    expect(await cascadeR(BOTH, BOTH.replace('make(): A', 'make(): B'))).toEqual(['r1.ts']);
  });

  it('the functions removed name the reader of each; one the batch adds names its reader', async () => {
    expect(await cascadeR(BOTH, TYPES)).toEqual(['r1.ts', 'r2.ts']);
    expect(
      await cascadeR(TYPES, `${TYPES}export function make(): A { return { put() {} }; }\n`),
    ).toEqual(['r1.ts']);
  });

  it('a body-only edit, or an annotation with the same entry, names no reader', async () => {
    const body = BOTH.replace(
      'make(): A { return { put() {} }; }',
      'make(): A { return { put() { return; } }; }',
    );
    expect(await cascadeR(BOTH, body)).toEqual([]);
    expect(await cascadeR(BOTH, BOTH.replace('make(): A', 'make(): A | undefined'))).toEqual([]);
  });
});

// BMO-229 R1f (controller decision 419): rules 5b and 5d read typeBases when they walk to a base, so
// the watch's cascade (INV-27) records it, keyed by its own argument as declaredReturns is, never for
// a type the reader declares, and a batch that changes a type's `extends` names the readers of that
// typeFqn. Expected values from cascade.ts's docs (LookupQuery, queryKey, askLookup, ReadRecorder,
// ReadIndex.cascade) and C-RESOLVE typeBases, by hand.
const tb = (typeFqn: string): LookupQuery => ({ method: 'typeBases', typeFqn });
const SUB_BASES = { filePath: wp('a.ts'), bases: ['Base'], complete: true } as const;

describe('typeBases: keyed, answered and recorded (BMO-229 R1f)', () => {
  const withBases: DefinitionLookup = {
    ...full,
    typeBases: (typeFqn) => (typeFqn === '`a.ts`/Sub#' ? [SUB_BASES] : []),
  };

  it('queryKey: [method, typeFqn]', () => {
    expect(queryKey(tb('`a.ts`/Sub#'))).toBe('["typeBases","`a.ts`/Sub#"]');
  });

  it('askLookup: the JSON of the answer, undefined for a lookup without the member', () => {
    expect(askLookup(withBases, tb('`a.ts`/Sub#'))).toBe(JSON.stringify([SUB_BASES]));
    expect(askLookup(withBases, tb('`a.ts`/Other#'))).toBe('[]');
    expect(askLookup(full, tb('`a.ts`/Sub#'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its value', () => {
    expect('typeBases' in new ReadRecorder(withBases).lookup).toBe(true);
    expect('typeBases' in new ReadRecorder(full).lookup).toBe(false);
    expect(new ReadRecorder(withBases).lookup.typeBases?.('`a.ts`/Sub#')).toEqual([SUB_BASES]);
  });

  it("records a query about another file's type, never one about a type the file declares", () => {
    const recorder = new ReadRecorder(withBases);
    const { lookup } = recorder;
    recorder.begin(wp('b.ts'), new Set(['`b.ts`/T#']));
    lookup.typeBases?.('`b.ts`/T#'); // its own type
    lookup.typeBases?.('`a.ts`/Sub#');
    lookup.typeBases?.('`a.ts`/Sub#'); // again
    expect([...recorder.end()]).toEqual([['["typeBases","`a.ts`/Sub#"]', tb('`a.ts`/Sub#')]]);
  });
});

/**
 * The readers `cascade` names when t.ts goes from `before` to `after`, beside u.ts, which the batch
 * does not touch: r1 reads the bases of t.ts's S, r2 of t.ts's T, r3 of u.ts's U.
 */
async function cascadeB(before: string, after: string): Promise<string[]> {
  const held = new Map<WorkspacePath, HeldFile | undefined>([
    [wp('t.ts'), compactFile(await extract('t.ts', before))],
  ]);
  const unchanged = await extract(
    'u.ts',
    'export interface V { v(): void }\nexport interface U extends V { u(): void }\n',
  );
  const sealed = sealExtractedFiles([await extract('t.ts', after), unchanged]);
  if (sealed.kind !== 'ok') throw new Error('duplicate paths');
  const index = new ReadIndex(
    new Map([
      [wp('r1.ts'), reads(tb('`t.ts`/S#'))],
      [wp('r2.ts'), reads(tb('`t.ts`/T#'))],
      [wp('r3.ts'), reads(tb('`u.ts`/U#'))],
    ]),
  );
  return sorted(index.cascade(held, sealed.set, createDefinitionLookup(sealed.set)));
}

describe('ReadIndex.cascade: typeBases reads (BMO-229 R1f)', () => {
  const TYPES =
    'export interface A { a(): void }\nexport interface B { b(): void }\nexport interface S extends A { s(): void }\nexport interface T extends A { t(): void }\n';

  it("a type's extends changed names the reader of that type alone", async () => {
    expect(await cascadeB(TYPES, TYPES.replace('S extends A', 'S extends B'))).toEqual(['r1.ts']);
  });

  it('an extends removed, and one the batch adds, name the reader of that type', async () => {
    expect(await cascadeB(TYPES, TYPES.replace('T extends A ', 'T '))).toEqual(['r2.ts']);
    expect(await cascadeB(TYPES.replace('T extends A ', 'T '), TYPES)).toEqual(['r2.ts']);
  });

  it('a body-only edit, or a member change that keeps every extends, names no reader', async () => {
    expect(await cascadeB(TYPES, TYPES.replace('s(): void', 's(): number'))).toEqual([]);
  });

  // Sabotage survivor (B2 M6, M13): S declares no member of its own, so no typeMembers read
  // covers it; the typeBases reads alone must name r1.
  it("an extends changed on a type with no members of its own names that type's reader", async () => {
    const EMPTY =
      'export interface A { a(): void }\nexport interface B { b(): void }\nexport interface S extends A {}\n';
    expect(await cascadeB(EMPTY, EMPTY.replace('S extends A', 'S extends B'))).toEqual(['r1.ts']);
  });
});

// BMO-244 part 1 (controller decisions 432 and 437): pythonClasses is a path-keyed lookup read like
// importBindings, so the watch's cascade (INV-27) records it, and a batch that changes a file's channel
// names its readers. Expected values from cascade.ts's docs (queryKey, askLookup, ReadRecorder,
// ReadIndex.cascade), C-RESOLVE pythonClasses and C-EXTRACT's PythonClasses rules, by hand.
const pc = (path: string): LookupQuery => ({ method: 'pythonClasses', path: wp(path) });
const A_CLASSES: LookupPythonClasses = {
  classes: [
    {
      name: 'S',
      position: { row: 0, column: 6 },
      container: 'module',
      decorators: [],
      bases: [],
      members: [],
      writes: ['x'],
    },
  ],
  renames: [{ imported: 'Base', local: 'Renamed' }],
};

describe('pythonClasses: keyed, answered and recorded like importBindings (BMO-244 part 1)', () => {
  const withClasses: DefinitionLookup = {
    ...full,
    pythonClasses: (path) => (path === 'a.py' ? A_CLASSES : undefined),
  };

  // queryKey already keys every path-only kind by its default; askLookup is what this unit adds.
  it('queryKey: [method, path]; askLookup: the JSON of the answer, undefined for none or a lookup without the member', () => {
    expect(queryKey(pc('a.py'))).toBe('["pythonClasses","a.py"]');
    expect(askLookup(withClasses, pc('a.py'))).toBe(JSON.stringify(A_CLASSES));
    expect(askLookup(withClasses, pc('b.py'))).toBe('undefined');
    expect(askLookup(full, pc('a.py'))).toBe('undefined');
  });

  it('the recorder has the member exactly when the inner lookup has it, and answers its very value', () => {
    expect('pythonClasses' in new ReadRecorder(withClasses).lookup).toBe(true);
    expect('pythonClasses' in new ReadRecorder(full).lookup).toBe(false);
    expect(new ReadRecorder(withClasses).lookup.pythonClasses?.(wp('a.py'))).toBe(A_CLASSES);
  });

  it("records another file's pythonClasses query once each, in first order; never the file's own", () => {
    const recorder = new ReadRecorder(withClasses);
    const { lookup } = recorder;
    recorder.begin(wp('b.py'), new Set());
    lookup.pythonClasses?.(wp('b.py')); // its own path
    lookup.pythonClasses?.(wp('c.py'));
    lookup.pythonClasses?.(wp('a.py'));
    lookup.pythonClasses?.(wp('c.py')); // again
    expect([...recorder.end()]).toEqual([
      ['["pythonClasses","c.py"]', pc('c.py')],
      ['["pythonClasses","a.py"]', pc('a.py')],
    ]);
    expect(recorder.untracked).toBe(false);
  });

  it('a pythonClasses read outside begin and end is untracked and recorded nowhere', () => {
    const recorder = new ReadRecorder(withClasses);
    recorder.lookup.pythonClasses?.(wp('a.py'));
    expect(recorder.untracked).toBe(true);
    recorder.begin(wp('b.py'), new Set());
    expect(recorder.end().size).toBe(0);
  });
});

describe('ReadIndex.cascade: pythonClasses reads (BMO-244 part 1)', () => {
  // S's channel: m a def member with receiver self, writes ['x']. `self.y` changes writes alone;
  // `return 2` changes no field. PLAIN has no class and no rename, so no channel.
  const CLASS = 'class S:\n    def m(self):\n        self.x = 1\n        return 1\n';
  const PLAIN = 'def m(self):\n    self.x = 1\n    return 1\n';
  // r1 reads w.py's channel; r2 another file's (u.py, outside the batch); r3 another question about w.py.
  const readersOf = { 'r1.py': pc('w.py'), 'r2.py': pc('u.py'), 'r3.py': q.indexed('w.py') };

  it('a channel that changes in one field names its reader alone', async () => {
    expect(await cascadeW(CLASS, CLASS.replace('self.x', 'self.y'), readersOf)).toEqual(['r1.py']);
  });

  it('a body-only edit that leaves the channel equal names no reader', async () => {
    // Anti-vacuity: the file has a channel, so the held and new ones are both compared.
    expect((await extract('w.py', CLASS)).pythonClasses?.classes.map((c) => c.writes)).toEqual([
      ['x'],
    ]);
    expect(await cascadeW(CLASS, CLASS.replace('return 1', 'return 2'), readersOf)).toEqual([]);
  });

  it('a channel the batch adds, and one it removes, name its reader', async () => {
    expect(await cascadeW(PLAIN, CLASS, readersOf)).toEqual(['r1.py']);
    expect(await cascadeW(CLASS, PLAIN, readersOf)).toEqual(['r1.py']);
  });
});

// Loop 13 decision 597: holdsFunction is a lookup read like the others, so a save that turns a field
// of a.ts into a plain value, or back, reaches the files that use it. Expected values from
// cascade.ts's rules for a query with a `path`.
describe('holdsFunction: keyed, answered, recorded and compared (decision 597)', () => {
  const FIELD = '`a.ts`/Panel#onUnload.';
  const hf = (path: string, fqn = FIELD): LookupQuery => ({
    method: 'holdsFunction',
    path: wp(path),
    fqn,
  });
  const withFields: DefinitionLookup = {
    ...full,
    holdsFunction: (path, fqn) => path === 'a.ts' && fqn === FIELD,
  };

  it('queryKey, and askLookup with and without the member', () => {
    expect(queryKey(hf('a.ts'))).toBe(`["holdsFunction","a.ts","${FIELD}"]`);
    expect(askLookup(withFields, hf('a.ts'))).toBe('true');
    expect(askLookup(withFields, hf('b.ts'))).toBe('false');
    expect(askLookup(full, hf('a.ts'))).toBe('undefined');
  });

  it("the recorder has it when the inner lookup has, and records another file's question alone", () => {
    expect('holdsFunction' in new ReadRecorder(full).lookup).toBe(false);
    const recorder = new ReadRecorder(withFields);
    recorder.begin(wp('b.ts'), new Set());
    expect(recorder.lookup.holdsFunction?.(wp('a.ts'), FIELD)).toBe(true);
    expect(recorder.lookup.holdsFunction?.(wp('b.ts'), FIELD)).toBe(false);
    expect([...recorder.end()]).toEqual([[queryKey(hf('a.ts')), hf('a.ts')]]);
  });

  it('a field turned into a plain value reaches its reader, and back; another edit does not', async () => {
    const holds = 'export class Panel { onUnload = () => {}; }\n';
    const plain = 'export class Panel { onUnload = 1; }\n';
    const index = new ReadIndex(new Map([[wp('b.ts'), reads(hf('a.ts'))]]));
    const reached = async (before: string, after: string): Promise<string[]> => {
      const file = await extract('a.ts', after);
      const sealed = sealExtractedFiles([file]);
      if (sealed.kind !== 'ok') throw new Error('seal failed');
      const held = compactFile(await extract('a.ts', before));
      const now = createDefinitionLookup(sealed.set);
      return sorted(index.cascade(new Map([[wp('a.ts'), held]]), sealed.set, now));
    };
    expect(await reached(holds, plain)).toEqual(['b.ts']);
    expect(await reached(plain, holds)).toEqual(['b.ts']);
    expect(await reached(holds, `// a comment\n${holds}`)).toEqual([]);
  });
});

const F_OF_A = '`a.py`/f().';
const noSymbols = () => [];
const symbolsOfA = (path: string) => (path === 'a.py' ? [{ fqn: F_OF_A }] : []);
const leading = (
  index: ReadIndex,
  start: string,
  symbolsOf: (path: string) => { fqn: string }[] = noSymbols,
): string[] => sorted(index.leadingTo([wp(start)], symbolsOf));

describe('ReadIndex.leadingTo: every reader that leads to a path (C-WATCH INV-36)', () => {
  it('by what it reads of the file, and over other readers', () => {
    const index = new ReadIndex(
      new Map([
        [wp('r1.py'), reads(q.named('a.py', 'f'))],
        [wp('r2.py'), reads(q.indexed('r1.py'))],
        [wp('r3.py'), reads(q.indexed('b.py'))],
      ]),
    );
    expect(leading(index, 'a.py')).toEqual(['r1.py', 'r2.py']);
  });

  const MODULE = ['m.py', 'm.pyi', 'm/__init__.py', 'm/__init__.pyi'];
  it.each(MODULE.flatMap((start) => MODULE.map((read) => [start, read] as const)))(
    '%s is the module of %s',
    (start, read) => {
      const index = new ReadIndex(new Map([[wp('r.py'), reads(q.indexed(read))]]));
      expect(leading(index, start)).toEqual(['r.py']);
      expect(leading(index, 'n.py')).toEqual([]);
    },
  );

  it('by a symbol of the file, where it asked of no path', () => {
    const index = new ReadIndex(new Map([[wp('r.py'), reads(q.has(F_OF_A))]]));
    expect(leading(index, 'a.py', symbolsOfA)).toEqual(['r.py']);
    expect(leading(index, 'a.py')).toEqual([]);
  });
});

describe('takenBack: the symbols a file had before the batch count (C-WATCH INV-36)', () => {
  it('a reader of a symbol alone loses its answer when a save takes the symbol away', async () => {
    const was = await extract('a.py', 'def f():\n    pass\n');
    const files = new Map(
      [await extract('a.py', ''), await extract('r.py', 'f()\n')].map((file) => [file.path, file]),
    );
    const answer: Resolution = {
      refId: 'r1',
      status: 'resolved',
      target: { fqn: '`b.py`/g().', filePath: wp('b.py') },
      resolvedBy: 'ty',
      confidence: 1,
    };
    const diagnostics: ResolveDiagnostics = {
      resolverId: 'ty',
      filePath: wp('r.py'),
      siteCount: 1,
      backend: 'ready',
      degraded: false,
      elapsedMs: 0,
      timedOutSites: 0,
    };
    const { reached } = takenBack(
      files,
      new Map([[wp('r.py'), { resolutions: [answer], diagnostics }]]),
      {
        changed: [wp('a.py')],
        ambient: new Map(),
        index: new ReadIndex(new Map([[wp('r.py'), reads(q.has(F_OF_A))]])),
        before: new Map([[wp('a.py'), compactFile(was)]]),
      },
    );
    expect(sorted(reached)).toEqual(['r.py']);
  });
});
