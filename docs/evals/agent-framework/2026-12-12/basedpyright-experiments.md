# basedpyright: speed and recall experiments

**Question:** can cpg's basedpyright link run faster, and find more call targets, without losing accuracy?
**Answer:** yes. Running python-path first and configuring the server cuts wall time by a third and finds 53% more workspace call links (3× as many cross-file). Graded against source, the change adds no new kind of wrong edge and removes most of run A's: the remaining wrong edges are the nested-call bug for third-party callees, which the checker name guard removes.

Workspace: microsoft/agent-framework `python/` at `b9385bb`, 81,406 call sites. cpg `d2c2b6a`. Apple-silicon Mac, one run each, run one at a time. Every run uses the 45 uv-workspace source roots (`tuned.yaml` in the harness).

## Results

| Run | Chain order | Server config | Budgets | Wall | Peak RSS | Timed-out sites | Workspace call links | Cross-file | Nested-call bug |
|---|---|---|---|---|---|---|---|---|---|
| A (benchmarked in `readout.md`) | basedpyright first (`auto`) | repository's own | default | 138 s | 4.6 GB | 18,808 | 14,437 | 3,824 | 159 |
| B | python-path first (`fill`) | repository's own | default | 85 s | 4.4 GB | 5,203 | 15,729 | 4,373 | 165 |
| C | basedpyright first (`auto`) | checking off, `extraPaths` | default | 152 s | 4.5 GB | 21,371 | 20,414 | 10,031 | 97 |
| D | python-path first (`fill`) | checking off, `extraPaths` | default | 94 s | 4.4 GB | 7,104 | 22,077 | 10,924 | 127 |
| E | python-path first (`fill`) | checking off, `extraPaths` | 5 s per site, 60 s per file | 101 s | 4.4 GB | 0 | 22,904 | 11,161 | 134 |
| python-path alone | | | | 23 s | 2.8 GB (analyze) | | 9,951 | 3,093 | |

- "Server config: checking off, `extraPaths`" is a `pyrightconfig.json` in a copy of the tree: `typeCheckingMode: "off"` and the 45 source roots as `extraPaths` (in the harness: `experiments-pyrightconfig.json`). The original repository was not modified.
- Default budgets: 250 ms per site, 900 ms per file (C-RESOLVE, owner decision 3B).
- Wall time is the whole index, including the 23 s python-path pass.
- The nested-call bug count is the number of basedpyright edges where an inner call got its enclosing call's target (`readout.md`, section 5.4). It falls with configuration because fewer imports are unresolved, but it does not reach zero: the name guard in `recommendations.md` 3.1 is still needed.

Against run A, link by link:

| Run | Same target | Different target | Gained | Lost |
|---|---|---|---|---|
| B | 14,423 | 14 | 1,292 | 0 |
| C | 13,936 | 67 | 6,411 | 434 |
| D | 14,351 | 68 | 7,658 | 18 |
| E | 14,351 | 68 | 8,485 | 18 |

## What each lever does

- **Chain order (A → B, C → D).** `auto` asks basedpyright about every call site, including the 10,000 python-path answers instantly; `fill` asks only about what python-path leaves. It is 38-40% faster and loses nothing, because python-path's answers are the ones it already gets right (57 of 57 graded).
- **Server configuration (A → C, B → D).** With `extraPaths`, basedpyright resolves imports of the workspace's own packages (`agent_framework`, `agent_framework_orchestrations`, …), which it could not see before. That is where the extra 6,000 links come from, and it is why cross-file links almost triple. Turning strict checking off does not make it faster by itself: C is slower than A, probably because with imports resolved each answer pulls more of the workspace into analysis (not measured separately). Combined with `fill`, the net is still a third faster than A.
- **Budgets (D → E).** Waiting for every site costs 7 more seconds and recovers 827 links (4%). The default budgets are close to right once the order and configuration are fixed.

## Precision of the new links

Run D against run A, sampled with seed 20261212 and graded against source by a separate grader who was given the rubric but not these conclusions. Every grade cites the def or class line, the import or annotation that types the receiver, and the call line: [`evidence/basedpyright-configured-graded.md`](evidence/basedpyright-configured-graded.md).

| Bucket (run D vs run A) | Population | Sampled | Run D's target | Run A's target |
|---|---|---|---|---|
| Gained: run D links, run A did not | 7,658 | 25 | 24 correct, 1 correct-declared, 0 wrong | (none) |
| Changed: both link, to different targets | 68 | 25 | 23 correct, 2 wrong | 23 wrong, 2 partly right |
| Lost: run A linked, run D does not | 18 | 18 | (none) | 18 wrong |

- **The gained links are right.** 25 of 25 sampled; the one correct-declared case is `self.load_tools()` in `MCPTool` resolving to the base method, where `MCPStreamableHTTPTool` overrides it (`_mcp.py:5223`). cpg does not add edges to overrides.
- **Most changed links were run A's nested-call bug, now fixed.** With the workspace packages visible, basedpyright resolves the inner callee itself.
- **Every lost link was wrong.** None of the 18 losses is a regression; they are nested-call edges that run D correctly leaves out (inner callees such as `dict.get`, `dict.pop`, `list.copy`).
- **The remaining wrong edges are the same bug with a third-party inner callee.** `samples/03-workflows/agents/workflow_as_agent_reflection_pattern.py:203`: `AzureCliCredential()` (imported from `azure.identity` at line 18) inside `FoundryChatClient(...)` is linked to `FoundryChatClient#__init__`. Run D still has 127 edges of this shape; the name guard (`recommendations.md` 3.1) removes them.
- **The links the runs share** (14,351) carry run A's graded precision (`readout.md` section 4.4: 2 wrong of 70, both this bug).
- Run E adds 827 links over run D by waiting for timed-out sites; they were not graded separately.

## Where the remaining basedpyright gain comes from

Run D's links that python-path alone does not find (11,867), by receiver shape. `recommendations.md` 3.5 maps each shape to a python-path rule that would find it without basedpyright.

| Shape | Links | Share |
|---|---|---|
| `local.m()`, `param.m()`, `Class.static()` | 3,630 | 31% |
| constructor `Name()` | 3,093 | 26% |
| `self.m()` | 2,825 | 24% |
| bare name, mostly `super().m()` | 1,575 | 13% |
| `self.attr.m()` and deeper | 740 | 6% |

## Reproduce

Harness at `~/projects/foss/cpg-vs-joern/` (outside the repository):

- `scripts/run-experiments.sh` runs B, C and D one after another; E uses `tuned-fill-slow.yaml`.
- `scripts/metrics.mjs <run.json> <baseline.json>` gives the link counts, the nested-call count and the per-link diff.
- `scripts/sample-diff.mjs` draws the seeded samples graded above (seed 20261212).
- `scripts/bp-gain-shapes.mjs` gives the receiver-shape table.
