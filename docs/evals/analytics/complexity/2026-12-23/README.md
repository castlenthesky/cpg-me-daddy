# The `complexity` rule on 18 projects (2026-12-23)

Does the `complexity` analyze rule name the functions a reader would split? Sprint 14A (loop 14 decisions 645 and
647) ran it on the 17 projects of the benchmark corpus and on this repository, and graded 72 findings by hand.

- **The 20 highest findings: 20 of 20 are worth splitting**, up from 16 of 20 before the rule left out bundles.
- **20 findings drawn at random: 14 of 20 (70%, 95% interval 48-85%)**, the same before and after.
- **The noise is just above the floor.** 33% of the findings that score 16-20 are worth splitting, 67% of 21-25,
  92% of 26-30 and 100% of 31 and more.
- **No number was wrong.** 19 hand counts agree with the tool, and so do two independent counters on 141,659
  functions.

The floor ships at 15, Sonar's default. The table under "The floor" is there for the owner to set it.
**The owner has kept it at 15** (loop 14 decision 654).

## Files

- `findings.csv`: all 4,622 findings above 15, those the rule leaves out included (`left_out` says why).
  `listed` is `yes` for the ones a user sees by default, the 25 highest of a project.
- `graded.csv`: the 72 graded functions, with both graders' grades and reasons and the hand counts.

## Method

**Run.** Each project was indexed with the default excludes by the code of commit `1f1e4984`. Later commits of the
unit do not change a number or a finding.

| project | commit | project | commit | project | commit |
|---|---|---|---|---|---|
| agent-framework (`python`) | b9385bb774 | hono | f6e5ce1473 | rich | 3a109ccdff |
| django (`django`) | 56b3b1bf02 | langchain (`libs`) | 628c4a870e | tanstack-query | 750e7b3168 |
| excalidraw | a0351b808c | mastra (`packages/core`) | 1c97f4e823 | trpc | a226cdbe8c |
| express | 43fca52d28 | pydantic-ai | a710693104 | vercel-ai | 2c6308e770 |
| fastapi | a11076c7e2 | requests | 76dfda3dbb | vite | b021d811b9 |
| cpg (this repository) | the unit's branch | reveal.js (`js`) | e240e17523 | zod | 4690a905c2 |

**Sample.** The population is every finding above 15 in all projects, with one seeded permutation for every random
draw. The draws overlap, so 72 functions cover them all:

- the 20 highest, before and after the exclusions (5 and 4 projects);
- 20 at random, before and after the exclusions (10 projects, 5 Python and 15 TS/JS each);
- 12 at random from each band of scores: 16-20, 21-25, 26-30, 31 and more (12 projects, 16 Python and 32 TS/JS).

**Grading.** The rubric was written before any source was read. A function is `meaningful` when a reader who
maintains it would split or simplify it and the grader can name the change. It is `noise` when the reader would
leave it, with a class. Two graders worked apart, both Claude Opus models, from packets that held the source and its
place but no score, rank or draw. They agree on 67 of 72 (Cohen's kappa 0.79). **A function on which they disagree
counts as noise.** Counting either grader alone gives 15 of 20 for the random draws and the same top 20.

Limits: both graders are models of one family. Functions over 420 lines were cut in the packets. For 23 functions
that are only in the top draws, the first grader read the head and an outline, not the whole body. Only 3 of the 20
highest are Python.

## Precision

| draw | meaningful | noise |
|---|---|---|
| 20 highest, before the exclusions | 16/20 = 80% (58-92%) | 4 generated |
| 20 highest, after | 20/20 = 100% (84-100%) | |
| 20 random, before | 14/20 = 70% (48-85%) | 3 other, 1 vendored, 1 generated, 1 parser |
| 20 random, after | 14/20 = 70% (48-85%) | 3 other, 1 generated, 1 parser, 1 wrapper |
| graded functions that are in a project's default list | 24/25 = 96% (80-99%) | 1 generated |

`before` is every finding above 15; `after` leaves out bundled and vendored files. The intervals are Wilson 95%.

### The floor

| score | findings | meaningful |
|---|---|---|
| 16-20 | 1,418 | 4/12 = 33% (14-61%) |
| 21-25 | 867 | 8/12 = 67% (39-86%) |
| 26-30 | 519 | 11/12 = 92% (65-99%) |
| 31 and more | 1,427 | 12/12 = 100% (76-100%) |

| `maxCognitive` | findings in 18 projects | precision (the bands weighted by their size) |
|---|---|---|
| **15 (ships)** | 4,231 | 70% |
| 20 | 2,813 | 88% |
| 25 | 1,946 | 98% |
| 30 | 1,427 | 100% |

With 12 functions in a band these are estimates, not measurements to the point. Going from 15 to 20 drops about 950
findings that are noise and about 470 that are not.

The default list hardly depends on the floor, because it stops at the 25 highest: only express (1 finding), requests
(12) and reveal.js (23) have fewer than 25 above 15. The floor matters to someone who sets `top: 0`, for example to
fail a build. For that use the evidence favours 20 or 25.

## Noise, by class

| class | graded | what was done |
|---|---|---|
| generated, a bundle on one line | 4 | **Applied:** `bundled`, a file with 20 or more functions starting on one line. Leaves out 343 findings in 2 projects. |
| vendored | 1 | **Applied:** `vendored`, a `vendor`, `vendored`, `_vendor` or `third_party` directory. Leaves out 48 findings in 2 projects. |
| generated, readable (`utils.gen.ts`) | 1 | Not applied. 6 of the 4,231 findings are in such files, all in one trpc example. An `exclude` pattern in the user's configuration removes them. |
| dispatch, a flat list of cases | 2 | Not applied. A `switch` already counts once, whatever its cases. What is left is flat `if` chains and long conditions: 76 findings (1.8%) have nesting 1 or less. If all 76 were noise, leaving them out would add 1.3 points, and by name some are not (excalidraw's `LayerUI`). |
| wrapper, a `describe` that holds the tests | 1 | Not applied. See "Functions that count in the one around them". |
| parser | 1 | Not applied: nothing in the graph separates it from other walks. |
| other, short functions with one job | 8 | Not applied. This is the noise just above the floor. |

One pattern stands out among the noise, but it was seen after grading and needs a new sample before anyone builds on
it. In the bands, 7 of 16 functions under 60 lines are meaningful, against 28 of 32 longer ones.

### Functions that count in the one around them

A nested function that is no METHOD of the graph counts in the function around it. That adds to 28 of the 2,499 TS/JS
findings that could be checked, and 13 of those would be at 15 or less without it. Three of the 13 are test helpers
that use `describe.each(...)(...)`, where the callback is an argument of a call of a call. Making those callbacks
METHODs would fix it; that changes the graph, not this rule.

## Generated, vendored and test files

- **Tests**: the default excludes remove them before the index. 2 of 144,539 functions are in a test file by name,
  and neither is a finding. Test helpers in other directories (`test-utils/`) stay in.
- **Generated**: the default excludes remove `dist/`, `build/`, `out/` and `*.min.js`. They miss a bundle committed
  under another name (`static/assets/app.js`), which is why the rule has `bundled`.
- **Vendored**: the default excludes remove `node_modules/` and `site-packages/`, not a `vendor/` directory, which is
  why the rule has `vendored`.

Both are counted in the rule's `skipped`, so nothing disappears silently.

## Are the numbers right?

- **By hand:** the first grader counted the cognitive complexity of 19 of the graded functions (5 Python, 14 TS/JS)
  before seeing the tool's number. All 19 agree.
- **By two other counters:** one on the TypeScript compiler's tree and one on Python's `ast`, both written from the
  rules. On 141,659 functions all three numbers are equal. An earlier run found 7 functions that the tool
  miscounted, all with a postfix `!` in a run of `&&` or `||`; they were fixed before this evaluation.
- **No number:** 42 functions have a body and no number (trpc 29, agent-framework 7, vercel-ai 3, vite 2, mastra 1).
  The rule counts them as `no-tier`.
- **Parameter defaults:** TS/JS decisions in a default value now count in the function. That changed 15 functions,
  by 22 points in all.

## Distributions

p50/p90/p99/max per function, every function with a number.

| project | language | functions | cyclomatic | cognitive | nesting |
|---|---|---|---|---|---|
| agent-framework | Python | 9,356 | 3/11/35/320 | 1/13/50/449 | 1/3/5/10 |
| agent-framework | TS/JS | 4,779 | 1/8/38/181 | 0/7/55/326 | 0/2/5/10 |
| cpg | Python | 36 | 4/8/44/44 | 3/9/57/57 | 1/2/4/4 |
| cpg | TS/JS | 8,082 | 2/8/27/81 | 1/8/38/132 | 0/2/4/7 |
| django | Python | 9,238 | 2/6/20/99 | 1/7/34/193 | 1/2/4/9 |
| django | TS/JS | 1,927 | 1/5/22/56 | 0/5/33/93 | 0/2/4/7 |
| excalidraw | TS/JS | 7,733 | 1/7/25/133 | 0/6/34/187 | 0/2/4/9 |
| express | TS/JS | 272 | 1/4/13/23 | 0/3/15/30 | 0/1/3/3 |
| fastapi | Python | 1,255 | 1/5/22/50 | 0/5/31/110 | 0/2/4/6 |
| fastapi | TS/JS | 55 | 2/6/19/19 | 1/6/12/12 | 0/2/4/4 |
| hono | TS/JS | 1,443 | 1/6/23/84 | 0/7/38/192 | 0/2/5/9 |
| langchain | Python | 6,642 | 2/8/26/128 | 0/8/40/331 | 0/2/4/9 |
| mastra | TS/JS | 19,665 | 2/8/30/471 | 0/7/41/1036 | 0/2/4/9 |
| pydantic-ai | Python | 23,750 | 2/8/15/45 | 1/8/15/54 | 1/2/3/6 |
| pydantic-ai | TS/JS | 3,590 | 2/8/33/181 | 1/8/46/326 | 0/2/5/10 |
| requests | Python | 268 | 2/7/19/21 | 1/9/37/40 | 1/2/5/5 |
| reveal.js | TS/JS | 555 | 1/6/22/97 | 0/6/42/138 | 0/2/4/5 |
| rich | Python | 983 | 1/7/26/49 | 0/9/45/112 | 0/2/5/7 |
| tanstack-query | TS/JS | 6,354 | 1/3/10/39 | 0/2/12/73 | 0/1/3/6 |
| trpc | TS/JS | 4,598 | 1/4/13/60 | 0/3/14/101 | 0/1/3/7 |
| vercel-ai | TS/JS | 23,462 | 1/6/24/230 | 0/5/29/633 | 0/2/4/9 |
| vite | TS/JS | 4,029 | 1/6/21/116 | 0/6/32/213 | 0/2/4/8 |
| zod | TS/JS | 3,583 | 1/4/29/122 | 0/4/26/193 | 0/1/3/6 |
| all 18 | Python | 51,532 | 2/8/22/320 | 1/9/32/449 | 1/2/4/10 |
| all 18 | TS/JS | 90,127 | 1/6/26/471 | 0/6/33/1036 | 0/2/4/10 |
| **all 18** | both | 141,659 | 2/7/25/471 | 0/7/33/1036 | 0/2/4/10 |

## Findings per project

`bundled` and `vendored` are the findings above 15 that the rule leaves out; the other columns are without them.

| project | above 15 | above 20 | above 25 | above 30 | bundled | vendored | listed by default |
|---|---|---|---|---|---|---|---|
| agent-framework | 811 | 547 | 383 | 284 | 189 | 0 | 25 |
| cpg | 373 | 238 | 168 | 117 | 0 | 0 | 25 |
| django | 345 | 222 | 153 | 112 | 0 | 47 | 25 |
| excalidraw | 265 | 171 | 120 | 95 | 0 | 0 | 25 |
| express | 1 | 1 | 1 | 1 | 0 | 0 | 1 |
| fastapi | 30 | 24 | 19 | 14 | 0 | 0 | 25 |
| hono | 59 | 38 | 28 | 22 | 0 | 0 | 25 |
| langchain | 310 | 218 | 150 | 111 | 0 | 0 | 25 |
| mastra | 804 | 561 | 401 | 300 | 0 | 0 | 25 |
| pydantic-ai | 229 | 84 | 48 | 31 | 154 | 0 | 25 |
| requests | 12 | 10 | 7 | 3 | 0 | 0 | 12 |
| reveal.js | 23 | 14 | 11 | 8 | 0 | 0 | 23 |
| rich | 49 | 34 | 27 | 22 | 0 | 0 | 25 |
| tanstack-query | 46 | 22 | 13 | 9 | 0 | 0 | 25 |
| trpc | 38 | 23 | 16 | 9 | 0 | 1 | 25 |
| vercel-ai | 573 | 408 | 303 | 212 | 0 | 0 | 25 |
| vite | 132 | 89 | 62 | 48 | 0 | 0 | 25 |
| zod | 131 | 109 | 36 | 29 | 0 | 0 | 25 |
| **all** | 4,231 | 2,813 | 1,946 | 1,427 | 343 | 48 | 411 |

326 of the 4,231 include the 1 for recursion.
