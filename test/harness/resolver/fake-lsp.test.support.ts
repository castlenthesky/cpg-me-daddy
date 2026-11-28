// Test double (U6c.3a): an in-memory language server behind a ProcessHost. Each spawn is a new
// server, numbered from 0. Requests are answered by `handle`, asynchronously; notifications recorded.
import {
  createFrameDecoder,
  encodeMessage,
  type ProcessHost,
  type SubprocessHandle,
} from '@cpg/resolve';

/** How the server treats one request: answer it, fail it, never answer it, or exit (code 1). */
export type Handling =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string } }
  | 'hang'
  | 'exit';

export interface FakeMessage {
  readonly server: number;
  readonly method: string;
  readonly params: unknown;
}

export interface FakeLsp {
  readonly host: ProcessHost;
  readonly spawns: { command: string; args: readonly string[]; options: unknown }[];
  readonly requests: FakeMessage[];
  readonly notifications: FakeMessage[];
  /** Definition and typeDefinition requests received and not yet answered; the most at once. */
  readonly load: { inFlight: number; max: number };
  /** kill() calls that ended a live server. */
  kills: number;
  /** In order: `request <method>`, `answer <method>`, `notify <method>`, `kill`. */
  readonly events: string[];
}

export type Handler = (
  method: string,
  params: unknown,
  server: number,
) => Handling | Promise<Handling>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const INIT: Handling = {
  result: { capabilities: {}, serverInfo: { name: 'basedpyright', version: '1.40.2' } },
};

/** Answers initialize (serverInfo basedpyright 1.40.2) and shutdown unless `handle` does. */
export function fakeLsp(handle: Handler): FakeLsp {
  const fake: FakeLsp = {
    host: { spawn: (command, args, options) => start(command, args, options) },
    spawns: [],
    requests: [],
    notifications: [],
    load: { inFlight: 0, max: 0 },
    kills: 0,
    events: [],
  };

  function start(command: string, args: readonly string[], options: unknown): SubprocessHandle {
    const server = fake.spawns.length;
    fake.spawns.push({ command, args: [...args], options });
    const decoder = createFrameDecoder();
    const stdout: ((chunk: Uint8Array) => void)[] = [];
    const exits: ((code: number | null) => void)[] = [];
    let alive = true;
    const exit = (code: number | null): void => {
      if (!alive) return;
      alive = false;
      for (const listener of exits) listener(code);
    };
    const send = (message: unknown): void => {
      if (alive) for (const listener of stdout) listener(encodeMessage(message));
    };

    async function answer(id: number, method: string, params: unknown): Promise<void> {
      const counted =
        method === 'textDocument/definition' || method === 'textDocument/typeDefinition';
      if (counted) {
        fake.load.inFlight += 1;
        fake.load.max = Math.max(fake.load.max, fake.load.inFlight);
      }
      const handling = await handle(method, params, server);
      if (counted && handling !== 'hang') fake.load.inFlight -= 1;
      if (handling === 'hang') return;
      if (handling === 'exit') {
        exit(1);
        return;
      }
      if (alive) fake.events.push(`answer ${method}`);
      send({ jsonrpc: '2.0', id, ...handling });
    }

    return {
      write(chunk) {
        for (const event of decoder.push(chunk)) {
          if (event.kind !== 'message') continue;
          const message = event.message;
          if (!isRecord(message)) continue;
          const { id, method, params } = message;
          if (typeof method !== 'string') continue;
          if (typeof id !== 'number') {
            fake.notifications.push({ server, method, params });
            fake.events.push(`notify ${method}`);
            continue;
          }
          fake.requests.push({ server, method, params });
          fake.events.push(`request ${method}`);
          void Promise.resolve().then(() => answer(id, method, params));
        }
      },
      onStdout: (listener) => stdout.push(listener),
      onExit: (listener) => exits.push(listener),
      kill() {
        if (alive) {
          fake.kills += 1;
          fake.events.push('kill');
        }
        exit(null);
      },
    };
  }

  return fake;
}

/** A handler for the methods a test does not name: initialize and shutdown succeed. */
export function withDefaults(handle: Handler): Handler {
  return (method, params, server) => {
    if (method === 'initialize') return INIT;
    if (method === 'shutdown') return { result: null };
    return handle(method, params, server);
  };
}

/** An LSP Location. Rows and columns 0-based. */
export function location(uri: string, sr: number, sc: number, er: number, ec: number): unknown {
  return {
    uri,
    range: { start: { line: sr, character: sc }, end: { line: er, character: ec } },
  };
}
