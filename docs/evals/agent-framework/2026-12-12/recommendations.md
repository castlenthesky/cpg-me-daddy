# Recommendations: beating Joern on every metric without giving up accuracy

**Evaluation:** cpg `d2c2b6a` against Joern v4.0.707 on microsoft/agent-framework `b9385bb` (Python tree), 2026-12-12. Findings: [`readout.md`](readout.md). basedpyright measurements: [`basedpyright-experiments.md`](basedpyright-experiments.md).

**Ground rule:** accuracy is not traded for anything. Every change below ships only when a graded sample shows it adds no wrong edges, and a known-wrong-edge pattern blocks a merge the same way a failing test does.

## 1. Scoreboard and targets

| Metric | cpg today | Joern | Target | How (section) |
|---|---|---|---|---|
| Call-link precision | 100% (python-path), about 96% (basedpyright) | about 88% | 99% or better in every mode | checker name guard (3.1) |
| Correct workspace call links | 9,951 (python-path); 22,077 links with basedpyright configured, added links 25 of 25 right | about 12,000 | more than Joern without basedpyright; more again with it | 2, 3.2-3.5, 4 |
| Cross-file call links | 3,093 (python-path); 10,924 (basedpyright configured) | 3,268 | more than Joern without basedpyright | 3.2-3.5, 4 |
| Wall time, full index | 23 s (python-path), 85-94 s (basedpyright, configured) | 40 s | below Joern with basedpyright on | 2 |
| CPU time | 28 s | 389 s | keep below a tenth of Joern | keep the sparse design |
| Peak memory | 2.8 GB | 10.7 GB | below Joern with dataflow on | 5 |
| Findings precision | 100% except unresolved-import (2%) | unreachable 0%, taint 1% | 95% or better on every rule | 3.3 |
| Dataflow and taint | none across functions | yes, noisy | real flows found, under 10% noise | 5 |
| Dependency CVE reachability | none | none (open source) | yes, to the symbol | 6 |
| Languages | 3 | 14 | see 7 | 7 |
| Maturity and licence | v0.0.1, one maintainer, no licence | mature, Apache-2.0 | adoptable | 8 |

Two of these are not won by engineering alone: language count (7) and maturity (8). The plan says so instead of claiming them.

## 2. Make basedpyright fast

Measured on this repository (details and graded precision in `basedpyright-experiments.md`):

| Run | Wall | Timed-out sites | Workspace call links | Cross-file |
|---|---|---|---|---|
| basedpyright first in the chain (`auto`, as benchmarked) | 138 s | 18,808 | 14,437 | 3,824 |
| python-path first, basedpyright fills the rest (`fill`) | 85 s | 5,203 | 15,729 | 4,373 |
| `fill`, and basedpyright configured (checking off, source roots as `extraPaths`) | 94 s | 7,104 | 22,077 | 10,924 |

Recommendations, in order:

1. **Make `fill` the default whenever basedpyright is on.** In `auto` mode the checker is asked about every call site, including the 10,000 that python-path answers in microseconds. `fill` asks only what python-path leaves open: 38% less wall time, 1,292 more links, none lost (`packages/engine/src/engine.ts`, the `checkerSwitch` branch).
2. **Configure the server instead of inheriting the repository's settings.** cpg starts basedpyright with no settings and answers `workspace/configuration` with `{}` (`packages/resolve/src/lsp/connection.ts`), so basedpyright reads the repository's own `[tool.pyright]`. agent-framework asks for `typeCheckingMode = "strict"`, which cpg pays for and never reads. Without `extraPaths` it also cannot see the workspace packages, so their imports are unresolved, which is the trigger for the nested-call bug. In the experiment a `pyrightconfig.json` in a copy of the tree did both; cpg must not write into a user's repository, so the unit needs a spike on how to pass the same settings (the `workspace/configuration` answer, or a cpg-owned config that includes the repository). Pass the source roots cpg already resolves (3.2) as `extraPaths`.
3. **Ship the checker name guard before anything else** (3.1). It removes a known class of wrong edges in every basedpyright mode.
4. **Cache answers.** A basedpyright answer depends on the file and its imports. Key answers by the file's revision id plus the interface hashes U7 already computes for its cascade gate; `watch` and CI then re-ask only what changed. A cold index pays once.
5. **Use more than one core.** cpg runs basedpyright as one server, single-threaded; Joern's 40 s wall is 389 s of CPU spread over every core. Sharding files across N servers trades memory (each server loads the shared packages) for wall time. Measure before adopting: the target is wall time under Joern's with memory still under Joern's.
6. **Spend the remaining budget where it pays.** 7,104 sites still time out in the configured run at the default budgets (250 ms per site, 900 ms per file, owner decision 3B). The generous-budget run in `basedpyright-experiments.md` shows how many links those timeouts cost and what the time would be.

## 3. Accuracy fixes found by this evaluation

Each is scoped, has evidence in `readout.md` and `evidence/`, and fits one unit.

### 3.1 Checker name guard (removes 159 wrong edges)

basedpyright answers a definition request on an argument's callee with the enclosing call's definition when the inner name does not resolve for it. `placeAnswer` (`packages/resolve/src/basedpyright.ts`) accepts any location that maps to a symbol. Accept an answer only when the target's simple name equals the call's callee name, or the callee is a class and the target is that class or its `__init__`; otherwise answer `no-definition`. The minimal reproduction:

```python
from missingpkg import thing


def outer(x):
    return x


outer(thing(1))  # definition at `thing` -> outer
outer(undefined_fn(1))  # same
```

Make the reproduction a resolver-contract fixture so the guard cannot regress.

### 3.2 Source roots for uv workspaces (3,922 imports found)

`autoSourceRoots` (`packages/engine/src/resolve-pass.ts`) adds only folders named `src`. Read the workspace members from the root `pyproject.toml` (`[tool.uv.workspace] members`) and add each member that holds a package directory. Measured with the roots set by hand: +931 call, +853 import and +93 inheritance links.

### 3.3 Read `__init__.pyi` re-exports (3,109 false warnings, 98% of `unresolved-import`)

python-path follows CPython (`.py` before `.pyi`) and cannot see a dynamic `__getattr__`. When a module's `__init__.py` defines `__getattr__` and a sibling `__init__.pyi` exists, read the stub's re-exports as the module's exports. This is also most of the constructor gap in 3.5.

### 3.4 A `self`/`cls` rule (about 2,900 links)

Bind bare `self` and `cls` in a method to the enclosing class, then its declared bases in method resolution order. The graded sample answered 22 of 25 rows correctly and declined the other 3 (dict-field calls). Decline `self.x.m()` until 3.5 types `x`.

### 3.5 Python receiver typing from annotations: basedpyright's quality at python-path's speed

The calls basedpyright adds over python-path in the configured run (11,867 links), by receiver shape:

| Shape | Links | Share | Reachable by |
|---|---|---|---|
| `local.m()`, `param.m()`, `Class.static()` | 3,630 | 31% | parameter and variable annotations, class-qualified calls |
| constructor `Name()` | 3,093 | 26% | 3.3 (re-exports) and class lookup |
| `self.m()` | 2,825 | 24% | 3.4 |
| bare name, mostly `super().m()` | 1,575 | 13% | a `super()` rule over declared bases |
| `self.attr.m()` and deeper | 740 | 6% | annotated attributes (`self.x: T`, class-level `x: T`) |

(Rough classification from the call's source text; `scripts/bp-gain-shapes.mjs` in the harness.)

The TypeScript side already has this machinery: `typescript-receivers.ts` in `packages/extract` and rules 5a-5d in `ts-path` (`receiverType`, `receiverPath`, `typeMembers`, `typeBases`, `declaredReturns`, decisions 409-420). Port it to Python:

- extractor facts: parameter annotations, annotated assignments, `self.x: T` and `self.x = T(...)` in `__init__`, class-level annotations, return annotations, declared bases;
- python-path rules: a receiver whose type is declared resolves through that type's members and bases, following the same refusals as ts-path (an incomplete base list, a cycle, more than 5 hops, an unknown member: `receiver-unknown`);
- basedpyright becomes the **oracle in CI**, not the runtime path: a fixed corpus is indexed both ways and any edge python-path writes that basedpyright contradicts fails the gate. This is the pattern `ts-tier:oracle` already uses.

agent-framework type-checks under pyright strict, so its annotations are close to complete; code with fewer annotations gets fewer links, never wrong ones.

## 4. Coverage the evaluation could not see yet

- **MRO with a mixin first** (`client.get_embeddings` in the Cohere sample): python-path picks the class's own method where Python's MRO calls the mixin's first. Follow C3 linearization, not "own class first".
- **Standard-library modules** answer `module-not-found` (8,270 imported names). A stdlib module table answers them `external` and makes resolution health honest.
- **Report noise:** every file's report carries `syntaxError: "1:0 unchecked 3.11: no CPython 3.11 found"` when 3.11 is missing. Report it once per run.

## 5. Dataflow: A10 is built, A11 is the prize

Python already has the statement tier: CFG, dominators and control dependence, and statement-level `REACHING_DEF` (U11.2-U11.4, `07-milestones.yaml`). The three flow rules compared here (unreachable code, constant conditions, always-raises) run on it, and they beat Joern's on this repository (1 real unreachable statement against 697 false ones).

Interprocedural dataflow and taint is U11.7 (A11), designed after A10 and gated on A6's call recall. This evaluation is the evidence for why that order is right: Joern's taint output here was 1 real flow in 122, because its flows travel over name-matched call edges. cpg's advantage is the call graph underneath.

Recommendations for the U11.7 design unit:

1. **Summaries over resolved calls only** (already its acceptance): a parameter-in, return-out and field-write summary per METHOD, composed over CALLS edges. An unresolved call stops the flow and is counted, never guessed.
2. **Field sensitivity through receiver typing** (3.5): `self.x` flows need `x`'s declared type to follow a value into another method. Without it, taint across a class is either lost or invented.
3. **Acceptance on this repository:** find the one real flow Joern found (`packages/declarative/agent_framework_declarative/_models.py:74`, PowerFx expressions from YAML evaluated with `dict(os.environ)` exposed), with fewer than 10 noise flows over the same sources and sinks. Joern needed 122.
4. **Budget:** the statement tier is the expensive part (the charter measured expression-tier nodes at 5.5-5.9 times the structural count). Keep the A10 rule: on by default only within +50% time and memory, and keep the whole index under Joern's 10.7 GB.

## 6. Tracing into dependencies: is this CVE reachable from my code?

Neither tool answers this today. Joern's open-source distribution has no dependency-vulnerability feature; commercial supply-chain scanners sell "reachability" as their premium tier. cpg has most of the foundation already: PACKAGE nodes, MANIFEST `DECLARES`, `REQUIRES` and `IMPORTS_PACKAGE` (schema version 15), and an `external` answer for third-party imports. A proposed milestone, **A12: dependency reachability**:

1. **Versions.** Read lockfiles (`uv.lock`, `poetry.lock`, pinned `requirements*.txt`, `package-lock.json`, `bun.lock`, `pnpm-lock.yaml`) and give each PACKAGE a version and a package URL (`pkg:pypi/httpx@0.27.0`). Today's PACKAGE doc says "no lockfile is read", so this is a schema change and needs an owner decision.
2. **External symbols.** Resolve a third-party call to a symbol inside its package, not just "external": `from httpx import AsyncClient` then `client.aclose()` becomes `pkg:pypi/httpx@0.27.0#httpx.AsyncClient.aclose`. Map an import's top-level module to its distribution through the installed metadata (`*.dist-info/RECORD`), which also handles a distribution name that differs from its module name.
3. **Index dependencies on demand.** Parse the installed package source from the environment (`site-packages`, `node_modules`) with the same extractors, only the modules reachable from first-party calls, into a read-only external tier keyed by `name@version`. It is content-addressed, so one copy serves every repository and every run. This gives call edges into library code and, with A11, dataflow summaries for library functions.
4. **Advisories.** Match `name@version` against OSV (osv.dev covers PyPI and npm; an offline export keeps CI hermetic). Symbol-level data is uneven: Go's vulnerability database lists affected symbols, but most PyPI and npm advisories name only a package and version range. Where no symbol list exists, derive the affected functions from the fix commit's diff, and keep a curated override file.
5. **Verdicts, each with its evidence:**
    - not imported: unreachable;
    - imported, vulnerable symbol never called: imported only;
    - vulnerable symbol called: reachable, with the call chain from an entry point to the symbol as `file:line` steps;
    - attacker-controlled data reaches the vulnerable parameter: exploitable path (needs A11).
6. **Output** as SARIF with the call chain as a code flow, an MCP tool ("is CVE-X reachable?"), and a VS Code diagnostic on the import line.

Accuracy rule: a verdict of "unreachable" is a claim that must hold. Report "unknown" whenever any call on the path is unresolved, and count those calls, so resolution recall (sections 2-3) directly raises the share of definite answers.

## 7. Languages

Joern reads 14 languages; cpg reads 3. Matching that count is years of work and should not be the goal for this year. Two recommendations:

- **Be the best tool on the languages cpg reads.** On Python it already is for structure; TypeScript and JavaScript need the same evaluation (the devui frontend in this repository is a start: Joern's `jssrc2cpg` against cpg's TS tier).
- **Pick the next language by demand, and only with type information.** Joern's own weakest frontend is the one without real types (Python). Java (javac or the Eclipse compiler) and Go (`go/types`) both have mature type checkers to act as oracles, the way basedpyright does for Python.

## 8. Maturity

The blockers an enterprise named in this evaluation are not technical: a licence, versioned releases with a changelog, and more than one maintainer. Choosing the licence is the owner's decision and unblocks the rest.

## 9. Make this evaluation a regression gate

Re-run this comparison at every milestone, with the agent-framework SHA pinned, and fail when a number in section 1 moves the wrong way. The harness (scripts, configs, graders' rubrics) lives outside the repository today, at `~/projects/foss/cpg-vs-joern/`; bringing it into `tools/` is a unit of its own. Precision numbers must come from graded samples, never from agreement with Joern, since Joern is wrong about 12% of the time here.

## 10. Proposed order

Units of about 200-500 lines each, in this order because each one raises the numbers the next one is measured by:

1. Checker name guard (3.1).
2. `fill` as the default mode; basedpyright configured with source roots and checking off (2.1, 2.2).
3. uv-workspace source roots (3.2).
4. `.pyi` re-exports (3.3).
5. `self`/`cls` and `super()` rules (3.4).
6. Python receiver typing, in several units, with basedpyright as the CI oracle (3.5).
7. Answer cache and sharded servers, each measured (2.4, 2.5).
8. U11.7 interprocedural dataflow (5).
9. A12 dependency reachability: lockfile versions, external symbols, the external tier, then advisories (6).
