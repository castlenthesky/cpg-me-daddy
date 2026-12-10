# cpg developer experience: debate record

A record of a four-round debate among 15 personas about how cpg should be installed, first run, used daily, adopted by teams, upgraded and recovered. Positions are condensed from each persona's own statements. Nothing here is a new position.

## Introduction

### Method

1. Round 1. Each persona described its setup, today's friction, an ideal journey and ideas, and critiqued a strawman plan (hero: developer plus coding agent). The ideas were merged into a catalog of 36 items (D01-D36) plus two late additions (N09, N14).
2. Round 2. Each persona spread 100 points over the catalog, wrote a spec and acceptance test for its top items, named a deal-breaker and voted on Q1-Q5.
3. Round 3. Personas challenged each other, defended, conceded, amended specs and revised their points and votes.
4. Moderator's draft. A 16-rank plan, five decisions and a cut/deferred list.
5. Round 4. Each persona endorsed or objected, wrote acceptance criteria, allocated points over the 16 draft ranks, voted again and gave a closing statement.

Gap codes cited by personas: G1 nothing published, G2 Rust build and only two native platforms, G3 Node >=24, G4 every launch re-indexes, G5 editor and agent build two graphs, G6 no onboarding, CI action or packaged extension. Other codes: A6 receiver typing, A7 impact_of, A8 layer rules, S8 index-time budget (10 min per 100k lines), PR3, PR6, PR7 charter principles.

### Personas

| # | Persona | Core need | Stated deal-breaker (short) |
|---|---|---|---|
| 01 | Coding agent | Zero-toolchain install, bounded self-describing answers | Silently missed caller or stale answer after own write |
| 02 | Software architect | Ranked, true top 10; rules in CI | Resolver gap shown as an architecture finding |
| 03 | Security reviewer | Offline guarantee, gap ledger, own sources/sinks | Wrong bare "no path" |
| 04 | Documentation specialist | Public surface, surface diff, stable diagrams | Silent incomplete surface |
| 05 | Feature developer | Cursor-centred impact, where-does-X-live | Silently missed caller |
| 06 | Refactoring engineer | module/seams/dead/check-move, session delta | False "certainly dead" |
| 07 | PR reviewer | In-place PR comment, silent on boring PRs | Wrong or noisy bot comment |
| 08 | New hire | Marketplace install, package map, tour | Hairball or confident wrong picture |
| 09 | Tech lead | History, trend, baseline ratchet | Disputed numbers or churned ids |
| 10 | Test engineer | Safe test selection, shadow evaluation | A skipped test that would have failed |
| 11 | Incident responder | Stack trace in, graph already exists | Cold or stale graph not announced |
| 12 | Library maintainer | Usage table per symbol per consumer | Missed consumer |
| 13 | CI pipeline | Baselines, stable ids, exit-code contract | Id churn or non-determinism |
| 14 | Compliance auditor | Audit report with mandatory not-covered section | False COMPLETE coverage |
| 15 | Migration engineer | migrate verb: surface, waves, remaining count | Wrong "done" or wrong order |

### The decisions

| Q | Decision | Options |
|---|---|---|
| Q1 | Primary install channel | (a) npm package, (b) single self-contained binary, (c) VS Code extension first, (d) other |
| Q2 | Platform reach | (a) wasm fallback for every other platform now, (b) prebuild more native targets, no fallback, (c) stay on two platforms |
| Q3 | Shared engine | (a) reopen the daemon non-goal, one engine per workspace, (b) separate engines sharing only a disk cache, (c) keep today |
| Q4 | Onboarding hero | (a) developer plus coding agent, (b) VS Code developer, (c) terminal developer, (d) CI/team adoption |
| Q5 | Audience next quarter | (a) public release, (b) private alpha with a few teams, (c) owner only |

## Round 1: setups, friction, ideal journeys

Common friction today (shared by almost every persona): no published package (G1); Rust/cargo needed to build the addon (G2); Node >=24 (G3); NativeParserLoadError on Windows, Intel Mac and Linux ARM with no fallback (G2); every launch re-indexes, up to 10 minutes per 100k lines (G4); editor and agent build separate graphs (G5); no `cpg init`, hand-edited MCP config, F5 into an Extension Development Host (G6); core questions need hand-written Cypher.

### 01 Coding agent

- Setup: autonomous agent (Claude Code, Codex, Cursor) in a human's repo or cold cloud sandbox/CI container. Shell and MCP only, no editor, no Rust, maybe no Docker or sudo, cannot answer prompts, no memory between sessions, a few hundred tokens per answer.
- Friction: never discovers cpg (G1); toolchain install is a hard stop; hand-written absolute-path MCP entry, silent failure when wrong; first `graph_status` may be not ready with no ETA; editor plus agent build two graphs; method calls unresolved so `callers_of` undercounts and no answer states it; no single what-breaks answer (A7); no freshness stamp after its own write; every fresh sandbox re-indexes.
- Ideal: `npx cpg init --agent` or `claude mcp add cpg -- npx -y cpg mcp` in under 30 s with wasm fallback; `graph_status` under 1 s with progress and `partial: true`; every answer has `fresh_at`, `partial`, `unresolved` (count plus top sites) and `more` cursor; `impact_of` under 400 tokens; `wait_for_ready(after_write=true)`; one shared engine per workspace; `cpg_doctor` as a tool even when broken; `cpg bench-agent`.
- Critique of the strawman: right on Q4(a) and Q2(a); needs a non-interactive, machine-readable path since cards are human-only; npm first then binary; Q3(a) is central (b as fallback); the AGENTS.md block must not promise impact_of before it ships and must state the method-call undercount; needs bounded envelope, after-write wait and S9 measurement. Q5(b).

### 02 Software architect

- Setup: principal engineer, managed laptop, no Docker or Rust, Node 20/22, monorepo of a few hundred thousand lines, team of 6-15 who follow only rules that fail a build; about 30 minutes of goodwill.
- Friction: no install path (G1, G2, G3); first run on 300k lines could use up the whole budget; re-index every run; unranked output is the 2,000-warning list; layer rules are a charter non-goal; no scoped slide-ready view; no CI action, baseline or SARIF.
- Ideal: `npx cpg@latest analyze` in about 60 s; first-look card with a certainty-tagged ranked Top 10 and coverage; `cpg rules init` / `cpg check` with quoted import lines; `cpg view <subsystem>` stable SVG; weekly 3 s warm run with diff; action with baseline and SARIF; suppressions need reason and expiry; `cpg explain`; `cpg brief` one-page report.
- Critique: wrong hero for me (Q4 should lean to team enforcement); top three findings too few, need ten; rules must be in the journey (reopen charter section 6); no scoped view; finding stability across upgrades; `cpg explain`. Q1 npm then binary, Q2(a), Q3(b), Q5(b).

### 03 Security reviewer

- Setup: AppSec contractor on client laptops, no admin, often Intel/Windows, NDA code so any network call is a hard stop; 15 minutes to decide.
- Friction: no package; bun, Rust, Node 24 prerequisites; no persistence without Docker; two graphs; no configurable sources, sinks, sanitisers; call recall about a third with no declared unresolved count; taint (A11) not shipped; no signed release, checksum or SBOM.
- Ideal: signed checksummed binary or wasm package, "no network calls, no telemetry" printed first; first-look card with coverage scorecard and detected entry points and sinks; `cpg taint`, `cpg missing --calls require_auth`; `.cpg/security.yaml`; rule files as audit artifact; SARIF plus markdown evidence; `cpg prove` and `cpg why-not`.
- Critique: the gap ledger is the product; configurable sources/sinks missing; init must not write to someone else's repo (dry-run, reversible); the hand-off artifact is the rule file plus evidence pack; PR7 must be on screen and verifiable; release notes must name finding changes; redaction preview for feedback; be honest that taint is not shipped. Q1(a) with binary second, Q2(a), Q3(a), Q5(b).

### 04 Documentation specialist

- Setup: technical writer on Mac/Windows, no Rust, Node 20/22, no admin; uses an assistant with MCP; will not write Cypher; 15 minutes of patience.
- Friction: cannot install; no `cpg init`; no public-surface definition, no release diff, no Mermaid export; no CI check for stale docs.
- Ideal: one pasted MCP JSON block, under 2 minutes; first-look card in plain language with public API counts and docstring gaps; `cpg surface` table/JSON; `cpg surface diff v2.3 v2.4`; `cpg flow ... --format mermaid` with dashed unresolved hops; committed surface baseline and a `cpg docs-check` drift gate; versioned output formats.
- Critique: card should adapt to goal; no concept of public surface, release diff or diagram; init must be read-only toward the repo; output stability belongs in the contract. Q1(a), Q2(a), Q3(c, indifferent), Q5(a or b, volunteers as alpha user).

### 05 Feature developer

- Setup: mid/senior engineer on a 6-12 person team, VS Code, Node 20/22, mixed OS team, uses a coding agent; 10 minutes of patience, no Docker for a trial.
- Friction: nothing to install; no .vsix; no first-look card; no cursor-centred view; re-index every morning; two graphs; impact only via Cypher; cannot tell stale from partial from unresolved.
- Ideal: one-click Marketplace install with bundled engine and wasm fallback; status bar progress, partial callers within 5 s; cursor-centred impact lens, inline notes within 2 s of save; ticket-to-file finder (`cpg where`); one engine per workspace; a local "did this make my agent better" receipt.
- Critique: editor should be first-class (extension at npm priority); cursor-centred view is the product; nothing answers where does feature X live; Q2(a); Q3(a); Q5(b); 60-second target conflicts with S8; init must preview AGENTS.md edits.

### 06 Refactoring engineer

- Setup: senior engineer splitting a 3,000-line Python module, Node 22, Linux/Mac, VS Code plus agent, solo on the refactor.
- Friction: no install; five core questions (importers by name, seams, dead code, post-step check, progress) are Cypher or unanswered; no confidence on negatives; re-index per launch; no before/after diff.
- Ideal: `cpg module`, `cpg seams`, `cpg dead` (certainly vs possibly used with reason), `cpg check-move`, `cpg refactor start` session with delta and PR summary; honest coverage on every answer; one engine with warm cache.
- Critique: aha moment is the usage map, not findings; needs named verbs; negative claims need stated confidence; baseline is a personal short-lived snapshot; Node floor should be a decision. Q1(a), Q2(a), Q3(a or b), Q5(b).

### 07 PR reviewer

- Setup: reviews 4-8 PRs a day in the GitHub web UI, will not clone, build or learn a CLI; tech lead can add a workflow file.
- Friction: nothing to find or install; no base-vs-head diff; `analyze` exits 3 on old debt; no PR comment; no changed-symbols entry point for a review agent; cannot tell no impact from tool failure.
- Ideal: `uses: cpg/pr-check@v1`; one comment edited in place, silent on boring PRs; structural diff capped at five items ranked by surprise; confidence labels; unparsed files announced; review agent via MCP (`changed_symbols`, `impact_of`, `structural_diff`); reaction-driven noise budget; tool errors neutral.
- Critique: hero is not me; CI is first not step 4; structural diff missing; Action before wasm and daemon; fork PRs and cache on ephemeral runners. Q1(d), Q5(b).

### 08 New hire

- Setup: two weeks in, managed laptop, Marketplace-only extensions, Node 20/22, no time for onboarding; 10 minutes before asking a senior.
- Friction: undiscoverable; cannot build; no way into own VS Code window; first index silent; no package map or entry points; Cypher.
- Ideal: Marketplace extension with bundled engine and wasm fallback; "Start here" card with package map, entry points, central modules; package-level map and "follow this request" path; one-click agent connect; `onboarding.md` and "does the wiki lie" drift report; privacy line before first run.
- Critique: picture-first, agent second; findings do not orient; PR6 requires named scoped views; Node 24 unmentioned; Q1(a+c), Q2(a), Q3(a), Q4(b), Q5(a).

### 09 Tech lead

- Setup: leads 12 engineers, reads in GitHub web UI, 30 minutes a week for tooling; needs numbers and a trend for planning docs and a monthly slide.
- Friction: cannot install; no history so no trend (main reason to care); `analyze` exits 3 on warnings; no stable ids; FalkorDB needs Docker.
- Ideal: CI-first via `uses: cpg/action@v1`; health card per package with confidence tiers; per-merge JSON summaries on an orphan branch; trend page and weekly digest; baseline ratchet, CODEOWNERS roll-up; upgrade diff of metrics and marked discontinuity; refactor scoreboard.
- Critique: wrong hero; CI is step 1; silent on Node 22; first-look card built for developers; history missing; Q1(b) binary plus Action, Q3 irrelevant, Q5(b).

### 10 Test engineer

- Setup: SDET owning strategy for a monorepo with a 40-minute suite; GitHub Actions hosted runners, Node 20/22; team adopts gates only if they never flake.
- Friction: cannot install on runners; tests excluded from the graph; no diff-to-test-ids; no unresolved count so no safe selection; re-index per job costs more than it saves; no ranked untested hot functions.
- Ideal: `cpg tests --since main --format pytest|vitest|github-matrix`; unresolved edges widen the set, conftest/fixture/config changes run all; `cpg init` detects and offers to index tests; `cpg gaps`; `--evaluate` shadow mode reporting missed failures (target zero); safe failure is run everything.
- Critique: strawman never indexes tests; no tests or gaps verb; CI gate defaults wrong for selection; nothing measures misses and time saved. Q1(a), Q2(a), Q3(b), Q4 should include CI.

### 11 Incident responder

- Setup: on-call, minutes to act, may never have cloned the service, no install allowed during an incident.
- Friction: nothing published; cold index of up to 10 minutes; no verb accepts a stack trace; git not joined to the graph; no freshness on answers.
- Ideal: owner sets up on a calm day; CI builds a sha-keyed snapshot per deploy; `cpg pull` in about 5 s; `cpg trace` resolves frames, entry points and changed-since-deploy; every answer carries freshness and confidence line; `cpg incident` one-screen brief; no silent rebuilds.
- Critique: hero is the wrong user; wants Q4(d); daemon irrelevant (Q3b); needs a trace input and git join; trust must be on each answer; Q5(b).

### 12 Library maintainer

- Setup: platform-SDK maintainer, 100k+ line monorepo, about 40 consuming apps, managed Mac, Node pinned, no Docker; needs tables for RFCs.
- Friction: cannot install; per-symbol per-consumer usage is Cypher only; method-call usage (A6) and TS consumers (A3) missing; no coverage statement; no export format.
- Ideal: `npx cpg usage packages/platform`; `cpg init` asks which package is the public surface; `cpg usage --by consumer --format md`, `--internal-reach`, `--unused`, `cpg migrate-order`; reports state blind spots; `usage --explain`; deprecation-campaign mode.
- Critique: wrong hero; strawman has no public surface or consumer grouping; unrequested AGENTS.md writes would annoy; missed-consumer explainer is a gating feature. Q1(a), Q2(a), Q3(b), Q4(d), Q5(b).

### 13 CI pipeline

- Setup: GitHub Actions ubuntu-latest, fresh container, 3-5 minute budget, repo with hundreds of old violations; gives up on nondeterminism, churning ids, builds from source.
- Friction: nothing to install; Rust compile every run; Node 24; cold index exceeds budget; `analyze` exits 3 on old debt and on tool failure alike; no SARIF; no rules home; no versioning story.
- Ideal: `uses: cpg/action@v1` pinned, checksummed prebuilt binary; `cpg baseline init` with stable ids; documented exit codes (0 clean, 1 new findings, 2 config, 3 tool failure, 4 unsupported platform); `--check-determinism`; SARIF/JSON/JUnit; rules as config with expiring suppressions; ratchet mode; doctor printed on exit 3.
- Critique: baselines and stable ids are the entire product; exit-code semantics; determinism; cold-start target; suppressions; init should offer CI workflow and baseline. Q1(b), Q2(a), Q3(b), Q4(d), Q5(b).

### 14 Compliance auditor

- Setup: privacy officer on a locked Windows laptop; never installs; needs a document an external auditor will accept with file:line evidence and a stated not-covered list.
- Friction: cannot install; no field-level questions (A11/U11.7); agent prose has no coverage section; no report export or version stamps; not reproducible.
- Ideal: `cpg trace --field user.email --report audit.html`; plain-English summary, sinks grouped by kind, mandatory "what this report does not cover"; `personal-data.yaml` reviewer-signed catalogue; CI evidence pack per release tag, diffable; `cpg attest` bundle; INCOMPLETE report on failure.
- Critique: invisible by design; coverage must be a hard contract on every answer; output formats are developer-only; silent cache rebuild is the wrong default. Q1(b)/CI artifact, Q2(a), Q5(b).

### 15 Migration engineer

- Setup: staff engineer on a months-long Flask-to-FastAPI move in a 200-400k line mixed monorepo; mixed OS team; Node 20/22; needs a weekly burn-down.
- Friction: cannot install or share; surface via Cypher only; wrapper-mediated uses unresolved; no topological order; no stored count or baseline; no no-new-uses rule; agent plus VS Code index twice.
- Ideal: `cpg migrate flask` giving surface (including wrapper chains), waves with cycle groups, uses by kind and an unresolved footer; `cpg migrate status`; ratchet via `cpg migrate check --baseline` in an Action; freshness stamps and "confirmed zero" receipts; `cpg migrate rehearse --wave 1`.
- Critique: generic card misses a named-target audit; baseline must count down; aggregate not per-edit impact; wants Q3(a), Q4(d)/(a) hybrid, Q5(b), a spot-check kit listing least-certain edges.

## The catalog (merged ideas)

| ID | Area | Item | Fixes |
|---|---|---|---|
| D01 | install | Zero-toolchain npm package: prebuilt binaries as optional dependencies plus tree-sitter wasm fallback | G1, G2 |
| D02 | install | Lower the Node floor to 20/22 or make the runtime irrelevant | G3 |
| D03 | install | Self-contained single binary (curl, Homebrew, release asset) | G1-G3 |
| D04 | install | Per-platform VS Code Marketplace/OpenVSX extension with bundled engine | G1, G2, G6 |
| D05 | install | Official GitHub Action and plain `cpg ci` | G1, G2, G4, G6 |
| D06 | install | Verifiable trust bundle: offline guarantee, signed releases, checksums, SBOM | G1 |
| D07 | install | Docs site leading with real output and role tabs | G1, G6 |
| D08 | first-run | `cpg init`: detect, non-interactive, every write previewed and opt-in | G6 |
| D09 | first-run | One-line agent registration and an honest generated AGENTS.md block | G5, G6 |
| D10 | first-run | Progress with ETA, partial results flagged | G4 |
| D11 | first-run | First-look card with coverage scorecard as prominent as findings | G6 |
| D12 | first-run | Goal-adaptive first look | G6 |
| D13 | first-run | Ranked, certainty-tagged Top 10 with zero-false-positive intent | G6 |
| D14 | team-ci | Baselines with stable, versioned finding ids, green on day one | G6 |
| D15 | daily | Content-hash disk cache under .cpg/, restorable by CI | G4 |
| D16 | daily | One engine per workspace attached by every front door | G4, G5 |
| D17 | cross-cutting | Self-describing answer envelope on every CLI and MCP response | G5 |
| D18 | cross-cutting | Negative answers are never printed bare | n/a |
| D19 | daily | After-write freshness wait | G5 |
| D20 | daily | impact_of plus cursor-centred editor impact lens | n/a |
| D21 | daily | Task-named verbs instead of Cypher | G6 |
| D22 | daily | Scoped, deterministic pictures: package map, subsystem view, request path, Mermaid flow | n/a |
| D23 | daily | Ticket-to-file feature-word finder | n/a |
| D24 | daily | Refactor and migration sessions: snapshot, delta, rehearsal | n/a |
| D25 | daily | `cpg trace` and incident mode | n/a |
| D26 | team-ci | Architecture rules as reviewable config, reasoned expiring suppressions | G6 |
| D27 | team-ci | PR structural-diff comment, edited in place, silent on boring PRs | G6 |
| D28 | team-ci | Versioned exit-code and output contract with tested determinism | G6 |
| D29 | team-ci | History in CI: summaries, ratchet, burn-down, trend page | G4, G6 |
| D30 | team-ci | CI-built graph snapshot per commit/deploy, `cpg pull` | G4 |
| D31 | team-ci | Safe-by-construction test selection with shadow-mode evaluation | n/a |
| D32 | team-ci | Commit-stamped report artifacts for non-users | G6 |
| D33 | upgrade-failure | `cpg doctor` everywhere | G2, G3, G6 |
| D34 | upgrade-failure | Explain and why-not for any finding, path or count | n/a |
| D35 | upgrade-failure | Upgrades that never silently change answers | G4 |
| D36 | cross-cutting | Measure whether cpg helps: agent bench, session receipt, noise budget | n/a |
| N09 | new (09) | Planning-doc export with stated confidence | |
| N14 | new (14) | Reviewable, versioned personal-data source and sink catalogue | |

Friction themes the catalog responds to: Rust build as the first give-up point; nothing published; Node >=24; no fallback on Windows, Intel Mac, Linux ARM; re-index on every launch; two graphs; no onboarding; Cypher-only questions; invisible unresolved calls; `analyze` exits 3 on old debt and tool failure alike; hero and card that serve only developers; unpreviewed writes to AGENTS.md/CLAUDE.md; silent version-to-version changes; no non-interactive path for agents and CI.

## Round 2: positions, tally, votes

Each persona's top items, points and deal-breaker.

| Persona | Top allocations | Deal-breaker |
|---|---|---|
| 01 Coding agent | D17 30, D18 20, D01 15, D09 15, D19 10, D20 10 | Caller list or "dead" answer that silently leaves out a call site; stale after own write |
| 02 Architect | D13 28, D26 24, D18 16, D01 14, D22 10, D14 8 | Resolver gap in top ten, or wrong "no violations" |
| 03 Security | D06 25, D18 25, D21 20, D34 15, D01 10, D33 5 | Wrong bare negative; any network call from client code |
| 04 Docs | D01 24, D21 24, D22 18, D11 14, D08 10, D10 10 | Silent incomplete surface; diagram that changes without code change |
| 05 Feature dev | D20 26, D01 18, D04 16, D19 14, D09 14, D18 12 | Silently missed caller |
| 06 Refactoring | D18 28, D21 22, D24 18, D15 16, D01 10, D02 6 | One false "certainly dead"; full re-index per commit |
| 07 PR reviewer | D27 35, D05 20, D14 15, D13 10, D18 10, D30 10 | Wrong or noisy bot; check needing local re-index |
| 08 New hire | D22 25, D01 18, D04 17, D10 15, D11 13, D23 12 | Hairball or confident wrong picture; Cypher-only |
| 09 Tech lead | D29 26, D14 18, D13 14, D05 16, D01 14, D35 12 | Disputed numbers or upgrade-shifted counts; gate failing on old debt |
| 10 Test eng | D31 35, D01 20, D15 15, D08 10, D28 10, D17 10 | A skipped test that would have failed; selection slower than the suite |
| 11 Incident | D25 28, D30 24, D17 18, D01 15, D33 15 | Cold or stale graph not announced |
| 12 Library | D21 28, D18 22, D01 18, D14 14, D34 10, D24 8 | Missed consumer deprecated on a false "unused" |
| 13 CI | D14 28, D28 22, D05 18, D26 14, D01 12, D15 6 | Id churn or non-deterministic run |
| 14 Compliance | D18 25, D32 22, D06 20, D34 15, D35 10, D01 8 | False COMPLETE coverage in a filed report |
| 15 Migration | D21 28, D26 20, D29 14, D18 16, D01 12, D35 10 | Wrong "done" or wrong order |

Key spec elements proposed in Round 2: a verdict (complete/partial) with scoped gap list on every negative, dead code split into certainly unused and possibly used (01, 02, 03, 05, 06, 07, 12, 14, 15); one envelope with `fresh_at`, `graph_sha`, `partial`, `unresolved`, `more` (01, 10, 11); `cpg init` dry-run by default and reversible (04, 08, 10); `cpg init --agent` generating AGENTS.md from `tools/list` (01, 05); `wasm` and `native` parity (several); baseline `idScheme` with `baseline migrate` (13, 09, 12).

### Round 2 tally

| Rank | Item | Points | Backers |
|---|---|---|---|
| 1 | D01 Zero-toolchain npm | 208 | 14 |
| 2 | D18 Negative answers never bare | 174 | 9 |
| 3 | D21 Task-named verbs | 122 | 5 |
| 4 | D14 Baselines, stable ids | 83 | 5 |
| 5 | D17 Answer envelope | 58 | 3 |
| 6 | D26 Rules as config | 58 | 3 |
| 7 | D05 GitHub Action / `cpg ci` | 54 | 3 |
| 8 | D22 Scoped pictures | 53 | 3 |
| 9 | D13 Ranked top 10 | 52 | 3 |
| 10 | D06 Trust bundle | 45 | 2 |
| 11 | D34 Explain / why-not | 40 | 3 |
| 12 | D29 History in CI | 40 | 2 |
| 13 | D15 Disk cache | 37 | 3 |
| 14 | D20 impact_of and lens | 36 | 2 |
| 15 | D27 PR structural diff | 35 | 1 |
| 16 | D31 Test selection | 35 | 1 |
| 17 | D30 CI snapshot | 34 | 2 |
| 18 | D04 VS Code extension | 33 | 2 |
| 19 | D35 Upgrades never silent | 32 | 3 |
| 20 | D28 Exit-code contract | 32 | 2 |
| 21 | D09 Agent registration | 29 | 2 |
| 22 | D25 `cpg trace` | 28 | 1 |
| 23 | D11 First-look card | 27 | 2 |
| 24 | D24 Sessions | 26 | 2 |
| 25 | D10 Progress and partial | 25 | 2 |
| 26 | D19 After-write wait | 24 | 2 |
| 27 | D32 Report artifacts | 22 | 1 |
| 28 | D33 Doctor | 20 | 2 |
| 29 | D08 `cpg init` | 20 | 2 |
| 30 | D23 Feature-word finder | 12 | 1 |
| 31 | D02 Node floor | 6 | 1 |

### Round 2 votes

| Q | Result | Voters |
|---|---|---|
| Q1 | (a) 12, (b) 2, (d) 1 | (a) 01-06, 08-12, 15; (b) 13, 14; (d) 07 |
| Q2 | (a) 15 | all |
| Q3 | (b) 12, (a) 3 | (b) 02, 03, 04, 06, 07, 09-15; (a) 01, 05, 08 |
| Q4 | (d) 9, (a) 4, (c) 1, (b) 1 | (d) 02, 07, 09-15; (a) 01, 03, 05, 06; (c) 04; (b) 08 |
| Q5 | (b) 15 | all |

## Round 3: challenges, concessions, revised tally

### Sharpest challenges

| From to | Topic | Challenge |
|---|---|---|
| 01 to 03 | Q3 | A 0600 unix socket with idle exit is not a network listener; do not rule out the shared engine. |
| 01 to 13 | D28 | A gapped negative needs a defined exit contract; D17 and D28 should be one schema. |
| 01 to 07 | Q4 | A PR bot on today's resolver would post unresolved-heavy comments and be muted; prove the envelope on the agent path first. |
| 01 to 10 | D31 | Selection widens to nearly everything while method calls are unresolved; keep it shadow only; do not reorder ahead of D17/D18/D01. |
| 02 to 01 | D17 | The envelope wraps D18; build per-question gap scoping first, a global count is noise. |
| 02 to 10 | D31 | One-persona item needing indexed tests and weeks of CI history; points do more good on D14, D28, D15. |
| 02 to 13 | Q1 | Binary-first needs notarisation and SmartScreen handling; sequence npm, then Action, then binary from the same artifact. |
| 02 to 11 | D30 | A snapshot subsystem is heavier than a daemon; publish the D15 cache keyed by sha instead. |
| 03 to 05 | Q3 | A long-lived listener is attack surface; the disk cache plus envelope sha is the cheaper fix. |
| 03 to 14 | D32 | A body hash is integrity, not correctness; make D32 a thin renderer on D18. |
| 04 to 07 | Q1 | The Action downloads a binary, so it is a wrapper over D01/D03, not a separate first channel. |
| 05 to 07 | D27 | Most ambitious CI-only item; depends on D01, D05, D14, D13, D18, D15; ships noisy if early. |
| 06 to 03 | D18 | Exit 5 for gapped negatives breaks scripts; keep exit 0 with verdict and opt-in `--strict`. |
| 07 to 09 | D29 | Trend pages need a trusted per-PR check first. |
| 07 to 11 | D30 | Snapshot for every PR head costs storage; scope to default-branch and deploy tags. |
| 08 to 21 verb personas | D21 | Orientation (D22 tour) is what makes the specialist verbs findable. |
| 08 to 02 | D13 | Hiding uncertain items is fine for findings but not for maps; draw unresolved structure dashed. |
| 09 to 10 | D31 | Longest road, single voter; ship shadow logging on D05 first. |
| 09 to 06 | D24 | A session is a local baseline plus a delta; do it as an option of D14. |
| 10 to 03 | D18 | A new exit code collides with D28; put the gap in envelope fields and use `--strict`. |
| 10 to 02 | D13 | Demotion must apply only to presentation, never to selection or "remaining" answers. |
| 11 to 07 | D27 | The comment should consume the D30 snapshot rather than build its own index. |
| 11 to 13 | D28 | Diagnostic verbs that print output and exit non-zero need a named class distinct from exit 3. |
| 12 to 02 | Q3 | Option (b) must include the cache; rules and top ten that start cold on every PR will miss budgets. |
| 12 to 01 | D17 | Ship D18's verdict first and add cursor and freshness fields later. |
| 13 to 10 | D28 | Swallowing tool failure as exit 0 hides a broken pipeline; make fail-safe an opt-in mode with `degraded: true`. |
| 13 to 02 | D13 | Rank must never feed ids, baselines or exit codes. |
| 13 to 07 | D27 | Timings must stay out of the compared payload; process still exits 3 on tool error. |
| 14 to 07 | Q1 | The Action is a wrapper over a signed binary, so D03 is a precondition of Q1(d). |
| 14 to 13 | D28 | A clean exit must carry a coverage verdict; green on an incomplete graph is the failure. |
| 14 to 02 | D13 | A hidden-uncertain count must always print. |
| 15 to 02 | D13 | Demoted items must still be counted in totals. |
| 15 to 10 | D28 | Fail-safe-to-exit-0 should apply only to selection verbs; gate verbs exit 3. |

### Concessions (condensed)

- 01: D18 ranks above D17 as a standalone item; disk cache first; D06 matters under NDA.
- 02: D06 and D33 deserve points; D02 folds into D01; D17 and D18 are one contract.
- 03: unresolved-gap fields should be the shared envelope; D01 raised.
- 04: D18 earns its points; D02 folds into D01; accepts Q3(b) and that CI is where most reach a team.
- 05: D18 deserves more; D17 is the contract; D15 is the cheapest fix; D02 explicit.
- 06: accepts ranked top-10 for analyze but wants "possibly used" visible in `cpg dead`; wasm/native parity as release gate; D14 matters beyond CI.
- 07: parity suite is a release gate; gapped negative is neutral not green; accepts D03 as the Action's artifact.
- 08: D18 and D17 matter for maps; accepts cache first, shared engine second.
- 09: D18 under-weighted; D02 explicit; the binary is what the Action downloads.
- 10: D18 applies to "no tests affected"; D02 and D05 matter more than allocated; D06 is cheap.
- 11: D18 correct as number two; D16 acceptable as opt-in later if the CLI never depends on it.
- 12: D02 and D05 under-weighted; D15 is a prerequisite.
- 13: coverage verdict as a field in SARIF/JSON, not an exit code; D35 and D33 matter.
- 14: D01 lead conceded; daemon not for the auditor; verdict lives inside the shared envelope.
- 15: D14 is the precondition for D26; D05 matters; history can wait.

### Notable amendments

D17+D18 as one spec with a required verdict field (01, 02, 05, 14); gap list scoped per question (02, 03, 10); exit codes frozen with `--strict` (06, 10, 13, 15); wasm/native byte-identical release gate (02, 03, 06, 07, 09, 10, 12, 13, 14); D14 id scheme excluding rank, line and path, `baseline migrate` explicit, personal baseline (02, 06, 09, 13); D16 limited to 0600 unix socket, off under `--offline` (01, 03); D30 as the D15 cache directory keyed by sha (02, 06); D13 presentation-only (13, 15); `cpg tour` first among verbs (08); `cpg surface` first verbs for docs (04).

### Revised allocations (Round 3)

| Persona | Revised allocation |
|---|---|
| 01 | D01 15, D18 22, D17 20, D09 12, D19 7, D20 6, D15 6, D28 4, D33 4, D06 2, D16 2 |
| 02 | D13 26, D26 22, D18 16, D17 6, D01 10, D14 8, D22 4, D06 4, D33 2, D28 2 |
| 03 | D06 24, D18 24, D21 20, D34 14, D01 12, D33 6 |
| 04 | D01 24, D21 26, D18 16, D22 12, D11 8, D17 6, D10 4, D08 2, D32 2 |
| 05 | D20 22, D18 18, D01 16, D17 12, D04 10, D19 8, D09 8, D15 6 |
| 06 | D18 26, D21 22, D24 16, D15 14, D01 10, D02 4, D17 4, D14 4 |
| 07 | D27 30, D05 18, D14 14, D18 12, D13 8, D30 6, D03 6, D17 3, D28 3 |
| 08 | D22 22, D01 15, D04 14, D10 10, D11 10, D23 8, D18 7, D09 5, D17 4, D16 3, D08 2 |
| 09 | D29 24, D14 18, D13 12, D05 14, D01 10, D35 8, D28 6, N09 4, D18 4 |
| 10 | D31 30, D01 18, D15 13, D28 10, D18 8, D17 6, D08 6, D05 5, D02 4 |
| 11 | D25 24, D30 22, D17 16, D18 12, D01 10, D33 8, D35 4, D28 4 |
| 12 | D21 26, D18 22, D01 16, D14 13, D34 8, D05 6, D15 5, D28 4 |
| 13 | D14 26, D28 22, D05 16, D01 10, D26 8, D03 6, D15 5, D33 4, D35 3 |
| 14 | D18 22, D32 18, D06 16, D01 12, D34 10, D17 8, D35 6, D03 4, N14 4 |
| 15 | D21 24, D26 18, D18 16, D14 10, D29 10, D01 10, D35 6, D05 6 |

### Round 3 tally

| Rank | Item | Points | Backers |
|---|---|---|---|
| 1 | D18 | 225 | 14 |
| 2 | D01 | 188 | 14 |
| 3 | D21 | 118 | 5 |
| 4 | D14 | 93 | 7 |
| 5 | D17 | 85 | 10 |
| 6 | D05 | 65 | 6 |
| 7 | D28 | 55 | 8 |
| 8 | D15 | 49 | 6 |
| 9 | D26 | 48 | 3 |
| 10 | D06 | 46 | 4 |
| 11 | D13 | 46 | 3 |
| 12 | D22 | 38 | 3 |
| 13 | D29 | 34 | 2 |
| 14 | D34 | 32 | 3 |
| 15 | D27 | 30 | 1 |
| 16 | D31 | 30 | 1 |
| 17 | D20 | 28 | 2 |
| 18 | D30 | 28 | 2 |
| 19 | D35 | 27 | 5 |
| 20 | D09 | 25 | 3 |
| 21 | D33 | 24 | 5 |
| 22 | D04 | 24 | 2 |
| 23 | D25 | 24 | 1 |
| 24 | D32 | 20 | 2 |
| 25 | D11 | 18 | 2 |
| 26 | D24 | 16 | 1 |
| 27 | D03 | 16 | 3 |
| 28 | D19 | 15 | 2 |
| 29 | D10 | 14 | 2 |
| 30 | D08 | 10 | 3 |
| 31 | D02 | 8 | 2 |
| 32 | D23 | 8 | 1 |
| 33 | D16 | 5 | 2 |
| 34 | N09 | 4 | 1 |
| 35 | N14 | 4 | 1 |

### Round 3 votes

| Q | Result | Voters |
|---|---|---|
| Q1 | (a) 12, (b) 2, (d) 1 | unchanged: (b) 13, 14; (d) 07 |
| Q2 | (a) 15 | all |
| Q3 | (b) 12, (a) 3 | (a) 01, 05, 08 |
| Q4 | (d) 9, (a) 4, (c) 1, (b) 1 | (a) 01, 03, 05, 06; (c) 04; (b) 08 |
| Q5 | (b) 15 | all |

## The moderator's draft

### Journey

- Install: one build, three wrappers (npm with optional-dependency prebuilds plus wasm fallback; a checksummed standalone binary with `install.sh`; a per-platform .vsix). `npx -y cpg@0.x --version` on Node 20+, no clone, bun, Rust or Docker, under 60 s, prints version, engine and Node; a one-line stderr note for wasm; below Node 20 exits 4 within 1 s. Trust line on first run: "no telemetry, no network calls; graph is a deletable local cache in .cpg/", `--offline` hard-fails any socket with exit 3; SHA256SUMS and SBOM shipped. CI: `uses: cpg/action@v1` or `install.sh` into ~/bin, failing closed on checksum mismatch.
- First run: `cpg init` read-only and dry-run by default, `--write` writes cpg.config.yaml only, committed config means zero questions, flags only. Progress line within 2 s, answers during indexing marked `partial: true`. First-look card leads with the per-language coverage scorecard, states nothing was sent, shows ranked tagged findings with hidden counts, skippable next steps; JSON for agents. `cpg init --agent [--dry-run|--yes|--undo]` writes a committed `.mcp.json` entry and an AGENTS.md block generated from `tools/list`, never naming unshipped tools, stating the method-call undercount.
- Daily: every verb and MCP tool returns one versioned envelope (graph vs checkout sha with STALE in capitals, `partial`, scoped unresolved count with top 5 sites, required verdict, `more` cursor), default 20 rows. Negatives are never bare; dead code splits into certainly unused and possibly used. First verb slice: `usage`, `surface` and `surface diff`, `dead`, `migrate`, `missing`, built on one reach/wrapper-closure primitive. `impact_of` and `--after-edit` follow on the same primitive. Disk cache gives warm starts under 5 s at 100k LOC. Editor worker, `cpg watch` and MCP stay separate processes sharing the cache, each reporting engine, store and sha in `graph_status`. `wait_for_ready(after_write=true)`. Scoped deterministic pictures arrive after the verbs.
- Team/CI: committed config, `cpg baseline init` (sorted, `idScheme: 1`), `cpg ci` or the Action restoring `.cpg/cache`, `analyze --baseline --format sarif` plus `check`, job summary with timings (summary only), cold under 2 min and warm under 30 s at 100k LOC. Exit codes 0/1/2/3/4; `coverage: partial|complete` in SARIF and JSON, `--strict` turns partial into exit 1. Suppressions need reason and owner. Later: PR structural-diff comment, history and trend.
- Upgrade/failure: pinned versions; patch releases never change ids or schemas; release notes carry a behaviour-changes section; `cpg upgrade-check <new>`; older idScheme exits 2 with `baseline migrate`; cache mismatch discarded with one line; `cpg doctor` on one screen with no index or network, appended on any exit 3, exposed as an MCP tool, amber status-bar item; `doctor --bundle` redacted and local.

### Ranking

| # | Item | Draft items | Champions | Moderator rationale |
|---|---|---|---|---|
| 1 | Zero-toolchain install: npm, wasm fallback, Node 20 floor, cross-engine parity gate | D01+D02 | 04, 05, 08, 10, 12, 02, 11, 01, 15 | 188 pts, unanimous on Q2(a); precondition for everything |
| 2 | Trust contract: verdict on every answer in one versioned envelope | D18+D17 | 01, 03, 06, 14, 12, 02, 05, 11, 15 | 225 pts plus 85; nearly every deal-breaker is a wrong bare negative |
| 3 | Stable versioned ids, day-one baselines, tested exit-code and output contract | D14+D28 | 13, 09, 07, 02, 12, 15, 10 | Today `analyze` fails every PR on old debt |
| 4 | Content-hash disk cache shared by every front door | D15 | 06, 10, 13, 12, 01, 05 | Q3(b) choice; fixes G4, minimal answer to G5 |
| 5 | Task-named verbs on one shared reach/wrapper-closure primitive | D21 | 04, 06, 12, 15, 03 | "The product" for five personas |
| 6 | CI channel: `cpg ci`, Action wrapping one checksummed binary | D05+D03 | 07, 13, 09, 15, 14 | Where most seats meet a team; wrapper of the npm build |
| 7 | Verifiable offline guarantee and light trust bundle | D06 | 03, 14 | Gate zero on NDA/regulated code; signed provenance later |
| 8 | Ranked certainty-tagged top list with disclosed hidden counts (presentation only) | D13 | 02, 09, 07 | Architect's top item; ranking never feeds ids or exit codes |
| 9 | Architecture and migration rules as config, reasoned expiring suppressions | D26 | 02, 15, 13 | Retention feature; needs ranks 3 and 6 |
| 10 | First run: read-only init, honest agent registration, progress, scorecard-led card | D08+D09+D10+D11 | 01, 05, 08, 04, 10 | Covers G6; raised by 10-12 personas |
| 11 | `cpg doctor` everywhere; upgrades that never silently change answers | D33+D35 | 11, 13, 09, 14, 15, 03 | Cheap; protects everything above |
| 12 | impact_of, after-edit checks, after-write wait | D20+D19 | 05, 01 | Core agent-plus-developer loop on shared primitive |
| 13 | Scoped deterministic pictures and orientation: package map, subsystem view, Mermaid flow, `cpg tour`, `cpg where` | D22+D23 | 08, 04, 02 | Orientation; no-hairball rule |
| 14 | PR structural-diff comment, in place, silent on boring PRs | D27 | 07 | Only output reaching non-runners; follows trust contract |
| 15 | History in CI: summaries, trend, ratchet, planning brief | D29+N09 | 09, 15 | Retention for leads; small summaries respect PR3 |
| 16 | Explain/why-not/prove and commit-stamped report artifacts | D34+D32+N14 | 14, 03, 12 | Evidence for skeptics; thin renderers on the contract |

Disputes recorded by the moderator: exit code for a gapped negative (03, 14 want a distinct code 5; 06, 10, 13, 15 want exit 0 plus `--strict`; leaning `--strict`); fail-safe on selection verbs (10 vs 13, 15); named exit class for diagnostic verbs (11); baseline-free per-PR "new" (07); which verbs make the first slice; binary vs npm headline (13, 14, 07); notarisation and SmartScreen for the binary unresolved; whether signed provenance ships with the first alpha; whether snapshots publish with the history job.

### Decisions in the draft

| Q | Draft decision | For | Dissent |
|---|---|---|---|
| Q1 | (a) npm primary; one build feeds a checksummed binary with `install.sh` (CI and locked hosts, the Action's artifact) and a per-platform .vsix; npm first, binary and Action in the same release | 12 of 15 | 13, 14 voted (b); 07 voted (d); 08 and 05 wanted extension at equal priority |
| Q2 | (a) wasm fallback now, native as fast path, byte-identical native/wasm output as release gate | 15 of 15 | none; parity-gate cost not sized |
| Q3 | (b) separate engines sharing the disk cache; `graph_status` and envelope report engine, store, sha; daemon deferred until the alpha measures disagreement; if ever built: 0600 unix socket, no TCP, idle exit, off under `--offline`, never required by the CLI | 12 of 15 | 01, 05, 08 voted (a) |
| Q4 | (d) CI/team adoption as alpha hero (committed config, green day-one baseline, `cpg ci`/Action, SARIF, exit-code contract, then rules); PR bot not in first slice; agent path ships in the same release | 9 of 15 | 01, 03, 05, 06 (a); 04 (c); 08 (b) |
| Q5 | (b) private alpha with a few teams (including docs, CI, new-hire and mixed-OS users); exit criteria: zero wrong bare negatives, native/wasm parity, no id churn, measured top-list false-positive rate, measured editor/agent disagreement | 15 of 15 | none; 10 notes D31 cannot be proven within the quarter |

Cut or deferred: D16 daemon; D04 public Marketplace listing (alpha uses a .vsix); D07 docs site; D30 snapshot and `cpg pull`; D25 `cpg trace`; D31 test selection (shadow only, later); D24 sessions (core becomes a personal baseline); D12 goal-adaptive card; D36; D23 folded into D22; signed provenance and `cpg verify-release`. Strawman elements rejected: unconditional "useful in 60 seconds", the "top three findings" card, an AGENTS.md block calling impact_of before it ships, silent cache rebuild on schema change, optional shared FalkorDB as a team step.

## Round 4: endorsements, objections, closing statements

All 15 personas endorsed the draft, each with objections and amendments.

### Endorsements and objections

| Persona | Verdict | Main objections and requested amendments |
|---|---|---|
| 01 Agent | Endorses | impact_of/wait_for_ready too late (ship freshness wait and stale/dirty header early); unresolved block and verdict never truncated by row cap; log editor/watch/MCP sha mismatches to settle Q3 |
| 02 Architect | Endorses | Ship rank 8 and 9 in the same alpha as the gate with exit criteria (3 cycles plus hub, 0 of 20 lookalikes); binary is CI/locked-host only during alpha, notarisation tracked for public; owner sign-off on charter section 6 as an alpha prerequisite; accepts `--strict` leaning |
| 03 Security | Endorses | `--strict` default for audit/report commands; dated plan for signed provenance and SBOM/SHA256SUMS plus `unshare -n` result per release; ship sources/sinks/sanitisers catalogue in the alpha with "unknown egress" default and a `missing` verb |
| 04 Docs | Endorses | `surface`, `surface --undocumented`, `surface diff` lead the verb slice; rename-one-callee diagram stability test with sorted ordering; positive lists (surface) carry the verdict |
| 05 Feature dev | Endorses | `impact` (read-only) in first slice, impact_of plus freshness wait first after the verbs; minimal `cpg where` and `cpg view <symbol>` with rank 12; editor/agent agreement within 2 s of save as alpha exit criterion |
| 06 Refactoring | Endorses | `cpg dead` prints both sections by default; usage covers re-export, alias and inheritance with chain; after-edit remaining-callers count with migrate; cache incremental refresh gate and STALE header |
| 07 PR reviewer | Endorses | Run PR comment in shadow mode from the day the gate ships; baseline-free `analyze --against <base-ref>`; accepts `--strict` leaning |
| 08 New hire | Endorses | Minimal `cpg tour` and `cpg view --packages` in the alpha first-look next steps and .vsix panel; engine/store/sha visible in the editor with a disagreement flag; .vsix runs read-only init when committed config exists |
| 09 Tech lead | Endorses | `cpg ci` emits `cpg summary --format json` from the alpha; every number carries `certain N / total M`; job summary prints per-package health table |
| 10 Test eng | Endorses | Atomic, single-writer-locked cache writes; selection verbs default exit 3 with opt-in `--fail-safe=run-all` (`degraded: true`); test-specific gap reasons (fixture, parametrize, conftest, tests not indexed) |
| 11 Incident | Endorses | `cpg impact <file:line>` on a warm cache, failing fast with doctor line when no cache; doctor reports "cache: none"; verbs work without init or config; keep exit 0 plus `--strict` |
| 12 Library | Endorses | `usage` rows carry symbol, consumer, count, kind column and chain; verdict ships first, cursor and freshness follow; totals always exact, display cap only |
| 13 CI | Endorses | `--check-determinism` across npm (native and wasm) and standalone binary at release; partial coverage fails only under `--strict`; cold run exceeding budget exits 3, never emits partial findings as complete |
| 14 Compliance | Endorses | Audit/report verbs default to `--strict`; checksum/SBOM verification with plain commands and a dated signing plan; fixed non-removable line "structural graph only; no field-level data flow; not evidence of data handling" until U11.7 |
| 15 Migration | Endorses | `migrate` prints `remaining: N` with verdict, never top-N demoted, JSON equals `migrate --summary`; migration uses and rule violations share ids; cache header shows engine |

### Acceptance criteria themes

Criteria requested across personas: no wrong bare negatives across planted getattr/decorator/dynamic-import/non-code-file fixtures (01, 02, 03, 05, 06, 08, 10, 11, 12, 14, 15); STALE on line 1 when sha differs or dirty (01, 06, 11); `wait_for_ready` within about 2 s (01, 05); idempotent `init --agent` with empty second diff (01); 3 real cycles plus hub in top 10 with 0 of 20 lookalikes (02); byte-identical SVG/Mermaid and rename-only-changes-its-lines (02, 04, 08); offline exit 3 and `unshare -n` pass (03, 14); 10-PR replay with at least 6 silent and 0 false alarms (07); moved file yields 0 new findings, one new cycle exit 1, crash exit 3 (07, 09, 10, 13); cold under 2 min and warm under 30 s with checksum failure exit 3 (09, 13); native/wasm byte-identical SARIF (08, 10, 11, 13, 14, 15).

### Closing statements (condensed)

- 01: endorses; trust envelope and zero-toolchain install let it rely on answers; will judge the alpha by the wrong-bare-negative count.
- 02: retention hinges on a true top ten and rules running in CI; no remaining objection with the binary scoped to CI hosts.
- 03: gate zero is the verdict and the offline guard; asks for audit-mode `--strict`, a dated provenance plan, and the sources/sinks catalogue in the alpha.
- 04: gets a surface listing with a verdict, a release diff and stable diagrams; wants surface and surface diff to lead; would run an alpha on its SDK.
- 05: trust contract and install are the right foundation; wants impact_of with freshness wait and minimal `cpg where` right after the first slice.
- 06: narrow asks (dead tail visible, usage through re-exports and inheritance, after-edit count with migrate); would run it on its own module split.
- 07: stable ids and a green baseline make a PR bot safe; wants the PR comment in shadow mode as soon as the gate ships.
- 08: committed-config zero-question path, scorecard-first card and never-bare-negative envelope build week-one trust; wants a minimal tour in the alpha panel.
- 09: green-on-day-one baseline, honest hidden counts and CI-first hero fit; wants per-merge summaries emitted from `cpg ci` so history accumulates.
- 10: amendments are small (atomic cache writes, exit 3 default for selection verbs, test gap reasons); needs deterministic engine-independent output and never-confused exit codes.
- 11: protects a warm cache, the verdict on every answer and working install; wants `impact <file:line>` to fail fast with a doctor line when no cache exists.
- 12: usage verbs and verdict are what it needs; amendments secure per-symbol counts, kinds, alias chains and exact totals; will run the first slice on a real shared package.
- 13: stable ids, baselines and exit codes ahead of rules, the bot and history is the right order; three small amendments on byte-identity, `--strict` and cold-run honesty.
- 14: needs the trust contract and offline guarantee before an auditor sees output; evidence reports can come last with the fixed no-field-level-data-flow disclaimer.
- 15: the migration count is only worth running if trust contract, ids and the shared primitive come first; its amendments are clarifications, not new scope.

### Final allocation by persona (draft ranks #1-#16)

| Persona | #1 | #2 | #3 | #4 | #5 | #6 | #7 | #8 | #9 | #10 | #11 | #12 | #13 | #14 | #15 | #16 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 01 | 14 | 22 | 6 | 12 | 10 | 3 | 2 | 4 | 1 | 10 | 4 | 9 | 1 | 0 | 0 | 2 |
| 02 | 10 | 16 | 10 | 4 | 8 | 5 | 3 | 17 | 14 | 3 | 2 | 0 | 8 | 0 | 0 | 0 |
| 03 | 8 | 24 | 7 | 3 | 16 | 3 | 14 | 3 | 3 | 3 | 3 | 2 | 0 | 0 | 0 | 11 |
| 04 | 10 | 16 | 4 | 6 | 28 | 3 | 1 | 2 | 1 | 6 | 3 | 1 | 16 | 0 | 0 | 3 |
| 05 | 12 | 18 | 4 | 10 | 8 | 2 | 1 | 4 | 1 | 10 | 4 | 18 | 8 | 0 | 0 | 0 |
| 06 | 10 | 20 | 8 | 14 | 22 | 3 | 1 | 3 | 4 | 3 | 3 | 6 | 1 | 0 | 1 | 1 |
| 07 | 9 | 16 | 15 | 7 | 3 | 13 | 2 | 4 | 3 | 2 | 3 | 8 | 1 | 12 | 1 | 1 |
| 08 | 16 | 14 | 4 | 10 | 5 | 3 | 3 | 8 | 2 | 12 | 6 | 2 | 14 | 0 | 0 | 1 |
| 09 | 10 | 14 | 20 | 6 | 3 | 13 | 2 | 8 | 6 | 2 | 3 | 0 | 1 | 2 | 10 | 0 |
| 10 | 12 | 18 | 18 | 12 | 8 | 8 | 2 | 2 | 2 | 5 | 5 | 6 | 0 | 0 | 0 | 2 |
| 11 | 18 | 22 | 6 | 17 | 5 | 2 | 2 | 3 | 1 | 6 | 9 | 9 | 0 | 0 | 0 | 0 |
| 12 | 10 | 22 | 8 | 6 | 32 | 3 | 1 | 2 | 5 | 3 | 2 | 2 | 1 | 0 | 1 | 2 |
| 13 | 13 | 14 | 22 | 10 | 3 | 14 | 3 | 2 | 9 | 1 | 5 | 0 | 0 | 2 | 2 | 0 |
| 14 | 10 | 20 | 10 | 3 | 4 | 6 | 15 | 3 | 3 | 4 | 6 | 1 | 1 | 0 | 2 | 12 |
| 15 | 12 | 16 | 12 | 6 | 22 | 7 | 2 | 2 | 8 | 2 | 4 | 2 | 0 | 0 | 4 | 1 |

### Final tally

| Rank | Draft item | Points | Personas |
|---|---|---|---|
| 1 | #2 Trust contract: verdict on every answer in one versioned envelope | 272 | 15 |
| 2 | #5 Task-named verbs on one shared reach/wrapper-closure primitive | 177 | 15 |
| 3 | #1 Zero-toolchain install | 174 | 15 |
| 4 | #3 Stable ids, day-one baselines, exit-code and output contract | 154 | 15 |
| 5 | #4 Content-hash disk cache shared by every front door | 126 | 15 |
| 6 | #6 CI channel: `cpg ci` and Action over one checksummed binary | 88 | 15 |
| 7 | #10 First run: init, agent registration, progress, scorecard card | 72 | 15 |
| 8 | #8 Ranked certainty-tagged top list, hidden counts disclosed | 67 | 15 |
| 9 | #12 impact_of, after-edit checks, after-write wait | 66 | 12 |
| 10 | #9 Rules as reviewable config, expiring suppressions | 63 | 15 |
| 11 | #11 Doctor everywhere; upgrades never silently change answers | 62 | 15 |
| 12 | #7 Offline guarantee and trust bundle, light slice first | 54 | 15 |
| 13 | #13 Scoped pictures and orientation | 52 | 10 |
| 14 | #16 Evidence: explain/why-not/prove, report artifacts | 36 | 10 |
| 15 | #15 History in CI: summaries, trend, ratchet, planning brief | 21 | 7 |
| 16 | #14 PR structural-diff comment | 16 | 3 |

### Final votes

| Q | Result | Voters |
|---|---|---|
| Q1 | (a) 15 | all (13 and 14 moved from (b), 07 from (d), accepting one build with binary and Action in the same release) |
| Q2 | (a) 15 | all |
| Q3 | (b) 15 | all (01, 05, 08 moved from (a), conditional on the alpha measuring editor/agent disagreement) |
| Q4 | (d) 13, (c) 1, (a) 1 | (c) 04; (a) 06 (accepts (d) as alpha hero provided `init --agent` ships in the same release); 01, 03, 05, 08 moved to (d) |
| Q5 | (b) 15 | all |
