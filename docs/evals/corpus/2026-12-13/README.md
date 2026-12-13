# cpg vs Joern across 17 open-source projects (2026-12-13)

**So what?** cpg's call links are almost never wrong: about 99.9% are correct, projected from graded samples on all 17 projects. Joern's are right about 84% of the time. Joern still makes more correct links in total, about 100,000 against cpg's 79,000, and more on 15 of the 17 projects. The gap has a small number of known causes, and each is a scoped fix in cpg. The largest is method calls on `self`/`this`, which accounts for 40,110 of the 52,339 calls only Joern links. cpg also uses about a fifth of the memory and a nineteenth of the CPU (medians).

Every number here comes from `data/` beside this file. The per-project tables are in `tables.md`, and each project has a page under `docs/evals/<project>/2026-12-13/`. Validated findings, with citations to the run logs, are in `docs/evals/LEARNINGS.md`, numbered `L-…` for the tools and `M-…` for the method.

## Setup

| | |
|---|---|
| Corpus | 17 projects pinned at a commit each (`bench/joern-diff/corpus.tsv`). Python: requests, rich, fastapi, django, agent-framework, langchain, pydantic-ai. JS/TS: express, hono, zod, trpc, excalidraw, mastra, vercel-ai, tanstack-query, vite, reveal.js. Five are monorepos. |
| cpg | `master` @ `049dbed` (v0.0.1), `cpg analyze --format=json`, default config |
| Joern | v4.0.707 (`pysrc2cpg` / `jssrc2cpg`), OpenJDK 21, heap capped at 12 GB (M-010) |
| Machine | AMD Ryzen 9 7900X (24 threads), 31 GB RAM, Linux 7.0; one project at a time |
| Run data | `~/projects/foss/_cpg-vs-joern/runs/2026-12-13/` (raw graphs, comparisons, samples, grades; not in the repository) |

## Cost

| | cpg | Joern (parse) |
|---|---|---|
| Wall time, all 17 | 193 s | 262 s |
| CPU time, all 17 | 255 s | 3,050 s |
| Peak memory, largest | 2.9 GB (pydantic-ai) | 12.5 GB (agent-framework) |
| Median ratio, Joern ÷ cpg | | 2.4× wall, 18.8× CPU, 4.7× memory |

cpg was faster on 15 of 17 projects. It was slower on pydantic-ai (56 s vs 35 s), where its index phase takes 46.5 s; that is an open question in LEARNINGS. It was also slightly slower on django. Joern ran out of memory once, on pydantic-ai with no heap cap; the cap fixed it (M-010).

## How accuracy was measured

1. **Compare.** `compare.mjs` pairs every definition and call site the two tools both report, then buckets them by how their call targets relate:
   - `agree`: the same target.
   - `agree-not-first`: cpg's target is among Joern's candidates, but not first.
   - `disagree`: different targets.
   - `cpg-only` / `joern-only`: only one tool links the call.
   - `site:*`: a call site only one tool reports.
   - `method:*` / `type:*`: definitions only one tool lists, plus parameter-count mismatches.
2. **Sample.** Up to 30 seeded random samples per bucket per project: 3,476 graded in all.
3. **Grade.** One Sonnet grader per bucket traced each sample in the real source and gave each tool a verdict: correct, partial, wrong, missed or abstained. The rubric is `bench/joern-diff/GRADING.md`. The winner is recomputed from the two verdicts, so every grader is scored alike.
4. **Audit.** A blind second grader re-graded 10% of every bucket, 360 samples. Agreement with the first grade:

   | | agreement | Cohen's κ |
   |---|---|---|
   | cpg verdict | 96.1% | 0.94 |
   | Joern verdict | 97.8% | 0.97 |
   | winner | 95.8% | 0.94 |

   Most remaining disagreements are rubric edge cases (M-001, M-001b).
5. **Runtime check.** On requests, a runtime trace exercised 22 graded call sites. All 22 matched the grades (L-002).

Corrections made after grading are kept on each row (`normalized`) and logged in M-013, M-014 and M-017. They fall into three groups:
- **Rubric rules applied unevenly:** 21 interface call signatures and 29 overload signatures.
- **Comparator gaps:** Joern's TYPE_DECLs for function values, and missing Joern targets on site-only rows. These were fixed in `compare.mjs`, and every affected graded row was re-checked against the fixed output.
- **One truth line the auditor got wrong.**

None changes the headline.

## Results

| Bucket (all projects) | Graded | cpg right | Joern right | What it means |
|---|---|---|---|---|
| `agree` | 474 | 100% | 100% | When the tools agree, both are right. |
| `cpg-only` | 450 | 98% | 0% | When only cpg links, cpg is right. The few errors are overload choice (L-021). |
| `disagree` | 164 | 99% | 1% | When they disagree, cpg is right. Mostly TS overloads, where Joern links the bodiless signature (L-004), and same-named helpers (L-017). |
| `agree-not-first` | 112 | 100% | 1% | Joern's first edge is wrong; the right target is further down its list. |
| `joern-only` | 510 | 24% | 67% | cpg's recall gap. Joern's extra links are right about two times in three. |
| `method:param-mismatch` | 241 | 7% | 96% | cpg counts a destructured parameter as zero (L-005). |
| `type:joern-only` | 215 | 69% | 39% | Mostly Joern artifacts. Real cpg misses are namespace types (L-007). |

### Where cpg loses, by size (fix list)

1. **`self.method()` / `this.method()` and attributes of unknown type (L-003, L-016, L-018).** 40,110 of the 52,339 `joern-only` calls are cpg `receiver-unknown`. Resolving through the enclosing class and its bases would close most of it. Largest on django (cpg 2,031 correct links vs Joern's 6,424), langchain and pydantic-ai.
2. **Local functions in JS/TS (L-020).** Calls to `function f() {}` or `const f = () => …` declared inside another function are unresolved. They are most of the 10,931 `no-definition` calls in `joern-only`.
3. **Workspace packages imported by name in monorepos (L-022).** All 2,024 such imports in vercel-ai are unresolved, all 307 in tanstack-query, and 389 of 615 in trpc. This is a resolver map, not type inference.
4. **Anonymous `export default function () {…}` bodies are dropped (L-011).** This is why reveal.js gets 3 cpg links to Joern's 307.
5. **Destructured parameters counted as zero (L-005).** The count is wrong on almost every graded mismatch.
6. **Smaller, scoped gaps:**
   - `new` of a default-export class (L-013).
   - Imports under `if TYPE_CHECKING:` with a lazy `__getattr__` (L-015).
   - Class members with computed keys (L-024).
   - Property-assigned function expressions (L-006).
   - Overload choice (L-021).

### Where Joern loses

- **Wrong first edges.** Joern links calls by name: builtins and externals land on workspace functions (`dict.get`, `Date.now`), and same-named private helpers land in other modules (L-017). Its projected link precision is 67–97% by project.
- **Overloads.** It links the bodiless TS overload signature, not the implementation (L-004).
- **No call node for `new X()` in JS/TS**, and none for decorators or calls inside parameter defaults (L-008). Python constructor calls are where cpg wins most clearly (L-014).
- **Silent truncation.** Joern's Python frontend stops part-way through a file on syntax it cannot parse, and logs no error (L-019). It is rare, but it is silent.

## Limits

- **Samples, not the whole population.** Rates are sample shares with Wilson 95% intervals (`data/buckets.csv`). Projected link counts multiply them by bucket populations, and their ranges are in `data/estimates.csv`.
- **The judges are Sonnet only.** The blind audit is the check on them, and the runtime trace covers one project.
- **Uneven coverage.** Sample counts differ by project (94–306) because small or Python projects have fewer non-empty buckets: Python has no TS-overload `disagree` and almost no site-only rows. The first 11 projects show Joern at most 10 candidates per sample, the six added ones at most 50 (M-009).
- **Monorepo dependencies.** No package install was run in them, so imports of external packages are unresolved for both tools by design.
- **The comparator was fixed after sampling** (M-012 to M-014). This run's samples come from the original buckets; `cmp-*.v2.*` holds the fixed output. The next dated run should sample from the fixed comparator.

## Reproducing or re-running

`bench/joern-diff/pipeline.sh` is the one entry point. Every step that gathers or derives data is a script with pinned inputs, so the same stage on the same inputs gives the same bytes:
- tool versions, each project's commit and both seeds are pinned in `bench/joern-diff/pins.tsv`;
- the timezone and locale are fixed;
- each project runs alone.

Grading is the only step done by people or agents. The pipeline writes the briefs and will not roll up until every sample is graded.

```sh
P=bench/joern-diff/pipeline.sh
$P preflight <date>   # tools, cpg tree and project commits match pins.tsv (PIN_CHECKOUT=1 moves clean clones)
$P run <date>         # both graphs, compare, seeded samples; one project at a time
$P grade <date>       # grader briefs in <run>/_grading/; rerun until none are written
$P audit <date>       # blind second-grade sample (after grading), then grade those briefs
$P finalize <date>    # completeness check, audit compare, aggregate, docs/evals pages,
                      # dashboard CSVs (<run>/_dashboard), MANIFEST.txt with hashes
$P verify <date>      # recompute compare + sample from the stored graphs and diff byte for byte
```

Checked on 2026-12-13:
- Two full runs of express from scratch gave identical bytes for both tools' graphs, the comparison and the samples.
- compare and sample re-run twice on vite and pydantic-ai gave identical bytes.

The dashboard's gap sizes are computed from each run's files (`dashboard-gaps.csv` names a measure per gap), not typed by hand.

A new dated folder for each run keeps runs comparable over time. The dashboard CSVs accumulate across runs.
