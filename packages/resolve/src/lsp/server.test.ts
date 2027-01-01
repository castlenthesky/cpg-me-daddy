// LanguageServer (U8.1.1): the lifecycle on a scripted server. Expected values come from the doc
// comments in server.ts and C-RESOLVE (INV-18, INV-23, Q6, the readiness gate), never from running it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeLsp, isRecord, settle, type FakeLsp, type Handling } from '../../test/fake-lsp';
import { LanguageServer, SHUTDOWN_MS } from './server';

const ROOT_URI = 'file:///ws';
const A = 'file:///ws/a.py';
const B = 'file:///ws/b.py';
const INIT: Handling = { result: { capabilities: {} } };
const NOT_READY = { ok: false, code: 'closed', message: 'language server not ready' };

const made: LanguageServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const server of made.splice(0)) await server.close();
});

function make(fake: FakeLsp, restartBudget = 3): LanguageServer {
  const server = new LanguageServer({
    host: fake.host,
    command: ['bp', '--stdio', '-v'],
    rootUri: ROOT_URI,
    restartBudget,
  });
  made.push(server);
  return server;
}

const later = (ms: number, handling: Handling) =>
  new Promise<Handling>((resolve) => setTimeout(() => resolve(handling), ms));
const progress = (token: string | number, kind: string) => ({
  jsonrpc: '2.0',
  method: '$/progress',
  params: { token, value: { kind } },
});

/** One line per notification to `server`: method, then uri, version and text when present. */
function said(fake: FakeLsp, server = 0): string[] {
  return fake.notifications
    .filter((n) => n.server === server)
    .map(({ method, params }) => {
      if (!isRecord(params) || !isRecord(params['textDocument'])) return method;
      const doc = params['textDocument'];
      const changes = params['contentChanges'];
      const change =
        Array.isArray(changes) && isRecord(changes[0]) ? changes[0]['text'] : undefined;
      const parts = [method, doc['uri'], doc['version'] ?? '', doc['text'] ?? change ?? ''];
      return parts.map(String).join(' ').trim();
    });
}

/** `done` when `promise` settles within a few microtasks, else `waiting` (no timer is advanced). */
async function soon(promise: Promise<unknown>): Promise<'done' | 'waiting'> {
  return Promise.race([
    promise.then(() => 'done' as const),
    settle().then(() => 'waiting' as const),
  ]);
}

describe('start and initialize', () => {
  it('is stopped until start, which spawns command[0] with the rest, no options, and initializes', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    expect([s.state, fake.servers.length]).toEqual(['stopped', 0]);
    s.start();
    s.start();
    expect(s.state).toBe('starting');
    expect(fake.servers.map((x) => [x.command, x.args, x.options])).toEqual([
      ['bp', ['--stdio', '-v'], undefined],
    ]);
    await settle();
    expect(fake.requests).toEqual([
      {
        server: 0,
        method: 'initialize',
        params: {
          processId: null,
          rootUri: ROOT_URI,
          workspaceFolders: [{ uri: ROOT_URI, name: 'cpg' }],
          capabilities: {
            window: { workDoneProgress: true },
            textDocument: {
              definition: { linkSupport: true },
              typeDefinition: { linkSupport: true },
            },
          },
        },
      },
    ]);
    expect(said(fake)).toEqual(['initialized']);
    expect([s.state, s.restarts, s.lastError]).toEqual(['ready', 0, undefined]);
  });

  it('opens the documents it holds after initialized, in first-set order, at their versions', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.setDocument(B, 'b1');
    s.start();
    s.setDocument(A, 'a1');
    s.setDocument(B, 'b2');
    expect(fake.notifications).toEqual([]);
    await settle();
    expect(said(fake)).toEqual([
      'initialized',
      `textDocument/didOpen ${B} 2 b2`,
      `textDocument/didOpen ${A} 1 a1`,
    ]);
    expect(fake.notifications[1]?.params).toEqual({
      textDocument: { uri: B, languageId: 'python', version: 2, text: 'b2' },
    });
  });

  it('tells an initialized life at once: didOpen, didChange with the full text, didClose', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    await settle();
    s.setDocument(A, 'a1');
    s.setDocument(A, 'a2');
    expect(s.hasDocument(A)).toBe(true);
    s.removeDocument(A);
    expect([s.hasDocument(A), s.hasDocument(B)]).toEqual([false, false]);
    s.setDocument(A, 'a3');
    expect(said(fake)).toEqual([
      'initialized',
      `textDocument/didOpen ${A} 1 a1`,
      `textDocument/didChange ${A} 2 a2`,
      `textDocument/didClose ${A}`,
      `textDocument/didOpen ${A} 1 a3`,
    ]);
    expect(fake.notifications[2]?.params).toEqual({
      textDocument: { uri: A, version: 2 },
      contentChanges: [{ text: 'a2' }],
    });
    expect(fake.notifications[3]?.params).toEqual({ textDocument: { uri: A } });
  });

  it('a warming life is told at once too; a document opened at initialize changes and closes as any (review r2)', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.setDocument(A, 'a1');
    s.start();
    await settle();
    fake.servers[0]?.send(progress('t', 'begin'));
    await settle();
    expect(s.state).toBe('warming');
    s.setDocument(A, 'a2');
    s.setDocument(B, 'b1');
    s.removeDocument(A);
    expect(said(fake)).toEqual([
      'initialized',
      `textDocument/didOpen ${A} 1 a1`,
      `textDocument/didChange ${A} 2 a2`,
      `textDocument/didOpen ${B} 1 b1`,
      `textDocument/didClose ${A}`,
    ]);
  });

  it('what every life is told comes after initialized and before the documents, whenever it was given (decision 770)', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.setDocument(A, 'a1');
    s.start();
    s.tell('cpg/files', { n: 1 });
    await settle();
    expect(said(fake)).toEqual(['initialized', 'cpg/files', `textDocument/didOpen ${A} 1 a1`]);
    // Also while it is `warming`: a server that loads needs it most.
    fake.servers[0]?.send(progress('load', 'begin'));
    await settle();
    expect(s.state).toBe('warming');
    s.tell('cpg/files', { n: 2 });
    expect(said(fake).at(-1)).toBe('cpg/files');
    fake.servers[0]?.exit(1);
    await settle();
    expect(said(fake, 1)).toEqual(['initialized', 'cpg/files', `textDocument/didOpen ${A} 1 a1`]);
    const told = fake.notifications.filter(({ method }) => method === 'cpg/files');
    expect(told.map(({ params }) => params)).toEqual([{ n: 1 }, { n: 2 }, { n: 2 }]);
  });

  it('removing a document no life opened sends nothing, and no later life opens it', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    s.setDocument(A, 'a1');
    s.removeDocument(A);
    await settle();
    expect(said(fake)).toEqual(['initialized']);
  });

  it('answers workspace/configuration with {} per item and any other server request null', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    await settle();
    const items = [{ section: 'python' }, { section: 'python.analysis' }];
    fake.servers[0]?.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'workspace/configuration',
      params: { items },
    });
    fake.servers[0]?.send({ jsonrpc: '2.0', id: 2, method: 'client/registerCapability' });
    await settle();
    expect(fake.responses).toEqual([
      { server: 0, id: 1, result: [{}, {}] },
      { server: 0, id: 2, result: null },
    ]);
  });
});

describe('progress tokens', () => {
  it('a create request (answered null) opens a token: warming until its end, then ready', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    await settle();
    expect(s.state).toBe('ready');
    const server = fake.servers[0];
    server?.send({
      jsonrpc: '2.0',
      id: 'c1',
      method: 'window/workDoneProgress/create',
      params: { token: 't1' },
    });
    await settle();
    expect(fake.responses).toEqual([{ server: 0, id: 'c1', result: null }]);
    expect(s.state).toBe('warming');
    server?.send(progress('t1', 'begin'));
    server?.send(progress('t1', 'report'));
    server?.send(progress('other', 'end'));
    await settle();
    expect(s.state).toBe('warming');
    server?.send(progress('t1', 'end'));
    await settle();
    expect(s.state).toBe('ready');
  });

  it('a begin opens one too; tokens opened before initialize answers keep the life warming', async () => {
    const fake: FakeLsp = fakeLsp((method, _params, n) => {
      if (method === 'initialize') fake.servers[n]?.send(progress(7, 'begin'));
      return undefined;
    });
    const s = make(fake);
    s.start();
    await settle();
    expect(s.state).toBe('warming');
    fake.servers[0]?.send(progress(8, 'begin'));
    fake.servers[0]?.send(progress(7, 'end'));
    await settle();
    expect(s.state).toBe('warming');
    fake.servers[0]?.send(progress(8, 'end'));
    await settle();
    expect(s.state).toBe('ready');
  });

  it('tokens before initialize answers leave the life starting, whatever they do (review r2)', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? later(100, INIT) : undefined));
    const s = make(fake);
    s.start();
    await vi.advanceTimersByTimeAsync(10);
    fake.servers[0]?.send({
      jsonrpc: '2.0',
      id: 'c',
      method: 'window/workDoneProgress/create',
      params: { token: 'a' },
    });
    fake.servers[0]?.send(progress('b', 'begin'));
    await vi.advanceTimersByTimeAsync(10);
    expect(s.state).toBe('starting');
    fake.servers[0]?.send(progress('a', 'end'));
    fake.servers[0]?.send(progress('b', 'end'));
    await vi.advanceTimersByTimeAsync(10);
    expect([s.state, await s.request('textDocument/definition', {})]).toEqual([
      'starting',
      NOT_READY,
    ]);
    await vi.advanceTimersByTimeAsync(70);
    expect(s.state).toBe('ready');
  });

  it('tokens belong to their life: one life 0 left open does not hold life 1 (review r2)', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    await settle();
    fake.servers[0]?.send(progress('t', 'begin'));
    await settle();
    expect(s.state).toBe('warming');
    fake.servers[0]?.exit(1);
    await settle();
    expect([s.state, s.restarts, fake.servers.length]).toEqual(['ready', 1, 2]);
  });

  // BMO-227: array params or array progress values open or close no readiness token.
  it('ignores array params on progress messages: state stays ready and open tokens stay open (BMO-227)', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    await settle();
    expect(s.state).toBe('ready');
    const server = fake.servers[0];
    server?.send({
      jsonrpc: '2.0',
      id: 'c-arr-1',
      method: 'window/workDoneProgress/create',
      params: ['t'],
    });
    server?.send({ jsonrpc: '2.0', method: '$/progress', params: ['t'] });
    server?.send({ jsonrpc: '2.0', method: '$/progress', params: { token: 't', value: [] } });
    await settle();
    expect(s.state).toBe('ready');

    server?.send(progress('t', 'begin'));
    await settle();
    expect(s.state).toBe('warming');
    server?.send({
      jsonrpc: '2.0',
      id: 'c-arr-2',
      method: 'window/workDoneProgress/create',
      params: ['t'],
    });
    server?.send({ jsonrpc: '2.0', method: '$/progress', params: ['t'] });
    server?.send({ jsonrpc: '2.0', method: '$/progress', params: { token: 't', value: [] } });
    await settle();
    expect(s.state).toBe('warming');

    server?.send(progress('t', 'end'));
    await settle();
    expect(s.state).toBe('ready');
  });
});

describe('the readiness gate', () => {
  it('waits for initialize, then resolves', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? later(100, INIT) : undefined));
    const s = make(fake);
    s.start();
    let done = false;
    void s.ready(4000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(99);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, s.state]).toEqual([true, 'ready']);
  });

  it('waits on an open token, released by its end', async () => {
    vi.useFakeTimers();
    const fake: FakeLsp = fakeLsp((method, _params, n) => {
      if (method === 'initialize') fake.servers[n]?.send(progress('t', 'begin'));
      return undefined;
    });
    const s = make(fake);
    s.start();
    let done = false;
    void s.ready(4000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2000);
    expect([done, s.state]).toEqual([false, 'warming']);
    fake.servers[0]?.send(progress('t', 'end'));
    await vi.advanceTimersByTimeAsync(0);
    expect([done, s.state]).toEqual([true, 'ready']);
  });

  it('gives up warmupMs after the life spawned, leaving a warming life alone', async () => {
    vi.useFakeTimers();
    const fake: FakeLsp = fakeLsp((method, _params, n) => {
      if (method === 'initialize') fake.servers[n]?.send(progress('t', 'begin'));
      return undefined;
    });
    const s = make(fake);
    s.start();
    await vi.advanceTimersByTimeAsync(1000);
    let done = false;
    void s.ready(4000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, s.state, fake.servers.length, fake.events]).toEqual([true, 'warming', 1, []]);
  });

  it('kills a life whose initialize has not answered within warmupMs of its spawn', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method, _params, n) =>
      method === 'initialize' && n === 0 ? 'hang' : undefined,
    );
    const s = make(fake);
    s.start();
    await vi.advanceTimersByTimeAsync(3000);
    let stateAtReturn = '';
    void s.ready(4000).then(() => (stateAtReturn = s.state));
    await vi.advanceTimersByTimeAsync(999);
    expect(stateAtReturn).toBe('');
    await vi.advanceTimersByTimeAsync(1);
    expect(stateAtReturn).toBe('starting');
    expect(fake.events).toEqual(['kill 0']);
    expect(s.lastError).toEqual({ message: 'initialize did not answer within 4000 ms' });
    expect([s.restarts, fake.servers.length]).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.state).toBe('ready');
  });

  it('a life that ends during the wait is replaced, and the wait goes on for the next one', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method, _params, n) =>
      method === 'initialize' ? (n === 0 ? 'hang' : later(500, INIT)) : undefined,
    );
    const s = make(fake);
    s.start();
    let done = false;
    void s.ready(4000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1000);
    fake.servers[0]?.exit(9);
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, s.state, s.restarts]).toEqual([true, 'ready', 1]);
    expect(s.lastError).toEqual({ message: 'language server exited with code 9' });
  });

  it("the next life's budget runs from its own spawn", async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? 'hang' : undefined));
    const s = make(fake);
    s.start();
    let done = false;
    void s.ready(4000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1000);
    fake.servers[0]?.exit(9);
    await vi.advanceTimersByTimeAsync(3999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([done, fake.events, s.restarts]).toEqual([true, ['kill 1'], 2]);
  });

  it('every waiter on a life whose budget ran out wakes then, and the life is killed once (review r2)', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method, _params, n) =>
      method === 'initialize' && n === 0 ? 'hang' : undefined,
    );
    const s = make(fake);
    s.start();
    const woke: number[] = [];
    for (const i of [1, 2, 3]) void s.ready(4000).then(() => woke.push(i));
    await vi.advanceTimersByTimeAsync(3999);
    expect(woke).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(woke.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
    expect([fake.events, s.restarts, fake.servers.length]).toEqual([['kill 0'], 1, 2]);
  });

  it('those waiters do not go on to the next life, even one that hangs too (sabotage #4, post-implementation)', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? 'hang' : undefined));
    const s = make(fake);
    s.start();
    const woke: number[] = [];
    for (const i of [1, 2, 3]) void s.ready(4000).then(() => woke.push(i));
    await vi.advanceTimersByTimeAsync(4000);
    expect(woke.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
    expect([fake.events, s.restarts, s.state]).toEqual([['kill 0'], 1, 'starting']);
  });

  it('close during a wait ends it; start after close does nothing (review r2)', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'initialize' ? 'hang' : undefined));
    const s = make(fake);
    s.start();
    let done = false;
    void s.ready(4000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(100);
    await s.close();
    await vi.advanceTimersByTimeAsync(0);
    expect([done, s.state, fake.events, fake.servers.length]).toEqual([
      true,
      'stopped',
      ['kill 0'],
      1,
    ]);
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    expect([s.state, fake.servers.length]).toEqual(['stopped', 1]);
  });

  it('resolves at once when stopped or degraded', async () => {
    const fake = fakeLsp();
    const s = make(fake, 1);
    expect(await soon(s.ready(4000))).toBe('done');
    s.start();
    await settle();
    fake.servers[0]?.exit(1);
    expect(s.state).toBe('degraded');
    expect(await soon(s.ready(4000))).toBe('done');
  });
});

describe('exits and the restart budget (INV-23, Q6)', () => {
  it('kill the subprocess 3 times: a restart after each of the first two, then degraded for good', async () => {
    const fake = fakeLsp();
    const s = make(fake);
    s.start();
    await settle();
    fake.servers[0]?.exit(null);
    expect([s.restarts, fake.servers.length, s.state]).toEqual([1, 2, 'starting']);
    expect(s.lastError).toEqual({ message: 'language server exited with code null' });
    await settle();
    expect(s.state).toBe('ready');
    fake.servers[1]?.exit(7);
    await settle();
    expect([s.restarts, fake.servers.length, s.state]).toEqual([2, 3, 'ready']);
    fake.servers[2]?.exit(3);
    expect([s.restarts, fake.servers.length, s.state]).toEqual([2, 3, 'degraded']);
    expect(s.lastError).toEqual({ message: 'language server exited with code 3' });

    s.setDocument(A, 'a');
    expect(s.hasDocument(A)).toBe(true);
    expect(await s.request('textDocument/definition', {})).toEqual(NOT_READY);
    expect(await soon(s.ready(4000))).toBe('done');
    await settle();
    expect([fake.servers.length, s.state, said(fake, 2)]).toEqual([3, 'degraded', ['initialized']]);
  });

  it('with a budget of 1 the first exit degrades it, and nothing restarts', async () => {
    const fake = fakeLsp();
    const s = make(fake, 1);
    s.start();
    await settle();
    fake.servers[0]?.exit(0);
    await settle();
    expect([s.state, s.restarts, fake.servers.length]).toEqual(['degraded', 0, 1]);
  });

  it('a throwing spawn is handled after start returns: lastError its message and cause', async () => {
    const fake = fakeLsp();
    const boom = new Error('spawn bp ENOENT');
    fake.spawnErrors.push(boom);
    const s = make(fake);
    expect(() => s.start()).not.toThrow();
    expect([fake.servers.length, s.restarts]).toEqual([0, 0]);
    await settle();
    expect(s.lastError?.message).toBe('spawn bp ENOENT');
    expect(s.lastError?.cause).toBe(boom);
    expect([s.restarts, fake.servers.length, s.state]).toEqual([1, 1, 'ready']);
  });

  it('three throwing spawns leave it degraded', async () => {
    const fake = fakeLsp();
    fake.spawnErrors.push(new Error('e1'), new Error('e2'), new Error('e3'));
    const s = make(fake);
    s.start();
    await settle();
    expect([s.state, s.restarts, s.lastError?.message, fake.servers.length]).toEqual([
      'degraded',
      2,
      'e3',
      0,
    ]);
  });

  it('an initialize that answers an error: the life is killed with that reason, and the next starts', async () => {
    const fake = fakeLsp((method, _params, n) =>
      method === 'initialize' && n === 0 ? { error: { code: -32603, message: 'boom' } } : undefined,
    );
    const s = make(fake);
    s.start();
    await settle();
    expect(fake.events).toEqual(['kill 0']);
    expect(s.lastError).toEqual({ message: 'initialize failed: boom' });
    expect([s.restarts, s.state, said(fake, 0), said(fake, 1)]).toEqual([
      1,
      'ready',
      [],
      ['initialized'],
    ]);
  });

  it('a pending request settles closed when its life exits; the next life opens the documents', async () => {
    const fake = fakeLsp((method) => (method === 'textDocument/definition' ? 'hang' : undefined));
    const s = make(fake);
    s.start();
    await settle();
    s.setDocument(A, 'a1');
    s.setDocument(A, 'a2');
    const pending = s.request('textDocument/definition', { at: 1 });
    await settle();
    fake.servers[0]?.exit(1);
    expect(await pending).toMatchObject({ ok: false, code: 'closed' });
    await settle();
    expect(said(fake, 1)).toEqual(['initialized', `textDocument/didOpen ${A} 2 a2`]);
  });
});

describe('request', () => {
  it('forwards on a warming or ready life; before initialize it answers closed at once', async () => {
    const fake = fakeLsp((method, params) =>
      method === 'textDocument/definition'
        ? { result: { echo: params } }
        : method === 'textDocument/hover'
          ? { error: { code: -32601, message: 'nope' } }
          : undefined,
    );
    const s = make(fake);
    s.start();
    expect(await s.request('textDocument/definition', { a: 1 })).toEqual(NOT_READY);
    await settle();
    expect(await s.request('textDocument/definition', { a: 1 })).toEqual({
      ok: true,
      result: { echo: { a: 1 } },
    });
    expect(await s.request('textDocument/hover', {})).toEqual({
      ok: false,
      code: -32601,
      message: 'nope',
    });
    fake.servers[0]?.send(progress('t', 'begin'));
    await settle();
    expect(s.state).toBe('warming');
    expect(await s.request('textDocument/definition', { b: 2 })).toMatchObject({ ok: true });
    expect(fake.requests.map((r) => r.method)).toEqual([
      'initialize',
      'textDocument/definition',
      'textDocument/hover',
      'textDocument/definition',
    ]);
  });
});

describe('close', () => {
  it('shutdown, exit, then the kill; the exit spends nothing and starts nothing', async () => {
    const fake = fakeLsp();
    const s = make(fake, 1);
    s.start();
    await settle();
    await s.close();
    expect(fake.requests.map((r) => r.method)).toEqual(['initialize', 'shutdown']);
    expect(said(fake)).toEqual(['initialized', 'exit']);
    expect(fake.events).toEqual(['kill 0']);
    expect([s.state, s.restarts, s.lastError, fake.servers.length]).toEqual([
      'stopped',
      0,
      undefined,
      1,
    ]);
    await s.close();
    expect(fake.events).toEqual(['kill 0']);
    expect(await s.request('textDocument/definition', {})).toEqual(NOT_READY);
    expect(await soon(s.ready(4000))).toBe('done');
    s.setDocument(A, 'a');
    await settle();
    expect([said(fake), fake.servers.length]).toEqual([['initialized', 'exit'], 1]);
  });

  it('waits SHUTDOWN_MS for a shutdown that never answers, then exit and the kill', async () => {
    vi.useFakeTimers();
    const fake = fakeLsp((method) => (method === 'shutdown' ? 'hang' : undefined));
    const s = make(fake);
    s.start();
    await vi.advanceTimersByTimeAsync(0);
    let closed = false;
    void s.close().then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(SHUTDOWN_MS - 1);
    expect([closed, fake.events]).toEqual([false, []]);
    await vi.advanceTimersByTimeAsync(1);
    expect([closed, fake.events, said(fake)]).toEqual([true, ['kill 0'], ['initialized', 'exit']]);
    expect(SHUTDOWN_MS).toBe(1000);
  });

  it('a warming life is initialized: it gets shutdown and exit (review r2)', async () => {
    const fake: FakeLsp = fakeLsp((method, _params, n) => {
      if (method === 'initialize') fake.servers[n]?.send(progress('t', 'begin'));
      return undefined;
    });
    const s = make(fake);
    s.start();
    await settle();
    expect(s.state).toBe('warming');
    await s.close();
    expect([fake.requests.map((r) => r.method), said(fake), fake.events, s.state]).toEqual([
      ['initialize', 'shutdown'],
      ['initialized', 'exit'],
      ['kill 0'],
      'stopped',
    ]);
  });

  it('a life still starting is killed with no shutdown', async () => {
    const fake = fakeLsp((method) => (method === 'initialize' ? 'hang' : undefined));
    const s = make(fake);
    s.start();
    await settle();
    await s.close();
    expect(fake.requests.map((r) => r.method)).toEqual(['initialize']);
    expect([fake.events, s.state, fake.servers.length]).toEqual([['kill 0'], 'stopped', 1]);
  });
});
