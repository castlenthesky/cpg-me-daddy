# Exported functions that nothing uses, on 18 projects (2026-12-24)

Does `unused-function`'s `exported` mode name exported functions that a reader could remove? Sprint 14I (loop 14
decisions 645, 655 and 665) ran it on the 17 projects of the benchmark corpus and on this repository, and graded
every finding by hand.

- **20 findings drawn at random: 20 of 20 are right** (95% interval 84-100%). The bar for on by default, set before
  grading, was 60%. **So the mode ships on.**
- **Without the unused parts of copied UI kits: 11 of 11** (74-100%). 9 of the 20 are such parts.
- **All 74 findings: 73 are right** (99%, 93-100%). The one that is wrong is used by code outside the indexed folder.
- **The rule was tuned on these projects,** so those numbers flatter it. On packages nobody had looked at, 46 of 46
  findings are right, but 45 of them are in two packages.
- **It says little.** 9 of the 18 projects have no finding, and 3,857 functions are counted with a reason instead.

## Files

- `findings.csv`: the 74 findings of `cpg analyze --format json`.
- `graded.csv`: the 74 (`set` is `finding`, `draws` says which draws hold it), the 20 functions the rule keeps that were
  mixed in for the second grader (`control`), and the 46 of the held-out packages (`held-out`).

## Words

- **right**: nothing in the repository uses it, tests, docs and configs included, and it is not meant for callers outside.
- **noise**: nothing in the repository uses it, but it is clearly public API.
- **wrong**: something in the repository uses it.
- **UI-kit part**: a component of a copied kit (shadcn) that the program does not use. It counts as right: it is a copy
  that can be deleted. The user may still want the kit whole, so the precision without them stands beside the other.

## Method

**Run.** The built CLI of the unit's branch, on each project with the default configuration.

| project | commit | project | commit | project | commit |
|---|---|---|---|---|---|
| agent-framework (`python`) | b9385bb774 | hono | f6e5ce1473 | rich | 3a109ccdff |
| django (`django`) | 56b3b1bf02 | langchain (`libs`) | 628c4a870e | tanstack-query | 750e7b3168 |
| excalidraw | a0351b808c | mastra (`packages/core`) | 1c97f4e823 | trpc | a226cdbe8c |
| express | 43fca52d28 | pydantic-ai | a710693104 | vercel-ai | 2c6308e770 |
| fastapi | a11076c7e2 | requests | 76dfda3dbb | vite | b021d811b9 |
| cpg (this repository) | the unit's branch | reveal.js (`js`) | e240e17523 | zod | 4690a905c2 |

**Blind check first.** Before the findings were graded, 20 functions were drawn from the 563 that the packages alone do
not settle, and judged by hand with the rule's answer hidden. The rule agrees on 20 of 20: 3 are findings.

**Draws.** One seeded draw of 20 from the 74, and the "top" 20. The rule does not rank, so these are the first a user
meets: the first of each project, then the second, and so on. They overlap in 3. Because there are only 74, all were
graded.

**Grading.** Each name was looked up in the whole repository, not only in the indexed folder. The second grader worked
apart, from a list with 20 kept functions mixed in and no word on which was which.
**Both graders agree on 74 of 74.** Of the 20 kept ones the second found 17 used and 3 public API, so none was hidden
wrongly. Both graders are Claude Opus models, and the first one also designed the rule.

## Precision

| set | findings | right | without UI-kit parts |
|---|---|---|---|
| **20 random** (5 projects) | 20 | **20 = 100%** (84-100%) | 11/11 = 100% (74-100%) |
| 20 first (9 projects) | 20 | 20 = 100% (84-100%) | 19/19 = 100% (83-100%) |
| all (9 projects) | 74 | 73 = 99% (93-100%) | 41/42 = 98% (88-100%) |
| held out, first grader only | 46 | 46 = 100% (92-100%) | no kit; 26 are icons of one file |

The intervals are Wilson 95%. 5 of the 74 are Python and all 5 are right, which says little about Python.

**The wrong one:** mastra's `setScenarioEngineHost`. A test in `workflows/inngest` uses it, and only `packages/core` was
indexed. The graph cannot see it, and the message says "in this workspace". Index the whole repository to avoid it.

**The held-out run** was added because the rule's misses were found and fixed on the 18 projects. It ran on seven more
folders of mastra (`mastracode` and the packages cli, server, memory, deployer, playground-ui and editor) and on
FalkorDB-MCPServer. Five of the eight have no finding, `mastracode` has 41, memory 4 and server 1.

### Findings by project

| project | findings | what they are |
|---|---|---|
| trpc | 29 | 23 parts of a UI kit in a private package, 2 in generated code, 4 others |
| vercel-ai | 25 | 9 UI-kit parts, 7 look-ups in model catalogues, 9 others |
| mastra | 11 | helpers of `packages/core` that no entry gives |
| agent-framework | 3 | helpers in modules named with a `_` |
| zod | 2 | helpers of a benchmark |
| excalidraw, fastapi, langchain, tanstack-query | 1 each | |
| the other nine | 0 | |

## What is counted and not found

| key | functions | why it is no finding |
|---|---|---|
| `exported-module-not-loaded` | 1,918 | no import loads the file: a script, an example, or a dead file |
| `exported-package-api` | 1,178 | a published package offers it |
| `exported-no-manifest` | 272 | no manifest says who may import it; 265 are django's, indexed below its manifest |
| `exported-imported` | 193 | another file imports it and does nothing else with it |
| `exported-test-only` | 92 | only a test, or other code that the graph leaves out, names it |
| `exported-unread-file` | 92 | a page or a file the graph holds no code of names it |
| `exported-name-read-elsewhere` | 45 | a call or an import that was not linked writes its name |
| `exported-module-taken` | 23 | another file takes its whole module |
| `exported-package-entry` | 20 | something outside starts it |
| `exported-name-read` | 13 | its own file writes its name |
| `exported-decorated` | 10 | a decorator may register it |
| `exported-framework-file` | 1 | a framework loads its file |

**Tests count as a use here** (decision 665). A function that is not exported and that only tests use is still a finding
of the rule (loop 13 decision 625), because the program does not need it. An export is often made only so that a test can
import it.

**Hidden by a manifest: 40 functions of excalidraw.** Its packages export `"./*"`, so by their own manifests every file
is public, and the rule keeps the skip. No other file of the repository names these:

- common: `selectNode`, `removeSelection`, `isFullScreen`, `exitFullScreen`, `supportsEmoji`, `arrayToMapWithIndex`,
  `setFeatureFlag`
- element: `getBindingSideMidPoint`, `getRectangleBoxAbsoluteCoords`, `getSelectionBoxShape`,
  `getElementsIntersectingFrame`, `groupsAreAtLeastIntersectingTheFrame`, `groupsAreCompletelyOutOfFrame`,
  `segmentIntersectRectangleElement`, `ellipseFocusToCenter`, `ellipseExtremes`, `editGroupForSelectedElement`,
  `headingIsVertical`, `getMinCharWidth`, `debugDrawHitVolume`, `debugDrawCubicBezier`, `debugDrawBounds`,
  `debugDrawPoints`, `debugCloseFrame`, `debugClear`
- excalidraw: `ButtonIconCycle`, `isDefaultFont`, `Paragraph`, `dataURLToFile`, `base64ToArrayBuffer`
- math: `cartesian2Polar`, `curveCatmullRomQuadraticApproxPoints`, `offsetPointsForQuadraticBezier`, `pointRotateDegs`,
  `rangeInclusiveFromPair`, `rangeIncludesValue`, `rectangleFromNumberSequence`, `rectangleIntersectLineSegment`,
  `rectangleIntersectRectangle`, `lineSegmentRotate`

## Cost

The files outside the graph are read on each `cpg analyze` and each `graph_status` that asks for this rule: 6 to 1,157 ms
a project, the most in vercel-ai and pydantic-ai. Reading the imports takes at most 129 ms more.

## Limits

- Recall was not measured. A name is matched as text, so an unused `serialize` is kept when a test imports another one.
- What the rule cannot see is listed in the header of `packages/engine/src/analyze/exported-function.ts`: names put
  together at run time, code outside the indexed folder, and `export { f as g }` when only a test or a page imports `g`.
- The VS Code extension does not read the files outside the graph, so it reports none of these findings.
- Not in this unit: a file that nothing loads, as a whole (`exported-module-not-loaded` counts its functions), and
  exported classes, types and values.
