# cpg-me-daddy

Choke that dirty code and spank your naughty agents... with math.

Code Property Graph for TypeScript/JavaScript/Python. The plan is
[`docs/outline/README.md`](docs/outline/README.md).

## Choke that dirty code

<img src="assets/images/choke.png" alt="A hand grips a robot coding agent by the neck, its eyes turned to crosses" width="300">

Dirty code survives because nobody sees the whole mess at once. cpg turns your code into one graph of its files, functions, calls, imports and data flow, then squeezes. `cpg analyze` finds import cycles, oversized classes and modules, long parameter lists, hubs that everything leans on, copy-pasted functions, unreachable code and conditions that never change. Every finding comes from the graph, not from a model's opinion, so the same code gets the same answer every time.

```
node apps/cli/dist/main.js analyze
```

## Spank your naughty agents

<img src="assets/images/spank.png" alt="A developer swats a robot coding agent with a rolled-up copy of Clean Architecture" width="600">

Agents write code fast, and they misbehave just as fast. They import things that don't exist, copy a function instead of reusing it, change a function without checking who calls it, and then tell you it all works. cpg gives them the facts and you the paddle. Over MCP, an agent can look up the real callers, imports and paths before it touches anything. Afterwards, `cpg impact` shows what its changes could break, and `cpg analyze` exits non-zero on warnings and errors, so a script or CI can send it back to try again.

## Layout

- `packages/*` — core: host-free, runs under plain node, no composition roots.
- `apps/*` — front doors: each owns one composition root and may import only its own host SDK.
  `apps/vscode` is the VS Code extension (the manifest stays in the root `package.json`).

`tools/check-deps.mjs` enforces the split; `bun run check:gates` proves it fails on planted violations.

## Running

```
bun install
bun run compile
```

Then press F5 in VS Code to launch the Extension Development Host, and run **CPG: Open Graph** and **CPG: Verify**. The graph opens in the **CPG** tab of the bottom panel, beside **Engine Log** (the extension's log, streamed) and **Reserved** (empty for now). **CPG: Rescan Workspace** crawls the tree for drift now; the watch also crawls every `watch.rescan_interval_ms` (default 5 minutes, 0 turns it off), and `cpg watch` crawls on SIGHUP.

## What could my change break?

```
node apps/cli/dist/main.js impact                  # your uncommitted changes
node apps/cli/dist/main.js impact Class.method     # or one name, file:line or file
```

It lists what uses the code you changed, nearest first, and what still names the code you deleted. When the graph cannot be sure it has every use it says "at least" and lists the calls it could not follow.

## Commands

| Command                           | What it does                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`                   | THE gate: every fast check via turbo (cached). `verify` is an alias                                                                                             |
| `bun run check:gates`             | Proves each gate fails on a planted violation (`-- --only-slow`: slow only; `--jobs N`: N shards at once)                                                       |
| `bun run format`                  | oxfmt write                                                                                                                                                     |
| `bun run format:check`            | oxfmt check                                                                                                                                                     |
| `bun run lint`                    | oxlint, type-aware, warnings denied (owns unused vars/params)                                                                                                   |
| `bun run lint:fix`                | oxlint autofix                                                                                                                                                  |
| `bun run typecheck`               | `tsc -b`                                                                                                                                                        |
| `bun run typecheck:tests`         | `tsc` over all test files (incl. type tests)                                                                                                                    |
| `bun run check:deps`              | dependency-direction rules (`tools/check-deps.mjs`)                                                                                                             |
| `bun run check:pack`              | asserts what `bun pm pack` would ship                                                                                                                           |
| `bun run check:cli-bin`           | builds `apps/cli` and runs the built `cpg` bin (`tools/check-cli-bin.mjs`)                                                                                      |
| `bun run check:unit-diff`         | a `feat/u3.*` PR leaves `packages/` alone (CI, pull requests only; not in `check`)                                                                              |
| `bun run check:purity`            | runs the bin's `cpg index --dry-run` under a `Module._load` trap, then `--plant` (`tools/purity-proof.mjs`)                                                     |
| `bun run check:sparsity`          | structural nodes/LOC <= 1.5 over `fixtures/ladder` through the built bin (`tools/check-sparsity.mjs`)                                                           |
| `bun run build:inspector`         | bundles the page `cpg index --inspect` and `cpg inspect` serve (`tools/build-inspector.mjs`; not in `check`)                                                    |
| `bun run build:native`            | builds the Rust parser addon into `packages/parse/native/dist` (`tools/build-native.mjs`; `check` runs it)                                                      |
| `bun run schema:doc`              | regenerates the GENERATED region of `docs/outline/04-schema.yaml` from `CPG_SCHEMA` (`--check` exits 1 on drift)                                                |
| `bun run knip`                    | unused files/exports/deps                                                                                                                                       |
| `bun run test`                    | vitest (unit, property, type tests)                                                                                                                             |
| `bun run test:coverage`           | vitest with coverage thresholds                                                                                                                                 |
| `bun run test:mutation`           | Stryker mutation testing (slow, not in `check`)                                                                                                                 |
| `bun run test:vscode-host`        | the host tests inside VS Code, headless on Linux (`08-verification.md` §7; not in `check`)                                                                      |
| `bun run spike:vscode-host`       | the panel's render-leg and postMessage spikes inside VS Code (§7; not in `check`)                                                                               |
| `bun run bench:watch`             | `cpg watch`'s T0->T3 over 50 saves, on a built tree (`tools/bench-watch.mjs`, `--saves N`; not in `check`)                                                      |
| `bun run ts-tier:oracle <ws>`     | the TypeScript or JavaScript (`--javascript`) statement tier against a TypeScript-compiler oracle; exit 1 on diffs (`tools/ts-tier-oracle.mjs`; not in `check`) |
| `bun run test:falkordb`           | the FalkorDB integration suites on cpg-test (6381; `db:test:up` first; CI's `falkordb` job; not in `check`)                                                     |
| `bun run test:falkordb:cli`       | the CLI's suite on cpg-dev (6382; `db:dev:up` first; CI's `falkordb` job; not in `check`)                                                                       |
| `bun run bench:falkor`            | replace, sweep and entries timings on cpg-test (`tools/bench-falkor.mjs`, `--runs N`; report only)                                                              |
| `bun run harness:resolve`         | resolver vs basedpyright: recall per RefKind, per-save latency, 2 s statement (`[--rounds n]`; not in `check`)                                                  |
| `bun run harness:checker-latency` | basedpyright's per-file, per-save, per-rename cost: configurations A, B (fill), G and B+G (emulated session server) (`prepare` / `run`; not in `check`)         |
| `bun run clean`                   | SAFE FULL RESET: out, dist, tsbuildinfo, turbo, coverage, reports, stryker                                                                                      |
| `bun run compile` / `watch`       | `tsc -b`, the page bundle, then the parser addon (built if missing) copied in (F5's build task) / `tsc -b -w`                                                   |
| `bun run changeset`               | record a semver change for a package                                                                                                                            |
| `bun run version-packages`        | apply changesets (`changeset version`)                                                                                                                          |

## CI

A pull request, and a push to `master`, runs `bun run check` on ubuntu (`.github/workflows/ci.yml`; the macOS leg is commented out for now, since GitHub's macOS runners were not available). Beside it, the `falkordb` job starts cpg-test with `bun run db:test:up` and runs `bun run test:falkordb` with `CPG_TEST_FALKORDB_REQUIRED=1`, so the FalkorDB integration suites fail there instead of skipping; then it starts cpg-dev with `bun run db:dev:up` and runs `bun run test:falkordb:cli` (`cpg query` and `cpg doctor` end to end) with `CPG_DEV_FALKORDB_REQUIRED=1`. The `gates` job (`check:gates`, fast cases, as 8 shards plus a `gates-coverage` job that proves every case ran once) and the `vscode-host` job (both pins, under `xvfb-run`) run only when CI is dispatched by hand: `gh workflow run ci.yml --ref <branch> -f full=true`. The weekly Mutation workflow runs Stryker and every `check:gates` case.
