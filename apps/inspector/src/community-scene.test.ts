// What the communities view draws. Expected values are worked out by hand from the maps below.

import type { CommunityMap } from '@cpg/model';
import { describe, expect, it } from 'vitest';
import { assignSlots, CommunityState, DARK_HUES, LIGHT_HUES } from './community-scene';
import { hexToRgba } from './node-types';

/** `sizes[n]` modules per community, `n-0`, `n-1`, ..., all in package p; no links unless given. */
function mapOf(sizes: readonly number[], links: CommunityMap['links'] = []): CommunityMap {
  let next = 0;
  const communities = sizes.map((size, n) => ({
    label: `x/${String(n)}.ts`,
    cohesion: 0.625,
    members: Array.from({ length: size }, () => next++),
  }));
  return {
    modules: communities.flatMap(({ members }, n) =>
      members.map((_, i) => ({ id: `${String(n)}-${String(i)}`, package: 0 })),
    ),
    packages: ['p'],
    links,
    partitions: [{ scope: null, modularity: 0.5, communities }],
  };
}

function open(map: CommunityMap): CommunityState {
  const state = new CommunityState();
  state.setMap(map);
  state.setOn(true);
  return state;
}

const colours = (state: CommunityState): Map<string, string> =>
  new Map(state.scene()?.points.map(({ id, color }) => [id, color.join()]));

describe('assignSlots', () => {
  it('numbers groups in order when there were none', () => {
    expect(assignSlots([['a'], ['b'], ['c']], new Map())).toEqual([0, 1, 2]);
  });

  it('keeps the slot of the group it shares most with, whatever the order now', () => {
    const earlier = new Map([
      ['a', 0],
      ['b', 0],
      ['c', 1],
      ['d', 1],
      ['e', 1],
    ]);
    expect(assignSlots([['c', 'd', 'e', 'b'], ['a']], earlier)).toEqual([1, 0]);
  });

  it('of two groups split from one, the larger share keeps the slot and the other takes a free one', () => {
    const earlier = new Map([
      ['a', 0],
      ['b', 0],
      ['c', 0],
      ['d', 1],
    ]);
    expect(assignSlots([['a'], ['b', 'c'], ['d']], earlier)).toEqual([2, 0, 1]);
  });
});

describe('CommunityState', () => {
  it('draws nothing while off, or with no map', () => {
    const state = new CommunityState();
    state.setOn(true);
    expect([state.on, state.row(), state.scene()]).toEqual([false, undefined, undefined]);
    state.setMap(mapOf([2]));
    expect(state.scene()).toBeUndefined();
    expect(state.row()?.text).toBe('Communities (1)');
  });

  it('offers no view of a graph with no modules', () => {
    const state = new CommunityState();
    state.setMap(mapOf([]));
    expect(state.row()).toBeUndefined();
  });

  it('gives eight communities a colour each and the rest one neutral, never a repeat', () => {
    const state = open(mapOf(Array.from({ length: 10 }, () => 2)));
    const seen = Array.from({ length: 10 }, (_, n) => colours(state).get(`${String(n)}-0`));
    expect(new Set(seen.slice(0, 8)).size).toBe(8);
    expect(seen[8]).toBe(seen[9]);
    expect(seen.slice(0, 8)).not.toContain(seen[8]);
  });

  it('keeps a community its colour and its place when another outgrows it', () => {
    const state = open(mapOf([3, 2]));
    const before = state.scene();
    const colour = colours(state).get('1-0');
    const map = mapOf([3, 2]);
    const [first, second] = map.partitions[0]?.communities ?? [];
    if (first === undefined || second === undefined) throw new Error('two communities');
    // 0-2 moves over: community 1 is now the larger, so it is listed first.
    state.setMap({
      ...map,
      partitions: [
        {
          scope: null,
          modularity: 0.5,
          communities: [
            { ...second, members: [2, 3, 4] },
            { ...first, members: [0, 1] },
          ],
        },
      ],
    });
    expect(colours(state).get('1-0')).toBe(colour);
    const clusterOf = (scene: typeof before): number | undefined =>
      scene?.points.find(({ id }) => id === '1-0')?.cluster;
    expect(clusterOf(state.scene())).toBe(clusterOf(before));
    // Its name goes where it is: the larger is listed first and still second on the canvas.
    expect(state.scene()?.labels.map(({ cluster }) => cluster)).toEqual([1, 0]);
  });

  it('counts links inside and between, and lists size and cohesion', () => {
    // 0-0, 0-1 | 1-0, 1-1.
    const scene = open(
      mapOf(
        [2, 2],
        [
          [0, 1, 1],
          [1, 2, 1],
          [2, 3, 1],
        ],
      ),
    ).scene();
    expect(scene?.linkRows.map(({ text }) => text)).toEqual([
      'Inside a community (2)',
      'Between communities (1)',
    ]);
    expect(scene?.groupRows.map(({ text }) => text)).toEqual([
      'x/0.ts (2, 63% inside)',
      'x/1.ts (2, 63% inside)',
    ]);
  });

  it('gathers and counts the modules in no community', () => {
    const map = mapOf([2]);
    const scene = open({ ...map, modules: [...map.modules, { id: 'z', package: 0 }] }).scene();
    expect(scene?.groupRows.at(-1)?.text).toBe('Not in a community (1)');
    expect(scene?.points.map(({ id, cluster }) => [id, cluster])).toEqual([
      ['0-0', 0],
      ['0-1', 0],
      ['z', 1],
    ]);
    expect(scene?.clusterPositions).toHaveLength(4);
  });

  it('says when there is no clear structure, and does not call its links inside or between', () => {
    const map = mapOf([2], [[0, 1, 1]]);
    const scene = open({
      ...map,
      partitions: [{ scope: null, modularity: 0.12, communities: [] }],
    }).scene();
    expect(scene?.groupRows.map(({ text }) => text)).toEqual(['No clear communities (2)']);
    expect(scene?.groupRows[0]?.title).toContain('0.12');
    expect(scene?.linkRows.map(({ text }) => text)).toEqual(['Links (1)']);
    expect(scene?.links[0]?.note).toBe('Link, weight 1');
  });

  it('a focus dims the rest, but for the links that reach it', () => {
    const state = open(
      mapOf(
        [2, 2, 2],
        [
          [0, 1, 1],
          [1, 2, 1],
          [2, 3, 1],
          [3, 4, 1],
        ],
      ),
    );
    state.toggleFocus('community:0');
    const scene = state.scene();
    expect(scene?.points.map(({ color }) => color[3])).toEqual([1, 1, 0.15, 0.15, 0.15, 0.15]);
    const faint = scene?.links.map(({ color }) => color[3] < 0.1);
    expect(faint).toEqual([false, false, true, true]);
  });

  it('stops dimming when the focused community is hidden or gone', () => {
    const state = open(mapOf([2, 2]));
    const dimmed = (): number =>
      state.scene()?.points.filter(({ color }) => color[3] < 1).length ?? -1;
    state.toggleFocus('community:1');
    expect(dimmed()).toBe(2);
    state.toggleHidden('community:1');
    expect(dimmed()).toBe(0);
    state.toggleHidden('community:1');
    state.setMap(mapOf([2]));
    expect(dimmed()).toBe(0);
  });

  it('draws in the hues for its page, darker ink on a light one', () => {
    const state = open(mapOf([2, 2], [[1, 2, 1]]));
    const [r, g, b] = hexToRgba(DARK_HUES[0] ?? '');
    expect(state.scene()?.points[0]?.color).toEqual([r, g, b, 1]);
    expect(state.scene()?.links[0]?.color[0]).toBeGreaterThan(0.5);
    state.setLight(true);
    const [lr, lg, lb] = hexToRgba(LIGHT_HUES[0] ?? '');
    expect(state.scene()?.points[0]?.color).toEqual([lr, lg, lb, 1]);
    expect(state.scene()?.links[0]?.color[0]).toBeLessThan(0.5);
  });

  it('pulls less between communities, draws heavier links wider and busier modules larger', () => {
    const scene = open(
      mapOf(
        [2, 2],
        [
          [0, 1, 1],
          [1, 2, 1],
          [2, 3, 5],
        ],
      ),
    ).scene();
    const [light, between, heavy] = scene?.links ?? [];
    expect([light?.strength, heavy?.strength]).toEqual([1, 1]);
    expect(between?.strength).toBeLessThan(0.5);
    expect(heavy?.width).toBeGreaterThan(light?.width ?? 99);
    expect(scene?.points[1]?.size).toBeGreaterThan(scene?.points[0]?.size ?? 99);
  });

  it('takes a hidden community off the canvas and leaves it in the legend', () => {
    const state = open(mapOf([2, 2]));
    state.toggleHidden('community:0');
    expect(state.scene()?.labels.map(({ key }) => key)).toEqual(['community:1']);
    expect(state.scene()?.groupRows.map(({ pressed }) => pressed)).toEqual([false, true]);
  });

  it('names at most twelve communities on the canvas, and lists them all', () => {
    const scene = open(mapOf(Array.from({ length: 14 }, () => 2))).scene();
    expect([scene?.labels.length, scene?.groupRows.length]).toEqual([12, 14]);
  });

  it('offers no choices when there is one package', () => {
    expect(open(mapOf([2, 2])).scene()?.optionRows).toEqual([]);
  });

  describe('with two packages', () => {
    // Community 0 is 0-0 (p) and 0-1 (q); q also has 1-0 and 1-1, and a partition of its own.
    const base = mapOf([2, 2], [[1, 2, 1]]);
    const map: CommunityMap = {
      ...base,
      packages: ['p', 'q'],
      modules: base.modules.map(({ id }) => ({ id, package: id === '0-0' ? 0 : 1 })),
      partitions: [
        ...base.partitions,
        {
          scope: 1,
          modularity: 0.4,
          communities: [{ label: 'q/hub.ts', cohesion: 1, members: [1, 2] }],
        },
      ],
    };

    it('colours by package and leaves every module where it is', () => {
      const state = open(map);
      const places = state.scene()?.points.map(({ cluster }) => cluster);
      state.option('by-package');
      const scene = state.scene();
      expect(scene?.points.map(({ cluster }) => cluster)).toEqual(places);
      expect(scene?.groupRows.map(({ text }) => text)).toEqual(['q (3)', 'p (1)']);
      const seen = colours(state);
      expect(seen.get('0-0')).not.toBe(seen.get('0-1'));
      expect(seen.get('0-1')).toBe(seen.get('1-0'));
      expect(scene?.labels).toEqual([]);
      state.option('by-package');
      expect(state.scene()?.groupRows).toHaveLength(2);
      expect(colours(state).get('0-0')).toBe(colours(state).get('0-1'));
    });

    it("shows one package by its own partition, and the whole repo's when it is gone", () => {
      const state = open(map);
      state.option('scope:q');
      expect(state.scene()?.points.map(({ id }) => id)).toEqual(['0-1', '1-0', '1-1']);
      expect(state.scene()?.labels.map(({ text }) => text)).toEqual(['q/hub.ts']);
      expect(state.scene()?.optionRows.map(({ key, pressed }) => [key, pressed])).toEqual([
        ['whole', false],
        ['scope:q', true],
      ]);
      state.setMap(base);
      expect(state.scene()?.points).toHaveLength(4);
      expect(state.scene()?.labels).toHaveLength(2);
      state.setMap(map);
      expect(state.scene()?.points).toHaveLength(4);
    });

    it('opens on the whole repo again after it was left in a package', () => {
      const state = open(map);
      state.option('scope:q');
      state.setOn(false);
      state.setOn(true);
      expect(state.scene()?.points).toHaveLength(4);
    });

    it('forgets what was hidden when the scope changes', () => {
      const state = open(map);
      state.toggleHidden('community:0');
      expect(state.scene()?.points).toHaveLength(2);
      state.option('scope:q');
      expect(state.scene()?.points).toHaveLength(3);
      state.option('whole');
      expect(state.scene()?.points).toHaveLength(4);
    });
  });
});
