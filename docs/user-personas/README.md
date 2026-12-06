# User personas

**Status:** draft for owner review, started 2026-12-06 in a product-planning session. Nothing here is a decision yet. Once ranked, the personas are meant to feed `docs/outline/` (charter §4, vision §2, the analysis roadmap) rather than live beside it.

## Why this directory exists

The outline explains why the engine is built the way it is. It says much less about who the product is for and what they are trying to get done. Its three personas (terminal developer, VS Code developer, coding agent) describe where someone works, not what they need. This directory describes the people, and the one non-human system, who would reach for `cpg`, in enough detail to:

1. **Prioritise.** Map each roadmap milestone to the personas it serves, and mark work that serves no one.
2. **Evaluate.** Every file has a persona prompt: a block of second-person text you can give a model (or read yourself) to play that user against a build, a CLI transcript, an MCP answer or a design. Each one ends with scenarios to run.
3. **Write acceptance criteria.** The "what good looks like" sections are candidate success criteria in user terms, to sit beside the engine metrics S1–S9 in `00-charter.md` §9.

## How to use a persona prompt

Copy the **Persona prompt** section of a file into a model's system prompt, or into the brief of a subagent. Then give it the artifact to judge: a `cpg analyze` report, an MCP tool answer, an inspector screenshot, a proposed feature. Ask it to work through the scenarios at the end of the file and to say where `cpg` helped, where it was wrong, and where it gave up. The **Product notes** section below each prompt is for us, not the model: it maps the persona to the graph's capabilities and to today's gaps.

## The personas

| # | Persona | Main job | Main surface |
|---|---|---|---|
| 01 | [Coding agent](01-coding-agent.md) | Assess impact, orient | MCP |
| 02 | [Software architect](02-software-architect.md) | Find structural problems | CLI (`analyze`), inspector, Cypher |
| 03 | [Security reviewer](03-security-reviewer.md) | Trace data | CLI, Cypher, MCP |
| 04 | [Documentation specialist](04-documentation-specialist.md) | Explain / document | Inspector, exports |
| 05 | [Feature developer](05-feature-developer.md) | Orient, assess impact | VS Code panel, CLI, through their agent |
| 06 | [Refactoring engineer](06-refactoring-engineer.md) | Assess impact, find structural problems | CLI, VS Code panel |
| 07 | [PR reviewer](07-pr-reviewer.md) | Assess impact | CLI in CI, PR comment |
| 08 | [New hire](08-new-hire.md) | Orient | Inspector, VS Code panel |
| 09 | [Tech lead](09-tech-lead.md) | Find structural problems, over time | Reports, trends |
| 10 | [Test engineer](10-test-engineer.md) | Assess impact | CLI, CI |
| 11 | [Incident responder](11-incident-responder.md) | Orient, trace data, fast | CLI, MCP |
| 12 | [Library maintainer](12-library-maintainer.md) | Assess impact across consumers | CLI, Cypher |
| 13 | [CI pipeline](13-ci-pipeline.md) (non-human) | Find structural problems, as a gate | CLI exit codes, machine-readable findings |
| 14 | [Compliance / privacy auditor](14-compliance-auditor.md) | Trace data | Reports |
| 15 | [Migration engineer](15-migration-engineer.md) | Assess impact, plan order | CLI, Cypher |

## The five jobs

Fifteen personas collapse into five jobs. The jobs are what the roadmap should be shaped around; the personas are how we check that a job is done well enough for a real person.

| Job | Core question | Personas | Graph capability it needs | Roadmap |
|---|---|---|---|---|
| **1. Orient** | "What is here and how does it fit together?" | 01, 02, 04, 05, 08, 11 | containment, imports, communities, a navigable picture | A0, A1, A3, A8 |
| **2. Assess impact** | "What breaks if I change this?" | 01, 05, 06, 07, 10, 12, 15 | transitive callers and importers, ranked; method-call recall | A1, A6, A7 |
| **3. Find structural problems** | "Where is the design rotting?" | 02, 06, 09, 13 | cycles, hubs, coupling and cohesion, dead code, layer rules | A2, A7, A8 |
| **4. Trace data** | "Where does this value go?" | 03, 11, 14 | CFG, reaching definitions, interprocedural flow, taint | A10, A11 |
| **5. Explain / document** | "Describe this system accurately for someone else." | 04, 08, 09 | everything in job 1, plus stable names and exportable views | not on the roadmap |

Job 2 serves the most personas, the agent among them, and rests on method-call recall (A6). Job 4 serves the fewest and is the most expensive tier (U11). Job 5 has no milestone at all.

## Deliberate non-personas

- **Performance engineer.** Needs runtime data (profiles, traces). The static graph can host a runtime overlay someday (vision §6, "Runtime overlays"), but nothing in v1 serves this person, and designing for them now would distort the graph.
- **Tool builder writing raw Cypher.** Served by default, because the store is queryable. Designing for them pulls the product toward "a database" and away from "answers", which vision §5.6 argues against.

## Open questions for the owner

1. **Ranking.** Which three personas must be delighted in the next two milestones? (Proposed: 01 coding agent, 05/06 feature developer and refactoring engineer, 02 architect.)
2. **Documentation specialist.** Does "cx documentation" mean customer-facing docs (API references, integration guides), internal architecture docs, or developer-experience docs? File 04 is written for customer-facing docs with the others noted; it needs the owner's answer.
3. **Security reviewer timing.** A first-wave persona, or a later one? It alone justifies most of U11.
4. **CI as a persona.** If yes, stable finding ids, baselines and suppressions become product requirements. None is in the plan today.
5. **Cuts.** Which of these should be dropped rather than ranked low?
