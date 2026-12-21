# Built-in chains and receiver typing: closing the receiver-unknown gap

Owner goal (2026-12-20): resolve more of cpg's TypeScript/JavaScript calls so the graph is more complete and more
useful, without trading accuracy. Graph accuracy first: a wrong edge or a wrong answer is worse than no answer.

## Status: sprint COMPLETE (owner, 2026-12-21)

Shipped to master: decisions 529, 531, 543 (was 530), 545 (was 532), 533a and the readonly-union fix, plus the
records of decisions 533, 537, 539, 541, 547 (was 534) and 535. On cpg's own source (24,897 CALLs, tests excluded):

| | start | end |
|---|---|---|
| resolved, with a CALLS edge | 10,713 | 10,822 (+109) |
| external built-in, no edge | 8,487 | 9,322 (+835) |
| receiver-unknown | 4,539 | 3,595 (-944) |
| external library, no-definition, module-not-found | unchanged | 678, 426, 54 |

Every changed answer was checked against tsc (0 disagreements); no edge was removed. Approved and recorded but not
built, for a later sprint: 533b (for-of and index elements, iterator elements, TypeMember type arguments), 533c
(callback parameters), 547 (a shared built-in SYMBOL, so built-in answers become edges), 535 (the valley rule in
path_between), 537, 539 and 541. D6 is deferred. Open: master's `git-changes.ts` stdin-error handler is never
called on macOS, so a local `bun run check` there fails function coverage (Linux CI covers it).

## Where we start (master b4d5f2bc, tests excluded as cpg.config.yaml does)

315 files, 24,897 CALLs: 10,598 resolved (42.6%), 9,280 external (37.3%), 4,539 unresolved `receiver-unknown`
(18.2%), 426 `no-definition`, 54 Python `module-not-found`. Python is 72 of the 4,539: this is a TypeScript and
JavaScript receiver-typing gap, not a parsing gap.

`receiver-shapes.mjs` (beside this file) reproduces these numbers: `bun run compile`, then
`OUT=$TMPDIR node docs/research/builtin-chains/receiver-shapes.mjs` (never commit its JSON output).

| Receiver of the unresolved call | Sites | Of which the callee is a built-in member (map, push, has, ...) |
| --- | --- | --- |
| local variable | 2,345 (52%) | 1,694 |
| parameter | 876 (19%) | 529 |
| call-result chain `f().m()` | 629 (14%) | 561 |
| module-level or imported binding | 305 (7%) | 214 |
| other expression (`(x).m()`, `a[i].m()`, `this.f.m()`) | 234 (5%) | 189 |
| literal or `new X()` receiver | 150 (3%) | 143 |

How the 2,310 unresolved TS/JS locals are declared (a text heuristic, approximate): a call of a first-party
function (`const child = spawn(..)`) 725; a built-in that returns a known container (`xs.map(..)`,
`text.split(..)`) 245; a JavaScript literal or `new Map/Set` (JS never sets receiverBuiltin) about 180; an alias of
another name 156; for-of loop variables 135; destructured bindings 127; `await f()` 59; and about 110 TypeScript
locals initialized `[]`, `new Map`, `new Set` or annotated `string[]` that the existing rules should already answer.

## The work, in order

Each step is one unit under the root AGENTS.md unit workflow: RED commit first (SEAT stubs plus tests whose expected
values come from the spec, the ES lib declarations or tsc, never from running code), one test review by a different
model, implementation, 10-15 sabotage mutations per new runtime file, `bun run clean` then `bun run check`.

1. **DONE (implemented 2026-12-20, see the log). Decision 529 (APPROVED 2026-12-20): built-in inner results in rule 5d chains.** The contract text is the
   decision 529 entry under C-RESOLVE in `docs/outline/05-contracts.yaml`. Read decisions 411, 418, 423, 427 and 428
   there first, then `packages/resolve/src/ts-path.ts` (rules 5c and 5d) and `packages/resolve/src/es-prototypes.ts`.
   Gate (report-only tool, not in `check`, so no prove-gates case unless you add it to `check`): every site the change
   flips answers what tsc's `getSymbolAtLocation` names, with zero disagreements, on cpg's own source and, when they
   are available locally, mastra and agent-framework (see `bench/`); every change is receiver-unknown -> external
   builtin; 0 CALLS edges added, removed or changed. Expected: about 800 flips on cpg's own source.
2. **DONE: the contract bug, D2 (decision 543) and D1 (decision 531), all 2026-12-20 (see the log). Bug hunt: about 110 TypeScript locals with `[]`, `new Map`, `new Set` or `string[]` still miss.** The extractor's
   receiverBuiltin and receiverType forms (C-EXTRACT, decisions 406 and 409) should answer them. Find out which guard
   or scope rule refuses each and whether the refusal is right (a narrowing test in scope is a correct refusal). Fix
   only what is wrong under the existing contract; anything that needs new semantics is a decision for the owner.
3. **D3, D4, D5 APPROVED 2026-12-21 (decisions 537, 539, 541), to implement after step 7; D6 DEFERRED. (Was blocked 2026-12-20, see the log; no contract bug found.) First-party function-call initializers and aliases** (`const x = f()`, `const x = await f()`,
   `const y = x`): find how far rule 5d's receiverCall form (A) and `declaredReturns` already reach, and list what
   they do not. If closing it needs new contract semantics, draft the decision (below) instead of implementing.
4. **DONE: D7 (decision 545), 2026-12-20 (see the log); `new K()` of a built-in stays decision 520's receiverType. JavaScript literal and `new` initializers** (`const xs = []`, `new Map()` in `.js`/`.mjs`): C-EXTRACT says
   JavaScript never sets receiverBuiltin, so this needs a decision. Draft it.
5. **D8 APPROVED 2026-12-20 (decision 533). Split in three: 533a DONE 2026-12-21 (see the log: type arguments on RefSite and DeclaredReturn carriers, ES_ELEMENT_RETURNS, rule 5d answering from the argument); 533b remains (the element step: `for (const x of xs)` and an index read on a call result, the iterator keys carrying their element, and TypeMember type arguments for path walks); 533c remains (callback parameters of the lib's Array, ReadonlyArray, Map and Set methods). Phase 2: element types** (`files: string[]` makes `files.find(..)` a String, `for (const f of files)` a
   String; `Array<GraphNode>` reaches first-party members). This lifts the `open` refusal of decision 529 and adds
   first-party CALLS edges, so it needs its own decision and the strictest tsc gate. Draft it.
6. **D9 APPROVED 2026-12-20 (decision 547), to implement (2026-12-20, see the log). Representation (schema change): a shared built-in SYMBOL per member** (`es2025:Array#map`, `builtin: true`, no
   DEFINES) reached by an `external` CALLS edge with provenance, so "who calls Map#get" is a query and data-flow
   summaries have a place to live. The analyze projections read resolved first-party edges only
   (`usableDefiners`), so hub, centrality and community must not move: pin that with a test. Draft it.
7. **D10 APPROVED 2026-12-21 (decision 535), to implement after 547: the valley rule in `path_between`'s path mode** (`apps/mcp/src/path.ts`). A DECLARES step down to a declaration may not follow a DECLARES climb; down to an IMPORT stays. The search state becomes (node, in a climb). Turns 547's invariant test (d) from known failure to passing. One fresh agent, as every step.

## Loop rules

- Work only in this worktree (`.claude/worktrees/builtin-chains`, branch `feat/builtin-chains`). Never touch the
  main checkout: it holds another agent's uncommitted work.
- Each iteration: read the progress log below, take the first step that is not done or blocked, carry it as far as
  one unit, commit on this branch, append a log entry (before/after receiver-unknown count from
  `receiver-shapes.mjs`, CALLS edges changed, oracle disagreements, code lines and doc-comment lines), and end.
- A step that needs a decision the owner has not approved: write the draft amendment into this README under
  "Drafts for the owner" (was / now / why, in the 05-contracts.yaml style, with the numbers), mark the step
  blocked, and move on to the next step. Never implement unapproved semantics.
- Any tsc disagreement, any CALLS edge change the decision does not allow, or a red `bun run check` means the step
  does not ship: fix it or revert it, and log why.
- Never push, never merge into master, never open a pull request. The owner reviews the branch.
- Stop the loop when every step is done or blocked, and finish with a summary: what shipped (commits), the
  receiver-unknown count now, and the drafts waiting for the owner.
- ONE FRESH AGENT PER STEP (owner direction 2026-12-20, from the iteration after decision 545). The loop session is
  the COORDINATOR only and never writes production code or tests itself. Each iteration takes exactly one step:
  write a self-contained brief (this README, the decision entry, the AGENTS.md unit workflow, what is already done,
  the gates) and hand that one step to a NEW general-purpose subagent, which does the whole unit and commits on this
  branch. When it returns, verify independently before logging: `git log` shows RED before GREEN, re-run
  `receiver-shapes.mjs` (and the flip oracle) yourself, confirm 0 tsc disagreements and only the edge changes the
  decision allows, and that `bun run check` was green. Then append the log entry and end the iteration.
- R1, a built-in is a SUMMARY, never a BODY (owner direction 2026-12-20, decision 547): a built-in SYMBOL gets no
  METHOD, no DEFINES and no statement-tier node, so every interprocedural walk stops at it (frontier
  symbol-no-declaration) and never comes back out to another caller. Data-flow semantics for built-ins, when they
  come, are transfer summaries applied at the call site, never a shared body.
- R2, interprocedural paths are CALL-SITE MATCHED (owner direction 2026-12-20): a path that enters a callee from
  one CALL may leave it only back to that CALL, never to another caller, for built-ins and first-party callees
  alike.

## Progress log

- 2026-12-20: decision 529 approved and recorded in 05-contracts.yaml (this branch's first commit). Baseline 4,539.
- 2026-12-20, step 1 (decision 529) implemented. **receiver-unknown 4,539 -> 4,199 (-340)** on a frozen copy of
  master b4d5f2bc (`git archive`, so both builds index the same source; the live tree reads 4,574 before because
  this branch adds source). Gate (`flip-oracle.mjs`): 340 flips, every one receiver-unknown -> external builtin,
  **0 tsc disagreements** (getSymbolAtLocation names an ES lib declaration for every flipped callee: Array#map 72,
  Array#join 47, Array#toSorted 30, Array#filter 22, Array#some 21, ...), **0 CALLS edges added or removed**, 0 other
  changes. mastra (f8694b6fa0) and agent-framework (b9385bb77): 0 flips, 0 changes. The existing augmentation
  refusal (decisions 423/427/428) already refuses every built-in answer there, `Object.keys` included (mastra has
  workspace `declare global` blocks), so nothing can chain. Kept by design.
  - Why 340 and not about 800: the estimate's 561 "built-in member on a call-result chain" counted the callee, not
    the inner call. Of the call-result chains still receiver-unknown, the inner answer is mostly a Node module
    function (`createHash().update`, `readFileSync().split`, `path.relative().split`: external through a `node:`
    import, outside the ES lib), Map#get or another `open` member, a rule 6 constructor (`String(x).padStart`), an
    untyped inner receiver (230 sites), or a JavaScript file (`Object.keys(o).join` in `.mjs`: C-EXTRACT sets
    `receiverCall` for TypeScript only, step 4's territory).
  - Code: es-prototypes.ts +166 code / +35 doc-comment lines (ES_PROTOTYPE_RETURNS, ES_STATIC_RETURNS, three iterator
    keys); ts-path.ts +43 code / +29 doc (`builtinOrigins`, `originOf`, `builtinResult`, rule 5d text). Tests:
    es-prototypes-returns.test.ts (decision's named examples by hand, plus both tables re-derived from typescript/lib
    with the TypeScript parser), ts-path-builtin-chains.test.ts (rule 5d on hand-built sites), es-prototypes.test.ts
    (46 keys). `ts-path-receivers-bases.test.ts` row `then-catch` changed RECV -> BUILTIN: decision 529's `was` names
    `p.then(f).catch(g)` as the case it changes.
  - Workflow: RED first (SEAT tables; 47 + 18 + 2 failing tests, every failing row an outer site the decision
    changes). Test review by a different model (Sonnet) named one weak row (an iterator helper's result read as
    Array still passed), untested same-name collisions (`slice`, `at`), the augmentation refusal through a static,
    a receiverPath built-in inner, rule 6 constructors, and Math/Date statics. Round two added exactly those, and
    all passed. Its `carried` note stays as is: ts-path's AUGMENTATION text refuses built-in answers on `named` or `merged`
    only. Its esnext note is a known limit: TS 5.9.3 ships no lib.es2025, so the oracle reads lib.esnext, and a
    future TypeScript that adds an esnext-only overload to an ES2025 member would make that test name the row.
    Sabotage: 15 mutations, 14 killed, 1 equivalent (recording an origin on an unresolved answer: never read),
    0 invalid. M2 (dropping the receiverPath refusal) first survived and was killed by a new row
    (`s.split(',').length.join()`).
  - Signing: the first two commit attempts failed in 1Password ("agent returned an error", then "failed to fill
    whole buffer"), so the work waited in the worktree with checksums of the RED tests. The retry after the green
    check succeeded, and the history is in workflow order. 506e18e4 is the docs commit. 08842483 is RED: the RED
    tests restored from their checksummed snapshot, plus the SEAT tables. The GREEN commit carries this entry.
    After RED, test files changed only as the workflow allows: the review's round two, the sabotage row, a
    CommonJS-safe `require`/`__dirname` in place of `import.meta` (typecheck:tests), and the two rows decision 529
    changes (`ts-path-receivers-bases.test.ts` `then-catch`, `engine-receivers.test.ts`
    `.then(onList).catch(onError)`). `bun run clean` then `bun run check`: green.

- **2026-12-20, step 2 (bug hunt): one contract bug fixed, two drafts for the owner.**
  - Method: `guards.mjs` (scratchpad) took every receiver-unknown `x.m()` in a non-test `.ts` file of the frozen corpus
    (b4d5f2bc, with step 1's build) and found x's declaration with tsc. It kept those declared `[]`, `new Map/Set`,
    an array or predefined annotation, `Map`/`Set`/`Array` references or `[..] as const`, and named the C-EXTRACT
    guard that refuses each. 109 sites classified. 47 more sites it could not place (receiver not at the reported
    column), so they were not judged.
  - 86 are refused by guard form (b): x is an argument of a call statement or a test call somewhere in its scope
    (`RECORDS.set(payload, records)`, `pushMap(byType, ..)`, `wouldCycle(.., parentOf)`). The contract refuses
    these on purpose (an assertion function or type predicate may narrow x), so they are not bugs: draft D1.
  - 21 are `const X = [..] as const`. Receiverbuiltin's literal L is read "once parentheses are removed", and an
    `as` expression is no L, so this is the contract too: draft D2.
  - 2 (`packages/model/src/schema/validate.ts:107,109`, `allowed: readonly unknown[] | undefined`) were a real bug.
    tree-sitter-typescript 0.23.2 parses `readonly T[] | undefined` as `readonly (T[] | undefined)`, so the
    annotation rule met a `readonly` of a union and gave nothing. tsc reads `(readonly T[]) | undefined` and
    names ReadonlyArray#includes (checked with getSymbolAtLocation, for locals, parameters, fields, `| null` and
    readonly tuples). Fix: `tscUnion` (typescript-receivers.ts) gives `unionMembers` and `hasNullMember` a view
    of the union with `readonly` over its leftmost member, so receiverBuiltin, TypeMember, DeclaredReturn and
    element steps all read it as tsc does. A parenthesised union under `readonly` (TS1354) stays no form.
  - Numbers (frozen corpus): receiver-unknown **4,199 -> 4,179 (-20)**. All 20 flips are receiver-unknown ->
    external builtin; tsc names an ES lib declaration for every one (0 disagreements). ReadonlyArray#join 6,
    #some 5, #includes 3, #map 1, #indexOf 1, and 4 String# answers that decision 529 now chains through
    them. 0 CALLS edges changed. mastra f8694b6fa0 and agent-framework b9385bb77: 0 flips.
  - Workflow: RED 86aaf968 (expected values from tsc and contract.ts). Test review (Sonnet) found no wrong expected
    value. It named untested shapes: a parenthesised union, readonly mid-union, two members plus null, an
    intersection, for-of elements, a destructured key, an inline literal member, and method and arrow returns.
    Round two 1992d85c added them, and corrected one RED value of mine: returnTypes lists every function, so
    `m(): readonly string[] | number[]` has an empty entry. Sabotage: 14 mutations, 11 killed, 3 equivalent
    (the view's `hasError` and start position are never read; `hasDamage` runs on the original nodes; a view
    over an intersection still yields no form), 0 invalid. M12 (a comment after `readonly`) and M13 (the
    whole annotation parenthesised) first survived; a row each now kills them. Code: about 40 lines of code and
    8 of doc comment in typescript-receivers.ts, plus 3 contract doc lines.

- **2026-12-20, step 3 (call initializers and aliases): no contract bug; drafts D3-D6 for the owner.**
  - Method: `step3.mjs` (scratchpad) took every receiver-unknown two-part `x.m()` in a `.ts` file of the frozen
    corpus (step 2's build, 4,179 receiver-unknown) whose x is an unannotated const/let/var with a call, `await`
    call or alias initializer: 513 sites. For each it read the extractor's own RefSite (is `receiverCall` set?),
    the inner call's answer, and with tsc the guards and reassignments in x's scope.
  - Refused by rules the contract states, correctly: 117 call initializers without `receiverCall` (guard (b) 63,
    reassigned `let` 22, both 29, guard (a) 3; `other` 2 are DOM `createElement` results), and 60 aliases that
    are reassigned or guarded.
  - Waiting on another step: 130 whose inner call is itself receiver-unknown (they follow when it resolves, e.g.
    `FINDING_RULES.filter(..)` on D2), and about 50 whose inner is an open ES member (`Map#get` 30+,
    `namedChildren.find`): step 5's element types.
  - Inner resolved but no answer (22): every one is a refusal under 411. 8 are function-typed properties
    (`index.out(..)` on `out: (type, id) => readonly GraphEdge[]`, `opts.createEngine(..)`): declaredReturns
    lists METHODs only. Others: unannotated local arrows (`bindingsOf`, `namedFunctions`, `read`), an
    object-literal return (`createFrameDecoder`), a generic return, DOM.
  - New semantics needed: aliases (`const y = x` 8, `const y = a.b` 30; draft D3), `await` initializers (15;
    D4), function-typed properties (8 direct; D5), Node module returns (`createServer` 13,
    `createInterface` 7, `connect` 7, `spawn` 4: 31; D6).
  - No code changed, so there was no unit and no RED; the numbers are unchanged (4,179).

- **2026-12-20, step 4 (JavaScript literal initializers): draft D7 for the owner.**
  - Method: `jsinit.mjs` (scratchpad) took the 1,402 receiver-unknown sites in `.js`/`.mjs`/`.cjs` files of the
    frozen corpus (step 2's build) and classified the declaration of each plain-identifier receiver with tsc
    (`allowJs`, `checkJs`). Initializers: `[]` 217, a call 187, a parameter 153, a regex 13, a string 1, and
    almost no `new Map`/`new Set` (cpg's JavaScript is mostly bench and tools scripts: 30 files hold the `[]` sites).
  - tsc names `Array#..` for 216 of the 217 `[]` sites, `RegExp#..` for all 13 regex sites, `String#..` for the
    string. The one disagreement (`bench/joern-diff/runtime-check.mjs:65`, `let edges = []` later assigned a
    `.filter(..)` result of an untyped value) is exactly the case decision 520's every-write rule refuses.
  - C-EXTRACT says JavaScript never sets receiverBuiltin, so this needs a decision; nothing was implemented.

- **2026-12-20, step 5 (element types): draft D8 for the owner.**
  - Method: `elements.mjs` (scratchpad) took the 2,705 receiver-unknown `.ts` sites of the frozen corpus (step 2's
    build). It kept those whose receiver comes from an element read on a built-in collection, directly or through
    an unannotated const: an open lib member (`get`, `find`, `at`, `pop`, ..), an index `xs[i]`, a for-of variable,
    or a callback parameter of an Array method. tsc named the callee each would reach. 334 sites.
  - What tsc reaches: a lib member for 199 (`Map#get(..).m()` 107, for-of elements 36, index reads 30, callback
    parameters 25, ..). A workspace member for 134: new first-party CALLS edges (for-of elements 71, index reads 17,
    callback parameters 31, `find(..)` 11, ..). An unknown declaration for 1.
  - It lifts decision 529's `open` refusal and adds first-party edges, so it needs a decision; nothing was
    implemented.

- **2026-12-20, step 6 (shared built-in SYMBOL): draft D9 for the owner.**
  - On the frozen corpus (step 2's build), 8,847 call sites answer `external` builtin and write no edge. They
    spread over 175 callee names: `get` 758, `has` 740, `push` 663, `Set` 636, `Map` 579, `set` 514, `String`
    440, `join` 369, ...
  - `usableDefiners` (engine `analyze/graph.ts`) feeds hub, centrality, coverage and projection. A schema change
    that adds SYMBOLs and edges must leave those reads unchanged, so it needs a decision; nothing was implemented.
  - Loop end: every step is done or blocked.

- **2026-12-20, decision 543 (D2, `as const` on literals): implemented.**
  - What: receiverBuiltin forms (A) and (C), and TypeMember's typeBuiltin for an unannotated field, read one
    outer `as const` on a literal: an array literal is ReadonlyArray, another literal its own built-in. Writing
    RED showed that tsc rejects two shapes the first text allowed, `as const` on a regex and a nested `as const`.
    The decision text now refuses both before RED (commit 3021949c).
  - Numbers (frozen corpus): receiver-unknown **4,179 -> 4,155 (-24)**. All 24 flips are receiver-unknown ->
    external builtin; tsc names an ES lib declaration for every one (0 disagreements); 0 CALLS edges changed.
    The draft estimated 21; decision 529 chains add the rest (`Array#join` after `ReadonlyArray#map`).
  - Workflow: RED 3021949c. The Sonnet review found no wrong expected value. It named untested shapes: field
    forms, a form (C) string, a form (B) string, an empty array and spread elements, a template with
    substitutions, `var`, `-1`, an object literal, guard (a), an annotated declaration. Round two added them,
    all passing. Sabotage, first pass: four survivors showed redundant code (two checks covering each other, a
    paren unwrap literalBuiltin already does) and a gap (a comment before `as const` was refused). Code
    simplified, and a comment row added. Final pass: 13 mutations, 12 killed, 1 equivalent (an added object
    refusal literalBuiltin already makes), 0 invalid. M4 (an unanchored `as const` test) first survived; the row
    `as constList` kills it. mastra and agent-framework: 0 flips. `bun run clean` then `bun run check`: green. Code: 19 lines of code, 11 of doc
    comment.

- **2026-12-20, decision 531 (D1, guard form (b) counts only a call that may narrow): implemented.**
  - What: an argument of a call statement or test is no guard form (b) when the call is `Y.M(..)` with Y
    read as built-in K, or `F(..)` with F a function declaration or overload set of the deciding scope alone,
    every signature annotated with a non-predicate return. The extractor lists each `K#M` it relied on in
    the new `RefSite.receiverGuardCalls`. ts-path refuses the site unless M is in K's table, the file binds no
    K, and no augmentation names or may merge M. Writing RED added three sentences to the decision text,
    before any code: the resolver's check; Y read as C's own site reads it; a cyclic reading counts. Writing
    round two then added a re-export binding nothing and `declare function` counting as unknown.
  - Numbers (frozen corpus): receiver-unknown **4,155 -> 3,845 (-310)**.
    - 202 flips are receiver-unknown -> external builtin, and tsc names an ES lib declaration for every
      one (0 disagreements). The top members: Array#push 51, Map#get 21, Set#add 12.
    - 108 flips are receiver-unknown -> resolved, each with one new CALLS edge (108 added, 0 removed). A
      scratch checker compared each edge target with tsc's declaration at the callee. 104 match outright.
      3 match through the package's built `dist/*.d.ts`. 1 is an awaited call the checker cannot place,
      and it matches the declared type by hand. Wrong edges: 0.
    - mastra: 72 new resolved edges, and 72 of 72 agree with tsc (2 awaited calls checked by hand). No
      built-in flips, since the augmentation refusal still applies there. agent-framework: 0 changes.
  - Workflow:
    - RED: 196f0c13. The first signing attempt failed ("failed to fill whole buffer", then "agent
      returned an error"). The RED tests were checksummed and committed from the index on the third try.
    - Sonnet review: two rows no wrong implementation could fail, plus gaps (mixed guards, shadowing,
      hoisting, other bindings, closures, every resolver rule, a re-export, a definer elsewhere). Round
      two: cf6dab80, all passing.
    - Sabotage: 19 mutations, 13 killed on the first pass. 2 were equivalent, and that code was removed
      (a non-identifier object, an import check the scope model already makes). 4 were real gaps; rows
      added in c1b5b6fd, and all four now die. Final count: 17 killed, 2 equivalent, 0 invalid.
    - `bun run clean` then `bun run check`: green. Code: 133 lines of code, 33 of doc comment.

- **2026-12-20, decision 545 (D7, JavaScript variables that only hold literals of one built-in): implemented.**
  - What: in `javascript-receivers.ts` a literal is an origin carrying its built-in (`Origin.builtin`), and
    `e.m()`, with e an identifier whose settled writes are literals of one built-in and no path, carries
    receiverBuiltin. Everywhere else such an origin still counts as no workspace object, so FIELD VALUES,
    `*=` and `heldAt` are unchanged. `literalBuiltin` is shared with the TypeScript pass. One existing test
    changed: in `typescript-receivers.test.ts`, the JS row `const xs = [1]; xs.join()` became Array, the
    case decision 545's "was" names.
  - Numbers (frozen corpus): receiver-unknown **4,155 -> ... -> 3,845 -> 3,613 (-232)**. All 232 flips are
    receiver-unknown -> external builtin, with 0 tsc disagreements and 0 CALLS edges changed (the draft
    estimated up to 231). Array#push accounts for 155. mastra and agent-framework: 0 flips.
  - Workflow: RED fd50c5bd. Writing RED corrected two refusal rows to the existing 520 and 528 readings
    (`new Array()` is receiverType Array; `o.xs` is the object's field).
    - Sonnet review: missing rows, now in round two cb558430. They cover logical assignments, parameters,
      nested writes, shadows, unary values, computed and Object.* writes, `&&`, no-literal cases, mixed
      objects, `this` fields, tagged templates, parentheses, `with`, `.jsx` and `.cjs`. A resolver test
      pins rule 5c's augmentation refusal on a JavaScript site.
    - Sabotage: 12 mutations, 9 killed, 3 equivalent (a fall-through that reaches the same `continue`, and
      two orderings of checks that never overlap), 0 invalid. One first-pass survivor was a real gap: a
      variable holding `s.length` answered String. Row added in d2327083.
    - `bun run clean` then `bun run check`: green. Code: 20 lines of code, 5 of doc comment.

- **2026-12-20, owner direction: R1, R2 and one fresh agent per step.** Recorded in the Loop rules above and in decision
  547's entry (now/why, with four invariant tests (a) to (d)), before any 547 work.
  - Finding on (d), checked against a real index. The workspace was `f` with callers `a` and `b` in one module,
    plus `c` in another file, read by the built `pathBetween`. A positive control (a to f) found its path.
  - path_between holds (d) today for calls, cfg, cdg and dfg in both directions: no row walks CALLS out of a
    callee, and the graph holds no return edge.
  - With the imports layer chosen, (d) fails. Forward from the call in `a`, the walk goes CALLS to f's SYMBOL,
    DEFINES to `f`, DECLARES up to the module, DECLARES down to `b`, then IN_SCOPE to the call in `b`. Backward,
    the same route reaches `c`'s call.
  - Not fixed: this is draft D10 below.
- **2026-12-20, signing.** Decision 545's GREEN failed to sign three times ("failed to fill whole buffer"). The
  cause: the shell's `SSH_AUTH_SOCK` pointed at herdr's forwarded agent, which holds no identities. Committed
  2026-12-21 as 17283d65 with `SSH_AUTH_SOCK` set to 1Password's own agent socket
  (`~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock`). The commit is SSH-signed with the
  owner's key; signing was never disabled. Use that socket for commits on this branch.

- **2026-12-21, D10 decided.** The owner approved option 1, the valley rule, as controller decision 535 (C-MCP),
  after an outline of the four options. Two more checks backed the outline. First, the climb is load-bearing: a
  test pins `helper -> up to module b -> b's own import of c` as a true dependency, so option 2 would lose real
  paths. Second, no dfg route leaves a callee today: TypeScript's sparse REACHING_DEF has no edge from a
  const-arrow METHOD to its readers, so the climb is the only way out. Decision 547's (d) wording now points at
  535. Step 7 added; it runs after 547.

- **2026-12-21, owner decisions on D3 to D6.** D3, D4 and D5 approved as controller decisions 537, 539 and 541
  (C-RESOLVE, after 533); D6 deferred. Order of work: 533, 547, 535, then 537, 539, 541, each by one fresh agent.
  - Numbering finding: master (origin/master 27f61ad0, 12 commits past this branch's base) numbers its decisions
    with even numbers only (506 to 532), and its 530 (BMO-272) and 532 (BMO-273) collide with this branch's 530
    (D2) and 532 (D7); its next is likely 534, this branch's D9. The new decisions take odd numbers to stay clear.
    Renumbering this branch's 530, 532 and 534 is left to the owner.
  - Merge finding: `git merge-tree` against origin/master conflicts in `javascript-receivers.ts` (master's
    BMO-273 against decision 545's lines), both AGENTS.md files and 05-contracts.yaml. Nothing on master touches
    element types, `es-prototypes.ts` or `typescript-receivers.ts`, so 533 does not duplicate master's work.

- **2026-12-21, decision 533a (D8, part one: type arguments and rule 5d's element answer): implemented.**
  - Split: the whole decision was estimated well over 500 lines of code, so this unit is seam (a). 533b (the
    element step on call results, iterator elements, TypeMember type arguments) and 533c (callback
    parameters) remain, each its own unit.
  - What: the extractor keeps the type arguments the source writes on `RefSite.receiverTypeArgs` (beside
    receiverBuiltin, or a built-in receiverType with no path: annotations `T[]`, `readonly T[]`, `K<..>` for
    the nine generic built-ins, and `new Map/Set/Array<..>()` initializers, a field's included) and
    `DeclaredReturn.returnTypeArgs`; `RefSite.receiverCallNullSafe` says a call-result receiver is null-safe
    at the site. `ES_ELEMENT_RETURNS` (es-prototypes.ts, re-derived from the lib) names, per member, the
    type parameter its return names: Array#at, pop, shift, ReadonlyArray#at T; Map, ReadonlyMap,
    WeakMap#get V; WeakRef#deref T; all nullable. Rule 5d answers the next site from that argument.
  - Decision text amended before RED (two clarifications): Array#find, findLast, reduce and reduceRight
    stay `open` (an overload returns the method's own S or U, so the overloads disagree; the draft had named
    find T), and a form (A) initializer wrapped in `!` is null-safe.
  - Numbers (frozen corpus): receiver-unknown **3,613 -> 3,595 (-18)**. 17 flips are receiver-unknown ->
    external builtin, 0 tsc disagreements (Map#values 4, Map#get 3, Set#has 2, ReadonlyArray#some 2, ...).
    1 flip is receiver-unknown -> resolved with one new CALLS edge
    (`apps/vscode/src/engine-client.ts`, `pending.get(message.id)?.onMessage(message)` ->
    `PendingCall#onMessage`), which matches tsc's declaration. 0 edges removed. mastra and
    agent-framework: 0 flips, 0 edge changes (the augmentation refusal still refuses Map#get there).
    The draft's 334 sites mostly need 533b and 533c: most `Map#get(..).m()` receivers are locals without
    `!` (a narrowing `if (!x)` is not a null-safe use) or Maps whose arguments live on a TypeMember.
  - Workflow: RED 2bed97ac. Sonnet review: no wrong expected value; it named bare (not null-safe) rows
    for every nullable member, `?.`/`!` on the call's receiver rather than its result, type parameters in
    `T[]` and `Array<T>`, a function-local generic name, more unreadable argument shapes, more
    DeclaredReturn shapes, a WeakRef row and agreeing overloads. Round two 69343d1f, all passing.
    Sabotage: 35 mutations, 29 killed, 6 equivalent, 0 invalid. Five equivalents were redundant code, now
    removed (a hasDamage check the callers already make, args stripped in stepInto that receiverOf
    filters, two static checks and a key check in ts-path the path checks cover); the sixth (reading the
    last argument instead of the table's index) is equivalent while every entry names the last parameter.
    Seven first-pass survivors were real gaps; rows in d189319a.
  - `bun run clean` then `bun run check`: green. Code: 226 lines of code added and 32 removed, 89 lines of
    doc comment (typescript-receivers.ts, ts-path.ts, es-prototypes.ts, lookup.ts and both contracts).

- **2026-12-21, coordinator verification of 533a** (efa7469f, by a fresh agent). RED 2bed97ac, then round two
  69343d1f and sabotage rows d189319a, then GREEN; all four signed, and GREEN changes no test file. Re-measured
  independently on a fresh build:
  - cpg corpus: 3,613 -> 3,595. 17 flips to external builtin, 0 tsc disagreements; 1 resolved flip and 1 CALLS edge
    added (`engine-client.ts` `pending.get(id)?.onMessage(..)` -> `PendingCall#onMessage`; tsc agrees), 0 removed.
    The dump is byte-identical to the agent's.
  - mastra and agent-framework: 0 flips, 0 edges either way.
  - `bun run clean && bun run check` exited 0 when the coordinator ran it (454 test files, 14/14 tasks). The
    agent's own runs had exited 1, all on subprocess-test timeouts at load average 12-21, in tools/ tests that
    touch neither package.

- **2026-12-21, renumbering (owner decision).** This branch's decisions 530, 532 and 534 are now 543, 545 and 547,
  clear of master's even-numbered 530 and 532 (BMO-272, BMO-273) and its next. Changed everywhere they are named:
  05-contracts.yaml, this README (but the numbering finding above, which records the collision), the extract
  AGENTS.md, and the code and test comments and test names. Commit messages before this keep the old numbers:
  read 530 as 543 (D2, `as const`), 532 as 545 (D7, JavaScript literals) and 534 as 547 (D9, shared built-in
  SYMBOL).

- **2026-12-21, rebased onto origin/master 27f61ad0 (owner decision).** 31 commits replayed and re-signed. A local
  branch, `backup/builtin-chains-pre-rebase`, keeps the old history (never pushed).
  - Conflicts: appended entries in 05-contracts.yaml, both AGENTS.md files and both contract.ts files kept both
    sides, master's first; no new duplicate line. Three code conflicts resolved by hand:
    - `javascript-receivers.ts`: decision 545's literal check now runs after master's BMO-273 field-type pass. A
      literal origin has no `made` and no `type`, so that pass leaves it as it was.
    - `ts-path.ts`: decision 533a's `withArgs` now wraps master's extended `typedAnswer` call; master's new
      parameters have defaults, so 533a's other calls are unchanged.
    - The renumber commit: master's 530 and 532 keep their numbers.
  - One lint fix after the rebase (28530e5a): master's sites loop declares `more` and `others`, so 545's local is
    now `otherBuiltins`.
  - Baseline on the rebased build: cpg corpus 3,595, identical to after6.json (0 flips, 0 edges changed).
  - `bun run clean && bun run check` fails on this Mac on one thing only: function coverage 99.98%. The one
    uncovered function is master's `child.stdin.on('error', () => {})` in `apps/cli/src/git-changes.ts`, which
    fires only when git exits before reading stdin. The file and its test are identical to master's. It was
    never called in 4 of 4 runs of its test alone on macOS, while master's Linux CI passed on 27f61ad0. Every
    other task passes, 464 test files included. This is master's gap on macOS, not the branch's; owner to
    decide.

## Drafts for the owner

### D1 (step 2): guard form (b) counts only a call that may narrow

**APPROVED 2026-12-20 as controller decision 531 (options (a) and (b)); recorded in 05-contracts.yaml.**

- **Was** (C-EXTRACT receiverType's fourth bullet, decision 406): X is refused when, anywhere in its binding scope
  (nested functions included), it is an argument of a call that is a test or an expression statement, because a
  type predicate or an assertion function may narrow X to a subtype that redeclares N.
- **Now (proposed)**: such a call does not count when its callee is known to be no predicate or assertion. Either
  (a) it is a call the extractor itself types as a built-in member (`m.set(k, xs)` on a receiverBuiltin or
  built-in receiverType: no ES lib method declares `asserts` or `x is T`, which es-prototypes-returns' lib oracle
  can check), or (b) it is a call of a same-file function whose every signature has a return annotation that is
  neither `asserts ..` nor `.. is ..`. Alternative (c), wider: read a local's tests where they HOLD, with
  decision 524's flow analysis (this-narrowing.ts), as `this.P` already is.
- **Why**: 86 of the 109 classified misses are this refusal, mostly `set(k, local)`, `push(local)` and helper
  calls such as `pushMap(byType, ..)`. In a call statement, a declared built-in local can be narrowed only by an
  assertion function, and the source shows the callee's signature. (a) and (b) keep every refusal where the
  callee is unknown (an import, a parameter, a method on an unknown receiver).
- **Numbers**: up to 86 sites on cpg (an upper bound, before (a)/(b) drop the unknown callees; not measured).

### D2 (step 2): `as const` on a literal is a literal

**APPROVED 2026-12-20 as controller decision 543 (`as const` on literals only; `satisfies` left out); recorded in 05-contracts.yaml.**

- **Was** (receiverBuiltin form (A), decision 406): with no annotation, the initializer must be a literal L once
  parentheses are removed. `[..] as const` and `'x' as const` are `as` expressions, so they give nothing.
- **Now (proposed)**: also remove an outer `as const` (and `satisfies T`, which keeps the expression's type):
  `[..] as const` is ReadonlyArray (tsc: a readonly tuple), a string/number/boolean literal `as const` is its
  literal's built-in. `as T` for any other T stays no form.
- **Why**: tsc gives `[..] as const` the type `readonly [..]`, whose members are ReadonlyArray's (checked:
  `RANKS.indexOf`, `PATH_LAYERS.filter`, `STORE_SOURCES.flatMap` all name ReadonlyArray in lib.es5.d.ts).
- **Numbers**: 21 sites on cpg (`apps/mcp/src/path.ts` PATH_LAYERS and FRONTIER_KINDS, `apps/cli/src/config.ts`
  STORE_SOURCES, `apps/mcp/src/symbols.ts` RANKS, `apps/vscode/src/log-view.ts` LEVELS, ..).

### D3 (step 3): an alias reads as what it aliases

**APPROVED 2026-12-21 as controller decision 537; recorded in 05-contracts.yaml (C-RESOLVE, after 533).**

- **Was** (C-EXTRACT receiverType, receiverBuiltin and receiverCall form (A)): X's binding must have an
  annotation, a `new`, a literal or a call initializer. `const y = x` and `const s = this.surface` give nothing.
- **Now (proposed)**: X's innermost binding is an unannotated `const` declarator (or a `let`/`var` never
  reassigned, decision 411 Q5) whose initializer, once parentheses and `!` are removed, is an identifier Y or a
  member chain that the receiver rules read (`this.P`, `o.P.Q`). X then reads as that initializer reads,
  `receiverPath` included, read at X's declaration. The guards count on X in X's scope and on the initializer's
  references in theirs, as for a destructured key. A binding met again while it is being read gives none.
- **Why**: tsc gives `const y = x` x's declared type, unless x is a union, which the annotation rule already
  refuses. Assignment narrowing changes only a union-typed declaration, so a single declared type T stays T.
- **Numbers**: 8 identifier aliases and 30 member aliases on cpg, without guards or reassignment (for example
  `visualizer.ts` `const surface = this.surface`, `imports.ts` `const symbols = calls.symbolFqn`).

### D4 (step 3): `const x = await C()` unwraps a declared Promise

**APPROVED 2026-12-21 as controller decision 539; recorded in 05-contracts.yaml (C-RESOLVE, after 533).**

- **Was** (receiverCall form (A)): the initializer must be a call. `await C()` is an await expression: nothing.
- **Now (proposed)**: also `await C` (C a call, parentheses and `!` removed), with the site marked as awaited.
  Rule 5d then takes C's answer. When it comes from declaredReturns R and R's annotation, by the annotation rule,
  is `Promise<T>` with `Promise` bound by no scope, it reads T by the annotation rule. Any other R refuses: a
  workspace type may have a `then` member, and `PromiseLike` and thenables refuse. A built-in inner whose
  decision 529 return is Promise refuses, since its element type is open.
- **Why**: ECMA-262's Await unwraps a thenable, and tsc's `Awaited<Promise<T>>` is T for a non-thenable T.
  Unwrapping only a declared ES Promise keeps every thenable case refused.
- **Numbers**: 15 sites on cpg (`inspector.ts` `await startInspectorServer(..)`, `doctor.ts` and `build-stamp.ts`
  `await service.ensureReady(..)`).

### D5 (step 3): the result of calling a function-typed property

**APPROVED 2026-12-21 as controller decision 541; recorded in 05-contracts.yaml (C-RESOLVE, after 533).**

- **Was** (C-RESOLVE rule 5d, decision 411): a call result is read only through `declaredReturns`, which lists
  METHODs. `index.out(..)`, whose `out: (type: string, id: string) => readonly GraphEdge[]` is a property, gives
  nothing.
- **Now (proposed)**: C-EXTRACT's TypeMember property entries gain `returnType` and `returnBuiltin` when the
  property's annotation, by the annotation rule, is one function type `(..) => R` (no overloads, no type
  parameters), with R read as DeclaredReturn reads a return annotation. Rule 5d reads them when the inner
  answer is that property's SYMBOL.
- **Why**: calling a property of a function type returns its declared R, exactly as a method's annotation does.
- **Numbers**: 8 direct sites on cpg (`analyze/coverage.ts`, `projection.ts`, `community.ts`,
  `constant-condition.ts`, `run.ts`, `graph-source.ts`), plus what chains on from them.

### D6 (step 3): Node built-in module returns (recommend: defer)

**DEFERRED by the owner 2026-12-21.** Revisit after 533 and 547 if Node-heavy code matters to graph users.

- **Was**: decision 529's tables hold ECMAScript built-ins only. `createServer()`, `createInterface()`,
  `connect()` and `spawn()` answer `external` builtin (node: modules) and the chain stops.
- **Now (proposed)**: a third table, per `node:` module export, giving the class its @types/node declaration
  returns (`net.createServer` -> `net.Server`), and those classes' own member tables, read from a pinned
  @types/node version.
- **Why defer**: it needs a second source of truth (@types/node, not ECMA-262), host classes with event-emitter
  overloads, and a version policy. It reaches 31 sites on cpg.

### D7 (step 4): JavaScript receivers that only ever hold literals of one built-in

**APPROVED 2026-12-20 as controller decision 545; recorded in 05-contracts.yaml.**

- **Was** (C-EXTRACT receiverBuiltin): TypeScript and TSX only; JavaScript never sets it. Decision 520 types a
  JavaScript receiver only from `new X(..)` writes of a class of this module.
- **Now (proposed)**: in a JavaScript file, a `call` site `e.N()` with e a variable gets receiverBuiltin K when
  every value the file writes to it, by decision 520's write collection (`javascript-receivers.ts`: declarations,
  assignments, destructuring, `for` heads, compound assignments, any write it cannot read counted as unknown),
  is a literal L of one built-in K (an array literal Array, a regex RegExp, a string or template String, a number
  Number), or `new K(..)` with K one of Map, Set, WeakMap, WeakSet, Date, RegExp, Error, URL, Promise, Array,
  when no binding of this file names K. `null`, `undefined` and `void 0` writes are set aside as in 520. A write
  the file cannot read, or a write of N on the variable itself (`xs.push = f`), refuses. Rule 5c answers it
  as for TypeScript, under the augmentation refusal (decisions 423/427/428, classic scripts included).
- **Why**: in JavaScript the declaration carries no type, so the one sound reading is what every write puts
  there, which is 520's discipline. tsc's checkJs inference agrees on 230 of 231 such sites on cpg, and the one
  that differs is a variable the every-write rule refuses.
- **Numbers**: up to 217 + 13 + 1 = 231 sites on cpg (an upper bound before the every-write refusals; mostly
  `bench/` and `tools/` scripts), plus decision 529 chains from them.

### D8 (step 5): element types of built-in collections

**APPROVED 2026-12-20 as controller decision 533; recorded in 05-contracts.yaml.**

- **Was** (decision 529): a built-in member whose lib return names the collection's type parameter (`Map#get`,
  `Array#find`, `at`, `pop`, an index read) is `open`, and the chain stops. C-EXTRACT's element step (decision 414)
  reads `for (const x of xs)` only when xs's own annotation is an iterable form, and not after a built-in call.
- **Now (proposed)**: the receiver carriers and rule 5d keep a built-in's type arguments when the source names
  them: an annotation `T[]`, `Array<T>`, `Map<K, V>`, `Set<T>` (and the readonly forms), or a `new Map<K, V>()`
  initializer, each argument read by the annotation rule (a plain name T or a built-in key, nothing else).
  decision 529's table gains, per member, which type parameter its return names and whether `| undefined` comes
  with it (`Map#get` V, nullable; `Array#find` T, nullable; `Array#at` T, nullable; `Array#pop` T, nullable;
  `Map#values` an iterator of V; the index read T). An element step then gives T (or V). A nullable step needs a
  null-safe use at the site (`!`, `?.`), as decision 414's nullability rule says. Callback parameters
  (`xs.map((x) => x.m())`) take T only for the lib's own callback signatures, re-derived from typescript/lib as
  es-prototypes-returns.test.ts derives today's tables. A T that is a workspace type answers through rule 5b,
  with every 406/419/420 refusal.
- **Why**: tsc gives exactly these types. The type parameter substitution is the lib's own declaration, read
  from the same source as decision 529, with nothing inferred. First-party edges need the strictest gate:
  flip-oracle.mjs's tsc check that every new target is the declaration tsc names, on cpg, mastra and
  agent-framework.
- **Numbers**: up to 334 sites on cpg (199 built-in answers, 134 new first-party CALLS edges), an upper bound
  before the null-safety and guard refusals; plus what decision 529 chains from them.

### D9 (step 6): a shared built-in SYMBOL per member (schema change)

**APPROVED 2026-12-20 as controller decision 547; recorded in 05-contracts.yaml.**

- **Was** (C-RESOLVE, decisions 334, 406 and 529): a built-in answer is `external`, reason `builtin`, with no target
  and no edge. "Who calls Map#get" cannot be asked of the graph, and data-flow summaries of built-ins have no node
  to live on.
- **Now (proposed)**: one SYMBOL per built-in member that some answer names, minted on demand with the fqn
  ``site:es`Map#get().`` (statics ``site:es`JSON.stringify().``, ES globals ``site:es`parseInt().``), carrying
  `builtin: true`, no DEFINES and no file. ts-path's built-in answers carry it as `target`, as Python's builtin
  base already does (decision 133). applyResolutions writes a CALLS edge `{ origin: 'builtin', confidence }` to
  it. The schema version goes up, and the store, MCP and inspector render it as an external node.
- **Guard**: `usableDefiners` and every analyze projection (hub, centrality, community, coverage) read resolved
  first-party edges only, so these edges must not move them. Pin it with a test that indexes a fixture before and
  after and compares every projection's output byte for byte. The provenance is `builtin`, the confidence is
  rule 5c's 0.6, and decision 529's chain answers keep their own.
- **Why**: it turns 8,847 dead-end answers on cpg into queryable edges, gives D8's element types and later data
  flow a node to attach to, and costs at most one node per distinct member (175 callee names on cpg).
- **Numbers**: 8,847 builtin answers on cpg become edges; about 175 to 250 new SYMBOLs (distinct key and member
  pairs). receiver-unknown does not change.

### D10: path_between's imports layer lets a path leave a callee to another caller (finding 2026-12-20, from R2)

**APPROVED 2026-12-21 (option 1, the valley rule) as controller decision 535; recorded under C-MCP in
05-contracts.yaml.** The text below is the draft as the owner saw it.

- was: path mode walks the imports layer's DECLARES row both ways (decision 283's step table). After a calls step
  enters a callee, the walk can climb DECLARES to the callee's module and descend to a sibling declaration. That
  reaches another caller of the same callee (`call in a -> f -> module -> b -> call in b`), so the path enters f from
  one call and leaves to another. The reach mode already skips the "up" row (decision 296's R0); path mode does not.
- now (proposed, pick one):
  - (1) Path mode does not take the DECLARES "up" row once a path has entered a callee through a calls step. The
    search state carries "inside a callee entered at CALL x". Containment walks from the start node are unchanged.
  - (2) Full call-site matching: the search state carries the stack of CALLs entered, and a step out of a callee
    is allowed only back to its CALL. This also covers future return edges and summaries.
  - (3) Keep today's behaviour and name it in PATH_NOTES as containment, not a call return. This is not R2's
    intent.
- why: R2 forbids unrealizable paths through a shared node, for first-party callees too. (1) is the smallest
  change; (2) is the general one and is what decision 547's summaries will need if they ever add return edges. Size,
  roughly: (1) about 40 lines in `apps/mcp/src/path.ts`'s search plus a test, (2) about 150.

