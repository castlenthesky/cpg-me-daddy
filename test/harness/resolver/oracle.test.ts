// oracle.ts (U6c.3a, BMO-58). Expected values: controller decision 141 (where the oracle is found),
// the LSP 3.17 shapes of initialize, didOpen, definition and typeDefinition, and oracle.ts's docs.
import { realpathSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkspacePath } from '@cpg/model';
import { isWorkspacePath } from '@cpg/model';
import type { ProcessHost, RefKind } from '@cpg/resolve';
import { afterEach, describe, expect, it } from 'vitest';
import type { HarnessSite } from './compare';
import {
  fakeLsp,
  location,
  withDefaults,
  type FakeLsp,
  type Handler,
} from './fake-lsp.test.support';
import { nodeProcessHost } from './harness';
import {
  askAll,
  findOracle,
  openOracle,
  oracleVersion,
  type Oracle,
  type OracleOptions,
} from './oracle';

function wp(s: string): WorkspacePath {
  if (!isWorkspacePath(s)) throw new Error(`not a WorkspacePath: ${s}`);
  return s;
}
const site = (kind: RefKind, row = 3, column = 4, file = 'a.py'): HarnessSite => ({
  file: wp(file),
  row,
  column,
  kind,
  name: 'f',
});
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const options = (fake: FakeLsp, more: Partial<OracleOptions> = {}): OracleOptions => ({
  host: fake.host,
  command: '/bin/bp',
  root: '/w',
  files: [wp('a.py'), wp('pkg/b.py')],
  readText: (path) => `text of ${path}`,
  timeoutMs: 1000,
  maxRestarts: 1,
  ...more,
});
const definitions = (fake: FakeLsp) =>
  fake.requests.filter((m) => m.method.startsWith('textDocument/'));
const B_LOC = location('file:///w/pkg/b.py', 1, 2, 1, 5);
const B_RAW = {
  uri: 'file:///w/pkg/b.py',
  range: { startRow: 1, startColumn: 2, endRow: 1, endColumn: 5 },
};
const answerB: Handler = () => ({ result: [B_LOC] });

const files = (...paths: string[]) => {
  const set = new Set(paths);
  return (p: string) => set.has(p);
};
async function opened(handler: Handler): Promise<{ fake: FakeLsp; oracle: Oracle }> {
  const fake = fakeLsp(withDefaults(handler));
  return { fake, oracle: await openOracle(options(fake)) };
}
/** The request's `position.line`, read through guards. */
function lineOf(params: unknown): number {
  if (typeof params !== 'object' || params === null || !('position' in params)) return -1;
  const { position } = params;
  if (typeof position !== 'object' || position === null || !('line' in position)) return -1;
  return typeof position.line === 'number' ? position.line : -1;
}

describe('findOracle (decision 141)', () => {
  it.each<[string, Record<string, string | undefined>, string[], string | undefined]>([
    [
      'CPG_BASEDPYRIGHT wins over PATH',
      { CPG_BASEDPYRIGHT: '/opt/bp', PATH: '/a' },
      ['/opt/bp', '/a/basedpyright-langserver'],
      '/opt/bp',
    ],
    [
      'a CPG_BASEDPYRIGHT that is not a file never falls back to PATH',
      { CPG_BASEDPYRIGHT: '/opt/missing', PATH: '/a' },
      ['/a/basedpyright-langserver'],
      undefined,
    ],
    [
      'an empty CPG_BASEDPYRIGHT is unset; empty PATH entries are skipped',
      { CPG_BASEDPYRIGHT: '', PATH: ':/b::/c' },
      ['basedpyright-langserver', '/basedpyright-langserver', '/c/basedpyright-langserver'],
      '/c/basedpyright-langserver',
    ],
    [
      'the first PATH entry that holds it',
      { PATH: '/a:/b' },
      ['/a/basedpyright-langserver', '/b/basedpyright-langserver'],
      '/a/basedpyright-langserver',
    ],
    ['nowhere', { PATH: '/a:/b' }, ['/a/other'], undefined],
    ['no PATH', {}, ['/basedpyright-langserver'], undefined],
  ])('%s', (_name, env, present, want) => {
    expect(findOracle(env, files(...present))).toBe(want);
  });
});

describe('openOracle', () => {
  it('spawns with --stdio and no cwd, initializes, then opens every file in order', async () => {
    const fake = fakeLsp(withDefaults(answerB));
    const oracle = await openOracle(options(fake));
    expect(fake.spawns).toStrictEqual([
      { command: '/bin/bp', args: ['--stdio'], options: undefined },
    ]);
    expect(fake.requests[0]).toStrictEqual({
      server: 0,
      method: 'initialize',
      params: {
        processId: null,
        rootUri: 'file:///w',
        workspaceFolders: [{ uri: 'file:///w', name: 'harness' }],
        capabilities: {
          textDocument: {
            definition: { linkSupport: true },
            typeDefinition: { linkSupport: true },
          },
        },
      },
    });
    expect(fake.notifications).toStrictEqual([
      { server: 0, method: 'initialized', params: {} },
      {
        server: 0,
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: 'file:///w/a.py',
            languageId: 'python',
            version: 1,
            text: 'text of /w/a.py',
          },
        },
      },
      {
        server: 0,
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: 'file:///w/pkg/b.py',
            languageId: 'python',
            version: 1,
            text: 'text of /w/pkg/b.py',
          },
        },
      },
    ]);
    expect(oracle.server).toBe('basedpyright 1.40.2');
    await oracle.close();
  });

  it('names the server unknown when initialize returns no serverInfo', async () => {
    const fake = fakeLsp((method) =>
      method === 'initialize' ? { result: { capabilities: {} } } : { result: null },
    );
    const oracle = await openOracle(options(fake));
    expect(oracle.server).toBe('unknown');
    await oracle.close();
  });

  it('rejects when initialize fails', async () => {
    const fake = fakeLsp((method) =>
      method === 'initialize' ? { error: { code: -32603, message: 'boom' } } : { result: null },
    );
    await expect(openOracle(options(fake))).rejects.toThrow(/^oracle initialize failed:/);
  });

  it.each<[RefKind, string]>([
    ['call', 'textDocument/definition'],
    ['import', 'textDocument/definition'],
    ['base', 'textDocument/definition'],
    ['receiver', 'textDocument/definition'],
    ['receiver-type', 'textDocument/typeDefinition'],
  ])('asks a %s site with %s at its position', async (kind, method) => {
    const fake = fakeLsp(withDefaults(answerB));
    const oracle = await openOracle(options(fake));
    await oracle.ask(site(kind, 7, 9, 'pkg/b.py'));
    expect(definitions(fake)).toStrictEqual([
      {
        server: 0,
        method,
        params: {
          textDocument: { uri: 'file:///w/pkg/b.py' },
          position: { line: 7, character: 9 },
        },
      },
    ]);
    await oracle.close();
  });

  // Decision 303: `import a.b.c` names a/b/c.py. basedpyright answers for the part it is asked at, so the
  // first one would name the package a. Only an import's own dotted name is one word after another on the page.
  it.each<[RefKind, string, number]>([
    ['import', 'a.bc.d', 9 + 'a.bc.'.length],
    ['import', 'd', 9],
    ['call', 'a.bc.d', 9],
    ['base', 'a.d', 9],
  ])('asks a %s site named %s at column %i', async (kind, name, column) => {
    const fake = fakeLsp(withDefaults(answerB));
    const oracle = await openOracle(options(fake));
    await oracle.ask({ ...site(kind, 7, 9, 'pkg/b.py'), name });
    expect(definitions(fake).map(({ params }) => params)).toStrictEqual([
      { textDocument: { uri: 'file:///w/pkg/b.py' }, position: { line: 7, character: column } },
    ]);
    await oracle.close();
  });

  it.each<[string, unknown, unknown[]]>([
    ['null', null, []],
    ['an empty array', [], []],
    ['one Location', B_LOC, [B_RAW]],
    [
      'Locations in order',
      [location('file:///x.pyi', 0, 0, 0, 1), B_LOC],
      [
        { uri: 'file:///x.pyi', range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 1 } },
        B_RAW,
      ],
    ],
    [
      'a LocationLink: its target selection range',
      [
        {
          targetUri: 'file:///w/pkg/b.py',
          targetRange: { start: { line: 0, character: 0 }, end: { line: 9, character: 0 } },
          targetSelectionRange: {
            start: { line: 1, character: 2 },
            end: { line: 1, character: 5 },
          },
        },
      ],
      [B_RAW],
    ],
    [
      'a LocationLink without one: its target range',
      [
        {
          targetUri: 'file:///w/pkg/b.py',
          targetRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } },
        },
      ],
      [B_RAW],
    ],
  ])('maps %s', async (_name, result, want) => {
    const fake = fakeLsp(withDefaults(() => ({ result })));
    const oracle = await openOracle(options(fake));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'locations', locations: want });
    expect(oracle.stats()).toStrictEqual({ timeouts: 0, restarts: 0, errors: 0 });
    await oracle.close();
  });

  it('a JSON-RPC error is failed error, counted', async () => {
    const fake = fakeLsp(withDefaults(() => ({ error: { code: -32601, message: 'no' } })));
    const oracle = await openOracle(options(fake));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'error' });
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'error' });
    expect(oracle.stats()).toStrictEqual({ timeouts: 0, restarts: 0, errors: 2 });
    await oracle.close();
  });

  it('a request that does not settle in time is failed timeout; a late answer is ignored', async () => {
    let first = true;
    const fake = fakeLsp(
      withDefaults(async () => {
        if (!first) return { result: [B_LOC] };
        first = false;
        await sleep(400);
        return { result: [location('file:///late.py', 0, 0, 0, 1)] };
      }),
    );
    const oracle = await openOracle(options(fake, { timeoutMs: 150 }));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'timeout' });
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'locations', locations: [B_RAW] });
    await sleep(400);
    expect(oracle.stats()).toStrictEqual({ timeouts: 1, restarts: 0, errors: 0 });
    await oracle.close();
  });

  it('a server that exits is started again, reopened, and the site asked once more', async () => {
    const fake = fakeLsp(
      withDefaults((_m, _p, server) => (server === 0 ? 'exit' : { result: B_LOC })),
    );
    const oracle = await openOracle(options(fake));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'locations', locations: [B_RAW] });
    expect(fake.spawns).toHaveLength(2);
    expect(fake.requests.filter((m) => m.server === 1).map((m) => m.method)).toStrictEqual([
      'initialize',
      'textDocument/definition',
    ]);
    expect(fake.notifications.filter((m) => m.server === 1).map((m) => m.method)).toStrictEqual([
      'initialized',
      'textDocument/didOpen',
      'textDocument/didOpen',
    ]);
    expect(oracle.stats()).toStrictEqual({ timeouts: 0, restarts: 1, errors: 0 });
    await oracle.close();
  });

  it('asks that see the same server exit share one restart', async () => {
    const fake = fakeLsp(
      withDefaults(async (_m, _p, server) => {
        if (server === 0) {
          await sleep(10);
          return 'exit';
        }
        return { result: B_LOC };
      }),
    );
    const oracle = await openOracle(options(fake, { maxRestarts: 3 }));
    const replies = await Promise.all([oracle.ask(site('call')), oracle.ask(site('import'))]);
    expect(replies).toStrictEqual([
      { kind: 'locations', locations: [B_RAW] },
      { kind: 'locations', locations: [B_RAW] },
    ]);
    expect(fake.spawns).toHaveLength(2);
    expect(oracle.stats().restarts).toBe(1);
    await oracle.close();
  });

  it('restarts stop at maxRestarts, counted across asks', async () => {
    let answered = 0;
    const fake = fakeLsp(
      withDefaults((_m, _p, server) => {
        if (server === 0) return 'exit';
        answered += 1;
        return answered === 1 ? { result: B_LOC } : 'exit';
      }),
    );
    const oracle = await openOracle(options(fake, { maxRestarts: 1 }));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'locations', locations: [B_RAW] });
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'unavailable' });
    expect(fake.spawns).toHaveLength(2);
    expect(oracle.stats().restarts).toBe(1);
    await oracle.close();
  });

  it('percent-encodes a root and files with spaces and non-ASCII letters', async () => {
    const read: string[] = [];
    const fake = fakeLsp(withDefaults(answerB));
    const oracle = await openOracle(
      options(fake, {
        root: '/w s/\u00fc',
        files: [wp('pkg/b c.py')],
        readText: (path) => {
          read.push(path);
          return 'x';
        },
      }),
    );
    await oracle.ask(site('call', 0, 0, 'pkg/b c.py'));
    const uri = 'file:///w%20s/%C3%BC/pkg/b%20c.py';
    expect(fake.requests[0]?.params).toMatchObject({
      rootUri: 'file:///w%20s/%C3%BC',
      workspaceFolders: [{ uri: 'file:///w%20s/%C3%BC', name: 'harness' }],
    });
    expect(fake.notifications[1]?.params).toMatchObject({ textDocument: { uri } });
    expect(definitions(fake)[0]?.params).toMatchObject({ textDocument: { uri } });
    expect(read).toStrictEqual(['/w s/\u00fc/pkg/b c.py']);
    await oracle.close();
  });

  it('with no restart left an exit is failed unavailable', async () => {
    const fake = fakeLsp(withDefaults(() => 'exit'));
    const oracle = await openOracle(options(fake, { maxRestarts: 0 }));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'unavailable' });
    expect(fake.spawns).toHaveLength(1);
    expect(oracle.stats().restarts).toBe(0);
    await oracle.close();
  });

  it('a second exit after the restart is that ask failed unavailable', async () => {
    const fake = fakeLsp(withDefaults(() => 'exit'));
    const oracle = await openOracle(options(fake, { maxRestarts: 5 }));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'unavailable' });
    expect(fake.spawns).toHaveLength(2);
    await oracle.close();
  });

  it('a restart whose initialize fails is failed unavailable', async () => {
    const fake = fakeLsp((method, _p, server) => {
      if (method === 'initialize') {
        return server === 0
          ? { result: { capabilities: {} } }
          : { error: { code: -1, message: 'no' } };
      }
      return method === 'shutdown' ? { result: null } : 'exit';
    });
    const oracle = await openOracle(options(fake));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'unavailable' });
    await oracle.close();
  });

  it('close sends shutdown then exit and kills the server', async () => {
    const fake = fakeLsp(withDefaults(answerB));
    const oracle = await openOracle(options(fake));
    await oracle.close();
    expect(fake.events.slice(-4)).toStrictEqual([
      'request shutdown',
      'answer shutdown',
      'notify exit',
      'kill',
    ]);
    expect(fake.requests.map((m) => m.method)).toStrictEqual(['initialize', 'shutdown']);
    expect(fake.notifications.at(-1)).toStrictEqual({
      server: 0,
      method: 'exit',
      params: undefined,
    });
    expect(fake.kills).toBe(1);
  });

  it('close does not wait on a shutdown that never answers past timeoutMs', async () => {
    const fake = fakeLsp((method) =>
      method === 'initialize' ? { result: { capabilities: {} } } : 'hang',
    );
    const oracle = await openOracle(options(fake, { timeoutMs: 150 }));
    const started = Date.now();
    await oracle.close();
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(140);
    expect(took).toBeLessThan(2000);
    expect(fake.events.slice(-3)).toStrictEqual(['request shutdown', 'notify exit', 'kill']);
    expect(fake.kills).toBe(1);
  });
});

describe('askAll', () => {
  it('keeps at most `concurrency` asks in flight and answers in site order', async () => {
    const { fake, oracle } = await opened(async (_m, params) => {
      const line = lineOf(params);
      await sleep(5 * (6 - line));
      return { result: [location('file:///w/pkg/b.py', line, 0, line, 1)] };
    });
    const sites = [1, 2, 3, 4, 5].map((row) => site('call', row, 0));
    const replies = await askAll(oracle, sites, 2);
    expect(
      replies.map((x) => (x.kind === 'locations' ? x.locations[0]?.range.startRow : -1)),
    ).toStrictEqual([1, 2, 3, 4, 5]);
    expect(fake.load.max).toBe(2);
    expect(definitions(fake)).toHaveLength(5);
    await oracle.close();
  });

  it('no sites: no ask', async () => {
    const { fake, oracle } = await opened(answerB);
    expect(await askAll(oracle, [], 12)).toStrictEqual([]);
    expect(definitions(fake)).toHaveLength(0);
    await oracle.close();
  });
});

const changes = (fake: FakeLsp) =>
  fake.notifications
    .filter((m) => m.method === 'textDocument/didChange')
    .map((m) => [m.server, m.params]);
const didChange = (uri: string, version: number, text: string) => ({
  textDocument: { uri, version },
  contentChanges: [{ text }],
});

describe('Oracle.change (U6c.3b, decision 151a)', () => {
  it('sends the full text as didChange, versions counted per file from 2', async () => {
    const { fake, oracle } = await opened(answerB);
    expect(oracle.change(wp('a.py'), 'one')).toBeUndefined();
    oracle.change(wp('pkg/b.py'), 'two');
    oracle.change(wp('a.py'), 'three');
    expect(changes(fake)).toStrictEqual([
      [0, didChange('file:///w/a.py', 2, 'one')],
      [0, didChange('file:///w/pkg/b.py', 2, 'two')],
      [0, didChange('file:///w/a.py', 3, 'three')],
    ]);
    await oracle.close();
  });

  it('goes to the restarted server, the version still counting up', async () => {
    const fake = fakeLsp(
      withDefaults((_m, _p, server) => (server === 0 ? 'exit' : { result: [B_LOC] })),
    );
    const oracle = await openOracle(options(fake, { maxRestarts: 1 }));
    oracle.change(wp('a.py'), 'before');
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'locations', locations: [B_RAW] });
    oracle.change(wp('a.py'), 'after');
    expect(changes(fake)).toStrictEqual([
      [0, didChange('file:///w/a.py', 2, 'before')],
      [1, didChange('file:///w/a.py', 3, 'after')],
    ]);
    await oracle.close();
  });

  it('percent-encodes the uri as ask does', async () => {
    const fake = fakeLsp(withDefaults(answerB));
    const oracle = await openOracle(
      options(fake, { root: '/w s/\u00fc', files: [wp('pkg/b c.py')], readText: () => 'x' }),
    );
    oracle.change(wp('pkg/b c.py'), 'y');
    expect(changes(fake)).toStrictEqual([
      [0, didChange('file:///w%20s/%C3%BC/pkg/b%20c.py', 2, 'y')],
    ]);
    await oracle.close();
  });

  it('on a dead server sends nothing, restarts nothing and counts no version', async () => {
    // Server 0 exits on its first ask; server 1 fails initialize; server 2 answers.
    const fake = fakeLsp((method, _p, server) => {
      if (method === 'initialize') {
        return server === 1
          ? { error: { code: -32603, message: 'no' } }
          : { result: { capabilities: {} } };
      }
      if (method === 'shutdown') return { result: null };
      return server === 0 ? 'exit' : { result: [B_LOC] };
    });
    const oracle = await openOracle(options(fake, { maxRestarts: 2 }));
    oracle.change(wp('a.py'), 'one');
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'unavailable' });
    expect(fake.spawns).toHaveLength(2);
    oracle.change(wp('a.py'), 'two');
    expect(fake.spawns).toHaveLength(2);
    // The next ask restarts it; the version goes on from the last one sent.
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'locations', locations: [B_RAW] });
    oracle.change(wp('a.py'), 'three');
    await oracle.close();
    expect(() => oracle.change(wp('a.py'), 'closed')).not.toThrow();
    expect(changes(fake)).toStrictEqual([
      [0, didChange('file:///w/a.py', 2, 'one')],
      [2, didChange('file:///w/a.py', 3, 'three')],
    ]);
  });

  it('does nothing on a server that is gone, and does not throw', async () => {
    const fake = fakeLsp(withDefaults(() => 'exit'));
    const oracle = await openOracle(options(fake, { maxRestarts: 0 }));
    expect(await oracle.ask(site('call'))).toStrictEqual({ kind: 'failed', reason: 'unavailable' });
    expect(() => oracle.change(wp('a.py'), 'late')).not.toThrow();
    expect(changes(fake)).toStrictEqual([]);
    await oracle.close();
  });
});

/** U6c.3c: one scripted child per spawn: its stdout chunks, then its exit, or `never`. */
interface VersionScript {
  readonly chunks?: readonly string[];
  readonly exit: number | null | 'never';
  readonly throws?: true;
}

function versionHost(script: VersionScript) {
  const spawns: { command: string; args: readonly string[]; options: unknown }[] = [];
  const state = { kills: 0 };
  const host: ProcessHost = {
    spawn(command, args, spawnOptions) {
      spawns.push({ command, args: [...args], options: spawnOptions });
      if (script.throws === true) throw new Error('spawn EACCES');
      const out: ((chunk: Uint8Array) => void)[] = [];
      const exits: ((code: number | null) => void)[] = [];
      let alive = true;
      const exit = (code: number | null): void => {
        if (!alive) return;
        alive = false;
        for (const listener of exits) listener(code);
      };
      setTimeout(() => {
        for (const chunk of script.chunks ?? []) {
          for (const listener of out) listener(new TextEncoder().encode(chunk));
        }
        if (script.exit !== 'never') exit(script.exit);
      }, 0);
      return {
        write() {},
        onStdout: (listener) => out.push(listener),
        onExit: (listener) => exits.push(listener),
        kill() {
          if (alive) state.kills += 1;
          exit(null);
        },
      };
    },
  };
  return { host, spawns, state };
}

const LANGSERVER = '/opt/bp/bin/basedpyright-langserver';
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('oracleVersion (U6c.3c, decisions 154(5) and 159)', () => {
  it('asks the basedpyright beside the server for --version and joins its lines', async () => {
    const v = versionHost({
      chunks: ['basedpyright 1.40.2\nbased on ', 'pyright 1.1.414\n'],
      exit: 0,
    });
    expect(await oracleVersion(v.host, LANGSERVER, 1000)).toBe(
      'basedpyright 1.40.2; based on pyright 1.1.414',
    );
    expect(v.spawns).toStrictEqual([
      { command: '/opt/bp/bin/basedpyright', args: ['--version'], options: undefined },
    ]);
    expect(v.state.kills).toBe(0);
  });

  it('trims each line, drops blank ones, and reads CRLF', async () => {
    const v = versionHost({
      chunks: [' basedpyright 1.40.2 \r\n\r\n  based on pyright 1.40.2\r\n'],
      exit: 0,
    });
    expect(await oracleVersion(v.host, LANGSERVER, 1000)).toBe(
      'basedpyright 1.40.2; based on pyright 1.40.2',
    );
  });

  it.each<[string, VersionScript]>([
    ['a non-zero exit', { chunks: ['basedpyright 1.40.2\n'], exit: 1 }],
    ['a failed spawn (a null exit)', { exit: null }],
    ['only blank output', { chunks: [' \r\n\n  '], exit: 0 }],
    ['a spawn that throws', { throws: true, exit: 0 }],
    // Round two (review A7): a null exit is a failure even after output.
    ['a null exit after output', { chunks: ['basedpyright 1.40.2\n'], exit: null }],
  ])('%s is unavailable', async (_name, script) => {
    expect(await oracleVersion(versionHost(script).host, LANGSERVER, 1000)).toBe('unavailable');
  });

  it('no exit within timeoutMs is unavailable, and the child is killed', async () => {
    const v = versionHost({ chunks: ['basedpyright 1.40.2\n'], exit: 'never' });
    expect(await oracleVersion(v.host, LANGSERVER, 30)).toBe('unavailable');
    expect(v.state.kills).toBe(1);
  });

  it('runs a real sibling through nodeProcessHost', async () => {
    const dir = realpathSync(await mkdtemp(join(tmpdir(), 'cpg-version-')));
    dirs.push(dir);
    const script = join(dir, 'basedpyright');
    await writeFile(
      script,
      [
        '#!/bin/sh',
        '[ "$1" = "--version" ] || exit 7',
        "printf 'basedpyright 1.40.2\\nbased on pyright 1.1.414\\n'",
        '',
      ].join('\n'),
    );
    await chmod(script, 0o755);
    expect(
      await oracleVersion(nodeProcessHost(), join(dir, 'basedpyright-langserver'), 10_000),
    ).toBe('basedpyright 1.40.2; based on pyright 1.1.414');
  });
});
