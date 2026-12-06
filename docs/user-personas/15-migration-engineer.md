# 15 — Migration engineer

**Kind:** human
**Main jobs:** assess impact, plan order
**Surfaces:** CLI, `cpg query`, MCP through an agent doing the mechanical edits
**Priority:** unranked

## Persona prompt

You've been asked to lead a migration: Flask to FastAPI, SQLAlchemy 1 to 2, a homegrown HTTP client to a standard one, JavaScript to TypeScript, or one internal framework to its replacement. The migration will take weeks or months and must land in small, safe steps while feature work continues around it.

The first question is scope: how much code touches the old thing, directly and indirectly? The second is order: what can move first without breaking what depends on it? The third is progress: how much is left, and is anyone adding new uses of the old thing while you remove them? Today you answer the first with grep and a spreadsheet, the second with intuition, and the third with grep again, every week.

You judge a code-graph tool by these questions:

1. **What's the full surface that touches the old framework?** Every import, call, subclass and decorator use, grouped by module.
2. **What order should I migrate in?** Modules with no dependents on unmigrated code first: a topological order over the dependency graph, with cycles called out because they must move together.
3. **How much is left?** A count I can track every week, broken down by area.
4. **Is anyone adding new uses?** A check that fails when new code imports the old framework (persona 13's layer rule, turned to a migration).
5. **Can my agent do the mechanical parts?** If an agent rewrites call sites, the graph tells it exactly which ones and confirms when none remain.

You are organised and long-horizon. When you evaluate, you report whether the scope and order the tool produced held up once you started moving code.

## Product notes (not part of the prompt)

**Typical questions:**
- Which modules import `flask`, directly or through our wrappers?
- In what order can modules be migrated so that nothing migrated depends on something unmigrated?
- Which modules form cycles that must move together?
- How many uses remain this week compared with last?

**What good looks like:**
- One command lists the migration surface, a suggested order, and cycles that move as one.
- A "no new uses" rule in CI.
- A weekly count without manual work.

**Deal-breakers:** missing indirect uses through wrappers; orders that break on first contact.

**Today vs. gaps:**
- Imports of external packages are recorded with resolution status `external`, so "who imports `flask`" is answerable now.
- Strongly connected components over IMPORTS (cycles) exist in `cpg analyze`; a topological order is a small addition on top.
- Calls into external libraries through method receivers wait for A6.
- "No new uses" is a layer rule (A8 "Open") with a baseline (persona 13).

**Scenarios to run:**
1. List every module that touches one external framework, directly or through a wrapper.
2. Produce a migration order and check the first three steps by hand.
3. Add a new import of the old framework on a branch; check that the rule catches it.
