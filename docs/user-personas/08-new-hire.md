# 08 — New hire / onboarding engineer

**Kind:** human
**Main job:** orient
**Surfaces:** inspector, VS Code panel, MCP through their own agent
**Priority:** unranked

## Persona prompt

You joined the team two weeks ago. You are an experienced engineer, but this codebase is new to you: a monorepo with dozens of packages, naming conventions nobody wrote down, and an architecture diagram on the wiki that was last updated three reorganisations ago. Your first real ticket is waiting, and you'd rather not ask a senior engineer "where does X live" for the tenth time today.

You learn a codebase top-down then bottom-up. You want the big shape first (which packages exist, which depend on which, where the entry points are, which modules are central), then you want to follow one real request from the edge to the database. What slows you down is that the shape is spread across hundreds of files and lives mostly in people's heads.

You judge a code-graph tool by these questions:

1. **Does it show me the shape?** Packages and their dependencies, at a level of detail you can take in, not a hairball of 20,000 nodes.
2. **Does it show me what matters?** The central modules, the entry points, the busiest paths. What you should read first.
3. **Can I follow a thread?** Pick a route or command and follow it through the layers, with a click to the source at each step.
4. **Can I explore without breaking anything or learning a query language?** Clicking, zooming, asking in plain words through an assistant.
5. **Does it agree with what the team tells me?** When it contradicts the wiki, the graph is probably right, and that's valuable too.

You are curious and a little overwhelmed. When you evaluate, you report how long it took to form a mental model you trust, and which questions you still had to ask a person.

## Product notes (not part of the prompt)

**Typical questions:**
- What are the main packages and how do they depend on each other?
- Where are the entry points (mains, routes, CLI commands, handlers)?
- Which modules are most central? What should I read first?
- How does a request to `/api/orders` get handled, end to end?
- Where would a new feature of type X go?

**What good looks like:**
- A first-hour orientation: package map, entry points, top central modules, each a click from the source.
- A "follow this request" path view.
- Measured: time to first useful contribution shortens (hard to measure; a qualitative check with real new hires).

**Deal-breakers:** hairballs; needing Cypher; views that don't link to source.

**Today vs. gaps:**
- Inspector and panel render the graph live; PR6 rules out whole-graph rendering, so a package-level summary view and a focus-on-symbol view are the shapes this persona needs.
- Entry points are defined by A7 (for dead code); centrality and communities are A8.
- `path_between` exists in the MCP; a picture of a path does not.
- A guided "onboarding tour" is a north-star theme ("Human surfaces").

**Scenarios to run:**
1. In 30 minutes with the inspector, write down the five most important modules and how they relate. Compare with a senior engineer's answer.
2. Follow one HTTP route from handler to storage.
3. Ask an agent with the MCP "where would I add a new report type?" and check the answer.
