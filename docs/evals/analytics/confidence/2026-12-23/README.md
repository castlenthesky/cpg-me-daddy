# How far `hub` and `centrality` can be trusted, on 18 projects (2026-12-23)

A call the graph could not link is a missing edge, so a fan-in or a fan-out can read low. Sprint 14C (loop 14 decisions
645, 657 and 658) made each function row of `hub` and `centrality` say what its own calls leave open. This page asks
how many findings that changes and whether the mark is worth reading, on the 17 projects of the benchmark corpus and
this repository.

- **153 of 620 rows now read "at least":** 25 of 172 fan-in, 50 of 173 fan-out, 78 of 275 centrality.
- **The fan-in mark is useful in 12 of 18 graded cases (67%, 95% interval 44-84%).** Useful means that the real number
  is a quarter or more above the one shown.
- **The fan-out mark is useful in 12 of 20 (60%, 39-78%),** on a fresh random draw. The first version of its rule had 4
  of 23 (17%), so the rule was narrowed, and **the idea for the narrowing came from those graded rows**.
- **Python marks are the good ones:** all 7 in the fresh draw are useful, against 5 of 13 in TypeScript and JavaScript.
- **The counts are right as far as we can tell.** See "Are the numbers right?".

## Files

- `findings.csv`: the 620 function and class rows of both rules, with their confidence and message. `low` names the
  sides that are marked (`callers`, `calls`), `low_first_version` those the first version marked.
- `graded.csv`: the 67 graded sides of both draws. `shown` is the number the row prints and `real` what grading makes
  of it. In round 1 `yes` counts calls, in round 2 names. `marked_now` is `no` where only the first version marked it.
- `answers.csv`: the 416 single answers behind them, from both graders, with their reasons.

## Words

- A call **has an answer** when it is linked, or known to leave the workspace.
- **More callers**: the callers a number does not count yet whose unresolved calls write the function's name and could
  reach it.
- **More callees**: the different names a function's own open calls write that a function, class or field of the
  workspace has. **The first version** took every open call instead, a call on a `Map` or an array included.
- A side is **marked** ("at least") when `known / (known + more)` is under the floor `min_resolved`, 0.8.
- A mark is **right** when at least one caller or callee is missing, and **useful** when the number shown is under 0.8
  of the real one. The rest is noise.

## What changes meaning

| | fan-in | fan-out | centrality |
|---|---|---|---|
| rows | 172 | 173 | 275 |
| marked by the first version | 25 | 81 | 131 |
| **marked now** | **25** | **50** | **78** |
| more is left open than is known | 6 | 1 | 38 by callers, 9 by callees |

- **Order:** 52 of the 172 fan-in rows could be passed by a lower row of the same list if every candidate were real.
- **Rows that are not there:** 2,512 functions under hub's fan-in cut could pass it by their name. hub counts them in
  `skipped` and lists none: most have a common name. For 32 of them ten or more resolved calls write the name, and 80%
  or more of those reach the function.
- **Not reported by the tool:** 182 functions under the fan-out cut could pass it with their missing callees.
- PageRank and betweenness are never called a lower bound. They can be higher or lower.

### By project

Marked rows of each list, the first version's in brackets. Fan-in did not change.

| project | calls with an answer | fan-in | fan-out | centrality | under the cut, over it by name |
|---|---|---|---|---|---|
| express | 28% | 2/5 | 0/4 (2) | 9/14 (10) | 17 |
| hono | 30% | 0/10 | 6/10 (10) | 5/17 (10) | 50 |
| vite | 30% | 4/10 | 4/10 (4) | 5/14 (12) | 147 |
| tanstack-query | 36% | 1/10 | 2/10 (6) | 6/18 (11) | 259 |
| vercel-ai | 38% | 0/10 | 8/10 (8) | 5/14 (10) | 49 |
| excalidraw | 51% | 1/10 | 0/10 (6) | 3/19 (9) | 28 |
| reveal.js | 54% | 0/10 | 0/10 (6) | 3/14 (7) | 7 |
| trpc | 56% | 2/10 | 3/10 (6) | 4/17 (8) | 144 |
| zod | 61% | 3/10 | 3/10 (2) | 7/16 (8) | 127 |
| mastra | 63% | 2/10 | 8/10 (9) | 9/18 (14) | 354 |
| django | 67% | 1/10 | 3/10 (3) | 3/16 (4) | 415 |
| fastapi | 69% | 1/10 | 0/10 (4) | 1/15 (4) | 3 |
| agent-framework | 71% | 3/10 | 1/10 (3) | 4/18 (8) | 532 |
| cpg | 83% | 1/10 | 1/10 (2) | 3/13 (4) | 62 |
| pydantic-ai | 83% | 1/10 | 2/10 (2) | 1/16 (3) | 172 |
| langchain | 86% | 3/10 | 4/10 (3) | 5/15 (6) | 142 |
| requests | 89% | 0/7 | 5/9 (2) | 5/12 (2) | 1 |
| rich | 91% | 0/10 | 0/10 (3) | 0/9 (1) | 3 |

**A project's resolution rate says little about its rows.** requests has an answer for 89% of its calls and 5 of 9
fan-out rows marked; reveal.js has 54% and none. The share of a function's file is no better for fan-in: it would mark
96 rows, 81 of them above the floor by their own callers, and miss 10 of the 25 that are under it. So it is in the
data and decides nothing.

## Method

**Run.** Each project was indexed with the default excludes, which leave tests out. The rules are those of commit
`59008b7c`.

| project | commit | project | commit | project | commit |
|---|---|---|---|---|---|
| agent-framework (`python`) | b9385bb774 | hono | f6e5ce1473 | rich | 3a109ccdff |
| django (`django`) | 56b3b1bf02 | langchain (`libs`) | 628c4a870e | tanstack-query | 750e7b3168 |
| excalidraw | a0351b808c | mastra (`packages/core`) | 1c97f4e823 | trpc | a226cdbe8c |
| express | 43fca52d28 | pydantic-ai | a710693104 | vercel-ai | 2c6308e770 |
| fastapi | a11076c7e2 | requests | 76dfda3dbb | vite | b021d811b9 |
| cpg (this repository) | d8d03dde | reveal.js (`js`) | e240e17523 | zod | 4690a905c2 |

**First draw.** 40 rows marked by the first version: the 20 with the most left open and 20 at random. They have 18
marked fan-in sides and 23 marked fan-out sides. Rows read while the rule was designed are not in the random 20.

**Second draw.** After the narrowing: 20 rows at random from those marked by their callees, and 6 at random from those
that lost the mark. None of the first draw's rows is in it.

**Grading.** Both rubrics were written before their draw. A grader answers for one call or name at a time: does it run
a function of this project that is not counted yet? A packet holds the source and the call sites, but no count, rank,
draw or mark. The grade follows from the answers by arithmetic. Two graders worked apart, both Claude Opus models. The
first one also designed the rule, so only the second is independent.

| | answers | same answer | Cohen's kappa |
|---|---|---|---|
| first draw, calls that may reach the function | 104 | 104 | 1.00 |
| first draw, calls the function makes | 130 | 125 | 0.91 |
| second draw, names the function's calls write | 182 | 182 | 1.00 |

The five differences were checked in the source, and the second grader was right in each. Those are the answers used.

**One step rests on the first grader alone.** For the 23 fan-out sides of the first draw a sample of calls does not give
the number of missing callees, since many calls can have one callee. The first grader counted them over all open calls.

**One change after grading.** An out-degree also counts the functions a function reads or hands on. The first
arithmetic compared the missing callees with the called ones alone, and gave 7 useful of 23. Against the number the
row prints it is 4, the figure used here. The second draw used the printed number from the start.

## Precision

| marks | graded | right | useful |
|---|---|---|---|
| fan-in side, first draw | 18 | 12 | **12 = 67% (44-84%)** |
| of these, most left open | 9 | 7 | 7 = 78% (45-94%) |
| of these, random | 9 | 5 | 5 = 56% (27-81%) |
| fan-out side, first version, first draw | 23 | 16 | 4 = 17% (7-37%) |
| of these, still marked after the narrowing | 9 | 9 | 4 = 44% (19-73%) |
| **fan-out side, narrowed, fresh random draw** | 20 | 17 | **12 = 60% (39-78%)** |
| fan-out side, mark dropped, fresh random draw | 6 | 2 | 0 = 0% (0-39%) |

The intervals are Wilson 95%. The narrowing lost no useful mark among the 20 graded rows that it dropped (14 of the
first draw, 6 of the second). In the fresh draw 92 of 137 names the workspace has are a missing callee, and 4 of 45
other names.

### Which floor

The two sides under today's rule, by the share that is known (fan-in from the first draw, fan-out from the second):

| known share | graded | useful |
|---|---|---|
| under 0.6 | 15 | 11 |
| 0.6 to 0.7 | 8 | 7 |
| 0.7 to 0.8 | 15 | 6 |

| `min_resolved` | fan-in | fan-out | centrality | useful of graded marks |
|---|---|---|---|---|
| 0.6 | 11 | 11 | 44 | 11 of 15 |
| 0.7 | 15 | 24 | 61 | 18 of 23 |
| **0.8 (ships)** | 25 | 50 | 78 | 24 of 38 |
| 0.9 | 31 | 87 | 108 | not graded |

A floor of 0.7 would mark fewer rows and be right more often, but it drops 6 useful marks of 24. A needless "at least"
costs the reader little, and the row gives the counts either way. The floor is the owner's to set.

### Noise, by cause

- **A common name.** fastapi's `get`: 259 callers are known, and none of 6 sampled candidates of 79 more callers
  reaches it. The row also says how many resolved calls of the name reach the function.
- **A name that both the language and the workspace have.** The only open call of vite's `slash` is a string's
  `replace`, and hono's `ErrorBoundary` has `map`, `then`, `some` and `all`.
- **Few missing callees beside many known ones:** right, but not useful. mastra's `processStreamChunk` shows 65 and
  misses about 9.

## Are the numbers right?

- **By hand, before any second counter existed:** the callers and calls of 20 functions, counted from the call sites
  without seeing the engine's numbers. All 20 equal.
- **By a second counter,** written in Python from the definition: 170,052 functions and classes, 0 differences, the
  functions over the cut included. Together with the review of the tests it had found one fault first: the engine read
  a rest parameter inside a pattern as one that takes any number of arguments. That kept too many candidates and was
  fixed before grading.
- **By hand, for the narrowed rule:** 6 of 8 equal. The other two are names this page's definition leaves out and the
  hand count had in: a class of a declaration file that is not indexed, and fields of a `type X = { .. }`, which the
  graph does not hold. Such fields would add a name to 1,342 of 143,600 open calls in 8 TypeScript projects and change
  the mark of 2 of 205 rows.

## Limits

- A candidate is a call that writes the name. It is a count beside the number and never an edge.
- "At least" is no estimate, and no text says "at most": a function read as a value that could not be linked leaves
  nothing in the graph.
- A call with no name, or with the name of a parameter, a local variable or an alias, is counted as unresolved and is
  no missing callee.
- A bare call to a function declared inside another counts from the whole file. Asking that the caller stand inside
  the declaring function would unmark 1 of the 620 rows and take 137 of the 2,512 off the count.
- Module rows and `community` say nothing of their own neighbourhood yet.

The count takes 0.28 seconds on the largest graph (pydantic-ai). It changes nothing in the extractor or the schema.
