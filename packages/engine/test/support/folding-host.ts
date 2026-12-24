// A host of a watch, doing what the VS Code panel and the browser inspector do (controller decisions 82 to 85):
// it takes a snapshot of the session's own store (`engine.inspect`), folds each delta into it in order, and
// takes another snapshot when a delta skips a seq. It then holds the store's graph (loop 14 decision 662).

import { applyGraphDelta, type GraphDelta, type GraphPayload } from '@cpg/model';
import type { CpgEngine, EngineSession, IndexConfig, WatchEvent } from '../../src/port';

const byText = (a: string, b: string): number => Number(a > b) - Number(a < b);
const entries = (data: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify(Object.entries(data).toSorted(([x], [y]) => byText(x, y)));

/** Every node (but its write's `version` and `indexed_at`) and every edge, with their properties. */
export const linesOf = (g: GraphPayload): string[] =>
  [
    ...g.nodes.map((n) => {
      const { version: _version, indexed_at: _at, ...rest } = n.data ?? {};
      return `${n.id} ${entries(rest)}`;
    }),
    ...g.edges.map((e) => `${e.source} -${String(e.type)}-> ${e.target} ${entries(e.data)}`),
  ].toSorted(byText);

/** The same, a FILE with what its filesystem op writes: no delta carries the rest (stop-list 189). */
const seenOf = (g: GraphPayload): string[] =>
  linesOf({
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.type !== 'FILE') return n;
      const { path, name, language, content_hash, revision_id } = n.data ?? {};
      return { ...n, data: { path, name, language, content_hash, revision_id } };
    }),
  });

/** What the lines of one graph have beside another's, each way, a line that is there twice counted twice. */
export function between(name: string, got: readonly string[], want: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const line of want) left.set(line, (left.get(line) ?? 0) + 1);
  const extra: string[] = [];
  for (const line of got) {
    const count = left.get(line) ?? 0;
    if (count === 0) extra.push(line);
    else left.set(line, count - 1);
  }
  const missing = [...left].flatMap(([line, count]) => Array.from({ length: count }, () => line));
  return [...extra.map((l) => `${name} has ${l}`), ...missing.map((l) => `${name} lacks ${l}`)];
}

const deltasOf = (event: WatchEvent): readonly GraphDelta[] =>
  event.kind === 'batch' ? event.deltas : [];

/** The graph seq the last of `events` ended on: what a host stamps its snapshot with. */
const graphSeqOf = (events: readonly WatchEvent[]): number =>
  events.findLast((e) => e.kind === 'ready' || e.kind === 'batch')?.graphSeq ?? 0;

/**
 * How often the deltas of `events` skip a seq, each skip having every host read again, and what is wrong with
 * the stream: a seq that repeats or skips more than one, an empty delta, a graphSeq that is not the last delta's.
 */
export function streamOf(events: readonly WatchEvent[]): { skips: number; problems: string[] } {
  let seq = 0;
  let skips = 0;
  const problems: string[] = [];
  for (const event of events) {
    for (const delta of deltasOf(event)) {
      if (delta.seq === seq + 2) skips += 1;
      else if (delta.seq !== seq + 1)
        problems.push(`seq ${String(delta.seq)} after ${String(seq)}`);
      seq = delta.seq;
      const { addedNodes, addedEdges, removedNodeIds, removedSymbolIds, removedPackageIds } = delta;
      const parts = [addedNodes, addedEdges, removedNodeIds, removedSymbolIds, removedPackageIds];
      if (parts.every((part = []) => part.length === 0)) {
        problems.push(`an empty delta: ${delta.file}`);
      }
    }
    if (event.kind === 'batch' && event.graphSeq !== seq) {
      problems.push(`graphSeq ${String(event.graphSeq)} after seq ${String(seq)}`);
    }
  }
  return { skips, problems };
}

/** A host that starts now. Its `follow` is for when the watch is quiet: no write is on its way to the store. */
export interface FoldingHost {
  /** Folds what `events` has gained since; what the view then has beside the store, each way. */
  follow(): Promise<string[]>;
}

export async function openHost(
  engine: CpgEngine,
  session: EngineSession,
  config: IndexConfig,
  events: readonly WatchEvent[],
): Promise<FoldingHost> {
  const snapshot = async (): Promise<GraphPayload> => ({
    ...(await engine.inspect(session, config)),
    seq: graphSeqOf(events),
  });
  let next = events.length;
  let view = await snapshot();
  return {
    async follow() {
      const problems: string[] = [];
      const deltas = events.slice(next).flatMap(deltasOf);
      next = events.length;
      for (const delta of deltas) {
        const folded = applyGraphDelta(view, delta);
        if (folded.outcome === 'applied') view = folded.payload;
        else if (folded.outcome === 'malformed') problems.push(`a malformed delta: ${delta.file}`);
        // oxlint-disable-next-line no-await-in-loop -- at most once: the deltas after it are in the snapshot
        else if (folded.outcome === 'gap') view = await snapshot();
      }
      return [...problems, ...between('the view', seenOf(view), seenOf(await snapshot()))];
    },
  };
}
