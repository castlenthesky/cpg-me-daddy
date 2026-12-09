// BMO-204 (controller decisions 354 and 354a): importsModuleEdges' `loads` source and hub's module
// fan-in counting the statements that load a package __init__. Expected values are worked by hand
// from graph.ts's and hub.ts's docs over the payload below, never captured from running code. In
// CPython, `from pkg import f` and `import pkg.impl` both run pkg/__init__.py, so pkg/__init__.py's
// MODULE has three importers (app, use, tool), where IMPORTS alone gives it none.
import type { GraphEdge, GraphNode, GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { importsModuleEdges, indexGraph } from './graph';
import { hubs } from './hub';
import { importCycles } from './import-cycle';
import { ANALYZE_DEFAULTS, type AnalyzeConfig, type Finding } from './types';

const INIT = 'pkg/__init__.py';
const IMPL = 'pkg/impl.py';
const MOD = (file: string) => `M:${file}`;
const SYM = (ref: string) => `S:${ref}`;
const F = `${IMPL}#f`;

const nodes: GraphNode[] = [];
const edges: GraphEdge[] = [];
const edge = (source: string, type: string, target: string, status?: string) => {
  edges.push(
    status === undefined ? { source, target, type } : { source, target, type, data: { status } },
  );
};
for (const file of [INIT, IMPL, 'app.py', 'use.py', 'tool.py']) {
  nodes.push({ id: MOD(file), type: 'MODULE', name: file, data: { file, range: '1:0-300:0' } });
  nodes.push({ id: SYM(file), type: 'SYMBOL', data: { fqn: `\`${file}\`/` } });
  edge(MOD(file), 'DEFINES', SYM(file));
}
nodes.push({
  id: F,
  type: 'METHOD',
  name: 'f',
  data: { file: IMPL, range: '1:0-2:0', name_range: '1:4-1:5' },
});
nodes.push({ id: SYM(F), type: 'SYMBOL', data: { fqn: '`pkg/impl.py`/f().' } });
edge(MOD(IMPL), 'DECLARES', F);
edge(F, 'DEFINES', SYM(F));
let serial = 0;
/** An IMPORT its file's MODULE DECLARES, then its edges: `imports` (resolved) and `loads`. */
function imp(
  file: string,
  imports: readonly string[],
  loads: readonly string[],
  data: Record<string, unknown> = {},
) {
  serial += 1;
  const id = `I${String(serial)}`;
  nodes.push({
    id,
    type: 'IMPORT',
    data: { file, range: `${String(serial)}:0-${String(serial)}:20`, ...data },
  });
  edge(MOD(file), 'DECLARES', id);
  for (const ref of imports) edge(id, 'IMPORTS', SYM(ref), 'resolved');
  for (const ref of loads) edge(id, 'LOADS', SYM(ref));
}
imp('app.py', [F], [INIT]); // I1: from pkg import f
imp('use.py', [], [INIT, IMPL], {
  // I2: import pkg.impl, a whole-module binding the carrier answers
  bound_names: ['pkg'],
  bound_imports: [''],
  resolution_status: ['unresolved'],
  resolution_reason: ['module-binding'],
  target_module: [IMPL],
});
imp('tool.py', [F], [INIT, INIT]); // I3: from pkg import f, LOADS init twice in the payload
imp(INIT, [F], [IMPL]); // I4: the package's own from .impl import f
imp('tool.py', [], ['tool.py']); // I5: a LOADS edge to its own module: no edge, no count
imp('app.py', [], [F]); // I6: a LOADS edge to a SYMBOL a METHOD defines (never written)
const PAYLOAD: GraphPayload = { seq: 0, nodes, edges };

const edgeLines = (loads: boolean): string[] =>
  importsModuleEdges(indexGraph(PAYLOAD), 'any', loads ? { loads } : {}).edges.map(
    (e) => `${e.via} ${e.from} -> ${e.to}`,
  );

describe('importsModuleEdges: the loads source', () => {
  it('each LOADS edge to a MODULE other than the importer gives an edge, after the IMPORTS ones, deduped per IMPORT', () => {
    expect(edgeLines(true)).toStrictEqual([
      `I1 ${MOD('app.py')} -> ${MOD(IMPL)}`,
      `I1 ${MOD('app.py')} -> ${MOD(INIT)}`,
      `I2 ${MOD('use.py')} -> ${MOD(INIT)}`,
      `I2 ${MOD('use.py')} -> ${MOD(IMPL)}`,
      `I3 ${MOD('tool.py')} -> ${MOD(IMPL)}`,
      `I3 ${MOD('tool.py')} -> ${MOD(INIT)}`,
      `I4 ${MOD(INIT)} -> ${MOD(IMPL)}`,
    ]);
  });

  it('without the option, LOADS gives nothing (import-cycle reads IMPORTS and the carrier alone)', () => {
    expect(edgeLines(false)).toStrictEqual([
      `I1 ${MOD('app.py')} -> ${MOD(IMPL)}`,
      `I3 ${MOD('tool.py')} -> ${MOD(IMPL)}`,
      `I4 ${MOD(INIT)} -> ${MOD(IMPL)}`,
    ]);
  });

  // Round two (review): without the option a LOADS edge does not spare an IMPORT from no-edge: I5
  // and I6 have no IMPORTS edge and no carrier name; I2's carrier counts module-binding.
  it('without the option, an IMPORT whose only edges are LOADS counts no-edge', () => {
    const { skipped } = importsModuleEdges(indexGraph(PAYLOAD), 'any', {});
    expect(skipped).toStrictEqual({ 'module-binding': 1, 'no-edge': 2 });
  });

  it('tallies a LOADS target no MODULE defines; an IMPORT with a LOADS edge is not no-edge', () => {
    const { skipped } = importsModuleEdges(indexGraph(PAYLOAD), 'any', { loads: true });
    expect(skipped).toStrictEqual({ 'module-binding': 1, 'loads-no-module': 1 });
  });
});

// Round two (review): a.py and b.py load each other and import nothing by name. With the option the
// module graph has the cycle; import-cycle does not set it (decision 354a Q4), so it finds none.
describe('import-cycle: a cycle only LOADS closes is no finding (decision 354a Q4)', () => {
  const cycleNodes: GraphNode[] = [];
  const cycleEdges: GraphEdge[] = [];
  for (const [file, other, row] of [
    ['a.py', 'b.py', 1],
    ['b.py', 'a.py', 2],
  ] as const) {
    cycleNodes.push(
      { id: MOD(file), type: 'MODULE', name: file, data: { file, range: '1:0-9:0' } },
      { id: SYM(file), type: 'SYMBOL', data: { fqn: `\`${file}\`/` } },
      {
        id: `L${file}`,
        type: 'IMPORT',
        data: { file, range: `${String(row)}:0-${String(row)}:9` },
      },
    );
    cycleEdges.push(
      { source: MOD(file), target: SYM(file), type: 'DEFINES' },
      { source: MOD(file), target: `L${file}`, type: 'DECLARES' },
      { source: `L${file}`, target: SYM(other), type: 'LOADS' },
    );
  }
  const cycle: GraphPayload = { seq: 0, nodes: cycleNodes, edges: cycleEdges };

  it('the LOADS source alone closes it', () => {
    const got = importsModuleEdges(indexGraph(cycle), 'module-level', { loads: true });
    expect(got.edges.map((e) => `${e.from} -> ${e.to}`)).toStrictEqual([
      `${MOD('a.py')} -> ${MOD('b.py')}`,
      `${MOD('b.py')} -> ${MOD('a.py')}`,
    ]);
  });

  it('import-cycle finds nothing, and tallies both IMPORTs no-edge', () => {
    expect(importCycles(cycle, ANALYZE_DEFAULTS)).toStrictEqual({
      findings: [],
      skipped: { IMPORTS: { 'no-edge': 2 } },
    });
  });
});

const show = (f: Finding) => `${f.file} ${f.message} | ${f.nodeIds.join(' ')}`;

describe('hub: module fan-in counts the statements that load an entry file', () => {
  const config: AnalyzeConfig = {
    rules: {
      ...ANALYZE_DEFAULTS.rules,
      hub: { ...ANALYZE_DEFAULTS.rules.hub, severity: 'warning', top: 10, minCount: 3 },
    },
  };

  it('pkg/__init__.py has fan-in 3 (app, tool, use); pkg/impl.py 4 (app, the package, tool, use)', () => {
    expect(hubs(PAYLOAD, config).findings.map(show).toSorted()).toStrictEqual([
      `${INIT} module ${INIT}: fan-in 3 (modules that import it) | ${MOD(INIT)} ${MOD('app.py')} ${MOD('tool.py')} ${MOD('use.py')}`,
      `${IMPL} module ${IMPL}: fan-in 4 (modules that import it) | ${MOD(IMPL)} ${MOD('app.py')} ${MOD(INIT)} ${MOD('tool.py')} ${MOD('use.py')}`,
    ]);
  });
});
