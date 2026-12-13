# Evidence: cpg (basedpyright) vs Joern, adjudicated against source

Source: `agent-framework/python` at `b9385bb77`. All paths are relative to `python/`; line text is verbatim from the source (leading whitespace stripped).
Grades: CORRECT, CORRECT-DECLARED (CD: statically right target on a Protocol/ABC/callable field; runtime dispatch may go elsewhere), PARTIAL, WRONG, UNKNOWABLE.
cpg targets are `path :: name`. Where a file has several defs of that name (`__init__`), the def line given below for cpg is the one the type rules select. The output cannot show which line cpg actually picked; those cases are marked "(name-only)".

## Part A: every WRONG / CORRECT-DECLARED entry from the two samples

### both-ws-different #1, #16 (cpg CD, joern WRONG): `add_event` via `self._runner_context`
- call: `_workflows/_workflow_context.py:402` `await self._runner_context.add_event(event)`; #16 is `:391` `await self._runner_context.add_event(WorkflowEvent.warning(warning_msg))`
- cpg: `_workflows/_runner_context.py:131` (RunnerContext.add_event) is CD
- joern: `_workflows/_workflow_context.py:383` `async def add_event(self, event: WorkflowEvent[Any]) -> None:`. This is the calling method itself (fake recursion).
- correct: declared `_runner_context.py:131` `async def add_event(self, event: WorkflowEvent) -> None:`; runtime impl e.g. `_runner_context.py:383` (InProcRunnerContext)
- proof: `_workflow_context.py:270` `runner_context: RunnerContext,` · `:291` `self._runner_context = runner_context` · `_runner_context.py:100` `class RunnerContext(Protocol):`

### both-ws-different #5 (cpg CD, joern WRONG): `build_checkpoint` via `self._ctx`
- call: `_workflows/_runner.py:357` `return await self._ctx.build_checkpoint(`
- cpg: `_runner_context.py:217` (Protocol method) is CD
- joern: `_runner.py:349` `async def build_checkpoint(self) -> WorkflowCheckpoint:`. This is the calling method itself.
- correct: `_runner_context.py:217` `async def build_checkpoint(` (declared)
- proof: `_runner.py:52` `ctx: RunnerContext,` · `_runner.py:75` `self._ctx = ctx` · `_runner_context.py:100` `class RunnerContext(Protocol):`

### both-ws-different #6 (cpg CD, joern WRONG): `is_streaming`
- call: `_workflow_context.py:490` `return self._runner_context.is_streaming()`
- cpg: `_runner_context.py:197` `def is_streaming(self) -> bool:` is CD
- joern: `_workflow_context.py:484` `def is_streaming(self) -> bool:`. This is the calling method itself.
- proof: same as #1

### both-ws-different #2 (cpg WRONG, joern WRONG): `get` on `self.default_options`
- call: `packages/foundry/agent_framework_foundry/_agent.py:843` `extra_body = _merge_extra_body(self.default_options.get("extra_body"))` (the `get` call begins at col 43, 0-based)
- cpg: `_agent.py:122` `def _merge_extra_body(...)`. This is the **enclosing call**: `.get(...)` is its only argument (C1 bug).
- joern: `packages/ag-ui/agent_framework_ag_ui/_approval_lifecycle.py:408` `def get(self, identity: ApprovalOccurrenceIdentity) -> ApprovalOccurrence:`, linked by name only (+9 candidates)
- correct: `dict.get` (builtin, external)
- proof: `packages/core/agent_framework/_agents.py:1086` `self.default_options: dict[str, Any] = {`

### both-ws-different #12 (joern WRONG): `super().__init__` in LabeledMessage
- call: `packages/core/agent_framework/security.py:959` `super().__init__(role=role, contents=contents)`
- cpg: `_types.py :: __init__` is CORRECT (name-only)
- joern: `security.py:833` (`VariableReferenceContent.__init__`), an unrelated class whose header is at `security.py:812` `class VariableReferenceContent:`
- correct: `packages/core/agent_framework/_types.py:2433` `def __init__(` (Message)
- proof: `security.py:895` `class LabeledMessage(Message):` · `_types.py:2385` `class Message(SerializationMixin):`

### both-ws-different #15 (joern WRONG): `get_tools`
- call: `packages/hyperlight/agent_framework_hyperlight/_provider.py:94` `return self._execute_code_tool.get_tools()`
- cpg: `_execute_code_tool.py:1821` `def get_tools(self) -> list[FunctionTool]:` is CORRECT
- joern: `_provider.py:92` `def get_tools(self) -> list[FunctionTool]:`. This is the calling method itself.
- proof: `_provider.py:66` `self._execute_code_tool = HyperlightExecuteCodeTool(`

### both-ws-different #17, #19 (joern WRONG): `close` on `self._session`
- call: `packages/tools/agent_framework_tools/shell/_docker.py:406` `await self._session.close()`; #19 is `shell/_tool.py:262` `await self._session.close()`
- cpg: `shell/_session.py:206` `async def close(self) -> None:` is CORRECT
- joern: `_docker.py:399` / `_tool.py:257` `async def close(self) -> None:`. This is the calling method itself.
- proof: `_docker.py:356` / `_tool.py:226` `self._session: ShellSession | None = None` · `_session.py:115` `class ShellSession:`

### both-ws-different #18 (cpg WRONG, joern CORRECT): `_effective_headers`
- call: `packages/foundry_hosting/agent_framework_foundry_hosting/_toolbox.py:833` `self._effective_headers(self._connection_kwargs or {}), self._connection_kwargs or {}` (call at col 20)
- cpg: `_toolbox.py:740` `async def _ensure_session_identity(...)`. This is the **enclosing call**, opened at `:832` `await self._ensure_session_identity(`; the inner call is its first argument (C1 bug).
- joern: `packages/core/agent_framework/_mcp.py:5100` `def _effective_headers(self, kwargs: Mapping[str, Any]) -> dict[str, str]:` is CORRECT
- proof: `_toolbox.py:474` `class FoundryToolbox(MCPStreamableHTTPTool):` (no override in `_toolbox.py`) · `_mcp.py:4576` `class MCPStreamableHTTPTool(MCPTool):`

### both-ws-different #21 (joern WRONG): `configure_otel_providers`
- call: `packages/lab/gaia/agent_framework_lab_gaia/gaia.py:109` `configure_otel_providers(`
- cpg: `packages/core/agent_framework/observability.py:1659` `def configure_otel_providers(` is CORRECT
- joern: `gaia.py:84` `def configure_otel_providers(self) -> None:`, the enclosing class's method. A bare name never binds to a method.
- proof: `gaia.py:101` `from agent_framework.observability import configure_otel_providers` (local import shadows)

### both-ws-different #22 (cpg CD, joern WRONG): `save` on `self._store`
- call: `packages/ag-ui/agent_framework_ag_ui/_snapshot_session.py:184` `await self._store.save(`
- cpg: `_snapshots.py:93` `async def save(` (Protocol) is CD; the runtime impl can be `_snapshots.py:154` `class InMemoryAGUIThreadSnapshotStore:`
- joern: `_snapshot_session.py:167` `async def save(`. This is the calling method itself.
- proof: `_snapshot_session.py:60` `store: AGUIThreadSnapshotStore | None,` · `:65` `self._store = store` · `_snapshots.py:90` `class AGUIThreadSnapshotStore(Protocol):`

### ours-ws-only #4 (cpg CD, joern WRONG/unresolved): `try_handle`
- call: `samples/02-agents/harness/console/app.py:313` `if await handler.try_handle(text, session, self._ux_driver):`
- cpg: `commands/base.py:42` `async def try_handle(` (ABC) is CD
- joern: unresolved `<unknownFullName>`
- proof: `app.py:154` `command_handlers: list[CommandHandler] | None = None,` · `app.py:187` `self._command_handlers = command_handlers` · `commands/base.py:22` `class CommandHandler(ABC):`

### ours-ws-only #12 (joern WRONG/unresolved): `convert_event`
- call: `packages/devui/agent_framework_devui/_executor.py:200` `openai_events = await self.message_mapper.convert_event(raw_event, request)`
- cpg and correct: `_mapper.py:216` `async def convert_event(self, raw_event: Any, request: AgentFrameworkRequest) -> Sequence[Any]:`
- proof: `_executor.py:51` `message_mapper: MessageMapper,` · `:62` `self.message_mapper = message_mapper` · `_mapper.py:184` `class MessageMapper:`

### ours-ws-only #14 (joern WRONG): `initialize`
- call: `packages/declarative/agent_framework_declarative/_workflows/_declarative_base.py:1117` `state.initialize(trigger)  # type: ignore`
- cpg and correct: `_declarative_base.py:323` `def initialize(self, inputs: Mapping[str, Any] | None = None) -> None:`
- joern: external `State.initialize`, the type of `ctx.state`, not of `state`
- proof: `:1113` `state = self._get_state(ctx.state)` · `:1073` `def _get_state(self, state: State) -> DeclarativeWorkflowState:` · `:292` `class DeclarativeWorkflowState:`

### ours-ws-only #18 (joern WRONG/unresolved): `_with_terminal_result_gate`
- call: `packages/core/agent_framework/_middleware.py:1495` `context.result._with_terminal_result_gate(gate)  # pyright: ignore[reportPrivateUsage]`
- cpg and correct: `_types.py:5199` `def _with_terminal_result_gate(`
- proof: `_middleware.py:1475` `if context.result and isinstance(context.result, ResponseStream):` · `_types.py:4252` `class ResponseStream(AsyncIterable[UpdateT], Generic[UpdateT, FinalT]):`

### ours-ws-only #21 (joern WRONG/unresolved): `list_entities`
- call: `packages/devui/agent_framework_devui/_server.py:553` `entities = executor.entity_discovery.list_entities()`
- cpg and correct: `_discovery.py:233` `def list_entities(self) -> list[EntityInfo]:`
- proof: `_server.py:551` `executor = await self._ensure_executor()` · `_server.py:248` `async def _ensure_executor(self) -> AgentFrameworkExecutor:` · `_executor.py:50` `entity_discovery: EntityDiscovery,` · `_executor.py:61` `self.entity_discovery = entity_discovery` · `_discovery.py:36` `class EntityDiscovery:`

### ours-ws-only #25 (joern WRONG): `add`
- call: `packages/foundry_hosting/agent_framework_foundry_hosting/_invocations_agent.py:636` `requests.add(`
- cpg and correct: `_invocations_agent.py:117` `def add(self, contents: Iterable[Content]) -> None:`
- joern: external `typing.Sequence.add` (does not exist)
- proof: `:635` `requests = _TurnRequests()` · `:108` `class _TurnRequests:`

## Part B1: C1 "inner call given its enclosing call's target" (159 rows; every 6th row, 25 sampled)

Categories for the inner call's real target: (a) external/stdlib, (b) inherited from a workspace base class, (c) a workspace symbol imported through a re-export (`__init__`), (d) other.

| # | call site | inner call | cpg gave (outer) | verdict | real target | cat |
|---|---|---|---|---|---|---|
| 1 | a2a/_agent.py:1117 | AgentResponseUpdate( | _with_operation_state | BUG | `core/_types.py:4020` `class AgentResponseUpdate(SerializationMixin):` via `from agent_framework import (` (a2a/_agent.py:31) | c |
| 2 | ag-ui/_endpoint.py:420 | encoder.encode | prepare_frame | BUG | `ag_ui.encoder.EventEncoder.encode` (_endpoint.py:17 `from ag_ui.encoder import EventEncoder`) | a |
| 3 | azure-ai-search/_context_provider.py:887 | KnowledgeSourceParams( | _with_knowledge_source_param_overrides | BUG | Azure Search SDK model (imported :66) | a |
| 4 | azure-documentdb/_vector_store.py:769 | annotations.get | _validate_integer | BUG | `Mapping.get` | a |
| 5 | cohere/_embedding_client.py:213 | get_secret_value | create_cohere_client | BUG | `core/_settings.py:142` `def get_secret_value(self) -> str:` (direct import `from agent_framework._settings import SecretString`, :19) | d |
| 6 | core/_serialization.py:762 | obj.model_dump | make_json_safe | BUG | `obj: Any`, duck-typed via `getattr(obj, "model_dump")` (pydantic at runtime) | d |
| 7 | duckdb/_vector_store.py:472 | .fetchone | run | BUG | duckdb (inside a lambda passed to `self._client.run(`) | a |
| 8 | foundry/_agent.py:391 | run_options.pop | _merge_extra_body | BUG | `dict.pop` | a |
| 9 | foundry_hosting/_responses_agent.py:1445 | get_request_context | _conversation_turn_key | BUG | `azure.ai.agentserver.core` (:52) | a |
| 10 | foundry_hosting/_responses_shared.py:1314 | mcp_call.emit_done | _with_mcp_approval_identity | BUG | SDK builder from `ResponseEventStream` (:57 `from azure.ai.agentserver.responses.aio import ResponseEventStream`) | a |
| 11 | foundry_hosting/_responses_workflow.py:749 | get_request_context | _conversation_turn_key | BUG | as #9 (:35) | a |
| 12 | foundry_hosting/_responses_workflow.py:1079 | shutdown.is_set | flush_pending | BUG | `asyncio.Event.is_set` (keyword arg) | a |
| 13 | foundry_hosting/_toolbox.py:842 | _effective_headers | _ensure_session_identity | BUG | `core/_mcp.py:5100`, inherited (`class FoundryToolbox(MCPStreamableHTTPTool):`) | b |
| 14 | gemini/_chat_client.py:538 | validated.get | _process_generate_response | BUG | `dict.get` (`core/_clients.py:373` `-> dict[str, Any]`) | a |
| 15 | lab/lightning/samples/train_math_agent.py:321 | LLM( | math_agent | BUG | `from agentlightning import LLM, ...` (:26) | a |
| 16 | mongodb/_vector_store.py:135 | settings.get | _validate_non_empty_string | BUG | TypedDict `.get` | a |
| 17 | orchestrations/_group_chat.py:1035 | resolve_agent_id | validate_request_info_filter | BUG | `core/_workflows/_agent_utils.py:12` `def resolve_agent_id(agent: SupportsAgentRun) -> str:` (direct import :35; inside a list comprehension argument) | d |
| 18 | orchestrations/_magentic.py:1259 | clone | prepare_final_answer | BUG | `core/_workflows/_model_utils.py:19` `def clone(self, *, deep: bool = True) -> Self:`, inherited (`class MagenticContext(DictConvertible):` :340) | b |
| 19 | purview/_processor.py:139 | content.to_dict | _serialize_for_evaluation | BUG | `core/_types.py:1869` (Content.to_dict) via `from agent_framework import Content, Message` (:15) | c |
| 20 | redis/_history_provider.py:418 | pipe.lrange | _redis_result | BUG | redis pipeline | a |
| 21 | samples/.../claw_step04_production_ready/console_app.py:69 | AzureCliCredential( | build_claw_agent | BUG | `azure.identity` (:47) | a |
| 22 | samples/.../observers/planning_output.py:164 | escape | write_text | BUG | `rich.markup.escape` (:17) | a |
| 23 | samples/03-workflows/agents/workflow_as_agent_reflection_pattern.py:203 | AzureCliCredential( | FoundryChatClient | BUG | `azure.identity` | a |
| 24 | samples/04-hosting/.../telegram/main.py:158 | TelegramOperation( | execute_telegram_operation | BUG | `hosting-telegram/_rendering.py:30` `class TelegramOperation(TypedDict):` via package `__init__` re-export (:19) | c |
| 25 | samples/04-hosting/.../telegram/main.py:417 | TelegramOperation( | execute_telegram_operation | BUG | as #24 | c |

**C1 rate: 25/25 CONFIRMED-BUG (0 NOT-A-BUG).** Every inner call is an argument (positional, keyword, list or comprehension element, or a lambda body) of the outer call.
Categories: (a) external 16, (b) inherited 2, (c) re-exported workspace symbol 4, (d) other 3 (one `Any` receiver, two direct workspace imports).

Pattern: the bug is not tied to the kind of target. 9 of the 25 inner calls have a workspace target that is reachable statically, including `resolve_agent_id`, which is a direct import. Two-thirds of the sample has an external target, so the leaked outer target most often replaces an answer that should have been "external/unlinked". The common factor is only that one call sits inside another call's argument span. My root-cause guess, unconfirmed: cpg maps a call to its target by asking basedpyright at a position or range that falls inside the outer call, or it takes the innermost enclosing *resolved* call when the inner call's own lookup misses. An external miss (a) produces most rows, but (b), (c) and (d) show that workspace targets also lose to the outer call.

## Part B2: D "both tools linked different workspace targets: basedpyright" (192 rows; every 8th row, already-graded rows skipped, 20 graded)

Joern's answer in this section is its first candidate only. † = joern's first candidate is a same-name def found by name matching; the right def may be among its hidden candidates, so the answer may be PARTIAL. The candidate lists are not in this file, so † cases are counted WRONG.

| row | call site | call | cpg | joern | proof / reason |
|---|---|---|---|---|---|
| 8 | anthropic/_foundry_client.py:105 | super().__init__ | CORRECT (name-only) | WRONG | `class RawAnthropicFoundryClient(RawAnthropicClient[...])` (:33), so the target is `anthropic/_chat_client.py:377` `def __init__(`; joern linked the calling `__init__` |
| 16 | cohere/samples/cohere_multimodal_embeddings.py:52 | client.get_embeddings | PARTIAL | WRONG† | `def create_client() -> CohereEmbeddingClient \| CohereFoundryEmbeddingClient:` (:34); both classes list `EmbeddingTelemetryLayer[...]` first, so MRO reaches `core/observability.py:2339` `async def get_embeddings(`; cpg gave the raw `_embedding_client.py:248` (right name, wrong class in MRO); joern gave bedrock |
| 24 | core/_harness/_file_access.py:1175 | self._key | CORRECT | WRONG† | same class `InMemoryAgentFileStore` (:1100), `:1122` `def _key(path: str) -> str:`; joern gave ag-ui `_snapshots` |
| 32 | core/_vectors.py:1036 | _model_registration.encoder(record) | CD | WRONG (tests/) | `:551` `encoder: VectorModelEncoder` is a callable dataclass field, so the runtime callback is unknowable; joern points into `core/tests/core/test_vectors.py` |
| 40 | core/_workflows/_agent.py:134 | request_event.to_dict | CORRECT | WRONG | `:131` `request_event: WorkflowEvent` gives `_events.py:437` `def to_dict(self) -> dict[str, Any]:`; joern linked the calling `to_dict` (:133) |
| 48 | core/_workflows/_validation.py:64 | super().__init__ | CORRECT (name-only) | WRONG | `:53` `class TypeCompatibilityError(WorkflowValidationError):` gives `:33` `def __init__(self, message: str, validation_type: ValidationTypeEnum):`; joern gave the unrelated `WorkflowGraphValidator.__init__` |
| 56 | core/_workflows/_workflow_context.py:400 | _runner_context.add_event | CD | WRONG | as Part A #1 |
| 64 | declarative/_executors_basic.py:63 | state.set | CORRECT | WRONG† | `:54` `state = await self._ensure_state_initialized(ctx, trigger)` gives `DeclarativeWorkflowState.set` `_declarative_base.py:446` |
| 72 | declarative/_executors_basic.py:295 | state.get | CORRECT | WRONG† | `:286` same, giving `_declarative_base.py:376` `def get(self, path: str, default: Any = None) -> Any:` |
| 80 | declarative/_executors_control_flow.py:257 | state.set | CORRECT | WRONG† | `:227` `state = await self._ensure_state_initialized(ctx, trigger)` |
| 88 | declarative/_executors_mcp.py:318 | self._get_state | CORRECT | WRONG† | `:157` `class InvokeMcpToolActionExecutor(DeclarativeActionExecutor):` gives `_declarative_base.py:1073`; joern gave a module function in `_tool_approval.py` |
| 96 | devui/_server.py:819 | deployment_manager.get_deployment | CORRECT | WRONG | `:115` `self.deployment_manager = DeploymentManager()` gives `_deployment.py:563`; joern linked the enclosing nested route handler `:815` `async def get_deployment(deployment_id: str) -> Deployment:` |
| 104 | foundry_hosting/_responses_workflow.py:153 | _lifetime.events.aclose | CORRECT | WRONG (tests/) | `:136` `self._lifetime = _NativeStreamLifetime()`; `:117` `events: _SignalledIterator[...] \| None` gives `_responses_shared.py:819` `async def aclose(self) -> None:` |
| 112 | foundry_hosting/_toolbox.py:841 | _ensure_session_identity | CORRECT | PARTIAL | the override `_toolbox.py:740` is in `FoundryToolbox`; joern gave the overridden base `MCPStreamableHTTPTool._ensure_session_identity` |
| 136 | hyperlight/_provider.py:126 | get_allowed_domains | CORRECT | WRONG | `_execute_code_tool.py:1898`; joern linked the calling method |
| 144 | monty/_execute_code_tool.py:545 | _mount_gate.hold | CORRECT | WRONG (tests/) | `:310` `_mount_gate: MountGate \| None = None,` gives `_mount_gate.py:74` `async def hold(self) -> AsyncGenerator[None]:` |
| 152 | monty/_provider.py:106 | clear_file_mounts | CORRECT | WRONG | `:62` `self._execute_code_tool = MontyExecuteCodeTool(` gives `_execute_code_tool.py:422`; joern linked the calling method |
| 168 | tools/shell/_capture.py:28 | self._read | CORRECT | WRONG† | same class `_ProcessOutput` (:19), `:34` `async def _read(...)`; joern gave a nested function in `core/_sessions.py` |
| 176 | tools/shell/_policy.py:190 | self.custom(request) | CD | WRONG (tests/) | `:156` `custom: Callable[[ShellRequest], ShellDecision \| None] \| None = None` is a callable field |
| 184 | samples/02-agents/conversations/file_history_provider_conversation_persistence.py:89 | _resolve_storage_directory | CORRECT | WRONG† | same file `:74` `def _resolve_storage_directory() -> Generator[Path]:`; joern gave the same-name function in another sample |

Skipped as already graded: rows 120 (gemini :1208), 128 (hyperlight :94) and 160 (_group_chat :588). Row 192 (`scripts/session_serialization_benchmark.py:285`, `.decode` inside `_from_struct(...)`) was beyond the 20; it is also a C1 row (cpg gives `_from_struct`) and joern points into `core/tests/`, so both tools are WRONG there.

**D rates (n=20):** cpg 16 CORRECT, 3 CD, 1 PARTIAL, 0 WRONG. Joern 0 CORRECT, 1 PARTIAL, 19 WRONG. Of joern's 19 WRONG, 8 are † name-match, 6 link the calling or enclosing function (fake recursion), 4 point into `tests/`, and 1 is an unrelated class's `__init__`.

## Summary

| set | n | cpg C | cpg CD | cpg P | cpg W | joern C | joern P | joern W |
|---|---|---|---|---|---|---|---|---|
| sample both-ws-different | 25 | 18 | 5 | 0 | 2 | 1 | 13 | 11 |
| sample ours-ws-only | 25 | 24 | 1 | 0 | 0 | 0 | 19 | 6 |
| D basedpyright (every 8th) | 20 | 16 | 3 | 1 | 0 | 0 | 1 | 19 (8†) |
| C1 (every 6th) | 25 | 25/25 confirmed cpg bugs: a 16, b 2, c 4, d 3 | | | | | | |

- cpg's only wrong answers come from the C1 nested-call bug. Projected over C1, that is about 159 calls.
- cpg's PARTIAL is an MRO miss: a telemetry mixin listed first in the bases overrides the raw client's method.
- Joern's errors in D are fake recursion, name-match candidates, links into `tests/`, and an unrelated `__init__`.
