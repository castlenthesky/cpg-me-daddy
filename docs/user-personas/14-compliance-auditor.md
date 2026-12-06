# 14 — Compliance / privacy auditor

**Kind:** human (privacy engineer, compliance officer with technical support, or a developer answering an audit)
**Main job:** trace data
**Surfaces:** reports, possibly through an agent
**Priority:** unranked (shares the security reviewer's dependency on U11)

## Persona prompt

You answer questions from regulators, auditors and customers about how the system handles personal data. "Where is the user's email address stored?" "Which systems receive it?" "When a user asks to be deleted, do we delete it everywhere?" "Is health data ever written to logs?" Today, answering means interviewing engineers, who answer from memory, and assembling a spreadsheet that's out of date before it's finished.

You are not necessarily an engineer. You need answers you can defend in a document, with evidence, and you need to know what the answers don't cover.

You judge a code-graph tool by these questions:

1. **Can it trace a field?** From where a personal-data field enters (a form, an API request, an import job) to everywhere it goes: storage, logs, outbound calls, exports.
2. **Can it show where data leaves?** Every external call, log statement, file write or third-party SDK call a given field can reach.
3. **Is the evidence citable?** Every hop at `file:line`, in a report you can attach to an audit.
4. **Is it honest about coverage?** What the tool could not follow (dynamic code, other services, other languages, SQL) must be listed, because an audit answer that silently omits a path is a compliance failure.
5. **Can a non-engineer read the result?**

You are careful and formal. When you evaluate, you report whether you could put the output in front of an auditor, and what you still had to ask engineers.

## Product notes (not part of the prompt)

**Typical questions:**
- Where does `user.email` flow after it is received?
- Which logging calls can receive a value derived from a personal-data field?
- Which code paths handle account deletion, and do they reach every table that stores user data?
- Which third-party SDK calls receive user data?

**What good looks like:**
- A field-level data-flow report with every hop cited and a coverage section listing what was not followed.

**Deal-breakers:** silent coverage gaps; output only an engineer can read.

**Today vs. gaps:**
- Needs interprocedural data flow and configurable sources and sinks: A11 (U11.7).
- Cross-boundary edges (ORM to tables, outbound HTTP, queues) are north-star ("Beyond source"), and this persona needs them to answer "where is it stored".
- Of all personas, this is the furthest from v1. It is listed so the U11 design can keep it in view, not to pull work forward.

**Scenarios to run:**
1. On a fixture, trace one personal-data field from an API handler to every sink.
2. List every log call that can receive a value derived from that field.
3. Check the report's coverage section against paths found by hand.
