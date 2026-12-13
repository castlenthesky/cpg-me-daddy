# cpg gaps against Joern: graded samples

Source tree: `agent-framework/python` @ `b9385bb` (read-only). Rows come from `EVIDENCE-ALL.md`.
Paths are relative to `python/` unless noted. Every verdict was checked against the source (AST walk plus reading the lines), not taken from either tool's output.

## Part 1: C3, cpg leaves `self.m()` unresolved where Joern links a same-file method

Sample: every 12th listed row (rows 1, 13, ..., 289 of the 300 listed), 25 rows. cpg's reason on every row is `receiver-unknown`.
The "syntactic rule" means: when the receiver is exactly `self`, bind it to the innermost enclosing `class`, look `m` up in that class body, then walk its declared bases through the workspace.
"Overrides" means workspace non-test subclasses that redefine `m`, searched transitively by base name. None were found for any row.

| # | call site | receiver | Joern target (def line) | Joern | rule |
|---|---|---|---|---|---|
| 1 | a2a/_a2a_executor.py:221 | `self` | A2AExecutor._build_run_kwargs (:238) | CORRECT | YES |
| 2 | a2a/_agent.py:706 | `self` | A2AAgent._validate_context (:497) | CORRECT | YES |
| 3 | a2a/_agent.py:823 | `self` | A2AAgent._build_service_session_id (:466) | CORRECT | YES |
| 4 | a2a/_agent.py:1231 | `self` | A2AAgent._extract_a2a_session_state (:478) | CORRECT | YES |
| 5 | ag-ui/_a2ui/_agent.py:783 | `self` | A2UIAgent._read_render_args (:1346) | CORRECT | YES |
| 6 | ag-ui/_a2ui/_agent.py:1212 | `self` | A2UIAgent._notify_attempt (:1322) | CORRECT | YES |
| 7 | ag-ui/_approval_lifecycle.py:427 | `self._pending_by_interrupt` | ApprovalLifecycle.get (:408) | **WRONG** | NO (abstains, correctly) |
| 8 | ag-ui/_approval_lifecycle.py:862 | `self._pending_by_interrupt` | ApprovalLifecycle.get (:408) | **WRONG** | NO (abstains, correctly) |
| 9 | ag-ui/_event_converters.py:199 | `self` | AGUIEventConverter._handle_text_message_content (:242) | CORRECT | YES |
| 10 | ag-ui/_event_converters.py:322 | `self` | AGUIEventConverter._get_tool_call_id (:155) | CORRECT | YES |
| 11 | ag-ui/_snapshots.py:215 | `self._snapshots` | AGUIThreadSnapshotStore.clear (:144, a Protocol) | **WRONG** | NO (abstains, correctly) |
| 12 | ag-ui/_workflow.py:409 | `self` | _WorkflowSnapshotBuilder._observe_text_content (:450) | CORRECT | YES |
| 13 | ag-ui/_workflow.py:435 | `self` | _WorkflowSnapshotBuilder._replayable_synthesized_messages (:645) | CORRECT | YES |
| 14 | ag-ui/_workflow.py:544 | `self` | _WorkflowSnapshotBuilder._append_synthesized_message (:549) | CORRECT | YES |
| 15 | anthropic/_chat_client.py:826 | `self` | RawAnthropicClient._is_pause_turn_content_replayable (:843) | CORRECT | YES |
| 16 | anthropic/_chat_client.py:1077 | `self` | RawAnthropicClient._prepare_message_groups_for_anthropic (:1087) | CORRECT | YES |
| 17 | anthropic/_chat_client.py:1588 | `self` | RawAnthropicClient._parse_usage_from_anthropic (:1691) | CORRECT | YES |
| 18 | anthropic/_chat_client.py:2133 | `self` | RawAnthropicClient._generate_reasoning_id (:1143) | CORRECT | YES |
| 19 | azure-ai-search/_context_provider.py:704 | `self` | AzureAISearchContextProvider._semantic_search (:795) | CORRECT | YES |
| 20 | azure-ai-search/_context_provider.py:1006 | `self` | AzureAISearchContextProvider._prepare_messages_for_kb_search (:1025) | CORRECT | YES |
| 21 | azure-ai-search/_vector_store.py:658 | `self` | AzureAISearchCollection._require_open (:463) | CORRECT | YES |
| 22 | azure-ai-search/_vector_store.py:878 | `self` | AzureAISearchCollection._prepare_filter (:552) | CORRECT | YES |
| 23 | azure-contentunderstanding/_context_provider.py:248 | `self` | ContentUnderstandingContextProvider.close (:250) | CORRECT | YES |
| 24 | azure-contentunderstanding/_context_provider.py:782 | `self` | ContentUnderstandingContextProvider._make_list_documents_tool (:786) | CORRECT | YES |
| 25 | azure-cosmos/_checkpoint_storage.py:470 | `self` | CosmosCheckpointStorage.close (:453) | CORRECT | YES |

(Package prefixes are shortened: `a2a/` means `packages/a2a/agent_framework_a2a/`, and so on.)

Proof for the 3 WRONG rows:
- #7 and #8 call `self._pending_by_interrupt.get(...)`, and the field is declared `dict[tuple[str, str], ApprovalOccurrenceIdentity] = {}` at `_approval_lifecycle.py:269`. The real target is `dict.get`. Joern matched the method name to `ApprovalLifecycle.get(self, identity)` (:408), which takes a different argument. This is the J2 pattern: Joern drops the field hop.
- #11 calls `self._snapshots.clear()`, with `self._snapshots: dict[...]` at `_snapshots.py:173`. The real target is `dict.clear`. Joern's target is not even in the enclosing class (`InMemoryAGUIThreadSnapshotStore`, :154). It is the Protocol `AGUIThreadSnapshotStore.clear` (:144).

Findings:
- Joern is correct on 22/25 (88%). The 3 wrong rows are all `self.<field>.m()`, which the C3 filter (`kind === 'self'`) does not exclude. Extrapolated, about 12% of the 3,270 (roughly 390) are Joern errors, not cpg gaps. With n = 25 that estimate is loose.
- The syntactic rule gets all 22 correct rows right. On the 3 wrong rows it abstains, which is the correct outcome: the receiver is not bare `self`. The rule was never wrong in this sample.
- All 22 targets are defined directly in the enclosing class body. None needed the base-class walk, and none had a workspace override, so OVERRIDE-AMBIGUOUS = 0.
- The cheapest fix is a lookup of bare `self` in the enclosing class. Even without the base walk it would recover about 88% of C3 (roughly 2,900 edges). Pair it with a guard that requires the receiver to be exactly `self`, not `self.x`. The edges to watch are `cls` in classmethods, a first parameter not named `self`, a `def` nested inside a method (its `self` comes from a closure), and dynamic dispatch to subclasses outside the workspace.

## Part 2: C2, `from agent_framework import X` reported unresolved (`name-not-exported`)

Sample: every 15th listed row, 20 rows. `__init__.py` has no `_IMPORTS` table. The real mechanism, in `packages/core/agent_framework/__init__.py`, is a `_LAZY_MODULE_EXPORTS` mapping (:45) of module to names. `_LAZY_EXPORTS` (:407) inverts it to name to module, and `__getattr__` (:749) imports the module on first access (`if module_name := _LAZY_EXPORTS.get(name)`, :751). The static view is `__init__.pyi`, which python-path never reads because `.py` takes precedence.
Columns: `.pyi` re-export (file `packages/core/agent_framework/__init__.pyi`), the `_LAZY_MODULE_EXPORTS` entry in `__init__.py`, the `__all__` line in `__init__.py`, and where the name is defined.

| # | import site | X | `.pyi` line: text | `__init__.py` lazy entry | `__all__` | defined at | verdict |
|---|---|---|---|---|---|---|---|
| 1 | a2a/_a2a_executor.py:16 | AgentResponseUpdate | 223: `AgentResponseUpdate,` (from `._types`) | 257: `"AgentResponseUpdate",` under `"._types"` | 458 | _types.py:4020 | FALSE-POSITIVE |
| 2 | a2a/_agent.py:31 | normalize_messages | 256: `normalize_messages,` (`._types`) | 290: `"normalize_messages",` | 722 | _types.py:2482 | FALSE-POSITIVE |
| 3 | ag-ui/_agent_run.py:31 | SupportsAgentRun | 12: `from ._agents import Agent, BaseAgent, RawAgent, SupportsAgentRun` | 50: `"._agents": ("Agent", "BaseAgent", "RawAgent", "SupportsAgentRun"),` | 624 | _agents.py:294 | FALSE-POSITIVE |
| 4 | ag-ui/_client.py:18 | ChatResponse | 227: `ChatResponse,` (`._types`) | 261: `"ChatResponse",` | 482 | _types.py:3177 | FALSE-POSITIVE |
| 5 | ag-ui/_message_adapters.py:17 | Content | 230: `Content,` (`._types`) | 264: `"Content",` | 491 | _types.py:744 | FALSE-POSITIVE |
| 6 | ag-ui/_utils.py:14 | FunctionTool | 216: `FunctionTool,` (`._tools`) | 250: `"FunctionTool",` | 546 | _tools.py:694 | FALSE-POSITIVE |
| 7 | ag-ui examples/agents/a2ui_agents.py:37 | Agent | 12 (as #3) | 50 (as #3) | 443 | _agents.py:2157 | FALSE-POSITIVE |
| 8 | ag-ui examples/agents/research_assistant_agent.py:8 | tool | 219: `tool,` (`._tools`) | 253: `"tool",` | 735 | _tools.py:1906 | FALSE-POSITIVE |
| 9 | ag-ui examples/agents/task_steps_agent.py:23 | Agent | 12 | 50 | 443 | _agents.py:2157 | FALSE-POSITIVE |
| 10 | ag-ui examples/agents/weather_state_agent.py:20 | Content | 230 | 264 | 491 | _types.py:744 | FALSE-POSITIVE |
| 11 | ag-ui/getting_started/client_advanced.py:18 | ChatResponse | 227 | 261 | 482 | _types.py:3177 | FALSE-POSITIVE |
| 12 | anthropic/_bedrock_client.py:10 | FunctionInvocationConfiguration | 214: `FunctionInvocationConfiguration,` (`._tools`) | 248 | 541 | _tools.py:2118 | FALSE-POSITIVE |
| 13 | anthropic/_chat_client.py:14 | Message | 240: `Message,` (`._types`) | 274: `"Message",` | 579 | _types.py:2385 | FALSE-POSITIVE |
| 14 | anthropic/_vertex_client.py:8 | FunctionInvocationLayer | 215: `FunctionInvocationLayer,` (`._tools`) | 249 | 543 | _tools.py:6100 | FALSE-POSITIVE |
| 15 | azure-ai-search/_vector_store.py:20 | SecretString | 177: `from ._settings import SecretString, load_settings` | 218: `"._settings": ("SecretString", "load_settings"),` | 604 | _settings.py:52 | FALSE-POSITIVE |
| 16 | azure-cosmos-memory/samples/basic_usage.py:34 | Agent | 12 | 50 | 443 | _agents.py:2157 | FALSE-POSITIVE |
| 17 | azure-cosmos/_vector_store.py:15 | VectorStoreCollectionDefinition | 280: `VectorStoreCollectionDefinition,` (`._vectors`) | 324 | 661 | _vectors.py:413 | FALSE-POSITIVE |
| 18 | bedrock/_chat_client.py:18 | BaseChatClient | 14: `BaseChatClient,` (`._clients`) | 52: `"BaseChatClient",` | 468 | _clients.py:227 | FALSE-POSITIVE |
| 19 | bedrock/_chat_client.py:18 | validate_tool_mode | 260: `validate_tool_mode,` (`._types`) | 295 | 740 | _types.py:5498 | FALSE-POSITIVE |
| 20 | claude/_agent.py:15 | AgentSession | 164: `AgentSession,` (`._sessions`) | 204: `"AgentSession",` | 460 | _sessions.py:2086 | FALSE-POSITIVE |

Result: 20/20 FALSE-POSITIVE. cpg finds the module (`agent_framework/__init__.py`) but not the name, because the name is bound only by a runtime `__getattr__`. Two fixes would work: read a sibling `__init__.pyi` for exports, which is PEP 561 practice, or treat a module-level `__getattr__` as "any name may exist" and downgrade the finding. Both would remove essentially the whole C2 population; the readout puts 3,109 of 3,160 `unresolved-import` findings in it.

## Part 3: J3, Joern links one call to several workspace methods

Sample: every 15th of the top 300, 20 rows. Candidate lists come from `out/joern/calls.jsonl`. The evidence table caps them at "8+", which hides the real size: each `__iter__` call has **6,100** callees, 17 of them in the workspace (in 12 files, **16 of the 17 in tests/**). Each `ensure_collection_exists` call has 58 callees, 13 in the workspace.
"In set" means the real target is among the workspace candidates. "First" means Joern's first candidate is the real target.

| # | call site | Joern call | iterable / receiver and its real type (proof) | real target | in set | first |
|---|---|---|---|---|---|---|
| 1 | ag-ui/_a2ui/_agent.py:255 | `comps.__iter__()` (comprehension) | `comps` narrowed by `isinstance(comps, list)` at :254 | `list.__iter__` | no | NO (ApprovalBatchDecision.__iter__, _approval_lifecycle.py:236) |
| 2 | ag-ui/_agent_run.py:4256 | `tmp.__iter__()` (set comprehension) | `messages` / `message.contents or []`: lists | `list.__iter__` | no | NO |
| 3 | azure-cosmos/_checkpoint_storage.py:447 | `items.__iter__()` | **`async for`** over `ContainerProxy.query_items` (:440, Azure SDK) | `AsyncItemPaged.__aiter__` (external) | no | NO; wrong dunder too |
| 4 | core/_agents.py:1396 | `continuation_option_names.__iter__()` | `-> tuple[str, ...]` at _agents.py:1139 | `tuple.__iter__` | no | NO |
| 5 | core/_harness/_file_access.py:1521 | `relative_parts.__iter__()` | `Path.relative_to(...).parts` (:1513): tuple | `tuple.__iter__` | no | NO |
| 6 | core/_telemetry.py:219 | `headers.__iter__()` (genexpr) | `-> dict[str, Any]` at _telemetry.py:182 | `dict.__iter__` | no | NO |
| 7 | core/_vectors.py:3043 | `self._collection.ensure_collection_exists()` | `self._collection: BaseVectorCollection[...]` at :2993 | BaseVectorCollection.ensure_collection_exists (_vectors.py:1279); runtime target polymorphic | **yes** (5th of 13) | NO (AzureAISearchCollection) |
| 8 | core/_workflows/_workflow.py:682 | `tmp.__iter__()` | `drain_events() -> list[WorkflowEvent]` (_runner_context.py:139) | `list.__iter__` | no | NO |
| 9 | devui/_conversations.py:506 | `checkpoints.__iter__()` | `-> list[WorkflowCheckpoint]` at :879 | `list.__iter__` | no | NO |
| 10 | foundry/_memory_provider.py:218 | `all_memories.__iter__()` (genexpr) | list concatenation at :213 | `list.__iter__` | no | NO |
| 11 | foundry_hosting/_responses_shared.py:1363 | `tmp.__iter__()` | **`async for`** over `self._stream.output_item_function_shell_call_output(...)` (SDK stream, :882) | external async generator `__aiter__` | no | NO; wrong dunder |
| 12 | gemini/_chat_client.py:1024 | `tools_option.__iter__()` | `tools_option: list[Any]` at :1006 | `list.__iter__` | no | NO |
| 13 | mistral/_embedding_client.py:258 | `tmp.__iter__()` | `item.embedding or ()`: list or tuple | builtin `__iter__` | no | NO |
| 14 | oracle/_vector_store.py:850 | `tmp.__iter__()` | `await cursor.fetchall() -> list[Sequence[Any]]` (:47) | `list.__iter__` | no | NO |
| 15 | qdrant/samples/qdrant_vectors.py:47 | `collection.ensure_collection_exists()` | `QdrantStore.get_collection(...) -> QdrantCollection` (qdrant/_vector_store.py:881) | QdrantCollection.ensure_collection_exists (:457) | **yes** (11th of 13) | NO (AzureAISearchCollection) |
| 16 | samples/02-agents/chat_client/custom_chat_client.py:118 | `response_text_local.__iter__()` | `response_message.text or ""` (:117): str | `str.__iter__` | no | NO |
| 17 | samples/02-agents/harness/console/agent_runner.py:319 | `stream.__iter__()` | **`async for`** over `self._agent.run(..., stream=True)` | ResponseStream.__aiter__ (core/_types.py:4613), a workspace method not offered | no | NO; wrong dunder |
| 18 | samples/02-agents/security/email_security_example.py:227 | `emails.__iter__()` | `SAMPLE_EMAILS[:count]` (:222): list | `list.__iter__` | no | NO |
| 19 | samples/03-workflows/orchestrations/group_chat_philosophical_debate.py:234 | `messages.__iter__()` (genexpr in a lambda) | list of messages | `list.__iter__` | no | NO |
| 20 | samples/05-end-to-end/workflow_evaluation/create_workflow.py:379 | `all_agents.__iter__()` | `set(...) \| set(...)` (:378) | `set.__iter__` | no | NO |

Result: the real target is among the workspace candidates in 2/20 rows, and Joern's first candidate is right in **0/20**.
18 of 20 are synthetic `__iter__` calls that Joern produces when it desugars `for` loops and comprehensions. Joern then name-matches each one to every `__iter__` in the repo, nearly all of them local classes inside test functions. Three of the 18 are `async for`, where the protocol method is `__aiter__`, so no candidate could be right.
For the top end of J3, then, joern's links are noise: all 20 sampled links point at the wrong method, and 18 of the 20 are loops over builtin types.

## Part 4: the sourceRoots gap

`autoSourceRoots` (`cpg-me-daddy/packages/engine/src/resolve-pass.ts:118`) returns only directories named exactly `src` that hold a `.py`/`.pyi` file. Every `src` in this tree is a TypeScript frontend: `packages/devui/frontend/src` and three under `samples/05-end-to-end/*/frontend/src`, with **0** `.py` files between them. So `auto` yields no roots, and python-path searches only the repo root `python/`. The root holds just `agent_framework_meta/`.
This is a uv workspace (`pyproject.toml:81-83`: `[tool.uv.workspace] members = ["packages/*"]`, excluding `packages/lab`). Each member installs its import package from `packages/<dist>/<import_pkg>/` as an editable install (for example `packages/core/pyproject.toml:119`: `include = ["agent_framework"]`). The import root is therefore `packages/<dist>/`, which is neither a `src` directory nor the repo root.

| import (site) | module actually lives at | why a `src`-only search cannot reach it |
|---|---|---|
| `from agent_framework.exceptions import IntegrationInvalidResponseException` (packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py:32) | `packages/core/agent_framework/exceptions.py` (class at :144) | it needs root `packages/core`; the import name `agent_framework` and the directory name `core` differ, so neither the root nor any `src` matches |
| `from agent_framework._telemetry import mark_feature_used` (packages/redis/agent_framework_redis/_context_provider.py:19) | `packages/core/agent_framework/_telemetry.py` (def at :140) | same root `packages/core`, reached from a different member package (`redis`); a search relative to the importer's own package does not reach a sibling member either |
| `from agent_framework_orchestrations import SequentialBuilder` (samples/03-workflows/agents/mcp_client_lifecycle.py:8) | `packages/orchestrations/agent_framework_orchestrations/__init__.py:70` re-exports from `_sequential.py:66` | it needs root `packages/orchestrations`; the importer is under `samples/`, outside every package, so only an explicit root list or reading the uv workspace members finds it |

The `tuned` run used 45 explicit `source_roots` (`cpg-vs-joern/tuned.yaml`) to get around this. The fix is for `auto` to also read `[tool.uv.workspace].members` and `[tool.setuptools]`/`[tool.flit]`/`[tool.hatch]` package roots, or failing that to treat any directory that contains a top-level package with an `__init__.py` as a root.

## Summary

| part | question | sample | result | rate |
|---|---|---|---|---|
| 1 C3 | Is Joern's `self.m()` target correct? | 25 | 22 CORRECT, 3 WRONG (`self.<dict field>.get/clear`), 0 OVERRIDE-AMBIGUOUS | 88% correct; about 390 of 3,270 C3 rows are Joern errors |
| 1 C3 | Would bare-`self` + enclosing-class (+ bases) lookup fix it? | 25 | YES on all 22 correct rows; abstains, correctly, on the 3 wrong ones; base walk never needed | 88% recovery, 0% wrong; about 2,900 edges |
| 2 C2 | Is X really importable from `agent_framework`? | 20 | 20 FALSE-POSITIVE (every name in `.pyi`, `_LAZY_MODULE_EXPORTS` and `__all__`) | 100% false positives |
| 3 J3 | Is the real target among Joern's candidates? | 20 | 2 yes (both `ensure_collection_exists`), 18 no (builtin or `async` iteration) | 10% |
| 3 J3 | Is Joern's first candidate right? | 20 | 0 | 0% |
| 4 | Why does `auto` miss `agent_framework`? | 3 imports | the only `src` dirs are TS frontends (0 `.py`); the import roots are `packages/<dist>/` under a uv workspace | layout gap, not a resolver bug |
