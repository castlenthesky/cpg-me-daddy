// TyResolver over a scripted server (loop 15 decisions 676 to 699, sprint 15A). What the REAL ty answers is
// engine-ty-real.test.ts's; here is what cpg sends and when. Expected values come from those decisions,
// never from running the link.
import { isRecord } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { fakeLsp, loc, settle, type Handler, type Handling } from '../test/fake-lsp';
import { SUITE_DEFINITIONS, verifyResolverContract } from '../test/resolver-contract';
import type { RefSite } from './contract';
import { tyOutside, TyResolver, type TyOptions } from './ty';

const HANDSHAKE: Handler = (method) =>
  method === 'initialize'
    ? { result: { capabilities: {}, serverInfo: { name: 'ty', version: '1.5.0' } } }
    : undefined;

const USE = wsPath('b/use.py');
const TEXT = 'from tests.fake import Fake\nFake().run()\n';
const call: RefSite = {
  id: 'run',
  nodeId: 'run',
  filePath: USE,
  kind: 'call',
  scope: '$root',
  position: { row: 1, column: 7 },
  nameParts: ['run'],
  computedReceiver: true,
};

function linkOf(over: Partial<TyOptions> = {}, handler: Handler = HANDSHAKE) {
  const fake = fakeLsp(handler);
  const warnings: string[] = [];
  const link = new TyResolver({
    host: fake.host,
    command: ['/opt/ty', 'server'],
    readText: async () => TEXT,
    realpath: async (path) => path,
    search: {
      extraPaths: [],
      misread: new Map([[USE, { modules: new Set(['tests.fake']), wildcards: [] }]]),
    },
    onWarning: (message) => warnings.push(message),
    ...over,
  });
  return { fake, link, warnings };
}

/** Every text the server `n` was given for `b/use.py`. */
const textsOf = (fake: ReturnType<typeof fakeLsp>, n: number): unknown[] =>
  fake.notifications.flatMap(({ server, method, params }) => {
    const document = isRecord(params) ? params['textDocument'] : undefined;
    return server === n &&
      method === 'textDocument/didOpen' &&
      isRecord(document) &&
      document['uri'] === 'file:///ws/b/use.py'
      ? [document['text']]
      : [];
  });

describe('what ty is not shown (decision 694, point 5; decision 698)', () => {
  it('a file that cannot be read when the link opens, and can later: still without the module, as after a restart', async () => {
    let reads = 0;
    const { fake, link } = linkOf({
      readText: async () => {
        reads += 1;
        if (reads === 1) throw new Error('EBUSY');
        return TEXT;
      },
    });
    await link.open({ rootPath: '/ws', definitions: SUITE_DEFINITIONS });
    await settle();
    // Decision 700: until it can be read, ty has it empty, never the disk's text.
    expect(textsOf(fake, 0)).toEqual(['']);
    await link.resolve(USE, [call]);
    fake.servers[0]?.exit(1);
    await settle();
    await link.resolve(USE, [call]);
    await link.close();
    const given = [...textsOf(fake, 0).slice(1), ...textsOf(fake, 1)];
    expect(given).toHaveLength(2);
    for (const text of given) {
      expect(text).not.toContain('tests');
      expect(text).toHaveLength(TEXT.length);
      expect(text).toMatch(/^from .{10} import Fake\nFake\(\)\.run\(\)\n$/u);
    }
  });

  it('a file that cannot be read when it is asked either: ty keeps it empty (decision 700)', async () => {
    const { fake, link, warnings } = linkOf({
      readText: async () => {
        throw new Error('EBUSY');
      },
    });
    await link.open({ rootPath: '/ws', definitions: SUITE_DEFINITIONS });
    const { resolutions } = await link.resolve(USE, [call]);
    expect(textsOf(fake, 0)).toEqual(['']);
    expect(fake.notifications.map(({ method }) => method)).not.toContain('textDocument/didClose');
    expect(resolutions.map(({ status }) => status)).toEqual(['unresolved']);
    expect(warnings).toEqual([expect.stringContaining('b/use.py could not be read')]);
    await link.close();
  });
});

/** A definition at `b/use.py` 0:0: something, so a site is answered. */
const SOMEWHERE = { result: [] };

/** `n` calls of the file, each at a row of its own. */
const calls = (n: number): RefSite[] =>
  Array.from({ length: n }, (_, row) => ({
    ...call,
    id: String(row),
    position: { row, column: 0 },
  }));

async function opened(over: Partial<TyOptions> = {}, handler?: Handler) {
  const made = linkOf(over, handler);
  await made.link.open({ rootPath: '/ws', definitions: SUITE_DEFINITIONS });
  return made;
}
const asked = (fake: ReturnType<typeof fakeLsp>): number =>
  fake.requests.filter(
    ({ method, params }) =>
      method === 'textDocument/definition' && !JSON.stringify(params).includes('of-no-file'),
  ).length;

describe('what ty is told (decision 678)', () => {
  it('its settings at initialize, the search folders among them', async () => {
    const { fake, link } = await opened({
      search: { extraPaths: ['/ws/a', '/ws/b'], misread: new Map() },
    });
    await link.resolve(USE, [call]);
    await link.close();
    const start = fake.requests.find(({ method }) => method === 'initialize')?.params;
    expect(isRecord(start) ? start['initializationOptions'] : undefined).toEqual({
      diagnosticMode: 'off',
      untrustedWorkspace: true,
      configuration: {
        analysis: { 'return-type-inference': 'always' },
        environment: { 'extra-paths': ['/ws/a', '/ws/b'] },
      },
    });
  });

  it('what ty says of a setting it refuses is a warning, once; its chatter is not', async () => {
    const { fake, link, warnings } = await opened();
    await link.resolve(USE, [call]);
    const say = (type: number, message: string) =>
      fake.servers[0]?.send({
        jsonrpc: '2.0',
        method: 'window/showMessage',
        params: { type, message },
      });
    say(1, 'unknown rule');
    say(1, 'unknown rule');
    say(3, 'indexing');
    await settle();
    expect(warnings).toEqual(['ty: unknown rule']);
    await link.close();
  });
});

const named =
  (serverInfo: unknown): Handler =>
  (method) =>
    method === 'initialize'
      ? { result: { capabilities: {}, ...(serverInfo === undefined ? {} : { serverInfo }) } }
      : undefined;

describe('which server is used (decision 677)', () => {
  it.each([
    [{ name: 'basedpyright', version: '1.40.2' }, 'basedpyright'],
    [undefined, '/opt/ty'],
  ])('a server that is not ty (%j) is asked nothing, and the user is told', async (info, said) => {
    const { fake, link, warnings } = await opened({}, named(info));
    const { resolutions } = await link.resolve(USE, [call]);
    expect(resolutions.map(({ reason }) => reason)).toEqual(['backend-unavailable']);
    expect(asked(fake)).toBe(0);
    expect(fake.servers).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(said);
    expect(warnings[0]).toContain('/opt/ty');
    await link.close();
  });

  it('another version runs, with one warning naming both', async () => {
    const { fake, link, warnings } = await opened({}, named({ name: 'ty', version: '1.4.0' }));
    await link.resolve(USE, [call]);
    await link.resolve(USE, [call]);
    expect(asked(fake)).toBe(2);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/1\.4\.0.*1\.5\.0/);
    await link.close();
  });
});

/** Answers the site at `row` when `isAnswered` says so. */
const answering =
  (isAnswered: (row: number) => boolean): Handler =>
  (method, params) => {
    if (method !== 'textDocument/definition') return HANDSHAKE(method, params, 0);
    const position = isRecord(params) ? params['position'] : undefined;
    const row = isRecord(position) ? Number(position['line']) : -1;
    return isAnswered(row) ? SOMEWHERE : 'hang';
  };

describe('a server that stops answering (decision 690)', () => {
  const BUDGET = { perSiteMs: 20, perFileMs: 60_000, warmupMs: 1000 };
  it('is asked no more once 12 sites in a row timed out; the rest are backend-unavailable, and counted', async () => {
    const { fake, link, warnings } = await opened(
      { budget: BUDGET },
      answering(() => false),
    );
    const { resolutions, diagnostics } = await link.resolve(USE, calls(30));
    // The first eleven timeouts may each let one more site be asked; the twelfth is the last straw.
    expect(asked(fake)).toBeGreaterThanOrEqual(12);
    expect(asked(fake)).toBeLessThanOrEqual(12 + 11);
    const reasons = resolutions.map(({ reason }) => reason);
    expect(new Set(reasons)).toEqual(new Set(['timeout', 'backend-unavailable']));
    expect(reasons.slice(0, 12)).toEqual(Array.from({ length: 12 }, () => 'timeout'));
    expect(reasons.slice(23)).toEqual(Array.from({ length: 7 }, () => 'backend-unavailable'));
    expect(diagnostics.degraded).toBe(true);
    const next = await link.resolve(wsPath('c.py'), calls(1));
    expect(next.resolutions.map(({ reason }) => reason)).toEqual(['backend-unavailable']);
    await link.close();
    expect(warnings).toHaveLength(1);
    // Decision 690 counts the sites no longer asked; one may count the timed-out ones as well.
    const unasked = reasons.filter((reason) => reason === 'backend-unavailable').length + 1;
    const said = Number(/(\d+) site/.exec(warnings[0] ?? '')?.[1]);
    expect(said).toBeGreaterThanOrEqual(unasked);
    expect(said).toBeLessThanOrEqual(31);
  });

  it('sites a spent file budget leaves unasked are no sign of silence: the next file is asked', async () => {
    const { fake, link } = await opened(
      { budget: { perSiteMs: 1000, perFileMs: 30, warmupMs: 1000 }, concurrency: 12 },
      answering((row) => row >= 100),
    );
    // Four sites in flight time out with the file; every later one is never asked.
    await link.resolve(USE, calls(4));
    const slow = asked(fake);
    expect(slow).toBe(4);
    const next = await link.resolve(USE, [{ ...call, position: { row: 100, column: 0 } }]);
    expect(asked(fake)).toBe(slow + 1);
    expect(next.resolutions[0]?.reason).toBe('no-definition');
    await link.close();
  });

  it('eleven in a row, an answer, eleven more: it goes on', async () => {
    // One at a time, so that `in a row` is the order of the rows; 12 stay the limit's count.
    const { fake, link } = await opened(
      { budget: BUDGET },
      answering((row) => row % 12 === 11),
    );
    for (const site of calls(26)) {
      // oxlint-disable-next-line no-await-in-loop -- in a row is the point
      await link.resolve(USE, [site]);
    }
    expect(asked(fake)).toBe(26);
    await link.close();
  });
});

describe('a server that dies (decision 677: never silent)', () => {
  it('the sites it was asked are lost, the batch is degraded and the count is said once', async () => {
    const { link, warnings } = await opened({}, (method, params) =>
      method === 'textDocument/definition' ? 'exit' : HANDSHAKE(method, params, 0),
    );
    const { diagnostics } = await link.resolve(USE, calls(3));
    expect(diagnostics.degraded).toBe(true);
    await link.close();
    expect(warnings.filter((warning) => warning.includes('3 site(s)'))).toHaveLength(1);
  });
});

const NO_FILE = (params: unknown): boolean =>
  isRecord(params) &&
  isRecord(params['textDocument']) &&
  params['textDocument']['uri'] !== 'file:///ws/b/use.py';

describe("ty's own standard library (decision 691)", () => {
  it.each([
    [[], 1],
    [[{ uri: 'file:///c/builtins.pyi', range: { start: { line: 1, character: 4 } } }], 0],
  ])(
    '`len` defined at %j: %i warning(s), asked once in a document closed again',
    async (result, said) => {
      const { fake, link, warnings } = await opened({}, (method, params) =>
        method === 'textDocument/definition' && NO_FILE(params)
          ? { result }
          : HANDSHAKE(method, params, 0),
      );
      await link.resolve(USE, [call]);
      await link.resolve(USE, [call]);
      await link.close();
      const about = fake.notifications.filter(({ params }) => NO_FILE(params));
      expect(about.map(({ method }) => method)).toEqual([
        'textDocument/didOpen',
        'textDocument/didClose',
      ]);
      expect(fake.requests.filter(({ params }) => NO_FILE(params))).toHaveLength(1);
      expect(warnings.filter((warning) => warning.includes('standard library'))).toHaveLength(said);
    },
  );
});

describe('which sites are asked, and how it ends', () => {
  it('a name imported from a module, and a site of a `.pyi`', async () => {
    const { fake, link } = await opened();
    const bound = { module: 'pkg', relativeDepth: 0, imported: 'name', local: 'name' };
    await link.resolve(USE, [{ ...call, kind: 'import', importBinding: bound }]);
    const stub = wsPath('b/stub.pyi');
    await link.resolve(stub, [{ ...call, filePath: stub }]);
    expect(asked(fake)).toBe(2);
    await link.close();
  });

  it('a server that is not up in time: the sites are lost, and the user is told', async () => {
    const { link, warnings } = await opened(
      { budget: { perSiteMs: 20, perFileMs: 50, warmupMs: 5 } },
      (method) =>
        method === 'initialize'
          ? new Promise<Handling>((resolve) => setTimeout(() => resolve({ result: {} }), 100))
          : undefined,
    );
    const { diagnostics } = await link.resolve(USE, [call]);
    expect(diagnostics.degraded).toBe(true);
    await link.close();
    expect(warnings).toEqual([expect.stringContaining('ty did not answer 1 site(s)')]);
  });

  it("the end is the server's end", async () => {
    const { fake, link } = await opened();
    await link.resolve(USE, [call]);
    await link.close();
    expect(fake.requests.map(({ method }) => method)).toContain('shutdown');
  });

  it.each<readonly [string, Handling, string]>([
    ['its type', { result: { contents: { value: 'def one() -> None' } } }, 'resolved'],
    ['an error', { error: { code: -32603, message: 'internal' } }, 'unresolved'],
  ])(
    'a called variable: ty is asked for its type at the same place, and says %s',
    async (_, hover, status) => {
      const { fake, link } = linkOf({}, (method) => {
        if (method === 'textDocument/hover') return hover;
        return method === 'textDocument/definition'
          ? { result: [loc('file:///ws/m.py', 5, 4), loc('file:///ws/m.py', 9, 4)] }
          : HANDSHAKE(method, {}, 0);
      });
      const definitions = {
        ...SUITE_DEFINITIONS,
        symbolAt: (_file: string, row: number) => (row === 5 ? '`m.py`/one().' : undefined),
      };
      await link.open({ rootPath: '/ws', definitions });
      const { resolutions } = await link.resolve(USE, [{ ...call, nameParts: ['g'] }]);
      expect(resolutions.map((answer) => answer.status)).toEqual([status]);
      const asks = fake.requests.filter(({ method }) => method === 'textDocument/hover');
      expect(asks).toMatchObject([
        {
          params: {
            textDocument: { uri: 'file:///ws/b/use.py' },
            position: { line: 1, character: 7 },
          },
        },
      ]);
      await link.close();
    },
  );

  it('what lands in the standard library ty ships is a builtin', async () => {
    const uri = `file:///c/ty/vendored/typeshed/${'0'.repeat(40)}/stdlib/builtins.pyi`;
    const { link } = await opened({ outsideExternal: true }, (method) =>
      method === 'textDocument/definition'
        ? { result: [loc(uri, 3, 4)] }
        : HANDSHAKE(method, {}, 0),
    );
    const { resolutions } = await link.resolve(USE, [call]);
    expect(resolutions).toMatchObject([{ status: 'external', reason: 'builtin' }]);
    await link.close();
  });
});

describe('C-RESOLVE', () => {
  it('conforms to the resolver suite', async () => {
    expect(await verifyResolverContract('ty', () => linkOf().link)).toEqual([]);
  });
});

describe('what a site is asked for', () => {
  it('receivers and whole-module imports are not asked', async () => {
    const { fake, link } = await opened();
    const { resolutions } = await link.resolve(USE, [
      { ...call, id: 'a', kind: 'receiver' },
      { ...call, id: 'b', kind: 'receiver-type' },
      {
        ...call,
        id: 'c',
        kind: 'import',
        importBinding: { module: 'json', relativeDepth: 0, local: 'json' },
      },
    ]);
    expect(asked(fake)).toBe(0);
    expect(resolutions.map(({ reason }) => reason)).toEqual([
      'no-resolver',
      'no-resolver',
      'module-binding',
    ]);
    await link.close();
  });
});

describe('tyOutside: where a location outside the project is', () => {
  const CACHE = `file:///home/u/.cache/ty/vendored/typeshed/${'a1'.repeat(20)}`;
  it.each([
    [`${CACHE}/stdlib/builtins.pyi`, 'builtin'],
    [`${CACHE}/stubs/requests/requests/api.pyi`, 'library'],
    // Where ty sends a value it knows nothing of: not the standard library's.
    [`${CACHE}/stdlib/ty_extensions/_internal.pyi`, undefined],
    ['file:///ws/.venv/lib/python3.12/site-packages/attr/__init__.py', 'library'],
    ['untitled:x', undefined],
  ])('%s is %s', (uri, kind) => {
    expect(tyOutside(uri)).toBe(kind);
  });
});
