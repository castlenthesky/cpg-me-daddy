// BMO-174 (controller decisions 496 to 503): `this.m()` and `super.m()` in JavaScript classes,
// class fields and static blocks, end to end through createEngine, the memory store and ts-path, on a
// planted workspace. Every expected edge is worked out by hand from C-EXTRACT's RefSite.thisMethod,
// receiverType and receiverStatic docs, ts-path's rules 5a and 5b and ECMA-262 (a field's
// initializer runs with the instance as `this`, a static block with the class; `super` is the home
// object's prototype; an own property hides a prototype's method):
// - src/base.js exports Base (`go`, `stop`, the static `make`, the field `tick`), whose constructor
//   replaces `stop`;
// - src/view.js exports View extends Base: its own `draw` from a method, a field arrow and a callback;
//   `go` inherited and by `super` from its own override; `stop`, which Base's write hides, inherited
//   and beside Sub's own override, though Sub's `super.stop()` reads Base's prototype, where the
//   method still is; Base's field `tick`, which hides Sub's own method; `make` from a static block;
// - src/panel.ts (TypeScript) exports Panel: a field arrow, `super` past an override, and `save`, which
//   the constructor wraps after one last call of it, beside `load`, which it only binds.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GraphEdge, GraphNode } from '@cpg/model';
import { createMemoryStore } from '@cpg/sink';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEngine } from './engine';
import type { StoreTarget } from './port';

const TARGET: StoreTarget = { host: 'localhost', port: 6382, graph: 'cpg' };
const HEADLESS = { inspect: false, store: 'memory', vscode: false } as const;
const NEVER = new AbortController().signal;
const NOOP = (): void => {};

const WORKSPACE: Readonly<Record<string, string>> = {
  'src/base.js': [
    'export class Base {',
    '  tick = () => 1;',
    '  constructor(stop) {',
    '    this.stop = stop;',
    '  }',
    '  go() {}',
    '  stop() {}',
    '  static make() {}',
    '}',
    '',
  ].join('\n'),
  'src/view.js': [
    "import { Base } from './base.js';",
    'export class View extends Base {',
    '  onClick = () => this.draw();',
    '  static {',
    '    this.make();',
    '  }',
    '  draw() {',
    '    [1].forEach(() => this.draw());',
    '    this.stop();',
    '  }',
    '  go() {',
    '    super.go();',
    '  }',
    '}',
    'export class Sub extends Base {',
    '  stop() {',
    '    super.stop();',
    '  }',
    '  tick() {}',
    '  run() {',
    '    this.go();',
    '    this.stop();',
    '    this.tick();',
    '    return function () {',
    '      this.go();',
    '    };',
    '  }',
    '}',
    '',
  ].join('\n'),
  'src/panel.ts': [
    'class Frame {',
    '  open(): void {}',
    '}',
    'export class Panel extends Frame {',
    '  constructor(wrap: () => void) {',
    '    super();',
    '    this.save();',
    '    this.load = this.load.bind(this);',
    '    this.save = wrap;',
    '  }',
    '  load(): void {}',
    '  save(): void {}',
    '  open(): void {',
    '    super.open();',
    '    this.load();',
    '    this.save();',
    '  }',
    '  onOpen = (): void => this.open();',
    '}',
    '',
  ].join('\n'),
};

interface IndexedGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly warnings: readonly string[];
}

describe('this.m() and super.m() through fields, static blocks and JavaScript classes (BMO-174)', () => {
  let root: string | undefined;
  let graph: IndexedGraph | undefined;

  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-class-this-'));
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
      NOOP,
      NEVER,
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

  it('indexes with no warnings; every CALLS edge is the member the call reaches, at 0.8', () => {
    expect(indexed().warnings).toEqual([]);
    expect(
      indexed()
        .edges.filter((e) => e.type === 'CALLS')
        .map(
          (e) =>
            `${e.source.replace(':CALL:', ' ')} -> ${e.target} ${String(e.data?.['status'])} ${String(e.data?.['confidence'])}`,
        )
        .toSorted(),
    ).toEqual([
      'file:src/panel.ts Panel.constructor:1 -> `src/panel.ts`/Panel#save(). resolved 0.8',
      'file:src/panel.ts Panel.onOpen:0 -> `src/panel.ts`/Panel#open(). resolved 0.8',
      'file:src/panel.ts Panel.open:0 -> `src/panel.ts`/Frame#open(). resolved 0.8',
      'file:src/panel.ts Panel.open:1 -> `src/panel.ts`/Panel#load(). resolved 0.8',
      'file:src/view.js $root:0 -> `src/base.js`/Base#make(). resolved 0.8',
      'file:src/view.js Sub.run:0 -> `src/base.js`/Base#go(). resolved 0.8',
      'file:src/view.js Sub.run:2 -> `src/base.js`/Base#tick. resolved 0.8',
      'file:src/view.js Sub.stop:0 -> `src/base.js`/Base#stop(). resolved 0.8',
      'file:src/view.js View.draw.forEach():0 -> `src/view.js`/View#draw(). resolved 0.8',
      'file:src/view.js View.go:0 -> `src/base.js`/Base#go(). resolved 0.8',
      'file:src/view.js View.onClick:0 -> `src/view.js`/View#draw(). resolved 0.8',
    ]);
  });

  it('a method an overwriting write hides, and a rebound `this`, stay unresolved receiver-unknown', () => {
    const refused = indexed()
      .nodes.filter(
        (n) =>
          n.type === 'CALL' &&
          n.data?.['resolution_status'] === 'unresolved' &&
          n.data['resolution_reason'] === 'receiver-unknown' &&
          n.data['receiver_text'] === 'this',
      )
      .map((n) => `${n.id.replace(':CALL:', ' ')} ${String(n.data?.['callee_name'])}`)
      .toSorted();
    expect(refused).toEqual([
      'file:src/panel.ts Panel.open:2 save',
      'file:src/view.js Sub.run.$return:0 go',
      'file:src/view.js Sub.run:1 stop',
      'file:src/view.js View.draw:1 stop',
    ]);
  });
});

// Mid is between Leaf and Root, and spells four of its members as strings. Those members have no node,
// so a call that runs one has no target; it must not pass over Mid and link to Root's.
// `super.late()` reads Mid's prototype, which has no field, so Root's `late` runs (ECMA-262 13.3.7.3).
describe("a base's member with a string name (BMO-174)", () => {
  it('is the one a subclass reaches: no CALLS edge goes past it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpg-class-this-string-'));
    try {
      await writeFile(
        join(dir, 'tree.ts'),
        [
          'export class Root { go() {} stop() {} late() {} keep() {} static make() {} }',
          "export class Mid extends Root { 'go'() {} ['stop']() {} 'late' = () => 1; static 'make'() {} }",
          'export class Leaf extends Mid {',
          '  own() { this.go(); this.stop(); this.late(); this.keep(); }',
          '  up() { super.go(); super.stop(); super.late(); super.keep(); }',
          '  static all() { this.make(); super.make(); }',
          '}',
          'export function typed(mid: Mid) { mid.go(); mid.stop(); mid.late(); mid.keep(); }',
          'export interface Wide { run(): void; end(): void }',
          "export interface Near extends Wide { 'run'(): void }",
          'export function near(n: Near) { n.run(); n.end(); }',
          '',
        ].join('\n'),
      );
      const memory = createMemoryStore();
      const engine = createEngine({ version: '0', consumers: HEADLESS }, { memoryStore: memory });
      const session = await engine.connect(TARGET, { readOnly: false });
      await engine.index({ config: { root: dir }, session, resumeFrom: null }, NOOP, NEVER);
      const { nodes, edges } = await memory.readAll();
      const target = new Map(
        edges.filter((e) => e.type === 'CALLS').map((e) => [e.source, e.target]),
      );
      expect(
        nodes
          .filter((n) => n.type === 'CALL')
          .map((n) => {
            const call = `${String(n.data?.['receiver_text'])}.${String(n.data?.['callee_name'])}`;
            return `${call} ${target.get(n.id) ?? '-'}`;
          })
          .toSorted(),
      ).toEqual([
        'mid.go -',
        'mid.keep `tree.ts`/Root#keep().',
        'mid.late -',
        'mid.stop -',
        'n.end `tree.ts`/Wide#end().',
        'n.run -',
        'super.go -',
        'super.keep `tree.ts`/Root#keep().',
        'super.late `tree.ts`/Root#late().',
        'super.make -',
        'super.stop -',
        'this.go -',
        'this.keep `tree.ts`/Root#keep().',
        'this.late -',
        'this.make -',
        'this.stop -',
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
