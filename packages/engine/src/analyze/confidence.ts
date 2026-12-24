/**
 * How far a graph number can be trusted (loop 14 decision 657): what the calls around one function or class
 * leave open. hub and centrality write it beside their numbers. It is a count of what might be missing, never
 * an edge: nothing here says that a call reaches a function.
 *
 * A CALL
 * - has an ANSWER when a CALLS edge of it is `resolved` or `external`, or its own `resolution_status` is
 *   `external` (the carrier of a call with no edge);
 * - else has SEVERAL POSSIBLE TARGETS when a CALLS edge of it is `ambiguous`;
 * - else is UNRESOLVED.
 * Its caller is the target of its first IN_SCOPE edge. It NAMES a node when the last part of its
 * `callee_name` (after the last `.`) is the node's name and both files are of one language family: Python
 * (`.py`, `.pyi`), TypeScript and JavaScript together, or any other extension by itself.
 *
 * An unresolved call that names a node is a CANDIDATE: it could reach the node. These could not:
 * - for a function declared in a function (not `inline`) that no code reads as a value: every call but one of
 *   the bare name in its own file. Its name means nothing elsewhere, and nobody handed it out.
 * - for a function (not `inline`) or class at the top level of a TypeScript file or a `.mjs` module whose
 *   `exported` is false and that no code reads as a value: a call in another file. (What a CommonJS file
 *   exports is not in `exported`, so another JavaScript file never rules a call out.)
 * - for a function: a call with more arguments than it has parameters, from Python or TypeScript (JavaScript
 *   drops the rest), unless its signature takes any number (`...` or `*name`). A decorator's call is not judged.
 * Read as a value: a REFERENCES edge goes to the SYMBOL it DEFINES, whatever the edge's status.
 * A callback, an IIFE or a returned function (kind `lambda`) has no name to call it by: no call names it.
 *
 * Known limits.
 * - A function read as a value where the read could not be linked leaves nothing in the graph, and neither do
 *   `getattr` and the like. So the candidates are no maximum, and no text here says "at most".
 * - The graph does not show a spread. `f(*args)` counts as one argument and may pass none, so a call with
 *   too many arguments may still fit when what it spreads is empty; one with too few is never ruled out.
 * - A call linked to a base's method may run an override. It has an answer, so it is no candidate.
 *
 * Reads only @cpg/model, through graph.ts.
 */
import type { GraphNode } from '@cpg/model';
import type { GraphIndex } from './graph';
import type { CallerConfidence, CallsConfidence, FindingConfidence } from './types';

/** What one graph says about the calls around its nodes. */
export interface Confidence {
  /**
   * The calls that name `node` or may reach it, beside a number that counts `known` callers. `counted` holds
   * the ids that number counts already, or never would: a caller among them adds nothing to `more`.
   * Undefined for a constructor (kind `constructor`): it is reached through its class, which the calls name.
   */
  readonly callers: (
    node: GraphNode,
    known: number,
    counted: ReadonlySet<string>,
  ) => CallerConfidence | undefined;
  /** No fewer than `callers(node, ..).more`, without looking at each call. 0 for a constructor. */
  readonly atMost: (node: GraphNode) => number;
  /** The calls whose caller is `id`. */
  readonly calls: (id: string) => CallsConfidence;
  /** The calls written in `file`. */
  readonly file: (file: string) => CallsConfidence;
}

/** The confidence of every node of `index`. Kept per index: the same index gives the same object. */
// SEAT
export function confidenceOf(index: GraphIndex): Confidence {
  throw new Error(`SEAT: confidenceOf (${typeof index})`);
}

/**
 * `confidence` with `low`: `callers` when `known / (known + more)` is under `minResolved`, `calls` when the
 * share of them with an answer is. A number of nothing (no caller known or possible, no call) is not low.
 */
// SEAT
export function withLow(
  confidence: Omit<FindingConfidence, 'low'>,
  minResolved: number,
): FindingConfidence {
  throw new Error(`SEAT: withLow (${typeof confidence}, ${typeof minResolved})`);
}

/**
 * What to say of a number that counts callers, after the number.
 * - A constructor (undefined): `; calls that construct its class are not counted here`.
 * - The calls that name it: `; no unresolved call names it` (`named` 0), `; no unresolved call that names it
 *   could reach it` (no candidate), `; <n> unresolved calls name it` (every one is a candidate), or
 *   `; <c> of the <n> unresolved calls that name it could reach it`.
 * - Those with several possible targets, when there are any and `countsAmbiguous` is false: `<a> calls with
 *   several possible targets may reach it`, after ` and ` when there are candidates, else after `; `. When it
 *   is true (centrality) the number has their callers already, and nothing is said of them here.
 * - When either said a number: `, from <more> more callers`, or `, adding no caller` for 0.
 * - With a candidate: `; <reach> of <resolved> resolved calls of that name reach it`, or `; no call of that
 *   name is resolved` when `resolved` is 0.
 * One of a thing is written as one: `1 unresolved call names it`, `1 call with ..`, `1 more caller`. The two
 * `<x> of <y>` forms never change.
 */
// SEAT
export function callersText(
  callers: CallerConfidence | undefined,
  countsAmbiguous: boolean,
): string {
  throw new Error(`SEAT: callersText (${typeof callers}, ${String(countsAmbiguous)})`);
}

/**
 * What to say of a number that counts callees, after the number: `; it makes no call` (total 0), `; all <n> of
 * its calls are resolved`, `; <u> of its <n> calls are unresolved`, `; <a> of its <n> calls have several
 * possible targets`, or both: `; <u> of its <n> calls are unresolved and <a> have several possible targets`.
 * One is written as one: `1 of its <n> calls is unresolved`, `1 has several possible targets`; and for one
 * call in all: `; its only call is resolved`, `is unresolved` or `has several possible targets`.
 */
// SEAT
export function callsText(calls: CallsConfidence): string {
  throw new Error(`SEAT: callsText (${typeof calls})`);
}
