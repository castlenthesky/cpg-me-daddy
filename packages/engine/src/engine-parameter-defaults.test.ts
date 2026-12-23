// Loop 13, sprint 13T (loop 13 decision 622): what a call in a parameter default links to, end to end through
// createEngine, the memory store and the default resolvers.
//
// The CALLS edges are worked by hand from ECMA-262 10.2.11: a default sees the function's parameters and what is
// outside it, never what its body declares. Each program of the first table is one plain script, and Node runs it
// too: `hit` says which function the default called. A call of a parameter is no call of a module's function of
// that name, and a wrong link is worse than none (owner decisions 346 and 502).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { type GraphPayload, readNodeLocation } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function graphOf(files: Readonly<Record<string, string>>): Promise<GraphPayload> {
  const root = await mkdtemp(join(tmpdir(), 'cpg-parameter-defaults-'));
  roots.push(root);
  await Promise.all(
    Object.entries(files).map(async ([rel, text]) => {
      const abs = join(root, ...rel.split('/'));
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }),
  );
  const memory = createMemoryStore();
  const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
  const session = await engine.connect(TARGET, { readOnly: false });
  const report = await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  expect(report.warnings).toEqual([]);
  return memory.readAll();
}

const plain = (id: string): string => id.replaceAll('`', '');

/** `<row> <callee> of <owner> -> <targets, or ->` of every call in `file` that `wanted` names, in order. */
function linksIn({ nodes, edges }: GraphPayload, file: string, wanted: RegExp): string[] {
  const from = (id: string, type: string): string[] =>
    edges
      .filter((e) => e.type === type && e.source === id)
      .map((e) => plain(e.target))
      .toSorted();
  return nodes
    .flatMap((n) => {
      const loc = readNodeLocation(n);
      const callee = String(n.data?.['callee_name']);
      if (n.type !== 'CALL' || loc.state !== 'present' || loc.value.filePath !== file) return [];
      if (!wanted.test(callee)) return [];
      const { startRow, startColumn } = loc.value.range;
      const owner = from(n.id, 'IN_SCOPE').join(' | ').replace(`file:${file}:`, '');
      const text = `${String(startRow + 1)} ${callee} of ${owner} -> ${from(n.id, 'CALLS').join(' | ') || '-'}`;
      return [{ row: startRow, column: startColumn, text }];
    })
    .toSorted((a, b) => a.row - b.row || a.column - b.column)
    .map(({ text }) => text);
}

/** What `hit` is given when Node runs `source`. */
function run(source: string): string[] {
  const hits: string[] = [];
  runInNewContext(source, { hit: (name: string) => void hits.push(name) });
  return hits;
}

const HEAD = "function f() { hit('module'); return 1; }";
const PARAM = "() => hit('parameter')";

describe('a call in a parameter default links what it calls', () => {
  it.each([
    // Decision 622, condition a: the parameter is called, not the module's function; then the flipped twin.
    [
      'a callback`s parameter',
      ['function take(g) { g(', PARAM, '); }\ntake((f, d = f()) => d);'].join(''),
      '3 f of METHOD:take() -> -',
      'parameter',
    ],
    [
      'the module`s function, in a callback',
      ['function take(g) { g(', PARAM, '); }\ntake((x, d = f()) => d);'].join(''),
      '3 f of METHOD:take() -> m.js/f().',
      'module',
    ],
    [
      'a declared function`s parameter',
      `function g(f, d = f()) { return d; }\ng(${PARAM});`,
      '2 f of METHOD:g -> -',
      'parameter',
    ],
    [
      'the module`s function, in a declared function',
      `function g(x, d = f()) { return d; }\ng(${PARAM});`,
      '2 f of METHOD:g -> m.js/f().',
      'module',
    ],
    [
      'an object method`s parameter',
      `const o = { m(f, d = f()) { return d; } };\no.m(${PARAM});`,
      '2 f of METHOD:o.m -> -',
      'parameter',
    ],
    [
      'the module`s function, in an object`s method',
      `const o = { m(x, d = f()) { return d; } };\no.m(${PARAM});`,
      '2 f of METHOD:o.m -> m.js/f().',
      'module',
    ],
    [
      'a later parameter, from an arrow',
      `function g(d = () => f(), f = ${PARAM}) { return d(); }\ng();`,
      '2 f of METHOD:g -> -',
      'parameter',
    ],
    [
      'the module`s function, where the body declares one',
      "function g(d = f()) { function f() { hit('body'); } return d; }\ng();",
      '2 f of METHOD:g -> m.js/f().',
      'module',
    ],
    [
      'the module`s function, where a callback`s body has a `var`',
      'function take(g) { g(); }\ntake((d = f()) => { var f = 2; return d + f; });',
      '3 f of METHOD:take() -> m.js/f().',
      'module',
    ],
    [
      'a parameter, from a callback in the default',
      `const on = (h) => h();\nfunction g(f, d = on(() => f())) { return d; }\ng(${PARAM});`,
      '3 f of METHOD:g.on() -> -',
      'parameter',
    ],
    [
      'a function expression`s own name, where a const holds it',
      "const g = function f(x, d = x ? hit('itself') : f(1)) { return d; };\ng();",
      '2 f of METHOD:g -> -',
      'itself',
    ],
  ])('%s', async (_title, program, link, ran) => {
    const source = `${HEAD}\n${program}\n`;
    expect(run(source)).toEqual([ran]);
    expect(linksIn(await graphOf({ 'm.js': source }), 'm.js', /^f$/)).toEqual([link]);
  });

  // The receiver of a call in a default is read as the call is: the body declares nothing for it.
  it.each([
    [
      'an object',
      "const o = { m() { hit('module'); } };",
      "function g(a = o.m()) { const o = { m() { hit('body'); } }; return o; }\ng();",
      '2 m of METHOD:g',
      'o.m().',
    ],
    [
      'a class',
      "class K { static m() { hit('module'); } }",
      "function g(a = K.m()) { class K { static m() { hit('body'); } } return K; }\ng();",
      '2 m of METHOD:g',
      'K#m().',
    ],
    [
      'an instance',
      "class S { m() { hit('module'); } } class T { m() { hit('body'); } } const v = new S();",
      'function g(a = v.m()) { const v = new T(); return v; }\ng();',
      '2 m of METHOD:g',
      'S#m().',
    ],
    [
      'a name the body gives `this`',
      "const self = { m() { hit('module'); } };",
      "class C { m() { hit('class'); } n(a = self.m()) { const self = this; return self; } }\nnew C().n();",
      '2 m of METHOD:C.n',
      'self.m().',
    ],
  ])('a method of the module`s, not of the body`s: %s', async (_title, head, program, from, to) => {
    const source = `${head}\n${program}\n`;
    expect(run(source)).toEqual(['module']);
    for (const path of ['m.js', 'm.ts']) {
      const links = linksIn(await graphOf({ [path]: source }), path, /^m$/);
      expect(links.filter((link) => link.startsWith('2 '))).toEqual([`${from} -> ${path}/${to}`]);
    }
  });

  it('the function around the function, where the inner body declares another', async () => {
    const source = [
      HEAD,
      'function o() {',
      "  function f() { hit('around'); }",
      "  function n(d = f()) { function f() { hit('body'); } f(); }",
      '  n();',
      '}',
      'o();',
      '',
    ].join('\n');
    expect(run(source)).toEqual(['around', 'body']);
    expect(linksIn(await graphOf({ 'm.js': source }), 'm.js', /^f$/)).toEqual([
      '4 f of METHOD:o.n -> m.js/o().f().',
      '4 f of METHOD:o.n -> m.js/o().n().f().',
    ]);
  });

  it('TypeScript: an imported function, a class, a typed parameter`s method and `this`', async () => {
    const graph = await graphOf({
      'lib.ts': 'export function f(): number { return 1; }\nexport class S { get() {} }\n',
      'm.ts': [
        "import { f, S } from './lib';",
        'export function g(a = f(), s: S = new S(), b = s.get()) { const f = 1; return f; }',
        'export class K { k() {} m(a = this.k(), b = [1].map((x, c = f()) => c)) {} }',
        '',
      ].join('\n'),
    });
    expect(linksIn(graph, 'm.ts', /^(f|S|get|k)$/)).toEqual([
      '2 f of METHOD:g -> lib.ts/f().',
      '2 S of METHOD:g -> lib.ts/S#',
      '2 get of METHOD:g -> lib.ts/S#get().',
      '3 k of METHOD:K.m -> m.ts/K#k().',
      '3 f of METHOD:K.m.map() -> lib.ts/f().',
    ]);
  });

  it('Python evaluates a default once, where the `def` stands: the CALL is not the function`s', async () => {
    const graph = await graphOf({
      'm.py': 'def f():\n    pass\ndef g(x=f()):\n    def n(y=f()):\n        pass\n',
    });
    expect(linksIn(graph, 'm.py', /^f$/)).toEqual([
      '3 f of MODULE:$root -> m.py/f().',
      '4 f of METHOD:g -> m.py/f().',
    ]);
  });
});
