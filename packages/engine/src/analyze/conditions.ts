/**
 * Which conditions decide whether a line runs (loop 14, sprint 14B, loop 14 decision 651): control dependence
 * (Ferrante, Ottenstein and Warren, "The Program Dependence Graph and Its Use in Optimization", 1987) as a
 * reader sees it. In `if (!x) return; if (!y) return; work()` nothing stands around `work()`, and two
 * conditions decide whether it runs.
 *
 * A line here is a node of a METHOD's statement tier: a STATEMENT, CONTROL_STRUCTURE, RETURN or IMPORT.
 *
 * This is not the stored CDG, which answers "what can stop this statement", a raise that nobody wrote
 * included. The same rule runs here on the stored CFG without those raises, because in the stored CDG
 * - a statement that may raise in a `try` is a condition of the ones after it: `try: a(); b()`;
 * - so are handlers that never skip a line: the last typed `except` can let the exception out;
 * - a guard may be reached only through such a statement, and is lost when that is left out:
 *   `try: if a: return; s(); y()`;
 * - each `case` and each `else if` is a condition of its own.
 * Where a METHOD has no `try`, `with` or `finally`, the pairs are the stored CDG's.
 *
 * A line's conditions are the decisions it depends on, directly or through others, itself not counted:
 * - `if`, `for`, `while`, `do` and `assert`: one each, whatever `&&`, `or` or ternary is in it;
 * - an `if` with its `else if`s or `elif`s, a `switch` or `match` with its cases, and a `try` with its
 *   handlers ("did it raise"): one each. An `if` in the braces of an `else` is one of its own;
 * - a `try` is one for the lines of its handlers and its `else`, and for a line after it only when a handler
 *   can leave; never for its own body. An `if` before a `throw` in it is one for its handlers;
 * - none for a raise that nobody wrote, nor for a `with` that may suppress one;
 * - a `finally` runs whenever its `try` does, so its lines have the `try`'s conditions. A jump through it
 *   leads where it would without it: code after the `finally` keeps the guards before it;
 * - in a loop, what decided the round before is none: `first(); if (x) break; second()` has the loop alone
 *   for `first()`. After the loop it counts;
 * - a `do` is none for its own body, which runs once whatever it decides;
 * - a `for` or `while` is one for its Python `else`, which is not in the loop;
 * - a line that no way leads out from, in or before an endless loop, has no conditions to count: it is no
 *   entry of `lines`, and an endless loop is no condition.
 */
import type { GraphNode } from '@cpg/model';
import type { FlowGraph, FlowMethod } from './flow';

/** A line and the conditions that decide whether it runs, each its first node, in source order. */
export interface LineConditions {
  readonly node: GraphNode;
  /** All of them: their number is the line's depth. */
  readonly conditions: readonly GraphNode[];
  /** Those of them that do not stand around the line: an exit above can skip it. */
  readonly hidden: readonly GraphNode[];
}

/** A place where control leaves before a line and does not come to it, but for a later round of a loop. */
export interface LineExit {
  /** The `return`, `throw`, `break`, `continue` or `assert`. */
  readonly node: GraphNode;
  /** A `return`, `break` or `continue`: nobody is told. A `throw` or an `assert` tells the caller. */
  readonly silent: boolean;
  /** How many of the line's hidden conditions stand around it; a `try` does not stand around its own body. */
  readonly under: number;
}

export interface MethodConditions {
  /** Every line that has a way out, in source order. */
  readonly lines: readonly LineConditions[];
  /** How many lines control reaches and has no way out from. */
  readonly endless: number;
  /** The exits that skip `line`, which is one of `lines`: those a hidden condition of it decides. */
  readonly exitsBefore: (line: LineConditions) => readonly LineExit[];
}

/**
 * The conditions of every line of a METHOD that has a statement tier. Undefined when a `break` or `continue`
 * to a label goes to a `finally`: the graph does not say where the label is, so not whether the jump leaves
 * the `try` or only ends a loop in it, nor where it leads. A node with no readable range is no line.
 */
// SEAT
export function conditionsOf(_graph: FlowGraph, _flow: FlowMethod): MethodConditions | undefined {
  return undefined;
}

/**
 * The METHOD's depth: the most conditions of one line, and the mean over its lines. 0 where no line has one,
 * undefined (never 0) where there are lines and none has a way out.
 */
// SEAT
export function depthOf(
  _conditions: MethodConditions,
): { readonly max: number; readonly mean: number } | undefined {
  return undefined;
}
