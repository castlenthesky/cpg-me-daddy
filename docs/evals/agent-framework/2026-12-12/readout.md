# cpg vs Joern: full readout and competitive analysis

> **Update after this readout:** the basedpyright numbers below are run A of [`basedpyright-experiments.md`](basedpyright-experiments.md). Ordering python-path first and configuring the server cut its wall time from 138 s to 94 s and raised workspace call links from 14,437 to 22,077, with the added links graded 25 of 25 right. Paths under `evidence/` and `scripts/` in section 10 are in the harness, `~/projects/foss/cpg-vs-joern/`; the graded evidence files are copied into this folder's `evidence/`.

**Workload:** microsoft/agent-framework, `python/` tree, `main` @ `b9385bb` (2026-12-12), 984 production and sample files (about 317 k LOC across 1,381 files in total).
**Tools:** Joern v4.0.707 (latest release) and cpg `master` @ `d2c2b6a` (v0.0.1).
**Method:** both graphs are normalized to one schema and diffed site by site. Every disagreement bucket was sampled with a seed, and three independent agents graded each sampled call by reading the source. The population lists were then re-sampled to confirm that the counts are real. All file:line references are relative to `agent-framework/python`.

---

## 1. Executive summary

**On this Python codebase, cpg produced the more trustworthy graph and Joern the bigger one.**

- **Definitions are identical.** Both find the same 9,356 functions and 1,497 classes, with zero parameter-count disagreements.
- **Call edges are where they part.**
  - cpg made no wrong call link in 57 graded answers with its default resolver, and 2 wrong in 70 with basedpyright on. Both errors come from one reproducible bug, whose root cause is found (§5.4).
  - Joern made thousands of wrong links, each confirmed at a 100% rate on re-sampling:
    - 403 links from production code into `tests/`;
    - 159 fake recursive calls;
    - 2,064 call sites with several targets, where the first is right 0 times in 20 at the top of the list;
    - 697 "unreachable" statements, of which 20/20 sampled are reachable.
- **Joern still links more correct calls by default** (≈ 12.0 k vs 9.95 k). It resolves `self.method()` calls, which cpg's default resolver refuses. cpg passes Joern's count only with basedpyright on (14.2 k links, ≈ 96% precise), and that run takes 6× as long.
- **cpg's own weak spots are configuration and coverage, not wrong answers.**
  - Its `auto` source roots miss uv-workspace layouts.
  - It never reads `__init__.pyi`, which makes 3,109 of its 3,160 unresolved-import warnings (98%) false.
  - It skips `self.m()` calls; a cheap syntactic rule would recover about 2,900 of them with no errors in the sample.
- **Joern covers what cpg does not attempt.** It has 14 language frontends (C/C++, Java, binaries, Go, PHP, Ruby, Kotlin, Swift, C#, Rust, ABAP, JS, Python), an expression-level graph, and a dataflow/taint engine. It is a 7-year-old Apache-2.0 project with 103 contributors and daily releases.
  - On this repo its taint output was 99% noise (1 flow worth review out of 122), because the flows ride on its noisy call graph.
  - But dataflow is a capability cpg simply lacks (a v1 non-goal in its charter).

**Recommendation:** an enterprise should not rely on cpg today. It is v0.0.1, single-maintainer, unlicensed (`"private": true`, no LICENSE file) and covers 3 languages. For security review across a polyglot estate, Joern (or a commercial SAST built for that job) remains the defensible choice.

For Python/TypeScript code-structure work, such as architecture metrics, import health, change impact and agent context, cpg is already the more accurate tool. It is worth piloting there, with the fixes in §8 as the conditions for adoption. §7 explains why Joern remains the rational choice for many teams.

---

## 2. Scorecard

| Dimension | cpg | Joern | Edge |
|---|---|---|---|
| Function/class inventory (Python) | 9,356 / 1,497 | 9,356 / 1,497 | Tie |
| Call-link precision (graded) | 57/57 default; 68/70 with basedpyright (2 wrong, both the nested-call bug) | ≈ 88% overall; 0/7 and 1/45 where the tools disagree | **cpg** |
| Call-link volume, correct links | 9.95 k default; ≈ 13.6 k with basedpyright | ≈ 12.0 k | Joern by default; cpg with basedpyright |
| `self.method()` | Refused by default | Linked, 22/25 correct | **Joern** |
| Constructors, re-exports, monorepo paths, Python scoping | Correct | Systematically wrong (§4.4) | **cpg** |
| Import resolution to files | Yes (3,511 edges tuned) | No (names only) | **cpg** |
| CFG findings (unreachable, always-raises) | 1 + 27, all correct | 697 + 28; 20/20 sampled unreachable are false | **cpg** |
| Graph metrics (hubs, centrality, communities) | Built in, plausible | Inflated by name-matched edges (fan-in 439 on `append`) | **cpg** |
| Dataflow / taint | None | Yes (`reachableBy`); 1/122 useful here | **Joern** (capability) |
| Languages | Python, TS/TSX, JS | 14 frontends, including binaries | **Joern** |
| Built-in security queries | None | C, Java, Kotlin, PHP, Android, Ghidra (no Python) | **Joern** |
| Speed (this repo) | 23 s, 2.8 GB | 40 s wall / 374 s CPU, 10.7 GB | cpg (but cpg builds a 20× sparser graph) |
| Live / incremental | Watch mode, ≤ 2 s per save target, VS Code panel, MCP server | Batch re-parse | **cpg** |
| Query interface | Cypher (FalkorDB), MCP tools, `cpg analyze` (SARIF) | Scala DSL REPL, scripts | Depends on audience |
| Maturity, licence, community | v0.0.1, 297 commits since 2026-02, 1 maintainer, no licence | v4.0.707, 4,754 commits since 2019, 103 contributors, Apache-2.0, 3.7 k stars, 27 releases in the last month | **Joern** |

---

## 3. Headline numbers

| | cpg default | cpg tuned roots | cpg tuned + basedpyright | Joern |
|---|---|---|---|---|
| Workspace call links | 9,020 | 9,951 | 14,178 | 13,712 (first candidate) |
| … cross-file | 2,162 | 3,093 | 3,808 | 3,268 |
| Estimated correct | ≈ 9,020 | ≈ 9,951 | ≈ 13,600 | ≈ 12,000 |
| IMPORTS edges | 2,658 | 3,511 | 3,589 | 0 (not resolved) |
| INHERITS_FROM to workspace | 297 | 390 | 380 | 521 (by name) |
| Index time | 21 s | 23 s | 138 s, 18,808 timed-out sites | 40 s parse (374 CPU-s) |

Matched call sites, bucketed by what each tool linked:

| | cpg tuned vs Joern | cpg + basedpyright vs Joern |
|---|---|---|
| Same workspace target | 7,467 | 10,377 |
| Different workspace targets | 7 | 192 |
| Joern only | 6,132 | 3,037 |
| cpg only | 2,393 | 3,533 |
| Both external (stdlib / library) | 18,166 | 18,166 |
| Joern external, cpg unresolved | 24,794 | 24,025 |

---

## 4. Where Joern is wrong: exact locations

The full lists, every instance with its source line, are in `evidence/EVIDENCE-ALL.md`. The graded proofs are in `evidence/joern-errors.md`, `evidence/basedpyright-run.md` and `evidence/cpg-gaps.md`.

### 4.1 Production code linked into test files: 403 call sites, 25/25 re-sampled confirmed

When Joern can't type a receiver, it picks a same-name function anywhere in the repo, test files included.

| Call site | Source | Joern's target | Truth |
|---|---|---|---|
| `packages/core/agent_framework/_skills.py:3346` | `os.path.normpath(os.path.join(skill_path, sn))` | `packages/core/tests/workflow/test_checkpoint.py` … `Joiner.join` | `os.path.join` (`import os` at `:54`) |
| `packages/a2a/agent_framework_a2a/_agent.py:463` | `await self._http_client.aclose()` | `packages/ag-ui/tests/ag_ui/test_ag_ui_client.py` `_GatedSSEStream.aclose` | `httpx.AsyncClient.aclose` |
| `packages/ag-ui/agent_framework_ag_ui/_a2ui/_agent.py:112` | `await call_next()` | a nested `call_next` in `packages/core/tests/core/test_harness_tool_approval.py` | the `call_next: Callable` parameter |
| `samples/03-workflows/functional/steps_and_checkpointing.py:63` | `fetch_data(url)` | nested function in `packages/chatkit/tests/test_converter.py:316` | `async def fetch_data` in the same file, `:32` |
| `packages/monty/agent_framework_monty/_execute_code_tool.py:545` | `_mount_gate.hold` | a `tests/` function | `MountGate.hold`, `_mount_gate.py:74` (typed at `:310`) |

### 4.2 Fake recursion: 159 call sites, 25/25 confirmed

For `self.<field>.m()`, Joern links the *calling method itself* whenever the field's method has the caller's name.

| Call site | Source | Joern's target | Truth |
|---|---|---|---|
| `packages/declarative/.../_state.py:206` | `self._custom.get(namespace, default)` | `WorkflowState.get` (the caller) | `dict.get`; `self._custom: dict[str, Any] = {}` at `:133` |
| `packages/ag-ui/agent_framework_ag_ui/_snapshots.py:196` | `self._snapshots.get(self._key(...))` | `InMemoryAGUIThreadSnapshotStore.get` (the caller) | `dict.get` |
| `packages/ag-ui/agent_framework_ag_ui/_client.py:251` | `await self._http_service.close()` | `AGUIChatClient.close` (the caller) | the HTTP service's `close` |
| `packages/ag-ui/agent_framework_ag_ui/_snapshot_session.py:184` | `await self._store.save(` | `ThreadSnapshotSession.save` (the caller) | `AGUIThreadSnapshotStore.save` (the Protocol the field is typed as) |
| `packages/monty/agent_framework_monty/_provider.py:106` | `clear_file_mounts` | the calling method | `MontyExecuteCodeTool.clear_file_mounts`, `_execute_code_tool.py:422` |

These edges create cycles that don't exist, which corrupts any recursion, impact or centrality analysis built on Joern's call graph.

### 4.3 Name-matched candidate lists: 2,064 call sites with several workspace targets

- **At the top of the list** (re-sampled 20), the real target is among the candidates 2/20 times, and the first candidate is right 0/20.
- **18 of those 20 are Joern-generated `__iter__` calls** from ordinary `for` loops and comprehensions, each carrying about 6,100 callees.
  - Of the 17 workspace candidates per call, 16 are in `tests/`.
  - Three are `async for`, which calls `__aiter__`, so no candidate could be right.
- **The visible symptom is hub rankings:**
  - top fan-in: `append` in `_truncate.py` with 439 callers;
  - top fan-out: `_run_agent_stream` with 565 distinct callees (cpg counts 81).

### 4.4 Python scoping and resolution errors where both tools linked different targets

**Default resolver (7 of 7 disagreements): Joern wrong every time, cpg right every time.**

| Call site | Joern | Truth |
|---|---|---|
| `packages/core/agent_framework/_types.py:5651`, `:5650`, `:5479` `normalize_tools` | `_tools.normalize_tools`, by applying a *function-local* `from ._tools import` to the whole module | `_types.py:5412`, defined in the same module |
| `packages/lab/gaia/agent_framework_lab_gaia/gaia.py:109` `configure_otel_providers(` | the enclosing class's own method (`gaia.py:84`) | the function imported at `gaia.py:101`. Python never binds a bare name to a method |
| `samples/.../steps_and_checkpointing.py:63`, `:64` `fetch_data` / `transform_data` | a test file / `basic_pipeline.py` | same-file definitions at `:32` / `:41` |
| `samples/.../file_history_provider_conversation_persistence.py:89` `_resolve_storage_directory` | a same-name function in another sample | same file, `:74` |

**With basedpyright on:** 192 disagreements. Graded 45: cpg 42 correct or statically correct (declared Protocol/ABC), 1 partial, 2 wrong. Joern 1 correct, 14 partial, 30 wrong.

### 4.5 Other Joern errors

- **Invented owners for inherited methods:** `RemoteConnection.from_dict` (the method is `Connection.from_dict`, `_models.py:322`).
- **Wrong receiver typing:** `input().strip().lower()` becomes `dict.lower`.
- **Async context managers:** `agent.run` on `async with Agent(...) as agent` goes to the unrelated `A2AAgent.run`.
- **Constructors:** calls to classes that don't write out `__init__` are never linked (dataclasses, TypedDicts, exceptions). That includes same-file classes, e.g. `packages/core/agent_framework/_tools.py:5919` `_FunctionProcessingResult`.
- **Monorepo paths:** imports are named as `agent_framework/exceptions.py`, never mapped to `packages/core/agent_framework/exceptions.py`.
- **Relative imports:** `.models` becomes `/models.py`, and `..formatters` becomes `//formatters.py`.

### 4.6 Joern "unreachable code": 697 statements in 156 functions, 20/20 re-sampled false

| Location | Why it is reachable |
|---|---|
| `packages/devui/agent_framework_devui/_server.py:415` `await self._cleanup_entities()` | inside `finally:` after `try: yield`; `finally` always runs |
| `packages/monty/agent_framework_monty/_mount_gate.py:89` | `finally:` after `try: yield` |
| `samples/04-hosting/af-hosting/local_telegram/app.py:279` `await bot.session.close()` | after `yield` in an `asynccontextmanager`; runs at shutdown |
| `packages/core/agent_framework/_workflows/_workflow.py:694` `yield failed_event` | after a `with` block |
| `packages/foundry_hosting/.../_responses_workflow.py:561` | an ordinary `elif` |
| `packages/hosting-responses/.../_parsing.py:1653` `"error": {` | not a statement at all: a dict-literal key |

cpg reports exactly one unreachable statement, `packages/core/agent_framework/observability.py:3570` (`return None` after a `match` ending in `case _:`). It is correct, and Joern reports it too.

Always-raises: both tools agree on 27 functions. Joern's 28th, `_responses_agent.py:2693` `save_private_state`, is wrong: its `try`/`else` returns.

---

## 5. Where cpg is wrong or blind: exact locations

### 5.1 `self.method()` is not resolved by default: 3,270 call sites where Joern links a same-file method

- **Joern's target is correct on 22/25.** The other 3 are dict-field calls like `self._snapshots.clear()`, which Joern gets wrong.
- **Example:** `packages/a2a/agent_framework_a2a/_agent.py:706` `self._validate_context(...)` → `A2AAgent._validate_context`, `_agent.py:497`. cpg answers `receiver-unknown`.
- **Fix sizing:** binding bare `self`/`cls` to the enclosing class (then its declared bases) answers all 22 correct rows and correctly abstains on the 3. That projects to about 2,900 edges with no wrong answers in the sample.
  - The rule must refuse `self.x.m()`.

### 5.2 `__init__.pyi` is never read: 3,109 false-positive `unresolved-import` warnings (98% of that rule's output), 20/20 re-sampled false

- **Example:** `packages/ag-ui/agent_framework_ag_ui/_agent_run.py:31` imports `SupportsAgentRun`.
  - It is exported by `packages/core/agent_framework/__init__.pyi:12` `from ._agents import Agent, BaseAgent, RawAgent, SupportsAgentRun`.
  - It is also exported lazily: `__init__.py:50` `"._agents": ("Agent", "BaseAgent", "RawAgent", "SupportsAgentRun")` → `_LAZY_EXPORTS` (`:407`) → `__getattr__` (`:749`).
  - It is defined at `_agents.py:294`.
- **Cause:** python-path follows CPython's order (`.py` before `.pyi`) and cannot see a dynamic `__getattr__`.
- **Cost:** the false warnings above, plus about 3 k import, call and inheritance links. Joern gets most of these by name.

### 5.3 `sourceRoots: auto` misses uv workspaces: 3,922 `agent_framework` imports `module-not-found` by default

- **Rule:** `autoSourceRoots` (`packages/engine/src/resolve-pass.ts:118`) only adds folders named `src`.
- **What it finds here:** every `src` folder is a TypeScript frontend with no `.py` files, so it finds nothing.
- **The real roots** are the uv workspace members, `packages/<dist>/` (root `pyproject.toml:81-83` `members = ["packages/*"]`). The folder `core` doesn't match the package name `agent_framework`.
- **Examples:**
  - `packages/azure-documentdb/.../_vector_store.py:32` `from agent_framework.exceptions import IntegrationInvalidResponseException` → `packages/core/agent_framework/exceptions.py:144`;
  - `samples/03-workflows/agents/mcp_client_lifecycle.py:8` `from agent_framework_orchestrations import SequentialBuilder`.
- **Configuring the 45 roots by hand** adds +931 call edges, +853 IMPORTS edges and +93 inheritance edges.

### 5.4 basedpyright link: an inner call gets its enclosing call's target, 159 call sites, 25/25 re-sampled confirmed

| Call site | Inner call | Wrongly given | Truth |
|---|---|---|---|
| `packages/orchestrations/.../_group_chat.py:1035` | `resolve_agent_id(p)` inside `validate_request_info_filter(` | `validate_request_info_filter` | `core/_workflows/_agent_utils.py:12` (direct import at `:35`) |
| `packages/foundry/agent_framework_foundry/_agent.py:843` | `self.default_options.get("extra_body")` inside `_merge_extra_body(` | `_merge_extra_body` | `dict.get` |
| `packages/foundry_hosting/.../_toolbox.py:833` | `self._effective_headers(...)` inside `self._ensure_session_identity(` | `_ensure_session_identity` | inherited `MCPStreamableHTTPTool._effective_headers`, `core/_mcp.py:5100`. Joern gets this one right |
| `packages/a2a/agent_framework_a2a/_agent.py:953` (and 5 more in that file) | `AgentResponseUpdate(` inside `_with_operation_state(` | `_with_operation_state` | the `AgentResponseUpdate` class |

- **Shared factor:** every case is an argument of the outer call (positional, keyword, list or comprehension element, or lambda body). The kind of target doesn't matter: 16 external, 2 inherited, 4 re-exported, 3 other.
- **Root cause, confirmed:** the wrong answer comes from basedpyright, and cpg trusts it.
  - When an argument's callee name doesn't resolve for basedpyright, `textDocument/definition` at that name returns the *enclosing* call's definition. On agent-framework the cause is an import basedpyright can't see (no venv, and `agent_framework` not on its search path).
  - Minimal reproduction (`evidence/c1-repro/c.py`, asked directly with `scripts/lsp-ask.mjs`):
    ```python
    from missingpkg import thing
    def outer(x): return x
    outer(thing(1))         # basedpyright: definition of `thing` -> outer (c.py:3)
    outer(undefined_fn(1))  # same
    ```
    cpg writes `thing -> outer()` and `undefined_fn -> outer()` at confidence 1.
  - **Ruled out:** timeouts. A rerun with 20× budgets (no timed-out sites) still shows 186 cases.
  - **Fix:** in `placeAnswer`, accept an answer only when the target's simple name equals the site's callee name (or its class, for a constructor). Otherwise answer `no-definition`.
- **Confidence:** all 159 edges are written at confidence 1, so the bug is invisible to consumers.

### 5.5 Smaller cpg issues

- **MRO with a mixin first:** `samples/.../cohere` `client.get_embeddings` → cpg gives `RawCohereEmbeddingClient.get_embeddings` (`:248`). Python calls `EmbeddingTelemetryLayer`'s method first (`core/observability.py:2339`).
- **basedpyright cost:** 138 s vs 23 s, 18,808 timed-out sites, 26 degraded batches, so `resolution-health` fails.
- **No stdlib table for imports:** `import typing`, `from pathlib import Path` and the like answer `module-not-found` (8,270 names). No warning is raised, but resolution health overstates the problem.
- **Report noise:** every file's index report carries `syntaxError: "1:0 unchecked 3.11: no CPython 3.11 found"` when 3.11 isn't installed.
- **One unchecked TSX syntax error:** `packages/devui/frontend/src/components/features/agent/agent-view.tsx:88` gets a `syntax-error` UNKNOWN (not yet checked against tsc).

---

## 6. Findings head-to-head

| Rule | cpg | Joern | Verdict |
|---|---|---|---|
| always-raises | 27 | 28 | 27 shared; Joern's extra one is wrong |
| unreachable-code | 1 | 697 | cpg's is correct; Joern's 20/20 sampled are false |
| constant-condition | 0 | 62 (`while True`) | Agree: nothing to report |
| import-cycle | 1 (`agent_framework/__init__.py` ↔ `_telemetry.py` via `from . import __version__`) | n/a | Real cycle |
| hubs / centrality / communities | yes | not built in; raw call graph inflated | cpg |
| size smells | 480 | same inputs (params agree 100%) | Tie |
| duplicate-definition | 166 | n/a | cpg only |
| undeclared / unused dependency | 64 / 28 | n/a | cpg only (manifest-aware) |
| unresolved-import | 3,160, of which 98% false (§5.2) | n/a | cpg bug |
| taint | n/a | 122 flows | Joern only |

### Taint

The narrowed run used these sources and sinks, all in non-test code, and took 152 s:
- **Sources:** environment, `input`, `sys.argv` and request bodies.
- **Sinks:** subprocess/exec, eval/exec, pickle/yaml, `import_module` and DB `execute*`.

| Flows | What they are |
|---|---|
| 95 | Cross-file noise with a median path of 89 steps over name-matched edges, e.g. an env var in a sample reaching `connection.execute("COMMIT")` |
| 21 | Benign: `os.environ` passed as `env=` to subprocess in dev scripts |
| **1** | **Real:** `packages/declarative/agent_framework_declarative/_models.py:74` `engine.eval(value[1:], symbols={"Env": dict(os.environ)})`. PowerFx expressions from YAML are evaluated with the whole process environment exposed unless `_safe_mode_context` is on |

A broader run (15.8 k parameter sources) did not finish in 50 minutes.

---

## 7. "If cpg is faster and more accurate, why would anyone use Joern?"

The results above are real, but they come from the narrowest slice of Joern's purpose, on the slice where cpg is strongest. Five reasons Joern is the rational choice for many teams:

1. **It analyzes what cpg cannot open at all.** That means C and C++, Java and JVM bytecode, Go, PHP, Ruby, Kotlin, Swift, C#, Rust, ABAP and compiled binaries (via Ghidra). Most enterprise attack surface sits in those, and cpg reads only Python, TypeScript and JavaScript.
2. **It is a vulnerability-research workbench, not a structure indexer.** Its README calls it "The Bug Hunter's Workbench".
   - It builds a full expression-level graph (5.1 M nodes here vs cpg's 262 k) and runs interprocedural dataflow (`reachableBy`).
   - Its querydb has data-flow rules for C, Java, PHP and Android.
   - cpg's charter makes taint and expression-level dataflow explicit v1 non-goals.
   - Its speed advantage here is mostly because it builds about 20× less graph.
3. **Python is Joern's weakest frontend.** pysrc2cpg relies on heuristic type recovery, which causes the name matching, fake recursion and test-file links documented above. Its Java and C frontends have real type information (javac, CDT), and the published querydb is built around them. A benchmark on a Java service would look very different.
4. **It is mature, open and supported.**
   - Seven years old, Apache-2.0, 103 contributors (40 in the last year), 27 releases in the last month, 3.7 k stars.
   - A commercial company (Qwiet AI, formerly ShiftLeft) builds on it.
   - It has a published CPG specification, docs and a community.
   - cpg has none of these yet: v0.0.1, one maintainer, no licence file.
5. **Its errors are the tolerable kind for security work.** A security auditor would rather over-approximate the call graph (a false edge costs triage time) than miss a path. cpg's design takes the opposite stance: refuse rather than guess. That is the right stance for architecture metrics, impact analysis and agent context, and the wrong one for "find every path to `eval`".

The reverse question has an equally clear answer. cpg exists because no tool, Joern included, keeps a precise, current structural graph live inside the developer loop (save → graph in seconds, VS Code, MCP for agents) with findings a developer can trust without triage. On that job, Joern's raw call graph was unusable here without heavy filtering (§4.3).

---

## 8. Competitive positioning

| Use case | Better fit today | Why |
|---|---|---|
| Security review / SAST across a polyglot estate | **Joern** (or a commercial SAST) | Languages, dataflow, querydb, maturity |
| Vulnerability research, custom bug-class queries | **Joern** | Scala DSL over a full expression graph |
| Binary / bytecode analysis | **Joern** | ghidra2cpg, jimple2cpg |
| Python/TS architecture health: cycles, hubs, coupling, communities, dependency hygiene | **cpg** | Precise edges, import resolution, built-in graph metrics, SARIF output |
| Change impact / "who calls this" in Python/TS | **cpg** (with the §8 fixes) | No fake edges; Joern's 2 k multi-target sites and fake recursion poison transitive queries |
| Live context for coding agents and IDEs | **cpg** | Watch mode, VS Code panel, MCP server, freshness stamps |
| CI gate on Python/TS code quality | **cpg**, once §5.2 is fixed | Today 98% of one rule's warnings are false; the others are clean |

### Conditions for an enterprise to adopt cpg

**Product and engineering:**
1. **Fix the four accuracy gaps:**
   - `auto` source roots read uv workspace and setuptools/hatch package roots (§5.3);
   - read `__init__.pyi` stub re-exports when the module binds names via `__getattr__` (§5.2);
   - a syntactic `self`/`cls` → enclosing-class rule (§5.1, about 2,900 edges);
   - reject basedpyright answers whose target name doesn't match the call's callee name (§5.4: root cause found; a one-rule fix).
2. **Make basedpyright affordable at repo scale,** or bound its timeouts so `resolution-health` can pass.

**Governance:**

3. **Licence and release:** an OSI licence, versioned releases, a changelog, and a support or ownership model beyond one maintainer.
4. **Breadth:** the enterprise's other languages, or a clear "Python/TS only" scope statement. Taint stays out of scope; pair cpg with a SAST tool.

### Recommendation

Rely on Joern, or a commercial SAST, for security and polyglot analysis. Pilot cpg as the Python/TypeScript structure and agent-context layer, where it is already measurably more accurate. Gate wider adoption on the governance items (3–4), not the technology: every accuracy gap found here is a scoped, evidenced fix, and none is architectural.

---

## 9. Threats to validity

- **One repository, one language.** Python is cpg's strongest language and Joern's weakest. Results do not transfer to C, Java or Go.
- **Sampling.** Most buckets were graded at n = 20–25 per bucket, with about ±15–20 points of uncertainty each. Every population count re-sampled (J1, J2, J4, C1, C2) came back 100% confirmed, so the counts are solid; the precision percentages are estimates.
- **First-candidate scoring.** Joern is credited by its first internal candidate. Scoring "right target anywhere in the list" would raise its partial credit, but the wrong edges stay in its graph.
- **Joern's import resolution is not native.** Joern does not resolve imports to files, so no import-level comparison favours or penalises it. Its "external" labels were graded as-is.
- **Configuration effort.** cpg's best results needed 45 hand-written source roots and basedpyright; Joern ran with defaults. The default-configuration numbers are reported alongside.
- **Graders.** All three graders were the same model family as the author of this report. They were given rubrics without the author's conclusions and asked to be "equally skeptical of both"; key examples were re-checked by hand against the source.

---

## 10. Reproduce

All of this lives in `~/projects/foss/cpg-vs-joern/`:
- `scripts/`: `joern-export.sc`, `joern-findings.sc`, `joern-taint.sc`, `cpg-dump.mjs`, `compare.mjs`, `sample.mjs`, `evidence.mjs`;
- `tuned.yaml`, `tuned-bp.yaml`, `tuned-bp-slow.yaml`;
- `out/`: raw graphs, comparisons and samples;
- `evidence/`: `EVIDENCE-ALL.md` (every instance of every pattern), `joern-errors.md`, `cpg-gaps.md`, `basedpyright-run.md`;
- `READOUT.md`: the first-pass readout.

Run it with:
```
. scripts/joern-env.sh && $J/joern-parse -J-Xmx12g --language pythonsrc <af>/python -o out/af-py.cpg.bin
$J/joern -J-Xmx12g --script scripts/joern-export.sc --param cpgFile=$PWD/out/af-py.cpg.bin --param outDir=$PWD/out/joern
node scripts/cpg-dump.mjs <cpg-repo> <af>/python out/cpg-tuned.json --config tuned.yaml
node --max-old-space-size=12000 scripts/compare.mjs out/cpg-tuned.json out/joern out/cmp-tuned
```
