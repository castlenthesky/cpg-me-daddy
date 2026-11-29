// U6d.1b part 1 (BMO-144; controller decisions 148, 152, 155): reading the resolution carrier.
// carrierNames, importsModuleEdges' whole-module source and type-only skip, and import-cycle over
// both. Expected values come from graph.ts's and import-cycle.ts's doc comments and the decisions,
// applied by hand to each hand-built payload. Nothing is captured from running a rule.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { carrierNames, importsModuleEdges, indexGraph, type ModuleEdgeOptions } from './graph';
import { importCycles } from './import-cycle';
import { ANALYZE_DEFAULTS } from './types';

const MOD = (file: string): string => `file:${file}:MODULE:$root`;
const IMP = (file: string, line: number): string => `file:${file}:IMPORT:$root:${String(line)}`;
const FIMP = (file: string, line: number): string => `file:${file}:IMPORT:fn:${String(line)}`;
const FN = (file: string): string => `\`${file}\`/f().`;

/** One bound name of the carrier: `[status, reason, target_module]`; `''` for a name with an edge. */
type Entry = readonly [string, string, string] | '';

interface ImportSpec {
  /** Files whose `f` a resolved IMPORTS edge reaches. */
  readonly edges?: readonly string[];
  readonly names?: readonly Entry[];
  readonly typeOnly?: boolean;
  /** The IMPORT is in METHOD `fn`'s body, not at module level. */
  readonly inFunction?: boolean;
}

class Payload {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private readonly ids = new Set<string>();

  private add(node: GraphNode): boolean {
    if (this.ids.has(node.id)) return false;
    this.ids.add(node.id);
    this.nodes.push(node);
    return true;
  }

  /** A MODULE and the METHOD `f` it DECLARES, which DEFINES FN(file). */
  module(file: string): this {
    if (!this.add({ id: MOD(file), type: 'MODULE', data: { file, range: '1:0-100:0' } }))
      return this;
    const method = `file:${file}:METHOD:f`;
    this.add({ id: method, type: 'METHOD', data: { file, range: '90:0-91:8' } });
    this.edges.push({ source: MOD(file), target: method, type: 'DECLARES' });
    this.add({ id: FN(file), type: 'SYMBOL', data: { fqn: FN(file) } });
    this.edges.push({ source: method, target: FN(file), type: 'DEFINES' });
    return this;
  }

  /** An IMPORT of `file` at `line`, declared by its MODULE (or by METHOD `fn`). */
  imp(file: string, line: number, spec: ImportSpec = {}): this {
    this.module(file);
    const id = spec.inFunction === true ? FIMP(file, line) : IMP(file, line);
    const names = spec.names ?? [];
    const pick = (i: number) => names.map((n) => (n === '' ? '' : n[i]));
    this.add({
      id,
      type: 'IMPORT',
      data: {
        file,
        range: `${String(line)}:0-${String(line)}:30`,
        is_type_only: spec.typeOnly === true,
        ...(names.length === 0
          ? {}
          : { resolution_status: pick(0), resolution_reason: pick(1), target_module: pick(2) }),
      },
    });
    let declarer = MOD(file);
    if (spec.inFunction === true) {
      declarer = `file:${file}:METHOD:fn`;
      if (this.add({ id: declarer, type: 'METHOD', data: { file, range: '80:0-85:0' } })) {
        this.edges.push({ source: MOD(file), target: declarer, type: 'DECLARES' });
      }
    }
    this.edges.push({ source: declarer, target: id, type: 'DECLARES' });
    for (const target of spec.edges ?? []) {
      this.module(target);
      this.edges.push({
        source: id,
        target: FN(target),
        type: 'IMPORTS',
        data: { status: 'resolved' },
      });
    }
    return this;
  }

  payload(): GraphPayload {
    return { seq: 0, nodes: this.nodes, edges: this.edges };
  }
}

const node = (data: Readonly<Record<string, unknown>>): GraphNode => ({
  id: 'file:a.py:IMPORT:$root:0',
  type: 'IMPORT',
  data,
});

describe('carrierNames (decision 155)', () => {
  it("one per non-empty status entry, in index order, with that index's reason and target", () => {
    const got = carrierNames(
      node({
        resolution_status: ['', 'unresolved', 'unresolved', ''],
        resolution_reason: ['', 'module-binding', 'no-resolver', ''],
        target_module: ['', 'b.py', '', ''],
      }),
    );
    expect(got).toStrictEqual([
      { index: 1, status: 'unresolved', reason: 'module-binding', targetModule: 'b.py' },
      { index: 2, status: 'unresolved', reason: 'no-resolver', targetModule: '' },
    ]);
  });

  it("a non-string status is no name; a missing or non-string reason or target is ''", () => {
    const got = carrierNames(
      node({ resolution_status: ['unresolved', 5, null, 'external'], target_module: [7] }),
    );
    expect(got).toStrictEqual([
      { index: 0, status: 'unresolved', reason: '', targetModule: '' },
      { index: 3, status: 'external', reason: '', targetModule: '' },
    ]);
  });

  it.each([
    ['no resolution_status', {}],
    ['a scalar resolution_status (a CALL carrier)', { resolution_status: 'unresolved' }],
    ['no data', undefined],
  ] as const)('%s: none', (_label, data) => {
    const imp: GraphNode =
      data === undefined ? { id: 'x', type: 'IMPORT' } : { id: 'x', type: 'IMPORT', data };
    expect(carrierNames(imp)).toEqual([]);
  });
});

const UNR = (reason: string, target = ''): Entry => ['unresolved', reason, target];

/**
 * a.py's IMPORTs, one per carrier shape (lines on the left), and one in a function.
 */
function shapes(): Payload {
  return (
    new Payload()
      .module('b.py')
      .module('c.py')
      .module('d.py')
      .module('e.py')
      .module('f.py')
      /* 1 */ .imp('a.py', 1, { names: [UNR('module-binding', 'b.py')] })
      /* 2 */ .imp('a.py', 2, { names: [UNR('module-not-found')] })
      /* 3 */ .imp('a.py', 3, { edges: ['c.py'], names: ['', UNR('name-not-exported', 'c.py')] })
      /* 4 */ .imp('a.py', 4, {
        names: [UNR('module-binding', 'd.py'), UNR('module-binding', 'd.py')],
      })
      /* 5 */ .imp('a.py', 5, { names: [UNR('name-not-exported', 'a.py')] })
      /* 6 */ .imp('a.py', 6, { names: [UNR('module-binding', 'zz.py')] })
      /* 7 */ .imp('a.py', 7, { names: [['resolved', '', '']] })
      /* 8 */ .imp('a.py', 8)
      /* 9 */ .imp('a.py', 9, { typeOnly: true, names: [UNR('module-binding', 'e.py')] })
      /* f */ .imp('a.py', 1, { inFunction: true, names: [UNR('module-binding', 'f.py')] })
  );
}
const edge = (to: string, via: string) => ({ from: MOD('a.py'), to: MOD(to), via });
const run = (scope: 'module-level' | 'any', options?: ModuleEdgeOptions) =>
  importsModuleEdges(indexGraph(shapes().payload()), scope, options);

describe('importsModuleEdges: the carrier (decisions 148, 152, 155)', () => {
  it('without options: the IMPORTS edges, and each carrier name counted by its reason', () => {
    expect(run('module-level')).toStrictEqual({
      edges: [edge('c.py', IMP('a.py', 3))],
      skipped: {
        'module-binding': 5,
        'module-not-found': 1,
        'name-not-exported': 2,
        resolved: 1,
        'no-edge': 1,
      },
    });
  });

  it('wholeModule and skipTypeOnly (import-cycle): a target_module edge, deduped; type-only left out', () => {
    expect(run('module-level', { wholeModule: true, skipTypeOnly: true })).toStrictEqual({
      edges: [
        edge('b.py', IMP('a.py', 1)),
        edge('c.py', IMP('a.py', 3)),
        edge('d.py', IMP('a.py', 4)),
      ],
      skipped: {
        'module-not-found': 1,
        'no-module': 1,
        resolved: 1,
        'no-edge': 1,
        'type-only': 1,
      },
    });
  });

  it('wholeModule alone: the type-only IMPORT gives its edge too', () => {
    expect(run('module-level', { wholeModule: true })).toStrictEqual({
      edges: [
        edge('b.py', IMP('a.py', 1)),
        edge('c.py', IMP('a.py', 3)),
        edge('d.py', IMP('a.py', 4)),
        edge('e.py', IMP('a.py', 9)),
      ],
      skipped: { 'module-not-found': 1, 'no-module': 1, resolved: 1, 'no-edge': 1 },
    });
  });

  it('skipTypeOnly alone: the type-only IMPORT counts type-only, not its names', () => {
    expect(run('module-level', { skipTypeOnly: true }).skipped).toStrictEqual({
      'module-binding': 4,
      'module-not-found': 1,
      'name-not-exported': 2,
      resolved: 1,
      'no-edge': 1,
      'type-only': 1,
    });
  });

  it("'any': the function-level IMPORT's names are read too, after a.py's module-level ones", () => {
    const got = run('any', { wholeModule: true, skipTypeOnly: true });
    expect(got.edges.at(-1)).toStrictEqual(edge('f.py', FIMP('a.py', 1)));
    expect(got.edges).toHaveLength(4);
  });
});

describe('import-cycle over whole-module and type-only imports (decisions 148, 152)', () => {
  it('a cycle that closes only through target_module names', () => {
    const payload = new Payload()
      .imp('x.py', 1, { names: [UNR('module-binding', 'y.py')] })
      .imp('y.py', 2, { names: [UNR('module-binding', 'x.py')] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: x.py -> y.py -> x.py',
          file: 'x.py',
          range: { startRow: 0, startColumn: 0, endRow: 0, endColumn: 30 },
          nodeIds: [IMP('x.py', 1), MOD('x.py'), MOD('y.py')],
        },
      ],
      skipped: { IMPORTS: {} },
    });
  });

  it('one hop of each source; the first hop at its least IMPORT, whichever source gives it', () => {
    const payload = new Payload()
      .imp('p.py', 5, { edges: ['q.py'] })
      .imp('p.py', 2, { names: [UNR('module-binding', 'q.py')] })
      .imp('q.py', 3, { names: ['', UNR('name-not-exported', 'p.py')], edges: ['r.py'] })
      .payload();
    const { findings } = importCycles(payload, ANALYZE_DEFAULTS);
    expect(findings.map((f) => [f.message, f.nodeIds[0]])).toEqual([
      ['import cycle: p.py -> q.py -> p.py', IMP('p.py', 2)],
    ]);
  });

  it('a cycle that closes only through a type-only import is no cycle, and is tallied', () => {
    const payload = new Payload()
      .imp('r.py', 1, { edges: ['s.py'] })
      .imp('s.py', 3, { typeOnly: true, edges: ['r.py'] })
      .imp('s.py', 4, { typeOnly: true, names: [UNR('module-binding', 'r.py')] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: { 'type-only': 2 } },
    });
  });
});
