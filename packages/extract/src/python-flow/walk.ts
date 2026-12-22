// The state of python-flow.ts's `flow` as it reads one node, and the steps every reader of it takes.

import type { FlowEvent, NodeFlow } from '../cfg/types';
import type { SyntaxNode } from '../contract';

/** What `flow` has read of one node so far. */
export interface FlowWalk {
  /** The function's locals: only these give `use`, `def` and `kill`. */
  readonly tracked: ReadonlySet<string>;
  readonly entry: FlowEvent[];
  readonly steps: FlowEvent[];
  readonly deferred: NodeFlow['deferred'][number][];
  /** Where events go now: `entry` or `steps`. */
  out: FlowEvent[];
  /**
   * How many conditional parts are around: a `def` in one is not definite. Each reader counts its own part
   * here, with no helper in between: a stack frame more a level lowers how deep a file may nest.
   */
  depth: number;
  /** In an `assert`'s message, which gives no `def`. */
  noDefs: boolean;
  /** The names each comprehension or class header around binds for itself. */
  readonly masks: ReadonlySet<string>[];
  onward: number | undefined;
}

export function flowWalk(tracked: ReadonlySet<string>): FlowWalk {
  const steps: FlowEvent[] = [];
  return {
    tracked,
    entry: [],
    steps,
    deferred: [],
    out: steps,
    depth: 0,
    noDefs: false,
    masks: [],
    onward: undefined,
  };
}

export const kids = (node: SyntaxNode): readonly SyntaxNode[] =>
  node.namedChildren.filter(
    (child) => child.type !== 'comment' && child.type !== 'line_continuation',
  );

// `unbound` (decision 282): the local whose load or `del` this raise is. Adjacent raises merge and
// keep it only when both have the same one.
export function raise(ctx: FlowWalk, unbound?: string): void {
  const last = ctx.out[ctx.out.length - 1];
  if (last?.kind !== 'raise') {
    ctx.out.push(unbound === undefined ? { kind: 'raise' } : { kind: 'raise', unbound });
  } else {
    if (ctx.onward !== undefined && ctx.out === ctx.steps && ctx.steps.length === ctx.onward)
      ctx.onward -= 1;
    if (last.unbound !== unbound) ctx.out[ctx.out.length - 1] = { kind: 'raise' };
  }
}

export const masked = (ctx: FlowWalk, name: string): boolean =>
  ctx.masks.some((mask) => mask.has(name));

export const allMasked = (ctx: FlowWalk): Set<string> =>
  new Set(ctx.masks.flatMap((mask) => [...mask]));

export function load(ctx: FlowWalk, name: string): void {
  if (!masked(ctx, name) && ctx.tracked.has(name)) {
    ctx.out.push({ kind: 'use', name });
    raise(ctx, name);
  } else {
    raise(ctx);
  }
}

export function store(ctx: FlowWalk, name: string): void {
  if (!ctx.tracked.has(name)) raise(ctx);
  else if (!ctx.noDefs) ctx.out.push({ kind: 'def', name, definite: ctx.depth === 0 });
}
