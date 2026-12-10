# Install and use: how it works today, and a strawman for tomorrow

**Status:** briefing for the developer-experience persona debate, 2026-12-06. Part A is verified against the code at `plan/user-personas`. Part B is the product manager's strawman, written to be argued with, not a decision.

## Part A — today, as verified

### How someone gets cpg running today

1. Clone the repository and run `bun install`.
2. Have a Rust toolchain: `bun run compile` builds the native tree-sitter addon from source (`tools/build-native.mjs`).
3. Run Node 24 or newer (`engines.node: ">=24"`).
4. Then either:
   - **Terminal:** run the built CLI (`apps/cli/dist/main.js`, bin name `cpg`), e.g. `cpg index .`, `cpg watch .`, `cpg analyze`.
   - **VS Code:** open the repository in VS Code and press F5 to launch an Extension Development Host. Run **CPG: Open Graph** and **CPG: Verify**. The graph is in the **CPG** tab of the bottom panel beside **Engine Log**.
   - **Agent:** run the separate `cpg-mcp` bin (`apps/mcp`) as a stdio MCP server, configured by hand in the agent.
5. For a persistent, Cypher-queryable graph: start FalkorDB with `bun run db:dev:up` (Docker) and pass `--store falkor`.

### What the product surface is today

- **CLI verbs:** `index`, `watch`, `query`, `verify`, `analyze`, `inspect`, `doctor`, `config`, `schema`. `mcp` and `status` are reserved verbs, not implemented in the `cpg` bin; MCP is the separate `cpg-mcp` bin.
- **Config:** `cpg.config.yaml`, discovered by walking up from the working directory to the git root, layered with flags and env vars (`CPG_HOST`, `CPG_PORT`, `CPG_GRAPH`, `CPG_WORKSPACE`). `cpg config` prints every key with its layer and source. There is no `cpg init`.
- **Browser inspector:** `cpg index --inspect` or `cpg inspect` serves a live picture.
- **VS Code extension:** the manifest is the repository's root `package.json` (`main: ./apps/vscode/dist/extension.js`). Commands: Open Graph, Verify, Show Log, Rescan Workspace. A status-bar item runs verify; findings surface as diagnostics with source `cpg`. The extension runs its **own engine in a worker thread**.
- **MCP server:** read-only tools: `graph_status`, `wait_for_ready`, `find_symbol`, `symbol_details`, `file_outline`, `list_files`, `callers_of`, `callees_of`, `imports`, `importers`, `path_between` (with an impact mode), `query_cypher`, plus findings and flow questions. Its store is `memory` or `falkor`; with `memory` it builds its **own** graph.
- **Exit codes:** `cpg analyze` exits 3 when a finding is a warning or an error (decision 157a); `cpg verify` exits 3 when the graph does not pass.

### The gaps between this and something a stranger can install

| # | Gap | What a stranger hits |
|---|---|---|
| G1 | Every package is `"private": true` and depends on siblings through `"*"` workspace links. Nothing is published. | There is nothing on npm, the Marketplace or OpenVSX to install. |
| G2 | The native parser addon is built for **linux-x64 and darwin-arm64 only, with no fallback** (decision 170). Building it needs cargo. | Windows, Intel Mac and Linux ARM users get a `NativeParserLoadError`. Everyone else needs Rust unless binaries are prebuilt. |
| G3 | `engines.node: ">=24"`. | Developers on Node 20 or 22 fail at the first command. |
| G4 | The memory store is not persisted; the only on-disk graph is FalkorDB, which needs Docker. | Every launch re-indexes from scratch. The success criterion S8 allows up to 10 minutes for 100k lines. |
| G5 | Each front door builds its own graph: the VS Code extension's worker, `cpg watch`, and `cpg-mcp` on the memory store. | Editor plus agent, the commonest setup, indexes twice, uses twice the CPU, and the two can briefly disagree. The charter lists a detached daemon as a non-goal "until a second process needs the producer live". |
| G6 | No onboarding surface: no `cpg init`, no agent registration, no CI action, no packaged extension (`.vsix`), no docs site. | The user assembles every piece by hand. |

Also relevant: the outline's privacy principle PR7 (no telemetry, no remote calls unless opted in), PR3 (the graph is a cache, fully rebuildable from source), PR6 (whole-graph rendering is an anti-goal), and the ranked features in `docs/user-personas/ranked-features.md` (trust envelope, stable finding ids and baselines, architecture rules, `impact_of`, PR gate).

## Part B — the product manager's strawman

Hero journey: **a developer working with a coding agent in their own repository**. The terminal-only user and the VS Code user ride the same path.

1. **Install (under a minute).** `npm i -g cpg` (or `bunx cpg` to try): one bundled package, platform binaries as optional dependencies, and a tree-sitter-wasm fallback that works everywhere. Possibly a single self-contained binary instead. The VS Code extension ships per platform on the Marketplace and OpenVSX, bundling the same engine. FalkorDB is never needed to start.
2. **First run (something useful in under 60 seconds).** `cpg` or `cpg init` detects languages, `.gitignore` and entry points; indexes with progress and partial results; prints a **first-look card** (counts, the coverage scorecard, the top three findings at `file:line`); and offers three next steps: connect your agent (register MCP, add a short `AGENTS.md`/`CLAUDE.md` block telling the agent to call `impact_of` before edits), open the picture, add the CI check.
3. **Daily use.** One engine per workspace: the first front door starts a light local engine on a socket, the others attach, it exits when idle. A content-hash disk cache under `.cpg/` gives warm starts. Agent: calls the tools before editing, sees freshness and gaps. Editor: status-bar freshness, findings as diagnostics, inline "used by N callers · M unresolved", "show impact" before a rename, a panel focused on the current symbol. Terminal: `analyze`, `query`, `impact`.
4. **Team and CI.** Commit `cpg.config.yaml`, the findings baseline and reasoned suppressions. A GitHub Action runs `cpg analyze --baseline --format sarif`, failing only on new findings, with PR annotations. Optionally a shared FalkorDB store.
5. **Upgrades and when things break.** A schema change silently rebuilds the cache. `cpg doctor` explains platform, addon, Node, config, store and engine attachment. Opt-in `cpg feedback` bundles doctor output locally.

### Decisions on the table

- **Q1 Primary install channel:** (a) npm package, (b) single self-contained binary, (c) VS Code extension first, (d) other.
- **Q2 Platform reach:** (a) add a wasm fallback for every other platform now, (b) prebuild more native targets and no fallback, (c) stay on two platforms for now.
- **Q3 Shared engine:** (a) reopen the daemon non-goal and build one engine per workspace, (b) keep separate engines and share only a disk cache, (c) keep today's behaviour.
- **Q4 Onboarding hero:** (a) developer plus coding agent, (b) VS Code developer, (c) terminal developer, (d) CI/team adoption.
- **Q5 Audience for the next quarter:** (a) public release (npm, Marketplace, docs site), (b) private alpha with a few teams, (c) owner's own use only.
