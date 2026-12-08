// The code tier's parts (U6a.3-2; controller decisions 96, 100, 101; C-PARSE I19; C-EXTRACT Q8).
// Expected values are written from the decisions, code-tier.ts's docs, the ladder's range form
// (fixtures/ladder/README.md: 1-based lines, 0-based UTF-16 columns, exclusive end) and the archive
// rules the file ports (source-file.ts, index-workspace.ts:204), never from running the code.

import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ExtractedFile, ExtractOutcome, ExtractRequest, Extractor } from '@cpg/extract';
import { createExtractor } from '@cpg/extract';
import type { WorkspacePath } from '@cpg/model';
import { formatRange, isWorkspacePath } from '@cpg/model';
import type {
  GrammarProvenance,
  ParseHandle,
  ParseOutcome,
  ParseRequest,
  ParseService,
  ParseServiceOptions,
} from '@cpg/parse';
import {
  BUILTIN_LANGUAGES,
  createLanguageRegistry,
  createParseService,
  NATIVE_ADDONS,
} from '@cpg/parse';
import type { EdgeRow, NodeRow } from '@cpg/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CodeTier, CodeTierFailure, CodeTierOptions, ReplaceFileOp } from './code-tier';
import {
  failureWarnings,
  attachSourceFile,
  createCodeTier,
  decodeSource,
  errorFileOp,
  errorReason,
  isParserLoadFailure,
  lineCountOf,
  PARSER_REMEDY,
} from './code-tier';
import type { WalkedFile } from './walker/walker';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cpg-code-tier-'));
  roots.push(dir);
  return dir;
}

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const BOM = [0xef, 0xbb, 0xbf];
const withBom = (s: string): Uint8Array => Uint8Array.from([...BOM, ...utf8(s)]);

/** The host's native addon, where `bun run build:native` writes it beside @cpg/parse (BMO-154 unit 2). */
const ADDON = NATIVE_ADDONS[`${process.platform}-${process.arch}`] ?? '';
const BUILT_ADDON = join(
  dirname(require.resolve('@cpg/parse/package.json')),
  'native',
  'dist',
  ADDON,
);

function registry() {
  const r = createLanguageRegistry();
  for (const lang of BUILTIN_LANGUAGES) r.register(lang);
  r.freeze();
  return r;
}

function walked(path: string, bytes: Uint8Array): WalkedFile & { readonly language: string } {
  const p = wp(path);
  const at = path.lastIndexOf('/');
  return {
    path: p,
    parent: wp(at === -1 ? '.' : path.slice(0, at)),
    language: 'python',
    sizeBytes: bytes.byteLength,
    revision_id: sha256(bytes),
  };
}

// ── decodeSource and lineCountOf ──

describe('decodeSource (decision 100: TextDecoder utf-8)', () => {
  it.each([
    ['empty', [], ''],
    ['a leading BOM is stripped', [...BOM, 0x78], 'x'],
    ['a BOM after the first byte is kept', [0x61, ...BOM], 'a﻿'],
    ['an invalid byte is U+FFFD', [0x61, 0xff, 0x62], 'a�b'],
    ['a truncated sequence is U+FFFD', [0x61, 0xc3], 'a�'],
    ['two-byte and astral characters decode', [...utf8('é😀')], 'é😀'],
  ] as const)('%s', (_name, bytes, text) => {
    expect(decodeSource(Uint8Array.from(bytes))).toBe(text);
  });
});

describe('lineCountOf (archive index-workspace.ts:204)', () => {
  it.each([
    ['', 0],
    ['a', 1],
    ['\n', 2],
    ['a\n', 2],
    ['a\nb', 2],
    ['a\r\nb\r\n', 3],
    ['def greet():\n    pass\n', 3],
  ] as const)('%j has %i lines', (text, lines) => {
    expect(lineCountOf(text)).toBe(lines);
  });
});

// ── attachSourceFile ──

const row = (label: NodeRow['label'], key: string): NodeRow => ({ label, key, properties: {} });
const DEFINES: EdgeRow = {
  type: 'DEFINES',
  fromLabel: 'MODULE',
  fromKey: 'file:pkg/m.py:MODULE:$root',
  toLabel: 'SYMBOL',
  toKey: '`pkg/m.py`/',
  properties: {},
};
const opWith = (nodes: readonly NodeRow[]): ReplaceFileOp => ({
  kind: 'replace-file',
  file: wp('pkg/m.py'),
  seq: 7,
  revision_id: '5d'.repeat(32),
  build: 'build-7',
  nodes,
  edges: [DEFINES],
});
const sourceFile = (fromKey: string): EdgeRow => ({
  type: 'SOURCE_FILE',
  fromLabel: 'MODULE',
  fromKey,
  toLabel: 'FILE',
  toKey: 'pkg/m.py',
  properties: {},
});

describe('attachSourceFile (C-EXTRACT Q8; archive source-file.ts)', () => {
  it('appends one SOURCE_FILE row from the MODULE row to the op FILE, after the op edges', () => {
    const op = opWith([
      row('SYMBOL', '`pkg/m.py`/'),
      row('MODULE', 'file:pkg/m.py:MODULE:$root'),
      row('FILE', 'pkg/m.py'),
    ]);
    const before = structuredClone(op);
    const { op: out, attached } = attachSourceFile(op);
    expect(attached).toBe(true);
    expect(out).toStrictEqual({
      ...before,
      edges: [DEFINES, sourceFile('file:pkg/m.py:MODULE:$root')],
    });
    expect(op).toStrictEqual(before);
    expect(out.edges).not.toBe(op.edges);
  });

  it('takes the first MODULE row when there are two', () => {
    const op = opWith([row('MODULE', 'file:pkg/m.py:MODULE:one'), row('MODULE', 'file:x:two')]);
    expect(attachSourceFile(op).op.edges.at(-1)).toEqual(sourceFile('file:pkg/m.py:MODULE:one'));
  });

  it('no MODULE row: the same op, attached false', () => {
    const op = opWith([row('SYMBOL', '`pkg/m.py`/'), row('FILE', 'pkg/m.py')]);
    const out = attachSourceFile(op);
    expect([out.op, out.attached]).toEqual([op, false]);
    expect(out.op).toBe(op);
  });
});

// ── createCodeTier with stand-ins ──

/** A ParseService stand-in: parse answers `answer(request)`; everything else is unused here. */
const unused = (): never => {
  throw new Error('unused in the code tier');
};
function fakeService(answer: (request: ParseRequest) => Promise<ParseOutcome>): ParseService {
  return {
    ensureReady: unused,
    parse: answer,
    retain: unused,
    releaseDocument: unused,
    provenance: unused,
    stats: unused,
    dispose: unused,
  };
}

interface FakeHandle {
  readonly handle: ParseHandle;
  readonly root: ParseHandle['root'];
  released: number;
}
function fakeHandle(key: string): FakeHandle {
  const root: ParseHandle['root'] = {
    type: 'module',
    startPosition: { row: 0, column: 0 },
    endPosition: { row: 0, column: 1 },
    startIndex: 0,
    endIndex: 1,
    namedChildren: [],
    childForFieldName: () => null,
    text: 'a',
  };
  const state: FakeHandle = {
    root,
    released: 0,
    handle: {
      key: wp(key),
      language: 'python',
      get root() {
        if (state.released > 0) throw new Error('root after release');
        return root;
      },
      rootType: 'module',
      hasError: false,
      rootTypeMismatch: false,
      get released() {
        return state.released > 0;
      },
      diagnostics: () => ({ errorNodeCount: 0, missingNodeCount: 0, errorSpanRatio: 0 }),
      release() {
        state.released += 1;
      },
    },
  };
  return state;
}

const EXTRACTED = (path: string): ExtractedFile => ({
  path: wp(path),
  grammarId: 'python',
  revision_id: '5d'.repeat(32),
  nodes: [],
  symbols: [],
  edges: [],
  refSites: [],
  stats: { astNodesVisited: 1, structuralNodes: 0, expressionNodes: 0, lineCount: 1 },
  elementDigest: 'd',
  interfaceHash: 'h',
});

function fakeExtractor(
  answer: (request: ExtractRequest) => ExtractOutcome,
  grammars: readonly string[] = ['python'],
): Extractor {
  return {
    contractVersion: 'test',
    grammars,
    coverage: () => {
      throw new Error('unused');
    },
    extract: answer,
  };
}

interface Rig {
  readonly tier: CodeTier;
  readonly created: ParseServiceOptions[];
  readonly parses: ParseRequest[];
  readonly extracts: ExtractRequest[];
  readonly handles: FakeHandle[];
  /** Per extract: was its handle released when extract ran? */
  readonly releasedAtExtract: boolean[];
}

function rig(
  o: {
    readonly parse?: (request: ParseRequest) => ParseOutcome;
    readonly extract?: (request: ExtractRequest) => ExtractOutcome;
    readonly grammars?: readonly string[];
    readonly registry?: CodeTierOptions['registry'];
    readonly runtimeDir?: string;
    readonly tiers?: CodeTierOptions['tiers'];
  } = {},
): Rig {
  const created: ParseServiceOptions[] = [];
  const parses: ParseRequest[] = [];
  const extracts: ExtractRequest[] = [];
  const handles: FakeHandle[] = [];
  const releasedAtExtract: boolean[] = [];
  const tier = createCodeTier({
    registry: o.registry ?? registry(),
    extractor: fakeExtractor((request) => {
      extracts.push(request);
      releasedAtExtract.push(handles.at(-1)?.handle.released ?? true);
      return o.extract?.(request) ?? { kind: 'ok', file: EXTRACTED(request.path) };
    }, o.grammars),
    createParseService: (options) => {
      created.push(options);
      return fakeService(async (request) => {
        parses.push(request);
        if (o.parse !== undefined) return o.parse(request);
        const h = fakeHandle(request.key);
        handles.push(h);
        return { ok: true, handle: h.handle };
      });
    },
    ...(o.runtimeDir !== undefined && { runtimeDir: o.runtimeDir }),
    ...(o.tiers !== undefined && { tiers: o.tiers }),
  });
  return { tier, created, parses, extracts, handles, releasedAtExtract };
}

describe('createCodeTier (decisions 96, 100)', () => {
  it('covers exactly the extractor grammars', () => {
    const python = rig();
    const ts = rig({ grammars: ['typescript'] });
    expect(
      ['python', 'typescript', 'tsx', 'javascript', null].map((l) => python.tier.covers(l)),
    ).toEqual([true, false, false, false, false]);
    expect([ts.tier.covers('typescript'), ts.tier.covers('python')]).toEqual([true, false]);
  });

  it('builds ONE ParseService, on the first run, from the frozen registry', async () => {
    const frozen = registry();
    const r = rig({ registry: frozen });
    expect(r.created).toHaveLength(0);
    await r.tier.run(walked('a.py', utf8('a')), utf8('a'));
    await r.tier.run(walked('b.py', utf8('b')), utf8('b'));
    expect(r.created).toHaveLength(1);
    expect(r.created[0]?.registry).toBe(frozen);
    // BMO-154 unit 2 (decision 180a): grammars are compiled in, so no GrammarSource is built.
    expect(Object.keys(r.created[0] ?? {})).toEqual(['registry']);
  });

  // Stop-list 192: the folder of the parser's runtime, the native addon since BMO-154 unit 2, reaches
  // the one ParseService.
  it('hands createParseService the runtimeDir it was given, and no runtimeDir without one', async () => {
    const given = rig({ runtimeDir: '/install/apps/vscode/dist/grammars' });
    // Round two (review 4): an empty folder is given, so the parse service can refuse it.
    const blank = rig({ runtimeDir: '' });
    const none = rig();
    await given.tier.run(walked('a.py', utf8('a')), utf8('a'));
    await blank.tier.run(walked('a.py', utf8('a')), utf8('a'));
    await none.tier.run(walked('a.py', utf8('a')), utf8('a'));
    expect([
      given.created.map((options) => options.runtimeDir),
      blank.created.map((options) => options.runtimeDir),
      none.created.map((options) => Object.hasOwn(options, 'runtimeDir')),
    ]).toEqual([['/install/apps/vscode/dist/grammars'], [''], [false]]);
  });

  it('hands PARSE the decoded text, never a path to read (C-PARSE I19), and extract the walk revision', async () => {
    const r = rig();
    const bytes = withBom('é = 1\r\nb = 2\n');
    const file = walked('pkg/m.py', bytes);
    const got = await r.tier.run(file, bytes);
    expect(r.parses).toStrictEqual([
      { key: 'pkg/m.py', text: 'é = 1\r\nb = 2\n', language: 'python' },
    ]);
    expect(r.extracts).toStrictEqual([
      {
        path: 'pkg/m.py',
        grammarId: 'python',
        root: r.handles[0]?.root,
        revision_id: sha256(bytes),
        lineCount: 3,
      },
    ]);
    expect(got).toEqual({ kind: 'extracted', file: EXTRACTED('pkg/m.py') });
  });

  // L2d (controller decisions 231 and 256): CodeTierOptions.tiers is EngineConfig.tiers. cfg false adds
  // `tiers: { cfg: false }` to every extract request; cfg true, or no tiers, leaves the request exactly
  // as before (C-EXTRACT: an absent tiers.cfg is the tier on), so the default extracts byte for byte as
  // L2c did. Round two (Opus review D2): every request means every language, not only the one that
  // has a statement tier today, so a TypeScript file is asked the same way.
  it.each([
    ['no tiers', undefined, false],
    ['cfg true', { cfg: true }, false],
    ['cfg false', { cfg: false }, true],
  ] as const)(
    '%s: every extract request carries tiers cfg false iff it is off',
    async (_name, tiers, off) => {
      const r = rig({
        grammars: ['python', 'typescript'],
        ...(tiers === undefined ? {} : { tiers }),
      });
      const bytes = utf8('a = 1\n');
      await r.tier.run(walked('m.py', bytes), bytes);
      await r.tier.run(walked('pkg/n.py', bytes), bytes);
      const ts = utf8('export const a = 1;\n');
      await r.tier.run({ ...walked('c.ts', ts), language: 'typescript' }, ts);
      expect(r.extracts.map((request) => Object.hasOwn(request, 'tiers'))).toEqual([off, off, off]);
      expect(r.extracts.map((request) => request.tiers)).toEqual(
        off ? [{ cfg: false }, { cfg: false }, { cfg: false }] : [undefined, undefined, undefined],
      );
      expect(r.extracts.map((request) => [request.path, request.grammarId])).toEqual([
        ['m.py', 'python'],
        ['pkg/n.py', 'python'],
        ['c.ts', 'typescript'],
      ]);
    },
  );

  it('extracts while the tree is live and releases it once, before run resolves', async () => {
    const r = rig();
    await r.tier.run(walked('a.py', utf8('a')), utf8('a'));
    await r.tier.run(walked('b.py', utf8('b')), utf8('b'));
    expect(r.releasedAtExtract).toEqual([false, false]);
    expect(r.handles.map((h) => h.released)).toEqual([1, 1]);
  });

  it('a parse failure is failed with its code and message; extract never runs', async () => {
    const r = rig({
      parse: () => ({
        ok: false,
        error: { code: 'grammar-unavailable', message: 'node:fs grammar source: gone' },
      }),
    });
    expect(await r.tier.run(walked('a.py', utf8('a')), utf8('a'))).toEqual({
      kind: 'failed',
      code: 'grammar-unavailable',
      message: 'node:fs grammar source: gone',
    });
    expect(r.extracts).toEqual([]);
  });

  it('an extract failure is failed with its code and message, and the tree is still released', async () => {
    const r = rig({
      extract: (request) => ({
        kind: 'failed',
        error: { code: 'root-type-mismatch', message: 'expected module', path: request.path },
      }),
    });
    expect(await r.tier.run(walked('a.py', utf8('a')), utf8('a'))).toEqual({
      kind: 'failed',
      code: 'root-type-mismatch',
      message: 'expected module',
    });
    expect(r.handles.map((h) => h.released)).toEqual([1]);
  });

  it('a truncated extract is failed truncated, never written as a short file (C-EXTRACT I17)', async () => {
    const r = rig({
      extract: (request) => ({
        kind: 'truncated',
        file: EXTRACTED(request.path),
        truncation: {
          limit: 'maxNodes',
          limitValue: 9,
          droppedAtNodeType: 'block',
          droppedRange: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 1 },
        },
      }),
    });
    const got = await r.tier.run(walked('a.py', utf8('a')), utf8('a'));
    expect(got.kind === 'failed' && [got.code, got.message.includes('maxNodes')]).toEqual([
      'truncated',
      true,
    ]);
    // round two (review 12): the tree is released on this path too
    expect(r.handles.map((h) => h.released)).toEqual([1]);
  });

  it('a throw from extract or parse is failed internal with its message; run never throws', async () => {
    const extractThrows = rig({
      extract: () => {
        throw new Error('extract blew up');
      },
    });
    const parseThrows = rig({
      parse: () => {
        throw new Error('parse blew up');
      },
    });
    expect(await extractThrows.tier.run(walked('a.py', utf8('a')), utf8('a'))).toEqual({
      kind: 'failed',
      code: 'internal',
      message: 'extract blew up',
    });
    expect(extractThrows.handles.map((h) => h.released)).toEqual([1]);
    expect(await parseThrows.tier.run(walked('a.py', utf8('a')), utf8('a'))).toEqual({
      kind: 'failed',
      code: 'internal',
      message: 'parse blew up',
    });
  });
});

// ── createCodeTier with the real parser and extractor ──

/** A code tier over the real registry, extractor and ParseService, recording every service made. */
function real(runtimeDir?: string) {
  const services: ParseService[] = [];
  const tier = createCodeTier({
    registry: registry(),
    extractor: createExtractor(),
    createParseService: (options) => {
      const service = createParseService(options);
      services.push(service);
      return service;
    },
    ...(runtimeDir !== undefined && { runtimeDir }),
  });
  return { tier, services };
}

async function moduleRange(tier: CodeTier, path: string, bytes: Uint8Array): Promise<string> {
  const got = await tier.run(walked(path, bytes), bytes);
  if (got.kind !== 'extracted') throw new Error(`not extracted: ${JSON.stringify(got)}`);
  // U6a.2-3: Pass A's declarations follow the MODULE, which is always first
  const [module] = got.file.nodes;
  if (module?.label !== 'MODULE') throw new Error('expected the MODULE first');
  return formatRange(module.range);
}

describe('createCodeTier on the real parser (the package anchor when no runtimeDir)', () => {
  it('a MODULE spans the decoded text: BOM stripped, UTF-16 columns, U+FFFD for a bad byte', async () => {
    const { tier, services } = real();
    expect(await moduleRange(tier, 'a.py', utf8('x = 1'))).toBe('1:0-1:5');
    expect(await moduleRange(tier, 'b.py', withBom('x = 1'))).toBe('1:0-1:5');
    expect(await moduleRange(tier, 'c.py', utf8('s = "😀"'))).toBe('1:0-1:8');
    expect(await moduleRange(tier, 'd.py', Uint8Array.from([...utf8('s = "'), 0xff, 0x22]))).toBe(
      '1:0-1:7',
    );
    expect(await moduleRange(tier, 'e.py', utf8('def greet():\n    pass\n'))).toBe('1:0-3:0');
    // one service for all five, every tree released (never two live)
    expect([services.length, services[0]?.stats().liveHandles]).toEqual([1, 0]);
  });

  // round two (review 13): a CPG_GRAMMAR_DIR in the process's own environment changes nothing (only the
  // front door reads it, decision 100, and since BMO-154 unit 2 only for cpg doctor)
  it('ignores CPG_GRAMMAR_DIR in the process environment: no runtimeDir is the package anchor', async () => {
    vi.stubEnv('CPG_GRAMMAR_DIR', await tmp());
    try {
      const { tier } = real();
      expect(await moduleRange(tier, 'a.py', utf8('x = 1'))).toBe('1:0-1:5');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('an explicit runtimeDir holding the addon is used: provenance names the copy there', async () => {
    const dir = await tmp();
    await copyFile(BUILT_ADDON, join(dir, ADDON));
    const { tier, services } = real(dir);
    expect(await moduleRange(tier, 'a.py', utf8('x = 1\n'))).toBe('1:0-2:0');
    expect(services[0]?.provenance().map((p) => p.origin)).toEqual([join(dir, ADDON)]);
  });

  it('a runtimeDir without the addon, or a relative one, is runtime-unavailable, not a throw', async () => {
    const empty = await tmp();
    const missing = await real(empty).tier.run(walked('a.py', utf8('x')), utf8('x'));
    const relative = await real('dist').tier.run(walked('a.py', utf8('x')), utf8('x'));
    expect(missing.kind === 'failed' && [missing.code, missing.message]).toEqual([
      'runtime-unavailable',
      expect.stringContaining(join(empty, ADDON)),
    ]);
    expect(relative.kind === 'failed' && [relative.code, relative.message]).toEqual([
      'runtime-unavailable',
      expect.stringContaining('absolute'),
    ]);
  });
});

// U6a.3-3: one warning text for index() and the watch (decisions 100, 102), said once per group.
/** cpg doctor's parser remedy, as doctor.test.ts writes it (decision 199c). */
const REMEDY = 'reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only';

const failed = (
  path: string,
  language: string,
  code: string,
  message: string,
): CodeTierFailure => ({
  path: wp(path),
  language,
  code,
  message,
});

describe('failureWarnings (decisions 100, 102)', () => {
  it('one warning per (language, code) group, in first-failure order, naming its first failure', () => {
    const reported = new Set<string>();
    expect(
      failureWarnings(
        [
          failed('a.py', 'python', 'grammar-unavailable', 'm1'),
          failed('b.ts', 'typescript', 'grammar-unavailable', 'm2'),
          failed('c.py', 'python', 'grammar-unavailable', 'm3'),
          failed('d.py', 'python', 'truncated', 'm4'),
          failed('e.py', 'python', 'grammar-unavailable', 'm5'),
          // a key built by joining the two with a comma would merge these two groups
          failed('f', 'a,b', 'c', 'm6'),
          failed('g', 'a', 'b,c', 'm7'),
        ],
        reported,
      ),
    ).toEqual([
      // Decision 258.3: a load failure's warning names cpg doctor's remedy.
      `code tier: 3 python files at the FILE tier only (grammar-unavailable): a.py: m1; remedy: ${REMEDY}`,
      `code tier: 1 typescript file at the FILE tier only (grammar-unavailable): b.ts: m2; remedy: ${REMEDY}`,
      'code tier: 1 python file at the FILE tier only (truncated): d.py: m4',
      'code tier: 1 a,b file at the FILE tier only (c): f: m6',
      'code tier: 1 a file at the FILE tier only (b,c): g: m7',
    ]);
    expect(reported.size).toBe(5);
  });

  it('a group already in `reported` is not said again; a new one is, and joins it', () => {
    const reported = new Set<string>();
    failureWarnings([failed('a.py', 'python', 'truncated', 'm1')], reported);
    expect(
      failureWarnings(
        [
          failed('b.py', 'python', 'truncated', 'm2'),
          failed('c.py', 'python', 'read-failed', 'm3'),
          failed('d.py', 'python', 'read-failed', 'm4'),
        ],
        reported,
      ),
    ).toEqual(['code tier: 2 python files at the FILE tier only (read-failed): c.py: m3']);
    expect(failureWarnings([failed('e.py', 'python', 'read-failed', 'm5')], reported)).toEqual([]);
    expect([failureWarnings([], reported), reported.size]).toEqual([[], 2]);
  });
});

// Controller decisions 257, 258, 259 (sprint 89p): a covered file the code tier did not extract is an
// error replace-file (C-STORE INV-26); a parser that could not load says so with doctor's remedy.
describe('the parser load failures, error_reason and the error replace-file (decision 258)', () => {
  it('the five load-failure codes, exactly; every other code is a per-file failure', () => {
    const load = [
      'runtime-unavailable',
      'grammar-unavailable',
      'grammar-rejected',
      'abi-unreadable',
      'abi-out-of-range',
    ];
    const perFile = [
      'unsupported-language',
      'no-tree',
      'disposed',
      'truncated',
      'internal',
      'read-failed',
      'root-type-mismatch',
      'Runtime-unavailable',
      'runtime-unavailable ',
      '',
    ];
    expect(load.map((code) => isParserLoadFailure(code))).toEqual(load.map(() => true));
    expect(perFile.map((code) => isParserLoadFailure(code))).toEqual(perFile.map(() => false));
  });

  it('error_reason is the code and the message; a load failure adds the remedy cpg doctor names', () => {
    expect(PARSER_REMEDY).toBe(REMEDY);
    expect([
      errorReason('runtime-unavailable', 'cpg native parser on linux-x64: Cannot find module'),
      errorReason('abi-out-of-range', 'abi 16'),
      errorReason('no-tree', 'planted'),
      errorReason('read-failed', 'ENOENT: gone'),
    ]).toEqual([
      `runtime-unavailable: cpg native parser on linux-x64: Cannot find module; remedy: ${REMEDY}`,
      `abi-out-of-range: abi 16; remedy: ${REMEDY}`,
      'no-tree: planted',
      'read-failed: ENOENT: gone',
    ]);
  });

  it('the error replace-file is its FILE row alone, status error and the reason, fresh on every call', () => {
    const op = errorFileOp(wp('src/a.py'), 'r1', 4, 'no-tree: x', 'build-a');
    expect(op).toStrictEqual({
      kind: 'replace-file',
      file: 'src/a.py',
      seq: 4,
      revision_id: 'r1',
      build: 'build-a',
      nodes: [
        {
          label: 'FILE',
          key: 'src/a.py',
          properties: { status: 'error', error_reason: 'no-tree: x' },
        },
      ],
      edges: [],
    });
    const again: ReplaceFileOp = errorFileOp(wp('src/a.py'), 'r1', 4, 'no-tree: x', 'build-a');
    expect([
      again === op,
      again.nodes === op.nodes,
      again.nodes[0] === op.nodes[0],
      again.nodes[0]?.properties === op.nodes[0]?.properties,
      again.edges === op.edges,
    ]).toEqual([false, false, false, false, false]);
  });
});

// ── BMO-186 (controller decisions 347a, 347b, addition A): the build's grammar lines ──
// CodeTier.grammarLines is build-stamp's grammarLines over the code tier's ONE ParseService and
// the extractor's grammars. Expected lines from build-stamp's grammarLines doc, by hand.

const LOADED = (language: string): GrammarProvenance => ({
  language,
  packageName: `tree-sitter-${language}`,
  packageVersion: '0.23.6',
  wasmFile: 'cpg_parse.linux-x64-gnu.node',
  origin: '/install/cpg_parse.linux-x64-gnu.node',
  bytesSha256: 'ab'.repeat(32),
  abiVersion: 15,
  abiSupported: { minCompatible: 13, languageVersion: 15 },
});

describe('CodeTier.grammarLines (BMO-186)', () => {
  it('asks the one ParseService for the extractor grammars, making it when run has not; run then reuses it', async () => {
    const created: ParseServiceOptions[] = [];
    const asked: (readonly string[])[] = [];
    const service: ParseService = {
      ...fakeService(() => Promise.resolve({ ok: true, handle: fakeHandle('a.py').handle })),
      ensureReady: (ids) => {
        asked.push([...ids]);
        return Promise.resolve([
          { code: 'grammar-unavailable', language: 'tsx', message: 'no tsx' },
        ]);
      },
      provenance: () => [LOADED('python')],
    };
    const frozen = registry();
    const tier = createCodeTier({
      registry: frozen,
      extractor: fakeExtractor(() => ({ kind: 'ok', file: EXTRACTED('a.py') }), ['python', 'tsx']),
      createParseService: (options) => {
        created.push(options);
        return service;
      },
      runtimeDir: '/install/apps/vscode/dist/grammars',
    });
    expect(await tier.grammarLines()).toEqual([
      `grammar python tree-sitter-python 0.23.6 cpg_parse.linux-x64-gnu.node ${'ab'.repeat(32)}`,
      'grammar tsx unavailable grammar-unavailable',
    ]);
    expect(asked).toEqual([['python', 'tsx']]);
    // Round two (review B4): the one service, made with run's own options (runtimeDir included).
    expect(created).toEqual([
      { registry: frozen, runtimeDir: '/install/apps/vscode/dist/grammars' },
    ]);
    await tier.run(walked('a.py', utf8('a')), utf8('a'));
    expect(created).toHaveLength(1);
    // Asked again: the service is asked again (a parser that loads later moves the stamp).
    await tier.grammarLines();
    expect(asked).toHaveLength(2);
    expect(created).toHaveLength(1);
  });

  it('a rejection from the service passes through', async () => {
    const tier = createCodeTier({
      registry: registry(),
      extractor: fakeExtractor(() => ({ kind: 'ok', file: EXTRACTED('a.py') })),
      createParseService: () => ({
        ...fakeService(() => Promise.reject(new Error('unused'))),
        ensureReady: () => Promise.reject(new Error('the addon threw')),
      }),
    });
    await expect(tier.grammarLines()).rejects.toThrow('the addon threw');
  });

  it('on the real parse service: one full line per covered language, the addon bytes hashed', async () => {
    const tier = createCodeTier({
      registry: registry(),
      extractor: createExtractor(),
      createParseService,
    });
    const lines = await tier.grammarLines();
    expect(lines).toHaveLength(createExtractor().grammars.length);
    for (const [i, language] of createExtractor().grammars.entries()) {
      expect(lines[i]).toMatch(
        new RegExp(`^grammar ${language} \\S+ \\S+ cpg_parse\\.[a-z0-9-]+\\.node [0-9a-f]{64}$`),
      );
    }
    expect(new Set(lines.map((line) => line.split(' ').at(-1))).size).toBe(1);
  });
});
