# Brief for a tool-adapter agent

You are adding ONE code-analysis tool to a like-for-like benchmark of code-property-graph / code
knowledge-graph tools. The harness exists; you install the tool and write its adapter.

## Read first

- `bench/tool-bench/SCHEMA.md`: the adapter contract and normalized output schema. Follow it exactly.
- `bench/tool-bench/adapters/cpg/`: a complete working adapter (build.sh, incr.sh + watch-incr.mjs,
  normalize.mjs, features.json). Copy its shape.
- `bench/tool-bench/run.mjs`: the runner that calls your scripts. Note how `incr.sh` receives
  `BENCH_EDIT_CMD` (run it yourself when your tool is ready to observe the edit), `BENCH_EDIT_FILE`,
  `BENCH_NEW_DEF`, and may print `BENCH_INCR_MS=`, `BENCH_INCR_MODE=`, `BENCH_PICKED_UP=`.
  Exit 64 from incr.sh means "no incremental mode" (do NOT run BENCH_EDIT_CMD in that case).

Paths: cpg repo: this checkout; benchmark root
`~/projects/foss/_tool-bench` with `ws/<repo>` workspaces (pydantic-ai: Python, 696 files; mastra: TypeScript, 1309 files) and `runs/`.

## Rules

1. Install the tool under `~/projects/foss/_tool-bench/tools/<tool>/` (venv via `uv`, release
   binaries, a JDK app dir...). Pin and record the exact version. JDK 21 is at
   `/opt/homebrew/opt/openjdk@21`. For JS packages use `bun` (`bun add` in the tool dir, or `bunx`);
   do not use npm/npx inside the cpg repo. `bench/tool-bench/bin` has `timeout` and `greadlink` shims.
2. Write ONLY inside `bench/tool-bench/adapters/<tool>/` (and the tool install dir, and run outputs
   under `~/projects/foss/_tool-bench/runs/smoke-<tool>/`). Do not edit anything else in the repo,
   do not commit, do not touch `ws/` except through the runner (it resets the workspace).
3. Privacy: a workspace may be private code (`BENCH_PRIVATE=1`). Never send any workspace code to an external
   service or LLM API. Use offline/local/AST-only modes; disable telemetry (env vars, flags). If the
   tool needs an LLM for part of its pipeline, skip that part and say so in NOTES.md.
4. No daemons that outlive `build.sh` (the runner measures CPU/RAM of the process tree it starts).
   No Docker unless there is no other way; if you must, say so loudly in NOTES.md.
5. Smoke-test with the runner, on the repo given in your task, e.g.
   `cd bench/tool-bench && node run.mjs --date smoke-<tool> --tools <tool> --repos mastra`
   Do NOT run the other repos end to end unless your task says so (the measured runs happen
   later, serially, without other load). You may sanity-check normalize output on a small subset.
6. Normalize faithfully: emit what the tool actually models, never synthesize edges the tool did not
   produce. `defs.line` is the line of the definition's NAME (not a decorator). Call `targets` are
   only workspace definitions the tool linked. If the tool's native node/edge counts include things
   like files/dirs/literals, report them in graph.json kinds; that's fine.
7. `findings`: run whatever built-in analyses the tool ships (security queries, quality rules,
   dead code, risk scores, god nodes, communities...) in `build.sh` or `findings.sh`. Default
   configurations only; no custom rules unless the task says so.
8. `features.json`: one entry per feature id in SCHEMA.md with yes/partial/no AND evidence (doc URL
   or command you ran). Verify claims you can verify locally (e.g. start the MCP server and list its
   tools; check the VS Code marketplace listing). Do not take README marketing at face value.

## Deliver

- `adapters/<tool>/` complete, executable scripts, plus `NOTES.md` (install commands, version,
  wall/RSS seen in smoke, caveats, anything impossible and why).
- In your final message: version, smoke results (exit codes, measure.json numbers, normalize counts:
  defs/calls/resolved calls/imports/findings/flows), what is partial or missing, and any blocker.
