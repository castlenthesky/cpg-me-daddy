# cpg-me-daddy

> [!INFO]
> Choke that dirty code and spank your naughty agents... with math.

You are an exacting code-daddy, and when your agents get out of pocket a [Code Property Graph](https://en.wikipedia.org/wiki/Code_property_graph) is the firm hand that puts that code back in its place. Without discipline agents wander off your block, and daddy does not chase. This tool uses a CPG as a live map of your repo — files, modules, classes, functions, calls and imports — and uses [Graph Theory](https://en.wikipedia.org/wiki/Graph_theory) to run the house. You can think of `cpg-me-daddy` as the collar and the leash, giving you everything you need to choke your dirty code, spank those naughty agents.

## Quickstart

### Running

```
bun install
bun run compile
```

Then press F5 in VS Code to open the Extension Development Host, and run **CPG: Open Graph** and **CPG: Verify**. The graph sits in the **CPG** tab of the bottom panel, beside the file you are correcting, with **Engine Log** (the extension's log, streamed) and **Reserved** (empty for now). **CPG: Rescan Workspace** walks the block for anyone who drifted. The watch also walks it every `watch.rescan_interval_ms` (default 5 minutes, 0 calls it off), and `cpg watch` walks it on SIGHUP.

## Choke that dirty code

<img src="assets/images/choke.png" alt="A hand grips a robot coding agent by the neck, its eyes turned to crosses" width="300">

Dirty code thinks it can hide on this block. A cycle lives across six files. A hub plays helpful until forty modules cannot go to work without each other. A function gets copied, and only one of them gets fixed. Daddy holds the whole shape, puts a hand on the throat of the dirty code and squeezes until it submits.

The hand stays on the throat **as you edit**. Save a file and `cpg watch` (or the VS Code panel) pulls that save back onto the block. The next `cpg analyze` is the whip, on the code on disk right now. One stripe for each thing the graph can see: import cycles, hubs everything leans on, oversized classes and modules, long parameter lists, duplicate definitions, unresolved and unused dependencies, unreachable code, conditions that never change, functions that always raise. The graph gives the verdict. The same tree gets the same one.

| How you choke it   | What you get                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Terminal**       | `cpg analyze` on whoever is standing in front of you. `cpg verify` checks the graph is still yours.                                   |
| **While you edit** | `cpg watch` in a shell, or the VS Code panel beside the file. Each save gets counted, so the next squeeze is the code you just wrote. |
| **Browser**        | `cpg index --inspect` opens a live picture of the stable.                                                                             |
| **Database**       | `cpg watch . --store falkor` writes each save into the book. `cpg query`, or any Redis client, asks that book in Cypher.              |

```
node apps/cli/dist/main.js analyze
```

## Spank your naughty agents

<img src="assets/images/spank.png" alt="A developer swats a robot coding agent with a rolled-up copy of Clean Architecture" width="600">

Daddy has a lot of agents to manage. Sometimes they wander where they shouldn't. They import a module that is not on the block, paste a function the stable already has, change a method and forget who answers to it, then smile like the tests they skipped came back green. They make a mess of the house.

The paddle is the same live graph. Over MCP they kneel first, and look up real callers, imports, paths and findings _before_ they touch anything, and on the memory store the server keeps watching while they work, so nobody gets spanked for yesterday. Afterwards `cpg impact` lists what the change can break, nearest first, and who still calls the code they tried to disappear. When the graph cannot see every use, it says "at least" and names the calls it lost. Put `cpg analyze` on the door. If the graph flinches, they try again. Green is the only way back in. Everything else gets the paddle. The mark daddy leaves is a clean codebase.

| How you spank it   | What you get                                                                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **While it edits** | The MCP server, read-only, and they use it before they write: find a symbol, callers, callees, impact, a path, findings, graph status. The memory store stays on the files as they are saved. |
| **After it edits** | `cpg impact` on the uncommitted diff, or on one name, `file:line` or file. The blast radius, with nowhere to hide.                                                                            |
| **In CI**          | `cpg analyze` exits non-zero on warnings and errors. The patch does not come back in until the graph is satisfied.                                                                            |

```
node apps/cli/dist/main.js impact                  # the uncommitted diff
node apps/cli/dist/main.js impact Class.method     # or one name, file:line or file
```

## Spank Bank

Daddy runs a strict house, and the following behaviors will earn a swat:

- Importing in a cycle, so two or more files depend on each other.
- Importing a module that does not resolve.
- Importing a package the manifest does not declare.
- Declaring a dependency that nothing imports.
- Copying a function into another file instead of reusing it.
- Letting one module become the module many others import.
- Letting one function become the function many callers depend on.
- Growing a parameter list past the limit.
- Growing a class past its member limit.
- Growing a module past its declaration limit.
- Leaving code that no path from the function's entry can reach.
- Writing a condition that is always true or always false.
- Writing a function whose every path raises.
- Changing code without accounting for who calls it.
- Deleting or renaming code that something still names.

## Daddy issues

Everybody has daddy-issues. Tell us about yours: <https://github.com/castlenthesky/cpg-me-daddy/issues>
