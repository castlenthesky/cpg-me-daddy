// BMO-263 part B (controller decision 516): calls to functions a class stores on `this`, and to
// constructor parameter properties, end to end through createEngine, the memory store and ts-path, on a
// planted workspace. Every expected edge is worked out by hand from ts-path's rules 5a, 5b and 5e,
// C-EXTRACT's docs, ECMA-262 (an own property is read before any prototype, 10.1.8.1; a base's
// constructor runs before the subclass's statements, 10.2.2) and TypeScript's parameter properties:
// - src/base.ts wraps `wait` in its constructor, and replaces `late` in a method that may run or not;
// - src/sub.ts overrides `wait`, which the wrapper hides, and has two parameter properties;
// - src/cb.js stores a function, a parameter and a private function.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readNodeLocation, type GraphEdge, type GraphNode } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;

const WORKSPACE: Readonly<Record<string, string>> = {
  'src/base.ts': [
    'export class Base {', // 1
    '  constructor() {', // 2
    '    const impl = this.wait.bind(this);', // 3
    '    this.wait = async () => impl();', // 4
    '  }', // 5
    '  async wait(): Promise<void> {}', // 6
    '  late(): void {}', // 7
    '  arm(): void { this.late = () => {}; }', // 8
    '  run(): void {', // 9
    '    void this.wait();', // 10
    '    this.late();', // 11
    '  }', // 12
    '}', // 13
    '',
  ].join('\n'),
  'src/sub.ts': [
    "import { Base } from './base';", // 1
    'export class Sub extends Base {', // 2
    '  constructor(private send: (x: string) => void, public peer: Sub) { super(); }', // 3
    '  override async wait(): Promise<void> {}', // 4
    '  go(): void {', // 5
    '    void this.wait();', // 6
    "    this.send('a');", // 7
    '    void this.peer.wait();', // 8
    '    this.peer.late();', // 9
    '    void super.wait();', // 10: the prototype's, not the own property
    '  }', // 11
    '}', // 12
    'export function use(s: Sub): void { void s.wait(); s.peer.go(); }', // 13
    '',
  ].join('\n'),
  // A's constructor runs before C's statements, which replace what it stored (g); A's method may run
  // after them (h).
  'src/twice.ts': [
    'function f() {}', // 1
    'function g() {}', // 2
    'function h() {}', // 3
    'export class A {', // 4
    '  constructor() { this.put = g; this.n = g; }', // 5
    '  arm() { this.put = h; }', // 6
    '}', // 7
    'export class C extends A {', // 8
    '  constructor() { super(); this.put = f; this.n = f; }', // 9
    '  go() { this.put(); this.n(); }', // 10
    '}', // 11
    '',
  ].join('\n'),
  // No call can run null, so close() is the one function either call may run (decision 502).
  'src/off.js': [
    'export class Off {', // 1
    '  close() {}', // 2
    '  stop() { this.close = null; }', // 3
    '  go() { this.close(); }', // 4
    '}', // 5
    'export class OffSub extends Off {', // 6
    '  run() { this.close(); }', // 7
    '}', // 8
    '',
  ].join('\n'),
  'src/cb.js': [
    'export class Cb {', // 1
    '  #tick;', // 2
    '  constructor(given) {', // 3
    '    this.given = given;', // 4
    '    this.done = function () {};', // 5
    '    this.#tick = () => 1;', // 6
    '  }', // 7
    '  go() {', // 8
    '    this.done();', // 9
    '    this.given();', // 10
    '    this.#tick();', // 11
    '    this.none();', // 12
    '    done();', // 13: no such binding
    '  }', // 14
    '}', // 15
    'const cb = new Cb();', // 16
    'cb.done();', // 17
    '',
  ].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

describe('functions a class stores on `this`, and parameter properties (BMO-263)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-class-assigned-'));
    root = dir;
    await Promise.all(
      Object.entries(WORKSPACE).map(async ([rel, text]) => {
        const abs = join(dir, ...rel.split('/'));
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, text);
      }),
    );
    const memory = createMemoryStore();
    const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
    const session = await engine.connect(TARGET, { readOnly: false });
    const report = await engine.index(
      { config: { root: dir }, session, resumeFrom: null },
      () => {},
      new AbortController().signal,
    );
    graph = { ...(await memory.readAll()), warnings: report.warnings };
  });

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  const indexed = (): IndexedGraph => {
    if (graph === undefined) throw new Error('workspace not indexed');
    return graph;
  };
  /** `<file>:<1-based row> <callee>` of each CALL node, by id. */
  const places = (g: IndexedGraph): Map<string, string> =>
    new Map(
      g.nodes.flatMap((n) => {
        const loc = readNodeLocation(n);
        if (n.type !== 'CALL' || loc.state !== 'present') return [];
        const at = `${loc.value.filePath.replace('src/', '')}:${String(loc.value.range.startRow + 1)}`;
        return [[n.id, `${at} ${String(n.data?.['callee_name'])}`] as const];
      }),
    );

  it('every call has the function it runs; one that may run before the write has both', () => {
    const g = indexed();
    const at = places(g);
    expect(g.warnings).toEqual([]);
    expect(
      g.edges
        .filter((e) => e.type === 'CALLS' && e.target.startsWith('`src/'))
        .map((e) =>
          [at.get(e.source), e.target, e.data?.['status'], e.data?.['confidence']].join(' '),
        )
        .toSorted(),
    ).toEqual(
      [
        'base.ts:10 wait `src/base.ts`/Base#`wait~1`(). resolved 0.8',
        'base.ts:11 late `src/base.ts`/Base#`late~1`(). ambiguous 0.5',
        'base.ts:11 late `src/base.ts`/Base#late(). ambiguous 0.5',
        'sub.ts:6 wait `src/base.ts`/Base#`wait~1`(). resolved 0.8',
        'sub.ts:7 send `src/sub.ts`/Sub#send. resolved 0.8',
        'sub.ts:8 wait `src/base.ts`/Base#`wait~1`(). resolved 0.8',
        'sub.ts:9 late `src/base.ts`/Base#`late~1`(). ambiguous 0.5',
        'sub.ts:9 late `src/base.ts`/Base#late(). ambiguous 0.5',
        'sub.ts:10 wait `src/base.ts`/Base#wait(). resolved 0.8',
        'sub.ts:13 wait `src/base.ts`/Base#`wait~1`(). resolved 0.8',
        'sub.ts:13 go `src/sub.ts`/Sub#go(). resolved 0.8',
        'twice.ts:10 put `src/twice.ts`/f(). ambiguous 0.5',
        'twice.ts:10 put `src/twice.ts`/h(). ambiguous 0.5',
        'twice.ts:10 n `src/twice.ts`/f(). resolved 0.8',
        'off.js:4 close `src/off.js`/Off#close(). resolved 0.8',
        'off.js:7 close `src/off.js`/Off#close(). resolved 0.8',
        'cb.js:9 done `src/cb.js`/Cb#done(). resolved 0.8',
        'cb.js:11 #tick `src/cb.js`/Cb#`#tick`. resolved 0.8',
        'cb.js:16 Cb `src/cb.js`/Cb# resolved 0.9',
        'cb.js:17 done `src/cb.js`/Cb#done(). resolved 0.8',
      ].toSorted(),
    );
  });

  it('a call it cannot determine says why, and has no edge', () => {
    const g = indexed();
    const at = places(g);
    const why = (name: string): unknown[] =>
      g.nodes
        .filter((n) => n.type === 'CALL' && at.get(n.id)?.startsWith('cb.js') === true)
        .filter((n) => n.data?.['callee_name'] === name)
        .map((n) => n.data?.['resolution_reason']);
    expect([why('given'), why('none'), why('done')]).toEqual([
      ['receiver-unknown'], // a parameter: any function
      ['receiver-unknown'], // nothing is stored under it
      [undefined, 'no-definition', undefined], // the bare done() binds no stored function
    ]);
  });

  it('each stored function and each parameter property DEFINES one SYMBOL', () => {
    const g = indexed();
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    expect(
      g.edges
        .filter((e) => e.type === 'DEFINES')
        .flatMap((e) => {
          const n = byId.get(e.source);
          const isStored = n?.type === 'METHOD' && n.data?.['inline'] === true;
          return isStored || n?.type === 'MEMBER' ? [`${n.type} ${e.target}`] : [];
        })
        .toSorted(),
    ).toEqual(
      [
        'METHOD `src/base.ts`/Base#`wait~1`().',
        'METHOD `src/base.ts`/Base#`late~1`().',
        'MEMBER `src/sub.ts`/Sub#send.',
        'MEMBER `src/sub.ts`/Sub#peer.',
        'METHOD `src/cb.js`/Cb#done().',
        'MEMBER `src/cb.js`/Cb#`#tick`.',
        'METHOD `src/cb.js`/Cb#`#tick`.',
        'MEMBER `src/cb.js`/cb.',
      ].toSorted(),
    );
  });
});
