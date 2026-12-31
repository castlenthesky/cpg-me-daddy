// TsCheckerResolver (U9.1.2, decision 546) on scripted servers. Expected values come from
// ts-checker.ts's doc comment and lsp/link.ts's placeAnswer (the nine behaviours), never from
// running it. The server itself is packages/engine/src/ts-checker-server.ts (tested there, for real).
import { afterEach, describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { askedAt, fakeLsp, loc, settle, type FakeLsp, type Handler } from '../test/fake-lsp';
import { verifyResolverContract } from '../test/resolver-contract';
import type {
  DefinitionLookup,
  RefKind,
  RefSite,
  Resolution,
  ResolverCapabilities,
} from './contract';
import { LspCheckerLink } from './lsp/link';
import { TsCheckerResolver, tsOutside, type TsCheckerOptions } from './ts-checker';

const A_TS = 'file:///ws/a.ts';
const B_TS = 'file:///ws/b.ts';
const OUTSIDE = 'file:///usr/lib/node_modules/typescript/lib/lib.es5.d.ts';
const GET = '`a.ts`/JobService#get().';
const OVER = '`a.ts`/over().';
const MADE = '`a.ts`/Made#';
const OTHER = '`b.ts`/other().';
const SYMBOLS = new Set([GET, OVER, MADE, OTHER, '`a.ts`/', '`b.ts`/', '`m.ts`/']);
// The definitions' points (symbolAt is exact, decision 193): get at a.ts 1:2, the three overload
// signatures of over at a.ts 4:16, 5:16 and 6:16 (one fqn), Made at a.ts 8:13, other at b.ts 0:16.
const POINTS = new Map([
  ['a.ts 1:2', GET],
  ['a.ts 4:16', OVER],
  ['a.ts 5:16', OVER],
  ['a.ts 6:16', OVER],
  ['a.ts 8:13', MADE],
  ['b.ts 0:16', OTHER],
]);
const LOOKUP: DefinitionLookup = {
  symbolAt: (p, row, column) => POINTS.get(`${p} ${String(row)}:${String(column)}`),
  symbolNamed: () => undefined,
  hasSymbol: (fqn) => SYMBOLS.has(fqn),
  isIndexed: (p) => p === 'a.ts' || p === 'b.ts' || p === 'm.ts' || p === 'm.tsx',
  importBindings: () => [],
  dunderAll: () => undefined,
  exactDunderAll: () => undefined,
};

const made: LspCheckerLink[] = [];
afterEach(async () => {
  for (const r of made.splice(0)) await r.close();
});

async function opened(fake: FakeLsp): Promise<TsCheckerResolver> {
  const r = link(fake);
  await r.open({ rootPath: '/ws', definitions: LOOKUP });
  return r;
}

function site(row: number, column: number, kind: RefKind = 'call', file = 'm.ts'): RefSite {
  const id = `${kind}@${String(row)}:${String(column)}`;
  return {
    id,
    nodeId: id,
    filePath: wsPath(file),
    kind,
    scope: '$root',
    position: { row, column },
    nameParts: ['x', 'y'],
  };
}

/** Answers from a table keyed `row:column` (`type row:column` for typeDefinition). */
function table(rows: Readonly<Record<string, unknown>>): Handler {
  return (method, params) => {
    if (method !== 'textDocument/definition' && method !== 'textDocument/typeDefinition')
      return undefined;
    const key = `${method === 'textDocument/typeDefinition' ? 'type ' : ''}${askedAt(params)}`;
    return { result: rows[key] ?? null };
  };
}

const asked = (fake: FakeLsp) =>
  fake.requests
    .filter((q) => q.method.startsWith('textDocument/'))
    .map((q) => `${q.method} ${askedAt(q.params)}`);
const line = (r: Resolution): string =>
  `${r.status} ${r.reason ?? '-'} ${r.target?.fqn ?? '-'} ${String(r.confidence)}${r.candidates === undefined ? '' : ` [${r.candidates.map((c) => c.fqn).join(' ')}]`}`;
const lines = (rs: readonly Resolution[]): string[] => rs.map(line);

describe('TsCheckerResolver: identity (decision 546)', () => {
  it('is ts-checker, a headless checker answering call sites in .ts, .tsx, .mts and .cts', () => {
    const r = new TsCheckerResolver({
      onWarning: () => {},
      host: fakeLsp().host,
      command: ['node'],
      readText: async () => '',
      realpath: async (p) => p,
    });
    expect(r.id).toBe('ts-checker');
    expect(r.precision).toBe('checker');
    expect(r.capabilities).toEqual({
      extensions: ['.ts', '.tsx', '.mts', '.cts'],
      kinds: ['call'],
      host: 'headless',
      maxConcurrentFiles: 1,
    });
  });

  it('conforms to the resolver suite', async () => {
    const fake = fakeLsp(table({}));
    const make = () => {
      const r = new TsCheckerResolver({
        onWarning: () => {},
        host: fake.host,
        command: ['node', '-e', 'server'],
        readText: async () => '',
        realpath: async (p) => p,
      });
      made.push(r);
      return r;
    };
    expect(await verifyResolverContract('ts-checker', make)).toEqual([]);
  });
});

describe('TsCheckerResolver: the files it reads', () => {
  it.each(['m.ts', 'm.tsx', 'dir/m.mts', 'dir/m.cts'])('asks the server about %s', async (file) => {
    const fake = fakeLsp(table({ '2:3': [loc(B_TS, 0, 16)] }));
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath(file), [site(2, 3, 'call', file)]);
    await settle();
    expect(asked(fake)).toEqual(['textDocument/definition 2:3']);
    expect(lines(resolutions)).toEqual([`resolved - ${OTHER} 1`]);
  });

  it.each(['m.js', 'm.jsx', 'm.d.ts', 'm.d.mts', 'm.d.cts', 'm.py', 'm.ts.txt'])(
    'answers every site of %s unsupported-language without asking',
    async (file) => {
      const fake = fakeLsp(table({ '2:3': [loc(B_TS, 0, 16)] }));
      const r = await opened(fake);
      const { resolutions } = await r.resolve(wsPath(file), [
        site(2, 3, 'call', file),
        site(2, 3, 'receiver-type', file),
      ]);
      await settle();
      expect(asked(fake)).toEqual([]);
      expect(lines(resolutions)).toEqual([
        'unresolved unsupported-language - 0',
        'unresolved unsupported-language - 0',
      ]);
    },
  );

  it('opens a .ts file it is told about and ignores a .js or .d.ts one', async () => {
    const fake = fakeLsp(table({}));
    const r = await opened(fake);
    await r.fileChanged(wsPath('m.ts'), 'let a = 1;\n');
    await r.fileChanged(wsPath('m.js'), 'let b = 1;\n');
    await r.fileChanged(wsPath('m.d.ts'), 'declare let c: 1;\n');
    await r.resolve(wsPath('m.ts'), [site(0, 4)]);
    await settle();
    const opens = fake.notifications
      .filter((n) => n.method === 'textDocument/didOpen')
      .map((n) => JSON.stringify(n.params));
    expect(opens).toHaveLength(1);
    expect(opens[0]).toContain('file:///ws/m.ts');
    expect(opens[0]).toContain('let a = 1;');
  });
});

describe('TsCheckerResolver: the kinds it answers', () => {
  it('declines every site but a call no-resolver without asking (decision 544)', async () => {
    const fake = fakeLsp(
      table({
        '2:3': [loc(A_TS, 1, 2)],
        '3:0': [loc(B_TS, 0, 16)],
        'type 3:0': [loc(A_TS, 8, 13)],
      }),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath('m.ts'), [
      site(0, 9, 'import'),
      site(2, 3, 'call'),
      site(3, 0, 'receiver'),
      site(3, 0, 'receiver-type'),
      site(4, 6, 'base'),
    ]);
    await settle();
    expect(lines(resolutions)).toEqual([
      'unresolved no-resolver - 0',
      `resolved - ${GET} 1`,
      'unresolved no-resolver - 0',
      'unresolved no-resolver - 0',
      'unresolved no-resolver - 0',
    ]);
    expect(asked(fake)).toEqual(['textDocument/definition 2:3']);
  });
});

function link(fake: FakeLsp): TsCheckerResolver {
  const r = new TsCheckerResolver({
    onWarning: () => {},
    host: fake.host,
    command: ['node', '-e', 'server'],
    readText: async (path) => `// ${path}\n`,
    realpath: async (path) => path,
  });
  made.push(r);
  return r;
}
const alive = (fake: FakeLsp): boolean[] => fake.servers.map((x) => x.alive());

describe('TsCheckerResolver: warm (decision 544)', () => {
  it('starts the server on the root at once, and open of that root asks the same server', async () => {
    const fake = fakeLsp(table({ '2:3': [loc(B_TS, 0, 16)] }));
    const r = link(fake);
    r.warm('/ws');
    expect(fake.servers).toHaveLength(1);
    await settle();
    const init = fake.requests.find((q) => q.method === 'initialize');
    expect(init?.params).toMatchObject({ rootUri: 'file:///ws' });
    await r.open({ rootPath: '/ws', definitions: LOOKUP });
    const { resolutions } = await r.resolve(wsPath('m.ts'), [site(2, 3)]);
    expect(lines(resolutions)).toEqual([`resolved - ${OTHER} 1`]);
    expect(fake.servers).toHaveLength(1);
  });

  it('warmed twice on one root starts one server', () => {
    const fake = fakeLsp();
    const r = link(fake);
    r.warm('/ws');
    r.warm('/ws');
    expect(fake.servers).toHaveLength(1);
  });

  it('open of another root ends the warmed server and starts its own', async () => {
    const fake = fakeLsp(table({}));
    const r = link(fake);
    r.warm('/other');
    await settle();
    await r.open({ rootPath: '/ws', definitions: LOOKUP });
    await settle();
    expect(alive(fake)).toEqual([false, true]);
  });

  it('close ends a warmed server that was never opened, and a second close is harmless', async () => {
    const fake = fakeLsp();
    const r = link(fake);
    r.warm('/ws');
    await settle();
    await r.close();
    await r.close();
    expect(alive(fake)).toEqual([false]);
  });

  it('is not open by warming: resolve still rejects workspace-not-open', async () => {
    const r = link(fakeLsp());
    r.warm('/ws');
    await expect(r.resolve(wsPath('m.ts'), [site(2, 3)])).rejects.toThrow('workspace-not-open');
  });
});

/** The notifications a server is sent after `initialized`, in order: the method, and the file it is about. */
function sent(fake: FakeLsp, server = 0): string[] {
  return fake.notifications
    .filter((n) => n.server === server && n.method !== 'initialized')
    .map(({ method, params }) => {
      const uri = /"uri":"([^"]*)"/.exec(JSON.stringify(params))?.[1];
      return uri === undefined ? method : `${method} ${uri.replace('file:///ws/', '')}`;
    });
}

// Loop 15 decision 770: the server answers from what the index read, not from the disk.
describe('TsCheckerResolver: the files as the index read them', () => {
  const directories = { '.': ['a.ts', 'm.ts', 'lib/'], lib: ['b.d.ts'] };
  const CODE = ['a.ts', 'm.ts', 'v.tsx', 'm.mts', 'c.cts', 'n.js', 'j.jsx', 'e.mjs', 'r.cjs'];
  const PATHS = [...CODE, 'lib/b.d.ts', 'package.json', 'x.py', 'notes.md'];
  const GIVEN = [
    'cpg/files',
    ...CODE.map((path) => `textDocument/didOpen ${path}`),
    'textDocument/didOpen lib/b.d.ts',
    'textDocument/didOpen package.json',
  ];
  function given(fake: FakeLsp, over: Partial<TsCheckerOptions> = {}): TsCheckerResolver {
    const r = new TsCheckerResolver({
      onWarning: () => {},
      host: fake.host,
      command: ['node'],
      readText: async (path) => `// ${path}\n`,
      realpath: async (path) => path,
      indexed: () => ({ directories, paths: PATHS.map((path) => wsPath(path)) }),
      ...over,
    });
    made.push(r);
    return r;
  }

  it.each([false, true])(
    'the list, then each file a TypeScript program may read, before the first question (warmed: %s)',
    async (isWarmed) => {
      const atQuestion: string[][] = [];
      const fake = fakeLsp((method) => {
        if (method === 'textDocument/definition') atQuestion.push(sent(fake));
        return undefined;
      });
      const r = given(fake);
      if (isWarmed) {
        r.warm('/ws');
        await settle();
      }
      await r.open({ rootPath: '/ws', definitions: LOOKUP });
      await r.resolve(wsPath('m.ts'), [site(2, 3)]);
      expect(atQuestion).toEqual([GIVEN]);
      const list = fake.notifications.find(({ method }) => method === 'cpg/files');
      expect(list?.params).toEqual({ directories });
      const text = fake.notifications.find(({ params }) =>
        JSON.stringify(params).includes('/lib/b.d.ts"'),
      );
      expect(text?.params).toMatchObject({ textDocument: { text: '// /ws/lib/b.d.ts\n' } });
    },
  );

  it('the walk is asked for its files at open, not when the server is warmed: it has not ended by then', async () => {
    let isWalked = false;
    const r = given(fakeLsp(), {
      indexed: () => {
        if (!isWalked) throw new Error('the walk has not ended');
        return { directories, paths: [] };
      },
    });
    r.warm('/ws');
    await settle();
    isWalked = true;
    await expect(r.open({ rootPath: '/ws', definitions: LOOKUP })).resolves.toBeUndefined();
  });

  it('a server that starts again is given all of it again', async () => {
    const fake = fakeLsp();
    const r = given(fake);
    await r.open({ rootPath: '/ws', definitions: LOOKUP });
    await r.resolve(wsPath('m.ts'), [site(2, 3)]);
    fake.servers[0]?.exit(1);
    await settle();
    await r.resolve(wsPath('m.ts'), [site(2, 3)]);
    expect(sent(fake, 1)).toEqual(GIVEN);
  });

  it('a file given before is still asked cold: no program was built for it yet (decision 544)', async () => {
    const fake = fakeLsp(slow({ 2: 150 }));
    const r = given(fake);
    await r.open({ rootPath: '/ws', definitions: LOOKUP });
    const budget = { perSiteMs: 40, perFileMs: 80, warmupMs: 1000 };
    const { resolutions } = await r.resolve(wsPath('m.ts'), [site(2, 3)], { budget });
    expect(resolutions.map(({ status }) => status)).toEqual(['resolved']);
  });
});

describe('TsCheckerResolver: settling an answer', () => {
  it('resolves an overload set (locations of one fqn) at confidence 1, target the first location', async () => {
    const fake = fakeLsp(
      table({
        '2:3': [loc(A_TS, 4, 16), loc(A_TS, 5, 16), loc(A_TS, 6, 16)],
      }),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath('m.ts'), [site(2, 3)]);
    expect(lines(resolutions)).toEqual([`resolved - ${OVER} 1`]);
    const [only] = resolutions;
    expect(only?.target).toEqual({ fqn: OVER, filePath: 'a.ts' });
    expect(only?.definition).toEqual({ filePath: 'a.ts', position: { row: 4, column: 16 } });
    expect(only !== undefined && 'reason' in only).toBe(false);
    expect(only !== undefined && 'candidates' in only).toBe(false);
  });

  it('keeps locations of two fqns ambiguous with every candidate', async () => {
    const fake = fakeLsp(table({ '2:3': [loc(B_TS, 0, 16), loc(A_TS, 1, 2)] }));
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath('m.ts'), [site(2, 3)]);
    expect(lines(resolutions)).toEqual([`ambiguous - ${OTHER} 0.5 [${GET} ${OTHER}]`]);
  });

  it('keeps an overload set ambiguous when another fqn is among its locations', async () => {
    const fake = fakeLsp(
      table({
        '2:3': [loc(A_TS, 4, 16), loc(A_TS, 5, 16), loc(A_TS, 1, 2)],
      }),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath('m.ts'), [site(2, 3)]);
    expect(lines(resolutions)).toEqual([`ambiguous - ${OVER} 0.5 [${GET} ${OVER}]`]);
  });

  it('places what placeAnswer places otherwise: outside the workspace, off a definer, none, self', async () => {
    const fake = fakeLsp(
      table({
        '2:3': [loc(OUTSIDE, 10, 4)],
        '3:3': [loc(A_TS, 2, 9)],
        '4:3': [],
        '5:3': [loc('file:///ws/m.ts', 5, 3)],
      }),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath('m.ts'), [
      site(2, 3),
      site(3, 3),
      site(4, 3),
      site(5, 3),
    ]);
    expect(lines(resolutions)).toEqual([
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
      'unresolved self - 0',
    ]);
  });

  it('marks every answer resolvedBy ts-checker', async () => {
    const fake = fakeLsp(table({ '2:3': [loc(A_TS, 1, 2)] }));
    const r = await opened(fake);
    const { resolutions, diagnostics } = await r.resolve(wsPath('m.ts'), [
      site(2, 3),
      site(0, 0, 'import'),
    ]);
    expect(resolutions.map((x) => x.resolvedBy)).toEqual(['ts-checker', 'ts-checker']);
    expect(diagnostics.resolverId).toBe('ts-checker');
  });
});

// Not exercised here: the budget, cancellation, readiness and restarts, which are LspCheckerLink's
// and lsp/link.test.ts's.

// Loop 15, sprint 15E: what loop 15 decision 677 gave ty holds for this link too. A server that starts again is
// not `degraded`, and the sites it took with it are lost all the same: the batch is, and the user is told once.
const linkOf = async (handler: Handler, warnings: string[]) => {
  const r = new TsCheckerResolver({
    host: fakeLsp(handler).host,
    command: ['node'],
    readText: async () => '',
    realpath: async (p) => p,
    concurrency: 1,
    onWarning: (message) => warnings.push(message),
  });
  made.push(r);
  await r.open({ rootPath: '/ws', definitions: LOOKUP });
  return r;
};

describe('TsCheckerResolver: a site the server leaves unanswered is said', () => {
  it('a server that dies on a site and starts again: the batch is degraded, and the end says how many and why, once', async () => {
    const warnings: string[] = [];
    const r = await linkOf((method, params, life) => {
      if (method !== 'textDocument/definition') return undefined;
      return life === 0 && askedAt(params) === '3:3' ? 'exit' : { result: [loc(B_TS, 0, 16)] };
    }, warnings);
    const file = wsPath('m.ts');
    const { resolutions, diagnostics } = await r.resolve(file, [
      site(2, 3),
      site(3, 3),
      site(4, 3),
    ]);
    expect(resolutions.map((x) => x.reason ?? x.status)).toEqual([
      'resolved',
      'backend-unavailable',
      'resolved',
    ]);
    expect(diagnostics).toMatchObject({ backend: 'ready', degraded: true, timedOutSites: 0 });
    // The next file is answered: its batch is whole, and the count stays.
    const next = await r.resolve(wsPath('a.ts'), [site(2, 3, 'call', 'a.ts')]);
    expect(next.diagnostics.degraded).toBe(false);
    expect(warnings).toEqual([]);
    await r.close();
    await r.close();
    expect(warnings).toEqual([
      "typescript did not answer 1 site(s) (language server exited with code 1); they keep ts-path's answers",
    ]);
  });

  it('an error in place of an answer is one too; what it says of nothing, or was not asked, is not', async () => {
    const warnings: string[] = [];
    const r = await linkOf((method, params) => {
      if (method !== 'textDocument/definition') return undefined;
      return askedAt(params) === '3:3'
        ? { error: { code: -32603, message: 'boom' } }
        : { result: null };
    }, warnings);
    const sites = [site(2, 3), site(3, 3), site(0, 0, 'import')];
    const { resolutions } = await r.resolve(wsPath('m.ts'), sites);
    expect(resolutions.map((x) => x.reason)).toEqual([
      'no-definition',
      'provider-error',
      'no-resolver',
    ]);
    await r.close();
    expect(warnings).toEqual(["typescript did not answer 1 site(s); they keep ts-path's answers"]);
  });

  it("a file's first site, asked alone, is counted as any other", async () => {
    const warnings: string[] = [];
    const r = await linkOf((method, _params, life) => {
      if (method !== 'textDocument/definition') return undefined;
      return life === 0 ? 'exit' : { result: [loc(B_TS, 0, 16)] };
    }, warnings);
    const { resolutions, diagnostics } = await r.resolve(wsPath('m.ts'), [site(2, 3), site(3, 3)]);
    expect(resolutions.map((x) => x.reason ?? x.status)).toEqual([
      'backend-unavailable',
      'resolved',
    ]);
    expect(diagnostics).toMatchObject({ backend: 'ready', degraded: true, timedOutSites: 0 });
    await r.close();
    expect(warnings).toEqual([
      "typescript did not answer 1 site(s) (language server exited with code 1); they keep ts-path's answers",
    ]);
  });

  // C-RESOLVE INV-23 gives every site of a dead server's file one reason; the count is of what it would have
  // been asked, or the user reads of more links lost than there can be.
  it('a server dead for good: every site is backend-unavailable, and only the calls are counted', async () => {
    const warnings: string[] = [];
    const r = await linkOf(() => 'exit', warnings);
    const { resolutions, diagnostics } = await r.resolve(wsPath('m.ts'), [
      site(0, 0, 'import'),
      site(2, 3),
      site(3, 3, 'receiver'),
      site(4, 3),
    ]);
    expect(resolutions.map((x) => x.reason)).toEqual([
      'backend-unavailable',
      'backend-unavailable',
      'backend-unavailable',
      'backend-unavailable',
    ]);
    expect(diagnostics).toMatchObject({ backend: 'degraded', degraded: true });
    await r.close();
    expect(warnings).toEqual([
      "typescript did not answer 2 site(s) (language server exited with code 1); they keep ts-path's answers",
    ]);
  });

  it('every site answered: nothing is said', async () => {
    const warnings: string[] = [];
    const r = await linkOf(table({ '2:3': [loc(B_TS, 0, 16)] }), warnings);
    const { diagnostics } = await r.resolve(wsPath('m.ts'), [site(2, 3), site(3, 3)]);
    expect(diagnostics.degraded).toBe(false);
    await r.close();
    expect(warnings).toEqual([]);
  });
});

/** Answers other() everywhere, `delays[row]` ms late (0 when absent). */
const slow =
  (delays: Readonly<Record<number, number>>): Handler =>
  (method, params) => {
    if (method !== 'textDocument/definition') return undefined;
    const row = Number(askedAt(params).split(':')[0]);
    return new Promise((done) => {
      setTimeout(() => done({ result: [loc(B_TS, 0, 16)] }), delays[row] ?? 0);
    });
  };

describe("TsCheckerResolver: a file's first site is asked cold (decision 544)", () => {
  const BUDGET = { perSiteMs: 40, perFileMs: 80, warmupMs: 1000 };
  const run = async (r: TsCheckerResolver, refs: RefSite[]) => {
    const { resolutions, diagnostics } = await r.resolve(wsPath('m.ts'), refs, { budget: BUDGET });
    return [lines(resolutions).map((l) => l.split(' - ')[0]), diagnostics.timedOutSites];
  };

  it('answers a first site slower than both budgets, and starts them after it', async () => {
    const fake = fakeLsp(slow({ 2: 150 }));
    const r = await opened(fake);
    expect(await run(r, [site(0, 9, 'import'), site(2, 3), site(3, 3)])).toEqual([
      ['unresolved no-resolver', 'resolved', 'resolved'],
      0,
    ]);
    expect(asked(fake)).toEqual(['textDocument/definition 2:3', 'textDocument/definition 3:3']);
  });

  it('holds every later site to perSiteMs', async () => {
    const r = await opened(fakeLsp(slow({ 3: 150 })));
    expect(await run(r, [site(2, 3), site(3, 3)])).toEqual([['resolved', 'unresolved timeout'], 1]);
  });

  it('holds the first site to perSiteMs once the file is open', async () => {
    const delays: Record<number, number> = {};
    const r = await opened(fakeLsp(slow(delays)));
    await run(r, [site(2, 3)]);
    delays[2] = 150;
    expect(await run(r, [site(2, 3)])).toEqual([['unresolved timeout'], 1]);
  });

  it('gives a server that never answers the allowance once, not once a file', async () => {
    const fake = fakeLsp((method) => (method === 'textDocument/definition' ? 'hang' : undefined));
    const warnings: string[] = [];
    const r = new TsCheckerResolver({
      onWarning: (message) => warnings.push(message),
      host: fake.host,
      command: ['node'],
      readText: async () => '',
      realpath: async (path) => path,
      coldSiteMs: 200,
    });
    made.push(r);
    await r.open({ rootPath: '/ws', definitions: LOOKUP });
    const timed = async (file: string) => {
      const t = performance.now();
      const { diagnostics } = await r.resolve(wsPath(file), [site(2, 3, 'call', file)], {
        budget: BUDGET,
      });
      expect(diagnostics).toMatchObject({ timedOutSites: 1, degraded: true });
      return performance.now() - t;
    };
    expect(await timed('m.ts')).toBeGreaterThan(190);
    expect(await timed('a.ts')).toBeLessThan(150);
    await r.close();
    expect(warnings).toEqual(["typescript did not answer 2 site(s); they keep ts-path's answers"]);
  });
});

/** The smallest checker link: it keeps the base link's `outside`, which names nothing. */
class PlainOutside extends LspCheckerLink {
  readonly id = 'plain';
  readonly capabilities: ResolverCapabilities = {
    extensions: ['.ts'],
    kinds: ['call'],
    host: 'headless',
    maxConcurrentFiles: 1,
  };

  protected reads(): boolean {
    return true;
  }

  protected before(): undefined {
    return undefined;
  }
}

/** A TypeScript checker link on `fake`; `base`: one that keeps the base link's `outside`. */
function buildOutside(fake: FakeLsp, outsideExternal: boolean, base = false): LspCheckerLink {
  const options = {
    host: fake.host,
    command: ['node', '-e', 'server'] as const,
    readText: async (path: string) => `// ${path}\n`,
    realpath: async (path: string) => path,
    onWarning: () => {},
    outsideExternal,
  };
  const r = base ? new PlainOutside(options) : new TsCheckerResolver(options);
  made.push(r);
  return r;
}

/** Opens `r` on /ws and answers three sites: TypeScript's lib, a package outside the root, one in it. */
async function runOutside(r: LspCheckerLink): Promise<string[]> {
  await r.open({ rootPath: '/ws', definitions: LOOKUP });
  return lines((await r.resolve(wsPath('m.ts'), [site(2, 3), site(3, 3), site(4, 3)])).resolutions);
}

// Owner request 2026-12-22: filling, the link answers a location outside the workspace that tsOutside
// names `external` (placeAnswer's rule, lsp/link.ts): TypeScript's own lib `builtin`, a package's
// declarations `external-root`; never without the option. The base link's `outside` names nothing, so a
// link that does not override it keeps no-definition even with the option.
describe('TsCheckerResolver: outsideExternal', () => {
  const answers = table({
    '2:3': [loc(OUTSIDE, 10, 4)],
    '3:3': [loc('file:///usr/lib/node_modules/zod/index.d.ts', 0, 0)],
    // In the root but not indexed: the contract leaves the miss (placeAnswer's doc).
    '4:3': [loc('file:///ws/node_modules/zod/index.d.ts', 0, 0)],
  });

  it('with it, TypeScript lib is external builtin and a package outside the root external-root; without, no-definition', async () => {
    expect(await runOutside(buildOutside(fakeLsp(answers), true))).toEqual([
      'external builtin - 1',
      'external external-root - 1',
      'unresolved no-definition - 0',
    ]);
    expect(await runOutside(buildOutside(fakeLsp(answers), false))).toEqual([
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
    ]);
  });

  it("the base link's outside names nothing: no-definition even with the option", async () => {
    expect(await runOutside(buildOutside(fakeLsp(answers), true, true))).toEqual([
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
      'unresolved no-definition - 0',
    ]);
  });
});

describe('tsOutside (owner request 2026-12-22)', () => {
  it.each([
    ['file:///ws/node_modules/typescript/lib/lib.es5.d.ts', 'builtin'],
    ['file:///ws/node_modules/typescript/lib/lib.dom.d.ts', 'builtin'],
    // Round two (test review): only TypeScript's own lib.*.d.ts is builtin, not every file of the package.
    ['file:///ws/node_modules/typescript/lib/typescript.d.ts', 'library'],
    ['file:///ws/node_modules/@types/node/fs.d.ts', 'library'],
    ['file:///ws/node_modules/zod/index.d.ts', 'library'],
    ['file:///ws/node_modules/.bun/zod@3.0.0/node_modules/zod/lib/index.d.ts', 'library'],
    ['file:///elsewhere/x.ts', undefined],
    ['untitled:Untitled-1', undefined],
  ])('%s -> %s', (uri, expected) => expect(tsOutside(uri)).toBe(expected));
});
