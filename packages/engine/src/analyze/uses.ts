/**
 * Who depends on a function: what the rules that rank or group functions read beside a call's own target
 * (hub, and centrality and community through projection.ts). Reads only @cpg/model, through graph.ts.
 *
 * - A function read as a value (REFERENCES, schema version 22; loop 13 decisions 596 and 597). A use is
 *   no call: nothing says when, or whether, the function runs. It counts as one all the same, because
 *   these rules ask who depends on a function, not who runs it: whoever passes, stores, returns or
 *   renders a function breaks with it as a caller does. A pair counts once, however often the one calls
 *   or uses the other, so a use never adds to a call.
 * - A function a field holds (`onUnload = () => {..}`), called or used through the field (loop 13
 *   decision 603). Known limit: the graph does not tell the writes of a field, so one that is given
 *   another function later still stands for the function it was declared with.
 */
import type { GraphEdge, GraphNode } from '@cpg/model';
import type { GraphIndex } from './graph';
import type { SkippedTally } from './types';

/** `{ REFERENCES: tally }`, or `{}` for a tally that counts nothing (SkippedTally). */
// SEAT
export function referencesTally(_tally: Readonly<Record<string, number>>): SkippedTally {
  throw new Error('SEAT: referencesTally (sprint 13O-b)');
}

/** One place where a function is read as a value. */
export interface FunctionUse {
  /** The METHOD the read is in, or the MODULE for one at module or class level. */
  readonly user: GraphNode;
  /** The METHODs that DEFINE what it reads: distinct, at least one (several for an overloaded function). */
  readonly functions: readonly GraphNode[];
}

/** `functionUses`' answer. */
export interface FunctionUses {
  readonly uses: readonly FunctionUse[];
  /** The places that gave no use, by reason (SkippedTally's keys, under REFERENCES). */
  readonly skipped: Readonly<Record<string, number>>;
}

/**
 * Every place the REFERENCES edges of a METHOD or a MODULE tell. A place is one user, line and column:
 * an ambiguous read has an edge per candidate there and is one place, as an ambiguous call is one call
 * (BMO-266).
 *
 * Each edge goes through `functionDefiners`. A place counts in `skipped` once per reason an edge of it
 * was refused for, and once as `callee-not-function` when a definer is no METHOD (the resolve pass
 * writes no such edge). A read the resolver could not link has no edge and no carrier, so nothing here
 * counts it.
 *
 * Kept per index: the same index gives the same object.
 */
// SEAT
export function functionUses(_index: GraphIndex): FunctionUses {
  throw new Error('SEAT: functionUses (sprint 13O-b)');
}

/**
 * `usableDefiners` of a CALLS or REFERENCES edge, with each field that holds a function written there
 * read as that function: for a MEMBER, the inline METHOD that DEFINES nothing and whose name token is
 * the MEMBER's, as DefinitionLookup.holdsFunction reads it (loop 13 decision 597). Any other definer
 * stays as it is, a MEMBER that holds no function included. `skipped` counts as usableDefiners counts.
 */
// SEAT
export function functionDefiners(
  _index: GraphIndex,
  _edge: GraphEdge,
  _skipped: Record<string, number>,
): readonly GraphNode[] {
  throw new Error('SEAT: functionDefiners (sprint 13O-b)');
}
