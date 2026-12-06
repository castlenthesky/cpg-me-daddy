// SEAT (BMO-161 RED, controller decision 323): the CALLS links of an index graph, what a
// configuration adds over A, where it overrules python-path, and the precision draw.
import type { GraphPayload } from '@cpg/model';

export interface Link {
  /** The CALL id: the edge's source. */
  readonly call: string;
  /** The SYMBOL fqn: the edge's target. */
  readonly target: string;
  /** data.status when a string, else '-'. */
  readonly status: string;
  /** data.resolvedBy when a string, else 'extractor' (an I11 edge has none). */
  readonly resolvedBy: string;
  /** data.confidence when a number, else null. */
  readonly confidence: number | null;
}

/** Every edge of type CALLS, as a Link, sorted by call then target (code-unit order). */
export function callsLinks(_payload: GraphPayload): Link[] {
  throw new Error('SEAT: callsLinks');
}

/**
 * `calls`: the nodes of type CALL. `linked`: the distinct CALL ids with at least one CALLS edge whose
 * status is `resolved` or `external`.
 */
export function linkedCalls(_payload: GraphPayload): { calls: number; linked: number } {
  throw new Error('SEAT: linkedCalls');
}

/**
 * The links of `other` whose status is `resolved` or `external` and whose (call, target) pair `base`
 * does not hold with any status; in `other`'s order.
 */
export function addedLinks(_base: readonly Link[], _other: readonly Link[]): Link[] {
  throw new Error('SEAT: addedLinks');
}

/** A call python-path answered in `base` whose links `other` changed. */
export interface Overruled {
  readonly call: string;
  /** `base`'s links of the call, in `base`'s order. */
  readonly before: readonly Link[];
  /** `other`'s links of the call, in `other`'s order; [] when it has none. */
  readonly after: readonly Link[];
}

/**
 * The calls that hold, in `base`, a link with resolvedBy `python-path` and status `resolved`,
 * `external` or `ambiguous`, and whose set of targets in `other` differs from their set of targets in
 * `base`; sorted by call.
 */
export function overruled(_base: readonly Link[], _other: readonly Link[]): Overruled[] {
  throw new Error('SEAT: overruled');
}

/**
 * The precision draw: `pool` in ascending rank(seed, `<call> -> <target>`) (sample.ts), the first `n`
 * (all of them when the pool is smaller).
 */
export function draw(_pool: readonly Link[], _n: number, _seed: string): Link[] {
  throw new Error('SEAT: draw');
}
