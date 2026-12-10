# cpg product debate: record

A readable record of a four-round, fifteen-persona debate about what cpg (a Code Property Graph for TypeScript, JavaScript and Python, with an MCP server, a VS Code host and a CLI) should become. Each persona argued from its own job, in its own words. This record condenses; it does not add positions.

## Method

| Round | What happened | Output |
|---|---|---|
| 1. Brainstorm | Each persona proposed 4 to 5 ideas, each tagged `near` (builds on what exists), `mid` (needs planned roadmap work) or `moonshot`, with a surface and a statement of why grep, a per-file syntax tree or a language server cannot do it. | 75 ideas, merged by a facilitator into a 40-item catalog (F01 to F40). |
| 2. Positions | Each persona spread 100 points over features, with why, how it should function, must-haves and a test. Each also named one overrated feature. Two to three personas proposed new items (N-ids). | Point tally over 37 items. |
| 3. Debate | Each persona challenged others, defended its picks, conceded points, formed alliances, proposed amendments and re-spread its points. | Revised tally over 44 items. |
| 4. Consensus | A moderator merged the result into 16 ranked entries. Each persona endorsed or objected, wrote acceptance criteria and spread 100 points over the 16 entries. | Final tally. |

Terms used throughout: **SYMBOL** is the graph's identity node for a named code entity; **gap** means a hop the graph could not resolve (dynamic dispatch, getattr, dynamic import, skipped file and similar); **freshness** is the graph's under-2-second update promise and its stamp.

## The fifteen personas

| # | Persona | Cares most about |
|---|---|---|
| 01 | Coding agent | Bounded, trustworthy answers inside a token budget; knowing what the graph could not see. |
| 02 | Software architect | Boundaries that hold for years; findings that are true; a picture that survives a slide. |
| 03 | Security reviewer | Source-to-sink paths; no silence at dynamic dispatch. |
| 04 | Documentation specialist | Public surface, docs that stay true, flows explained to non-engineers. |
| 05 | Feature developer | Getting from ticket words to the right file; not breaking a distant caller. |
| 06 | Refactoring engineer | Safe moves, dead-code verdicts, migration progress. |
| 07 | PR reviewer | Minutes per PR; structural change the diff hides. |
| 08 | New hire | Orientation, following one request, where things go. |
| 09 | Tech lead | Defensible trend numbers; debt prioritisation. |
| 10 | Test engineer | Safe test selection; test reach. |
| 11 | Incident responder | A pasted traceback to a rollback decision, fast. |
| 12 | Library maintainer | Who uses each public symbol, and what a change breaks. |
| 13 | CI pipeline | Determinism, stable ids, speed, exit codes. |
| 14 | Compliance auditor | Data flow evidence; never a silent omission. |
| 15 | Migration engineer | Scope, order and completion of a migration. |

---

# Round 1: Brainstorm

Every persona's ideas, condensed. The graph argument in each case: cross-file resolution through SYMBOL identity, freshness, and a whole-repo structure that grep, a per-file syntax tree or a language server lack.

## 01 Coding agent
- **Edit-time blast-radius receipt** (near; MCP `impact_of` plus CLI). One call before "done" returns at most about 400 tokens: callers and importers with file:line, confidence tier, freshness stamp, and "12 resolved, 3 unresolved that may also reach".
- **Edit-aware write-through** (mid; MCP delta via `wait_for_ready` or push). After each write the graph diffs itself and pushes what broke (removed param, callers now passing too many arguments, dangling imports), or says it is still catching up.
- **Task-scoped context pack** (mid; MCP `context_pack`). Task string plus token budget gives entry points, path symbols, signatures, dependents, findings, exact line ranges, and a "left out" note.
- **Counterfactual refactor sandbox** (moonshot; MCP `simulate_change`). Apply rename, move, signature change or delete to a copy-on-write overlay; get dangling edges and arity mismatches with no file touched.
- **Honest-uncertainty gutter** (near; MCP `is_dead`, `unresolved_reach`). Dead-code verdict with evidence class ("proven dead" versus "2 dynamic dispatch sites could reach it").

## 02 Software architect
- **Live architecture squiggles** (mid; VS Code diagnostics). Layer and cycle violations flagged as typed, with the full transitive path; "unresolved, cannot judge" when resolution is incomplete.
- **Cheapest-cut advisor** (near; CLI, CodeLens). For each cycle, the single edge whose removal breaks the most cycles, priced in symbols and call sites.
- **Slide-ready subsystem lens** (near; inspector, CLI `cpg view --svg`, CI). Deterministic boundary diagram carrying its query and commit; CI flags it stale.
- **Architecture time machine** (mid; CLI `--since`, CI trend). Per-commit snapshots, fan-in trend lines, "which PR made this a hub".
- **Virtual refactor sandbox** (moonshot; IDE drag gestures, `cpg whatif`). Move a module or cut an edge on an overlay; emit the ordered plan and verify the real graph converges.

## 03 Security reviewer
- **Taint-gap ledger** (near; CLI, MCP `gaps`). Every source-to-sink result includes a queryable list of unresolved hops with file:line and reason.
- **Missing-guard queries** (near; `cpg analyze`, CI). Which entry points reach a sensitive sink with no guard on the path, as a negative-space query.
- **Live taint lens** (mid; VS Code decorations). Red threads from source to sink as you read, redrawn within 2 s.
- **Security diff** (mid; CI, PR comment). New and closed source-to-sink paths per commit, reported as deltas.
- **Adversarial agent pair** (moonshot; MCP). An attacker agent proves a witness path on the graph; a defender must refute it; only survivors reach the human.

## 04 Documentation specialist
- **Public-surface ledger** (mid; `cpg surface`). Canonical sorted, text-diffable manifest keyed by SYMBOL, so a move is one modified symbol.
- **Docs-drift linter** (mid; Markdown diagnostics, CI). Docs bound to SYMBOLs by DOCUMENTS edges; squiggles on stale pages; "documented on 3 pages, 2 now stale".
- **Stable narrative flow diagrams** (near; Mermaid or C4). Entry point to a customer-level sequence, deterministic, with detail control.
- **Ask-the-codebase for non-engineers** (near; MCP). Plain-language answers, every claim cited to a graph node, with a freshness stamp.
- **Living documentation compiler** (moonshot). Reference docs regenerated from the graph on merge, with preserved hand-written prose regions.

## 05 Feature developer
- **Ticket-to-entry-point search** (mid; panel, MCP). Feature words ranked over structure (entry points, IO callees, neighbourhood).
- **Live blast-radius gutter** (mid; editor). On save: "14 callers in 6 files, 3 use the result directly".
- **Pattern twin finder** (mid; `cpg similar`). Existing functions with the same structural shape and callee set.
- **Agent edit guardrail** (near; MCP pre-edit check). Vetoes the wrong-place edit: unmentioned callers, a reached sibling, dead code.
- **Ghost-diff** (moonshot). Apply a described change to a shadow graph; checklist ticks off live as you save.

## 06 Refactoring engineer
- **Strangler Ledger** (near). Declared extraction tracked as a burn-down with a one-way ratchet.
- **Seam Finder** (mid). Coupling clusters shaded over a large module, with crossing edges as the cost of a cut.
- **Dead-Code Court** (mid). Verdict per symbol with evidence and doubts (string-literal names in config, public exports); "unsure" said loudly.
- **Rehearsal Mode** (mid). Simulate a move or rename on a virtual overlay; emit a safe ordered checklist.
- **Behavioural Twin** (moonshot). Graph as differential oracle between old and new module.

## 07 PR reviewer
- **Blast-radius lens in the diff** (near). Gutter badge per changed symbol, outside dependents ranked by surprise.
- **Structural diff PR check** (mid; CI). At most five lines, silent unless shape changed.
- **Review path** (mid). Diff reordered by causal dependency, with unchanged-but-affected callers as ghosts.
- **Review replay** (moonshot). Author-side save deltas travel with the PR.
- **Review agent with a precision budget** (mid). Max three comments, each proven by a query, false-alarm rate shown.

## 08 New hire
- **Onboarding Tour Compiler** (mid). Package map (about 12 nodes), entry points, ten central modules in reading order; flags contradictions with the wiki.
- **Follow-the-Request Ghost Cursor** (near). Step a route from handler to storage, one hop at a time, with a layer breadcrumb.
- **Placement Oracle** (mid). Structural analogy search: "the last three features like this touched these 6 locations".
- **Wiki Truth Lens** (mid). Architecture claims in docs turned into graph assertions.
- **Living Codebase Mentor** (moonshot). Fog-of-war map of what the user has visited; a "what would break" quiz before submission.

## 09 Tech lead
- **Debt Ledger** (near). Per-commit structural summaries and defensible trend lines.
- **Refactor Contract** (mid). A funded refactor declared with a measurable target; CI holds it accountable.
- **Assignability Heatmap** (near). Explorer shading by fan-in, cycle membership and reach.
- **Debt Triage Queue** (mid). Ranked directories where every score is challengeable down to the Cypher.
- **Architecture Time Machine** (moonshot). Replay the graph over a year; "when did this tangle begin".

## 10 Test engineer
- **Safe test selection with a doubt ledger** (near). Reverse CALLS to tests; unresolved edges mean include; a confidence dial.
- **Test-coverage lens** (mid). Gutter shows tests reaching a function and its non-test fan-in.
- **Mutation triage by blast radius** (mid). Run only reachable tests per mutant; flag equivalent mutants.
- **Test-gap generation briefs for agents** (mid).
- **Time-travel test oracle** (moonshot). CI history joined to the graph; the selector audits itself against history.

## 11 Incident responder
- **Paste-a-trace** (near). `cpg trace < traceback.txt` resolves frames, callers, entry-point exposure; UNRESOLVED rather than guessing.
- **Deploy-aware heat overlay** (near). Mark hops changed in the last N deploys.
- **Value provenance** (mid). Walk a bad value upstream to a request field, env var or column.
- **Dependency drift radar** (mid). Which dependency changed under the failing function.
- **Incident time machine** (moonshot). Per-deploy snapshots joined to runtime evidence, with replayable runbooks.

## 12 Library maintainer
- **Consumer Contract Map** (near). Per-symbol, per-consumer usage with optional arguments ever passed, subclassing, aliases.
- **Inline blast-radius lens while editing a signature** (mid).
- **Internal reach-through guard with deprecation burn-down** (near).
- **Migration planner** (mid). Consumer DAG, recommended order, codemod seeds.
- **Compatibility oracle** (moonshot). Simulate an API change against the whole fleet.

## 13 CI pipeline
- **Architecture-as-Tests** (near). Rules as zero-new-rows graph assertions, SARIF out.
- **Structural fingerprint ids** (near). Finding ids that survive moves, renames and reformatting.
- **Graph delta gate** (mid). Cached base graph plus incremental apply, in seconds.
- **Pre-merge architectural what-if** (mid). Same rule file in the editor.
- **Taint and invariant attestations** (moonshot). Signed, queryable proof per release.

## 14 Compliance auditor
- **Data Subject Ledger** (mid). Live per-field register of every hop to storage, logs, outbound calls.
- **Coverage Ledger** (near). "What I could not follow" as first-class COVERAGE_GAP nodes.
- **Inline PII lens** (mid). Squiggle on a log line carrying personal data.
- **Erasure Proof** (mid). Stores written versus stores deleted, with "NO DELETE PATH FOUND".
- **Time-travel audit** (moonshot). Prove the data map on a past date; tamper-evident history.

## 15 Migration engineer
- **Migration Front** (near). Declared old thing, closure through wrappers, topological waves with cycles collapsed.
- **Migration ratchet** (near). Weekly burn-down and no-new-uses gate with a shrinking baseline.
- **Agent work-queue with proof of completion** (mid). Item green only when the old edge is gone.
- **Shim planner** (mid). Minimal cut set to the old framework; anti-corruption shim placement.
- **Dual-run parity oracle** (moonshot). Old and new handlers aligned through data flow.

---

# Facilitator's catalog

The merged list, with source personas.

| Id | Item | Tier | From |
|---|---|---|---|
| F01 | Blast-radius receipt (`impact_of`) | near | 01, 07, 05, 09 |
| F02 | Save-time structural delta and breaking-change lens | mid | 01, 05, 12 |
| F03 | Agent edit guardrail: pre-edit plan check | near | 05, 01 |
| F04 | Task-scoped context pack and ticket-to-entry-point search | mid | 01, 05 |
| F05 | Pattern twin and placement oracle | mid | 05, 08 |
| F06 | Ask-the-codebase with graph-cited answers | near | 04, 01 |
| F07 | Gap ledger: every unresolved hop as a first-class, queryable fact | near | 03, 14, 10, 01 |
| F08 | Dead-code court: verdicts with evidence and declared doubt | near | 01, 06 |
| F09 | Structural fingerprint finding ids and reasoned suppressions | near | 13, 09 |
| F10 | Architecture-as-tests: declarative layer, cycle and internal-access rules in CI | near | 13, 02, 12 |
| F11 | Live architecture squiggles in the editor | mid | 02, 08, 13 |
| F12 | Cut and chokepoint advisor | near | 02, 15 |
| F13 | Seam finder: coupling clusters over a large module | mid | 06 |
| F14 | Diagrams as queries, with drift detection against docs | near | 02, 08 |
| F15 | Structural risk heatmap and challengeable debt queue | near | 09 |
| F16 | Follow-the-request trace and narrative flow diagrams | near | 08, 04 |
| F17 | Onboarding tour compiler | mid | 08 |
| F18 | Living codebase mentor with a fog-of-war map | moonshot | 08 |
| F19 | Structural PR diff and graph delta gate | mid | 07, 13, 03 |
| F20 | Graph-grounded review agent with a precision budget | mid | 07 |
| F21 | Structural trend ledger and refactor contracts | near | 09, 02, 15 |
| F22 | Temporal graph time machine | moonshot | 02, 09, 11, 07 |
| F23 | Declared migration ledger with ratchet and agent proof-of-completion | near | 06, 15, 12 |
| F24 | Migration wavefront and consumer-order planner | near | 15, 12 |
| F25 | What-if overlay: simulate a refactor or API change on a forked graph | moonshot | 01, 02, 05, 06, 13, 12 |
| F26 | Behavioural twin and parity oracle | moonshot | 06, 15 |
| F27 | Public API surface and consumer usage ledger | mid | 04, 12 |
| F28 | Docs-drift linter bound by symbol identity | mid | 04 |
| F29 | Living documentation compiler | moonshot | 04 |
| F30 | Safe test selection with a doubt ledger | near | 10 |
| F31 | Test-reach lens and agent test-gap briefs | mid | 10 |
| F32 | Mutation triage by graph blast radius | mid | 10 |
| F33 | Runtime co-failure overlay: a self-auditing test oracle | moonshot | 10 |
| F34 | Missing-guard queries | near | 03 |
| F35 | Live taint and PII lens in the editor | mid | 03, 14 |
| F36 | Value provenance: trace a value upstream | mid | 11 |
| F37 | Personal-data register and erasure completeness proof | mid | 14 |
| F38 | Adversarial agent pair | moonshot | 03 |
| F39 | Signed per-release attestations and historical data-map audit | moonshot | 13, 14 |
| F40 | Incident triage: paste-a-trace with deploy heat and dependency drift | near | 11 |

New items proposed in Round 2: **N021** boundary-claim assertions with since-when history (02); **N022** resolution-coverage scorecard per package (02); **N081** convention glossary (08); **N101** selection safety backtest harness (10); **N102** test and fixture graph modelling (10); **N111** warm-store guarantee and `cpg ready` (11); **N112** incident brief export (11); **N131** determinism and time-budget self-check, `cpg ci` (13); **N141** audit evidence bundle with reviewer sign-off (14); **N142** data-store and external-recipient inventory with unmapped-boundary registry (14).

---

# Round 2: Positions

Each persona gave 100 points and named one overrated feature. Top allocations per persona:

| Persona | Allocation (points) | Named overrated |
|---|---|---|
| 01 Coding agent | F01 30, F07 22, F02 18, F04 15, F03 10, F08 5 | F25, F22, F26, F38 |
| 02 Software architect | F10 28, F12 22, F15 18, F14 14, F07 12, F09 6 | F22 |
| 03 Security reviewer | F35 30, F07 25, F34 20, F36 15, F37 10 | F22 |
| 04 Documentation specialist | F27 30, F28 22, F16 20, F06 16, F07 12 | F22 |
| 05 Feature developer | F04 28, F01 24, F02 20, F05 12, F03 10, F07 6 | F22, F18 |
| 06 Refactoring engineer | F08 28, F23 24, F27 18, F13 15, F25 10, F07 5 | F18, F22 |
| 07 PR reviewer | F19 30, F01 25, F10 15, F09 12, F07 10, F20 8 | F22 |
| 08 New hire | F17 30, F16 28, F05 18, F06 14, N081 10 | F39, F22 |
| 09 Tech lead | F21 30, F15 22, F09 16, F10 14, F07 10, F12 8 | F22 |
| 10 Test engineer | F30 35, F07 20, F31 20, F33 12, F32 8, F19 5 | F22, F26, F38 |
| 11 Incident responder | F40 35, F07 22, F01 18, F36 15, F22 10 | F18, F26 |
| 12 Library maintainer | F27 30, F10 22, F24 18, F02 12, F08 10, F07 8 | F22 |
| 13 CI pipeline | F09 30, F10 28, F19 18, F07 14, N131 10 | F22 |
| 14 Compliance auditor | F37 30, F07 28, F35 14, F39 12, F09 10, F06 6 | F22, F18 |
| 15 Migration engineer | F23 30, F24 28, F07 16, F12 14, F09 12 | F18, F22 |

Overrated tally: F22 was named by 14 of 15 personas (every persona except 08 named F39 first and F22 second; 11 funded a narrow slice). F18, F26, F25, F38 and F39 each drew a few mentions.

### Round 2 point tally (top 20 of 37)

| Rank | Item | Points | Backers |
|---|---|---|---|
| 1 | F07 Gap ledger | 210 | 14 personas |
| 2 | F10 Architecture-as-tests | 107 | 5 |
| 3 | F01 Blast-radius receipt | 97 | 4 |
| 4 | F09 Fingerprint ids and suppressions | 86 | 6 |
| 5 | F27 Public API surface and consumer ledger | 78 | 3 |
| 6 | F23 Migration ledger with ratchet | 54 | 2 |
| 7 | F19 Structural PR diff and delta gate | 53 | 3 |
| 8 | F02 Save-time structural delta | 50 | 3 |
| 9 | F16 Follow-the-request trace | 48 | 2 |
| 10 | F24 Migration wavefront planner | 46 | 2 |
| 11 | F12 Cut and chokepoint advisor | 44 | 3 |
| 12 | F35 Live taint and PII lens | 44 | 2 |
| 13 | F04 Context pack and ticket search | 43 | 2 |
| 14 | F08 Dead-code court | 43 | 3 |
| 15 | F15 Risk heatmap and debt queue | 40 | 2 |
| 16 | F37 Personal-data register and erasure proof | 40 | 2 |
| 17 | F06 Ask-the-codebase | 36 | 3 |
| 18 | F30 Safe test selection | 35 | 1 |
| 19 | F40 Incident triage | 35 | 1 |
| 20 | F36 Value provenance | 30 | 2 |

Ranks 21 to 37: F05 30, F17 30, F21 30, F28 22, F03 20, F34 20, F31 20, F13 15, F14 14, F33 12, F39 12, F25 10, N081 10, F22 10, N131 10, F20 8, F32 8.

Notable Round 2 specifications: every persona who backed F07 wanted a standard `gaps` field with an explicit zero on every result. F01 specs converged on a receipt of about 400 tokens, surprise-first ranking, a freshness stamp and a separate unresolved count. F10 specs converged on tri-state verdicts (pass, fail, cannot-judge) and "a rule matching zero nodes is an error".

---

# Round 3: Debate

## Sharpest challenges

| From | To | On | Challenge |
|---|---|---|---|
| 01 | 03 | F35 | The most expensive roadmap item needs interprocedural flow that does not exist. Shift weight to F34 and F36. |
| 01 | 02 | F12 | Pricing cuts needs resolved edges; fund F07 first and ship against its "certain" tier. |
| 01 | 15 | F24 | A wave order on a graph with unresolved edges is "a confident wrong order"; compute waves from F23's remaining set. |
| 01 | 09 | F21 | A trend that rises because the resolver improved reads as debt growing. |
| 02 | 13 | F09 | Ids are a thin, early deliverable, not a 30-point program. |
| 02 | 14 | F37 | Funding it now builds a register full of UNRESOLVED rows. |
| 02 | 08 | F17 | Duplicates F14; wiki parsing is the fragile part; use one-line claims (N021). |
| 02 | 10 | F30 | Selection without fixture modelling (N102) and a coverage threshold is unearned. |
| 02 | 11 | F22 | The narrow slice is really F19's base-versus-head delta. |
| 03 | 09 | F15 | A composite that excludes unresolved terms ranks code behind dynamic dispatch as low risk: "turns gaps into good news". |
| 03 | 14 | F37 | Do not fund an erasure proof before interprocedural flow; "COVERED" on an intra-function view is false assurance. |
| 03 | 01 | F02 | Arity-only classification misses an edit that deletes `require_auth`. |
| 04 | 02 | F14 | Parsing wikis and ADRs is fragile; bind explicit author-marked claims instead. |
| 04 | 12 | F27 | A manifest and a usage matrix shipped separately will disagree on what is public. |
| 05 | 10 | F30 | With untyped method calls unresolved, conservative selection will often be the whole suite. |
| 05 | 08 | F17 | A tour is used once per hire; F04 is used on every ticket. |
| 06 | 10 | F30 | Prove-safe selection shares dead-code court's failure mode: one wrong "safe" ruling destroys trust. |
| 06 | 07 | F19 | A relocated function must show as "moved", not "newly dead" plus new. |
| 06 | 12 | F27 | Add the inverse view (names clustered by identical consumer sets); default to all-public where no surface is declared. |
| 07 | 03 | F35 | A full lens is a second product; deliver taint as a base-versus-head path diff. |
| 07 | 13 | F19 | A blocking cold index in the PR path gets the check ignored. |
| 08 | 10 | F30 | Ship in explain-only mode until the backtest passes. |
| 09 | 10 | F30 | Under conservative inclusion the 30% target will not hold without per-package recall numbers. |
| 10 | 02 | F12 | Move points into F07 and N022; below a recall threshold the advisor should say "uncertain", not rank. |
| 10 | 01 | F08 | Test-only references must be a named doubt class. |
| 11 | 13 | F09 | 30 points is the biggest bet on plumbing; keep the exit-code idea (stale store is a distinct non-zero code). |
| 12 | 03 | F35 | The usage ledger already gives most of the "who reaches execute" answer. |
| 12 | 15 | F23/F24 | Two engines for one closure; build one consumer-attribution query. |
| 13 | 01 | F02 | Save-time delta reaches no headless CI. |
| 14 | 01 | F07 | A sampled gap list is a silent omission in an audit; bound the sample for MCP only. |
| 14 | 11 | F22 | Fund one content-addressed per-release snapshot store, not a time machine. |
| 15 | 01 | F01 | `impact_of` must not be an agent's only completion check in a migration; add a declared-target mode. |

## Concessions

- 01 conceded F07 is "the real centre of gravity", F09 is a prerequisite, F03 is weaker than scored (fold into `impact_of`), and N022 is a precondition.
- 02 raised F07 to ship first; accepted F09 as an early small deliverable and F27's usage data as input to F10's per-team listing.
- 03 accepted F09 and F10 as adoption prerequisites, conceded F39 signing is premature, and accepted sequencing F34 and F36 ahead of F35.
- 04 raised F07 from 12 to 20; conceded F22 and that F09 is needed by F27 for moves.
- 05 raised F07 from 6 to 14 and cut F03 from 10 to 6.
- 06 raised F07 from 5 to 13, and F09 above zero; accepted F22 is not needed.
- 07 moved F09 to 12, accepted N131 as F19's proof, and conceded gaps must have exact counts.
- 08 funded F07 directly and narrowed F17's contradiction flag to N021 claims.
- 09 put zero on F22, adopted a certain/uncertain tier for F12, and raised F09 and F07.
- 10 accepted N102 matters more than weighted and raised F09 as a dependency.
- 11 folded the F22 slice into F40 and accepted F36 and F07 share a backward-walk engine.
- 12 raised F07 to 12 and F09 by 8, and conceded F25 for her case.
- 13 accepted suppressions must appear in reports, that N022 folds into F07's exit-3 threshold, and that PR output is silent and capped at five lines.
- 14 funded F36 and N131, weakened F39 to the snapshot kernel.
- 15 raised F07 substantially and accepted the need for test-file modelling in F23.

## Alliances

- **Gap ledger as a mandatory `gaps` field with an explicit zero**: 10, 03, 01, 14, 11, 15, 13.
- **Fingerprint ids, baselines and the 0/1/2/3 exit-code contract**: 13, 09, 02, 07, 12, 14, 15.
- **One impact engine, one receipt format**: 01, 05, 07, 11.
- **F23 migration ledger plus ratchet**: 06, 15, 01.
- **One definition of "exported" shared by F27, F08, F10, F28**: 12, 04, 06.
- **Single shared collapsed-package renderer for F14 and F17**: 02, 08.
- **Boundary claims (N021) instead of wiki parsing**: 02, 04, 05, 08, 13.
- **One shared content-addressed snapshot store**: 14, 09, 13.

## Round 3 revised allocations (per persona)

| Persona | Revised |
|---|---|
| 01 | F07 24, F01 22, F02 14, F09 8, F04 8, F08 7, F23 7, F03 3, N022 3, F27 2, F10 2 |
| 02 | F10 26, F12 20, F07 18, F15 12, F14 8, F09 8, N022 5, N021 3 |
| 03 | F07 26, F35 22, F34 16, F36 12, F09 8, F10 6, F01 4, F37 4, N131 2 |
| 04 | F27 28, F28 20, F07 20, F16 14, F06 10, F09 4, F29 4 |
| 05 | F04 24, F01 22, F02 16, F07 14, F05 10, F03 6, F23 4, F27 4 |
| 06 | F08 24, F23 20, F27 16, F07 13, F09 8, F01 6, F13 6, F02 4, F25 3 |
| 07 | F19 28, F01 24, F10 14, F09 12, F07 12, F20 6, N131 4 |
| 08 | F17 24, F16 24, F05 14, F06 10, F07 10, N081 8, F04 5, N022 5 |
| 09 | F21 26, F15 18, F09 16, F10 13, F07 14, F12 6, N022 4, N131 3 |
| 10 | F30 34, F07 22, N102 10, F31 10, F09 7, F19 5, N101 4, F33 3, F01 3, N131 2 |
| 11 | F40 38, F07 22, F01 14, F36 12, N111 6, N112 3, N022 3, F19 2 |
| 12 | F27 28, F10 20, F24 14, F07 12, F02 10, F08 8, F09 8 |
| 13 | F09 28, F10 24, F19 18, F07 14, N131 8, F21 4, F23 2, N022 2 |
| 14 | F07 26, F37 22, F09 10, N142 8, N141 8, F35 8, F39 6, F36 6, N131 4, F06 2 |
| 15 | F23 28, F24 22, F07 20, F12 10, F09 10, F10 5, F27 5 |

### Round 3 revised tally (top 25 of 44)

| Rank | Item | Points | Backers |
|---|---|---|---|
| 1 | F07 Gap ledger | 267 | 15 |
| 2 | F09 Fingerprint ids | 127 | 12 |
| 3 | F10 Architecture-as-tests | 110 | 8 |
| 4 | F01 Blast-radius receipt | 95 | 7 |
| 5 | F27 Public surface and consumer ledger | 83 | 6 |
| 6 | F23 Migration ledger | 61 | 5 |
| 7 | F19 Structural PR delta gate | 53 | 4 |
| 8 | F02 Save-time delta | 44 | 4 |
| 9 | F08 Dead-code court | 39 | 3 |
| 10 | F16 Follow-the-request trace | 38 | 2 |
| 11 | F40 Incident triage | 38 | 1 |
| 12 | F04 Context pack | 37 | 3 |
| 13 | F12 Cut and chokepoint advisor | 36 | 3 |
| 14 | F24 Migration wavefront | 36 | 2 |
| 15 | F30 Safe test selection | 34 | 1 |
| 16 | F15 Risk heatmap and debt queue | 30 | 2 |
| 17 | F35 Live taint and PII lens | 30 | 2 |
| 18 | F36 Value provenance | 30 | 3 |
| 19 | F21 Trend ledger and contracts | 30 | 2 |
| 20 | F37 Personal-data register | 26 | 2 |
| 21 | F05 Pattern twin and placement | 24 | 2 |
| 22 | F17 Onboarding tour | 24 | 1 |
| 23 | N131 Determinism self-check | 23 | 6 |
| 24 | N022 Coverage scorecard | 22 | 6 |
| 25 | F06 Ask-the-codebase | 22 | 3 |

Remaining: F28 20, F34 16, N102 10, F31 10, F03 9, F14 8, N081 8, N142 8, N141 8, F13 6, F20 6, N111 6, F39 6, F29 4, N101 4, N021 3, F25 3, F33 3, N112 3.

Movement from Round 2: F07 rose from 210 to 267 as 8 personas raised their allocation; F09 rose from 86 to 127; F35 fell from 44 to 30; F37 fell from 40 to 26; F22 fell out of the ranking entirely (10 to cut).

---

# The moderator's draft

Sixteen entries, ranked by tally, with dependency-aware phasing. Each entry carried a rationale, a spec, an acceptance test and open disputes in the original; condensed here.

| # | Entry | Champions | Core of the spec |
|---|---|---|---|
| 1 | **Gap ledger, coverage scorecard and shared result envelope** (F07, N022, F06) | 03, 14, 10, 11, 01, 15, 13 | COVERAGE_GAP records (file:line, kind from a fixed taxonomy plus "unclassified unresolved", plain-language reason, owner hint, stable id, truncated symbols). One envelope on every tool: freshness, gaps {exact count, ~5 sampled}, truncated, citations. Three states: FOUND, NONE FOUND (complete in scope), COULD NOT FOLLOW. Counts become lower bounds when gaps exist. Per-package recall via `cpg doctor --coverage`. "What this does not cover" in every report. Name-only matching never counts as resolution. |
| 2 | **Fingerprint ids, baseline, reasoned suppressions, determinism** (F09, N131) | 13, 09, 07, 02, 14, 15 | id = hash(rule, SYMBOL, canonical shape); a changed cycle reports "changed", not fixed plus new; suppressions need reason, owner, date; exit codes 0/1/2/3; SARIF partialFingerprints; `cpg ci` rebuilds in shuffled order and compares canonical hashes. |
| 3 | **Architecture-as-tests: rule engine with tri-state verdicts and boundary claims** (F10, N021, F14) | 02, 13, 12, 09, 07 | `cpg.rules.yaml`, schema-validated; layer, internal-access, cycle, hub, frozen-internal, banned-target rules; full path, owner, fingerprint; `--explain`; N021 one-line claims TRUE/DRIFTED/CANNOT-JUDGE with first failing commit. Wiki parsing dropped. |
| 4 | **Blast-radius receipt with plan-check mode** (F01, F03) | 01, 05, 07, 11 | Input: symbol, file:line, diff, range. ~400 tokens, surprise-first ranking, resolved and unresolved counts separate, `my_write_included` stamp, entry-point surface grouping, plan mode with "cannot confirm" and never a bare OK. |
| 5 | **Public API surface manifest and consumer usage ledger** (F27, F28) | 12, 04, 06, 15 | One config-declared "exported" definition; phased: manifest and `surface diff`, then a consumer-attribution query with route tags and a "possible" bucket, then per-optional-parameter statistics, then docs binding. |
| 6 | **Structural PR delta gate on a versioned, commit-keyed store** (F19, N111) | 07, 13, 10, 11 | Deterministic store keyed by commit and deploy tag; incremental equals cold (verified); at most five lines, silent when unchanged; missing base posts "could not compare, warming"; `cpg delta`; `cpg ready --deployed-sha`. |
| 7 | **Migration ledger with ratchet, agent proof-of-completion and wave planner** (F23, F24) | 15, 06, 01, 12 | Declared old target (package, module or symbol); remaining uses via the attribution query; separate "maybe" bucket; ratchet that only shrinks; agent done-gate; phase 2 waves with cycles collapsed and blocking-edge citations. |
| 8 | **Save-time structural delta and breaking-change lens** (F02) | 01, 05, 12 | F01 run on a per-file before/after snapshot; at most ~200 tokens; silent on comment-only edits; "catching up" state; flags guard and sanitiser removal. |
| 9 | **Dead-code court** (F08) | 06, 01, 12 | Three-state verdict; shared doubt taxonomy; string-literal index over config globs; test-only references reported separately; degrades to UNKNOWN when stale, skipped or unmeasured. |
| 10 | **Context pack and ticket search, placement as phase 2** (F04, F05) | 05, 01, 08 | ≤10 hits in <2 s, each with a "why", locations only, weak match labelled "name-only"; `cpg similar` structure-only in phase 2. |
| 11 | **Request trace, flow diagrams, shared package-map renderer** (F16, F17, F14) | 08, 04, 02 | Entry-point picker, next/back hops, visible "trace stops here" steps, deterministic Mermaid, one renderer for tour and boundary view. |
| 12 | **Incident triage** (F40, N112, F22 slice) | 11 | `cpg trace`, deployed-SHA freshness gate, exposure as lower bound, HOT hops, dependency drift, `--brief`, `cpg delta`. |
| 13 | **Ranked structural debt queue with priced cuts and chokepoints** (F12, F15, F13) | 02, 09, 15 | SCC cuts ranked by cycles removed per cost, certain and uncertain tiers; composite shown with components and printed weights; data-only `cpg seams`. |
| 14 | **Security and data-handling spine** (F34, F36, N142, F35, F37) | 03, 14, 11 | Phased: missing-guard queries and degraded value provenance now; inventory next; taint lens and register after interprocedural flow, each stating its analysis tier. |
| 15 | **Safe test selection with doubt ledger, gated by backtest and fixture modelling** (F30, N101, N102, F31) | 10 | Test files indexed; fixture and patch edges; explain-only first release; fallback to run-everything; backtest gate. |
| 16 | **Structural trend ledger and refactor contracts as a metric-row sink** (F21) | 09, 13 | Append-only content-addressed rows with definition and extractor versions and coverage; `cpg trend`; contracts with moved/regressed/eroding/cannot-judge. |

**Cut or deferred:** F22 time machine (cut as specified; slices folded into `cpg delta`, F40, F21, F27); F18 fog-of-war mentor (cut: per-user visit tracking is personal data and no persona funded it); F25 what-if (deferred); F26 behavioural twin and F38 adversarial agents (deferred); F39 signing and deploy gates (deferred; snapshot kernel kept); F20 review agent (deferred until F19 meets its false-alarm bar); F06 (became the shared envelope); F03 (folded into `impact_of`); F13 drag UI deferred; F14 wiki parsing cut; F28, F29, F31 briefs, F32, F33, N081, N141 deferred.

**Tensions the moderator recorded:** foundation versus visible value; conservative honesty versus usefulness on Python repos where method calls are unresolved; data-flow ambition versus what exists; bounded agent output versus complete audit output (resolved: bounded in MCP, complete in reports); one engine versus many features; edit-time versus CI-time users; heuristic answers versus a zero-false-positive bar; single-persona features with high stakes.

---

# Round 4: Consensus

All fifteen personas endorsed the ranking ("I can live with this ranking" or "I endorse"), each attaching amendments. Where amendments conflicted they were recorded as scheduling or phasing requests rather than reorderings.

## Endorsements and objections

| Persona | Verdict | Objections and amendments |
|---|---|---|
| 01 Coding agent | Endorses | Entry 4 should ship right after the envelope slice of entry 1 without waiting for 2, 3 or 6; entry 8 follows. State a hard envelope budget (~120 tokens) with the exact gap count always present. The agent done-gate is green only when `wait_for_ready` confirms the last write and remaining plus maybe equal 0 or are acknowledged. |
| 02 Software architect | Endorses | Ship entry 2 thin with entry 3 (phase 1 ids, baseline, exit codes; phase 2 suppressions; phase 3 N131). A new gap that makes a decided rule undecidable is "newly undecidable" with exit 3, never a pass. Ship entry 1 in two cuts, with "unclassified" as the catch-all. |
| 03 Security reviewer | Endorses | Mandatory analysis-tier statement and "cleared entry points listed" in F34 and F36 output; reserve security rule kinds in entry 3 returning cannot-judge. Full gap record schema and declared-scope section from day one. Security suppressions must expire. |
| 04 Documentation specialist | Endorses | Ship the surface manifest and diff first and independently. Flow diagrams need humanised, stable step names with a repo-checked override map keyed by SYMBOL. Every gap kind gets a reader-facing sentence. |
| 05 Feature developer | Endorses | Ship ids thin with the first rule release; first rule release has three kinds only. Let `impact_of` ship after the minimal envelope. Keep ranking extras out of F04 until the 5-ticket evaluation passes. |
| 06 Refactoring engineer | Endorses | "Certainly dead" ships only after a recall measurement exists; ship the string-literal index in release one. Build the consumer-attribution query first; manifest and usage table are views of it. `cpg seams` should cluster on shared globals and member read/write sets. Internal-symbol moves are a first-class migration case; a leftover re-export shim counts as a remaining route. |
| 07 PR reviewer | Endorses | Entry 5 should be a soft dependency of entry 6. Shadow mode on at least 10 merged PRs before default-on; zero false alarms; disable per line kind. PR-level roll-up first, per-symbol receipts behind "plus K more". |
| 08 New hire | Endorses | Let the trace ship right after entry 1, with no dependency on claims. Every "why" and gap reason in plain language. Keep entry 16 last and thin. |
| 09 Tech lead | Endorses | Trend row schema ships with entry 6; `cpg trend --since` with the first three metrics (cycles, per-package fan-in, coverage). Composite shown only beside components and printed weights. |
| 10 Test engineer | Endorses | The N101 backtest is the only gate to enabling skips; 30% is a reported figure, never a pass condition; report the fallback rate. Entry 9 and entry 15 read one shared test-reach query. Add "unresolved patch target or fixture indirection" to the gap taxonomy. |
| 11 Incident responder | Endorses | Deployed-SHA freshness check and fail-fast on a missing store is the first slice of entry 12. Build and retain a store per deploy tag (last 10). The exact gap count is never sampled. |
| 12 Library maintainer | Endorses | Surface manifest and diff ship early on their own. Every surface and usage output states "in-repo consumers only; external consumers not visible"; zero in-repo users reads "no in-repo users", never "unused". "Id migrated" mapping required for public moves. |
| 13 CI pipeline | Endorses | First release of entry 2 must include ids, baseline, exit codes and the shuffled double-build hash check. "Could not compare, warming" exits 3 (warn-only configurable); no blocking cold run on the PR path. Coverage and skipped-share thresholds are ratchets against a stored baseline. |
| 14 Compliance auditor | Endorses | Phased taxonomy is acceptable if every output states which gap kinds the detector covers. Audit artifacts embed the full gap list or a content-hash reference; samples labelled "sample of N". Fund an early thin F34 plus N142 slice. Each trend row and release snapshot carries graph hash, tool and extractor versions, gap count and analysis tier. |
| 15 Migration engineer | Endorses | Entry 7 depends only on 1, 2, 3 and the entry 5 attribution query; it must not wait for the store. Ship the attribution query before the manifest. |

## Closing statements

- **01:** The envelope separating "none found" from "could not follow" is what lets me trust any other answer; I fund the features I call inside my edit loop.
- **02:** Honest gap accounting, stable ids and a declarative rule engine with tri-state verdicts are all near the top.
- **03:** Putting the gap ledger first is what I most wanted; phasing is acceptable if every output states its analysis tier and never shows green on code it cannot judge.
- **04:** Documentation I can trust has to say what the tool could not see and regenerate the same way every time.
- **05:** The shared envelope is what lets me trust `impact_of` and the delta; do not hold them hostage to the full foundation taxonomy.
- **06:** Gap ledger first and stable ids second is what makes a "dead" or "no callers left" claim trustworthy.
- **07:** The PR delta gate reaches reviewers who run nothing; it must pass shadow mode with zero false alarms before default-on.
- **08:** A newcomer cannot tell a missing result from a graph that could not follow the call; honest gaps make the tour and trace trustworthy.
- **09:** The honesty envelope, stable ids and the commit-keyed store make every number I put in a planning document defensible.
- **10:** A test-selection tool that skips a failing test once will never be trusted again; the first release is explain-only.
- **11:** The envelope lets me trust a blast radius at the pager; the per-tag store and `cpg ready` let me use anything during an incident.
- **12:** The manifest and surface diff must not be gated on later infrastructure, and every output must say it sees only in-repo consumers.
- **13:** The top six entries are the contract I need; determinism proof and the exit-code contract must ship in entry 2's first release.
- **14:** The gap ledger lets me sign my name to a report; declared coverage limits must ship from day one.
- **15:** The honesty foundation first, with the migration ledger and its "maybe" bucket as a funded entry.

## Final Round 4 allocations (each persona's 100 points over entries 1 to 16)

| Persona | #1 | #2 | #3 | #4 | #5 | #6 | #7 | #8 | #9 | #10 | #11 | #12 | #13 | #14 | #15 | #16 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 01 | 18 | 5 | 7 | 18 | 5 | 3 | 9 | 12 | 6 | 8 | 1 | 1 | 1 | 1 | 3 | 2 |
| 02 | 22 | 10 | 22 | 8 | 6 | 6 | 4 | 2 | 3 | 2 | 5 | 1 | 7 | 1 | 0 | 1 |
| 03 | 25 | 13 | 11 | 6 | 4 | 5 | 3 | 4 | 4 | 1 | 1 | 2 | 3 | 16 | 1 | 1 |
| 04 | 16 | 10 | 6 | 6 | 22 | 6 | 3 | 4 | 5 | 4 | 12 | 1 | 1 | 1 | 1 | 2 |
| 05 | 22 | 9 | 10 | 17 | 5 | 4 | 3 | 10 | 5 | 8 | 2 | 1 | 2 | 0 | 1 | 1 |
| 06 | 22 | 10 | 8 | 10 | 14 | 4 | 10 | 4 | 12 | 0 | 0 | 0 | 6 | 0 | 0 | 0 |
| 07 | 20 | 13 | 12 | 16 | 6 | 20 | 2 | 2 | 3 | 1 | 0 | 1 | 2 | 0 | 1 | 1 |
| 08 | 24 | 8 | 8 | 10 | 5 | 5 | 3 | 4 | 3 | 13 | 12 | 1 | 2 | 1 | 0 | 1 |
| 09 | 18 | 14 | 10 | 4 | 4 | 12 | 3 | 2 | 5 | 2 | 2 | 1 | 12 | 2 | 1 | 8 |
| 10 | 22 | 13 | 9 | 7 | 5 | 10 | 3 | 3 | 4 | 2 | 1 | 2 | 2 | 2 | 13 | 2 |
| 11 | 24 | 8 | 6 | 16 | 4 | 13 | 2 | 3 | 3 | 3 | 2 | 10 | 2 | 2 | 1 | 1 |
| 12 | 22 | 10 | 10 | 12 | 22 | 5 | 6 | 4 | 6 | 1 | 0 | 0 | 1 | 0 | 0 | 1 |
| 13 | 18 | 24 | 18 | 4 | 4 | 16 | 4 | 1 | 2 | 1 | 1 | 1 | 2 | 1 | 1 | 2 |
| 14 | 24 | 14 | 10 | 4 | 4 | 8 | 3 | 1 | 4 | 1 | 2 | 2 | 1 | 17 | 1 | 4 |
| 15 | 16 | 7 | 9 | 9 | 13 | 4 | 22 | 2 | 3 | 1 | 1 | 1 | 6 | 1 | 3 | 2 |

Entry names for the columns: 1 gap ledger and envelope; 2 fingerprint ids and determinism; 3 rule engine; 4 blast-radius receipt; 5 surface manifest and usage ledger; 6 PR delta gate and store; 7 migration ledger; 8 save-time delta; 9 dead-code court; 10 context pack and placement; 11 trace, flow diagrams and renderer; 12 incident triage; 13 debt queue, cuts, seams; 14 security spine; 15 safe test selection; 16 trend ledger.

## Final tally

| Rank | Moderator entry | Points | Backers |
|---|---|---|---|
| 1 | #1 Gap ledger, coverage scorecard and shared result envelope | 313 | 15 of 15 |
| 2 | #2 Fingerprint ids, baseline, suppressions, determinism contract | 168 | 15 of 15 |
| 3 | #3 Architecture-as-tests rule engine | 156 | 15 of 15 |
| 4 | #4 Blast-radius receipt with plan-check mode | 147 | 15 of 15 |
| 5 | #5 Public API surface manifest and consumer usage ledger | 123 | 15 of 15 |
| 6 | #6 Structural PR delta gate on a commit-keyed store | 121 | 15 of 15 |
| 7 | #7 Migration ledger, ratchet, agent proof-of-completion, wave planner | 80 | 15 of 15 |
| 8 | #9 Dead-code court | 68 | 15 of 15 |
| 9 | #8 Save-time structural delta | 58 | 15 of 15 |
| 10 | #13 Ranked structural debt queue, priced cuts, chokepoints | 50 | 15 of 15 |
| 11 | #10 Context pack and ticket search, placement phase 2 | 48 | 14 |
| 12 | #14 Security and data-handling spine | 45 | 11 |
| 13 | #11 Trace, flow diagrams, shared package-map renderer | 42 | 12 |
| 14 | #16 Trend ledger and refactor contracts | 29 | 14 |
| 15 | #15 Safe test selection, backtest and fixture modelling | 27 | 11 |
| 16 | #12 Incident triage | 25 | 13 |

Two reorderings relative to the moderator's numbering: the dead-code court (draft #9) outranked the save-time delta (draft #8), and the debt queue (#13) rose above the context pack (#10), the security spine (#14), the trace (#11), and the others behind it.

## Where consensus is firm and where it is not

**Firm (all 15 personas funded, with identical acceptance tests):**
- A gap ledger and a single result envelope, with three result states and an always-present exact gap count.
- Stable structural fingerprint ids and the 0/1/2/3 exit-code contract.
- A declarative rule engine with tri-state verdicts.
- A bounded, ranked blast-radius receipt.

**Open scheduling disputes carried forward (not ranking disputes):**
- First-release scope of entry 1: a scoped gaps line on F01 and F19 only (07), versus the full record schema and declared-scope section from day one (03, 14). Settled in the closing round as: full schema and "unclassified" from day one, only a few detectors at first.
- Manifest versus attribution query first inside entry 5 (04, 12 want the manifest; 06, 15 want the attribution query).
- Whether entry 7 and entry 4 may ship before the commit-keyed store and the rule engine (01, 05, 15 say yes).
- Whether F31's test-reach numbers should ship before F30 (05).
- Whether the 30% selected-fraction target is achievable under conservative inclusion (05, 09, 11 doubt it); 10 made it a reported figure, not a gate.
- Whether the F14 boundary SVG and CI staleness check are funded at all (02 wants it; 05, 13 say claims suffice).
- How "could reach X" likelihood is ranked inside the gap ledger (unspecified).
- Per-deploy-tag store retention (11 proposed the last 10; not otherwise specified).
