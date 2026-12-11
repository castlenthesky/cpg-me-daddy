// tools/ts-tier-oracle.mjs (L6.2b, controller decision 326d Q-A): the TypeScript statement tier's
// accuracy oracle. The comparison runs over hand-built payloads whose tier is written from the
// specification (decisions 312, 314, 326; the shape model in packages/extract/src/cfg/build.ts), so a
// planted diff is caught and a correct tier is not; then the CLI's exit codes; then one end-to-end run
// over a workspace indexed by the built engine (the wiring: red until TypeScript has its tier).

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { compare, summaryLines } from './ts-tier-oracle.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'tools', 'ts-tier-oracle.mjs');
const roots = [];
const lockedRoots = [];
afterEach(() => {
  for (const root of lockedRoots.splice(0)) chmodSync(root, 0o700);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function workspace(files) {
  const root = mkdtempSync(join(tmpdir(), 'cpg-ts-oracle-'));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return root;
}
const run = (args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, encoding: 'utf8', timeout: 120_000 });
const lines = (text) => text.split('\n').filter((line) => line !== '');

// f's tier, from the spec: METHOD, then the if (2:2, a CONTROL_STRUCTURE IF), g(); in its block (3:4, a
// STATEMENT expression, with the HAS_CALL to g() at 3:4-3:7), return x; (5:2, a RETURN), METHOD_RETURN
// (the METHOD's range). CFG: METHOD -next-> IF; IF -true-> g(); g(); -next-> return; IF -false-> return;
// return -next-> METHOD_RETURN. CDG: g(); depends on the if, nothing else (the return post-dominates).
// No exception edge: no node is in a try, and a raise out of a METHOD is no CFG edge.
const F = 'export function f(x: number) {\n  if (x) {\n    g();\n  }\n  return x;\n}\n';
const node = (id, type, data) => ({ id, type, data: { file: 'a.ts', ...data } });
const edge = (source, type, target, data) => ({ source, type, target, ...(data ? { data } : {}) });
function payloadOfF() {
  return {
    nodes: [
      { id: 'file:a.ts', type: 'FILE', data: { path: 'a.ts', language: 'typescript' } },
      node('m', 'METHOD', { name: 'f', range: '1:0-6:1' }),
      node('mr', 'METHOD_RETURN', { range: '1:0-6:1' }),
      node('if', 'CONTROL_STRUCTURE', { control_structure_type: 'IF', range: '2:2-4:3' }),
      node('st', 'STATEMENT', { statement_type: 'expression', range: '3:4-3:8' }),
      node('ret', 'RETURN', { range: '5:2-5:11' }),
      node('call', 'CALL', { range: '3:4-3:7' }),
    ],
    edges: [
      ...['mr', 'if', 'st', 'ret'].map((t) => edge('m', 'CONTAINS', t)),
      edge('m', 'CFG', 'if', { kind: 'next' }),
      edge('if', 'CFG', 'st', { kind: 'true' }),
      edge('st', 'CFG', 'ret', { kind: 'next' }),
      edge('if', 'CFG', 'ret', { kind: 'false' }),
      edge('ret', 'CFG', 'mr', { kind: 'next' }),
      edge('if', 'CDG', 'st'),
      edge('st', 'HAS_CALL', 'call'),
      // N1 rework (decision 339b): every CALL is IN_SCOPE its region, as the engine writes it.
      edge('call', 'IN_SCOPE', 'm'),
    ],
  };
}

describe('the comparison (hand-built payloads)', () => {
  it('a tier as the spec writes it is zero diff, each dimension counted on both sides', () => {
    const root = workspace({ 'a.ts': F });
    const s = compare(root, payloadOfF());
    expect(s).toMatchObject({ methods: 1, compared: 1, zeroDiff: 1, diffs: [] });
    expect(s.sizes).toEqual({
      nodes: { graph: 4, oracle: 4 },
      CFG: { graph: 5, oracle: 5 },
      CDG: { graph: 1, oracle: 1 },
      HAS_CALL: { graph: 1, oracle: 1 },
      closures: { graph: 0, oracle: 0 },
    });
    expect(summaryLines(root, s).at(-1)).toBe('verdict: zero diff');
  });

  it.each([
    [
      'a dropped CFG edge',
      (p) => p.edges.filter((e) => !(e.type === 'CFG' && e.source === 'if' && e.target === 'ret')),
      'CFG oracle only IF>RETURN',
    ],
    [
      'a CFG edge of the wrong kind',
      (p) =>
        p.edges.map((e) =>
          e.type === 'CFG' && e.target === 'st' ? { ...e, data: { kind: 'next' } } : e,
        ),
      'CFG graph only IF>expression',
    ],
    [
      'a dropped CDG edge',
      (p) => p.edges.filter((e) => e.type !== 'CDG'),
      'CDG oracle only IF>expression',
    ],
    [
      'a dropped HAS_CALL',
      (p) => p.edges.filter((e) => e.type !== 'HAS_CALL'),
      'HAS_CALL oracle only expression',
    ],
  ])('%s is a diff, named by its construct', (_title, edit, construct) => {
    const root = workspace({ 'a.ts': F });
    const p = payloadOfF();
    const s = compare(root, { ...p, edges: edit(p) });
    expect(s.zeroDiff).toBe(0);
    expect(Object.keys(s.constructs)).toContain(construct);
    expect(summaryLines(root, s).at(-1)).toMatch(/^verdict: [1-9]\d* diffs$/);
  });

  it('a node at the wrong place, or of the wrong statement_type, is a nodes diff', () => {
    const root = workspace({ 'a.ts': F });
    // A start, an end (the `;` left out) and a statement_type are each part of the node.
    for (const data of [
      { range: '3:5-3:8' },
      { range: '3:4-3:7' },
      { statement_type: 'variable' },
    ]) {
      const p = payloadOfF();
      const nodes = p.nodes.map((n) =>
        n.id === 'st' ? { ...n, data: { ...n.data, ...data } } : n,
      );
      const s = compare(root, { ...p, nodes });
      expect(s.diffs.some((d) => d.startsWith('a.ts:1 f: nodes'))).toBe(true);
    }
  });

  it("a METHOD_RETURN whose range is not its METHOD's is a nodes diff", () => {
    const root = workspace({ 'a.ts': F });
    const p = payloadOfF();
    const nodes = p.nodes.map((n) =>
      n.id === 'mr' ? { ...n, data: { ...n.data, range: '1:7-6:1' } } : n,
    );
    expect(compare(root, { ...p, nodes }).diffs.some((d) => d.startsWith('a.ts:1 f: nodes'))).toBe(
      true,
    );
  });

  it('a closure the graph does not record is a closures diff', () => {
    // h's one statement holds an arrow (2:13-2:25): the spec records it on the statement.
    const H = 'export function h(xs: number[]) {\n  xs.forEach((v) => v + 1);\n}\n';
    const root = workspace({ 'a.ts': H });
    const p = {
      nodes: [
        { id: 'file:a.ts', type: 'FILE', data: { path: 'a.ts', language: 'typescript' } },
        node('m', 'METHOD', { name: 'h', range: '1:0-3:1' }),
        node('mr', 'METHOD_RETURN', { range: '1:0-3:1' }),
        node('st', 'STATEMENT', { statement_type: 'expression', range: '2:2-2:27' }),
        node('call', 'CALL', { range: '2:2-2:26' }),
      ],
      edges: [
        edge('m', 'CONTAINS', 'mr'),
        edge('m', 'CONTAINS', 'st'),
        edge('m', 'CFG', 'st', { kind: 'next' }),
        edge('st', 'CFG', 'mr', { kind: 'next' }),
        edge('st', 'HAS_CALL', 'call'),
        edge('call', 'IN_SCOPE', 'm'),
      ],
    };
    expect(compare(root, p).constructs).toEqual({ 'closures oracle only expression': 1 });
    p.nodes[3].data.closures = ['2:13-2:25'];
    expect(compare(root, p).diffs).toEqual([]);
  });

  // BMO-175 is closed in the walker (decision 345; G1's decision 337 Q5 first closed it through the
  // grammar): Pass B makes the CALL of `await f<T>(...)`, and decision 326f's carve-out is gone: a missing
  // HAS_CALL to it is a diff like any other, and nothing is listed apart.
  it('a missing HAS_CALL to the CALL of await f<T>(...) is a diff like any other', () => {
    // 2: the await-generic call; 3: o.write(2); the payload lacks both HAS_CALLs: both are diffs.
    const G = 'export async function g(o: any) {\n  await o.read<number>(1);\n  o.write(2);\n}\n';
    const root = workspace({ 'a.ts': G });
    const p = {
      nodes: [
        { id: 'file:a.ts', type: 'FILE', data: { path: 'a.ts', language: 'typescript' } },
        node('m', 'METHOD', { name: 'g', range: '1:0-4:1' }),
        node('mr', 'METHOD_RETURN', { range: '1:0-4:1' }),
        node('st', 'STATEMENT', { statement_type: 'expression', range: '2:2-2:26' }),
        node('st1', 'STATEMENT', { statement_type: 'expression', range: '3:2-3:13' }),
        node('cw', 'CALL', { range: '3:2-3:12' }),
      ],
      edges: [
        edge('m', 'CONTAINS', 'mr'),
        edge('m', 'CONTAINS', 'st'),
        edge('m', 'CONTAINS', 'st1'),
        edge('m', 'CFG', 'st', { kind: 'next' }),
        edge('st', 'CFG', 'st1', { kind: 'next' }),
        edge('st1', 'CFG', 'mr', { kind: 'next' }),
        edge('cw', 'IN_SCOPE', 'm'),
      ],
    };
    const s = compare(root, p);
    // Merged with N1 (decision 339b): the payload has no CALL for the await call, so g's per-METHOD
    // CALL set is a diff too.
    expect([s.diffs, 'gap' in s]).toEqual([
      [
        'a.ts:1 g: CALL (0 graph only, 1 oracle only)',
        'a.ts:1 g: HAS_CALL (0 graph only, 2 oracle only)',
      ],
      false,
    ]);
    expect(s.constructs).toEqual({ 'HAS_CALL oracle only expression': 2 });
    const summary = summaryLines(root, s);
    expect([summary.filter((l) => l.includes('call-layer gap')), summary.at(-1)]).toEqual([
      [],
      'verdict: 2 diffs',
    ]);
    // With o.write(2)'s HAS_CALL only, the await call's is still a diff.
    const one = { ...p, edges: [...p.edges, edge('st1', 'HAS_CALL', 'cw')] };
    expect(compare(root, one).diffs).toEqual([
      'a.ts:1 g: CALL (0 graph only, 1 oracle only)',
      'a.ts:1 g: HAS_CALL (0 graph only, 1 oracle only)',
    ]);
    // With the await call's CALL (kind await, ranged over the whole await expression) and both
    // HAS_CALLs: zero diff.
    const whole = {
      nodes: [...p.nodes, node('ca', 'CALL', { range: '2:2-2:25' })],
      edges: [...one.edges, edge('st', 'HAS_CALL', 'ca'), edge('ca', 'IN_SCOPE', 'm')],
    };
    expect(compare(root, whole).diffs).toEqual([]);
  });

  // Decision 396 (BMO-228, amending decision 326): nested METHOD inner is no longer carved out into
  // s.nested; missing its tier is a diff like any other and the summary drops "nested, not walked".
  it('a tier where the spec gives none, and none where it gives one, are diffs; and a nested METHOD with no tier is a diff like any other', () => {
    // u holds a `using` declaration (no tier, decision 326); v has a tier; inner is nested in v.
    const U =
      'export function u() {\n  using r = open();\n}\nexport function v() {\n  function inner() {}\n}\n';
    const root = workspace({ 'a.ts': U });
    const p = {
      nodes: [
        { id: 'file:a.ts', type: 'FILE', data: { path: 'a.ts', language: 'typescript' } },
        node('mu', 'METHOD', { name: 'u', range: '1:0-3:1' }),
        node('mur', 'METHOD_RETURN', { range: '1:0-3:1' }),
        node('mv', 'METHOD', { name: 'v', range: '4:0-6:1' }),
        node('mi', 'METHOD', { name: 'inner', range: '5:2-5:21' }),
        // N1 rework: u's open() (2:12-2:18), which the per-METHOD CALL sets compare.
        node('co', 'CALL', { range: '2:12-2:18' }),
      ],
      edges: [
        edge('mu', 'CONTAINS', 'mur'),
        edge('mu', 'CFG', 'mur', { kind: 'next' }),
        edge('co', 'IN_SCOPE', 'mu'),
      ],
    };
    const s = compare(root, p);
    expect(s.diffs).toEqual([
      'a.ts:1 u: a tier, the oracle none (using)',
      'a.ts:4 v: no tier, the oracle one',
      'a.ts:5 inner: no tier, the oracle one',
    ]);
    const methodLine = summaryLines(root, s)[1];
    expect(methodLine).toBe(
      'METHODs: 3 TS/TSX; 0 compared, 0 at zero diff; 0 with no tier by both; 0 with no body',
    );
    expect(methodLine).not.toContain('nested');
    expect(methodLine).not.toContain('not walked');
    expect(s.noTierBoth).toBe(0);
  });
});

// ── N1 (BMO-177; controller decisions 339 and 339b): the per-METHOD CALL sets. For every TS or TSX
// METHOD, nested ones included, the CALLs IN_SCOPE to it must be the TypeScript compiler's reading of
// its region: the named calls (the call rule above) of its body only (never its parameters), through
// inline arrows, function expressions and object methods (their parameters included), not into a
// nested function declaration, a function-valued const, a class (declaration or expression), an
// interface, type alias, enum or namespace; the CALL of `await f<T>(...)` included on both sides (G1,
// BMO-173: no call-layer gap). A call whose owner (the function declaration, function-valued const or class member
// whose body holds it, or a class body) has no METHOD is counted by shape, not a diff: a class member
// with no METHOD, in an inline function, in a block, two deep. A function declaration or
// function-valued const directly in a METHOD's body with no METHOD of its own is a diff. A METHOD's
// diff is `<file>:<line> <name>: CALL (<n> graph only, <m> oracle only)`, before its tier's. ──

const at = (file) => (id, type, data) => ({ id, type, data: { file, ...data } });

// bad (a `with`: no tier by both, decision 326) holds h, a nested METHOD with three calls: k(x) and,
// through the inline arrow, [1].map(...) and q(). bad's own region holds p() only.
const B = [
  'function bad(o: any) {',
  '  with (o) {',
  '    p();',
  '  }',
  '  function h(x: number) {',
  '    k(x);',
  '    [1].map(() => q());',
  '  }',
  '}',
  '',
].join('\n');
function payloadOfB({ h = true } = {}) {
  const b = at('b.ts');
  // Decision 396: h's statement tier: METHOD_RETURN (5:2-8:3), k(x); (6:4-6:9, HAS_CALL ck),
  // [1].map(() => q()); (7:4-7:23, closure 7:12-7:21, HAS_CALL cm; q() is deferred).
  const nested = h
    ? [
        b('mh', 'METHOD', { name: 'h', range: '5:2-8:3' }),
        b('mhr', 'METHOD_RETURN', { range: '5:2-8:3' }),
        b('sh0', 'STATEMENT', { statement_type: 'expression', range: '6:4-6:9' }),
        b('sh1', 'STATEMENT', {
          statement_type: 'expression',
          range: '7:4-7:23',
          closures: ['7:12-7:21'],
        }),
        b('ck', 'CALL', { range: '6:4-6:8' }),
        b('cm', 'CALL', { range: '7:4-7:22' }),
        b('cq', 'CALL', { range: '7:18-7:21' }),
      ]
    : [];
  const nestedEdges = h
    ? [
        ...['mhr', 'sh0', 'sh1'].map((t) => edge('mh', 'CONTAINS', t)),
        edge('mh', 'CFG', 'sh0', { kind: 'next' }),
        edge('sh0', 'CFG', 'sh1', { kind: 'next' }),
        edge('sh1', 'CFG', 'mhr', { kind: 'next' }),
        edge('sh0', 'HAS_CALL', 'ck'),
        edge('sh1', 'HAS_CALL', 'cm'),
        ...['ck', 'cm', 'cq'].map((c) => edge(c, 'IN_SCOPE', 'mh')),
      ]
    : [];
  return {
    nodes: [
      { id: 'file:b.ts', type: 'FILE', data: { path: 'b.ts', language: 'typescript' } },
      b('mb', 'METHOD', { name: 'bad', range: '1:0-9:1' }),
      b('cp', 'CALL', { range: '3:4-3:7' }),
      ...nested,
    ],
    edges: [edge('cp', 'IN_SCOPE', 'mb'), ...nestedEdges],
  };
}

// Decision 399 (BMO-181 S11): outer (a `with`: no tier) holds forEach(...) in its own region; a
// nested METHOD `a`; and four owners in a function that now each require a METHOD: deep (two deep,
// in a), cb (in the inline arrow), blocked (in an if block), Local.m (a class declaration's method).
const C = [
  'export function outer(xs: number[]) {',
  '  with (xs) {',
  '  }',
  '  function a() {',
  '    function deep() {',
  '      l1();',
  '    }',
  '  }',
  '  xs.forEach(() => {',
  '    function cb() {',
  '      l2();',
  '    }',
  '  });',
  '  if (xs) {',
  '    function blocked() {',
  '      l3();',
  '    }',
  '  }',
  '  class Local {',
  '    m() {',
  '      l4();',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

function oneCallMethod(fileNode, key, name, range, stmtRange, callRange) {
  const m = `m_${key}`;
  const mr = `mr_${key}`;
  const st = `st_${key}`;
  const cl = `cl_${key}`;
  return {
    nodes: [
      fileNode(m, 'METHOD', { name, range }),
      fileNode(mr, 'METHOD_RETURN', { range }),
      fileNode(st, 'STATEMENT', { statement_type: 'expression', range: stmtRange }),
      fileNode(cl, 'CALL', { range: callRange }),
    ],
    edges: [
      edge(m, 'CONTAINS', mr),
      edge(m, 'CONTAINS', st),
      edge(m, 'CFG', st, { kind: 'next' }),
      edge(st, 'CFG', mr, { kind: 'next' }),
      edge(st, 'HAS_CALL', cl),
      edge(cl, 'IN_SCOPE', m),
    ],
  };
}

function payloadOfC({ a = true, deep = false, cb = false, blocked = false, m = false } = {}) {
  const c = at('c.ts');
  const extras = [
    ...(deep ? [oneCallMethod(c, 'deep', 'deep', '5:4-7:5', '6:6-6:11', '6:6-6:10')] : []),
    ...(cb ? [oneCallMethod(c, 'cb', 'cb', '10:4-12:5', '11:6-11:11', '11:6-11:10')] : []),
    ...(blocked
      ? [oneCallMethod(c, 'blk', 'blocked', '15:4-17:5', '16:6-16:11', '16:6-16:10')]
      : []),
    ...(m ? [oneCallMethod(c, 'm', 'm', '20:4-22:5', '21:6-21:11', '21:6-21:10')] : []),
  ];
  // Decision 396: nested a holds only function deep() (NO_NODE), so its tier is METHOD_RETURN only.
  return {
    nodes: [
      { id: 'file:c.ts', type: 'FILE', data: { path: 'c.ts', language: 'typescript' } },
      c('mo', 'METHOD', { name: 'outer', range: '1:0-24:1' }),
      ...(a
        ? [
            c('ma', 'METHOD', { name: 'a', range: '4:2-8:3' }),
            c('mar', 'METHOD_RETURN', { range: '4:2-8:3' }),
          ]
        : []),
      c('cf', 'CALL', { range: '9:2-13:4' }),
      ...extras.flatMap((x) => x.nodes),
    ],
    edges: [
      ...(a ? [edge('ma', 'CONTAINS', 'mar'), edge('ma', 'CFG', 'mar', { kind: 'next' })] : []),
      edge('cf', 'IN_SCOPE', 'mo'),
      ...extras.flatMap((x) => x.edges),
    ],
  };
}

const C_CLASS_EXPR = [
  'export function outer(xs: any) {',
  '  with (xs) {',
  '  }',
  '  const K = class {',
  '    m() {',
  '      l1();',
  '    }',
  '  };',
  '}',
  '',
].join('\n');

const GAPS_SRC = [
  'run(() => {',
  '  function inCb() {',
  '    c1();',
  '    function under() {',
  '      c2();',
  '    }',
  '  }',
  '});',
  'if (flag) {',
  '  function inBlk() {',
  '    c3();',
  '  }',
  '}',
  'export function outer(x: any) {',
  '  with (x) {',
  '  }',
  '  const K = class {',
  '    m() {',
  '      c4();',
  '    }',
  '  };',
  '}',
  '',
].join('\n');

const CLASS_REST_SRC = [
  'export function outer(x: any) {',
  '  with (x) {',
  '  }',
  '  class Local {',
  '    a = fx();',
  '    static {',
  '      sb();',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

// Round two (review): a class declared in a function that has no METHOD (inCb, itself counted in a
// module-level callback): its method and its fields' spanless owner are class members first.
const CLASS_UNDER_SRC = [
  'run(() => {',
  '  function inCb() {',
  '    class Local {',
  '      a = fx();',
  '      m() {',
  '        cm();',
  '      }',
  '    }',
  '  }',
  '});',
  '',
].join('\n');

const missingOwnerRow = (label, opts, diff) => [label, opts, diff];

// Round two (review): a nested function-valued const is an owner (never inline), and an owner's
// parameters are never its region: d() and e() (defaults) are in no region. bad has a `with`.
const D = [
  'function bad(o: any) {',
  '  with (o) {',
  '  }',
  '  const g = (y: number = d()) => x(y);',
  '  function h(z = e()) {',
  '    w(z);',
  '  }',
  '}',
  '',
].join('\n');
function payloadOfD({ g = true, xIn = 'mg' } = {}) {
  const d = at('d.ts');
  // Decision 396: g's expression body is RETURN x(y) (4:33-4:37, HAS_CALL cx); h's is STATEMENT w(z); (6:4-6:9, HAS_CALL cw).
  const gNodes = g
    ? [
        d('mg', 'METHOD', { name: 'g', range: '4:2-4:38' }),
        d('mgr', 'METHOD_RETURN', { range: '4:2-4:38' }),
        d('rg', 'RETURN', { range: '4:33-4:37' }),
        d('cx', 'CALL', { range: '4:33-4:37' }),
      ]
    : [];
  const gEdges = g
    ? [
        edge('mg', 'CONTAINS', 'mgr'),
        edge('mg', 'CONTAINS', 'rg'),
        edge('mg', 'CFG', 'rg', { kind: 'next' }),
        edge('rg', 'CFG', 'mgr', { kind: 'next' }),
        edge('rg', 'HAS_CALL', 'cx'),
        edge('cx', 'IN_SCOPE', xIn),
      ]
    : [];
  return {
    nodes: [
      { id: 'file:d.ts', type: 'FILE', data: { path: 'd.ts', language: 'typescript' } },
      d('mb', 'METHOD', { name: 'bad', range: '1:0-8:1' }),
      ...gNodes,
      d('mh', 'METHOD', { name: 'h', range: '5:2-7:3' }),
      d('mhr', 'METHOD_RETURN', { range: '5:2-7:3' }),
      d('sh', 'STATEMENT', { statement_type: 'expression', range: '6:4-6:9' }),
      d('cw', 'CALL', { range: '6:4-6:8' }),
    ],
    edges: [
      ...gEdges,
      edge('mh', 'CONTAINS', 'mhr'),
      edge('mh', 'CONTAINS', 'sh'),
      edge('mh', 'CFG', 'sh', { kind: 'next' }),
      edge('sh', 'CFG', 'mhr', { kind: 'next' }),
      edge('sh', 'HAS_CALL', 'cw'),
      edge('cw', 'IN_SCOPE', 'mh'),
    ],
  };
}

describe('the per-METHOD CALL sets (decision 339b)', () => {
  it("a nested METHOD's calls IN_SCOPE to it are zero diff, both sides counted, in the summary", () => {
    const root = workspace({ 'b.ts': B });
    const s = compare(root, payloadOfB());
    expect(s).toMatchObject({ diffs: [], calls: { graph: 4, oracle: 4 } });
    // Round two (review): toMatchObject's {} matches any object; the gaps must be none.
    expect(s.callGaps).toEqual({});
    // Decision 396: h is now compared at zero diff instead of skipped as s.nested.
    expect([s.compared, s.zeroDiff, s.noTierBoth]).toEqual([1, 1, 1]);
    const out = summaryLines(root, s);
    expect(out).toContain('CALLs (per METHOD, nested included): graph 4, oracle 4');
    expect(out.slice(-2)).toEqual([
      'calls in no METHOD (counted, not a diff): 0',
      'verdict: zero diff',
    ]);
  });

  it.each([
    [
      "a nested call IN_SCOPE to the enclosing METHOD (today's region, moved)",
      (p) => p.edges.map((e) => (e.source === 'ck' ? edge('ck', 'IN_SCOPE', 'mb') : e)),
      [
        'b.ts:1 bad: CALL (1 graph only, 0 oracle only)',
        'b.ts:5 h: CALL (0 graph only, 1 oracle only)',
      ],
    ],
    [
      "a dropped call of the inline arrow's",
      (p) => p.edges.filter((e) => e.source !== 'cq'),
      ['b.ts:5 h: CALL (0 graph only, 1 oracle only)'],
    ],
    [
      'no CALL at all in the nested METHOD (the graph before BMO-177)',
      (p) => p.edges.filter((e) => e.target !== 'mh'),
      ['b.ts:5 h: CALL (0 graph only, 3 oracle only)'],
    ],
    // Round two (review): the sets are compared by range, not counted. Mutate cq (inside the
    // deferred arrow, so no HAS_CALL) to isolate the per-METHOD CALL diff from HAS_CALL.
    [
      'a nested CALL at the wrong range (counts equal)',
      (p) => p.edges,
      ['b.ts:5 h: CALL (1 graph only, 1 oracle only)'],
      (p) =>
        p.nodes.map((n) => (n.id === 'cq' ? { ...n, data: { ...n.data, range: '7:18-7:22' } } : n)),
    ],
    [
      'two METHODs swapping one CALL each (counts equal)',
      (p) =>
        p.edges.map((e) =>
          e.source === 'cp'
            ? edge('cp', 'IN_SCOPE', 'mh')
            : e.source === 'ck'
              ? edge('ck', 'IN_SCOPE', 'mb')
              : e,
        ),
      [
        'b.ts:1 bad: CALL (1 graph only, 1 oracle only)',
        'b.ts:5 h: CALL (1 graph only, 1 oracle only)',
      ],
    ],
    [
      "the enclosing METHOD's own call dropped",
      (p) => p.edges.filter((e) => e.source !== 'cp'),
      ['b.ts:1 bad: CALL (0 graph only, 1 oracle only)'],
    ],
  ])('%s is a diff at each METHOD it touches', (_title, edit, diffs, editNodes) => {
    const root = workspace({ 'b.ts': B });
    const p = payloadOfB();
    const s = compare(root, { nodes: editNodes ? editNodes(p) : p.nodes, edges: edit(p) });
    expect(s.diffs).toEqual(diffs);
    expect(summaryLines(root, s).at(-1)).toBe(`verdict: ${String(diffs.length)} diffs`);
  });

  it('a function declared directly in a METHOD body with no METHOD of its own is a diff', () => {
    const root = workspace({ 'b.ts': B });
    const s = compare(root, payloadOfB({ h: false }));
    expect(s.diffs).toEqual(['b.ts:5 h: no METHOD (3 calls oracle only)']);
  });

  // Decision 399 (BMO-181 S11): owners inside a function with a METHOD (two deep, in a callback, in
  // a block, or a class declaration's method) are now diffs when lacking a METHOD, zero diff when present.
  it('owners inside a function with their METHODs and CALLs present are zero diff with 0 counted', () => {
    const root = workspace({ 'c.ts': C });
    const s = compare(root, payloadOfC({ deep: true, cb: true, blocked: true, m: true }));
    expect(s).toMatchObject({
      methods: 6,
      compared: 5,
      zeroDiff: 5,
      noTierBoth: 1,
      diffs: [],
      calls: { graph: 5, oracle: 5 },
    });
    expect(s.callGaps).toEqual({});
    const out = summaryLines(root, s);
    expect(out).toContain('calls in no METHOD (counted, not a diff): 0');
    expect(out.at(-1)).toBe('verdict: zero diff');
  });

  it('owners inside a function lacking METHODs are diffs, one per owner, with 0 counted', () => {
    const root = workspace({ 'c.ts': C });
    const s = compare(root, payloadOfC());
    expect(s.diffs).toEqual([
      'c.ts:5 deep: no METHOD (1 calls oracle only)',
      'c.ts:10 cb: no METHOD (1 calls oracle only)',
      'c.ts:15 blocked: no METHOD (1 calls oracle only)',
      'c.ts:20 m: no METHOD (1 calls oracle only)',
    ]);
    expect(s.calls).toEqual({ graph: 1, oracle: 1 });
    expect(s.callGaps).toEqual({});
    const out = summaryLines(root, s);
    expect(out).toContain('calls in no METHOD (counted, not a diff): 0');
    expect(out.at(-1)).toBe('verdict: 4 diffs');
  });

  it.each([
    missingOwnerRow(
      'two deep (deep)',
      { deep: false, cb: true, blocked: true, m: true },
      'c.ts:5 deep: no METHOD (1 calls oracle only)',
    ),
    missingOwnerRow(
      'in an inline function (cb)',
      { deep: true, cb: false, blocked: true, m: true },
      'c.ts:10 cb: no METHOD (1 calls oracle only)',
    ),
    missingOwnerRow(
      'in a block (blocked)',
      { deep: true, cb: true, blocked: false, m: true },
      'c.ts:15 blocked: no METHOD (1 calls oracle only)',
    ),
    missingOwnerRow(
      'method of a class declared in a function (Local.m)',
      { deep: true, cb: true, blocked: true, m: false },
      'c.ts:20 m: no METHOD (1 calls oracle only)',
    ),
  ])('a missing METHOD %s is a diff with its exact string', (_label, opts, expectedDiff) => {
    const root = workspace({ 'c.ts': C });
    const s = compare(root, payloadOfC(opts));
    expect(s.diffs).toEqual([expectedDiff]);
    expect(s.callGaps).toEqual({});
  });

  it('an owner under a missing function METHOD is counted under a function with no METHOD', () => {
    const root = workspace({ 'c.ts': C });
    const s = compare(
      root,
      payloadOfC({ a: false, deep: false, cb: true, blocked: true, m: true }),
    );
    expect(s.diffs).toEqual(['c.ts:4 a: no METHOD (0 calls oracle only)']);
    expect(s.callGaps).toEqual({ 'under a function with no METHOD': 1 });
  });

  it('module-level callback, module-level block, nested under undeclared function, and class expression method are counted by the four shapes', () => {
    const root = workspace({ 'gaps.ts': GAPS_SRC });
    const p = {
      nodes: [
        { id: 'file:gaps.ts', type: 'FILE', data: { path: 'gaps.ts', language: 'typescript' } },
        at('gaps.ts')('mo', 'METHOD', { name: 'outer', range: '14:0-22:1' }),
      ],
      edges: [],
    };
    const s = compare(root, p);
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({
      'a class member with no METHOD': 1,
      'in a block at module level': 1,
      'in an inline function at module level': 1,
      'under a function with no METHOD': 1,
    });
    const out = summaryLines(root, s);
    expect(out).toContain(
      'calls in no METHOD (counted, not a diff): 4: a class member with no METHOD 1, in a block at module level 1, in an inline function at module level 1, under a function with no METHOD 1',
    );
    expect(out.at(-1)).toBe('verdict: zero diff');
  });

  it("a nested class declaration's fields and static blocks stay counted as a class member with no METHOD, never a diff", () => {
    const root = workspace({ 'rest.ts': CLASS_REST_SRC });
    const p = {
      nodes: [
        { id: 'file:rest.ts', type: 'FILE', data: { path: 'rest.ts', language: 'typescript' } },
        at('rest.ts')('mo', 'METHOD', { name: 'outer', range: '1:0-10:1' }),
      ],
      edges: [],
    };
    const s = compare(root, p);
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({ 'a class member with no METHOD': 2 });
  });

  it('a class member under a function with no METHOD is counted as a class member with no METHOD, its shape taking precedence', () => {
    const root = workspace({ 'under.ts': CLASS_UNDER_SRC });
    const p = {
      nodes: [
        { id: 'file:under.ts', type: 'FILE', data: { path: 'under.ts', language: 'typescript' } },
      ],
      edges: [],
    };
    const s = compare(root, p);
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({ 'a class member with no METHOD': 2 });
    expect(summaryLines(root, s)).toContain(
      'calls in no METHOD (counted, not a diff): 2: a class member with no METHOD 2',
    );
  });

  // Decision 399 (BMO-181 S11): class expression method K.m still has no METHOD; giving its call to outer is a CALL diff.
  it('a call with no METHOD given to the nearest METHOD is a diff (decision 339b Q3)', () => {
    const root = workspace({ 'e.ts': C_CLASS_EXPR });
    const e = at('e.ts');
    const s = compare(root, {
      nodes: [
        { id: 'file:e.ts', type: 'FILE', data: { path: 'e.ts', language: 'typescript' } },
        e('mo', 'METHOD', { name: 'outer', range: '1:0-9:1' }),
        e('cl1', 'CALL', { range: '6:6-6:10' }),
      ],
      edges: [edge('cl1', 'IN_SCOPE', 'mo')],
    });
    expect(s.diffs).toEqual(['e.ts:1 outer: CALL (1 graph only, 0 oracle only)']);
    expect(s.callGaps).toEqual({ 'a class member with no METHOD': 1 });
  });

  it("a nested const's calls are its own; parameter defaults are no owner's", () => {
    const root = workspace({ 'd.ts': D });
    const s = compare(root, payloadOfD());
    expect(s).toMatchObject({ diffs: [], calls: { graph: 2, oracle: 2 } });
    expect(s.callGaps).toEqual({});
    expect(compare(root, payloadOfD({ xIn: 'mb' })).diffs).toEqual([
      'd.ts:1 bad: CALL (1 graph only, 0 oracle only)',
      'd.ts:4 g: CALL (0 graph only, 1 oracle only)',
    ]);
    expect(compare(root, payloadOfD({ g: false })).diffs).toEqual([
      'd.ts:4 g: no METHOD (1 calls oracle only)',
    ]);
    // Sabotage #40 (post-implementation): each side's count is its own set's, not the other's.
    // Drop cw's IN_SCOPE edge only (keeping cw in nodes for sh's HAS_CALL) to isolate CALL.
    const p = payloadOfD();
    const dropped = compare(root, {
      nodes: p.nodes,
      edges: p.edges.filter((e) => e.source !== 'cw'),
    });
    expect(dropped.calls).toEqual({ graph: 1, oracle: 2 });
    expect(dropped.diffs).toEqual(['d.ts:5 h: CALL (0 graph only, 1 oracle only)']);
  });

  // Sabotage gap (9N2): inline owner under a function with no METHOD; inCb's map call counted too.
  it('an inline owner under a function with no METHOD is counted there, and that function counts its own call', () => {
    const source = [
      'run(() => {',
      '  function inCb() {',
      '    [1].map(() => {',
      '      function x() {',
      '        cx();',
      '      }',
      '      return x;',
      '    });',
      '  }',
      '});',
      '',
    ].join('\n');
    const root = workspace({ 'inline.ts': source });
    const s = compare(root, {
      nodes: [
        {
          id: 'file:inline.ts',
          type: 'FILE',
          data: { path: 'inline.ts', language: 'typescript' },
        },
      ],
      edges: [],
    });
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({
      'in an inline function at module level': 1,
      'under a function with no METHOD': 1,
    });
    expect(summaryLines(root, s)).toContain(
      'calls in no METHOD (counted, not a diff): 2: in an inline function at module level 1, under a function with no METHOD 1',
    );
  });

  it('the CLI exits 1 on a CALL diff', () => {
    const root = workspace({ 'b.ts': B });
    const bad = join(root, 'bad.json');
    const p = payloadOfB();
    writeFileSync(bad, JSON.stringify({ ...p, edges: p.edges.filter((e) => e.target !== 'mh') }));
    const r = run([root, '--payload', bad]);
    expect([r.status, lines(r.stdout).at(-1)]).toEqual([1, 'verdict: 1 diffs']);
  });
});

// ── BMO-221: file-wide comparison of dynamic import() sites ──

const DYN = [
  "const top = import('./a');",
  'export function load() {',
  "  return import('./b');",
  '}',
  'const other = await import(name);',
  '',
].join('\n');

function payloadOfDyn() {
  const d = at('dyn.ts');
  return {
    nodes: [
      { id: 'file:dyn.ts', type: 'FILE', data: { path: 'dyn.ts', language: 'typescript' } },
      d('m', 'METHOD', { name: 'load', range: '2:0-4:1' }),
      d('mr', 'METHOD_RETURN', { range: '2:0-4:1' }),
      d('ret', 'RETURN', { range: '3:2-3:23' }),
      d('iTop', 'IMPORT', { range: '1:12-1:25', is_dynamic: true }),
      d('iLoad', 'IMPORT', { range: '3:9-3:22', is_dynamic: true, is_deferred: true }),
      d('cDyn', 'CALL', {
        range: '5:14-5:32',
        callee_name: 'import',
        resolution_status: 'dynamic',
      }),
    ],
    edges: [
      edge('m', 'CONTAINS', 'mr'),
      edge('m', 'CONTAINS', 'ret'),
      edge('m', 'CFG', 'ret', { kind: 'next' }),
      edge('ret', 'CFG', 'mr', { kind: 'next' }),
    ],
  };
}

const DYN_TOP_BLOCK = [
  'if (on) {',
  '  function blocked() {',
  "    return import('./skip');",
  '  }',
  '}',
  '',
].join('\n');

const DYN_BLOCK = [
  'export function outer(on: boolean) {',
  '  with (on) {',
  '  }',
  '  if (on) {',
  '    function blocked() {',
  "      return import('./skip');",
  '    }',
  '  }',
  '}',
  '',
].join('\n');

describe('dynamic import() sites (BMO-221)', () => {
  it('zero diff on a payload with one import, one import deferred and one awaited call dynamic, with the summary line right after CALLs', () => {
    const root = workspace({ 'dyn.ts': DYN });
    const s = compare(root, payloadOfDyn());
    expect(s).toMatchObject({ methods: 1, compared: 1, zeroDiff: 1, diffs: [], constructs: {} });
    const out = summaryLines(root, s);
    const callIdx = out.indexOf('CALLs (per METHOD, nested included): graph 0, oracle 0');
    expect(callIdx).toBeGreaterThan(-1);
    expect(out[callIdx + 1]).toBe('dynamic import() sites: graph 3, oracle 3');
    expect(out.at(-1)).toBe('verdict: zero diff');
  });

  it('a planted missing is_deferred reports DYNAMIC oracle only import deferred and DYNAMIC graph only import', () => {
    const root = workspace({ 'dyn.ts': DYN });
    const p = payloadOfDyn();
    const nodes = p.nodes.map((n) =>
      n.id === 'iLoad'
        ? at('dyn.ts')('iLoad', 'IMPORT', { range: '3:9-3:22', is_dynamic: true })
        : n,
    );
    const s = compare(root, { ...p, nodes });
    expect(s.constructs).toEqual({
      'DYNAMIC oracle only import deferred': 1,
      'DYNAMIC graph only import': 1,
    });
    expect(s.diffs).toHaveLength(2);
    // Round two (review): the line and pos()'s 0-based column of the import('./b') call.
    expect(s.diffs.every((d) => d.includes('dyn.ts:3:9 '))).toBe(true);
    const out = summaryLines(root, s);
    expect(out).toContain('dynamic import() sites: graph 3, oracle 3');
    expect(out).toContain('diff DYNAMIC graph only import: 1');
    expect(out).toContain('diff DYNAMIC oracle only import deferred: 1');
    expect(out.at(-1)).toBe('verdict: 2 diffs');
  });

  it('a planted missing dynamic CALL reports DYNAMIC oracle only call dynamic', () => {
    const root = workspace({ 'dyn.ts': DYN });
    const p = payloadOfDyn();
    const s = compare(root, { ...p, nodes: p.nodes.filter((n) => n.id !== 'cDyn') });
    expect(s.constructs).toEqual({ 'DYNAMIC oracle only call dynamic': 1 });
    expect(s.diffs).toHaveLength(1);
    // Round two (review): an awaited computed site is located at its await expression.
    expect(s.diffs[0]).toContain('dyn.ts:5:14 ');
    const out = summaryLines(root, s);
    expect(out).toContain('dynamic import() sites: graph 2, oracle 3');
    expect(out).toContain('diff DYNAMIC oracle only call dynamic: 1');
    expect(out.at(-1)).toBe('verdict: 1 diffs');
  });

  // Decision 399 (BMO-181 S11): blocked inside outer (which has a METHOD) now requires a METHOD, so
  // omitting it is a no METHOD diff plus a DYNAMIC diff; a module-level block stays counted by shape.
  it('a site in a block-nested body inside a METHOD is a diff when its METHOD is absent; at module level it is counted', () => {
    const root = workspace({ 'blk.ts': DYN_BLOCK });
    const p = {
      nodes: [
        { id: 'file:blk.ts', type: 'FILE', data: { path: 'blk.ts', language: 'typescript' } },
        at('blk.ts')('mo', 'METHOD', { name: 'outer', range: '1:0-9:1' }),
      ],
      edges: [],
    };
    const s = compare(root, p);
    expect(s.diffs).toEqual([
      'blk.ts:5 blocked: no METHOD (0 calls oracle only)',
      'blk.ts:6:13 DYNAMIC oracle only import deferred',
    ]);
    expect(s.callGaps).toEqual({});
    expect(s.constructs).toEqual({ 'DYNAMIC oracle only import deferred': 1 });
    const out = summaryLines(root, s);
    expect(out).toContain('dynamic import() sites: graph 0, oracle 1');
    expect(out.at(-1)).toBe('verdict: 2 diffs');

    const topRoot = workspace({ 'top.ts': DYN_TOP_BLOCK });
    const topP = {
      nodes: [
        { id: 'file:top.ts', type: 'FILE', data: { path: 'top.ts', language: 'typescript' } },
      ],
      edges: [],
    };
    const topS = compare(topRoot, topP);
    expect(topS.diffs).toEqual([]);
    expect(topS.callGaps).toEqual({ 'in a block at module level': 1 });
    const topOut = summaryLines(topRoot, topS);
    expect(topOut).toContain('dynamic import() sites: graph 0, oracle 0');
    expect(topOut).toContain(
      'calls in no METHOD (counted, not a diff): 1: in a block at module level 1',
    );
    expect(topOut.at(-1)).toBe('verdict: zero diff');
  });

  it('the CLI exits 1 on a dynamic import() diff', () => {
    const root = workspace({ 'dyn.ts': DYN });
    const bad = join(root, 'bad.json');
    const p = payloadOfDyn();
    writeFileSync(bad, JSON.stringify({ ...p, nodes: p.nodes.filter((n) => n.id !== 'cDyn') }));
    const r = run([root, '--payload', bad]);
    const out = lines(r.stdout);
    expect(r.status).toBe(1);
    expect(out).toContain('diff DYNAMIC oracle only call dynamic: 1');
    expect(out.at(-1)).toBe('verdict: 1 diffs');
  });
});

describe('the CLI', () => {
  it('exits 0 on zero diff and 1 on a diff (--payload), naming the construct', () => {
    const root = workspace({ 'a.ts': F });
    const good = join(root, 'good.json');
    const bad = join(root, 'bad.json');
    const p = payloadOfF();
    writeFileSync(good, JSON.stringify(p));
    writeFileSync(bad, JSON.stringify({ ...p, edges: p.edges.filter((e) => e.type !== 'CDG') }));
    const ok = run([root, '--payload', good]);
    expect([ok.status, lines(ok.stdout).at(-1)]).toEqual([0, 'verdict: zero diff']);
    const diff = run([root, '--payload', bad]);
    expect(diff.status).toBe(1);
    expect(lines(diff.stdout)).toContain('diff CDG oracle only IF>expression: 1');
  });

  it('exits 2 on a usage error', () => {
    expect(run([]).status).toBe(2);
    expect(run(['a', 'b']).status).toBe(2);
    expect(run(['a', '--payload']).status).toBe(2);
  });

  it('exits 2, not 1, when the payload cannot be read or parsed', () => {
    const root = workspace({ 'a.ts': F });
    const junk = join(root, 'junk.json');
    writeFileSync(junk, 'x');
    for (const path of [join(root, 'missing.json'), junk]) {
      const r = run([root, '--payload', path]);
      expect([r.status, r.stderr.startsWith('ts-tier-oracle: ')]).toEqual([2, true]);
    }
  });

  // The wiring (decision 326, amended by decision 396): every walked TS and TSX METHOD of an
  // indexed workspace is at zero diff. Seven walked METHODs in flow.ts (a, b, c, d, e, e.inner, K.m)
  // and one in view.tsx (V: a JSX return, a branch); Reader.read has no body.
  it(
    'an indexed workspace with every construct is at zero diff, the await f<T>() call included (BMO-175)',
    { timeout: 120_000 },
    () => {
      const root = workspace({
        'flow.ts': [
          'export function a(xs: number[]): number {',
          '  let t = 0;',
          '  for (const x of xs) {',
          '    if (x < 0) continue;',
          '    t += x;',
          '  }',
          '  return t;',
          '}',
          '',
          'export function b(k: string): number {',
          '  switch (k) {',
          "    case 'a':",
          "    case 'b':",
          '      return 1;',
          '    default:',
          '      break;',
          '  }',
          '  return 0;',
          '}',
          '',
          'interface Reader {',
          '  read<T>(n: number): Promise<T>;',
          '}',
          '',
          'export async function c(o: Reader): Promise<number> {',
          '  try {',
          '    const v = await o.read<number>(1);',
          '    return v;',
          '  } catch (e) {',
          '    throw e;',
          '  } finally {',
          '    o.read(0);',
          '  }',
          '}',
          '',
          'export const d = (n: number) => n * 2;',
          '',
          'export function e(items: string[]): void {',
          '  outer: for (let i = 0; i < items.length; i++) {',
          '    let j = 0;',
          '    do {',
          '      if (items[j] === items[i]) continue outer;',
          '      j++;',
          '    } while (j < i);',
          '    items.forEach((s) => {',
          '      console.log(s);',
          '    });',
          '  }',
          '  function inner() {',
          '    return Math.abs(1);',
          '  }',
          '  inner();',
          '}',
          '',
          'export class K {',
          '  m(): number {',
          '    const Q = class {',
          '      z = 1;',
          '    };',
          '    return new Q().z;',
          '  }',
          '}',
          '',
        ].join('\n'),
        'view.tsx': [
          'export function V(on: boolean) {',
          '  if (on) {',
          '    return <b>{String(on)}</b>;',
          '  }',
          '  return null;',
          '}',
          '',
        ].join('\n'),
      });
      const r = run([root]);
      const out = lines(r.stdout);
      // Decision 396: e.inner is now compared too (8 compared, 8 at zero diff; no nested carve-out).
      expect(out[1]).toMatch(
        /^METHODs: 9 TS\/TSX; 8 compared, 8 at zero diff; 0 with no tier by both; 1 with no body$/,
      );
      // N1 (decision 339b): c's o.read(0), e's forEach, console.log and inner(), inner's Math.abs(1)
      // (round two: a nested METHOD's CALL end to end), K.m's new Q(), V's String(on); and, since G1
      // (BMO-173), c's await f<T>() call on both sides.
      expect(out).toContain('CALLs (per METHOD, nested included): graph 8, oracle 8');
      expect(out).toContain('calls in no METHOD (counted, not a diff): 0');
      expect([out.filter((l) => l.includes('call-layer gap')), out.at(-1)]).toEqual([
        [],
        'verdict: zero diff',
      ]);
      expect(r.status).toBe(0);
    },
  );
});

// Post-implementation sabotage gaps (sprint 9I, BMO-221), end to end through the built engine: a
// computed import() in a METHOD, bare and awaited; an empty literal (no site on either side); a
// template literal; System.import (no dynamic site); a module-level arrow's import (deferred); a
// top-level class expression (its import counted by shape, its call not counted); a computed import
// in a block-nested function (one call counted by shape). Counts worked by hand from the header.
describe('dynamic import() sites end to end: sabotage gaps (BMO-221)', () => {
  it('an indexed workspace with every dynamic shape is at zero diff', { timeout: 120_000 }, () => {
    const root = workspace({
      'dyn2.ts': [
        'export function f(p: string) {',
        '  import(p);',
        '}',
        'export async function g(p: string) {',
        '  await import(p);',
        '}',
        "const e = import('');",
        'const t = import(`./t`);',
        "const s = System.import('./x');",
        "setTimeout(() => import('./c'));",
        'const K = class {',
        "  x = import('./k');",
        '  y = h();',
        '};',
        'if (on) {',
        '  function blk(p: string) {',
        '    return import(p);',
        '  }',
        '}',
        '',
      ].join('\n'),
    });
    const r = run([root]);
    const out = lines(r.stdout);
    expect(out).toContain('CALLs (per METHOD, nested included): graph 2, oracle 2');
    expect(out).toContain('dynamic import() sites: graph 4, oracle 4');
    // Decision 399 (BMO-181 S11): blk is in a module-level if block, so its shape is now `in a block at module level`.
    expect(out).toContain(
      'calls in no METHOD (counted, not a diff): 2: a class member with no METHOD 1, in a block at module level 1',
    );
    expect([out.filter((l) => l.startsWith('diff')), out.at(-1), r.status]).toEqual([
      [],
      'verdict: zero diff',
      0,
    ]);
  });
});

function requireUnreadable(dir) {
  let readable = false;
  try {
    readdirSync(dir);
    readable = true;
  } catch {
    // Expected: mode 0o000 denies directory reads for non-root users.
  }
  if (readable)
    throw new Error(`precondition failed: ${dir} is readable with mode 0o000 (running as root?)`);
}

function refusalProblems(label, r, root) {
  const problems = [];
  const errLines = lines(r.stderr);
  if (r.status !== 2) problems.push(`${label}: expected exit 2, got ${String(r.status)}`);
  if (errLines.length !== 1 || !r.stderr.startsWith('ts-tier-oracle: '))
    problems.push(
      `${label}: expected one stderr line starting "ts-tier-oracle: ", got ${JSON.stringify(r.stderr)}`,
    );
  if (!r.stderr.includes(root))
    problems.push(`${label}: stderr does not name ${root}: ${JSON.stringify(r.stderr)}`);
  if (lines(r.stdout).some((line) => line.startsWith('verdict:')))
    problems.push(`${label}: stdout printed a verdict line`);
  if (r.stderr.includes('bun run build'))
    problems.push(`${label}: stderr tells the user to run bun run build`);
  return problems;
}

const badRootRow = (title, make) => [title, make];
const missingRoot = () => ({ root: join(workspace({}), 'missing'), locked: false });
const fileRoot = () => ({ root: join(workspace({ 'a.ts': F }), 'a.ts'), locked: false });
function unreadableRoot() {
  const root = workspace({ 'a.ts': F });
  chmodSync(root, 0o000);
  lockedRoots.push(root);
  return { root, locked: true };
}

describe('a workspace it cannot examine is an error, never a zero diff (decision 346)', () => {
  it.each([
    badRootRow('a path that does not exist', missingRoot),
    badRootRow('a regular file', fileRoot),
    badRootRow('an unreadable directory (mode 0o000)', unreadableRoot),
  ])('%s is an error with and without --payload', { timeout: 120_000 }, (title, make) => {
    const { root, locked } = make();
    const good = join(workspace({ 'good.json': JSON.stringify(payloadOfF()) }), 'good.json');
    try {
      if (locked) requireUnreadable(root);
      const problems = [
        ...refusalProblems(`${title} (indexed)`, run([root]), root),
        ...refusalProblems(`${title} (--payload)`, run([root, '--payload', good]), root),
      ];
      expect(problems).toEqual([]);
    } finally {
      if (locked) chmodSync(root, 0o700);
    }
  });

  it('an empty directory is an error when indexed, not a zero diff', { timeout: 120_000 }, () => {
    const root = workspace({});
    expect(refusalProblems('empty directory', run([root]), root)).toEqual([]);
  });

  it('a workspace with no TS or TSX file in the graph is an error (--payload)', () => {
    const root = workspace({ 'a.py': 'x = 1\n' });
    const payload = join(
      workspace({
        'payload.json': JSON.stringify({
          nodes: [{ id: 'file:a.py', type: 'FILE', data: { path: 'a.py', language: 'python' } }],
          edges: [],
        }),
      }),
      'payload.json',
    );
    expect(refusalProblems('python-only payload', run([root, '--payload', payload]), root)).toEqual(
      [],
    );
  });

  it('a workspace with a TS file that holds no function is still zero diff (guard)', () => {
    const root = workspace({ 'a.ts': 'export const x = 1;\n' });
    const payload = join(
      workspace({
        'payload.json': JSON.stringify({
          nodes: [
            { id: 'file:a.ts', type: 'FILE', data: { path: 'a.ts', language: 'typescript' } },
          ],
          edges: [],
        }),
      }),
      'payload.json',
    );
    const r = run([root, '--payload', payload]);
    expect([r.status, lines(r.stdout).at(-1)]).toEqual([0, 'verdict: zero diff']);
  });
});
