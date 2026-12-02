// Test double (U8.1.1): scripted language servers behind an in-memory ProcessHost. Each spawn is a new
// server, numbered from 0. A request is answered by `handle`, a microtask later; every message is
// logged. Nothing here spawns a process, so a failing test leaks nothing.
import type { ProcessHost, SubprocessHandle } from '../src/contract';
import { createFrameDecoder, encodeMessage } from '../src/lsp/framing';

/** Answer a request, fail it, never answer it, or end the server (exit code 1) instead. */
export type Handling =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } }
  | 'hang'
  | 'exit';

/** A request's handling; undefined defers to the default (initialize and shutdown succeed, else null). */
export type Handler = (
  method: string,
  params: unknown,
  server: number,
) => Handling | Promise<Handling> | undefined;

export interface Message {
  readonly server: number;
  readonly method: string;
  readonly params: unknown;
}

export interface FakeServer {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: unknown;
  readonly alive: () => boolean;
  /** Ends the process as the OS would: exit listeners get `code`. */
  readonly exit: (code: number | null) => void;
  /** Writes a message (or raw bytes) to the client's stdout. */
  readonly send: (message: unknown) => void;
  readonly sendBytes: (bytes: Uint8Array) => void;
}

export interface FakeLsp {
  readonly host: ProcessHost;
  readonly servers: FakeServer[];
  readonly requests: Message[];
  readonly notifications: Message[];
  /** The client's answers to requests a server sent. */
  readonly responses: { readonly server: number; readonly id: unknown; readonly result: unknown }[];
  /** `kill <n>` for each kill() of a live server. */
  readonly events: string[];
  /** Definition and typeDefinition requests sent and not yet answered; the most at once. */
  readonly load: { inFlight: number; max: number };
  /** When set, the next spawns throw it (one each) instead of starting a server. */
  spawnErrors: Error[];
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

export function fakeLsp(handle: Handler = () => undefined): FakeLsp {
  const fake: FakeLsp = {
    host: { spawn: (command, args, options) => start(command, args, options) },
    servers: [],
    requests: [],
    notifications: [],
    responses: [],
    events: [],
    load: { inFlight: 0, max: 0 },
    spawnErrors: [],
  };

  function start(command: string, args: readonly string[], options: unknown): SubprocessHandle {
    const thrown = fake.spawnErrors.shift();
    if (thrown !== undefined) throw thrown;
    const index = fake.servers.length;
    const decoder = createFrameDecoder();
    const stdout: ((chunk: Uint8Array) => void)[] = [];
    const exits: ((code: number | null) => void)[] = [];
    let alive = true;
    const server: FakeServer = {
      command,
      args: [...args],
      options,
      alive: () => alive,
      exit(code) {
        if (!alive) return;
        alive = false;
        for (const listener of exits) listener(code);
      },
      send: (message) => server.sendBytes(encodeMessage(message)),
      sendBytes(bytes) {
        if (alive) for (const listener of stdout) listener(bytes);
      },
    };
    fake.servers.push(server);

    async function answer(id: number | string, method: string, params: unknown): Promise<void> {
      const counted =
        method === 'textDocument/definition' || method === 'textDocument/typeDefinition';
      if (counted) {
        fake.load.inFlight += 1;
        fake.load.max = Math.max(fake.load.max, fake.load.inFlight);
      }
      const scripted = await handle(method, params, index);
      const handling: Handling =
        scripted ??
        (method === 'initialize'
          ? {
              result: { capabilities: {}, serverInfo: { name: 'basedpyright', version: '1.40.2' } },
            }
          : { result: null });
      if (counted && handling !== 'hang') fake.load.inFlight -= 1;
      if (handling === 'hang') return;
      if (handling === 'exit') return server.exit(1);
      server.send({ jsonrpc: '2.0', id, ...handling });
    }

    return {
      write(chunk) {
        if (!alive) return;
        for (const event of decoder.push(chunk)) {
          if (event.kind !== 'message' || !isRecord(event.message)) continue;
          const { id, method, params, result } = event.message;
          if (typeof method !== 'string') {
            fake.responses.push({ server: index, id, result });
            continue;
          }
          if (id === undefined) {
            fake.notifications.push({ server: index, method, params });
          } else if (typeof id === 'number' || typeof id === 'string') {
            fake.requests.push({ server: index, method, params });
            void Promise.resolve().then(() => answer(id, method, params));
          }
        }
      },
      onStdout: (listener) => stdout.push(listener),
      onExit: (listener) => exits.push(listener),
      kill() {
        if (alive) fake.events.push(`kill ${String(index)}`);
        server.exit(null);
      },
    };
  }

  return fake;
}

/** An LSP Location at one point (rows and columns 0-based). */
export const loc = (uri: string, row: number, column: number): unknown => ({
  uri,
  range: { start: { line: row, character: column }, end: { line: row, character: column + 1 } },
});

const lspRange = ([row, column]: readonly [number, number]) => ({
  start: { line: row, character: column },
  end: { line: row + 2, character: 0 },
});

/** A LocationLink: `select` is targetSelectionRange's start (omitted when undefined), `full` targetRange's. */
export function link(
  uri: string,
  full: readonly [number, number],
  select?: readonly [number, number],
): unknown {
  return {
    targetUri: uri,
    targetRange: lspRange(full),
    ...(select === undefined ? {} : { targetSelectionRange: lspRange(select) }),
  };
}

/** The `position` of a definition request, as `row:column`; `-` for anything else. */
export function askedAt(params: unknown): string {
  if (!isRecord(params) || !isRecord(params['position'])) return '-';
  const { line, character } = params['position'];
  return `${String(line)}:${String(character)}`;
}

/** Lets every queued microtask and answer run (the fake answers a microtask after a request). */
export async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}
