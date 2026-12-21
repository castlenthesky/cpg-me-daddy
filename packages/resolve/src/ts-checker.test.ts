// TsCheckerResolver (U9.1.2, decision 543) on scripted servers. Expected values come from
// ts-checker.ts's doc comment and lsp/link.ts's placeAnswer (the nine behaviours), never from
// running it. The server itself is packages/engine/src/ts-checker-server.ts (tested there, for real).
import { afterEach, describe, expect, it } from 'vitest';
import { wsPath } from '../test/chain-contract';
import { askedAt, fakeLsp, loc, settle, type FakeLsp, type Handler } from '../test/fake-lsp';
import { verifyResolverContract } from '../test/resolver-contract';
import type { DefinitionLookup, RefKind, RefSite, Resolution } from './contract';
import { TsCheckerResolver } from './ts-checker';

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

const made: TsCheckerResolver[] = [];
afterEach(async () => {
  for (const r of made.splice(0)) await r.close();
});

async function opened(fake: FakeLsp): Promise<TsCheckerResolver> {
  const r = new TsCheckerResolver({
    host: fake.host,
    command: ['node', '-e', 'server'],
    readText: async (path) => `// ${path}\n`,
    realpath: async (path) => path,
  });
  made.push(r);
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

describe('TsCheckerResolver: identity (decision 543)', () => {
  it('is ts-checker, a headless checker answering call, receiver and receiver-type in .ts, .tsx, .mts and .cts', () => {
    const r = new TsCheckerResolver({
      host: fakeLsp().host,
      command: ['node'],
      readText: async () => '',
      realpath: async (p) => p,
    });
    expect(r.id).toBe('ts-checker');
    expect(r.precision).toBe('checker');
    expect(r.capabilities).toEqual({
      extensions: ['.ts', '.tsx', '.mts', '.cts'],
      kinds: ['call', 'receiver', 'receiver-type'],
      host: 'headless',
      maxConcurrentFiles: 1,
    });
  });

  it('conforms to the resolver suite', async () => {
    const fake = fakeLsp(table({}));
    const make = () => {
      const r = new TsCheckerResolver({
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
  it('declines import and base sites no-resolver without asking, and asks call, receiver and receiver-type', async () => {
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
      `resolved - ${OTHER} 1`,
      `resolved - ${MADE} 1`,
      'unresolved no-resolver - 0',
    ]);
    expect(asked(fake).toSorted()).toEqual([
      'textDocument/definition 2:3',
      'textDocument/definition 3:0',
      'textDocument/typeDefinition 3:0',
    ]);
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

  it('settles a receiver-type answer the same way', async () => {
    const fake = fakeLsp(
      table({
        'type 3:0': [loc(A_TS, 4, 16), loc(A_TS, 5, 16)],
        'type 4:0': [loc(A_TS, 1, 2), loc(B_TS, 0, 16)],
      }),
    );
    const r = await opened(fake);
    const { resolutions } = await r.resolve(wsPath('m.ts'), [
      site(3, 0, 'receiver-type'),
      site(4, 0, 'receiver-type'),
    ]);
    expect(lines(resolutions)).toEqual([
      `resolved - ${OVER} 1`,
      `ambiguous - ${GET} 0.5 [${GET} ${OTHER}]`,
    ]);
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
// and covered through BasedpyrightResolver (basedpyright.test.ts) on the same code.
