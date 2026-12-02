// Raw RESP over node:net, for the moments before a client exists: reachability (remote mode, cpg
// doctor) and readiness (docker mode). Ported from 27361a3 services/server/redis.ts minus
// findRedisServer (spawned, ND-2). REAL: every function.

import { connect, createServer } from 'node:net';
import { DEFAULT_BRANDING, type FalkorBranding } from '../config';
import { notReadyRemedy } from './remedies';
import { ServerError } from './types';

export interface CommandOptions {
  readonly host: string;
  readonly port: number;
  readonly password?: string;
  /** Socket timeout for the whole exchange, ms. */
  readonly timeoutMs: number;
}

export interface ReadinessOptions extends CommandOptions {
  /** Overall ceiling on polling PING, ms. */
  readonly readyTimeoutMs: number;
  /** Delay between polls, ms. Default 100. */
  readonly pollIntervalMs?: number;
  /** Names the caller's settings in the not-ready remedy. Default DEFAULT_BRANDING. */
  readonly branding?: FalkorBranding;
  /** Diagnostics attached to the not-ready error (e.g. the container id). */
  readonly detail?: string;
}

/** RESP array-of-bulk-strings encoding of `args`. Lengths are bytes, not characters. */
export function encodeCommand(args: readonly string[]): string {
  // REAL
  let out = `*${args.length}\r\n`;
  for (const arg of args) out += `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`;
  return out;
}

/**
 * Sends one command (AUTH first when a password is set) and resolves the FIRST LINE of its reply
 * (e.g. `+PONG`, `-ERR ...`, `$5`): enough for the probes this file serves; the full RESP client is
 * the driver behind FalkorClient. A failed AUTH rejects. A connection closed without a reply (e.g.
 * SHUTDOWN) resolves ''. Rejects on a socket error or after timeoutMs of silence.
 */
export function sendCommand(args: readonly string[], options: CommandOptions): Promise<string> {
  // REAL
  return new Promise<string>((resolve, reject) => {
    const socket = connect({ host: options.host, port: options.port });
    const pending: string[][] = [];
    if (options.password !== undefined) pending.push(['AUTH', options.password]);
    pending.push([...args]);
    let buffer = '';
    let settled = false;
    const finish = (error: Error | undefined, value = ''): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error === undefined) resolve(value);
      else reject(error);
    };
    const writeNext = (): void => {
      const next = pending[0];
      if (next !== undefined) socket.write(encodeCommand(next));
    };
    socket.setTimeout(options.timeoutMs, () => {
      finish(
        new Error(`no reply from ${options.host}:${options.port} within ${options.timeoutMs} ms`),
      );
    });
    socket.on('error', (error) => finish(error));
    socket.on('connect', writeNext);
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (let end = buffer.indexOf('\r\n'); end !== -1; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const answered = pending.shift();
        if (pending.length === 0) {
          finish(undefined, line);
          return;
        }
        // The only reply read before the last is AUTH's.
        if (answered?.[0] === 'AUTH' && line.startsWith('-')) {
          finish(new Error(`AUTH refused by ${options.host}:${options.port}: ${line.slice(1)}`));
          return;
        }
        writeNext();
      }
    });
    socket.on('close', () => finish(undefined, ''));
  });
}

/** true iff PING answers +PONG within timeoutMs; never throws. */
export async function ping(options: CommandOptions): Promise<boolean> {
  // REAL
  try {
    return (await sendCommand(['PING'], options)) === '+PONG';
  } catch {
    return false;
  }
}

/** Polls ping until it answers or readyTimeoutMs passes; rejects with ServerError('server_not_ready'). */
export async function waitForReady(options: ReadinessOptions): Promise<void> {
  // REAL
  const interval = options.pollIntervalMs ?? 100;
  const deadline = Date.now() + options.readyTimeoutMs;
  for (;;) {
    // A readiness poll is sequential by nature.
    // oxlint-disable-next-line no-await-in-loop
    if (await ping(options)) return;
    if (Date.now() >= deadline) {
      throw new ServerError(
        'server_not_ready',
        `FalkorDB did not answer PING on ${options.host}:${options.port} within ${options.readyTimeoutMs} ms.`,
        {
          remedy: notReadyRemedy(options.branding ?? DEFAULT_BRANDING),
          ...(options.detail === undefined ? {} : { detail: options.detail }),
        },
      );
    }
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, interval));
  }
}

/** A TCP port the OS reports free on `host` (bind :0, read, close). */
export function findFreePort(host = '127.0.0.1'): Promise<number> {
  // REAL
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('could not determine a free port'));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}
