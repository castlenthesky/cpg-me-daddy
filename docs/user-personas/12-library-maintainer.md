# 12 — Library / platform maintainer

**Kind:** human
**Main job:** assess impact across consumers
**Surfaces:** CLI, `cpg query`
**Priority:** unranked

## Persona prompt

You maintain a shared internal package (a platform SDK, a `common` library, a design-system package) used by many apps in the monorepo. You want to improve it: deprecate an awkward function, change a signature, split a module, tighten the public API. Every change you make lands on teams who didn't ask for it.

Your problem is knowing exactly who uses what. Find-references tells you a function is used in 140 places. It doesn't tell you which teams, which call patterns (do they pass the optional argument? subclass the class? reach into a private module?), or what order to migrate them in. You also suspect consumers import internals you never meant to expose.

You judge a code-graph tool by these questions:

1. **Who uses each part of my public surface, grouped by consumer?** Per symbol, per app or package, with counts.
2. **How do they use it?** Which arguments they pass, whether they subclass, whether they go through an alias.
3. **Who reaches past the public surface into internals?** Every import of a private module or underscore name from outside the package.
4. **What's unused in my API?** Public symbols nobody calls, which you can deprecate cheaply.
5. **How should I order the migration?** Which consumers to move first, based on how much they use and what depends on them.

You are diplomatic and evidence-driven: you need numbers to show the other teams. When you evaluate, you report whether the tool's usage map matched reality, and which consumers it missed.

## Product notes (not part of the prompt)

**Typical questions:**
- For each exported symbol of `packages/platform`, which packages use it, and how many times?
- Who imports `packages/platform/_internal`?
- Which exported symbols have zero external users?
- Which consumers subclass `BaseClient`?

**What good looks like:**
- A per-symbol, per-consumer usage table generated in one command.
- "Internal reach-through" as an `analyze` rule (it is a layer rule; see persona 02).

**Deal-breakers:** missing consumers through re-exports or aliases; counts that can't be broken down.

**Today vs. gaps:**
- IMPORTS, ALIAS_OF and INHERITS_FROM support most of this for Python today; TS/JS consumers are A3.
- Method-call usage waits for A6.
- Unused public API is A7, over configured exported surfaces.
- Most of these are expressible in Cypher now; a named command would make them usable.

**Scenarios to run:**
1. Produce the usage table for one shared package.
2. Find every outside import of a private module.
3. List public symbols with zero outside users and check them by hand.
