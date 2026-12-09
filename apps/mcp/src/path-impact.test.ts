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
import { PATH_INVALID, PATH_NOTES, PATH_VERDICTS, pathBetween, reachUnreadable } from './path';
import type { PathArgs } from './path';

type Node = GraphPayload['nodes'][number];
type Edge = GraphPayload['edges'][number];
type State = SourceStatus['state'];
const V = PATH_VERDICTS;
const SEE =
  'graph_status lists the error FILEs (error_files), the stale FILEs (stale_files) and the damaged FILEs (damaged_files: the parser could not read them whole, and waiting does not make them ready), and counts every not-ready code FILE (counts.not_ready_files)';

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
const K = graph(
  `
  files k.py use.py
  k:mod   MODULE    k.py:1:0-6:0  k $
  k:K     TYPE_DECL k.py:1:0-5:16 K <k:mod
  k:K.m   METHOD    k.py:2:4-5:16 m <k:K $
  k:s3    STATEMENT k.py:3:8-3:13 <k:K.m
  k:r5    RETURN    k.py:5:8-5:16 <k:K.m
  kv:mod  MODULE    use.py:1 use
  kv:go   METHOD    use.py:2 go <kv:mod
  kv:c    CALL      use.py:3 K().m <kv:go >s:k:K.m
`,
  createHash('sha256').update(K_TEXT).digest('hex'),
);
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
// 60 long workspace paths, in order, each one caller of t: every group header passes 50 tokens.
const LONG = Array.from(
  { length: 60 },
  (_, i) => `deep/${'d'.repeat(200)}/f${String(i).padStart(2, '0')}.py`,
);
const WIDE = graph(
  [
    'files t.py',
    'g:t METHOD t.py:1 t $',
    ...LONG.toReversed().flatMap((path, i) => [
      `files ${path}`,
      `g:${i} METHOD ${path}:1 f`,
      `g:c${i} CALL ${path}:2 t <g:${i} >s:g:t`,
    ]),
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
    expect(cutOf(first)['next']).toContain('pass cursor for the next page');
    expect(first.truncated).toBe(true);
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

  // [case, narrowing, kept groups, remaining [declarations, files], by, a next page]
  const NARROWED = [
    ['max_hops 1', { max_hops: 1 }, [['sub/f1.py', A], ['subway.py', C]], [3, 2], ['max_hops'], false],
    ["path 'sub', never subway.py", { path: 'sub' }, [['sub/f1.py', A, B, G], ['sub/f3.py', E]], [1, 1], ['path'], false],
    ['both', { max_hops: 1, path: 'sub' }, [['sub/f1.py', A]], [4, 3], ['max_hops', 'path'], false],
    ['max_hops 1, limit 1', { max_hops: 1, limit: 1 }, [['sub/f1.py', A]], [4, 3], ['limit', 'max_hops'], true],
  ] as const; // prettier-ignore
  it.each(NARROWED)('%s: the totals stay whole; cut names why', async (_w, narrow, kept, [declarations, files], by, more) => {
    const env = await ask(P, { from: 'p:t', ...narrow });
    expect(byFile(env)).toStrictEqual(kept);
    expect(resultOf(env)).toMatchObject({ ...WHOLE, cut: { remaining: { declarations, files }, by } });
    expect(env.truncated).toBe(more);
  }); // prettier-ignore

  it('a max_hops cut says to widen it, never to pass a cursor', async () => {
    const next = cutOf(await ask(P, { from: 'p:t', max_hops: 1 }))['next'];
    expect(next).toContain('max_hops');
    expect(next).not.toContain('pass cursor');
  });

  it('the budget cuts a non-empty prefix (headers cost); the cursor goes on', async () => {
    const first = await ask(WIDE, { from: 'g:t' });
    const shown = groupsOf(first).map((g) => g.file);
    // 60 rows within limit 100: only the budget (2400) can cut, as 60 headers alone pass it.
    expect(shown).toStrictEqual(LONG.slice(0, shown.length));
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(60);
    const left = 60 - shown.length;
    expect(cutOf(first)).toMatchObject({
      remaining: { declarations: left, files: left },
      by: ['budget'],
    });
    const second = await ask(WIDE, { from: 'g:t', cursor: first.cursor ?? '' });
    expect(resultOf(second)['shown']).toMatchObject({ offset: shown.length });
    expect(groupsOf(second)[0]?.file).toBe(LONG[shown.length]);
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

  it('a path outside the workspace is invalid-path', async () => {
    expect(await ask(P, { from: 'p:t', path: '../x' })).toMatchObject({
      result: null,
      error: { code: 'invalid-path', message: 'not a path inside the workspace: ../x' },
    });
  });
});
