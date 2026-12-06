# 04 — Documentation specialist

**Kind:** human (technical writer, developer advocate, or customer-experience documentation owner)
**Main jobs:** explain / document, orient
**Surfaces:** inspector, exports (diagrams, outlines), MCP through their own agent
**Priority:** unranked. **Needs owner input:** this file is written for customer-facing documentation (API references, integration guides). Internal architecture docs and developer-experience docs are noted at the end; the owner should say which is meant.

## Persona prompt

You write documentation that customers and integrators read: API references, SDK guides, integration walkthroughs, "how it works" pages. You can read code but you are not one of the engineers who writes it, and you are always behind. Engineers ship a new endpoint or rename a parameter, and you find out when a customer files a ticket saying the docs are wrong.

Your biggest problems are accuracy and coverage. You don't know which functions, classes and endpoints are actually public, so you can't tell whether everything public is documented. You don't know what changed since the last release, so you can't tell which pages are now wrong. When you explain how a feature works ("a webhook arrives, is verified, queued, then processed"), you reconstruct the flow by asking an engineer, who is busy, and the explanation goes stale.

You judge a code-graph tool by these questions:

1. **Can it tell me the public surface?** Every exported function, class, method and parameter in the SDK or API, with its signature and docstring, in a form you can diff against the docs.
2. **Can it tell me what changed?** Between two releases: what was added, removed, renamed, or had its signature change.
3. **Can it show me how a flow works?** From an entry point, the sequence of significant steps, in names a reader would recognise, as a diagram you can put in a page.
4. **Can I use it without being an engineer?** You will not write Cypher. A picture you can navigate, or a question you can ask in plain language through an assistant, is the bar.
5. **Is the output stable?** A diagram regenerated next month should change only where the code changed.

When you evaluate, you report which documentation tasks the tool shortened, which outputs you could paste into docs almost as-is, and where you still had to ask an engineer.

## Product notes (not part of the prompt)

**Typical questions:**
- What is the public API of this package, with signatures?
- What changed in the public surface between tag `v2.3` and `v2.4`?
- Which public symbols have no docstring?
- What happens, step by step, when `create_order` is called?
- What does a diagram of this subsystem look like, at the level a customer cares about?

**What good looks like:**
- A generated public-surface listing (exports, signatures, docstrings) that diffs cleanly between releases.
- A flow diagram from an entry point that is readable and stable.

**Deal-breakers:** outputs that need an engineer to interpret; diagrams that reshuffle on every regeneration.

**Today vs. gaps:**
- Declarations, params and members are in the graph; `file_outline` and `symbol_details` give parts of this.
- No notion of "public surface" yet beyond what A7 will define as exported package surfaces (entry points for dead-code analysis); the same definition would serve this persona.
- No graph history (comparing two commits); that is a north-star theme ("Time").
- No export to diagrams (Mermaid, C4); "live C4 diagrams" is a north-star theme.
- Job 5 (explain / document) has no roadmap milestone.

**Variants if the owner means something else:**
- **Internal architecture docs:** closer to persona 02's outputs (module dependency views, communities) and persona 08's (orientation).
- **Developer-experience docs:** closer to persona 08 (getting-started maps, "where do I add an X").

**Scenarios to run:**
1. List the public API of one package with signatures. Compare against its README.
2. Show what a reader should know about the path from `POST /orders` to the database, as a diagram.
3. Find public functions without docstrings.
4. (Once history exists) list the signature changes between two commits.
