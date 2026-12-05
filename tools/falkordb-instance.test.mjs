// tools/falkordb-instance.mjs and tools/lib/compose-instance.mjs (U5.1.3). Sources: the U5.1.3
// acceptance (cpg-test 6381 in-memory, cpg-dev 6382 AOF+RDB, the nonce handshake), the four steps
// of 27361a3 tools/lib/compose-instance.ts, the archive's dev-down double gate (--destroy AND
// CPG_DEV_DB_DESTROY=1), and the RESP2 wire format (redis.io protocol spec). Docker, the clock and
// the record file are faked; the one socket test dials a node:net server on an OS-chosen port.
// Nothing here runs docker or touches 6379, 6381 or 6382. Sprint 89h (owner decision 268): the
// harness port CPG_TEST_FALKORDB_PORT picks (6381 unset; 6383, 6384, 6385), each its own compose
// project, Browser port and record, and the three variables docker/falkordb.yml requires passed to
// every compose call; expected values from the brief and tools/lib/harness-ports.mjs's table.

import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, parseArgs, RECORD_FILES, specFor } from './falkordb-instance.mjs';
import {
  assertSpec,
  bringUpComposeInstance,
  ComposeInstanceError,
  composeArgs,
  defaultDeps,
  encodeCommand,
  FORBIDDEN_PORT,
  instanceRecord,
  parseReply,
  publishedPort,
  RespError,
  sendRespCommand,
  takeDownComposeInstance,
} from './lib/compose-instance.mjs';

const ROOT = '/repo';
const p = (s) => parseReply(Buffer.from(s))?.value;
const CID = 'c0ffee0123456789abcdef';
const NONCE = 'n'.repeat(32);

describe('parseArgs', () => {
  it('reads <up|down> <test|dev>, and --destroy only with down dev', () => {
    expect(parseArgs(['up', 'test'])).toEqual({ action: 'up', instance: 'test', destroy: false });
    expect(parseArgs(['down', 'dev', '--destroy'])).toEqual({
      action: 'down',
      instance: 'dev',
      destroy: true,
    });
    expect(parseArgs(['--destroy', 'down', 'dev'])).toMatchObject({ destroy: true });
  });

  it('names what is wrong', () => {
    expect(parseArgs([])).toEqual({ error: 'expected exactly <up|down> <test|dev>' });
    expect(parseArgs(['up', 'test', 'extra'])).toEqual({
      error: 'expected exactly <up|down> <test|dev>',
    });
    expect(parseArgs(['start', 'test'])).toEqual({ error: "unknown action 'start'" });
    expect(parseArgs(['up', 'prod'])).toEqual({ error: "unknown instance 'prod'" });
    expect(parseArgs(['up', 'test', '--force'])).toEqual({ error: "unknown flag '--force'" });
    for (const argv of [
      ['up', 'dev', '--destroy'],
      ['down', 'test', '--destroy'],
    ]) {
      expect(parseArgs(argv)).toEqual({ error: '--destroy applies only to `down dev`' });
    }
  });
});

describe('specFor', () => {
  it('test: docker/falkordb.yml, project cpg-test, 127.0.0.1:6381, the harness nonce key', () => {
    expect(specFor('test', ROOT)).toMatchObject({
      composeFile: '/repo/docker/falkordb.yml',
      project: 'cpg-test',
      service: 'falkordb',
      target: { host: '127.0.0.1', port: 6381 },
      nonceKey: 'cpg:harness:instance',
      instanceFile: '/repo/node_modules/.cache/cpg/falkordb-test.json',
    });
  });

  it('dev: docker/falkordb.dev.yml, project cpg-dev, 127.0.0.1:6382, its own nonce key', () => {
    expect(specFor('dev', ROOT)).toMatchObject({
      composeFile: '/repo/docker/falkordb.dev.yml',
      project: 'cpg-dev',
      target: { host: '127.0.0.1', port: 6382 },
      nonceKey: 'cpg:dev:instance',
      instanceFile: '/repo/node_modules/.cache/cpg/falkordb-dev.json',
    });
    expect(RECORD_FILES).toEqual({
      test: 'node_modules/.cache/cpg/falkordb-test.json',
      dev: 'node_modules/.cache/cpg/falkordb-dev.json',
    });
  });

  it('every spec is valid and none is 6379; an unknown instance throws', () => {
    for (const name of ['test', 'dev']) {
      const spec = specFor(name, ROOT);
      expect(() => assertSpec(spec)).not.toThrow();
      expect(spec.target.port).not.toBe(6379);
    }
    expect(() => specFor('prod', ROOT)).toThrow("unknown instance 'prod'");
  });
});

describe('RESP', () => {
  it('encodes a command as an array of bulk strings with byte lengths', () => {
    expect(encodeCommand(['GET', 'k'])).toBe('*2\r\n$3\r\nGET\r\n$1\r\nk\r\n');
    expect(encodeCommand(['SET', 'é', ''])).toBe('*3\r\n$3\r\nSET\r\n$2\r\né\r\n$0\r\n\r\n');
  });

  it('parses each reply type, and waits for a whole reply', () => {
    expect(p('+PONG\r\n')).toBe('PONG');
    expect(p(':42\r\n')).toBe(42);
    expect(p('$3\r\nabc\r\n')).toBe('abc');
    expect(p('$-1\r\n')).toBe(null);
    expect(p('*-1\r\n')).toBe(null);
    expect(p('*2\r\n$1\r\na\r\n:1\r\n')).toEqual(['a', 1]);
    expect(p('*1\r\n*1\r\n+x\r\n')).toEqual([['x']]);
    const err = p('-ERR wrong\r\n');
    expect(err).toBeInstanceOf(RespError);
    expect(err.message).toBe('ERR wrong');
    for (const partial of ['', '+PON', '$3\r\nab', '$3\r\nabc', '*2\r\n$1\r\na\r\n']) {
      expect(parseReply(Buffer.from(partial))).toBeUndefined();
    }
    expect(parseReply(Buffer.from('$1\r\nx\r\n+OK\r\n'))).toEqual({ value: 'x', end: 7 });
    expect(parseReply(Buffer.from('$1\r\nx\r\n+OK\r\n'), 7)).toEqual({ value: 'OK', end: 12 });
    expect(() => parseReply(Buffer.from('?x\r\n'))).toThrow("unexpected RESP type byte '?'");
  });

  describe('sendRespCommand over a local fake server', () => {
    let server;
    afterEach(() => server?.close());

    /** Answers each command in `script` order with the given raw replies, split across writes. */
    const serve = (replies) =>
      new Promise((resolve) => {
        const seen = [];
        server = createServer((socket) => {
          socket.on('data', (chunk) => {
            seen.push(chunk.toString());
            const all = replies.join('');
            socket.write(all.slice(0, 3));
            setTimeout(() => socket.write(all.slice(3)), 5);
          });
        });
        server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, seen }));
      });

    it('sends AUTH first when there is a password and resolves the last reply', async () => {
      const { port, seen } = await serve(['+OK\r\n', '$5\r\nnonce\r\n']);
      const value = await sendRespCommand({ host: '127.0.0.1', port, password: 'pw' }, [
        'GET',
        'cpg:harness:instance',
      ]);
      expect(value).toBe('nonce');
      expect(seen.join('')).toBe(
        encodeCommand(['AUTH', 'pw']) + encodeCommand(['GET', 'cpg:harness:instance']),
      );
    });

    it('rejects an error reply', async () => {
      const { port } = await serve(['-NOAUTH Authentication required.\r\n']);
      await expect(sendRespCommand({ host: '127.0.0.1', port }, ['PING'])).rejects.toThrow(
        'NOAUTH Authentication required.',
      );
    });

    it('rejects a closed port', async () => {
      const { port } = await serve([]);
      await new Promise((r) => server.close(r));
      server = undefined;
      await expect(sendRespCommand({ host: '127.0.0.1', port }, ['PING'])).rejects.toThrow(
        'ECONNREFUSED',
      );
    });
  });

  it('refuses port 6379 before dialling', () => {
    expect(FORBIDDEN_PORT).toBe(6379);
    expect(() => sendRespCommand({ host: '127.0.0.1', port: 6379 }, ['PING'])).toThrow(
      "port 6379 belongs to the owner's FalkorDB",
    );
  });
});

describe('compose helpers', () => {
  it('reads the published host port from the first line of `docker compose port`', () => {
    expect(publishedPort('127.0.0.1:6381\n')).toBe(6381);
    expect(publishedPort('[::]:6382')).toBe(6382);
    expect(publishedPort('0.0.0.0:6381\n[::]:6381\n')).toBe(6381);
    expect(publishedPort('')).toBeUndefined();
    expect(publishedPort('no port here')).toBeUndefined();
  });

  it('pins the compose project on every command', () => {
    expect(composeArgs({ composeFile: 'f.yml', project: 'cpg-test' }, 'up', '-d')).toEqual([
      'compose',
      '-f',
      'f.yml',
      '-p',
      'cpg-test',
      'up',
      '-d',
    ]);
  });

  it('refuses a spec missing a field, with no target, or on 6379', () => {
    const spec = specFor('test', ROOT);
    expect(() => assertSpec({ ...spec, nonceKey: '' })).toThrow("'nonceKey' is required");
    expect(() => assertSpec({ ...spec, project: undefined })).toThrow("'project' is required");
    expect(() => assertSpec({ ...spec, target: undefined })).toThrow('target { host, port }');
    expect(() => assertSpec({ ...spec, target: { host: 'h', port: 0 } })).toThrow('target');
    expect(() => assertSpec({ ...spec, target: { host: 'h', port: 6379 } })).toThrow(
      "port 6379 belongs to the owner's FalkorDB",
    );
    expect(() => assertSpec(undefined)).toThrow("'label' is required");
  });

  it('builds the instance record from the target', () => {
    expect(
      instanceRecord({
        nonce: NONCE,
        target: { host: '127.0.0.1', port: 6381, password: 'never-recorded' },
        containerId: CID,
        image: 'falkordb/falkordb:v4.20.4',
        startedAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toEqual({
      nonce: NONCE,
      host: '127.0.0.1',
      port: 6381,
      containerId: CID,
      image: 'falkordb/falkordb:v4.20.4',
      startedAt: '2026-12-01T00:00:00.000Z',
    });
  });
});

/** A fake docker + network + filesystem. `docker` maps a joined argv prefix to a result. */
function fakeDeps(over = {}) {
  const calls = [];
  /** [argv, env] of every docker call, env being run's or runInherit's third argument. */
  const envs = [];
  const written = [];
  const removed = [];
  const logs = [];
  const sleeps = [];
  let clock = Date.parse('2026-12-01T00:00:00.000Z');
  const docker = {
    'up -d': { code: 0, stdout: '', stderr: '' },
    'ps -q falkordb': { code: 0, stdout: `${CID}\n`, stderr: '' },
    'inspect -f {{.State.Status}}': { code: 0, stdout: 'running\n', stderr: '' },
    'port falkordb 6379': { code: 0, stdout: '127.0.0.1:6381\n', stderr: '' },
    'port falkordb 3000': { code: 0, stdout: '127.0.0.1:3033\n', stderr: '' },
    'exec ': { code: 0, stdout: 'OK\n', stderr: '' },
    'inspect -f {{.Config.Image}}': { code: 0, stdout: 'falkordb/falkordb:v4.20.4\n', stderr: '' },
    'logs ': { code: 0, stdout: 'boom\n', stderr: '' },
    ...over.docker,
  };
  const replies = over.replies ?? { PING: ['PONG'], GET: [NONCE] };
  const deps = {
    run(cmd, args, env) {
      calls.push([cmd, ...args]);
      envs.push([[cmd, ...args], env]);
      const rest = args[0] === 'compose' ? args.slice(5) : args;
      const line = rest.join(' ');
      const key = Object.keys(docker).find((k) => line.startsWith(k));
      if (key === undefined) throw new Error(`unexpected docker call: ${line}`);
      return docker[key];
    },
    runInherit(cmd, args, env) {
      calls.push([cmd, ...args]);
      envs.push([[cmd, ...args], env]);
      return over.downStatus ?? 0;
    },
    async command(target, args) {
      calls.push(['resp', `${target.host}:${target.port}`, ...args]);
      const queue = replies[args[0]];
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return next;
    },
    nonce: () => NONCE,
    now: () => clock,
    async sleep(ms) {
      sleeps.push(ms);
      clock += ms;
    },
    writeRecord: (path, record) => written.push([path, record]),
    removeRecord: (path) => removed.push(path),
    log: (line) => logs.push(line),
  };
  return { deps, calls, envs, written, removed, logs, sleeps };
}

describe('bringUpComposeInstance', () => {
  const spec = specFor('test', ROOT);

  it('runs up, checks running and the port, stamps the nonce inside, reads it back, writes the record', async () => {
    const f = fakeDeps();
    const record = await bringUpComposeInstance(spec, f.deps);
    const expected = {
      nonce: NONCE,
      host: '127.0.0.1',
      port: 6381,
      containerId: CID,
      image: 'falkordb/falkordb:v4.20.4',
      startedAt: '2026-12-01T00:00:00.000Z',
    };
    expect(record).toEqual(expected);
    expect(f.written).toEqual([['/repo/node_modules/.cache/cpg/falkordb-test.json', expected]]);
    const compose = ['docker', 'compose', '-f', '/repo/docker/falkordb.yml', '-p', 'cpg-test'];
    expect(f.calls).toEqual([
      [...compose, 'up', '-d'],
      [...compose, 'ps', '-q', 'falkordb'],
      ['docker', 'inspect', '-f', '{{.State.Status}}', CID],
      [...compose, 'port', 'falkordb', '6379'],
      ['docker', 'exec', CID, 'redis-cli', 'SET', 'cpg:harness:instance', NONCE],
      ['resp', '127.0.0.1:6381', 'PING'],
      ['resp', '127.0.0.1:6381', 'GET', 'cpg:harness:instance'],
      ['docker', 'inspect', '-f', '{{.Config.Image}}', CID],
      [...compose, 'port', 'falkordb', '3000'],
    ]);
    expect(f.logs[1]).toBe(
      'FalkorDB Browser (read-only, cpg_test_* graphs only): http://127.0.0.1:3033',
    );
  });

  const failure = async (over) => {
    const f = fakeDeps(over);
    const error = await bringUpComposeInstance(spec, f.deps).then(
      () => undefined,
      (e) => e,
    );
    expect(error).toBeInstanceOf(ComposeInstanceError);
    expect(f.written).toEqual([]);
    return { message: error.message, f };
  };

  it('a failed up is fatal and names the remedy', async () => {
    const { message } = await failure({
      docker: { 'up -d': { code: 1, stdout: '', stderr: 'port is already allocated\n' } },
    });
    expect(message).toContain('FalkorDB test harness (cpg-test) did not start.');
    expect(message).toContain('exited 1');
    expect(message).toContain('port is already allocated');
    expect(message).toContain(spec.upFailureRemedy);
  });

  it('no container, or one not running, is fatal', async () => {
    expect(
      (await failure({ docker: { 'ps -q falkordb': { code: 0, stdout: '\n', stderr: '' } } }))
        .message,
    ).toContain('compose reports no container for service "falkordb"');
    const exited = await failure({
      docker: { 'inspect -f {{.State.Status}}': { code: 0, stdout: 'exited\n', stderr: '' } },
    });
    expect(exited.message).toContain('is "exited", not "running"');
    expect(exited.message).toContain('boom');
  });

  it('a published port other than the target is fatal', async () => {
    const { message } = await failure({
      docker: { 'port falkordb 6379': { code: 0, stdout: '127.0.0.1:6390\n', stderr: '' } },
    });
    expect(message).toContain('on "127.0.0.1:6390" but the target port is 6381');
    expect(message).toContain(spec.portMismatchRemedy);
  });

  it('a nonce the container would not take is fatal', async () => {
    const { message, f } = await failure({
      docker: { 'exec ': { code: 1, stdout: '', stderr: 'no redis-cli' } },
    });
    expect(message).toContain('could not stamp the provenance nonce');
    expect(f.calls.some((c) => c[0] === 'resp')).toBe(false);
  });

  it('a foreign server on the port (nonce mismatch or unset) is fatal at once, never retried', async () => {
    const other = await failure({ replies: { PING: ['PONG'], GET: ['someone-else'] } });
    expect(other.message).toContain('is NOT the container just started');
    expect(other.message).toContain('read back as "someone-else"');
    expect(other.f.sleeps).toEqual([]);
    const unset = await failure({ replies: { PING: ['PONG'], GET: [null] } });
    expect(unset.message).toContain('read back as unset');
  });

  it('retries a refused connection every 250 ms until ready', async () => {
    const refused = new Error('connect ECONNREFUSED');
    const f = fakeDeps({ replies: { PING: [refused, refused, 'PONG'], GET: [NONCE] } });
    await bringUpComposeInstance(spec, f.deps);
    expect(f.sleeps).toEqual([250, 250]);
    expect(f.written).toHaveLength(1);
  });

  it('gives up after readyTimeoutMs', async () => {
    const refused = new Error('connect ECONNREFUSED');
    const { message, f } = await failure({ replies: { PING: [refused], GET: [NONCE] } });
    expect(message).toContain('gave up waiting for 127.0.0.1:6381 after 30000ms');
    expect(message).toContain('ECONNREFUSED');
    expect(f.sleeps).toHaveLength(121);
  });

  it('refuses a spec on 6379 before any docker call', async () => {
    const f = fakeDeps();
    await expect(
      bringUpComposeInstance({ ...spec, target: { host: '127.0.0.1', port: 6379 } }, f.deps),
    ).rejects.toThrow("port 6379 belongs to the owner's FalkorDB");
    expect(f.calls).toEqual([]);
  });
});

describe('takeDownComposeInstance', () => {
  it('runs down in the pinned project, -v only when destroying, and removes the record', () => {
    const spec = specFor('dev', ROOT);
    const keep = fakeDeps();
    expect(takeDownComposeInstance(spec, { destroy: false }, keep.deps)).toBe(0);
    expect(keep.calls).toEqual([
      ['docker', 'compose', '-f', '/repo/docker/falkordb.dev.yml', '-p', 'cpg-dev', 'down'],
    ]);
    expect(keep.removed).toEqual(['/repo/node_modules/.cache/cpg/falkordb-dev.json']);
    const gone = fakeDeps({ downStatus: 3 });
    expect(takeDownComposeInstance(spec, { destroy: true }, gone.deps)).toBe(3);
    expect(gone.calls[0].at(-1)).toBe('-v');
  });
});

const io = (f, env = {}) => {
  const err = [];
  return { err, opts: { env, root: ROOT, deps: f.deps, stderr: (s) => err.push(s) } };
};

describe('main', () => {
  it('a usage error exits 2 with the usage line', async () => {
    const f = fakeDeps();
    const { err, opts } = io(f);
    expect(await main(['up'], opts)).toBe(2);
    expect(err.join('')).toContain('usage: node tools/falkordb-instance.mjs');
    expect(f.calls).toEqual([]);
  });

  it('down test always drops volumes; down dev keeps them', async () => {
    const t = fakeDeps();
    expect(await main(['down', 'test'], io(t).opts)).toBe(0);
    expect(t.calls[0].slice(-2)).toEqual(['down', '-v']);
    const d = fakeDeps();
    expect(await main(['down', 'dev'], io(d).opts)).toBe(0);
    expect(d.calls[0].at(-1)).toBe('down');
  });

  it('down dev --destroy needs CPG_DEV_DB_DESTROY=1 as well', async () => {
    const refused = fakeDeps();
    const r = io(refused);
    expect(await main(['down', 'dev', '--destroy'], r.opts)).toBe(1);
    expect(r.err.join('')).toContain('requires CPG_DEV_DB_DESTROY=1');
    expect(refused.calls).toEqual([]);
    const ok = fakeDeps();
    expect(await main(['down', 'dev', '--destroy'], io(ok, { CPG_DEV_DB_DESTROY: '1' }).opts)).toBe(
      0,
    );
    expect(ok.calls[0].slice(-2)).toEqual(['down', '-v']);
  });

  it('up exits 0 on success and 1 with the reason when the handshake fails', async () => {
    expect(await main(['up', 'test'], io(fakeDeps()).opts)).toBe(0);
    const bad = fakeDeps({ replies: { PING: ['PONG'], GET: ['x'] } });
    const b = io(bad);
    expect(await main(['up', 'test'], b.opts)).toBe(1);
    expect(b.err.join('')).toContain('is NOT the container just started');
  });
});

const REFUSED = (shown) =>
  `falkordb-instance: CPG_TEST_FALKORDB_PORT=${shown} is not a harness port: unset it for 6381 ` +
  '(the default), or set 6383, 6384 or 6385\n';
/** The variables docker/falkordb.yml requires, for one harness port. */
const composeEnv = (project, port, ui) => ({
  CPG_TEST_COMPOSE_PROJECT: project,
  CPG_TEST_COMPOSE_PORT: port,
  CPG_TEST_COMPOSE_UI_PORT: ui,
});
const ENV_6381 = composeEnv('cpg-test', '6381', '3033');
const ENV_6384 = composeEnv('cpg-test-6384', '6384', '3036');
/** Fake docker answers for an instance published on `port` with its Browser on `ui`. */
const publishedOn = (port, ui) => ({
  docker: {
    'port falkordb 6379': { code: 0, stdout: `127.0.0.1:${port}\n`, stderr: '' },
    'port falkordb 3000': { code: 0, stdout: `127.0.0.1:${ui}\n`, stderr: '' },
  },
});

describe('the harness port (sprint 89h)', () => {
  it('specFor test defaults to 6381 with every name it had, and the compose variables', () => {
    const spec = specFor('test', ROOT);
    expect(spec).toMatchObject({
      label: 'test harness (cpg-test)',
      project: 'cpg-test',
      target: { host: '127.0.0.1', port: 6381 },
      instanceFile: '/repo/node_modules/.cache/cpg/falkordb-test.json',
    });
    expect(spec.composeEnv).toStrictEqual(ENV_6381);
  });

  it.each([
    [6383, '3035'],
    [6384, '3036'],
    [6385, '3037'],
  ])('specFor test on %i: its own project, record, Browser port and remedies', (port, ui) => {
    const spec = specFor('test', ROOT, port);
    expect(spec).toMatchObject({
      label: `test harness (cpg-test-${port})`,
      composeFile: '/repo/docker/falkordb.yml',
      project: `cpg-test-${port}`,
      service: 'falkordb',
      target: { host: '127.0.0.1', port },
      nonceKey: 'cpg:harness:instance',
      instanceFile: `/repo/node_modules/.cache/cpg/falkordb-test-${port}.json`,
    });
    expect(spec.composeEnv).toStrictEqual(composeEnv(`cpg-test-${port}`, String(port), ui));
    expect(spec.upFailureRemedy).toContain(`another container owns ${port}.`);
    expect(spec.portMismatchRemedy).toContain(String(port));
    expect(spec.portMismatchRemedy).not.toContain('6381');
    expect(() => assertSpec(spec)).not.toThrow();
  });

  it('specFor test refuses a port off the list; dev ignores the port and has no compose variables', () => {
    for (const port of [6379, 6380, 6382, 6386]) {
      expect(() => specFor('test', ROOT, port)).toThrow(`${port} is not a harness port`);
    }
    const dev = specFor('dev', ROOT, 6383);
    expect(dev).toMatchObject({ project: 'cpg-dev', target: { host: '127.0.0.1', port: 6382 } });
    expect(dev.composeEnv).toBeUndefined();
  });

  it('assertSpec takes composeEnv only as names mapped to strings', () => {
    const spec = specFor('test', ROOT);
    expect(() => assertSpec({ ...spec, composeEnv: undefined })).not.toThrow();
    for (const bad of [null, 'CPG_TEST_COMPOSE_PORT=6383', { CPG_TEST_COMPOSE_PORT: 6383 }]) {
      expect(() => assertSpec({ ...spec, composeEnv: bad })).toThrow(
        "compose instance spec: 'composeEnv' must map names to strings",
      );
    }
  });

  // Post-implementation (sprint 89h sabotage gap: assertSpec without its array check survived).
  // An array is an object whose values may all be strings, but its names are indices, not variables.
  it('assertSpec refuses composeEnv as an array, even one of strings', () => {
    const spec = specFor('test', ROOT, 6383);
    expect(() => assertSpec({ ...spec, composeEnv: ['CPG_TEST_COMPOSE_PORT=6383'] })).toThrow(
      "compose instance spec: 'composeEnv' must map names to strings",
    );
  });

  it('up on 6384: every compose call carries its variables; the record and the dials are 6384', async () => {
    const f = fakeDeps({ ...publishedOn(6384, 3036), replies: { PING: ['PONG'], GET: [NONCE] } });
    const record = await bringUpComposeInstance(specFor('test', ROOT, 6384), f.deps);
    expect(record).toMatchObject({ host: '127.0.0.1', port: 6384, nonce: NONCE });
    expect(f.written.map(([path]) => path)).toEqual([
      '/repo/node_modules/.cache/cpg/falkordb-test-6384.json',
    ]);
    const composeCalls = f.envs.filter(([argv]) => argv[1] === 'compose');
    expect(composeCalls.map(([argv]) => argv.slice(6).join(' '))).toEqual([
      'up -d',
      'ps -q falkordb',
      'port falkordb 6379',
      'port falkordb 3000',
    ]);
    for (const [argv, env] of composeCalls) {
      expect(argv.slice(0, 6)).toEqual([
        'docker',
        'compose',
        '-f',
        '/repo/docker/falkordb.yml',
        '-p',
        'cpg-test-6384',
      ]);
      expect(env).toStrictEqual(ENV_6384);
    }
    expect(f.calls.filter((c) => c[0] === 'resp').map((c) => c[1])).toEqual([
      '127.0.0.1:6384',
      '127.0.0.1:6384',
    ]);
    expect(f.logs[1]).toBe(
      'FalkorDB Browser (read-only, cpg_test_* graphs only): http://127.0.0.1:3036',
    );
  });

  // Controller C2 (1): db:test:down for one port must leave another port's instance up. Its whole
  // blast radius is one `compose down` naming its own project, and no orphan removal.
  it('down on 6384 names only cpg-test-6384, never removes orphans, and drops only its record', () => {
    const f = fakeDeps();
    expect(takeDownComposeInstance(specFor('test', ROOT, 6384), { destroy: true }, f.deps)).toBe(0);
    expect(f.envs).toStrictEqual([
      [
        [
          'docker',
          'compose',
          '-f',
          '/repo/docker/falkordb.yml',
          '-p',
          'cpg-test-6384',
          'down',
          '-v',
        ],
        ENV_6384,
      ],
    ]);
    expect(f.removed).toEqual(['/repo/node_modules/.cache/cpg/falkordb-test-6384.json']);
    const said = JSON.stringify([f.calls, f.envs]);
    for (const other of [
      'cpg-test-6383',
      'cpg-test-6385',
      '"cpg-test"',
      'remove-orphans',
      '6381',
    ]) {
      expect(said).not.toContain(other);
    }
  });

  it('main refuses a bad CPG_TEST_FALKORDB_PORT for up and down test with exit 2, before any docker call', async () => {
    for (const [argv, value, shown] of [
      [['up', 'test'], '6379', '"6379"'],
      [['down', 'test'], '6382', '"6382"'],
      [['up', 'test'], '', '""'],
      [['down', 'test'], '6383 ', '"6383 "'],
    ]) {
      const f = fakeDeps();
      const { err, opts } = io(f, { CPG_TEST_FALKORDB_PORT: value });
      expect(await main(argv, opts)).toBe(2);
      expect(err.join('')).toBe(REFUSED(shown));
      expect([f.calls, f.written, f.removed]).toEqual([[], [], []]);
    }
  });

  it('main up test on 6383 brings up cpg-test-6383 and records it in its own file', async () => {
    const f = fakeDeps(publishedOn(6383, 3035));
    expect(await main(['up', 'test'], io(f, { CPG_TEST_FALKORDB_PORT: '6383' }).opts)).toBe(0);
    expect(f.calls[0]).toEqual([
      'docker',
      'compose',
      '-f',
      '/repo/docker/falkordb.yml',
      '-p',
      'cpg-test-6383',
      'up',
      '-d',
    ]);
    expect(f.envs[0][1]).toStrictEqual(composeEnv('cpg-test-6383', '6383', '3035'));
    expect(f.written).toEqual([
      [
        '/repo/node_modules/.cache/cpg/falkordb-test-6383.json',
        expect.objectContaining({ host: '127.0.0.1', port: 6383 }),
      ],
    ]);
  });

  it('main down test on 6385 takes down cpg-test-6385 only; unset is cpg-test', async () => {
    const f = fakeDeps();
    expect(await main(['down', 'test'], io(f, { CPG_TEST_FALKORDB_PORT: '6385' }).opts)).toBe(0);
    expect(f.calls).toEqual([
      ['docker', 'compose', '-f', '/repo/docker/falkordb.yml', '-p', 'cpg-test-6385', 'down', '-v'],
    ]);
    expect(f.removed).toEqual(['/repo/node_modules/.cache/cpg/falkordb-test-6385.json']);
    const d = fakeDeps();
    expect(await main(['down', 'test'], io(d).opts)).toBe(0);
    expect(d.calls[0].slice(5)).toEqual(['cpg-test', 'down', '-v']);
    expect(d.envs[0][1]).toStrictEqual(ENV_6381);
  });

  it('dev never reads CPG_TEST_FALKORDB_PORT', async () => {
    const f = fakeDeps();
    expect(await main(['down', 'dev'], io(f, { CPG_TEST_FALKORDB_PORT: '6379' }).opts)).toBe(0);
    expect(f.calls).toEqual([
      ['docker', 'compose', '-f', '/repo/docker/falkordb.dev.yml', '-p', 'cpg-dev', 'down'],
    ]);
  });
});

/** A stray compose variable already exported, and an ambient one the child must keep. */
function stray() {
  vi.stubEnv('CPG_TEST_COMPOSE_PORT', '6379');
  vi.stubEnv('CPG_89H_AMBIENT', 'kept');
}

// Round two (both reviews): the real child processes, which every other test fakes. A compose call
// needs this process's environment (PATH, HOME, DOCKER_HOST) with the spec's variables on top, and
// those variables must win over a stray one already exported; for down as for up.
describe('defaultDeps: the compose variables reach the real child', () => {
  afterEach(() => vi.unstubAllEnvs());
  const ENV = { CPG_TEST_COMPOSE_PORT: '6384' };

  it('run: the child sees the variables over this process environment, which it keeps', () => {
    stray();
    const script =
      'process.stdout.write(JSON.stringify([process.env.CPG_TEST_COMPOSE_PORT, ' +
      'process.env.CPG_89H_AMBIENT, typeof process.env.PATH]))';
    expect(defaultDeps.run(process.execPath, ['-e', script], ENV)).toMatchObject({
      code: 0,
      stdout: '["6384","kept","string"]',
    });
  });

  it('runInherit: the same, seen through the exit status', () => {
    stray();
    const script =
      "process.exit(process.env.CPG_TEST_COMPOSE_PORT === '6384' && " +
      "process.env.CPG_89H_AMBIENT === 'kept' && typeof process.env.PATH === 'string' ? 0 : 3)";
    expect(defaultDeps.runInherit(process.execPath, ['-e', script], ENV)).toBe(0);
  });
});
