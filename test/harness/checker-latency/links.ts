// REAL (BMO-161 RED, controller decision 323): the CALLS links of an index graph, what a
// configuration adds over A, where it overrules python-path, and the precision draw.
import type { GraphPayload } from '@cpg/model';
import { rank } from './sample';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const answered = (l: Link): boolean => l.status === 'resolved' || l.status === 'external';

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
export function callsLinks(payload: GraphPayload): Link[] {
  const links: Link[] = [];
  for (const e of payload.edges) {
    if (e.type !== 'CALLS') continue;
    const status = e.data?.['status'];
    const by = e.data?.['resolvedBy'];
    const conf = e.data?.['confidence'];
    links.push({
      call: e.source,
      target: e.target,
      status: typeof status === 'string' ? status : '-',
      resolvedBy: typeof by === 'string' ? by : 'extractor',
      confidence: typeof conf === 'number' ? conf : null,
    });
  }
  return links.toSorted((a, b) => cmp(a.call, b.call) || cmp(a.target, b.target));
}

/**
 * `calls`: the nodes of type CALL. `linked`: the distinct CALL ids with at least one CALLS edge whose
 * status is `resolved` or `external`.
 */
export function linkedCalls(payload: GraphPayload): { calls: number; linked: number } {
  let calls = 0;
  for (const n of payload.nodes) if (n.type === 'CALL') calls += 1;
  const linked = new Set(
    callsLinks(payload)
      .filter(answered)
      .map((l) => l.call),
  );
  return { calls, linked: linked.size };
}

/**
 * The links of `other` whose status is `resolved` or `external` and whose (call, target) pair `base`
 * does not hold with any status; in `other`'s order.
 */
export function addedLinks(base: readonly Link[], other: readonly Link[]): Link[] {
  const held = new Set(base.map((l) => `${l.call}\0${l.target}`));
  return other.filter((l) => answered(l) && !held.has(`${l.call}\0${l.target}`));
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
export function overruled(base: readonly Link[], other: readonly Link[]): Overruled[] {
  const group = (links: readonly Link[]): Map<string, Link[]> => {
    const m = new Map<string, Link[]>();
    for (const l of links) m.set(l.call, [...(m.get(l.call) ?? []), l]);
    return m;
  };
  const before = group(base);
  const after = group(other);
  const out: Overruled[] = [];
  for (const [call, b] of before) {
    const held = b.some(
      (l) =>
        l.resolvedBy === 'python-path' &&
        (l.status === 'resolved' || l.status === 'external' || l.status === 'ambiguous'),
    );
    if (!held) continue;
    const a = after.get(call) ?? [];
    const bt = new Set(b.map((l) => l.target));
    const at = new Set(a.map((l) => l.target));
    if (bt.size === at.size && [...bt].every((t) => at.has(t))) continue;
    out.push({ call, before: b, after: a });
  }
  return out.toSorted((x, y) => cmp(x.call, y.call));
}

/**
 * The precision draw: `pool` in ascending rank(seed, `<call> -> <target>`) (sample.ts), the first `n`
 * (all of them when the pool is smaller).
 */
export function draw(pool: readonly Link[], n: number, seed: string): Link[] {
  const key = (l: Link): string => rank(seed, `${l.call} -> ${l.target}`);
  return pool.toSorted((a, b) => cmp(key(a), key(b))).slice(0, n);
}
