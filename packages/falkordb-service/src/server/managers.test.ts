// Server managers, the server sub-service and the remedies (27361a3 test/unit/server/managers.test.ts
// minus spawned, ND-2). Remote talks to a local PONG fake; docker runs a stand-in `docker` shell
// script written to a temp dir, so no Docker daemon and no real FalkorDB is touched.

import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { type FalkorBranding, type FalkorConfig, defineFalkorConfig } from '../config';
import { DockerServerManager, detectDocker } from './docker';
import { ServerService, createServerManager } from './index';
import { findFreePort } from './redis';
import {
  dockerMissingRemedy,
  dockerStartRemedy,
  notReadyRemedy,
  remoteUnreachableRemedy,
  unsupportedModeRemedy,
} from './remedies';
import { RemoteServerManager } from './remote';
import { isServerError } from './types';

const CPG: FalkorBranding = {
  productName: 'cpg',
  modeSetting: '`store.falkor.mode`',
  hostSetting: '`store.falkor.host`',
  portSetting: '`store.falkor.port`',
};

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.close();
    // oxlint-disable-next-line no-await-in-loop -- one server after the other
    await once(s, 'close');
  }
});

async function startPongFake(): Promise<number> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', () => socket.write('+PONG\r\n'));
  });
  server.on('close', () => sockets.forEach((s) => s.destroy()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fake did not bind');
  return address.port;
}

const remote = (port: number, connectTimeoutMs = 1_000): FalkorConfig =>
  defineFalkorConfig({
    branding: CPG,
    connection: { graph: 'g', port },
    server: { mode: 'remote', connectTimeoutMs },
  });

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('remedies', () => {
  const all = [
    unsupportedModeRemedy(CPG, 'spawned'),
    dockerMissingRemedy(CPG),
    dockerStartRemedy(CPG),
    remoteUnreachableRemedy(CPG),
    notReadyRemedy(CPG),
  ];

  test('every remedy is something an installed user can do: no repo script, no spawned mode', () => {
    for (const r of all) {
      expect(r).not.toMatch(/bun run|npm|npx/);
      expect(r).not.toMatch(/`spawned`/);
    }
  });

  test('each names the host setting it asks the user to change', () => {
    expect(unsupportedModeRemedy(CPG, 'spawned')).toContain("no 'spawned' mode");
    expect(unsupportedModeRemedy(CPG, 'spawned')).toContain('`store.falkor.mode` to `docker`');
    expect(unsupportedModeRemedy(CPG, 'spawned')).toContain('`remote`');
    expect(dockerMissingRemedy(CPG)).toContain('Install Docker');
    expect(dockerMissingRemedy(CPG)).toContain('`store.falkor.mode` to `remote`');
    expect(dockerStartRemedy(CPG)).toContain('`store.falkor.mode` to `remote`');
    expect(remoteUnreachableRemedy(CPG)).toContain('`store.falkor.host` / `store.falkor.port`');
    expect(remoteUnreachableRemedy(CPG)).toContain('`store.falkor.mode` to `docker`');
    expect(notReadyRemedy(CPG)).toContain('`store.falkor.port`');
  });
});

describe('createServerManager', () => {
  test('builds the implementation named by the configured mode', () => {
    const r = createServerManager(remote(1));
    expect(r).toBeInstanceOf(RemoteServerManager);
    expect(r.mode).toBe('remote');
    const d = createServerManager(
      defineFalkorConfig({ server: { mode: 'docker' }, connection: { graph: 'g' } }),
    );
    expect(d).toBeInstanceOf(DockerServerManager);
    expect(d.mode).toBe('docker');
  });

  test('an untyped spawned mode is ServerError(unsupported_mode) pointing at docker', () => {
    const base = remote(1);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an untyped caller, on purpose.
    const forged = {
      ...base,
      server: { ...base.server, mode: 'spawned' },
    } as unknown as FalkorConfig;
    let error: unknown;
    try {
      createServerManager(forged);
    } catch (e) {
      error = e;
    }
    expect(isServerError(error)).toBe(true);
    if (!isServerError(error)) return;
    expect(error.code).toBe('unsupported_mode');
    expect(error.remedy).toContain('`store.falkor.mode` to `docker`');
  });
});

describe('RemoteServerManager', () => {
  test('connects to a reachable server and owns no lifecycle', async () => {
    const port = await startPongFake();
    const handle = await new RemoteServerManager(remote(port)).start();
    expect(handle.mode).toBe('remote');
    expect(handle.endpoint).toEqual({ host: '127.0.0.1', port });
    expect(handle.runtimeId).toBeUndefined();
    await handle.stop();
    // stop() was a no-op: the server still answers.
    expect((await new RemoteServerManager(remote(port)).start()).endpoint.port).toBe(port);
  });

  test('a password-protected remote is probed with AUTH first', async () => {
    const port = await startPongFake();
    const config = defineFalkorConfig({
      connection: { graph: 'g', port, password: 'pw' },
      server: { connectTimeoutMs: 1_000 },
    });
    // The fake answers every write +PONG: AUTH's +PONG is not an error, PING's is the answer.
    expect((await new RemoteServerManager(config).start()).endpoint).toEqual({
      host: '127.0.0.1',
      port,
    });
  });

  test('an unreachable remote fails clearly and fast, naming the host settings', async () => {
    const port = await findFreePort();
    const started = Date.now();
    const error = await caught(new RemoteServerManager(remote(port, 500)).start());
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(isServerError(error)).toBe(true);
    if (!isServerError(error)) return;
    expect(error.code).toBe('remote_unreachable');
    expect(error.message).toContain(String(port));
    expect(error.remedy).toContain('`store.falkor.host`');
  });
});

describe('ServerService', () => {
  test('mode, memoized start, endpoint, idempotent stop', async () => {
    const port = await startPongFake();
    const service = new ServerService(remote(port));
    expect(service.mode).toBe('remote');
    expect(service.endpoint).toBeUndefined();
    const first = await service.start();
    expect(await service.start()).toBe(first);
    expect(service.endpoint).toEqual({ host: '127.0.0.1', port });
    await service.stop();
    await service.stop();
    expect(service.endpoint).toBeUndefined();
  });
});

const docker = (dockerPath: string, port?: number, readyTimeoutMs = 2_000): FalkorConfig =>
  defineFalkorConfig({
    branding: CPG,
    connection: { graph: 'g', ...(port === undefined ? {} : { port }) },
    server: {
      mode: 'docker',
      dockerPath,
      readyTimeoutMs,
      connectTimeoutMs: 100,
      runArgs: ['--memory', '1g'],
    },
  });

describe('docker (stand-in docker script)', () => {
  let dir = '';
  let log = '';
  let fakeDocker = '';
  let failingDocker = '';
  let versionless = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cpg-falkor-docker-'));
    log = join(dir, 'calls.log');
    fakeDocker = join(dir, 'docker');
    failingDocker = join(dir, 'docker-fails');
    versionless = join(dir, 'docker-silent');
    await writeFile(
      fakeDocker,
      [
        '#!/bin/sh',
        `echo "$*" >> '${log}'`,
        'case "$1" in',
        '  --version) echo "Docker version 27.0.3, build 7d4bcd8"; echo second line ;;',
        '  run) echo "c0ffee1234567890abcdef" ;;',
        '  rm) echo "$3" ;;',
        '  *) exit 1 ;;',
        'esac',
        '',
      ].join('\n'),
    );
    await writeFile(failingDocker, '#!/bin/sh\necho "pull access denied" >&2\nexit 125\n');
    await writeFile(versionless, '#!/bin/sh\nexit 0\n');
    await Promise.all([fakeDocker, failingDocker, versionless].map((f) => chmod(f, 0o755)));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  afterEach(async () => {
    await rm(log, { force: true });
  });

  test('detectDocker returns the first version line', async () => {
    expect(await detectDocker(fakeDocker)).toBe('Docker version 27.0.3, build 7d4bcd8');
  });

  test('detectDocker is undefined, never a throw, when docker is absent, fails or prints nothing', async () => {
    expect(await detectDocker(join(dir, 'absent'))).toBeUndefined();
    expect(await detectDocker(failingDocker)).toBeUndefined();
    expect(await detectDocker(versionless)).toBeUndefined();
  });

  test('detectDocker with an injected runner that throws is undefined', async () => {
    expect(
      await detectDocker('docker', async () => {
        throw new Error('boom');
      }),
    ).toBeUndefined();
  });

  test('start runs the pinned image on the configured port, waits for PONG, stop removes it once', async () => {
    const port = await startPongFake();
    const messages: string[] = [];
    const handle = await new DockerServerManager(docker(fakeDocker, port), {
      log: (m) => messages.push(m),
    }).start();
    expect(handle.mode).toBe('docker');
    expect(handle.endpoint).toEqual({ host: '127.0.0.1', port });
    expect(handle.runtimeId).toBe('c0ffee1234567890abcdef');
    expect(messages).toEqual([
      `Started falkordb/falkordb:v4.20.4 as c0ffee123456 on 127.0.0.1:${port}`,
    ]);
    await handle.stop();
    await handle.stop();
    expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual([
      `run --detach --rm --publish 127.0.0.1:${port}:6379 --memory 1g falkordb/falkordb:v4.20.4`,
      'rm --force c0ffee1234567890abcdef',
    ]);
  });

  test('port 0 asks the OS for a port; no PONG in time is server_not_ready and the container is removed', async () => {
    const error = await caught(new DockerServerManager(docker(fakeDocker, undefined, 150)).start());
    expect(isServerError(error)).toBe(true);
    if (!isServerError(error)) return;
    expect(error.code).toBe('server_not_ready');
    expect(error.detail).toBe('container c0ffee123456');
    const calls = (await readFile(log, 'utf8')).trim().split('\n');
    expect(calls[0]).toMatch(/^run --detach --rm --publish 127\.0\.0\.1:\d+:6379 /);
    expect(calls[0]).not.toContain('127.0.0.1:0:6379');
    expect(calls[1]).toBe('rm --force c0ffee1234567890abcdef');
  });

  test('a missing docker executable is docker_not_found, not a hang', async () => {
    const error = await caught(new DockerServerManager(docker(join(dir, 'absent'), 1)).start());
    expect(isServerError(error)).toBe(true);
    if (!isServerError(error)) return;
    expect(error.code).toBe('docker_not_found');
    expect(error.remedy).toContain('Install Docker');
    expect(error.remedy).toContain('`remote`');
  });

  test('a failing docker run is server_start_failed with the stderr tail as detail', async () => {
    const error = await caught(new DockerServerManager(docker(failingDocker, 1)).start());
    expect(isServerError(error)).toBe(true);
    if (!isServerError(error)) return;
    expect(error.code).toBe('server_start_failed');
    expect(error.detail).toBe('pull access denied');
    expect(error.remedy).toContain('Docker daemon');
  });

  test('stdout is the detail when stderr is empty (injected runner)', async () => {
    const error = await caught(
      new DockerServerManager(docker('docker', 1), {
        run: async () => ({ code: 1, stdout: 'only stdout\n', stderr: '' }),
      }).start(),
    );
    expect(isServerError(error) && error.detail).toBe('only stdout');
  });

  test('a docker killed by a signal is server_start_failed, not a crash', async () => {
    const killed = join(dir, 'docker-killed');
    await writeFile(killed, '#!/bin/sh\nkill -9 $$\n');
    await chmod(killed, 0o755);
    const error = await caught(new DockerServerManager(docker(killed, 1)).start());
    expect(isServerError(error) && error.code).toBe('server_start_failed');
  });

  test('a password reaches the readiness probe; a failing rm on stop is not an error', async () => {
    const port = await startPongFake();
    const calls: string[][] = [];
    const config = defineFalkorConfig({
      connection: { graph: 'g', port, password: 'pw' },
      server: { mode: 'docker', readyTimeoutMs: 1_000, connectTimeoutMs: 100 },
    });
    const handle = await new DockerServerManager(config, {
      run: async (_bin, args) => {
        calls.push([...args]);
        if (args[0] === 'rm') throw new Error('daemon gone');
        return { code: 0, stdout: 'cid\n', stderr: '' };
      },
    }).start();
    await handle.stop();
    expect(calls.map((c) => c[0])).toEqual(['run', 'rm']);
  });
});
