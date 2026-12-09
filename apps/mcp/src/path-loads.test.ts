// path_between and impact_of_change through LOADS (BMO-204, controller decisions 354 and 354a; C-MCP
// path_between amended): the imports layer walks LOADS, from an IMPORT to the own SYMBOL of each
// module file it loads, as it walks IMPORTS. Expected values are read off the hand-built payload by
// path.ts's step table and the reach mode's rule ("A depends on B"; backward is what depends on
// `from`), never from running code. A barrel chain, as tsc reads it: web/app.tsx imports Button from
// './components' (components/index.ts, `export * from './button'`), whose button/index.ts has
// `export { Button } from './Button'`. The IMPORTS edges go to the definer, past both barrels.
import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { pathBetween, type PathArgs } from './path';

type Node = GraphPayload['nodes'][number];
type Edge = GraphPayload['edges'][number];
const REV = { revision_id: 'R', status: 'ready' };
const FILES = [
  'web/app.tsx',
  'web/components/index.ts',
  'web/components/button/index.ts',
  'web/components/button/Button.tsx',
];
const fileNode = (path: string): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'typescript', revision_id: 'R', version: 1, status: 'ready' },
});
const decl = (id: string, type: string, name: string, file: string): Node => ({
  id,
  type,
  data: { name, file, range: '1:0-9:0', ...REV },
});
const sym = (id: string, fqn: string): Node => ({ id, type: 'SYMBOL', data: { fqn } });
const imp = (id: string, file: string): Node => ({
  id,
  type: 'IMPORT',
  data: { file, range: '1:0-1:30', ...REV },
});
const e = (source: string, type: string, target: string, data?: Record<string, unknown>): Edge =>
  data === undefined ? { source, target, type } : { source, target, type, data };

const [APP = '', CIDX = '', BIDX = '', BTN = ''] = FILES;
const BARRELS: GraphPayload = {
  seq: 1,
  nodes: [
    ...FILES.map(fileNode),
    decl('mod:app', 'MODULE', 'app', APP),
    decl('mod:cidx', 'MODULE', 'index', CIDX),
    decl('mod:bidx', 'MODULE', 'index', BIDX),
    decl('mod:btn', 'MODULE', 'Button', BTN),
    decl('fn:Button', 'METHOD', 'Button', BTN),
    sym('s:app', `\`${APP}\`/`),
    sym('s:cidx', `\`${CIDX}\`/`),
    sym('s:bidx', `\`${BIDX}\`/`),
    sym('s:btn', `\`${BTN}\`/`),
    sym('s:Button', `\`${BTN}\`/Button().`),
    imp('imp:app', APP),
    imp('imp:cidx', CIDX),
    imp('imp:bidx', BIDX),
  ],
  edges: [
    e('mod:app', 'DEFINES', 's:app'),
    e('mod:cidx', 'DEFINES', 's:cidx'),
    e('mod:bidx', 'DEFINES', 's:bidx'),
    e('mod:btn', 'DEFINES', 's:btn'),
    e('fn:Button', 'DEFINES', 's:Button'),
    e('mod:btn', 'DECLARES', 'fn:Button'),
    e('mod:app', 'DECLARES', 'imp:app'),
    e('mod:cidx', 'DECLARES', 'imp:cidx'),
    e('mod:bidx', 'DECLARES', 'imp:bidx'),
    e('imp:app', 'IMPORTS', 's:Button', { status: 'resolved' }),
    e('imp:bidx', 'IMPORTS', 's:Button', { status: 'resolved' }),
    e('imp:app', 'LOADS', 's:cidx'),
    e('imp:cidx', 'LOADS', 's:bidx'),
    e('imp:bidx', 'LOADS', 's:btn'),
  ],
};

const source = (p: GraphPayload): GraphSource => ({
  status: () => ({
    state: 'ready',
    root: '/ws',
    store: 'memory',
    engine: null,
    configFile: null,
    warnings: [],
    generation: 1,
    updatedAt: 1,
    error: null,
  }),
  read: () => Promise.resolve(p),
  query: () => Promise.resolve(null),
  analyzeConfig: () => null,
  close: () => Promise.resolve(),
});
const ask = (args: PathArgs): Promise<Envelope> => pathBetween(source(BARRELS), args);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
const resultOf = (env: Envelope): Record<string, unknown> =>
  isRecord(env.result) ? env.result : {};
/** Each reach row as [id, distance, via type, via along]. */
function via(env: Envelope): unknown[][] {
  const rows = resultOf(env)['rows'];
  if (!Array.isArray(rows)) throw new Error('rows is not a list');
  return rows.filter(isRecord).map((r) => {
    const v = isRecord(r['via']) ? r['via'] : {};
    return [r['id'], r['distance'], v['type'], v['along']];
  });
}

describe('impact_of_change through a barrel chain (decision 354a)', () => {
  it("backward from button/index.ts's MODULE: the barrel that re-exports it, and the app that imports that barrel", async () => {
    const env = await ask({
      from: 'mod:bidx',
      layers: ['imports'],
      direction: 'backward',
      view: 'rows',
    });
    expect(via(env)).toStrictEqual([
      ['s:bidx', 1, 'DEFINES', true],
      ['imp:cidx', 2, 'LOADS', false],
      ['mod:cidx', 3, 'DECLARES', false],
      ['s:cidx', 4, 'DEFINES', true],
      ['imp:app', 5, 'LOADS', false],
      ['mod:app', 6, 'DECLARES', false],
      ['s:app', 7, 'DEFINES', true],
    ]);
  });

  it('forward from the app: what it depends on includes both barrels, by LOADS', async () => {
    const env = await ask({
      from: 'mod:app',
      layers: ['imports'],
      direction: 'forward',
      view: 'rows',
    });
    const ids = via(env).map((r) => r[0]);
    expect(ids).toContain('mod:cidx');
    expect(ids).toContain('mod:bidx');
    expect(via(env).find((r) => r[0] === 's:cidx')).toStrictEqual(['s:cidx', 2, 'LOADS', true]);
  });
});

describe('path_between over LOADS', () => {
  it('the app reaches the barrel it imports: DECLARES down, LOADS, DEFINES back', async () => {
    const env = await ask({ from: 'mod:app', to: 'mod:cidx', layers: ['imports'] });
    expect(resultOf(env)['verdict']).toBe('found');
    const paths = resultOf(env)['paths'];
    const first = Array.isArray(paths) && isRecord(paths[0]) ? paths[0] : {};
    const steps = Array.isArray(first['steps']) ? first['steps'].filter(isRecord) : [];
    expect(steps.map((s) => s['type'])).toStrictEqual(['DECLARES', 'LOADS', 'DEFINES']);
  });
});
