# Graded: cfg-fill diff samples (exp-cfg-fill.json vs cpg-bp.json)

Source tree: microsoft/agent-framework checkout at `/Users/brianhenson/.claude/jobs/0fca5292/tmp/af-py`. Input: `cfg-fill-diff-samples.md`.
`C` = `packages/core/agent_framework`. Grades: CORRECT, CD (correct-declared), PARTIAL, WRONG, UNKNOWABLE.
Every receiver type and import below was read from the source; line numbers are 1-based.

## gained (25)

1. `_mcp.py:2967` `self.load_tools()`: **CD**. Enclosing class `C/_mcp.py:1421 class MCPTool:`; target `MCPTool.load_tools` at `:3627`. Subclass `C/_mcp.py:4576 class MCPStreamableHTTPTool(MCPTool):` overrides it at `:5223 async def load_tools(self) -> None:`, so runtime may dispatch there.
2. `_context_provider.py:701` `context.extend_messages`: **CORRECT**. Method param `context: SessionContext,` (enclosing `_resolve_pending_analysis`, ~line 630); `C/_sessions.py:524 class SessionContext:` / `:591 def extend_messages(`.
3. `redis_history_provider.py:232` `agent.create_session()`: **CORRECT**. `:225 agent = Agent(`, import `:7 from agent_framework import Agent, AgentSession`. `Agent` (`C/_agents.py:2157`) and `RawAgent` (`:904`) do not define `create_session`; `C/_agents.py:529` (in `class BaseAgent` at :435) does.
4. `sub_workflow_request_interception.py:231` `request.create_response(is_valid)`: **CORRECT**. `:218 self, request: SubWorkflowRequestMessage, ...`; `C/_workflows/_workflow_executor.py:122 class SubWorkflowRequestMessage:` / `:137 def create_response`.
5. `workflow_spam/workflow.py:138` `super().__init__(id=id)`: **CORRECT**. `:133 class SpamDetector(Executor):`; `C/_workflows/_executor.py:36 class Executor(...)` / `:179 def __init__(`.
6. `in_memory_search_tool.py:84` `VectorStoreField(...)`: **CORRECT**. Import `:15 VectorStoreField,` (from agent_framework); `C/_vectors.py:188 class VectorStoreField:`.
7. `agent_loop_middleware_report.py:108` `Agent(`: **CORRECT**. Import `:6 Agent,`; `C/_agents.py:2157 class Agent(`.
8. `agent_triggered_compaction.py:102` `AgentTriggeredCompactionStrategy(`: **CORRECT**. Import `:10`; `C/_compaction.py:1384 class AgentTriggeredCompactionStrategy:`.
9. `oracle_vectors.py:35` `VectorStoreField("vector", ...)`: **CORRECT**. `:10 from agent_framework import Filter, VectorStoreField, vectorstoremodel`; `C/_vectors.py:188`.
10. `openai/_chat_client.py:2529` `_is_mp3_media_type(...)`: **CORRECT**. `:127 from ._shared import (` ... `:131 _is_mp3_media_type,`; `packages/openai/agent_framework_openai/_shared.py:88 def _is_mp3_media_type(`.
11. `group_chat_request_info.py:117` `Agent(`: **CORRECT**. Import `:32 Agent,`; `C/_agents.py:2157`.
12. `redis/_history_provider.py:457` `message.to_dict()`: **CORRECT**. `def _serialize_json(message: Message)`; `:19 from agent_framework import Message`; `C/_types.py:2385 class Message(SerializationMixin):` has no `to_dict` override (no `def to_dict` between 2385 and next class 3090); `C/_serialization.py:270 class SerializationMixin:` / `:439 def to_dict(`.
13. `devui/_utils.py:635` `Message(`: **CORRECT**. `:14 from agent_framework import Message`; `C/_types.py:2385`.
14. `_functional.py:1573` `ctx._get_explicit_step_cache_key`: **CORRECT**. `ctx = _active_run_ctx.get()` (line 1557); `:85 _active_run_ctx: ContextVar[RunContext | None]`; `:617 class RunContext:` / `:1247 def _get_explicit_step_cache_key(`.
15. `built_in_chat_clients.py:66` `OpenAIChatCompletionClient()`: **CORRECT**. `:10 from agent_framework.openai import OpenAIChatClient, OpenAIChatCompletionClient` (re-export to `agent_framework_openai`, `__init__.py:38 "OpenAIChatCompletionClient": "._chat_completion_client"`); `_chat_completion_client.py:1439 class OpenAIChatCompletionClient(`.
16. `openai_client_with_function_tools.py:28` `@tool(...)`: **CORRECT**. `:8 from agent_framework import Agent, tool`; `C/_tools.py:1906 def tool(` (overloads 1906/1922, impl 1937).
17. `sub_workflow_basics.py:91` `@handler`: **CORRECT**. Import `:12 handler,`; `C/_workflows/_executor.py:571 def handler(`.
18. `_context_provider.py:351` `Message(`: **CORRECT**. Import `:26 Message,`; `C/_types.py:2385`.
19. `agents_with_declaration_only_tools.py:39` `FunctionTool(`: **CORRECT**. `:29 from agent_framework import Agent, Content, FunctionTool, WorkflowBuilder`; `C/_tools.py:694 class FunctionTool(SerializationMixin):`.
20. `multi_selection_edge_group.py:254` `add_edge`: **CORRECT**. Chained call: line 254 `WorkflowBuilder(start_executor=store_email)`, line 255 `.add_edge(store_email, email_analysis_agent)`; the call node starts at the receiver's line. `C/_workflows/_workflow_builder.py:227 def add_edge(`.
21. `workflow_evaluation/_tools.py:588` `@tool(...)`: **CORRECT**. `:7 from agent_framework import tool`; `C/_tools.py:1906`.
22. `intermediate_vs_terminal_outputs.py:107` `workflow.as_agent(...)`: **CORRECT**. `:76 workflow = (WorkflowBuilder(...)...build())`; `_workflow_builder.py:728 def build(self) -> Workflow:`; `C/_workflows/_workflow.py:248 class Workflow` / `:1573 def as_agent(`.
23. `azure_documentdb_vectors.py:41` `store.get_collection(...)`: **CORRECT**. `:40 async with AzureDocumentDBStore() as store:`; `:12 from agent_framework_azure_documentdb import AzureDocumentDBStore`; `_vector_store.py:1140 class AzureDocumentDBStore(BaseVectorStore):` / `:1184 def get_collection(`.
24. `redis_conversation.py:116` `agent.run(...)` (tool said ambiguous): **CORRECT**. `:74 agent = Agent(`, `:24 from agent_framework import Agent`; `Agent` defines its own `run` (`C/_agents.py:2223 def run(` implementation, calls `super().run`).
25. `monty_code_interpreter.py:50` `@tool(...)`: **CORRECT**. `:9 from agent_framework import Agent, tool`; `C/_tools.py:1906`.

## changed (25)

1. `ag_ui/_a2ui/_agent.py:797` `normalize_messages(messages)` nested in `_sanitize_unanswered_tool_calls(...)`. Before **WRONG** (outer call's target, `:342 def _sanitize_unanswered_tool_calls`). After **CORRECT**: `:51 from agent_framework import (` ... `:59 normalize_messages,`; `C/_types.py:2482 def normalize_messages(`.
2. `claw_step01_meet_your_claw.py:137` `agent.create_session()` nested in `run_agent_async(`. Before **WRONG** (outer call). After **CORRECT**: `:126 agent = create_harness_agent(`; `C/_harness/_agent.py:357 ) -> Agent[OptionsCoT]:`; `Agent` inherits `BaseAgent.create_session` (`C/_agents.py:529`).
3. `nvidia_embeddings.py:45` `client.get_embeddings(...)`. Before **PARTIAL**; after **CORRECT**. `:33 client = NvidiaEmbeddingClient(...)`; `_embedding_client.py:265 class NvidiaEmbeddingClient(EmbeddingTelemetryLayer[...], RawNvidiaEmbeddingClient[...], ...)`. The MRO puts the telemetry layer first: `C/observability.py:2339 async def get_embeddings(` runs, and reaches Raw (`_embedding_client.py:213`) only through `:2349 super_get_embeddings = super().get_embeddings`.
4. `a2a/_agent.py:1098` `AgentResponseUpdate(` nested in `_with_operation_state(`. Before **WRONG** (outer). After **CORRECT**: `:31 from agent_framework import (` `:33 AgentResponseUpdate,`; `C/_types.py:4020 class AgentResponseUpdate(SerializationMixin):`.
5. `_toolbox.py:833` `self._effective_headers(...)` nested in `self._ensure_session_identity(`. Before **WRONG** (outer, `:740 async def _ensure_session_identity`). After **CORRECT**: `:474 class FoundryToolbox(MCPStreamableHTTPTool):`, no override in `_toolbox.py`; `C/_mcp.py:5100 def _effective_headers(` inside `MCPStreamableHTTPTool` (4576–5453).
6. `agent_as_tool_vs_workflow_approval.py:180` `workflow.run(...)` nested in `collect_workflow_events(`. Before **WRONG** (outer). After **CORRECT**: `:158 workflow = (WorkflowBuilder(...)... .build())` → `Workflow`; `C/_workflows/_workflow.py:771/788/802 def run(`.
7. `session_serialization_benchmark.py:201` `_deserialize_state(...)` nested in `StructStatePayload(`. Before **WRONG** (outer, `:110 def __init__` of `:105 class StructStatePayload`). After **CORRECT**: `:49 from agent_framework._sessions import (` `:50 _deserialize_state,`; `C/_sessions.py:477 def _deserialize_state(`.
8. `_responses_workflow.py:447` `FinishReason(...)` nested in `AgentResponse(` in `_agent_response_updates(`. Before **WRONG** (outermost call). After **CORRECT**: `:26 FinishReason,` from agent_framework; `C/_types.py:2358 FinishReason = NewType("FinishReason", str)` (target is the NewType, which is what is called).
9. `ag_ui/_workflow.py:118` `Message(` nested in `agent_framework_messages_to_agui(`. Before **WRONG** (outer). After **CORRECT**: `:34 from agent_framework import CheckpointID, CheckpointStorage, Content, Message, ...`; `C/_types.py:2385`.
10. `handoff_with_code_interpreter_file.py:141` `workflow.run(...)` nested in `_drain(`. Before **WRONG** (outer). After **CORRECT**: `:124 workflow = (HandoffBuilder(...)...)`; `_handoff.py:1038 def build(self) -> Workflow:`; `Workflow.run` at `_workflow.py:771`.
11. `nvidia_embeddings.py:58` `client.get_embeddings(texts)`. Before **PARTIAL**; after **CORRECT**. Same proof as #3.
12. `_responses_workflow.py:444` `AgentResponse(` nested in `_agent_response_updates(`. Before **WRONG** (outer). After **CORRECT**: `:20 AgentResponse,`; `C/_types.py:3680 class AgentResponse(`.
13. `telegram/main.py:417` `TelegramOperation(...)` nested in `execute_telegram_operation(`. Before **WRONG** (outer). After **CORRECT**: `:29 from agent_framework_hosting_telegram import (` `:30 TelegramOperation,`; `__init__.py` `from ._rendering import (`; `_rendering.py:30 class TelegramOperation(TypedDict):`.
14. `_magentic.py:1060` `self._magentic_context.clone(deep=True)` nested in `self._manager.replan(`. Before **WRONG** (outer). After **CORRECT**: `:939 self._magentic_context: MagenticContext | None`; `:340 class MagenticContext(DictConvertible):` with no `clone` in `_magentic.py`; `C/_workflows/_model_utils.py:19 def clone(self, *, deep: bool = True) -> Self:`.
15. `ag_ui/_a2ui/_agent.py:528`: same as #1. Before **WRONG**, after **CORRECT**.
16. `telegram/main.py:229`: same as #13. Before **WRONG**, after **CORRECT**.
17. `cohere/_embedding_client.py:213` `api_key_secret.get_secret_value()` nested in `create_cohere_client(`. Before **WRONG** (outer). After **CORRECT**: `api_key_secret = settings.get("api_key")`; `:96 api_key: SecretString | None` in `CohereEmbeddingSettings`; `C/_settings.py:52 class SecretString:` / `:142 def get_secret_value(`.
18. `_sequential.py:250` `resolve_agent_id(p)` nested in `validate_request_info_filter(`. Before **WRONG** (outer). After **CORRECT**: `:24 from agent_framework._workflows._agent_utils import resolve_agent_id`; `_agent_utils.py:12 def resolve_agent_id(`.
19. `a2a/_agent.py:1134`: same as #4. Before **WRONG**, after **CORRECT**.
20. `_toolbox.py:842`: same as #5. Before **WRONG**, after **CORRECT**.
21. `agent_as_tool_vs_workflow_approval.py:166`: same as #6. Before **WRONG**, after **CORRECT**.
22. `jev_structured_output.py:85` `Message(` nested in `client.get_response(`. Before **WRONG** (outer). After **CORRECT**: `:7 from agent_framework import Agent, Message`; `C/_types.py:2385`.
23. `workflow_as_agent_reflection_pattern.py:211` `AzureCliCredential()` nested in `FoundryChatClient(` nested in `Reviewer(`. Before **WRONG** (outermost `Reviewer.__init__`, `:70`). After **WRONG** (the enclosing `FoundryChatClient.__init__`). The real callee is the external class from `:18 from azure.identity import AzureCliCredential`; no workspace edge should exist.
24. `workflow_as_agent_reflection_pattern.py:203`: same as #23 with `Worker` (`:124 def __init__`). Before **WRONG**, after **WRONG**.
25. `purview/_processor.py:139` `content.to_dict()` nested in `_serialize_for_evaluation(`. Before **WRONG** (outer). After **CORRECT**: `:110 def _map_content(content: Content)`; `:15 from agent_framework import Content, Message`; `C/_types.py:744 class Content:` / `:1869 def to_dict(`.

## lost (18)

All 18 are `dict.get` / `dict.pop` / `list.copy` calls nested in another call's arguments. Each "before" target is the outer call's target (the name doesn't match the callee), so each is **WRONG**. Losing them is a fix, not a regression. The receivers are builtin containers:

- 1, 12, 16 (postgres 481/478/477): `annotations = field.provider_annotations` (`postgres/_vector_store.py:473`); `C/_vectors.py:206 provider_annotations: dict[str, Any]`. Before `_validate_integer`: **WRONG**.
- 3, 8, 10, 11, 17 (documentdb 759/769/753/761/775): `annotations = field.provider_annotations` (`azure_documentdb/_vector_store.py:747`), dict. Before `_validate_integer`: **WRONG**.
- 14 (azure_ai_search 368): `field.provider_annotations.get(...)`, dict. Before `_validate_operation_options`: **WRONG**.
- 2 (gemini 538): `validated = await self._validate_options(options)` (`:525`); `C/_clients.py:373 async def _validate_options(...) -> dict[str, Any]`. Before `_process_generate_response`: **WRONG**.
- 13 (mistral 492): `validated = await self._validate_options(options)` (`:479`), dict. Before `_parse_response`: **WRONG**.
- 6 (ollama 421): `validated_options = await self._validate_options(options)` (`:407`), dict. Before `_parse_response_from_ollama`: **WRONG**.
- 4, 7 (workflows_shared 361/297): `client, _ = workflow._resolve_invocation_kwargs(...)` / `functions, _ = ...` (lines 285/288); `C/_workflows/_workflow.py:1195 ) -> tuple[dict[str, Any], set[str]]:`. Before nested `validate_values` (`:292`): **WRONG**.
- 5 (foundry/_agent.py 843): `self.default_options.get(...)` in `:670 class RawFoundryAgent`; `C/_agents.py:1086 self.default_options: dict[str, Any] = {`. Before `_merge_extra_body`: **WRONG**.
- 9 (_to_prompt_agent 104): `agent: Agent` (`:51`), `default_options` dict. Before `_convert_tools`: **WRONG**.
- 15 (_handoff 421): `:243 class HandoffAgentExecutor(AgentExecutor)`; `C/_workflows/_agent_executor.py:377 self._cache: list[Message] = []`. Before `_broadcast_messages`: **WRONG**.
- 18 (foundry/_agent.py 391): `run_options = await super()._prepare_options(...)` (`:374`), `-> dict[str, Any]` (`_agent.py:348`). Before `_merge_extra_body`: **WRONG**.

## Tallies

### gained, after target (n=25)
| CORRECT | CD | PARTIAL | WRONG | UNKNOWABLE |
|---|---|---|---|---|
| 24 | 1 | 0 | 0 | 0 |

### changed (n=25)
| target | CORRECT | CD | PARTIAL | WRONG | UNKNOWABLE |
|---|---|---|---|---|---|
| after | 23 | 0 | 0 | 2 | 0 |
| before | 0 | 0 | 2 | 23 | 0 |

### lost, before target (n=18)
| CORRECT | CD | PARTIAL | WRONG | UNKNOWABLE |
|---|---|---|---|---|
| 0 | 0 | 0 | 18 | 0 |

None of the 18 losses is a regression.

## Wrong-edge patterns

1. **Nested-call → outer target (baseline).** 23/25 "changed" befores and all 18 "lost" befores gave an argument-position call the target of the enclosing call (sometimes the outermost, e.g. `FinishReason` → `_agent_response_updates`, two levels up). The new run fixes this whenever the inner callee resolves to a workspace definition, and drops the edge when the inner callee is a builtin method (`dict.get`, `list.copy`, `dict.pop`).
2. **The bug survives for external callees (after).** `AzureCliCredential()` (from `azure.identity`) nested in `FoundryChatClient(...)` nested in `Worker(...)`/`Reviewer(...)`: after now points at the immediately enclosing call's target (`FoundryChatClient#__init__`) instead of the outermost one. It is still wrong; the edge should be absent or external. Expect this wherever a third-party constructor or function sits inside a workspace call's arguments.
3. **MRO with layered mixins (baseline PARTIAL).** On `NvidiaEmbeddingClient`, the baseline picked `RawNvidiaEmbeddingClient.get_embeddings`, but `EmbeddingTelemetryLayer` comes first in the bases, so its method runs. The new run gets it right.
4. **Declared-type only (gained #1).** `self.load_tools()` in `MCPTool` goes to the base method; `MCPStreamableHTTPTool` overrides it. This is statically right, but there is no override fan-out.
5. Edges labelled "ambiguous" (`Agent#run`, `Workflow#run`) all checked out as correct.

---

## Appendix: the samples as drawn


Counts: gained 7658, changed 68, lost 18. Seed 20261212. Lines are 1-based.

## gained (sample 25 of 7658)

1. `packages/core/agent_framework/_mcp.py:2967` callee `load_tools`
   - source: `await self.load_tools()`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_mcp.py`/MCPTool#load_tools(). (basedpyright, resolved)
2. `packages/azure-contentunderstanding/agent_framework_azure_contentunderstanding/_context_provider.py:701` callee `extend_messages`
   - source: `context.extend_messages(`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_sessions.py`/SessionContext#extend_messages(). (basedpyright, resolved)
3. `samples/02-agents/conversations/redis_history_provider.py:232` callee `create_session`
   - source: `session = agent.create_session()`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_agents.py`/BaseAgent#create_session(). (basedpyright, resolved)
4. `samples/03-workflows/composition/sub_workflow_request_interception.py:231` callee `create_response`
   - source: `await ctx.send_message(request.create_response(is_valid), target_id=request.executor_id)`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_workflows/_workflow_executor.py`/SubWorkflowRequestMessage#create_response(). (basedpyright, resolved)
5. `samples/02-agents/devui/workflow_spam/workflow.py:138` callee `__init__`
   - source: `super().__init__(id=id)`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_workflows/_executor.py`/Executor#__init__(). (basedpyright, resolved)
6. `samples/02-agents/vector_stores/in_memory_search_tool.py:84` callee `VectorStoreField`
   - source: `VectorStoreField("data", is_full_text_indexed=True),`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_vectors.py`/VectorStoreField# (basedpyright, resolved)
7. `samples/02-agents/middleware/agent_loop_middleware_report.py:108` callee `Agent`
   - source: `agent = Agent(`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_agents.py`/Agent# (basedpyright, resolved)
8. `samples/02-agents/compaction/agent_triggered_compaction.py:102` callee `AgentTriggeredCompactionStrategy`
   - source: `triggered_compaction = AgentTriggeredCompactionStrategy(`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_compaction.py`/AgentTriggeredCompactionStrategy# (basedpyright, resolved)
9. `packages/oracle/samples/oracle_vectors.py:35` callee `VectorStoreField`
   - source: `embedding: Annotated[list[float] | None, VectorStoreField("vector", dimensions=3)] = None`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_vectors.py`/VectorStoreField# (basedpyright, resolved)
10. `packages/openai/agent_framework_openai/_chat_client.py:2529` callee `_is_mp3_media_type`
   - source: `elif _is_mp3_media_type(content.media_type):`
   - before: none (unresolved: no-definition)
   - after: `packages/openai/agent_framework_openai/_shared.py`/_is_mp3_media_type(). (python-path, resolved)
11. `samples/03-workflows/human-in-the-loop/group_chat_request_info.py:117` callee `Agent`
   - source: `pragmatist = Agent(`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_agents.py`/Agent# (basedpyright, resolved)
12. `packages/redis/agent_framework_redis/_history_provider.py:457` callee `to_dict`
   - source: `return json.dumps(message.to_dict())`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_serialization.py`/SerializationMixin#to_dict(). (basedpyright, resolved)
13. `packages/devui/agent_framework_devui/_utils.py:635` callee `Message`
   - source: `return Message(role="user", contents=[input_data])`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_types.py`/Message# (basedpyright, resolved)
14. `packages/core/agent_framework/_workflows/_functional.py:1573` callee `_get_explicit_step_cache_key`
   - source: `cache_key = ctx._get_explicit_step_cache_key(self.name, self._wrapper_source_identity, identity)`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_workflows/_functional.py`/RunContext#_get_explicit_step_cache_key(). (basedpyright, resolved)
15. `samples/02-agents/chat_client/built_in_chat_clients.py:66` callee `OpenAIChatCompletionClient`
   - source: `return OpenAIChatCompletionClient()`
   - before: none (unresolved: no-definition)
   - after: `packages/openai/agent_framework_openai/_chat_completion_client.py`/OpenAIChatCompletionClient# (basedpyright, resolved)
16. `samples/02-agents/providers/azure/openai_client_with_function_tools.py:28` callee `tool`
   - source: `@tool(approval_mode="never_require")`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_tools.py`/tool(). (basedpyright, resolved)
17. `samples/03-workflows/composition/sub_workflow_basics.py:91` callee `handler`
   - source: `@handler`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_workflows/_executor.py`/handler(). (basedpyright, resolved)
18. `packages/azure-contentunderstanding/agent_framework_azure_contentunderstanding/_context_provider.py:351` callee `Message`
   - source: `Message(`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_types.py`/Message# (basedpyright, resolved)
19. `samples/03-workflows/human-in-the-loop/agents_with_declaration_only_tools.py:39` callee `FunctionTool`
   - source: `get_user_location = FunctionTool(`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_tools.py`/FunctionTool# (basedpyright, resolved)
20. `samples/03-workflows/control-flow/multi_selection_edge_group.py:254` callee `add_edge`
   - source: `WorkflowBuilder(start_executor=store_email)`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_workflows/_workflow_builder.py`/WorkflowBuilder#add_edge(). (basedpyright, resolved)
21. `samples/05-end-to-end/workflow_evaluation/_tools.py:588` callee `tool`
   - source: `@tool(name="check_hotel_availability", description="Check availability for hotel rooms.")`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_tools.py`/tool(). (basedpyright, resolved)
22. `samples/03-workflows/control-flow/intermediate_vs_terminal_outputs.py:107` callee `as_agent`
   - source: `agent = workflow.as_agent("planner-agent")`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_workflows/_workflow.py`/Workflow#as_agent(). (basedpyright, resolved)
23. `packages/azure-documentdb/samples/azure_documentdb_vectors.py:41` callee `get_collection`
   - source: `collection = store.get_collection(Note, collection_name=f"af_demo_{uuid4().hex}")`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py`/AzureDocumentDBStore#get_collection(). (basedpyright, resolved)
24. `samples/02-agents/context_providers/redis/redis_conversation.py:116` callee `run`
   - source: `result = await agent.run(query, session=session)`
   - before: none (unresolved: receiver-unknown)
   - after: `packages/core/agent_framework/_agents.py`/Agent#run(). (basedpyright, ambiguous)
25. `samples/02-agents/tools/monty_code_interpreter/monty_code_interpreter.py:50` callee `tool`
   - source: `@tool(approval_mode="never_require")`
   - before: none (unresolved: no-definition)
   - after: `packages/core/agent_framework/_tools.py`/tool(). (basedpyright, resolved)

## changed (sample 25 of 68)

1. `packages/ag-ui/agent_framework_ag_ui/_a2ui/_agent.py:797` callee `normalize_messages`
   - source: `history = _sanitize_unanswered_tool_calls(normalize_messages(messages))`
   - before: `packages/ag-ui/agent_framework_ag_ui/_a2ui/_agent.py`/_sanitize_unanswered_tool_calls(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/normalize_messages(). (basedpyright, resolved)
2. `samples/02-agents/harness/build_your_own_claw/claw_step01_meet_your_claw.py:137` callee `create_session`
   - source: `session=agent.create_session(),`
   - before: `samples/02-agents/harness/console/harness_console.py`/run_agent_async(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_agents.py`/BaseAgent#create_session(). (basedpyright, resolved)
3. `packages/nvidia/samples/nvidia_embeddings.py:45` callee `get_embeddings`
   - source: `result = await client.get_embeddings(["Hello, world!"])`
   - before: `packages/nvidia/agent_framework_nvidia/_embedding_client.py`/RawNvidiaEmbeddingClient#get_embeddings(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/observability.py`/EmbeddingTelemetryLayer#get_embeddings(). (basedpyright, resolved)
4. `packages/a2a/agent_framework_a2a/_agent.py:1098` callee `AgentResponseUpdate`
   - source: `AgentResponseUpdate(`
   - before: `packages/a2a/agent_framework_a2a/_agent.py`/_with_operation_state(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/AgentResponseUpdate# (basedpyright, resolved)
5. `packages/foundry_hosting/agent_framework_foundry_hosting/_toolbox.py:833` callee `_effective_headers`
   - source: `self._effective_headers(self._connection_kwargs or {}), self._connection_kwargs or {}`
   - before: `packages/foundry_hosting/agent_framework_foundry_hosting/_toolbox.py`/FoundryToolbox#_ensure_session_identity(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_mcp.py`/MCPStreamableHTTPTool#_effective_headers(). (basedpyright, resolved)
6. `samples/03-workflows/tool-approval/agent_as_tool_vs_workflow_approval.py:180` callee `run`
   - source: `requests = await collect_workflow_events(workflow.run(stream=True, responses=responses))`
   - before: `samples/03-workflows/tool-approval/agent_as_tool_vs_workflow_approval.py`/collect_workflow_events(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_workflows/_workflow.py`/Workflow#run(). (basedpyright, ambiguous)
7. `scripts/session_serialization_benchmark.py:201` callee `_deserialize_state`
   - source: `return StructStatePayload(_deserialize_state(dict(value)))`
   - before: `scripts/session_serialization_benchmark.py`/StructStatePayload#__init__(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_sessions.py`/_deserialize_state(). (python-path, resolved)
8. `packages/foundry_hosting/agent_framework_foundry_hosting/_responses_workflow.py:447` callee `FinishReason`
   - source: `finish_reason=FinishReason(data.finish_reason) if data.finish_reason is not None else None,`
   - before: `packages/foundry_hosting/agent_framework_foundry_hosting/_responses_shared.py`/_agent_response_updates(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/FinishReason. (basedpyright, resolved)
9. `packages/ag-ui/agent_framework_ag_ui/_workflow.py:118` callee `Message`
   - source: `agent_framework_messages_to_agui([Message(role="user", contents=contents)])`
   - before: `packages/ag-ui/agent_framework_ag_ui/_message_adapters.py`/agent_framework_messages_to_agui(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/Message# (basedpyright, resolved)
10. `samples/03-workflows/orchestrations/handoff_with_code_interpreter_file.py:141` callee `run`
   - source: `events = await _drain(workflow.run(user_inputs[0], stream=True))`
   - before: `samples/03-workflows/orchestrations/handoff_with_code_interpreter_file.py`/_drain(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_workflows/_workflow.py`/Workflow#run(). (basedpyright, ambiguous)
11. `packages/nvidia/samples/nvidia_embeddings.py:58` callee `get_embeddings`
   - source: `result = await client.get_embeddings(texts)`
   - before: `packages/nvidia/agent_framework_nvidia/_embedding_client.py`/RawNvidiaEmbeddingClient#get_embeddings(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/observability.py`/EmbeddingTelemetryLayer#get_embeddings(). (basedpyright, resolved)
12. `packages/foundry_hosting/agent_framework_foundry_hosting/_responses_workflow.py:444` callee `AgentResponse`
   - source: `AgentResponse(`
   - before: `packages/foundry_hosting/agent_framework_foundry_hosting/_responses_shared.py`/_agent_response_updates(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/AgentResponse# (basedpyright, resolved)
13. `samples/04-hosting/foundry-hosted-agents/invocations/telegram/main.py:417` callee `TelegramOperation`
   - source: `TelegramOperation(method="sendMessage", payload={"chat_id": chat_id, "text": PLACEHOLDER_TEXT}),`
   - before: `samples/04-hosting/foundry-hosted-agents/invocations/telegram/main.py`/execute_telegram_operation(). (basedpyright, resolved)
   - after: `packages/hosting-telegram/agent_framework_hosting_telegram/_rendering.py`/TelegramOperation# (python-path, resolved)
14. `packages/orchestrations/agent_framework_orchestrations/_magentic.py:1060` callee `clone`
   - source: `self._task_ledger = await self._manager.replan(self._magentic_context.clone(deep=True))`
   - before: `packages/orchestrations/agent_framework_orchestrations/_magentic.py`/MagenticManagerBase#replan(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_workflows/_model_utils.py`/DictConvertible#clone(). (basedpyright, resolved)
15. `packages/ag-ui/agent_framework_ag_ui/_a2ui/_agent.py:528` callee `normalize_messages`
   - source: `normalized = _sanitize_unanswered_tool_calls(normalize_messages(messages))`
   - before: `packages/ag-ui/agent_framework_ag_ui/_a2ui/_agent.py`/_sanitize_unanswered_tool_calls(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/normalize_messages(). (basedpyright, resolved)
16. `samples/04-hosting/foundry-hosted-agents/invocations/telegram/main.py:229` callee `TelegramOperation`
   - source: `TelegramOperation(method="getFile", payload={"file_id": file_id}),`
   - before: `samples/04-hosting/foundry-hosted-agents/invocations/telegram/main.py`/execute_telegram_operation(). (basedpyright, resolved)
   - after: `packages/hosting-telegram/agent_framework_hosting_telegram/_rendering.py`/TelegramOperation# (python-path, resolved)
17. `packages/cohere/agent_framework_cohere/_embedding_client.py:213` callee `get_secret_value`
   - source: `api_key=api_key_secret.get_secret_value(),  # type: ignore[union-attr]`
   - before: `packages/cohere/agent_framework_cohere/_embedding_client.py`/create_cohere_client(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_settings.py`/SecretString#get_secret_value(). (basedpyright, resolved)
18. `packages/orchestrations/agent_framework_orchestrations/_sequential.py:250` callee `resolve_agent_id`
   - source: `[resolve_agent_id(p) for p in participants if not isinstance(p, Executor)],`
   - before: `packages/orchestrations/agent_framework_orchestrations/_orchestration_request_info.py`/validate_request_info_filter(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_workflows/_agent_utils.py`/resolve_agent_id(). (python-path, resolved)
19. `packages/a2a/agent_framework_a2a/_agent.py:1134` callee `AgentResponseUpdate`
   - source: `AgentResponseUpdate(`
   - before: `packages/a2a/agent_framework_a2a/_agent.py`/_with_operation_state(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/AgentResponseUpdate# (basedpyright, resolved)
20. `packages/foundry_hosting/agent_framework_foundry_hosting/_toolbox.py:842` callee `_effective_headers`
   - source: `self._effective_headers(self._connection_kwargs or {}), self._connection_kwargs or {}`
   - before: `packages/foundry_hosting/agent_framework_foundry_hosting/_toolbox.py`/FoundryToolbox#_ensure_session_identity(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_mcp.py`/MCPStreamableHTTPTool#_effective_headers(). (basedpyright, resolved)
21. `samples/03-workflows/tool-approval/agent_as_tool_vs_workflow_approval.py:166` callee `run`
   - source: `requests = await collect_workflow_events(workflow.run("Reserve 20 keyboards.", stream=True))`
   - before: `samples/03-workflows/tool-approval/agent_as_tool_vs_workflow_approval.py`/collect_workflow_events(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_workflows/_workflow.py`/Workflow#run(). (basedpyright, ambiguous)
22. `packages/typesafe/samples/jev_structured_output.py:85` callee `Message`
   - source: `[Message(role="user", contents=[direct_ticket])],`
   - before: `packages/typesafe/agent_framework_typesafe/_chat_client.py`/TypeSafeChatClient#get_response(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/Message# (basedpyright, resolved)
23. `samples/03-workflows/agents/workflow_as_agent_reflection_pattern.py:211` callee `AzureCliCredential`
   - source: `credential=AzureCliCredential(),`
   - before: `samples/03-workflows/agents/workflow_as_agent_reflection_pattern.py`/Reviewer#__init__(). (basedpyright, resolved)
   - after: `packages/foundry/agent_framework_foundry/_chat_client.py`/FoundryChatClient#__init__(). (basedpyright, resolved)
24. `samples/03-workflows/agents/workflow_as_agent_reflection_pattern.py:203` callee `AzureCliCredential`
   - source: `credential=AzureCliCredential(),`
   - before: `samples/03-workflows/agents/workflow_as_agent_reflection_pattern.py`/Worker#__init__(). (basedpyright, resolved)
   - after: `packages/foundry/agent_framework_foundry/_chat_client.py`/FoundryChatClient#__init__(). (basedpyright, resolved)
25. `packages/purview/agent_framework_purview/_processor.py:139` callee `to_dict`
   - source: `return PurviewTextContent(data=_serialize_for_evaluation(content.to_dict()))`
   - before: `packages/purview/agent_framework_purview/_processor.py`/_serialize_for_evaluation(). (basedpyright, resolved)
   - after: `packages/core/agent_framework/_types.py`/Content#to_dict(). (basedpyright, resolved)

## lost (sample 18 of 18)

1. `packages/postgres/agent_framework_postgres/_vector_store.py:481` callee `get`
   - source: `_validate_integer(annotations.get("postgres.lists", 100), "postgres.lists", 1, 32768)`
   - before: `packages/postgres/agent_framework_postgres/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
2. `packages/gemini/agent_framework_gemini/_chat_client.py:538` callee `get`
   - source: `return self._process_generate_response(raw, model=model, response_format=validated.get("response_format"))`
   - before: `packages/gemini/agent_framework_gemini/_chat_client.py`/RawGeminiChatClient#_process_generate_response(). (basedpyright, resolved)
   - after: none
3. `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py:759` callee `get`
   - source: `m = _validate_integer(annotations.get("azure_documentdb.m", 16), "azure_documentdb.m", 2, 100)`
   - before: `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
4. `packages/foundry_hosting/agent_framework_foundry_hosting/_workflows_shared.py:361` callee `get`
   - source: `global_functions = validate_values(functions.get("global_kwargs", {}))`
   - before: `packages/foundry_hosting/agent_framework_foundry_hosting/_workflows_shared.py`/prepare_workflow_kwargs().validate_values(). (basedpyright, resolved)
   - after: none
5. `packages/foundry/agent_framework_foundry/_agent.py:843` callee `get`
   - source: `extra_body = _merge_extra_body(self.default_options.get("extra_body"))`
   - before: `packages/foundry/agent_framework_foundry/_agent.py`/_merge_extra_body(). (basedpyright, resolved)
   - after: none
6. `packages/ollama/agent_framework_ollama/_chat_client.py:421` callee `get`
   - source: `response_format=validated_options.get("response_format"),`
   - before: `packages/ollama/agent_framework_ollama/_chat_client.py`/OllamaChatClient#_parse_response_from_ollama(). (basedpyright, resolved)
   - after: none
7. `packages/foundry_hosting/agent_framework_foundry_hosting/_workflows_shared.py:297` callee `get`
   - source: `global_client = validate_values(client.get("global_kwargs", {}))`
   - before: `packages/foundry_hosting/agent_framework_foundry_hosting/_workflows_shared.py`/prepare_workflow_kwargs().validate_values(). (basedpyright, resolved)
   - after: none
8. `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py:769` callee `get`
   - source: `annotations.get("azure_documentdb.max_degree", 32),`
   - before: `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
9. `packages/foundry/agent_framework_foundry/_to_prompt_agent.py:104` callee `get`
   - source: `agent.default_options.get("tools", []),`
   - before: `packages/foundry/agent_framework_foundry/_to_prompt_agent.py`/_convert_tools(). (basedpyright, resolved)
   - after: none
10. `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py:753` callee `get`
   - source: `annotations.get("azure_documentdb.num_lists", 1),`
   - before: `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
11. `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py:761` callee `get`
   - source: `annotations.get("azure_documentdb.ef_construction", 64),`
   - before: `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
12. `packages/postgres/agent_framework_postgres/_vector_store.py:478` callee `get`
   - source: `_validate_integer(annotations.get("postgres.ef_construction", 64), "postgres.ef_construction", 2 * m, 1000)`
   - before: `packages/postgres/agent_framework_postgres/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
13. `packages/mistral/agent_framework_mistral/_chat_client.py:492` callee `get`
   - source: `return self._parse_response(response, response_format=validated.get("response_format"))`
   - before: `packages/mistral/agent_framework_mistral/_chat_client.py`/RawMistralChatClient#_parse_response(). (basedpyright, resolved)
   - after: none
14. `packages/azure-ai-search/agent_framework_azure_ai_search/_vector_store.py:368` callee `get`
   - source: `field.provider_annotations.get("azure_ai_search"), _FIELD_OPTIONS | _PREVIEW_FIELD_OPTIONS`
   - before: `packages/azure-ai-search/agent_framework_azure_ai_search/_vector_store.py`/_validate_operation_options(). (basedpyright, resolved)
   - after: none
15. `packages/orchestrations/agent_framework_orchestrations/_handoff.py:421` callee `copy`
   - source: `await self._broadcast_messages(self._cache.copy(), ctx)`
   - before: `packages/orchestrations/agent_framework_orchestrations/_handoff.py`/HandoffAgentExecutor#_broadcast_messages(). (basedpyright, resolved)
   - after: none
16. `packages/postgres/agent_framework_postgres/_vector_store.py:477` callee `get`
   - source: `m = _validate_integer(annotations.get("postgres.m", 16), "postgres.m", 2, 100)`
   - before: `packages/postgres/agent_framework_postgres/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
17. `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py:775` callee `get`
   - source: `annotations.get("azure_documentdb.l_build", 50),`
   - before: `packages/azure-documentdb/agent_framework_azure_documentdb/_vector_store.py`/_validate_integer(). (basedpyright, resolved)
   - after: none
18. `packages/foundry/agent_framework_foundry/_agent.py:391` callee `pop`
   - source: `extra_body = _merge_extra_body(run_options.pop("extra_body", None))`
   - before: `packages/foundry/agent_framework_foundry/_agent.py`/_merge_extra_body(). (basedpyright, resolved)
   - after: none
