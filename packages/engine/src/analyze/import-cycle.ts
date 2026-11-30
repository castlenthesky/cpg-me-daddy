/**
 * import-cycle (U6d.1, BMO-144 acceptance 2; controller decisions e, 148, 152 and 164b).
 */
import type { GraphPayload } from '@cpg/model';
import {
  compareFindings,
  compareStrings,
  fileOf,
  importsModuleEdges,
  indexGraph,
  locate,
} from './graph';
import type { Located, ModuleEdge } from './graph';
import type { AnalyzeConfig, Finding, RuleOutcome } from './types';

function compareLocated(
  a: { readonly id: string; readonly loc: Located },
  b: { readonly id: string; readonly loc: Located },
): number {
  return (
    compareStrings(a.loc.file, b.loc.file) ||
    a.loc.range.startRow - b.loc.range.startRow ||
    a.loc.range.startColumn - b.loc.range.startColumn ||
    compareStrings(a.id, b.id)
  );
}

/**
 * One finding per strongly connected component of two or more MODULEs in the module graph.
 *
 * The graph: a node per MODULE; the edges are `importsModuleEdges(index, 'module-level', {
 * wholeModule: true, skipTypeOnly: true, skipMainOnly: true })`: a module-level IMPORT's resolved
 * IMPORTS edge to a SYMBOL another module's file DEFINES (R4), and a module-level IMPORT's carrier name
 * with a `target_module` (a whole-module import such as `import pkg.b` or `from . import b`, decision
 * 148), the two deduped. An IMPORT marked `is_type_only` (under `if TYPE_CHECKING:`, decision 152) or
 * `is_main_only` (under `if __name__ == "__main__":`, decision 164b) is left out. A
 * self-import is no edge, so a module alone is never a cycle. Function-level and class-level imports
 * are not module-level and are left out.
 *
 * Each component is named from `s`, its member whose `data.file` is least in code-unit order. The
 * cycle is the shortest one through `s`; among those of that length, the one whose sequence of
 * module files is lexicographically least (decision e). Message:
 * `import cycle: <s> -> <m1> -> ... -> <s>` (module files); when the component has more members than
 * the cycle, followed by ` (<n> modules in the cycle's component: <every member's file, sorted, ", "
 * between>)`.
 *
 * The finding is located at the first hop's IMPORT: of the ModuleEdges from `s` to the cycle's
 * second module, the `via` node whose location is least (file, startRow, startColumn, then id), among
 * those with a location. `nodeIds`: that IMPORT, the cycle's MODULE ids in cycle order from `s`, then
 * the component's other MODULE ids in file order. Severity: the config's. Findings in
 * `compareFindings` order.
 *
 * Skipped: `{ IMPORTS: <importsModuleEdges' tally> }`, module-level IMPORTs only: by edge status,
 * `no-definer`, by carrier reason, `no-module`, `type-only`, `main-only` and `no-edge` (acceptance 6
 * by reason).
 */
// REAL
export function importCycles(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const { edges, skipped } = importsModuleEdges(index, 'module-level', {
    wholeModule: true,
    skipTypeOnly: true,
    skipMainOnly: true,
  });

  const fileByModule = new Map<string, string>();
  for (const mod of index.ofType('MODULE')) {
    const file = fileOf(mod);
    if (file !== undefined && !fileByModule.has(mod.id)) fileByModule.set(mod.id, file);
  }

  const edgesByFrom = new Map<string, ModuleEdge[]>();
  for (const edge of edges) {
    const list = edgesByFrom.get(edge.from);
    if (list === undefined) {
      edgesByFrom.set(edge.from, [edge]);
    } else {
      list.push(edge);
    }
  }

  const fileOfId = (id: string): string => fileByModule.get(id) ?? '';
  const outOf = (id: string): readonly ModuleEdge[] => edgesByFrom.get(id) ?? [];
  const severity = config.rules['import-cycle'].severity;
  const findings: Finding[] = [];

  for (const component of components([...fileByModule.keys()], edges)) {
    const sortedMembers = component.toSorted((a, b) => compareStrings(fileOfId(a), fileOfId(b)));
    const start = sortedMembers[0];
    if (start === undefined) continue;

    const memberSet = new Set(sortedMembers);
    const parent = new Map<string, string | undefined>([[start, undefined]]);
    const queue: string[] = [start];
    let last: string | undefined;

    for (const u of queue) {
      const targets = new Set<string>();
      for (const edge of outOf(u)) {
        if (memberSet.has(edge.to)) targets.add(edge.to);
      }
      if (u !== start && targets.has(start)) {
        last = u;
        break;
      }
      const nexts = [...targets].toSorted((a, b) => compareStrings(fileOfId(a), fileOfId(b)));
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
    for (const edge of outOf(start)) {
      if (edge.to !== second) continue;
      const viaNode = index.node(edge.via);
      const loc = viaNode && locate(viaNode);
      if (loc === undefined) continue;
      const candidate = { id: edge.via, loc };
      if (best === undefined || compareLocated(candidate, best) < 0) {
        best = candidate;
      }
    }
    if (best === undefined) continue;

    const cycleFiles = cycle.map(fileOfId);
    let message = `import cycle: ${[...cycleFiles, fileOfId(start)].join(' -> ')}`;
    if (sortedMembers.length > cycle.length) {
      const allFiles = sortedMembers.map(fileOfId).join(', ');
      message += ` (${String(sortedMembers.length)} modules in the cycle's component: ${allFiles})`;
    }

    const inCycle = new Set(cycle);
    const rest = sortedMembers.filter((id) => !inCycle.has(id));
    findings.push({
      ruleId: 'import-cycle',
      severity,
      message,
      file: best.loc.file,
      range: best.loc.range,
      nodeIds: [best.id, ...cycle, ...rest],
    });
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
  edges: readonly ModuleEdge[],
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
