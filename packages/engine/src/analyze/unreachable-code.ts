/**
 * unreachable-code (L5a, U11.6.1 part 1; ND-12, ND-14; controller decision 294 and C2).
 */
import type { GraphNode, GraphPayload } from '@cpg/model';
import { withCoverage } from './coverage';
import {
  before,
  dataString,
  flowCoverage,
  flowGraph,
  flowTally,
  rangeOf,
  reachedFrom,
} from './flow';
import { compareFindings, displayName, findingAt } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

/**
 * A statement that no control-flow path from its METHOD's entry reaches, read from the stored statement
 * tier (the extractor's CFG, ND-14). Pure.
 *
 * The METHODs: each distinct METHOD id (its first node). A METHOD with no `CFG` edge out of it has no tier:
 * it gives no finding and counts once in `skipped.CFG` as `no-body` when its `data.bodiless === true`,
 * else `no-tier` (each key present only when >= 1; `skipped` is `{}` when both are 0; BMO-224). Every other METHOD's tier nodes are the distinct targets of its
 * `CONTAINS` edges whose type is STATEMENT, CONTROL_STRUCTURE, RETURN or IMPORT. Reached: the METHOD, every
 * tier node that is a CONTROL_STRUCTURE with `control_structure_type` `CATCH`, and every target of a `CFG`
 * edge (any `kind`) whose source is reached. A tier node not reached is unreachable.
 * A handler counts as reached because CPython compiles it even where its try body cannot raise
 * (`try: x = 1` / `except E:`), which the stored CFG leaves unentered. Precision first: the code it
 * leads is not reported. A FINALLY and the code after a WITH are reached only by an edge (L5b, decision
 * 300): the stored CFG enters a finally by an asynchronous exception at a `while True` loop's back jump,
 * and leaves `with a, b:` by an earlier item's `__exit__` suppressing what a later item raises.
 *
 * One finding per dead region, at its head: an unreachable tier node none of whose `CFG` predecessors (the
 * sources of `CFG` edges into it) is an unreachable tier node of the same METHOD whose range starts before
 * its own (row, then column, as numbers). A back edge from later in a dead loop does not hide the loop's
 * head. A METHOD_RETURN is never a tier node here (an endless loop is no dead statement).
 *
 * Message `unreachable code in <method>: no path from its entry reaches this <what>; functions: <seen> of <total> with a statement tier (<share>)`
 * (or `; functions: none` when total is 0; BMO-224, decision 392), `<method>` the
 * METHOD's `name`, else its id; `<what>` a STATEMENT's `statement_type` with each `_` a space
 * (`aug assignment`), a CONTROL_STRUCTURE's `control_structure_type` in lower case (`if`, `for`), `return`
 * for a RETURN, `import` for an IMPORT (the label in lower case when the property is not a string).
 * Every finding carries `coverage: { seen, total, unit: 'functions' }`.
 * `nodeIds` the head, then the METHOD. The location is the head's `range` (`findingAt`); a head with no
 * readable location gives no finding. Severity: the config's. Findings in `compareFindings` order.
 */
// REAL
export function unreachableCode(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const graph = flowGraph(payload);
  const coverage = flowCoverage(graph);
  const rule = {
    ruleId: 'unreachable-code',
    severity: config.rules['unreachable-code'].severity,
  } as const;
  const findings: Finding[] = [];
  for (const flow of graph.methods) {
    const reached = reachedFrom(graph, flow, 'handlers');
    const dead = new Map(flow.tier.filter((n) => !reached.has(n.id)).map((n) => [n.id, n]));
    for (const node of dead.values()) {
      const range = rangeOf(node);
      const hidden =
        range !== undefined &&
        graph.cfgIn(node.id).some((edge) => {
          const pred = dead.get(edge.source);
          const predRange = rangeOf(pred);
          return (
            predRange !== undefined &&
            before(predRange.startRow, predRange.startColumn, range.startRow, range.startColumn)
          );
        });
      if (hidden) continue;
      const message = `unreachable code in ${displayName(flow.method)}: no path from its entry reaches this ${whatIs(node)}`;
      const finding = findingAt(node, rule, message, [flow.method.id]);
      if (finding !== undefined) findings.push(withCoverage(finding, coverage));
    }
  }
  return { findings: findings.toSorted(compareFindings), skipped: flowTally(graph) };
}

function whatIs(node: GraphNode): string {
  switch (node.type) {
    case 'STATEMENT': {
      const type = dataString(node, 'statement_type');
      if (type !== undefined) return type.replaceAll('_', ' ');
      break;
    }
    case 'CONTROL_STRUCTURE': {
      const type = dataString(node, 'control_structure_type');
      if (type !== undefined) return type.toLowerCase();
      break;
    }
    default:
  }
  return node.type.toLowerCase();
}
