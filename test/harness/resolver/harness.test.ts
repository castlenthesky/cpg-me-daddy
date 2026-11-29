// harness.ts (U6c.3a, BMO-58; controller decisions 141-145). Expected values: harness.ts's docs, the
// decisions, and the fixtures' hand-written sources. The oracle is the in-memory fake.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SubprocessHandle } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeLsp, location, withDefaults, type FakeLsp } from './fake-lsp.test.support';
import {
  nodeProcessHost,
  parseArgs,
  runHarness,
  USAGE,
  type HarnessArgs,
  type HarnessIo,
} from './harness';

const roots: string[] = [];
const children: SubprocessHandle[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tree(spec: Readonly<Record<string, string>>): Promise<string> {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'cpg-harness-')));
  roots.push(root);
  for (const [path, text] of Object.entries(spec)) {
    const abs = join(root, path);
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await mkdir(dirname(abs), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- one file after the other
    await writeFile(abs, text);
  }
  return root;
}

describe('parseArgs', () => {
  it.each<[string[], HarnessArgs]>([
    [[], { sourceRoots: 'auto' }],
    [['/w'], { root: '/w', sourceRoots: 'auto' }],
    [
      ['/w', '--src-roots', 'src,,lib', '--out', '/o'],
      { root: '/w', sourceRoots: ['src', 'lib'], out: '/o' },
    ],
    [['--src-roots', 'auto', '/w'], { root: '/w', sourceRoots: 'auto' }],
    [['--out', '/o'], { sourceRoots: 'auto', out: '/o' }],
  ])('%j', (argv, want) => {
    expect(parseArgs(argv)).toStrictEqual(want);
  });

  it.each([[['--bogus']], [['--out']], [['--src-roots']], [['/a', '/b']]])(
    'refuses %j with the usage line',
    (argv) => {
      expect(() => parseArgs(argv)).toThrow(USAGE);
    },
  );
});

/** A node child that echoes stdin, exits 3 on `bye`, writes stderr, and exits by itself in 30 s. */
const ECHO = [
  "process.stderr.write('noise');",
  "process.stdin.on('data', (d) => process.stdout.write(d, () => { if (String(d).includes('bye')) process.exit(3); }));",
  'setTimeout(() => process.exit(9), 30000);',
].join('\n');
const IDLE = 'setInterval(() => {}, 1000); setTimeout(() => process.exit(9), 30000);';

function watch(child: SubprocessHandle) {
  children.push(child);
  const out: Uint8Array[] = [];
  const exits: (number | null)[] = [];
  child.onStdout((chunk) => out.push(chunk));
  const exited = new Promise<void>((done) => {
    child.onExit((code) => {
      exits.push(code);
      done();
    });
  });
  const text = () => Buffer.concat(out).toString('utf8');
  return { out, exits, exited, text };
}

describe('nodeProcessHost', () => {
  it('pipes stdin to a child and its stdout back as Uint8Array, and reports its exit once', async () => {
    const child = nodeProcessHost().spawn(process.execPath, ['-e', ECHO]);
    const w = watch(child);
    child.write(new TextEncoder().encode('hello '));
    child.write(new TextEncoder().encode('bye'));
    await w.exited;
    await new Promise((done) => setTimeout(done, 50));
    expect(w.text()).toBe('hello bye');
    expect(w.out.every((chunk) => chunk instanceof Uint8Array)).toBe(true);
    expect(w.exits).toStrictEqual([3]);
  });

  it('kill ends the child: a signal exit is null', async () => {
    const child = nodeProcessHost().spawn(process.execPath, ['-e', IDLE]);
    const w = watch(child);
    child.kill();
    await w.exited;
    expect(w.exits).toStrictEqual([null]);
  });

  it('a spawn that fails reports one null exit', async () => {
    const w = watch(nodeProcessHost().spawn('/nonexistent/cpg-harness-binary', []));
    await w.exited;
    await new Promise((done) => setTimeout(done, 50));
    expect(w.exits).toStrictEqual([null]);
  });

  it('reports the exit once stdout closes, not when the child exits (close, not exit)', async () => {
    // The child exits at once; a grandchild holding its stdout writes `late` 200 ms later and
    // exits by itself. Only the `close` event waits for it.
    const script = [
      "const { spawn } = require('node:child_process');",
      "spawn(process.execPath, ['-e', \"setTimeout(() => process.stdout.write('late'), 200)\"], { stdio: ['ignore', 'inherit', 'ignore'] });",
      'process.exit(0);',
    ].join('\n');
    const child = nodeProcessHost().spawn(process.execPath, ['-e', script]);
    const w = watch(child);
    const atExit = await new Promise<string>((done) => {
      child.onExit(() => done(w.text()));
    });
    expect(atExit).toBe('late');
  });

  it('runs in the cwd it is given, else in this process’s', async () => {
    const dir = await tree({});
    const printCwd = ['-e', 'process.stdout.write(process.cwd())'];
    const given = watch(nodeProcessHost().spawn(process.execPath, printCwd, { cwd: dir }));
    const inherited = watch(nodeProcessHost().spawn(process.execPath, printCwd));
    await Promise.all([given.exited, inherited.exited]);
    expect(given.text()).toBe(dir);
    expect(inherited.text()).toBe(process.cwd());
  });
});

const A_PY = 'from b import helper\n\n\ndef main():\n    helper()\n';
const B_PY = 'def helper():\n    pass\n';
const HELPER = '`b.py`/helper().';
const CLEAN_TSV = `a.py:1:14\timport\t${HELPER}\na.py:5:4\tcall\t${HELPER}\n`;

interface Io {
  readonly io: HarnessIo;
  readonly written: Map<string, string>;
  readonly logs: string[];
}

function makeIo(fake: FakeLsp, env: Readonly<Record<string, string | undefined>>): Io {
  const written = new Map<string, string>();
  const logs: string[] = [];
  const io: HarnessIo = {
    env,
    host: fake.host,
    isFile: (p) => p === '/bin/basedpyright-langserver' || (existsSync(p) && statSync(p).isFile()),
    readText: (p) => readFileSync(p, 'utf8'),
    writeText: (p, text) => written.set(p, text),
    listDirs: (p) =>
      existsSync(p)
        ? readdirSync(p)
            .filter((n) => statSync(join(p, n)).isDirectory())
            .toSorted()
        : [],
    log: (line) => logs.push(line),
  };
  return { io, written, logs };
}

/**
 * Answers each ask by its row: a path (relative to the asking file's directory) answers at that
 * file's helper name (0:4-0:10); `self-import` at the asking file's own import of helper
 * (0:14-0:20); `error` with a JSON-RPC error. Rows not named get `fallback`.
 */
function oracleAt(rows: Readonly<Record<number, string>> = {}, fallback = 'b.py'): FakeLsp {
  return fakeLsp(
    withDefaults((_m, params) => {
      const text = JSON.stringify(params);
      const uri = /"uri":"([^"]+)"/.exec(text)?.[1] ?? '';
      const row = Number(/"line":(\d+)/.exec(text)?.[1] ?? -1);
      const answer = rows[row] ?? fallback;
      if (answer === 'error') return { error: { code: -32603, message: 'x' } };
      if (answer === 'self-import') return { result: [location(uri, 0, 14, 0, 20)] };
      return { result: [location(uri.replace(/[^/]+$/, answer), 0, 4, 0, 10)] };
    }),
  );
}

const ORACLE_ENV = { PATH: '/bin' };
const SPAWN = { command: '/bin/basedpyright-langserver', args: ['--stdio'], options: undefined };
const parsed = (written: Map<string, string>, path: string): unknown =>
  JSON.parse(written.get(path) ?? 'null');

describe('runHarness', () => {
  it('runs every golden corpus in name order and returns the largest exit code', async () => {
    const repo = await tree({
      'fixtures/resolver/aardvark/ws/a.py': A_PY,
      'fixtures/resolver/aardvark/ws/b.py': B_PY,
      'fixtures/resolver/aardvark/expected.tsv': 'a.py:5:4\tcall\t`b.py`/other().\n',
      'fixtures/resolver/alpha/ws/a.py': A_PY,
      'fixtures/resolver/alpha/ws/b.py': B_PY,
      'fixtures/resolver/alpha/expected.tsv': CLEAN_TSV,
      'fixtures/resolver/gamma/ws/a.py': A_PY,
    });
    const alphaRoot = join(repo, 'fixtures/resolver/alpha/ws');
    const fake = oracleAt();
    const { io, written, logs } = makeIo(fake, ORACLE_ENV);
    expect(await runHarness({ sourceRoots: 'auto' }, io, repo)).toBe(1);

    const out = join(repo, 'test/harness/resolver/out');
    expect([...written.keys()].toSorted()).toStrictEqual([
      join(out, 'aardvark/report.json'),
      join(out, 'aardvark/report.md'),
      join(out, 'alpha/report.json'),
      join(out, 'alpha/report.md'),
    ]);
    expect(logs).toStrictEqual([
      `aardvark: FAIL, 0 disagreements, ${join(out, 'aardvark/report.md')}`,
      `alpha: PASS, 0 disagreements, ${join(out, 'alpha/report.md')}`,
    ]);
    expect(fake.spawns).toStrictEqual([SPAWN, SPAWN]);
    expect(fake.kills).toBe(2);
    const init = fake.requests.find((m) => m.server === 1 && m.method === 'initialize');
    expect(init?.params).toMatchObject({ rootUri: pathToFileURL(alphaRoot).href });
    expect(
      fake.notifications
        .filter((m) => m.server === 1 && m.method === 'textDocument/didOpen')
        .map((m) => JSON.stringify(m.params)),
    ).toStrictEqual([
      JSON.stringify({
        textDocument: {
          uri: pathToFileURL(join(alphaRoot, 'a.py')).href,
          languageId: 'python',
          version: 1,
          text: A_PY,
        },
      }),
    ]);

    const json = written.get(join(out, 'alpha/report.json')) ?? '';
    expect(json).toBe(`${JSON.stringify(JSON.parse(json), null, 2)}\n`);
    expect(parsed(written, join(out, 'alpha/report.json'))).toMatchObject({
      corpus: 'alpha',
      root: alphaRoot,
      sourceRoots: 'auto',
      oracle: {
        command: '/bin/basedpyright-langserver',
        server: 'basedpyright 1.40.2',
        pinned: '1.40.2',
      },
      files: 2,
      disagreements: [],
      degradation: {
        engine: { state: 'pass', degradedBatches: 0, timedOutSites: 0, backendRestarts: 0 },
        oracle: { timeouts: 0, restarts: 0, errors: 0 },
      },
      golden: { listed: 2, matched: 2, missed: 0, problems: [], oracleMismatches: [] },
      exitCode: 0,
      kinds: [
        { kind: 'call', sites: 1, inside: 1, resolved: 1, agreeing: 1, ceiling: 1, recall: 1 },
        { kind: 'import', sites: 1, inside: 1, resolved: 1, agreeing: 1, ceiling: 1, recall: 1 },
        { kind: 'receiver', sites: 0, ceiling: null, recall: null },
        { kind: 'receiver-type', sites: 0, ceiling: null, recall: null },
        { kind: 'base', sites: 0, ceiling: null, recall: null },
      ],
    });
    expect(written.get(join(out, 'alpha/report.md'))).toMatch(/^# Resolver harness: alpha\n/);
    expect(parsed(written, join(out, 'aardvark/report.json'))).toMatchObject({
      exitCode: 1,
      golden: { listed: 1, matched: 0, missed: 0 },
    });
  });

  it('a clean corpus is 0; an own-import answer is dropped; a failed reply is counted; the oracle is shut down', async () => {
    const repo = await tree({
      'fixtures/resolver/solo/ws/a.py': `${A_PY}    print()\n`,
      'fixtures/resolver/solo/ws/b.py': B_PY,
      'fixtures/resolver/solo/expected.tsv': CLEAN_TSV,
    });
    const fake = oracleAt({ 4: 'self-import', 5: 'error' });
    const { io, written } = makeIo(fake, ORACLE_ENV);
    expect(await runHarness({ sourceRoots: 'auto' }, io, repo)).toBe(0);
    const report = parsed(written, join(repo, 'test/harness/resolver/out/solo/report.json'));
    expect(report).toMatchObject({
      exitCode: 0,
      disagreements: [],
      degradation: { oracle: { timeouts: 0, restarts: 0, errors: 1 } },
      kinds: [
        { kind: 'call', sites: 2, inside: 0, resolved: 1, agreeing: 0, ceiling: 0, recall: null },
        { kind: 'import', sites: 1, inside: 1, resolved: 1, agreeing: 1, ceiling: 1, recall: 1 },
        { kind: 'receiver', sites: 0 },
        { kind: 'receiver-type', sites: 0 },
        { kind: 'base', sites: 0 },
      ],
    });
    expect(fake.requests.map((m) => m.method).at(-1)).toBe('shutdown');
    expect(fake.notifications.map((m) => m.method).at(-1)).toBe('exit');
    expect(fake.kills).toBe(1);
  });

  it('a root names its own corpus (resolved from the cwd); --src-roots reaches the engine; a disagreement is exit 1', async () => {
    const root = await tree({
      'proj/a.py': 'from mod import helper\n\n\ndef main():\n    helper()\n',
      'proj/lib/mod.py': B_PY,
      'proj/c.py': B_PY,
    });
    const projRoot = join(root, 'proj');
    const fake = oracleAt({ 4: 'c.py' }, 'lib/mod.py');
    const { io, written, logs } = makeIo(fake, ORACLE_ENV);
    const out = join(root, 'reports');
    const args: HarnessArgs = {
      root: relative(process.cwd(), projRoot),
      sourceRoots: ['lib'],
      out,
    };
    expect(await runHarness(args, io, '/no/repo')).toBe(1);
    expect(logs).toStrictEqual([`proj: FAIL, 1 disagreements, ${join(out, 'proj/report.md')}`]);
    const report = parsed(written, join(out, 'proj/report.json'));
    expect(report).toMatchObject({
      corpus: 'proj',
      root: projRoot,
      sourceRoots: ['lib'],
      exitCode: 1,
      disagreements: [
        {
          site: { file: 'a.py', row: 4, column: 4, kind: 'call', name: 'helper' },
          resolver: { status: 'resolved', target: '`lib/mod.py`/helper().' },
          verdict: 'disagree',
        },
      ],
    });
    expect(report).not.toHaveProperty('golden');
  });

  it('with no oracle it says oracle unavailable and returns 2 before indexing', async () => {
    const repo = await tree({
      'fixtures/resolver/alpha/ws/a.py': A_PY,
      'fixtures/resolver/alpha/expected.tsv': '',
    });
    const fake = oracleAt();
    const { io, written, logs } = makeIo(fake, {});
    expect(await runHarness({ sourceRoots: 'auto' }, io, repo)).toBe(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^oracle unavailable/);
    expect(written.size).toBe(0);
    expect(fake.spawns).toHaveLength(0);
  });

  it('a server that fails to initialize is oracle unavailable, 2, and no later corpus runs', async () => {
    const repo = await tree({
      'fixtures/resolver/alpha/ws/a.py': A_PY,
      'fixtures/resolver/alpha/expected.tsv': '',
      'fixtures/resolver/beta/ws/a.py': A_PY,
      'fixtures/resolver/beta/expected.tsv': '',
    });
    const fake = fakeLsp(() => ({ error: { code: -32603, message: 'nope' } }));
    const { io, written, logs } = makeIo(fake, ORACLE_ENV);
    expect(await runHarness({ sourceRoots: 'auto' }, io, repo)).toBe(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^oracle unavailable: oracle initialize failed:/);
    expect(written.size).toBe(0);
    expect(fake.spawns).toHaveLength(1);
  });

  it('no corpus is 2', async () => {
    const repo = await tree({ 'fixtures/resolver/empty/ws/a.py': A_PY });
    const { io, logs } = makeIo(oracleAt(), ORACLE_ENV);
    expect(await runHarness({ sourceRoots: 'auto' }, io, repo)).toBe(2);
    expect(logs).toStrictEqual(['no corpus']);
  });
});
