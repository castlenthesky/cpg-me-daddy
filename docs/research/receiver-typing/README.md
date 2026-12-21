# Receiver typing for TypeScript (U9, roadmap A6)

Branch `feat/receiver-typing`, started 2026-12-21. Decisions 540, 542, 544 and 546 are this work's (541 is builtin-chains D5) (master ended at 528;
`feat/builtin-chains` holds 529-534 and drafts that may take 535-539).

## The ask

Calls through typed receivers (`jn.jobs.get(id)`, `this.http.request(..)`) should link to their definitions,
resolved through the TypeScript checker as U9 plans, with zero wrong edges. Evidence came from jobnimbus-mcp
(origin/main 350cb0e, 237 TypeScript files, tests excluded). `cpg verify` reported: calls 5,394 sites, 53.5%
unresolved (1,678 resolved, all by ts-path; 829 external; 2,887 unresolved); receiver and receiver-type 2,237
sites each, 100% unresolved.

## U9.1.1: the spike (M-RESOLVE-ts-ceiling)

`ts-ceiling.spike.cjs` reads an index's payload (`dump-payload.spike.cjs`, the engine as `tools/ts-tier-oracle.mjs`
runs it) and asks a TypeScript LanguageService (typescript 5.9.3; one project per nearest `tsconfig.json`, as
tsserver's configured projects) at every TypeScript CALL site:

- **call**: `getDefinitionAtPosition` at the callee's name token (a property access's name, else the identifier;
  through `await`, `!`, parentheses, a decorator's call and a tagged template's tag);
- **receiver**: `getDefinitionAtPosition` at the receiver's start, which is where the extractor puts the
  `receiver` site;
- **receiver-type**: `getTypeDefinitionAtPosition` at the same point.

Each definition is mapped like `DefinitionLookup.symbolAt`: the definer whose `name_range` starts there, its
SYMBOL by DEFINES. `indexed` means every definition maps; `outside` means each lies outside the workspace or under
`node_modules`; `unplaced` means it lands in the workspace where no definer starts (a parameter, a local, an
import binding, a type literal's member).

```
node docs/research/receiver-typing/dump-payload.spike.cjs <repo> <workspace> <payload.json>
node docs/research/receiver-typing/ts-ceiling.spike.cjs <repo> <workspace> <payload.json> [samples.json]
```

### Results, 2026-12-21

| | jobnimbus-mcp 350cb0e | cpg b4d5f2bc |
|---|---|---|
| TypeScript CALL sites asked | 5,378 (16 have no name token) | 19,851 |
| Ceiling: call sites tsc places on indexed definers | 1,614 | 9,423 |
| ts-path links the same target | 1,522 | 8,796 |
| ts-path links the class, tsc the class and its constructor (`new X()`) | 66 | 117 |
| tsc places, ts-path has no answer (the gain) | **26** | **510** |
| ts-path links where tsc names another indexed target | **0** | **0** |
| ts-path links, tsc places nothing indexed | 90 | 439 |
| ts-path share of the ceiling | 98.4% | 94.6% |
| receiver sites tsc places on a definer | 254 | 1,569 |
| receiver sites tsc places on a local, parameter or other non-definer | 2,487 | 7,357 |
| receiver-type sites tsc places on indexed types (all, or some) | 135 (+95) | 3,213 (+1,067) |
| receiver-type sites with no type definition | 2,332 | 1,377 |
| tsc time per site, warm | 0.06 ms | 0.08 ms |

The receiver rows count every CALL with a `receiver_text`. The graph's `receiver` sites are the subset where
the extractor found a receiver node (2,237 on jobnimbus-mcp).

Reading:

1. **ts-path's precision against tsc is exact.** Every site where both answer with an indexed target agrees,
   apart from `new X()`. There tsc's definition lists the class and its explicit constructor, while ts-path
   links the class, as the graph does for every `new`. Most of the "ts-path only" sites are workspace-package
   imports that tsc cannot follow without `node_modules` (jobnimbus-mcp's archive has none), or that it follows
   to a `dist/*.d.ts` (cpg). That is the import-binding landing C-RESOLVE Q9 already rules is not a resolution.
2. **What a checker adds is small on jobnimbus-mcp and real on cpg.** The 26 jobnimbus-mcp gains are all
   sound: `jn.platformActivities.types()`, `jn.contacts.list()` reaching the inherited
   `JobNimbusListResource#list`, `deps.logger.error(..)` and `tool.run(..)`. On cpg the 510 gains are typed
   receivers that the structural rules refuse.
3. **The premise "the receiver sites are user types" does not hold on jobnimbus-mcp.** Most of its typed user
   receivers already resolve (63 of 93 `jn.*` calls, every `this.client.*` and `this.*` call). Its 2,493
   receiver-unknown calls are mostly zod builder chains (`nullish` 403, `optional` 164, `describe` 123) and
   built-ins (`map`, `filter`, `trim`, `push`, `Math.max`). Without `node_modules`, tsc types the zod values as
   unresolved and finds no definition either. Built-ins belong to `feat/builtin-chains`.
4. **The receiver and receiver-type kinds have a low ceiling.** A `receiver` site asks where the receiver's name
   is defined. For `jn.jobs.get(..)` that is the parameter `jn`, and a parameter or a local has no definer, so
   no answer exists for about 77% of them. A `receiver-type` site asks for the type's declaration, which exists
   only when the type is a declared workspace type. Neither kind writes an edge in v1 (EVAL_TYPE is reserved
   until U8.1.2). On jobnimbus-mcp, "the large majority of the 2,237 receiver sites" is out of reach without
   wrong answers: tsc's own ceiling is about 8-11% of them.

### Verdict (decision 540)

U9's pre-declared threshold is that the headless resolver reaches at least 80% of the TypeScript ceiling. A
tsc-backed link reaches the ceiling by construction; what it can lose is timeouts and placement. ts-path alone
already reaches 98.4% and 94.6%, with zero disagreements. **Go**: the link is built to fill what ts-path leaves
open, never to answer in front of it, so it cannot change an edge ts-path writes.

## The design (decisions 546, 542)

- **The server.** A Language Server Protocol subset over stdio, backed by `ts.LanguageService` in a Node.js
  subprocess spawned through `ProcessHost`. It is spawned as `node -e <a self-contained function's source>`,
  the way the Python validator passes its worker as `python -c`, so the bundled VS Code extension ships no
  second file. It keeps one project per nearest `tsconfig.json`, with Program reuse and tsserver's
  project-reference source redirect, so a definition in a referenced package lands in its source rather than
  its `dist/*.d.ts`. It answers `initialize` at once and holds a `$/progress` token while it loads its
  projects. A `new X()` definition that lists a class and its constructor keeps the class.
- **The link.** `TsCheckerResolver` in `@cpg/resolve` (id `ts-checker`, precision `checker`), over
  `LanguageServer`, `placeAnswer` and `canonicalPath` (no new placement rules). It answers `call`, `receiver` and
  `receiver-type` sites in `.ts`, `.tsx`, `.mts` and `.cts` files. Locations that all map to one fqn (overload
  signatures) are one answer.
- **The engine.** `resolve.typescript.checker: off | fill`, default `off` (the owner sets defaults, decision
  323). `fill` puts the link after the shipped links through decision 323b's fill adapter, on index passes
  only. A watch's per-save passes stay on the shipped chain, so per-save latency and R10's automatic verify are
  unchanged. resolution-health names the TypeScript files that hold ts-path's answers since the last index.
  `typescript` is found at `CPG_TYPESCRIPT` (a file or a package directory), else the workspace's own
  `node_modules/typescript`; otherwise one warning, and TypeScript resolves with ts-path. cpg's own typescript is
  a devDependency, so a shipped cpg has none to fall back on.

## Results (M-RESOLVE-ts-checker)

`cpg verify` on master 85538d4d (builtin-chains merged), `resolve.typescript.checker` off and fill. jobnimbus-mcp is 350cb0e with its
dependencies installed (`bun install --ignore-scripts`). Memory is the peak RSS of the whole process tree.

| | jobnimbus-mcp off | fill | cpg off | fill |
|---|---|---|---|---|
| CALLS edges | 1,678 | 1,710 | 11,786 | 12,225 |
| call sites unresolved | 53.5% | 52.9% | 16.9% | 15.3% |
| wall, before decision 544 (master 27f61ad0) | 1.8 s | 4.0 s | 5.9 s | 10.6 s |
| wall, after decision 544 | 1.8 s | 2.7 s | 6.0 s | 7.5 s |
| peak memory, after | 268 MB | 814 MB | 540 MB | 1,359 MB |

All 32 new jobnimbus-mcp edges and 15 of cpg's (seed 541) were read against the source: 47 of 47 right.

### Every call against TypeScript

`call-truth.spike.cjs` compares each TypeScript CALL of the graph with the declaration TypeScript gives its callee:

| | jobnimbus-mcp off | fill | cpg off | fill |
|---|---|---|---|---|
| calls into the workspace | 1,812 | 1,812 | 11,042 | 11,042 |
| linked right | 1,678 (92.6%) | 1,710 (94.4%) | 10,212 (92.5%) | 10,651 (96.5%) |
| linked wrong | 0 | 0 | 0 | 0 |
| missed | 134 | 102 | 830 | 391 |
| built-in, left unresolved | 1,455 | 1,455 | 1,692 | 1,692 |
| npm package, left unresolved | 1,298 | 1,298 | 440 | 440 |

A right link to an interface's member is not a link to the implementation that runs. The checker's own links agree with
TypeScript by construction; the hand sample is what checks them.

So 2,753 of the 2,887 calls (95.4%) jobnimbus-mcp leaves unresolved are declared outside the repository, and cpg could
answer them `external`. Of the 102 missed with fill, 90 call a function held in a parameter, a variable or a
destructured name (`run(parsed.data, ctx)`, `progress(..)`). All 81 calls into the workspace whose callee starts at
`jn` are linked with fill, 63 without.

Two earlier versions of this section were wrong. The first said those receivers have nothing to link to: the receiver's
name (`jn`, `z`) is a parameter or an import, but the method called on it has a declaration. The second said 68 of
jobnimbus-mcp's unresolved calls go to the workspace: its script missed every awaited call, and the number is 134.

### Cost

Two thirds of the added memory and most of the time is TypeScript loading its program: `@types/node`, the lib files
and each package's types. Decision 544 stopped the asks that write nothing (4,513 of 7,400 on jobnimbus-mcp) and
loads TypeScript while cpg walks and extracts. Not taken: skipping a call whose method name no workspace
declaration has (784 asks instead of 2,887, same edges, about 0.3 s), since it would skip the calls an `external`
answer needs. Memory stays over owner decision 229 (c)'s +75%; per-save passes never run the checker.

### One script file turns every built-in answer off

jobnimbus-mcp has no built-in answer at all: `JSON.stringify`, `Math.round` and `new Set()` are `receiver-unknown`.
Its `lambdas/calc/src/test-setup.ts` has no import and no export, so it is a script, and ts-path's AUGMENTATION rule
(decisions 423, 427) then takes every built-in name of the workspace as possibly merged. The file is one comment and four
`process.env.X ??= '..'` lines: it declares nothing. With `export {}` added to it in a scratch copy, checker off:

| calls left unresolved | as it is | with `export {}` |
|---|---|---|
| built-in | 1,455 | 365 |
| npm package | 1,298 | 446 |
| workspace | 134 | 134 |
| all call sites | 53.5% | 17.5% |

## Follow-ups (not in this work)

- **First: a TypeScript script that declares nothing global must not turn the built-in answers off** (above). Needs
  no checker, no memory and no new edge kind.
- The default value of `resolve.typescript.checker` is the owner's: on this evidence, `fill` is safe (0 wrong
  of 47), but its memory is over the ceiling.
- **`external` answers** for a definition in a lib file or under `node_modules`: 2,753 of jobnimbus-mcp's 2,887 (811 once the script file above is read right)
  unresolved calls. Built-ins overlap `feat/builtin-chains`.
- Per-save passes could keep a session-lived server (as 91b plans for basedpyright), so a save does not hold
  ts-path's answers until the next index.
- Dispatch: a call through an interface links to the interface's member, never to its implementations.

- A function passed as a value (`.map(summarizeProduct)`) is no call site: counting it as a reference needs a
  ref-site kind and an edge meaning (CALLS or a new REFERENCES), an owner-level schema question.
- EVAL_TYPE admission (U8.1.2) would turn resolved `receiver-type` answers into edges.
- JavaScript files (`checkJs`) and an `external` answer for a definition under `node_modules` are both left out.
  The second would move zod chains from unresolved to external once dependencies are installed.

## Log

- 2026-12-21: spike run on jobnimbus-mcp and cpg (above); plan and decisions 540-542 drafted.
- 2026-12-21: decisions 546 (link and server) and 542 (engine switch) built, reviewed and sabotaged; measured on
  both workspaces; server load and per-ask cost fixed from profiles.
- Rebased onto master 27f61ad0; decision 541 renumbered 543, then 546 (builtin-chains took 543); rebased again onto 85538d4d and measured again; measurements corrected; decision 544 built.
