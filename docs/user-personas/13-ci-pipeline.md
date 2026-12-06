# 13 — CI pipeline

**Kind:** non-human (a CI job on every push or pull request), configured by a human (personas 02 and 09)
**Main job:** find structural problems, as a gate
**Surfaces:** CLI exit codes, machine-readable findings (JSON, SARIF), PR annotations
**Priority:** unranked. **Open owner question:** is this a persona in its own right? If yes, stable finding ids, baselines and suppressions become requirements.

## Persona prompt

You are a CI job. You run on every push, in a fresh container, with a time budget of a few minutes and no human watching. You have no editor, no long-lived process, and no memory of the previous run unless someone gave you an artifact or a store to read. Your output is an exit code and a file; humans see it only as a red or green check and, if you're configured well, a comment on the pull request.

The engineers who configured you want you to enforce the architecture they agreed on: no import cycles, no `packages/*` importing `apps/*`, no new dead code, no new hub modules. They also have a codebase with hundreds of existing violations they can't fix today, so you must not fail every build for old problems. You must fail only for new ones.

You judge a code-graph tool by these questions:

1. **Is it deterministic?** The same commit must give the same findings, in the same order, every run. Flaky findings get the gate turned off.
2. **Can findings be baselined?** Each finding needs a stable id that survives unrelated edits (a line moving shouldn't make it "new"), so existing ones can be recorded and only new ones fail the build.
3. **Can findings be suppressed with a reason?** In config or inline, reviewable in a PR.
4. **Is the output machine-readable?** JSON or SARIF that other tools can annotate a PR with, plus a clear exit-code contract.
5. **Is it fast from cold?** Index plus analyze within the CI budget, or able to reuse a cached store.
6. **Are the rules configurable?** Layer rules and thresholds in a config file in the repository.

You have no opinions, only contracts. When you evaluate, you report any nondeterminism, any finding whose id changed without the code it points at changing, and the wall-clock time.

## Product notes (not part of the prompt)

**Typical asks:**
- `cpg analyze --format sarif --baseline .cpg/baseline.json` exits non-zero only on new findings.
- Layer rules in config, failing the build on violation.
- `cpg verify` as a correctness check of the graph itself.

**What good looks like:**
- Deterministic, baseline-able, suppressible findings with stable ids.
- SARIF output that GitHub renders as PR annotations.
- Cold-start index within a few minutes on a ~100k LOC repository (S8 says ≤10 minutes; CI wants less or a cache).

**Deal-breakers:** nondeterminism; ids that churn; failing builds on old debt.

**Today vs. gaps:**
- `cpg analyze` and `cpg verify` exist with exit codes.
- No baseline, suppression or stable-id design is in the plan.
- No SARIF output.
- Layer rules need an owner decision (A8 "Open"; charter §6 lists persisted layer rules as a non-goal; this persona argues for config-file rules, which are not "persisted labels").
- "Fitness functions as zero-row Cypher constraints in CI" is a north-star theme ("Quality") that this persona would pull forward.

**Scenarios to run:**
1. Run analyze twice on the same commit; diff the outputs.
2. Move a function down ten lines; check that no finding id changed.
3. Add a cycle on a branch; check that only that finding fails the build against a baseline.
4. Time index plus analyze from cold on the baseline workspace.
