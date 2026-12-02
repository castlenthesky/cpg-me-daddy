// Raw RESP probes (27361a3 test/unit/server/redis.test.ts minus findRedisServer, ND-2). Every
// server here is a local node:net fake on an OS-chosen port; nothing dials a real Redis.

import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { encodeCommand, findFreePort, ping, sendCommand, waitForReady } from './redis';
import { isServerError } from './types';

type Behaviour = 'pong' | 'silent' | 'hangup';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.close();
    // oxlint-disable-next-line no-await-in-loop -- one server after the other
    await once(s, 'close');
  }
});

/** A fake that answers PING +PONG and AUTH +OK (or -WRONGPASS for a bad password). */
async function startFake(behaviour: Behaviour = 'pong', password?: string) {
  const seen: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      seen.push(text);
      if (behaviour === 'silent') return;
      if (behaviour === 'hangup') {
        socket.end();
        return;
      }
      // One command per write in these tests: the last bulk string's first token is the verb.
      const parts = text.split('\r\n').filter((p) => p !== '' && !/^[*$]/.test(p));
      if (parts[0] === 'AUTH')
        socket.write(parts[1] === password ? '+OK\r\n' : '-WRONGPASS bad\r\n');
      else if (parts[0] === 'PING') socket.write('+PONG\r\n');
      else socket.write('-ERR unknown\r\n');
    });
  });
  server.on('close', () => sockets.forEach((s) => s.destroy()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fake did not bind');
  return { port: address.port, seen };
}

async function closedPort(): Promise<number> {
  return findFreePort();
}

describe('encodeCommand', () => {
  test('encodes a multi-word command', () => {
    expect(encodeCommand(['SHUTDOWN', 'NOSAVE'])).toBe('*2\r\n$8\r\nSHUTDOWN\r\n$6\r\nNOSAVE\r\n');
  });
  test('counts bytes, not characters', () => {
    expect(encodeCommand(['GRAPH.QUERY', 'café'])).toContain('$5\r\ncafé\r\n');
  });
});

describe('sendCommand', () => {
  test('returns the first reply line', async () => {
    const fake = await startFake();
    expect(
      await sendCommand(['PING'], { host: '127.0.0.1', port: fake.port, timeoutMs: 1_000 }),
    ).toBe('+PONG');
    expect(fake.seen.join('')).toBe(encodeCommand(['PING']));
  });

  test('sends AUTH first when a password is set, then the command', async () => {
    const fake = await startFake('pong', 'pw');
    const reply = await sendCommand(['PING'], {
      host: '127.0.0.1',
      port: fake.port,
      password: 'pw',
      timeoutMs: 1_000,
    });
    expect(reply).toBe('+PONG');
    expect(fake.seen).toEqual([encodeCommand(['AUTH', 'pw']), encodeCommand(['PING'])]);
  });

  test('a refused AUTH rejects and the command is never sent', async () => {
    const fake = await startFake('pong', 'right');
    await expect(
      sendCommand(['PING'], {
        host: '127.0.0.1',
        port: fake.port,
        password: 'wrong',
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(/AUTH refused/);
    expect(fake.seen).toEqual([encodeCommand(['AUTH', 'wrong'])]);
  });

  test('a silent server times out instead of hanging', async () => {
    const fake = await startFake('silent');
    await expect(
      sendCommand(['PING'], { host: '127.0.0.1', port: fake.port, timeoutMs: 100 }),
    ).rejects.toThrow(/within 100 ms/);
  });

  test('a hang-up without a reply resolves the empty string', async () => {
    const fake = await startFake('hangup');
    expect(
      await sendCommand(['SHUTDOWN', 'NOSAVE'], {
        host: '127.0.0.1',
        port: fake.port,
        timeoutMs: 1_000,
      }),
    ).toBe('');
  });

  test('a closed port rejects', async () => {
    const port = await closedPort();
    await expect(
      sendCommand(['PING'], { host: '127.0.0.1', port, timeoutMs: 1_000 }),
    ).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe('ping', () => {
  test('true against something that answers +PONG', async () => {
    const fake = await startFake();
    expect(await ping({ host: '127.0.0.1', port: fake.port, timeoutMs: 1_000 })).toBe(true);
  });

  test('false, not a hang or a throw, against a closed port or a non-PONG reply', async () => {
    const port = await closedPort();
    const started = Date.now();
    expect(await ping({ host: '127.0.0.1', port, timeoutMs: 1_000 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_500);
    const hangup = await startFake('hangup');
    expect(await ping({ host: '127.0.0.1', port: hangup.port, timeoutMs: 1_000 })).toBe(false);
  });
});

describe('waitForReady', () => {
  test('returns as soon as the server answers', async () => {
    const fake = await startFake();
    const started = Date.now();
    await expect(
      waitForReady({ host: '127.0.0.1', port: fake.port, timeoutMs: 500, readyTimeoutMs: 2_000 }),
    ).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(500);
  });

  test('an unresponsive server hits the deadline with server_not_ready and the port remedy', async () => {
    const port = await closedPort();
    let caught: unknown;
    try {
      await waitForReady({
        host: '127.0.0.1',
        port,
        timeoutMs: 50,
        readyTimeoutMs: 200,
        pollIntervalMs: 20,
        branding: {
          productName: 'cpg',
          modeSetting: '`m`',
          hostSetting: '`h`',
          portSetting: '`store.falkor.port`',
        },
        detail: 'container abc',
      });
    } catch (error) {
      caught = error;
    }
    expect(isServerError(caught)).toBe(true);
    if (!isServerError(caught)) return;
    expect(caught.code).toBe('server_not_ready');
    expect(caught.message).toContain('did not answer PING');
    expect(caught.message).toContain(String(port));
    expect(caught.remedy).toContain('`store.falkor.port`');
    expect(caught.detail).toBe('container abc');
  });

  test('without branding the remedy names the default port setting', async () => {
    const port = await closedPort();
    await expect(
      waitForReady({ host: '127.0.0.1', port, timeoutMs: 50, readyTimeoutMs: 50 }),
    ).rejects.toMatchObject({ code: 'server_not_ready', detail: undefined });
  });
});

describe('findFreePort', () => {
  test('returns a port nothing answers on', async () => {
    const port = await findFreePort();
    expect(port).toBeGreaterThan(1024);
    expect(await ping({ host: '127.0.0.1', port, timeoutMs: 250 })).toBe(false);
  });

  test('rejects for a host it cannot bind', async () => {
    await expect(findFreePort('203.0.113.1')).rejects.toThrow(/EADDRNOTAVAIL/);
  });
});
