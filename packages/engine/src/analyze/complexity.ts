/**
 * complexity (loop 14, sprint 14A, loop 14 decision 647): the functions that are hardest to understand, the
 * ones a reader would think of splitting first.
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { rangeOf } from './flow';
import {
  addToSet,
  compareFindings,
  countSkip,
  displayName,
  findingAt,
  indexGraph,
  locate,
  uniqueOfType,
} from './graph';
import type { GraphIndex, Located } from './graph';
import { components } from './import-cycle';
import type { AnalyzeConfig, RuleOutcome } from './types';
import { functionDefiners } from './uses';

/** A file with this many functions that start on one line is a bundle, written by a tool. */
const BUNDLED = 20;

/** A directory of other people's code, by its whole name. */
const VENDORED: ReadonlySet<string> = new Set(['vendor', 'vendored', '_vendor', 'third_party']);

interface Scored {
  readonly method: GraphNode;
  readonly at: Located;
  /** Its cognitive complexity, the 1 for recursion included. */
  readonly score: number;
  readonly recursive: boolean;
}

/**
 * One finding per METHOD whose score is above `maxCognitive`, the `top` highest of them (0: all).
 *
 * The score is `METHOD.cognitive_complexity` (cfg/complexity.ts has the rules), plus 1 for a METHOD in a
 * recursion cycle, direct or through others, as the metric's paper counts it. A cycle is read from the CALLS
 * edges whose definer is known (`functionDefiners`): a call the resolver left unlinked or ambiguous makes
 * none, a call in a callback is the callback's, which is a METHOD, and a call of a class is not followed to
 * its constructor.
 *
 * Message: `complex function: <name> has cognitive complexity <score> (p<k>, rank <r> of <n>), cyclomatic
 * <c>, nesting <d>, lines <l>`, with `1 of it for recursion, ` before `p<k>` where it is. `n` counts the
 * workspace's METHODs that have a score, but for those in a `bundled` or `vendored` file (below); `r` is 1
 * more than the number of them with a higher score; `k` is the share of them, in whole percent rounded down,
 * whose score is no higher. `l` is the lines of the METHOD's range. At the name, the METHOD its one node id.
 * Which are the `top` goes by score, highest first, then file, line, column and id; the findings are in
 * `compareFindings` order.
 *
 * Skipped, each key only when it counts something:
 * - CFG `no-body` and `no-tier`, as the flow rules count them: a METHOD with no number, a signature and any
 *   other. What a `no-tier` METHOD would score is not known.
 * - METHOD, those whose score is above `maxCognitive` and that are no finding, under the first of
 *   - `bundled`: its file has a line on which 20 or more METHODs start: a bundle committed as source;
 *   - `vendored`: its file is under a directory named `vendor`, `vendored`, `_vendor` or `third_party`;
 *   - `below-top`: `top` others are ahead of it.
 */
// REAL
export function complexFunctions(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const { severity, maxCognitive, top } = config.rules.complexity;
  const methods = uniqueOfType(index, 'METHOD');
  const recursive = inRecursion(index, methods);
  const bundles = bundledFiles(methods);

  const cfg: Record<string, number> = {};
  const left: Record<string, number> = {};
  const scored: Scored[] = [];
  for (const method of methods) {
    const cognitive = method.data?.['cognitive_complexity'];
    if (typeof cognitive !== 'number') {
      countSkip(cfg, method.data?.['bodiless'] === true ? 'no-body' : 'no-tier');
      continue;
    }
    const at = locate(method);
    if (at === undefined) continue;
    const isRecursive = recursive.has(method.id);
    const score = isRecursive ? cognitive + 1 : cognitive;
    const place = foreignPlace(at.file, bundles);
    if (place === undefined) scored.push({ method, at, score, recursive: isRecursive });
    else if (score > maxCognitive) countSkip(left, place);
  }

  const ranked = scored.toSorted(compareScored);
  const above = ranked.filter(({ score }) => score > maxCognitive);
  const listed = top === 0 ? above : above.slice(0, top);
  if (listed.length < above.length) left['below-top'] = above.length - listed.length;
  const scores = ranked.map(({ score }) => score);
  const findings = listed.flatMap((entry) => {
    const rule = { ruleId: 'complexity', severity } as const;
    const message = messageOf(entry, scores.indexOf(entry.score), scores.length);
    return findingAt(entry.method, rule, message, []) ?? [];
  });
  return {
    findings: findings.toSorted(compareFindings),
    skipped: {
      ...(Object.keys(cfg).length > 0 ? { CFG: cfg } : {}),
      ...(Object.keys(left).length > 0 ? { METHOD: left } : {}),
    },
  };
}

/** The message of a function that `higher` of `total` stand above. */
function messageOf({ method, score, recursive }: Scored, higher: number, total: number): string {
  const percentile = Math.floor((100 * (total - higher)) / total);
  const recursion = recursive ? '1 of it for recursion, ' : '';
  const range = rangeOf(method);
  const lines = range === undefined ? 0 : range.endRow - range.startRow + 1;
  return [
    `complex function: ${displayName(method)} has cognitive complexity ${String(score)} (${recursion}p${String(percentile)}, rank ${String(higher + 1)} of ${String(total)})`,
    `cyclomatic ${String(method.data?.['cyclomatic_complexity'])}`,
    `nesting ${String(method.data?.['max_nesting_depth'])}`,
    `lines ${String(lines)}`,
  ].join(', ');
}

/** Where a METHOD's file is no code of this workspace's authors: a bundle, or a directory of other people's. */
export function foreignPlace(
  file: string,
  bundles: ReadonlySet<string>,
): 'bundled' | 'vendored' | undefined {
  if (bundles.has(file)) return 'bundled';
  // A code file's own name has an extension, so it is no directory of these.
  return file.split('/').some((part) => VENDORED.has(part)) ? 'vendored' : undefined;
}

function compareScored(a: Scored, b: Scored): number {
  return (
    b.score - a.score ||
    compareCodeUnits(a.at.file, b.at.file) ||
    a.at.range.startRow - b.at.range.startRow ||
    a.at.range.startColumn - b.at.range.startColumn ||
    compareCodeUnits(a.method.id, b.method.id)
  );
}

/** The METHODs that a chain of resolved calls leads from back to themselves. */
function inRecursion(index: GraphIndex, methods: readonly GraphNode[]): ReadonlySet<string> {
  const callees = new Map<string, Set<string>>();
  for (const call of uniqueOfType(index, 'CALL')) {
    const caller = index.out('IN_SCOPE', call.id)[0]?.target;
    if (caller === undefined || index.node(caller)?.type !== 'METHOD') continue;
    for (const edge of index.out('CALLS', call.id)) {
      for (const definer of functionDefiners(index, edge, {})) {
        if (definer.type === 'METHOD') addToSet(callees, caller, definer.id);
      }
    }
  }
  const edges = [...callees].flatMap(([from, targets]) => [...targets].map((to) => ({ from, to })));
  return new Set([
    ...edges.filter(({ from, to }) => from === to).map(({ from }) => from),
    ...components(
      methods.map((method) => method.id),
      edges,
    ).flat(),
  ]);
}

/** The files with a line on which `BUNDLED` METHODs start. */
export function bundledFiles(methods: readonly GraphNode[]): ReadonlySet<string> {
  const starts = new Map<string, number>();
  const files = new Set<string>();
  for (const method of methods) {
    const at = locate(method);
    const row = rangeOf(method)?.startRow;
    if (at === undefined || row === undefined) continue;
    const key = `${String(row)}:${at.file}`;
    const seen = (starts.get(key) ?? 0) + 1;
    starts.set(key, seen);
    if (seen >= BUNDLED) files.add(at.file);
  }
  return files;
}
