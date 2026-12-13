# Joern call-resolution errors: evidence

Source: `agent-framework/python` (all paths are relative to it). Every line quoted below was read from the source. A reference like `file:N` means the line in that file.

## Part A: joern answers graded WRONG or PARTIAL in the samples

Answers graded MISFILED are listed at the end of this part, not as blocks. In those, joern names the right workspace symbol but labels it external.

### A1. joern-ws-only #2: WRONG (target in tests/)
- **Call site:** `packages/foundry_hosting/agent_framework_foundry_hosting/_responses_agent.py:1552` `await inner.aclose()`
- **joern:** `_GatedSSEStream.aclose` at `packages/ag-ui/tests/ag_ui/test_ag_ui_client.py:141`, plus 9 more candidates.
- **Correct:** the builtin async-generator `aclose` (`collections.abc.AsyncGenerator.aclose`). It is not workspace code.
- **Proof:**
  - `_responses_agent.py:1530` `inner = self._handle_prepared_response(`
  - `_responses_agent.py:1556` `async def _handle_prepared_response(`
  - `_responses_agent.py:1567` `) -> AsyncGenerator[ResponseStreamEvent | ResponseCheckpointEvent]:`
- **cpg:** unresolved (receiver-unknown)

### A2. joern-ws-only #3: PARTIAL
- **Call site:** `packages/foundry_hosting/agent_framework_foundry_hosting/_workflows_shared.py:1754` `checkpoint_ids = await self._storage.storage.list_checkpoint_ids(workflow_name=self.binding.workflow_name)`
- **joern:** `FoundryCheckpointStore.list_checkpoint_ids` at `_workflows_shared.py:698` (one implementation), plus 1 more candidate.
- **Correct:** the declared target, protocol method `CheckpointStorage.list_checkpoint_ids` at `packages/core/agent_framework/_workflows/_checkpoint.py:196` (`class CheckpointStorage(Protocol):` is at line 134).
- **Proof:**
  - `_workflows_shared.py:1142` `self._storage: _CheckpointWrites | None = None`
  - `_workflows_shared.py:1057` `def __init__(self, storage: CheckpointStorage, run: HostedWorkflowRun) -> None:`
  - `_workflows_shared.py:1058` `self.storage = storage`
- **cpg:** unresolved (receiver-unknown)

### A3. joern-ws-only #4: WRONG (target in tests/)
- **Call site:** `packages/core/agent_framework/_harness/_loop.py:798` `result = await _maybe_await(self.should_continue(**loop_kwargs))`
- **joern:** the nested function `test_create_harness_agent_loop_return_final_only.should_continue` at `packages/core/tests/core/test_harness_agent.py:1338`, plus 9 more candidates.
- **Correct:** a callback the user supplies, stored on the instance. The only static answer is the type `ShouldContinueCallable`; the actual function cannot be known statically.
- **Proof:**
  - `_loop.py:280` `should_continue: ShouldContinueCallable,`
  - `_loop.py:354` `self.should_continue: ShouldContinueCallable = should_continue`
- **cpg:** unresolved (receiver-unknown). That is the honest answer.

### A4. joern-ws-only #9: WRONG
- **Call site:** `samples/02-agents/context_providers/mem0/mem0_basic.py:55` `result = await agent.run(query)`
- **joern:** `A2AAgent.run<redefined>0` at `packages/a2a/agent_framework_a2a/_agent.py:520`, plus 9 more candidates. `A2AAgent` is an unrelated class.
- **Correct:** `Agent.run`. The first class in `Agent`'s MRO that defines `run` is `AgentMiddlewareLayer`, so the target is `AgentMiddlewareLayer.run` at `packages/core/agent_framework/_middleware.py:1982`.
- **Proof:**
  - `mem0_basic.py:42` `Agent(`
  - `mem0_basic.py:48` `) as agent,`
  - `_agents.py:1132` `async def __aenter__(self) -> Self:`
  - `_agents.py:2157-2159` `class Agent(` / `AgentMiddlewareLayer,`
- **cpg:** unresolved (receiver-unknown)

### A5. joern-ws-only #12: WRONG
- **Call site:** `packages/azure-cosmos/agent_framework_azure_cosmos/_vector_store.py:232` `await self.database_client.read()`
- **joern:** `AgentFileStore.read` at `packages/core/agent_framework/_harness/_file_access.py:817`, plus 9 more candidates.
- **Correct:** `azure.cosmos.aio.DatabaseProxy.read`, an external library method.
- **Proof:**
  - `_vector_store.py:39` `from azure.cosmos.aio import ContainerProxy, CosmosClient, DatabaseProxy`
  - `_vector_store.py:211` `database_client: DatabaseProxy | None,`
  - `_vector_store.py:217` `self.database_client = database_client`
- **cpg:** unresolved (receiver-unknown)

### A6. joern-ws-only #17: WRONG
- **Call site:** `samples/02-agents/context_providers/azure_content_understanding/02_multi_turn_session.py:120` `print(f"  [Input tokens: {usage.get('input_token_count', 'N/A')}]\n")`
- **joern:** `ApprovalLifecycle.get` at `packages/ag-ui/agent_framework_ag_ui/_approval_lifecycle.py:408`, plus 9 more candidates.
- **Correct:** `dict.get`, because the receiver is a `UsageDetails` TypedDict or `{}`.
- **Proof:**
  - `02_multi_turn_session.py:118` `usage = response.usage_details or {}`
  - `_types.py:3744` `usage_details: UsageDetails | None = None,`, inside `class AgentResponse` at line 3680
  - `_types.py:585` `class UsageDetails(TypedDict, total=False, extra_items=int):`
- **cpg:** unresolved (receiver-unknown)

### A7. joern-ws-only #22: WRONG
- **Call site:** `packages/foundry_hosting/agent_framework_foundry_hosting/_workflows_shared.py:1080` `state[key] = fresh.get(key, {})`
- **joern:** `ApprovalLifecycle.get` at `_approval_lifecycle.py:408`, plus 9 more candidates.
- **Correct:** `dict.get`.
- **Proof:**
  - `_workflows_shared.py:1077` `fresh = self.run.workflow._runner.state.export_state()`
  - `_workflow.py:393` `self._runner: RunnerImpl = RunnerImpl(`
  - `_runner.py:93` `def state(self) -> State:`
  - `_state.py:122` `def export_state(self) -> dict[str, Any]:`
- **cpg:** unresolved (receiver-unknown)

### A8–A10. both-ws-different #1, #4, #5: WRONG (cpg is right)
- **Call sites:**
  - `packages/core/agent_framework/_types.py:5651` `for tool in normalize_tools(_wrap_plain_callables_once(value, wrapped)):`
  - `_types.py:5650` `merged_tools = normalize_tools(_wrap_plain_callables_once(base_tools, wrapped))`
  - `_types.py:5479` `normalized = normalize_tools(tools)`
- **joern:** `normalize_tools` at `packages/core/agent_framework/_tools.py:1713`
- **Correct:** `normalize_tools` at `_types.py:5412` `def normalize_tools(`, defined at module level in the same file.
- **Proof:** the only `from ._tools import ... normalize_tools` lines are local to other functions:
  - `_types.py:72` `from ._tools import FunctionTool, normalize_tools` (inside `_capture_evaluation_tools`, which starts at line 66)
  - `_types.py:5442` `from ._tools import normalize_tools as _normalize_tools` (inside the `_types.normalize_tools` body)

  The callers are `validate_tools` (line 5447) and `merge_chat_options` (line 5591). Neither has a local import.
- **cpg:** `_types.py :: normalize_tools`. CORRECT.

### A11. both-ws-different #2: WRONG (cpg is right)
- **Call site:** `samples/02-agents/conversations/file_history_provider_conversation_persistence.py:89` `with _resolve_storage_directory() as storage_directory:`
- **joern:** `_resolve_storage_directory` at `samples/02-agents/conversations/file_history_provider.py:75`, a different sample file. Nothing imports it.
- **Correct:** the same file, line 74, `def _resolve_storage_directory() -> Generator[Path]:`
- **Proof:** the definition at line 74 of the caller's own file. The file's imports (lines 4–19) do not import the sibling sample.
- **cpg:** same-file `_resolve_storage_directory`. CORRECT.

### A12. both-ws-different #3: WRONG (target in tests/; cpg is right)
- **Call site:** `samples/03-workflows/functional/steps_and_checkpointing.py:63` `raw = await fetch_data(url)`
- **joern:** the nested test function `TestThreadItemConverter.test_attachment_to_message_content_with_data_fetcher.fetch_data` at `packages/chatkit/tests/test_converter.py:316`, plus 9 more candidates.
- **Correct:** `steps_and_checkpointing.py:32` `async def fetch_data(url: str) -> dict[str, str | int]:`
- **Proof:** the same-file definition at line 32. The only import from agent_framework is line 22, `from agent_framework import InMemoryCheckpointStorage, step, workflow`.
- **cpg:** same-file `fetch_data`. CORRECT.

### A13. both-ws-different #6: WRONG (cpg is right)
- **Call site:** `packages/lab/gaia/agent_framework_lab_gaia/gaia.py:109` `configure_otel_providers(`
- **joern:** the method `GAIATelemetryConfig.configure_otel_providers` at `gaia.py:84`. A bare name can never bind to a method of the enclosing class.
- **Correct:** `configure_otel_providers` in `packages/core/agent_framework/observability.py`
- **Proof:** `gaia.py:101` `from agent_framework.observability import configure_otel_providers` (a local import in the same block).
- **cpg:** `observability.py :: configure_otel_providers`. CORRECT.

### A14. both-ws-different #7: WRONG (cpg is right)
- **Call site:** `samples/03-workflows/functional/steps_and_checkpointing.py:64` `summary = await transform_data(raw)`
- **joern:** `transform_data` at `samples/03-workflows/functional/basic_pipeline.py:21`, plus 2 more candidates.
- **Correct:** `steps_and_checkpointing.py:41` `async def transform_data(data: dict[str, str | int]) -> str:`
- **Proof:** the same-file definition at line 41. Nothing imports `basic_pipeline`.
- **cpg:** same-file `transform_data`. CORRECT.

### A15. joern-external #3: WRONG
- **Call site:** `packages/declarative/agent_framework_declarative/_models.py:1106` `return RemoteConnection.from_dict(schema)`
- **joern:** `external: ..._models.py:<module>.RemoteConnection.from_dict`. That method does not exist, and joern labels workspace code as external.
- **Correct:** the inherited classmethod `Connection.from_dict` at `_models.py:322` (`@classmethod` is at line 321).
- **Proof:**
  - `_models.py:367` `class RemoteConnection(Connection):`. That class body defines no `from_dict`.
  - `_models.py:308` `class Connection(SerializationMixin):`
- **cpg:** unresolved

### A16. joern-external #14: WRONG
- **Call site:** `samples/02-agents/providers/anthropic/anthropic_claude_with_multiple_permissions.py:51` `response = input("Approve? (y/n): ").strip().lower()`
- **joern:** `__builtin.dict.lower`
- **Correct:** `str.lower`
- **Proof:** the same line. `input()` returns `str`, and `str.strip()` returns `str`. `dict` has no `lower`.
- **cpg:** unresolved

### A17. joern-external #17: WRONG
- **Call site:** `packages/sql-server/agent_framework_sql_server/_sql.py:88` `for key, item in cast(dict[Any, Any], value).items():`
- **joern:** `external-guess: typing.py:<module>.cast.<returnValue>.items`, a placeholder rather than a resolved target.
- **Correct:** `dict.items`
- **Proof:** the same line. `cast(dict[Any, Any], ...)` is typed as `dict`. `_sql.py:14` `from typing import Any, cast`.
- **cpg:** unresolved

### MISFILED (joern labels workspace symbols "external"; not counted as WRONG)

| # | call site | joern says | real location |
|---|---|---|---|
| external #2 | `samples/03-workflows/control-flow/multi_selection_edge_group.py:175` | `WorkflowContext.yield_output` (no module) | the workspace class `WorkflowContext` (`multi_selection_edge_group.py:19` imports it from agent_framework) |
| external #4 | `samples/03-workflows/checkpoint/checkpoint_with_human_in_the_loop.py:83` | `agent_framework.py:<module>.handler` | the workspace function `handler` (imported at `checkpoint_with_human_in_the_loop.py:22`) |
| external #8 | `samples/02-agents/conversations/custom_history_provider.py:57` | `agent_framework.py:<module>.Agent.__init__` | the workspace class at `_agents.py:2157` |
| external #13 | `samples/03-workflows/control-flow/switch_case_edge_group.py:119` | `agent_framework.py:<module>.executor` | the workspace decorator `executor` |
| external #20 | `samples/02-agents/providers/foundry/foundry_chat_client_with_toolbox_skills.py:48` | `agent_framework.py:<module>.ToolApprovalMiddleware.__init__` | workspace (imported at `foundry_chat_client_with_toolbox_skills.py:6`) |
| external #23 | `samples/04-hosting/af-hosting/local_telegram/app.py:88` | `agent_framework.py:<module>.tool` | workspace (imported at `app.py:57`) |

## Part B: verifying the EVIDENCE-ALL.md population lists

Rows were sampled from the data rows in each section's table, counting from 1.
- **J1:** rows 1, 17, ..., 385; 25 of 403 rows.
- **J2:** rows 1, 7, ..., 145; 25 of 159 rows.
- **J4:** rows 1, 36, ..., 666; 20 of 697 rows.

### J1: joern links production or sample code into tests/ (25 sampled)

Tests are never imported by this code, so no sampled call can reach a `tests/` definition statically. Each row's proof gives the receiver's real type or binding.

| # | call site | verdict | proof (real target) |
|---|---|---|---|
| 1 | packages/a2a/agent_framework_a2a/_agent.py:463 `self._http_client.aclose()` | CONFIRMED-ERROR | `_agent.py:351` `self._http_client: httpx.AsyncClient \| None = http_client`, so the target is `httpx.AsyncClient.aclose` |
| 2 | packages/ag-ui/agent_framework_ag_ui/_http_service.py:25 `model_dump(...)` | CONFIRMED-ERROR | `_http_service.py:23` `model_dump = getattr(value, "model_dump", None)`. This is dynamic, and there is no static link to `tests/test_utils.ModelDumpObject` |
| 3 | packages/azure-ai-search/.../_vector_store.py:743 `self.search_client.search(` | CONFIRMED-ERROR | `:41` `from azure.search.documents.aio import SearchClient`; `:281` `search_client: SearchClient \| None` |
| 4 | packages/copilotstudio/.../_agent.py:275 `self.create_session()` | CONFIRMED-ERROR | `:62` `class CopilotStudioAgent(BaseAgent):`, so the target is `BaseAgent.create_session` at `core/agent_framework/_agents.py:529`, not `StubAgent` in an ag-ui conftest |
| 5 | packages/core/agent_framework/_harness/_agent.py:270 `as_function()` | CONFIRMED-ERROR | `:250` `as_function = getattr(shell_executor, "as_function", None)`, a method of the shell executor; `_FakeShellTool` is a test double |
| 6 | packages/core/agent_framework/_mcp.py:900 `self._client.list_tools(` | CONFIRMED-ERROR | `_mcp.py:874` `def __init__(self, client: Client, ...)` with `:67` `from mcp import Client, types`, so the target is `mcp.Client.list_tools` |
| 7 | packages/core/agent_framework/_mcp.py:5053 `self._exit_stack.callback(...)` | CONFIRMED-ERROR | `_mcp.py:1542` `self._exit_stack = AsyncExitStack()` in `class MCPTool` (line 1421), so the target is `contextlib.AsyncExitStack.callback` |
| 8 | packages/core/agent_framework/_sessions.py:1693 `call_next()` | CONFIRMED-ERROR | `:1687` `call_next: Callable[[], Awaitable[None]],` (a parameter) |
| 9 | packages/core/agent_framework/_skills.py:3346 `os.path.join(...)` | CONFIRMED-ERROR | `:54` `import os`, so the target is stdlib `os.path.join`, not the test class `Joiner.join` |
| 10 | packages/core/agent_framework/_types.py:4767 `hook(exc)` | CONFIRMED-ERROR | `:4356` `self._release_error_hooks: list[Callable[[BaseException], ...]] = []` |
| 11 | packages/core/agent_framework/_workflows/_functional.py:1475 `self._signature.parameters.values()` | CONFIRMED-ERROR | `:1445` `self._signature = inspect.signature(func)`, so the target is `MappingProxyType.values` |
| 12 | packages/core/agent_framework/security.py:4064 `call_next()` | CONFIRMED-ERROR | `:4047` `call_next: Callable[[], Awaitable[None]],` |
| 13 | packages/devui/.../models/_openai_custom.py:344 `self.model_dump(...)` | CONFIRMED-ERROR | `:288` `class AgentFrameworkRequest(BaseModel):`, so the target is pydantic `BaseModel.model_dump` |
| 14 | packages/foundry_hosting/.../_responses_workflow.py:153 `self._lifetime.events.aclose()` | CONFIRMED-ERROR | `:117` `events: _SignalledIterator[...] \| None`, so the target is `_responses_shared.py:819` `async def aclose` |
| 15 | packages/gemini/.../_chat_client.py:516 `aclose()` | CONFIRMED-ERROR | `:514` `aclose = getattr(response_stream, "aclose", None)`, the Google SDK stream's `aclose` |
| 16 | packages/monty/.../_execute_code_tool.py:545 `self._mount_gate.hold()` | CONFIRMED-ERROR | `:334` `self._mount_gate: MountGate = ...`, so the target is `_mount_gate.py:74` `async def hold` |
| 17 | packages/purview/.../_client.py:68 `self._client.aclose()` | CONFIRMED-ERROR | `:65` `self._client = httpx.AsyncClient(timeout=timeout)` |
| 18 | samples/02-agents/auto_retry.py:142 `call_next()` | CONFIRMED-ERROR | `:131` `call_next: Callable[[], Awaitable[None]],` |
| 19 | samples/02-agents/context_providers/simple_context_provider.py:129 `agent.create_session()` | CONFIRMED-ERROR | `:123` `async with Agent(` and `:127` `) as agent:`, so the target is `BaseAgent.create_session` at `_agents.py:529` |
| 20 | samples/.../claw_step04_production_ready/hosted.py:182 `call_next()` | CONFIRMED-ERROR | `:157` `async def request_background_lifetime(context: AgentContext, call_next: Callable[[], Awaitable[None]])` |
| 21 | samples/02-agents/middleware/chat_middleware.py:145 `call_next()` | CONFIRMED-ERROR | `:110` `call_next: Callable[[], Awaitable[None]],` |
| 22 | samples/02-agents/middleware/runtime_context_delegation.py:89 `call_next()` | CONFIRMED-ERROR | `:69` `call_next: Callable[[], Awaitable[None]],` |
| 23 | samples/02-agents/providers/openai/client_with_code_interpreter_files.py:38 `temp_file.write(...)` | CONFIRMED-ERROR | `:37` `with tempfile.NamedTemporaryFile(mode="w", ...) as temp_file:` |
| 24 | samples/02-agents/vector_stores/azure_ai_search.py:83 `collection.search(` | CONFIRMED-ERROR | `:54` `collection = store.get_collection(Hotel, ...)` with `:20` `from agent_framework.azure import AzureAISearchStore`, so the target is the workspace `AzureAISearchCollection.search` |
| 25 | samples/04-hosting/.../responses/basic/client.py:24 `project.get_openai_client(` | CONFIRMED-ERROR | `:8` `from azure.ai.projects import AIProjectClient`; `:18` `AIProjectClient(` and `:22` `) as project,` |

**J1 error rate: 25/25 (100%).**

### J2: "fake recursion", where `self.<field>.m()` is linked to the calling method (25 sampled)

| # | call site | verdict | proof (the field's declared type, so not the caller) |
|---|---|---|---|
| 1 | packages/ag-ui/.../_approval_state.py:97 `self.lifecycle.register(` | CONFIRMED-ERROR | `:73` `self.lifecycle = ApprovalLifecycle(` |
| 2 | packages/ag-ui/.../_workflow.py:325 `self._storage.load(` | CONFIRMED-ERROR | `__init__(self, storage: CheckpointStorage, ...)` and `:297` `self._storage = storage`, so the target is the protocol `CheckpointStorage.load` (the caller is the wrapper `_OwnedWorkflowCheckpointStorage`) |
| 3 | packages/azure-ai-search/.../_context_provider.py:662 `self._index_client.close()` | CONFIRMED-ERROR | `:618` `self._index_client: SearchIndexClient \| None = None` |
| 4 | packages/azure-cosmos/.../_checkpoint_storage.py:456 `self._cosmos_client.close()` | CONFIRMED-ERROR | `:193` `self._cosmos_client: CosmosClient \| None = cosmos_client` |
| 5 | packages/azure-documentdb/.../_vector_store.py:1213 `self._client.database.list_collection_names()` | CONFIRMED-ERROR | `:1174` `self._client = _create_client(`; `_Client.__init__(..., database: _DatabaseType, ...)`; `:48` `_DatabaseType = AsyncDatabase[...]` (pymongo) |
| 6 | packages/core/agent_framework/_mcp.py:888 `self._client.call_tool(` | CONFIRMED-ERROR | `:874` `def __init__(self, client: Client, ...)` (`mcp.Client`) |
| 7 | packages/core/agent_framework/_mcp.py:967 `self._session.set_logging_level(` | CONFIRMED-ERROR | `__init__(self, session: ClientSession)` and `:935` `self._session = session` (`mcp.ClientSession`) |
| 8 | packages/core/agent_framework/_skills.py:4517 `self._inner_source.get_skills(` | CONFIRMED-ERROR | `def __init__(self, inner_source: SkillsSource)` and `:4217`, so the target is `SkillsSource.get_skills`. A wrapper only recurses if it wraps itself. |
| 9 | packages/core/.../_workflow_context.py:349 `self._runner_context.send_message(` | CONFIRMED-ERROR | `:270` `runner_context: RunnerContext,` and `:291` |
| 10 | packages/core/.../_workflow_executor.py:372 `self.workflow.to_dict()` | CONFIRMED-ERROR | `:296` `workflow: "Workflow",` and `:322` `self.workflow = workflow`, so the target is `Workflow.to_dict` |
| 11 | packages/core/agent_framework/security.py:4969 `self.label_tracker.get_variable_store()` | CONFIRMED-ERROR | `:4434` `self.label_tracker = LabelTrackingFunctionMiddleware(` |
| 12 | packages/declarative/.../_state.py:206 `self._custom.get(namespace, default)` | CONFIRMED-ERROR | `:133` `self._custom: dict[str, Any] = {}`, so the target is `dict.get`, not `WorkflowState.get` |
| 13 | packages/devui/.../_server.py:834 `self.deployment_manager.delete_deployment(` | CONFIRMED-ERROR | `:115` `self.deployment_manager = DeploymentManager()`, so the target is `_deployment.py:574`. joern linked the route closure at `_server.py:830` |
| 14 | packages/foundry/.../_memory_provider.py:148 `self.project_client.__aexit__(` | CONFIRMED-ERROR | `:68` `project_client: AIProjectClient \| None = None,` and `:133` |
| 15 | packages/foundry_hosting/.../_workflows_shared.py:1066 `self.storage.save(` | CONFIRMED-ERROR | `:1057` `def __init__(self, storage: CheckpointStorage, ...)` and `:1058` `self.storage = storage` |
| 16 | packages/gemini/.../_embedding_client.py:207 `self._genai_client.close()` | CONFIRMED-ERROR | `:184` `self._genai_client, ... = create_genai_client(` (the Google GenAI client) |
| 17 | packages/hyperlight/.../_provider.py:98 `self._execute_code_tool.remove_tool(` | CONFIRMED-ERROR | `:66` `self._execute_code_tool = HyperlightExecuteCodeTool(` |
| 18 | packages/hyperlight/.../_provider.py:122 `self._execute_code_tool.add_allowed_domains(` | CONFIRMED-ERROR | `:66` (same as row 17) |
| 19 | packages/mistral/.../_http_client.py:16 `self.client.build_request(` | CONFIRMED-ERROR | `:11` `def __init__(self, client: httpx.AsyncClient)` |
| 20 | packages/monty/.../_provider.py:82 `self._execute_code_tool.get_tools()` | CONFIRMED-ERROR | `:62` `self._execute_code_tool = MontyExecuteCodeTool(` |
| 21 | packages/monty/.../_provider.py:106 `self._execute_code_tool.clear_file_mounts()` | CONFIRMED-ERROR | `:62` (same as row 20) |
| 22 | packages/orchestrations/.../_magentic.py:322 `self.is_in_loop.to_dict()` | CONFIRMED-ERROR | `:314` `is_in_loop: MagenticProgressLedgerItem` |
| 23 | packages/postgres/.../_vector_store.py:945 `self._client.close()` | CONFIRMED-ERROR | `:891` `self._client = _create_client(`; `_create_client(...) -> _Client` |
| 24 | packages/tools/.../shell/_docker.py:380 `self._session.start()` | CONFIRMED-ERROR | `:356` `self._session: ShellSession \| None = None` |
| 25 | packages/tools/.../shell/_tool.py:311 `self._session.run(` | CONFIRMED-ERROR | `:226` `self._session: ShellSession \| None = None` |

**J2 error rate: 25/25 (100%).** Pattern: joern resolves `self.X.m()` as if the receiver were `self` whenever the caller is itself named `m`.

### J4: joern "unreachable" statements (20 sampled)

| # | location | verdict | proof (why it is reachable) |
|---|---|---|---|
| 1 | packages/ag-ui/.../_a2ui/_agent.py:1092 `history = [` | CONFIRMED-ERROR | the first statement of the `else:` branch at `:1090` |
| 2 | packages/ag-ui/.../_agent_run.py:3535 `await snapshot_session.clear_interrupts(...)` | CONFIRMED-ERROR | follows `:3528` `yield RunStartedEvent(...)` in the `if only_cancelled_resume:` block, with no return in between |
| 3 | packages/ag-ui/.../_agent_run.py:4212 `yield ToolCallEndEvent(...)` | CONFIRMED-ERROR | follows `:4211` `yield ToolCallArgsEvent(...)` |
| 4 | packages/ag-ui/.../_session_ownership.py:119 `nested = _workflow_behind(executor.agent)` | CONFIRMED-ERROR | follows `:118` `yield executor` |
| 5 | packages/ag-ui/.../_workflow_run.py:1289 `yield _build_run_finished_event(` | CONFIRMED-ERROR | runs after the `for` loop that ends at `:1288`. The loop's `continue` (`:1280`) skips one iteration only |
| 6 | packages/ag-ui/agent_framework_ag_ui_examples/agents/task_steps_agent.py:250 `logger.info(...)` | CONFIRMED-ERROR | sequential after the `messages.append(...)` call that ends at `:247` |
| 7 | packages/core/agent_framework/_agent_hooks.py:1301 `gate_handle.drop()` | CONFIRMED-ERROR | the first statement of `except MiddlewareFailure as failure:` (`:1296`), which guards a `try` containing `yield` |
| 8 | packages/core/agent_framework/_tools.py:1515 `parsed = result_adapter.postprocess(...)` | CONFIRMED-ERROR | the body of the `if (...)` at `:1508` |
| 9 | packages/core/agent_framework/_workflows/_checkpoint.py:677 `time.sleep(...)` | CONFIRMED-ERROR | inside `except PermissionError:` (`:674`), reached whenever `attempt != 4` (`:675`) |
| 10 | packages/core/agent_framework/_workflows/_runner.py:168 `committed = True` | CONFIRMED-ERROR | follows `:167` `self._state.commit()` |
| 11 | packages/core/agent_framework/_workflows/_workflow.py:694 `yield failed_event` | CONFIRMED-ERROR | follows the `with _framework_event_origin():` block at `:692-693` |
| 12 | packages/devui/agent_framework_devui/_server.py:415 `await self._cleanup_entities()` | CONFIRMED-ERROR | inside `finally:` (`:409`) after `try: yield` (`:407-408`). A `finally` block always runs |
| 13 | packages/foundry_hosting/.../_responses_agent.py:1506 `agent = await resolve_agent(...)` | CONFIRMED-ERROR | the `else:` branch at `:1503`, after the conditional `raise` at `:1505` |
| 14 | packages/foundry_hosting/.../_responses_shared.py:1280 `yield self._mcp_builder.emit_completed()` | CONFIRMED-ERROR | follows `:1279` `yield ...emit_arguments_done(...)` |
| 15 | packages/foundry_hosting/.../_responses_shared.py:1814 `self._message_text_annotations.clear()` | CONFIRMED-ERROR | follows `:1813` `self._message_item = None`. The `raise` statements at `:1807` and `:1810` are conditional |
| 16 | packages/foundry_hosting/.../_responses_workflow.py:561 `elif isinstance(data, list) ...` | CONFIRMED-ERROR | an ordinary `elif` after `:557` `if` and `:559` `elif` |
| 17 | packages/hosting-responses/.../_parsing.py:1653 `"error": {` | CONFIRMED-ERROR | a key inside a dict literal that starts before `:1645`, so it is not even a statement |
| 18 | packages/hosting-responses/.../_parsing.py:1637 `for stream_event in close_message("incomplete"):` | CONFIRMED-ERROR | inside `except Exception as exc:` (`:1635`) after `:1636` `_log_stream_failure(...)` |
| 19 | packages/monty/agent_framework_monty/_mount_gate.py:89 `last = entry.calls == 0` | CONFIRMED-ERROR | inside `finally:` (`:84`) after `try: yield` (`:82-83`) |
| 20 | samples/04-hosting/af-hosting/local_telegram/app.py:279 `await bot.session.close()` | CONFIRMED-ERROR | follows `:276` `yield` in an `asynccontextmanager` lifespan, so it runs at shutdown |

**J4 error rate: 20/20 (100%).** Pattern: joern's control-flow graph treats code after `yield`, inside `except`/`finally`, and after a `with` block as dead.

## Summary

| part | set | checked | joern errors | not errors | error rate |
|---|---|---|---|---|---|
| A | joern-ws-only (WRONG/PARTIAL only) | 7 | 6 WRONG + 1 PARTIAL | 0 | n/a; 7 of 25 sampled, 28% |
| A | both-ws-different | 7 | 7 WRONG (cpg right in all 7) | 0 | 100% of 7 |
| A | joern-external | 3 (+6 MISFILED) | 3 WRONG | 0 | 3 of 25 wrong (12%); 9 of 25 (36%) counting MISFILED |
| B | J1 links into tests/ | 25 of 403 | 25 | 0 | 100% |
| B | J2 fake recursion | 25 of 159 | 25 | 0 | 100% |
| B | J4 unreachable | 20 of 697 | 20 | 0 | 100% |

Across Part B, 70 of 70 sampled rows are real joern errors, so the populations in EVIDENCE-ALL.md (403, 159 and 697 rows) can be taken at face value.
