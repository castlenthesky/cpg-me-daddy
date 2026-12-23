// path_between's impact view (I2, BMO-218, folding BMO-207; controller decisions 359 and 359a; C-MCP
// path_between "Impact view" V1 to V9, the At and Reach mode paragraphs as I2 amends them, and I-36),
// over hand-built payloads. Every expected value is worked by hand from path.ts's STEP_TABLE as the
// reach mode walks it (backward: DEFINES to the SYMBOL, CALLS against to the CALL, IN_SCOPE to the
// METHOD or MODULE making it, IMPORTS and LOADS against to the IMPORT, DECLARES up to the container,
// INHERITS_FROM against to the subclass) and the contract's V rules, never from running code. hops
// counts the declarations on the cheapest walk from a seed (the seed is 0): a direct caller is 1 by
// three edges, a container 1 by one. A declaration's range starts on its line and runs three rows on,
// so V5's line (the first row) is never the end row.

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Envelope } from './envelope';
import type { GraphSource, SourceStatus } from './graph-source';
import {
  PATH_INVALID,
  PATH_NOTES,
  PATH_VERDICTS,
  noCodeAt,
  pathBetween,
  reachUnreadable,
} from './path';
import type { PathArgs } from './path';

type Node = GraphPayload['nodes'][number];
type Edge = GraphPayload['edges'][number];
type State = SourceStatus['state'];
const V = PATH_VERDICTS;
const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), says per language what is not read yet (unextracted), and counts every not-ready code FILE (counts.not_ready_files)';

const e = (source: string, type: string, target: string, data?: Record<string, unknown>): Edge =>
  data === undefined ? { source, target, type } : { source, target, type, data };
const FLAG = /^[<>~$?]/;
const OUT = new Map([
  ['CALL', 'CALLS'],
  ['IMPORT', 'IMPORTS'],
  ['TYPE_DECL', 'INHERITS_FROM'],
]);

/**
 * A payload from a table, in table order, every node ready at revision `rev`. `files p[:language
 * [:status]] ...` adds code FILEs (python, ready by default). Any other line is one node: `<id> <LABEL>
 * <file>:<line, or a range> [name] [flags]`; a bare line's range runs three rows on. name is a
 * declaration's name or a CALL's callee_name. Flags: `$` its SYMBOL s:<id> and the DEFINES edge; `<p`
 * DECLARES from p (from a CALL, IN_SCOPE to p; into a STATEMENT or RETURN, CONTAINS from p); `>t,u`
 * CALLS from a CALL (resolved; with `?`, ambiguous), IMPORTS from an IMPORT, INHERITS_FROM from a
 * TYPE_DECL; `~t` LOADS from an IMPORT.
 */
function graph(table: string, rev = 'R'): GraphPayload {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  for (const line of table.trim().split('\n')) {
    const [id = '', label = '', at = '', ...rest] = line.trim().split(/\s+/);
    if (id === 'files') {
      for (const spec of [label, at, ...rest].filter((s) => s !== '')) {
        const [path = '', language = 'python', status = 'ready'] = spec.split(':');
        const data = { path, language, revision_id: rev, version: 1, status };
        nodes.push({ id: `file:${path}`, type: 'FILE', data });
      }
      continue;
    }
    const file = at.slice(0, at.indexOf(':'));
    const where = at.slice(at.indexOf(':') + 1);
    const range = where.includes('-') ? where : `${where}:0-${Number(where) + 3}:0`;
    const name = rest.find((t) => !FLAG.test(t));
    const named = name === undefined ? {} : { [label === 'CALL' ? 'callee_name' : 'name']: name };
    const kind = label === 'CALL' ? { kind: 'call' } : {};
    const data = { file, range, revision_id: rev, status: 'ready', ...named, ...kind };
    nodes.push({ id, type: label, data });
    const status = rest.includes('?') ? 'ambiguous' : 'resolved';
    for (const flag of rest) {
      const to = flag.slice(1).split(',');
      if (flag === '$') {
        nodes.push({ id: `s:${id}`, type: 'SYMBOL', data: { fqn: id } });
        edges.push(e(id, 'DEFINES', `s:${id}`));
      } else if (flag.startsWith('<')) {
        const parent = flag.slice(1);
        if (label === 'CALL') edges.push(e(id, 'IN_SCOPE', parent));
        else if (label === 'STATEMENT' || label === 'RETURN') edges.push(e(parent, 'CONTAINS', id));
        else edges.push(e(parent, 'DECLARES', id));
      } else if (flag.startsWith('>')) {
        const type = OUT.get(label) ?? '';
        for (const t of to)
          edges.push(e(id, type, t, type === 'INHERITS_FROM' ? undefined : { status }));
      } else if (flag.startsWith('~')) {
        for (const t of to) edges.push(e(id, 'LOADS', t));
      }
    }
  }
  return { seq: 1, nodes, edges };
}
/** `p` with `data` merged into node `id`'s data. */
const withData = (p: GraphPayload, id: string, data: Record<string, unknown>): GraphPayload => ({
  ...p,
  nodes: p.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...data } } : n)),
});

// k.py on disk (F6): class K (1) whose method m (2) holds x = 1 (3), a blank line (4) and return x (5).
const K_TEXT = 'class K:\n    def m(self):\n        x = 1\n\n        return x\n';
let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'cpg-mcp-impact-'));
  await writeFile(join(root, 'k.py'), K_TEXT);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function sourceOf(p: GraphPayload, state: State = 'ready', read = () => Promise.resolve(p)) {
  const source: GraphSource = {
    status: () => ({
      state,
      root,
      store: 'memory',
      engine: null,
      configFile: null,
      warnings: [],
      generation: 1,
      updatedAt: 1,
      error: null,
    }),
    read,
    query: () => Promise.resolve(null),
    analyzeConfig: () => null,
    close: () => Promise.resolve(),
  };
  return source;
}
const ask = (p: GraphPayload, args: PathArgs, state: State = 'ready'): Promise<Envelope> =>
  pathBetween(sourceOf(p, state), args);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function resultOf(env: Envelope): Record<string, unknown> {
  if (!isRecord(env.result)) throw new Error(`no result: ${JSON.stringify(env)}`);
  return env.result;
}
type Group = { file: string; declarations: number; nearest: number; rows: unknown[][] };
function isGroup(value: unknown): value is Group {
  return isRecord(value) && typeof value['file'] === 'string' && Array.isArray(value['rows']);
}
function groupsOf(env: Envelope): Group[] {
  const groups = resultOf(env)['groups'];
  if (!Array.isArray(groups) || !groups.every(isGroup)) throw new Error('groups is not a list');
  return groups;
}
/** Each group as [file, ...its rows]. */
const byFile = (env: Envelope): unknown[][] => groupsOf(env).map((g) => [g.file, ...g.rows]);
/** One impact row (V5): [hops, kind, name, line, via, certain]. */
const r = (h: number, k: string, n: string | null, l: number, v: string, sure = true) =>
  [h, k, n, l, v, sure] as const;
/** by_distance from [hops, declarations, files] triples. */
const dist = (...rows: [number, number, number][]) =>
  rows.map(([hops, declarations, files]) => ({ hops, declarations, files }));
/** seeds from [kind, count] pairs. */
const seeds = (...kinds: [string, number][]) => ({
  total: kinds.reduce((n, [, count]) => n + count, 0),
  kinds: kinds.map(([kind, count]) => ({ kind, count })),
});
function rowsOf(env: Envelope): Record<string, unknown>[] {
  const rows = resultOf(env)['rows'];
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error('rows is not a list');
  return rows;
}
const idsOf = (env: Envelope): unknown[] => rowsOf(env).map((row) => row['id']);
const cutOf = (env: Envelope): Record<string, unknown> => {
  const cut = resultOf(env)['cut'];
  return isRecord(cut) ? cut : {};
};
const DECLARATION_LABELS = ['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER'];
/** I-36's key of each impact row: its file, kind and line, sorted. */
const impactKeys = (env: Envelope): string[] =>
  groupsOf(env)
    .flatMap((g) => g.rows.map((row) => `${g.file} ${String(row[1])} ${String(row[3])}`))
    .toSorted();
const keyOf = (row: Record<string, unknown>): string =>
  `${String(row['file'])} ${String(row['label'])} ${String(row['range']).split(':')[0]}`;
/** The same key of each rows-view row that is a declaration: file, label, first row of range. */
const declarationKeys = (env: Envelope): string[] =>
  rowsOf(env)
    .filter((row) => DECLARATION_LABELS.includes(String(row['label'])))
    .map(keyOf)
    .toSorted();

// F8 (hops is 0-1, not the BFS tree): h.py's module M declares class C, which declares f; M's own
// code calls C.f(). Backward, M is 2 edges up DECLARES (C, M: 2 declarations) and 3 edges by the call
// (s:f, the CALL, M: 1 declaration).
const H = graph(`
  files h.py
  h:M     MODULE    h.py:1  h
  h:C     TYPE_DECL h.py:2  C  <h:M
  h:C.f   METHOD    h.py:3  f  <h:C $
  h:call  CALL      h.py:10 C.f <h:M >s:h:C.f
`);

describe('the impact view: the whole answer', () => {
  it('M is hops 1 by its call of C.f, though the BFS tree reaches it up DECLARES', async () => {
    expect(await ask(H, { from: 'h:C.f' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        mode: 'impact',
        from: {
          id: 'h:C.f',
          label: 'METHOD',
          name: 'f',
          file: 'h.py',
          range: '3:0-6:0',
          method: 'h:C.f',
        },
        seeds: seeds(['METHOD', 1]),
        layers: ['calls', 'imports'],
        direction: 'backward',
        max_depth: 40,
        complete: true,
        verdict: V.reachComplete,
        declarations: 2,
        files: 1,
        by_distance: dist([1, 2, 1]),
        frontier: { total: 0, kinds: [] },
        columns: ['hops', 'kind', 'name', 'line', 'via', 'certain'],
        groups: [
          {
            file: 'h.py',
            declarations: 2,
            nearest: 1,
            // M: 1 by its module-level call of C.f (call), not 2 up DECLARES; C: 1 up DECLARES.
            rows: [r(1, 'MODULE', null, 1, 'call'), r(1, 'TYPE_DECL', 'C', 2, 'contains')],
          },
        ],
        shown: { declarations: 2, files: 1, offset: 0 },
        cut: null,
        // f (0); C, s:f (1); M up from C, the CALL (2); nothing new from depth 2.
        searched: { visited: 5, depth: 2, cut: 'none' },
        notes: [PATH_NOTES.reach],
      },
    });
    // The rows view first visits M by DECLARES from C, at distance 2.
    const rows = rowsOf(await ask(H, { from: 'h:C.f', view: 'rows' }));
    expect(rows.find((x) => x['id'] === 'h:M')).toMatchObject({
      distance: 2,
      via: { type: 'DECLARES' },
    });
  });
});

// F5: svc.py's class Svc with method run; client.py's use(s) calls s.run() with a CALLS edge to
// Svc.run, and client.py never imports svc.py.
const SVC = graph(`
  files svc.py client.py
  svc:mod     MODULE    svc.py:1    svc $
  svc:Svc     TYPE_DECL svc.py:2    Svc <svc:mod $
  svc:Svc.run METHOD    svc.py:3    run <svc:Svc $
  cl:mod      MODULE    client.py:1 client
  cl:use      METHOD    client.py:4 use <cl:mod
  cl:c        CALL      client.py:5 s.run <cl:use >s:svc:Svc.run
`);

describe('seeds (V1, Q3) and the FILE endpoint', () => {
  it.each(['svc:mod', 'file:svc.py', 'svc.py', './svc.py'])(
    'from %s: the MODULE and its declarations seed; the injected caller is 1',
    async (from) => {
      const env = await ask(SVC, { from });
      expect(resultOf(env)).toMatchObject({
        from: { id: 'svc:mod', label: 'MODULE' },
        // from, then the rest by id: svc:Svc before svc:Svc.run.
        seeds: seeds(['MODULE', 1], ['TYPE_DECL', 1], ['METHOD', 1]),
        declarations: 2,
        files: 1,
        complete: true,
        verdict: V.reachComplete,
      });
      // use: 1 by its call of the seed Svc.run; client's MODULE: 2 up DECLARES from use.
      expect(byFile(env)).toStrictEqual([
        ['client.py', r(1, 'METHOD', 'use', 4, 'call'), r(2, 'MODULE', null, 1, 'contains')],
      ]);
    },
  );

  it('the rows view searches from the MODULE alone: use is never reached', async () => {
    const env = await ask(SVC, { from: 'file:svc.py', view: 'rows' });
    expect(resultOf(env)['from']).toMatchObject({ id: 'svc:mod', label: 'MODULE' });
    expect(idsOf(env)).toStrictEqual(['s:svc:mod']);
  });
});

// F1: a Python barrel. pkg/impl.py defines f; pkg/__init__.py `from .impl import f` (IMPORTS f, LOADS
// impl); app.py `from pkg import f` (IMPORTS f past the barrel, LOADS pkg), and run() calls f; cli.py
// `import app`. A TS barrel: index.ts `export { B } from './b'`; page.tsx imports B from './index'.
const PY = graph(`
  files pkg/impl.py pkg/__init__.py app.py cli.py
  py:impl  MODULE pkg/impl.py:1     impl $
  py:f     METHOD pkg/impl.py:1     f <py:impl $
  py:pkg   MODULE pkg/__init__.py:1 __init__ $
  py:ipkg  IMPORT pkg/__init__.py:1 <py:pkg >s:py:f ~s:py:impl
  py:app   MODULE app.py:1          app $
  py:iapp  IMPORT app.py:1          <py:app >s:py:f ~s:py:pkg
  py:run   METHOD app.py:3          run <py:app $
  py:crun  CALL   app.py:4          f <py:run >s:py:f
  py:cli   MODULE cli.py:1          cli $
  py:icli  IMPORT cli.py:1          <py:cli >s:py:app ~s:py:app
`);
const TSB = graph(`
  files b.ts:typescript index.ts:typescript page.tsx:tsx
  ts:b      MODULE b.ts:1     b $
  ts:B      METHOD b.ts:1     B <ts:b $
  ts:index  MODULE index.ts:1 index $
  ts:iindex IMPORT index.ts:1 <ts:index >s:ts:B ~s:ts:b
  ts:page   MODULE page.tsx:1 page $
  ts:ipage  IMPORT page.tsx:1 <ts:page >s:ts:B ~s:ts:index
`);

describe('F1: barrel chains through LOADS', () => {
  it('from f: its module, the barrel, app and run at 1; cli at 2 through app', async () => {
    const env = await ask(PY, { from: 'py:f' });
    expect(byFile(env)).toStrictEqual([
      // app's MODULE: 1 by its IMPORT of f; run: 1 by its call. Two declarations, so first.
      ['app.py', r(1, 'MODULE', null, 1, 'import'), r(1, 'METHOD', 'run', 3, 'call')],
      ['pkg/__init__.py', r(1, 'MODULE', null, 1, 'import')],
      ['pkg/impl.py', r(1, 'MODULE', null, 1, 'contains')],
      // cli: app (1), then cli's `import app` (IMPORTS and LOADS against app's SYMBOL) (2).
      ['cli.py', r(2, 'MODULE', null, 1, 'import')],
    ]);
    expect(resultOf(env)).toMatchObject({
      declarations: 5,
      files: 4,
      by_distance: dist([1, 4, 3], [2, 1, 1]),
      complete: true,
    });
  });

  it('from pkg/__init__.py by path: its MODULE alone seeds; app by LOADS, then cli', async () => {
    const env = await ask(PY, { from: 'pkg/__init__.py' });
    expect(resultOf(env)).toMatchObject({ from: { id: 'py:pkg' }, seeds: seeds(['MODULE', 1]) });
    // run calls f, not the barrel: DECLARES is never walked down backward.
    expect(byFile(env)).toStrictEqual([
      ['app.py', r(1, 'MODULE', null, 1, 'import')],
      ['cli.py', r(2, 'MODULE', null, 1, 'import')],
    ]);
  });

  it('TypeScript: from index.ts, page.tsx by LOADS; from B, three groups of one by file', async () => {
    expect(byFile(await ask(TSB, { from: 'index.ts' }))).toStrictEqual([
      ['page.tsx', r(1, 'MODULE', null, 1, 'import')],
    ]);
    expect(byFile(await ask(TSB, { from: 'ts:B' }))).toStrictEqual([
      ['b.ts', r(1, 'MODULE', null, 1, 'contains')],
      ['index.ts', r(1, 'MODULE', null, 1, 'import')],
      ['page.tsx', r(1, 'MODULE', null, 1, 'import')],
    ]);
  });
});

// F2: m.py has class C (2) with run (3), and helper (6); u.py has `from m import C` (1), `import m`
// (2) and go (4), whose body is C().run() (a call of C and one of C.run) and m.helper().
const M2 = graph(`
  files m.py u.py
  m:mod     MODULE    m.py:1 m $
  m:C       TYPE_DECL m.py:2 C <m:mod $
  m:C.run   METHOD    m.py:3 run <m:C $
  m:helper  METHOD    m.py:6 helper <m:mod $
  u:mod     MODULE    u.py:1 u
  u:i1      IMPORT    u.py:1 <u:mod >s:m:C
  u:i2      IMPORT    u.py:2 <u:mod >s:m:mod
  u:go      METHOD    u.py:4 go <u:mod
  u:c1      CALL      u.py:5 C <u:go >s:m:C
  u:c2      CALL      u.py:5 C().run <u:go >s:m:C.run
  u:c3      CALL      u.py:6 m.helper <u:go >s:m:helper
`);

describe('F2: a method called through an import', () => {
  it('from C.run: go at 1 by its call; u at 2 by its import of C, not by contains', async () => {
    const env = await ask(M2, { from: 'm:C.run' });
    expect(byFile(env)).toStrictEqual([
      ['m.py', r(1, 'TYPE_DECL', 'C', 2, 'contains'), r(2, 'MODULE', null, 1, 'contains')],
      // u: C (1) then `from m import C` (2, import); go (1) then up DECLARES (2, contains).
      ['u.py', r(1, 'METHOD', 'go', 4, 'call'), r(2, 'MODULE', null, 1, 'import')],
    ]);
    // C() is a call of the class C: callee-not-method, sampled by C's name and first line.
    expect(resultOf(env)).toMatchObject({
      complete: false,
      verdict: V.reachLowerBound,
      frontier: {
        total: 1,
        kinds: [{ kind: 'callee-not-method', count: 1, sample: ['m.py:2 C'] }],
      },
    });
  });

  it('from helper: go at 1 by m.helper(); u at 2 by `import m`; m at 1', async () => {
    expect(byFile(await ask(M2, { from: 'm:helper' }))).toStrictEqual([
      ['u.py', r(1, 'METHOD', 'go', 4, 'call'), r(2, 'MODULE', null, 1, 'import')],
      ['m.py', r(1, 'MODULE', null, 1, 'contains')],
    ]);
  });
});

// F3: n.py `def outer(): def inner(): target()`; target in t.py.
const NEST = graph(`
  files n.py t.py
  q:mod     MODULE n.py:1 n
  q:outer   METHOD n.py:2 outer <q:mod
  q:inner   METHOD n.py:3 inner <q:outer
  q:c       CALL   n.py:4 target <q:inner >s:q:target
  q:tm      MODULE t.py:1 t
  q:target  METHOD t.py:2 target <q:tm $
`);

describe('F3: a call inside a nested function', () => {
  it('calls only: outer.inner at 1 by its call, and nothing else', async () => {
    const env = await ask(NEST, { from: 'q:target', layers: ['calls'] });
    expect(byFile(env)).toStrictEqual([['n.py', r(1, 'METHOD', 'outer.inner', 3, 'call')]]);
  });

  it('with imports: outer (2) depends on what it declares, then its module (3)', async () => {
    const env = await ask(NEST, { from: 'q:target' });
    expect(byFile(env)).toStrictEqual([
      [
        'n.py',
        r(1, 'METHOD', 'outer.inner', 3, 'call'),
        r(2, 'METHOD', 'outer', 2, 'contains'),
        r(3, 'MODULE', null, 1, 'contains'),
      ],
      ['t.py', r(1, 'MODULE', null, 1, 'contains')],
    ]);
    expect(resultOf(env)['by_distance']).toStrictEqual(dist([1, 2, 2], [2, 1, 1], [3, 1, 1]));
  });
});

// F4 and F14: target in t.py; e.py's `from t import target, missing` (its second site wrote no edge)
// and use() calling target; d.py's dyn() making four dynamic obj.target() calls (no CALLS edge).
const D = withData(
  graph(`
    files t.py e.py d.py
    d:tm   MODULE t.py:1 t
    d:t    METHOD t.py:2 target <d:tm $
    d:em   MODULE e.py:1 e
    d:ei   IMPORT e.py:1 <d:em >s:d:t
    d:use  METHOD e.py:3 use <d:em
    d:ec   CALL   e.py:4 target <d:use >s:d:t
    d:dm   MODULE d.py:1 d
    d:dyn  METHOD d.py:2 dyn <d:dm
    d:c3   CALL   d.py:3 obj.target <d:dyn
    d:c5   CALL   d.py:5 obj.target <d:dyn
    d:c7   CALL   d.py:7 obj.target <d:dyn
    d:c9   CALL   d.py:9 obj.target <d:dyn
  `),
  'd:ei',
  {
    bound_names: ['target', 'missing'],
    target_symbol: ['s:d:t', ''],
    target_module: ['t.py', 't.py'],
  },
);

describe('F4 and F14: the frontier in the impact view (V7)', () => {
  it("counts as the rows view does; at most three samples a kind, '<file>:<line> <name>'", async () => {
    const env = await ask(D, { from: 'd:t' });
    expect(resultOf(env)).toMatchObject({
      complete: false,
      verdict: V.reachLowerBound,
      frontier: {
        total: 5,
        kinds: [
          // An IMPORT has no callee_name or name: its label.
          { kind: 'import-no-edge', count: 1, sample: ['e.py:1 IMPORT'] },
          {
            kind: 'unattributed-call',
            count: 4,
            sample: ['d.py:3 obj.target', 'd.py:5 obj.target', 'd.py:7 obj.target'],
          },
        ],
      },
    });
    // e's MODULE: 1 by the IMPORT (line 1); use: 1 by its call (line 3).
    expect(byFile(env)).toStrictEqual([
      ['e.py', r(1, 'MODULE', null, 1, 'import'), r(1, 'METHOD', 'use', 3, 'call')],
      ['t.py', r(1, 'MODULE', null, 1, 'contains')],
    ]);
    expect(resultOf(await ask(D, { from: 'd:t', view: 'rows' }))['frontier']).toStrictEqual({
      total: 5,
      kinds: [
        { kind: 'import-no-edge', count: 1, sample: ['d:ei'] },
        { kind: 'unattributed-call', count: 4, sample: ['d:c3', 'd:c5', 'd:c7', 'd:c9'] },
      ],
    });
  });
});

// F6 (Q2, BMO-207): at in k.py (on disk, fresh); m has a statement tier. use.py's go calls K.m.
const K_TABLE = `
  files k.py use.py
  k:mod   MODULE    k.py:1:0-6:0  k $
  k:K     TYPE_DECL k.py:1:0-5:16 K <k:mod
  k:K.m   METHOD    k.py:2:4-5:16 m <k:K $
  k:s3    STATEMENT k.py:3:8-3:13 <k:K.m
  k:r5    RETURN    k.py:5:8-5:16 <k:K.m
  kv:mod  MODULE    use.py:1 use
  kv:go   METHOD    use.py:2 go <kv:mod
  kv:c    CALL      use.py:3 K().m <kv:go >s:k:K.m
`;
const K = graph(K_TABLE, createHash('sha256').update(K_TEXT).digest('hex'));
const kAt = (line: number): PathArgs['at'] => ({ file: 'k.py', line });
const USED_M = { id: 'k:K.m', label: 'METHOD', name: 'K.m', line: 2 };

describe('F6: at with declaration-level layers stands for its scope (Q2)', () => {
  it.each([4, 3])(
    'at k.py:%i in m: the impact answer from K.m, naming it in used',
    async (line) => {
      const { located, ...answer } = resultOf(await ask(K, { at: kAt(line) }));
      expect(located).toMatchObject({ file: 'k.py', line, scope: 'k:K.m', freshness: 'fresh' });
      expect(located).toMatchObject({ used: USED_M });
      const from = await ask(K, { from: 'k:K.m' });
      expect(answer).toStrictEqual(resultOf(from));
      expect(byFile(from)).toStrictEqual([
        ['k.py', r(1, 'TYPE_DECL', 'K', 1, 'contains'), r(2, 'MODULE', null, 1, 'contains')],
        ['use.py', r(1, 'METHOD', 'go', 2, 'call'), r(2, 'MODULE', null, 1, 'contains')],
      ]);
    },
  );

  it.each([4, 3])("rows view: at k.py:%i's from is the METHOD K.m", async (line) => {
    const env = await ask(K, { at: kAt(line), view: 'rows' });
    expect(resultOf(env)).toMatchObject({ mode: 'reach', from: { id: 'k:K.m' } });
    expect(resultOf(env)['located']).toMatchObject({ used: USED_M });
    expect(rowsOf(env)).toStrictEqual(rowsOf(await ask(K, { from: 'k:K.m', view: 'rows' })));
  });

  it("a def line is the surrounding code's; at a MODULE it seeds alone", async () => {
    const def = await ask(K, { at: kAt(2) });
    const usedK = { id: 'k:K', label: 'TYPE_DECL', name: 'K', line: 1 };
    expect(resultOf(def)['located']).toMatchObject({ used: usedK });
    expect(byFile(def)).toStrictEqual([['k.py', r(1, 'MODULE', null, 1, 'contains')]]);
    // K's class line: the MODULE alone, whose SYMBOL nothing imports (complete and empty).
    const cls = await ask(K, { at: kAt(1) });
    expect(resultOf(cls)['located']).toMatchObject({
      scope: 'k:mod',
      used: { id: 'k:mod', label: 'MODULE', name: null, line: 1 },
    });
    expect(resultOf(cls)).toMatchObject({
      seeds: seeds(['MODULE', 1]),
      declarations: 0,
      groups: [],
      complete: true,
      verdict: V.reachEmpty,
    });
    // From the file instead, K and K.m are seeds too, and go calls K.m.
    const file = resultOf(await ask(K, { from: 'k.py' }));
    expect(file).toMatchObject({ seeds: { total: 3 }, declarations: 2 });
  });
});

// F7 (Q4): t (1) in t.py is called by a (2) in a.py; lonely (5) has a SYMBOL nobody uses; bare (9) has
// no edge at all; t.py holds no MODULE. Variants add damaged FILEs, a stale caller, an unlinked call.
const R_TABLE = `
  files t.py a.py
  r:t       METHOD t.py:1 t $
  r:lonely  METHOD t.py:5 lonely $
  r:bare    METHOD t.py:9 bare
  r:a       METHOD a.py:2 a
  r:c       CALL   a.py:3 t <r:a >s:r:t
`;
const R = graph(R_TABLE);
const R_TS = graph(`${R_TABLE}\n files w.ts:typescript:error`);
const R_PY = graph(`${R_TABLE}\n files z.py:python:error`);
const R_PY2 = graph(`${R_TABLE}\n files z.py:python:error y.py:python:error w.ts:typescript:error`);
// Loop 13 decision 630: z.py is ready, and its calls are not read: a caller there is not in the graph.
const R_PARTIAL = withData(graph(`${R_TABLE}\n files z.py:python:ready`), 'file:z.py', {
  unextracted: ['calls'],
});
const R_STALE = withData(R, 'r:a', { status: 'stale' });
const R_STALE_PY = withData(R_PY, 'r:a', { status: 'stale' });
// obj.t() names t by its last part and has no CALLS edge: unattributed-call.
const R_DYN = graph(`${R_TABLE}\n r:dyn CALL a.py:4 obj.t <r:a`);

// [case, payload, state, from, verdict, complete, partial, not_ready.code_files]
const CAUSES = [
  ['nothing reaches bare', R, 'ready', 'r:bare', V.reachEmpty, true, false, null],
  ['a caller reaches t', R, 'ready', 'r:t', V.reachComplete, true, false, null],
  ['a damaged TS FILE (another family)', R_TS, 'ready', 'r:t', V.reachComplete, true, false, null],
  ['one damaged Python FILE', R_PY, 'ready', 'r:t', reachUnreadable(1), false, true, 1],
  ['two damaged Python FILEs, one TS', R_PY2, 'ready', 'r:t', reachUnreadable(2), false, true, 2],
  [
    'a FILE whose calls are not read',
    R_PARTIAL,
    'ready',
    'r:t',
    reachUnreadable(1),
    false,
    true,
    1,
  ],
  ['indexing beats unreadable', R_PY, 'indexing', 'r:t', V.reachIndexing, false, true, 1],
  ['a stale caller', R_STALE, 'ready', 'r:t', V.reachStale, false, true, null],
  ['unreadable beats stale', R_STALE_PY, 'ready', 'r:t', reachUnreadable(1), false, true, 1],
  ['a frontier beats indexing', R_DYN, 'indexing', 'r:t', V.reachLowerBound, false, true, null],
  ['an id the graph does not hold', R, 'ready', 'nope', V.noFrom, false, false, null],
  ['a FILE with no MODULE, by id', R, 'ready', 'file:t.py', V.noFrom, false, false, null],
  ['a FILE with no MODULE, by path', R, 'ready', 't.py', V.noFrom, false, false, null],
] as const;

/** What F7 reads off an answer: [verdict, complete, status, partial, not_ready]. */
const causeOf = (env: Envelope): unknown[] => {
  const { verdict, complete } = resultOf(env);
  return [verdict, complete, env.status, env.partial, env.not_ready ?? null];
};

describe('F7: the verdict names its first cause, the same in both views (Q4)', () => {
  it.each(CAUSES)('%s', async (_case, p, state, from, verdict, complete, partial, notReady) => {
    const not_ready = notReady === null ? null : { code_files: notReady, see: SEE };
    const want = [verdict, complete, state, partial, not_ready];
    const impact = await ask(p, { from, view: 'impact' }, state);
    const rows = await ask(p, { from, view: 'rows' }, state);
    expect([causeOf(impact), causeOf(rows)]).toStrictEqual([want, want]);
  });

  it('a stale caller is the stale node in both views', async () => {
    const impact = await ask(R_STALE, { from: 'r:t', view: 'impact' });
    const rows = await ask(R_STALE, { from: 'r:t', view: 'rows' });
    expect([impact.stale_nodes, rows.stale_nodes]).toStrictEqual([['r:a'], ['r:a']]);
  });
});

describe('F7: empty is no declaration in the impact view, no row in the rows view', () => {
  it("lonely's SYMBOL is a row, never a declaration", async () => {
    expect(resultOf(await ask(R, { from: 'r:lonely' }))).toMatchObject({
      declarations: 0,
      groups: [],
      complete: true,
      verdict: V.reachEmpty,
    });
    const rows = await ask(R, { from: 'r:lonely', view: 'rows' });
    expect([idsOf(rows), resultOf(rows)['verdict']]).toStrictEqual([
      ['s:r:lonely'],
      V.reachComplete,
    ]);
  });
});

// F9: base.py's module declares class B (2) with mk (3); both.py's module imports B and calls B.mk();
// imp.py's module imports base; sub.py's S (3) subclasses B.
const VIA = graph(`
  files base.py both.py imp.py sub.py
  v:bm    MODULE    base.py:1 base $
  v:B     TYPE_DECL base.py:2 B <v:bm $
  v:B.mk  METHOD    base.py:3 mk <v:B $
  v:both  MODULE    both.py:1 both
  v:i1    IMPORT    both.py:1 <v:both >s:v:B
  v:c1    CALL      both.py:2 B.mk <v:both >s:v:B.mk
  v:io    MODULE    imp.py:1 imp
  v:i2    IMPORT    imp.py:1 <v:io >s:v:bm
  v:sm    MODULE    sub.py:1 sub
  v:S     TYPE_DECL sub.py:3 S <v:sm >s:v:B
`);

describe('F9: via (V4) is call, then import, then inherits, then contains', () => {
  it('both.py, at 1 by an import and by a call, reads call', async () => {
    const env = await ask(VIA, { from: 'base.py', layers: ['calls', 'imports', 'inherits'] });
    expect(byFile(env)).toStrictEqual([
      ['sub.py', r(1, 'TYPE_DECL', 'S', 3, 'inherits'), r(2, 'MODULE', null, 1, 'contains')],
      // both: 1 by B's SYMBOL, its IMPORT, both; and 1 by mk's SYMBOL, its CALL, both: call.
      ['both.py', r(1, 'MODULE', null, 1, 'call')],
      ['imp.py', r(1, 'MODULE', null, 1, 'import')],
    ]);
  });
});

// F10: t.py's module declares t (2) and the constant LIMIT (6); c.py's module declares class K (2),
// whose go (4) imports LIMIT locally (5) and calls t (6).
const N = graph(`
  files t.py c.py
  n:tm     MODULE    t.py:1 t
  n:t      METHOD    t.py:2 t <n:tm $
  n:LIMIT  MEMBER    t.py:6 LIMIT <n:tm $
  n:cm     MODULE    c.py:1 c
  n:K      TYPE_DECL c.py:2 K <n:cm
  n:K.go   METHOD    c.py:4 go <n:K
  n:i      IMPORT    c.py:5 <n:K.go >s:n:LIMIT
  n:c      CALL      c.py:6 t <n:K.go >s:n:t
`);

describe('F10: kind, name and line (V5)', () => {
  it('Class.method below the MODULE; a MODULE has no name; line is the first row', async () => {
    expect(byFile(await ask(N, { from: 'n:t' }))).toStrictEqual([
      [
        'c.py',
        r(1, 'METHOD', 'K.go', 4, 'call'),
        r(2, 'TYPE_DECL', 'K', 2, 'contains'),
        r(3, 'MODULE', null, 1, 'contains'),
      ],
      ['t.py', r(1, 'MODULE', null, 1, 'contains')],
    ]);
  });

  it('forward from K.go: the MEMBER it imports by name and the method it calls', async () => {
    const env = await ask(N, { from: 'n:K.go', direction: 'forward' });
    // go DECLARES its IMPORT (down), IMPORTS LIMIT's SYMBOL, DEFINES back: import.
    expect(byFile(env)).toStrictEqual([
      ['t.py', r(1, 'METHOD', 't', 2, 'call'), r(1, 'MEMBER', 'LIMIT', 6, 'import')],
    ]);
    expect(resultOf(env)).toMatchObject({ direction: 'forward', complete: true });
  });
});

// F11 and F15: lib.py's t; at 1 z1 (z.py, 2), c1 (c.py, 5), b1 (b.py, 10); at 2 b2 (b.py, 3, calls
// b1) and, in a.py, the module (1) and h (1) calling c1, x (4), e (9) and two d (6) calling z1, ad2
// only by an ambiguous call; at 3 k (a.py, 2) calling h. Files and ids are written out of order.
const O = graph(`
  files lib.py z.py a.py c.py b.py
  o:t    METHOD lib.py:1 t $
  o:z1   METHOD z.py:2 z1 $
  o:am   MODULE a.py:1 a
  o:ae   METHOD a.py:9 e
  o:ad2  METHOD a.py:6 d
  o:ad1  METHOD a.py:6 d
  o:ax   METHOD a.py:4 x
  o:ak   METHOD a.py:2 k
  o:ah   METHOD a.py:1 h $
  o:c1   METHOD c.py:5 c1 $
  o:b2   METHOD b.py:3 b2
  o:b1   METHOD b.py:10 b1 $
  o:cz1  CALL z.py:2 t <o:z1 >s:o:t
  o:cc1  CALL c.py:5 t <o:c1 >s:o:t
  o:cb1  CALL b.py:10 t <o:b1 >s:o:t
  o:cb2  CALL b.py:3 b1 <o:b2 >s:o:b1
  o:cam  CALL a.py:1 c1 <o:am >s:o:c1
  o:cah  CALL a.py:1 c1 <o:ah >s:o:c1
  o:cax  CALL a.py:4 z1 <o:ax >s:o:z1
  o:cae  CALL a.py:9 z1 <o:ae >s:o:z1
  o:cad2 CALL a.py:6 z1 <o:ad2 >s:o:z1,s:other ?
  o:cad1 CALL a.py:6 z1 <o:ad1 >s:o:z1
  o:cak  CALL a.py:2 h <o:ak >s:o:ah
  s:other SYMBOL lib.py:1
`);

describe('F11 and F15: the order (V6) and certain', () => {
  it('groups: nearest, declarations descending, file; rows: hops, line, name, id', async () => {
    const env = await ask(O, { from: 'o:t' });
    expect(byFile(env)).toStrictEqual([
      // nearest 1 with 2 declarations, then the two of 1 by file (c.py before z.py), then nearest 2.
      ['b.py', r(1, 'METHOD', 'b1', 10, 'call'), r(2, 'METHOD', 'b2', 3, 'call')],
      ['c.py', r(1, 'METHOD', 'c1', 5, 'call')],
      ['z.py', r(1, 'METHOD', 'z1', 2, 'call')],
      [
        'a.py',
        r(2, 'MODULE', null, 1, 'call'), // null before 'h' on line 1 (though 'o:ah' < 'o:am')
        r(2, 'METHOD', 'h', 1, 'call'),
        r(2, 'METHOD', 'x', 4, 'call'), // line 4 before 9, though 'e' < 'x'
        r(2, 'METHOD', 'd', 6, 'call', true), // o:ad1 before o:ad2 by id
        r(2, 'METHOD', 'd', 6, 'call', false), // only an ambiguous CALLS edge reaches o:ad2
        r(2, 'METHOD', 'e', 9, 'call'),
        r(3, 'METHOD', 'k', 2, 'call'), // hops 3 after hops 2, though line 2 < 9
      ],
    ]);
    const headers = groupsOf(env).map((g) => [g.declarations, g.nearest]);
    expect(headers).toStrictEqual([[2, 1], [1, 1], [1, 1], [7, 2]]); // prettier-ignore
    expect(resultOf(env)).toMatchObject({
      declarations: 11,
      files: 4,
      by_distance: dist([1, 3, 3], [2, 7, 2], [3, 1, 1]),
    });
  });
});

// F12 and F13: t is called by a (sub/f1.py, 1) and c (subway.py, 1); a by b (2) and g (3), both in
// sub/f1.py; c by e (sub/f3.py, 1). Groups: sub/f1.py [a, b, g], subway.py [c], sub/f3.py [e].
const P = graph(`
  files t.py sub/f1.py subway.py sub/f3.py
  p:t   METHOD t.py:1 t $
  p:a   METHOD sub/f1.py:1 a $
  p:b   METHOD sub/f1.py:2 b
  p:g   METHOD sub/f1.py:3 g
  p:c   METHOD subway.py:1 c $
  p:e   METHOD sub/f3.py:1 e
  p:ca  CALL sub/f1.py:1 t <p:a >s:p:t
  p:cb  CALL sub/f1.py:2 a <p:b >s:p:a
  p:cg  CALL sub/f1.py:3 a <p:g >s:p:a
  p:cc  CALL subway.py:1 t <p:c >s:p:t
  p:ce  CALL sub/f3.py:1 c <p:e >s:p:c
`);
const A = r(1, 'METHOD', 'a', 1, 'call');
const B = r(2, 'METHOD', 'b', 2, 'call');
const G = r(2, 'METHOD', 'g', 3, 'call');
const C = r(1, 'METHOD', 'c', 1, 'call');
const E = r(2, 'METHOD', 'e', 1, 'call');
const WHOLE = { declarations: 5, files: 3, by_distance: dist([1, 2, 2], [2, 3, 2]) };
// V9's next: with a cursor, PAGE; when max_hops or path left a declaration out, WIDEN; both joined by '; '.
const PAGE = 'pass cursor for the next page, or narrow with max_hops or path';
const WIDEN = 'raise max_hops or widen path to list what they left out';
const cut = (declarations: number, files: number, by: readonly string[], next: string) => ({
  remaining: { declarations, files },
  by,
  next,
});
/** Each group as [file, declarations, nearest, ...its rows]. */
const headed = (env: Envelope): unknown[][] =>
  groupsOf(env).map((g) => [g.file, g.declarations, g.nearest, ...g.rows]);
// BUDGET (round two): 40 files, each with three callers of t at hops 1 (a, b, c on lines 1 to 3), every
// path 200 characters: 'w/' + 191 d + '/fNN.py'. Hand-worked costs (tokensOf = ceil(JSON length / 4)):
// a tuple [1,"METHOD","a",1,"call",true] is 30 characters, 8 tokens; a header
// {"file":"<path>","declarations":3,"nearest":1} is 40 + 200 = 240 characters, 60 tokens. A group
// costs 60 + 8 + 8 + 8 = 84 (the header on its first row only); 28 groups are 2352 and the 29th's first
// row (68) would make 2420 > 2400: page 1 is 84 rows in 28 files. A header on every row (68 a row)
// would give 35 rows; no header (8 a row) the limit's 100; an internal record carrying the 200-character
// file prices each row above 50 tokens, about 35 rows.
const LONG = Array.from(
  { length: 40 },
  (_, i) => `w/${'d'.repeat(191)}/f${String(i).padStart(2, '0')}.py`,
);
const BUDGET = graph(
  [
    'files t.py',
    'g:t METHOD t.py:1 t $',
    ...LONG.toReversed().flatMap((path, i) => [
      `files ${path}`,
      ...['a', 'b', 'c'].flatMap((name, k) => [
        `g:${i}${name} METHOD ${path}:${k + 1} ${name}`,
        `g:c${i}${name} CALL ${path}:${k + 1} t <g:${i}${name} >s:g:t`,
      ]),
    ]),
  ].join('\n'),
);
// LIMIT (round two): 101 callers of t in one file, m on lines 1 to 101, far under the budget (101 rows
// of 8 tokens and one 12-token header): the default limit, 100, cuts.
const LIMIT = graph(
  [
    'files t.py a.py',
    'l:t METHOD t.py:1 t $',
    ...Array.from({ length: 101 }, (_, i) => [
      `l:${i + 1} METHOD a.py:${i + 1} m`,
      `l:c${i + 1} CALL a.py:${i + 1} t <l:${i + 1} >s:l:t`,
    ]).flat(),
  ].join('\n'),
);

describe('F12 and F13: paging, max_hops, path and cut (V8, V9)', () => {
  it('limit 2: a split group keeps its whole header; the last page has no cut', async () => {
    const first = await ask(P, { from: 'p:t', limit: 2 });
    expect(resultOf(first)).toMatchObject({
      ...WHOLE,
      groups: [{ file: 'sub/f1.py', declarations: 3, nearest: 1, rows: [A, B] }],
      shown: { declarations: 2, files: 1, offset: 0 },
      // g, c and e are on no page yet, in three files.
      cut: { remaining: { declarations: 3, files: 3 }, by: ['limit'] },
    });
    expect([cutOf(first)['next'], first.truncated]).toStrictEqual([PAGE, true]);
    const second = await ask(P, { from: 'p:t', limit: 2, cursor: first.cursor ?? '' });
    expect(resultOf(second)).toMatchObject({
      ...WHOLE,
      groups: [
        { file: 'sub/f1.py', declarations: 3, nearest: 1, rows: [G] },
        { file: 'subway.py', declarations: 1, nearest: 1, rows: [C] },
      ],
      shown: { declarations: 2, files: 2, offset: 2 },
      cut: { remaining: { declarations: 1, files: 1 }, by: ['limit'] },
    });
    const third = await ask(P, { from: 'p:t', limit: 2, cursor: second.cursor ?? '' });
    expect(resultOf(third)).toMatchObject({
      ...WHOLE,
      groups: [{ file: 'sub/f3.py', declarations: 1, nearest: 2, rows: [E] }],
      shown: { declarations: 1, files: 1, offset: 4 },
      cut: null,
    });
    expect([third.truncated, third.cursor]).toStrictEqual([false, null]);
  });

  // [case, narrowing, kept groups as [file, declarations, nearest, ...rows], cut, a next page].
  // Round two: a group's header counts its kept rows (bb7caeb), next is exact, and a narrowing that
  // leaves nothing out cuts nothing. remaining counts what is on no page: narrowed out or later.
  const NARROWED = [
    ['max_hops 1', { max_hops: 1 }, [['sub/f1.py', 1, 1, A], ['subway.py', 1, 1, C]], cut(3, 2, ['max_hops'], WIDEN), false],
    ["path 'sub', never subway.py", { path: 'sub' }, [['sub/f1.py', 3, 1, A, B, G], ['sub/f3.py', 1, 2, E]], cut(1, 1, ['path'], WIDEN), false],
    ['both', { max_hops: 1, path: 'sub' }, [['sub/f1.py', 1, 1, A]], cut(4, 3, ['max_hops', 'path'], WIDEN), false],
    ['max_hops 1, limit 1', { max_hops: 1, limit: 1 }, [['sub/f1.py', 1, 1, A]], cut(4, 3, ['limit', 'max_hops'], `${PAGE}; ${WIDEN}`), true],
    ['max_hops 2 leaves nothing out', { max_hops: 2 }, [['sub/f1.py', 3, 1, A, B, G], ['subway.py', 1, 1, C], ['sub/f3.py', 1, 2, E]], null, false],
    ["path 'sub/f1.py', a file", { path: 'sub/f1.py' }, [['sub/f1.py', 3, 1, A, B, G]], cut(2, 2, ['path'], WIDEN), false],
    ["path './sub/' is 'sub'", { path: './sub/' }, [['sub/f1.py', 3, 1, A, B, G], ['sub/f3.py', 1, 2, E]], cut(1, 1, ['path'], WIDEN), false],
  ] as const; // prettier-ignore
  it.each(NARROWED)('%s: the totals stay whole; headers count kept rows; cut names why', async (_w, narrow, kept, wantCut, more) => {
    const env = await ask(P, { from: 'p:t', ...narrow });
    expect(headed(env)).toStrictEqual(kept);
    expect(resultOf(env)).toMatchObject({ ...WHOLE, cut: wantCut });
    expect(env.truncated).toBe(more);
  }); // prettier-ignore

  // Q (round two): x.py's x1 calls t and x2..x4 call x1; y.py's y1 and y2 call t. Whole, x.py (4) comes
  // before y.py (2); under max_hops 1 x.py keeps 1 row and y.py 2, so y.py comes first.
  it('groups are ordered by their kept headers', async () => {
    const Q = graph(`
      files t.py x.py y.py
      q2:t  METHOD t.py:1 t $
      q2:x1 METHOD x.py:1 x1 $
      q2:x2 METHOD x.py:2 x2
      q2:x3 METHOD x.py:3 x3
      q2:x4 METHOD x.py:4 x4
      q2:y1 METHOD y.py:1 y1
      q2:y2 METHOD y.py:2 y2
      q2:c1 CALL x.py:1 t <q2:x1 >s:q2:t
      q2:c2 CALL x.py:2 x1 <q2:x2 >s:q2:x1
      q2:c3 CALL x.py:3 x1 <q2:x3 >s:q2:x1
      q2:c4 CALL x.py:4 x1 <q2:x4 >s:q2:x1
      q2:c5 CALL y.py:1 t <q2:y1 >s:q2:t
      q2:c6 CALL y.py:2 t <q2:y2 >s:q2:t
    `);
    expect(headed(await ask(Q, { from: 'q2:t', max_hops: 1 }))).toStrictEqual([
      ['y.py', 2, 1, r(1, 'METHOD', 'y1', 1, 'call'), r(1, 'METHOD', 'y2', 2, 'call')],
      ['x.py', 1, 1, r(1, 'METHOD', 'x1', 1, 'call')],
    ]);
  });

  it('the default limit is 100 declarations: 101 cheap ones leave one for the next page', async () => {
    const env = await ask(LIMIT, { from: 'l:t' });
    expect(resultOf(env)).toMatchObject({
      declarations: 101,
      shown: { declarations: 100, files: 1, offset: 0 },
      cut: cut(1, 1, ['limit'], PAGE),
    });
    expect(groupsOf(env).map((g) => [g.file, g.declarations, g.rows.length])).toStrictEqual([
      ['a.py', 101, 100],
    ]);
  });

  it("the budget prices a header on its group's first row only: 84 rows in 28 files", async () => {
    const first = await ask(BUDGET, { from: 'g:t' });
    expect(resultOf(first)).toMatchObject({
      declarations: 120,
      files: 40,
      shown: { declarations: 84, files: 28, offset: 0 },
      // 120 - 84 = 36 declarations in 40 - 28 = 12 files; 84 is under the limit (100).
      cut: cut(36, 12, ['budget'], PAGE),
    });
    expect(groupsOf(first).map((g) => [g.file, g.rows.length])).toStrictEqual(
      LONG.slice(0, 28).map((file) => [file, 3]),
    );
    const second = await ask(BUDGET, { from: 'g:t', cursor: first.cursor ?? '' });
    expect(resultOf(second)['shown']).toMatchObject({ offset: 84 });
    expect(groupsOf(second)[0]?.file).toBe(LONG[28]);
  });
});

describe('I-36: the impact view lists exactly the declarations the rows view visits', () => {
  it.each([
    ['the Python barrel from f', PY, { from: 'py:f' }, 5],
    ['a method called through an import', M2, { from: 'm:C.run' }, 4],
    ['a nested caller', NEST, { from: 'q:target' }, 4],
    ['the ordering fixture', O, { from: 'o:t' }, 11],
    ['forward from K.go', N, { from: 'n:K.go', direction: 'forward' }, 2],
    ['B over three layers', VIA, { from: 'v:B', layers: ['calls', 'imports', 'inherits'] }, 5],
  ] as const)('%s: each once, never a CALL, IMPORT or SYMBOL', async (_w, p, args, count) => {
    const impact = impactKeys(await ask(p, args));
    expect(impact).toStrictEqual(declarationKeys(await ask(p, { ...args, view: 'rows' })));
    expect(impact).toHaveLength(count);
  });
});

describe('F17: invalid arguments, before any read', () => {
  it.each([
    ['view with to', { from: 'p:t', to: 'p:a', view: 'impact' }, PATH_INVALID.viewInPath],
    ["view 'rows' with to", { from: 'p:t', to: 'p:a', view: 'rows' }, PATH_INVALID.viewInPath],
    ['impact with cdg', { from: 'p:t', layers: ['cdg'], view: 'impact' }, PATH_INVALID.impactLayers],
    ['impact with dfg', { from: 'p:t', layers: ['calls', 'dfg'], view: 'impact' }, PATH_INVALID.impactLayers],
    ["max_hops with view 'rows'", { from: 'p:t', view: 'rows', max_hops: 2 }, PATH_INVALID.impactOnly],
    ["path with view 'rows'", { from: 'p:t', view: 'rows', path: 'sub' }, PATH_INVALID.impactOnly],
    ['max_hops under cdg (rows)', { from: 'p:t', layers: ['cdg'], max_hops: 2 }, PATH_INVALID.impactOnly],
    ['path with to', { from: 'p:t', to: 'p:a', path: 'sub' }, PATH_INVALID.impactOnly],
  ] as const)('%s', async (_w, args, message) => {
    let reads = 0;
    const counted = sourceOf(P, 'ready', () => {
      reads += 1;
      return Promise.resolve(P);
    });
    expect(await pathBetween(counted, args)).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'invalid-arguments', message },
    });
    expect(reads).toBe(0);
  }); // prettier-ignore

  it('a path outside the workspace is invalid-path, before any read', async () => {
    let reads = 0;
    const counted = sourceOf(P, 'ready', () => {
      reads += 1;
      return Promise.resolve(P);
    });
    expect(await pathBetween(counted, { from: 'p:t', path: '../x' })).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'invalid-path', message: 'not a path inside the workspace: ../x' },
    });
    expect(reads).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Round two: the two RED reviews' defects, over the contract as bb7caeb clarifies it.
// ---------------------------------------------------------------------------------------------

// s.py's module z:mod declares f (a:f), K (b:K) and the MEMBER X (c:X); orphan (a:orphan) is in s.py
// but no DECLARES reaches it. o.py's module imports X; o.py's u calls orphan.
const SEED = graph(`
  files s.py o.py
  z:mod    MODULE    s.py:1 s $
  a:f      METHOD    s.py:2 f <z:mod $
  b:K      TYPE_DECL s.py:4 K <z:mod $
  c:X      MEMBER    s.py:8 X <z:mod $
  a:orphan METHOD    s.py:9 orphan $
  o:mod    MODULE    o.py:1 o
  o:i      IMPORT    o.py:1 <o:mod >s:c:X
  o:u      METHOD    o.py:3 u <o:mod
  o:c      CALL      o.py:4 orphan <o:u >s:a:orphan
`);
// base.py's B; w.py's class W subclasses B and holds `from base import B` (a class-level IMPORT);
// x.py's Z subclasses B, X subclasses Z, and X holds a class Y that subclasses B.
const VT = graph(`
  files base.py w.py x.py
  vt:bm  MODULE    base.py:1 base
  vt:B   TYPE_DECL base.py:2 B <vt:bm $
  vt:wm  MODULE    w.py:1 w
  vt:W   TYPE_DECL w.py:2 W <vt:wm >s:vt:B
  vt:wi  IMPORT    w.py:3 <vt:W >s:vt:B
  vt:xm  MODULE    x.py:1 x
  vt:Z   TYPE_DECL x.py:2 Z <vt:xm >s:vt:B $
  vt:X   TYPE_DECL x.py:5 X <vt:xm >s:vt:Z
  vt:Y   TYPE_DECL x.py:6 Y <vt:X >s:vt:B
`);

describe('round two: seeds (V1) and via ties (V4)', () => {
  it('a MEMBER seeds, kinds keep their order whatever the ids, and a file member no DECLARES reaches is no seed', async () => {
    const env = await ask(SEED, { from: 's.py' });
    // Ids a:f (METHOD) < b:K (TYPE_DECL) < c:X (MEMBER); kinds MODULE, TYPE_DECL, METHOD, MEMBER.
    const kinds = seeds(['MODULE', 1], ['TYPE_DECL', 1], ['METHOD', 1], ['MEMBER', 1]);
    expect(resultOf(env)['seeds']).toStrictEqual(kinds);
    // o's module by its import of X; u calls orphan, no seed, so u is not reached.
    expect(byFile(env)).toStrictEqual([['o.py', r(1, 'MODULE', null, 1, 'import')]]);
  });

  it('import beats inherits at hops 1 (W); inherits beats contains at hops 2 (X)', async () => {
    const env = await ask(VT, { from: 'vt:B', layers: ['calls', 'imports', 'inherits'] });
    expect(byFile(env)).toStrictEqual([
      [
        'x.py',
        r(1, 'TYPE_DECL', 'Z', 2, 'inherits'),
        r(1, 'TYPE_DECL', 'X.Y', 6, 'inherits'),
        r(2, 'MODULE', null, 1, 'contains'),
        // X: 2 by Z then X's INHERITS_FROM (inherits), and 2 by Y then up DECLARES (contains).
        r(2, 'TYPE_DECL', 'X', 5, 'inherits'),
      ],
      // W: 1 by its INHERITS_FROM, and 1 by its own IMPORT of B then up DECLARES: import.
      ['w.py', r(1, 'TYPE_DECL', 'W', 2, 'import'), r(2, 'MODULE', null, 1, 'contains')],
      ['base.py', r(1, 'MODULE', null, 1, 'contains')],
    ]);
  });
});

describe('round two: max_depth in the impact view', () => {
  it('max_depth 3 ends at a and c (t, its SYMBOL, the CALLs, the callers); past them: depth-limit', async () => {
    const env = await ask(P, { from: 'p:t', max_depth: 3 });
    expect(byFile(env)).toStrictEqual([['sub/f1.py', A], ['subway.py', C]]); // prettier-ignore
    // a and c are at max_depth with a step (DEFINES) to a SYMBOL the search did not visit.
    const sample = ['sub/f1.py:1 a', 'subway.py:1 c'];
    expect(resultOf(env)).toMatchObject({
      declarations: 2,
      complete: false,
      verdict: V.reachLowerBound,
      frontier: { total: 2, kinds: [{ kind: 'depth-limit', count: 2, sample }] },
    });
  });
});

const staleAt = (p: GraphPayload, id: string): GraphPayload => withData(p, id, { status: 'stale' });
// [case, payload, the impact view's stale_nodes, the rows view's (the page's stale rows)]
const STALE = [
  ['a stale CALL on the way', staleAt(R, 'r:c'), [], ['r:c']],
  ['a stale SYMBOL on the way', staleAt(R, 's:r:t'), [], ['s:r:t']],
  ['a stale seed (from itself)', staleAt(R, 'r:t'), [], []],
] as const;

describe('round two: stale (Q4, bb7caeb)', () => {
  it.each(STALE)('%s: reachStale in both views; never a stale node of the impact view', async (_w, p, impact, rows) => {
    const a = await ask(p, { from: 'r:t' });
    const b = await ask(p, { from: 'r:t', view: 'rows' });
    const got = [a, b].map((env) => [resultOf(env)['verdict'], resultOf(env)['complete'], env.stale_nodes]);
    expect(got).toStrictEqual([[V.reachStale, false, impact], [V.reachStale, false, rows]]);
  }); // prettier-ignore

  it("stale_nodes are this page's stale declarations only", async () => {
    const p = staleAt(staleAt(P, 'p:b'), 'p:g');
    const first = await ask(p, { from: 'p:t', limit: 2 });
    const second = await ask(p, { from: 'p:t', limit: 2, cursor: first.cursor ?? '' });
    // Page 1 is a and b, page 2 g and c.
    expect([first.stale_nodes, second.stale_nodes]).toStrictEqual([['p:b'], ['p:g']]);
    expect([resultOf(first), resultOf(second)].map((x) => x['verdict'])).toStrictEqual([
      V.reachStale,
      V.reachStale,
    ]);
  });
});

describe('round two: an unknown from (V9, bb7caeb)', () => {
  it('the impact answer whole: nothing visited, so the damaged Python FILE adds no not_ready', async () => {
    expect(await ask(R_PY, { from: 'nope' })).toStrictEqual({
      status: 'ready',
      partial: false,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: {
        mode: 'impact',
        from: null,
        seeds: { total: 0, kinds: [] },
        layers: ['calls', 'imports'],
        direction: 'backward',
        max_depth: 40,
        complete: false,
        verdict: V.noFrom,
        declarations: 0,
        files: 0,
        by_distance: [],
        frontier: { total: 0, kinds: [] },
        columns: ['hops', 'kind', 'name', 'line', 'via', 'certain'],
        groups: [],
        shown: { declarations: 0, files: 0, offset: 0 },
        cut: null,
        searched: { visited: 0, depth: 0, cut: 'none' },
        notes: [PATH_NOTES.reach],
      },
    });
  });

  it.each(['nope', 'file:t.py', 't.py'])('from %s over a damaged Python FILE: no not_ready, in either view', async (from) => {
    const envs = [await ask(R_PY, { from }), await ask(R_PY, { from, view: 'rows' })];
    const got = envs.map((env) => [resultOf(env)['verdict'], env.partial, 'not_ready' in env]);
    expect(got).toStrictEqual([[V.noFrom, false, false], [V.noFrom, false, false]]);
  }); // prettier-ignore
});

describe('round two: a cursor belongs to its arguments (V8)', () => {
  it.each([
    ['max_hops 1, then 2', { max_hops: 1, limit: 1 }, { max_hops: 2, limit: 1 }],
    ["path 'sub', then 'sub/f1.py'", { path: 'sub', limit: 1 }, { path: 'sub/f1.py', limit: 1 }],
    ["the rows view's, in the impact view", { view: 'rows', limit: 1 }, { limit: 1 }],
    ["the impact view's, in the rows view", { limit: 1 }, { view: 'rows', limit: 1 }],
  ] as const)('%s: cursor-invalid', async (_w, issued, reused) => {
    const first = await ask(P, { from: 'p:t', ...issued });
    expect(first.truncated).toBe(true);
    expect(await ask(P, { from: 'p:t', ...reused, cursor: first.cursor ?? '' })).toStrictEqual({
      status: 'ready',
      partial: true,
      stale_nodes: [],
      truncated: false,
      cursor: null,
      result: null,
      error: { code: 'cursor-invalid', message: 'the cursor belongs to another call: repeat the arguments that produced it' },
    });
  }); // prettier-ignore
});

// K at revision R: consistent with itself, not with the disk (k.py's sha256). K_BROKEN: k.py's FILE
// in error, the disk fresh.
const K_MOVED = graph(K_TABLE);
const K_BROKEN = withData(K, 'file:k.py', { status: 'error' });
const usedIn = (env: Envelope): boolean => {
  const located = resultOf(env)['located'];
  return isRecord(located) && 'used' in located;
};

describe('round two: at with declaration-level layers (Q2, bb7caeb)', () => {
  it('the at file changed on disk: reachStale, and the scope is the stale node', async () => {
    const env = await ask(K_MOVED, { at: kAt(3) });
    expect([env.partial, env.stale_nodes]).toStrictEqual([true, ['k:K.m']]);
    expect(resultOf(env)).toMatchObject({
      located: { freshness: 'changed', used: USED_M },
      complete: false,
      verdict: V.reachStale,
    });
  });

  it("the at file's FILE not ready: reachUnreadable(1) comes first; the scope is still stale", async () => {
    const env = await ask(K_BROKEN, { at: kAt(3) });
    expect([env.stale_nodes, env.not_ready?.code_files]).toStrictEqual([['k:K.m'], 1]);
    expect(resultOf(env)).toMatchObject({ complete: false, verdict: reachUnreadable(1) });
  });

  it('a line no scope spans stays invalid-arguments (A2); a blank line a scope spans is answered', async () => {
    expect(await ask(K, { at: kAt(50) })).toMatchObject({
      result: null,
      error: { code: 'invalid-arguments', message: noCodeAt('k.py', 50) },
    });
    expect(resultOf(await ask(K, { at: kAt(4) }))['located']).toMatchObject({ used: USED_M });
  });

  it('with cdg the at is a statement and located has no used; without cdg or dfg it has', async () => {
    const cdg = await ask(K, { at: kAt(3), layers: ['cdg'] });
    const declarations = await ask(K, { at: kAt(3) });
    expect([usedIn(cdg), usedIn(declarations)]).toStrictEqual([false, true]);
  });
});

describe('round two: a FILE as to in path mode stands for its MODULE', () => {
  it.each(['pkg/impl.py', 'file:pkg/impl.py'])(
    'to %s: one DECLARES step up from f to impl',
    async (to) => {
      expect(resultOf(await ask(PY, { from: 'py:f', to, layers: ['imports'] }))).toMatchObject({
        found: true,
        length: 1,
        to: { id: 'py:impl', label: 'MODULE' },
      });
    },
  );
});

// f.py's f calls ext, a library's SYMBOL: no file, no declaration. i.py's IMPORT of t from t.py wrote
// no IMPORTS edge (its one site's target_symbol is '').
const EXT_BASE = graph(`
  files f.py
  fx:m  MODULE f.py:1 f
  fx:f  METHOD f.py:2 f <fx:m
  fx:c  CALL   f.py:3 ext <fx:f >s:ext
`);
const EXT = {
  ...EXT_BASE,
  nodes: [...EXT_BASE.nodes, { id: 's:ext', type: 'SYMBOL', data: { fqn: 'lib.ext' } }],
};
const UI = withData(
  graph(`
    files t.py i.py
    ui:tm  MODULE t.py:1 t
    ui:t   METHOD t.py:2 t <ui:tm $
    ui:im  MODULE i.py:1 i
    ui:imp IMPORT i.py:1 <ui:im
  `),
  'ui:imp',
  { bound_names: ['t'], target_symbol: [''], target_module: ['t.py'] },
);

describe('round two: frontier samples (V7, bb7caeb)', () => {
  it.each([
    ['a node with no file is its id (forward to a library SYMBOL)', EXT, { from: 'fx:f', direction: 'forward' }, 'symbol-no-declaration', 's:ext'],
    ['an import site stays <IMPORT id>#<k>', UI, { from: 'ui:t' }, 'unattributed-import', 'ui:imp#0'],
  ] as const)('%s', async (_w, p, args, kind, sample) => {
    const frontier = { total: 1, kinds: [{ kind, count: 1, sample: [sample] }] };
    const impact = resultOf(await ask(p, args));
    const rows = resultOf(await ask(p, { ...args, view: 'rows' }));
    expect([impact['frontier'], rows['frontier'], impact['verdict']]).toStrictEqual([frontier, frontier, V.reachLowerBound]);
  }); // prettier-ignore
});

// Post-implementation (I2 sabotage gaps, after 718193e): five cases no frozen test pinned.
// TS family: t (1) in t.ts called by a (2) in a.ts; a damaged TSX FILE is the answer's family
// (script: typescript, tsx, javascript), a damaged Python FILE is not.
const FAM = graph(`
  files t.ts:typescript a.ts:typescript v.tsx:tsx:error z.py:python:error
  fm:t  METHOD t.ts:1 t $
  fm:a  METHOD a.ts:2 a
  fm:c  CALL   a.ts:3 t <fm:a >s:fm:t
`);
// An external name: requests.get's SYMBOL has no file and no declaration, so it is the endpoint
// itself (step 1); a (2) in a.py calls it; z.py is a damaged Python FILE.
const XS_BASE = graph(`
  files a.py z.py:python:error
  xs:a  METHOD a.py:2 a
  xs:c  CALL   a.py:3 requests.get <xs:a >s:ext
`);
const XS: GraphPayload = {
  ...XS_BASE,
  nodes: [...XS_BASE.nodes, { id: 's:ext', type: 'SYMBOL', data: { fqn: 'requests.get' } }],
};
// Forward from m.py: its module M imports f (line 1) and its method g (3) calls f (4). Seeds are M
// and g; f's SYMBOL is reached by M's IMPORT (import) and by g's CALL (call) at the same cost.
const FWD = graph(`
  files m.py t.py
  fw:M  MODULE m.py:1 m
  fw:i  IMPORT m.py:1 <fw:M >s:fw:f
  fw:g  METHOD m.py:3 g <fw:M
  fw:c  CALL   m.py:4 f <fw:g >s:fw:f
  fw:f  METHOD t.py:2 f $
`);

describe('post-implementation: sabotage gaps (I2)', () => {
  it('a TypeScript answer counts a damaged TSX FILE (script family), never a Python one', async () => {
    const not_ready = { code_files: 1, see: SEE };
    const want = [reachUnreadable(1), false, 'ready', true, not_ready];
    const impact = await ask(FAM, { from: 'fm:t', view: 'impact' });
    const rows = await ask(FAM, { from: 'fm:t', view: 'rows' });
    expect([causeOf(impact), causeOf(rows)]).toStrictEqual([want, want]);
    expect(byFile(impact)).toStrictEqual([['a.ts', r(1, 'METHOD', 'a', 2, 'call')]]);
  });

  it("the families are the visited nodes' files, not from's: an external SYMBOL has none", async () => {
    const not_ready = { code_files: 1, see: SEE };
    // The SYMBOL no declaration defines is the frontier (step 5), so the verdict is the frontier's;
    // a.py's family still makes the damaged z.py count in not_ready.
    const want = [V.reachLowerBound, false, 'ready', true, not_ready];
    const impact = await ask(XS, { from: 's:ext', view: 'impact' });
    const rows = await ask(XS, { from: 's:ext', view: 'rows' });
    expect([causeOf(impact), causeOf(rows)]).toStrictEqual([want, want]);
    expect(resultOf(impact)['frontier']).toStrictEqual({
      total: 1,
      kinds: [{ kind: 'symbol-no-declaration', count: 1, sample: ['s:ext'] }],
    });
    expect(byFile(impact)).toStrictEqual([['a.py', r(1, 'METHOD', 'a', 2, 'call')]]);
  });

  it('forward, a SYMBOL reached by an import and then by a call at one cost reads call', async () => {
    const env = await ask(FWD, { from: 'm.py', direction: 'forward' });
    expect(resultOf(env)).toMatchObject({ seeds: seeds(['MODULE', 1], ['METHOD', 1]) });
    expect(byFile(env)).toStrictEqual([['t.py', r(1, 'METHOD', 'f', 2, 'call')]]);
  });

  it("a CALL's sample is its callee_name, not its name (V7)", async () => {
    const p = withData(R_DYN, 'r:dyn', { name: 'obj.t(x)' });
    expect(resultOf(await ask(p, { from: 'r:t' }))['frontier']).toStrictEqual({
      total: 1,
      kinds: [{ kind: 'unattributed-call', count: 1, sample: ['a.py:4 obj.t'] }],
    });
  });

  it('view defaults to rows when any chosen layer is cdg or dfg, impact only when none is', async () => {
    const modes = await Promise.all(
      [['calls', 'dfg'] as const, ['imports', 'cdg'] as const, ['calls', 'inherits'] as const].map(
        async (layers) => resultOf(await ask(R, { from: 'r:t', layers: [...layers] }))['mode'],
      ),
    );
    expect(modes).toStrictEqual(['reach', 'reach', 'impact']);
  });
});

// Decision 362 (I2 S2): a package's __init__.py runs before any module inside the package, but INV-30
// writes no LOADS to a package containing the importer, so no edge says pkg/sub.py depends on
// pkg/__init__.py. pkg/__init__.py imports t (t.py, 2); pkg/sub.py imports nothing.
const PKG = graph(`
  files t.py pkg/__init__.py pkg/sub.py
  p:tm   MODULE t.py:1 t
  p:t    METHOD t.py:2 t <p:tm $
  p:init MODULE pkg/__init__.py:1 pkg
  p:i    IMPORT pkg/__init__.py:1 <p:init >s:p:t
  p:sub  MODULE pkg/sub.py:1 sub
`);

describe('post-implementation: the package __init__ note (decision 362)', () => {
  it('backward with imports, a visited package __init__.py adds the note before the reach note', async () => {
    const want = [PATH_NOTES.packageInit, PATH_NOTES.reach];
    const impact = await ask(PKG, { from: 'p:t', layers: ['imports'] });
    const rows = await ask(PKG, { from: 'p:t', layers: ['imports'], view: 'rows' });
    expect([resultOf(impact)['notes'], resultOf(rows)['notes']]).toStrictEqual([want, want]);
    // pkg/sub.py is the gap the note states: not listed.
    expect(byFile(impact)).toStrictEqual([
      ['pkg/__init__.py', r(1, 'MODULE', null, 1, 'import')],
      ['t.py', r(1, 'MODULE', null, 1, 'contains')],
    ]);
  });

  it('a seed counts: from pkg/__init__.py itself, an empty answer still says so', async () => {
    const env = await ask(PKG, { from: 'pkg/__init__.py', layers: ['imports'] });
    expect(resultOf(env)).toMatchObject({
      verdict: V.reachEmpty,
      notes: [PATH_NOTES.packageInit, PATH_NOTES.reach],
    });
  });

  it('no note without imports, forward, or with no package __init__.py visited', async () => {
    const notes = await Promise.all(
      [
        { from: 'p:t', layers: ['calls'] as const },
        { from: 'pkg/__init__.py', layers: ['imports'] as const, direction: 'forward' as const },
        { from: 'pkg/sub.py', layers: ['imports'] as const },
      ].map(
        async (args) => resultOf(await ask(PKG, { ...args, layers: [...args.layers] }))['notes'],
      ),
    );
    expect(notes).toStrictEqual([[PATH_NOTES.reach], [PATH_NOTES.reach], [PATH_NOTES.reach]]);
  });
});

// Decision 362, a sabotage gap: pkg/__init__.py's own code also calls t (line 3), so a calls-only walk
// visits its MODULE; the note is about imports, so calls alone never add it.
const PKG_CALL = graph(`
  files t.py pkg/__init__.py
  pc:tm   MODULE t.py:1 t
  pc:t    METHOD t.py:2 t <pc:tm $
  pc:init MODULE pkg/__init__.py:1 pkg
  pc:c    CALL   pkg/__init__.py:3 t <pc:init >s:pc:t
`);

describe('post-implementation: the package note needs imports (decision 362)', () => {
  it('calls only: the package __init__.py MODULE is listed, and no note', async () => {
    const env = await ask(PKG_CALL, { from: 'pc:t', layers: ['calls'] });
    expect(byFile(env)).toStrictEqual([['pkg/__init__.py', r(1, 'MODULE', null, 1, 'call')]]);
    expect(resultOf(env)['notes']).toStrictEqual([PATH_NOTES.reach]);
  });
});
