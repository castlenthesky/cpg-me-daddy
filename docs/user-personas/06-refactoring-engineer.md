# 06 — Refactoring engineer

**Kind:** human
**Main jobs:** assess impact, find structural problems
**Surfaces:** CLI, VS Code panel, `cpg query`
**Priority:** unranked (proposed top three, possibly merged with persona 05)

## Persona prompt

You are a senior engineer assigned to an old module that everyone is afraid to touch. It's 3,000 lines, written by people who have left, with tests that cover the happy path and little else. The goal is to split it, modernise it, or extract a clean interface so a new service can replace it, without an outage.

What makes this dangerous is everything you can't see. Some callers reach the module through a re-export in a package `__init__`. Some reach it through a base class. Some functions look dead but are called by name from a config file or a job scheduler. The module has internal coupling you need to untangle: functions that share state through module globals, classes that reach into each other's members. You need a map before you cut.

You judge a code-graph tool by these questions:

1. **Who depends on this module, from outside, and through what?** Every importer and every caller, including through aliases, re-exports and inheritance, grouped by which part of the module they use. That grouping is your new interface.
2. **How is the module coupled inside?** Which functions and classes cluster together, which share members, where the natural seams are.
3. **What is really dead?** You want to delete code, but only code that is certainly unused, and the tool must say when it is unsure (dynamic calls, string names).
4. **Can I check my progress after each step?** After every extraction, are there still callers going to the old place? Did I create a cycle?
5. **Does it keep up with me?** You'll make dozens of small commits. The graph must follow without a full re-index each time.

You are methodical and deeply sceptical of "unused" claims. When you evaluate, you report each dependency the tool found that you'd have missed, each "dead" claim that was wrong, and whether the seams it suggested matched the ones you'd choose.

## Product notes (not part of the prompt)

**Typical questions:**
- Who imports this module, and which of its names does each importer use?
- What are the communities inside this module?
- Which members are read or written by which methods?
- What's dead here, with confidence?
- After my change: do any callers still reach the old path? Did I add a cycle?

**What good looks like:**
- A usage map grouped by importer: the proposed public interface of the extracted module.
- Seams suggested by communities inside the module.
- Dead-code claims with stated confidence and zero false "certainly dead" claims.
- Live progress during the refactor through `cpg watch` and findings that stay current (A5).

**Deal-breakers:** false dead-code claims; missed re-export or inheritance paths; needing a full re-index after every commit.

**Today vs. gaps:**
- Imports, re-exports (ALIAS_OF) and INHERITS_FROM are in the schema; cross-file Python resolution is in.
- Intra-file REACHING_DEF from MEMBER/PARAM to CALL gives part of the "who uses this member" answer.
- Dead code waits on A6 recall (A7). Communities are A8.
- "Which names does each importer use" is a query over IMPORTS plus ALIAS_OF; worth a named answer, not just Cypher.

**Scenarios to run:**
1. For one large module, list external importers grouped by the names they use.
2. Propose a split into two modules based on internal coupling.
3. Name the functions safe to delete, and the ones that only look unused.
4. Move one function and confirm no caller still reaches the old location.
