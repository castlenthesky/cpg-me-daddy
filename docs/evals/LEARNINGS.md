# cpg vs Joern: running log of learnings

Newest eval first. Each entry says what was learned, how sure we are, and where the evidence is.

**Status**
- `validated`: graded against the source and confirmed by a second, independent check (blind audit regrade or a runtime trace).
- `graded`: graded against the source by one grader; not independently re-checked yet.
- `observed`: seen in counts or logs, not graded.
- `method`: a lesson about the harness or the grading itself.

**Citations.** `R` is the runs root, `~/projects/foss/_cpg-vs-joern/runs`; it is outside the repo. The paths cited are:
- `R/<date>/<project>/graded/<bucket>.jsonl#<id>`: one grader verdict. The bucket file name has `:` replaced by `_`.
- `R/<date>/_report/buckets.csv`: per-bucket counts with Wilson 95% intervals.
- `R/<date>/_report/audit.json` and `audit-disagreements.jsonl`: the blind regrade.
- `R/<date>/<project>/cmp-summary.json`: full-population counts.

The harness is `bench/joern-diff/`, and `GRADING.md` there is the rubric.

---

## 2026-12-13: 11-project corpus (cpg 049dbed, Joern v4.0.707)

Projects: requests, rich, fastapi, django, agent-framework (Python); express, hono, zod, trpc, excalidraw, mastra/core (JS/TS). The project commits are in `R/2026-12-13/<project>/run.json`.

Graded 2,203 samples (30 per bucket, seeded). The blind audit regraded 228 of them (10% of each bucket, at least one sample) with fresh graders.

### Accuracy findings

**L-001 `validated`: when only cpg links a call, cpg is right.** In the `cpg-only` bucket cpg is correct on 298/300 graded samples across 10 projects. The two exceptions:
- `R/2026-12-13/requests/graded/cpg-only.jsonl#cpg-only-01` is partial: an import-fallback stub.
- `R/2026-12-13/trpc/graded/cpg-only.jsonl#cpg-only-12` is wrong: cpg picked the wrong event-name overload.

Joern had no candidate on any of them. The audit agreed on every cpg-only sample it regraded except trpc `cpg-only-12`, which it graded partial. GRADING.md now says choosing the wrong overload is `wrong`. Population: 6,600 cpg-only links (sum of `population` for the `cpg-only` rows in `R/2026-12-13/_report/buckets.csv`).

**L-002 `validated`: where both tools give the same target, both are right.** 321/321 graded `agree` samples are correct for both tools. The audit agreed on all of them. On requests, the runtime trace exercised 22 graded samples across buckets, and every one matched the grader (`R/2026-12-13/requests/runtime-check.jsonl`).

**L-003 `validated`: cpg's biggest gap is method calls on `self`/`this` and on attributes of unknown type.** In `joern-only`, cpg's unresolved reason is `receiver-unknown` for most of the population:

| Project | `receiver-unknown` / `joern-only` population |
|---|---|
| django | 7,661 / 8,083 |
| agent-framework | 5,263 / 6,133 |
| mastra | 5,047 / 9,122 |
| langchain (observed, not graded) | 2,927 / 3,253 |

Graded `joern-only` samples: cpg missed 239/330, and Joern was correct on 206/330, partial on 22 and wrong on 102. So Joern's extra links are right about 62% of the time. Joern's own error rate in this bucket is high: fastapi 20/30 wrong, hono 14/30. Its failures are name matching such as `dict.get` → a workspace `get`, builtins, and fake recursion. Evidence: each project's `graded/joern-only.jsonl` and the `joern-only` rows in `R/2026-12-13/_report/buckets.csv`. The full counts of unresolved reasons come from `R/2026-12-13/<project>/cmp-calls.jsonl`.
*Implication for cpg:* resolving `self.method()` through the enclosing class and its bases would close most of this gap.

**L-004 `validated`: on TS overloads, Joern links the bodiless signature; cpg links the implementation.** In `disagree` (TS projects only), cpg is correct on 107/107. Joern is partial on 54 and wrong on 53:
- partial: it linked an overload signature of the same function;
- wrong: an unrelated class's override, or a same-named member in another scope.

The overload rows were normalized to `partial` on 2026-12-13. Each keeps its original verdict in a `normalized` field: `R/2026-12-13/{hono,mastra,trpc,zod}/graded/disagree.jsonl`.

**L-005 `validated`: cpg drops destructured parameters from `params_count`.** In `method:param-mismatch`, cpg is wrong on 134/150 graded samples (excalidraw 30/30, mastra 30/30, trpc 30/30, hono 23/30, zod 21/30), and every one is a destructured parameter. Populations: excalidraw 620, trpc 461, mastra 1,565. The audit agreed once Joern's synthetic `this` was excluded (see M-004). Evidence: `R/2026-12-13/<project>/graded/method_param-mismatch.jsonl`.

**L-006 `validated`: cpg does not list function expressions assigned to properties as METHODs.** In express `method:joern-only`, cpg missed 24/30. In express's `lib/`, about 18 of 83 functions appear. Pattern: `res.send = function send(...)`. Evidence: `R/2026-12-13/express/graded/method_joern-only.jsonl`. The audit did not agree on all of them: two express rows split on whether a property-assigned function counts as named, now settled by M-005.

**L-007 `graded`: cpg does not list TS type aliases or interfaces inside namespaces as TYPE_DECLs.** In `type:joern-only`, cpg missed 29/30 in hono and 18/30 in zod. The zod figure was 29/30 before 11 rows were re-scored under M-013. Evidence: `R/2026-12-13/{hono,zod}/graded/type_joern-only.jsonl`.
*Opposite pattern:* in mastra and trpc, many of Joern's `type:joern-only` entries are not definitions. Joern was wrong on 28/30 in mastra and 15/30 in trpc. Its errors are:
- parameter annotations, and a type alias's right-hand side, emitted as TYPE_DECLs;
- object-literal methods given a numeric suffix (`isMatch1`).

**L-008 `graded`: Joern has no call node for `new X()` in JS/TS, and misses decorators and calls inside parameter defaults.**
- `site:cpg-only`: cpg resolves workspace `new X()` and decorators that Joern never reports (fastapi 10/30, zod 8/30, trpc 7/30). The rest are builtins, which both tools leave unlinked.
- Joern misses FastAPI `Depends`/`Body`/`Doc` defaults and `@dataclass` decorators.

Evidence: `R/2026-12-13/<project>/graded/site_cpg-only.jsonl`.

**L-009 `graded`: anonymous lambdas are a modelling difference, not an error.** Most `method:joern-only` rows are lambdas or inline callbacks that cpg leaves out. Joern names them `<lambda>N`. The rubric grades cpg `abstained` on these: agent-framework 30/30, django 30/30, rich 30/30, fastapi 14/14. Named definitions that cpg misses are a separate case:
- hono: 4 missed, plus 21 named function expressions returned from factories that cpg lists and Joern lacks (`method:cpg-only`);
- trpc: 5 missed;
- zod: 2 missed (`validate`, `getValidEnumValues`).

### Method lessons (harness and grading)

**M-001: graders disagree on judgment calls unless the rubric names them.** The blind regrade of 228 samples gave:

| | agreement | Cohen's κ |
|---|---|---|
| cpg verdict | 95.2% | 0.93 |
| Joern verdict | 95.2% | 0.93 |
| kind of truth | 97.4% | 0.96 |
| winner | 93.0% | 0.90 |

Of the 16 disagreements, 13 were missing rubric rules (M-002 to M-006) and 3 were genuine differences in reading the code. Evidence: `R/2026-12-13/_report/audit.json` and `audit-disagreements.jsonl`.

**M-001b: the audit extended to all 17 projects.** A second audit covered the six added projects: 132 samples, seeded per project. Across all 360 regraded samples:

| | agreement | Cohen's κ |
|---|---|---|
| cpg verdict | 95.0% | 0.93 |
| Joern verdict | 96.1% | 0.95 |
| kind of truth | 97.2% | 0.96 |
| winner | 94.2% | 0.91 |

The six added projects contributed 7 of the 24 disagreements:
- 2 came from the M-016 brief restriction (pydantic-ai and tanstack-query `type_joern-only-01`). The first grade stands; cpg's graph has the definition.
- 3 are `abstained` vs `correct` for the tool lacking a non-definition (vercel-ai `type_joern-only-04`, `-08`, `-12`). The winner is the same either way, and GRADING.md now says `correct`.
- 1 came from M-014 (tanstack-query `site_joern-only-09`: Joern's link inferred from its name).
- 1 is a genuine reading difference: vite `site_joern-only-28`, whether TS-emitted `__decorate` counts as a call.

Genuine grader disagreement on the six added projects is therefore about 1/132. Evidence: `R/2026-12-13/_report/audit.json` and `audit-disagreements.jsonl`.

**M-002: overload signatures.** Graders scored "Joern links a bodiless overload signature" as correct, partial and wrong. The rubric now says `partial`, with pattern `overload-signature`. Linking a *different* overload than the one the arguments select is `wrong`.

**M-003: conditional definitions.** A name defined in several branches of a runtime condition has several truths. Linking any of them is `correct`. Example: `R/2026-12-13/django/graded/agree-not-first.jsonl#agree-not-first-01` (`quote_lexeme` under `if is_psycopg3:`).

**M-004: Joern's synthetic `this`.** Joern prepends `this` to every JS/TS function, arrows included. Parameter comparisons drop it. One audit grader counted it against Joern (`R/2026-12-13/zod/audit-graded/method_param-mismatch.jsonl#method_param-mismatch-25`, `-26`).

**M-005 (rule added to GRADING.md 2026-12-13): what counts as named.** A function bound to a name by a variable or a property counts as named, so omitting it is `missed`. Inline callbacks and unnamed default exports count as anonymous, so omitting them is `abstained`. Four audit disagreements came from this boundary: express ×2, mastra `method_joern-only-15`, zod `method_joern-only-16`.

**M-006 (rule added to GRADING.md 2026-12-13): interface call signatures.** A bodiless call signature in an interface is a declaration. Listing it is `correct` and omitting it is `abstained`. This matches how cpg's listing of bodiless constructor overloads was graded. Four audit disagreements came from this: hono ×3 and trpc `method_joern-only-23`.

**M-007: winners are recomputed from the verdicts.** Graders labelled winners inconsistently (`both` vs `joern` for abstained-vs-correct). `aggregate.mjs` recomputes the winner from the two verdicts and keeps the grader's own label as `graderWinner`.

**M-008: some graders filled `evidence` from a template.** Tasks 01, 03, 08, 14, 21, 26, 27, 30, 35, 36, 41, 46, 47, 51 and 61 said so. Their `evidence` field cannot be cited. Whether their verdicts agree with the audit less often than other graders' has not been checked yet. Audit briefs now forbid templated evidence.

**M-009: Joern candidate lists are capped at 10 in the samples.** In mastra `agree-not-first`, 9/30 graded samples have the truth outside the 10 shown, so Joern's `partial` there is assumed from the bucket definition and not seen. Raised to 50 in `compare.mjs` on 2026-12-13, and the six added projects were re-compared and re-sampled with the new cap. The first 11 projects keep the cap of 10. Even 50 can hide the truth: vercel-ai `agree-not-first-02` has 101 candidates. Since 2026-12-13 (v2) the list is ordered with cpg's targets first, so a capped list always shows whether Joern has cpg's answer.

**M-010: the Joern frontend runs in a second JVM.** `-J-Xmx` caps only `joern-parse`'s own JVM, so the frontend sized its heap from physical memory. pydantic-ai was OOM-killed at 20.7 GB RSS while grader agents were also running (kernel log, 2026-12-13 01:12). Fixes in `run-project.sh`:
- `JAVA_TOOL_OPTIONS=-Xmx$JOERN_XMX` caps every JVM;
- a per-project `JOERN_FRONTEND_ARGS` (`--ignore-dir-names tests` for pydantic-ai, to match cpg's default test exclusion).

Run the evals one project at a time, and grade only once the runs are done.

**M-011: reproducibility.** agent-framework at the same commit (b9385bb) matched the 2026-12-12 eval exactly: 9,356 methods matched and 7,467 links agreeing. The pipeline is deterministic run to run.

### Six more projects (same date; runs done, grading in progress)

Added at the user's request: four monorepos, one Python repo and reveal.js. All ran one at a time after M-010. Timings are wall clock, and memory is peak RSS from `R/2026-12-13/<project>/*.time`.

| project | scope | cpg | Joern parse | Joern export | agree | cpg-only | joern-only |
|---|---|---|---|---|---|---|---|
| vercel-ai | `packages/` | 21.6 s / 1.5 GB | 28.1 s / 7.0 GB | 4.6 s / 2.2 GB | 8,804 | 228 | 4,005 |
| tanstack-query | `packages/` | 2.5 s / 0.3 GB | 8.4 s / 1.8 GB | 3.7 s / 0.6 GB | 973 | 185 | 600 |
| vite | `packages/` | 3.4 s / 0.4 GB | 8.2 s / 1.6 GB | 3.7 s / 0.7 GB | 2,525 | 176 | 684 |
| langchain | `libs/` | 13.7 s / 1.0 GB | 19.7 s / 8.5 GB | 4.9 s / 2.4 GB | 1,987 | 280 | 3,253 |
| pydantic-ai | `.`, Joern without `tests/` | 55.9 s / 2.9 GB | 35.2 s / 10.2 GB | 5.9 s / 3.4 GB | 12,719 | 5,499 | 14,530 |
| reveal.js | `js/` | 0.5 s / 0.1 GB | 5.0 s / 0.7 GB | 3.5 s / 0.6 GB | 3 | 0 | 304 |

**L-010 `observed`: Joern uses 3–7× more memory than cpg.** cpg's peak RSS stays at or under 3 GB everywhere. Joern's parse step needs 1.6–10.2 GB. cpg is faster on every project except pydantic-ai, where it takes 56 s to Joern's 35 s parse plus 6 s export (open question below).

**L-011 `graded`: cpg does not extract the body of an anonymous `export default function () { … }`. This is the cause of reveal.js.** `js/reveal.js` is one 2,988-line `export default function( revealElement, options ) { … }` holding about 125 nested function declarations. In cpg's graph of that file:
- 0 METHOD nodes, where Joern has 126;
- 55 CALL nodes, where Joern has 681;
- 25 IMPORT nodes.

cpg indexes the file but drops the anonymous default-export function and every function declared inside it. Most of the calls inside are therefore missing.

Grading confirms it:
- `R/2026-12-13/reveal.js/graded/method_joern-only.jsonl`: 9 named function declarations and 2 property-bound arrows missed by cpg;
- `site_cpg-only.jsonl`: 15 `new XController(this)` sites at `reveal.js:107-125` that cpg reports as `no-definition`, plus `new Deck` at `index.ts:48`. Deck is that same default-export function;
- `site_joern-only.jsonl`: 8 calls to local nested functions that Joern links and cpg has no site for.

Evidence: `R/2026-12-13/reveal.js/cpg-nodes.jsonl` (no METHOD node in `"file":"reveal.js"`) and `joern-methods.jsonl`.
*Priority:* high. Any module built as one big default-export factory loses its whole body. The same likely holds for anonymous IIFE-wrapped modules; check with a small fixture.

**L-013 `graded`: cpg leaves `new X()` unresolved when `X` is an imported `export default class`.** In reveal.js all 15 controllers, `import X from './controllers/x.js'` then `new X(this)`, are `no-definition`. This may be a separate bug from L-011: the import binding of a default-exported class. Cross-check against vite and tanstack-query once they are graded.

**L-012 `observed`: on langchain, cpg-only links are rare, and every function cpg lists, Joern lists too.** Across 1,777 shared files there are 6,642 matched methods, with 0 that only cpg lists and 91 that only Joern lists. Calls: agree 1,987, cpg-only 280, joern-only 3,253 (2,927 of them `receiver-unknown`). Deep class hierarchies make `self.method()` resolution (L-003) the whole story here.

**L-014 `graded`: Python constructor calls are cpg's clearest advantage over Joern.** All 30 of langchain's graded `cpg-only` samples are constructor calls of a class defined in the same module. cpg is correct on all 30, and Joern has no candidate for any of them (`R/2026-12-13/langchain/graded/cpg-only.jsonl`). requests (29/30) and the other Python projects' `cpg-only` buckets show the same pattern. A plausible mechanism, not yet verified in Joern's output: Joern's pysrc2cpg links a constructor call to `Class.__init__`, so a class with no `__init__` of its own (exceptions, dataclasses, TypedDicts, pydantic models) gets nothing.

**L-015 `graded`: cpg does not follow re-exports made under `if TYPE_CHECKING:` with a lazy module `__getattr__`.** `langchain_core/_api/__init__.py` imports `beta` and `deprecated` only under `if TYPE_CHECKING:`, and loads them at runtime from a `_dynamic_imports` table. cpg reports `no-definition` on every graded `@deprecated` / `@beta` decorator site: 16 of 30 in `R/2026-12-13/langchain/graded/site_cpg-only.jsonl`. It does find the package itself, so the reason is not `module-not-found`. Type checkers such as pyright follow `TYPE_CHECKING` imports, so cpg should too. langchain uses this lazy-import pattern for many of its package-level re-exports. Expect it to explain a large share of langchain's 318 `joern-only` calls where cpg reports `no-definition`.

**L-016 `graded`: on langchain, cpg's misses are almost all `self.method()`.** In `R/2026-12-13/langchain/graded/joern-only.jsonl`:
- cpg missed 30/30;
- Joern was correct 27, partial 2 and wrong 1. The wrong one, `joern-only-26`, is a fake recursion onto the enclosing `CacheBackedEmbeddings.embed_documents` when the receiver is the `Embeddings` parameter.

This is L-003 with less noise. In deep ABC hierarchies Joern's name matching usually lands on the right method, so Joern is right about 90% of the time here, against about 62% pooled over the first 11 projects. The lambdas in `method:joern-only` are all anonymous, and cpg abstained on all 30.

**L-017 `graded`: Joern confuses same-named private helpers in different modules. cpg uses the module's own definition.** pydantic-ai defines `_map_api_errors`, `_mapped_errors` and `_locked` privately in many provider modules. In `agree-not-first`, cpg is correct on 30/30 and Joern is partial on 30/30: wherever the helper is called, Joern ranks another module's copy first. For example, it lists `embeddings/cohere.py:38` first from `models/groq.py`, `models/google.py` and `models/huggingface.py` (`R/2026-12-13/pydantic-ai/graded/agree-not-first.jsonl`, `samples/agree-not-first.jsonl`). Population: 59 calls. Joern also gives a decorated function two candidates, the decorator line and the `def` line (`cohere.py:38` and `:39`), which inflates its candidate counts.

**L-018 `graded`: on pydantic-ai, the main gap is again cpg missing `self.method()`.** In `R/2026-12-13/pydantic-ai/graded/joern-only.jsonl`:

| | missed | abstained | correct | wrong | partial |
|---|---|---|---|---|---|
| cpg | 24 | 6 | 0 | 0 | 0 |
| Joern | 0 | 0 | 22 | 7 | 1 |

All of Joern's correct `self.method()` links are cpg misses; see L-003. Joern's 7 wrong links are stdlib `.get`/`.commit` matched by name, a local import binding it ignored, and callable parameters matched by name only. cpg abstained correctly on 6 of those 7. The 12 `type:cpg-only` classes are real classes that Joern does not list, and cpg is correct on all of them. Their `evidence` field was filled from a template, so cite this as `graded` only.

**L-019 `validated` (mechanical check plus grading): Joern's Python frontend silently stops part-way through a file when it hits syntax it cannot parse, and logs no error.**
- `_monty_exec.py`: Joern's `<module>` ends at line 154 of 953. The cut comes just after `async def call_monty(..., *args: *_Args)` at line 149, a PEP 646 star-annotation (`*args: *Ts`).
- `_sync_stream.py`: Joern stops at line 316 of 404. The trigger is not yet identified.

Every function after the cut is lost. These two files are 30/30 of the graded pydantic-ai `method:cpg-only` samples (53 in the population), and cpg is correct on all of them (`R/2026-12-13/pydantic-ai/graded/method_cpg-only.jsonl`). A corpus-wide check compared each Joern `<module>` `lineEnd` with the file's real length, more than 10 lines short counting as truncated:
- pydantic-ai: 2 files;
- langchain: 2 test files with whole-file failures (`test_react_agent.py` ends at line 1 of 987);
- django: 5 locale `formats.py` files, probably trailing comments, not checked;
- the other 14 projects: 0 files.

Rare, but invisible when it happens: the comparison counts these files as "parsed by both".

**L-020 `graded` (three projects): in JS/TS, cpg does not resolve calls to functions declared locally inside another function.** This covers nested `function f() {}` declarations and `const f = () => …` arrows in an enclosing scope. cpg reports them as `no-definition`.

| project | graded `joern-only` samples that are local-function calls | cpg | Joern |
|---|---|---|---|
| vite | 16/30 | missed all | correct on all |
| trpc | ~18/30 (patterns `local-arrow-closure`, `hoisted-inner-function`, `local-function-declaration`) | missed all | — |
| reveal.js | 8/30 in `site_joern-only` | no call site at all (see L-011) | — |

Sources: `R/2026-12-13/vite/graded/joern-only.jsonl`, `R/2026-12-13/trpc/graded/joern-only.jsonl`, `R/2026-12-13/reveal.js/graded/site_joern-only.jsonl`.

`no-definition` is cpg's leading unresolved reason in `joern-only` for every TS monorepo (`R/2026-12-13/<project>/cmp-calls.jsonl`):

| project | `no-definition` / `joern-only` |
|---|---|
| vercel-ai | 2,162 / 4,005 |
| trpc | 432 / 699 |
| vite | 377 / 684 |
| tanstack-query | 358 / 600 |
| excalidraw | 1,139 / 2,143 |

The scope resolver appears to look only at module-level and imported bindings, not at function-scope declarations. *Priority:* high, next to L-003 (`self`/`this` receivers). It is a scope-lookup fix, so probably simpler than receiver typing.
*Joern's errors in the same vite bucket:* wrong on 10/30. 9 name-match a builtin receiver (string, array, `Set`, `Map`, `MagicString`) onto a workspace method, where cpg abstained correctly. 1 picks the wrong object literal's `keys()`.

**L-021 `graded`: cpg's overload choice on interface methods is unreliable. It tends to link a later overload signature than the one the arguments select.** vite `cpg-only`: cpg is correct on 25/30. All 5 wrong are overloaded members of `HotChannel` / `NormalizedHotChannel` / `NormalizedHotChannelClient` in `server/hmr.ts`, with truth vs cpg's link:

| sample | truth | cpg |
|---|---|---|
| `cpg-only-03` | :135 | :136 |
| `cpg-only-06` | :163 | :167 |
| `cpg-only-22` | :174 | :178 |
| `cpg-only-25` | :182 | :192 |
| `cpg-only-26` | :182 | :192 |

Source: `R/2026-12-13/vite/graded/cpg-only.jsonl`. These verdicts rest on the grader's reading of TS overload resolution, not on a compiler run. A cheap way to validate them: ask `tsc`'s language service for the resolved signature at each site. In vite `disagree-04`, `normalizedHotChannel.on(event: string, …)` should select the generic overload at `hmr.ts:182`; cpg linked the `'connection'` overload at `:192`. trpc `cpg-only-12` (`WSClient.on`) is the same mistake. Otherwise cpg was right on 14/15 of vite's `disagree` samples, where Joern was wrong on 14/15: interface-member name matches, fake recursion, and the same method name in another class (`R/2026-12-13/vite/graded/disagree.jsonl`).

**L-022 `validated` (graded plus a full-population count): in monorepos, cpg does not resolve imports of a sibling workspace package by its package name.** In tanstack-query, `preact-query/src/useQueries.ts` imports `QueriesObserver` from `'@tanstack/query-core'`, and that name is declared by `packages/query-core/package.json`. No tsconfig `paths` entry maps it, and since dependencies were not installed there are no workspace symlinks in `node_modules`. cpg reports `no-definition` for `new QueriesObserver` (`site_cpg-only-01`, `-14`), `new TanstackQueryDevtools` and `new TanstackQueryDevtoolsPanel` (`-29`, `-17`): `R/2026-12-13/tanstack-query/graded/site_cpg-only.jsonl`, reasons in `samples/site_cpg-only.jsonl`. Joern has no `new` call node there either, so neither tool links these.
*Caveat on the setup:* with `pnpm install` run, the import would resolve through `node_modules/@tanstack/query-core`. That is a symlink to the package, whose `exports` field may point at `dist/` and not `src/`. A code graph of a monorepo checkout should map workspace package names (from `pnpm-workspace.yaml` / `package.json` `workspaces` and each package's `name`) to their source roots without needing an install. The Python counterpart was the source-root problem on 2026-12-12; L-015 shows cpg does find sibling Python packages now.
*Extent:* the workspace package names were collected from every `package.json` under the scope. Imports cpg found that name a sibling workspace package, by `resolution_reason` in `cpg-nodes.jsonl`:

| project | cross-package imports | unresolved | reason / note |
|---|---|---|---|
| vercel-ai | 2,024 | 2,024 | `no-resolver` |
| tanstack-query | 307 | 307 | `no-resolver` |
| trpc | 615 | 389 | `no-resolver`; the other 224 resolve, likely through tsconfig `paths` |
| vite | 24 | 15 | `no-resolver` |
| excalidraw | | 1,248 | `no-resolver` (found by the scripted measure, M-018) |
| hono | | 53 | `no-resolver` (M-018) |

vercel-ai grading agrees: 7/30 `site:cpg-only` samples are `new` of classes from `@ai-sdk/provider` / `@ai-sdk/provider-utils` that cpg leaves unresolved (`R/2026-12-13/vercel-ai/graded/site_cpg-only.jsonl`). *Priority:* high for monorepos. It is a resolver feature (workspace package map), not a type-inference problem.

**L-023 `graded`: on tanstack-query's `joern-only` calls, cpg is missed 29 and abstained 1, Joern correct 27, partial 2 and wrong 1.** Most cpg misses are local closures and same-scope functions (L-020), plus typed receivers and cross-package imports (L-022). Joern's one error links the Solid signal accessor `theme()` to the enclosing `get theme()` getter, a fake recursion. Source: `R/2026-12-13/tanstack-query/graded/joern-only.jsonl`.

**L-024 `graded`: cpg does not list class members with computed keys (`static [SYMBOL]() {}`, `[Symbol.iterator]() {}`).**
- vercel-ai `method:joern-only`: 15/30 are `static [WORKFLOW_SERIALIZE]` / `static [WORKFLOW_DESERIALIZE]` methods, and cpg has no METHOD for them (`R/2026-12-13/vercel-ai/graded/method_joern-only.jsonl`).
- vite `method:joern-only`: 5 computed-key members, `[Symbol.iterator]()` and computed assignments (`R/2026-12-13/vite/graded/method_joern-only.jsonl`, samples 06, 08, 10, 21 and 27).

Joern lists all of them. A graph needs these as METHODs even when the key is not a static identifier. Name them from the key expression's text (`[WORKFLOW_SERIALIZE]`).

**M-012 (fixed 2026-12-13, comparator bug): decorated definitions can fall out of the 25-line matching window.** cpg's definition range starts at the first decorator, and Joern keys a class or function on its `class`/`def` line. pydantic-ai `SummarizingCompaction` has cpg at 579 and Joern at 605, which is 26 lines and over the window, so a definition both tools have was bucketed as `type:joern-only` (`R/2026-12-13/pydantic-ai/graded/type_joern-only.jsonl#type_joern-only-01`). mastra `type_joern-only-08`/`-14` look like the same thing. Fix: `compare.mjs` now matches on cpg's `name_range` line as well as the `range` start. *Effect* (`cmp-summary.v2.json`): on pydantic-ai, `SummarizingCompaction` now pairs, and so does a setter/getter mis-pair, `mistral.py` `json_mode_schema_prompt` (`method_param-mismatch-01`; the grader had already found cpg right). No other project's method or type buckets changed.

**M-013: Joern emits TYPE_DECLs for function values, and graders scored them inconsistently.** jssrc2cpg gives object-literal methods, getters, setters and named function expressions a TYPE_DECL, often numbered (`handler1`, `get1`, `action3`). These appear in `type:joern-only`. The mastra and trpc graders called them not-a-definition (Joern wrong). The vite, zod, excalidraw and hono graders called them definitions cpg `missed`. Checking `cpg-nodes.jsonl` showed that cpg has a METHOD at the same line for 41 of those rows (vite 22, zod 11, excalidraw 7, hono 1). They were normalized to cpg `correct` / Joern `wrong`, with the original verdicts kept in a `normalized` field. GRADING.md gained a `joern-function-typedecl` rule. *Fixed 2026-12-13:* `compare.mjs` drops a Joern TYPE_DECL from `type:joern-only` when cpg has a METHOD starting, or named, on that line. It counts them as `types.joernTypeDeclsOnMethodLine`, by Joern `astParentType` (all `METHOD`). `type:joern-only` populations, v1 → v2:

| project | v1 | v2 |
|---|---|---|
| trpc | 152 | 36 |
| mastra | 169 | 71 |
| vercel-ai | 234 | 137 |
| vite | 60 | 16 |
| zod | 98 | 64 |
| excalidraw | 87 | 59 |
| hono | 164 | 161 |
| tanstack-query | 3 | 2 |

*Check:* 96 already-graded samples leave the bucket under the fix. All 96 are rows where cpg was not missing anything: 92 Joern `wrong` (cpg `correct` or `abstained`) and 4 both `correct`. None was a cpg miss, so the filter removes no real gap. Reconciliation script: `bench/joern-diff/reconcile-v2.py`.

**M-014 (fixed 2026-12-13, comparator gap): `site:joern-only` rows carry no Joern targets, only `methodFullName`.** `compare.mjs` around line 522 writes `dispatch` and `methodFullName` for site-only rows but leaves out the resolved CALL-edge targets. In every project, graders inferred Joern's link from the full name: a real method path counts as a link, and `<unknownFullName>` or `<returnValue>:N` count as none. That is usually right but cannot be checked. *Fixed:* site-only rows now carry `joern.targets`. *Was the inference right?* Graded `site:joern-only` Joern verdicts were checked against the real targets:
- 20 of 285 were wrong. The grader had called Joern `missed` while its targets included the truth (14; 8 of them reveal.js controllers), or had called it `abstained` on an external call (`Date.now`, `Set.delete`, `Array.join`) that Joern had actually linked to unrelated workspace code (5).
- 1 linked an overload signature (excalidraw `-29`, now `partial`).
- 1 more was in `hono -12`, where Joern's target is a different file (now `wrong`).

These were re-derived mechanically, with `normalized` kept, in `graded/` and `audit-graded/` alike. One audit row (tanstack-query `-09`) needed its truth line corrected by hand: the auditor wrote :8, the definition is at :10. *Lesson:* never let a grader infer a tool's answer from a name when the edge itself can be emitted.

**M-015: graders keep scripting or templating despite the brief.** About a third of the graders on the six added projects wrote verdicts or evidence with a script, even though the brief forbade it. Some, like tanstack-query `method_joern-only`, read only the excerpts. Each one reported this itself. `aggregate.mjs` should carry a per-file confidence flag, and the next audit should over-sample those files.

**M-016: the audit brief must hide earlier verdicts, not the tools' outputs.** The first audit brief barred every file in the project's run directory except the samples. Auditors therefore could not check `cpg-nodes.jsonl`, which the `joern-function-typedecl` rule (M-013) requires, and graded cpg `missed` where cpg in fact lists the definition (e.g. `R/2026-12-13/tanstack-query/audit-graded/type_joern-only.jsonl#type_joern-only-01`). The brief now bars only `graded/` and `audit-graded/`. When comparing, such disagreements are settled by a mechanical check of cpg's graph, not by either grader.

**M-017: three more rubric applications, fixed in data or at read time (2026-12-13).**
- 21 `method:joern-only` rows (hono 16, trpc 4, mastra 1) had graded an interface call signature as `not-a-definition`, with cpg `correct` and Joern `wrong`. GRADING.md's bodiless-declarations rule says Joern `correct`, cpg `abstained`, winner `both`. They were rewritten with `normalized` kept, and their truth relabelled `declaration:bodiless ...`. The blind audit had flagged it: hono `method_joern-only` 0/3 winner agreement.
- 39 verdicts are adjusted when `aggregate.mjs` reads them; the files are untouched:
  - `correct` on `external:` truth becomes `abstained`. reveal.js `site:cpg-only` builtins were one example.
  - `abstained` on `not-a-definition` truth becomes `correct`, the tool lacking a non-definition (GRADING.md).
  - No winner changes.
- `_report/confidence.csv` flags each project×bucket:
  - `templated-evidence` when fewer than half the evidence strings are distinct after masking digits.
  - `audit-disagreement` when the blind audit's winner differed.

  Of 137 graded buckets, 27 are flagged. Every templated bucket that was audited had full winner agreement, so the templating there is repetitive wording, not invented verdicts.

*Final audit agreement* (all 17 projects, 360 regraded samples, after M-014 and M-017):

| | agreement | Cohen's κ |
|---|---|---|
| cpg verdict | 96.1% | 0.94 |
| Joern verdict | 97.8% | 0.97 |
| winner | 95.8% | 0.94 |

18 disagreements remain in `R/2026-12-13/_report/audit-disagreements.jsonl`.

**M-018: the whole gathering path is one deterministic script (2026-12-13).** `bench/joern-diff/pipeline.sh` runs `preflight → run → grade → audit → finalize → verify`, against `pins.tsv` (tool versions, project commits, seeds), with `TZ=UTC` and `LC_ALL=C.UTF-8`.

*Checked:*
- Two from-scratch express runs are byte-identical in cpg's graph, Joern's export, `cmp-*` and every sample file.
- compare and sample re-run on stored graphs are byte-identical for vite and pydantic-ai, and match `cmp-*.v2.jsonl`.

*What making it a script caught:*
- **`LC_ALL=C` breaks jssrc2cpg** on a non-ASCII path (express `test/fixtures/snow ☃`). The run "succeeded" with no Joern graph, so the pipeline now stops when a comparison is missing.
- **`sample.mjs` left stale bucket files from an earlier draw.** zod `samples/method_cpg-only.jsonl` was 30 ungraded rows from a superseded comparator. It was moved to `R/2026-12-13/_superseded/`, and `sample.mjs` now clears old files first.
- **Hand-typed gap sizes were wrong in two places.**
  - Unresolved workspace-package imports are 4,044, not 2,735: excalidraw (1,248) and hono (53) were missed by hand.
  - Joern-truncated Python files are 2 by a code-based measure. The django locale files only have comment tails. The two langchain test files from the earlier count are not confirmed.

  `dashboard-gaps.csv` now names a measure per gap, and `dashboard-data.py` computes it.

### Open questions
- `joern-only` rows where cpg reports `resolved` but has no workspace target (excalidraw `joern-only-27`; 7 in express, 13 in excalidraw). Is cpg resolving to a symbol it does not export, or is this a comparator bug?
- mastra `joern-only`: cpg reports `builtin` on 913 rows. Check whether workspace methods named like builtins (`map`, `get`) are being treated as builtins.
- pydantic-ai is the one project where cpg is slower than Joern: 56 s, against 35 s for Joern's parse plus 6 s export. Indexing accounts for 46.5 s of it; inspect takes 3.5 s and write 2.0 s, for 481k nodes and 1.24M edges (`R/2026-12-13/pydantic-ai/cpg-phases.json`). Profile the index phase.
