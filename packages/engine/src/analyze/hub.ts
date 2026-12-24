/**
 * hub (U6d.1c, BMO-144 acceptance 3; controller decision d of sprint 50, letter c of sprint 53).
 */
import { compareCodeUnits } from '@cpg/model';
import type { GraphNode, GraphPayload } from '@cpg/model';
import { callersText, callsText, confidenceOf, withLow } from './confidence';
import type { Confidence } from './confidence';
import { allCallsCoverage, coverageField } from './coverage';
import {
  addToSet,
  compareFindings,
  displayName,
  edgelessKey,
  findingAt,
  importsModuleEdges,
  indexGraph,
  locate,
  present,
  uniqueOfType,
  countCallOnce,
} from './graph';
import type { GraphIndex, Located } from './graph';
import type { AnalyzeConfig, Finding, FindingConfidence, RuleOutcome } from './types';
import { functionDefiners, functionUses, referencesTally } from './uses';

interface Candidate {
  readonly node: GraphNode;
  readonly loc: Located;
}

interface RankedEntry extends Candidate {
  readonly count: number;
  readonly counted: ReadonlySet<string>;
}

type Counts = ReadonlyMap<string, ReadonlySet<string>>;

const NONE: ReadonlySet<string> = new Set();

function locatedCandidates(index: GraphIndex, type: string): Candidate[] {
  const candidates: Candidate[] = [];
  for (const node of uniqueOfType(index, type)) {
    const loc = locate(node);
    if (loc !== undefined) candidates.push({ node, loc });
  }
  return candidates;
}

function compareRanked(a: RankedEntry, b: RankedEntry): number {
  return (
    b.count - a.count ||
    compareCodeUnits(a.loc.file, b.loc.file) ||
    a.loc.range.startRow - b.loc.range.startRow ||
    a.loc.range.startColumn - b.loc.range.startColumn ||
    compareCodeUnits(a.node.id, b.node.id)
  );
}

function rank(
  candidates: readonly Candidate[],
  counts: Counts,
  top: number,
  minCount: number,
): RankedEntry[] {
  if (top <= 0) return [];
  return candidates
    .map((candidate) => {
      const counted = counts.get(candidate.node.id) ?? NONE;
      return { ...candidate, count: counted.size, counted };
    })
    .filter(({ count }) => count >= minCount)
    .toSorted(compareRanked)
    .slice(0, top);
}

/** The METHODs no fan-in row lists that would have one if every call that could reach them did. */
function overCut(
  confidence: Confidence,
  candidates: readonly Candidate[],
  fanIn: Counts,
  rows: readonly RankedEntry[],
  { top, minCount }: { readonly top: number; readonly minCount: number },
): number {
  if (top <= 0) return 0;
  const listed = new Set(rows.map(({ node }) => node.id));
  const last = rows.length < top ? undefined : rows.at(-1);
  const least = last === undefined ? minCount : last.count + 1;
  return candidates.filter(({ node }) => {
    if (listed.has(node.id)) return false;
    const counted = fanIn.get(node.id) ?? NONE;
    if (counted.size + confidence.atMost(node) < least) return false;
    const more = confidence.callers(node, counted.size, counted)?.more ?? 0;
    return counted.size + more >= least;
  }).length;
}

/**
 * Four rankings, each the `top` entries whose count is at least `minCount`, by count
 * descending, then file (code-unit order), then range start (row, column), then id:
 *
 * - module fan-in: per MODULE, the distinct other MODULEs with a ModuleEdge to it, from
 *   `importsModuleEdges(index, 'any', { loads: true })` (R6: an import in a function or a class body
 *   counts too; BMO-204: a statement that loads a package __init__ or a barrel index counts for it).
 *   Message `module <file>: fan-in <n> (modules that import it)`.
 * - module fan-out: per MODULE, the distinct other MODULEs it has a ModuleEdge to. Message
 *   `module <file>: fan-out <n> (modules it imports)`.
 * - METHOD fan-in: per METHOD, its distinct callers and users together, each once. A caller is one of a
 *   CALLS edge whose target SYMBOL the METHOD DEFINES, or the SYMBOL of the field that holds it
 *   (`functionDefiners`): the target of the CALL's first IN_SCOPE edge (a METHOD, or the MODULE for a
 *   call at module or class level); a CALL with no IN_SCOPE edge has no caller and counts for nothing.
 *   A user is the METHOD or MODULE that reads the function as a value (`functionUses`; loop 13 decision
 *   603; uses.ts says why it counts as a caller does). A recursive call, or a use of itself, counts its
 *   METHOD. Message `method <name>: fan-in <n> (<who>)`, `<who>` being `distinct callers` when every one
 *   of them calls it, else `distinct callers: <c>, others using it as a value: <n - c>`; then
 *   `callersText(callers, false)` of confidence.ts, `callers` being the calls beyond those n that could reach
 *   it (loop 14 decision 657). `fan-in at least <n>` when its confidence is low in `callers`.
 * - METHOD fan-out: per METHOD, the distinct target SYMBOLs of the CALLS edges of the CALLs whose
 *   IN_SCOPE is that METHOD (a class's SYMBOL counts, as a call to its constructor). A use is no callee
 *   and counts for nothing here. Message `method <name>: fan-out <n> (distinct callees)`, then `callsText`
 *   of its own calls. `fan-out at least <n>` when its confidence is low in `calls`.
 * A METHOD finding carries `coverage: { seen, total, unit: 'calls' }` over every distinct CALL (BMO-224,
 * decisions 372 and 392) and `confidence`, by `withLow` and the config's `minResolved`: `{ low, callers, file }`
 * for fan-in (no `callers` for a constructor), `{ low, calls, file }` for fan-out, `file` the calls of the
 * finding's file. Module findings carry neither, and their messages end at the bracket.
 *
 * Every CALL is read (each distinct id once), with or without IN_SCOPE, and each of its CALLS
 * edges goes through `functionDefiners` once: an external, ambiguous or undefined target counts in
 * neither ranking and is tallied (decision d). `<name>` is the node's `name`, else its id; `<file>`
 * is the finding's file.
 *
 * The candidates are every distinct MODULE and METHOD id (its first node) with a readable location,
 * count 0 included; a node with no location is not ranked and takes no place. The file and range start
 * a ranking breaks ties on are the finding's own (`nameRange ?? range`). `top` 0 or less keeps nothing.
 *
 * Each entry is one finding at its MODULE or METHOD; `nodeIds` the entity, then the counted ids
 * (importing or imported MODULEs, callers and users, callee SYMBOLs) in code-unit order. Severity:
 * the config's. Findings in `compareFindings` order.
 *
 * Skipped: `{ CALLS, IMPORTS }`; `REFERENCES`, functionUses' tally, when it counts something; and `METHOD`
 * `name-candidates-over-cut` when above 0: the METHODs with a location that no fan-in row lists and one would
 * if every call that could reach them did (loop 14 decision 657). With `top` rows, those whose fan-in plus
 * `more` is greater than the last row's fan-in; with fewer, those where it is at least `minCount`. With `top`
 * 0 or less nothing is ranked, and none counts.
 * CALLS counts each CALL with no CALLS edge by its carrier's reason (`edgelessKey`; `no-edge` without
 * one, U6d.1b) and each other CALL once per reason `functionDefiners` refuses an edge of it for (an
 * ambiguous call has an edge per candidate, BMO-266); IMPORTS is
 * `importsModuleEdges(index, 'any', { loads: true })`'s tally (a name with no edge by its carrier's
 * reason).
 */
// REAL
export function hubs(payload: GraphPayload, config: AnalyzeConfig): RuleOutcome {
  const index = indexGraph(payload);
  const { edges: moduleEdges, skipped: importsSkipped } = importsModuleEdges(index, 'any', {
    loads: true,
  });

  const moduleFanIn = new Map<string, Set<string>>();
  const moduleFanOut = new Map<string, Set<string>>();
  for (const edge of moduleEdges) {
    addToSet(moduleFanIn, edge.to, edge.from);
    addToSet(moduleFanOut, edge.from, edge.to);
  }

  const methodCallers = new Map<string, Set<string>>();
  const methodFanIn = new Map<string, Set<string>>();
  const methodFanOut = new Map<string, Set<string>>();
  const callsSkipped: Record<string, number> = {};

  for (const call of uniqueOfType(index, 'CALL')) {
    const outEdges = index.out('CALLS', call.id);
    if (outEdges.length === 0) {
      const key = edgelessKey(call);
      callsSkipped[key] = (callsSkipped[key] ?? 0) + 1;
      continue;
    }

    const callerId = index.out('IN_SCOPE', call.id)[0]?.target;
    const callerIsMethod = callerId !== undefined && index.node(callerId)?.type === 'METHOD';

    const refused: Record<string, number> = {};
    for (const edge of outEdges) {
      const definers = functionDefiners(index, edge, refused);
      if (definers.length === 0 || callerId === undefined) continue;

      for (const definer of definers) {
        if (definer.type === 'METHOD') {
          addToSet(methodCallers, definer.id, callerId);
          addToSet(methodFanIn, definer.id, callerId);
        }
      }
      if (callerIsMethod) {
        addToSet(methodFanOut, callerId, edge.target);
      }
    }
    countCallOnce(callsSkipped, refused);
  }

  const { uses, skipped: usesSkipped } = functionUses(index);
  for (const { user, functions } of uses) {
    for (const used of functions) addToSet(methodFanIn, used.id, user.id);
  }

  const { top, minCount, minResolved, severity } = config.rules.hub;
  const rule = { ruleId: 'hub', severity } as const;
  const confidence = confidenceOf(index);
  const coverage = coverageField(allCallsCoverage(index));
  const row = (entry: RankedEntry, message: string): Finding =>
    present(findingAt(entry.node, rule, message, [...entry.counted].toSorted(compareCodeUnits)));
  /** A METHOD row: `<start> <n>`, or `<start> at least <n>`, then `rest`. */
  const methodRow = (
    entry: RankedEntry,
    start: string,
    rest: string,
    beside: Pick<FindingConfidence, 'callers' | 'calls'>,
  ): Finding => {
    const trust = withLow({ ...beside, file: confidence.file(entry.loc.file) }, minResolved);
    const least = trust.low.length > 0 ? 'at least ' : '';
    const message = `method ${displayName(entry.node)}: ${start} ${least}${String(entry.count)} ${rest}`;
    return { ...row(entry, message), coverage, confidence: trust };
  };

  const moduleCandidates = locatedCandidates(index, 'MODULE');
  const methodCandidates = locatedCandidates(index, 'METHOD');
  const methodRows = rank(methodCandidates, methodFanIn, top, minCount);
  const over = overCut(confidence, methodCandidates, methodFanIn, methodRows, { top, minCount });

  const findings = [
    ...rank(moduleCandidates, moduleFanIn, top, minCount).map((entry) =>
      row(
        entry,
        `module ${entry.loc.file}: fan-in ${String(entry.count)} (modules that import it)`,
      ),
    ),
    ...rank(moduleCandidates, moduleFanOut, top, minCount).map((entry) =>
      row(entry, `module ${entry.loc.file}: fan-out ${String(entry.count)} (modules it imports)`),
    ),
    ...methodRows.map((entry) => {
      const { node, count, counted } = entry;
      const known = methodCallers.get(node.id)?.size ?? 0;
      const split =
        known === count
          ? 'distinct callers'
          : `distinct callers: ${String(known)}, others using it as a value: ${String(count - known)}`;
      const callers = confidence.callers(node, count, counted);
      const rest = `(${split})${callersText(callers, false)}`;
      return methodRow(entry, 'fan-in', rest, callers === undefined ? {} : { callers });
    }),
    ...rank(methodCandidates, methodFanOut, top, minCount).map((entry) => {
      const calls = confidence.calls(entry.node.id, entry.count);
      return methodRow(entry, 'fan-out', `(distinct callees)${callsText(calls)}`, { calls });
    }),
  ];

  return {
    findings: findings.toSorted(compareFindings),
    skipped: {
      CALLS: callsSkipped,
      ...referencesTally(usesSkipped),
      ...(over === 0 ? {} : { METHOD: { 'name-candidates-over-cut': over } }),
      IMPORTS: importsSkipped,
    },
  };
}
