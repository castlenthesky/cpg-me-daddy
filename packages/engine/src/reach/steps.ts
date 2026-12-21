// The step table and the breadth-first search over it (controller decision 283), for path_between and
// `cpg impact`. Moved from apps/mcp/src/path.ts, whose doc comment (pathBetween) states the rules.

import type { CallIndex } from './calls';
import { cmp, push } from './path-index';
import type { Ed, PathIndex } from './path-index';
import { str } from '../util';

/** The layers, in the order a step's `layer` is chosen when its edge belongs to several. */
export const PATH_LAYERS = ['calls', 'imports', 'inherits', 'cfg', 'cdg', 'dfg'] as const;

export type PathLayer = (typeof PATH_LAYERS)[number];

/** The search stops after this many visited nodes (its frontier counts the `budget` kind). */
export const PATH_MAX_VISITED = 250_000;

/** Labels that are declarations (graph-index.ts's rule) and statement-tier labels. */
export const DECLARATION = ['MODULE', 'TYPE_DECL', 'METHOD', 'MEMBER'] as const;

export const STATEMENT = ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN', 'IMPORT'] as const;

/**
 * One row of the step table: an edge of `type` from a node labelled one of `source` to one labelled
 * one of `target`, walked `along` its direction (source to target) or against it (target to
 * source) when the search goes forward. Backward, every row is walked the other way.
 */
export interface StepRule {
  readonly layer: PathLayer | 'bridge';
  readonly type: string;
  readonly source: readonly string[];
  readonly target: readonly string[];
  readonly along: boolean;
  /** The reach mode's orientation: as path mode, flipped, or not taken (R0). */
  readonly reach: 'same' | 'flip' | 'none';
}

/**
 * The step table (controller decision 283). Bridge rows apply only when `calls` and a statement
 * layer are both chosen: HAS_CALL with cfg or cdg, HAS_PARAM with dfg (bridgeApplies). The imports
 * layer's IMPORTS_PACKAGE row (schema version 15, ND-17, U8b) goes from an IMPORT to the PACKAGE it
 * imports, a PACKAGE named by its id (its purl) as any node: backward reach from a package is its
 * importers, their modules and what depends on them.
 */
// REAL
const STEP_TABLE: readonly StepRule[] = [
  {
    layer: 'calls',
    type: 'IN_SCOPE',
    source: ['CALL'],
    target: ['METHOD', 'MODULE'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'calls',
    type: 'CALLS',
    source: ['CALL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'calls',
    type: 'ALIAS_OF',
    source: ['SYMBOL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'calls',
    type: 'DEFINES',
    source: DECLARATION,
    target: ['SYMBOL'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'DECLARES',
    source: DECLARATION,
    target: [...DECLARATION, 'IMPORT'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'IMPORTS',
    source: ['IMPORT'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'LOADS',
    source: ['IMPORT'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'IMPORTS_PACKAGE',
    source: ['IMPORT'],
    target: ['PACKAGE'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'ALIAS_OF',
    source: ['SYMBOL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'DEFINES',
    source: DECLARATION,
    target: ['SYMBOL'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'imports',
    type: 'DECLARES',
    source: DECLARATION,
    target: DECLARATION,
    along: false,
    reach: 'none',
  },
  {
    layer: 'inherits',
    type: 'INHERITS_FROM',
    source: ['TYPE_DECL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'inherits',
    type: 'ALIAS_OF',
    source: ['SYMBOL'],
    target: ['SYMBOL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'inherits',
    type: 'DEFINES',
    source: ['TYPE_DECL'],
    target: ['SYMBOL'],
    along: false,
    reach: 'same',
  },
  {
    layer: 'cfg',
    type: 'CFG',
    source: ['METHOD', ...STATEMENT],
    target: [...STATEMENT, 'METHOD_RETURN'],
    along: true,
    reach: 'same',
  },
  { layer: 'cdg', type: 'CDG', source: STATEMENT, target: STATEMENT, along: true, reach: 'flip' },
  {
    layer: 'dfg',
    type: 'REACHING_DEF',
    source: ['MEMBER', 'PARAM', ...STATEMENT],
    target: ['CALL', 'STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    along: true,
    reach: 'flip',
  },
  {
    layer: 'bridge',
    type: 'HAS_CALL',
    source: ['STATEMENT', 'CONTROL_STRUCTURE', 'RETURN'],
    target: ['CALL'],
    along: true,
    reach: 'same',
  },
  {
    layer: 'bridge',
    type: 'HAS_PARAM',
    source: ['METHOD'],
    target: ['PARAM'],
    along: true,
    reach: 'same',
  },
];

/** The step-table rows the chosen layers admit, by edge type, in STEP_TABLE order. */
export function admittedRows(
  chosen: ReadonlySet<PathLayer>,
  reach: boolean,
): ReadonlyMap<string, readonly StepRule[]> {
  const calls = chosen.has('calls');
  const hasCall = calls && (chosen.has('cfg') || chosen.has('cdg'));
  const hasParam = calls && chosen.has('dfg');
  const byType = new Map<string, StepRule[]>();
  for (const row of STEP_TABLE) {
    const admitted =
      row.layer === 'bridge'
        ? row.type === 'HAS_CALL'
          ? hasCall
          : hasParam
        : chosen.has(row.layer);
    if (admitted && !(reach && row.reach === 'none')) push(byType, row.type, row);
  }
  return byType;
}

/** One step of the search: the edge, the node it reaches, whether it went source to target. */
export interface Step {
  readonly ed: Ed;
  readonly next: string;
  readonly along: boolean;
  readonly layer: PathLayer | 'bridge';
}

/** The steps from node `id` (step 2), in order of (edge type, next id, payload index). */
export function stepsOf(
  index: PathIndex,
  calls: CallIndex,
  rows: ReadonlyMap<string, readonly StepRule[]>,
  forward: boolean,
  reach: boolean,
  id: string,
): Step[] {
  const here = index.nodes.get(id)?.type;
  if (here === undefined) return [];
  const steps: Step[] = [];
  const taken = new Set<Ed>();
  const aliasOk = (ed: Ed): boolean =>
    ed.type !== 'ALIAS_OF' ||
    ((calls.aliasOf.get(ed.source)?.length ?? 0) === 1 && !calls.declarationOf.has(ed.source));
  const consider = (ed: Ed, isOut: boolean): void => {
    const list = rows.get(ed.type);
    if (list === undefined || taken.has(ed)) return;
    const next = isOut ? ed.target : ed.source;
    const other = index.nodes.get(next)?.type;
    if (other === undefined || !aliasOk(ed)) return;
    for (const row of list) {
      // Going forward with row.along (or backward against it) the step leaves E.source.
      const rowForward = reach && row.reach === 'flip' ? !forward : forward;
      if ((rowForward ? row.along : !row.along) !== isOut) continue;
      const mine = isOut ? row.source : row.target;
      const theirs = isOut ? row.target : row.source;
      if (!mine.includes(here) || !theirs.includes(other)) continue;
      taken.add(ed);
      steps.push({ ed, next, along: isOut, layer: row.layer });
      return;
    }
  };
  for (const ed of index.out.get(id) ?? []) consider(ed, true);
  for (const ed of index.inn.get(id) ?? []) consider(ed, false);
  return steps.toSorted(
    (a, b) => cmp(a.ed.type, b.ed.type) || cmp(a.next, b.next) || cmp(a.ed.index, b.ed.index),
  );
}

/** What one breadth-first search left behind. */
export interface Searched {
  readonly depth: Map<string, number>;
  readonly order: string[];
  readonly levels: string[][];
  readonly dag: Map<string, Step[]>;
  readonly via: Map<string, Step>;
  readonly toDepth: number | undefined;
  readonly budget: boolean;
  readonly expanded: number;
}

/** Step 3's search, for both modes; `toId` null stops nothing early, `skip` steps are never taken. */
export function search(
  stepsFrom: (id: string) => Step[],
  seeds: readonly string[],
  maxDepth: number,
  toId: string | null,
  skip?: (step: Step) => boolean,
): Searched {
  const depth = new Map<string, number>(seeds.map((id) => [id, 0]));
  const order: string[] = [...seeds];
  const levels: string[][] = [[...seeds]];
  const dag = new Map<string, Step[]>();
  const via = new Map<string, Step>();
  let toDepth: number | undefined = toId !== null && seeds.includes(toId) ? 0 : undefined;
  let budget = false;
  let expanded = 0;
  walk: for (let d = 0; d < maxDepth; d++) {
    const level = levels[d];
    if (level === undefined || level.length === 0 || (toDepth !== undefined && d >= toDepth)) break;
    const nextLevel: string[] = [];
    levels[d + 1] = nextLevel;
    for (const id of level) {
      expanded++;
      const kept: Step[] = [];
      dag.set(id, kept);
      for (const step of stepsFrom(id)) {
        if (skip?.(step) === true) continue;
        let at = depth.get(step.next);
        if (at === undefined) {
          if (order.length >= PATH_MAX_VISITED) {
            budget = true;
            break walk;
          }
          at = d + 1;
          depth.set(step.next, at);
          via.set(step.next, step);
          order.push(step.next);
          nextLevel.push(step.next);
          if (step.next === toId) toDepth = at;
        }
        if (at === d + 1) kept.push(step);
      }
    }
  }
  return { depth, order, levels, dag, via, toDepth, budget, expanded };
}

/** R1: the nodes at max_depth with a step to a node the search did not visit. */
export function depthLimited(
  levels: readonly (readonly string[])[],
  depth: ReadonlyMap<string, number>,
  maxDepth: number,
  stepsFrom: (id: string) => Step[],
): string[] {
  return (levels[maxDepth] ?? []).filter((id) => stepsFrom(id).some((s) => !depth.has(s.next)));
}

export function isAmbiguous(step: Step): boolean {
  return str(step.ed.data?.['status']) === 'ambiguous';
}
