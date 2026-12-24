/**
 * cd-depth (loop 14, sprint 14B, loop 14 decision 651): lines that look as if they always run and do not. An
 * early exit above decides, and nothing around the line says so.
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { bundledFiles, foreignPlace } from './complexity';
import { conditionsOf, depthOf } from './conditions';
import type { LineConditions, LineExit, MethodConditions } from './conditions';
import { dataString, flowGraph, flowTally, rangeOf } from './flow';
import { compareFindings, countSkip, displayName, findingAt, locate, uniqueOfType } from './graph';
import type { Located } from './graph';
import type { AnalyzeConfig, CdDepthSettings, RuleOutcome } from './types';

/** A message names this many lines of exits. */
const NAMED = 5;

/** A METHOD's line with the most hidden conditions. */
interface Hidden {
  readonly method: GraphNode;
  readonly line: LineConditions;
  readonly at: Located;
  readonly of: MethodConditions;
}

/**
 * One finding per METHOD that has a line with at least `minHidden` hidden conditions, those that decide
 * whether it runs and do not stand around it (conditions.ts has the rules). Only a line that does something
 * is one: a STATEMENT whose `statement_type` is `expression`, such as a call, and not in the head of a
 * `for (;;)`. So a list of checks that ends in `return true` is no finding. An assignment is an `expression` in
 * TypeScript and JavaScript and not in Python. And only one that an exit above skips: a handler that every
 * `throw` of its `try` leads to is none. With `minBuried` above 0, at least that many of those exits must be
 * silent (`return`, `break`, `continue`) and stand under two or more of the line's hidden conditions.
 *
 * Of the METHOD's lines it is the one with the most hidden conditions, the first of those. At the line; its
 * node ids are the line, the METHOD, then the hidden conditions in source order.
 *
 * Message: `hidden conditions: <k> conditions decide whether line <n> of <name> runs, <h> of them not around
 * it; exits at lines <a>, <b> skip it; depth max <m>, mean <x>, nesting <d>`, with `1 condition decides` and
 * `the exit at line <a> skips it` for one. `none of them around it` stands for `<h> of them not around it`
 * when h is k. After five lines the exits say `and <n> more`. `m` and `x` are the METHOD's depth
 * (`depthOf`), x to one decimal; `d` its `max_nesting_depth`.
 *
 * Which are the `top` (0: all) goes by hidden conditions, most first, then file, line, column and id; the
 * findings are in `compareFindings` order.
 *
 * Skipped, each key only when it counts something:
 * - CFG `no-body` and `no-tier`, as the flow rules count them; `endless-loop`, a METHOD with lines that have
 *   no way out, whose other lines are judged; `finally-label` and `unlocated`, a METHOD whose conditions are
 *   not known (`conditionsOf`).
 * - METHOD, those with such a line that are no finding, under the first of
 *   - `bundled` and `vendored`, as complexity has them;
 *   - `complex`: its `cognitive_complexity` is above complexity's `maxCognitive`, so it is that rule's, on or
 *     off. The 1 that rule adds for recursion is not in it;
 *   - `below-top`: `top` others are ahead of it.
 */
// REAL
export function hiddenConditions(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const graph = flowGraph(payload);
  const { severity, top, ...floors } = config.rules['cd-depth'];
  const { maxCognitive } = config.rules.complexity;
  const bundles = bundledFiles(uniqueOfType(graph.index, 'METHOD'));

  const cfg: Record<string, number> = { ...flowTally(graph).CFG };
  const left: Record<string, number> = {};
  const hidden: Hidden[] = [];
  for (const flow of graph.methods) {
    const { method } = flow;
    const of = conditionsOf(graph, flow);
    if (typeof of === 'string') {
      countSkip(cfg, of);
      continue;
    }
    if (of.endless > 0) countSkip(cfg, 'endless-loop');
    const line = mostHidden(of, floors);
    const at = line === undefined ? undefined : locate(line.node);
    if (line === undefined || at === undefined) continue;
    const cognitive = method.data?.['cognitive_complexity'];
    const isComplex = typeof cognitive === 'number' && cognitive > maxCognitive;
    const place = foreignPlace(at.file, bundles) ?? (isComplex ? 'complex' : undefined);
    if (place === undefined) hidden.push({ method, line, at, of });
    else countSkip(left, place);
  }

  const ranked = hidden.toSorted(compareHidden);
  const listed = top === 0 ? ranked : ranked.slice(0, top);
  if (listed.length < ranked.length) left['below-top'] = ranked.length - listed.length;
  const findings = listed.flatMap((entry) => {
    const { method, line } = entry;
    const counted = [method.id, ...line.hidden.map(({ id }) => id)];
    const rule = { ruleId: 'cd-depth', severity } as const;
    return findingAt(line.node, rule, messageOf(entry), counted) ?? [];
  });
  return {
    findings: findings.toSorted(compareFindings),
    skipped: {
      ...(Object.keys(cfg).length > 0 ? { CFG: cfg } : {}),
      ...(Object.keys(left).length > 0 ? { METHOD: left } : {}),
    },
  };
}

/** The first line that does something, of those with the most hidden conditions, when it has enough. */
function mostHidden(
  of: MethodConditions,
  { minHidden, minBuried }: Pick<CdDepthSettings, 'minBuried' | 'minHidden'>,
): LineConditions | undefined {
  let most: LineConditions | undefined;
  for (const line of of.lines) {
    if (line.head || dataString(line.node, 'statement_type') !== 'expression') continue;
    if (line.hidden.length < Math.max(minHidden, (most?.hidden.length ?? -1) + 1)) continue;
    const exits = of.exitsBefore(line);
    if (exits.length > 0 && exits.filter(isBuried).length >= minBuried) most = line;
  }
  return most;
}

const isBuried = ({ silent, under }: LineExit): boolean => silent && under >= 2;

const lineOf = (node: GraphNode): number => (rangeOf(node)?.startRow ?? 0) + 1;

function messageOf({ method, line, of }: Hidden): string {
  const all = line.conditions.length;
  const count = line.hidden.length;
  const decide = all === 1 ? '1 condition decides' : `${String(all)} conditions decide`;
  const around =
    count === all ? 'none of them around it' : `${String(count)} of them not around it`;
  const depth = depthOf(of);
  return [
    `hidden conditions: ${decide} whether line ${String(lineOf(line.node))} of ${displayName(method)} runs, ${around}`,
    exitsPhrase([...new Set(of.exitsBefore(line).map(({ node }) => lineOf(node)))]),
    `depth max ${String(depth?.max)}, mean ${String(depth?.mean.toFixed(1))}, nesting ${String(method.data?.['max_nesting_depth'])}`,
  ].join('; ');
}

/** The lines of the exits, in order. */
function exitsPhrase(lines: readonly number[]): string {
  if (lines.length === 1) return `the exit at line ${String(lines[0])} skips it`;
  const more = lines.length > NAMED ? ` and ${String(lines.length - NAMED)} more` : '';
  return `exits at lines ${lines.slice(0, NAMED).join(', ')}${more} skip it`;
}

function compareHidden(a: Hidden, b: Hidden): number {
  return (
    b.line.hidden.length - a.line.hidden.length ||
    compareCodeUnits(a.at.file, b.at.file) ||
    a.at.range.startRow - b.at.range.startRow ||
    a.at.range.startColumn - b.at.range.startColumn ||
    compareCodeUnits(a.line.node.id, b.line.node.id)
  );
}
