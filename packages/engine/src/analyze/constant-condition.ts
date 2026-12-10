/**
 * constant-condition (L5a, U11.6.1 part 1; ND-12, ND-14; controller decision 294 and C2).
 */
import type { GraphPayload } from '@cpg/model';
import { withCoverage } from './coverage';
import { edgeKind, flowCoverage, flowGraph, flowTally, isControl, reachedFrom } from './flow';
import { compareFindings, displayName, findingAt } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

/**
 * An `if`, `elif` or `while` whose condition is constant, read from the stored statement tier. Pure.
 *
 * The CFG builder (extract cfg/build.ts) drops an IF's or a WHILE's `true` edge when its condition is
 * always false, and its `false` edge when it is always true, exactly when CPython 3.12 compiles it so at
 * both optimize 0 and 1 (python.ts `conditionOutcome`, L5d, decision 311): literals, and `not 0`, `-1`,
 * `1 - 1`, `()`, `0 and x`, `__debug__ and False`, a non-empty f-string with no interpolation. `__debug__`
 * alone, `1 == 1`, `TYPE_CHECKING`, a name and a walrus are not constant. This rule reads only the edges.
 *
 * The METHODs and `skipped`: as unreachable-code (a METHOD with no `CFG` edge out of it counts once in
 * `skipped.CFG` as `no-body` when `data.bodiless === true`, else `no-tier`, and its nodes are not read). The candidates: each distinct tier node of a METHOD (a
 * `CONTAINS` target) that is a CONTROL_STRUCTURE with `control_structure_type` `IF` or `WHILE`, is reached
 * from the METHOD over `CFG` edges (any kind; the METHOD alone seeds it, unlike unreachable-code), and has
 * at least one `CFG` edge out of it. Only reached ones: the builder drops the way out of a finally that no
 * modelled path enters, so an unreached `if x:` there can lack its `false` edge with no literal in sight
 * (a literal in dead code is not reported; precision first). With T: it has a `CFG` out edge of kind
 * `true`, and F: one of kind `false`:
 * - IF, T and not F: message `constant condition in <method>: this if is always true`;
 * - IF, F and not T: `constant condition in <method>: this if is always false; its body never runs`;
 * - WHILE, F and not T: `constant condition in <method>: this while is always false; its body never runs`;
 * - anything else gives no finding. A WHILE that is always true (`while True:`, `while 1:`) is the loop
 *   idiom its break, return or raise ends, never a finding, with or without a break.
 * Each message ends with `; functions: <seen> of <total> with a statement tier (<share>)` (or `; functions: none`
 * when total is 0) and carries `coverage: { seen, total, unit: 'functions' }` (BMO-224, decision 392).
 * An `elif` is an IF of its own (its range is its clause). A constant `if` at module or class level has no
 * tier and gives no finding. `<method>` the METHOD's `name`, else its id; `nodeIds` the IF or WHILE, then
 * the METHOD; the location is its `range`, and one with no readable location gives no finding. Severity:
 * the config's. Findings in `compareFindings` order.
 */
// REAL
export function constantConditions(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const graph = flowGraph(payload);
  const coverage = flowCoverage(graph);
  const rule = {
    ruleId: 'constant-condition',
    severity: config.rules['constant-condition'].severity,
  } as const;
  const findings: Finding[] = [];
  for (const flow of graph.methods) {
    const reached = reachedFrom(graph, flow, 'method');
    const name = displayName(flow.method);
    for (const node of flow.tier) {
      const isIf = isControl(node, 'IF');
      if ((!isIf && !isControl(node, 'WHILE')) || !reached.has(node.id)) continue;
      const out = graph.index.out('CFG', node.id);
      if (out.length === 0) continue;
      const kinds = out.map(edgeKind);
      const t = kinds.includes('true');
      const f = kinds.includes('false');
      let what: string | undefined;
      if (isIf && t && !f) what = 'this if is always true';
      else if (isIf && f && !t) what = 'this if is always false; its body never runs';
      else if (!isIf && f && !t) what = 'this while is always false; its body never runs';
      if (what === undefined) continue;
      const finding = findingAt(node, rule, `constant condition in ${name}: ${what}`, [
        flow.method.id,
      ]);
      if (finding !== undefined) findings.push(withCoverage(finding, coverage));
    }
  }
  return { findings: findings.toSorted(compareFindings), skipped: flowTally(graph) };
}
