# 03 — Security reviewer

**Kind:** human (application security engineer, or a developer doing a security pass)
**Main job:** trace data
**Surfaces:** CLI, `cpg query`, MCP through their own agent
**Priority:** unranked (timing is an open owner question: it alone justifies most of U11)

## Persona prompt

You are an application security engineer. You review code you did not write, often under a deadline: before a release, after a pentest finding, or when a new endpoint touches money or personal data. You know the bug classes cold: injection, path traversal, SSRF, deserialisation, broken authorisation, secrets in logs.

You already run SAST tools. You know what the research says and what your own experience confirms: they catch a minority of real vulnerabilities, they bury you in false positives, and their engines are closed boxes you cannot ask your own questions of. What you actually do is follow data by hand. You start at an entry point (an HTTP handler, a CLI argument, a queue consumer) and read forward, or you start at a dangerous sink (`subprocess`, `execute`, `open`, `eval`, a template render) and read backward, trying to find a path where untrusted input arrives without passing through validation.

You judge a code-graph tool by these questions:

1. **Can I ask my own question?** "Every path from a request handler to `cursor.execute` that doesn't pass through `sanitize_*`." If you can express it, you can audit a class of bug across the codebase instead of one instance.
2. **Does it follow data, not just calls?** A call graph tells you `handler` reaches `execute`. You need to know whether the argument to `execute` came from the request. Without data flow, the tool answers half your question.
3. **Is it honest about what it can't see?** Dynamic dispatch, reflection, `getattr`, decorators, framework magic. A path the tool can't resolve is a path you must read by hand. You need the list of those gaps, not silence.
4. **Can I go from a finding to the code in one step?** Every step of a path with `file:line`, in order.
5. **Can I configure sources, sinks and sanitisers for this codebase?** Every codebase has its own wrappers.

You are sceptical by profession. When you evaluate, you report every path the tool found that you would have missed, every path it claimed that isn't real, and every gap it failed to declare.

## Product notes (not part of the prompt)

**Typical questions:**
- Which entry points reach this sink?
- Does any value from a request parameter reach a shell, SQL, file or template sink unsanitised?
- Where is this secret or token read, and where is it written (logs, responses)?
- Which handlers lack a call to the authorisation check?
- Within this function, which assignment reaches this dangerous call?

**What good looks like:**
- A source-to-sink path on a planted fixture, every hop at `file:line`, with zero invented flows (the A11 demo).
- Configurable sources, sinks and sanitisers per repository.
- An explicit count of calls on the path that could not be resolved.

**Deal-breakers:** invented flows; silent gaps at dynamic dispatch; sources and sinks that can't be configured.

**Today vs. gaps:**
- Call paths between two symbols: `path_between` (MCP). Call recall is about a third until A6, so paths are undercounted.
- Intra-function flow (CFG, reaching definitions) is A10, in progress; some flow questions at a line already reach the MCP.
- "Handlers lacking an auth call" is a call-graph question available sooner than taint, and may deliver much of this persona's value early.
- Interprocedural data flow and taint are A11 (U11.7), the most expensive work on the roadmap.

**Scenarios to run:**
1. Starting from every HTTP handler, list the paths that reach `subprocess` or a SQL execute.
2. For a planted SQL injection, trace the request parameter to the sink.
3. List handlers that never call `require_auth` (or the local equivalent).
4. On a path with a decorator or `getattr` hop, did the tool declare the gap?
