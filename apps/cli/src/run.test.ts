import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CpgEngine, EngineConfig, StoreTarget } from '@cpg/engine';
import { captureIo } from './io';
import { EXIT, exitCodeFor, run } from './run';
import { COMMANDS, RESERVED_VERBS, flagsOf, renderUsage } from './spec';

const manifest = { bin: 'cpg', version: '9.8.7' };

function fakeEngine(fail = false) {
  const connects: StoreTarget[] = [];
  let closed = 0;
  const engine: CpgEngine = {
    identity: { name: 'fake', version: '0', languages: [] },
    connect: (target) => {
      connects.push(target);
      if (fail) return Promise.reject(new Error('ECONNREFUSED'));
      return Promise.resolve({ target, close: () => Promise.resolve(void closed++) });
    },
    index: () => Promise.reject(new Error('fakeEngine.index is not driven by these tests')),
    verify: () => Promise.reject(new Error('fakeEngine.verify is not driven by these tests')),

    inspect: () => Promise.reject(new Error('fakeEngine.inspect is not driven by these tests')),
    watch: () => Promise.reject(new Error('fakeEngine.watch is not driven by these tests')),
    read: () => Promise.resolve({ columns: [], rows: [], rowCount: 0, elapsedMs: 0 }),
    doctor: () => Promise.resolve({ checks: [] }),
    schema: () => {
      throw new Error('fakeEngine.schema is not driven by these tests');
    },
  };
  return { engine, connects, closed: () => closed };
}

async function cli(
  argv: string[],
  o: {
    isTty?: boolean;
    engine?: CpgEngine;
    signal?: AbortSignal;
    configs?: EngineConfig[];
    cwd?: string;
  } = {},
) {
  const io = captureIo({ isTty: o.isTty ?? false });
  const { engine } = o;
  const code = await run(argv, io, {
    manifest,
    ...(engine && {
      createEngine: (config: EngineConfig) => {
        o.configs?.push(config);
        return engine;
      },
    }),
    ...(o.signal && { signal: o.signal }),
    ...(o.cwd !== undefined && { cwd: o.cwd }),
  });
  return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

describe('usage is derived from CommandSpec (I-7)', () => {
  it.each(COMMANDS.map((c) => [c.verb, c] as const))(
    '%s: flags === --tokens in usage',
    (_, spec) => {
      const tokens = new Set(renderUsage(spec).match(/--[a-z][a-z-]*/g));
      expect(tokens).toEqual(new Set(flagsOf(spec).map((f) => `--${f.name}`)));
    },
  );

  it.each(COMMANDS.map((c) => c.verb))(
    '%s --help prints its usage on stdout, exit 0',
    async (verb) => {
      const r = await cli([verb, '--help']);
      expect(r).toEqual({
        code: EXIT.OK,
        out: renderUsage(COMMANDS.find((c) => c.verb === verb)),
        err: '',
      });
    },
  );

  it('top-level --help lists every verb', async () => {
    const r = await cli(['--help']);
    expect(r.code).toBe(EXIT.OK);
    for (const c of COMMANDS) expect(r.out).toContain(c.verb);
  });
});

describe('exit codes', () => {
  it('--version prints the manifest banner', async () => {
    expect(await cli(['--version'])).toEqual({ code: EXIT.OK, out: 'cpg 9.8.7', err: '' });
  });

  it.each([
    [[]],
    [['frobnicate']],
    [['index', '--nope']],
    [['schema', 'extra']],
    [['index', '--format', 'xml']],
  ])('usage error %j exits 2 with nothing on stdout', async (argv) => {
    const r = await cli(argv);
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.out).toBe('');
    expect(r.err).toMatch(/^cpg: /);
  });

  it('unknown verb is distinguishable from a reserved one', async () => {
    expect((await cli(['frobnicate'])).err).toContain("unknown command 'frobnicate'");
    for (const verb of RESERVED_VERBS) {
      const r = await cli([verb]);
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.err).toContain('not built yet');
      expect(r.err).not.toContain('unknown command');
    }
  });

  // config (U2c.1, config-verb.test.ts) needs no engine, so it is never a SEAT.
  const seats = COMMANDS.map((c) => c.verb).filter((v) => v !== 'config');
  it.each(seats)('%s is a SEAT: exits 2 "not built yet"', async (verb) => {
    // verify (U2a.3, verify-verb.test.ts), schema (U2a.4, schema-verb.test.ts), index (U2c.2,
    // index-verb.test.ts), inspect (U2b.1 part 3b, inspect-verb.test.ts) and watch (U4.2.1 part b,
    // watch-verb.test.ts), analyze (U6d.2, analyze-verb.test.ts), query and doctor (U5.2.1,
    // query-verb.test.ts, doctor-verb.test.ts) are built: only without an engine (inspect: an
    // inspector) are they still a SEAT. schema needs a mode flag and inspect a payload to get that far.
    const built = [
      'verify',
      'schema',
      'index',
      'inspect',
      'watch',
      'analyze',
      'impact',
      'query',
      'doctor',
    ].includes(verb);
    const argv = verb === 'schema' ? [verb, '--print'] : verb === 'inspect' ? [verb, '-'] : [verb];
    for (const engine of built ? [undefined] : [undefined, fakeEngine().engine]) {
      const r = await cli(argv, engine ? { engine } : {});
      expect(r).toEqual({ code: EXIT.USAGE, out: '', err: `cpg: '${verb}' is not built yet` });
    }
  });

  it.each(['abc', '0', '65536', '63.5', ''])(
    'malformed --port %j exits 2 with no connect',
    async (port) => {
      const f = fakeEngine();
      const r = await cli(['query', '--port', port], { engine: f.engine });
      expect(r.code).toBe(EXIT.USAGE);
      expect(r.err).toContain('--port');
      expect(f.connects).toHaveLength(0);
    },
  );

  it('a well-formed --port reaches engine.connect (the test above is not vacuous)', async () => {
    const f = fakeEngine();
    const configs: EngineConfig[] = [];
    const cwd = await mkdtemp(join(tmpdir(), 'cpg-cli-run-'));
    try {
      await mkdir(join(cwd, '.git'));
      const r = await cli(['query', 'RETURN 1', '--port', '7000', '--graph', 'g'], {
        engine: f.engine,
        configs,
        cwd,
      });
      expect(r.code).toBe(EXIT.OK);
      expect(f.connects).toEqual([{ host: '127.0.0.1', port: 7000, graph: 'g' }]);
      expect(f.closed()).toBe(1);
      // U5.2.1: a query is Cypher over FalkorDB, so its engine always gets the falkor store and the
      // resolved store settings (built-in defaults here)
      expect(configs).toEqual([
        {
          version: '9.8.7',
          tiers: { cfg: true },
          consumers: { inspect: false, store: 'falkor', vscode: false },
          store: { mode: 'remote', queryTimeoutMs: 30000, maxRowsPerFile: 400000 },
        },
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it('the engine kinds keep their exit codes: engine-timeout 1, doctor 3', () => {
    expect(exitCodeFor({ kind: 'engine-timeout', budgetMs: 1, elapsedMs: 2, message: 'm' })).toBe(
      EXIT.FAILED,
    );
    expect(exitCodeFor({ kind: 'doctor', failures: ['docker'], message: 'm' })).toBe(3);
  });

  it('a failed connect exits 1', async () => {
    // A real root: verify refuses one that is not a directory before connecting (decision 161g).
    const root = await mkdtemp(join(tmpdir(), 'cpg-cli-run-'));
    try {
      await mkdir(join(root, '.git'));
      const r = await cli(['verify', root], { engine: fakeEngine(true).engine });
      expect(r.code).toBe(EXIT.FAILED);
      expect(r.err).toContain('127.0.0.1:6382/cpg');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('an aborted signal exits 130 before connecting', async () => {
    const f = fakeEngine();
    const r = await cli(['index'], { engine: f.engine, signal: AbortSignal.abort() });
    expect(r.code).toBe(EXIT.INTERRUPTED);
    expect(f.connects).toHaveLength(0);
    expect(exitCodeFor({ kind: 'interrupted', committed: 0, pending: 0 })).toBe(130);
  });
});

describe('--format is never inferred (I-9)', () => {
  const cases = [
    ['--version'],
    ['--help'],
    ['frobnicate'],
    ['mcp'],
    ...COMMANDS.map((c) => [c.verb, '--help']),
  ];
  it.each(cases)('%j: stdout identical with isTty true and false', async (...argv) => {
    const [tty, pipe] = [await cli(argv, { isTty: true }), await cli(argv, { isTty: false })];
    expect(tty.out).toBe(pipe.out);
    expect(tty.code).toBe(pipe.code);
  });
});

describe('captureIo', () => {
  it('records status only on a TTY and serves stdin', async () => {
    const [tty, pipe] = [captureIo({ isTty: true, stdin: 'x' }), captureIo()];
    tty.status('s');
    pipe.status('s');
    expect([tty.stderr, pipe.stderr]).toEqual([['s'], []]);
    expect([await tty.stdin.readText(), await pipe.stdin.readText(), tty.now()]).toEqual([
      'x',
      '',
      0,
    ]);
  });
});
