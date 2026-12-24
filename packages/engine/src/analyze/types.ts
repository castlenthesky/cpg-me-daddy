/**
 * The vocabulary of `cpg analyze`'s rules (U6d.1, BMO-144; ND-12; controller decisions 148, 149). A
 * rule is a pure function of a GraphPayload and an AnalyzeConfig. It reads only @cpg/model, so it
 * gives the same answer on any store's payload. Every rule has its body: import-cycle (U6d.1), hub
 * and size (U6d.1c), and unresolved-import (U6d.1b part 2, decision 161), which reads the resolution
 * carrier of U6d.1b part 1 (decision 148). The verb, the cpg.config.yaml key and the VS Code
 * diagnostics are U6d.2. centrality (G1a, BMO-215; controller decisions 355c, 355d) ranks the module and
 * function graphs of `projection.ts`, computed on read and stored nowhere. community (G1b, BMO-216;
 * controller decisions 355c, 355f) groups the same two graphs by a deterministic Louvain (`louvain.ts`).
 */
import type { SourceRange, WorkspacePath } from '@cpg/model';

/** Every rule of `cpg analyze` v1 (BMO-144), in the order `analyze` runs them. */
export type AnalyzeRuleId =
  | 'import-cycle'
  | 'hub'
  | 'unresolved-import'
  | 'size'
  | 'unreachable-code'
  | 'constant-condition'
  | 'always-raises'
  | 'centrality'
  | 'community'
  | 'undeclared-dependency'
  | 'unused-dependency'
  | 'duplicate-definition'
  | 'unused-function'
  | 'complexity'
  | 'cd-depth';

/** A finding's severity: SARIF's error, warning and note, VS Code's Error, Warning and Information. */
export type FindingSeverity = 'error' | 'warning' | 'info';

/**
 * How much of the graph a finding's rule could see (BMO-224, decisions 372 and 392).
 * - `calls in functions` (centrality and community function-graph findings): distinct CALLs whose
 *   first IN_SCOPE target is a METHOD; `seen` is those with at least one CALLS edge whose usable
 *   definer is a METHOD or TYPE_DECL, or a field that holds a function (loop 13 decision 603).
 * - `calls` (hub METHOD findings): every distinct CALL, with or without an IN_SCOPE edge; `seen`
 *   counts the same usable-definer CALLs.
 * - `functions` (unreachable-code, constant-condition, always-raises): distinct METHOD ids with a
 *   statement tier (`seen`, a CFG edge out) plus no-tier METHODs (no CFG edge out and no
 *   `bodiless: true`); bodiless METHODs are in neither.
 */
export interface FindingCoverage {
  readonly seen: number;
  readonly total: number;
  readonly unit: 'calls in functions' | 'calls' | 'functions';
}

/**
 * Who could reach a function or class beyond the callers a number counts (loop 14 decision 657; confidence.ts
 * defines each word). Counts beside the number, never edges.
 */
export interface CallerConfidence {
  /** The number: hub's fan-in, centrality's in-degree. */
  readonly known: number;
  /** The distinct callers, not in `known`, of the candidates and of the `ambiguous` calls. */
  readonly more: number;
  /** The unresolved calls that name it. */
  readonly named: number;
  /** Those of them that could reach it: the candidates. */
  readonly candidates: number;
  /** The calls with several possible targets, it among them. centrality's `known` counts their callers. */
  readonly ambiguous: number;
  /** The calls that name it and have an answer, one outside the workspace included. */
  readonly resolved: number;
  /** Those of them that reach it. */
  readonly reach: number;
}

/** Some calls: how many, and how many of them have no answer (loop 14 decision 657). */
export interface CallsConfidence {
  readonly total: number;
  readonly unresolved: number;
  /** Those with several possible targets. */
  readonly ambiguous: number;
}

/** A function's own calls, beside a number of what it depends on (loop 14 decision 658). */
export interface CalleeConfidence extends CallsConfidence {
  /** The number: hub's fan-out, centrality's out-degree less what rests only on several possible targets. */
  readonly known: number;
  /** The distinct names its calls with no answer write that a function, class or field of the workspace has. */
  readonly more: number;
}

/** How far a finding's numbers can be trusted (loop 14 decision 657). */
export interface FindingConfidence {
  /**
   * The numbers that rest on too few resolved calls: `callers` (fan-in, in-degree), `calls` (fan-out,
   * out-degree), when `known` is less than the rule's `minResolved` of `known + more`. In that order.
   */
  readonly low: readonly ('callers' | 'calls')[];
  /** Behind hub's fan-in and centrality's in-degree. Absent for a constructor. */
  readonly callers?: CallerConfidence;
  /** Its own calls: behind hub's fan-out and a function's out-degree. Absent for a class. */
  readonly calls?: CalleeConfidence;
  /** The calls of its file. For information: `low` does not read it. */
  readonly file: CallsConfidence;
  /**
   * centrality only: how many of its in-degree and of its out-degree rest only on calls or uses with several
   * possible targets, each counted as if it were the one.
   */
  readonly possible?: { readonly in: number; readonly out: number };
}

/** One finding at a file and range. */
export interface Finding {
  readonly ruleId: AnalyzeRuleId;
  readonly severity: FindingSeverity;
  /** One line for a human. Each rule's doc comment gives its exact form. */
  readonly message: string;
  /** The owning file of `nodeIds[0]`. */
  readonly file: WorkspacePath;
  /** `nodeIds[0]`'s `nameRange ?? range`, as `readNodeLocation` reads it. */
  readonly range: SourceRange;
  /**
   * `nodeIds[0]` is the node the finding is located at. The rest are the nodes counted toward it, in
   * the order each rule's doc comment gives.
   */
  readonly nodeIds: readonly string[];
  /**
   * How much of the graph this finding's rule could see (BMO-224, decisions 372 and 392). Present
   * only on a centrality or community function-graph finding (`'calls in functions'`), a hub METHOD
   * finding (`'calls'`) and a flow-rule finding (`'functions'`); absent on module-graph findings and
   * every other rule.
   */
  readonly coverage?: FindingCoverage;
  /**
   * How far its numbers can be trusted (loop 14 decision 657). Present only on a hub METHOD finding and a
   * centrality function-graph finding.
   */
  readonly confidence?: FindingConfidence;
}

/**
 * What a rule left out because the resolver gave it no usable edge (acceptance 6, decision 148), per
 * edge type the rule reads. Each count is keyed by one of:
 * - an edge's `data.status` when it is not `resolved` (`external`, `ambiguous`, ...; under CALLS, once
 *   per CALL, whatever its number of edges, BMO-266), or `unknown`
 *   when the edge has no non-empty string status (unresolved-import, which uses no edge, counts
 *   `resolved` edges too);
 * - `no-definer`: a `resolved` edge whose target SYMBOL no DEFINES edge targets;
 * - a resolution carrier's reason (its status when it has none) for a node or bound name whose answer
 *   wrote no edge (decisions 148, 155), and the few keys of a rule's own that its doc comment names
 *   (`no-module`, `type-only`, `module-not-found-via-reexport`, `runtime-module`, centrality's
 *   `outside-function` and `callee-not-function`, which community counts too, and community's
 *   `singleton` and `unlocated`);
 * - `no-edge`: a node of the edge's source type (IMPORT for IMPORTS, CALL for CALLS) with no edge of
 *   that type and no carrier (a payload from before U6d.1b part 1);
 * - `no-tier` (under CFG, the flow rules, L5a): a METHOD with no CFG edge out of it, so no statement tier
 *   to read (a damaged body, a `with` or a JavaScript `using` in it, `tiers.cfg` off; a nested function
 *   has its tier since decisions 396 and 402, a JavaScript one since loop 13 decision 589).
 * - `seat-stub` (under CFG, always-raises, loop 13 decision 587): a METHOD whose one statement throws an
 *   error labelled `SEAT:`, left out by policy: it says it is a stub. graph_status leaves it out of its
 *   frontier, as `no-body`.
 * - `python-dunder` (under METHOD, duplicate-definition, BMO-226 U-b, decision 400): a Python METHOD
 *   whose name is a dunder, left out of the comparison by policy, not for want of an edge. METHOD is
 *   the one node type a tally is keyed by; graph_status leaves it out of its frontier (decision 401).
 * - `lambda` (under METHOD, duplicate-definition, decision 422, BMO-236): a METHOD of kind `lambda` (a
 *   call or `new` argument function, an IIFE, a returned function), whose name is synthetic, left out
 *   of the comparison by policy. graph_status leaves it out of its frontier too (decision 425).
 * - under METHOD, unused-function (loop 13 decision 625): why a function with no caller and no use is no
 *   finding, one of the reasons unused-function.ts lists. `name-read`, `name-read-elsewhere`,
 *   `outside-base` and `unread-file` say that the graph cannot tell; graph_status leaves the others
 *   out of its frontier, for the rule never judges those functions. With `exported` on (loop 14 decision
 *   655) one of the twelve `exported-` keys of exported-function.ts stands for `exported`. Of those,
 *   `exported-no-manifest`, `exported-unread-file`, `exported-name-read`, `exported-name-read-elsewhere` and
 *   `exported-module-taken` say that the graph cannot tell.
 * - `below-top`, `bundled`, `vendored` (under METHOD, complexity; loop 14 decision 647): a function above the
 *   rule's floor that is no finding: past the rule's `top`, in a bundle, or in a directory of other people's
 *   code. graph_status leaves them out of its frontier: the graph has their numbers. cd-depth counts the same
 *   three, and `complex` (loop 14 decision 651): a function above complexity's floor, which is that rule's.
 * - `endless-loop` (under CFG, cd-depth; loop 14 decision 651): a METHOD with lines that no way leads out
 *   from. They have no depth; its other lines do. graph_status leaves it out of its frontier.
 * - `finally-label` (under CFG, cd-depth; loop 14 decision 651): a METHOD in which a `break` or `continue` to a
 *   label goes to a `finally`. The graph does not say where the label is, so the METHOD is not judged, and
 *   graph_status keeps it in its frontier. Nor is one under `unlocated`: a line of it has no readable range.
 * - `name-candidates-over-cut` (under METHOD, hub; loop 14 decision 657): a METHOD that no fan-in row lists
 *   and one would if every call that could reach it did: an unresolved one that writes its name, or one with
 *   several possible targets. No edge is missing for sure; graph_status keeps it in its frontier.
 *
 * REFERENCES (loop 13 decision 596) counts places where a function is read as a value, under the same
 * keys. The key itself is there only when it counts something. A read the resolver could not link writes
 * neither an edge nor a carrier, so no tally counts it.
 *
 * A key appears only with a count of 1 or more. Each rule names the edge types its tally holds.
 */
export type SkippedTally = Readonly<
  Partial<
    Record<
      'CALLS' | 'REFERENCES' | 'IMPORTS' | 'CFG' | 'IMPORTS_PACKAGE' | 'REQUIRES' | 'METHOD',
      Readonly<Record<string, number>>
    >
  >
>;

/** A rule's answer: its findings in `compareFindings` order, and what it skipped. */
export interface RuleOutcome {
  readonly findings: readonly Finding[];
  readonly skipped: SkippedTally;
}

/** Every rule has the switch and the severity its findings carry. */
export interface RuleSettings {
  readonly enabled: boolean;
  readonly severity: FindingSeverity;
}

export interface HubSettings extends RuleSettings {
  /** How many entries each of the four rankings keeps at most. */
  readonly top: number;
  /** The least count that enters a ranking. */
  readonly minCount: number;
  /**
   * A method row says that its number is a lower bound when less than this share (0 to 1) of what it could
   * count is known: callers for fan-in, callees for fan-out (loop 14 decisions 657 and 658).
   */
  readonly minResolved: number;
}

export interface SizeSettings extends RuleSettings {
  /** A METHOD whose `params_count` is above this is a long parameter list. */
  readonly maxParams: number;
  /** A TYPE_DECL that DECLARES more MEMBER and METHOD nodes than this is a large class. */
  readonly maxClassMembers: number;
  /** A MODULE whose file holds more declarations than this is a large module. */
  readonly maxModuleDeclarations: number;
}

export interface CentralitySettings extends RuleSettings {
  /**
   * How many entries each of the eight lists keeps at most (PageRank, betweenness, in-degree and
   * out-degree, of the module graph and of the function graph). 0 or less keeps nothing.
   */
  readonly top: number;
  /** As hub's, for a function's or class's in-degree and out-degree (loop 14 decision 657). */
  readonly minResolved: number;
}

export interface CommunitySettings extends RuleSettings {
  /** How many communities of each graph are listed at most, largest first. 0 or less lists none. */
  readonly top: number;
  /** How many members each listed community shows, by degree. At least 1 (the config validates it). */
  readonly members: number;
  /**
   * Whether the function graph is read at all. False: module communities only, with no function row
   * and no CALLS tally (the way an agent asks for module communities alone, in cpg.config.yaml).
   */
  readonly functions: boolean;
  /**
   * A module whose distinct importers (barrels not counted) are strictly more than this is a shared
   * foundation: listed apart in one finding and left out of the module communities (BMO-225,
   * decisions 374, 397). 0 or less turns it off. The function graph is unaffected.
   */
  readonly foundation: number;
}

/** complexity's switch and thresholds (loop 14 decision 647). */
export interface ComplexitySettings extends RuleSettings {
  /** A function is reported when its cognitive complexity is strictly greater than this. */
  readonly maxCognitive: number;
  /** The highest that many are reported, the rest counted as `below-top`. 0: every one. */
  readonly top: number;
}

/** cd-depth's switch and thresholds (loop 14 decision 651). */
export interface CdDepthSettings extends RuleSettings {
  /** A line is reported when at least this many conditions that are not around it decide whether it runs. */
  readonly minHidden: number;
  /** And at least this many silent exits that skip it stand under two or more of those. 0: none need to. */
  readonly minBuried: number;
  /** The highest that many are reported, the rest counted as `below-top`. 0: every one. */
  readonly top: number;
}

/** The settings of `unused-function`. */
interface UnusedFunctionSettings extends RuleSettings {
  /** Whether an exported function that nothing in the workspace uses is a finding too (loop 14 decision 655). */
  readonly exported: boolean;
}

/** What some files write of the workspace's functions. */
export interface FileNames {
  /** The names an import, a member read or any other word of them may mean. */
  readonly names: ReadonlySet<string>;
  /**
   * The modules that they may take a function of without its name (a default import), with no extension: `/` and
   * the path from the workspace's root for a relative import. For any other `npm:` and the package's name
   * (`npm:@in/kit`), and, since it may be an alias, what follows its first sign (`lib/run` for `@/lib/run`).
   */
  readonly modules: ReadonlySet<string>;
}

/** What the files that the graph holds no code of say, read from disk for one analyze (`../outside-names`). */
export interface OutsideNames {
  /** The code files the walk leaves out: tests, and source in a folder it does not enter. */
  readonly imported: FileNames;
  /** The files of the graph that it has no code of, or damaged code. */
  readonly unread: FileNames;
  /** False when one of them, or a folder, could not be read, or git did not answer: it may name any function. */
  readonly isComplete: boolean;
  /** The same text when the same files hold the same bytes, and as many could be read. */
  readonly revision: string;
}

/** The thresholds and switches of every rule. U6d.2 loads it from cpg.config.yaml `analyze`. */
export interface AnalyzeConfig {
  readonly rules: {
    readonly 'import-cycle': RuleSettings;
    readonly hub: HubSettings;
    /** U6d.1b. Decision 146 (iii): a reexport-depth finding is `info`, whatever `severity` says. */
    readonly 'unresolved-import': RuleSettings;
    readonly size: SizeSettings;
    /** L5a (U11.6.1 part 1): flow rules over the statement tier. */
    readonly 'unreachable-code': RuleSettings;
    readonly 'constant-condition': RuleSettings;
    readonly 'always-raises': RuleSettings;
    /** G1a (BMO-215): PageRank, betweenness and degree over the module and function graphs. */
    readonly centrality: CentralitySettings;
    /** G1b (BMO-216): communities of the module and function graphs, by a deterministic Louvain. */
    readonly community: CommunitySettings;
    /** Schema version 15 (ND-17, U7): an import of a package its manifest does not require. */
    readonly 'undeclared-dependency': RuleSettings;
    /** Schema version 15 (ND-17, U7): an npm runtime dependency no import uses. */
    readonly 'unused-dependency': RuleSettings;
    /** BMO-226 U-b (decisions 373, 400): the same function, by name and body_hash, in 2+ files. */
    readonly 'duplicate-definition': RuleSettings;
    /** Loop 13 decision 625: a function that nothing outside the tests calls or uses. */
    readonly 'unused-function': UnusedFunctionSettings;
    /** Loop 14 decision 647: the functions with the highest cognitive complexity. */
    readonly complexity: ComplexitySettings;
    /** Loop 14 decision 651: the lines that conditions not around them decide. */
    readonly 'cd-depth': CdDepthSettings;
  };
}

/** `analyze`'s answer: every enabled rule's findings in one `compareFindings` order. */
export interface AnalyzeResult {
  readonly findings: readonly Finding[];
  /** One tally per enabled rule; a disabled rule has no entry. */
  readonly skipped: Readonly<Partial<Record<AnalyzeRuleId, SkippedTally>>>;
}

/**
 * The in-code defaults. They are proposals: the owner sets the thresholds (13-analysis-roadmap.md,
 * trust rules), with the distribution measured on yggdrasil in sprint 50's report.
 */
// REAL
export const ANALYZE_DEFAULTS: AnalyzeConfig = {
  rules: {
    /** On, warning: a cycle between modules is a structural defect, never a matter of taste. */
    'import-cycle': { enabled: true, severity: 'warning' },
    /**
     * On, info: a hub is a fact to look at, not a defect. Ten per ranking keeps the report short; a
     * count under 5 is not a hub in a workspace of hundreds of modules. minResolved 0.8 is a proposal
     * (loop 14 decision 657): the owner sets it.
     */
    hub: { enabled: true, severity: 'info', top: 10, minCount: 5, minResolved: 0.8 },
    /** On, warning: decision 146 flags only a broken import, so each finding is one to fix. */
    'unresolved-import': { enabled: true, severity: 'warning' },
    /**
     * On, info (owner, 2026-11-29: a size smell must not fail CI by default; decisions.tsv, analyze
     * severity option B). 7 parameters, `self` included, is past what a caller keeps in mind; 30
     * members and methods is about a screenful of signatures; 50 declarations is where a module
     * usually holds more than one concern.
     */
    size: {
      enabled: true,
      severity: 'info',
      maxParams: 7,
      maxClassMembers: 30,
      maxModuleDeclarations: 50,
    },
    /** On, warning (L5a): a statement that can never run is dead code to delete or a bug to fix. */
    'unreachable-code': { enabled: true, severity: 'warning' },
    /** On, warning (L5a): an if, elif or while on a literal decides nothing. */
    'constant-condition': { enabled: true, severity: 'warning' },
    /**
     * On, info (L5a): almost every function that only raises is a `raise NotImplementedError` stub, a
     * fact to know rather than a defect.
     */
    'always-raises': { enabled: true, severity: 'info' },
    /**
     * On, info (G1a, controller decision 355d Q5 and Q6): a ranking is a fact to look at, not a defect.
     * Five per list keeps the yggdrasil answer at about 33 rows (about 4.3k tokens), so a findings call
     * with no filter does not pay for a long ranking; an agent asks for it alone with
     * `rules: ['centrality']`.
     */
    centrality: { enabled: true, severity: 'info', top: 5, minResolved: 0.8 },
    /**
     * On, info (G1b, controller decision 355f Q1, Q3): a community is a fact to look at, not a defect.
     * Five communities per graph, five members each: on yggdrasil about 10 rows, about 3.5k tokens; with
     * `functions: false`, module communities alone, about 2.2k.
     */
    community: {
      enabled: true,
      severity: 'info',
      top: 5,
      members: 5,
      functions: true,
      foundation: 30,
    },
    /** On, warning (ND-17, U7): an import that works only by hoisting or by luck is a defect to fix. */
    'undeclared-dependency': { enabled: true, severity: 'warning' },
    /**
     * On, info (ND-17, U7): a package can be used without an import (a bin, a side-effect loader), so an
     * unused dependency is a fact to look at, not a CI failure.
     */
    'unused-dependency': { enabled: true, severity: 'info' },
    /**
     * On, info (BMO-226): a copy is a fact to look at, and a hint to share one definition, not a CI
     * failure.
     */
    'duplicate-definition': { enabled: true, severity: 'info' },
    /** On, info (loop 13 decision 625): dead code is a fact to look at, not a CI failure. */
    'unused-function': { enabled: true, severity: 'info', exported: true },
    /**
     * On, info (loop 14 decision 647): a hard function is a place to look, not a CI failure. 15 is the floor
     * SonarQube ships; 25 rows keep the report short.
     */
    complexity: { enabled: true, severity: 'info', maxCognitive: 15, top: 25 },
    /**
     * Off (loop 14 decision 651): of 20 random findings on 18 projects, two graders called 7 worth reading
     * (docs/evals/analytics/cd-depth/). With no buried exit asked for it was 3 of 20, so 1 is asked for.
     */
    'cd-depth': { enabled: false, severity: 'info', minHidden: 4, minBuried: 1, top: 25 },
  },
};
