// TyResolver over a scripted server (loop 15 decisions 676 to 699, sprint 15A). What the REAL ty answers is
// engine-ty-real.test.ts's; here is what cpg sends and when. Expected values come from those decisions,
// never from running the link.
import { isRecord } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { fakeLsp, loc, settle, type Handler, type Handling } from '../test/fake-lsp';
import { SUITE_DEFINITIONS, verifyResolverContract } from '../test/resolver-contract';
import type { LookupPythonClass, RefSite } from './contract';
import type { PythonFile } from './python-scripts';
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

/** Every text the server `n` was given for `b/use.py`, when it was opened and when it was changed. */
const textsOf = (fake: ReturnType<typeof fakeLsp>, n: number): unknown[] =>
  fake.notifications.flatMap(({ server, method, params }) => {
    if (server !== n || !isRecord(params)) return [];
    const { contentChanges, textDocument: document } = params;
    if (!isRecord(document) || document['uri'] !== 'file:///ws/b/use.py') return [];
    if (method === 'textDocument/didOpen') return [document['text']];
    if (method !== 'textDocument/didChange' || !Array.isArray(contentChanges)) return [];
    return contentChanges.map((change: unknown) => (isRecord(change) ? change['text'] : undefined));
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
    [{ name: 'pyright', version: '1.1.414' }, 'pyright'],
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
    // Loop 15 decision 706: the sites that timed out count with the ones no longer asked, 30 and 1.
    expect(warnings).toEqual([
      "ty did not answer 31 site(s) (it stopped answering); they keep python-path's answers",
    ]);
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
    // The interpreter ty reads, where it has its own files and its libraries': a Debian's, a virtual
    // environment's, a framework's; and a typeshed beside one.
    ['file:///usr/lib/python3/dist-packages/yaml/__init__.py', 'library'],
    ['file:///venv/lib/python3.12/site-packages/pydantic/main.py', 'library'],
    ['file:///usr/lib/python3.12/json/__init__.py', 'builtin'],
    ['file:///usr/lib/python3/os.py', 'builtin'],
    [
      'file:///opt/homebrew/Cellar/python@3.12/3.12.14/Frameworks/Python.framework/Versions/3.12/lib/python3.12/asyncio/events.py',
      'builtin',
    ],
    ['file:///opt/typeshed/stdlib/os/__init__.pyi', 'builtin'],
    ['file:///opt/typeshed/stubs/PyYAML/yaml/__init__.pyi', 'library'],
    ['file:///home/u/project/stdlib/x.py', undefined],
    ['file:///home/u/elsewhere/x.py', undefined],
    ['untitled:x', undefined],
  ])('%s is %s', (uri, kind) => {
    expect(tyOutside(uri)).toBe(kind);
  });
});

const fileWith = (
  sites: readonly RefSite[],
  classes: readonly LookupPythonClass[],
): PythonFile => ({
  pythonClasses: { classes, renames: [] },
  refSites: sites,
});
/** `<row>:<column>` of a request's place. */
const placeOf = (params: unknown): string => {
  const position = isRecord(params) ? params['position'] : undefined;
  return isRecord(position) ? `${String(position['line'])}:${String(position['character'])}` : '';
};
const typed = (value: string): Handling => ({ result: { contents: { value } } });

/** What was said of the sites, by either look. */
const bothLooks = (warnings: readonly string[]): readonly string[] =>
  warnings.filter((warning) => !warning.includes('standard library'));

// Loop 15 item 2, decision 715 and C1's conditions 1, 2, 4 and 5. Server 0 is ty as before; server 1, the
// second look, is given the classes without the bases ty does not know.
describe('the second look, at classes with a base ty does not know', () => {
  const OPEN = 'class A(Unres):\n    def f(self): self.x.go()\n';
  const MORE = wsPath('b/more.py');
  const { computedReceiver: _receiver, ...plainSite } = call;
  const baseSite: RefSite = {
    ...plainSite,
    id: 'base',
    nodeId: 'base',
    kind: 'base',
    position: { row: 0, column: 8 },
    nameParts: ['Unres'],
  };
  const A: LookupPythonClass = {
    name: 'A',
    position: { row: 0, column: 6 },
    container: 'module',
    decorators: [],
    bases: [{ parts: ['Unres'], subscript: false, site: 'base' }],
    members: [],
    writes: [],
  };
  const ONE = new Map([[USE, fileWith([baseSite], [A])]]);
  const go: RefSite = {
    ...plainSite,
    id: 'go',
    position: { row: 1, column: 24 },
    nameParts: ['self', 'x', 'go'],
  };

  const BASE_AT = '0:8';
  type Said = (place: string, server: number) => Handling | undefined;
  /**
   * ty: the base is `type`; every other definition is what `defined` says, else nothing; the type of any
   * other name is what `hovered` says.
   */
  const server =
    (
      type: string,
      defined: Said = () => undefined,
      hovered: Handling = typed('bound method Part.go() -> int'),
    ): Handler =>
    (method, params, n) => {
      const place = placeOf(params);
      if (method === 'textDocument/hover') return place === BASE_AT ? typed(type) : hovered;
      if (method !== 'textDocument/definition') return HANDSHAKE(method, params, n);
      return (place === BASE_AT ? undefined : defined(place, n)) ?? { result: [] };
    };
  const PART = { result: [loc('file:///ws/m.py', 5, 4)] };
  const OTHER = { result: [loc('file:///ws/m.py', 6, 4)] };
  const WRAPPER = { result: [loc('file:///ws/m.py', 8, 4)] };
  const PART_GO = '`m.py`/Part#go().';
  const NAMED = new Map([
    [5, PART_GO],
    [6, '`m.py`/Other#go().'],
    [8, '`m.py`/deco().inner().'],
  ]);
  const definitions = {
    ...SUITE_DEFINITIONS,
    symbolAt: (_file: string, row: number) => NAMED.get(row),
  };
  async function looked(handler: Handler, over: Partial<TyOptions> = {}) {
    const made = linkOf(
      {
        files: ONE,
        readText: async () => OPEN,
        search: { extraPaths: ['/ws/lib'], misread: new Map() },
        ...over,
      },
      handler,
    );
    await made.link.open({ rootPath: '/ws', definitions });
    return made;
  }
  /** The places the server `n` was asked the definition of, but for the base's own. */
  const askedOf = (fake: ReturnType<typeof fakeLsp>, n: number): string[] =>
    fake.requests
      .filter(({ method, server: s }) => method === 'textDocument/definition' && s === n)
      .map(({ params }) => placeOf(params))
      .filter((place) => place !== BASE_AT && place !== '0:0');
  const second: Said = (_, n) => (n === 1 ? PART : undefined);

  it.each([
    "<class 'Unres'>",
    // `Al = Box[Unres]`, `class A(Al)`: an argument is no class above A.
    "<class 'Box[Unknown]'>",
    "<class 'Box[int | None]'>",
  ])('ty knows every base, %s: no other server starts (condition 1)', async (type) => {
    const { fake, link } = await looked(server(type, second));
    const { resolutions } = await link.resolve(USE, [go]);
    expect(fake.servers).toHaveLength(1);
    expect(resolutions.map(({ status }) => status)).toEqual(['unresolved']);
    await link.close();
  });

  it.each<readonly [string, PythonFile]>([
    ['no class', fileWith([], [])],
    ['a class with no base', fileWith([], [{ ...A, bases: [] }])],
    ['a base that is certainly a builtin', fileWith([{ ...baseSite, builtin: 'certain' }], [A])],
  ])('%s: nothing is asked before the first site (condition 1)', async (_, file) => {
    const { fake, link } = await looked(server('Unknown'), { files: new Map([[USE, file]]) });
    expect(fake.servers).toHaveLength(1);
    expect(fake.requests.map(({ method }) => method)).toEqual(['initialize']);
    await link.close();
  });

  it.each([
    'Unknown',
    'Any',
    'type[Unknown]',
    'type[Any]',
    "<class 'A'> | <class 'B'>",
    "<class 'A'> & Unknown",
  ])(
    'a base of type %s: another server, with the same settings, is shown the class without it',
    async (type) => {
      const { fake, link } = await looked(server(type, second));
      const { resolutions, diagnostics } = await link.resolve(USE, [go]);
      expect(fake.servers).toHaveLength(2);
      const settings = fake.requests.filter(({ method }) => method === 'initialize');
      expect(settings[1]?.params).toEqual(settings[0]?.params);
      expect(textsOf(fake, 0)).toEqual([OPEN]);
      expect(textsOf(fake, 1)).toEqual([OPEN.replace('Unres', '     ')]);
      expect(resolutions).toMatchObject([
        { refId: 'go', status: 'resolved', target: { fqn: '`m.py`/Part#go().' }, resolvedBy: 'ty' },
      ]);
      expect(diagnostics.degraded).toBe(false);
      await link.close();
      expect(fake.servers.map(({ alive }) => alive())).toEqual([false, false]);
    },
  );

  const baseOn = (id: string, row: number, column: number, ...nameParts: string[]): RefSite => ({
    ...baseSite,
    id,
    position: { row, column },
    nameParts,
  });
  const classOn = (name: string, row: number, ...sites: string[]): LookupPythonClass => ({
    ...A,
    name,
    position: { row, column: 6 },
    bases: sites.map((site) => ({ parts: [site], subscript: false, site })),
  });
  const importOf = (module: string, relativeDepth = 0): RefSite => ({
    ...plainSite,
    id: 'import',
    kind: 'import',
    position: { row: 0, column: 0 },
    nameParts: ['Unres'],
    importBinding: { module, relativeDepth, imported: 'Unres', local: 'Unres' },
  });

  // `Unres` may be, or lead to, a Late: then Python has it before Late, and what Late gives is not certain.
  // Only a module that is not installed knows no class of the workspace.
  describe('class A(Mixin, Unres), Mixin a Late: whether Mixin is shown', () => {
    const SHOWN = 'class A(Mixin,';
    const HIDDEN = 'class A(      ';
    const HERE = 'file:///ws/b/use.py';
    /** The text of A that the second server has; `defined`: where ty places what is asked, by its place. */
    async function shownWith(
      line: string,
      written: string,
      defined: Readonly<Record<string, Handling>>,
      more: readonly RefSite[] = [],
    ) {
      const text = `${line}\nclass Late: pass\nclass Mixin(Late): pass\nclass A(Mixin, ${written}): pass\n`;
      const column = 15 + written.lastIndexOf('Unres');
      const sites = [
        ...more,
        baseOn('Late', 2, 12, 'Late'),
        baseOn('Mixin', 3, 8, 'Mixin'),
        baseOn('Unres', 3, column, ...written.split('.')),
      ];
      const answers: Readonly<Record<string, Handling>> = {
        '2:12': { result: [loc(HERE, 1, 6)] },
        '3:8': { result: [loc(HERE, 2, 6)] },
        ...defined,
      };
      const { fake, link, warnings } = await looked(
        (method, params, n) => {
          const place = placeOf(params);
          if (method === 'textDocument/hover')
            return typed(place === `3:${String(column)}` ? 'Unknown' : "<class 'Late'>");
          if (method !== 'textDocument/definition') return HANDSHAKE(method, params, n);
          return answers[place] ?? { result: [] };
        },
        {
          files: new Map([
            [
              USE,
              fileWith(sites, [
                classOn('Late', 1),
                classOn('Mixin', 2, 'Late'),
                classOn('A', 3, 'Mixin', 'Unres'),
              ]),
            ],
          ]),
          readText: async () => text,
          search: {
            extraPaths: [],
            misread: new Map([[USE, { modules: new Set(['known']), wildcards: [] }]]),
          },
        },
      );
      const [given] = textsOf(fake, 1);
      await link.resolve(USE, [go]);
      await link.close();
      return { row: String(given).split('\n')[3] ?? '', warnings: bothLooks(warnings) };
    }
    const IMPORT = { result: [loc(HERE, 0, 16)] };

    it.each<readonly [string, string, Handling, readonly RefSite[], string]>([
      [
        'a module that is not installed',
        'from absent import Unres',
        IMPORT,
        [importOf('absent')],
        SHOWN,
      ],
      [
        'something outside the workspace',
        'from absent import Unres',
        { result: [loc('file:///usr/lib/python3/absent.py', 3, 0)] },
        [importOf('absent')],
        SHOWN,
      ],
      [
        'a file that is not indexed',
        'from .absent import Unres',
        IMPORT,
        [importOf('absent', 1)],
        HIDDEN,
      ],
      ['a module hidden from ty', 'from known import Unres', IMPORT, [importOf('known')], HIDDEN],
      [
        'a module under one',
        'from known.sub import Unres',
        IMPORT,
        [importOf('known.sub')],
        HIDDEN,
      ],
      ['an assignment', 'Unres = make(Late)', { result: [loc(HERE, 0, 0)] }, [], HIDDEN],
    ])('%s gives Unres', async (_, line, place, sites, expected) => {
      const { row, warnings } = await shownWith(line, 'Unres', { '3:15': place }, sites);
      expect(row.slice(0, expected.length)).toBe(expected);
      expect(warnings).toEqual([]);
    });

    // ty places nothing at `Unres` of `lib.Unres`; then it is asked where `lib` comes from.
    it.each<readonly [string, string, Handling, readonly RefSite[], string]>([
      ['a module that is not installed', 'import lib', IMPORT, [importOf('lib')], SHOWN],
      ['a file that is not indexed', 'from . import lib', IMPORT, [importOf('', 1)], HIDDEN],
      ['nothing ty knows', 'pass', { result: [] }, [], HIDDEN],
    ])('%s gives lib of lib.Unres', async (_, line, place, sites, expected) => {
      const { row, warnings } = await shownWith(line, 'lib.Unres', { '3:15': place }, sites);
      expect(row.slice(0, expected.length)).toBe(expected);
      expect(warnings).toEqual([]);
    });

    it('ty does not say where lib comes from: Mixin is not shown, and it is told', async () => {
      const { row, warnings } = await shownWith('import lib', 'lib.Unres', { '3:15': FAILS }, [
        importOf('lib'),
      ]);
      expect(row.slice(0, HIDDEN.length)).toBe(HIDDEN);
      expect(warnings).toEqual([expect.stringMatching(/second look.* 1 site\(s\)/)]);
    });
  });

  it('what its server says of a setting is a warning of the link', async () => {
    const { fake, link, warnings } = await looked(server('Unknown', second));
    fake.servers[1]?.send({
      jsonrpc: '2.0',
      method: 'window/showMessage',
      params: { type: 1, message: 'unknown rule' },
    });
    await settle();
    await link.close();
    expect(warnings.filter((warning) => warning.includes('unknown rule'))).toEqual([
      expect.stringContaining('ty: unknown rule'),
    ]);
  });

  it('what ty would misread is hidden from it too, before its first question (decision 686)', async () => {
    const text = `${OPEN}from tests.fake import Fake\n`;
    const { fake, link } = await looked(server('Unknown', second), {
      readText: async () => text,
      search: {
        extraPaths: [],
        misread: new Map([[USE, { modules: new Set(['tests.fake']), wildcards: [] }]]),
      },
    });
    const given = textsOf(fake, 1);
    expect(given).toHaveLength(1);
    expect(given[0]).toHaveLength(text.length);
    expect(given[0]).toMatch(/^class A\( {5}\):\n.*\nfrom .{10} import Fake\n$/u);
    expect(given[0]).not.toContain('tests');
    await link.close();
  });

  it('every file is open before the first question: ty drops what it is at when it is given another', async () => {
    const opens: number[] = [];
    const made: { fake?: ReturnType<typeof fakeLsp> } = {};
    const base = server('Unknown');
    const { fake, link } = linkOf(
      {
        files: new Map([
          [USE, fileWith([baseSite], [A])],
          [MORE, fileWith([{ ...baseSite, filePath: MORE }], [A])],
        ]),
        readText: async () => OPEN,
        search: { extraPaths: [], misread: new Map() },
      },
      (method, params, n) => {
        if (method === 'textDocument/hover' && n === 0)
          opens.push(
            (made.fake?.notifications ?? []).filter(
              (sent) => sent.server === 0 && sent.method === 'textDocument/didOpen',
            ).length,
          );
        return base(method, params, n);
      },
    );
    made.fake = fake;
    await link.open({ rootPath: '/ws', definitions });
    expect(opens).toEqual([2, 2]);
    await link.close();
  });

  // Decision 772: ty works out again what it knew each time it is given another file.
  it.each([
    ['ty', 0],
    ['the second look', 1],
  ])(
    '%s has every file, also one with nothing to ask of, before its first question',
    async (_, n) => {
      const REST = wsPath('b/rest.py');
      // Read by the walk, and not extracted: ty reads it all the same when an import leads there.
      const paths = [USE, MORE, REST, wsPath('b/broken.py'), wsPath('b/s.pyi'), wsPath('b/x.ts')];
      const atQuestion: string[][] = [];
      const made: { fake?: ReturnType<typeof fakeLsp> } = {};
      const base = server('Unknown', second);
      const { fake, link } = linkOf(
        {
          files: new Map([
            [USE, fileWith([baseSite], [A])],
            [MORE, fileWith([], [{ ...A, bases: [] }])],
            [REST, fileWith([], [])],
          ]),
          indexed: () => ({ directories: {}, paths }),
          readText: async () => OPEN,
          search: { extraPaths: [], misread: new Map() },
        },
        (method, params, at) => {
          if (method.startsWith('textDocument/') && at === n) {
            const given: string[] = [];
            for (const sent of made.fake?.notifications ?? []) {
              if (sent.server !== n || sent.method !== 'textDocument/didOpen') continue;
              if (isRecord(sent.params) && isRecord(sent.params['textDocument']))
                given.push(String(sent.params['textDocument']['uri']));
            }
            atQuestion.push(given.toSorted());
          }
          return base(method, params, at);
        },
      );
      made.fake = fake;
      await link.open({ rootPath: '/ws', definitions });
      await link.resolve(USE, [go]);
      await link.close();
      expect(atQuestion[0]).toEqual([
        'file:///ws/b/broken.py',
        'file:///ws/b/more.py',
        'file:///ws/b/rest.py',
        'file:///ws/b/s.pyi',
        'file:///ws/b/use.py',
      ]);
    },
  );

  it('only what ty names nothing for is taken from it: ty’s own answer stands', async () => {
    const own: RefSite = { ...go, id: 'own', position: { row: 1, column: 4 } };
    const { link } = await looked(
      server('Unknown', (place, n) =>
        place === '1:4' ? (n === 0 ? OTHER : PART) : second(place, n),
      ),
    );
    const { resolutions } = await link.resolve(USE, [own, go]);
    expect(resolutions.map(({ target }) => target?.fqn)).toEqual([
      '`m.py`/Other#go().',
      '`m.py`/Part#go().',
    ]);
    await link.close();
  });

  it('a site ty gives a place for is ty’s, also when no function is there', async () => {
    const FIELD = { result: [loc('file:///ws/m.py', 7, 4)] };
    const { link } = await looked(server('Unknown', (_, n) => (n === 0 ? FIELD : PART)));
    const { resolutions } = await link.resolve(USE, [go]);
    expect(resolutions.map(({ status }) => status)).toEqual(['unresolved']);
    await link.close();
  });

  it.each<readonly [string, Partial<RefSite>]>([
    ['a member that is read', { kind: 'reference' }],
    ['a member of what a call or an index gives', { nameParts: ['go'], computedReceiver: true }],
  ])('%s is asked as a call is', async (_, over) => {
    const { fake, link } = await looked(server('Unknown', second));
    const { resolutions } = await link.resolve(USE, [{ ...go, ...over }]);
    expect(askedOf(fake, 1)).toEqual(['1:24']);
    expect(resolutions.map(({ target }) => target?.fqn)).toEqual(['`m.py`/Part#go().']);
    await link.close();
  });

  it('members alone are asked: a plain name does not rest on a class’s bases', async () => {
    const plain: RefSite = {
      ...go,
      id: 'plain',
      position: { row: 1, column: 2 },
      nameParts: ['A'],
    };
    const type: RefSite = { ...go, id: 'type', position: { row: 1, column: 3 }, kind: 'type' };
    const { fake, link } = await looked(server('Unknown', second));
    const { resolutions } = await link.resolve(USE, [plain, type, go]);
    expect(askedOf(fake, 1)).toEqual(['1:24']);
    expect(resolutions.map(({ status }) => status)).toEqual([
      'unresolved',
      'unresolved',
      'resolved',
    ]);
    await link.close();
  });

  // Decision 715, strict for new links: what a value is in part only is a guess.
  it.each<readonly [string, string]>([
    ['bound method Part.go() -> Unknown', 'resolved'],
    ['Unknown | (bound method Part.go() -> int)', 'unresolved'],
    ['(bound method Part.go() -> int) & Unknown', 'unresolved'],
  ])('the member it finds is of type `%s`: %s', async (type, status) => {
    const { link, warnings } = await looked(server('Unknown', second, typed(type)));
    const { resolutions } = await link.resolve(USE, [go]);
    expect(resolutions.map((answer) => answer.status)).toEqual([status]);
    await link.close();
    expect(warnings.filter((warning) => warning.includes('second look'))).toEqual([]);
  });

  // `Unknown | Part` and a property of Part that gives something unknown: ty prints `Unknown`, as it does for
  // a Part alone. What it is read of tells them apart; `x` of `self.x.go` is at 1:22.
  it.each<readonly [string, string, Partial<RefSite>, string]>([
    ['Unknown', 'Part', {}, 'resolved'],
    ['Any', 'Part', {}, 'resolved'],
    ['object', 'Part | Other', {}, 'resolved'],
    ['Unknown', 'Unknown | Part', {}, 'unresolved'],
    ['Any', 'Part | Any', {}, 'unresolved'],
    ['object', 'Unknown | Part', {}, 'unresolved'],
    ['Unknown', 'Part & Unknown', {}, 'unresolved'],
    // `f().go`: there is no name to ask the type of.
    ['Unknown', 'Part', { nameParts: ['go'], computedReceiver: true }, 'unresolved'],
  ])('a member of type `%s`, read of `%s` %j: %s', async (type, receiver, over, status) => {
    const text = over.computedReceiver === true ? OPEN.replace('self.x.go', 'xs[0]. go') : OPEN;
    const base = server('Unknown', second, typed(type));
    const { link } = await looked(
      (method, params, n) =>
        method === 'textDocument/hover' && placeOf(params) === '1:22'
          ? typed(receiver)
          : base(method, params, n),
      { readText: async () => text },
    );
    const { resolutions, diagnostics } = await link.resolve(USE, [
      { ...go, kind: 'reference', ...over },
    ]);
    expect(resolutions.map((answer) => answer.status)).toEqual([status]);
    expect(diagnostics.degraded).toBe(false);
    await link.close();
  });

  // Condition 5: with the unknown bases gone, `object` alone is left behind the class, and all it
  // declares are dunder names. An outside answer through one of those may be the hidden base's.
  it.each<readonly [Partial<RefSite>, string]>([
    [{ nameParts: ['self', 'name', 'upper'] }, 'external'],
    [{ nameParts: ['self', '__class__', '__name__', 'lower'] }, 'unresolved'],
    [{ nameParts: ['self', '__str__'] }, 'unresolved'],
    // `type(self).__name__.lower()`: the site does not say what it goes through.
    [{ nameParts: ['lower'], computedReceiver: true }, 'unresolved'],
  ])('%j outside the workspace: %s', async (over, status) => {
    const uri = `file:///c/ty/vendored/typeshed/${'0'.repeat(40)}/stdlib/builtins.pyi`;
    const { link } = await looked(
      server('Unknown', (_, n) => (n === 1 ? { result: [loc(uri, 3, 4)] } : undefined)),
      { outsideExternal: true },
    );
    const { resolutions } = await link.resolve(USE, [{ ...go, ...over }]);
    expect(resolutions.map((answer) => answer.status)).toEqual([status]);
    await link.close();
  });

  // Condition 2, and owner rule 346: never silent.
  const BUDGET = { perSiteMs: 40, perFileMs: 60_000, warmupMs: 200 };
  it.each<readonly [string, Handler]>([
    ['dies when asked', server('Unknown', (_, n) => (n === 1 ? 'exit' : undefined))],
    ['hangs', server('Unknown', (_, n) => (n === 1 ? 'hang' : undefined))],
    [
      'never starts',
      (method, params, n) =>
        n > 0 && method === 'initialize' ? 'exit' : server('Unknown')(method, params, n),
    ],
    [
      'does not say what the member is',
      server('Unknown', second, { error: { code: -32603, message: 'internal' } }),
    ],
    [
      'answers with an error',
      server('Unknown', (_, n) =>
        n === 1 ? { error: { code: -32603, message: 'internal' } } : undefined,
      ),
    ],
  ])(
    'when it %s, ty’s answers stand, and one warning says what may be missing',
    async (_, handler) => {
      const own: RefSite = { ...go, id: 'own', position: { row: 1, column: 4 } };
      const { link, warnings } = await looked(
        (method, params, n) =>
          n === 0 && method === 'textDocument/definition' && placeOf(params) === '1:4'
            ? OTHER
            : handler(method, params, n),
        { budget: BUDGET },
      );
      const { resolutions, diagnostics } = await link.resolve(USE, [own, go]);
      expect(resolutions.map(({ status }) => status)).toEqual(['resolved', 'unresolved']);
      expect(diagnostics.degraded).toBe(true);
      await link.close();
      const said = warnings.filter((warning) => !warning.includes('standard library'));
      expect(said).toHaveLength(1);
      for (const part of ['second look', '1 site(s)', 'links', 'missing'])
        expect(said[0]).toContain(part);
    },
  );

  it('when it is worse off than ty, the link’s status says so', async () => {
    const { fake, link } = await looked(
      server('Unknown', (_, n) => (n > 0 ? 'exit' : undefined)),
      { budget: BUDGET, restartBudget: 0 },
    );
    expect(link.status().state).toBe('ready');
    await link.resolve(USE, [go]);
    await settle();
    expect(fake.servers[0]?.alive()).toBe(true);
    expect(link.status().state).toBe('degraded');
    await link.close();
  });

  it('when ty is worse off than it, the status is ty’s', async () => {
    const { fake, link } = await looked(
      server('Unknown', (_, n) => (n === 0 ? 'exit' : PART)),
      { budget: BUDGET, restartBudget: 0 },
    );
    await link.resolve(USE, [go]);
    await settle();
    expect(fake.servers.map(({ alive }) => alive())).toEqual([false, true]);
    expect(link.status().state).toBe('degraded');
    await link.close();
  });

  const FAILS: Handling = { error: { code: -32603, message: 'internal' } };

  it('the sites of every file are in the one warning, and it comes at the end', async () => {
    const { link, warnings } = await looked(
      server('Unknown', (_, n) => (n === 1 ? FAILS : undefined)),
    );
    await link.resolve(USE, [go]);
    await link.resolve(MORE, [{ ...go, filePath: MORE }]);
    expect(bothLooks(warnings)).toEqual([]);
    await link.close();
    expect(bothLooks(warnings)).toEqual([expect.stringMatching(/second look.* 2 site\(s\)/)]);
  });

  it.each(['textDocument/hover', 'textDocument/definition'])(
    'ty says nothing of one base (%s) beside an unknown one: what stays open is counted',
    async (silent) => {
      const text = `${OPEN}class B(Other): pass\n`;
      const site = { ...baseSite, id: 'other', position: { row: 2, column: 8 } };
      const B: LookupPythonClass = {
        ...A,
        name: 'B',
        position: { row: 2, column: 6 },
        bases: [{ parts: ['Other'], subscript: false, site: 'other' }],
      };
      const base = server('Unknown');
      const { fake, link, warnings } = await looked(
        (method, params, n) => {
          if (placeOf(params) !== '2:8') return base(method, params, n);
          return method === silent ? FAILS : method.endsWith('hover') ? typed('Other') : PART;
        },
        { files: new Map([[USE, fileWith([baseSite, site], [A, B])]]), readText: async () => text },
      );
      const { diagnostics } = await link.resolve(USE, [go]);
      expect(fake.servers).toHaveLength(2);
      expect(diagnostics.degraded).toBe(true);
      await link.close();
      expect(bothLooks(warnings)).toEqual([expect.stringMatching(/second look.* 1 site\(s\)/)]);
    },
  );

  // `super().go()` is asked of a copy of the class, after the text's last line; ty itself names nothing.
  it.each<readonly [string, Handling, string, readonly unknown[]]>([
    ['it is what the copy inherits', typed('bound method A.go() -> int'), 'resolved', []],
    [
      'ty does not reply about the copy: said as any site it did not answer',
      FAILS,
      'unresolved',
      [expect.stringContaining('ty did not answer 1 site(s)')],
    ],
  ])('`super().go()`: %s', async (_, hovered, status, said) => {
    const text = 'class A(Unres):\n    def f(self): super().go()\n';
    const site: RefSite = {
      ...go,
      position: { row: 1, column: 25 },
      nameParts: ['go'],
      computedReceiver: true,
      scope: 'f',
    };
    const members = [{ name: 'f', kind: 'def' as const, conditional: false, node: 'f' }];
    const { fake, link, warnings } = await looked(
      (method, params, n) => {
        if (method === 'textDocument/hover')
          return placeOf(params) === BASE_AT ? typed("<class 'Unres'>") : hovered;
        if (method !== 'textDocument/definition') return HANDSHAKE(method, params, n);
        return placeOf(params) === '1:25' ? { result: [] } : PART;
      },
      {
        files: new Map([[USE, fileWith([baseSite, site], [{ ...A, members }])]]),
        readText: async () => text,
      },
    );
    const { resolutions, diagnostics } = await link.resolve(USE, [site]);
    expect(fake.servers).toHaveLength(1);
    expect(resolutions.map((answer) => answer.status)).toEqual([status]);
    expect(diagnostics.degraded).toBe(status === 'unresolved');
    await link.close();
    expect(bothLooks(warnings)).toEqual(said);
  });

  // C3: no second server for this alone, and no question where ty names the member itself.
  it.each<
    readonly [string, typeof PART, LookupPythonClass['container'], number, string | undefined]
  >([
    ['the wrapper: the copy is asked', WRAPPER, 'module', 1, PART_GO],
    ['the wrapper, in a function’s class: no copy, no link', WRAPPER, 'function', 0, undefined],
    ['another member of its name: that stands', PART, 'module', 0, PART_GO],
  ])('ty answers `super().go()` with %s', async (_, given, container, copies, expected) => {
    const text = 'class A(Unres):\n    def f(self): super().go()\n';
    const site: RefSite = {
      ...go,
      position: { row: 1, column: 25 },
      nameParts: ['go'],
      computedReceiver: true,
      scope: 'f',
    };
    const members = [{ name: 'f', kind: 'def' as const, conditional: false, node: 'f' }];
    const hovers: string[] = [];
    const { fake, link } = await looked(
      (method, params, n) => {
        const place = placeOf(params);
        if (method === 'textDocument/hover') {
          if (place === BASE_AT) return typed("<class 'Base'>");
          hovers.push(place);
          return typed('bound method A.go() -> int');
        }
        if (method !== 'textDocument/definition') return HANDSHAKE(method, params, n);
        return place === '1:25' ? given : PART;
      },
      {
        files: new Map([[USE, fileWith([baseSite, site], [{ ...A, container, members }])]]),
        readText: async () => text,
      },
    );
    const { resolutions } = await link.resolve(USE, [site]);
    expect(fake.servers).toHaveLength(1);
    expect(hovers).toHaveLength(copies);
    expect(resolutions.map((answer) => answer.target?.fqn)).toEqual([expected]);
    await link.close();
  });

  const noType: Handler = (method, params, n) =>
    method === 'textDocument/hover' ? 'hang' : server('Unknown')(method, params, n);
  it('ty does not say what a base is: the sites left open are counted, with one warning', async () => {
    const { fake, link, warnings } = await looked(noType, { budget: BUDGET });
    const { diagnostics } = await link.resolve(USE, [go]);
    expect(fake.servers).toHaveLength(1);
    expect(diagnostics.degraded).toBe(true);
    await link.close();
    const said = warnings.filter((warning) => !warning.includes('standard library'));
    expect(said).toEqual([expect.stringMatching(/second look.* 1 site\(s\)/)]);
  });

  it('all goes well: nothing is said', async () => {
    const { link, warnings } = await looked(
      server('Unknown', (place, n) => (place === '0:0' ? SOMEWHERE : second(place, n))),
    );
    await link.resolve(USE, [go]);
    await link.close();
    expect(warnings.filter((warning) => warning.includes('second look'))).toEqual([]);
  });
});

// Sprint 15C2-1. The texts themselves are ty-text.test.ts's; here is which server is given which, and when.
describe('code that ty misjudges is shown to it another way', () => {
  const { computedReceiver: _computed, ...plain } = call;
  const go: RefSite = { ...plain, position: { row: 3, column: 4 }, nameParts: ['x', 'y', 'go'] };
  const FINAL = ['from typing import final', '@final', 'class A[T]: pass', 'x.y.go()'];
  const final: RefSite = {
    ...plain,
    id: 'final',
    kind: 'import',
    position: { row: 0, column: 19 },
    nameParts: ['final'],
    importBinding: { module: 'typing', relativeDepth: 0, imported: 'final', local: 'final' },
  };
  const PART = { result: [loc('file:///ws/m.py', 5, 4)] };
  const definitions = { ...SUITE_DEFINITIONS, symbolAt: () => '`m.py`/Part#go().' };
  /** A link over one file of `lines`, open; the second server alone names what `go` is. */
  async function shownOf(
    lines: readonly string[],
    sites: readonly RefSite[] = [],
    hovered: Handler = () => undefined,
    over: Partial<TyOptions> = {},
  ) {
    const made = linkOf(
      {
        files: new Map([[USE, fileWith(sites, [])]]),
        readText: async () => lines.join('\n'),
        search: { extraPaths: [], misread: new Map() },
        ...over,
      },
      (method, params, n) => {
        if (method === 'textDocument/definition') return n === 1 ? PART : { result: [] };
        if (method !== 'textDocument/hover') return HANDSHAKE(method, params, n);
        return hovered(method, params, n) ?? typed('bound method Part.go() -> int');
      },
    );
    await made.link.open({ rootPath: '/ws', definitions });
    return made;
  }

  it('what both would be shown alike: ty is, before the first site, and no other server starts', async () => {
    const { fake, link } = await shownOf(['if cls.m is A.m: pass']);
    expect(textsOf(fake, 0).at(-1)).toBe('if cls.m @  A.m: pass');
    expect(fake.servers).toHaveLength(1);
    await link.close();
  });

  it('nothing to show another way: ty is given the file once, as written, and no other server starts', async () => {
    const { fake, link } = await shownOf(['x = 1']);
    expect(textsOf(fake, 0)).toEqual(['x = 1']);
    expect(fake.servers).toHaveLength(1);
    await link.close();
  });

  it('what the second look alone is shown starts it, with no unknown base there', async () => {
    const { fake, link } = await shownOf(FINAL, [final]);
    const written = FINAL.join('\n');
    expect(textsOf(fake, 0).every((text) => text === written)).toBe(true);
    expect(textsOf(fake, 1).at(-1)).toBe(written.replace('@final', '      '));
    const { resolutions } = await link.resolve(USE, [go]);
    expect(resolutions).toMatchObject([
      { status: 'resolved', target: { fqn: '`m.py`/Part#go().' } },
    ]);
    await link.close();
  });

  it('a file with a base that is left out keeps what else it is shown', async () => {
    const lines = [
      ...FINAL.slice(0, 2),
      'class A[T](Unres):',
      '    def f(self): hasattr(self, "x")',
    ];
    const base: RefSite = {
      ...plain,
      id: 'base',
      kind: 'base',
      position: { row: 2, column: 11 },
      nameParts: ['Unres'],
    };
    const { fake, link } = await shownOf(
      lines,
      [],
      (_, params) => (placeOf(params) === '2:11' ? typed('Unknown') : undefined),
      {
        files: new Map([
          [
            USE,
            fileWith(
              [final, base],
              [
                {
                  name: 'A',
                  position: { row: 2, column: 6 },
                  container: 'module',
                  decorators: [{ parts: ['final'], call: false }],
                  bases: [{ parts: ['Unres'], subscript: false, site: 'base' }],
                  members: [],
                  writes: [],
                },
              ],
            ),
          ],
        ]),
      },
    );
    expect(textsOf(fake, 1).at(-1)).toBe(
      [lines[0], '      ', 'class A[T](     ):', '    def f(self): \u01c3      (self, "x")'].join(
        '\n',
      ),
    );
    await link.close();
  });

  // ty finds nothing on the function that a cache is over, where there was the wrapper's own member.
  it('what ty alone is shown starts the second look too: it has the file as written', async () => {
    const lines = ['from functools import cache', '@cache', 'def f(): return 1'];
    const cache: RefSite = {
      ...plain,
      id: 'cache',
      kind: 'import',
      position: { row: 0, column: 22 },
      nameParts: ['cache'],
      importBinding: { module: 'functools', relativeDepth: 0, imported: 'cache', local: 'cache' },
    };
    const { fake, link } = await shownOf(lines, [cache]);
    expect(textsOf(fake, 0).at(-1)).toBe('from functools import cache\n+cache\ndef f(): return 1');
    expect(textsOf(fake, 1).at(-1)).toBe(lines.join('\n'));
    await link.close();
  });

  const GENERIC = ['from gone import T', 'class A(Generic[T]): pass'];
  const T: RefSite = {
    ...plain,
    id: 'T',
    kind: 'import',
    position: { row: 0, column: 17 },
    nameParts: ['T'],
    importBinding: { module: 'gone', relativeDepth: 0, imported: 'T', local: 'T' },
  };
  it.each<readonly [string, readonly unknown[]]>([
    ['Unknown', [expect.stringContaining('T=\u01c3T("T")')]],
    ['TypeVar', []],
  ])(
    'a parameter of Generic[..] that ty says is %s: what the second look is shown',
    async (type, second) => {
      const { fake, link } = await shownOf(GENERIC, [T], (_, params) =>
        placeOf(params) === '0:17' ? typed(type) : undefined,
      );
      expect(textsOf(fake, 1)).toEqual(second);
      expect(fake.servers).toHaveLength(1 + second.length);
      expect(textsOf(fake, 0).every((text) => text === GENERIC.join('\n'))).toBe(true);
      await link.close();
    },
  );

  it('what ty would misread is hidden too', async () => {
    const lines = ['from tests.fake import Fake', 'if cls.m is A.m: pass'];
    const { fake, link } = await shownOf(lines, [], undefined, {
      search: {
        extraPaths: [],
        misread: new Map([[USE, { modules: new Set(['tests.fake']), wildcards: [] }]]),
      },
    });
    const text = textsOf(fake, 0).at(-1);
    expect(text).toMatch(/^from .{10} import Fake\nif cls\.m @ {2}A\.m: pass$/u);
    expect(text).not.toContain('tests');
    await link.close();
  });

  it('a file that cannot be read keeps no other from being shown so', async () => {
    const other = wsPath('b/other.py');
    const { fake, link } = await shownOf([], [], undefined, {
      files: new Map([
        [other, fileWith([], [])],
        [USE, fileWith([], [])],
      ]),
      readText: async (path) => {
        if (path.endsWith('other.py')) throw new Error('EACCES');
        return 'if cls.m is A.m: pass';
      },
    });
    expect(textsOf(fake, 0).at(-1)).toBe('if cls.m @  A.m: pass');
    await link.close();
  });
});

// Loop 15 decision 770 and its point 4: ty lists the folders and reads its configuration itself. It is asked
// only while both are what the walk found, from its start until it has resolved every import, once.
describe('what ty reads itself has to be what the walk found', () => {
  const { computedReceiver: _computed, ...plain } = call;
  const imported: RefSite = {
    ...plain,
    id: 'import',
    kind: 'import',
    position: { row: 0, column: 23 },
    nameParts: ['Fake'],
    importBinding: { module: 'lib', relativeDepth: 0, imported: 'Fake', local: 'Fake' },
  };
  const FILES = new Map([[USE, fileWith([imported], [])]]);
  const SITE = '1:7';
  const IMPORT = '0:23';
  const FOUND = { result: [loc('file:///ws/m.py', 5, 4)] };
  const definitions = { ...SUITE_DEFINITIONS, symbolAt: () => '`m.py`/Fake#run().' };
  interface Life {
    /** What each `differs` gives, in order; undefined after the last. */
    readonly differs?: readonly (string | undefined)[];
    /** What each `moved` gives, in order, the last one again after it; or by what has happened so far. */
    readonly moved?: readonly boolean[] | ((order: readonly string[]) => boolean);
    readonly over?: Partial<TyOptions>;
    readonly hover?: string;
    /** What the first server does when it is asked where an import leads. */
    readonly first?: 'dies' | 'hangs';
  }
  /** A link whose surroundings are scripted; `order` is what happened, each server by its number. */
  async function among({
    differs = [],
    first,
    hover = "<class 'A'>",
    moved = [false],
    over = {},
  }: Life) {
    const order: string[] = [];
    let looks = 0;
    let moves = 0;
    const holder: { fake?: ReturnType<typeof fakeLsp> } = {};
    const made = linkOf(
      {
        files: FILES,
        search: { extraPaths: [], misread: new Map() },
        surroundings: {
          differs: async () => {
            order.push('differs');
            looks += 1;
            return differs[looks - 1];
          },
          moved: async () => {
            order.push('moved');
            moves += 1;
            if (typeof moved === 'function') return moved(order);
            return moved[Math.min(moves, moved.length) - 1] ?? false;
          },
        },
        ...over,
      },
      (method, params, n) => {
        if (method === 'initialize') order.push(`start ${String(n)}`);
        if (method === 'textDocument/hover') return typed(hover);
        if (method !== 'textDocument/definition') return HANDSHAKE(method, params, n);
        // The probe of ty's own standard library, at close: it finds `len`.
        if (JSON.stringify(params).includes('of-no-file')) return FOUND;
        const place = placeOf(params);
        if (place === IMPORT) order.push(`import ${String(n)}`);
        if (n === 0 && place !== SITE && first === 'hangs') return 'hang';
        if (n === 0 && place === IMPORT && first === 'dies') holder.fake?.servers[0]?.exit(1);
        if (place === SITE) order.push(`site ${String(n)}`);
        return place === SITE ? FOUND : { result: [] };
      },
    );
    holder.fake = made.fake;
    await made.link.open({ rootPath: '/ws', definitions });
    const ask = async () => {
      const { diagnostics, resolutions } = await made.link.resolve(USE, [call]);
      return [
        resolutions.map(({ reason, status }) => reason ?? status).join(),
        diagnostics.degraded,
      ];
    };
    return { ...made, ask, order };
  }
  const GOOD = ['resolved', false];
  const LEFT_OUT = ['backend-unavailable', true];

  it('looks before ty starts, has it resolve every import, looks again, and only then asks a site', async () => {
    const { ask, link, order, warnings } = await among({});
    expect(await ask()).toEqual(GOOD);
    await link.close();
    const at = (what: string): number => order.indexOf(what);
    expect(at('differs')).toBe(0);
    expect(at('start 0')).toBeGreaterThan(0);
    expect(at('import 0')).toBeGreaterThan(at('start 0'));
    expect(at('moved')).toBeGreaterThan(at('import 0'));
    expect(at('site 0')).toBeGreaterThan(order.lastIndexOf('moved'));
    expect(order.filter((what) => what.startsWith('start'))).toEqual(['start 0']);
    expect(warnings).toEqual([]);
  });

  it('something is not as the walk found it: ty is not started, no site is asked, and that is said once', async () => {
    const { ask, fake, link, warnings } = await among({ differs: ['lib.pyi'] });
    expect([await ask(), await ask()]).toEqual([LEFT_OUT, LEFT_OUT]);
    await link.close();
    expect(fake.servers).toHaveLength(0);
    expect(warnings).toEqual([
      'ty was not asked 2 site(s): lib.pyi changed while the workspace was indexed; index again',
    ]);
  });

  it('the number is of the sites ty would have been asked, not of every site of the file', async () => {
    const { importBinding: bound, ...rest } = imported;
    if (bound === undefined) throw new Error('no import');
    const { imported: _name, ...module } = bound;
    const { link, warnings } = await among({ differs: ['lib.pyi'] });
    // `import lib`: python-path's alone, never ty's.
    await link.resolve(USE, [call, { ...rest, importBinding: { ...module, local: 'lib' } }]);
    await link.close();
    expect(warnings).toEqual([
      'ty was not asked 1 site(s): lib.pyi changed while the workspace was indexed; index again',
    ]);
  });

  it('a look that fails: ty is not asked, and both are said; the index goes on', async () => {
    const { ask, link, warnings } = await among({
      over: {
        surroundings: {
          differs: () => Promise.reject(new Error('EMFILE: too many open files')),
          moved: async () => false,
        },
      },
    });
    expect(await ask()).toEqual(LEFT_OUT);
    await link.close();
    expect(warnings).toEqual([
      expect.stringContaining('EMFILE: too many open files'),
      expect.stringMatching(
        /^ty was not asked 1 site\(s\): .+ while the workspace was indexed; index again$/,
      ),
    ]);
  });

  it('something moved while ty started, and is back: that server ends, and the next is given all of it', async () => {
    const { ask, fake, link, order, warnings } = await among({ moved: [true, false] });
    expect(await ask()).toEqual(GOOD);
    expect(fake.servers.map((server) => server.alive())).toEqual([false, true]);
    expect(textsOf(fake, 1)).toEqual([TEXT]);
    expect(order.indexOf('import 1')).toBeGreaterThan(order.indexOf('start 1'));
    expect(order.filter((what) => what.startsWith('site'))).toEqual(['site 1']);
    await link.close();
    expect(warnings).toEqual([]);
  });

  it('something moved while ty started, and stays: ty is not asked, and what it is is said', async () => {
    const { ask, fake, link, warnings } = await among({
      differs: [undefined, 'ty.toml', 'ty.toml'],
      moved: [true, false],
    });
    expect(await ask()).toEqual(LEFT_OUT);
    await link.close();
    expect(fake.servers.map((server) => server.alive())).not.toContain(true);
    expect(fake.servers).toHaveLength(1);
    expect(warnings).toEqual([
      'ty was not asked 1 site(s): ty.toml changed while the workspace was indexed; index again',
    ]);
  });

  it('nothing keeps still: ty is started five times, then not asked, and that is said', async () => {
    const { ask, fake, link, warnings } = await among({ moved: [true] });
    expect(await ask()).toEqual(LEFT_OUT);
    await link.close();
    expect(fake.servers.map((server) => server.alive())).toEqual(Array(5).fill(false));
    expect(warnings).toEqual([
      expect.stringMatching(
        /^ty was not asked 1 site\(s\): .+ while the workspace was indexed; index again$/,
      ),
    ]);
  });

  /** Two servers: ty, and the second look at a class whose base ty does not know. */
  async function amongTwo(moved: Life['moved'] = [false]) {
    const base: RefSite = {
      ...plain,
      id: 'base',
      kind: 'base',
      position: { row: 0, column: 8 },
      nameParts: ['Unres'],
    };
    const A: LookupPythonClass = {
      name: 'A',
      position: { row: 0, column: 6 },
      container: 'module',
      decorators: [],
      bases: [{ parts: ['Unres'], subscript: false, site: 'base' }],
      members: [],
      writes: [],
    };
    return among({
      hover: 'Unknown',
      moved,
      over: {
        files: new Map([[USE, fileWith([imported, base], [A])]]),
        readText: async () => 'class A(Unres):\n    x()\n',
      },
    });
  }

  it('the server of the second look reads the folders too: it is looked at after that one has resolved the imports', async () => {
    const { ask, fake, link, order } = await amongTwo();
    expect(fake.servers).toHaveLength(2);
    await ask();
    expect(order.indexOf('import 1')).toBeGreaterThan(order.indexOf('start 1'));
    expect(order.lastIndexOf('moved')).toBeGreaterThan(order.lastIndexOf('import 1'));
    await link.close();
  });

  it('something moved while that server started: it answers nothing, and the one in its place is looked at too', async () => {
    let isBack = false;
    const { ask, fake, link, order, warnings } = await amongTwo((soFar) => {
      const isMoved = !isBack && soFar.includes('import 1');
      isBack ||= isMoved;
      return isMoved;
    });
    expect(isBack).toBe(true);
    expect(await ask()).toEqual(GOOD);
    // Whether the first server goes with it is the link's own affair.
    expect(fake.servers[1]?.alive()).toBe(false);
    const last = fake.servers.length - 1;
    expect(last).toBeGreaterThan(1);
    expect(fake.servers[last]?.alive()).toBe(true);
    expect(order.lastIndexOf('moved')).toBeGreaterThan(order.indexOf(`import ${String(last)}`));
    await link.close();
    expect(bothLooks(warnings)).toEqual([]);
  });

  it('a server that dies while it resolves the imports: the next has listed nothing yet, so its answers are looked at', async () => {
    const { ask, fake, link, warnings } = await among({ first: 'dies', moved: [false, true] });
    expect(await ask()).toEqual(LEFT_OUT);
    expect(fake.servers).toHaveLength(2);
    await link.close();
    expect(warnings).toContainEqual(expect.stringMatching(/^ty was not asked 1 site\(s\)/));
  });

  it('a server that stops answering, and is ended because something moved: the next one is asked', async () => {
    const imports = Array.from({ length: 30 }, (_, row) => ({
      ...imported,
      id: `import ${String(row)}`,
      position: { row: row + 10, column: 0 },
    }));
    const { ask, link } = await among({
      first: 'hangs',
      moved: [true, false],
      over: {
        budget: { perSiteMs: 20, perFileMs: 60_000, warmupMs: 1000 },
        files: new Map([[USE, fileWith(imports, [])]]),
      },
    });
    expect(await ask()).toEqual(GOOD);
    await link.close();
  });

  it('a run that was cancelled: its sites were not left out for what changed', async () => {
    const { link, warnings } = await among({ differs: ['lib.pyi'] });
    const token = {
      isCancellationRequested: true,
      onCancellationRequested: () => ({ dispose() {} }),
    };
    const { resolutions } = await link.resolve(USE, [call], { token });
    expect(resolutions.map(({ reason }) => reason)).toEqual(['cancelled']);
    await link.close();
    expect(warnings).toEqual([]);
  });

  it('what moves later is nothing to a server that lives: it has listed the folders', async () => {
    const { ask, link, warnings } = await among({ moved: [false, true] });
    expect([await ask(), await ask()]).toEqual([GOOD, GOOD]);
    await link.close();
    expect(warnings).toEqual([]);
  });

  it.each<readonly [string, readonly boolean[], unknown, readonly unknown[]]>([
    ['nothing moved: its answers count', [false], GOOD, []],
    [
      'something moved: they do not, and that is said',
      [false, true, false],
      LEFT_OUT,
      [
        expect.stringMatching(
          /^ty was not asked 2 site\(s\): .+ while the workspace was indexed; index again$/,
        ),
      ],
    ],
  ])(
    'a server that starts again in the middle lists them again; %s (point 4)',
    async (_, moved, expected, said) => {
      const { ask, fake, link, order, warnings } = await among({ moved });
      expect(await ask()).toEqual(GOOD);
      fake.servers[0]?.exit(1);
      await settle();
      // The second time as the first: what moved once is not forgotten.
      expect([await ask(), await ask()]).toEqual([expected, expected]);
      // Looked at once it was asked something: before that it has listed nothing.
      const first = order.findIndex((what) => what === 'import 1' || what === 'site 1');
      expect(first).toBeGreaterThan(-1);
      expect(order.lastIndexOf('moved')).toBeGreaterThan(first);
      await link.close();
      expect(warnings).toEqual(said);
    },
  );
});
