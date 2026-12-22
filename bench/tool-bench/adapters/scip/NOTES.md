# scip adapter (Sourcegraph SCIP indexers)

Compiler-grade reference oracle for definitions and call resolution: scip-typescript runs the
TypeScript type checker, scip-python runs pyright. SCIP itself has no call edges; see "Calls" below.

## Install (2026-12-22)

```sh
mkdir -p ~/projects/foss/_tool-bench/tools/scip && cd ~/projects/foss/_tool-bench/tools/scip
bun init -y
bun add @sourcegraph/scip-typescript @sourcegraph/scip-python      # 0.6.2, 0.6.8
gh release download v0.10.0 -R sourcegraph/scip -p 'scip-darwin-arm64.tar.gz*' -D dl
(cd dl && shasum -a 256 -c scip-darwin-arm64.tar.gz.sha256) && tar xzf dl/scip-darwin-arm64.tar.gz -C bin
gh api 'repos/sourcegraph/scip/contents/scip.proto?ref=v0.10.0' -q .content | base64 -d > proto/scip.proto
```

Versions: scip-typescript 0.6.2 (its own TypeScript 6.0.3), scip-python 0.6.8 (pyright fork),
scip CLI v0.10.0. Node v26.10.0 runs both indexers. Override the install dir with `SCIP_TOOLS`.

## Scripts

- `build.sh`: TS -> `ts-projects.mjs` picks projects, then `scip-typescript index --cwd <ws>`;
  Python -> `scip-python index --project-name $BENCH_REPO --cwd <ws> --environment <raw>/environment.json`.
  Writes `<raw>/index.scip` (plus generated tsconfigs / environment.json under `<raw>`). Nothing is
  written into the workspace (`--infer-tsconfig` would write `tsconfig.json` there, so the adapter
  generates the equivalent config under `<raw>` instead). `NODE_OPTIONS=--max-old-space-size=16000`.
- `incr.sh`: exit 64. Both indexers are batch only (no watch, no incremental flag).
- `normalize.mjs`: `scip print --json` -> normalized JSONL. Untimed.
- No `findings.sh`: the SCIP toolchain ships no analyses. findings/flows/metrics are empty and every
  analytics layer is `available: false`.

## Resolution setup (read this before comparing numbers)

Workspaces have no `node_modules` and no Python venv, like every other tool. Two adapter choices
make the oracle resolve code _between workspace packages_ the way an installed checkout would. Both
only tell the compiler where workspace source lives; no third-party dependency is installed.

1. **TS workspace packages** (`ts-projects.mjs`). When the root `package.json` declares
   `workspaces` (mastra/packages/core does not), each tsconfig in the workspace
   is wrapped by a generated tsconfig under `<raw>/tsconfigs/` that `extends` it, keeps its exact
   file list, and adds `paths` from each workspace package name to its source entry (`exports["."]`
   or `src/index.ts`): what `bun install` would symlink. Without it, all such
   imports (and every call through them) are unresolved.
2. **Python source roots**. Each top-level directory that holds a package but is not one
   (`pydantic_ai_slim/`, `pydantic_graph/`, `pydantic_evals/`, `clai/`, `examples/`) goes on
   `PYTHONPATH`, which pyright reads through the interpreter's `sys.path`: what `uv sync` of the
   workspace members would do. Without it `from pydantic_ai import Agent` in pydantic_evals, clai
   and examples resolves to nothing. `SCIP_PY_NO_SRC_ROOTS=1` turns it off.

`--environment` is an empty JSON list so scip-python does not run `pip list` / `pip show` against
whatever interpreter is on the host. Third-party packages (zod, pydantic, httpx, ...) are therefore
unresolved for scip just as for the other tools; stdlib and TS `lib` symbols resolve (bundled
typeshed / lib.d.ts) and come out as `external: true` calls.

## Normalization

- **defs**: definition occurrences of symbols classified as callable or type:
  SymbolInformation.kind Function/Method/Constructor/StaticMethod/AbstractMethod -> function/method,
  Class -> class, Interface -> interface; TS `const f = () => ...` (Constant/Variable whose
  definition has an enclosing_range, which scip-typescript emits only for function initializers) ->
  function; local (nested) functions via their hover signature. scip-python sets no kinds, so
  descriptors decide: `name().` function (method when inside `Type#`), `Type#` class. `line` is the
  name token; `endLine` is the enclosing_range end when the indexer gives one.
  Interface / type-literal method signatures (TS) are `method` defs without `endLine`: the compiler
  resolves a call through an interface type to that signature, not to an implementation.
- **calls**: SCIP has no call-site concept. A _reference_ occurrence of a callable symbol is a call
  only if the source right after it is `(`, `?.(`, or generic args then `(`, or (TS) it follows
  `new` (also `new a.B`). Classes in TS count only after `new`; in Python `Cls(...)` counts.
  `targets` = every definition occurrence of that exact symbol in the workspace (file:name-line);
  empty + `external: true` when the symbol is defined outside the workspace (lib.d.ts, typeshed).
  References the compiler could not resolve produce no occurrence at all, so they are absent rather
  than unresolved. `name` is the source text of the occurrence. `caller` is the innermost def whose
  enclosing_range (else a brace/indent-matched body, else up to the next def) contains the line;
  interfaces are never callers; top-level calls have no caller.
  Filter: scip-typescript records an object-literal method that implements an interface member
  (`return { get(path) { ... } }`) as a plain _reference_ to the interface method, which reads like
  `get(`; such sites (previous token `{`/`,`, matching `)` followed by `{` or `:`) are dropped. Their bodies are not defs in SCIP, so calls inside them get the enclosing
  named function as caller.
  Python filters: a property setter/deleter `def x(self, v)` is recorded by scip-python as a
  reference to the property, and `case Foo():` is a class pattern; neither is emitted as a call.
  TS `new C(...)` targets `C`'s `constructor` line when the class declares one (scip-typescript
  references the constructor symbol), else the class line.
- **imports**: reference occurrences of module symbols inside import statements (TS: the string
  literal specifier, incl. `export ... from` and `import()`; Python: on an `import`/`from` line).
  `target` = the file holding the module symbol's definition. TS specifiers the compiler cannot
  resolve (bare npm names without node_modules) have no occurrence, so they are absent.
  scip-python names a relative import's module symbol by its bare text (`from ._cancel import` ->
  `_cancel/__init__:`, matching no definition); the adapter resolves it with Python's relative-import
  rule against the importing file's own scip module name, and only to a module scip defined.
- **graph.json**: nodes = documents + SymbolInformation (ws, local, external); edges = occurrences
  (definition / reference) + relationships (is_implementation, is_reference, ...).

## Smoke results (2026-12-22, runs/smoke-scip, machine shared with other agents)

| repo             | build wall | cpu   | peak RSS | incr    | defs  | calls | resolved | imports (target) |
| ---------------- | ---------- | ----- | -------- | ------- | ----- | ----- | -------- | ---------------- |
| pydantic-ai (py) | 328 s      | 323 s | 3.6 GB   | not run | 15002 | 44649 | 24955    | 9465 (4854)      |

pydantic-ai without the source roots on PYTHONPATH: 24592 resolved calls (363 fewer) and the
pydantic_evals / clai / examples imports of `pydantic_ai` resolve to nothing.

Spot checks (calls read against the source, both ends): TS 20 records (10 random + 10 method /
`new` / const-arrow), 20 correct after the object-literal-method filter (before it, such
sites were false calls). Python 20 records: the first 10 had 2 false calls (a property setter `def`, a
`case Foo():` pattern), both now filtered; the next 10 were all correct.

## Known limits

- scip-python gives a nested function the same symbol as an enclosing method of the same name
  (`retries.py`: `def handle_request(self, ...)` containing `def handle_request(req)`), so 18 calls
  list both defs as targets. Emitted as the tool produced them.
- Call bodies of TS object-literal methods and property setters (Python) are not defs in SCIP;
  calls inside them get the enclosing named def as caller.
- Calls through `.call` / `.apply` / `.bind`, tagged templates, decorators without parentheses, and
  calls to values whose callee is not a callable symbol (a parameter, a property of function type)
  are not counted: SCIP resolves the reference but nothing in SCIP says it is a call.
- No findings, analytics, data flow or incremental mode exist in the SCIP toolchain.
