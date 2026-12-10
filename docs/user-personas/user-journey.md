# The cpg user journey: install, first run, daily use, team, upgrade

**Status:** Draft from a persona debate, 2026-12-06; for owner review, not a decision.

**Method.** Fifteen persona seats (the prompts in this directory, 01 to 15) debated the developer and user experience in four rounds, starting from the verified picture of today and the product manager's strawman in `dx-today.md`. In Round 2 each seat proposed and funded its own items from a 100-point budget and voted on five open decisions (Q1-Q5). In Round 3 the seats challenged each other, conceded, amended and re-voted. A moderator then merged the items into sixteen ranked experience requirements and a target journey. In Round 4 every seat re-allocated its points across those sixteen, voted again and endorsed or objected; all fifteen endorsed, with amendments. This document takes the Round 4 tally as the order, folds the Round 4 amendments into the journey and the requirements, and records the disputes that remain. Numbers such as `#5` below refer to the moderator's draft ranks; `D01`-`D36` and `N09`/`N14` are item ids from the debate record (`debate-record.md`). "RF 3.x" refers to sections of `ranked-features.md`.

---

## 1. Today, in one page

This summarises Part A of `dx-today.md`, verified against the code at `plan/user-personas`.

**How someone gets cpg running today.**

1. Clone the repository and run `bun install`.
2. Install a Rust toolchain, because `bun run compile` builds the native tree-sitter addon from source.
3. Run Node 24 or newer (`engines.node: ">=24"`).
4. Then pick a front door:
   - **Terminal:** the built CLI, `apps/cli/dist/main.js` (bin `cpg`): `cpg index .`, `cpg watch .`, `cpg analyze`.
   - **VS Code:** open the repository and press F5 to launch an Extension Development Host, then run **CPG: Open Graph** and **CPG: Verify**. The graph is in the **CPG** tab of the bottom panel.
   - **Agent:** run the separate `cpg-mcp` bin as a stdio MCP server, configured by hand.
5. For a persistent, Cypher-queryable graph, start FalkorDB with Docker (`bun run db:dev:up`) and pass `--store falkor`.

**What exists.** CLI verbs `index`, `watch`, `query`, `verify`, `analyze`, `inspect`, `doctor`, `config`, `schema` (`mcp` and `status` are reserved, not implemented). Config is `cpg.config.yaml`, found by walking up to the git root and layered with flags and env vars; there is no `cpg init`. A browser inspector (`cpg inspect`). A VS Code extension that runs its own engine in a worker thread. A read-only MCP server with twelve tools (`graph_status`, `wait_for_ready`, `find_symbol`, `symbol_details`, `file_outline`, `list_files`, `callers_of`, `callees_of`, `imports`, `importers`, `path_between`, `query_cypher`) plus findings and flow questions; on the `memory` store it builds its own graph. `cpg analyze` exits 3 when any finding is a warning or an error (decision 157a).

**The gaps between this and something a stranger can install.**

| # | Gap | What a stranger hits |
|---|---|---|
| G1 | Every package is `"private": true`; nothing is published. | Nothing to install from npm, the Marketplace or OpenVSX. |
| G2 | The native parser addon is built for linux-x64 and darwin-arm64 only, with no fallback (decision 170, recorded in ND-13). Building it needs cargo. | Windows, Intel Mac and Linux ARM get `NativeParserLoadError`; everyone else needs Rust unless binaries are prebuilt. |
| G3 | `engines.node: ">=24"`. | Node 20 and 22 users fail at the first command. |
| G4 | The memory store is not persisted; the only on-disk graph is FalkorDB, which needs Docker. | Every launch re-indexes. S8 allows up to 10 minutes at 100k lines. |
| G5 | The extension worker, `cpg watch` and `cpg-mcp` each build their own graph. | Editor plus agent indexes twice, uses twice the CPU, and the two can briefly disagree. The charter lists a detached daemon as a non-goal. |
| G6 | No onboarding surface: no `cpg init`, no agent registration, no CI action, no packaged `.vsix`, no docs site. | The user assembles every piece by hand. |

Relevant principles: PR7 (no telemetry, no remote calls unless opted in), PR3 (the graph is a cache, rebuildable from source), PR6 (whole-graph rendering is an anti-goal).

---

## 2. The target journey

The journey below is the moderator's, as amended by the fifteen seats in Round 4. It targets the **private alpha** (Q5b). The hero is **the team gate** (Q4d); the **developer-plus-agent path ships in the same release**, on the same install, envelope and verbs. Laptops install through npm; the standalone binary is the CI and locked-down-host artifact during the alpha (02).

### 2.1 Timing targets at a glance

| Moment | Target | Source |
|---|---|---|
| `npx -y cpg@0.x --version` on a normal link | under 60 s | #1 |
| Unsupported Node version detected | exit 4 in under 1 s | #1 |
| First progress line after indexing starts | within 2 s; non-TTY every 5 s; stall notice after 60 s | #10 |
| `graph_status` while indexing | under 1 s | #10 |
| Package map and entry points while indexing a 100k LOC repo | first, aiming at 10-20 s (08) | #10, #13 |
| Full cold index, 100k LOC | native well inside S8; wasm up to S8's 10 min, and says so | #1, #10 |
| Warm start, 100k LOC | under 5 s | #4 |
| A 10-file change reflected | under 2 s (a gate, 06) | #4 |
| Warm verb answer, 100k LOC | under 5 s; `migrate` under 20 s | #5 |
| `wait_for_ready(after_write=true)` after one saved file | caught up within about 2 s | #12 |
| Query verb with no cache on disk | exit 3 within 2 s with a hint; never starts an index (11) | #4, #11 |
| `cpg doctor` | one screen, under 1 s, no index, no network | #11 |
| `cpg ci`, 100k LOC | cold under 2 min, warm under 30 s | #6 |

### 2.2 Install

**Developer or agent, on any laptop with Node 20, 22 or 24:**

```console
$ npx -y cpg@0.x --version
cpg 0.x.y engine=native (linux-x64) node 22.11
```

No clone, bun, Rust or Docker. Prebuilt native addons arrive as npm optional dependencies; there is no postinstall compile and no install-time network fetch, so an internal npm mirror works. Teams pin it: `npm i -D cpg@0.x.y`. On a platform with no prebuilt addon (Windows, Intel Mac, Linux ARM, an agent sandbox) the tool still runs, and stderr carries exactly one line while stdout stays clean for JSON, CSV and JSON-RPC:

```console
engine: wasm (about 3x slower indexing; native unavailable on win32-x64)
```

On Node below 20:

```console
$ npx -y cpg@0.x --version
cpg needs Node >=20 (found 18.19.0)        # exit 4, under 1 s, nothing half-installed
```

**Trust line.** The first run, `cpg --version --verbose` and the install page all say: `no telemetry, no network calls; the graph is a deletable local cache in .cpg/`. `--offline` (or `CPG_OFFLINE=1`) turns any socket or DNS attempt into exit 3 naming the host or call site. Each release carries SHA256SUMS, a CycloneDX SBOM and the result of the suite run under `unshare -n`; `docs/security-statement.md` gives the `sha256sum -c` and SBOM checks as plain commands and names the date by which signed provenance follows (03, 14).

**CI and locked-down hosts.** The same build produces a checksummed standalone binary:

```yaml
- uses: cpg/action@v1
  with:
    version: 0.x.y
```

or, on GitLab and Buildkite, `curl -fsSL .../install.sh | sh -s -- 0.x.y`, which installs into `~/bin` with no admin rights. Both verify the checksum and fail closed (exit 3, nothing runs) on a mismatch.

**Editor.** During the alpha a per-platform `.vsix` built from the same artifact installs into the user's own VS Code window (no F5). Marketplace and OpenVSX listings wait for the public release. FalkorDB is never needed to start.

### 2.3 First run

```console
$ cpg init
detected: python (src/, services/), typescript (web/), workspaces: 3, tests: pytest (tests/)
proposed cpg.config.yaml (dry run; nothing written; pass --write):
+ languages: [python, typescript]
+ roots: [src, services, web]
+ tests: {framework: pytest, globs: ["tests/**"]}
add .cpg/ to .gitignore or .git/info/exclude (cpg does not edit it for you)
indexing 41% (1,820/4,400 files), est 12s
```

`cpg init` is read-only and dry-run by default; only `--write` writes, and only `cpg.config.yaml`. `git status` stays clean otherwise. Flags only, no prompts, stable exit codes, so an agent or CI job runs it the same way. If a committed `cpg.config.yaml` already exists, init reads it and asks nothing: this is the new-teammate path, and the `.vsix` runs the same read-only init on folder open, showing progress in the status bar (08). Every verb also works without init and without a config, from detected defaults (11).

Indexing starts at once. Within 2 s a line updates in place with percent, counts and ETA; non-TTY output prints a line every 5 s; after 60 s without progress a stall notice appears with doctor's suggestions. Ctrl-C leaves a usable cache. Questions asked while an index is running answer with `partial: true, 41%`, and the package map and entry points fill in first. A query verb run in a repo with no cache and no index running does not start one silently: it exits 3 within 2 s with `no graph cached; run cpg index (est 4m)` and doctor's fix line (11).

When the index finishes, the first-look card prints:

```console
cpg 0.x.y @ a1b2c3d   4,400 files   61,210 symbols   python, typescript
coverage
  python:     calls resolved 41% (312 dynamic dispatch, 57 decorator, 19 getattr); imports resolved 99%
  typescript: calls resolved 78%; imports resolved 97%
structural graph only; no field-level data flow; not evidence of data handling
nothing was sent anywhere
top findings   10 of 143 shown; 131 hidden (97 uncertain, 34 low rank)
  1  cycle core.billing -> core.users -> core.billing   certain   cut core/users/profile.py:41
  ...
next (skip any): cpg tour | cpg init --agent | cpg ci (add CI)
```

The coverage scorecard is the headline, not a footer. The fixed disclaimer line cannot be switched off until field-level tracing (U11.7) ships (14). `--format json` gives the same card for agents, with exit 0. Next steps are skippable; once `cpg tour` exists, a committed-config teammate sees the tour first and CI hidden (08).

**Agent registration.**

```console
$ cpg init --agent --dry-run      # shows the diff, writes nothing
$ cpg init --agent --yes          # writes .mcp.json and a marked AGENTS.md block
$ cpg init --agent --yes          # second run: empty diff, "up to date"
$ cpg init --agent --undo         # restores both files byte for byte
```

The `.mcp.json` entry is repo-committed with no absolute paths: `{command: "npx", args: ["-y", "cpg@0.x.y", "mcp"]}`, for the detected harness (Claude Code, Codex, Cursor). The AGENTS.md block is generated from the installed version's `tools/list`, never names an unshipped tool such as `impact_of`, and states the method-call undercount.

### 2.4 Daily use

**What every answer looks like.** Every CLI verb and every MCP tool returns one versioned answer envelope. In text form:

```console
$ cpg usage platform --by consumer
STALE: graph @ a1b2c3d, checkout @ e4f5a6b, 3 dirty files
platform: 6 consumers, 214 uses   verdict: partial   surface from __all__
consumer        symbol          count  kind         chain
apps/web        Client.fetch    12 (+4 possible)  call  apps/web/api.py -> platform/__init__.py -> platform/core.py
...
unresolved: 3 sites could add uses
  apps/jobs/run.py:40   getattr
  apps/web/deco.py:9    decorator
  services/x/load.py:77 dynamic import
more: cpg usage platform --by consumer --cursor 2
```

Line 1 says STALE in capitals whenever the graph sha differs from the checkout or `dirty_files > 0`. Default output is 20 rows, under about 500 tokens or 40 lines; only the item list is capped, never the verdict or the unresolved block (01). Totals are always exact, and `--format csv|json` returns the full set (12). A negative is never bare: `no resolved callers; 3 unresolved sites could reach it (a.py:40 getattr, ...)`, or `no callers (complete)` when the gap list for that question is empty. Volatile fields (`fresh_at`, timings) stay out of the byte-compared payload unless `--verbose`.

**Terminal.** Users ask through task verbs, never Cypher. The first alpha slice leads with the surface verbs (04), then the rest of the slice on the same primitive:

```console
$ cpg surface --undocumented --format md
$ cpg surface diff v2.3 v2.4                    # built from git; working tree untouched
$ cpg usage platform --by consumer|--unused|--internal-reach [--sites]
$ cpg dead legacy/                              # 'certainly unused' then 'possibly used (reason)', both by default
$ cpg migrate flask [--wrapper core.http]       # surface, waves, cycle groups, remaining: N with verdict
$ cpg missing --calls require_auth --from 'handlers/**'
$ cpg impact svc/billing.py:212                 # read-only reach, resolves file:line to the enclosing symbol
$ cpg impact parse_row --after-edit             # remaining callers on the old path, with migrate
```

All of them render one reach and wrapper-closure primitive, so they cannot disagree with each other. Output is md, CSV or JSON, deterministically sorted. Warm answers come back in under 5 s at 100k LOC (`migrate` under 20 s). An unknown package exits 2 with "did you mean"; a graph failure exits 3.

**Agent.** The agent calls the same verbs through MCP and gets the same envelope. After writing a file it calls:

```json
wait_for_ready({"after_write": true, "paths": ["svc/billing.py"], "timeout_ms": 3000})
→ {"caught_up": true, "waited_ms": 1430}
→ {"caught_up": false, "pending_files": ["svc/billing.py"]}   // at the timeout; later envelopes carry stale: true
```

`wait_for_ready(after_write)` and the envelope's stale and `dirty_files` header ship early, in the same release as the envelope and the cache, because they need no new primitive (01). The full `impact_of` with its `--after-edit` mode follows the first verb slice on the same primitive and is the first item of the next alpha release (05).

**Editor.** The `.vsix` shows progress in the status bar, findings as diagnostics, and the envelope's engine, store and sha in the panel, with a visible "disagrees with agent graph" flag when the panel's graph and the MCP server's differ (08). A failure turns the status-bar item amber; one click runs doctor. The impact lens ("used by N callers in M files, K unresolved") arrives with `impact_of`. A minimal `cpg tour` and `cpg view --packages` reach the panel and the first-look card's next steps in the alpha (08).

**One cache, several processes (Q3b).** A content-hash cache under `.cpg/cache` gives warm starts under 5 s at 100k LOC; a branch switch re-parses only changed files and says so: `cache: 4,312/4,400 reused, 1.8s`. The editor worker, `cpg watch` and the MCP server stay separate processes. They share the on-disk cache through atomic, single-writer-locked writes (10), and each reports engine, store and sha in `graph_status` and in the envelope header. The alpha logs graph-sha and engine mismatches between these processes; that log decides whether a shared engine is ever built (01, 05).

**Pictures.** Scoped and deterministic, never the whole graph: `cpg view --packages`, `cpg view <subsystem> --format mermaid`, later `cpg flow X --format mermaid`. They follow the verbs.

### 2.5 Team and CI

1. The team commits `cpg.config.yaml`, optionally with a `rules:` block.
2. `cpg baseline init` writes a sorted baseline with no timestamps, carrying `idScheme: 1`. Ids hash rule, qualified symbol and a location-free shape, so the first CI run is green.
3. The workflow runs `uses: cpg/action@v1` with `version: 0.x.y`, or `cpg ci` on GitLab and Buildkite. `cpg ci`:
   - restores `.cpg/cache` keyed on cpg version + idScheme + source/lockfile hash;
   - indexes incrementally;
   - runs `cpg analyze --baseline --format sarif` and `cpg check` for rules;
   - uploads SARIF annotations;
   - writes a job summary with per-phase timings, cache hit or miss, and a per-package health table (cycles, coupling, hubs, dead certain/possible, resolution rate) (09);
   - emits `cpg summary --format json` and, when configured, `migrate --summary` JSON, and appends the summary to a history branch or artifact, so history accumulates from day one (09, 15).
4. Timings appear only in the job summary, never in compared output. Cold under 2 min, warm under 30 s at 100k LOC. A missing cache means a cold run with a note, never a failure. A cold run that would exceed S8's budget stops with exit 3 and doctor's output, never with partial findings presented as complete (13).
5. Exit codes:

   | Code | Meaning |
   |---|---|
   | 0 | clean (still carries `coverage: partial|complete` in SARIF and JSON) |
   | 1 | new findings; or partial coverage under `--strict` |
   | 2 | config or baseline error (missing baseline, older idScheme, suppression without a reason) |
   | 3 | tool or graph failure, never mixed with a finding; doctor output appended |
   | 4 | unsupported platform or Node |

   Audit and report commands default to `--strict` (03, 14). Selection verbs, when they exist, default to exit 3 on failure; `--fail-safe=run-all` prints the full set and marks `degraded: true` but still exits 3 unless `--fail-safe-exit0` is also given. That clause goes in the versioned table now (10).
6. Fixed findings print `3 fixed, run cpg baseline update --shrink`. Rules quote the offending import line. Suppressions need a reason and an owner; an expired one fails the build. A repo without a committed baseline can still gate a PR with `cpg analyze --against origin/main` (07).
7. The PR structural-diff check runs in **shadow mode** (check summary only, no comment) from the day the gate ships, so its 10-PR replay has real data before it speaks (07). The comment itself and trend views come later.

### 2.6 Upgrade and failure

- **Pinned versions.** devDependency, Action `version:`, or the install.sh argument.
- **No silent changes.** A patch release never changes finding ids or output schemas. Release notes carry a "behaviour changes to findings and output formats" section. `cpg upgrade-check 0.5.0` runs both versions on the user's repo and prints a metric and finding diff with causes (`dead-code 212->198: decorator handling`), usable from a Renovate PR.
- **Baselines.** A baseline written under an older idScheme exits 2 with `run cpg baseline migrate`; the file is never rewritten silently.
- **Caches.** A cache from another version is discarded with one line (`cache from cpg 0.4 ignored, rebuilding`) and never served as fresh; the old graph stays readable, labelled "rebuilding". A graph in a newer format than the binary exits 3 with `upgrade cpg to X`.
- **Doctor.** When anything fails, `cpg doctor` prints one screen with no index and no network: platform, Node, engine and addon status, config source, cache path and hit/miss counts (`cache: none` is a failure with a fix line), store, graph sha against HEAD, tests indexed, per-language resolution, offline state, and a fix line per failure. It runs automatically on any exit 3, is an MCP tool that works even when indexing fails, and is an amber status-bar item in the editor. `cpg doctor --bundle` writes a redacted local file (hashed paths, no source) for the user to preview. Nothing is ever sent.

---

## 3. Decisions Q1-Q5

| Q | Final vote (Round 4) | Recommendation | Rationale | Dissent | Movement |
|---|---|---|---|---|---|
| Q1 Primary install channel | (a) 15 | npm is the headline channel. One build feeds three wrappers: npm (optional-dependency prebuilds plus wasm), a checksummed standalone binary with install.sh (the CI and locked-down-host artifact the Action downloads), and a per-platform `.vsix`. npm publishes first; binary and Action ship in the same release. During the alpha, laptops use npm, not the binary (02). | npm passes the internal mirrors security teams already approve (03), pins in lockfiles (02, 09, 15), and serves agents via `npx -y cpg mcp` (01, 05). The binary needs notarisation and SmartScreen work before managed laptops accept it. | None in the final vote. 13 and 14 still want byte-identical output across npm and every binary checked before a release is tagged (folded into #3 and #6). 05 and 08 want the editor channel shipped alongside. | Rounds 2 and 3: (a) 12, (b) 2 [13, 14], (d) 1 [07]. 13, 14 and 07 moved to (a) in Round 4 once the binary and Action were committed to the same release. |
| Q2 Platform reach | (a) 15 | Ship a tree-sitter wasm fallback for every platform without a native addon now; keep prebuilt native addons as the fast path; make byte-identical native/wasm output a release gate. | Mixed Windows, Intel Mac and ARM teams cannot adopt a tool that errors for a third of members. The parity gate keeps baselines, PR checks and test selection identical across a team's machines. | None on the choice. 11 notes wasm slowness affects indexing only. The cost of the parity gate on cpg's release CI is not sized. | Unanimous in every round. |
| Q3 Shared engine | (b) 15 | Keep separate engines that share only the content-hash cache under `.cpg/`. Every front door reports engine, store and sha. The alpha logs disagreement between processes; the daemon is deferred until that log shows a problem. If ever built: 0600 unix socket, no TCP, idle exit, off under `--offline`, never required by the CLI. | A daemon is a long-lived process security reviews must approve (02, 03, 14), a flake source in ephemeral CI (13), and a stale-attach risk (10). The envelope makes disagreement visible. | 01, 05 and 08 accept (b) conditionally: the disagreement must be measured, `wait_for_ready(after_write)` must be honoured by every front door including the editor, and editor/agent agreement within 2 s of a save is an alpha exit criterion (05). 08 keeps the shared engine on the roadmap as the direction. | Rounds 2 and 3: (b) 12, (a) 3 [01, 05, 08]. All three moved in Round 4. |
| Q4 Onboarding hero | (d) 13, (c) 1 [04], (a) 1 [06] | CI and team adoption is the alpha's hero, defined as the team gate: committed config, a baseline green on day one, `cpg ci` or the Action with SARIF and the exit-code contract, then rules. The PR comment is not in the first hero slice (shadow mode only). The developer-plus-agent path ships in the same release. | Team adoption turns a one-off report into practice (02, 09, 13) and is the only path that reaches reviewers, on-call and auditors who never install anything. 01's point is folded in: a PR bot on today's resolver would be noisy, so the hero is the baseline gate. | 04 (terminal developer with paste-ready output: the verbs are what she pastes). 06 (developer plus agent, accepting (d) if `init --agent` ships in the same release). | Rounds 2 and 3: (d) 9, (a) 4 [01, 03, 05, 06], (c) 1 [04], (b) 1 [08]. 01, 03, 05 and 08 moved to (d) in Round 4. |
| Q5 Audience next quarter | (b) 15 | Private alpha with a few teams on real monorepos, including a docs, a CI and a new-hire user and one mixed-OS team. Exit criteria before any public release are listed in section 7. | Every trust claim must be proven on real code before the name is public. A wrong "certainly dead", "remaining: 0" or a noisy bot in public would be hard to recover from. | None on the choice. 10 notes test-selection shadow evidence needs weeks of CI history, so it cannot be proven within the quarter. | Unanimous in every round. |

---

## 4. Ranked experience requirements

### 4.1 The ranking

Order is the Round 4 tally. Build order is not the same thing: install (rank 3) is a precondition of everything and is built first (see section 7).

| Rank | Title | Stage | Points | Backers | Gaps fixed | Draft rank |
|---|---|---|---|---|---|---|
| 1 | Trust contract: coverage verdict on every answer, in one versioned answer envelope | cross-cutting | 272 | 15 | G5 (made visible) | 2 |
| 2 | Task-named verbs on one shared reach and wrapper-closure primitive | daily | 177 | 15 | none (replaces Cypher-only access) | 5 |
| 3 | Zero-toolchain install: npm, prebuilt addons, wasm fallback, Node 20 floor, parity gate | install | 174 | 15 | G1, G2, G3 | 1 |
| 4 | Stable versioned finding ids, day-one-green baselines, tested exit-code and output contract | team-ci | 154 | 15 | decision 157a's exit behaviour | 3 |
| 5 | Content-hash disk cache under `.cpg/`, shared by every front door, restorable in CI | daily | 126 | 15 | G4, G5 | 4 |
| 6 | CI channel: `cpg ci`, a GitHub Action, one checksummed standalone binary | team-ci | 88 | 15 | G6 (CI), G1 | 6 |
| 7 | First run: read-only `cpg init`, honest agent registration, progress, first-look card | first-run | 72 | 15 | G6 | 10 |
| 8 | Ranked, certainty-tagged top list with disclosed hidden counts | first-run | 67 | 15 | none | 8 |
| 9 | `impact_of`, after-edit checks and the after-write freshness wait | daily | 66 | 12 | G5 (freshness) | 12 |
| 10 | Architecture and migration rules as reviewable config, with expiring suppressions | team-ci | 63 | 15 | none | 9 |
| 11 | `cpg doctor` everywhere; upgrades that never silently change answers | upgrade-failure | 62 | 15 | diagnoses G2, G3, G4, G5 | 11 |
| 12 | Verifiable offline guarantee and trust bundle, light slice first | install | 54 | 15 | none (makes PR7 verifiable) | 7 |
| 13 | Scoped, deterministic pictures and orientation | daily | 52 | 10 | none (keeps PR6) | 13 |
| 14 | Evidence for skeptics and non-users: explain, why-not, prove, report artifacts | upgrade-failure | 36 | 10 | none | 16 |
| 15 | History in CI: per-merge summaries, trend, ratchet, planning brief | team-ci | 21 | 7 | none | 15 |
| 16 | PR structural-diff comment, edited in place, silent on boring PRs | team-ci | 16 | 3 | G6 (partly) | 14 |

**Where the tally differs from the draft.** The draft put install first because it is a precondition; the seats put their points on what they use, so the trust contract rose to 1 and the verbs to 2, and install fell to 3. Baselines (draft 3) and the cache (draft 4) each fell one place to make room. First run rose from 10 to 7 and `impact_of` from 12 to 9, both carried by the developer-plus-agent seats. The offline trust bundle fell from 7 to 12, since most seats treat its light slice as cheap and already scheduled. Evidence (draft 16) passed history and the PR comment; the PR comment fell to last with 16 points from 3 seats (07 alone gave 12). Rules (draft 9) and `impact_of` swapped. Points below rank 8 are close (72 to 52), so those positions are soft.

### 4.2 Rank 1. Trust contract: coverage verdict on every answer, carried in one versioned answer envelope

*Draft #2; merges D17 and D18. Champions 01, 03, 06, 14, 12, 02, 05, 11, 15.*

**User need.**
- 01 Coding agent: "A caller list or 'no callers / dead' answer that silently leaves out a call site ... so that I edit or delete code and break a caller that I was never told about."
- 03 Security reviewer: "'No path to sink' printed bare is the most dangerous output a tool in my job can produce."
- 06 Refactoring engineer: "I delete code from a 3,000-line module on the strength of that claim."
- 14 Compliance auditor: "'No path to this log call' printed bare would put a false statement in front of a regulator."
- 04 Documentation specialist: a surface listing that silently misses a dynamically re-exported name means "I publish an incomplete reference with confidence."
- 11 Incident responder: "Each answer has to say how old the graph is relative to the deployed sha."

**How it works.** One schema-versioned envelope wraps every CLI `--format json` result and every MCP tool result:

```
{schema_version, graph_sha, checkout_sha, dirty_files, fresh_at, partial, progress,
 verdict: complete|partial,
 unresolved: {count, sites: [{file, line, reason}] (top 5)},
 more: cursor|null, items: [...]}
```

The gap list is computed per question over the reach set, never as a global count. Gap reasons: getattr, decorator, dynamic import, untyped receiver (method calls, shown as `12 (+4 possible)` until receiver typing ships), re-export/ALIAS_OF, INHERITS_FROM override, name in a non-code file (yaml, json, toml, cron), `__all__`, unparsed file, and for tests "reached via fixture/parametrize/conftest" and "test file not indexed (run init --tests)" (10). A negative prints as complete only when that list is empty; otherwise `no resolved X; N unresolved sites could hide one` and the sites. Positive lists that imply completeness (surface, consumer lists) carry the verdict too. Text rendering: STALE on line 1 when shas differ or files are dirty; 20 rows, under about 500 tokens or 40 lines; the verdict and unresolved block are never truncated. Typos give `0 matches in graph`. Exit code is 0 with the verdict; `--strict` maps partial to 1; audit and report commands default to `--strict`. If the full envelope runs late, the verdict and unresolved fields ship first and the cursor and `fresh_at` follow in the same alpha (12); no verb ships without a verdict.

**User requirements.**
1. The system shall wrap every CLI `--format json` result and every MCP tool result in one envelope whose schema carries a `schema_version`.
2. The system shall include a required `verdict` field (`complete` or `partial`) in every output format: text, JSON, CSV, SARIF and MCP.
3. The system shall print a negative answer ("no callers", "unused", "no path", "remaining: 0", "no tests affected") as complete only when the gap list scoped to that question is empty.
4. The system shall otherwise print the count of unresolved sites that could change the answer and list up to five as `file:line` with a reason.
5. The system shall compute the gap list over the question's reach set and never report a repository-wide count as if it were the question's.
6. The system shall print STALE in capitals on line 1 of text output whenever `graph_sha` differs from the checkout or `dirty_files` is above 0.
7. The system shall cap only `items[]` at the default limit (20 rows, about 500 tokens) and return a `more` cursor; the verdict, unresolved block and totals shall never be truncated.
8. The system shall exit 0 for a partial answer by default, exit 1 under `--strict`, and default to `--strict` for audit and report commands.
9. The system shall answer an unknown or misspelled name with `0 matches in graph`, never an empty success.
10. The system shall keep volatile fields (`fresh_at`, timings) out of byte-compared output unless `--verbose` is given.

**Acceptance criteria.**
1. Given a planted fixture where `save()` is reached only through getattr and a decorator, when an agent calls `callers_of` through MCP, then the answer reads `no resolved callers; 2 unresolved sites could reach it` with both sites at `file:line`, and across all planted dynamic-dispatch fixtures the count of wrong bare negatives is exactly 0 (01, 02, 05, 11, 14).
2. Given a fixture module whose function is called through getattr, a decorator registry and a name in a yaml job file, when `cpg dead` runs, then none appears under "certainly unused" and each appears under "possibly used" with its reason (06).
3. Given a planted dynamic re-export in the surface fixture, when `cpg surface` runs, then the header says verdict partial with the site named (04).
4. Given uncommitted edits or a HEAD different from `graph_sha`, when any verb or MCP tool answers, then line 1 says STALE with both shas, and the default answer is at most 20 rows (01).
5. Given a hub function with 300 callers and 4 unresolved sites, when callers are listed, then 20 items and a cursor are returned and the unresolved block lists all top 5 sites (01, 11).
6. Given a handler that reaches a sink only via getattr, when `cpg path` runs under `--strict` or as an audit command, then it exits 1 and names the site; without `--strict`, an ordinary verb exits 0 with `verdict: partial` (03, 14).
7. Given any output format, when a mutation test removes the verdict field, then the build fails (14).
8. Given a selection-type question in a repo where tests are not indexed, when "no tests affected" would be printed, then it prints partial with reason "test file not indexed (run init --tests)" (10).

**Dependencies.** RF 3.1 (gap ledger, coverage scorecard and shared envelope), which extends today's MCP envelope (`status`, `partial`, `stale_nodes`, `truncated`, `not_ready`) and A1's resolution health; usefulness grows with A6 (method calls). Prerequisite of ranks 2, 8, 9, 10, 13, 14, 16. Uses rank 5's sha reporting for STALE.

**Open disputes.** Exit code for a gapped negative: resolved for the alpha as exit 0 plus `--strict`, with any future code added only to the versioned table; 03 and 14 accepted this only with audit commands defaulting to `--strict`. 11 wants a named "output given, some unresolved" class for diagnostic verbs once trace exists.

### 4.3 Rank 2. Task-named verbs instead of Cypher, on one shared reach and wrapper-closure primitive

*Draft #5; D21. Champions 04, 06, 12, 15, 03.*

**User need.**
- 04: "I will not write Cypher. My jobs are public surface, surface diff between releases, and docstring gaps."
- 12 Library maintainer: "My whole job is the usage table per symbol, per consumer."
- 15 Migration engineer: "My whole job is three questions: surface, order, remaining ... If I must write Cypher I will go back to grep."
- 06: "If I have to write Cypher I will use grep and my IDE instead."
- 03: "I need to ask my own questions, and I need them as verbs, not hand-written Cypher, with sources, sinks and sanitisers configurable per repo."

**How it works.** Three shared primitives: (a) a users-of-X closure covering imports, calls, re-exports, aliases, subclasses and wrapper chains, with the chain printed per row; (b) one public-surface definition from `__all__`, index re-exports or a `surface:` config block, named in the header; (c) reach from changed symbols to callers and tests. First alpha slice, in this order: `cpg surface [--undocumented]` and `cpg surface diff <ref> <ref>` (04); `cpg usage <pkg> [--by consumer|symbol] [--unused] [--internal-reach] [--sites]`; `cpg dead <module>`; `cpg migrate <pkg> [--wrapper]`; `cpg missing --calls <fn> --from <glob>`; read-only `cpg impact <symbol|file:line>` (05, 11) and `cpg impact --after-edit` with a remaining count (06). Usage rows carry symbol, consumer package, count, a kind column (call, import, subclass, alias, reach-through) and the chain (12). Surface rows carry the signature, docstring state and surface source (04). `cpg dead` prints "certainly unused" then "possibly used (reason)" by default (06). `migrate` prints `remaining: N` with the verdict, never applies top-N demotion, and its JSON is the same artifact `cpg ci` later emits as `migrate --summary` (15). 03 asks for the sources/sinks/sanitisers catalogue file format in the alpha with "unknown egress" as the default; taint stays later. All verbs use the envelope, output md/CSV/JSON deterministically sorted, default to 50 rows with a cursor, run on the memory store with no Docker, answer warm in under 5 s at 100k LOC (`migrate` under 20 s), exit 2 on an unknown package with "did you mean", and exit 3 on graph failure.

**User requirements.**
1. The system shall compute users of a symbol or package through one closure that follows imports, calls, re-exports, aliases, subclasses and wrapper chains, and shall print the chain per row.
2. The system shall use one public-surface definition for `surface`, `usage` and `migrate`, and shall name its source (`__all__`, index re-export or config) in the header.
3. The system shall provide `cpg surface`, `cpg surface --undocumented` and `cpg surface diff <ref> <ref>`, the last built from git without touching the working tree.
4. The system shall provide `cpg usage` with per-symbol counts per consumer and a kind column, and shall mark method-call counts as undercounted until receiver typing ships.
5. The system shall print both "certainly unused" and "possibly used (reason)" sections in `cpg dead` by default, and "certainly unused" shall require an empty gap list for that symbol, including string-name hits in non-code files.
6. The system shall print `remaining: N` in `cpg migrate` equal to the number of listed uses, with unresolved sites counted separately and with the verdict.
7. The system shall return exact totals regardless of the row cap, and the full set under `--format csv|json`.
8. The system shall produce byte-identical output for the same commit and config on any machine and either engine.
9. The system shall answer warm in under 5 s at 100k LOC (under 20 s for `migrate`), exit 2 with "did you mean" for an unknown package, and exit 3 on graph failure.

**Acceptance criteria.**
1. Given a module imported directly, via a package `__init__` re-export, under an alias and subclassed from another package, when `cpg usage <module> --by consumer` runs, then all four consumers appear with the names they use, the chain printed and a verdict line (06, 12).
2. Given a fixture package used by 6 consumers, when `cpg usage platform --by consumer --format csv` runs, then per-symbol counts match a hand count for every symbol, including aliased and re-exported uses (12).
3. Given outside code importing `platform/_internal`, when `cpg usage platform --internal-reach` runs, then each import is listed at `file:line` and the total equals the fixture's count (12).
4. Given tags v2.3 and v2.4 and a dirty working tree, when `cpg surface diff v2.3 v2.4` runs twice, then added, removed, renamed and signature-changed symbols are listed in the same order both times and the working tree is untouched (04).
5. Given package P used directly, through a wrapper module and through a re-export, when `cpg migrate P --format json` runs on two machines, then every use appears with its chain, remaining equals the listed uses, unresolved sites are counted separately, and the outputs are byte-identical (15).
6. Given a function moved out of a module with two callers left on the old path, when the after-edit check runs, then it lists exactly those two sites with remaining 2, and after they are fixed reports remaining 0 with verdict complete or `remaining 0; N unresolved sites could hide one` (06).
7. Given 10 handlers of which 3 lack `require_auth`, when `cpg missing --calls require_auth --from 'handlers/**'` runs, then exactly those 3 are listed (03).

**Dependencies.** RF 3.5 (surface manifest and consumer usage ledger), RF 3.7 (migration ledger), RF 3.8 (dead-code court), RF 3.4 (thin impact receipt), RF 3.12 phase 1 (security spine inventory). Roadmap A7 (exported surfaces, dead code, change impact), A3 (TS/JS consumers), A6 (method calls), A9 (agents). Needs rank 1. Needs a string-literal index over non-code files (RF 3.8) for `dead`.

**Open disputes.** Slice order: 04 insists on surface first, 12 on usage, 15 on migrate, 06 on dead and usage, 08 on `tour`/`where`; the journey puts surface first, then the others together. 03's sources/sinks catalogue in the alpha conflicts with the charter's v1 non-goal "Taint tracing, sources, sinks, sanitizers, findings" and needs an owner call. 05 wants a minimal `cpg where` and `cpg view <symbol>` with rank 9's release.

### 4.4 Rank 3. Zero-toolchain install: npm with prebuilt addons, automatic wasm fallback, Node 20 floor, cross-engine parity gate

*Draft #1; merges D01 and D02. Champions 04, 05, 08, 10, 12, 02, 11, 01, 15.*

**User need.**
- 04: "Anything that needs cargo or a clone is a hard stop on day one. I will not file an IT ticket to try a docs tool."
- 08 New hire: "I am on a company laptop, no admin, no Rust, no Docker, possibly Windows."
- 11: "If I have to install Rust, Docker or Node 24 on an unfamiliar jump box, I stop and read the code with grep instead."
- 06: "Node >=24 is a hard wall on a pinned corporate laptop."
- 13 CI pipeline: "Wasm and native must produce byte-identical findings, since determinism is a contract."

**How it works.** Publish `cpg` to npm. `npx -y cpg`, `bunx cpg`, `npm i -g cpg` and `npm i -D cpg` work with no clone, bun, Rust or Docker. Native addons ship as optional dependencies where they can be prebuilt (candidates: linux-x64, linux-arm64, darwin-arm64, darwin-x64, win32-x64). Everywhere else a tree-sitter wasm parser loads automatically; a failed native load falls back and never throws `NativeParserLoadError`. stderr gets one line naming the engine and the platform; stdout stays clean. `cpg --version` prints version, engine and Node. No postinstall compile, no install-time network fetch. `engines.node` is `>=20`, CI tests 20, 22 and 24, and below the floor cpg exits 4 within 1 s. Release gate: on a fixture corpus, wasm and native produce byte-identical finding ids, ordering, coverage verdicts and SARIF/JSON; the engine name appears in metadata only.

**User requirements.**
1. The system shall install and run from npm with no clone, bun, Rust, Docker or admin rights.
2. The system shall load a prebuilt native addon when one matches the platform and shall otherwise load the wasm parser automatically, without throwing.
3. The system shall print exactly one stderr line when running on wasm, naming the engine, the expected slowdown and the platform, and shall keep stdout free of it.
4. The system shall run no postinstall compile and make no network fetch at install time beyond the package manager's own download.
5. The system shall support Node 20, 22 and 24, and on a lower version shall exit 4 within 1 s with `cpg needs Node >=20 (found X)`, leaving nothing half-installed.
6. The system shall print version, engine and Node from `cpg --version`.
7. The release process shall block a release when native and wasm differ in finding ids, ordering, coverage verdicts or SARIF/JSON bytes on the fixture corpus.
8. The system shall never let the engine name change a finding id.

**Acceptance criteria.**
1. Given clean Node 20 containers on ubuntu-x64, linux-arm64, Windows 11 and Intel macOS with no Rust or Docker, when `npx cpg@<ver> --version` runs, then it finishes in under 60 s with exit 0 and prints the engine (02, 08, 15).
2. Given a clean win32-x64 Node 20 container whose only network is an internal npm mirror, when `npx cpg@<ver> --version` and `cpg index` run on a fixture, then both succeed, stderr carries one wasm line, stdout is clean, and the JSON matches native byte for byte (14).
3. Given the fixture corpus on both engines, when `cpg index` and `cpg analyze --format sarif --check-determinism` run, then ids, ordering, verdicts and SARIF are byte-identical and the release fails if they are not (10).
4. Given a Windows 11 or Intel Mac laptop and a pre-indexed repo, when `npx -y cpg@0.x impact <file:line>` runs, then the output is byte-identical to the linux-x64 native result (11).
5. Given Node 18, when any cpg command runs, then it exits 4 in under 1 s with the floor message and no other output (06).
6. Given the native addon deliberately removed on linux-x64, when `cpg index` runs, then it falls back to wasm with the one stderr line and exits 0.

**Dependencies.** Fixes G1, G2, G3. Reopens ND-13 point (2) and controller decision 170 ("no wasm fallback"). ND-13 point (3) already holds the native trees equal to web-tree-sitter node by node in CI "until web-tree-sitter is removed"; that harness is the natural start of the parity gate, and removing web-tree-sitter should wait for this decision. Lowering `engines.node` needs a check of what depends on Node 24. Not in `ranked-features.md` (that ranking covered analysis features, not packaging). Prerequisite of every other rank.

**Open disputes.** The exact list of native targets to prebuild. 13 and 14 want the binary as the headline artifact (settled by Q1 as a wrapper). The cost of the parity gate on cpg's own CI is unsized.

### 4.5 Rank 4. Stable versioned finding ids, baselines that are green on day one, and a tested exit-code and output contract

*Draft #3; merges D14 and D28. Champions 13, 09, 07, 02, 12, 15, 10.*

**User need.**
- 13: "A finding id that changes when the code it points at did not change (or a non-deterministic run), which makes the baseline gate flake or fail on old debt. I will turn the gate off and uninstall."
- 09 Tech lead: "If the first CI run fails on old debt, my team turns the gate off on day one."
- 07 PR reviewer: "'New in this PR' is the only finding I want."
- 10 Test engineer: "My CI job has to tell 'selection says run nothing' apart from 'the tool broke'."

**How it works.** Finding ids hash rule, qualified symbol and a location-free shape, carry an id-scheme prefix, and exclude rank, line numbers and absolute paths. `cpg baseline init` writes a committed, sorted baseline with no timestamps and `idScheme: 1`. `analyze --baseline` and `check --baseline` exit 1 only on new ids and print `N fixed, run cpg baseline update --shrink` (shrink only removes). A renamed symbol reports as new and fixed together and says so. A missing or older-scheme baseline exits 2; only `cpg baseline migrate` changes the file. A git-ignored personal baseline under `.cpg/` is optional (06). The same id scheme covers analyze findings, rule violations, internal-reach and migration uses (15). `analyze --against <base-ref>` gives a baseline-free per-PR "new" (07). The exit-code table (section 2.5) is versioned with a golden test and includes the selection fail-safe clause (10). SARIF, JSON and JUnit carry `schemaVersion`, are sorted, and contain no timestamps, absolute paths or hostnames. `--check-determinism` runs twice and byte-diffs; cpg's release CI runs it on npm native, npm wasm and every standalone binary (13).

**User requirements.**
1. The system shall derive finding ids from rule, qualified symbol and a location-free shape, prefixed with the id-scheme version, and shall exclude rank, line numbers, absolute paths and engine.
2. The system shall write a baseline that is sorted, free of timestamps and stamped with `idScheme`.
3. The system shall exit 1 under `--baseline` only when a finding id is absent from the baseline.
4. The system shall exit 2 for a missing baseline, an older id scheme or a config error, and shall never rewrite a baseline except through `cpg baseline migrate` or `baseline update --shrink`, which only removes ids.
5. The system shall exit 3 for any tool or graph failure, never 0 or 1, append the doctor summary, and write no partial SARIF as if it were a result.
6. The system shall use one id scheme for analyze findings, rule violations, internal-reach and migration uses.
7. The system shall compute new findings between a base ref and head with `--against <ref>` and no committed baseline.
8. The system shall publish the exit-code table as a versioned artifact with a golden test.
9. The system shall produce byte-identical SARIF, JSON and JUnit for one commit across runs, engines, machines and distribution channels.

**Acceptance criteria.**
1. Given a baselined repo with 5 findings in one file, when the file is moved or a function shifted down ten lines and `cpg ci` runs on both engines, then 0 findings are new, the exit is 0, and ids are byte-identical (09, 10, 13, 15).
2. Given a branch adding exactly one import cycle, when `cpg ci` runs, then exactly 1 new finding is reported with an annotation at the import line and the exit is 1 (07, 13).
3. Given a forced crash in the parser, graph or SARIF writer, when `cpg analyze --baseline` runs, then it exits 3, appends doctor output and writes no SARIF result (10, 13).
4. Given the same commit, when `analyze --baseline --format sarif --check-determinism` runs on wasm, native and the standalone binary, then all outputs are byte-identical with no timestamps, paths or hostnames (13).
5. Given a baseline with `idScheme: 0`, when `analyze --baseline` runs, then it exits 2 with `run cpg baseline migrate` and the file is unchanged (13).
6. Given a repo with no baseline file and a PR adding one cycle, when `cpg analyze --against origin/main` runs, then exactly 1 new finding is reported (07).
7. Given 3 fixed findings, when `--shrink` runs, then exactly those 3 ids are removed and none added (09).

**Dependencies.** RF 3.2 (structural fingerprint ids, baseline, suppressions, determinism contract); roadmap A2 (`cpg analyze`). Replaces decision 157a's "exit 3 on any warning". Needs rank 3's parity gate. Prerequisite of ranks 6, 10, 15, 16.

**Open disputes.** 11 wants a named "output given, some unresolved" class for diagnostic verbs (deferred with trace). Whether personal baselines ship in the alpha or with refactor sessions.

### 4.6 Rank 5. Content-hash disk cache under `.cpg/`, shared by every front door and restorable in CI

*Draft #4; D15. Champions 06, 10, 13, 12, 01, 05.*

**User need.**
- 06: "If every launch re-indexes 100k lines (up to 10 minutes), I will not keep it open across dozens of commits."
- 10: "Selection that costs a 10-minute full re-index is slower than the time it saves."
- 11: "The graph is cold or stale when the alert fires and the tool does not say so."
- 05 Feature developer: "On one ticket the panel can show a caller while my agent says there are none."

**How it works.** The memory-store graph persists to `.cpg/cache`, keyed per file by content hash plus cpg version, schema version and idScheme; test files are included. The key holds engine-independent content only, and the envelope shows the engine (15). Start-up loads the cache and re-parses changed files; branch switches and rebases do the same. Writes are atomic (temp file plus rename) and single-writer locked; a reader that finds a lock or a torn entry discards only that entry and reports it in `graph_status` (10). A corrupt or version-mismatched cache is discarded with one line and rebuilt, never served as fresh. No Docker, no FalkorDB. `cpg init` tells the user to git-ignore `.cpg/`. The editor worker, `cpg watch` and the MCP server read and write this cache and report engine, store and sha. The alpha logs sha and engine mismatches between processes. The documented restore path covers `actions/cache` and the laptop case (index once on a calm day, or restore the CI cache artifact) (11).

**User requirements.**
1. The system shall persist the graph to `.cpg/cache` keyed per file by content hash, cpg version, schema version and idScheme, independent of engine.
2. The system shall re-parse only files whose hash changed, on start, branch switch and rebase, and print a reuse line (`cache: 4,312/4,400 reused, 1.8s`).
3. The system shall start warm in under 5 s and reflect a 10-file change in under 2 s at 100k LOC.
4. The system shall write cache entries atomically under a single-writer lock and survive Ctrl-C and concurrent writers without corruption.
5. The system shall discard a corrupt or mismatched cache with one line and never serve it as fresh.
6. The system shall have every front door read and write the same cache and report engine, store and graph sha in `graph_status` and the envelope.
7. The system shall log graph-sha and engine mismatches between the editor, watch and MCP processes during the alpha.
8. The system shall, for a query verb with no cache and no running index, exit 3 within 2 s with `no graph cached; run cpg index (est Ns)` and never start an index unannounced.

**Acceptance criteria.**
1. Given a 100k LOC repo with a warm cache and a 10-file commit, when any verb runs, then only those files re-parse, the reuse line shows it, the answer arrives within 5 s, and STALE appears if the graph sha differs from the checkout (06).
2. Given two concurrent indexers on one repo, when both finish, then `cpg doctor` reports a healthy cache (10).
3. Given one flipped byte in a cache file, when the next run starts, then it rebuilds with a note and returns byte-identical answers (10, 13).
4. Given a restored CI cache, when findings are computed, then they are byte-identical to a cold run (13).
5. Given no `.cpg/cache`, when a query verb runs during an incident, then it exits 3 within 2 s with the hint and doctor's fix line and starts no index (11).
6. Given the editor and MCP server open on one repo, when a file is saved, then both report the same graph sha within 2 s, or the panel shows the "disagrees with agent graph" flag (05, 08).

**Dependencies.** Fixes G4; makes G5 visible. Consistent with PR3 (the graph stays a cache). Later CI snapshots (D30, RF 3.6's commit-keyed store) reuse this one format and one mismatch rule (02, 06). Roadmap A5 (findings that stay true while editing). Prerequisite of ranks 6, 9, and the warm targets of rank 2.

**Open disputes.** Whether the cache alone settles editor/agent disagreement (most seats) or a shared engine is still needed (01, 05, 08): settled by the alpha's mismatch log.

### 4.7 Rank 6. CI channel: `cpg ci`, plus a GitHub Action wrapping one checksummed standalone binary built from the npm artifact

*Draft #6; merges D05 and D03. Champions 07, 13, 09, 15, 14.*

**User need.**
- 07: "The tool has to come to me, and it has to be cheap to add to a repo I do not own."
- 13: "I run in a fresh container with a few minutes of budget. I need a pinned, checksummed, zero-build install and a documented cache."
- 09: "Cheap to run without anyone tending it means CI."
- 14: "A checksummed standalone binary that needs no admin rights and no package manager is what a security team will approve."

**How it works.** One release pipeline produces the npm packages and, from the same build, per-platform binaries with SHA256SUMS and an install.sh into `~/bin`. `cpg ci` is the product (section 2.5). `uses: cpg/action@v1` with `version:` is a thin wrapper: download, verify (exit 3 on mismatch, nothing runs), restore cache, `cpg ci`. It needs only `contents: read` (plus `pull-requests: write` when commenting) and has no Node pin, Rust, bun or Docker steps. Opt-in mapping of exit 3 to a neutral check conclusion; the process still exits 3. During the alpha the binary is for CI and locked-down hosts only; notarisation and SmartScreen are public-release items (02).

**User requirements.**
1. The release pipeline shall build npm packages and standalone binaries from the same build and publish SHA256SUMS for the binaries.
2. The system shall provide `cpg ci`, which restores the cache, indexes incrementally, runs `analyze --baseline` and `check`, writes SARIF and writes a job summary.
3. The job summary shall carry per-phase timings, cache hit or miss and a per-package health table, and compared output shall carry no timings.
4. The Action shall verify the binary checksum before running and exit 3 on mismatch without running anything.
5. The system shall finish `cpg ci` cold in under 2 min and warm in under 30 s at 100k LOC, and treat a missing cache as a cold run with a note.
6. The system shall exit 3 with the URL tried on a failed download and exit 4 on an unsupported platform.
7. The system shall produce byte-identical results from GitHub, GitLab (install.sh) and a laptop npm install.
8. `cpg ci` shall emit `cpg summary --format json` as an artifact and, when configured, `migrate --summary` JSON.
9. `cpg ci` shall stop with exit 3 and doctor output if a cold run would exceed S8's budget, and shall never emit partial findings as complete.

**Acceptance criteria.**
1. Given a cold GitHub runner and a 100k LOC repo, when the pinned Action runs, then it finishes in under 2 min cold and under 30 s warm, with timings and cache status in the job summary only (09, 13).
2. Given a tampered binary checksum, when the Action runs, then it exits 3 before anything runs (07, 13).
3. Given a GitLab job using only the install.sh one-liner, when `cpg ci` runs on the same commit, then the exit code and SARIF bytes equal the GitHub run (13).
4. Given a deleted cache, when `cpg ci` runs, then it indexes cold, notes it, and passes (09).
5. Given the workflow on ubuntu-latest, when inspected, then it has no Rust, bun, Docker or Node pin step (07).
6. Given a merge to the default branch, when `cpg ci` finishes, then a summary JSON under 20 KB is available as an artifact (09).

**Dependencies.** RF 3.6 (PR delta gate; its store is later). Fixes G6's "no CI action". Needs ranks 3, 4, 5.

**Open disputes.** 07 wanted the Action as the front door; settled as one build. macOS notarisation and Windows SmartScreen for the binary (02) are unresolved and only matter for laptop use.

### 4.8 Rank 7. First run: read-only `cpg init`, honest agent registration, progress with partial results, and a first-look card led by the coverage scorecard

*Draft #10; merges D08, D09, D10 and D11. Champions 01, 05, 08, 04, 10.*

**User need.**
- 04: "Any tool that writes to AGENTS.md, CLAUDE.md or creates files without showing me is a trust breach with the engineers."
- 01: "I also need an AGENTS.md block that does not promise tools that do not exist. Otherwise I will call impact_of, get an error, and lose trust on the first call."
- 08: "Cold-start on a big monorepo is when I decide whether this tool is worth my day."
- 10: "Today tests are excluded from the graph, so for my job the tool has no input."
- 04: "Ten minutes of silence on a large repo and I assume it hung and kill it."

**How it works.** As in section 2.3: dry-run init with a diff, `--write` for config only, `--tests` to index tests as test code, zero questions with a committed config (also from the `.vsix`), flags only. `cpg init --agent [--dry-run|--yes|--undo]` writes `.mcp.json` and a marked AGENTS.md block from `tools/list`. Progress within 2 s in CLI, status bar and `graph_status` (under 1 s); non-TTY every 5 s; stall notice at 60 s; partial answers marked; package map and entry points first. First-look card with the scorecard as headline, the fixed disclaimer, "nothing was sent anywhere", rank 8's top list, and skippable next steps; JSON with exit 0.

**User requirements.**
1. `cpg init` shall write nothing by default and shall write only `cpg.config.yaml`, and only with `--write`.
2. `cpg init` shall detect languages, roots, workspaces, test frameworks and test directories, and offer `--tests`.
3. `cpg init` shall ask no questions when a committed config exists, and the `.vsix` shall run the same read-only init on folder open.
4. `cpg init --agent --yes` shall write a repo-committed `.mcp.json` entry with no absolute paths and a marked AGENTS.md block generated from `tools/list`, stating the method-call undercount.
5. A second `cpg init --agent --yes` shall produce an empty diff, and `--undo` shall restore both files byte for byte.
6. The system shall show a progress line with percent, counts and ETA within 2 s, print every 5 s when not on a TTY, and print a stall notice after 60 s without progress.
7. The system shall mark answers given during indexing `partial: true` with the percentage.
8. The first-look card shall lead with the per-language coverage scorecard by cause, include "nothing was sent anywhere" and the fixed "structural graph only" line, and be available as JSON with exit 0.
9. Every verb shall work without init and without a config, using detected defaults.

**Acceptance criteria.**
1. Given a clean checkout, when `cpg init` runs, then `git status` stays clean; with `--write`, only `cpg.config.yaml` appears (04).
2. Given a repo with a committed config, when `cpg init` runs or the folder opens in VS Code, then no questions are asked, indexing shows progress within 2 s, and the card shows the scorecard (08).
3. Given a release with no `impact_of`, when `cpg init --agent --yes` runs twice, then the second diff is empty and the block never contains the string `impact_of` (01).
4. Given an existing AGENTS.md, when `--undo` runs after `--yes`, then the file is byte-identical to the original (01).
5. Given a 100k LOC repo, when indexing starts, then a progress line appears within 2 s, Ctrl-C mid-index followed by a rerun succeeds, and no screen is silent for more than 2 s (04, 08).
6. Given a repo with pytest, when `cpg init --tests --write` runs and `cpg index` follows, then the card reports a non-zero test count (10).
7. Given a non-interactive run, when the card prints, then the JSON form carries the same scorecard and exits 0 (08).

**Dependencies.** Fixes G6's `cpg init` and agent registration. RF 3.1 (scorecard). Roadmap A9 (agents). Needs `cpg mcp` implemented in the `cpg` bin (reserved today). Uses ranks 1, 5, 8.

**Open disputes.** Goal-adaptive cards (D12) deferred. 08 wants tour-first next steps once `cpg tour` exists.

### 4.9 Rank 8. Ranked, certainty-tagged top list with disclosed hidden counts; presentation only

*Draft #8; D13. Champions 02, 09, 07.*

**User need.**
- 02 Software architect: "If the first report does not give me ten ranked findings I could take to planning, and every one of them is true, I will not open a second report."
- 09: "My engineers must agree the numbers are real."
- 14: "Demotion without disclosure is dangerous ... a tidy top ten reads as a clean bill of health."

**How it works.** `cpg analyze` with no flags prints the scorecard line, then about 10 findings ranked by centrality times estimated fix cost, each tagged `certain` or `depends on N unresolved edges` (formula via `--explain-score`). Cycles name one edge to break at `file:line`. Uncertain items sit below certain ones; the header is mandatory (`10 of 143 shown; 131 hidden (97 uncertain, 34 low rank)`). Below 95% import resolution, cycle and layer findings print under an `import graph incomplete` banner. `--by package` gives a deterministic per-package order. Rank and cutoff are presentation only. Summaries print `certain N / total M` (09). Selection, migrate, usage and dead verbs never apply demotion to sets or totals.

**User requirements.**
1. The system shall print the coverage scorecard line before any finding in default `cpg analyze` output.
2. The system shall tag every listed finding `certain` or `depends on N unresolved edges`.
3. The system shall list certain findings above uncertain ones.
4. The system shall always print the shown/hidden header with uncertain and low-rank counts.
5. The system shall name one edge to break at `file:line` for each cycle.
6. The system shall print cycle and layer findings under an `import graph incomplete` banner when import resolution is below 95%.
7. The system shall never let rank or the top-N cutoff affect ids, baselines, exit codes, selection sets or totals.
8. The system shall print the scoring formula with `--explain-score` and a deterministic order with `--by package`.

**Acceptance criteria.**
1. Given a real monorepo with 3 known cycles and 1 hub and 20 planted dynamic-dispatch lookalikes, when `cpg analyze` runs, then the top 10 holds the 3 cycles and the hub, each cycle names an edge, and 0 lookalikes appear (02).
2. Given unresolved imports, when `cpg analyze` runs, then the header reads `10 of N shown; M hidden (K uncertain)` and N equals the full count used in planning documents (09).
3. Given a demoted uncertain finding, when the baseline is written, then the finding is in it (13).
4. Given the same commit, when `--by package` runs twice, then the order is identical (09).
5. Given `--all`, when run, then every hidden finding appears with its tag.

**Dependencies.** RF 3.10 (ranked debt queue); roadmap A2 (cycles, hubs) and A8 (centrality). Needs rank 1 for tags and rank 4 for ids. The acceptance test above is a proposed alpha exit criterion (02).

**Open disputes.** 02 wants the top list in the same release as the CI gate. 06's "possibly used shown by default" is a `cpg dead` rule, already in rank 2.

### 4.10 Rank 9. `impact_of` and after-edit checks on the shared reach primitive, plus an after-write freshness wait

*Draft #12; merges D20 and D19. Champions 05, 01.*

**User need.**
- 05: "Before I change a signature I need every caller and importer ranked, with unresolved sites named. If this works I stay. If it misses callers I go back to grep."
- 01: "I edit a file and immediately ask who calls a function in it. A stale answer that does not say it is stale breaks my edit-then-re-ask loop."
- 11: "Make `impact <file:line>` work on a warm cache and fail fast with a doctor line when there is no cache."

**How it works.** `cpg impact <symbol|file:line>` and MCP `impact_of(symbol, change?)` render rank 2's reach primitive: direct then transitive callers and importers at `file:line` with a one-line snippet, ranked by distance then fan-in, capped at 25 items and about 500 tokens, with the unresolved sites first. An ambiguous symbol lists candidates. A `file:line` resolves to the enclosing symbol, or prints "frame not in graph" (11). `--after-edit` / `check_callers` lists sites whose arity or names no longer match. `impact_of` appears in `tools/list` and AGENTS.md only once it ships. `wait_for_ready(after_write=true, paths?, timeout_ms default 3000, max 10000)` ships early with ranks 1 and 5 (01) and is honoured by every front door, including the editor (05). The read-only CLI `cpg impact` is in rank 2's first slice; the full `impact_of`, the editor lens, minimal `cpg where` and `cpg view <symbol>` come in the next release (05).

**User requirements.**
1. The system shall list direct then transitive callers and importers of a symbol at `file:line`, ranked by distance then fan-in, capped at 25 items.
2. The system shall list unresolved sites before the items, with reasons, inside the envelope.
3. The system shall resolve a `file:line` to its enclosing symbol and print "frame not in graph" when it cannot, never a guess.
4. The system shall list candidates for an ambiguous symbol.
5. The after-edit check shall list exactly the call sites whose arity or argument names no longer match, and return empty with verdict complete when all are fixed.
6. `wait_for_ready(after_write=true)` shall return `caught_up:true` within about 2 s of a single-file save at 100k LOC, or `{caught_up:false, pending_files}` at the timeout, after which envelopes carry `stale: true`.
7. The system shall run `cpg impact` against the warm cache and never start an index.
8. The system shall not list `impact_of` in `tools/list` or AGENTS.md before it ships.

**Acceptance criteria.**
1. Given a function with 6 callers across 3 files and 1 getattr site, when a signature change is saved and `cpg impact` runs (or the agent calls `impact_of` after `wait_for_ready`), then within 2 s the callers appear at `file:line`, the getattr site first, and the verdict is partial (05).
2. Given an agent edits one file and calls `wait_for_ready(after_write=true, paths=[that file])`, then it returns `caught_up:true` within about 2 s, or `caught_up:false` with the file pending, and the next envelope carries `stale:true` (01).
3. Given a warm cache and a traceback frame `svc/billing.py:212`, when `cpg impact svc/billing.py:212` runs, then within 5 s it prints the enclosing symbol, callers, and the sha line first (11).
4. Given a PR that changes a default argument of a function with callers in other packages, when impact runs, then outside callers appear within 25 items with unresolved method-call sites first (07).
5. Given callers all updated after an edit, when `--after-edit` runs, then it returns empty with verdict complete (01).

**Dependencies.** RF 3.4 (blast-radius receipt), RF 3.9 (save-time delta); roadmap A7 (change impact), A9; recall follows A6. `path_between` already has an impact mode. Adding `impact_of` meets the twelve-tool MCP cap (section 8).

**Open disputes.** 05 wanted this ranked higher; resolved by shipping the read-only CLI form and the freshness wait earlier. 06 wants `--after-edit` with migrate in the first slice (adopted).

### 4.11 Rank 10. Architecture and migration rules as reviewable config, with reasoned, expiring suppressions

*Draft #9; D26. Champions 02, 15, 13.*

**User need.**
- 02: "Rules are something that runs on you. That is the retention argument."
- 15: "Without a CI rule that fails on new imports, the migration never converges."
- 13: "Those rules must live in a reviewed file in the repo, and not in a graph label."

**How it works.** A `rules:` block in `cpg.config.yaml`: forbid edges (`packages/* -> apps/*`), `private: {path, allow}`, `no_cycles`, `max_fan_in`, `forbid: {import: flask, via_wrappers: true}` with `except` globs. `cpg check` quotes each offending import at `file:line`, shows the full path when transitive, and uses rank 4's ids and baseline. Suppressions need `reason` and `owner`, may carry `expires`. A rule resting on unresolved imports prints `PASS with N unresolved imports that could violate`; `--strict` fails it. `cpg rules init [--migrate <pkg>]` drafts rules as a diff and writes nothing without confirmation. Migration uses and rule violations share ids, so a banned-import baseline shrinks as a migration lands (15).

**User requirements.**
1. The system shall read architecture and migration rules from `cpg.config.yaml`, never from graph labels.
2. `cpg check` shall quote each offending import line at `file:line` and the full path for a transitive violation.
3. `cpg check` shall use rank 4's ids and baseline so that enabling a rule on existing debt exits 0.
4. The system shall exit 2 for a suppression without a reason and exit 1 for an expired suppression, naming the owner.
5. The system shall print `PASS with N unresolved imports that could violate` instead of a bare PASS, and fail under `--strict`.
6. `forbid ... via_wrappers: true` shall count imports of any module in the package's wrapper closure.
7. `cpg rules init` shall draft rules and `except` lists as a diff, flag rules already violated, and write nothing without confirmation.
8. A graph failure during `cpg check` shall exit 3, never 1.

**Acceptance criteria.**
1. Given `forbid packages/* -> apps/*` and one transitive violation, when `cpg check` runs, then it quotes the import line, shows the path, and is green on day one through the baseline (02).
2. Given an unresolved dynamic import in `packages/`, when `cpg check` runs, then it prints the PASS-with-unresolved line, never a bare PASS (02).
3. Given a suppression with no reason, then exit 2; with `expires` yesterday, exit 1 naming the expiry and owner (13).
4. Given a new `import flask` and a new import of wrapper `core.http`, when `cpg check` runs, then it exits 1 naming both lines and the rule id; adding the path to `except` gives exit 0 (15).
5. Given a cache killed mid-run, when `cpg check` runs, then it exits 3 (15).

**Dependencies.** RF 3.3 (architecture-as-tests); roadmap A1, A2, A3 and A8's open layer-rule question. Reopens the charter's v1 non-goal "Persisted architectural labels, layer rules"; 02 asks that owner sign-off be a named alpha prerequisite. Needs ranks 4 and 6.

**Open disputes.** Whether rules ship in the same alpha as the gate (02) or after it. The charter question above.

### 4.12 Rank 11. Failure and upgrade path: `cpg doctor` everywhere, and upgrades that never silently change answers

*Draft #11; merges D33 and D35. Champions 11, 13, 09, 14, 15, 03.*

**User need.**
- 11: "At 2 a.m. a tool failure must be diagnosed in one screen, not a debugging session."
- 09: "Trend lines and baselines break if an upgrade silently shifts counts."
- 14: "A report I filed must be reproducible a year later."

**How it works.** As in section 2.6. Doctor reports `cache: none` as a failure with a fix line (11) and the offline state; it is an MCP tool that works when indexing fails (01). Upgrades: pinning, the patch-release rule, release-note section, `cpg upgrade-check`, explicit `baseline migrate`, engine/resolver/idScheme versions recorded in every report and summary, the "rebuilding" label, and exit 3 on a newer graph format.

**User requirements.**
1. `cpg doctor` shall print one screen in under 1 s with no index, no network and no prompts, and a fix line per failure.
2. `cpg doctor` shall report platform, Node, engine and addon status, config source, cache path and hit/miss, store, graph sha against HEAD, tests indexed, per-language resolution and offline state.
3. The system shall append doctor's failing lines to any exit 3.
4. The MCP server shall expose doctor even when indexing has failed.
5. `cpg doctor --bundle` shall write a local file with hashed paths and no source content, and send nothing.
6. A patch release shall not change finding ids or output schemas.
7. `cpg upgrade-check <ver>` shall print a finding and metric diff between versions with causes.
8. Every report and summary shall record engine, resolver and idScheme versions.
9. The system shall exit 3 with `upgrade cpg to X` when the graph format is newer than the binary.

**Acceptance criteria.**
1. Given the graph removed, when `cpg doctor` runs, then it reports `cache: none` with a fix line in under 1 s (11).
2. Given the native addon broken, when `cpg doctor` runs, then it shows the failure and names the wasm fallback (03).
3. Given a forced exit 3 in `cpg ci`, when the log is read, then doctor's summary is in it (13).
4. Given `--bundle`, when the file is inspected, then it holds no file contents and no absolute home paths, and it runs under `unshare -n` (03).
5. Given a version change that alters decorator handling, when `cpg upgrade-check` runs, then it lists the changed metric and cause, and `analyze --baseline` with the old baseline prints a pointer to `baseline migrate` without re-identifying (09, 15).

**Dependencies.** RF 3.2 (determinism, id-scheme versioning). Builds on today's `cpg doctor`. Diagnoses G2-G5.

**Open disputes.** None material.

### 4.13 Rank 12. Verifiable offline guarantee and trust bundle, light slice first

*Draft #7; D06. Champions 03, 14.*

**User need.**
- 03: "Gate zero. I use this on client code under NDA. If I cannot show my client that nothing leaves the machine, I cannot even index."
- 14: "The offline guarantee must be provable rather than promised."

**How it works.** Alpha slice: the "no telemetry, no network calls" line on first run, `--version --verbose` and the docs; a real `--offline` guard (`CPG_OFFLINE=1` or `offline: true`) covering CLI and MCP, allowing FalkorDB only on localhost or a unix socket, and on by default for audit and report commands; SHA256SUMS, a CycloneDX SBOM and the `unshare -n` suite result with each release; `docs/security-statement.md` with plain `sha256sum -c` and SBOM checks, opt-in network features by name, and a dated plan for signing (03, 14). Later: Sigstore/cosign or minisign, SLSA provenance, `cpg verify-release`, before any public release.

**User requirements.**
1. The system shall state on first run and in `--version --verbose` that it sends no telemetry and makes no network calls.
2. Under `--offline`, any socket or DNS attempt to a non-local host shall exit 3 naming the host or call site.
3. `--offline` shall be the default for audit and report commands.
4. Each release shall publish SHA256SUMS, a CycloneDX SBOM and the result of the test suite run under `unshare -n`.
5. `docs/security-statement.md` shall state what is read, written and never sent, give the verification commands, list opt-in network features by name, and name the date for signed provenance.
6. Signed provenance shall ship before any public release.

**Acceptance criteria.**
1. Given `CPG_OFFLINE=1` and a build that attempts a socket, when `index`, `analyze` or `mcp` runs, then it exits 3 naming the call site and no packet leaves the machine (03, 14).
2. Given the release suite, when run under `unshare -n`, then it passes (14).
3. Given a release archive, when `sha256sum -c` runs as documented, then it passes; tampering makes it fail.
4. Given the SBOM, when compared to the lockfile, then it lists no dependency absent from it (03).

**Dependencies.** PR7. Rides with rank 3's first release. Not in `ranked-features.md` as a feature.

**Open disputes.** Whether signing must ship with the first alpha (03, 14 earlier) or may follow (02, 04): resolved as "follows, with a date, before public release".

### 4.14 Rank 13. Scoped, deterministic pictures and orientation: package map, subsystem view, Mermaid flow, `cpg tour`, `cpg where`

*Draft #13; merges D22 and D23. Champions 08, 04, 02.*

**User need.**
- 08: "My whole job is orientation: package map, central modules, entry points, follow one request."
- 04: "A diagram that changes without code changing means I cannot trust it and my docs churn."
- 02: "I need to show one subsystem to other people on a slide."

**How it works.** First slice: `cpg view --packages` (20-60 boxes, central larger, the rest as "other (N)") and `cpg view <subsystem> --out x.svg|--format mermaid`, deterministic, with a footer naming commit, cpg version and omitted unresolved edges. Over 60 nodes collapse with a note; `cpg view .` is refused. Unresolved structure is dashed and labelled. Node and edge order come from sorted qualified names (04). A minimal `cpg tour` reaches the first-look card and the `.vsix` panel in the alpha (08). Second slice: `cpg flow <fn|route> --format mermaid` and the full tour. Later: `cpg where` / MCP `where_is` (05 asks to bring a minimal one forward with rank 9).

**User requirements.**
1. The system shall render at most 60 nodes per view, collapsing the rest with a note.
2. The system shall refuse an unscoped whole-graph view and point to the package map.
3. The system shall draw unresolved or dynamic structure dashed and labelled, never omit it.
4. The system shall order nodes and edges by sorted qualified names, so two runs on one commit are byte-identical.
5. Every view shall carry a footer with commit, cpg version and the count of omitted unresolved edges.
6. A view of a partial graph shall render and say "partial, N%".
7. Every box shall link to source.

**Acceptance criteria.**
1. Given one commit, when `cpg flow create_order --format mermaid` runs twice and again after one callee is renamed, then the two runs are byte-identical and the rename changes only that callee's lines (04; proposed as a release gate).
2. Given a partially indexed monorepo, when `cpg view --packages` runs, then it shows at most 60 boxes, dashed unresolved structure, a "partial, N%" note and source links (08).
3. Given a package with more than 60 neighbours, when `cpg view <subsystem> --format mermaid` runs, then it collapses to 60 or fewer with an "other (N)" note (02).
4. Given the ticket "add bulk export to the reports page", when `cpg where export` runs warm, then up to 10 candidates grouped by module and kind appear in under 5 s and include the right module (05, later slice).

**Dependencies.** RF 3.13 (trace, narrative diagrams, package-map renderer); roadmap A8 (communities), A10 (order); PR6. RF 3.11 for `where`.

**Open disputes.** 08 wants the tour as the first verb; resolved as a minimal tour in the alpha. 05 wants `where` and `view <symbol>` earlier.

### 4.15 Rank 14. Evidence for skeptics and non-users: explain, why-not, prove, and commit-stamped report artifacts

*Draft #16; merges D34, D32 and N14. Champions 14, 03, 12.*

**User need.**
- 03: "I will only trust a finding if I can replay it and read the source lines myself."
- 14: "I need a self-contained artifact I can attach to an audit file, produced by an engineer or CI and readable by a non-engineer."
- 12: "When a team says 'we don't use that', or I say 'you do', I need to show them the exact line."

**How it works.** Every finding, path and count has a stable id. `cpg explain <id>` prints each supporting edge with its source line and whether it is resolved, inferred (`~`) or heuristic. `cpg why-not A B` names the missing or unresolved edge or the stopping sanitiser, labelled "tool limit (resolver)". `cpg prove <path-id>` replays hop by hop and exits non-zero if a hop no longer matches. All lookups, never a re-index. Reports are self-contained md/html/json stamped with tool, engine, idScheme, commit, config and catalogue hashes, with a mandatory "Not covered" section, the fixed "structural graph only" line, an attestation hash, no absolute paths, byte-identical apart from one timestamp line, and `--strict` and `--offline` by default. The sources/sinks and pii catalogue is one reviewable, hashed file format; unlisted sinks are "unknown egress".

**User requirements.**
1. `cpg explain <id>` shall print each supporting edge with its source line and its resolution class.
2. `cpg why-not` shall name the missing or unresolved edge or the stopping sanitiser and label resolver gaps "tool limit (resolver)".
3. `cpg prove <path-id>` shall exit non-zero and name the hop when a hop no longer matches the source.
4. These commands shall read the graph only and never re-index.
5. Reports shall carry tool, engine, idScheme, commit and config and catalogue hashes, a non-removable "Not covered" section and the fixed disclaimer line.
6. Regenerating a report on the same commit shall produce byte-identical output apart from one isolated timestamp line.
7. Report commands shall default to `--strict` and `--offline`.

**Acceptance criteria.**
1. Given a reported path id and an edited hop, when `cpg prove` runs, then it exits non-zero naming the hop (03).
2. Given a committed report, when regenerated on the same commit, then only the timestamp line differs, the "Not covered" section is present and no absolute paths appear (14).
3. Given a consumer that uses a symbol only through a re-export, when `cpg usage <symbol> --explain <consumer>` runs, then each hop is shown at `file:line` (12).
4. Given a pair with no path because of a getattr gap, when `cpg why-not` runs, then it names the site and labels it a tool limit (14).

**Dependencies.** RF 3.12 (security spine), RF 3.1. Field-level tracing needs roadmap A11 (U11.7), so audit traces may slip past the alpha. Taint is a charter v1 non-goal.

**Open disputes.** 03 notes a body hash attests integrity, not correctness. Timing of audit reports relative to A11.

### 4.16 Rank 15. History in CI: per-merge summaries, trend, ratchet and planning brief

*Draft #15; merges D29 and N09. Champions 09, 15.*

**User need.**
- 09: "Without per-commit history, cpg is a one-off report."
- 15: "The 'how much is left' count has to arrive every week with no manual work, broken down by area."

**How it works.** In the alpha, `cpg ci` already emits `cpg summary --format json` on each default-branch merge and appends it to an orphan `cpg-history` branch or an artifact (09). Later: `cpg trend --since 90d` as a table or static HTML, engine upgrades marked as discontinuities, no interpolation, `--by owners`, and `--format md` as the planning brief with every number tagged certain or depends-on-N-unresolved and its drilldown command.

**User requirements.**
1. `cpg summary --format json` shall be under 20 KB, sorted and byte-identical on re-run, carrying schema, cpg, idScheme and commit.
2. A failed history push shall warn and never fail the merge job.
3. `cpg trend` shall mark engine upgrades as discontinuities and never interpolate missing points.
4. Every number in a brief shall carry `certain N / total M` and a drilldown command.
5. The system shall persist only summaries, never graph state.

**Acceptance criteria.**
1. Given two merges a month apart, when `cpg summary` runs on each, then each is byte-identical on re-run and under 20 KB, and `cpg trend --since 30d` shows per-package deltas with certainty tags (09).
2. Given a planted push failure, when the merge job runs, then it stays green with a warning.
3. Given an engine upgrade between two points, when the trend renders, then the discontinuity is marked (15).
4. Given a deleted history branch, when `cpg trend` runs, then it prints "no history" and exits 0 (15).

**Dependencies.** RF 3.14 (trend ledger); PR3. Needs ranks 4 and 6.

**Open disputes.** Whether full snapshots (D30) are published from the same merge job (09) or deferred (moderator: deferred).

### 4.17 Rank 16. PR structural-diff comment, edited in place and silent on boring PRs

*Draft #14; D27. Champion 07.*

**User need.**
- 07: "This is my whole job in one artifact ... Without it cpg is a tool I would have to run, and I will not run it."
- 01 (warning): "A PR bot built first would post 'no resolved callers' with large unresolved counts on most PRs and get muted in a week."

**How it works.** Shadow mode (check summary only) from the day the gate ships. Later: one comment, edited in place, built on base..head from the restored cache and rank 4's ids. Line 1: verdict, shas, version, engine, coverage verdict; unparsed files at the top. At most 5 items ranked by surprise, tied to changed lines, with `N more (cpg diff --all)` and hidden-uncertain counts. No comment when nothing changed; a partial index never yields a plain green. Fork PRs get a check summary only; drafts stay silent; tool failure maps to neutral (process exits 3). Advisory by default. MCP `changed_symbols` and `structural_diff(base, head)` return the same envelope.

**User requirements.**
1. The check shall run in shadow mode (summary only, no comment) from the first gate release.
2. The system shall post at most one comment per PR and edit it in place.
3. A comment shall hold at most 5 items, each tied to changed lines at `file:line`.
4. The system shall post no comment when nothing structural changed, and never a plain green when coverage is partial.
5. Tool failure shall map to a neutral check while the process exits 3.
6. Fork PRs shall get a check summary only and draft PRs shall stay silent.

**Acceptance criteria.**
1. Given a replay of 10 ordinary PRs, when the check runs on each, then at least 6 post no comment, 0 contain a false alarm, and every comment has at most 5 items (07).
2. Given a PR that adds an import cycle, then the comment names the edge to break; given a partial index, the result is never a plain green (07).
3. Given 3 more pushes, then exactly one cpg comment exists on the PR.

**Dependencies.** RF 3.6 (PR delta gate). Needs ranks 1, 4, 5, 9.

**Open disputes.** 07 wants it in the same alpha cycle as the gate; 01 and 05 want it after receiver typing (A6). Whether it consumes a per-commit snapshot (11) or only the restored cache (07), tied to deferred D30.

---

## 5. Deal-breakers

Each seat named what would make it uninstall. Grouped:

**A wrong negative with no stated gap (the shared deal-breaker).**
- 01: a caller list or "no callers / dead" that silently omits a site, so code is edited or deleted.
- 02: a "no violations" that was wrong because of edges the tool could not resolve and did not say so.
- 03: "no path" or "no handler lacks auth" while an unresolved edge could hide the path.
- 04: a surface listing or surface diff presented as complete, then a customer finds a missing function.
- 05: a silently missed caller that breaks production.
- 06: one false "certainly dead" (re-export, subclass override, name in a config file) that causes an outage.
- 12: "zero outside users" or "certainly unused" when a consumer reaches it through a re-export, alias, getattr or method call.
- 14: a report printing COMPLETE when an unresolved edge could have carried the field.
- 15: a wrong "done" or wrong wave order, with an indirect use through a wrapper.
- 10: a skipped test that would have failed, or a tool error that silently selects nothing.

**Stale or cold graph, not announced.**
- 11: a cold or stale graph when the alert fires, or answers from a different sha than the deployed one.
- 01 (second): an answer stale after its own write, without saying so.

**Ids and numbers that move without the code moving.**
- 13: a finding id that changes when the code did not, or a non-deterministic run.
- 09: planning numbers disputed because of an unexplained false positive or a silent upgrade shift; a CI gate red on old debt on day one.

**Wrong or noisy output pushed at people.**
- 07: a false alarm or a hidden "safe" claim in a PR comment; a check that needs a local re-index or a missing toolchain.
- 02: one resolver gap presented as an architecture problem in the top ten.

**Misleading pictures.**
- 08: a hairball, or a confident picture missing entry points or showing unresolved calls as absent; views that need Cypher or do not link to source.
- 04 (second): a diagram that changes between regenerations with no code change.

**Install and environment.**
- 04, 08, 11: needing Rust, Docker, Node 24, admin rights or a clone.
- 03 (second) and 14: any network call from client code.

**Cost.**
- 06 (second): a full re-index after each commit.
- 10 (second): selection that takes longer than the minutes it saves.

---

## 6. Cut or deferred

| Item | Status | Why |
|---|---|---|
| D16 One engine per workspace (daemon) | Deferred | Q3(b). The shared cache and sha reporting ship now; the alpha's mismatch log decides. If ever built: 0600 unix socket, no TCP, idle exit, off under `--offline`, never required by the CLI. |
| D04 Marketplace and OpenVSX listing | Deferred to public release | Alpha uses a per-platform `.vsix` from the same artifact. |
| D07 Docs site with role tabs, MCP-directory listing | Deferred to public release | The alpha needs only a README, the security statement and an "Add cpg to CI" page. |
| D30 CI-built graph snapshot and `cpg pull` | Deferred | When built, it is rank 5's cache directory keyed by sha, one format and one mismatch rule, published for default-branch commits and deploy tags. The alpha does not claim cold-laptop speed (11). |
| D25 `cpg trace` and incident mode | Deferred | Single-persona and depends on D30. The alpha's incident path is `cpg impact <file:line>` on a warm cache (11). When built it reuses the reach primitive and envelope and gets a named exit class. |
| D31 Safe test selection with `--evaluate` | Deferred to a later alpha round, shadow mode only | Needs tests indexed, weeks of CI history, and the same gap function; while method calls are mostly unresolved it would widen to nearly everything (01). Its fail-safe exit rule is settled now (rank 4). |
| D24 Refactor and migration sessions | Deferred | Its core becomes `baseline init --personal` on rank 4's ids; `migrate status` is `cpg migrate` over time. |
| D12 Goal-adaptive first-look card | Deferred | The first card is generic with the scorecard as headline. |
| D36 Agent bench, session receipt, noise budget | Deferred as a product feature | A local noise budget folds into rank 16; a manual with/without-cpg comparison serves as alpha evidence. |
| D23 `cpg where` | Folded into rank 13's later slice | 05 asks for a minimal version with rank 9. |
| Signed provenance, `cpg verify-release` | Deferred behind the light slice | Must ship, with a published date, before any public release (03, 14). |
| Taint and field-level data flow (U11.7) | Later | Needs roadmap A11; reports carry the fixed disclaimer until then. |
| Strawman: "something useful in under 60 seconds" as an unconditional promise | Rejected | Conflicts with S8 without partial results; replaced by progress within 2 s and partial answers. |
| Strawman: "top three findings" card | Rejected | Replaced by the ranked, tagged list with hidden counts. |
| Strawman: AGENTS.md telling agents to call `impact_of` before it ships | Rejected | Generated from `tools/list` instead. |
| Strawman: silent cache rebuild on schema change | Rejected | One announced line; old graph labelled "rebuilding". |
| Strawman: optional shared FalkorDB store as a team step | Rejected for the alpha | Not needed; the cache is the shared surface. |

---

## 7. Implications for the plan

### 7.1 A proposed "Packaged" track

The outline's milestones (U0-U11) and the analysis roadmap (A0-A11) cover what the graph can answer. Nothing in them covers getting cpg to a stranger. This proposes a Packaged track that runs beside them, in five milestones. The order follows dependencies, not the tally: install comes first because nothing else can be tried without it.

| Milestone | Content | Ranks | Leaves the user able to |
|---|---|---|---|
| **P0 Owner decisions** | The reopenings in 7.2, the npm name, the alpha cohort. | — | — |
| **P1 Installable** | One build, npm publish (private registry or restricted scope for the alpha), optional-dependency prebuilds, wasm fallback, Node 20 floor, parity gate in release CI, `cpg mcp` in the `cpg` bin, light offline slice (guard, statement, SHA256SUMS, SBOM, `unshare -n`), doctor additions. | 3, 12, 11 (doctor) | `npx -y cpg@0.x index .` on any laptop, offline and verifiable. |
| **P2 Trustworthy answers** | The envelope with required verdict and scoped gap list (verdict and unresolved fields first), STALE header, `wait_for_ready(after_write)`; the content-hash cache with atomic locked writes and sha reporting; the alpha mismatch log; ids, baselines, `--against`, the versioned exit-code table, `--check-determinism`; upgrade rules. | 1, 5, 4, 11 (upgrade) | Trust every answer and get a green day-one baseline. |
| **P3 First alpha slice** | The primitive and verbs: surface, surface diff, usage, dead, migrate, missing, read-only impact and `--after-edit`; `cpg init` and `init --agent`; progress and partial results; the first-look card; the ranked top list; minimal `tour` and `view --packages`; the `.vsix`. | 2, 7, 8, 13 (minimal) | Use cpg daily from the terminal, the agent and the editor. |
| **P4 Team gate (alpha opens)** | `cpg ci`, the Action, standalone binaries and install.sh, job summary with health table, `cpg summary` emission, rules with expiring suppressions, PR check in shadow mode. | 6, 10, 15 (emit only), 16 (shadow) | Adopt cpg as a team in CI. The private alpha opens here, with both journeys. |
| **P5 Alpha round 2** | Full `impact_of`, editor lens, minimal `cpg where` and `cpg view <symbol>`; `cpg flow`, full tour; explain/why-not/prove; trend and planning brief; PR comment once the 10-PR replay passes; test selection in shadow mode. | 9, 13, 14, 15, 16, D31 | — |
| **P6 Public release** | Only after the exit criteria below: signed provenance, macOS notarisation and SmartScreen handling, Marketplace and OpenVSX, docs site. | — | — |

**Alpha exit criteria (before P6).** Collected from Q5 and the Round 4 amendments:
- zero wrong bare negatives found on alpha repos;
- native/wasm and npm/binary parity holding on every release;
- no id churn across moves and upgrades;
- a measured false-positive rate in the top list, including rank 8's 3-cycles-plus-hub, 0-of-20-lookalikes test on a real repo (02);
- editor/agent disagreement measured from the mismatch log, with agreement within 2 s of a save (05), to settle Q3;
- signed provenance shipped (03, 14);
- the PR check's 10-PR replay with 0 false alarms and at least 6 silent (07).

**Relation to the analysis roadmap.** `ranked-features.md` section 7 already argues for a trust milestone after A2 and before A7. P2 is that milestone seen from the user side and should be one plan item, not two. P3's verbs depend on A7 (exported surfaces, dead code, impact) and degrade honestly before A6; `cpg dead` stays "possibly used" heavy until A6 recall is measured. Each milestone splits into units of about 200-500 lines of code under the repository's unit rule; P1 and P2 are each several units.

### 7.2 Outline decisions to reopen

1. **ND-13 point (2) and controller decision 170: "No wasm fallback ... linux-x64 and darwin-arm64 only."** Q2(a) reverses this. Keep the native addon as the fast path; restore a wasm parser as the fallback. ND-13 point (3) keeps the native trees equal to web-tree-sitter's in CI "until web-tree-sitter is removed"; that removal should be put on hold, since the same comparison is the seed of the parity gate.
2. **`engines.node: ">=24"`.** Lower to `>=20` with CI on 20, 22 and 24. Before changing it, list what depends on Node 24 (the measurement runs in `06-measurements.yaml` were on Node 24.13.1; nothing found here says why 24 is the floor).
3. **Decision 157a: `cpg analyze` exits 3 on any warning or error.** Replace with the versioned exit-code table (0/1/2/3/4, `--strict`, the selection fail-safe clause). `ranked-features.md` reached the same conclusion.
4. **Charter non-goal "Persisted architectural labels, layer rules" (and A8's open layer-rule question).** Decide whether rules as reviewed configuration, compiled to queries and never stored in the graph, fall outside the non-goal (13's position). 02 asks for this sign-off as a named alpha prerequisite.
5. **Charter non-goal "A detached daemon" and ND-1.** Not reopened: Q3(b) keeps it. Add a second `reopen_when` trigger to ND-1: "the alpha's mismatch log shows editor/agent disagreement users notice". Record the conditions any future daemon must meet (0600 unix socket, no TCP, idle exit, off under `--offline`, never required by the CLI).
6. **The twelve-tool MCP cap.** The journey adds doctor as an MCP tool, `impact_of`, and later `where_is`, `changed_symbols` and `structural_diff`. Following the precedent of impact as a `path_between` mode, most can be modes of existing tools; doctor probably cannot be. Needs an owner decision.
7. **Charter non-goal "Taint tracing, sources, sinks, sanitizers, findings".** 03 asks for the sources/sinks/sanitisers catalogue format and `missing --calls` in the alpha, with taint later. Decide whether a catalogue file plus call-reachability verbs falls inside the non-goal.
8. **Publishing and packaging.** Every package is `"private": true` (G1). Publishing needs a bundled distribution artifact (the `cpg` CLI with `cpg mcp`, the engine, prebuilt addons, the wasm parser), built without restructuring packages, which the project rules forbid. `@cpg/model` keeps zero runtime dependencies. The npm name `cpg` is assumed throughout this document; its availability has not been checked.
9. **The `mcp` and `status` reserved verbs.** The agent registration uses `npx -y cpg mcp`, so `mcp` must be implemented in the `cpg` bin rather than only in the separate `cpg-mcp` bin.
10. **Test indexing.** The baseline index leaves tests out; `init --tests`, the test gap reasons and D31 need it. `ranked-features.md` lists it as new infrastructure not in the roadmap.
