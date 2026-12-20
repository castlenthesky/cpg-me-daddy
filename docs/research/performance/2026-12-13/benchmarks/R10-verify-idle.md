# R10: the VS Code host's verify waits for a quiet spell, and pauses when nobody is looking

Part of [the Tier 1 benchmarks](README.md). This is research, not plan.

**Change** (`ca9420e` on master). Bet 2 of [the research](../README.md), first half. In the VS Code host, every graph change (each save's delta, and each render-report the page sends back) asked for a verify run 500 ms later. A run lists every workspace file and SHA-256-hashes each one on the extension host's main thread (`apps/vscode/src/verify-payload.ts`, `workspace-probe.ts`). Then, once its report is shown, `analyze` runs over the whole graph on the same thread (`graph-session.ts`). So nearly every save paid for both. R10 changes when an automatic run happens:

- **A long quiet spell.** An automatic run waits `VERIFY_IDLE_MS` (30 s) after the last change, not 500 ms (`verify-scheduler.ts`).
- **A pause when nobody is looking.** Automatic runs happen only while the window has focus and the graph view is visible. `VerifyScheduler.setActive` pauses and resumes them. `GraphSession.setWindowFocused` and `setViewVisible` drive it, from `vscode.window.onDidChangeWindowState` and the view's `onDidChangeVisibility` and dispose. A change made while paused is owed, and its run follows 30 s after both conditions hold again. The pause and resume are logged at debug.
- **On demand is unchanged.** `cpg.verify` runs at once, paused or not, and runs the same full verify: every file listed and hashed, all six checks, then `analyze`.
- **Stale runs.** When a run whose graph moved has a `cpg.verify` waiting on it (decision 73), the next run now starts as soon as it ends. Before, it rode on the run the change asked for 500 ms later, which can now be 30 s away or paused.

Contract: C-EXT OQ-5's disposition is amended to match (`docs/outline/05-contracts.yaml`), confirmed by the owner on 2026-12-20. The analyze diagnostics in the Problems panel wait the 30 s too, since analyze follows each shown verify; running analyze in the engine worker after each save, with only the hashing left on the timer, is part of follow-up 2.

**Accuracy.** No check changed. `verifyPayload`, the probe and the six checks are untouched, and on demand they run exactly as before. Both rounds below give the same verify state, the same state for each check, the same files listed and read, and the same finding count. What changes is that an automatic report can arrive later (up to 30 s after the last change) or wait for the window and view, so the status bar and diagnostics can describe an older graph for longer. The checks are diagnostics, not graph content.

## Measuring it

None of bench/perf's five scenarios runs an extension host. R10 adds [`bench/perf/vscode-verify.mjs`](../../../../../bench/perf/vscode-verify.mjs), which runs on the build in the checkout:

1. **One run.** It indexes the workspace as `GraphSession` does, then runs the extension's own `verifyPayload` and `workspaceProbe` from `apps/vscode/dist`, then `analyze`, all on the script's main thread. Files are read through `node:fs` with `vscode.workspace.fs`'s type numbers. Each rep records wall, process CPU, main-thread busy time (event-loop utilization), the longest event-loop stall, and files and MB read.
2. **Runs per save.** A fixed trace of 70 saves goes through the build's own `VerifyScheduler` on a fake clock. Each save is one change, plus a render-report 300 ms later while the view is visible. A run lasts the measured median wall, and a run whose graph moved is stale.

| phase | saves | gap | window | graph view |
|---|---:|---:|---|---|
| editing | 20 | 10 s | focused | visible |
| working elsewhere (an agent, a terminal) | 20 | 5 s | unfocused | visible |
| panel hidden | 20 | 10 s | focused | hidden |
| editing with pauses | 10 | 45 s | focused | visible |
| tail | 0 | 120 s | focused | visible |

Cost per save = runs × one run's median, over the 70 saves. To rerun: `bun run clean && bun run compile`, then `node bench/perf/vscode-verify.mjs --round <name>` (see [bench/perf](../../../../../bench/perf/README.md)).

## Runs

mastra (`packages/core`) and agent-framework (`python`), on AC power. Each round is one warm-up plus 5 measured runs, and every run passed the idle gate. Both rounds ran in one session on 2026-12-20.

| round | build | purpose |
|---|---|---|
| `R10-control-pre` | `dd054ac` (master before R10), clean build | control |
| `R10-verify-idle` | `dd054ac` plus the R10 change, uncommitted at the time; `ca9420e` differs from it only by an `export` knip found unused and test formatting, clean build | R10 |

## Results

**One run** (median of 5; the code is the same in both rounds):

| | mastra, control | R10 | agent-framework, control | R10 |
|---|---:|---:|---:|---:|
| graph | 309,054 nodes, 697,329 edges | same | 271,203 nodes, 753,482 edges | same |
| files listed / read | 1,585 / 1,587 | same | 1,733 / 1,748 | same |
| MB read and hashed | 20.4 | same | 19.9 | same |
| verify wall ms | 272 | 240 | 262 | 255 |
| verify CPU ms | 535 | 476 | 602 | 553 |
| verify main-thread busy ms | 213 | 191 | 199 | 194 |
| longest event-loop stall ms | 26 | 26 | 31 | 35 |
| analyze wall ms (main thread) | 659 | 657 | 475 | 449 |
| verify state / checks / findings | unavailable / 4 pass, 2 unavailable / 744 | same | unavailable / 4 pass, 2 unavailable / 4,019 | same |

The two `unavailable` checks are render-reconciliation (no page drew in the probe) and resolution-health (the host holds no ResolveRecord, always `unavailable`). The per-run differences are noise: the code is the same, and two of R10's mastra reps (279 and 291 ms CPU) sit below everything else in either round.

**Runs per save** (the trace):

| phase | control | R10 |
|---|---:|---:|
| editing, saves 10 s apart | 20 | 0 |
| window unfocused | 20 | 0 |
| graph view hidden | 20 | 0 |
| editing with pauses, saves 45 s apart | 10 | 10 |
| tail | 0 | 0 |
| total, for 70 saves | **70** | **10** |

**Cost per save:**

| per save | mastra, control | R10 | Δ | agent-framework, control | R10 | Δ |
|---|---:|---:|---:|---:|---:|---:|
| automatic runs | 1.00 | 0.14 | −86% | 1.00 | 0.14 | −86% |
| verify CPU ms | 535 | 68 | −87% | 602 | 79 | −87% |
| main-thread busy ms (verify + analyze) | 873 | 121 | −86% | 674 | 92 | −86% |
| MB read and hashed | 20.4 | 2.9 | −86% | 19.9 | 2.8 | −86% |

The control's one run per save matches the code: a 500 ms debounce is shorter than every gap in the trace. Under R10, the runs left are the saves more than 30 s apart. A paused phase owes one run, and the next save's run absorbs it.

**Verdict: kept.** The target, automatic verify work per save, falls 86-87% on both corpora with no check changed. The figure depends on the trace: a session whose saves are all more than 30 s apart and in view gets no gain, and one that is mostly unfocused or hidden gets close to 100%. The cost of one run is unchanged.

## What is left

- **The other half of bet 2:** pausing the watch itself and the 5-minute rescan while hidden or unfocused, and pausing the cosmos simulation on `visibilitychange` (or dropping `retainContextWhenHidden`). R10 pauses only verify and analyze.
- **On demand still runs on the main thread.** `cpg.verify` still hashes about 20 MB on the extension host's main thread: about 200 ms busy, with stalls up to about 55 ms. Analyze adds 450-660 ms. Moving both into the engine worker is the next step if on-demand latency matters.
- **The first verdict after opening the graph** now comes 30 s after the graph lands, not 500 ms. Until then the status bar is hidden. Clicking it, or running `CPG: Verify`, gets one at once.
- **A paused status bar can describe an older graph.** It shows the last report and does not say it is out of date.

## Caveats

- The probe reads through `node:fs`. In the editor, `vscode.workspace.fs` adds its own overhead, so one run's figures are a floor.
- Runs per save come from a replay of the scheduler on a fake clock, not from a recorded editing session. The trace is fixed and published so it can be rerun and argued with.
- One run in the probe has no page, so it never pays for render-reconciliation's input. That check is cheap.
