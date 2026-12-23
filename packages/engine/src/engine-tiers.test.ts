// L2d (controller decisions 231 and 256): EngineConfig.tiers is the one tier set an engine extracts with.
// C-EXTRACT (L2c amendment): with tiers.cfg false a file is the tiers-on file minus the statement tier,
// byte for byte. So over every ladder rung the engine's whole graph with tiers { cfg: false } is its graph
// with the tier on minus the tier, line for line as canonical JSON, and holds no element of the tier;
// tiers absent and tiers { cfg: true } are one graph. The tier is 04-schema's statement_tier: the labels
// STATEMENT, CONTROL_STRUCTURE, RETURN and METHOD_RETURN, and the edges CFG, CONTAINS, HAS_CALL and (L3) CDG
// (an import statement's node is its IMPORT, which exists without the tier). Expected values come from
// that contract and the schema, never from a run: the test compares the engine with itself.
// L4b.2 (ND-14 as amended by decision 281 Q-B): a REACHING_DEF with a statement-tier endpoint is the
// tier's too. Off and on also differ in a PARAM's REACHING_DEF into a CALL where the METHOD rebinds the
// parameter or no path reaches the CALL; no ladder rung has either, so every rung stays line for line.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphPayload } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { createEngine, type EngineConfig } from './engine';

const LADDER = join(__dirname, '../../../fixtures/ladder');
const RUNGS = readdirSync(LADDER, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name);
const TIER_LABELS: readonly string[] = [
  'STATEMENT',
  'CONTROL_STRUCTURE',
  'RETURN',
  'METHOD_RETURN',
];
// CDG joins the tier in L3 (CPG layers phase 3).
const TIER_EDGES: readonly string[] = ['CFG', 'CONTAINS', 'HAS_CALL', 'CDG'];

const canon = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canon);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canon(Reflect.get(value, key))]),
    );
  }
  return value;
};

/**
 * `node` less METHOD's three complexity numbers (owner request 2026-12-23): values of the tier, written on
 * the METHOD only when its tier is (packages/extract cfg/complexity.ts), so no part of the comparison.
 */
function untiered(node: GraphPayload['nodes'][number]): GraphPayload['nodes'][number] {
  if (node.data === undefined || !Object.hasOwn(node.data, 'cyclomatic_complexity')) return node;
  const {
    cyclomatic_complexity: _cyclomatic,
    cognitive_complexity: _cognitive,
    max_nesting_depth: _nesting,
    ...data
  } = node.data;
  return { ...node, data };
}

interface Line {
  readonly text: string;
  readonly tier: boolean;
}

/** The whole graph as canonical JSON lines, nodes then edges, each sorted; each marked tier or not. */
function linesOf(payload: GraphPayload): Line[] {
  // Decision 288: a REACHING_DEF is the tier's when an endpoint is a node a METHOD CONTAINS (a
  // STATEMENT, CONTROL_STRUCTURE or RETURN, or a body import's IMPORT): the model ladder test's rule.
  const tierIds = new Set(payload.edges.filter((e) => e.type === 'CONTAINS').map((e) => e.target));
  const nodes = payload.nodes.map((n) => ({
    text: JSON.stringify(canon({ n: untiered(n) })),
    tier: TIER_LABELS.includes(n.type ?? ''),
  }));
  const edges = payload.edges.map((e) => ({
    text: JSON.stringify(canon({ e })),
    tier:
      TIER_EDGES.includes(e.type ?? '') ||
      (e.type === 'REACHING_DEF' && (tierIds.has(e.source) || tierIds.has(e.target))),
  }));
  const byText = (a: Line, b: Line): number => Number(a.text > b.text) - Number(a.text < b.text);
  return [...nodes.toSorted(byText), ...edges.toSorted(byText)];
}

async function graphOf(root: string, tiers?: EngineConfig['tiers']): Promise<Line[]> {
  const engine = createEngine({
    version: '0',
    consumers: { inspect: false, store: 'memory', vscode: false },
    ...(tiers === undefined ? {} : { tiers }),
  });
  const session = await engine.connect({ host: 'h', port: 1, graph: 'g' }, { readOnly: false });
  await engine.index(
    { config: { root }, session, resumeFrom: null },
    () => {},
    new AbortController().signal,
  );
  const payload = await engine.inspect(session, { root });
  await session.close();
  return linesOf(payload);
}

const texts = (lines: readonly Line[]): string[] => lines.map((line) => line.text);

describe('EngineConfig.tiers: off is the tiers-on graph minus the statement tier (L2d, decision 256)', () => {
  it('the ladder holds every label and edge type of the tier when it is on (anti-vacuity)', async () => {
    const seen = new Set<string>();
    for (const rung of RUNGS) {
      // oxlint-disable-next-line no-await-in-loop -- one engine at a time
      for (const line of await graphOf(join(LADDER, rung, 'ws'))) {
        if (!line.tier) continue;
        const parsed: unknown = JSON.parse(line.text);
        const element = Reflect.get(Object(parsed), 'n') ?? Reflect.get(Object(parsed), 'e');
        seen.add(String(Reflect.get(Object(element), 'type')));
      }
    }
    // L4b.2: and a REACHING_DEF with a tier endpoint (rung 14's statements read their variables).
    expect([...seen].toSorted()).toEqual(
      [...TIER_LABELS, ...TIER_EDGES, 'REACHING_DEF'].toSorted(),
    );
  });

  it.each(RUNGS)('%s', async (rung) => {
    const root = join(LADDER, rung, 'ws');
    const absent = await graphOf(root);
    const on = await graphOf(root, { cfg: true });
    const off = await graphOf(root, { cfg: false });
    expect(texts(on)).toEqual(texts(absent));
    expect(texts(off.filter((line) => line.tier))).toEqual([]);
    expect(texts(off)).toEqual(texts(on.filter((line) => !line.tier)));
  });
});
