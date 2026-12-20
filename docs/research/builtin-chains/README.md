# Built-in chains and receiver typing: closing the receiver-unknown gap

Owner goal (2026-12-20): resolve more of cpg's TypeScript/JavaScript calls so the graph is more complete and more
useful, without trading accuracy. Graph accuracy first: a wrong edge or a wrong answer is worse than no answer.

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

1. **Decision 529 (APPROVED 2026-12-20): built-in inner results in rule 5d chains.** The contract text is the
   decision 529 entry under C-RESOLVE in `docs/outline/05-contracts.yaml`. Read decisions 411, 418, 423, 427 and 428
   there first, then `packages/resolve/src/ts-path.ts` (rules 5c and 5d) and `packages/resolve/src/es-prototypes.ts`.
   Gate (report-only tool, not in `check`, so no prove-gates case unless you add it to `check`): every site the change
   flips answers what tsc's `getSymbolAtLocation` names, with zero disagreements, on cpg's own source and, when they
   are available locally, mastra and agent-framework (see `bench/`); every change is receiver-unknown -> external
   builtin; 0 CALLS edges added, removed or changed. Expected: about 800 flips on cpg's own source.
2. **Bug hunt: about 110 TypeScript locals with `[]`, `new Map`, `new Set` or `string[]` still miss.** The extractor's
   receiverBuiltin and receiverType forms (C-EXTRACT, decisions 406 and 409) should answer them. Find out which guard
   or scope rule refuses each and whether the refusal is right (a narrowing test in scope is a correct refusal). Fix
   only what is wrong under the existing contract; anything that needs new semantics is a decision for the owner.
3. **First-party function-call initializers and aliases** (`const x = f()`, `const x = await f()`,
   `const y = x`): find how far rule 5d's receiverCall form (A) and `declaredReturns` already reach, and list what
   they do not. If closing it needs new contract semantics, draft the decision (below) instead of implementing.
4. **JavaScript literal and `new` initializers** (`const xs = []`, `new Map()` in `.js`/`.mjs`): C-EXTRACT says
   JavaScript never sets receiverBuiltin, so this needs a decision. Draft it.
5. **Phase 2: element types** (`files: string[]` makes `files.find(..)` a String, `for (const f of files)` a
   String; `Array<GraphNode>` reaches first-party members). This lifts the `open` refusal of decision 529 and adds
   first-party CALLS edges, so it needs its own decision and the strictest tsc gate. Draft it.
6. **Representation (schema change): a shared built-in SYMBOL per member** (`es2025:Array#map`, `builtin: true`, no
   DEFINES) reached by an `external` CALLS edge with provenance, so "who calls Map#get" is a query and data-flow
   summaries have a place to live. The analyze projections read resolved first-party edges only
   (`usableDefiners`), so hub, centrality and community must not move: pin that with a test. Draft it.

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

## Progress log

- 2026-12-20: decision 529 approved and recorded in 05-contracts.yaml (this branch's first commit). Baseline 4,539.

## Drafts for the owner

(none yet)
