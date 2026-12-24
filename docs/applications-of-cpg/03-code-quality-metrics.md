# Code-quality metrics from the graph

**Status:** proposal, 2026-12-23. Nothing here is a decision. A metric becomes planned work when a story in
`docs/outline/07-milestones.yaml` names it, and a new input such as git history needs an entry in
`docs/outline/02-decisions.yaml` first.

## Why

The graph already knows how the code is put together: who imports whom, who calls whom, how each function
branches and what controls each statement. Several well-studied measures of code quality fall out of that
almost for free. Paired with git history, they answer the question a developer or a coding agent most needs
answered before an edit: **how careful do I have to be here, and why?**

This document lists the measures worth computing. For each one it gives what the measure means, how to compute
it, what it runs on, what the graph has today, and what to tell the reader. It ends with the composite signals
built from them and a suggested build order.

## How to read the status tags

| tag | meaning |
|---|---|
| **BUILT** | Computed today by a `cpg analyze` rule or written by the extractor (commit `3e3bb74b`). |
| **PARTIAL** | The inputs or part of the computation exist; the number is not reported, or covers only part of the scope. |
| **NEW** | The graph holds the inputs; nothing computes it yet. |
| **NEW + INPUT** | Needs data the graph does not hold yet (git history, member-access edges, tests in the index). |

## The graphs the metrics run on

Each metric names one of these. The first two already exist as projections in
`packages/engine/src/analyze/projection.ts`, built on read and stored nowhere.

| graph | nodes | edges | today |
|---|---|---|---|
| **module graph** | MODULE | resolved IMPORTS reduced to module→module, whole-module imports included | `moduleGraph` |
| **function graph** | METHOD, TYPE_DECL | CALLS and REFERENCES (a function used as a value) | `functionGraph` |
| **weighted module graph** | MODULE | imports + damped cross-file calls + damped INHERITS_FROM | `community-map.ts` |
| **package graph** | PACKAGE (from MANIFEST, DECLARES_PACKAGE) | module edges whose ends fall in different packages | NEW (`community.ts` already maps a module to its package) |
| **class graph** | TYPE_DECL | INHERITS_FROM, USES_TYPE, CALLS between methods of different classes | NEW |
| **intra-method graphs** | STATEMENT, CONTROL_STRUCTURE, RETURN | CFG, CDG, REACHING_DEF | written by the extractor (U11) |
| **change graph** | FILE (later METHOD) | "changed in the same commit", weighted by count | NEW + INPUT (git) |

The rules that apply throughout (see **Principles** at the end) are: deterministic, checked against networkx or a
written reference, ranked by percentile within the workspace, and always shown with how much of the graph
around the node was resolved.

---

## 1. Architecture: what the parts are

### 1.1 Community detection, at two levels — PARTIAL

- **What.** Groups of modules that use each other much more than they use the rest. At the **workspace** level
  the groups are the de facto packages and services, whatever the directories say. Inside one **package**, the
  groups are its de facto internal components, which show whether it has internal architecture or is one
  tangle.
- **How.** Deterministic Louvain (`louvain.ts`: integer gains, ties broken by node index, each community split
  into its connected parts). Run once on the whole weighted module graph, then once per package on the edges
  with both ends inside it. The function graph can be partitioned the same way to find components inside a
  large module.
- **Today.** `community` (an analyze rule) partitions the module graph and optionally the function graph, and
  reports cohesion per community. `community-map` partitions the weighted module graph for the graph view, once
  for the whole workspace and once per package of 8 or more modules. It leaves out re-export barrels and
  "foundation" modules (imported by almost everything), which would otherwise glue every group together. The
  COMMUNITY node and MEMBER_OF edge are reserved in the schema, with `level`, `projection` and `edge_basis`
  properties, but are not written.
- **Missing.** Communities are not written to the store, so Cypher and MCP cannot ask "which community is this
  in". There is no hierarchy above two fixed levels, and nothing compares the communities with the declared
  packages (see 7.6).
- **Tell the reader.** "This module belongs with `X`, `Y` and `Z` (the community's top members by degree), most
  of which live in package `P`." A label is always deterministic (the top members' names), never written by an
  LLM (VD-15).

### 1.2 Modularity (Q) — PARTIAL

- **What.** How much better a partition is than chance:
  `Q = (1/2m) Σ_ij [A_ij − k_i k_j / 2m] · δ(c_i, c_j)`.
  It runs from about −0.5 to 1. Above 0.3 there is real structure (Newman's floor); below it the groups are
  noise.
- **Today.** `community-map` computes Q and hides a partition below 0.3 (`CLEAR_MODULARITY`). The number is never
  shown.
- **Proposal.** Report Q for the workspace partition and for each package's partition. A **package Q** below 0.3,
  in a package large enough to partition, is a finding: the package has no internal modules to speak of, and
  every file talks to every other. Track Q over time, because a falling Q is architecture eroding.

### 1.3 Cohesion — BUILT (per community)

- **What.** Of the edges touching a group, the share that stay inside it: `inside / touching`, counting
  undirected pairs. 1.0 means sealed and 0.5 means as much traffic leaves as stays.
- **Today.** `community` reports it per community, as the COMMUNITY schema asks: compute and show it before any
  community gets a label.
- **Proposal.** Compute it for declared groups too: each package, each directory and each class (as the share
  of its methods' calls that stay in the class). Cohesion of a **declared** package next to that of its
  **detected** community is the clearest "is this package real?" signal we have.

### 1.4 Conductance — NEW

- **What.** How leaky a group's boundary is relative to its size:
  `φ(S) = cut(S, S̄) / min(vol(S), vol(S̄))`, where `vol` is the sum of degrees. It runs from 0 (sealed) to 1 (all
  boundary). Cohesion is the share that stays in; conductance is the boundary scaled by the smaller side, so it
  does not reward a group just for being big.
- **Runs on.** The same weighted module graph and partitions as 1.1.
- **Tell the reader.** A package or community with high conductance is not a unit: changes in it are likely to
  ripple out. Rank packages by conductance to find the ones whose boundary is doing no work.

---

## 2. Inside a function: how hard it is to read and change

### 2.1 Cyclomatic complexity — BUILT

- **What.** McCabe: 1 plus the decision points. It is a lower bound on the number of test cases needed to cover
  every branch.
- **Today.** `METHOD.cyclomatic_complexity` is written by the extractor (`extract/src/cfg/complexity.ts`) from
  the CFG's CONTROL_STRUCTUREs (if, elif, loops, catch, a case that can fail to match) plus `&&`, `||`, `??`,
  ternaries and comprehension clauses. Every decision counts, reachable or not.
- **Tell the reader.** It shows the testing burden. Above 10 is McCabe's line; but rank by percentile in the
  workspace first, because a parser or an interpreter legitimately runs high.
- **Caveat.** A flat 20-case `switch` scores the same as 20 nested `if`s. Cognitive complexity (2.2) is the fix
  for that.

### 2.2 Cognitive complexity — BUILT

- **What.** SonarSource's measure (G. Ann Campbell, 2017) of how hard a function is to **understand**. It adds +1
  for each break in linear flow (`if`, `else if`, `else`, a ternary, a `switch` once, each loop, `catch`, a jump
  to a label, recursion, and each run of like boolean operators: `a && b && c` is one). Each of these, except
  `else`/`else if`, adds a further +1 for **each level it is nested in**. A `switch` counts once, not per case.
- **Today.** `METHOD.cognitive_complexity` and `METHOD.max_nesting_depth` are written by the extractor in the walk
  that gives the cyclomatic number (`extract/src/cfg/complexity.ts`), for Python, TypeScript and JavaScript. The
  expected values are the published examples. A function with no statement tier has none of the three, never 0.
- **Two departures from the paper.** Each nested function that is a METHOD has its own number, from nesting 0,
  and adds nothing to the function around it (SonarJS counts so too). Recursion is not in the property, because
  one file cannot show it: the rule adds its +1 from resolved CALLS and says so.
- **The rule.** `cpg analyze`'s `complexity` (`info`) lists the 25 highest above 15, each with its cyclomatic
  number, nesting, lines, rank and percentile in the workspace. Committed bundles and vendored directories are
  left out and counted. Graded on the benchmark corpus: `docs/evals/analytics/complexity/`.
- **Tell the reader.** It is the readability cost, and the better default for "this function needs
  splitting". Sonar's default limit is 15.

### 2.3 Control-dependence depth (CD depth) — BUILT (off by default)

- **What.** For each line, the number of distinct decisions that decide whether it runs: those it is transitively
  control-dependent on, itself not counted. A function's CD depth is the highest number of its lines, and the mean
  is kept too. The ones that do not stand around the line are its **hidden** conditions.
- **Why it differs from nesting depth.** Nesting is syntactic. A function written with guard clauses
  (`if (!x) return; if (!y) return; doWork()`) has nesting 1 but `doWork` is controlled by two decisions. A
  `try` deep in a loop with a `break` can control lines that are not inside it. CD depth measures
  **semantic** nesting: how many conditions a reader must hold in their head to know a line runs. Code that
  "looks flat" but scores deep is code where an early return is easy to break.
- **Runs on.** The stored CFG, on demand in the analyze layer (`packages/engine/src/analyze/conditions.ts`, which has
  the rules in full), by the method of Ferrante, Ottenstein and Warren. **Not on the stored CDG**, which keeps its own
  documented meaning. The CDG has an edge for every raise that a call in a `try` could make, and it follows a loop
  from one round into the next. A reader does not count those: a `try` is one decision, and only for a line that a
  handler can skip or that only a handler leads to; a loop is read one round at a time; an `else if` chain or a
  `switch` is one decision.
- **The rule.** `cpg analyze`'s `cd-depth` (`info`) names one line of a function: a line that does something, that at
  least 4 hidden conditions decide, and that a `return`, `break` or `continue` inside another block can skip. The
  message gives the conditions, the lines of the exits, and the function's CD depth beside its nesting. Functions
  above `complexity`'s floor are left out and counted. **It is off by default:** two graders found 7 of 20 random
  findings worth reading, below the 60% asked for (`docs/evals/analytics/cd-depth/`).
- **Tell the reader.** "6 conditions decide whether line 84 runs, 4 of them not around it", at the line. Depth goes
  with cognitive complexity in most functions, so as a ranking it says little that `complexity` does not. What it adds
  is the line and its exits.

### 2.4 Other per-function numbers worth surfacing

| metric | status | from |
|---|---|---|
| parameter count | BUILT (`METHOD.params_count`, `size` rule) | extractor |
| lines of code | BUILT (the lines of the METHOD's `range`; the reserved `METHOD.loc` is not written, only `FILE.loc`) | extractor |
| max nesting depth | BUILT (`METHOD.max_nesting_depth`, `complexity` rule) | syntax walk with 2.2 |
| **essential complexity** (McCabe): the cyclomatic number left after collapsing every single-entry, single-exit structure. 1 means fully structured; higher means `break`, `continue` or an early exit inside a loop tangle the flow | NEW | CFG |
| **data-flow complexity**: def-use pairs per method (REACHING_DEF edges), and the longest live range of a variable in statements | NEW | REACHING_DEF |
| **returns and raises**: exit points per method | NEW | CFG edges into METHOD_RETURN |

---

## 3. Coupling and position: how much the rest depends on it

### 3.1 Fan-in / fan-out — BUILT

- **What.** Fan-in is how many distinct things depend on this; fan-out is how many it depends on. Module fan-in
  counts the modules that import it. Method fan-in counts its distinct callers plus those that use it as a
  value. Method fan-out counts the distinct symbols it calls.
- **Today.** The `hub` rule reports module and method fan-in and fan-out above configured thresholds.
- **Tell the reader.** High fan-in: a change here reaches many callers, so keep its contract stable and its
  tests strong. High fan-out: it knows too much and breaks when any of its dependencies changes. Both at once is
  a god object.

### 3.2 PageRank — BUILT

- **What.** Importance that flows along dependencies: a module is important if important modules depend on it.
  α = 0.85, as networkx.
- **Today.** The `centrality` rule computes it over the module and function graphs, checked against networkx.
- **Tell the reader.** It catches the **transitively** load-bearing code that raw fan-in misses: a module
  imported by only three others, each of which is imported by everything.

### 3.3 Betweenness — BUILT

- **What.** The share of shortest paths between other pairs that pass through this node (Brandes, normalized).
- **Today.** The `centrality` rule computes it, exact, over both graphs.
- **Tell the reader.** These are brokers. A high-betweenness module sits between parts of the system that would
  otherwise not touch: an adapter, a facade, or an accidental bottleneck. High betweenness with low cohesion in
  its community usually means a misplaced module.
- **Caveat.** Exact Brandes is O(nm). It is fine for the module graph. On the function graph of a large
  workspace, sample sources (k-source approximation), with the sample fixed by node index so it stays
  deterministic.

### 3.4 Edge betweenness — NEW

- **What.** The same measure for an **edge**: how many shortest paths use this import or call. Girvan–Newman
  removes the highest-betweenness edge repeatedly to split a graph into communities.
- **Why it is worth having alongside Louvain.** It names the **specific dependency** that holds two parts
  together. "Package A and package B are coupled" is not actionable. "Coupled mainly through
  `a/sync.ts → b/internal/cache.ts`" is: that edge is the seam to put an interface on, or the import to remove.
- **Runs on.** The module graph, read as undirected (as Louvain reads it). Brandes gives edge betweenness in the
  same pass as node betweenness, so it costs almost nothing beyond 3.3.

### 3.5 Articulation points and bridges — NEW

- **What.** An articulation point is a node whose removal disconnects the undirected graph. A bridge is the edge
  version. Biconnected components are the pieces between them. Tarjan computes all three in one linear DFS.
- **Tell the reader.** These are single points of structural failure: the one module through which a whole
  region of the code is reached. Breaking an articulation point (a rename, a bad refactor, a circular-import
  crash) cuts everything on the far side. They are good places for strong tests and stable interfaces.
- **Directed refinement.** In the call graph, **dominators** from an entry point are the functions every path
  from that entry must pass through. The dominator tree from each entry (CLI `main`, route handlers, exported
  API) shows what a request cannot avoid.

---

## 4. Package design: Martin's metrics

Robert C. Martin's package metrics. The unit is a **package** (PACKAGE from manifests). The same formulas also
work per directory and per detected community, and comparing the three is informative.

### 4.1 Instability (I) — NEW

- **What.** `Ca` (afferent) counts the modules **outside** the package that depend on modules inside it. `Ce`
  (efferent) counts the modules outside that it depends on. `I = Ce / (Ca + Ce)`. 0 means maximally stable
  (everyone depends on it, it depends on nothing); 1 means maximally unstable.
- **Stable Dependencies Principle.** Dependencies should point toward stability: `I(importer) > I(imported)`.
  Each module-graph edge across packages that goes the other way is a **finding**: a stable package depends on
  a volatile one, so the volatile one's churn propagates into code everyone relies on.

### 4.2 Abstractness (A) — NEW

- **What.** `A = abstract types / all types` in the package.
- **Counting from the graph.** Abstract types are TYPE_DECLs of `kind` `interface` or `protocol`, and classes
  with at least one `bodiless` METHOD (a TypeScript or C# abstract member). Concrete types are the other
  classes and dataclasses. `type_alias` and `enum` count in neither.
- **Gap.** Python ABCs (`class X(ABC)` with `@abstractmethod`) are not recorded as abstract. `base_names` shows
  `ABC`, but decorators are not read. Python's duck typing also makes A weak there. Report A only for packages
  with enough types to mean something (≥ 5), and mark Python-only packages as low-confidence.

### 4.3 Distance from the main sequence (D) — NEW

- **What.** `D = |A + I − 1|`, from 0 (on the line A + I = 1, balanced) to 1.
- **Zones.** The **zone of pain** (A ≈ 0, I ≈ 0) is concrete and depended on by everyone, so it is hard to
  change. It is fine for stable utilities and painful for anything still evolving: cross it with churn (6.2). The
  **zone of uselessness** (A ≈ 1, I ≈ 1) is abstractions nobody implements or uses.
- **Tell the reader.** Plot packages on A against I. Of all the pictures here, this one is the easiest for a
  team to act on.

---

## 5. Core or periphery: how foundational is this? — NEW

The question is: if this breaks, does the whole application break, or one corner of it? No single classic
metric answers it, but three graph measures together do. All three run on the module graph (and the package
graph for a coarser view).

### 5.1 Reverse reach (blast radius)

- **What.** The share of the workspace's modules that **transitively** import this one:
  `reach(v) = |ancestors(v)| / (N − 1)`. It is the most direct answer to "how many things could this break".
- **How.** Condense SCCs (an import cycle is one node), then count ancestors in the DAG with bitsets: one
  reverse-topological pass, which is fast enough for tens of thousands of modules.
- **Workspace version.** The mean of the forward reach over all modules is MacCormack's **propagation cost**:
  the average share of the system a change can touch. It is one health number for the whole workspace; lower is
  more modular. Track it over time.

### 5.2 Layer (dependency depth)

- **What.** In the SCC-condensed DAG, `layer(v) = 0` when v imports no workspace module, else
  `1 + max layer(imports)`. Layer 0 is the foundation (types, utilities, the model). The highest layers are the
  entry points (CLIs, apps, scripts, tests).
- **Tell the reader.** It is the architectural height. Combined with reach it separates "foundational", meaning
  low layer and high reach, from "shared leaf", meaning low layer and low reach: a helper only one corner uses.

### 5.3 k-core number

- **What.** Read the module graph as undirected. The k-core is the largest subgraph in which every node has at
  least k neighbours inside it, and a node's core number is the largest such k. High-core modules form the
  densely interlinked centre; core 1 is the dangling fringe.
- **Why both this and reach.** Reach follows direction (who depends on whom); the core number measures
  entanglement regardless of direction. A module can have high reach but a low core number (a clean utility
  everyone imports) or the reverse (part of a tangle that nothing outside uses).

### 5.4 The combined label

Classify each module, and roll up to packages, as one of four kinds. The cut points are percentiles in the
workspace, so the label adapts to the codebase.

| ring | reach | layer | core | what it means for an edit |
|---|---|---|---|---|
| **foundation** | high | low | any | Everything stands on it. Change the contract only deliberately; run the whole suite. |
| **core domain** | mid–high | mid | high | The business logic everything routes through. Review carefully. |
| **periphery** | low | high | low | An app, a script, a handler, an adapter. Changes stay local. |
| **isolated** | ~0 | any | 0–1 | Nothing reaches it; check whether it is dead (`unused-function`, 7.7). |

`community-map` already detects one extreme ("foundation": more importers than a threshold) so that it can leave
it out of partitioning. This label generalizes that test.

---

## 6. Change history: turnover and risk — NEW + INPUT (git)

The graph describes the code as it is now. Git records how it got there. Most of the predictive power for
**where the next bug will be** comes from combining the two. Code that is complicated, changes often and is
depended on widely is where defects cluster (Nagappan & Ball 2005; Tornhill, *Your Code as a Crime Scene*).

### 6.1 Turnover (churn)

Per FILE, over a window (default 90 days; also all-time):

- **commits:** the number of commits touching the file, followed across renames.
- **relative churn:** `(lines added + lines deleted) / loc`. Nagappan & Ball found this to predict defects
  better than absolute churn.
- **recency-weighted commits:** each commit weighs `2^(−age / half-life)` with a 30-day half-life, so a file
  changed every week now outranks one that changed a lot two years ago.
- **fix commits:** commits whose message matches `fix|bug|revert|hotfix`. This is a heuristic, so label it as
  one.

**Method-level churn** is worth having but costs more. Compute it only for candidates (the top decile of
complexity or centrality), by mapping each commit's diff hunks to the METHOD's `range` (`git log -L` does this
per function), and cache the result by `body_hash`.

**Source.** One `git log --numstat --follow` pass, or `--name-only` with a separate numstat pass, read once and
then updated incrementally from the last indexed commit. This is a new input to the engine. It needs a decision
entry, an opt-in flag, and a clear answer for a workspace that is not a git repository (the metrics are absent,
not zero).

### 6.2 Hotspot

- **What.** `hotspot(m) = pct(complexity(m)) × pct(churn(m))`, using percentiles in the workspace so that the
  two scales are comparable. Complexity is the sum of cognitive complexity (or cyclomatic until 2.2 lands)
  over the file's methods, or the method's own value for method-level churn.
- **Picture.** A scatter plot with complexity on one axis and churn on the other. The top-right quadrant (high
  complexity, high churn) is where to spend refactoring time. Top-left (complex but stable) can often be left
  alone. Bottom-right (simple but busy) is usually configuration or glue, and fine.

### 6.3 Risk

- **What.** `risk(m) = hotspot(m) × pct(reach(m))`, optionally also × `pct(PageRank)`. A hotspot that is also
  foundational is where a bug both is **likely** and **spreads widely**.
- **Tell the reader.** This is the headline number for an agent about to edit: "**high risk**: complex
  (cognitive 34, 96th pct), changed 19 times in 90 days (98th pct), reached by 41% of modules. Run the full
  suite; prefer a small diff." Always show the parts, never only the product.

### 6.4 Co-change coupling (logical coupling)

- **What.** For two files, the share of the commits touching either that touch both:
  `support(a,b) = commits(a∧b)`, `confidence(a→b) = commits(a∧b) / commits(a)`. Keep only pairs with support
  of at least 5.
- **Why this is the most valuable cross of graph and git.** A pair that **co-changes strongly but has no path in
  the module graph** is a hidden dependency: a duplicated rule, a protocol shared by convention, a config key
  read in two places, a client and server of one API. The graph cannot see it, and the history can. Report each
  such pair as a finding: "these change together 80% of the time but neither imports the other".
- **Inverse.** A strong graph edge that never co-changes is a stable interface working as intended.

### 6.5 Ownership

- **What.** Per file: distinct authors in the window, and the top author's share of the changed lines.
- **Why.** Code touched by many minor contributors has more defects (Bird et al., "Don't Touch My Code!",
  2011). For an agent, this means checking the file's conventions carefully, because there is no single owner
  whose style holds the file together.
- **Privacy.** Report counts and shares, never names, unless the user asks for names.

### 6.6 Interface volatility

- **What.** How often a file's `interface_hash` (its exported surface: names, kinds, signatures) changes across
  commits, as opposed to its body.
- **Tell the reader.** A high-fan-in module with a volatile interface makes all its importers churn. It is the
  change-history form of the Stable Dependencies Principle (4.1).

---

## 7. Other measures the graph supports

| # | metric | what it says | runs on | status |
|---|---|---|---|---|
| 7.1 | **LCOM4** (lack of cohesion of methods) | The connected components of a class's methods, joined when they share a field or call each other. More than 1 means the class is several classes. | DECLARES, CALLS, member reads and writes | NEW + INPUT: the graph has field writes but no per-method member-read edge yet |
| 7.2 | **CBO, RFC** (Chidamber & Kemerer) | Coupling between objects: the distinct other classes a class uses. Response for a class: its methods plus everything they call. | class graph | NEW |
| 7.3 | **DIT, NOC** | Depth of the inheritance tree; number of direct subclasses. A deep hierarchy is fragile, and a base with many subclasses should be stable. | INHERITS_FROM | NEW |
| 7.4 | **import cycles** | Strongly connected components of two or more modules, with load-time and type-only cycles kept apart. | module graph | BUILT (`import-cycle`) |
| 7.5 | **recursion cycles** | SCCs of the call graph: mutual recursion across modules is a design smell, and a self-call is usually fine. | function graph | NEW |
| 7.6 | **declared vs detected architecture** | How closely the detected communities (1.1) match the declared packages and directories: adjusted mutual information over the whole workspace; per module, a **misplaced module** is one whose community mostly lives in another package. | communities, PACKAGE, DIRECTORY | NEW |
| 7.7 | **dead code** | Functions nothing calls or reads, unused dependencies, undeclared dependencies. | function graph, manifests | BUILT (`unused-function`, `unused-dependency`, `undeclared-dependency`) |
| 7.8 | **unused exports** | Exported functions that nothing in the workspace uses and that no code outside is meant to use. They are a candidate for removal or for narrowing, and they inflate the public surface. Exported classes, types and values are not judged yet. | IMPORTS, DEFINES, `exported`, MANIFEST.entries, the tests' imports | BUILT for functions (`unused-function`, `exported`) |
| 7.9 | **layering violations** | Edges that point up the layers (5.2) against a declared or inferred order, and deep imports into another package's internals (`pkg/src/internal/...` rather than its entry point). | module graph, PACKAGE | NEW |
| 7.10 | **public API surface** | Exported symbols per package, and their share of all its symbols. | `exported`, SYMBOL | NEW |
| 7.11 | **test reach** | Whether a test reaches a function, and from how many call hops away. An untested hotspot is the highest-risk code there is. | function graph with tests indexed | NEW + INPUT: tests are often left out of the index; needs a config or second index |
| 7.12 | **dependency reachability** | Whether code reaches a third-party package with a known CVE, and by which path. | REQUIRES, IMPORTS_PACKAGE, function graph | NEW (an owner goal) |
| 7.13 | **flow smells** | Unreachable code, constant conditions, functions that always raise. | CFG | BUILT (`unreachable-code`, `constant-condition`, `always-raises`) |
| 7.14 | **size smells** | Long parameter lists, large classes, large modules. | METHOD, TYPE_DECL, MODULE | BUILT (`size`) |
| 7.15 | **maintainability index** | A single 0–100 score. The classic formula needs Halstead volume (token counts), which the graph does not keep, so we would have to approximate it from cyclomatic complexity and LOC. | METHOD | NOT RECOMMENDED: opaque and hard to act on; show its parts instead |

---

## 8. Confidence: every number says how much it can be trusted — BUILT (`hub` and `centrality`, function rows)

A metric over a graph is only as good as the edges. An unresolved call is a missing edge. Fan-in, fan-out and
reach read **low** where resolution is poor, and they read low silently. PageRank and betweenness can read
**higher or lower**: PageRank sums to 1, so an edge missing elsewhere lifts a node.

**What is built** (loop 14 decisions 657 and 658; `packages/engine/src/analyze/confidence.ts`). A function's or
class's row says what its own neighbourhood leaves open:

- **Fan-in, in-degree:** the callers known, against the further callers whose unresolved calls write its name and
  could reach it.
- **Fan-out, out-degree:** the callees known, against the names its own unresolved calls write that a function, a
  class or a field of the workspace has. A call on a `Map` has no answer either, but it is no callee left out.
- When what is known is under a floor (`min_resolved`, 80%), the count reads as a lower bound: "fan-in at least 80
  (distinct callers); 128 unresolved calls name it, from 103 more callers; 110 of 110 resolved calls of that name
  reach it".

A name match is a count beside the number, never an edge. This is the "never trade accuracy" goal applied to
metrics: we would rather show a lower bound, labelled as one, than a confident wrong number.

**What the evaluation changed** ([18 projects, graded by hand](../evals/analytics/confidence/2026-12-23/README.md)).
This section first asked for the share of the module's calls that resolved. That is a poor test for one function's
fan-in: it marks 96 of hub's 172 rows, 81 of them above the floor by their own callers, and misses 10 of the 25
that are under it. The share is in the data and decides nothing.

**Not yet:** module rows (an unresolved import is often a package that is not installed), communities (they keep
one note for the whole workspace), and a function that would enter hub's fan-out list with its missing callees.

---

## 9. What to put in front of the agent and the developer

The metrics are only useful where the reader already is. Four places, from cheapest to richest:

### 9.1 `cpg analyze` findings

These follow the existing rule shape: one finding per offender, at `file:line`, ranked. The new rules would be:
`complexity` (cognitive or cyclomatic above a threshold or percentile), `cd-depth`, `instability` (Stable
Dependencies violations), `main-sequence` (packages in the zone of pain or of uselessness),
`articulation-point`, `hotspot`, `hidden-coupling` (co-change without a graph path) and `misplaced-module`.

### 9.2 The edit card (MCP and VS Code)

This is one compact block for the symbol or file about to be changed, returned by an MCP tool (for example
`cpg_context(symbol)`) and shown as a hover or CodeLens in VS Code:

```
parseConfig  (packages/engine/src/config/load.ts:41)
  risk          HIGH   hotspot 0.91 × reach 0.43
  complexity    cognitive 34 (p96) · cyclomatic 19 (p93) · CD depth 7
  position      foundation · layer 1 · fan-in 23 modules · articulation point
  turnover      19 commits / 90d (p98) · 6 authors · interface changed 4×
  community     "config · loader · schema" (package @cpg/engine), cohesion 0.82
  hidden pairs  apps/vscode/src/settings.ts changes with it in 74% of commits
  confidence    96% of calls resolved
  advice        small diff; run the full suite; keep the exported signature
```

The **advice** line comes from fixed rules over the numbers, never from an LLM, so it says the same thing for
the same graph every time.

### 9.3 Workspace health summary

A few numbers per run, tracked over time: propagation cost, workspace modularity Q, the number of import cycles
and their largest size, the median and p90 of cognitive complexity, the count of hotspots in the top-right
quadrant, and resolution coverage. A trend line on these shows erosion months before anyone feels it.

### 9.4 The graph view

Colour or size nodes by any one metric (risk, ring, community, instability) and draw the A-against-I plot and
the complexity-against-churn quadrant as companion charts.

---

## 10. Principles

1. **Deterministic and checked.** As with `centrality` and `louvain`: the same graph gives the same numbers on
   every run and every store, and expected values come from networkx, a published reference or a reference
   written from the doc comment, never from the code under test.
2. **Computed on read until proven slow.** Today's analytics are computed on read and stored nowhere (decisions
   355c, 355d). Store a value only when a query needs an index on it: typed scalar properties on the node (the
   TAG note: numeric metrics stay scalars so range queries can use an index), and COMMUNITY plus MEMBER_OF
   through the overlay job.
3. **Percentiles first, absolute limits second.** Rank within the workspace. Absolute limits (McCabe 10, Sonar
   15) are a second, configurable floor so that a uniformly bad codebase still gets flagged.
4. **Show the parts.** A composite (hotspot, risk, ring) is always shown with what it was built from.
5. **No LLM in the numbers.** Labels and advice are deterministic (VD-15). An agent may explain a number; it does
   not produce one.
6. **Absent is not zero.** With no git repository there is no churn, and without tests in the index there is no
   test reach. The metric is missing and says why.

---

## 11. Suggested build order

The ordering principle is cheapest first, highest value for agents earliest, and new inputs last.

| step | what | needs | rough size |
|---|---|---|---|
| 1 | `cognitive_complexity` and `max_nesting_depth` on METHOD; CD depth, computed on demand and stored nowhere (loop 14 decision 652) | extractor walk; the stored CFG | small: the same walk as `complexity.ts` |
| 2 | Report modularity Q and conductance alongside the existing communities; add cohesion for declared packages | `community-map`, `community` | small |
| 3 | Reverse reach, layer, k-core, and the ring label; propagation cost | module graph, SCC condensation | small–medium |
| 4 | Martin's Ca, Ce, I, A and D per package; Stable Dependencies findings | package graph, TYPE_DECL `kind`, `bodiless` | medium |
| 5 | Edge betweenness, articulation points, bridges | Brandes (in `centrality.ts`), Tarjan | small |
| 6 | Per-node confidence on every metric (section 8): done for the function rows of `hub` and `centrality`; module rows and communities are left | resolve statuses | small |
| 7 | The edit card over MCP | steps 1–6 | medium |
| 8 | Git overlay: file churn, hotspot, risk, ownership | **decision entry**, git reader, incremental cache | medium |
| 9 | Co-change coupling and hidden-coupling findings | step 8 | small on top of 8 |
| 10 | Method-level churn, interface volatility | step 8, `body_hash`, `interface_hash` | medium |
| 11 | Declared vs detected architecture, misplaced modules | step 2 | small |
| 12 | LCOM4, CBO, RFC, DIT, NOC | member-access edges for LCOM4 | medium |

## 12. Open questions

- **Git as an engine input.** Is the git reader part of the engine (opt-in), or a separate overlay producer that
  writes scalar properties? The overlay fits the existing COMMUNITY pattern and keeps the engine
  git-agnostic.
- **Package boundary in a non-monorepo.** Without manifests, does a "package" fall back to a top-level
  directory, to a detected community, or to both shown side by side?
- **Python abstractness.** Should the extractor read decorators enough to mark `@abstractmethod` and ABC bases,
  or should A be reported for TS and C# only?
- **Thresholds.** Should percentiles be per language (Python and TypeScript have different complexity norms) or
  per workspace?
- **Tests in the index.** Should test reach come from indexing tests into the same graph with a flag on their
  nodes, or from a second, test-only pass?
