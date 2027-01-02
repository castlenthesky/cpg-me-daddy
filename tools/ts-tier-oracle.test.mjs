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
        // A2a (decision 416): the arrow is a call argument, a METHOD of its own (h.forEach()) with
        // its tier: the expression body `v + 1` (2:20-2:25) is one RETURN.
        node('mc', 'METHOD', { name: 'forEach()', range: '2:13-2:25' }),
        node('mcr', 'METHOD_RETURN', { range: '2:13-2:25' }),
        node('rc', 'RETURN', { range: '2:20-2:25' }),
      ],
      edges: [
        edge('m', 'CONTAINS', 'mr'),
        edge('m', 'CONTAINS', 'st'),
        edge('m', 'CFG', 'st', { kind: 'next' }),
        edge('st', 'CFG', 'mr', { kind: 'next' }),
        edge('st', 'HAS_CALL', 'call'),
        edge('call', 'IN_SCOPE', 'm'),
        edge('mc', 'CONTAINS', 'mcr'),
        edge('mc', 'CONTAINS', 'rc'),
        edge('mc', 'CFG', 'rc', { kind: 'next' }),
        edge('rc', 'CFG', 'mcr', { kind: 'next' }),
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
// its region: the named calls (the call rule above) of its parameters, less their decorators (loop 13 decision
// 622), and its body, through inline arrows, function expressions and object methods (their parameters included), not into a
// nested function declaration, a function-valued const, a class (declaration or expression), an
// interface, type alias, enum or namespace; the CALL of `await f<T>(...)` included on both sides (G1,
// BMO-173: no call-layer gap). A call whose owner (the function declaration, function-valued const or class member
// whose body holds it, or a class body) has no METHOD is counted by shape, not a diff: a class member
// with no METHOD, in an inline function, in a block, two deep. A function declaration or
// function-valued const directly in a METHOD's body with no METHOD of its own is a diff. A METHOD's
// diff is `<file>:<line> <name>: CALL (<n> graph only, <m> oracle only)`, before its tier's. ──

const at = (file) => (id, type, data) => ({ id, type, data: { file, ...data } });

// bad (a `with`: no tier by both, decision 326) holds h, a nested METHOD with two calls: k(x) and
// [1].map(...). A2a (decision 416): the map callback (7:12-7:21) is a METHOD of its own, map(), with
// q() its one call (it was h's, through the inline arrow). bad's own region holds p() only.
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
  // [1].map(() => q()); (7:4-7:23, closure 7:12-7:21, HAS_CALL cm; q() is deferred). The callback's
  // tier (A2a): its expression body q() is one RETURN (7:18-7:21, HAS_CALL cq).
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
        b('mc', 'METHOD', { name: 'map()', range: '7:12-7:21' }),
        b('mcr', 'METHOD_RETURN', { range: '7:12-7:21' }),
        b('rc', 'RETURN', { range: '7:18-7:21' }),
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
        ...['ck', 'cm'].map((c) => edge(c, 'IN_SCOPE', 'mh')),
        edge('mc', 'CONTAINS', 'mcr'),
        edge('mc', 'CONTAINS', 'rc'),
        edge('mc', 'CFG', 'rc', { kind: 'next' }),
        edge('rc', 'CFG', 'mcr', { kind: 'next' }),
        edge('rc', 'HAS_CALL', 'cq'),
        edge('cq', 'IN_SCOPE', 'mc'),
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
// A2a (decision 416): the forEach callback (9:13-13:3) is a METHOD of its own, forEach(); it holds
// only function cb (NO_NODE), so its tier is METHOD_RETURN only, as a's.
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

function payloadOfC({
  a = true,
  fe = true,
  deep = false,
  cb = false,
  blocked = false,
  m = false,
} = {}) {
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
      ...(fe
        ? [
            c('mfe', 'METHOD', { name: 'forEach()', range: '9:13-13:3' }),
            c('mfer', 'METHOD_RETURN', { range: '9:13-13:3' }),
          ]
        : []),
      ...extras.flatMap((x) => x.nodes),
    ],
    edges: [
      ...(a ? [edge('ma', 'CONTAINS', 'mar'), edge('ma', 'CFG', 'mar', { kind: 'next' })] : []),
      ...(fe
        ? [edge('mfe', 'CONTAINS', 'mfer'), edge('mfe', 'CFG', 'mfer', { kind: 'next' })]
        : []),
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

// A2a (decision 416): the module-level inline function is an array element, not a call argument
// (a call argument function is a METHOD now), so it stays an inline function with no METHOD.
const GAPS_SRC = [
  '[() => {',
  '  function inCb() {',
  '    c1();',
  '    function under() {',
  '      c2();',
  '    }',
  '  }',
  '}];',
  'if (flag) {',
  '  function inBlk() {',
  '    c3();',
  '  }',
  '}',
  'export function outer(x: any) {',
  '  with (x) {',
  '  }',
  '}',
  'const K = class {',
  '  m() {',
  '    c4();',
  '  }',
  '};',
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
// A2a (decision 416): an array-element arrow, which stays an inline function with no METHOD.
const CLASS_UNDER_SRC = [
  '[() => {',
  '  function inCb() {',
  '    class Local {',
  '      a = fx();',
  '      m() {',
  '        cm();',
  '      }',
  '    }',
  '  }',
  '}];',
  '',
].join('\n');

const missingOwnerRow = (label, opts, diff) => [label, opts, diff];

// Round two (review): a nested function-valued const is an owner (never inline). An owner's parameters are its
// region (loop 13 decision 622): d() is g's (CALL 4:25-4:28), e() is h's (CALL 5:17-5:20), and no statement
// holds either. bad has a `with`.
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
        d('cd', 'CALL', { range: '4:25-4:28' }),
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
        edge('cd', 'IN_SCOPE', 'mg'),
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
      d('ce', 'CALL', { range: '5:17-5:20' }),
    ],
    edges: [
      ...gEdges,
      edge('mh', 'CONTAINS', 'mhr'),
      edge('mh', 'CONTAINS', 'sh'),
      edge('mh', 'CFG', 'sh', { kind: 'next' }),
      edge('sh', 'CFG', 'mhr', { kind: 'next' }),
      edge('sh', 'HAS_CALL', 'cw'),
      edge('cw', 'IN_SCOPE', 'mh'),
      edge('ce', 'IN_SCOPE', 'mh'),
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
    // Decision 396: h is now compared at zero diff instead of skipped as s.nested; A2a (decision
    // 416): so is the callback map().
    expect([s.compared, s.zeroDiff, s.noTierBoth]).toEqual([2, 2, 1]);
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
    // A2a (decision 416): q() is the callback map()'s call, so dropping it is a diff there.
    [
      "a dropped call of the callback's",
      (p) => p.edges.filter((e) => !(e.source === 'cq' && e.type === 'IN_SCOPE')),
      ['b.ts:7 map(): CALL (0 graph only, 1 oracle only)'],
    ],
    [
      'no CALL at all in the nested METHOD (the graph before BMO-177)',
      (p) => p.edges.filter((e) => e.target !== 'mh'),
      ['b.ts:5 h: CALL (0 graph only, 2 oracle only)'],
    ],
    // Round two (review): the sets are compared by range, not counted. A2a (decision 416): cq is the
    // callback's RETURN's call now, so its HAS_CALL moves with it: a CALL and a HAS_CALL diff.
    [
      'a nested CALL at the wrong range (counts equal)',
      (p) => p.edges,
      [
        'b.ts:7 map(): CALL (1 graph only, 1 oracle only)',
        'b.ts:7 map(): HAS_CALL (1 graph only, 1 oracle only)',
      ],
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

  // A2a (decision 416): h's calls are k(x) and map(...); the callback under it (no METHOD either)
  // is counted, under a function with no METHOD.
  it('a function declared directly in a METHOD body with no METHOD of its own is a diff', () => {
    const root = workspace({ 'b.ts': B });
    const s = compare(root, payloadOfB({ h: false }));
    expect(s.diffs).toEqual(['b.ts:5 h: no METHOD (2 calls oracle only)']);
    expect(s.callGaps).toEqual({ 'under a function with no METHOD': 1 });
  });

  // Decision 399 (BMO-181 S11): owners inside a function with a METHOD (two deep, in a callback, in
  // a block, or a class declaration's method) are now diffs when lacking a METHOD, zero diff when present.
  it('owners inside a function with their METHODs and CALLs present are zero diff with 0 counted', () => {
    const root = workspace({ 'c.ts': C });
    const s = compare(root, payloadOfC({ deep: true, cb: true, blocked: true, m: true }));
    // A2a (decision 416): the callback forEach() is the seventh METHOD, compared at zero diff.
    expect(s).toMatchObject({
      methods: 7,
      compared: 6,
      zeroDiff: 6,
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

  it('module-level callback, module-level block and nested under undeclared function are counted by the three shapes; a module-level class expression method is a diff', () => {
    const root = workspace({ 'gaps.ts': GAPS_SRC });
    const p = {
      nodes: [
        { id: 'file:gaps.ts', type: 'FILE', data: { path: 'gaps.ts', language: 'typescript' } },
        at('gaps.ts')('mo', 'METHOD', { name: 'outer', range: '14:0-17:1' }),
      ],
      edges: [],
    };
    const s = compare(root, p);
    // Loop 13 decision 617: K.m is owed a METHOD.
    expect(s.diffs).toEqual(['gaps.ts:19 m: no METHOD (1 calls oracle only)']);
    expect(s.callGaps).toEqual({
      'in a block at module level': 1,
      'in an inline function at module level': 1,
      'under a function with no METHOD': 1,
    });
    const out = summaryLines(root, s);
    expect(out).toContain(
      'calls in no METHOD (counted, not a diff): 3: in a block at module level 1, in an inline function at module level 1, under a function with no METHOD 1',
    );
    expect(out.at(-1)).toBe('verdict: 1 diffs');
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

  // Decision 399 (BMO-181 S11): giving class expression method K.m's call to outer is a CALL diff; that K.m
  // has no METHOD is one too since loop 13 decision 591.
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
    expect(s.diffs).toEqual([
      'e.ts:1 outer: CALL (1 graph only, 0 oracle only)',
      'e.ts:5 m: no METHOD (1 calls oracle only)',
    ]);
    expect(s.callGaps).toEqual({});
  });

  // Loop 13 decision 591: a class in a function that has a METHOD owes one for each function its fields
  // hold, whichever way the class is written, and in a class in a class; a field's own call has none.
  it.each([
    ['a class declaration', '  class L { h = () => { a(); }; x = b(); }', 'h'],
    ['a class expression', '  return class { h = () => { a(); }; x = b(); };', 'h'],
    [
      'one in the field of another',
      '  class L { static I = class { m() { a(); } }; x = b(); }',
      'm',
    ],
  ])('%s in a function: a field function with no METHOD is a diff', (_title, line, name) => {
    const root = workspace({ 'f.ts': `export function f() {\n${line}\n}\n` });
    const s = compare(root, {
      nodes: [
        { id: 'file:f.ts', type: 'FILE', data: { path: 'f.ts', language: 'typescript' } },
        at('f.ts')('mf', 'METHOD', { name: 'f', range: '1:0-3:1' }),
      ],
      edges: [],
    });
    expect(s.diffs).toEqual([
      expect.stringMatching(/^f\.ts:1 f: /),
      `f.ts:2 ${name}: no METHOD (1 calls oracle only)`,
    ]);
    expect(s.callGaps).toEqual({ 'a class member with no METHOD': 1 });
  });

  it("a nested const's calls are its own, and each owner's parameter defaults too", () => {
    const root = workspace({ 'd.ts': D });
    const s = compare(root, payloadOfD());
    expect(s).toMatchObject({ diffs: [], calls: { graph: 4, oracle: 4 } });
    expect(s.callGaps).toEqual({});
    expect(compare(root, payloadOfD({ xIn: 'mb' })).diffs).toEqual([
      'd.ts:1 bad: CALL (1 graph only, 0 oracle only)',
      'd.ts:4 g: CALL (0 graph only, 1 oracle only)',
    ]);
    expect(compare(root, payloadOfD({ g: false })).diffs).toEqual([
      'd.ts:4 g: no METHOD (2 calls oracle only)',
    ]);
    // Sabotage #40 (post-implementation): each side's count is its own set's, not the other's.
    // Drop cw's IN_SCOPE edge only (keeping cw in nodes for sh's HAS_CALL) to isolate CALL.
    const p = payloadOfD();
    const dropped = compare(root, {
      nodes: p.nodes,
      edges: p.edges.filter((e) => e.source !== 'cw'),
    });
    expect(dropped.calls).toEqual({ graph: 3, oracle: 4 });
    expect(dropped.diffs).toEqual(['d.ts:5 h: CALL (0 graph only, 1 oracle only)']);
  });

  it("a class member's default is its own call; its parameter's decorator is no owner's", () => {
    const source = [
      'class C {',
      '  constructor(@In(d()) a: any = e()) { g(); }',
      '  m({ [k()]: b = l() }: any) {}',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'dec.ts': source });
    // e(), g(), k() and l(): not d().
    expect(compare(root, emptyPayload('dec.ts')).callGaps).toEqual({
      'a class member with no METHOD': 4,
    });
  });

  // Sabotage gap (9N2): inline owner under a function with no METHOD; inCb's map call counted too.
  // A2a (decision 416): the outer arrow is an array element (no call argument: no METHOD owed); the
  // map callback under inCb is an owner now, with no call of its own and counted by the same shape.
  it('an inline owner under a function with no METHOD is counted there, and that function counts its own call', () => {
    const source = [
      '[() => {',
      '  function inCb() {',
      '    [1].map(() => {',
      '      function x() {',
      '        cx();',
      '      }',
      '      return x;',
      '    });',
      '  }',
      '}];',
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

// ── A1 (controller decision 415): an object-literal function member with a static key (an
// identifier, a string or a number; a parenthesised arrow or a function expression as the value, or a
// method) is an owner of its own: its body's calls are its own and its tier is compared; its
// parameters stay the enclosing owner's; a computed key is no owner. A module-level member with no
// METHOD is a diff, `<file>:<line of the member> <key>: no METHOD (...)`. Payloads written by hand
// from the sources below (the tier's shape model as payloadOfF). ──

// task.run (2:2-6:3): IF 3:4-5:5, g(); 4:6-4:10 (CALL 4:6-4:9). CFG: METHOD -next-> IF; IF -true->
// g(); IF -false-> METHOD_RETURN; g(); -next-> METHOD_RETURN. CDG: g(); on the IF.
const OBJ = [
  'export const task = {',
  '  run(x: number) {',
  '    if (x) {',
  '      g();',
  '    }',
  '  },',
  '};',
  '',
].join('\n');
function payloadOfObj({ member = true } = {}) {
  const o = at('o.ts');
  const nodes = member
    ? [
        o('mr', 'METHOD', { name: 'run', range: '2:2-6:3' }),
        o('mrr', 'METHOD_RETURN', { range: '2:2-6:3' }),
        o('mif', 'CONTROL_STRUCTURE', { control_structure_type: 'IF', range: '3:4-5:5' }),
        o('mst', 'STATEMENT', { statement_type: 'expression', range: '4:6-4:10' }),
        o('mcg', 'CALL', { range: '4:6-4:9' }),
      ]
    : [];
  const edges = member
    ? [
        ...['mrr', 'mif', 'mst'].map((t) => edge('mr', 'CONTAINS', t)),
        edge('mr', 'CFG', 'mif', { kind: 'next' }),
        edge('mif', 'CFG', 'mst', { kind: 'true' }),
        edge('mif', 'CFG', 'mrr', { kind: 'false' }),
        edge('mst', 'CFG', 'mrr', { kind: 'next' }),
        edge('mif', 'CDG', 'mst'),
        edge('mst', 'HAS_CALL', 'mcg'),
        edge('mcg', 'IN_SCOPE', 'mr'),
      ]
    : [];
  return {
    nodes: [
      { id: 'file:o.ts', type: 'FILE', data: { path: 'o.ts', language: 'typescript' } },
      ...nodes,
    ],
    edges,
  };
}

// mk has a `with` (no tier by both). Its member m (5:4-7:5) holds e(); (6:6-6:10, CALL 6:6-6:9); m's
// default d() (5:10-5:13) is m's too (loop 13 decision 622), in no statement.
const MK = [
  'export function mk(a: any) {',
  '  with (a) {',
  '  }',
  '  return {',
  '    m(y = d()) {',
  '      e();',
  '    },',
  '  };',
  '}',
  '',
].join('\n');
function payloadOfMk() {
  const k = at('k.ts');
  return {
    nodes: [
      { id: 'file:k.ts', type: 'FILE', data: { path: 'k.ts', language: 'typescript' } },
      k('mk', 'METHOD', { name: 'mk', range: '1:0-9:1' }),
      k('cd', 'CALL', { range: '5:10-5:13' }),
      k('mm', 'METHOD', { name: 'm', range: '5:4-7:5' }),
      k('mmr', 'METHOD_RETURN', { range: '5:4-7:5' }),
      k('mst', 'STATEMENT', { statement_type: 'expression', range: '6:6-6:10' }),
      k('ce', 'CALL', { range: '6:6-6:9' }),
    ],
    edges: [
      edge('cd', 'IN_SCOPE', 'mm'),
      edge('mm', 'CONTAINS', 'mmr'),
      edge('mm', 'CONTAINS', 'mst'),
      edge('mm', 'CFG', 'mst', { kind: 'next' }),
      edge('mst', 'CFG', 'mmr', { kind: 'next' }),
      edge('mst', 'HAS_CALL', 'ce'),
      edge('ce', 'IN_SCOPE', 'mm'),
    ],
  };
}

describe('object-literal function members are owners (A1, decision 415)', () => {
  it("a module-level member's CALLs and tier are compared: zero diff, its call counted on both sides", () => {
    const root = workspace({ 'o.ts': OBJ });
    const s = compare(root, payloadOfObj());
    expect(s).toMatchObject({ methods: 1, compared: 1, zeroDiff: 1, diffs: [] });
    expect(s.calls).toEqual({ graph: 1, oracle: 1 });
    expect(s.callGaps).toEqual({});
  });

  it('a module-level member with no METHOD is a diff', () => {
    const root = workspace({ 'o.ts': OBJ });
    expect(compare(root, payloadOfObj({ member: false })).diffs).toEqual([
      'o.ts:2 run: no METHOD (1 calls oracle only)',
    ]);
  });

  it("a member's CALL missing is a CALL diff at the member", () => {
    const root = workspace({ 'o.ts': OBJ });
    const p = payloadOfObj();
    const s = compare(root, {
      nodes: p.nodes,
      edges: p.edges.filter((e) => e.type !== 'IN_SCOPE'),
    });
    expect(s.diffs).toEqual(['o.ts:2 run: CALL (0 graph only, 1 oracle only)']);
  });

  it("a member's tier statement missing is a nodes diff at the member", () => {
    const root = workspace({ 'o.ts': OBJ });
    const p = payloadOfObj();
    const s = compare(root, {
      nodes: p.nodes.filter((n) => n.id !== 'mst'),
      edges: p.edges.filter((e) => e.source !== 'mst' && e.target !== 'mst'),
    });
    expect(s.diffs).toContain('o.ts:2 run: nodes (0 graph only, 1 oracle only)');
  });

  it("in a function: the member's body calls and its parameters' are its own", () => {
    const root = workspace({ 'k.ts': MK });
    const s = compare(root, payloadOfMk());
    expect(s).toMatchObject({ diffs: [], calls: { graph: 2, oracle: 2 } });
    expect([s.compared, s.zeroDiff, s.noTierBoth]).toEqual([1, 1, 1]);
    // The member's call given to the function (the old transparent reading) is a diff at both.
    const p = payloadOfMk();
    const moved = compare(root, {
      nodes: p.nodes,
      edges: p.edges.map((e) =>
        e.source === 'ce' && e.type === 'IN_SCOPE' ? edge('ce', 'IN_SCOPE', 'mk') : e,
      ),
    });
    expect(moved.diffs).toEqual([
      'k.ts:1 mk: CALL (1 graph only, 0 oracle only)',
      'k.ts:5 m: CALL (0 graph only, 1 oracle only)',
    ]);
    // So is the default's (decision 415's reading, before loop 13 decision 622).
    const old = p.edges.map((e) => (e.source === 'cd' ? edge('cd', 'IN_SCOPE', 'mk') : e));
    expect(compare(root, { nodes: p.nodes, edges: old }).diffs).toEqual(moved.diffs);
  });

  it('a string key, a parenthesised arrow and a function expression are owners; a computed key is none', () => {
    const source = [
      'export const t2 = {',
      "  'a-b': (x: number) => { k1(); },",
      '  p: ((y: number) => { k2(); }),',
      '  q: function () { k3(); },',
      '  [z]: () => { k4(); },',
      '};',
      '',
    ].join('\n');
    const root = workspace({ 'o2.ts': source });
    const s = compare(root, {
      nodes: [{ id: 'file:o2.ts', type: 'FILE', data: { path: 'o2.ts', language: 'typescript' } }],
      edges: [],
    });
    expect(s.diffs).toEqual([
      'o2.ts:2 a-b: no METHOD (1 calls oracle only)',
      'o2.ts:3 p: no METHOD (1 calls oracle only)',
      'o2.ts:4 q: no METHOD (1 calls oracle only)',
    ]);
  });

  it("a computed method's calls stay the enclosing function's: zero diff", () => {
    const source = [
      'export function mk2(a: any) {',
      '  with (a) {',
      '  }',
      '  return { [a]() { h(); } };',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'c2.ts': source });
    const c = at('c2.ts');
    const s = compare(root, {
      nodes: [
        { id: 'file:c2.ts', type: 'FILE', data: { path: 'c2.ts', language: 'typescript' } },
        c('mk2', 'METHOD', { name: 'mk2', range: '1:0-5:1' }),
        c('ch', 'CALL', { range: '4:19-4:22' }),
      ],
      edges: [edge('ch', 'IN_SCOPE', 'mk2')],
    });
    expect(s).toMatchObject({ diffs: [], calls: { graph: 1, oracle: 1 } });
  });
});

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
      // A2a (decision 416): so is e's forEach callback, a METHOD of its own (10, 9, 9).
      expect(out[1]).toMatch(
        /^METHODs: 10 TS\/TSX; 9 compared, 9 at zero diff; 0 with no tier by both; 1 with no body$/,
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
// top-level class expression (its field's import is the module's, as a declared class's, since loop 13 decision
// 617); a computed import in a block-nested function (one call counted by shape). Counts worked by hand from the header.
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
    expect(out).toContain('dynamic import() sites: graph 5, oracle 5');
    // Decision 399 (BMO-181 S11): blk is in a module-level if block, so its shape is now `in a block at module level`.
    expect(out).toContain(
      'calls in no METHOD (counted, not a diff): 1: in a block at module level 1',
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

// Review fix (A1, decision 415): the oracle's static key is the extractor's. An empty string key or
// one with an escape sequence is none, so a module-level member keyed by one is no owner and owes no
// METHOD; a plain string key still is one.
describe('a string key with an escape or an empty one is no owner (A1, decision 415)', () => {
  it('escaped and empty keys: no owner, no diff; a plain string key: no METHOD is a diff', () => {
    const file = { id: 'file:q.ts', type: 'FILE', data: { path: 'q.ts', language: 'typescript' } };
    const root = workspace({
      'q.ts': 'export const o = { "a\\nb": () => { g(); }, "": () => { h(); } };\n',
    });
    expect(compare(root, { nodes: [file], edges: [] })).toMatchObject({ methods: 0, diffs: [] });
    const plain = workspace({ 'q.ts': 'export const o = { "ab": () => { g(); } };\n' });
    expect(compare(plain, { nodes: [file], edges: [] }).diffs).toEqual([
      'q.ts:1 ab: no METHOD (1 calls oracle only)',
    ]);
  });
});

// ── A2a (controller decision 416): a call or `new` argument function (an arrow or a function
// expression) and an IIFE's function are owners of their own, as an A1 member is: the body's calls
// are its own, its parameters' included (loop 13 decision 622), and its tier is compared. Its name in a diff
// is the extractor's METHOD name: `<callee>()` (the callee's last segment), a named function
// expression's own name, `$iife`; its line is the function's. A function that is no argument (an
// array element) stays inline. Payloads written by hand from the sources below. ──

// cb.ts: run's callback (1:4-3:1) holds g(); (2:2-2:6, CALL 2:2-2:5).
const CB = ['run(() => {', '  g();', '});', ''].join('\n');
function payloadOfCb() {
  const c = at('cb.ts');
  return {
    nodes: [
      { id: 'file:cb.ts', type: 'FILE', data: { path: 'cb.ts', language: 'typescript' } },
      c('mc', 'METHOD', { name: 'run()', range: '1:4-3:1' }),
      c('mcr', 'METHOD_RETURN', { range: '1:4-3:1' }),
      c('sc', 'STATEMENT', { statement_type: 'expression', range: '2:2-2:6' }),
      c('cg', 'CALL', { range: '2:2-2:5' }),
    ],
    edges: [
      edge('mc', 'CONTAINS', 'mcr'),
      edge('mc', 'CONTAINS', 'sc'),
      edge('mc', 'CFG', 'sc', { kind: 'next' }),
      edge('sc', 'CFG', 'mcr', { kind: 'next' }),
      edge('sc', 'HAS_CALL', 'cg'),
      edge('cg', 'IN_SCOPE', 'mc'),
    ],
  };
}

// mk (a `with`: no tier by both) holds a.map(...) (4:2-6:4) in its own region; the callback map()
// (4:8-6:3) holds e(x); (5:4-5:9, CALL 5:4-5:8).
const MKCB = [
  'export function mk(a: any) {',
  '  with (a) {',
  '  }',
  '  a.map((x: number) => {',
  '    e(x);',
  '  });',
  '}',
  '',
].join('\n');
function payloadOfMkCb({ callback = true } = {}) {
  const k = at('kc.ts');
  return {
    nodes: [
      { id: 'file:kc.ts', type: 'FILE', data: { path: 'kc.ts', language: 'typescript' } },
      k('mk', 'METHOD', { name: 'mk', range: '1:0-7:1' }),
      k('cm', 'CALL', { range: '4:2-6:4' }),
      ...(callback
        ? [
            k('mc', 'METHOD', { name: 'map()', range: '4:8-6:3' }),
            k('mcr', 'METHOD_RETURN', { range: '4:8-6:3' }),
            k('sc', 'STATEMENT', { statement_type: 'expression', range: '5:4-5:9' }),
            k('ce', 'CALL', { range: '5:4-5:8' }),
          ]
        : []),
    ],
    edges: [
      edge('cm', 'IN_SCOPE', 'mk'),
      ...(callback
        ? [
            edge('mc', 'CONTAINS', 'mcr'),
            edge('mc', 'CONTAINS', 'sc'),
            edge('mc', 'CFG', 'sc', { kind: 'next' }),
            edge('sc', 'CFG', 'mcr', { kind: 'next' }),
            edge('sc', 'HAS_CALL', 'ce'),
            edge('ce', 'IN_SCOPE', 'mc'),
          ]
        : []),
    ],
  };
}

describe('call argument functions and IIFEs are owners (A2a, decision 416)', () => {
  it("a module-level callback's CALLs and tier are compared: zero diff, its call counted on both sides", () => {
    const root = workspace({ 'cb.ts': CB });
    const s = compare(root, payloadOfCb());
    expect(s).toMatchObject({ methods: 1, compared: 1, zeroDiff: 1, diffs: [] });
    expect(s.calls).toEqual({ graph: 1, oracle: 1 });
    expect(s.callGaps).toEqual({});
  });

  it('a module-level callback with no METHOD is a diff, named `<callee>()`', () => {
    const root = workspace({ 'cb.ts': CB });
    const file = payloadOfCb().nodes[0];
    expect(compare(root, { nodes: [file], edges: [] }).diffs).toEqual([
      'cb.ts:1 run(): no METHOD (1 calls oracle only)',
    ]);
  });

  it("in a function: the callback's body calls are its own; given to the function, a diff at both", () => {
    const root = workspace({ 'kc.ts': MKCB });
    const s = compare(root, payloadOfMkCb());
    expect(s).toMatchObject({ diffs: [], calls: { graph: 2, oracle: 2 } });
    expect([s.compared, s.zeroDiff, s.noTierBoth]).toEqual([1, 1, 1]);
    const p = payloadOfMkCb();
    const moved = compare(root, {
      nodes: p.nodes,
      edges: p.edges.map((e) =>
        e.source === 'ce' && e.type === 'IN_SCOPE' ? edge('ce', 'IN_SCOPE', 'mk') : e,
      ),
    });
    expect(moved.diffs).toEqual([
      'kc.ts:1 mk: CALL (1 graph only, 0 oracle only)',
      'kc.ts:4 map(): CALL (0 graph only, 1 oracle only)',
    ]);
  });

  it('a callback with no METHOD inside a function with one is a diff', () => {
    const root = workspace({ 'kc.ts': MKCB });
    expect(compare(root, payloadOfMkCb({ callback: false })).diffs).toEqual([
      'kc.ts:4 map(): no METHOD (1 calls oracle only)',
    ]);
  });

  it('a named function expression, an IIFE and a `new` argument are owners; an array element is none', () => {
    const source = [
      'xs.forEach(function visit() { v(); });',
      '(() => { w(); })();',
      'new P(() => { n(); });',
      '[() => { z(); }];',
      '',
    ].join('\n');
    const root = workspace({ 'n.ts': source });
    const s = compare(root, {
      nodes: [{ id: 'file:n.ts', type: 'FILE', data: { path: 'n.ts', language: 'typescript' } }],
      edges: [],
    });
    expect(s.diffs).toEqual([
      'n.ts:1 visit: no METHOD (1 calls oracle only)',
      'n.ts:2 $iife: no METHOD (1 calls oracle only)',
      'n.ts:3 P(): no METHOD (1 calls oracle only)',
    ]);
    expect(s.callGaps).toEqual({ 'in an inline function at module level': 1 });
  });

  it('the callee is its last segment', () => {
    const root = workspace({ 'q.ts': 'a.b.c.get(() => { g(); });\n' });
    expect(
      compare(root, {
        nodes: [{ id: 'file:q.ts', type: 'FILE', data: { path: 'q.ts', language: 'typescript' } }],
        edges: [],
      }).diffs,
    ).toEqual(['q.ts:1 get(): no METHOD (1 calls oracle only)']);
  });
});

// ── A1, the syntax-error rule (decisions 95, 215, 415): the extractor does not scan a statement it
// reports syntax errors for (an UNKNOWN of reason syntax-error in the graph lies inside it), so an
// inline function there has no METHOD by design. The oracle counts such an owner, by the shape `in a
// statement with syntax errors`, and never calls it a diff. A case: tree-sitter
// reads a bare `&` in a JSX attribute string as an error, tsc does not. ──

describe('an inline owner in a statement with syntax errors is counted, not a diff (syntax-error rule)', () => {
  it('an UNKNOWN inside the statement: the member is counted with its call', () => {
    const root = workspace({ 'o.ts': OBJ });
    const o = at('o.ts');
    const s = compare(root, {
      nodes: [
        { id: 'file:o.ts', type: 'FILE', data: { path: 'o.ts', language: 'typescript' } },
        o('u', 'UNKNOWN', { reason: 'syntax-error', range: '4:6-4:7' }),
      ],
      edges: [],
    });
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({ 'in a statement with syntax errors': 1 });
    expect(summaryLines(root, s)).toContain(
      'calls in no METHOD (counted, not a diff): 1: in a statement with syntax errors 1',
    );
  });

  it('an UNKNOWN in another statement does not excuse a missing METHOD', () => {
    const root = workspace({ 'o.ts': `${OBJ}let y: = 1;\n` });
    const o = at('o.ts');
    const s = compare(root, {
      nodes: [
        { id: 'file:o.ts', type: 'FILE', data: { path: 'o.ts', language: 'typescript' } },
        o('u', 'UNKNOWN', { reason: 'syntax-error', range: '8:6-8:7' }),
      ],
      edges: [],
    });
    expect(s.diffs).toEqual(['o.ts:2 run: no METHOD (1 calls oracle only)']);
  });

  it(
    'end to end: a member beside a bare `&` in a JSX attribute string is counted',
    { timeout: 120_000 },
    () => {
      const root = workspace({
        'g2.tsx': [
          'export const g2 = { r: () => { go(); return <img src="a&b" />; } };',
          'export function go() {}',
          '',
        ].join('\n'),
      });
      const r = run([root]);
      const out = lines(r.stdout);
      expect(out).toContain(
        'calls in no METHOD (counted, not a diff): 1: in a statement with syntax errors 1',
      );
      expect([out.filter((l) => l.startsWith('diff')), out.at(-1), r.status]).toEqual([
        [],
        'verdict: zero diff',
        0,
      ]);
    },
  );
});

// ── Sabotage survivors (A2a round three, decision 416 and the syntax-error rule). Every expected value follows from the
// rules above: a callback or IIFE is found through any number of parentheses; a named IIFE keeps its
// name; `super` is a callee; a `#` or escaped callee names nothing (the function stays inline); a
// callback's parameters stay the enclosing owner's; a class expression's field calls at module level
// are the module's, as a declared class's are (loop 13 decision 617); the syntax-error rule excuses only an owner whose own
// statement (in its own block, in its own file) holds an UNKNOWN, with every one of its calls. ──

const emptyPayload = (file) => ({
  nodes: [{ id: `file:${file}`, type: 'FILE', data: { path: file, language: 'typescript' } }],
  edges: [],
});

describe('sabotage survivors: callback owners (A2a, decision 416)', () => {
  it('parentheses around an IIFE or an argument (one or two), and a named IIFE, keep the owner', () => {
    const source = [
      '((() => { w(); }))();',
      'f(((() => { w(); })));',
      'g((() => { w(); }));',
      '(function named() { w(); })();',
      '',
    ].join('\n');
    const root = workspace({ 'p.ts': source });
    const s = compare(root, emptyPayload('p.ts'));
    expect(s.diffs).toEqual([
      'p.ts:1 $iife: no METHOD (1 calls oracle only)',
      'p.ts:2 f(): no METHOD (1 calls oracle only)',
      'p.ts:3 g(): no METHOD (1 calls oracle only)',
      'p.ts:4 named: no METHOD (1 calls oracle only)',
    ]);
    expect(s.callGaps).toEqual({});
  });

  it('a super(cb) callback is an owner of its own, under the constructor', () => {
    const source = [
      'export class K extends B {',
      '  constructor() {',
      '    super(() => {',
      '      w();',
      '    });',
      '  }',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'k.ts': source });
    const s = compare(root, emptyPayload('k.ts'));
    // The constructor keeps super(...); w() is the callback's, under a function with no METHOD.
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({
      'a class member with no METHOD': 1,
      'under a function with no METHOD': 1,
    });
  });

  it('a `#` callee or an escaped one names no owner: the function stays inline', () => {
    const source = [
      'export class K {',
      '  #m(f: any) {}',
      '  run() {',
      '    this.#m(() => {',
      '      w();',
      '    });',
      '  }',
      '}',
      '\\u0061(() => { w(); });',
      '',
    ].join('\n');
    const root = workspace({ 'h.ts': source });
    const s = compare(root, emptyPayload('h.ts'));
    // run holds this.#m(...) and w(); line 9's w() is in an inline function at module level.
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({
      'a class member with no METHOD': 2,
      'in an inline function at module level': 1,
    });
  });

  it("a call in a callback's parameter default is the callback's", () => {
    const root = workspace({ 'pd.ts': 'run((x = d()) => { g(); });\n' });
    expect(compare(root, emptyPayload('pd.ts')).diffs).toEqual([
      'pd.ts:1 run(): no METHOD (2 calls oracle only)',
    ]);
  });

  it.each(['on(() => f())', '{ k() { f(); }, j: on() }'])(
    'a function in a parameter default owns its calls, as one in a body does: %s',
    (value) => {
      const root = workspace({ 'pc.ts': `function g(a = ${value}) {}\n` });
      const s = compare(root, emptyPayload('pc.ts'));
      expect(s.diffs).toEqual(['pc.ts:1 g: no METHOD (1 calls oracle only)']);
      expect(s.callGaps).toEqual({ 'under a function with no METHOD': 1 });
    },
  );

  // a = g() is a call of the module; h() is in an inline function there.
  it.each(['export const C = class {', 'export class C {'])(
    "the calls in a module-level class's fields are the module's: %s",
    (head) => {
      const source = [head, '  a = g();', '  x = [() => h()];', '};', ''].join('\n');
      const root = workspace({ 'ce.ts': source });
      const s = compare(root, emptyPayload('ce.ts'));
      expect(s.diffs).toEqual([]);
      expect(s.callGaps).toEqual({ 'in an inline function at module level': 1 });
    },
  );
});

// ── Loop 13 decision 617 (sprint 13S): a class expression outside every function is walked, wherever it stands, so
// each of its members the graph names (an identifier, a private name, a constructor) is owed a METHOD, and
// so is each function its fields hold. With an empty graph each is a diff at its line. ──

/** What an empty graph of the one file `source` lacks. */
const lacking = (source) => compare(workspace({ 'm.ts': source }), emptyPayload('m.ts'));

describe('a module-level class expression owes a METHOD for each member (loop 13 decision 617)', () => {
  it('each kind of member; one with a computed or string name is counted', () => {
    const s = lacking(
      [
        'const K = class {',
        '  constructor() { a(); }',
        '  m() { a(); }',
        '  #p() { a(); }',
        '  get g() { return a(); }',
        '  static s() { a(); }',
        '  h = () => { a(); };',
        '  [k]() { a(); }',
        "  'x y'() { a(); }",
        '  7() { a(); }',
        '  o(): void;',
        '};',
        '',
      ].join('\n'),
    );
    expect(s.diffs).toEqual([
      'm.ts:2 constructor: no METHOD (1 calls oracle only)',
      'm.ts:3 m: no METHOD (1 calls oracle only)',
      'm.ts:4 #p: no METHOD (1 calls oracle only)',
      'm.ts:5 g: no METHOD (1 calls oracle only)',
      'm.ts:6 s: no METHOD (1 calls oracle only)',
      'm.ts:7 h: no METHOD (1 calls oracle only)',
    ]);
    expect(s.callGaps).toEqual({ 'a class member with no METHOD': 3 });
  });

  it.each([
    ['stored on a path', 'X.prototype.Y = class { m() { a(); } };'],
    ['an argument', 'use(class { m() { a(); } });'],
    ['the default export', 'export default class { m() { a(); } }'],
    ['the default export in parentheses', 'export default (class { m() { a(); } });'],
    ['in a block', 'if (q) { use(class { m() { a(); } }); }'],
    ['in an inline function', 'const x = [() => class { m() { a(); } }];'],
    ['in the field of a class', 'class D { static I = class { m() { a(); } }; }'],
    ['in the field of a class expression', 'const D = class { I = class { m() { a(); } }; };'],
    ['in a static block', 'class D { static { use(class { m() { a(); } }); } }'],
  ])('%s: %s', (_title, source) => {
    const s = lacking(`${source}\n`);
    expect(s.diffs).toEqual(['m.ts:1 m: no METHOD (1 calls oracle only)']);
    expect(s.callGaps).toEqual({});
  });

  // No step walks a class declared in a block of the module, so nothing in one is owed.
  it('one in a class declared in a block is counted', () => {
    const s = lacking('if (q) { class D { static I = class { m() { a(); } }; } }\n');
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({ 'a class member with no METHOD': 1 });
  });

  it('one in a statement with syntax errors is counted there, as a function is', () => {
    const root = workspace({ 'm.ts': 'use(class { m() { a(); } }, 1);\n' });
    const p = emptyPayload('m.ts');
    const u = at('m.ts')('u', 'UNKNOWN', { reason: 'syntax-error', range: '1:28-1:29' });
    const s = compare(root, { nodes: [...p.nodes, u], edges: [] });
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({ 'in a statement with syntax errors': 1 });
  });
});

describe('sabotage survivors: the syntax-error rule is scoped to the owner statement and file', () => {
  it('an UNKNOWN elsewhere in the same statement excuses the owner, with all of its calls', () => {
    // Columns: `1` is 1:43-1:44, outside run (1:19-1:37) but inside the statement.
    const root = workspace({ 'u.ts': 'export const t = { run() { g(); h(); }, y: 1 };\n' });
    const u = at('u.ts');
    const p = emptyPayload('u.ts');
    const s = compare(root, {
      nodes: [...p.nodes, u('u', 'UNKNOWN', { reason: 'syntax-error', range: '1:43-1:44' })],
      edges: [],
    });
    expect(s.diffs).toEqual([]);
    expect(s.callGaps).toEqual({ 'in a statement with syntax errors': 2 });
  });

  it("an UNKNOWN in another file does not excuse this file's owner", () => {
    const root = workspace({ 'a.ts': OBJ, 'b.ts': OBJ });
    const b = at('b.ts');
    const s = compare(root, {
      nodes: [
        ...emptyPayload('a.ts').nodes,
        ...emptyPayload('b.ts').nodes,
        b('u', 'UNKNOWN', { reason: 'syntax-error', range: '4:6-4:7' }),
      ],
      edges: [],
    });
    expect(s.diffs).toEqual(['a.ts:2 run: no METHOD (1 calls oracle only)']);
    expect(s.callGaps).toEqual({ 'in a statement with syntax errors': 1 });
  });

  it('in a function body, an UNKNOWN in a sibling statement does not excuse the owner', () => {
    const source = [
      'export function f() {',
      '  with (f) {',
      '  }',
      '  const t = {',
      '    run() {',
      '      g();',
      '    },',
      '  };',
      '  let y = 1;',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 's.ts': source });
    const s = at('s.ts');
    const p = emptyPayload('s.ts');
    const out = compare(root, {
      nodes: [
        ...p.nodes,
        s('mf', 'METHOD', { name: 'f', range: '1:0-10:1' }),
        s('u', 'UNKNOWN', { reason: 'syntax-error', range: '9:10-9:11' }),
      ],
      edges: [],
    });
    expect(out.diffs).toEqual(['s.ts:5 run: no METHOD (1 calls oracle only)']);
    expect(out.callGaps).toEqual({});
  });
});

// ── A2b (decision 417): a returned function, a class field's function, a JSX attribute's function
// and an assigned function are owners of their own, named `$return`, the field, the attribute and
// the assigned path's last segment. With no METHOD in the graph, each is a diff at its line, its
// calls oracle only; before A2b they were the enclosing owner's calls, or (at module level) counted
// under a shape and never a diff. ──

describe('returned, class-field, JSX attribute and assigned functions are owners (A2b, decision 417)', () => {
  it('a module-level class field arrow, an assigned arrow and a field object member with no METHOD are diffs', () => {
    const source = [
      'export class C {',
      '  h = () => { r(); };',
      '  all = { db: () => { s(); } };',
      '}',
      'w.onload = () => { t(); };',
      '',
    ].join('\n');
    const root = workspace({ 'f.ts': source });
    expect(compare(root, emptyPayload('f.ts')).diffs).toEqual([
      'f.ts:2 h: no METHOD (1 calls oracle only)',
      'f.ts:3 db: no METHOD (1 calls oracle only)',
      'f.ts:5 onload: no METHOD (1 calls oracle only)',
    ]);
  });

  it('a JSX attribute arrow in a module-level const with no METHOD is a diff named by the attribute', () => {
    const root = workspace({ 'v.tsx': 'export const el = <a onClick={() => { nav(); }} />;\n' });
    expect(compare(root, emptyPayload('v.tsx')).diffs).toEqual([
      'v.tsx:1 onClick: no METHOD (1 calls oracle only)',
    ]);
  });

  it("a returned arrow is its own owner: its call is not the returner's, and with no METHOD it is a diff", () => {
    const source = [
      'export function mk() {',
      '  with (mk) {',
      '  }',
      '  return () => { r(); };',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'k.ts': source });
    const s = at('k.ts');
    const p = emptyPayload('k.ts');
    const out = compare(root, {
      nodes: [...p.nodes, s('mk', 'METHOD', { name: 'mk', range: '1:0-5:1' })],
      edges: [],
    });
    expect(out.diffs).toEqual(['k.ts:4 $return: no METHOD (1 calls oracle only)']);
  });
});

// ── Review round one (A2b, decision 417): with their METHODs present, the returned, class-field,
// field-object-member, assigned and JSX attribute functions are compared as owners of their
// own, and a correct graph is zero diff. Payloads written by hand from the sources below; every body
// is one block statement holding one call: METHOD -next-> STATEMENT -next-> METHOD_RETURN, the
// STATEMENT HAS_CALL its CALL, the CALL IN_SCOPE the METHOD. mk holds a `with`, so neither side gives
// it a tier (as payloadOfMkCb's mk). Ranges: p.ts line 2 h's arrow 2:6-2:20 (r(); 2:14-2:18, CALL
// 2:14-2:17); line 3 db's 3:14-3:28 (s(); 3:22-3:26, CALL 3:22-3:25); line 5 onload's 5:11-5:25 (t();
// 5:19-5:23, CALL 5:19-5:22); mk 6:0-10:1; line 9 the returned arrow 9:9-9:23 (u(); 9:17-9:21, CALL
// 9:17-9:20); v.tsx line 1 onClick's 1:30-1:46 (nav(); 1:38-1:44, CALL 1:38-1:43). ──

const A2B = [
  'export class C {',
  '  h = () => { r(); };',
  '  all = { db: () => { s(); } };',
  '}',
  'w.onload = () => { t(); };',
  'export function mk() {',
  '  with (mk) {',
  '  }',
  '  return () => { u(); };',
  '}',
  '',
].join('\n');
const A2B_TSX = 'export const el = <a onClick={() => { nav(); }} />;\n';

/** One owner's METHOD, tier and call, by hand; `tier: false` leaves its tier out. */
function blockOwner(file, key, { name, range, stmt, call, tier = true, hasCall = true }) {
  const n = at(file);
  return {
    nodes: [
      n(`m${key}`, 'METHOD', { name, range }),
      n(`c${key}`, 'CALL', { range: call }),
      ...(tier
        ? [
            n(`r${key}`, 'METHOD_RETURN', { range }),
            n(`s${key}`, 'STATEMENT', { statement_type: 'expression', range: stmt }),
          ]
        : []),
    ],
    edges: [
      edge(`c${key}`, 'IN_SCOPE', `m${key}`),
      ...(tier
        ? [
            edge(`m${key}`, 'CONTAINS', `r${key}`),
            edge(`m${key}`, 'CONTAINS', `s${key}`),
            edge(`m${key}`, 'CFG', `s${key}`, { kind: 'next' }),
            edge(`s${key}`, 'CFG', `r${key}`, { kind: 'next' }),
            ...(hasCall ? [edge(`s${key}`, 'HAS_CALL', `c${key}`)] : []),
          ]
        : []),
    ],
  };
}

function payloadOfA2b({ dbTier = true, returnHasCall = true } = {}) {
  const parts = [
    blockOwner('p.ts', 'h', { name: 'h', range: '2:6-2:20', stmt: '2:14-2:18', call: '2:14-2:17' }),
    blockOwner('p.ts', 'db', {
      name: 'db',
      range: '3:14-3:28',
      stmt: '3:22-3:26',
      call: '3:22-3:25',
      tier: dbTier,
    }),
    blockOwner('p.ts', 'on', {
      name: 'onload',
      range: '5:11-5:25',
      stmt: '5:19-5:23',
      call: '5:19-5:22',
    }),
    blockOwner('p.ts', 'ret', {
      name: '$return',
      range: '9:9-9:23',
      stmt: '9:17-9:21',
      call: '9:17-9:20',
      hasCall: returnHasCall,
    }),
    blockOwner('v.tsx', 'jsx', {
      name: 'onClick',
      range: '1:30-1:46',
      stmt: '1:38-1:44',
      call: '1:38-1:43',
    }),
  ];
  return {
    nodes: [
      ...emptyPayload('p.ts').nodes,
      { id: 'file:v.tsx', type: 'FILE', data: { path: 'v.tsx', language: 'tsx' } },
      at('p.ts')('mmk', 'METHOD', { name: 'mk', range: '6:0-10:1' }),
      ...parts.flatMap((p) => p.nodes),
    ],
    edges: parts.flatMap((p) => p.edges),
  };
}

describe('A2b owners with their METHODs are compared (decision 417, review round one)', () => {
  it('h, all.db, onload, $return and onClick, each with its tier and call: zero diff', () => {
    const root = workspace({ 'p.ts': A2B, 'v.tsx': A2B_TSX });
    const s = compare(root, payloadOfA2b());
    expect(s).toMatchObject({ methods: 6, compared: 5, zeroDiff: 5, noTierBoth: 1, diffs: [] });
    expect(s.calls).toEqual({ graph: 5, oracle: 5 });
    expect(s.callGaps).toEqual({});
  });

  it("a field object member's missing tier and a returned function's missing HAS_CALL are diffs at those owners", () => {
    const root = workspace({ 'p.ts': A2B, 'v.tsx': A2B_TSX });
    const s = compare(root, payloadOfA2b({ dbTier: false, returnHasCall: false }));
    expect(s.diffs).toEqual([
      'p.ts:3 db: no tier, the oracle one',
      'p.ts:9 $return: HAS_CALL (0 graph only, 1 oracle only)',
    ]);
  });
});

// ── Sabotage survivors (BMO-238, sprint 10C): post-implementation tests, written after PR 110's A2b
// code, for the oracle's decision 417 ownership. The oracle owns a function exactly when the
// extractor gives it a METHOD (decision 417, "tools/ts-tier-oracle.mjs owns these functions as the
// extractor does"), so each case pins a rule of decision 417's contract text: a returned function
// goes through parentheses and both ANSWER arms of `?:`, and a `return` inside an inline function
// that is no METHOD (an array element, a curried arrow in one, a `let` arrow, a computed-key object
// method) belongs to that function; a return inside a callback is the callback's own `$return`;
// a JSX attribute's function and a class field's are read through parentheses (and `as` and
// `satisfies` for a field or an assignment, decision 415's wrappers as PR 110's extractor tests
// read them); a class field's function is a METHOD only in a class the extractor walks (a top-level
// one: a class in a function keeps its fields as decision 399's gap row); an assignment is `=` (the
// extractor's `path = ...`; `??=` is no assignment slot) to a path of plain names, `this` included
// (decision 416's "plain" excludes `#` names; a computed or call segment is no name). Every payload
// is empty, so each owner's calls show as its `no METHOD` diff (a module-level owner) or under a
// callGaps shape (decision 399's classification). Expected values derived by hand. ──

describe('sabotage survivors: the oracle owns what decision 417 makes a METHOD, and nothing else (BMO-238)', () => {
  it("a returned `?:`'s two answer arms are owners; a function in its condition is the returner's", () => {
    const source = [
      'export function g(c) {',
      '  return (() => { r(); }) ? () => { s(); } : () => { t(); };',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'p1.ts': source });
    const out = compare(root, emptyPayload('p1.ts'));
    expect(out.diffs).toEqual(['p1.ts:1 g: no METHOD (1 calls oracle only)']);
    expect(out.callGaps).toEqual({ 'under a function with no METHOD': 2 });
  });

  it("a return inside an inline function that is no METHOD is that function's: all four calls stay g's", () => {
    const source = [
      'export function g(k) {',
      '  const xs = [() => { return () => { r(); }; }];',
      '  const fs = [(a) => (b) => { s(); }];',
      '  let mk = () => { return () => { t(); }; };',
      '  const o = { [k]() { return () => { u(); }; } };',
      '  return [xs, fs, mk, o];',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'p2.ts': source });
    const out = compare(root, emptyPayload('p2.ts'));
    expect(out.diffs).toEqual(['p2.ts:1 g: no METHOD (4 calls oracle only)']);
    expect(out.callGaps).toEqual({});
  });

  it("a return inside a callback is the callback's own $return, not the callback's call", () => {
    const root = workspace({ 'p3.ts': 'xs.map((x) => { return () => { r(); }; });\n' });
    const out = compare(root, emptyPayload('p3.ts'));
    expect(out.diffs).toEqual(['p3.ts:1 map(): no METHOD (0 calls oracle only)']);
    expect(out.callGaps).toEqual({ 'under a function with no METHOD': 1 });
  });

  it("a JSX attribute's parenthesised arrow is an owner named by the attribute", () => {
    const root = workspace({ 'p4.tsx': 'export const el = <a onClick={(() => { nav(); })} />;\n' });
    const out = compare(root, emptyPayload('p4.tsx'));
    expect(out.diffs).toEqual(['p4.tsx:1 onClick: no METHOD (1 calls oracle only)']);
    expect(out.callGaps).toEqual({});
  });

  // Loop 13 decision 591: so is the one of a class in a function, counted here with the call it holds, for
  // make has no METHOD.
  it("a `#` field's function and an `as` or `satisfies` field's are owners, and a field's in a function's class", () => {
    const source = [
      'export class C {',
      '  #h = () => { r(); };',
      '  k = (() => { s(); }) as Handler;',
      '  v = (() => { t(); }) satisfies Handler;',
      '}',
      'export function make() {',
      '  class Local {',
      '    h = () => { u(); };',
      '  }',
      '  return Local;',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'p5.ts': source });
    const out = compare(root, emptyPayload('p5.ts'));
    expect(out.diffs).toEqual([
      'p5.ts:2 #h: no METHOD (1 calls oracle only)',
      'p5.ts:3 k: no METHOD (1 calls oracle only)',
      'p5.ts:4 v: no METHOD (1 calls oracle only)',
      'p5.ts:6 make: no METHOD (0 calls oracle only)',
    ]);
    expect(out.callGaps).toEqual({ 'under a function with no METHOD': 1 });
  });

  // Loop 13 decision 591 stops at functions: the walker reads no class in a module-level block.
  it("a field's function of a class in a module-level block is no owner: its call is an inline function's", () => {
    const source = '{\n  class D {\n    h = () => { s(); };\n  }\n}\n';
    const root = workspace({ 'p6.ts': source });
    const out = compare(root, emptyPayload('p6.ts'));
    expect(out.diffs).toEqual([]);
    expect(out.callGaps).toEqual({ 'in an inline function at module level': 1 });
  });

  // Loop 13 decision 589 (sprint 13N): this.#p is one too, as controller decision 514 made it a METHOD (its
  // x() was m's), and so is a string key that spells a name (`w['on']`); `w['a b']` is not.
  it("this.cb, this.#p, w['on'] and an `as` value are assigned owners; `??=`, w['a b'], el[k].on and get().cb are not", () => {
    const source = [
      'export function setup(el, k) {',
      '  this.cb = () => { r(); };',
      '  w.a ??= () => { s(); };',
      '  el[k].on = () => { t(); };',
      '  get().cb = () => { u(); };',
      '  w.p = (() => { v(); }) as Handler;',
      "  w['on'] = () => { y(); };",
      "  w['a b'] = () => { z(); };",
      '}',
      'export class K {',
      '  #p: unknown;',
      '  m() {',
      '    this.#p = () => { x(); };',
      '  }',
      '}',
      '',
    ].join('\n');
    const root = workspace({ 'p6.ts': source });
    const out = compare(root, emptyPayload('p6.ts'));
    // setup's own calls: s(), t(), get(), u() and z(); cb's, p's and on's are under it, #p's x() under m.
    expect(out.diffs).toEqual(['p6.ts:1 setup: no METHOD (5 calls oracle only)']);
    expect(out.callGaps).toEqual({ 'under a function with no METHOD': 4 });
  });
});

// ── Loop 13 decision 589 (sprint 13N): the JavaScript mode. Payloads written by hand from the sources, by
// the rules above; every function f has one straight path, METHOD -next-> ... -next-> METHOD_RETURN. ──

const JS = { javascript: true };

/**
 * f over `file`: `range`, its tier nodes in order as [id, label, range, data] and its CALLs as [id, callee
 * name, range, holder]; a CALL with no holder is IN_SCOPE f and held by no statement.
 */
function straight(file, range, tier, calls = []) {
  const n = at(file);
  const path = ['m', ...tier.map(([id]) => id), 'mr'];
  return {
    nodes: [
      { id: `file:${file}`, type: 'FILE', data: { path: file, language: 'javascript' } },
      n('m', 'METHOD', { name: 'f', range }),
      n('mr', 'METHOD_RETURN', { range }),
      ...tier.map(([id, label, where, data]) => n(id, label, { range: where, ...data })),
      ...calls.map(([id, name, where]) => n(id, 'CALL', { callee_name: name, range: where })),
    ],
    edges: [
      ...path.slice(1).map((id) => edge('m', 'CONTAINS', id)),
      ...path.slice(1).map((id, i) => edge(path[i], 'CFG', id, { kind: 'next' })),
      ...calls.map(([id]) => edge(id, 'IN_SCOPE', 'm')),
      ...calls.flatMap(([id, , , holder]) => (holder ? [edge(holder, 'HAS_CALL', id)] : [])),
    ],
  };
}
const EXPRESSION = { statement_type: 'expression' };

describe('the JavaScript mode (loop 13 decision 589)', () => {
  it.each([['a.js'], ['a.mjs'], ['a.cjs'], ['a.jsx']])(
    '%s is compared with --javascript and only then',
    (file) => {
      const root = workspace({ [file]: 'function f(x) {\n  g(x);\n}\n' });
      const p = straight(
        file,
        '1:0-3:1',
        [['s', 'STATEMENT', '2:2-2:7', EXPRESSION]],
        [['c', 'g', '2:2-2:6', 's']],
      );
      const s = compare(root, p, JS);
      expect(s).toMatchObject({ files: 1, methods: 1, compared: 1, zeroDiff: 1, diffs: [] });
      expect(summaryLines(root, s)[1]).toBe(
        'METHODs: 1 JavaScript; 1 compared, 1 at zero diff; 0 with no tier by both; 0 with no body',
      );
      expect(compare(root, p)).toMatchObject({ files: 0, methods: 0, compared: 0 });
      const lost = { ...p, edges: p.edges.filter((e) => e.type !== 'HAS_CALL') };
      expect(Object.keys(compare(root, lost, JS).constructs)).toEqual([
        'HAS_CALL oracle only expression',
      ]);
    },
  );

  it('a TS file is not compared with --javascript', () => {
    expect(compare(workspace({ 'a.ts': F }), payloadOfF(), JS)).toMatchObject({
      files: 0,
      methods: 0,
    });
  });

  it.each([
    ['return x as y;'],
    ['x satisfies y;'],
    ['x!;'],
    ['let y: T;'],
    ['enum E {}'],
    ['interface I {}'],
    ['type T = x;'],
  ])('`%s` in a JavaScript body is a parse error: no tier by the oracle', (code) => {
    const root = workspace({ 'a.js': `function f(x) {\n  ${code}\n}\n` });
    const range = `2:2-2:${2 + code.length}`;
    const p = straight('a.js', '1:0-3:1', [['s', 'STATEMENT', range, EXPRESSION]]);
    expect(compare(root, p, JS).diffs).toEqual(['a.js:1 f: a tier, the oracle none (parse error)']);
    const none = {
      ...p,
      nodes: p.nodes.filter((n) => ['m', 'file:a.js'].includes(n.id)),
      edges: [],
    };
    expect(compare(root, none, JS)).toMatchObject({ noTierBoth: 1, diffs: [] });
  });
});

const importOf = (file, range = '1:0-3:1', line = 2) =>
  straight(file, range, [['i', 'IMPORT', `${line}:2-${line}:17`, {}]]);
const callOf = (file, range = '1:0-3:1', line = 2) =>
  straight(
    file,
    range,
    [['s', 'STATEMENT', `${line}:2-${line}:17`, EXPRESSION]],
    [['c', 'require', `${line}:2-${line}:16`, 's']],
  );

describe("the JavaScript mode: `require('m');` is an IMPORT (decision 338's F3)", () => {
  it('in a CommonJS file the IMPORT is the statement, with no CALL; a CALL there is a diff', () => {
    const root = workspace({ 'a.js': "function f() {\n  require('./a');\n}\n" });
    expect(compare(root, importOf('a.js'), JS)).toMatchObject({ zeroDiff: 1, diffs: [] });
    const s = compare(root, callOf('a.js'), JS);
    expect(s.zeroDiff).toBe(0);
    expect(s.diffs).toContain('a.js:1 f: CALL (1 graph only, 0 oracle only)');
  });

  it('one that is a part of its statement is an IMPORT too (issue 126): the statement has no CALL', () => {
    const root = workspace({ 'a.js': "function f() {\n  const a = require('./a');\n}\n" });
    const tier = [['s', 'STATEMENT', '2:2-2:27', { statement_type: 'variable' }]];
    expect(compare(root, straight('a.js', '1:0-3:1', tier), JS)).toMatchObject({
      zeroDiff: 1,
      diffs: [],
    });
    const called = straight('a.js', '1:0-3:1', tier, [['c', 'require', '2:12-2:26', 's']]);
    expect(compare(root, called, JS).diffs).toContain(
      'a.js:1 f: CALL (1 graph only, 0 oracle only)',
    );
  });

  // Decision 338: a module-level const made by a named import of createRequire is `require` too.
  it("in an ES module it is one when createRequire made the file's require", () => {
    const root = workspace({
      'a.mjs':
        "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nfunction f() {\n  require('./a');\n}\n",
    });
    expect(compare(root, importOf('a.mjs', '3:0-5:1', 4), JS)).toMatchObject({
      zeroDiff: 1,
      diffs: [],
    });
  });

  // Loop 13 decision 628: that const may be one of several declarators, and the callee in parentheses.
  it.each([
    ['const b = 1, require = createRequire(import.meta.url);', "require('./a')"],
    ['const require = createRequire(import.meta.url);', "(require)('./a')"],
  ])('and so with %s %s', (made, call) => {
    const head = `import { createRequire } from 'node:module';\n${made}\n`;
    const root = workspace({ 'a.mjs': `${head}function f() {\n  ${call};\n}\n` });
    const tier = [['i', 'IMPORT', `4:2-4:${3 + call.length}`, {}]];
    expect(compare(root, straight('a.mjs', '3:0-5:1', tier), JS)).toMatchObject({
      zeroDiff: 1,
      diffs: [],
    });
  });

  it.each([
    ['an ES module', "import './x.js';\nfunction f() {\n  require('./a');\n}\n", '2:0-4:1', 3],
    ['a parameter named require', "function f(require) {\n  require('./a');\n}\n", '1:0-3:1', 2],
  ])('with %s it is a call', (_title, source, range, line) => {
    const root = workspace({ 'a.js': source });
    expect(compare(root, callOf('a.js', range, line), JS)).toMatchObject({
      zeroDiff: 1,
      diffs: [],
    });
  });
});

// Decision 338: what is no require name, and what is no require call, is an ordinary call in a statement.
describe('the JavaScript mode: a call that is no `require(..)` form stays a CALL', () => {
  const MAKER = "import { createRequire } from 'node:module';\n";
  it.each([
    [
      'a const some other function made',
      "import { make } from './m.js';\nconst r = make(1);\n",
      'r',
      "r('./a')",
    ],
    ['a let createRequire made', `${MAKER}let r = createRequire(u);\n`, 'r', "r('./a')"],
    ['an optional call', '\n\n', 'require', "require?.('./a')"],
    ['two arguments', '\n\n', 'require', "require('./a', b)"],
    ['a name as its argument', '\n\n', 'require', 'require(b)'],
  ])('%s', (_title, head, name, call) => {
    const root = workspace({ 'a.js': `${head}function f(b) {\n  ${call};\n}\n` });
    const end = 2 + call.length;
    const p = straight(
      'a.js',
      '3:0-5:1',
      [['s', 'STATEMENT', `4:2-4:${end + 1}`, EXPRESSION]],
      [['c', name, `4:2-4:${end}`, 's']],
    );
    expect(compare(root, p, JS)).toMatchObject({ zeroDiff: 1, diffs: [] });
  });
});

/** A function f that holds the one statement `call;`: its source, and its graph with or without that CALL of g. */
function calling(file, call) {
  const range = `2:2-2:${2 + call.length}`;
  const s = ['s', 'STATEMENT', `2:2-2:${3 + call.length}`, EXPRESSION];
  const graph = (calls) => {
    const p = straight(file, '1:0-3:1', [s], calls);
    p.nodes[0].data.language = file === 'a.js' ? 'javascript' : 'typescript';
    return p;
  };
  return {
    source: `function f(b) {\n  ${call};\n}\n`,
    linked: graph([['c', 'g', range, 's']]),
    silent: graph([]),
  };
}

// ECMA-262 13.2.9.2: `(g)()` calls g. A callee that chooses, and an indirect eval, name no function.
describe('a callee in parentheses (loop 13 decision 628)', () => {
  it.each([
    ['a.js', '(g)(b)'],
    ['a.js', '(o.g)(b)'],
    ['a.js', '((g))(b)'],
    ['a.js', '(0, o.g)(b)'],
    ['a.js', '(g)`x`'],
    ['a.js', 'new (g)(b)'],
    ['a.ts', '(g as any)(b)'],
    ['a.ts', '(<any>g)(b)'],
    ['a.ts', '(g!)(b)'],
    ['a.ts', '(g satisfies any)(b)'],
    ['a.ts', '(g<string>)(b)'],
    ['a.ts', '(0, o.g as any)(b)'],
  ])('is a CALL, and none there is a diff: %s %s', (file, call) => {
    const { source, linked, silent } = calling(file, call);
    const root = workspace({ [file]: source });
    const mode = file === 'a.js' ? JS : {};
    expect(compare(root, linked, mode)).toMatchObject({ zeroDiff: 1, diffs: [] });
    const { diffs } = compare(root, silent, mode);
    expect(diffs).toContain(`${file}:1 f: CALL (0 graph only, 1 oracle only)`);
  });

  it.each(['(0, eval)(b)', '(b ? g : h)(b)', '(g || h)(b)', '(o[b])(b)'])('is none: %s', (call) => {
    const { source, silent } = calling('a.js', call);
    const root = workspace({ 'a.js': source });
    expect(compare(root, silent, JS)).toMatchObject({ zeroDiff: 1, diffs: [] });
  });
});

// ECMA-262 14.3.1.2: each declarator is what it is in a statement of its own.
describe('several declarators in one statement (loop 13 decision 628)', () => {
  it.each([
    ['a function', 'const n = b(), g = () => a();\nfunction f() {}\n', '2:0-2:16'],
    [
      'one that returns a function',
      'const g = () => () => a(), n = 1;\nfunction f() {}\n',
      '2:0-2:16',
    ],
  ])('%s with no METHOD is a diff', (_what, source, range) => {
    const root = workspace({ 'a.js': source });
    const { diffs } = compare(root, straight('a.js', range, []), JS);
    expect(diffs).toContainEqual(
      expect.stringMatching(/^a\.js:1 g: no METHOD \(\d calls? oracle only\)$/),
    );
  });

  it('a call in its value is the function`s around it, and one in its function that one`s', () => {
    const source = 'function f() {\n  const n = b(), g = () => { using r = a(); };\n}\n';
    const root = workspace({ 'a.js': source });
    const p = straight(
      'a.js',
      '1:0-3:1',
      [['s', 'STATEMENT', '2:2-2:46', { statement_type: 'variable', closures: ['2:21-2:45'] }]],
      [['c', 'b', '2:12-2:15', 's']],
    );
    const n = at('a.js');
    p.nodes.push(
      n('g', 'METHOD', { name: 'g', range: '2:21-2:45' }),
      n('d', 'CALL', { callee_name: 'a', range: '2:39-2:42' }),
    );
    p.edges.push(edge('d', 'IN_SCOPE', 'g'));
    expect(compare(root, p, JS)).toMatchObject({ compared: 1, zeroDiff: 1, diffs: [] });
  });
});

describe('the JavaScript mode: `using` (loop 13 decision 589)', () => {
  const NESTED_USING = 'function f() {\n  const g = () => { using r = o(); };\n}\n';
  const tier = [
    ['s', 'STATEMENT', '2:2-2:37', { statement_type: 'variable', closures: ['2:12-2:36'] }],
  ];

  it("a nested function's using leaves the outer function its tier; its own gives none", () => {
    const root = workspace({
      'a.js': NESTED_USING,
      'b.js': 'function f() {\n  using r = o();\n}\n',
    });
    const a = straight('a.js', '1:0-3:1', tier);
    const g = at('a.js');
    a.nodes.push(
      g('g', 'METHOD', { name: 'g', range: '2:12-2:36' }),
      g('c', 'CALL', { callee_name: 'o', range: '2:30-2:33' }),
    );
    a.edges.push(edge('c', 'IN_SCOPE', 'g'));
    expect(compare(root, a, JS)).toMatchObject({
      compared: 1,
      zeroDiff: 1,
      noTierBoth: 1,
      diffs: [],
    });
    const b = straight(
      'b.js',
      '1:0-3:1',
      [['s', 'STATEMENT', '2:2-2:16', { statement_type: 'variable' }]],
      [['c', 'o', '2:12-2:15', 's']],
    );
    expect(compare(root, b, JS).diffs).toEqual([
      expect.stringMatching(/^b\.js:1 f: a tier, the oracle none \(/),
    ]);
  });

  // The typescript grammar has no `using`: it reads the nested one as damage, and f's body holds it.
  it('in TypeScript a nested using refuses the outer function too', () => {
    const root = workspace({ 'a.ts': NESTED_USING });
    const g = at('a.ts');
    const p = {
      nodes: [
        { id: 'file:a.ts', type: 'FILE', data: { path: 'a.ts', language: 'typescript' } },
        g('m', 'METHOD', { name: 'f', range: '1:0-3:1' }),
        g('g', 'METHOD', { name: 'g', range: '2:12-2:36' }),
        g('c', 'CALL', { callee_name: 'o', range: '2:30-2:33' }),
      ],
      edges: [edge('c', 'IN_SCOPE', 'g')],
    };
    expect(compare(root, p)).toMatchObject({ compared: 0, noTierBoth: 2, diffs: [] });
  });
});

const awaitPayload = () =>
  straight(
    'a.js',
    '1:0-3:1',
    [['s', 'STATEMENT', '2:2-2:16', EXPRESSION]],
    [
      ['c', 'y', '2:2-2:15', 's'],
      ['p', 'await', '2:2-2:11', 's'],
    ],
  );

describe("the grammars' own differences are counted, never hidden (loop 13 decision 589)", () => {
  const TRAILING = 'function f() {\n  g() // why\n}\n';
  const TRAILING_SEMI = 'function f() {\n  g(); // why\n}\n';
  const RUNS_ON = 'function f() {\n  g() // why\n  h()\n}\n';
  const call = [['c', 'g', '2:2-2:5', 's']];

  it('a statement whose node ends after a trailing comment: no diff, one counted', () => {
    const root = workspace({ 'a.js': TRAILING });
    const p = straight('a.js', '1:0-3:1', [['s', 'STATEMENT', '2:2-2:12', EXPRESSION]], call);
    const s = compare(root, p, JS);
    expect([s.zeroDiff, s.diffs, s.trailingComments]).toEqual([1, [], 1]);
    expect(summaryLines(root, s)).toContain(
      'statements that end after a trailing comment (counted, not a diff): 1',
    );
  });

  // The if ends where its last statement does, so it runs on with it.
  it('an if runs on with the statement it ends with: two counted', () => {
    const root = workspace({ 'a.js': 'function f(a) {\n  if (a) g() // why\n  h()\n}\n' });
    const p = straight(
      'a.js',
      '1:0-4:1',
      [
        ['i', 'CONTROL_STRUCTURE', '2:2-2:19', { control_structure_type: 'IF' }],
        ['s', 'STATEMENT', '2:9-2:19', EXPRESSION],
        ['t', 'STATEMENT', '3:2-3:5', EXPRESSION],
      ],
      [
        ['c', 'g', '2:9-2:12', 's'],
        ['d', 'h', '3:2-3:5', 't'],
      ],
    );
    const edges = [
      ...p.edges.map((e) =>
        e.type === 'CFG' && e.source === 'i' ? { ...e, data: { kind: 'true' } } : e,
      ),
      edge('i', 'CFG', 't', { kind: 'false' }),
      edge('i', 'CDG', 's'),
    ];
    const s = compare(root, { ...p, edges }, JS);
    expect([s.zeroDiff, s.diffs, s.trailingComments]).toEqual([1, [], 2]);
  });

  it.each([
    ['an end past the comment, over code', 'function f() {\n  g() /* why */; h;\n}\n', '2:2-2:18'],
    ['an end past the comment, over the next statement', RUNS_ON, '2:2-3:5'],
    ['an end past the comment of a statement with a `;`', TRAILING_SEMI, '2:2-2:13'],
    ['an end short of the statement', TRAILING, '2:2-2:4'],
  ])('%s is a diff', (_title, source, range) => {
    const root = workspace({ 'a.js': source });
    const p = straight('a.js', '1:0-3:1', [['s', 'STATEMENT', range, EXPRESSION]], call);
    const s = compare(root, p, JS);
    expect([s.zeroDiff, s.trailingComments]).toEqual([0, 0]);
  });

  // `  await (x).y();` is the CALL of y alone, 2:2-2:15 (an await and the call it awaits are one CALL). The
  // CALL named await that the javascript grammar gives for `await (x)` was counted apart until sprint 13R
  // (BMO-255, loop 13 decision 591): it is a wrong node, so a diff like any other.
  it.each(['js', 'ts'])('a CALL of `await (e)` is a diff (.%s)', (extension) => {
    const file = `a.${extension}`;
    const root = workspace({ [file]: 'async function f() {\n  await (x).y();\n}\n' });
    const language = extension === 'js' ? 'javascript' : 'typescript';
    const p = JSON.parse(
      JSON.stringify(awaitPayload())
        .replaceAll('a.js', file)
        .replaceAll('"javascript"', `"${language}"`),
    );
    const s = compare(root, p, extension === 'js' ? JS : undefined);
    expect(s.zeroDiff).toBe(0);
    expect(s.diffs[0]).toBe(`${file}:1 f: CALL (1 graph only, 0 oracle only)`);
    expect(summaryLines(root, s).filter((l) => l.includes('BMO-255'))).toEqual([]);
  });

  it('with none, the summary has no line for it', () => {
    const root = workspace({ 'a.js': 'function f() {\n  g();\n}\n' });
    const p = straight('a.js', '1:0-3:1', [['s', 'STATEMENT', '2:2-2:6', EXPRESSION]], call);
    expect(
      summaryLines(root, compare(root, p, JS)).filter((l) => l.includes('trailing comment')),
    ).toEqual([]);
  });
});

describe('two readings the oracle had wrong in both languages (loop 13 decision 589)', () => {
  // Sprint 13P: a computed member name runs where the class stands, so its call is the class statement's.
  // Its closure is the class body (decision 326 Q4).
  it("a class statement holds its computed names' calls", () => {
    const source = 'function f() {\n  class A { [n()] = 1; }\n}\n';
    const root = workspace({ 'a.js': source, 'a.ts': source });
    const p = straight(
      'a.js',
      '1:0-3:1',
      [['s', 'STATEMENT', '2:2-2:24', { statement_type: 'class', closures: ['2:10-2:24'] }]],
      [['c', 'n', '2:13-2:16', 's']],
    );
    expect(compare(root, p, JS)).toMatchObject({ zeroDiff: 1, diffs: [] });
    const asTs = JSON.parse(
      JSON.stringify(p).replaceAll('a.js', 'a.ts').replaceAll('"javascript"', '"typescript"'),
    );
    expect(compare(root, asTs)).toMatchObject({ zeroDiff: 1, diffs: [] });
  });

  // The declaration of a classic for ends with its `;` (a lexical_declaration); an expression does not.
  it("a classic for's expression initialiser is its own range, without the `;`", () => {
    const source = 'function f(i) {\n  for (i = 0; ; ) {\n    return;\n  }\n}\n';
    const root = workspace({ 'a.js': source });
    const p = straight('a.js', '1:0-5:1', [
      ['s', 'STATEMENT', '2:7-2:12', EXPRESSION],
      ['l', 'CONTROL_STRUCTURE', '2:2-4:3', { control_structure_type: 'FOR' }],
      ['r', 'RETURN', '3:4-3:11', {}],
    ]);
    const edges = p.edges.map((e) =>
      e.type === 'CFG' && e.source === 'l' ? { ...e, data: { kind: 'true' } } : e,
    );
    expect(compare(root, { ...p, edges }, JS)).toMatchObject({ zeroDiff: 1, diffs: [] });
    const asTs = JSON.parse(
      JSON.stringify({ ...p, edges })
        .replaceAll('a.js', 'a.ts')
        .replaceAll('"javascript"', '"typescript"'),
    );
    expect(compare(workspace({ 'a.ts': source }), asTs)).toMatchObject({ zeroDiff: 1, diffs: [] });
  });
});

describe('the CLI in JavaScript mode', () => {
  it('--javascript goes before or after the root; a workspace with no JavaScript file is an error', () => {
    const root = workspace({ 'a.js': 'function f(x) {\n  g(x);\n}\n' });
    const good = join(root, 'good.json');
    writeFileSync(
      good,
      JSON.stringify(
        straight(
          'a.js',
          '1:0-3:1',
          [['s', 'STATEMENT', '2:2-2:7', EXPRESSION]],
          [['c', 'g', '2:2-2:6', 's']],
        ),
      ),
    );
    for (const args of [
      ['--javascript', root, '--payload', good],
      [root, '--payload', good, '--javascript'],
    ]) {
      const r = run(args);
      expect([r.status, lines(r.stdout).at(-1)]).toEqual([0, 'verdict: zero diff']);
    }
    const ts = join(root, 'ts.json');
    writeFileSync(ts, JSON.stringify(payloadOfF()));
    const none = run([root, '--javascript', '--payload', ts]);
    expect([none.status, none.stderr]).toEqual([
      2,
      `ts-tier-oracle: no JavaScript file examined under ${root}: nothing was compared\n`,
    ]);
    expect(run(['--javascript']).status).toBe(2);
  });

  // The wiring: ten METHODs: load, walk, walk's forEach(), later, K.m and K.#p (assigned in m), total,
  // risky, View and View.onClick. risky's `using` gives it no tier on both sides.
  it(
    'an indexed JavaScript workspace is at zero diff, `require`, sloppy loops and JSX included',
    { timeout: 120_000 },
    () => {
      const root = workspace({
        'm.cjs': [
          'function load(name) {',
          '  try {',
          "    require('./optional');",
          '  } catch {',
          '    return null;',
          '  }',
          "  const fs = require('node:fs');",
          '  return fs.readFileSync(name);',
          '}',
          'function walk(o, xs) {',
          '  for (var k in o) if (!k) continue;',
          '  outer: for (const x of xs) {',
          '    switch (kind(x)) {',
          "      case 'a': break outer;",
          '      default: use(x)',
          '    }',
          '  }',
          '  xs.forEach((x) => {',
          '    use(x);',
          '  });',
          '  return later();',
          '}',
          'async function later() {',
          '  for await (const x of source()) await use(x);',
          '}',
          'class K {',
          '  m() {',
          '    this.#p = () => use(1);',
          '  }',
          '  #p;',
          '}',
          'const total = (a, b) => a < b;',
          'function risky() {',
          '  using r = open();',
          '}',
          'module.exports = { load, walk, K, total, risky };',
          '',
        ].join('\n'),
        'view.jsx': [
          'export function View({ on }) {',
          '  if (on) return <b onClick={() => go()}>{String(on)}</b>;',
          '  return null;',
          '}',
          '',
        ].join('\n'),
      });
      const r = run([root, '--javascript']);
      const out = lines(r.stdout);
      expect([out.filter((l) => l.startsWith('diff ')), out.at(-1), r.status]).toEqual([
        [],
        'verdict: zero diff',
        0,
      ]);
      expect(out[1]).toBe(
        'METHODs: 10 JavaScript; 9 compared, 9 at zero diff; 1 with no tier by both; 0 with no body',
      );
      // load: readFileSync (its two requires are IMPORTs); walk: kind, use, forEach,
      // later; its callback: use; later: source, await use(x); #p: use; risky: open; View: String; onClick: go.
      expect(out).toContain('CALLs (per METHOD, nested included): graph 12, oracle 12');
    },
  );
});
