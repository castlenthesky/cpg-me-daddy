// Graph invariants (U5.1.3; ported from 27361a3 packages/engine/test/support/invariants.ts, reads
// over GRAPH.RO_QUERY through FalkorGraphClient). REAL: every export. Every integration test ends by
// asserting them (beside test/support/schema-conformance.ts), so a change that corrupts the graph
// fails the suite that made the change rather than the next person's.
//
//   duplicate SYMBOL fqns  The fqn is the join key cross-file edges resolve through. Two SYMBOLs
//                          sharing one fqn means a replace inserted instead of merging (the UNIQUE
//                          SYMBOL(fqn) constraint should make this impossible after bootstrap).
//   orphan SYMBOLs         A SYMBOL nothing points at. The orphan sweep (C-STORE INV-25) removes
//                          every SYMBOL a write leaves with no incoming edge, inside the write, so
//                          after any applied write there must be none.
//   non-ready FILEs        A FILE's status brackets its replace. One left out of 'ready' means a
//                          replace died mid-flight and that file's slice of the graph is torn.
//                          'error' is no such FILE: an applied ERROR replace-file leaves it
//                          (C-STORE INV-26, sprint 89p). Nor is 'stale': a mark-stale leaves it
//                          over a ready FILE, its code whole (C-STORE INV-27, sprint 89b).
//   sweep scaffold         The INV-25 sweep's transient anchor and its ALIAS_OF edges (BMO-158,
//                          controller decision 196) live only inside the write's one statement:
//                          never committed, not even by a write that timed out. So no node without
//                          a label, and no ALIAS_OF edge out of a node that is no SYMBOL.

import type { VerifyResult } from '@cpg/model';
import type { FalkorGraphClient } from '../../src/falkor/types';

async function count(client: FalkorGraphClient, cypher: string): Promise<number> {
  const { data } = await client.roQuery<{ n: number }>(cypher);
  return data[0]?.n ?? 0;
}

/** Runs the global checks and reports every problem, not just the first. */
async function checkGraphInvariants(client: FalkorGraphClient): Promise<VerifyResult> {
  const problems: string[] = [];

  const dup = await count(
    client,
    'MATCH (s:SYMBOL) WITH s.fqn AS f, count(*) AS c WHERE c > 1 RETURN count(*) AS n',
  );
  if (dup !== 0) {
    const names = await client.roQuery<{ f: string; c: number }>(
      'MATCH (s:SYMBOL) WITH s.fqn AS f, count(*) AS c WHERE c > 1 RETURN f, c ORDER BY f LIMIT 10',
    );
    problems.push(
      `${dup} duplicate SYMBOL fqn(s): ${names.data.map((r) => `${r.f} x${r.c}`).join(', ')}`,
    );
  }

  const orphans = await count(client, 'MATCH (s:SYMBOL) WHERE NOT (s)<-[]-() RETURN count(s) AS n');
  if (orphans !== 0) {
    const names = await client.roQuery<{ f: string }>(
      'MATCH (s:SYMBOL) WHERE NOT (s)<-[]-() RETURN s.fqn AS f ORDER BY f LIMIT 10',
    );
    problems.push(`${orphans} orphan SYMBOL(s): ${names.data.map((r) => r.f).join(', ')}`);
  }

  const nonReady = await count(
    client,
    "MATCH (f:FILE) WHERE NOT f.status IN ['ready', 'error', 'stale'] RETURN count(f) AS n",
  );
  if (nonReady !== 0) {
    const names = await client.roQuery<{ p: string; s: string }>(
      "MATCH (f:FILE) WHERE NOT f.status IN ['ready', 'error', 'stale'] RETURN f.path AS p, f.status AS s ORDER BY p LIMIT 10",
    );
    problems.push(
      `${nonReady} FILE(s) left in non-ready status: ${names.data.map((r) => `${r.p}=${r.s}`).join(', ')}`,
    );
  }

  const unlabeled = await count(client, 'MATCH (n) WHERE size(labels(n)) = 0 RETURN count(n) AS n');
  if (unlabeled !== 0) {
    problems.push(`${unlabeled} node(s) with no label: a sweep anchor was committed`);
  }

  const strayAliases = await count(
    client,
    "MATCH (x)-[e]->() WHERE type(e) = 'ALIAS_OF' AND NOT x:SYMBOL RETURN count(e) AS n",
  );
  if (strayAliases !== 0) {
    problems.push(`${strayAliases} ALIAS_OF edge(s) out of a node that is no SYMBOL`);
  }

  return { ok: problems.length === 0, problems };
}

/** Throws unless the graph satisfies every global invariant; lists every problem at once. */
export async function assertGraphInvariants(client: FalkorGraphClient): Promise<void> {
  const result = await checkGraphInvariants(client);
  if (!result.ok) {
    const lines = result.problems.map((p) => `  - ${p}`).join('\n');
    throw new Error(`Graph invariants violated in "${client.graphName}":\n${lines}`);
  }
}
