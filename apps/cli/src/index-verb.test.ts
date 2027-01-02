// `cpg index --dry-run`, from BMO-79 ("over a tmp workspace with a.ts and b.py reports filesIndexed 2
// with no store") and C-CLI: --dry-run passes session:null and never connects; the workspace root is
// --workspace, then the positional, then CPG_WORKSPACE, then cwd; one JSON document on stdout (I-8);
// diagnostics on stderr (I-10); stdout never depends on isTty (I-9); interrupted exits 130 (I-27).
// U2c.2 (BMO-41): `cpg index` without --dry-run writes the memory store consumer; run builds the
// engine through RunOptions.createEngine once the config resolves (owner decision 5a), and refuses a
// switched-on consumer that is not built yet (vscode: the extension's own), naming its source.
// U5.2.1: consumers.store falkor is built: the engine gets the store settings and opens FalkorDB.
// Controller decision 165a (sprint 62, BMO-149): as verify and analyze do (decision 161g), a root that
// is not a directory is a workspace error, exit 1, `cpg: workspace root is not a directory: <root>`,
// nothing on stdout and no engine built, after every usage and not-built refusal; with and without
// --dry-run.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CpgEngine,
  EngineConfig,
  EngineSession,
  IndexReport,
  IndexRequest,
  StoreTarget,
} from '@cpg/engine';
import { createEngine, EngineError } from '@cpg/engine';
import { isWorkspacePath, type WorkspacePath } from '@cpg/model';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { captureIo } from './io';
import { EXIT, run } from './run';

function wsPath(value: string): WorkspacePath {
  if (!isWorkspacePath(value)) throw new Error(`not a workspace path: ${value}`);
  return value;
}

const manifest = { bin: 'cpg', version: '9.8.7' };
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** A real directory bounded by .git (no stray cpg.config.yaml above tmpdir is read), with `dirs`. */
function realRoot(prefix: string, dirs: readonly string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, '.git'));
  for (const dir of dirs) mkdirSync(join(root, dir), { recursive: true });
  return root;
}
// Decision 165a: index refuses a root that is not a directory, so the fake-engine cases hand it real
// ones where they once passed '/w', '/cwd' and the like: W, and CWD with the directories the
// root-precedence rows name.
const W = realRoot('cpg-cli-index-w-');
const CWD = realRoot('cpg-cli-index-cwd-', ['flag', 'pos', 'env', 'sub/dir', 'w', 'e']);
const under = (...parts: string[]): string => join(CWD, ...parts);
afterAll(() => {
  for (const dir of [W, CWD]) rmSync(dir, { recursive: true, force: true });
});

const REPORT: IndexReport = {
  root: '/w',
  walk: {
    filesSeen: 3,
    filesIndexed: 2,
    filesExcluded: 0,
    filesUnsupported: 1,
    filesTooLarge: 0,
    filesFailed: 0,
  },
  files: [],
  nodesWritten: 4,
  edgesWritten: 3,
  durationMs: 12.4,
  dryRun: true,
  interrupted: false,
  warnings: ['w1', 'w2'],
  target: null,
  consumers: [],
  // BMO-160 1a R3: IndexReport.python is always present; no Python target here.
  python: {
    targets: [],
    newerSyntax: [],
    floorUnknown: [],
    validity: { state: 'off', releases: [] },
  },
  unreadable: [],
};

function fakeEngine(report: IndexReport = REPORT) {
  const requests: IndexRequest[] = [];
  const signals: AbortSignal[] = [];
  const opened: {
    target: StoreTarget;
    readOnly: boolean;
    opts: Parameters<CpgEngine['connect']>[1];
    session: EngineSession;
  }[] = [];
  const log: string[] = [];
  let connects = 0;
  const engine: CpgEngine = {
    identity: { name: 'fake', version: '0', languages: [] },
    connect: (target, opts) => {
      connects++;
      log.push('connect');
      const session: EngineSession = {
        target,
        close: () => Promise.resolve(void log.push('close')),
      };
      opened.push({ target, readOnly: opts.readOnly, opts, session });
      return Promise.resolve(session);
    },
    index: (req, onProgress, signal) => {
      log.push('index');
      requests.push(req);
      signals.push(signal);
      onProgress({ phase: 'walked', filesTotal: 3 });
      return Promise.resolve(report);
    },
    verify: () => Promise.reject(new Error('fakeEngine.verify is not driven by these tests')),
    inspect: () => Promise.reject(new Error('fakeEngine.inspect is not driven by these tests')),
    watch: () => Promise.reject(new Error('fakeEngine.watch is not driven by these tests')),
    read: () => Promise.reject(new Error('fakeEngine.read is not driven by these tests')),
    doctor: () => Promise.reject(new Error('fakeEngine.doctor is not driven by these tests')),
    schema: () => {
      throw new Error('fakeEngine.schema is not driven by these tests');
    },
  };
  return { engine, requests, signals, opened, log, connects: () => connects };
}

async function cli(
  argv: string[],
  engine: CpgEngine | ((config: EngineConfig) => CpgEngine),
  o: {
    isTty?: boolean;
    env?: Record<string, string>;
    cwd?: string;
    signal?: AbortSignal;
    configs?: EngineConfig[];
  } = {},
) {
  const base = captureIo({ isTty: o.isTty ?? false, ...(o.env && { env: o.env }) });
  // io.status is recorded on its own, so progress written with io.err cannot pass for it.
  const statuses: string[] = [];
  const io = { ...base, status: (line: string) => void statuses.push(line) };
  const code = await run(argv, io, {
    manifest,
    createEngine: (config) => {
      o.configs?.push(config);
      return typeof engine === 'function' ? engine(config) : engine;
    },
    ...(o.cwd !== undefined && { cwd: o.cwd }),
    ...(o.signal && { signal: o.signal }),
  });
  return { code, stdout: base.stdout, stderr: base.stderr, statuses };
}

describe('cpg index --dry-run with the real engine (BMO-79)', () => {
  it('a.ts and b.py: one cpg.index.report document, filesIndexed 2, no store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-cli-index-'));
    roots.push(root);
    // .git bounds the config search (U2c.1): a stray cpg.config.yaml above tmpdir is never read.
    await mkdir(join(root, '.git'));
    const files = { 'a.ts': 'export const a = 1;\n', 'b.py': 'b = 2\n' };
    for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
    const r = await cli(['index', '--dry-run', '--format', 'json', root], createEngine);

    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout).toHaveLength(1);
    const doc: unknown = JSON.parse(r.stdout[0] ?? '');
    expect(doc).toMatchObject({
      v: 1,
      kind: 'cpg.index.report',
      tool: 'cpg@9.8.7',
      producedAt: new Date(0).toISOString(),
      body: {
        root,
        walk: { filesSeen: 2, filesIndexed: 2 },
        files: [
          { path: 'a.ts', revision_id: sha(files['a.ts']) },
          { path: 'b.py', revision_id: sha(files['b.py']) },
        ],
        dryRun: true,
        target: null,
        consumers: [],
      },
    });
  });
});

describe('cpg index --dry-run wiring', () => {
  it('passes session null and resumeFrom null, and never connects', async () => {
    const f = fakeEngine();
    const r = await cli(['index', '--dry-run', W], f.engine);
    expect(r.code).toBe(EXIT.OK);
    expect(f.connects()).toBe(0);
    // The whole CpgConfigInput (provenance dropped) is pinned in config-verb.test.ts (U2c.1).
    expect(f.requests).toEqual([
      { config: expect.objectContaining({ root: W }), session: null, resumeFrom: null },
    ]);
  });

  // Round two (L2d, controller decision 256; found in self-review): --dry-run builds its engine without
  // engineConfigOf, yet still extracts every file, so it gets the resolved tier set, not only the
  // default one: its report counts what an index with the same configuration would write.
  it('a file turning the statement tier off: the engine gets tiers cfg false', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cpg-cli-index-'));
    roots.push(root);
    await mkdir(join(root, '.git'));
    await writeFile(join(root, 'cpg.config.yaml'), 'version: 1\ntiers:\n  cfg: false\n');
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--dry-run', root], fakeEngine().engine, { configs });
    expect(r.code).toBe(EXIT.OK);
    expect(configs).toEqual([
      {
        version: '9.8.7',
        consumers: { inspect: false, store: 'memory', vscode: false },
        tiers: { cfg: false },
      },
    ]);
  });

  it("hands the engine run()'s own signal", async () => {
    const f = fakeEngine();
    const controller = new AbortController();
    await cli(['index', '--dry-run', W], f.engine, { signal: controller.signal });
    expect(f.signals).toHaveLength(1);
    expect(f.signals[0]).toBe(controller.signal);
  });

  it.each([
    [
      '--workspace wins',
      ['--workspace', under('flag'), under('pos')],
      { CPG_WORKSPACE: under('env') },
      under('flag'),
    ],
    ['then the positional', [under('pos')], { CPG_WORKSPACE: under('env') }, under('pos')],
    ['then CPG_WORKSPACE', [], { CPG_WORKSPACE: under('env') }, under('env')],
    ['then cwd', [], {}, CWD],
    ['a relative root resolves against cwd', ['sub/dir'], {}, under('sub', 'dir')],
    ['a relative --workspace resolves against cwd', ['--workspace', 'w'], {}, under('w')],
    ['a relative CPG_WORKSPACE resolves against cwd', [], { CPG_WORKSPACE: 'e' }, under('e')],
  ])('workspace root: %s', async (_name, args, env, root) => {
    const f = fakeEngine();
    await cli(['index', '--dry-run', ...args], f.engine, { env, cwd: CWD });
    expect(f.requests.map((q) => q.config.root)).toEqual([root]);
  });

  it('no root from any source is a usage error, and the engine is never called', async () => {
    const f = fakeEngine();
    const r = await cli(['index', '--dry-run'], f.engine);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toMatch(/no workspace root/);
    expect(f.requests).toEqual([]);
  });

  it('text format: the summary on stdout; warnings and the timing line with consumers on stderr', async () => {
    const r = await cli(['index', '--dry-run', W], fakeEngine().engine);
    expect(r.stdout).toEqual([
      'root /w',
      'files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'node writes=4 edge writes=3 dryRun=true',
    ]);
    expect(r.stderr).toEqual([
      'cpg: warning: w1',
      'cpg: warning: w2',
      'cpg: indexed in 12 ms; consumers: none',
    ]);
  });

  // L5f (decision 328b; R8): after the written line, one `damaged <path> <syntaxError>` line per
  // IndexedFile with a syntaxError, in report.files order; the JSON carries syntaxError as is.
  const DAMAGED: IndexReport = {
    ...REPORT,
    files: [
      {
        path: wsPath('src/a.py'),
        revision_id: sha('a'),
        nodes: 2,
        edges: 3,
        syntaxError: '3:4 error',
      },
      { path: wsPath('src/b.py'), revision_id: sha('b'), nodes: 1, edges: 1 },
      {
        path: wsPath('src/c.ts'),
        revision_id: sha('c'),
        nodes: 1,
        edges: 2,
        syntaxError: '1:7 missing-token',
      },
    ],
  };

  it('text format: a damaged line per file with a syntaxError, in report order, after the written line (L5f)', async () => {
    const r = await cli(['index', '--dry-run', W], fakeEngine(DAMAGED).engine);
    expect(r.stdout).toEqual([
      'root /w',
      'files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'node writes=4 edge writes=3 dryRun=true',
      'damaged src/a.py 3:4 error',
      'damaged src/c.ts 1:7 missing-token',
    ]);
  });

  it('text format: damaged lines follow report.files order, not path order, right after written, before the stderr lines (L5f)', async () => {
    // Round two (review): c.ts comes before a.py in report.files, so a sort by path cannot pass; the
    // report has warnings and consumers, so the stderr lines exist and the merged order is pinned.
    const report: IndexReport = {
      ...REPORT,
      dryRun: false,
      consumers: ['memory'],
      warnings: ['w1'],
      files: [
        {
          path: wsPath('src/c.ts'),
          revision_id: sha('c'),
          nodes: 1,
          edges: 2,
          syntaxError: '2:17 missing-token',
        },
        { path: wsPath('src/b.py'), revision_id: sha('b'), nodes: 1, edges: 1 },
        {
          path: wsPath('src/a.py'),
          revision_id: sha('a'),
          nodes: 2,
          edges: 3,
          syntaxError: '1:0 error',
        },
      ],
    };
    const base = captureIo({ isTty: false });
    const merged: string[] = [];
    const io = {
      ...base,
      out: (line: string) => {
        merged.push(`out ${line}`);
        base.out(line);
      },
      err: (line: string) => {
        merged.push(`err ${line}`);
        base.err(line);
      },
    };
    const code = await run(['index', '--dry-run', W], io, {
      manifest,
      createEngine: () => fakeEngine(report).engine,
    });
    expect(code).toBe(EXIT.OK);
    expect(merged).toEqual([
      'out root /w',
      'out files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'out node writes=4 edge writes=3 dryRun=false',
      'out damaged src/c.ts 2:17 missing-token',
      'out damaged src/a.py 1:0 error',
      'err cpg: warning: w1',
      'err cpg: indexed in 12 ms; consumers: memory',
    ]);
  });

  // D2 (controller decision 346e Q2): a `misread` syntaxError is a damaged line like any other kind.
  it('text format: a misread syntaxError is a damaged line (D2)', async () => {
    const report: IndexReport = {
      ...REPORT,
      files: [
        {
          path: wsPath('src/m.ts'),
          revision_id: sha('m'),
          nodes: 2,
          edges: 3,
          syntaxError: '2:22 misread',
        },
      ],
    };
    const r = await cli(['index', '--dry-run', W], fakeEngine(report).engine);
    expect(r.stdout.filter((line) => line.startsWith('damaged '))).toEqual([
      'damaged src/m.ts 2:22 misread',
    ]);
  });

  it('json format: the report carries each IndexedFile.syntaxError as the report holds it (L5f)', async () => {
    // A guard: the JSON body is the report, so it must not drop or rename the field.
    const r = await cli(['index', '--dry-run', '--format', 'json', W], fakeEngine(DAMAGED).engine);
    const parsed: unknown = JSON.parse(r.stdout[0] ?? '{}');
    expect(parsed).toMatchObject({
      body: {
        files: [
          { path: 'src/a.py', syntaxError: '3:4 error' },
          { path: 'src/b.py' },
          { path: 'src/c.ts', syntaxError: '1:7 missing-token' },
        ],
      },
    });
    expect(parsed).not.toHaveProperty('body.files.1.syntaxError');
  });

  // BMO-176 (controller decision 340, C2 Q3; C-CLI amendment): one line per IndexedFile, in
  // report.files order: `damaged <path> <syntaxError>`, or `failed <path> <errorReason>`.
  const FAILED: IndexReport = {
    ...REPORT,
    files: [
      {
        path: wsPath('src/d.tsx'),
        revision_id: sha('d'),
        nodes: 0,
        edges: 0,
        errorReason: 'timeout: the tsx parse passed its 1000 ms budget',
      },
      { path: wsPath('src/b.py'), revision_id: sha('b'), nodes: 1, edges: 1 },
      {
        path: wsPath('src/a.py'),
        revision_id: sha('a'),
        nodes: 2,
        edges: 3,
        syntaxError: '3:4 error',
      },
      {
        path: wsPath('src/c.py'),
        revision_id: sha('c'),
        nodes: 0,
        edges: 0,
        errorReason: 'no-tree: planted',
      },
    ],
  };

  it('text format: a failed line per file with an errorReason, among the damaged lines in report.files order (BMO-176)', async () => {
    const r = await cli(['index', '--dry-run', W], fakeEngine(FAILED).engine);
    expect(r.stdout).toEqual([
      'root /w',
      'files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'node writes=4 edge writes=3 dryRun=true',
      'failed src/d.tsx timeout: the tsx parse passed its 1000 ms budget',
      'damaged src/a.py 3:4 error',
      'failed src/c.py no-tree: planted',
    ]);
  });

  // BMO-188 (controller decisions 348b, 348c): after the damaged and failed lines, one
  // `unreadable <file|directory> <path> <reason>` line per report.unreadable entry, in report order
  // (the engine sorts it; the CLI never does).
  it('text format: an unreadable line per unreadable path, in report order, after the failed lines (BMO-188)', async () => {
    const report: IndexReport = {
      ...FAILED,
      // A python line too: the unreadable lines come before it, right after the failed lines.
      python: {
        targets: [{ source: 'default', releases: ['3.12'], note: null, files: 1 }],
        newerSyntax: [],
        floorUnknown: [],
        validity: { state: 'off', releases: [] },
      },
      unreadable: [
        {
          path: wsPath('zeta'),
          entry: 'directory',
          reason: "EACCES: permission denied, scandir 'zeta'",
        },
        { path: wsPath('a.py'), entry: 'file', reason: 'EIO: bad sector' },
      ],
    };
    const r = await cli(['index', '--dry-run', W], fakeEngine(report).engine);
    expect(r.stdout.slice(3)).toEqual([
      'failed src/d.tsx timeout: the tsx parse passed its 1000 ms budget',
      'damaged src/a.py 3:4 error',
      'failed src/c.py no-tree: planted',
      "unreadable directory zeta EACCES: permission denied, scandir 'zeta'",
      'unreadable file a.py EIO: bad sector',
      'python default 3.12 files=1',
    ]);
  });

  it('json format: the report carries each IndexedFile.errorReason as the report holds it (BMO-176)', async () => {
    const r = await cli(['index', '--dry-run', '--format', 'json', W], fakeEngine(FAILED).engine);
    const parsed: unknown = JSON.parse(r.stdout[0] ?? '{}');
    expect(parsed).toMatchObject({
      body: {
        files: [
          { path: 'src/d.tsx', errorReason: 'timeout: the tsx parse passed its 1000 ms budget' },
          { path: 'src/b.py' },
          { path: 'src/a.py', syntaxError: '3:4 error' },
          { path: 'src/c.py', errorReason: 'no-tree: planted' },
        ],
      },
    });
    expect(parsed).not.toHaveProperty('body.files.1.errorReason');
  });

  it('the timing line names the consumer set when there is one', async () => {
    const report = { ...REPORT, dryRun: false, consumers: ['memory', 'falkor'], warnings: [] };
    const r = await cli(['index', '--dry-run', W], fakeEngine(report).engine);
    expect(r.stderr).toEqual(['cpg: indexed in 12 ms; consumers: memory, falkor']);
  });

  it('json format: exactly the report as the body of one document', async () => {
    const r = await cli(['index', '--dry-run', '--format', 'json', W], fakeEngine().engine);
    expect(r.stdout.map((l) => JSON.parse(l) as unknown)).toEqual([
      {
        v: 1,
        kind: 'cpg.index.report',
        tool: 'cpg@9.8.7',
        producedAt: '1970-01-01T00:00:00.000Z',
        body: REPORT,
      },
    ]);
  });

  it.each([[['--format', 'text']], [['--format', 'json']], [[]]])(
    '%j: stdout identical with isTty true and false (I-9)',
    async (format) => {
      const argv = ['index', '--dry-run', ...format, W];
      const tty = await cli(argv, fakeEngine().engine, { isTty: true });
      const pipe = await cli(argv, fakeEngine().engine, { isTty: false });
      expect([tty.code, pipe.code]).toEqual([EXIT.OK, EXIT.OK]);
      expect(tty.stdout.length).toBeGreaterThan(0);
      expect(tty.stdout).toEqual(pipe.stdout);
    },
  );

  it('progress goes to the status line on a TTY, and --quiet silences it', async () => {
    const loud = await cli(['index', '--dry-run', W], fakeEngine().engine, { isTty: true });
    expect(loud.statuses.filter((l) => /walked/.test(l))).toHaveLength(1);
    expect(loud.stderr.filter((l) => /walked/.test(l))).toEqual([]);
    const quiet = await cli(['index', '--dry-run', '--quiet', W], fakeEngine().engine, {
      isTty: true,
    });
    expect(quiet.statuses).toEqual([]);
    expect(quiet.stderr.filter((l) => /walked/.test(l))).toEqual([]);
  });

  it('an interrupted report is still printed, and exits 130 (I-27)', async () => {
    const report = { ...REPORT, interrupted: true };
    const r = await cli(['index', '--dry-run', '--format', 'json', W], fakeEngine(report).engine);
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(r.stdout.map((l) => JSON.parse(l) as unknown)).toMatchObject([{ body: report }]);

    const text = await cli(['index', '--dry-run', W], fakeEngine(report).engine);
    expect(text.code).toBe(EXIT.INTERRUPTED);
    expect(text.stdout[0]).toBe('root /w');
    expect(text.stdout).toHaveLength(3);
  });
});

/** A workspace with a.ts and b.py; `config` is its cpg.config.yaml, when given. */
async function workspace(config?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-cli-index-'));
  roots.push(root);
  // .git bounds the config search (U2c.1): a stray cpg.config.yaml above tmpdir is never read.
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'a.ts'), 'export const a = 1;\n');
  // U6a.2-3: a comment only, so b.py's code tier stays one MODULE (Pass A would add a MEMBER)
  await writeFile(join(root, 'b.py'), '# b = 2\n');
  if (config !== undefined) await writeFile(join(root, 'cpg.config.yaml'), config);
  return root;
}

/**
 * Sprint 84 (controller ruling): TS now extracts, so where a test's a.ts was only "a file", its stand-in
 * is a plain a.txt: a FILE with no language, counted unsupported, with no code tier and no warning.
 */
async function plainWorkspace(): Promise<string> {
  const root = await workspace();
  await rename(join(root, 'a.ts'), join(root, 'a.txt'));
  return root;
}

const HEADLESS = { inspect: false, store: 'memory', vscode: false };

// Controller decision 257 (b) (sprint 89p; C-CLI and C-PARSE amendments): a parser that cannot load
// is a warning-bearing index. cpg index exits 0 (3 is verify's, doctor's and analyze's), with the
// warning, cpg doctor's remedy at its end, on stderr in both formats and in --format json's
// body.warnings. An empty runtimeDir is a folder with no addon: nothing on disk moves. The loader's
// message runs over several lines (its require stack), so the pattern spans them.
const NO_ADDON_WARNING =
  /^code tier: 1 python file at the FILE tier only \(runtime-unavailable\): b\.py: [\s\S]+; remedy: reinstall cpg: its native parser ships for linux-x64 and darwin-arm64 only$/;

describe('cpg index with a parser that cannot load (decision 257)', () => {
  it('exits 0 and says it: the warning with the remedy on stderr, and in json body.warnings', async () => {
    const root = await plainWorkspace();
    const empty = await mkdtemp(join(tmpdir(), 'cpg-cli-no-addon-'));
    roots.push(empty);
    const noAddon = (config: EngineConfig): CpgEngine =>
      createEngine({ ...config, runtimeDir: empty });

    const text = await cli(['index', root], noAddon);
    expect(text.code).toBe(EXIT.OK);
    const said = text.stderr.filter((line) => line.startsWith('cpg: warning: '));
    expect(said).toHaveLength(1);
    expect(said[0]?.slice('cpg: warning: '.length)).toMatch(NO_ADDON_WARNING);

    const json = await cli(['index', '--format', 'json', root], noAddon);
    expect(json.code).toBe(EXIT.OK);
    expect(JSON.parse(json.stdout[0] ?? '')).toMatchObject({
      body: { warnings: [expect.stringMatching(NO_ADDON_WARNING)] },
    });
    expect(json.stderr.filter((line) => line.startsWith('cpg: warning: '))).toEqual(said);
  });
});

const failingPass = (config: EngineConfig): CpgEngine =>
  createEngine(config, {
    createResolvers: () => {
      throw new Error('no chain');
    },
  });

// Loop 13 decision 560 (C-CLI): the graph says which files a failed pass left, the exit code does not.
describe('cpg index with a resolve pass that fails (loop 13 decision 560)', () => {
  it('exits 0, with the warning on stderr', async () => {
    const root = await plainWorkspace();
    const text = await cli(['index', root], failingPass);
    expect(text.code).toBe(EXIT.OK);
    expect(text.stderr).toContain('cpg: warning: resolve pass failed: no chain');
  });
});

describe('cpg index without --dry-run: the memory store consumer (U2c.2)', () => {
  it('the real engine writes its memory store: one document, consumers [memory], target null', async () => {
    // Sprint 84 (controller ruling): a.txt in place of a.ts, so a.ts's replace-file is not written and
    // the counts stay the filesystem tier's and b.py's; a.txt is seen but unsupported, not indexed.
    const root = await plainWorkspace();
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--format', 'json', root], createEngine, { configs });

    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout).toHaveLength(1);
    expect(JSON.parse(r.stdout[0] ?? '')).toMatchObject({
      kind: 'cpg.index.report',
      body: {
        root,
        walk: { filesSeen: 2, filesIndexed: 1, filesUnsupported: 1 },
        // the root DIRECTORY and two FILEs, two HAS_ENTRY; then b.py's replace-file (U6a.3-2): its
        // MODULE, module SYMBOL and FILE rows, DEFINES and SOURCE_FILE
        nodesWritten: 6,
        edgesWritten: 4,
        dryRun: false,
        interrupted: false,
        target: null,
        consumers: ['memory'],
      },
    });
    expect(r.stderr.at(-1)).toMatch(/^cpg: indexed in \d+ ms; consumers: memory$/);
    expect(configs).toEqual([{ version: '9.8.7', consumers: HEADLESS, tiers: { cfg: true } }]);
  });

  it('text format says dryRun=false', async () => {
    // Sprint 84 (controller ruling): a.txt in place of a.ts: indexed 2 -> 1, unsupported 0 -> 1.
    const root = await plainWorkspace();
    const r = await cli(['index', root], createEngine);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout).toEqual([
      `root ${root}`,
      'files seen=2 indexed=1 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'node writes=6 edge writes=4 dryRun=false',
      'python default 3.11-3.15 files=1',
    ]);
  });

  it('connects ONE write session to the resolved target, indexes through it, then closes it', async () => {
    const f = fakeEngine({ ...REPORT, dryRun: false });
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--host', 'h', '--port', '7000', '--graph', 'g', W], f.engine, {
      configs,
    });
    expect(r.code).toBe(EXIT.OK);
    expect(f.log).toEqual(['connect', 'index', 'close']);
    expect(f.opened).toHaveLength(1);
    expect(f.opened[0]).toMatchObject({
      target: { host: 'h', port: 7000, graph: 'g' },
      readOnly: false,
    });
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]?.session).toBe(f.opened[0]?.session);
    expect(f.requests[0]?.resumeFrom).toBeNull();
    // Sprint 15D: an index may download the tool it lacks.
    expect(f.requests[0]?.download).not.toBe(false);
    expect(configs).toEqual([{ version: '9.8.7', consumers: HEADLESS, tiers: { cfg: true } }]);
  });

  it('the engine is built with the resolved switches: flags over the file, per switch', async () => {
    const root = await workspace('version: 1\nconsumers: { store: falkor, vscode: false }\n');
    const configs: EngineConfig[] = [];
    // --dry-run reaches no consumer, so switches that are not built yet do not stop it. U2b.1 part
    // 3b: --inspect left out, since --dry-run refuses it (inspect-verb.test.ts).
    const r = await cli(['index', '--dry-run', '--store', 'memory', root], createEngine, {
      configs,
    });
    expect(r.code).toBe(EXIT.OK);
    expect(configs).toEqual([{ version: '9.8.7', consumers: HEADLESS, tiers: { cfg: true } }]);
  });

  it('--dry-run under switches that are not built still runs, and reaches no consumer', async () => {
    const root = await workspace('version: 1\nconsumers: { vscode: true }\n');
    const r = await cli(
      ['index', '--dry-run', '--store', 'falkor', '--format', 'json', root],
      createEngine,
    );
    expect(r.code).toBe(EXIT.OK);
    expect(JSON.parse(r.stdout[0] ?? '')).toMatchObject({ body: { dryRun: true, consumers: [] } });
  });

  // U5.2.1: falkor is built, so it runs with the store settings beside its switches.
  it.each([
    ['--store falkor', ['--store', 'falkor'], undefined],
    ['a file with store: falkor', [], 'version: 1\nconsumers: { store: falkor }\n'],
  ] as const)(
    '%s: the engine is built with the falkor switch and the store settings, and connects',
    async (_name, flags, config) => {
      const root = await workspace(config);
      const f = fakeEngine();
      const configs: EngineConfig[] = [];
      const r = await cli(['index', ...flags, root], f.engine, { configs });
      expect(r.code).toBe(EXIT.OK);
      expect(configs).toEqual([
        {
          version: '9.8.7',
          tiers: { cfg: true },
          consumers: { ...HEADLESS, store: 'falkor' },
          store: { mode: 'remote', queryTimeoutMs: 30000, maxRowsPerFile: 400000 },
        },
      ]);
      expect(f.opened.map((o) => [o.target, o.readOnly])).toEqual([
        [{ host: '127.0.0.1', port: 6382, graph: 'cpg' }, false],
      ]);
    },
  );

  it('an EngineError from index is its CliError: engine-timeout exits 1 with its message', async () => {
    const root = await workspace();
    const f = fakeEngine();
    const failing: CpgEngine = {
      ...f.engine,
      index: () =>
        Promise.reject(
          new EngineError({
            kind: 'engine-timeout',
            budgetMs: 10,
            elapsedMs: 11,
            message: 'the query ran past its 10 ms budget',
          }),
        ),
    };
    const r = await cli(['index', '--store', 'falkor', root], failing);
    expect([r.code, r.stdout, r.stderr]).toEqual([
      EXIT.FAILED,
      [],
      ['cpg: the query ran past its 10 ms budget'],
    ]);
    expect(f.log).toEqual(['connect', 'close']);
  });

  it.each([
    [
      'a file with vscode: true',
      [],
      'version: 1\nconsumers: { vscode: true }\n',
      [
        'consumers.vscode true',
        'cpg.config.yaml',
        'the VS Code extension turns this on itself; nothing in the CLI does',
      ],
    ],
  ] as const)(
    '%s: exit 2 "not built yet", naming the switch and its source; no engine, no connect',
    async (_name, flags, config, names) => {
      const root = await workspace(config);
      const f = fakeEngine();
      const configs: EngineConfig[] = [];
      const r = await cli(['index', ...flags, root], f.engine, { configs });
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.stdout).toEqual([]);
      const err = r.stderr.join('\n');
      expect(err).toContain('not built yet');
      for (const name of names) expect(err).toContain(name);
      expect(configs).toEqual([]);
      expect(f.connects()).toBe(0);
    },
  );

  // Decision 25: the panel is the extension's own, so the refusal says who turns the switch on and
  // no longer says the panel is unbuilt (exit code 2 and the provenance stay).
  it('a file with vscode: true: the refusal names the extension, not the panel or a unit', async () => {
    const root = await workspace('version: 1\nconsumers: { vscode: true }\n');
    const r = await cli(['index', root], fakeEngine().engine);
    expect(r.code).toBe(EXIT.USAGE);
    // Round two (review d): the whole line, so no random temp suffix can match a fragment.
    expect(r.stderr).toEqual([
      `cpg: not built yet: consumers.vscode true from file ${join(root, 'cpg.config.yaml')} (the VS Code extension turns this on itself; nothing in the CLI does)`,
    ]);
  });

  it('only the switch that is not built is named: --store falkor beside vscode: true names vscode alone', async () => {
    const root = await workspace('version: 1\nconsumers: { vscode: true }\n');
    const r = await cli(['index', '--store', 'falkor', root], fakeEngine().engine);
    expect(r.code).toBe(EXIT.USAGE);
    const err = r.stderr.join('\n');
    expect(err).toContain('consumers.vscode');
    expect(err).toContain(join(root, 'cpg.config.yaml'));
    expect(err).not.toContain('consumers.store');
  });

  // U2b.1 part 3b: the inspector is built, so --inspect is never on the not-built list (stop-list
  // 44, the CLI copy); the switch that is not built still stops the run before any engine.
  it('--inspect beside a switch that is not built: only that switch is named', async () => {
    const root = await workspace('version: 1\nconsumers: { vscode: true }\n');
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--inspect', root], fakeEngine().engine, { configs });
    expect(r.code).toBe(EXIT.USAGE);
    const err = r.stderr.join('\n');
    expect(err).toContain('consumers.vscode');
    expect(err).toContain(join(root, 'cpg.config.yaml'));
    expect(err).not.toContain('consumers.inspect');
    expect(configs).toEqual([]);
  });

  it('--store with a value outside memory|falkor is a usage error before any engine (I-12)', async () => {
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--store', 'redis', '/w'], fakeEngine().engine, { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stderr.join('\n')).toContain('--store must be one of memory, falkor');
    expect(configs).toEqual([]);
  });

  it('a failed connect exits 1 and names the endpoint', async () => {
    const f = fakeEngine();
    const failing: CpgEngine = {
      ...f.engine,
      connect: () => Promise.reject(new Error('ECONNREFUSED')),
    };
    const r = await cli(['index', W], failing);
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stderr.join('\n')).toContain('127.0.0.1:6382/cpg');
    expect(f.requests).toEqual([]);
  });
});

// Loop 15 decision 712 (sprint 15D): --rebuild did nothing and said nothing. Its text is "drop and recreate
// the graph key".
describe('cpg index --rebuild', () => {
  it('with the falkor store: the write session is asked to rebuild, once, and stderr says what was dropped', async () => {
    const f = fakeEngine({ ...REPORT, dryRun: false });
    const argv = ['index', '--rebuild', '--store', 'falkor', '--port', '7000', '--graph', 'g', W];
    const r = await cli(argv, f.engine);
    expect(r.code).toBe(EXIT.OK);
    expect(f.log).toEqual(['connect', 'index', 'close']);
    expect(f.opened.map(({ opts }) => opts)).toEqual([{ readOnly: false, rebuild: true }]);
    expect(r.stderr.filter((line) => line.includes('recreated'))).toEqual([DROPPED]);
    expect(r.stdout.join('\n')).not.toContain('recreated');
  });

  // The old graph is gone however the index ends, so the user is told before it begins.
  const DROPPED = 'cpg: dropped and recreated the graph g at 127.0.0.1:7000';
  const argv = ['index', '--rebuild', '--store', 'falkor', '--port', '7000', '--graph', 'g', W];
  it.each<[string, Partial<CpgEngine>, number, string[]]>([
    [
      'fails',
      {
        index: () =>
          Promise.reject(new EngineError({ kind: 'engine-rejected', message: 'disk full' })),
      },
      EXIT.FAILED,
      [DROPPED],
    ],
    [
      'is interrupted',
      { index: () => Promise.resolve({ ...REPORT, interrupted: true }) },
      EXIT.INTERRUPTED,
      [DROPPED],
    ],
    [
      'never begins, for the server is down',
      {
        connect: () =>
          Promise.reject(
            new EngineError({
              kind: 'engine-unavailable',
              endpoint: '127.0.0.1:7000',
              message: 'cannot reach FalkorDB',
            }),
          ),
      },
      EXIT.FAILED,
      [],
    ],
  ])('an index that %s: stderr says of the drop what is true', async (_how, over, code, told) => {
    const r = await cli(argv, { ...fakeEngine().engine, ...over });
    expect(r.code).toBe(code);
    expect(r.stderr.filter((line) => line.includes('recreated'))).toEqual(told);
  });

  it('the falkor store of a config file will do', async () => {
    const root = await workspace('version: 1\nconsumers: { store: falkor }\n');
    const f = fakeEngine();
    expect((await cli(['index', '--rebuild', root], f.engine)).code).toBe(EXIT.OK);
    expect(f.opened.map(({ opts }) => opts.rebuild)).toEqual([true]);
  });

  it('without the flag nothing is rebuilt and nothing is said of it', async () => {
    const f = fakeEngine();
    const r = await cli(['index', '--store', 'falkor', W], f.engine);
    expect(f.opened.map(({ opts }) => opts)).toEqual([{ readOnly: false }]);
    expect(r.stderr.join('\n')).not.toContain('recreated');
  });

  it('with the memory store: exit 2 before any engine, says why and what to do', async () => {
    const f = fakeEngine();
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--rebuild', W], f.engine, { configs });
    expect(r.code).toBe(2);
    expect([configs, f.log]).toEqual([[], []]);
    const said = r.stderr.join('\n');
    for (const part of ['--rebuild', '"memory"', '--store falkor']) expect(said).toContain(part);
  });

  it.each([['memory'], ['falkor']])(
    'with --dry-run and the %s store: exit 2, and nothing is dropped',
    async (store) => {
      const f = fakeEngine();
      const r = await cli(['index', '--rebuild', '--dry-run', '--store', store, W], f.engine);
      expect(r.code).toBe(2);
      expect(f.log).toEqual([]);
      expect(r.stderr.join('\n')).toContain('--dry-run');
    },
  );

  it('a root that is no directory drops nothing', async () => {
    const f = fakeEngine();
    const r = await cli(['index', '--rebuild', '--store', 'falkor', '/nowhere/at/all'], f.engine);
    expect(r.code).toBe(EXIT.FAILED);
    expect(f.log).toEqual([]);
  });

  it('--help says which store it is for', async () => {
    const r = await cli(['index', '--help'], fakeEngine().engine);
    const line = r.stdout.join('\n').match(/--rebuild.*/)?.[0];
    expect(line).toContain('drop and recreate the graph key');
    expect(line).toContain('falkor');
  });
});

// Round two, after the test review (named defects a4-a6, b1).
describe('cpg index without --dry-run: round two', () => {
  it('connects to the resolved store target: env and file layers, not the flags alone (a5)', async () => {
    const root = await workspace('version: 1\nstore: { falkor: { graph: fg, port: 7100 } }\n');
    const f = fakeEngine({ ...REPORT, dryRun: false });
    const r = await cli(['index', root], f.engine, { env: { CPG_HOST: 'eh' } });
    expect(r.code).toBe(EXIT.OK);
    expect(f.opened.map((o) => o.target)).toEqual([{ host: 'eh', port: 7100, graph: 'fg' }]);
  });

  it('--store memory over a file with store: falkor is the resolved winner, so it runs (a6)', async () => {
    const root = await workspace('version: 1\nconsumers: { store: falkor }\n');
    const f = fakeEngine({ ...REPORT, dryRun: false });
    const configs: EngineConfig[] = [];
    const r = await cli(['index', '--store', 'memory', root], f.engine, { configs });
    expect(r.code).toBe(EXIT.OK);
    expect(configs).toEqual([{ version: '9.8.7', consumers: HEADLESS, tiers: { cfg: true } }]);
    expect(f.log).toEqual(['connect', 'index', 'close']);
  });

  it('the write session closes even when index rejects (b1)', async () => {
    const f = fakeEngine();
    const failing: CpgEngine = {
      ...f.engine,
      index: () => Promise.reject(new Error('index-boom')),
    };
    await expect(cli(['index', W], failing)).rejects.toThrow('index-boom');
    expect(f.log).toEqual(['connect', 'close']);
  });

  it('an interrupted report is still printed, the session closes, and it exits 130 (b1, I-27)', async () => {
    const report = { ...REPORT, dryRun: false, interrupted: true };
    const f = fakeEngine(report);
    const r = await cli(['index', '--format', 'json', W], f.engine);
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(r.stdout.map((l) => JSON.parse(l) as unknown)).toMatchObject([{ body: report }]);
    expect(f.log).toEqual(['connect', 'index', 'close']);
  });
});

// BMO-188 (controller decision 348c Q5): the engine rejects a root it cannot list as `workspace`, so
// nothing is written; the CLI says so as it says any workspace error: exit 1, one stderr line.
describe('cpg index on a root it cannot read (BMO-188)', () => {
  it.skipIf(process.getuid?.() === 0)(
    'exit 1 naming the root and its reason, nothing on stdout, with and without --dry-run',
    async () => {
      const root = await workspace();
      // Search only (0o111): listing the root fails, yet the config search still finds its .git and
      // stops there. With 0o000 it could not see .git and would climb above tmpdir.
      await chmod(root, 0o111);
      try {
        for (const flags of [['--dry-run'], []]) {
          // oxlint-disable-next-line no-await-in-loop -- one run after the other
          const r = await cli(['index', ...flags, root], createEngine);
          expect([r.code, r.stdout, r.stderr]).toEqual([
            EXIT.FAILED,
            [],
            [`cpg: workspace root cannot be read: ${root}: EACCES: permission denied, scandir '.'`],
          ]);
        }
      } finally {
        await chmod(root, 0o755);
      }
    },
  );
});

describe('cpg index on a root that is not a directory (decision 165a)', () => {
  it.each([
    ['missing, --dry-run', ['--dry-run'], 'nowhere'],
    ['missing, the memory store', [], 'nowhere'],
    ['a file, --dry-run', ['--dry-run', '--format', 'json'], 'a.ts'],
    ['a file, the memory store', ['--format', 'json'], 'b.py'],
  ])('%s: exit 1 naming it, nothing on stdout, no engine', async (_name, flags, entry) => {
    const root = join(await workspace(), entry);
    const f = fakeEngine();
    const configs: EngineConfig[] = [];
    const r = await cli(['index', ...flags, root], f.engine, { configs });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stdout).toEqual([]);
    expect(r.stderr).toEqual([`cpg: workspace root is not a directory: ${root}`]);
    expect(configs).toEqual([]);
    expect(f.log).toEqual([]);
  });

  it('the real engine, given a missing root, is never built: exit 1, not an empty index', async () => {
    const root = join(await workspace(), 'gone');
    const configs: EngineConfig[] = [];
    const r = await cli(['index', root], createEngine, { configs });
    expect(r.code).toBe(EXIT.FAILED);
    expect(r.stderr).toEqual([`cpg: workspace root is not a directory: ${root}`]);
    expect(configs).toEqual([]);
  });

  // U5.2.1: falkor is built, so the not-built switch is vscode, from a --config file.
  it.each([
    ['a not-built switch', ['vscode'], 'not built yet: consumers.vscode'],
    ['--dry-run with --inspect', ['--dry-run', '--inspect'], 'consumers.inspect'],
  ])('%s on a missing root is still exit 2: the refusals come first', async (_n, flags, says) => {
    const ws = await workspace();
    const root = join(ws, 'nowhere');
    const file = join(ws, 'vscode.yaml');
    await writeFile(file, 'version: 1\nconsumers: { vscode: true }\n');
    const args = flags[0] === 'vscode' ? ['--config', file] : flags;
    const configs: EngineConfig[] = [];
    const r = await cli(['index', ...args, root], fakeEngine().engine, { configs });
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stderr.join('\n')).toContain(says);
    expect(r.stderr.join('\n')).not.toContain('not a directory');
    expect(configs).toEqual([]);
  });
});

// BMO-160 1a R4: after the damaged lines and before the stderr lines, one line per IndexReport.python
// target (`python <source> <first>-<last> files=<n>`, or `<r>` alone for one release, then ` note=<note>`
// when the note is not null), then one line per newerSyntax entry (`newer-syntax <path> <floor> <form>
// <at> (range from <lowest>)`), then (R8) one line per floorUnknown entry (`floor-unknown <path> file
// damaged at <L:C>`), each in report order. The JSON body carries IndexReport.python as is.
describe('cpg index: the Python target and newer-syntax lines (BMO-160 1a R4)', () => {
  const ALL = ['3.11', '3.12', '3.13', '3.14', '3.15'] as const;
  const PY: IndexReport = {
    ...REPORT,
    dryRun: false,
    consumers: ['memory'],
    warnings: ['w1'],
    files: [
      {
        path: wsPath('src/c.py'),
        revision_id: sha('c'),
        nodes: 1,
        edges: 2,
        syntaxError: '2:17 missing-token',
      },
    ],
    python: {
      // Not in path order (old/ sorts before pkg/): the lines follow the report.
      targets: [
        {
          source: wsPath('pkg/pyproject.toml'),
          releases: ['3.13', '3.14', '3.15'],
          note: null,
          files: 4,
        },
        { source: wsPath('svc/pyproject.toml'), releases: ['3.12'], note: null, files: 1 },
        {
          source: wsPath('old/pyproject.toml'),
          releases: ALL,
          note: 'old/pyproject.toml: requires <3.11; no release 3.11 to 3.15 satisfies it',
          files: 2,
        },
        { source: 'default', releases: ALL, note: null, files: 3 },
      ],
      newerSyntax: [
        { path: wsPath('z.py'), floor: '3.12', form: 'type-alias', at: '1:0', lowest: '3.11' },
        { path: wsPath('pkg/a.py'), floor: '3.14', form: 't-string', at: '3:8', lowest: '3.13' },
      ],
      // R8: the damaged file above; its floor is unknown.
      floorUnknown: [{ path: wsPath('src/c.py'), damagedAt: '2:17' }],
      // PV1a: validity off prints no cpython line.
      validity: { state: 'off', releases: [] },
    },
  };

  it('text format: the python, newer-syntax and floor-unknown lines, after damaged and before stderr', async () => {
    const base = captureIo({ isTty: false });
    const merged: string[] = [];
    const io = {
      ...base,
      out: (line: string) => {
        merged.push(`out ${line}`);
        base.out(line);
      },
      err: (line: string) => {
        merged.push(`err ${line}`);
        base.err(line);
      },
    };
    const code = await run(['index', '--dry-run', W], io, {
      manifest,
      createEngine: () => fakeEngine(PY).engine,
    });
    expect(code).toBe(EXIT.OK);
    expect(merged).toEqual([
      'out root /w',
      'out files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'out node writes=4 edge writes=3 dryRun=false',
      'out damaged src/c.py 2:17 missing-token',
      'out python pkg/pyproject.toml 3.13-3.15 files=4',
      'out python svc/pyproject.toml 3.12 files=1',
      'out python old/pyproject.toml 3.11-3.15 files=2 note=old/pyproject.toml: requires <3.11; no release 3.11 to 3.15 satisfies it',
      'out python default 3.11-3.15 files=3',
      'out newer-syntax z.py 3.12 type-alias 1:0 (range from 3.11)',
      'out newer-syntax pkg/a.py 3.14 t-string 3:8 (range from 3.13)',
      'out floor-unknown src/c.py file damaged at 2:17',
      'err cpg: warning: w1',
      'err cpg: indexed in 12 ms; consumers: memory',
    ]);
  });

  it('text format: a config target, and no newer-syntax line when the list is empty', async () => {
    const report: IndexReport = {
      ...REPORT,
      python: {
        targets: [{ source: 'config', releases: ['3.12', '3.13'], note: null, files: 7 }],
        newerSyntax: [],
        floorUnknown: [],
        validity: { state: 'off', releases: [] },
      },
    };
    const r = await cli(['index', '--dry-run', W], fakeEngine(report).engine);
    expect(r.stdout).toEqual([
      'root /w',
      'files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'node writes=4 edge writes=3 dryRun=true',
      'python config 3.12-3.13 files=7',
    ]);
  });

  // BMO-191 (decision 348d Q3, Q4): with validity on, one `cpython` line per release row after the
  // floor-unknown lines, in row order: `cpython <X.Y> <interpreter or none> judged=<n>
  // not-judged=<n> unchecked=<n>`, then ` reason=<reason>` when there is one. Rejected and unchecked
  // files are damaged lines (their syntaxError); the warnings stay on stderr.
  const ON: IndexReport = {
    ...PY,
    files: [
      {
        path: wsPath('src/c.py'),
        revision_id: sha('c'),
        nodes: 1,
        edges: 2,
        syntaxError: "1:0 rejected 3.13 SyntaxError: 'return' outside function",
      },
      {
        path: wsPath('src/d.py'),
        revision_id: sha('d'),
        nodes: 1,
        edges: 0,
        syntaxError: '1:0 unchecked 3.12: no CPython 3.12 found',
      },
    ],
    warnings: ['no CPython 3.12 found: 1 file unchecked; set CPG_PYTHON_3_12 or install it'],
    python: {
      targets: [{ source: 'default', releases: ALL, note: null, files: 2 }],
      // round two: present, so the cpython lines are pinned after them
      newerSyntax: [
        { path: wsPath('z.py'), floor: '3.12', form: 'type-alias', at: '1:0', lowest: '3.11' },
      ],
      floorUnknown: [{ path: wsPath('src/e.py'), damagedAt: '4:2' }],
      validity: {
        state: 'on',
        releases: [
          {
            release: '3.12',
            interpreter: null,
            reason: 'no CPython 3.12 found',
            judged: 0,
            notJudged: 1,
            unchecked: 1,
          },
          {
            release: '3.13',
            interpreter: '/usr/bin/python3.13',
            reason: null,
            judged: 2,
            notJudged: 0,
            unchecked: 0,
          },
          {
            release: '3.15',
            interpreter: '/opt/py/bin/python3.15',
            reason: 'CPython 3.15 timed out after 2000 ms',
            judged: 1,
            notJudged: 1,
            unchecked: 0,
          },
        ],
      },
    },
  };

  it('text format: validity on gives a cpython line per release row, after the python lines, before stderr', async () => {
    const base = captureIo({ isTty: false });
    const merged: string[] = [];
    const io = {
      ...base,
      out: (line: string) => {
        merged.push(`out ${line}`);
        base.out(line);
      },
      err: (line: string) => {
        merged.push(`err ${line}`);
        base.err(line);
      },
    };
    const code = await run(['index', '--dry-run', W], io, {
      manifest,
      createEngine: () => fakeEngine(ON).engine,
    });
    expect(code).toBe(EXIT.OK);
    expect(merged).toEqual([
      'out root /w',
      'out files seen=3 indexed=2 excluded=0 unsupported=1 tooLarge=0 failed=0',
      'out node writes=4 edge writes=3 dryRun=false',
      "out damaged src/c.py 1:0 rejected 3.13 SyntaxError: 'return' outside function",
      'out damaged src/d.py 1:0 unchecked 3.12: no CPython 3.12 found',
      'out python default 3.11-3.15 files=2',
      'out newer-syntax z.py 3.12 type-alias 1:0 (range from 3.11)',
      'out floor-unknown src/e.py file damaged at 4:2',
      'out cpython 3.12 none judged=0 not-judged=1 unchecked=1 reason=no CPython 3.12 found',
      'out cpython 3.13 /usr/bin/python3.13 judged=2 not-judged=0 unchecked=0',
      'out cpython 3.15 /opt/py/bin/python3.15 judged=1 not-judged=1 unchecked=0 reason=CPython 3.15 timed out after 2000 ms',
      'err cpg: warning: no CPython 3.12 found: 1 file unchecked; set CPG_PYTHON_3_12 or install it',
      'err cpg: indexed in 12 ms; consumers: memory',
    ]);
  });

  it('text format: validity on with no row prints no cpython line', async () => {
    const report: IndexReport = {
      ...ON,
      files: [],
      warnings: [],
      python: { ...ON.python, validity: { state: 'on', releases: [] } },
    };
    const r = await cli(['index', '--dry-run', W], fakeEngine(report).engine);
    expect(r.stdout.filter((l) => l.startsWith('cpython'))).toEqual([]);
  });

  it('json format: the body carries IndexReport.python.validity as the report holds it', async () => {
    const r = await cli(['index', '--dry-run', '--format', 'json', W], fakeEngine(ON).engine);
    const parsed: unknown = JSON.parse(r.stdout[0] ?? '{}');
    expect(parsed).toMatchObject({ body: { python: { validity: ON.python.validity } } });
  });

  it('json format: the body carries IndexReport.python as the report holds it', async () => {
    const r = await cli(['index', '--dry-run', '--format', 'json', W], fakeEngine(PY).engine);
    const parsed: unknown = JSON.parse(r.stdout[0] ?? '{}');
    expect(parsed).toMatchObject({ body: { python: PY.python } });
    expect(r.stdout).toHaveLength(1);
  });

  it('the real engine: the pyproject range and a newer-syntax line (auto)', async () => {
    const root = await workspace();
    await writeFile(join(root, 'pyproject.toml'), '[project]\nrequires-python = ">=3.12"\n');
    // b.py (a comment only) and c.py are governed by the root pyproject; c.py's t-string is 3.14
    await writeFile(join(root, 'c.py'), 'x = t"a"\n');
    const r = await cli(['index', '--dry-run', root], createEngine);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout.slice(3)).toEqual([
      'python pyproject.toml 3.12-3.15 files=2',
      'newer-syntax c.py 3.14 t-string 1:4 (range from 3.12)',
    ]);
  });

  it('the real engine: python.requires_python in cpg.config.yaml overrides the pyproject', async () => {
    const root = await workspace('version: 1\npython:\n  requires_python: ">=3.13"\n');
    await writeFile(join(root, 'pyproject.toml'), '[project]\nrequires-python = ">=3.11"\n');
    await writeFile(join(root, 'c.py'), 'x = t"a"\n');
    const r = await cli(['index', '--dry-run', root], createEngine);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout.slice(3)).toEqual([
      'python config 3.13-3.15 files=2',
      'newer-syntax c.py 3.14 t-string 1:4 (range from 3.13)',
    ]);
  });

  // R8: d.py is a PEP 696 default (3.13), which the pinned grammar marks damaged at 1:6 (L5f, spec
  // "Not in 1a"). Its floor is unknown, so it has no newer-syntax line though a 3.12 form shows.
  it('the real engine: a damaged file is a floor-unknown line, never a newer-syntax one', async () => {
    const root = await workspace();
    await writeFile(join(root, 'c.py'), 'x = t"a"\n');
    await writeFile(join(root, 'd.py'), 'def f[T = int](x):\n    return x\n');
    const r = await cli(['index', '--dry-run', root], createEngine);
    expect(r.code).toBe(EXIT.OK);
    expect(r.stdout.slice(3)).toEqual([
      'damaged d.py 1:6 error',
      'python default 3.11-3.15 files=3',
      'newer-syntax c.py 3.14 t-string 1:4 (range from 3.11)',
      'floor-unknown d.py file damaged at 1:6',
    ]);
  });

  it('hands the engine IndexConfig.pythonRequiresPython from the key; auto hands none', async () => {
    const set = fakeEngine();
    const root = await workspace('version: 1\npython: { requires_python: "~=3.12" }\n');
    expect((await cli(['index', '--dry-run', root], set.engine)).code).toBe(EXIT.OK);
    expect(set.requests.map((q) => q.config.pythonRequiresPython)).toEqual(['~=3.12']);

    const auto = fakeEngine();
    const plain = await workspace('version: 1\npython: { requires_python: auto }\n');
    expect((await cli(['index', '--dry-run', plain], auto.engine)).code).toBe(EXIT.OK);
    expect(auto.requests.map((q) => q.config.pythonRequiresPython)).toEqual([undefined]);
  });

  it('a requires_python no release satisfies is a config error naming the key; no index runs', async () => {
    const f = fakeEngine();
    const root = await workspace('version: 1\npython: { requires_python: "<3.11" }\n');
    const r = await cli(['index', '--dry-run', root], f.engine);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toContain('python.requires_python');
    expect(r.stderr.join('\n')).toContain('no release 3.11 to 3.15 satisfies it');
    expect(f.requests).toEqual([]);
  });
});
