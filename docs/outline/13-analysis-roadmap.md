# 13 — Analysis roadmap

**Status:** adopted by the owner 2026-11-28 (ND-12; order amendment of that date in `07-milestones.yaml`).

`07-milestones.yaml` orders the work by what gets built. This file reads the same work through one question: **what can someone analyse once it lands?** Each analysis milestone (A0–A11) names the questions it lets a developer, CI job or agent answer, the units that deliver it, and a demo on a real workspace. Stories stay in `07-milestones.yaml`; this file is the map.

## Baseline

Measured 2026-11-28 on `yggdrasil-monorepo` (a Python and TypeScript monorepo of about 30,000 directories) at commit `8a13dab` (branch `feat/gitignore`, which applies `.gitignore` and leaves tests out), with an in-memory index read back through `engine.inspect`:

| | Count |
|---|---|
| Files indexed / folders | 2,415 / 729 |
| Python modules, types, methods | 496, 670, 3,405 |
| CALL nodes | 25,030 |
| CALLS edges | 8,976: 5,777 to the Python standard library, 3,199 within the same file, **0 across files** |
| IMPORTS / INHERITS_FROM edges | **0 / 0** (3,602 IMPORT nodes recorded) |
| TS, TSX, JS files | 628 listed, **no code tier** |
| Query surface | none (`cpg query` and FalkorDB are U5; MCP is U10) |
| Findings | none (no analysis command) |

Each milestone's demo reruns this census and compares.

## The milestones

### A0 — Inventory (done)
- **Enables:** what is in the repository. Files and folders, Python classes, functions, parameters and members, calls within one file, a live picture in the browser and in VS Code, `cpg verify`.
- **Delivered by:** U0–U4, U6a.

### A1 — Python, across files
- **Enables:** who imports this module; who calls this function from another file; class hierarchies. These are the first questions a per-file tool cannot answer.
- **Delivered by:** U6c.2 (the chain runs inside `index` and `watch`; `identity-invariants` and `resolution-health` go live), U6c.3 (resolver harness v1). U6c.1 built the chain, and the engine's `resolvers` slot is still a SEAT.
- **Demo:** IMPORTS, cross-file CALLS and INHERITS_FROM above 0 on the baseline workspace; `cpg verify` reports resolution health (resolved, external and unresolved by reason).

### A2 — First findings
- **Enables:** a lint-style report for a terminal or a CI job, each finding at `file:line`:
  - import cycles between modules (strongly connected components over IMPORTS);
  - hub modules and functions (fan-in and fan-out);
  - unresolved imports (a missing dependency or a broken path);
  - size smells already in the graph: long parameter lists, large classes, large modules.
- **Delivered by:** U6d (`cpg analyze`, ND-12).
- **Demo:** the report on the baseline workspace, read by the owner for false positives.

### A3 — The whole workspace: TypeScript and JavaScript
- **Enables:** A1 and A2 over TS, TSX and JS: cycles, hubs and import health in the frontend and the JS packages, not only in Python.
- **Delivered by:** U6b.1 (TS/TSX adapter), the TS import resolver (U6c.1's TS half: `tsconfig` paths, workspace packages).
- **Demo:** a code tier and resolved imports for the baseline's 628 TS/TSX/JS files; `cpg analyze` reports on both languages.

### A4 — Ask anything: a queryable store
- **Enables:** open questions in Cypher ("every function under `apps/` that calls into `packages/graph-service`"); a graph that outlives the process, so CI and agents read it without indexing again.
- **Delivered by:** U5.1 (FalkorStore, one atomic statement per file), U5.2 (`cpg query`, `cpg doctor`).
- **Demo:** `cpg index --store falkor`, then `cpg query` reproduces A2's cycle count.

### A5 — Findings that stay true while you edit
- **Enables:** A2's findings in `cpg watch` and in the VS Code panel within the save budget, including when a changed interface affects other files.
- **Delivered by:** U7.1 (interface-hash gating, bounded cascade), U7.2 (scale fixture, freshness statement).
- **Demo:** saving a file that closes an import cycle shows the diagnostic without a rescan.

### A6 — Method calls
- **Enables:** `obj.method()` linked to its definition. CLI-only resolution reaches about a third of achievable call edges, and the whole gap is receiver typing (`06-measurements.yaml` → resolution). This recall is what A7's answers rest on.
- **Delivered by:** U8 (a Python checker as a subprocess: ty, which replaced basedpyright by loop 15 decisions 676 and 696), U9 (tsserver, after its spike).
- **Demo:** call recall reported against the measured ceiling, with zero disagreements against the oracle.
- **Status (2026-12-21):** for TypeScript, the spike (decision 540) measured ts-path at 94.6-98.4% of the call ceiling with 0 disagreements, and 95% of the calls left unresolved on private-ts are declared outside the repository (JavaScript built-ins and npm packages, mostly zod). `resolve.typescript.checker: fill` (decisions 546, 542) adds what remains: +32 call edges on private-ts and +439 on cpg, 47 of 47 sampled edges right (M-RESOLVE-ts-checker). Default off pending the owner; receiver-type edges wait for EVAL_TYPE (U8.1.2).

### A7 — Dead code and change impact
- **Enables:** unused functions, classes and exports; "what breaks if I change this" (transitive callers and importers); the path between two symbols.
- **Delivered so far:** change impact, as `cpg impact` (uses of the uncommitted changes or of a named target, with the unlinked calls that could be uses listed apart) and as path_between's impact view over MCP.
- **Delivered by:** new `cpg analyze` rules over configured entry points (program mains, handlers, exported package surfaces). Stories are written when A6 lands (DL-2).
- **Why after A6:** with a third of calls linked, most dead-code findings would be false.
- **Demo:** the dead-code list on the baseline workspace, sampled by the owner for precision.

### A8 — Architecture metrics
- **Enables:** the module dependency graph, coupling and cohesion, communities, centrality and betweenness (`00-charter.md` §1).
- **Delivered by:** U10.2.1 (overlay job: TARGETS, DEPENDS_ON, COMMUNITY, off the hot path; DL-8). Since G1a and G1b (decision 355c), centrality and communities are computed on read as analyze rules, and the stored overlay stays reserved.
- **Open:** layer rules ("`packages/*` must not import `apps/*`") as an analyze rule. Persisted layer rules are a v1 non-goal (`00-charter.md` §6); this needs an owner decision first.
- **Demo:** a community list with cohesion scores in the inspector.

### A9 — Agents
- **Enables:** coding agents ask callers, callees, impact and findings through at most 12 read-only MCP tools, every answer stamped with freshness.
- **Delivered by:** U10.1 (`apps/mcp`); findings becomes one of the analytics tools AM-3 leaves open.
- **Demo:** Claude Code connected to `cpg mcp` answers "who calls X" and "what breaks if I change Y" on the baseline workspace.

### A10 — Control and data flow inside a function
- **Enables:** what can run after a statement; unreachable code; which branch decides whether a statement runs; which assignment reaches a use; use before assignment; a literal condition that is always true or false; a function whose every path raises. These are the questions a code property graph adds over a call graph (ND-14, owner decisions 209 and 216).
- **Delivered by:** U11.1 (schema version 5: the statement tier's names, ids and a measured spike), U11.2 (Python CFG; the extractor writes it from schema version 6), U11.3 (dominators, computed from the stored CFG on demand per owner decision 229a, and control dependence, which the extractor writes from schema version 7), U11.4 (statement-level REACHING_DEF), U11.5 (TypeScript), U11.6 (`cpg analyze` flow rules, MCP flow tools).
- **Budget:** on by default only while indexing yggdrasil stays within +50% in time and peak memory; `tiers.cfg: false` returns the graph without the tier.
- **Demo:** the unreachable-code and use-before-assignment report on the baseline workspace, read by the owner for false positives.

### A11 — Data flow across functions, and taint
- **Enables:** where a parameter's value goes in its callers and callees; whether configured sources reach configured sinks without a sanitizer.
- **Delivered by:** U11.7, designed in its own unit once A10 is measured. Its precision follows call resolution (A6): an unresolved call never invents a flow.
- **Demo:** a source-to-sink finding on a planted fixture, then on the baseline workspace.

## Known gap: calls and flow inside nested functions

A call graph's job is to record every call a function makes, including calls made from functions defined inside it. Callbacks, local helpers and handlers are ordinary code in both languages. Today the graph misses some of them, so this is open work, not a design limit to keep.

**Calls missing from the call graph.** These calls get no CALL node, so they have no CALLS edge and are absent from callers, callees, impact, dead code, centrality and communities:

- TypeScript: calls in a function declared inside an inline function or block that is not itself inside a function and has no METHOD (an array element's arrow, a top-level `if` block, a top-level class field's arrow) and in everything inside one; calls in a nested class's static blocks and field values (the functions a field holds are walked, and so are class expressions, in functions since loop 13 decision 591 and at module level since loop 13 decision 617). Measured with the TypeScript compiler on 2026-12-10: none on cpg's own source. Every function nested inside a function at any depth, in a block or callback there, and every method of a class declared inside a function, has a METHOD since sprint 9N2 (decision 399; 410 calls gained on cpg's own source). An object-literal function member (`defineItem({ run() {} })`, `return { async fetch() {} }`), at module level or in a function, has a METHOD with its own calls and statement tier since unit A1 (decision 415), and so does a function passed as a call or `new` argument (`describe('x', () => {})` gives `METHOD:describe()`) or an IIFE (`$iife`) since unit A2a (decision 416); returned functions, class-field arrows, JSX attribute arrows and assignment values are still inline functions whose calls count for the enclosing METHOD or MODULE and whose control structures are dropped (unit A2b).
- TypeScript: calls in a parameter's decorator, and in a class's `extends` clause. A parameter default's calls are the function's own since loop 13 decision 622, in JavaScript too.
- JavaScript: no function, class or function-valued `const` declared inside a function or block is walked, so none of their calls are CALLs.

**Flow inside nested and JavaScript functions.** JavaScript functions, nested ones included, have the statement tier since loop 13 (sprint 13N, loop 13 decision 589), by the TypeScript reader's rules and checked by `ts-tier:oracle --javascript`; a function that holds a `using` declaration has none yet. Python's nested functions have the tier since sprint 9N3 (decision 402): every nested METHOD on yggdrasil and the Python 3.12 stdlib has it on 2026-12-10, checked by lifting each to module level. TypeScript's and TSX's nested functions (those with a METHOD) have the tier since sprint 9N1 (decision 396), and the deeper shapes since sprint 9N2 (decision 399): every nested METHOD on the cpg repo and yggdrasil has it on 2026-12-10, checked by `ts-tier:oracle`; the module-level shapes above get it when they get a METHOD.

**What closing it needs:**

- Every function the extractor can name, at any depth, is a METHOD whose calls are CALLs IN_SCOPE to it, with ids that never move an existing id. Calls are never handed to the nearest enclosing METHOD instead.
- Every METHOD with a body gets the statement tier by the same rules as a top-level one.
- Until then, findings say what they could not see: the flow rules count a METHOD with no body apart from one whose body was skipped, and graph findings report the share of calls they rest on (trust rules, below).
- The TypeScript compiler oracles (`ts-tier:oracle` and the per-METHOD CALL-set check) cover nested functions, with zero diff for every shape not named as a gap.

## Known gaps after the Joern benchmark (2026-12-23)

In the 2026-12-23 benchmark run (master `69281a5`), cpg's correct call links are at least Joern's on all 17 corpus projects: 144,555 against 101,530, with a blind audit agreeing on the winner 97.8% of the time (`docs/evals/*/2026-12-23`). The goal of decisions 486 and 490 is met. The work below is what remains. Each item is open work, not a design limit to keep.

The rule for every item is owner decision 502: a call whose target can be determined from the source and is left unlinked counts as a wrong answer. A guess is never linked. A call is refused only when its target cannot be determined.

Sizes are measured counts from the benchmark runs and the sprint reports, or estimates where marked "about". "One project" means one corpus project.

### 1. Wrong links (fix first)

A wrong link is worse than a missing one, so these come before any new links. None changes the benchmark totals much; each is a false answer master gives today.

- **An overload chosen by a string argument.** `client.on('message', h)` links the signature declared for `'close' | 'error'`, not the one for `'message'`. The overload has to be picked by the literal argument's type. Seen in 1 graded sample.
- **A method replaced on the prototype.** After `X.prototype.m = f`, a call `x.m()` still links `X#m`. Found by sprint 12P's Node oracle (planted program c24); 0 in the corpus.
- **Narrowing the graph does not follow.** After `this.p.mustBeS()` with `asserts this is S`, a call `this.p.m()` links the declared type's `m`, not `S`'s. The same holds for `this instanceof D` and `constructor === S`. 0 in the corpus.

### 2. Calls left unlinked that could be linked

- **Python lazy module exports** (BMO-261). A package that exports names through a module-level `__getattr__` leaves their importers unlinked: about 439 class calls and 574 constructor calls in one project. The largest Python gap.
- **Calls through callback and interface-typed parameters.** `observer.next(v)`, `handler(req)` or `options.onFinish()`, where the parameter's declared type or its only caller fixes the target. This is the main source of the calls only Joern links in three TypeScript and Python projects. Not yet sized.
- **Calls in a class declared inside a function.** Its static blocks and field values have no CALL node, but for the functions a field holds (loop 13 decision 591): at most the 1,041 calls (972 in one project) counted before those were walked. See the nested-functions gap above.
- **Objects built from literals.** An object literal returned by a function (about 310 calls), and a class field given an object literal (about 85).
- **A type test on a plain variable.** `if (x instanceof S) x.m()` is held back because the test is read over the whole scope, not the branch: 328 calls. The TypeScript checker agrees on 322 of them.
- **Builtin calls in a workspace with script-mode files.** Decision 427 refuses builtin answers when a script-mode `.js` file exists. Decision 520c says such files add no globals, so the refusal can go: about 310 calls.
- **Smaller shapes.** `let f = function () {}` (about 71 calls); `self.f.m()` leftovers (about 34); `import.meta.hot.*` calls typed by ambient declarations (12 of 30 sampled in one project); files reached through a symlink are not walked (26 calls in one project); `arr.forEach(fn, this)` with `this` as the callback's receiver (2).
- **Override candidates in TypeScript and JavaScript.** A call through a base-typed receiver should list the subclasses' overrides as candidates, as Python does since sprint 12F.
- **Candidate order.** An ambiguous call's candidates are written sorted by name, so the rule's primary answer is often not first, and a grader that reads the first candidate counts it as partly right. The primary answer should come first.
- **Library calls** (owner decision 507). About 251,000 calls into the standard library, builtins and dependencies have a determinable target and are not linked. Sized from typeshed for Python and the `lib` and `node_modules` declaration files for TypeScript. A phase of its own, after the items above.

### 3. Definitions not recorded

- **Functions named through an expression.** A function assigned through `?:`, `??` or `||`, or written as a parameter's default value, has no METHOD: 13 of 30 sampled in one project and 19 of 30 in another, plus 4 of 30 in a third.
- **TypeScript ambient types.** Interfaces inside `declare global` and `export declare class` have no TYPE_DECL. With the members of an `export namespace` block, which are read since loop 13's sprint 13Y-a, they were 16 of 30 sampled in one project and 3 of 3 in another.
- **Python lambdas as dataclass field defaults.** The field's name names the lambda, but it has no METHOD: 3 of 30 sampled.
- **Python class-decorator bodies** (low). Reading what a class decorator does to the class gains about 16 calls for about 380 lines; a patch is kept in sprint 12M's report.

### 4. Tooling

- **The nightly Resolver harness fails.** The scheduled workflow has failed every day since at least 2026-12-09: `python-hazards` and `python-layered` report FAIL with 0 disagreements. Not investigated.

## Order

```
A0 → A1 → A2 → A3 → A4 → A5
           └─────────── A6 → A7 → A8 → A9
           └─────────── A10 ──────────────→ A11 (after A6)
```

A2 needs only A1. A3 widens A1 and A2. A9 reads through A4's store. A7 needs A6. A5 and A6 are independent. A10 needs only A0's declarations and runs beside A3 (owner decision 216); A11 needs A10 and A6's call recall.

In unit terms: U6c.2, U6c.3, U6d, U6b, U5, U7, U8, U9, A7's rules, U10.2, U10.1, U10.3; U11 runs beside them in its own lane. The amendments in `07-milestones.yaml` record the changes from the original order.

## Trust rules for findings

- A rule ships with a fixture holding planted violations **and** planted near-misses; precision comes first.
- A finding that depends on resolution says so: when the edges it needs are unresolved, the report counts them instead of guessing.
- Thresholds are configuration; their defaults are proposed with measured evidence and set by the owner.
