// U6d.1b part 1 (BMO-144; controller decisions 148, 152, 155): reading the resolution carrier.
// carrierNames, importsModuleEdges' whole-module source and type-only skip, and import-cycle over
// both. Expected values come from graph.ts's and import-cycle.ts's doc comments and the decisions,
// applied by hand to each hand-built payload. Nothing is captured from running a rule.

import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import {
  carrierNames,
  edgelessKey,
  importsModuleEdges,
  indexGraph,
  type ModuleEdgeOptions,
} from './graph';
import { hubs } from './hub';
import { importCycles } from './import-cycle';
import { moduleGraph } from './projection';
import { ANALYZE_DEFAULTS, type AnalyzeConfig } from './types';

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

// Post-merge (sprint 54, after U6d.1c landed): the brief asks hub's tallies by reason too. hub's
// IMPORTS tally reads importsModuleEdges (above); its CALLS tally reads a CALL's own carrier.
const callNode = (data?: Readonly<Record<string, unknown>>): GraphNode =>
  data === undefined ? { id: 'c', type: 'CALL' } : { id: 'c', type: 'CALL', data };

describe("edgelessKey and hub's CALLS tally (decisions 146, 148)", () => {
  it.each([
    [
      'a reason',
      { resolution_status: 'unresolved', resolution_reason: 'no-definition' },
      'no-definition',
    ],
    ['a status alone', { resolution_status: 'external' }, 'external'],
    ['an empty reason', { resolution_status: 'unresolved', resolution_reason: '' }, 'unresolved'],
    [
      'a non-string reason',
      { resolution_status: 'unresolved', resolution_reason: 3 },
      'unresolved',
    ],
    ['no carrier', { file: 'a.py' }, 'no-edge'],
    // Post-implementation (sabotage hub #4): an empty status is no carrier either.
    ['an empty status and no reason', { resolution_status: '' }, 'no-edge'],
    ['a non-string status', { resolution_status: ['unresolved'] }, 'no-edge'],
    ['no data', undefined, 'no-edge'],
  ] as const)('%s: %s', (_label, data, key) => {
    expect(edgelessKey(callNode(data))).toBe(key);
  });

  it('hub counts each CALL with no CALLS edge by its carrier', () => {
    const p = new Payload().module('a.py');
    const add = (n: number, data: Readonly<Record<string, unknown>>) => {
      const id = `file:a.py:CALL:$root:${String(n)}`;
      p.nodes.push({
        id,
        type: 'CALL',
        data: { file: 'a.py', range: `${String(n)}:0-${String(n)}:9`, ...data },
      });
      p.edges.push({ source: id, target: MOD('a.py'), type: 'IN_SCOPE' });
    };
    add(1, { resolution_status: 'unresolved', resolution_reason: 'no-definition' });
    add(2, { resolution_status: 'unresolved', resolution_reason: 'receiver-unknown' });
    add(3, { resolution_status: 'unresolved', resolution_reason: 'no-definition' });
    add(4, {});
    expect(hubs(p.payload(), ANALYZE_DEFAULTS).skipped.CALLS).toStrictEqual({
      'no-definition': 2,
      'receiver-unknown': 1,
      'no-edge': 1,
    });
  });
});

// ── BMO-221 (decisions 366, 368, 377): deferred dynamic imports in importsModuleEdges & import-cycle ──

const MOD_SYM = (file: string): string => `\`${file}\`/`;

interface DynamicImportOpts {
  readonly id?: string;
  readonly inFunction?: boolean;
  readonly isDynamic?: boolean;
  readonly isDeferred?: boolean;
  readonly typeOnly?: boolean;
  readonly mainOnly?: boolean;
  readonly edges?: readonly string[];
  readonly names?: readonly Entry[];
  readonly loads?: readonly string[];
}

class DynamicPayload {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];
  private readonly ids = new Set<string>();

  private add(item: GraphNode): boolean {
    if (this.ids.has(item.id)) return false;
    this.ids.add(item.id);
    this.nodes.push(item);
    return true;
  }

  module(file: string): this {
    if (
      !this.add({ id: MOD(file), type: 'MODULE', name: file, data: { file, range: '1:0-100:0' } })
    )
      return this;
    this.add({ id: MOD_SYM(file), type: 'SYMBOL', data: { fqn: MOD_SYM(file) } });
    this.edges.push({ source: MOD(file), target: MOD_SYM(file), type: 'DEFINES' });
    const method = `file:${file}:METHOD:f`;
    this.add({ id: method, type: 'METHOD', name: 'f', data: { file, range: '90:0-91:8' } });
    this.edges.push({ source: MOD(file), target: method, type: 'DECLARES' });
    this.add({ id: FN(file), type: 'SYMBOL', data: { fqn: FN(file) } });
    this.edges.push({ source: method, target: FN(file), type: 'DEFINES' });
    return this;
  }

  imp(file: string, line: number, opts: DynamicImportOpts = {}): this {
    this.module(file);
    const id = opts.id ?? (opts.inFunction === true ? FIMP(file, line) : IMP(file, line));
    const names = opts.names ?? [];
    const pick = (i: number) => names.map((n) => (n === '' ? '' : n[i]));
    this.add({
      id,
      type: 'IMPORT',
      data: {
        file,
        range: `${String(line)}:0-${String(line)}:30`,
        is_type_only: opts.typeOnly === true,
        ...(opts.mainOnly === true ? { is_main_only: true } : {}),
        ...(opts.isDynamic === true ? { is_dynamic: true } : {}),
        ...(opts.isDeferred === true ? { is_deferred: true } : {}),
        ...(names.length === 0
          ? {}
          : { resolution_status: pick(0), resolution_reason: pick(1), target_module: pick(2) }),
      },
    });
    let declarer = MOD(file);
    if (opts.inFunction === true) {
      declarer = `file:${file}:METHOD:fn`;
      if (
        this.add({ id: declarer, type: 'METHOD', name: 'fn', data: { file, range: '80:0-85:0' } })
      )
        this.edges.push({ source: MOD(file), target: declarer, type: 'DECLARES' });
    }
    this.edges.push({ source: declarer, target: id, type: 'DECLARES' });
    for (const target of opts.edges ?? []) {
      this.module(target);
      this.edges.push({
        source: id,
        target: FN(target),
        type: 'IMPORTS',
        data: { status: 'resolved' },
      });
    }
    for (const target of opts.loads ?? []) {
      this.module(target);
      this.edges.push({ source: id, target: MOD_SYM(target), type: 'LOADS' });
    }
    return this;
  }

  payload(): GraphPayload {
    return { seq: 0, nodes: this.nodes, edges: this.edges };
  }
}

const WHOLE = (target: string): Entry => UNR('module-binding', target);

const lineRange = (line: number) => ({
  startRow: line - 1,
  startColumn: 0,
  endRow: line - 1,
  endColumn: 30,
});

const withCycleSeverity = (severity: 'error' | 'warning' | 'info'): AnalyzeConfig => ({
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    'import-cycle': { enabled: true, severity },
  },
});

const withHubMin1: AnalyzeConfig = {
  rules: {
    ...ANALYZE_DEFAULTS.rules,
    hub: { ...ANALYZE_DEFAULTS.rules.hub, severity: 'warning', top: 10, minCount: 1 },
  },
};

describe('importsModuleEdges: deferred dynamic imports (BMO-221, decision 368)', () => {
  it('with deferred: true, reads deferred IMPORTs whatever container, tags edges deferred: true across all three sources, counts dynamic-import once and nothing else', () => {
    const payload = new DynamicPayload()
      .module('b.ts')
      .module('c.ts')
      .module('d.ts')
      .module('e.ts')
      .module('f.ts')
      // METHOD-declared deferred IMPORT via IMPORTS edge
      .imp('a.ts', 1, { inFunction: true, isDynamic: true, isDeferred: true, edges: ['b.ts'] })
      // METHOD-declared deferred IMPORT via carrier target_module
      .imp('a.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('c.ts')],
      })
      // METHOD-declared deferred IMPORT via LOADS edge
      .imp('a.ts', 3, { inFunction: true, isDynamic: true, isDeferred: true, loads: ['d.ts'] })
      // Deferred IMPORT with no edges and no carrier: counts dynamic-import once, NOT no-edge
      .imp('a.ts', 4, { inFunction: true, isDynamic: true, isDeferred: true })
      // Deferred IMPORT with unresolved carrier: counts dynamic-import once, NOT module-not-found
      .imp('a.ts', 5, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [UNR('module-not-found')],
      })
      // Non-deferred MODULE-declared dynamic IMPORT: ordinary edge (no deferred key), not counted
      .imp('a.ts', 6, { isDynamic: true, names: [WHOLE('e.ts')] })
      // type-only and main-only skips still come before deferred
      .imp('a.ts', 7, { typeOnly: true, isDeferred: true, names: [WHOLE('f.ts')] })
      .imp('a.ts', 8, { mainOnly: true, isDeferred: true, names: [WHOLE('f.ts')] })
      .payload();

    const got = importsModuleEdges(indexGraph(payload), 'module-level', {
      wholeModule: true,
      loads: true,
      skipTypeOnly: true,
      skipMainOnly: true,
      deferred: true,
    });
    expect(got).toStrictEqual({
      edges: [
        { from: MOD('a.ts'), to: MOD('b.ts'), via: FIMP('a.ts', 1), deferred: true },
        { from: MOD('a.ts'), to: MOD('c.ts'), via: FIMP('a.ts', 2), deferred: true },
        { from: MOD('a.ts'), to: MOD('d.ts'), via: FIMP('a.ts', 3), deferred: true },
        { from: MOD('a.ts'), to: MOD('e.ts'), via: IMP('a.ts', 6) },
      ],
      skipped: { 'dynamic-import': 5, 'type-only': 1, 'main-only': 1 },
    });
  });

  it('without deferred: true, METHOD-declared deferred IMPORT is unread at module-level and MODULE-declared deferred gives ordinary edges with no dynamic-import count', () => {
    const payload = new DynamicPayload()
      .module('b.ts')
      .module('c.ts')
      .imp('a.ts', 1, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .imp('a.ts', 2, { isDynamic: true, isDeferred: true, names: [WHOLE('c.ts')] })
      .payload();

    expect(
      importsModuleEdges(indexGraph(payload), 'module-level', { wholeModule: true }),
    ).toStrictEqual({
      edges: [{ from: MOD('a.ts'), to: MOD('c.ts'), via: IMP('a.ts', 2) }],
      skipped: {},
    });
  });

  // Round two (review): a MODULE-declared deferred IMPORT (an inline arrow at module level) is deferred
  // too: deferral is the IMPORT's is_deferred, never its container.
  it('with deferred: true, a MODULE-declared is_deferred IMPORT gives deferred edges and counts dynamic-import', () => {
    const payload = new DynamicPayload()
      .module('b.ts')
      .imp('a.ts', 1, { isDynamic: true, isDeferred: true, names: [WHOLE('b.ts')] })
      .payload();
    expect(
      importsModuleEdges(indexGraph(payload), 'module-level', {
        wholeModule: true,
        deferred: true,
      }),
    ).toStrictEqual({
      edges: [{ from: MOD('a.ts'), to: MOD('b.ts'), via: IMP('a.ts', 1), deferred: true }],
      skipped: { 'dynamic-import': 1 },
    });
  });
  // GUARD: hub and centrality (moduleGraph) keep every dynamic import (module-level and deferred).
  it('GUARD: hub and moduleGraph keep every dynamic import with no dynamic-import skip', () => {
    const payload = new DynamicPayload()
      .module('b.ts')
      .module('c.ts')
      .imp('a.ts', 1, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
        loads: ['b.ts'],
      })
      .imp('a.ts', 2, { isDynamic: true, names: [WHOLE('c.ts')], loads: ['c.ts'] })
      .payload();

    const proj = moduleGraph(indexGraph(payload));
    // a.ts 0 -> b.ts 1, c.ts 2
    expect(proj.nodes.map((n) => n.id)).toStrictEqual([MOD('a.ts'), MOD('b.ts'), MOD('c.ts')]);
    expect(proj.out).toStrictEqual([[1, 2], [], []]);
    expect(proj.skipped).toStrictEqual({ IMPORTS: {} });

    const hubOutcome = hubs(payload, withHubMin1);
    expect(hubOutcome.findings.map((f) => f.message)).toStrictEqual([
      'module a.ts: fan-out 2 (modules it imports)',
      'module b.ts: fan-in 1 (modules that import it)',
      'module c.ts: fan-in 1 (modules that import it)',
    ]);
    expect(hubOutcome.skipped.IMPORTS).toStrictEqual({ 'module-binding': 2 });
  });
});

describe('import-cycle: deferred dynamic imports (BMO-221, decisions 368, 377)', () => {
  it('(1) a -> b static, b ~> a deferred (METHOD-declared): no warning, one info finding at b IMPORT, dynamic-import 1', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message: 'deferred import cycle: a.ts -> b.ts ~> a.ts',
          file: 'b.ts',
          range: lineRange(2),
          nodeIds: [FIMP('b.ts', 2), MOD('a.ts'), MOD('b.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 1 } },
    });
  });

  it('(2) top-level await load-time dynamic import (no is_deferred): warning as any static cycle, no info, no dynamic-import count', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { isDynamic: true, names: [WHOLE('a.ts')] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: a.ts -> b.ts -> a.ts',
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [IMP('a.ts', 1), MOD('a.ts'), MOD('b.ts')],
        },
      ],
      skipped: { IMPORTS: {} },
    });
  });

  it('(3) deferred-only a ~> b and b ~> a: info at least anchor (a.ts, b.ts), dynamic-import 2', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .imp('b.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message: 'deferred import cycle: a.ts ~> b.ts ~> a.ts',
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [FIMP('a.ts', 1), MOD('a.ts'), MOD('b.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 2 } },
    });
  });

  it('(4) mixed static cycle a <-> b plus b ~> c deferred and c -> a static: warning and info, sorted, dynamic-import 1', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { edges: ['a.ts'] })
      .imp('b.ts', 3, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('c.ts')],
      })
      .imp('c.ts', 4, { edges: ['a.ts'] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: a.ts -> b.ts -> a.ts',
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [IMP('a.ts', 1), MOD('a.ts'), MOD('b.ts')],
        },
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message: 'deferred import cycle: a.ts -> b.ts ~> c.ts -> a.ts',
          file: 'b.ts',
          range: lineRange(3),
          nodeIds: [FIMP('b.ts', 3), MOD('a.ts'), MOD('b.ts'), MOD('c.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 1 } },
    });
  });

  // Round two (review): the inline-arrow shape, a deferred IMPORT the MODULE declares, closes only a
  // deferred cycle.
  it('(1b) a -> b static, b ~> a deferred and MODULE-declared: no warning, one info finding', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { isDynamic: true, isDeferred: true, names: [WHOLE('a.ts')] })
      .payload();
    const outcome = importCycles(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => [f.severity, f.message, f.nodeIds])).toStrictEqual([
      [
        'info',
        'deferred import cycle: a.ts -> b.ts ~> a.ts',
        [IMP('b.ts', 2), MOD('a.ts'), MOD('b.ts')],
      ],
    ]);
    expect(outcome.skipped).toStrictEqual({ IMPORTS: { 'dynamic-import': 1 } });
  });
  // Round two (review): a hop with both a load-time and a deferred edge is written ' -> '.
  it('(4b) case (4) plus c ~> a deferred beside the static c -> a: the c -> a hop stays ->', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { edges: ['a.ts'] })
      .imp('b.ts', 3, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('c.ts')],
      })
      .imp('c.ts', 4, { edges: ['a.ts'] })
      .imp('c.ts', 5, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    const outcome = importCycles(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings.map((f) => [f.severity, f.message, f.nodeIds])).toStrictEqual([
      ['warning', 'import cycle: a.ts -> b.ts -> a.ts', [IMP('a.ts', 1), MOD('a.ts'), MOD('b.ts')]],
      [
        'info',
        'deferred import cycle: a.ts -> b.ts ~> c.ts -> a.ts',
        [FIMP('b.ts', 3), MOD('a.ts'), MOD('b.ts'), MOD('c.ts')],
      ],
    ]);
    expect(outcome.skipped).toStrictEqual({ IMPORTS: { 'dynamic-import': 2 } });
  });
  it('(5) redundant deferred b ~> a on static cycle a <-> b: warning only, dynamic-import 1', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { edges: ['a.ts'] })
      .imp('b.ts', 3, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: a.ts -> b.ts -> a.ts',
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [IMP('a.ts', 1), MOD('a.ts'), MOD('b.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 1 } },
    });
  });

  it('(6) component larger than cycle (a -> b, b ~> a, b -> c, c ~> b): anchor (b.ts, a.ts), component suffix, dynamic-import 2', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .imp('b.ts', 3, { edges: ['c.ts'] })
      .imp('c.ts', 4, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message:
            "deferred import cycle: a.ts -> b.ts ~> a.ts (3 modules in the cycle's component: a.ts, b.ts, c.ts)",
          file: 'b.ts',
          range: lineRange(2),
          nodeIds: [FIMP('b.ts', 2), MOD('a.ts'), MOD('b.ts'), MOD('c.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 2 } },
    });
  });

  it('(7) config severity error applies to the warning; the deferred cycle finding stays info', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { edges: ['a.ts'] })
      .imp('b.ts', 3, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('c.ts')],
      })
      .imp('c.ts', 4, { edges: ['a.ts'] })
      .payload();
    const outcome = importCycles(payload, withCycleSeverity('error'));
    expect(outcome.findings.map((f) => [f.severity, f.message])).toStrictEqual([
      ['error', 'import cycle: a.ts -> b.ts -> a.ts'],
      ['info', 'deferred import cycle: a.ts -> b.ts ~> c.ts -> a.ts'],
    ]);
  });

  it('multiple deferred IMPORTs on the anchor hop: locates at the least located one', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 5, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .imp('b.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    const outcome = importCycles(payload, ANALYZE_DEFAULTS);
    expect(outcome.findings).toStrictEqual([
      {
        ruleId: 'import-cycle',
        severity: 'info',
        message: 'deferred import cycle: a.ts -> b.ts ~> a.ts',
        file: 'b.ts',
        range: lineRange(2),
        nodeIds: [FIMP('b.ts', 2), MOD('a.ts'), MOD('b.ts')],
      },
    ]);
    expect(outcome.skipped).toStrictEqual({ IMPORTS: { 'dynamic-import': 2 } });
  });
});

// Post-implementation sabotage gaps (sprint 9I, BMO-221): each case below kills a mutant the RED tests
// let through; expected values worked by hand from importsModuleEdges' and importCycles' doc comments.
describe('deferred dynamic imports: sabotage gaps (BMO-221)', () => {
  it('a deferred IMPORT counts dynamic-import alone: no no-definer, no-module or loads-no-module', () => {
    const p = new DynamicPayload().imp('a.ts', 1, {
      inFunction: true,
      isDynamic: true,
      isDeferred: true,
      names: [WHOLE('ghost.ts')],
    });
    p.nodes.push({ id: 'orphan', type: 'SYMBOL', data: { fqn: 'orphan' } });
    p.edges.push(
      { source: FIMP('a.ts', 1), target: 'orphan', type: 'IMPORTS', data: { status: 'resolved' } },
      { source: FIMP('a.ts', 1), target: 'orphan', type: 'LOADS' },
    );
    expect(
      importsModuleEdges(indexGraph(p.payload()), 'module-level', {
        wholeModule: true,
        loads: true,
        deferred: true,
      }),
    ).toStrictEqual({ edges: [], skipped: { 'dynamic-import': 1 } });
  });

  it('a deferred edge inside one load-time component is no lazy hop: the anchor is c ~> d', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, { edges: ['c.ts'] })
      .imp('c.ts', 3, { edges: ['a.ts'] })
      .imp('a.ts', 4, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('c.ts')],
      })
      .imp('c.ts', 5, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('d.ts')],
      })
      .imp('d.ts', 6, { edges: ['a.ts'] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'warning',
          message: 'import cycle: a.ts -> b.ts -> c.ts -> a.ts',
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [IMP('a.ts', 1), MOD('a.ts'), MOD('b.ts'), MOD('c.ts')],
        },
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message:
            "deferred import cycle: a.ts ~> c.ts ~> d.ts -> a.ts (4 modules in the cycle's component: a.ts, b.ts, c.ts, d.ts)",
          file: 'c.ts',
          range: lineRange(5),
          nodeIds: [FIMP('c.ts', 5), MOD('a.ts'), MOD('c.ts'), MOD('d.ts'), MOD('b.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 2 } },
    });
  });

  it('a deferred edge beside a load-time edge on the same pair is no lazy hop: the anchor is b ~> a', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('a.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .imp('b.ts', 3, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message: 'deferred import cycle: a.ts -> b.ts ~> a.ts',
          file: 'b.ts',
          range: lineRange(3),
          nodeIds: [FIMP('b.ts', 3), MOD('a.ts'), MOD('b.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 2 } },
    });
  });

  it('two shortest paths back: the BFS visits targets in file order, so the cycle runs through c.ts', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .imp('b.ts', 2, { edges: ['c.ts'] })
      .imp('b.ts', 3, { edges: ['d.ts'] })
      .imp('c.ts', 4, { edges: ['a.ts'] })
      .imp('d.ts', 5, { edges: ['a.ts'] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message:
            "deferred import cycle: a.ts ~> b.ts -> c.ts -> a.ts (4 modules in the cycle's component: a.ts, b.ts, c.ts, d.ts)",
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [FIMP('a.ts', 1), MOD('a.ts'), MOD('b.ts'), MOD('c.ts'), MOD('d.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 1 } },
    });
  });
});

// Post-implementation coverage gaps (sprint 9I, BMO-221): behaviour importCycles' doc comment states
// that no case reached (the gate's branch threshold found them); expected values worked by hand.
describe('import-cycle deferred findings: coverage gaps (BMO-221)', () => {
  it('an anchor hop whose deferred IMPORT has no location gives no finding', () => {
    const built = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    const payload: GraphPayload = {
      ...built,
      nodes: built.nodes.map((n) => {
        if (n.id !== FIMP('b.ts', 2)) return n;
        const { range: _range, ...data } = n.data ?? {};
        return { ...n, data };
      }),
    };
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: { 'dynamic-import': 1 } },
    });
  });

  it('the least located deferred IMPORT first in payload order stays the location', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, { edges: ['b.ts'] })
      .imp('b.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .imp('b.ts', 5, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('a.ts')],
      })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS).findings).toStrictEqual([
      {
        ruleId: 'import-cycle',
        severity: 'info',
        message: 'deferred import cycle: a.ts -> b.ts ~> a.ts',
        file: 'b.ts',
        range: lineRange(2),
        nodeIds: [FIMP('b.ts', 2), MOD('a.ts'), MOD('b.ts')],
      },
    ]);
  });

  it('two lazy hops from a.ts: the anchor is the one to the lesser file, located on its own IMPORT', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .imp('a.ts', 2, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('c.ts')],
      })
      .imp('b.ts', 3, { edges: ['a.ts'] })
      .imp('c.ts', 4, { edges: ['a.ts'] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message:
            "deferred import cycle: a.ts ~> b.ts -> a.ts (3 modules in the cycle's component: a.ts, b.ts, c.ts)",
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [FIMP('a.ts', 1), MOD('a.ts'), MOD('b.ts'), MOD('c.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 2 } },
    });
  });

  it('the BFS back skips a module it has met and an edge that leaves the component', () => {
    const payload = new DynamicPayload()
      .imp('a.ts', 1, {
        inFunction: true,
        isDynamic: true,
        isDeferred: true,
        names: [WHOLE('b.ts')],
      })
      .imp('b.ts', 2, { edges: ['c.ts'] })
      .imp('b.ts', 3, { edges: ['d.ts'] })
      .imp('c.ts', 4, { edges: ['d.ts'] })
      .imp('d.ts', 5, { edges: ['a.ts'] })
      .imp('d.ts', 6, { edges: ['e.ts'] })
      .payload();
    expect(importCycles(payload, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [
        {
          ruleId: 'import-cycle',
          severity: 'info',
          message:
            "deferred import cycle: a.ts ~> b.ts -> d.ts -> a.ts (4 modules in the cycle's component: a.ts, b.ts, c.ts, d.ts)",
          file: 'a.ts',
          range: lineRange(1),
          nodeIds: [FIMP('a.ts', 1), MOD('a.ts'), MOD('b.ts'), MOD('d.ts'), MOD('c.ts')],
        },
      ],
      skipped: { IMPORTS: { 'dynamic-import': 1 } },
    });
  });
});
