// Loop 14 sprint 14C (decision 657): how far a graph number can be trusted. Expected values: the doc comments of
// confidence.ts, hub.ts, centrality.ts and projection.ts, worked by hand from each table. Nothing is captured
// from a run. Each exclusion has a twin: the excluded shape, and the nearest one that counts.
// Decision 658: a call with no answer is a callee left out only when the workspace has the name it writes.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { centrality } from './centrality';
import { callersText, callsText, confidenceOf, withLow } from './confidence';
import { indexGraph, present } from './graph';
import { hubs } from './hub';
import { functionGraph } from './projection';
import {
  ANALYZE_DEFAULTS,
  type AnalyzeConfig,
  type CallerConfidence,
  type Finding,
  type RuleOutcome,
} from './types';

const fileOfRef = (ref: string): string => ref.split('#')[0] ?? '';
const siteOf = (site: string): string => (site.includes('#') ? site : `M:${site}`);

/**
 * One statement per line; `//` starts a comment. Every file named has its MODULE.
 * - `def <file>#<path> [<key>=<value>..]`: a METHOD named by the last part of the path, declared by its
 *   MODULE (`in=<ref>`: by that node), that DEFINES S:<ref>. Any other key is data: `params_count`,
 *   `signature`, `exported`, `inline`, `kind`. A value is read as JSON when it is JSON. `lost`: no location.
 * - `class <file>#<path> [..]`: a TYPE_DECL, the same way; `member <file>#<path> [..]`: a MEMBER.
 * - `call <site>[+<site>] <callee> [<key>=<value>..]`: a CALL with an IN_SCOPE edge to each site in order
 *   (`-`: none, in the file `at=<file>`), its `receiver_text` what stands before the callee's last dot.
 *   `to=<ref>[@<status>][,..]`: a CALLS edge to each S:<ref> (`resolved` by default, `<ref>@`: no status).
 *   The callee `-`: no name.
 * - `use <site> <ref>[@<status>]`: a REFERENCES edge.
 */
function graph(table: string): GraphPayload {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const modules = new Set<string>();
  const moduleOf = (file: string): string => {
    if (!modules.has(file)) {
      modules.add(file);
      nodes.push({ id: `M:${file}`, type: 'MODULE', data: { file, range: '1:0-999:0' } });
    }
    return `M:${file}`;
  };
  const link = (source: string, type: string, spec: string): void => {
    const [ref = '', status = 'resolved'] = spec.split('@');
    edges.push({
      source,
      type,
      target: `S:${ref}`,
      ...(status === '' ? {} : { data: { status, line: edges.length, column: 0 } }),
    });
  };
  for (const [serial, raw] of table.split('\n').entries()) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (line === '') continue;
    const [verb = '', first = '', ...rest] = line.split(/\s+/);
    const range = `${serial + 1}:0-${serial + 1}:9`;
    const data: Record<string, unknown> = {};
    for (const pair of rest.filter((part) => part.includes('='))) {
      const [key = '', value = ''] = pair.split(/=(.*)/s);
      data[key] = /^(?:\d+|true|false)$/.test(value) ? JSON.parse(value) : value;
    }
    if (verb === 'def' || verb === 'class' || verb === 'member') {
      const { in: owner, ...own } = data;
      const file = fileOfRef(first);
      nodes.push({
        id: first,
        type: verb === 'def' ? 'METHOD' : verb === 'class' ? 'TYPE_DECL' : 'MEMBER',
        name:
          first
            .slice(first.indexOf('#') + 1)
            .split('.')
            .at(-1) ?? '',
        data: { file, ...(rest.includes('lost') ? {} : { range }), ...own },
      });
      edges.push({
        source: typeof owner === 'string' ? owner : moduleOf(file),
        type: 'DECLARES',
        target: first,
      });
      edges.push({ source: first, type: 'DEFINES', target: `S:${first}` });
      moduleOf(file);
    } else if (verb === 'call') {
      const { to, at, ...own } = data;
      const callee = rest[0] ?? '-';
      const dot = callee.lastIndexOf('.');
      const id = `call${serial}`;
      nodes.push({
        id,
        type: 'CALL',
        data: {
          file: typeof at === 'string' ? at : fileOfRef(first.split('+')[0] ?? ''),
          range,
          ...(callee === '-' ? {} : { callee_name: callee }),
          ...(dot === -1 ? {} : { receiver_text: callee.slice(0, dot) }),
          ...own,
        },
      });
      if (first !== '-') {
        for (const site of first.split('+')) {
          moduleOf(fileOfRef(site));
          edges.push({ source: id, type: 'IN_SCOPE', target: siteOf(site) });
        }
      }
      if (typeof to === 'string') for (const spec of to.split(',')) link(id, 'CALLS', spec);
    } else if (verb === 'use') {
      moduleOf(fileOfRef(first));
      link(siteOf(first), 'REFERENCES', rest[0] ?? '');
    } else {
      throw new Error(`unknown statement: ${line}`);
    }
  }
  return { seq: 0, nodes, edges };
}

/** What the graph says of the callers of `ref`, beside a number that counts `counted`. */
function callersOf(table: string, ref: string, counted: readonly string[] = []) {
  const index = indexGraph(graph(table));
  return confidenceOf(index).callers(present(index.node(ref)), counted.length, new Set(counted));
}

/** `<candidates>/<named> +<more> ~<ambiguous> =<reach>/<resolved>`. */
const short = (c: CallerConfidence | undefined): string =>
  c === undefined
    ? 'none'
    : `${c.candidates}/${c.named} +${c.more} ~${c.ambiguous} =${c.reach}/${c.resolved}`;

describe('confidence: which calls name a node, and which have an answer', () => {
  const PUT = 'def a.py#C.put params_count=9\ndef b.py#f\n';

  it.each([
    ['a bare call', 'call b.py#f put', '1/1 +1 ~0 =0/0'],
    ['a call through a receiver', 'call b.py#f self.store.put', '1/1 +1 ~0 =0/0'],
    ['the name before the last dot', 'call b.py#f put.other', '0/0 +0 ~0 =0/0'],
    ['a longer name', 'call b.py#f input', '0/0 +0 ~0 =0/0'],
    ['another case', 'call b.py#f x.Put', '0/0 +0 ~0 =0/0'],
    ['a call with no name', 'call b.py#f -', '0/0 +0 ~0 =0/0'],
    ['a .pyi file', 'call b.pyi x.put', '1/1 +1 ~0 =0/0'],
    ['a TypeScript file', 'call b.ts x.put', '0/0 +0 ~0 =0/0'],
    ['a C# file', 'call b.cs x.put', '0/0 +0 ~0 =0/0'],
  ])('a Python method: %s', (_, row, want) => {
    expect(short(callersOf(PUT + row, 'a.py#C.put'))).toBe(want);
  });

  it.each(['b.ts', 'b.tsx', 'b.mts', 'b.cts', 'b.js', 'b.jsx', 'b.mjs', 'b.cjs'])(
    'TypeScript and JavaScript are one family: a call in %s',
    (file) => {
      expect(short(callersOf(`def a.ts#C.put\ncall ${file} x.put`, 'a.ts#C.put'))).toBe(
        '1/1 +1 ~0 =0/0',
      );
    },
  );

  it('any other language is a family by itself', () => {
    const table =
      'def a.cs#C.put\ncall b.cs x.put\ncall b.go x.put\ncall b.ts x.put\ncall b.py x.put';
    expect(short(callersOf(table, 'a.cs#C.put'))).toBe('1/1 +1 ~0 =0/0');
  });

  it.each([
    ['no edge and no carrier', '', '1/1 +1 ~0 =0/0'],
    ['a carrier that says unresolved', 'resolution_status=unresolved', '1/1 +1 ~0 =0/0'],
    ['a carrier that says dynamic', 'resolution_status=dynamic', '1/1 +1 ~0 =0/0'],
    ['a carrier that says external', 'resolution_status=external', '0/0 +0 ~0 =0/1'],
    ['an external edge', 'to=ext@external', '0/0 +0 ~0 =0/1'],
    ['an unresolved edge', 'to=ext@unresolved', '1/1 +1 ~0 =0/0'],
    ['an edge with no status', 'to=ext@', '1/1 +1 ~0 =0/0'],
    ['a resolved edge to it', 'to=a.py#C.put', '0/0 +0 ~0 =1/1'],
    ['a resolved edge to another', 'to=b.py#f', '0/0 +0 ~0 =0/1'],
    ['a resolved edge to nothing the graph holds', 'to=gone', '0/0 +0 ~0 =0/1'],
    ['two resolved edges, one to it', 'to=b.py#f,a.py#C.put', '0/0 +0 ~0 =1/1'],
    [
      'ambiguous, it among the targets',
      'to=a.py#C.put@ambiguous,b.py#f@ambiguous',
      '0/0 +1 ~1 =0/0',
    ],
    ['ambiguous, it not among them', 'to=b.py#f@ambiguous', '0/0 +0 ~0 =0/0'],
    ['ambiguous to it, and external', 'to=a.py#C.put@ambiguous,ext@external', '0/0 +0 ~0 =0/1'],
  ])('a call that names it with %s', (_, answer, want) => {
    expect(short(callersOf(`${PUT}call b.py#f x.put ${answer}`, 'a.py#C.put'))).toBe(want);
  });

  it('a call that reaches it under another name names it not; an ambiguous one may reach it all the same', () => {
    const table = `${PUT}call b.py#f alias to=a.py#C.put\ncall b.py alias to=a.py#C.put@ambiguous`;
    expect(short(callersOf(table, 'a.py#C.put'))).toBe('0/0 +1 ~1 =0/0');
  });
});

describe('confidence: what the language rules out', () => {
  // A function declared in a function: its name means nothing outside, unless somebody hands it out.
  const NESTED = 'def a.ts#outer\ndef a.ts#outer.get in=a.ts#outer exported=false\n';

  it.each([
    ['a call in another file', `${NESTED}call b.ts x.get`, '0/1 +0 ~0 =0/0'],
    ['a bare call in another file', `${NESTED}call b.ts get`, '0/1 +0 ~0 =0/0'],
    ['a call through a receiver in its file', `${NESTED}call a.ts x.get`, '0/1 +0 ~0 =0/0'],
    ['a bare call in its file', `${NESTED}call a.ts get`, '1/1 +1 ~0 =0/0'],
    [
      'read as a value',
      `${NESTED}call b.ts x.get\nuse a.ts#outer a.ts#outer.get`,
      '1/1 +1 ~0 =0/0',
    ],
    [
      'perhaps read as a value',
      `${NESTED}call b.ts x.get\nuse a.ts#outer a.ts#outer.get@ambiguous`,
      '1/1 +1 ~0 =0/0',
    ],
    [
      'another function read as a value',
      `${NESTED}call b.ts x.get\nuse a.ts#outer a.ts#outer`,
      '0/1 +0 ~0 =0/0',
    ],
    [
      'a function of an object literal',
      'def a.ts#outer\ndef a.ts#outer.get in=a.ts#outer inline=true exported=false\ncall b.ts x.get',
      '1/1 +1 ~0 =0/0',
    ],
  ])('a nested function: %s', (_, table, want) => {
    expect(short(callersOf(table, 'a.ts#outer.get'))).toBe(want);
  });

  it('a nested function in Python and in JavaScript', () => {
    const python = 'def a.py#outer\ndef a.py#outer.get in=a.py#outer\n';
    const get = (row: string) => short(callersOf(`${python}${row}`, 'a.py#outer.get'));
    expect(get('call b.py x.get')).toBe('0/1 +0 ~0 =0/0');
    expect(get('call a.py x.get')).toBe('0/1 +0 ~0 =0/0');
    expect(get('call a.py get')).toBe('1/1 +1 ~0 =0/0');
    expect(get('call b.py x.get\nuse a.py#outer a.py#outer.get')).toBe('1/1 +1 ~0 =0/0');
    const script =
      'def a.js#outer\ndef a.js#outer.get in=a.js#outer exported=false\ncall b.js x.get';
    expect(short(callersOf(script, 'a.js#outer.get'))).toBe('0/1 +0 ~0 =0/0');
  });

  it('what is in a function and is no function of its own: a class, and its methods', () => {
    const nested = 'def a.ts#outer\nclass a.ts#outer.K in=a.ts#outer exported=false\ncall b.ts x.K';
    expect(short(callersOf(nested, 'a.ts#outer.K'))).toBe('1/1 +1 ~0 =0/0');
    const method = `def a.py#outer\nclass a.py#outer.C in=a.py#outer\ndef a.py#outer.C.get in=a.py#outer.C\ncall b.py x.get`;
    expect(short(callersOf(method, 'a.py#outer.C.get'))).toBe('1/1 +1 ~0 =0/0');
  });

  // A name an ES module does not export cannot leave it, unless somebody hands the function out.
  it.each([
    ['TypeScript', 'def a.ts#f exported=false\ncall b.ts x.f', '0/1'],
    ['TSX', 'def a.tsx#f exported=false\ncall b.ts x.f', '0/1'],
    ['.mts', 'def a.mts#f exported=false\ncall b.ts x.f', '0/1'],
    ['.cts', 'def a.cts#f exported=false\ncall b.ts x.f', '0/1'],
    ['.mjs', 'def a.mjs#f exported=false\ncall b.mjs x.f', '0/1'],
    ['a call in its own file', 'def a.ts#f exported=false\ncall a.ts x.f', '1/1'],
    ['exported', 'def a.ts#f exported=true\ncall b.ts x.f', '1/1'],
    ['no such mark', 'def a.ts#f\ncall b.ts x.f', '1/1'],
    ['JavaScript, which may be CommonJS', 'def a.js#f exported=false\ncall b.js x.f', '1/1'],
    ['.cjs', 'def a.cjs#f exported=false\ncall b.js x.f', '1/1'],
    ['Python, where a mark hides nothing', 'def a.py#_f exported=false\ncall b.py x._f', '1/1'],
    ['read as a value', 'def a.ts#f exported=false\nuse a.ts a.ts#f\ncall b.ts x.f', '1/1'],
    ['written where it is used', 'def a.ts#f exported=false inline=true\ncall b.ts x.f', '1/1'],
    ['a method', 'class a.ts#C\ndef a.ts#C.f in=a.ts#C exported=false\ncall b.ts x.f', '1/1'],
  ])('a function at the top level that is not exported: %s', (_, table, want) => {
    const ref = table.includes('#C.f') ? 'a.ts#C.f' : (/def (\S+)/.exec(table)?.[1] ?? '');
    expect(short(callersOf(table, ref)).split(' ')[0]).toBe(want);
  });

  it('a class that is not exported, and one read as a value', () => {
    const table = 'class a.ts#K exported=false\ncall b.ts K kind=new';
    expect(short(callersOf(table, 'a.ts#K'))).toBe('0/1 +0 ~0 =0/0');
    expect(short(callersOf(`${table}\nuse a.ts a.ts#K`, 'a.ts#K'))).toBe('1/1 +1 ~0 =0/0');
    const inside = 'class a.ts#K exported=false\ncall a.ts K kind=new';
    expect(short(callersOf(inside, 'a.ts#K'))).toBe('1/1 +1 ~0 =0/0');
  });

  // More arguments than parameters. Fewer proves nothing: the graph shows no spread and no default.
  it.each([
    ['as many', 'a.py', 'params_count=2 signature=(self,a)', 'b.py', 2, '1/1'],
    ['one too many', 'a.py', 'params_count=2 signature=(self,a)', 'b.py', 3, '0/1'],
    ['too few', 'a.py', 'params_count=2 signature=(self,a)', 'b.py', 0, '1/1'],
    ['*args', 'a.py', 'params_count=2 signature=(self,*args)', 'b.py', 3, '1/1'],
    ['**kwargs', 'a.py', 'params_count=2 signature=(self,**kw)', 'b.py', 3, '1/1'],
    [
      'a bare *, which takes none',
      'a.py',
      'params_count=2 signature=(self,*,key)',
      'b.py',
      3,
      '0/1',
    ],
    ['TypeScript, one too many', 'a.ts', 'params_count=1 signature=(a)', 'b.ts', 2, '0/1'],
    ['TSX, one too many', 'a.ts', 'params_count=1 signature=(a)', 'b.tsx', 2, '0/1'],
    ['TypeScript, a rest parameter', 'a.ts', 'params_count=1 signature=(...a)', 'b.ts', 2, '1/1'],
    ['JavaScript drops the rest', 'a.ts', 'params_count=1 signature=(a)', 'b.js', 2, '1/1'],
    ['.mjs drops the rest', 'a.ts', 'params_count=1 signature=(a)', 'b.mjs', 2, '1/1'],
    [
      'a JavaScript function, from TypeScript',
      'a.js',
      'params_count=1 signature=(a)',
      'b.ts',
      2,
      '0/1',
    ],
    ['another language', 'a.cs', 'params_count=1 signature=(a)', 'b.cs', 2, '1/1'],
    ['no signature to read', 'a.py', 'params_count=2', 'b.py', 3, '1/1'],
    ['no count of parameters', 'a.py', 'signature=(self,a)', 'b.py', 3, '1/1'],
  ])('arguments: %s', (_, file, data, from, args, want) => {
    const table = `def ${file}#C.m ${data}\ncall ${from} x.m args_count=${args}`;
    expect(short(callersOf(table, `${file}#C.m`)).split(' ')[0]).toBe(want);
  });

  // As the extractor writes them (python.ts, typescript.ts): the name first, types, defaults and spaces. Each
  // function has 2 parameters and is called with 3 arguments.
  it.each([
    ['a.py', 'm(self, *args: Any) -> None', '1/1'],
    ['a.py', 'm(\n        self,\n        **kwargs: Any,\n    )', '1/1'],
    ['a.py', 'm(self, *, key: str)', '0/1'],
    ['a.py', 'm(self, n=2*k)', '0/1'],
    ['a.py', 'm(self, make: Callable[..., Any])', '0/1'],
    ['a.py', 'm(self, x: int = ...)', '0/1'],
    ['a.ts', 'm(a: string, ...rest: T[]): void', '1/1'],
    ['a.ts', 'm(a: string, ...[b, c]: Pair)', '1/1'],
    ['a.ts', 'm(a: string, { b, ...rest }: { b: { c: number }; d: 1 })', '0/1'],
    ['a.ts', 'm(a: string, [b, ...rest]: T[])', '0/1'],
    ['a.ts', 'm(a: string, b: [...T, U])', '0/1'],
    // A known limit of confidence.ts: read as its own, so the call stays.
    ['a.ts', 'm(a: string, run: (...args: T) => void)', '1/1'],
  ])('arguments, by a signature as it is stored: %s %s', (file, signature, want) => {
    const payload = graph(
      `def ${file}#C.m params_count=2\ncall ${file.replace('a', 'b')} x.m args_count=3`,
    );
    const nodes = payload.nodes.map((node) =>
      node.type === 'METHOD' ? { ...node, data: { ...node.data, signature } } : node,
    );
    const index = indexGraph({ ...payload, nodes });
    const got = confidenceOf(index).callers(present(index.node(`${file}#C.m`)), 0, new Set());
    expect(short(got).split(' ')[0]).toBe(want);
  });

  it('arguments: a call that does not say, a decorator, and a class are not judged', () => {
    const m = 'def a.py#C.m params_count=1 signature=(self)\n';
    expect(short(callersOf(`${m}call b.py x.m`, 'a.py#C.m'))).toBe('1/1 +1 ~0 =0/0');
    const decorator = `${m}call b.py x.m args_count=5 kind=decorator`;
    expect(short(callersOf(decorator, 'a.py#C.m'))).toBe('1/1 +1 ~0 =0/0');
    const construct = 'class a.py#K params_count=0 signature=()\ncall b.py K args_count=5';
    expect(short(callersOf(construct, 'a.py#K'))).toBe('1/1 +1 ~0 =0/0');
  });

  it('what a call links to is not judged: only an unresolved call is ruled out', () => {
    const table = `def a.py#C.m params_count=1 signature=(self)
      call b.py x.m args_count=5 to=a.py#C.m
      call c.py x.m args_count=5 to=a.py#C.m@ambiguous`;
    expect(short(callersOf(table, 'a.py#C.m'))).toBe('0/0 +1 ~1 =1/1');
  });

  it('a callback has no name to call it by; a constructor is reached through its class', () => {
    const lambda = 'def a.ts#run() kind=lambda inline=true\ncall b.ts x.run()';
    expect(short(callersOf(lambda, 'a.ts#run()'))).toBe('0/0 +0 ~0 =0/0');
    const named = 'def a.ts#run kind=lambda_named inline=true\ncall b.ts x.run';
    expect(short(callersOf(named, 'a.ts#run'))).toBe('1/1 +1 ~0 =0/0');
    const init =
      'class a.py#K\ndef a.py#K.__init__ in=a.py#K kind=constructor\ncall b.py super().__init__';
    expect(callersOf(init, 'a.py#K.__init__')).toBeUndefined();
    const plain =
      'class a.py#K\ndef a.py#K.__init__ in=a.py#K kind=method\ncall b.py super().__init__';
    expect(short(callersOf(plain, 'a.py#K.__init__'))).toBe('1/1 +1 ~0 =0/0');
  });
});

describe('confidence: who else could call it', () => {
  // f, g and the module of c.py name put (f twice); h may reach it; k only with too many arguments. The call
  // with two scopes is g's, its first. The one with none has no caller.
  const MANY = `
    def a.py#C.put params_count=2 signature=(self,x)
    def b.py#f
    def b.py#g
    def b.py#h
    def b.py#k
    call b.py#f x.put
    call b.py#f y.put
    call b.py#g+b.py#k x.put
    call c.py x.put
    call - x.put at=b.py
    call b.py#h x.put to=a.py#C.put@ambiguous,b.py#k@ambiguous
    call b.py#k x.put args_count=3
    call b.py#k x.put to=a.py#C.put
    call b.py#k d.put resolution_status=external
  `;

  it('distinct callers the number does not count yet', () => {
    expect(callersOf(MANY, 'a.py#C.put', ['b.py#k'])).toStrictEqual({
      known: 1,
      more: 4, // f g M:c.py h
      named: 6,
      candidates: 5,
      ambiguous: 1,
      resolved: 2,
      reach: 1,
    });
    expect(callersOf(MANY, 'a.py#C.put', ['b.py#f', 'b.py#h', 'b.py#k'])).toMatchObject({
      known: 3,
      more: 2, // g M:c.py
      candidates: 5,
      ambiguous: 1,
    });
  });

  it('a call of its own counts as a caller unless the number leaves it out', () => {
    const table = 'def a.py#C.put\ncall a.py#C.put self.inner.put';
    expect(callersOf(table, 'a.py#C.put')).toMatchObject({ more: 1, candidates: 1 });
    expect(callersOf(table, 'a.py#C.put', ['a.py#C.put'])).toMatchObject({
      more: 0,
      candidates: 1,
    });
  });

  it('atMost is never under `more`, and 0 where nothing names the node or it is a constructor', () => {
    const index = indexGraph(graph(MANY));
    const confidence = confidenceOf(index);
    const put = present(index.node('a.py#C.put'));
    expect(confidence.atMost(put)).toBeGreaterThanOrEqual(4);
    expect(confidence.atMost(present(index.node('b.py#f')))).toBe(0);
    const init = indexGraph(graph('def a.py#K.__init__ kind=constructor\ncall b.py x.__init__'));
    expect(confidenceOf(init).atMost(present(init.node('a.py#K.__init__')))).toBe(0);
  });

  it('atMost counts the calls with several possible targets too', () => {
    const table = 'def a.py#C.put\ndef b.py#f\ncall b.py alias to=a.py#C.put@ambiguous';
    const index = indexGraph(graph(table));
    expect(confidenceOf(index).atMost(present(index.node('a.py#C.put')))).toBeGreaterThanOrEqual(1);
  });

  // uses.ts: a field that holds a function written there stands for the function. The field DEFINES the SYMBOL.
  it('a call through the field that holds a function reaches the function', () => {
    const at = { file: 'a.ts', range: '5:2-7:0', name_range: '5:2-5:4' };
    const payload = graph(
      'def b.ts#f\ndef b.ts#g\ncall b.ts#f p.go to=a.ts#P.go\ncall b.ts#g p.go to=a.ts#P.go@ambiguous',
    );
    const index = indexGraph({
      ...payload,
      nodes: [
        ...payload.nodes,
        { id: 'a.ts#P.go', type: 'MEMBER', name: 'go', data: at },
        { id: 'a.ts#P.go()', type: 'METHOD', name: 'go', data: { ...at, inline: true } },
      ],
      edges: [...payload.edges, { source: 'a.ts#P.go', type: 'DEFINES', target: 'S:a.ts#P.go' }],
    });
    const go = present(index.node('a.ts#P.go()'));
    expect(confidenceOf(index).callers(go, 1, new Set(['b.ts#f']))).toStrictEqual({
      known: 1,
      more: 1,
      named: 0,
      candidates: 0,
      ambiguous: 1,
      resolved: 1,
      reach: 1,
    });
  });

  it('a call listed twice is one call', () => {
    const payload = graph('def a.py#C.put\ndef b.py#f\ncall b.py#f x.put');
    const twice = payload.nodes.filter((node) => node.type === 'CALL');
    const index = indexGraph({ ...payload, nodes: [...payload.nodes, ...twice] });
    const { callers, calls, file } = confidenceOf(index);
    expect(short(callers(present(index.node('a.py#C.put')), 0, new Set()))).toBe('1/1 +1 ~0 =0/0');
    expect(calls('b.py#f', 0)).toStrictEqual({
      total: 1,
      unresolved: 1,
      ambiguous: 0,
      known: 0,
      more: 1,
    });
    expect(file('b.py')).toStrictEqual({ total: 1, unresolved: 1, ambiguous: 0 });
  });

  it('its own calls, by their first scope; the calls of a file, whoever makes them', () => {
    const { calls, file } = confidenceOf(indexGraph(graph(MANY)));
    // The number beside them is the caller's to say. Every call writes `put`: one name, however often.
    const own = (id: string, known = 0): string => {
      const c = calls(id, known);
      return `${c.total} calls, ${c.unresolved} unresolved, ${c.ambiguous} ambiguous: ${c.known} +${c.more}`;
    };
    expect(own('b.py#f')).toBe('2 calls, 2 unresolved, 0 ambiguous: 0 +1');
    expect(own('b.py#g')).toBe('1 calls, 1 unresolved, 0 ambiguous: 0 +1');
    expect(own('b.py#h')).toBe('1 calls, 0 unresolved, 1 ambiguous: 0 +1');
    expect(own('b.py#k', 1)).toBe('3 calls, 1 unresolved, 0 ambiguous: 1 +1');
    expect(own('M:c.py')).toBe('1 calls, 1 unresolved, 0 ambiguous: 0 +1');
    expect(own('a.py#C.put', 4)).toBe('0 calls, 0 unresolved, 0 ambiguous: 4 +0');
    expect(file('b.py')).toStrictEqual({ total: 8, unresolved: 5, ambiguous: 1 });
    expect(file('a.py')).toStrictEqual({ total: 0, unresolved: 0, ambiguous: 0 });
  });

  it('one answer per index', () => {
    const payload = graph(MANY);
    expect(confidenceOf(indexGraph(payload))).toBe(confidenceOf(indexGraph(payload)));
    expect(confidenceOf(indexGraph(graph(MANY)))).not.toBe(confidenceOf(indexGraph(payload)));
  });
});

describe('confidence: which calls with no answer may be a callee left out', () => {
  // f of b.py makes the calls. Decision 658: the name decides, one each. Nothing else is ruled out here: what a
  // function's scope or parameters say of a caller is not asked of a callee.
  it.each([
    ['a name nothing has', 'call b.py#f m.get', 0],
    ['a function has it', 'def a.py#get\ncall b.py#f m.get', 1],
    ['a method has it', 'def a.py#C.get\ncall b.py#f m.get', 1],
    ['a class has it', 'class a.py#Get\ncall b.py#f Get', 1],
    ['a field has it', 'member a.py#C.get\ncall b.py#f m.get', 1],
    ['another name', 'def a.py#gets\ncall b.py#f m.get', 0],
    ['part of the receiver is not the name', 'def a.py#m\ncall b.py#f m.get', 0],
    ['two calls of one name', 'def a.py#get\ncall b.py#f m.get\ncall b.py#f n.get', 1],
    [
      'two names, and one nothing has',
      'def a.py#get\ndef a.py#put\ncall b.py#f m.get\ncall b.py#f m.put\ncall b.py#f m.pop',
      2,
    ],
    ['two functions of one name', 'def a.py#C.get\ndef a.py#D.get\ncall b.py#f m.get', 1],
    ['a callback has no name to call it by', 'def a.py#get kind=lambda\ncall b.py#f m.get', 0],
    [
      'a constructor by its own name',
      'class a.py#K\ndef a.py#K.__init__ in=a.py#K kind=constructor\ncall b.py#f super().__init__',
      1,
    ],
    ['a nested function', 'def a.py#g\ndef a.py#g.get in=a.py#g\ncall b.py#f get', 1],
    [
      'too many arguments',
      'def a.py#get params_count=0 signature=()\ncall b.py#f get args_count=2',
      1,
    ],
    ['another language', 'def a.ts#get\ncall b.py#f m.get', 0],
    ['a call that writes no name', 'def a.py#get\ncall b.py#f -', 0],
    ['an answer', 'def a.py#get\ncall b.py#f m.get to=a.py#get', 0],
    ['an answer outside', 'def a.py#get\ncall b.py#f m.get resolution_status=external', 0],
    ['several possible targets', 'def a.py#get\ncall b.py#f m.get to=a.py#get@ambiguous', 1],
    [
      'several possible targets and none, of one name',
      'def a.py#get\ncall b.py#f m.get to=a.py#get@ambiguous\ncall b.py#f n.get',
      1,
    ],
    ['the call of another function', 'def a.py#get\ndef b.py#g\ncall b.py#g m.get', 0],
  ])('%s', (_, table, more) => {
    const { calls } = confidenceOf(indexGraph(graph(`def b.py#f\n${table}`)));
    expect(calls('b.py#f', 0).more).toBe(more);
  });

  it('TypeScript and JavaScript are one family', () => {
    const { calls } = confidenceOf(
      indexGraph(graph('def a.ts#C.get\ndef b.js#f\ncall b.js#f m.get')),
    );
    expect(calls('b.js#f', 0).more).toBe(1);
  });
});

const CALLERS = { named: 9, candidates: 9, ambiguous: 0, resolved: 0, reach: 0 };
const NO_CALLS = { total: 0, unresolved: 0, ambiguous: 0 };

describe('confidence: when a number is low', () => {
  it.each([
    ['at the floor', 4, 1, 0.8, false],
    ['just under it', 79, 21, 0.8, true],
    ['nothing more', 5, 0, 0.8, false],
    ['no caller known, some possible', 0, 3, 0.8, true],
    ['none known, none possible', 0, 0, 0.8, false],
    ['a floor of 0 marks nothing', 0, 3, 0, false],
    ['a floor of 1 marks any gap', 99, 1, 1, true],
    ['a floor of 1 and no gap', 99, 0, 1, false],
  ])('callers: %s', (_, known, more, floor, low) => {
    const confidence = { callers: { ...CALLERS, known, more }, file: NO_CALLS };
    expect(withLow(confidence, floor)).toStrictEqual({
      low: low ? ['callers'] : [],
      ...confidence,
    });
  });

  it.each([
    ['at the floor', 4, 1, 0.8, false],
    ['just under it', 79, 21, 0.8, true],
    ['no name the workspace has', 1, 0, 0.8, false],
    ['no callee known, one possible', 0, 1, 0.8, true],
    ['none known, none possible', 0, 0, 0.8, false],
    ['a floor of 0 marks nothing', 0, 3, 0, false],
    ['a floor of 1 marks any gap', 99, 1, 1, true],
    ['a floor of 1 and no gap', 99, 0, 1, false],
  ])('calls: %s', (_, known, more, floor, low) => {
    // How many of the calls have no answer is not what decides: here nearly all have none.
    const confidence = {
      calls: { total: 200, unresolved: 190, ambiguous: 5, known, more },
      file: NO_CALLS,
    };
    expect(withLow(confidence, floor)).toStrictEqual({ low: low ? ['calls'] : [], ...confidence });
  });

  it('both, in one order; the file is never judged; what else it carries stays', () => {
    const poor = { total: 9, unresolved: 9, ambiguous: 0 };
    const both = {
      callers: { ...CALLERS, known: 1, more: 9 },
      calls: { ...poor, known: 1, more: 9 },
      file: poor,
      possible: { in: 1, out: 0 },
    };
    expect(withLow(both, 0.8)).toStrictEqual({ low: ['callers', 'calls'], ...both });
    expect(withLow({ file: poor }, 0.8)).toStrictEqual({ low: [], file: poor });
  });
});

/** `<more> <candidates> <named> <ambiguous> <reach> <resolved>`, beside a number of 7. */
const countsOf = (text: string): CallerConfidence => {
  const [more = 0, candidates = 0, named = 0, ambiguous = 0, reach = 0, resolved = 0] = text
    .split(' ')
    .map(Number);
  return { known: 7, more, candidates, named, ambiguous, reach, resolved };
};

describe('confidence: what a row says', () => {
  // more, candidates, named, ambiguous, reach, resolved
  it.each([
    ['0 0 0 0 5 5', '; no unresolved call names it'],
    ['0 0 6 0 5 5', '; no unresolved call that names it could reach it'],
    [
      '103 128 128 0 110 110',
      '; 128 unresolved calls name it, from 103 more callers; 110 of 110 resolved calls of that name reach it',
    ],
    [
      '1 1 1 0 1 9',
      '; 1 unresolved call names it, from 1 more caller; 1 of 9 resolved calls of that name reach it',
    ],
    [
      '0 2 2 0 3 4',
      '; 2 unresolved calls name it, adding no caller; 3 of 4 resolved calls of that name reach it',
    ],
    [
      '2 3 8 0 0 0',
      '; 3 of the 8 unresolved calls that name it could reach it, from 2 more callers; no call of that name is resolved',
    ],
    [
      '1 1 8 0 0 4',
      '; 1 of the 8 unresolved calls that name it could reach it, from 1 more caller; 0 of 4 resolved calls of that name reach it',
    ],
    [
      '3 0 0 15 5 5',
      '; no unresolved call names it; 15 calls with several possible targets may reach it, from 3 more callers',
    ],
    [
      '0 0 2 1 5 5',
      '; no unresolved call that names it could reach it; 1 call with several possible targets may reach it, adding no caller',
    ],
    [
      '9 4 4 2 5 6',
      '; 4 unresolved calls name it and 2 calls with several possible targets may reach it, from 9 more callers; 5 of 6 resolved calls of that name reach it',
    ],
    [
      '9 3 8 2 5 6',
      '; 3 of the 8 unresolved calls that name it could reach it and 2 calls with several possible targets may reach it, from 9 more callers; 5 of 6 resolved calls of that name reach it',
    ],
  ])('callers %s', (counts, want) => {
    expect(callersText(countsOf(counts), false)).toBe(want);
  });

  it('callers, for a number that counts those with several possible targets', () => {
    expect(callersText(countsOf('0 0 0 15 5 5'), true)).toBe('; no unresolved call names it');
    expect(callersText(countsOf('9 4 4 2 5 6'), true)).toBe(
      '; 4 unresolved calls name it, from 9 more callers; 5 of 6 resolved calls of that name reach it',
    );
  });

  it('a constructor', () => {
    const want = '; calls that construct its class are not counted here';
    expect([callersText(undefined, false), callersText(undefined, true)]).toStrictEqual([
      want,
      want,
    ]);
  });

  it.each([
    [0, 0, 0, 0, '; it makes no call'],
    [47, 0, 0, 0, '; all 47 of its calls are resolved'],
    [47, 15, 0, 4, '; 15 of its 47 calls are unresolved, with 4 names the workspace has'],
    [47, 15, 0, 0, '; 15 of its 47 calls are unresolved, with no name the workspace has'],
    [47, 1, 0, 1, '; 1 of its 47 calls is unresolved, with 1 name the workspace has'],
    [
      47,
      0,
      3,
      2,
      '; 3 of its 47 calls have several possible targets, with 2 names the workspace has',
    ],
    [
      47,
      0,
      1,
      1,
      '; 1 of its 47 calls has several possible targets, with 1 name the workspace has',
    ],
    [
      47,
      15,
      3,
      6,
      '; 15 of its 47 calls are unresolved and 3 have several possible targets, with 6 names the workspace has',
    ],
    [
      47,
      1,
      1,
      1,
      '; 1 of its 47 calls is unresolved and 1 has several possible targets, with 1 name the workspace has',
    ],
    [1, 0, 0, 0, '; its only call is resolved'],
    [1, 1, 0, 0, '; its only call is unresolved, with no name the workspace has'],
    [1, 1, 0, 1, '; its only call is unresolved, with 1 name the workspace has'],
    [1, 0, 1, 1, '; its only call has several possible targets, with 1 name the workspace has'],
  ])(
    'calls: %i, %i unresolved, %i ambiguous, %i names',
    (total, unresolved, ambiguous, more, want) => {
      expect(callsText({ total, unresolved, ambiguous, known: 3, more })).toBe(want);
    },
  );
});

function configOf(
  top: number,
  { minCount = 1, minResolved = 0.8 }: { minCount?: number; minResolved?: number } = {},
): AnalyzeConfig {
  const { rules } = ANALYZE_DEFAULTS;
  return {
    rules: {
      ...rules,
      hub: { ...rules.hub, top, minCount, minResolved },
      centrality: { ...rules.centrality, top, minResolved },
    },
  };
}

const about = (outcome: RuleOutcome, start: string): Finding[] =>
  outcome.findings.filter((f) => f.message.startsWith(start));

// put: f and g call it; h (twice), k and b.py's MODULE name it with no answer. So 2 callers are known and 3 more
// are possible. Of the calls that write `put`, three have an answer (g's `d.put` is external) and two reach it.
// h makes three calls and links one, to f; the other two write `put`: 1 callee known, 1 name more. b.py holds
// all 8 calls, 4 of them unresolved.
const STORE = `
  def a.py#C.put
  def b.py#f
  def b.py#g
  def b.py#h
  def b.py#k
  call b.py#f s.put to=a.py#C.put
  call b.py#g s.put to=a.py#C.put
  call b.py#g d.put to=ext@external
  call b.py#h s.put
  call b.py#h t.put
  call b.py#h f to=b.py#f
  call b.py#k s.put
  call b.py s.put
`;

/** STORE's rows whose number is low, by the floor. */
const lowHubs = (minResolved: number) =>
  hubs(graph(STORE), configOf(9, { minResolved }))
    .findings.filter((f) => f.confidence?.low.length === 1)
    .map((f) => f.message.split(' (')[0]);
const lowCentral = (minResolved: number) =>
  centrality(graph(STORE), configOf(9, { minResolved }))
    .findings.filter((f) => f.message.includes('at least'))
    .map((f) => f.nodeIds[0]);

describe('hub says how far its numbers can be trusted', () => {
  it('fan-in and fan-out, each with its own confidence', () => {
    const got = hubs(graph(STORE), configOf(9));
    const put = about(got, 'method put')[0];
    expect(put?.message).toBe(
      'method put: fan-in at least 2 (distinct callers); 4 unresolved calls name it, from 3 more callers; 2 of 3 resolved calls of that name reach it',
    );
    expect(put?.confidence).toStrictEqual({
      low: ['callers'],
      callers: { known: 2, more: 3, named: 4, candidates: 4, ambiguous: 0, resolved: 3, reach: 2 },
      file: { total: 0, unresolved: 0, ambiguous: 0 },
    });
    // R = f->put, g->put, h->f; the external one is not seen (BMO-224).
    expect(put?.coverage).toStrictEqual({ seen: 3, total: 8, unit: 'calls' });
    expect(put?.nodeIds).toStrictEqual(['a.py#C.put', 'b.py#f', 'b.py#g']);

    const [h] = about(got, 'method h');
    expect(h?.message).toBe(
      'method h: fan-out at least 1 (distinct callees); 2 of its 3 calls are unresolved, with 1 name the workspace has',
    );
    expect(h?.confidence).toStrictEqual({
      low: ['calls'],
      calls: { total: 3, unresolved: 2, ambiguous: 0, known: 1, more: 1 },
      file: { total: 8, unresolved: 4, ambiguous: 0 },
    });
    expect(h?.coverage).toStrictEqual({ seen: 3, total: 8, unit: 'calls' });
  });

  it('a number that can be trusted is written as it is', () => {
    const got = hubs(graph(STORE), configOf(9));
    expect(about(got, 'method f').map((f) => [f.message, f.confidence?.low])).toStrictEqual([
      ['method f: fan-in 1 (distinct callers); no unresolved call names it', []],
      ['method f: fan-out 1 (distinct callees); its only call is resolved', []],
    ]);
  });

  it('a fan-out whose open calls write no name the workspace has is written as it is', () => {
    // f calls g; the rest is a Map's and an array's (decision 658). g writes one name of the workspace: its twin.
    const table = `
      def b.py#f
      def b.py#g
      def a.py#C.get
      call b.py#f g to=b.py#g
      call b.py#f m.set
      call b.py#f m.set
      call b.py#f rows.push
      call b.py#g f to=b.py#f
      call b.py#g m.get
      call b.py#g m.get
      call b.py#g rows.push
    `;
    const rows = about(hubs(graph(table), configOf(9)), 'method ').filter((x) =>
      x.message.includes(': fan-out'),
    );
    expect(rows.map((x) => [x.message, x.confidence?.low, x.confidence?.calls])).toStrictEqual([
      [
        'method f: fan-out 1 (distinct callees); 3 of its 4 calls are unresolved, with no name the workspace has',
        [],
        { total: 4, unresolved: 3, ambiguous: 0, known: 1, more: 0 },
      ],
      [
        'method g: fan-out at least 1 (distinct callees); 3 of its 4 calls are unresolved, with 1 name the workspace has',
        ['calls'],
        { total: 4, unresolved: 3, ambiguous: 0, known: 1, more: 1 },
      ],
    ]);
  });

  it("the floor is the config's", () => {
    // 2 of 5 callers, 0.4; h knows 1 of 2 callees, 0.5.
    expect(lowHubs(0.4)).toStrictEqual([]);
    expect(lowHubs(0.41)).toStrictEqual(['method put: fan-in at least 2']);
    expect(lowHubs(0.5)).toStrictEqual(['method put: fan-in at least 2']);
    expect(lowHubs(0.51)).toStrictEqual([
      'method put: fan-in at least 2',
      'method h: fan-out at least 1',
    ]);
    expect(lowHubs(0)).toStrictEqual([]);
    expect(ANALYZE_DEFAULTS.rules.hub.minResolved).toBe(0.8);
  });

  it('users count as callers do; a recursive call is one of its callers', () => {
    const table = `
      def a.py#C.put
      def b.py#f
      use b.py#f a.py#C.put
      call b.py#f s.put
      call a.py#C.put s.put
    `;
    expect(about(hubs(graph(table), configOf(9)), 'method put')[0]?.message).toBe(
      'method put: fan-in at least 1 (distinct callers: 0, others using it as a value: 1); 2 unresolved calls name it, from 1 more caller; no call of that name is resolved',
    );
  });

  it('a constructor, a call with several possible targets, and a module row', () => {
    const table = `
      class a.py#K
      def a.py#K.__init__ in=a.py#K kind=constructor
      def a.py#K.run in=a.py#K
      def b.py#f
      def b.py#g
      call b.py#f super().__init__ to=a.py#K.__init__
      call b.py#f x.run to=a.py#K.run
      call b.py#g x.run to=a.py#K.run@ambiguous,b.py#f@ambiguous
      call b.py#g super().__init__
    `;
    const got = hubs(graph(table), configOf(9, { minCount: 0 }));
    const [init] = about(got, 'method __init__: fan-in');
    expect(init?.message).toBe(
      'method __init__: fan-in 1 (distinct callers); calls that construct its class are not counted here',
    );
    expect(init?.confidence).toStrictEqual({
      low: [],
      file: { total: 0, unresolved: 0, ambiguous: 0 },
    });
    expect(about(got, 'method run: fan-in')[0]?.message).toBe(
      'method run: fan-in at least 1 (distinct callers); no unresolved call names it; 1 call with several possible targets may reach it, from 1 more caller',
    );
    expect(about(got, 'method g: fan-out')[0]?.message).toBe(
      'method g: fan-out at least 0 (distinct callees); 1 of its 2 calls is unresolved and 1 has several possible targets, with 2 names the workspace has',
    );
    const modules = about(got, 'module ');
    expect(modules.map((f) => f.message)).toContain(
      'module a.py: fan-in 0 (modules that import it)',
    );
    expect(modules.filter((f) => 'confidence' in f || 'coverage' in f)).toStrictEqual([]);
  });

  // The last row of a full list has 3 callers. low has 1, and as many more as the row says.
  it.each([
    ['past the last row', 'call b.py#w x.low\ncall b.py#x x.low\ncall b.py#y x.low', 1, 1, 1],
    ['level with it', 'call b.py#w x.low\ncall b.py#x x.low', 1, 1, undefined],
    [
      'many calls of one caller',
      'call b.py#w x.low\ncall b.py#w y.low\ncall b.py#w z.low',
      1,
      1,
      undefined,
    ],
    [
      'with several possible targets',
      'call b.py#w x.low\ncall b.py#x x.low\ncall b.py#y x.low to=a.py#low@ambiguous',
      1,
      1,
      1,
    ],
    [
      'ruled out',
      'call b.py#w x.low\ncall b.py#x x.low\ncall b.py#y x.low args_count=1',
      1,
      1,
      undefined,
    ],
    [
      'a known caller that names it with no answer too, and is one caller',
      'call b.py x.low\ncall b.py#w x.low\ncall b.py#x x.low',
      1,
      1,
      undefined,
    ],
    ['a list with room, at minCount', 'call b.py#w x.low\ncall b.py#x x.low', 9, 3, 1],
    ['a list with room, under minCount', 'call b.py#w x.low', 9, 3, undefined],
    [
      'nothing is ranked',
      'call b.py#w x.low\ncall b.py#x x.low\ncall b.py#y x.low',
      0,
      1,
      undefined,
    ],
  ])(
    'a function under the cut that its name could carry over it: %s',
    (_, rows, top, minCount, want) => {
      const table = `
      def a.py#top
      def a.py#low params_count=0 signature=()
      def b.py#w
      def b.py#x
      def b.py#y
      call b.py#w top to=a.py#top
      call b.py#x top to=a.py#top
      call b.py#y top to=a.py#top
      call b.py low to=a.py#low
      ${rows}
    `;
      const { skipped } = hubs(graph(table), configOf(top, { minCount }));
      expect(skipped.METHOD).toStrictEqual(
        want === undefined ? undefined : { 'name-candidates-over-cut': want },
      );
      expect('METHOD' in skipped).toBe(want !== undefined);
    },
  );

  it('counts each such function, one in a fan-out row too, but none without a place', () => {
    const table = `
      def a.py#top
      def a.py#low
      def c.py#low
      def d.py#low lost
      def b.py#w
      def b.py#x
      call b.py#w top to=a.py#top
      call b.py#w x.low
      call b.py#x x.low
      call a.py#low top to=a.py#top
      call a.py#low w to=b.py#w
      call b.py x.low
    `;
    // top has 2 callers, w 1. Each low has none, and three that name it. a.py's low leads the fan-out.
    const got = hubs(graph(table), configOf(1));
    expect(about(got, 'method ').map((f) => f.message.split(' (')[0])).toStrictEqual([
      'method top: fan-in 2',
      'method low: fan-out 2',
    ]);
    expect(got.skipped.METHOD).toStrictEqual({ 'name-candidates-over-cut': 2 });
  });
});

describe('centrality says how far its degrees can be trusted', () => {
  it('a function: its in-degree and its out-degree', () => {
    const got = centrality(graph(STORE), configOf(9));
    // put's in-degree is f and g; h, k and M:b.py name it. It makes no call.
    const [put] = about(got, 'function put');
    expect(put?.message).toMatch(
      /in-degree at least 2 \(#1\), out-degree 0 \(5 functions and classes\); 4 unresolved calls name it, from 3 more callers; 2 of 3 resolved calls of that name reach it; it makes no call; pagerank and betweenness can be higher or lower$/,
    );
    expect(put?.confidence).toStrictEqual({
      low: ['callers'],
      callers: { known: 2, more: 3, named: 4, candidates: 4, ambiguous: 0, resolved: 3, reach: 2 },
      calls: { total: 0, unresolved: 0, ambiguous: 0, known: 0, more: 0 },
      file: { total: 0, unresolved: 0, ambiguous: 0 },
      possible: { in: 0, out: 0 },
    });
    // In functions: 7 calls (the module's is out), 3 seen.
    expect(put?.coverage).toStrictEqual({ seen: 3, total: 7, unit: 'calls in functions' });

    const [h] = about(got, 'function h');
    expect(h?.message).toMatch(
      /in-degree 0, out-degree at least 1 \(#1\) \(5 functions and classes\); no unresolved call names it; 2 of its 3 calls are unresolved, with 1 name the workspace has; pagerank and betweenness can be higher or lower$/,
    );
    expect(h?.confidence?.low).toStrictEqual(['calls']);

    const [f] = about(got, 'function f');
    expect(f?.message).toMatch(
      /in-degree 1 \(#2\), out-degree 1 \(#1\) \(5 functions and classes\); no unresolved call names it; its only call is resolved$/,
    );
    expect(f?.confidence?.low).toStrictEqual([]);
  });

  it("the floor is the config's", () => {
    expect(lowCentral(0.4)).toStrictEqual([]);
    expect(lowCentral(0.41)).toStrictEqual(['a.py#C.put']);
    expect(lowCentral(0.5)).toStrictEqual(['a.py#C.put']);
    expect(lowCentral(0.51)).toStrictEqual(['a.py#C.put', 'b.py#h']);
    expect(lowCentral(0)).toStrictEqual([]);
    expect(ANALYZE_DEFAULTS.rules.centrality.minResolved).toBe(0.8);
  });

  it('a class: who names it, and no calls of its own; its constructor is reached through it', () => {
    const table = `
      class a.py#K
      def a.py#K.__init__ in=a.py#K kind=constructor
      def b.py#f
      def b.py#g
      call b.py#f K to=a.py#K
      call b.py#g m.K
      call b.py#g super().__init__
    `;
    const got = centrality(graph(table), configOf(9));
    const [k] = about(got, 'class K');
    expect(k?.message).toMatch(
      /in-degree at least 1 \(#1\), out-degree 1 \(#1\) \(4 functions and classes\); 1 unresolved call names it, from 1 more caller; 1 of 1 resolved calls of that name reach it; pagerank and betweenness can be higher or lower$/,
    );
    expect(Object.keys(k?.confidence ?? {}).toSorted()).toStrictEqual([
      'callers',
      'file',
      'low',
      'possible',
    ]);
    const [init] = about(got, 'function __init__');
    expect(init?.message).toMatch(
      /in-degree 1 \(#1\), out-degree 0 \(4 functions and classes\); calls that construct its class are not counted here; it makes no call$/,
    );
    expect(init?.confidence).not.toHaveProperty('callers');
  });

  it('a call of its own is no edge, so it adds nothing', () => {
    const table = `
      def a.py#C.put
      def b.py#f
      call b.py#f s.put to=a.py#C.put
      call a.py#C.put s.put
    `;
    const [put] = about(centrality(graph(table), configOf(9)), 'function put');
    expect(put?.message).toContain(
      'in-degree 1 (#1), out-degree at least 0 (2 functions and classes); 1 unresolved call names it, adding no caller; 1 of 1 resolved calls of that name reach it; its only call is unresolved, with 1 name the workspace has; pagerank',
    );
  });

  // Each call with several possible targets gives an edge to each. run: f surely, g and h perhaps; h has a sure
  // edge too, so only g's rests on one alone. go: g alone, perhaps.
  const PERHAPS = `
    def a.py#C.run
    def a.py#D.go
    def b.py#f
    def b.py#g
    def b.py#h
    call b.py#f x.run to=a.py#C.run
    call b.py#g x.run to=a.py#C.run@ambiguous,a.py#D.go@ambiguous
    call b.py#h x.run to=a.py#C.run@ambiguous
    call b.py#h x.run to=a.py#C.run
  `;

  it('the projection counts the edges that rest on a possible target alone', () => {
    const { nodes, possible } = functionGraph(indexGraph(graph(PERHAPS)));
    expect(nodes.map(({ id }) => id)).toStrictEqual([
      'a.py#C.run',
      'a.py#D.go',
      'b.py#f',
      'b.py#g',
      'b.py#h',
    ]);
    expect(possible).toStrictEqual({ in: [1, 1, 0, 0, 0], out: [0, 0, 0, 2, 0] });
    // The sure edge first or last, by a call or by a use, and a perhaps read: the same rule.
    const more = `${PERHAPS}\nuse b.py#g a.py#C.run\nuse b.py#f a.py#D.go@ambiguous`;
    expect(functionGraph(indexGraph(graph(more))).possible).toStrictEqual({
      in: [0, 2, 0, 0, 0],
      out: [0, 0, 1, 1, 0],
    });
  });

  it('a sure edge stays sure when a possible one to the same function comes after it', () => {
    // f calls run surely; then a use of f, with several possible targets, may read run as well.
    const after = `${PERHAPS}\nuse b.py#f a.py#C.run@ambiguous`;
    expect(functionGraph(indexGraph(graph(after))).possible).toStrictEqual({
      in: [1, 1, 0, 0, 0],
      out: [0, 0, 0, 2, 0],
    });
  });

  it('a degree that rests on possible targets says so, and is no lower bound', () => {
    const got = centrality(graph(PERHAPS), configOf(9));
    const text = (start: string) => about(got, start)[0]?.message.replace(/^.*?(?=in-degree)/, '');
    expect(text('function run')).toBe(
      'in-degree 3 (#1), out-degree 0 (5 functions and classes); no unresolved call names it; it makes no call; 1 of its in-degree rest only on calls or uses with several possible targets',
    );
    // g's one call has two possible targets: low, but 2 may be one too many, so not "at least".
    expect(text('function g:')).toBe(
      'in-degree 0, out-degree 2 (#1) (5 functions and classes); no unresolved call names it; its only call has several possible targets, with 1 name the workspace has; 2 of its out-degree rest only on calls or uses with several possible targets; pagerank and betweenness can be higher or lower',
    );
    expect(about(got, 'function g:')[0]?.confidence).toMatchObject({
      low: ['calls'],
      // Known surely: neither of the two.
      calls: { total: 1, unresolved: 0, ambiguous: 1, known: 0, more: 1 },
      possible: { in: 0, out: 2 },
    });
  });

  it('what a function uses is known as what it calls is; open calls of other names leave its degree whole', () => {
    // f reads put and calls g: 2. Its open call writes go, which the workspace has; g's writes `join`.
    const table = `
      def a.py#C.put
      def a.py#C.go
      def b.py#f
      def b.py#g
      use b.py#f a.py#C.put
      call b.py#f g to=b.py#g
      call b.py#f x.go
      call b.py#g f to=b.py#f
      call b.py#g sep.join
    `;
    const got = centrality(graph(table), configOf(9));
    const [f] = about(got, 'function f');
    expect(f?.message).toContain('out-degree at least 2 (#1)');
    expect(f?.confidence?.calls).toStrictEqual({
      total: 2,
      unresolved: 1,
      ambiguous: 0,
      known: 2,
      more: 1,
    });
    const [g] = about(got, 'function g');
    expect(g?.message).toMatch(
      /out-degree 1 \(#2\) \(4 functions and classes\); no unresolved call names it; 1 of its 2 calls is unresolved, with no name the workspace has$/,
    );
    expect(g?.confidence?.low).toStrictEqual([]);
  });

  it('an edge that anything else gives too rests on more than a possible target', () => {
    // cb is written in outer, which defines it: that is an edge already.
    const table = `
      def a.py#outer
      def a.py#outer.cb in=a.py#outer inline=true
      call a.py#outer cb to=a.py#outer.cb@ambiguous
    `;
    const { out, possible } = functionGraph(indexGraph(graph(table)));
    expect(out).toStrictEqual([[1], []]);
    expect(possible).toStrictEqual({ in: [0, 0], out: [0, 0] });
  });

  it('each degree by itself: one a lower bound, the other perhaps too high', () => {
    // go: g calls it, h names it with no answer; its own one call may reach run.
    const table = `
      def a.py#C.run
      def a.py#D.go
      def b.py#g
      def b.py#h
      call b.py#g x.go to=a.py#D.go
      call b.py#h x.go
      call a.py#D.go x.run to=a.py#C.run@ambiguous
    `;
    const [go] = about(centrality(graph(table), configOf(9)), 'function go');
    expect(go?.message.replace(/^.*?(?=in-degree)/, '')).toBe(
      'in-degree at least 1 (#1), out-degree 1 (#1) (4 functions and classes); 1 unresolved call names it, from 1 more caller; 1 of 1 resolved calls of that name reach it; its only call has several possible targets, with 1 name the workspace has; 1 of its out-degree rest only on calls or uses with several possible targets; pagerank and betweenness can be higher or lower',
    );
  });

  it('both degrees, and an in-degree that is low and perhaps too high', () => {
    // go: g perhaps, and h names it with no answer. go itself may reach run or f.
    const table = `
      def a.py#C.run
      def a.py#D.go
      def b.py#g
      def b.py#h
      call b.py#g x.any to=a.py#D.go@ambiguous,a.py#C.run@ambiguous
      call b.py#h x.go
      call a.py#D.go x.run to=a.py#C.run@ambiguous
    `;
    const [go] = about(centrality(graph(table), configOf(9)), 'function go');
    expect(go?.message.replace(/^.*?(?=in-degree)/, '')).toBe(
      'in-degree 1 (#2), out-degree 1 (#2) (4 functions and classes); 1 unresolved call names it, from 1 more caller; no call of that name is resolved; its only call has several possible targets, with 1 name the workspace has; 1 of its in-degree and 1 of its out-degree rest only on calls or uses with several possible targets; pagerank and betweenness can be higher or lower',
    );
    expect(go?.confidence?.low).toStrictEqual(['callers', 'calls']);
  });

  it('a module row carries neither', () => {
    const payload = graph(STORE);
    const imports = { file: 'b.py', range: '1:0-1:9' };
    const got = centrality(
      {
        ...payload,
        nodes: [...payload.nodes, { id: 'import', type: 'IMPORT', data: imports }],
        edges: [
          ...payload.edges,
          { source: 'M:b.py', type: 'DECLARES', target: 'import' },
          {
            source: 'import',
            type: 'IMPORTS',
            target: 'S:a.py#C.put',
            data: { status: 'resolved' },
          },
        ],
      },
      configOf(9),
    );
    const modules = about(got, 'module ');
    expect(modules.map((f) => f.message.replace(/^.*(?=\()/, ''))).toStrictEqual([
      '(2 modules)',
      '(2 modules)',
    ]);
    expect(modules.filter((f) => 'confidence' in f || 'coverage' in f)).toStrictEqual([]);
  });
});
