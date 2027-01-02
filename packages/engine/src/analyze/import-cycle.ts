/**
 * import-cycle (U6d.1, BMO-144 acceptance 2; controller decisions e, 148, 152, 164b; BMO-221,
 * decisions 368 and 377; loop 13 decision 587).
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphPayload } from '@cpg/model';
import { addToSet, compareFindings, fileOf, importsModuleEdges, indexGraph, locate } from './graph';
import type { Located, ModuleEdge } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

function compareLocated(
  a: { readonly id: string; readonly loc: Located },
  b: { readonly id: string; readonly loc: Located },
): number {
  return (
    compareCodeUnits(a.loc.file, b.loc.file) ||
    a.loc.range.startRow - b.loc.range.startRow ||
    a.loc.range.startColumn - b.loc.range.startColumn ||
    compareCodeUnits(a.id, b.id)
  );
}

function groupByFrom(edges: readonly ModuleEdge[]): Map<string, ModuleEdge[]> {
  const byFrom = new Map<string, ModuleEdge[]>();
  for (const edge of edges) {
    const list = byFrom.get(edge.from);
    if (list === undefined) {
      byFrom.set(edge.from, [edge]);
    } else {
      list.push(edge);
    }
  }
  return byFrom;
}

/**
 * One finding per strongly connected component of two or more MODULEs in the module graph.
 *
 * The graph: a node per MODULE; the edges are `importsModuleEdges(index, 'module-level', {
 * wholeModule: true, skipTypeOnly: true, typeEdges: true, skipMainOnly: true, deferred: true })`: a module-level
 * IMPORT's resolved IMPORTS edge to a SYMBOL another module's file DEFINES (R4), and a module-level
 * IMPORT's carrier name with a `target_module` (a whole-module import such as `import pkg.b`,
 * `from . import b`, or a dynamic `import('./b')`, decisions 148 and 366), the two deduped. An IMPORT
 * marked `is_type_only` (`import type`, or under `if TYPE_CHECKING:`, decision 152) gives only the
 * statement-type edges `E_S` that type-only findings read, and one marked `is_main_only` (under
 * `if __name__ == "__main__":`, decision 164b) is left out. A self-import is no edge, so a module
 * alone is never a cycle. Non-deferred function-level and class-level imports are not module-level and
 * are left out; a deferred IMPORT (`is_deferred: true`: an `import()`, decision 368, or a JavaScript
 * `require`, issue 126, in a function) is read whatever its container and its edges carry `deferred: true` (`E_D`), while all other edges form `E_L`. The edges
 * of `E_L` whose IMPORT is marked `type_specifiers_only` (`import { type X }`) are its inline-type
 * edges `E_I`.
 *
 * Load-time findings (from `E_L` alone): each strongly connected component of 2+ members with an edge not
 * in `E_I` between two of them (one with none is type-only, below). It is named from `s`, its member whose `data.file` is least in code-unit order. The cycle is the shortest one through
 * `s`; among those of that length, the one whose sequence of module files is lexicographically least
 * (decision e). Message: `import cycle: <s> -> <m1> -> ... -> <s>` (module files); when the component
 * has more members than the cycle, followed by ` (<n> modules in the cycle's component: <every member's
 * file, sorted, ", " between>)`. Located at the first hop's `E_L` IMPORT (`via` node with least
 * location: file, startRow, startColumn, then id, among those with a location). `nodeIds`: that IMPORT,
 * the cycle's MODULE ids in cycle order from `s`, then the component's other MODULE ids in file order.
 * Severity: the config's.
 *
 * Deferred findings (BMO-221, decisions 368 and 377): over `E_L + E_D`, for each strongly connected
 * component `C` of 2+ members whose members do not all lie in one `E_L` component (a module in no
 * `E_L` component is its own), one finding:
 * - lazy hops: ordered module pairs `(u, v)` in `C` with an `E_D` edge `u -> v`, no `E_L` edge
 *   `u -> v`, and `u, v` not in the same `E_L` component; anchor is the least by `(file(u), file(v))`
 *   in code-unit order;
 * - path: BFS from `v` over `E_L + E_D` edges inside `C`, visiting targets in file order, until `u` is
 *   reached; the cycle `[u, v, ..., before u]` rotated to start at its member with least file;
 * - message: `deferred import cycle: <files>` joining each hop `x -> y` with ` ~> ` when there is an
 *   `E_D` edge `x -> y` and no `E_L` edge `x -> y`, else ` -> `, ending with the first file again, plus
 *   the same component suffix when `C` has more members than the cycle;
 * - located at the anchor hop's `E_D` edge whose `via` node has the least location (`compareLocated`)
 *   among those with a location (no location -> no finding); `nodeIds`: `[that via id, rotated cycle's
 *   MODULE ids, C's other MODULE ids in file order]`; severity `'info'` whatever the config.
 *
 * Type-only findings (loop 13 decision 587): over `E_S + E_I`, each strongly connected component of 2+
 * members is one finding, unless its members all lie in one component that gives a load-time finding. It
 * is named, located and given `nodeIds` as a load-time finding is, with `E_S + E_I` in place of `E_L`.
 * Message: `type-only import cycle: ` and then as the load-time one's. Severity `'info'` whatever the
 * config: no module's code needs another's in such a cycle. A cycle that needs both an `E_S` edge and a
 * value import is no finding (decision 152).
 *
 * Findings (load-time, deferred and type-only together) are sorted in `compareFindings` order.
 *
 * Skipped: `{ IMPORTS: <importsModuleEdges' tally> }`, module-level IMPORTs plus deferred dynamic
 * IMPORTs: by edge status, `no-definer`, by carrier reason, `no-module`, `type-only`, `main-only`,
 * `dynamic-import` and `no-edge` (acceptance 6 by reason).
 */
// REAL
export function importCycles(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const { edges, skipped } = importsModuleEdges(index, 'module-level', {
    wholeModule: true,
    skipTypeOnly: true,
    typeEdges: true,
    skipMainOnly: true,
    deferred: true,
  });

  const fileByModule = new Map<string, string>();
  for (const mod of index.ofType('MODULE')) {
    const file = fileOf(mod);
    if (file !== undefined && !fileByModule.has(mod.id)) fileByModule.set(mod.id, file);
  }

  const loadEdges: ModuleEdge[] = [];
  const deferredEdges: ModuleEdge[] = [];
  const loadTargets = new Map<string, Set<string>>();
  const deferredTargets = new Map<string, Set<string>>();
  const typeEdges: ModuleEdge[] = [];
  for (const edge of edges) {
    if (edge.typeOnly !== undefined) typeEdges.push(edge);
    if (edge.typeOnly === 'statement') continue;
    if (edge.deferred === true) {
      deferredEdges.push(edge);
      addToSet(deferredTargets, edge.from, edge.to);
    } else {
      loadEdges.push(edge);
      addToSet(loadTargets, edge.from, edge.to);
    }
  }

  const loadEdgesByFrom = groupByFrom(loadEdges);
  const deferredEdgesByFrom = groupByFrom(deferredEdges);
  const runEdges = edges.filter((edge) => edge.typeOnly !== 'statement');
  const allEdgesByFrom = groupByFrom(runEdges);

  const fileOfId = (id: string): string => fileByModule.get(id) ?? '';
  const deferredOutOf = (id: string): readonly ModuleEdge[] => deferredEdgesByFrom.get(id) ?? [];
  const allOutOf = (id: string): readonly ModuleEdge[] => allEdgesByFrom.get(id) ?? [];
  const hasLoadEdge = (from: string, to: string): boolean =>
    loadTargets.get(from)?.has(to) === true;
  const hasDeferredEdge = (from: string, to: string): boolean =>
    deferredTargets.get(from)?.has(to) === true;

  const allModules = [...fileByModule.keys()];
  const { severity } = config.rules['import-cycle'];
  const findings: Finding[] = [];

  /** The finding of one component of `byFrom`'s edges: a load-time or a type-only one. */
  const report = (
    component: readonly string[],
    byFrom: ReadonlyMap<string, readonly ModuleEdge[]>,
    kind: { readonly label: string; readonly severity: Finding['severity'] },
  ): void => {
    const sortedMembers = component.toSorted((a, b) => compareCodeUnits(fileOfId(a), fileOfId(b)));
    const start = sortedMembers[0];
    if (start === undefined) return;

    const memberSet = new Set(sortedMembers);
    const parent = new Map<string, string | undefined>([[start, undefined]]);
    const queue: string[] = [start];
    let last: string | undefined;

    for (const u of queue) {
      const targets = new Set<string>();
      for (const edge of byFrom.get(u) ?? []) {
        if (memberSet.has(edge.to)) targets.add(edge.to);
      }
      if (u !== start && targets.has(start)) {
        last = u;
        break;
      }
      const nexts = [...targets].toSorted((a, b) => compareCodeUnits(fileOfId(a), fileOfId(b)));
      for (const v of nexts) {
        if (!parent.has(v)) {
          parent.set(v, u);
          queue.push(v);
        }
      }
    }

    const reversed: string[] = [];
    for (let cur = last; cur !== undefined; cur = parent.get(cur)) {
      reversed.push(cur);
    }
    const cycle = reversed.toReversed();
    const second = cycle[1];

    let best: { readonly id: string; readonly loc: Located } | undefined;
    for (const edge of byFrom.get(start) ?? []) {
      if (edge.to !== second) continue;
      const viaNode = index.node(edge.via);
      const loc = viaNode && locate(viaNode);
      if (loc === undefined) continue;
      const candidate = { id: edge.via, loc };
      if (best === undefined || compareLocated(candidate, best) < 0) {
        best = candidate;
      }
    }
    if (best === undefined) return;

    const cycleFiles = cycle.map(fileOfId);
    let message = `${kind.label}: ${[...cycleFiles, fileOfId(start)].join(' -> ')}`;
    if (sortedMembers.length > cycle.length) {
      const allFiles = sortedMembers.map(fileOfId).join(', ');
      message += ` (${String(sortedMembers.length)} modules in the cycle's component: ${allFiles})`;
    }

    const inCycle = new Set(cycle);
    const rest = sortedMembers.filter((id) => !inCycle.has(id));
    findings.push({
      ruleId: 'import-cycle',
      severity: kind.severity,
      message,
      file: best.loc.file,
      range: best.loc.range,
      nodeIds: [best.id, ...cycle, ...rest],
    });
  };

  const loadComponents = components(allModules, loadEdges);
  const loadCompOf = new Map<string, number>();
  for (const [compIdx, component] of loadComponents.entries()) {
    for (const id of component) loadCompOf.set(id, compIdx);
  }
  /** The load components that a value import takes part in: the load-time findings. */
  const valueComps = new Set<number>();
  for (const { from, to, typeOnly } of loadEdges) {
    const comp = loadCompOf.get(from);
    if (typeOnly === undefined && comp !== undefined && comp === loadCompOf.get(to)) {
      valueComps.add(comp);
    }
  }
  for (const [compIdx, component] of loadComponents.entries()) {
    if (valueComps.has(compIdx)) {
      report(component, loadEdgesByFrom, { label: 'import cycle', severity });
    }
  }

  const typeEdgesByFrom = groupByFrom(typeEdges);
  for (const component of components(allModules, typeEdges)) {
    const comp = loadCompOf.get(component[0] ?? '');
    const inValueCycle =
      comp !== undefined &&
      valueComps.has(comp) &&
      component.every((id) => loadCompOf.get(id) === comp);
    if (inValueCycle) continue;
    report(component, typeEdgesByFrom, { label: 'type-only import cycle', severity: 'info' });
  }

  const sameLoadComponent = (a: string, b: string): boolean => {
    if (a === b) return true;
    const ca = loadCompOf.get(a);
    return ca !== undefined && ca === loadCompOf.get(b);
  };

  if (deferredEdges.length > 0) {
    for (const component of components(allModules, runEdges)) {
      const sortedMembers = component.toSorted((a, b) =>
        compareCodeUnits(fileOfId(a), fileOfId(b)),
      );
      const firstId = sortedMembers[0];
      if (firstId === undefined) continue;
      const firstComp = loadCompOf.get(firstId);
      if (
        firstComp !== undefined &&
        sortedMembers.every((id) => loadCompOf.get(id) === firstComp)
      ) {
        continue;
      }

      const memberSet = new Set(sortedMembers);
      let anchor: { readonly u: string; readonly v: string } | undefined;
      for (const u of sortedMembers) {
        const targets = deferredTargets.get(u);
        if (targets === undefined) continue;
        for (const v of targets) {
          if (!memberSet.has(v) || hasLoadEdge(u, v) || sameLoadComponent(u, v)) continue;
          if (
            anchor === undefined ||
            (compareCodeUnits(fileOfId(u), fileOfId(anchor.u)) ||
              compareCodeUnits(fileOfId(v), fileOfId(anchor.v))) < 0
          ) {
            anchor = { u, v };
          }
        }
      }
      if (anchor === undefined) continue;

      const { u: anchorU, v: anchorV } = anchor;
      const parent = new Map<string, string | undefined>([[anchorV, undefined]]);
      const queue: string[] = [anchorV];
      let last: string | undefined;

      for (const cur of queue) {
        const targets = new Set<string>();
        for (const edge of allOutOf(cur)) {
          if (memberSet.has(edge.to)) targets.add(edge.to);
        }
        if (targets.has(anchorU)) {
          last = cur;
          break;
        }
        const nexts = [...targets].toSorted((a, b) => compareCodeUnits(fileOfId(a), fileOfId(b)));
        for (const next of nexts) {
          if (!parent.has(next)) {
            parent.set(next, cur);
            queue.push(next);
          }
        }
      }
      if (last === undefined) continue;

      const reversed: string[] = [];
      for (let cur: string | undefined = last; cur !== undefined; cur = parent.get(cur)) {
        reversed.push(cur);
      }
      const rawCycle = [anchorU, ...reversed.toReversed()];
      let minIdx = 0;
      for (let i = 1; i < rawCycle.length; i += 1) {
        if (compareCodeUnits(fileOfId(rawCycle[i]!), fileOfId(rawCycle[minIdx]!)) < 0) {
          minIdx = i;
        }
      }
      const cycle = [...rawCycle.slice(minIdx), ...rawCycle.slice(0, minIdx)];

      let best: { readonly id: string; readonly loc: Located } | undefined;
      for (const edge of deferredOutOf(anchorU)) {
        if (edge.to !== anchorV) continue;
        const viaNode = index.node(edge.via);
        const loc = viaNode && locate(viaNode);
        if (loc === undefined) continue;
        const candidate = { id: edge.via, loc };
        if (best === undefined || compareLocated(candidate, best) < 0) {
          best = candidate;
        }
      }
      if (best === undefined) continue;

      let chain = fileOfId(cycle[0]!);
      for (let i = 0; i < cycle.length; i += 1) {
        const fromId = cycle[i]!;
        const toId = cycle[(i + 1) % cycle.length]!;
        const arrow = hasDeferredEdge(fromId, toId) && !hasLoadEdge(fromId, toId) ? ' ~> ' : ' -> ';
        chain += `${arrow}${fileOfId(toId)}`;
      }
      let message = `deferred import cycle: ${chain}`;
      if (sortedMembers.length > cycle.length) {
        const allFiles = sortedMembers.map(fileOfId).join(', ');
        message += ` (${String(sortedMembers.length)} modules in the cycle's component: ${allFiles})`;
      }

      const inCycle = new Set(cycle);
      const rest = sortedMembers.filter((id) => !inCycle.has(id));
      findings.push({
        ruleId: 'import-cycle',
        severity: 'info',
        message,
        file: best.loc.file,
        range: best.loc.range,
        nodeIds: [best.id, ...cycle, ...rest],
      });
    }
  }

  return { findings: findings.toSorted(compareFindings), skipped: { IMPORTS: skipped } };
}

interface TarjanNode {
  readonly id: string;
  readonly order: number;
  readonly out: TarjanNode[];
  disc: number;
  low: number;
  onStack: boolean;
  stackIndex: number;
}

/**
 * The strongly connected components of two or more members, over the ends of `edges` (an edge
 * whose end is not in `members` is ignored). Each component's members in `members` order; the
 * components in any order. Iterative, so a deep import chain cannot overflow the stack.
 */
// REAL
export function components(
  members: readonly string[],
  edges: readonly Pick<ModuleEdge, 'from' | 'to'>[],
): readonly (readonly string[])[] {
  const byId = new Map<string, TarjanNode>();
  for (const id of members) {
    if (!byId.has(id)) {
      byId.set(id, {
        id,
        order: byId.size,
        out: [],
        disc: -1,
        low: 0,
        onStack: false,
        stackIndex: 0,
      });
    }
  }

  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from !== undefined && to !== undefined) from.out.push(to);
  }

  const stack: TarjanNode[] = [];
  const frames: { readonly node: TarjanNode; next: number }[] = [];
  const result: string[][] = [];
  let nextDisc = 0;

  const enter = (node: TarjanNode): void => {
    node.disc = nextDisc;
    node.low = nextDisc;
    nextDisc += 1;
    node.onStack = true;
    node.stackIndex = stack.length;
    stack.push(node);
    frames.push({ node, next: 0 });
  };

  for (const start of byId.values()) {
    if (start.disc !== -1) continue;
    enter(start);
    for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
      const u = frame.node;
      const v = u.out[frame.next];
      if (v !== undefined) {
        frame.next += 1;
        if (v.disc === -1) {
          enter(v);
        } else if (v.onStack && v.disc < u.low) {
          u.low = v.disc;
        }
      } else {
        frames.pop();
        if (u.low === u.disc) {
          const scc = stack.splice(u.stackIndex);
          for (const w of scc) w.onStack = false;
          if (scc.length >= 2) {
            result.push(scc.toSorted((a, b) => a.order - b.order).map((n) => n.id));
          }
        }
        const parent = frames.at(-1)?.node;
        if (parent !== undefined && u.low < parent.low) parent.low = u.low;
      }
    }
  }

  return result;
}
