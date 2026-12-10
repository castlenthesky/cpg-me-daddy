// path_between and impact_of_change through IMPORTS_PACKAGE (schema version 15, ND-17, U8b): the
// imports layer walks IMPORTS_PACKAGE from an IMPORT to the PACKAGE it imports. Expected values are
// read off the hand-built payload by path.ts's step table, the reach mode's rule ("A depends on B";
// backward is what depends on `from`) and the impact view's V1 to V6, never from running code.
// a.ts and b.ts import lodash; c.ts's import loads a.ts's module.
import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource } from './graph-source';
import { PATH_VERDICTS, pathBetween, type PathArgs } from './path';

type Node = GraphPayload['nodes'][number];
type Edge = GraphPayload['edges'][number];
const REV = { revision_id: 'R', status: 'ready' };
const P = 'pkg:npm/lodash';
const fileNode = (path: string): Node => ({
  id: `file:${path}`,
  type: 'FILE',
  data: { path, language: 'typescript', revision_id: 'R', version: 1, status: 'ready' },
});
const mod = (id: string, file: string): Node => ({
  id,
  type: 'MODULE',
  data: { name: id, file, range: '1:0-9:0', ...REV },
});
const imp = (id: string, file: string): Node => ({
  id,
  type: 'IMPORT',
  data: { file, range: '1:0-1:30', ...REV },
});
const sym = (id: string): Node => ({ id, type: 'SYMBOL', data: { fqn: id } });
const e = (source: string, type: string, target: string): Edge => ({ source, target, type });

const PAYLOAD: GraphPayload = {
  seq: 1,
  nodes: [
    ...['a.ts', 'b.ts', 'c.ts'].map(fileNode),
    { id: P, type: 'PACKAGE', data: { purl: P, name: 'lodash', ecosystem: 'npm' } },
    mod('mod:a', 'a.ts'),
    mod('mod:b', 'b.ts'),
    mod('mod:c', 'c.ts'),
    sym('s:mod:a'),
    sym('s:mod:b'),
    sym('s:mod:c'),
    imp('imp:a', 'a.ts'),
    imp('imp:b', 'b.ts'),
    imp('imp:c', 'c.ts'),
  ],
  edges: [
    e('mod:a', 'DEFINES', 's:mod:a'),
    e('mod:b', 'DEFINES', 's:mod:b'),
    e('mod:c', 'DEFINES', 's:mod:c'),
    e('mod:a', 'DECLARES', 'imp:a'),
    e('mod:b', 'DECLARES', 'imp:b'),
    e('mod:c', 'DECLARES', 'imp:c'),
    e('imp:a', 'IMPORTS_PACKAGE', P),
    e('imp:b', 'IMPORTS_PACKAGE', P),
    // Not a step: an IMPORTS_PACKAGE edge to a node that is no PACKAGE.
    e('imp:b', 'IMPORTS_PACKAGE', 'mod:c'),
    e('imp:c', 'LOADS', 's:mod:a'),
    // Not a step: an IMPORTS_PACKAGE edge from a node that is no IMPORT.
    e('mod:c', 'IMPORTS_PACKAGE', P),
  ],
};

const sourceOf = (payload: GraphPayload): GraphSource => ({
  status: () => ({
    state: 'ready',
    root: '/ws-path-packages-not-on-disk',
    store: 'memory',
    engine: null,
    configFile: null,
    warnings: [],
    generation: 1,
    updatedAt: 1,
    error: null,
  }),
  read: () => Promise.resolve(payload),
  query: () => Promise.resolve(null),
  analyzeConfig: () => null,
  close: () => Promise.resolve(),
});
const ask = (args: PathArgs, payload = PAYLOAD): Promise<Envelope> =>
  pathBetween(sourceOf(payload), args);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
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

describe('path_between through IMPORTS_PACKAGE (ND-17, U8b)', () => {
  it('backward from a package: its importers, their modules, and what loads them', async () => {
    const env = await ask({ from: P, layers: ['imports'], direction: 'backward', view: 'rows' });
    expect(via(env)).toStrictEqual([
      ['imp:a', 1, 'IMPORTS_PACKAGE', false],
      ['imp:b', 1, 'IMPORTS_PACKAGE', false],
      ['mod:a', 2, 'DECLARES', false],
      ['mod:b', 2, 'DECLARES', false],
      ['s:mod:a', 3, 'DEFINES', true],
      ['s:mod:b', 3, 'DEFINES', true],
      ['imp:c', 4, 'LOADS', false],
      ['mod:c', 5, 'DECLARES', false],
      ['s:mod:c', 6, 'DEFINES', true],
    ]);
  });

  it('forward from a module: the package its import imports, never a non-PACKAGE target', async () => {
    const env = await ask({
      from: 'mod:b',
      layers: ['imports'],
      direction: 'forward',
      view: 'rows',
    });
    expect(via(env)).toStrictEqual([
      ['imp:b', 1, 'DECLARES', true],
      [P, 2, 'IMPORTS_PACKAGE', true],
    ]);
  });

  it('the impact of a package: each importing module, by import', async () => {
    const env = await ask({ from: P, layers: ['imports'] });
    const groups = resultOf(env)['groups'];
    expect(
      Array.isArray(groups) ? groups.filter(isRecord).map((g) => [g['file'], g['rows']]) : null,
    ).toStrictEqual([
      ['a.ts', [[1, 'MODULE', null, 1, 'import', true]]],
      ['b.ts', [[1, 'MODULE', null, 1, 'import', true]]],
      ['c.ts', [[2, 'MODULE', null, 1, 'import', true]]],
    ]);
  });

  it('a path from a module to a package', async () => {
    const env = await ask({ from: 'mod:c', to: P, layers: ['imports'] });
    const paths = resultOf(env)['paths'];
    const first = Array.isArray(paths) && isRecord(paths[0]) ? paths[0] : {};
    const steps = Array.isArray(first['steps']) ? first['steps'].filter(isRecord) : [];
    expect([
      resultOf(env)['length'],
      steps.map((s) => [s['type'], s['along'], s['layer']]),
    ]).toStrictEqual([
      5,
      [
        ['DECLARES', true, 'imports'],
        ['LOADS', true, 'imports'],
        ['DEFINES', false, 'imports'],
        ['DECLARES', true, 'imports'],
        ['IMPORTS_PACKAGE', true, 'imports'],
      ],
    ]);
  });

  it('only the imports layer walks it', async () => {
    const env = await ask({ from: P, layers: ['calls'], direction: 'backward', view: 'rows' });
    expect(via(env)).toStrictEqual([]);
  });

  it('a complete answer through a package; an edgeless import site is still import-no-edge', async () => {
    const args: PathArgs = { from: P, layers: ['imports'], direction: 'backward', view: 'rows' };
    const whole = resultOf(await ask(args));
    expect([whole['complete'], whole['verdict']]).toStrictEqual([
      true,
      PATH_VERDICTS.reachComplete,
    ]);
    const edgeless: GraphPayload = {
      ...PAYLOAD,
      nodes: PAYLOAD.nodes.map((n) =>
        n.id === 'imp:a' ? { ...n, data: { ...n.data, resolution_status: ['external'] } } : n,
      ),
    };
    const lower = resultOf(await ask(args, edgeless));
    expect([lower['complete'], lower['verdict'], lower['frontier']]).toStrictEqual([
      false,
      PATH_VERDICTS.reachLowerBound,
      { total: 1, kinds: [{ kind: 'import-no-edge', count: 1, sample: ['imp:a'] }] },
    ]);
  });

  it('path mode walks it along its edge only: no path from a package to its importer', async () => {
    const env = await ask({ from: P, to: 'mod:a', layers: ['imports'] });
    expect([resultOf(env)['found'], resultOf(env)['verdict']]).toStrictEqual([
      false,
      PATH_VERDICTS.complete,
    ]);
  });
});
