# Fraunhofer AISEC CPG + Codyze adapter

Version: **11.0.6** (GitHub release `v11.0.6` of Fraunhofer-AISEC/cpg, 2026-11-20; Maven Central
`de.fraunhofer.aisec:*:11.0.6`). Codyze now lives in the cpg repo (`codyze`, `codyze-core`,
`codyze-compliance`, `codyze-console`); the old Fraunhofer-AISEC/codyze repo stopped at v2.3.0
(2022) and is not used.

## Install (under `~/projects/foss/_tool-bench/tools/codyze/`)

The GitHub releases have no assets and Maven Central has no CLI distribution zip, so the released
jars are assembled with Gradle from Maven Central (no source build):

```sh
cd ~/projects/foss/_tool-bench/tools/codyze
git clone --depth 1 --branch v11.0.6 https://github.com/Fraunhofer-AISEC/cpg.git src   # docs + gradle wrapper only
mkdir dist && cp -r src/gradle src/gradlew dist/ && rm dist/gradle/libs.versions.toml
cp <adapter>/dist.build.gradle.kts dist/build.gradle.kts; echo 'rootProject.name = "codyze-bench-dist"' > dist/settings.gradle.kts
# (java plugin, mavenCentral(), implementation() of
#   cpg-neo4j, codyze, cpg-language-typescript, cpg-language-python (all 11.0.6),
#   task assembleLib = Sync(runtimeClasspath -> lib/)
JAVA_HOME=/opt/homebrew/opt/openjdk@21 ./gradlew -q --no-daemon assembleLib   # 324 jars, 352 MB
uv venv -p 3.12 venv
JAVA_HOME=/opt/homebrew/opt/openjdk@21 uv pip install --python venv/bin/python jep==4.3.1 ijson
```

- jep 4.3.1 matches the `org.ninia:jep:4.3.1` jar the Python frontend depends on.
- `CPG_JEP_LIBRARY=<venv>/site-packages/jep/libjep.jnilib` plus `PYTHONPATH=<site-packages>`
  (set in `env.sh`). The frontend only auto-finds `~/.virtualenvs/<name>`; with `CPG_JEP_LIBRARY` it
  adds the library file (not site-packages) to the include path, so PYTHONPATH is needed for
  `import jep`.
- The TS/JS frontend needs nothing: the jar bundles a deno-compiled TypeScript parser
  (`typescript/parser-macos-aarch64`, 98 MB), run locally per file with `-E -R` only.
- `ijson` is only for `normalize.py` (streams the single-line, multi-hundred-MB JSON export).

## Scripts

- `build.sh`: `cpg-neo4j --no-neo4j --export-json raw/cpg.json --benchmark-json raw/benchmark.json`.
  This is the app's own pass set: `default()` (TypeHierarchyResolver, SymbolResolver,
  ImportResolver, DFGPass, DynamicInvokeResolver, EvaluationOrderGraphPass, TypeResolver,
  PointsToPass, ResolveCall/MemberAmbiguityPass, BasicBlockCollectorPass, SccPass, ...) +
  ControlDependenceGraphPass + ProgramDependenceGraphPass + PythonFileConceptPass. No Neo4j, no
  daemon. JVM `-Xss515m -Xmx24g` (the app's launcher uses `-Xmx8g`; raised for the larger repos).
  Exits 3 if the export contains no source file of `BENCH_LANG`.
  - Python: module names come from the path under the component root, so a workspace whose
    immediate subdirs carry a `pyproject.toml` (pydantic-ai: `pydantic_graph/pydantic_graph/...`)
    is passed as one software component per subdir (`-S name=dir`). With the whole workspace as one
    root every namespace became `pydantic_evals.pydantic_evals.*` and cross-module resolution
    failed. This is project setup, not a rule change.
- `findings.sh`: `codyze compliance scan --project-dir <ws> --sources <ws>` with defaults.
  Requirements only come from a `project.codyze.kts` (+ `queries/`, `security-goals/`); there is
  none, so the scan re-translates the project and evaluates **0 rules, 0 results**. The SARIF is kept
  as `raw/findings.sarif` and normalized (empty). Without `--sources` the temporary project
  translates nothing (0 LoC in 33 ms), so `--sources` is required to make the scan do real work.
  The time measured is a second full translation with no rule evaluation.
- `incr.sh`: exit 64. No incremental or watch mode. (`cpg_add_code` in the MCP server can append
  new source to a kept-alive in-memory result, but it is not in the default tool list and cannot
  re-translate an edited file.)
- `normalize.py` (bash/python polyglot, runs the tool venv's Python with `-I`):
  - defs: non-inferred, non-implicit `Function` -> function, `Method`/`Constructor` -> method,
    `Record` (kind class/interface) -> class/interface, `TranslationUnit` -> module. Anonymous
    functions (lambdas, arrow functions; empty localName) are skipped. `line` = `startLine`, moved
    past leading decorator lines in the node's own `code` when present.
  - calls: every non-implicit node with label `Call` (Call, MemberCall, Construction). `targets` =
    `INVOKES` edges to emitted workspace defs only; `external: true` when every INVOKES target is
    an inferred stub. `caller` = nearest enclosing named def on the AST.
  - imports: `Import` nodes (Python only; see below). `module` = the frontend's resolved absolute
    namespace (relative imports arrive already resolved; the specifier as written is not kept).
    `target` = the namespace scope the tool's ImportResolver linked from the file's scope
    (`IMPORTS_SCOPE`), longest prefix of the imported symbol, mapped to the translation unit that
    declares that namespace.
  - metrics: `Function.complexity` (cyclomatic heuristic) per def.
  - findings: codyze SARIF (empty with defaults). flows: none (no default taint rules).

## Language status

Both frontends run. Neither needed Docker. Nothing leaves the machine (no telemetry found; the LLM
parts of cpg-ai are not used).

**TypeScript (experimental frontend): runs, but is shallow.** Every file translates, but many
nodes are `ProblemExpression`/`ProblemDeclaration` ("No handler was implemented for ..."):
ImportDeclaration, IfStatement, numeric literals, BinaryExpression, ArrayLiteralExpression,
ConditionalExpression, AwaitExpression, NewExpression, TypeAliasDeclaration, ExportDeclaration,
TryStatement, ForOfStatement and object-literal MethodDeclaration among them. Consequences:

- no imports at all for TS (ImportDeclaration is untranslated);
- calls inside if/try/await/new are lost; `new Foo()` is never a call, so `f.bar()` on it
  cannot resolve;
- cross-file calls still resolve by name through the global scope; ambiguous names get all viable
  targets ("invokes edge will contain all possible viable functions");
- cyclomatic values are about 0 because branches are dropped.

**Python (JEP): works.** Smoke on a 45-file subset of pydantic-ai (`pydantic_graph` +
`pydantic_evals`, 16,300 LoC): 59,966 nodes / 601,017 edges, 156 MB JSON, about 14 s wall. Caveat: the
frontend resolves some relative imports from a package `__init__` wrongly (`from ..evaluators.evaluator
import X` in `reporting/__init__.py` -> `pydantic_evals.evaluator`); those imports get no target.

## Smoke numbers

No TypeScript run on the public corpus yet: Codyze is slow enough to be left for overnight runs.

Python build-only on the 45-file pydantic-ai subset (`runs/smoke-codyze/pydantic-subset`): exit 0,
about 14 s wall. Normalized: defs 834, calls 2917 (636 resolved), imports 931 (280 with workspace target).
