# The `cd-depth` rule on 18 projects (2026-12-23)

Does the `cd-depth` analyze rule name lines that a reader would wrongly take to run always? Sprint 14B (loop 14
decisions 645 and 651) ran it on the 17 projects of the benchmark corpus and on this repository, and graded 70
findings by hand.

- **Not often enough to be on for everyone.** Of 20 findings drawn at random, 7 are worth reading (35%, 95% interval
  18-57%). The bar for on by default, set before grading, was 60%. **So the rule ships with `enabled: false`.**
- **The refinement helped and was not enough.** It asks that an exit inside another block skip the line, and moved the
  random draw from 3 of 20 to 7 of 20.
- **As a ranking, depth repeats what `complexity` says.** Its rank correlation with cognitive complexity is 0.87.
- **The counts are right as far as we can tell**, after one fault that a hand count found. See "Are the numbers right?".

Whether to turn it on, for whom and at which floor is the owner's decision. The numbers for it are below.
**The owner has kept it off by default** (loop 14 decision 654).

## Files

- `findings.csv`: every finding with 4 or more hidden conditions, no cap. `trigger` `B` is before the refinement
  (866 rows) and `C` after it (171 rows, each also one of the 866 functions). `exits` gives each exit's line, `s` for
  silent (`return`, `break`, `continue`) or `l` for loud (`throw`, `raise`, `assert`), and how many of the line's hidden
  conditions stand around it. `listed` is `yes` for the 25 of a project that come first.
- `graded.csv`: the 70 graded findings, with both graders' grades and reasons and the hand counts.

## Words

- A line's **conditions** are the decisions it is transitively control-dependent on; their number is its **depth**.
- Its **hidden** conditions are those that do not stand around it: an exit above can skip the line.
- An exit is **buried** when it is silent and stands under two or more of the line's hidden conditions.
- **Before**: a line with 4 or more hidden conditions (`min_hidden: 4`, `min_buried: 0`).
- **After**: and at least one buried exit (`min_buried: 1`). This is what the rule does when it is switched on.

Both triggers were chosen before anything was graded.

## Method

**Run.** Each project was indexed with the default excludes, and the rule ran on the code of commit `2c8bab48`
(this repository at `a88ecd64`, which changes no count).

| project | commit | project | commit | project | commit |
|---|---|---|---|---|---|
| agent-framework (`python`) | b9385bb774 | hono | f6e5ce1473 | rich | 3a109ccdff |
| django (`django`) | 56b3b1bf02 | langchain (`libs`) | 628c4a870e | tanstack-query | 750e7b3168 |
| excalidraw | a0351b808c | mastra (`packages/core`) | 1c97f4e823 | trpc | a226cdbe8c |
| express | 43fca52d28 | pydantic-ai | a710693104 | vercel-ai | 2c6308e770 |
| fastapi | a11076c7e2 | requests | 76dfda3dbb | vite | b021d811b9 |
| cpg (this repository) | the unit's branch | reveal.js (`js`) | e240e17523 | zod | 4690a905c2 |

**Sample.** The population is every finding in all projects, with one seeded permutation for both random draws. 25
functions that were read while the rule was designed are in no draw. The draws overlap, so 70 findings cover them:
the 20 with the most hidden conditions and 20 at random, before and after the refinement.

**Grading.** The rubric was written before any source was read. A finding is `meaningful` when someone about to change
the function would be helped by it: they could miss the exit, or the line is one that should run whenever something
before it ran (a save, an event, a cleanup). It is `noise` when the reader sees at once when the line runs, or when
knowing it changes nothing. Two graders worked apart, both Claude Opus models, from packets that held the source and
the marked line but no count, rank or draw. The first one also designed the rule, so only the second is independent.
They agree on 62 of 70 (Cohen's kappa 0.69). **A finding on which they disagree counts as noise.**

## Precision

| draw | projects | Python | meaningful, both graders | grader 1 alone | grader 2 alone | noise |
|---|---|---|---|---|---|---|
| 20 most hidden, before | 8 | 14 | 2/20 = 10% (3-30%) | 3 | 4 | 9 cases, 6 loud, 3 guards |
| 20 most hidden, after | 9 | 9 | 5/20 = 25% (11-47%) | 6 | 5 | 6 guards, 4 cases, 3 checks, 2 other |
| 20 random, before | 6 | 9 | 3/20 = 15% (5-36%) | 5 | 3 | 6 loud, 5 guards, 2 cases, 2 checks, 2 filter |
| **20 random, after** | 6 | 11 | **7/20 = 35% (18-57%)** | 11 | 7 | 6 guards, 2 checks, 2 filter, 2 other, 1 case |

The intervals are Wilson 95%. Neither grader alone reaches 60% on the random draw: the more generous one has 11 of 20.
More hidden conditions do not make a finding better: the 20 with the most are no better than 20 at random.

### What the meaningful ones look like

- trpc `generate.ts` line 852: a cache write that must happen on every way out, and that two buried exits repeat by hand.
- mastra `session.ts` line 3446: an event that a `return` two blocks deep skips, after the state may have changed.
- pydantic-ai `compaction.py` line 829: a commit that a `return` in an `if` in an `if` skips.

All of them are in `graded.csv`, with what each grader saw.

## Noise, by class

| class | what it is | what was done |
|---|---|---|
| loud | every exit is a `throw` or a `raise` | **Applied:** a buried exit must be silent. None is left after the refinement. |
| guards | a run of guard clauses, then the work | Partly: a plain guard is not buried. What is left has one nested exit that says the same as the others. |
| cases, checks, filter | each case, check or `continue` handles its own and leaves | Not applied: nothing in the graph tells an exit that is an answer from one that skips a step. |
| other | the sleep at the end of a polling loop, the step of a search loop, a line in a handler | Not applied: 4 of the 37 graded findings of the "after" draws. |

**A second refinement was tried on paper and dropped.** Seven conditions about the work around the buried exit were
tested on the 37 graded findings of the "after" draws. The one the rubric suggests, an exit between lines that do work,
gives 9 of 22. The best of the seven gives 4 of 6 and loses 7 of the 11 meaningful findings. A best of seven on six
rows says nothing, so no new sample was graded for it.

Limits of the rubric, noted by the second grader: it has no class for nested exits that repeat the step they skip, nor
for a marked line that states its own condition.

## Are the numbers right?

- **By hand:** the first grader counted the conditions of 69 of the graded lines before seeing the tool's numbers. 67
  agreed. One was the grader's own miscount (packet 32, 6 for 7). **One was the tool's fault** (packet 38, 7 for 6): a
  `try` whose handler only logs was counted as a condition of a line in a loop after it.
- **The fault was fixed after grading.** It changed 8 findings, removed 3 and added 1 of 1,039. Of the graded ones it
  changed the count of packet 38 and no other. The draws were not repeated; `findings.csv` and `graded.csv` have the
  numbers after the fix.
- **By a second counter,** written from the definition in Python, without dominators: 744,123 lines of 112,560 functions
  compared, 0 differ. It had the same fault before the fix, because it was written from the same reading. So 0
  differences show that the code does what the definition says, not that the definition is what a reader would say.
- **By hand again:** 24 lines after a `try`, drawn at random from 2,144 functions after the fix, all equal.
- **Not compared:** three functions over 700 lines, and about 29,000 whose source the second counter does not read,
  most of them arrows with an expression for a body.
- **No counts:** 42 functions have a body and no statement tier, and in 2 a labelled jump goes through a `finally`. 57
  have an endless loop; the lines in it have no depth and the others are judged. The rule counts all three.

## Depth against the other numbers

Spearman rank correlation over the 141,726 functions with counts:

| Spearman with | max depth | mean depth | most hidden | depth less nesting |
|---|---|---|---|---|
| cognitive, both | 0.87 | 0.86 | 0.67 | 0.29 |
| cyclomatic, both | 0.83 | 0.82 | 0.65 | 0.30 |
| nesting, both | 0.89 | 0.88 | 0.65 | 0.21 |
| cognitive, Python | 0.91 | 0.89 | 0.67 | 0.44 |
| cyclomatic, Python | 0.86 | 0.85 | 0.65 | 0.44 |
| nesting, Python | 0.91 | 0.89 | 0.63 | 0.32 |
| cognitive, TS/JS | 0.83 | 0.82 | 0.66 | 0.17 |
| cyclomatic, TS/JS | 0.80 | 0.79 | 0.64 | 0.18 |
| nesting, TS/JS | 0.86 | 0.86 | 0.65 | 0.09 |

Depth is above nesting in 19,325 functions (14%), by two or more in 8,403. It is below in 11,010: nesting also
counts a ternary, which is no line. 1,094 functions nest at most one level deep and have a line
that 4 or more conditions decide: those are the ones that look flat and are not.

## Distributions

p50/p90/p99/max per function. "Most hidden" is the line of the function with the most hidden conditions. Groups under 20
functions are left out.

| project | language | functions | max depth p50/p90/p99/max | mean depth | max depth less nesting | most hidden on one line |
|---|---|---|---|---|---|---|
| agent-framework | Python | 9,356 | 1/4/10/41 | 0.4/2.3/5.5/23.4 | 0/2/8/37 | 0/3/9/40 |
| agent-framework | TS/JS | 4,778 | 0/2/6/13 | 0.0/1.0/3.1/6.1 | 0/0/2/8 | 0/1/5/11 |
| cpg | Python | 36 | 1/3/11/11 | 0.7/1.7/5.8/5.8 | 0/1/7/7 | 0/3/8/8 |
| cpg | TS/JS | 8,201 | 0/3/8/20 | 0.0/1.5/3.8/13.2 | 0/1/5/17 | 0/2/6/20 |
| django | Python | 9,236 | 0/3/7/22 | 0.0/1.4/3.7/10.6 | 0/1/4/15 | 0/2/6/22 |
| django | TS/JS | 1,927 | 0/2/5/13 | 0.0/0.8/2.5/7.3 | 0/0/2/8 | 0/1/3/11 |
| excalidraw | TS/JS | 7,733 | 0/2/6/29 | 0.0/1.2/3.1/17.4 | 0/0/3/23 | 0/1/5/28 |
| express | TS/JS | 272 | 0/2/4/5 | 0.0/0.8/2.1/3.0 | 0/0/2/3 | 0/1/3/4 |
| fastapi | Python | 1,252 | 0/2/8/18 | 0.0/1.2/3.6/10.1 | 0/1/4/14 | 0/1/7/18 |
| fastapi | TS/JS | 55 | 0/2/4/4 | 0.0/1.1/2.4/2.4 | 0/0/3/3 | 0/1/3/3 |
| hono | TS/JS | 1,443 | 0/3/7/21 | 0.0/1.3/3.6/11.2 | 0/1/4/19 | 0/2/6/21 |
| langchain | Python | 6,642 | 0/3/7/46 | 0.0/1.6/3.8/23.6 | 0/1/4/45 | 0/2/6/46 |
| mastra | TS/JS | 19,664 | 0/3/8/64 | 0.0/1.4/4.2/22.2 | 0/1/5/55 | 0/2/7/64 |
| pydantic-ai | Python | 23,740 | 1/3/6/12 | 0.2/1.5/3.0/6.0 | 0/1/4/10 | 0/2/5/11 |
| pydantic-ai | TS/JS | 3,589 | 0/2/6/17 | 0.0/1.0/3.2/9.2 | 0/0/3/13 | 0/1/5/17 |
| requests | Python | 268 | 1/3/10/10 | 0.2/1.7/4.4/4.8 | 0/1/6/8 | 0/2/9/10 |
| reveal.js | TS/JS | 555 | 0/2/5/9 | 0.0/1.1/2.5/6.0 | 0/0/2/5 | 0/0/3/5 |
| rich | Python | 983 | 0/3/6/12 | 0.0/1.4/3.2/5.9 | 0/1/3/6 | 0/1/4/10 |
| tanstack-query | TS/JS | 6,354 | 0/1/4/9 | 0.0/0.7/2.2/5.7 | 0/0/2/7 | 0/1/3/9 |
| trpc | TS/JS | 4,598 | 0/1/5/13 | 0.0/0.7/2.4/7.0 | 0/0/3/12 | 0/1/4/13 |
| vercel-ai | TS/JS | 23,428 | 0/2/6/42 | 0.0/1.0/3.3/17.5 | 0/0/4/37 | 0/1/5/40 |
| vite | TS/JS | 4,029 | 0/2/7/27 | 0.0/1.2/3.4/14.4 | 0/1/4/23 | 0/1/5/25 |
| zod | TS/JS | 3,583 | 0/2/7/25 | 0.0/1.0/3.7/12.7 | 0/0/4/24 | 0/1/6/25 |
| all 18 | Python | 51,517 | 1/3/7/46 | 0.2/1.6/3.9/23.6 | 0/1/5/45 | 0/2/6/46 |
| all 18 | TS/JS | 90,209 | 0/2/7/64 | 0.0/1.2/3.4/22.2 | 0/1/4/55 | 0/1/6/64 |
| **all 18** | both | 141,726 | 0/3/7/64 | 0.0/1.3/3.6/23.6 | 0/1/4/55 | 0/2/6/64 |

## Findings per project

`complex` are functions above `complexity`'s floor, which that rule reports; they, `bundled` and `vendored` are counted
for the "before" trigger and are in no other column.

| project | before | after | complex | bundled | vendored | listed, before | listed, after |
|---|---|---|---|---|---|---|---|
| agent-framework | 132 | 22 | 303 | 40 | 0 | 25 | 22 |
| cpg | 52 | 8 | 113 | 0 | 0 | 25 | 8 |
| django | 32 | 7 | 82 | 0 | 11 | 25 | 7 |
| excalidraw | 26 | 14 | 51 | 0 | 0 | 25 | 14 |
| express | 1 | 0 | 0 | 0 | 0 | 1 | 0 |
| fastapi | 5 | 1 | 11 | 0 | 0 | 5 | 1 |
| hono | 9 | 4 | 26 | 0 | 0 | 9 | 4 |
| langchain | 31 | 2 | 51 | 0 | 0 | 25 | 2 |
| mastra | 157 | 38 | 331 | 0 | 0 | 25 | 25 |
| pydantic-ai | 274 | 43 | 53 | 46 | 0 | 25 | 25 |
| requests | 1 | 0 | 0 | 0 | 0 | 1 | 0 |
| reveal.js | 1 | 0 | 2 | 0 | 0 | 1 | 0 |
| rich | 2 | 0 | 4 | 0 | 0 | 2 | 0 |
| tanstack-query | 7 | 1 | 14 | 0 | 0 | 7 | 1 |
| trpc | 12 | 2 | 11 | 0 | 0 | 12 | 2 |
| vercel-ai | 97 | 18 | 183 | 0 | 0 | 25 | 18 |
| vite | 21 | 9 | 42 | 0 | 0 | 21 | 9 |
| zod | 6 | 2 | 20 | 0 | 0 | 6 | 2 |
| **all** | 866 | 171 | 1,297 | 86 | 11 | 265 | 140 |

| `min_hidden` | findings before | findings after |
|---|---|---|
| 3 | 2,060 | 301 |
| **4 (ships)** | 866 | 171 |
| 5 | 358 | 75 |
| 6 | 125 | 22 |

The rule takes 5.1 seconds over all 18 projects, at most 1.0 (pydantic-ai). It changes nothing in the extractor or the
schema, so index time is as before.
