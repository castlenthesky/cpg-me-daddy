// BMO-161 RED (controller decision 323): each action's live batch, cascade, drain and done, read from
// the watch's events. Expected values from events.ts's contract by hand.
import type { WatchEvent } from '@cpg/engine';
import type { GraphDelta } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { matchActions, type Action } from './events';
import { wp } from './fake-link.test.support';

type Batch = Extract<WatchEvent, { kind: 'batch' }>;

const delta = (file: string, producer: 'code' | 'filesystem' = 'code'): GraphDelta => ({
  seq: 0,
  file: wp(file),
  revision_id: 'r',
  producer,
  addedNodes: [],
  addedEdges: [],
  removedNodeIds: [],
});

function batch(
  at: number,
  cause: Batch['cause'],
  o: { paths?: string[]; origins?: string[]; t2t3?: number; deltas?: GraphDelta[] } = {},
): Batch {
  return {
    kind: 'batch',
    seq: 0,
    at,
    cause,
    ...(o.origins !== undefined ? { origins: o.origins.map(wp) } : {}),
    changes: (o.paths ?? []).map((p) => ({
      kind: 'changed' as const,
      entry: 'file' as const,
      path: wp(p),
      observedAt: at,
    })),
    write: { nodesWritten: 0, edgesWritten: 0, statementCount: 0 },
    latencyMs: { t0_t1: null, t1_t2: 5, t2_t3: o.t2t3 ?? 0, total: 5 + (o.t2t3 ?? 0) },
    deltas: o.deltas ?? [],
    graphSeq: 0,
  };
}

const action = (
  id: number,
  t0: number,
  paths: string[],
  kind: Action['kind'] = 'save',
): Action => ({
  id,
  kind,
  paths,
  t0,
});

describe('matchActions', () => {
  it('a save: its live batch, no cascade: done is the live batch', () => {
    const events: WatchEvent[] = [batch(1130, 'live', { paths: ['a.py'], t2t3: 30 })];
    expect(matchActions([action(1, 1000, ['a.py'])], events)).toEqual([
      {
        id: 1,
        live: 130,
        pipeline: 30,
        done: 130,
        cascadeEvents: 0,
        cascadeFiles: 0,
        drainFiles: 0,
      },
    ]);
  });

  it('a cascade within budget and a drain: files counted distinct, code deltas only; done the last', () => {
    const events: WatchEvent[] = [
      batch(1100, 'live', { paths: ['m.py'], t2t3: 40 }),
      // An unrelated cascade (another origin) in the window: not this action's.
      batch(1200, 'cascade', { origins: ['other.py'], deltas: [delta('x.py')] }),
      batch(1300, 'cascade', {
        origins: ['m.py'],
        deltas: [delta('d1.py'), delta('d2.py'), delta('d1.py'), delta('fs', 'filesystem')],
      }),
      batch(2500, 'cascade', { origins: ['m.py'], deltas: [delta('d3.py')] }),
      batch(4000, 'cascade', {
        origins: ['m.py', 'z.py'],
        deltas: [delta('d4.py'), delta('d3.py')],
      }),
    ];
    expect(matchActions([action(7, 1000, ['m.py'], 'cascade')], events)).toEqual([
      {
        id: 7,
        live: 100,
        pipeline: 40,
        done: 3000,
        cascadeEvents: 3,
        cascadeFiles: 2,
        drainFiles: 2,
      },
    ]);
  });

  it('a rename: either path matches the live batch and the origins', () => {
    const events: WatchEvent[] = [
      batch(5050, 'live', { paths: ['p/new.py', 'p/old.py'], t2t3: 12 }),
      batch(5150, 'cascade', { origins: ['p/old.py'], deltas: [delta('user.py')] }),
    ];
    expect(matchActions([action(3, 5000, ['p/old.py', 'p/new.py'], 'rename')], events)).toEqual([
      {
        id: 3,
        live: 50,
        pipeline: 12,
        done: 150,
        cascadeEvents: 1,
        cascadeFiles: 1,
        drainFiles: 0,
      },
    ]);
  });

  it("windows: an event at or after the next action's t0 is the next action's; before t0 is no one's", () => {
    const events: WatchEvent[] = [
      // Before the first t0: ignored.
      batch(900, 'live', { paths: ['a.py'] }),
      batch(1050, 'live', { paths: ['a.py'], t2t3: 3 }),
      // At the next t0: the second action's, though it names a.py too.
      batch(2000, 'live', { paths: ['a.py', 'b.py'], t2t3: 4 }),
      batch(2100, 'cascade', { origins: ['a.py', 'b.py'], deltas: [delta('c.py')] }),
    ];
    expect(matchActions([action(1, 1000, ['a.py']), action(2, 2000, ['b.py'])], events)).toEqual([
      { id: 1, live: 50, pipeline: 3, done: 50, cascadeEvents: 0, cascadeFiles: 0, drainFiles: 0 },
      { id: 2, live: 0, pipeline: 4, done: 100, cascadeEvents: 1, cascadeFiles: 1, drainFiles: 0 },
    ]);
  });

  it('a rescan batch is a live batch; a cascade before the live batch is not the action own', () => {
    const events: WatchEvent[] = [
      batch(1010, 'cascade', { origins: ['a.py'], deltas: [delta('early.py')] }),
      batch(1020, 'live', { paths: ['other.py'] }),
      batch(1080, 'rescan', { paths: ['a.py'], t2t3: 9 }),
    ];
    expect(matchActions([action(1, 1000, ['a.py'])], events)).toEqual([
      { id: 1, live: 80, pipeline: 9, done: 80, cascadeEvents: 0, cascadeFiles: 0, drainFiles: 0 },
    ]);
  });

  it('no live batch: live, pipeline and done null, no cascade counted', () => {
    const events: WatchEvent[] = [
      batch(1100, 'cascade', { origins: ['a.py'], deltas: [delta('d.py')] }),
      { kind: 'warning', seq: 1, at: 1200, message: 'w' },
    ];
    expect(matchActions([action(1, 1000, ['a.py'])], events)).toEqual([
      {
        id: 1,
        live: null,
        pipeline: null,
        done: null,
        cascadeEvents: 0,
        cascadeFiles: 0,
        drainFiles: 0,
      },
    ]);
  });

  // BMO-161 post (sabotage V2): a window ends before the next action's t0.
  it('an event at the next action t0 is the next action, not this one', () => {
    const events: WatchEvent[] = [batch(2000, 'live', { paths: ['a.py'] })];
    expect(
      matchActions([action(1, 1000, ['a.py']), action(2, 2000, ['a.py'])], events).map((m) => [
        m.id,
        m.live,
      ]),
    ).toEqual([
      [1, null],
      [2, 0],
    ]);
  });

  // BMO-161 post (sabotage V11): cascadeFiles counts the first cascade event, drainFiles the later.
  it('cascadeFiles is the first cascade event; a later, smaller one is the drain', () => {
    const events: WatchEvent[] = [
      batch(1100, 'live', { paths: ['a.py'] }),
      batch(1200, 'cascade', { origins: ['a.py'], deltas: [delta('b.py'), delta('c.py')] }),
      batch(1300, 'cascade', { origins: ['a.py'], deltas: [delta('d.py')] }),
    ];
    expect(matchActions([action(1, 1000, ['a.py'])], events)).toEqual([
      {
        id: 1,
        live: 100,
        pipeline: 0,
        done: 300,
        cascadeEvents: 2,
        cascadeFiles: 2,
        drainFiles: 1,
      },
    ]);
  });
});
