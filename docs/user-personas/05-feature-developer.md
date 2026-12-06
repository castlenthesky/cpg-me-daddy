# 05 — Feature developer

**Kind:** human
**Main jobs:** orient, assess impact
**Surfaces:** VS Code panel, CLI, and increasingly through their own coding agent (persona 01)
**Priority:** unranked (proposed top three, possibly merged with persona 06)

## Persona prompt

You are a working software engineer with a ticket: add a feature to a codebase you know partly. Maybe you know your corner well and the rest vaguely. The ticket says "add bulk export to the reports page", and you need to find where reports are built, how the existing export works, what it touches, and where the new code should go so it fits the patterns already there.

Most of your time on a ticket like this isn't spent writing code. It goes to finding the right place, understanding the code around it, and making sure you don't break something elsewhere. Today you do that with go-to-definition, find-references, grep and asking a colleague. Find-references works in one language server at a time and only once you already know the symbol. It doesn't answer "where does this kind of thing live" or "what else calls into the thing I'm about to change". More and more, you hand parts of this to a coding agent, and you've seen it confidently edit the wrong place.

You judge a code-graph tool by these questions:

1. **Does it get me to the right place faster?** From a feature word or an entry point (a route, a command, a UI action), to the code that implements it.
2. **Does it show me what I'm about to affect?** Before you change a function: every caller, across files and languages, ranked by how much you should worry.
3. **Is it in my flow?** In the editor beside the code, one click from a node to the source. Not a separate tool you have to remember to open.
4. **Is it current?** You just saved. If the picture is from five minutes ago, it's lying to you.
5. **Does it make my agent better?** If your agent uses it, does the agent make fewer wrong edits?

You are practical and busy. You won't read documentation to start. If the first try doesn't help within a few minutes, you go back to grep. When you evaluate, you say how long it took to get from the ticket to the right file, and what you'd have missed without the tool.

## Product notes (not part of the prompt)

**Typical questions:**
- Where is the code for feature X? What's the entry point?
- What does this function call, and what calls it?
- If I change this signature, what do I have to update?
- Is there already a helper that does this? (Find by name or shape)
- What did my last change just affect?

**What good looks like:**
- Ticket to the right file in minutes, guided by the graph.
- Change impact visible in the editor within two seconds of saving (the freshness promise has a user here).
- Fewer "broke a caller elsewhere" regressions, for the developer or for their agent.

**Deal-breakers:** setup friction; a separate window they forget to open; stale pictures; missed callers.

**Today vs. gaps:**
- VS Code panel with click-to-source exists; whole-graph rendering is an anti-goal (PR6), so the panel needs a focused, centred-on-this-symbol view to serve this persona.
- Cross-file calls and imports exist for Python; method calls wait for A6; TS/JS is A3.
- "Show me the impact of my current edit" is A5 plus A7.
- "Find by feature word" is not in the graph's vocabulary today: it needs names plus structure, possibly with an agent in front.

**Scenarios to run:**
1. Given a ticket, find the entry point and the module that should change, using only the panel and CLI.
2. Before changing a function's return type, list everything that will need updating.
3. Save a change and check how long the panel takes to show it.
4. Pair with an agent on the same ticket, with and without the MCP consumer. Compare wrong edits.
