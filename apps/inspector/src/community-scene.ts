// REAL: the communities view: one point per module, one link per pair of modules that use each other,
// grouped and coloured by community. It is a different picture from the graph's own edges (layers.ts only
// filters those), built from the CommunityMap the host sends.

import type { CommunityMap, CommunityPartition } from '@cpg/model';
import { SPACE_SIZE } from './layout';
import type { LegendRow } from './legend';
import { hexToRgba, type Rgba } from './node-types';

/**
 * Eight hues told apart by colour-blind readers in this order; a ninth group is neutral, never a repeat, and
 * still has its place, its label and its legend row.
 */
export const DARK_HUES = [
  '#338ced',
  '#e76624',
  '#00a888',
  '#d28e05',
  '#e24d8b',
  '#0aac23',
  '#9887ef',
  '#eb6263',
];
export const LIGHT_HUES = [
  '#257de0',
  '#f47230',
  '#00b894',
  '#f2a600',
  '#ee7fac',
  '#008a17',
  '#6a4ce2',
  '#ec4647',
];
const NEUTRAL = '#8a8a8a';

/** At most this many groups are named on the canvas; the legend names them all. */
const MAX_LABELS = 12;

const LONERS = 'loners';
const INSIDE = 'inside';
const BETWEEN = 'between';

export interface CommunityLabel {
  readonly key: string;
  readonly text: string;
  readonly color: string;
  readonly pressed: boolean;
}

/** What to draw, by module id. */
export interface CommunityScene {
  readonly points: readonly {
    readonly id: string;
    readonly cluster: number;
    readonly color: Rgba;
    readonly size: number;
    readonly note: string;
  }[];
  readonly links: readonly {
    readonly source: string;
    readonly target: string;
    readonly width: number;
    readonly color: Rgba;
    /** The pull of the link, against 1: weak between communities, so they drift apart. */
    readonly strength: number;
    readonly note: string;
  }[];
  /** `[x0, y0, x1, y1, ...]`, a place per cluster. */
  readonly clusterPositions: readonly number[];
  /** The clusters named on the canvas. */
  readonly labels: readonly (CommunityLabel & { readonly cluster: number })[];
  readonly groupRows: readonly LegendRow[];
  readonly linkRows: readonly LegendRow[];
  readonly optionRows: readonly LegendRow[];
}

interface Group {
  /** Names it in the legend, across rebuilds. */
  readonly key: string;
  readonly slot: number;
  readonly label: string;
  readonly legend: string;
  readonly title: string;
  readonly members: readonly number[];
}

/**
 * A slot for each of `groups`: the slot of the earlier group it shares most members with, else the lowest
 * free one. So a save that moves a few modules does not repaint the picture.
 */
export function assignSlots(
  groups: readonly (readonly string[])[],
  earlier: ReadonlyMap<string, number>,
): number[] {
  const overlaps: { group: number; slot: number; shared: number }[] = [];
  for (const [group, ids] of groups.entries()) {
    const shared = new Map<number, number>();
    for (const id of ids) {
      const slot = earlier.get(id);
      if (slot !== undefined) shared.set(slot, (shared.get(slot) ?? 0) + 1);
    }
    for (const [slot, n] of shared) overlaps.push({ group, slot, shared: n });
  }
  overlaps.sort((a, b) => b.shared - a.shared || a.group - b.group || a.slot - b.slot);
  const slots = new Map<number, number>();
  const taken = new Set<number>();
  for (const { group, slot } of overlaps) {
    if (slots.has(group) || taken.has(slot)) continue;
    slots.set(group, slot);
    taken.add(slot);
  }
  let next = 0;
  return groups.map((_, group) => {
    const kept = slots.get(group);
    if (kept !== undefined) return kept;
    while (taken.has(next)) next += 1;
    taken.add(next);
    return next;
  });
}

/** A place per cluster on a sunflower spiral, each given room for its size, centred in the space. */
function clusterPlaces(sizes: readonly number[]): number[] {
  const places: number[] = [];
  const room = sizes.map((size) => size + 6);
  let before = 0;
  for (const [i, size] of room.entries()) {
    const radius = i === 0 ? 0 : 90 * Math.sqrt(before + size / 2);
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    places.push(
      SPACE_SIZE / 2 + radius * Math.cos(angle),
      SPACE_SIZE / 2 + radius * Math.sin(angle),
    );
    before += size;
  }
  return places;
}

const plural = (n: number, one: string): string => `${String(n)} ${n === 1 ? one : `${one}s`}`;
const percent = (share: number): string => `${String(Math.round(share * 100))}%`;

/** The view's state: what the host sent, and what the user chose. */
export class CommunityState {
  private map: CommunityMap | undefined;
  private light = false;
  private isOn = false;
  /** A package's name; undefined is the whole graph. */
  private scope: string | undefined;
  private byPackage = false;
  private focus: string | undefined;
  private readonly hidden = new Set<string>();
  /** The slot each module's group had last, per scope. */
  private readonly slots = new Map<string | undefined, ReadonlyMap<string, number>>();

  get on(): boolean {
    return this.isOn;
  }

  /** The button that opens the view; undefined until the host has sent communities. */
  row(): LegendRow | undefined {
    const whole = this.map?.partitions[0];
    if (whole === undefined || this.map?.modules.length === 0) return undefined;
    return {
      key: 'communities',
      text: `Communities (${String(whole.communities.length)})`,
      title: this.isOn ? 'Leave the communities view' : 'Show modules grouped by how they connect',
      color: 'currentColor',
      pressed: this.isOn,
    };
  }

  setMap(map: CommunityMap | undefined): void {
    this.map = map;
    if (map === undefined) this.isOn = false;
    else if (this.scope !== undefined && this.partition(map).scope === null) this.choose(undefined);
  }

  setLight(light: boolean): void {
    this.light = light;
  }

  setOn(on: boolean): void {
    this.isOn = on && this.map !== undefined;
    if (!this.isOn) this.choose(undefined);
  }

  /** A press on a row of `groupRows` or `linkRows`: hides or shows it. */
  toggleHidden(key: string): void {
    if (!this.hidden.delete(key)) this.hidden.add(key);
  }

  /** A press on a label: dims everything else, or stops. */
  toggleFocus(key: string): void {
    this.focus = this.focus === key ? undefined : key;
  }

  /** A press on a row of `optionRows`. */
  option(key: string): void {
    if (key === 'by-package') {
      this.byPackage = !this.byPackage;
      this.hidden.clear();
      this.focus = undefined;
    } else {
      this.choose(key.startsWith('scope:') ? key.slice('scope:'.length) : undefined);
    }
  }

  private choose(scope: string | undefined): void {
    this.scope = scope;
    this.byPackage = false;
    this.hidden.clear();
    this.focus = undefined;
  }

  private partition(map: CommunityMap): CommunityPartition {
    const scoped = map.partitions.find(
      ({ scope }) => scope !== null && map.packages[scope] === this.scope,
    );
    return scoped ?? map.partitions[0] ?? { scope: null, modularity: 0, communities: [] };
  }

  /** What to draw now; undefined when the view is off. */
  scene(): CommunityScene | undefined {
    const { map } = this;
    if (!this.isOn || map === undefined) return undefined;
    const partition = this.partition(map);
    const { scope, communities } = partition;
    const idOf = (at: number): string => map.modules[at]?.id ?? '';
    const inScope = map.modules.flatMap((module, at) =>
      scope === null || module.package === scope ? [at] : [],
    );

    const slots = assignSlots(
      communities.map(({ members }) => members.map(idOf)),
      this.slots.get(this.scope) ?? new Map(),
    );
    this.slots.set(
      this.scope,
      new Map(
        communities.flatMap(({ members }, i) =>
          members.map((at) => [idOf(at), slots[i] ?? 0] as const),
        ),
      ),
    );
    const groups = communities.map(({ label, cohesion, members }, i): Group => ({
      key: `community:${String(slots[i])}`,
      slot: slots[i] ?? 0,
      label,
      legend: `${label} (${String(members.length)}, ${percent(cohesion)} inside)`,
      title: `${plural(members.length, 'module')}; ${percent(cohesion)} of their links stay inside`,
      members,
    }));
    // Clusters follow the slots, so a group that keeps its colour keeps its place.
    const places = groups.toSorted((a, b) => a.slot - b.slot);
    const clusterOf = new Map<number, number>();
    for (const [cluster, { members }] of places.entries()) {
      for (const at of members) clusterOf.set(at, cluster);
    }
    const loners = inScope.filter((at) => !clusterOf.has(at));
    for (const at of loners) clusterOf.set(at, places.length);

    const shownGroups = this.byPackage ? packageGroups(map) : groups;
    const groupOf = new Map<number, Group>();
    for (const group of shownGroups) for (const at of group.members) groupOf.set(at, group);
    const keyOf = (at: number): string => groupOf.get(at)?.key ?? LONERS;
    const hexOf = (group: Group | undefined): string =>
      (this.light ? LIGHT_HUES : DARK_HUES)[group?.slot ?? -1] ?? NEUTRAL;

    const degree = new Map<number, number>();
    const all = map.links.filter(([a, b]) => clusterOf.has(a) && clusterOf.has(b));
    for (const [a, b] of all) {
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    const isInside = (a: number, b: number): boolean => clusterOf.get(a) === clusterOf.get(b);
    const insideCount = all.filter(([a, b]) => isInside(a, b)).length;
    const ink = this.light ? '#191919' : '#efefef';
    // A focus whose label is gone, with its community or by hiding it, could not be pressed off again.
    const focus = groups.some(({ key }) => key === this.focus && !this.hidden.has(key))
      ? this.focus
      : undefined;
    const isLit = (at: number): boolean => focus === undefined || keyOf(at) === focus;

    return {
      points: inScope
        .filter((at) => !this.hidden.has(keyOf(at)))
        .map((at) => ({
          id: idOf(at),
          cluster: clusterOf.get(at) ?? 0,
          color: withAlpha(hexOf(groupOf.get(at)), isLit(at) ? 1 : 0.15),
          size: Math.min(26, 8 + 2.5 * Math.sqrt(degree.get(at) ?? 0)),
          note: groupOf.get(at)?.label ?? 'no community',
        })),
      links: all
        .filter(
          ([a, b]) =>
            !this.hidden.has(isInside(a, b) ? INSIDE : BETWEEN) &&
            !this.hidden.has(keyOf(a)) &&
            !this.hidden.has(keyOf(b)),
        )
        .map(([a, b, weight]) => {
          const inside = isInside(a, b);
          const lit = focus === undefined || keyOf(a) === focus || keyOf(b) === focus;
          // Inside, the community's own colour, faint; between, the page's ink: those are the finding.
          const base = inside ? withAlpha(hexOf(groupOf.get(a)), 0.45) : withAlpha(ink, 0.4);
          return {
            source: idOf(a),
            target: idOf(b),
            width: 0.8 + 0.5 * Math.min(weight, 6),
            color: lit ? base : withAlpha(NEUTRAL, 0.05),
            strength: inside ? 1 : 0.05,
            note: `${communities.length === 0 ? 'Link' : inside ? 'Inside a community' : 'Between communities'}, weight ${String(weight)}`,
          };
        }),
      clusterPositions: clusterPlaces([
        ...places.map(({ members }) => members.length),
        loners.length,
      ]),
      labels: this.byPackage
        ? []
        : groups
            .slice(0, MAX_LABELS)
            .filter(({ key }) => !this.hidden.has(key))
            .map((group) => ({
              key: group.key,
              text: group.label,
              color: hexOf(group),
              pressed: focus === group.key,
              cluster: places.indexOf(group),
            })),
      groupRows: this.groupRows(shownGroups, inScope.length, partition, hexOf),
      linkRows:
        communities.length === 0
          ? [this.toggleRow(INSIDE, `Links (${String(insideCount)})`, NEUTRAL)]
          : [
              this.toggleRow(INSIDE, `Inside a community (${String(insideCount)})`, NEUTRAL),
              this.toggleRow(
                BETWEEN,
                `Between communities (${String(all.length - insideCount)})`,
                'currentColor',
              ),
            ],
      optionRows: this.optionRows(map, scope),
    };
  }

  private toggleRow(key: string, text: string, color: string, title?: string): LegendRow {
    const pressed = !this.hidden.has(key);
    const action = `Click to ${pressed ? 'hide' : 'show'}`;
    return {
      key,
      text,
      title: title === undefined ? action : `${title}. ${action}`,
      color,
      pressed,
    };
  }

  private groupRows(
    groups: readonly Group[],
    total: number,
    { communities, modularity }: CommunityPartition,
    hexOf: (group: Group) => string,
  ): LegendRow[] {
    const rows = groups.map((group) =>
      this.toggleRow(group.key, group.legend, hexOf(group), group.title),
    );
    const alone = total - groups.reduce((sum, { members }) => sum + members.length, 0);
    if (alone > 0) {
      const text = communities.length === 0 ? 'No clear communities' : 'Not in a community';
      const why =
        communities.length === 0
          ? `The links do not fall into separate groups (modularity ${String(modularity)})`
          : 'Linked to nothing here, or used by so many modules that it belongs to none';
      rows.push(this.toggleRow(LONERS, `${text} (${String(alone)})`, NEUTRAL, why));
    }
    return rows;
  }

  private optionRows(map: CommunityMap, scope: number | null): LegendRow[] {
    const scopes = map.partitions.flatMap((partition) => {
      const name = partition.scope === null ? undefined : map.packages[partition.scope];
      return name === undefined ? [] : [{ name, pressed: partition.scope === scope }];
    });
    if (scopes.length === 0) return [];
    const color = 'transparent';
    return [
      ...(scope === null
        ? [
            {
              key: 'by-package',
              text: 'Colour by package',
              title: 'Keep the communities in place and colour each module by its package',
              color,
              pressed: this.byPackage,
            },
          ]
        : []),
      {
        key: 'whole',
        text: 'Whole repo',
        title: 'The communities of every module',
        color,
        pressed: scope === null,
      },
      ...scopes.map(({ name, pressed }) => ({
        key: `scope:${name}`,
        text: name,
        title: `The communities inside ${name}, by its own links`,
        color,
        pressed,
      })),
    ];
  }
}

/** The packages as groups, largest first: that order is their colour. */
function packageGroups(map: CommunityMap): Group[] {
  return map.packages
    .map((label, index) => ({
      label,
      members: map.modules.flatMap((module, at) => (module.package === index ? [at] : [])),
      index,
    }))
    .toSorted((a, b) => b.members.length - a.members.length || a.index - b.index)
    .map(({ label, members, index }, slot) => ({
      key: `package:${String(index)}`,
      slot,
      label,
      legend: `${label} (${String(members.length)})`,
      title: plural(members.length, 'module'),
      members,
    }));
}

function withAlpha(hex: string, alpha: number): Rgba {
  const [r, g, b] = hexToRgba(hex);
  return [r, g, b, alpha];
}
