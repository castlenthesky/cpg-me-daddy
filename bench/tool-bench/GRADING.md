# tool-bench grading rubrics

Graders are agents (or people) who did not build any of the tools. The source code is the only
truth. Be equally skeptical of every tool, including the oracle (SCIP) and cpg-me-daddy.
Open the real files under `~/projects/foss/_tool-bench/ws/<repo>/`; the excerpts are a start only.

## A. Call-edge samples (`<repo>/_compare/samples.jsonl`)

Each sample is a claim "definition `from` calls definition `to`" (with the call site when the tool
keeps one), in one of three buckets:

- `unconfirmed-claim`: the tool asserts the edge and the SCIP oracle does not.
- `missed-oracle-edge`: SCIP asserts the edge and the tool does not.
- `oracle-claim`: a random SCIP edge (to measure the oracle's own precision).

Decide whether the edge is REAL: somewhere inside the body of `from` (not in a nested function
or class that is its own definition, unless `from` is module level) there is a call that, when the
program runs, invokes `to` (a constructor call invokes the class; a method call on an interface /
Protocol / ABC type invoking the declared method counts; a call through an overload signature
counts as the implementation).

Write one JSON line per sample to `<repo>/_grading/calls-<batch>.jsonl`:
`{ "id", "verdict": "real|not-real|undeterminable", "reason": "<one sentence, cite file:line>", "pattern": "<short tag: e.g. name-collision, wrong-overload, dynamic-dispatch, re-export, decorator, callback, type-only-reference, import-not-call, nested-scope>" }`

`not-real` for an `unconfirmed-claim` is a **false edge (the tool lied)**. `real` for a
`missed-oracle-edge` is a **true miss** by the tool; `not-real` there is an oracle error.
`undeterminable` only when runtime values decide it and you can name why.

## B. Finding samples (`_grading/findings-samples.jsonl`)

Each sample is one finding a tool reported. Grade:

- `valid`: `true` if the finding's factual claim is correct for this code (the bug/smell/metric is
  really there), `false` if it is wrong (false positive), `"n/a"` for pure metrics/reports with no
  checkable claim.
- `actionable`: `fix` (points to a concrete code change that would make the code better: a bug fix,
  security fix, dead-code removal, a meaningful refactor), `insight` (true and useful to know for
  review/architecture, but no specific change follows), `noise` (true but not worth acting on, or
  too vague), `wrong` (invalid).
- `severity`: your own severity if acted upon: `high|medium|low|none`.
- `fix`: one or two sentences describing the concrete change (only for `fix`).

Write `_grading/findings-<batch>.jsonl`: `{ "id", "valid", "actionable", "severity", "fix"?, "reason" }`.
