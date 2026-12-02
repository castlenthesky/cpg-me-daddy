// startFalkorService: server first, then ONE client on the endpoint it bound, then the services
// (27361a3 service.ts). Remote mode against a local PONG fake; the connection is an injected fake.

import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { FalkorClient, type FalkorDriver } from './client';
import { defineFalkorConfig, type FalkorConfig } from './config';
import { startFalkorService } from './service';
import { AdminService } from './services/admin';
import { GraphService } from './services/graph';
import type { ServerEndpoint } from './server/types';

class FakeClient extends FalkorClient {
  static make(events: string[], closeFails = false): FakeClient {
    const driver: FalkorDriver = {
      query: async () => ({ metadata: [] }),
      roQuery: async () => ({ data: [{ c: 3 }], metadata: [] }),
      explain: async () => [],
      deleteGraph: async () => undefined,
      sendCommand: async () => undefined,
      list: async () => [],
      isOpen: () => true,
      close: async () => {
        events.push('client.close');
        if (closeFails) throw new Error('close failed');
      },
    };
    return new FakeClient('g', driver, 100, 200, refuseDial);
  }
}

/** The dial of a client these tests never expect to re-dial. */
function refuseDial(): Promise<FalkorDriver> {
  return Promise.reject(new Error('unexpected dial'));
}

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

const config = (port: number): FalkorConfig =>
  defineFalkorConfig({ connection: { graph: 'g', port }, server: { connectTimeoutMs: 500 } });

describe('startFalkorService', () => {
  test('connects one client to the bound endpoint and wires the services over it', async () => {
    const port = await startPongFake();
    const events: string[] = [];
    const seen: ServerEndpoint[] = [];
    const cfg = config(port);
    const service = await startFalkorService(cfg, {
      connect: async (c, endpoint) => {
        expect(c).toBe(cfg);
        seen.push(endpoint);
        return FakeClient.make(events);
      },
    });
    expect(seen).toEqual([{ host: '127.0.0.1', port }]);
    expect(service.endpoint).toEqual({ host: '127.0.0.1', port });
    expect(service.config).toBe(cfg);
    expect(service.graph).toBeInstanceOf(GraphService);
    expect(service.admin).toBeInstanceOf(AdminService);
    expect(service.graph.name).toBe('g');
    expect(await service.graph.scalar('MATCH (n) RETURN count(n)')).toBe(3);
    await service.close();
    expect(events).toEqual(['client.close']);
  });

  test('an unreachable remote rejects before any connect is attempted', async () => {
    const free = await startPongFake();
    servers.splice(0).forEach((s) => s.close());
    let connected = false;
    await expect(
      startFalkorService(config(free), {
        connect: async () => {
          connected = true;
          return FakeClient.make([]);
        },
      }),
    ).rejects.toMatchObject({ code: 'remote_unreachable' });
    expect(connected).toBe(false);
  });

  test('a failed connect stops the server it started and propagates the error', async () => {
    const port = await startPongFake();
    const messages: string[] = [];
    const cfg = defineFalkorConfig({
      connection: { graph: 'g', port },
      server: { mode: 'docker', readyTimeoutMs: 1_000, connectTimeoutMs: 100 },
    });
    const run = async (_bin: string, args: readonly string[]) => {
      messages.push(args[0] ?? '');
      return { code: 0, stdout: 'cid\n', stderr: '' };
    };
    await expect(
      startFalkorService(cfg, {
        run,
        connect: async () => {
          throw new Error('connect refused');
        },
      }),
    ).rejects.toThrow('connect refused');
    expect(messages).toEqual(['run', 'rm']);
  });

  test('without an injected connect, the real client dials the bound endpoint', async () => {
    const sockets = new Set<Socket>();
    const seen: string[] = [];
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      let buf = '';
      socket.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        // Complete RESP arrays of bulk strings; ASCII only in this test.
        for (;;) {
          const m = /^\*(\d+)\r\n/.exec(buf);
          if (m === null) return;
          let p = m[0].length;
          const args: string[] = [];
          for (let i = 0; i < Number(m[1]); i += 1) {
            const l = /^\$(\d+)\r\n/.exec(buf.slice(p));
            if (l === null || buf.length < p + l[0].length + Number(l[1]) + 2) return;
            args.push(buf.slice(p + l[0].length, p + l[0].length + Number(l[1])));
            p += l[0].length + Number(l[1]) + 2;
          }
          buf = buf.slice(p);
          const cmd = (args[0] ?? '').toUpperCase();
          seen.push(cmd);
          if (cmd === 'PING') socket.write('+PONG\r\n');
          else if (cmd === 'INFO') socket.write('$21\r\nredis_mode:standalone\r\n');
          else socket.write('+OK\r\n');
        }
      });
    });
    server.on('close', () => sockets.forEach((s) => s.destroy()));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    servers.push(server);
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('fake did not bind');
    const service = await startFalkorService(config(address.port));
    expect(service.client).toBeInstanceOf(FalkorClient);
    expect(service.client.graphName).toBe('g');
    await service.close();
    expect(seen[0]).toBe('PING');
    expect(seen).toContain('INFO');
  });

  test('close stops the server even when closing the client fails', async () => {
    const port = await startPongFake();
    const calls: string[] = [];
    const cfg = defineFalkorConfig({
      connection: { graph: 'g', port },
      server: { mode: 'docker', readyTimeoutMs: 1_000, connectTimeoutMs: 100 },
    });
    const service = await startFalkorService(cfg, {
      run: async (_bin, args) => {
        calls.push(args[0] ?? '');
        return { code: 0, stdout: 'cid', stderr: '' };
      },
      connect: async () => FakeClient.make(calls, true),
    });
    await expect(service.close()).rejects.toThrow('close failed');
    expect(calls).toEqual(['run', 'client.close', 'rm']);
  });
});
