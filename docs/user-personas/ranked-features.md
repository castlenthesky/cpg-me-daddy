# Ranked features from the persona debate

**Status:** Draft from a persona debate, 2026-12-06; for owner review, not a decision.

This document records what fifteen personas (the files in this directory) agreed `cpg` should build, in what order, and how each feature must behave to be trusted. It is written so that each feature section can be lifted into user requirements and acceptance criteria. Nothing here changes `docs/outline/`; section 7 lists where the ranking agrees with `13-analysis-roadmap.md` and where it departs from it.

## 1. Method

- **Participants.** The fifteen personas in this directory: 01 Coding agent, 02 Software architect, 03 Security reviewer, 04 Documentation specialist, 05 Feature developer, 06 Refactoring engineer, 07 PR reviewer, 08 New hire, 09 Tech lead, 10 Test engineer, 11 Incident responder, 12 Library maintainer, 13 CI pipeline (non-human), 14 Compliance auditor, 15 Migration engineer. Each was played by a model armed with that persona's prompt.
- **Round 1, brainstorm.** Each persona proposed applications of a live code property graph in a coding and IDE setting. The ideas were merged into a catalog (F01-F40, plus N-numbered additions such as N021 boundary claims and N131 determinism self-check).
- **Round 2, positions.** Each persona spent 100 points across the catalog and wrote, for each funded feature, why it matters, how it should work, its must-haves, an acceptance test, and the feature it thought most overrated.
- **Round 3, debate.** Each persona challenged others' allocations, defended its own, conceded points, formed alliances, proposed amendments, and re-spent its 100 points.
- **Round 4, consensus.** A moderator merged the catalog into 16 entries and drafted a ranking. Each persona endorsed or rejected the draft, raised objections with amendments, contributed acceptance criteria, and spent 100 points across the 16 entries. All 15 endorsed.
- **Final ranking.** The Round 4 point tally. Where it differs from the moderator's draft order, the table says so.

Persona quotes below are paraphrased closely from the debate record; they are the personas' words, not product commitments.

## 2. The ranking

| Rank | Feature | Points | Backers | Champions | Horizon | Roadmap dependency |
|---|---|---|---|---|---|---|
| 1 | Gap ledger, coverage scorecard and shared result envelope | 313 | 15 | 03, 14, 10, 11, 01, 15, 13 | Now (cut 1), Next (cut 2) | Extends A1 resolution health, A2 `unresolved-import`, A9 envelope; shrinks as A6 lands |
| 2 | Structural fingerprint ids, baseline, reasoned suppressions, determinism contract | 168 | 15 | 13, 09, 07, 02, 14, 15 | Now | A2 (`cpg analyze`); not in the roadmap |
| 3 | Architecture-as-tests: rule engine with tri-state verdicts and boundary claims | 156 | 15 | 02, 13, 12, 09, 07 | Now (structural kinds), Later (security kinds) | A1, A2, A3; A8's open layer-rule question; A11 for security kinds |
| 4 | Blast-radius receipt (`impact_of`) with plan-check mode | 147 | 15 | 01, 05, 07, 11 | Now (thin), Next (full) | A7 (change impact), A9; recall follows A6 |
| 5 | Public API surface manifest and consumer usage ledger | 123 | 15 | 12, 04, 06, 15 | Now (manifest), Next (consumer matrix) | A1, A3 (TS/JS consumers), A6 (method calls), A7 (exported surfaces) |
| 6 | Structural PR delta gate on a versioned, commit-keyed graph store | 121 | 15 | 07, 13, 10, 11 | Next | A4, A5; new store-artifact infrastructure |
| 7 | Declared migration ledger with ratchet, agent done-gate, wave planner | 80 | 15 | 15, 06, 01, 12 | Next | A6 (untyped receivers into external libraries), A9 |
| 8 | Dead-code court: three-state verdicts with evidence and doubt | 68 | 15 | 06, 01, 12 | Now (UNKNOWN by default), Next (certain verdicts) | A7, gated on A6 recall |
| 9 | Save-time structural delta and breaking-change lens | 58 | 15 | 01, 05, 12 | Next | A5, A9 |
| 10 | Ranked structural debt queue with priced cuts and chokepoints | 50 | 15 | 02, 09, 15 | Next | A2 (cycles, hubs), A8 (betweenness, communities) |
| 11 | Task-scoped context pack and ticket-to-entry-point search | 48 | 14 | 05, 01, 08 | Next | A7 (entry points), A9; A8 optional |
| 12 | Security and data-handling spine | 45 | 11 | 03, 14, 11 | Next (phase 1), Later (taint, register) | A10 (dominators, REACHING_DEF), A11 |
| 13 | Follow-the-request trace, narrative diagrams, shared package-map renderer | 42 | 12 | 08, 04, 02 | Now (trace), Next (tour, renderer) | A1, A8 (communities), A10 (order) |
| 14 | Structural trend ledger and refactor contracts | 29 | 14 | 09, 13 | Later | Feature 6's store; not in the roadmap |
| 15 | Safe test selection with a doubt ledger | 27 | 11 | 10 | Later | Test indexing (not in the roadmap), A6 |
| 16 | Incident triage: paste-a-trace with exposure and deploy heat | 25 | 13 | 11 | Next | A4, feature 6's per-deploy store |

**Where the tally differs from the moderator's draft.** The top seven match the draft. Below that the tally reorders: dead-code court (draft 9) passes the save-time delta (draft 8); the debt queue rises from draft 13 to 10; the context pack falls from 10 to 11; the security spine rises from 14 to 12; trace and tour fall from 11 to 13; the trend ledger rises from 16 to 14; incident triage falls from 12 to 16. Points below rank 7 are close (68 down to 25), so these positions are soft. Draft rank 6 (the PR gate) held its place even though it was seventh in the Round 3 tally: the room accepted that its store is infrastructure for features 14, 15 and 16.

**Horizon key.** *Now*: buildable on today's graph (cross-file CALLS, IMPORTS and INHERITS_FROM through SYMBOL identity; call resolution status with reasons; `cpg analyze` with seven rules in text, JSON and SARIF; FalkorDB and `cpg query`; the twelve-tool MCP server with its envelope; the Python statement tier). *Next*: needs a roadmap milestone still in progress (mainly A6 method-call recall, A7, A8) or new infrastructure. *Later*: needs A11 interprocedural flow, test indexing, or months of accumulated data.

---

## 3. Features in rank order

Requirements are numbered `R<rank>.<n>` and acceptance criteria `AC<rank>.<n>` so they can be traced. "Gap" means a COVERAGE_GAP record as defined in feature 1. "Envelope" means feature 1's result envelope.

### 3.1 Gap ledger, coverage scorecard and shared result envelope

*Merged from F07 (gap ledger), N022 (per-package coverage scorecard) and F06 (the citation, freshness and completeness contract of ask-the-codebase). 313 points, 15 backers.*

**Problem / user need.**
Every persona said the same thing in its own words: a result that is silently incomplete is worse than no result, because people act on it.
- 01 Coding agent: "A silently incomplete answer is worse than none because I will act on it." It wants '12 callers' to read '12 callers, 3 more may reach'.
- 03 Security reviewer: silence at dynamic dispatch, getattr, decorators or framework routes "turns 'no findings' into false assurance".
- 14 Compliance auditor: "Silent omission is my deal-breaker. An audit answer that leaves out a path is a compliance failure."
- 11 Incident responder: "A wrong 'nothing else calls this' sends me to the wrong rollback."
- 10 Test engineer: safe test selection "is exactly the quality of unresolved-edge accounting".
- 08 New hire: a trace that silently stops "is worse for a newcomer than for an expert, because I cannot tell".
- 05, 06, 12 and 15 each named a missed caller or consumer reported as complete as the event that would end their use of the tool.

**Description.**
Every hop the graph cannot follow becomes a first-class, queryable record. Every answer carries one shared envelope that states how fresh the graph is, which gaps could change the answer, and whether the answer is complete. Every answer is in one of three states, worded the same everywhere. A per-package resolution-coverage figure tells users and other features which regions of the graph to trust.

**How it functions.**
- *Gap records.* Each unresolved hop is a COVERAGE_GAP record with: file:line; a kind from a fixed taxonomy; a one-sentence reason a non-engineer can read; an owner hint from CODEOWNERS where present; a stable id (feature 2); and links to the symbols whose reverse reach it truncates. The taxonomy: dynamic dispatch; getattr or eval; dynamic import; decorator- or framework-registered route or dispatch (Celery, queue consumers); untyped receiver or callback; string-based import or patch target; unresolved patch target or fixture indirection (added by 10); raw SQL string; cross-service HTTP; skipped or unparseable file; stale-index region; and *unclassified unresolved* for anything the detector cannot classify, so that nothing is ever recorded as nothing.
- *Envelope.* Every MCP tool result and every CLI JSON output carries `freshness {graph_as_of, indexed_commit, files_pending, includes_last_write}`, `gaps {count, sample, query}`, `truncated {omitted_count, hint}`, `citations` (node or edge, file:line) and `state`. The gaps field is always present and reads 0 when nothing applies. It extends the MCP envelope that exists today (status, partial, stale_nodes, truncated, cursor, not_ready) rather than replacing it.
- *Three states.* FOUND; NONE FOUND (complete within scope); COULD NOT FOLLOW (N gaps attached). When gaps are in scope, counts are lower bounds: "at least 7, +2 possible".
- *Scoping.* Only gaps that could reach the target are attached: an unresolved call whose method name, receiver or import history could plausibly reach it. A `could reach X` filter exposes this. How likelihood is ranked is open (section 3.1, disputes).
- *Bounded versus complete.* MCP answers sample up to about 5 records inside a hard envelope budget of about 120 tokens; the sample is cut first when over budget; the exact count is never sampled. Reports, exports and the stored ledger carry the full list and the exact count.
- *Surfaces.* `cpg gaps [--symbol|--file|--kind|--package|--near]`, a gaps answer over MCP (see section 7 on the twelve-tool cap), `cpg doctor --coverage` for per-package recall (resolved / (resolved + unresolved)) and top unresolved reasons, and a "What this does not cover" section in every report, even when empty, listing declared out-of-scope languages, services and file types (SQL, Go, other repositories).
- *Latency.* The ledger updates with the incremental refresh, inside the 2 s save budget.
- *Rollout in two cuts* (02, 07, accepted by 03 and 14 on conditions). Cut 1: the envelope, the three states, the always-present gaps field, the full record schema, the *unclassified unresolved* catch-all, detectors for the cheapest kinds (getattr/eval, dynamic import, decorator-registered route, skipped file, untyped receiver, stale region), the scoped gaps line on features 4 and 6, and the declared-scope section. Cut 2: the rest of the detectors, CODEOWNERS hints, `cpg gaps` filters, coverage thresholds in CI.

**User requirements.**
- R1.1 The system shall attach a gaps field to every MCP result and every CLI JSON output, with an explicit count of 0 when no gap applies.
- R1.2 The system shall label every result FOUND, NONE FOUND or COULD NOT FOLLOW, and shall never return NONE FOUND while a gap in scope could change the answer.
- R1.3 The system shall record every unresolved hop as a gap with file:line, a kind from the fixed taxonomy, a plain-language reason, and a stable id; a construct the detector cannot classify shall be recorded as *unclassified unresolved*.
- R1.4 The system shall print, in every output, which gap kinds its detectors currently cover, and shall list anything outside that set under *unclassified unresolved* or "What this does not cover".
- R1.5 The system shall report counts as lower bounds ("at least N, +M possible") whenever gaps are in scope, and shall never fold unresolved sites into a resolved, migrated, safe or zero count.
- R1.6 The system shall attach only gaps that could reach the query's target, and shall always print the exact in-scope gap count even when the listed records are sampled.
- R1.7 The system shall keep the MCP envelope within about 120 tokens, cutting the gap sample before the count, freshness or state.
- R1.8 The system shall embed the full gap list, or a content-hash reference to the stored ledger, plus the exact count, in every report, export or register; a sampled list shall appear only when labelled "sample of N".
- R1.9 The system shall report per-package resolution recall through `cpg doctor --coverage`; other features shall read it to degrade to UNKNOWN or to fall back.
- R1.10 The system shall never count a name-only match as resolution.

**Acceptance criteria.**
- AC1.1 Given a fixture where the only caller of a function reaches it through `getattr(mod, name)()`, when `callers_of` runs over MCP, then it returns zero resolved callers, state COULD NOT FOLLOW, a gaps count of 1 with file:line and kind dynamic dispatch, and the whole envelope fits in 150 tokens. (01, 02, 05, 12, 15)
- AC1.2 Given a fixture with planted seams (getattr dispatch, registry decorator, importlib with a variable, callback dict, fixture indirection, a syntax-error file, a raw SQL string, an outbound HTTP call), when `cpg gaps` runs, then every seam appears at its correct file:line and kind, each is attached to the reverse-reach result it truncates, and the exact count is printed even when the MCP answer shows only 5 samples. (14, 10)
- AC1.3 Given a repository with one unparseable file and one construct no detector classifies, when `cpg gaps` and an MCP query run, then the file is listed as *skipped or unparseable file* and the construct as *unclassified unresolved*; neither is omitted. (03)
- AC1.4 Given a query with no gaps in scope, when it runs, then the output prints "no gaps affect this answer" and the gaps field reads 0. (11, 15)
- AC1.5 Given an entry point that reaches a function only through a Celery task dispatch, when the entry-point query runs, then the resolved entry points are listed, a gap line names the dispatch site with file:line, and the count reads "at least N". (11)
- AC1.6 Given a report on a package with a getattr seam and a skipped file, when a non-engineer reads it without help, then every gap has a one-sentence plain-language reason and the "What this does not cover" section is present, also when empty. (04, 08)
- AC1.7 Given a dynamic `import()` that could bridge two layers, when a layer rule runs, then its verdict is cannot-judge citing that import; when the import is made static, the verdict flips to fail with the full path and the gap disappears. (02)
- AC1.8 Given a CI configuration with a coverage ratchet, when per-package recall drops below the stored baseline by more than the configured tolerance, then `cpg doctor --coverage` exits 3 and names the package; an unchanged low value does not fail. (13)

**Dependencies.**
- *Exists today:* the five-value resolution status with a reason on every CALL; unresolved-import findings in `cpg analyze`; ERROR FILEs for files the code tier could not extract; stale-node tracking and the `partial`, `stale_nodes` and `not_ready` fields in the MCP envelope; `wait_for_ready` with disk-hash freshness; `cpg doctor`.
- *Missing:* the COVERAGE_GAP record and its kind detectors; scoping of gaps to a query; the three-state wording; `includes_last_write`; per-package recall output; the declared-scope section; stable gap ids (feature 2).
- *Roadmap:* builds on A1 (resolution health), A2, A9. A6 shrinks the largest gap class (untyped receivers) but is not a prerequisite.

**Open disputes / dissent.**
- How "could reach X" likelihood is ranked (receiver name, import history) is not specified (15).
- 07 wanted only a scoped gaps line first; 03 and 14 required the full record schema and declared-scope section from day one. Settled as the two cuts above, on 14's condition that every output names the kinds it covers.
- 13: coverage and skipped-file thresholds must be ratchets against a stored baseline, not absolute floors, or old debt fails every build. Accepted in AC1.8; an absolute floor stays optional.

---

### 3.2 Structural fingerprint ids, baseline, reasoned suppressions and the determinism contract

*Merged from F09 and N131. 168 points, 15 backers.*

**Problem / user need.**
- 13 CI pipeline: "If a finding's id churns when a function moves ten lines, I cannot baseline, so I either fail on old debt or get switched off."
- 07 PR reviewer: "A bot that flags 600 old problems on every PR is exactly the noise I refuse to read."
- 15 Migration engineer: a ratchet that churns whenever code moves "is useless during a months-long migration".
- 14 Compliance auditor: "In an audit, a suppression is evidence and must be listed."
- 09 Tech lead: ids must survive moves "or the trend shows churn instead of change".
- 02, 05, 08, 11 and 12 agreed it is required but called it plumbing with no user value on its own, to be shipped thin with its first consumer.

**Description.**
Every finding, gap, usage row and manifest entry gets an id derived from structure, not location. A baseline lets a gate fail only on new findings. Suppressions are reasoned, owned, dated and visible. A fixed exit-code contract separates "new findings" from "the tool could not verify the graph". A self-check proves the output is deterministic.

**How it functions.**
- *Id.* `hash(rule, SYMBOL identity of the offender, canonical shape)`. A cycle's shape is its sorted member SYMBOLs; a path's is its ordered SYMBOL chain; a guard or taint finding's is (source, sink, ordered chain). File path and line never enter the id.
- *Baseline.* `cpg analyze --baseline .cpg/baseline.json` fails only on ids absent from the baseline; `--write-baseline` regenerates it. The file is sorted, minimal and diffable, and only shrinks unless explicitly reset. Stale entries (finding no longer exists) are reported.
- *Change, not churn.* A cycle or path that gains or loses a member is reported as "changed" with its old id and the delta. A mappable identity change emits an "id migrated" note; an ambiguous one emits "possible match" and never decides silently.
- *Suppressions.* Keyed by fingerprint; each needs a reason, an owner and a date, with optional expiry. Security-severity suppressions must expire (03). A suppression with no reason, or expired, fails the run; unused ones are reported as stale. Every report prints a "suppressed findings" section; suppressions added or changed in a PR appear as one visible line in the PR summary.
- *Exit codes,* shared by features 3, 6, 7, 15: 0 clean, 1 new findings, 2 usage or config error, 3 graph unverifiable or incomplete. Exit 3 is also stated in the report text (14).
- *SARIF.* `partialFingerprints` carries the id.
- *Determinism self-check* (`cpg ci`): builds, rebuilds with a shuffled ingestion order, compares canonical order-independent graph and findings hashes, and emits per-phase timing (parse, resolve, analyze, serialise) as JSON. Distinct exit codes for a hash mismatch (printing the first differing record) and a blown `--budget`. One canonical serialisation is shared with features 6 and 14 and the release-snapshot kernel.
- *Phasing* (13's floor, 02's and 05's ceiling): phase 1 is the id hash, baseline, exit-code contract and the shuffled-order hash check, shipped with feature 3's first rules. Phase 2 adds suppression expiry, id-migrated notes and possible-match. Exception: id-migrated mapping is required in phase 1 for moves of public symbols, because feature 5's surface diff reuses it (12).

**User requirements.**
- R2.1 The system shall derive every finding id from the rule, the SYMBOL identity of the offender and the canonical shape, never from file path or line.
- R2.2 The system shall fail a baselined run only on finding ids absent from the baseline, and shall report baseline entries whose finding no longer exists as stale.
- R2.3 The system shall produce byte-identical findings, in identical order, for the same commit across runs, machines and ingestion orders.
- R2.4 The system shall exit 0 when clean, 1 on new findings, 2 on usage or configuration errors, and 3 when the graph is unverifiable or incomplete, and shall state the exit-3 reason in the report text.
- R2.5 The system shall report a cycle or path whose membership changed as "changed" with its old id and the added or removed members, never as one fixed plus one new.
- R2.6 The system shall reject a suppression without a reason, owner and date; shall fail the run on an expired suppression; shall require expiry on security-severity suppressions; and shall list all suppressions in a "suppressed findings" section of every report.
- R2.7 The system shall emit the id in SARIF `partialFingerprints`.
- R2.8 The system shall provide a self-check that rebuilds in shuffled order, compares canonical hashes, prints per-phase timings, and exits with a distinct code on mismatch (printing the first differing record) or on exceeding a stated time budget.
- R2.9 The system shall extend the same ids to gap records, usage-ledger rows and surface-manifest entries.

**Acceptance criteria.**
- AC2.1 Given a fixture with 600 seeded violations, when analysis runs twice on one commit, once with shuffled ingestion order, then findings, ids, order and exit code are byte-identical. (13, 14, 02)
- AC2.2 Given a written baseline, when a flagged function moves 10 lines, its file moves to another directory, or its file is split, then `cpg analyze --baseline` exits 0 with zero id changes. (13, 09, 02)
- AC2.3 Given a baseline, when one new import cycle is added on a branch, then the run exits 1 with exactly one new finding whose SARIF carries a fingerprint, and the id is unchanged after a force-push rebase. (13)
- AC2.4 Given an existing cycle, when a PR adds one member to it, then the report shows that cycle as changed, in one line, naming the new member. (07)
- AC2.5 Given a baseline with one suppressed security finding, when the suppression has no reason or has expired, then `cpg analyze` exits non-zero and names the fingerprint; when the flagged function moves to another file, the fingerprint and the suppression still apply. (03, 14)
- AC2.6 Given a baseline with 40 exempted uses, when 10 of those modules move to a new directory and one file is split, then zero new violations are reported; when one new use is added, exactly one is reported. (15)
- AC2.7 Given an injected order-dependent resolution bug, when `cpg ci` runs with two shuffle seeds, then it exits with the mismatch code and prints the first differing record. (13)

**Dependencies.**
- *Exists today:* `cpg analyze` with text, JSON and SARIF output; SYMBOL identity nodes; seven finding rules.
- *Missing:* the id scheme, baseline, suppressions, canonical serialisation, `cpg ci`.
- *Conflict to resolve:* today `cpg analyze` exits 3 when a finding is a warning or an error (decision 157a), and `cpg doctor` exits 3 on a failing check. The proposed contract gives "new findings" exit 1 and reserves 3 for an unverifiable graph. Adopting it needs an owner decision and a migration note for anyone already scripting against exit 3.
- *Roadmap:* not present in `13-analysis-roadmap.md`. Sits on A2.

**Open disputes / dissent.**
- Funding and timing: 13 treats determinism and exit codes as non-deferrable; 05, 08, 11 and 12 want ids plus baseline only, with the rest when a second consumer needs it. The phasing above is the compromise; 02 still prices phase 1 at 6-8 points.
- Whether id-migrated is optional (draft) or required for public-symbol moves (12). This document follows 12.

---

### 3.3 Architecture-as-tests: declarative rule engine with tri-state verdicts and boundary claims

*Merged from F10, N021 and the claim part of F14. 156 points, 15 backers.*

**Problem / user need.**
- 02 Software architect: "Boundaries only hold if they are written once and enforced. Today layering lives on whiteboards and has drifted for a year."
- 07 PR reviewer: the "small helper import" that creates a cycle or crosses a layer "is something I cannot see in a diff".
- 12 Library maintainer: "I suspect consumers import internals I never meant to expose. I want it as a list per consumer team and then as a CI gate."
- 13 CI pipeline: "This is the actual reason I exist: engineers want the agreed architecture enforced mechanically."
- 14 Compliance auditor asked that the same claim engine carry compliance claims ("email never reaches a log").

**Description.**
A schema-validated rules file in the repository declares structural rules. Each rule compiles to a graph query that must return zero new rows against the baseline. Every verdict is pass, fail or cannot-judge. One-line boundary claims ("billing never calls ledger directly") are evaluated by the same engine.

**How it functions.**
- *Input.* `cpg.rules.yaml` (or a section of the existing config). Each rule has a name, severity, owner and optional path scope. Unknown keys, an invalid scope, or a rule matching zero nodes give exit 2 with a precise message.
- *First release, three kinds* (05): layer deny-list ("`packages/*` must not reach `apps/*`"); internal access ("nothing outside `billing/` touches `billing/internal`", through barrels, re-exports and aliases); no new import cycles (type-only and lazy imports flagged, not counted). Plus the agent-facing check "would this import violate a rule", answered before the import is written.
- *Later kinds:* hub and fan-in thresholds; underscore or private-module access across packages as an out-of-the-box template; frozen internals (any new reach-through fails); declared banned targets (an external package or a named wrapper, used by feature 7). Security kinds ("must pass through guard or sanitiser", "must not reach sink from source") are reserved names from the start and return cannot-judge until the flow tier exists, rather than being absent (03).
- *Evaluation.* Each rule compiles to a query evaluated against feature 2's baseline. In PR mode it evaluates base and head and reports only the difference in violation ids, so a moved violating import does not fail. A rule that was decided on base and becomes cannot-judge on head because of a new gap is reported as *newly undecidable* and exits 3, never pass (02).
- *Output.* Each violation: rule name, owner, the full transitive path with file:line per hop, fingerprint id; groupable per consumer team. Text and SARIF. A pass with gaps in scope reads "pass with N possible gaps". `cpg analyze --explain <rule>` prints the Cypher.
- *Claims.* One-line assertions evaluate to TRUE, DRIFTED or CANNOT-JUDGE, with the first commit where a claim stopped being true. Claims can be bound from author-marked `cpg-claim` blocks in docs, so no natural-language parsing is needed.
- *Metrics.* Per-rule violation and cannot-judge counts are appended to feature 14's rows.
- *Latency.* Seconds in CI off the incremental graph.

**User requirements.**
- R3.1 The system shall read rules from a schema-validated file in the repository, each with a name, severity, owner and optional scope.
- R3.2 The system shall exit 2 with a precise message on an unknown key, an invalid scope, or a rule that matches zero nodes.
- R3.3 The system shall resolve re-exports, barrels and aliases through SYMBOL identity before evaluating any rule.
- R3.4 The system shall return pass, fail or cannot-judge for every rule, shall never return pass or fail when a hop on the deciding path is a gap, and shall word a pass with gaps in scope as "pass with N possible gaps".
- R3.5 The system shall report for every violation the rule name, owner, fingerprint id and the full path with file:line for each hop.
- R3.6 The system shall, in PR mode, fail only on violation ids present on head and absent on base, and shall report a rule that became undecidable on head as "newly undecidable" with exit 3.
- R3.7 The system shall print the query behind any rule on request.
- R3.8 The system shall evaluate one-line claims to TRUE, DRIFTED or CANNOT-JUDGE, naming the first commit at which a drifted claim stopped holding.
- R3.9 The system shall answer, for an agent, whether a proposed import would violate a rule, before the import is written.
- R3.10 The system shall accept the reserved security rule kinds and return cannot-judge for them until the analysis tier they need exists.

**Acceptance criteria.**
- AC3.1 Given the rule "`packages/*` must not reach `apps/*`" and a branch import that reaches `apps/web` only through a barrel two hops away, when `cpg analyze` runs, then it exits 1 with exactly one SARIF result carrying the rule name, owner, the 3-hop path with file:line and a fingerprint; reverting the line goes green. (02, 13)
- AC3.2 Given that violation in the baseline, when the offending file moves to another directory, then the id is unchanged and the run passes. (02, 07)
- AC3.3 Given a rule whose only path crosses a dynamic import, when it is evaluated, then the verdict is cannot-judge with that import's file:line and gap id. (02)
- AC3.4 Given a rules file with a typo that matches no node, when `cpg analyze` runs, then it exits 2 naming the rule. (13)
- AC3.5 Given three planted violations (a direct import of `_internal`, an underscore name through a public barrel, and `from platform._internal import x as y`), when analysis runs, then all three are reported with owner and path, grouped by consumer package; a fourth new violation fails CI on exactly that one. (12)
- AC3.6 Given a decided rule on base, when a PR adds a dynamic import that makes it undecidable, then the run reports "newly undecidable" and exits 3. (02)
- AC3.7 Given the claim "billing never calls ledger directly" and a commit that adds such a call, when claims are evaluated, then the claim reads DRIFTED and names that commit. (02)

**Dependencies.**
- *Exists today:* cross-file IMPORTS and CALLS through SYMBOL identity; ALIAS_OF; the `import-cycle` and `hub` rules; SARIF.
- *Missing:* the rules file and compiler; tri-state verdicts; base-versus-head evaluation; claims; feature 1's gaps; feature 2's ids and baseline.
- *Roadmap:* A8 lists layer rules as open, needing an owner decision because persisted layer rules are a v1 non-goal (`00-charter.md` §6). 13's position: rules are configuration compiled to queries, not graph labels, so they do not persist anything into the graph. That reading needs the owner's confirmation. Security kinds wait for A11.

**Open disputes / dissent.**
- Whether F14's rendered boundary SVG and its CI staleness check are funded. Resolved for this feature: not funded here; the renderer lives in feature 13 (02, 05, 13).
- 03's security rule kinds depend on the taint tier; reserved names are the compromise.
- The charter non-goal question above is unresolved until the owner rules.

---

### 3.4 Blast-radius receipt (`impact_of`) with plan-check mode

*Merged from F01 and F03. 147 points, 15 backers.*

**Problem / user need.**
- 01 Coding agent: "My worst failure is a signature change that compiles, passes the tests I knew about, and breaks a caller three directories away."
- 07 PR reviewer: "The one-line default-argument change that silently affects forty callers is my canonical nightmare."
- 05 Feature developer: "This is the feature I would use dozens of times a day."
- 11 Incident responder: blast radius decides "between rollback, flag and patch".
- 05 and 01 watched agents "confidently edit the wrong sibling implementation or dead code"; the plan-check mode answers that.

**Description.**
A bounded, ranked receipt of everything that depends on a symbol or a change, with resolved and unresolved reach kept apart. A plan mode checks an intended edit before it is written.

**How it functions.**
- *Inputs:* a symbol, a file:line, the working-tree diff (no arguments), a commit, or a base..head range. Diff hunks map to the enclosing METHOD, plus module-level code and decorators.
- *Output:* the envelope plus ranked items (resolved callers, importers, subclasses, aliases) each with file:line, kind and confidence tier, then "N resolved, M unresolved that may also reach". Unresolved sites are listed with file:line and receiver text and never merged into the resolved count. A "plus K more, query: ..." line replaces paging.
- *Size:* a hard cap of about 400 tokens per receipt. For a diff or range, one PR-level summary of at most five lines ranked by surprise comes first, with per-symbol receipts behind a "plus K more" line (07).
- *Ranking:* surprise first (other packages, other layers, tests, callers the diff did not touch), then distance. Optional grouping by entry-point surface (HTTP first, then queue, cron, CLI, test).
- *Freshness:* includes `includes_last_write`. If the graph is behind the caller's last write, it waits briefly, then says it is stale.
- *Classifier:* flags changed defaults and optional arguments ("3 of 40 callers pass this positionally"), using feature 5's "ever passed" data when it exists.
- *Plan mode:* `impact_of(plan=[symbols], entry_point?)` returns callers the plan did not mention, reachability from the entry point ("cannot confirm" when gaps intervene), same-signature siblings the route actually reaches, and feature 8's verdict. It never returns a bare OK and always states what it could not check.
- *Declared-target mode:* answers "is migration X done" through feature 7, so an agent's completion check covers all remaining sites, not one symbol (15).
- *Surfaces:* MCP, `cpg impact`, a VS Code CodeLens ("41 callers, 6 files, 2 other packages"), a PR gutter badge, and a JSON receipt consumed by features 6 and 9.
- *Latency:* under 2 s on a warm graph.
- *Release order:* the first version ships right after feature 1's cut 1 (freshness, gaps count, three states) and does not wait for features 2, 3 or 6 (01, 05).

**User requirements.**
- R4.1 The system shall accept a symbol, a file:line, the working-tree diff, a commit, or a base..head range, and shall map diff hunks to their enclosing symbols, including module-level code and decorators.
- R4.2 The system shall return resolved callers, importers, subclasses and aliases with file:line and kind, reached transitively through SYMBOL identity including aliased imports and re-exports.
- R4.3 The system shall report the unresolved sites that may reach the target as a separate count and list, with file:line and receiver text, and shall never state "no callers" while such sites exist.
- R4.4 The system shall keep each receipt under about 400 tokens and state what was left out with an exact count and a follow-up query.
- R4.5 The system shall rank cross-package, cross-layer, test and untouched-by-diff dependents before same-file ones.
- R4.6 The system shall state whether the graph includes the caller's last write, and shall label the answer stale when it does not.
- R4.7 The system shall, for a diff or range, lead with one PR-level summary of at most five lines.
- R4.8 The system shall, in plan mode, list unmentioned callers, reachability from a named entry point (or "cannot confirm"), reached same-signature siblings and the dead-code verdict, and shall never return a bare OK.
- R4.9 The system shall answer in under 2 s on a warm graph, with the same receipt from MCP, CLI and the editor.

**Acceptance criteria.**
- AC4.1 Given a function with about 40 callers across 6 files (3 through an aliased import, 2 through unresolved `obj.method()`, 1 through getattr), when a required parameter is added and `impact_of` runs with no arguments, then within 2 s the receipt is under 500 tokens, lists every resolved caller or an exact remainder count, includes the aliased callers, ranks the cross-package caller above same-file ones, reports exactly 2 unresolved with file:line plus the getattr site only in the unresolved count, and marks the edit as included. (01, 05)
- AC4.2 Given a PR that changes a default argument on that function, when the receipt is produced, then cross-package callers come first, "2 unresolved that may also reach" is stated with file:line, and the edit is shown as included. (07)
- AC4.3 Given an incident symbol whose only 2 callers are reached through getattr, when `impact_of` runs, then the state is COULD NOT FOLLOW, the unresolved sites are listed apart from the resolved count, and the freshness stamp says whether the graph includes the latest commit. (11)
- AC4.4 Given two same-signature handlers of which only one is reachable from the route, when a plan naming the unreachable copy is checked, then it is flagged and the reached sibling is named with file:line. (01, 05)
- AC4.5 Given a plan that edits a function with 9 callers the plan does not mention, when it is checked, then all 9 are listed, or a ranked top N with an exact count. (01)
- AC4.6 Given a mutant build that drops one caller from the receipt, when the fixture test runs, then it fails. (01)

**Dependencies.**
- *Exists today:* reverse CALLS and IMPORTS; `callers_of`, `importers`, and `path_between` with an impact reach mode over MCP; the envelope's freshness and stale-node fields; `wait_for_ready`.
- *Missing:* diff-to-symbol mapping; surprise ranking; the classifier; plan mode; `includes_last_write`; the CLI verb and CodeLens.
- *Roadmap:* A7 ("what breaks if I change this") and A9. Recall follows A6: until method calls resolve, much of a Python receipt will sit in the unresolved bucket. The receipt states that honestly rather than waiting.

**Open disputes / dissent.**
- Whether the plan check needs any standalone surface beyond the mode (01 and 05 originally scored it at 10 points each).
- 15 warns that agents must not use a single-symbol receipt as their only completion check during migrations; the declared-target mode answers this.

---

### 3.5 Public API surface manifest and consumer usage ledger, on one consumer-attribution query

*Merged from F27 and, as a late phase, F28. 123 points, 15 backers.*

**Problem / user need.**
- 12 Library maintainer: "Find-references says 140 uses; it never says which team, which arguments, who subclasses, who aliases." A deprecation RFC "lives or dies on a table like 'the default path is used by 94% of callers'".
- 04 Documentation specialist: "Today I find out the docs are wrong when a customer files a ticket." The surface diff is "the one output I can paste into docs and release notes".
- 06 Refactoring engineer: who depends on this module, through what, grouped by the names they use; "that grouping becomes my new interface".
- 15 Migration engineer: the same "who touches symbol X, through which route" query is the core of feature 7.

**Description.**
One shared definition of "exported", one canonical manifest of the public surface, and one consumer-attribution query that every consumer-facing feature reads (features 4, 7, 8, 9).

**How it functions.**
- *Exported definition.* Declared in config (`__all__`, `__init__` re-exports, `package.json` exports, barrels), printed in every output header, shared with features 3, 8 and the docs linter. A module with no declared surface treats every name as public until proven internal (06). Uncertain entries are flagged "public? uncertain: reason", never omitted.
- *Phase 1, manifest.* `cpg surface <pkg> [--at tag]`: sorted, keyed by SYMBOL identity, with signature, parameter order and defaults, docstring text or a "no docstring" marker, and file:line. Committed as a text file; byte-identical for the same commit. `cpg surface diff A B` groups breaking versus additive changes in plain language, shows a cross-file move as one modified symbol (reusing feature 2's identity mapping), and emits changelog-ready Markdown.
- *Phase 2, attribution.* One query from symbol to consumers, each edge tagged with its route: direct, alias, re-export, star import, base class, passed as callback, via wrapper (with the chain). A separate possible-unresolved bucket. Test files count as consumers. `cpg usage-table` renders a symbol-by-consumer-package matrix with counts that expand to file:line; an inverse by-name view; clusters of names that share an identical consumer set as candidate interface groups; and "internal only, candidate to hide" markers.
- *Phase 3.* Per-optional-parameter "ever passed" statistics; subclass and override listings per consumer.
- *Phase 4 (F28 docs-drift).* Doc code fences, parameter tables and inline references bind to SYMBOLs; stale pages, undocumented public symbols and "unbound: reason" references are reported.
- *Scope honesty.* Every output says "in-repo consumers only; external consumers not visible" in its "What this does not cover" section, and a symbol with zero in-repo users reads "no in-repo users", never "unused" (12). If method calls (A6) or TS/JS consumers (A3) are not yet resolved, the header says so.
- *Latency:* seconds on a warm graph.

**User requirements.**
- R5.1 The system shall use one configured definition of "exported", print it in every output header, and share it with the architecture rules, the dead-code court and the docs linter.
- R5.2 The system shall flag uncertain public status as "public? uncertain: reason" and never omit such a symbol.
- R5.3 The system shall produce a sorted manifest keyed by SYMBOL identity, byte-identical for the same commit, listing signature, parameter order and defaults, docstring or a "no docstring" marker, and file:line.
- R5.4 The system shall diff two manifests, grouping breaking and additive changes in plain language, showing a cross-file move as one modified symbol, and emitting Markdown.
- R5.5 The system shall attribute every consumer to the original SYMBOL with a route tag, including consumers reached through aliases, re-exports, star imports, base classes and internal wrappers.
- R5.6 The system shall list possibly-unresolved consumers in a separate column, never in the counts.
- R5.7 The system shall print "in-repo consumers only; external consumers not visible" and shall label a public symbol with zero in-repo users "no in-repo users", never "unused".
- R5.8 The system shall state in the header which languages and call kinds are not yet resolved.

**Acceptance criteria.**
- AC5.1 Given an SDK package with tags v1 and v2 where one public function gained a required parameter, one gained an optional parameter, and one moved between modules, when `cpg surface diff v1 v2` runs, then the required change is listed as breaking, the optional as additive, the move as one modified symbol, the Markdown matches the release engineer's list, and two runs are byte-identical. (12, 04)
- AC5.2 Given a package where some public functions lack docstrings and one export is reachable only through an `__init__` re-export, when `cpg surface` runs, then every public symbol appears once with its signature, defaults, docstring or "no docstring", and file:line, and an uncertain-public symbol is flagged rather than omitted. (04)
- AC5.3 Given a module whose importers use it through a direct import, an alias, an `__init__` re-export and a subclass, plus one planted getattr consumer, when `cpg usage-table` runs, then every importer appears under the original symbol, grouped by consumer package, each cell route-tagged and expandable to file:line, and the getattr consumer appears only in the possible column. (06, 12)
- AC5.4 Given 10 hand-audited symbols (2 used only through a re-export or alias, 1 subclassed, 1 with an optional argument passed by some consumers), when the usage table runs, then every consumer and count matches; a single consumer missed through a re-export fails the test. (12)
- AC5.5 Given any surface or usage output, when it is printed, then the header names the exported-definition rule and the "What this does not cover" section states that external consumers are not visible. (12)

**Dependencies.**
- *Exists today:* exports, PARAM nodes with defaults and order, docstrings on declarations, ALIAS_OF, INHERITS_FROM, cross-file IMPORTS and CALLS.
- *Missing:* the exported-surface config, the manifest and diff, route tagging, the usage matrix, "ever passed" statistics, DOCUMENTS edges.
- *Roadmap:* A1 for Python; A3 for TS/JS consumers; A6 for method-call consumers; A7 names "exported package surfaces" as configured entry points, so the exported definition should be built once for both.

**Open disputes / dissent.**
- Which phase comes first is not settled. 04 and 12 want the manifest first and independently (it is cheap and is their deliverable); 06 and 15 want the attribution query first because features 4, 7 and 8 need it. The tally cannot decide it. A workable reading: the manifest needs only the exported definition, so it can ship first without blocking the attribution query, provided both read that single definition.
- Whether the docs-drift linter (F28) is funded beyond a late phase; single backer (04).

---

### 3.6 Structural PR delta gate on a versioned, commit-keyed graph store

*Merged from F19 and N111. 121 points, 15 backers.*

**Problem / user need.**
- 07 PR reviewer: "I get minutes per PR and the diff hides what lines affect." It wants the delta "as a check rather than a tool I run".
- 13 CI pipeline: "A full cold index per PR eats my time budget, and a noisy check is ignored by humans."
- 10 Test engineer and 11 Incident responder need the same cached store: 10 for selection speed, 11 because "if it is only a CI artifact it will not exist for the deployed SHA when an alert fires".

**Description.**
A deterministic graph artifact keyed by commit (and by deploy tag), restored in CI, updated incrementally with a PR's files, and diffed by SYMBOL identity. The PR check says something only when the structure changed, in at most five lines.

**How it functions.**
- *Store.* A serialised, deterministic graph artifact keyed by commit SHA, also built for each deploy tag (the last N tags, default 10, by a background job on tag creation; 11), stamped with schema and extractor versions. A mismatched stamp is rejected and rebuilt, with the reason stated.
- *Delta.* CI restores the base store, applies the PR's changed files, and diffs edge and finding sets by SYMBOL identity. `cpg verify --against-cold` proves incremental equals cold byte for byte (checked by feature 2's self-check). Restore, apply and analyze times are printed.
- *PR output.* At most five lines, ordered by surprise: new cycles with the closing edge; new layer violations; new hubs; outside dependents of changed symbols; and, when feature 5 exists, public signatures changed and used in other packages; newly dead code only as a feature 8 verdict with its doubts. Moved or re-exported symbols read "moved", never dead plus new. Each line cites file:line and a reproducible query. A scoped gaps line appears only when relevant.
- *Silence.* No comment when the shape did not change, but the changed-symbol set, edge delta and new-unresolved count are always exported as a stable JSON artifact for features 14 and 15 (10).
- *Missing base.* Posts one "could not compare, base graph missing, warming" line within seconds, exits 3 (configurable to warn-only per workflow; 13), never runs a blocking cold index in the PR path, and builds the store off the PR path. A cold fallback is opt-in for scheduled jobs with a stated time budget.
- *Deploy diff.* `cpg delta <refA> <refB> --through <symbol>` diffs the neighbourhood of one symbol between two refs.
- *Readiness.* `cpg ready --deployed-sha <sha>` reports store presence, age, indexed versus deployed commit, pending and skipped files, and latency; it exits non-zero with a repair command when the store is missing or behind, and never starts a cold index.
- *Thin first release* (07): once features 1, 2 and 4 exist, without waiting for feature 5. Before it is on by default on any repository it runs in shadow mode on at least 10 merged PRs; a line kind that produces a false alarm is disabled per kind, not the whole bot. The first trend-row schema (feature 14) ships with it (09).
- *Latency:* a 5-file PR on a 100k LOC repository in under 30 s.

**User requirements.**
- R6.1 The system shall serialise the graph as a deterministic artifact keyed by commit SHA, stamped with schema and extractor versions, and shall reject and rebuild an artifact whose stamp does not match, stating why.
- R6.2 The system shall produce an incremental result byte-identical to a cold build of the head commit, and shall provide a command that proves it.
- R6.3 The system shall post at most five lines per PR, ordered by surprise, each citing file:line and a reproducible query.
- R6.4 The system shall post nothing when the structural delta is empty, and shall still export the changed-symbol set, edge delta and new-unresolved count as JSON.
- R6.5 The system shall report moved or re-exported symbols as moved, and shall report newly dead code only with a dead-code verdict and its doubts.
- R6.6 The system shall, when the base store is missing or stale, post one "could not compare" line within seconds, exit 3 or warn as configured, and never block the PR on a cold index.
- R6.7 The system shall build and retain stores for the last N deploy tags, and shall report store readiness against a deployed SHA with a distinct non-zero exit and a repair command.
- R6.8 The system shall run in shadow mode before default enablement and allow each line kind to be disabled separately.

**Acceptance criteria.**
- AC6.1 Given a PR that adds one import cycle between two packages and a restored base store, when the check runs, then it posts at most five lines, the first naming the cycle with its closing edge at file:line and a reproducible query, within 30 s on a 100k LOC repository, and exits 1. (07)
- AC6.2 Given 10 real merged PRs, some without structural change, when the check runs on all of them, then the no-change PRs produce zero comments, no line is a false alarm on hand verification, and a PR that only moves a function shows "moved". (07)
- AC6.3 Given a missing or version-mismatched base store, when the PR check runs, then within seconds it posts exactly one "could not compare, warming" line, exits 3 (or warns if configured), starts a background build, and runs no blocking cold index. (07, 13)
- AC6.4 Given a restored base and a 5-file PR, when `cpg verify --against-cold` runs, then the incremental graph and findings are byte-identical to a cold index of head. (13)
- AC6.5 Given a deployed SHA with no store, when `cpg ready --deployed-sha <sha>` runs, then it exits non-zero within 2 s, says the store is missing, prints the repair command, and starts no cold index. (11)
- AC6.6 Given a PR with no structural change, when the check runs, then the JSON artifact still contains the changed-symbol set and new-unresolved count. (10)

**Dependencies.**
- *Exists today:* the FalkorDB store with one atomic statement per file; `cpg verify`; incremental update in `watch` with a bounded cascade and stale marking.
- *Missing:* a portable serialised artifact, commit and tag keying, version stamps, restore-and-apply in CI, set diffing by SYMBOL, the PR comment, `cpg ready`, `cpg delta`.
- *Roadmap:* A4 (a graph that outlives the process) and A5. The store artifact is new infrastructure the roadmap does not list. It must stay a rebuildable cache, consistent with "the graph stays a cache" (`01-vision.md` §5.7).

**Open disputes / dissent.**
- Cold-fallback policy: 13 wanted an automatic cold fallback; 07 said a blocking cold run gets the check ignored. Settled as "could not compare" plus background warm-up with exit 3 (configurable). Whether teams wire exit 3 as pass or fail is a per-workflow choice.
- Who builds and retains per-deploy-tag stores, and where they live, is not specified beyond 11's "last N tags on tag creation".
- 07 made feature 5 a soft dependency; the cross-package signature line arrives later.

---

### 3.7 Declared migration ledger with ratchet, agent proof-of-completion and wave planner

*Merged from F23 and, as phase 2, F24. 80 points, 15 backers.*

**Problem / user need.**
- 15 Migration engineer: "Today I run grep and a spreadsheet every week." Its deal-breaker is "missing indirect uses": "If cpg is quiet there I will wrongly conclude the migration is done."
- 06 Refactoring engineer: after each extraction, "are there still callers going to the old place, and did I create a cycle?"
- 01 Coding agent: the only mechanically checkable "done" for an agent.
- 12 Library maintainer: the ordering question for deprecations, "who goes first".

**Description.**
A migration is declared once. The graph keeps a live count of remaining uses of the old target through every route, a ratchet stops new uses, an agent can only claim done when the count and the maybe bucket are zero, and a later phase orders the work into waves.

**How it functions.**
- *Declaration.* In the repository, or with `cpg migrate declare`. The old target can be an external package, an internal module or an internal symbol, plus named wrappers treated as old, and the migrated areas. It reuses feature 5's public/internal declaration and feature 3's banned-target rule, not a third config. An internal move is a full-fidelity case: a moved symbol counts as migrated only when every route (direct, alias, re-export, subclass) to the old location is gone, and a re-export shim left behind is listed as a remaining route until it is removed on purpose (06).
- *Remaining uses.* Feature 5's attribution query over the old target: imports, calls, subclasses, decorator uses and alias or re-export routes, including through internal wrappers (chain shown) and in test and fixture files. Grouped by module and area with file:line and route tag.
- *Maybe bucket.* Unresolved sites that could reach the old target, never folded into migrated or zero.
- *Surfaces.* `cpg migrate status`; `cpg watch` and the VS Code status bar ("37 sites in 9 files, down from 61"); underlines on remaining sites; an MCP work queue. Counts update within 2 s of a save, or show "catching up".
- *Ratchet* in pre-push and CI: fails if the count rises in a migrated area or a new importer appears. The exemption baseline (feature 2 ids) only shrinks. A cycle-introduced check runs on every update. Moves are one move.
- *Done-gate.* Green only when `wait_for_ready` confirms the graph includes the agent's last write AND resolved remaining uses and maybe are both 0, or every maybe has been explicitly acknowledged and recorded. Otherwise it reports COULD NOT FOLLOW with the gaps attached and never a bare OK (01, 15).
- *History.* Per-commit counts are written as feature 14 rows.
- *Phase 2, wave planner* (`cpg plan-migration`): SCC condensation and topological waves over the closure; each cycle one atomic step with its members and cheapest cut (feature 10); every ordering decision cites its blocking edge with file:line; consumers scored by usage volume, call-pattern complexity and fan-in with components shown; call-site clusters by argument shape with codemod seeds; unresolved edges listed per wave with a confidence figure; JSON output that re-plans after a merge with a plan diff.

**User requirements.**
- R7.1 The system shall let a user declare a migration whose old target is an external package, an internal module or an internal symbol, with named wrappers and migrated areas, using the existing exported-surface and banned-target configuration.
- R7.2 The system shall list every remaining use of the old target with file:line and a route tag, including uses through internal wrappers (with the chain), aliases, re-exports, subclasses, decorators, and test and fixture files.
- R7.3 The system shall keep unresolved possible uses in a separate maybe bucket and never count them as migrated.
- R7.4 The system shall update the remaining count within 2 s of a save or display "catching up".
- R7.5 The system shall fail pre-push and CI when the remaining count rises in a migrated area or a new use appears, naming the site by file:line and fingerprint id; the exemption baseline shall only shrink.
- R7.6 The system shall report whether an update introduced an import cycle.
- R7.7 The system shall mark a migration item done only after the graph includes the last write and resolved and maybe counts are 0, or each maybe has a recorded acknowledgement.
- R7.8 The system shall treat a re-export shim at an old location as a remaining route until it is removed.
- R7.9 The system shall (phase 2) order the closure into waves with cycles as atomic steps, citing the blocking edge for every ordering decision and listing unresolved edges per wave.

**Acceptance criteria.**
- AC7.1 Given flask declared as the old target with 3 internal wrappers, a planted re-export, a planted subclass and one getattr site, when `cpg migrate status` runs, then every wrapper-mediated use, the re-export and the subclass are listed with file:line, route tag and wrapper chain, the getattr site is in the maybe bucket, and the list equals a hand-built grep-plus-wrapper list with zero misses. (15)
- AC7.2 Given a migrated area with a ratchet baseline, when a developer adds `import flask` there, then pre-push and CI exit 1 naming that file:line and fingerprint. (15)
- AC7.3 Given a site that is migrated and saved, when the burn-down refreshes, then it drops within 2 s or shows "catching up". (15, 06)
- AC7.4 Given an active migration with 37 remaining sites, when an agent finishes its last edit and calls `wait_for_ready` then `migrate status`, then the item is green only if resolved and maybe are both 0 or every maybe is acknowledged and recorded; otherwise the result is COULD NOT FOLLOW with gaps attached. (01, 15)
- AC7.5 Given a function extracted to a new module with a re-export shim at the old path, when `cpg migrate status` runs after each commit, then the shim and every remaining caller of the old location are listed with route tags, and the item turns green only when no route to the old location remains. (06)
- AC7.6 (Phase 2) Given a repository with a known correct migration order, when `cpg plan-migration` runs, then the first three waves are migratable in that order, every cycle appears as one step, and each of the first three steps carries a blocking-edge citation that can be verified by hand in under a minute. (15)

**Dependencies.**
- *Depends on* features 1, 2, 3 (banned-target rule) and 5 phase 2 (attribution query); phase 2 also on feature 10 (SCC and cut pricing). It does not depend on feature 6's store and can be built in parallel with it (15).
- *Exists today:* cross-file IMPORTS and CALLS, ALIAS_OF, INHERITS_FROM, `wait_for_ready`, incremental watch.
- *Missing:* the declaration, the attribution query, the ratchet, the work queue, the planner.
- *Roadmap:* A6 matters most here, because method calls on untyped receivers into an external library are exactly the uses the maybe bucket will hold until A6 lands. Tests are excluded from indexing today, so "every use in test files" needs test indexing (see feature 15).

**Open disputes / dissent.**
- Priority of the wave planner: 15 values it nearly as highly as the ledger; 01 and 06 want it deferred until feature 1 shows the closure is complete.
- Whether codemod seeds are in scope for the planner's first release.

---

### 3.8 Dead-code court: three-state verdicts with evidence and declared doubt

*F08. 68 points, 15 backers. Draft rank 9; the tally put it 8th.*

**Problem / user need.**
- 06 Refactoring engineer: "A false 'dead' claim is my deal-breaker. I will delete code on the tool's word, and the outage that follows is mine." The fear is functions "called by name from a config file or a scheduler".
- 12 Library maintainer: public symbols nobody uses are the cheapest deprecations, "but only if I can trust 'nobody'".
- 01 Coding agent: "The right answer to a getattr-only function is 'unknown, here is why', not 'dead'."

**Description.**
Every definition gets a ruling, not a list entry: provably unreferenced, reachable only via a dynamic seam, or unknown, with the evidence and every doubt cited.

**How it functions.**
- *Verdicts:* PROVABLY_UNREFERENCED, REACHABLE_ONLY_VIA_DYNAMIC_SEAM, UNKNOWN. "Certainly dead" only when every doubt class is ruled out, and only for a language whose call recall has been measured (feature 1); until then the verdict is UNKNOWN or seam (06).
- *Evidence:* no inbound CALLS, IMPORTS, ALIAS_OF or INHERITS_FROM, and not exported (feature 5's definition).
- *Doubt taxonomy,* shared with feature 5's "internal only" marker, feature 10 and feature 7: the name appears as a string literal in code or in non-code files (config, YAML, scheduler tables, scanned by configurable globs through a string-literal index, in the first release); public export, alias or re-export; subclass override or base dispatch; a dynamic dispatch or dynamic import site that could reach it; test-only references, reported on their own line ("referenced only by tests: N") and never counted as alive (06, 10); skipped files. Each doubt cites file:line.
- *Scope:* a module, or outside consumers only of the configured public surface, distinguishing zero users inside the package from zero outside. A public symbol with zero in-repo users reads "no in-repo users, public export, cannot judge external use" (12).
- *Degradation:* every verdict degrades to UNKNOWN when the graph is stale, files were skipped, recall is unmeasured, or tests are not indexed.
- *Surfaces:* MCP `is_dead` (under 200 tokens, with freshness), `cpg analyze --dead`, `--rule unused-public`, a VS Code gutter lens.

**User requirements.**
- R8.1 The system shall return one of PROVABLY_UNREFERENCED, REACHABLE_ONLY_VIA_DYNAMIC_SEAM or UNKNOWN for every definition, never a boolean.
- R8.2 The system shall issue PROVABLY_UNREFERENCED only when every doubt class is ruled out and call recall has been measured for the language.
- R8.3 The system shall cite the evidence and every doubt with file:line.
- R8.4 The system shall treat string-literal occurrences of the name in code and in configured non-code files as a doubt.
- R8.5 The system shall report test-only references as a separate line and never count them as a production reference.
- R8.6 The system shall degrade every verdict to UNKNOWN, stating the reason, when the graph is stale, files were skipped, recall is unmeasured or tests are not indexed.
- R8.7 The system shall use the shared exported-surface definition and shall word a public symbol with no in-repo users as "no in-repo users, public export, cannot judge external use".
- R8.8 The system shall answer `is_dead` over MCP in under 200 tokens with a freshness stamp.

**Acceptance criteria.**
- AC8.1 Given a 40-function fixture with 5 truly dead functions, plus one called only through getattr, one named only in a YAML scheduler table (glob configured), one re-exported from `__init__` and one overridden in a subclass, when the court runs, then exactly the 5 are PROVABLY_UNREFERENCED and the other 4 are seam or UNKNOWN with the correct doubt cited at file:line. A single false "certainly dead" fails the feature. (06, 01)
- AC8.2 Given the same fixture in a language with unmeasured recall, when the court runs, then no verdict is PROVABLY_UNREFERENCED. (06)
- AC8.3 Given a symbol listed in `__all__` with zero in-repo users, when `--rule unused-public` runs, then it reads "no in-repo users, public export, cannot judge external use". (12)
- AC8.4 Given a function referenced only by a test file (tests indexed), when the court runs, then it reports "referenced only by tests: 1" and the count matches feature 15's test-reach query. (10)
- AC8.5 Given a stale graph, when `is_dead` runs, then the verdict is UNKNOWN with the reason "graph stale". (06)

**Dependencies.**
- *Exists today:* inbound CALLS, IMPORTS, ALIAS_OF and INHERITS_FROM; per-file staleness; ERROR FILEs.
- *Missing:* the verdict model; the string-literal index over non-code files (its cost is not estimated); the shared doubt taxonomy; the exported definition (feature 5); per-language recall measurement (feature 1); test indexing.
- *Roadmap:* A7, which the roadmap places after A6 because "with a third of calls linked, most dead-code findings would be false". The three-state design agrees with that reasoning and lets the feature ship earlier as mostly UNKNOWN.

**Open disputes / dissent.**
- Whether test-only references keep a symbol alive: settled for this document as "own line, never alive", but personas still weigh it differently.
- The cost of the non-code string-literal index is not estimated.

---

### 3.9 Save-time structural delta and breaking-change lens

*F02. 58 points, 15 backers. Draft rank 8; the tally put it 9th.*

**Problem / user need.**
- 01 Coding agent: "My own edits are what make the graph stale." After a write it needs "the consequence of the write, pushed to me".
- 05 Feature developer: "I save, and within two seconds I want to know what I just affected, without invoking anything."
- 12 Library maintainer: "I drop a param or change a default and only find out in someone else's CI."
- 13 CI pipeline noted none of its value reaches headless CI.

**Description.**
Feature 4's engine run on a per-file before/after snapshot at every save, pushing a short breaking-change delta to the editor and to agents.

**How it functions.**
- *Trigger:* every save, human or agent.
- *Output:* a delta of at most about 200 tokens in the envelope: removed or added params; renames mapped onto the old identity's callers (never delete plus add); changed defaults; dangling imports; per-consumer compatible or breaking classification from arity, keyword names and required versus optional params. Classification code is shared with features 4 and 7. Callers that use a changed return value rank first once data flow exists. Unresolved possibly-affected calls are listed separately from definite breaks.
- *Security:* flags removal or bypass of a configured guard or sanitiser on a source-to-sink path once feature 12's config exists (03).
- *Freshness:* within 2 s, or "catching up (N files pending)"; never computed from a graph older than the save without a stale label.
- *Quiet:* nothing on comment-only or non-structural edits; no toasts or modals.
- *Surfaces:* VS Code CodeLens and panel entry with click-to-source; `wait_for_ready` or a pushed MCP notification carrying "graph includes your write as of HH:MM:SS".

**User requirements.**
- R9.1 The system shall compute, on every save, the structural delta of the saved file and the consumers it affects.
- R9.2 The system shall classify each affected consumer edge as compatible or breaking from arity, keyword names and required versus optional parameters, using the classifier shared with the impact receipt.
- R9.3 The system shall map a rename onto the old identity's callers.
- R9.4 The system shall list unresolved possibly-affected calls apart from definite breaks.
- R9.5 The system shall deliver the delta within 2 s of the save, or show "catching up (N files pending)", and shall never present pre-edit callers as current.
- R9.6 The system shall show nothing for an edit with no structural change.
- R9.7 The system shall deliver the same delta to agents with a stamp stating that the graph includes their write.

**Acceptance criteria.**
- AC9.1 Given a function with 5 grep-verified callers, when a required parameter is deleted and the file saved, then within 2 s a delta of at most 200 tokens shows a breaking count of 5 with each caller clickable. (05, 01)
- AC9.2 Given the same function, when a trailing optional parameter is added and saved, then the delta shows 0 breaking. (05)
- AC9.3 Given a comment-only edit, when it is saved, then nothing appears. (05)
- AC9.4 Given the watcher artificially slowed, when the save is made, then the delta says "catching up (N files pending)" and does not present pre-edit callers as current. (01, 05)
- AC9.5 Given a signature change that removes a positional param, adds a required keyword-only param and adds an optional one, when it is saved, then the delta labels exactly the call sites a type-checker-style hand analysis labels breaking, and the optional addition as compatible. (12)

**Dependencies.**
- *Exists today:* `cpg watch` with a bounded cascade that marks the rest stale with a reason; `wait_for_ready` with disk-hash freshness; PARAM nodes with defaults; the VS Code panel container.
- *Missing:* per-file before/after diffing; the classifier (shared with feature 4); the pushed notification; the CodeLens.
- *Roadmap:* A5 (findings that stay true while you edit) and A9. Depends on feature 4, and on feature 5 for classification accuracy.

**Open disputes / dissent.**
- Whether a move and rename slice of the what-if overlay (F25) should become a pre-edit mode here (06), or whether a real edit plus this delta is always enough (01, 12).

---

### 3.10 Ranked structural debt queue with priced cuts and chokepoints

*Merged from F12, F15 and F13. 50 points, 15 backers. Draft rank 13; the tally put it 10th.*

**Problem / user need.**
- 02 Software architect: "A list of 14 cycles is the 2,000-warning flood I stopped reading in other tools. What I take to a planning meeting is 'cut this one edge, it removes 3 cycles, it costs 6 symbols'."
- 09 Tech lead: "I need to say where the debt is concentrated, not just how much there is." Composite scores that engineers can dismiss as arbitrary are its deal-breaker.
- 15 Migration engineer: the chokepoint where the codebase funnels into the old framework is where an anti-corruption shim goes.
- 06 Refactoring engineer: before splitting a 3,000-line module, "where does it split, and what does the cut cost".

**Description.**
One SCC and edge-pricing library that ranks cycle cuts, chokepoints and structural risk, with certain and uncertain tiers kept apart and every number traceable to file:line and a query.

**How it functions.**
- *Cycles* (`cpg analyze --cycles`): SCCs over resolved IMPORTS and CALLS, type-only and lazy imports flagged and excluded. Per SCC, the edge or smallest set whose removal breaks the most cycles, ranked by cycles removed divided by cost. Cost: symbols to move, crossing call sites and symbol uses with file:line, dynamic uses, and whether the symbols are an extractable leaf. Cuts touching unresolved edges go in a separate "uncertain" tier as a range. A heuristic cut is never presented as the only one.
- *Chokepoints:* toward a declared external or old target (shared with feature 7): minimal cut or dominator set, with the distinct old-API behaviours used behind it ("63 callers funnel through here").
- *Ranking* (`cpg analyze --rank`): top N (default 10) directories and modules by a composite of fan-in, fan-out, betweenness, cycle membership, packages reachable, size outliers, and optional churn. Headline output is certain-only counts with drill-down; the composite appears only beside its components and printed weights (09). Weights are versioned in the repository. The with-unresolved bound is printed alongside. Per-directory coverage is shown, and a low-coverage directory is marked rather than ranked as low risk (03).
- *Seams* (`cpg seams <file>`): deterministic clusters from shared module globals, member read/write sets (from the existing REACHING_DEF edges) and calls; typed crossing edges with file:line; a total cost; "low confidence" on clusters that depend on unresolved edges; "no clean seam" when there is none (06). The drag-boundary UI is deferred.
- *Surfaces:* CLI; VS Code CodeLens on imports ("breaking this removes 3 cycles; 6 symbols, 14 call sites, 0 dynamic uses"); explorer decorations; inspector highlighting.
- *Determinism:* same commit, same ranking and same suggested edge.

**User requirements.**
- R10.1 The system shall compute SCCs over resolved IMPORTS and CALLS, flagging type-only and lazy imports and excluding them from cycle counts.
- R10.2 The system shall rank cycle cuts by cycles removed divided by cost, with the cost broken down into symbols, crossing uses with file:line, and dynamic uses.
- R10.3 The system shall place any cut that touches an unresolved edge in a separate uncertain tier, priced as a range.
- R10.4 The system shall show component scores and printed weights beside every composite, and shall lead with certain-only counts.
- R10.5 The system shall show per-directory resolution coverage and mark a low-coverage directory instead of ranking it as low risk.
- R10.6 The system shall drill every number down to file:line and the query that produced it.
- R10.7 The system shall produce identical rankings for the same commit.
- R10.8 The system shall cluster a file into seams by shared globals, member reads and writes, and calls, report the crossing cost, mark low-confidence clusters, and say "no clean seam" when none exists.

**Acceptance criteria.**
- AC10.1 Given the baseline workspace, when `cpg analyze --cycles` runs, then the top-10 cuts contain zero false positives on hand verification and at least one cycle the architect did not know of. (02)
- AC10.2 Given the top-ranked cut, when that edge is removed on a scratch branch and the analysis rerun, then the cycle count drops by exactly the predicted number. (02)
- AC10.3 Given the baseline workspace, when `cpg analyze --rank` runs, then at least 8 of the top 10 modules match the owning architect's list, component scores and printed weights sit beside each composite, and a low-coverage directory is marked rather than ranked low-risk. (09, 02)
- AC10.4 Given any number in the output, when its printed Cypher is pasted into `cpg query`, then it reproduces. (02)
- AC10.5 Given a repository with a known 4-module cycle and a wrapper layer around flask, when chokepoint mode runs, then it names the same cut edge and wrapper chokepoint an engineer chooses by hand, with call-site counts matching a grep audit within the stated unresolved count. (15)
- AC10.6 Given a module with 6 functions sharing two module globals and one class member, when `cpg seams <file>` runs, then it returns deterministic clusters keyed to those globals and members, each crossing edge with file:line and a total cost, low-confidence marks where unresolved edges matter, and "no clean seam" when none exists. (06)

**Dependencies.**
- *Exists today:* the `import-cycle` and `hub` rules in `cpg analyze`; fan-in and fan-out; Python REACHING_DEF for member and parameter definitions; dominators computed from the stored CFG (intraprocedural).
- *Missing:* cut pricing; certain/uncertain tiers; composite ranking; betweenness and communities; seams; feature 1's coverage figure.
- *Roadmap:* A2 (cycles, hubs) and A8 (betweenness, communities, coupling and cohesion).

**Open disputes / dissent.**
- 06 wants the cycle-introduced-on-save check (in features 6 and 7) funded before pricing; 07 wants plain new-cycle detection through feature 3 first.
- 11 doubts a zero-false-positive bar is achievable for a feedback-arc heuristic.

---

### 3.11 Task-scoped context pack and ticket-to-entry-point search

*Merged from F04 and, as phase 2, F05. 48 points, 14 backers (all but 06). Draft rank 10; the tally put it 11th.*

**Problem / user need.**
- 05 Feature developer: "My real cost on a ticket is the first ten minutes to hour of finding the right place. If cpg gets me from ticket words to the right file in a few minutes, I keep using it. If it doesn't, I go back to grep."
- 01 Coding agent: "Orientation is where I burn the most tokens."
- 08 New hire: the first ticket ("add a new report type") is "where I either copy the wrong example or ask someone".

**Description.**
Ticket words in, a ranked and explained list of entry points and code to change out, in a token budget. Phase 2 answers "where does this kind of thing go" by structural similarity.

**How it functions.**
- *Inputs:* ticket text; optional seed file or diff.
- *Surfaces:* MCP `context_pack(task_text, token_budget default 1500)`, CLI `cpg find '<ticket phrase>'`, a VS Code panel search box.
- *Output:* at most 10 ranked hits in under 2 s on a warm index. Each hit: kind, signature, file:start-end range, and a "why" listing its signals (name match, entry point with no in-edges, reaches an IO or export callee, import or directory neighbourhood), written as one plain-language sentence with the technical signal in a secondary field (08). Aliased references deduplicated by SYMBOL. The pack adds the path to the code to change, dependents that must stay consistent, and known findings in those files. Locations only, never file bodies; ends with a "left out" list.
- *Honesty:* a weak match is labelled "weak match, name-only" with next-best candidates.
- *Navigation:* clicking a hit opens the source and recentres the panel on its one-hop neighbourhood, never the whole graph.
- *Sequencing:* centrality and change-coupling extras are not built until the 5-ticket evaluation passes (05).
- *Phase 2, placement* (`cpg similar <symbol|file:line>`): matches on parameter shape and resolved-callee set by SYMBOL, no CFG skeleton, labelled "structure only"; marks the most-called match; a placement view lists the closest analogue's interface, registration site, dispatcher and sibling test, with registration-by-string sites shown as "possibly also touched (unresolved)".

**User requirements.**
- R11.1 The system shall accept ticket text and return at most 10 ranked hits in under 2 s on a warm index.
- R11.2 The system shall give each hit a kind, signature, exact line range, and a one-sentence plain-language reason with its signals in a secondary field.
- R11.3 The system shall deduplicate aliased references by SYMBOL.
- R11.4 The system shall stay within the caller's token budget, return locations and signatures but never file bodies, and end with a list of what was left out.
- R11.5 The system shall label name-only matches "weak match, name-only" and list the next-best candidates.
- R11.6 The system shall carry the envelope's freshness stamp and in-area gap count.
- R11.7 The system shall (phase 2) match structurally similar code by parameter shape and resolved-callee set, label results "structure only", and list registration-by-string sites as possibly touched.

**Acceptance criteria.**
- AC11.1 Given 5 past tickets with known merged PRs, when each ticket title is run through `cpg find`, then at least 4 have the PR's primary file in the top 3 within 1,500 tokens and under 2 s, each hit has a one-sentence reason, and the primary file is reached in under 3 minutes of clock time; a grep-only baseline is slower on at least 4 of 5. (05, 08)
- AC11.2 Given "add a retry to the webhook sender" on a 2,000-file repository, when `context_pack` runs, then the sender and its caller chain are in the top 3 within 1,500 tokens, and the edit can be completed opening only files the pack names. (01)
- AC11.3 Given a ticket phrase that matches only names, when the search runs, then every hit is labelled "weak match, name-only". (05)
- AC11.4 (Phase 2) Given two CSV helpers importing the same writer under different aliases and a new stub calling that writer, when `cpg similar` runs, then both helpers appear in the top 3 with reasons naming the shared resolved callee, and the more widely called one is marked. (05)

**Dependencies.**
- *Exists today:* `find_symbol`, `symbol_details`, `file_outline`, `callers_of`, `callees_of` over MCP; token-budget paging with a cursor.
- *Missing:* ticket-text ranking; entry-point detection (shared with feature 13); structural similarity.
- *Roadmap:* A9 (MCP), A7 (configured entry points); A8 centrality is optional and deferred by 05's condition.

**Open disputes / dissent.**
- Whether centrality and change-coupling ranking are built before the 5-ticket evaluation passes (05 says no).
- Phase 2's priority: 08 ranks it above ask-the-codebase; the rest barely funded it. 06 gave this feature no points.

---

### 3.12 Security and data-handling spine

*Merged from F34, F36, N142, F35 and F37. 45 points, 11 backers. Draft rank 14; the tally put it 12th.*

**Problem / user need.**
- 03 Security reviewer: "A call graph says handler reaches execute; I need to know whether the argument came from the request." Broken authorisation "is a negative-space question: which handlers never call require_auth".
- 14 Compliance auditor: "Regulators ask where an email is stored, who receives it, and whether deletion reaches every store. Today I interview engineers and build a spreadsheet that is stale on delivery."
- 11 Incident responder: "The stack trace says where, not why. The usual 'why' is a bad value."
- Most of the room (01, 04, 05, 07, 09, 10, 12, 13, 15) objected to funding taint and the register before interprocedural flow exists.

**Description.**
One security configuration drives a phased set of outputs: missing-guard findings and value provenance on today's graph, a store and recipient inventory next, and taint paths with a personal-data register once interprocedural flow exists. Every output states its analysis tier and never shows green on code it could not judge.

**How it functions.**
- *Config:* one `cpg.security.yaml` declares entry points (route decorators, CLI commands, queue consumers), guards and sanitisers (including local wrappers), sinks (exec, SQL, file, template, money movement, PII read and write) and personal-data field tags. The editor lens, CLI and register all read it.
- *Phase 1a, missing guards* (F34, in `cpg analyze` and MCP findings): entry points that reach a sensitive sink with no guard on the path and none dominating it. Dominance-based, so a guard on only one branch does not count; a guard whose result is ignored is flagged. Each result shows the shortest unguarded path with file:line and the gaps it crosses. Dynamically registered routes are listed as gaps; cleared entry points are listed so coverage can be audited. Header: "call graph only, no data flow" (03). Deterministic, fingerprinted (feature 2), expressible as feature 3 rule kinds.
- *Phase 1b, value provenance* (F36, `cpg origin <file:line> <var>`, MCP, CodeLens): a backward chain over REACHING_DEF, each hop labelled certain or unresolved; merge points list every branch; the chain stops at a named true source or an explicit unresolved hop. Before interprocedural flow it degrades to "stops at function boundary; callers passing this param are: ...", marking dynamic call sites unresolved. Multiple source paths are listed separately.
- *Phase 2, inventory* (N142): one row per store and external recipient with write sites cited; "unmapped boundary" rows with an owner a human fills in. 14 asked that phase 1a plus this inventory ship right after feature 3.
- *Phase 3, taint and register* (F35, F37), after interprocedural flow: taint paths with every hop at file:line, labelled and backed by a graph edge; "possible" when a gap is crossed; "flow not analysed" as a hard state. The editor lens redraws within 2 s and never shows green on unanalysed code. The register header gives commit, graph hash, tool version and analysis tier ("intra-function only" until interprocedural flow exists). Erasure cells are never blank: COVERED, NO DELETE PATH FOUND, CANNOT JUDGE (gap named) or UNMAPPED STORE. Status defaults to "incomplete"; a CI check fails only on a new store with no delete path.

**User requirements.**
- R12.1 The system shall read entry points, guards, sanitisers, sinks and personal-data tags from one configuration file shared by every security output.
- R12.2 The system shall report entry points that reach a configured sensitive sink with no dominating guard, showing the shortest unguarded path with file:line per hop.
- R12.3 The system shall treat a guard present on only one branch as not guarding, and shall flag a guard whose result is ignored.
- R12.4 The system shall list dynamically registered routes as gaps and list cleared entry points for audit.
- R12.5 The system shall print the analysis tier in the header of every security output, and shall never show a cleared, green or COVERED state on code the tier could not judge.
- R12.6 The system shall trace a value backward hop by hop with each hop labelled certain or unresolved, listing every merged branch and every distinct source path, and shall degrade to a caller list at the function boundary when interprocedural flow is unavailable.
- R12.7 The system shall inventory stores and external recipients, one row each with write sites, with "unmapped boundary" rows for boundaries it cannot cross.
- R12.8 The system shall (phase 3) fill every erasure cell with COVERED, NO DELETE PATH FOUND, CANNOT JUDGE (naming the gap) or UNMAPPED STORE, never blank, with status "incomplete" by default.

**Acceptance criteria.**
- AC12.1 Given 10 handlers (7 calling `require_auth` directly, 1 through a local wrapper, 1 only inside an `if` branch, 1 with none) and 1 handler routed through a getattr router, when the missing-guard query runs, then it reports exactly the branch-only and unguarded handlers, lists the getattr handler as a gap, lists the other 8 as cleared, and prints the analysis tier in the header. (03)
- AC12.2 Given the `cursor.execute` fixture, when `cpg origin` runs on the query variable, then it lists in order the f-string assignment, the helper parameter, the caller's argument and the `request.args['q']` read with correct file:line; when the helper is also called through getattr, that caller is marked unresolved. (03)
- AC12.3 Given a frame where a parameter arrives null, when `cpg origin` runs before interprocedural flow exists, then it lists the callers passing that parameter, follows each argument to its assignment, and marks dynamic hops unresolved. (11)
- AC12.4 (Phase 3) Given `user.email` flowing to a DB write, a log call and a Stripe call with a delete handler that clears only the table, when the register is generated at the intra-function tier, then the header states commit, graph hash, tool version and "intra-function only", the log and Stripe rows read NO DELETE PATH FOUND or CANNOT JUDGE with the gap named, and no cell is blank. (14)
- AC12.5 (Phase 3) Given a new write to a second table with no delete path, when the CI check runs, then it fails on that table only. (03)

**Dependencies.**
- *Exists today:* cross-file CALLS; Python CFG, dominator trees computed on demand, CDG, statement-level REACHING_DEF (intra-file); `TAGGED_BY` reserved for per-call-site annotations.
- *Missing:* the security config; entry-point detection; call-graph dominance for guards; the backward-walk tool; the inventory; interprocedural flow and taint.
- *Roadmap:* A10 for phase 1b and branch-aware guard checks; A11 (U11.7) for phase 3, whose "an unresolved call never invents a flow" rule matches the debate's "no hop without a backing graph edge".

**Open disputes / dissent.**
- 03 still ranks live taint as its top item and 14 ranks the register as theirs; both accepted sequencing reluctantly.
- 14 wants an honest intra-function register early; 02 and 09 say a mostly CANNOT JUDGE register will hurt trust.
- The audit evidence bundle (N141) and the release-snapshot kernel wait on this feature.

---

### 3.13 Follow-the-request trace, narrative flow diagrams and a shared package-map renderer

*Merged from F16, F17 and the renderer part of F14. 42 points, 12 backers. Draft rank 11; the tally put it 13th.*

**Problem / user need.**
- 08 New hire: "Two weeks in, my biggest cost is not knowing the shape." Its second learning mode "is following one real request from edge to database. Today I do it by grepping and asking."
- 04 Documentation specialist: "Explaining how a flow works is where I currently interrupt busy engineers." It needs a diagram that stays true and is readable by a non-engineer.
- 02 Software architect: "A view I can put on a slide, one that is still true next week. Every other tool gave me a hairball."

**Description.**
A step-through trace from an entry point with every unresolved hop shown as a visible stop; a deterministic diagram export; and one collapsed package-map renderer that serves both a no-config onboarding tour and a boundary view.

**How it functions.**
- *Trace:* an entry-point picker (routes, CLI commands, handlers); CLI `cpg flow|trace <entry>`; MCP; VS Code trace mode with next and back hops that open each file at the call line. A breadcrumb shows layers labelled "inferred"; a minimap draws the path. A call with several resolved targets appears as a choice. Each unresolved hop is a visible "trace stops here: reason, file:line" step linked to its gap record; candidate guesses are labelled as guesses. 08 asked that the trace ship right after feature 1, using only resolved CALLS, without waiting for claims.
- *Export:* deterministic Mermaid or sequence diagram, plus a numbered step list with humanised step names derived from symbol and docstring text, overridable by a map in the repository keyed by SYMBOL that survives regeneration (04). A detail dial collapses private helpers; a "significant modules" list can be pinned for customer-level views. Keyed by SYMBOL, sorted, with stable step keys and the query and commit embedded. Order comes from the CFG tier where present; otherwise it is labelled "order approximate".
- *Renderer:* a collapsed package map capped at about 12-25 nodes, never a hairball; dashed unresolved edges with their count in the legend. `cpg view <boundary> --svg` embeds query and commit; `--check` diffs the saved result by fingerprint.
- *Tour:* an ordering over the renderer: package map, entry points, then about 10 central modules in dependency order. Each stop has click-to-source, package coverage (feature 1), an "incomplete: N unresolved" marker and, later, its tests. Deterministic, no config, served as JSON over MCP. Uses claims (feature 3) instead of wiki parsing.

**User requirements.**
- R13.1 The system shall let a user pick an entry point from detected routes, CLI commands and handlers and step through its resolved calls one hop at a time, opening each file at the call line.
- R13.2 The system shall show every unresolved hop as a visible stop with a reason and file:line, never as the end of the flow and never as an invented link.
- R13.3 The system shall show a call with several resolved targets as a choice.
- R13.4 The system shall export the trace as Mermaid and a numbered step list with humanised names, a repository override map keyed by SYMBOL, and a detail dial.
- R13.5 The system shall produce byte-identical diagrams for unchanged code, with the query and commit embedded.
- R13.6 The system shall label step order "order approximate" where no control-flow tier exists, and layer labels as "inferred".
- R13.7 The system shall render package maps capped at about 25 nodes by collapsing communities, drawing unresolved edges dashed with a count in the legend.
- R13.8 The system shall generate a no-config tour whose stops show coverage and an "incomplete: N unresolved" marker.

**Acceptance criteria.**
- AC13.1 Given the `/api/orders` entry point, when a newcomer steps through trace mode, then within 10 minutes they list the handler, service, repository and storage call with file:line, a senior confirms the list, and every unresolved hop appears as a "trace stops here" step. (08)
- AC13.2 Given POST `/orders`, when `cpg flow` runs at customer detail, then a Mermaid diagram and numbered steps with humanised names are produced that a newcomer can read unaided, and regenerating after an unrelated commit gives byte-identical output. (04)
- AC13.3 Given an override name for one step, when the diagram is regenerated after a code change elsewhere, then the override is kept. (04)
- AC13.4 Given a boundary render of `packages/core`, when it is produced, then it fits one slide in at most 25 nodes; adding one new crossing import makes `--check` fail, naming exactly that edge. (02)
- AC13.5 Given a repository with no config, when the tour is regenerated after an unrelated commit, then it is byte-identical, each stop has click-to-source and an "incomplete" marker where it applies, and at least 4 of 5 modules overlap a senior's list. (08)

**Dependencies.**
- *Exists today:* resolved cross-file CALLS; `path_between` with shortest paths by layer and a frontier; the inspector and the VS Code panel; the Python CFG for step order.
- *Missing:* entry-point detection; trace mode; humaniser; deterministic Mermaid export; community collapse; the tour.
- *Roadmap:* A1 for the trace; A8 (communities, centrality) for the renderer and tour; A10 for ordered steps; claims from feature 3.

**Open disputes / dissent.**
- Whether the tour uses feature 10's metric definitions for centrality (09) or its own; 09 and 11 doubt a centrality-ranked reading order will be trusted.
- Whether the boundary SVG and `--check` are worth funding at all (05 and 13 doubt it).

---

### 3.14 Structural trend ledger and refactor contracts as a metric-row sink

*F21. 29 points, 14 backers. Draft rank 16; the tally put it 14th.*

**Problem / user need.**
- 09 Tech lead: "My quarterly argument is anecdotal and I lose to roadmaps with numbers. I need per-commit trend lines and a way to show that last quarter's funded refactor moved a number."
- 14 Compliance auditor: auditors ask point-in-time questions, so rows must carry evidence that can reproduce a release's state.
- 08 New hire: "A new team gets nothing from it for a quarter."
- 07, 13 and 15: it should be a thin sink of other features' results, not a separate store.

**Description.**
An append-only, content-addressed row per merged commit, written by CI from the outputs of features 1, 3, 6, 7, 8 and 15, with a trend view and refactor contracts on top.

**How it functions.**
- *Rows.* On each merge to the main branch, CI appends one JSON row beside the rebuildable cache, using feature 2's canonical serialisation: commit SHA, metric-definition version, extractor version, graph hash, tool version, analysis tier (14), per-package coverage, gap counts, cycle count, per-package fan-in and fan-out, hubs, dead-symbol count by verdict, size outliers, per-rule violation and cannot-judge counts, migration remaining uses, test reach and selection fraction. Append-only, no manual tending; backfill by indexing historical commits at a stated cost.
- *Timing* (09): the row schema ships with feature 6, and `cpg trend --since <ref>` with a CI Markdown summary ships with the first three metrics (cycles, per-package fan-in, coverage). No trend UI beyond that (08).
- *Trend:* per-package lines; every number drills to file:line and its query; a definition or extractor version change renders as a marker, never a continuous line.
- *Contracts:* in the repository ("break billing<->orders cycle; utils fan-in under 120"), keyed by SYMBOL and package identity; PR status moved, regressed, eroding (slope) or cannot-judge (coverage below the contract floor). Fitness functions can fail on a slope.
- *Snapshots:* the release-snapshot kernel and deploy-tag diffs read the same store.

**User requirements.**
- R14.1 The system shall append one content-addressed row per merged commit, automatically, never rewriting existing rows.
- R14.2 The system shall stamp each row with metric-definition, extractor and tool versions, graph hash, analysis tier and per-package coverage.
- R14.3 The system shall render a version change as a marker that breaks the trend line.
- R14.4 The system shall drill every trend number down to file:line and its query.
- R14.5 The system shall evaluate refactor contracts keyed by SYMBOL and package identity to moved, regressed, eroding or cannot-judge.
- R14.6 The system shall support backfill from history, stating its cost before running.

**Acceptance criteria.**
- AC14.1 Given two main-branch commits a month apart with rows stored, when `cpg trend --since <ref>` runs, then per-package cycle count, top-hub fan-in and coverage are shown for both, each drilling to file:line and query, and an engineer hand-verifies 3 numbers as correct. (09)
- AC14.2 Given a resolver or metric-definition upgrade between two commits, when the trend is rendered, then a version marker breaks the line and no apparent change in debt is shown across it. (09)
- AC14.3 Given a contract on one cycle, when a PR breaks that cycle, then the PR status reads "moved". (09)
- AC14.4 Given a stored row for a release commit, when an auditor reruns the build at that commit, then the graph hash, tool version and gap count match the row. (14)

**Dependencies.**
- *Depends on* features 1, 2 and 6.
- *Missing:* everything; no history exists today.
- *Roadmap:* not in `13-analysis-roadmap.md`; "graph history per commit" and "architectural health trends" are north-star themes in `01-vision.md` §6. Rows are repository or CI artifacts, so the graph itself stays a cache.

**Open disputes / dissent.**
- 09 wanted a named product with trend UIs; 07, 13 and 15 want only an append-only sink; 08 says a new team gets nothing for a quarter. The sink reading won.

---

### 3.15 Safe test selection with a doubt ledger

*Merged from F30, N101, N102 and F31's reach numbers. 27 points, 11 backers. Champion: 10.*

**Problem / user need.**
- 10 Test engineer: "This is my whole job: a 40-minute suite run too rarely." And: "the only one where a single missed test destroys trust permanently".
- 01, 02, 05, 06, 08, 09, 11, 12, 13 and 15 accepted the value but warned it is unsafe without test indexing (tests are excluded today), fixture and patch modelling, and a backtest, and that the conservative policy degrades to run-everything on Python repositories where untyped receivers are common.

**Description.**
Select the tests a change can reach, include every test behind a doubt, explain every skip, and fall back to the full suite whenever the graph cannot be trusted. The first release skips nothing; it only explains what it would select, until a backtest earns the right to skip.

**How it functions.**
- *Prerequisite:* test files indexed as TEST nodes (pytest, unittest, jest and vitest conventions plus configurable globs).
- *Fixture modelling* (N102): conftest and fixture scoping, parametrization, USES_FIXTURE, PATCHES and SETUP_FOR edges, with string patch targets (`mock.patch('pkg.mod.fn')`) resolved to SYMBOLs; anything unresolved becomes a gap.
- *Selection* (`cpg tests --since|--diff|--symbols`, pre-push hook, CI job, MCP): reverse CALLS, IMPORTS, INHERITS_FROM, ALIAS_OF and fixture edges from the changed-symbol set (from feature 6 in CI). Selected tests are grouped by reason: direct, transitive with hop count, included because of doubt. The doubt ledger uses feature 1's records. Changes to lockfiles, build config, conftest, fixtures or test config select broadly by rule.
- *Dial:* prove-safe, balanced, all. Automatic fallback to run-everything, with the reason printed and exit 3, when the graph is stale, files were skipped, or per-package recall in the touched region is below a threshold.
- *Gate* (10): the first release is explain-only. The backtest (`cpg tests audit --history N`: zero missed failures, each out-of-reach failure explained by a doubt entry or a fallback) is the only gate to enable skipping. The selected fraction is a reported figure, never a pass condition, and the fallback rate is reported beside it.
- *Extras:* `--explain <test>`, `--shard N/M`, deterministic JSON, selection time against estimated time saved; selection fraction written to feature 14's rows.
- *Reach* (F31): per function, test-reach count and non-test fan-in ("0 tests reach this; 3 gaps might"); `cpg untested --top N`. The same reverse-reach query serves feature 8's "referenced only by tests" line.

**User requirements.**
- R15.1 The system shall index test files as TEST nodes using configurable conventions and globs.
- R15.2 The system shall resolve fixture scoping, parametrization and string-based patch targets to SYMBOLs, recording anything unresolved as a gap.
- R15.3 The system shall include every test that could sit behind an unresolved edge and say so.
- R15.4 The system shall select broadly on changes to lockfiles, build config, conftest, fixtures or test config.
- R15.5 The system shall fall back to running every test, print the reason and exit 3 when the graph is stale, files were skipped, or recall in the touched region is below the configured threshold.
- R15.6 The system shall skip no test until the backtest has passed the configured bar of zero missed failures.
- R15.7 The system shall explain, for any test it would skip, why it was not reachable and which edges were checked.
- R15.8 The system shall report test reach per function, distinguishing "no test reaches" from "no test reaches, but N gaps might".

**Acceptance criteria.**
- AC15.1 Given test files indexed and a commit history, when `cpg tests audit --history 200` replays 200 commits, then it reports zero missed failures, and every failure outside static reach is explained by a doubt entry or a fallback with its reason. (10)
- AC15.2 Given a test using `mock.patch('pkg.mod.fn')` and a change to `pkg.mod.fn`, when `cpg tests --diff` runs, then that test is selected with reason "patch target"; if the string cannot be resolved, it is selected with reason "included because of doubt" and a gap is attached. (10)
- AC15.3 Given a changed file in a package below the recall threshold, or a stale graph, or skipped files, when `cpg tests` runs, then it falls back to run-everything, prints the reason and exits 3. (10)
- AC15.4 Given a `callers_of` target with only getattr-based callers, when selection runs, then the gap widens selection and the target is not reported as untested. (10)
- AC15.5 Given the backtest result, when the report prints, then median selected fraction and fallback rate are shown side by side, and neither is a pass condition. (10)

**Dependencies.**
- *Depends on* features 1, 2, 4 and 6.
- *Missing:* test indexing (the baseline index leaves tests out); fixture and patch modelling; the selector; the backtest.
- *Roadmap:* "test impact analysis" is a north-star runtime theme in `01-vision.md` §6; not in the analysis roadmap. A6 recall decides how often it falls back.

**Open disputes / dissent.**
- Whether the 30% median-selected target is reachable under conservative inclusion (05, 09, 11 doubt it). 10 made it a reported figure, not a gate.
- Whether test-reach numbers should ship before selection because they are useful even at low confidence (05).
- How much each persona will fund fixture modelling.

---

### 3.16 Incident triage: paste-a-trace with exposure, deploy heat and dependency drift

*Merged from F40, N112 and the deploy-tag slice of F22. 25 points, 13 backers. Champion: 11. Draft rank 12; the tally put it last.*

**Problem / user need.**
- 11 Incident responder: "This is my whole job at 2 a.m. I have a traceback and a half-known service." And: "A trace answered from a store that is behind the deployed SHA can point at the wrong function during an incident, which is worse than no answer."
- No other feature starts where an incident starts. Others did not object but did not fund it.

**Description.**
Paste a traceback, get resolved frames, who else is exposed, what changed lately, and a freshness check against the deployed commit, in under 2 s from a pre-built store.

**How it functions.**
- *First slice* (11): the deployed-SHA freshness gate and fail-fast on a missing store, shipped with feature 6's `cpg ready`, ahead of exposure, heat and drift.
- *Input:* `cpg trace < traceback.txt` and an MCP trace tool; Python and Node traces; container prefixes and absolute versus repository-relative paths normalised.
- *Freshness:* the first line compares the indexed commit with `--deployed-sha`; a mismatch prints a loud warning and exits with a distinct code, and no function is named as culprit. It never triggers a cold index and fails fast if the store is missing.
- *Frames:* deepest first; each shows its symbol, callers and callees one hop out, and exposure as a lower bound ("at least 7 entry points, 3 HTTP handlers, +2 possible via unresolved dispatch") listed by surface. An unresolvable frame (generated code, vendored code, line mismatch) prints UNRESOLVED with the reason and is never guessed.
- *Deploy heat:* last-modified commit, author and deploy tag from a git range (`--since-tag`, `--last-deploys N`); hops changed in recent deploys marked HOT.
- *Dependency drift:* external packages, internal modules and config the failing function transitively uses, flagged where the lockfile entry or source changed since the last good deploy.
- *Output:* `--json` with the gaps field; `--brief` gives a deterministic brief of at most about 30 lines citing file:line and the freshness stamp; `cpg delta` between deploy tags through the failing symbol (feature 6).
- *Latency:* under 2 s on a warm store.

**User requirements.**
- R16.1 The system shall compare the indexed commit with a supplied deployed SHA before any other output, and on mismatch shall warn on the first line, exit with a distinct code and name no culprit.
- R16.2 The system shall fail fast with a repair command when no store exists, and shall never start a cold index.
- R16.3 The system shall map every Python or Node frame to its enclosing symbol after path normalisation, or print UNRESOLVED with a reason.
- R16.4 The system shall report exposure as a lower bound with entry points grouped by surface and the gap count.
- R16.5 The system shall mark hops changed within a given deploy range as HOT with commit, author and tag.
- R16.6 The system shall flag dependencies whose lockfile entry or source changed since the last good deploy.
- R16.7 The system shall answer in under 2 s on a warm store and provide JSON and a brief of at most about 30 lines.

**Acceptance criteria.**
- AC16.1 Given a store one commit behind the deployed SHA, when `cpg trace < traceback.txt --deployed-sha <sha>` runs, then the first line is a stale warning naming both commits, the exit code is the staleness code, and no function is named as culprit. (11)
- AC16.2 Given a real past traceback whose culprit hop changed in the last deploy, when `cpg trace` runs, then every frame resolves or prints UNRESOLVED with a reason, the culprit is HOT with its commit and author, and exposing entry points are listed as a lower bound with the gap count, in under 2 s. (11)
- AC16.3 Given a traceback with a frame in vendored code, when it runs, then that frame prints UNRESOLVED with the reason and no wrong function is named. (11)
- AC16.4 Given two deploy tags where a function gained a new callee, when `cpg delta` runs through that function, then it lists the new callee edge and nothing unrelated, and a renamed helper shows as one moved symbol. (11)

**Dependencies.**
- *Depends on* features 1, 4 and 6 (warm store, `cpg ready`).
- *Exists today:* file:line to METHOD mapping in the graph; reverse reach; FalkorDB persistence.
- *Missing:* trace parsing; per-deploy-tag stores; git-hunk join; lockfile drift.
- *Roadmap:* "incident stack traces mapped to code paths" is a north-star theme (`01-vision.md` §6); not in the analysis roadmap.

**Open disputes / dissent.**
- Single-persona funding: nobody objected, but only 11 funded it substantially.
- Joining runtime error rates (from F22) is excluded.

---

## 4. Cross-cutting requirements

These came up under many features. They should be written once, as shared contracts, rather than restated per feature.

- **X1. Honesty about unresolved code.** No feature may fold an unresolved site into a resolved, safe, migrated, dead or zero count. Unresolved means include (test selection), possible (taint), maybe (migration), UNKNOWN (dead code), or cannot-judge (rules). Counts with gaps in scope are lower bounds. This generalises the roadmap's trust rule "when the edges it needs are unresolved, the report counts them instead of guessing".
- **X2. One result envelope and three states.** FOUND, NONE FOUND (complete within scope), COULD NOT FOLLOW, worded identically in MCP, CLI, editor and reports (feature 1).
- **X3. Freshness stamps.** Every answer says how fresh the graph is and whether it includes the caller's last write; a stale answer is labelled, never presented as current. Freshness at the pager also means indexed commit versus deployed commit (features 6, 16).
- **X4. Stable ids and determinism.** Findings, gaps, usage rows, manifest entries and trend rows carry structural ids. The same commit yields byte-identical output. One canonical serialisation is shared (feature 2).
- **X5. One definition per concept.** One exported-surface definition (features 3, 5, 8, docs linter); one doubt taxonomy (features 5, 7, 8, 10); one compatible-versus-breaking classifier (features 4, 7, 9); one consumer-attribution query (features 4, 5, 7); one SCC and edge-pricing library (features 7, 10); one renderer (feature 13); one security config (feature 12); one reverse-reach test query (features 8, 15). The risk guarded against is two implementations disagreeing about the same symbol.
- **X6. Plain-language reasons and declared scope.** Every gap kind has a one-sentence explanation a non-engineer can read. Every report has a "What this does not cover" section, even when empty, naming languages, services, file types and, for consumer views, external consumers.
- **X7. Analysis tier stated.** Every output that depends on a flow tier says which tier answered ("call graph only", "intra-function only") and never shows green, cleared or COVERED on code that tier could not judge.
- **X8. Exit-code contract.** 0 clean, 1 new findings, 2 usage or config error, 3 graph unverifiable or incomplete, stated in text as well as code (feature 2). Today's `cpg analyze` uses exit 3 for findings, so adopting this needs an owner decision.
- **X9. Bounded for agents, complete for audits.** MCP answers obey token caps (about 120 tokens of envelope, about 400 per receipt) and sample gap records; the exact count is never sampled. Reports and exports carry complete lists or a content-hash reference to them.
- **X10. Silence only when nothing changed.** PR and save-time surfaces say nothing when the structure did not change, but still export their machine-readable artifacts.
- **X11. Foundations ship with their first consumer.** Features 1, 2 and 6's store are not standalone programs; each lands with the feature that first uses it (05, 08, 11, 12).
- **X12. Stub labels.** No PASSTHROUGH or SEAT stage is presented as working (`CLAUDE.md` hard rule; restated by 14 for the register).
- **X13. Every number drills down.** Each count, score and verdict expands to file:line and the query that produced it.

## 5. Moonshots and cut or deferred features

| Item | Outcome | Why |
|---|---|---|
| F22 Temporal graph time machine | Cut as specified | Named most overrated by nine personas (02, 03, 04, 05, 07, 09, 12, 13, 14) and second by five more. Needs per-commit snapshots, edge-level blame and runtime joins. Its useful slices moved: deploy-tag path diff into features 6 and 16, per-commit history into feature 14, surface diff between tags into feature 5. |
| F18 Living mentor with fog-of-war | Cut | Needs per-user visit tracking, which is personal data; gamified; unfunded (05, 06, 11, 14, 15 called it overrated). |
| F25 What-if overlay | Deferred | A real edit plus feature 9's delta gives ground truth (01, 12). 06 keeps a narrow move and rename slice as a possible late phase of feature 9. |
| F26 Behavioural twin and parity oracle | Deferred | Needs interprocedural flow and runtime traces; no Round 3 backing. |
| F38 Adversarial attacker and defender agents | Deferred | Needs CFG branch conditions and interprocedural flow; unfunded. |
| F39 Signed per-release attestations | Signing and deploy gates deferred | 03 and 14 conceded. The kernel (content-addressed per-release snapshot of register and gaps, graph hash, determinism check) folds into features 2, 6 and 14. |
| F20 Graph-grounded review agent | Deferred | Until feature 6 meets its false-alarm bar (07's own amendment). It composes features 1, 4 and 6. |
| F06 Ask-the-codebase | Not a separate build | Its citation, freshness, completeness and "cannot determine" contract became feature 1's envelope. |
| F03 Plan check | Folded | A mode of feature 4. |
| F05 Pattern twin | Folded | Phase 2 of feature 11, structure only. |
| F13 Seam finder | Folded | `cpg seams` in feature 10; the drag-boundary UI is deferred. |
| F14 Wiki and ADR drift parsing | Cut | Fragile (02 conceded); replaced by claims in feature 3; the renderer is kept in feature 13. |
| F28 Docs-drift linter | Deferred | Last phase of feature 5; single backer (04). |
| F29 Living documentation compiler | Deferred | Its reference layer can later be built from feature 5's manifest; flow sections wait for interprocedural flow. |
| F31 agent test-gap briefs, F32 mutation triage, F33 co-failure overlay | Deferred | Behind feature 15. Reach numbers ship inside feature 15; the backtest replaces F33 as the gate. |
| N081 Convention glossary | Deferred | Until after feature 11's phase 2 (08's amendment); single backer. |
| N141 Audit evidence bundle | Deferred | A thin wrapper once feature 12's register and feature 1 exist. |
| N111 `cpg ready`, N112 incident brief, N131 determinism self-check, N021 claims, N022 coverage scorecard | Folded | Into features 6, 16, 2, 3 and 1 respectively. |

## 6. Consensus and dissent

**Who endorsed.** All 15 personas endorsed the moderator's draft as a whole in Round 4. Every persona put points on each of the top ten features. Feature 1 drew between 16 and 25 points from every persona, the broadest support of any entry. The narrowest backing below the top ten: security spine (11 backers), test selection (11), trace and tour (12).

**What the endorsements were conditional on.** Most endorsements came with a sequencing condition rather than an objection to the order:
- 01 and 05: the impact receipt ships right after feature 1's first cut, not after features 2, 3 and 6.
- 02, 07 and 14: feature 1 ships in two cuts, provided every output names which gap kinds it covers (14's condition).
- 13: feature 2's first release includes the determinism self-check and the exit-code contract.
- 04 and 12: the surface manifest ships independently and early; 06 and 15: the attribution query ships first. Unresolved (section 3.5).
- 07: the PR gate ships without waiting for feature 5, and only after shadow mode with zero false alarms.
- 08: the trace ships right after feature 1 without waiting for claims.
- 11: incident triage's freshness gate is its first slice.
- 14: an early slice of missing-guard queries plus the store inventory, right after feature 3.
- 15: the migration ledger is built in parallel with feature 6, not after it.

**Strongest unresolved objections.**
1. *Infrastructure versus visible value.* The top of the ranking (features 1, 2 and 6's store) is infrastructure no user sees on its own. 05, 08, 11 and 12 pushed to ship each piece only with its first consumer so it does not become a standalone program.
2. *Conservative honesty may collapse usefulness.* On Python repositories where method calls are unresolved (A6 not done), "unresolved means include, possible or cannot-judge" can turn test selection into run-everything, dead code into all UNKNOWN, and the register into mostly CANNOT JUDGE. The per-package coverage scorecard is the agreed way to state that limit, not a fix for it.
3. *Data-flow ambition versus what exists.* 03 and 14 still rank taint and the personal-data register first for themselves. The compromise (missing guards and degraded provenance now, inventory next, taint later, tier stated everywhere) was accepted reluctantly.
4. *Heuristics versus a zero-false-positive bar.* Cut pricing, composite ranks and centrality-ordered tours are heuristics seniors will dispute (09, 11). Mitigation: certain and uncertain tiers, visible weights and components, and drill-down queries for every number.
5. *Single-persona features with high stakes.* Incident triage (11), test selection (10), docs drift (04) and the tour (08) are kept, but their backing is narrow and recorded as such.

**Tensions that shaped the ranking.**
- *Bounded agent output versus complete audit output* (01 versus 14): settled as bounded in MCP, complete in reports, exact count always.
- *Edit-time versus CI-time users:* features 9 and 11 need a live watcher and give headless CI nothing (13); features 6 and 14 do nothing in the editor. The shared envelope and the versioned store are what tie the two together.
- *One engine versus many features:* repeated pressure to merge, listed in X5.

## 7. Implications for the roadmap

Read against `docs/outline/13-analysis-roadmap.md` (A0-A11) and the code as of commit `f6515be`.

**Where the ranking agrees with the roadmap.**
- *A6 before A7.* The roadmap holds dead code and change impact until method calls resolve, because "with a third of calls linked, most dead-code findings would be false". The debate reached the same conclusion from the user side: the dead-code court may only issue "certainly dead" once recall is measured, and impact receipts keep unresolved reach in its own bucket. Thin versions can ship before A6 because they degrade honestly; A6 is what makes them useful.
- *A11 last.* The roadmap puts interprocedural flow and taint after A10 and A6. The debate, against its two security personas, sequenced taint and the personal-data register last too.
- *Trust rules.* The roadmap's "a finding that depends on resolution says so... the report counts them instead of guessing" is the seed of feature 1. The debate promotes it from a rule to the top-ranked feature.
- *A9 and the envelope.* The MCP envelope already carries `status`, `partial`, `stale_nodes`, `truncated` and `not_ready`. Feature 1 extends it (gaps, three states, `includes_last_write`) rather than replacing it.

**Where the ranking departs from the roadmap.**
1. *A trust foundation the roadmap does not list.* Features 1 and 2 (gap records, three states, coverage scorecard, fingerprint ids, baseline, suppressions, determinism self-check) have no milestone. The ranking implies a trust milestone right after A2 and before A7, because every later finding and gate depends on it.
2. *Exit codes.* Today `cpg analyze` exits 3 when a finding is a warning or error (decision 157a). The debate's contract uses 1 for new findings and reserves 3 for an unverifiable graph. This needs an owner decision before feature 2 ships.
3. *Layer rules move up.* A8 lists layer rules as open, pending an owner decision against the charter's "persisted layer rules" non-goal. The ranking puts the rule engine third. The owner needs to decide whether rules as configuration compiled to queries fall outside that non-goal (13's position) before feature 3 starts.
4. *Change impact moves earlier.* A7 sits behind A6 in the roadmap. The ranking puts the impact receipt fourth and asks for a thin version right after feature 1. That is feasible because `path_between` already has an impact reach mode; until A6 lands, much of a Python receipt will be in the unresolved bucket, and the receipt must say so.
5. *A8 architecture metrics rank low.* Communities, centrality and betweenness show up only inside the debt queue (rank 10) and the tour (rank 13). The ranking suggests A8 matters less as a milestone of its own than as a library for those two features.
6. *A10 is ahead of the demand.* The statement tier (CFG, dominators, CDG, statement-level REACHING_DEF, and the `unreachable-code`, `constant-condition` and `always-raises` rules) is being built in its own lane. No persona ranked those reports. A10 still earns its place as the substrate for value provenance (feature 12), branch-aware guard checks, and ordered trace steps (feature 13), but the ranking argues it should not take capacity from the trust foundation.
7. *New infrastructure the roadmap does not mention:* a portable, version-stamped, commit- and tag-keyed store artifact (feature 6); test indexing, which the baseline index leaves out (features 7, 8, 15); entry-point detection and configuration (features 11, 12, 13); one exported-surface configuration (features 3, 5, 8), which A7 already implies with "exported package surfaces"; a string-literal index over non-code files (feature 8).
8. *The twelve-tool MCP cap.* The MCP server has twelve tools today (`graph_status`, `find_symbol`, `symbol_details`, `file_outline`, `list_files`, `wait_for_ready`, `callers_of`, `callees_of`, `imports`, `importers`, `path_between`, `query_cypher`), and findings already arrive without a thirteenth. The ranked features propose at least eight more MCP entry points (gaps, `impact_of`, `context_pack`, `is_dead`, `remaining_uses`, surface or usage, trace, origin). Following the precedent of impact as a `path_between` mode, most can be modes of existing tools; otherwise the cap needs an owner decision.
9. *A3 matters more for consumer views.* Feature 5's consumer matrix must state in its header whether TS and JS consumers are resolved, so A3's completeness bears directly on rank 5.
10. *History stays out of the graph.* Features 6 and 14 add stored artifacts and append-only rows. They fit the vision's "graph stays a cache" only if they live beside the cache as rebuildable CI or repository files, never as graph state. That is how the debate specified them.

**A sequence the ranking implies.** Not a decision, a reading of the conditions above:
- *Now:* feature 1 cut 1, then feature 2 phase 1 together with feature 3's first three rule kinds; the thin impact receipt (feature 4); the surface manifest (feature 5 phase 1); the dead-code court in its UNKNOWN-by-default form (feature 8); the trace (feature 13).
- *Alongside or after A6:* feature 5's attribution query; features 7 and 9; the full impact receipt; feature 6's store and PR gate with shadow mode; feature 12 phase 1 and the inventory.
- *After A8 and with the store in place:* features 10, 11, 13's tour, 14 and 16.
- *After test indexing, fixture modelling and a passing backtest:* feature 15 may skip tests.
- *After A11:* feature 12 phase 3.
